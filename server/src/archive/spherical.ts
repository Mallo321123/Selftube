// Archive copies of 360°/VR180 videos. yt-dlp mostly gets YouTube's flattened
// front view, and ffmpeg drops the projection boxes (st3d/sv3d) when merging.
// So these videos are downloaded from the player's own sources (which deliver
// the whole panorama), merged with ffmpeg and get their projection boxes back.

import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { request } from 'undici';
import { config } from '../config.js';
import { ytDispatcher } from '../yt/client.js';
import { resumeBody, retryDropped } from '../util/resume.js';
import { encodeMesh, parseProjection } from '../yt/projection.js';
import type { ResolvedStreams, StreamFormat } from '../yt/streams.js';

// ---------- MP4 boxes ----------

interface Box {
  type: string;
  start: number;
  /** first byte after the header */
  body: number;
  end: number;
}

function* kids(buf: Buffer, start: number, end: number): Generator<Box> {
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    let header = 8;
    if (size === 1) {
      if (off + 16 > end) return;
      size = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    } else if (size === 0) size = end - off;
    if (size < header || off + size > end) return;
    yield { type: buf.toString('latin1', off + 4, off + 8), start: off, body: off + header, end: off + size };
    off += size;
  }
}
const kid = (buf: Buffer, parent: Box | undefined, type: string) => (parent ? [...kids(buf, parent.body, parent.end)].find((b) => b.type === type) : undefined);

/** VisualSampleEntry header (78 bytes after the box header) before its child boxes. */
const ENTRY_FIXED = 78;

/** The video track's sample entry and the boxes leading to it (outermost first). */
function videoEntry(moov: Buffer): Box[] | null {
  const root = [...kids(moov, 0, moov.length)].find((b) => b.type === 'moov');
  if (!root) return null;
  for (const trak of kids(moov, root.body, root.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = kid(moov, trak, 'mdia');
    const hdlr = kid(moov, mdia, 'hdlr');
    if (!hdlr || moov.toString('latin1', hdlr.body + 8, hdlr.body + 12) !== 'vide') continue;
    const minf = kid(moov, mdia, 'minf');
    const stbl = kid(moov, minf, 'stbl');
    const stsd = kid(moov, stbl, 'stsd');
    if (!stsd) return null;
    const entry = [...kids(moov, stsd.body + 8, stsd.end)][0];
    return entry ? [root, trak, mdia!, minf!, stbl!, stsd, entry] : null;
  }
  return null;
}

const entryKids = (buf: Buffer, entry: Box) => [...kids(buf, entry.body + ENTRY_FIXED, entry.end)];

/** The st3d and sv3d boxes (with headers) of a file's beginning, as YouTube sends them. */
export function projectionBoxes(head: Buffer): Buffer | null {
  const path = videoEntry(head);
  if (!path) return null;
  const found = entryKids(head, path[path.length - 1]).filter((b) => b.type === 'st3d' || b.type === 'sv3d');
  if (!found.some((b) => b.type === 'sv3d')) return null;
  return Buffer.concat(found.map((b) => head.subarray(b.start, b.end)));
}

/**
 * Adds the projection boxes to the video sample entry of a moov box. With
 * `shiftChunks` (moov before the media data) the chunk offsets move along.
 * Null if there is nothing to do.
 */
export function addProjection(moov: Buffer, extra: Buffer, shiftChunks: boolean): Buffer | null {
  const path = videoEntry(moov);
  if (!path) return null;
  const entry = path[path.length - 1];
  if (entryKids(moov, entry).some((b) => b.type === 'sv3d')) return null;
  const out = Buffer.concat([moov.subarray(0, entry.end), extra, moov.subarray(entry.end)]);
  for (const b of path) {
    if (b.body - b.start === 16) out.writeBigUInt64BE(out.readBigUInt64BE(b.start + 8) + BigInt(extra.length), b.start + 8);
    else out.writeUInt32BE(out.readUInt32BE(b.start) + extra.length, b.start);
  }
  if (shiftChunks) {
    const root = [...kids(out, 0, out.length)][0];
    for (const trak of kids(out, root.body, root.end)) {
      if (trak.type !== 'trak') continue;
      const stbl = kid(out, kid(out, kid(out, trak, 'mdia'), 'minf'), 'stbl');
      for (const t of ['stco', 'co64'] as const) {
        const box = kid(out, stbl, t);
        if (!box) continue;
        const n = out.readUInt32BE(box.body + 4);
        for (let i = 0; i < n; i++) {
          const at = box.body + 8 + i * (t === 'stco' ? 4 : 8);
          if (t === 'stco') out.writeUInt32BE(out.readUInt32BE(at) + extra.length, at);
          else out.writeBigUInt64BE(out.readBigUInt64BE(at) + BigInt(extra.length), at);
        }
      }
    }
  }
  return out;
}

/** Top-level boxes of a file (headers only). */
async function topLevel(file: string): Promise<Box[]> {
  const fh = await open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const out: Box[] = [];
    const h = Buffer.alloc(16);
    let off = 0;
    while (off + 8 <= size) {
      await fh.read(h, 0, 16, off);
      let len = h.readUInt32BE(0);
      let header = 8;
      if (len === 1) {
        len = Number(h.readBigUInt64BE(8));
        header = 16;
      } else if (len === 0) len = size - off;
      if (len < header || off + len > size) break;
      out.push({ type: h.toString('latin1', 4, 8), start: off, body: off + header, end: off + len });
      off += len;
    }
    return out;
  } finally {
    await fh.close();
  }
}

