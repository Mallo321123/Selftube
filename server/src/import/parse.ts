// Parsers for Google Takeout (YouTube) files. Takeout file and folder names
// are localized, so files are classified by name hints *and* content.

export interface SubEntry { channelId: string; name?: string }
export interface HistoryEntry {
  videoId: string;
  title?: string;
  channelId?: string;
  channelName?: string;
  time: string;
  /** the source has no timestamps (Invidious): never overwrite existing entries */
  timeUnknown?: boolean;
  count?: number;
  /** resume position in seconds (other apps); Takeout has none */
  position?: number;
  duration?: number;
}
export interface PlaylistEntry {
  name: string;
  special?: 'watch_later' | 'liked';
  items: { videoId: string; addedAt?: string; title?: string; channelId?: string; channelName?: string }[];
  /** where it came from – playlists are matched by source + name on re-import */
  source?: string;
}

export interface CommentEntry { id: string; videoId: string; text: string; createdAt: string }

export type Classified =
  | { kind: 'subscriptions'; data: SubEntry[] }
  | { kind: 'history'; data: HistoryEntry[] }
  | { kind: 'playlist'; data: PlaylistEntry }
  | { kind: 'comments'; data: CommentEntry[] }
  | { kind: 'skip'; reason: string };

const VID = /^[\w-]{11}$/;
const CID = /^UC[\w-]{22}$/;

// ---------- CSV ----------
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((f) => f.trim()));
}

export function parseSubscriptionsCsv(text: string): SubEntry[] {
  const rows = parseCsv(text);
  const out: SubEntry[] = [];
  for (const r of rows) {
    const idIdx = r.findIndex((f) => CID.test(f));
    if (idIdx === -1) continue; // header or junk
    // Layout: Channel Id, Channel Url, Channel Title
    const name = r[idIdx + 2] && !/^https?:/.test(r[idIdx + 2]) ? r[idIdx + 2] : r.find((f, i) => i !== idIdx && f && !/^https?:/.test(f));
    out.push({ channelId: r[idIdx], name: name || undefined });
  }
  return dedupe(out, (s) => s.channelId);
}

const SPECIALS: Record<string, 'watch_later' | 'liked'> = {
  'watch later': 'watch_later',
  'später ansehen': 'watch_later',
  'a regarder plus tard': 'watch_later',
  'à regarder plus tard': 'watch_later',
  'ver más tarde': 'watch_later',
  'guarda più tardi': 'watch_later',
  'liked videos': 'liked',
  'mag ich': 'liked',
  'videos, die ich mag': 'liked',
  'vidéos j\'aime': 'liked',
  'videos que me gustan': 'liked',
  'video piaciuti': 'liked',
};

export function playlistNameFromFile(path: string): string {
  const base = path.split('/').pop()!.replace(/\.csv$/i, '');
  return base.replace(/[-_ ](videos|vidéos|vídeos|video)$/i, '').trim() || base;
}

export function parsePlaylistCsv(text: string, path: string): PlaylistEntry | null {
  // First row is always the (localized) header – "Playlist-ID" would even look like a video ID.
  const rows = parseCsv(text).slice(1);
  const items: { videoId: string; addedAt?: string }[] = [];
  for (const r of rows) {
    if (!VID.test(r[0] ?? '')) continue;
    const ts = r[1] && !Number.isNaN(Date.parse(r[1])) ? new Date(r[1]).toISOString() : undefined;
    items.push({ videoId: r[0], addedAt: ts });
  }
  if (items.length === 0) return null;
  const name = playlistNameFromFile(path);
  return { name, special: SPECIALS[name.toLowerCase()], items: dedupe(items, (i) => i.videoId) };
}

// ---------- comments ----------
const COMMENT_ID = /^Ug[\w-]{18,}(\.[\w-]{10,})?$/;

/** Comment texts are exported as JSON segments: {"text":"Hi "},{"text":"there"} */
export function commentText(raw: string): string {
  try {
    const parts = JSON.parse(`[${raw}]`);
    if (parts.every((p: any) => p && typeof p === 'object')) return parts.map((p: any) => p.text ?? '').join('');
  } catch {}
  return raw;
}

/**
 * Columns are found by content, as their names are localized and their number
 * changed over time; the comment's own ID always comes first. Comments on
 * community posts have no video and are left out.
 */
