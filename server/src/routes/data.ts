import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from '../db.js';
import { requireUser } from '../auth.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function download(reply: FastifyReply, filename: string, type: string, body: string) {
  return reply
    .header('content-type', `${type}; charset=utf-8`)
    .header('content-disposition', `attachment; filename="${filename}"`)
    .header('cache-control', 'no-store')
    .send(body);
}

const today = () => new Date().toISOString().slice(0, 10);

export async function dataRoutes(app: FastifyInstance) {
  // ---------- statistics ----------
  app.get('/api/stats', async (req) => {
    const user = requireUser(req);
    const uid = user.id;
    const [totals] = await sql<any[]>`
      SELECT
        COALESCE(sum(seconds) FILTER (WHERE day = current_date), 0)::int AS today,
        COALESCE(sum(seconds) FILTER (WHERE day > current_date - 7), 0)::int AS week,
        COALESCE(sum(seconds) FILTER (WHERE day > current_date - 30), 0)::int AS month,
        COALESCE(sum(seconds), 0)::bigint AS total,
        COALESCE(sum(sb_skipped), 0)::bigint AS sb_total,
        COALESCE(sum(sb_skipped) FILTER (WHERE day > current_date - 30), 0)::int AS sb_month,
        count(DISTINCT video_id) FILTER (WHERE day > current_date - 30)::int AS videos_month,
        min(day) AS since
      FROM watch_time WHERE user_id = ${uid}`;

    const daily = await sql<{ day: string; seconds: number }[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS day, COALESCE(sum(w.seconds), 0)::int AS seconds
      FROM generate_series(current_date - 29, current_date, interval '1 day') d
      LEFT JOIN watch_time w ON w.user_id = ${uid} AND w.day = d::date
      GROUP BY d ORDER BY d`;

    const topChannels = await sql<any[]>`
      SELECT v.channel_id AS id, COALESCE(c.name, max(v.channel_name), v.channel_id) AS name, c.avatar_url AS avatar,
             sum(w.seconds)::int AS seconds, count(DISTINCT w.video_id)::int AS videos
      FROM watch_time w JOIN videos v ON v.id = w.video_id
      LEFT JOIN channels c ON c.id = v.channel_id
      WHERE w.user_id = ${uid} AND w.day > current_date - 30 AND v.channel_id IS NOT NULL
      GROUP BY v.channel_id, c.name, c.avatar_url
      ORDER BY seconds DESC LIMIT 10`;

    const kinds = await sql<{ kind: string; seconds: number }[]>`
      SELECT COALESCE(v.kind, 'video') AS kind, sum(w.seconds)::int AS seconds
      FROM watch_time w LEFT JOIN videos v ON v.id = w.video_id
      WHERE w.user_id = ${uid} AND w.day > current_date - 30
      GROUP BY 1 ORDER BY 2 DESC`;

    const weekdays = await sql<{ dow: number; seconds: number }[]>`
      SELECT extract(isodow FROM day)::int AS dow, sum(seconds)::int AS seconds
      FROM watch_time WHERE user_id = ${uid} AND day > current_date - 90
      GROUP BY 1 ORDER BY 1`;

    // the history (incl. imports) only knows the *last* watch of every video
    const [hist] = await sql<any[]>`
      SELECT count(*)::int AS videos, COALESCE(sum(watch_count), 0)::int AS views, min(last_watched_at) AS first,
             count(DISTINCT v.channel_id)::int AS channels
      FROM watch_history h LEFT JOIN videos v ON v.id = h.video_id WHERE h.user_id = ${uid}`;

    const monthly = await sql<{ month: string; videos: number }[]>`
      SELECT to_char(date_trunc('month', last_watched_at), 'YYYY-MM') AS month, count(*)::int AS videos
      FROM watch_history WHERE user_id = ${uid} AND last_watched_at > date_trunc('month', now()) - interval '23 months'
      GROUP BY 1 ORDER BY 1`;

    const rewatched = await sql<any[]>`
      SELECT h.video_id AS id, COALESCE(v.title, h.video_id) AS title, v.channel_id AS "channelId", COALESCE(c.name, v.channel_name) AS "channelName",
             h.watch_count AS count
      FROM watch_history h LEFT JOIN videos v ON v.id = h.video_id LEFT JOIN channels c ON c.id = v.channel_id
      WHERE h.user_id = ${uid} AND h.watch_count > 1
      ORDER BY h.watch_count DESC, h.last_watched_at DESC LIMIT 10`;

    const [counts] = await sql<any[]>`
      SELECT (SELECT count(*) FROM subscriptions WHERE user_id = ${uid})::int AS subscriptions,
             (SELECT count(*) FROM playlists WHERE user_id = ${uid})::int AS playlists,
             (SELECT count(*) FROM blocked_channels WHERE user_id = ${uid})::int AS blocked`;

    return {
      watchTime: {
        today: totals.today,
        week: totals.week,
        month: totals.month,
        total: Number(totals.total),
        videosMonth: totals.videos_month,
        since: totals.since,
      },
      sponsorblock: { month: totals.sb_month, total: Number(totals.sb_total) },
      daily,
      weekdays,
      topChannels,
      kinds,
      history: { videos: hist.videos, views: hist.views, channels: hist.channels, first: hist.first, monthly, rewatched },
      library: counts,
    };
  });

  // ---------- export ----------
  async function subscriptionsOf(uid: number) {
    return sql<{ id: string; name: string | null }[]>`
      SELECT s.channel_id AS id, c.name FROM subscriptions s LEFT JOIN channels c ON c.id = s.channel_id
      WHERE s.user_id = ${uid} ORDER BY lower(COALESCE(c.name, s.channel_id))`;
  }

  async function playlistsOf(uid: number) {
    const lists = await sql<any[]>`SELECT id, title, description, special FROM playlists WHERE user_id = ${uid} ORDER BY id`;
    const items = await sql<any[]>`
      SELECT i.playlist_id, i.video_id, i.added_at, v.title, v.channel_id, COALESCE(c.name, v.channel_name) AS channel_name
      FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
      LEFT JOIN videos v ON v.id = i.video_id LEFT JOIN channels c ON c.id = v.channel_id
      WHERE p.user_id = ${uid} ORDER BY i.playlist_id, i.position`;
    return lists.map((p) => ({
      title: p.title,
      description: p.description ?? '',
      special: p.special,
      items: items
        .filter((i) => String(i.playlist_id) === String(p.id))
        .map((i) => ({ videoId: i.video_id, title: i.title, channelId: i.channel_id, channelName: i.channel_name, addedAt: i.added_at })),
    }));
  }

  /** Everything, re-importable into Selftube. */
  app.get('/api/export/selftube.json', async (req, reply) => {
    const user = requireUser(req);
    const uid = user.id;
    const history = await sql<any[]>`
      SELECT h.video_id AS "videoId", v.title, v.channel_id AS "channelId", COALESCE(c.name, v.channel_name) AS "channelName",
             h.last_watched_at AS "watchedAt", h.watch_count AS "watchCount", h.position_s AS position, h.duration_s AS duration
      FROM watch_history h LEFT JOIN videos v ON v.id = h.video_id LEFT JOIN channels c ON c.id = v.channel_id
      WHERE h.user_id = ${uid} ORDER BY h.last_watched_at DESC`;
    const blocked = await sql<any[]>`SELECT channel_id AS "channelId", name FROM blocked_channels WHERE user_id = ${uid}`;
    const data = {
      format: 'selftube',
      version: 1,
      exportedAt: new Date().toISOString(),
      username: user.username,
      subscriptions: (await subscriptionsOf(uid)).map((s) => ({ channelId: s.id, name: s.name })),
      history,
      playlists: await playlistsOf(uid),
      blockedChannels: blocked,
      settings: user.settings,
    };
    return download(reply, `selftube-${user.username}-${today()}.json`, 'application/json', JSON.stringify(data, null, 1));
  });

  /** Subscriptions for RSS readers, Invidious, FreeTube … */
  app.get('/api/export/subscriptions.opml', async (req, reply) => {
    const user = requireUser(req);
    const subs = await subscriptionsOf(user.id);
    const lines = subs.map((s) => {
      const name = esc(s.name ?? s.id);
      return `      <outline text="${name}" title="${name}" type="rss" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${s.id}"/>`;
    });
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="1.1">
  <head><title>Selftube-Abos von ${esc(user.username)}</title></head>
  <body>
    <outline text="YouTube-Abos" title="YouTube-Abos">
${lines.join('\n')}
    </outline>
  </body>
</opml>
`;
    return download(reply, `selftube-abos-${today()}.opml`, 'text/x-opml', body);
  });

  /** NewPipe's subscription format (also understood by FreeTube, LibreTube, Tubular). */
  app.get('/api/export/newpipe.json', async (req, reply) => {
    const user = requireUser(req);
    const subs = await subscriptionsOf(user.id);
    const data = {
      app_version: '0.27.6',
      app_version_int: 1002,
      subscriptions: subs.map((s) => ({ service_id: 0, url: `https://www.youtube.com/channel/${s.id}`, name: s.name ?? s.id })),
    };
    return download(reply, `newpipe-subscriptions-${today()}.json`, 'application/json', JSON.stringify(data, null, 1));
  });

  /** Invidious' import format: subscriptions, history (IDs) and playlists. */
  app.get('/api/export/invidious.json', async (req, reply) => {
    const user = requireUser(req);
    const uid = user.id;
    const history = await sql<{ id: string }[]>`SELECT video_id AS id FROM watch_history WHERE user_id = ${uid} ORDER BY last_watched_at DESC`;
    const data = {
      subscriptions: (await subscriptionsOf(uid)).map((s) => s.id),
      watch_history: history.map((h) => h.id),
      preferences: {},
      playlists: (await playlistsOf(uid)).map((p) => ({ title: p.title, description: p.description, privacy: 'Private', videos: p.items.map((i) => i.videoId) })),
    };
    return download(reply, `invidious-${today()}.json`, 'application/json', JSON.stringify(data, null, 1));
  });
}
