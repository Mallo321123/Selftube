import { chooseAudio, type AudioKind, type AudioPreference } from './audio.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { request } from 'undici';
import { config } from '../config.js';
import { TtlCache } from '../util/cache.js';
import { retryDropped } from '../util/resume.js';
import { sql } from '../db.js';
import { yt, ytDispatcher, resetYt } from './client.js';
import { isBotCheck, isBotWall, onVpnRotated, reportBotSignal, rotateVpn, rotationRunning, setCanary, vpnEnabled, vpnState, waitForRotation } from './vpn.js';
import { encodeMesh, parseProjection } from './projection.js';
import { clearPoTokens, getPoToken, potEnabled } from './potoken.js';

const execFileP = promisify(execFile);

export interface Range { start: number; end: number }

export interface StreamFormat {
  itag: number;
  url: string;
  mime: string; // e.g. video/mp4
  codecs: string;
  bitrate: number;
  width?: number;
  height?: number;
  fps?: number;
  qualityLabel?: string;
  audioSampleRate?: number;
  audioChannels?: number;
  audioLang?: string;
  audioLabel?: string;
  audioKind?: AudioKind;
  initRange?: Range;
  indexRange?: Range;
  hasVideo: boolean;
  hasAudio: boolean;
  /** 360°/VR180 picture (panorama or mesh); other clients deliver a flat front view of the same video */
  spherical?: boolean;
}

export interface ResolvedStreams {
  source: string;
  durationS: number;
  isLive: boolean;
  /** Adaptive formats with byte ranges (usable for a DASH manifest). */
  adaptive: StreamFormat[];
  /** Muxed audio+video formats (simple <video src>). */
  progressive: StreamFormat[];
  hlsUrl?: string;
  expiresAt: number;
  /** 360°/VR180 video: needs the mesh from getProjection() to be shown properly */
  spherical?: boolean;
}

export class StreamError extends Error {
  constructor(message: string, public reasons: string[]) {
    super(message);
  }
}

const cache = new TtlCache<ResolvedStreams>(300);

// ---------- load timing (to find out where slow loads spend their time) ----------
export interface LoadStep {
  step: string;
  ms: number;
  ok: boolean;
  note?: string;
}
export interface SlowLoad {
  at: string;
  kind: 'streams' | 'details';
  ms: number;
  steps: LoadStep[];
}
const SLOW_MS = 4000;
const slowLoads: SlowLoad[] = [];

/** Keeps the last slow loads (without video IDs) for the admin page. */
export function recordLoad(kind: SlowLoad['kind'], ms: number, steps: LoadStep[]): void {
  if (ms < SLOW_MS) return;
  slowLoads.unshift({ at: new Date().toISOString(), kind, ms, steps });
  slowLoads.length = Math.min(slowLoads.length, 20);
}
export const recentSlowLoads = (): SlowLoad[] => slowLoads;

async function timed<T>(steps: LoadStep[], step: string, fn: () => Promise<T>): Promise<T> {
  const t = Date.now();
  try {
    const r = await fn();
    steps.push({ step, ms: Date.now() - t, ok: true });
    return r;
  } catch (e: any) {
    steps.push({ step, ms: Date.now() - t, ok: false, note: String(e?.stderr || e?.message || e).trim().split('\n').pop()?.slice(0, 120) });
    throw e;
  }
}

/** Health stats + circuit breaker so failing clients don't slow down every request. */
const clientHealth = new Map<string, { lastFail: number; fails: number; ok: number; streak: number }>();
const BREAKER_MS = 10 * 60_000;

/** Web clients only work with a PO token (and today often only via SABR). */
const NEEDS_POT = new Set(['WEB', 'MWEB']);

/** Configured clients, plus MWEB as a last InnerTube fallback when a PO token provider is set up. */
export function configuredClients(): string[] {
  const list = config.ytClients.filter((c) => potEnabled() || !NEEDS_POT.has(c));
  if (potEnabled() && !list.includes('MWEB')) list.push('MWEB');
  return list;
}

function orderedClients(): string[] {
  const all = configuredClients();
  const now = Date.now();
  const open = (c: string) => {
    const h = clientHealth.get(c);
    return !!h && h.streak >= 2 && now - h.lastFail < BREAKER_MS;
  };
  const usable = all.filter((c) => !open(c));
  // never skip everything – if all breakers are open, try the configured order again
  return usable.length ? usable : all;
}

