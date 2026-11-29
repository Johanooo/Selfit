/**
 * Inloggning till Admin: lösenord, inloggningskakor och behörighetskontroll för /api/admin/*.
 * Vem som är inloggad sparas för anropet (AsyncLocalStorage), så att ändringsloggen kan visa namnet.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { can, isRole, permissionsForApi, type AdminRole } from '../../../web/src/data/adminRoles.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;

export const SESSION_COOKIE = 'selfit_admin';
const SESSION_DAYS = 14;
const PARAMS = { N: 16384, r: 8, p: 1 };

// ---------------------------------------------------------------- Lösenord

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Krav på lösenord. Returnerar ett felmeddelande eller null. */
export function passwordProblem(password: string) {
  if (password.length < 10) return 'Lösenordet måste vara minst 10 tecken.';
  if (password.length > 200) return 'Lösenordet är för långt.';
  if (/^(.)\1+$/.test(password)) return 'Välj ett lösenord som inte bara är samma tecken.';
  return null;
}

/** Tillfälligt lösenord som superadmin ger en ny användare (lätt att skriva av, inga 0/O eller 1/l). */
export function temporaryPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  const s = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

// ---------------------------------------------------------------- Inloggningar

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const isHttps = (c: Context) => c.req.url.startsWith('https:') || c.req.header('x-forwarded-proto') === 'https';

export async function startSession(db: Db, c: Context, userId: string) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.insert(s.adminSessions).values({
    id: tokenHash(token),
    userId,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 864e5).toISOString(),
    lastSeenAt: now.toISOString(),
    userAgent: (c.req.header('user-agent') ?? '').slice(0, 200),
  });
  await db.update(s.adminUsers).set({ lastLoginAt: now.toISOString() }).where(eq(s.adminUsers.id, userId));
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: isHttps(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 24 * 3600 });
}

export async function endSession(db: Db, c: Context) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await db.delete(s.adminSessions).where(eq(s.adminSessions.id, tokenHash(token)));
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Loggar ut användaren överallt (t.ex. när lösenordet byts eller kontot stängs av). */
export async function endAllSessions(db: Db, userId: string, exceptToken?: string) {
  const rows = await db.select({ id: s.adminSessions.id }).from(s.adminSessions).where(eq(s.adminSessions.userId, userId));
  const keep = exceptToken ? tokenHash(exceptToken) : '';
  for (const r of rows) if (r.id !== keep) await db.delete(s.adminSessions).where(eq(s.adminSessions.id, r.id));
}

export type AdminUser = Omit<typeof s.adminUsers.$inferSelect, 'passwordHash'>;

export async function currentUser(db: Db, c: Context): Promise<AdminUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const now = new Date().toISOString();
  const [row] = await db
    .select({ u: s.adminUsers, sessionId: s.adminSessions.id, lastSeen: s.adminSessions.lastSeenAt })
    .from(s.adminSessions)
    .innerJoin(s.adminUsers, eq(s.adminUsers.id, s.adminSessions.userId))
    .where(and(eq(s.adminSessions.id, tokenHash(token)), gt(s.adminSessions.expiresAt, now)));
  if (!row || !row.u.active || !isRole(row.u.role)) return null;
  // Uppdatera "senast sedd" högst en gång i minuten.
  if (Date.parse(now) - Date.parse(row.lastSeen) > 60_000) await db.update(s.adminSessions).set({ lastSeenAt: now }).where(eq(s.adminSessions.id, row.sessionId));
  const { passwordHash: _hash, ...user } = row.u;
  return user;
}

export async function removeExpiredSessions(db: Db) {
  await db.delete(s.adminSessions).where(lt(s.adminSessions.expiresAt, new Date().toISOString()));
}

// ---------------------------------------------------------------- Vem gör vad (för ändringsloggen)

const actorStore = new AsyncLocalStorage<{ id: string; name: string; role: AdminRole }>();
export const currentActor = () => actorStore.getStore();

// ---------------------------------------------------------------- För många felaktiga försök

const attempts = new Map<string, { n: number; until: number; first: number }>();
const WINDOW = 15 * 60_000;
export function tooManyAttempts(key: string) {
  const a = attempts.get(key);
  return Boolean(a && a.n >= 5 && Date.now() - a.first < WINDOW);
}
export function failedAttempt(key: string) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.first > WINDOW) attempts.set(key, { n: 1, first: now, until: 0 });
  else a.n++;
}
export const clearAttempts = (key: string) => attempts.delete(key);

// ---------------------------------------------------------------- Kontroll av /api/admin/*

/** Adresser som inte kräver inloggning (själva inloggningen). */
const OPEN = ['/api/admin/login', '/api/admin/logout', '/api/admin/setup', '/api/admin/setup-status', '/api/admin/me'];

export function requireAdmin(db: Db): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if (OPEN.includes(path)) return next();
    // Ändringar måste komma från vår egen sida (skydd mot att en annan webbplats skickar anrop).
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin) {
        // Jämför med adressen webbläsaren använde (Host / X-Forwarded-Host bakom Hostingers proxy).
        const hosts = [c.req.header('x-forwarded-host'), c.req.header('host'), new URL(c.req.url).host].filter(Boolean);
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* ogiltig origin */
        }
        if (!hosts.includes(originHost)) return c.json({ error: 'Otillåten begäran.' }, 403);
      }
    }
    const user = await currentUser(db, c);
    if (!user) return c.json({ error: 'Du är inte inloggad. Logga in igen.', loggedOut: true }, 401);
    const role = user.role as AdminRole;
    // Ett tillfälligt lösenord måste bytas innan något annat går att göra.
    if (user.mustChangePassword && path !== '/api/admin/account') return c.json({ error: 'Byt ditt tillfälliga lösenord först.', mustChangePassword: true }, 403);
    const need = permissionsForApi(c.req.method, path);
    if (need !== 'any' && path !== '/api/admin/account' && !need.some((p) => can(role, p))) {
      return c.json({ error: 'Du har inte behörighet att göra det här. Fråga en superadmin.' }, 403);
    }
    return actorStore.run({ id: user.id, name: user.name, role }, () => next());
  };
}
