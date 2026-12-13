// The user's own YouTube comments and the answers to them. The YouTube API has
// no "my comments": comments posted through Selftube are remembered, older ones
// come from a Takeout import. Answers are fetched with the linked account.

import { sql } from './db.js';
import { proxImg } from './yt/normalize.js';
import { findChannel, ytApi } from './yt/dataapi.js';
import { rememberVideos } from './library.js';

export interface OwnComment {
  id: string;
  videoId: string;
  text: string;
  createdAt: string;
}

/** Replies have IDs like "<thread>.<reply>". */
export const threadOf = (commentId: string) => commentId.split('.')[0];

/** `known`: posted right now, so every answer is news. Imported ones start with what is there already. */
export async function addComments(userId: number, list: OwnComment[], known = false): Promise<void> {
  if (!list.length) return;
  const now = new Date().toISOString();
  const rows = list.map((c) => ({
    user_id: userId,
    comment_id: c.id,
    thread_id: threadOf(c.id),
    video_id: c.videoId,
    text: c.text,
    created_at: c.createdAt,
    added_at: known ? c.createdAt : now,
  }));
  for (let i = 0; i < rows.length; i += 1000) await sql`INSERT INTO user_comments ${sql(rows.slice(i, i + 1000))} ON CONFLICT DO NOTHING`;
  await rememberVideos(list.map((c) => ({ id: c.videoId })), true);
}

/** Remembers a comment that was just posted (`res` = the API's answer). */
export async function recordComment(userId: number, videoId: string, text: string, res: any): Promise<void> {
  if (!res?.id) return;
  const sn = res.snippet?.topLevelComment?.snippet ?? res.snippet;
  await addComments(userId, [{ id: res.id, videoId, text, createdAt: sn?.publishedAt ?? new Date().toISOString() }], true);
}

// ---------- fetching answers ----------

const BATCH = 50;
const MAX_THREADS = 500;
/** Every thread with new answers costs at least one request; the rest waits for the next run. */
const MAX_REPLY_FETCHES = 50;
const MAX_REPLY_PAGES = 5;

type Fetch = (path: string) => Promise<any>;

/** Errors about the requested comments themselves, not about account, quota or network. */
const aboutComments = (e: any) => e?.ytStatus === 404 || ['commentsDisabled', 'commentThreadNotFound', 'processingFailure'].includes(e?.reason);

/**
 * Looks up threads. A single deleted one can fail the whole request, so a
 * failing batch is halved until only the culprits are left (null).
 */
export async function fetchThreads(get: Fetch, ids: string[]): Promise<Map<string, any>> {
  try {
    const res = await get(`commentThreads?part=snippet&textFormat=plainText&id=${ids.map(encodeURIComponent).join(',')}`);
    const found = new Map<string, any>((res.items ?? []).map((t: any) => [t.id, t]));
    return new Map(ids.map((id) => [id, found.get(id) ?? null]));
  } catch (e) {
    if (!aboutComments(e)) throw e;
    if (ids.length === 1) return new Map([[ids[0], null]]);
    const half = ids.length >> 1;
    return new Map([...(await fetchThreads(get, ids.slice(0, half))), ...(await fetchThreads(get, ids.slice(half)))]);
  }
}

async function fetchReplies(get: Fetch, threadId: string): Promise<{ items: any[]; all: boolean }> {
  const items: any[] = [];
  let page = '';
  for (let i = 0; i < MAX_REPLY_PAGES; i++) {
    const res = await get(`comments?part=snippet&textFormat=plainText&maxResults=100&parentId=${encodeURIComponent(threadId)}${page}`);
    items.push(...(res.items ?? []));
    if (!res.nextPageToken) return { items, all: true };
    page = `&pageToken=${encodeURIComponent(res.nextPageToken)}`;
  }
  return { items, all: false };
}

async function saveReplies(userId: number, threadId: string, channelId: string | null, { items, all }: { items: any[]; all: boolean }): Promise<void> {
  const rows = items.map((r) => ({
    comment_id: r.id as string,
    thread_id: threadId,
    author: (r.snippet.authorDisplayName as string) ?? '',
    author_id: (r.snippet.authorChannelId?.value as string) ?? null,
    author_avatar: proxImg(r.snippet.authorProfileImageUrl) ?? null,
    text: (r.snippet.textDisplay as string) ?? '',
    published_at: r.snippet.publishedAt as string,
  }));
  if (rows.length) {
    await sql`INSERT INTO comment_replies ${sql(rows)} ON CONFLICT (comment_id) DO UPDATE SET text = EXCLUDED.text, author = EXCLUDED.author, author_avatar = EXCLUDED.author_avatar`;
  }
  if (all) await sql`DELETE FROM comment_replies WHERE thread_id = ${threadId} AND NOT (comment_id = ANY(${rows.map((r) => r.comment_id)}))`;
  // answers the user wrote on YouTube itself
  const own = channelId ? rows.filter((r) => r.author_id === channelId) : [];
  if (own.length) {
    const [{ video_id }] = await sql<{ video_id: string }[]>`SELECT video_id FROM user_comments WHERE user_id = ${userId} AND thread_id = ${threadId} LIMIT 1`;
    await addComments(userId, own.map((r) => ({ id: r.comment_id, videoId: video_id, text: r.text, createdAt: r.published_at })), true);
  }
}

