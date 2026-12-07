import { describe, expect, it } from 'vitest';
import { channelAffinity, engagement, pickSeeds, rank, type Watched } from './recommend.js';

const NOW = Date.UTC(2026, 0, 31);
const HOUR = 3600_000;
const w = (id: string, o: Partial<Watched> = {}): Watched => ({ id, channelId: `c-${id}`, at: NOW - HOUR, pos: 600, dur: 600, seconds: 600, liked: false, ...o });
const v = (id: string, channelId = `c-${id}`): any => ({ type: 'video', id, title: id, channelId, kind: 'video' });

describe('recommendations', () => {
  it('measures engagement', () => {
    expect(engagement(w('a'), NOW)).toBe(1);
    expect(engagement(w('a', { pos: 300, seconds: 300 }), NOW)).toBe(0.5);
    expect(engagement(w('a', { pos: 20, seconds: 20 }), NOW)).toBe(-1);
    // jumped to the end after 20 seconds
    expect(engagement(w('a', { pos: 550, seconds: 20 }), NOW)).toBe(-1);
    // only just started
    expect(engagement(w('a', { pos: 20, seconds: 20, at: NOW - 60_000 }), NOW)).toBeNull();
    // imported
    expect(engagement(w('a', { pos: 0, seconds: 0 }), NOW)).toBeNull();
    // short, but watched completely
    expect(engagement(w('a', { pos: 19, dur: 19, seconds: 19 }), NOW)).toBe(1);
    expect(engagement(w('a', { pos: 20, seconds: 20, liked: true }), NOW)).toBe(1);
  });

  it('learns which channels are liked', () => {
    const aff = channelAffinity(
      [w('1', { channelId: 'good' }), w('2', { channelId: 'good' }), w('3', { channelId: 'bad', pos: 15, seconds: 15 }), w('4', { channelId: 'bad', pos: 15, seconds: 15 }), w('5', { channelId: 'new', pos: 0, seconds: 0 })],
      [{ channelId: 'hidden', at: NOW }],
      NOW,
    );
    expect(aff.get('good')).toBeGreaterThan(0.5);
    expect(aff.get('bad')).toBeLessThan(-0.5);
    expect(aff.get('hidden')).toBeLessThan(-0.5);
    expect(aff.has('new')).toBe(false);
  });

  it('never uses abandoned or hidden videos as seeds', () => {
    const seeds = pickSeeds([w('ok'), w('quit', { pos: 10, seconds: 10 }), w('hid'), w('imp', { pos: 0, seconds: 0 })], new Set(['hid']), NOW);
    expect(seeds.map((s) => s.id)).toEqual(['ok', 'imp']);
    expect(seeds[0].weight).toBe(1);
  });

  it('takes at most two seeds per channel', () => {
    const seeds = pickSeeds(['a', 'b', 'c'].map((id) => w(id, { channelId: 'same' })), new Set(), NOW);
    expect(seeds).toHaveLength(2);
  });

  it('works with an old imported history only', () => {
    const seeds = pickSeeds(['a', 'b'].map((id) => w(id, { pos: 0, seconds: 0, at: NOW - 2000 * 24 * HOUR })), new Set(), NOW);
    expect(seeds).toHaveLength(2);
  });

  it('ranks by agreement, channel and variety', () => {
    const s = (id: string, weight = 1) => ({ id, weight });
    // suggested by two seeds beats first place in one
    expect(rank([{ seed: s('s1'), items: [v('x'), v('y')] }, { seed: s('s2'), items: [v('y')] }], new Map())[0].id).toBe('y');
    // disliked channel goes last
    expect(rank([{ seed: s('s1'), items: [v('bad'), v('a'), v('b')] }], new Map([['c-bad', -0.8]])).map((i) => i.id)).toEqual(['a', 'b', 'bad']);
    // one channel doesn't take all the top places
    expect(rank([{ seed: s('s1'), items: [v('a1', 'A'), v('a2', 'A'), v('a3', 'A'), v('b', 'B')] }], new Map()).slice(0, 2).map((i) => i.id)).toEqual(['a1', 'b']);
    // seeds themselves are never suggested
    expect(rank([{ seed: s('s1'), items: [v('s2'), v('x')] }, { seed: s('s2'), items: [v('s1')] }], new Map()).map((i) => i.id)).toEqual(['x']);
  });
});
