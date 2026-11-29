import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { branding } from '@/data/branding';
import { can, type AdminRole, type Permission } from '@/data/adminRoles';

/**
 * Inloggning i Admin. Visar inloggningssidan (eller "skapa superadmin" första gången) tills någon
 * är inloggad, och tvingar fram byte av tillfälligt lösenord. Rollen styr menyn och sidorna.
 */

export interface AdminUserInfo {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  roleName: string;
  mustChangePassword: boolean;
}

interface AuthCtx {
  user: AdminUserInfo;
  can: (p: Permission) => boolean;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);
export function useAdminUser() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdminUser används utanför inloggningen.');
  return v;
}

const base = import.meta.env.BASE_URL.replace(/\/$/, '');
const api = (path: string) => `${base}/api${path}`;

async function post<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
  const res = await fetch(api(path), { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

/** Säger till Admin om servern svarar att man blivit utloggad (t.ex. avstängd eller utgången inloggning). */
let watching = false;
function watchLogout(onLogout: () => void) {
  if (watching) return;
  watching = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await original(...args);
    const url = String(args[0] instanceof Request ? args[0].url : args[0]);
    if (res.status === 401 && url.includes('/api/admin/') && !/\/api\/admin\/(me|login|setup)/.test(url)) onLogout();
    return res;
  };
}

type State = { kind: 'loading' } | { kind: 'setup'; needsCode: boolean; allowed: boolean } | { kind: 'login'; message?: string } | { kind: 'in'; user: AdminUserInfo };

export function AdminAuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(api('/admin/me'));
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.user) return setState({ kind: 'in', user: data.user });
      if (data.needsSetup) {
        const st = await (await fetch(api('/admin/setup-status'))).json();
        return setState({ kind: 'setup', needsCode: Boolean(st.needsCode), allowed: Boolean(st.setupAllowed) });
      }
      setState({ kind: 'login' });
    } catch {
      setState({ kind: 'login', message: 'Kunde inte nå servern. Försök igen om en stund.' });
    }
  }, []);

  useEffect(() => {
    void refresh();
    watchLogout(() => setState({ kind: 'login', message: 'Du har loggats ut. Logga in igen.' }));
  }, [refresh]);

  const logout = useCallback(async () => {
    await fetch(api('/admin/logout'), { method: 'POST' }).catch(() => undefined);
    setState({ kind: 'login', message: 'Du är utloggad.' });
  }, []);

  if (state.kind === 'loading') return <AuthShell><p className="auth-muted">Laddar …</p></AuthShell>;
  if (state.kind === 'setup') return <SetupForm needsCode={state.needsCode} allowed={state.allowed} onDone={(user) => setState({ kind: 'in', user })} />;
  if (state.kind === 'login') return <LoginForm message={state.message} onDone={(user) => setState({ kind: 'in', user })} />;
  if (state.user.mustChangePassword) return <ForcedPasswordChange user={state.user} onDone={refresh} onLogout={logout} />;
  const value: AuthCtx = { user: state.user, can: (p) => can(state.user.role, p), logout, refresh };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function AuthShell({ title, children }: { title?: string; children: ReactNode }) {
  const logo = branding().logo;
  return (
    <div className="admin-root auth-page">
      <div className="auth-card">
        <img className="auth-logo" src={logo.startsWith('/') ? `${base}${logo}` : logo} alt="SELFIT" />
        {title && <h1>{title}</h1>}
        {children}
      </div>
    </div>
  );
}

