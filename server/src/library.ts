import { sql } from './db.js';
import type { FeedItem, VideoItem, VideoKind } from './yt/normalize.js';
import type { Settings } from './settings.js';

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
    progress: r.position_s != null ? { pos: r.position_s, dur: r.h_duration_s ?? r.duration_s ?? null } : undefined,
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
  const rows = metas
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
  const map = new Map(rows.map((r) => [r.video_id, r]));
  for (const i of items) {
    if (i.type !== 'video') continue;
    const h = map.get(i.id);
    if (h) (i as VideoItem).progress = { pos: h.position_s, dur: h.duration_s ?? (i as VideoItem).durationS ?? null };
  }
  return items;
}

export function allowedKinds(s: Settings): VideoKind[] {
  const k: VideoKind[] = [];
  if (s.content.showVideos) k.push('video');
  if (s.content.showShorts) k.push('short');
  if (s.content.showLive) k.push('live', 'upcoming');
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
