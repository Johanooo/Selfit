/**
 * Kassan i butiken: räkna ut ordern, skapa den, betala (test) och visa kundens ordersida.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { originFrom, queueOrderEmail } from '../lib/orderEmails.ts';
import { queueStoreOrderAlert } from '../lib/orderAlerts.ts';
import type { Db } from '../db/client.ts';
import { CheckoutError, createOrder, orderByNumber, orderDetail, payTest, priceCheckout, UNPAID_MINUTES } from '../lib/orders.ts';

const lines = z.array(z.object({ variantId: z.string().min(1), quantity: z.number().int().min(1).max(99) })).min(1, 'Varukorgen är tom.').max(50);
const text = (max: number, msg: string) => z.string().trim().min(1, msg).max(max);

const checkoutInput = z.object({
  lines,
  shippingMethodId: z.string().optional(),
  code: z.string().trim().max(40).nullable().optional(),
  acceptTerms: z.literal(true, { message: 'Du behöver godkänna köpvillkoren.' }),
  newsletter: z.boolean().optional(),
  customer: z.object({
    email: z.string().trim().email('Ange en giltig e-postadress.').max(200),
    phone: z
      .string()
      .trim()
      .regex(/^[+\d][\d\s-]{6,19}$/, 'Ange ett telefonnummer, t.ex. 070-123 45 67.'),
    firstName: text(60, 'Ange förnamn.'),
    lastName: text(60, 'Ange efternamn.'),
    address: text(120, 'Ange gatuadress.'),
    zip: z
      .string()
      .trim()
      .regex(/^\d{3}\s?\d{2}$/, 'Ange postnummer med fem siffror.'),
    city: text(60, 'Ange ort.'),
  }),
});

/** Det kunden får se om sin order (inga interna uppgifter). */
export function publicOrder(d: NonNullable<Awaited<ReturnType<typeof orderDetail>>>) {
  const o = d.order;
  return {
    number: o.number,
    createdAt: o.createdAt,
    email: o.email,
    shippingAddress: o.shippingAddress,
    shippingMethod: o.shippingMethodName,
    paymentStatus: o.paymentStatus,
    paymentProvider: o.paymentProvider,
    fulfillmentStatus: o.fulfillmentStatus,
    carrier: o.carrier,
    trackingNumber: o.trackingNumber,
    discountLabel: o.discountLabel,
    subtotal: o.subtotalOre / 100,
    discount: o.discountOre / 100,
    deposit: o.depositOre / 100,
    shipping: o.shippingOre / 100,
    vat: o.vatOre / 100,
    total: o.totalOre / 100,
    payBefore: o.paymentStatus === 'pending' ? new Date(Date.parse(o.createdAt) + UNPAID_MINUTES * 60_000).toISOString() : null,
    lines: d.lines.map((l) => ({ variantId: l.variantId, name: l.name, sku: l.sku, quantity: l.quantity, unitPrice: l.unitPriceOre / 100, total: l.lineTotalOre / 100, discount: l.discountOre / 100, deposit: l.depositOre / 100 })),
  };
}

export function checkoutRoutes(db: Db) {
  const app = new Hono();
  const fail = (c: { json: (b: unknown, s: number) => Response }, e: unknown) => {
    if (e instanceof CheckoutError) return c.json({ error: e.message, ...e.extra }, e.status);
    throw e;
  };

  /** Förhandsvisning av summan (med rabattkod och frakt), utan att skapa någon order. */
  app.post('/checkout/quote', async (c) => {
    const body = z.object({ lines, shippingMethodId: z.string().optional(), code: z.string().nullable().optional(), email: z.string().optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera varukorgen.' }, 400);
    try {
      const p = await priceCheckout(db, body.data);
      return c.json({ goods: p.goodsOre / 100, discount: p.discountOre / 100, discountLabel: p.discountLabel, discountNote: p.discountNote, deposit: p.depositOre / 100, shipping: p.shippingOre / 100, vat: p.vatOre / 100, total: p.totalOre / 100 });
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Skapar ordern och reserverar varorna. Svarar med var kunden betalar. */
  app.post('/checkout', async (c) => {
    const body = checkoutInput.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      const issue = body.error.issues[0];
      return c.json({ error: issue?.message ?? 'Kontrollera fälten.', field: issue?.path.at(-1) ?? null }, 400);
    }
    try {
      const o = await createOrder(db, { ...body.data, customer: { ...body.data.customer, newsletter: body.data.newsletter } });
      return c.json({ number: o.number, token: o.accessToken, total: o.totalOre / 100, payment: { provider: 'test', url: `/kassa/betala?order=${encodeURIComponent(o.number)}&t=${o.accessToken}` } });
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Testbetalning (tills Kustom eller liknande är kopplad). */
  app.post('/orders/:number/pay-test', async (c) => {
    const body = z.object({ token: z.string().min(10) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Ordern finns inte.' }, 404);
    try {
      const o = await payTest(db, c.req.param('number'), body.data.token);
      queueOrderEmail(db, o.id, 'order_confirmation', originFrom(c));
      queueStoreOrderAlert(db, o.id, originFrom(c));
      return c.json(publicOrder((await orderDetail(db, o.id))!));
    } catch (e) {
      return fail(c, e);
    }
  });

  /** Kundens ordersida (orderbekräftelsen). Kräver den hemliga nyckeln från länken. */
  app.get('/orders/:number', async (c) => {
    const o = await orderByNumber(db, c.req.param('number'));
    if (!o || !o.accessToken || o.accessToken !== c.req.query('t')) return c.json({ error: 'Ordern finns inte.' }, 404);
    return c.json(publicOrder((await orderDetail(db, o.id))!));
  });

  return app;
}
