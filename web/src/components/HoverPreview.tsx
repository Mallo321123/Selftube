import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { VideoItem } from '../lib/api';
import { useSettings } from '../lib/auth';
import { formatDuration } from '../lib/format';
import { getStreams, loadShaka, preferredAudio } from '../lib/streams';
import { Icon } from './Icon';

/** Resting this long on a thumbnail starts the preview; moving across the page must not load anything. */
const DELAY_MS = 500;
/** Sound stays on for the following previews once it was switched on (until the page is reloaded). */
let sound = false;

/**
 * Hover state for a thumbnail. Spread `bind` on its box and render <HoverPreview>
 * while `on`. Only for a mouse: on touch screens a tap opens the video.
 */
export function useHoverPreview(v: VideoItem) {
  const enabled = useSettings().player.hoverPreview && v.kind !== 'upcoming' && v.kind !== 'premiere';
  const [on, setOn] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    setOn(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    on: on && enabled,
    bind: {
      onPointerEnter: (e: PointerEvent) => {
        if (!enabled || e.pointerType !== 'mouse') return;
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setOn(true), DELAY_MS);
      },
      onPointerLeave: stop,
      // the click opens the video, or another one starts in the same page
      onClick: stop,
    },
  };
}

/** Plays the video inside its thumbnail. Any failure just leaves the picture. */
export function HoverPreview({ v, silent }: { v: VideoItem; /** no sound at all (next to a playing video) */ silent?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const settings = useSettings();
  const navigate = useNavigate();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(silent || !sound);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const el = ref.current!;
    let player: any;
    let cancelled = false;
    void (async () => {
      try {
        const [s, shaka] = await Promise.all([getStreams(v.id), loadShaka()]);
        if (cancelled || s.spherical) return; // a panorama makes no sense as a flat picture
        player = new shaka.Player();
        await player.attach(el);
        if (cancelled) return;
        player.configure({
          abr: { enabled: true, defaultBandwidthEstimate: 4_000_000, restrictions: { maxPixels: 1280 * 720 } },
          preferredAudio: preferredAudio(settings),
          streaming: { bufferingGoal: 8, rebufferingGoal: 0.5 },
          manifest: { dash: { ignoreMinBufferTime: true } },
        });
        // continue a video that was started, like the watch page does
        const p = v.progress;
        const start = settings.player.resume && p && p.dur && p.pos > 1 && p.pos < p.dur * 0.9 ? p.pos : 0;
        if (s.dash) await player.load(s.dash, start, 'application/dash+xml');
        else if (s.hls) await player.load(s.hls, s.isLive ? undefined : start, 'application/x-mpegurl');
        else if (s.progressive[0]) await player.load(s.progressive[0].url, start, s.progressive[0].mime || 'video/mp4');
        else return;
        if (cancelled) return;
        if (!s.isLive) setDuration(el.duration || 0);
        await el.play().catch((e) => {
          if (cancelled || e?.name !== 'NotAllowedError') throw e;
          el.muted = true; // the browser doesn't allow sound yet
          setMuted(true);
          return el.play();
        });
      } catch {
        /* the picture stays */
      }
    })();
    return () => {
      cancelled = true;
      el.pause();
      void player?.destroy().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.id]);

  const swallow = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const seek = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * duration;
    ref.current!.currentTime = t;
    setTime(t);
  };

  return (
    <div
      className={`hover-preview ${playing ? 'on' : ''}`}
      onClick={(e) => {
        // open the video where the preview is; new tabs and Shorts take the plain link
        const href = e.currentTarget.closest('a')?.getAttribute('href');
        if (!href?.startsWith('/watch') || !duration || time < 1 || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(`${href}&t=${Math.floor(time)}`);
      }}
    >
      <video ref={ref} muted={muted} loop playsInline disablePictureInPicture onPlaying={() => setPlaying(true)} onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} />
      {playing && !silent && (
        <button
          type="button"
          className="hp-mute"
          aria-label={muted ? 'Ton an' : 'Ton aus'}
          title={muted ? 'Ton an' : 'Ton aus'}
          onClick={(e) => {
            swallow(e);
            sound = muted;
            setMuted(!muted);
          }}
        >
          <Icon name={muted ? 'volumeOff' : 'volume'} size={20} />
        </button>
      )}
      {playing && duration > 0 && (
        <>
          <span className="badge">{formatDuration(duration - time)}</span>
          <div
            className="hp-bar"
            draggable
            onDragStart={swallow}
            onClick={swallow}
            onPointerDown={(e) => {
              if (e.button) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(e);
            }}
            onPointerMove={(e) => e.buttons & 1 && seek(e)}
          >
            <div>
              <div style={{ width: `${(time / duration) * 100}%` }} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