function mark(client: string, ok: boolean) {
  const h = clientHealth.get(client) ?? { lastFail: 0, fails: 0, ok: 0, streak: 0 };
  if (ok) {
    h.ok++;
    h.streak = 0;
  } else {
    h.fails++;
    h.streak++;
    h.lastFail = Date.now();
  }
  clientHealth.set(client, h);
}

export function streamHealth() {
  return Object.fromEntries(clientHealth);
}

function expiryOf(url: string | undefined): number {
  try {
    const exp = Number(new URL(url!).searchParams.get('expire'));
    if (exp) return exp * 1000;
  } catch {}
  return Date.now() + 3 * 3600_000;
}

/**
 * Range request to a video server. googlevideo often answers 302 to another of
 * its servers (load balancing) – that is normal and has to be followed.
 */
async function fetchRange(url: string, range: string, headers: Record<string, string> = {}): Promise<Uint8Array | null> {
  // a cut connection says nothing about the URL, so it must not count as rejected
  return retryDropped(() => fetchRangeOnce(url, range, headers)).catch(() => null);
}

async function fetchRangeOnce(url: string, range: string, headers: Record<string, string>): Promise<Uint8Array | null> {
  for (let hop = 0; hop < 4; hop++) {
    const res = await request(url, { headers: { ...headers, range: `bytes=${range}` }, dispatcher: ytDispatcher, headersTimeout: 8000, bodyTimeout: 8000 });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      await res.body.dump();
      const next = new URL(String(res.headers.location), url);
      if (!/(^|\.)googlevideo\.com$/.test(next.hostname)) return null;
      url = next.toString();
      continue;
    }
    if (res.statusCode !== 200 && res.statusCode !== 206) {
      await res.body.dump();
      return null;
    }
    return new Uint8Array(await res.body.arrayBuffer());
  }
  return null;
}

/**
 * Probe: does the URL actually deliver bytes – also deep inside the file?
 * Without a PO token YouTube often serves only the first few MB and then
 * answers 403, which would break playback after a minute or two.
 */
export async function probe(url: string, length?: number): Promise<boolean> {
  const ranges = ['0-1023'];
  if (length && length > DEEP_PROBE_MIN) {
    const s = Math.floor(length * 0.85);
    ranges.push(`${s}-${s + 1023}`);
  }
  return (await Promise.all(ranges.map((r) => fetchRange(url, r)))).every((b) => b !== null);
}
const DEEP_PROBE_MIN = 4_000_000;

/** Reads init (ftyp+moov) and index (sidx) byte ranges from the head of a fragmented MP4. */
export function parseMp4Ranges(buf: Uint8Array): { init: Range; index: Range } | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 0;
  let moovEnd = -1;
  while (off + 8 <= buf.length) {
    let size = dv.getUint32(off);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    let header = 8;
    if (size === 1) {
      if (off + 16 > buf.length) return null;
      size = Number(dv.getBigUint64(off + 8));
      header = 16;
    }
    if (size < header) return null;
    if (type === 'moov') moovEnd = off + size - 1;
    if (type === 'sidx') {
      if (moovEnd < 0) return null;
      return { init: { start: 0, end: moovEnd }, index: { start: off, end: off + size - 1 } };
    }
    if (type === 'moof' || type === 'mdat') return null;
    off += size;
  }
  return null;
}

async function mp4Ranges(url: string, headers: Record<string, string> = {}): Promise<{ init: Range; index: Range } | null> {
  const buf = await fetchRange(url, '0-65535', headers);
  return buf && parseMp4Ranges(buf);
}

function parseMime(mimeType: string): { mime: string; codecs: string } {
  const [mime, rest] = mimeType.split(';');
  const codecs = rest?.match(/codecs="([^"]+)"/)?.[1] ?? '';
  return { mime: mime.trim(), codecs };
}

