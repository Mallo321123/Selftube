import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { config } from './config.js';
import { migrate, sql } from './db.js';
import { authRoutes, loadUser } from './auth.js';
import { mediaRoutes } from './routes/media.js';
import { browseRoutes } from './routes/browse.js';
import { libraryRoutes } from './routes/library.js';
import { importRoutes } from './routes/imports.js';
import { googleRoutes } from './routes/google.js';
import { startScheduler } from './yt/feeds.js';
import { startYtdlpUpdater } from './yt/streams.js';

const app = Fastify({
  logger: { level: config.logLevel },
  trustProxy: true,
  bodyLimit: 2 * 1024 * 1024,
});

await app.register(cookie);
await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024 * 1024, files: 20 } });
await app.register(compress, { global: true, threshold: 1024, encodings: ['br', 'gzip'] });

// Attach user + basic CSRF protection: state-changing requests must carry a
// custom header, which cross-site forms cannot set.
app.addHook('onRequest', async (req, reply) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/') && req.headers['x-selftube'] !== '1') {
    return reply.code(403).send({ error: 'CSRF check failed' });
  }
  if (req.url.startsWith('/api/') || req.url.startsWith('/vp/') || req.url.startsWith('/img/')) await loadUser(req);
});

app.setErrorHandler((err: any, req, reply) => {
  if (err instanceof ZodError) {
    return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ') });
  }
  const status = err.statusCode ?? 500;
  if (status >= 500) req.log.error({ err, url: req.url }, 'request failed');
  return reply.code(status).send({ error: status >= 500 && !err.statusCode ? 'Interner Fehler' : err.message });
});

await app.register(authRoutes);
await app.register(mediaRoutes);
await app.register(browseRoutes);
await app.register(libraryRoutes);
await app.register(importRoutes);
await app.register(googleRoutes);

app.get('/api/healthz', async () => {
  await sql`SELECT 1`;
  return { ok: true };
});

// ---------- frontend ----------
const here = path.dirname(fileURLToPath(import.meta.url));
const staticDir = config.staticDir ?? [path.resolve(here, '../../web/dist'), path.resolve(here, '../web')].find((p) => existsSync(p));
if (staticDir && existsSync(staticDir)) {
  await app.register(fastifyStatic, {
    root: staticDir,
    wildcard: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('cache-control', 'public, max-age=31536000, immutable');
      else res.header('cache-control', 'no-cache');
    },
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || /^\/(api|vp|img|assets)\//.test(req.url)) return reply.code(404).send({ error: 'Not found' });
    return reply.header('cache-control', 'no-cache').sendFile('index.html');
  });
} else {
  app.log.warn('frontend build not found – serving API only');
}

await migrate((m) => app.log.info(m));
const timer = startScheduler((m) => app.log.info(m));
startYtdlpUpdater((m) => app.log.info(m));

const shutdown = async () => {
  clearInterval(timer);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.port, host: config.host });
