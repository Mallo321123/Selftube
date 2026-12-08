import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ChannelDetails, type FeedItem, type VideoItem } from '../lib/api';
import { useSettings } from '../lib/auth';
import { FeedRow, GridSkeleton, PlaylistCard, ShortCard, VideoCard } from '../components/VideoCard';
import { Avatar, ErrorBox, Sentinel, Spinner, useDocumentTitle, useToast } from '../components/ui';
import { RichText } from '../components/RichText';
import { Icon } from '../components/Icon';
import { useChannelBlock } from '../lib/blocked';

// ---------- search ----------
const TYPES: [string, string][] = [
  ['all', 'Alle'],
  ['video', 'Videos'],
  ['shorts', 'Shorts'],
  ['channel', 'Kanäle'],
  ['playlist', 'Playlists'],
];
const DATES: [string, string][] = [
  ['', 'Beliebiges Datum'],
  ['today', 'Heute'],
  ['week', 'Diese Woche'],
  ['month', 'Diesen Monat'],
  ['year', 'Dieses Jahr'],
];
const DURATIONS: [string, string][] = [
  ['', 'Beliebige Dauer'],
  ['under_three_mins', 'Unter 3 Minuten'],
  ['three_to_twenty_mins', '3–20 Minuten'],
  ['over_twenty_mins', 'Über 20 Minuten'],
];

