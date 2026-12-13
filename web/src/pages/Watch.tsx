import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Comment, type VideoDetails, type VideoItem } from '../lib/api';
import { useAuth } from '../lib/auth';
import { compactNumber, countdown, formatDuration, startLabel, thumb } from '../lib/format';
import { loadShaka, prefetchStreams } from '../lib/streams';
import { Player } from '../components/Player';
import { CompactVideo, videoHref } from '../components/VideoCard';
import { SaveDialog } from '../components/SaveDialog';
import { RichText, seekTo } from '../components/RichText';
import { Transcript } from '../components/Transcript';
import { ArchiveActions } from '../components/ArchiveActions';
import { Icon } from '../components/Icon';
import { Avatar, ErrorBox, Menu, Sentinel, Spinner, useDocumentTitle, useToast } from '../components/ui';

function parseT(t: string | null): number | undefined {
  if (!t) return undefined;
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/);
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

function SubscribeButton({ channelId, channelName, subscribed }: { channelId?: string; channelName?: string; subscribed: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = useState(subscribed);
  const toast = useToast();
  useEffect(() => setState(subscribed), [subscribed]);
  if (!channelId) return null;
  const toggle = async () => {
    const next = !state;
    setState(next);
    try {
      if (next) await api('/api/subscriptions', { method: 'POST', body: { channelId, name: channelName } });
      else await api(`/api/subscriptions/${channelId}`, { method: 'DELETE' });
      toast(next ? `${channelName ?? 'Kanal'} abonniert` : 'Abo entfernt');
      qc.invalidateQueries({ queryKey: ['subscriptions'] });
      qc.invalidateQueries({ queryKey: ['feed'] });
      qc.invalidateQueries({ queryKey: ['home'] });
    } catch (e: any) {
      setState(!next);
      toast(e.message);
    }
  };
  return (
    <button className={`pill ${state ? '' : 'primary'}`} onClick={toggle}>
      {state && <Icon name="bell" size={20} />}
      {state ? 'Abonniert' : 'Abonnieren'}
    </button>
  );
}

/** In place of the player until a premiere or stream begins. */
function Upcoming({ d }: { d: VideoDetails }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const at = d.scheduledAt ? Date.parse(d.scheduledAt) : null;
  const when = at ? startLabel(d.scheduledAt!) : null;
  return (
    <div className="player-shell p-upcoming">
      <img src={thumb(d.id, 'maxres')} alt="" />
      <div className="p-upcoming-box">
        <div className="p-upcoming-kind">{d.isPremiere ? 'Premiere' : 'Livestream'}</div>
        <div className="p-upcoming-count">{at && at > now ? `beginnt ${countdown(at - now)}` : at ? 'beginnt gleich …' : 'hat noch nicht begonnen'}</div>
        {when && <div>{when[0].toUpperCase() + when.slice(1)}</div>}
        <div className="p-upcoming-hint">Die Seite startet das Video von selbst.</div>
      </div>
    </div>
  );
}

function Description({ d }: { d: VideoDetails }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`desc ${open ? '' : 'collapsed'}`} onClick={() => !open && setOpen(true)}>
      <div className="desc-head">
        {d.viewsText ?? (d.views ? `${compactNumber(d.views)} Aufrufe` : '')} {d.publishedText ? ` ${d.publishedText}` : ''}
        {d.relativeDate && !open ? <span className="muted"> ({d.relativeDate})</span> : null}
      </div>
      {d.aiLabel && (
        <div className="ai-label">
          <span className="ai-chip label">KI</span>
          <div>
            <div style={{ fontWeight: 500 }}>{d.aiLabel.header}</div>
            {d.aiLabel.body && <div className="muted">{d.aiLabel.body}</div>}
          </div>
        </div>
      )}
      <div className="desc-text">
        <RichText text={d.description || 'Keine Beschreibung'} />
      </div>
      {open && d.chapters.length > 1 && (
        <>
          <h3 style={{ margin: '16px 0 0', fontSize: 16 }}>Kapitel</h3>
          <div className="chapters">
            {d.chapters.map((c) => (
              <button key={c.start} className="chapter" onClick={(e) => (e.stopPropagation(), seekTo(c.start))}>
                <img src={thumb(d.id, 'mq')} alt="" style={{ width: 120, borderRadius: 4, marginBottom: 6, display: 'none' }} />
                <div style={{ fontWeight: 500 }}>{c.title}</div>
                <div className="t">{formatDuration(c.start)}</div>
              </button>
            ))}
          </div>
        </>
      )}
      <button style={{ fontWeight: 500, marginTop: 8 }} onClick={(e) => (e.stopPropagation(), setOpen(!open))}>
        {open ? 'Weniger anzeigen' : '…mehr'}
      </button>
    </div>
  );
}

