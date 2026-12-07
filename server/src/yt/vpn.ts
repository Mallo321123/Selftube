// Optional VPN integration via gluetun's control server. When YouTube starts
// answering with bot checks ("Sign in to confirm you're not a bot") the VPN
// is restarted, which makes gluetun connect to another server = new exit IP.
//
// A rotation is only finished once the new exit IP has been *verified* with a
// cheap test request ("canary"). Blocked IPs are remembered and skipped, and a
// periodic canary switches away from a blocked IP before users notice.

import { request } from 'undici';
import { config } from '../config.js';

export interface ExitInfo {
  ip: string;
  country?: string;
  city?: string;
  org?: string;
  /** last canary/stream verdict for this IP */
  status: 'ok' | 'blocked' | 'unknown';
  checkedAt?: string;
  since: string;
}

export interface VpnState {
  enabled: boolean;
  autoRotate: boolean;
  status?: string;
  ip?: string;
  location?: string;
  lastRotation?: string;
  lastReason?: string;
  rotations: number;
  lastError?: string;
  rotating: boolean;
  testing: boolean;
  lastCanary?: string;
  history: ExitInfo[];
}

type Verdict = ExitInfo['status'];
type Canary = () => Promise<Verdict>;

const state = {
  ip: undefined as string | undefined,
  lastRotation: 0,
  lastReason: undefined as string | undefined,
  rotations: 0,
  lastError: undefined as string | undefined,
  botStreak: 0,
  lastCanary: 0,
  /** verdict of a test that ran before gluetun knew the exit IP */
  pending: undefined as Verdict | undefined,
  /** tests in a row without a result */
  inconclusive: 0,
  testing: 0,
};
/** exit IPs we have seen, newest first */
let history: ExitInfo[] = [];
/** ip -> time it was found blocked */
const blocked = new Map<string, number>();
const BLOCK_MEMORY_MS = 6 * 3600_000;

let inflight: Promise<boolean> | null = null;
let canary: Canary | null = null;
const listeners: (() => void)[] = [];

export const vpnEnabled = () => !!config.vpn.controlUrl;

/** Called after every exit-IP change (sessions/caches tied to the old IP). */
export function onVpnRotated(fn: () => void): void {
  listeners.push(fn);
}

/** Registers the test that decides whether the current exit IP is usable for YouTube. */
export function setCanary(fn: Canary): void {
  canary = fn;
}

async function control(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<any> {
  const res = await request(`${config.vpn.controlUrl}${path}`, {
    method,
    headers: {
      ...(config.vpn.apiKey ? { 'x-api-key': config.vpn.apiKey } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    headersTimeout: 10_000,
    bodyTimeout: 10_000,
  });
  const text = await res.body.text();
  if (res.statusCode >= 400) throw new Error(`gluetun ${method} ${path}: HTTP ${res.statusCode}${res.statusCode === 401 ? ' (API-Key prüfen)' : ''}`);
  return text ? JSON.parse(text) : {};
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await check()) return true;
    } catch {
      /* control server may be briefly unavailable */
    }
    await sleep(config.vpn.pollMs);
  }
  return false;
}

interface PublicIp {
  ip: string;
  country?: string;
  city?: string;
  org?: string;
}

async function publicIp(): Promise<PublicIp | undefined> {
  const r = await control('GET', '/v1/publicip/ip');
  if (!r.public_ip) return undefined;
  return { ip: r.public_ip, country: r.country || undefined, city: r.city || undefined, org: r.organization || undefined };
}

async function restartOnce(): Promise<PublicIp | undefined> {
  await control('PUT', '/v1/vpn/status', { status: 'stopped' });
  await waitFor(async () => (await control('GET', '/v1/vpn/status')).status === 'stopped', 15_000);
  await control('PUT', '/v1/vpn/status', { status: 'running' });
  const up = await waitFor(async () => (await control('GET', '/v1/vpn/status')).status === 'running', 45_000);
  if (!up) throw new Error('VPN kam nach dem Neustart nicht wieder hoch');
  // The public IP is looked up asynchronously after the tunnel is up. If that
  // takes long or fails, the server is tested anyway and the IP follows later.
  let ip: PublicIp | undefined;
  await waitFor(async () => !!(ip = await publicIp()), 20 * config.vpn.pollMs);
  return ip;
}

function isBlocked(ip: string | undefined): boolean {
  if (!ip) return false;
  const at = blocked.get(ip);
  if (at && Date.now() - at < BLOCK_MEMORY_MS) return true;
  if (at) blocked.delete(ip);
  return false;
}

function record(p: PublicIp, status: ExitInfo['status']) {
  const now = new Date().toISOString();
  const cur = history.find((h) => h.ip === p.ip);
  if (cur) {
    Object.assign(cur, { status, checkedAt: status === 'unknown' ? undefined : now, country: p.country ?? cur.country, city: p.city ?? cur.city, org: p.org ?? cur.org });
  } else {
    history.unshift({ ...p, status, checkedAt: status === 'unknown' ? undefined : now, since: now });
    history = history.slice(0, 15);
  }
  if (status === 'blocked') blocked.set(p.ip, Date.now());
  if (status === 'ok') blocked.delete(p.ip);
}

