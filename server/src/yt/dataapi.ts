// Official YouTube Data API v3 with a user's linked Google account.

import { request } from 'undici';
import { sql } from '../db.js';
import { config } from '../config.js';
import { decrypt, encrypt } from '../util/crypto.js';

export async function tokenRequest(params: Record<string, string>) {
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
  if (reason === 'rateLimitExceeded') return 'Zu viele Nachrichten in kurzer Zeit – bitte kurz warten';
  if (reason === 'liveChatDisabled') return 'Der Chat ist bei diesem Stream deaktiviert';
  if (reason === 'liveChatEnded' || reason === 'liveChatNotFound') return 'Der Chat ist beendet';
  return `YouTube API: ${message || status}`;
}

export async function ytApi(userId: number, method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const at = await accessToken(userId);
  const res = await request(`https://www.googleapis.com/youtube/v3/${path}`, {
    method: method as any,
    headers: { authorization: `Bearer ${at}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.body.text();
  const j = text ? JSON.parse(text) : {};
  if (res.statusCode >= 400) throw Object.assign(new Error(ytErrorMessage(res.statusCode, j.error)), { statusCode: 502, ytStatus: res.statusCode, reason: j.error?.errors?.[0]?.reason as string | undefined });
  return j;
}

/**
 * Looks up the linked account's channel and stores it. Repeated while none is
 * known: it may have been created after linking. `hasChannel: null` = YouTube
 * didn't answer, so we can't tell.
 */
export async function findChannel(userId: number): Promise<{ title: string | null; hasChannel: boolean | null }> {
  try {
    const c = (await ytApi(userId, 'GET', 'channels?part=snippet&mine=true')).items?.[0];
    if (!c) return { title: null, hasChannel: false };
    const title: string | null = c.snippet?.title ?? null;
    await sql`
      UPDATE google_accounts SET channel_title = ${title}, channel_id = ${c.id}, channel_handle = ${c.snippet?.customUrl ?? null}
      WHERE user_id = ${userId}`;
    return { title, hasChannel: true };
  } catch {
    return { title: null, hasChannel: null };
  }
}
