import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CARRIERS } from '@/data/shipping';
import { PageHeading } from './adminUi';
import { ORDERS_CHANGED } from './orderAlerts';

/**
 * Lager → Plock och pack (eget lager). Byggd för mobil eller surfplatta i lagret:
 * lista över ordrar att skicka (äldst först) → plocka varorna (bocka av eller skanna) → packsedel → skicka.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface PickItem {
  lineId: string;
  variantId: string;
  product: string;
  label: string;
  sku: string;
  ean: string;
  quantity: number;
  batches: { code: string | null; bestBefore: string | null; quantity: number }[];
  missing: number;
}
interface PickOrder {
  id: string;
  number: string;
  paidAt: string;
  source: 'web' | 'manual';
  status: 'unfulfilled' | 'picked' | 'on_hold';
  name: string;
  phone: string | null;
  address: { street: string; postalCode: string; city: string } | null;
  shippingMethod: string;
  carrier: string;
  items: PickItem[];
  units: number;
}

const ago = (iso: string) => {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 60) return `${min} min sedan`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} tim sedan`;
  return `${Math.round(h / 24)} dagar sedan`;
};
const fullName = (i: Pick<PickItem, 'product' | 'label'>) => `${i.product}${i.label ? ` · ${i.label}` : ''}`;
/** Bockade varor sparas i webbläsaren tills ordern är skickad, så att inget försvinner om sidan laddas om. */
const pickKey = (id: string) => `selfit-pick-${id}`;
const loadPicked = (id: string): Record<string, number> => {
  try {
    return JSON.parse(window.localStorage.getItem(pickKey(id)) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};
const savePicked = (id: string, v: Record<string, number>) => {
  try {
    window.localStorage.setItem(pickKey(id), JSON.stringify(v));
  } catch {
    /* privat läge */
  }
};
function beepError() {
  try {
    const ctx = new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 220;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    window.setTimeout(() => void ctx.close(), 600);
  } catch {
    /* inget ljud */
  }
}

// ---------------------------------------------------------------- Listan

export function PickListView({ go }: { go: (path: string) => void }) {
  const [list, setList] = useState<PickOrder[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () =>
      call<PickOrder[]>('GET', '/admin/stock-pick')
        .then(setList)
        .catch((e: Error) => setError(e.message));
    void load();
    window.addEventListener(ORDERS_CHANGED, load);
    const timer = window.setInterval(load, 60_000);
    return () => {
      window.removeEventListener(ORDERS_CHANGED, load);
      window.clearInterval(timer);
    };
  }, []);
  const msg = new URLSearchParams(window.location.search).get('skickad');
  return (
    <>
      <PageHeading kicker="Lager" title="Plock och pack" description="Ordrar som ska skickas, äldst först. Tryck på en order för att se exakt vad som ska plockas, och vilket parti du ska ta." />
      {msg && <div className="admin-inline-message" role="status" data-testid="status-pick-shipped">Order {msg} är skickad. Kunden har fått ett mejl med spårningen.</div>}
      {error && <div className="admin-inline-message is-error" role="alert">{error}</div>}
      {list === null ? (
        <p>Laddar …</p>
      ) : list.length === 0 ? (
        <section className="admin-panel">
          <div className="admin-panel-body pick-empty">
            <strong>Allt är skickat ✓</strong>
            <span className="admin-muted">Nya ordrar dyker upp här av sig själva.</span>
          </div>
        </section>
      ) : (
        <div className="pick-list" data-testid="list-pick-orders">
          {list.map((o, i) => (
            <button key={o.id} type="button" className={`admin-panel pick-card${o.status === 'picked' ? ' is-picked' : ''}`} onClick={() => go(`/admin/plock-pack/${o.id}`)} data-testid={`card-pick-${o.number}`}>
              <span className="pick-card-top">
                <strong>
                  {i === 0 && <span className="admin-status warn">Nästa</span>} {o.number}
                </strong>
                <span className={`admin-status ${o.status === 'picked' ? 'good' : ''}`}>{o.status === 'picked' ? 'Plockad, ska packas' : o.status === 'on_hold' ? 'Pausad' : 'Att plocka'}</span>
              </span>
              <span className="pick-card-items">
                {o.items.map((it) => (
                  <span key={it.lineId}>
                    <b>{it.quantity} ×</b> {fullName(it)}
                  </span>
                ))}
              </span>
              <span className="admin-muted">
                {o.name}, {o.address?.city} · <strong className="pick-carrier">{o.carrier || 'Fraktbolag ej valt'}</strong> ({o.shippingMethod}) · betald {ago(o.paidAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- En order

export function PickOrderView({ id, go, onTitleChange }: { id: string; go: (path: string) => void; onTitleChange?: (t: string) => void }) {
  const [o, setO] = useState<PickOrder | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Record<string, number>>(() => loadPicked(id));
  const [scan, setScan] = useState('');
  const [scanMsg, setScanMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [carrier, setCarrier] = useState('');
  const [changeCarrier, setChangeCarrier] = useState(false);
  const [tracking, setTracking] = useState('');
  const [busy, setBusy] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const load = () =>
    call<PickOrder>('GET', `/admin/stock-pick/${id}`)
      .then((x) => {
        setO(x);
        setCarrier((c) => c || x.carrier);
        onTitleChange?.(x.number);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPick = (lineId: string, n: number) => {
    const next = { ...picked, [lineId]: n };
    setPicked(next);
    savePicked(id, next);
  };

  if (!o)
    return (
      <>
        <p>{error || 'Laddar …'}</p>
        {error && (
          <button type="button" className="admin-btn" onClick={() => go('/admin/plock-pack')}>
            ← Till plocklistan
          </button>
        )}
      </>
    );

  const done = o.items.reduce((n, i) => n + Math.min(i.quantity, picked[i.lineId] ?? 0), 0);
  const allPicked = done === o.units;

  const onScan = (e: FormEvent) => {
    e.preventDefault();
    const code = scan.trim().toLowerCase();
    setScan('');
    if (!code) return;
    const item = o.items.find((i) => i.ean.toLowerCase() === code || i.sku.toLowerCase() === code);
    if (!item) {
      beepError();
      setScanMsg({ ok: false, text: `Fel vara! ${code} finns inte på den här ordern.` });
    } else if ((picked[item.lineId] ?? 0) >= item.quantity) {
      beepError();
      setScanMsg({ ok: false, text: `För många! Ordern ska bara ha ${item.quantity} st ${fullName(item)}.` });
    } else {
      setPick(item.lineId, (picked[item.lineId] ?? 0) + 1);
      setScanMsg({ ok: true, text: `✓ ${fullName(item)} (${(picked[item.lineId] ?? 0) + 1} av ${item.quantity})` });
    }
    scanRef.current?.focus();
  };

  const markPicked = async (value: boolean) => {
    setError('');
    try {
      await call('POST', `/admin/stock-pick/${id}/picked`, { picked: value });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const ship = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await call('POST', `/admin/stock-pick/${id}/ship`, { carrier, trackingNumber: tracking });
      try {
        window.localStorage.removeItem(pickKey(id));
      } catch {
        /* ok */
      }
      go(`/admin/plock-pack?skickad=${encodeURIComponent(o.number)}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <>
      <div className="pick-head no-print">
        <PageHeading
          kicker="Plock och pack"
          title={o.number}
          description={`${o.units} varor · betald ${ago(o.paidAt)}${o.source === 'manual' ? ' · lagd för hand' : ''}`}
          actions={
            <>
              <button type="button" className="admin-btn" onClick={() => window.print()} data-testid="button-print-slip">
                Skriv ut packsedel
              </button>
              <button type="button" className="admin-btn" onClick={() => go('/admin/plock-pack')}>
                ← Plocklistan
              </button>
            </>
          }
        />
      </div>
      {error && <div className="admin-inline-message is-error no-print" role="alert">{error}</div>}

      <div className="pick-grid no-print">
        <div className="pick-main">
          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>
                  1. Plocka · {done} av {o.units}
                </h2>
                <p>Bocka av varje vara, eller skanna streckkoden. Ta partiet som står, det går ut först.</p>
              </div>
            </div>
            <form className="admin-panel-body pick-scan" onSubmit={onScan}>
              <input ref={scanRef} className="admin-control" value={scan} onChange={(e) => setScan(e.target.value)} placeholder="Skanna streckkod (eller skriv artikelnummer + Enter)" aria-label="Skanna vara" data-testid="input-pick-scan" />
              {scanMsg && (
                <p className={`pick-scan-msg ${scanMsg.ok ? 'ok' : 'bad'}`} role="status" data-testid="text-pick-scan">
                  {scanMsg.text}
                </p>
              )}
            </form>
            <ul className="pick-items" data-testid="list-pick-items">
              {o.items.map((i) => {
                const n = Math.min(i.quantity, picked[i.lineId] ?? 0);
                const full = n >= i.quantity;
                return (
                  <li key={i.lineId} className={full ? 'is-done' : ''} data-testid={`pick-item-${i.sku}`}>
                    <label className="pick-check">
                      <input type="checkbox" checked={full} onChange={(e) => setPick(i.lineId, e.target.checked ? i.quantity : 0)} aria-label={`Plockad: ${fullName(i)}`} />
                      <span className="pick-qty">{i.quantity} ×</span>
                    </label>
                    <div className="pick-info">
                      <strong className="pick-name">{i.product}</strong>
                      {i.label && <span className="pick-variant">{i.label}</span>}
                      <span className="admin-muted">
                        Art.nr {i.sku}
                        {i.ean ? ` · EAN ${i.ean}` : ''}
                      </span>
                      <span className="pick-batches">
                        {i.batches.map((b, k) => (
                          <span key={k} className="pick-batch">
                            {b.code ? (
                              <>
                                Ta <b>{b.quantity} st</b> från parti <b>{b.code}</b>
                                {b.bestBefore ? ` (bäst före ${b.bestBefore})` : ''}
                              </>
                            ) : (
                              <>
                                {i.batches.length > 1 ? `Resten (${b.quantity} st)` : `${b.quantity} st`}: valfritt parti utan nummer
                              </>
                            )}
                          </span>
                        ))}
                        {i.missing > 0 && <span className="pick-batch bad">Saknas i lager: {i.missing} st. Säg till kontoret.</span>}
                      </span>
                      {i.quantity > 1 && !full && n > 0 && <span className="admin-muted">{n} av {i.quantity} plockade</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="admin-panel-body">
              {o.status === 'picked' ? (
                <p className="pick-picked">
                  ✓ Markerad som plockad.{' '}
                  <button type="button" className="pf-link" onClick={() => void markPicked(false)}>
                    Ångra
                  </button>
                </p>
              ) : (
                <button type="button" className="admin-btn primary" disabled={!allPicked} onClick={() => void markPicked(true)} data-testid="button-mark-picked">
                  {allPicked ? 'Allt är plockat ✓ Markera som plockad' : `Plocka ${o.units - done} till`}
                </button>
              )}
            </div>
          </section>
        </div>

        <aside className="pick-side">
          <section className="admin-panel orders-card">
            <h2>Skickas med</h2>
            <p className="pick-carrier-big" data-testid="text-pick-carrier">{o.carrier || 'Fraktbolag ej valt'}</p>
            <p className="admin-muted">Kunden valde: {o.shippingMethod}</p>
            {!o.carrier && <p className="stock-zero">Välj fraktbolag för fraktsättet under Inställningar → Frakt.</p>}
          </section>
          <section className="admin-panel orders-card">
            <h2>Till</h2>
            <p>
              <strong>{o.name}</strong>
              <br />
              {o.address?.street}
              <br />
              {o.address?.postalCode} {o.address?.city}
              {o.phone && (
                <>
                  <br />
                  Tel. {o.phone}
                </>
              )}
            </p>
          </section>
          <section className="admin-panel orders-card">
            <h2>2. Packa och skicka</h2>
            <p className="admin-muted">Lägg packsedeln i paketet. Skriv eller skanna spårningsnumret från fraktsedeln.</p>
            <form className="orders-form" onSubmit={ship}>
              {changeCarrier ? (
                <label className="admin-field">
                  Fraktbolag
                  <select className="admin-control" value={carrier} onChange={(e) => setCarrier(e.target.value)}>
                    <option value="">Välj</option>
                    {CARRIERS.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                  {carrier !== o.carrier && <span className="stock-zero">Kunden valde {o.carrier || 'inget bolag'}.</span>}
                </label>
              ) : (
                <p>
                  Fraktbolag: <strong>{carrier || '–'}</strong>{' '}
                  <button type="button" className="pf-link" onClick={() => setChangeCarrier(true)}>
                    Ändra
                  </button>
                </p>
              )}
              <label className="admin-field">
                Spårningsnummer
                <input className="admin-control" value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="T.ex. 00370712345678901" data-testid="input-pick-tracking" />
              </label>
              <button type="submit" className="admin-btn primary pick-ship" disabled={busy || !allPicked} data-testid="button-pick-ship">
                {allPicked ? 'Markera som skickad' : 'Plocka allt först'}
              </button>
              <p className="admin-muted">Varorna dras från saldot och kunden får ett mejl med spårningen.</p>
            </form>
          </section>
        </aside>
      </div>

      {/* Packsedel: syns bara när den skrivs ut. Inga priser. */}
      <div className="pick-slip print-only" aria-hidden="true">
        <h1>Packsedel · {o.number}</h1>
        <p>
          <strong>{o.name}</strong>
          <br />
          {o.address?.street}
          <br />
          {o.address?.postalCode} {o.address?.city}
        </p>
        <p>
          Skickas med: {o.carrier} ({o.shippingMethod}) · Datum: {new Date().toLocaleDateString('sv-SE')}
        </p>
        <table>
          <thead>
            <tr>
              <th>Antal</th>
              <th>Vara</th>
              <th>Art.nr</th>
              <th>Parti</th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((i) => (
              <tr key={i.lineId}>
                <td>{i.quantity}</td>
                <td>{fullName(i)}</td>
                <td>{i.sku}</td>
                <td>{i.batches.map((b) => b.code).filter(Boolean).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>Tack för din beställning! Frågor? Svara på orderbekräftelsen i din mejl så hjälper vi dig.</p>
      </div>
    </>
  );
}