/**
 * Makes `p` the current exit IP. A node is "unknown" until it has been tested
 * since it became current – an old verdict from an earlier visit does not count.
 */
function useIp(p: PublicIp) {
  // the connection was already tested before its IP became known
  const tested = state.ip ? undefined : state.pending;
  state.ip = p.ip;
  state.pending = undefined;
  if (!tested) state.inconclusive = 0;
  record(p, tested ?? 'unknown');
}

/** Stores a test result for the current connection, whether or not its IP is known yet. */
function setVerdict(v: Verdict) {
  state.inconclusive = v === 'unknown' ? state.inconclusive + 1 : 0;
  if (state.ip) record({ ip: state.ip }, v);
  else state.pending = v;
}

const currentStatus = (): Verdict => (state.ip ? history.find((h) => h.ip === state.ip)?.status : state.pending) ?? 'unknown';

/** Marks the current exit IP as blocked (seen in real stream requests). */
function markCurrentBlocked() {
  if (state.ip) record({ ip: state.ip }, 'blocked');
}

function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

const TEST_TRIES = 3;

/**
 * Tests the current connection. Right after a switch the tunnel or DNS often
 * isn't ready yet, so a test without a result is repeated.
 */
async function testExit(): Promise<Verdict> {
  if (!canary) return 'unknown';
  state.testing++;
  try {
    for (let i = 1; ; i++) {
      state.lastCanary = Date.now();
      let timer: NodeJS.Timeout | undefined;
      const v = await Promise.race([
        canary().catch((): Verdict => 'unknown'),
        new Promise<Verdict>((r) => (timer = setTimeout(() => r('unknown'), 25_000))),
      ]);
      clearTimeout(timer);
      if (v !== 'unknown' || i >= TEST_TRIES) return v;
      await sleep(5 * config.vpn.pollMs);
    }
  } finally {
    state.testing--;
  }
}

/**
 * Switches to another VPN server until one passes the canary, at most
 * VPN_MAX_ATTEMPTS restarts. `manual` bypasses the cooldown.
 * Resolves true when a working (or at least new, unverifiable) exit IP is active.
 */
