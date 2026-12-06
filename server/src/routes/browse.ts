import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from '../db.js';
import { requireUser } from '../auth.js';
import { attachProgress, filterKinds } from '../library.js';
import { getChannel, getChannelTab, getYtPlaylist, nextPage, resolveChannelId, search, suggestions, type ChannelTab } from '../yt/info.js';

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
    return { ...res, items: await attachProgress(user.id, filterKinds(user.settings, res.items)) };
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
    return { ...res, items: await attachProgress(user.id, filterKinds(user.settings, res.items)) };
  });

  app.get('/api/channels/:id', async (req) => {
    const user = requireUser(req);
    const id = await resolveChannelId(String((req.params as any).id));
    const details = await getChannel(id);
    const sub = await sql`SELECT 1 FROM subscriptions WHERE user_id = ${user.id} AND channel_id = ${id}`;
    return { ...details, subscribed: sub.length > 0 };
  });

  app.get('/api/channels/:id/:tab', async (req) => {
    const user = requireUser(req);
    const { id, tab } = z.object({ id: z.string(), tab: z.enum(['videos', 'shorts', 'streams', 'playlists']) }).parse(req.params);
    const channelId = await resolveChannelId(id);
    const res = await getChannelTab(channelId, tab as ChannelTab);
    return { ...res, items: await attachProgress(user.id, res.items) };
  });

  app.get('/api/yt-playlists/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.string().regex(/^[\w-]{10,64}$/) }).parse(req.params);
    const p = await getYtPlaylist(id);
    return { ...p, items: await attachProgress(user.id, p.items) };
  });
}
