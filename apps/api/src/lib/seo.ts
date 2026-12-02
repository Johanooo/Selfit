/**
 * SEO och delade länkar: titel, beskrivning, kanonisk adress, delningsbild (Open Graph) och strukturerad data (JSON-LD)
 * skrivs in i sidans HTML på servern. Då ser både Google och Facebook/Instagram/Messenger rätt innehåll direkt,
 * även om de inte kör sidans JavaScript.
 */
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { getDefaultPage } from '../../../web/src/data/pageTemplates.ts';
import type { SiteSettings } from '../../../web/src/data/siteDefaults.ts';
import { publicCampaigns, shopPrices } from './campaigns.ts';
import { availableStock, today } from './pricing.ts';

export interface PageMeta {
  title: string;
  description: string;
  /** Sökväg utan ?frågor, t.ex. /produkt/pwo-plus. null = ingen kanonisk adress. */
  canonical: string | null;
  image: string | null;
  imageAlt?: string;
  type: 'website' | 'product';
  noindex?: boolean;
  jsonLd: Record<string, unknown>[];
  /** Pris för delade länkar (product:price:amount). */
  price?: { amount: string; currency: 'SEK'; availability: 'in stock' | 'out of stock' };
}

const withBrand = (t: string, brand: string) => (/selfit/i.test(t) ? t : `${t} | ${brand}`);
/** Text från HTML eller stycken → en mening på högst ~160 tecken. */
export function plain(text: string, max = 160) {
  const t = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).replace(/[,.;:\s]+$/, '')}…`;
}
/** Gör en bildväg till en hel adress. Platshållare som "can:blueberry" är inga riktiga bilder och hoppas över. */
const abs = (origin: string, path: string | null | undefined) => (!path ? null : /^https?:\/\//.test(path) ? path : path.startsWith('/') ? `${origin}${path}` : null);

/** Sidor som inte ska synas i Google. */
const NOINDEX = /^\/(varukorg|kassa|orderbekraftelse|ordersparning|retur|sok|_logga-in)(\/|$)/;

export async function pageMeta(db: Db, rawPath: string, origin: string, settings: SiteSettings): Promise<PageMeta> {
  const path = rawPath.replace(/\/+$/, '') || '/';
  const m = settings.marketing;
  const brand = settings.company.brand || 'SELFIT';
  const shareImage = abs(origin, m.shareImage || settings.branding.logo);
  const base: PageMeta = { title: m.seoTitle, description: m.seoDescription, canonical: path, image: shareImage, type: 'website', jsonLd: [] };
  const crumbs = (items: { name: string; path: string }[]) => ({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: `${origin}${it.path}` })),
  });

  if (path === '/') {
    const sameAs = Object.values(m.social).filter(Boolean);
    return {
      ...base,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: settings.company.legalName && !settings.company.legalName.startsWith('[') ? settings.company.legalName : brand,
          url: `${origin}/`,
          logo: abs(origin, settings.branding.logo),
          ...(sameAs.length ? { sameAs } : {}),
          ...(settings.company.email && !settings.company.email.startsWith('[') ? { email: settings.company.email } : {}),
        },
        { '@context': 'https://schema.org', '@type': 'WebSite', name: brand, url: `${origin}/`, potentialAction: { '@type': 'SearchAction', target: `${origin}/sok?q={search_term_string}`, 'query-input': 'required name=search_term_string' } },
      ],
    };
  }
  if (NOINDEX.test(path)) return { ...base, title: withBrand(path.startsWith('/sok') ? 'Sök' : base.title, brand), canonical: null, noindex: true };

  const seg = path.split('/').filter(Boolean);
  const slug = decodeURIComponent(seg[1] ?? '');

  if (seg[0] === 'produkt' && slug) {
    const [f] = await db
      .select({ f: s.productFamilies, brandName: s.brands.name, brandSlug: s.brands.slug })
      .from(s.productFamilies)
      .innerJoin(s.brands, eq(s.brands.id, s.productFamilies.brandId))
      .where(and(eq(s.productFamilies.slug, slug), eq(s.productFamilies.status, 'published')));
    if (!f) return { ...base, title: withBrand('Sidan finns inte', brand), noindex: true, canonical: null };
    const display = (f.f.display ?? {}) as { primaryImage?: string; primaryImageAlt?: string; images?: { src: string; alt?: string }[]; category?: string };
    const variants = (await db.select().from(s.variants).where(eq(s.variants.familyId, f.f.id))).filter((v) => v.status === 'active');
    const ids = variants.map((v) => v.id);
    const [prices, stock] = ids.length ? await Promise.all([shopPrices(db, ids, today()), availableStock(db, ids)]) : [new Map(), new Map()];
    const image = display.images?.[0]?.src ?? display.primaryImage ?? variants.find((v) => v.image)?.image ?? null;
    const [cat] = display.category ? await db.select({ name: s.categories.name, slug: s.categories.slug }).from(s.categories).where(eq(s.categories.slug, display.category)) : [];
    const desc = f.f.seoDescription?.trim() || plain([f.f.tagline ?? '', ...(f.f.description ?? [])].map((s) => s.trim().replace(/[.!?]+$/, '')).filter(Boolean).join('. '));
    const offers = variants
      .filter((v) => prices.has(v.id))
      .map((v) => ({
        '@type': 'Offer',
        sku: v.sku,
        ...(v.gtin ? { gtin13: v.gtin } : {}),
        price: (prices.get(v.id)!.ore / 100).toFixed(2),
        priceCurrency: 'SEK',
        availability: (stock.get(v.id) ?? 0) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url: `${origin}/produkt/${f.f.slug}`,
        itemCondition: 'https://schema.org/NewCondition',
      }));
    const lowest = offers.length ? offers.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a)) : null;
    const anyInStock = offers.some((o) => o.availability.endsWith('InStock'));
    return {
      title: withBrand(f.f.seoTitle?.trim() || f.f.name, brand),
      description: desc || base.description,
      canonical: `/produkt/${f.f.slug}`,
      image: abs(origin, image) ?? shareImage,
      imageAlt: display.images?.[0]?.alt ?? display.primaryImageAlt ?? f.f.name,
      type: 'product',
      price: lowest ? { amount: lowest.price, currency: 'SEK', availability: anyInStock ? 'in stock' : 'out of stock' } : undefined,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: f.f.name,
          description: desc,
          ...(abs(origin, image) ? { image: [abs(origin, image)] } : {}),
          brand: { '@type': 'Brand', name: f.brandName },
          ...(variants.length === 1 ? { sku: variants[0].sku, ...(variants[0].gtin ? { gtin13: variants[0].gtin } : {}) } : {}),
          offers: offers.length === 1 ? offers[0] : offers,
        },
        crumbs([{ name: 'Hem', path: '/' }, ...(cat ? [{ name: cat.name, path: `/kategori/${cat.slug}` }] : []), { name: f.f.name, path: `/produkt/${f.f.slug}` }]),
      ],
    };
  }

  if (seg[0] === 'kategori' && slug) {
    const [c] = await db.select().from(s.categories).where(eq(s.categories.slug, slug));
    if (!c) return { ...base, title: withBrand('Sidan finns inte', brand), noindex: true, canonical: null };
    const parent = c.parentId ? (await db.select().from(s.categories).where(eq(s.categories.id, c.parentId)))[0] : undefined;
    return {
      ...base,
      title: withBrand(c.name, brand),
      description: plain(c.intro || c.short || '') || `${c.name} hos ${brand}. ${base.description}`,
      canonical: `/kategori/${c.slug}`,
      image: abs(origin, c.image) ?? shareImage,
      imageAlt: c.imageAlt ?? c.name,
      jsonLd: [crumbs([{ name: 'Hem', path: '/' }, ...(parent ? [{ name: parent.name, path: `/kategori/${parent.slug}` }] : []), { name: c.name, path: `/kategori/${c.slug}` }])],
    };
  }
  if (seg[0] === 'kollektion' && slug) {
    const [c] = await db.select().from(s.collections).where(eq(s.collections.slug, slug));
    if (c) return { ...base, title: withBrand(c.name, brand), description: plain(c.intro ?? '') || base.description, canonical: `/kollektion/${c.slug}` };
  }
  if (seg[0] === 'varumarke' && slug) {
    const [b] = await db.select().from(s.brands).where(eq(s.brands.slug, slug));
    if (b) return { ...base, title: withBrand(b.name, brand), description: plain(b.intro ?? '') || `Produkter från ${b.name} hos ${brand}.`, canonical: `/varumarke/${b.slug}` };
  }
  if (seg[0] === 'kampanj' && slug) {
    const c = (await publicCampaigns(db, today())).find((x) => x.slug === slug);
    if (c) return { ...base, title: withBrand(c.title, brand), description: plain(c.intro) || base.description, canonical: `/kampanj/${c.slug}` };
  }
  if (seg[0] === 'support') {
    if (!slug) return { ...base, title: withBrand('Kundservice', brand), description: `Kundservice hos ${brand}: frakt, retur, köpvillkor och vanliga frågor.` };
    const [saved] = await db.select().from(s.pages).where(eq(s.pages.slug, slug));
    const page = saved ?? getDefaultPage(slug);
    if (page) return { ...base, title: withBrand(page.title, brand), description: plain(page.summary) || base.description, canonical: `/support/${slug}` };
  }
  return { ...base, title: base.title };
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Byter ut titel och meta-taggar i sidans HTML. */
export function applyMeta(html: string, meta: PageMeta, origin: string, settings: SiteSettings) {
  const m = settings.marketing;
  const tags = [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.description)}" />`,
    `<meta name="robots" content="${meta.noindex ? 'noindex, follow' : 'index, follow'}" />`,
    ...(meta.canonical ? [`<link rel="canonical" href="${esc(`${origin}${meta.canonical}`)}" />`] : []),
    `<meta property="og:site_name" content="${esc(settings.company.brand || 'SELFIT')}" />`,
    `<meta property="og:locale" content="sv_SE" />`,
    `<meta property="og:type" content="${meta.type}" />`,
    `<meta property="og:title" content="${esc(meta.title)}" />`,
    `<meta property="og:description" content="${esc(meta.description)}" />`,
    ...(meta.canonical ? [`<meta property="og:url" content="${esc(`${origin}${meta.canonical}`)}" />`] : []),
    ...(meta.image ? [`<meta property="og:image" content="${esc(meta.image)}" />`, `<meta property="og:image:alt" content="${esc(meta.imageAlt ?? meta.title)}" />`] : []),
    ...(meta.price ? [`<meta property="product:price:amount" content="${meta.price.amount}" />`, `<meta property="product:price:currency" content="SEK" />`, `<meta property="product:availability" content="${meta.price.availability}" />`] : []),
    `<meta name="twitter:card" content="${meta.image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${esc(meta.title)}" />`,
    `<meta name="twitter:description" content="${esc(meta.description)}" />`,
    ...(meta.image ? [`<meta name="twitter:image" content="${esc(meta.image)}" />`] : []),
    ...(m.googleVerification ? [`<meta name="google-site-verification" content="${esc(m.googleVerification)}" />`] : []),
    ...meta.jsonLd.map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`),
  ].join('\n    ');
  return html
    .replace(/<title>[\s\S]*?<\/title>\s*/i, '')
    .replace(/<meta\s+(name|property)="(description|robots|og:[^"]+|twitter:[^"]+|google-site-verification)"[^>]*>\s*/gi, '')
    .replace(/<link\s+rel="canonical"[^>]*>\s*/gi, '')
    .replace('</head>', `    ${tags}\n  </head>`);
}

/** Alla sidor som ska finnas i Google, för sitemap.xml. */
export async function sitemapEntries(db: Db) {
  const [fams, cats, colls, brands, saved] = await Promise.all([
    db.select({ slug: s.productFamilies.slug, updatedAt: s.productFamilies.updatedAt }).from(s.productFamilies).where(eq(s.productFamilies.status, 'published')),
    db.select({ slug: s.categories.slug }).from(s.categories),
    db.select({ slug: s.collections.slug }).from(s.collections),
    db.select({ slug: s.brands.slug, id: s.brands.id }).from(s.brands),
    db.select({ slug: s.pages.slug, updatedAt: s.pages.updatedAt }).from(s.pages),
  ]);
  // Bara varumärken som har publicerade produkter.
  const brandIds = new Set((await db.select({ id: s.productFamilies.brandId }).from(s.productFamilies).where(eq(s.productFamilies.status, 'published'))).map((r) => r.id));
  const campaigns = await publicCampaigns(db, today());
  const supportSlugs = new Set(['frakt-och-leverans', 'retur-och-angerratt', 'kopvillkor', 'integritet', 'cookies', 'kontakt', 'om-selfit', 'vanliga-fragor', ...saved.map((p) => p.slug)]);
  const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : undefined);
  return [
    { path: '/', priority: '1.0' },
    ...cats.map((c) => ({ path: `/kategori/${c.slug}`, priority: '0.8' })),
    ...fams.map((f) => ({ path: `/produkt/${f.slug}`, priority: '0.9', lastmod: day(f.updatedAt) })),
    ...colls.map((c) => ({ path: `/kollektion/${c.slug}`, priority: '0.6' })),
    ...brands.filter((b) => brandIds.has(b.id)).map((b) => ({ path: `/varumarke/${b.slug}`, priority: '0.6' })),
    ...campaigns.map((c) => ({ path: `/kampanj/${c.slug}`, priority: '0.7' })),
    { path: '/support', priority: '0.4' },
    ...[...supportSlugs].filter((sl) => getDefaultPage(sl) || saved.some((p) => p.slug === sl)).map((sl) => ({ path: `/support/${sl}`, priority: '0.3', lastmod: day(saved.find((p) => p.slug === sl)?.updatedAt) })),
  ] as { path: string; priority: string; lastmod?: string }[];
}

export function sitemapXml(origin: string, entries: Awaited<ReturnType<typeof sitemapEntries>>) {
  const url = (e: (typeof entries)[number]) =>
    `  <url><loc>${esc(`${origin}${e.path}`)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}<priority>${e.priority}</priority></url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.map(url).join('\n')}\n</urlset>\n`;
}

export function robotsTxt(origin: string, locked: boolean) {
  // Testsajten (med lösenord) ska inte synas i Google alls.
  if (locked) return 'User-agent: *\nDisallow: /\n';
  return `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /kassa\nDisallow: /varukorg\nDisallow: /orderbekraftelse\n\nSitemap: ${origin}/sitemap.xml\n`;
}