async function viaInnertube(id: string, client: string): Promise<ResolvedStreams> {
  const session = await yt();
  // Web clients need a PO token bound to this session's visitor ID; it goes into
  // the player request and onto every stream URL (pot=…).
  let pot: string | undefined;
  if (NEEDS_POT.has(client)) {
    const visitor = session.session.context.client.visitorData;
    if (!visitor) throw new Error('no visitor data for PO token');
    pot = await getPoToken(visitor);
  }
  const info: any = await session.getBasicInfo(id, { client: client as any, ...(pot ? { po_token: pot } : {}) });
  const ps = info.playability_status;
  if (ps?.status && ps.status !== 'OK') throw new Error(`${ps.status}: ${ps.reason ?? ''}`.trim());
  const sd = info.streaming_data;
  if (!sd) throw new Error('no streaming data');
  const isLive = !!info.basic_info?.is_live;

  if (isLive) {
    if (!sd.hls_manifest_url) throw new Error('live without HLS manifest');
    return {
      source: client,
      durationS: 0,
      isLive,
      adaptive: [],
      progressive: [],
      hlsUrl: sd.hls_manifest_url,
      expiresAt: Math.min(expiryOf(sd.hls_manifest_url), Date.now() + 3600_000),
    };
  }

  const player = session.session.player;
  const conv = async (f: any): Promise<StreamFormat | null> => {
    try {
      let url: string = f.url && !f.signature_cipher && !f.cipher && !/[?&]n=/.test(f.url) ? f.url : await f.decipher(player);
      if (!url) return null;
      if (pot) {
        const u = new URL(url);
        if (u.searchParams.get('sabr') === '1') return null; // SABR needs YouTube's own protocol
        u.searchParams.set('pot', pot);
        url = u.toString();
      }
      const { mime, codecs } = parseMime(f.mime_type);
      return {
        itag: f.itag,
        url,
        mime,
        codecs,
        bitrate: f.bitrate ?? f.average_bitrate ?? 0,
        width: f.width,
        height: f.height,
        fps: f.fps,
        qualityLabel: f.quality_label,
        audioSampleRate: f.audio_sample_rate ? Number(f.audio_sample_rate) : undefined,
        audioChannels: f.audio_channels,
        audioLang: f.audio_track?.id?.split('.')[0] ?? f.language ?? undefined,
        audioLabel: f.audio_track?.display_name,
        // not audio_is_default: that is the dub in the language of the request
        audioKind: f.has_audio && !f.has_video ? (f.is_auto_dubbed ? 'auto-dub' : f.is_dubbed ? 'dub' : f.is_original ? 'original' : 'other') : undefined,
        initRange: f.init_range ? { start: Number(f.init_range.start), end: Number(f.init_range.end) } : undefined,
        indexRange: f.index_range ? { start: Number(f.index_range.start), end: Number(f.index_range.end) } : undefined,
        hasVideo: !!f.has_video,
        hasAudio: !!f.has_audio,
        spherical: f.projection_type === 'MESH' || f.projection_type === 'EQUIRECTANGULAR' || undefined,
      };
    } catch {
      return null;
    }
  };

  const adaptiveRaw: any[] = (sd.adaptive_formats ?? []).filter((f: any) => !f.is_drc && !f.xtags?.includes('drc'));
  const adaptive = (await Promise.all(adaptiveRaw.map(conv))).filter((f): f is StreamFormat => !!f && !!f.indexRange && !!f.initRange);
  const progressive = (await Promise.all((sd.formats ?? []).map(conv))).filter((f): f is StreamFormat => !!f);

  // Probe the smallest video that is big enough for the deep check: the largest
  // ones (4K) are rarely cached at YouTube and can take seconds to answer.
  const size = (f: StreamFormat) => Number([...adaptiveRaw, ...(sd.formats ?? [])].find((x: any) => x.itag === f.itag)?.content_length) || 0;
  const videos = adaptive.filter((f) => f.hasVideo).sort((a, b) => size(a) - size(b));
  const testVideo = videos.find((f) => size(f) > DEEP_PROBE_MIN) ?? videos.at(-1) ?? progressive[0];
  if (!testVideo) throw new Error('no playable formats');
  if (!(await probe(testVideo.url, size(testVideo) || undefined))) throw new Error('stream URL rejected (403 / PO token required)');

  return {
    source: client,
    durationS: info.basic_info?.duration ?? 0,
    isLive,
    adaptive,
    progressive,
    hlsUrl: sd.hls_manifest_url ?? undefined,
    expiresAt: expiryOf(testVideo.url),
  };
}

