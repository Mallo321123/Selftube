import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { sql } from '../db.js';
import { requireAdmin, requireUser } from '../auth.js';
import { securityEvent } from '../security/log.js';
import {
  addToArchive,
  canRead,
  defaultQuotaMb,
  diskInfo,
  FILE_COLS,
  filePath,
  QUALITIES,
  type ArchiveFile,
  removeFromArchive,
  requestDownload,
  setDefaultQuotaMb,
  usage,
} from '../archive/store.js';

const VIDEO_ID = z.string().regex(/^[\w-]{11}$/);
const request = z.object({
  videoId: VIDEO_ID,
  quality: z.enum(QUALITIES),
  title: z.string().max(500).optional(),
  channelId: z.string().max(64).optional(),
  channelName: z.string().max(200).optional(),
  durationS: z.number().int().min(0).max(1_000_000).optional(),
});

/** "Ä Video: Teil 1/2" → "Ä Video - Teil 1-2" (safe for every file system). */
export function downloadName(title: string | null, videoId: string, quality: string, ext: string): string {
  const base = (title ?? videoId).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 150) || videoId;
  return `${base}${quality === 'audio' ? '' : ` (${quality}p)`}.${ext}`;
}

export async function archiveRoutes(app: FastifyInstance) {
  // ---------- the user's archive ----------
  app.get('/api/archive', async (req) => {
    const user = requireUser(req);
    const items = await sql<(ArchiveFile & { addedAt: string })[]>`
      SELECT ${FILE_COLS}, i.created_at AS "addedAt" FROM archive_items i JOIN archive_files f ON f.id = i.file_id
      WHERE i.user_id = ${user.id} ORDER BY i.created_at DESC`;
    return { items, usage: await usage(user.id) };
  });

  app.post('/api/archive', async (req) => {
    const user = requireUser(req);
    const b = request.parse(req.body);
    return addToArchive(user.id, b.videoId, b.quality, b);
  });

  app.delete('/api/archive/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    await removeFromArchive(user.id, id);
    return { ok: true };
  });

  /** Archive entries and running downloads of this user for one video (Watch page). */
  app.get('/api/archive/video/:id', async (req) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const files = await sql<(ArchiveFile & { archived: boolean })[]>`
      SELECT ${FILE_COLS}, EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id AND i.user_id = ${user.id}) AS archived
      FROM archive_files f WHERE f.video_id = ${id} AND (
        EXISTS (SELECT 1 FROM archive_items i WHERE i.file_id = f.id AND i.user_id = ${user.id}) OR
        EXISTS (SELECT 1 FROM archive_downloads d WHERE d.file_id = f.id AND d.user_id = ${user.id} AND d.expires_at > now()))
      ORDER BY f.quality`;
    return { files, usage: await usage(user.id) };
  });

  /** Captions from the offline copy. */
  app.get('/api/archive/captions/:id', async (req, reply) => {
    const user = requireUser(req);
    const id = VIDEO_ID.parse((req.params as any).id);
    const q = z.object({ lang: z.string().max(40), auto: z.enum(['0', '1']) }).parse(req.query);
    const [c] = await sql<{ vtt: string }[]>`
      SELECT c.vtt FROM archive_captions c WHERE c.video_id = ${id} AND c.lang = ${q.lang} AND c.auto = ${q.auto === '1'}
        AND EXISTS (SELECT 1 FROM archive_items i JOIN archive_files f ON f.id = i.file_id WHERE i.user_id = ${user.id} AND f.video_id = c.video_id)`;
    if (!c) return reply.code(404).send({ error: 'Untertitel nicht verfügbar' });
    return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=3600').send(c.vtt);
  });

  // ---------- client downloads ----------
  app.post('/api/downloads', async (req) => {
    const user = requireUser(req);
    const b = request.parse(req.body);
    return requestDownload(user.id, b.videoId, b.quality, b);
  });

  app.get('/api/downloads/:id', async (req, reply) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const f = await canRead(user.id, id);
    if (!f) return reply.code(404).send({ error: 'Nicht gefunden' });
    const { fileName: _, ...rest } = f;
    return rest;
  });

  /** The file itself – Range aware for playback; ?dl=1 for "save as". */
  app.get('/api/archive/files/:id', async (req, reply) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const f = await canRead(user.id, id);
    if (!f || f.status !== 'done' || !f.fileName) return reply.code(404).send({ error: 'Datei nicht verfügbar' });
    const p = filePath(f.fileName);
    let size: number;
    try {
      size = (await stat(p)).size;
    } catch {
      return reply.code(404).send({ error: 'Datei fehlt auf dem Server' });
    }
    const headers: Record<string, string> = {
      'content-type': f.mime ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=86400',
    };
    if ((req.query as any)?.dl === '1') {
      const name = downloadName(f.title, f.videoId, f.quality, f.fileName.split('.').pop()!);
      const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
      headers['content-disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    }
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(size - 1, Number(range[2]));
      } else start = Math.max(0, size - Number(range[2]));
      if (start > end || start >= size) {
        return reply.code(416).header('content-range', `bytes */${size}`).send();
      }
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['content-length'] = String(end - start + 1);
    reply.hijack();
    reply.raw.writeHead(status, headers);
    if (req.method === 'HEAD') return void reply.raw.end();
    const s = createReadStream(p, { start, end });
    await pipeline(s, reply.raw).catch(() => s.destroy());
  });

  // ---------- admin ----------
  app.get('/api/admin/archive', async (req) => {
    requireAdmin(req);
    const users = await sql<{ id: number; username: string; quotaMb: number | null; used: number; items: number }[]>`
      SELECT u.id::int, u.username, u.archive_quota_mb AS "quotaMb",
        coalesce(sum(f.size_bytes) FILTER (WHERE f.status <> 'error'), 0)::float8 AS used, count(f.id)::int AS items
      FROM users u LEFT JOIN archive_items i ON i.user_id = u.id LEFT JOIN archive_files f ON f.id = i.file_id
      GROUP BY u.id ORDER BY u.id`;
    const [q] = await sql<{ queued: number; running: number; failed: number }[]>`
      SELECT count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status = 'downloading')::int AS running,
             count(*) FILTER (WHERE status = 'error')::int AS failed FROM archive_files`;
    return { defaultQuotaMb: await defaultQuotaMb(), users, disk: await diskInfo(), queue: q };
  });

  app.put('/api/admin/archive/default-quota', async (req) => {
    const admin = requireAdmin(req);
    const { quotaMb } = z.object({ quotaMb: z.number().int().min(0).max(100 * 1024 * 1024) }).parse(req.body);
    await setDefaultQuotaMb(quotaMb);
    securityEvent(req, 'admin.archive_quota', { by: admin.username, default: quotaMb });
    return { ok: true };
  });

  app.put('/api/admin/users/:id/archive-quota', async (req) => {
    const admin = requireAdmin(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const { quotaMb } = z.object({ quotaMb: z.number().int().min(0).max(100 * 1024 * 1024).nullable() }).parse(req.body);
    await sql`UPDATE users SET archive_quota_mb = ${quotaMb} WHERE id = ${id}`;
    securityEvent(req, 'admin.archive_quota', { by: admin.username, userId: id, quotaMb });
    return { ok: true };
  });
}
