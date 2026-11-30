/**
 * Admin → Översikt: dagens läge från riktiga ordrar och lagret.
 * Varje del skickas bara till roller som får se den (ordrar, försäljning, lager).
 */
import { inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { can, type Permission } from '../../../web/src/data/adminRoles.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { currentActor } from '../lib/adminAuth.ts';
import { cancelExpired } from '../lib/orders.ts';
import { orderState } from './adminOrders.ts';
import { variantNames } from './adminStock.ts';
import { dayOf } from './adminReports.ts';
import { expiredByLevel } from '../lib/batches.ts';
import { batchState, swedishToday } from '../../../web/src/data/batches.ts';

const SOLD = new Set(['captured', 'authorized', 'partially_refunded']);
const kr = (ore: number) => Math.round(ore) / 100;
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export function adminOverviewRoutes(db: Db) {
  const app = new Hono();

  app.get('/admin/overview', async (c) => {
    const role = currentActor()?.role;
    // Utan inloggning (bara i tester) visas allt.
    const allowed = (p: Permission) => !role || can(role, p);
    const today = dayOf(new Date().toISOString());
    const out: Record<string, unknown> = { today };

    const needOrders = allowed('orders') || allowed('reports');
    if (needOrders) await cancelExpired(db);
    const orders = needOrders ? await db.select().from(s.orders) : [];

    if (allowed('orders')) {
      const toShip = orders.filter((o) => orderState(o) === 'to_ship').sort((a, b) => (a.paidAt ?? a.createdAt).localeCompare(b.paidAt ?? b.createdAt));
      const unpaid = orders.filter((o) => orderState(o) === 'unpaid');
      const ids = toShip.slice(0, 6).map((o) => o.id);
      const lines = ids.length ? await db.select({ orderId: s.orderLines.orderId, quantity: s.orderLines.quantity }).from(s.orderLines).where(inArray(s.orderLines.orderId, ids)) : [];
      out.orders = {
        toShip: toShip.length,
        unpaid: unpaid.length,
        shippedToday: orders.filter((o) => o.shippedAt && dayOf(o.shippedAt) === today).length,
        queue: toShip.slice(0, 6).map((o) => ({
          id: o.id,
          number: o.number,
          name: o.shippingAddress?.name ?? o.email,
          total: kr(o.totalOre),
          paidAt: o.paidAt,
          items: lines.filter((l) => l.orderId === o.id).reduce((a, l) => a + l.quantity, 0),
        })),
      };
    }

    if (allowed('reports')) {
      const sold = orders.filter((o) => o.paidAt && (SOLD.has(o.paymentStatus) || (o.paymentStatus === 'refunded' && o.fulfillmentStatus !== 'cancelled'))).map((o) => ({ o, day: dayOf(o.paidAt!) }));
      const between = (from: string, to: string) => {
        const list = sold.filter((x) => x.day >= from && x.day <= to);
        return { sales: kr(list.reduce((a, x) => a + x.o.totalOre, 0)), orders: list.length };
      };
      const days14 = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
      const from30 = addDays(today, -29);
      const recent = sold.filter((x) => x.day >= from30);
      const lines = recent.length ? await db.select().from(s.orderLines).where(inArray(s.orderLines.orderId, recent.map((x) => x.o.id))) : [];
      const byVariant = new Map<string, { units: number; revenue: number }>();
      for (const l of lines) {
        const r = byVariant.get(l.variantId) ?? { units: 0, revenue: 0 };
        r.units += l.quantity;
        r.revenue += l.lineTotalOre - l.discountOre;
        byVariant.set(l.variantId, r);
      }
      const top = [...byVariant.entries()].sort((a, b) => b[1].units - a[1].units || b[1].revenue - a[1].revenue).slice(0, 5);
      const names = new Map((await variantNames(db, top.length ? top.map(([id]) => id) : ['-'])).map((n) => [n.id, n]));
      out.sales = {
        today: between(today, today),
        last7: between(addDays(today, -6), today),
        prev7: between(addDays(today, -13), addDays(today, -7)),
        month: between(`${today.slice(0, 7)}-01`, today),
        series: days14.map((d) => ({ day: d, ...between(d, d) })),
        top: top.map(([id, r]) => ({ variantId: id, productId: names.get(id)?.familyId ?? null, name: names.get(id)?.product ?? id, label: names.get(id)?.label ?? '', units: r.units, revenue: kr(r.revenue) })),
      };
    }

    if (allowed('stock')) {
      const [levels, warehouses, expired, batches] = await Promise.all([db.select().from(s.stockLevels), db.select().from(s.warehouses), expiredByLevel(db), db.select().from(s.batches)]);
      const today = swedishToday();
      const states = batches.map((b) => batchState(b, today));
      const low = levels
        .map((l) => ({ l, available: Math.max(0, l.onHand - l.reserved - l.blocked - (expired.get(`${l.variantId}|${l.warehouseId}`) ?? 0)) }))
        .filter(({ l, available }) => l.reorderPoint !== null && available <= l.reorderPoint)
        .sort((a, b) => a.available - b.available);
      const names = new Map((await variantNames(db, low.length ? low.map(({ l }) => l.variantId) : ['-'])).map((n) => [n.id, n]));
      out.stock = {
        lowCount: low.length,
        /** Partier som går ut inom kort, och partier som redan gått ut men står kvar. */
        shortDated: states.filter((x) => x === 'short').length,
        expired: states.filter((x) => x === 'expired').length,
        low: low.slice(0, 6).map(({ l, available }) => ({
          variantId: l.variantId,
          name: names.get(l.variantId)?.product ?? l.variantId,
          label: names.get(l.variantId)?.label ?? '',
          warehouse: warehouses.find((w) => w.id === l.warehouseId)?.name ?? l.warehouseId,
          available,
          reorderPoint: l.reorderPoint,
        })),
      };
    }

    return c.json(out);
  });

  return app;
}
