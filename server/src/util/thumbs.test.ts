import { describe, expect, it } from 'vitest';
import { letterAvatarSvg, nearestAutoFrame, parseThumb, thumbFallbacks, thumbUrl } from './thumbs.js';

describe('parseThumb', () => {
  it('accepts plain video thumbnails', () => {
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hqdefault.jpg')).toEqual({ host: 'i.ytimg.com', id: 'dQw4w9WgXcQ', name: 'hqdefault', query: '' });
    expect(parseThumb('i9.ytimg.com', '/vi/dQw4w9WgXcQ/oardefault.jpg')?.name).toBe('oardefault');
  });

  it("accepts YouTube's signed thumbnail URLs", () => {
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hq720.jpg?sqp=-oaymwEc&rs=AOn4CLD')?.query).toBe('sqp=-oaymwEc&rs=AOn4CLD');
  });

  it('accepts test and live variants', () => {
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hqdefault_custom_3.jpg?sqp=-oaymwEc&rs=AOn4CLD')?.name).toBe('hqdefault_custom_3');
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hq720_live.jpg')?.name).toBe('hq720_live');
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hqdefault_other.jpg')).toBeNull();
  });

  it('rejects everything else', () => {
    expect(parseThumb('yt3.ggpht.com', '/vi/dQw4w9WgXcQ/hqdefault.jpg')).toBeNull(); // avatars stay private
    expect(parseThumb('i.ytimg.com', '/sb/dQw4w9WgXcQ/storyboard3_L0/default.jpg')).toBeNull();
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/../../x.jpg')).toBeNull();
    expect(parseThumb('i.ytimg.com', '/vi/short/hqdefault.jpg')).toBeNull();
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hqdefault.jpg?url=https://evil')).toBeNull();
    expect(parseThumb('lh3.googleusercontent.com', '/abc.jpg')).toBeNull();
  });
});

describe('fallbacks', () => {
  it('always ends at a size every video has', () => {
    expect(thumbFallbacks('maxresdefault')).toEqual(['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault']);
    expect(thumbFallbacks('oardefault')).toEqual(['oardefault', 'hqdefault', 'mqdefault']);
    expect(thumbFallbacks('hqdefault_custom_3')).toEqual(['hqdefault_custom_3', 'hqdefault', 'mqdefault']);
  });

  it('keeps the signature only on the requested size', () => {
    const t = parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hq720.jpg?sqp=a&rs=b')!;
    expect(thumbUrl(t, 'hq720')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg?sqp=a&rs=b');
    expect(thumbUrl(t, 'hqdefault')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  });
});

describe('letterAvatarSvg', () => {
  it('renders the initial and escapes markup', () => {
    expect(letterAvatarSvg('@linus')).toContain('>L</text>');
    expect(letterAvatarSvg('<script>')).toContain('>&lt;</text>');
    expect(letterAvatarSvg(null)).toContain('>?</text>');
  });
});

describe('nearestAutoFrame', () => {
  it('maps the time to hq1/hq2/hq3', () => {
    expect(nearestAutoFrame(10, 100)).toBe('hq1');
    expect(nearestAutoFrame(50, 100)).toBe('hq2');
    expect(nearestAutoFrame(90, 100)).toBe('hq3');
    expect(nearestAutoFrame(90, undefined)).toBe('hq2');
    expect(parseThumb('i.ytimg.com', '/vi/dQw4w9WgXcQ/hq3.jpg')?.name).toBe('hq3');
  });
});
