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
import { findChannel, tokenRequest, ytApi } from '../yt/dataapi.js';
import { recordComment } from '../comments.js';
import { expectMessage } from '../yt/livechat.js';
import { TtlCache } from '../util/cache.js';

const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const redirectUri = () => `${config.publicUrl}/api/google/callback`;
const enabled = () => !!(config.google.clientId && config.google.clientSecret);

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
    const [row] = await sql<{ channel_title: string | null; channel_id: string | null }[]>`SELECT channel_title, channel_id FROM google_accounts WHERE user_id = ${user.id}`;
    if (!row) return { enabled: true, connected: false, channelTitle: null, hasChannel: null };
    if (row.channel_id) return { enabled: true, connected: true, channelTitle: row.channel_title, hasChannel: true };
    const c = await findChannel(user.id);
    return { enabled: true, connected: true, channelTitle: c.title ?? row.channel_title, hasChannel: c.hasChannel };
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
    await sql`
      INSERT INTO google_accounts (user_id, refresh_token, access_token, expires_at)
      VALUES (${user.id}, ${encrypt(t.refresh_token)}, ${encrypt(t.access_token)}, ${new Date(Date.now() + t.expires_in * 1000)})
      ON CONFLICT (user_id) DO UPDATE SET refresh_token = EXCLUDED.refresh_token, access_token = EXCLUDED.access_token,
        expires_at = EXCLUDED.expires_at, channel_title = NULL, channel_id = NULL, channel_handle = NULL`;
    await findChannel(user.id);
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

  /** Writes into the chat of a running stream. */
  const chatIds = new TtlCache<string>(200, 30 * 60_000);
  app.post('/api/google/chat/:id', async (req, reply) => {
    const user = requireUser(req);
    const id = z.string().regex(/^[\w-]{11}$/).parse((req.params as any).id);
    const { text } = z.object({ text: z.string().trim().min(1).max(200) }).parse(req.body);
    const liveChatId = chatIds.get(id) ?? (await ytApi(user.id, 'GET', `videos?part=liveStreamingDetails&id=${id}`)).items?.[0]?.liveStreamingDetails?.activeLiveChatId;
    if (!liveChatId) return reply.code(400).send({ error: 'Dieser Stream hat gerade keinen Chat' });
    chatIds.set(id, liveChatId);
    try {
      await ytApi(user.id, 'POST', 'liveChat/messages?part=snippet', { snippet: { liveChatId, type: 'textMessageEvent', textMessageDetails: { messageText: text } } });
    } catch (e: any) {
      if (e.reason === 'liveChatEnded' || e.reason === 'liveChatNotFound') chatIds.delete(id);
      // e.g. members or subscribers only, or blocked by the channel
      if (e.reason === 'forbidden') e.message = 'Du darfst in diesem Chat nicht schreiben. Vielleicht ist er auf Mitglieder oder Abonnenten beschränkt.';
      throw e;
    }
    expectMessage(id);
    return { ok: true };
  });

  app.post('/api/google/comment/:id', async (req) => {
    const user = requireUser(req);
    const id = z.string().regex(/^[\w-]{11}$/).parse((req.params as any).id);
    const body = z.object({ text: z.string().trim().min(1).max(10000), parentId: z.string().max(200).optional() }).parse(req.body);
    const res = body.parentId
      ? await ytApi(user.id, 'POST', 'comments?part=snippet', { snippet: { parentId: body.parentId, textOriginal: body.text } })
      : await ytApi(user.id, 'POST', 'commentThreads?part=snippet', { snippet: { videoId: id, topLevelComment: { snippet: { textOriginal: body.text } } } });
    // the comment is online, so a problem here must not look like a failed post
    await recordComment(user.id, id, body.text, res).catch((e) => req.log.error({ err: e }, 'comment not recorded'));
    return { ok: true, id: res.id };
  });
}
