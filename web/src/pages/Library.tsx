import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Playlist, type PlaylistMember, type PlaylistRole, type VideoItem } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dayLabel, thumb } from '../lib/format';
import { VideoCard, VideoRow, videoHref } from '../components/VideoCard';
import { Icon } from '../components/Icon';
import { Dialog, ErrorBox, Sentinel, Spinner, Switch, useDocumentTitle, useToast } from '../components/ui';

// ---------- history ----------
export function History() {
  useDocumentTitle('Verlauf');
  const qc = useQueryClient();
  const toast = useToast();
  const { settings, updateSettings } = useAuth();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [confirm, setConfirm] = useState(false);
  const h = useInfiniteQuery({
    queryKey: ['history', search],
    queryFn: ({ pageParam }) => api<{ items: VideoItem[]; next: string | null }>(`/api/history?limit=60${search ? `&q=${encodeURIComponent(search)}` : ''}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (l) => l.next ?? undefined,
  });
  const items = h.data?.pages.flatMap((p) => p.items) ?? [];
  const groups: [string, VideoItem[]][] = [];
  for (const v of items) {
    const label = dayLabel(v.watchedAt!);
    const last = groups[groups.length - 1];
    if (last && last[0] === label) last[1].push(v);
    else groups.push([label, [v]]);
  }
  const remove = async (id: string) => {
    await api(`/api/history/${id}`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['history'] });
    toast('Aus dem Verlauf entfernt');
  };

  return (
    <div className="page-narrow" style={{ display: 'flex', gap: 48, maxWidth: 1280 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <h1 className="page-title">Verlauf</h1>
        {h.isLoading && <Spinner />}
        {h.error && <ErrorBox error={h.error} />}
        {!h.isLoading && items.length === 0 && <div className="empty">{search ? 'Keine Treffer' : 'Dein Verlauf ist leer.'}</div>}
        {groups.map(([label, vs]) => (
          <section key={label + vs[0].id}>
            <h2 style={{ fontSize: 20, margin: '24px 0 16px' }}>{label}</h2>
            <div className="list">
              {vs.map((v) => (
                <div key={v.id} style={{ display: 'flex', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <VideoRow
                      v={v}
                      menuExtra={(close) => (
                        <button onClick={() => (close(), void remove(v.id))}>
                          <Icon name="delete" /> Aus dem Verlauf entfernen
                        </button>
                      )}
                    />
                  </div>
                  <button className="icon-btn" aria-label="Aus dem Verlauf entfernen" onClick={() => remove(v.id)}>
                    <Icon name="close" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        ))}
        <Sentinel onVisible={() => h.hasNextPage && !h.isFetchingNextPage && h.fetchNextPage()} disabled={!h.hasNextPage} />
        {h.isFetchingNextPage && <Spinner />}
      </div>
      <aside style={{ width: 300, flexShrink: 0, paddingTop: 88 }} className="history-aside">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
          style={{ display: 'flex', alignItems: 'center', gap: 8, borderBottom: '1px solid var(--border)', paddingBottom: 4 }}
        >
          <Icon name="search" />
          <input className="underline-input" style={{ border: 'none' }} placeholder="Verlauf durchsuchen" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <div style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
          <button className="pill" style={{ background: 'none' }} onClick={() => setConfirm(true)}>
            <Icon name="delete" /> Gesamten Wiedergabeverlauf löschen
          </button>
          <div className="pill" style={{ background: 'none', cursor: 'default' }}>
            <Icon name={settings?.ui.history ? 'pause' : 'play'} /> Verlauf speichern
            <Switch on={!!settings?.ui.history} onChange={(on) => void updateSettings((s) => ({ ...s, ui: { ...s.ui, history: on } }))} />
          </div>
        </div>
      </aside>
      {confirm && (
        <Dialog onClose={() => setConfirm(false)}>
          <h3 style={{ fontSize: 20 }}>Wiedergabeverlauf löschen?</h3>
          <p style={{ margin: '0 24px', maxWidth: 420 }} className="muted">
            Dein gesamter Verlauf inklusive aller Wiedergabepositionen wird auf allen Geräten gelöscht. Das kann nicht rückgängig gemacht werden.
          </p>
          <div className="dialog-actions">
            <button className="pill" style={{ background: 'none' }} onClick={() => setConfirm(false)}>
              Abbrechen
            </button>
            <button
              className="pill danger"
              onClick={async () => {
                await api('/api/history', { method: 'DELETE' });
                setConfirm(false);
                qc.invalidateQueries({ queryKey: ['history'] });
                toast('Verlauf gelöscht');
              }}
            >
              Verlauf löschen
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// ---------- "Du" overview ----------
export function You() {
  useDocumentTitle('Du');
  const { user } = useAuth();
  const h = useQuery({ queryKey: ['history', 'preview'], queryFn: () => api<{ items: VideoItem[] }>('/api/history?limit=12') });
  const pls = useQuery({ queryKey: ['playlists'], queryFn: () => api<Playlist[]>('/api/playlists') });
  return (
    <div className="page">
      <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <span className="avatar-btn" style={{ width: 72, height: 72, fontSize: 32, margin: 0 }}>
          {user?.username.charAt(0).toUpperCase()}
        </span>
        {user?.username}
      </h1>
      <SectionHead title="Verlauf" to="/feed/history" />
      <div className="grid" style={{ ['--cols' as any]: 6 }}>
        {h.data?.items.slice(0, 6).map((v) => (
          <VideoCard key={v.id} v={v} />
        ))}
      </div>
      <SectionHead title="Playlists" to="/feed/playlists" />
      <PlaylistGrid playlists={pls.data ?? []} />
    </div>
  );
}

function SectionHead({ title, to }: { title: string; to: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '32px 0 8px' }}>
      <h2 style={{ fontSize: 20, margin: 0 }}>{title}</h2>
      <Link to={to} className="pill sm" style={{ background: 'none', border: '1px solid var(--border)' }}>
        Alle ansehen
      </Link>
    </div>
  );
}

function playlistSub(p: Playlist): string {
  if (p.special) return 'Privat · Automatisch';
  if (p.ownerName) return `Von ${p.ownerName} · ${p.role === 'editor' ? 'du kannst bearbeiten' : 'nur ansehen'}`;
  if (p.members > 0) return `Geteilt mit ${p.members} ${p.members === 1 ? 'Person' : 'Personen'}`;
  return 'Privat · Playlist';
}

function PlaylistGrid({ playlists }: { playlists: Playlist[] }) {
  return (
    <div className="grid">
      {playlists.map((p) => (
        <Link key={p.id} to={`/playlist?list=${p.special ?? p.id}`} className="card">
          <div className="thumb">
            {p.firstVideoId ? <img src={thumb(p.firstVideoId)} alt="" loading="lazy" /> : <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name={p.special === 'liked' ? 'like' : p.special === 'watch_later' ? 'clock' : 'playlist'} size={48} /></div>}
            <span className="badge">
              <Icon name="playlist" size={14} style={{ verticalAlign: 'middle' }} /> {p.count} Videos
            </span>
          </div>
          <div className="card-text">
            <h3 className="card-title">{p.title}</h3>
            <div className="card-sub">{playlistSub(p)}</div>
          </div>
        </Link>
      ))}
    </div>
  );
}

export function Playlists() {
  useDocumentTitle('Playlists');
  const pls = useQuery({ queryKey: ['playlists'], queryFn: () => api<Playlist[]>('/api/playlists') });
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const qc = useQueryClient();
  return (
    <div className="page">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h1 className="page-title">Playlists</h1>
        <button className="pill" onClick={() => setCreating(true)}>
          <Icon name="add" /> Neue Playlist
        </button>
      </div>
      {pls.isLoading && <Spinner />}
      <PlaylistGrid playlists={(pls.data ?? []).filter((p) => !p.ownerName)} />
      {(pls.data ?? []).some((p) => p.ownerName) && (
        <>
          <h2 style={{ fontSize: 20, margin: '32px 0 12px' }}>Mit mir geteilt</h2>
          <PlaylistGrid playlists={(pls.data ?? []).filter((p) => p.ownerName)} />
        </>
      )}
      {creating && (
        <Dialog onClose={() => setCreating(false)}>
          <h3>Neue Playlist</h3>
          <div style={{ padding: '0 24px', minWidth: 360 }}>
            <input className="underline-input" autoFocus placeholder="Titel" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="dialog-actions">
            <button className="pill" style={{ background: 'none' }} onClick={() => setCreating(false)}>
              Abbrechen
            </button>
            <button
              className="pill blue"
              disabled={!title.trim()}
              onClick={async () => {
                await api('/api/playlists', { method: 'POST', body: { title: title.trim() } });
                qc.invalidateQueries({ queryKey: ['playlists'] });
                setCreating(false);
                setTitle('');
              }}
            >
              Erstellen
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// ---------- single playlist (local or YouTube) ----------
export function PlaylistPage() {
  const [params] = useSearchParams();
  const list = params.get('list') ?? '';
  const local = /^\d+$/.test(list) || list === 'watch_later' || list === 'liked';
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const p = useQuery({
    queryKey: ['playlist', list],
    queryFn: async () => {
      if (local)
        return api<{ id: string; title: string; description: string; special: string | null; items: (VideoItem & { addedBy?: string })[]; role: PlaylistRole; ownerName: string; members: PlaylistMember[] }>(`/api/playlists/${list}`);
      const y = await api<{ title: string; author?: string; description: string; items: VideoItem[]; totalText?: string }>(`/api/yt-playlists/${list}`);
      return { id: list, title: y.title, description: y.description, special: null, author: y.author, items: y.items.filter((i) => i.type === 'video') as (VideoItem & { addedBy?: string })[], role: undefined, ownerName: undefined, members: [] as PlaylistMember[] };
    },
  });
  useDocumentTitle(p.data?.title);
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [title, setTitle] = useState('');
  const { user } = useAuth();
  if (p.error) return <ErrorBox error={p.error} retry={() => p.refetch()} />;
  if (!p.data) return <Spinner />;
  const items = p.data.items;
  const first = items[0];
  const role = p.data.role;
  const isOwner = local && role === 'owner';
  const canEdit = local && (role === 'owner' || role === 'editor');
  const shared = local && p.data.members.length > 0;
  const remove = async (id: string) => {
    await api(`/api/playlists/${list}/items/${id}`, { method: 'DELETE' });
    qc.invalidateQueries({ queryKey: ['playlist', list] });
    qc.invalidateQueries({ queryKey: ['playlists'] });
    toast('Entfernt');
  };
  const move = async (id: string, before?: string) => {
    await api(`/api/playlists/${list}/move`, { method: 'POST', body: { videoId: id, before } });
    qc.invalidateQueries({ queryKey: ['playlist', list] });
  };
  return (
    <div className="pl-page">
      <div className="pl-hero">
        {first && (
          <div className="thumb">
            <img src={thumb(first.id)} alt="" />
          </div>
        )}
        {editing ? (
          <input className="underline-input" style={{ color: '#fff', fontSize: 24 }} value={title} autoFocus onChange={(e) => setTitle(e.target.value)} onKeyDown={async (e) => {
            if (e.key === 'Enter') {
              await api(`/api/playlists/${list}`, { method: 'PATCH', body: { title } });
              setEditing(false);
              qc.invalidateQueries({ queryKey: ['playlist', list] });
              qc.invalidateQueries({ queryKey: ['playlists'] });
            }
          }} />
        ) : (
          <h1>{p.data.title}</h1>
        )}
        <div style={{ opacity: 0.8, marginBottom: 16 }}>
          {(p.data as any).author ? `${(p.data as any).author} · ` : ''}
          {local && role !== 'owner' && `Von ${p.data.ownerName} · `}
          {items.length} Videos
          {shared && ` · geteilt mit ${p.data.members.length} ${p.data.members.length === 1 ? 'Person' : 'Personen'}`}
          {local && role === 'viewer' && ' · nur ansehen'}
        </div>
        {p.data.description && <p style={{ opacity: 0.8 }}>{p.data.description}</p>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {first && (
            <button className="pill" style={{ background: '#fff', color: '#000' }} onClick={() => nav(videoHref(first, list))}>
              <Icon name="play" /> Alle abspielen
            </button>
          )}
          {items.length > 1 && (
            <button
              className="pill"
              style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }}
              onClick={() => {
                const r = items[Math.floor(Math.random() * items.length)];
                nav(videoHref(r, list));
              }}
            >
              <Icon name="shuffle" /> Zufällig
            </button>
          )}
          {isOwner && !p.data.special && (
            <button className="pill" style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={() => setSharing(true)}>
              <Icon name="group" /> Teilen
            </button>
          )}
          {local && !isOwner && user && (
            <button
              className="pill"
              style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }}
              onClick={async () => {
                if (!confirm(`„${p.data!.title}“ verlassen? Die Playlist bleibt bei ${p.data!.ownerName}.`)) return;
                await api(`/api/playlists/${list}/members/${user.id}`, { method: 'DELETE' });
                qc.invalidateQueries({ queryKey: ['playlists'] });
                nav('/feed/playlists');
              }}
            >
              Verlassen
            </button>
          )}
          {isOwner && !p.data.special && (
            <>
              <button className="pill" style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={() => (setTitle(p.data!.title), setEditing(true))}>
                Umbenennen
              </button>
              <button
                className="pill"
                style={{ background: 'rgba(255,255,255,.2)', color: '#fff' }}
                onClick={async () => {
                  if (!confirm('Playlist wirklich löschen?')) return;
                  await api(`/api/playlists/${list}`, { method: 'DELETE' });
                  qc.invalidateQueries({ queryKey: ['playlists'] });
                  nav('/feed/playlists');
                }}
              >
                <Icon name="delete" />
              </button>
            </>
          )}
        </div>
      </div>
      <div className="pl-items">
        {items.length === 0 && <div className="empty">Diese Playlist ist leer.</div>}
        {items.map((v, i) => (
          <div key={v.id} className="pl-item">
            <span className="idx">{i + 1}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <VideoRow
                v={v}
                list={list}
                menuExtra={
                  canEdit
                    ? (close) => (
                        <>
                          {i > 0 && (
                            <button onClick={() => (close(), void move(v.id, items[0].id))}>
                              <Icon name="expand" style={{ transform: 'rotate(180deg)' }} /> Nach oben verschieben
                            </button>
                          )}
                          {i < items.length - 1 && (
                            <button onClick={() => (close(), void move(v.id))}>
                              <Icon name="expand" /> Nach unten verschieben
                            </button>
                          )}
                          <button onClick={() => (close(), void remove(v.id))}>
                            <Icon name="delete" /> Aus „{p.data!.title}“ entfernen
                          </button>
                        </>
                      )
                    : undefined
                }
              />
              {shared && v.addedBy && <div className="muted pl-added">hinzugefügt von {v.addedBy}</div>}
            </div>
          </div>
        ))}
      </div>
      {sharing && <ShareDialog list={list} members={p.data.members} onClose={() => setSharing(false)} onChange={() => qc.invalidateQueries({ queryKey: ['playlist', list] })} />}
    </div>
  );
}

/** Owner: share a playlist with other users of this instance. */
function ShareDialog({ list, members, onClose, onChange }: { list: string; members: PlaylistMember[]; onClose: () => void; onChange: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['user-names'], queryFn: () => api<{ id: number; username: string }[]>('/api/users/names') });
  const [name, setName] = useState('');
  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await fn();
      onChange();
      void qc.invalidateQueries({ queryKey: ['playlists'] });
      if (msg) toast(msg);
    } catch (e: any) {
      toast(e.message);
    }
  };
  const candidates = (users.data ?? []).filter((u) => !members.some((m) => m.userId === u.id));
  return (
    <Dialog onClose={onClose}>
      <h3>Playlist teilen</h3>
      <div style={{ padding: '0 24px', minWidth: 380, maxWidth: 480 }}>
        <p className="muted" style={{ marginTop: 0, fontSize: 14 }}>
          Mit anderen Benutzern dieser Selftube-Instanz. „Bearbeiten“ heißt: Videos hinzufügen, entfernen und verschieben. Umbenennen, Teilen und Löschen kannst nur du.
        </p>
        {members.length === 0 && <p className="muted">Noch mit niemandem geteilt.</p>}
        {members.map((m) => (
          <div key={m.userId} className="share-row">
            <span style={{ flex: 1 }}>{m.username}</span>
            <select className="input" value={m.role} onChange={(e) => run(() => api(`/api/playlists/${list}/members/${m.userId}`, { method: 'PATCH', body: { role: e.target.value } }))}>
              <option value="editor">Bearbeiten</option>
              <option value="viewer">Ansehen</option>
            </select>
            <button className="icon-btn" aria-label={`${m.username} entfernen`} onClick={() => run(() => api(`/api/playlists/${list}/members/${m.userId}`, { method: 'DELETE' }), `${m.username} entfernt`)}>
              <Icon name="close" size={20} />
            </button>
          </div>
        ))}
        <form
          className="share-row"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void run(() => api(`/api/playlists/${list}/members`, { method: 'POST', body: { username: name.trim(), role } }), `Mit ${name.trim()} geteilt`).then(() => setName(''));
          }}
        >
          <input className="input" style={{ flex: 1 }} list="share-users" placeholder="Benutzername" value={name} onChange={(e) => setName(e.target.value)} />
          <datalist id="share-users">
            {candidates.map((u) => (
              <option key={u.id} value={u.username} />
            ))}
          </datalist>
          <select className="input" value={role} onChange={(e) => setRole(e.target.value as 'editor' | 'viewer')}>
            <option value="editor">Bearbeiten</option>
            <option value="viewer">Ansehen</option>
          </select>
          <button className="pill primary" disabled={!name.trim()}>
            Hinzufügen
          </button>
        </form>
      </div>
      <div className="dialog-actions">
        <button className="pill" onClick={onClose}>
          Fertig
        </button>
      </div>
    </Dialog>
  );
}
