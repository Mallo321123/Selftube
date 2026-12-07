import { describe, expect, it } from 'vitest';
import { formatArgs, isPermanent, retryMinutes, typicalSize } from './store.js';
import { mergeDetails, pickCaptions } from './meta.js';
import { downloadName } from '../routes/archive.js';

describe('archive', () => {
  it('selects formats per quality', () => {
    expect(formatArgs('audio')).toEqual(['-f', 'ba[ext=m4a]/ba/b']);
    const v = formatArgs('720');
    expect(v).toContain('bv*+ba/b');
    expect(v[v.indexOf('-S') + 1]).toBe('res:720,vcodec:h264,acodec:aac');
    expect(v).toContain('--merge-output-format');
  });

  it('retries temporary errors only', () => {
    expect(isPermanent('[youtube] x: Private video. Sign in if you were granted access')).toBe(true);
    expect(isPermanent('[youtube] x: Video unavailable. This video has been removed by the uploader')).toBe(true);
    expect(isPermanent('[youtube] x: Sign in to confirm you’re not a bot')).toBe(false);
    expect(isPermanent('Video unavailable. This content isn’t available, try again later.')).toBe(false);
    expect(isPermanent('unable to download video data: HTTP Error 403: Forbidden')).toBe(false);
    expect([1, 2, 3, 4, 5].map(retryMinutes)).toEqual([1, 5, 20, 60, null]);
  });

  it('never estimates 0 bytes', () => {
    expect(typicalSize('1080', 600)).toBe(225_000_000);
    expect(typicalSize('audio', 0)).toBeGreaterThan(0);
  });

  it('falls back to the offline copy and fills gaps from it', () => {
    const c = (lang: string, auto: boolean, url: string) => ({ lang, auto, url, name: lang });
    const saved: any = { id: 'x', title: 'Alt', description: 'D', durationS: 60, chapters: [{ title: 'A', start: 0 }], captions: [c('de', false, 'local')], related: [] };
    expect(mergeDetails(null, saved)).toMatchObject({ title: 'Alt', offline: true });
    // deleted video: YouTube answers, but without a title
    expect(mergeDetails({ ...saved, title: '' }, saved)).toMatchObject({ title: 'Alt', offline: true });
    // bot check: title only
    const m = mergeDetails({ ...saved, title: 'Neu', description: '', durationS: 0, chapters: [], captions: [] }, saved);
    expect(m).toMatchObject({ title: 'Neu', description: 'D', durationS: 60, captions: saved.captions });
    expect(m.offline).toBeUndefined();
    const both = mergeDetails({ ...saved, captions: [c('de', false, 'yt'), c('fr', false, 'yt')] }, saved);
    expect(both.captions.map((x) => x.url)).toEqual(['local', 'yt']);
  });

  it('prefers German, English and manual captions', () => {
    const c = (lang: string, auto = false) => ({ lang, auto, url: '', name: lang });
    expect(pickCaptions([c('fr'), c('en', true), c('de')]).map((x) => x.lang)).toEqual(['de', 'en', 'fr']);
  });

  it('builds safe download file names', () => {
    expect(downloadName('Teil 1/2: "Test" <neu>?', 'abcdefghijk', '1080', 'mp4')).toBe('Teil 1-2- -Test- -neu- (1080p).mp4');
    expect(downloadName(null, 'abcdefghijk', 'audio', 'm4a')).toBe('abcdefghijk.m4a');
    expect(downloadName('Ärger   mit\tTabs', 'x', 'audio', 'm4a')).toBe('Ärger mit-Tabs.m4a');
  });
});
