/**
 * Admin → Inställningar → Omdirigeringar: lista, lägg till, ändra, ta bort, importera CSV och testa en adress.
 */
import { desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { clearRedirectCache, normalizePath, normalizeTarget, parseRedirectCsv, redirectProblem, resolveRedirect, upsertRedirect } from '../lib/redirects.ts';

const pair = z.object({ from: z.string().max(2000), to: z.string().max(2000) });

export function redirectRoutes(db: Db) {
  const app = new Hono();

  app.get('/admin/redirects', async (c) => c.json(await db.select().from(s.redirects).orderBy(desc(s.redirects.createdAt))));

  /** Lägg till en omdirigering. Finns den gamla adressen redan nekas det (ändra den i stället). */
  app.post('/admin/redirects', async (c) => {
    const body = pair.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Fyll i gammal och ny adress.' }, 400);
    const from = normalizePath(body.data.from);
    const [dupe] = await db.select().from(s.redirects).where(eq(s.redirects.fromPath, from));
    if (dupe) return c.json({ error: `${from} skickas redan till ${dupe.toPath}. Ändra den raden i stället.` }, 409);
    const r = await upsertRedirect(db, body.data.from, body.data.to, 'manual');
    if ('error' in r) return c.json({ error: r.error }, 400);
    await logChange(db, { action: 'Omdirigering tillagd', object: `Omdirigering: ${r.from}`, details: [{ field: 'Ny adress', from: '', to: r.to }] });
    return c.json(r);
  });

  app.put('/admin/redirects/:id', async (c) => {
    const body = pair.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Fyll i gammal och ny adress.' }, 400);
    const [row] = await db.select().from(s.redirects).where(eq(s.redirects.id, c.req.param('id')));
    if (!row) return c.json({ error: 'Omdirigeringen finns inte.' }, 404);
    const from = normalizePath(body.data.from);
    const to = normalizeTarget(body.data.to);
    const problem = redirectProblem(from, to);
    if (problem) return c.json({ error: problem }, 400);
    const [dupe] = await db.select().from(s.redirects).where(eq(s.redirects.fromPath, from));
    if (dupe && dupe.id !== row.id) return c.json({ error: `Det finns redan en omdirigering från ${from}.` }, 409);
    await db.update(s.redirects).set({ fromPath: from, toPath: to, updatedAt: new Date().toISOString() }).where(eq(s.redirects.id, row.id));
    clearRedirectCache();
    await logChange(db, {
      action: 'Omdirigering ändrad',
      object: `Omdirigering: ${from}`,
      details: [...(row.fromPath !== from ? [{ field: 'Gammal adress', from: row.fromPath, to: from }] : []), ...(row.toPath !== to ? [{ field: 'Ny adress', from: row.toPath, to }] : [])],
    });
    return c.json({ ok: true, from, to });
  });

  app.delete('/admin/redirects/:id', async (c) => {
    const [row] = await db.select().from(s.redirects).where(eq(s.redirects.id, c.req.param('id')));
    if (!row) return c.json({ error: 'Omdirigeringen finns inte.' }, 404);
    await db.delete(s.redirects).where(eq(s.redirects.id, row.id));
    clearRedirectCache();
    await logChange(db, { action: 'Omdirigering borttagen', object: `Omdirigering: ${row.fromPath}`, details: [{ field: 'Ny adress', from: row.toPath, to: '' }] });
    return c.json({ ok: true });
  });

  /** Importera många på en gång från en CSV (Shopify: Online Store → Navigation → URL redirects → Export). Samma gamla adress uppdateras. */
  app.post('/admin/redirects/import', async (c) => {
    const body = z.object({ csv: z.string().max(5_000_000) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success || !body.data.csv.trim()) return c.json({ error: 'Välj en CSV-fil eller klistra in rader.' }, 400);
    const rows = parseRedirectCsv(body.data.csv);
    if (rows.length > 20000) return c.json({ error: 'Högst 20 000 rader åt gången.' }, 400);
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const errors: { row: number; from: string; error: string }[] = [];
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      for (const [i, r] of rows.entries()) {
        const res = await upsertRedirect(tx, r.from, r.to, 'import');
        if ('error' in res) errors.push({ row: i + 1, from: r.from, error: res.error ?? '' });
        else if (res.created) created++;
        else if (res.changed) updated++;
        else unchanged++;
      }
    });
    clearRedirectCache();
    if (created || updated) await logChange(db, { action: 'Omdirigeringar importerade', object: 'Omdirigeringar', details: [{ field: 'Import', from: '', to: `${created} nya, ${updated} ändrade` }] });
    return c.json({ rows: rows.length, created, updated, unchanged, errors: errors.slice(0, 50), errorCount: errors.length });
  });

  /** Testa vart en adress skickas. */
  app.get('/admin/redirects/test', async (c) => {
    const path = c.req.query('path') ?? '';
    const r = await resolveRedirect(db, path);
    return c.json({ path: normalizePath(path), to: r?.to ?? null, rule: r?.rule ?? null });
  });

  return app;
}