async function runCheck(userId: number, force: boolean): Promise<void> {
  const due = await sql<{ thread_id: string; reply_count: number | null }[]>`
    SELECT m.thread_id, t.reply_count
    FROM (SELECT thread_id, max(created_at) AS last_at FROM user_comments WHERE user_id = ${userId} GROUP BY thread_id) m
    LEFT JOIN comment_threads t ON t.thread_id = m.thread_id
    WHERE t.checked_at IS NULL OR t.checked_at < now() - CASE
      WHEN t.gone THEN interval '30 days'
      WHEN ${force} THEN interval '1 minute'
      WHEN GREATEST(m.last_at, t.active_at) > now() - interval '30 days' THEN interval '50 minutes'
      ELSE interval '1 day' END
    ORDER BY GREATEST(m.last_at, t.active_at) DESC LIMIT ${MAX_THREADS}`;
  if (!due.length) return;
  const get: Fetch = (path) => ytApi(userId, 'GET', path);
  const account = () => sql<{ channel_id: string | null }[]>`SELECT channel_id FROM google_accounts WHERE user_id = ${userId}`;
  let [acc] = await account();
  if (acc && !acc.channel_id) {
    await findChannel(userId);
    [acc] = await account();
  }
  let budget = MAX_REPLY_FETCHES;
  for (let i = 0; i < due.length; i += BATCH) {
    const batch = due.slice(i, i + BATCH);
    const threads = await fetchThreads(get, batch.map((d) => d.thread_id));
    for (const { thread_id: id, reply_count } of batch) {
      const t = threads.get(id);
      if (!t) {
        await sql`INSERT INTO comment_threads (thread_id, gone, checked_at) VALUES (${id}, true, now()) ON CONFLICT (thread_id) DO UPDATE SET gone = true, checked_at = now()`;
        continue;
      }
      const count: number = t.snippet.totalReplyCount ?? 0;
      const changed = count !== (reply_count ?? 0);
      if (changed && budget <= 0) continue; // stays due
      const top = t.snippet.topLevelComment.snippet;
      const row = { thread_id: id, author: top.authorDisplayName ?? '', author_avatar: proxImg(top.authorProfileImageUrl) ?? null, text: top.textDisplay ?? '', published_at: top.publishedAt ?? null, gone: false };
      await sql`INSERT INTO comment_threads ${sql(row)} ON CONFLICT (thread_id) DO UPDATE SET author = EXCLUDED.author, author_avatar = EXCLUDED.author_avatar, text = EXCLUDED.text, published_at = EXCLUDED.published_at, gone = false`;
      if (changed) {
        budget--;
        try {
          await saveReplies(userId, id, acc?.channel_id ?? null, await fetchReplies(get, id));
        } catch (e) {
          if (!aboutComments(e)) throw e;
        }
      }
      await sql`
        UPDATE comment_threads SET reply_count = ${count}, checked_at = now(),
          active_at = (SELECT max(published_at) FROM comment_replies WHERE thread_id = ${id})
        WHERE thread_id = ${id}`;
    }
  }
}

const checking = new Map<number, Promise<void>>();

/** Looks for new answers; a second call joins the running check. */
export function checkReplies(userId: number, force = false): Promise<void> {
  const running = checking.get(userId);
  if (running) return running;
  const p = runCheck(userId, force).finally(() => checking.delete(userId));
  checking.set(userId, p);
  return p;
}

export function startReplyChecks(log: (m: string) => void): void {
  const pausedUntil = new Map<number, number>();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await sql`DELETE FROM comment_threads t WHERE NOT EXISTS (SELECT 1 FROM user_comments c WHERE c.thread_id = t.thread_id)`;
      const users = await sql<{ user_id: number }[]>`
        SELECT g.user_id::int FROM google_accounts g WHERE EXISTS (SELECT 1 FROM user_comments c WHERE c.user_id = g.user_id)`;
      for (const { user_id } of users) {
        if ((pausedUntil.get(user_id) ?? 0) > Date.now()) continue;
        await checkReplies(user_id).catch((e) => {
          pausedUntil.set(user_id, Date.now() + 3600_000); // quota used up, access revoked, …
          log(`comment replies: ${e?.message ?? e}`);
        });
      }
    } catch (e: any) {
      log(`comment replies: ${e?.message ?? e}`);
    } finally {
      busy = false;
    }
  };
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 10 * 60_000).unref();
}

// ---------- reading ----------

/**
 * `max(added_at)`: what was there when the user last wrote (or imported) isn't news.
 * Answers meant for the user: everything below an own comment; in other
 * people's threads only what mentions the user (YouTube adds the @handle).
 */
