/**
 * Koppling till Ongoing WMS (lagersystemet som DSV använder), via Goods Owner REST API.
 * Uppgifterna (adress, användare, lösenord, varuägar-ID) får man av DSV och sparas på lagret "DSV" (warehouses.settings).
 * Lösenordet skickas aldrig tillbaka till webbläsaren.
 *
 * Just nu: spara uppgifter, testa anslutningen och kontrollera att produkter och fraktsätt är redo.
 * Synk av artiklar, saldo, ordrar och spårning kopplas på när DSV har gett riktiga uppgifter.
 * Dokumentation: https://developer.ongoingwarehouse.com/guidelines
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';

export const DSV_WAREHOUSE = 'wh_dsv';

export interface OngoingSettings {
  provider: 'ongoing';
  /** Adressen till DSV:s Ongoing, t.ex. https://api.ongoingsystems.se/dsv (utan /api/v1). */
  baseUrl: string;
  username: string;
  password: string;
  goodsOwnerId: number | null;
  /** Fraktsätt i butiken → fraktbolagets och tjänstens kod i Ongoing. */
  transporters: Record<string, { transporterCode: string; serviceCode: string }>;
  lastTest: { ok: boolean; at: string; message: string } | null;
}

const EMPTY: OngoingSettings = { provider: 'ongoing', baseUrl: '', username: '', password: '', goodsOwnerId: null, transporters: {}, lastTest: null };

export async function loadOngoing(db: Db): Promise<OngoingSettings> {
  const [wh] = await db.select().from(s.warehouses).where(eq(s.warehouses.id, DSV_WAREHOUSE));
  const v = (wh?.settings ?? {}) as Partial<OngoingSettings>;
  return { ...EMPTY, ...v, transporters: { ...(v.transporters ?? {}) } };
}

export async function saveOngoing(db: Db, v: OngoingSettings) {
  await db.update(s.warehouses).set({ settings: v as unknown as Record<string, unknown> }).where(eq(s.warehouses.id, DSV_WAREHOUSE));
}

