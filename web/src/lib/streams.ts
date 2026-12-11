import { installCachedDecodingInfo } from './capabilities';
import { api, type Settings, type Streams } from './api';

let shakaP: Promise<any> | null = null;
export const loadShaka = (): Promise<any> =>
  (shakaP ??= import('shaka-player').then((m: any) => {
    const shaka = m.default ?? m;
    shaka.polyfill.installAll();
    installCachedDecodingInfo();
    return shaka;
  }));

const warm = new Map<string, { p: Promise<Streams>; at: number }>();
const fresh = (id: string) => {
  const w = warm.get(id);
  return w && Date.now() - w.at < 60_000 ? w.p : undefined;
};

/** Starts resolving the streams of a video that is about to be played. */
export function prefetchStreams(id: string): void {
  if (fresh(id)) return;
  const p = api<Streams>(`/api/videos/${id}/streams`);
  p.catch(() => warm.delete(id));
  warm.set(id, { p, at: Date.now() });
  if (warm.size > 20) warm.delete(warm.keys().next().value as string);
}

/** The prefetched streams (used once), otherwise a normal request. */
export function getStreams(id: string): Promise<Streams> {
  const p = fresh(id);
  warm.delete(id);
  return p ?? api<Streams>(`/api/videos/${id}/streams`);
}

/**
 * Shaka's audio preference. "original" must be an empty list: shaka's built-in
 * default is one empty entry, which matches every track, so it would play an
 * arbitrary (often auto-dubbed) one instead of the track marked as main.
 */
export const preferredAudio = (s: Settings) => (s.player.audioLang !== 'original' ? [{ language: s.player.audioLang }] : []);
