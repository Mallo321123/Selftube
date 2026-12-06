import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isSqlite, parseAppJson, parseFreeTube, parseNewPipeDb, parseOpml } from './apps.js';

const CH = 'UCXuqSBlHAE6Xw-yeJA0Tunw';
const CH2 = 'UC9-y-6csu5WGm29I7JiwpnA';

describe('app imports', () => {
  it('NewPipe subscriptions JSON', () => {
    const b = parseAppJson(JSON.stringify({ app_version: '0.27.6', subscriptions: [{ service_id: 0, url: `https://www.youtube.com/channel/${CH}`, name: 'LTT' }, { service_id: 1, url: 'https://soundcloud.com/x', name: 'sc' }] }))!;
    expect(b.source).toBe('NewPipe');
    expect(b.subs).toEqual([{ channelId: CH, name: 'LTT' }]);
  });

  it('Invidious JSON keeps the history order', () => {
    const b = parseAppJson(JSON.stringify({ subscriptions: [CH], watch_history: ['dQw4w9WgXcQ', 'aaaaaaaaaaa'], playlists: [{ title: 'Mix', videos: ['bbbbbbbbbbb'] }] }))!;
    expect(b.source).toBe('Invidious');
    expect(b.subs).toHaveLength(1);
    expect(b.history.map((h) => h.videoId)).toEqual(['dQw4w9WgXcQ', 'aaaaaaaaaaa']);
    expect(b.history[0].time > b.history[1].time).toBe(true);
    expect(b.playlists[0]).toMatchObject({ name: 'Mix', source: 'invidious' });
  });

  it('round-trips the Selftube export', () => {
    const b = parseAppJson(
      JSON.stringify({
        format: 'selftube',
        subscriptions: [{ channelId: CH, name: 'LTT' }],
        blockedChannels: [{ channelId: CH2, name: 'X' }],
        history: [{ videoId: 'dQw4w9WgXcQ', watchedAt: '2026-01-01T00:00:00.000Z', watchCount: 3, position: 42, duration: 212 }],
        playlists: [{ title: 'Mag ich', special: 'liked', items: [{ videoId: 'dQw4w9WgXcQ' }] }],
      }),
    )!;
    expect(b.history[0]).toMatchObject({ count: 3, position: 42, duration: 212 });
    expect(b.blocked).toEqual([{ channelId: CH2, name: 'X' }]);
    expect(b.playlists[0].special).toBe('liked');
  });

  it('ignores Takeout JSON', () => {
    expect(parseAppJson(JSON.stringify([{ header: 'YouTube', title: 'x' }]))).toBeNull();
  });

  it('FreeTube NeDB files', () => {
    const subs = [JSON.stringify({ _id: 'allChannels', name: 'All Channels', subscriptions: [{ id: CH, name: 'LTT' }] }), JSON.stringify({ _id: 'p2', name: 'Tech', subscriptions: [{ id: CH, name: 'LTT' }] })].join('\n');
    expect(parseFreeTube(subs)!.subs).toEqual([{ channelId: CH, name: 'LTT' }]);

    const hist = JSON.stringify({ _id: 'h1', videoId: 'dQw4w9WgXcQ', title: 'Never', author: 'Rick', authorId: CH2, lengthSeconds: 212, watchProgress: 100.5, timeWatched: 1767225600000 });
    expect(parseFreeTube(hist)!.history[0]).toMatchObject({ videoId: 'dQw4w9WgXcQ', position: 100.5, duration: 212, channelId: CH2, time: '2026-01-01T00:00:00.000Z' });

    const pl = JSON.stringify({ _id: 'favorites', playlistName: 'Favorites', videos: [{ videoId: 'dQw4w9WgXcQ', title: 'Never', timeAdded: 1767225600000 }] });
    expect(parseFreeTube(pl)!.playlists[0]).toMatchObject({ name: 'Favorites', source: 'freetube' });
    expect(parseFreeTube('not nedb')).toBeNull();
  });

  it('OPML', () => {
    const b = parseOpml(`<?xml version="1.0"?><opml version="1.1"><body><outline text="YT"><outline text="LTT" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${CH}"/></outline></body></opml>`)!;
    expect(b.subs).toEqual([{ channelId: CH, name: 'LTT' }]);
  });

  it('NewPipe database', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'np-'));
    const file = path.join(dir, 'newpipe.db');
    try {
      const db = new DatabaseSync(file);
      db.exec(`
        CREATE TABLE subscriptions (uid INTEGER PRIMARY KEY, service_id INTEGER, url TEXT, name TEXT);
        CREATE TABLE streams (uid INTEGER PRIMARY KEY, service_id INTEGER, url TEXT, title TEXT, duration INTEGER, uploader TEXT, uploader_url TEXT);
        CREATE TABLE stream_history (stream_id INTEGER, access_date INTEGER, repeat_count INTEGER);
        CREATE TABLE stream_state (stream_id INTEGER, progress_time INTEGER);
        CREATE TABLE playlists (uid INTEGER PRIMARY KEY, name TEXT);
        CREATE TABLE playlist_stream_join (playlist_id INTEGER, stream_id INTEGER, join_index INTEGER);
        INSERT INTO subscriptions VALUES (1, 0, 'https://www.youtube.com/channel/${CH}', 'LTT');
        INSERT INTO streams VALUES (1, 0, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'Never', 212, 'Rick', 'https://www.youtube.com/channel/${CH2}');
        INSERT INTO stream_history VALUES (1, 1767225600000, 2), (1, 1767312000000, 1);
        INSERT INTO stream_state VALUES (1, 60000);
        INSERT INTO playlists VALUES (1, 'Musik');
        INSERT INTO playlist_stream_join VALUES (1, 1, 0);`);
      db.close();
      expect(isSqlite(readFileSync(file))).toBe(true);
      const b = parseNewPipeDb(file);
      expect(b.subs).toEqual([{ channelId: CH, name: 'LTT' }]);
      expect(b.history[0]).toMatchObject({ videoId: 'dQw4w9WgXcQ', count: 3, position: 60, duration: 212, channelId: CH2, time: '2026-01-02T00:00:00.000Z' });
      expect(b.playlists[0]).toMatchObject({ name: 'Musik', items: [{ videoId: 'dQw4w9WgXcQ' }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
