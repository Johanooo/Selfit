import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { PageHeading, rowLink } from './adminUi';
import { BATCH_STATE_LABEL, SHORT_DATED_DAYS, type BatchState } from '../data/batches';

/**
 * Admin → Lager: Saldo, Inleveranser och Inventering (på riktigt för Eget lager).
 * DSV kopplas på när avtalet finns.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface Warehouse {
  id: string;
  name: string;
  kind: string;
  status: string;
  isDefault: boolean;
}
interface StockRow {
  variantId: string;
  sku: string;
  ean: string;
  product: string;
  label: string;
  onHand: number;
  reserved: number;
  blocked: number;
  available: number;
  reorderPoint: number | null;
  low: boolean;
}
interface StockList {
  warehouse: string;
  warehouses: Warehouse[];
  rows: StockRow[];
}

const when = (iso: string) => new Date(iso).toLocaleString('sv-SE', { dateStyle: 'medium', timeStyle: 'short' });
const name = (r: { product: string; label: string }) => `${r.product}${r.label ? ` · ${r.label}` : ''}`;
const EVENT: Record<string, string> = { sale: 'Försäljning', reservation: 'Reservation', receipt: 'Inleverans', return: 'Retur', adjustment: 'Justering', transfer: 'Flytt', count: 'Inventering', initial: 'Startsaldo' };

function useStock(warehouse?: string) {
  const [data, setData] = useState<StockList | null>(null);
  const [error, setError] = useState('');
  const load = (wh = warehouse) =>
    call<StockList>('GET', `/admin/stock${wh ? `?warehouse=${wh}` : ''}`)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, [warehouse]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, load };
}

function WarehouseSelect({ data, value, onChange }: { data: StockList; value: string; onChange: (id: string) => void }) {
  const w = data.warehouses.find((x) => x.id === value);
  return (
    <label className="admin-field stock-wh">
      Lager
      <select className="admin-control" value={value} onChange={(e) => onChange(e.target.value)} data-testid="select-warehouse">
        {data.warehouses.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {x.status === 'paused' ? ' (inte kopplat än)' : ''}
          </option>
        ))}
      </select>
      {w?.status === 'paused' && <span className="admin-muted">DSV kopplas på när avtalet finns. Saldot här uppdateras då automatiskt.</span>}
    </label>
  );
}

// ---------------------------------------------------------------- Saldo

export function StockListView({ go }: { go: (path: string) => void }) {
  const [wh, setWh] = useState<string>();
  const { data, error } = useStock(wh);
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(() => new URLSearchParams(window.location.search).get('lagt') === '1');
  const term = q.trim().toLowerCase();
  const shown = (data?.rows ?? []).filter((r) => (!onlyLow || r.low) && (!term || matchesSearch(r, term)));
  const lowCount = (data?.rows ?? []).filter((r) => r.low).length;
  const totals = useMemo(() => (data?.rows ?? []).reduce((t, r) => ({ onHand: t.onHand + r.onHand, reserved: t.reserved + r.reserved }), { onHand: 0, reserved: 0 }), [data]);

  return (
    <>
      <PageHeading
        kicker="Lager"
        title="Saldo"
        description="I lager, reserverat för ordrar som inte skickats, och tillgängligt att sälja. Klicka på en rad för historik och justering."
        actions={
          <>
            <button type="button" className="admin-btn" onClick={() => go('/admin/inventering')}>
              Inventera
            </button>
            <button type="button" className="admin-btn primary" onClick={() => go('/admin/inkop')}>
              + Inleverans
            </button>
          </>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {data && (
        <section className="admin-panel">
          <div className="orders-toolbar">
            <WarehouseSelect data={data} value={data.warehouse} onChange={setWh} />
            <input className="admin-control" type="search" placeholder="Sök produkt, SKU eller EAN" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök i saldot" data-testid="input-search-stock" />
            <label className="admin-check">
              <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} data-testid="check-only-low" /> Bara lågt saldo ({lowCount})
            </label>
            <span className="admin-muted">
              {totals.onHand} st i lager · {totals.reserved} reserverade
            </span>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table" data-testid="table-stock">
              <thead>
                <tr>
                  <th scope="col">Vara</th>
                  <th scope="col">I lager</th>
                  <th scope="col">Reserverat</th>
                  <th scope="col">Tillgängligt</th>
                  <th scope="col">Beställningspunkt</th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="admin-muted">
                      {onlyLow ? 'Inget har lågt saldo just nu.' : 'Inga varor matchar.'}
                    </td>
                  </tr>
                ) : (
                  shown.map((r) => (
                    <tr key={r.variantId} {...rowLink(() => go(`/admin/saldo/${r.variantId}`), `Öppna ${name(r)}`)} data-testid={`row-stock-${r.variantId}`}>
                      <td>
                        <strong>{r.product}</strong>
                        <div className="admin-muted">
                          {r.label ? `${r.label} · ` : ''}
                          {r.sku}
                        </div>
                      </td>
                      <td>{r.onHand}</td>
                      <td>{r.reserved || <span className="admin-muted">0</span>}</td>
                      <td>
                        <strong className={r.available === 0 ? 'stock-zero' : undefined}>{r.available}</strong>
                        {r.low && <span className="admin-status warn stock-low">Lågt</span>}
                      </td>
                      <td className="admin-muted">{r.reorderPoint ?? '–'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- En variant

interface StockDetail {
  variant: { id: string; sku: string; product: string; label: string; familyId: string };
  levels: { warehouseId: string; warehouse: string; onHand: number; reserved: number; blocked: number; available: number; reorderPoint: number | null }[];
  ledger: { id: string; eventType: string; change: number; balanceAfter: number; reason: string | null; comment: string | null; actor: string; createdAt: string; warehouse: string; warehouseId: string; referenceId: string | null; orderNumber: string | null }[];
  reasons: Record<string, string>;
  batches: { id: string; code: string; bestBefore: string | null; quantity: number; warehouseId: string; state: BatchState; daysLeft: number | null }[];
}

export function StockDetailView({ id, go, onTitleChange }: { id: string; go: (path: string) => void; onTitleChange?: (t: string) => void }) {
  const [d, setD] = useState<StockDetail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [wh, setWh] = useState('wh_own');
  const [mode, setMode] = useState<'set' | 'change'>('change');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [point, setPoint] = useState('');

  const load = () =>
    call<StockDetail>('GET', `/admin/stock/${id}`)
      .then((x) => {
        setD(x);
        onTitleChange?.(name(x.variant));
        const lvl = x.levels.find((l) => l.warehouseId === wh);
        setPoint(lvl?.reorderPoint === null || lvl?.reorderPoint === undefined ? '' : String(lvl.reorderPoint));
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return <p>{error || 'Laddar …'}</p>;
  const lvl = d.levels.find((l) => l.warehouseId === wh) ?? { onHand: 0, reserved: 0, blocked: 0, available: 0, reorderPoint: null, warehouse: 'Eget lager', warehouseId: wh };
  const n = Number(value);
  const preview = value === '' || Number.isNaN(n) ? null : mode === 'set' ? n : lvl.onHand + n;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const adjust = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await call('POST', '/admin/stock/adjust', { variantId: id, warehouseId: wh, reason, comment, ...(mode === 'set' ? { onHand: n } : { change: n }) });
      setValue('');
      setComment('');
    }, 'Saldot är justerat.');
  };
  const savePoint = (e: FormEvent) => {
    e.preventDefault();
    void run(() => call('PUT', `/admin/stock/${id}/reorder-point`, { warehouseId: wh, reorderPoint: point.trim() === '' ? null : Number(point) }), point.trim() === '' ? 'Varningen för lågt saldo är borttagen.' : `Du varnas när tillgängligt saldo är ${point} eller lägre.`);
  };

  return (
    <>
      <PageHeading
        kicker="Lager · Saldo"
        title={d.variant.product}
        description={`${d.variant.label ? `${d.variant.label} · ` : ''}${d.variant.sku}`}
        actions={
          <>
            <button type="button" className="admin-btn" onClick={() => go(`/admin/produkter/${d.variant.familyId}`)}>
              Öppna produkten
            </button>
            <button type="button" className="admin-btn" onClick={() => go('/admin/saldo')}>
              ← Saldo
            </button>
          </>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-stock">{msg}</div>}

      <div className="stock-stats">
        {[
          ['I lager', lvl.onHand],
          ['Reserverat', lvl.reserved],
          ['Tillgängligt', lvl.available],
        ].map(([label, v]) => (
          <div key={label as string} className="admin-panel stock-stat">
            <span className="admin-muted">{label}</span>
            <strong data-testid={`stat-${String(label).toLowerCase().replace(/\s/g, '-')}`}>{v}</strong>
          </div>
        ))}
        <div className="admin-panel stock-stat">
          <span className="admin-muted">Lager</span>
          <select className="admin-control" value={wh} onChange={(e) => setWh(e.target.value)} aria-label="Lager">
            {(d.levels.length ? d.levels : [{ warehouseId: 'wh_own', warehouse: 'Eget lager' }]).map((l) => (
              <option key={l.warehouseId} value={l.warehouseId}>
                {l.warehouse}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="admin-grid two">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Justera saldo</h2>
              <p>T.ex. när du räknat, eller när något gått sönder. Sparas i historiken med orsak.</p>
            </div>
          </div>
          <form className="users-form" onSubmit={adjust}>
            <div className="dc-seg" role="radiogroup" aria-label="Typ av justering">
              <button type="button" role="radio" aria-checked={mode === 'change'} className={mode === 'change' ? 'is-on' : ''} onClick={() => setMode('change')}>
                Lägg till / dra bort
              </button>
              <button type="button" role="radio" aria-checked={mode === 'set'} className={mode === 'set' ? 'is-on' : ''} onClick={() => setMode('set')}>
                Nytt saldo
              </button>
            </div>
            <label className="admin-field">
              {mode === 'set' ? 'Så många finns i lager nu' : 'Antal (minus för att dra bort, t.ex. -2)'}
              <input className="admin-control" type="number" value={value} onChange={(e) => setValue(e.target.value)} required data-testid="input-adjust-value" />
            </label>
            {preview !== null && (
              <p className="admin-muted">
                I lager: {lvl.onHand} → <strong>{preview}</strong>
              </p>
            )}
            <label className="admin-field">
              Orsak
              <select className="admin-control" value={reason} onChange={(e) => setReason(e.target.value)} required data-testid="select-adjust-reason">
                <option value="">Välj orsak</option>
                {Object.entries(d.reasons).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-field">
              Kommentar (valfri)
              <input className="admin-control" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn primary" data-testid="button-adjust">
                Spara justering
              </button>
            </div>
          </form>
        </section>
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Beställningspunkt</h2>
              <p>Du får en varning i saldolistan när tillgängligt saldo är på eller under det här. Töm fältet för ingen varning.</p>
            </div>
          </div>
          <form className="users-form" onSubmit={savePoint}>
            <label className="admin-field">
              Varna vid (st)
              <input className="admin-control" type="number" min={0} value={point} onChange={(e) => setPoint(e.target.value)} placeholder="T.ex. 10" data-testid="input-reorder-point" />
            </label>
            <div className="admin-actions">
              <button type="submit" className="admin-btn">
                Spara
              </button>
            </div>
          </form>
        </section>
      </div>

      {(() => {
        const bs = d.batches.filter((b) => b.warehouseId === wh);
        const inBatches = bs.reduce((n, b) => n + b.quantity, 0);
        return (
          <section className="admin-panel" data-testid="panel-variant-batches">
            <div className="admin-panel-head">
              <div>
                <h2>Partier</h2>
                <p>Det som går ut först skickas först.{lvl.onHand - inBatches > 0 ? ` ${lvl.onHand - inBatches} st i lager saknar parti.` : ''}</p>
              </div>
              <button type="button" className="admin-btn small" onClick={() => go('/admin/partier')}>
                Alla partier
              </button>
            </div>
            {bs.length === 0 ? (
              <div className="admin-panel-body admin-muted">Inga partier för den här varan. Fyll i parti och bäst före vid nästa inleverans.</div>
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th scope="col">Parti</th>
                      <th scope="col">Bäst före</th>
                      <th scope="col">Antal kvar</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bs.map((b) => (
                      <tr key={b.id} className={b.state === 'expired' ? 'batch-expired' : undefined}>
                        <td>
                          <strong>{b.code}</strong>
                        </td>
                        <td>
                          {b.bestBefore ?? '–'}
                          <div className={b.state === 'expired' ? 'stock-zero' : 'admin-muted'}>{daysText(b.daysLeft)}</div>
                        </td>
                        <td>{b.quantity}</td>
                        <td>
                          <span className={`admin-status ${STATE_TONE[b.state]}`}>{BATCH_STATE_LABEL[b.state]}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })()}

      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <h2>Lagerhistorik</h2>
            <p>Allt som har ändrat saldot, senaste först.</p>
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table" data-testid="table-ledger">
            <thead>
              <tr>
                <th scope="col">När</th>
                <th scope="col">Händelse</th>
                <th scope="col">Ändring</th>
                <th scope="col">Saldo efter</th>
                <th scope="col">Vem</th>
              </tr>
            </thead>
            <tbody>
              {d.ledger.length === 0 ? (
                <tr>
                  <td colSpan={5} className="admin-muted">
                    Ingen historik än.
                  </td>
                </tr>
              ) : (
                d.ledger.map((l) => (
                  <tr key={l.id}>
                    <td className="admin-muted">{when(l.createdAt)}</td>
                    <td>
                      <strong>{EVENT[l.eventType] ?? l.eventType}</strong>
                      <div className="admin-muted">
                        {l.orderNumber && l.referenceId ? (
                          <button type="button" className="pf-link" onClick={() => go(`/admin/order/${l.referenceId}`)}>
                            Order {l.orderNumber}
                          </button>
                        ) : (
                          l.reason
                        )}
                        {l.comment ? ` · ${l.comment}` : ''}
                        {l.warehouseId !== 'wh_own' ? ` · ${l.warehouse}` : ''}
                      </div>
                    </td>
                    <td className={l.change < 0 ? 'stock-minus' : 'stock-plus'}>
                      {l.change > 0 ? '+' : ''}
                      {l.change}
                    </td>
                    <td>{l.balanceAfter}</td>
                    <td className="admin-muted">{l.actor}</td>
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

// ---------------------------------------------------------------- Sök vara

/**
 * Matchar alla ord i sökningen, t.ex. "mango 12". Långa sifferserier (8+ siffror) söks i EAN-koden,
 * annars i namn, smak, storlek och SKU. (Annars skulle "12" träffa EAN-koder som 0735012…)
 */
