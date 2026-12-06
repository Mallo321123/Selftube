import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from '../db.js';
import { requireUser, type AuthUser } from '../auth.js';
import { settingsSchema } from '../settings.js';
import { allowedKinds, attachProgress, blockedChannels, dropBlocked, filterAi, filterKinds, invalidateBlocked, isWatched, rememberAvatars, rememberVideos, rowToItem, type VideoRow } from '../library.js';
import { ensureChannels, refreshChannel, enrichChannel } from '../yt/feeds.js';
import { getVideoDetails } from '../yt/info.js';
import { TtlCache } from '../util/cache.js';
import { applyDeArrow } from '../yt/community.js';
import type { VideoItem, VideoKind } from '../yt/normalize.js';

const VIDEO_ID = z.string().regex(/^[\w-]{11}$/);
const CHANNEL_ID = z.string().regex(/^UC[\w-]{22}$/);

const videoMeta = z.object({
  title: z.string().max(500).optional(),
  channelId: z.string().max(40).optional(),
  channelName: z.string().max(200).optional(),
  durationS: z.number().nonnegative().optional(),
  kind: z.enum(['video', 'short', 'live', 'upcoming']).optional(),
});

async function feedQuery(user: AuthUser, opts: { kinds: VideoKind[]; before?: string; limit: number; hideWatched: boolean; hideAi: boolean; channelId?: string }) {
  const rows = await sql<VideoRow[]>`
    SELECT v.id, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name, v.published_at, v.duration_s, v.view_count, v.kind,
           c.avatar_url, h.position_s, h.duration_s AS h_duration_s, v.ai
    FROM subscriptions s
    JOIN videos v ON v.channel_id = s.channel_id
    LEFT JOIN channels c ON c.id = v.channel_id
    LEFT JOIN watch_history h ON h.user_id = ${user.id} AND h.video_id = v.id
    WHERE s.user_id = ${user.id}
      AND v.kind = ANY(${opts.kinds})
      AND v.published_at IS NOT NULL
      ${opts.before ? sql`AND v.published_at < ${opts.before}` : sql``}
      ${opts.channelId ? sql`AND v.channel_id = ${opts.channelId}` : sql``}
      ${opts.hideWatched ? sql`AND (h.video_id IS NULL OR (h.position_s >= 1 AND h.position_s < COALESCE(h.duration_s, v.duration_s, 1e9) * 0.9))` : sql``}
      ${opts.hideAi ? sql`AND v.ai IS NOT TRUE` : sql``}
      AND NOT EXISTS (SELECT 1 FROM blocked_channels b WHERE b.user_id = ${user.id} AND b.channel_id = v.channel_id)
    ORDER BY v.published_at DESC
    LIMIT ${opts.limit}`;
  return rows.map(rowToItem);
}

// The label is filtered in SQL; title hints afterwards (so paging by date stays intact).
const dropAi = (on: boolean, items: VideoItem[]) => (on ? items.filter((i) => !i.ai) : items);

const recCache = new TtlCache<VideoItem[]>(500, 60 * 60_000);

/** "Recommendations" without Google: related videos of what you watched recently. */
async function recommendations(user: AuthUser): Promise<VideoItem[]> {
  return recCache.wrap(String(user.id), async () => {
    const recent = await sql<{ video_id: string }[]>`
      SELECT h.video_id FROM watch_history h LEFT JOIN videos v ON v.id = h.video_id
      WHERE h.user_id = ${user.id} AND COALESCE(v.kind, 'video') = 'video'
      ORDER BY h.last_watched_at DESC LIMIT 6`;
    const lists = await Promise.allSettled(recent.map((r) => getVideoDetails(r.video_id)));
    const out: VideoItem[] = [];
    const seen = new Set<string>(recent.map((r) => r.video_id));
    // round-robin so one video doesn't dominate
    const related = lists.map((l) => (l.status === 'fulfilled' ? l.value.related.filter((i) => i.type === 'video') as VideoItem[] : []));
    for (let i = 0; i < 20; i++) {
      for (const list of related) {
        const item = list[i];
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          out.push({ ...item });
        }
      }
    }
    return out;
  });
}

