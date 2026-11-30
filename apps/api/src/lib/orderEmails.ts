/**
 * Ordermejl till kunden: orderbekräftelse, skickad, avbruten och retur.
 * Varje försök sparas i orderns historik, så att man i Admin ser om mejlet gick iväg.
 */
import { desc, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { normalizeEmails, renderEmail, type EmailKind, type EmailOrder, type EmailSettings } from '../../../web/src/data/emails.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { variantNames } from '../routes/adminStock.ts';
import { readSettings } from '../routes/settings.ts';
import { sendMail, type MailResult } from './mail.ts';
import { orderEvent } from './orders.ts';

export async function loadEmailSettings(db: Db): Promise<EmailSettings> {
  const [row] = await db.select().from(s.siteSettings).where(eq(s.siteSettings.key, 'emails'));
  return normalizeEmails(row?.value);
}

/** Butikens adress, t.ex. https://selfit.se. PUBLIC_URL vinner, annars adressen som besökaren använde. */
export function originFrom(c: Context) {
  const fixed = process.env.PUBLIC_URL?.trim().replace(/\/$/, '');
  if (fixed) return fixed;
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host;
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() ?? (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export async function emailContext(db: Db, origin: string, orderUrl: string | null = null) {
  const settings = await readSettings(db);
  const logo = settings.branding.logo;
  return {
    brand: settings.company.brand || 'SELFIT',
    logoUrl: logo && !/\.svg(\?|$)/i.test(logo) ? (logo.startsWith('http') ? logo : `${origin}${logo}`) : null,
    storeUrl: `${origin}/`,
    orderUrl,
    company: { legalName: settings.company.legalName, orgNr: settings.company.orgNr, address: settings.company.address, email: settings.company.email, phone: settings.company.phone },
    replyTo: settings.company.email,
  };
}

export async function emailOrder(db: Db, orderId: string): Promise<{ order: typeof s.orders.$inferSelect; data: EmailOrder } | null> {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, orderId));
  if (!o) return null;
  const lines = await db.select().from(s.orderLines).where(eq(s.orderLines.orderId, o.id));
  // Varianten (smak och förpackning) visas efter produktnamnet, t.ex. "PWO+ Pre-workout · Blåbär · 6-pack".
  const labels = new Map((await variantNames(db, lines.length ? lines.map((l) => l.variantId) : ['-'])).map((n) => [n.id, n.label]));
  const name = o.shippingAddress?.name ?? '';
  return {
    order: o,
    data: {
      number: o.number,
      firstName: name.split(' ')[0] ?? '',
      name,
      email: o.email,
      createdAt: o.createdAt,
      lines: lines.map((l) => ({ name: labels.get(l.variantId) && !l.name.includes(labels.get(l.variantId)!) ? `${l.name} · ${labels.get(l.variantId)}` : l.name, quantity: l.quantity, total: l.lineTotalOre / 100 })),
      goods: o.subtotalOre / 100,
      discount: o.discountOre / 100,
      discountLabel: o.discountCode ?? null,
      deposit: o.depositOre / 100,
      shipping: o.shippingOre / 100,
      shippingMethod: o.shippingMethodName,
      vat: o.vatOre / 100,
      total: o.totalOre / 100,
      address: o.shippingAddress ? { name: o.shippingAddress.name, street: o.shippingAddress.street, postalCode: o.shippingAddress.postalCode, city: o.shippingAddress.city } : null,
      carrier: o.carrier,
      trackingNumber: o.trackingNumber,
      refunded: (o.refundedOre || (o.paymentStatus === 'refunded' ? o.totalOre : 0)) / 100,
    },
  };
}

/** Skickar ett ordermejl och sparar resultatet i orderns historik. */
export async function sendOrderEmail(db: Db, orderId: string, kind: EmailKind, origin: string, opts: { force?: boolean; actor?: string } = {}): Promise<MailResult | null> {
  const templates = await loadEmailSettings(db);
  const t = templates[kind];
  if (!t.enabled && !opts.force) return null;
  const found = await emailOrder(db, orderId);
  if (!found) return null;
  const { order, data } = found;
  if (kind === 'order_returned') {
    // Returmejlet gäller den senaste returen på ordern.
    const [ret] = await db.select().from(s.returns).where(eq(s.returns.orderId, order.id)).orderBy(desc(s.returns.createdAt)).limit(1);
    if (!ret) return { status: 'skipped', reason: 'Ordern har ingen retur.' };
    const named = new Map(data.lines.map((l, i) => [i, l.name]));
    const lines = await db.select().from(s.orderLines).where(eq(s.orderLines.orderId, order.id));
    const nameOf = (lineId: string, fallback: string) => named.get(lines.findIndex((l) => l.id === lineId)) ?? fallback;
    data.refunded = ret.refundOre / 100;
    data.returned = { lines: ret.lines.map((l) => ({ name: nameOf(l.orderLineId, l.name), quantity: l.quantity, total: l.refundOre / 100 })) };
  }
  const orderUrl = order.accessToken ? `${origin}/orderbekraftelse?order=${encodeURIComponent(order.number)}&t=${encodeURIComponent(order.accessToken)}` : null;
  const ctx = await emailContext(db, origin, orderUrl);
  const msg = renderEmail(kind, t, data, ctx);
  const result = await sendMail({ to: order.email, subject: msg.subject, html: msg.html, text: msg.text, fromName: ctx.brand, replyTo: ctx.replyTo });
  await orderEvent(
    db,
    order.id,
    'email',
    { kind, to: order.email, status: result.status, ...(result.status === 'failed' ? { error: result.error } : result.status === 'skipped' ? { reason: result.reason } : {}) },
    opts.actor ?? 'System',
  );
  return result;
}

// Mejl skickas i bakgrunden så att kunden inte behöver vänta på mejlservern.
const pending = new Set<Promise<unknown>>();
export function queueOrderEmail(db: Db, orderId: string, kind: EmailKind, origin: string) {
  const p = sendOrderEmail(db, orderId, kind, origin)
    .catch((e) => console.error('Ordermejl kunde inte skickas:', e))
    .finally(() => pending.delete(p));
  pending.add(p);
}
/** Väntar tills alla mejl i kön är klara (används i tester). */
export const flushMail = () => Promise.all([...pending]);
