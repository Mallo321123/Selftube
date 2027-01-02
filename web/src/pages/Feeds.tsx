import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, type Subscription, type VideoItem } from '../lib/api';
import { useSettings } from '../lib/auth';
import { GridSkeleton, ShortCard, VideoCard } from '../components/VideoCard';
import { Icon } from '../components/Icon';
import { Avatar, ErrorBox, Sentinel, Spinner, useDocumentTitle } from '../components/ui';
import { relativeTime } from '../lib/format';

function ShortsShelf({ items }: { items: VideoItem[] }) {
  if (!items.length) return null;
  return (
    <section className="shelf">
      <h2 className="shelf-title">
        <Icon name="shorts" style={{ color: 'var(--accent)' }} /> Shorts
      </h2>
      <div className="shelf-row">
        {items.slice(0, 12).map((v) => (
          <ShortCard key={v.id} v={v} />
        ))}
      </div>
    </section>
  );
}

function EmptyFeed() {
  return (
    <div className="empty">
      <Icon name="subscriptions" size={96} />
      <h2>Noch keine Abos</h2>
      <p>Importiere deine Abos aus Google Takeout oder abonniere Kanäle über die Suche.</p>
      <Link to="/settings/import" className="pill primary">
        YouTube-Daten importieren
      </Link>
    </div>
  );
}

