import { describe, expect, it } from 'vitest';
import { cachedDecodingInfo } from './capabilities';

const video = (height: number, bitrate: number, contentType = 'video/mp4; codecs="avc1.640028"') => ({ contentType, width: (height * 16) / 9, height, bitrate, framerate: 30 });
const audio = (bitrate: number, contentType = 'audio/mp4; codecs="mp4a.40.2"') => ({ contentType, bitrate, channels: '2', samplerate: 44100 });

function setup(unsupported = '') {
  const asked: string[] = [];
  const info = cachedDecodingInfo(async (c) => {
    const type = (c.video ?? c.audio)!.contentType;
    asked.push(type);
    return { supported: !unsupported || !type.includes(unsupported), smooth: true, powerEfficient: !c.video } as MediaCapabilitiesDecodingInfo;
  });
  return { asked, info };
}

describe('cachedDecodingInfo', () => {
  it('asks once per video size and audio codec, not per combination', async () => {
    const { asked, info } = setup();
    const all = [];
    for (const h of [1080, 720, 360]) for (let lang = 0; lang < 20; lang++) all.push(info({ type: 'media-source', video: video(h, 1_000_000 + lang), audio: audio(129_000 + lang) }));
    const results = await Promise.all(all);
    expect(asked).toHaveLength(4);
    expect(results.every((r) => r.supported && r.smooth && !r.powerEfficient)).toBe(true);
  });

  it('is unsupported as soon as one half is', async () => {
    const { info } = setup('opus');
    const v = video(720, 1_000_000);
    expect((await info({ type: 'media-source', video: v, audio: audio(1, 'audio/webm; codecs="opus"') })).supported).toBe(false);
    expect((await info({ type: 'media-source', video: v, audio: audio(1) })).supported).toBe(true);
  });

  it('asks again after an error', async () => {
    let n = 0;
    const info = cachedDecodingInfo(async () => {
      if (!n++) throw new Error('busy');
      return { supported: true, smooth: true, powerEfficient: true } as MediaCapabilitiesDecodingInfo;
    });
    const c = { type: 'media-source' as const, audio: audio(1) };
    await expect(info(c)).rejects.toThrow('busy');
    expect((await info(c)).supported).toBe(true);
  });
});
