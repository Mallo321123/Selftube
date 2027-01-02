/** 'upcoming' = scheduled live stream, 'premiere' = scheduled or running premiere */
export type VideoKind = 'video' | 'short' | 'live' | 'upcoming' | 'premiere';

export interface VideoItem {
  type: 'video';
  id: string;
  title: string;
  channelId?: string;
  channelName?: string;
  channelAvatar?: string;
  durationS?: number;
  viewsText?: string;
  views?: number;
  publishedText?: string;
  publishedAt?: string;
  kind: VideoKind;
  /** start of a premiere or scheduled stream */
  scheduledAt?: string;
  thumbnail?: string;
  progress?: { pos: number; dur: number | null };
  /** 'label' = YouTube's "Mit KI erstellt" disclosure, 'title' = the title says so. */
  ai?: 'label' | 'title';
  /** set when DeArrow replaced the title */
  originalTitle?: string;
  watchedAt?: string;
}
export interface ChannelItem { type: 'channel'; id: string; name: string; avatar?: string; handle?: string; subscriberText?: string }
export interface PlaylistItem { type: 'playlist'; id: string; title: string; thumbnail?: string; videoCountText?: string; channelName?: string }
export type FeedItem = VideoItem | ChannelItem | PlaylistItem;

export interface Paged<T> { items: T[]; continuation?: string }

export type SbAction = 'auto' | 'manual' | 'show' | 'off';
export interface Settings {
  player: {
    autoplay: boolean;
    autoplayNext: boolean;
    hoverPreview: boolean;
    quality: 'auto' | '2160' | '1440' | '1080' | '720' | '480' | '360' | '240' | '144';
    codec: 'auto' | 'av1' | 'vp9' | 'h264';
    /** seconds loaded ahead */
    buffer: '30' | '60' | '120' | '300';
    speed: number;
    volume: number;
    muted: boolean;
    resume: boolean;
    captions: boolean;
    captionLang: string;
    theater: boolean;
    /** languages the user understands */
    languages: string[];
    /** dub for all other languages, "original" = never */
    dubLang: string;
  };
  content: { showVideos: boolean; showShorts: boolean; showLive: boolean; showPremieres: boolean; hideWatched: boolean; hideAi: boolean; relatedFromHistory: boolean };
  sponsorblock: { enabled: boolean; showInBar: boolean; categories: Record<string, SbAction> };
  extras: { dearrowTitles: boolean; dearrowThumbs: boolean; ryd: boolean };
  ui: { theme: 'system' | 'dark' | 'light'; history: boolean };
}

export interface User { id: number; username: string; isAdmin: boolean; settings: Settings }
export interface AuthStatus { user: User | null; setupRequired: boolean; registration: 'open' | 'closed'; googleEnabled: boolean }

/** Sheets of preview pictures, see lib/storyboard.ts */
export interface Storyboard { url: string; w: number; h: number; count: number; cols: number; rows: number; interval: number }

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
  isPremiere?: boolean;
  scheduledAt?: string;
  keywords: string[];
  chapters: { title: string; start: number }[];
  captions: { lang: string; name: string; url: string; auto: boolean }[];
  related: FeedItem[];
  storyboard?: Storyboard;
  chat?: 'live' | 'replay';
  aiLabel?: { header: string; body: string };
  originalTitle?: string;
  progress: { pos: number; dur: number | null } | null;
  subscribed: boolean;
  watchLater: boolean;
  liked: boolean;
  inPlaylists: string[];
  /** YouTube didn't answer – everything comes from the archive */
  offline?: boolean;
}

export interface Streams {
  source: string;
  /** server time to resolve the streams (about 0 when cached) */
  loadMs?: number;
  /** 360°/VR180 video */
  spherical?: boolean;
  isLive: boolean;
  durationS: number;
  dash: string | null;
  hls: string | null;
  progressive: { url: string; height?: number; mime: string }[];
  heights: number[];
  audioTracks: { lang: string; label?: string; original: boolean }[];
  /** played from the server archive */
  archived?: boolean;
  /** archived audio-only file (audio mode plays it instead of YouTube) */
  audio?: { url: string; mime: string } | null;
}

export type ArchiveQuality = '2160' | '1440' | '1080' | '720' | '480' | '360' | '240' | '144' | 'audio';

export interface ArchiveFile {
  id: number;
  videoId: string;
  quality: ArchiveQuality;
  status: 'queued' | 'downloading' | 'done' | 'error';
  progress: number;
  sizeBytes: number;
  height: number | null;
  mime: string | null;
  error: string | null;
  title: string | null;
  channelId: string | null;
  channelName: string | null;
  durationS: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ArchiveUsage {
  used: number;
  quota: number;
  custom: boolean;
}

export interface Segment { uuid: string; category: string; action: string; start: number; end: number }

export interface GoogleStatus {
  enabled: boolean;
  connected: boolean;
  channelTitle?: string | null;
  /** null = unknown */
  hasChannel?: boolean | null;
}

export interface Comment {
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
  /** answers to this reply, already loaded */
  replies?: Comment[];
  /** loads the replies, or those after `replies` */
  repliesToken?: string;
}

export interface ChannelDetails {
  id: string;
  name: string;
  handle?: string;
  avatar?: string;
  banner?: string;
  subscriberText?: string;
  videoCountText?: string;
  description?: string;
  subscribed: boolean;
  blocked: boolean;
  /** tabs the channel actually has */
  available?: string[];
}

export interface Subscription { id: string; name: string; avatar?: string; handle?: string; subscriberText?: string; latestAt?: string; lastError?: string }
export type PlaylistRole = 'owner' | 'editor' | 'viewer';
export interface Playlist {
  id: string;
  title: string;
  special: 'watch_later' | 'liked' | null;
  count: number;
  firstVideoId?: string;
  updatedAt: string;
  role: PlaylistRole;
  /** set for playlists shared with me */
  ownerName?: string | null;
  /** number of users the playlist is shared with */
  members: number;
}
export interface PlaylistMember { userId: number; username: string; role: 'editor' | 'viewer' }

export class ApiError extends Error {
  constructor(public status: number, message: string, public data?: any) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal; keepalive?: boolean } = {}): Promise<T> {
  const init: RequestInit = { method: opts.method ?? 'GET', signal: opts.signal, keepalive: opts.keepalive, credentials: 'same-origin', headers: {} };
  if (init.method !== 'GET') (init.headers as Record<string, string>)['x-selftube'] = '1';
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth')) window.dispatchEvent(new Event('st:unauthorized'));
    throw new ApiError(res.status, (data && data.error) || res.statusText, data);
  }
  return data as T;
}

export const videoMeta = (v: { id: string; title?: string; channelId?: string; channelName?: string; durationS?: number; kind?: VideoKind }) => ({
  title: v.title || undefined,
  channelId: v.channelId,
  channelName: v.channelName,
  durationS: v.durationS || undefined,
  kind: v.kind,
});
