import { randomBytes } from 'node:crypto';
import { TtlCache } from '../util/cache.js';
import { yt } from './client.js';
import { aiFromVideoInfo } from './ai.js';
import { rememberChat } from './livechat.js';
import { storyboardOf, type Storyboard } from './storyboard.js';
import { normalizeList, proxImg, txt, type FeedItem, type VideoItem } from './normalize.js';

export interface Chapter { title: string; start: number }
export interface CaptionTrack { lang: string; name: string; url: string; auto: boolean }

export interface VideoDetails {
  id: string;
  title: string;
  description: string;
  channelId?: string;
  channelName?: string;
  channelAvatar?: string;
  subscriberText?: string;
  viewsText?: string;
  views?: number;
  likes?: number;
  publishedText?: string;
  relativeDate?: string;
  durationS: number;
  isLive: boolean;
  isUpcoming: boolean;
  /** premiere instead of a live stream (scheduled or running) */
  isPremiere?: boolean;
  /** start of a premiere or scheduled stream */
  scheduledAt?: string;
  keywords: string[];
  chapters: Chapter[];
  captions: CaptionTrack[];
  related: FeedItem[];
  /** preview pictures for the seek bar */
  storyboard?: Storyboard;
  /** chat of a running or recorded stream */
  chat?: 'live' | 'replay';
  /** YouTube's "Made with AI" disclosure, if the creator set it. */
  aiLabel?: { header: string; body: string };
}

export interface Paged<T> { items: T[]; continuation?: string }

// ---------- continuation store (youtubei objects can't be serialized) ----------
const continuations = new TtlCache<any>(2000, 20 * 60_000);

function storeCont(obj: any): string | undefined {
  if (!obj?.has_continuation) return undefined;
  const token = randomBytes(12).toString('base64url');
  continuations.set(token, obj);
  return token;
}

export async function nextPage(token: string, pick: (o: any) => any[]): Promise<Paged<FeedItem>> {
  const prev = continuations.get(token);
  if (!prev) throw Object.assign(new Error('Fortsetzung abgelaufen'), { statusCode: 410 });
  const next = await prev.getContinuation();
  return { items: normalizeList(pick(next)), continuation: storeCont(next) };
}

// ---------- videos ----------
const detailsCache = new TtlCache<VideoDetails>(500, 30 * 60_000);

function parseChaptersFromDescription(desc: string): Chapter[] {
  const out: Chapter[] = [];
  for (const line of desc.split('\n')) {
    const m = line.match(/^\s*[([]?((?:\d{1,2}:)?\d{1,2}:\d{2})[)\]]?\s*[-–—:|]?\s*(.+)$/);
    if (!m) continue;
    const parts = m[1].split(':').map(Number);
    const start = parts.reduce((a, n) => a * 60 + n, 0);
    out.push({ start, title: m[2].trim() });
  }
  if (out.length < 3 || out[0].start !== 0) return [];
  for (let i = 1; i < out.length; i++) if (out[i].start <= out[i - 1].start) return [];
  return out;
}

function chaptersFromPlayerBar(info: any): Chapter[] {
  try {
    const maps: any[] = info.player_overlays?.decorated_player_bar?.player_bar?.markers_map ?? [];
    const chapters = maps.flatMap((m) => m?.value?.chapters ?? []);
    return chapters
      .map((c: any) => ({ title: txt(c.title) ?? '', start: Math.round((c.time_range_start_millis ?? 0) / 1000) }))
      .filter((c: Chapter) => c.title);
  } catch {
    return [];
  }
}

export function getVideoDetails(id: string): Promise<VideoDetails> {
  return detailsCache.wrap(id, async () => {
    const session = await yt();
    const info: any = await session.getInfo(id);
    const bi = info.basic_info ?? {};
    const pi = info.primary_info;
    const si = info.secondary_info;
    const owner = si?.owner;
    const description = txt(si?.description) ?? bi.short_description ?? '';
    let chapters = chaptersFromPlayerBar(info);
    if (chapters.length === 0) chapters = parseChaptersFromDescription(description);
    const captions: CaptionTrack[] = (info.captions?.caption_tracks ?? []).map((c: any) => ({
      lang: c.language_code,
      name: txt(c.name) ?? c.language_code,
      url: `/api/captions?u=${encodeURIComponent(c.base_url)}`,
      auto: c.kind === 'asr' || c.vss_id?.startsWith('a.'),
    }));
    const related = normalizeList(info.watch_next_feed ?? []);
    const ai = aiFromVideoInfo(info);
    return {
      id,
      title: txt(pi?.title) ?? bi.title ?? '',
      description,
      channelId: owner?.author?.id ?? bi.channel_id,
      channelName: owner?.author?.name ?? bi.author,
      channelAvatar: proxImg(owner?.author?.thumbnails?.[0]?.url),
      subscriberText: txt(owner?.subscriber_count),
      viewsText: txt(pi?.view_count?.view_count) ?? txt(pi?.view_count?.short_view_count),
      views: bi.view_count,
      likes: bi.like_count,
      publishedText: txt(pi?.published),
      relativeDate: txt(pi?.relative_date) === 'N/A' ? undefined : txt(pi?.relative_date),
      durationS: bi.duration ?? 0,
      isLive: !!bi.is_live,
      isUpcoming: !!bi.is_upcoming,
      isPremiere: (!!bi.is_upcoming || !!bi.is_live) && !bi.is_live_content,
      scheduledAt: bi.is_upcoming && bi.start_timestamp instanceof Date ? bi.start_timestamp.toISOString() : undefined,
      keywords: bi.keywords ?? [],
      chapters,
      captions,
      related,
      storyboard: storyboardOf(info, bi.duration ?? 0),
      chat: rememberChat(id, info),
      aiLabel: ai.ai ? { header: ai.header || 'Mit KI erstellt', body: ai.body ?? '' } : undefined,
    };
  }, (d) => (d.isUpcoming || d.isLive ? 60_000 : 30 * 60_000));
}

