/**
 * Manuella ordrar: en order som läggs i Admin (t.ex. beställning på telefon, företag, ersättning eller gåva).
 * - Priser från butiken (med kampanjpris), men varje rads styckpris kan ändras.
 * - Rabatt i kronor eller procent, valfritt fraktsätt och fraktpris.
 * - Betalning: redan betald (Swish, faktura …), betallänk till kunden, eller kostnadsfri (allt blir 0 kr).
 * Moms och pant räknas som i kassan. Varorna reserveras som vanligt.
 */
import { randomBytes } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { quoteCart } from '../routes/cart.ts';
import { currentActor } from './adminAuth.ts';
import { CheckoutError, nextNumber, orderEvent, reserve } from './orders.ts';
import { today, vatIncluded, vatRatesOn } from './pricing.ts';

export type ManualPayment = 'paid' | 'link' | 'free';

export interface ManualPriceInput {
  lines: { variantId: string; quantity: number; unitPriceOre?: number | null }[];
  discount?: { type: 'amount' | 'percent'; value: number } | null;
  shippingMethodId?: string | null;
  /** Eget fraktpris i öre. Utelämnat = fraktsättets vanliga pris. */
  shippingOre?: number | null;
  payment: ManualPayment;
}

/** Fördelar ett belopp i hela öre på raderna efter vikt, så att summan blir exakt rätt. */
function split(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!total || !sum) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % parts.length) {
    if (weights[i] > 0) {
      parts[i]++;
      rest--;
    }
  }
  return parts;
}

/** Räknar ut en manuell order (används både för förhandsvisningen och när ordern sparas). */
export async function priceManual(db: Db, input: ManualPriceInput) {
  const merged = new Map<string, { variantId: string; quantity: number; unitPriceOre?: number | null }>();
  for (const l of input.lines.filter((x) => x.quantity > 0)) {
    const prev = merged.get(l.variantId);
    merged.set(l.variantId, prev ? { ...prev, quantity: prev.quantity + l.quantity } : { ...l });
  }
  const wanted = [...merged.values()];
  if (!wanted.length) throw new CheckoutError('Lägg till minst en vara.');
  const free = input.payment === 'free';
  const q = await quoteCart(db, { lines: wanted.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), shippingMethodId: input.shippingMethodId ?? undefined });
  const bad = q.lines.find((l) => l.problem && l.problem !== 'insufficient_stock');
  if (bad) {
    const name = 'name' in bad ? bad.name : bad.variantId;
    throw new CheckoutError(bad.problem === 'no_price' ? `${name} har inget pris i butiken.` : `${name} säljs inte just nu.`, 409);
  }
  const qLines = q.lines as Extract<(typeof q.lines)[number], { unitPriceOre: number }>[];
  const lines = qLines.map((l) => {
    const custom = merged.get(l.variantId)?.unitPriceOre;
    const unit = free ? 0 : custom !== undefined && custom !== null ? custom : l.unitPriceOre;
    return { ...l, catalogPriceOre: l.unitPriceOre, unitPriceOre: unit, lineTotalOre: unit * l.quantity, depositOre: free ? 0 : l.depositOre };
  });
  const goodsOre = lines.reduce((n, l) => n + l.lineTotalOre, 0);
  const d = input.discount;
  const discountOre = free || !d || d.value <= 0 ? 0 : Math.min(goodsOre, d.type === 'percent' ? Math.round((goodsOre * Math.min(100, d.value)) / 100) : Math.round(d.value));
  const perLine = split(discountOre, lines.map((l) => l.lineTotalOre));

  const methods = await db.select().from(s.shippingMethods).where(eq(s.shippingMethods.active, true)).orderBy(asc(s.shippingMethods.sortOrder));
  const method = methods.find((m) => m.id === input.shippingMethodId) ?? methods.find((m) => m.id === q.shippingMethodId) ?? methods[0];
  if (!method) throw new CheckoutError('Det finns inget fraktsätt. Lägg till ett under Inställningar → Frakt.');
  const standardShipping = method.freeThresholdOre !== null && goodsOre - discountOre >= method.freeThresholdOre ? method.priceOverThresholdOre : method.priceOre;
  const shippingOre = free ? 0 : input.shippingOre !== undefined && input.shippingOre !== null ? input.shippingOre : standardShipping;
  const depositOre = lines.reduce((n, l) => n + l.depositOre, 0);

  // Moms: varorna efter rabatt, panten (samma som i kassan) och frakten.
  const rates = await vatRatesOn(db, today());
  const shipRate = rates.get(method.vatClassId) ?? 0;
  const lineVat = lines.map((l, i) => vatIncluded(l.lineTotalOre - perLine[i], l.vatRateBp));
  const depositVat = free ? 0 : q.vatOre - qLines.reduce((n, l) => n + l.vatOre, 0) - vatIncluded(q.shippingOre, rates.get(methods.find((m) => m.id === q.shippingMethodId)?.vatClassId ?? '') ?? 0);
  const vatOre = lineVat.reduce((a, b) => a + b, 0) + depositVat + vatIncluded(shippingOre, shipRate);
  return {
    lines: lines.map((l, i) => ({ ...l, discountOre: perLine[i], vatOre: lineVat[i] })),
    method,
    goodsOre,
    discountOre,
    depositOre,
    shippingOre,
    standardShippingOre: standardShipping,
    vatOre,
    totalOre: goodsOre - discountOre + depositOre + shippingOre,
  };
}

