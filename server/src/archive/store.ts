// Server archive and client downloads. Both use the same files: one file per
// (video, quality), downloaded once with yt-dlp (+ ffmpeg for merging) and
// shared by every user who archived or requested it.
//
//   archive_items      permanent, counts towards the user's quota
//   archive_downloads  temporary ("Herunterladen"), removed after DOWNLOAD_KEEP_HOURS
//
// A file without any reference is deleted by the cleanup.

import { spawn } from 'node:child_process';
import { access, mkdir, readdir, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from '../db.js';
import { config } from '../config.js';
import { getStreams, ytdlpBaseArgs } from '../yt/streams.js';
import { isBotWall, rotateVpn, vpnEnabled, waitForRotation } from '../yt/vpn.js';
import { cleanupMeta, completeMeta, saveMeta } from './meta.js';
import { downloadSpherical, fileProjection, pickFormats } from './spherical.js';

export const QUALITIES = ['2160', '1440', '1080', '720', '480', '360', '240', '144', 'audio'] as const;
export type Quality = (typeof QUALITIES)[number];

export interface ArchiveFile {
  id: number;
  videoId: string;
  quality: Quality;
  status: 'queued' | 'downloading' | 'done' | 'error';
  progress: number;
  sizeBytes: number;
  height: number | null;
  mime: string | null;
  error: string | null;
  title: string | null;
  channelId: string | null;
  channelName: string | null;
  durationS: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export const FILE_COLS = sql`
  f.id::int, f.video_id AS "videoId", f.quality, f.status, f.progress, f.size_bytes::float8 AS "sizeBytes", f.height,
  f.mime, f.error, f.title, f.channel_id AS "channelId", f.channel_name AS "channelName", f.duration_s AS "durationS",
  f.created_at AS "createdAt", f.finished_at AS "finishedAt"`;

export class QuotaError extends Error {
  statusCode = 413;
}

const unavailable = (msg: string) => Object.assign(new Error(msg), { statusCode: 503 });

const MB = 1024 * 1024;
const dir = () => path.resolve(config.archive.dir);
export const filePath = (name: string) => path.join(dir(), path.basename(name));

// ---------- quota ----------

export async function defaultQuotaMb(): Promise<number> {
  const [r] = await sql<{ value: any }[]>`SELECT value FROM app_settings WHERE key = 'archiveQuotaMb'`;
  return typeof r?.value === 'number' ? r.value : config.archive.defaultQuotaMb;
}

export async function setDefaultQuotaMb(mb: number): Promise<void> {
  await sql`INSERT INTO app_settings (key, value) VALUES ('archiveQuotaMb', ${sql.json(mb)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
}

/** Bytes a user's archive occupies (queued files with their estimate) and the quota. */
export async function usage(userId: number, q: typeof sql = sql): Promise<{ used: number; quota: number; custom: boolean }> {
  const [r] = await q<{ used: number; quota_mb: number | null }[]>`
    SELECT coalesce((SELECT sum(f.size_bytes) FROM archive_items i JOIN archive_files f ON f.id = i.file_id
                      WHERE i.user_id = ${userId} AND f.status <> 'error'), 0)::float8 AS used,
           (SELECT archive_quota_mb FROM users WHERE id = ${userId}) AS quota_mb`;
  const mb = r.quota_mb ?? (await defaultQuotaMb());
  return { used: r.used, quota: mb * MB, custom: r.quota_mb != null };
}

// Typical bitrates (kbit/s incl. audio), for when YouTube doesn't tell us
const TYPICAL_KBPS: Record<Quality, number> = { '2160': 14000, '1440': 8000, '1080': 3000, '720': 1700, '480': 900, '360': 600, '240': 400, '144': 250, audio: 130 };

/** Never 0, otherwise videos of unknown size would slip past the quota. */
export function typicalSize(quality: Quality, durationS?: number | null): number {
  return Math.round(((durationS || 600) * TYPICAL_KBPS[quality] * 1000) / 8);
}

/** Rough size from the bitrates YouTube reports, else from typical bitrates. */
export async function estimateSize(videoId: string, quality: Quality, durationS?: number | null): Promise<number> {
  return (await reportedSize(videoId, quality)) || typicalSize(quality, durationS);
}

async function reportedSize(videoId: string, quality: Quality): Promise<number> {
  try {
    const s = await getStreams(videoId);
    const dur = s.durationS || 0;
    const audio = Math.max(0, ...s.adaptive.filter((f) => f.hasAudio && f.mime.includes('mp4')).map((f) => f.bitrate));
    if (quality === 'audio') return Math.round((audio * dur) / 8);
    const max = Number(quality);
    const videos = s.adaptive.filter((f) => f.hasVideo && (f.height ?? 0) <= max).sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bitrate - a.bitrate); // conservative: the largest variant
    const v = videos[0]?.bitrate ?? s.progressive.find((f) => (f.height ?? 0) <= max)?.bitrate ?? 0;
    return Math.round(((v + audio) * dur) / 8);
  } catch {
    return 0;
  }
}

// ---------- queueing ----------

type Sql = typeof sql;

/** Transaction that serializes one user's requests, so parallel ones can't slip past the limits together. */
async function perUser(userId: number, fn: (tx: Sql) => Promise<ArchiveFile>): Promise<ArchiveFile> {
  const f = await sql.begin(async (t) => {
    await t`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`;
    return fn(t as unknown as Sql);
  });
  kick();
  return f as ArchiveFile;
}

export interface VideoMeta {
  title?: string;
  channelId?: string;
  channelName?: string;
  durationS?: number;
}

/** Finds or creates the file row for (video, quality). Failed files are queued again. */
async function ensureFile(sql: Sql, videoId: string, quality: Quality, meta: VideoMeta, estimate: number): Promise<ArchiveFile> {
  const [known] = await sql<{ title: string | null; channel_id: string | null; channel_name: string | null; duration_s: number | null }[]>`
    SELECT title, channel_id, channel_name, duration_s FROM videos WHERE id = ${videoId}`;
  const m = {
    title: meta.title ?? known?.title ?? null,
    channelId: meta.channelId ?? known?.channel_id ?? null,
    channelName: meta.channelName ?? known?.channel_name ?? null,
    durationS: meta.durationS ?? known?.duration_s ?? null,
  };
  const [f] = await sql<ArchiveFile[]>`
    INSERT INTO archive_files AS f (video_id, quality, size_bytes, title, channel_id, channel_name, duration_s)
    VALUES (${videoId}, ${quality}, ${estimate}, ${m.title}, ${m.channelId}, ${m.channelName}, ${m.durationS})
    ON CONFLICT (video_id, quality) DO UPDATE SET
      status = CASE WHEN f.status = 'error' THEN 'queued' ELSE f.status END,
      error = CASE WHEN f.status = 'error' THEN NULL ELSE f.error END,
      progress = CASE WHEN f.status = 'error' THEN 0 ELSE f.progress END,
      attempts = CASE WHEN f.status = 'error' THEN 0 ELSE f.attempts END,
      retry_at = NULL,
      size_bytes = CASE WHEN f.status = 'done' THEN f.size_bytes ELSE greatest(EXCLUDED.size_bytes, f.size_bytes) END,
      title = coalesce(f.title, EXCLUDED.title),
      channel_id = coalesce(f.channel_id, EXCLUDED.channel_id),
      channel_name = coalesce(f.channel_name, EXCLUDED.channel_name),
      duration_s = coalesce(f.duration_s, EXCLUDED.duration_s)
    RETURNING ${FILE_COLS}`;
  return f;
}

/** Adds a video to the user's archive (quota checked against the size estimate). */
export async function addToArchive(userId: number, videoId: string, quality: Quality, meta: VideoMeta): Promise<ArchiveFile> {
  if (problem) throw unavailable(problem);
  const estimate = await sizeOf(videoId, quality, meta);
  return perUser(userId, async (tx) => {
    const [mine] = await tx<{ status: string }[]>`
      SELECT f.status FROM archive_items i JOIN archive_files f ON f.id = i.file_id
      WHERE i.user_id = ${userId} AND f.video_id = ${videoId} AND f.quality = ${quality}`;
    // failed entries don't count in usage(), so a retry is checked again
    if (!mine || mine.status === 'error') {
      const u = await usage(userId, tx);
      if (u.quota <= 0) throw new QuotaError('Für dein Konto ist kein Archiv-Speicher freigegeben');
      if (u.used + estimate.bytes > u.quota) {
        throw new QuotaError(`Kontingent reicht nicht: ${fmt(u.used)} von ${fmt(u.quota)} belegt, das Video braucht etwa ${fmt(estimate.bytes)}`);
      }
      if (!estimate.onDisk) await requireSpace(estimate.bytes);
    }
    const f = await ensureFile(tx, videoId, quality, meta, estimate.bytes);
    await tx`INSERT INTO archive_items (user_id, file_id) VALUES (${userId}, ${f.id}) ON CONFLICT DO NOTHING`;
    return f;
  });
}

/** Prepares a temporary download for the client. */
export async function requestDownload(userId: number, videoId: string, quality: Quality, meta: VideoMeta): Promise<ArchiveFile> {
  if (problem) throw unavailable(problem);
  const estimate = await sizeOf(videoId, quality, meta);
  return perUser(userId, async (tx) => {
    // other temporary files of this user (what is archived anyway needs no extra space)
    const [o] = await tx<{ pending: number; bytes: number }[]>`
      SELECT count(*) FILTER (WHERE f.status IN ('queued', 'downloading'))::int AS pending,
             coalesce(sum(f.size_bytes) FILTER (WHERE f.status <> 'error' AND NOT EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)), 0)::float8 AS bytes
      FROM archive_downloads d JOIN archive_files f ON f.id = d.file_id
      WHERE d.user_id = ${userId} AND d.expires_at > now() AND NOT (f.video_id = ${videoId} AND f.quality = ${quality})`;
    if (!estimate.onDisk) {
      if (o.pending >= 3) throw Object.assign(new Error('Es laufen schon 3 Downloads – bitte warten, bis einer fertig ist'), { statusCode: 429 });
      const limit = config.archive.downloadLimitMb * MB;
      if (o.bytes + estimate.bytes > limit) {
        throw new QuotaError(`Download-Limit erreicht: ${fmt(o.bytes)} von ${fmt(limit)} liegen schon bereit, das Video braucht etwa ${fmt(estimate.bytes)}. Fertige Downloads werden nach ${config.archive.downloadKeepHours} Stunden gelöscht.`);
      }
      await requireSpace(estimate.bytes);
    }
    const f = await ensureFile(tx, videoId, quality, meta, estimate.bytes);
    // queued downloads may wait a while; the keep time starts when the file is ready
    const hours = f.status === 'done' ? config.archive.downloadKeepHours : 24 + config.archive.downloadKeepHours;
    await tx`
      INSERT INTO archive_downloads (user_id, file_id, expires_at) VALUES (${userId}, ${f.id}, now() + make_interval(hours => ${hours}))
      ON CONFLICT (user_id, file_id) DO UPDATE SET expires_at = greatest(archive_downloads.expires_at, EXCLUDED.expires_at)`;
    return f;
  });
}

async function sizeOf(videoId: string, quality: Quality, meta: VideoMeta): Promise<{ bytes: number; onDisk: boolean }> {
  const [f] = await sql<{ size: number }[]>`
    SELECT size_bytes::float8 AS size FROM archive_files WHERE video_id = ${videoId} AND quality = ${quality} AND status = 'done'`;
  if (f) return { bytes: f.size, onDisk: true };
  let dur = meta.durationS;
  if (!dur) dur = (await sql<{ duration_s: number | null }[]>`SELECT duration_s FROM videos WHERE id = ${videoId}`)[0]?.duration_s ?? undefined;
  return { bytes: await estimateSize(videoId, quality, dur), onDisk: false };
}

// ---------- disk ----------

async function freeBytes(): Promise<number | null> {
  try {
    const s = await statfs(dir());
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

const minFree = () => config.archive.minFreeMb * MB;

/** Rejects a request that would eat into the reserve (counting what is already queued). */
async function requireSpace(bytes: number): Promise<void> {
  const free = await freeBytes();
  if (free == null) return;
  const [q] = await sql<{ bytes: number }[]>`SELECT coalesce(sum(size_bytes), 0)::float8 AS bytes FROM archive_files WHERE status IN ('queued', 'downloading')`;
  if (free - q.bytes - bytes < minFree()) throw new QuotaError('Auf dem Server ist nicht genug Speicherplatz frei');
}

// A file in the archive directory that proves the right disk is mounted.
// Without it, an unmounted disk would look like "all files are gone" and
// everything would be downloaded again – onto the system disk.
const MARKER = '.selftube-archive';
let problem: string | null = null;

async function checkDir(): Promise<void> {
  const before = problem;
  problem = await (async () => {
    const marker = path.join(dir(), MARKER);
    try {
      await mkdir(path.join(dir(), '.tmp'), { recursive: true });
    } catch (e: any) {
      return `Archiv-Verzeichnis ist nicht beschreibbar (${e?.code ?? e})`;
    }
    if (await exists(marker)) return null;
    const files = await sql<{ file_name: string }[]>`SELECT file_name FROM archive_files WHERE status = 'done' AND file_name IS NOT NULL`;
    let found = files.length === 0;
    for (const f of files) if (!found) found = await exists(filePath(f.file_name));
    if (!found) return `Archiv-Verzeichnis ist leer, obwohl ${files.length} Dateien darin liegen sollten – ist der Datenträger eingebunden? Falls das so stimmt, dort eine Datei „${MARKER}“ anlegen.`;
    try {
      await writeFile(marker, 'Selftube archive – do not delete\n');
      return null;
    } catch (e: any) {
      return `Archiv-Verzeichnis ist nicht beschreibbar (${e?.code ?? e})`;
    }
  })();
  if (problem !== before) log(`archive: ${problem ?? 'Verzeichnis ist wieder in Ordnung'}`);
}

export const exists = (p: string) => access(p).then(() => true, () => false);

/** Files that vanished from the disk are downloaded again. */
async function reconcile(): Promise<void> {
  if (problem) return;
  const files = await sql<{ id: number; file_name: string }[]>`SELECT id::int, file_name FROM archive_files WHERE status = 'done' AND file_name IS NOT NULL`;
  for (const f of files) {
    try {
      await stat(filePath(f.file_name));
    } catch (e: any) {
      if (e?.code !== 'ENOENT') continue;
      log(`archive: ${f.file_name} is missing, downloading again`);
      await sql`UPDATE archive_files SET status = 'queued', progress = 0, attempts = 0, retry_at = NULL WHERE id = ${f.id}`;
    }
  }
}

/** Removes the user's archive entry; the file goes once nobody needs it. */
export async function removeFromArchive(userId: number, fileId: number): Promise<void> {
  await sql`DELETE FROM archive_items WHERE user_id = ${userId} AND file_id = ${fileId}`;
  await cleanup();
}

/** May this user read the file (archived or requested as download)? */
export async function canRead(userId: number, fileId: number): Promise<ArchiveFile & { fileName: string | null } | null> {
  const [f] = await sql<(ArchiveFile & { fileName: string | null })[]>`
    SELECT ${FILE_COLS}, f.file_name AS "fileName" FROM archive_files f
    WHERE f.id = ${fileId} AND (
      EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id AND i.user_id = ${userId}) OR
      EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id AND d.user_id = ${userId} AND d.expires_at > now()))`;
  return f ?? null;
}

// ---------- worker ----------

/** Running jobs; `stop` holds the reason when we ended one ourselves. */
interface Slot {
  proc?: ReturnType<typeof spawn>;
  /** own downloads (360° videos) */
  abort?: AbortController;
  stop?: 'cancelled' | 'stalled' | 'space';
}
const running = new Map<number, Slot>();
let timer: NodeJS.Timeout | null = null;
let stopping = false;
let log: (m: string) => void = () => {};

const NO_SPACE = 'Wartet auf freien Speicherplatz';
const STALL_MS = 15 * 60_000;
/** Wait before the 2nd, 3rd … attempt, in minutes. */
const RETRY_MIN = [1, 5, 20, 60];

/** Errors that another attempt can't fix. */
export function isPermanent(msg: string): boolean {
  if (/try again later|requested format|not a bot/i.test(msg)) return false;
  return /private video|video unavailable|not available|no longer available|has been (removed|terminated)|removed by|members[- ]only|join this channel|confirm your age|age[- ]restricted|copyright|premieres in|live event will|requires payment|unsupported url|keine Datei erzeugt/i.test(msg);
}

export function retryMinutes(failed: number): number | null {
  return RETRY_MIN[failed - 1] ?? null;
}

function kick() {
  setImmediate(() => void pump().catch((e) => log(`archive: ${e?.message ?? e}`)));
}

function stopJob(id: number, reason: NonNullable<Slot['stop']>) {
  const slot = running.get(id);
  if (!slot || slot.stop) return;
  slot.stop = reason;
  slot.abort?.abort();
  const p = slot.proc;
  p?.kill('SIGTERM');
  if (p) setTimeout(() => p.exitCode === null && p.signalCode === null && p.kill('SIGKILL'), 10_000).unref();
}

let pumping = false;
let pumpAgain = false;

async function pump(): Promise<void> {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  pumping = true;
  try {
    do {
      pumpAgain = false;
      while (!stopping && !problem && running.size < config.archive.concurrency) {
        // client downloads first – someone is waiting for them
        const [job] = await sql<(ArchiveFile & { attempts: number })[]>`
          UPDATE archive_files SET status = 'downloading', progress = 0, error = NULL
          WHERE id = (
            SELECT f.id FROM archive_files f WHERE f.status = 'queued' AND (f.retry_at IS NULL OR f.retry_at <= now())
              AND (EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)
                OR EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id))
            ORDER BY EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id) DESC, f.created_at
            LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id::int, video_id AS "videoId", quality, size_bytes::float8 AS "sizeBytes", attempts`;
        if (!job) break;
        // merging video and audio needs the space twice for a moment
        const need = job.sizeBytes * (job.quality === 'audio' ? 1 : 2);
        const free = await freeBytes();
        if (free != null && free - need < minFree()) {
          await requeue(job.id, NO_SPACE, 10);
          continue;
        }
        running.set(job.id, {});
        void runJob(job);
      }
    } while (pumpAgain);
  } finally {
    pumping = false;
  }
}

async function requeue(id: number, note: string, minutes: number) {
  await sql`
    UPDATE archive_files SET status = 'queued', progress = 0, error = ${note}, retry_at = now() + make_interval(mins => ${minutes})
    WHERE id = ${id}`;
}

/** yt-dlp format selection for a quality. */
export function formatArgs(quality: Quality): string[] {
  if (quality === 'audio') return ['-f', 'ba[ext=m4a]/ba/b'];
  // best resolution up to the limit; H.264/AAC preferred for compatibility,
  // VP9/AV1 where H.264 doesn't exist (1440p/2160p) – all muxed into MP4
  return ['-f', 'bv*+ba/b', '-S', `res:${quality},vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4'];
}