/** yt-dlp arguments shared by stream resolution and downloads (proxy/VPN, PO tokens). */
export function ytdlpBaseArgs(): string[] {
  const args = ['--no-warnings', '--no-playlist', ...config.ytdlpExtraArgs];
  if (config.ytProxy) args.push('--proxy', config.ytProxy);
  if (potEnabled()) {
    // bgutil plugin: tokens for every client that needs one; mweb as an extra fallback
    args.push('--extractor-args', `youtubepot-bgutilhttp:base_url=${config.potProviderUrl}`);
    if (!config.ytdlpExtraArgs.some((a) => a.includes('player_client') || a.includes('player-client'))) {
      args.push('--extractor-args', 'youtube:player_client=default,mweb');
    }
  }
  return args;
}

async function viaYtdlp(id: string): Promise<ResolvedStreams> {
  const args = ['-J', '--skip-download', ...ytdlpBaseArgs(), '--', `https://www.youtube.com/watch?v=${id}`];
  const { stdout } = await execFileP(config.ytdlpPath, args, { timeout: 45_000, maxBuffer: 64 * 1024 * 1024 });
  const d = JSON.parse(stdout);
  const formats: any[] = d.formats ?? [];
  const isLive = !!d.is_live;
  const hls = formats.find((f) => f.protocol?.startsWith('m3u8') && f.manifest_url)?.manifest_url;
  const progressive: StreamFormat[] = formats
    .filter((f) => f.protocol === 'https' && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && f.url)
    .map((f) => ({
      itag: Number.parseInt(f.format_id, 10) || 0,
      url: f.url,
      mime: `video/${f.ext}`,
      codecs: `${f.vcodec}, ${f.acodec}`,
      bitrate: Math.round((f.tbr ?? 0) * 1000),
      width: f.width,
      height: f.height,
      fps: f.fps,
      hasVideo: true,
      hasAudio: true,
    }));

  // Adaptive MP4 formats (H.264 / AV1 / AAC) -> DASH. yt-dlp doesn't expose the
  // byte ranges, so we read them from the container header ourselves.
  let adaptive: StreamFormat[] = [];
  if (!isLive) {
    const cands = formats.filter(
      (f) =>
        f.protocol === 'https' &&
        f.url &&
        (f.ext === 'mp4' || f.ext === 'm4a') &&
        /^\d+$/.test(String(f.format_id)) &&
        ((f.vcodec && f.vcodec !== 'none') !== (f.acodec && f.acodec !== 'none')),
    );
    // Fresh yt-dlp URLs occasionally answer 403 for a moment – retry once.
    let withRanges: (StreamFormat | null)[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 2500));
      withRanges = await Promise.all(
        cands.map(async (f) => {
          const r = await mp4Ranges(f.url, { 'user-agent': f.http_headers?.['User-Agent'] ?? '' });
          if (!r) return null;
          const hasVideo = !!f.vcodec && f.vcodec !== 'none';
          return {
            itag: Number(f.format_id),
            url: f.url,
            mime: hasVideo ? 'video/mp4' : 'audio/mp4',
            codecs: hasVideo ? f.vcodec : f.acodec,
            bitrate: Math.round((f.tbr ?? f.vbr ?? f.abr ?? 0) * 1000),
            width: f.width ?? undefined,
            height: f.height ?? undefined,
            fps: f.fps ?? undefined,
            audioSampleRate: f.asr ?? undefined,
            audioChannels: f.audio_channels ?? undefined,
            audioLang: hasVideo ? undefined : f.language ?? undefined,
            // yt-dlp: 10 = original, 5 = default for the request, -10 = audio description
            audioKind: hasVideo ? undefined : f.language_preference === 10 ? 'original' : f.language_preference === -10 ? 'other' : f.language ? 'dub' : undefined,
            initRange: r.init,
            indexRange: r.index,
            hasVideo,
            hasAudio: !hasVideo,
            // yt-dlp mixes clients: some formats are the panorama, some the flat view
            spherical: hasVideo && /\b(mesh|equirectangular)\b/i.test(f.format_note ?? '') ? true : undefined,
          } as StreamFormat;
        }),
      );
      if (withRanges.some((f) => f?.hasVideo) && withRanges.some((f) => f?.hasAudio)) break;
    }
    adaptive = withRanges.filter((f): f is StreamFormat => !!f);
    if (!adaptive.some((f) => f.hasVideo) || !adaptive.some((f) => f.hasAudio)) adaptive = [];
  }

  if (!hls && progressive.length === 0 && adaptive.length === 0) throw new Error('yt-dlp returned no playable formats');
  const anyUrl = adaptive[0]?.url ?? hls ?? progressive[0]?.url;
  return {
    source: adaptive.length ? 'yt-dlp (DASH)' : 'yt-dlp',
    durationS: d.duration ?? 0,
    isLive,
    adaptive,
    progressive,
    hlsUrl: hls,
    expiresAt: Math.min(expiryOf(anyUrl), Date.now() + (isLive ? 3600_000 : 5 * 3600_000)),
  };
}