// ---------- comments ----------
export interface CommentDTO {
  id: string;
  author: string;
  authorId?: string;
  authorAvatar?: string;
  isOwner: boolean;
  text: string;
  published: string;
  likes?: string;
  replyCount?: string;
  pinned: boolean;
  hearted: boolean;
  /** answers to this reply that YouTube sent along */
  replies?: CommentDTO[];
  /** loads the replies, or those after `replies` */
  repliesToken?: string;
}

function commentDto(thread: any): CommentDTO | null {
  const c = thread.comment ?? thread;
  if (!c?.comment_id) return null;
  return {
    id: c.comment_id,
    author: c.author?.name ?? '',
    authorId: c.author?.id,
    authorAvatar: proxImg(c.author?.thumbnails?.[0]?.url),
    isOwner: !!c.author_is_channel_owner,
    text: txt(c.content) ?? '',
    published: c.published_time ?? '',
    likes: c.like_count,
    replyCount: c.reply_count,
    pinned: !!c.is_pinned,
    hearted: !!c.is_hearted,
    repliesToken: thread.has_replies ? storeReplies(thread) : undefined,
  };
}

/** `more`: the first replies were delivered already, the token continues after them. */
function storeReplies(thread: any, more = false): string {
  const token = randomBytes(12).toString('base64url');
  continuations.set(`r:${token}`, { thread, more });
  return token;
}

/**
 * Replies are threads themselves (answers to answers, up to three levels).
 * YouTube sends the first ones of each level along.
 */
export function replyDto(thread: any): CommentDTO | null {
  const c = commentDto({ comment: thread.comment ?? thread });
  if (!c || !thread.has_replies) return c;
  if (!thread.replies) return { ...c, repliesToken: storeReplies(thread) };
  return { ...c, replies: replyList(thread), repliesToken: thread.has_continuation ? storeReplies(thread, true) : undefined };
}
const replyList = (page: any) => (page.replies ?? []).map(replyDto).filter(Boolean) as CommentDTO[];

export async function getComments(id: string, sort: 'TOP_COMMENTS' | 'NEWEST_FIRST', token?: string) {
  let page: any;
  if (token) {
    const prev = continuations.get(token);
    if (!prev) throw Object.assign(new Error('Fortsetzung abgelaufen'), { statusCode: 410 });
    page = await prev.getContinuation();
  } else {
    page = await (await yt()).getComments(id, sort).catch((e: any) => {
      // running streams and videos with comments turned off
      if (/did not have any content/.test(String(e?.message))) return { contents: [] };
      throw e;
    });
  }
  const items = (page.contents ?? []).map(commentDto).filter(Boolean) as CommentDTO[];
  const countText = txt(page.header?.comments_count) ?? txt(page.header?.count);
  return { items, continuation: storeCont(page), countText };
}

export async function getReplies(token: string) {
  const stored = continuations.get(`r:${token}`);
  if (!stored) throw Object.assign(new Error('Fortsetzung abgelaufen'), { statusCode: 410 });
  const { thread, more } = stored;
  let page = thread;
  if (more) page = await thread.getContinuation();
  else if (!thread.is_prepopulated) await thread.getReplies();
  return { items: replyList(page), continuation: page.replies && page.has_continuation ? storeReplies(page, true) : undefined };
}

// ---------- search ----------
export async function search(q: string, filters: Record<string, any>): Promise<Paged<FeedItem>> {
  const res: any = await (await yt()).search(q, filters);
  return { items: normalizeList(res.results ?? []), continuation: storeCont(res) };
}

export async function suggestions(q: string): Promise<string[]> {
  try {
    return await (await yt()).getSearchSuggestions(q);
  } catch {
    return [];
  }
}

// ---------- channels ----------
export interface ChannelDetails {
  id: string;
  name: string;
  handle?: string;
  avatar?: string;
  banner?: string;
  subscriberText?: string;
  videoCountText?: string;
  description?: string;
  tabs: string[];
  /** Tabs this channel actually has (e.g. no "streams" if it never went live). */
  available: ChannelTab[];
}

const channelCache = new TtlCache<{ details: ChannelDetails; ch: any }>(300, 30 * 60_000);

