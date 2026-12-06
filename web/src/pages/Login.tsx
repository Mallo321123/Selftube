import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

export function Login() {
  const { status } = useAuth();
  const qc = useQueryClient();
  const setup = !!status?.setupRequired;
  const [mode, setMode] = useState<'login' | 'register'>(setup ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isRegister = setup || mode === 'register';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(isRegister ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: { username, password } });
      await qc.invalidateQueries({ queryKey: ['auth'] });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit}>
        <svg viewBox="0 0 30 21" width="48" height="34">
          <rect width="30" height="21" rx="6" fill="#ff0033" />
          <path d="M12 6v9l8-4.5z" fill="#fff" />
        </svg>
        <h1>{setup ? 'Willkommen bei Selftube' : isRegister ? 'Konto erstellen' : 'Anmelden'}</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 24 }}>
          {setup ? 'Lege das erste Konto an – es wird automatisch Administrator.' : 'Dein privater, werbefreier YouTube-Client.'}
        </p>
        <div className="field">
          <label htmlFor="u">Benutzername</label>
          <input id="u" className="input" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="p">Passwort{isRegister ? ' (min. 8 Zeichen)' : ''}</label>
          <input id="p" className="input" type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <div className="error">{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 24 }}>
          {!setup && status?.registration === 'open' ? (
            <button type="button" className="pill sm" style={{ background: 'none', color: 'var(--link)' }} onClick={() => setMode(isRegister ? 'login' : 'register')}>
              {isRegister ? 'Ich habe ein Konto' : 'Konto erstellen'}
            </button>
          ) : (
            <span />
          )}
          <button className="pill blue" disabled={busy || !username || password.length < (isRegister ? 8 : 1)}>
            {isRegister ? 'Registrieren' : 'Weiter'}
          </button>
        </div>
      </form>
    </div>
  );
}