function CommentItem({ c, videoId, reply, googleConnected }: { c: Comment; videoId: string; reply?: boolean; googleConnected: boolean }) {
  const [showReplies, setShowReplies] = useState(false);
  const replies = useInfiniteQuery({
    queryKey: ['replies', c.id],
    queryFn: ({ pageParam }) => api<{ items: Comment[]; continuation?: string }>(`/api/comments/replies?t=${encodeURIComponent(pageParam)}`),
    initialPageParam: c.repliesToken ?? '',
    getNextPageParam: (l) => l.continuation,
    enabled: showReplies && !!c.repliesToken,
  });
  const [replying, setReplying] = useState(false);
  return (
    <div className={`comment ${reply ? 'reply' : ''}`}>
      <Link to={c.authorId ? `/channel/${c.authorId}` : '#'}>
        <Avatar src={c.authorAvatar} name={c.author} size={reply ? 24 : 40} />
      </Link>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div>
          <span className={`comment-author ${c.isOwner ? 'owner-badge' : ''}`}>{c.author}</span> <span className="muted" style={{ fontSize: 12 }}>{c.published}</span>
          {c.pinned && <span className="muted" style={{ fontSize: 12 }}> · Angepinnt</span>}
        </div>
        <div className="comment-text">
          <RichText text={c.text} />
        </div>
        <div className="comment-bar">
          <Icon name="like" size={16} /> {c.likes && c.likes !== '0' ? c.likes : ''}
          {c.hearted && <span title="Vom Creator mit Herz markiert">❤</span>}
          {googleConnected && !reply && (
            <button className="pill sm" style={{ background: 'none' }} onClick={() => setReplying(!replying)}>
              Antworten
            </button>
          )}
        </div>
        {replying && <CommentBox videoId={videoId} parentId={c.id} onDone={() => setReplying(false)} />}
        {c.repliesToken && !reply && (
          <button className="replies-btn" onClick={() => setShowReplies(!showReplies)}>
            <Icon name="expand" size={20} style={{ transform: showReplies ? 'rotate(180deg)' : undefined }} />
            {c.replyCount} {c.replyCount === '1' ? 'Antwort' : 'Antworten'}
          </button>
        )}
        {showReplies && (
          <div style={{ marginTop: 8 }}>
            {replies.data?.pages.flatMap((p) => p.items).map((r) => (
              <CommentItem key={r.id} c={r} videoId={videoId} reply googleConnected={googleConnected} />
            ))}
            {replies.isFetching && <Spinner />}
            {replies.hasNextPage && !replies.isFetching && (
              <button className="replies-btn" onClick={() => replies.fetchNextPage()}>
                Weitere Antworten anzeigen
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CommentBox({ videoId, parentId, onDone }: { videoId: string; parentId?: string; onDone?: () => void }) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(!!parentId);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { user } = useAuth();
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/api/google/comment/${videoId}`, { method: 'POST', body: { text, parentId } });
      setText('');
      toast(parentId ? 'Antwort gepostet' : 'Kommentar gepostet');
      onDone?.();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="comment" style={{ marginTop: parentId ? 8 : 0 }}>
      <Avatar name={user?.username} size={parentId ? 24 : 40} />
      <div style={{ flex: 1 }}>
        <textarea className="underline-input" rows={1} placeholder={parentId ? 'Antworten…' : 'Kommentieren…'} value={text} onFocus={() => setFocused(true)} onChange={(e) => setText(e.target.value)} />
        {focused && (
          <div className="dialog-actions" style={{ padding: '8px 0 0' }}>
            <button className="pill" style={{ background: 'none' }} onClick={() => (setFocused(false), setText(''), onDone?.())}>
              Abbrechen
            </button>
            <button className="pill blue" disabled={!text.trim() || busy} onClick={submit}>
              {parentId ? 'Antworten' : 'Kommentieren'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Comments({ videoId }: { videoId: string }) {
  const [sort, setSort] = useState<'top' | 'new'>('top');
  const google = useQuery({ queryKey: ['google'], queryFn: () => api<{ enabled: boolean; connected: boolean; hasChannel?: boolean | null }>('/api/google/status'), staleTime: 10 * 60_000 });
  const q = useInfiniteQuery({
    queryKey: ['comments', videoId, sort],
    queryFn: ({ pageParam }) => api<{ items: Comment[]; continuation?: string; countText?: string }>(`/api/videos/${videoId}/comments?sort=${sort}${pageParam ? `&c=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (l) => l.continuation,
    staleTime: 5 * 60_000,
  });
  const canComment = !!google.data?.connected && google.data.hasChannel !== false;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="comments">
      <div className="comments-head">
        <h2>{q.data?.pages[0]?.countText ? `${q.data.pages[0].countText} Kommentare` : 'Kommentare'}</h2>
        <button className="pill sm" style={{ background: 'none' }} onClick={(e) => setAnchor(e.currentTarget)}>
          <Icon name="sliders" /> Sortieren nach
        </button>
        {anchor && (
          <Menu anchor={anchor} align="left" onClose={() => setAnchor(null)}>
            <button onClick={() => (setSort('top'), setAnchor(null))} style={{ fontWeight: sort === 'top' ? 500 : 400 }}>
              Top-Kommentare
            </button>
            <button onClick={() => (setSort('new'), setAnchor(null))} style={{ fontWeight: sort === 'new' ? 500 : 400 }}>
              Neueste zuerst
            </button>
          </Menu>
        )}
      </div>
      {canComment && <CommentBox videoId={videoId} />}
      {google.data?.connected && !canComment && (
        <p className="muted">
          Zum Kommentieren braucht dein verknüpftes Google-Konto einen YouTube-Kanal. <Link to="/settings/account" style={{ textDecoration: 'underline' }}>So geht’s</Link>
        </p>
      )}
      {q.error && <div className="muted">Kommentare konnten nicht geladen werden.</div>}
      {items.map((c) => (
        <CommentItem key={c.id} c={c} videoId={videoId} googleConnected={canComment} />
      ))}
      <Sentinel onVisible={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()} disabled={!q.hasNextPage} />
      {q.isFetching && <Spinner />}
    </section>
  );
}

interface PlaylistCtx {
  id: string;
  title: string;
  items: VideoItem[];
}

function usePlaylist(list: string | null) {
  return useQuery({
    queryKey: ['watch-playlist', list],
    enabled: !!list,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<PlaylistCtx> => {
      if (/^\d+$/.test(list!) || list === 'watch_later' || list === 'liked') {
        const p = await api<{ id: string; title: string; items: VideoItem[] }>(`/api/playlists/${list}`);
        return { id: list!, title: p.title, items: p.items };
      }
      const p = await api<{ title: string; items: VideoItem[] }>(`/api/yt-playlists/${list}`);
      return { id: list!, title: p.title, items: p.items.filter((i) => i.type === 'video') };
    },
  });
}

function PlaylistPanel({ pl, current }: { pl: PlaylistCtx; current: string }) {
  const idx = pl.items.findIndex((i) => i.id === current);
  return (
    <div className="pl-panel">
      <div className="pl-panel-head">
        <div style={{ fontSize: 20, fontWeight: 700 }}>{pl.title}</div>
        <div className="muted" style={{ fontSize: 12 }}>
          {idx + 1} / {pl.items.length}
        </div>
      </div>
      <div className="pl-panel-list">
        {pl.items.map((v, i) => (
          <Link key={v.id} to={videoHref(v, pl.id)} className={`pl-panel-item ${v.id === current ? 'active' : ''}`} ref={v.id === current ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
            <span className="idx">{v.id === current ? '▶' : i + 1}</span>
            <div className="thumb">
              <img src={thumb(v.id, 'mq')} alt="" loading="lazy" />
            </div>
            <div className="card-text">
              <div className="card-title" style={{ fontSize: 14, lineHeight: '20px' }}>
                {v.title || 'Video'}
              </div>
              <div className="card-sub" style={{ fontSize: 12 }}>
                {v.channelName}
              </div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export function Watch() {
  const [params] = useSearchParams();
  const id = params.get('v') ?? '';
  const list = params.get('list');
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { settings, updateSettings, status } = useAuth();
  const q = useQuery({
    queryKey: ['video', id],
    queryFn: () => api<VideoDetails>(`/api/videos/${id}`),
    enabled: /^[\w-]{11}$/.test(id),
    placeholderData: keepPreviousData,
    staleTime: 10 * 60_000,
    // waiting for a premiere or stream: look again, more often shortly before the start
    refetchInterval: (query) => {
      const v = query.state.data;
      if (!v?.isUpcoming) return false;
      const left = v.scheduledAt ? Date.parse(v.scheduledAt) - Date.now() : 0;
      return left > 10 * 60_000 ? 5 * 60_000 : 30_000;
    },
  });
  // resolve the streams while the details are still loading
  useEffect(() => {
    if (!/^[\w-]{11}$/.test(id)) return;
    prefetchStreams(id);
    void loadShaka().catch(() => {});
  }, [id]);
  const pl = usePlaylist(list);
  const d = q.data && q.data.id === id ? q.data : q.data;
  useDocumentTitle(d?.title);
  const [saveOpen, setSaveOpen] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const wide = useMediaQuery('(min-width: 1017px)');
  const [shareAnchor, setShareAnchor] = useState<HTMLElement | null>(null);
  const [liked, setLiked] = useState(false);
  useEffect(() => setLiked(!!d?.liked), [d?.id, d?.liked]);

  // Start position: ?t= wins, otherwise resume from synced history
  const startAt = useMemo(() => {
    const t = parseT(params.get('t'));
    if (t != null) return t;
    if (!d || !settings?.player.resume || !d.progress) return undefined;
    const dur = d.progress.dur || d.durationS;
    if (d.progress.pos > 5 && (!dur || d.progress.pos < dur * 0.95)) return d.progress.pos;
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.id]);

  const related = (d?.related ?? []).filter((r): r is VideoItem => r.type === 'video');
  const next = useMemo(() => {
    if (pl.data) {
      const idx = pl.data.items.findIndex((i) => i.id === id);
      const n = pl.data.items[idx + 1];
      if (n) return { id: n.id, title: n.title, channelName: n.channelName, href: videoHref(n, pl.data.id) };
      return null;
    }
    const n = related.find((r) => r.kind === 'video');
    return n ? { id: n.id, title: n.title, channelName: n.channelName, href: videoHref(n) } : null;
  }, [pl.data, related, id]);
  const prev = useMemo(() => {
    if (!pl.data) return null;
    const idx = pl.data.items.findIndex((i) => i.id === id);
    const p = pl.data.items[idx - 1];
    return p ? videoHref(p, pl.data.id) : null;
  }, [pl.data, id]);

  const onNext = useCallback(() => next && nav(next.href), [next, nav]);
  const onPrev = useCallback(() => prev && nav(prev), [prev, nav]);
  const theater = !!settings?.player.theater;
  const toggleTheater = useCallback(() => void updateSettings((s) => ({ ...s, player: { ...s.player, theater: !s.player.theater } })), [updateSettings]);

  const votes = useQuery({
    queryKey: ['ryd', id],
    queryFn: () => api<{ likes: number; dislikes: number; rating: number }>(`/api/ryd/${id}`),
    enabled: !!settings?.extras.ryd,
    staleTime: 30 * 60_000,
    retry: false,
  });

  // prefetch next video's details for instant transitions
  useEffect(() => {
    if (next) void qc.prefetchQuery({ queryKey: ['video', next.id], queryFn: () => api(`/api/videos/${next.id}`), staleTime: 10 * 60_000 });
  }, [next, qc]);

  if (!/^[\w-]{11}$/.test(id)) return <ErrorBox error="Ungültige Video-ID" />;
  if (q.error && !d) return <ErrorBox error={q.error} retry={() => q.refetch()} />;

  const rate = async (rating: 'like' | 'dislike' | 'none') => {
    if (!d) return;
    try {
      const r = await api<{ youtube: boolean }>(`/api/rate/${d.id}`, { method: 'POST', body: { rating } });
      setLiked(rating === 'like');
      qc.invalidateQueries({ queryKey: ['playlist', 'liked'] });
      toast(rating === 'like' ? `Zu „Mag ich“ hinzugefügt${r.youtube ? ' (auch auf YouTube)' : ''}` : rating === 'dislike' ? (r.youtube ? 'Auf YouTube mit „Mag ich nicht“ bewertet' : 'Bewertung entfernt') : 'Aus „Mag ich“ entfernt');
    } catch (e: any) {
      toast(e.message);
    }
  };

  const playerVideo = d
    ? { id: d.id, title: d.title, channelName: d.channelName, channelId: d.channelId, durationS: d.durationS, isLive: d.isLive, chapters: d.chapters, captions: d.captions }
    : null;

  // beside the player, or below it on narrow screens
  const transcript = transcriptOpen && d && <Transcript key={d.id} d={d} preferred={settings?.player.captionLang ?? 'de'} onSeek={(t) => seekTo(t, !wide)} onClose={() => setTranscriptOpen(false)} />;

  const secondary = (
    <div className="watch-secondary">
      {wide && transcript}
      {pl.data && <PlaylistPanel pl={pl.data} current={id} />}
      {q.isLoading && <Spinner />}
      {related.map((v) => (
        <CompactVideo key={v.id} v={v} />
      ))}
    </div>
  );

  const info = d && (
    <div className="watch-info">
      <h1 className="watch-title" title={d.originalTitle ? `Original: ${d.originalTitle}` : undefined}>
        {d.title}
      </h1>
      {d.offline && <div className="offline-note">Aus deinem Archiv – auf YouTube ist dieses Video gerade nicht erreichbar.</div>}
      <div className="watch-actions">
        <div className="owner">
          <Link to={d.channelId ? `/channel/${d.channelId}` : '#'}>
            <Avatar src={d.channelAvatar} name={d.channelName} channelId={d.channelId} size={40} />
          </Link>
          <div style={{ minWidth: 0, marginRight: 12 }}>
            <Link to={d.channelId ? `/channel/${d.channelId}` : '#'} className="owner-name">
              {d.channelName}
            </Link>
            <div className="owner-subs">{d.subscriberText}</div>
          </div>
          <SubscribeButton channelId={d.channelId} channelName={d.channelName} subscribed={d.subscribed} />
        </div>
        <div className="action-row">
          <div className="segmented">
            <button onClick={() => rate(liked ? 'none' : 'like')} aria-pressed={liked}>
              <Icon name={liked ? 'likeFilled' : 'like'} /> {d.likes ? compactNumber(d.likes + (liked && !d.liked ? 1 : 0)) : ''}
            </button>
            <button
              onClick={() => (status?.googleEnabled ? rate('dislike') : toast('„Mag ich nicht“ benötigt ein verknüpftes Google-Konto'))}
              aria-label="Mag ich nicht"
              title={votes.data ? 'Geschätzt von Return YouTube Dislike' : undefined}
            >
              <Icon name="dislike" /> {votes.data ? compactNumber(votes.data.dislikes) : ''}
            </button>
            {votes.data && votes.data.likes + votes.data.dislikes > 0 && (
              <div className="ryd-bar" title={`${Math.round((votes.data.likes / (votes.data.likes + votes.data.dislikes)) * 100)} % positiv`}>
                <div style={{ width: `${(votes.data.likes / (votes.data.likes + votes.data.dislikes)) * 100}%` }} />
              </div>
            )}
          </div>
          <button className="pill" onClick={(e) => setShareAnchor(e.currentTarget)}>
            <Icon name="share" /> Teilen
          </button>
          <button className="pill" onClick={() => setSaveOpen(true)}>
            <Icon name="save" /> Speichern
          </button>
          {(d.captions.length > 0 || transcriptOpen) && (
            <button className={`pill ${transcriptOpen ? 'on' : ''}`} aria-pressed={transcriptOpen} onClick={() => setTranscriptOpen(!transcriptOpen)}>
              <Icon name="cc" /> Transkript
            </button>
          )}
          <ArchiveActions video={{ id: d.id, title: d.title, channelId: d.channelId, channelName: d.channelName, durationS: d.durationS, isLive: d.isLive }} />
          {shareAnchor && (
            <Menu anchor={shareAnchor} onClose={() => setShareAnchor(null)}>
              {[
                ['Link kopieren', `${location.origin}/watch?v=${d.id}`],
                ['Link mit aktueller Zeit kopieren', null],
                ['YouTube-Link kopieren', `https://youtu.be/${d.id}`],
              ].map(([label, url]) => (
                <button
                  key={label}
                  onClick={() => {
                    const t = Math.floor(document.querySelector<HTMLVideoElement>('.player-shell video')?.currentTime ?? 0);
                    void navigator.clipboard?.writeText(url ?? `${location.origin}/watch?v=${d.id}&t=${t}`);
                    setShareAnchor(null);
                    toast('Link kopiert');
                  }}
                >
                  <Icon name="share" /> {label}
                </button>
              ))}
            </Menu>
          )}
        </div>
      </div>
      {!wide && transcript}
      <Description d={d} />
      <Comments videoId={d.id} />
    </div>
  );

  const player = d?.isUpcoming ? (
    <Upcoming d={d} />
  ) : playerVideo && settings ? (
      <Player
        video={playerVideo}
        settings={settings}
        startAt={startAt}
        next={next}
        onNext={next ? onNext : undefined}
        onPrev={prev ? onPrev : undefined}
        theater={theater}
        onTheater={toggleTheater}
      />
    ) : (
      <div className="player-shell" />
    );

  return (
    <div className={`watch ${theater ? 'theater' : ''}`}>
      <div className="watch-player">{player}</div>
      <div className="watch-primary">{info}</div>
      {secondary}
      {saveOpen && d && (
        <SaveDialog video={{ id: d.id, title: d.title, channelId: d.channelId, channelName: d.channelName, durationS: d.durationS, kind: d.isLive ? 'live' : 'video' }} onClose={() => setSaveOpen(false)} />
      )}
    </div>
  );
}
