import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actAs, normalizeUser, requireUser } from '../auth.js';
import { sql } from '../db.js';
import { handleRpc } from '../mcp/rpc.js';
import type { Call } from '../mcp/tools.js';
import { securityEvent } from '../security/log.js';
import { sha256, token } from '../util/crypto.js';

const PREFIX = 'stmcp_';

export async function mcpRoutes(app: FastifyInstance) {
  app.post('/mcp', async (req, reply) => {
    const t = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const [row] = t?.startsWith(PREFIX)
      ? await sql<{ token_id: string; can_write: boolean; stale: boolean; id: string; username: string; is_admin: boolean; settings: any }[]>`
          SELECT t.id AS token_id, t.can_write, (t.last_used_at IS NULL OR t.last_used_at < now() - interval '1 minute') AS stale, u.id, u.username, u.is_admin, u.settings
          FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ${sha256(t)}`
      : [];
    if (!row) {
      if (t) securityEvent(req, 'mcp.token_failed', {});
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'Gültiges Zugriffstoken fehlt' });
    }
    if (row.stale) void sql`UPDATE api_tokens SET last_used_at = now() WHERE id = ${row.token_id}`.catch(() => {});
    const user = normalizeUser(row);

    // The tools use the same routes as the web app, so every check there applies here too.
    const call: Call = async (method, path, body) => {
      const res = await actAs(user, () => app.inject({ method, url: path, headers: { 'x-selftube': '1' }, ...(body ? { payload: body as object } : {}) }));
      const json = String(res.headers['content-type'] ?? '').includes('json');
      if (res.statusCode >= 300) throw new Error((json && res.json().error) || `Error ${res.statusCode}`);
      return json ? res.json() : res.body;
    };
    const answer = await handleRpc(req.body, { canWrite: row.can_write, call });
    return answer ? reply.header('cache-control', 'no-store').send(answer) : reply.code(202).send();
  });
  // no server-sent events and no sessions
  for (const method of ['GET', 'DELETE'] as const) app.route({ method, url: '/mcp', handler: (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'Nur POST' }) });

  app.get('/api/tokens', async (req) => {
    const user = requireUser(req);
    return sql`SELECT id::int, name, can_write AS "canWrite", created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM api_tokens WHERE user_id = ${user.id} ORDER BY id`;
  });

  /** The token itself is only shown in this answer, we keep its hash. */
  app.post('/api/tokens', async (req, reply) => {
    const user = requireUser(req);
    const b = z.object({ name: z.string().trim().min(1).max(60), canWrite: z.boolean().default(false) }).parse(req.body);
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM api_tokens WHERE user_id = ${user.id}`;
    if (n >= 20) return reply.code(400).send({ error: 'Höchstens 20 Zugriffe – bitte erst einen löschen' });
    const t = PREFIX + token();
    await sql`INSERT INTO api_tokens (user_id, name, token_hash, can_write) VALUES (${user.id}, ${b.name}, ${sha256(t)}, ${b.canWrite})`;
    securityEvent(req, 'mcp.token_created', { username: user.username });
    return { token: t };
  });

  app.delete('/api/tokens/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    await sql`DELETE FROM api_tokens WHERE id = ${id} AND user_id = ${user.id}`;
    return { ok: true };
  });
}
