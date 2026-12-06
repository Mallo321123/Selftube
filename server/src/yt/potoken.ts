// Client for a self-hosted PO token provider (bgutil-ytdlp-pot-provider).
// It runs YouTube's BotGuard challenge in its own container and returns
// "proof of origin" tokens; nothing about the viewer is sent to it.
import { request } from 'undici';
import { config } from '../config.js';

interface Minted {
  token: string;
  expiresAt: number;
}

const cache = new Map<string, Minted>();
const inflight = new Map<string, Promise<string>>();
let lastError: string | undefined;
let lastOk: number | undefined;

export function potEnabled(): boolean {
  return !!config.potProviderUrl;
}

/**
 * Returns a token bound to `binding` (visitor data for stream URLs, or a video ID).
 * Tokens are cached until shortly before they expire.
 */
export async function getPoToken(binding: string): Promise<string> {
  if (!config.potProviderUrl) throw new Error('PO-Token-Provider nicht konfiguriert');
  const hit = cache.get(binding);
  if (hit && hit.expiresAt - 5 * 60_000 > Date.now()) return hit.token;
  const running = inflight.get(binding);
  if (running) return running;
  const p = (async () => {
    try {
      const res = await request(`${config.potProviderUrl}/get_pot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // The token should come from the same exit IP as the video requests.
        body: JSON.stringify({ content_binding: binding, ...(config.ytProxy ? { proxy: config.ytProxy } : {}) }),
        headersTimeout: 20_000,
        bodyTimeout: 20_000,
      });
      const d: any = await res.body.json().catch(() => ({}));
      if (res.statusCode !== 200 || !d.poToken) throw new Error(d.error ? String(d.error).slice(0, 200) : `HTTP ${res.statusCode}`);
      const expiresAt = Date.parse(d.expiresAt) || Date.now() + 6 * 3600_000;
      cache.set(binding, { token: d.poToken, expiresAt });
      if (cache.size > 500) cache.delete(cache.keys().next().value as string);
      lastOk = Date.now();
      lastError = undefined;
      return d.poToken as string;
    } catch (e: any) {
      lastError = String(e?.message ?? e);
      throw new Error(`PO-Token: ${lastError}`);
    } finally {
      inflight.delete(binding);
    }
  })();
  inflight.set(binding, p);
  return p;
}

/** Tokens are bound to the session/IP – drop them after a VPN switch or session reset. */
export function clearPoTokens(): void {
  cache.clear();
}

export async function potStatus(): Promise<{ enabled: boolean; version?: string; reachable?: boolean; lastOk?: string; lastError?: string; cached: number }> {
  if (!config.potProviderUrl) return { enabled: false, cached: 0 };
  let version: string | undefined;
  let reachable = false;
  try {
    const res = await request(`${config.potProviderUrl}/ping`, { headersTimeout: 3000, bodyTimeout: 3000 });
    const d: any = await res.body.json();
    reachable = res.statusCode === 200;
    version = d?.version;
  } catch {}
  return {
    enabled: true,
    reachable,
    version,
    lastOk: lastOk ? new Date(lastOk).toISOString() : undefined,
    lastError,
    cached: cache.size,
  };
}
