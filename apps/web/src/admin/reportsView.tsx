import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ORDERS_CHANGED } from './orderAlerts';
import { PageHeading, rowLink } from './adminUi';

/**
 * Admin → Rapporter: riktiga siffror från ordrarna.
 * "Sålt" = betalda ordrar under perioden. Återbetalningar (avbrutna ordrar och returer) räknas för sig.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;

interface ProductRow {
  variantId: string;
  productId: string | null;
  name: string;
  label: string;
  sku: string;
  units: number;
  revenue: number;
  cost: number | null;
  margin: number | null;
  marginPercent: number | null;
}
interface Report {
  from: string;
  to: string;
  groupedBy: 'day' | 'month';
  totals: {
    orders: number;
    sales: number;
    goodsExVat: number;
    vat: number;
    deposit: number;
    shipping: number;
    discounts: number;
    refunds: number;
    refundCount: number;
    averageOrder: number;
    units: number;
    margin: number;
    marginPercent: number | null;
    missingCost: number;
  };
  series: { key: string; total: number; orders: number }[];
  products: ProductRow[];
  discounts: { label: string; orders: number; amount: number }[];
  customers: { buyers: number; returning: number; new: number; repeatInPeriod: number };
  stock: {
    warehouses: { id: string; name: string; units: number; value: number; missingCost: number }[];
    totalValue: number;
    missingCost: number;
    low: { variantId: string; name: string; label: string; sku: string; warehouse: string; available: number; reorderPoint: number | null }[];
  };
}

const money = (kr: number) => `${kr.toLocaleString('sv-SE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} kr`;
const pct = (v: number | null) => (v === null ? '–' : `${v.toLocaleString('sv-SE', { maximumFractionDigits: 1 })} %`);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const shortDate = (key: string) => (key.length === 7 ? `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}` : `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`);
const variantName = (r: { name: string; label: string }) => `${r.name}${r.label ? ` · ${r.label}` : ''}`;

type Preset = 'today' | '7d' | 'month' | 'lastMonth' | 'year' | 'custom';
const PRESETS: [Preset, string][] = [
  ['today', 'Idag'],
  ['7d', 'Senaste 7 dagarna'],
  ['month', 'Den här månaden'],
  ['lastMonth', 'Förra månaden'],
  ['year', 'I år'],
  ['custom', 'Välj datum'],
];
/** Månadens namn, t.ex. "december" (0 = den här månaden, -1 = förra). */
const monthName = (offset: number) => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + offset);
  return d.toLocaleDateString('sv-SE', { month: 'long' });
};
function rangeFor(preset: Preset): [string, string] {
  const now = new Date();
  const t = ymd(now);
  if (preset === 'today') return [t, t];
  if (preset === '7d') return [ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)), t];
  if (preset === 'lastMonth') return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
  if (preset === 'year') return [`${now.getFullYear()}-01-01`, t];
  return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), t];
}

function Panel({ title, subtitle, action, children, testId }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="admin-panel" data-testid={testId}>
      <header className="admin-panel-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </header>
      <div className="admin-panel-body">{children}</div>
    </section>
  );
}

function Stat({ label, value, foot, testId }: { label: string; value: string; foot?: string; testId: string }) {
  return (
    <div className="admin-panel admin-stat" data-testid={testId}>
      <span className="admin-stat-label">{label}</span>
      <strong>{value}</strong>
      {foot && <div className="admin-stat-foot">{foot}</div>}
    </div>
  );
}

