/**
 * Omdirigeringar från gamla adresser (t.ex. Shopify) till nya.
 *
 * 1. Egna omdirigeringar (Admin → Inställningar → Omdirigeringar) gäller först.
 * 2. Annars översätts vanliga Shopify-adresser själv, om sidan finns i butiken:
 *    /products/x och /collections/y/products/x → /produkt/x
 *    /collections/y → /kategori/y, /kollektion/y eller /varumarke/y
 *    /cart → /varukorg, /search?q= → /sok?q=
 * Svaret är 301 ("flyttad för alltid"), så att Google flyttar över rankingen till den nya sidan.
 */
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';

type Source = 'manual' | 'import' | 'auto';

/** Gör en adress jämförbar: bara sökvägen, små bokstäver, utan / på slutet. "https://x.se/Products/A/?b=1" → "/products/a". */
export function normalizePath(input: string) {
  let p = input.trim();
  if (!p) return '';
  p = p.replace(/^https?:\/\/[^/]+/i, ''); // hel adress → bara sökvägen
  p = p.split('#')[0].split('?')[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    /* behåll som den är */
  }
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/').toLowerCase();
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

/** Ny adress: en sökväg i butiken eller en hel https-adress. */
export function normalizeTarget(input: string) {
  const t = input.trim();
  if (/^https?:\/\//i.test(t)) return t;
  if (!t) return '';
  const [path, query] = t.split('?');
  const clean = (path.startsWith('/') ? path : `/${path}`).replace(/\/{2,}/g, '/');
  return `${clean.length > 1 ? clean.replace(/\/+$/, '') : clean}${query ? `?${query}` : ''}`;
}

/** Varför en omdirigering inte går att spara, eller null. */
export function redirectProblem(from: string, to: string) {
  if (!from || from === '/') return 'Skriv den gamla adressen, t.ex. /products/pwo-plus.';
  if (/^\/(api|admin|assets|uploads|images|_logga-in)(\/|$)/.test(from)) return 'Den gamla adressen kan inte börja med /api, /admin, /assets, /uploads eller /images.';
  if (!to) return 'Skriv den nya adressen, t.ex. /produkt/pwo-plus.';
  if (from.length > 500 || to.length > 1000) return 'Adressen är för lång.';
  if (!/^https?:\/\//i.test(to) && normalizePath(to) === from) return 'Den nya adressen är samma som den gamla.';
  return null;
}

// ---------------------------------------------------------------- Minne

let cache: Map<string, { id: string; to: string }> | null = null;
/** Ladda om listan efter ändringar i Admin. */
export const clearRedirectCache = () => {
  cache = null;
};
async function table(db: Db) {
  if (!cache) cache = new Map((await db.select().from(s.redirects)).map((r) => [r.fromPath, { id: r.id, to: r.toPath }]));
  return cache;
}

/**
 * Var en gammal adress hamnar. Följer kedjor (a → b → c) så att besökaren bara skickas vidare en gång.
 * Returnerar null om adressen inte ska omdirigeras.
 */
export async function resolveRedirect(db: Db, rawPath: string): Promise<{ to: string; id: string | null; rule: 'own' | 'shopify' } | null> {
  const path = normalizePath(rawPath);
  if (!path || path === '/') return null;
  const t = await table(db);
  const hit = t.get(path);
  if (hit) {
    let to = hit.to;
    const seen = new Set([path]);
    for (let i = 0; i < 5; i++) {
      if (/^https?:\/\//i.test(to)) break;
      const next = t.get(normalizePath(to));
      if (!next || seen.has(normalizePath(to))) break;
      seen.add(normalizePath(to));
      to = next.to;
    }
    return { to, id: hit.id, rule: 'own' };
  }
  const shop = await shopifyTarget(db, path);
  return shop ? { to: shop, id: null, rule: 'shopify' } : null;
}

async function exists(db: Db, table: typeof s.productFamilies | typeof s.categories | typeof s.collections | typeof s.brands, slug: string) {
  return (await db.select({ slug: table.slug }).from(table).where(eq(table.slug, slug)).limit(1)).length > 0;
}

/** Vanliga Shopify-adresser → butikens adresser, bara om sidan finns. */
async function shopifyTarget(db: Db, path: string) {
  if (path === '/cart') return '/varukorg';
  if (path === '/search') return '/sok';
  const product = path.match(/^\/(?:collections\/[^/]+\/)?products\/([^/]+)$/);
  if (product) return (await exists(db, s.productFamilies, product[1])) ? `/produkt/${product[1]}` : null;
  const coll = path.match(/^\/collections\/([^/]+)$/);
  if (coll) {
    const slug = coll[1];
    if (slug === 'all') return '/sok';
    if (await exists(db, s.categories, slug)) return `/kategori/${slug}`;
    if (await exists(db, s.collections, slug)) return `/kollektion/${slug}`;
    if (await exists(db, s.brands, slug)) return `/varumarke/${slug}`;
  }
  return null;
}

/** Räknar att omdirigeringen användes (i bakgrunden, så att besökaren inte väntar). */
function countHit(db: Db, id: string) {
  void db
    .update(s.redirects)
    .set({ hits: sql`${s.redirects.hits} + 1`, lastHitAt: new Date().toISOString() })
    .where(eq(s.redirects.id, id))
    .catch(() => undefined);
}

/** Skickar besökare från gamla adresser vidare. Läggs före butikens sidor. */
export function redirectMiddleware(db: Db): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if ((c.req.method !== 'GET' && c.req.method !== 'HEAD') || path === '/' || /^\/(api|admin|assets|uploads|images|_logga-in)(\/|$)/.test(path) || /\.[a-z0-9]{2,5}$/i.test(path) && !/\.html?$/i.test(path)) return next();
    const r = await resolveRedirect(db, path);
    if (!r) return next();
    if (r.id) countHit(db, r.id);
    // Behåll ?frågor (t.ex. ?q=… eller ?utm_source=…) om den nya adressen inte har egna.
    const query = new URL(c.req.url).search;
    const target = query && !r.to.includes('?') ? `${r.to}${query}` : r.to;
    return c.redirect(target, 301);
  };
}

/** Sparar eller uppdaterar en omdirigering (samma gamla adress = samma rad). Används även när en produkt byter adress. */
export async function upsertRedirect(db: Db, fromRaw: string, toRaw: string, source: Source) {
  const from = normalizePath(fromRaw);
  const to = normalizeTarget(toRaw);
  const problem = redirectProblem(from, to);
  if (problem) return { error: problem } as const;
  const now = new Date().toISOString();
  const [existing] = await db.select().from(s.redirects).where(eq(s.redirects.fromPath, from));
  if (existing) {
    if (existing.toPath !== to) await db.update(s.redirects).set({ toPath: to, updatedAt: now }).where(eq(s.redirects.id, existing.id));
    clearRedirectCache();
    return { id: existing.id, created: false, changed: existing.toPath !== to, from, to } as const;
  }
  const id = `rd_${randomBytes(6).toString('hex')}`;
  await db.insert(s.redirects).values({ id, fromPath: from, toPath: to, source, createdAt: now, updatedAt: now });
  clearRedirectCache();
  return { id, created: true, changed: true, from, to } as const;
}

/** En produkt bytte adress: skapa omdirigering och peka om gamla omdirigeringar direkt till den nya adressen. */
export async function productSlugChanged(db: Db, oldSlug: string, newSlug: string) {
  const oldPath = `/produkt/${oldSlug}`;
  const newPath = `/produkt/${newSlug}`;
  // Fanns det en omdirigering från den nya adressen (produkten hette så förut)? Den ska bort, annars blir det en loop.
  await db.delete(s.redirects).where(eq(s.redirects.fromPath, normalizePath(newPath)));
  await db.update(s.redirects).set({ toPath: newPath, updatedAt: new Date().toISOString() }).where(eq(s.redirects.toPath, oldPath));
  await upsertRedirect(db, oldPath, newPath, 'auto');
  clearRedirectCache();
}

/** Läser en CSV (t.ex. Shopifys export "Redirect from,Redirect to"). Första raden får vara rubriker. */
export function parseRedirectCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  const sep = (src.split('\n')[0].match(/;/g)?.length ?? 0) > (src.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep || ch === '\t') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  const header = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const hasHeader = header.some((h) => /redirect|from|to|path|target|gammal|ny/.test(h)) && !header[0]?.startsWith('/');
  const fromCol = hasHeader ? Math.max(0, header.findIndex((h) => /from|gammal|path/.test(h))) : 0;
  const toCol = hasHeader ? (header.findIndex((h) => /( to|^to|target|ny)/.test(h)) >= 0 ? header.findIndex((h) => /( to|^to|target|ny)/.test(h)) : 1) : 1;
  return (hasHeader ? rows.slice(1) : rows).map((r) => ({ from: (r[fromCol] ?? '').trim(), to: (r[toCol] ?? '').trim() }));
}
