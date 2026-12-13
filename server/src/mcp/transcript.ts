const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };

const clean = (line: string) =>
  line
    .replace(/<[^>]*>/g, '')
    .replace(/&[#\w]+;/g, (e) => ENTITIES[e] ?? e)
    .replace(/\s+/g, ' ')
    .trim();

const seconds = (t: string) => t.split(':').reduce((a, n) => a * 60 + Number(n), 0);

export function clock(s: number): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const t = Math.max(0, Math.floor(s));
  return t >= 3600 ? `${Math.floor(t / 3600)}:${p(Math.floor((t % 3600) / 60))}:${p(t % 60)}` : `${Math.floor(t / 60)}:${p(t % 60)}`;
}

/** WebVTT as readable text: paragraphs of about 30 s with their start time. */
export function transcriptText(vtt: string, from = 0, to = Infinity): string {
  const out: { start: number; text: string[] }[] = [];
  let before: string[] = [];
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n(?=(?:\d+:)?\d+:\d+\.\d+ +-->)/)) {
    const m = block.match(/^((?:\d+:)?\d+:\d+\.\d+) +-->.*\n?/);
    if (!m) continue;
    const lines = block.slice(m[0].length).split('\n').map(clean).filter(Boolean);
    // automatic captions "roll": a line is repeated in the following cue
    const fresh = lines.filter((l) => !before.includes(l));
    if (lines.length) before = lines;
    const start = seconds(m[1]);
    if (!fresh.length || start < from || start > to) continue;
    const last = out.at(-1);
    if (last && start - last.start < 30) last.text.push(...fresh);
    else out.push({ start, text: fresh });
  }
  return out.map((p) => `[${clock(p.start)}] ${p.text.join(' ')}`).join('\n');
}
