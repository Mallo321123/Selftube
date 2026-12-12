// Subscription feeds are built from YouTube's public RSS feeds. They are the
// most stable interface YouTube offers (unchanged for many years) and need no
// session, tokens or JavaScript. Per-type upload playlists give us a clean
// split into videos (UULF), shorts (UUSH) and live streams (UULV).

import { XMLParser } from 'fast-xml-parser';
import { request } from 'undici';
import { sql } from '../db.js';
import { config } from '../config.js';
import { mapLimit } from '../util/cache.js';
import { ytDispatcher, yt } from './client.js';
import { normalizeList, parseDuration, proxImg, type VideoKind } from './normalize.js';
import { queueRecentAiChecks } from './ai.js';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });

export interface RssVideo {
  id: string;
  channelId: string;
  channelName: string;
  title: string;
  publishedAt: string;
  views?: number;
  kind: VideoKind;
}

async function fetchText(url: string): Promise<{ status: number; body: string }> {
  const res = await request(url, { dispatcher: ytDispatcher, headersTimeout: 15_000, bodyTimeout: 15_000 });
  return { status: res.statusCode, body: await res.body.text() };
}

export function parseRss(xml: string, kind: VideoKind | null): { title?: string; videos: RssVideo[] } {
  const doc = parser.parse(xml);
  const feed = doc?.feed;
  if (!feed) return { videos: [] };
  const entries = Array.isArray(feed.entry) ? feed.entry : feed.entry ? [feed.entry] : [];
  const authorName: string | undefined = feed.author?.name;
  const videos: RssVideo[] = [];
  for (const e of entries) {
    const id = e['yt:videoId'];
    if (!id) continue;
    const link: string = e.link?.['@href'] ?? '';
    const views = Number(e['media:group']?.['media:community']?.['media:statistics']?.['@views']);
    videos.push({
      id: String(id),
      channelId: String(e['yt:channelId'] ?? ''),
      channelName: String(e.author?.name ?? authorName ?? ''),
      title: String(e.title ?? ''),
      publishedAt: e.published,
      views: Number.isFinite(views) ? views : undefined,
      kind: kind ?? (link.includes('/shorts/') ? 'short' : 'video'),
    });
  }
  return { title: authorName ?? feed.title, videos };
}

const suffix = (channelId: string) => channelId.slice(2);

