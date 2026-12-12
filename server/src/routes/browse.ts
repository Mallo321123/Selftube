import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from '../db.js';
import { requireUser } from '../auth.js';
import { attachProgress, blockedChannels, dropBlocked, filterAi, filterKinds, rememberAvatars } from '../library.js';
import type { AuthUser } from '../auth.js';
import { ensureChannels, enrichChannel } from '../yt/feeds.js';
import type { FeedItem } from '../yt/normalize.js';
import { letterAvatarSvg } from '../util/thumbs.js';
import { applyDeArrow } from '../yt/community.js';
import { getChannel, getChannelAbout, getChannelTab, getYtPlaylist, nextPage, resolveChannelId, search, suggestions, type ChannelTab } from '../yt/info.js';

/**
 * Progress + AI label. `ai` applies the user's AI filter, `blocked` the channel
 * blacklist (only for suggestions/search – not on a channel's own page).
 */
async function withProgress(user: AuthUser, items: FeedItem[], f: { ai?: boolean; blocked?: boolean } = {}) {
  void rememberAvatars(items).catch(() => {});
  if (f.blocked) items = dropBlocked(await blockedChannels(user.id), items);
  const out = await attachProgress(user.id, items);
  return applyDeArrow(user.settings, f.ai ? filterAi(user.settings, out) : out);
}

// On-demand avatar lookup for channels we only know by ID (history, playlists).
const avatarInflight = new Map<string, Promise<string>>();
let avatarActive = 0;
const avatarQueue: (() => void)[] = [];
async function withAvatarSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (avatarActive >= 3) await new Promise<void>((r) => avatarQueue.push(r));
  avatarActive++;
  try {
    return await fn();
  } finally {
    avatarActive--;
    avatarQueue.shift()?.();
  }
}

async function channelAvatar(id: string): Promise<string> {
  const [row] = await sql<{ avatar_url: string | null }[]>`SELECT avatar_url FROM channels WHERE id = ${id}`;
  if (row && row.avatar_url !== null) return row.avatar_url;
  let p = avatarInflight.get(id);
  if (!p) {
    p = withAvatarSlot(async () => {
      await ensureChannels([{ id }]);
      try {
        await enrichChannel(id);
      } catch {
        await sql`UPDATE channels SET avatar_url = '' WHERE id = ${id} AND avatar_url IS NULL`;
      }
      const [r] = await sql<{ avatar_url: string | null }[]>`SELECT avatar_url FROM channels WHERE id = ${id}`;
      return r?.avatar_url ?? '';
    }).finally(() => avatarInflight.delete(id));
    avatarInflight.set(id, p);
  }
  return p;
}

const pickers: Record<string, (o: any) => any[]> = {
  search: (o) => o.results ?? [],
  videos: (o) => o.videos ?? [],
  playlists: (o) => o.playlists ?? o.videos ?? [],
  playlist: (o) => o.items ?? o.videos ?? [],
};

export async function browseRoutes(app: FastifyInstance) {
  app.get('/api/search', async (req) => {
    const user = requireUser(req);
    const q = z
      .object({
        q: z.string().min(1).max(200),
        type: z.enum(['all', 'video', 'shorts', 'channel', 'playlist']).default('all'),
        sort: z.enum(['relevance', 'popularity']).optional(),
        date: z.enum(['all', 'today', 'week', 'month', 'year']).optional(),
        duration: z.enum(['all', 'under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins']).optional(),
      })
      .parse(req.query);
    const filters: Record<string, any> = { type: q.type };
    if (q.sort) filters.prioritize = q.sort;
    if (q.date) filters.upload_date = q.date;
    if (q.duration) filters.duration = q.duration;
    const res = await search(q.q, filters);
    return { ...res, items: await withProgress(user, filterKinds(user.settings, res.items), { ai: true, blocked: true }) };
  });

  app.get('/api/search/suggestions', async (req) => {
    requireUser(req);
    const { q } = z.object({ q: z.string().max(200) }).parse(req.query);
    if (!q.trim()) return [];
    return suggestions(q);
  });

  /** Generic "load more" for any YouTube-backed list. */
  app.get('/api/more', async (req) => {
    const user = requireUser(req);
    const { t, kind } = z.object({ t: z.string(), kind: z.enum(['search', 'videos', 'playlists', 'playlist']) }).parse(req.query);
    const res = await nextPage(t, pickers[kind]);
    return { ...res, items: await withProgress(user, filterKinds(user.settings, res.items), { ai: kind !== 'playlist', blocked: kind === 'search' }) };
  });

  app.get('/api/channels/:id/avatar', async (req, reply) => {
    requireUser(req);
    const { id } = z.object({ id: z.string().regex(/^UC[\w-]{22}$/) }).parse(req.params);
    const url = await channelAvatar(id);
    if (!url) {
      // Letter avatar instead of a 404 (keeps reverse-proxy error counters quiet).
      const [row] = await sql<{ name: string | null }[]>`SELECT name FROM channels WHERE id = ${id}`;
      return reply.header('content-type', 'image/svg+xml').header('cache-control', 'private, max-age=86400').send(letterAvatarSvg(row?.name));
    }
    return reply.header('cache-control', 'private, max-age=86400').redirect(url);
  });

  app.get('/api/channels/:id', async (req) => {
    const user = requireUser(req);
    const id = await resolveChannelId(String((req.params as any).id));
    const details = await getChannel(id);
    const sub = await sql`SELECT 1 FROM subscriptions WHERE user_id = ${user.id} AND channel_id = ${id}`;
    return { ...details, subscribed: sub.length > 0, blocked: (await blockedChannels(user.id)).ids.has(id) };
  });

  app.get('/api/channels/:id/about', async (req) => {
    requireUser(req);
    return getChannelAbout(await resolveChannelId(String((req.params as any).id)));
  });

  app.get('/api/channels/:id/:tab', async (req) => {
    const user = requireUser(req);
    const { id, tab } = z.object({ id: z.string(), tab: z.enum(['videos', 'shorts', 'streams', 'playlists']) }).parse(req.params);
    const channelId = await resolveChannelId(id);
    const res = await getChannelTab(channelId, tab as ChannelTab);
    return { ...res, items: await withProgress(user, filterKinds(user.settings, res.items), { ai: true }) };
  });

  app.get('/api/yt-playlists/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.string().regex(/^[\w-]{10,64}$/) }).parse(req.params);
    const p = await getYtPlaylist(id);
    return { ...p, items: await withProgress(user, p.items) };
  });
}
