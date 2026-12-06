// Server archive and client downloads. Both use the same files: one file per
// (video, quality), downloaded once with yt-dlp (+ ffmpeg for merging) and
// shared by every user who archived or requested it.
//
//   archive_items      permanent, counts towards the user's quota
//   archive_downloads  temporary ("Herunterladen"), removed after DOWNLOAD_KEEP_HOURS
//
// A file without any reference is deleted by the cleanup.

import { spawn } from 'node:child_process';
import { mkdir, readdir, rename, rm, stat, statfs, unlink } from 'node:fs/promises';
import path from 'node:path';
import { sql } from '../db.js';
import { config } from '../config.js';
import { getStreams, ytdlpBaseArgs } from '../yt/streams.js';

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
export async function usage(userId: number): Promise<{ used: number; quota: number; custom: boolean }> {
  const [r] = await sql<{ used: number; quota_mb: number | null }[]>`
    SELECT coalesce((SELECT sum(f.size_bytes) FROM archive_items i JOIN archive_files f ON f.id = i.file_id
                      WHERE i.user_id = ${userId} AND f.status <> 'error'), 0)::float8 AS used,
           (SELECT archive_quota_mb FROM users WHERE id = ${userId}) AS quota_mb`;
  const mb = r.quota_mb ?? (await defaultQuotaMb());
  return { used: r.used, quota: mb * MB, custom: r.quota_mb != null };
}

