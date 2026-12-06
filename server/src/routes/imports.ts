import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { sql } from '../db.js';
import { requireUser } from '../auth.js';
import { runImport, type UploadedFile } from '../import/run.js';

export async function importRoutes(app: FastifyInstance) {
  app.post('/api/import', async (req, reply) => {
    const user = requireUser(req);
    const [running] = await sql`SELECT id FROM imports WHERE user_id = ${user.id} AND status = 'running' AND created_at > now() - interval '1 hour'`;
    if (running) return reply.code(409).send({ error: 'Es läuft bereits ein Import' });

    const dir = await mkdtemp(path.join(tmpdir(), 'selftube-import-'));
    const files: UploadedFile[] = [];
    let n = 0;
    for await (const part of req.files()) {
      const safe = `${n++}-${path.basename(part.filename).replace(/[^\w.\-]/g, '_')}`;
      const dest = path.join(dir, safe);
      await pipeline(part.file, createWriteStream(dest));
      if (part.file.truncated) return reply.code(413).send({ error: 'Datei zu groß' });
      files.push({ path: dest, filename: part.filename });
    }
    if (files.length === 0) return reply.code(400).send({ error: 'Keine Dateien hochgeladen' });

    const [imp] = await sql<{ id: string }[]>`INSERT INTO imports (user_id) VALUES (${user.id}) RETURNING id`;
    void runImport(Number(imp.id), user.id, files);
    return { id: Number(imp.id) };
  });

  app.get('/api/import', async (req) => {
    const user = requireUser(req);
    return sql`SELECT id::int, status, summary, error, created_at AS "createdAt", finished_at AS "finishedAt"
               FROM imports WHERE user_id = ${user.id} ORDER BY id DESC LIMIT 20`;
  });

  app.get('/api/import/:id', async (req, reply) => {
    const user = requireUser(req);
    const [row] = await sql`SELECT id::int, status, summary, error, created_at AS "createdAt", finished_at AS "finishedAt"
                            FROM imports WHERE user_id = ${user.id} AND id = ${Number((req.params as any).id) || 0}`;
    if (!row) return reply.code(404).send({ error: 'Nicht gefunden' });
    return row;
  });
}
