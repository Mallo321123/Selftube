import { describe, expect, it } from 'vitest';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { buildDashManifest, parseMp4Ranges, probe, realSegmentPath, rewriteHls } from './streams.js';

function box(type: string, payload: number): Uint8Array {
  const b = new Uint8Array(8 + payload);
  new DataView(b.buffer).setUint32(0, 8 + payload);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  return b;
}
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};

describe('parseMp4Ranges', () => {
  it('finds init (ftyp+moov) and sidx ranges', () => {
    const buf = concat(box('ftyp', 16), box('moov', 600), box('sidx', 100), box('moof', 10));
    expect(parseMp4Ranges(buf)).toEqual({ init: { start: 0, end: 24 + 608 - 1 }, index: { start: 632, end: 632 + 108 - 1 } });
  });
  it('returns null for non-indexed files', () => {
    expect(parseMp4Ranges(concat(box('ftyp', 16), box('moov', 20), box('mdat', 50)))).toBeNull();
  });
});

describe('manifests', () => {
  it('builds a DASH manifest with proxied, escaped URLs', () => {
    const mpd = buildDashManifest({
      source: 'test',
      durationS: 100,
      isLive: false,
      progressive: [],
      expiresAt: 0,
      adaptive: [
        { itag: 137, url: 'https://rr1---sn-x.googlevideo.com/videoplayback?a=1&b=2', mime: 'video/mp4', codecs: 'avc1.640028', bitrate: 1000, width: 1920, height: 1080, hasVideo: true, hasAudio: false, initRange: { start: 0, end: 10 }, indexRange: { start: 11, end: 20 } },
        { itag: 140, url: 'https://rr1---sn-x.googlevideo.com/videoplayback?a=3', mime: 'audio/mp4', codecs: 'mp4a.40.2', bitrate: 128, hasVideo: false, hasAudio: true, initRange: { start: 0, end: 10 }, indexRange: { start: 11, end: 20 } },
      ],
    }, { languages: ['de'], dubLang: 'original' });
    expect(mpd).toContain('<BaseURL>/vp/rr1---sn-x.googlevideo.com/videoplayback?a=1&amp;b=2</BaseURL>');
    expect(mpd).toContain('indexRange="11-20"');
    expect(mpd.match(/<AdaptationSet/g)).toHaveLength(2);
  });
  it('rewrites HLS playlist URLs', () => {
    const out = rewriteHls('#EXTM3U\n#EXT-X-MAP:URI="https://a.googlevideo.com/init"\nhttps://b.googlevideo.com/seg/1.ts\n');
    expect(out).toContain('URI="/vp/a.googlevideo.com/init"');
    expect(out).toContain('\n/vp/b.googlevideo.com/seg/1.ts');
  });
});

describe('HLS segments', () => {
  const seg = 'https://a.googlevideo.com/videoplayback/id/1/file/seg.ts';
  const line = (body: string) => rewriteHls(body).split('\n').at(-1)!;
  it('names MP4 segments as such and finds the way back', () => {
    const out = line(`#EXTM3U\n#EXT-X-MAP:URI="https://a.googlevideo.com/init"\n${seg}`);
    expect(out).toBe('/vp/a.googlevideo.com/videoplayback/id/1/file/seg.ts.mp4');
    expect(realSegmentPath(out)).toBe('/vp/a.googlevideo.com/videoplayback/id/1/file/seg.ts');
    expect(realSegmentPath('/x/file/seg.ts.mp4?a=1')).toBe('/x/file/seg.ts?a=1');
  });
  it('names AAC segments as such', () => {
    const out = line('#EXTM3U\nhttps://a.googlevideo.com/videoplayback/itag/234/file/seg.ts');
    expect(out).toBe('/vp/a.googlevideo.com/videoplayback/itag/234/file/seg.ts.aac');
    expect(realSegmentPath(out)).toBe('/vp/a.googlevideo.com/videoplayback/itag/234/file/seg.ts');
  });
  it('leaves real TS segments alone', () => {
    expect(line(`#EXTM3U\n${seg}`)).toBe('/vp/a.googlevideo.com/videoplayback/id/1/file/seg.ts');
    expect(realSegmentPath('/x/file/seg.ts')).toBe('/x/file/seg.ts');
  });
});

describe('probe', () => {
  const run = async (location: string, status: number) => {
    const before = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    agent.get('https://a.googlevideo.com').intercept({ path: '/v' }).reply(302, '', { headers: { location } });
    agent.get('https://b.googlevideo.com').intercept({ path: '/v' }).reply(status, 'x');
    try {
      return await probe('https://a.googlevideo.com/v');
    } finally {
      setGlobalDispatcher(before);
      await agent.close();
    }
  };
  it('follows redirects between video servers', async () => expect(await run('https://b.googlevideo.com/v', 206)).toBe(true));
  it('still rejects a 403 behind a redirect', async () => expect(await run('https://b.googlevideo.com/v', 403)).toBe(false));
  it('does not follow redirects to other hosts', async () => expect(await run('https://evilgooglevideo.com/v', 206)).toBe(false));
});
