import { chooseHlsAudio } from '../yt/audio.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { request } from 'undici';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { nearestAutoFrame, parseThumb, type ThumbRef } from '../util/thumbs.js';
import { z } from 'zod';
import { sql } from '../db.js';
import { config } from '../config.js';
import { requireAdmin, requireUser } from '../auth.js';
import { rotateVpn, vpnState, vpnSummary } from '../yt/vpn.js';
import { TtlCache } from '../util/cache.js';
import { resumeBody, retryDropped } from '../util/resume.js';
import { ytDispatcher } from '../yt/client.js';
import { buildDashManifest, configuredClients, getProjection, getStreams, recentSlowLoads, recordLoad, realSegmentPath, rewriteHls, StreamError, streamHealth } from '../yt/streams.js';
import { potStatus } from '../yt/potoken.js';
import { getComments, getReplies } from '../yt/info.js';
import { chatReplay, liveChat } from '../yt/livechat.js';
import { fetchCaption, fetchThumb, UA } from '../yt/assets.js';
import { videoDetails } from '../archive/meta.js';
import { exists, filePath } from '../archive/store.js';
import { storeAi } from '../yt/ai.js';
import { applyDeArrow, getBranding, getVotes } from '../yt/community.js';
import { attachProgress, blockedChannels, dropBlocked, dropHidden, filterAi, filterKinds, rememberAvatars, rememberVideos } from '../library.js';

const VIDEO_ID = z.string().regex(/^[\w-]{11}$/);
const VP_HOST = /^[\w-]+(\.[\w-]+)*\.googlevideo\.com$/;
const IMG_HOST = /^(i\d?\.ytimg\.com|yt\d?\.ggpht\.com|yt\d?\.googleusercontent\.com|lh\d\.googleusercontent\.com)$/;

function streamErrorReply(reply: FastifyReply, e: unknown) {
  if (e instanceof StreamError) {
    return reply.code(502).send({ error: e.message, reasons: e.reasons });
  }
  throw e;
}

/** Streams an upstream response through to the client (Range aware). */
async function pipeUpstream(req: FastifyRequest, reply: FastifyReply, startUrl: string, hostOk: RegExp, cacheControl: string) {
  let url = startUrl;
  const headers: Record<string, string> = { 'user-agent': UA, accept: '*/*' };
  if (req.headers.range) headers.range = req.headers.range;
  // seeking or a quality switch: stop the upstream request together with the client's
  const gone = new AbortController();
  reply.raw.once('close', () => gone.abort());
  const opts = { headers, dispatcher: ytDispatcher, signal: gone.signal, headersTimeout: 20_000, bodyTimeout: 60_000 };
  for (let hop = 0; hop < 4; hop++) {
    const res = await retryDropped(() => request(url, opts)).catch((e) => {
      if (gone.signal.aborted) return null;
      throw e;
    });
    if (!res) return reply.hijack();
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      await res.body.dump();
      const next = new URL(String(res.headers.location), url);
      if (!hostOk.test(next.hostname)) return reply.code(502).send({ error: 'unexpected redirect' });
      url = next.toString();
      continue;
    }
    const ct = String(res.headers['content-type'] ?? '');
    if (ct.includes('mpegurl')) {
      const text = await res.body.text();
      return reply.code(res.statusCode).header('content-type', ct).header('cache-control', 'no-store').send(rewriteHls(text));
    }
    // Stream straight to the socket: client aborts (seeking, quality switch)
    // are normal and shouldn't be logged as errors.
    const out: Record<string, string> = { 'cache-control': res.statusCode < 300 ? cacheControl : 'no-store' };
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified']) {
      const v = res.headers[h];
      if (v) out[h] = String(v);
    }
    reply.hijack();
    reply.raw.writeHead(res.statusCode, out);
    await pipeline(resumeBody(url, res, opts), reply.raw).catch(() => res.body.destroy());
    return;
  }
  return reply.code(502).send({ error: 'too many redirects' });
}

/**
 * Serves a video thumbnail, falling back to smaller sizes when one doesn't exist
 * (maxresdefault/oardefault are missing for many videos). Avoids bursts of 404s,
 * which reverse-proxy scanner protection would count as an attack.
 */
async function serveThumb(req: FastifyRequest, reply: FastifyReply, t: ThumbRef) {
  const img = await fetchThumb(t).catch(() => null);
  if (img && !img.placeholder) {
    return reply.code(200).header('content-type', img.type).header('cache-control', 'public, max-age=604800, immutable').send(img.body);
  }
  // gone on YouTube, but maybe archived (only for logged-in users)
  if (req.user) {
    const [a] = await sql<{ thumb: Buffer; thumb_type: string }[]>`SELECT thumb, thumb_type FROM archive_meta WHERE video_id = ${t.id} AND thumb IS NOT NULL`;
    if (a) return reply.code(200).header('content-type', a.thumb_type).header('cache-control', 'private, max-age=86400').send(a.thumb);
  }
  // No size exists (deleted/private video): serve YouTube's grey placeholder as 200.
  if (img) return reply.code(200).header('content-type', img.type).header('cache-control', 'public, max-age=86400').send(img.body);
  return reply.code(502).header('cache-control', 'no-store').send({ error: 'Thumbnail nicht erreichbar' });
}

