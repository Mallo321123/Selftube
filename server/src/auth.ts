import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { sql } from './db.js';
import { config } from './config.js';
import { sha256, token } from './util/crypto.js';
import { FailureLimiter, RateLimiter } from './security/limiter.js';
import { securityEvent } from './security/log.js';
import { normalizeSettings, type Settings } from './settings.js';

export interface AuthUser {
  id: number;
  username: string;
  isAdmin: boolean;
  settings: Settings;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export const COOKIE = 'st_session';

const credentials = z.object({
  username: z.string().trim().min(2).max(40).regex(/^[\w.\-@]+$/, 'Nur Buchstaben, Zahlen und . - _ @'),
  password: z.string().min(8).max(200),
});

export async function hashPassword(pw: string) {
  return hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

async function createSession(reply: FastifyReply, userId: number, ua?: string) {
  const t = token();
  const expires = new Date(Date.now() + config.sessionDays * 86400_000);
  await sql`INSERT INTO sessions (token_hash, user_id, user_agent, expires_at) VALUES (${sha256(t)}, ${userId}, ${ua?.slice(0, 300) ?? null}, ${expires})`;
  reply.setCookie(COOKIE, t, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    expires,
  });
}

export async function registrationMode(): Promise<'open' | 'closed'> {
  const [row] = await sql<{ value: any }[]>`SELECT value FROM app_settings WHERE key = 'registration'`;
  return row?.value === 'open' || row?.value === 'closed' ? row.value : config.registration;
}

async function userCount(): Promise<number> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
  return r.n;
}

// ---------- brute-force protection ----------
// 1) per IP + username: progressive lockout (5 fails -> 1 min, doubling up to 1 h)
// 2) per IP over all usernames: credential stuffing (20 fails / 15 min -> 15 min, up to 4 h)
// 3) per account over all IPs: distributed guessing (10 fails / 15 min -> 5 min, up to 1 h)
export const limits = {
  ipUser: new FailureLimiter({ maxFails: 5, windowMs: 15 * 60_000, baseLockMs: 60_000, maxLockMs: 3600_000 }),
  ip: new FailureLimiter({ maxFails: 20, windowMs: 15 * 60_000, baseLockMs: 15 * 60_000, maxLockMs: 4 * 3600_000 }),
  account: new FailureLimiter({ maxFails: 10, windowMs: 15 * 60_000, baseLockMs: 5 * 60_000, maxLockMs: 3600_000 }),
  register: new RateLimiter(5, 5 / 3600), // 5 registrations per hour and IP
  password: new FailureLimiter({ maxFails: 5, windowMs: 15 * 60_000, baseLockMs: 5 * 60_000, maxLockMs: 3600_000 }),
};
setInterval(() => Object.values(limits).forEach((l) => l.cleanup()), 3600_000).unref();

// Verifying against a dummy hash for unknown users keeps response times equal,
// so usernames can't be discovered by timing.
const dummyHash = hashPassword(token(24));

function tooMany(reply: FastifyReply, retryAfterS: number) {
  return reply
    .code(429)
    .header('retry-after', String(retryAfterS))
    .send({ error: `Zu viele Versuche – bitte in ${retryAfterS >= 120 ? `${Math.ceil(retryAfterS / 60)} Minuten` : `${retryAfterS} Sekunden`} erneut probieren` });
}

export const normalizeUser = (row: { id: string; username: string; is_admin: boolean; settings: any }): AuthUser => ({
  id: Number(row.id),
  username: row.username,
  isAdmin: row.is_admin,
  settings: normalizeSettings(row.settings),
});

const acting = new AsyncLocalStorage<AuthUser>();
/** Runs `fn`; requests it makes through app.inject() belong to this user. Nothing sent from outside can trigger this. */
// awaited inside: app.inject() only starts once somebody waits for it
export const actAs = <T>(user: AuthUser, fn: () => PromiseLike<T>): Promise<T> => acting.run(user, async () => await fn());

/** Attaches request.user when a valid session cookie is present. */
export async function loadUser(req: FastifyRequest): Promise<void> {
  const internal = acting.getStore();
  if (internal) {
    req.user = internal;
    return;
  }
  const t = req.cookies?.[COOKIE];
  if (!t) return;
  const [row] = await sql<{ id: string; username: string; is_admin: boolean; settings: any; last_seen: Date }[]>`
    SELECT u.id, u.username, u.is_admin, u.settings, s.last_seen
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(t)} AND s.expires_at > now()`;
  if (!row) return;
  req.user = normalizeUser(row);
  if (Date.now() - new Date(row.last_seen).getTime() > 3600_000) {
    void sql`UPDATE sessions SET last_seen = now() WHERE token_hash = ${sha256(t)}`.catch(() => {});
  }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw Object.assign(new Error('Nicht angemeldet'), { statusCode: 401 });
  return req.user;
}