/** Fetches the latest uploads of one channel (all three kinds). */
export async function fetchChannelFeed(channelId: string): Promise<{ name?: string; videos: RssVideo[] }> {
  const base = 'https://www.youtube.com/feeds/videos.xml?playlist_id=';
  const kinds: [string, VideoKind][] = [
    ['UULF', 'video'],
    ['UUSH', 'short'],
    ['UULV', 'live'],
  ];
  const results = await Promise.allSettled(kinds.map(([p]) => fetchText(base + p + suffix(channelId))));
  let name: string | undefined;
  const videos: RssVideo[] = [];
  let anyOk = false;
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled' || r.value.status !== 200) return;
    anyOk = true;
    const parsed = parseRss(r.value.body, kinds[i][1]);
    name ??= parsed.title;
    videos.push(...parsed.videos);
  });
  if (!anyOk || (results[0].status === 'fulfilled' && results[0].value.status !== 200)) {
    // Fallback: classic channel feed (mixed kinds, shorts detected via link).
    const r = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`);
    if (r.status !== 200) throw new Error(`RSS HTTP ${r.status}`);
    const parsed = parseRss(r.body, null);
    name ??= parsed.title;
    const known = new Set(videos.map((v) => v.id));
    videos.push(...parsed.videos.filter((v) => !known.has(v.id)));
  }
  for (const v of videos) if (!v.channelId) v.channelId = channelId;
  return { name, videos };
}

export async function upsertRssVideos(videos: RssVideo[]): Promise<void> {
  if (videos.length === 0) return;
  const rows = videos.map((v) => ({
    id: v.id,
    channel_id: v.channelId,
    channel_name: v.channelName,
    title: v.title,
    published_at: v.publishedAt,
    view_count: v.views ?? null,
    kind: v.kind,
  }));
  await sql`
    INSERT INTO videos ${sql(rows, 'id', 'channel_id', 'channel_name', 'title', 'published_at', 'view_count', 'kind')}
    ON CONFLICT (id) DO UPDATE SET
      channel_id = EXCLUDED.channel_id,
      channel_name = EXCLUDED.channel_name,
      title = EXCLUDED.title,
      published_at = EXCLUDED.published_at,
      view_count = COALESCE(EXCLUDED.view_count, videos.view_count),
      -- RSS doesn't know premieres and scheduled streams, checkScheduled() does
      kind = CASE WHEN videos.kind IN ('premiere', 'upcoming') AND EXCLUDED.kind IN ('video', 'live') THEN videos.kind ELSE EXCLUDED.kind END,
      needs_meta = false,
      updated_at = now()`;
}

/** Kind of a video according to YouTube's player data. */
export function scheduledKind(bi: { is_upcoming?: boolean; is_live?: boolean; is_live_content?: boolean }, current: VideoKind): VideoKind {
  if (bi.is_upcoming || bi.is_live) return !bi.is_live_content ? 'premiere' : bi.is_upcoming ? 'upcoming' : 'live';
  // over: a premiere is a normal video now, a stream a past stream
  return current === 'premiere' ? 'video' : current === 'upcoming' ? 'live' : current;
}

/**
 * RSS lists premieres and scheduled streams like normal videos (with 0 views).
 * New videos without views are looked up once; scheduled ones again when they
 * should have started, until they are over.
 */
export async function checkScheduled(limit = 10): Promise<void> {
  const rows = await sql<{ id: string; kind: VideoKind }[]>`
    SELECT id, kind FROM videos
    WHERE (view_count = 0 AND live_checked_at IS NULL AND kind IN ('video', 'live') AND published_at > now() - interval '14 days')
       OR (kind IN ('premiere', 'upcoming') AND (scheduled_at IS NULL OR scheduled_at < now())
           AND (live_checked_at IS NULL OR live_checked_at < now() - interval '5 minutes'))
    ORDER BY published_at DESC NULLS LAST LIMIT ${limit}`;
  if (rows.length === 0) return;
  const session = await yt();
  await mapLimit(rows, 3, async (r) => {
    try {
      const bi: any = (await session.getBasicInfo(r.id, { client: 'MWEB' })).basic_info ?? {};
      const kind = scheduledKind(bi, r.kind);
      const at: Date | null = bi.is_upcoming && bi.start_timestamp instanceof Date ? bi.start_timestamp : null;
      const keep = kind === 'premiere' || kind === 'upcoming';
      await sql`
        UPDATE videos SET kind = ${kind}, scheduled_at = ${at ? sql`${at}` : keep ? sql`scheduled_at` : sql`NULL`},
          duration_s = COALESCE(duration_s, ${kind === 'video' && bi.duration ? bi.duration : null}), live_checked_at = now()
        WHERE id = ${r.id}`;
    } catch {
      await sql`UPDATE videos SET live_checked_at = now() WHERE id = ${r.id}`;
    }
  });
}

/** Fills in missing durations from the uploads playlist (one InnerTube call). */
async function fillDurations(channelId: string): Promise<void> {
  const missing = await sql<{ id: string }[]>`
    SELECT id FROM videos WHERE channel_id = ${channelId} AND kind = 'video' AND duration_s IS NULL
    ORDER BY published_at DESC NULLS LAST LIMIT 50`;
  if (missing.length === 0) return;
  try {
    const p: any = await (await yt()).getPlaylist(`UULF${suffix(channelId)}`);
    const items = normalizeList(p.items ?? p.videos ?? []);
    const rows = items
      .filter((i): i is any => i.type === 'video' && !!i.durationS)
      .map((i) => ({ id: i.id, d: i.durationS as number }));
    for (const r of rows) await sql`UPDATE videos SET duration_s = ${r.d} WHERE id = ${r.id} AND duration_s IS NULL`;
  } catch {
    /* durations are cosmetic – ignore */
  }
}

export async function refreshChannel(channelId: string): Promise<number> {
  try {
    const { name, videos } = await fetchChannelFeed(channelId);
    await upsertRssVideos(videos);
    const intervalMin = config.feedRefreshMinutes;
    const jitter = Math.floor(Math.random() * intervalMin * 0.3);
    await sql`
      UPDATE channels SET
        name = COALESCE(${name ?? null}, name),
        last_fetched_at = now(),
        next_fetch_at = now() + make_interval(mins => ${intervalMin + jitter}),
        fail_count = 0,
        last_error = NULL
      WHERE id = ${channelId}`;
    await fillDurations(channelId);
    return videos.length;
  } catch (e: any) {
    await sql`
      UPDATE channels SET
        fail_count = fail_count + 1,
        last_error = ${String(e?.message ?? e).slice(0, 300)},
        next_fetch_at = now() + make_interval(mins => LEAST(720, 5 * power(2, LEAST(fail_count, 8))::int))
      WHERE id = ${channelId}`;
    throw e;
  }
}

/** Ensures channel rows exist (e.g. before subscribing). */
export async function ensureChannels(rows: { id: string; name?: string | null }[]): Promise<void> {
  if (rows.length === 0) return;
  // one row per ID – Postgres rejects duplicate keys within a single upsert
  const byId = new Map<string, { id: string; name: string | null }>();
  for (const r of rows) byId.set(r.id, { id: r.id, name: r.name ?? byId.get(r.id)?.name ?? null });
  const data = [...byId.values()];
  await sql`
    INSERT INTO channels ${sql(data, 'id', 'name')}
    ON CONFLICT (id) DO UPDATE SET name = COALESCE(channels.name, EXCLUDED.name)`;
}

/** Loads avatar/handle for channels that don't have one yet. */
export async function enrichChannel(channelId: string): Promise<void> {
  const ch: any = await (await yt()).getChannel(channelId);
  const md = ch.metadata ?? {};
  const header = ch.header;
  const rows: any[] = header?.content?.metadata?.metadata_rows ?? [];
  const parts: string[] = rows.flatMap((r) => (r.metadata_parts ?? []).map((p: any) => p?.text?.text)).filter(Boolean);
  const avatar = header?.content?.image?.avatar?.image ?? md.avatar;
  const url = Array.isArray(avatar) ? [...avatar].sort((a, b) => (a.width ?? 0) - (b.width ?? 0)).find((a) => a.width >= 64)?.url ?? avatar[0]?.url : undefined;
  await sql`
    UPDATE channels SET
      name = COALESCE(${md.title ?? null}, name),
      avatar_url = ${proxImg(url) ?? ''},
      handle = ${parts.find((p) => p.startsWith('@')) ?? null},
      subscriber_text = ${parts.find((p) => /abonn|subscri/i.test(p)) ?? null}
    WHERE id = ${channelId}`;
}

/** Fetches title/channel for videos only known by ID (e.g. imported playlists) via oEmbed. */
export async function enrichVideoMeta(id: string): Promise<void> {
  const res = await request(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
    { dispatcher: ytDispatcher, headersTimeout: 10_000, bodyTimeout: 10_000 },
  );
  if (res.statusCode === 200) {
    const j: any = await res.body.json();
    await sql`UPDATE videos SET title = COALESCE(title, ${j.title ?? null}), channel_name = COALESCE(channel_name, ${j.author_name ?? null}), needs_meta = false WHERE id = ${id}`;
  } else {
    await res.body.dump();
    if (res.statusCode === 404 || res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 400) {
      await sql`UPDATE videos SET needs_meta = false WHERE id = ${id}`;
    } else {
      throw new Error(`oEmbed HTTP ${res.statusCode}`);
    }
  }
}

// ---------- background scheduler ----------
let running = false;

async function tick(log: (m: string) => void) {
  if (running) return;
  running = true;
  try {
    const due = await sql<{ id: string }[]>`
      SELECT c.id FROM channels c
      WHERE c.next_fetch_at <= now() AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.channel_id = c.id)
      ORDER BY c.next_fetch_at LIMIT 60`;
    if (due.length) {
      let ok = 0;
      await mapLimit(due, config.feedConcurrency, async (c) => {
        try {
          await refreshChannel(c.id);
          ok++;
        } catch {}
      });
      log(`feed refresh: ${ok}/${due.length} channels ok`);
    }

    const noAvatar = await sql<{ id: string }[]>`
      SELECT c.id FROM channels c
      WHERE c.avatar_url IS NULL AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.channel_id = c.id)
      LIMIT 8`;
    await mapLimit(noAvatar, 2, async (c) => {
      try {
        await enrichChannel(c.id);
      } catch {
        await sql`UPDATE channels SET avatar_url = '' WHERE id = ${c.id}`;
      }
    });

    const needMeta = await sql<{ id: string }[]>`SELECT id FROM videos WHERE needs_meta LIMIT 40`;
    await mapLimit(needMeta, 4, async (v) => {
      try {
        await enrichVideoMeta(v.id);
      } catch {}
    });

    await checkScheduled().catch(() => {});
    await queueRecentAiChecks();
  } catch (e: any) {
    log(`scheduler error: ${e?.message ?? e}`);
  } finally {
    running = false;
  }
}

export function startScheduler(log: (m: string) => void): NodeJS.Timeout {
  setTimeout(() => void tick(log), 5_000);
  return setInterval(() => void tick(log), 30_000);
}

