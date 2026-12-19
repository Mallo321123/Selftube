// Converts the many youtubei.js node shapes into a few small, stable DTOs.
// Everything is defensive: YouTube changes its renderers often and a single
// broken item must never break a whole page.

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
  /** 'label' = YouTube's "Made with AI" disclosure, 'title' = the title says so. */
  ai?: 'label' | 'title';
  /** set when DeArrow replaced the title */
  originalTitle?: string;
}

export interface ChannelItem {
  type: 'channel';
  id: string;
  name: string;
  avatar?: string;
  handle?: string;
  subscriberText?: string;
}

export interface PlaylistItem {
  type: 'playlist';
  id: string;
  title: string;
  thumbnail?: string;
  videoCountText?: string;
  channelName?: string;
  firstVideoId?: string;
}

export type FeedItem = VideoItem | ChannelItem | PlaylistItem;

const ALLOWED_IMG = /^(i\d?\.ytimg\.com|yt\d?\.ggpht\.com|yt\d?\.googleusercontent\.com|lh\d\.googleusercontent\.com)$/;

/** Rewrites a YouTube image URL to go through our image proxy. */
export function proxImg(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url.startsWith('//') ? `https:${url}` : url);
    if (!ALLOWED_IMG.test(u.hostname)) return undefined;
    return `/img/${u.hostname}${u.pathname}${u.search}`;
  } catch {
    return undefined;
  }
}

export function txt(v: any): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v.text === 'string') return v.text;
  if (typeof v.toString === 'function') {
    const s = v.toString();
    if (s && s !== '[object Object]') return s;
  }
  return undefined;
}

