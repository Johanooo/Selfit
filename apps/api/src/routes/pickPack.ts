/**
 * Lager → Plock och pack (eget lager): ordrar att skicka, vad som ska plockas och vilket parti, packsedel och skicka.
 * Rollen Lager kommer åt det här. Den ser bara det som behövs för paketet: namn, adress, telefon och varor.
 * Inga priser, ingen betalning och ingen e-post.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { currentActor } from '../lib/adminAuth.ts';
import { liveBatches } from '../lib/batches.ts';
import { originFrom, queueOrderEmail } from '../lib/orderEmails.ts';
import { CheckoutError, orderEvent, shipOrder } from '../lib/orders.ts';
import { swedishToday } from '../../../web/src/data/batches.ts';
import { variantNames } from './adminStock.ts';

type Reservation = { variantId: string; warehouseId: string; quantity: number };

/** Ordrar som är betalda (eller kostnadsfria) och inte skickade, äldst först. */
async function ordersToPick(db: Db) {
  const rows = await db
    .select()
    .from(s.orders)
    .where(and(inArray(s.orders.paymentStatus, ['captured', 'not_required']), inArray(s.orders.fulfillmentStatus, ['unfulfilled', 'picked', 'on_hold'])));
  return rows.sort((a, b) => (a.paidAt ?? a.createdAt).localeCompare(b.paidAt ?? b.createdAt));
}

/**
 * Plocklistan. Föreslår parti per rad på samma sätt som när ordern skickas (det som går ut först, aldrig utgånget),
 * och fördelar partierna över ordrarna i tur och ordning så att två ordrar inte får samma burkar.
 */
export async function pickList(db: Db, onlyId?: string) {
  const orders = await ordersToPick(db);
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const [lines, created, methods] = await Promise.all([
    db.select().from(s.orderLines).where(inArray(s.orderLines.orderId, ids)),
    db.select().from(s.orderEvents).where(and(inArray(s.orderEvents.orderId, ids), eq(s.orderEvents.type, 'created'))),
    db.select().from(s.shippingMethods),
  ]);
  const names = new Map((await variantNames(db, [...new Set(lines.map((l) => l.variantId))])).map((n) => [n.id, n]));
  const resOf = new Map(created.map((e) => [e.orderId, ((e.data as { reservations?: Reservation[] } | null)?.reservations ?? []) as Reservation[]]));
  const today = swedishToday();
  // Kvar att fördela per variant och lager: partier (det som går ut först först) och burkar utan parti.
  const pools = new Map<string, { batches: { code: string; bestBefore: string | null; left: number }[]; untracked: number }>();
  const pool = async (variantId: string, warehouseId: string) => {
    const key = `${variantId}|${warehouseId}`;
    if (!pools.has(key)) {
      const bs = (await liveBatches(db, variantId, warehouseId)).filter((b) => !b.bestBefore || b.bestBefore >= today);
      const [lvl] = await db.select().from(s.stockLevels).where(and(eq(s.stockLevels.variantId, variantId), eq(s.stockLevels.warehouseId, warehouseId)));
      const all = (await liveBatches(db, variantId, warehouseId)).reduce((n, b) => n + b.quantity, 0);
      pools.set(key, { batches: bs.map((b) => ({ code: b.code, bestBefore: b.bestBefore, left: b.quantity })), untracked: Math.max(0, (lvl?.onHand ?? 0) - all) });
    }
    return pools.get(key)!;
  };
  const out = [];
  for (const o of orders) {
    const method = methods.find((m) => m.id === o.shippingMethodId);
    const reservations = resOf.get(o.id) ?? [];
    const items = [];
    for (const l of lines.filter((x) => x.orderId === o.id)) {
      const n = names.get(l.variantId);
      const warehouseId = reservations.find((r) => r.variantId === l.variantId)?.warehouseId ?? 'wh_own';
      const p = await pool(l.variantId, warehouseId);
      const take: { code: string | null; bestBefore: string | null; quantity: number }[] = [];
      let left = l.quantity;
      for (const b of p.batches) {
        if (!left) break;
        const q = Math.min(b.left, left);
        if (q <= 0) continue;
        take.push({ code: b.code, bestBefore: b.bestBefore, quantity: q });
        b.left -= q;
        left -= q;
      }
      if (left > 0) {
        const q = Math.min(p.untracked, left);
        if (q > 0) take.push({ code: null, bestBefore: null, quantity: q });
        p.untracked -= q;
        left -= q;
      }
      items.push({ lineId: l.id, variantId: l.variantId, product: n?.product ?? l.name, label: n?.label ?? '', sku: l.sku, ean: n?.gtin ?? '', quantity: l.quantity, batches: take, missing: left });
    }
    if (!onlyId || o.id === onlyId)
      out.push({
        id: o.id,
        number: o.number,
        paidAt: o.paidAt ?? o.createdAt,
        source: o.source,
        status: o.fulfillmentStatus,
        name: o.shippingAddress?.name ?? '',
        phone: o.phone,
        address: o.shippingAddress ? { street: o.shippingAddress.street, postalCode: o.shippingAddress.postalCode, city: o.shippingAddress.city } : null,
        shippingMethod: o.shippingMethodName ?? method?.name ?? '',
        carrier: method?.carrier ?? '',
        items,
        units: items.reduce((n, i) => n + i.quantity, 0),
      });
  }
  return out;
}

