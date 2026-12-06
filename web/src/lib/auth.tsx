import { createContext, useCallback, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type AuthStatus, type Settings, type User } from './api';

interface AuthCtx {
  status: AuthStatus | undefined;
  user: User | null;
  settings: Settings | null;
  loading: boolean;
  refresh: () => Promise<unknown>;
  updateSettings: (patch: (s: Settings) => Settings) => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>(null as any);

function applyTheme(theme: Settings['ui']['theme']) {
  localStorage.setItem('st-theme', theme);
  const resolved = theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'light' ? '#ffffff' : '#0f0f0f');
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['auth'], queryFn: () => api<AuthStatus>('/api/auth/status'), staleTime: 5 * 60_000 });
  const user = q.data?.user ?? null;

  useEffect(() => {
    const onUnauth = () => qc.invalidateQueries({ queryKey: ['auth'] });
    window.addEventListener('st:unauthorized', onUnauth);
    return () => window.removeEventListener('st:unauthorized', onUnauth);
  }, [qc]);

  useEffect(() => {
    if (user) applyTheme(user.settings.ui.theme);
  }, [user?.settings.ui.theme]);

  const updateSettings = useCallback(
    async (patch: (s: Settings) => Settings) => {
      const cur = qc.getQueryData<AuthStatus>(['auth']);
      if (!cur?.user) return;
      const next = patch(structuredClone(cur.user.settings));
      qc.setQueryData<AuthStatus>(['auth'], { ...cur, user: { ...cur.user, settings: next } });
      try {
        const saved = await api<Settings>('/api/settings', { method: 'PUT', body: next });
        qc.setQueryData<AuthStatus>(['auth'], (c) => (c && c.user ? { ...c, user: { ...c.user, settings: saved } } : c));
        // content filters change what lists contain
        qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'auth' });
      } catch (e) {
        qc.setQueryData(['auth'], cur);
        throw e;
      }
    },
    [qc],
  );

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' });
    qc.clear();
    await q.refetch();
  }, [qc, q]);

  return (
    <Ctx.Provider value={{ status: q.data, user, settings: user?.settings ?? null, loading: q.isLoading, refresh: q.refetch, updateSettings, logout }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
export const useSettings = () => useContext(Ctx).settings!;
