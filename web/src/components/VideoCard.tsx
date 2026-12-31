import { memo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, videoMeta, type ChannelItem, type FeedItem, type PlaylistItem, type VideoItem } from '../lib/api';
import { formatDuration, publishedLabel, shortThumb, thumb, viewsLabel } from '../lib/format';
import { Icon } from './Icon';
import { Avatar, Menu, useToast } from './ui';
import { SaveDialog } from './SaveDialog';
import { HoverPreview, useHoverPreview } from './HoverPreview';
import { useChannelBlock, useHideVideo } from '../lib/blocked';

export const videoHref = (v: VideoItem, list?: string) => (v.kind === 'short' ? `/shorts/${v.id}` : `/watch?v=${v.id}${list ? `&list=${list}` : ''}`);
const channelHref = (id?: string) => (id ? `/channel/${id}` : undefined);

/** Progress info for thumbnails: partial bar, or "watched" (>= 90 % or imported from Takeout). */
export function watchState(v: VideoItem): { pct: number; watched: boolean } | null {
  const p = v.progress;
  if (!p) return null;
  if (p.pos < 1) return { pct: 100, watched: true }; // imported – watched, position unknown
  const dur = p.dur || v.durationS;
  if (!dur) return { pct: 0, watched: false };
  const pct = Math.min(100, (p.pos / dur) * 100);
  return { pct: pct >= 90 ? 100 : pct, watched: pct >= 90 };
}

function WatchedBadge() {
  return (
    <span className="badge watched" title="Bereits gesehen">
      <Icon name="check" size={14} /> Gesehen
    </span>
  );
}

function Thumb({ v, q = 'hq', silent }: { v: VideoItem; q?: 'mq' | 'hq'; silent?: boolean }) {
  const preview = useHoverPreview(v);
  const [src, setSrc] = useState(v.thumbnail ?? thumb(v.id, q));
  const ws = watchState(v);
  return (
    <div className={`thumb ${ws?.watched ? 'is-watched' : ''}`} {...preview.bind}>
      <img src={src} alt="" loading="lazy" decoding="async" onError={() => src !== thumb(v.id, 'mq') && setSrc(thumb(v.id, 'mq'))} />
      {ws?.watched && <WatchedBadge />}
      {v.kind === 'live' && !v.durationS ? (
        <span className="badge live">
          <Icon name="live" size={14} /> LIVE
        </span>
      ) : v.kind === 'premiere' ? (
        <span className="badge">PREMIERE</span>
      ) : v.kind === 'upcoming' ? (
        <span className="badge">BALD</span>
      ) : v.durationS ? (
        <span className="badge">{formatDuration(v.durationS)}</span>
      ) : null}
      {ws && ws.pct > 0 && (
        <div className="progress">
          <div style={{ width: `${ws.pct}%` }} />
        </div>
      )}
      {preview.on && <HoverPreview v={v} silent={silent} />}
    </div>
  );
}

export function VideoMenuButton({ v, suggested, extra }: { v: VideoItem; /** offers "Nicht interessiert" */ suggested?: boolean; extra?: (close: () => void) => ReactNode }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const { block } = useChannelBlock();
  const { hide, unhide } = useHideVideo();
  const close = () => setAnchor(null);
  return (
    <>
      <button
        className={`icon-btn card-menu ${anchor ? 'open' : ''}`}
        aria-label="Aktionen"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setAnchor(anchor ? null : e.currentTarget);
        }}
      >
        <Icon name="more" />
      </button>
      {anchor && (
        <Menu anchor={anchor} onClose={close}>
          <button
            onClick={async () => {
              close();
              await api('/api/playlists/watch_later/items', { method: 'POST', body: { videoId: v.id, ...videoMeta(v) } });
              qc.invalidateQueries({ queryKey: ['playlists'] });
              toast('Zu „Später ansehen“ hinzugefügt');
            }}
          >
            <Icon name="clock" /> Zu „Später ansehen“ hinzufügen
          </button>
          <button
            onClick={() => {
              close();
              setSaveOpen(true);
            }}
          >
            <Icon name="save" /> In Playlist speichern
          </button>
          <button
            onClick={() => {
              close();
              void navigator.clipboard?.writeText(`${location.origin}${videoHref(v)}`);
              toast('Link kopiert');
            }}
          >
            <Icon name="share" /> Link kopieren
          </button>
          {suggested && (
            <button
              onClick={async () => {
                close();
                try {
                  await hide(v.id, v.channelId);
                  toast('Video ausgeblendet', { label: 'Rückgängig', onClick: () => void unhide(v.id) });
                } catch (e: any) {
                  toast(e.message);
                }
              }}
            >
              <Icon name="dislike" /> Nicht interessiert
            </button>
          )}
          {v.channelId && (
            <button
              onClick={async () => {
                close();
                await block(v.channelId!, v.channelName);
                toast(`${v.channelName ?? 'Kanal'} wird nicht mehr empfohlen`);
              }}
            >
              <Icon name="close" /> Kanal nicht empfehlen
            </button>
          )}
          {extra?.(close)}
        </Menu>
      )}
      {saveOpen && <SaveDialog video={v} onClose={() => setSaveOpen(false)} />}
    </>
  );
}

