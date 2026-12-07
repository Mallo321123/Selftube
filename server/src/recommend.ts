// Recommendations without Google: related videos of what the user really
// watched, weighted by how much they liked the source and the channel.

import { sql } from './db.js';
import { mapLimit, TtlCache } from './util/cache.js';
import { getVideoDetails } from './yt/info.js';
import type { VideoItem } from './yt/normalize.js';

const DAY = 86_400_000;
const SEEDS = 8;
/** seeds that are always the best ones; the rest is drawn at random for variety */
const FIXED_SEEDS = 5;
const MAX_ITEMS = 60;

export interface Watched {
  id: string;
  channelId: string | null;
  /** last watched, ms */
  at: number;
  pos: number;
  dur: number | null;
  /** seconds really played (0 for imports and older entries) */
  seconds: number;
  liked: boolean;
}

/**
 * How much of the video was watched: 0.05–1, -1 = abandoned,
 * null = unknown (imported history, or it was only just started).
 */
export function engagement(w: Watched, now: number): number | null {
  if (w.liked) return 1;
  if (!w.dur || (w.pos < 1 && w.seconds === 0)) return null;
  const pos = Math.min(1, w.pos / w.dur);
  const played = Math.min(1, w.seconds / w.dur);
  // position alone is fooled by jumping ahead, playing time alone by fast playback
  const share = w.seconds > 0 ? (pos + played) / 2 : pos;
  const abandoned = w.seconds > 0 ? w.seconds < 30 && share < 0.5 : share < 0.05;
  if (abandoned) return now - w.at < 10 * 60_000 ? null : -1;
  return Math.max(0.05, share);
}

const decay = (now: number, at: number, halfLifeDays: number) => 0.5 ** (Math.max(0, now - at) / DAY / halfLifeDays);

/** Opinion about each channel from -1 (always abandoned) to 1 (always watched to the end). */
export function channelAffinity(watched: Watched[], hidden: { channelId: string | null; at: number }[], now: number): Map<string, number> {
  const acc = new Map<string, { sum: number; weight: number }>();
  const add = (channelId: string | null, value: number, weight: number) => {
    if (!channelId) return;
    const a = acc.get(channelId) ?? { sum: 0, weight: 0 };
    a.sum += value * weight;
    a.weight += weight;
    acc.set(channelId, a);
  };
  for (const w of watched) {
    const e = engagement(w, now);
    if (e != null) add(w.channelId, e < 0 ? -1 : (e - 0.25) / 0.75, decay(now, w.at, 45));
  }
  for (const h of hidden) add(h.channelId, -1, 1.5 * decay(now, h.at, 90));
  // "+ 1": a single video says little about a channel
  return new Map([...acc].map(([id, a]) => [id, Math.max(-1, Math.min(1, a.sum / (a.weight + 1)))]));
}

export interface Seed {
  id: string;
  weight: number;
}

/** The videos whose related lists are used: watched properly and recently, at most 2 per channel. */
export function pickSeeds(watched: Watched[], hidden: Set<string>, now: number, random: () => number = Math.random): Seed[] {
  const perChannel = new Map<string, number>();
  const pool = watched
    .map((w) => ({ w, e: engagement(w, now) }))
    .filter(({ w, e }) => e !== -1 && !hidden.has(w.id))
    .map(({ w, e }) => ({ id: w.id, channelId: w.channelId, weight: (e ?? 0.3) * decay(now, w.at, 14) }))
    .sort((a, b) => b.weight - a.weight)
    .filter((s) => {
      if (!s.channelId) return true;
      const n = perChannel.get(s.channelId) ?? 0;
      perChannel.set(s.channelId, n + 1);
      return n < 2;
    });
  const seeds = pool.slice(0, FIXED_SEEDS);
  const rest = pool.slice(FIXED_SEEDS, FIXED_SEEDS + 30);
  while (seeds.length < SEEDS && rest.length) seeds.push(...rest.splice(Math.floor(random() * rest.length), 1));
  // relative to the best one, with a floor: after a long break everything is old
  const best = seeds[0]?.weight || 1;
  return seeds.map((s) => ({ id: s.id, weight: Math.max(0.2, s.weight / best) }));
}