export function pickPackRoutes(db: Db) {
  const app = new Hono();
  const fail = (c: { json: (b: unknown, s: number) => Response }, e: unknown) => {
    if (e instanceof CheckoutError) return c.json({ error: e.message }, e.status);
    throw e;
  };

  app.get('/admin/stock-pick', async (c) => c.json(await pickList(db)));

  app.get('/admin/stock-pick/:id', async (c) => {
    const [o] = await pickList(db, c.req.param('id'));
    if (!o) return c.json({ error: 'Ordern finns inte i plocklistan. Den kan redan vara skickad eller avbruten.' }, 404);
    return c.json(o);
  });

  /** Markera som plockad (eller ta bort markeringen). Syns för alla, så att två inte plockar samma order. */
  app.post('/admin/stock-pick/:id/picked', async (c) => {
    const body = z.object({ picked: z.boolean().default(true) }).safeParse(await c.req.json().catch(() => ({})));
    const [o] = await db.select().from(s.orders).where(eq(s.orders.id, c.req.param('id')));
    if (!o || !body.success) return c.json({ error: 'Ordern finns inte.' }, 404);
    if (o.fulfillmentStatus !== 'unfulfilled' && o.fulfillmentStatus !== 'picked') return c.json({ error: 'Ordern kan inte plockas i det här läget.' }, 409);
    await db.update(s.orders).set({ fulfillmentStatus: body.data.picked ? 'picked' : 'unfulfilled' }).where(eq(s.orders.id, o.id));
    await orderEvent(db, o.id, body.data.picked ? 'picked' : 'unpicked', null, currentActor()?.name ?? 'Lager');
    return c.json({ ok: true });
  });

  /** Skicka: varorna dras från saldot (det som går ut först) och kunden får skickad-mejlet. */
  app.post('/admin/stock-pick/:id/ship', async (c) => {
    const body = z.object({ carrier: z.string().trim().max(40).default(''), trackingNumber: z.string().trim().max(60).default('') }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Kontrollera fälten.' }, 400);
    try {
      await shipOrder(db, c.req.param('id'), body.data);
      queueOrderEmail(db, c.req.param('id'), 'order_shipped', originFrom(c));
      const [o] = await db.select().from(s.orders).where(eq(s.orders.id, c.req.param('id')));
      await logChange(db, { action: 'Order skickad', object: `Order: ${o.number}`, details: [{ field: 'Spårning', from: '', to: `${o.carrier ?? ''} ${o.trackingNumber ?? ''}`.trim() || '–' }] });
      return c.json({ ok: true, carrier: o.carrier, trackingNumber: o.trackingNumber });
    } catch (e) {
      return fail(c, e);
    }
  });

  return app;
}
