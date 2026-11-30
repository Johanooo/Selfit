/**
 * Ordrar: prisräkning i kassan, skapa order, betalning, skicka och avbryta.
 * Allt räknas på servern från databasen. Webbläsaren skickar bara varor, antal, fraktsätt och kod.
 *
 * Lagret: när ordern skapas reserveras varorna. När den skickas dras de från saldot.
 * Avbryts den (eller betalas inte inom 30 minuter) släpps reservationen.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, like, lt } from 'drizzle-orm';
import { pickDiscount, type DiscountRule } from '../../../web/src/lib/discounts.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { quoteCart } from '../routes/cart.ts';
import { automaticRules, checkCode } from '../routes/discounts.ts';
import { currentActor } from './adminAuth.ts';
import { expiredQuantity, picksText, takeFefo, type BatchPick } from './batches.ts';
import { familyTargets } from './campaigns.ts';
import { vatIncluded, vatRatesOn, today } from './pricing.ts';

export const UNPAID_MINUTES = 30;

export type CheckoutLine = { variantId: string; quantity: number };

export class CheckoutError extends Error {
  constructor(
    message: string,
    public status = 400,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Kronor → öre för en rabattregel, så att allt räknas i öre (heltal). */
const toOre = (r: DiscountRule): DiscountRule => ({
  ...r,
  value: r.valueType === 'fixed' ? Math.round(r.value * 100) : r.value,
  minValue: r.minType === 'amount' ? Math.round(r.minValue * 100) : r.minValue,
});

/** Fördelar ett belopp i hela öre på raderna, så att summan blir exakt rätt. */
function splitOre(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!total || !sum) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0 && i < parts.length; i = (i + 1) % parts.length) {
    if (weights[i] > 0) {
      parts[i]++;
      rest--;
    }
  }
  return parts;
}

/**
 * Räknar ut hela ordern: varor (med kampanjpris), rabatt, pant, frakt och moms.
 * Samma regler som varukorgen i butiken (pickDiscount), men med databasens priser.
 */
export async function priceCheckout(db: Db, input: { lines: CheckoutLine[]; shippingMethodId?: string; code?: string | null; email?: string }) {
  const q = await quoteCart(db, { lines: input.lines, shippingMethodId: input.shippingMethodId });
  if (!q.lines.length) throw new CheckoutError('Varukorgen är tom.');
  if (!q.ok) throw new CheckoutError('Några varor går inte att köpa just nu.', 409, { problems: q.lines.filter((l) => l.problem) });

  const lines = q.lines as Extract<(typeof q.lines)[number], { unitPriceOre: number }>[];
  const fams = await db.select({ id: s.variants.id, familyId: s.variants.familyId }).from(s.variants).where(inArray(s.variants.id, lines.map((l) => l.variantId)));
  const famOf = new Map(fams.map((f) => [f.id, f.familyId]));
  const targets = await familyTargets(db, fams.map((f) => f.familyId));
  const forDiscount = lines.map((l) => {
    const t = targets.get(famOf.get(l.variantId) ?? '');
    return {
      qty: l.quantity,
      lineTotal: l.lineTotalOre,
      product: { slug: t?.slug ?? '', category: t?.categories[0] ?? '', alsoIn: t?.categories.slice(1) ?? [] },
      variant: { campaign: l.campaign ?? undefined },
    };
  });

  // Rabattkod (kontrolleras med kundens e-post) och automatiska rabatter.
  let codeRule: DiscountRule | null = null;
  if (input.code) {
    const r = await checkCode(db, input.code, input.email);
    if (!r.ok) throw new CheckoutError(r.error, 400, { field: 'code' });
    codeRule = toOre(r.rule as DiscountRule);
  }
  const autos = (await automaticRules(db)).map((r) => toOre(r as DiscountRule));

  const [method] = await db.select().from(s.shippingMethods).where(eq(s.shippingMethods.id, q.shippingMethodId ?? ''));
  if (!method) throw new CheckoutError('Välj ett fraktsätt.');
  const freightFor = (goods: number) => (method.freeThresholdOre !== null && goods >= method.freeThresholdOre ? method.priceOverThresholdOre : method.priceOre);

  const picked = pickDiscount(forDiscount, codeRule, autos, freightFor);
  const discountOre = picked && !picked.unmet ? Math.round(picked.amount) : 0;
  const perLine = picked && !picked.unmet ? splitOre(discountOre, picked.perLine.map((x) => Math.round(x * 1000))) : lines.map(() => 0);
  const goodsOre = q.goodsOre;
  const shippingOre = picked?.freeShipping && !picked.unmet ? 0 : freightFor(goodsOre - discountOre);

  // Moms: varorna efter rabatt, panten (som kassan på servern redan räknat) och frakten.
  const rates = await vatRatesOn(db, today());
  const shipRate = rates.get(method.vatClassId) ?? 0;
  const lineVat = lines.map((l, i) => vatIncluded(l.lineTotalOre - perLine[i], l.vatRateBp));
  const depositVat = q.vatOre - lines.reduce((sum, l) => sum + l.vatOre, 0) - vatIncluded(q.shippingOre, shipRate);
  const vatOre = lineVat.reduce((a, b) => a + b, 0) + depositVat + vatIncluded(shippingOre, shipRate);

  return {
    lines: lines.map((l, i) => ({ ...l, discountOre: perLine[i], vatOre: lineVat[i] })),
    method,
    goodsOre,
    discountOre,
    discountCode: picked && !picked.unmet && picked.rule.code ? picked.rule.code : null,
    discountLabel: picked && !picked.unmet ? `${picked.rule.title} · ${picked.rule.label}` : null,
    discountNote: picked?.unmet ?? null,
    depositOre: q.depositOre,
    shippingOre,
    vatOre,
    totalOre: goodsOre - discountOre + q.depositOre + shippingOre,
  };
}

