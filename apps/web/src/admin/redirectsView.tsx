import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { PageHeading } from './adminUi';

/**
 * Admin → Inställningar → Omdirigeringar. Gamla adresser (t.ex. från Shopify) skickas vidare till nya med 301.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface Row {
  id: string;
  fromPath: string;
  toPath: string;
  source: 'manual' | 'import' | 'auto';
  hits: number;
  lastHitAt: string | null;
  createdAt: string;
}
interface ImportResult {
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: { row: number; from: string; error: string }[];
  errorCount: number;
}

const SOURCE: Record<Row['source'], string> = { manual: 'Tillagd för hand', import: 'Importerad', auto: 'Produkten bytte adress' };
const day = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { dateStyle: 'medium' });

export function RedirectsAdminView() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [add, setAdd] = useState({ from: '', to: '' });
  const [edit, setEdit] = useState<{ id: string; from: string; to: string } | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [test, setTest] = useState('');
  const [tested, setTested] = useState<{ path: string; to: string | null; rule: 'own' | 'shopify' | null } | null>(null);
  const [paste, setPaste] = useState('');
  const [imported, setImported] = useState<ImportResult | null>(null);

  const load = () =>
    call<Row[]>('GET', '/admin/redirects')
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  const doAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => call('POST', '/admin/redirects', add), 'Omdirigeringen är sparad och gäller direkt.')) setAdd({ from: '', to: '' });
  };
  const doTest = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      setTested(await call('GET', `/admin/redirects/test?path=${encodeURIComponent(test)}`));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const doImport = async (csv: string) => {
    setImported(null);
    await run(async () => setImported(await call<ImportResult>('POST', '/admin/redirects/import', { csv })), 'Importen är klar.');
  };
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await doImport(await file.text());
  };
  const exportCsv = () => {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const csv = ['Redirect from,Redirect to', ...(rows ?? []).map((r) => `${esc(r.fromPath)},${esc(r.toPath)}`)].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'omdirigeringar.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !term || `${r.fromPath} ${r.toPath}`.toLowerCase().includes(term));
  const totalHits = (rows ?? []).reduce((n, r) => n + r.hits, 0);

  return (
    <>
      <PageHeading
        kicker="Inställningar"
        title="Omdirigeringar"
        description="Skickar besökare från gamla adresser (t.ex. från Shopify, eller en produkt som bytt namn) till rätt sida. Svaret är 301, flyttad för alltid, så att Google flyttar över rankingen till den nya sidan."
        actions={
          <button type="button" className="admin-btn" onClick={exportCsv} disabled={!rows?.length} data-testid="button-export-redirects">
            Ladda ner CSV
          </button>
        }
      />
      {error && <div className="admin-inline-message is-error" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-redirects">{msg}</div>}

      <div className="admin-grid two">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Lägg till</h2>
              <p>Skriv bara sökvägen, t.ex. /products/pwo-plus. Stora och små bokstäver, / på slutet och ?frågor spelar ingen roll.</p>
            </div>
          </div>
          <form className="admin-panel-body redirect-form" onSubmit={doAdd}>
            <label className="admin-field">
              Gammal adress
              <input className="admin-control" value={add.from} onChange={(e) => setAdd({ ...add, from: e.target.value })} placeholder="/products/pwo-original" required data-testid="input-redirect-from" />
            </label>
            <label className="admin-field">
              Ny adress
              <input className="admin-control" value={add.to} onChange={(e) => setAdd({ ...add, to: e.target.value })} placeholder="/produkt/pwo-plus" required data-testid="input-redirect-to" />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn primary" data-testid="button-add-redirect">
                Spara omdirigering
              </button>
            </div>
          </form>
        </section>
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Testa en adress</h2>
              <p>Skriv en gammal adress och se vart besökaren skickas.</p>
            </div>
          </div>
          <form className="admin-panel-body redirect-form" onSubmit={doTest}>
            <label className="admin-field">
              Adress
              <input className="admin-control" value={test} onChange={(e) => setTest(e.target.value)} placeholder="/collections/pre-workout" required data-testid="input-redirect-test" />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn" data-testid="button-test-redirect">
                Testa
              </button>
            </div>
            {tested && (
              <p className={`redirect-result ${tested.to ? 'good' : ''}`} data-testid="text-redirect-result">
                {tested.to ? (
                  <>
                    <strong>{tested.path}</strong> skickas till <strong>{tested.to}</strong>
                    <span className="admin-muted"> · {tested.rule === 'own' ? 'egen omdirigering' : 'Shopify-adress (automatisk)'}</span>
                  </>
                ) : (
                  <>
                    <strong>{tested.path}</strong> skickas inte vidare. Sidan visas som vanligt (eller "Sidan finns inte").
                  </>
                )}
              </p>
            )}
          </form>
        </section>
      </div>

      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <h2>Importera från Shopify</h2>
            <p>
              I Shopify: <em>Onlinebutik → Navigering → URL-omdirigeringar → Exportera</em>. Välj filen här. Två kolumner: gammal och ny adress. Finns den gamla adressen redan ändras den.
            </p>
          </div>
        </div>
        <div className="admin-panel-body redirect-import">
          <label className="admin-btn">
            Välj CSV-fil …
            <input type="file" accept=".csv,text/csv,text/plain" onChange={onFile} hidden data-testid="input-redirect-file" />
          </label>
          <details>
            <summary>Eller klistra in rader</summary>
            <textarea className="admin-control" rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'/products/gammal,/produkt/ny\n/pages/om-oss,/support/om-oss'} data-testid="input-redirect-paste" />
            <button type="button" className="admin-btn small" disabled={!paste.trim()} onClick={() => void doImport(paste).then(() => setPaste(''))}>
              Importera raderna
            </button>
          </details>
          <p className="admin-muted">
            Vanliga Shopify-adresser behöver du inte importera. <strong>/products/…</strong> går till produkten och <strong>/collections/…</strong> till kategorin, kollektionen eller varumärket med samma namn, om det finns i butiken.
          </p>
          {imported && (
            <div className="admin-inline-message" data-testid="text-import-result">
              {imported.rows} rader: {imported.created} nya, {imported.updated} ändrade, {imported.unchanged} redan rätt
              {imported.errorCount > 0 && `, ${imported.errorCount} med fel`}.
              {imported.errors.length > 0 && (
                <ul>
                  {imported.errors.slice(0, 10).map((x) => (
                    <li key={x.row}>
                      Rad {x.row}
                      {x.from ? ` (${x.from})` : ''}: {x.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="admin-panel">
        <div className="orders-toolbar">
          <input className="admin-control" type="search" placeholder="Sök adress" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök omdirigeringar" data-testid="input-search-redirects" />
          <span className="admin-muted">{rows ? `${rows.length} omdirigeringar · ${totalHits} besök` : ''}</span>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-redirects">
            <thead>
              <tr>
                <th scope="col">Gammal adress</th>
                <th scope="col">Ny adress</th>
                <th scope="col">Besök</th>
                <th scope="col">
                  <span className="sr-only">Åtgärder</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows === null ? (
                <tr>
                  <td colSpan={4}>Laddar …</td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={4} className="admin-muted">
                    {rows.length === 0 ? 'Inga omdirigeringar än. Lägg till en, eller importera Shopifys lista.' : 'Ingen omdirigering matchar.'}
                  </td>
                </tr>
              ) : (
                shown.map((r) =>
                  edit?.id === r.id ? (
                    <tr key={r.id}>
                      <td>
                        <input className="admin-control" value={edit.from} onChange={(e) => setEdit({ ...edit, from: e.target.value })} aria-label="Gammal adress" data-testid="input-edit-redirect-from" />
                      </td>
                      <td>
                        <input className="admin-control" value={edit.to} onChange={(e) => setEdit({ ...edit, to: e.target.value })} aria-label="Ny adress" data-testid="input-edit-redirect-to" />
                      </td>
                      <td />
                      <td className="batch-actions">
                        <button
                          type="button"
                          className="admin-btn small primary"
                          onClick={async () => {
                            if (await run(() => call('PUT', `/admin/redirects/${r.id}`, { from: edit.from, to: edit.to }), 'Omdirigeringen är ändrad.')) setEdit(null);
                          }}
                          data-testid="button-save-redirect"
                        >
                          Spara
                        </button>
                        <button type="button" className="admin-btn small" onClick={() => setEdit(null)}>
                          Avbryt
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={r.id} data-testid={`row-redirect-${r.id}`}>
                      <td>
                        <strong className="redirect-path">{r.fromPath}</strong>
                        <div className="admin-muted">
                          {SOURCE[r.source]} {day(r.createdAt)}
                        </div>
                      </td>
                      <td className="redirect-path">{r.toPath}</td>
                      <td>
                        {r.hits}
                        {r.lastHitAt && <div className="admin-muted">Senast {day(r.lastHitAt)}</div>}
                      </td>
                      <td className="batch-actions">
                        {remove === r.id ? (
                          <>
                            <span className="admin-muted">Ta bort?</span>
                            <button type="button" className="admin-btn small danger" onClick={async () => { if (await run(() => call('DELETE', `/admin/redirects/${r.id}`), 'Omdirigeringen är borttagen.')) setRemove(null); }} data-testid="button-confirm-remove-redirect">
                              Ja, ta bort
                            </button>
                            <button type="button" className="admin-btn small" onClick={() => setRemove(null)}>
                              Avbryt
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="admin-btn small" onClick={() => { setRemove(null); setEdit({ id: r.id, from: r.fromPath, to: r.toPath }); }} data-testid={`button-edit-redirect-${r.id}`}>
                              Ändra
                            </button>
                            <button type="button" className="admin-btn small" onClick={() => { setEdit(null); setRemove(r.id); }} data-testid={`button-remove-redirect-${r.id}`}>
                              Ta bort
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ),
                )
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