const sbCache = new TtlCache<any[]>(2000, 30 * 60_000);

export async function mediaRoutes(app: FastifyInstance) {
  // ---------- video details ----------
  app.get('/api/videos/:id', async (req) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    // started first so it runs alongside the details; the player waits for this response
    const brandingP = user.settings.extras.dearrowTitles ? getBranding(id) : Promise.resolve<{ title?: string }>({});
    const t0 = Date.now();
    const d = await videoDetails(user.id, id).catch((e) => {
      recordLoad('details', Date.now() - t0, [{ step: 'Videodetails von YouTube', ms: Date.now() - t0, ok: false, note: String(e?.message ?? e).slice(0, 120) }]);
      throw e;
    });
    recordLoad('details', Date.now() - t0, [{ step: 'Videodetails von YouTube', ms: Date.now() - t0, ok: true }]);
    const relatedP = applyDeArrow(
      user.settings,
      filterAi(user.settings, await attachProgress(user.id, await dropHidden(user.id, dropBlocked(await blockedChannels(user.id), filterKinds(user.settings, d.related.map((r) => ({ ...r }))))))),
      500,
    );
    const [related, branding] = await Promise.all([relatedP, Promise.race([brandingP, new Promise<{ title?: string }>((r) => setTimeout(() => r({}), 500))])]);
    void rememberAvatars(related).catch(() => {});
    const [hist] = await sql<{ position_s: number; duration_s: number | null }[]>`
      SELECT position_s, duration_s FROM watch_history WHERE user_id = ${user.id} AND video_id = ${id}`;
    const subscribed = d.channelId
      ? (await sql`SELECT 1 FROM subscriptions WHERE user_id = ${user.id} AND channel_id = ${d.channelId}`).length > 0
      : false;
    const saved = await sql<{ special: string | null; id: string }[]>`
      SELECT p.special, p.id::text FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
      WHERE p.user_id = ${user.id} AND i.video_id = ${id}`;
    void rememberVideos([{ id, title: d.title, channelId: d.channelId, channelName: d.channelName, durationS: d.durationS, kind: d.isPremiere ? 'premiere' : d.isUpcoming ? 'upcoming' : d.isLive ? 'live' : undefined }])
      .then(() => storeAi(id, !!d.aiLabel))
      .catch(() => {});
    return {
      ...d,
      ...(branding.title && branding.title !== d.title ? { title: branding.title, originalTitle: d.title } : {}),
      related,
      progress: hist ? { pos: hist.position_s, dur: hist.duration_s } : null,
      subscribed,
      watchLater: saved.some((s) => s.special === 'watch_later'),
      liked: saved.some((s) => s.special === 'liked'),
      inPlaylists: saved.map((s) => s.id),
    };
  });

  // ---------- streams ----------
  app.get('/api/videos/:id/streams', async (req, reply) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const refresh = (req.query as any)?.refresh === '1';
    // Archived on the server: play the local file, YouTube is not contacted at all.
    const rows = await sql<{ id: number; height: number | null; mime: string; quality: string; file_name: string; spherical: boolean }[]>`
      SELECT f.id::int, f.height, f.mime, f.quality, f.file_name, f.projection IS NOT NULL AS spherical FROM archive_items i JOIN archive_files f ON f.id = i.file_id
      WHERE i.user_id = ${user.id} AND f.video_id = ${id} AND f.status = 'done'
      ORDER BY f.height DESC NULLS LAST`;
    const files: (typeof rows)[number][] = [];
    for (const r of rows) if (await exists(filePath(r.file_name))) files.push(r);
    const archived = files.filter((f) => f.quality !== 'audio');
    // archived audio track: used by the player's audio-only mode
    const audioFile = files.find((f) => f.quality === 'audio');
    const audio = audioFile ? { url: `/api/archive/files/${audioFile.id}`, mime: audioFile.mime } : null;
    if (archived.length && (req.query as any)?.live !== '1') {
      const a = archived[0];
      return {
        source: `Archiv (${a.height ?? a.quality}p)`,
        archived: true,
        spherical: a.spherical,
        isLive: false,
        durationS: 0,
        dash: null,
        hls: null,
        progressive: archived.map((f) => ({ url: `/api/archive/files/${f.id}`, height: f.height ?? Number(f.quality), mime: f.mime })),
        heights: [],
        audioTracks: [],
        audio,
      };
    }
    try {
      const t0 = Date.now();
      const s = await getStreams(id, refresh);
      const loadMs = Date.now() - t0;
      const best = s.progressive.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
      return {
        source: s.source,
        loadMs,
        isLive: s.isLive,
        durationS: s.durationS,
        spherical: !!s.spherical,
        dash: s.adaptive.length > 0 ? `/api/videos/${id}/manifest.mpd` : null,
        hls: s.hlsUrl ? `/api/videos/${id}/master.m3u8` : null,
        progressive: best.map((f) => ({ url: `/vp/${new URL(f.url).hostname}${new URL(f.url).pathname}${new URL(f.url).search}`, height: f.height, mime: f.mime })),
        heights: [...new Set(s.adaptive.filter((f) => f.hasVideo).map((f) => f.height ?? 0))].sort((a, b) => b - a),
        audio,
        audioTracks: [...new Map(s.adaptive.filter((f) => f.hasAudio && f.audioLang).map((f) => [f.audioLang, { lang: f.audioLang, label: f.audioLabel, original: f.audioKind === 'original' }])).values()],
      };
    } catch (e) {
      // YouTube fails, but the audio track is archived: better than nothing
      if (audioFile && audio) {
        return { source: 'Archiv (nur Ton)', archived: true, isLive: false, durationS: 0, dash: null, hls: null, progressive: [{ url: audio.url, height: 0, mime: audio.mime }], heights: [], audioTracks: [], audio };
      }
      return streamErrorReply(reply, e);
    }
  });

  app.get('/api/videos/:id/manifest.mpd', async (req, reply) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    try {
      const s = await getStreams(id, (req.query as any)?.refresh === '1');
      if (s.adaptive.length === 0) return reply.code(404).send({ error: 'Kein DASH verfügbar' });
      return reply.header('content-type', 'application/dash+xml').header('cache-control', 'no-store').send(buildDashManifest(s, user.settings.player));
    } catch (e) {
      return streamErrorReply(reply, e);
    }
  });

  // 360° videos: mesh that the player projects the picture onto
  app.get('/api/videos/:id/projection', async (req, reply) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    try {
      // the archived file first: it also works when YouTube doesn't
      const [a] = await sql<{ projection: Buffer }[]>`
        SELECT f.projection FROM archive_items i JOIN archive_files f ON f.id = i.file_id
        WHERE i.user_id = ${user.id} AND f.video_id = ${id} AND f.status = 'done' AND f.projection IS NOT NULL
        ORDER BY f.height DESC NULLS LAST LIMIT 1`;
      const mesh = a?.projection ?? (await getProjection(id));
      if (!mesh) return reply.code(404).send({ error: 'Kein 360°-Video' });
      return reply.header('content-type', 'application/octet-stream').header('cache-control', 'private, max-age=3600').send(mesh);
    } catch (e) {
      return streamErrorReply(reply, e);
    }
  });

  app.get('/api/videos/:id/master.m3u8', async (req, reply) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    try {
      const s = await getStreams(id, (req.query as any)?.refresh === '1');
      if (!s.hlsUrl) return reply.code(404).send({ error: 'Kein HLS verfügbar' });
      const hlsUrl = s.hlsUrl;
      const res = await retryDropped(() => request(hlsUrl, { dispatcher: ytDispatcher, headers: { 'user-agent': UA }, headersTimeout: 15_000 }));
      const body = await res.body.text();
      if (res.statusCode !== 200) return reply.code(502).send({ error: `HLS HTTP ${res.statusCode}` });
      return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(rewriteHls(chooseHlsAudio(body, user.settings.player)));
    } catch (e) {
      return streamErrorReply(reply, e);
    }
  });

  app.get('/api/vpn', async (req) => {
    requireUser(req);
    return vpnSummary();
  });

  app.get('/api/admin/vpn', async (req) => {
    requireAdmin(req);
    return vpnState();
  });

  app.post('/api/admin/vpn/rotate', async (req) => {
    requireAdmin(req);
    const ok = await rotateVpn('Manuell in der Verwaltung', true);
    return { ok, state: await vpnState() };
  });

  app.get('/api/health/streams', async (req) => {
    const user = requireUser(req);
    return { clients: configuredClients(), health: streamHealth(), ytdlp: config.ytdlpEnabled, pot: await potStatus(), slow: user.isAdmin ? recentSlowLoads() : [] };
  });

  // ---------- proxies (no auth cookie check on media for <video>/<img> performance would be nice,
  // but we keep them behind the session to avoid becoming an open proxy) ----------
  app.get('/vp/:host/*', async (req, reply) => {
    requireUser(req);
    const host = (req.params as any).host as string;
    if (!VP_HOST.test(host)) return reply.code(400).send({ error: 'host not allowed' });
    const rest = realSegmentPath(req.url.slice(`/vp/${host}`.length));
    return pipeUpstream(req, reply, `https://${host}${rest}`, VP_HOST, 'private, max-age=3600');
  });

  app.get('/img/:host/*', async (req, reply) => {
    const host = (req.params as any).host as string;
    if (!IMG_HOST.test(host)) return reply.code(400).send({ error: 'host not allowed' });
    const rest = req.url.slice(`/img/${host}`.length);
    // Plain video thumbnails are public (cacheable by reverse proxies); everything else needs a login.
    const thumbRef = parseThumb(host, rest);
    if (thumbRef) return serveThumb(req, reply, thumbRef);
    requireUser(req);
    return pipeUpstream(req, reply, `https://${host}${rest}`, IMG_HOST, 'private, max-age=604800, immutable');
  });

  // ---------- captions ----------
  app.get('/api/captions', async (req, reply) => {
    requireUser(req);
    const vtt = await fetchCaption(String((req.query as any).u ?? ''));
    return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=3600').send(vtt);
  });

  // ---------- live chat ----------
  app.get('/api/videos/:id/chat', async (req) => {
    requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    // after: running stream, t/c: position in or continuation of a recorded one
    const q = z
      .object({ after: z.coerce.number().int().min(0).optional(), t: z.coerce.number().min(0).max(1e6).default(0), c: z.string().regex(/^[\w%=-]{10,2000}$/).optional() })
      .parse(req.query);
    return q.after != null ? liveChat(id, q.after) : chatReplay(id, q.t, q.c);
  });

  // ---------- comments ----------
  app.get('/api/videos/:id/comments', async (req) => {
    requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const q = z.object({ sort: z.enum(['top', 'new']).default('top'), c: z.string().optional() }).parse(req.query);
    return getComments(id, q.sort === 'new' ? 'NEWEST_FIRST' : 'TOP_COMMENTS', q.c);
  });

  app.get('/api/comments/replies', async (req) => {
    requireUser(req);
    const { t } = z.object({ t: z.string() }).parse(req.query);
    return getReplies(t);
  });

  // ---------- SponsorBlock (k-anonymous hash prefix lookup) ----------
  // ---------- Return YouTube Dislike ----------
  app.get('/api/ryd/:id', async (req, reply) => {
    requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const votes = await getVotes(id);
    if (!votes) return reply.code(404).send({ error: 'Keine Daten' });
    return votes;
  });

  // ---------- DeArrow thumbnails (rendered frame at the voted timestamp) ----------
  app.get('/api/dearrow/thumb/:id', async (req, reply) => {
    requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const { t, d } = z.object({ t: z.coerce.number().min(0).max(24 * 3600), d: z.coerce.number().min(0).max(48 * 3600).optional() }).parse(req.query);
    // DeArrow renders frames on demand and is often busy: until it has one, show
    // YouTube's own automatic frame closest to the voted time – never the clickbait one.
    const fallback = `/img/i.ytimg.com/vi/${id}/${nearestAutoFrame(t, d)}.jpg`;
    try {
      const res = await request(`${config.dearrowThumbApi}/api/v1/getThumbnail?videoID=${id}&time=${t}&generateNow=true`, { headersTimeout: 6000, bodyTimeout: 8000 });
      const ct = String(res.headers['content-type'] ?? '');
      if (res.statusCode !== 200 || !ct.startsWith('image/')) {
        await res.body.dump();
        return reply.header('cache-control', 'private, max-age=600').redirect(fallback);
      }
      const body = Buffer.from(await res.body.arrayBuffer());
      return reply.header('content-type', ct).header('cache-control', 'private, max-age=86400').send(body);
    } catch {
      return reply.header('cache-control', 'no-store').redirect(fallback);
    }
  });

  app.get('/api/sponsorblock/:id', async (req) => {
    requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const segments = await sbCache.wrap(id, async () => {
      const prefix = createHash('sha256').update(id).digest('hex').slice(0, 4);
      const cats = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler', 'poi_highlight'];
      const url = `${config.sponsorblockApi}/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(cats))}&actionTypes=${encodeURIComponent(JSON.stringify(['skip', 'mute', 'poi', 'full']))}`;
      try {
        const res = await request(url, { headersTimeout: 6000, bodyTimeout: 6000 });
        if (res.statusCode === 404) {
          await res.body.dump();
          return [];
        }
        if (res.statusCode !== 200) {
          await res.body.dump();
          throw new Error(`SponsorBlock HTTP ${res.statusCode}`);
        }
        const all: any[] = (await res.body.json()) as any[];
        const hit = all.find((v) => v.videoID === id);
        return (hit?.segments ?? []).map((s: any) => ({
          uuid: s.UUID,
          category: s.category,
          action: s.actionType,
          start: s.segment[0],
          end: s.segment[1],
        }));
      } catch {
        return [];
      }
    });
    return { segments };
  });
}