const MAX_MOOV = 256 * 1024 * 1024;

/** The moov box of an MP4 file, wherever it is. */
export async function readMoov(file: string): Promise<{ moov: Buffer; box: Box; beforeData: boolean } | null> {
  const top = await topLevel(file);
  const box = top.find((b) => b.type === 'moov');
  if (!box || box.end - box.start > MAX_MOOV) return null;
  const fh = await open(file, 'r');
  try {
    const moov = Buffer.alloc(box.end - box.start);
    await fh.read(moov, 0, moov.length, box.start);
    const mdat = top.find((b) => b.type === 'mdat');
    return { moov, box, beforeData: !!mdat && box.start < mdat.start };
  } finally {
    await fh.close();
  }
}

/** Writes the projection boxes into an MP4 file. False if it has them already or has no video. */
export async function writeProjection(file: string, extra: Buffer): Promise<boolean> {
  const m = await readMoov(file);
  if (!m) return false;
  const moov = addProjection(m.moov, extra, m.beforeData);
  if (!moov) return false;
  const tmp = `${file}.proj`;
  try {
    const size = (await stat(file)).size;
    const out = createWriteStream(tmp);
    const copy = async (start: number, end: number) => {
      if (end > start) await pipeline(createReadStream(file, { start, end: end - 1 }), out, { end: false });
    };
    await copy(0, m.box.start);
    await new Promise<void>((resolve, reject) => out.write(moov, (e) => (e ? reject(e) : resolve())));
    await copy(m.box.end, size);
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    await rename(tmp, file);
    return true;
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The mesh for the player (encoded), read from an archived file. */
export async function fileProjection(file: string): Promise<Buffer | null> {
  const m = await readMoov(file).catch(() => null);
  if (!m) return null;
  try {
    const mesh = parseProjection(m.moov);
    return mesh ? encodeMesh(mesh) : null;
  } catch {
    return null;
  }
}

// ---------- download ----------

const CODEC_ORDER = ['avc1', 'av01'];

/** Like yt-dlp's "-S res:Q,vcodec:h264,acodec:aac": best height up to the limit, H.264 first. Only MP4 panorama formats – MP4 carries the projection. */
export function pickFormats(s: Pick<ResolvedStreams, 'adaptive'>, maxHeight: number): { video: StreamFormat; audio: StreamFormat } | null {
  const videos = s.adaptive.filter((f) => f.hasVideo && !f.hasAudio && f.mime === 'video/mp4' && f.spherical);
  const audios = s.adaptive.filter((f) => f.hasAudio && !f.hasVideo && f.mime === 'audio/mp4');
  if (!videos.length || !audios.length) return null;
  const h = (f: StreamFormat) => f.height ?? 0;
  const fitting = videos.filter((f) => h(f) <= maxHeight);
  const pool = fitting.length ? fitting : videos.filter((f) => h(f) === Math.min(...videos.map(h)));
  const codec = (f: StreamFormat) => {
    const i = CODEC_ORDER.findIndex((c) => f.codecs.startsWith(c));
    return i < 0 ? CODEC_ORDER.length : i;
  };
  const video = [...pool].sort((a, b) => h(b) - h(a) || codec(a) - codec(b) || b.bitrate - a.bitrate)[0];
  // the original track of dubbed videos
  const original = audios.filter((f) => f.audioKind === 'original' || !f.audioLang);
  const audio = [...(original.length ? original : audios)].sort((a, b) => b.bitrate - a.bitrate)[0];
  return { video, audio };
}

const CHUNK = 8 * 1024 * 1024;

/** Downloads a googlevideo URL in range requests (whole-file requests get throttled). */
async function download(url: string, file: string, signal: AbortSignal, onBytes: (done: number, total: number) => void): Promise<void> {
  const out = createWriteStream(file);
  try {
    let done = 0;
    let total = Infinity;
    while (done < total) {
      let u = url;
      let res;
      const opts = { headers: { range: `bytes=${done}-${done + CHUNK - 1}` }, dispatcher: ytDispatcher, signal, headersTimeout: 30_000, bodyTimeout: 60_000 };
      for (let hop = 0; ; hop++) {
        res = await retryDropped(() => request(u, opts));
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hop < 4) {
          await res.body.dump();
          u = new URL(String(res.headers.location), u).toString();
          if (!/(^|\.)googlevideo\.com$/.test(new URL(u).hostname)) throw new Error('Umleitung auf fremden Server');
          continue;
        }
        break;
      }
      if (res.statusCode !== 206 && res.statusCode !== 200) {
        await res.body.dump();
        throw new Error(`HTTP ${res.statusCode} beim Download`);
      }
      const range = String(res.headers['content-range'] ?? '').match(/\/(\d+)$/);
      if (range) total = Number(range[1]);
      let got = 0;
      for await (const chunk of resumeBody(u, res, opts)) {
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        got += chunk.length;
        onBytes(done + got, total);
      }
      if (!got) throw new Error('Download brach ab');
      done += got;
      if (res.statusCode === 200 || !range) break; // whole file in one answer
    }
  } finally {
    await new Promise<void>((resolve) => out.end(() => resolve()));
  }
}

function mux(video: string, audio: string, out: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(config.archive.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', out], {
      stdio: ['ignore', 'ignore', 'pipe'],
      signal,
    });
    let err = '';
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg: ${err.trim().split('\n').pop() ?? code}`))));
  });
}

/**
 * Downloads a 360° video in the archive's quality into `dir/<id>.mp4`,
 * projection included. Progress goes from 0 to 1.
 */
export async function downloadSpherical(
  s: ResolvedStreams,
  opts: { id: string; maxHeight: number; dir: string; signal: AbortSignal; onProgress: (p: number) => void },
): Promise<void> {
  const pick = pickFormats(s, opts.maxHeight);
  if (!pick) throw new Error('Kein passendes 360°-Format');
  const video = `${opts.dir}/video.part.mp4`;
  const audio = `${opts.dir}/audio.part.m4a`;
  const out = `${opts.dir}/${opts.id}.mp4`;
  // weight by bitrate: video is most of the bytes
  const share = pick.video.bitrate / (pick.video.bitrate + pick.audio.bitrate || 1);
  await download(pick.video.url, video, opts.signal, (d, t) => opts.onProgress((d / t) * share * 0.98));
  await download(pick.audio.url, audio, opts.signal, (d, t) => opts.onProgress((share + (d / t) * (1 - share)) * 0.98));
  // the header with the projection is at the start of YouTube's files
  const fh = await open(video, 'r');
  let head: Buffer;
  try {
    const b = Buffer.alloc(4 * 1024 * 1024);
    const { bytesRead } = await fh.read(b, 0, b.length, 0);
    head = b.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
  const boxes = projectionBoxes(head);
  await mux(video, audio, out, opts.signal);
  await rm(video, { force: true });
  await rm(audio, { force: true });
  if (boxes) await writeProjection(out, boxes);
}
