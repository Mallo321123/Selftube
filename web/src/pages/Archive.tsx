import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type ArchiveFile, type ArchiveUsage } from '../lib/api';
import { formatBytes, formatDuration, qualityLabel, thumb } from '../lib/format';
import { saveFile } from '../lib/downloads';
import { Icon } from '../components/Icon';
import { ErrorBox, Spinner, useDocumentTitle, useToast } from '../components/ui';

type Item = ArchiveFile & { addedAt: string };

const STATUS: Record<ArchiveFile['status'], string> = { queued: 'In der Warteschlange', downloading: 'Wird geladen', done: 'Archiviert', error: 'Fehlgeschlagen' };

export function Archive() {
  useDocumentTitle('Archiv');
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['archive'],
    queryFn: () => api<{ items: Item[]; usage: ArchiveUsage }>('/api/archive'),
    refetchInterval: (r) => (r.state.data?.items.some((i) => i.status === 'queued' || i.status === 'downloading') ? 2000 : false),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? 'Keine Daten'} retry={() => q.refetch()} />;
  const { items, usage } = q.data;
  const pct = usage.quota > 0 ? Math.min(100, (usage.used / usage.quota) * 100) : 100;

  const remove = async (i: Item) => {
    await api(`/api/archive/${i.id}`, { method: 'DELETE' });
    toast(`„${i.title ?? i.videoId}“ (${qualityLabel(i.quality)}) entfernt`);
    void qc.invalidateQueries({ queryKey: ['archive'] });
    void qc.invalidateQueries({ queryKey: ['archive-video', i.videoId] });
  };
  const retry = async (i: Item) => {
    try {
      await api('/api/archive', { method: 'POST', body: { videoId: i.videoId, quality: i.quality } });
      void qc.invalidateQueries({ queryKey: ['archive'] });
    } catch (e: any) {
      toast(e.message);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 1000, margin: '0 auto' }}>
      <h1 style={{ fontSize: 28, margin: '8px 0 4px' }}>Archiv</h1>
      <p className="muted" style={{ margin: '0 0 16px' }}>
        Archivierte Videos liegen auf deinem Server und werden von dort abgespielt – ohne Anfrage an YouTube und auch dann, wenn das Original gelöscht wird. Archivieren
        kannst du auf der Videoseite.
      </p>
      <div className="archive-usage">
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
          <span>
            {formatBytes(usage.used)} von {usage.quota > 0 ? formatBytes(usage.quota) : '0 MB'} belegt
          </span>
          <span className="muted">{usage.quota > usage.used ? `${formatBytes(usage.quota - usage.used)} frei` : 'Kontingent voll'}</span>
        </div>
        <div className="meter" style={{ marginTop: 6 }}>
          <div style={{ width: `${pct}%`, background: pct > 90 ? '#e5333f' : undefined }} />
        </div>
        {usage.quota === 0 && <p className="muted">Für dein Konto ist kein Archiv-Speicher freigegeben. Der Administrator kann ein Kontingent einstellen.</p>}
      </div>

      {items.length === 0 ? (
        <p className="muted" style={{ marginTop: 32 }}>
          Noch nichts archiviert.
        </p>
      ) : (
        <div className="archive-list">
          {items.map((i) => (
            <div key={i.id} className="archive-item">
              <Link to={`/watch?v=${i.videoId}`} className="thumb">
                <img src={thumb(i.videoId, 'mq')} alt="" loading="lazy" />
                {i.durationS ? <span className="duration">{formatDuration(i.durationS)}</span> : null}
              </Link>
              <div style={{ minWidth: 0, flex: 1 }}>
                <Link to={`/watch?v=${i.videoId}`} className="title">
                  {i.title ?? i.videoId}
                </Link>
                <div className="muted" style={{ fontSize: 13 }}>
                  {i.channelName && (
                    <>
                      {i.channelId ? (
                        <Link to={`/channel/${i.channelId}`} style={{ color: 'inherit' }}>
                          {i.channelName}
                        </Link>
                      ) : (
                        i.channelName
                      )}
                      {' · '}
                    </>
                  )}
                  {i.quality === 'audio' ? 'Nur Ton' : `${i.height ?? i.quality}p`}
                  {i.status === 'done' ? ` · ${formatBytes(i.sizeBytes)}` : i.sizeBytes ? ` · ca. ${formatBytes(i.sizeBytes)}` : ''}
                  {' · '}
                  <span className={`status-${i.status}`}>
                    {STATUS[i.status]}
                    {i.status === 'downloading' && ` ${Math.round(i.progress * 100)} %`}
                  </span>
                </div>
                {i.status === 'downloading' && (
                  <div className="meter" style={{ marginTop: 6 }}>
                    <div style={{ width: `${i.progress * 100}%` }} />
                  </div>
                )}
                {i.error && <div className={i.status === 'error' ? 'error' : 'muted'} style={{ marginTop: 6, fontSize: 13 }}>{i.error}</div>}
              </div>
              <div className="archive-actions">
                {i.status === 'error' && (
                  <button className="icon-btn" title="Erneut versuchen" aria-label="Erneut versuchen" onClick={() => retry(i)}>
                    <Icon name="replay" />
                  </button>
                )}
                {i.status === 'done' && (
                  <button className="icon-btn" title="Datei herunterladen" aria-label="Datei herunterladen" onClick={() => saveFile(i.id)}>
                    <Icon name="download" />
                  </button>
                )}
                <button className="icon-btn" title="Aus dem Archiv entfernen" aria-label="Aus dem Archiv entfernen" onClick={() => remove(i)}>
                  <Icon name="delete" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