function LoginForm({ message, onDone }: { message?: string; onDone: (u: AdminUserInfo) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone((await post<{ user: AdminUserInfo }>('/admin/login', { email, password })).user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell title="Logga in i Admin">
      <form className="auth-form" onSubmit={submit}>
        {message && !error && <p className="auth-note" role="status">{message}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <label>
          E-post
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus data-testid="input-login-email" />
        </label>
        <label>
          Lösenord
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required data-testid="input-login-password" />
        </label>
        <button type="submit" disabled={busy} data-testid="button-login">
          {busy ? 'Loggar in …' : 'Logga in'}
        </button>
        <p className="auth-muted">Glömt lösenordet? Be en superadmin att återställa det.</p>
      </form>
    </AuthShell>
  );
}

function SetupForm({ needsCode, allowed, onDone }: { needsCode: boolean; allowed: boolean; onDone: (u: AdminUserInfo) => void }) {
  const [f, setF] = useState({ name: '', email: '', password: '', repeat: '', code: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.password !== f.repeat) return setError('Lösenorden är inte lika.');
    setBusy(true);
    setError('');
    try {
      onDone((await post<{ user: AdminUserInfo }>('/admin/setup', { name: f.name, email: f.email, password: f.password, code: f.code })).user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!allowed)
    return (
      <AuthShell title="Skapa superadmin">
        <p className="auth-error">Lägg till miljövariabeln ADMIN_SETUP_TOKEN i Hostinger och publicera igen. Sedan kan du skapa kontot här.</p>
      </AuthShell>
    );
  return (
    <AuthShell title="Skapa ditt superadmin-konto">
      <form className="auth-form" onSubmit={submit}>
        <p className="auth-muted">Det här görs en enda gång. Superadmin får göra allt och kan sedan skapa konton åt andra.</p>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <label>
          Ditt namn
          <input value={f.name} onChange={set('name')} autoComplete="name" required autoFocus data-testid="input-setup-name" />
        </label>
        <label>
          E-post (används när du loggar in)
          <input type="email" value={f.email} onChange={set('email')} autoComplete="username" required data-testid="input-setup-email" />
        </label>
        <label>
          Lösenord (minst 10 tecken)
          <input type="password" value={f.password} onChange={set('password')} autoComplete="new-password" minLength={10} required data-testid="input-setup-password" />
        </label>
        <label>
          Samma lösenord igen
          <input type="password" value={f.repeat} onChange={set('repeat')} autoComplete="new-password" required data-testid="input-setup-repeat" />
        </label>
        {needsCode && (
          <label>
            Sajtens lösenord
            <input type="password" value={f.code} onChange={set('code')} autoComplete="off" required data-testid="input-setup-code" />
            <span className="auth-hint">Samma lösenord som du loggar in på testsajten med. Det visar att det är du som skapar kontot.</span>
          </label>
        )}
        <button type="submit" disabled={busy} data-testid="button-setup">
          {busy ? 'Skapar …' : 'Skapa konto och logga in'}
        </button>
      </form>
    </AuthShell>
  );
}

function ForcedPasswordChange({ user, onDone, onLogout }: { user: AdminUserInfo; onDone: () => Promise<void>; onLogout: () => Promise<void> }) {
  const [f, setF] = useState({ current: '', next: '', repeat: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next !== f.repeat) return setError('De nya lösenorden är inte lika.');
    setBusy(true);
    setError('');
    try {
      await post('/admin/account', { currentPassword: f.current, newPassword: f.next }, 'PUT');
      await onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell title={`Hej ${user.name}! Välj ett eget lösenord`}>
      <form className="auth-form" onSubmit={submit}>
        <p className="auth-muted">Du loggade in med ett tillfälligt lösenord. Välj ett eget innan du fortsätter.</p>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <label>
          Tillfälligt lösenord
          <input type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" required autoFocus />
        </label>
        <label>
          Nytt lösenord (minst 10 tecken)
          <input type="password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} autoComplete="new-password" minLength={10} required data-testid="input-new-password" />
        </label>
        <label>
          Nytt lösenord igen
          <input type="password" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} autoComplete="new-password" required />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Sparar …' : 'Spara och fortsätt'}
        </button>
        <button type="button" className="auth-link" onClick={() => void onLogout()}>
          Logga ut
        </button>
      </form>
    </AuthShell>
  );
}