/** Only one muxed file (e.g. MWEB's 360p): playable, but no quality selection. */
const isWeak = (r: ResolvedStreams) => !r.isLive && r.adaptive.length === 0 && !r.hlsUrl;

async function resolveOnce(id: string, steps: LoadStep[]): Promise<{ result: ResolvedStreams; innertubeBot: boolean }> {
  const reasons: string[] = [];
  // A progressive-only result is kept as a last resort: yt-dlp usually still
  // finds a DASH/HLS source with every quality.
  let weak: ResolvedStreams | undefined;
  for (const client of orderedClients()) {
    try {
      const r = await timed(steps, client, () => viaInnertube(id, client));
      mark(client, true);
      if (!isWeak(r)) return { result: r, innertubeBot: false };
      weak ??= r;
      reasons.push(`${client}: nur ein Format ohne Qualitätsauswahl`);
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 160);
      // a premiere or stream that hasn't started: no client and no yt-dlp can help, and the clients aren't broken
      if (/^LIVE_STREAM_OFFLINE/.test(msg)) throw new StreamError('Hat noch nicht begonnen', [`${client}: ${msg}`]);
      mark(client, false);
      reasons.push(`${client}: ${msg}`);
      if (/decipher|player/i.test(msg)) resetYt();
      // Content errors are the same for every client – don't hammer YouTube.
      if (/private|removed|terminated|does not exist|copyright/i.test(msg)) break;
    }
  }
  // still counts as a bot check: the full-quality clients were blocked
  const innertubeBot = isBotCheck(reasons);
  if (config.ytdlpEnabled) {
    try {
      const r = await timed(steps, 'yt-dlp', () => viaYtdlp(id));
      if (!isWeak(r) || !weak) return { result: r, innertubeBot };
    } catch (e: any) {
      reasons.push(`yt-dlp: ${String(e?.stderr || e?.message || e).trim().split('\n').pop()?.slice(0, 200)}`);
    }
  }
  if (weak) return { result: weak, innertubeBot };
  throw new StreamError('Video konnte nicht geladen werden', reasons);
}

/** 360° video: only the panorama formats, the flat ones can't be mixed with them. */
export function onlySpherical(r: ResolvedStreams): ResolvedStreams {
  if (!r.adaptive.some((f) => f.spherical)) return r;
  return { ...r, spherical: true, adaptive: r.adaptive.filter((f) => !f.hasVideo || f.spherical) };
}

async function resolve(id: string): Promise<ResolvedStreams> {
  const steps: LoadStep[] = [];
  const t0 = Date.now();
  try {
    return onlySpherical(await resolveSteps(id, steps));
  } finally {
    recordLoad('streams', Date.now() - t0, steps);
  }
}

async function resolveSteps(id: string, steps: LoadStep[]): Promise<ResolvedStreams> {
  // Don't fire requests into a tunnel that is being rebuilt.
  if (rotationRunning()) await timed(steps, 'Warten auf VPN-Wechsel', waitForRotation);
  try {
    const { result, innertubeBot } = await resolveOnce(id, steps);
    reportBotSignal(innertubeBot);
    return result;
  } catch (e) {
    if (!(e instanceof StreamError) || !isBotCheck(e.reasons) || !vpnEnabled()) throw e;
    reportBotSignal(true);
    // Nothing worked and YouTube is bot-checking this IP: switch to a verified
    // VPN server (several attempts if needed) and retry once.
    if (config.vpn.autoRotate && (await timed(steps, 'VPN-Wechsel (Bot-Prüfung)', () => rotateVpn('Bot-Prüfung – kein Abrufweg funktionierte')))) {
      try {
        return (await resolveOnce(id, steps)).result;
      } catch (e2) {
        e = e2;
      }
    }
    if (e instanceof StreamError) {
      const v = await vpnState().catch(() => null);
      if (v?.lastError) e.reasons.push(`VPN: ${v.lastError}`);
      else if (v?.ip) e.reasons.push(`VPN: aktuelle IP ${v.ip}${v.location ? ` (${v.location})` : ''} wird ebenfalls geprüft – bitte gleich erneut versuchen`);
    }
    throw e;
  }
}

