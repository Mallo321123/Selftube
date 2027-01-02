import { describe, expect, it } from 'vitest';
import { addFinds, channelAffinity, engagement, pageSeeds, pickSeeds, rank, takePage, type Explorer, type Watched } from './recommend.js';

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

describe('scrolling on', () => {
  const ex = (o: Partial<Explorer> = {}): Explorer => ({
    pool: new Map(), shown: new Set(), found: new Map(), history: [], usedSeeds: new Set(), seedChannels: new Map(), shownChannels: new Map(), affinity: new Map(), ...o,
  });
  const h = (id: string, days = 0, channelId = `c-${id}`) => ({ id, channelId, at: NOW - days * 24 * HOUR, liking: 1 });
  const many = (p: string, n: number) => Array.from({ length: n }, (_, i) => v(`${p}${i}`));

  it('takes more and more sources from finds, but always one from the history', () => {
    const e = ex({ history: Array.from({ length: 50 }, (_, i) => h(`h${i}`)) });
    addFinds(e, 1, many('f', 25));
    const finds = [1, 2, 3, 10].map((level) => pageSeeds(e, level, NOW).filter((s) => s.hop > 0).length);
    expect(finds).toEqual([1, 1, 2, 3]);
  });

  it('never uses a source twice, nor one from a disliked channel', () => {
    const e = ex({ history: [h('a')], affinity: new Map([['c-bad', -1]]) });
    addFinds(e, 1, [v('bad'), v('ok')]);
    expect(pageSeeds(e, 5, NOW).map((s) => s.id).sort()).toEqual(['a', 'ok']);
    expect(pageSeeds(e, 6, NOW)).toEqual([]);
  });

  it('does not follow chains endlessly', () => {
    const e = ex();
    addFinds(e, 4, many('far', 25));
    expect(pageSeeds(e, 20, NOW)).toEqual([]);
  });

  it('reaches older interests further down', () => {
    const old = (level: number) => {
      let n = 0;
      for (let i = 0; i < 200; i++) {
        const e = ex({ history: [...Array.from({ length: 10 }, (_, k) => h(`new${k}`, 1)), ...Array.from({ length: 10 }, (_, k) => h(`old${k}`, 300))] });
        n += pageSeeds(e, level, NOW, () => ((i * 0.618) % 1)).filter((s) => s.id.startsWith('old')).length;
      }
      return n;
    };
    expect(old(8)).toBeGreaterThan(old(1) * 3);
  });

  it('never repeats a video and spreads over channels', () => {
    const e = ex({ shown: new Set(['x0']) });
    addFinds(e, 1, [...many('x', 15), ...Array.from({ length: 10 }, (_, i) => v(`s${i}`, 'same'))]);
    const first = takePage(e, 1);
    addFinds(e, 2, many('x', 25));
    const ids = [...first, ...takePage(e, 2)].map((i) => i.id);
    expect(ids).not.toContain('x0');
    expect(new Set(ids).size).toBe(ids.length);
    expect(first.slice(0, 10).filter((i) => i.channelId === 'same').length).toBeLessThanOrEqual(3);
  });

  it('prefers distant finds further down', () => {
    const top = (level: number) => {
      const e = ex();
      addFinds(e, 1, [v('near')]);
      addFinds(e, 3, [v('pad'), v('far')]);
      return takePage(e, level).map((i) => i.id).indexOf('far');
    };
    expect(top(6)).toBeLessThan(top(0));
  });
});
