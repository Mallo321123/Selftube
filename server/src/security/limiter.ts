// In-memory limiters. State is lost on restart, which is acceptable: an
// attacker gains at most one fresh window per restart.

export interface LockInfo {
  blocked: boolean;
  retryAfterS: number;
}

interface FailEntry {
  fails: number[]; // timestamps within the window
  lockUntil: number;
  locks: number; // how often this key has been locked (for exponential backoff)
  lastSeen: number;
}

/**
 * Counts failures per key. After `maxFails` failures within `windowMs` the key is
 * locked; every further lock doubles the duration up to `maxLockMs`.
 */
export class FailureLimiter {
  private map = new Map<string, FailEntry>();

  constructor(
    private opts: { maxFails: number; windowMs: number; baseLockMs: number; maxLockMs: number },
    private now: () => number = Date.now,
  ) {}

  check(key: string): LockInfo {
    const e = this.map.get(key);
    const t = this.now();
    if (!e || e.lockUntil <= t) return { blocked: false, retryAfterS: 0 };
    return { blocked: true, retryAfterS: Math.ceil((e.lockUntil - t) / 1000) };
  }

  /** Records a failure; returns the lock state afterwards. */
  fail(key: string): LockInfo {
    const t = this.now();
    const e = this.map.get(key) ?? { fails: [], lockUntil: 0, locks: 0, lastSeen: t };
    e.lastSeen = t;
    e.fails = e.fails.filter((f) => t - f < this.opts.windowMs);
    e.fails.push(t);
    if (e.fails.length >= this.opts.maxFails) {
      e.lockUntil = t + Math.min(this.opts.baseLockMs * 2 ** e.locks, this.opts.maxLockMs);
      e.locks++;
      e.fails = [];
    }
    this.map.set(key, e);
    return this.check(key);
  }

  /** A success clears the failure count (but keeps the backoff level for a while). */
  success(key: string): void {
    const e = this.map.get(key);
    if (e) e.fails = [];
  }

  /** Drops entries that have been quiet for a day. */
  cleanup(): void {
    const t = this.now();
    for (const [k, e] of this.map) if (e.lockUntil < t && t - e.lastSeen > 24 * 3600_000) this.map.delete(k);
  }

  get size(): number {
    return this.map.size;
  }
}

/** Token bucket per key: `capacity` requests burst, refilled at `perSecond`. */
export class RateLimiter {
  private map = new Map<string, { tokens: number; at: number }>();

  constructor(
    private capacity: number,
    private perSecond: number,
    private now: () => number = Date.now,
  ) {}

  take(key: string, cost = 1): LockInfo {
    const t = this.now();
    const b = this.map.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.perSecond);
    b.at = t;
    if (b.tokens < cost) {
      this.map.set(key, b);
      return { blocked: true, retryAfterS: Math.ceil((cost - b.tokens) / this.perSecond) };
    }
    b.tokens -= cost;
    this.map.set(key, b);
    return { blocked: false, retryAfterS: 0 };
  }

  cleanup(): void {
    const t = this.now();
    for (const [k, b] of this.map) if (t - b.at > 3600_000) this.map.delete(k);
  }
}
