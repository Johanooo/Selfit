/**
 * Admin → Lager: saldo, justeringar, inleveranser, inventering och beställningspunkter.
 * Gäller "Eget lager" på riktigt. DSV kopplas på senare (lagret står som pausat tills dess).
 * Varje ändring sparas i lagerhistoriken (stock_ledger) med vem, när och varför.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { currentActor } from '../lib/adminAuth.ts';
import { pwoFlavours } from '../../../web/src/data/products.ts';

const REASONS = { damaged: 'Trasig', shrinkage: 'Svinn', miscount: 'Felräkning', sample: 'Prov eller gåva', expired: 'Utgånget datum', other: 'Annat' } as const;
type Reason = keyof typeof REASONS;

const actor = () => currentActor()?.name ?? 'Admin';
const newId = (p: string) => `${p}_${randomBytes(6).toString('hex')}`;

/** Varianternas namn, t.ex. "PWO+ Pre-workout · Blåbär · 12-pack". */
export async function variantNames(db: Db, ids?: string[]) {
  const rows = await db
    .select({ id: s.variants.id, sku: s.variants.sku, gtin: s.variants.gtin, flavour: s.variants.flavourSlug, pack: s.variants.packSize, sizeLabel: s.variants.sizeLabel, status: s.variants.status, familyId: s.productFamilies.id, product: s.productFamilies.name, productStatus: s.productFamilies.status })
    .from(s.variants)
    .innerJoin(s.productFamilies, eq(s.productFamilies.id, s.variants.familyId))
    .where(ids ? inArray(s.variants.id, ids) : undefined)
    .orderBy(asc(s.productFamilies.name), asc(s.variants.sortOrder));
  return rows.map((r) => {
    const flavour = r.flavour ? (pwoFlavours.find((f) => f.slug === r.flavour)?.name ?? r.flavour) : null;
    const label = [flavour, r.pack ? `${r.pack}-pack` : null, !flavour && !r.pack ? r.sizeLabel : null].filter(Boolean).join(' · ');
    return { ...r, label };
  });
}

async function level(db: Db, variantId: string, warehouseId: string) {
  return (await db.select().from(s.stockLevels).where(and(eq(s.stockLevels.variantId, variantId), eq(s.stockLevels.warehouseId, warehouseId))))[0];
}

/** Sätter nytt saldo i lager och skriver en rad i lagerhistoriken. */
async function setOnHand(db: Db, input: { variantId: string; warehouseId: string; onHand: number; type: 'adjustment' | 'receipt' | 'count'; reason: string; comment?: string; refId?: string }) {
  const now = new Date().toISOString();
  const lvl = await level(db, input.variantId, input.warehouseId);
  const before = lvl?.onHand ?? 0;
  const change = input.onHand - before;
  if (lvl) await db.update(s.stockLevels).set({ onHand: input.onHand, updatedAt: now }).where(and(eq(s.stockLevels.variantId, input.variantId), eq(s.stockLevels.warehouseId, input.warehouseId)));
  else await db.insert(s.stockLevels).values({ variantId: input.variantId, warehouseId: input.warehouseId, onHand: input.onHand, updatedAt: now });
  if (change !== 0 || input.type === 'count') {
    await db.insert(s.stockLedger).values({
      id: newId('sl'),
      variantId: input.variantId,
      warehouseId: input.warehouseId,
      eventType: input.type,
      change,
      balanceAfter: input.onHand,
      reason: input.reason,
      comment: input.comment || null,
      referenceType: input.type === 'adjustment' ? null : input.type,
      referenceId: input.refId ?? null,
      actor: actor(),
    });
  }
  return { before, after: input.onHand, change };
}

