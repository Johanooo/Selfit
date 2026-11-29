/**
 * Inloggning och användare i Admin.
 * - Första gången: skapa superadmin-kontot (kräver sajtens lösenord eller ADMIN_SETUP_TOKEN).
 * - Logga in och ut, mitt konto (byt namn och lösenord).
 * - Superadmin: skapa användare, byta roll, stänga av, återställa lösenord, ta bort.
 */
import { randomBytes } from 'node:crypto';
import { asc, count, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { ASSIGNABLE_ROLES, ROLES, type AdminRole } from '../../../web/src/data/adminRoles.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import {
  clearAttempts,
  currentActor,
  currentUser,
  endAllSessions,
  endSession,
  failedAttempt,
  hashPassword,
  passwordProblem,
  SESSION_COOKIE,
  startSession,
  temporaryPassword,
  tooManyAttempts,
  verifyPassword,
} from '../lib/adminAuth.ts';

const email = z.string().trim().toLowerCase().email('Ange en giltig e-postadress.').max(200);
const name = z.string().trim().min(1, 'Ange ett namn.').max(80);

const publicUser = (u: typeof s.adminUsers.$inferSelect) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  roleName: ROLES[u.role as AdminRole]?.name ?? u.role,
  active: u.active,
  mustChangePassword: u.mustChangePassword,
  lastLoginAt: u.lastLoginAt,
  createdAt: u.createdAt,
});

