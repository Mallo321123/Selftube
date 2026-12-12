import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { compactNumber } from '../lib/format';
import { Avatar, ErrorBox, Spinner, useDocumentTitle } from '../components/ui';

interface StatsData {
  watchTime: { today: number; week: number; month: number; total: number; videosMonth: number; since: string | null };
  sponsorblock: { month: number; total: number };
  daily: { day: string; seconds: number }[];
  weekdays: { dow: number; seconds: number }[];
  topChannels: { id: string; name: string; avatar?: string; seconds: number; videos: number }[];
  kinds: { kind: string; seconds: number }[];
  history: {
    videos: number;
    views: number;
    channels: number;
    first: string | null;
    monthly: { month: string; videos: number }[];
    rewatched: { id: string; title: string; channelId?: string; channelName?: string; count: number }[];
  };
  library: { subscriptions: number; playlists: number; blocked: number };
}

/** 3725 → "1 Std. 2 Min." */
export function humanDuration(s: number): string {
  if (s < 60) return `${Math.round(s)} Sek.`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} Min.`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} Std.${m % 60 ? ` ${m % 60} Min.` : ''}`;
  return `${(s / 86400).toLocaleString('de-DE', { maximumFractionDigits: 1 })} Tage`;
}

const KIND_LABEL: Record<string, string> = { video: 'Videos', short: 'Shorts', live: 'Livestreams', upcoming: 'Geplante Livestreams', premiere: 'Premieren' };
const DOW = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const date = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });

function Tile({ value, label }: { value: string; label: string }) {
  return (
    <div className="stat-tile">
      <div className="v">{value}</div>
      <div className="l">{label}</div>
    </div>
  );
}

