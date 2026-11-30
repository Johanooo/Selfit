/**
 * Notis till butiken om nya ordrar:
 * - Admin frågar var 20:e sekund om det kommit nya betalda ordrar (pulse) och visar en notis med ljud.
 * - Ett mejl skickas till butikens adresser när en order betalas (fungerar även när Admin är stängd).
 * Ordrar som läggs för hand i Admin räknas inte som nya (någon i butiken har ju just lagt dem).
 */
import { and, desc, eq, gt, inArray, isNotNull, ne } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { readSettings } from '../routes/settings.ts';
import { sendMail } from './mail.ts';
import { orderEvent } from './orders.ts';

export interface OrderAlertSettings {
  /** Skicka mejl till butiken när en order betalas. */
  email: boolean;
  /** Vilka adresser som får mejlet. Tomt = företagets e-post (Företagsuppgifter). */
  recipients: string[];
}
const DEFAULTS: OrderAlertSettings = { email: true, recipients: [] };

export async function loadOrderAlertSettings(db: Db): Promise<OrderAlertSettings> {
  const [row] = await db.select().from(s.siteSettings).where(eq(s.siteSettings.key, 'orderAlerts'));
  const v = (row?.value ?? {}) as Partial<OrderAlertSettings>;
  return { email: v.email ?? DEFAULTS.email, recipients: Array.isArray(v.recipients) ? v.recipients.filter((x) => typeof x === 'string') : [] };
}

export async function saveOrderAlertSettings(db: Db, v: OrderAlertSettings) {
  const now = new Date().toISOString();
  await db
    .insert(s.siteSettings)
    .values({ key: 'orderAlerts', value: v as unknown as Record<string, unknown>, updatedAt: now })
    .onConflictDoUpdate({ target: s.siteSettings.key, set: { value: v as unknown as Record<string, unknown>, updatedAt: now } });
}

/** Läget just nu, och betalda ordrar sedan `since` (för notisen i Admin). */
export async function orderPulse(db: Db, since: string | null) {
  const open = await db
    .select({ paymentStatus: s.orders.paymentStatus, fulfillmentStatus: s.orders.fulfillmentStatus })
    .from(s.orders)
    .where(inArray(s.orders.fulfillmentStatus, ['unfulfilled', 'on_hold', 'picked', 'sent_to_warehouse']));
  const toShip = open.filter((o) => o.paymentStatus === 'captured' || o.paymentStatus === 'not_required').length;
  const unpaid = open.filter((o) => o.paymentStatus === 'pending').length;
  const [latest] = await db
    .select({ paidAt: s.orders.paidAt })
    .from(s.orders)
    .where(and(isNotNull(s.orders.paidAt), ne(s.orders.source, 'manual')))
    .orderBy(desc(s.orders.paidAt))
    .limit(1);
  const fresh = since
    ? await db
        .select()
        .from(s.orders)
        .where(and(isNotNull(s.orders.paidAt), gt(s.orders.paidAt, since), ne(s.orders.source, 'manual')))
        .orderBy(desc(s.orders.paidAt))
        .limit(20)
    : [];
  return {
    toShip,
    unpaid,
    latestPaidAt: latest?.paidAt ?? null,
    newOrders: fresh.map((o) => ({ id: o.id, number: o.number, total: o.totalOre / 100, name: o.shippingAddress?.name ?? o.email, paidAt: o.paidAt })),
  };
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const kr = (ore: number) => `${(ore / 100).toLocaleString('sv-SE', { minimumFractionDigits: ore % 100 ? 2 : 0, maximumFractionDigits: 2 })} kr`;

/** Mejlar butiken om en ny betald order. Sparas i orderns historik så att man ser om det gick iväg. */
export async function sendStoreOrderAlert(db: Db, orderId: string, origin: string) {
  const cfg = await loadOrderAlertSettings(db);
  if (!cfg.email) return null;
  const settings = await readSettings(db);
  const to = cfg.recipients.length ? cfg.recipients : settings.company.email ? [settings.company.email] : [];
  if (!to.length) return null;
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, orderId));
  if (!o || o.source === 'manual') return null;
  const lines = await db.select().from(s.orderLines).where(eq(s.orderLines.orderId, o.id));
  const brand = settings.company.brand || 'SELFIT';
  const url = `${origin}/admin/order/${o.id}`;
  const name = o.shippingAddress?.name ?? o.email;
  const subject = `Ny order ${o.number} · ${kr(o.totalOre)} · ${name}`;
  const text = [
    `Ny order i ${brand}!`,
    '',
    `Order ${o.number} · ${kr(o.totalOre)}`,
    `Kund: ${name} (${o.email})`,
    `Frakt: ${o.shippingMethodName ?? ''}`,
    '',
    ...lines.map((l) => `${l.quantity} × ${l.name} (${l.sku})`),
    '',
    `Öppna ordern: ${url}`,
  ].join('\n');
  const html = `<!DOCTYPE html><html lang="sv"><body style="margin:0;padding:24px;background:#f4f2f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:24px">
<h1 style="margin:0 0 6px;font-size:20px;color:#111">Ny order ${esc(o.number)}</h1>
<p style="margin:0 0 16px;font-size:15px;color:#333"><strong>${kr(o.totalOre)}</strong> · ${esc(name)} · ${esc(o.shippingMethodName ?? '')}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eee">${lines
    .map((l) => `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;font-size:14px;color:#111"><strong>${l.quantity} ×</strong> ${esc(l.name)} <span style="color:#888">${esc(l.sku)}</span></td></tr>`)
    .join('')}</table>
<p style="margin:20px 0 0"><a href="${esc(url)}" style="display:inline-block;padding:12px 20px;background:#4b2a6b;color:#fff;border-radius:8px;font-weight:700;text-decoration:none">Öppna ordern i Admin</a></p>
</div></body></html>`;
  const results = [];
  for (const addr of to) results.push(await sendMail({ to: addr, subject, html, text, fromName: brand }));
  const failed = results.find((r) => r.status === 'failed');
  const status = failed ? 'failed' : results.every((r) => r.status === 'skipped') ? 'skipped' : 'sent';
  await orderEvent(db, o.id, 'email', { kind: 'store_alert', to: to.join(', '), status, ...(failed && failed.status === 'failed' ? { error: failed.error } : {}) }, 'System');
  return status;
}

const pending = new Set<Promise<unknown>>();
/** Mejlar i bakgrunden, så att kunden inte väntar. */
export function queueStoreOrderAlert(db: Db, orderId: string, origin: string) {
  const p = sendStoreOrderAlert(db, orderId, origin)
    .catch((e) => console.error('Notis om ny order kunde inte skickas:', e))
    .finally(() => pending.delete(p));
  pending.add(p);
}
export const flushStoreAlerts = () => Promise.all([...pending]);
