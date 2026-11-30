/**
 * Partier i lagret: lägga till vid inleverans, dra "det som går ut först" (FEFO) vid försäljning,
 * och hålla partierna i takt med saldot när det justeras eller inventeras.
 *
 * Regel: summan av partiernas antal är aldrig större än saldot. Resten av saldot är "utan parti".
 */
import { randomBytes } from 'node:crypto';
import { and, eq, gt, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { swedishToday } from '../../../web/src/data/batches.ts';

type Batch = typeof s.batches.$inferSelect;
export type BatchPick = { batchId: string | null; code: string | null; bestBefore: string | null; quantity: number };

const live = (variantId: string, warehouseId: string) =>
  and(eq(s.batches.variantId, variantId), eq(s.batches.warehouseId, warehouseId), ne(s.batches.status, 'discarded'), gt(s.batches.quantity, 0));

/** Partier med burkar kvar, sorterade så att det som går ut först kommer först (utan datum sist). */
export async function liveBatches(db: Db, variantId: string, warehouseId: string): Promise<Batch[]> {
  const rows = await db.select().from(s.batches).where(live(variantId, warehouseId));
  return rows.sort((a, b) => (a.bestBefore ?? '9999').localeCompare(b.bestBefore ?? '9999') || (a.receivedAt ?? '').localeCompare(b.receivedAt ?? ''));
}

/** SQL: antal utgångna burkar för en rad i stock_levels (används i tillgängligt saldo). */
export const expiredSql = (today = swedishToday()) =>
  sql<number>`coalesce((select sum(b.quantity) from batches b where b.variant_id = ${s.stockLevels.variantId} and b.warehouse_id = ${s.stockLevels.warehouseId} and b.status != 'discarded' and b.quantity > 0 and b.best_before is not null and b.best_before < ${today}), 0)`;

/** Antal utgångna burkar för en variant i ett lager. */
export async function expiredQuantity(db: Db, variantId: string, warehouseId: string, today = swedishToday()) {
  return (await liveBatches(db, variantId, warehouseId)).filter((b) => b.bestBefore && b.bestBefore < today).reduce((n, b) => n + b.quantity, 0);
}

/** Utgångna burkar per "variant|lager", för listor. */
export async function expiredByLevel(db: Db, today = swedishToday()) {
  const rows = await db
    .select({ variantId: s.batches.variantId, warehouseId: s.batches.warehouseId, n: sql<number>`sum(${s.batches.quantity})` })
    .from(s.batches)
    .where(and(ne(s.batches.status, 'discarded'), gt(s.batches.quantity, 0), sql`${s.batches.bestBefore} is not null and ${s.batches.bestBefore} < ${today}`))
    .groupBy(s.batches.variantId, s.batches.warehouseId);
  return new Map(rows.map((r) => [`${r.variantId}|${r.warehouseId}`, Number(r.n)]));
}

/** Hittar partiet med samma nummer (samma vara och lager). */
export async function findBatch(db: Db, variantId: string, warehouseId: string, code: string) {
  return (await db.select().from(s.batches).where(and(eq(s.batches.variantId, variantId), eq(s.batches.warehouseId, warehouseId), eq(s.batches.code, code))))[0];
}

/** Lägger burkar på ett parti. Finns partinumret redan läggs de till där (och partiet räknas som säljbart igen). */
export async function addToBatch(db: Db, input: { variantId: string; warehouseId: string; code: string; bestBefore: string | null; quantity: number; receiptId?: string }) {
  const existing = await findBatch(db, input.variantId, input.warehouseId, input.code);
  const now = new Date().toISOString();
  if (existing) {
    const quantity = (existing.status === 'discarded' ? 0 : existing.quantity) + input.quantity;
    await db.update(s.batches).set({ quantity, status: 'sellable', bestBefore: existing.bestBefore ?? input.bestBefore }).where(eq(s.batches.id, existing.id));
    return existing.id;
  }
  const id = `bt_${randomBytes(6).toString('hex')}`;
  await db.insert(s.batches).values({ id, variantId: input.variantId, warehouseId: input.warehouseId, code: input.code, bestBefore: input.bestBefore, quantity: input.quantity, receivedAt: now, receiptId: input.receiptId ?? null });
  return id;
}

/**
 * Drar burkar vid försäljning: först partier som inte gått ut (tidigast bäst före först),
 * sedan burkar utan parti, och allra sist utgångna partier (ska inte hända, men saldot måste stämma).
 * onHandBefore = saldot innan försäljningen.
 */
export async function takeFefo(db: Db, variantId: string, warehouseId: string, quantity: number, onHandBefore: number, today = swedishToday()): Promise<BatchPick[]> {
  const batches = await liveBatches(db, variantId, warehouseId);
  const inBatches = batches.reduce((n, b) => n + b.quantity, 0);
  let untracked = Math.max(0, onHandBefore - inBatches);
  const fresh = batches.filter((b) => !b.bestBefore || b.bestBefore >= today);
  const expired = batches.filter((b) => b.bestBefore && b.bestBefore < today);
  const picks: BatchPick[] = [];
  let left = quantity;
  const fromBatch = async (b: Batch) => {
    const take = Math.min(b.quantity, left);
    if (take <= 0) return;
    await db.update(s.batches).set({ quantity: b.quantity - take }).where(eq(s.batches.id, b.id));
    picks.push({ batchId: b.id, code: b.code, bestBefore: b.bestBefore, quantity: take });
    left -= take;
  };
  for (const b of fresh) await fromBatch(b);
  if (left > 0 && untracked > 0) {
    const take = Math.min(untracked, left);
    picks.push({ batchId: null, code: null, bestBefore: null, quantity: take });
    untracked -= take;
    left -= take;
  }
  for (const b of expired) await fromBatch(b);
  return picks;
}

/** När saldot minskar (justering, inventering): ta bort burkar från partierna så att de inte blir fler än saldot. Det som går ut först tas först. */
export async function trimToOnHand(db: Db, variantId: string, warehouseId: string, onHand: number) {
  const batches = await liveBatches(db, variantId, warehouseId);
  let excess = batches.reduce((n, b) => n + b.quantity, 0) - onHand;
  for (const b of batches) {
    if (excess <= 0) break;
    const take = Math.min(b.quantity, excess);
    await db.update(s.batches).set({ quantity: b.quantity - take }).where(eq(s.batches.id, b.id));
    excess -= take;
  }
}

/** Kort text för lagerhistoriken, t.ex. "Parti L2401 (3), utan parti (1)". */
export const picksText = (picks: BatchPick[]) =>
  picks.filter((p) => p.code).length ? picks.map((p) => (p.code ? `Parti ${p.code} (${p.quantity})` : `utan parti (${p.quantity})`)).join(', ') : null;
