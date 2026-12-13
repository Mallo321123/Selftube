import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type Subscription } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Icon, type IconName } from './Icon';
import { Avatar, Menu } from './ui';
import { dismiss, useDownloads } from '../lib/downloads';
import { qualityLabel } from '../lib/format';

export function Logo() {
  return (
    <Link to="/" className="logo" aria-label="Startseite">
      <svg viewBox="0 0 30 21">
        <rect width="30" height="21" rx="6" fill="#ff0033" />
        <path d="M12 6v9l8-4.5z" fill="#fff" />
      </svg>
      <span>Selftube</span>
    </Link>
  );
}

function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

function SearchBox() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const loc = useLocation();
  const [q, setQ] = useState(loc.pathname === '/search' ? params.get('q') ?? '' : '');
  const [focus, setFocus] = useState(false);
  const [active, setActive] = useState(-1);
  const [debounced, setDebounced] = useState(q);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loc.pathname === '/search') setQ(params.get('q') ?? '');
  }, [loc.pathname, params]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 150);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const sugg = useQuery({
    queryKey: ['suggest', debounced],
    queryFn: () => api<string[]>(`/api/search/suggestions?q=${encodeURIComponent(debounced)}`),
    enabled: focus && debounced.trim().length > 0,
    staleTime: 5 * 60_000,
  });
  const list = focus && q.trim() ? (sugg.data ?? []).slice(0, 10) : [];

  const go = (term: string) => {
    const t = term.trim();
    if (!t) return;
    // pasted YouTube links open directly
    const m = t.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/);
    inputRef.current?.blur();
    setFocus(false);
    if (m) nav(t.includes('/shorts/') ? `/shorts/${m[1]}` : `/watch?v=${m[1]}`);
    else nav(`/search?q=${encodeURIComponent(t)}`);
  };

  return (
    <form
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(active >= 0 && list[active] ? list[active] : q);
      }}
    >
      <input
        ref={inputRef}
        value={q}
        placeholder="Suchen"
        aria-label="Suchen"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(-1);
        }}
        onFocus={() => setFocus(true)}
        onBlur={() => setTimeout(() => setFocus(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(list.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(-1, a - 1));
          } else if (e.key === 'Escape') inputRef.current?.blur();
        }}
      />
      <button className="search-btn" aria-label="Suchen" type="submit">
        <Icon name="search" />
      </button>
      {list.length > 0 && (
        <div className="suggestions">
          {list.map((s, i) => (
            <button type="button" key={s} className={i === active ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => go(s)}>
              <Icon name="search" size={20} /> {s}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

type VpnSummary = { enabled: boolean; status: 'ok' | 'blocked' | 'unknown' | 'switching'; checkedAt?: string };
const VPN_LABEL: Record<VpnSummary['status'], string> = {
  ok: 'funktioniert',
  blocked: 'von YouTube blockiert',
  unknown: 'unbekannt (noch nicht getestet)',
  switching: 'wechselt den Server…',
};

/** Global VPN status of the current exit node, visible to every user. */
function VpnStatus() {
  const { user } = useAuth();
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ['vpn-summary'],
    queryFn: () => api<VpnSummary>('/api/vpn'),
    enabled: !!user,
    refetchInterval: (r) => (r.state.data?.status === 'switching' ? 3000 : 60_000),
  });
  const v = q.data;
  if (!v?.enabled) return null;
  const time = v.checkedAt ? ` · geprüft ${new Date(v.checkedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '';
  return (
    <button
      className={`vpn-status ${v.status}`}
      title={`VPN: ${VPN_LABEL[v.status]}${time}`}
      aria-label={`VPN-Status: ${VPN_LABEL[v.status]}`}
      onClick={() => user?.isAdmin && nav('/settings/admin')}
      style={{ cursor: user?.isAdmin ? 'pointer' : 'default' }}
    >
      <span className="dot" />
      VPN
    </button>
  );
}

/** Shows up only while there are unread answers to the user's comments. */
function CommentAnswers() {
  const q = useQuery({ queryKey: ['comments-unread'], queryFn: () => api<{ unread: number }>('/api/my-comments/unread'), refetchInterval: 5 * 60_000 });
  const n = q.data?.unread ?? 0;
  if (!n) return null;
  const label = `${n} neue ${n === 1 ? 'Antwort' : 'Antworten'} auf deine Kommentare`;
  return (
    <Link to="/feed/comments" className="icon-btn answers-btn" title={label} aria-label={label}>
      <Icon name="bell" />
      <span className="count">{n > 99 ? '99+' : n}</span>
    </Link>
  );
}

/** Downloads being prepared on the server (survives navigation). */
function DownloadTray() {
  const list = useDownloads();
  if (!list.length) return null;
  return (
    <div className="dl-tray" role="status">
      {list.map((d) => (
        <div key={d.id} className="dl-item">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="t">{d.title}</div>
            <div className="s">
              {qualityLabel(d.quality)} ·{' '}
              {d.status === 'error' ? `Fehler: ${d.error ?? 'unbekannt'}` : d.status === 'done' ? 'Fertig – Download startet' : d.status === 'queued' ? 'Wartet…' : `Wird vorbereitet ${Math.round(d.progress * 100)} %`}
            </div>
            {d.status !== 'error' && (
              <div className="meter">
                <div style={{ width: `${d.progress * 100}%` }} />
              </div>
            )}
          </div>
          <button className="icon-btn" aria-label="Ausblenden" onClick={() => dismiss(d.id)}>
            <Icon name="close" size={20} />
          </button>
        </div>
      ))}
    </div>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const nav = useNavigate();
  if (!user) return null;
  const close = () => setAnchor(null);
  return (
    <>
      <button className="avatar-btn" aria-label="Konto" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        {user.username.charAt(0).toUpperCase()}
      </button>
      {anchor && (
        <Menu anchor={anchor} onClose={close}>
          <div className="menu-header">
            <Avatar name={user.username} size={40} />
            <div>
              <div style={{ fontWeight: 500 }}>{user.username}</div>
              <div className="muted">{user.isAdmin ? 'Administrator' : 'Benutzer'}</div>
            </div>
          </div>
          <hr />
          <button onClick={() => (close(), nav('/settings'))}>
            <Icon name="settings" /> Einstellungen
          </button>
          <button onClick={() => (close(), nav('/settings/import'))}>
            <Icon name="upload" /> YouTube-Daten importieren
          </button>
          {user.isAdmin && (
            <button onClick={() => (close(), nav('/settings/admin'))}>
              <Icon name="shield" /> Verwaltung
            </button>
          )}
          <hr />
          <button onClick={() => (close(), void logout())}>
            <Icon name="logout" /> Abmelden
          </button>
        </Menu>
      )}
    </>
  );
}

function SideLink({ to, icon, activeIcon, label, end }: { to: string; icon: IconName; activeIcon?: IconName; label: string; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
      {({ isActive }) => (
        <>
          <Icon name={isActive && activeIcon ? activeIcon : icon} />
          <span>{label}</span>
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const subs = useQuery({ queryKey: ['subscriptions'], queryFn: () => api<Subscription[]>('/api/subscriptions'), staleTime: 5 * 60_000 });
  const [showAll, setShowAll] = useState(false);
  const sorted = [...(subs.data ?? [])].sort((a, b) => (b.latestAt ?? '').localeCompare(a.latestAt ?? ''));
  const shown = showAll ? sorted : sorted.slice(0, 7);
  return (
    <nav className="sidebar" onClick={(e) => (e.target as HTMLElement).closest('a') && onNavigate?.()}>
      <div className="side-section">
        <SideLink to="/" end icon="homeOutline" activeIcon="home" label="Startseite" />
        <SideLink to="/shorts" icon="shorts" label="Shorts" />
        <SideLink to="/feed/subscriptions" icon="subscriptions" label="Abos" />
      </div>
      <div className="side-section">
        <Link to="/feed/you" className="side-title">
          Du <Icon name="chevronRight" size={18} />
        </Link>
        <SideLink to="/feed/history" icon="history" label="Verlauf" />
        <SideLink to="/feed/playlists" icon="playlist" label="Playlists" />
        <SideLink to="/playlist?list=watch_later" icon="clock" label="Später ansehen" />
        <SideLink to="/playlist?list=liked" icon="like" label="Videos mit „Mag ich“" />
        <SideLink to="/feed/archive" icon="archive" label="Archiv" />
        <SideLink to="/feed/comments" icon="comment" label="Meine Kommentare" />
        <SideLink to="/feed/stats" icon="stats" label="Statistiken" />
      </div>
      <div className="side-section">
        <Link to="/feed/channels" className="side-title">
          Abos <Icon name="chevronRight" size={18} />
        </Link>
        {shown.map((s) => (
          <NavLink key={s.id} to={`/channel/${s.id}`} className={({ isActive }) => `side-item ${isActive ? 'active' : ''}`}>
            <Avatar src={s.avatar || undefined} name={s.name} channelId={s.id} size={24} />
            <span>{s.name}</span>
          </NavLink>
        ))}
        {sorted.length > 7 && (
          <button className="side-item" style={{ width: '100%' }} onClick={() => setShowAll(!showAll)}>
            <Icon name="expand" style={{ transform: showAll ? 'rotate(180deg)' : undefined }} />
            <span>{showAll ? 'Weniger anzeigen' : `${sorted.length - 7} weitere anzeigen`}</span>
          </button>
        )}
        {subs.data?.length === 0 && (
          <Link to="/settings/import" className="side-item muted">
            <Icon name="upload" />
            <span>Abos importieren</span>
          </Link>
        )}
      </div>
      <div className="side-section">
        <SideLink to="/settings" icon="settings" label="Einstellungen" />
      </div>
    </nav>
  );
}

function MiniSidebar() {
  const items: [string, IconName, string][] = [
    ['/', 'home', 'Start'],
    ['/shorts', 'shorts', 'Shorts'],
    ['/feed/subscriptions', 'subscriptions', 'Abos'],
    ['/feed/you', 'library', 'Du'],
  ];
  return (
    <nav className="mini-sidebar">
      {items.map(([to, icon, label]) => (
        <Link key={to} to={to} className="mini-item">
          <Icon name={icon} />
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function Layout() {
  const loc = useLocation();
  const wide = useMedia('(min-width: 1312px)');
  const medium = useMedia('(min-width: 792px)');
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('st-sidebar') === 'mini');
  const [drawer, setDrawer] = useState(false);
  const isWatch = loc.pathname === '/watch';
  const isShorts = loc.pathname.startsWith('/shorts');

  useEffect(() => setDrawer(false), [loc.pathname, loc.search]);

  const mode: 'full' | 'mini' | 'none' = isWatch ? 'none' : wide && !collapsed && !isShorts ? 'full' : medium ? 'mini' : 'none';

  const toggle = () => {
    if (mode === 'full' || (mode === 'mini' && wide && !isShorts)) {
      const next = !collapsed;
      setCollapsed(next);
      localStorage.setItem('st-sidebar', next ? 'mini' : 'full');
    } else setDrawer(true);
  };

  return (
    <>
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-btn" aria-label="Menü" onClick={toggle}>
            <Icon name="menu" />
          </button>
          <Logo />
        </div>
        <div className="topbar-center">
          <SearchBox />
        </div>
        <div className="topbar-right">
          <CommentAnswers />
          <VpnStatus />
          <UserMenu />
        </div>
      </header>
      <div className="app-body">
        {mode === 'full' && <Sidebar />}
        {mode === 'mini' && <MiniSidebar />}
        <main className={`main ${mode === 'full' ? 'with-sidebar' : mode === 'mini' ? 'with-mini' : ''}`}>
          <Outlet />
        </main>
        <DownloadTray />
      </div>
      {drawer && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawer(false)} />
          <div className="drawer">
            <div className="topbar-left">
              <button className="icon-btn" aria-label="Menü schließen" onClick={() => setDrawer(false)}>
                <Icon name="menu" />
              </button>
              <Logo />
            </div>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </div>
        </>
      )}
    </>
  );
}
