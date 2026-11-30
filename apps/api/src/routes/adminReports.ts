/**
 * Admin → Rapporter: räknar på de riktiga ordrarna, inköpspriserna och lagersaldot.
 *
 * Vad räknas som "sålt"? Ordrar som är betalda under perioden och inte har återbetalats.
 * Återbetalningar visas för sig (räknas på dagen de gjordes).
 * Datum räknas i svensk tid (Europe/Stockholm). Alla belopp räknas i öre och skickas i kr.
 */
import { inArray, isNotNull } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { variantNames } from './adminStock.ts';
import { expiredByLevel } from '../lib/batches.ts';

const swedishDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' });
/** ISO-tid → datum i svensk tid, t.ex. "2026-11-29". */
export const dayOf = (iso: string) => swedishDay.format(new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`));

const isDate = (v: string | undefined): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)));
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const kr = (ore: number) => Math.round(ore) / 100;
const SOLD = new Set(['captured', 'authorized', 'partially_refunded']);

export function adminReportRoutes(db: Db) {
  const app = new Hono();

  app.get('/admin/reports', async (c) => {
    const todayStr = dayOf(new Date().toISOString());
    let from = c.req.query('from');
    let to = c.req.query('to');
    if (!isDate(from)) from = `${todayStr.slice(0, 7)}-01`;
    if (!isDate(to)) to = todayStr;
    if (from > to) [from, to] = [to, from];
    if (addDays(from, 366) < to) return c.json({ error: 'Välj en period på högst ett år.' }, 400);

    // Alla betalda ordrar (behövs även för att se om en kund har handlat förut).
    const paid = await db.select().from(s.orders).where(isNotNull(s.orders.paidAt));
    const inPeriod = (iso: string | null) => {
      if (!iso) return false;
      const d = dayOf(iso);
      return d >= from! && d <= to!;
    };
    // En order som returnerats är fortfarande en försäljning den dagen den betalades. Återbetalningen räknas för sig, den dagen returen gjordes.
    const isSale = (o: (typeof paid)[number]) => SOLD.has(o.paymentStatus) || (o.paymentStatus === 'refunded' && o.fulfillmentStatus !== 'cancelled');
    const sold = paid.filter((o) => isSale(o) && inPeriod(o.paidAt));
    const cancelledRefunds = paid.filter((o) => o.paymentStatus === 'refunded' && o.fulfillmentStatus === 'cancelled' && inPeriod(o.cancelledAt));
    const returnRefunds = (await db.select().from(s.returns)).filter((r) => r.refundOre > 0 && inPeriod(r.createdAt));

    const lines = sold.length ? await db.select().from(s.orderLines).where(inArray(s.orderLines.orderId, sold.map((o) => o.id))) : [];
    const paidDay = new Map(sold.map((o) => [o.id, dayOf(o.paidAt!)]));

    // Inköpspris som gällde den dagen ordern betalades.
    const variantIds = [...new Set(lines.map((l) => l.variantId))];
    const [levels, expired] = await Promise.all([db.select().from(s.stockLevels), expiredByLevel(db)]);
    const allIds = [...new Set([...variantIds, ...levels.map((l) => l.variantId)])];
    const costRows = allIds.length ? await db.select().from(s.purchaseCosts).where(inArray(s.purchaseCosts.variantId, allIds)) : [];
    const costsOf = new Map<string, { validFrom: string; amountOre: number; createdAt: string }[]>();
    for (const r of costRows) costsOf.set(r.variantId, [...(costsOf.get(r.variantId) ?? []), r]);
    for (const list of costsOf.values()) list.sort((a, b) => b.validFrom.localeCompare(a.validFrom) || b.createdAt.localeCompare(a.createdAt));
    const costOn = (variantId: string, day: string) => costsOf.get(variantId)?.find((r) => r.validFrom <= day)?.amountOre ?? null;

    // ---- Nyckeltal
    const sum = (list: typeof sold, key: 'totalOre' | 'vatOre' | 'depositOre' | 'shippingOre' | 'discountOre') => list.reduce((a, o) => a + o[key], 0);
    const goodsExVat = lines.reduce((a, l) => a + l.lineTotalOre - l.discountOre - l.vatOre, 0);
    const units = lines.reduce((a, l) => a + l.quantity, 0);
    const total = sum(sold, 'totalOre');

    // ---- Per dag (eller månad när perioden är lång)
    const byMonth = addDays(from, 62) < to;
    const buckets: { key: string; label: string; total: number; orders: number }[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const key = byMonth ? d.slice(0, 7) : d;
      if (!buckets.length || buckets[buckets.length - 1].key !== key) buckets.push({ key, label: key, total: 0, orders: 0 });
    }
    const bucketOf = new Map(buckets.map((b) => [b.key, b]));
    for (const o of sold) {
      const d = paidDay.get(o.id)!;
      const b = bucketOf.get(byMonth ? d.slice(0, 7) : d);
      if (b) {
        b.total += o.totalOre;
        b.orders += 1;
      }
    }

    // ---- Per variant
    const names = new Map((await variantNames(db, allIds.length ? allIds : ['-'])).map((n) => [n.id, n]));
    type Row = { variantId: string; productId: string | null; name: string; label: string; sku: string; units: number; revenue: number; cost: number; missingCost: boolean };
    const rows = new Map<string, Row>();
    for (const l of lines) {
      const n = names.get(l.variantId);
      const r = rows.get(l.variantId) ?? { variantId: l.variantId, productId: n?.familyId ?? null, name: n?.product ?? l.name, label: n?.label ?? '', sku: l.sku, units: 0, revenue: 0, cost: 0, missingCost: false };
      r.units += l.quantity;
      r.revenue += l.lineTotalOre - l.discountOre - l.vatOre;
      const unitCost = costOn(l.variantId, paidDay.get(l.orderId)!);
      if (unitCost === null) r.missingCost = true;
      else r.cost += unitCost * l.quantity;
      rows.set(l.variantId, r);
    }
    const products = [...rows.values()].map((r) => ({
      ...r,
      revenue: kr(r.revenue),
      cost: r.missingCost ? null : kr(r.cost),
      margin: r.missingCost ? null : kr(r.revenue - r.cost),
      marginPercent: r.missingCost || !r.revenue ? null : Math.round(((r.revenue - r.cost) / r.revenue) * 1000) / 10,
    }));
    const withCost = [...rows.values()].filter((r) => !r.missingCost);
    const marginOre = withCost.reduce((a, r) => a + r.revenue - r.cost, 0);
    const revenueWithCost = withCost.reduce((a, r) => a + r.revenue, 0);

    // ---- Rabatter
    const discounts = new Map<string, { label: string; orders: number; amount: number }>();
    for (const o of sold.filter((o) => o.discountOre > 0)) {
      const label = o.discountCode ? `Kod ${o.discountCode}` : (o.discountLabel ?? 'Rabatt');
      const d = discounts.get(label) ?? { label, orders: 0, amount: 0 };
      d.orders += 1;
      d.amount += o.discountOre;
      discounts.set(label, d);
    }

    // ---- Kunder: hur många handlade, och hur många av dem hade handlat förut?
    const firstPaid = new Map<string, string>();
    for (const o of paid.filter((o) => isSale(o) || o.paymentStatus === 'refunded')) {
      const email = o.email.toLowerCase();
      const d = dayOf(o.paidAt!);
      if (!firstPaid.has(email) || d < firstPaid.get(email)!) firstPaid.set(email, d);
    }
    const buyers = [...new Set(sold.map((o) => o.email.toLowerCase()))];
    const returning = buyers.filter((e) => firstPaid.get(e)! < from!).length;
    const ordersPer = new Map<string, number>();
    for (const o of sold) ordersPer.set(o.email.toLowerCase(), (ordersPer.get(o.email.toLowerCase()) ?? 0) + 1);

    // ---- Lager (just nu, inte för perioden)
    const warehouses = await db.select().from(s.warehouses);
    const stockByWarehouse = warehouses.map((w) => {
      const own = levels.filter((l) => l.warehouseId === w.id && l.onHand > 0);
      let value = 0;
      let missing = 0;
      for (const l of own) {
        const cost = costOn(l.variantId, todayStr);
        if (cost === null) missing += 1;
        else value += cost * l.onHand;
      }
      return { id: w.id, name: w.name, units: own.reduce((a, l) => a + l.onHand, 0), value: kr(value), missingCost: missing };
    });
    const low = levels
      .map((l) => ({ l, available: Math.max(0, l.onHand - l.reserved - l.blocked - (expired.get(`${l.variantId}|${l.warehouseId}`) ?? 0)) }))
      .filter(({ l, available }) => l.reorderPoint !== null && available <= l.reorderPoint)
      .map(({ l, available }) => {
        const n = names.get(l.variantId);
        return { variantId: l.variantId, name: n?.product ?? l.variantId, label: n?.label ?? '', sku: n?.sku ?? '', warehouse: warehouses.find((w) => w.id === l.warehouseId)?.name ?? l.warehouseId, available, reorderPoint: l.reorderPoint };
      })
      .sort((a, b) => a.available - b.available);

    return c.json({
      from,
      to,
      groupedBy: byMonth ? 'month' : 'day',
      totals: {
        orders: sold.length,
        sales: kr(total),
        goodsExVat: kr(goodsExVat),
        vat: kr(sum(sold, 'vatOre')),
        deposit: kr(sum(sold, 'depositOre')),
        shipping: kr(sum(sold, 'shippingOre')),
        discounts: kr(sum(sold, 'discountOre')),
        refunds: kr(cancelledRefunds.reduce((a, o) => a + o.totalOre, 0) + returnRefunds.reduce((a, r) => a + r.refundOre, 0)),
        refundCount: cancelledRefunds.length + returnRefunds.length,
        averageOrder: sold.length ? kr(total / sold.length) : 0,
        units,
        margin: kr(marginOre),
        marginPercent: revenueWithCost ? Math.round((marginOre / revenueWithCost) * 1000) / 10 : null,
        missingCost: products.filter((p) => p.cost === null).length,
      },
      series: buckets.map((b) => ({ key: b.key, total: kr(b.total), orders: b.orders })),
      products: products.sort((a, b) => b.units - a.units || b.revenue - a.revenue),
      discounts: [...discounts.values()].map((d) => ({ ...d, amount: kr(d.amount) })).sort((a, b) => b.orders - a.orders),
      customers: {
        buyers: buyers.length,
        returning,
        new: buyers.length - returning,
        repeatInPeriod: [...ordersPer.values()].filter((n) => n > 1).length,
      },
      stock: { warehouses: stockByWarehouse.filter((w) => w.units > 0 || w.id === 'wh_own'), totalValue: kr(stockByWarehouse.reduce((a, w) => a + w.value * 100, 0)), missingCost: stockByWarehouse.reduce((a, w) => a + w.missingCost, 0), low },
    });
  });

  return app;
}
