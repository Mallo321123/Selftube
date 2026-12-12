import { sql } from './db.js';
import type { FeedItem, VideoItem, VideoKind } from './yt/normalize.js';
import type { Settings } from './settings.js';
import { queueAiCheck, titleLooksAi } from './yt/ai.js';
import { TtlCache } from './util/cache.js';

export interface VideoRow {
  id: string;
  title: string | null;
  channel_id: string | null;
  channel_name: string | null;
  published_at: Date | null;
  duration_s: number | null;
  view_count: string | number | null;
  kind: VideoKind;
  avatar_url?: string | null;
  position_s?: number | null;
  h_duration_s?: number | null;
  ai?: boolean | null;
  scheduled_at?: Date | null;
}

function aiSource(label: boolean | null | undefined, title: string | null | undefined): VideoItem['ai'] {
  return label ? 'label' : titleLooksAi(title) ? 'title' : undefined;
}

export function rowToItem(r: VideoRow): VideoItem {
  return {
    type: 'video',
    id: r.id,
    title: r.title ?? '',
    channelId: r.channel_id ?? undefined,
    channelName: r.channel_name ?? undefined,
    channelAvatar: r.avatar_url || undefined,
    durationS: r.duration_s ?? (r.h_duration_s ? Math.round(r.h_duration_s) : undefined),
    views: r.view_count != null ? Number(r.view_count) : undefined,
    publishedAt: r.published_at ? new Date(r.published_at).toISOString() : undefined,
    kind: r.kind,
    scheduledAt: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : undefined,
    progress: r.position_s != null ? { pos: r.position_s, dur: r.h_duration_s ?? r.duration_s ?? null } : undefined,
    ai: aiSource(r.ai, r.title),
  };
}

export interface VideoMeta {
  id: string;
  title?: string | null;
  channelId?: string | null;
  channelName?: string | null;
  durationS?: number | null;
  kind?: VideoKind | null;
}

/** Stores what we know about a video without overwriting better data. */
export async function rememberVideos(metas: VideoMeta[], needsMetaIfUnknown = false): Promise<void> {
  // merge duplicates – Postgres rejects the same key twice within one upsert
  const merged = new Map<string, VideoMeta>();
  for (const m of metas) {
    const cur = merged.get(m.id);
    merged.set(m.id, cur ? { ...m, ...Object.fromEntries(Object.entries(cur).filter(([, v]) => v != null && v !== '')) } : m);
  }
  const rows = [...merged.values()]
    .filter((m) => /^[\w-]{11}$/.test(m.id))
    .map((m) => ({
      id: m.id,
      title: m.title || null,
      channel_id: m.channelId || null,
      channel_name: m.channelName || null,
      duration_s: m.durationS ? Math.round(m.durationS) : null,
      kind: m.kind ?? 'video',
      needs_meta: needsMetaIfUnknown && !m.title,
    }));
  if (rows.length === 0) return;
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    await sql`
      INSERT INTO videos ${sql(chunk, 'id', 'title', 'channel_id', 'channel_name', 'duration_s', 'kind', 'needs_meta')}
      ON CONFLICT (id) DO UPDATE SET
        title = COALESCE(videos.title, EXCLUDED.title),
        channel_id = COALESCE(videos.channel_id, EXCLUDED.channel_id),
        channel_name = COALESCE(videos.channel_name, EXCLUDED.channel_name),
        duration_s = COALESCE(videos.duration_s, EXCLUDED.duration_s),
        kind = CASE WHEN videos.kind = 'video' AND EXCLUDED.kind <> 'video' THEN EXCLUDED.kind ELSE videos.kind END,
        needs_meta = videos.needs_meta AND EXCLUDED.needs_meta`;
  }
}

/** Adds the user's resume positions to items coming from YouTube. */
export async function attachProgress<T extends FeedItem>(userId: number, items: T[]): Promise<T[]> {
  const ids = items.filter((i) => i.type === 'video').map((i) => i.id);
  if (ids.length === 0) return items;
  const rows = await sql<{ video_id: string; position_s: number; duration_s: number | null }[]>`
    SELECT video_id, position_s, duration_s FROM watch_history WHERE user_id = ${userId} AND video_id = ANY(${ids})`;
  const aiRows = await sql<{ id: string; ai: boolean }[]>`
    SELECT id, ai FROM videos WHERE id = ANY(${ids}) AND ai_checked_at IS NOT NULL`;
  const map = new Map(rows.map((r) => [r.video_id, r]));
  const aiMap = new Map(aiRows.map((r) => [r.id, r.ai]));
  for (const i of items) {
    if (i.type !== 'video') continue;
    const v = i as VideoItem;
    const h = map.get(i.id);
    if (h) v.progress = { pos: h.position_s, dur: h.duration_s ?? v.durationS ?? null };
    v.ai = aiSource(aiMap.get(i.id), v.title);
    if (!aiMap.has(i.id)) unchecked.add(i.id);
  }
  return items;
}

