// Offline copy of everything around an archived video: details, chapters,
// captions and thumbnail. Lives in the database, so a database backup covers it.

import { sql } from '../db.js';
import { getVideoDetails, type CaptionTrack, type VideoDetails } from '../yt/info.js';
import { fetchCaption, fetchThumb } from '../yt/assets.js';

/** A video can have dozens of caption languages – keep these, then whatever comes first. */
const MAX_CAPTIONS = 10;
const PREFERRED = ['de', 'en'];
const MAX_ATTEMPTS = 6;

export function pickCaptions(tracks: CaptionTrack[]): CaptionTrack[] {
  const rank = (c: CaptionTrack) => (PREFERRED.includes(c.lang.split('-')[0]) ? 0 : 1) * 2 + (c.auto ? 1 : 0);
  return [...tracks].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_CAPTIONS);
}

const captionUrl = (videoId: string, c: { lang: string; auto: boolean }) => `/api/archive/captions/${videoId}?lang=${encodeURIComponent(c.lang)}&auto=${c.auto ? 1 : 0}`;

/**
 * Saves the offline copy. Never replaces good data with worse: during a bot
 * check YouTube returns details without duration and captions.
 */
export async function saveMeta(videoId: string): Promise<void> {
  await sql`
    INSERT INTO archive_meta (video_id, attempts) VALUES (${videoId}, 1)
    ON CONFLICT (video_id) DO UPDATE SET attempts = archive_meta.attempts + 1, tried_at = now()`;

  const d = await getVideoDetails(videoId);
  if (!d.title) return; // deleted or private
  const { related: _r, captions, ...details } = d;
  const good = d.durationS > 0;
  await sql`
    UPDATE archive_meta SET details = ${good ? sql.json(details as any) : sql`coalesce(details, ${sql.json(details as any)})`}
    WHERE video_id = ${videoId}`;

  let missing = 0;
  const have = await sql<{ lang: string; auto: boolean }[]>`SELECT lang, auto FROM archive_captions WHERE video_id = ${videoId}`;
  for (const c of pickCaptions(captions)) {
    if (have.some((h) => h.lang === c.lang && h.auto === c.auto)) continue;
    try {
      const vtt = await fetchCaption(new URL(c.url, 'http://x').searchParams.get('u') ?? '');
      await sql`
        INSERT INTO archive_captions (video_id, lang, auto, name, vtt) VALUES (${videoId}, ${c.lang}, ${c.auto}, ${c.name}, ${vtt})
        ON CONFLICT DO NOTHING`;
    } catch {
      missing++;
    }
  }

  let [{ thumb }] = await sql<{ thumb: boolean }[]>`SELECT thumb IS NOT NULL AS thumb FROM archive_meta WHERE video_id = ${videoId}`;
  if (!thumb) {
    const t = await fetchThumb({ host: 'i.ytimg.com', id: videoId, name: 'maxresdefault', query: '' }).catch(() => null);
    if (t && !t.placeholder) {
      await sql`UPDATE archive_meta SET thumb = ${t.body}, thumb_type = ${t.type} WHERE video_id = ${videoId}`;
      thumb = true;
    }
  }
  await sql`UPDATE archive_meta SET complete = ${good && missing === 0 && thumb} WHERE video_id = ${videoId}`;
}

/** Completes missing offline copies, a few at a time (also for videos archived by older versions). */
export async function completeMeta(limit = 3): Promise<void> {
  const rows = await sql<{ video_id: string }[]>`
    SELECT DISTINCT f.video_id FROM archive_files f JOIN archive_items i ON i.file_id = f.id LEFT JOIN archive_meta m ON m.video_id = f.video_id
    WHERE f.status = 'done' AND (m.video_id IS NULL OR (NOT m.complete AND m.attempts < ${MAX_ATTEMPTS}
      AND m.tried_at < now() - make_interval(mins => 30 * m.attempts)))
    LIMIT ${limit}`;
  for (const r of rows) await saveMeta(r.video_id).catch(() => {});
}

/** Offline copies of videos nobody has archived any more. */
export async function cleanupMeta(): Promise<void> {
  await sql`
    DELETE FROM archive_meta m WHERE NOT EXISTS (
      SELECT 1 FROM archive_files f JOIN archive_items i ON i.file_id = f.id WHERE f.video_id = m.video_id)`;
}

/** The offline copy, if this user has archived the video. */
export async function archivedDetails(userId: number, videoId: string): Promise<VideoDetails | null> {
  const [r] = await sql<{ title: string | null; channel_id: string | null; channel_name: string | null; duration_s: number | null; details: any }[]>`
    SELECT f.title, f.channel_id, f.channel_name, f.duration_s, m.details
    FROM archive_items i JOIN archive_files f ON f.id = i.file_id LEFT JOIN archive_meta m ON m.video_id = f.video_id
    WHERE i.user_id = ${userId} AND f.video_id = ${videoId} AND f.status = 'done' LIMIT 1`;
  if (!r) return null;
  const captions = await sql<{ lang: string; auto: boolean; name: string }[]>`
    SELECT lang, auto, name FROM archive_captions WHERE video_id = ${videoId} ORDER BY auto, name`;
  return {
    // archived before offline copies existed: at least what we know from the list
    title: r.title ?? videoId,
    description: '',
    channelId: r.channel_id ?? undefined,
    channelName: r.channel_name ?? undefined,
    isLive: false,
    isUpcoming: false,
    keywords: [],
    chapters: [],
    ...r.details,
    id: videoId,
    durationS: r.details?.durationS || r.duration_s || 0,
    captions: captions.map((c) => ({ ...c, url: captionUrl(videoId, c) })),
    related: [],
  };
}

/** Fills gaps in YouTube's answer from the offline copy; local captions are preferred. */
export function mergeDetails(live: VideoDetails | null, saved: VideoDetails): VideoDetails & { offline?: boolean } {
  if (!live?.title) return { ...saved, related: live?.related ?? [], storyboard: undefined, chat: undefined, offline: true };
  const key = (c: CaptionTrack) => `${c.lang}|${c.auto}`;
  const local = new Map(saved.captions.map((c) => [key(c), c]));
  return {
    ...live,
    description: live.description || saved.description,
    durationS: live.durationS || saved.durationS,
    chapters: live.chapters.length ? live.chapters : saved.chapters,
    captions: live.captions.length ? live.captions.map((c) => local.get(key(c)) ?? c) : saved.captions,
  };
}

/** Details for the watch page: YouTube first, the user's archive when YouTube fails or is slow. */
export async function videoDetails(userId: number, videoId: string): Promise<VideoDetails & { offline?: boolean }> {
  const saved = await archivedDetails(userId, videoId);
  if (!saved) return getVideoDetails(videoId);
  let timer: NodeJS.Timeout | undefined;
  const live = await Promise.race([
    getVideoDetails(videoId).catch(() => null),
    new Promise<null>((r) => (timer = setTimeout(() => r(null), 6000))),
  ]);
  clearTimeout(timer);
  return mergeDetails(live, saved);
}
