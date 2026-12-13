import { describe, expect, it } from 'vitest';
import { fetchThreads, threadOf } from './comments.js';
import { classify, commentText, parseCommentsCsv } from './import/parse.js';

const ytError = (ytStatus: number, reason: string) => Object.assign(new Error(reason), { ytStatus, reason });

describe('fetchThreads', () => {
  const api = (gone: string[], calls: string[][]) => async (path: string) => {
    const ids = decodeURIComponent(path.split('&id=')[1]).split(',');
    calls.push(ids);
    if (ids.some((i) => gone.includes(i))) throw ytError(404, 'commentThreadNotFound');
    return { items: ids.map((id) => ({ id })) };
  };

  it('finds the deleted threads without losing the others', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `t${i}`);
    const calls: string[][] = [];
    const res = await fetchThreads(api(['t7', 't31'], calls), ids);
    expect([...res].filter(([, t]) => !t).map(([id]) => id)).toEqual(['t7', 't31']);
    expect(res.size).toBe(50);
    expect(calls.length).toBeLessThan(30);
  });

  it('counts silently missing threads as gone', async () => {
    const res = await fetchThreads(async () => ({ items: [{ id: 'a' }] }), ['a', 'b']);
    expect(res.get('b')).toBeNull();
  });

  it('stops when the quota is used up', async () => {
    let n = 0;
    await expect(fetchThreads(async () => (n++, Promise.reject(ytError(403, 'quotaExceeded'))), ['a', 'b'])).rejects.toThrow('quota');
    expect(n).toBe(1);
  });
});

it('knows the thread of a reply', () => {
  expect(threadOf('UgxAAA.9bbb')).toBe('UgxAAA');
  expect(threadOf('UgxAAA')).toBe('UgxAAA');
});

describe('Takeout comments', () => {
  const top = 'UgxqB4bGq0wXyZabcde4AaABAg';
  const reply = `${top}.9aBcDeFgHiJ9kLmNoPqRsT`;
  const me = 'UCabcdefghijklmnopqrstuv';
  const csv = [
    'Kommentar-ID,Kanal-ID,Zeitstempel,Preis,ID des übergeordneten Kommentars,Beitrags-ID,Video-ID,Kommentartext,ID des Kommentars auf oberster Ebene',
    `${top},${me},2024-05-06T07:08:09.123456+00:00,0,,,dQw4w9WgXcQ,"{""text"":""Hallo, ""},{""text"":""\\""Welt\\""\\n🎉""}",`,
    `${reply},${me},2024-05-07T07:08:09+00:00,0,${top},,dQw4w9WgXcQ,"{""text"":""Danke""}",${top}`,
    `UgzpostCommentAAAAAAA4AaABAg,${me},2024-05-08T07:08:09+00:00,0,,Ugkx1234567890abcdefghijklmnopqrstuv,,"{""text"":""Beitrag""}",`,
  ].join('\n');

  it('reads comments and replies, not those on community posts', () => {
    expect(parseCommentsCsv(csv)).toEqual([
      { id: top, videoId: 'dQw4w9WgXcQ', text: 'Hallo, "Welt"\n🎉', createdAt: '2024-05-06T07:08:09.123Z' },
      { id: reply, videoId: 'dQw4w9WgXcQ', text: 'Danke', createdAt: '2024-05-07T07:08:09.000Z' },
    ]);
    expect(classify('Takeout/YouTube und YouTube Music/Kommentare/Kommentare.csv', csv).kind).toBe('comments');
    expect(classify('Playlists/Mag ich-Videos.csv', 'Video-ID,Zeit\ndQw4w9WgXcQ,2024-05-06T07:08:09+00:00').kind).toBe('playlist');
  });

  it('keeps plain texts', () => expect(commentText('kein JSON')).toBe('kein JSON'));
});
