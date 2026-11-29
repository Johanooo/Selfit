import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PageHeading, rowLink } from './adminUi';

/**
 * Admin → Försäljning → Ordrar och Kunder. Riktiga ordrar från kassan.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

type State = 'to_ship' | 'unpaid' | 'shipped' | 'cancelled';
interface OrderRow {
  id: string;
  number: string;
  createdAt: string;
  email: string;
  name: string;
  total: number;
  items: number;
  state: State;
  paymentStatus: string;
  shippingMethod: string | null;
  paymentProvider: string | null;
}

const STATE: Record<State, { label: string; tone: string }> = {
  to_ship: { label: 'Att skicka', tone: 'warn' },
  unpaid: { label: 'Väntar på betalning', tone: '' },
  shipped: { label: 'Skickad', tone: 'good' },
  cancelled: { label: 'Avbruten', tone: 'bad' },
};
const PAYMENT: Record<string, string> = { pending: 'Inte betald', captured: 'Betald', refunded: 'Återbetald', cancelled: 'Avbruten', authorized: 'Godkänd', partially_refunded: 'Delvis återbetald', not_required: 'Ingen betalning' };
const EVENT: Record<string, string> = { created: 'Order lagd', paid: 'Betald', shipped: 'Skickad', cancelled: 'Avbruten', note: 'Anteckning', email: 'Mejl' };
const EMAIL_NAME: Record<string, string> = { order_confirmation: 'orderbekräftelse', order_shipped: 'skickad-mejl', order_cancelled: 'avbruten-mejl' };

const kr = (n: number) => `${new Intl.NumberFormat('sv-SE', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n)} kr`;
const ore = (n: number) => kr(n / 100);
const when = (iso: string) => new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });

function StatusBadge({ state }: { state: State }) {
  return <span className={`admin-status ${STATE[state].tone}`}>{STATE[state].label}</span>;
}

// ---------------------------------------------------------------- Lista

export function OrdersListView({ go }: { go: (path: string) => void }) {
  const [rows, setRows] = useState<OrderRow[] | null>(null);
  const [error, setError] = useState('');
  const wanted = new URLSearchParams(window.location.search).get('flik') as State | 'all' | null;
  const [tab, setTab] = useState<'all' | State>(wanted ?? 'to_ship');
  const [q, setQ] = useState('');

  useEffect(() => {
    call<OrderRow[]>('GET', '/admin/orders')
      .then((r) => {
        setRows(r);
        // Finns inget att skicka: visa alla i stället för en tom lista.
        if (!wanted && !r.some((o) => o.state === 'to_ship')) setTab('all');
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.state] = (c[r.state] ?? 0) + 1;
    return c;
  }, [rows]);
  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => (tab === 'all' || r.state === tab) && (!term || `${r.number} ${r.email} ${r.name}`.toLowerCase().includes(term)));

  return (
    <>
      <PageHeading kicker="Försäljning" title="Ordrar" description="Beställningar från kassan. Markera som skickad när paketet har lämnats, så dras varorna från saldot." />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      <section className="admin-panel">
        <div className="orders-toolbar">
          <div className="dc-tabs" role="tablist" aria-label="Filtrera ordrar">
            {(['to_ship', 'unpaid', 'shipped', 'cancelled', 'all'] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)} data-testid={`tab-orders-${t}`}>
                {t === 'all' ? 'Alla' : STATE[t].label} <span>{counts[t] ?? 0}</span>
              </button>
            ))}
          </div>
          <input className="admin-control" type="search" placeholder="Sök ordernummer, namn eller e-post" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök ordrar" data-testid="input-search-orders" />
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-orders">
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Kund</th>
                <th scope="col">Varor</th>
                <th scope="col">Summa</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows === null ? (
                <tr>
                  <td colSpan={5}>Laddar …</td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={5} className="admin-muted">
                    {rows.length === 0 ? 'Inga ordrar än. De dyker upp här när någon handlar i butiken.' : 'Inga ordrar matchar.'}
                  </td>
                </tr>
              ) : (
                shown.map((o) => (
                  <tr key={o.id} {...rowLink(() => go(`/admin/order/${o.id}`), `Öppna order ${o.number}`)} data-testid={`row-order-${o.number}`}>
                    <td>
                      <strong>{o.number}</strong>
                      <div className="admin-muted">{when(o.createdAt)}</div>
                    </td>
                    <td>
                      {o.name}
                      <div className="admin-muted">{o.email}</div>
                    </td>
                    <td>{o.items} st</td>
                    <td>
                      {kr(o.total)}
                      {o.paymentProvider === 'test' && <div className="admin-muted">Testbetalning</div>}
                    </td>
                    <td>
                      <StatusBadge state={o.state} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- En order

interface Detail {
  order: {
    id: string;
    number: string;
    createdAt: string;
    email: string;
    phone: string | null;
    shippingAddress: { name: string; street: string; postalCode: string; city: string } | null;
    shippingMethodName: string | null;
    paymentStatus: string;
    paymentProvider: string | null;
    paymentProviderRef: string | null;
    fulfillmentStatus: string;
    state: State;
    discountCode: string | null;
    discountLabel: string | null;
    subtotalOre: number;
    discountOre: number;
    depositOre: number;
    shippingOre: number;
    vatOre: number;
    totalOre: number;
    paidAt: string | null;
    shippedAt: string | null;
    carrier: string | null;
    trackingNumber: string | null;
    customerId: string | null;
  };
  lines: { id: string; sku: string; name: string; quantity: number; unitPriceOre: number; discountOre: number; depositOre: number; lineTotalOre: number; vatRateBp: number }[];
  events: { id: string; type: string; data: Record<string, unknown> | null; actor: string; createdAt: string }[];
  customer: { id: string; name: string | null } | null;
}

const CARRIERS = ['PostNord', 'DHL', 'Bring', 'Instabox', 'Budbee', 'Annat'];

export function OrderDetailView({ id, go, onTitleChange }: { id: string; go: (path: string) => void; onTitleChange?: (t: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [ship, setShip] = useState({ carrier: 'PostNord', trackingNumber: '' });
  const [cancelReason, setCancelReason] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    call<Detail>('GET', `/admin/orders/${id}`)
      .then((x) => {
        setD(x);
        onTitleChange?.(x.order.number);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!d) return <p>{error || 'Laddar …'}</p>;
  const o = d.order;
  const a = o.shippingAddress;

  const doShip = (e: FormEvent) => {
    e.preventDefault();
    void act(() => call('POST', `/admin/orders/${id}/ship`, ship), 'Ordern är markerad som skickad och varorna är dragna från saldot. Kunden får ett mejl.').then(() => window.setTimeout(() => void load(), 2500));
  };
  const doCancel = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const r = await call<{ refunded: boolean }>('POST', `/admin/orders/${id}/cancel`, { reason: cancelReason });
      setShowCancel(false);
      return r;
    }, o.paymentStatus === 'captured' ? 'Ordern är avbruten och återbetald (test). Varorna är släppta. Kunden får ett mejl.' : 'Ordern är avbruten. Varorna är släppta.').then(() => window.setTimeout(() => void load(), 2500));
  };
  const resend = (kind: string, label: string) => void act(() => call('POST', `/admin/orders/${id}/email`, { kind }), `${label} är skickad igen till ${o.email}.`);
  const emailButtons = [
    o.paidAt && { kind: 'order_confirmation', label: 'Orderbekräftelsen' },
    o.shippedAt && { kind: 'order_shipped', label: 'Skickad-mejlet' },
    o.paymentStatus === 'refunded' && { kind: 'order_cancelled', label: 'Avbruten-mejlet' },
  ].filter(Boolean) as { kind: string; label: string }[];
  const doNote = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await call('POST', `/admin/orders/${id}/note`, { text: note });
      setNote('');
    }, 'Anteckningen är sparad.');
  };

  return (
    <>
      <PageHeading
        kicker="Försäljning · Order"
        title={o.number}
        badge={
          <span className="orders-badges">
            <StatusBadge state={o.state} />
            <span className={`admin-status ${o.paymentStatus === 'captured' ? 'good' : o.paymentStatus === 'pending' ? '' : 'bad'}`}>
              {PAYMENT[o.paymentStatus] ?? o.paymentStatus}
              {o.paymentProvider === 'test' ? ' (test)' : ''}
            </span>
          </span>
        }
        description={`Lagd ${when(o.createdAt)}${o.shippingMethodName ? ` · ${o.shippingMethodName}` : ''}`}
        actions={
          <button type="button" className="admin-btn" onClick={() => go('/admin/order')}>
            ← Alla ordrar
          </button>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-order">{msg}</div>}

      <div className="orders-grid">
        <div className="orders-main">
          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Varor</h2>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Vara</th>
                    <th scope="col">Antal</th>
                    <th scope="col">Pris</th>
                    <th scope="col">Summa</th>
                  </tr>
                </thead>
                <tbody>
                  {d.lines.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <strong>{l.name}</strong>
                        <div className="admin-muted">
                          {l.sku} · moms {l.vatRateBp / 100} %{l.depositOre ? ` · pant ${ore(l.depositOre)}` : ''}
                        </div>
                      </td>
                      <td>{l.quantity}</td>
                      <td>{ore(l.unitPriceOre)}</td>
                      <td>
                        {ore(l.lineTotalOre)}
                        {l.discountOre > 0 && <div className="admin-muted">−{ore(l.discountOre)} rabatt</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="orders-totals">
              <div>
                <dt>Varor</dt>
                <dd>{ore(o.subtotalOre)}</dd>
              </div>
              {o.discountOre > 0 && (
                <div>
                  <dt>Rabatt{o.discountLabel ? ` (${o.discountLabel})` : ''}</dt>
                  <dd>−{ore(o.discountOre)}</dd>
                </div>
              )}
              {o.depositOre > 0 && (
                <div>
                  <dt>Pant</dt>
                  <dd>{ore(o.depositOre)}</dd>
                </div>
              )}
              <div>
                <dt>Frakt</dt>
                <dd>{o.shippingOre ? ore(o.shippingOre) : 'Fri'}</dd>
              </div>
              <div className="orders-total">
                <dt>Totalt</dt>
                <dd data-testid="text-order-total">{ore(o.totalOre)}</dd>
              </div>
              <div className="admin-muted">
                <dt>Varav moms</dt>
                <dd>{ore(o.vatOre)}</dd>
              </div>
            </dl>
          </section>

          {o.state === 'to_ship' && (
            <section className="admin-panel">
              <div className="admin-panel-head">
                <div>
                  <h2>Skicka</h2>
                  <p>När paketet är lämnat: fyll i spårningsnumret och markera ordern som skickad. Varorna dras då från saldot.</p>
                </div>
              </div>
              <form className="orders-form" onSubmit={doShip}>
                <label className="admin-field">
                  Fraktbolag
                  <select className="admin-control" value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })}>
                    {CARRIERS.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className="admin-field">
                  Spårningsnummer
                  <input className="admin-control" value={ship.trackingNumber} onChange={(e) => setShip({ ...ship, trackingNumber: e.target.value })} placeholder="T.ex. 00370712345678901" data-testid="input-tracking" />
                </label>
                <button type="submit" className="admin-btn primary" disabled={busy} data-testid="button-ship-order">
                  Markera som skickad
                </button>
              </form>
            </section>
          )}

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Historik</h2>
              </div>
            </div>
            <ol className="orders-timeline" data-testid="list-order-events">
              {d.events
                .slice()
                .reverse()
                .map((e) => (
                  <li key={e.id}>
                    <strong>{e.type === 'email' ? `Mejl: ${EMAIL_NAME[String(e.data?.kind)] ?? String(e.data?.kind ?? '')}` : (EVENT[e.type] ?? e.type)}</strong>
                    {e.type === 'shipped' && e.data?.trackingNumber ? ` · ${String(e.data.carrier ?? '')} ${String(e.data.trackingNumber)}` : ''}
                    {e.type === 'cancelled' && e.data?.reason ? ` · ${String(e.data.reason)}` : ''}
                    {e.type === 'note' && <p>{String(e.data?.text ?? '')}</p>}
                    {e.type === 'email' && (
                      <>
                        {e.data?.status === 'sent' ? (
                          <p className="orders-email good">Skickat till {String(e.data?.to ?? '')}</p>
                        ) : e.data?.status === 'skipped' ? (
                          <p className="orders-email warn">Inte skickat: mejl är inte inställt än (Inställningar → Mejl).</p>
                        ) : (
                          <p className="orders-email bad">Misslyckades: {String(e.data?.error ?? 'okänt fel')}</p>
                        )}
                      </>
                    )}
                    <span className="admin-muted">
                      {when(e.createdAt)} · {e.actor}
                    </span>
                  </li>
                ))}
            </ol>
            <form className="orders-note" onSubmit={doNote}>
              <input className="admin-control" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Skriv en intern anteckning (syns inte för kunden)" aria-label="Anteckning" />
              <button type="submit" className="admin-btn" disabled={!note.trim() || busy}>
                Spara
              </button>
            </form>
          </section>
        </div>

        <aside className="orders-side">
          <section className="admin-panel orders-card">
            <h2>Kund</h2>
            <p>
              {d.customer ? (
                <button type="button" className="pf-link" onClick={() => go(`/admin/kunder/${d.customer!.id}`)}>
                  {a?.name || d.customer.name || o.email}
                </button>
              ) : (
                a?.name
              )}
            </p>
            <p>
              <a href={`mailto:${o.email}`}>{o.email}</a>
              {o.phone && (
                <>
                  <br />
                  <a href={`tel:${o.phone.replace(/\s/g, '')}`}>{o.phone}</a>
                </>
              )}
            </p>
          </section>
          {a && (
            <section className="admin-panel orders-card">
              <h2>Leveransadress</h2>
              <p>
                {a.name}
                <br />
                {a.street}
                <br />
                {a.postalCode} {a.city}
              </p>
              {o.trackingNumber && (
                <p>
                  <strong>Spårning:</strong> {o.carrier} {o.trackingNumber}
                </p>
              )}
            </section>
          )}
          {emailButtons.length > 0 && (
            <section className="admin-panel orders-card" data-testid="card-order-emails">
              <h2>Mejl till kunden</h2>
              <p className="admin-muted">Fick kunden inte mejlet? Skicka det igen.</p>
              <div className="orders-email-buttons">
                {emailButtons.map((b) => (
                  <button key={b.kind} type="button" className="admin-btn small" disabled={busy} onClick={() => resend(b.kind, b.label)} data-testid={`button-resend-${b.kind}`}>
                    Skicka {b.label.toLowerCase()} igen
                  </button>
                ))}
              </div>
            </section>
          )}
          <section className="admin-panel orders-card">
            <h2>Betalning</h2>
            <p>
              {PAYMENT[o.paymentStatus] ?? o.paymentStatus}
              {o.paidAt ? ` ${when(o.paidAt)}` : ''}
            </p>
            {o.paymentProvider === 'test' && <p className="admin-muted">Testbetalning, inga pengar har dragits.</p>}
            {o.discountCode && <p className="admin-muted">Rabattkod: {o.discountCode}</p>}
          </section>
          {(o.state === 'to_ship' || o.state === 'unpaid') && (
            <section className="admin-panel orders-card">
              <h2>Avbryt order</h2>
              {showCancel ? (
                <form className="orders-form" onSubmit={doCancel}>
                  <label className="admin-field">
                    Varför avbryts ordern?
                    <input className="admin-control" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="T.ex. Kunden ångrade sig" required data-testid="input-cancel-reason" />
                  </label>
                  <p className="admin-muted">{o.paymentStatus === 'captured' ? 'Kunden får pengarna tillbaka (test) och varorna släpps.' : 'Varorna släpps.'}</p>
                  <div className="admin-actions">
                    <button type="submit" className="admin-btn danger" disabled={busy} data-testid="button-confirm-cancel">
                      Avbryt ordern
                    </button>
                    <button type="button" className="admin-btn" onClick={() => setShowCancel(false)}>
                      Tillbaka
                    </button>
                  </div>
                </form>
              ) : (
                <button type="button" className="admin-btn small danger" onClick={() => setShowCancel(true)} data-testid="button-cancel-order">
                  Avbryt ordern …
                </button>
              )}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Kunder

interface CustomerRow {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  newsletter: boolean;
  createdAt: string;
  orders: number;
  spent: number;
  lastOrder: string | null;
}

export function CustomersListView({ go }: { go: (path: string) => void }) {
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    call<CustomerRow[]>('GET', '/admin/customers')
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, []);
  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !term || `${r.name ?? ''} ${r.email} ${r.phone ?? ''}`.toLowerCase().includes(term));
  return (
    <>
      <PageHeading kicker="Försäljning" title="Kunder" description="Alla som har handlat. Köp med samma e-postadress samlas på samma kund." />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      <section className="admin-panel">
        <div className="orders-toolbar">
          <input className="admin-control" type="search" placeholder="Sök namn, e-post eller telefon" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök kunder" />
          <span className="admin-muted">{rows ? `${shown.length} kunder` : ''}</span>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-customers">
            <thead>
              <tr>
                <th scope="col">Kund</th>
                <th scope="col">Ordrar</th>
                <th scope="col">Köpt för</th>
                <th scope="col">Senaste köp</th>
                <th scope="col">Nyhetsbrev</th>
              </tr>
            </thead>
            <tbody>
              {rows === null ? (
                <tr>
                  <td colSpan={5}>Laddar …</td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={5} className="admin-muted">
                    {rows.length === 0 ? 'Inga kunder än. Kunder skapas när någon handlar.' : 'Ingen kund matchar.'}
                  </td>
                </tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.id} {...rowLink(() => go(`/admin/kunder/${r.id}`), `Öppna ${r.name ?? r.email}`)}>
                    <td>
                      <strong>{r.name || r.email}</strong>
                      <div className="admin-muted">{r.email}</div>
                    </td>
                    <td>{r.orders}</td>
                    <td>{kr(r.spent)}</td>
                    <td className="admin-muted">{r.lastOrder ? when(r.lastOrder) : '–'}</td>
                    <td>{r.newsletter ? <span className="admin-status good">Ja</span> : <span className="admin-muted">Nej</span>}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function CustomerDetailView2({ id, go }: { id: string; go: (path: string) => void }) {
  const [d, setD] = useState<{ customer: CustomerRow & { phone: string | null }; orders: OrderRow[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    call<{ customer: CustomerRow; orders: OrderRow[] }>('GET', `/admin/customers/${id}`)
      .then(setD)
      .catch((e: Error) => setError(e.message));
  }, [id]);
  if (!d) return <p>{error || 'Laddar …'}</p>;
  const c = d.customer;
  const paid = d.orders.filter((o) => o.paymentStatus === 'captured' || o.state === 'shipped');
  return (
    <>
      <PageHeading
        kicker="Försäljning · Kund"
        title={c.name || c.email}
        description={`Kund sedan ${new Date(c.createdAt).toLocaleDateString('sv-SE')}`}
        actions={
          <button type="button" className="admin-btn" onClick={() => go('/admin/kunder')}>
            ← Alla kunder
          </button>
        }
      />
      <div className="orders-grid">
        <div className="orders-main">
          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Ordrar</h2>
                <p>
                  {paid.length} betalda, sammanlagt {kr(paid.reduce((s, o) => s + o.total, 0))}
                </p>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Order</th>
                    <th scope="col">Summa</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {d.orders.map((o) => (
                    <tr key={o.id} {...rowLink(() => go(`/admin/order/${o.id}`), `Öppna order ${o.number}`)}>
                      <td>
                        <strong>{o.number}</strong>
                        <div className="admin-muted">{when(o.createdAt)}</div>
                      </td>
                      <td>{kr(o.total)}</td>
                      <td>
                        <StatusBadge state={o.state} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
        <aside className="orders-side">
          <section className="admin-panel orders-card">
            <h2>Kontakt</h2>
            <p>
              <a href={`mailto:${c.email}`}>{c.email}</a>
              {c.phone && (
                <>
                  <br />
                  <a href={`tel:${c.phone.replace(/\s/g, '')}`}>{c.phone}</a>
                </>
              )}
            </p>
            <p className="admin-muted">Nyhetsbrev: {c.newsletter ? 'Ja' : 'Nej'}</p>
          </section>
        </aside>
      </div>
    </>
  );
}