// Canary for the VPN: is the current exit IP bot-checked? Uses the app clients
// (the ones that normally deliver full quality) with a tiny player request.
/**
 * Random regular videos from any user's watch history, so the test request
 * looks like normal viewing instead of hitting the same video every time.
 * VPN_CHECK_VIDEO comes last: it is only asked when none of them gave a result.
 */
async function canaryVideos(n: number): Promise<string[]> {
  const rows = await sql<{ video_id: string }[]>`
    SELECT h.video_id FROM watch_history h
    LEFT JOIN videos v ON v.id = h.video_id
    WHERE v.kind IS NULL OR v.kind IN ('video', 'short')
    ORDER BY random() LIMIT ${n}`.catch(() => []);
  return [...new Set([...rows.map((r) => r.video_id), config.vpn.canaryVideo])];
}

setCanary(async () => {
  const rateLimited = (err: any) => /\b429\b/.test(String(err?.message ?? err));
  let s: Awaited<ReturnType<typeof yt>>;
  try {
    s = await yt();
  } catch (err) {
    if (rateLimited(err)) return 'blocked';
    throw err;
  }
  const clients = configuredClients().filter((c) => !NEEDS_POT.has(c)).slice(0, 2);
  let sawBot = false;
  // A random video may since have been deleted, made private or age-restricted:
  // such answers say nothing about the IP, so the next video is tried.
  for (const id of await canaryVideos(3)) {
    for (const c of clients) {
      try {
        const info: any = await s.getBasicInfo(id, { client: c as any });
        const ps = info.playability_status;
        if (ps?.status === 'OK') return 'ok';
        // the fallback video is public: if it wants a login, that is the bot wall (in any language)
        const wall = isBotWall(`${ps?.reason ?? ''}`) || (id === config.vpn.canaryVideo && ps?.status === 'LOGIN_REQUIRED');
        if (!wall) break;
        sawBot = true;
      } catch (err: any) {
        if (isBotWall(String(err?.message ?? err)) || rateLimited(err)) sawBot = true;
        else break;
      }
    }
  }
  return sawBot ? 'blocked' : 'unknown';
});

// Stream URLs and sessions are bound to the exit IP – start fresh after a VPN switch.
onVpnRotated(() => {
  cache.clear();
  clientHealth.clear();
  clearPoTokens();
  resetYt();
});

/** Keeps yt-dlp up to date – YouTube changes break old versions within weeks. */
export function startYtdlpUpdater(log: (m: string) => void): void {
  const cmd = config.ytdlpUpdateCmd;
  if (!cmd || !config.ytdlpEnabled) return;
  const run = () =>
    execFile('/bin/sh', ['-c', cmd], { timeout: 5 * 60_000 }, (err, stdout) => {
      if (err) log(`yt-dlp update failed: ${err.message.split('\n')[0]}`);
      else log(`yt-dlp update: ${stdout.trim().split('\n').pop() ?? 'ok'}`);
    });
  setTimeout(run, 60_000);
  setInterval(run, 24 * 3600_000).unref();
}

export function getStreams(id: string, refresh = false): Promise<ResolvedStreams> {
  if (refresh) cache.delete(id);
  // a fallback-quality result is only kept briefly, so the next attempt can find a better source
  return cache.wrap(id, () => resolve(id), (r) => (isWeak(r) ? 10 * 60_000 : Math.max(60_000, Math.min(r.expiresAt - Date.now() - 30 * 60_000, 5 * 3600_000))));
}

const projections = new TtlCache<Buffer | null>(50, 60 * 60_000);

/** How a 360° video is wrapped around the viewer (read from the header of one of its files). */
export function getProjection(id: string): Promise<Buffer | null> {
  return projections.wrap(id, async () => {
    const s = await getStreams(id);
    const f = s.spherical && s.adaptive.find((x) => x.hasVideo && x.mime === 'video/mp4' && x.initRange);
    if (!f) return null;
    const init = await fetchRange(f.url, `0-${f.initRange!.end}`);
    try {
      const mesh = init && parseProjection(init);
      return mesh ? encodeMesh(mesh) : null;
    } catch {
      return null; // unknown or broken mesh: the player shows the flat picture
    }
  }, (v) => (v ? 60 * 60_000 : 60_000));
}