export interface ManualOrderInput extends ManualPriceInput {
  customer: { email: string; firstName: string; lastName: string; phone: string; address: string; zip: string; city: string };
  /** Varför ordern läggs för hand, t.ex. "Beställning på telefon". Krävs. */
  reason: string;
  /** T.ex. "Swish" eller "Faktura 1042" (redan betald). */
  paymentNote?: string;
  /** Ordernummer som den här ordern ersätter (t.ex. trasig vara). */
  originalOrderNumber?: string;
}

export async function createManualOrder(db: Db, input: ManualOrderInput) {
  const price = await priceManual(db, input);
  const c = input.customer;
  const email = c.email.trim().toLowerCase();
  let originalOrderId: string | null = null;
  if (input.originalOrderNumber?.trim()) {
    const [orig] = await db.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.number, input.originalOrderNumber.trim().toUpperCase()));
    if (!orig) throw new CheckoutError(`Ordern ${input.originalOrderNumber.trim()} finns inte.`, 400);
    originalOrderId = orig.id;
  }
  if (input.payment === 'free' && price.totalOre !== 0) throw new CheckoutError('En kostnadsfri order ska kosta 0 kr.');
  const actor = currentActor()?.name ?? 'Admin';

  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const name = `${c.firstName.trim()} ${c.lastName.trim()}`.trim();
    const now = new Date().toISOString();
    let [customer] = await tx.select().from(s.customers).where(eq(s.customers.email, email));
    if (customer) await tx.update(s.customers).set({ name, phone: c.phone }).where(eq(s.customers.id, customer.id));
    else {
      const cid = `cu_${randomBytes(6).toString('hex')}`;
      await tx.insert(s.customers).values({ id: cid, email, name, phone: c.phone });
      [customer] = await tx.select().from(s.customers).where(eq(s.customers.id, cid));
    }
    const reservations = await reserve(tx, price.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, name: l.name ?? l.sku ?? 'En vara' })));
    const number = await nextNumber(tx);
    const id = `or_${randomBytes(6).toString('hex')}`;
    const accessToken = randomBytes(18).toString('base64url');
    const paid = input.payment === 'paid';
    await tx.insert(s.orders).values({
      id,
      number,
      customerId: customer.id,
      email,
      phone: c.phone,
      shippingAddress: { name, street: c.address.trim(), postalCode: c.zip.replace(/\s+/g, ''), city: c.city.trim(), country: 'SE' },
      source: 'manual',
      manualReason: input.reason,
      originalOrderId,
      paymentStatus: input.payment === 'free' ? 'not_required' : paid ? 'captured' : 'pending',
      fulfillmentStatus: 'unfulfilled',
      shippingMethodId: price.method.id,
      shippingMethodName: price.method.name,
      discountLabel: price.discountOre ? 'Rabatt (manuell order)' : null,
      subtotalOre: price.goodsOre,
      discountOre: price.discountOre,
      depositOre: price.depositOre,
      shippingOre: price.shippingOre,
      vatOre: price.vatOre,
      totalOre: price.totalOre,
      accessToken,
      // Betallänken använder testbetalningen tills Kustom (eller liknande) är kopplad.
      paymentProvider: paid ? 'manual' : input.payment === 'link' ? 'test' : null,
      paymentProviderRef: paid ? input.paymentNote?.trim() || null : null,
      paidAt: paid ? now : null,
      createdAt: now,
    });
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
    await orderEvent(tx, id, 'created', { reservations, total: price.totalOre, manual: true, reason: input.reason, payment: input.payment }, actor);
    if (paid) await orderEvent(tx, id, 'paid', { provider: 'manual', amount: price.totalOre, note: input.paymentNote?.trim() || null }, actor);
    return { id, number, accessToken, totalOre: price.totalOre, payment: input.payment };
  });
}

/** Kundens senaste adress (för att fylla i formuläret). */
export async function lastCustomerDetails(db: Db, email: string) {
  const [cust] = await db.select().from(s.customers).where(eq(s.customers.email, email.trim().toLowerCase()));
  if (!cust) return null;
  const orders = await db.select().from(s.orders).where(eq(s.orders.customerId, cust.id));
  const last = orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const [first, ...rest] = (cust.name ?? '').split(' ');
  return { email: cust.email, firstName: first ?? '', lastName: rest.join(' '), phone: cust.phone ?? '', address: last?.shippingAddress?.street ?? '', zip: last?.shippingAddress?.postalCode ?? '', city: last?.shippingAddress?.city ?? '' };
}