export function parseDuration(t: string | undefined): number | undefined {
  if (!t) return undefined;
  const parts = t.trim().split(':').map((p) => Number(p));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function best(thumbs: any): string | undefined {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return undefined;
  const sorted = [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return sorted[0]?.url;
}

function smallest(thumbs: any): string | undefined {
  if (!Array.isArray(thumbs) || thumbs.length === 0) return undefined;
  const sorted = [...thumbs].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return sorted.find((t) => (t.width ?? 0) >= 48)?.url ?? sorted[0]?.url;
}

function findChannelId(node: any): string | undefined {
  try {
    const m = JSON.stringify(node).match(/"browseId":"(UC[\w-]{22})"/);
    return m?.[1];
  } catch {
    return undefined;
  }
}

function author(a: any): Pick<VideoItem, 'channelId' | 'channelName' | 'channelAvatar'> {
  if (!a) return {};
  const id = typeof a.id === 'string' && a.id.startsWith('UC') ? a.id : undefined;
  return {
    channelId: id,
    channelName: a.name && a.name !== 'N/A' ? a.name : undefined,
    channelAvatar: proxImg(smallest(a.thumbnails)),
  };
}

function lockup(n: any): FeedItem | null {
  const id: string | undefined = n.content_id;
  if (!id) return null;
  const meta = n.metadata;
  const title = txt(meta?.title) ?? '';
  const rows: any[] = meta?.metadata?.metadata_rows ?? [];
  const parts = rows.map((r) => (r.metadata_parts ?? []).map((p: any) => txt(p.text)).filter(Boolean) as string[]);
  const badges: any[] = [];
  for (const o of n.content_image?.overlays ?? []) for (const b of o.badges ?? []) badges.push(b);
  const badgeText = badges.map((b) => txt(b.text) ?? '').find(Boolean);
  const img = n.content_image?.image ?? n.content_image?.primary_thumbnail?.image;

  if (n.content_type === 'PLAYLIST' || n.content_type === 'PODCAST') {
    const countBadge = badges.map((b) => txt(b.text)).find((t) => t && /\d/.test(t));
    return {
      type: 'playlist',
      id,
      title,
      thumbnail: proxImg(best(img)),
      videoCountText: countBadge,
      channelName: parts[0]?.[0],
    };
  }
  if (n.content_type && n.content_type !== 'VIDEO') return null;

  const isLive = badges.some((b) => /LIVE/i.test(b.badge_style ?? '') || /^live$/i.test(txt(b.text) ?? ''));
  const upcoming = badges.some((b) => /^(anstehend|upcoming|bald)$/i.test(txt(b.text) ?? ''));
  const premiere = (upcoming || isLive) && parts.flat().some((p) => /^premiere/i.test(p));
  const avatar = meta?.image?.avatar?.image ?? meta?.image?.image;
  // [channel] then [views, date]; channel pages leave out the channel row
  const channelRow = parts.length >= 2 || parts[0]?.length === 1 ? parts[0] : undefined;
  const stats = (channelRow ? parts[1] : parts[0]) ?? [];
  return {
    type: 'video',
    id,
    title,
    channelName: channelRow?.[0],
    channelId: findChannelId(meta?.image) ?? findChannelId(meta?.metadata),
    channelAvatar: proxImg(smallest(avatar)),
    durationS: parseDuration(badgeText),
    viewsText: stats[0],
    publishedText: stats[1],
    kind: premiere ? 'premiere' : upcoming ? 'upcoming' : isLive ? 'live' : 'video',
    thumbnail: proxImg(best(img)),
  };
}

/** Normalizes one youtubei.js node. Returns null for unsupported/ad items. */
export function normalizeNode(n: any): FeedItem | null {
  if (!n || typeof n !== 'object') return null;
  try {
    switch (n.type) {
      case 'Video':
      case 'GridVideo':
      case 'CompactVideo':
      case 'PlaylistVideo':
      case 'PlaylistPanelVideo': {
        const id = n.video_id ?? n.id;
        if (!id) return null;
        const live = n.is_live || txt(n.duration) === 'LIVE' || n.badges?.some?.((b: any) => /LIVE/.test(b.style ?? ''));
        const upcoming = !!n.upcoming || n.is_upcoming;
        const durationS = n.duration?.seconds || parseDuration(txt(n.duration) ?? txt(n.length_text));
        // a premiere already has its length, a scheduled stream doesn't
        const premiere = (upcoming || live) && (!!n.is_premiere || (upcoming && !!durationS));
        return {
          type: 'video',
          id,
          title: txt(n.title) ?? '',
          ...author(n.author),
          durationS,
          viewsText: txt(n.short_view_count) || txt(n.view_count),
          publishedText: txt(n.published),
          kind: premiere ? 'premiere' : upcoming ? 'upcoming' : live ? 'live' : 'video',
          scheduledAt: n.upcoming instanceof Date ? n.upcoming.toISOString() : undefined,
          thumbnail: proxImg(best(n.thumbnails)),
        };
      }
      case 'ReelItem':
        if (!n.id) return null;
        return { type: 'video', id: n.id, title: txt(n.title) ?? '', viewsText: txt(n.views), kind: 'short', thumbnail: proxImg(best(n.thumbnails)) };
      case 'ShortsLockupView': {
        const id = n.on_tap_endpoint?.payload?.videoId;
        if (!id) return null;
        return {
          type: 'video',
          id,
          title: txt(n.overlay_metadata?.primary_text) ?? n.accessibility_text?.split(',')[0] ?? '',
          viewsText: txt(n.overlay_metadata?.secondary_text),
          kind: 'short',
          thumbnail: proxImg(best(n.thumbnail_view_model?.image ?? n.thumbnail)),
        };
      }
      case 'LockupView':
        return lockup(n);
      case 'Channel':
      case 'GridChannel': {
        const a = n.author ?? {};
        // YouTube currently puts the handle into subscriber_count and subscribers into video_count.
        const sc = txt(n.subscriber_count);
        const vc = txt(n.video_count);
        const handle = sc?.startsWith('@') ? sc : undefined;
        return {
          type: 'channel',
          id: n.id ?? a.id,
          name: a.name ?? txt(n.title) ?? '',
          avatar: proxImg(best(a.thumbnails)),
          handle,
          subscriberText: handle ? vc : sc,
        };
      }
      case 'Playlist':
      case 'GridPlaylist':
        return {
          type: 'playlist',
          id: n.id,
          title: txt(n.title) ?? '',
          thumbnail: proxImg(best(n.thumbnails ?? n.thumbnail_renderer?.thumbnail)),
          videoCountText: txt(n.video_count),
          channelName: n.author?.name,
          firstVideoId: n.first_videos?.[0]?.id,
        };
      case 'RichItem':
        return normalizeNode(n.content);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Flattens shelves/sections and normalizes everything inside. */
export function normalizeList(nodes: any[] | undefined | null): FeedItem[] {
  const out: FeedItem[] = [];
  const seen = new Set<string>();
  const visit = (n: any, depth: number) => {
    if (!n || depth > 6) return;
    const item = normalizeNode(n);
    if (item) {
      const key = `${item.type}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
      return;
    }
    const children = n.contents ?? n.items ?? n.content?.items ?? n.content?.contents ?? (n.content && !Array.isArray(n.content) ? [n.content] : undefined);
    if (Array.isArray(children)) for (const c of children) visit(c, depth + 1);
  };
  for (const n of nodes ?? []) visit(n, 0);
  return out;
}

export const isVideo = (i: FeedItem): i is VideoItem => i.type === 'video';
