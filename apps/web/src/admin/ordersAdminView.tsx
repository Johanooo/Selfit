import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PageHeading, rowLink } from './adminUi';
import { ORDERS_CHANGED } from './orderAlerts';
import { CARRIERS } from '@/data/shipping';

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
  source: 'web' | 'manual';
}

const STATE: Record<State, { label: string; tone: string }> = {
  to_ship: { label: 'Att skicka', tone: 'warn' },
  unpaid: { label: 'Väntar på betalning', tone: '' },
  shipped: { label: 'Skickad', tone: 'good' },
  cancelled: { label: 'Avbruten', tone: 'bad' },
};
const PAYMENT: Record<string, string> = { pending: 'Inte betald', captured: 'Betald', refunded: 'Återbetald', cancelled: 'Avbruten', authorized: 'Godkänd', partially_refunded: 'Delvis återbetald', not_required: 'Ingen betalning' };
const EVENT: Record<string, string> = { created: 'Order lagd', paid: 'Betald', shipped: 'Skickad', cancelled: 'Avbruten', note: 'Anteckning', email: 'Mejl', returned: 'Retur', return_requested: 'Returanmälan från kunden', return_request_closed: 'Returanmälan stängd', picked: 'Plockad', unpicked: 'Plockning ångrad' };
const EMAIL_NAME: Record<string, string> = { order_confirmation: 'orderbekräftelse', order_shipped: 'skickad-mejl', order_cancelled: 'avbruten-mejl', order_returned: 'returmejl' };
/** "279,50" eller "279.5" kr → öre. Tomt eller fel → null. */
const toOre = (v: string) => {
  const n = Number(v.replace(/\s/g, '').replace(',', '.'));
  return v.trim() && Number.isFinite(n) ? Math.round(n * 100) : null;
};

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
    const load = (first: boolean) =>
      call<OrderRow[]>('GET', '/admin/orders')
        .then((r) => {
          setRows(r);
          // Finns inget att skicka: visa alla i stället för en tom lista.
          if (first && !wanted && !r.some((o) => o.state === 'to_ship')) setTab('all');
        })
        .catch((e: Error) => setError(e.message));
    void load(true);
    // Nya ordrar dyker upp av sig själva (se orderAlerts).
    const reload = () => void load(false);
    window.addEventListener(ORDERS_CHANGED, reload);
    return () => window.removeEventListener(ORDERS_CHANGED, reload);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.state] = (c[r.state] ?? 0) + 1;
    return c;
  }, [rows]);
  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => (tab === 'all' || r.state === tab) && (!term || `${r.number} ${r.email} ${r.name}`.toLowerCase().includes(term)));

  return (
    <>
      <PageHeading
        kicker="Försäljning"
        title="Ordrar"
        description="Beställningar från kassan och ordrar som lagts för hand. Markera som skickad när paketet har lämnats, så dras varorna från saldot."
        actions={
          <button type="button" className="admin-btn primary" onClick={() => go('/admin/order/ny')} data-testid="button-new-order">
            + Ny order
          </button>
        }
      />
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
                      {o.source === 'manual' && <span className="admin-status info order-manual">Manuell</span>}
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
    shippingCarrier: string | null;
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
    refundedOre: number;
    source: 'web' | 'manual';
    manualReason: string | null;
  };
  original: { id: string; number: string } | null;
  paymentUrl: string | null;
  lines: { id: string; sku: string; name: string; label: string; quantity: number; unitPriceOre: number; discountOre: number; depositOre: number; lineTotalOre: number; vatRateBp: number }[];
  events: { id: string; type: string; data: Record<string, unknown> | null; actor: string; createdAt: string }[];
  customer: { id: string; name: string | null } | null;
  returns: {
    canReturn: boolean;
    remainingOre: number;
    shippingLeftOre: number;
    lines: { orderLineId: string; returned: number; returnable: number; unitRefundOre: number }[];
    returns: { id: string; number: string; lines: { orderLineId: string; name: string; quantity: number; refundOre: number; restock: boolean }[]; refundOre: number; shippingRefundOre: number; reason: string; comment: string | null; actor: string; createdAt: string }[];
  };
  returnReasons: string[];
}



