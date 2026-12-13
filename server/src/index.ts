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
import { commentRoutes } from './routes/comments.js';
import { startReplyChecks } from './comments.js';
import { mcpRoutes } from './routes/mcp.js';
import { googleRoutes } from './routes/google.js';
import { startScheduler } from './yt/feeds.js';
import { RateLimiter } from './security/limiter.js';
import { securityEvent } from './security/log.js';
import { startYtdlpUpdater } from './yt/streams.js';
import { startVpnMonitor } from './yt/vpn.js';
import { dataRoutes } from './routes/data.js';
import { archiveRoutes } from './routes/archive.js';
import { startArchive, stopArchive } from './archive/store.js';

const app = Fastify({
  logger: { level: config.logLevel },
  trustProxy: config.trustProxy,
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
  // Per-user limit for endpoints that hit YouTube: protects the server IP's
  // reputation if an account is compromised or a script goes wild.
  if (req.user && YT_API.test(req.url) && !req.url.includes('/avatar')) {
    const r = apiLimiter.take(String(req.user.id));
    if (r.blocked) {
      securityEvent(req, 'api.rate_limited', { username: req.user.username, url: req.url.slice(0, 100) });
      return reply.code(429).header('retry-after', String(r.retryAfterS)).send({ error: 'Zu viele Anfragen – bitte kurz warten' });
    }
  }
});

// Security headers for every response; the CSP only matters for the HTML page.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
app.addHook('onSend', async (req, reply, payload) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('x-frame-options', 'DENY');
  reply.header('cross-origin-opener-policy', 'same-origin');
  reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) reply.header('content-security-policy', CSP);
  if (req.url.startsWith('/api/')) reply.header('cache-control', reply.getHeader('cache-control') ?? 'no-store');
  return payload;
});

// Polling a running chat is served from a shared room and doesn't count.
const YT_API = /^\/api\/(search|videos\/(?![\w-]+\/chat\?after=)|channels\/|yt-playlists\/|more|comments\/)/;
const apiLimiter = new RateLimiter(config.apiRateLimit, config.apiRateLimit / 60);
setInterval(() => apiLimiter.cleanup(), 3600_000).unref();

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
await app.register(dataRoutes);
await app.register(archiveRoutes);
await app.register(importRoutes);
await app.register(googleRoutes);
await app.register(commentRoutes);
await app.register(mcpRoutes);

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
// Expired sessions are useless – remove them hourly.
setInterval(() => void sql`DELETE FROM sessions WHERE expires_at < now()`.catch(() => {}), 3600_000).unref();
startYtdlpUpdater((m) => app.log.info(m));
startVpnMonitor((m) => app.log.info(m));
await startArchive((m) => app.log.info(m));
startReplyChecks((m) => app.log.info(m));

const shutdown = async () => {
  clearInterval(timer);
  stopArchive();
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.port, host: config.host });
