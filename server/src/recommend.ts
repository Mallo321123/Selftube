// Recommendations without Google: related videos of what the user really
// watched, weighted by how much they liked the source and the channel.
// Scrolling on the home page keeps exploring from there (see Explorer).

import { randomUUID } from 'node:crypto';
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

/** Videos per page while scrolling, and related lists fetched for each page. */
const PAGE = 24;
const PAGE_SEEDS = 4;
/** Finds further away aren't used as sources: a longer chain gets stuck in a single corner of YouTube. */
const MAX_HOP = 3;

interface Found {
  item: VideoItem;
  score: number;
  /** steps away from the user's own history: 1 = related to something watched */
  hop: number;
}

interface PageSeed {
  id: string;
  channelId: string | null;
  hop: number;
}

/** One user's way down the home page: what was found, shown and already used as a source. */
export interface Explorer {
  pool: Map<string, Found>;
  shown: Set<string>;
  /** possible sources: everything found so far */
  found: Map<string, PageSeed>;
  history: { id: string; channelId: string | null; at: number; liking: number }[];
  usedSeeds: Set<string>;
  seedChannels: Map<string, number>;
  shownChannels: Map<string, number>;
  affinity: Map<string, number>;
}

const channelOf = (v: VideoItem) => v.channelId ?? v.channelName ?? v.id;
const count = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

function weightedPick<T>(items: T[], weight: (t: T) => number, random: () => number): T | undefined {
  const weights = items.map(weight);
  let x = random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) if ((x -= weights[i]) < 0) return items[i];
  return items[items.length - 1];
}

/**
 * The sources for a page. The further down, the older the interests that count,
 * and the more sources are finds instead of watched videos. At least one stays
 * with the history, so the page doesn't drift off into what everybody watches.
 */
export function pageSeeds(ex: Explorer, level: number, now: number, random: () => number = Math.random): PageSeed[] {
  const fresh = (channelId: string | null) => 0.3 ** (ex.seedChannels.get(channelId ?? '') ?? 0);
  const halfLife = 14 * 2 ** Math.min(level, 8);
  const fromHistory = () => {
    const c = weightedPick(
      ex.history.filter((h) => !ex.usedSeeds.has(h.id)),
      (h) => h.liking * (0.01 + decay(now, h.at, halfLife)) * fresh(h.channelId),
      random,
    );
    return c && { id: c.id, channelId: c.channelId, hop: 0 };
  };
  const fromFinds = () =>
    weightedPick(
      [...ex.found.values()].filter((f) => f.hop <= MAX_HOP && !ex.usedSeeds.has(f.id) && (ex.affinity.get(f.channelId ?? '') ?? 0) >= 0),
      (f) => f.hop ** Math.min(1, level / 6) * fresh(f.channelId),
      random,
    );
  const finds = Math.min(PAGE_SEEDS - 1, Math.ceil(level / 2));
  const out: PageSeed[] = [];
  for (let i = 0; i < PAGE_SEEDS; i++) {
    const s = i < finds ? (fromFinds() ?? fromHistory()) : (fromHistory() ?? fromFinds());
    if (!s) break;
    ex.usedSeeds.add(s.id);
    if (s.channelId) count(ex.seedChannels, s.channelId);
    out.push(s);
  }
  return out;
}

export function addFinds(ex: Explorer, hop: number, items: VideoItem[]): void {
  items.slice(0, 25).forEach((item, i) => {
    if (!ex.found.has(item.id)) ex.found.set(item.id, { id: item.id, channelId: item.channelId ?? null, hop });
    if (ex.shown.has(item.id)) return;
    const f = ex.pool.get(item.id) ?? { item, score: 0, hop };
    f.score += 1 / (i + 4);
    ex.pool.set(item.id, f);
  });
}

