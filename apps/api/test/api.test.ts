import { eq } from 'drizzle-orm';
import { mkdtempSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import net from 'node:net';
import { createApp } from '../src/app.ts';
import { flushMail } from '../src/lib/orderEmails.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { markDatabaseCreated } from '../src/db/meta.ts';
import { syncReferenceData, syncVatClasses } from '../src/routes/adminProducts.ts';
import { syncTaxonomy } from '../src/routes/taxonomy.ts';
import * as s from '../src/db/schema.ts';
import { depositRatesOn, lowest30, lowestPrice30Days, today } from '../src/lib/pricing.ts';
import { campaignPrice, lineFor, withCampaigns } from '../../web/src/data/campaigns.ts';
import { quoteCart } from '../src/routes/cart.ts';
import { Hono } from 'hono';
import { siteLock } from '../src/lib/siteLock.ts';
import { applyMeta, pageMeta, robotsTxt, sitemapEntries, sitemapXml } from '../src/lib/seo.ts';
import { readSettings } from '../src/routes/settings.ts';

let db: Db;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'selfit-'));
  db = createDb(`file:${join(dir, 'test.db')}`);
  await runMigrations(db);
  await markDatabaseCreated(db);
  await seed(db);
  await syncReferenceData(db);
  await syncTaxonomy(db);
  // Resten av API:t testas utan inloggning. Inloggning och roller testas för sig längst ner.
  app = createApp(db, { adminAuth: false });
});

const get = async (path: string) => {
  const res = await app.request(`/api${path}`);
  return { status: res.status, body: (await res.json()) as any };
};

describe('katalog', () => {
  it('hittar PWO+ via sök på smak och via kategori', async () => {
    const bySearch = await get(`/products?q=${encodeURIComponent('Blåbär')}`);
    expect(bySearch.body.map((p: any) => p.slug)).toContain('pwo-plus');
    const byCategory = await get('/products?category=drycker');
    expect(byCategory.body.map((p: any) => p.slug)).toContain('pwo-plus');
    expect(byCategory.body.every((p: any) => p.slug !== 'handkram')).toBe(true);
  });

  it('visar varianter med pris i öre, jämförpris och saldo', async () => {
    const { status, body } = await get('/products/pwo-plus');
    expect(status).toBe(200);
    expect(body.variants).toHaveLength(18);
    const six = body.variants.find((v: any) => v.id === 'pwo-plus-blueberry-6');
    expect(six.priceOre).toBe(14900);
    expect(six.netAmount).toBeCloseTo(1.98);
    expect(six.comparePriceOre).toBe(7525); // 149 kr / 1,98 l ≈ 75,25 kr/l
    expect(six.available).toBeGreaterThan(0);
    const missing = body.variants.find((v: any) => v.id === 'pwo-plus-black-edition-24');
    expect(missing.status).toBe('not_offered');
    expect(missing.available).toBe(0);
  });

  it('svarar 404 för okänd produkt', async () => {
    expect((await get('/products/finns-inte')).status).toBe(404);
  });
});

describe('varukorg räknas om på servern', () => {
  it('ett 6-pack: pris, pant, frakt och moms', async () => {
    const q = await quoteCart(db, { lines: [{ variantId: 'pwo-plus-blueberry-6', quantity: 1 }], shippingMethodId: 'ship_ombud' }, '2026-11-24');
    expect(q.ok).toBe(true);
    expect(q.goodsOre).toBe(14900);
    expect(q.depositOre).toBe(600); // 6 burkar × 1 kr
    expect(q.shippingOre).toBe(4900);
    expect(q.totalOre).toBe(20400);
    // 6 % på varan, 25 % på pant och frakt (pant och frakt: öppen fråga till revisor)
    expect(q.vatOre).toBe(843 + 120 + 980);
    expect(q.remainingForFreeOre).toBe(49900 - 14900);
  });

  it('fri frakt över gränsen och 12 % matmoms från 2028', async () => {
    const q = await quoteCart(db, { lines: [{ variantId: 'pwo-plus-blueberry-24', quantity: 1 }], shippingMethodId: 'ship_ombud' }, '2028-01-02');
    expect(q.shippingOre).toBe(0);
    expect(q.lines[0]).toMatchObject({ vatRateBp: 1200 });
  });

  it('stoppar slutsåld och icke-säljbar variant', async () => {
    const q = await quoteCart(db, {
      lines: [
        { variantId: 'pwo-plus-green-apple-6', quantity: 1 },
        { variantId: 'pwo-plus-black-edition-24', quantity: 1 },
        { variantId: 'finns-inte', quantity: 1 },
      ],
    });
    expect(q.ok).toBe(false);
    expect(q.lines.map((l) => l.problem)).toEqual(['insufficient_stock', 'not_offered', 'not_found']);
  });

  it('avvisar ogiltig indata via API:t', async () => {
    const res = await app.request('/api/cart/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lines: [{ variantId: 'x', quantity: 0 }] }),
    });
    expect(res.status).toBe(400);
  });
});

describe('prishistorik', () => {
  it('returnerar ett års prisändringar för en variant', async () => {
    const { status, body } = await get('/variants/pwo-plus-blueberry-12/price-history');
    expect(status).toBe(200);
    expect(body).toHaveLength(1); // bara startpriset, ingen påhittad historik
    expect(body.at(-1).priceOre).toBe(24900);
  });
});

describe('lägsta pris senaste 30 dagarna', () => {
  it('visas efter en prissänkning och försvinner efter 30 dagar', async () => {
    const id = 'test-variant';
    await db.insert(s.variants).values({ id, familyId: 'pf_pwo-plus', sku: 'TEST-1', vatClassId: 'vat-food' });
    await db.insert(s.prices).values([
      { id: 'pr_t1', variantId: id, amountOre: 27900, validFrom: '2026-01-01' },
      { id: 'pr_t2', variantId: id, amountOre: 24900, validFrom: '2026-11-20' },
    ]);
    expect(await lowestPrice30Days(db, id, '2026-11-24')).toBe(27900);
    expect(await lowestPrice30Days(db, id, '2027-01-15')).toBeNull();
    expect(await lowestPrice30Days(db, id, '2026-11-10')).toBeNull();
  });
});

describe('inställningar', () => {
  it('ger standardvärden och sparar ändringar från Admin', async () => {
    const before = await get('/settings');
    expect(before.body.policies.openPurchaseDays).toBe(30);
    const company = { ...before.body.company, legalName: 'SELFIT AB', email: 'hej@selfit.se' };
    const res = await app.request('/api/admin/settings/company', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(company),
    });
    expect(res.status).toBe(200);
    const after = await get('/settings');
    expect(after.body.company.legalName).toBe('SELFIT AB');
    expect(after.body.company.email).toBe('hej@selfit.se');
  });

  it('nekar öppet köp kortare än 14 dagar', async () => {
    const { body } = await get('/settings');
    const res = await app.request('/api/admin/settings/policies', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body.policies, openPurchaseDays: 7 }),
    });
    expect(res.status).toBe(400);
    const err = (await res.json()) as any;
    expect(err.fields.openPurchaseDays).toMatch(/14 dagar/);
  });
});

describe('sidor', () => {
  it('sparar en omskriven sida och kan återställa den', async () => {
    expect((await get('/pages')).body).toEqual([]);
    const page = { title: 'Om oss', summary: 'Kort', sections: [{ heading: 'Hej', body: 'Text med {e-post}.' }] };
    const put = await app.request('/api/admin/pages/om-selfit', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(page) });
    expect(put.status).toBe(200);
    const list = (await get('/pages')).body;
    expect(list[0].slug).toBe('om-selfit');
    expect(list[0].sections[0].body).toBe('Text med {e-post}.');
    await app.request('/api/admin/pages/om-selfit', { method: 'DELETE' });
    expect((await get('/pages')).body).toEqual([]);
  });

  it('nekar okända sidor', async () => {
    const res = await app.request('/api/admin/pages/finns-inte', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', summary: '', sections: [] }) });
    expect(res.status).toBe(404);
  });
});

describe('ändringslogg', () => {
  it('loggar ändringar automatiskt och går inte att ändra eller radera', async () => {
    const log = (await get('/admin/audit')).body;
    expect(log.length).toBeGreaterThan(0);
    const company = log.find((r: any) => r.object === 'Företagsuppgifter');
    expect(company.details.some((d: any) => d.field === 'legalName' && d.to === 'SELFIT AB')).toBe(true);
    expect(log.some((r: any) => r.action === 'Sida ändrad')).toBe(true);
    for (const method of ['PUT', 'DELETE', 'POST']) {
      const res = await app.request('/api/admin/audit', { method });
      expect(res.status).toBe(404);
    }
    // Även direkt i databasen stoppas ändringar och radering.
    await expect(db.update(s.auditLog).set({ actor: 'Någon annan' })).rejects.toThrow();
    await expect(db.delete(s.auditLog)).rejects.toThrow();
    expect((await get('/admin/audit')).body.length).toBe(log.length);
  });
});

describe('hälsokontroll', () => {
  it('visar när databasen skapades', async () => {
    const { body } = await get('/health');
    expect(body.status).toBe('ok');
    expect(body.databaseCreated).toMatch(/^\d{4}-/);
  });
});

describe('butikens produktlista', () => {
  it('bygger produkter i butikens format från databasen', async () => {
    const { status, body } = await get('/storefront/products');
    expect(status).toBe(200);
    const pwo = body.find((p: any) => p.slug === 'pwo-plus');
    expect(pwo.subcategory).toBe('energidryck');
    expect(pwo.variants.length).toBeGreaterThanOrEqual(18);
    const v = pwo.variants.find((x: any) => x.id === 'pwo-plus-blueberry-12');
    expect(v.price).toBeGreaterThan(0);
    expect(v.depositPerUnit).toBe(1);
    expect(v.priceHistory.length).toBeGreaterThan(0);
  });

  it('visar inte arkiverade produkter', async () => {
    await db.update(s.productFamilies).set({ status: 'archived' }).where(eq(s.productFamilies.slug, 'handkram'));
    const { body } = await get('/storefront/products');
    expect(body.some((p: any) => p.slug === 'handkram')).toBe(false);
    await db.update(s.productFamilies).set({ status: 'published' }).where(eq(s.productFamilies.slug, 'handkram'));
  });
});

describe('Admin: produkter', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const tshirt = {
    name: 'Träningströja',
    brandId: 'br_selfit',
    productType: 'klader',
    subcategory: 't-shirts-och-linnen',
    tagline: 'Mjuk och sval',
    description: 'Första stycket.\n\nAndra stycket.',
    vat: 'vat-standard',
    images: [{ src: '/uploads/test.webp', alt: 'Svart tröja' }],
    optionNames: ['Storlek', 'Färg'],
    variants: [
      { options: { Storlek: 'M', Färg: 'Svart' }, price: 299, stock: 5 },
      { options: { Storlek: 'L', Färg: 'Svart' }, price: 299, stock: 0 },
    ],
  };
  let id = '';

  it('skapar ett utkast som inte syns i butiken', async () => {
    const res = await send('POST', '/admin/products', tshirt);
    expect(res.status).toBe(200);
    const p = (await res.json()) as any;
    id = p.id;
    expect(p.status).toBe('draft');
    expect(p.slug).toBe('traningstroja');
    expect(p.variants).toHaveLength(2);
    const shop = (await get('/storefront/products')).body;
    expect(shop.some((x: any) => x.slug === 'traningstroja')).toBe(false);
  });

  it('publicerar och visar produkten i butiken med alternativ och bild', async () => {
    const res = await send('POST', `/admin/products/${id}/status`, { status: 'published' });
    expect(res.status).toBe(200);
    const shop = (await get('/storefront/products')).body;
    const p = shop.find((x: any) => x.slug === 'traningstroja');
    expect(p.optionNames).toEqual(['Storlek', 'Färg']);
    expect(p.variants[0].options).toEqual({ Storlek: 'M', Färg: 'Svart' });
    expect(p.primaryImage).toBe('/uploads/test.webp');
    expect(p.description).toEqual(['Första stycket.', 'Andra stycket.']);
    expect(p.category).toBe('traningsklader');
  });

  it('sparar prisändring i prishistoriken och lagerändring i lagerhistoriken', async () => {
    const p = (await (await send('GET', `/admin/products/${id}`)).json()) as any;
    p.variants[0].price = 249;
    p.variants[0].stock = 8;
    const res = await send('PUT', `/admin/products/${id}`, p);
    expect(res.status).toBe(200);
    const after = (await res.json()) as any;
    expect(after.variants[0].price).toBe(249);
    expect(after.variants[0].stock).toBe(8);
    const ledger = await db.select().from(s.stockLedger).where(eq(s.stockLedger.variantId, after.variants[0].id));
    expect(ledger.map((l) => l.change)).toEqual([5, 3]);
  });

  it('sparar "Passar bra med" och "Liknande" i vald ordning, utan dubbletter och utan produkten själv', async () => {
    const p = (await (await send('GET', `/admin/products/${id}`)).json()) as any;
    expect(p.pairsWith).toEqual([]);
    const res = await send('PUT', `/admin/products/${id}`, { ...p, pairsWith: ['pf_shaker-600', 'pf_pwo-plus', 'pf_shaker-600', id], similar: ['pf_finns-inte', 'pf_multivitamin'] });
    expect(res.status).toBe(200);
    const after = (await res.json()) as any;
    expect(after.pairsWith).toEqual(['pf_shaker-600', 'pf_pwo-plus']);
    expect(after.similar).toEqual(['pf_multivitamin']);
    // Butiken får produkternas adresser i samma ordning.
    const shop = (await get('/storefront/products')).body.find((x: any) => x.slug === after.slug);
    expect(shop.pairsWith).toEqual(['shaker-600', 'pwo-plus']);
    expect(shop.related).toEqual(['multivitamin']);
    // Utelämnat fält ändrar inget. För många nekas.
    const { pairsWith: _p, similar: _s, ...rest } = after;
    expect(((await (await send('PUT', `/admin/products/${id}`, rest)).json()) as any).pairsWith).toEqual(['pf_shaker-600', 'pf_pwo-plus']);
    expect((await send('PUT', `/admin/products/${id}`, { ...after, pairsWith: ['pf_a', 'pf_b', 'pf_c', 'pf_d', 'pf_e'] })).status).toBe(400);
    const log = (await get('/admin/audit')).body;
    expect(log.some((r: any) => r.details?.some((d: any) => d.field === 'Passar bra med'))).toBe(true);
  });

  it('har inga förifyllda rekommendationer och PWO+ ligger bara under Drycker', async () => {
    const pwo = (await get('/storefront/products')).body.find((x: any) => x.slug === 'pwo-plus');
    expect(pwo.pairsWith).toEqual([]);
    expect(pwo.related).toEqual([]);
    expect(pwo.alsoIn ?? []).toEqual([]);
    const supplements = (await get('/products?category=kosttillskott')).body;
    expect(supplements.some((p: any) => p.slug === 'pwo-plus')).toBe(false);
  });

  it('nekar publicering när kategori saknas', async () => {
    const res = await send('POST', '/admin/products', { ...tshirt, name: 'Utan kategori', subcategory: '', status: 'published' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/kategori/);
  });

  it('kopierar en produkt som utkast', async () => {
    const res = await send('POST', `/admin/products/${id}/duplicate`);
    const copy = (await res.json()) as any;
    expect(copy.name).toBe('Träningströja (kopia)');
    expect(copy.status).toBe('draft');
    expect(copy.slug).toBe('traningstroja-kopia');
    expect((await send('DELETE', `/admin/products/${copy.id}`)).status).toBe(200);
  });

  it('tar inte bort publicerade produkter, men arkiverade', async () => {
    expect((await send('DELETE', `/admin/products/${id}`)).status).toBe(409);
    await send('POST', `/admin/products/${id}/status`, { status: 'archived' });
    expect((await send('DELETE', `/admin/products/${id}`)).status).toBe(200);
    expect((await send('GET', `/admin/products/${id}`)).status).toBe(404);
    const log = (await get('/admin/audit')).body;
    expect(log.some((r: any) => r.action === 'Produkt borttagen')).toBe(true);
  });
});

