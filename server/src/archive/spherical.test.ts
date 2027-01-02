import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseProjection } from '../yt/projection.js';
import { addProjection, fileProjection, pickFormats, projectionBoxes, readMoov, writeProjection } from './spherical.js';

const fixture = (name: string) => readFileSync(new URL(`../yt/fixtures/${name}.init`, import.meta.url));

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
}
const u32 = (...n: number[]) => Buffer.concat(n.map((v) => Buffer.from([v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255])));

/** a minimal non-fragmented MP4 header like ffmpeg writes it */
function flatMoov(offsets: number[]): Buffer {
  const hdlr = box('hdlr', u32(0, 0), Buffer.from('vide'), Buffer.alloc(13));
  const entry = box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1, 2, 3])));
  const stsd = box('stsd', u32(0, 1), entry);
  const stco = box('stco', u32(0, offsets.length, ...offsets));
  return box('moov', box('trak', box('mdia', hdlr, box('minf', box('stbl', stsd, stco)))));
}
const stcoOf = (moov: Buffer) => {
  const i = moov.indexOf('stco');
  const n = moov.readUInt32BE(i + 8);
  return Array.from({ length: n }, (_, k) => moov.readUInt32BE(i + 12 + 4 * k));
};

describe('projection boxes', () => {
  const extra = projectionBoxes(fixture('vr180-mesh'))!;

  it('takes st3d and sv3d from YouTube’s header', () => {
    expect(extra.toString('latin1', 4, 8)).toBe('st3d');
    expect(extra.includes('sv3d')).toBe(true);
    expect(projectionBoxes(flatMoov([]))).toBeNull();
  });

  it('puts them into a file without projection', () => {
    const moov = flatMoov([100, 5000]);
    const out = addProjection(moov, extra, true)!;
    expect(out.readUInt32BE(0)).toBe(out.length);
    expect(stcoOf(out)).toEqual([100 + extra.length, 5000 + extra.length]);
    expect(parseProjection(out)).toEqual(parseProjection(fixture('vr180-mesh')));
    expect(addProjection(out, extra, true)).toBeNull(); // only once
    expect(stcoOf(addProjection(moov, extra, false)!)).toEqual([100, 5000]);
  });
});

describe('writeProjection', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sphere-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const extra = projectionBoxes(fixture('360-mesh'))!;
  const ftyp = box('ftyp', Buffer.from('isom'), u32(0));
  const data = box('mdat', Buffer.from('frames'.repeat(1000)));

  it('works with the header in front (offsets move)', async () => {
    const moovLength = flatMoov([0]).length;
    const real = flatMoov([ftyp.length + moovLength + 8]); // first frame right after the mdat header
    const file = path.join(dir, 'front.mp4');
    writeFileSync(file, Buffer.concat([ftyp, real, data]));
    expect(await writeProjection(file, extra)).toBe(true);
    const buf = readFileSync(file);
    const m = (await readMoov(file))!;
    const off = stcoOf(m.moov)[0];
    expect(buf.toString('latin1', off, off + 6)).toBe('frames'); // still points at the media data
    expect(await fileProjection(file)).not.toBeNull();
    expect(await writeProjection(file, extra)).toBe(false);
  });

  it('works with the header at the end', async () => {
    const file = path.join(dir, 'end.mp4');
    writeFileSync(file, Buffer.concat([ftyp, data, flatMoov([ftyp.length + 8])]));
    expect(await writeProjection(file, extra)).toBe(true);
    const buf = readFileSync(file);
    expect(buf.subarray(0, ftyp.length + data.length)).toEqual(Buffer.concat([ftyp, data]));
    expect(stcoOf((await readMoov(file))!.moov)).toEqual([ftyp.length + 8]);
    expect(await fileProjection(file)).not.toBeNull();
  });
});

describe('pickFormats', () => {
  const v = (itag: number, height: number, codecs: string, mime = 'video/mp4') => ({ itag, url: `v${itag}`, mime, codecs, bitrate: height * 1000, height, hasVideo: true, hasAudio: false, spherical: true });
  const a = (itag: number, bitrate: number, lang?: string, def?: boolean) => ({ itag, url: `a${itag}`, mime: 'audio/mp4', codecs: 'mp4a.40.2', bitrate, hasVideo: false, hasAudio: true, audioLang: lang, audioKind: def ? ('original' as const) : def === false ? ('dub' as const) : undefined });
  const adaptive = [v(137, 1080, 'avc1.640028'), v(399, 1080, 'av01.0.08M.08'), v(401, 2160, 'av01.0.12M.08'), v(313, 2160, 'vp9', 'video/webm'), v(571, 3840, 'av01.0.16M.08'), a(140, 128_000, 'de'), a(141, 256_000, 'en', true)];

  it('takes the best MP4 up to the limit, H.264 first, and the original audio', () => {
    expect(pickFormats({ adaptive }, 1080)).toMatchObject({ video: { itag: 137 }, audio: { itag: 141 } });
    expect(pickFormats({ adaptive }, 2160)!.video.itag).toBe(401);
    expect(pickFormats({ adaptive }, 4320)!.video.itag).toBe(571);
    expect(pickFormats({ adaptive }, 144)!.video.itag).toBe(137); // nothing small enough: the smallest
    expect(pickFormats({ adaptive: adaptive.filter((f) => f.hasVideo) }, 1080)).toBeNull();
  });
});

describe('onlySpherical', () => {
  it('drops the flat video formats of a 360° video', async () => {
    const { onlySpherical } = await import('../yt/streams.js');
    const f = (itag: number, hasVideo: boolean, spherical?: boolean) => ({ itag, url: '', mime: hasVideo ? 'video/mp4' : 'audio/mp4', codecs: '', bitrate: 1, hasVideo, hasAudio: !hasVideo, spherical });
    const r = { source: 'yt-dlp (DASH)', durationS: 1, isLive: false, adaptive: [f(136, true), f(401, true, true), f(140, false)], progressive: [], expiresAt: 0 };
    const out = onlySpherical(r);
    expect(out.spherical).toBe(true);
    expect(out.adaptive.map((x) => x.itag)).toEqual([401, 140]);
    const flat = { ...r, adaptive: [f(136, true), f(140, false)] };
    expect(onlySpherical(flat)).toBe(flat);
  });
});
