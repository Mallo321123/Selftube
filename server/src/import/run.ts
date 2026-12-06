import yauzl from 'yauzl';
import { readFile, rm } from 'node:fs/promises';
import { sql } from '../db.js';
import { rememberVideos } from '../library.js';
import { ensureChannels } from '../yt/feeds.js';
import { classify, type HistoryEntry, type PlaylistEntry, type SubEntry } from './parse.js';

const MAX_ENTRY = 400 * 1024 * 1024;
const INTERESTING = /\.(csv|json|html)$/i;

export interface UploadedFile { path: string; filename: string }

export interface ImportSummary {
  subscriptions: number;
  history: number;
  playlists: { name: string; count: number }[];
  files: { name: string; result: string }[];
}

function readZipEntries(file: string, onEntry: (name: string, text: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('zip open failed'));
      zip.on('error', reject);
      zip.on('end', () => resolve());
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith('/') || !INTERESTING.test(entry.fileName) || entry.uncompressedSize > MAX_ENTRY) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (e2, stream) => {
          if (e2 || !stream) {
            zip.readEntry();
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('error', () => zip.readEntry());
          stream.on('end', () => {
            try {
              onEntry(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            } catch {}
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** Parses all uploaded files and writes everything for one user. */
export async function runImport(importId: number, userId: number, files: UploadedFile[]): Promise<void> {
  const summary: ImportSummary = { subscriptions: 0, history: 0, playlists: [], files: [] };
  const subs: SubEntry[] = [];
  const history: HistoryEntry[] = [];
  const playlists: PlaylistEntry[] = [];

  const handle = (name: string, text: string) => {
    const c = classify(name, text);
    if (c.kind === 'subscriptions') subs.push(...c.data);
    else if (c.kind === 'history') history.push(...c.data);
    else if (c.kind === 'playlist') playlists.push(c.data);
    if (c.kind !== 'skip' || /\.(csv|json)$/i.test(name) || /watch|verlauf/i.test(name)) {
      summary.files.push({
        name: name.split('/').slice(-2).join('/'),
        result: c.kind === 'skip' ? `übersprungen (${c.reason})` : c.kind === 'playlist' ? `Playlist "${c.data.name}" (${c.data.items.length})` : `${c.kind === 'history' ? 'Verlauf' : 'Abos'} (${c.data.length})`,
      });
    }
  };

  try {
    for (const f of files) {
      if (/\.zip$/i.test(f.filename)) await readZipEntries(f.path, handle);
      else handle(f.filename, await readFile(f.path, 'utf8'));
    }

    // ----- subscriptions -----
    if (subs.length) {
      await ensureChannels(subs.map((s) => ({ id: s.channelId, name: s.name })));
      const rows = subs.map((s) => ({ user_id: userId, channel_id: s.channelId }));
      for (let i = 0; i < rows.length; i += 1000) {
        await sql`INSERT INTO subscriptions ${sql(rows.slice(i, i + 1000), 'user_id', 'channel_id')} ON CONFLICT DO NOTHING`;
      }
      await sql`UPDATE channels SET next_fetch_at = now() WHERE id = ANY(${subs.map((s) => s.channelId)}) AND last_fetched_at IS NULL`;
      summary.subscriptions = subs.length;
    }

    // ----- watch history (one row per video: latest time + count) -----
    if (history.length) {
      const agg = new Map<string, HistoryEntry & { count: number }>();
      for (const h of history) {
        const cur = agg.get(h.videoId);
        if (!cur) agg.set(h.videoId, { ...h, count: 1 });
        else {
          cur.count++;
          if (h.time > cur.time) cur.time = h.time;
          cur.title ??= h.title;
          cur.channelId ??= h.channelId;
          cur.channelName ??= h.channelName;
        }
      }
      const list = [...agg.values()];
      await rememberVideos(list.map((h) => ({ id: h.videoId, title: h.title, channelId: h.channelId, channelName: h.channelName })), true);
      for (let i = 0; i < list.length; i += 1000) {
        const rows = list.slice(i, i + 1000).map((h) => ({ user_id: userId, video_id: h.videoId, last_watched_at: h.time, watch_count: h.count }));
        await sql`
          INSERT INTO watch_history ${sql(rows, 'user_id', 'video_id', 'last_watched_at', 'watch_count')}
          ON CONFLICT (user_id, video_id) DO UPDATE SET
            last_watched_at = GREATEST(watch_history.last_watched_at, EXCLUDED.last_watched_at),
            watch_count = GREATEST(watch_history.watch_count, EXCLUDED.watch_count)`;
      }
      summary.history = list.length;
    }

    // ----- playlists -----
    for (const p of playlists) {
      let pid: number;
      if (p.special) {
        await sql`
          INSERT INTO playlists (user_id, title, special) VALUES (${userId}, ${p.special === 'liked' ? 'Mag ich' : 'Später ansehen'}, ${p.special})
          ON CONFLICT (user_id, special) DO NOTHING`;
        const [row] = await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND special = ${p.special}`;
        pid = Number(row.id);
      } else {
        const source = `takeout:${p.name}`;
        const [existing] = await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND source_id = ${source}`;
        if (existing) pid = Number(existing.id);
        else {
          const [row] = await sql<{ id: string }[]>`INSERT INTO playlists (user_id, title, source_id) VALUES (${userId}, ${p.name}, ${source}) RETURNING id`;
          pid = Number(row.id);
        }
      }
      await rememberVideos(p.items.map((i) => ({ id: i.videoId })), true);
      const [{ base }] = await sql<{ base: number }[]>`SELECT COALESCE(max(position), 0) AS base FROM playlist_items WHERE playlist_id = ${pid}`;
      const rows = p.items.map((it, idx) => ({
        playlist_id: pid,
        video_id: it.videoId,
        position: Number(base) + idx + 1,
        added_at: it.addedAt ?? new Date().toISOString(),
      }));
      for (let i = 0; i < rows.length; i += 1000) {
        await sql`INSERT INTO playlist_items ${sql(rows.slice(i, i + 1000), 'playlist_id', 'video_id', 'position', 'added_at')} ON CONFLICT DO NOTHING`;
      }
      summary.playlists.push({ name: p.special === 'liked' ? 'Mag ich' : p.special === 'watch_later' ? 'Später ansehen' : p.name, count: p.items.length });
    }

    await sql`UPDATE imports SET status = 'done', summary = ${sql.json(summary as any)}, finished_at = now() WHERE id = ${importId}`;
  } catch (e: any) {
    await sql`UPDATE imports SET status = 'failed', error = ${String(e?.message ?? e).slice(0, 500)}, summary = ${sql.json(summary as any)}, finished_at = now() WHERE id = ${importId}`;
  } finally {
    await Promise.all(files.map((f) => rm(f.path, { force: true })));
  }
}