// ---------------------------------------------------------------- Lager

type Reservation = { variantId: string; warehouseId: string; quantity: number };

/** Reserverar varorna, i första hand i standardlagret. Kastar om något tagit slut under tiden. */
export async function reserve(db: Db, lines: { variantId: string; quantity: number; name: string }[]) {
  const out: Reservation[] = [];
  const now = new Date().toISOString();
  for (const l of lines) {
    const levels = await db
      .select({ lvl: s.stockLevels, isDefault: s.warehouses.isDefault })
      .from(s.stockLevels)
      .innerJoin(s.warehouses, eq(s.warehouses.id, s.stockLevels.warehouseId))
      .where(and(eq(s.stockLevels.variantId, l.variantId), eq(s.warehouses.status, 'active')));
    levels.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    let left = l.quantity;
    for (const { lvl } of levels) {
      // Burkar i utgångna partier säljs inte.
      const free = Math.max(0, lvl.onHand - lvl.reserved - lvl.blocked - (await expiredQuantity(db, l.variantId, lvl.warehouseId)));
      const take = Math.min(free, left);
      if (take <= 0) continue;
      await db
        .update(s.stockLevels)
        .set({ reserved: lvl.reserved + take, updatedAt: now })
        .where(and(eq(s.stockLevels.variantId, l.variantId), eq(s.stockLevels.warehouseId, lvl.warehouseId)));
      out.push({ variantId: l.variantId, warehouseId: lvl.warehouseId, quantity: take });
      left -= take;
      if (!left) break;
    }
    if (left > 0) throw new CheckoutError(`${l.name} tog slut medan du handlade. Minska antalet eller ta bort varan.`, 409);
  }
  return out;
}

async function reservationsOf(db: Db, orderId: string): Promise<Reservation[]> {
  const [ev] = await db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.type, 'created')));
  return ((ev?.data as { reservations?: Reservation[] } | null)?.reservations ?? []) as Reservation[];
}

