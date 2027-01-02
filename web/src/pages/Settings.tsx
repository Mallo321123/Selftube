import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type GoogleStatus, type Settings as S } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Icon, type IconName } from '../components/Icon';
import { Avatar, Switch, useDocumentTitle, useToast } from '../components/ui';
import { useChannelBlock, useHideVideo, type BlockedChannel } from '../lib/blocked';
import { SB_COLORS, SB_LABELS } from '../components/Player';
import { formatBytes } from '../lib/format';

function BlockedChannels() {
  const list = useQuery({ queryKey: ['blocked-channels'], queryFn: () => api<BlockedChannel[]>('/api/blocked-channels') });
  const { unblock } = useChannelBlock();
  const hidden = useQuery({ queryKey: ['hidden-videos'], queryFn: () => api<{ count: number }>('/api/hidden-videos') });
  const { reset } = useHideVideo();
  const toast = useToast();
  return (
    <>
      {!!hidden.data?.count && (
        <div className="set-row">
          <div>
            <div className="lbl">Ausgeblendete Videos</div>
            <div className="hint">{hidden.data.count} {hidden.data.count === 1 ? 'Video ist' : 'Videos sind'} als „Nicht interessiert“ markiert</div>
          </div>
          <button
            className="pill"
            onClick={async () => {
              await reset();
              toast('Ausgeblendete Videos werden wieder vorgeschlagen');
            }}
          >
            Zurücksetzen
          </button>
        </div>
      )}
      <h3 style={{ marginTop: 28 }}>Blockierte Kanäle</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Videos dieser Kanäle tauchen nicht mehr auf der Startseite, im Abo-Feed, bei Shorts, in der Suche und bei ähnlichen Videos auf. Blockieren kannst du über das
        ⋮-Menü eines Videos oder auf der Kanalseite.
      </p>
      {list.data?.length === 0 && <p className="muted">Keine Kanäle blockiert.</p>}
      {list.data?.map((c) => (
        <div key={c.id} className="set-row">
          <Link to={`/channel/${c.id}`} style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <Avatar src={c.avatar} name={c.name} channelId={c.id} size={36} />
            <span className="lbl">{c.name}</span>
          </Link>
          <button
            className="pill"
            onClick={async () => {
              await unblock(c.id);
              toast(`${c.name} wird wieder empfohlen`);
            }}
          >
            Entfernen
          </button>
        </div>
      ))}
    </>
  );
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row">
      <div>
        <div className="lbl">{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function useSet() {
  const { settings, updateSettings } = useAuth();
  const toast = useToast();
  const set = <K extends keyof S>(section: K, patch: Partial<S[K]>) =>
    updateSettings((s) => ({ ...s, [section]: { ...s[section], ...patch } })).catch((e) => toast(e.message));
  return { s: settings!, set };
}

// what YouTube dubs into or what videos are commonly in
const LANGUAGES = 'ar bg bn ca cs da de el en es et fa fi fil fr he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv ta te th tr uk ur vi zh'.split(' ');
const languageNames = new Intl.DisplayNames(['de'], { type: 'language' });

const languageOptions = (extra: string[] = []) =>
  [...new Set([...LANGUAGES, ...extra])].map((k): [string, string] => [k, languageNames.of(k) ?? k]).sort((a, b) => a[1].localeCompare(b[1], 'de'));

function LanguageList({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="lang-list">
      {value.map((l) => (
        <button key={l} className="chip" aria-label={`${languageNames.of(l)} entfernen`} onClick={() => onChange(value.filter((x) => x !== l))}>
          {languageNames.of(l)} <Icon name="close" size={16} />
        </button>
      ))}
      <select className="input" aria-label="Sprache hinzufügen" value="" onChange={(e) => onChange([...value, e.target.value])}>
        <option value="" disabled>
          Hinzufügen …
        </option>
        {languageOptions()
          .filter(([k]) => !value.includes(k))
          .map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
      </select>
    </div>
  );
}

function PlayerSettings() {
  const { s, set } = useSet();
  const p = s.player;
  return (
    <>
      <h2>Wiedergabe</h2>
      <p className="lead">Standardwerte für den Player. Sie gelten auf allen Geräten.</p>
      <Row label="Autoplay" hint="Videos starten sofort nach dem Öffnen">
        <Switch on={p.autoplay} onChange={(v) => set('player', { autoplay: v })} />
      </Row>
      <Row label="Nächstes Video automatisch abspielen" hint="Am Ende eines Videos startet nach kurzem Countdown das nächste">
        <Switch on={p.autoplayNext} onChange={(v) => set('player', { autoplayNext: v })} />
      </Row>
      <Row label="Vorschau beim Darüberfahren" hint="Videos spielen stumm im Vorschaubild, wenn die Maus darauf stehen bleibt">
        <Switch on={p.hoverPreview} onChange={(v) => set('player', { hoverPreview: v })} />
      </Row>
      <Row label="An letzter Position fortsetzen" hint="Synchronisiert über alle Geräte">
        <Switch on={p.resume} onChange={(v) => set('player', { resume: v })} />
      </Row>
      <Row label="Bevorzugte Qualität">
        <select className="input" value={p.quality} onChange={(e) => set('player', { quality: e.target.value as any })}>
          <option value="auto">Automatisch</option>
          {['2160', '1440', '1080', '720', '480', '360', '240', '144'].map((q) => (
            <option key={q} value={q}>
              {q}p
            </option>
          ))}
        </select>
      </Row>
      <Row label="Bevorzugter Codec" hint="AV1 spart Bandbreite, H.264 schont schwache Geräte">
        <select className="input" value={p.codec} onChange={(e) => set('player', { codec: e.target.value as any })}>
          <option value="auto">Automatisch</option>
          <option value="av1">AV1</option>
          <option value="vp9">VP9</option>
          <option value="h264">H.264</option>
        </select>
      </Row>
      <Row label="Vorausladen" hint="Mehr überbrückt Aussetzer, braucht aber mehr Arbeitsspeicher und Daten. Bei hoher Auflösung begrenzt der Browser den Puffer.">
        <select className="input" value={p.buffer} onChange={(e) => set('player', { buffer: e.target.value as any })}>
          <option value="30">30 Sekunden</option>
          <option value="60">1 Minute</option>
          <option value="120">2 Minuten</option>
          <option value="300">5 Minuten</option>
        </select>
      </Row>
      <Row label="Standard-Geschwindigkeit">
        <select className="input" value={p.speed} onChange={(e) => set('player', { speed: Number(e.target.value) })}>
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => (
            <option key={v} value={v}>
              {v === 1 ? 'Normal' : `${v}x`}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Untertitel standardmäßig anzeigen">
        <Switch on={p.captions} onChange={(v) => set('player', { captions: v })} />
      </Row>
      <Row label="Untertitelsprache">
        <select className="input" value={p.captionLang} onChange={(e) => set('player', { captionLang: e.target.value })}>
          {[
            ['de', 'Deutsch'],
            ['en', 'Englisch'],
            ['fr', 'Französisch'],
            ['es', 'Spanisch'],
            ['it', 'Italienisch'],
          ].map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Sprachen, die ich verstehe" hint="Videos in diesen Sprachen laufen immer mit der Original-Tonspur">
        <LanguageList value={p.languages} onChange={(languages) => set('player', { languages })} />
      </Row>
      <Row label="Andere Sprachen übersetzen in" hint="Spielt die synchronisierte Tonspur, falls das Video eine hat – sonst das Original">
        <select className="input" value={p.dubLang} onChange={(e) => set('player', { dubLang: e.target.value })}>
          <option value="original">Nicht übersetzen</option>
          {languageOptions([p.dubLang].filter((l) => l !== 'original')).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Kinomodus">
        <Switch on={p.theater} onChange={(v) => set('player', { theater: v })} />
      </Row>
      <div className="card-box muted" style={{ fontSize: 13, lineHeight: '20px' }}>
        <b>Tastenkürzel:</b> Leertaste/K Play/Pause · J/L ±10 s · ←/→ ±5 s · ↑/↓ Lautstärke · M stumm · F Vollbild · T Kinomodus · C Untertitel · Umschalt+N
        nächstes Video · &lt;/&gt; Geschwindigkeit · 0–9 springen · / Suche · bei 360°-Videos W/A/S/D umsehen, +/− zoomen
      </div>
    </>
  );
}

function ContentSettings() {
  const { s, set } = useSet();
  const c = s.content;
  return (
    <>
      <h2>Inhalte</h2>
      <p className="lead">Lege fest, welche Formate in Feeds, Suche und Empfehlungen auftauchen.</p>
      <Row label="Videos anzeigen">
        <Switch on={c.showVideos} onChange={(v) => set('content', { showVideos: v })} />
      </Row>
      <Row label="Shorts anzeigen" hint="Blendet auch den Shorts-Bereich in der Seitenleiste nicht aus, aber leert Feeds">
        <Switch on={c.showShorts} onChange={(v) => set('content', { showShorts: v })} />
      </Row>
      <Row label="Livestreams anzeigen" hint="Laufende, geplante und vergangene Livestreams">
        <Switch on={c.showLive} onChange={(v) => set('content', { showLive: v })} />
      </Row>
      <Row label="Premieren anzeigen" hint="Videos, die zu einem festen Zeitpunkt erstmals gezeigt werden, solange sie noch nicht gelaufen sind">
        <Switch on={c.showPremieres} onChange={(v) => set('content', { showPremieres: v })} />
      </Row>
      <Row label="Gesehene Videos im Abo-Feed ausblenden">
        <Switch on={c.hideWatched} onChange={(v) => set('content', { hideWatched: v })} />
      </Row>
      <Row
        label="KI-generierte Inhalte ausblenden"
        hint="Nutzt YouTubes Kennzeichnung „Mit KI erstellt“ und eindeutige Hinweise im Titel (#aiart, „KI-generiert“ …). Neue Videos werden im Hintergrund geprüft, einzelne können anfangs noch durchrutschen."
      >
        <Switch on={c.hideAi} onChange={(v) => set('content', { hideAi: v })} />
      </Row>
      <Row label="Empfehlungen auf der Startseite" hint="Ähnliche Videos zu dem, was du wirklich angesehen hast – berechnet auf deinem Server, ohne Google-Konto">
        <Switch on={c.relatedFromHistory} onChange={(v) => set('content', { relatedFromHistory: v })} />
      </Row>
      <BlockedChannels />
      <h2 style={{ marginTop: 32 }}>Darstellung</h2>
      <Row label="Design">
        <select className="input" value={s.ui.theme} onChange={(e) => set('ui', { theme: e.target.value as any })}>
          <option value="system">Wie Gerät</option>
          <option value="dark">Dunkel</option>
          <option value="light">Hell</option>
        </select>
      </Row>
      <Row label="Wiedergabeverlauf speichern">
        <Switch on={s.ui.history} onChange={(v) => set('ui', { history: v })} />
      </Row>
    </>
  );
}

function ExtrasSettings() {
  const { s, set } = useSet();
  const x = s.extras;
  return (
    <>
      <h2>Erweiterungen</h2>
      <p className="lead">
        Community-Daten von Drittanbietern. Die Abfragen stellt dein Server, die Dienste sehen also weder deine IP noch dein Konto. Alles ist standardmäßig aus.
      </p>
      <h3>DeArrow</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Ersetzt reißerische Titel und Thumbnails durch Vorschläge der Community (vom SponsorBlock-Team). Abgefragt wird k-anonym über ein Hash-Präfix, wie bei
        SponsorBlock. Den Originaltitel siehst du beim Darüberfahren mit der Maus.
      </p>
      <Row label="Titel ersetzen">
        <Switch on={x.dearrowTitles} onChange={(v) => set('extras', { dearrowTitles: v })} />
      </Row>
      <Row label="Thumbnails ersetzen" hint="Zeigt ein von der Community gewähltes Standbild aus dem Video statt des Clickbait-Thumbnails">
        <Switch on={x.dearrowThumbs} onChange={(v) => set('extras', { dearrowThumbs: v })} />
      </Row>
      <h3 style={{ marginTop: 28 }}>Return YouTube Dislike</h3>
      <Row label="Dislikes anzeigen" hint="Geschätzte „Mag ich nicht“-Zahlen aus archivierten Daten und Nutzern der Browser-Erweiterung – keine offiziellen Werte">
        <Switch on={x.ryd} onChange={(v) => set('extras', { ryd: v })} />
      </Row>
    </>
  );
}

function SponsorSettings() {
  const { s, set } = useSet();
  const sb = s.sponsorblock;
  return (
    <>
      <h2>SponsorBlock</h2>
      <p className="lead">
        Community-Segmente von{' '}
        <a href="https://sponsor.ajay.app" target="_blank" rel="noreferrer" style={{ color: 'var(--link)' }}>
          sponsor.ajay.app
        </a>
        . Abgefragt wird nur ein Hash-Präfix der Video-ID – der Dienst erfährt nicht, was du schaust.
      </p>
      <Row label="SponsorBlock aktivieren">
        <Switch on={sb.enabled} onChange={(v) => set('sponsorblock', { enabled: v })} />
      </Row>
      <Row label="Segmente in der Zeitleiste anzeigen">
        <Switch on={sb.showInBar} onChange={(v) => set('sponsorblock', { showInBar: v })} />
      </Row>
      {Object.keys(SB_LABELS).map((cat) => (
        <Row
          key={cat}
          label={SB_LABELS[cat]}
          hint={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, background: SB_COLORS[cat], display: 'inline-block' }} />
              {cat}
            </span>
          }
        >
          <select
            className="input"
            value={sb.categories[cat] ?? 'off'}
            disabled={!sb.enabled}
            onChange={(e) => set('sponsorblock', { categories: { ...sb.categories, [cat]: e.target.value as any } })}
          >
            {cat !== 'poi_highlight' && <option value="auto">Automatisch überspringen</option>}
            <option value="manual">{cat === 'poi_highlight' ? 'Sprung-Button anzeigen' : 'Überspringen-Button anzeigen'}</option>
            <option value="show">Nur in Zeitleiste anzeigen</option>
            <option value="off">Deaktiviert</option>
          </select>
        </Row>
      ))}
    </>
  );
}

interface SessionRow { id: string; user_agent: string | null; created_at: string; last_seen: string; current: boolean }

function describeUa(ua: string | null): string {
  if (!ua) return 'Unbekanntes Gerät';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|wget|python|node/i.test(ua) ? 'Skript' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} auf ${os}` : browser;
}

function SessionsBox() {
  const toast = useToast();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<SessionRow[]>('/api/auth/sessions') });
  const others = (sessions.data ?? []).filter((s) => !s.current).length;
  return (
    <div className="card-box">
      <h3 style={{ marginTop: 0 }}>Angemeldete Geräte</h3>
      <p className="muted">Wenn du ein Gerät nicht erkennst, melde es ab und ändere dein Passwort.</p>
      <table className="tbl">
        <tbody>
          {sessions.data?.map((s) => (
            <tr key={s.id}>
              <td>
                {describeUa(s.user_agent)}
                {s.current && <span className="muted"> · dieses Gerät</span>}
              </td>
              <td className="muted">zuletzt aktiv {new Date(s.last_seen).toLocaleString('de-DE')}</td>
              <td style={{ textAlign: 'right' }}>
                {!s.current && (
                  <button
                    className="pill sm"
                    onClick={async () => {
                      await api(`/api/auth/sessions/${s.id}`, { method: 'DELETE' });
                      void sessions.refetch();
                      toast('Gerät abgemeldet');
                    }}
                  >
                    Abmelden
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {others > 0 && (
        <button
          className="pill danger"
          style={{ marginTop: 12 }}
          onClick={async () => {
            const r = await api<{ count: number }>('/api/auth/sessions', { method: 'DELETE' });
            void sessions.refetch();
            toast(`${r.count} Gerät(e) abgemeldet`);
          }}
        >
          Alle anderen Geräte abmelden
        </button>
      )}
    </div>
  );
}

interface TokenRow { id: number; name: string; canWrite: boolean; createdAt: string; lastUsedAt: string | null }

/** Access for AI assistants through the Model Context Protocol. */
function McpBox() {
  const toast = useToast();
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api<TokenRow[]>('/api/tokens') });
  const [name, setName] = useState('');
  const [canWrite, setCanWrite] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const url = `${location.origin}/mcp`;
  const command = `claude mcp add --transport http --scope user selftube ${url} --header "Authorization: Bearer ${fresh}"`;
  const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => toast('Kopiert'));
  return (
    <div className="card-box">
      <h3 style={{ marginTop: 0 }}>KI-Assistenten (MCP)</h3>
      <p className="muted">
        Assistenten wie Claude können über <code>{url}</code> in deinem Namen suchen, Transkripte lesen und Abos, Verlauf und Playlists abfragen. Was sie abrufen,
        landet beim Anbieter des Assistenten. Kommentare oder Chat-Nachrichten schreiben können sie nicht.
      </p>
      {!!tokens.data?.length && (
        <table className="tbl">
          <tbody>
            {tokens.data.map((t) => (
              <tr key={t.id}>
                <td>
                  {t.name}
                  <span className="muted"> · {t.canWrite ? 'lesen und ändern' : 'nur lesen'}</span>
                </td>
                <td className="muted">{t.lastUsedAt ? `zuletzt benutzt ${new Date(t.lastUsedAt).toLocaleString('de-DE')}` : 'noch nicht benutzt'}</td>
                <td style={{ textAlign: 'right' }}>
                  <button
                    className="pill sm"
                    onClick={async () => {
                      await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
                      setFresh(null);
                      void tokens.refetch();
                      toast('Zugriff gelöscht');
                    }}
                  >
                    Löschen
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {fresh && (
        <div className="token-new">
          <p>
            <b>Das Token wird nur jetzt angezeigt.</b> Für Claude Code diesen Befehl im Terminal ausführen:
          </p>
          <code>{command}</code>
          <button className="pill sm" onClick={() => copy(command)}>
            Befehl kopieren
          </button>{' '}
          <button className="pill sm" onClick={() => copy(fresh)}>
            Nur Token kopieren
          </button>
        </div>
      )}
      <form
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 16 }}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            setFresh((await api<{ token: string }>('/api/tokens', { method: 'POST', body: { name, canWrite } })).token);
            setName('');
            void tokens.refetch();
          } catch (err: any) {
            toast(err.message);
          }
        }}
      >
        <input className="input" style={{ maxWidth: 220 }} placeholder="Name, z. B. Claude Code" aria-label="Name des Zugriffs" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)} /> darf Playlists und Abos ändern
        </label>
        <button className="pill primary" disabled={!name.trim()}>
          Zugriff anlegen
        </button>
      </form>
    </div>
  );
}

function AccountSettings() {
  const { user, status } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const google = useQuery({ queryKey: ['google'], queryFn: () => api<GoogleStatus>('/api/google/status') });
  const [pw, setPw] = useState({ current: '', next: '' });
  useEffect(() => {
    const g = params.get('google');
    if (g === 'ok') toast('Google-Konto verknüpft');
    else if (g) toast(`Verknüpfung fehlgeschlagen (${g})`);
  }, [params, toast]);
  return (
    <>
      <h2>Konto</h2>
      <p className="lead">Angemeldet als {user?.username}</p>
      <div className="card-box">
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="google" /> Google-Konto (optional)
        </h3>
        <p className="muted">
          Nur nötig, um auf YouTube zu liken, zu kommentieren oder im Live-Chat zu schreiben. Schauen, Abos, Suche und Verlauf laufen weiterhin anonym über deinen Server. Mit verknüpftem Konto
          sieht Google <i>diese</i> Aktionen deinem Konto zugeordnet.
        </p>
        {!status?.googleEnabled || !google.data?.enabled ? (
          <p className="muted">
            Der Administrator hat die Google-Integration nicht eingerichtet (<code>GOOGLE_CLIENT_ID</code>/<code>GOOGLE_CLIENT_SECRET</code>).
          </p>
        ) : google.data.connected ? (
          <>
          {google.data.hasChannel === false && (
            <div className="muted" style={{ marginBottom: 16 }}>
              <b>Dieses Konto hat keinen YouTube-Kanal, deshalb kannst du nicht kommentieren.</b>
              <ul>
                <li>
                  Kanal anlegen: <a href="https://www.youtube.com/create_channel" target="_blank" rel="noreferrer">youtube.com/create_channel</a> öffnen, dabei mit genau
                  diesem Google-Konto angemeldet sein. Danach diese Seite neu laden.
                </li>
                <li>Du hast schon einen Kanal? Dann die Verknüpfung trennen, neu verknüpfen und bei Google das Konto oder den Kanal auswählen, mit dem du kommentieren willst.</li>
              </ul>
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <span>
              Verknüpft{google.data.channelTitle ? ` mit „${google.data.channelTitle}“` : ''}
            </span>
            <button
              className="pill danger"
              onClick={async () => {
                await api('/api/google', { method: 'DELETE' });
                qc.invalidateQueries({ queryKey: ['google'] });
                toast('Verknüpfung entfernt');
              }}
            >
              Trennen
            </button>
          </div>
          </>
        ) : (
          <a className="pill primary" href="/api/google/connect">
            Mit Google verknüpfen
          </a>
        )}
      </div>
      <div className="card-box">
        <h3 style={{ marginTop: 0 }}>Passwort ändern</h3>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('/api/auth/password', { method: 'POST', body: pw });
              setPw({ current: '', next: '' });
              toast('Passwort geändert – andere Geräte wurden abgemeldet');
            } catch (err: any) {
              toast(err.message);
            }
          }}
          style={{ maxWidth: 360 }}
        >
          <div className="field">
            <label>Aktuelles Passwort</label>
            <input className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </div>
          <div className="field">
            <label>Neues Passwort (min. 8 Zeichen)</label>
            <input className="input" type="password" autoComplete="new-password" minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </div>
          <button className="pill primary" disabled={!pw.current || pw.next.length < 8}>
            Speichern
          </button>
        </form>
      </div>
      <SessionsBox />
      <McpBox />
    </>
  );
}

interface ImportRow { id: number; status: string; summary: { subscriptions?: number; history?: number; comments?: number; playlists?: { name: string; count: number }[]; files?: { name: string; result: string }[] }; error?: string; createdAt: string }

function ImportSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState<number | null>(null);
  const imports = useQuery({
    queryKey: ['imports'],
    queryFn: () => api<ImportRow[]>('/api/import'),
    refetchInterval: (q) => (q.state.data?.some((i) => i.status === 'running') ? 1500 : false),
  });
  const running = imports.data?.some((i) => i.status === 'running');
  useEffect(() => {
    if (!running && imports.data?.[0]?.status === 'done') {
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'imports' && q.queryKey[0] !== 'auth' });
    }
  }, [running, imports.data, qc]);

  const upload = (files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    const fd = new FormData();
    for (const f of list) fd.append('file', f, f.name);
    // XHR for upload progress (Takeout archives can be large)
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/import');
    xhr.setRequestHeader('x-selftube', '1');
    xhr.upload.onprogress = (e) => e.lengthComputable && setUploading(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      setUploading(null);
      if (xhr.status >= 400) {
        try {
          toast(JSON.parse(xhr.responseText).error);
        } catch {
          toast(`Upload fehlgeschlagen (${xhr.status})`);
        }
      }
      void imports.refetch();
    };
    xhr.onerror = () => (setUploading(null), toast('Upload fehlgeschlagen'));
    setUploading(0);
    xhr.send(fd);
  };

  return (
    <>
      <h2>Daten importieren</h2>
      <p className="lead">
        Abos, Wiedergabeverlauf, Playlists und eigene Kommentare aus Google Takeout oder einer anderen App übernehmen. Mehrfaches Importieren ist unproblematisch – Duplikate werden
        zusammengeführt.
      </p>
      <h3>Aus Google Takeout</h3>
      <ol className="muted" style={{ lineHeight: '24px', paddingLeft: 20 }}>
        <li>
          Öffne{' '}
          <a href="https://takeout.google.com/" target="_blank" rel="noreferrer" style={{ color: 'var(--link)' }}>
            takeout.google.com
          </a>{' '}
          und wähle nur <b>YouTube und YouTube Music</b> aus.
        </li>
        <li>
          Unter „Mehrere Formate“ für den <b>Verlauf</b> am besten <b>JSON</b> wählen (HTML wird auch unterstützt). Videos musst du nicht mit exportieren.
          Lass „Kommentare“ ausgewählt, wenn du deine bisherigen Kommentare unter „Meine Kommentare“ sehen willst.
        </li>
        <li>Lade das ZIP-Archiv (oder einzelne CSV/JSON/HTML-Dateien) hier hoch.</li>
      </ol>
      <h3>Aus anderen Apps</h3>
      <ul className="muted" style={{ lineHeight: '24px', paddingLeft: 20 }}>
        <li>
          <b>NewPipe</b> (auch Tubular, PipePipe): <i>Einstellungen → Backup und Wiederherstellung → Datenbank exportieren</i> – das ZIP enthält Abos, Verlauf mit
          Position und Playlists. Ein reiner Abo-Export (JSON) geht auch.
        </li>
        <li>
          <b>FreeTube</b>: <i>Einstellungen → Datenverwaltung</i> – Abos, Verlauf und Playlists jeweils im FreeTube-Format exportieren (<code>.db</code>) und alle hier
          hochladen.
        </li>
        <li>
          <b>Invidious</b>: <i>Einstellungen → Daten importieren/exportieren → Daten als JSON exportieren</i> (Abos, Verlauf, Playlists) oder Abos als OPML.
        </li>
        <li>
          <b>Selftube</b>: der Komplett-Export einer anderen Instanz (siehe unten).
        </li>
      </ul>
      <div
        className={`dropzone ${over ? 'over' : ''}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          upload(e.dataTransfer.files);
        }}
      >
        <Icon name="upload" size={48} />
        <p style={{ fontSize: 16 }}>{uploading != null ? `Wird hochgeladen… ${uploading} %` : running ? 'Import läuft…' : 'Takeout-Dateien hierher ziehen oder klicken'}</p>
        <p className="muted">.zip, .csv, .json, .html, .db, .opml</p>
        <input ref={input} type="file" multiple accept=".zip,.csv,.json,.html,.db,.opml,.xml" hidden onChange={(e) => e.target.files && upload(e.target.files)} />
      </div>
      {imports.data?.map((i) => (
        <div className="card-box" key={i.id}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <b>{i.status === 'running' ? '⏳ Läuft' : i.status === 'done' ? '✅ Abgeschlossen' : '❌ Fehlgeschlagen'}</b>
            <span className="muted">{new Date(i.createdAt).toLocaleString('de-DE')}</span>
          </div>
          {i.error && <div className="error">{i.error}</div>}
          {i.status !== 'running' && (
            <div style={{ marginTop: 8 }}>
              {i.summary.subscriptions ? <div>{i.summary.subscriptions} Abos</div> : null}
              {i.summary.history ? <div>{i.summary.history} Videos im Verlauf</div> : null}
              {i.summary.comments ? <div>{i.summary.comments} eigene Kommentare</div> : null}
              {i.summary.playlists?.map((p) => (
                <div key={p.name}>
                  Playlist „{p.name}“: {p.count} Videos
                </div>
              ))}
              {i.summary.files && i.summary.files.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="muted">Dateien ({i.summary.files.length})</summary>
                  {i.summary.files.map((f) => (
                    <div key={f.name} className="muted" style={{ fontSize: 12 }}>
                      {f.name}: {f.result}
                    </div>
                  ))}
                </details>
              )}
            </div>
          )}
        </div>
      ))}
      <h2 style={{ marginTop: 40 }}>Daten exportieren</h2>
      <p className="lead">Deine Daten gehören dir. Nimm sie mit – zu einer anderen Selftube-Instanz oder einer anderen App.</p>
      <div className="export-list">
        {EXPORTS.map(([file, title, hint]) => (
          <a key={file} className="set-row export-row" href={`/api/export/${file}`} download>
            <div>
              <div className="lbl">{title}</div>
              <div className="hint">{hint}</div>
            </div>
            <span className="pill">
              <Icon name="save" size={20} /> Herunterladen
            </span>
          </a>
        ))}
      </div>
    </>
  );
}