const answers = (userId: number) => sql`
  SELECT r.thread_id, r.comment_id, r.published_at,
         (r.found_at > u.comments_seen_at AND r.published_at > m.added_at) AS unread
  FROM (SELECT thread_id, min(created_at) AS first_at, max(added_at) AS added_at, bool_or(comment_id = thread_id) AS own_thread
        FROM user_comments WHERE user_id = ${userId} GROUP BY thread_id) m
  JOIN comment_replies r ON r.thread_id = m.thread_id AND r.published_at >= m.first_at
  JOIN users u ON u.id = ${userId}
  LEFT JOIN google_accounts g ON g.user_id = u.id
  WHERE (g.channel_id IS NULL OR r.author_id IS DISTINCT FROM g.channel_id)
    AND NOT EXISTS (SELECT 1 FROM user_comments o WHERE o.user_id = ${userId} AND o.comment_id = r.comment_id)
    AND (m.own_thread OR g.channel_handle IS NULL OR strpos(lower(r.text), lower(g.channel_handle)) > 0)`;

export async function unreadCount(userId: number): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM (${answers(userId)}) a WHERE a.unread`;
  return r.n;
}

export async function markSeen(userId: number): Promise<void> {
  await sql`UPDATE users SET comments_seen_at = now() WHERE id = ${userId}`;
}

export interface ThreadItem {
  id: string;
  mine: boolean;
  unread: boolean;
  author?: string;
  authorId?: string;
  authorAvatar?: string;
  text: string;
  at: string;
}
export interface MyThread {
  id: string;
  videoId: string;
  videoTitle?: string;
  channelName?: string;
  /** not available on YouTube any more (deleted, hidden, video gone) */
  gone: boolean;
  checked: boolean;
  /** somebody else's comment that the user answered */
  parent?: { author: string; authorAvatar?: string; text: string; at?: string };
  items: ThreadItem[];
  /** older entries left out of very long threads */
  hidden: number;
}

const MAX_ITEMS = 50;

export async function myThreads(userId: number, opts: { limit: number; offset: number; answered: boolean }): Promise<MyThread[]> {
  const threads = await sql<any[]>`
    SELECT m.thread_id, m.video_id, v.title, v.channel_name, t.gone, t.checked_at, t.author, t.author_avatar, t.text, t.published_at
    FROM (SELECT thread_id, min(video_id) AS video_id, max(created_at) AS last_at FROM user_comments WHERE user_id = ${userId} GROUP BY thread_id) m
    LEFT JOIN (SELECT thread_id, max(published_at) AS at FROM (${answers(userId)}) x GROUP BY thread_id) a ON a.thread_id = m.thread_id
    LEFT JOIN comment_threads t ON t.thread_id = m.thread_id
    LEFT JOIN videos v ON v.id = m.video_id
    ${opts.answered ? sql`WHERE a.at IS NOT NULL` : sql``}
    ORDER BY GREATEST(m.last_at, a.at) DESC, m.thread_id LIMIT ${opts.limit} OFFSET ${opts.offset}`;
  if (!threads.length) return [];
  const ids = threads.map((t) => t.thread_id as string);
  const [own, replies, unread] = await Promise.all([
    sql<any[]>`SELECT comment_id, thread_id, text, created_at FROM user_comments WHERE user_id = ${userId} AND thread_id = ANY(${ids})`,
    sql<any[]>`
      SELECT r.* FROM comment_replies r WHERE r.thread_id = ANY(${ids})
        AND r.published_at >= (SELECT min(created_at) FROM user_comments c WHERE c.user_id = ${userId} AND c.thread_id = r.thread_id)`,
    sql<{ comment_id: string }[]>`SELECT comment_id FROM (${answers(userId)}) a WHERE a.unread AND a.thread_id = ANY(${ids})`,
  ]);
  const isUnread = new Set(unread.map((u) => u.comment_id));
  const isOwn = new Set(own.map((o) => o.comment_id));
  return threads.map((t) => {
    const items: ThreadItem[] = [
      ...own.filter((o) => o.thread_id === t.thread_id).map((o) => ({ id: o.comment_id, mine: true, unread: false, text: o.text, at: new Date(o.created_at).toISOString() })),
      ...replies
        .filter((r) => r.thread_id === t.thread_id && !isOwn.has(r.comment_id))
        .map((r) => ({
          id: r.comment_id,
          mine: false,
          unread: isUnread.has(r.comment_id),
          author: r.author,
          authorId: r.author_id ?? undefined,
          authorAvatar: r.author_avatar ?? undefined,
          text: r.text,
          at: new Date(r.published_at).toISOString(),
        })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    return {
      id: t.thread_id,
      videoId: t.video_id,
      videoTitle: t.title ?? undefined,
      channelName: t.channel_name ?? undefined,
      gone: !!t.gone,
      checked: !!t.checked_at,
      parent:
        !isOwn.has(t.thread_id) && t.author
          ? { author: t.author, authorAvatar: t.author_avatar ?? undefined, text: t.text ?? '', at: t.published_at ? new Date(t.published_at).toISOString() : undefined }
          : undefined,
      items: items.slice(-MAX_ITEMS),
      hidden: Math.max(0, items.length - MAX_ITEMS),
    };
  });
}
