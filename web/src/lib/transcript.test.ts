import { describe, expect, it } from 'vitest';
import { cueAt, parseTranscript, searchTranscript } from './transcript';

const MANUAL = `WEBVTT
Kind: captions
Language: de

00:00:00.000 --> 00:00:05.067
Also hier sind wir
vor den <i>Elefanten</i>.

00:00:05.067 --> 00:00:12.467
Salz &amp; Pfeffer

01:02:03.500 --> 01:02:04.000
Salz &amp; Pfeffer
`;

const ROLLING = `WEBVTT
Kind: captions
Language: en

00:00:04.280 --> 00:00:06.830 align:start position:0%
 
This<00:00:04.760><c> is</c><00:00:04.960><c> a</c><00:00:05.000><c> three.</c>

00:00:06.830 --> 00:00:06.840 align:start position:0%
This is a three.
 

00:00:06.840 --> 00:00:08.350 align:start position:0%
This is a three.
and<00:00:07.040><c> rendered</c>

00:00:08.350 --> 00:00:08.360 align:start position:0%
and rendered
 
`;

describe('transcript', () => {
  it('parses manual captions', () => {
    expect(parseTranscript(MANUAL)).toEqual([
      { start: 0, text: 'Also hier sind wir vor den Elefanten.' },
      { start: 5.067, text: 'Salz & Pfeffer' },
      { start: 3723.5, text: 'Salz & Pfeffer' }, // repeated on purpose, not rolling
    ]);
  });

  it('removes the duplicates of rolling automatic captions', () => {
    expect(parseTranscript(ROLLING)).toEqual([
      { start: 4.28, text: 'This is a three.' },
      { start: 6.84, text: 'and rendered' },
    ]);
  });

  it('finds phrases across cues, ignoring case', () => {
    const cues = parseTranscript(ROLLING);
    const r = searchTranscript(cues, '  THREE.  and ');
    expect(r.hits).toBe(1);
    expect([...r.ranges]).toEqual([
      [0, [[10, 16]]],
      [1, [[0, 3]]],
    ]);
    expect(searchTranscript(cues, '').hits).toBe(0);
    expect(searchTranscript(parseTranscript(MANUAL), 'salz').hits).toBe(2);
    expect(searchTranscript([{ start: 0, text: 'ÄRGER' }], 'ärger').ranges.get(0)).toEqual([[0, 5]]);
  });

  it('finds the current cue', () => {
    const cues = [{ start: 1, text: 'a' }, { start: 5, text: 'b' }];
    expect([0, 1, 4.9, 5, 99].map((t) => cueAt(cues, t))).toEqual([-1, 0, 0, 1, 1]);
  });
});
