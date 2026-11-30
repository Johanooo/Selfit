/**
 * Admin → Försäljning: Ordrar och Kunder (riktiga, från kassan).
 */
import { and, count, desc, eq, inArray, like, or, sql, sum } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { currentActor } from '../lib/adminAuth.ts';
import { originFrom, queueOrderEmail, sendOrderEmail } from '../lib/orderEmails.ts';
import { addNote, cancelExpired, cancelOrder, CheckoutError, orderDetail, shipOrder } from '../lib/orders.ts';
import { createReturn, quoteReturn, RETURN_REASONS, returnOptions } from '../lib/returns.ts';

/** Ett enkelt läge för listan: vad behöver göras med ordern? */
export function orderState(o: Pick<typeof s.orders.$inferSelect, 'paymentStatus' | 'fulfillmentStatus'>) {
  if (o.fulfillmentStatus === 'cancelled') return 'cancelled' as const;
  if (o.paymentStatus === 'pending') return 'unpaid' as const;
  if (o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'delivered') return 'shipped' as const;
  return 'to_ship' as const;
}

const listView = (o: typeof s.orders.$inferSelect, items = 0) => ({
  id: o.id,
  number: o.number,
  createdAt: o.createdAt,
  email: o.email,
  name: o.shippingAddress?.name ?? '',
  total: o.totalOre / 100,
  items,
  paymentStatus: o.paymentStatus,
  fulfillmentStatus: o.fulfillmentStatus,
  state: orderState(o),
  shippingMethod: o.shippingMethodName,
  paymentProvider: o.paymentProvider,
});