describe('mediebibliotek', () => {
  it('laddar upp, listar, ändrar bildtext och tar bort bilder', async () => {
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array([1, 2, 3])], 'burk.png', { type: 'image/png' }));
    const up = await app.request('/api/admin/media', { method: 'POST', body: fd });
    expect(up.status).toBe(200);
    const img = (await up.json()) as any;
    expect(img.src).toMatch(/^\/uploads\/.+\.png$/);
    const list = (await get('/admin/media')).body;
    expect(list.uploads.some((m: any) => m.id === img.id)).toBe(true);
    const put = await app.request(`/api/admin/media/${img.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ alt: 'Svart burk' }) });
    expect(((await put.json()) as any).alt).toBe('Svart burk');
    expect((await app.request(`/api/admin/media/${img.id}`, { method: 'DELETE' })).status).toBe(200);
  });

  it('tar inte bort bilder som används av en produkt', async () => {
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array([1])], 'x.png', { type: 'image/png' }));
    const img = (await (await app.request('/api/admin/media', { method: 'POST', body: fd })).json()) as any;
    const res = await app.request('/api/admin/products', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Med bild', brandId: 'br_selfit', productType: 'redskap', subcategory: 'shakers-och-flaskor', vat: 'vat-standard', images: [{ src: img.src }], variants: [{ price: 99, stock: 1 }] }),
    });
    expect(res.status).toBe(200);
    const del = await app.request(`/api/admin/media/${img.id}`, { method: 'DELETE' });
    expect(del.status).toBe(409);
    expect(((await del.json()) as any).error).toMatch(/Med bild/);
  });
});

describe('Admin: varumärken', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('kräver att varumärket finns innan det används på en produkt', async () => {
    const res = await send('POST', '/admin/products', { name: 'Skor', brandId: 'br_nike', productType: 'klader', subcategory: 'skor', vat: 'vat-standard', variants: [{ price: 999, stock: 1 }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/Varumärken/);
  });

  it('skapar, nekar dubbletter och tar bara bort oanvända varumärken', async () => {
    const created = await send('POST', '/admin/brands', { name: 'Nike', intro: 'Sportkläder' });
    expect(created.status).toBe(200);
    expect(((await created.json()) as any).id).toBe('br_nike');
    expect((await send('POST', '/admin/brands', { name: 'nike' })).status).toBe(409);
    const prod = await send('POST', '/admin/products', { name: 'Skor', brandId: 'br_nike', productType: 'klader', subcategory: 'skor', vat: 'vat-standard', variants: [{ price: 999, stock: 1 }] });
    expect(prod.status).toBe(200);
    expect((await send('DELETE', '/admin/brands/br_nike')).status).toBe(409);
    const list = (await get('/admin/brands')).body;
    expect(list.find((b: any) => b.id === 'br_nike').products).toBe(1);
  });
});

describe('produkttyper och kategorier', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const fields = { usage: 'usage', contents: 'ingredients', allergens: false, nutrition: false, warnings: true, sizeGuide: false, deposit: false, supplementWarning: false };

  it('har standardtyperna och underkategorierna i databasen', async () => {
    const t = (await get('/admin/taxonomy')).body;
    expect(t.productTypes.map((x: any) => x.id)).toEqual(expect.arrayContaining(['kosttillskott', 'klader', 'redskap']));
    expect(t.categories.find((c: any) => c.slug === 'traningsklader').productType).toBe('klader');
    expect(t.subcategories.some((sc: any) => sc.slug === 'kreatin' && sc.parent === 'kosttillskott')).toBe(true);
  });

  it('skapar en ny produkttyp med normalmoms och en kategori som använder den', async () => {
    const res = await send('POST', '/admin/product-types', { name: 'Receptfria läkemedel', vat: 'vat-standard', fields });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as any;
    expect(id).toBe('receptfria-lakemedel');
    const cat = await send('POST', '/admin/categories', { name: 'Apotek', productType: id });
    expect(cat.status).toBe(200);
    const sub = await send('POST', '/admin/categories', { name: 'Värk och feber', parent: 'apotek' });
    expect(sub.status).toBe(200);
    const prod = await send('POST', '/admin/products', { name: 'Testtablett', brandId: 'br_selfit', productType: id, subcategory: 'vark-och-feber', variants: [{ price: 49, stock: 5 }] });
    expect(prod.status).toBe(200);
    const pid = ((await prod.json()) as any).id;
    const [v] = await db.select().from(s.variants).where(eq(s.variants.familyId, pid));
    expect(v.vatClassId).toBe('vat-standard');
    // Används typen går den inte att ta bort.
    expect((await send('DELETE', `/admin/product-types/${id}`)).status).toBe(409);
    // Kategorin med produkter går inte att ta bort.
    expect((await send('DELETE', '/admin/categories/vark-och-feber')).status).toBe(409);
  });

  it('nekar att ta bort en standardtyp och kräver typ på huvudkategorier', async () => {
    expect((await send('DELETE', '/admin/product-types/klader')).status).toBe(409);
    expect((await send('POST', '/admin/categories', { name: 'Utan typ' })).status).toBe(400);
  });

  it('kan dölja en kategori', async () => {
    const t = (await get('/admin/taxonomy')).body;
    const cat = t.categories.find((c: any) => c.slug === 'halsokost');
    expect((await send('PUT', '/admin/categories/halsokost', { ...cat, parent: null, hidden: true })).status).toBe(200);
    expect((await get('/taxonomy')).body.categories.find((c: any) => c.slug === 'halsokost').hidden).toBe(true);
    await send('PUT', '/admin/categories/halsokost', { ...cat, parent: null, hidden: false });
  });
});

describe('moms och pant i admin', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('visar momssatser med datum och 6 % på livsmedel idag', async () => {
    const tax = (await get('/admin/tax')).body;
    const food = tax.vat.find((v: any) => v.id === 'vat-food');
    const now = food.rates.find((r: any) => r.validFrom <= tax.today && (!r.validTo || r.validTo >= tax.today));
    expect(now.rateBp).toBe(600);
  });

  it('ändrar pant från ett framtida datum och behåller dagens belopp till dess', async () => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 10);
    const from = d.toISOString().slice(0, 10);
    expect((await send('POST', '/admin/deposits/pant-burk/rates', { amount: 2, validFrom: from })).status).toBe(200);
    expect((await depositRatesOn(db, today())).get('pant-burk')).toBe(100);
    expect((await depositRatesOn(db, from)).get('pant-burk')).toBe(200);
  });

  it('nekar ett datum bakåt i tiden', async () => {
    expect((await send('POST', '/admin/deposits/pant-burk/rates', { amount: 3, validFrom: '2020-01-01' })).status).toBe(400);
  });
});

describe('startsida och topprad', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('ger standardinnehåll när inget är sparat', async () => {
    const s0 = (await get('/settings')).body;
    expect(s0.home.hero.title).toBeTruthy();
    expect(s0.navigation.topbar.length).toBeGreaterThan(0);
  });

  it('sparar startsidan och nekar en produktrad utan källa', async () => {
    const current = (await get('/settings')).body.home;
    const next = { ...current, hero: { ...current.hero, title: 'Ny rubrik' }, rows: [...current.rows, { id: 'row-x', title: 'Drycker', source: 'category:drycker', limit: 8, moreLabel: 'Se alla', moreHref: '/kategori/drycker', visible: true }], sections: [...current.sections, { kind: 'row', id: 'row-x' }] };
    const ok = await send('PUT', '/admin/settings/home', next);
    expect(ok.status).toBe(200);
    const saved = (await get('/settings')).body.home;
    expect(saved.hero.title).toBe('Ny rubrik');
    expect(saved.rows.find((r: any) => r.id === 'row-x').source).toBe('category:drycker');
    const bad = await send('PUT', '/admin/settings/home', { ...next, rows: [{ ...next.rows[0], source: 'hackat' }] });
    expect(bad.status).toBe(400);
  });

  it('sparar topprad och menylänkar', async () => {
    const nav = { topbar: [{ label: 'Fri frakt', href: '' }], menuLinks: [{ label: 'Rea', href: '/kollektion/kampanjer', position: 'before', highlight: true }] };
    expect((await send('PUT', '/admin/settings/navigation', nav)).status).toBe(200);
    expect((await get('/settings')).body.navigation).toEqual(nav);
  });
});

describe('vanliga frågor', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('sparar frågor med rubrik och dold-markering, i ordning', async () => {
    const faq = [
      { q: 'Hur lång är leveranstiden?', a: 'Oftast 1–3 vardagar.', category: 'Frakt och leverans' },
      { q: 'Gammal fråga', a: 'Visas inte.', hidden: true },
    ];
    const res = await send('PUT', '/admin/pages/vanliga-fragor', { title: 'Vanliga frågor', summary: 'Snabba svar.', sections: [], faq });
    expect(res.status).toBe(200);
    const page = (await get('/pages')).body.find((p: any) => p.slug === 'vanliga-fragor');
    expect(page.faq).toEqual(faq);
  });

  it('nekar en fråga utan svar', async () => {
    const res = await send('PUT', '/admin/pages/vanliga-fragor', { title: 'Vanliga frågor', summary: '', sections: [], faq: [{ q: 'Fråga', a: '' }] });
    expect(res.status).toBe(400);
  });
});

describe('moms', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('sätter momsen efter produkttyp, oavsett vad formuläret skickar', async () => {
    const shaker = await send('POST', '/admin/products', { name: 'Momstest shaker', brandId: 'br_selfit', productType: 'redskap', subcategory: 'shakers-och-flaskor', vat: 'vat-food', variants: [{ price: 99, stock: 1 }] });
    expect(shaker.status).toBe(200);
    const sid = ((await shaker.json()) as any).id;
    const [sv] = await db.select().from(s.variants).where(eq(s.variants.familyId, sid));
    expect(sv.vatClassId).toBe('vat-standard');

    const bar = await send('POST', '/admin/products', { name: 'Momstest bar', brandId: 'br_selfit', productType: 'livsmedel', subcategory: 'proteinbars', vat: 'vat-standard', variants: [{ price: 25, stock: 1 }] });
    expect(bar.status).toBe(200);
    const bid = ((await bar.json()) as any).id;
    const [bv] = await db.select().from(s.variants).where(eq(s.variants.familyId, bid));
    expect(bv.vatClassId).toBe('vat-food');
  });

  it('rättar fel moms på befintliga varianter vid start', async () => {
    const [v] = await db.select().from(s.variants).where(eq(s.variants.familyId, 'pf_pwo-plus'));
    await db.update(s.variants).set({ vatClassId: 'vat-standard' }).where(eq(s.variants.id, v.id));
    expect(await syncVatClasses(db)).toBeGreaterThanOrEqual(1);
    const [after] = await db.select().from(s.variants).where(eq(s.variants.id, v.id));
    expect(after.vatClassId).toBe('vat-food');
  });
});

describe('rabatter', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const past = '2026-01-01T00:00:00.000Z';
  const base = { method: 'code', kind: 'order', valueType: 'percent', value: 10, startsAt: past };
  const check = async (code: string, email?: string) => (await (await send('POST', '/discounts/check', { code, email })).json()) as any;

  it('skapar en kod och butiken godkänner den', async () => {
    const res = await send('POST', '/admin/discounts', { ...base, code: 'valkommen10' });
    expect(res.status).toBe(200);
    const d = (await res.json()) as any;
    expect(d.code).toBe('VALKOMMEN10');
    expect(d.label).toBe('10 % på hela ordern');
    expect(d.state).toBe('active');
    const ok = await check('Valkommen10');
    expect(ok.ok).toBe(true);
    expect(ok.discount.value).toBe(10);
    expect((await send('POST', '/admin/discounts', { ...base, code: 'VALKOMMEN10' })).status).toBe(409);
  });

  it('validerar fälten', async () => {
    const bad = async (body: unknown) => ((await (await send('POST', '/admin/discounts', body)).json()) as any).error;
    expect(await bad({ ...base, code: 'X' })).toMatch(/3–32/);
    expect(await bad({ ...base, code: 'PROC', value: 150 })).toMatch(/högst 100/);
    expect(await bad({ ...base, code: 'KAT', kind: 'products', appliesTo: { type: 'categories', categories: [] } })).toMatch(/kategori/);
    expect(await bad({ ...base, code: 'PERS', eligibility: { type: 'specific', customerIds: [] } })).toMatch(/kund/);
    expect(await bad({ ...base, method: 'automatic', title: 'Rea', eligibility: { type: 'new' } })).toMatch(/alla kunder/);
  });

  it('nekar utgångna och schemalagda koder och fast belopp sparas i kronor', async () => {
    await send('POST', '/admin/discounts', { ...base, code: 'GAMMAL', endsAt: '2026-02-01T00:00:00.000Z' });
    expect((await check('GAMMAL')).error).toMatch(/gått ut/);
    await send('POST', '/admin/discounts', { ...base, code: 'SNART', startsAt: '2099-01-01T00:00:00.000Z' });
    expect((await check('SNART')).error).toMatch(/gäller från/);
    expect((await check('FINNSINTE')).error).toMatch(/finns inte/);
    const fixed = (await (await send('POST', '/admin/discounts', { ...base, code: 'MINUS50', valueType: 'fixed', value: 50 })).json()) as any;
    expect(fixed.value).toBe(50);
    expect(fixed.label).toBe('50 kr på hela ordern');
  });

  it('nya kunder, personliga koder och en gång per kund', async () => {
    await db.insert(s.customers).values([
      { id: 'cu_anna', email: 'anna@example.se', name: 'Anna' },
      { id: 'cu_bo', email: 'bo@example.se', name: 'Bo' },
    ]);
    await db.insert(s.orders).values({ id: 'or_1', number: 'T-1', customerId: 'cu_anna', email: 'anna@example.se', subtotalOre: 10000, vatOre: 2000, totalOre: 10000, discountCode: 'ANNA20' });
    await send('POST', '/admin/discounts', { ...base, code: 'FORSTA', eligibility: { type: 'new' } });
    expect((await check('FORSTA')).discount.needsEmail).toBe(true);
    expect((await check('FORSTA', 'anna@example.se')).error).toMatch(/första gången/);
    expect((await check('FORSTA', 'ny@example.se')).ok).toBe(true);

    await send('POST', '/admin/discounts', { ...base, code: 'ANNA20', eligibility: { type: 'specific', customerIds: ['cu_anna'] }, oncePerCustomer: true });
    expect((await check('ANNA20', 'bo@example.se')).error).toMatch(/personlig/);
    expect((await check('ANNA20', 'anna@example.se')).error).toMatch(/redan använt/);

    const list = (await get('/admin/discounts')).body;
    const anna = list.find((d: any) => d.code === 'ANNA20');
    expect(anna.used).toBe(1);
    expect(anna.customers[0].email).toBe('anna@example.se');
    expect((await send('DELETE', `/admin/discounts/${anna.id}`)).status).toBe(409);
    const customers = (await get('/admin/discount-customers?q=ann')).body;
    expect(customers).toEqual([{ id: 'cu_anna', name: 'Anna', email: 'anna@example.se', orders: 1 }]);
  });

  it('automatiska rabatter syns i butiken och max antal användningar räknas', async () => {
    await send('POST', '/admin/discounts', { method: 'automatic', title: 'Fri frakt i november', kind: 'shipping', startsAt: past });
    const auto = (await get('/discounts/automatic')).body;
    expect(auto.map((a: any) => a.title)).toContain('Fri frakt i november');
    await send('POST', '/admin/discounts', { ...base, code: 'ENGANG', usageLimit: 1 });
    await db.insert(s.orders).values({ id: 'or_2', number: 'T-2', email: 'x@example.se', subtotalOre: 100, vatOre: 20, totalOre: 100, discountCode: 'engang' });
    expect((await check('ENGANG')).error).toMatch(/förbrukad/);
  });
});

describe('Admin: pant', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('skapar en pant, väljer den på en produkt och räknar pant per burk i flak', async () => {
    const created = await send('POST', '/admin/deposits', { name: 'Burk 2 kr', amount: 2 });
    expect(created.status).toBe(200);
    const { id: classId } = (await created.json()) as any;
    expect((await send('POST', '/admin/deposits', { name: 'burk 2 kr', amount: 2 })).status).toBe(409);

    const res = await send('POST', '/admin/products', {
      name: 'Testdryck',
      brandId: 'br_selfit',
      productType: 'dryck',
      subcategory: 'sportdryck',
      depositClass: classId,
      variants: [{ pack: 6, price: 120, stock: 10 }],
    });
    expect(res.status).toBe(200);
    const p = (await res.json()) as any;
    expect(p.depositClass).toBe(classId);
    await send('POST', `/admin/products/${p.id}/status`, { status: 'published' });
    const shop = (await get('/storefront/products')).body.find((x: any) => x.slug === 'testdryck');
    expect(shop.variants[0].depositPerUnit).toBe(2);

    const tax = (await get('/admin/tax')).body;
    expect(tax.deposits.find((d: any) => d.id === classId).products).toBe(1);
    expect((await send('DELETE', `/admin/deposits/${classId}`)).status).toBe(409);

    const bad = await send('PUT', `/admin/products/${p.id}`, { ...p, depositClass: 'finns-inte' });
    expect(bad.status).toBe(400);
    const none = await send('PUT', `/admin/products/${p.id}`, { ...p, depositClass: '' });
    expect(((await none.json()) as any).depositClass).toBe('');
    expect((await send('DELETE', `/admin/deposits/${classId}`)).status).toBe(200);
  });
});

describe('Admin: frakt', () => {
  const put = (body: unknown) =>
    app.request('/api/admin/settings/shipping', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('sparar priser och gräns, och kassan på servern räknar med dem', async () => {
    const before = (await get('/settings')).body.shipping;
    expect(before.freeFrom).toBe(499);
    const next = { ...before, freeFrom: 599, methods: { ...before.methods, ombud: { ...before.methods.ombud, price: 59 } } };
    expect((await put(next)).status).toBe(200);
    expect((await get('/settings')).body.shipping.freeFrom).toBe(599);
    const q = await quoteCart(db, { lines: [{ variantId: 'pwo-plus-blueberry-6', quantity: 1 }], shippingMethodId: 'ship_ombud' }, '2026-11-24');
    expect(q.shippingOre).toBe(5900);
    expect(q.remainingForFreeOre).toBe(59900 - 14900);

    // Inget fraktsätt på, eller dyrare frakt över gränsen, sparas inte.
    const off = { ...next, methods: { ombud: { ...next.methods.ombud, active: false }, hem: { ...next.methods.hem, active: false } } };
    expect((await put(off)).status).toBe(400);
    const odd = { ...next, methods: { ...next.methods, hem: { ...next.methods.hem, priceOverFree: 999 } } };
    expect((await put(odd)).status).toBe(400);

    expect((await put(before)).status).toBe(200);
  });
});

describe('kampanjer', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res: Response) => (await res.json()) as any;
  const day = (offset: number) => {
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const pwo20 = { valueType: 'percent', value: 20, appliesTo: { type: 'products', products: ['pwo-plus'] } };
  const base = {
    title: 'Black Week',
    slug: 'black-week',
    intro: 'Veckans bästa priser.',
    lines: [pwo20],
    startsOn: day(0),
    endsOn: day(7),
    banner: { text: 'Black Week – 20 % på PWO+', placement: 'both' },
  };
  const variant = async (id: string) => (await get('/products/pwo-plus')).body.variants.find((v: any) => v.id === id);
  let id = '';

  it('räknar kampanjpris och lägger det i prishistoriken', () => {
    expect(campaignPrice({ valueType: 'percent', value: 20 }, 34900)).toBe(27900); // 279,20 kr avrundas till 279 kr
    expect(campaignPrice({ valueType: 'amount', value: 5000 }, 34900)).toBe(29900);
    expect(campaignPrice({ valueType: 'price', value: 40000 }, 34900)).toBeNull(); // högre än ordinarie: ingen kampanj
    const rule = {
      id: 'x', slug: 'x', title: 'X', startsOn: '2026-11-20', endsOn: '2026-11-26', enabled: true,
      lines: [{ id: 'a', valueType: 'percent' as const, value: 20, appliesTo: { type: 'all' as const, categories: [], brands: [], products: [] } }],
    };
    const t = { slug: 'p', brand: 'b', categories: [] };
    const h = withCampaigns([{ from: '2026-01-01', ore: 34900 }], [rule], t, '2026-11-30');
    expect(h).toEqual([
      { from: '2026-01-01', ore: 34900 },
      { from: '2026-11-20', ore: 27900 },
      { from: '2026-11-27', ore: 34900 },
    ]);
    expect(lowest30(h, '2026-11-22')).toBe(34900); // under kampanjen
    expect(lowest30(h, '2026-11-30')).toBeNull(); // efter kampanjen är det ingen sänkning
  });

  it('den mest specifika raden gäller: produkt före varumärke före kategori, aldrig dubbel rabatt', () => {
    const line = (id: string, value: number, appliesTo: any) => ({ id, valueType: 'percent' as const, value, appliesTo: { categories: [], brands: [], products: [], ...appliesTo } });
    const lines = [line('kat', 30, { type: 'categories', categories: ['drycker'] }), line('mark', 25, { type: 'brands', brands: ['selfit'] }), line('prod', 10, { type: 'products', products: ['pwo-plus'] })];
    const pwo = { slug: 'pwo-plus', brand: 'selfit', categories: ['drycker'] };
    expect(lineFor(lines, pwo, 10000)).toMatchObject({ line: { id: 'prod' }, ore: 9000 }); // 10 %, inte 30 %
    expect(lineFor(lines, { slug: 'annan', brand: 'selfit', categories: ['drycker'] }, 10000)).toMatchObject({ line: { id: 'mark' }, ore: 7500 });
    expect(lineFor(lines, { slug: 'annan', brand: 'annat', categories: ['drycker'] }, 10000)).toMatchObject({ line: { id: 'kat' }, ore: 7000 });
    expect(lineFor(lines, { slug: 'annan', brand: 'annat', categories: ['klader'] }, 10000)).toBeNull();
  });

  it('skapar en kampanj som syns i butik, produkt-API och varukorg', async () => {
    const res = await send('POST', '/admin/campaigns', base);
    expect(res.status).toBe(200);
    const c = await json(res);
    id = c.id;
    expect(c.state).toBe('active');
    expect(c.label).toBe('20 % på utvalda produkter');
    expect(c.lines[0].id).toBeTruthy();

    const six = await variant('pwo-plus-blueberry-6');
    expect(six.ordinaryPriceOre).toBe(14900);
    expect(six.priceOre).toBe(11900); // 149 kr − 20 % = 119,20 → 119 kr
    expect(six.campaign).toBe('black-week');
    expect(six.lowestPrice30DaysOre).not.toBeNull();

    const quote = await quoteCart(db, { lines: [{ variantId: 'pwo-plus-blueberry-6', quantity: 2 }] });
    expect(quote.lines[0]).toMatchObject({ unitPriceOre: 11900, lineTotalOre: 23800, campaign: 'black-week' });

    const list = (await get('/storefront/products')).body;
    const sv = list.find((p: any) => p.slug === 'pwo-plus').variants.find((v: any) => v.id === 'pwo-plus-blueberry-6');
    expect(sv).toMatchObject({ price: 119, campaign: 'black-week' });
    expect(sv.priceHistory.at(-1)).toEqual({ from: today(), price: 119 });

    const pub = (await get('/campaigns')).body;
    expect(pub).toEqual([{ slug: 'black-week', title: 'Black Week', intro: 'Veckans bästa priser.', endsOn: day(7), banner: base.banner }]);
  });

  it('flera rader i samma kampanj: produktraden vinner över kategoriraden', async () => {
    const lines = [pwo20, { valueType: 'percent', value: 30, appliesTo: { type: 'categories', categories: ['drycker'] } }];
    const res = await send('PUT', `/admin/campaigns/${id}`, { ...base, lines });
    expect(res.status).toBe(200);
    expect((await json(res)).label).toBe('2 rader med olika rabatt');
    expect((await variant('pwo-plus-blueberry-6')).priceOre).toBe(11900); // fortfarande 20 %, inte 30 % och inte 20 + 30
    const preview = await json(await send('POST', '/admin/campaigns/preview', { id, lines, startsOn: day(0), endsOn: day(7) }));
    expect(preview.products.find((p: any) => p.slug === 'pwo-plus')).toMatchObject({ line: 1, matchingLines: 2, campaignFrom: 119 });
    expect(preview.overlaps).toEqual([]);
  });

  it('två kampanjer samtidigt: lägsta priset gäller och Admin varnar', async () => {
    const other = await json(await send('POST', '/admin/campaigns', { ...base, slug: 'helg', title: 'Helgrea', lines: [{ valueType: 'percent', value: 40, appliesTo: { type: 'products', products: ['pwo-plus'] } }], banner: { text: '', placement: 'none' } }));
    expect(other.overlaps).toMatchObject([{ id, title: 'Black Week', products: ['PWO+ Pre-workout'] }]);
    const six = await variant('pwo-plus-blueberry-6');
    expect(six).toMatchObject({ priceOre: 8900, campaign: 'helg' }); // 149 − 40 % = 89,40 → 89 kr
    const list = await json(await send('GET', '/admin/campaigns'));
    expect(list.find((c: any) => c.id === id).overlaps[0].title).toBe('Helgrea');
    expect((await send('DELETE', `/admin/campaigns/${other.id}`)).status).toBe(200);
    expect((await variant('pwo-plus-blueberry-6')).priceOre).toBe(11900);
  });

  it('validerar fälten', async () => {
    const bad = async (body: unknown) => (await json(await send('POST', '/admin/campaigns', body))).error;
    expect(await bad({ ...base, slug: 'Black Week' })).toMatch(/a–z/);
    expect(await bad({ ...base, slug: 'ny', lines: [] })).toMatch(/minst en rad/);
    expect(await bad({ ...base, slug: 'ny', lines: [{ ...pwo20, value: 100 }] })).toMatch(/mindre än 100/);
    expect(await bad({ ...base, slug: 'ny', lines: [pwo20, { valueType: 'price', value: 49, appliesTo: { type: 'all' } }] })).toMatch(/Rad 2: Fast kampanjpris/);
    expect(await bad({ ...base, slug: 'ny', endsOn: day(-1) })).toMatch(/före startdatum/);
    expect(await bad({ ...base, slug: 'ny', banner: { text: '', placement: 'home' } })).toMatch(/text till bannern/);
    expect((await send('POST', '/admin/campaigns', base)).status).toBe(409); // adressen finns redan
  });

  it('låser raderna när kampanjen har börjat, och kan avslutas', async () => {
    const host = { ...base, slug: 'host', title: 'Höst', lines: [{ ...pwo20, value: 10 }], startsOn: day(-3), banner: { text: '', placement: 'none' } };
    const started = await json(await send('POST', '/admin/campaigns', host));
    expect(started.locked).toBe(true);
    expect((await send('PUT', `/admin/campaigns/${started.id}`, { ...host, lines: [{ ...pwo20, value: 15 }] })).status).toBe(409);
    expect((await send('PUT', `/admin/campaigns/${started.id}`, { ...host, lines: [...host.lines, pwo20] })).status).toBe(409);
    expect((await send('DELETE', `/admin/campaigns/${started.id}`)).status).toBe(409);
    const renamed = await send('PUT', `/admin/campaigns/${started.id}`, { ...host, title: 'Höstrea', lines: started.lines });
    expect(renamed.status).toBe(200); // namn och text går att ändra
    const ended = await json(await send('POST', `/admin/campaigns/${started.id}/end`));
    expect(ended.endsOn).toBe(day(-1));
    expect(ended.state).toBe('expired');
  });

  it('rabatter får ett val för kampanjvaror', async () => {
    const res = await send('POST', '/admin/discounts', { method: 'code', code: 'KAMPANJOK', kind: 'order', valueType: 'percent', value: 10, startsAt: '2026-01-01T00:00:00.000Z', combineWithCampaigns: true });
    expect((await json(res)).combineWithCampaigns).toBe(true);
    expect((await json(await send('POST', '/discounts/check', { code: 'KAMPANJOK' }))).discount.combineWithCampaigns).toBe(true);
  });

  it('en kampanj som började i dag kan tas bort, och priset blir ordinarie igen', async () => {
    expect((await send('DELETE', `/admin/campaigns/${id}`)).status).toBe(200);
    expect(await variant('pwo-plus-blueberry-6')).toMatchObject({ priceOre: 14900, campaign: null });
    expect((await get('/campaigns')).body).toEqual([]);
  });
});

describe('papperskorg', () => {
  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = async (res: Response) => (await res.json()) as any;
  const entry = async (label: string) => ((await get('/admin/trash')).body as any[]).find((e) => e.label === label);
  const product = { name: 'Papperströja', brandId: 'br_papper', productType: 'klader', subcategory: 't-shirts-och-linnen', vat: 'vat-standard', variants: [{ options: {}, price: 199, stock: 4 }] };
  let pid = '';

  it('en borttagen produkt hamnar i papperskorgen och kan läggas tillbaka med pris och saldo', async () => {
    expect((await send('POST', '/admin/brands', { name: 'Papper' })).status).toBe(200);
    pid = (await json(await send('POST', '/admin/products', product))).id;
    expect((await send('DELETE', `/admin/products/${pid}`)).status).toBe(200);
    expect((await send('GET', `/admin/products/${pid}`)).status).toBe(404);

    const e = await entry('Papperströja');
    expect(e).toMatchObject({ kind: 'product', kindName: 'Produkt', detail: '1 variant' });
    expect(e.payload).toBeUndefined(); // kopian skickas inte till Admin-listan
    expect(new Date(e.expiresAt).getTime() - new Date(e.deletedAt).getTime()).toBe(30 * 864e5);

    const res = await send('POST', `/admin/trash/${e.id}/restore`);
    expect(res.status).toBe(200);
    const back = await json(await send('GET', `/admin/products/${pid}`));
    expect(back.name).toBe('Papperströja');
    expect(back.variants[0]).toMatchObject({ price: 199, stock: 4 });
    expect(await entry('Papperströja')).toBeUndefined();
  });

  it('säger till när varumärket saknas, och när adressen redan används', async () => {
    expect((await send('DELETE', `/admin/products/${pid}`)).status).toBe(200);
    expect((await send('DELETE', '/admin/brands/br_papper')).status).toBe(200);
    const p = await entry('Papperströja');
    const missing = await send('POST', `/admin/trash/${p.id}/restore`);
    expect(missing.status).toBe(409);
    expect((await json(missing)).error).toMatch(/varumärke/);

    expect((await send('POST', `/admin/trash/${(await entry('Papper')).id}/restore`)).status).toBe(200);
    const twin = await json(await send('POST', '/admin/products', product)); // ny produkt med samma namn och adress
    const taken = await send('POST', `/admin/trash/${p.id}/restore`);
    expect(taken.status).toBe(409);
    expect((await json(taken)).error).toMatch(/samma adress/);
    expect((await send('DELETE', `/admin/products/${twin.id}`)).status).toBe(200);
  });

  it('kategorier, rabatter och kampanjer går också att lägga tillbaka', async () => {
    expect((await send('POST', '/admin/categories', { name: 'Papperskategori', productType: 'redskap' })).status).toBe(200);
    expect((await send('DELETE', '/admin/categories/papperskategori')).status).toBe(200);
    expect((await get('/admin/taxonomy')).body.categories.some((c: any) => c.slug === 'papperskategori')).toBe(false);
    expect((await send('POST', `/admin/trash/${(await entry('Papperskategori')).id}/restore`)).status).toBe(200);
    expect((await get('/admin/taxonomy')).body.categories.some((c: any) => c.slug === 'papperskategori')).toBe(true);

    const d = await json(await send('POST', '/admin/discounts', { method: 'code', code: 'PAPPER', kind: 'order', valueType: 'percent', value: 5, startsAt: '2026-01-01T00:00:00.000Z' }));
    expect((await send('DELETE', `/admin/discounts/${d.id}`)).status).toBe(200);
    expect((await send('POST', `/admin/trash/${(await entry('PAPPER')).id}/restore`)).status).toBe(200);
    expect((await json(await send('POST', '/discounts/check', { code: 'PAPPER' }))).ok).toBe(true);
  });

  it('raderar för gott, tömmer och rensar bort det som är äldre än 30 dagar', async () => {
    const twins = ((await get('/admin/trash')).body as any[]).filter((e) => e.label === 'Papperströja');
    expect(twins).toHaveLength(2); // originalet och tvillingen från förra testet
    for (const t of twins) expect((await send('DELETE', `/admin/trash/${t.id}`)).status).toBe(200);
    expect(await entry('Papperströja')).toBeUndefined();

    await db.insert(s.trash).values({ id: 'tr_old', kind: 'brand', objectId: 'br_gammal', label: 'Gammalt', payload: [], deletedAt: new Date(Date.now() - 31 * 864e5).toISOString() });
    expect(await entry('Gammalt')).toBeUndefined(); // listan rensar bort det automatiskt
    expect(await db.select().from(s.trash).where(eq(s.trash.id, 'tr_old'))).toEqual([]);

    const res = await json(await send('DELETE', '/admin/trash'));
    expect(res.deleted).toBeGreaterThan(0);
    expect((await get('/admin/trash')).body).toEqual([]);
  });
});

describe('backup', () => {
  it('laddar ner databas och bilder som en .tar.gz och visar senaste backup', async () => {
    const before = (await get('/admin/backup/info')).body;
    expect(before.lastBackup).toBeNull();
    expect(before.databaseBytes).toBeGreaterThan(0);

    const res = await app.request('/api/admin/backup');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="selfit-backup-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz"/);
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer()));
    // Första filen i arkivet är LASMIG.txt, sedan databasen.
    expect(tar.subarray(0, 10).toString()).toBe('LASMIG.txt');
    expect(tar.includes(Buffer.from('ustar'))).toBe(true);
    const dbStart = tar.indexOf(Buffer.from('selfit.db\0'));
    expect(dbStart).toBeGreaterThan(0);
    expect(tar.subarray(dbStart + 512, dbStart + 512 + 15).toString()).toBe('SQLite format 3');

    const small = await app.request('/api/admin/backup?bilder=0');
    expect(small.headers.get('content-disposition')).toMatch(/-databas\.tar\.gz"/);
    const after = (await get('/admin/backup/info')).body;
    expect(after.lastBackup).not.toBeNull();
  });
});

describe('PWO+ bilder', () => {
  it('en variant som skapas på nytt i Admin får samma burkbild som smaken', async () => {
    const send = (method: string, path: string, body?: unknown) =>
      app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const p = (await (await send('GET', '/admin/products/pf_pwo-plus')).json()) as any;
    const i = p.variants.findIndex((v: any) => v.flavour === 'mango-passion' && v.pack === 12);
    // Som när varianterna genereras om: samma smak, men utan id.
    p.variants[i] = { ...p.variants[i], id: undefined, sku: 'PWO-MANGO-12-NY' };
    const res = await send('PUT', '/admin/products/pf_pwo-plus', p);
    expect(res.status).toBe(200);
    const fresh = await db.select().from(s.variants).where(eq(s.variants.sku, 'PWO-MANGO-12-NY'));
    expect(fresh[0].image).toBe('can:mango-passion');
    const shop = (await get('/storefront/products')).body.find((x: any) => x.slug === 'pwo-plus');
    // Alla smaker har sin burkbild (testvarianten utan smak från ett tidigare test räknas inte).
    expect(shop.variants.filter((v: any) => v.flavour).every((v: any) => v.image === `can:${v.flavour}`)).toBe(true);
  });
});

describe('logga och favicon', () => {
  const put = (body: unknown) => app.request('/api/admin/settings/branding', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  it('har standardloggan och sparar en egen logga och favicon', async () => {
    expect((await get('/settings')).body.branding).toEqual({ logo: '/images/selfit-logo.svg', logoWidth: 136, footerLogo: 'white', favicon: '/favicon.svg' });
    const mine = { logo: '/uploads/abc-123.webp', logoWidth: 160, footerLogo: 'original', favicon: '/uploads/abc-favicon.png' };
    expect((await put(mine)).status).toBe(200);
    expect((await get('/settings')).body.branding).toEqual(mine);
  });
  it('nekar bilder från andra webbplatser och fel storlek', async () => {
    const ok = { logo: '/images/selfit-logo.svg', logoWidth: 136, footerLogo: 'white', favicon: '/favicon.svg' };
    const bad = async (body: unknown) => ((await (await put(body)).json()) as any).fields;
    expect((await bad({ ...ok, logo: 'https://evil.example/logo.png' })).logo).toMatch(/mediebiblioteket/);
    expect((await bad({ ...ok, favicon: '/uploads/x.gif' })).favicon).toMatch(/mediebiblioteket/);
    expect((await bad({ ...ok, logoWidth: 500 })).logoWidth).toMatch(/högst 240/);
    expect((await put(ok)).status).toBe(200);
  });
});

describe('lösenordsskydd', () => {
  const site = new Hono();
  site.use('*', siteLock('selfit', 'hemligt'));
  site.get('*', (c) => c.text('butiken'));
  const form = (body: Record<string, string>) => new URLSearchParams(body).toString();

  it('visar inloggningssidan, loggar in med kaka och går tillbaka till sidan', async () => {
    const first = await site.request('/produkt/pwo-plus', { headers: { accept: 'text/html' } });
    expect(first.status).toBe(401);
    const html = await first.text();
    expect(html).toContain('Logga in');
    expect(html).toContain('value="/produkt/pwo-plus"');

    const wrong = await site.request('/_logga-in', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ user: 'selfit', password: 'fel', next: '/' }) });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('Fel användarnamn eller lösenord');

    const ok = await site.request('/_logga-in', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ user: 'selfit', password: 'hemligt', next: '/produkt/pwo-plus' }) });
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('/produkt/pwo-plus');
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect(await (await site.request('/produkt/pwo-plus', { headers: { cookie } })).text()).toBe('butiken');
    expect((await site.request('/api/settings', { headers: { cookie: 'selfit_access=gissat' } })).status).toBe(401);
  });

  it('Basic Auth fungerar fortfarande, och skickar aldrig vidare till en annan sajt', async () => {
    const basic = `Basic ${Buffer.from('selfit:hemligt').toString('base64')}`;
    expect((await site.request('/api/settings', { headers: { authorization: basic } })).status).toBe(200);
    const evil = await site.request('/_logga-in', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ user: 'selfit', password: 'hemligt', next: '//evil.example' }) });
    expect(evil.headers.get('location')).toBe('/');
  });
});

describe('Admin: kategori på exempelprodukter', () => {
  it('visar samma kategori i Admin som i butiken', async () => {
    const list = (await get('/admin/products')).body as any[];
    const shop = (await get('/storefront/products')).body as any[];
    for (const slug of ['c-vitamin-brus', 'pwo-plus', 'handkram']) {
      const a = list.find((p) => p.slug === slug);
      const b = shop.find((p) => p.slug === slug);
      expect(a.subcategory).toBe(b.subcategory);
      expect(a.subcategory).not.toBe('');
    }
    const one = (await get(`/admin/products/${list.find((p) => p.slug === 'c-vitamin-brus').id}`)).body;
    expect(one.subcategory).toBe(shop.find((p: any) => p.slug === 'c-vitamin-brus').subcategory);
  });
});


describe('kassa och ordrar', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'Anna@Example.se', phone: '070-123 45 67', firstName: 'Anna', lastName: 'Svensson', address: 'Storgatan 1', zip: '123 45', city: 'Örebro' };
  const cart = [{ variantId: 'pwo-plus-strawberry-12', quantity: 2 }];
  const stockOf = async (id: string) => {
    const [l] = await db.select().from(s.stockLevels).where(eq(s.stockLevels.variantId, id));
    return { onHand: l.onHand, reserved: l.reserved };
  };
  let order: any;

  it('räknar ut ordern på servern och nekar felaktiga uppgifter', async () => {
    const q = await send('POST', '/checkout/quote', { lines: cart });
    expect(q.status).toBe(200);
    expect(q.body.goods).toBe(558); // 2 × 279 kr
    expect(q.body.deposit).toBe(24); // 1 kr pant × 12 burkar × 2
    expect(q.body.total).toBe(q.body.goods - q.body.discount + q.body.deposit + q.body.shipping);
    expect((await send('POST', '/checkout', { lines: cart, customer })).body.error).toMatch(/köpvillkoren/);
    expect((await send('POST', '/checkout', { lines: cart, customer: { ...customer, zip: '12' }, acceptTerms: true })).body.error).toMatch(/postnummer/);
    expect((await send('POST', '/checkout', { lines: [{ variantId: 'finns-inte', quantity: 1 }], customer, acceptTerms: true })).status).toBe(409);
  });

  it('skapar ordern, reserverar varorna och visar den bara med rätt länk', async () => {
    const before = await stockOf('pwo-plus-strawberry-12');
    const quote = (await send('POST', '/checkout/quote', { lines: cart })).body;
    const res = await send('POST', '/checkout', { lines: cart, customer, acceptTerms: true, newsletter: true });
    expect(res.status).toBe(200);
    order = res.body;
    expect(order.number).toMatch(/^SF-\d{6}-\d{4}$/);
    expect(order.total).toBe(quote.total);
    expect(order.payment.url).toContain('/kassa/betala?order=');
    expect(await stockOf('pwo-plus-strawberry-12')).toEqual({ onHand: before.onHand, reserved: before.reserved + 2 });

    expect((await send('GET', `/orders/${order.number}?t=fel`)).status).toBe(404);
    const view = await send('GET', `/orders/${order.number}?t=${order.token}`);
    expect(view.body).toMatchObject({ number: order.number, paymentStatus: 'pending', email: 'anna@example.se', shippingAddress: { name: 'Anna Svensson', postalCode: '12345', city: 'Örebro' } });
    expect(view.body.lines[0]).toMatchObject({ quantity: 2, unitPrice: 279 });
    expect(view.body.accessToken).toBeUndefined();
  });

  it('testbetalning markerar ordern som betald och den syns i Admin att skicka', async () => {
    expect((await send('POST', `/orders/${order.number}/pay-test`, { token: 'fel-nyckel-123' })).status).toBe(404);
    const paid = await send('POST', `/orders/${order.number}/pay-test`, { token: order.token });
    expect(paid.body.paymentStatus).toBe('captured');
    const list = (await send('GET', '/admin/orders')).body as any[];
    const row = list.find((o) => o.number === order.number);
    expect(row).toMatchObject({ state: 'to_ship', items: 2, name: 'Anna Svensson' });
    const customers = (await send('GET', '/admin/customers?q=anna')).body as any[];
    expect(customers[0]).toMatchObject({ email: 'anna@example.se', orders: 1, newsletter: true });
  });

  it('skicka drar varorna från saldot och sparar spårningsnumret', async () => {
    const before = await stockOf('pwo-plus-strawberry-12');
    const id = (await send('GET', '/admin/orders')).body.find((o: any) => o.number === order.number).id;
    expect((await send('POST', `/admin/orders/${id}/ship`, { carrier: 'PostNord', trackingNumber: '00370712345' })).status).toBe(200);
    expect(await stockOf('pwo-plus-strawberry-12')).toEqual({ onHand: before.onHand - 2, reserved: before.reserved - 2 });
    const d = (await send('GET', `/admin/orders/${id}`)).body;
    expect(d.order).toMatchObject({ state: 'shipped', trackingNumber: '00370712345' });
    expect(d.events.map((e: any) => e.type).filter((t: string) => t !== 'email')).toEqual(['created', 'paid', 'shipped']);
    expect((await send('POST', `/admin/orders/${id}/cancel`, { reason: 'test' })).status).toBe(409); // redan skickad
    const ledger = await db.select().from(s.stockLedger).where(eq(s.stockLedger.referenceId, id));
    expect(ledger[0]).toMatchObject({ eventType: 'sale', change: -2 });
  });

  it('avbryta en betald order släpper varorna och återbetalar', async () => {
    const before = await stockOf('pwo-plus-strawberry-12');
    const o = (await send('POST', '/checkout', { lines: cart, customer, acceptTerms: true })).body;
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    const id = (await send('GET', `/admin/orders?q=${o.number}`)).body[0].id;
    expect((await send('POST', `/admin/orders/${id}/cancel`, { reason: '' })).status).toBe(400);
    const r = await send('POST', `/admin/orders/${id}/cancel`, { reason: 'Kunden ångrade sig' });
    expect(r.body.refunded).toBe(true);
    expect(await stockOf('pwo-plus-strawberry-12')).toEqual(before);
    expect((await send('GET', `/admin/orders/${id}`)).body.order).toMatchObject({ state: 'cancelled', paymentStatus: 'refunded' });
  });

  it('obetalda ordrar avbryts efter 30 minuter och varorna släpps', async () => {
    const before = await stockOf('pwo-plus-strawberry-12');
    const o = (await send('POST', '/checkout', { lines: cart, customer, acceptTerms: true })).body;
    expect((await stockOf('pwo-plus-strawberry-12')).reserved).toBe(before.reserved + 2);
    await db.update(s.orders).set({ createdAt: new Date(Date.now() - 31 * 60_000).toISOString() }).where(eq(s.orders.number, o.number));
    const pay = await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    expect(pay.status).toBe(409);
    expect(pay.body.error).toMatch(/30 minuter/);
    expect(await stockOf('pwo-plus-strawberry-12')).toEqual(before);
  });

  it('räknar rabattkod och fri frakt på servern', async () => {
    await send('POST', '/admin/discounts', { method: 'code', code: 'KASSA20', kind: 'order', valueType: 'percent', value: 20, startsAt: '2026-01-01T00:00:00Z' });
    const q = (await send('POST', '/checkout/quote', { lines: cart, code: 'kassa20' })).body;
    expect(q.discount).toBeCloseTo(111.6); // 20 % av 558 kr
    expect(q.discountLabel).toContain('KASSA20');
    expect((await send('POST', '/checkout/quote', { lines: cart, code: 'FINNSINTE' })).body.error).toMatch(/finns inte/);
    const o = (await send('POST', '/checkout', { lines: cart, code: 'KASSA20', customer: { ...customer, email: 'bo@example.se' }, acceptTerms: true })).body;
    expect(o.total).toBe(q.total);
    const [row] = await db.select().from(s.orders).where(eq(s.orders.number, o.number));
    expect(row.discountCode).toBe('KASSA20');
  });
});

describe('lager', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const V = 'pwo-plus-mango-passion-6';
  const row = async () => (await send('GET', '/admin/stock')).body.rows.find((r: any) => r.variantId === V);

  it('visar saldo per variant i eget lager', async () => {
    const list = (await send('GET', '/admin/stock')).body;
    expect(list.warehouse).toBe('wh_own');
    expect(list.warehouses.map((w: any) => w.id)).toEqual(expect.arrayContaining(['wh_own', 'wh_dsv']));
    const r = await row();
    expect(r).toMatchObject({ product: 'PWO+ Pre-workout', label: 'Mango & passionsfrukt · 6-pack' });
    expect(r.available).toBe(r.onHand - r.reserved - r.blocked);
  });

  it('justerar saldot med orsak och sparar det i lagerhistoriken', async () => {
    const before = (await row()).onHand;
    expect((await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', change: -2 })).body.error).toMatch(/orsak/);
    const r = await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', change: -2, reason: 'damaged', comment: 'Två bucklade burkar' });
    expect(r.body).toMatchObject({ before, after: before - 2, change: -2 });
    expect((await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', onHand: 40, reason: 'miscount' })).body.after).toBe(40);
    expect((await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', change: -999, reason: 'other' })).status).toBe(400);
    const d = (await send('GET', `/admin/stock/${V}`)).body;
    expect(d.ledger[0]).toMatchObject({ eventType: 'adjustment', reason: 'Felräkning', balanceAfter: 40 });
    expect(d.ledger[1]).toMatchObject({ change: -2, reason: 'Trasig', comment: 'Två bucklade burkar' });
  });

  it('inleverans ökar saldot för flera varianter på en gång', async () => {
    const r = await send('POST', '/admin/stock/receipts', { warehouseId: 'wh_own', supplier: 'Tillverkaren AB', reference: 'PO-1001', lines: [{ variantId: V, quantity: 48 }, { variantId: 'pwo-plus-blueberry-6', quantity: 24 }] });
    expect(r.body.total).toBe(72);
    expect((await row()).onHand).toBe(88);
    const receipts = (await send('GET', '/admin/stock-receipts')).body;
    expect(receipts[0]).toMatchObject({ total: 72, reason: 'Inleverans · Tillverkaren AB · PO-1001' });
    expect(receipts[0].lines).toHaveLength(2);
    expect((await send('POST', '/admin/stock/receipts', { warehouseId: 'wh_own', lines: [] })).status).toBe(400);
  });

  it('beställningspunkt varnar för lågt saldo', async () => {
    await send('PUT', `/admin/stock/${V}/reorder-point`, { warehouseId: 'wh_own', reorderPoint: 100 });
    expect(await row()).toMatchObject({ reorderPoint: 100, low: true });
    await send('PUT', `/admin/stock/${V}/reorder-point`, { warehouseId: 'wh_own', reorderPoint: null });
    expect((await row()).low).toBe(false);
  });

  it('inventering sparar skillnader, och saldot kan inte bli lägre än det som är reserverat', async () => {
    const r = await send('POST', '/admin/stock/counts', { warehouseId: 'wh_own', lines: [{ variantId: V, counted: 85 }, { variantId: 'pwo-plus-blueberry-6', counted: (await send('GET', '/admin/stock')).body.rows.find((x: any) => x.variantId === 'pwo-plus-blueberry-6').onHand }] });
    expect(r.body).toMatchObject({ counted: 2, changed: 1, difference: -3 });
    expect((await row()).onHand).toBe(85);
    // En obetald order reserverar 2 st. Då går det inte att räkna ner till 1.
    const o = (await send('POST', '/checkout', { lines: [{ variantId: V, quantity: 2 }], acceptTerms: true, customer: { email: 'lager@example.se', phone: '070-1234567', firstName: 'L', lastName: 'A', address: 'Gatan 1', zip: '12345', city: 'Ort' } })).body;
    expect(o.number).toBeTruthy();
    expect((await send('POST', '/admin/stock/counts', { warehouseId: 'wh_own', lines: [{ variantId: V, counted: 1 }] })).status).toBe(409);
    expect((await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', onHand: 1, reason: 'other' })).status).toBe(409);
  });
});

describe('rapporter', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'rapport@example.se', phone: '070-000 00 00', firstName: 'Rut', lastName: 'Rapport', address: 'Gatan 2', zip: '702 10', city: 'Örebro' };
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date());

  it('inköpspris sparas på varianten och syns i produkten', async () => {
    const p = (await send('GET', '/admin/products/pf_pwo-plus')).body;
    const i = p.variants.findIndex((v: any) => v.id === 'pwo-plus-mango-passion-6');
    p.variants[i].cost = 75.5;
    expect((await send('PUT', '/admin/products/pf_pwo-plus', p)).status).toBe(200);
    const again = (await send('GET', '/admin/products/pf_pwo-plus')).body;
    expect(again.variants[i].cost).toBe(75.5);
    expect(again.variants.find((v: any) => v.id === 'pwo-plus-green-apple-6')?.cost ?? null).toBeNull();
  });

  it('räknar försäljning, vinst och kunder från betalda ordrar', async () => {
    const before = (await send('GET', `/admin/reports?from=${today}&to=${today}`)).body;
    const res = await send('POST', '/checkout', { lines: [{ variantId: 'pwo-plus-mango-passion-6', quantity: 3 }], customer, acceptTerms: true });
    expect(res.status).toBe(200);
    // Obetald order räknas inte.
    expect((await send('GET', `/admin/reports?from=${today}&to=${today}`)).body.totals.orders).toBe(before.totals.orders);
    await send('POST', `/orders/${res.body.number}/pay-test`, { token: res.body.token });

    const r = (await send('GET', `/admin/reports?from=${today}&to=${today}`)).body;
    expect(r.totals.orders).toBe(before.totals.orders + 1);
    expect(Math.round((r.totals.sales - before.totals.sales) * 100)).toBe(Math.round(res.body.total * 100));
    const row = r.products.find((p: any) => p.variantId === 'pwo-plus-mango-passion-6');
    expect(row.units).toBe(3);
    expect(row.cost).toBe(226.5); // 3 × 75,50 kr
    expect(row.margin).toBeCloseTo(row.revenue - 226.5, 2);
    expect(r.customers.buyers).toBeGreaterThanOrEqual(1);
    expect(r.series).toHaveLength(1);
    expect(r.stock.totalValue).toBeGreaterThan(0);
    // Igår fanns ingen försäljning.
    const y = new Date(Date.now() - 86_400_000);
    const yesterday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(y);
    expect((await send('GET', `/admin/reports?from=${yesterday}&to=${yesterday}`)).body.totals.orders).toBe(0);
  });

  it('översikten visar att skicka, dagens försäljning och mest sålda', async () => {
    const ov = (await send('GET', '/admin/overview')).body;
    expect(ov.orders.toShip).toBeGreaterThanOrEqual(1);
    expect(ov.orders.queue[0]).toHaveProperty('number');
    expect(ov.sales.today.orders).toBeGreaterThanOrEqual(1);
    expect(ov.sales.series).toHaveLength(14);
    expect(ov.sales.top.some((t: any) => t.variantId === 'pwo-plus-mango-passion-6')).toBe(true);
    expect(ov.stock).toHaveProperty('lowCount');
  });

  it('nekar för lång period', async () => {
    expect((await send('GET', '/admin/reports?from=2020-01-01&to=2026-01-01')).status).toBe(400);
  });
});

describe('mejl till kunden', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json', host: 'butik.test' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'mejl@example.se', phone: '070-000 00 01', firstName: 'Maja', lastName: 'Mejl', address: 'Gatan 3', zip: '702 10', city: 'Örebro' };
  // En låtsas-mejlserver som sparar allt den tar emot.
  const inbox: { from: string; to: string; raw: string; auth: string }[] = [];
  let server: net.Server;
  const decodeSubject = (raw: string) => {
    const m = raw.match(/^Subject: (.*)$/m)?.[1] ?? '';
    return m.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  };
  const decodeHtml = (raw: string) => {
    const part = raw.split('Content-Type: text/html; charset=utf-8')[1] ?? '';
    const b64 = part.split('\r\n\r\n')[1]?.split('\r\n--')[0] ?? '';
    return Buffer.from(b64.replace(/\r\n/g, ''), 'base64').toString('utf8');
  };
  const eventsOf = async (number: string) => {
    const id = (await send('GET', '/admin/orders')).body.find((o: any) => o.number === number).id;
    return { id, events: (await send('GET', `/admin/orders/${id}`)).body.events as any[] };
  };
  const buy = async () => {
    const res = await send('POST', '/checkout', { lines: [{ variantId: 'pwo-plus-blueberry-6', quantity: 1 }], customer, acceptTerms: true });
    await send('POST', `/orders/${res.body.number}/pay-test`, { token: res.body.token });
    await flushMail();
    return res.body;
  };

  beforeAll(async () => {
    // Mejlet till butiken om nya ordrar testas för sig (längre ner). Här räknas bara kundens mejl.
    await app.request('/api/admin/order-alerts', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: false, recipients: [] }) });
    server = net.createServer((sock) => {
      let mode: 'cmd' | 'data' = 'cmd';
      let buf = '';
      let cur = { from: '', to: '', raw: '', auth: '' };
      sock.write('220 test ESMTP\r\n');
      sock.on('data', (d) => {
        buf += d.toString('utf8');
        for (;;) {
          if (mode === 'data') {
            const end = buf.indexOf('\r\n.\r\n');
            if (end < 0) return;
            cur.raw = buf.slice(0, end);
            buf = buf.slice(end + 5);
            inbox.push(cur);
            cur = { from: '', to: '', raw: '', auth: '' };
            mode = 'cmd';
            sock.write('250 OK queued\r\n');
            continue;
          }
          const i = buf.indexOf('\r\n');
          if (i < 0) return;
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (/^EHLO/i.test(line)) sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (/^AUTH PLAIN/i.test(line)) {
            cur.auth = Buffer.from(line.slice(11), 'base64').toString('utf8');
            sock.write('235 OK\r\n');
          } else if (/^MAIL FROM/i.test(line)) {
            cur.from = line;
            sock.write('250 OK\r\n');
          } else if (/^RCPT TO/i.test(line)) {
            cur.to = line;
            sock.write('250 OK\r\n');
          } else if (/^DATA/i.test(line)) {
            mode = 'data';
            sock.write('354 Go\r\n');
          } else if (/^QUIT/i.test(line)) {
            sock.write('221 Bye\r\n');
            sock.end();
          } else sock.write('500 ?\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  });
  afterAll(() => {
    server.close();
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']) delete process.env[k];
  });

  it('utan mejlinställningar skickas inget, men det syns i orderns historik', async () => {
    delete process.env.SMTP_HOST;
    const o = await buy();
    const { events } = await eventsOf(o.number);
    expect(events.find((e) => e.type === 'email')).toMatchObject({ data: { kind: 'order_confirmation', status: 'skipped' } });
    expect((await send('GET', '/admin/email')).body.status.configured).toBe(false);
  });

  it('skickar orderbekräftelse, skickad och avbruten med rätt innehåll', async () => {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String((server.address() as net.AddressInfo).port);
    process.env.SMTP_USER = 'order@selfit.se';
    process.env.SMTP_PASS = 'hemligt';
    inbox.length = 0;
    const o = await buy();
    expect(inbox).toHaveLength(1);
    expect(inbox[0].to).toBe('RCPT TO:<mejl@example.se>');
    expect(inbox[0].from).toBe('MAIL FROM:<order@selfit.se>');
    expect(inbox[0].auth).toBe('\0order@selfit.se\0hemligt');
    expect(decodeSubject(inbox[0].raw)).toBe(`Tack för din beställning! Order ${o.number}`);
    const html = decodeHtml(inbox[0].raw);
    expect(html).toContain('Tack för din beställning, Maja!');
    expect(html).toContain(`https://butik.test/orderbekraftelse?order=${o.number}&amp;t=${o.token}`);
    expect(html).toContain('PWO+ Pre-workout · Blåbär · 6-pack');

    const { id, events } = await eventsOf(o.number);
    expect(events.find((e) => e.type === 'email')).toMatchObject({ data: { status: 'sent', to: 'mejl@example.se' } });

    await send('POST', `/admin/orders/${id}/ship`, { carrier: 'PostNord', trackingNumber: '00370799' });
    await flushMail();
    expect(decodeSubject(inbox[1].raw)).toBe(`Din order ${o.number} är på väg`);
    expect(decodeHtml(inbox[1].raw)).toContain('https://tracking.postnord.com/se/?id=00370799');

    // Skicka igen från Admin.
    expect((await send('POST', `/admin/orders/${id}/email`, { kind: 'order_confirmation' })).status).toBe(200);
    expect(inbox).toHaveLength(3);
  });

  it('avbruten betald order får mejl med belopp, avstängd mall skickas inte', async () => {
    inbox.length = 0;
    const o = await buy();
    const { id } = await eventsOf(o.number);
    await send('POST', `/admin/orders/${id}/cancel`, { reason: 'Slut i lager' });
    await flushMail();
    expect(decodeSubject(inbox[1].raw)).toBe(`Din order ${o.number} är avbruten`);
    expect(decodeHtml(inbox[1].raw)).toContain(`${o.total.toLocaleString('sv-SE')}`);

    const t = (await send('GET', '/admin/email')).body.templates;
    t.order_confirmation.enabled = false;
    t.order_confirmation.subject = 'Order {ordernummer} – tack {förnamn}';
    expect((await send('PUT', '/admin/email/templates', t)).status).toBe(200);
    inbox.length = 0;
    await buy();
    expect(inbox).toHaveLength(0);
    const preview = (await send('POST', '/admin/email/preview', { kind: 'order_confirmation', template: t.order_confirmation })).body;
    expect(preview.subject).toBe('Order SF-261129-0042 – tack Anna');
    t.order_confirmation.enabled = true;
    await send('PUT', '/admin/email/templates', t);
  });

  it('testmejl från Admin', async () => {
    inbox.length = 0;
    expect((await send('POST', '/admin/email/test', { to: 'inte-en-adress' })).status).toBe(400);
    expect((await send('POST', '/admin/email/test', { to: 'johan@example.se' })).status).toBe(200);
    expect(decodeSubject(inbox[0].raw)).toMatch(/^\[Test\] /);
  });
});

