/**
 * Kundservice i butiken: spåra order och anmäla retur. Kunden anger ordernummer och e-postadressen från köpet.
 * Returanmälan sparas i orderns historik, butiken får ett mejl, och den syns i Admin → Returer tills returen registrerats.
 * Bilder från kunden sparas utanför de publika bilderna och kan bara ses i Admin.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { trackingUrl } from '../../../web/src/data/emails.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { clearAttempts, failedAttempt, tooManyAttempts } from '../lib/adminAuth.ts';
import { loadOrderAlertSettings } from '../lib/orderAlerts.ts';
import { originFrom } from '../lib/orderEmails.ts';
import { orderEvent } from '../lib/orders.ts';
import { sendMail } from '../lib/mail.ts';
import { uploadsDir } from '../lib/paths-data.ts';
import { readSettings } from './settings.ts';
import { variantNames } from './adminStock.ts';

/** "sf 261130 0001" / "SF2611300001" → "SF-261130-0001". */
export function normalizeOrderNumber(raw: string) {
  const v = raw.trim().toUpperCase().replace(/\s+/g, '');
  const m = v.match(/^SF-?(\d{6})-?(\d{4})(-[0-9A-F]{4})?$/);
  return m ? `SF-${m[1]}-${m[2]}${m[3] ?? ''}` : v;
}

const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const photosDir = () => {
  const dir = join(uploadsDir(), '..', 'return-photos');
  mkdirSync(dir, { recursive: true });
  return dir;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ipOf = (c: { req: { header: (n: string) => string | undefined } }) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';

/** Hittar ordern om ordernummer och e-post stämmer. Samma svar för "finns inte" och "fel e-post". */
async function findOrder(db: Db, number: string, email: string) {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.number, normalizeOrderNumber(number)));
  return o && o.email.toLowerCase() === email.trim().toLowerCase() ? o : null;
}

/** Varorna på ordern med smak och förpackning. */
async function linesOf(db: Db, orderId: string) {
  const lines = await db.select().from(s.orderLines).where(eq(s.orderLines.orderId, orderId));
  const labels = new Map((await variantNames(db, lines.length ? lines.map((l) => l.variantId) : ['-'])).map((n) => [n.id, n.label]));
  return lines.map((l) => ({ id: l.id, name: `${l.name}${labels.get(l.variantId) ? ` · ${labels.get(l.variantId)}` : ''}`, quantity: l.quantity }));
}

