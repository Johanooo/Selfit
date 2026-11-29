import { useEffect, useState, type FormEvent } from 'react';
import type { AdminRole } from '@/data/adminRoles';
import { useAdminUser } from './auth';
import { PageHeading } from './adminUi';

/**
 * Inställningar → Användare och behörigheter (bara superadmin) och Mitt konto (alla).
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface User {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  roleName: string;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}
interface UsersResponse {
  users: User[];
  roles: Record<AdminRole, { name: string; description: string }>;
  assignable: AdminRole[];
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' }) : 'Aldrig');

/** Visar ett tillfälligt lösenord en gång, med knapp för att kopiera. */
function TempPassword({ name, email, password, onClose }: { name: string; email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Inloggning till SELFIT Admin\nAdress: ${location.origin}/admin\nE-post: ${email}\nTillfälligt lösenord: ${password}\n(Du väljer ett eget lösenord första gången du loggar in.)`;
  return (
    <div className="users-temp" role="status" data-testid="box-temp-password">
      <strong>Tillfälligt lösenord för {name}</strong>
      <code data-testid="text-temp-password">{password}</code>
      <p>Lämna över det till {name}, helst muntligt eller via en lösenordshanterare. Det visas bara nu. {name} väljer ett eget lösenord vid första inloggningen.</p>
      <div className="admin-actions">
        <button
          type="button"
          className="admin-btn small"
          onClick={() => {
            void navigator.clipboard?.writeText(text);
            setCopied(true);
          }}
        >
          {copied ? 'Kopierat ✓' : 'Kopiera inloggningsuppgifter'}
        </button>
        <button type="button" className="admin-btn small" onClick={onClose}>
          Klar
        </button>
      </div>
    </div>
  );
}

export function UsersView() {
  const me = useAdminUser();
  const [data, setData] = useState<UsersResponse | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', role: 'katalog' as AdminRole });
  const [temp, setTemp] = useState<{ name: string; email: string; password: string } | null>(null);
  const [confirm, setConfirm] = useState('');

  const load = () =>
    call<UsersResponse>('GET', '/admin/users')
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    setMsg('');
    setConfirm('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await call<{ user: User; temporaryPassword: string }>('POST', '/admin/users', form);
      setTemp({ name: res.user.name, email: res.user.email, password: res.temporaryPassword });
      setForm({ name: '', email: '', role: 'katalog' });
      setAdding(false);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const resetPassword = async (u: User) => {
    if (confirm !== `reset-${u.id}`) return setConfirm(`reset-${u.id}`);
    setConfirm('');
    try {
      const res = await call<{ temporaryPassword: string }>('POST', `/admin/users/${u.id}/reset-password`);
      setTemp({ name: u.name, email: u.email, password: res.temporaryPassword });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <PageHeading
        kicker="Inställningar"
        title="Användare och behörigheter"
        description="Vem som får logga in i Admin och vad de får göra. Bara du som superadmin ser den här sidan."
        actions={
          <button type="button" className="admin-btn primary" onClick={() => setAdding(true)} data-testid="button-add-user">
            + Lägg till användare
          </button>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status">{msg}</div>}
      {temp && <TempPassword {...temp} onClose={() => setTemp(null)} />}

      {adding && data && (
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Ny användare</h2>
              <p>Användaren får ett tillfälligt lösenord som du lämnar över.</p>
            </div>
          </div>
          <form className="users-form" onSubmit={add}>
            <label className="admin-field">
              Namn
              <input className="admin-control" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required data-testid="input-user-name" />
            </label>
            <label className="admin-field">
              E-post
              <input className="admin-control" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required data-testid="input-user-email" />
            </label>
            <fieldset className="admin-field users-roles">
              <legend>Roll</legend>
              {data.assignable.map((r) => (
                <label key={r} className="users-role-option">
                  <input type="radio" name="new-role" checked={form.role === r} onChange={() => setForm({ ...form, role: r })} data-testid={`radio-role-${r}`} />
                  <span>
                    <strong>{data.roles[r].name}</strong>
                    <small>{data.roles[r].description}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="admin-actions">
              <button type="submit" className="admin-btn primary" data-testid="button-save-user">
                Skapa användare
              </button>
              <button type="button" className="admin-btn" onClick={() => setAdding(false)}>
                Avbryt
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="admin-panel">
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-users">
            <thead>
              <tr>
                <th scope="col">Namn</th>
                <th scope="col">Roll</th>
                <th scope="col">Senast inloggad</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Åtgärder</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!data ? (
                <tr>
                  <td colSpan={5}>Laddar …</td>
                </tr>
              ) : (
                data.users.map((u) => {
                  const isSuper = u.role === 'superadmin';
                  return (
                    <tr key={u.id} data-testid={`row-user-${u.email}`}>
                      <td>
                        <strong>{u.name}</strong>
                        {u.id === me.user.id && <span className="admin-status info users-you">Du</span>}
                        <div className="admin-muted">{u.email}</div>
                      </td>
                      <td>
                        {isSuper ? (
                          <span className="admin-status users-super">Superadmin</span>
                        ) : (
                          <select
                            className="admin-control users-role-select"
                            aria-label={`Roll för ${u.name}`}
                            value={u.role}
                            onChange={(e) => void run(() => call('PUT', `/admin/users/${u.id}`, { role: e.target.value }), `${u.name} är nu ${data.roles[e.target.value as AdminRole].name}.`)}
                          >
                            {data.assignable.map((r) => (
                              <option key={r} value={r}>
                                {data.roles[r].name}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="admin-muted">{when(u.lastLoginAt)}</td>
                      <td>
                        {!u.active ? (
                          <span className="admin-status bad">Avstängd</span>
                        ) : u.mustChangePassword ? (
                          <span className="admin-status warn">Väntar på eget lösenord</span>
                        ) : (
                          <span className="admin-status good">Aktiv</span>
                        )}
                      </td>
                      <td className="users-actions">
                        {isSuper ? (
                          <span className="admin-muted">Ändras under Mitt konto</span>
                        ) : (
                          <>
                            <button type="button" className="admin-btn small" onClick={() => void resetPassword(u)} data-testid={`button-reset-${u.email}`}>
                              {confirm === `reset-${u.id}` ? 'Klicka igen' : 'Nytt lösenord'}
                            </button>
                            <button
                              type="button"
                              className="admin-btn small"
                              onClick={() => void run(() => call('PUT', `/admin/users/${u.id}`, { active: !u.active }), u.active ? `${u.name} är avstängd och utloggad.` : `${u.name} kan logga in igen.`)}
                            >
                              {u.active ? 'Stäng av' : 'Aktivera'}
                            </button>
                            <button
                              type="button"
                              className="admin-btn small danger"
                              onClick={() => (confirm === `del-${u.id}` ? void run(() => call('DELETE', `/admin/users/${u.id}`), `${u.name} är borttagen.`) : setConfirm(`del-${u.id}`))}
                            >
                              {confirm === `del-${u.id}` ? 'Klicka igen för att ta bort' : 'Ta bort'}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {data && (
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Vad rollerna får göra</h2>
              <p>Byter du roll på någon loggas hen ut, så att den nya rollen gäller direkt.</p>
            </div>
          </div>
          <ul className="users-role-list">
            {(Object.keys(data.roles) as AdminRole[]).map((r) => (
              <li key={r}>
                <strong>{data.roles[r].name}</strong>
                <span>{data.roles[r].description}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function AccountView() {
  const { user, refresh } = useAdminUser();
  const [name, setName] = useState(user.name);
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const saveName = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call('PUT', '/admin/account', { name });
      await refresh();
      setMsg({ kind: 'ok', text: 'Namnet är sparat.' });
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message });
    }
  };
  const savePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (pw.next !== pw.repeat) return setMsg({ kind: 'error', text: 'De nya lösenorden är inte lika.' });
    try {
      await call('PUT', '/admin/account', { currentPassword: pw.current, newPassword: pw.next });
      setPw({ current: '', next: '', repeat: '' });
      setMsg({ kind: 'ok', text: 'Lösenordet är bytt. Andra datorer där du var inloggad har loggats ut.' });
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message });
    }
  };

  return (
    <>
      <PageHeading kicker="Konto" title="Mitt konto" description={`Du är inloggad som ${user.email} (${user.roleName}).`} />
      {msg && <div className="admin-inline-message" role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      <div className="admin-grid two">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Namn</h2>
              <p>Visas i ändringsloggen när du ändrar något.</p>
            </div>
          </div>
          <form className="users-form" onSubmit={saveName}>
            <label className="admin-field">
              Ditt namn
              <input className="admin-control" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn primary" disabled={name.trim() === user.name}>
                Spara namn
              </button>
            </div>
          </form>
        </section>
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Byt lösenord</h2>
              <p>Minst 10 tecken. Tips: några ord ihop, t.ex. blåbär-cykel-hylla-42.</p>
            </div>
          </div>
          <form className="users-form" onSubmit={savePassword}>
            <label className="admin-field">
              Nuvarande lösenord
              <input className="admin-control" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required />
            </label>
            <label className="admin-field">
              Nytt lösenord
              <input className="admin-control" type="password" autoComplete="new-password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required />
            </label>
            <label className="admin-field">
              Nytt lösenord igen
              <input className="admin-control" type="password" autoComplete="new-password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} required />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn primary">
                Byt lösenord
              </button>
            </div>
          </form>
        </section>
      </div>
    </>
  );
}