const EXPORTS: [string, string, string][] = [
  ['selftube.json', 'Komplett-Export (Selftube)', 'Abos, Verlauf mit Positionen, Playlists, blockierte Kanäle und Einstellungen – lässt sich in Selftube wieder importieren'],
  ['subscriptions.opml', 'Abos als OPML', 'Für RSS-Reader, Invidious, FreeTube und die meisten anderen Apps'],
  ['newpipe.json', 'Abos für NewPipe', 'Auch für LibreTube, Tubular und FreeTube'],
  ['invidious.json', 'Invidious-Format', 'Abos, Verlauf und Playlists für eine Invidious-Instanz'],
];

const gb = (mb: number) => Math.round((mb / 1024) * 10) / 10;

/** Quota input in GB; empty = default (only for per-user quotas). */
function QuotaInput({ mb, allowDefault, onSave }: { mb: number | null; allowDefault?: boolean; onSave: (mb: number | null) => Promise<void> }) {
  const [v, setV] = useState(mb == null ? '' : String(gb(mb)));
  useEffect(() => setV(mb == null ? '' : String(gb(mb))), [mb]);
  const commit = () => {
    const t = v.trim().replace(',', '.');
    if (t === '' && allowDefault) return void (mb != null && onSave(null));
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0) return setV(mb == null ? '' : String(gb(mb)));
    const next = Math.round(n * 1024);
    if (next !== mb) void onSave(next);
  };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <input
        className="input"
        style={{ width: 90, height: 32 }}
        inputMode="decimal"
        placeholder={allowDefault ? 'Standard' : undefined}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      GB
    </span>
  );
}