function useFeed(kind: string) {
  return useInfiniteQuery({
    queryKey: ['feed', kind],
    queryFn: ({ pageParam }) => api<{ items: VideoItem[]; next: string | null }>(`/api/feed?kind=${kind}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

export function Home() {
  useDocumentTitle(undefined);
  const settings = useSettings();
  const [chip, setChip] = useState<'all' | 'video' | 'live'>('all');
  const home = useQuery({ queryKey: ['home'], queryFn: () => api<{ items: VideoItem[]; shorts: VideoItem[] }>('/api/home'), staleTime: 2 * 60_000 });
  const more = useFeed(chip === 'all' ? 'video' : chip);
  // Every page looks further away from the history. Never refetched: that would load all pages again.
  const explore = useInfiniteQuery({
    queryKey: ['home-more'],
    queryFn: ({ pageParam: p }) => api<{ items: VideoItem[]; next: string | null }>(`/api/home/more?page=${p.page}${p.token ? `&token=${p.token}` : ''}`),
    initialPageParam: { page: 1, token: '' },
    getNextPageParam: (last, pages) => (last.next ? { page: pages.length + 1, token: last.next } : undefined),
    enabled: false, // starts when the end of the page comes near
    staleTime: Infinity,
  });
  const explored = explore.data?.pages.length ?? 0;
  const exploreEnd = !settings.content.relatedFromHistory || (explored > 0 && !explore.hasNextPage);
  const chips: [typeof chip, string][] = [['all', 'Alle'], ...(settings.content.showVideos ? [['video', 'Neue Videos'] as [typeof chip, string]] : []), ...(settings.content.showLive || settings.content.showPremieres ? [['live', 'Live'] as [typeof chip, string]] : [])];

  const seen = new Set<string>();
  let items: VideoItem[] = [];
  if (chip === 'all') {
    for (const v of [...(home.data?.items ?? []), ...(explore.data?.pages.flatMap((p) => p.items) ?? [])]) if (!seen.has(v.id)) (seen.add(v.id), items.push(v));
  } else {
    items = more.data?.pages.flatMap((p) => p.items) ?? [];
  }

  return (
    <div className="page">
      <div className="chips sticky-chips">
        {chips.map(([k, label]) => (
          <button key={k} className={`chip ${chip === k ? 'active' : ''}`} onClick={() => setChip(k)}>
            {label}
          </button>
        ))}
      </div>
      {home.isLoading ? (
        <GridSkeleton />
      ) : home.error ? (
        <ErrorBox error={home.error} retry={() => home.refetch()} />
      ) : items.length === 0 && chip === 'all' && !home.data?.shorts.length ? (
        <EmptyFeed />
      ) : (
        <>
          <div className="grid">
            {items.slice(0, 8).map((v) => (
              <VideoCard key={v.id} v={v} />
            ))}
          </div>
          {chip === 'all' && <ShortsShelf items={home.data?.shorts ?? []} />}
          <div className="grid">
            {items.slice(8).map((v) => (
              <VideoCard key={v.id} v={v} />
            ))}
          </div>
          {chip !== 'all' && (
            <>
              <Sentinel onVisible={() => more.hasNextPage && !more.isFetchingNextPage && more.fetchNextPage()} disabled={!more.hasNextPage} />
              {more.isFetching && <Spinner />}
            </>
          )}
          {chip === 'all' && !exploreEnd && !explore.error && (
            <>
              {/* the key looks again after each page, in case it didn't fill the screen */}
              <Sentinel key={explored} onVisible={() => !explore.isFetching && void explore.fetchNextPage()} />
              {explore.isFetching && <Spinner />}
            </>
          )}
          {chip === 'all' && explore.error && !explore.isFetching && <ErrorBox error={explore.error} retry={() => explore.fetchNextPage()} />}
          {chip === 'all' && exploreEnd && (
            <div style={{ textAlign: 'center', margin: '32px 0' }}>
              <Link to="/feed/subscriptions" className="pill">
                Alle neuen Videos aus deinen Abos
              </Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function SubscriptionsFeed() {
  useDocumentTitle('Abos');
  const settings = useSettings();
  const feed = useFeed(settings.content.showVideos || settings.content.showLive || settings.content.showPremieres ? 'all' : 'short');
  const shorts = useQuery({
    queryKey: ['feed-shorts'],
    queryFn: () => api<{ items: VideoItem[] }>('/api/feed?kind=short&limit=14'),
    enabled: settings.content.showShorts,
  });
  const items = (feed.data?.pages.flatMap((p) => p.items) ?? []).filter((v) => v.kind !== 'short');

  // group by day like YouTube's "Heute / Gestern / Diese Woche"
  return (
    <div className="page">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h1 className="page-title" style={{ fontSize: 20 }}>
          Neueste Videos
        </h1>
        <Link to="/feed/channels" className="pill sm" style={{ background: 'none', color: 'var(--link)' }}>
          Verwalten
        </Link>
      </div>
      {feed.isLoading ? (
        <GridSkeleton />
      ) : feed.error ? (
        <ErrorBox error={feed.error} retry={() => feed.refetch()} />
      ) : items.length === 0 && !shorts.data?.items.length ? (
        <EmptyFeed />
      ) : (
        <>
          <div className="grid">
            {items.slice(0, 8).map((v) => (
              <VideoCard key={v.id} v={v} />
            ))}
          </div>
          <ShortsShelf items={shorts.data?.items ?? []} />
          <div className="grid">
            {items.slice(8).map((v) => (
              <VideoCard key={v.id} v={v} />
            ))}
          </div>
          <Sentinel onVisible={() => feed.hasNextPage && !feed.isFetchingNextPage && feed.fetchNextPage()} disabled={!feed.hasNextPage} />
          {feed.isFetchingNextPage && <Spinner />}
        </>
      )}
    </div>
  );
}

export function ChannelsList() {
  useDocumentTitle('Alle Abos');
  const subs = useQuery({ queryKey: ['subscriptions'], queryFn: () => api<Subscription[]>('/api/subscriptions') });
  const [q, setQ] = useState('');
  const list = (subs.data ?? []).filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page-narrow">
      <h1 className="page-title">Alle Abos</h1>
      <input className="input" style={{ width: '100%', marginBottom: 16 }} placeholder={`${subs.data?.length ?? 0} Kanäle durchsuchen`} value={q} onChange={(e) => setQ(e.target.value)} />
      {subs.isLoading && <Spinner />}
      <div className="list">
        {list.map((s) => (
          <Link key={s.id} to={`/channel/${s.id}`} className="row" style={{ alignItems: 'center' }}>
            <div style={{ width: 136, display: 'flex', justifyContent: 'center' }}>
              <Avatar src={s.avatar || undefined} name={s.name} channelId={s.id} size={88} />
            </div>
            <div className="card-text">
              <h3 className="card-title" style={{ fontSize: 18 }}>
                {s.name}
              </h3>
              <div className="card-sub" style={{ fontSize: 12 }}>
                {[s.handle, s.subscriberText, s.latestAt && `Neuestes Video ${relativeTime(s.latestAt)}`].filter(Boolean).join(' • ')}
              </div>
              {s.lastError && <div className="card-sub" style={{ fontSize: 12, color: '#ff4e45' }}>Feed-Fehler: {s.lastError}</div>}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