async function release(db: Db, orderId: string) {
  const now = new Date().toISOString();
  for (const r of await reservationsOf(db, orderId)) {
    const [lvl] = await db.select().from(s.stockLevels).where(and(eq(s.stockLevels.variantId, r.variantId), eq(s.stockLevels.warehouseId, r.warehouseId)));
    if (lvl) await db.update(s.stockLevels).set({ reserved: Math.max(0, lvl.reserved - r.quantity), updatedAt: now }).where(and(eq(s.stockLevels.variantId, r.variantId), eq(s.stockLevels.warehouseId, r.warehouseId)));
  }
}

const actorName = () => currentActor()?.name ?? 'Kund';
export const orderEvent = (db: Db, orderId: string, type: string, data: Record<string, unknown> | null = null, actor = actorName()) =>
  db.insert(s.orderEvents).values({ id: `oe_${randomBytes(6).toString('hex')}`, orderId, type, data, actor, createdAt: new Date().toISOString() });
const event = orderEvent;

// ---------------------------------------------------------------- Skapa order

export interface CustomerInput {
  email: string;
  phone: string;
  firstName: string;
  lastName: string;
  address: string;
  zip: string;
  city: string;
  newsletter?: boolean;
}

export async function nextNumber(db: Db) {
  const d = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' }).replace(/-/g, '').slice(2);
  const rows = await db.select({ number: s.orders.number }).from(s.orders).where(like(s.orders.number, `SF-${d}-%`));
  const max = Math.max(0, ...rows.map((r) => Number(r.number.split('-')[2]) || 0));
  return `SF-${d}-${String(max + 1).padStart(4, '0')}`;
}

export async function createOrder(db: Db, input: { lines: CheckoutLine[]; shippingMethodId?: string; code?: string | null; customer: CustomerInput }) {
  await cancelExpired(db);
  const c = input.customer;
  const email = c.email.trim().toLowerCase();
  const price = await priceCheckout(db, { lines: input.lines, shippingMethodId: input.shippingMethodId, code: input.code, email });

  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const name = `${c.firstName.trim()} ${c.lastName.trim()}`.trim();
    const now = new Date().toISOString();
    // Kunden samlas på e-postadressen (gästköp med samma e-post hamnar på samma kund).
    let [customer] = await tx.select().from(s.customers).where(eq(s.customers.email, email));
    if (customer) {
      await tx
        .update(s.customers)
        .set({ name, phone: c.phone, ...(c.newsletter && !customer.newsletterConsentAt ? { newsletterConsentAt: now } : {}) })
        .where(eq(s.customers.id, customer.id));
    } else {
      const id = `cu_${randomBytes(6).toString('hex')}`;
      await tx.insert(s.customers).values({ id, email, name, phone: c.phone, newsletterConsentAt: c.newsletter ? now : null });
      [customer] = await tx.select().from(s.customers).where(eq(s.customers.id, id));
    }

    const reservations = await reserve(tx, price.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, name: l.name ?? l.sku ?? 'En vara' })));
    let number = await nextNumber(tx);
    const id = `or_${randomBytes(6).toString('hex')}`;
    const accessToken = randomBytes(18).toString('base64url');
    const order = {
      id,
      number,
      customerId: customer.id,
      email,
      phone: c.phone,
      shippingAddress: { name, street: c.address.trim(), postalCode: c.zip.replace(/\s+/g, ''), city: c.city.trim(), country: 'SE' },
      source: 'web' as const,
      paymentStatus: 'pending' as const,
      fulfillmentStatus: 'unfulfilled' as const,
      shippingMethodId: price.method.id,
      shippingMethodName: price.method.name,
      discountCode: price.discountCode,
      discountLabel: price.discountLabel,
      subtotalOre: price.goodsOre,
      discountOre: price.discountOre,
      depositOre: price.depositOre,
      shippingOre: price.shippingOre,
      vatOre: price.vatOre,
      totalOre: price.totalOre,
      accessToken,
      paymentProvider: 'test',
      createdAt: now,
    };
    try {
      await tx.insert(s.orders).values(order);
    } catch {
      number = `${number}-${randomBytes(2).toString('hex')}`; // två ordrar samma millisekund
      await tx.insert(s.orders).values({ ...order, number });
    }
    for (const l of price.lines) {
      await tx.insert(s.orderLines).values({
        id: `ol_${randomBytes(6).toString('hex')}`,
        orderId: id,
        variantId: l.variantId,
        sku: l.sku ?? '',
        name: l.name ?? '',
        quantity: l.quantity,
        unitPriceOre: l.unitPriceOre,
        discountOre: l.discountOre,
        depositOre: l.depositOre,
        vatRateBp: l.vatRateBp,
        vatOre: l.vatOre,
        lineTotalOre: l.lineTotalOre,
      });
    }
    await event(tx, id, 'created', { reservations, total: price.totalOre }, 'Kund');
    return { id, number, accessToken, totalOre: price.totalOre };
  });
}