const MIME: Record<string, string> = { mp4: 'video/mp4', m4a: 'audio/mp4', webm: 'video/webm', mkv: 'video/x-matroska', opus: 'audio/ogg', mp3: 'audio/mpeg' };

async function runJob(job: { id: number; videoId: string; quality: Quality; attempts: number }): Promise<void> {
  const slot = running.get(job.id)!;
  const tmp = path.join(dir(), '.tmp', String(job.id));
  try {
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    // the VPN restarts during a rotation – stream URLs are bound to the IP
    await waitForRotation();
    if (slot.stop || stopping) throw new Error('abgebrochen');
    const args = [
      ...ytdlpBaseArgs(),
      '--newline',
      '--no-mtime',
      '--no-part',
      '--embed-metadata',
      '--socket-timeout',
      '30',
      '--match-filters',
      '!is_live', // would never end
      // a bare command name is looked up in PATH by yt-dlp itself
      ...(config.archive.ffmpegPath.includes('/') ? ['--ffmpeg-location', config.archive.ffmpegPath] : []),
      '--progress-template',
      'download:PROG %(progress._percent_str)s %(info.format_id)s',
      ...formatArgs(job.quality),
      '-P',
      tmp,
      '-o',
      `${job.videoId}.%(ext)s`,
      '--',
      `https://www.youtube.com/watch?v=${job.videoId}`,
    ];
    // 360°: yt-dlp would mostly get YouTube's flat front view, so the player's sources are used
    let sphere = job.quality === 'audio' ? null : await getStreams(job.videoId).then((s) => (s.spherical && !s.isLive ? s : null)).catch(() => null);
    if (sphere) {
      // yt-dlp often has the panorama only in 4K: ask the other clients again before downloading a much bigger file
      const fits = (s: typeof sphere) => (pickFormats(s!, Number(job.quality))?.video.height ?? Infinity) <= Number(job.quality);
      if (!fits(sphere)) sphere = await getStreams(job.videoId, true).then((s) => (s.spherical && fits(s) ? s : sphere)).catch(() => sphere);
      const pick = pickFormats(sphere!, Number(job.quality));
      log(`archive: ${job.videoId} (${job.quality}) 360°, ${pick?.video.height ?? '?'}p ${pick?.video.codecs ?? ''} from ${sphere!.source}`);
    }
    const parts = job.quality === 'audio' ? 1 : 2;
    let part = -1;
    let lastFormat = '';
    let lastWrite = 0;
    let stderr = '';
    if (sphere) {
      const ac = new AbortController();
      slot.abort = ac;
      let lastProgress = Date.now();
      const watch = setInterval(async () => {
        if (Date.now() - lastProgress > STALL_MS) return stopJob(job.id, 'stalled');
        const free = await freeBytes();
        if (free != null && free < minFree() / 2) stopJob(job.id, 'space');
      }, 10_000);
      try {
        await downloadSpherical(sphere, {
          id: job.videoId,
          maxHeight: Number(job.quality),
          dir: tmp,
          signal: ac.signal,
          onProgress: (p) => {
            lastProgress = Date.now();
            if (Date.now() - lastWrite > 1500) {
              lastWrite = Date.now();
              void sql`UPDATE archive_files SET progress = ${Math.min(0.99, p)} WHERE id = ${job.id}`.catch(() => {});
            }
          },
        });
      } catch (e) {
        throw slot.stop ? new Error('abgebrochen') : e;
      } finally {
        clearInterval(watch);
      }
    } else await new Promise<void>((resolve, reject) => {
      const p = spawn(config.ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      slot.proc = p;
      let lastOutput = Date.now();
      const watch = setInterval(async () => {
        if (Date.now() - lastOutput > STALL_MS) return stopJob(job.id, 'stalled');
        const free = await freeBytes();
        if (free != null && free < minFree() / 2) stopJob(job.id, 'space');
      }, 10_000);
      let buf = '';
      p.stdout.on('data', (d) => {
        lastOutput = Date.now();
        buf += d;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          const m = line.match(/PROG\s+([\d.]+)%\s+(\S+)/);
          if (!m) continue;
          if (m[2] !== lastFormat) {
            lastFormat = m[2];
            part = Math.min(parts - 1, part + 1);
          }
          const progress = Math.min(0.99, (Math.max(0, part) + Number(m[1]) / 100) / parts);
          if (Date.now() - lastWrite > 1500) {
            lastWrite = Date.now();
            void sql`UPDATE archive_files SET progress = ${progress} WHERE id = ${job.id}`.catch(() => {});
          }
        }
      });
      p.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
      p.on('error', (e) => {
        clearInterval(watch);
        reject(e);
      });
      p.on('close', (code, signal) => {
        clearInterval(watch);
        if (code === 0) resolve();
        else reject(new Error(signal ? 'abgebrochen' : stderr.trim().split('\n').filter((l) => l.includes('ERROR')).pop() ?? stderr.trim().split('\n').pop() ?? `yt-dlp exit ${code}`));
      });
    });
    const out = (await readdir(tmp)).filter((n) => n.startsWith(job.videoId) && !n.endsWith('.part') && !n.includes('.f'));
    const pick = out.length ? out : await readdir(tmp);
    if (!pick.length) throw new Error('yt-dlp hat keine Datei erzeugt (laufender Livestream?)');
    const name = pick.sort().pop()!;
    const ext = name.split('.').pop()!.toLowerCase();
    const final = `${job.videoId}.${job.quality}.${ext}`;
    await rename(path.join(tmp, name), filePath(final));
    const size = (await stat(filePath(final))).size;
    const height = job.quality === 'audio' ? null : await probeHeight(filePath(final));
    const projection = job.quality !== 'audio' && ext === 'mp4' ? await fileProjection(filePath(final)) : null;
    await sql`
      UPDATE archive_files SET status = 'done', progress = 1, file_name = ${final}, size_bytes = ${size},
        mime = ${MIME[ext] ?? 'application/octet-stream'}, height = ${height}, projection = ${projection}, error = NULL, attempts = 0, retry_at = NULL, finished_at = now()
      WHERE id = ${job.id}`;
    await sql`UPDATE archive_downloads SET expires_at = now() + make_interval(hours => ${config.archive.downloadKeepHours}) WHERE file_id = ${job.id}`;
    log(`archive: ${job.videoId} (${job.quality}) done, ${(size / MB).toFixed(1)} MB`);
    const [{ keep }] = await sql<{ keep: boolean }[]>`SELECT EXISTS (SELECT 1 FROM archive_items WHERE file_id = ${job.id}) AS keep`;
    if (keep) await saveMeta(job.videoId).catch((e) => log(`archive: offline copy of ${job.videoId} incomplete: ${e?.message ?? e}`));
  } catch (e: any) {
    // on shutdown the row stays "downloading" and is queued again at the next start
    if (!stopping) await failed(job, slot, e).catch((err) => log(`archive: ${err?.message ?? err}`));
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    running.delete(job.id);
    kick();
  }
}

