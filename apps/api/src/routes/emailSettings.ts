/**
 * Admin → Inställningar → Mejl: mallarna, om mejl är inställt, förhandsvisning och testmejl.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { EMAIL_KINDS, renderEmail, sampleOrder, type EmailKind } from '../../../web/src/data/emails.ts';
import type { Db } from '../db/client.ts';
import * as s from '../db/schema.ts';
import { logChange } from '../lib/audit.ts';
import { isEmail, mailConfig, sendMail } from '../lib/mail.ts';
import { emailContext, loadEmailSettings, originFrom } from '../lib/orderEmails.ts';

const kinds = EMAIL_KINDS.map((k) => k.kind) as [EmailKind, ...EmailKind[]];
const template = z.object({
  enabled: z.boolean(),
  subject: z.string().trim().min(1, 'Skriv en ämnesrad.').max(200),
  heading: z.string().trim().min(1, 'Skriv en rubrik.').max(200),
  intro: z.string().trim().max(2000),
  outro: z.string().trim().max(2000),
});
const templates = z.object(Object.fromEntries(kinds.map((k) => [k, template])) as Record<EmailKind, typeof template>);

export function emailSettingsRoutes(db: Db) {
  const app = new Hono();

  const status = () => {
    const cfg = mailConfig();
    return { configured: cfg.configured, host: cfg.host, port: cfg.port, from: cfg.from, user: cfg.user, hasPassword: Boolean(cfg.pass) };
  };

  app.get('/admin/email', async (c) => c.json({ status: status(), templates: await loadEmailSettings(db), kinds: EMAIL_KINDS }));

  app.put('/admin/email/templates', async (c) => {
    const parsed = templates.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const before = await loadEmailSettings(db);
    const now = new Date().toISOString();
    await db
      .insert(s.siteSettings)
      .values({ key: 'emails', value: parsed.data, updatedAt: now })
      .onConflictDoUpdate({ target: s.siteSettings.key, set: { value: parsed.data, updatedAt: now } });
    const changed = EMAIL_KINDS.filter((k) => JSON.stringify(before[k.kind]) !== JSON.stringify(parsed.data[k.kind]));
    if (changed.length) await logChange(db, { action: 'Inställning ändrad', object: 'Mejl till kunden', details: changed.map((k) => ({ field: k.name, from: 'tidigare version', to: 'ny version' })) });
    return c.json({ templates: parsed.data });
  });

  /** Visar hur mejlet ser ut med en exempelorder (även för ändringar som inte är sparade). */
  app.post('/admin/email/preview', async (c) => {
    const body = z.object({ kind: z.enum(kinds), template }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? 'Kontrollera fälten.' }, 400);
    const origin = originFrom(c);
    const ctx = await emailContext(db, origin, `${origin}/orderbekraftelse?order=${sampleOrder.number}&t=exempel`);
    const m = renderEmail(body.data.kind, body.data.template, sampleOrder, ctx);
    return c.json({ subject: m.subject, html: m.html });
  });

  /** Skickar ett testmejl med exempelordern, så att man ser att inställningarna fungerar. */
  app.post('/admin/email/test', async (c) => {
    const body = z.object({ to: z.string().trim(), kind: z.enum(kinds).default('order_confirmation') }).safeParse(await c.req.json().catch(() => null));
    if (!body.success || !isEmail(body.data.to)) return c.json({ error: 'Skriv en giltig e-postadress.' }, 400);
    if (!mailConfig().configured) return c.json({ error: 'Mejl är inte inställt än. Lägg in SMTP-uppgifterna i Hostinger först.' }, 409);
    const origin = originFrom(c);
    const ctx = await emailContext(db, origin, `${origin}/`);
    const t = (await loadEmailSettings(db))[body.data.kind];
    const m = renderEmail(body.data.kind, t, sampleOrder, ctx);
    const r = await sendMail({ to: body.data.to, subject: `[Test] ${m.subject}`, html: m.html, text: m.text, fromName: ctx.brand, replyTo: ctx.replyTo });
    if (r.status !== 'sent') return c.json({ error: r.status === 'failed' ? r.error : r.reason }, 502);
    return c.json({ ok: true });
  });

  return app;
}