// ---------------------------------------------------------------- Betalning, skicka, avbryt

export async function orderByNumber(db: Db, number: string) {
  return (await db.select().from(s.orders).where(eq(s.orders.number, number)))[0];
}

/** Testbetalning: markerar ordern som betald. Ersätts av Kustom (eller liknande) när avtalet finns. */
export async function payTest(db: Db, number: string, token: string) {
  await cancelExpired(db);
  const o = await orderByNumber(db, number);
  if (!o || !o.accessToken || o.accessToken !== token) throw new CheckoutError('Ordern finns inte.', 404);
  if (o.paymentProvider !== 'test') throw new CheckoutError('Den här ordern betalas på annat sätt.', 409);
  if (o.paymentStatus === 'captured') return o;
  if (o.paymentStatus !== 'pending' || o.fulfillmentStatus === 'cancelled') throw new CheckoutError(o.source === 'manual' ? 'Betallänken gäller inte längre. Kontakta oss så hjälper vi dig.' : `Ordern betalades inte inom ${UNPAID_MINUTES} minuter och har avbrutits. Lägg varorna i varukorgen igen.`, 409);
  const now = new Date().toISOString();
  await db.update(s.orders).set({ paymentStatus: 'captured', paidAt: now, paymentProviderRef: `test-${randomBytes(4).toString('hex')}` }).where(eq(s.orders.id, o.id));
  await event(db, o.id, 'paid', { provider: 'test', amount: o.totalOre }, 'Kund');
  return (await orderByNumber(db, number))!;
}

/** Manuella ordrar med betallänk får längre tid på sig att betala. */
export const MANUAL_UNPAID_DAYS = 7;

/** Avbryter obetalda ordrar äldre än 30 minuter (manuella med betallänk: 7 dagar) och släpper varorna. */
export async function cancelExpired(db: Db) {
  const cutoff = new Date(Date.now() - UNPAID_MINUTES * 60_000).toISOString();
  const manualCutoff = new Date(Date.now() - MANUAL_UNPAID_DAYS * 86_400_000).toISOString();
  const old = (await db.select().from(s.orders).where(and(eq(s.orders.paymentStatus, 'pending'), lt(s.orders.createdAt, cutoff)))).filter((o) => o.source !== 'manual' || o.createdAt < manualCutoff);
  for (const o of old) {
    if (o.fulfillmentStatus === 'cancelled') continue;
    await release(db, o.id);
    await db.update(s.orders).set({ paymentStatus: 'cancelled', fulfillmentStatus: 'cancelled', cancelledAt: new Date().toISOString() }).where(eq(s.orders.id, o.id));
    await event(db, o.id, 'cancelled', { reason: o.source === 'manual' ? `Inte betald inom ${MANUAL_UNPAID_DAYS} dagar` : `Inte betald inom ${UNPAID_MINUTES} minuter` }, 'System');
  }
  return old.length;
}

