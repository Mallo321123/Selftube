import { describe, expect, it } from 'vitest';
import { formatTitle, pickBranding } from './community.js';

describe('DeArrow', () => {
  it('uses the best non-downvoted submission', () => {
    const b = pickBranding({
      titles: [
        { title: 'Bad', original: false, votes: -1, locked: false },
        { title: 'How the >GPU really works', original: false, votes: 2, locked: false },
      ],
      thumbnails: [{ timestamp: 12.5, original: false, votes: 0, locked: false }],
    });
    expect(b).toEqual({ title: 'How the GPU really works', thumbTime: 12.5 });
  });

  it('keeps the original when the community says so', () => {
    expect(pickBranding({ titles: [{ title: 'x', original: true, votes: 5, locked: false }], thumbnails: [{ timestamp: null, original: true, votes: 3, locked: false }] })).toEqual({});
    expect(pickBranding(undefined)).toEqual({});
  });

  it('a locked entry wins even with negative votes', () => {
    expect(pickBranding({ titles: [{ title: 'Locked', original: false, votes: -2, locked: true }] }).title).toBe('Locked');
  });

  it('strips the casing markers', () => {
    expect(formatTitle('>iPhone vs >USB-C')).toBe('iPhone vs USB-C');
    expect(formatTitle('3 > 2')).toBe('3 > 2');
  });
});
