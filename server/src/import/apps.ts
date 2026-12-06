// Importers for other YouTube front-ends: NewPipe, FreeTube, Invidious, OPML and
// Selftube's own export. Files are recognized by content, not by name.
import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import type { HistoryEntry, PlaylistEntry, SubEntry } from './parse.js';

export interface Bundle {
  source: string;
  subs: SubEntry[];
  history: HistoryEntry[];
  playlists: PlaylistEntry[];
  blocked: SubEntry[];
}

const VID = /^[\w-]{11}$/;
const CID = /^UC[\w-]{22}$/;

const empty = (source: string): Bundle => ({ source, subs: [], history: [], playlists: [], blocked: [] });

export function videoIdFrom(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  if (VID.test(url)) return url;
  const m = url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})/);
  return m?.[1];
}

export function channelIdFrom(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  if (CID.test(url)) return url;
  return url.match(/(?:channel\/|channel_id=)(UC[\w-]{22})/)?.[1];
}

const iso = (ms: number | string | undefined | null): string => {
  const d = new Date(typeof ms === 'string' && /^\d+$/.test(ms) ? Number(ms) : (ms ?? Date.now()));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

// ---------- JSON exports ----------
/** Selftube, Invidious and NewPipe (subscriptions) JSON. */
export function parseAppJson(text: string): Bundle | null {
  let d: any;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;

  if (d.format === 'selftube') {
    const b = empty('Selftube');
    for (const s of d.subscriptions ?? []) if (CID.test(s?.channelId)) b.subs.push({ channelId: s.channelId, name: s.name ?? undefined });
    for (const s of d.blockedChannels ?? []) if (CID.test(s?.channelId)) b.blocked.push({ channelId: s.channelId, name: s.name ?? undefined });
    for (const h of d.history ?? []) {
      if (!VID.test(h?.videoId)) continue;
      b.history.push({
        videoId: h.videoId,
        title: h.title ?? undefined,
        channelId: h.channelId ?? undefined,
        channelName: h.channelName ?? undefined,
        time: iso(h.watchedAt),
        count: h.watchCount,
        position: h.position,
        duration: h.duration,
      });
    }
    for (const p of d.playlists ?? []) {
      const items = (p.items ?? [])
        .filter((i: any) => VID.test(i?.videoId))
        .map((i: any) => ({ videoId: i.videoId, addedAt: i.addedAt, title: i.title, channelId: i.channelId, channelName: i.channelName }));
      b.playlists.push({ name: String(p.title ?? 'Playlist'), special: p.special === 'liked' || p.special === 'watch_later' ? p.special : undefined, items, source: 'selftube' });
    }
    return b;
  }

  // NewPipe: {"app_version": ..., "subscriptions": [{"service_id": 0, "url": ..., "name": ...}]}
  if (Array.isArray(d.subscriptions) && d.subscriptions.some((s: any) => s && typeof s === 'object' && 'url' in s)) {
    const b = empty('NewPipe');
    for (const s of d.subscriptions) {
      const id = (s.service_id ?? 0) === 0 ? channelIdFrom(s.url) : undefined;
      if (id) b.subs.push({ channelId: id, name: s.name });
    }
    return b;
  }

  // Invidious: {"subscriptions": ["UC…"], "watch_history": ["id"], "playlists": [{title, videos: ["id"]}]}
  if (Array.isArray(d.subscriptions) || Array.isArray(d.watch_history)) {
    const b = empty('Invidious');
    for (const id of d.subscriptions ?? []) if (CID.test(id)) b.subs.push({ channelId: id });
    // only IDs, newest first – keep the order with descending timestamps
    const now = Date.now();
    (d.watch_history ?? []).filter((id: any) => VID.test(id)).forEach((id: string, i: number) => b.history.push({ videoId: id, time: iso(now - i * 1000), timeUnknown: true }));
    for (const p of d.playlists ?? []) {
      const items = (p.videos ?? []).filter((id: any) => VID.test(id)).map((id: string) => ({ videoId: id }));
      if (items.length) b.playlists.push({ name: String(p.title ?? 'Playlist'), items, source: 'invidious' });
    }
    return b;
  }
  return null;
}

// ---------- FreeTube (NeDB: one JSON object per line) ----------
export function parseFreeTube(text: string): Bundle | null {
  const lines = text.split('\n').filter((l) => l.trim().startsWith('{'));
  if (lines.length === 0) return null;
  const docs: any[] = [];
  for (const l of lines) {
    try {
      docs.push(JSON.parse(l));
    } catch {
      return null; // not NeDB
    }
  }
  const b = empty('FreeTube');
  // NeDB appends updates; the last line for an _id wins
  const latest = new Map<string, any>();
  for (const doc of docs) latest.set(doc._id ?? Math.random().toString(), doc);
  const seenSubs = new Set<string>();
  for (const doc of latest.values()) {
    if (doc.$$deleted) continue;
    if (Array.isArray(doc.subscriptions)) {
      // profiles – the first profile ("All Channels") holds everything
      for (const s of doc.subscriptions) {
        if (CID.test(s?.id) && !seenSubs.has(s.id)) {
          seenSubs.add(s.id);
          b.subs.push({ channelId: s.id, name: s.name });
        }
      }
    } else if (VID.test(doc.videoId) && doc.timeWatched != null) {
      b.history.push({
        videoId: doc.videoId,
        title: doc.title,
        channelId: CID.test(doc.authorId) ? doc.authorId : undefined,
        channelName: doc.author,
        time: iso(doc.timeWatched),
        position: typeof doc.watchProgress === 'number' ? doc.watchProgress : undefined,
        duration: typeof doc.lengthSeconds === 'number' ? doc.lengthSeconds : undefined,
      });
    } else if (doc.playlistName && Array.isArray(doc.videos)) {
      const items = doc.videos
        .filter((v: any) => VID.test(v?.videoId))
        .map((v: any) => ({ videoId: v.videoId, title: v.title, channelId: CID.test(v.authorId) ? v.authorId : undefined, channelName: v.author, addedAt: v.timeAdded ? iso(v.timeAdded) : undefined }));
      b.playlists.push({ name: String(doc.playlistName), items, source: 'freetube' });
    }
  }
  return b.subs.length || b.history.length || b.playlists.length ? b : null;
}

// ---------- OPML (Invidious, FreeTube, RSS readers) ----------
export function parseOpml(text: string): Bundle | null {
  if (!/<opml/i.test(text)) return null;
  const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' }).parse(text);
  const b = empty('OPML');
  const walk = (node: any) => {
    for (const o of [node?.outline ?? []].flat()) {
      const id = channelIdFrom(o.xmlUrl ?? o.htmlUrl);
      if (id && !b.subs.some((s) => s.channelId === id)) b.subs.push({ channelId: id, name: o.title ?? o.text });
      if (o.outline) walk(o);
    }
  };
  walk(xml?.opml?.body);
  return b.subs.length ? b : null;
}

// ---------- NewPipe database (newpipe.db inside the backup ZIP) ----------
export function parseNewPipeDb(file: string): Bundle {
  const db = new DatabaseSync(file, { readOnly: true });
  const b = empty('NewPipe');
  try {
    const all = (q: string) => db.prepare(q).all() as any[];
    const tables = new Set(all(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((r) => r.name));
    if (tables.has('subscriptions')) {
      for (const s of all('SELECT url, name FROM subscriptions WHERE service_id = 0')) {
        const id = channelIdFrom(s.url);
        if (id) b.subs.push({ channelId: id, name: s.name });
      }
    }
    if (tables.has('stream_history') && tables.has('streams')) {
      const state = tables.has('stream_state') ? 'LEFT JOIN stream_state st ON st.stream_id = s.uid' : '';
      const rows = all(`
        SELECT s.url, s.title, s.uploader, s.uploader_url, s.duration, max(h.access_date) AS at, sum(h.repeat_count) AS cnt
               ${state ? ', max(st.progress_time) AS progress' : ''}
        FROM stream_history h JOIN streams s ON s.uid = h.stream_id ${state}
        WHERE s.service_id = 0 GROUP BY s.uid`);
      for (const r of rows) {
        const id = videoIdFrom(r.url);
        if (!id) continue;
        b.history.push({
          videoId: id,
          title: r.title ?? undefined,
          channelId: channelIdFrom(r.uploader_url),
          channelName: r.uploader ?? undefined,
          time: iso(r.at),
          count: Number(r.cnt) || 1,
          position: r.progress ? Number(r.progress) / 1000 : undefined,
          duration: r.duration > 0 ? Number(r.duration) : undefined,
        });
      }
    }
    if (tables.has('playlists') && tables.has('playlist_stream_join')) {
      for (const p of all('SELECT uid, name FROM playlists')) {
        const items = (
          db
            .prepare(
              `SELECT s.url, s.title, s.uploader, s.uploader_url FROM playlist_stream_join j JOIN streams s ON s.uid = j.stream_id
               WHERE j.playlist_id = ? AND s.service_id = 0 ORDER BY j.join_index`,
            )
            .all(p.uid) as any[]
        )
          .map((r) => ({ videoId: videoIdFrom(r.url)!, title: r.title ?? undefined, channelId: channelIdFrom(r.uploader_url), channelName: r.uploader ?? undefined }))
          .filter((i) => i.videoId);
        if (items.length) b.playlists.push({ name: String(p.name), items, source: 'newpipe' });
      }
    }
  } finally {
    db.close();
  }
  return b;
}

export const isSqlite = (buf: Buffer) => buf.subarray(0, 16).toString('latin1') === 'SQLite format 3\0';