export function matchesSearch(r: Pick<StockRow, 'product' | 'label' | 'sku' | 'ean'>, query: string) {
  const text = `${r.product} ${r.label} ${r.sku}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => (/^\d{8,}$/.test(w) ? (r.ean ?? '').includes(w) : text.includes(w)));
}

/** Hur bra en träff är: hela ord (t.ex. "12" i "12-pack") före delar av ord. */
function searchScore(r: Pick<StockRow, 'product' | 'label' | 'sku'>, query: string) {
  const words = `${r.product} ${r.label} ${r.sku}`.toLowerCase().split(/[^a-z0-9åäö+]+/);
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .reduce((n, w) => n + (words.includes(w) ? 2 : words.some((x) => x.startsWith(w)) ? 1 : 0), 0);
}

/**
 * Sökfält för att välja en vara. Skriv några ord eller skanna streckkoden (EAN).
 * Piltangenter och Enter väljer. En exakt EAN-träff väljs direkt (streckkodsläsare skickar Enter).
 */
export type VariantOption = Pick<StockRow, 'variantId' | 'sku' | 'ean' | 'product' | 'label' | 'onHand'>;

export function VariantSearch({ options, value, onPick, index, exclude }: { options: VariantOption[]; value: string; onPick: (variantId: string) => void; index: number; exclude: string[] }) {
  const current = options.find((o) => o.variantId === value);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const hits = q.trim()
    ? options
        .filter((o) => matchesSearch(o, q) && !exclude.includes(o.variantId))
        .sort((a, b) => searchScore(b, q) - searchScore(a, q))
        .slice(0, 12)
    : [];
  const pick = (id: string) => {
    onPick(id);
    setQ('');
    setOpen(false);
    setActive(0);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault(); // skicka inte formuläret
      const exact = options.find((o) => o.ean && o.ean === q.trim());
      if (exact) pick(exact.variantId);
      else if (hits[active]) pick(hits[active].variantId);
    } else if (e.key === 'Escape') setOpen(false);
  };
  if (current)
    return (
      <div className="stock-picked">
        <span>
          <strong>{current.product}</strong>
          <span className="admin-muted">
            {current.label ? ` · ${current.label}` : ''} · {current.sku} · i lager nu: {current.onHand}
          </span>
        </span>
        <button type="button" className="pf-link" onClick={() => onPick('')} aria-label={`Byt vara på rad ${index + 1}`}>
          Byt
        </button>
      </div>
    );
  return (
    <div className="stock-search">
      <input
        className="admin-control"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={onKey}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        placeholder="Sök vara, t.ex. mango 12, eller skanna streckkoden"
        aria-label={`Sök vara rad ${index + 1}`}
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls={`stock-hits-${index}`}
        autoComplete="off"
        data-testid={`input-receipt-search-${index}`}
      />
      {open && q.trim() && (
        <ul className="stock-hits" id={`stock-hits-${index}`} role="listbox">
          {hits.length === 0 ? (
            <li className="admin-muted stock-hit-empty">Ingen vara matchar "{q}".</li>
          ) : (
            hits.map((h, i) => (
              <li key={h.variantId}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? 'is-active' : ''}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(h.variantId)}
                  data-testid={`option-receipt-${h.variantId}`}
                >
                  <strong>{h.product}</strong>
                  <span className="admin-muted">
                    {h.label ? `${h.label} · ` : ''}
                    {h.sku} · i lager {h.onHand}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Inleveranser

interface Receipt {
  id: string;
  createdAt: string;
  actor: string;
  reason: string;
  total: number;
  lines: { variantId: string; name: string; quantity: number; batch: string | null }[];
}

export function ReceiptsView({ go }: { go: (path: string) => void }) {
  const [wh, setWh] = useState<string>();
  const { data } = useStock(wh);
  const [list, setList] = useState<Receipt[] | null>(null);
  const [supplier, setSupplier] = useState('');
  const [reference, setReference] = useState('');
  const emptyLine = { variantId: '', quantity: '', batch: '', bestBefore: '' };
  const [lines, setLines] = useState<{ variantId: string; quantity: string; batch: string; bestBefore: string }[]>([emptyLine]);
  const qtyRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const loadList = () =>
    call<Receipt[]>('GET', '/admin/stock-receipts')
      .then(setList)
      .catch(() => setList([]));
  useEffect(() => {
    void loadList();
  }, []);

  const options = data?.rows ?? [];
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const filled = lines.filter((l) => l.variantId && Number(l.quantity) > 0);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const r = await call<{ total: number }>('POST', '/admin/stock/receipts', { warehouseId: data?.warehouse ?? 'wh_own', supplier, reference, lines: filled.map((l) => ({ variantId: l.variantId, quantity: Number(l.quantity), batch: l.batch.trim(), bestBefore: l.bestBefore })) });
      setMsg(`Inleveransen är registrerad: ${r.total} st har lagts till i saldot.`);
      setLines([emptyLine]);
      setSupplier('');
      setReference('');
      await loadList();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <PageHeading kicker="Lager" title="Inleveranser" description="När en leverans kommer från tillverkaren: fyll i vad som kom, så ökar saldot. Skriv gärna partinummer och bäst före (står på burken eller kartongen), så säljs det som går ut först först. Allt sparas i lagerhistoriken." />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-receipt">{msg}</div>}
      {data && (
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Ny inleverans</h2>
            </div>
          </div>
          <form className="users-form" onSubmit={save}>
            <div className="stock-receipt-head">
              <WarehouseSelect data={data} value={data.warehouse} onChange={setWh} />
              <label className="admin-field">
                Leverantör (valfri)
                <input className="admin-control" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="T.ex. tillverkarens namn" />
              </label>
              <label className="admin-field">
                Följesedel eller ordernummer (valfri)
                <input className="admin-control" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="T.ex. PO-1001" />
              </label>
            </div>
            <table className="admin-table stock-receipt-lines">
              <thead>
                <tr>
                  <th scope="col">Vara</th>
                  <th scope="col">Antal som kom</th>
                  <th scope="col">Parti (valfri)</th>
                  <th scope="col">Bäst före (valfri)</th>
                  <th scope="col">
                    <span className="sr-only">Ta bort</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  return (
                    <tr key={i}>
                      <td>
                        <VariantSearch
                          options={options}
                          value={l.variantId}
                          index={i}
                          exclude={[]}
                          onPick={(variantId) => {
                            setLine(i, { variantId });
                            // Hoppa till antalet direkt efter att varan valts.
                            if (variantId) window.setTimeout(() => qtyRefs.current[i]?.focus(), 0);
                          }}
                        />
                      </td>
                      <td>
                        <input
                          ref={(el) => {
                            qtyRefs.current[i] = el;
                          }}
                          className="admin-control"
                          type="number"
                          min={1}
                          value={l.quantity}
                          onChange={(e) => setLine(i, { quantity: e.target.value })}
                          onKeyDown={(e) => {
                            // Enter i antalet: ny rad och tillbaka till sökfältet (snabbt med streckkodsläsare).
                            if (e.key === 'Enter' && i === lines.length - 1 && l.variantId && Number(l.quantity) > 0) {
                              e.preventDefault();
                              setLines([...lines, emptyLine]);
                              window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-testid="input-receipt-search-${i + 1}"]`)?.focus(), 0);
                            }
                          }}
                          aria-label={`Antal ${i + 1}`}
                          data-testid={`input-receipt-qty-${i}`}
                        />
                      </td>
                      <td>
                        <input className="admin-control batch-input" value={l.batch} onChange={(e) => setLine(i, { batch: e.target.value })} placeholder="T.ex. L2611" maxLength={40} aria-label={`Parti ${i + 1}`} data-testid={`input-receipt-batch-${i}`} />
                      </td>
                      <td>
                        <input className="admin-control batch-input" type="date" value={l.bestBefore} onChange={(e) => setLine(i, { bestBefore: e.target.value })} aria-label={`Bäst före ${i + 1}`} data-testid={`input-receipt-date-${i}`} />
                      </td>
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
            <div className="admin-actions">
              <button type="button" className="admin-btn" onClick={() => setLines([...lines, emptyLine])} data-testid="button-receipt-add-line">
                + Lägg till vara
              </button>
              <button type="submit" className="admin-btn primary" disabled={!filled.length} data-testid="button-save-receipt">
                Registrera inleverans ({filled.reduce((s, l) => s + Number(l.quantity), 0)} st)
              </button>
            </div>
          </form>
        </section>
      )}
      <section className="admin-panel">
        <div className="admin-panel-head">
          <div>
            <h2>Tidigare inleveranser</h2>
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">När</th>
                <th scope="col">Inleverans</th>
                <th scope="col">Varor</th>
                <th scope="col">Antal</th>
              </tr>
            </thead>
            <tbody>
              {list === null ? (
                <tr>
                  <td colSpan={4}>Laddar …</td>
                </tr>
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={4} className="admin-muted">
                    Inga inleveranser än.
                  </td>
                </tr>
              ) : (
                list.map((r) => (
                  <tr key={r.id}>
                    <td className="admin-muted">
                      {when(r.createdAt)}
                      <div>{r.actor}</div>
                    </td>
                    <td>{r.reason}</td>
                    <td>
                      {r.lines.map((l) => (
                        <div key={`${l.variantId}-${l.batch ?? ''}`}>
                          <button type="button" className="pf-link" onClick={() => go(`/admin/saldo/${l.variantId}`)}>
                            {l.name}
                          </button>{' '}
                          <span className="admin-muted">
                            +{l.quantity}
                            {l.batch ? ` · ${l.batch}` : ''}
                          </span>
                        </div>
                      ))}
                    </td>
                    <td>
                      <strong>+{r.total}</strong>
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

// ---------------------------------------------------------------- Inventering

export function CountView({ go }: { go: (path: string) => void }) {
  const [wh, setWh] = useState<string>();
  const { data, load } = useStock(wh);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const term = q.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter((r) => !term || matchesSearch(r, term));
  const filled = (data?.rows ?? []).filter((r) => counted[r.variantId] !== undefined && counted[r.variantId] !== '');
  const diffs = filled.filter((r) => Number(counted[r.variantId]) !== r.onHand);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const r = await call<{ counted: number; changed: number; difference: number }>('POST', '/admin/stock/counts', { warehouseId: data?.warehouse ?? 'wh_own', comment, lines: filled.map((x) => ({ variantId: x.variantId, counted: Number(counted[x.variantId]) })) });
      setMsg(`Inventeringen är sparad: ${r.counted} varor räknade, ${r.changed} med skillnad (${r.difference >= 0 ? '+' : ''}${r.difference} st).`);
      setCounted({});
      setComment('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <PageHeading kicker="Lager" title="Inventering" description="Räkna det som finns på hyllan och fyll i antalet. Bara det du fyller i sparas. Skillnader justerar saldot och syns i lagerhistoriken." />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-count">{msg}</div>}
      {data && (
        <form onSubmit={save}>
          <section className="admin-panel">
            <div className="orders-toolbar">
              <WarehouseSelect data={data} value={data.warehouse} onChange={setWh} />
              <input className="admin-control" type="search" placeholder="Sök produkt, SKU eller EAN" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök" />
              <span className="admin-muted">
                {filled.length} räknade · {diffs.length} med skillnad
              </span>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table" data-testid="table-count">
                <thead>
                  <tr>
                    <th scope="col">Vara</th>
                    <th scope="col">Enligt systemet</th>
                    <th scope="col">Räknat</th>
                    <th scope="col">Skillnad</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const v = counted[r.variantId] ?? '';
                    const diff = v === '' ? null : Number(v) - r.onHand;
                    return (
                      <tr key={r.variantId}>
                        <td>
                          <button type="button" className="pf-link" onClick={() => go(`/admin/saldo/${r.variantId}`)}>
                            {r.product}
                          </button>
                          <div className="admin-muted">
                            {r.label ? `${r.label} · ` : ''}
                            {r.sku}
                            {r.reserved ? ` · ${r.reserved} reserverade` : ''}
                          </div>
                        </td>
                        <td>{r.onHand}</td>
                        <td>
                          <input className="admin-control stock-count-input" type="number" min={0} value={v} onChange={(e) => setCounted({ ...counted, [r.variantId]: e.target.value })} aria-label={`Räknat antal ${name(r)}`} data-testid={`input-count-${r.variantId}`} />
                        </td>
                        <td className={diff === null || diff === 0 ? 'admin-muted' : diff < 0 ? 'stock-minus' : 'stock-plus'}>{diff === null ? '' : diff === 0 ? 'Stämmer' : `${diff > 0 ? '+' : ''}${diff}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <div className="admin-savebar">
            <label className="admin-field stock-count-comment">
              <span className="sr-only">Kommentar</span>
              <input className="admin-control" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Kommentar (valfri), t.ex. Inventering november" />
            </label>
            <div className="admin-actions">
              <button type="button" className="admin-btn" onClick={() => setCounted({})} disabled={!filled.length}>
                Rensa
              </button>
              <button type="submit" className="admin-btn primary" disabled={!filled.length} data-testid="button-save-count">
                Spara inventering ({filled.length})
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Partier och bäst före

interface BatchRow {
  id: string;
  variantId: string;
  sku: string;
  product: string;
  label: string;
  code: string;
  bestBefore: string | null;
  quantity: number;
  receivedAt: string | null;
  state: BatchState;
  daysLeft: number | null;
}
interface BatchList {
  warehouse: string;
  today: string;
  batches: BatchRow[];
  untracked: { variantId: string; sku: string; product: string; label: string; quantity: number }[];
}

const STATE_TONE: Record<BatchState, string> = { ok: 'good', short: 'warn', expired: 'bad', empty: '', discarded: '' };
const FILTERS = [
  { id: 'alla', label: 'Med burkar kvar' },
  { id: 'snart', label: 'Går snart ut' },
  { id: 'utgangna', label: 'Utgångna' },
  { id: 'historik', label: 'Slut och kasserade' },
] as const;
type Filter = (typeof FILTERS)[number]['id'];

/** "om 30 dagar", "i dag", "gick ut för 2 dagar sedan". */
function daysText(d: number | null) {
  if (d === null) return 'Inget datum';
  if (d === 0) return 'Går ut i dag';
  if (d > 0) return `Om ${d} ${d === 1 ? 'dag' : 'dagar'}`;
  return `Gick ut för ${-d} ${d === -1 ? 'dag' : 'dagar'} sedan`;
}

export function BatchesView({ go }: { go: (path: string) => void }) {
  const [wh, setWh] = useState<string>();
  const { data: stock } = useStock(wh);
  const [list, setList] = useState<BatchList | null>(null);
  const [filter, setFilter] = useState<Filter>(() => {
    const s = new URLSearchParams(window.location.search).get('status');
    return s === 'snart' || s === 'utgangna' ? s : 'alla';
  });
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [edit, setEdit] = useState<{ id: string; code: string; bestBefore: string } | null>(null);
  const [discard, setDiscard] = useState<string | null>(null);
  const [assign, setAssign] = useState<{ variantId: string; code: string; bestBefore: string; quantity: string } | null>(null);

  const warehouse = stock?.warehouse ?? wh ?? 'wh_own';
  const load = () =>
    call<BatchList>('GET', `/admin/stock-batches?warehouse=${warehouse}&alla=1`)
      .then(setList)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    if (stock) void load();
  }, [warehouse, stock?.warehouse]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const all = list?.batches ?? [];
  const live = all.filter((b) => b.state !== 'empty' && b.state !== 'discarded');
  const counts = { alla: live.length, snart: live.filter((b) => b.state === 'short').length, utgangna: live.filter((b) => b.state === 'expired').length, historik: all.length - live.length };
  const term = q.trim().toLowerCase();
  const shown = (filter === 'historik' ? all.filter((b) => !live.includes(b)) : filter === 'snart' ? live.filter((b) => b.state === 'short') : filter === 'utgangna' ? live.filter((b) => b.state === 'expired') : live).filter(
    (b) => !term || matchesSearch({ ...b, ean: '' }, term) || b.code.toLowerCase().includes(term),
  );
  const untracked = list?.untracked ?? [];
  const untrackedTotal = untracked.reduce((n, u) => n + u.quantity, 0);

  return (
    <>
      <PageHeading
        kicker="Lager"
        title="Partier och bäst före"
        description={`Vilka partier som står i lagret och när de går ut. Det som går ut först skickas först. Partier som går ut inom ${SHORT_DATED_DAYS} dagar markeras. Utgångna burkar säljs inte.`}
        actions={
          <button type="button" className="admin-btn primary" onClick={() => go('/admin/inkop')}>
            + Inleverans
          </button>
        }
      />
      {error && <div className="admin-inline-message" role="alert">{error}</div>}
      {msg && <div className="admin-inline-message" role="status" data-testid="status-batches">{msg}</div>}
      {counts.utgangna > 0 && (
        <div className="admin-inline-message batch-alert" role="note" data-testid="alert-expired">
          <strong>{counts.utgangna === 1 ? '1 parti har gått ut.' : `${counts.utgangna} partier har gått ut.`}</strong> De burkarna säljs inte i butiken. Ta bort dem från hyllan och tryck på <em>Kassera</em>, så dras de från saldot.
        </div>
      )}

      {stock && (
        <section className="admin-panel">
          <div className="orders-toolbar">
            <WarehouseSelect data={stock} value={stock.warehouse} onChange={setWh} />
            <div className="dc-seg" role="radiogroup" aria-label="Visa">
              {FILTERS.map((f) => (
                <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} className={filter === f.id ? 'is-on' : ''} onClick={() => setFilter(f.id)} data-testid={`filter-batches-${f.id}`}>
                  {f.label} ({counts[f.id]})
                </button>
              ))}
            </div>
            <input className="admin-control" type="search" placeholder="Sök produkt, SKU eller parti" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Sök parti" data-testid="input-search-batches" />
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table" data-testid="table-batches">
              <thead>
                <tr>
                  <th scope="col">Vara</th>
                  <th scope="col">Parti</th>
                  <th scope="col">Bäst före</th>
                  <th scope="col">Antal kvar</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Åtgärder</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list === null ? (
                  <tr>
                    <td colSpan={6}>Laddar …</td>
                  </tr>
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="admin-muted">
                      {filter === 'alla' && !term ? 'Inga partier än. Fyll i partinummer och bäst före när du gör en inleverans, eller lägg in parti på burkar som redan står i lager (längre ner).' : 'Inga partier matchar.'}
                    </td>
                  </tr>
                ) : (
                  shown.map((b) => {
                    const editing = edit?.id === b.id;
                    return (
                      <tr key={b.id} className={b.state === 'expired' ? 'batch-expired' : undefined} data-testid={`row-batch-${b.id}`}>
                        <td>
                          <button type="button" className="pf-link" onClick={() => go(`/admin/saldo/${b.variantId}`)}>
                            <strong>{b.product}</strong>
                          </button>
                          <div className="admin-muted">
                            {b.label ? `${b.label} · ` : ''}
                            {b.sku}
                          </div>
                        </td>
                        <td>
                          {editing ? (
                            <input className="admin-control batch-input" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} aria-label="Partinummer" data-testid="input-edit-batch-code" />
                          ) : (
                            <strong>{b.code}</strong>
                          )}
                        </td>
                        <td>
                          {editing ? (
                            <input className="admin-control batch-input" type="date" value={edit.bestBefore} onChange={(e) => setEdit({ ...edit, bestBefore: e.target.value })} aria-label="Bäst före" data-testid="input-edit-batch-date" />
                          ) : (
                            <>
                              {b.bestBefore ?? '–'}
                              {b.state !== 'empty' && b.state !== 'discarded' && <div className={b.state === 'expired' ? 'stock-zero' : 'admin-muted'}>{daysText(b.daysLeft)}</div>}
                            </>
                          )}
                        </td>
                        <td>
                          <strong>{b.quantity}</strong>
                        </td>
                        <td>
                          <span className={`admin-status ${STATE_TONE[b.state]}`}>{BATCH_STATE_LABEL[b.state]}</span>
                        </td>
                        <td className="batch-actions">
                          {editing ? (
                            <>
                              <button
                                type="button"
                                className="admin-btn small primary"
                                onClick={async () => {
                                  if (await run(() => call('PUT', `/admin/stock-batches/${b.id}`, { code: edit.code, bestBefore: edit.bestBefore }), `Parti ${edit.code} är sparat.`)) setEdit(null);
                                }}
                                data-testid="button-save-batch"
                              >
                                Spara
                              </button>
                              <button type="button" className="admin-btn small" onClick={() => setEdit(null)}>
                                Avbryt
                              </button>
                            </>
                          ) : discard === b.id ? (
                            <>
                              <span className="admin-muted">Kassera {b.quantity} st?</span>
                              <button
                                type="button"
                                className="admin-btn small danger"
                                onClick={async () => {
                                  if (await run(() => call('POST', `/admin/stock-batches/${b.id}/discard`, {}), `Parti ${b.code} är kasserat. ${b.quantity} st har dragits från saldot.`)) setDiscard(null);
                                }}
                                data-testid="button-confirm-discard"
                              >
                                Ja, kassera
                              </button>
                              <button type="button" className="admin-btn small" onClick={() => setDiscard(null)}>
                                Avbryt
                              </button>
                            </>
                          ) : (
                            <>
                              <button type="button" className="admin-btn small" onClick={() => { setDiscard(null); setEdit({ id: b.id, code: b.code, bestBefore: b.bestBefore ?? '' }); }} data-testid={`button-edit-batch-${b.id}`}>
                                Ändra
                              </button>
                              {b.quantity > 0 && b.state !== 'discarded' && (
                                <button type="button" className={`admin-btn small ${b.state === 'expired' ? 'danger' : ''}`} onClick={() => { setEdit(null); setDiscard(b.id); }} data-testid={`button-discard-${b.id}`}>
                                  Kassera
                                </button>
                              )}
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
      )}

      {list && (
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Burkar utan parti ({untrackedTotal} st)</h2>
              <p>Burkar i lager som inte har något partinummer, t.ex. det som fanns innan du började med partier. De skickas efter partierna med datum. Lägg in parti på dem om du vet vilket parti de kommer från.</p>
            </div>
          </div>
          <div className="admin-table-wrap">
            <table className="admin-table" data-testid="table-untracked">
              <thead>
                <tr>
                  <th scope="col">Vara</th>
                  <th scope="col">Utan parti</th>
                  <th scope="col">
                    <span className="sr-only">Lägg in parti</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {untracked.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="admin-muted">
                      Alla burkar i lager har ett parti.
                    </td>
                  </tr>
                ) : (
                  untracked.map((u) =>
                    assign?.variantId === u.variantId ? (
                      <tr key={u.variantId} data-testid={`row-untracked-${u.variantId}`}>
                        <td>
                          <strong>{u.product}</strong>
                          <div className="admin-muted">{u.label}</div>
                        </td>
                        <td colSpan={2}>
                          <form
                            className="batch-assign"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (await run(() => call('POST', '/admin/stock-batches', { variantId: u.variantId, warehouseId: warehouse, code: assign.code, bestBefore: assign.bestBefore, quantity: Number(assign.quantity) }), `Parti ${assign.code} är tillagt.`)) setAssign(null);
                            }}
                          >
                            <label className="admin-field">
                              Partinummer
                              <input className="admin-control" required value={assign.code} onChange={(e) => setAssign({ ...assign, code: e.target.value })} data-testid="input-assign-code" />
                            </label>
                            <label className="admin-field">
                              Bäst före
                              <input className="admin-control" type="date" value={assign.bestBefore} onChange={(e) => setAssign({ ...assign, bestBefore: e.target.value })} data-testid="input-assign-date" />
                            </label>
                            <label className="admin-field">
                              Antal (max {u.quantity})
                              <input className="admin-control batch-input" type="number" min={1} max={u.quantity} required value={assign.quantity} onChange={(e) => setAssign({ ...assign, quantity: e.target.value })} data-testid="input-assign-qty" />
                            </label>
                            <div className="admin-actions">
                              <button type="submit" className="admin-btn primary small" data-testid="button-save-assign">
                                Spara parti
                              </button>
                              <button type="button" className="admin-btn small" onClick={() => setAssign(null)}>
                                Avbryt
                              </button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    ) : (
                      <tr key={u.variantId} data-testid={`row-untracked-${u.variantId}`}>
                        <td>
                          <strong>{u.product}</strong>
                          <div className="admin-muted">
                            {u.label ? `${u.label} · ` : ''}
                            {u.sku}
                          </div>
                        </td>
                        <td>{u.quantity} st</td>
                        <td className="batch-actions">
                          <button type="button" className="admin-btn small" onClick={() => setAssign({ variantId: u.variantId, code: '', bestBefore: '', quantity: String(u.quantity) })} data-testid={`button-assign-${u.variantId}`}>
                            Lägg in parti
                          </button>
                        </td>
                      </tr>
                    ),
                  )
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