/** Decides what happens to a job that didn't finish: wait, try again later, or give up. */
async function failed(job: { id: number; videoId: string; quality: Quality; attempts: number }, slot: Slot, e: any): Promise<void> {
  const [cur] = await sql<{ status: string }[]>`SELECT status FROM archive_files WHERE id = ${job.id}`;
  if (cur?.status !== 'downloading') return; // the file is there, something after it failed
  if (slot.stop === 'cancelled') {
    await sql`UPDATE archive_files SET status = 'error', error = 'Abgebrochen', progress = 0 WHERE id = ${job.id}`;
    return cleanup();
  }
  if (slot.stop === 'space' || e?.code === 'ENOSPC' || /no space left/i.test(String(e?.message))) {
    log(`archive: ${job.videoId} (${job.quality}) paused, disk is full`);
    return requeue(job.id, NO_SPACE, 30);
  }
  const msg = slot.stop === 'stalled' ? 'Download hing fest' : String(e?.message ?? e).replace(/^ERROR:\s*/, '').slice(0, 500);
  const attempts = job.attempts + 1;
  await sql`UPDATE archive_files SET attempts = ${attempts} WHERE id = ${job.id}`;
  const wait = isPermanent(msg) ? null : retryMinutes(attempts);
  if (wait == null) {
    await sql`UPDATE archive_files SET status = 'error', error = ${msg}, progress = 0 WHERE id = ${job.id}`;
    log(`archive: ${job.videoId} (${job.quality}) failed: ${msg}`);
    return;
  }
  log(`archive: ${job.videoId} (${job.quality}) attempt ${attempts} failed, next in ${wait} min: ${msg}`);
  await requeue(job.id, `Versuch ${attempts + 1} in ${wait} Min. – ${msg}`, wait);
  if (isBotWall(msg) && vpnEnabled() && config.vpn.autoRotate) void rotateVpn('Bot-Prüfung bei einem Download');
}

