import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { request } from 'undici';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { isDropped, resumeBody, retryDropped } from './resume.js';

const file = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7 + (i >> 8)) % 256));
let cuts = 0; // how many answers are cut half-way
let refuse = 0; // how many connections are closed without an answer
let ignoreRange = false;
let ranges: (string | undefined)[] = [];

const server = http.createServer((req, res) => {
  ranges.push(req.headers.range);
  if (refuse > 0) {
    refuse--;
    return void req.socket.destroy();
  }
  const m = ignoreRange && ranges.length > 1 ? null : /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '');
  const part = m ? file.subarray(Number(m[1]), Number(m[2]) + 1) : file;
  res.writeHead(m ? 206 : 200, { 'content-length': part.length, ...(m ? { 'content-range': `bytes ${m[1]}-${m[2]}/${file.length}` } : {}) });
  if (cuts > 0) {
    cuts--;
    return void res.write(part.subarray(0, part.length >> 1), () => setTimeout(() => req.socket.destroy(), 20));
  }
  res.end(part);
});
let url = '';
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => void server.close());
beforeEach(() => {
  cuts = refuse = 0;
  ignoreRange = false;
  ranges = [];
});

async function get(range?: string) {
  const opts = { headers: (range ? { range } : {}) as Record<string, string> };
  const res = await retryDropped(() => request(url, opts));
  const out: Uint8Array[] = [];
  for await (const c of resumeBody(url, res, opts)) out.push(c);
  return Buffer.concat(out);
}

test('continues a cut range answer where it stopped', async () => {
  cuts = 3;
  expect((await get('bytes=1000-250000')).equals(file.subarray(1000, 250_001))).toBe(true);
  expect(ranges).toHaveLength(4);
});

test('continues a cut answer without a range', async () => {
  cuts = 1;
  expect((await get()).equals(file)).toBe(true);
});

test('repeats connections that are closed without an answer', async () => {
  refuse = 2;
  expect((await get('bytes=0-99')).equals(file.subarray(0, 100))).toBe(true);
});

test('never mixes in wrong bytes when the server ignores the range', async () => {
  cuts = 1;
  ignoreRange = true;
  await expect(get('bytes=1000-250000')).rejects.toThrow();
});

test('gives up when nothing works', async () => {
  refuse = 100;
  await expect(get('bytes=0-99')).rejects.toThrow();
  expect(ranges).toHaveLength(4);
});

test('aborts and timeouts are not repeated', () => {
  expect(isDropped(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(false);
  expect(isDropped(Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }))).toBe(false);
  expect(isDropped(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))).toBe(true);
});
