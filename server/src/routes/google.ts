// Optional per-user Google account link. Only used for actions that need a
// real YouTube identity (rating videos, writing comments) via the official
// YouTube Data API v3. Watching, feeds and search never touch this.

import type { FastifyInstance } from 'fastify';
import { request } from 'undici';
import { z } from 'zod';
import { sql } from '../db.js';
import { config } from '../config.js';
import { requireUser } from '../auth.js';
import { decrypt, encrypt, token } from '../util/crypto.js';

const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const redirectUri = () => `${config.publicUrl}/api/google/callback`;
const enabled = () => !!(config.google.clientId && config.google.clientSecret);

async function tokenRequest(params: Record<string, string>) {
  const res = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const j: any = await res.body.json();
  if (res.statusCode !== 200) throw Object.assign(new Error(`Google: ${j.error_description ?? j.error ?? res.statusCode}`), { statusCode: 502 });
  return j as { access_token: string; refresh_token?: string; expires_in: number };
}

async function accessToken(userId: number): Promise<string> {
  const [row] = await sql<{ refresh_token: string; access_token: string | null; expires_at: Date | null }[]>`
    SELECT refresh_token, access_token, expires_at FROM google_accounts WHERE user_id = ${userId}`;
  if (!row) throw Object.assign(new Error('Kein Google-Konto verknüpft'), { statusCode: 400 });
  if (row.access_token && row.expires_at && new Date(row.expires_at).getTime() > Date.now() + 60_000) return decrypt(row.access_token);
  const t = await tokenRequest({
    client_id: config.google.clientId!,
    client_secret: config.google.clientSecret!,
    refresh_token: decrypt(row.refresh_token),
    grant_type: 'refresh_token',
  });
  await sql`UPDATE google_accounts SET access_token = ${encrypt(t.access_token)}, expires_at = ${new Date(Date.now() + t.expires_in * 1000)} WHERE user_id = ${userId}`;
  return t.access_token;
}

const NO_CHANNEL = 'Dein verknüpftes Google-Konto hat keinen YouTube-Kanal. Ohne Kanal kann YouTube keine Kommentare annehmen. Hilfe dazu unter Einstellungen → Konto.';

/** YouTube's error in words that help; its own text is partly from the Google+ days. */
export function ytErrorMessage(status: number, error: any): string {
  const reason: string = error?.errors?.[0]?.reason ?? '';
  const message: string = error?.message ?? '';
  if (['ineligibleAccount', 'youtubeSignupRequired', 'authenticatedUserNotChannel'].includes(reason) || /Google\+/.test(message)) return NO_CHANNEL;
  if (reason === 'commentsDisabled') return 'Kommentare sind bei diesem Video deaktiviert';
  if (reason === 'quotaExceeded') return 'Das Tageslimit der YouTube-Schnittstelle ist aufgebraucht – bitte morgen erneut versuchen';
  return `YouTube API: ${message || status}`;
}