/** Koden som krävs för att skapa första superadmin. null = får inte skapas här (sätt ADMIN_SETUP_TOKEN). */
function setupSecret() {
  if (process.env.ADMIN_SETUP_TOKEN) return process.env.ADMIN_SETUP_TOKEN;
  if (process.env.SITE_PASSWORD) return process.env.SITE_PASSWORD;
  return process.env.NODE_ENV === 'production' ? null : '';
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function adminUserRoutes(db: Db) {
  const app = new Hono();
  const userCount = async () => Number((await db.select({ n: count() }).from(s.adminUsers))[0]?.n ?? 0);
  const byId = async (id: string) => (await db.select().from(s.adminUsers).where(eq(s.adminUsers.id, id)))[0];

  app.get('/admin/setup-status', async (c) => {
    const needsSetup = (await userCount()) === 0;
    const secret = setupSecret();
    return c.json({ needsSetup, setupAllowed: secret !== null, needsCode: Boolean(secret) });
  });

  /** Skapar första superadmin. Går bara när det inte finns några användare alls. */
  app.post('/admin/setup', async (c) => {
    if ((await userCount()) > 0) return c.json({ error: 'Det finns redan en superadmin. Logga in i stället.' }, 409);
    const secret = setupSecret();
    if (secret === null) return c.json({ error: 'Lägg till miljövariabeln ADMIN_SETUP_TOKEN i Hostinger för att skapa första kontot.' }, 403);
    const body = z.object({ name, email, password: z.string(), code: z.string().default('') }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const key = `setup:${c.req.header('x-forwarded-for') ?? 'local'}`;
    if (tooManyAttempts(key)) return c.json({ error: 'För många försök. Vänta 15 minuter.' }, 429);
    if (secret && body.data.code !== secret) {
      failedAttempt(key);
      await wait(600);
      return c.json({ error: 'Fel lösenord för sajten.' }, 403);
    }
    const problem = passwordProblem(body.data.password);
    if (problem) return c.json({ error: problem }, 400);
    const id = `au_${randomBytes(6).toString('hex')}`;
    await db.insert(s.adminUsers).values({ id, email: body.data.email, name: body.data.name, role: 'superadmin', passwordHash: await hashPassword(body.data.password) });
    clearAttempts(key);
    await logChange(db, { action: 'Superadmin skapad', object: `Användare: ${body.data.name}`, actor: body.data.name });
    await startSession(db, c, id);
    return c.json({ user: publicUser((await byId(id))!) });
  });

  app.post('/admin/login', async (c) => {
    const body = z.object({ email: z.string().trim().toLowerCase(), password: z.string() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'Fyll i e-post och lösenord.' }, 400);
    const key = `login:${body.data.email}`;
    if (tooManyAttempts(key)) return c.json({ error: 'För många felaktiga försök. Vänta 15 minuter och försök igen.' }, 429);
    const [u] = await db.select().from(s.adminUsers).where(eq(s.adminUsers.email, body.data.email));
    const ok = u ? await verifyPassword(body.data.password, u.passwordHash) : (await hashPassword('x'), false); // samma tid oavsett
    if (!u || !ok) {
      failedAttempt(key);
      await wait(600);
      return c.json({ error: 'Fel e-post eller lösenord.' }, 401);
    }
    if (!u.active) return c.json({ error: 'Kontot är avstängt. Kontakta en superadmin.' }, 403);
    clearAttempts(key);
    await startSession(db, c, u.id);
    return c.json({ user: publicUser(u) });
  });

  app.post('/admin/logout', async (c) => {
    await endSession(db, c);
    return c.json({ ok: true });
  });

  /** Vem är inloggad? Används av Admin när sidan öppnas. */
  app.get('/admin/me', async (c) => {
    const u = await currentUser(db, c);
    if (!u) return c.json({ user: null, needsSetup: (await userCount()) === 0 }, 401);
    const full = await byId(u.id);
    return c.json({ user: publicUser(full!), permissions: ROLES[u.role as AdminRole].permissions });
  });

  /** Mitt konto: byt namn eller lösenord. Nuvarande lösenord krävs för att byta lösenord. */
  app.put('/admin/account', async (c) => {
    const me = currentActor();
    const u = me ? await byId(me.id) : undefined;
    if (!u) return c.json({ error: 'Du är inte inloggad.' }, 401);
    const body = z.object({ name: name.optional(), currentPassword: z.string().optional(), newPassword: z.string().optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const patch: Partial<typeof s.adminUsers.$inferInsert> = {};
    if (body.data.name && body.data.name !== u.name) patch.name = body.data.name;
    if (body.data.newPassword !== undefined) {
      if (!body.data.currentPassword || !(await verifyPassword(body.data.currentPassword, u.passwordHash))) {
        await wait(400);
        return c.json({ error: 'Nuvarande lösenord stämmer inte.' }, 403);
      }
      const problem = passwordProblem(body.data.newPassword);
      if (problem) return c.json({ error: problem }, 400);
      if (await verifyPassword(body.data.newPassword, u.passwordHash)) return c.json({ error: 'Välj ett nytt lösenord, inte samma som förut.' }, 400);
      patch.passwordHash = await hashPassword(body.data.newPassword);
      patch.mustChangePassword = false;
    }
    if (!Object.keys(patch).length) return c.json({ user: publicUser(u) });
    await db.update(s.adminUsers).set(patch).where(eq(s.adminUsers.id, u.id));
    // Nytt lösenord: logga ut alla andra inloggningar (t.ex. en dator någon annan använt).
    if (patch.passwordHash) await endAllSessions(db, u.id, getCookie(c, SESSION_COOKIE));
    await logChange(db, { action: patch.passwordHash ? 'Lösenord bytt' : 'Konto ändrat', object: `Användare: ${patch.name ?? u.name}` });
    return c.json({ user: publicUser((await byId(u.id))!) });
  });

  // ---------------------------------------------------------------- Användare (bara superadmin)

  app.get('/admin/users', async (c) => {
    const rows = await db.select().from(s.adminUsers).orderBy(asc(s.adminUsers.createdAt));
    return c.json({ users: rows.map(publicUser), roles: Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [k, { name: v.name, description: v.description }])), assignable: ASSIGNABLE_ROLES });
  });

  app.post('/admin/users', async (c) => {
    const body = z.object({ name, email, role: z.enum(ASSIGNABLE_ROLES as [AdminRole, ...AdminRole[]], { message: 'Välj en roll.' }) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const [taken] = await db.select({ id: s.adminUsers.id }).from(s.adminUsers).where(eq(s.adminUsers.email, body.data.email));
    if (taken) return c.json({ error: `${body.data.email} har redan ett konto.` }, 409);
    const password = temporaryPassword();
    const id = `au_${randomBytes(6).toString('hex')}`;
    await db.insert(s.adminUsers).values({ id, ...body.data, passwordHash: await hashPassword(password), mustChangePassword: true });
    await logChange(db, { action: 'Användare skapad', object: `Användare: ${body.data.name}`, details: [{ field: 'Roll', from: '', to: ROLES[body.data.role].name }] });
    // Det tillfälliga lösenordet visas en enda gång, för superadmin att lämna över.
    return c.json({ user: publicUser((await byId(id))!), temporaryPassword: password });
  });

  app.put('/admin/users/:id', async (c) => {
    const u = await byId(c.req.param('id'));
    if (!u) return c.json({ error: 'Användaren finns inte.' }, 404);
    if (u.role === 'superadmin') return c.json({ error: 'Superadmin kan inte ändras här. Ändra ditt eget konto under Mitt konto.' }, 403);
    const body = z
      .object({ name: name.optional(), role: z.enum(ASSIGNABLE_ROLES as [AdminRole, ...AdminRole[]]).optional(), active: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    await db.update(s.adminUsers).set(body.data).where(eq(s.adminUsers.id, u.id));
    // Avstängd eller ny roll: logga ut överallt, så att ändringen gäller direkt.
    if (body.data.active === false || (body.data.role && body.data.role !== u.role)) await endAllSessions(db, u.id);
    const details = [
      body.data.name && body.data.name !== u.name ? { field: 'Namn', from: u.name, to: body.data.name } : null,
      body.data.role && body.data.role !== u.role ? { field: 'Roll', from: ROLES[u.role as AdminRole].name, to: ROLES[body.data.role].name } : null,
      body.data.active !== undefined && body.data.active !== u.active ? { field: 'Status', from: u.active ? 'Aktiv' : 'Avstängd', to: body.data.active ? 'Aktiv' : 'Avstängd' } : null,
    ].filter((d): d is { field: string; from: string; to: string } => d !== null);
    if (details.length) await logChange(db, { action: 'Användare ändrad', object: `Användare: ${body.data.name ?? u.name}`, details });
    return c.json({ user: publicUser((await byId(u.id))!) });
  });

  /** Nytt tillfälligt lösenord (när någon glömt sitt). Visas en gång. */
  app.post('/admin/users/:id/reset-password', async (c) => {
    const u = await byId(c.req.param('id'));
    if (!u) return c.json({ error: 'Användaren finns inte.' }, 404);
    if (u.role === 'superadmin') return c.json({ error: 'Superadmin byter sitt lösenord under Mitt konto.' }, 403);
    const password = temporaryPassword();
    await db.update(s.adminUsers).set({ passwordHash: await hashPassword(password), mustChangePassword: true }).where(eq(s.adminUsers.id, u.id));
    await endAllSessions(db, u.id);
    await logChange(db, { action: 'Lösenord återställt', object: `Användare: ${u.name}` });
    return c.json({ temporaryPassword: password });
  });

  app.delete('/admin/users/:id', async (c) => {
    const u = await byId(c.req.param('id'));
    if (!u) return c.json({ error: 'Användaren finns inte.' }, 404);
    if (u.role === 'superadmin') return c.json({ error: 'Superadmin kan inte tas bort.' }, 403);
    await endAllSessions(db, u.id);
    await db.delete(s.adminUsers).where(eq(s.adminUsers.id, u.id));
    await logChange(db, { action: 'Användare borttagen', object: `Användare: ${u.name}` });
    return c.json({ ok: true });
  });

  return app;
}