function ChannelLine({ v }: { v: VideoItem }) {
  const href = channelHref(v.channelId);
  return href ? <Link to={href} onClick={(e) => e.stopPropagation()}>{v.channelName}</Link> : <span>{v.channelName}</span>;
}

/** Small "KI" chip next to the metadata, like YouTube's "Neu"/"4K" badges. */
export function AiChip({ v }: { v: Pick<VideoItem, 'ai'> }) {
  if (!v.ai) return null;
  return (
    <span className={`ai-chip ${v.ai}`} title={v.ai === 'label' ? 'Mit KI erstellt (Angabe des Kanals)' : 'Laut Titel KI-generiert'}>
      KI
    </span>
  );
}

function Meta({ v }: { v: VideoItem }) {
  const views = viewsLabel(v);
  const pub = publishedLabel(v);
  return (
    <>
      {views}
      {views && pub && <span className="dot" />}
      {pub}
      <AiChip v={v} />
    </>
  );
}

/** Grid card (home, subscriptions, channel). */
export const VideoCard = memo(function VideoCard({ v, hideChannel, list }: { v: VideoItem; hideChannel?: boolean; list?: string }) {
  return (
    <div className="card">
      <Link to={videoHref(v, list)} className="thumb-link">
        <Thumb v={v} />
      </Link>
      <div className="card-meta">
        {!hideChannel && (
          <Link to={channelHref(v.channelId) ?? '#'}>
            <Avatar src={v.channelAvatar} name={v.channelName} channelId={v.channelId} />
          </Link>
        )}
        <div className="card-text">
          <Link to={videoHref(v, list)}>
            <h3 className="card-title" title={v.originalTitle ? `${v.title}\n\nOriginal: ${v.originalTitle}` : v.title}>
              {v.title || <span className="muted">Video nicht verfügbar</span>}
            </h3>
          </Link>
          <div className="card-sub">
            {!hideChannel && v.channelName && (
              <div>
                <ChannelLine v={v} />
              </div>
            )}
            <div>
              <Meta v={v} />
            </div>
          </div>
        </div>
        <VideoMenuButton v={v} suggested={!hideChannel} />
      </div>
    </div>
  );
});

/** Horizontal row (search results, history, playlists). */
export const VideoRow = memo(function VideoRow({ v, snippet, menuExtra, list }: { v: VideoItem; snippet?: string; menuExtra?: (close: () => void) => ReactNode; list?: string }) {
  return (
    <div className="row">
      <Link to={videoHref(v, list)} className="row-thumb">
        <Thumb v={v} />
      </Link>
      <div className="card-text">
        <div style={{ display: 'flex', gap: 8 }}>
          <Link to={videoHref(v, list)} style={{ flex: 1, minWidth: 0 }}>
            <h3 title={v.originalTitle ? `Original: ${v.originalTitle}` : undefined} className="card-title">{v.title || <span className="muted">Video nicht verfügbar</span>}</h3>
          </Link>
          <VideoMenuButton v={v} extra={menuExtra} />
        </div>
        <div className="card-sub" style={{ fontSize: 12 }}>
          <Meta v={v} />
        </div>
        {v.channelName && (
          <div className="row-channel">
            <Avatar src={v.channelAvatar} name={v.channelName} channelId={v.channelId} size={24} />
            <ChannelLine v={v} />
          </div>
        )}
        {snippet && <div className="row-snippet">{snippet}</div>}
      </div>
    </div>
  );
});

