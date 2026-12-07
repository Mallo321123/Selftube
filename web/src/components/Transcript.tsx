import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { VideoDetails } from '../lib/api';
import { formatDuration } from '../lib/format';
import { cueAt, parseTranscript, searchTranscript, type Range } from '../lib/transcript';
import { Icon } from './Icon';
import { Spinner } from './ui';

const video = () => document.querySelector<HTMLVideoElement>('.player-shell video');

function Marked({ text, ranges }: { text: string; ranges?: Range[] }) {
  if (!ranges) return <>{text}</>;
  const out = [];
  let pos = 0;
  for (const [from, to] of ranges) {
    out.push(text.slice(pos, from), <mark key={from}>{text.slice(from, to)}</mark>);
    pos = to;
  }
  out.push(text.slice(pos));
  return <>{out}</>;
}

/** Searchable transcript: click a line to jump there. */
export function Transcript({ d, preferred, onSeek, onClose }: { d: VideoDetails; preferred: string; onSeek: (t: number) => void; onClose: () => void }) {
  const tracks = d.captions;
  const [url, setUrl] = useState('');
  const track = tracks.find((c) => c.url === url) ?? tracks.find((c) => c.lang.startsWith(preferred) && !c.auto) ?? tracks.find((c) => c.lang.startsWith(preferred)) ?? tracks[0];
  const q = useQuery({
    queryKey: ['transcript', track?.url],
    queryFn: async () => {
      const res = await fetch(track.url);
      if (!res.ok) throw new Error('Untertitel konnten nicht geladen werden');
      return parseTranscript(await res.text());
    },
    enabled: !!track,
    staleTime: Infinity,
    retry: 1,
  });
  const cues = q.data ?? [];
  const [query, setQuery] = useState('');
  const found = useMemo(() => searchTranscript(cues, query), [cues, query]);
  const searching = query.trim().length > 0;

  // highlight the line being spoken and keep it in view, unless the user is searching or scrolling
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const touched = useRef(0);
  useEffect(() => {
    const tick = () => setActive(cueAt(cues, video()?.currentTime ?? 0));
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [cues]);
  useEffect(() => {
    if (searching || Date.now() - touched.current < 5000) return;
    const box = list.current;
    const el = box?.querySelector<HTMLElement>('.active');
    // only this list scrolls, never the page
    if (box && el) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2, behavior: 'smooth' });
  }, [active, searching]);

  const rows = cues.map((c, i) => ({ c, i })).filter(({ i }) => !searching || found.ranges.has(i));

  return (
    <section className="transcript" aria-label="Transkript">
      <div className="transcript-head">
        <h2>Transkript</h2>
        {tracks.length > 1 && (
          <select className="input" aria-label="Sprache" value={track.url} onChange={(e) => setUrl(e.target.value)}>
            {tracks.map((c) => (
              <option key={c.url} value={c.url}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <button className="icon-btn" aria-label="Transkript schließen" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="transcript-search">
        <input
          className="input"
          type="search"
          placeholder="Im Transkript suchen"
          aria-label="Im Transkript suchen"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && rows[0] && searching && onSeek(rows[0].c.start)}
        />
        {searching && !q.isLoading && <span className="muted">{found.hits === 1 ? '1 Treffer' : `${found.hits} Treffer`}</span>}
      </div>
      <div className="transcript-list" ref={list} onWheel={() => (touched.current = Date.now())} onTouchMove={() => (touched.current = Date.now())}>
        {!track && <p className="muted">Dieses Video hat keine Untertitel.</p>}
        {q.isLoading && track && <Spinner />}
        {q.error && <p className="muted">Untertitel konnten nicht geladen werden.</p>}
        {q.data && !searching && cues.length === 0 && <p className="muted">Die Untertitel sind leer.</p>}
        {rows.map(({ c, i }) => (
          <button key={i} className={`transcript-cue ${i === active ? 'active' : ''}`} onClick={() => onSeek(c.start)}>
            <span className="t">{formatDuration(c.start)}</span>
            <span>
              <Marked text={c.text} ranges={found.ranges.get(i)} />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
