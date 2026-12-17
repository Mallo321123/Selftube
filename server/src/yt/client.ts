import { Innertube, Platform, Log, UniversalCache } from 'youtubei.js';
import vm from 'node:vm';
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { config } from '../config.js';
import { retryDropped } from '../util/resume.js';

Log.setLevel(Log.Level.NONE);

// YouTube's player script is needed to decipher stream URLs. Run it in an
// isolated VM context with a hard timeout instead of the main realm.
Platform.shim.eval = (data: { output: string }) =>
  vm.runInNewContext(`(function(){${data.output}})()`, { URL, URLSearchParams }, { timeout: 5000 });

export const ytDispatcher: Dispatcher | undefined = config.ytProxy ? new ProxyAgent(config.ytProxy) : undefined;

/** fetch() for every request that goes to YouTube (honours YT_PROXY). They only read, so cut connections are repeated. */
export const ytFetch: typeof fetch = ((input: any, init?: any) => {
  const body = init?.body ?? (input instanceof Request ? input.body : undefined);
  const repeatable = body == null || typeof body === 'string';
  return repeatable ? retryDropped(() => fetchOnce(input, init)) : fetchOnce(input, init);
}) as any;

const fetchOnce = (input: any, init?: any) => {
  if (input instanceof Request) {
    return undiciFetch(input.url, {
      method: input.method,
      headers: input.headers as any,
      body: input.method === 'GET' || input.method === 'HEAD' ? undefined : (input.body as any),
      duplex: 'half',
      dispatcher: ytDispatcher,
      ...init,
    } as any);
  }
  return undiciFetch(input, { ...init, dispatcher: ytDispatcher } as any);
};

let instance: Promise<Innertube> | null = null;
let createdAt = 0;
const MAX_AGE = 6 * 60 * 60 * 1000;

function create(): Promise<Innertube> {
  createdAt = Date.now();
  return Innertube.create({
    lang: config.ytLang,
    location: config.ytRegion,
    retrieve_player: true,
    // A real session (visitor data from YouTube) is far less likely to hit
    // bot checks than a locally generated one.
    generate_session_locally: false,
    fetch: ytFetch,
    cache: new UniversalCache(false),
  });
}

/** Shared InnerTube session, recreated periodically (player script updates). */
export async function yt(): Promise<Innertube> {
  if (!instance || Date.now() - createdAt > MAX_AGE) {
    const p = create();
    instance = p;
    p.catch(() => {
      if (instance === p) instance = null;
    });
  }
  return instance;
}

/** Drop the current session, e.g. after decipher failures. */
export function resetYt(): void {
  instance = null;
}