/** Height of the video stream (ffprobe-free: read from ffmpeg's banner). */
function probeHeight(file: string): Promise<number | null> {
  return new Promise((resolve) => {
    const p = spawn(config.archive.ffmpegPath, ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const m = err.match(/Video:.*?\b(\d{2,5})x(\d{2,5})\b/);
      resolve(m ? Number(m[2]) : null);
    });
  });
}

// ---------- cleanup ----------

/** Drops expired downloads and files nobody references any more. */
export async function cleanup(): Promise<void> {
  await sql`DELETE FROM archive_downloads WHERE expires_at < now()`;
  const orphans = await sql<{ id: number; file_name: string | null }[]>`
    DELETE FROM archive_files f
    WHERE NOT EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)
      AND NOT EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id)
      AND f.status <> 'downloading'
    RETURNING id::int, file_name`;
  for (const o of orphans) if (o.file_name) await unlink(filePath(o.file_name)).catch(() => {});
  await cleanupMeta();
  // a running download whose last reference was removed: stop it, the next cleanup deletes the row
  const stale = await sql<{ id: number }[]>`
    SELECT id::int FROM archive_files f WHERE f.status = 'downloading'
      AND NOT EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)
      AND NOT EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id)`;
  for (const s of stale) stopJob(s.id, 'cancelled');
}

