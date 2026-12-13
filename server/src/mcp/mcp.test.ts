import { describe, expect, it, vi } from 'vitest';
import { handleRpc } from './rpc.js';
import { transcriptText } from './transcript.js';

const req = (method: string, params?: object) => ({ jsonrpc: '2.0', id: 1, method, params });
const use = (name: string, args: object, call: any, canWrite = false): Promise<any> => handleRpc(req('tools/call', { name, arguments: args }), { canWrite, call });

describe('handleRpc', () => {
  const opts = { canWrite: false, call: vi.fn() };

  it('agrees on a protocol version', async () => {
    const v = async (protocolVersion: string) => ((await handleRpc(req('initialize', { protocolVersion }), opts)) as any).result.protocolVersion;
    expect(await v('2025-03-26')).toBe('2025-03-26');
    expect(await v('1999-01-01')).toBe('2025-11-25');
  });

  it('answers requests only', async () => {
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, opts)).toBeNull();
    expect(await handleRpc(req('nope'), opts)).toMatchObject({ error: { code: -32601 } });
    expect(await handleRpc([req('ping')], opts)).toMatchObject({ error: { code: -32600 } });
  });

  it('hides writing tools from read-only tokens and refuses them', async () => {
    const names = async (canWrite: boolean) => ((await handleRpc(req('tools/list'), { ...opts, canWrite })) as any).result.tools.map((t: any) => t.name);
    expect(await names(false)).not.toContain('add_to_playlist');
    expect(await names(true)).toContain('add_to_playlist');
    const call = vi.fn();
    expect(await use('subscribe', { channel: '@x' }, call)).toMatchObject({ error: { code: -32602 } });
    expect(call).not.toHaveBeenCalled();
  });

  it('describes its input without output-only details', async () => {
    const r: any = await handleRpc(req('tools/list'), { ...opts, canWrite: true });
    const t = r.result.tools.find((x: any) => x.name === 'search_videos');
    expect(t.inputSchema).toMatchObject({ type: 'object', required: ['query'], properties: { limit: { default: 10 } } });
  });

  it('accepts video links and reports bad input as a result', async () => {
    const call = vi.fn(async () => ({ items: [{ author: '@a', text: 'hi' }] }));
    await use('get_comments', { video: 'https://youtu.be/dQw4w9WgXcQ?t=3' }, call);
    expect(call).toHaveBeenCalledWith('GET', '/api/videos/dQw4w9WgXcQ/comments?sort=top');
    expect((await use('get_comments', { video: '../admin/users' }, call)).result).toMatchObject({ isError: true });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('resolves "watch_later" and passes errors on', async () => {
    const call = vi.fn(async (m: string, path: string) => {
      if (path === '/api/playlists') return [{ id: '7', special: 'watch_later' }];
      if (m === 'DELETE') throw new Error('kaputt');
    });
    const r = await use('remove_from_playlist', { playlist: 'watch_later', video: 'dQw4w9WgXcQ' }, call, true);
    expect(call).toHaveBeenLastCalledWith('DELETE', '/api/playlists/7/items/dQw4w9WgXcQ');
    expect(r.result).toEqual({ content: [{ type: 'text', text: 'kaputt' }], isError: true });
  });
});

it('keeps answers small and unsubscribes without YouTube', async () => {
  const call = vi.fn(async (m: string, path: string) => {
    if (path === '/api/subscriptions') return [{ id: 'UC1', name: 'Great', handle: '@Great', latestAt: '2026-12-06T15:52:01.000Z' }, { id: 'UC2', name: 'Other', handle: null, latestAt: null }];
    if (path.startsWith('/api/history')) return { items: [{ type: 'video', id: 'a', title: 't', kind: 'video', progress: { pos: 1.6 }, watchedAt: '2026-12-13T10:00:00.000Z' }] };
    if (path === '/api/stats') return { daily: [{ day: '1', seconds: 0 }, { day: '2', seconds: 5 }], topChannels: [{ id: 'UC1', avatar: '/img/x' }] };
    if (m === 'DELETE') return { ok: true };
    throw new Error(`unexpected ${path}`);
  });
  const text = async (name: string, args = {}) => (await use(name, args, call, true)).result.content[0].text;
  expect(await text('list_subscriptions')).toBe('2 channels\nGreat | @Great | 2026-12-06\nOther | UC2 | –');
  expect(await text('list_subscriptions', { query: 'gre' })).toBe('1 channels\nGreat | @Great | 2026-12-06');
  expect(JSON.parse(await text('get_watch_history'))).toEqual([{ id: 'a', title: 't', watchedS: 2, lastWatched: '2026-12-13T10:00:00.000Z' }]);
  expect(JSON.parse(await text('get_watch_stats'))).toEqual({ daily: [{ day: '2', seconds: 5 }], topChannels: [{ id: 'UC1' }] });
  await text('unsubscribe', { channel: 'great' });
  expect(call).toHaveBeenLastCalledWith('DELETE', '/api/subscriptions/UC1');
});

it('turns rolling captions into paragraphs', () => {
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nhello <c>there</c>\n\n00:00:03.000 --> 00:00:05.000\nhello there\nyou &amp; me\n\n00:00:40.000 --> 00:00:42.000\nlater\n';
  expect(transcriptText(vtt)).toBe('[0:01] hello there you & me\n[0:40] later');
  expect(transcriptText(vtt, 10)).toBe('[0:40] later');
});
