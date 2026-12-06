import { describe, expect, it } from 'vitest';
import { FailureLimiter, RateLimiter } from './limiter.js';

describe('FailureLimiter', () => {
  const setup = () => {
    let t = 0;
    const clock = { now: () => t, advance: (ms: number) => (t += ms) };
    const l = new FailureLimiter({ maxFails: 3, windowMs: 60_000, baseLockMs: 10_000, maxLockMs: 40_000 }, clock.now);
    return { l, clock };
  };

  it('locks after maxFails within the window', () => {
    const { l } = setup();
    expect(l.fail('a').blocked).toBe(false);
    expect(l.fail('a').blocked).toBe(false);
    expect(l.fail('a')).toEqual({ blocked: true, retryAfterS: 10 });
    expect(l.check('b').blocked).toBe(false);
  });

  it('forgets failures outside the window', () => {
    const { l, clock } = setup();
    l.fail('a');
    l.fail('a');
    clock.advance(61_000);
    expect(l.fail('a').blocked).toBe(false);
  });

  it('doubles the lock duration up to the maximum', () => {
    const { l, clock } = setup();
    const lockOnce = () => {
      l.fail('a');
      l.fail('a');
      return l.fail('a').retryAfterS;
    };
    expect(lockOnce()).toBe(10);
    clock.advance(10_000);
    expect(lockOnce()).toBe(20);
    clock.advance(20_000);
    expect(lockOnce()).toBe(40);
    clock.advance(40_000);
    expect(lockOnce()).toBe(40);
  });

  it('a success resets the counter', () => {
    const { l } = setup();
    l.fail('a');
    l.fail('a');
    l.success('a');
    expect(l.fail('a').blocked).toBe(false);
  });
});

describe('RateLimiter', () => {
  it('allows bursts and refills over time', () => {
    let t = 0;
    const r = new RateLimiter(3, 1, () => t);
    expect(r.take('u').blocked).toBe(false);
    expect(r.take('u').blocked).toBe(false);
    expect(r.take('u').blocked).toBe(false);
    expect(r.take('u')).toEqual({ blocked: true, retryAfterS: 1 });
    t += 2000;
    expect(r.take('u').blocked).toBe(false);
    expect(r.take('u').blocked).toBe(false);
    expect(r.take('u').blocked).toBe(true);
  });
});