describe('inloggning och roller', () => {
  let auth: ReturnType<typeof createApp>;
  const jar = new Map<string, string>(); // en kaka per "webbläsare"
  const call = async (who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extra };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (jar.get(who)) headers.cookie = jar.get(who)!;
    const res = await auth.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const cookie = res.headers.get('set-cookie');
    if (cookie) jar.set(who, cookie.split(';')[0]);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  beforeAll(() => {
    auth = createApp(db);
    process.env.SITE_PASSWORD = 'sajtlosen';
  });

  it('stoppar Admin utan inloggning, men butiken fungerar', async () => {
    expect((await call('x', 'GET', '/admin/products')).status).toBe(401);
    expect((await call('x', 'PUT', '/admin/settings/company', {})).status).toBe(401);
    expect((await call('x', 'GET', '/storefront/products')).status).toBe(200);
    expect((await call('x', 'GET', '/admin/setup-status')).body).toMatchObject({ needsSetup: true, needsCode: true });
  });

  it('skapar första superadmin med sajtens lösenord, men bara en gång', async () => {
    const bad = await call('johan', 'POST', '/admin/setup', { name: 'Johan', email: 'johan@selfit.se', password: 'ett-langt-losenord', code: 'fel' });
    expect(bad.status).toBe(403);
    const weak = await call('johan', 'POST', '/admin/setup', { name: 'Johan', email: 'johan@selfit.se', password: 'kort', code: 'sajtlosen' });
    expect(weak.body.error).toMatch(/minst 10/);
    const ok = await call('johan', 'POST', '/admin/setup', { name: 'Johan', email: 'Johan@Selfit.se', password: 'ett-langt-losenord', code: 'sajtlosen' });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email: 'johan@selfit.se', role: 'superadmin' });
    expect((await call('johan', 'GET', '/admin/me')).body.user.name).toBe('Johan');
    expect((await call('x', 'POST', '/admin/setup', { name: 'Fuffens', email: 'f@x.se', password: 'ett-langt-losenord', code: 'sajtlosen' })).status).toBe(409);
  });

  it('superadmin skapar en Katalog-användare som måste byta sitt tillfälliga lösenord', async () => {
    const created = await call('johan', 'POST', '/admin/users', { name: 'Kim', email: 'kim@selfit.se', role: 'katalog' });
    expect(created.status).toBe(200);
    const temp = created.body.temporaryPassword as string;
    expect(temp).toMatch(/^\w{4}-\w{4}-\w{4}$/);
    expect((await call('johan', 'POST', '/admin/users', { name: 'Kim 2', email: 'kim@selfit.se', role: 'admin' })).status).toBe(409);
    expect((await call('johan', 'POST', '/admin/users', { name: 'Hacker', email: 'h@selfit.se', role: 'superadmin' })).status).toBe(400); // bara en superadmin

    expect((await call('kim', 'POST', '/admin/login', { email: 'kim@selfit.se', password: 'fel' })).status).toBe(401);
    expect((await call('kim', 'POST', '/admin/login', { email: 'KIM@selfit.se', password: temp })).status).toBe(200);
    expect((await call('kim', 'GET', '/admin/products')).body.mustChangePassword).toBe(true);
    expect((await call('kim', 'PUT', '/admin/account', { currentPassword: temp, newPassword: 'kims-nya-losenord' })).status).toBe(200);
    expect((await call('kim', 'GET', '/admin/products')).status).toBe(200);
    // Katalog ser översikten men inte ordrar, försäljning eller inköpspris.
    const ov = (await call('kim', 'GET', '/admin/overview')).body;
    expect(ov.today).toBeTruthy();
    expect(ov.orders).toBeUndefined();
    expect(ov.sales).toBeUndefined();
    expect((await call('kim', 'GET', '/admin/reports')).status).toBe(403);
  });

  it('Katalog får ändra produkter och priser, men inte rabatter, inställningar, backup eller användare', async () => {
    const list = (await call('kim', 'GET', '/admin/products')).body as any[];
    const p = (await call('kim', 'GET', `/admin/products/${list.find((x) => x.slug === 'shaker-600').id}`)).body;
    p.variants[0].price = 119;
    expect((await call('kim', 'PUT', `/admin/products/${p.id}`, p)).status).toBe(200);
    expect((await call('kim', 'PUT', '/admin/settings/navigation', (await call('kim', 'GET', '/settings')).body.navigation)).status).toBe(200); // innehåll
    expect((await call('kim', 'POST', '/admin/discounts', { method: 'code', code: 'KIM10', kind: 'order', value: 10, startsAt: '2026-01-01T00:00:00Z' })).status).toBe(403);
    expect((await call('kim', 'PUT', '/admin/settings/company', {})).status).toBe(403);
    expect((await call('kim', 'GET', '/admin/backup/info')).status).toBe(403);
    expect((await call('kim', 'GET', '/admin/users')).status).toBe(403);
    expect((await call('kim', 'DELETE', '/admin/trash')).status).toBe(403);
    // Ändringsloggen visar vem som ändrade priset.
    const log = (await call('johan', 'GET', '/admin/audit')).body as any[];
    expect(log.find((r) => r.object.includes('Shaker')).actor).toBe('Kim');
  });

  it('superadmin kan inte tas bort eller ändras av någon, och en avstängd användare loggas ut direkt', async () => {
    const users = (await call('johan', 'GET', '/admin/users')).body.users as any[];
    const johan = users.find((u) => u.role === 'superadmin');
    const kim = users.find((u) => u.email === 'kim@selfit.se');
    expect((await call('johan', 'DELETE', `/admin/users/${johan.id}`)).status).toBe(403);
    expect((await call('johan', 'PUT', `/admin/users/${johan.id}`, { role: 'admin' })).status).toBe(403);
    expect((await call('johan', 'PUT', `/admin/users/${kim.id}`, { active: false })).status).toBe(200);
    expect((await call('kim', 'GET', '/admin/products')).status).toBe(401);
    expect((await call('kim', 'POST', '/admin/login', { email: 'kim@selfit.se', password: 'kims-nya-losenord' })).status).toBe(403);
  });

  it('stoppar ändringar från andra webbplatser och för många felaktiga försök', async () => {
    expect((await call('johan', 'PUT', '/admin/settings/navigation', {}, { origin: 'https://evil.example', host: 'localhost' })).status).toBe(403);
    for (let i = 0; i < 5; i++) await call('y', 'POST', '/admin/login', { email: 'johan@selfit.se', password: 'gissning' });
    const blocked = await call('y', 'POST', '/admin/login', { email: 'johan@selfit.se', password: 'ett-langt-losenord' });
    expect(blocked.status).toBe(429);
  });

  it('loggar ut', async () => {
    expect((await call('johan', 'POST', '/admin/logout')).status).toBe(200);
    expect((await call('johan', 'GET', '/admin/products')).status).toBe(401);
    delete process.env.SITE_PASSWORD;
  });
});

