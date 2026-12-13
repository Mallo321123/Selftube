import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type GoogleStatus } from '../lib/api';
import { relativeTime, thumb } from '../lib/format';
import { CommentBox } from '../components/CommentBox';
import { Icon } from '../components/Icon';
import { RichText } from '../components/RichText';
import { Avatar, ErrorBox, Sentinel, Spinner, useDocumentTitle, useToast } from '../components/ui';
import { useAuth } from '../lib/auth';

interface Item { id: string; mine: boolean; unread: boolean; author?: string; authorId?: string; authorAvatar?: string; text: string; at: string }
interface Thread {
  id: string;
  videoId: string;
  videoTitle?: string;
  channelName?: string;
  gone: boolean;
  checked: boolean;
  parent?: { author: string; authorAvatar?: string; text: string; at?: string };
  items: Item[];
  hidden: number;
}

function Entry({ c, indent }: { c: Pick<Item, 'author' | 'authorId' | 'authorAvatar' | 'text'> & Partial<Item>; indent: boolean }) {
  const { user } = useAuth();
  const name = c.mine ? 'Du' : c.author;
  return (
    <div className={`comment ${indent ? 'reply' : ''} ${c.unread ? 'unread' : ''}`}>
      <Avatar src={c.authorAvatar} name={c.mine ? user?.username : c.author} size={indent ? 24 : 32} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div>
          {c.authorId ? <Link to={`/channel/${c.authorId}`} className="comment-author">{name}</Link> : <span className="comment-author">{name}</span>}{' '}
          <span className="muted" style={{ fontSize: 12 }} title={c.at && new Date(c.at).toLocaleString('de-DE')}>
            {relativeTime(c.at)}
          </span>
          {c.unread && <span className="new-chip">Neu</span>}
        </div>
        <div className="comment-text">
          <RichText text={c.text} />
        </div>
      </div>
    </div>
  );
}

function ThreadCard({ t, canReply, onReplied }: { t: Thread; canReply: boolean; onReplied: () => void }) {
  const [replying, setReplying] = useState(false);
  return (
    <article className="my-thread">
      <Link to={`/watch?v=${t.videoId}`} className="my-thread-video">
        <img src={thumb(t.videoId, 'mq')} alt="" loading="lazy" />
        <div style={{ minWidth: 0 }}>
          <div className="t">{t.videoTitle ?? 'Video'}</div>
          {t.channelName && <div className="muted">{t.channelName}</div>}
        </div>
      </Link>
      {t.parent && <Entry c={t.parent} indent={false} />}
      {t.hidden > 0 && <p className="muted">{t.hidden} ältere Antworten ausgeblendet</p>}
      {t.items.map((c) => (
        <Entry key={c.id} c={c} indent={c.id !== t.id} />
      ))}
      {t.gone && <p className="muted">Auf YouTube nicht mehr auffindbar: Kommentar oder Video wurde gelöscht oder ausgeblendet.</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        {canReply && !t.gone && !replying && (
          <button className="pill sm" onClick={() => setReplying(true)}>
            Antworten
          </button>
        )}
        <a className="pill sm" style={{ background: 'none' }} href={`https://www.youtube.com/watch?v=${t.videoId}&lc=${encodeURIComponent(t.id)}`} target="_blank" rel="noopener noreferrer">
          Auf YouTube öffnen
        </a>
      </div>
      {replying && (
        <CommentBox
          videoId={t.videoId}
          parentId={t.id}
          onDone={() => {
            setReplying(false);
            onReplied();
          }}
        />
      )}
    </article>
  );
}

export function MyComments() {
  useDocumentTitle('Meine Kommentare');
  const qc = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<'all' | 'answered'>('all');
  const [busy, setBusy] = useState(false);
  const google = useQuery({ queryKey: ['google'], queryFn: () => api<GoogleStatus>('/api/google/status'), staleTime: 10 * 60_000 });
  const q = useInfiniteQuery({
    queryKey: ['my-comments', filter],
    queryFn: ({ pageParam }) => api<{ items: Thread[]; next: number | null }>(`/api/my-comments?filter=${filter}&offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (l) => l.next,
    staleTime: Infinity, // keeps the "Neu" marks until the page is opened again
    gcTime: 0,
  });
  // what is shown counts as read; the marks stay visible until the next visit
  const seen = useRef(0);
  useEffect(() => {
    if (!q.isSuccess || seen.current === q.dataUpdatedAt) return;
    seen.current = q.dataUpdatedAt;
    void api('/api/my-comments/seen', { method: 'POST' })
      .then(() => qc.setQueryData(['comments-unread'], { unread: 0 }))
      .catch(() => {});
  }, [q.isSuccess, q.dataUpdatedAt, qc]);

  const connected = !!google.data?.connected;
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const check = async () => {
    setBusy(true);
    try {
      const { unread } = await api<{ unread: number }>('/api/my-comments/check', { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['my-comments'] });
      toast(unread ? `${unread} neue ${unread === 1 ? 'Antwort' : 'Antworten'}` : 'Keine neuen Antworten');
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-narrow my-comments">
      <h1 className="page-title">Meine Kommentare</h1>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <button className={`chip ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
          Alle
        </button>
        <button className={`chip ${filter === 'answered' ? 'active' : ''}`} onClick={() => setFilter('answered')}>
          Mit Antworten
        </button>
        {connected && (
          <button className="chip" style={{ marginLeft: 'auto' }} disabled={busy} onClick={check}>
            {busy ? 'Wird geprüft…' : 'Jetzt prüfen'}
          </button>
        )}
      </div>
      {google.data && !connected && (
        <p className="muted">
          Antworten kann Selftube nur mit verknüpftem Google-Konto abrufen. <Link to="/settings/account" style={{ textDecoration: 'underline' }}>Zu den Einstellungen</Link>
        </p>
      )}
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {items.map((t) => (
        <ThreadCard key={t.id} t={t} canReply={connected && google.data?.hasChannel !== false} onReplied={() => void qc.invalidateQueries({ queryKey: ['my-comments'] })} />
      ))}
      <Sentinel onVisible={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()} disabled={!q.hasNextPage} />
      {q.isFetching && <Spinner />}
      {q.isSuccess && !items.length && <p>{filter === 'answered' ? 'Noch keine Antworten.' : 'Noch keine Kommentare.'}</p>}
      <div className="card-box muted" style={{ marginTop: 24 }}>
        <Icon name="comment" size={20} style={{ verticalAlign: 'middle', marginRight: 8 }} />
        Hier stehen die Kommentare, die du über Selftube schreibst. YouTube bietet keine Abfrage für ältere oder woanders geschriebene. Die bekommst du über einen{' '}
        <Link to="/settings/import" style={{ textDecoration: 'underline' }}>Takeout-Import</Link> dazu, den du jederzeit wiederholen kannst.
      </div>
    </div>
  );
}
