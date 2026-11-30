import { useEffect, useState, type FormEvent } from 'react';
import { PageHeading } from './adminUi';
import { VariantSearch, type VariantOption } from './stockViews';

/**
 * Admin → Ordrar → Ny order: en order som läggs för hand (telefon, företag, ersättning, gåva).
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface VariantRow {
  variantId: string;
  sku: string;
  ean: string;
  product: string;
  label: string;
  priceOre: number | null;
  available: number;
}
interface Quote {
  lines: { variantId: string; quantity: number; unitPriceOre: number; catalogPriceOre: number; lineTotalOre: number; depositOre: number; available: number }[];
  shippingMethodId: string;
  goodsOre: number;
  discountOre: number;
  depositOre: number;
  shippingOre: number;
  standardShippingOre: number;
  vatOre: number;
  totalOre: number;
}
type Payment = 'paid' | 'link' | 'free';

const kr = (ore: number) => `${new Intl.NumberFormat('sv-SE', { minimumFractionDigits: ore % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(ore / 100)} kr`;
/** "149" eller "149,50" → öre. Tomt → null. Fel → NaN. */
const toOre = (v: string) => {
  if (!v.trim()) return null;
  const n = Number(v.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : Number.NaN;
};
const PAYMENTS: { id: Payment; label: string; help: string }[] = [
  { id: 'paid', label: 'Redan betald', help: 'Kunden har betalat på annat sätt, t.ex. Swish eller faktura.' },
  { id: 'link', label: 'Skicka betallänk', help: 'Du får en länk att skicka till kunden. Ordern väntar på betalning i 7 dagar.' },
  { id: 'free', label: 'Kostnadsfri', help: 'T.ex. ersättning för en trasig vara eller en gåva. Allt blir 0 kr.' },
];
const emptyCustomer = { email: '', firstName: '', lastName: '', phone: '', address: '', zip: '', city: '' };

export function ManualOrderView({ go }: { go: (path: string) => void }) {
  const [variants, setVariants] = useState<VariantRow[]>([]);
  const [methods, setMethods] = useState<{ id: string; name: string }[]>([]);
  const [customer, setCustomer] = useState(emptyCustomer);
  const [lines, setLines] = useState<{ variantId: string; quantity: string; price: string }[]>([{ variantId: '', quantity: '1', price: '' }]);
  const [discount, setDiscount] = useState<{ type: 'amount' | 'percent'; value: string }>({ type: 'amount', value: '' });
  const [shippingMethodId, setShippingMethodId] = useState('');
  const [shipping, setShipping] = useState('');
  const [payment, setPayment] = useState<Payment>('paid');
  const [paymentNote, setPaymentNote] = useState('');
  const [reason, setReason] = useState('');
  const [original, setOriginal] = useState(() => new URLSearchParams(window.location.search).get('ersatter') ?? '');
  const [notify, setNotify] = useState(true);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; number: string; paymentUrl: string | null } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    call<VariantRow[]>('GET', '/admin/orders/manual/variants')
      .then(setVariants)
      .catch((e: Error) => setError(e.message));
    call<{ id: string; name: string }[]>('GET', '/shipping-methods')
      .then((m) => {
        setMethods(m);
        setShippingMethodId((v) => v || m[0]?.id || '');
      })
      .catch(() => undefined);
  }, []);

  const options: VariantOption[] = variants.map((v) => ({ ...v, onHand: v.available }));
  const filled = lines.filter((l) => l.variantId && Number(l.quantity) > 0);
  const badPrice = filled.some((l) => Number.isNaN(toOre(l.price)));
  const discountValue = discount.value.trim() ? Number(discount.value.replace(',', '.')) : 0;
  const shippingOre = toOre(shipping);
  const payload = {
    lines: filled.map((l) => ({ variantId: l.variantId, quantity: Math.floor(Number(l.quantity)), unitPriceOre: toOre(l.price) })),
    discount: discountValue > 0 ? { type: discount.type, value: discount.type === 'amount' ? Math.round(discountValue * 100) : discountValue } : null,
    shippingMethodId: shippingMethodId || null,
    shippingOre: shippingOre === null || Number.isNaN(shippingOre) ? null : shippingOre,
    payment,
  };
  const key = JSON.stringify(payload);
  useEffect(() => {
    if (!filled.length || badPrice) {
      setQuote(null);
      return;
    }
    const t = window.setTimeout(() => {
      call<Quote>('POST', '/admin/orders/manual/quote', payload)
        .then((q) => {
          setQuote(q);
          setError('');
        })
        .catch((e: Error) => setError(e.message));
    }, 250);
    return () => window.clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Fyll i kundens senaste uppgifter när e-postadressen är ifylld (bara tomma fält). */
  const lookup = async () => {
    if (!/@/.test(customer.email)) return;
    const found = await call<typeof emptyCustomer | null>('GET', `/admin/orders/manual/customer?email=${encodeURIComponent(customer.email)}`).catch(() => null);
    if (found) setCustomer((c) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v || found[k as keyof typeof found] || ''])) as typeof emptyCustomer);
  };

  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const q = (variantId: string) => quote?.lines.find((l) => l.variantId === variantId);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await call<{ id: string; number: string; paymentUrl: string | null }>('POST', '/admin/orders/manual', { ...payload, customer, reason, paymentNote, originalOrderNumber: original, notify });
      if (r.paymentUrl) setDone(r);
      else go(`/admin/order/${r.id}`);
    } catch (err) {
      setError((err as Error).message);
      window.scrollTo(0, 0);
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <>
        <PageHeading kicker="Försäljning · Order" title={`Order ${done.number} är skapad`} description="Varorna är reserverade. Skicka betallänken till kunden. När kunden har betalat får hen en orderbekräftelse och ordern hamnar under Att skicka." />
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Betallänk</h2>
              <p>Gäller i 7 dagar. Kopiera och skicka med mejl eller sms.</p>
            </div>
          </div>
          <div className="admin-panel-body manual-link">
            <input className="admin-control" readOnly value={done.paymentUrl ?? ''} onFocus={(e) => e.target.select()} aria-label="Betallänk" data-testid="input-payment-link" />
            <div className="admin-actions">
              <button
                type="button"
                className="admin-btn primary"
                onClick={() => {
                  void navigator.clipboard?.writeText(done.paymentUrl ?? '');
                  setCopied(true);
                }}
              >
                {copied ? 'Kopierad ✓' : 'Kopiera länken'}
              </button>
              <button type="button" className="admin-btn" onClick={() => go(`/admin/order/${done.id}`)}>
                Öppna ordern
              </button>
            </div>
          </div>
        </section>
      </>
    );

  return (
    <>
      <PageHeading
        kicker="Försäljning · Order"
        title="Ny order"
        description="Lägg en order för hand, t.ex. en beställning på telefon, till ett företag, eller en ersättning. Moms och pant räknas som i kassan och varorna reserveras."
        actions={
          <button type="button" className="admin-btn" onClick={() => go('/admin/order')}>
            ← Alla ordrar
          </button>
        }
      />
      {error && <div className="admin-inline-message is-error" role="alert" data-testid="error-manual-order">{error}</div>}
      <form className="orders-grid" onSubmit={save}>
        <div className="orders-main">
          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Kund</h2>
                <p>Har kunden handlat förut fylls namn och adress i när du skrivit e-postadressen.</p>
              </div>
            </div>
            <div className="admin-panel-body manual-customer">
              <label className="admin-field span-2">
                E-post
                <input className="admin-control" type="email" required value={customer.email} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} onBlur={() => void lookup()} data-testid="input-manual-email" />
              </label>
              {(
                [
                  ['firstName', 'Förnamn'],
                  ['lastName', 'Efternamn'],
                  ['phone', 'Telefon'],
                  ['address', 'Gatuadress'],
                  ['zip', 'Postnummer'],
                  ['city', 'Ort'],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="admin-field">
                  {label}
                  <input className="admin-control" required value={customer[k]} onChange={(e) => setCustomer({ ...customer, [k]: e.target.value })} data-testid={`input-manual-${k}`} />
                </label>
              ))}
            </div>
          </section>

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Varor</h2>
                <p>Butikens pris (med kampanj) används om du inte skriver ett eget styckpris.</p>
              </div>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table stock-receipt-lines">
                <thead>
                  <tr>
                    <th scope="col">Vara</th>
                    <th scope="col">Antal</th>
                    <th scope="col">Styckpris (kr)</th>
                    <th scope="col">Summa</th>
                    <th scope="col">
                      <span className="sr-only">Ta bort</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const v = variants.find((x) => x.variantId === l.variantId);
                    const ql = q(l.variantId);
                    const qty = Number(l.quantity) || 0;
                    return (
                      <tr key={i}>
                        <td>
                          <VariantSearch options={options} value={l.variantId} index={i} exclude={lines.filter((_, j) => j !== i).map((x) => x.variantId)} onPick={(variantId) => setLine(i, { variantId, price: '' })} />
                          {v && qty > v.available && <div className="stock-zero">Bara {v.available} st i lager.</div>}
                        </td>
                        <td>
                          <input className="admin-control manual-qty" type="number" min={1} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label={`Antal ${i + 1}`} data-testid={`input-manual-qty-${i}`} />
                        </td>
                        <td>
                          <input className="admin-control manual-price" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} placeholder={v?.priceOre != null ? String(v.priceOre / 100).replace('.', ',') : ''} aria-label={`Styckpris ${i + 1}`} data-testid={`input-manual-price-${i}`} />
                          {v?.priceOre != null && l.price.trim() && toOre(l.price) !== v.priceOre && <div className="admin-muted">Butiken: {kr(v.priceOre)}</div>}
                        </td>
                        <td>{ql ? kr(ql.lineTotalOre) : <span className="admin-muted">–</span>}</td>
                        <td>
                          {lines.length > 1 && (
                            <button type="button" className="admin-btn small" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Ta bort rad ${i + 1}`}>
                              ✕
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="admin-panel-body">
              <button type="button" className="admin-btn" onClick={() => setLines([...lines, { variantId: '', quantity: '1', price: '' }])} data-testid="button-manual-add-line">
                + Lägg till vara
              </button>
            </div>
          </section>

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Rabatt och frakt</h2>
              </div>
            </div>
            <div className="admin-panel-body manual-customer">
              <div className="admin-field">
                Rabatt (valfri)
                <div className="manual-discount">
                  <input className="admin-control" inputMode="decimal" value={discount.value} onChange={(e) => setDiscount({ ...discount, value: e.target.value })} placeholder="0" aria-label="Rabatt" disabled={payment === 'free'} data-testid="input-manual-discount" />
                  <div className="dc-seg" role="radiogroup" aria-label="Rabatt i">
                    {(['amount', 'percent'] as const).map((t) => (
                      <button key={t} type="button" role="radio" aria-checked={discount.type === t} className={discount.type === t ? 'is-on' : ''} onClick={() => setDiscount({ ...discount, type: t })}>
                        {t === 'amount' ? 'kr' : '%'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <label className="admin-field">
                Fraktsätt
                <select className="admin-control" value={shippingMethodId} onChange={(e) => setShippingMethodId(e.target.value)} data-testid="select-manual-shipping">
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="admin-field">
                Fraktpris (kr)
                <input className="admin-control" inputMode="decimal" value={shipping} onChange={(e) => setShipping(e.target.value)} placeholder={quote ? String(quote.standardShippingOre / 100).replace('.', ',') : ''} disabled={payment === 'free'} data-testid="input-manual-shipping" />
                <span className="admin-muted">Tomt = fraktsättets vanliga pris.</span>
              </label>
            </div>
          </section>
        </div>

        <aside className="orders-side">
          <section className="admin-panel orders-card">
            <h2>Betalning</h2>
            <div className="manual-payment" role="radiogroup" aria-label="Betalning">
              {PAYMENTS.map((p) => (
                <label key={p.id} className={`manual-payment-option ${payment === p.id ? 'is-on' : ''}`}>
                  <input type="radio" name="payment" checked={payment === p.id} onChange={() => setPayment(p.id)} data-testid={`radio-payment-${p.id}`} />
                  <span>
                    <strong>{p.label}</strong>
                    <span className="admin-muted">{p.help}</span>
                  </span>
                </label>
              ))}
            </div>
            {payment === 'paid' && (
              <label className="admin-field">
                Hur betalade kunden? (valfri)
                <input className="admin-control" value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} placeholder="T.ex. Swish eller Faktura 1042" maxLength={100} data-testid="input-manual-payment-note" />
              </label>
            )}
          </section>

          <section className="admin-panel orders-card">
            <h2>Varför läggs ordern för hand?</h2>
            <label className="admin-field">
              Orsak
              <input className="admin-control" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="T.ex. Beställning på telefon" maxLength={200} data-testid="input-manual-reason" />
            </label>
            <label className="admin-field">
              Ersätter order (valfri)
              <input className="admin-control" value={original} onChange={(e) => setOriginal(e.target.value)} placeholder="T.ex. SF-261130-0001" data-testid="input-manual-original" />
            </label>
          </section>

          <section className="admin-panel orders-card" data-testid="card-manual-summary">
            <h2>Summering</h2>
            {quote ? (
              <dl className="orders-totals manual-totals">
                <div>
                  <dt>Varor</dt>
                  <dd>{kr(quote.goodsOre)}</dd>
                </div>
                {quote.discountOre > 0 && (
                  <div>
                    <dt>Rabatt</dt>
                    <dd>−{kr(quote.discountOre)}</dd>
                  </div>
                )}
                {quote.depositOre > 0 && (
                  <div>
                    <dt>Pant</dt>
                    <dd>{kr(quote.depositOre)}</dd>
                  </div>
                )}
                <div>
                  <dt>Frakt</dt>
                  <dd>{quote.shippingOre ? kr(quote.shippingOre) : 'Fri'}</dd>
                </div>
                <div className="orders-total">
                  <dt>Totalt</dt>
                  <dd data-testid="text-manual-total">{kr(quote.totalOre)}</dd>
                </div>
                <div className="admin-muted">
                  <dt>Varav moms</dt>
                  <dd>{kr(quote.vatOre)}</dd>
                </div>
              </dl>
            ) : (
              <p className="admin-muted">{badPrice ? 'Skriv priset i kronor, t.ex. 149 eller 149,50.' : 'Lägg till varor så räknas ordern ut.'}</p>
            )}
            {payment === 'link' ? (
              <p className="admin-muted">Kunden får en orderbekräftelse när hen har betalat.</p>
            ) : (
              <label className="admin-check">
                <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Skicka orderbekräftelse till kunden
              </label>
            )}
            <button type="submit" className="admin-btn primary manual-submit" disabled={busy || !quote} data-testid="button-create-manual-order">
              {busy ? 'Skapar …' : `Skapa order${quote ? ` (${kr(quote.totalOre)})` : ''}`}
            </button>
          </section>
        </aside>
      </form>
    </>
  );
}