export function rotateVpn(reason: string, manual = false): Promise<boolean> {
  if (!vpnEnabled()) return Promise.resolve(false);
  if (inflight) return inflight;
  if (!manual && Date.now() - state.lastRotation < config.vpn.cooldownMin * 60_000) return Promise.resolve(false);
  inflight = (async () => {
    state.lastRotation = Date.now();
    state.lastReason = reason;
    state.lastError = undefined;
    const tried: string[] = [];
    try {
      // the IP we are leaving: never accept it again in this rotation, and
      // remember it as blocked unless this is just a manual switch
      const before = state.ip ?? (await publicIp().catch(() => undefined))?.ip;
      state.ip = before;
      if (!manual) markCurrentBlocked();
      for (let attempt = 1; attempt <= config.vpn.maxAttempts; attempt++) {
        let p: PublicIp | undefined;
        try {
          p = await restartOnce();
        } catch (e: any) {
          // this server doesn't come up – try another one
          state.ip = state.pending = undefined;
          state.lastError = String(e?.message ?? e);
          if (/HTTP 40[13]/.test(state.lastError)) return false;
          continue;
        }
        state.rotations++;
        // gluetun picks a random server – skip the IP we left and IPs that were
        // blocked recently (their verdict stays as it is)
        if (p && (p.ip === before || isBlocked(p.ip))) {
          tried.push(p.ip);
          state.ip = p.ip;
          continue;
        }
        state.ip = state.pending = undefined;
        if (p) useIp(p); // untested = unknown until the canary has answered
        notify(); // fresh YouTube session for the new IP before testing it
        const verdict = await testExit();
        setVerdict(verdict);
        if (!p && (p = await publicIp().catch(() => undefined))) useIp(p);
        tried.push(p?.ip ?? 'IP unbekannt');
        if (verdict !== 'blocked') {
          state.botStreak = 0;
          state.lastError = undefined;
          return true;
        }
      }
      if (!tried.length) return false; // none came up, lastError says why
      state.lastError = `${tried.length} Server probiert (${tried.join(', ')}), alle von YouTube blockiert – weitere Länder in VPN_SERVER_COUNTRIES erlauben oder einen anderen Anbieter nutzen`;
      notify();
      return false;
    } catch (e: any) {
      state.lastError = String(e?.message ?? e);
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Resolves once a running rotation has finished (immediately if none). */
export async function waitForRotation(): Promise<void> {
  if (inflight) await inflight.catch(() => {});
}

export const rotationRunning = () => !!inflight;

/** Bot-check signals in extractor error messages. */
export function isBotCheck(reasons: string[]): boolean {
  return reasons.some((r) => /LOGIN_REQUIRED|not a bot|kein Bot|confirm you.re (not|human)|Sign in to confirm/i.test(r));
}

/**
 * Stricter variant for the canary: only the explicit "are you a bot" wall.
 * A bare LOGIN_REQUIRED also means age-restricted or private videos, which
 * random history videos can be.
 */
export function isBotWall(text: string): boolean {
  return /not a bot|kein Bot|confirm you.re (not|human)/i.test(text);
}

/**
 * Records the outcome of a stream resolution. Repeated bot checks – even when
 * the slower yt-dlp fallback still worked – trigger a background rotation.
 */
export function reportBotSignal(botCheck: boolean): void {
  if (!vpnEnabled() || !config.vpn.autoRotate) return;
  state.botStreak = botCheck ? state.botStreak + 1 : 0;
  if (!botCheck && !inflight && currentStatus() !== 'ok') setVerdict('ok');
  if (state.botStreak >= config.vpn.botThreshold) void rotateVpn(`${state.botStreak}× Bot-Prüfung in Folge`);
}

/**
 * Periodic health check: tests the current exit IP and rotates *before* users
 * run into bot checks. Also learns the IP after startup.
 */
export async function vpnHealthTick(): Promise<void> {
  if (!vpnEnabled() || inflight || state.testing) return;
  try {
    const p = await publicIp();
    if (inflight) return;
    if (p && p.ip !== state.ip) {
      // gluetun reconnected on its own (or first tick after start)
      if (state.ip) notify();
      useIp(p);
    }
    const tested = state.ip;
    const verdict = await testExit();
    // the exit changed meanwhile: this result belongs to nobody
    if (inflight || (tested && state.ip !== tested)) return;
    setVerdict(verdict);
    if (verdict === 'ok') state.lastError = undefined;
    if (verdict === 'blocked' && config.vpn.autoRotate) await rotateVpn('Regelmäßige Prüfung: aktuelle IP blockiert', true);
  } catch (e: any) {
    state.lastError = String(e?.message ?? e);
  }
}

/** Is a check due? Untested servers don't wait for the regular interval: 1, 2, 4 … minutes. */
export function checkDue(now = Date.now()): boolean {
  const regular = config.vpn.canaryMinutes;
  const minutes = currentStatus() === 'unknown' ? Math.min(regular, state.inconclusive ? 2 ** (state.inconclusive - 1) : 0) : regular;
  return now - state.lastCanary >= minutes * 60_000;
}

export function startVpnMonitor(log: (m: string) => void): void {
  if (!vpnEnabled() || config.vpn.canaryMinutes <= 0) return;
  const tick = async () => {
    if (!checkDue()) return;
    const before = state.rotations;
    await vpnHealthTick();
    if (state.rotations !== before) log(`vpn: switched exit IP to ${state.ip ?? '?'} (${state.lastReason})`);
    else if (currentStatus() === 'unknown') log(`vpn: test of ${state.ip ?? 'the current server'} gave no result, trying again soon`);
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), 20_000).unref();
  }, 20_000).unref();
}

export async function vpnState(): Promise<VpnState> {
  const s: VpnState = {
    enabled: vpnEnabled(),
    autoRotate: config.vpn.autoRotate,
    rotations: state.rotations,
    lastRotation: state.lastRotation ? new Date(state.lastRotation).toISOString() : undefined,
    lastReason: state.lastReason,
    lastError: state.lastError,
    rotating: !!inflight,
    testing: state.testing > 0,
    lastCanary: state.lastCanary ? new Date(state.lastCanary).toISOString() : undefined,
    history,
  };
  if (!s.enabled) return s;
  try {
    s.status = (await control('GET', '/v1/vpn/status')).status;
    if (!inflight) {
      const p = await publicIp();
      if (p) {
        s.ip = p.ip;
        s.location = [p.city, p.country].filter(Boolean).join(', ') || undefined;
        if (p.ip !== state.ip && !inflight) useIp(p);
      }
    } else s.ip = state.ip;
  } catch (e: any) {
    s.lastError = String(e?.message ?? e);
  }
  return s;
}

export interface VpnSummary {
  enabled: boolean;
  /** verdict for the exit IP in use right now; 'switching' while a rotation runs */
  status: 'ok' | 'blocked' | 'unknown' | 'switching';
  checkedAt?: string;
}

/** Cheap status for every user (no gluetun request, no IP). */
export function vpnSummary(): VpnSummary {
  if (!vpnEnabled()) return { enabled: false, status: 'unknown' };
  if (inflight) return { enabled: true, status: 'switching' };
  const cur = state.ip ? history.find((h) => h.ip === state.ip) : undefined;
  return { enabled: true, status: currentStatus(), checkedAt: cur?.checkedAt };
}

/** For tests. */
export function _resetVpnState(): void {
  Object.assign(state, { ip: undefined, lastRotation: 0, lastReason: undefined, rotations: 0, lastError: undefined, botStreak: 0, lastCanary: 0, pending: undefined, inconclusive: 0, testing: 0 });
  history = [];
  blocked.clear();
  inflight = null;
}