function Bars({ data, label, title }: { data: { v: number; key: string }[]; label: (key: string, i: number) => string; title: (key: string, v: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.v));
  return (
    <>
      <div className="bars">
        {data.map((d) => (
          <div key={d.key} className="bar" title={title(d.key, d.v)}>
            <div style={{ height: `${(d.v / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="bar-labels">
        {data.map((d, i) => (
          <span key={d.key}>{label(d.key, i)}</span>
        ))}
      </div>
    </>
  );
}

export function Stats() {
  useDocumentTitle('Statistiken');
  const q = useQuery({ queryKey: ['stats'], queryFn: () => api<StatsData>('/api/stats'), staleTime: 60_000 });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? 'Keine Daten'} retry={() => q.refetch()} />;
  const s = q.data;
  const w = s.watchTime;
  const kindTotal = s.kinds.reduce((a, k) => a + k.seconds, 0);
  const topMax = Math.max(1, ...s.topChannels.map((c) => c.seconds));
  const weekdays = DOW.map((d, i) => ({ key: d, v: s.weekdays.find((x) => x.dow === i + 1)?.seconds ?? 0 }));

  return (
    <div className="page" style={{ maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 28, margin: '8px 0 4px' }}>Statistiken</h1>
      <p className="muted" style={{ margin: 0 }}>
        Alles wird auf deinem Server berechnet.{' '}
        {w.since ? `Die Schauzeit wird seit dem ${date(w.since)} erfasst.` : 'Die Schauzeit wird ab dem nächsten Video erfasst.'} Importierter Verlauf zählt bei den Videos, hat aber
        keine Schauzeit.
      </p>

      <div className="stats-tiles">
        <Tile value={humanDuration(w.today)} label="Heute geschaut" />
        <Tile value={humanDuration(w.week)} label="Letzte 7 Tage" />
        <Tile value={humanDuration(w.month)} label="Letzte 30 Tage" />
        <Tile value={humanDuration(w.total)} label="Insgesamt erfasst" />
        <Tile value={humanDuration(s.sponsorblock.total)} label="Von SponsorBlock gespart" />
        <Tile value={compactNumber(s.history.videos)} label="Videos im Verlauf" />
      </div>

      <section className="stats-section">
        <h2>Schauzeit der letzten 30 Tage</h2>
        <Bars
          data={s.daily.map((d) => ({ key: d.day, v: d.seconds }))}
          label={(k, i) => (i % 5 === 0 || i === s.daily.length - 1 ? new Date(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }) : '')}
          title={(k, v) => `${new Date(k).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' })}: ${humanDuration(v)}`}
        />
      </section>

      <div className="stats-cols">
        <section className="stats-section">
          <h2>Meistgeschaute Kanäle (30 Tage)</h2>
          {s.topChannels.length === 0 && <p className="muted">Noch keine Daten.</p>}
          <div className="stats-list">
            {s.topChannels.map((c, i) => (
              <Link to={`/channel/${c.id}`} key={c.id} className="row" style={{ color: 'inherit' }}>
                <span className="muted" style={{ textAlign: 'right' }}>
                  {i + 1}
                </span>
                <Avatar src={c.avatar} name={c.name} channelId={c.id} size={36} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{c.name}</div>
                  <div className="meter">
                    <div style={{ width: `${(c.seconds / topMax) * 100}%` }} />
                  </div>
                </div>
                <span className="muted" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
                  {humanDuration(c.seconds)} · {c.videos} {c.videos === 1 ? 'Video' : 'Videos'}
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="stats-section">
          <h2>Nach Wochentag (90 Tage)</h2>
          <Bars data={weekdays} label={(k) => k} title={(k, v) => `${k}: ${humanDuration(v)}`} />
          {kindTotal > 0 && (
            <>
              <h2 style={{ marginTop: 28 }}>Formate (30 Tage)</h2>
              <div className="stats-list">
                {s.kinds.map((k) => (
                  <div key={k.kind}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                      <span>{KIND_LABEL[k.kind] ?? k.kind}</span>
                      <span className="muted">
                        {humanDuration(k.seconds)} · {Math.round((k.seconds / kindTotal) * 100)} %
                      </span>
                    </div>
                    <div className="stats-list">
                      <div className="meter">
                        <div style={{ width: `${(k.seconds / kindTotal) * 100}%` }} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      <section className="stats-section">
        <h2>Verlauf pro Monat</h2>
        <p className="muted" style={{ marginTop: -6 }}>
          Neu geschaute Videos – jedes Video zählt im Monat, in dem du es zuletzt gesehen hast (inkl. Import).
        </p>
        {s.history.monthly.length ? (
          <Bars
            data={s.history.monthly.map((m) => ({ key: m.month, v: m.videos }))}
            label={(k, i) => (i % 3 === 0 ? new Date(`${k}-01`).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' }) : '')}
            title={(k, v) => `${new Date(`${k}-01`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}: ${v} Videos`}
          />
        ) : (
          <p className="muted">Noch keine Daten.</p>
        )}
      </section>

      <div className="stats-cols">
        <section className="stats-section">
          <h2>Am häufigsten geschaut</h2>
          {s.history.rewatched.length === 0 && <p className="muted">Noch kein Video mehrfach geschaut.</p>}
          <div className="stats-list">
            {s.history.rewatched.map((v) => (
              <Link key={v.id} to={`/watch?v=${v.id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: 'inherit' }}>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {v.title}
                  {v.channelName && <span className="muted"> · {v.channelName}</span>}
                </span>
                <span className="muted" style={{ whiteSpace: 'nowrap' }}>
                  {v.count}×
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="stats-section">
          <h2>Bibliothek</h2>
          <div className="stats-tiles" style={{ marginTop: 0 }}>
            <Tile value={compactNumber(s.library.subscriptions)} label="Abos" />
            <Tile value={compactNumber(s.history.channels)} label="Kanäle im Verlauf" />
            <Tile value={compactNumber(s.history.views)} label="Aufrufe im Verlauf" />
            <Tile value={compactNumber(s.library.playlists)} label="Playlists" />
            <Tile value={compactNumber(s.library.blocked)} label="Blockierte Kanäle" />
            <Tile value={s.history.first ? new Date(s.history.first).getFullYear().toString() : '–'} label="Ältester Verlaufseintrag" />
          </div>
        </section>
      </div>
    </div>
  );
}