/** "https://api.ongoingsystems.se/dsv/api/v1/" → "https://api.ongoingsystems.se/dsv". */
export function normalizeBaseUrl(input: string) {
  let u = input.trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  u = u.replace(/[?#].*$/, '').replace(/\/+$/, '');
  u = u.replace(/\/api\/v1$/i, '').replace(/\/service\.asmx$/i, '');
  return u;
}

/** Artikelnummer får inte innehålla ! % _ ^ \ i Ongoing. */
export const badArticleNumber = (sku: string) => !sku.trim() || /[!%_^\\]/.test(sku);

/** Anropar Ongoing (REST, /api/v1/...) med användare och lösenord (HTTP Basic). */
export async function ongoingRequest(cfg: Pick<OngoingSettings, 'baseUrl' | 'username' | 'password'>, path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}) {
  const url = `${normalizeBaseUrl(cfg.baseUrl)}/api/v1/${path.replace(/^\//, '')}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 15000);
  try {
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`,
        accept: 'application/json',
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

/** Testar uppgifterna genom att läsa varuägarens artiklar. Svarar med en begriplig text. */
export async function testOngoing(cfg: OngoingSettings): Promise<{ ok: boolean; message: string; articles?: number }> {
  if (!cfg.baseUrl || !cfg.username || !cfg.password || !cfg.goodsOwnerId) return { ok: false, message: 'Fyll i adress, användarnamn, lösenord och varuägar-ID först.' };
  try {
    const r = await ongoingRequest(cfg, `articles?goodsOwnerId=${cfg.goodsOwnerId}`);
    if (r.status === 401 || r.status === 403) return { ok: false, message: 'Fel användarnamn eller lösenord (eller så har kontot inte tillgång till API:t). Kontrollera uppgifterna med DSV.' };
    if (r.status === 404) return { ok: false, message: 'Adressen hittades inte. Kontrollera API-adressen från DSV (t.ex. https://api.ongoingsystems.se/namn).' };
    if (r.status === 400) return { ok: false, message: `Ongoing svarade att något är fel i frågan. Kontrollera varuägar-ID (${cfg.goodsOwnerId}).` };
    if (!r.ok) return { ok: false, message: `Ongoing svarade med fel ${r.status}. Försök igen om en stund, eller kontakta DSV.` };
    const articles = Array.isArray(r.data) ? r.data.length : undefined;
    return { ok: true, message: `Anslutningen fungerar.${articles !== undefined ? ` ${articles} artiklar finns hos DSV just nu.` : ''}`, articles };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    if (err.name === 'AbortError') return { ok: false, message: 'Ongoing svarade inte inom 15 sekunder. Kontrollera adressen, eller försök igen senare.' };
    if (err.cause?.code === 'ENOTFOUND') return { ok: false, message: 'Adressen finns inte. Kontrollera API-adressen från DSV.' };
    return { ok: false, message: `Kunde inte nå Ongoing: ${err.message}` };
  }
}

/** Är butiken redo att kopplas? Kontrollerar uppgifter, produkter och fraktsätt. */
export async function ongoingReadiness(db: Db, cfg: OngoingSettings) {
  const variants = await db
    .select({ id: s.variants.id, sku: s.variants.sku, gtin: s.variants.gtin, status: s.variants.status, product: s.productFamilies.name, productStatus: s.productFamilies.status })
    .from(s.variants)
    .innerJoin(s.productFamilies, eq(s.productFamilies.id, s.variants.familyId));
  const sold = variants.filter((v) => v.status !== 'not_offered' && v.productStatus !== 'archived');
  const count = new Map<string, number>();
  for (const v of sold) count.set(v.sku.trim().toLowerCase(), (count.get(v.sku.trim().toLowerCase()) ?? 0) + 1);
  const badSku = sold.filter((v) => badArticleNumber(v.sku)).map((v) => ({ id: v.id, sku: v.sku, product: v.product }));
  const dupSku = sold.filter((v) => (count.get(v.sku.trim().toLowerCase()) ?? 0) > 1).map((v) => ({ id: v.id, sku: v.sku, product: v.product }));
  const noEan = sold.filter((v) => !v.gtin?.trim()).map((v) => ({ id: v.id, sku: v.sku, product: v.product }));
  const methods = (await db.select().from(s.shippingMethods)).filter((m) => m.active);
  const shipping = methods.map((m) => ({ id: m.id, name: m.name, carrier: m.carrier ?? '', transporterCode: cfg.transporters[m.id]?.transporterCode ?? '', serviceCode: cfg.transporters[m.id]?.serviceCode ?? '' }));
  const credentials = Boolean(cfg.baseUrl && cfg.username && cfg.password && cfg.goodsOwnerId);
  const checks = [
    { key: 'credentials', ok: credentials, label: 'Uppgifter från DSV ifyllda', detail: credentials ? '' : 'Adress, användarnamn, lösenord och varuägar-ID.' },
    { key: 'test', ok: Boolean(cfg.lastTest?.ok), label: 'Anslutningen är testad', detail: cfg.lastTest ? cfg.lastTest.message : 'Tryck på Testa anslutningen.' },
    { key: 'sku', ok: !badSku.length && !dupSku.length, label: 'Artikelnummer som Ongoing godkänner', detail: badSku.length || dupSku.length ? `${badSku.length} med otillåtna tecken (! % _ ^ \\), ${dupSku.length} som finns två gånger.` : `${sold.length} varianter är klara.` },
    { key: 'ean', ok: !noEan.length, label: 'Streckkod (EAN) på alla varianter', detail: noEan.length ? `${noEan.length} saknar streckkod. Lagret skannar varorna, så det blir lättare med streckkod.` : 'Alla har streckkod.' },
    { key: 'shipping', ok: shipping.every((m) => m.carrier && m.transporterCode), label: 'Kod för fraktbolag på varje fraktsätt', detail: shipping.every((m) => m.carrier && m.transporterCode) ? 'Alla fraktsätt har kod.' : 'Koderna får du av DSV. Fyll i dem nedan.' },
  ];
  return { checks, ready: checks.every((c) => c.ok), variants: sold.length, badSku, dupSku, noEan, shipping };
}