async function ytApi(userId: number, method: string, path: string, body?: unknown) {
  const at = await accessToken(userId);
  const res = await request(`https://www.googleapis.com/youtube/v3/${path}`, {
    method: method as any,
    headers: { authorization: `Bearer ${at}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.body.text();
  const j = text ? JSON.parse(text) : {};
  if (res.statusCode >= 400) throw Object.assign(new Error(ytErrorMessage(res.statusCode, j.error)), { statusCode: 502 });
  return j;
}

/**
 * Looks the channel up again while none is known: it may have been created
 * after linking. `null` = YouTube didn't answer, so we can't tell.
 */
async function findChannel(userId: number): Promise<{ title: string | null; hasChannel: boolean | null }> {
  try {
    const j = await ytApi(userId, 'GET', 'channels?part=snippet&mine=true');
    const title: string | null = j.items?.[0]?.snippet?.title ?? null;
    if (title) await sql`UPDATE google_accounts SET channel_title = ${title} WHERE user_id = ${userId}`;
    return { title, hasChannel: !!j.items?.length };
  } catch {
    return { title: null, hasChannel: null };
  }
}

async function syncLocalLike(userId: number, videoId: string, liked: boolean) {
  await sql`INSERT INTO playlists (user_id, title, special) VALUES (${userId}, 'Mag ich', 'liked') ON CONFLICT (user_id, special) DO NOTHING`;
  const [p] = await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND special = 'liked'`;
  if (liked) {
    await sql`INSERT INTO playlist_items (playlist_id, video_id, position)
              VALUES (${p.id}, ${videoId}, (SELECT COALESCE(min(position), 0) - 1 FROM playlist_items WHERE playlist_id = ${p.id}))
              ON CONFLICT DO NOTHING`;
  } else {
    await sql`DELETE FROM playlist_items WHERE playlist_id = ${p.id} AND video_id = ${videoId}`;
  }
}

export async function googleRoutes(app: FastifyInstance) {
  app.get('/api/google/status', async (req) => {
    const user = requireUser(req);
    if (!enabled()) return { enabled: false, connected: false };
    const [row] = await sql<{ channel_title: string | null }[]>`SELECT channel_title FROM google_accounts WHERE user_id = ${user.id}`;
    if (!row) return { enabled: true, connected: false, channelTitle: null, hasChannel: null };
    if (row.channel_title) return { enabled: true, connected: true, channelTitle: row.channel_title, hasChannel: true };
    const c = await findChannel(user.id);
    return { enabled: true, connected: true, channelTitle: c.title, hasChannel: c.hasChannel };
  });

  app.get('/api/google/connect', async (req, reply) => {
    requireUser(req);
    if (!enabled()) return reply.code(400).send({ error: 'Google-Integration ist nicht konfiguriert' });
    const state = token(16);
    reply.setCookie('st_gstate', state, { path: '/api/google', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: 600 });
    const p = new URLSearchParams({
      client_id: config.google.clientId!,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      prompt: 'select_account consent', // lets you pick another account when linking again
      include_granted_scopes: 'true',
      state,
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
  });

  app.get('/api/google/callback', async (req, reply) => {
    const user = requireUser(req);
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(req.query);
    if (q.error || !q.code) return reply.redirect('/settings/account?google=denied');
    if (!q.state || q.state !== req.cookies.st_gstate) return reply.redirect('/settings/account?google=state');
    reply.clearCookie('st_gstate', { path: '/api/google' });
    const t = await tokenRequest({
      code: q.code,
      client_id: config.google.clientId!,
      client_secret: config.google.clientSecret!,
      redirect_uri: redirectUri(),
      grant_type: 'authorization_code',
    });
    if (!t.refresh_token) return reply.redirect('/settings/account?google=norefresh');
    let channelTitle: string | null = null;
    try {
      const res = await request('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { authorization: `Bearer ${t.access_token}` } });
      const j: any = await res.body.json();
      channelTitle = j.items?.[0]?.snippet?.title ?? null;
    } catch {}
    await sql`
      INSERT INTO google_accounts (user_id, refresh_token, access_token, expires_at, channel_title)
      VALUES (${user.id}, ${encrypt(t.refresh_token)}, ${encrypt(t.access_token)}, ${new Date(Date.now() + t.expires_in * 1000)}, ${channelTitle})
      ON CONFLICT (user_id) DO UPDATE SET refresh_token = EXCLUDED.refresh_token, access_token = EXCLUDED.access_token,
        expires_at = EXCLUDED.expires_at, channel_title = EXCLUDED.channel_title`;
    return reply.redirect('/settings/account?google=ok');
  });

  app.delete('/api/google', async (req) => {
    const user = requireUser(req);
    const [row] = await sql<{ refresh_token: string }[]>`SELECT refresh_token FROM google_accounts WHERE user_id = ${user.id}`;
    if (row) {
      try {
        await request(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypt(row.refresh_token))}`, { method: 'POST' });
      } catch {}
      await sql`DELETE FROM google_accounts WHERE user_id = ${user.id}`;
    }
    return { ok: true };
  });

  app.get('/api/google/rating/:id', async (req) => {
    const user = requireUser(req);
    const id = z.string().regex(/^[\w-]{11}$/).parse((req.params as any).id);
    const j = await ytApi(user.id, 'GET', `videos/getRating?id=${id}`);
    return { rating: j.items?.[0]?.rating ?? 'none' };
  });

  /** Local like (always) + YouTube rating (if a Google account is linked). */
  app.post('/api/rate/:id', async (req) => {
    const user = requireUser(req);
    const id = z.string().regex(/^[\w-]{11}$/).parse((req.params as any).id);
    const { rating } = z.object({ rating: z.enum(['like', 'dislike', 'none']) }).parse(req.body);
    await syncLocalLike(user.id, id, rating === 'like');
    let youtube = false;
    if (enabled()) {
      const [linked] = await sql`SELECT 1 FROM google_accounts WHERE user_id = ${user.id}`;
      if (linked) {
        await ytApi(user.id, 'POST', `videos/rate?id=${id}&rating=${rating}`);
        youtube = true;
      }
    }
    return { ok: true, youtube };
  });

  app.post('/api/google/comment/:id', async (req) => {
    const user = requireUser(req);
    const id = z.string().regex(/^[\w-]{11}$/).parse((req.params as any).id);
    const body = z.object({ text: z.string().trim().min(1).max(10000), parentId: z.string().max(200).optional() }).parse(req.body);
    if (body.parentId) {
      return ytApi(user.id, 'POST', 'comments?part=snippet', { snippet: { parentId: body.parentId, textOriginal: body.text } });
    }
    return ytApi(user.id, 'POST', 'commentThreads?part=snippet', {
      snippet: { videoId: id, topLevelComment: { snippet: { textOriginal: body.text } } },
    });
  });
}
