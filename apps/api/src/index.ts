/**
 * Startar SELFITs server. I produktion visar den även butikens byggda sidor,
 * så att allt körs som en enda app (t.ex. hos Hostinger).
 *
 * Miljövariabler:
 *   PORT           port att lyssna på (standard 3001)
 *   DATABASE_URL   databas (standard: ~/selfit-data/selfit.db i produktion, ./data/selfit.db lokalt)
 *   SEED_IF_EMPTY  "true" fyller en tom databas med exempeldata
 *   SITE_PASSWORD  om satt krävs lösenord för hela sajten (användarnamn: SITE_USER, standard "selfit")
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { siteLock } from './lib/siteLock.ts';
import { compress } from 'hono/compress';
import { createApp } from './app.ts';
import { createDb, defaultDatabaseUrl } from './db/client.ts';
import { buildStorefrontProducts } from './lib/storefront.ts';
import { publicCampaigns } from './lib/campaigns.ts';
import { iconType } from '../../web/src/data/branding.ts';

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
import { today } from './lib/pricing.ts';
import { markDatabaseCreated } from './db/meta.ts';
import { syncReferenceData, syncVatClasses } from './routes/adminProducts.ts';
import { loadTaxonomy, syncTaxonomy } from './routes/taxonomy.ts';
import { readSettings, syncShipping } from './routes/settings.ts';
import { uploadsDir } from './lib/paths-data.ts';
import { runMigrations } from './db/migrate.ts';
import * as s from './db/schema.ts';
import { cleanSeedPriceHistory, isEmpty, seed } from './db/seed.ts';
import { findDir, here } from './lib/paths.ts';
import { redirectMiddleware } from './lib/redirects.ts';
import { applyMeta, pageMeta, robotsTxt, sitemapEntries, sitemapXml } from './lib/seo.ts';
import { originFrom } from './lib/orderEmails.ts';

const db = createDb();
await runMigrations(db);
await markDatabaseCreated(db);
console.log(`Databas: ${defaultDatabaseUrl().replace(/^file:/, '')}`);
if (process.env.SEED_IF_EMPTY === 'true' && (await isEmpty(db))) {
  await seed(db);
  console.log('Tom databas fylld med exempeldata.');
}
// Nya kategorier och varumärken i koden läggs till i databasen (befintliga rörs inte).
await syncReferenceData(db);
// Produkttyper och underkategorier läggs in i databasen och läses in i minnet.
await syncTaxonomy(db);
await syncShipping(db);
// Momsen ska alltid följa produkttypen (livsmedel, dryck och kosttillskott har lägre moms).
// Påhittad prishistorik från de första exempeldatan tas bort en gång.
const priceRows = await cleanSeedPriceHistory(db);
if (priceRows) console.log(`Påhittad prishistorik borttagen (${priceRows} rader).`);
const vatFixed = await syncVatClasses(db);
if (vatFixed) console.log(`Moms rättad på ${vatFixed} varianter.`);

const root = new Hono();

// Komprimera svar (gzip) – koden blir ungefär en tredjedel så stor att ladda ner.
root.use('*', compress());

const password = process.env.SITE_PASSWORD;
if (password) {
  // Egen inloggningssida (fungerar i alla webbläsare). Basic Auth fungerar också.
  root.use('*', siteLock(process.env.SITE_USER ?? 'selfit', password));
}

// Gamla adresser (t.ex. från Shopify) skickas vidare till nya med 301.
root.use('*', redirectMiddleware(db));

root.route('/', createApp(db));

// Bilder som laddats upp i Admin (ligger bredvid databasen, finns kvar vid uppdateringar).
const UPLOAD_TYPES: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };
root.get('/uploads/:name', async (c) => {
  const name = c.req.param('name');
  const ext = name.split('.').pop() ?? '';
  if (!/^[\w-]+\.(webp|jpg|png)$/.test(name)) return c.notFound();
  try {
    const data = await readFile(join(uploadsDir(), name));
    return c.body(data, 200, { 'Content-Type': UPLOAD_TYPES[ext], 'Cache-Control': 'public, max-age=31536000, immutable' });
  } catch {
    return c.notFound();
  }
});

// Butikens byggda sidor (apps/web/dist/public), om de finns.
const dir = here(import.meta.url);
const webDir = findDir(`${dir}/../../web/dist/public`);
if (webDir) {
  const indexHtml = readFileSync(`${webDir}/index.html`, 'utf8');
  // Startsidans toppbild börjar laddas direkt, innan JavaScript har körts.
  const homeHtml = indexHtml.replace(
    '</head>',
    '    <link rel="preload" as="image" href="/images/hero.webp" imagesrcset="/images/hero-480.webp 480w, /images/hero-720.webp 720w, /images/hero.webp 900w" imagesizes="(min-width: 1024px) 440px, (min-width: 900px) 45vw, 92vw" fetchpriority="high" />\n  </head>',
  );

  // Cache: filer i /assets har versionsnummer i namnet och kan sparas ett år.
  // Bilder sparas en vecka. HTML kontrolleras alltid så att nya versioner syns direkt.
  root.use('*', async (c, next) => {
    await next();
    if (c.res.status !== 200 || c.res.headers.has('Cache-Control')) return;
    const path = c.req.path;
    if (path.startsWith('/assets/')) c.header('Cache-Control', 'public, max-age=31536000, immutable');
    else if (path.startsWith('/images/') || path === '/favicon.svg') c.header('Cache-Control', 'public, max-age=604800');
    else if (!path.startsWith('/api/')) c.header('Cache-Control', 'no-cache');
  });

  // robots.txt och sitemap.xml skapas av servern (före de vanliga filerna), så att de alltid är aktuella.
  root.get('/robots.txt', (c) => c.text(robotsTxt(originFrom(c), Boolean(password)), 200, { 'Cache-Control': 'public, max-age=3600' }));
  root.get('/sitemap.xml', async (c) => c.body(sitemapXml(originFrom(c), await sitemapEntries(db)), 200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }));

  const statics = serveStatic({ root: relative(process.cwd(), webDir) });
  // "/" hanteras nedan (med förladdad toppbild), allt annat som filer om de finns.
  root.use('*', (c, next) => (c.req.path === '/' || c.req.path === '/index.html' ? next() : statics(c, next)));
  // Alla andra adresser (t.ex. /produkt/pwo-plus) visar butikens startfil.
  // Produktlistan bäddas in i sidan, så att butiken kan visas direkt utan ett extra anrop.
  root.get('*', async (c) => {
    if (c.req.path.startsWith('/api/')) return c.notFound();
    const html = c.req.path === '/' ? homeHtml : indexHtml;
    // Produkttyper och kategorier (från Admin) skickas med till alla sidor, även Admin.
    const taxonomyJson = JSON.stringify(await loadTaxonomy(db)).replace(/</g, '\\u003c');
    const settings = await readSettings(db);
    const shippingJson = JSON.stringify(settings.shipping).replace(/</g, '\\u003c');
    // Frakten (priser och gräns för fri frakt) följer med på samma sätt.
    // Logga och favicon från Admin. Faviconen byts direkt i sidans HTML.
    const brand = settings.branding;
    const brandingJson = JSON.stringify(brand).replace(/</g, '\\u003c');
    const iconHref = escapeAttr(brand.favicon);
    const withIcon = (h: string) =>
      h.replace(
        /<link rel="icon"[^>]*>/,
        `<link rel="icon" type="${iconType(brand.favicon)}" href="${iconHref}" />${brand.favicon.endsWith('.svg') ? '' : `\n    <link rel="apple-touch-icon" href="${iconHref}" />`}`, // iPhone kan inte använda SVG som hemskärmsikon
      );
    const taxonomyTag = `<script id="taxonomy-data" type="application/json">${taxonomyJson}</script>\n  <script id="shipping-data" type="application/json">${shippingJson}</script>\n  <script id="branding-data" type="application/json">${brandingJson}</script>`;
    if (c.req.path.startsWith('/admin')) return c.html(withIcon(html).replace(/<meta name="robots"[^>]*>/, '<meta name="robots" content="noindex, nofollow" />').replace('</head>', `${taxonomyTag}\n  </head>`));
    // Rätt titel, beskrivning, delningsbild och strukturerad data för just den här sidan (för Google och delade länkar).
    const origin = originFrom(c);
    const meta = await pageMeta(db, c.req.path, origin, settings);
    const json = JSON.stringify(await buildStorefrontProducts(db)).replace(/</g, '\\u003c');
    // Varumärkenas namn och beskrivning från Admin, för varumärkessidorna.
    const brandRows = await db.select({ slug: s.brands.slug, name: s.brands.name, intro: s.brands.intro }).from(s.brands);
    const brandJson = JSON.stringify(brandRows).replace(/</g, '\\u003c');
    // Kampanjer som pågår (banner och kampanjsida).
    const campaignJson = JSON.stringify(await publicCampaigns(db, today())).replace(/</g, '\\u003c');
    return c.html(
      applyMeta(withIcon(html), meta, origin, settings).replace(
        '</head>',
        `<script id="catalog-data" type="application/json">${json}</script>\n  <script id="brand-data" type="application/json">${brandJson}</script>\n  <script id="campaign-data" type="application/json">${campaignJson}</script>\n  ${taxonomyTag}\n  </head>`,
      ),
    );
  });
}

const port = Number(process.env.PORT ?? 3001);
serve({ fetch: root.fetch, port }, () => {
  console.log(`SELFIT kör på http://localhost:${port}${webDir ? '' : ' (endast API)'}`);
});
