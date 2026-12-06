import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, videoMeta, type Playlist, type VideoItem } from '../lib/api';
import { Dialog, useToast } from './ui';
import { Icon } from './Icon';

/** "Save to playlist" dialog – toggles membership in the user's playlists. */
export function SaveDialog({ video, onClose }: { video: Pick<VideoItem, 'id' | 'title' | 'channelId' | 'channelName' | 'durationS' | 'kind'>; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const lists = useQuery({ queryKey: ['playlists'], queryFn: () => api<Playlist[]>('/api/playlists') });
  const member = useQuery({
    queryKey: ['membership', video.id],
    queryFn: async () => new Set(await api<string[]>(`/api/playlists/containing/${video.id}`)),
  });
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');

  const toggle = async (p: Playlist, on: boolean) => {
    if (on) await api(`/api/playlists/${p.id}/items`, { method: 'POST', body: { videoId: video.id, ...videoMeta(video) } });
    else await api(`/api/playlists/${p.id}/items/${video.id}`, { method: 'DELETE' });
    qc.setQueryData<Set<string>>(['membership', video.id], (s) => {
      const n = new Set(s);
      on ? n.add(p.id) : n.delete(p.id);
      return n;
    });
    qc.invalidateQueries({ queryKey: ['playlists'] });
    qc.invalidateQueries({ queryKey: ['playlist', p.id] });
    qc.invalidateQueries({ queryKey: ['video', video.id] });
    toast(on ? `In „${p.title}“ gespeichert` : `Aus „${p.title}“ entfernt`);
  };

  const create = async () => {
    if (!title.trim()) return;
    await api('/api/playlists', { method: 'POST', body: { title: title.trim(), videoId: video.id, video: videoMeta(video) } });
    qc.invalidateQueries({ queryKey: ['playlists'] });
    toast(`In „${title.trim()}“ gespeichert`);
    onClose();
  };

  return (
    <Dialog onClose={onClose}>
      <h3>Speichern unter…</h3>
      {lists.data?.filter((p) => p.role !== 'viewer').map((p) => (
        <label className="check-row" key={p.id}>
          <input type="checkbox" checked={member.data?.has(p.id) ?? false} onChange={(e) => toggle(p, e.target.checked)} disabled={!member.data} />
          <span style={{ flex: 1 }}>
            {p.title}
            {p.ownerName && <span className="muted"> · von {p.ownerName}</span>}
            {!p.ownerName && p.members > 0 && <span className="muted"> · geteilt</span>}
          </span>
        </label>
      ))}
      <div style={{ borderTop: '1px solid var(--divider)', marginTop: 8, padding: '12px 24px 0' }}>
        {creating ? (
          <>
            <input className="underline-input" autoFocus placeholder="Name eingeben…" value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
            <div className="dialog-actions" style={{ padding: '12px 0 0' }}>
              <button className="pill" onClick={create} disabled={!title.trim()}>
                Erstellen
              </button>
            </div>
          </>
        ) : (
          <button className="pill" onClick={() => setCreating(true)}>
            <Icon name="add" /> Neue Playlist erstellen
          </button>
        )}
      </div>
    </Dialog>
  );
}
