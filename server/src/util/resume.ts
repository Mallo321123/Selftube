// VPN exits sometimes cut single connections (reset while connecting or in the
// middle of a file) although the next attempt works. These helpers hide that.
import { request, type Dispatcher } from 'undici';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ATTEMPTS = 4;

/** Connection cut or refused. Aborts are wanted, and repeating a timeout would only double the wait. */
export function isDropped(e: any): boolean {
  const s = [e?.name, e?.code, e?.message, e?.cause?.name, e?.cause?.code, e?.cause?.message].join(' ');
  return !/abort|timeout|timedout/i.test(s) && /ECONN|EPIPE|UND_ERR_SOCKET|UND_ERR_RES_CONTENT_LENGTH_MISMATCH|fetch failed|other side closed|terminated|socket|TLS/i.test(s);
}

/** Runs a repeatable request again when its connection was cut. */
export async function retryDropped<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= ATTEMPTS || !isDropped(e)) throw e;
      await sleep(50 * i);
    }
  }
}

type Response = Dispatcher.ResponseData;
type Options = { headers: Record<string, string>; dispatcher?: Dispatcher; signal?: AbortSignal; headersTimeout?: number; bodyTimeout?: number };

/**
 * Body of `res` (the answer to a GET of `url`). When the connection is cut, the
 * rest is requested with a range, so the reader gets the complete file.
 */
export async function* resumeBody(url: string, res: Response, opts: Options): AsyncGenerator<Uint8Array> {
  const cr = /^bytes (\d+)-(\d+)\//.exec(String(res.headers['content-range'] ?? ''));
  const length = Number(res.headers['content-length']);
  let pos = cr ? Number(cr[1]) : 0;
  const end = cr ? Number(cr[2]) : length - 1;
  const resumable = res.statusCode === 206 ? !!cr : res.statusCode === 200 && length > 0 && !res.headers['content-encoding'];
  let body: AsyncIterable<Uint8Array> = res.body;
  for (let idle = 0; ; ) {
    try {
      for await (const chunk of body) {
        pos += chunk.length;
        idle = 0;
        yield chunk;
      }
      return;
    } catch (e) {
      if (!resumable || !isDropped(e) || ++idle >= ATTEMPTS) throw e;
      if (pos > end) return;
      const next = await retryDropped(() => request(url, { ...opts, headers: { ...opts.headers, range: `bytes=${pos}-${end}` } }));
      if (next.statusCode !== 206 || !String(next.headers['content-range'] ?? '').startsWith(`bytes ${pos}-`)) {
        next.body.on('error', () => {}).destroy();
        throw e;
      }
      body = next.body;
    }
  }
}
