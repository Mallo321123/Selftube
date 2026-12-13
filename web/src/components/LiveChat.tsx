import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type GoogleStatus } from '../lib/api';
import { applyChat, type ChatEvent, type ChatMessage } from '../lib/chat';
import { formatDuration } from '../lib/format';
import { Icon } from './Icon';
import { Avatar, Spinner, useToast } from './ui';

const SHOWN = 150;
const ROLE = { owner: 'Kanalinhaber', mod: 'Moderator', member: 'Mitglied' };

interface Chat { messages: ChatMessage[]; loading: boolean; error: string | null; ended?: boolean }

/** Running stream: asks the server every few seconds, it fetches once for all viewers. */
function useLive(id: string, enabled: boolean): Chat {
  const [s, setS] = useState<Chat>({ messages: [], loading: true, error: null });
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let timer = 0;
    let seq = 0;
    const poll = async () => {
      let wait = 3000;
      if (document.visibilityState === 'visible') {
        try {
          const r = await api<{ events: ChatEvent[]; reset: boolean; seq: number; ended: boolean }>(`/api/videos/${id}/chat?after=${seq}`);
          if (stop) return;
          seq = r.seq;
          setS((p) => ({ messages: applyChat(r.reset ? [] : p.messages, r.events).slice(-SHOWN * 2), loading: false, error: null, ended: r.ended }));
          if (r.ended) return;
        } catch (e: any) {
          if (stop) return;
          setS((p) => ({ ...p, loading: false, error: e.message }));
          wait = 15_000;
        }
      }
      timer = window.setTimeout(poll, wait);
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id, enabled]);
  return s;
}

/** Recorded stream: loads the messages around the playback position and shows them in time with the video. */
function useReplay(id: string, enabled: boolean): Chat {
  const [s, setS] = useState<Chat>({ messages: [], loading: true, error: null });
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let busy = false;
    let retryAt = 0;
    let list: ChatMessage[] = [];
    let from = Infinity; // loaded range in seconds
    let end = -1;
    let next: string | undefined;
    let soughtAt = -Infinity;
    const load = async (t: number, token?: string) => {
      busy = true;
      try {
        const r = await api<{ events: ChatEvent[]; next?: string }>(`/api/videos/${id}/chat?${token ? `c=${encodeURIComponent(token)}` : `t=${Math.floor(t)}`}`);
        if (stop) return;
        list = applyChat(token ? list : [], r.events);
        if (token && list.length > 3000) {
          list = list.slice(-2000);
          from = list[0].offset ?? 0;
        }
        if (!token) {
          from = Math.min(t, list[0]?.offset ?? t);
          soughtAt = t;
        }
        next = r.next;
        end = next ? list.at(-1)?.offset ?? t : Infinity;
        setS({ messages: list, loading: false, error: null });
      } catch (e: any) {
        if (stop) return;
        retryAt = Date.now() + 15_000;
        setS((p) => ({ ...p, loading: false, error: e.message }));
      } finally {
        busy = false;
      }
    };
    const tick = () => {
      const t = document.querySelector<HTMLVideoElement>('.player-shell video')?.currentTime ?? 0;
      setNow(t);
      if (busy || Date.now() < retryAt) return;
      if (t < from || (t > end + 60 && Math.abs(t - soughtAt) > 60)) void load(t);
      else if (t > end - 15 && next) void load(t, next);
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [id, enabled]);
  const messages = useMemo(() => s.messages.filter((m) => (m.offset ?? 0) <= now), [s.messages, now]);
  return { ...s, messages };
}