export function parseCommentsCsv(text: string): CommentEntry[] {
  const out: CommentEntry[] = [];
  for (const r of parseCsv(text)) {
    if (!COMMENT_ID.test(r[0])) continue;
    const videoId = r.find((f) => VID.test(f));
    const time = r.find((f) => /^\d{4}-\d{2}-\d{2}[T ]/.test(f) && !Number.isNaN(Date.parse(f)));
    const body = r.find((f) => f.startsWith('{"')) ?? '';
    if (videoId && time) out.push({ id: r[0], videoId, text: commentText(body), createdAt: new Date(time).toISOString() });
  }
  return dedupe(out, (c) => c.id);
}

// ---------- watch history ----------
const TITLE_PATTERNS: RegExp[] = [
  /^Watched (.+)$/s,
  /^(.+) angesehen$/s,
  /^Vous avez regardé (.+)$/s,
  /^Has visto (.+)$/s,
  /^Hai guardato (.+)$/s,
  /^(.+) bekeken$/s,
  /^Assistiu a (.+)$/s,
  /^Obejrzano: (.+)$/s,
];

export function cleanTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let t = raw.trim();
  for (const p of TITLE_PATTERNS) {
    const m = t.match(p);
    if (m) {
      t = m[1].trim();
      break;
    }
  }
  if (/^https?:\/\//.test(t)) return undefined; // deleted/private videos only show the URL
  return t || undefined;
}

function videoIdFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = url.match(/[?&]v=([\w-]{11})/) ?? url.match(/youtu\.be\/([\w-]{11})/) ?? url.match(/\/shorts\/([\w-]{11})/);
  return m?.[1];
}

function channelIdFromUrl(url: string | undefined): string | undefined {
  return url?.match(/\/channel\/(UC[\w-]{22})/)?.[1];
}

const isAd = (s: string) => /google ads|google-anzeigen|annonces google|anuncios de google/i.test(s);

export function parseHistoryJson(text: string): HistoryEntry[] {
  const arr = JSON.parse(text);
  if (!Array.isArray(arr)) return [];
  const out: HistoryEntry[] = [];
  for (const e of arr) {
    const videoId = videoIdFromUrl(e?.titleUrl);
    if (!videoId || !e.time) continue;
    if (Array.isArray(e.details) && e.details.some((d: any) => isAd(String(d?.name ?? '')))) continue;
    const sub = Array.isArray(e.subtitles) ? e.subtitles[0] : undefined;
    out.push({
      videoId,
      title: cleanTitle(e.title),
      channelId: channelIdFromUrl(sub?.url),
      channelName: sub?.name,
      time: new Date(e.time).toISOString(),
    });
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, mär: 2, apr: 3, may: 4, mai: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, okt: 9, nov: 10, dec: 11, dez: 11,
};
const TZ: Record<string, number> = { UTC: 0, GMT: 0, CET: 60, CEST: 120, MEZ: 60, MESZ: 120, WET: 0, WEST: 60, EET: 120, EEST: 180, BST: 60, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420 };

/** Parses the localized timestamps of the HTML history export (en/de). */
export function parseTakeoutDate(raw: string): string | undefined {
  const s = raw.replace(/ | /g, ' ').trim();
  const tzm = s.match(/\b([A-Z]{2,5})(?:([+-]\d{1,2})(?::?(\d{2}))?)?$/);
  let offset = 0;
  if (tzm) {
    if (tzm[1] in TZ) offset = TZ[tzm[1]];
    if (tzm[2]) offset = Number(tzm[2]) * 60 + (tzm[3] ? Math.sign(Number(tzm[2])) * Number(tzm[3]) : 0);
  }
  const time = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  let y: number | undefined, mo: number | undefined, d: number | undefined;
  let m: RegExpMatchArray | null;
  if ((m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/))) [d, mo, y] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  else if ((m = s.match(/(\d{1,2})\.?\s+([A-Za-zäÄ]{3})[a-zä]*\.?\s+(\d{4})/))) [d, mo, y] = [Number(m[1]), MONTHS[m[2].toLowerCase()], Number(m[3])];
  else if ((m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/))) [mo, d, y] = [MONTHS[m[1].toLowerCase()], Number(m[2]), Number(m[3])];
  else if ((m = s.match(/(\d{4})-(\d{2})-(\d{2})/))) [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (y == null || mo == null || d == null || Number.isNaN(mo)) return undefined;
  let hh = time ? Number(time[1]) : 0;
  const mm = time ? Number(time[2]) : 0;
  const ss = time?.[3] ? Number(time[3]) : 0;
  if (time?.[4]) {
    const pm = time[4].toUpperCase() === 'PM';
    if (pm && hh < 12) hh += 12;
    if (!pm && hh === 12) hh = 0;
  }
  const utc = Date.UTC(y, mo, d, hh, mm, ss) - offset * 60_000;
  return Number.isFinite(utc) ? new Date(utc).toISOString() : undefined;
}

