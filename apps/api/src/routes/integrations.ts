/**
 * Admin → Lager → Lager och synk: koppling till DSV (Ongoing WMS).
 */
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { DSV_WAREHOUSE, loadOngoing, normalizeBaseUrl, ongoingReadiness, saveOngoing, testOngoing } from '../lib/ongoing.ts';

export function integrationRoutes(db: Db) {
  const app = new Hono();

  /** Uppgifterna (utan lösenord), lagrets läge och checklistan. */
  app.get('/admin/integrations/ongoing', async (c) => {
    const cfg = await loadOngoing(db);
    const [wh] = await db.select().from(s.warehouses).where(eq(s.warehouses.id, DSV_WAREHOUSE));
    const { password, ...rest } = cfg;
    return c.json({ ...rest, hasPassword: Boolean(password), warehouse: wh ? { name: wh.name, status: wh.status } : null, readiness: await ongoingReadiness(db, cfg) });
  });

  /** Spara uppgifter. Tomt lösenord = behåll det som är sparat. */
  app.put('/admin/integrations/ongoing', async (c) => {
    const body = z
      .object({
        baseUrl: z.string().trim().max(300).default(''),
        username: z.string().trim().max(200).default(''),
        password: z.string().max(500).optional(),
        goodsOwnerId: z.union([z.number().int().positive('Varuägar-ID är ett heltal, t.ex. 123.'), z.null()]).default(null),
        transporters: z.record(z.string(), z.object({ transporterCode: z.string().trim().max(60).default(''), serviceCode: z.string().trim().max(60).default('') })).default({}),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const b = body.data;
    const baseUrl = normalizeBaseUrl(b.baseUrl);
    if (baseUrl && !/^https:\/\/[^/\s]+\.[^/\s]+/i.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(baseUrl)) return c.json({ error: 'API-adressen ska börja med https://, t.ex. https://api.ongoingsystems.se/namn.' }, 400);
    const before = await loadOngoing(db);
    const credsChanged = before.baseUrl !== baseUrl || before.username !== b.username || before.goodsOwnerId !== b.goodsOwnerId || Boolean(b.password);
    const next = {
      ...before,
      baseUrl,
      username: b.username,
      password: b.password ? b.password : before.password,
      goodsOwnerId: b.goodsOwnerId,
      transporters: b.transporters,
      // Nya uppgifter behöver testas igen.
      lastTest: credsChanged ? null : before.lastTest,
    };
    await saveOngoing(db, next);
    await logChange(db, {
      action: 'Inställning ändrad',
      object: 'Koppling till DSV (Ongoing)',
      details: [
        ...(before.baseUrl !== baseUrl ? [{ field: 'API-adress', from: before.baseUrl, to: baseUrl }] : []),
        ...(before.username !== b.username ? [{ field: 'Användarnamn', from: before.username, to: b.username }] : []),
        ...(b.password ? [{ field: 'Lösenord', from: '', to: 'nytt lösenord sparat' }] : []),
        ...(before.goodsOwnerId !== b.goodsOwnerId ? [{ field: 'Varuägar-ID', from: before.goodsOwnerId ?? '', to: b.goodsOwnerId ?? '' }] : []),
        ...(JSON.stringify(before.transporters) !== JSON.stringify(b.transporters) ? [{ field: 'Koder för fraktbolag', from: 'tidigare', to: 'ändrade' }] : []),
      ],
    });
    return c.json({ ok: true });
  });

  /** Testa anslutningen med de sparade uppgifterna. */
  app.post('/admin/integrations/ongoing/test', async (c) => {
    const cfg = await loadOngoing(db);
    const r = await testOngoing(cfg);
    await saveOngoing(db, { ...cfg, lastTest: { ok: r.ok, at: new Date().toISOString(), message: r.message } });
    return c.json(r);
  });

  return app;
}
