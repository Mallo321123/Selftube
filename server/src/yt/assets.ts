// Small files from YouTube that are passed on to clients or kept in the archive.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { request } from 'undici';
import { config } from '../config.js';
import { TtlCache } from '../util/cache.js';
import { thumbFallbacks, thumbUrl, type ThumbRef } from '../util/thumbs.js';
import { ytDispatcher } from './client.js';
import { getPoToken, potEnabled } from './potoken.js';
import { ytdlpBaseArgs } from './streams.js';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const captionCache = new TtlCache<string>(500, 60 * 60_000);

/** Loads a caption track as WebVTT. Only YouTube's timedtext endpoint is allowed. */
export async function fetchCaption(url: string): Promise<string> {
  const u = URL.canParse(url) ? new URL(url) : null;
  if (u?.protocol !== 'https:' || u.hostname !== 'www.youtube.com' || u.pathname !== '/api/timedtext') {
    throw Object.assign(new Error('invalid caption url'), { statusCode: 400 });
  }
  const id = u.searchParams.get('v') ?? '';
  const lang = u.searchParams.get('lang') ?? '';
  const auto = u.searchParams.get('kind') === 'asr';
  // the URL itself is signed and changes with every lookup
  return captionCache.wrap(`${id}|${lang}|${auto}|${u.searchParams.get('name') ?? ''}|${u.searchParams.get('tlang') ?? ''}`, async () => {
    // YouTube answers web clients (exp=xpe) with an empty page unless they send a PO token
    if (u.searchParams.get('exp')?.includes('xpe')) {
      const token = potEnabled() && /^[\w-]{11}$/.test(id) ? await getPoToken(id).catch(() => null) : null;
      if (token) {
        u.searchParams.set('potc', '1');
        u.searchParams.set('pot', token);
        u.searchParams.set('c', 'WEB');
      }
    }
    const vtt = await loadVtt(u).catch(() => null);
    if (vtt) return vtt;
    const other = config.ytdlpEnabled && /^[\w-]{11}$/.test(id) ? await ytdlpCaptionUrl(id, lang, auto).catch(() => null) : null;
    const second = other ? await loadVtt(other).catch(() => null) : null;
    if (!second) throw Object.assign(new Error('Untertitel nicht verfügbar'), { statusCode: 502 });
    return second;
  });
}

async function loadVtt(u: URL): Promise<string | null> {
  u.searchParams.set('fmt', 'vtt');
  const res = await request(u.toString(), { dispatcher: ytDispatcher, headers: { 'user-agent': UA }, headersTimeout: 15_000, bodyTimeout: 20_000 });
  const t = await res.body.text();
  return res.statusCode === 200 && t.startsWith('WEBVTT') ? t : null;
}

type Subs = Record<string, { ext: string; url: string }[]>;
const ytdlpSubs = new TtlCache<{ manual: Subs; auto: Subs }>(100, 30 * 60_000);

/** Caption URL from yt-dlp, whose other clients need no token. */
async function ytdlpCaptionUrl(id: string, lang: string, auto: boolean): Promise<URL | null> {
  const subs = await ytdlpSubs.wrap(id, async () => {
    const { stdout } = await promisify(execFile)(config.ytdlpPath, ['-J', '--skip-download', '--ignore-no-formats-error', ...ytdlpBaseArgs(), '--', `https://www.youtube.com/watch?v=${id}`], { timeout: 45_000, maxBuffer: 64 * 1024 * 1024 });
    const d = JSON.parse(stdout);
    return { manual: d.subtitles ?? {}, auto: d.automatic_captions ?? {} };
  });
  const list = auto ? (subs.auto[`${lang}-orig`] ?? subs.auto[lang]) : subs.manual[lang];
  const url = list?.find((s) => s.ext === 'vtt')?.url;
  if (!url) return null;
  const u = new URL(url);
  return u.hostname === 'www.youtube.com' && u.pathname === '/api/timedtext' ? u : null;
}

export interface Thumb {
  type: string;
  body: Buffer;
  /** YouTube's grey placeholder: no size of this thumbnail exists (deleted/private video) */
  placeholder: boolean;
}

/** Loads a video thumbnail, falling back to smaller sizes. null = nothing usable, throws if unreachable. */
export async function fetchThumb(t: ThumbRef): Promise<Thumb | null> {
  let last: Thumb | null = null;
  for (const name of thumbFallbacks(t.name)) {
    const res = await request(thumbUrl(t, name), { dispatcher: ytDispatcher, headers: { 'user-agent': UA }, headersTimeout: 10_000, bodyTimeout: 15_000 });
    const body = Buffer.from(await res.body.arrayBuffer());
    const type = String(res.headers['content-type'] ?? 'image/jpeg');
    if (res.statusCode === 200) return { type, body, placeholder: false };
    if (res.statusCode !== 404) return null;
    if (type.startsWith('image/')) last = { type, body, placeholder: true };
  }
  return last;
}
