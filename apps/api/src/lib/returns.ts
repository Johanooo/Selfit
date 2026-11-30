/**
 * Returer: kunden skickar tillbaka varor från en skickad order.
 * - Beloppet räknas ut från det kunden betalade för raden (pris − rabatt + pant), per styck.
 * - Frakten kan betalas tillbaka, och beloppet kan ändras för hand (t.ex. bara en del).
 * - Varor som går att sälja igen läggs tillbaka i lagret (utan parti) och syns i lagerhistoriken.
 * - Återbetalningen går via betalleverantören. Med testbetalning dras och betalas inga riktiga pengar.
 */
import { randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { currentActor } from './adminAuth.ts';
import { CheckoutError, orderEvent } from './orders.ts';
import { variantNames } from '../routes/adminStock.ts';

export const RETURN_REASONS = ['Ångrat köp', 'Fel vara skickad', 'Skadad eller trasig', 'Passade inte', 'Annat'] as const;

type Order = typeof s.orders.$inferSelect;
type Line = typeof s.orderLines.$inferSelect;
type Return = typeof s.returns.$inferSelect;

/** Det kunden betalade för hela raden, i öre. */
export const linePaidOre = (l: Pick<Line, 'lineTotalOre' | 'discountOre' | 'depositOre'>) => l.lineTotalOre - l.discountOre + l.depositOre;

export async function returnsOf(db: Db, orderId: string) {
  return db.select().from(s.returns).where(eq(s.returns.orderId, orderId)).orderBy(desc(s.returns.createdAt));
}

/** Per orderrad: hur många som redan är returnerade och hur mycket som betalats tillbaka för raden. */
export function returnedSoFar(list: Return[]) {
  const qty = new Map<string, number>();
  const ore = new Map<string, number>();
  for (const r of list)
    for (const l of r.lines) {
      qty.set(l.orderLineId, (qty.get(l.orderLineId) ?? 0) + l.quantity);
      ore.set(l.orderLineId, (ore.get(l.orderLineId) ?? 0) + l.refundOre);
    }
  const shipping = list.reduce((n, r) => n + r.shippingRefundOre, 0);
  return { qty, ore, shipping };
}

/** Vad som går att returnera på ordern (visas i Admin). */
export async function returnOptions(db: Db, order: Order, lines: Line[]) {
  const list = await returnsOf(db, order.id);
  const so = returnedSoFar(list);
  return {
    canReturn: canReturn(order),
    remainingOre: Math.max(0, order.totalOre - order.refundedOre),
    shippingLeftOre: Math.max(0, order.shippingOre - so.shipping),
    lines: lines.map((l) => ({ orderLineId: l.id, returned: so.qty.get(l.id) ?? 0, returnable: l.quantity - (so.qty.get(l.id) ?? 0), unitRefundOre: Math.round(linePaidOre(l) / l.quantity) })),
    returns: list,
  };
}

export function canReturn(o: Order) {
  return (o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'delivered') && (o.paymentStatus === 'captured' || o.paymentStatus === 'partially_refunded');
}

/** Betalar tillbaka via betalleverantören. Kustom (eller liknande) kopplas in här när avtalet finns. */
async function refundPayment(order: Order, amountOre: number): Promise<string | null> {
  if (amountOre <= 0) return null;
  if (order.paymentProvider === 'test' || !order.paymentProvider) return `test-refund-${randomBytes(4).toString('hex')}`;
  // Manuell order som betalats utanför butiken (Swish, faktura …): pengarna betalas tillbaka för hand.
  if (order.paymentProvider === 'manual') return `manual-refund-${randomBytes(4).toString('hex')}`;
  throw new CheckoutError(`Återbetalning via ${order.paymentProvider} är inte kopplad än.`, 501);
}

export interface ReturnInput {
  lines: { orderLineId: string; quantity: number; restock: boolean }[];
  refundShipping: boolean;
  /** Belopp i öre som ska betalas tillbaka. Utelämnat = det uträknade beloppet. */
  amountOre?: number;
  reason: string;
  comment?: string;
}

/** Räknar ut beloppet för en retur (utan att spara något). */
export async function quoteReturn(db: Db, order: Order, input: Pick<ReturnInput, 'lines' | 'refundShipping'>) {
  const lines = await db.select().from(s.orderLines).where(eq(s.orderLines.orderId, order.id));
  const byId = new Map(lines.map((l) => [l.id, l]));
  const so = returnedSoFar(await returnsOf(db, order.id));
  const out: { line: Line; quantity: number; refundOre: number; restock: boolean }[] = [];
  for (const r of input.lines.filter((x) => x.quantity > 0)) {
    const l = byId.get(r.orderLineId);
    if (!l) throw new CheckoutError('En vara finns inte på ordern.', 400);
    const left = l.quantity - (so.qty.get(l.id) ?? 0);
    if (r.quantity > left) throw new CheckoutError(left > 0 ? `${l.name}: bara ${left} st kvar att returnera.` : `${l.name} är redan returnerad.`, 409);
    if (out.some((x) => x.line.id === l.id)) throw new CheckoutError(`${l.name} finns två gånger.`, 400);
    // Sista styckena får det som är kvar av raden, så att öresavrundningen alltid går jämnt ut.
    const paid = linePaidOre(l);
    const refundOre = r.quantity === left ? paid - (so.ore.get(l.id) ?? 0) : Math.round((paid * r.quantity) / l.quantity);
    out.push({ line: l, quantity: r.quantity, refundOre, restock: r.restock });
  }
  const goodsOre = out.reduce((n, x) => n + x.refundOre, 0);
  const shippingOre = input.refundShipping ? Math.max(0, order.shippingOre - so.shipping) : 0;
  return { lines: out, goodsOre, shippingOre, suggestedOre: Math.min(goodsOre + shippingOre, Math.max(0, order.totalOre - order.refundedOre)) };
}

/** Registrerar en retur: betalar tillbaka, lägger tillbaka varor i lagret och sparar allt i orderns historik. */
export async function createReturn(db: Db, orderId: string, input: ReturnInput) {
  const [order] = await db.select().from(s.orders).where(eq(s.orders.id, orderId));
  if (!order) throw new CheckoutError('Ordern finns inte.', 404);
  if (!canReturn(order)) throw new CheckoutError(order.paymentStatus === 'refunded' ? 'Hela ordern är redan återbetald.' : 'Bara skickade och betalda ordrar kan returneras. En order som inte är skickad avbryts i stället.', 409);
  const q = await quoteReturn(db, order, input);
  const remaining = Math.max(0, order.totalOre - order.refundedOre);
  const amount = input.amountOre ?? q.suggestedOre;
  if (amount < 0) throw new CheckoutError('Beloppet kan inte vara negativt.', 400);
  if (amount > remaining) throw new CheckoutError(`Det går att betala tillbaka högst ${(remaining / 100).toLocaleString('sv-SE')} kr på den här ordern.`, 400);
  if (!q.lines.length && amount === 0) throw new CheckoutError('Välj minst en vara som kom tillbaka, eller skriv ett belopp att betala tillbaka.', 400);

  const refundRef = await refundPayment(order, amount);
  const reservations = ((await db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, order.id), eq(s.orderEvents.type, 'created'))))[0]?.data as { reservations?: { variantId: string; warehouseId: string }[] } | null)?.reservations ?? [];
  const [defaultWh] = await db.select().from(s.warehouses).where(eq(s.warehouses.isDefault, true));
  const count = (await returnsOf(db, order.id)).length;
  const id = `rt_${randomBytes(6).toString('hex')}`;
  const number = `${order.number}-R${count + 1}`;
  const actor = currentActor()?.name ?? 'Admin';
  const now = new Date().toISOString();
  const lines: s.ReturnLine[] = q.lines.map((x) => ({
    orderLineId: x.line.id,
    variantId: x.line.variantId,
    sku: x.line.sku,
    name: x.line.name,
    quantity: x.quantity,
    refundOre: x.refundOre,
    restock: x.restock,
    // Tillbaka till lagret varan skickades från (annars standardlagret).
    warehouseId: x.restock ? (reservations.find((r) => r.variantId === x.line.variantId)?.warehouseId ?? defaultWh?.id ?? 'wh_own') : null,
  }));
  const refundedOre = order.refundedOre + amount;
  // Namn med smak och förpackning, t.ex. "PWO+ Pre-workout · Blåbär · 12-pack".
  const labels = new Map((await variantNames(db, lines.length ? lines.map((l) => l.variantId) : ['-'])).map((n) => [n.id, n.label]));
  for (const l of lines) {
    const label = labels.get(l.variantId);
    if (label && !l.name.includes(label)) l.name = `${l.name} · ${label}`;
  }

  await db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    await tx.insert(s.returns).values({ id, number, orderId: order.id, lines, goodsRefundOre: q.goodsOre, shippingRefundOre: q.shippingOre, refundOre: amount, reason: input.reason, comment: input.comment || null, refundRef, actor, createdAt: now });
    await tx
      .update(s.orders)
      .set({ refundedOre, paymentStatus: refundedOre >= order.totalOre ? 'refunded' : refundedOre > 0 ? 'partially_refunded' : order.paymentStatus })
      .where(eq(s.orders.id, order.id));
    for (const l of lines) {
      if (!l.restock || !l.warehouseId) continue;
      const [lvl] = await tx.select().from(s.stockLevels).where(and(eq(s.stockLevels.variantId, l.variantId), eq(s.stockLevels.warehouseId, l.warehouseId)));
      const onHand = (lvl?.onHand ?? 0) + l.quantity;
      if (lvl) await tx.update(s.stockLevels).set({ onHand, updatedAt: now }).where(and(eq(s.stockLevels.variantId, l.variantId), eq(s.stockLevels.warehouseId, l.warehouseId)));
      else await tx.insert(s.stockLevels).values({ variantId: l.variantId, warehouseId: l.warehouseId, onHand, updatedAt: now });
      await tx.insert(s.stockLedger).values({
        id: `sl_${randomBytes(6).toString('hex')}`,
        variantId: l.variantId,
        warehouseId: l.warehouseId,
        eventType: 'return',
        change: l.quantity,
        balanceAfter: onHand,
        reason: `Retur ${number}`,
        comment: input.reason,
        referenceType: 'order',
        referenceId: order.id,
        actor,
      });
    }
    await orderEvent(tx, order.id, 'returned', { returnId: id, number, amountOre: amount, reason: input.reason, items: lines.reduce((n, l) => n + l.quantity, 0), restocked: lines.filter((l) => l.restock).reduce((n, l) => n + l.quantity, 0) }, actor);
  });
  return { id, number, refundOre: amount, goodsOre: q.goodsOre, shippingOre: q.shippingOre, paymentStatus: refundedOre >= order.totalOre ? 'refunded' : 'partially_refunded' };
}