export function requireAdmin(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!u.isAdmin) throw Object.assign(new Error('Nur für Admins'), { statusCode: 403 });
  return u;
}

export async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/status', async (req) => {
    const count = await userCount();
    return {
      user: req.user ?? null,
      setupRequired: count === 0,
      registration: count === 0 ? 'open' : await registrationMode(),
      googleEnabled: !!(config.google.clientId && config.google.clientSecret),
    };
  });

  app.post('/api/auth/register', async (req, reply) => {
    const rl = limits.register.take(req.ip);
    if (rl.blocked) {
      securityEvent(req, 'auth.register_throttled', {});
      return tooMany(reply, rl.retryAfterS);
    }
    const body = credentials.parse(req.body);
    const count = await userCount();
    if (count > 0 && (await registrationMode()) !== 'open') {
      return reply.code(403).send({ error: 'Registrierung ist deaktiviert' });
    }
    const pw = await hashPassword(body.password);
    try {
      const [u] = await sql<{ id: string }[]>`
        INSERT INTO users (username, password_hash, is_admin)
        VALUES (${body.username}, ${pw}, ${count === 0}) RETURNING id`;
      await createSession(reply, Number(u.id), req.headers['user-agent']);
      securityEvent(req, 'auth.registered', { username: body.username, admin: count === 0 });
      return { ok: true };
    } catch (e: any) {
      if (e?.code === '23505') return reply.code(409).send({ error: 'Benutzername ist vergeben' });
      throw e;
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = z.object({ username: z.string().trim().max(100), password: z.string().max(200) }).parse(req.body);
    const name = body.username.toLowerCase();
    const keys = { ipUser: `${req.ip}|${name}`, ip: req.ip, account: name };
    for (const [k, l] of [
      [keys.ipUser, limits.ipUser],
      [keys.ip, limits.ip],
      [keys.account, limits.account],
    ] as const) {
      const c = l.check(k);
      if (c.blocked) {
        securityEvent(req, 'auth.login_blocked', { username: body.username, retryAfterS: c.retryAfterS });
        return tooMany(reply, c.retryAfterS);
      }
    }
    const [u] = await sql<{ id: string; password_hash: string }[]>`SELECT id, password_hash FROM users WHERE lower(username) = lower(${body.username})`;
    const ok = await verify(u?.password_hash ?? (await dummyHash), body.password).catch(() => false);
    if (!u || !ok) {
      const locks = [limits.ipUser.fail(keys.ipUser), limits.ip.fail(keys.ip), limits.account.fail(keys.account)];
      const locked = locks.find((l) => l.blocked);
      securityEvent(req, 'auth.login_failed', { username: body.username, knownUser: !!u, locked: !!locked });
      if (locked) return tooMany(reply, locked.retryAfterS);
      return reply.code(401).send({ error: 'Benutzername oder Passwort falsch' });
    }
    limits.ipUser.success(keys.ipUser);
    limits.ip.success(keys.ip);
    limits.account.success(keys.account);
    await createSession(reply, Number(u.id), req.headers['user-agent']);
    securityEvent(req, 'auth.login_success', { username: body.username });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const t = req.cookies?.[COOKIE];
    if (t) await sql`DELETE FROM sessions WHERE token_hash = ${sha256(t)}`;
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const user = requireUser(req);
    const body = z.object({ current: z.string().max(200), next: z.string().min(8).max(200) }).parse(req.body);
    const lock = limits.password.check(String(user.id));
    if (lock.blocked) return tooMany(reply, lock.retryAfterS);
    const [u] = await sql<{ password_hash: string }[]>`SELECT password_hash FROM users WHERE id = ${user.id}`;
    if (!(await verify(u.password_hash, body.current).catch(() => false))) {
      limits.password.fail(String(user.id));
      securityEvent(req, 'auth.password_change_failed', { username: user.username });
      return reply.code(400).send({ error: 'Aktuelles Passwort ist falsch' });
    }
    limits.password.success(String(user.id));
    securityEvent(req, 'auth.password_changed', { username: user.username });
    await sql`UPDATE users SET password_hash = ${await hashPassword(body.next)} WHERE id = ${user.id}`;
    // log out other devices
    const t = req.cookies?.[COOKIE];
    await sql`DELETE FROM sessions WHERE user_id = ${user.id} AND token_hash <> ${sha256(t ?? '')}`;
    return { ok: true };
  });

  // ----- sessions ("Angemeldete Geräte") -----
  app.get('/api/auth/sessions', async (req) => {
    const user = requireUser(req);
    const current = sha256(req.cookies?.[COOKIE] ?? '').toString('hex');
    const rows = await sql<{ id: string; user_agent: string | null; created_at: Date; last_seen: Date; expires_at: Date }[]>`
      SELECT left(encode(token_hash, 'hex'), 16) AS id, user_agent, created_at, last_seen, expires_at
      FROM sessions WHERE user_id = ${user.id} AND expires_at > now() ORDER BY last_seen DESC`;
    return rows.map((r) => ({ ...r, current: current.startsWith(r.id) }));
  });

  app.delete('/api/auth/sessions/:id', async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(req.params);
    await sql`DELETE FROM sessions WHERE user_id = ${user.id} AND left(encode(token_hash, 'hex'), 16) = ${id}`;
    securityEvent(req, 'auth.session_revoked', { username: user.username });
    return { ok: true };
  });

  /** Logs out every other device. */
  app.delete('/api/auth/sessions', async (req) => {
    const user = requireUser(req);
    const r = await sql`DELETE FROM sessions WHERE user_id = ${user.id} AND token_hash <> ${sha256(req.cookies?.[COOKIE] ?? '')}`;
    securityEvent(req, 'auth.sessions_revoked', { username: user.username, count: r.count });
    return { ok: true, count: r.count };
  });

  // ----- admin -----
  app.get('/api/admin/users', async (req) => {
    requireAdmin(req);
    const users = await sql`
      SELECT u.id::int, u.username, u.is_admin, u.created_at,
        (SELECT max(last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
        (SELECT count(*)::int FROM subscriptions s WHERE s.user_id = u.id) AS subscriptions
      FROM users u ORDER BY u.id`;
    return { users, registration: await registrationMode() };
  });

  app.post('/api/admin/users', async (req, reply) => {
    requireAdmin(req);
    const body = credentials.extend({ isAdmin: z.boolean().default(false) }).parse(req.body);
    try {
      await sql`INSERT INTO users (username, password_hash, is_admin) VALUES (${body.username}, ${await hashPassword(body.password)}, ${body.isAdmin})`;
      securityEvent(req, 'admin.user_created', { by: req.user!.username, username: body.username, admin: body.isAdmin });
    } catch (e: any) {
      if (e?.code === '23505') return reply.code(409).send({ error: 'Benutzername ist vergeben' });
      throw e;
    }
    return { ok: true };
  });

  app.patch('/api/admin/users/:id', async (req, reply) => {
    const admin = requireAdmin(req);
    const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
    const body = z.object({ isAdmin: z.boolean().optional(), password: z.string().min(8).max(200).optional() }).parse(req.body);
    if (id === admin.id && body.isAdmin === false) return reply.code(400).send({ error: 'Du kannst dir die Admin-Rechte nicht selbst entziehen' });
    if (body.isAdmin !== undefined) await sql`UPDATE users SET is_admin = ${body.isAdmin} WHERE id = ${id}`;
    securityEvent(req, 'admin.user_updated', { by: admin.username, userId: id, admin: body.isAdmin, passwordReset: !!body.password });
    if (body.password) {
      await sql`UPDATE users SET password_hash = ${await hashPassword(body.password)} WHERE id = ${id}`;
      await sql`DELETE FROM sessions WHERE user_id = ${id}`;
    }
    return { ok: true };
  });

  app.delete('/api/admin/users/:id', async (req, reply) => {
    const admin = requireAdmin(req);
    const { id } = z.object({ id: z.coerce.number() }).parse(req.params);
    if (id === admin.id) return reply.code(400).send({ error: 'Du kannst dich nicht selbst löschen' });
    await sql`DELETE FROM users WHERE id = ${id}`;
    securityEvent(req, 'admin.user_deleted', { by: admin.username, userId: id });
    return { ok: true };
  });

  app.put('/api/admin/registration', async (req) => {
    requireAdmin(req);
    const { mode } = z.object({ mode: z.enum(['open', 'closed']) }).parse(req.body);
    await sql`INSERT INTO app_settings (key, value) VALUES ('registration', ${sql.json(mode)}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    securityEvent(req, 'admin.registration_changed', { by: req.user!.username, mode });
    return { ok: true };
  });
}