function ArchiveAdmin() {
  const toast = useToast();
  const q = useQuery({
    queryKey: ['admin-archive'],
    queryFn: () =>
      api<{
        defaultQuotaMb: number;
        users: { id: number; username: string; quotaMb: number | null; used: number; items: number }[];
        disk: { archiveBytes: number; files: number; free: number | null; total: number | null; reserve: number; problem: string | null };
        queue: { queued: number; running: number; failed: number };
      }>('/api/admin/archive'),
  });
  const d = q.data;
  const save = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn();
      toast('Kontingent gespeichert');
      void q.refetch();
    } catch (e: any) {
      toast(e.message);
    }
  };
  return (
    <>
      <h3 style={{ marginTop: 32 }}>Archiv & Downloads</h3>
      {d && (
        <>
          {d.disk.problem && <div className="error">{d.disk.problem}</div>}
          <p className="muted" style={{ marginTop: 0 }}>
            {d.disk.files} Dateien, {formatBytes(d.disk.archiveBytes)} im Archiv
            {d.disk.free != null && d.disk.total != null && ` · ${formatBytes(d.disk.free)} von ${formatBytes(d.disk.total)} frei auf dem Datenträger (${formatBytes(d.disk.reserve)} bleiben immer frei)`}
            {(d.queue.queued > 0 || d.queue.running > 0) && ` · ${d.queue.running} laufen, ${d.queue.queued} warten`}
            {d.queue.failed > 0 && ` · ${d.queue.failed} fehlgeschlagen`}. Gleiche Videos werden nur einmal gespeichert, zählen aber bei jedem Benutzer.
          </p>
          <Row label="Standard-Kontingent" hint="Für Benutzer ohne eigenes Kontingent. 0 = Archiv aus. Downloads auf das eigene Gerät zählen nicht.">
            <QuotaInput mb={d.defaultQuotaMb} onSave={(mb) => save(() => api('/api/admin/archive/default-quota', { method: 'PUT', body: { quotaMb: mb ?? 0 } }))()} />
          </Row>
          <table className="tbl" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Benutzer</th>
                <th>Belegt</th>
                <th>Kontingent (leer = Standard)</th>
              </tr>
            </thead>
            <tbody>
              {d.users.map((u) => {
                const quota = (u.quotaMb ?? d.defaultQuotaMb) * 1024 * 1024;
                return (
                  <tr key={u.id}>
                    <td>{u.username}</td>
                    <td className="muted">
                      {formatBytes(u.used)} · {u.items} {u.items === 1 ? 'Video' : 'Videos'}
                      {quota > 0 && ` · ${Math.round((u.used / quota) * 100)} %`}
                    </td>
                    <td>
                      <QuotaInput mb={u.quotaMb} allowDefault onSave={(mb) => save(() => api(`/api/admin/users/${u.id}/archive-quota`, { method: 'PUT', body: { quotaMb: mb } }))()} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

function AdminSettings() {
  const toast = useToast();
  const users = useQuery({ queryKey: ['admin-users'], queryFn: () => api<{ users: any[]; registration: 'open' | 'closed' }>('/api/admin/users') });
  const health = useQuery({ queryKey: ['stream-health'], queryFn: () => api<{ clients: string[]; health: Record<string, { ok: number; fails: number; lastFail: number }>; ytdlp: boolean; pot?: { enabled: boolean; reachable?: boolean; version?: string; lastOk?: string; lastError?: string; cached: number }; slow?: { at: string; kind: 'streams' | 'details'; ms: number; steps: { step: string; ms: number; ok: boolean; note?: string }[] }[] }>('/api/health/streams') });
  const vpn = useQuery({
    queryKey: ['vpn'],
    queryFn: () =>
      api<{
        enabled: boolean;
        autoRotate: boolean;
        status?: string;
        ip?: string;
        location?: string;
        lastRotation?: string;
        lastReason?: string;
        rotations: number;
        lastError?: string;
        rotating: boolean;
        testing: boolean;
        lastCanary?: string;
        history: { ip: string; country?: string; city?: string; org?: string; status: 'ok' | 'blocked' | 'unknown'; checkedAt?: string; since: string }[];
      }>('/api/admin/vpn'),
    // follow a switch or test live; an untested server gets its result within minutes
    refetchInterval: (q) => {
      const d = q.state.data;
      if (d?.rotating || d?.testing) return 2000;
      return d?.history.some((h) => h.ip === d.ip && h.status === 'unknown') ? 10_000 : false;
    },
  });
  const [rotating, setRotating] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', isAdmin: false });
  return (
    <>
      <h2>Verwaltung</h2>
      <p className="lead">Benutzer und Server-Einstellungen</p>
      <Row label="Öffentliche Registrierung" hint="Wenn aus, können nur Admins neue Benutzer anlegen">
        <Switch
          on={users.data?.registration === 'open'}
          onChange={async (on) => {
            await api('/api/admin/registration', { method: 'PUT', body: { mode: on ? 'open' : 'closed' } });
            void users.refetch();
          }}
        />
      </Row>
      <h3 style={{ marginTop: 32 }}>Benutzer</h3>
      <table className="tbl">
        <thead>
          <tr>
            <th>Name</th>
            <th>Rolle</th>
            <th>Abos</th>
            <th>Zuletzt aktiv</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.data?.users.map((u) => (
            <tr key={u.id}>
              <td>{u.username}</td>
              <td>{u.is_admin ? 'Admin' : 'Benutzer'}</td>
              <td>{u.subscriptions}</td>
              <td className="muted">{u.last_seen ? new Date(u.last_seen).toLocaleString('de-DE') : '–'}</td>
              <td style={{ textAlign: 'right' }}>
                <button
                  className="pill sm"
                  onClick={async () => {
                    const pw = prompt(`Neues Passwort für ${u.username} (min. 8 Zeichen):`);
                    if (!pw) return;
                    try {
                      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { password: pw } });
                      toast('Passwort gesetzt');
                    } catch (e: any) {
                      toast(e.message);
                    }
                  }}
                >
                  Passwort
                </button>{' '}
                <button
                  className="pill sm"
                  onClick={async () => {
                    try {
                      await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { isAdmin: !u.is_admin } });
                      void users.refetch();
                    } catch (e: any) {
                      toast(e.message);
                    }
                  }}
                >
                  {u.is_admin ? 'Admin entziehen' : 'Zum Admin'}
                </button>{' '}
                <button
                  className="pill sm danger"
                  onClick={async () => {
                    if (!confirm(`${u.username} und alle Daten löschen?`)) return;
                    try {
                      await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
                      void users.refetch();
                    } catch (e: any) {
                      toast(e.message);
                    }
                  }}
                >
                  <Icon name="delete" size={18} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="card-box"
        style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/api/admin/users', { method: 'POST', body: form });
            setForm({ username: '', password: '', isAdmin: false });
            void users.refetch();
            toast('Benutzer angelegt');
          } catch (err: any) {
            toast(err.message);
          }
        }}
      >
        <div className="field" style={{ margin: 0 }}>
          <label>Benutzername</label>
          <input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label>Passwort</label>
          <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40 }}>
          <input type="checkbox" checked={form.isAdmin} onChange={(e) => setForm({ ...form, isAdmin: e.target.checked })} /> Admin
        </label>
        <button className="pill primary" disabled={form.username.length < 2 || form.password.length < 8}>
          <Icon name="add" /> Anlegen
        </button>
      </form>
      <ArchiveAdmin />
      <h3 style={{ marginTop: 32 }}>VPN</h3>
      {!vpn.data?.enabled ? (
        <p className="muted">
          Nicht eingerichtet. Mit dem optionalen gluetun-Container läuft der YouTube-Verkehr über einen VPN-Anbieter, und Selftube wechselt bei Bot-Prüfungen
          automatisch den Server (siehe README).
        </p>
      ) : (
        <div className="card-box">
          <div style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 16px' }}>
            <span className="muted">Status</span>
            <span>{vpn.data.rotating || rotating ? 'Wechsle Server…' : vpn.data.status === 'running' ? '🟢 Verbunden' : (vpn.data.status ?? 'unbekannt')}</span>
            <span className="muted">Öffentliche IP</span>
            <span>
              {vpn.data.ip ?? '–'}
              {vpn.data.location && <span className="muted"> · {vpn.data.location}</span>}
            </span>
            <span className="muted">Automatischer Wechsel</span>
            <span>{vpn.data.autoRotate ? 'an – bei Bot-Prüfungen, neue Server werden vor der Nutzung getestet' : 'aus'}</span>
            <span className="muted">Letzte Prüfung</span>
            <span>{vpn.data.lastCanary ? new Date(vpn.data.lastCanary).toLocaleString('de-DE') : 'noch keine'}</span>
            <span className="muted">Wechsel bisher</span>
            <span>
              {vpn.data.rotations}
              {vpn.data.lastRotation && ` · zuletzt ${new Date(vpn.data.lastRotation).toLocaleString('de-DE')} (${vpn.data.lastReason})`}
            </span>
          </div>
          {vpn.data.lastError && <div className="error">{vpn.data.lastError}</div>}
          {vpn.data.history.length > 0 && (
            <>
              <div className="muted" style={{ marginTop: 14, marginBottom: 6 }}>
                Zuletzt genutzte Ausgangs-IPs (blockierte werden 6 Stunden lang übersprungen)
              </div>
              <table className="tbl">
                <tbody>
                  {vpn.data.history.map((h) => (
                    <tr key={h.ip}>
                      <td>{h.status === 'ok' ? '🟢' : h.status === 'blocked' ? '🔴' : '⚪'}</td>
                      <td style={{ fontFamily: 'monospace' }}>{h.ip}</td>
                      <td className="muted">{[h.city, h.country].filter(Boolean).join(', ') || '–'}</td>
                      <td className="muted">
                        {h.status === 'ok' ? 'funktioniert' : h.status === 'blocked' ? 'von YouTube blockiert' : h.ip !== vpn.data!.ip ? 'unbekannt – kein Testergebnis' : vpn.data!.testing ? 'wird getestet …' : 'unbekannt – Test folgt'}
                        {h.checkedAt && ` · ${new Date(h.checkedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <button
            className="pill"
            style={{ marginTop: 12 }}
            disabled={rotating || vpn.data.rotating}
            onClick={async () => {
              setRotating(true);
              try {
                const r = await api<{ ok: boolean }>('/api/admin/vpn/rotate', { method: 'POST' });
                toast(r.ok ? 'VPN-Server gewechselt' : 'Wechsel fehlgeschlagen');
              } catch (e: any) {
                toast(e.message);
              } finally {
                setRotating(false);
                void vpn.refetch();
                void health.refetch();
              }
            }}
          >
            <Icon name="replay" /> Server jetzt wechseln
          </button>
        </div>
      )}
      <h3 style={{ marginTop: 32 }}>Stream-Abruf</h3>
      <p className="muted">Reihenfolge der YouTube-Clients: {health.data?.clients.join(' → ')} → {health.data?.ytdlp ? 'yt-dlp' : '(yt-dlp deaktiviert)'}</p>
      <p className="muted">
        PO-Token-Provider:{' '}
        {!health.data?.pot?.enabled
          ? 'nicht eingerichtet (POT_PROVIDER_URL)'
          : health.data.pot.reachable
            ? `erreichbar (Version ${health.data.pot.version ?? '?'})${health.data.pot.lastOk ? `, letzter Token ${new Date(health.data.pot.lastOk).toLocaleString('de-DE')}` : ''}${health.data.pot.lastError ? ` – letzter Fehler: ${health.data.pot.lastError}` : ''}`
            : `nicht erreichbar${health.data.pot.lastError ? ` – ${health.data.pot.lastError}` : ''}`}
      </p>
      <table className="tbl">
        <thead>
          <tr>
            <th>Client</th>
            <th>Erfolge</th>
            <th>Fehler</th>
            <th>Letzter Fehler</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(health.data?.health ?? {}).map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td>{v.ok}</td>
              <td>{v.fails}</td>
              <td className="muted">{v.lastFail ? new Date(v.lastFail).toLocaleTimeString('de-DE') : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 style={{ marginTop: 32 }}>Langsame Ladevorgänge</h3>
      <p className="muted">Alles über 4 s seit dem letzten Serverstart, mit den einzelnen Schritten (ohne Video-IDs).</p>
      {health.data?.slow?.length ? (
        <table className="tbl">
          <thead>
            <tr>
              <th>Zeit</th>
              <th>Was</th>
              <th>Dauer</th>
              <th>Schritte</th>
            </tr>
          </thead>
          <tbody>
            {health.data.slow.map((l, i) => (
              <tr key={i}>
                <td>{new Date(l.at).toLocaleTimeString('de-DE')}</td>
                <td>{l.kind === 'streams' ? 'Stream' : 'Details'}</td>
                <td>{sec(l.ms)}</td>
                <td className="muted">
                  {l.steps.map((st, j) => (
                    <div key={j}>
                      {st.ok ? '✓' : '✗'} {st.step}: {sec(st.ms)}
                      {st.note ? ` – ${st.note}` : ''}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Keine.</p>
      )}
    </>
  );
}

const sec = (ms: number) => `${(ms / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`;

const SECTIONS: [string, string, IconName, () => ReactNode][] = [
  ['player', 'Wiedergabe', 'play', () => <PlayerSettings />],
  ['content', 'Inhalte & Darstellung', 'eye', () => <ContentSettings />],
  ['sponsorblock', 'SponsorBlock', 'skip', () => <SponsorSettings />],
  ['extras', 'Erweiterungen', 'tune', () => <ExtrasSettings />],
  ['import', 'Import & Export', 'upload', () => <ImportSettings />],
  ['account', 'Konto', 'person', () => <AccountSettings />],
];

export function Settings() {
  const { tab = 'player' } = useParams();
  const { user } = useAuth();
  useDocumentTitle('Einstellungen');
  const sections = user?.isAdmin ? [...SECTIONS, ['admin', 'Verwaltung', 'shield', () => <AdminSettings />] as (typeof SECTIONS)[number]] : SECTIONS;
  const cur = sections.find((s) => s[0] === tab) ?? sections[0];
  return (
    <div className="settings">
      <nav className="settings-nav">
        <h1 style={{ fontSize: 24, fontWeight: 400, margin: '0 12px 16px' }}>Einstellungen</h1>
        {sections.map(([k, label, icon]) => (
          <NavLink key={k} to={`/settings/${k}`} className={() => `side-item ${cur[0] === k ? 'active' : ''}`}>
            <Icon name={icon} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
      <div className="settings-body">{cur[3]()}</div>
    </div>
  );
}