// ---------- manifest helpers ----------

/** Rewrites googlevideo URLs to our streaming proxy. */
export function proxVideoUrl(raw: string): string {
  const u = new URL(raw);
  return `/vp/${u.hostname}${u.pathname}${u.search}`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Builds a static DASH manifest (SegmentBase) from adaptive formats. */
export function buildDashManifest(r: ResolvedStreams, pref: AudioPreference): string {
  const groups = new Map<string, StreamFormat[]>();
  for (const f of r.adaptive) {
    const key = f.hasVideo ? `v|${f.mime}|${f.codecs.split('.')[0]}` : `a|${f.mime}|${f.audioLang ?? ''}|${f.audioKind ?? ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(f);
  }
  const audios = r.adaptive.filter((f) => !f.hasVideo).map((f) => ({ lang: f.audioLang, kind: f.audioKind }));
  const chosen = chooseAudio(audios, pref);
  let setId = 0;
  const sets: string[] = [];
  for (const [key, fmts] of groups) {
    const isVideo = key.startsWith('v');
    const first = fmts[0];
    const lang = !isVideo && first.audioLang ? ` lang="${esc(first.audioLang)}"` : '';
    const label = !isVideo && first.audioLabel ? `<Label>${esc(first.audioLabel)}</Label>` : '';
    const role = !isVideo && first.audioLang ? `<Role schemeIdUri="urn:mpeg:dash:role:2011" value="${first.audioLang === chosen?.lang && first.audioKind === chosen?.kind ? 'main' : 'alternate'}"/>` : '';
    const reps = fmts
      .map((f) => {
        const attrs = isVideo
          ? `width="${f.width ?? 0}" height="${f.height ?? 0}"${f.fps ? ` frameRate="${f.fps}"` : ''}`
          : `audioSamplingRate="${f.audioSampleRate ?? 48000}"`;
        const chan = !isVideo
          ? `<AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="${f.audioChannels ?? 2}"/>`
          : '';
        return `<Representation id="${f.itag}${f.audioLang ? `-${esc(f.audioLang)}-${f.audioKind ?? ''}` : ''}" codecs="${esc(f.codecs)}" bandwidth="${f.bitrate}" ${attrs}>${chan}<BaseURL>${esc(proxVideoUrl(f.url))}</BaseURL><SegmentBase indexRange="${f.indexRange!.start}-${f.indexRange!.end}"><Initialization range="${f.initRange!.start}-${f.initRange!.end}"/></SegmentBase></Representation>`;
      })
      .join('');
    sets.push(`<AdaptationSet id="${setId++}" mimeType="${esc(first.mime)}" subsegmentAlignment="true"${lang}>${role}${label}${reps}</AdaptationSet>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" minBufferTime="PT1.5S" mediaPresentationDuration="PT${r.durationS}S"><Period>${sets.join('')}</Period></MPD>`;
}

/**
 * YouTube calls every HLS segment "seg.ts", whatever it is. Shaka trusts the
 * extension: MP4 segments (VP9) fail with error 3015, and with plain AAC audio
 * the video never starts. So these get their real extension, which the proxy
 * removes again, see realSegmentPath().
 */
const SEGMENT = /\/file\/seg\.ts(?=$|\?)/;
/** itags of the audio tracks, always plain AAC */
const AAC_ITAG = /\/itag\/23[34]\//;
export const realSegmentPath = (path: string) => path.replace(/(\/file\/seg\.ts)\.(mp4|aac)(?=$|\?)/, '$1');

/** Rewrites absolute URLs in an HLS playlist to our proxy. */
export function rewriteHls(body: string): string {
  const mp4 = body.includes('#EXT-X-MAP:'); // only MP4 has a separate header
  const extension = (url: string) => (mp4 ? '.mp4' : AAC_ITAG.test(url) ? '.aac' : '');
  return body
    .split('\n')
    .map((line) => {
      if (line.startsWith('https://')) return proxVideoUrlSafe(line.trim()).replace(SEGMENT, `$&${extension(line)}`);
      if (line.includes('URI="https://')) return line.replace(/URI="(https:\/\/[^"]+)"/g, (_, u) => `URI="${proxVideoUrlSafe(u)}"`);
      return line;
    })
    .join('\n');
}

function proxVideoUrlSafe(u: string): string {
  try {
    return proxVideoUrl(u);
  } catch {
    return u;
  }
}
