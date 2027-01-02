import { describe, expect, it } from 'vitest';
import { normalizeSettings } from '../settings.js';
import { chooseAudio, chooseHlsAudio, kindFromXtags, type AudioKind } from './audio.js';
import { buildDashManifest } from './streams.js';

const t = (lang: string, kind: AudioKind = 'dub') => ({ lang, kind });
const pick = (tracks: { lang?: string; kind?: AudioKind }[], languages: string[], dubLang: string) => chooseAudio(tracks, { languages, dubLang });

describe('audio track', () => {
  const english = [t('de'), t('fr'), t('en', 'original')];

  it('plays the original in a language the user knows', () => {
    expect(pick(english, ['de', 'en'], 'de')?.lang).toBe('en');
    expect(pick([t('de'), t('en-US', 'original')], ['en'], 'de')?.lang).toBe('en-US');
  });
  it('plays the dub for all other languages', () => {
    expect(pick([t('en'), t('de'), t('ja', 'original')], ['de', 'en'], 'de')?.lang).toBe('de');
    expect(pick([t('en'), t('de'), t('ja', 'original')], ['de', 'en'], 'en')?.lang).toBe('en');
  });
  it('keeps the original without a matching dub or when dubs are off', () => {
    expect(pick([t('en'), t('ja', 'original')], ['de'], 'de')?.lang).toBe('ja');
    expect(pick(english, [], 'original')?.lang).toBe('en');
  });
  it('prefers a human dub and ignores audio descriptions', () => {
    const r = pick([t('de', 'other'), t('de', 'auto-dub'), t('de', 'dub'), t('ja', 'original')], ['en'], 'de');
    expect(r).toEqual(t('de', 'dub'));
  });
  it('copes with missing information', () => {
    expect(pick([], ['de'], 'de')).toBeUndefined();
    expect(pick([{}], ['de'], 'de')).toEqual({});
    expect(pick([{ lang: 'fr' }, { lang: 'en' }], ['en'], 'original')?.lang).toBe('en');
  });

  it('reads the kind from xtags', () => {
    expect(kindFromXtags('ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJlbg')).toBe('original');
    expect(kindFromXtags('Cg8KBWFjb250EgZkdWJiZWQKCgoEbGFuZxICZGU')).toBe('dub');
    expect(kindFromXtags(undefined)).toBeUndefined();
  });

  it('marks one default per group in HLS', () => {
    const m = (g: string, lang: string, x: string) => `#EXT-X-MEDIA:URI="u",TYPE=AUDIO,GROUP-ID="${g}",LANGUAGE="${lang}",NAME="n",YT-EXT-XTAGS="${x}",DEFAULT=NO,AUTOSELECT=YES`;
    const de = 'Cg8KBWFjb250EgZkdWJiZWQKCgoEbGFuZxICZGU';
    const en = 'ChEKBWFjb250EghvcmlnaW5hbAoKCgRsYW5nEgJlbg';
    const out = chooseHlsAudio(['#EXTM3U', m('1', 'de', de), m('1', 'en', en), m('2', 'de', de), m('2', 'en', en), 'x.m3u8'].join('\n'), { languages: ['en'], dubLang: 'de' }).split('\n');
    expect(out.filter((l) => l.includes('DEFAULT=YES,AUTOSELECT=YES')).map((l) => l.match(/LANGUAGE="(..)"/)![1])).toEqual(['en', 'en']);
    expect(out.filter((l) => l.includes('DEFAULT=NO,AUTOSELECT=NO'))).toHaveLength(2);
    expect(out.at(-1)).toBe('x.m3u8');
  });

  it('marks the chosen track as main in DASH', () => {
    const a = (audioLang: string, audioKind: AudioKind): any => ({ itag: 140, url: `https://r.googlevideo.com/${audioLang}`, mime: 'audio/mp4', codecs: 'mp4a.40.2', bitrate: 1, hasVideo: false, hasAudio: true, audioLang, audioKind, initRange: { start: 0, end: 1 }, indexRange: { start: 2, end: 3 } });
    const r: any = { source: 't', durationS: 1, isLive: false, progressive: [], expiresAt: 0, adaptive: [a('de', 'dub'), a('de', 'other'), a('en', 'original')] };
    const mains = (pref: any) => [...buildDashManifest(r, pref).matchAll(/lang="(..)"><Role [^>]*value="main"/g)].map((m) => m[1]);
    expect(mains({ languages: ['en'], dubLang: 'de' })).toEqual(['en']);
    expect(mains({ languages: ['fr'], dubLang: 'de' })).toEqual(['de']);
    const ids = [...buildDashManifest(r, { languages: [], dubLang: 'de' }).matchAll(/Representation id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(3);
  });

  it('keeps the meaning of the former setting', () => {
    expect(normalizeSettings({ player: { audioLang: 'de' } }).player).toMatchObject({ languages: ['de'], dubLang: 'de' });
    expect(normalizeSettings({ player: { audioLang: 'original' } }).player).toMatchObject({ languages: ['de', 'en'], dubLang: 'original' });
    expect(normalizeSettings({ player: { audioLang: 'de', languages: ['en'], dubLang: 'fr' } }).player).toMatchObject({ languages: ['en'], dubLang: 'fr' });
  });
});
