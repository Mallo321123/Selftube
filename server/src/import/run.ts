import yauzl from 'yauzl';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from '../db.js';
import { rememberVideos } from '../library.js';
import { ensureChannels } from '../yt/feeds.js';
import { addComments } from '../comments.js';
import { classify, type CommentEntry, type HistoryEntry, type PlaylistEntry, type SubEntry } from './parse.js';
import { isSqlite, parseAppJson, parseFreeTube, parseNewPipeDb, parseOpml, type Bundle } from './apps.js';
import { invalidateBlocked } from '../library.js';

const MAX_ENTRY = 400 * 1024 * 1024;
const INTERESTING = /\.(csv|json|html|db|opml|xml)$/i;

export interface UploadedFile { path: string; filename: string }

export interface ImportSummary {
  subscriptions: number;
  history: number;
  comments: number;
  playlists: { name: string; count: number }[];
  files: { name: string; result: string }[];
}

function readZipEntries(file: string, onEntry: (name: string, buf: Buffer) => Promise<void>): Promise<void> {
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
            onEntry(entry.fileName, Buffer.concat(chunks))
              .catch(() => {})
              .finally(() => zip.readEntry());
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** Parses all uploaded files and writes everything for one user. */
export async function runImport(importId: number, userId: number, files: UploadedFile[]): Promise<void> {
  const summary: ImportSummary = { subscriptions: 0, history: 0, comments: 0, playlists: [], files: [] };
  const subs: SubEntry[] = [];
  const history: HistoryEntry[] = [];
  const playlists: PlaylistEntry[] = [];
  const comments: CommentEntry[] = [];

  const blocked: SubEntry[] = [];
  const short = (name: string) => name.split('/').slice(-2).join('/');

  const takeBundle = (name: string, b: Bundle) => {
    subs.push(...b.subs);
    history.push(...b.history);
    playlists.push(...b.playlists);
    blocked.push(...b.blocked);
    const parts = [
      b.subs.length && `${b.subs.length} Abos`,
      b.history.length && `${b.history.length} Verlauf`,
      b.playlists.length && `${b.playlists.length} Playlists`,
      b.blocked.length && `${b.blocked.length} blockierte Kanäle`,
    ].filter(Boolean);
    summary.files.push({ name: short(name), result: `${b.source}: ${parts.join(', ') || 'keine Daten'}` });
  };

  const handle = async (name: string, buf: Buffer) => {
    // other apps first (recognized by content), then Google Takeout
    if (isSqlite(buf)) {
      const dir = await mkdtemp(path.join(tmpdir(), 'selftube-db-'));
      const file = path.join(dir, 'import.db');
      try {
        await writeFile(file, buf);
        return takeBundle(name, parseNewPipeDb(file));
      } catch (e: any) {
        summary.files.push({ name: short(name), result: `übersprungen (Datenbank nicht lesbar: ${e?.message ?? e})` });
        return;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    const text = buf.toString('utf8');
    const app = /\.(opml|xml)$/i.test(name) || /^\s*<\?xml[^>]*>\s*<opml/i.test(text) ? parseOpml(text) : /\.db$/i.test(name) ? parseFreeTube(text) : /\.json$/i.test(name) ? parseAppJson(text) : null;
    if (app) return takeBundle(name, app);
    if (/\.(db|opml|xml)$/i.test(name)) {
      summary.files.push({ name: short(name), result: 'übersprungen (Format nicht erkannt)' });
      return;
    }
    const c = classify(name, text);
    if (c.kind === 'subscriptions') subs.push(...c.data);
    else if (c.kind === 'history') history.push(...c.data);
    else if (c.kind === 'playlist') playlists.push(c.data);
    else if (c.kind === 'comments') comments.push(...c.data);
    if (c.kind !== 'skip' || /\.(csv|json)$/i.test(name) || /watch|verlauf/i.test(name)) {
      summary.files.push({
        name: short(name),
        result: c.kind === 'skip' ? `übersprungen (${c.reason})` : c.kind === 'playlist' ? `Playlist "${c.data.name}" (${c.data.items.length})` : `${{ history: 'Verlauf', subscriptions: 'Abos', comments: 'Kommentare' }[c.kind]} (${c.data.length})`,
      });
    }
  };

  try {
    for (const f of files) {
      if (/\.zip$/i.test(f.filename)) await readZipEntries(f.path, handle);
      else await handle(f.filename, await readFile(f.path));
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
        if (!cur) agg.set(h.videoId, { ...h, count: h.count ?? 1 });
        else if (h.timeUnknown && !cur.timeUnknown) {
          cur.count += h.count ?? 1; // a real timestamp beats a made-up one
        } else {
          if (cur.timeUnknown && !h.timeUnknown) {
            cur.timeUnknown = false;
            cur.time = h.time;
          }
          cur.count += h.count ?? 1;
          if (h.time > cur.time) {
            cur.time = h.time;
            if (h.position != null) cur.position = h.position;
          }
          cur.position ??= h.position;
          cur.duration ??= h.duration;
          cur.title ??= h.title;
          cur.channelId ??= h.channelId;
          cur.channelName ??= h.channelName;
        }
      }
      const list = [...agg.values()];
      await rememberVideos(list.map((h) => ({ id: h.videoId, title: h.title, channelId: h.channelId, channelName: h.channelName })), true);
      const toRow = (h: (typeof list)[number]) => ({
        user_id: userId,
        video_id: h.videoId,
        last_watched_at: h.time,
        watch_count: h.count,
        position_s: h.position ?? 0,
        duration_s: h.duration ?? null,
      });
      const dated = list.filter((h) => !h.timeUnknown).map(toRow);
      const undated = list.filter((h) => h.timeUnknown).map(toRow);
      for (let i = 0; i < dated.length; i += 1000) {
        await sql`
          INSERT INTO watch_history ${sql(dated.slice(i, i + 1000), 'user_id', 'video_id', 'last_watched_at', 'watch_count', 'position_s', 'duration_s')}
          ON CONFLICT (user_id, video_id) DO UPDATE SET
            position_s = CASE WHEN EXCLUDED.last_watched_at > watch_history.last_watched_at AND EXCLUDED.position_s > 0 THEN EXCLUDED.position_s ELSE watch_history.position_s END,
            duration_s = COALESCE(watch_history.duration_s, EXCLUDED.duration_s),
            last_watched_at = GREATEST(watch_history.last_watched_at, EXCLUDED.last_watched_at),
            watch_count = GREATEST(watch_history.watch_count, EXCLUDED.watch_count)`;
      }
      // without real timestamps only new videos are added; known ones keep their date
      for (let i = 0; i < undated.length; i += 1000) {
        await sql`
          INSERT INTO watch_history ${sql(undated.slice(i, i + 1000), 'user_id', 'video_id', 'last_watched_at', 'watch_count', 'position_s', 'duration_s')}
          ON CONFLICT (user_id, video_id) DO NOTHING`;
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
        const source = `${p.source ?? 'takeout'}:${p.name}`;
        const [existing] = await sql<{ id: string }[]>`SELECT id FROM playlists WHERE user_id = ${userId} AND source_id = ${source}`;
        if (existing) pid = Number(existing.id);
        else {
          const [row] = await sql<{ id: string }[]>`INSERT INTO playlists (user_id, title, source_id) VALUES (${userId}, ${p.name}, ${source}) RETURNING id`;
          pid = Number(row.id);
        }
      }
      await rememberVideos(p.items.map((i) => ({ id: i.videoId, title: i.title, channelId: i.channelId, channelName: i.channelName })), true);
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

    // ----- own comments (answers are looked up in the background) -----
    await addComments(userId, comments);
    summary.comments = comments.length;

    // ----- blocked channels (Selftube export) -----
    if (blocked.length) {
      const rows = blocked.map((b) => ({ user_id: userId, channel_id: b.channelId, name: b.name ?? null }));
      await sql`INSERT INTO blocked_channels ${sql(rows, 'user_id', 'channel_id', 'name')} ON CONFLICT DO NOTHING`;
      invalidateBlocked(userId);
    }

    await sql`UPDATE imports SET status = 'done', summary = ${sql.json(summary as any)}, finished_at = now() WHERE id = ${importId}`;
  } catch (e: any) {
    await sql`UPDATE imports SET status = 'failed', error = ${String(e?.message ?? e).slice(0, 500)}, summary = ${sql.json(summary as any)}, finished_at = now() WHERE id = ${importId}`;
  } finally {
    await Promise.all(files.map((f) => rm(f.path, { force: true })));
  }
}