// ids seen in YouTube lists whose AI label we don't know yet (consumed by filterAi)
const unchecked = new Set<string>();

/**
 * Drops AI content if the user wants that. Unknown videos stay visible but get
 * checked in the background, so they are filtered the next time.
 */
export function filterAi<T extends FeedItem>(s: Settings, items: T[]): T[] {
  if (!s.content.hideAi) return items;
  const ids = items.filter((i) => i.type === 'video' && unchecked.has(i.id)).map((i) => i.id);
  for (const id of ids) unchecked.delete(id);
  if (unchecked.size > 5000) unchecked.clear();
  queueAiCheck(ids);
  return items.filter((i) => i.type !== 'video' || !(i as VideoItem).ai);
}

export function allowedKinds(s: Settings): VideoKind[] {
  const k: VideoKind[] = [];
  if (s.content.showVideos) k.push('video');
  if (s.content.showShorts) k.push('short');
  if (s.content.showLive) k.push('live', 'upcoming');
  if (s.content.showPremieres) k.push('premiere');
  return k;
}

/** Filters YouTube-sourced lists according to the user's content settings. */
export function filterKinds<T extends FeedItem>(s: Settings, items: T[]): T[] {
  const kinds = new Set(allowedKinds(s));
  return items.filter((i) => i.type !== 'video' || kinds.has((i as VideoItem).kind));
}

/**
 * "Watched" = played to >= 90 %, or a history entry without position
 * (imported from Takeout – we know it was watched, just not how far).
 */
export function isWatched(i: VideoItem): boolean {
  if (!i.progress) return false;
  if (i.progress.pos < 1) return true;
  const dur = i.progress.dur ?? i.durationS;
  return !!dur && i.progress.pos / dur >= 0.9;
}

/** Remembers channel avatars seen in YouTube responses (no extra requests). */
export async function rememberAvatars(items: FeedItem[]): Promise<void> {
  const seen = new Map<string, { id: string; name: string | null; avatar_url: string }>();
  for (const i of items) {
    if (i.type !== 'video') continue;
    const v = i as VideoItem;
    if (v.channelId && v.channelAvatar && !seen.has(v.channelId)) {
      seen.set(v.channelId, { id: v.channelId, name: v.channelName ?? null, avatar_url: v.channelAvatar });
    }
  }
  if (seen.size === 0) return;
  await sql`
    INSERT INTO channels ${sql([...seen.values()], 'id', 'name', 'avatar_url')}
    ON CONFLICT (id) DO UPDATE SET
      avatar_url = COALESCE(NULLIF(channels.avatar_url, ''), EXCLUDED.avatar_url),
      name = COALESCE(channels.name, EXCLUDED.name)`;
}

// ---------- channel blacklist ----------
export interface Blocked {
  ids: Set<string>;
  /** lower-cased names, for list items that come without a channel ID */
  names: Set<string>;
}

const blockedCache = new TtlCache<Blocked>(1000, 5 * 60_000);

export function blockedChannels(userId: number): Promise<Blocked> {
  return blockedCache.wrap(String(userId), async () => {
    const rows = await sql<{ channel_id: string; name: string | null }[]>`
      SELECT channel_id, name FROM blocked_channels WHERE user_id = ${userId}`;
    return {
      ids: new Set(rows.map((r) => r.channel_id)),
      names: new Set(rows.map((r) => r.name?.trim().toLowerCase()).filter((n): n is string => !!n)),
    };
  });
}

export function invalidateBlocked(userId: number): void {
  blockedCache.delete(String(userId));
}

export function isBlocked(b: Blocked, channelId?: string | null, channelName?: string | null): boolean {
  if (channelId) return b.ids.has(channelId);
  return !!channelName && b.names.has(channelName.trim().toLowerCase());
}

/** Removes videos and channel results of blacklisted channels from suggestions. */
export function dropBlocked<T extends FeedItem>(b: Blocked, items: T[]): T[] {
  if (b.ids.size === 0) return items;
  return items.filter((i) => {
    if (i.type === 'video') return !isBlocked(b, (i as VideoItem).channelId, (i as VideoItem).channelName);
    if (i.type === 'channel') return !b.ids.has(i.id);
    return true;
  });
}

/** Removes videos the user marked as "not interested". */
export async function dropHidden<T extends FeedItem>(userId: number, items: T[]): Promise<T[]> {
  const ids = items.filter((i) => i.type === 'video').map((i) => i.id);
  if (ids.length === 0) return items;
  const rows = await sql<{ video_id: string }[]>`SELECT video_id FROM hidden_videos WHERE user_id = ${userId} AND video_id = ANY(${ids})`;
  const hidden = new Set(rows.map((r) => r.video_id));
  return items.filter((i) => i.type !== 'video' || !hidden.has(i.id));
}