function Message({ m }: { m: ChatMessage }) {
  const card = !!(m.amount || m.note);
  return (
    <div className={`chat-msg ${card ? 'card' : ''}`} style={m.bg ? { background: m.bg, color: m.fg } : undefined}>
      <Avatar src={m.avatar} name={m.author.replace(/^@/, '')} size={24} />
      <div className="chat-body">
        {m.offset != null && <span className="chat-time">{formatDuration(m.offset)}</span>}
        {m.authorId ? (
          <Link to={`/channel/${m.authorId}`} className={`chat-author ${m.role ?? ''}`} title={m.role && ROLE[m.role]}>
            {m.author}
          </Link>
        ) : (
          <span className="chat-author">{m.author}</span>
        )}
        {m.amount && <b className="chat-amount">{m.amount}</b>}
        {m.note && <span className="chat-note">{m.note}</span>}
        {m.runs.map((r, i) => (typeof r === 'string' ? <span key={i}>{r}</span> : <img key={i} className="chat-emoji" src={r.emoji} alt={r.alt} title={r.alt} loading="lazy" />))}
      </div>
    </div>
  );
}

const MAX = 200; // YouTube's limit per message

/** Writes with the linked Google account; the message then arrives like everybody else's. */
function ChatInput({ videoId, onSent }: { videoId: string; onSent: () => void }) {
  const google = useQuery({ queryKey: ['google'], queryFn: () => api<GoogleStatus>('/api/google/status'), staleTime: 10 * 60_000 });
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const g = google.data;
  if (!g?.enabled) return null;
  if (!g.connected || g.hasChannel === false) {
    return (
      <p className="chat-hint muted">
        {g.connected ? 'Zum Schreiben braucht dein Google-Konto einen YouTube-Kanal.' : 'Zum Schreiben brauchst du ein verknüpftes Google-Konto.'}{' '}
        <Link to="/settings/account" style={{ textDecoration: 'underline' }}>
          Zu den Einstellungen
        </Link>
      </p>
    );
  }
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await api(`/api/google/chat/${videoId}`, { method: 'POST', body: { text } });
      setText('');
      onSent();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="chat-input"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <input
        className="input"
        placeholder={g.channelTitle ? `Als „${g.channelTitle}“ schreiben…` : 'Nachricht schreiben…'}
        aria-label="Nachricht an den Live-Chat"
        value={text}
        maxLength={MAX}
        autoComplete="off"
        enterKeyHint="send"
        onChange={(e) => setText(e.target.value)}
      />
      {text.length > MAX - 50 && <span className="muted">{MAX - text.length}</span>}
      <button className="pill blue sm" disabled={!text.trim() || busy}>
        Senden
      </button>
    </form>
  );
}

export function LiveChat({ videoId, kind, onClose }: { videoId: string; kind: 'live' | 'replay'; onClose: () => void }) {
  const live = useLive(videoId, kind === 'live');
  const replay = useReplay(videoId, kind === 'replay');
  const { messages, loading, error, ended } = kind === 'live' ? live : replay;
  const shown = messages.slice(-SHOWN);

  // follow the newest message unless the user scrolled up
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const last = shown.at(-1)?.id;
  useLayoutEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [last, shown.length, follow]);

  return (
    <section className="transcript chat" aria-label="Live-Chat">
      <div className="transcript-head">
        <h2>{kind === 'live' ? 'Live-Chat' : 'Chat-Wiedergabe'}</h2>
        <button className="icon-btn" aria-label="Chat schließen" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="chat-body-wrap">
      <div
        className="chat-list"
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}
      >
        {loading && <Spinner />}
        {!loading && !error && !shown.length && <p className="muted">{kind === 'live' ? 'Noch keine Nachrichten.' : 'Bis hierhin gibt es keine Nachrichten.'}</p>}
        {shown.map((m) => (
          <Message key={m.id} m={m} />
        ))}
        {error && <p className="muted">{error}</p>}
        {ended && <p className="muted">Der Chat ist beendet.</p>}
      </div>
      {!follow && (
        <button className="pill sm chat-down" onClick={() => setFollow(true)}>
          Zu den neuesten Nachrichten
        </button>
      )}
      </div>
      {kind === 'live' && !ended && <ChatInput videoId={videoId} onSent={() => setFollow(true)} />}
    </section>
  );
}
