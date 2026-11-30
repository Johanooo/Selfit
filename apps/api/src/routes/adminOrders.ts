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
import { createManualOrder, lastCustomerDetails, priceManual } from '../lib/manualOrders.ts';
import { loadOrderAlertSettings, orderPulse, saveOrderAlertSettings } from '../lib/orderAlerts.ts';
import { quoteCart } from './cart.ts';
import { variantNames } from './adminStock.ts';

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
  source: o.source,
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

  // ---------------------------------------------------------------- Notis om nya ordrar

  /** Admin frågar ofta: hur många att skicka, och vilka ordrar har betalats sedan `since`? */
  app.get('/admin/orders/pulse', async (c) => {
    await cancelExpired(db);
    const since = c.req.query('since');
    return c.json(await orderPulse(db, since && /^\d{4}-\d{2}-\d{2}T/.test(since) ? since : null));
  });

  app.get('/admin/order-alerts', async (c) => c.json(await loadOrderAlertSettings(db)));
  app.put('/admin/order-alerts', async (c) => {
    const body = z
      .object({ email: z.boolean(), recipients: z.array(z.string().trim().toLowerCase().email('En e-postadress är inte giltig.')).max(10, 'Högst 10 adresser.') })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const v = { email: body.data.email, recipients: [...new Set(body.data.recipients)] };
    await saveOrderAlertSettings(db, v);
    await logChange(db, { action: 'Inställning ändrad', object: 'Notis om nya ordrar', details: [{ field: 'Mejl till butiken', from: '', to: v.email ? v.recipients.join(', ') || 'företagets e-post' : 'av' }] });
    return c.json(v);
  });

  // ---------------------------------------------------------------- Manuella ordrar

  /** Varor att välja bland: namn, pris i butiken (med kampanj) och hur många som finns. */
  app.get('/admin/orders/manual/variants', async (c) => {
    const names = (await variantNames(db)).filter((n) => n.status === 'active' && n.productStatus !== 'archived');
    const q = await quoteCart(db, { lines: names.map((n) => ({ variantId: n.id, quantity: 1 })) });
    const byId = new Map(q.lines.map((l) => [l.variantId, l]));
    return c.json(
      names.map((n) => {
        const l = byId.get(n.id);
        return { variantId: n.id, sku: n.sku, ean: n.gtin ?? '', product: n.product, label: n.label, priceOre: l && 'unitPriceOre' in l ? l.unitPriceOre : null, available: l?.available ?? 0 };
      }),
    );
  });

  /** Kundens uppgifter från senaste ordern, för att fylla i formuläret. */
  app.get('/admin/orders/manual/customer', async (c) => c.json(await lastCustomerDetails(db, c.req.query('email') ?? '')));

  const manualPrice = z.object({
    lines: z.array(z.object({ variantId: z.string().min(1), quantity: z.number().int().min(1, 'Antal måste vara minst 1.').max(9999), unitPriceOre: z.number().int().min(0, 'Priset kan inte vara negativt.').max(100_000_000).nullable().optional() })).max(100).default([]),
    discount: z.object({ type: z.enum(['amount', 'percent']), value: z.number().min(0).max(100_000_000) }).nullable().optional(),
    shippingMethodId: z.string().nullable().optional(),
    shippingOre: z.number().int().min(0).max(10_000_000).nullable().optional(),
    payment: z.enum(['paid', 'link', 'free']).default('paid'),
  });

  app.post('/admin/orders/manual/quote', async (c) => {
    const body = manualPrice.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    try {
      const p = await priceManual(db, body.data);
      return c.json({
        lines: p.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitPriceOre: l.unitPriceOre, catalogPriceOre: l.catalogPriceOre, lineTotalOre: l.lineTotalOre, discountOre: l.discountOre, depositOre: l.depositOre, available: l.available })),
        shippingMethodId: p.method.id,
        goodsOre: p.goodsOre,
        discountOre: p.discountOre,
        depositOre: p.depositOre,
        shippingOre: p.shippingOre,
        standardShippingOre: p.standardShippingOre,
        vatOre: p.vatOre,
        totalOre: p.totalOre,
      });
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Lägg en order för hand. */
  app.post('/admin/orders/manual', async (c) => {
    const text = (max: number, msg: string) => z.string({ message: msg }).trim().min(1, msg).max(max);
    const body = manualPrice
      .extend({
        customer: z.object({
          email: z.string().trim().email('Ange kundens e-postadress.').max(200),
          phone: z.string().trim().regex(/^[+\d][\d\s-]{6,19}$/, 'Ange ett telefonnummer, t.ex. 070-123 45 67.'),
          firstName: text(60, 'Ange förnamn.'),
          lastName: text(60, 'Ange efternamn.'),
          address: text(120, 'Ange gatuadress.'),
          zip: z.string().trim().regex(/^\d{3}\s?\d{2}$/, 'Ange postnummer med fem siffror.'),
          city: text(60, 'Ange ort.'),
        }),
        reason: text(200, 'Skriv varför ordern läggs för hand, t.ex. Beställning på telefon.'),
        paymentNote: z.string().trim().max(100).optional(),
        originalOrderNumber: z.string().trim().max(40).optional(),
        notify: z.boolean().default(true),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    try {
      const o = await createManualOrder(db, body.data);
      // Orderbekräftelse direkt om ordern redan är betald eller kostnadsfri. Med betallänk skickas den när kunden betalar.
      if (body.data.notify && o.payment !== 'link') queueOrderEmail(db, o.id, 'order_confirmation', originFrom(c));
      await logChange(db, { action: 'Manuell order skapad', object: `Order: ${o.number}`, details: [{ field: 'Orsak', from: '', to: body.data.reason }, { field: 'Totalt', from: '', to: `${(o.totalOre / 100).toLocaleString('sv-SE')} kr` }] });
      const paymentUrl = o.payment === 'link' ? `${originFrom(c)}/kassa/betala?order=${encodeURIComponent(o.number)}&t=${encodeURIComponent(o.accessToken)}` : null;
      return c.json({ id: o.id, number: o.number, totalOre: o.totalOre, paymentUrl });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.get('/admin/orders/:id', async (c) => {
    const d = await orderDetail(db, c.req.param('id'));
    if (!d) return c.json({ error: 'Ordern finns inte.' }, 404);
    const { accessToken: _token, ...order } = d.order;
    const [customer] = d.order.customerId ? await db.select().from(s.customers).where(eq(s.customers.id, d.order.customerId)) : [];
    const [original] = d.order.originalOrderId ? await db.select({ id: s.orders.id, number: s.orders.number }).from(s.orders).where(eq(s.orders.id, d.order.originalOrderId)) : [];
    // Betallänk för manuella ordrar som väntar på betalning (kan kopieras och skickas till kunden).
    const paymentUrl = d.order.source === 'manual' && d.order.paymentStatus === 'pending' && d.order.fulfillmentStatus !== 'cancelled' && d.order.accessToken ? `${originFrom(c)}/kassa/betala?order=${encodeURIComponent(d.order.number)}&t=${encodeURIComponent(d.order.accessToken)}` : null;
    // Smak och förpackning på varje rad, och fraktbolaget för det fraktsätt kunden valde.
    const labels = new Map((await variantNames(db, d.lines.length ? d.lines.map((l) => l.variantId) : ['-'])).map((n) => [n.id, n.label]));
    const [method] = d.order.shippingMethodId ? await db.select({ carrier: s.shippingMethods.carrier }).from(s.shippingMethods).where(eq(s.shippingMethods.id, d.order.shippingMethodId)) : [];
    return c.json({ order: { ...order, state: orderState(order), shippingCarrier: method?.carrier ?? null }, lines: d.lines.map((l) => ({ ...l, label: labels.get(l.variantId) ?? '' })), events: d.events, customer: customer ?? null, original: original ?? null, paymentUrl, returns: await returnOptions(db, d.order, d.lines), returnReasons: RETURN_REASONS });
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