const handleCache = new TtlCache<string>(2000, 24 * 3600_000);

export async function resolveChannelId(idOrHandle: string): Promise<string> {
  if (/^UC[\w-]{22}$/.test(idOrHandle)) return idOrHandle;
  const handle = idOrHandle.startsWith('@') ? idOrHandle : `@${idOrHandle}`;
  return handleCache.wrap(handle.toLowerCase(), async () => {
    const notFound = () => Object.assign(new Error('Kanal nicht gefunden'), { statusCode: 404 });
    const resolve = async (): Promise<any> => (await yt()).resolveURL(`https://www.youtube.com/@${encodeURIComponent(handle.slice(1))}`);
    const ep = await resolve().catch((e) => {
      if (/status code 404/.test(String(e?.message))) throw notFound();
      return resolve(); // fails now and then for no reason
    });
    const id = ep?.payload?.browseId;
    if (!id) throw notFound();
    return id as string;
  });
}

export type ChannelTab = 'videos' | 'shorts' | 'streams' | 'playlists';

function availableTabs(ch: any): ChannelTab[] {
  const has = (k: string) => {
    try {
      return !!ch[k];
    } catch {
      return false;
    }
  };
  const out: ChannelTab[] = [];
  if (has('has_videos')) out.push('videos');
  if (has('has_shorts')) out.push('shorts');
  if (has('has_live_streams')) out.push('streams');
  if (has('has_playlists')) out.push('playlists');
  return out;
}

async function loadChannel(id: string) {
  return channelCache.wrap(id, async () => {
    const ch: any = await (await yt()).getChannel(id);
    const md = ch.metadata ?? {};
    const header = ch.header;
    const rows: any[] = header?.content?.metadata?.metadata_rows ?? [];
    const parts: string[] = rows.flatMap((r) => (r.metadata_parts ?? []).map((p: any) => txt(p.text))).filter(Boolean);
    const banner = header?.content?.banner?.image ?? header?.banner;
    const bannerUrl = Array.isArray(banner) ? [...banner].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url : undefined;
    const avatar = header?.content?.image?.avatar?.image ?? md.avatar;
    const details: ChannelDetails = {
      id,
      name: md.title ?? header?.page_title ?? '',
      handle: parts.find((p) => p.startsWith('@')) ?? md.vanity_channel_url?.split('/').pop(),
      avatar: proxImg(Array.isArray(avatar) ? avatar[0]?.url : undefined),
      banner: proxImg(bannerUrl),
      subscriberText: parts.find((p) => /abonn|subscri/i.test(p)),
      videoCountText: parts.find((p) => /video/i.test(p)),
      description: md.description,
      tabs: (ch.tabs ?? []).map((t: string) => t.toLowerCase()),
      available: availableTabs(ch),
    };
    return { details, ch };
  });
}

export async function getChannel(id: string): Promise<ChannelDetails> {
  return (await loadChannel(id)).details;
}

export interface ChannelAbout {
  description?: string;
  subscriberText?: string;
  videoCountText?: string;
}

const aboutCache = new TtlCache<ChannelAbout>(300, 30 * 60_000);

/** "About" panel: the channel data itself only has a shortened description. */
export function getChannelAbout(id: string): Promise<ChannelAbout> {
  return aboutCache.wrap(id, async () => {
    const { ch } = await loadChannel(id);
    const about: any = await ch.getAbout();
    const m = about?.metadata ?? about;
    return {
      description: txt(m?.description)?.trim() || undefined,
      subscriberText: txt(m?.subscriber_count),
      videoCountText: txt(m?.video_count),
    };
  });
}


export async function getChannelTab(id: string, tab: ChannelTab): Promise<Paged<FeedItem>> {
  const { ch, details } = await loadChannel(id);
  // A channel that never streamed (or has no shorts) simply has no such tab.
  if (!details.available.includes(tab)) return { items: [] };
  let page: any;
  if (tab === 'videos') page = await ch.getVideos();
  else if (tab === 'shorts') page = await ch.getShorts();
  else if (tab === 'streams') page = await ch.getLiveStreams();
  else page = await ch.getPlaylists();
  const raw = tab === 'playlists' ? page.playlists ?? page.current_tab?.content?.contents : page.videos;
  const items = normalizeList(raw ?? []).map((i) => {
    if (i.type !== 'video') return i;
    const v = i as VideoItem;
    return { ...v, channelId: v.channelId ?? id, channelName: details.name || v.channelName, kind: tab === 'shorts' ? 'short' : tab === 'streams' && v.kind === 'video' ? 'live' : v.kind } as VideoItem;
  });
  return { items, continuation: storeCont(page) };
}

// ---------- youtube playlists ----------
export async function getYtPlaylist(id: string) {
  const p: any = await (await yt()).getPlaylist(id);
  return {
    id,
    title: p.info?.title ?? '',
    author: p.info?.author?.name,
    authorId: p.info?.author?.id,
    description: p.info?.description ?? '',
    totalText: p.info?.total_items,
    items: normalizeList(p.items ?? p.videos ?? []),
    continuation: storeCont(p),
  };
}
