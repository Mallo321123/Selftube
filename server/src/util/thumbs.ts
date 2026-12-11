// Helpers for the image proxy: which URLs may be served without login,
// how to fall back when a thumbnail size doesn't exist, and letter avatars.

const THUMB_HOST = /^i\d?\.ytimg\.com$/;
const THUMB_NAMES = ['default', 'mqdefault', 'hqdefault', 'sddefault', 'maxresdefault', 'oardefault', 'hq720', 'frame0', 'hq1', 'hq2', 'hq3'] as const;
// Variants: "_custom_1" … (one of several thumbnails the creator is testing), "_live" (running stream)
const VARIANT = /_(?:custom_\d{1,2}|live)$/;
const THUMB_PATH = new RegExp(`^/vi/([\\w-]{11})/((?:${THUMB_NAMES.join('|')})(?:_custom_\\d{1,2}|_live)?)\\.jpg$`);
// YouTube's own signed thumbnail URLs carry sqp/rs parameters – nothing else is allowed.
const ALLOWED_QUERY = new Set(['sqp', 'rs', 'v', 'usqp', 'days_since_epoch']);

export interface ThumbRef {
  host: string;
  id: string;
  name: string;
  query: string;
}

/**
 * Recognizes plain YouTube video thumbnails, e.g. `/vi/<id>/hqdefault.jpg`.
 * Only these are public: they are public on YouTube anyway, tiny, and can't be
 * abused to proxy arbitrary Google content.
 */
export function parseThumb(host: string, pathAndQuery: string): ThumbRef | null {
  if (!THUMB_HOST.test(host)) return null;
  const q = pathAndQuery.indexOf('?');
  const path = q === -1 ? pathAndQuery : pathAndQuery.slice(0, q);
  const query = q === -1 ? '' : pathAndQuery.slice(q + 1);
  const m = path.match(THUMB_PATH);
  if (!m) return null;
  if (query) {
    if (query.length > 300) return null;
    for (const key of new URLSearchParams(query).keys()) if (!ALLOWED_QUERY.has(key)) return null;
  }
  return { host, id: m[1], name: m[2], query };
}

/** Sizes to try, best first. hqdefault exists for every video. */
export function thumbFallbacks(name: string): string[] {
  if (VARIANT.test(name)) return [name, ...thumbFallbacks(name.replace(VARIANT, ''))];
  switch (name) {
    case 'maxresdefault':
      return ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault'];
    case 'sddefault':
      return ['sddefault', 'hqdefault', 'mqdefault'];
    case 'hq720':
    case 'oardefault':
    case 'frame0':
    case 'hq1':
    case 'hq2':
    case 'hq3':
      return [name, 'hqdefault', 'mqdefault'];
    case 'hqdefault':
      return ['hqdefault', 'mqdefault'];
    default:
      return [name];
  }
}

export function thumbUrl(t: ThumbRef, name: string): string {
  // Signed query parameters only belong to the originally requested size.
  return `https://${t.host}/vi/${t.id}/${name}.jpg${name === t.name && t.query ? `?${t.query}` : ''}`;
}

const COLORS = ['#c2185b', '#7b1fa2', '#512da8', '#1976d2', '#0097a7', '#388e3c', '#f57c00', '#5d4037', '#455a64'];

/** Round SVG avatar with the channel's initial – used instead of a 404. */
export function letterAvatarSvg(name: string | null | undefined): string {
  const clean = (name ?? '').replace(/^@/, '').trim();
  const letter = clean ? [...clean][0].toUpperCase() : '?';
  const color = COLORS[[...clean].reduce((a, c) => a + c.codePointAt(0)!, 0) % COLORS.length];
  const esc = letter.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 88" width="88" height="88"><circle cx="44" cy="44" r="44" fill="${color}"/><text x="44" y="44" dy=".35em" text-anchor="middle" font-family="Roboto,Arial,sans-serif" font-size="40" font-weight="500" fill="#fff">${esc}</text></svg>`;
}

/** YouTube's automatic frames hq1/hq2/hq3 sit at roughly 25/50/75 % of the video. */
export function nearestAutoFrame(time: number, duration: number | undefined): 'hq1' | 'hq2' | 'hq3' {
  if (!duration || duration <= 0) return 'hq2';
  const f = time / duration;
  return f < 0.375 ? 'hq1' : f < 0.625 ? 'hq2' : 'hq3';
}
