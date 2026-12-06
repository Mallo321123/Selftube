import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ArchiveFile, type ArchiveQuality, type ArchiveUsage, type Streams } from '../lib/api';
import { formatBytes, qualityLabel } from '../lib/format';
import { dismiss, startDownload, useDownloads } from '../lib/downloads';
import { Icon } from './Icon';
import { Menu, useToast } from './ui';

interface Video {
  id: string;
  title: string;
  channelId?: string;
  channelName?: string;
  durationS?: number;
  isLive?: boolean;
}

const DEFAULT_HEIGHTS = [1080, 720, 480, 360];

/** Heights the video really has (from the already resolved streams), else a sensible default list. */
function useHeights(id: string, enabled: boolean): number[] {
  const q = useQuery({
    queryKey: ['stream-heights', id],
    queryFn: async () => {
      const s = await api<Streams>(`/api/videos/${id}/streams?live=1`);
      const hs = s.heights.length ? s.heights : s.progressive.map((p) => p.height ?? 0);
      return [...new Set(hs.filter((h) => h >= 144 && h <= 2160))].sort((a, b) => b - a);
    },
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
  });
  // a single height usually means a fallback source (e.g. MWEB 360p) – yt-dlp
  // will still find every quality, so offer the usual steps then
  return q.data && q.data.length > 1 ? q.data : DEFAULT_HEIGHTS;
}

/** Maps a real height (e.g. 1920x1080 → 1080, 2160 …) onto our quality steps. */
const toQuality = (h: number): ArchiveQuality => (['2160', '1440', '1080', '720', '480', '360', '240', '144'].find((q) => h >= Number(q)) ?? '144') as ArchiveQuality;

export function ArchiveActions({ video }: { video: Video }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [dlAnchor, setDlAnchor] = useState<HTMLElement | null>(null);
  const [arAnchor, setArAnchor] = useState<HTMLElement | null>(null);
  const heights = useHeights(video.id, !!dlAnchor || !!arAnchor);
  const pending = useDownloads().filter((d) => d.videoId === video.id);

  const files = useQuery({
    queryKey: ['archive-video', video.id],
    queryFn: () => api<{ files: (ArchiveFile & { archived: boolean })[]; usage: ArchiveUsage }>(`/api/archive/video/${video.id}`),
    refetchInterval: (q) => (q.state.data?.files.some((f) => f.archived && (f.status === 'queued' || f.status === 'downloading')) ? 2000 : false),
  });
  const archived = (files.data?.files ?? []).filter((f) => f.archived);
  const busy = archived.find((f) => f.status === 'queued' || f.status === 'downloading');
  const done = archived.filter((f) => f.status === 'done');
  const usage = files.data?.usage;

  if (video.isLive) return null;

  const download = async (q: ArchiveQuality) => {
    setDlAnchor(null);
    try {
      await startDownload(video, q);
      toast(`Download wird vorbereitet (${qualityLabel(q)})`);
    } catch (e: any) {
      toast(e.message);
    }
  };

  const archive = async (q: ArchiveQuality) => {
    setArAnchor(null);
    try {
      await api('/api/archive', { method: 'POST', body: { videoId: video.id, quality: q, title: video.title, channelId: video.channelId, channelName: video.channelName, durationS: video.durationS || undefined } });
      toast(`Wird archiviert (${qualityLabel(q)})`, { label: 'Zum Archiv', onClick: () => (location.href = '/feed/archive') });
      void qc.invalidateQueries({ queryKey: ['archive-video', video.id] });
      void qc.invalidateQueries({ queryKey: ['archive'] });
    } catch (e: any) {
      toast(e.message);
    }
  };

  const remove = async (f: ArchiveFile) => {
    setArAnchor(null);
    await api(`/api/archive/${f.id}`, { method: 'DELETE' });
    toast(`${qualityLabel(f.quality)} aus dem Archiv entfernt`);
    void qc.invalidateQueries({ queryKey: ['archive-video', video.id] });
    void qc.invalidateQueries({ queryKey: ['archive'] });
  };

  const archiveLabel = busy
    ? `Archiviere … ${Math.round(busy.progress * 100)} %`
    : done.length
      ? `Archiviert (${done.map((f) => (f.quality === 'audio' ? 'Ton' : `${f.height ?? f.quality}p`)).join(', ')})`
      : 'Archivieren';

  return (
    <>
      <button className="pill" onClick={(e) => setDlAnchor(e.currentTarget)}>
        <Icon name="download" /> {pending[0] && pending[0].status !== 'error' ? `${Math.round(pending[0].progress * 100)} %` : 'Herunterladen'}
      </button>
      <button className={`pill ${done.length ? 'on' : ''}`} onClick={(e) => setArAnchor(e.currentTarget)}>
        <Icon name="archive" /> {archiveLabel}
      </button>

      {dlAnchor && (
        <Menu anchor={dlAnchor} onClose={() => setDlAnchor(null)}>
          <div className="menu-note">Der Server lädt das Video mit yt-dlp und gibt es dann an deinen Browser weiter.</div>
          {heights.map((h) => (
            <button key={h} onClick={() => download(toQuality(h))}>
              <Icon name="download" /> Video {h}p{h >= 2160 ? ' (4K)' : h >= 720 ? ' (HD)' : ''}
            </button>
          ))}
          <button onClick={() => download('audio')}>
            <Icon name="headphones" /> Nur Tonspur (M4A)
          </button>
          {pending.map((d) => (
            <div key={d.id} className="menu-note">
              {qualityLabel(d.quality)}: {d.status === 'error' ? `Fehler – ${d.error ?? 'unbekannt'}` : d.status === 'done' ? 'fertig' : `${Math.round(d.progress * 100)} %`}
              {d.status === 'error' && (
                <button className="link" onClick={() => dismiss(d.id)}>
                  ausblenden
                </button>
              )}
            </div>
          ))}
        </Menu>
      )}

      {arAnchor && (
        <Menu anchor={arAnchor} onClose={() => setArAnchor(null)}>
          <div className="menu-note">
            Archivierte Videos liegen auf dem Server und werden von dort abgespielt – auch wenn YouTube sie löscht.
            {usage && (
              <>
                {' '}
                Belegt: {formatBytes(usage.used)} von {formatBytes(usage.quota)}.
              </>
            )}
          </div>
          {heights.map((h) => {
            const q = toQuality(h);
            const have = archived.find((f) => f.quality === q);
            return (
              <button key={h} disabled={!!have && have.status !== 'error'} onClick={() => archive(q)}>
                <Icon name="archive" /> {h}p archivieren{have && have.status !== 'error' ? ' ✓' : ''}
              </button>
            );
          })}
          <button disabled={archived.some((f) => f.quality === 'audio' && f.status !== 'error')} onClick={() => archive('audio')}>
            <Icon name="headphones" /> Nur Tonspur archivieren
          </button>
          {archived.map((f) => (
            <button key={f.id} onClick={() => remove(f)}>
              <Icon name="delete" /> {qualityLabel(f.quality)} entfernen
              {f.status === 'done' ? ` (${formatBytes(f.sizeBytes)})` : f.status === 'error' ? ' (fehlgeschlagen)' : ''}
            </button>
          ))}
          <Link to="/feed/archive" className="menu-link" onClick={() => setArAnchor(null)}>
            Zum Archiv ›
          </Link>
        </Menu>
      )}
    </>
  );
}
