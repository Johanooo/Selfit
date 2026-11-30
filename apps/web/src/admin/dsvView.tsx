import { useEffect, useState, type FormEvent } from 'react';
import { PageHeading } from './adminUi';

/**
 * Admin → Lager → Lager och synk: förbered kopplingen till DSV (Ongoing WMS).
 * Uppgifter från DSV, testa anslutningen, koder för fraktsätt och en checklista över vad som är klart.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface Item {
  id: string;
  sku: string;
  product: string;
}
interface Info {
  baseUrl: string;
  username: string;
  hasPassword: boolean;
  goodsOwnerId: number | null;
  transporters: Record<string, { transporterCode: string; serviceCode: string }>;
  lastTest: { ok: boolean; at: string; message: string } | null;
  warehouse: { name: string; status: 'active' | 'paused' } | null;
  readiness: {
    ready: boolean;
    variants: number;
    checks: { key: string; ok: boolean; label: string; detail: string }[];
    badSku: Item[];
    dupSku: Item[];
    noEan: Item[];
    shipping: { id: string; name: string; carrier: string; transporterCode: string; serviceCode: string }[];
  };
}

export function DsvConnectionView({ go }: { go: (path: string) => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [form, setForm] = useState({ baseUrl: '', username: '', password: '', goodsOwnerId: '' });
  const [codes, setCodes] = useState<Record<string, { transporterCode: string; serviceCode: string }>>({});
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  const load = () =>
    call<Info>('GET', '/admin/integrations/ongoing')
      .then((x) => {
        setInfo(x);
        setForm({ baseUrl: x.baseUrl, username: x.username, password: '', goodsOwnerId: x.goodsOwnerId ? String(x.goodsOwnerId) : '' });
        setCodes(Object.fromEntries(x.readiness.shipping.map((m) => [m.id, { transporterCode: m.transporterCode, serviceCode: m.serviceCode }])));
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  const payload = () => ({
    baseUrl: form.baseUrl,
    username: form.username,
    ...(form.password ? { password: form.password } : {}),
    goodsOwnerId: form.goodsOwnerId.trim() ? Number(form.goodsOwnerId) : null,
    transporters: codes,
  });
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    setError('');
    setMsg('');
    try {
      await call('PUT', '/admin/integrations/ongoing', payload());
      setMsg('Sparat.');
      await load();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    // Spara först, så att testet använder det som står i fälten.
    if (await save()) {
      try {
        setTest(await call<{ ok: boolean; message: string }>('POST', '/admin/integrations/ongoing/test'));
        await load();
      } catch (err) {
        setError((err as Error).message);
      }
    }
    setTesting(false);
  };

  if (!info) return <p>{error || 'Laddar …'}</p>;
  const r = info.readiness;
  const list = (items: Item[], title: string) =>
    items.length > 0 && (
      <details className="dsv-list">
        <summary>
          {title} ({items.length})
        </summary>
        <ul>
          {items.slice(0, 50).map((i) => (
            <li key={i.id}>
              <button type="button" className="pf-link" onClick={() => go(`/admin/saldo/${i.id}`)}>
                {i.product}
              </button>{' '}
              <span className="admin-muted">{i.sku || '(inget artikelnummer)'}</span>
            </li>
          ))}
        </ul>
      </details>
    );

  return (
    <>
      <PageHeading
        kicker="Lager"
        title="Lager och synk"
        description="Koppling till DSV:s lagersystem Ongoing. Fyll i uppgifterna du får av DSV och testa. När allt i checklistan är klart kopplar vi på synken av ordrar, saldo och spårning."
        badge={<span className={`admin-status ${info.warehouse?.status === 'active' ? 'good' : ''}`}>{info.warehouse?.status === 'active' ? 'Kopplad' : 'Inte kopplad än'}</span>}
      />
      {error && <div className="admin-inline-message is-error" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status">{msg}</div>}

      <section className="admin-panel" data-testid="panel-dsv-readiness">
        <div className="admin-panel-head">
          <div>
            <h2>Är vi redo? {r.ready ? '✓' : `${r.checks.filter((c) => c.ok).length} av ${r.checks.length}`}</h2>
            <p>Det här behöver vara klart innan ordrarna börjar gå till DSV.</p>
          </div>
        </div>
        <ul className="dsv-checks">
          {r.checks.map((c) => (
            <li key={c.key} className={c.ok ? 'ok' : ''} data-testid={`check-dsv-${c.key}`}>
              <span className="dsv-check-icon" aria-hidden="true">
                {c.ok ? '✓' : '○'}
              </span>
              <div>
                <strong>{c.label}</strong>
                {c.detail && <span className="admin-muted">{c.detail}</span>}
                {c.key === 'sku' && (
                  <>
                    {list(r.badSku, 'Otillåtna tecken')}
                    {list(r.dupSku, 'Samma artikelnummer flera gånger')}
                  </>
                )}
                {c.key === 'ean' && list(r.noEan, 'Saknar streckkod')}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <div className="admin-grid two">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Uppgifter från DSV</h2>
              <p>Be DSV om uppgifter till Ongoings Goods Owner REST API. Lösenordet sparas på servern och visas aldrig igen.</p>
            </div>
          </div>
          <form className="admin-panel-body redirect-form" onSubmit={save}>
            <label className="admin-field">
              API-adress
              <input className="admin-control" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.ongoingsystems.se/namn" data-testid="input-dsv-url" />
            </label>
            <label className="admin-field">
              Användarnamn
              <input className="admin-control" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="off" data-testid="input-dsv-user" />
            </label>
            <label className="admin-field">
              Lösenord
              <input className="admin-control" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={info.hasPassword ? 'Sparat ✓ (skriv ett nytt för att byta)' : ''} autoComplete="new-password" data-testid="input-dsv-password" />
            </label>
            <label className="admin-field">
              Varuägar-ID (goodsOwnerId)
              <input className="admin-control" inputMode="numeric" value={form.goodsOwnerId} onChange={(e) => setForm({ ...form, goodsOwnerId: e.target.value.replace(/\D/g, '') })} placeholder="T.ex. 123" data-testid="input-dsv-owner" />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn">
                Spara
              </button>
              <button type="button" className="admin-btn primary" onClick={() => void runTest()} disabled={testing} data-testid="button-dsv-test">
                {testing ? 'Testar …' : 'Spara och testa anslutningen'}
              </button>
            </div>
            {(test ?? info.lastTest) && (
              <p className={`redirect-result ${(test ?? info.lastTest)!.ok ? 'good' : 'bad'}`} data-testid="text-dsv-test">
                {(test ?? info.lastTest)!.ok ? '✓ ' : '✗ '}
                {(test ?? info.lastTest)!.message}
                {!test && info.lastTest && <span className="admin-muted"> · testat {new Date(info.lastTest.at).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' })}</span>}
              </p>
            )}
          </form>
        </section>

        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Det här behöver du fråga DSV om</h2>
            </div>
          </div>
          <div className="admin-panel-body">
            <ol className="dsv-ask">
              <li>Att ni får använda Ongoings <strong>Goods Owner REST API</strong>.</li>
              <li>
                <strong>API-adress, användarnamn, lösenord och varuägar-ID</strong>.
              </li>
              <li>En <strong>testmiljö</strong>, om de har en, så att vi kan prova utan riktiga ordrar.</li>
              <li>
                <strong>Koder för fraktbolag och tjänst</strong> för varje fraktsätt (fylls i nedan).
              </li>
              <li>Om de vill ha <strong>inleveranser aviserade</strong> i förväg, och hur <strong>returer</strong> ska hanteras.</li>
            </ol>
            <p className="admin-muted">
              När kopplingen är på: produkter skickas till DSV, saldot hämtas från DSV, betalda ordrar skickas dit automatiskt, och spårningsnumret kommer tillbaka så att kunden får skickad-mejlet.
            </p>
          </div>
        </section>
      </div>

      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <h2>Koder för fraktsätt</h2>
            <p>Ongoing behöver veta vilket fraktbolag och vilken tjänst varje order ska skickas med. Koderna får du av DSV.</p>
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-dsv-shipping">
            <thead>
              <tr>
                <th scope="col">Fraktsätt i kassan</th>
                <th scope="col">Fraktbolag</th>
                <th scope="col">Kod för fraktbolag</th>
                <th scope="col">Kod för tjänst</th>
              </tr>
            </thead>
            <tbody>
              {r.shipping.map((m) => (
                <tr key={m.id}>
                  <td>
                    <strong>{m.name}</strong>
                  </td>
                  <td>
                    {m.carrier || (
                      <button type="button" className="pf-link" onClick={() => go('/admin/installningar/frakt')}>
                        Välj under Frakt
                      </button>
                    )}
                  </td>
                  <td>
                    <input className="admin-control" value={codes[m.id]?.transporterCode ?? ''} onChange={(e) => setCodes({ ...codes, [m.id]: { ...codes[m.id], transporterCode: e.target.value } })} placeholder="T.ex. PLAB" aria-label={`Kod för fraktbolag, ${m.name}`} data-testid={`input-dsv-transporter-${m.id}`} />
                  </td>
                  <td>
                    <input className="admin-control" value={codes[m.id]?.serviceCode ?? ''} onChange={(e) => setCodes({ ...codes, [m.id]: { ...codes[m.id], serviceCode: e.target.value } })} placeholder="T.ex. P19" aria-label={`Kod för tjänst, ${m.name}`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="admin-panel-body">
          <button type="button" className="admin-btn" onClick={() => void save()}>
            Spara koderna
          </button>
        </div>
      </section>
    </>
  );
}