describe('partier och bäst före', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const V = 'pwo-plus-blueberry-12';
  const day = (offset: number) => {
    const d = new Date(`${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date())}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const batches = async (all = false) => ((await send('GET', `/admin/stock-batches${all ? '?alla=1' : ''}`)).body.batches as any[]).filter((b) => b.variantId === V);
  const byCode = async (code: string) => (await batches(true)).find((b) => b.code === code);
  const row = async () => (await send('GET', '/admin/stock')).body.rows.find((r: any) => r.variantId === V);
  const customer = { email: 'parti@example.se', phone: '070-1234567', firstName: 'P', lastName: 'Arti', address: 'Gatan 1', zip: '12345', city: 'Ort' };

  it('inleverans med partinummer och bäst före skapar partier', async () => {
    await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', onHand: 10, reason: 'miscount' });
    expect((await send('GET', '/admin/stock-batches')).body.untracked.find((u: any) => u.variantId === V).quantity).toBe(10);
    const r = await send('POST', '/admin/stock/receipts', {
      warehouseId: 'wh_own',
      lines: [
        { variantId: V, quantity: 6, batch: 'L-SENT', bestBefore: day(200) },
        { variantId: V, quantity: 4, batch: 'L-TIDIG', bestBefore: day(30) },
      ],
    });
    expect(r.body.total).toBe(10);
    expect((await row()).onHand).toBe(20);
    const list = await batches();
    expect(list.map((b) => b.code)).toEqual(['L-TIDIG', 'L-SENT']); // det som går ut först står först
    expect(list[0]).toMatchObject({ quantity: 4, state: 'short', daysLeft: 30 });
    expect(list[1]).toMatchObject({ quantity: 6, state: 'ok' });
    expect((await send('GET', '/admin/stock-receipts')).body[0].lines.map((l: any) => l.batch)).toContain(`Parti L-SENT · bäst före ${day(200)}`);
    expect((await send('GET', '/admin/overview')).body.stock.shortDated).toBeGreaterThanOrEqual(1);
  });

  it('nekar fel datum och samma parti med annat bäst före', async () => {
    expect((await send('POST', '/admin/stock/receipts', { warehouseId: 'wh_own', lines: [{ variantId: V, quantity: 1, batch: 'X', bestBefore: '2027-02-30' }] })).status).toBe(400);
    expect((await send('POST', '/admin/stock/receipts', { warehouseId: 'wh_own', lines: [{ variantId: V, quantity: 1, batch: 'L-SENT', bestBefore: day(100) }] })).status).toBe(409);
    expect((await row()).onHand).toBe(20); // inget sparades
  });

  it('parti på burkar som redan står i lager, och utgångna burkar säljs inte', async () => {
    expect((await send('POST', '/admin/stock-batches', { variantId: V, warehouseId: 'wh_own', code: 'L-GAMMAL', bestBefore: day(-1), quantity: 100 })).status).toBe(409);
    expect((await send('POST', '/admin/stock-batches', { variantId: V, warehouseId: 'wh_own', code: 'L-GAMMAL', bestBefore: day(-1), quantity: 3 })).status).toBe(200);
    expect(await byCode('L-GAMMAL')).toMatchObject({ state: 'expired', quantity: 3 });
    const r = await row();
    expect(r.expired).toBe(3);
    expect(r.available).toBe(r.onHand - r.reserved - r.blocked - 3);
  });

  it('skickad order tar det som går ut först, men aldrig utgånget', async () => {
    const o = (await send('POST', '/checkout', { lines: [{ variantId: V, quantity: 5 }], customer, acceptTerms: true })).body;
    expect(o.number).toBeTruthy();
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    const id = (await send('GET', '/admin/orders')).body.find((x: any) => x.number === o.number).id;
    expect((await send('POST', `/admin/orders/${id}/ship`, { carrier: 'PostNord', trackingNumber: '1' })).status).toBe(200);
    expect((await byCode('L-TIDIG')).quantity).toBe(0);
    expect((await byCode('L-SENT')).quantity).toBe(5);
    expect((await byCode('L-GAMMAL')).quantity).toBe(3);
    const ledger = (await send('GET', `/admin/stock/${V}`)).body.ledger;
    expect(ledger[0]).toMatchObject({ eventType: 'sale', change: -5, comment: 'Parti L-TIDIG (4), Parti L-SENT (1)' });
    const shipped = (await send('GET', `/admin/orders/${id}`)).body.events.find((e: any) => e.type === 'shipped');
    expect(shipped.data.batches.map((b: any) => [b.code, b.quantity])).toEqual([['L-TIDIG', 4], ['L-SENT', 1]]);
    // 15 i lager, 3 utgångna: det går inte att köpa 13.
    expect((await row()).available).toBe(12);
    expect((await send('POST', '/checkout', { lines: [{ variantId: V, quantity: 13 }], customer, acceptTerms: true })).status).toBe(409);
  });

  it('kassera ett utgånget parti drar det från saldot', async () => {
    const b = await byCode('L-GAMMAL');
    expect((await send('POST', `/admin/stock-batches/${b.id}/discard`, {})).status).toBe(200);
    expect((await row())).toMatchObject({ onHand: 12, expired: 0 });
    expect((await byCode('L-GAMMAL')).state).toBe('discarded');
    expect((await batches()).map((x) => x.code)).toEqual(['L-SENT']);
    expect((await send('GET', `/admin/stock/${V}`)).body.ledger[0]).toMatchObject({ change: -3, reason: 'Utgånget datum', comment: 'Parti L-GAMMAL' });
    expect((await send('POST', `/admin/stock-batches/${b.id}/discard`, {})).status).toBe(409);
  });

  it('lägre saldo tar bort burkar från partierna, och partiet kan rättas', async () => {
    await send('POST', '/admin/stock/adjust', { variantId: V, warehouseId: 'wh_own', onHand: 3, reason: 'miscount' });
    expect((await byCode('L-SENT')).quantity).toBe(3);
    const b = await byCode('L-SENT');
    expect((await send('PUT', `/admin/stock-batches/${b.id}`, { code: 'L-SENT2', bestBefore: '2027-13-01' })).status).toBe(400);
    expect((await send('PUT', `/admin/stock-batches/${b.id}`, { code: 'L-SENT2', bestBefore: day(210) })).status).toBe(200);
    expect(await byCode('L-SENT2')).toMatchObject({ quantity: 3, daysLeft: 210 });
  });
});

describe('returer', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'retur@example.se', phone: '070-1234567', firstName: 'Rut', lastName: 'Retur', address: 'Gatan 1', zip: '12345', city: 'Ort' };
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date());
  let A: string, B: string, id: string, d: any;
  const onHand = async (v: string) => (await send('GET', '/admin/stock')).body.rows.find((r: any) => r.variantId === v).onHand;
  const order = async () => (await send('GET', `/admin/orders/${id}`)).body;
  const line = (v: string) => d.lines.find((l: any) => l.variantId === v);
  const paid = (l: any) => l.lineTotalOre - l.discountOre + l.depositOre;

  it('bara skickade och betalda ordrar kan returneras', async () => {
    const rows = (await send('GET', '/admin/stock')).body.rows.filter((r: any) => r.available >= 5 && !['pwo-plus-mango-passion-6', 'pwo-plus-blueberry-12', 'pwo-plus-strawberry-12', 'pwo-plus-blueberry-6'].includes(r.variantId));
    [A, B] = [rows[0].variantId, rows[1].variantId];
    const o = (await send('POST', '/checkout', { lines: [{ variantId: A, quantity: 3 }, { variantId: B, quantity: 1 }], customer, acceptTerms: true })).body;
    id = (await send('GET', '/admin/orders')).body.find((x: any) => x.number === o.number).id;
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: 100, reason: 'Annat' })).status).toBe(409); // inte betald
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: 100, reason: 'Annat' })).status).toBe(409); // inte skickad
    await send('POST', `/admin/orders/${id}/ship`, { carrier: 'PostNord', trackingNumber: '9' });
    d = await order();
    expect(d.returns).toMatchObject({ canReturn: true, remainingOre: d.order.totalOre });
    expect(d.returnReasons).toContain('Ångrat köp');
  });

  it('retur av en vara: rätt belopp, tillbaka i lager och delvis återbetald', async () => {
    const before = await onHand(A);
    const rBefore = (await send('GET', `/admin/reports?from=${today}&to=${today}`)).body.totals;
    const q = (await send('POST', `/admin/orders/${id}/returns/quote`, { lines: [{ orderLineId: line(A).id, quantity: 1 }] })).body;
    expect(q.goodsOre).toBe(Math.round(paid(line(A)) / 3));
    const r = await send('POST', `/admin/orders/${id}/returns`, { lines: [{ orderLineId: line(A).id, quantity: 1, restock: true }], reason: 'Ångrat köp', comment: 'Oöppnad' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ number: `${d.order.number}-R1`, refundOre: q.goodsOre, paymentStatus: 'partially_refunded' });
    expect(await onHand(A)).toBe(before + 1);
    expect((await send('GET', `/admin/stock/${A}`)).body.ledger[0]).toMatchObject({ eventType: 'return', change: 1, reason: `Retur ${d.order.number}-R1`, orderNumber: d.order.number });
    await flushMail();
    const o = await order();
    expect(o.order).toMatchObject({ paymentStatus: 'partially_refunded', refundedOre: q.goodsOre });
    expect(o.events.find((e: any) => e.type === 'returned').data).toMatchObject({ amountOre: q.goodsOre, items: 1, restocked: 1 });
    expect(o.events.find((e: any) => e.type === 'email' && e.data.kind === 'order_returned')).toBeTruthy();
    expect(o.returns.lines.find((l: any) => l.orderLineId === line(A).id)).toMatchObject({ returned: 1, returnable: 2 });
    const rAfter = (await send('GET', `/admin/reports?from=${today}&to=${today}`)).body.totals;
    expect(rAfter.refundCount).toBe(rBefore.refundCount + 1);
    expect(rAfter.orders).toBe(rBefore.orders); // ordern räknas fortfarande som såld
  });

  it('nekar för många varor och för stort belopp', async () => {
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [{ orderLineId: line(A).id, quantity: 3 }], reason: 'Annat' })).status).toBe(409);
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: d.order.totalOre, reason: 'Annat' })).status).toBe(400);
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [], reason: 'Annat' })).status).toBe(400);
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [{ orderLineId: line(A).id, quantity: 1 }] })).status).toBe(400); // orsak saknas
  });

  it('del av beloppet utan att lägga tillbaka i lager, sedan resten med frakt', async () => {
    const stockB = await onHand(B);
    const r2 = await send('POST', `/admin/orders/${id}/returns`, { lines: [{ orderLineId: line(B).id, quantity: 1, restock: false }], amountOre: 1000, reason: 'Skadad eller trasig' });
    expect(r2.body.refundOre).toBe(1000);
    expect(await onHand(B)).toBe(stockB);
    const r3 = await send('POST', `/admin/orders/${id}/returns`, { lines: [{ orderLineId: line(A).id, quantity: 2, restock: true }], refundShipping: true, reason: 'Ångrat köp' });
    const firstA = Math.round(paid(line(A)) / 3);
    expect(r3.body.refundOre).toBe(paid(line(A)) - firstA + d.order.shippingOre); // öresavrundningen går jämnt ut
    const o = await order();
    const left = o.order.totalOre - o.order.refundedOre;
    expect(left).toBe(paid(line(B)) - 1000);
    const r4 = await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: left, reason: 'Annat', notify: false });
    expect(r4.body.paymentStatus).toBe('refunded');
    expect((await order()).order).toMatchObject({ paymentStatus: 'refunded', refundedOre: o.order.totalOre, state: 'shipped' });
    expect((await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: 1, reason: 'Annat' })).status).toBe(409);
    const list = (await send('GET', '/admin/returns')).body.filter((r: any) => r.orderId === id);
    expect(list.map((r: any) => r.number)).toEqual([4, 3, 2, 1].map((n) => `${d.order.number}-R${n}`));
    expect(list[2]).toMatchObject({ items: 1, restocked: 0, refund: 10, reason: 'Skadad eller trasig' });
  });

  it('returmejlet visar varorna och beloppet', async () => {
    const t = (await send('GET', '/admin/email')).body.templates;
    const p = (await send('POST', '/admin/email/preview', { kind: 'order_returned', template: t.order_returned })).body;
    expect(p.subject).toContain('retur');
    expect(p.html).toContain('Betalas tillbaka');
    expect(p.html).toContain('Varor som kom tillbaka');
  });
});

describe('omdirigeringar', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  let site: Hono;
  const visit = async (path: string) => {
    const res = await site.request(path);
    return { status: res.status, location: res.headers.get('location') };
  };
  beforeAll(async () => {
    const { redirectMiddleware } = await import('../src/lib/redirects.ts');
    site = new Hono();
    site.use('*', redirectMiddleware(db));
    site.get('*', (c) => c.text('sidan'));
  });

  it('sparar gamla adressen förenklad och nekar fel', async () => {
    const r = await send('POST', '/admin/redirects', { from: 'https://gammal-butik.se/Products/Gammal-PWO/?x=1', to: '/produkt/pwo-plus' });
    expect(r.body).toMatchObject({ from: '/products/gammal-pwo', to: '/produkt/pwo-plus', created: true });
    expect((await send('POST', '/admin/redirects', { from: '/products/gammal-pwo', to: '/produkt/annan' })).status).toBe(409);
    expect((await send('POST', '/admin/redirects', { from: '/admin/x', to: '/' })).status).toBe(400);
    expect((await send('POST', '/admin/redirects', { from: '/samma', to: '/Samma/' })).status).toBe(400);
    expect((await send('POST', '/admin/redirects', { from: '', to: '/x' })).status).toBe(400);
  });

  it('skickar besökaren vidare med 301, behåller ?frågor och räknar besöken', async () => {
    expect(await visit('/Products/Gammal-PWO/?utm_source=nyhetsbrev')).toEqual({ status: 301, location: '/produkt/pwo-plus?utm_source=nyhetsbrev' });
    await new Promise((r) => setTimeout(r, 50));
    const row = (await send('GET', '/admin/redirects')).body.find((x: any) => x.fromPath === '/products/gammal-pwo');
    expect(row).toMatchObject({ hits: 1, source: 'manual' });
    expect(row.lastHitAt).toBeTruthy();
    expect(await visit('/api/health')).toEqual({ status: 200, location: null });
    expect(await visit('/finns-inte-alls')).toEqual({ status: 200, location: null });
  });

  it('Shopify-adresser översätts själv om sidan finns', async () => {
    const [p] = await db.select().from(s.productFamilies).limit(1);
    const [cat] = await db.select().from(s.categories).limit(1);
    expect((await visit(`/products/${p.slug}`)).location).toBe(`/produkt/${p.slug}`);
    expect((await visit(`/collections/allt/products/${p.slug}`)).location).toBe(`/produkt/${p.slug}`);
    expect((await visit(`/collections/${cat.slug}`)).location).toBe(`/kategori/${cat.slug}`);
    expect((await visit('/search?q=pwo')).location).toBe('/sok?q=pwo');
    expect((await visit('/cart')).location).toBe('/varukorg');
    expect((await visit('/products/finns-inte-xyz')).status).toBe(200);
  });

  it('följer kedjor, kan ändras, testas och tas bort', async () => {
    const a = (await send('POST', '/admin/redirects', { from: '/gammal', to: '/products/gammal-pwo' })).body;
    expect((await visit('/gammal')).location).toBe('/produkt/pwo-plus'); // a → b → c blir a → c
    expect((await send('GET', '/admin/redirects/test?path=/GAMMAL/')).body).toEqual({ path: '/gammal', to: '/produkt/pwo-plus', rule: 'own' });
    expect((await send('PUT', `/admin/redirects/${a.id}`, { from: '/gammal', to: 'https://example.se/ny' })).status).toBe(200);
    expect((await visit('/gammal')).location).toBe('https://example.se/ny');
    expect((await send('DELETE', `/admin/redirects/${a.id}`)).status).toBe(200);
    expect((await visit('/gammal')).status).toBe(200);
  });

  it('importerar Shopifys CSV och uppdaterar samma gamla adress', async () => {
    const csv = 'Redirect from,Redirect to\n/pages/om-oss,/support/om-oss\n"/blogs/news/nyhet",/\n,/tom\n/pages/om-oss,/support/om-selfit\n';
    const r = (await send('POST', '/admin/redirects/import', { csv })).body;
    expect(r).toMatchObject({ rows: 4, created: 2, updated: 1, errorCount: 1 });
    expect(r.errors[0]).toMatchObject({ row: 3 });
    expect((await visit('/pages/om-oss')).location).toBe('/support/om-selfit');
  });

  it('ny produktadress skapar omdirigering och pekar om gamla', async () => {
    const { productSlugChanged } = await import('../src/lib/redirects.ts');
    await send('POST', '/admin/redirects', { from: '/products/x-gammal', to: '/produkt/x-ett' });
    await productSlugChanged(db, 'x-ett', 'x-tva');
    expect((await visit('/produkt/x-ett')).location).toBe('/produkt/x-tva');
    const list = (await send('GET', '/admin/redirects')).body;
    expect(list.find((x: any) => x.fromPath === '/produkt/x-ett')).toMatchObject({ source: 'auto', toPath: '/produkt/x-tva' });
    expect(list.find((x: any) => x.fromPath === '/products/x-gammal').toPath).toBe('/produkt/x-tva');
    // Tillbaka till det gamla namnet: ingen loop.
    await productSlugChanged(db, 'x-tva', 'x-ett');
    expect((await visit('/produkt/x-ett')).status).toBe(200);
    expect((await visit('/produkt/x-tva')).location).toBe('/produkt/x-ett');
  });
});

describe('manuella ordrar', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'Telefon@Example.se', phone: '070-7654321', firstName: 'Tor', lastName: 'Telefon', address: 'Vägen 2', zip: '702 10', city: 'Örebro' };
  let V: any, W: any;
  const stock = async (id: string) => (await db.select().from(s.stockLevels).where(eq(s.stockLevels.variantId, id)))[0];

  it('listar varor med pris och saldo', async () => {
    const list = (await send('GET', '/admin/orders/manual/variants')).body as any[];
    const ok = list.filter((v) => v.priceOre > 0 && v.available >= 5);
    [V, W] = [ok[ok.length - 1], ok[ok.length - 2]];
    expect(V).toMatchObject({ product: expect.any(String), sku: expect.any(String) });
  });

  it('räknar ut eget pris, rabatt och eget fraktpris', async () => {
    const q = (await send('POST', '/admin/orders/manual/quote', { lines: [{ variantId: V.variantId, quantity: 2, unitPriceOre: 10000 }, { variantId: W.variantId, quantity: 1 }], discount: { type: 'percent', value: 10 }, shippingOre: 4900, payment: 'paid' })).body;
    const goods = 2 * 10000 + W.priceOre;
    expect(q.goodsOre).toBe(goods);
    expect(q.discountOre).toBe(Math.round(goods * 0.1));
    expect(q.shippingOre).toBe(4900);
    expect(q.totalOre).toBe(goods - q.discountOre + q.depositOre + 4900);
    expect(q.lines.find((l: any) => l.variantId === V.variantId)).toMatchObject({ unitPriceOre: 10000, catalogPriceOre: V.priceOre });
    const free = (await send('POST', '/admin/orders/manual/quote', { lines: [{ variantId: V.variantId, quantity: 1 }], payment: 'free' })).body;
    expect(free).toMatchObject({ goodsOre: 0, depositOre: 0, shippingOre: 0, totalOre: 0, vatOre: 0 });
    expect((await send('POST', '/admin/orders/manual/quote', { lines: [], payment: 'paid' })).status).toBe(400);
  });

  it('redan betald: sparas som manuell, reserverar varor och kan skickas', async () => {
    const before = await stock(V.variantId);
    expect((await send('POST', '/admin/orders/manual', { lines: [{ variantId: V.variantId, quantity: 1 }], customer, payment: 'paid' })).body.error).toMatch(/varför/);
    const r = await send('POST', '/admin/orders/manual', { lines: [{ variantId: V.variantId, quantity: 2 }], customer, payment: 'paid', paymentNote: 'Swish', reason: 'Beställning på telefon' });
    expect(r.status).toBe(200);
    expect(r.body.paymentUrl).toBeNull();
    expect((await stock(V.variantId)).reserved).toBe(before.reserved + 2);
    const d = (await send('GET', `/admin/orders/${r.body.id}`)).body;
    expect(d.order).toMatchObject({ source: 'manual', manualReason: 'Beställning på telefon', paymentStatus: 'captured', paymentProvider: 'manual', paymentProviderRef: 'Swish', email: 'telefon@example.se', state: 'to_ship' });
    expect(d.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(['created', 'paid']));
    expect((await send('GET', '/admin/orders')).body.find((o: any) => o.id === r.body.id).source).toBe('manual');
    expect((await send('POST', `/admin/orders/${r.body.id}/ship`, { carrier: 'PostNord', trackingNumber: '1' })).status).toBe(200);
    // Retur på en order betald med Swish: registreras, pengarna betalas tillbaka för hand.
    expect((await send('POST', `/admin/orders/${r.body.id}/returns`, { lines: [], amountOre: 100, reason: 'Annat', notify: false })).status).toBe(200);
  });

  it('betallänk: väntar på betalning och kunden kan betala med länken', async () => {
    const r = (await send('POST', '/admin/orders/manual', { lines: [{ variantId: W.variantId, quantity: 1 }], customer, payment: 'link', reason: 'Företagskund' })).body;
    expect(r.paymentUrl).toContain(`/kassa/betala?order=${r.number}&t=`);
    const d = (await send('GET', `/admin/orders/${r.id}`)).body;
    expect(d.order.state).toBe('unpaid');
    expect(d.paymentUrl).toBe(r.paymentUrl);
    const token = new URL(r.paymentUrl).searchParams.get('t');
    expect((await send('POST', `/orders/${r.number}/pay-test`, { token })).body.paymentStatus).toBe('captured');
    expect((await send('GET', `/admin/orders/${r.id}`)).body.paymentUrl).toBeNull();
  });

  it('obetald manuell order avbryts inte efter 30 minuter, men efter 7 dagar', async () => {
    const r = (await send('POST', '/admin/orders/manual', { lines: [{ variantId: W.variantId, quantity: 1 }], customer, payment: 'link', reason: 'Väntar' })).body;
    const old = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await db.update(s.orders).set({ createdAt: old(1) }).where(eq(s.orders.id, r.id));
    await send('GET', '/admin/orders');
    expect((await send('GET', `/admin/orders/${r.id}`)).body.order.state).toBe('unpaid');
    await db.update(s.orders).set({ createdAt: old(8) }).where(eq(s.orders.id, r.id));
    await send('GET', '/admin/orders');
    expect((await send('GET', `/admin/orders/${r.id}`)).body.order.state).toBe('cancelled');
  });

  it('kostnadsfri ersättning kopplas till ursprungsordern', async () => {
    const orig = (await send('GET', '/admin/orders')).body.find((o: any) => o.source === 'manual');
    expect((await send('POST', '/admin/orders/manual', { lines: [{ variantId: V.variantId, quantity: 1 }], customer, payment: 'free', reason: 'Ersättning', originalOrderNumber: 'SF-000000-9999' })).status).toBe(400);
    const r = (await send('POST', '/admin/orders/manual', { lines: [{ variantId: V.variantId, quantity: 1 }], customer, payment: 'free', reason: 'Ersättning för trasig burk', originalOrderNumber: orig.number })).body;
    expect(r.totalOre).toBe(0);
    const d = (await send('GET', `/admin/orders/${r.id}`)).body;
    expect(d.order).toMatchObject({ paymentStatus: 'not_required', totalOre: 0, state: 'to_ship' });
    expect(d.original).toEqual({ id: orig.id, number: orig.number });
    expect((await send('POST', `/admin/orders/${r.id}/ship`, { carrier: 'PostNord', trackingNumber: '2' })).status).toBe(200);
  });

  it('fyller i kundens senaste adress', async () => {
    expect((await send('GET', '/admin/orders/manual/customer?email=TELEFON@example.se')).body).toMatchObject({ firstName: 'Tor', lastName: 'Telefon', address: 'Vägen 2', zip: '70210', city: 'Örebro' });
    expect((await send('GET', '/admin/orders/manual/customer?email=ingen@example.se')).body).toBeNull();
  });
});

describe('notis om nya ordrar', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'notis@example.se', phone: '070-1112233', firstName: 'Nora', lastName: 'Notis', address: 'Gatan 3', zip: '12345', city: 'Ort' };

  it('inställningar: mejl till butiken och adresser', async () => {
    expect((await send('GET', '/admin/order-alerts')).body).toEqual({ email: false, recipients: [] }); // avstängt i mejltesterna ovan
    expect((await send('PUT', '/admin/order-alerts', { email: true, recipients: ['inte-en-adress'] })).status).toBe(400);
    expect((await send('PUT', '/admin/order-alerts', { email: true, recipients: ['Butik@Example.se', 'butik@example.se', 'lager@example.se'] })).body).toEqual({ email: true, recipients: ['butik@example.se', 'lager@example.se'] });
  });

  it('en betald order syns i pulsen och butiken får ett mejl', async () => {
    const before = (await send('GET', '/admin/orders/pulse')).body;
    const since = new Date(Date.now() - 1000).toISOString();
    const [v] = (await send('GET', '/admin/orders/manual/variants')).body.filter((x: any) => x.priceOre > 0 && x.available > 2);
    const o = (await send('POST', '/checkout', { lines: [{ variantId: v.variantId, quantity: 1 }], customer, acceptTerms: true })).body;
    expect((await send('GET', `/admin/orders/pulse?since=${since}`)).body.newOrders.find((x: any) => x.number === o.number)).toBeUndefined(); // inte betald än
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    const { flushStoreAlerts } = await import('../src/lib/orderAlerts.ts');
    await flushStoreAlerts();
    const p = (await send('GET', `/admin/orders/pulse?since=${since}`)).body;
    expect(p.toShip).toBe(before.toShip + 1);
    expect(p.newOrders[0]).toMatchObject({ number: o.number, name: 'Nora Notis', total: o.total });
    expect(p.latestPaidAt).toBe(p.newOrders[0].paidAt);
    const id = p.newOrders[0].id;
    const ev = (await send('GET', `/admin/orders/${id}`)).body.events.find((e: any) => e.type === 'email' && e.data.kind === 'store_alert');
    expect(ev.data).toMatchObject({ to: 'butik@example.se, lager@example.se', status: 'skipped' });
    expect((await send('GET', `/admin/orders/pulse?since=${p.latestPaidAt}`)).body.newOrders).toEqual([]);
  });

  it('ordrar som läggs i Admin ger ingen notis', async () => {
    const since = (await send('GET', '/admin/orders/pulse')).body.latestPaidAt;
    const [v] = (await send('GET', '/admin/orders/manual/variants')).body.filter((x: any) => x.priceOre > 0 && x.available > 2);
    const r = (await send('POST', '/admin/orders/manual', { lines: [{ variantId: v.variantId, quantity: 1 }], customer, payment: 'paid', reason: 'Telefon', notify: false })).body;
    expect((await send('GET', `/admin/orders/pulse?since=${since}`)).body.newOrders).toEqual([]);
    expect((await send('GET', `/admin/orders/${r.id}`)).body.events.some((e: any) => e.data?.kind === 'store_alert')).toBe(false);
  });

  it('mejlet kan stängas av', async () => {
    await send('PUT', '/admin/order-alerts', { email: false, recipients: [] });
    const { sendStoreOrderAlert } = await import('../src/lib/orderAlerts.ts');
    const [o] = await db.select().from(s.orders).where(eq(s.orders.source, 'web')).limit(1);
    expect(await sendStoreOrderAlert(db, o.id, 'http://x')).toBeNull();
  });
});

describe('plock och pack', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'plock@example.se', phone: '070-9998877', firstName: 'Per', lastName: 'Plock', address: 'Lagergatan 5', zip: '70210', city: 'Örebro' };
  const in100 = (() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 100);
    return d.toISOString().slice(0, 10);
  })();
  let V: string, a: any, b: any;
  const buy = async (qty: number) => {
    const o = (await send('POST', '/checkout', { lines: [{ variantId: V, quantity: qty }], customer, acceptTerms: true, shippingMethodId: 'ship_hem' })).body;
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    return o;
  };

  it('fraktbolaget väljs per fraktsätt i Inställningar → Frakt', async () => {
    const sh = (await get('/settings')).body.shipping;
    expect(sh.methods.ombud.carrier).toBe(''); // inget fraktbolag förvalt
    const r = await app.request('/api/admin/settings/shipping', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...sh, methods: { ...sh.methods, hem: { ...sh.methods.hem, carrier: 'Budbee' } } }) });
    expect(r.status).toBe(200);
    const [m] = await db.select().from(s.shippingMethods).where(eq(s.shippingMethods.id, 'ship_hem'));
    expect(m.carrier).toBe('Budbee');
  });

  it('plocklistan visar fullt namn, antal, fraktbolag och vilket parti, men inga priser', async () => {
    // En vara som inte finns på någon annan order som väntar (äldre ordrar får partiet först).
    const busy = new Set(((await send('GET', '/admin/stock-pick')).body as any[]).flatMap((o) => o.items.map((i: any) => i.variantId)));
    const rows = (await send('GET', '/admin/stock')).body.rows.filter((r: any) => r.available >= 10 && r.variantId.startsWith('pwo-plus') && !busy.has(r.variantId) && !['pwo-plus-blueberry-12', 'pwo-plus-mango-passion-6'].includes(r.variantId));
    V = rows[0].variantId;
    await send('POST', '/admin/stock/receipts', { warehouseId: 'wh_own', lines: [{ variantId: V, quantity: 3, batch: 'P-A', bestBefore: in100 }] });
    a = await buy(2);
    b = await buy(2);
    const list = (await send('GET', '/admin/stock-pick')).body as any[];
    const la = list.find((o) => o.number === a.number);
    const lb = list.find((o) => o.number === b.number);
    expect(list.indexOf(la)).toBeLessThan(list.indexOf(lb)); // äldst först
    expect(la).toMatchObject({ name: 'Per Plock', shippingMethod: 'Hemleverans', carrier: 'Budbee', units: 2, address: { street: 'Lagergatan 5', city: 'Örebro' } });
    expect(la.items[0]).toMatchObject({ variantId: V, quantity: 2, label: expect.stringMatching(/pack/), batches: [{ code: 'P-A', quantity: 2, bestBefore: in100 }] });
    // Andra ordern får det som är kvar av partiet och resten utan parti.
    expect(lb.items[0].batches).toEqual([{ code: 'P-A', bestBefore: in100, quantity: 1 }, { code: null, bestBefore: null, quantity: 1 }]);
    const json = JSON.stringify(la);
    expect(json).not.toMatch(/totalOre|unitPriceOre|plock@example\.se|paymentStatus/);
  });

  it('markera som plockad och skicka med kundens fraktbolag', async () => {
    const idA = (await send('GET', '/admin/stock-pick')).body.find((o: any) => o.number === a.number).id;
    expect((await send('POST', `/admin/stock-pick/${idA}/picked`, { picked: true })).status).toBe(200);
    expect((await send('GET', `/admin/stock-pick/${idA}`)).body.status).toBe('picked');
    const r = await send('POST', `/admin/stock-pick/${idA}/ship`, { trackingNumber: 'BB123' });
    expect(r.body).toMatchObject({ ok: true, carrier: 'Budbee', trackingNumber: 'BB123' });
    expect((await send('GET', `/admin/stock-pick/${idA}`)).status).toBe(404);
    const d = (await send('GET', `/admin/orders/${idA}`)).body;
    expect(d.order).toMatchObject({ state: 'shipped', carrier: 'Budbee', shippingCarrier: 'Budbee' });
    expect(d.lines[0].label).toBeTruthy();
    expect(d.events.map((e: any) => e.type)).toContain('picked');
  });

  it('rollen Lager får använda plocklistan', async () => {
    const { permissionsForApi } = await import('../../web/src/data/adminRoles.ts');
    expect(permissionsForApi('GET', '/api/admin/stock-pick')).toEqual(['stock', 'orders']);
    expect(permissionsForApi('POST', '/api/admin/stock-pick/or_x/ship')).toEqual(['stock', 'orders']);
    expect(permissionsForApi('GET', '/api/admin/orders')).toEqual(['orders']);
  });
});

describe('koppling till DSV (Ongoing)', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  let server: import('node:http').Server;
  let base = '';
  const seen: { url: string; auth: string }[] = [];
  beforeAll(async () => {
    const http = await import('node:http');
    // Låtsas-Ongoing: rätt användare är "selfit" / "hemligt", varuägare 7.
    server = http.createServer((req, res) => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization ?? '' });
      if (!req.url?.startsWith('/dsv/api/v1/')) return res.writeHead(404).end('Not found');
      if (req.headers.authorization !== `Basic ${Buffer.from('selfit:hemligt').toString('base64')}`) return res.writeHead(401).end();
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{ articleNumber: 'A' }, { articleNumber: 'B' }]));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it('visar checklistan och att inget är ifyllt än', async () => {
    const r = (await send('GET', '/admin/integrations/ongoing')).body;
    expect(r).toMatchObject({ baseUrl: '', hasPassword: false, warehouse: { name: 'DSV', status: 'paused' } });
    expect(r.password).toBeUndefined();
    expect(r.readiness.checks.find((x: any) => x.key === 'credentials').ok).toBe(false);
    expect(r.readiness.shipping.map((m: any) => m.id)).toEqual(expect.arrayContaining(['ship_ombud', 'ship_hem']));
    expect((await send('POST', '/admin/integrations/ongoing/test')).body.message).toMatch(/Fyll i/);
  });

  it('sparar uppgifter utan att visa lösenordet, och testar anslutningen', async () => {
    expect((await send('PUT', '/admin/integrations/ongoing', { baseUrl: 'ftp://x', username: 'u', goodsOwnerId: 7 })).status).toBe(400);
    expect((await send('PUT', '/admin/integrations/ongoing', { baseUrl: `${base}/dsv/api/v1/`, username: 'selfit', password: 'fel', goodsOwnerId: 7, transporters: {} })).status).toBe(200);
    let r = (await send('GET', '/admin/integrations/ongoing')).body;
    expect(r).toMatchObject({ baseUrl: `${base}/dsv`, username: 'selfit', hasPassword: true, goodsOwnerId: 7 });
    expect(JSON.stringify(r)).not.toContain('fel"');
    expect((await send('POST', '/admin/integrations/ongoing/test')).body).toMatchObject({ ok: false, message: expect.stringMatching(/lösenord/) });
    // Tomt lösenord behåller det sparade. Nytt lösenord gör att testet måste köras igen.
    await send('PUT', '/admin/integrations/ongoing', { baseUrl: `${base}/dsv`, username: 'selfit', password: 'hemligt', goodsOwnerId: 7 });
    const ok = (await send('POST', '/admin/integrations/ongoing/test')).body;
    expect(ok).toMatchObject({ ok: true, articles: 2 });
    expect(seen.at(-1)).toMatchObject({ url: '/dsv/api/v1/articles?goodsOwnerId=7' });
    await send('PUT', '/admin/integrations/ongoing', { baseUrl: `${base}/dsv`, username: 'selfit', goodsOwnerId: 7, transporters: { ship_ombud: { transporterCode: 'PLAB', serviceCode: 'P19' } } });
    r = (await send('GET', '/admin/integrations/ongoing')).body;
    expect(r.lastTest.ok).toBe(true); // samma uppgifter, testet gäller fortfarande
    expect(r.readiness.checks.find((x: any) => x.key === 'test').ok).toBe(true);
    expect(r.readiness.shipping.find((m: any) => m.id === 'ship_ombud')).toMatchObject({ transporterCode: 'PLAB', serviceCode: 'P19' });
    expect((await send('POST', '/admin/integrations/ongoing/test')).body.ok).toBe(true);
  });

  it('fel adress ger ett begripligt fel', async () => {
    await send('PUT', '/admin/integrations/ongoing', { baseUrl: `${base}/finns-inte`, username: 'selfit', goodsOwnerId: 7 });
    expect((await send('POST', '/admin/integrations/ongoing/test')).body).toMatchObject({ ok: false, message: expect.stringMatching(/Adressen hittades inte/) });
  });

  it('artikelnummer med otillåtna tecken hittas', async () => {
    const { badArticleNumber, normalizeBaseUrl } = await import('../src/lib/ongoing.ts');
    expect(badArticleNumber('PWO-PLUS-BLUEBERRY-12')).toBe(false);
    expect(badArticleNumber('PWO_12')).toBe(true);
    expect(badArticleNumber('50%')).toBe(true);
    expect(normalizeBaseUrl('api.ongoingsystems.se/dsv/Service.asmx')).toBe('https://api.ongoingsystems.se/dsv');
  });
});

describe('kundservice i butiken: spåra order och anmäla retur', () => {
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const customer = { email: 'Kund@Example.se', phone: '070-4445566', firstName: 'Kim', lastName: 'Kund', address: 'Vägen 9', zip: '70210', city: 'Örebro' };
  let o: any, id: string;
  const form = (fields: Record<string, string>, files: File[] = []) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    for (const file of files) f.append('photos', file);
    return f;
  };
  const postForm = async (f: FormData) => {
    const res = await app.request('/api/orders/return-request', { method: 'POST', body: f });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };

  it('spåra order med ordernummer och e-post', async () => {
    const [v] = (await send('GET', '/admin/orders/manual/variants')).body.filter((x: any) => x.priceOre > 0 && x.available > 2);
    o = (await send('POST', '/checkout', { lines: [{ variantId: v.variantId, quantity: 1 }], customer, acceptTerms: true })).body;
    await send('POST', `/orders/${o.number}/pay-test`, { token: o.token });
    id = (await send('GET', '/admin/orders')).body.find((x: any) => x.number === o.number).id;
    expect((await send('POST', '/orders/track', { number: o.number, email: 'fel@example.se' })).status).toBe(404);
    const spaced = o.number.replace(/-/g, ' ').toLowerCase(); // "sf 261130 0001"
    const t = (await send('POST', '/orders/track', { number: spaced, email: 'KUND@example.se' })).body;
    expect(t).toMatchObject({ number: o.number, step: 'received', trackingNumber: null });
    expect(t.lines[0].name).toContain('·');
    expect(JSON.stringify(t)).not.toMatch(/Vägen 9|070-4445566|totalOre/);
    // Med länken från orderbekräftelsen behövs ingen e-post.
    expect((await send('POST', '/orders/track', { number: o.number, token: o.token })).body.number).toBe(o.number);
  });

  it('returanmälan går inte förrän ordern är skickad', async () => {
    expect((await postForm(form({ number: o.number, email: customer.email, reason: 'Ångrat köpet (oöppnad vara)' }))).body.error).toMatch(/inte skickad/);
    await send('POST', `/admin/orders/${id}/ship`, { carrier: 'Budbee', trackingNumber: 'BB777' });
    const t = (await send('POST', '/orders/track', { number: o.number, email: customer.email })).body;
    expect(t).toMatchObject({ step: 'shipped', carrier: 'Budbee', trackingNumber: 'BB777', trackingUrl: 'https://tracking.budbee.com/BB777' });
  });

  it('returanmälan sparas med bilder och syns i Admin tills den hanterats', async () => {
    expect((await postForm(form({ number: o.number, email: 'fel@example.se', reason: 'Annat' }))).status).toBe(404);
    expect((await postForm(form({ number: o.number, email: customer.email, reason: 'Annat' }, [new File(['x'], 'a.gif', { type: 'image/gif' })]))).status).toBe(400);
    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], 'burk.jpg', { type: 'image/jpeg' });
    const r = await postForm(form({ number: o.number, email: customer.email, reason: 'Skadad eller trasig vara', comment: 'Locket var trasigt' }, [photo]));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, number: o.number, returnAddress: expect.any(Object) });
    expect((await postForm(form({ number: o.number, email: customer.email, reason: 'Annat' }))).status).toBe(409); // redan anmäld
    const reqs = (await send('GET', '/admin/returns/requests')).body as any[];
    const mine = reqs.find((x) => x.orderId === id);
    expect(mine).toMatchObject({ orderNumber: o.number, reason: 'Skadad eller trasig vara', comment: 'Locket var trasigt' });
    expect(mine.photos).toHaveLength(1);
    const img = await app.request(`/api/admin/return-photos/${mine.photos[0]}`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    // En registrerad retur stänger anmälan.
    await send('POST', `/admin/orders/${id}/returns`, { lines: [], amountOre: 100, reason: 'Skadad eller trasig', notify: false });
    expect(((await send('GET', '/admin/returns/requests')).body as any[]).some((x) => x.orderId === id)).toBe(false);
    const { permissionsForApi } = await import('../../web/src/data/adminRoles.ts');
    expect(permissionsForApi('GET', '/api/admin/return-photos/x.jpg')).toEqual(['orders']);
  });
});

describe('påhittad prishistorik', () => {
  it('rensas en gång, dagens pris behålls och ändringar i Admin rörs inte', async () => {
    const { cleanSeedPriceHistory } = await import('../src/db/seed.ts');
    const V = 'pwo-plus-strawberry-24';
    const before = await db.select().from(s.prices).where(eq(s.prices.variantId, V));
    expect(before.filter((p) => p.createdBy === 'seed')).toHaveLength(1); // nya databaser får bara ett startpris
    // Som en tidig databas: påhittade rader från startdatan, plus en riktig ändring från Admin.
    await db.insert(s.prices).values([
      { id: 'pr_fake_1', variantId: V, amountOre: 99900, validFrom: '2025-12-01', createdBy: 'seed' },
      { id: 'pr_fake_2', variantId: V, amountOre: 39900, validFrom: '2026-10-15', createdBy: 'seed' },
      { id: 'pr_admin', variantId: V, amountOre: 45900, validFrom: '2099-01-01', createdBy: 'Johan' },
    ]);
    expect(await cleanSeedPriceHistory(db)).toBeGreaterThanOrEqual(2);
    const after = await db.select().from(s.prices).where(eq(s.prices.variantId, V));
    const seedRows = after.filter((p) => p.createdBy === 'seed');
    expect(seedRows).toHaveLength(1);
    expect(seedRows[0]).toMatchObject({ amountOre: 39900, validFrom: '2025-12-01' }); // dagens pris, utan påhittat "tidigare pris"
    expect(after.find((p) => p.id === 'pr_admin')).toBeTruthy();
    expect(await cleanSeedPriceHistory(db)).toBe(0); // bara en gång
    await db.delete(s.prices).where(eq(s.prices.id, 'pr_admin'));
  });
});

describe('svar från API:t sparas aldrig', () => {
  it('har Cache-Control: no-store, så att rapporter och ordrar alltid är färska', async () => {
    const res = await app.request('/api/admin/reports');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await app.request('/api/settings')).headers.get('cache-control')).toBe('no-store');
  });
});


describe('SEO och sociala medier', () => {
  const ORIGIN = 'https://selfit.test';
  const putMarketing = async (patch: Record<string, unknown>) => {
    const { body } = await get('/settings');
    return app.request('/api/admin/settings/marketing', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body.marketing, ...patch }),
    });
  };

  it('plockar ut ID:n när hela koden klistras in', async () => {
    const res = await putMarketing({
      googleAnalyticsId: "<script async src=\"https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF\"></script><script>gtag('config', 'G-AB12CD34EF');</script>",
      metaPixelId: "<script>!function(f,b,e,v,n,t,s){}(window);fbq('init', '123456789012345');fbq('track','PageView');</script>",
      googleVerification: '<meta name="google-site-verification" content="abcDEF123_ghiJKL456-mno" />',
      social: { instagram: 'https://www.instagram.com/selfit', facebook: '', tiktok: '', youtube: '' },
    });
    expect(res.status).toBe(200);
    const { body } = await get('/settings');
    expect(body.marketing.googleAnalyticsId).toBe('G-AB12CD34EF');
    expect(body.marketing.metaPixelId).toBe('123456789012345');
    expect(body.marketing.googleVerification).toBe('abcDEF123_ghiJKL456-mno');
  });

  it('nekar en länk som inte går till rätt sajt', async () => {
    const res = await putMarketing({ social: { instagram: 'https://example.com/selfit', facebook: '', tiktok: '', youtube: '' } });
    expect(res.status).toBe(400);
    const err = (await res.json()) as any;
    expect(err.fields.social).toBeTruthy();
  });

  it('nekar ett felaktigt Analytics-ID', async () => {
    const res = await putMarketing({ googleAnalyticsId: 'UA-1234' });
    expect(res.status).toBe(400);
  });

  it('startsidan beskriver företaget med länkar till sociala medier', async () => {
    const settings = await readSettings(db);
    const meta = await pageMeta(db, '/', ORIGIN, settings);
    const org = meta.jsonLd.find((j: any) => j['@type'] === 'Organization') as any;
    expect(org.sameAs).toContain('https://www.instagram.com/selfit');
    expect(meta.noindex).toBeFalsy();
  });

  it('produktsidor får titel, pris och strukturerad data', async () => {
    const [fam] = await db.select().from(s.productFamilies).where(eq(s.productFamilies.status, 'published')).limit(1);
    const settings = await readSettings(db);
    const meta = await pageMeta(db, `/produkt/${fam.slug}`, ORIGIN, settings);
    expect(meta.title).toContain(fam.name);
    expect(meta.canonical).toBe(`/produkt/${fam.slug}`);
    expect(meta.type).toBe('product');
    const product = meta.jsonLd.find((j: any) => j['@type'] === 'Product') as any;
    expect(product.offers.length).toBeGreaterThan(0);
    expect(product.offers[0].priceCurrency).toBe('SEK');
    expect(product.offers[0].price).toMatch(/^\d+\.\d{2}$/);

    await db.update(s.productFamilies).set({ seoTitle: 'Egen titel för Google' }).where(eq(s.productFamilies.id, fam.id));
    const custom = await pageMeta(db, `/produkt/${fam.slug}`, ORIGIN, settings);
    expect(custom.title).toContain('Egen titel för Google');
    await db.update(s.productFamilies).set({ seoTitle: null }).where(eq(s.productFamilies.id, fam.id));

    const html = applyMeta('<html><head><title>Gammal</title><meta name="description" content="x"></head><body></body></html>', meta, ORIGIN, settings);
    expect(html).not.toContain('<title>Gammal</title>');
    expect(html.match(/<title>/g)?.length).toBe(1);
    expect(html).toContain(`<link rel="canonical" href="${ORIGIN}/produkt/${fam.slug}"`);
    expect(html).toContain('og:image');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('google-site-verification');
  });

  it('kassan och okända produkter visas inte i Google', async () => {
    const settings = await readSettings(db);
    expect((await pageMeta(db, '/kassa', ORIGIN, settings)).noindex).toBe(true);
    expect((await pageMeta(db, '/produkt/finns-inte-alls', ORIGIN, settings)).noindex).toBe(true);
  });

  it('sitemap har produkter men inte kassan', async () => {
    const xml = sitemapXml(ORIGIN, await sitemapEntries(db));
    expect(xml).toContain(`${ORIGIN}/produkt/`);
    expect(xml).not.toContain('/kassa');
  });

  it('robots.txt stänger allt när sajten är låst', () => {
    expect(robotsTxt(ORIGIN, true)).toMatch(/Disallow: \/\s*$/m);
    const open = robotsTxt(ORIGIN, false);
    expect(open).toContain('Disallow: /admin');
    expect(open).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });
});
