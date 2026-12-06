// Community data from the SponsorBlock team (DeArrow) and Return YouTube Dislike.
// Both are fetched by the server, so these services never see the viewer's IP.
import { createHash } from 'node:crypto';
import { request } from 'undici';
import { config } from '../config.js';
import { TtlCache } from '../util/cache.js';
import type { FeedItem, VideoItem } from './normalize.js';
import type { Settings } from '../settings.js';

// ---------- DeArrow ----------
export interface Branding {
  title?: string;
  /** frame time for the replacement thumbnail */
  thumbTime?: number;
}

interface Submission {
  title?: string;
  timestamp?: number | null;
  original: boolean;
  votes: number;
  locked: boolean;
}

/** Same rule as the DeArrow extension: the best entry that isn't voted down; "original" means keep YouTube's. */
export function pickBranding(entry: { titles?: Submission[]; thumbnails?: Submission[] } | undefined): Branding {
  if (!entry) return {};
  const ok = (s: Submission) => s.locked || s.votes >= 0;
  const t = entry.titles?.find(ok);
  const th = entry.thumbnails?.find(ok);
  return {
    title: t && !t.original && t.title ? formatTitle(t.title) : undefined,
    thumbTime: th && !th.original && typeof th.timestamp === 'number' ? th.timestamp : undefined,
  };
}

/** DeArrow marks words that must keep their casing with ">" – not meant to be shown. */
export function formatTitle(t: string): string {
  return t.replace(/(^|\s)>(?=\S)/g, '$1').trim();
}

// keyed by hash prefix: one response covers every video with that prefix
const prefixCache = new TtlCache<Record<string, any>>(5000, 60 * 60_000);

// at most 6 parallel requests to the DeArrow server
let active = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 6) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const FAILED = { __failed: true };

async function fetchPrefix(prefix: string): Promise<Record<string, any>> {
  return prefixCache.wrap(
    prefix,
    () =>
      slot(async () => {
        try {
          const res = await request(`${config.sponsorblockApi}/api/branding/${prefix}`, { headersTimeout: 4000, bodyTimeout: 4000 });
          if (res.statusCode !== 200) {
            await res.body.dump();
            return res.statusCode === 404 ? {} : FAILED;
          }
          return (await res.body.json()) as Record<string, any>;
        } catch {
          return FAILED;
        }
      }),
    // don't hammer a server that is down: remember failures for 5 minutes
    (v) => (v === FAILED ? 5 * 60_000 : 60 * 60_000),
  );
}

const prefixOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 4);

/** k-anonymous lookup (only a 4-char hash prefix leaves the server). */
export async function getBranding(id: string): Promise<Branding> {
  return pickBranding((await fetchPrefix(prefixOf(id)))[id]);
}

export function dearrowThumbUrl(id: string, time: number, duration?: number): string {
  return `/api/dearrow/thumb/${id}?t=${Math.round(time * 1000) / 1000}${duration ? `&d=${Math.round(duration)}` : ''}`;
}

/**
 * Replaces titles/thumbnails in a list. Waits at most `deadlineMs` so a slow
 * DeArrow server never stalls the page; late answers are cached for next time.
 */
export async function applyDeArrow<T extends FeedItem>(s: Settings, items: T[], deadlineMs = 1200): Promise<T[]> {
  const { dearrowTitles, dearrowThumbs } = s.extras;
  if (!dearrowTitles && !dearrowThumbs) return items;
  // work on copies: list items often live in shared caches
  const out = items.map((i) => (i.type === 'video' ? { ...i } : i)) as T[];
  const videos = out.filter((i) => i.type === 'video') as unknown as VideoItem[];
  const lookups = Promise.all(
    videos.map(async (v) => {
      const b = await getBranding(v.id);
      if (dearrowTitles && b.title && b.title !== v.title) {
        v.originalTitle = v.title;
        v.title = b.title;
      }
      if (dearrowThumbs && b.thumbTime != null) v.thumbnail = dearrowThumbUrl(v.id, b.thumbTime, v.durationS);
    }),
  );
  await Promise.race([lookups, new Promise((r) => setTimeout(r, deadlineMs))]);
  return out;
}

// ---------- Return YouTube Dislike ----------
export interface Votes {
  likes: number;
  dislikes: number;
  rating: number;
}

const rydCache = new TtlCache<Votes | null>(5000, 60 * 60_000);

export function getVotes(id: string): Promise<Votes | null> {
  return rydCache.wrap(id, async () => {
    try {
      const res = await request(`${config.rydApi}/votes?videoId=${id}`, { headersTimeout: 5000, bodyTimeout: 5000 });
      if (res.statusCode !== 200) {
        await res.body.dump();
        return null;
      }
      const d: any = await res.body.json();
      return { likes: Number(d.likes) || 0, dislikes: Number(d.dislikes) || 0, rating: Number(d.rating) || 0 };
    } catch {
      return null;
    }
  });
}
