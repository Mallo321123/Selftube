export interface Cue {
  start: number;
  text: string;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };

const clean = (line: string) =>
  line
    .replace(/<[^>]*>/g, '')
    .replace(/&[#\w]+;/g, (e) => ENTITIES[e] ?? e)
    .replace(/[​ \s]+/g, ' ')
    .trim();

function seconds(t: string): number {
  return t.split(':').reduce((a, n) => a * 60 + Number(n), 0);
}

/**
 * WebVTT → one entry per spoken line. YouTube's automatic captions "roll": every
 * line appears in several cues, which would otherwise show up as duplicates.
 */
export function parseTranscript(vtt: string): Cue[] {
  const rolling = vtt.includes('<c>');
  const out: Cue[] = [];
  let before: string[] = [];
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n(?=(?:\d+:)?\d+:\d+\.\d+ +-->)/)) {
    const m = block.match(/^((?:\d+:)?\d+:\d+\.\d+) +-->.*\n?/);
    if (!m) continue;
    let body = block.slice(m[0].length);
    // the block ends at the first really empty line (" " is part of rolling captions)
    const end = body.search(/(^|\n)(\n|$)/);
    if (end >= 0) body = body.slice(0, end);
    const lines = body.split('\n').map(clean).filter(Boolean);
    const fresh = rolling ? lines.filter((l) => !before.includes(l)) : lines;
    if (lines.length) before = lines;
    if (fresh.length) out.push({ start: seconds(m[1]), text: fresh.join(' ') });
  }
  return out;
}

export type Range = [from: number, to: number];

/** Finds a phrase, also across line breaks. Returns the highlighted ranges per cue and the number of hits. */
export function searchTranscript(cues: Cue[], query: string): { hits: number; ranges: Map<number, Range[]> } {
  const ranges = new Map<number, Range[]>();
  const fold = (s: string) => s.replace(/[A-ZÀ-ÖØ-Þ]/g, (c) => c.toLowerCase()); // keeps every offset
  const q = fold(query.trim().replace(/\s+/g, ' '));
  if (!q) return { hits: 0, ranges };
  const text = fold(cues.map((c) => c.text).join(' '));
  const offsets: number[] = [];
  let pos = 0;
  for (const c of cues) {
    offsets.push(pos);
    pos += c.text.length + 1;
  }
  let hits = 0;
  let cue = 0;
  for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
    hits++;
    while (cue + 1 < offsets.length && offsets[cue + 1] <= at) cue++;
    for (let i = cue; i < cues.length && offsets[i] < at + q.length; i++) {
      const from = Math.max(0, at - offsets[i]);
      const to = Math.min(cues[i].text.length, at + q.length - offsets[i]);
      if (to > from) ranges.set(i, [...(ranges.get(i) ?? []), [from, to]]);
    }
  }
  return { hits, ranges };
}

/** Index of the cue spoken at `time` (-1 before the first one). */
export function cueAt(cues: Cue[], time: number): number {
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= time + 0.05) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