/** Compact row (watch page "up next"). */
export const CompactVideo = memo(function CompactVideo({ v }: { v: VideoItem }) {
  return (
    <div className="compact card">
      <Link to={videoHref(v)}>
        <Thumb v={v} q="mq" silent />
      </Link>
      <div className="card-text">
        <Link to={videoHref(v)}>
          <h3 title={v.originalTitle ? `Original: ${v.originalTitle}` : undefined} className="card-title">{v.title}</h3>
        </Link>
        <div className="card-sub">
          <div>
            <ChannelLine v={v} />
          </div>
          <div>
            <Meta v={v} />
          </div>
        </div>
      </div>
      <VideoMenuButton v={v} suggested />
    </div>
  );
});

export const ShortCard = memo(function ShortCard({ v }: { v: VideoItem }) {
  const [src, setSrc] = useState(v.thumbnail ?? shortThumb(v.id));
  const preview = useHoverPreview(v);
  const ws = watchState(v);
  return (
    <Link to={`/shorts/${v.id}`} className="short-card">
      <div className={`thumb ${ws?.watched ? 'is-watched' : ''}`} {...preview.bind}>
        <img src={src} alt="" loading="lazy" onError={() => setSrc(thumb(v.id))} />
        {ws?.watched && <WatchedBadge />}
        {ws && ws.pct > 0 && (
          <div className="progress">
            <div style={{ width: `${ws.pct}%` }} />
          </div>
        )}
        {preview.on && <HoverPreview v={v} />}
      </div>
      <div>
        <h3 title={v.originalTitle ? `Original: ${v.originalTitle}` : undefined} className="card-title" style={{ WebkitLineClamp: 2 }}>
          {v.title}
        </h3>
        <div className="card-sub">
          {viewsLabel(v)}
          <AiChip v={v} />
        </div>
      </div>
    </Link>
  );
});

export function ChannelRow({ c }: { c: ChannelItem }) {
  return (
    <Link to={`/channel/${c.id}`} className="channel-row">
      <div className="ch-avatar-wrap">
        <Avatar src={c.avatar} name={c.name} size={136} />
      </div>
      <div>
        <h3 className="card-title" style={{ fontSize: 18 }}>
          {c.name}
        </h3>
        <div className="card-sub" style={{ fontSize: 12 }}>
          {[c.handle, c.subscriberText].filter(Boolean).join(' • ')}
        </div>
      </div>
    </Link>
  );
}

export function PlaylistCard({ p }: { p: PlaylistItem }) {
  return (
    <Link to={`/playlist?list=${p.id}`} className="card">
      <div className="thumb">
        {p.thumbnail && <img src={p.thumbnail} alt="" loading="lazy" />}
        {p.videoCountText && (
          <span className="badge">
            <Icon name="playlist" size={14} style={{ verticalAlign: 'middle' }} /> {p.videoCountText}
          </span>
        )}
      </div>
      <div className="card-text">
        <h3 className="card-title">{p.title}</h3>
        <div className="card-sub">{p.channelName ?? 'Playlist'}</div>
      </div>
    </Link>
  );
}

export function FeedRow({ item }: { item: FeedItem }) {
  if (item.type === 'channel') return <ChannelRow c={item} />;
  if (item.type === 'playlist') return <div className="row" style={{ maxWidth: 360 }}><PlaylistCard p={item} /></div>;
  return <VideoRow v={item} />;
}

export function GridSkeleton({ n = 12 }: { n?: number }) {
  return (
    <div className="grid">
      {Array.from({ length: n }, (_, i) => (
        <div className="card" key={i}>
          <div className="thumb" />
          <div className="card-meta">
            <div className="card-avatar" />
            <div className="card-text">
              <div className="sk sk-line" style={{ width: '90%' }} />
              <div className="sk sk-line" style={{ width: '60%' }} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