/** Rough size from the bitrates YouTube reports (0 if unknown). */
export async function estimateSize(videoId: string, quality: Quality): Promise<number> {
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

export interface VideoMeta {
  title?: string;
  channelId?: string;
  channelName?: string;
  durationS?: number;
}

/** Finds or creates the file row for (video, quality). Failed files are queued again. */
async function ensureFile(videoId: string, quality: Quality, meta: VideoMeta, estimate: number): Promise<ArchiveFile> {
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
      size_bytes = CASE WHEN f.status = 'done' THEN f.size_bytes ELSE greatest(EXCLUDED.size_bytes, f.size_bytes) END,
      title = coalesce(f.title, EXCLUDED.title),
      channel_id = coalesce(f.channel_id, EXCLUDED.channel_id),
      channel_name = coalesce(f.channel_name, EXCLUDED.channel_name),
      duration_s = coalesce(f.duration_s, EXCLUDED.duration_s)
    RETURNING ${FILE_COLS}`;
  kick();
  return f;
}

/** Adds a video to the user's archive (quota checked against the size estimate). */
export async function addToArchive(userId: number, videoId: string, quality: Quality, meta: VideoMeta): Promise<ArchiveFile> {
  const [existing] = await sql<{ size: number; status: string; mine: boolean }[]>`
    SELECT f.size_bytes::float8 AS size, f.status,
      EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id AND i.user_id = ${userId}) AS mine
    FROM archive_files f WHERE f.video_id = ${videoId} AND f.quality = ${quality}`;
  let estimate = 0;
  if (!existing?.mine) {
    estimate = existing?.status === 'done' ? existing.size : await estimateSize(videoId, quality);
    const u = await usage(userId);
    if (u.quota <= 0) throw new QuotaError('Für dein Konto ist kein Archiv-Speicher freigegeben');
    if (u.used + estimate > u.quota) {
      throw new QuotaError(`Kontingent reicht nicht: ${fmt(u.used)} von ${fmt(u.quota)} belegt, das Video braucht etwa ${fmt(estimate)}`);
    }
  }
  const f = await ensureFile(videoId, quality, meta, estimate);
  await sql`INSERT INTO archive_items (user_id, file_id) VALUES (${userId}, ${f.id}) ON CONFLICT DO NOTHING`;
  return f;
}

/** Prepares a temporary download for the client. */
export async function requestDownload(userId: number, videoId: string, quality: Quality, meta: VideoMeta): Promise<ArchiveFile> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM archive_downloads d JOIN archive_files f ON f.id = d.file_id
    WHERE d.user_id = ${userId} AND f.status IN ('queued', 'downloading')`;
  if (n >= 3) throw Object.assign(new Error('Es laufen schon 3 Downloads – bitte warten, bis einer fertig ist'), { statusCode: 429 });
  const f = await ensureFile(videoId, quality, meta, 0);
  // queued downloads may wait a while; the keep time starts when the file is ready
  const hours = f.status === 'done' ? config.archive.downloadKeepHours : 24 + config.archive.downloadKeepHours;
  await sql`
    INSERT INTO archive_downloads (user_id, file_id, expires_at) VALUES (${userId}, ${f.id}, now() + make_interval(hours => ${hours}))
    ON CONFLICT (user_id, file_id) DO UPDATE SET expires_at = greatest(archive_downloads.expires_at, EXCLUDED.expires_at)`;
  return f;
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

const running = new Map<number, ReturnType<typeof spawn>>();
let timer: NodeJS.Timeout | null = null;
let log: (m: string) => void = () => {};

function kick() {
  setImmediate(() => void pump().catch((e) => log(`archive: ${e?.message ?? e}`)));
}

async function pump(): Promise<void> {
  while (running.size < config.archive.concurrency) {
    // client downloads first – someone is waiting for them
    const [job] = await sql<ArchiveFile[]>`
      UPDATE archive_files SET status = 'downloading', progress = 0
      WHERE id = (
        SELECT f.id FROM archive_files f WHERE f.status = 'queued'
          AND (EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)
            OR EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id))
        ORDER BY EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id) DESC, f.created_at
        LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id::int, video_id AS "videoId", quality`;
    if (!job) return;
    void runJob(job);
  }
}

/** yt-dlp format selection for a quality. */
export function formatArgs(quality: Quality): string[] {
  if (quality === 'audio') return ['-f', 'ba[ext=m4a]/ba/b'];
  // best resolution up to the limit; H.264/AAC preferred for compatibility,
  // VP9/AV1 where H.264 doesn't exist (1440p/2160p) – all muxed into MP4
  return ['-f', 'bv*+ba/b', '-S', `res:${quality},vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4'];
}

const MIME: Record<string, string> = { mp4: 'video/mp4', m4a: 'audio/mp4', webm: 'video/webm', mkv: 'video/x-matroska', opus: 'audio/ogg', mp3: 'audio/mpeg' };

async function runJob(job: { id: number; videoId: string; quality: Quality }): Promise<void> {
  const tmp = path.join(dir(), '.tmp', String(job.id));
  try {
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const args = [
      ...ytdlpBaseArgs(),
      '--newline',
      '--no-mtime',
      '--no-part',
      '--embed-metadata',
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
    const parts = job.quality === 'audio' ? 1 : 2;
    let part = -1;
    let lastFormat = '';
    let lastWrite = 0;
    let stderr = '';
    await new Promise<void>((resolve, reject) => {
      const p = spawn(config.ytdlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      running.set(job.id, p);
      let buf = '';
      p.stdout.on('data', (d) => {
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
      p.on('error', reject);
      p.on('close', (code, signal) => {
        running.delete(job.id);
        if (code === 0) resolve();
        else reject(new Error(signal ? 'abgebrochen' : stderr.trim().split('\n').filter((l) => l.includes('ERROR')).pop() ?? stderr.trim().split('\n').pop() ?? `yt-dlp exit ${code}`));
      });
    });
    const out = (await readdir(tmp)).filter((n) => n.startsWith(job.videoId) && !n.endsWith('.part') && !n.includes('.f'));
    const pick = out.length ? out : await readdir(tmp);
    if (!pick.length) throw new Error('yt-dlp hat keine Datei erzeugt');
    const name = pick.sort().pop()!;
    const ext = name.split('.').pop()!.toLowerCase();
    const final = `${job.videoId}.${job.quality}.${ext}`;
    await rename(path.join(tmp, name), filePath(final));
    const size = (await stat(filePath(final))).size;
    const height = job.quality === 'audio' ? null : await probeHeight(filePath(final));
    await sql`
      UPDATE archive_files SET status = 'done', progress = 1, file_name = ${final}, size_bytes = ${size},
        mime = ${MIME[ext] ?? 'application/octet-stream'}, height = ${height}, error = NULL, finished_at = now()
      WHERE id = ${job.id}`;
    await sql`UPDATE archive_downloads SET expires_at = now() + make_interval(hours => ${config.archive.downloadKeepHours}) WHERE file_id = ${job.id}`;
    log(`archive: ${job.videoId} (${job.quality}) done, ${(size / MB).toFixed(1)} MB`);
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/^ERROR:\s*/, '').slice(0, 500);
    await sql`UPDATE archive_files SET status = 'error', error = ${msg}, progress = 0 WHERE id = ${job.id}`.catch(() => {});
    log(`archive: ${job.videoId} (${job.quality}) failed: ${msg}`);
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    kick();
  }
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
  // a running download whose last reference was removed: stop it, the next cleanup deletes the row
  const stale = await sql<{ id: number }[]>`
    SELECT id::int FROM archive_files f WHERE f.status = 'downloading'
      AND NOT EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id)
      AND NOT EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id)`;
  for (const s of stale) running.get(s.id)?.kill('SIGTERM');
}

export async function diskInfo(): Promise<{ archiveBytes: number; files: number; free: number | null; total: number | null }> {
  const [r] = await sql<{ bytes: number; files: number }[]>`
    SELECT coalesce(sum(size_bytes) FILTER (WHERE status = 'done'), 0)::float8 AS bytes, count(*) FILTER (WHERE status = 'done')::int AS files FROM archive_files`;
  try {
    const s = await statfs(dir());
    return { archiveBytes: r.bytes, files: r.files, free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return { archiveBytes: r.bytes, files: r.files, free: null, total: null };
  }
}

export async function startArchive(logger: (m: string) => void): Promise<void> {
  log = logger;
  await mkdir(path.join(dir(), '.tmp'), { recursive: true });
  // downloads interrupted by a restart start over
  await sql`UPDATE archive_files SET status = 'queued', progress = 0 WHERE status = 'downloading'`;
  timer = setInterval(() => {
    void cleanup().catch(() => {});
    kick();
  }, 10 * 60_000);
  timer.unref();
  await cleanup().catch(() => {});
  kick();
}

export function stopArchive(): void {
  if (timer) clearInterval(timer);
  for (const p of running.values()) p.kill('SIGTERM');
}

function fmt(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / 1024 / MB).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB`;
  return `${Math.round(bytes / MB)} MB`;
}