export function OrderDetailView({ id, go, onTitleChange }: { id: string; go: (path: string) => void; onTitleChange?: (t: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [ship, setShip] = useState({ carrier: '', trackingNumber: '' });
  const [cancelReason, setCancelReason] = useState('');
  const [showCancel, setShowCancel] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [ret, setRet] = useState<{ open: boolean; qty: Record<string, string>; restock: Record<string, boolean>; shipping: boolean; reason: string; comment: string; custom: boolean; amount: string; notify: boolean }>({ open: false, qty: {}, restock: {}, shipping: false, reason: '', comment: '', custom: false, amount: '', notify: true });
  const [quote, setQuote] = useState<{ goodsOre: number; shippingOre: number; suggestedOre: number } | null>(null);
  const retLines = Object.entries(ret.qty)
    .map(([orderLineId, q]) => ({ orderLineId, quantity: Math.max(0, Math.floor(Number(q) || 0)), restock: ret.restock[orderLineId] ?? true }))
    .filter((l) => l.quantity > 0);
  const retKey = JSON.stringify([retLines, ret.shipping]);
  useEffect(() => {
    if (!ret.open) return;
    let alive = true;
    call<{ goodsOre: number; shippingOre: number; suggestedOre: number }>('POST', `/admin/orders/${id}/returns/quote`, { lines: retLines, refundShipping: ret.shipping })
      .then((q) => alive && setQuote(q))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [retKey, ret.open]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = () =>
    call<Detail>('GET', `/admin/orders/${id}`)
      .then((x) => {
        setD(x);
        // Fraktbolaget följer det fraktsätt kunden valde.
        setShip((s) => (s.carrier ? s : { ...s, carrier: x.order.shippingCarrier ?? '' }));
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
    o.paymentStatus === 'refunded' && o.state === 'cancelled' && { kind: 'order_cancelled', label: 'Avbruten-mejlet' },
    d.returns.returns.length > 0 && { kind: 'order_returned', label: 'Returmejlet' },
  ].filter(Boolean) as { kind: string; label: string }[];
  const amountOre = ret.custom ? toOre(ret.amount) : (quote?.suggestedOre ?? 0);
  const doReturn = (e: FormEvent) => {
    e.preventDefault();
    if (amountOre === null) return setError('Skriv ett belopp i kronor, t.ex. 149 eller 149,50.');
    void act(async () => {
      await call('POST', `/admin/orders/${id}/returns`, { lines: retLines, refundShipping: ret.shipping, amountOre, reason: ret.reason, comment: ret.comment, notify: ret.notify });
      setRet({ open: false, qty: {}, restock: {}, shipping: false, reason: '', comment: '', custom: false, amount: '', notify: true });
      setQuote(null);
    }, `Returen är registrerad. ${ore(amountOre)} betalas tillbaka${o.paymentProvider === 'test' ? ' (test)' : ''}.${retLines.some((l) => l.restock) ? ' Varorna är tillbaka i lagret.' : ''}${ret.notify ? ' Kunden får ett mejl.' : ''}`).then(() => window.setTimeout(() => void load(), 2500));
  };
  const optOf = (lineId: string) => d.returns.lines.find((x) => x.orderLineId === lineId);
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
            <span className={`admin-status ${o.paymentStatus === 'captured' || o.paymentStatus === 'not_required' ? 'good' : o.paymentStatus === 'pending' ? '' : 'bad'}`}>
              {PAYMENT[o.paymentStatus] ?? o.paymentStatus}
              {o.paymentProvider === 'test' ? ' (test)' : ''}
            </span>
            {o.source === 'manual' && <span className="admin-status info">Manuell</span>}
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
                        {l.label && <span className="order-line-variant"> · {l.label}</span>}
                        <div className="admin-muted">
                          {l.sku} · moms {l.vatRateBp / 100} %{l.depositOre ? ` · pant ${ore(l.depositOre)}` : ''}
                        </div>
                      </td>
                      <td>
                        {l.quantity}
                        {(optOf(l.id)?.returned ?? 0) > 0 && <div className="admin-muted">{optOf(l.id)!.returned} returnerad</div>}
                      </td>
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
              {o.refundedOre > 0 && (
                <div className="orders-refunded">
                  <dt>Återbetalt</dt>
                  <dd data-testid="text-order-refunded">−{ore(o.refundedOre)}</dd>
                </div>
              )}
            </dl>
          </section>

          {(d.returns.canReturn || d.returns.returns.length > 0) && (
            <section className="admin-panel" data-testid="panel-returns">
              <div className="admin-panel-head">
                <div>
                  <h2>Retur</h2>
                  <p>När kunden har skickat tillbaka något: välj vad som kom, så betalas pengarna tillbaka. Varor som går att sälja igen läggs tillbaka i lagret.</p>
                </div>
                {d.returns.canReturn && !ret.open && (
                  <button type="button" className="admin-btn" onClick={() => setRet({ ...ret, open: true })} data-testid="button-open-return">
                    Registrera retur …
                  </button>
                )}
              </div>
              {ret.open && (
                <form onSubmit={doReturn} data-testid="form-return">
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th scope="col">Vara</th>
                          <th scope="col">Kom tillbaka</th>
                          <th scope="col">Tillbaka i lager</th>
                          <th scope="col">Betalas tillbaka</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.lines.map((l) => {
                          const opt = optOf(l.id);
                          const left = opt?.returnable ?? 0;
                          const q = Math.min(left, Math.max(0, Math.floor(Number(ret.qty[l.id]) || 0)));
                          return (
                            <tr key={l.id}>
                              <td>
                                <strong>{l.name}</strong>
                        {l.label && <span className="order-line-variant"> · {l.label}</span>}
                                <div className="admin-muted">
                                  {l.sku} · köpt {l.quantity} st{opt?.returned ? `, ${opt.returned} redan returnerad` : ''} · {ore(opt?.unitRefundOre ?? 0)}/st
                                </div>
                              </td>
                              <td>
                                {left > 0 ? (
                                  <span className="return-qty">
                                    <input className="admin-control" type="number" min={0} max={left} value={ret.qty[l.id] ?? ''} placeholder="0" onChange={(e) => setRet({ ...ret, qty: { ...ret.qty, [l.id]: e.target.value } })} aria-label={`Antal tillbaka ${l.name}`} data-testid={`input-return-qty-${l.id}`} />
                                    <span className="admin-muted">av {left}</span>
                                  </span>
                                ) : (
                                  <span className="admin-muted">Allt returnerat</span>
                                )}
                              </td>
                              <td>
                                {left > 0 && (
                                  <label className="admin-check">
                                    <input type="checkbox" checked={ret.restock[l.id] ?? true} onChange={(e) => setRet({ ...ret, restock: { ...ret.restock, [l.id]: e.target.checked } })} data-testid={`check-return-restock-${l.id}`} /> Ja, kan säljas igen
                                  </label>
                                )}
                              </td>
                              <td>{q > 0 ? ore((opt?.unitRefundOre ?? 0) * q) : <span className="admin-muted">–</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="admin-panel-body return-form">
                    {d.returns.shippingLeftOre > 0 && (
                      <label className="admin-check">
                        <input type="checkbox" checked={ret.shipping} onChange={(e) => setRet({ ...ret, shipping: e.target.checked })} data-testid="check-return-shipping" /> Betala tillbaka frakten ({ore(d.returns.shippingLeftOre)})
                      </label>
                    )}
                    <div className="return-fields">
                      <label className="admin-field">
                        Varför returnerar kunden?
                        <select className="admin-control" value={ret.reason} onChange={(e) => setRet({ ...ret, reason: e.target.value })} required data-testid="select-return-reason">
                          <option value="">Välj orsak</option>
                          {d.returnReasons.map((r) => (
                            <option key={r}>{r}</option>
                          ))}
                        </select>
                      </label>
                      <label className="admin-field">
                        Intern kommentar (valfri)
                        <input className="admin-control" value={ret.comment} onChange={(e) => setRet({ ...ret, comment: e.target.value })} maxLength={500} placeholder="T.ex. Burken var oöppnad" />
                      </label>
                    </div>
                    <fieldset className="return-amount">
                      <legend>Belopp att betala tillbaka</legend>
                      <label className="admin-check">
                        <input type="radio" name="return-amount" checked={!ret.custom} onChange={() => setRet({ ...ret, custom: false })} /> Uträknat: <strong data-testid="text-return-suggested">{ore(quote?.suggestedOre ?? 0)}</strong>
                        <span className="admin-muted">
                          {' '}
                          (varor {ore(quote?.goodsOre ?? 0)}
                          {quote?.shippingOre ? ` + frakt ${ore(quote.shippingOre)}` : ''})
                        </span>
                      </label>
                      <label className="admin-check">
                        <input type="radio" name="return-amount" checked={ret.custom} onChange={() => setRet({ ...ret, custom: true, amount: ret.amount || String((quote?.suggestedOre ?? 0) / 100).replace('.', ',') })} data-testid="radio-return-custom" /> Annat belopp
                        {ret.custom && <input className="admin-control return-amount-input" inputMode="decimal" value={ret.amount} onChange={(e) => setRet({ ...ret, amount: e.target.value })} aria-label="Belopp i kronor" data-testid="input-return-amount" />}
                        {ret.custom && <span className="admin-muted">kr</span>}
                      </label>
                      <p className="admin-muted">Högst {ore(d.returns.remainingOre)} kan betalas tillbaka på ordern. Du kan också betala tillbaka utan att någon vara kommit tillbaka, t.ex. som kompensation.</p>
                    </fieldset>
                    <label className="admin-check">
                      <input type="checkbox" checked={ret.notify} onChange={(e) => setRet({ ...ret, notify: e.target.checked })} /> Skicka returmejl till kunden
                    </label>
                    <div className="admin-actions">
                      <button type="submit" className="admin-btn primary" disabled={busy || amountOre === null || (!retLines.length && !amountOre)} data-testid="button-save-return">
                        Registrera retur{amountOre ? ` och betala tillbaka ${ore(amountOre)}` : ''}
                      </button>
                      <button type="button" className="admin-btn" onClick={() => setRet({ ...ret, open: false })}>
                        Avbryt
                      </button>
                    </div>
                    {o.paymentProvider === 'test' && <p className="admin-muted">Testbetalning: inga riktiga pengar betalas tillbaka.</p>}
                  </div>
                </form>
              )}
              {d.returns.returns.length > 0 && (
                <div className="admin-table-wrap">
                  <table className="admin-table" data-testid="table-order-returns">
                    <thead>
                      <tr>
                        <th scope="col">Retur</th>
                        <th scope="col">Varor</th>
                        <th scope="col">Orsak</th>
                        <th scope="col">Tillbaka</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.returns.returns.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <strong>{r.number}</strong>
                            <div className="admin-muted">
                              {when(r.createdAt)} · {r.actor}
                            </div>
                          </td>
                          <td>
                            {r.lines.length === 0 && <span className="admin-muted">Bara pengar</span>}
                            {r.lines.map((l) => (
                              <div key={l.orderLineId}>
                                {l.quantity} × {l.name} <span className="admin-muted">{l.restock ? '· i lager' : '· inte i lager'}</span>
                              </div>
                            ))}
                            {r.shippingRefundOre > 0 && <div className="admin-muted">Frakt {ore(r.shippingRefundOre)}</div>}
                          </td>
                          <td>
                            {r.reason}
                            {r.comment && <div className="admin-muted">{r.comment}</div>}
                          </td>
                          <td>
                            <strong>{ore(r.refundOre)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {o.state === 'to_ship' && (
            <section className="admin-panel">
              <div className="admin-panel-head">
                <div>
                  <h2>Skicka</h2>
                  <p>
                    Kunden valde <strong>{o.shippingMethodName ?? 'fraktsätt'}</strong>
                    {o.shippingCarrier ? (
                      <>
                        {' '}
                        som skickas med <strong>{o.shippingCarrier}</strong>
                      </>
                    ) : (
                      ' (inget fraktbolag valt under Inställningar → Frakt)'
                    )}
                    . I lagret plockas och skickas ordern under{' '}
                    <button type="button" className="pf-link" onClick={() => go(`/admin/plock-pack/${o.id}`)}>
                      Plock och pack
                    </button>
                    . Här kan du också markera den som skickad.
                  </p>
                </div>
              </div>
              <form className="orders-form" onSubmit={doShip}>
                <label className="admin-field">
                  Fraktbolag
                  <select className="admin-control" value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })}>
                    <option value="">Välj fraktbolag</option>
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
                    {e.type === 'returned' ? ` ${String(e.data?.number ?? '')} · ${Number(e.data?.items ?? 0)} ${Number(e.data?.items ?? 0) === 1 ? 'vara' : 'varor'} · ${ore(Number(e.data?.amountOre ?? 0))} tillbaka · ${String(e.data?.reason ?? '')}` : ''}
                    {e.type === 'note' && <p>{String(e.data?.text ?? '')}</p>}
                    {e.type === 'return_requested' && (
                      <div className="return-request">
                        <p>
                          <strong>{String(e.data?.reason ?? '')}</strong>
                          {e.data?.comment ? ` · ${String(e.data.comment)}` : ''}
                        </p>
                        {Array.isArray(e.data?.photos) && (e.data.photos as string[]).length > 0 && (
                          <div className="return-photos">
                            {(e.data.photos as string[]).map((p) => (
                              <a key={p} href={api(`/admin/return-photos/${p}`)} target="_blank" rel="noopener">
                                <img src={api(`/admin/return-photos/${p}`)} alt="Bild från kunden" />
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {e.type === 'return_request_closed' && e.data?.note ? ` · ${String(e.data.note)}` : ''}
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
          {o.source === 'manual' && (
            <section className="admin-panel orders-card" data-testid="card-manual-order">
              <h2>Manuell order</h2>
              <p>{o.manualReason}</p>
              {d.original && (
                <p>
                  Ersätter{' '}
                  <button type="button" className="pf-link" onClick={() => go(`/admin/order/${d.original!.id}`)}>
                    {d.original.number}
                  </button>
                </p>
              )}
            </section>
          )}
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
            {o.refundedOre > 0 && <p>Återbetalt: {ore(o.refundedOre)}</p>}
            {o.paymentProvider === 'manual' && <p className="admin-muted">Betald utanför butiken{o.paymentProviderRef ? ` (${o.paymentProviderRef})` : ''}. Pengar som ska tillbaka betalas för hand.</p>}
            {o.paymentStatus === 'not_required' && <p className="admin-muted">Kostnadsfri order.</p>}
            {d.paymentUrl && (
              <div className="manual-link" data-testid="order-payment-link">
                <p>Betallänk till kunden (gäller 7 dagar från att ordern lades):</p>
                <input className="admin-control" readOnly value={d.paymentUrl} onFocus={(e) => e.target.select()} aria-label="Betallänk" />
                <button type="button" className="admin-btn small" onClick={() => void navigator.clipboard?.writeText(d.paymentUrl ?? '').then(() => setMsg('Betallänken är kopierad.'))}>
                  Kopiera länken
                </button>
              </div>
            )}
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

// ---------------------------------------------------------------- Returer

interface ReturnRow {
  id: string;
  number: string;
  orderId: string;
  orderNumber: string;
  name: string;
  email: string;
  items: number;
  restocked: number;
  lines: { name: string; quantity: number; restock: boolean }[];
  refund: number;
  reason: string;
  comment: string | null;
  actor: string;
  createdAt: string;
}

interface ReturnRequest {
  id: string;
  orderId: string;
  orderNumber: string;
  name: string;
  email: string;
  reason: string;
  comment: string;
  photos: string[];
  createdAt: string;
}

export function ReturnsListView({ go }: { go: (path: string) => void }) {
  const [rows, setRows] = useState<ReturnRow[] | null>(null);
  const [requests, setRequests] = useState<ReturnRequest[]>([]);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const loadRequests = () =>
    call<ReturnRequest[]>('GET', '/admin/returns/requests')
      .then(setRequests)
      .catch(() => undefined);
  useEffect(() => {
    call<ReturnRow[]>('GET', '/admin/returns')
      .then(setRows)
      .catch((e: Error) => setError(e.message));
    void loadRequests();
  }, []);
  const term = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !term || `${r.number} ${r.orderNumber} ${r.name} ${r.email} ${r.reason}`.toLowerCase().includes(term));
  const total = shown.reduce((n, r) => n + r.refund, 0);
  return (
    <>
      <PageHeading
        kicker="Försäljning"
        title="Returer"
        description="Allt som kunder har skickat tillbaka och det som betalats tillbaka. En retur registreras på ordern: öppna ordern och tryck på Registrera retur."
        actions={
          <button type="button" className="admin-btn" onClick={() => go('/admin/order?flik=shipped')}>
            Skickade ordrar
          </button>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {requests.length > 0 && (
        <section className="admin-panel" data-testid="panel-return-requests">
          <div className="admin-panel-head">
            <div>
              <h2>Anmälda av kunder ({requests.length})</h2>
              <p>Kunder som har anmält en retur i butiken. När varan kommit tillbaka: öppna ordern och registrera returen. Då försvinner den härifrån.</p>
            </div>
          </div>
          <ul className="return-requests">
            {requests.map((r) => (
              <li key={r.id}>
                <div>
                  <button type="button" className="pf-link" onClick={() => go(`/admin/order/${r.orderId}`)}>
                    <strong>{r.orderNumber}</strong>
                  </button>{' '}
                  · {r.name || r.email} · <span className="admin-muted">{when(r.createdAt)}</span>
                  <p>
                    <strong>{r.reason}</strong>
                    {r.comment ? ` · ${r.comment}` : ''}
                  </p>
                  {r.photos.length > 0 && (
                    <div className="return-photos">
                      {r.photos.map((p) => (
                        <a key={p} href={api(`/admin/return-photos/${p}`)} target="_blank" rel="noopener">
                          <img src={api(`/admin/return-photos/${p}`)} alt="Bild från kunden" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
                <div className="return-request-actions">
                  <button type="button" className="admin-btn small primary" onClick={() => go(`/admin/order/${r.orderId}`)}>
                    Öppna ordern
                  </button>
                  <button
                    type="button"
                    className="admin-btn small"
                    onClick={async () => {
                      await call('POST', `/admin/returns/requests/${r.orderId}/close`, { note: 'Löst utan retur' });
                      await loadRequests();
                    }}
                  >
                    Stäng utan retur
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="admin-panel">
        <div className="orders-toolbar">
          <input className="admin-control" type="search" placeholder="Sök retur, order, kund eller orsak" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök returer" data-testid="input-search-returns" />
          <span className="admin-muted">{rows ? `${shown.length} ${shown.length === 1 ? 'retur' : 'returer'} · ${kr(total)} tillbaka` : ''}</span>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-returns">
            <thead>
              <tr>
                <th scope="col">Retur</th>
                <th scope="col">Kund</th>
                <th scope="col">Varor</th>
                <th scope="col">Orsak</th>
                <th scope="col">Tillbaka</th>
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
                    {rows.length === 0 ? 'Inga returer än. Öppna en skickad order och tryck på Registrera retur när kunden skickat tillbaka något.' : 'Ingen retur matchar.'}
                  </td>
                </tr>
              ) : (
                shown.map((r) => (
                  <tr key={r.id} {...rowLink(() => go(`/admin/order/${r.orderId}`), `Öppna order ${r.orderNumber}`)} data-testid={`row-return-${r.id}`}>
                    <td>
                      <strong>{r.number}</strong>
                      <div className="admin-muted">
                        {when(r.createdAt)} · {r.actor}
                      </div>
                    </td>
                    <td>
                      {r.name || r.email}
                      <div className="admin-muted">{r.email}</div>
                    </td>
                    <td>
                      {r.lines.length === 0 ? (
                        <span className="admin-muted">Bara pengar</span>
                      ) : (
                        r.lines.map((l, i) => (
                          <div key={i}>
                            {l.quantity} × {l.name}
                          </div>
                        ))
                      )}
                      {r.items > 0 && <div className="admin-muted">{r.restocked === r.items ? 'Tillbaka i lager' : r.restocked ? `${r.restocked} av ${r.items} tillbaka i lager` : 'Inte tillbaka i lager'}</div>}
                    </td>
                    <td>
                      {r.reason}
                      {r.comment && <div className="admin-muted">{r.comment}</div>}
                    </td>
                    <td>
                      <strong>{kr(r.refund)}</strong>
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
