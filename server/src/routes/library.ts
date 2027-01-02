import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from '../db.js';
import { requireUser, type AuthUser } from '../auth.js';
import { settingsSchema } from '../settings.js';
import { allowedKinds, attachProgress, blockedChannels, dropBlocked, dropHidden, filterAi, filterKinds, invalidateBlocked, isWatched, rememberAvatars, rememberVideos, rowToItem, type VideoRow } from '../library.js';
import { ensureChannels, refreshChannel, enrichChannel } from '../yt/feeds.js';
import { exploreMore, forgetRecommendations, recommendations } from '../recommend.js';
import { applyDeArrow } from '../yt/community.js';
import type { VideoItem, VideoKind } from '../yt/normalize.js';

const VIDEO_ID = z.string().regex(/^[\w-]{11}$/);
const CHANNEL_ID = z.string().regex(/^UC[\w-]{22}$/);

const videoMeta = z.object({
  title: z.string().max(500).optional(),
  channelId: z.string().max(40).optional(),
  channelName: z.string().max(200).optional(),
  durationS: z.number().nonnegative().optional(),
  kind: z.enum(['video', 'short', 'live', 'upcoming', 'premiere']).optional(),
});

async function feedQuery(user: AuthUser, opts: { kinds: VideoKind[]; before?: string; limit: number; hideWatched: boolean; hideAi: boolean; channelId?: string }) {
  const rows = await sql<VideoRow[]>`
    SELECT v.id, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name, v.published_at, v.duration_s, v.view_count, v.kind, v.scheduled_at,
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
      AND NOT EXISTS (SELECT 1 FROM hidden_videos hv WHERE hv.user_id = ${user.id} AND hv.video_id = v.id)
    ORDER BY v.published_at DESC
    LIMIT ${opts.limit}`;
  return rows.map(rowToItem);
}