/** Öppna returanmälningar: anmälda av kunden men ännu inte registrerade som retur i Admin. */
export async function openReturnRequests(db: Db) {
  const reqs = await db.select().from(s.orderEvents).where(eq(s.orderEvents.type, 'return_requested'));
  if (!reqs.length) return [];
  const ids = [...new Set(reqs.map((r) => r.orderId))];
  const [orders, returned] = await Promise.all([
    db.select().from(s.orders).where(inArray(s.orders.id, ids)),
    db.select().from(s.orderEvents).where(and(inArray(s.orderEvents.orderId, ids), inArray(s.orderEvents.type, ['returned', 'return_request_closed']))),
  ]);
  return reqs
    .filter((r) => !returned.some((x) => x.orderId === r.orderId && x.createdAt >= r.createdAt))
    .map((r) => {
      const o = orders.find((x) => x.id === r.orderId);
      const d = (r.data ?? {}) as { reason?: string; comment?: string; photos?: string[] };
      return { id: r.id, orderId: r.orderId, orderNumber: o?.number ?? '', name: o?.shippingAddress?.name ?? '', email: o?.email ?? '', reason: d.reason ?? '', comment: d.comment ?? '', photos: d.photos ?? [], createdAt: r.createdAt };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function customerServiceRoutes(db: Db) {
  const app = new Hono();

  /** Spåra order: status, fraktbolag och spårningslänk. Kräver ordernummer + e-post (eller länken från orderbekräftelsen). */
  app.post('/orders/track', async (c) => {
    const body = z.object({ number: z.string().max(40), email: z.string().max(200).optional(), token: z.string().max(100).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Fyll i ordernummer och e-post.' }, 400);
    const key = `track:${ipOf(c)}`;
    if (tooManyAttempts(key)) return c.json({ error: 'För många försök. Vänta 15 minuter och försök igen.' }, 429);
    const number = normalizeOrderNumber(body.data.number);
    let o = body.data.email ? await findOrder(db, number, body.data.email) : null;
    if (!o && body.data.token) {
      const [byToken] = await db.select().from(s.orders).where(eq(s.orders.number, number));
      o = byToken && byToken.accessToken && byToken.accessToken === body.data.token ? byToken : null;
    }
    if (!o) {
      failedAttempt(key);
      await wait(400);
      return c.json({ error: 'Vi hittar ingen order med det numret och den e-postadressen. Kontrollera orderbekräftelsen.' }, 404);
    }
    clearAttempts(key);
    const step =
      o.fulfillmentStatus === 'cancelled' ? 'cancelled' : o.paymentStatus === 'pending' ? 'unpaid' : o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'delivered' ? 'shipped' : o.fulfillmentStatus === 'picked' ? 'packed' : 'received';
    return c.json({
      number: o.number,
      createdAt: o.createdAt,
      step,
      shippingMethod: o.shippingMethodName,
      carrier: o.carrier,
      trackingNumber: o.trackingNumber,
      trackingUrl: trackingUrl(o.carrier, o.trackingNumber),
      shippedAt: o.shippedAt,
      refunded: o.refundedOre > 0 ? o.refundedOre / 100 : 0,
      lines: (await linesOf(db, o.id)).map(({ name, quantity }) => ({ name, quantity })),
    });
  });

  /** Returanmälan från kunden (med upp till 4 bilder). */
  app.post('/orders/return-request', async (c) => {
    const key = `return:${ipOf(c)}`;
    if (tooManyAttempts(key)) return c.json({ error: 'För många försök. Vänta 15 minuter och försök igen.' }, 429);
    const form = await c.req.parseBody({ all: true }).catch(() => null);
    if (!form) return c.json({ error: 'Formuläret kunde inte läsas. Försök igen.' }, 400);
    const str = (k: string) => (typeof form[k] === 'string' ? (form[k] as string) : '').trim();
    const number = str('number');
    const email = str('email');
    const reason = str('reason').slice(0, 120);
    const comment = str('comment').slice(0, 2000);
    if (!number || !email) return c.json({ error: 'Fyll i ordernummer och e-post.' }, 400);
    if (!reason) return c.json({ error: 'Välj en anledning.' }, 400);
    const files = ([] as unknown[]).concat(form.photos ?? []).filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length > 4) return c.json({ error: 'Välj högst 4 bilder.' }, 400);
    for (const f of files) {
      if (!PHOTO_TYPES[f.type]) return c.json({ error: `${f.name}: bilden måste vara JPG, PNG eller WebP.` }, 400);
      if (f.size > 8 * 1024 * 1024) return c.json({ error: `${f.name}: bilden är större än 8 MB.` }, 400);
    }
    const o = await findOrder(db, number, email);
    if (!o) {
      failedAttempt(key);
      await wait(400);
      return c.json({ error: 'Vi hittar ingen order med det numret och den e-postadressen. Kontrollera orderbekräftelsen.' }, 404);
    }
    clearAttempts(key);
    if (o.fulfillmentStatus === 'cancelled') return c.json({ error: 'Ordern är avbruten, så det finns inget att returnera.' }, 409);
    if (o.fulfillmentStatus !== 'shipped' && o.fulfillmentStatus !== 'delivered') return c.json({ error: 'Ordern är inte skickad än. Vill du ångra köpet? Kontakta oss så avbryter vi ordern.' }, 409);
    const open = (await openReturnRequests(db)).find((r) => r.orderId === o.id);
    if (open) return c.json({ error: 'Det finns redan en returanmälan för ordern. Vi hör av oss.' }, 409);
    const photos: string[] = [];
    for (const f of files) {
      const name = `${o.number}-${randomBytes(6).toString('hex')}.${PHOTO_TYPES[f.type]}`;
      await writeFile(join(photosDir(), name), Buffer.from(await f.arrayBuffer()));
      photos.push(name);
    }
    await orderEvent(db, o.id, 'return_requested', { reason, comment, photos }, 'Kund');
    // Mejl till butiken (samma adresser som notisen om nya ordrar).
    void (async () => {
      const settings = await readSettings(db);
      const cfg = await loadOrderAlertSettings(db);
      const to = cfg.recipients.length ? cfg.recipients : settings.company.email ? [settings.company.email] : [];
      const url = `${originFrom(c)}/admin/order/${o.id}`;
      const text = [`Returanmälan för order ${o.number}`, '', `Kund: ${o.shippingAddress?.name ?? ''} (${o.email})`, `Anledning: ${reason}`, comment ? `Meddelande: ${comment}` : '', photos.length ? `${photos.length} bilder bifogade i Admin.` : '', '', `Öppna ordern: ${url}`].filter((x) => x !== '').join('\n');
      for (const addr of to) await sendMail({ to: addr, subject: `Returanmälan: ${o.number} · ${o.shippingAddress?.name ?? o.email}`, text, html: `<pre style="font:14px/1.5 sans-serif;white-space:pre-wrap">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`, fromName: settings.company.brand || 'SELFIT' });
    })().catch((e) => console.error('Mejl om returanmälan kunde inte skickas:', e));
    const settings = await readSettings(db);
    return c.json({ ok: true, number: o.number, returnAddress: { name: settings.company.legalName || settings.company.brand, address: settings.company.address }, email: settings.company.email });
  });

  /** Kundens bilder visas bara i Admin (adressen börjar med /api/admin, så inloggning krävs). */
  app.get('/admin/return-photos/:name', async (c) => {
    const name = c.req.param('name');
    if (!/^[\w-]+\.(jpg|png|webp)$/.test(name)) return c.notFound();
    try {
      const data = await readFile(join(photosDir(), name));
      const ext = name.split('.').pop()!;
      return c.body(data, 200, { 'Content-Type': ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, 'Cache-Control': 'private, max-age=3600' });
    } catch {
      return c.notFound();
    }
  });

  /** Admin → Returer: anmälningar som väntar. */
  app.get('/admin/returns/requests', async (c) => c.json(await openReturnRequests(db)));

  /** Stäng en anmälan utan retur (t.ex. löst på annat sätt). */
  app.post('/admin/returns/requests/:orderId/close', async (c) => {
    const body = z.object({ note: z.string().trim().max(300).default('') }).safeParse(await c.req.json().catch(() => ({})));
    await orderEvent(db, c.req.param('orderId'), 'return_request_closed', { note: body.success ? body.data.note : '' });
    return c.json({ ok: true });
  });

  return app;
}
