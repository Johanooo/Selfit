import { useEffect, useState, type ReactNode } from 'react';
import { ORDERS_CHANGED } from './orderAlerts';
import { PageHeading, rowLink } from './adminUi';

/**
 * Admin → Översikt: dagens läge med riktiga siffror.
 * Servern skickar bara de delar som rollen får se, så en lagerperson ser t.ex. inte försäljningen.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;

interface Overview {
  today: string;
  orders?: {
    toShip: number;
    unpaid: number;
    shippedToday: number;
    queue: { id: string; number: string; name: string; total: number; paidAt: string | null; items: number }[];
  };
  sales?: {
    today: { sales: number; orders: number };
    last7: { sales: number; orders: number };
    prev7: { sales: number; orders: number };
    month: { sales: number; orders: number };
    series: { day: string; sales: number; orders: number }[];
    top: { variantId: string; productId: string | null; name: string; label: string; units: number; revenue: number }[];
  };
  stock?: {
    lowCount: number;
    shortDated: number;
    expired: number;
    low: { variantId: string; name: string; label: string; warehouse: string; available: number; reorderPoint: number | null }[];
  };
}

const money = (kr: number) => `${kr.toLocaleString('sv-SE', { maximumFractionDigits: 0 })} kr`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const variantName = (r: { name: string; label: string }) => `${r.name}${r.label ? ` · ${r.label}` : ''}`;
const ago = (iso: string | null) => {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'nyss';
  if (min < 60) return `${min} min sedan`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} tim sedan`;
  return plural(Math.round(h / 24), 'dag sedan', 'dagar sedan');
};
const longDate = (day: string) => {
  const text = new Date(`${day}T12:00:00`).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

function Panel({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="admin-panel">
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

function Change({ now, before }: { now: number; before: number }) {
  if (!before && !now) return <span>Ingen försäljning de senaste två veckorna</span>;
  if (!before) return <span>Ingen försäljning veckan innan</span>;
  const pct = Math.round(((now - before) / before) * 100);
  return (
    <span className={pct >= 0 ? 'overview-up' : 'overview-down'}>
      {pct >= 0 ? '↑' : '↓'} {Math.abs(pct)} % mot veckan innan
    </span>
  );
}

function Spark({ series }: { series: { day: string; sales: number; orders: number }[] }) {
  const max = Math.max(...series.map((d) => d.sales), 0);
  return (
    <div className="overview-spark" role="img" aria-label="Försäljning de senaste 14 dagarna">
      {series.map((d) => (
        <span key={d.day} style={{ height: `${max ? Math.max(d.sales ? 6 : 2, (d.sales / max) * 100) : 2}%` }} title={`${d.day}: ${money(d.sales)} · ${plural(d.orders, 'order', 'ordrar')}`} />
      ))}
    </div>
  );
}

export function OverviewView({ go }: { go: (path: string) => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    fetch(api('/admin/overview'))
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((body as { error?: string }).error ?? 'Översikten kunde inte hämtas.');
        setData(body as Overview);
        setError('');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
    // Nya ordrar: uppdatera siffrorna av sig själva.
    window.addEventListener(ORDERS_CHANGED, load);
    return () => window.removeEventListener(ORDERS_CHANGED, load);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const o = data?.orders;
  const s = data?.sales;
  const st = data?.stock;
  const todo = [
    o && { label: 'Att skicka', value: o.toShip, foot: o.toShip ? 'Betalda ordrar som väntar' : 'Allt är skickat', href: '/admin/order', tone: o.toShip ? 'info' : 'good', testId: 'todo-to-ship' },
    o && { label: 'Väntar på betalning', value: o.unpaid, foot: 'Avbryts själv efter 30 min', href: '/admin/order?flik=unpaid', tone: 'muted', testId: 'todo-unpaid' },
    st && (st.shortDated || st.expired) ? { label: 'Bäst före', value: st.shortDated + st.expired, foot: st.expired ? `${plural(st.expired, 'parti har', 'partier har')} gått ut` : 'Partier som snart går ut', href: '/admin/partier?status=snart', tone: st.expired ? 'warn' : 'info', testId: 'todo-best-before' } : null,
    st && { label: 'Lågt saldo', value: st.lowCount, foot: st.lowCount ? 'Dags att beställa mer' : 'Inget behöver beställas', href: '/admin/saldo?lagt=1', tone: st.lowCount ? 'warn' : 'good', testId: 'todo-low-stock' },
  ].filter(Boolean) as { label: string; value: number; foot: string; href: string; tone: string; testId: string }[];

  return (
    <>
      <PageHeading
        kicker={data ? longDate(data.today) : 'Översikt'}
        title="Dagens läge"
        description="Det som behöver göras idag och hur försäljningen går."
        actions={
          <button type="button" className="admin-btn" onClick={load} disabled={loading} data-testid="button-refresh-overview">
            {loading ? 'Uppdaterar …' : 'Uppdatera'}
          </button>
        }
      />
      {error && (
        <div className="admin-inline-message" role="alert">
          {error}
        </div>
      )}

      {todo.length > 0 && (
        <div className={`admin-grid ${todo.length === 3 ? 'three' : 'two'}`}>
          {todo.map((t) => (
            <button key={t.label} type="button" className={`ops-summary-link overview-todo tone-${t.tone}`} onClick={() => go(t.href)} data-testid={t.testId}>
              <span>{t.label}</span>
              <strong>{t.value}</strong>
              <span>
                {t.foot} · Visa →
              </span>
            </button>
          ))}
        </div>
      )}

      {s && (
        <div className="admin-grid three admin-stat-grid">
          <div className="admin-panel admin-stat" data-testid="overview-sales-today">
            <span className="admin-stat-label">Försäljning idag</span>
            <strong>{money(s.today.sales)}</strong>
            <div className="admin-stat-foot">{plural(s.today.orders, 'order', 'ordrar')}{o ? ` · ${plural(o.shippedToday, 'skickad', 'skickade')}` : ''}</div>
          </div>
          <div className="admin-panel admin-stat" data-testid="overview-sales-week">
            <span className="admin-stat-label">Senaste 7 dagarna</span>
            <strong>{money(s.last7.sales)}</strong>
            <div className="admin-stat-foot">
              <Change now={s.last7.sales} before={s.prev7.sales} />
            </div>
            <Spark series={s.series} />
          </div>
          <div className="admin-panel admin-stat" data-testid="overview-sales-month">
            <span className="admin-stat-label">Den här månaden</span>
            <strong>{money(s.month.sales)}</strong>
            <div className="admin-stat-foot">
              {plural(s.month.orders, 'order', 'ordrar')}
              {s.month.orders > 0 && ` · snitt ${money(s.month.sales / s.month.orders)}`}
            </div>
          </div>
        </div>
      )}

      {data && (o || s || st) && (
        <div className="admin-grid dashboard overview-grid">
          {o ? (
            <Panel
              title="Att skicka"
              subtitle="Äldsta först. Klicka på en order för att skicka den."
              action={
                <button type="button" className="admin-btn small" onClick={() => go('/admin/order')} data-testid="button-all-orders">
                  Alla ordrar
                </button>
              }
            >
              {o.queue.length === 0 ? (
                <p className="admin-muted overview-empty">Inga ordrar väntar på att skickas. Bra jobbat!</p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table" data-testid="table-picking-queue">
                    <thead>
                      <tr>
                        <th scope="col">Order</th>
                        <th scope="col">Kund</th>
                        <th scope="col">Varor</th>
                        <th scope="col">Betald</th>
                        <th scope="col" className="num">Summa</th>
                      </tr>
                    </thead>
                    <tbody>
                      {o.queue.map((q) => (
                        <tr key={q.id} {...rowLink(() => go(`/admin/order/${q.id}`), `Öppna order ${q.number}`)} data-testid={`row-queue-${q.number}`}>
                          <td>
                            <strong>{q.number}</strong>
                          </td>
                          <td>{q.name}</td>
                          <td>{q.items} st</td>
                          <td>{ago(q.paidAt)}</td>
                          <td className="num">{money(q.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {o.toShip > o.queue.length && <p className="admin-muted">Och {o.toShip - o.queue.length} till.</p>}
            </Panel>
          ) : (
            s && <TopList s={s} go={go} />
          )}
          <div className="admin-grid">
            {o && s && <TopList s={s} go={go} />}
            {st && (
              <Panel
                title="Lågt saldo"
                subtitle="Varor på eller under beställningspunkten"
                action={
                  <button type="button" className="admin-btn small" onClick={() => go('/admin/saldo?lagt=1')} data-testid="button-stock-list">
                    Saldo
                  </button>
                }
              >
                {st.low.length === 0 ? (
                  <p className="admin-muted overview-empty">Inget har lågt saldo. Sätt en beställningspunkt på en vara under Lager → Saldo så varnar vi här.</p>
                ) : (
                  <ul className="overview-list">
                    {st.low.map((l) => (
                      <li key={`${l.variantId}-${l.warehouse}`}>
                        <button type="button" onClick={() => go(`/admin/saldo/${l.variantId}`)}>
                          <span>
                            <strong>{variantName(l)}</strong>
                            <small>{l.warehouse}</small>
                          </span>
                          <span className="admin-status bad">{l.available} st</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {st.lowCount > st.low.length && <p className="admin-muted">Och {st.lowCount - st.low.length} till.</p>}
              </Panel>
            )}
          </div>
        </div>
      )}

      {data && !o && !s && !st && <p className="admin-muted">Välj något i menyn till vänster för att börja.</p>}
    </>
  );
}

function TopList({ s, go }: { s: NonNullable<Overview['sales']>; go: (path: string) => void }) {
  return (
    <Panel title="Mest sålda" subtitle="Senaste 30 dagarna">
      {s.top.length === 0 ? (
        <p className="admin-muted overview-empty">Inget sålt de senaste 30 dagarna.</p>
      ) : (
        <ol className="overview-list overview-top">
          {s.top.map((t) => (
            <li key={t.variantId}>
              <button type="button" onClick={() => (t.productId ? go(`/admin/produkter/${t.productId}`) : undefined)}>
                <span>
                  <strong>{variantName(t)}</strong>
                  <small>{money(t.revenue)}</small>
                </span>
                <span className="overview-units">{t.units} st</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