// The label is filtered in SQL; title hints afterwards (so paging by date stays intact).
const dropAi = (on: boolean, items: VideoItem[]) => (on ? items.filter((i) => !i.ai) : items);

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
    if (q.kind !== 'all') kinds = kinds.filter((k) => k === q.kind || (q.kind === 'live' && (k === 'upcoming' || k === 'premiere')));
    const items = await feedQuery(user, { kinds, before: q.before, limit: q.limit, hideWatched: user.settings.content.hideWatched, hideAi: user.settings.content.hideAi });
    return { items: await applyDeArrow(user.settings, dropAi(user.settings.content.hideAi, items)), next: items.length === q.limit ? items[items.length - 1].publishedAt : null };
  });

  /** Recommendations without what the user doesn't want to see. */
  async function presentable(user: AuthUser, recs: VideoItem[]): Promise<VideoItem[]> {
    const s = user.settings;
    const blocked = await blockedChannels(user.id);
    const items = filterAi(s, await attachProgress(user.id, await dropHidden(user.id, dropBlocked(blocked, filterKinds(s, recs))))).filter((i) => !isWatched(i));
    void rememberAvatars(items).catch(() => {});
    return items;
  }

  // endless home page: every page looks a bit further away from the user's history
  app.get('/api/home/more', async (req) => {
    const user = requireUser(req);
    const s = user.settings;
    const q = z.object({ page: z.coerce.number().int().min(1).max(1000), token: z.string().uuid().optional() }).parse(req.query);
    if (!s.content.relatedFromHistory) return { items: [], next: null };
    let token = q.token;
    const items: VideoItem[] = [];
    let found = true;
    // filters can empty a page, so a few more may be needed
    for (let i = 0; i < 3 && found && items.length < 8; i++) {
      const more = await exploreMore(user.id, token, q.page);
      token = more.token;
      found = more.items.length > 0;
      items.push(...(await presentable(user, more.items)));
    }
    return { items: await applyDeArrow(s, items), next: found ? token : null };
  });

  app.get('/api/home', async (req) => {
    const user = requireUser(req);
    const s = user.settings;
    const longKinds = allowedKinds(s).filter((k) => k !== 'short');
    const [subsRaw, shortsRaw, recs] = await Promise.all([
      longKinds.length ? feedQuery(user, { kinds: longKinds, limit: 36, hideWatched: true, hideAi: s.content.hideAi }) : Promise.resolve([]),
      s.content.showShorts ? feedQuery(user, { kinds: ['short'], limit: 12, hideWatched: false, hideAi: s.content.hideAi }) : Promise.resolve([]),
      s.content.relatedFromHistory ? recommendations(user.id).catch(() => []) : Promise.resolve([]),
    ]);
    const subs = dropAi(s.content.hideAi, subsRaw);
    const shorts = dropAi(s.content.hideAi, shortsRaw);
    const recItems = await presentable(user, recs);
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

  // ---------- "not interested" ----------
  app.get('/api/hidden-videos', async (req) => {
    const user = requireUser(req);
    const [r] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM hidden_videos WHERE user_id = ${user.id}`;
    return r;
  });

  app.post('/api/hidden-videos', async (req) => {
    const user = requireUser(req);
    const b = z.object({ videoId: VIDEO_ID, channelId: CHANNEL_ID.optional() }).parse(req.body);
    await sql`
      INSERT INTO hidden_videos (user_id, video_id, channel_id)
      VALUES (${user.id}, ${b.videoId}, COALESCE(${b.channelId ?? null}, (SELECT channel_id FROM videos WHERE id = ${b.videoId})))
      ON CONFLICT DO NOTHING`;
    return { ok: true };
  });

  app.delete('/api/hidden-videos/:id', async (req) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    await sql`DELETE FROM hidden_videos WHERE user_id = ${user.id} AND video_id = ${id}`;
    return { ok: true };
  });

  app.delete('/api/hidden-videos', async (req) => {
    const user = requireUser(req);
    await sql`DELETE FROM hidden_videos WHERE user_id = ${user.id}`;
    forgetRecommendations(user.id);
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
    forgetRecommendations(user.id);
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

  type Role = 'owner' | 'editor' | 'viewer';
  const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

  /**
   * Resolves a playlist the user may access. Own playlists (incl. the special
   * ones) give "owner"; playlists shared with the user give the member's role.
   */
  async function playlistAccess(userId: number, idOrSpecial: string, need: Role): Promise<{ pid: number; role: Role; special: string | null }> {
    await ensureSpecial(userId);
    let row: { id: string; role: Role; special: string | null } | undefined;
    if (idOrSpecial === 'watch_later' || idOrSpecial === 'liked') {
      [row] = await sql<{ id: string; role: Role; special: string | null }[]>`
        SELECT id, 'owner' AS role, special FROM playlists WHERE user_id = ${userId} AND special = ${idOrSpecial}`;
    } else {
      [row] = await sql<{ id: string; role: Role; special: string | null }[]>`
        SELECT p.id, CASE WHEN p.user_id = ${userId} THEN 'owner' ELSE m.role END AS role, p.special
        FROM playlists p LEFT JOIN playlist_members m ON m.playlist_id = p.id AND m.user_id = ${userId}
        WHERE p.id = ${Number(idOrSpecial) || 0} AND (p.user_id = ${userId} OR m.user_id IS NOT NULL)`;
    }
    if (!row) throw Object.assign(new Error('Playlist nicht gefunden'), { statusCode: 404 });
    if (RANK[row.role] < RANK[need]) {
      throw Object.assign(new Error(need === 'owner' ? 'Das kann nur der Besitzer der Playlist' : 'Du darfst diese Playlist nur ansehen'), { statusCode: 403 });
    }
    return { pid: Number(row.id), role: row.role, special: row.special };
  }

  app.get('/api/playlists', async (req) => {
    const user = requireUser(req);
    await ensureSpecial(user.id);
    return sql`
      SELECT p.id::text, p.title, p.special, p.updated_at AS "updatedAt",
             (SELECT count(*)::int FROM playlist_items i WHERE i.playlist_id = p.id) AS count,
             (SELECT i.video_id FROM playlist_items i WHERE i.playlist_id = p.id ORDER BY i.position LIMIT 1) AS "firstVideoId",
             CASE WHEN p.user_id = ${user.id} THEN 'owner' ELSE m.role END AS role,
             CASE WHEN p.user_id <> ${user.id} THEN o.username END AS "ownerName",
             (SELECT count(*)::int FROM playlist_members x WHERE x.playlist_id = p.id) AS members
      FROM playlists p
      JOIN users o ON o.id = p.user_id
      LEFT JOIN playlist_members m ON m.playlist_id = p.id AND m.user_id = ${user.id}
      WHERE p.user_id = ${user.id} OR m.user_id IS NOT NULL
      ORDER BY p.special NULLS LAST, (p.user_id = ${user.id}) DESC, p.updated_at DESC`;
  });

  app.get('/api/playlists/containing/:videoId', async (req) => {
    const user = requireUser(req);
    const videoId = VIDEO_ID.parse((req.params as any).videoId);
    const rows = await sql<{ id: string }[]>`
      SELECT p.id::text FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
      WHERE i.video_id = ${videoId} AND (p.user_id = ${user.id}
        OR EXISTS (SELECT 1 FROM playlist_members m WHERE m.playlist_id = p.id AND m.user_id = ${user.id} AND m.role = 'editor'))`;
    return rows.map((r) => r.id);
  });

  app.post('/api/playlists', async (req) => {
    const user = requireUser(req);
    const body = z.object({ title: z.string().trim().min(1).max(150), videoId: VIDEO_ID.optional(), video: videoMeta.optional() }).parse(req.body);
    const [p] = await sql<{ id: string }[]>`INSERT INTO playlists (user_id, title) VALUES (${user.id}, ${body.title}) RETURNING id::text`;
    if (body.videoId) {
      await rememberVideos([{ id: body.videoId, ...body.video }]);
      await sql`INSERT INTO playlist_items (playlist_id, video_id, position, added_by) VALUES (${p.id}, ${body.videoId}, 1, ${user.id})`;
    }
    return p;
  });

  app.get('/api/playlists/:id', async (req) => {
    const user = requireUser(req);
    const { pid, role } = await playlistAccess(user.id, String((req.params as any).id), 'viewer');
    const [p] = await sql<{ id: string; title: string; description: string; special: string | null; ownerId: number; ownerName: string }[]>`
      SELECT p.id::text, p.title, p.description, p.special, p.created_at AS "createdAt", p.updated_at AS "updatedAt",
             p.user_id::int AS "ownerId", o.username AS "ownerName"
      FROM playlists p JOIN users o ON o.id = p.user_id WHERE p.id = ${pid}`;
    const members = await sql<{ userId: number; username: string; role: 'editor' | 'viewer' }[]>`
      SELECT m.user_id::int AS "userId", u.username, m.role FROM playlist_members m JOIN users u ON u.id = m.user_id
      WHERE m.playlist_id = ${pid} ORDER BY u.username`;
    const rows = await sql<(VideoRow & { added_by: string | null })[]>`
      SELECT i.video_id AS id, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name, v.published_at, v.duration_s, v.view_count,
             COALESCE(v.kind, 'video') AS kind, c.avatar_url, h.position_s, h.duration_s AS h_duration_s, v.ai, ab.username AS added_by
      FROM playlist_items i
      LEFT JOIN videos v ON v.id = i.video_id
      LEFT JOIN channels c ON c.id = v.channel_id
      LEFT JOIN watch_history h ON h.user_id = ${user.id} AND h.video_id = i.video_id
      LEFT JOIN users ab ON ab.id = i.added_by
      WHERE i.playlist_id = ${pid}
      ORDER BY i.position`;
    const items = await applyDeArrow(
      user.settings,
      rows.map((r) => ({ ...rowToItem(r), ...(members.length && r.added_by ? { addedBy: r.added_by } : {}) })),
    );
    return { ...p, role, members, items };
  });

  app.patch('/api/playlists/:id', async (req) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'owner');
    const body = z.object({ title: z.string().trim().min(1).max(150).optional(), description: z.string().max(5000).optional() }).parse(req.body);
    await sql`UPDATE playlists SET title = COALESCE(${body.title ?? null}, title), description = COALESCE(${body.description ?? null}, description), updated_at = now() WHERE id = ${pid} AND special IS NULL`;
    return { ok: true };
  });

  app.delete('/api/playlists/:id', async (req, reply) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'owner');
    const r = await sql`DELETE FROM playlists WHERE id = ${pid} AND special IS NULL`;
    if (r.count === 0) return reply.code(400).send({ error: 'System-Playlists können nicht gelöscht werden' });
    return { ok: true };
  });

  app.post('/api/playlists/:id/items', async (req) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'editor');
    const body = videoMeta.extend({ videoId: VIDEO_ID }).parse(req.body);
    await rememberVideos([{ id: body.videoId, ...body }]);
    await sql`
      INSERT INTO playlist_items (playlist_id, video_id, position, added_by)
      VALUES (${pid}, ${body.videoId}, (SELECT COALESCE(max(position), 0) + 1 FROM playlist_items WHERE playlist_id = ${pid}), ${user.id})
      ON CONFLICT DO NOTHING`;
    await sql`UPDATE playlists SET updated_at = now() WHERE id = ${pid}`;
    return { ok: true };
  });

  app.delete('/api/playlists/:id/items/:videoId', async (req) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'editor');
    const videoId = VIDEO_ID.parse((req.params as any).videoId);
    await sql`DELETE FROM playlist_items WHERE playlist_id = ${pid} AND video_id = ${videoId}`;
    await sql`UPDATE playlists SET updated_at = now() WHERE id = ${pid}`;
    return { ok: true };
  });

  /** Moves an item before another one (or to the end when `before` is omitted). */
  app.post('/api/playlists/:id/move', async (req) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'editor');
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

  // ---------- sharing ----------
  /** Other users of the instance (for the share dialog). */
  app.get('/api/users/names', async (req) => {
    const user = requireUser(req);
    return sql`SELECT id::int, username FROM users WHERE id <> ${user.id} ORDER BY lower(username)`;
  });

  const roleSchema = z.enum(['editor', 'viewer']);

  app.post('/api/playlists/:id/members', async (req, reply) => {
    const user = requireUser(req);
    const { pid, special } = await playlistAccess(user.id, String((req.params as any).id), 'owner');
    if (special) return reply.code(400).send({ error: 'Automatische Playlists lassen sich nicht teilen' });
    const body = z.object({ username: z.string().trim().min(1).max(40), role: roleSchema.default('editor') }).parse(req.body);
    const [u] = await sql<{ id: number }[]>`SELECT id::int FROM users WHERE lower(username) = lower(${body.username})`;
    if (!u) return reply.code(404).send({ error: `Benutzer „${body.username}“ gibt es nicht` });
    if (u.id === user.id) return reply.code(400).send({ error: 'Die Playlist gehört dir schon' });
    await sql`
      INSERT INTO playlist_members (playlist_id, user_id, role) VALUES (${pid}, ${u.id}, ${body.role})
      ON CONFLICT (playlist_id, user_id) DO UPDATE SET role = EXCLUDED.role`;
    return { ok: true };
  });

  app.patch('/api/playlists/:id/members/:userId', async (req) => {
    const user = requireUser(req);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), 'owner');
    const { userId } = z.object({ userId: z.coerce.number().int() }).parse(req.params);
    const { role } = z.object({ role: roleSchema }).parse(req.body);
    await sql`UPDATE playlist_members SET role = ${role} WHERE playlist_id = ${pid} AND user_id = ${userId}`;
    return { ok: true };
  });

  /** The owner removes a member, or a member leaves the playlist. */
  app.delete('/api/playlists/:id/members/:userId', async (req) => {
    const user = requireUser(req);
    const { userId } = z.object({ userId: z.coerce.number().int() }).parse(req.params);
    const { pid } = await playlistAccess(user.id, String((req.params as any).id), userId === user.id ? 'viewer' : 'owner');
    await sql`DELETE FROM playlist_members WHERE playlist_id = ${pid} AND user_id = ${userId}`;
    return { ok: true };
  });
}
