import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, type VideoDetails, type VideoItem } from '../lib/api';
import { useSettings } from '../lib/auth';
import { getStreams, loadShaka, prefetchStreams, preferredAudio } from '../lib/streams';
import { compactNumber } from '../lib/format';
import { Icon } from '../components/Icon';
import { Avatar, Sentinel, Spinner, useDocumentTitle, useToast } from '../components/ui';
import { SaveDialog } from '../components/SaveDialog';

/**
 * Single short. The neighbours of the active one already hold a loaded, paused
 * player, so swiping starts playback immediately.
 */
function ShortPlayer({ v, active, near, muted, setMuted }: { v: VideoItem; active: boolean; near: boolean; muted: boolean; setMuted: (m: boolean) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const destroying = useRef<Promise<unknown>>(Promise.resolve());
  const activeRef = useRef(active);
  activeRef.current = active;
  const playerRef = useRef<any>(null);
  const settings = useSettings();
  const details = useQuery({ queryKey: ['video', v.id], queryFn: () => api<VideoDetails>(`/api/videos/${v.id}`), enabled: active, staleTime: 10 * 60_000 });
  const [saveOpen, setSaveOpen] = useState(false);
  const toast = useToast();

  // two away: only let the server look up the streams
  useEffect(() => {
    if (near) return;
    const t = window.setTimeout(() => prefetchStreams(v.id), 600);
    return () => clearTimeout(t);
  }, [near, v.id]);

  // load
  useEffect(() => {
    if (!near) return;
    let player: any;
    let cancelled = false;
    const el = ref.current!;
    const start = async () => {
      try {
        const [s, shaka] = await Promise.all([getStreams(v.id), loadShaka(), destroying.current]);
        if (cancelled) return;
        player = new shaka.Player();
        playerRef.current = player;
        await player.attach(el);
        player.configure({
          abr: { enabled: true, defaultBandwidthEstimate: 4_000_000 },
          preferredAudio: preferredAudio(settings),
          streaming: { bufferingGoal: activeRef.current ? 15 : 4, rebufferingGoal: 0.5 },
          manifest: { dash: { ignoreMinBufferTime: true } },
        });
        if (s.dash) await player.load(s.dash, 0, 'application/dash+xml');
        else if (s.hls) await player.load(s.hls, 0, 'application/x-mpegurl');
        else if (s.progressive[0]) await player.load(s.progressive[0].url, 0, 'video/mp4');
        else throw new Error('Keine abspielbaren Formate');
        if (!cancelled) setReady(true);
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? 'Fehler');
      }
    };
    // neighbours wait a moment: the visible one goes first, and quick swiping doesn't load everything
    const t = window.setTimeout(start, activeRef.current ? 0 : 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
      el.pause();
      setReady(false);
      setErr(null);
      playerRef.current = null;
      if (player) destroying.current = player.destroy().catch(() => {});
    };
  }, [near, v.id, attempt]);

  // a failed preload gets a second chance once the short is really shown
  useEffect(() => {
    if (active && err) setAttempt((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // play
  useEffect(() => {
    if (!active || !ready) return;
    const el = ref.current!;
    let lastSave = 0;
    let left = false;
    playerRef.current?.configure({ streaming: { bufferingGoal: 15 } });
    setPaused(false);
    el.muted = muted;
    el.play().catch((e) => {
      // only a blocked autoplay is a reason to mute – not a play() cut short by swiping on
      if (left || e?.name !== 'NotAllowedError') return;
      el.muted = true;
      setMuted(true);
      void el.play().catch(() => setPaused(true));
    });
    const onTime = () => {
      if (el.duration) setProgress(el.currentTime / el.duration);
      if (settings.ui.history && Date.now() - lastSave > 5000 && el.currentTime > 1) {
        const watched = lastSave ? Math.min(6, Math.round((Date.now() - lastSave) / 1000)) : 5;
        lastSave = Date.now();
        void api(`/api/history/${v.id}`, { method: 'POST', keepalive: true, body: { watched, position: el.currentTime, duration: el.duration || undefined, title: v.title, channelId: v.channelId, channelName: v.channelName, kind: 'short' } }).catch(() => {});
      }
    };
    el.addEventListener('timeupdate', onTime);
    return () => {
      left = true;
      el.removeEventListener('timeupdate', onTime);
      el.pause();
      el.currentTime = 0;
      playerRef.current?.configure({ streaming: { bufferingGoal: 4 } });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ready]);

  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  const d = details.data;
  const toggle = () => {
    const el = ref.current!;
    if (el.paused) {
      void el.play();
      setPaused(false);
    } else {
      el.pause();
      setPaused(true);
    }
  };

  return (
    <div className="short-slot">
      <div className="short-player">
        <video ref={ref} loop playsInline poster={`/img/i.ytimg.com/vi/${v.id}/oardefault.jpg`} />
        <div className="short-tap" onClick={toggle} />
        {active && !ready && !err && (
          <div className="p-center">
            <Spinner />
          </div>
        )}
        {paused && (
          <div className="p-center">
            <Icon name="play" size={64} />
          </div>
        )}
        {err && (
          <div className="p-center" style={{ padding: 24, textAlign: 'center' }}>
            {err}
          </div>
        )}
        <button className="icon-btn short-mute" onClick={() => setMuted(!muted)} aria-label="Ton">
          <Icon name={muted ? 'volumeOff' : 'volume'} />
        </button>
        <div className="short-overlay">
          <Link to={v.channelId || d?.channelId ? `/channel/${v.channelId ?? d?.channelId}` : '#'} style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 500 }}>
            <Avatar src={d?.channelAvatar ?? v.channelAvatar} name={d?.channelName ?? v.channelName} channelId={v.channelId ?? d?.channelId} size={32} />
            {d?.channelName ?? v.channelName}
          </Link>
          <div className="t">{d?.title ?? v.title}</div>
          {(d?.aiLabel || v.ai) && <span className="ai-chip label short-ai">{d?.aiLabel?.header ?? 'KI'}</span>}
        </div>
        <div className="short-progress">
          <div style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
      <div className="short-actions">
        <button
          aria-label="Mag ich"
          onClick={async () => {
            await api(`/api/rate/${v.id}`, { method: 'POST', body: { rating: 'like' } });
            toast('Zu „Mag ich“ hinzugefügt');
          }}
        >
          <Icon name="like" />
        </button>
        <small>{d?.likes ? compactNumber(d.likes) : 'Mag ich'}</small>
        <Link to={`/watch?v=${v.id}`} aria-label="Kommentare und Details">
          <Icon name="more" />
        </Link>
        <small>Details</small>
        <button aria-label="Speichern" onClick={() => setSaveOpen(true)}>
          <Icon name="save" />
        </button>
        <small>Speichern</small>
        <button
          aria-label="Teilen"
          onClick={() => {
            void navigator.clipboard?.writeText(`${location.origin}/shorts/${v.id}`);
            toast('Link kopiert');
          }}
        >
          <Icon name="share" />
        </button>
        <small>Teilen</small>
      </div>
      {saveOpen && <SaveDialog video={{ ...v, kind: 'short' }} onClose={() => setSaveOpen(false)} />}
    </div>
  );
}

export function Shorts() {
  useDocumentTitle('Shorts');
  const { id } = useParams();
  const nav = useNavigate();
  const feed = useInfiniteQuery({
    queryKey: ['feed', 'short'],
    queryFn: ({ pageParam }) => api<{ items: VideoItem[]; next: string | null }>(`/api/feed?kind=short&limit=20${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (l) => l.next ?? undefined,
  });
  const [first] = useState(id);
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  if (first) {
    items.push({ type: 'video', id: first, title: '', kind: 'short' });
    seen.add(first);
  }
  for (const v of feed.data?.pages.flatMap((p) => p.items) ?? []) if (!seen.has(v.id)) (seen.add(v.id), items.push(v));

  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(false);
  const container = useRef<HTMLDivElement>(null);

  const onScroll = useCallback(() => {
    const el = container.current;
    if (!el) return;
    const idx = Math.round(el.scrollTop / el.clientHeight);
    if (idx !== active) setActive(idx);
  }, [active]);

  useEffect(() => {
    const v = items[active];
    if (v && v.id !== id) nav(`/shorts/${v.id}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const el = container.current;
      if (!el) return;
      if (e.key === 'ArrowDown') (e.preventDefault(), el.scrollBy({ top: el.clientHeight, behavior: 'smooth' }));
      if (e.key === 'ArrowUp') (e.preventDefault(), el.scrollBy({ top: -el.clientHeight, behavior: 'smooth' }));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (!feed.isLoading && items.length === 0) {
    return (
      <div className="empty">
        <Icon name="shorts" size={96} />
        <h2>Keine Shorts</h2>
        <p>Shorts aus deinen Abos erscheinen hier.</p>
      </div>
    );
  }

  return (
    <div className="shorts-page" ref={container} onScroll={onScroll}>
      {items.map((v, i) => (
        <div key={v.id} className="short-wrap">
          {Math.abs(i - active) <= 2 ? <ShortPlayer v={v} active={i === active} near={Math.abs(i - active) <= 1} muted={muted} setMuted={setMuted} /> : <div className="short-slot" />}
        </div>
      ))}
      <Sentinel onVisible={() => feed.hasNextPage && !feed.isFetchingNextPage && feed.fetchNextPage()} disabled={!feed.hasNextPage} />
    </div>
  );
}