/** The next videos. Further down, distant finds gain and the liked channels lose their lead. */
export function takePage(ex: Explorer, level: number): VideoItem[] {
  const value = (f: Found) => {
    const a = ex.affinity.get(f.item.channelId ?? '') ?? 0;
    const liking = Math.max(0.05, 1 + (a > 0 ? a / (1 + level / 2) : a));
    return f.score * liking * (1 + (f.hop - 1) * Math.min(level, 6) * 0.1) * 0.5 ** (ex.shownChannels.get(channelOf(f.item)) ?? 0);
  };
  const out: VideoItem[] = [];
  while (ex.pool.size && out.length < PAGE) {
    let best: Found | undefined;
    let bestValue = -1;
    for (const f of ex.pool.values()) {
      const x = value(f);
      if (x > bestValue) (best = f), (bestValue = x);
    }
    ex.pool.delete(best!.item.id);
    ex.shown.add(best!.item.id);
    count(ex.shownChannels, channelOf(best!.item));
    out.push({ ...best!.item });
  }
  return out;
}

const related = (id: string): Promise<VideoItem[] | null> =>
  getVideoDetails(id).then(
    (d) => d.related.filter((i): i is VideoItem => i.type === 'video'),
    () => null,
  );

interface Base {
  items: VideoItem[];
  lists: { seed: Seed; items: VideoItem[] }[];
  history: Explorer['history'];
  hidden: string[];
  affinity: Map<string, number>;
}

const recCache = new TtlCache<Base>(500, 60 * 60_000);
const explorers = new TtlCache<Explorer>(200, 2 * 60 * 60_000);


export function forgetRecommendations(userId: number): void {
  recCache.delete(String(userId));
}

function newExplorer(base: Base): Explorer {
  const ex: Explorer = {
    pool: new Map(),
    shown: new Set([...base.items.map((i) => i.id), ...base.history.map((h) => h.id), ...base.hidden]),
    found: new Map(),
    history: base.history.filter((h) => h.liking > 0),
    usedSeeds: new Set([...base.lists.map((l) => l.seed.id), ...base.hidden]),
    seedChannels: new Map(),
    shownChannels: new Map(),
    affinity: base.affinity,
  };
  for (const i of base.items) count(ex.shownChannels, channelOf(i));
  for (const l of base.lists) addFinds(ex, 1, l.items);
  return ex;
}

/**
 * More recommendations for page `level` (1, 2, …) below the first ones. `token`
 * continues where the last page stopped; an unknown one (restart) starts anew.
 */
export async function exploreMore(userId: number, token: string | undefined, level: number): Promise<{ items: VideoItem[]; token: string }> {
  const id = token ?? randomUUID();
  const key = `${userId}:${id}`;
  const ex = explorers.get(key) ?? newExplorer(await baseFor(userId));
  explorers.set(key, ex);
  const seeds = pageSeeds(ex, level, Date.now());
  const lists = await mapLimit(seeds, PAGE_SEEDS, (s) => related(s.id));
  lists.forEach((items, i) => items && addFinds(ex, seeds[i].hop + 1, items));
  if (seeds.length && lists.every((l) => !l) && ex.pool.size === 0) {
    throw Object.assign(new Error('YouTube antwortet gerade nicht'), { statusCode: 502 });
  }
  return { items: takePage(ex, level), token: id };
}

export const recommendations = (userId: number): Promise<VideoItem[]> => baseFor(userId).then((b) => b.items);

function baseFor(userId: number): Promise<Base> {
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
      const blocked = await sql<{ channel_id: string }[]>`SELECT channel_id FROM blocked_channels WHERE user_id = ${userId}`;
      const now = Date.now();
      const watched = rows.map((r) => ({ id: r.id, channelId: r.channel_id, at: r.at.getTime(), pos: r.pos, dur: r.dur, seconds: r.seconds, liked: r.liked }));
      const affinity = channelAffinity(watched, hidden.map((h) => ({ channelId: h.channel_id, at: h.created_at.getTime() })), now);
      for (const b of blocked) affinity.set(b.channel_id, -1); // not even as a source
      const seeds = pickSeeds(watched, new Set(hidden.map((h) => h.video_id)), now);
      const lists = await mapLimit(seeds, 4, async (seed) => ({
        seed,
        items: (await related(seed.id)) ?? [],
      }));
      const history = watched.map((w) => {
        const e = engagement(w, now);
        return { id: w.id, channelId: w.channelId, at: w.at, liking: e === -1 ? 0 : (e ?? 0.3) };
      });
      return { items: rank(lists, affinity), lists, history, hidden: hidden.map((h) => h.video_id), affinity };
    },
    (v) => (v.items.length ? 60 : 2) * 60_000, // YouTube didn't answer: try again soon
  );
}
