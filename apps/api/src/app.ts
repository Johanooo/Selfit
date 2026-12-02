import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { eq } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import * as s from './db/schema.ts';

const STARTED_AT = new Date().toISOString();
import { cartRoutes } from './routes/cart.ts';
import { catalogRoutes } from './routes/catalog.ts';
import { adminProductRoutes } from './routes/adminProducts.ts';
import { auditRoutes } from './routes/audit.ts';
import { mediaRoutes } from './routes/media.ts';
import { brandRoutes } from './routes/brands.ts';
import { discountRoutes } from './routes/discounts.ts';
import { campaignRoutes } from './routes/campaigns.ts';
import { trashRoutes } from './routes/trash.ts';
import { backupRoutes } from './routes/backup.ts';
import { adminUserRoutes } from './routes/adminUsers.ts';
import { checkoutRoutes } from './routes/checkout.ts';
import { adminOrderRoutes } from './routes/adminOrders.ts';
import { adminStockRoutes } from './routes/adminStock.ts';
import { redirectRoutes } from './routes/redirects.ts';
import { pickPackRoutes } from './routes/pickPack.ts';
import { integrationRoutes } from './routes/integrations.ts';
import { customerServiceRoutes } from './routes/customerService.ts';
import { adminReportRoutes } from './routes/adminReports.ts';
import { adminOverviewRoutes } from './routes/adminOverview.ts';
import { emailSettingsRoutes } from './routes/emailSettings.ts';
import { requireAdmin } from './lib/adminAuth.ts';
import { pageRoutes } from './routes/pages.ts';
import { settingsRoutes } from './routes/settings.ts';
import { taxRoutes } from './routes/tax.ts';
import { taxonomyRoutes } from './routes/taxonomy.ts';
import { syncVatClasses } from './routes/adminProducts.ts';

/**
 * adminAuth: kräv inloggning och rätt roll för /api/admin/*. Alltid på i den riktiga servern;
 * testerna kan stänga av den för att testa resten av API:t för sig.
 */
export function createApp(db: Db, opts: { adminAuth?: boolean } = {}) {
  const app = new Hono().basePath('/api');
  if (process.env.NODE_ENV !== 'test') app.use(logger());
  // Svar från API:t får aldrig sparas (varken av webbläsaren eller av en cache hos webbhotellet),
  // annars kan t.ex. rapporter och ordrar visa gamla siffror.
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });
  if (opts.adminAuth !== false) app.use('/admin/*', requireAdmin(db));
  /** Visar att servern lever och sedan när databasen funnits (för att se att den överlever uppdateringar). */
  app.get('/health', async (c) => {
    const [row] = await db.select().from(s.siteSettings).where(eq(s.siteSettings.key, '_meta'));
    return c.json({ status: 'ok', databaseCreated: (row?.value as { createdAt?: string } | undefined)?.createdAt ?? null, startedAt: STARTED_AT });
  });
  app.route('/', catalogRoutes(db));
  app.route('/', cartRoutes(db));
  app.route('/', settingsRoutes(db));
  app.route('/', pageRoutes(db));
  app.route('/', auditRoutes(db));
  app.route('/', adminProductRoutes(db));
  app.route('/', mediaRoutes(db));
  app.route('/', brandRoutes(db));
  app.route('/', discountRoutes(db));
  app.route('/', campaignRoutes(db));
  // Kategorier och produkttyper som läggs tillbaka ska också rätta momsen.
  app.route('/', trashRoutes(db, () => syncVatClasses(db)));
  app.route('/', backupRoutes(db));
  app.route('/', adminUserRoutes(db));
  app.route('/', checkoutRoutes(db));
  app.route('/', adminOrderRoutes(db));
  app.route('/', adminStockRoutes(db));
  app.route('/', redirectRoutes(db));
  app.route('/', pickPackRoutes(db));
  app.route('/', integrationRoutes(db));
  app.route('/', customerServiceRoutes(db));
  app.route('/', adminReportRoutes(db));
  app.route('/', adminOverviewRoutes(db));
  app.route('/', emailSettingsRoutes(db));
  app.route('/', taxRoutes(db));
  // Ändras momsen på en produkttyp rättas varianterna direkt.
  app.route('/', taxonomyRoutes(db, () => syncVatClasses(db)));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: 'Något gick fel på servern.' }, 500);
  });
  return app;
}
