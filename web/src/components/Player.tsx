import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, type Segment, type Settings, type Storyboard, type Streams } from '../lib/api';
import { formatDuration, thumb } from '../lib/format';
import { frameAt } from '../lib/storyboard';
import { getStreams, loadShaka, preferredAudio } from '../lib/streams';
import { maxSphereWidth, SphereView } from './SphereView';
import { Icon } from './Icon';

type Shaka = any;
export const SB_COLORS: Record<string, string> = {
  sponsor: '#00d400',
  selfpromo: '#ffff00',
  interaction: '#cc00ff',
  intro: '#00ffff',
  outro: '#0202ed',
  preview: '#008fd6',
  music_offtopic: '#ff9900',
  filler: '#7300ff',
  poi_highlight: '#ff1684',
};
export const SB_LABELS: Record<string, string> = {
  sponsor: 'Sponsor',
  selfpromo: 'Eigenwerbung',
  interaction: 'Interaktions-Erinnerung',
  intro: 'Intro',
  outro: 'Abspann',
  preview: 'Vorschau/Rückblick',
  music_offtopic: 'Musik: Nicht-Musik-Abschnitt',
  filler: 'Füllmaterial',
  poi_highlight: 'Highlight',
};

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const CODEC_PREF: Record<string, string[]> = { av1: ['av01'], vp9: ['vp09', 'vp9'], h264: ['avc1'], auto: [] };

export interface PlayerVideo {
  id: string;
  title: string;
  channelName?: string;
  channelId?: string;
  durationS: number;
  isLive: boolean;
  chapters: { title: string; start: number }[];
  captions: { lang: string; name: string; url: string; auto: boolean }[];
  storyboard?: Storyboard;
}

/** The picture at a position, above the seek bar. Nothing is shown if it can't be loaded. */
function SeekPreview({ sb, t }: { sb: Storyboard; t: number }) {
  const f = frameAt(sb, t);
  const [failed, setFailed] = useState<string | null>(null);
  // fetch the neighbouring sheet too, so dragging on doesn't flicker
  const ahead = frameAt(sb, t + (sb.cols * sb.rows * sb.interval) / 2).url;
  useEffect(() => void (new Image().src = ahead), [ahead]);
  if (failed === f.url) return null;
  return (
    <div className="p-preview" style={{ width: sb.w, height: sb.h }}>
      <img src={f.url} alt="" draggable={false} style={{ transform: `translate(${-f.x}px, ${-f.y}px)` }} onError={() => setFailed(f.url)} />
    </div>
  );
}

interface Props {
  video: PlayerVideo;
  settings: Settings;
  startAt?: number;
  next?: { id: string; title: string; channelName?: string; href: string } | null;
  onNext?: () => void;
  onPrev?: () => void;
  theater?: boolean;
  onTheater?: () => void;
  loop?: boolean;
}

type MenuView = null | 'main' | 'quality' | 'speed' | 'captions' | 'audio';

/** Seconds SponsorBlock skipped since the last progress report (for the statistics). */
const sbSaved = { s: 0 };

function useProgressSync(video: PlayerVideo, getEl: () => HTMLVideoElement | null, enabled: boolean) {
  const last = useRef(-1);
  // real playback time (wall clock, without pauses/buffering) since the last report
  const watched = useRef(0);
  const save = useCallback(
    (force = false) => {
      const el = getEl();
      if (!enabled || !el || video.isLive) return;
      const pos = el.currentTime;
      if (!Number.isFinite(pos) || pos < 1) return;
      if (!force && Math.abs(pos - last.current) < 3) return;
      last.current = pos;
      const duration = Number.isFinite(el.duration) ? el.duration : video.durationS || undefined;
      const w = Math.round(watched.current);
      const sk = Math.round(sbSaved.s);
      watched.current -= w;
      sbSaved.s -= sk;
      void api(`/api/history/${video.id}`, {
        method: 'POST',
        keepalive: true,
        body: { position: pos, duration, title: video.title, channelId: video.channelId, channelName: video.channelName, durationS: duration, watched: w, skipped: sk },
      }).catch(() => {});
    },
    [video, getEl, enabled],
  );
  useEffect(() => {
    const tick = window.setInterval(() => {
      const el = getEl();
      if (el && !el.paused && !el.seeking && el.readyState >= 3) watched.current += 1;
    }, 1000);
    const t = window.setInterval(() => {
      const el = getEl();
      if (el && !el.paused) save();
    }, 10_000);
    const onHide = () => document.visibilityState === 'hidden' && save(true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      clearInterval(tick);
      clearInterval(t);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      save(true);
    };
  }, [save, getEl]);
  return save;
}

