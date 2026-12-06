// Optional VPN integration via gluetun's control server. When YouTube starts
// answering with bot checks ("Sign in to confirm you're not a bot") the VPN
// is restarted, which makes gluetun connect to another server = new exit IP.

import { request } from 'undici';
import { config } from '../config.js';

export interface VpnState {
  enabled: boolean;
  autoRotate: boolean;
  status?: string;
  ip?: string;
  lastRotation?: string;
  lastReason?: string;
  rotations: number;
  lastError?: string;
  rotating: boolean;
}

const state = {
  ip: undefined as string | undefined,
  lastRotation: 0,
  lastReason: undefined as string | undefined,
  rotations: 0,
  lastError: undefined as string | undefined,
  botStreak: 0,
};
let inflight: Promise<boolean> | null = null;
const listeners: (() => void)[] = [];

export const vpnEnabled = () => !!config.vpn.controlUrl;

/** Called after every successful rotation (sessions/caches tied to the old IP). */
export function onVpnRotated(fn: () => void): void {
  listeners.push(fn);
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

async function publicIp(): Promise<string | undefined> {
  const r = await control('GET', '/v1/publicip/ip');
  return r.public_ip || undefined;
}

async function restartOnce(): Promise<string | undefined> {
  await control('PUT', '/v1/vpn/status', { status: 'stopped' });
  await waitFor(async () => (await control('GET', '/v1/vpn/status')).status === 'stopped', 15_000);
  await control('PUT', '/v1/vpn/status', { status: 'running' });
  const up = await waitFor(async () => (await control('GET', '/v1/vpn/status')).status === 'running', 45_000);
  if (!up) throw new Error('VPN kam nach dem Neustart nicht wieder hoch');
  // The public IP is looked up asynchronously after the tunnel is up.
  let ip: string | undefined;
  await waitFor(async () => !!(ip = await publicIp()), 30_000);
  return ip;
}

/**
 * Switches to another VPN server. `manual` bypasses the cooldown.
 * Resolves true when the exit IP changed (or could not be verified but the VPN is up).
 */
export function rotateVpn(reason: string, manual = false): Promise<boolean> {
  if (!vpnEnabled()) return Promise.resolve(false);
  if (inflight) return inflight;
  if (!manual && Date.now() - state.lastRotation < config.vpn.cooldownMin * 60_000) return Promise.resolve(false);
  inflight = (async () => {
    state.lastRotation = Date.now();
    state.lastReason = reason;
    try {
      const before = state.ip ?? (await publicIp().catch(() => undefined));
      let ip = await restartOnce();
      // gluetun picks a random server among the configured ones – if we hit the
      // same exit IP again, try one more time.
      if (ip && before && ip === before) ip = await restartOnce();
      state.ip = ip;
      state.rotations++;
      state.lastError = ip && before && ip === before ? 'Gleiche IP erhalten – weitere Server/Länder in SERVER_COUNTRIES erlauben' : undefined;
      state.botStreak = 0;
      for (const fn of listeners) {
        try {
          fn();
        } catch {}
      }
      return true;
    } catch (e: any) {
      state.lastError = String(e?.message ?? e);
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Bot-check signals in extractor error messages. */
export function isBotCheck(reasons: string[]): boolean {
  return reasons.some((r) => /LOGIN_REQUIRED|not a bot|kein Bot|confirm you.re not|Sign in to confirm/i.test(r));
}

/**
 * Records the outcome of a stream resolution. Repeated bot checks – even when
 * the slower yt-dlp fallback still worked – trigger a background rotation.
 */
export function reportBotSignal(botCheck: boolean): void {
  if (!vpnEnabled() || !config.vpn.autoRotate) return;
  state.botStreak = botCheck ? state.botStreak + 1 : 0;
  if (state.botStreak >= config.vpn.botThreshold) void rotateVpn(`${state.botStreak}× Bot-Prüfung in Folge`);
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
  };
  if (!s.enabled) return s;
  try {
    s.status = (await control('GET', '/v1/vpn/status')).status;
    s.ip = (await publicIp()) ?? state.ip;
    state.ip = s.ip;
  } catch (e: any) {
    s.lastError = String(e?.message ?? e);
  }
  return s;
}

/** For tests. */
export function _resetVpnState(): void {
  Object.assign(state, { ip: undefined, lastRotation: 0, lastReason: undefined, rotations: 0, lastError: undefined, botStreak: 0 });
  inflight = null;
}