export function adminOrderRoutes(db: Db) {
  const app = new Hono();
  const fail = (c: { json: (b: unknown, s: number) => Response }, e: unknown) => {
    if (e instanceof CheckoutError) return c.json({ error: e.message }, e.status);
    throw e;
  };

  app.get('/admin/orders', async (c) => {
    await cancelExpired(db);
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const rows = await db
      .select()
      .from(s.orders)
      .where(q ? or(like(sql`lower(${s.orders.number})`, `%${q}%`), like(sql`lower(${s.orders.email})`, `%${q}%`), like(sql`lower(${s.orders.shippingAddress})`, `%${q}%`)) : undefined)
      .orderBy(desc(s.orders.createdAt))
      .limit(500);
    const items = rows.length
      ? await db.select({ orderId: s.orderLines.orderId, n: sum(s.orderLines.quantity) }).from(s.orderLines).where(inArray(s.orderLines.orderId, rows.map((r) => r.id))).groupBy(s.orderLines.orderId)
      : [];
    const itemsBy = new Map(items.map((i) => [i.orderId, Number(i.n ?? 0)]));
    return c.json(rows.map((o) => listView(o, itemsBy.get(o.id) ?? 0)));
  });

  app.get('/admin/orders/:id', async (c) => {
    const d = await orderDetail(db, c.req.param('id'));
    if (!d) return c.json({ error: 'Ordern finns inte.' }, 404);
    const { accessToken: _token, ...order } = d.order;
    const [customer] = d.order.customerId ? await db.select().from(s.customers).where(eq(s.customers.id, d.order.customerId)) : [];
    return c.json({ order: { ...order, state: orderState(order) }, lines: d.lines, events: d.events, customer: customer ?? null, returns: await returnOptions(db, d.order, d.lines), returnReasons: RETURN_REASONS });
  });

  // ---------------------------------------------------------------- Returer

  const returnLines = z.array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().min(0).max(100000), restock: z.boolean().default(true) })).max(200).default([]);

  /** Räknar ut vad en retur blir (visas innan den sparas). */
  app.post('/admin/orders/:id/returns/quote', async (c) => {
    const body = z.object({ lines: returnLines, refundShipping: z.boolean().default(false) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const [o] = await db.select().from(s.orders).where(eq(s.orders.id, c.req.param('id')));
    if (!o) return c.json({ error: 'Ordern finns inte.' }, 404);
    try {
      const q = await quoteReturn(db, o, body.data);
      return c.json({ goodsOre: q.goodsOre, shippingOre: q.shippingOre, suggestedOre: q.suggestedOre });
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Registrera en retur: betala tillbaka (helt eller delvis), lägg tillbaka varor i lagret och mejla kunden. */
  app.post('/admin/orders/:id/returns', async (c) => {
    const body = z
      .object({
        lines: returnLines,
        refundShipping: z.boolean().default(false),
        amountOre: z.number().int('Beloppet får ha högst två decimaler.').min(0, 'Beloppet kan inte vara negativt.').optional(),
        reason: z.string().trim().min(1, 'Välj varför kunden returnerar.').max(80),
        comment: z.string().trim().max(500).optional(),
        notify: z.boolean().default(true),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    try {
      const r = await createReturn(db, c.req.param('id'), body.data);
      if (body.data.notify) queueOrderEmail(db, c.req.param('id'), 'order_returned', originFrom(c));
      const [o] = await db.select({ number: s.orders.number }).from(s.orders).where(eq(s.orders.id, c.req.param('id')));
      await logChange(db, { action: 'Retur registrerad', object: `Order: ${o?.number ?? ''}`, details: [{ field: `Retur ${r.number} (${body.data.reason})`, from: '', to: `${(r.refundOre / 100).toLocaleString('sv-SE')} kr tillbaka` }] });
      return c.json(r);
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Alla returer, senaste först (Admin → Returer). */
  app.get('/admin/returns', async (c) => {
    const list = await db.select().from(s.returns).orderBy(desc(s.returns.createdAt)).limit(500);
    const orders = list.length ? await db.select().from(s.orders).where(inArray(s.orders.id, [...new Set(list.map((r) => r.orderId))])) : [];
    const byId = new Map(orders.map((o) => [o.id, o]));
    return c.json(
      list.map((r) => {
        const o = byId.get(r.orderId);
        return {
          id: r.id,
          number: r.number,
          orderId: r.orderId,
          orderNumber: o?.number ?? '',
          name: o?.shippingAddress?.name ?? '',
          email: o?.email ?? '',
          items: r.lines.reduce((n, l) => n + l.quantity, 0),
          restocked: r.lines.filter((l) => l.restock).reduce((n, l) => n + l.quantity, 0),
          lines: r.lines.map((l) => ({ name: l.name, quantity: l.quantity, restock: l.restock })),
          refund: r.refundOre / 100,
          reason: r.reason,
          comment: r.comment,
          actor: r.actor,
          createdAt: r.createdAt,
        };
      }),
    );
  });

  app.post('/admin/orders/:id/ship', async (c) => {
    const body = z.object({ carrier: z.string().trim().max(40).default(''), trackingNumber: z.string().trim().max(60).default('') }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Kontrollera fälten.' }, 400);
    try {
      await shipOrder(db, c.req.param('id'), body.data);
      queueOrderEmail(db, c.req.param('id'), 'order_shipped', originFrom(c));
      const d = (await orderDetail(db, c.req.param('id')))!;
      await logChange(db, { action: 'Order skickad', object: `Order: ${d.order.number}`, details: body.data.trackingNumber ? [{ field: 'Spårning', from: '', to: `${body.data.carrier} ${body.data.trackingNumber}`.trim() }] : undefined });
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.post('/admin/orders/:id/cancel', async (c) => {
    const body = z.object({ reason: z.string().trim().min(1, 'Skriv varför ordern avbryts.').max(300) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    try {
      const r = await cancelOrder(db, c.req.param('id'), body.data.reason);
      // Bara kunder som har betalat får ett mejl om att ordern är avbruten.
      if (r.refunded) queueOrderEmail(db, c.req.param('id'), 'order_cancelled', originFrom(c));
      const d = (await orderDetail(db, c.req.param('id')))!;
      await logChange(db, { action: 'Order avbruten', object: `Order: ${d.order.number}`, details: [{ field: 'Orsak', from: '', to: body.data.reason }] });
      return c.json({ ok: true, ...r });
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Skicka ett ordermejl igen, t.ex. om kunden inte fick orderbekräftelsen. */
  app.post('/admin/orders/:id/email', async (c) => {
    const body = z.object({ kind: z.enum(['order_confirmation', 'order_shipped', 'order_cancelled', 'order_returned']) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Välj vilket mejl.' }, 400);
    const r = await sendOrderEmail(db, c.req.param('id'), body.data.kind, originFrom(c), { force: true, actor: currentActor()?.name ?? 'Admin' });
    if (!r) return c.json({ error: 'Ordern finns inte.' }, 404);
    if (r.status !== 'sent') return c.json({ error: r.status === 'failed' ? `Mejlet kunde inte skickas: ${r.error}` : r.reason }, r.status === 'failed' ? 502 : 409);
    return c.json({ ok: true });
  });

  app.post('/admin/orders/:id/note', async (c) => {
    const body = z.object({ text: z.string().trim().min(1).max(1000) }).safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: 'Skriv en anteckning.' }, 400);
    await addNote(db, c.req.param('id'), body.data.text);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- Kunder

  app.get('/admin/customers', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const custs = await db
      .select()
      .from(s.customers)
      .where(q ? or(like(sql`lower(${s.customers.email})`, `%${q}%`), like(sql`lower(${s.customers.name})`, `%${q}%`), like(s.customers.phone, `%${q}%`)) : undefined)
      .limit(500);
    const stats = custs.length
      ? await db
          .select({ customerId: s.orders.customerId, n: count(), total: sql<number>`sum(${s.orders.totalOre} - ${s.orders.refundedOre})`, last: sql<string>`max(${s.orders.createdAt})` })
          .from(s.orders)
          .where(and(inArray(s.orders.customerId, custs.map((x) => x.id)), inArray(s.orders.paymentStatus, ['captured', 'partially_refunded'])))
          .groupBy(s.orders.customerId)
      : [];
    const by = new Map(stats.map((x) => [x.customerId, x]));
    return c.json(
      custs
        .map((x) => ({ id: x.id, email: x.email, name: x.name, phone: x.phone, newsletter: Boolean(x.newsletterConsentAt), createdAt: x.createdAt, orders: Number(by.get(x.id)?.n ?? 0), spent: Number(by.get(x.id)?.total ?? 0) / 100, lastOrder: by.get(x.id)?.last ?? null }))
        .sort((a, b) => (b.lastOrder ?? b.createdAt).localeCompare(a.lastOrder ?? a.createdAt)),
    );
  });

  app.get('/admin/customers/:id', async (c) => {
    const [x] = await db.select().from(s.customers).where(eq(s.customers.id, c.req.param('id')));
    if (!x) return c.json({ error: 'Kunden finns inte.' }, 404);
    const orders = await db.select().from(s.orders).where(eq(s.orders.customerId, x.id)).orderBy(desc(s.orders.createdAt));
    return c.json({ customer: { ...x, newsletter: Boolean(x.newsletterConsentAt) }, orders: orders.map((o) => listView(o)) });
  });

  return app;
}