export async function cancelOrder(db: Db, id: string, reason: string) {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, id));
  if (!o) throw new CheckoutError('Ordern finns inte.', 404);
  if (o.fulfillmentStatus === 'cancelled') throw new CheckoutError('Ordern är redan avbruten.', 409);
  if (o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'delivered') throw new CheckoutError('Ordern är redan skickad. Gör en retur i stället.', 409);
  await release(db, o.id);
  const refunded = o.paymentStatus === 'captured';
  await db
    .update(s.orders)
    .set({ fulfillmentStatus: 'cancelled', paymentStatus: refunded ? 'refunded' : 'cancelled', cancelledAt: new Date().toISOString(), ...(refunded ? { refundedOre: o.totalOre } : {}) })
    .where(eq(s.orders.id, o.id));
  await event(db, o.id, 'cancelled', { reason, refunded: refunded ? o.totalOre : 0 });
  return { refunded };
}

export async function shipOrder(db: Db, id: string, input: { carrier: string; trackingNumber: string }) {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, id));
  if (!o) throw new CheckoutError('Ordern finns inte.', 404);
  if (o.paymentStatus !== 'captured' && o.paymentStatus !== 'not_required') throw new CheckoutError('Ordern är inte betald än.', 409);
  if (o.fulfillmentStatus !== 'unfulfilled' && o.fulfillmentStatus !== 'picked' && o.fulfillmentStatus !== 'on_hold') throw new CheckoutError('Ordern kan inte skickas i det här läget.', 409);
  const now = new Date().toISOString();
  const actor = actorName();
  // Fraktbolaget följer det fraktsätt kunden valde, om inget annat skrivs in.
  const [method] = o.shippingMethodId ? await db.select({ carrier: s.shippingMethods.carrier }).from(s.shippingMethods).where(eq(s.shippingMethods.id, o.shippingMethodId)) : [];
  const carrier = input.carrier.trim() || method?.carrier || '';
  input = { ...input, carrier };
  const picked: (BatchPick & { variantId: string })[] = [];
  for (const r of await reservationsOf(db, o.id)) {
    const [lvl] = await db.select().from(s.stockLevels).where(and(eq(s.stockLevels.variantId, r.variantId), eq(s.stockLevels.warehouseId, r.warehouseId)));
    if (!lvl) continue;
    // Det som går ut först skickas först (FEFO). Sparas så att vi vet vilka partier kunden fick.
    const picks = await takeFefo(db, r.variantId, r.warehouseId, r.quantity, lvl.onHand);
    picked.push(...picks.filter((p) => p.code).map((p) => ({ ...p, variantId: r.variantId })));
    const onHand = Math.max(0, lvl.onHand - r.quantity);
    await db
      .update(s.stockLevels)
      .set({ onHand, reserved: Math.max(0, lvl.reserved - r.quantity), updatedAt: now })
      .where(and(eq(s.stockLevels.variantId, r.variantId), eq(s.stockLevels.warehouseId, r.warehouseId)));
    await db.insert(s.stockLedger).values({
      id: `sl_${randomBytes(6).toString('hex')}`,
      variantId: r.variantId,
      warehouseId: r.warehouseId,
      eventType: 'sale',
      change: -r.quantity,
      balanceAfter: onHand,
      reason: `Order ${o.number}`,
      comment: picksText(picks),
      referenceType: 'order',
      referenceId: o.id,
      actor,
    });
  }
  await db
    .update(s.orders)
    .set({ fulfillmentStatus: 'shipped', shippedAt: now, carrier: input.carrier.trim() || null, trackingNumber: input.trackingNumber.trim() || null })
    .where(eq(s.orders.id, o.id));
  await event(db, o.id, 'shipped', { carrier: input.carrier, trackingNumber: input.trackingNumber, ...(picked.length ? { batches: picked } : {}) });
}

export async function addNote(db: Db, id: string, text: string) {
  await event(db, id, 'note', { text });
}

/** Ordern med rader och händelser (för Admin och kundens ordersida). */
export async function orderDetail(db: Db, id: string) {
  const [o] = await db.select().from(s.orders).where(eq(s.orders.id, id));
  if (!o) return null;
  const [lines, events] = await Promise.all([
    db.select().from(s.orderLines).where(eq(s.orderLines.orderId, id)),
    db.select().from(s.orderEvents).where(eq(s.orderEvents.orderId, id)).orderBy(asc(s.orderEvents.createdAt)),
  ]);
  return { order: o, lines, events };
}