export function adminStockRoutes(db: Db) {
  const app = new Hono();

  app.get('/admin/warehouses', async (c) => c.json(await db.select().from(s.warehouses).orderBy(desc(s.warehouses.isDefault))));

  /** Saldolistan: en rad per variant och lager. */
  app.get('/admin/stock', async (c) => {
    const [names, levels, warehouses] = await Promise.all([variantNames(db), db.select().from(s.stockLevels), db.select().from(s.warehouses)]);
    const wh = c.req.query('warehouse') || warehouses.find((w) => w.isDefault)?.id || 'wh_own';
    const byVariant = new Map(levels.filter((l) => l.warehouseId === wh).map((l) => [l.variantId, l]));
    return c.json({
      warehouse: wh,
      warehouses: warehouses.map((w) => ({ id: w.id, name: w.name, kind: w.kind, status: w.status, isDefault: w.isDefault })),
      rows: names
        .filter((n) => n.status !== 'not_offered' && n.productStatus !== 'archived')
        .map((n) => {
          const l = byVariant.get(n.id);
          const onHand = l?.onHand ?? 0;
          const reserved = l?.reserved ?? 0;
          const blocked = l?.blocked ?? 0;
          const available = Math.max(0, onHand - reserved - blocked);
          const reorderPoint = l?.reorderPoint ?? null;
          return { variantId: n.id, sku: n.sku, ean: n.gtin ?? '', product: n.product, label: n.label, onHand, reserved, blocked, available, reorderPoint, low: reorderPoint !== null && available <= reorderPoint, updatedAt: l?.updatedAt ?? null };
        }),
    });
  });

  /** En variant: saldo per lager och hela lagerhistoriken. */
  app.get('/admin/stock/:variantId', async (c) => {
    const id = c.req.param('variantId');
    const [n] = await variantNames(db, [id]);
    if (!n) return c.json({ error: 'Varianten finns inte.' }, 404);
    const [levels, ledger, warehouses] = await Promise.all([
      db.select().from(s.stockLevels).where(eq(s.stockLevels.variantId, id)),
      db.select().from(s.stockLedger).where(eq(s.stockLedger.variantId, id)).orderBy(desc(s.stockLedger.createdAt)).limit(300),
      db.select().from(s.warehouses),
    ]);
    const whName = new Map(warehouses.map((w) => [w.id, w.name]));
    // Ordernummer för försäljningsrader, så att de går att klicka på.
    const orderIds = ledger.filter((l) => l.referenceType === 'order' && l.referenceId).map((l) => l.referenceId!);
    const orders = orderIds.length ? await db.select({ id: s.orders.id, number: s.orders.number }).from(s.orders).where(inArray(s.orders.id, orderIds)) : [];
    const orderNo = new Map(orders.map((o) => [o.id, o.number]));
    return c.json({
      variant: { id: n.id, sku: n.sku, product: n.product, label: n.label, familyId: n.familyId },
      levels: levels.map((l) => ({ ...l, warehouse: whName.get(l.warehouseId) ?? l.warehouseId, available: Math.max(0, l.onHand - l.reserved - l.blocked) })),
      ledger: ledger.map((l) => ({ ...l, warehouse: whName.get(l.warehouseId) ?? l.warehouseId, orderNumber: l.referenceId ? (orderNo.get(l.referenceId) ?? null) : null })),
      reasons: REASONS,
    });
  });

  /** Justera saldot ("jag räknade och har 46"). Antingen nytt saldo eller en förändring. */
  app.post('/admin/stock/adjust', async (c) => {
    const body = z
      .object({
        variantId: z.string().min(1),
        warehouseId: z.string().min(1),
        onHand: z.number().int().min(0, 'Saldot kan inte vara negativt.').max(1_000_000).optional(),
        change: z.number().int().min(-1_000_000).max(1_000_000).optional(),
        reason: z.enum(Object.keys(REASONS) as [Reason, ...Reason[]], { message: 'Välj en orsak.' }),
        comment: z.string().trim().max(300).optional(),
      })
      .refine((b) => b.onHand !== undefined || (b.change !== undefined && b.change !== 0), { message: 'Ange nytt saldo eller hur många som ska läggas till eller dras bort.' })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const b = body.data;
    const [n] = await variantNames(db, [b.variantId]);
    if (!n) return c.json({ error: 'Varianten finns inte.' }, 404);
    const lvl = await level(db, b.variantId, b.warehouseId);
    const onHand = b.onHand ?? (lvl?.onHand ?? 0) + (b.change ?? 0);
    if (onHand < 0) return c.json({ error: `Det finns bara ${lvl?.onHand ?? 0} i lager.` }, 400);
    if (onHand < (lvl?.reserved ?? 0)) return c.json({ error: `${lvl!.reserved} st är reserverade för ordrar som inte skickats. Saldot kan inte bli lägre än så.` }, 409);
    const r = await setOnHand(db, { variantId: b.variantId, warehouseId: b.warehouseId, onHand, type: 'adjustment', reason: REASONS[b.reason], comment: b.comment });
    if (r.change) await logChange(db, { action: 'Saldo justerat', object: `Lager: ${n.product}${n.label ? ` · ${n.label}` : ''}`, details: [{ field: `I lager (${REASONS[b.reason]})`, from: r.before, to: r.after }] });
    return c.json(r);
  });

  /** Beställningspunkt: varna när tillgängligt saldo når hit. null tar bort varningen. */
  app.put('/admin/stock/:variantId/reorder-point', async (c) => {
    const body = z.object({ warehouseId: z.string().min(1), reorderPoint: z.number().int().min(0).max(100000).nullable() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Ange ett antal (0 eller mer), eller töm fältet.' }, 400);
    const id = c.req.param('variantId');
    const lvl = await level(db, id, body.data.warehouseId);
    if (lvl) await db.update(s.stockLevels).set({ reorderPoint: body.data.reorderPoint }).where(and(eq(s.stockLevels.variantId, id), eq(s.stockLevels.warehouseId, body.data.warehouseId)));
    else await db.insert(s.stockLevels).values({ variantId: id, warehouseId: body.data.warehouseId, onHand: 0, reorderPoint: body.data.reorderPoint, updatedAt: new Date().toISOString() });
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- Inleveranser

  /** Registrera en inleverans: flera varianter på en gång. Saldot ökar. */
  app.post('/admin/stock/receipts', async (c) => {
    const body = z
      .object({
        warehouseId: z.string().min(1),
        supplier: z.string().trim().max(80).default(''),
        reference: z.string().trim().max(80).default(''),
        lines: z.array(z.object({ variantId: z.string().min(1), quantity: z.number().int().min(1, 'Antal måste vara minst 1.').max(100000) })).min(1, 'Lägg till minst en vara.').max(200),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const b = body.data;
    const id = newId('rc');
    const reason = ['Inleverans', b.supplier, b.reference].filter(Boolean).join(' · ');
    let total = 0;
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      for (const l of b.lines) {
        const lvl = await level(tx, l.variantId, b.warehouseId);
        await setOnHand(tx, { variantId: l.variantId, warehouseId: b.warehouseId, onHand: (lvl?.onHand ?? 0) + l.quantity, type: 'receipt', reason, refId: id });
        total += l.quantity;
      }
    });
    await logChange(db, { action: 'Inleverans registrerad', object: `Lager: ${reason}`, details: [{ field: 'Antal', from: '', to: `${total} st (${b.lines.length} varianter)` }] });
    return c.json({ id, total });
  });

  app.get('/admin/stock-receipts', async (c) => {
    const rows = await db.select().from(s.stockLedger).where(eq(s.stockLedger.eventType, 'receipt')).orderBy(desc(s.stockLedger.createdAt)).limit(1000);
    const names = new Map((await variantNames(db, [...new Set(rows.map((r) => r.variantId))])).map((n) => [n.id, n]));
    const groups = new Map<string, { id: string; createdAt: string; actor: string; reason: string; warehouseId: string; total: number; lines: { variantId: string; name: string; quantity: number }[] }>();
    for (const r of rows) {
      const key = r.referenceId ?? r.id;
      const g = groups.get(key) ?? { id: key, createdAt: r.createdAt, actor: r.actor, reason: r.reason ?? '', warehouseId: r.warehouseId, total: 0, lines: [] };
      const n = names.get(r.variantId);
      g.total += r.change;
      g.lines.push({ variantId: r.variantId, name: n ? `${n.product}${n.label ? ` · ${n.label}` : ''}` : r.variantId, quantity: r.change });
      groups.set(key, g);
    }
    return c.json([...groups.values()].slice(0, 100));
  });

  // ---------------------------------------------------------------- Inventering

  /** Spara en inventering: räknat antal per variant. Bara skillnader ändrar saldot, men allt räknat sparas. */
  app.post('/admin/stock/counts', async (c) => {
    const body = z
      .object({
        warehouseId: z.string().min(1),
        comment: z.string().trim().max(300).default(''),
        lines: z.array(z.object({ variantId: z.string().min(1), counted: z.number().int().min(0).max(1_000_000) })).min(1, 'Räkna minst en vara.').max(2000),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const b = body.data;
    // Kontrollera reservationer först, så att inget sparas halvvägs.
    for (const l of b.lines) {
      const lvl = await level(db, l.variantId, b.warehouseId);
      if (lvl && l.counted < lvl.reserved) {
        const [n] = await variantNames(db, [l.variantId]);
        return c.json({ error: `${n?.product ?? 'En vara'}${n?.label ? ` · ${n.label}` : ''}: ${lvl.reserved} st är reserverade för ordrar som inte skickats. Skicka eller avbryt dem först, eller räkna igen.` }, 409);
      }
    }
    const id = newId('ct');
    let changed = 0;
    let diff = 0;
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      for (const l of b.lines) {
        const r = await setOnHand(tx, { variantId: l.variantId, warehouseId: b.warehouseId, onHand: l.counted, type: 'count', reason: 'Inventering', comment: b.comment, refId: id });
        if (r.change) {
          changed++;
          diff += r.change;
        }
      }
    });
    await logChange(db, { action: 'Inventering sparad', object: 'Lager: inventering', details: [{ field: 'Räknade varianter', from: '', to: `${b.lines.length} st, ${changed} med skillnad (${diff >= 0 ? '+' : ''}${diff} st totalt)` }] });
    return c.json({ id, counted: b.lines.length, changed, difference: diff });
  });

  return app;
}