export async function libraryRoutes(app: FastifyInstance) {
  // ---------- settings ----------
  app.get('/api/settings', async (req) => requireUser(req).settings);

  app.put('/api/settings', async (req) => {
    const user = requireUser(req);
    const s = settingsSchema.parse(req.body);
    await sql`UPDATE users SET settings = ${sql.json(s as any)} WHERE id = ${user.id}`;
    return s;
  });

  // ---------- feeds ----------
  app.get('/api/feed', async (req) => {
    const user = requireUser(req);
    const q = z
      .object({ before: z.string().datetime().optional(), kind: z.enum(['all', 'video', 'short', 'live']).default('all'), limit: z.coerce.number().min(1).max(100).default(48) })
      .parse(req.query);
    let kinds = allowedKinds(user.settings);
    if (q.kind !== 'all') kinds = kinds.filter((k) => k === q.kind || (q.kind === 'live' && k === 'upcoming'));
    const items = await feedQuery(user, { kinds, before: q.before, limit: q.limit, hideWatched: user.settings.content.hideWatched, hideAi: user.settings.content.hideAi });
    return { items: await applyDeArrow(user.settings, dropAi(user.settings.content.hideAi, items)), next: items.length === q.limit ? items[items.length - 1].publishedAt : null };
  });

  app.get('/api/home', async (req) => {
    const user = requireUser(req);
    const s = user.settings;
    const longKinds = allowedKinds(s).filter((k) => k !== 'short');
    const [subsRaw, shortsRaw, recs] = await Promise.all([
      longKinds.length ? feedQuery(user, { kinds: longKinds, limit: 36, hideWatched: true, hideAi: s.content.hideAi }) : Promise.resolve([]),
      s.content.showShorts ? feedQuery(user, { kinds: ['short'], limit: 12, hideWatched: false, hideAi: s.content.hideAi }) : Promise.resolve([]),
      s.content.relatedFromHistory ? recommendations(user).catch(() => []) : Promise.resolve([]),
    ]);
    const subs = dropAi(s.content.hideAi, subsRaw);
    const shorts = dropAi(s.content.hideAi, shortsRaw);
    const blocked = await blockedChannels(user.id);
    const recItems = filterAi(s, await attachProgress(user.id, dropBlocked(blocked, filterKinds(s, recs)))).filter((i) => !isWatched(i));
    void rememberAvatars(recItems).catch(() => {});
    // interleave: 2 subscription videos, 1 recommendation
    const items: VideoItem[] = [];
    const seen = new Set<string>();
    let a = 0;
    let b = 0;
    while (a < subs.length || b < recItems.length) {
      for (let k = 0; k < 2 && a < subs.length; k++, a++) if (!seen.has(subs[a].id)) (seen.add(subs[a].id), items.push(subs[a]));
      if (b < recItems.length) {
        const r = recItems[b++];
        if (!seen.has(r.id)) (seen.add(r.id), items.push(r));
      }
    }
    return { items: await applyDeArrow(s, items), shorts: await applyDeArrow(s, shorts) };
  });

  // ---------- channel blacklist ----------
  app.get('/api/blocked-channels', async (req) => {
    const user = requireUser(req);
    return sql`
      SELECT b.channel_id AS id, COALESCE(c.name, b.name, b.channel_id) AS name, c.avatar_url AS avatar, b.created_at AS "createdAt"
      FROM blocked_channels b LEFT JOIN channels c ON c.id = b.channel_id
      WHERE b.user_id = ${user.id}
      ORDER BY lower(COALESCE(c.name, b.name, b.channel_id))`;
  });

  app.post('/api/blocked-channels', async (req) => {
    const user = requireUser(req);
    const b = z.object({ channelId: CHANNEL_ID, name: z.string().max(200).optional() }).parse(req.body);
    await sql`
      INSERT INTO blocked_channels (user_id, channel_id, name) VALUES (${user.id}, ${b.channelId}, ${b.name ?? null})
      ON CONFLICT (user_id, channel_id) DO UPDATE SET name = COALESCE(EXCLUDED.name, blocked_channels.name)`;
    invalidateBlocked(user.id);
    return { ok: true };
  });

  app.delete('/api/blocked-channels/:id', async (req) => {
    const user = requireUser(req);
    const id = CHANNEL_ID.parse((req.params as any).id);
    await sql`DELETE FROM blocked_channels WHERE user_id = ${user.id} AND channel_id = ${id}`;
    invalidateBlocked(user.id);
    return { ok: true };
  });

  // ---------- subscriptions ----------
  app.get('/api/subscriptions', async (req) => {
    const user = requireUser(req);
    return sql`
      SELECT c.id, COALESCE(c.name, c.id) AS name, c.avatar_url AS avatar, c.handle, c.subscriber_text AS "subscriberText",
             c.last_fetched_at AS "lastFetchedAt", c.last_error AS "lastError",
             (SELECT max(published_at) FROM videos v WHERE v.channel_id = c.id) AS "latestAt"
      FROM subscriptions s JOIN channels c ON c.id = s.channel_id
      WHERE s.user_id = ${user.id}
      ORDER BY lower(COALESCE(c.name, c.id))`;
  });

  app.post('/api/subscriptions', async (req) => {
    const user = requireUser(req);
    const body = z.object({ channelId: CHANNEL_ID, name: z.string().max(200).optional() }).parse(req.body);
    await ensureChannels([{ id: body.channelId, name: body.name }]);
    await sql`INSERT INTO subscriptions (user_id, channel_id) VALUES (${user.id}, ${body.channelId}) ON CONFLICT DO NOTHING`;
    void refreshChannel(body.channelId).catch(() => {});
    void enrichChannel(body.channelId).catch(() => {});
    return { ok: true };
  });

  app.delete('/api/subscriptions/:id', async (req) => {
    const user = requireUser(req);
    const id = CHANNEL_ID.parse((req.params as any).id);
    await sql`DELETE FROM subscriptions WHERE user_id = ${user.id} AND channel_id = ${id}`;
    return { ok: true };
  });

  // ---------- history ----------
  app.get('/api/history', async (req) => {
    const user = requireUser(req);
    const q = z.object({ before: z.string().datetime().optional(), q: z.string().max(200).optional(), limit: z.coerce.number().min(1).max(200).default(60) }).parse(req.query);
    const rows = await sql<(VideoRow & { last_watched_at: Date; watch_count: number })[]>`
      SELECT h.video_id AS id, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name, v.published_at, v.duration_s, v.view_count,
             COALESCE(v.kind, 'video') AS kind, c.avatar_url, h.position_s, h.duration_s AS h_duration_s, h.last_watched_at, h.watch_count, v.ai
      FROM watch_history h
      LEFT JOIN videos v ON v.id = h.video_id
      LEFT JOIN channels c ON c.id = v.channel_id
      WHERE h.user_id = ${user.id}
        ${q.before ? sql`AND h.last_watched_at < ${q.before}` : sql``}
        ${q.q ? sql`AND (v.title ILIKE ${'%' + q.q + '%'} OR v.channel_name ILIKE ${'%' + q.q + '%'})` : sql``}
      ORDER BY h.last_watched_at DESC
      LIMIT ${q.limit}`;
    const items = await applyDeArrow(user.settings, rows.map((r) => ({ ...rowToItem(r), watchedAt: new Date(r.last_watched_at).toISOString(), watchCount: r.watch_count })));
    return { items, next: items.length === q.limit ? items[items.length - 1].watchedAt : null };
  });

  app.get('/api/history/:id', async (req) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const [h] = await sql<{ position_s: number; duration_s: number | null; last_watched_at: Date }[]>`
      SELECT position_s, duration_s, last_watched_at FROM watch_history WHERE user_id = ${user.id} AND video_id = ${id}`;
    return h ? { pos: h.position_s, dur: h.duration_s, at: h.last_watched_at } : null;
  });

  /** Called periodically by the player – this is what syncs progress between devices. */
  app.post('/api/history/:id', async (req) => {
    const user = requireUser(req);
    if (!user.settings.ui.history) return { ok: true, skipped: true };
    const id = VIDEO_ID.parse((req.params as any).id);
    const body = videoMeta
      .extend({
        position: z.number().nonnegative(),
        duration: z.number().nonnegative().optional(),
        // seconds actually played / skipped by SponsorBlock since the last report
        watched: z.number().int().min(0).max(600).optional(),
        skipped: z.number().int().min(0).max(4 * 3600).optional(),
      })
      .parse(req.body);
    await rememberVideos([{ id, ...body }]);
    if (body.watched || body.skipped) {
      await sql`
        INSERT INTO watch_time (user_id, video_id, seconds, sb_skipped) VALUES (${user.id}, ${id}, ${body.watched ?? 0}, ${body.skipped ?? 0})
        ON CONFLICT (user_id, day, video_id) DO UPDATE SET
          seconds = watch_time.seconds + EXCLUDED.seconds,
          sb_skipped = watch_time.sb_skipped + EXCLUDED.sb_skipped`;
    }
    await sql`
      INSERT INTO watch_history (user_id, video_id, position_s, duration_s, last_watched_at)
      VALUES (${user.id}, ${id}, ${body.position}, ${body.duration ?? null}, now())
      ON CONFLICT (user_id, video_id) DO UPDATE SET
        position_s = EXCLUDED.position_s,
        duration_s = COALESCE(EXCLUDED.duration_s, watch_history.duration_s),
        watch_count = watch_history.watch_count + CASE WHEN watch_history.last_watched_at < now() - interval '1 hour' THEN 1 ELSE 0 END,
        last_watched_at = now()`;
    return { ok: true };
  });

  app.delete('/api/history/:id', async (req) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    await sql`DELETE FROM watch_history WHERE user_id = ${user.id} AND video_id = ${id}`;
    return { ok: true };
  });

  app.delete('/api/history', async (req) => {
    const user = requireUser(req);
    await sql`DELETE FROM watch_history WHERE user_id = ${user.id}`;
    await sql`DELETE FROM watch_time WHERE user_id = ${user.id}`;
    recCache.delete(String(user.id));
    return { ok: true };
  });

  // ---------- playlists ----------
  async function ensureSpecial(userId: number) {
    await sql`
      INSERT INTO playlists (user_id, title, special) VALUES
        (${userId}, 'Später ansehen', 'watch_later'),
        (${userId}, 'Mag ich', 'liked')
      ON CONFLICT (user_id, special) DO NOTHING`;
  }

  async function ownPlaylist(userId: number, idOrSpecial: string): Promise<number> {
    await ensureSpecial(userId);
    const [p] =
      idOrSpecial === 'watch_later' || idOrSpecial === 'liked'
        ? await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND special = ${idOrSpecial}`
        : await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND id = ${Number(idOrSpecial) || 0}`;
    if (!p) throw Object.assign(new Error('Playlist nicht gefunden'), { statusCode: 404 });
    return Number(p.id);
  }

  app.get('/api/playlists', async (req) => {
    const user = requireUser(req);
    await ensureSpecial(user.id);
    return sql`
      SELECT p.id::text, p.title, p.special, p.updated_at AS "updatedAt",
             (SELECT count(*)::int FROM playlist_items i WHERE i.playlist_id = p.id) AS count,
             (SELECT i.video_id FROM playlist_items i WHERE i.playlist_id = p.id ORDER BY i.position LIMIT 1) AS "firstVideoId"
      FROM playlists p WHERE p.user_id = ${user.id}
      ORDER BY p.special NULLS LAST, p.updated_at DESC`;
  });

  app.get('/api/playlists/containing/:videoId', async (req) => {
    const user = requireUser(req);
    const videoId = VIDEO_ID.parse((req.params as any).videoId);
    const rows = await sql<{ id: string }[]>`
      SELECT p.id::text FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id WHERE p.user_id = ${user.id} AND i.video_id = ${videoId}`;
    return rows.map((r) => r.id);
  });

  app.post('/api/playlists', async (req) => {
    const user = requireUser(req);
    const body = z.object({ title: z.string().trim().min(1).max(150), videoId: VIDEO_ID.optional(), video: videoMeta.optional() }).parse(req.body);
    const [p] = await sql<{ id: string }[]>`INSERT INTO playlists (user_id, title) VALUES (${user.id}, ${body.title}) RETURNING id::text`;
    if (body.videoId) {
      await rememberVideos([{ id: body.videoId, ...body.video }]);
      await sql`INSERT INTO playlist_items (playlist_id, video_id, position) VALUES (${p.id}, ${body.videoId}, 1)`;
    }
    return p;
  });

  app.get('/api/playlists/:id', async (req) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const [p] = await sql`SELECT id::text, title, description, special, created_at AS "createdAt", updated_at AS "updatedAt" FROM playlists WHERE id = ${pid}`;
    const rows = await sql<VideoRow[]>`
      SELECT i.video_id AS id, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name, v.published_at, v.duration_s, v.view_count,
             COALESCE(v.kind, 'video') AS kind, c.avatar_url, h.position_s, h.duration_s AS h_duration_s, v.ai
      FROM playlist_items i
      LEFT JOIN videos v ON v.id = i.video_id
      LEFT JOIN channels c ON c.id = v.channel_id
      LEFT JOIN watch_history h ON h.user_id = ${user.id} AND h.video_id = i.video_id
      WHERE i.playlist_id = ${pid}
      ORDER BY i.position`;
    return { ...p, items: await applyDeArrow(user.settings, rows.map(rowToItem)) };
  });

  app.patch('/api/playlists/:id', async (req) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const body = z.object({ title: z.string().trim().min(1).max(150).optional(), description: z.string().max(5000).optional() }).parse(req.body);
    await sql`UPDATE playlists SET title = COALESCE(${body.title ?? null}, title), description = COALESCE(${body.description ?? null}, description), updated_at = now() WHERE id = ${pid} AND special IS NULL`;
    return { ok: true };
  });

  app.delete('/api/playlists/:id', async (req, reply) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const r = await sql`DELETE FROM playlists WHERE id = ${pid} AND special IS NULL`;
    if (r.count === 0) return reply.code(400).send({ error: 'System-Playlists können nicht gelöscht werden' });
    return { ok: true };
  });

  app.post('/api/playlists/:id/items', async (req) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const body = videoMeta.extend({ videoId: VIDEO_ID }).parse(req.body);
    await rememberVideos([{ id: body.videoId, ...body }]);
    await sql`
      INSERT INTO playlist_items (playlist_id, video_id, position)
      VALUES (${pid}, ${body.videoId}, (SELECT COALESCE(max(position), 0) + 1 FROM playlist_items WHERE playlist_id = ${pid}))
      ON CONFLICT DO NOTHING`;
    await sql`UPDATE playlists SET updated_at = now() WHERE id = ${pid}`;
    return { ok: true };
  });

  app.delete('/api/playlists/:id/items/:videoId', async (req) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const videoId = VIDEO_ID.parse((req.params as any).videoId);
    await sql`DELETE FROM playlist_items WHERE playlist_id = ${pid} AND video_id = ${videoId}`;
    return { ok: true };
  });

  /** Moves an item before another one (or to the end when `before` is omitted). */
  app.post('/api/playlists/:id/move', async (req) => {
    const user = requireUser(req);
    const pid = await ownPlaylist(user.id, String((req.params as any).id));
    const body = z.object({ videoId: VIDEO_ID, before: VIDEO_ID.optional() }).parse(req.body);
    if (!body.before) {
      await sql`UPDATE playlist_items SET position = (SELECT max(position) + 1 FROM playlist_items WHERE playlist_id = ${pid}) WHERE playlist_id = ${pid} AND video_id = ${body.videoId}`;
    } else {
      const [t] = await sql<{ position: number; prev: number | null }[]>`
        SELECT i.position, (SELECT max(position) FROM playlist_items j WHERE j.playlist_id = ${pid} AND j.position < i.position AND j.video_id <> ${body.videoId}) AS prev
        FROM playlist_items i WHERE i.playlist_id = ${pid} AND i.video_id = ${body.before}`;
      if (t) {
        const pos = t.prev == null ? t.position - 1 : (t.position + t.prev) / 2;
        await sql`UPDATE playlist_items SET position = ${pos} WHERE playlist_id = ${pid} AND video_id = ${body.videoId}`;
      }
    }
    return { ok: true };
  });
}
