/**
 * Roller och behörigheter i Admin. Delas av servern (som stoppar anrop) och Admin (som visar menyn).
 *
 * Superadmin: bara en (Johan). Allt, även användare, inställningar, backup och radera för gott.
 * Admin: den dagliga driften, men inte användare, inställningar, backup eller radera för gott.
 * Katalog: produkter (även priser), kategorier, varumärken, bilder, sidor och texter.
 * Kundservice: ordrar, returer och kunder.
 * Lager: lager, saldo, plock och pack.
 */

export type AdminRole = 'superadmin' | 'admin' | 'katalog' | 'kundservice' | 'lager';

export type Permission =
  | 'catalog' // produkter (även priser), kategorier, varumärken, produkttyper, bilder
  | 'marketing' // kampanjer och rabatter
  | 'content' // sidor, vanliga frågor, startsida, topprad, logga
  | 'orders' // ordrar, returer, kunder
  | 'stock' // lager, saldo, plock och pack
  | 'reports' // rapporter och ändringslogg
  | 'trash' // se papperskorgen och lägga tillbaka
  | 'purge' // radera för gott ur papperskorgen
  | 'settings' // företagsuppgifter, frakt, villkor, moms och pant, backup, mejlmallar, omdirigeringar
  | 'users'; // användare och roller

export const ROLES: Record<AdminRole, { name: string; description: string; permissions: Permission[] }> = {
  superadmin: {
    name: 'Superadmin',
    description: 'Allt, även användare, inställningar, backup och radera för gott.',
    permissions: ['catalog', 'marketing', 'content', 'orders', 'stock', 'reports', 'trash', 'purge', 'settings', 'users'],
  },
  admin: {
    name: 'Admin',
    description: 'Den dagliga driften: produkter, priser, kampanjer, rabatter, innehåll, ordrar och lager. Inte användare, inställningar, backup eller radera för gott.',
    permissions: ['catalog', 'marketing', 'content', 'orders', 'stock', 'reports', 'trash'],
  },
  katalog: {
    name: 'Katalog',
    description: 'Produkter (även priser), kategorier, varumärken, bilder, sidor och texter.',
    permissions: ['catalog', 'content'],
  },
  kundservice: {
    name: 'Kundservice',
    description: 'Ordrar, returer och kunder.',
    permissions: ['orders'],
  },
  lager: {
    name: 'Lager',
    description: 'Lager, saldo, plock och pack.',
    permissions: ['stock'],
  },
};

/** Roller som superadmin kan ge andra. Superadmin kan inte delas ut. */
export const ASSIGNABLE_ROLES: AdminRole[] = ['admin', 'katalog', 'kundservice', 'lager'];

export const isRole = (v: unknown): v is AdminRole => typeof v === 'string' && v in ROLES;
export const can = (role: AdminRole | null | undefined, p: Permission) => Boolean(role && ROLES[role]?.permissions.includes(p));

/** Vilken behörighet en sida i Admin kräver. null = alla som är inloggade (översikt, mitt konto). */
const ROUTES: [string, Permission][] = [
  ['/admin/order', 'orders'],
  ['/admin/manuella-order', 'orders'],
  ['/admin/returer', 'orders'],
  ['/admin/kunder', 'orders'],
  ['/admin/kampanjer', 'marketing'],
  ['/admin/rabatter', 'marketing'],
  ['/admin/produkter', 'catalog'],
  ['/admin/kategorier', 'catalog'],
  ['/admin/varumarken', 'catalog'],
  ['/admin/produkttyper', 'catalog'],
  ['/admin/media', 'catalog'],
  ['/admin/innehall', 'content'],
  ['/admin/saldo', 'stock'],
  ['/admin/inkop', 'stock'],
  ['/admin/inkopsordrar', 'stock'],
  ['/admin/inleveranser', 'stock'],
  ['/admin/partier', 'stock'],
  ['/admin/lager', 'settings'],
  ['/admin/flyttar', 'stock'],
  ['/admin/inventering', 'stock'],
  ['/admin/plock-pack', 'stock'],
  ['/admin/eget-lager', 'stock'],
  ['/admin/rapporter', 'reports'],
  ['/admin/andringslogg', 'reports'],
  ['/admin/papperskorg', 'trash'],
  ['/admin/installningar/roller', 'users'],
  ['/admin/installningar/logg', 'reports'],
  ['/admin/installningar', 'settings'],
  ['/admin/mejlmallar', 'settings'],
  ['/admin/omdirigeringar', 'settings'],
];

export function permissionForRoute(route: string): Permission | null {
  const r = route.replace(/\/$/, '');
  return ROUTES.find(([prefix]) => r === prefix || r.startsWith(`${prefix}/`))?.[1] ?? null;
}

/**
 * Vilken behörighet ett anrop till /api/admin/... kräver. Läsning av katalogen (produkter, varumärken,
 * kategorier, pant m.m.) får alla inloggade göra, eftersom flera sidor behöver välja produkter.
 * 'any' = alla inloggade. Okända adresser kräver superadmin (säkert standardval).
 */
export function permissionsForApi(method: string, path: string): Permission[] | 'any' {
  const p = path.replace(/^\/api/, '');
  const read = method === 'GET' || method === 'HEAD';
  const is = (prefix: string) => p === prefix || p.startsWith(`${prefix}/`);

  // Översikten skickar bara de delar som rollen får se.
  if (is('/admin/overview')) return 'any';
  if (is('/admin/users')) return ['users'];
  if (is('/admin/backup') || is('/admin/email')) return ['settings'];
  if (is('/admin/audit') || is('/admin/reports')) return ['reports'];
  if (is('/admin/trash')) return method === 'DELETE' ? ['purge'] : ['trash'];
  if (is('/admin/settings')) {
    const key = p.split('/')[3] ?? '';
    return ['home', 'navigation', 'branding'].includes(key) ? ['content'] : ['settings'];
  }
  if (is('/admin/tax') || is('/admin/deposits')) return read ? 'any' : ['settings'];
  if (is('/admin/redirects')) return ['settings'];
  if (is('/admin/integrations')) return ['settings'];
  if (is('/admin/order-alerts')) return read ? ['orders', 'settings'] : ['settings'];
  // Notisen om nya ordrar behövs även i lagret.
  if (is('/admin/orders/pulse')) return ['orders', 'stock'];
  if (is('/admin/return-photos')) return ['orders'];
  if (is('/admin/orders') || is('/admin/customers') || is('/admin/returns')) return ['orders'];
  if (is('/admin/stock-pick')) return ['stock', 'orders'];
  if (is('/admin/stock') || is('/admin/stock-receipts') || is('/admin/stock-batches') || is('/admin/warehouses')) return ['stock'];
  if (is('/admin/campaigns') || is('/admin/discounts') || is('/admin/discount-customers')) return read ? 'any' : ['marketing'];
  if (is('/admin/pages')) return read ? 'any' : ['content'];
  if (is('/admin/media')) return read ? 'any' : ['catalog', 'content'];
  if (is('/admin/products') || is('/admin/uploads') || is('/admin/brands') || is('/admin/taxonomy') || is('/admin/product-types') || is('/admin/categories')) return read ? 'any' : ['catalog'];
  return ['users'];
}
