import { describe, expect, it } from 'vitest';
import { classify, cleanTitle, parseCsv, parseHistoryHtml, parseHistoryJson, parsePlaylistCsv, parseSubscriptionsCsv, parseTakeoutDate } from './parse.js';

describe('csv', () => {
  it('handles quotes, commas and CRLF', () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\r\n')).toEqual([
      ['a', 'b, c', 'd "e"'],
      ['1', '2', '3'],
    ]);
  });
});

describe('subscriptions', () => {
  it('parses english and german exports', () => {
    const en = 'Channel Id,Channel Url,Channel Title\nUCuAXFkgsw1L7xaCfnd5JJOw,http://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw,Rick Astley\n';
    const de = '﻿Kanal-ID,Kanal-URL,Kanaltitel\r\nUCXuqSBlHAE6Xw-yeJA0Tunw,http://www.youtube.com/channel/UCXuqSBlHAE6Xw-yeJA0Tunw,"Linus Tech Tips"\r\n';
    expect(parseSubscriptionsCsv(en)).toEqual([{ channelId: 'UCuAXFkgsw1L7xaCfnd5JJOw', name: 'Rick Astley' }]);
    expect(parseSubscriptionsCsv(de)).toEqual([{ channelId: 'UCXuqSBlHAE6Xw-yeJA0Tunw', name: 'Linus Tech Tips' }]);
    expect(classify('Takeout/YouTube und YouTube Music/Abos/Abos.csv', de).kind).toBe('subscriptions');
  });
});

describe('watch history json', () => {
  const json = JSON.stringify([
    {
      header: 'YouTube',
      title: 'Never Gonna Give You Up angesehen',
      titleUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      subtitles: [{ name: 'Rick Astley', url: 'https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw' }],
      time: '2026-11-30T20:15:00.123Z',
    },
    { header: 'YouTube', title: 'Watched https://www.youtube.com/watch?v=aaaaaaaaaaa', titleUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', time: '2026-11-29T10:00:00Z' },
    { header: 'YouTube', title: 'Watched Some ad', titleUrl: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', time: '2026-11-29T10:00:00Z', details: [{ name: 'From Google Ads' }] },
    { header: 'YouTube', title: 'Visited YouTube Music', time: '2026-11-29T10:00:00Z' },
  ]);

  it('extracts entries, strips localized prefixes, skips ads', () => {
    const r = parseHistoryJson(json);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ videoId: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', channelId: 'UCuAXFkgsw1L7xaCfnd5JJOw', channelName: 'Rick Astley' });
    expect(r[1].title).toBeUndefined();
  });

  it('is classified by file name hint', () => {
    expect(classify('Takeout/YouTube und YouTube Music/Verlauf/Wiedergabeverlauf.json', json).kind).toBe('history');
    expect(classify('Takeout/YouTube und YouTube Music/Verlauf/Suchverlauf.json', json).kind).toBe('skip');
  });
});

describe('watch history html', () => {
  const cell = (inner: string) => `<div class="outer-cell"><div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">${inner}</div></div>`;
  const html =
    cell('<a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Rick &amp; Roll</a>&nbsp;angesehen<br><a href="https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw">Rick Astley</a><br>05.12.2026, 22:00:00 MEZ<br>') +
    cell('Watched&nbsp;<a href="https://www.youtube.com/watch?v=jNQXAC9IVRw">Me at the zoo</a><br><a href="https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A">jawed</a><br>Dec 4, 2026, 9:05:01 PM CET<br>');

  it('parses entries and localized dates', () => {
    const r = parseHistoryHtml(html);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ videoId: 'dQw4w9WgXcQ', title: 'Rick & Roll', channelName: 'Rick Astley', time: '2026-12-05T21:00:00.000Z' });
    expect(r[1]).toMatchObject({ videoId: 'jNQXAC9IVRw', title: 'Me at the zoo', time: '2026-12-04T20:05:01.000Z' });
  });
});

describe('dates', () => {
  it('parses common takeout formats', () => {
    expect(parseTakeoutDate('5. Dez. 2026, 22:00:00 MEZ')).toBe('2026-12-05T21:00:00.000Z');
    expect(parseTakeoutDate('Jul 1, 2025, 12:30:00 AM GMT+02:00')).toBe('2025-06-30T22:30:00.000Z');
    expect(parseTakeoutDate('nonsense')).toBeUndefined();
  });
});

describe('playlists', () => {
  it('reads video ids and maps special playlists', () => {
    const csv = 'Video-ID,Zeitstempel der Erstellung des Playlist-Videos\ndQw4w9WgXcQ,2024-01-02T03:04:05+00:00\njNQXAC9IVRw,2024-01-03T03:04:05+00:00\n';
    const p = parsePlaylistCsv(csv, 'Takeout/YouTube/Playlists/Später ansehen-Videos.csv')!;
    expect(p.name).toBe('Später ansehen');
    expect(p.special).toBe('watch_later');
    expect(p.items.map((i) => i.videoId)).toEqual(['dQw4w9WgXcQ', 'jNQXAC9IVRw']);
    expect(parsePlaylistCsv(csv, 'playlists/Synthwave-videos.csv')!.name).toBe('Synthwave');
  });

  it('ignores the playlist metadata file', () => {
    const meta = 'Playlist-ID,Titel\nPLxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx,Synthwave\n';
    expect(classify('Takeout/YouTube/Playlists/playlists.csv', meta).kind).toBe('skip');
  });
});

describe('titles', () => {
  it('strips english prefix', () => expect(cleanTitle('Watched Foo bar')).toBe('Foo bar'));
});