function SalesChart({ report }: { report: Report }) {
  const max = Math.max(...report.series.map((p) => p.total), 0);
  const s = report.series;
  const ticks = s.length > 2 ? [s[0], s[Math.floor((s.length - 1) / 2)], s[s.length - 1]] : s;
  if (!max) return <p className="admin-muted">Ingen försäljning under perioden.</p>;
  return (
    <div className="business-admin-chart" role="img" aria-label={`Stapeldiagram över försäljning per ${report.groupedBy === 'month' ? 'månad' : 'dag'}`} data-testid="chart-sales">
      <div className="business-admin-bars report-bars">
        {s.map((p) => (
          <div
            className="business-admin-bar"
            key={p.key}
            style={{ height: `${Math.max(p.total ? 3 : 0, (p.total / max) * 100)}%` }}
            title={`${shortDate(p.key)}: ${money(p.total)} · ${p.orders} ${p.orders === 1 ? 'order' : 'ordrar'}`}
            data-testid={`bar-sales-${p.key}`}
          />
        ))}
      </div>
      <div className="business-admin-chart-axis">
        {ticks.map((p) => (
          <span key={p.key}>{shortDate(p.key)}</span>
        ))}
      </div>
    </div>
  );
}

export function ReportsView({ go }: { go: (path: string) => void }) {
  const [preset, setPreset] = useState<Preset>('month');
  const [custom, setCustom] = useState<[string, string]>(() => rangeFor('month'));
  const [from, to] = preset === 'custom' ? custom : rangeFor(preset);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<'units' | 'revenue' | 'margin'>('units');

  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    let alive = true;
    setError('');
    fetch(api(`/admin/reports?from=${from}&to=${to}`), { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Rapporten kunde inte hämtas.');
        if (alive) {
          setReport(data as Report);
          setUpdatedAt(new Date());
        }
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [from, to, tick]);

  // Uppdatera av sig själv: när en ny order kommit, när man kommer tillbaka till fliken, och varannan minut.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    window.addEventListener(ORDERS_CHANGED, refresh);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(refresh, 120_000);
    return () => {
      window.removeEventListener(ORDERS_CHANGED, refresh);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, []);

  const products = useMemo(
    () => [...(report?.products ?? [])].sort((a, b) => (sort === 'margin' ? (b.margin ?? -Infinity) - (a.margin ?? -Infinity) : b[sort] - a[sort])),
    [report, sort],
  );

  const exportCsv = () => {
    if (!report) return;
    const num = (v: number | null) => (v === null ? '' : String(v).replace('.', ','));
    const content = [
      ['Produkt', 'Variant', 'SKU', 'Sålda', 'Försäljning exkl. moms (kr)', 'Inköp (kr)', 'Vinst (kr)', 'Vinst %'],
      ...products.map((p) => [p.name, p.label, p.sku, String(p.units), num(p.revenue), num(p.cost), num(p.margin), num(p.marginPercent)]),
    ]
      .map((line) => line.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(';'))
      .join('\n');
    const url = URL.createObjectURL(new Blob(['﻿', content], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `selfit-rapport-${report.from}-${report.to}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const t = report?.totals;
  const period = report ? (report.from === report.to ? shortDate(report.from) : `${shortDate(report.from)} – ${shortDate(report.to)}`) : '';

  return (
    <>
      <PageHeading
        kicker="Analys"
        title="Rapporter"
        description={`Försäljning, vinst, rabatter, kunder och lager. Räknas på betalda ordrar, och återbetalningar visas för sig. Uppdateras av sig själv när nya ordrar kommer in.${updatedAt ? ` Senast uppdaterad ${updatedAt.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}.` : ''}`}
        actions={
          <>
            <button type="button" className="admin-btn" onClick={refresh} data-testid="button-refresh-report">
              Uppdatera
            </button>
            <button type="button" className="admin-btn primary" onClick={exportCsv} disabled={!report?.products.length} data-testid="button-export-report-csv">
              Exportera CSV
            </button>
          </>
        }
      />
      <section className="admin-panel">
        <div className="orders-toolbar">
          <label className="admin-filter-label">
            Period
            <select className="admin-control" value={preset} onChange={(e) => setPreset(e.target.value as Preset)} data-testid="select-report-period">
              {PRESETS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                  {value === 'month' || value === 'lastMonth' ? ` (${monthName(value === 'month' ? 0 : -1)})` : ''}
                </option>
              ))}
            </select>
          </label>
          {preset === 'custom' && (
            <>
              <label className="admin-filter-label">
                Från
                <input className="admin-control" type="date" value={custom[0]} max={custom[1]} onChange={(e) => e.target.value && setCustom([e.target.value, custom[1]])} data-testid="input-report-from" />
              </label>
              <label className="admin-filter-label">
                Till
                <input className="admin-control" type="date" value={custom[1]} min={custom[0]} onChange={(e) => e.target.value && setCustom([custom[0], e.target.value])} data-testid="input-report-to" />
              </label>
            </>
          )}
          <span className="admin-muted" data-testid="text-report-range">
            {period}
          </span>
        </div>
      </section>

      {error && (
        <div className="admin-inline-message" role="alert">
          {error}
        </div>
      )}

      {report && t && (
        <>
          <div className="admin-grid four report-stats">
            <Stat label="Försäljning inkl. moms" value={money(t.sales)} foot={`${t.orders} ${t.orders === 1 ? 'order' : 'ordrar'} · ${t.units} st`} testId="report-metric-sales" />
            <Stat label="Snittorder" value={money(t.averageOrder)} foot="Försäljning delat med antal ordrar" testId="report-metric-average" />
            <Stat
              label="Vinst (bruttomarginal)"
              value={money(t.margin)}
              foot={t.missingCost ? `${t.missingCost} varor saknar inköpspris` : `${pct(t.marginPercent)} av varorna exkl. moms`}
              testId="report-metric-margin"
            />
            <Stat label="Återbetalt" value={t.refunds ? `−${money(t.refunds)}` : money(0)} foot={`${t.refundCount} ${t.refundCount === 1 ? 'order' : 'ordrar'}`} testId="report-metric-refunds" />
          </div>

          <div className="admin-grid dashboard">
            <Panel title="Försäljning över tid" subtitle={`Per ${report.groupedBy === 'month' ? 'månad' : 'dag'}, inklusive moms. Håll muspekaren över en stapel för att se beloppet.`}>
              <SalesChart report={report} />
            </Panel>
            <Panel title="Så fördelas pengarna"><table className="admin-table report-breakdown" data-testid="table-report-breakdown">
                <tbody>
                  <tr>
                    <td>Varor exkl. moms</td>
                    <td className="num">{money(t.goodsExVat)}</td>
                  </tr>
                  <tr>
                    <td>Frakt</td>
                    <td className="num">{money(t.shipping)}</td>
                  </tr>
                  <tr>
                    <td>Pant</td>
                    <td className="num">{money(t.deposit)}</td>
                  </tr>
                  <tr>
                    <td>Moms</td>
                    <td className="num">{money(t.vat)}</td>
                  </tr>
                  <tr className="report-total">
                    <td>Totalt betalt av kunderna</td>
                    <td className="num">{money(t.sales)}</td>
                  </tr>
                  <tr>
                    <td>Rabatter som getts</td>
                    <td className="num">{t.discounts ? `−${money(t.discounts)}` : money(0)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="admin-muted">Frakt och pant innehåller moms i totalen. Rabatten är redan dragen från varorna.</p>
            </Panel>
          </div>

          <Panel
            title="Sålda varor"
            subtitle="Försäljning och vinst exkl. moms, pant och frakt. Vinst = försäljning minus inköpspris."
            action={
              <label className="admin-filter-label">
                Sortera
                <select className="admin-control" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} data-testid="select-report-sort">
                  <option value="units">Flest sålda</option>
                  <option value="revenue">Högst försäljning</option>
                  <option value="margin">Högst vinst</option>
                </select>
              </label>
            }
          >
            <div className="admin-table-wrap">
              <table className="admin-table" data-testid="table-product-sales">
                <thead>
                  <tr>
                    <th scope="col">Vara</th>
                    <th scope="col" className="num">Sålda</th>
                    <th scope="col" className="num">Försäljning</th>
                    <th scope="col" className="num">Inköp</th>
                    <th scope="col" className="num">Vinst</th>
                    <th scope="col" className="num">Vinst %</th>
                  </tr>
                </thead>
                <tbody>
                  {products.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="admin-muted">
                        Inget sålt under perioden.
                      </td>
                    </tr>
                  ) : (
                    products.map((p) => (
                      <tr key={p.variantId} {...(p.productId ? rowLink(() => go(`/admin/produkter/${p.productId}`), `Öppna ${variantName(p)}`) : {})} data-testid={`row-product-sales-${p.variantId}`}>
                        <td>
                          <strong>{variantName(p)}</strong>
                          <span className="subtext">{p.sku}</span>
                        </td>
                        <td className="num">{p.units} st</td>
                        <td className="num">{money(p.revenue)}</td>
                        <td className="num">{p.cost === null ? <span className="report-missing">Inköpspris saknas</span> : money(p.cost)}</td>
                        <td className="num">{p.margin === null ? '–' : money(p.margin)}</td>
                        <td className="num">{pct(p.marginPercent)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {t.missingCost > 0 && <p className="admin-muted">Fyll i inköpspris på produkten (under Varianter) så räknas vinsten ut.</p>}
          </Panel>

          <div className="admin-grid dashboard">
            <Panel title="Rabatter">{report.discounts.length === 0 ? (
                <p className="admin-muted">Inga rabatter användes under perioden.</p>
              ) : (
                <table className="admin-table" data-testid="table-report-discounts">
                  <thead>
                    <tr>
                      <th scope="col">Rabatt</th>
                      <th scope="col" className="num">Ordrar</th>
                      <th scope="col" className="num">Rabatt totalt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.discounts.map((d) => (
                      <tr key={d.label}>
                        <td>{d.label}</td>
                        <td className="num">{d.orders}</td>
                        <td className="num">−{money(d.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>
            <Panel title="Kunder"><div className="report-mini-stats" data-testid="report-customers">
                <div>
                  <span>Handlade</span>
                  <strong>{report.customers.buyers}</strong>
                </div>
                <div>
                  <span>Nya kunder</span>
                  <strong>{report.customers.new}</strong>
                </div>
                <div>
                  <span>Återkommande</span>
                  <strong>{report.customers.returning}</strong>
                </div>
              </div>
              <p className="admin-muted">Återkommande = hade handlat före perioden. {report.customers.repeatInPeriod > 0 && `${report.customers.repeatInPeriod} ${report.customers.repeatInPeriod === 1 ? 'kund' : 'kunder'} handlade mer än en gång under perioden.`}</p>
            </Panel>
          </div>

          <Panel title="Lager just nu" subtitle="Lagervärde = antal i lager × inköpspris. Gäller idag, inte vald period.">
            <div className="report-mini-stats" data-testid="report-stock">
              <div>
                <span>Lagervärde totalt</span>
                <strong>{money(report.stock.totalValue)}</strong>
              </div>
              {report.stock.warehouses.map((w) => (
                <div key={w.id}>
                  <span>{w.name}</span>
                  <strong>{money(w.value)}</strong>
                  <small>{w.units} st</small>
                </div>
              ))}
              <div>
                <span>Lågt saldo</span>
                <strong>{report.stock.low.length} varor</strong>
              </div>
            </div>
            {report.stock.missingCost > 0 && <p className="admin-muted">{report.stock.missingCost} varor i lager saknar inköpspris och räknas inte in i lagervärdet.</p>}
            {report.stock.low.length > 0 && (
              <div className="admin-table-wrap">
                <table className="admin-table" data-testid="table-low-stock-by-warehouse">
                  <thead>
                    <tr>
                      <th scope="col">Vara</th>
                      <th scope="col">Lager</th>
                      <th scope="col" className="num">Tillgängligt</th>
                      <th scope="col" className="num">Beställningspunkt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.stock.low.map((l) => (
                      <tr key={`${l.variantId}-${l.warehouse}`} {...rowLink(() => go(`/admin/saldo/${l.variantId}`), `Öppna ${variantName(l)}`)}>
                        <td>
                          <strong>{variantName(l)}</strong>
                          <span className="subtext">{l.sku}</span>
                        </td>
                        <td>{l.warehouse}</td>
                        <td className="num">
                          <span className="admin-status bad">{l.available} st</span>
                        </td>
                        <td className="num">{l.reorderPoint} st</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