export function parseHistoryHtml(html: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const cellRe = /<div class="content-cell[^"]*mdl-typography--body-1">([\s\S]*?)<\/div>/g;
  let m: RegExpExecArray | null;
  let lastTime = Date.now();
  while ((m = cellRe.exec(html))) {
    const cell = m[1];
    if (isAd(cell)) continue;
    const links = [...cell.matchAll(/<a href="([^"]+)">([\s\S]*?)<\/a>/g)];
    const videoLink = links.find((l) => videoIdFromUrl(decodeEntities(l[1])));
    if (!videoLink) continue;
    const videoId = videoIdFromUrl(decodeEntities(videoLink[1]))!;
    const chanLink = links.find((l) => channelIdFromUrl(l[1]));
    const parts = cell.split(/<br\s*\/?>/).map((p) => decodeEntities(p.replace(/<[^>]+>/g, '')).trim()).filter(Boolean);
    const dateStr = parts[parts.length - 1];
    let time = dateStr ? parseTakeoutDate(dateStr) : undefined;
    // Entries are newest-first; keep order stable if a date can't be parsed.
    if (!time) time = new Date(lastTime - 1000).toISOString();
    lastTime = Date.parse(time);
    const rawTitle = decodeEntities(videoLink[2].replace(/<[^>]+>/g, ''));
    out.push({
      videoId,
      title: cleanTitle(rawTitle),
      channelId: chanLink ? channelIdFromUrl(chanLink[1]) : undefined,
      channelName: chanLink ? decodeEntities(chanLink[2]).trim() : undefined,
      time,
    });
  }
  return out;
}

// ---------- classification ----------
const HISTORY_NAME = /watch|wiedergabe|verlauf|histor|visionnage|reproducci|cronologia|visualiz/i;
const SEARCH_NAME = /search|such|recherche|busqueda|búsqueda|ricerca|pesquisa/i;
const SUBS_NAME = /subscri|abo|suscrip|iscrizion|inscri/i;
const PLAYLIST_DIR = /playlist|wiedergabeliste/i;

export function classify(path: string, text: string): Classified {
  const name = path.toLowerCase();
  const ext = name.split('.').pop();
  if (ext === 'json' || ext === 'html') {
    if (SEARCH_NAME.test(name.split('/').pop()!)) return { kind: 'skip', reason: 'Suchverlauf' };
    if (!HISTORY_NAME.test(name)) return { kind: 'skip', reason: 'unbekannte Datei' };
    const data = ext === 'json' ? parseHistoryJson(text) : parseHistoryHtml(text);
    return data.length ? { kind: 'history', data } : { kind: 'skip', reason: 'kein Wiedergabeverlauf gefunden' };
  }
  if (ext === 'csv') {
    const comments = parseCommentsCsv(text);
    if (comments.length) return { kind: 'comments', data: comments };
    if (SUBS_NAME.test(name)) {
      const subs = parseSubscriptionsCsv(text);
      if (subs.length) return { kind: 'subscriptions', data: subs };
    }
    const pl = parsePlaylistCsv(text, path);
    if (pl && (PLAYLIST_DIR.test(name) || pl.special)) return { kind: 'playlist', data: pl };
    if (pl) return { kind: 'playlist', data: pl };
    return { kind: 'skip', reason: 'keine verwertbaren Daten' };
  }
  return { kind: 'skip', reason: 'Dateityp nicht unterstützt' };
}

function dedupe<T>(arr: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return arr.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