export function Search() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const type = params.get('type') ?? 'all';
  const date = params.get('date') ?? '';
  const duration = params.get('duration') ?? '';
  const sort = params.get('sort') ?? '';
  const [filters, setFilters] = useState(false);
  useDocumentTitle(q);
  const qs = new URLSearchParams({ q, type, ...(date && { date }), ...(duration && { duration }), ...(sort && { sort }) }).toString();
  const res = useInfiniteQuery({
    queryKey: ['search', qs],
    queryFn: ({ pageParam }) => (pageParam ? api<{ items: FeedItem[]; continuation?: string }>(`/api/more?kind=search&t=${encodeURIComponent(pageParam)}`) : api<{ items: FeedItem[]; continuation?: string }>(`/api/search?${qs}`)),
    initialPageParam: '',
    getNextPageParam: (l) => l.continuation,
    enabled: !!q,
    staleTime: 5 * 60_000,
  });
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const items = res.data?.pages.flatMap((p) => p.items) ?? [];
  const shorts = items.filter((i): i is VideoItem => i.type === 'video' && i.kind === 'short');
  const rest = items.filter((i) => !(i.type === 'video' && i.kind === 'short'));

  return (
    <div className="page-narrow" style={{ maxWidth: 1280 }}>
      <div className="chips">
        {TYPES.map(([k, l]) => (
          <button key={k} className={`chip ${type === k ? 'active' : ''}`} onClick={() => set('type', k === 'all' ? '' : k)}>
            {l}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        <button className="chip" onClick={() => setFilters(!filters)}>
          <Icon name="tune" size={18} style={{ verticalAlign: 'middle' }} /> Filter
        </button>
      </div>
      {filters && (
        <div className="card-box" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <select className="input" value={date} onChange={(e) => set('date', e.target.value)}>
            {DATES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          <select className="input" value={duration} onChange={(e) => set('duration', e.target.value)}>
            {DURATIONS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          <select className="input" value={sort} onChange={(e) => set('sort', e.target.value)}>
            <option value="">Relevanz</option>
            <option value="popularity">Aufrufzahl</option>
          </select>
        </div>
      )}
      {res.isLoading && <Spinner />}
      {res.error && <ErrorBox error={res.error} retry={() => res.refetch()} />}
      <div className="list" style={{ marginTop: 8 }}>
        {rest.slice(0, 6).map((i) => (
          <FeedRow key={`${i.type}:${i.id}`} item={i} />
        ))}
        {shorts.length > 0 && type !== 'shorts' && (
          <section className="shelf" style={{ borderTop: '1px solid var(--divider)', paddingTop: 16 }}>
            <h2 className="shelf-title">
              <Icon name="shorts" style={{ color: 'var(--accent)' }} /> Shorts
            </h2>
            <div className="shelf-row">
              {shorts.slice(0, 10).map((v) => (
                <ShortCard key={v.id} v={v} />
              ))}
            </div>
          </section>
        )}
        {type === 'shorts' ? (
          <div className="grid" style={{ ['--cols' as any]: 5 }}>
            {shorts.map((v) => (
              <ShortCard key={v.id} v={v} />
            ))}
          </div>
        ) : (
          rest.slice(6).map((i) => <FeedRow key={`${i.type}:${i.id}`} item={i} />)
        )}
      </div>
      <Sentinel onVisible={() => res.hasNextPage && !res.isFetchingNextPage && res.fetchNextPage()} disabled={!res.hasNextPage} />
      {res.isFetchingNextPage && <Spinner />}
      {!res.isLoading && items.length === 0 && q && !res.error && <div className="empty">Keine Ergebnisse</div>}
    </div>
  );
}

// ---------- channel ----------
const TABS: [string, string][] = [
  ['videos', 'Videos'],
  ['shorts', 'Shorts'],
  ['streams', 'Livestreams'],
  ['playlists', 'Playlists'],
];

function ChannelDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // "mehr" only if something is really cut off (depends on the screen width)
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const ro = new ResizeObserver(() => setCut(el.scrollHeight > el.clientHeight + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <div className="ch-desc">
      <div ref={ref} className={open ? 'open' : 'clamp'}>{open ? <RichText text={text} /> : text}</div>
      {(cut || open) && (
        <button className="ch-desc-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Weniger anzeigen' : '…mehr'}
        </button>
      )}
    </div>
  );
}

export function Channel() {
  const { id = '', tab = 'videos' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useSettings();
  const ch = useQuery({ queryKey: ['channel', id], queryFn: () => api<ChannelDetails>(`/api/channels/${encodeURIComponent(id)}`), staleTime: 10 * 60_000 });
  // full description and counts; loaded separately so it doesn't delay the page
  const about = useQuery({
    queryKey: ['channel-about', id],
    queryFn: () => api<Pick<ChannelDetails, 'description' | 'subscriberText' | 'videoCountText'>>(`/api/channels/${encodeURIComponent(id)}/about`),
    enabled: !!ch.data,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const description = about.data?.description ?? ch.data?.description;
  useDocumentTitle(ch.data?.name);
  const list = useInfiniteQuery({
    queryKey: ['channel-tab', id, tab],
    queryFn: ({ pageParam }) =>
      pageParam
        ? api<{ items: FeedItem[]; continuation?: string }>(`/api/more?kind=${tab === 'playlists' ? 'playlists' : 'videos'}&t=${encodeURIComponent(pageParam)}`)
        : api<{ items: FeedItem[]; continuation?: string }>(`/api/channels/${encodeURIComponent(id)}/${tab}`),
    initialPageParam: '',
    getNextPageParam: (l) => l.continuation,
    staleTime: 10 * 60_000,
  });
  const [sub, setSub] = useState<boolean | null>(null);
  const subscribed = sub ?? ch.data?.subscribed ?? false;
  const { block, unblock } = useChannelBlock();
  const toggleBlock = async () => {
    if (!ch.data) return;
    if (ch.data.blocked) await unblock(ch.data.id);
    else await block(ch.data.id, ch.data.name);
    toast(ch.data.blocked ? `${ch.data.name} wird wieder empfohlen` : `${ch.data.name} wird nicht mehr empfohlen`);
  };
  const toggleSub = async () => {
    if (!ch.data) return;
    const next = !subscribed;
    setSub(next);
    if (next) await api('/api/subscriptions', { method: 'POST', body: { channelId: ch.data.id, name: ch.data.name } });
    else await api(`/api/subscriptions/${ch.data.id}`, { method: 'DELETE' });
    toast(next ? `${ch.data.name} abonniert` : 'Abo entfernt');
    qc.invalidateQueries({ queryKey: ['subscriptions'] });
    qc.invalidateQueries({ queryKey: ['feed'] });
  };

  if (ch.error) return <ErrorBox error={ch.error} retry={() => ch.refetch()} />;
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const visibleTabs = TABS.filter(([k]) => !ch.data?.available || ch.data.available.includes(k as any)).filter(([k]) => (k === 'shorts' ? settings.content.showShorts : k === 'streams' ? settings.content.showLive : k === 'videos' ? settings.content.showVideos : true));

  return (
    <div className="page" style={{ maxWidth: 1284, margin: '0 auto' }}>
      {ch.data?.banner && (
        <div className="ch-banner">
          <img src={ch.data.banner} alt="" />
        </div>
      )}
      <div className="ch-head">
        {ch.data ? <Avatar src={ch.data.avatar} name={ch.data.name} size={160} /> : <div className="card-avatar" style={{ width: 160, height: 160 }} />}
        <div style={{ minWidth: 0 }}>
          <h1 className="ch-name">{ch.data?.name ?? ' '}</h1>
          <div className="ch-meta">{[ch.data?.handle, about.data?.subscriberText ?? ch.data?.subscriberText, about.data?.videoCountText ?? ch.data?.videoCountText].filter(Boolean).join(' • ')}</div>
          {description && <ChannelDescription key={id} text={description} />}
          <button className={`pill ${subscribed ? '' : 'primary'}`} onClick={toggleSub} disabled={!ch.data}>
            {subscribed && <Icon name="bell" size={20} />}
            {subscribed ? 'Abonniert' : 'Abonnieren'}
          </button>
          <button
            className="pill"
            style={{ marginLeft: 8 }}
            onClick={toggleBlock}
            disabled={!ch.data}
            title={ch.data?.blocked ? 'Videos dieses Kanals wieder vorschlagen' : 'Keine Videos dieses Kanals mehr in Startseite, Feed, Suche und Vorschlägen'}
          >
            <Icon name={ch.data?.blocked ? 'eye' : 'close'} size={20} />
            {ch.data?.blocked ? 'Blockiert – aufheben' : 'Kanal nicht empfehlen'}
          </button>
        </div>
      </div>
      <div className="tabs">
        {visibleTabs.map(([k, l]) => (
          <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => nav(`/channel/${id}/${k}`, { replace: true })}>
            {l}
          </button>
        ))}
      </div>
      {list.isLoading ? (
        <GridSkeleton n={8} />
      ) : list.error ? (
        <ErrorBox error={list.error} retry={() => list.refetch()} />
      ) : (
        <div className="grid" style={tab === 'shorts' ? { ['--cols' as any]: 5 } : undefined}>
          {items.map((i) =>
            i.type === 'playlist' ? (
              <PlaylistCard key={i.id} p={i} />
            ) : i.type === 'video' ? (
              tab === 'shorts' ? (
                <ShortCard key={i.id} v={i} />
              ) : (
                <VideoCard key={i.id} v={i} hideChannel />
              )
            ) : null,
          )}
        </div>
      )}
      {!list.isLoading && items.length === 0 && !list.error && <div className="empty">Dieser Kanal hat hier keine Inhalte.</div>}
      <Sentinel onVisible={() => list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage()} disabled={!list.hasNextPage} />
      {list.isFetchingNextPage && <Spinner />}
    </div>
  );
}
