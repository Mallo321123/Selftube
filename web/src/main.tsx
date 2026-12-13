import { StrictMode, Suspense, lazy, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/latin-ext-400.css';
import '@fontsource/roboto/latin-500.css';
import '@fontsource/roboto/latin-ext-500.css';
import '@fontsource/roboto/latin-700.css';
import './styles.css';
import { ApiError } from './lib/api';
import { AuthProvider, useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { Spinner, ToastProvider } from './components/ui';
import { Home, SubscriptionsFeed, ChannelsList } from './pages/Feeds';
import { Login } from './pages/Login';

// Heavier pages are split into their own chunks. After an update the old
// chunk names are gone – reload once to pick up the new build.
function page<M>(load: () => Promise<M>, pick: (m: M) => ComponentType<any>) {
  return lazy(() =>
    load()
      .then((m) => ({ default: pick(m) }))
      .catch((e) => {
        if (!sessionStorage.getItem('st-chunk-reload')) {
          sessionStorage.setItem('st-chunk-reload', '1');
          location.reload();
        }
        throw e;
      }),
  );
}
setTimeout(() => sessionStorage.removeItem('st-chunk-reload'), 10_000);

const Watch = page(() => import('./pages/Watch'), (m) => m.Watch);
const Shorts = page(() => import('./pages/Shorts'), (m) => m.Shorts);
const Search = page(() => import('./pages/Browse'), (m) => m.Search);
const Channel = page(() => import('./pages/Browse'), (m) => m.Channel);
const History = page(() => import('./pages/Library'), (m) => m.History);
const You = page(() => import('./pages/Library'), (m) => m.You);
const Playlists = page(() => import('./pages/Library'), (m) => m.Playlists);
const PlaylistPage = page(() => import('./pages/Library'), (m) => m.PlaylistPage);
const Settings = page(() => import('./pages/Settings'), (m) => m.Settings);
const Stats = page(() => import('./pages/Stats'), (m) => m.Stats);
const MyComments = page(() => import('./pages/MyComments'), (m) => m.MyComments);
const Archive = page(() => import('./pages/Archive'), (m) => m.Archive);

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: false,
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
    },
  },
});

function YtChannelRedirect() {
  const { handle } = useParams();
  return <Navigate to={`/channel/${handle}`} replace />;
}

function App() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  if (!user) return <Login />;
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="watch" element={<Watch />} />
          <Route path="shorts" element={<Shorts />} />
          <Route path="shorts/:id" element={<Shorts />} />
          <Route path="search" element={<Search />} />
          <Route path="results" element={<Search />} />
          <Route path="channel/:id" element={<Channel />} />
          <Route path="channel/:id/:tab" element={<Channel />} />
          <Route path=":handle" element={<YtChannelRedirect />} />
          <Route path="feed/subscriptions" element={<SubscriptionsFeed />} />
          <Route path="feed/channels" element={<ChannelsList />} />
          <Route path="feed/history" element={<History />} />
          <Route path="feed/playlists" element={<Playlists />} />
          <Route path="feed/you" element={<You />} />
          <Route path="feed/stats" element={<Stats />} />
          <Route path="feed/comments" element={<MyComments />} />
          <Route path="feed/archive" element={<Archive />} />
          <Route path="playlist" element={<PlaylistPage />} />
          <Route path="settings" element={<Settings />} />
          <Route path="settings/:tab" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