export async function diskInfo(): Promise<{ archiveBytes: number; files: number; free: number | null; total: number | null; reserve: number; problem: string | null }> {
  const [r] = await sql<{ bytes: number; files: number }[]>`
    SELECT coalesce(sum(size_bytes) FILTER (WHERE status = 'done'), 0)::float8 AS bytes, count(*) FILTER (WHERE status = 'done')::int AS files FROM archive_files`;
  try {
    const s = await statfs(dir());
    return { archiveBytes: r.bytes, files: r.files, free: s.bavail * s.bsize, total: s.blocks * s.bsize, reserve: minFree(), problem };
  } catch {
    return { archiveBytes: r.bytes, files: r.files, free: null, total: null, reserve: minFree(), problem };
  }
}

async function maintain(): Promise<void> {
  await checkDir();
  await cleanup();
  await reconcile();
  kick();
  await completeMeta();
}

export async function startArchive(logger: (m: string) => void): Promise<void> {
  log = logger;
  // downloads interrupted by a restart start over
  await sql`UPDATE archive_files SET status = 'queued', progress = 0 WHERE status = 'downloading'`;
  await checkDir();
  if (!problem) await rm(path.join(dir(), '.tmp'), { recursive: true, force: true }).catch(() => {});
  const run = () => void maintain().catch((e) => log(`archive: ${e?.message ?? e}`));
  run();
  let minutes = 0;
  timer = setInterval(() => {
    if (++minutes % 10 === 0) run();
    else kick(); // retries become due
  }, 60_000);
  timer.unref();
}

export function stopArchive(): void {
  stopping = true;
  if (timer) clearInterval(timer);
  for (const s of running.values()) s.proc?.kill('SIGTERM');
}

function fmt(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / 1024 / MB).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB`;
  return `${Math.round(bytes / MB)} MB`;
}