/** Merges the related lists: high positions, good seeds, several seeds and liked channels count. */
export function rank(lists: { seed: Seed; items: VideoItem[] }[], affinity: Map<string, number>): VideoItem[] {
  const seeds = new Set(lists.map((l) => l.seed.id));
  const cand = new Map<string, { item: VideoItem; score: number }>();
  for (const { seed, items } of lists) {
    items.slice(0, 25).forEach((item, i) => {
      if (seeds.has(item.id)) return;
      const c = cand.get(item.id) ?? { item, score: 0 };
      c.score += seed.weight / (i + 4);
      cand.set(item.id, c);
    });
  }
  const pool = [...cand.values()];
  for (const c of pool) c.score *= Math.max(0.05, 1 + (affinity.get(c.item.channelId ?? '') ?? 0));
  // greedy, so one channel can't fill the page
  const used = new Map<string, number>();
  const channel = (v: VideoItem) => v.channelId ?? v.channelName ?? v.id;
  const value = (c: { item: VideoItem; score: number }) => c.score * 0.7 ** (used.get(channel(c.item)) ?? 0);
  const out: VideoItem[] = [];
  while (pool.length && out.length < MAX_ITEMS) {
    let best = 0;
    for (let i = 1; i < pool.length; i++) if (value(pool[i]) > value(pool[best])) best = i;
    const [c] = pool.splice(best, 1);
    used.set(channel(c.item), (used.get(channel(c.item)) ?? 0) + 1);
    out.push({ ...c.item });
  }
  return out;
}

const recCache = new TtlCache<VideoItem[]>(500, 60 * 60_000);

export function forgetRecommendations(userId: number): void {
  recCache.delete(String(userId));
}

export function recommendations(userId: number): Promise<VideoItem[]> {
  return recCache.wrap(
    String(userId),
    async () => {
      const rows = await sql<{ id: string; channel_id: string | null; at: Date; pos: number; dur: number | null; seconds: number; liked: boolean }[]>`
        SELECT h.video_id AS id, v.channel_id, h.last_watched_at AS at, h.position_s::float8 AS pos,
          COALESCE(h.duration_s, v.duration_s)::float8 AS dur,
          COALESCE((SELECT sum(t.seconds) FROM watch_time t WHERE t.user_id = h.user_id AND t.video_id = h.video_id), 0)::float8 AS seconds,
          EXISTS (SELECT 1 FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
                  WHERE p.user_id = h.user_id AND p.special = 'liked' AND i.video_id = h.video_id) AS liked
        FROM watch_history h LEFT JOIN videos v ON v.id = h.video_id
        WHERE h.user_id = ${userId} AND COALESCE(v.kind, 'video') = 'video'
        ORDER BY h.last_watched_at DESC LIMIT 400`;
      const hidden = await sql<{ video_id: string; channel_id: string | null; created_at: Date }[]>`
        SELECT video_id, channel_id, created_at FROM hidden_videos WHERE user_id = ${userId}`;
      const now = Date.now();
      const watched = rows.map((r) => ({ id: r.id, channelId: r.channel_id, at: r.at.getTime(), pos: r.pos, dur: r.dur, seconds: r.seconds, liked: r.liked }));
      const affinity = channelAffinity(watched, hidden.map((h) => ({ channelId: h.channel_id, at: h.created_at.getTime() })), now);
      const seeds = pickSeeds(watched, new Set(hidden.map((h) => h.video_id)), now);
      const lists = await mapLimit(seeds, 4, async (seed) => ({
        seed,
        items: await getVideoDetails(seed.id).then(
          (d) => d.related.filter((i): i is VideoItem => i.type === 'video'),
          () => [] as VideoItem[],
        ),
      }));
      return rank(lists, affinity);
    },
    (v) => (v.length ? 60 : 2) * 60_000, // YouTube didn't answer: try again soon
  );
}