export function Player({ video, settings, startAt, next, onNext, onPrev, theater, onTheater, loop }: Props) {
  const shellRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<any>(null);
  const shakaRef = useRef<Shaka>(null);
  const streamsRef = useRef<Streams | null>(null);
  const retried = useRef(false);

  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(startAt ?? 0);
  const [duration, setDuration] = useState(video.durationS || 0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('st-volume') ?? settings.player.volume));
  const [muted, setMuted] = useState(() => (localStorage.getItem('st-muted') ?? String(settings.player.muted)) === 'true');
  const [speed, setSpeed] = useState(settings.player.speed);
  const [idle, setIdle] = useState(false);
  const [menu, setMenu] = useState<MenuView>(null);
  const [waiting, setWaiting] = useState(true);
  const [error, setError] = useState<{ msg: string; reasons?: string[] } | null>(null);
  const [heights, setHeights] = useState<number[]>([]);
  const [quality, setQuality] = useState<string>(settings.player.quality);
  const [activeHeight, setActiveHeight] = useState<number | null>(null);
  const [audioTracks, setAudioTracks] = useState<{ language: string; label: string | null; active: boolean; roles: string[] }[]>([]);
  const [captionLang, setCaptionLang] = useState<string | null>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [filled, setFilled] = useState(false); // the page's own fullscreen, see toggleFullscreen
  const fullscreen = nativeFullscreen || filled;
  const [segments, setSegments] = useState<Segment[]>([]);
  const [skipPrompt, setSkipPrompt] = useState<Segment | null>(null);
  const [sbToast, setSbToast] = useState<{ seg: Segment; from: number } | null>(null);
  const [osd, setOsd] = useState<string | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [ended, setEnded] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [source, setSource] = useState<string>('');
  // audio-only mode: DASH/HLS without video tracks (saves bandwidth, lock-screen playback)
  const [audioOnly, setAudioOnly] = useState(() => localStorage.getItem('st-audio-only') === '1');
  const audioOnlyRef = useRef(audioOnly);
  const [sphere, setSphere] = useState(false);
  const textTracks = useRef<Map<string, any>>(new Map());
  const skippedOnce = useRef<Set<string>>(new Set());
  const osdTimer = useRef(0);

  const getEl = useCallback(() => videoRef.current, []);
  const saveProgress = useProgressSync(video, getEl, settings.ui.history);

  const flash = (text: string) => {
    setOsd(text);
    clearTimeout(osdTimer.current);
    osdTimer.current = window.setTimeout(() => setOsd(null), 700);
  };

  // ---------- loading ----------
  const applyQuality = useCallback((q: string) => {
    const p = playerRef.current;
    if (!p) return;
    if (q === 'auto') {
      p.configure({ abr: { enabled: true } });
      return;
    }
    const target = Number(q);
    const tracks: any[] = p.getVideoTracks?.() ?? [];
    if (!tracks.length) return;
    const sorted = [...tracks].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
    const pick = sorted.find((t) => (t.height ?? 0) <= target) ?? sorted[sorted.length - 1];
    p.configure({ abr: { enabled: false } });
    p.selectVideoTrack(pick, true);
  }, []);

  const refreshTracks = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    const vt: any[] = p.getVideoTracks?.() ?? [];
    setHeights([...new Set(vt.map((t) => t.height ?? 0))].filter(Boolean).sort((a, b) => b - a));
    setActiveHeight(vt.find((t) => t.active)?.height ?? null);
    const at: any[] = p.getAudioTracks?.() ?? [];
    setAudioTracks(at.map((t) => ({ language: t.language, label: t.label, active: t.active, roles: t.roles ?? [] })));
  }, []);

  const load = useCallback(
    async (refresh: boolean, at?: number) => {
      const el = videoRef.current!;
      setError(null);
      setWaiting(true);
      let streams: Streams;
      try {
        streams = refresh ? await api<Streams>(`/api/videos/${video.id}/streams?refresh=1`) : await getStreams(video.id);
      } catch (e) {
        const reasons = e instanceof ApiError ? e.data?.reasons : undefined;
        setError({ msg: (e as Error).message, reasons });
        setWaiting(false);
        return;
      }
      streamsRef.current = streams;
      const audioMode = audioOnlyRef.current;
      const spherical = !!streams.spherical && !audioMode && maxSphereWidth() > 0;
      setSphere(spherical);
      const audioFile = audioMode ? streams.audio : null;
      // muxed-only sources (archive, fallback 360p) can't drop the video – they still play, just not lighter
      const canDropVideo = !audioFile && !!(streams.dash || streams.hls);
      const took = streams.loadMs && streams.loadMs >= 500 ? ` · ${(streams.loadMs / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s` : '';
      setSource(`${audioFile ? 'Archiv (Ton)' : streams.source}${took}${audioMode ? ' · nur Ton' : ''}`);
      const shaka = await loadShaka();
      shakaRef.current = shaka;
      if (!playerRef.current) {
        const p = new shaka.Player();
        await p.attach(el);
        playerRef.current = p;
        p.addEventListener('error', (ev: any) => {
          const err = ev.detail;
          // 1001 = BAD_HTTP_STATUS (expired/blocked URL), 1002 = HTTP_ERROR, 1003 = TIMEOUT,
          // 3018 = TRANSMUXING_FAILED (a broken segment, happens now and then with live streams)
          if (!retried.current && [1001, 1002, 1003, 3018].includes(err?.code)) {
            retried.current = true;
            void load(true, videoRef.current?.currentTime);
            return;
          }
          setError({ msg: `Wiedergabefehler (Shaka ${err?.code ?? '?'})` });
        });
        p.addEventListener('variantchanged', refreshTracks);
        p.addEventListener('adaptation', refreshTracks);
        p.addEventListener('trackschanged', refreshTracks);
        p.addEventListener('buffering', (e: any) => setWaiting(!!e.buffering));
      }
      const p = playerRef.current;
      p.configure({
        streaming: {
          // more than the browser has room for is fine: Shaka lowers the goal by itself then
          bufferingGoal: Number(settings.player.buffer),
          rebufferingGoal: 1,
          bufferBehind: 30,
          retryParameters: { maxAttempts: 4, baseDelay: 400, backoffFactor: 2, timeout: 20000 },
        },
        abr: {
          enabled: quality === 'auto',
          defaultBandwidthEstimate: 8_000_000,
          // 8K frames would have to be copied to the graphics card one by one
          restrictions: { maxWidth: spherical ? 3840 : Infinity },
        },
        restrictions: { maxWidth: spherical ? maxSphereWidth() : Infinity },
        preferredVideo: CODEC_PREF[settings.player.codec].map((codec) => ({ codec })),
        preferredAudio: preferredAudio(settings),
        manifest: { dash: { ignoreMinBufferTime: true }, disableVideo: audioMode && canDropVideo },
      });
      const start = at ?? (startAt && startAt > 0 ? startAt : undefined);
      try {
        if (audioFile) await p.load(audioFile.url, start, audioFile.mime || 'audio/mp4');
        else if (streams.dash) await p.load(streams.dash, start, 'application/dash+xml');
        else if (streams.hls) await p.load(streams.hls, streams.isLive ? undefined : start, 'application/x-mpegurl');
        else if (streams.progressive[0]) await p.load(streams.progressive[0].url, start, streams.progressive[0].mime || 'video/mp4');
        else throw new Error('Keine abspielbaren Formate');
      } catch (e: any) {
        if (e?.code === 7000) return; // load interrupted (navigated away)
        // HLS with muxed variants has no separate audio stream: play normally instead
        if (audioMode && canDropVideo) {
          p.configure({ manifest: { disableVideo: false } });
          try {
            if (streams.dash) await p.load(streams.dash, start, 'application/dash+xml');
            else await p.load(streams.hls!, streams.isLive ? undefined : start, 'application/x-mpegurl');
            setSource(`${streams.source} · nur Ton nicht verfügbar`);
            refreshTracks();
            setWaiting(false);
            if (settings.player.autoplay) el.play().catch(() => setPlaying(false));
            return;
          } catch {
            /* fall through to the normal retry */
          }
        }
        if (!retried.current && !refresh) {
          retried.current = true;
          return load(true, start);
        }
        setError({ msg: `Video konnte nicht geladen werden (${e?.code ?? e?.message ?? e})` });
        setWaiting(false);
        return;
      }
      refreshTracks();
      if (quality !== 'auto') applyQuality(quality);
      el.playbackRate = speed;
      el.volume = volume;
      el.muted = muted;
      // captions
      textTracks.current.clear();
      const wanted = settings.player.captions ? video.captions.find((c) => c.lang.startsWith(settings.player.captionLang)) ?? null : null;
      if (wanted) void enableCaptions(wanted.lang);
      if (settings.player.autoplay || refresh) {
        el.play().catch(() => setPlaying(false));
      }
      setWaiting(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [video.id],
  );

  useEffect(() => {
    retried.current = false;
    skippedOnce.current.clear();
    setEnded(false);
    setCountdown(null);
    setSegments([]);
    setCaptionLang(null);
    void load(false);
    return () => {
      // player instance is reused between videos; destroyed on unmount below
    };
  }, [load]);

  useEffect(
    () => () => {
      const p = playerRef.current;
      playerRef.current = null;
      void p?.destroy();
    },
    [],
  );

  // ---------- SponsorBlock ----------
  useEffect(() => {
    if (!settings.sponsorblock.enabled || video.isLive) return;
    let cancel = false;
    api<{ segments: Segment[] }>(`/api/sponsorblock/${video.id}`)
      .then((r) => !cancel && setSegments(r.segments.filter((s) => settings.sponsorblock.categories[s.category] && settings.sponsorblock.categories[s.category] !== 'off')))
      .catch(() => {});
    return () => {
      cancel = true;
    };
  }, [video.id, video.isLive, settings.sponsorblock]);

  useEffect(() => {
    if (!segments.length) return;
    const t = window.setInterval(() => {
      const el = videoRef.current;
      if (!el || el.paused) return;
      const now = el.currentTime;
      let prompt: Segment | null = null;
      for (const s of segments) {
        if (s.action !== 'skip' || s.category === 'poi_highlight') continue;
        const mode = settings.sponsorblock.categories[s.category];
        if (now >= s.start && now < s.end - 0.5) {
          if (mode === 'auto' && !skippedOnce.current.has(s.uuid)) {
            skippedOnce.current.add(s.uuid);
            sbSaved.s += Math.max(0, (s.end - now) / (el.playbackRate || 1));
            el.currentTime = s.end;
            setSbToast({ seg: s, from: now });
            window.setTimeout(() => setSbToast((x) => (x?.seg.uuid === s.uuid ? null : x)), 5000);
          } else if (mode === 'manual') prompt = s;
        }
      }
      setSkipPrompt(prompt);
    }, 200);
    return () => clearInterval(t);
  }, [segments, settings.sponsorblock.categories]);

  // ---------- media element events ----------
  useEffect(() => {
    const el = videoRef.current!;
    const on = (ev: string, fn: () => void) => {
      el.addEventListener(ev, fn);
      return () => el.removeEventListener(ev, fn);
    };
    const offs = [
      on('play', () => {
        setPlaying(true);
        setEnded(false);
      }),
      on('pause', () => {
        setPlaying(false);
        saveProgress(true);
      }),
      on('timeupdate', () => setTime(el.currentTime)),
      on('durationchange', () => Number.isFinite(el.duration) && setDuration(el.duration)),
      on('progress', () => {
        const b = el.buffered;
        for (let i = 0; i < b.length; i++) if (b.start(i) <= el.currentTime + 0.5 && b.end(i) >= el.currentTime) setBuffered(b.end(i));
      }),
      on('waiting', () => setWaiting(true)),
      on('playing', () => setWaiting(false)),
      on('canplay', () => setWaiting(false)),
      on('seeked', () => saveProgress(true)),
      on('volumechange', () => {
        setVolume(el.volume);
        setMuted(el.muted);
        localStorage.setItem('st-volume', String(el.volume));
        localStorage.setItem('st-muted', String(el.muted));
      }),
      on('ratechange', () => setSpeed(el.playbackRate)),
      on('ended', () => {
        saveProgress(true);
        if (loop) {
          el.currentTime = 0;
          void el.play();
          return;
        }
        setEnded(true);
      }),
    ];
    const onFs = () => setNativeFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      offs.forEach((f) => f());
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [saveProgress, loop]);

  // autoplay next countdown
  useEffect(() => {
    if (!ended || !next || !settings.player.autoplayNext || !onNext) return;
    setCountdown(8);
    const t = window.setInterval(() => setCountdown((c) => (c == null ? null : c - 1)), 1000);
    return () => clearInterval(t);
  }, [ended, next, settings.player.autoplayNext, onNext]);
  useEffect(() => {
    if (countdown === 0) {
      setCountdown(null);
      onNext?.();
    }
  }, [countdown, onNext]);

  // ---------- controls helpers ----------
  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) void el.play().catch(() => {});
    else el.pause();
  }, []);
  const toggleAudioOnly = useCallback(() => {
    const next = !audioOnlyRef.current;
    audioOnlyRef.current = next;
    setAudioOnly(next);
    localStorage.setItem('st-audio-only', next ? '1' : '0');
    setMenu(null);
    const el = videoRef.current;
    const wasPlaying = !!el && !el.paused;
    void load(false, el?.currentTime || undefined).then(() => {
      if (wasPlaying) void videoRef.current?.play().catch(() => {});
    });
    flash(next ? 'Nur Ton' : 'Video');
  }, [load]);
  const seekBy = useCallback((d: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min((Number.isFinite(el.duration) ? el.duration : Infinity) - 0.1, el.currentTime + d));
    flash(`${d > 0 ? '+' : ''}${d} s`);
  }, []);
  // iPhones can't put the player into fullscreen, only a bare <video>. In an app on the iOS home screen
  // the page already owns the screen, so the player fills it itself and keeps its own controls.
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (filled) return setFilled(false);
    const shell = shellRef.current;
    const el = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!shell || !el) return;
    const homeScreenApp = (navigator as { standalone?: boolean }).standalone === true; // iOS only
    if (homeScreenApp) return setFilled(true);
    if (shell.requestFullscreen) {
      shell.requestFullscreen().then(
        () => (screen.orientation as any)?.lock?.('landscape').catch(() => {}),
        () => setFilled(true),
      );
      return;
    }
    // Safari on the iPhone: only its own player hides the address bar, but it can't show 360° or audio only
    if (el.webkitEnterFullscreen && !sphere && !audioOnly) {
      try {
        return el.webkitEnterFullscreen();
      } catch {
        // nothing loaded yet
      }
    }
    setFilled(true);
  }, [filled, sphere, audioOnly]);
  useEffect(() => {
    if (!filled) return;
    const root = document.documentElement;
    root.classList.add('player-filled');
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFilled(false);
    document.addEventListener('keydown', onKey);
    return () => {
      root.classList.remove('player-filled');
      document.removeEventListener('keydown', onKey);
    };
  }, [filled]);
  const setVol = (v: number) => {
    const el = videoRef.current!;
    el.volume = Math.max(0, Math.min(1, v));
    if (el.volume > 0) el.muted = false;
  };

  const enableCaptions = useCallback(
    async (lang: string | null) => {
      const p = playerRef.current;
      if (!p) return;
      if (!lang) {
        p.selectTextTrack(null);
        setCaptionLang(null);
        return;
      }
      const c = video.captions.find((x) => x.lang === lang);
      if (!c) return;
      try {
        let track = textTracks.current.get(lang);
        if (!track) {
          track = await p.addTextTrackAsync(c.url, c.lang, 'subtitles', 'text/vtt', '', c.name);
          textTracks.current.set(lang, track);
        }
        p.selectTextTrack(track);
        setCaptionLang(lang);
      } catch {
        flash('Untertitel nicht verfügbar');
      }
    },
    [video.captions],
  );

  // idle hide
  const idleTimer = useRef(0);
  const poke = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setIdle(true);
    }, 2800);
  }, []);
  useEffect(() => {
    if (!playing) setIdle(false);
    else poke();
  }, [playing, poke]);

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = videoRef.current;
      if (!el) return;
      const k = e.key;
      let handled = true;
      if (k === ' ' || k === 'k') togglePlay();
      else if (k === 'j') seekBy(-10);
      else if (k === 'l') seekBy(10);
      else if (k === 'ArrowLeft') seekBy(-5);
      else if (k === 'ArrowRight') seekBy(5);
      else if (k === 'ArrowUp') (setVol(el.volume + 0.05), flash(`${Math.round(el.volume * 100)} %`));
      else if (k === 'ArrowDown') (setVol(el.volume - 0.05), flash(`${Math.round(el.volume * 100)} %`));
      else if (k === 'm') el.muted = !el.muted;
      else if (k === 'f') toggleFullscreen();
      else if (k === 't' && onTheater) onTheater();
      else if (k === 'c') void enableCaptions(captionLang ? null : (video.captions.find((c) => c.lang.startsWith(settings.player.captionLang)) ?? video.captions[0])?.lang ?? null);
      else if (k === 'N' && e.shiftKey && onNext) onNext();
      else if (k === 'P' && e.shiftKey && onPrev) onPrev();
      else if (k === '>' || (k === '.' && e.shiftKey)) (el.playbackRate = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(el.playbackRate) + 1)] ?? 1, flash(`${el.playbackRate}x`));
      else if (k === '<' || (k === ',' && e.shiftKey)) (el.playbackRate = SPEEDS[Math.max(0, SPEEDS.indexOf(el.playbackRate) - 1)] ?? 1, flash(`${el.playbackRate}x`));
      else if (k === ',' && el.paused) el.currentTime -= 1 / 30;
      else if (k === '.' && el.paused) el.currentTime += 1 / 30;
      else if (/^[0-9]$/.test(k) && Number.isFinite(el.duration)) el.currentTime = (el.duration * Number(k)) / 10;
      else if (k === 'Home') el.currentTime = 0;
      else if (k === 'End' && Number.isFinite(el.duration)) el.currentTime = el.duration - 1;
      else handled = false;
      if (handled) {
        e.preventDefault();
        poke();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [togglePlay, seekBy, toggleFullscreen, onTheater, onNext, onPrev, enableCaptions, captionLang, video.captions, settings.player.captionLang, poke]);

  // Media Session (lock screen / headset controls)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: video.title,
      artist: video.channelName ?? '',
      artwork: [{ src: thumb(video.id, 'hq'), sizes: '480x360', type: 'image/jpeg' }],
    });
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => void videoRef.current?.play());
    ms.setActionHandler('pause', () => videoRef.current?.pause());
    ms.setActionHandler('seekbackward', () => seekBy(-10));
    ms.setActionHandler('seekforward', () => seekBy(10));
    ms.setActionHandler('nexttrack', onNext ?? null);
    ms.setActionHandler('previoustrack', onPrev ?? null);
  }, [video, onNext, onPrev, seekBy]);

  // ---------- progress bar ----------
  const barRef = useRef<HTMLDivElement>(null);
  const isLive = video.isLive || streamsRef.current?.isLive;
  const dur = duration || video.durationS || 0;
  const timeAt = (clientX: number) => {
    const r = barRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * dur;
  };
  const chapterAt = (t: number) => {
    let c: { title: string; start: number } | undefined;
    for (const ch of video.chapters) if (ch.start <= t) c = ch;
    return c;
  };
  const chunks = useMemo(() => {
    if (!dur) return [{ start: 0, end: 1 }];
    if (video.chapters.length < 2) return [{ start: 0, end: dur }];
    return video.chapters.map((c, i) => ({ start: c.start, end: video.chapters[i + 1]?.start ?? dur }));
  }, [video.chapters, dur]);

  const showHover = (clientX: number) => {
    const r = barRef.current!.getBoundingClientRect();
    const half = Math.max(40, (video.storyboard?.w ?? 0) / 2 + 2);
    setHover({ x: Math.max(half, Math.min(r.width - half, clientX - r.left)), t: timeAt(clientX) });
  };
  const onBarDown = (e: React.PointerEvent) => {
    if (!dur || isLive) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    const t = timeAt(e.clientX);
    showHover(e.clientX);
    setTime(t);
    videoRef.current!.currentTime = t;
  };
  const onBarMove = (e: React.PointerEvent) => {
    if (!dur) return;
    const t = timeAt(e.clientX);
    showHover(e.clientX);
    if (dragging) {
      setTime(t);
      videoRef.current!.currentTime = t;
    }
  };
  const onBarUp = (e: React.PointerEvent) => {
    setDragging(false);
    if (e.pointerType !== 'mouse') setHover(null); // a finger doesn't hover
  };

  const curChapter = chapterAt(time);
  const highlight = segments.find((s) => s.category === 'poi_highlight');

  const volIcon = muted || volume === 0 ? 'volumeOff' : volume < 0.5 ? 'volumeLow' : 'volume';
  const qualityLabel = quality === 'auto' ? `Automatisch${activeHeight ? ` (${activeHeight}p)` : ''}` : `${activeHeight ?? quality}p`;

  return (
    <div
      ref={shellRef}
      className={`player-shell ${filled ? 'filled' : ''} ${idle ? 'idle hide-cursor' : ''}`}
      onPointerMove={poke}
      onPointerLeave={() => playing && setIdle(true)}
    >
      <video
        ref={videoRef}
        playsInline
        poster={thumb(video.id, 'maxres')}
        onClick={() => {
          if (menu) return setMenu(null);
          togglePlay();
        }}
        onDoubleClick={toggleFullscreen}
      />
      {sphere && (
        <SphereView
          key={video.id}
          videoId={video.id}
          videoRef={videoRef}
          onClick={() => (menu ? setMenu(null) : togglePlay())}
          onDoubleClick={toggleFullscreen}
        />
      )}

      {audioOnly && (
        <div className="p-audio">
          <img src={thumb(video.id, 'hq')} alt="" />
          <div>
            <Icon name="headphones" size={20} /> Nur Ton
          </div>
        </div>
      )}

      {(waiting && !error) && (
        <div className="p-center">
          <div className="spinner" />
        </div>
      )}
      {osd && <div className="p-osd">{osd}</div>}

      {fullscreen && <div className="p-title">{video.title}</div>}

      {skipPrompt && (
        <button
          className="p-skip"
          onClick={() => {
            sbSaved.s += Math.max(0, skipPrompt.end - videoRef.current!.currentTime);
            videoRef.current!.currentTime = skipPrompt.end;
            setSkipPrompt(null);
          }}
        >
          <Icon name="skip" size={20} /> {SB_LABELS[skipPrompt.category] ?? 'Abschnitt'} überspringen
        </button>
      )}
      {sbToast && (
        <div className="p-sb-toast">
          <span>{SB_LABELS[sbToast.seg.category] ?? 'Abschnitt'} übersprungen</span>
          <button
            onClick={() => {
              videoRef.current!.currentTime = sbToast.from;
              setSbToast(null);
            }}
          >
            Rückgängig
          </button>
        </div>
      )}

      {error && (
        <div className="p-error">
          <div style={{ fontSize: 18 }}>{error.msg}</div>
          {error.reasons && <pre>{error.reasons.join('\n')}</pre>}
          <button
            className="pill"
            onClick={() => {
              retried.current = false;
              void load(true, videoRef.current?.currentTime || startAt);
            }}
          >
            Erneut versuchen
          </button>
        </div>
      )}

      {countdown != null && next && (
        <div className="p-next">
          <div className="muted" style={{ color: '#ccc' }}>
            Nächstes Video in {countdown}
          </div>
          <div className="thumb">
            <img src={thumb(next.id)} alt="" />
          </div>
          <div style={{ fontSize: 18, fontWeight: 500, maxWidth: '70%', textAlign: 'center' }}>{next.title}</div>
          <div style={{ color: '#ccc' }}>{next.channelName}</div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button className="pill" style={{ background: 'rgba(255,255,255,.15)', color: '#fff' }} onClick={() => setCountdown(null)}>
              Abbrechen
            </button>
            <button className="pill primary" style={{ background: '#fff', color: '#000' }} onClick={() => (setCountdown(null), onNext?.())}>
              Jetzt abspielen
            </button>
          </div>
        </div>
      )}

      <div className="p-gradient" />
      <div className="p-controls" onClick={(e) => e.stopPropagation()}>
        {!isLive && (
          <div
            ref={barRef}
            className={`p-bar ${dragging ? 'dragging' : ''}`}
            onPointerDown={onBarDown}
            onPointerMove={onBarMove}
            onPointerUp={onBarUp}
            onPointerCancel={onBarUp}
            onPointerLeave={() => !dragging && setHover(null)}
          >
            <div className="p-track">
              {chunks.map((c, i) => {
                const w = dur ? ((c.end - c.start) / dur) * 100 : 100;
                const left = dur ? (c.start / dur) * 100 : 0;
                const played = dur ? Math.max(0, Math.min(1, (time - c.start) / (c.end - c.start))) : 0;
                const buf = dur ? Math.max(0, Math.min(1, (buffered - c.start) / (c.end - c.start))) : 0;
                return (
                  <div key={i} className="p-chunk" style={{ left: `${left}%`, width: `calc(${w}% - ${chunks.length > 1 ? 2 : 0}px)` }}>
                    <div className="p-chunk-buf" style={{ width: `${buf * 100}%` }} />
                    <div className="p-chunk-play" style={{ width: `${played * 100}%` }} />
                  </div>
                );
              })}
              {settings.sponsorblock.showInBar &&
                dur > 0 &&
                segments.map((s) => (
                  <div
                    key={s.uuid}
                    className="p-seg"
                    style={{
                      left: `${(s.start / dur) * 100}%`,
                      width: s.category === 'poi_highlight' ? 3 : `${(Math.max(0.3, s.end - s.start) / dur) * 100}%`,
                      background: SB_COLORS[s.category] ?? '#fff',
                    }}
                  />
                ))}
              <div className="p-scrubber" style={{ left: `${dur ? (time / dur) * 100 : 0}%` }} />
            </div>
            {hover && (
              <div className={`p-hover ${video.storyboard ? 'with-preview' : ''}`} style={{ left: hover.x, width: video.storyboard && video.storyboard.w + 4 }}>
                {video.storyboard && <SeekPreview sb={video.storyboard} t={hover.t} />}
                {chapterAt(hover.t) && <div>{chapterAt(hover.t)!.title}</div>}
                {(() => {
                  const s = segments.find((x) => hover.t >= x.start && hover.t <= x.end && x.category !== 'poi_highlight');
                  return s ? <div style={{ color: SB_COLORS[s.category] }}>{SB_LABELS[s.category]}</div> : null;
                })()}
                <div>{formatDuration(hover.t)}</div>
              </div>
            )}
          </div>
        )}
        <div className="p-row">
          {onPrev && (
            <button className="p-btn" aria-label="Vorheriges Video" onClick={onPrev}>
              <Icon name="prev" size={28} />
            </button>
          )}
          <button className="p-btn" aria-label={playing ? 'Pause (k)' : 'Wiedergabe (k)'} onClick={togglePlay}>
            <Icon name={ended ? 'replay' : playing ? 'pause' : 'play'} size={32} />
          </button>
          {onNext && next && (
            <button className="p-btn" aria-label="Nächstes Video (Umschalt+N)" onClick={onNext}>
              <Icon name="next" size={28} />
            </button>
          )}
          <div className="p-vol">
            <button className="p-btn" aria-label="Stummschalten (m)" onClick={() => (videoRef.current!.muted = !videoRef.current!.muted)}>
              <Icon name={volIcon} size={26} />
            </button>
            <input type="range" min={0} max={1} step={0.01} value={muted ? 0 : volume} onChange={(e) => setVol(Number(e.target.value))} aria-label="Lautstärke" />
          </div>
          <div className="p-time">
            {isLive ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: '#f00', display: 'inline-block' }} /> LIVE
              </span>
            ) : (
              <>
                {formatDuration(time)} / {formatDuration(dur)}
              </>
            )}
          </div>
          {curChapter && video.chapters.length > 1 && <div className="p-chapter">• {curChapter.title}</div>}
          {highlight && settings.sponsorblock.categories.poi_highlight === 'manual' && time < highlight.start && (
            <button className="pill sm" style={{ background: 'rgba(255,255,255,.15)', color: '#fff', marginLeft: 8 }} onClick={() => (videoRef.current!.currentTime = highlight.start)}>
              Zum Highlight
            </button>
          )}
          <div className="p-spacer" />
          {video.captions.length > 0 && (
            <button
              className={`p-btn ${captionLang ? 'cc-on' : ''}`}
              aria-label="Untertitel (c)"
              onClick={() => void enableCaptions(captionLang ? null : (video.captions.find((c) => c.lang.startsWith(settings.player.captionLang)) ?? video.captions[0]).lang)}
            >
              <Icon name="cc" size={26} />
            </button>
          )}
          <button className="p-btn" aria-label="Einstellungen" onClick={() => setMenu(menu ? null : 'main')}>
            <Icon name="settings" size={24} />
          </button>
          {onTheater && !fullscreen && (
            <button className="p-btn p-theater" aria-label="Kinomodus (t)" onClick={onTheater}>
              <Icon name="theater" size={26} style={{ transform: theater ? 'scaleX(0.8)' : undefined }} />
            </button>
          )}
          <button className="p-btn" aria-label="Vollbild (f)" onClick={toggleFullscreen}>
            <Icon name={fullscreen ? 'fullscreenExit' : 'fullscreen'} size={28} />
          </button>
        </div>
      </div>

      {menu && (
        <div className="p-menu" onClick={(e) => e.stopPropagation()}>
          {menu === 'main' && (
            <>
              {heights.length > 0 && (
                <button onClick={() => setMenu('quality')}>
                  <span>Qualität</span>
                  <span className="muted" style={{ color: '#ccc' }}>
                    {qualityLabel} ›
                  </span>
                </button>
              )}
              {!isLive && (
                <button onClick={toggleAudioOnly} title="Lädt nur die Tonspur – spart Datenvolumen">
                  <span>
                    <Icon name="headphones" size={20} style={{ verticalAlign: 'middle', marginRight: 8 }} />
                    Nur Ton
                  </span>
                  <span style={{ color: '#ccc' }}>{audioOnly ? 'An' : 'Aus'}</span>
                </button>
              )}
              <button onClick={() => setMenu('speed')}>
                <span>Wiedergabegeschwindigkeit</span>
                <span style={{ color: '#ccc' }}>{speed === 1 ? 'Normal' : `${speed}x`} ›</span>
              </button>
              {video.captions.length > 0 && (
                <button onClick={() => setMenu('captions')}>
                  <span>Untertitel</span>
                  <span style={{ color: '#ccc' }}>{captionLang ? video.captions.find((c) => c.lang === captionLang)?.name : 'Aus'} ›</span>
                </button>
              )}
              {audioTracks.length > 1 && (
                <button onClick={() => setMenu('audio')}>
                  <span>Audiospur</span>
                  <span style={{ color: '#ccc' }}>{audioTracks.find((a) => a.active)?.label ?? audioTracks.find((a) => a.active)?.language} ›</span>
                </button>
              )}
              <button disabled style={{ opacity: 0.6, cursor: 'default', fontSize: 12 }}>
                <span>Quelle: {source || '–'}</span>
              </button>
            </>
          )}
          {menu === 'quality' && (
            <>
              <button className="head" onClick={() => setMenu('main')}>
                ‹ Qualität
              </button>
              {heights.map((h) => (
                <button
                  key={h}
                  className={quality === String(h) ? 'sel' : ''}
                  onClick={() => {
                    setQuality(String(h));
                    applyQuality(String(h));
                    setMenu(null);
                  }}
                >
                  <span>
                    {h}p{h >= 2160 ? ' 4K' : h >= 1440 ? ' HD' : h >= 720 ? ' HD' : ''}
                  </span>
                  {quality === String(h) && <Icon name="check" size={20} />}
                </button>
              ))}
              <button
                className={quality === 'auto' ? 'sel' : ''}
                onClick={() => {
                  setQuality('auto');
                  applyQuality('auto');
                  setMenu(null);
                }}
              >
                <span>Automatisch</span>
                {quality === 'auto' && <Icon name="check" size={20} />}
              </button>
            </>
          )}
          {menu === 'speed' && (
            <>
              <button className="head" onClick={() => setMenu('main')}>
                ‹ Wiedergabegeschwindigkeit
              </button>
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    videoRef.current!.playbackRate = s;
                    setMenu(null);
                  }}
                >
                  <span>{s === 1 ? 'Normal' : s}</span>
                  {speed === s && <Icon name="check" size={20} />}
                </button>
              ))}
            </>
          )}
          {menu === 'captions' && (
            <>
              <button className="head" onClick={() => setMenu('main')}>
                ‹ Untertitel
              </button>
              <button onClick={() => (void enableCaptions(null), setMenu(null))}>
                <span>Aus</span>
                {!captionLang && <Icon name="check" size={20} />}
              </button>
              {video.captions.map((c) => (
                <button key={c.lang + c.name} onClick={() => (void enableCaptions(c.lang), setMenu(null))}>
                  <span>{c.name}</span>
                  {captionLang === c.lang && <Icon name="check" size={20} />}
                </button>
              ))}
            </>
          )}
          {menu === 'audio' && (
            <>
              <button className="head" onClick={() => setMenu('main')}>
                ‹ Audiospur
              </button>
              {audioTracks.map((a) => (
                <button
                  key={a.language + (a.label ?? '')}
                  onClick={() => {
                    const p = playerRef.current;
                    const t = (p.getAudioTracks() as any[]).find((x) => x.language === a.language && x.label === a.label);
                    if (t) p.selectAudioTrack(t);
                    setMenu(null);
                    setTimeout(refreshTracks, 300);
                  }}
                >
                  <span>{a.label ?? a.language}</span>
                  {a.active && <Icon name="check" size={20} />}
                </button>
              ))}
            </>
          )}
        </div>
      )}

      {ended && !countdown && next && !loop && (
        <Link to={next.href} className="p-osd" style={{ top: 'auto', bottom: 80, pointerEvents: 'auto' }}>
          Weiter: {next.title}
        </Link>
      )}
    </div>
  );
}
