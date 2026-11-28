/**
 * Lösenordsskydd för testsajten (SITE_PASSWORD i Hostinger).
 * En egen inloggningssida i stället för webbläsarens Basic Auth-ruta, som inte fungerar i alla
 * webbläsare (t.ex. den inbyggda webbläsaren i Claude-appen). Inloggningen sparas i en kaka i 30 dagar.
 * Basic Auth fungerar fortfarande, så inget som redan använder det slutar fungera.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

const COOKIE = 'selfit_access';
export const LOGIN_PATH = '/_logga-in';

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const escape = (v: string) => v.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Bara adresser på den egna sajten (inte //annan-sajt.se). */
const safeNext = (v: unknown) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith(LOGIN_PATH) ? v : '/');

function page(next: string, error = '') {
  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Logga in – SELFIT test</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f2f7;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1a1a1a}
  form{width:min(360px,92vw);background:#fff;border-radius:16px;padding:32px;box-shadow:0 10px 40px rgba(0,0,0,.08);display:grid;gap:14px}
  h1{margin:0;font-size:22px} p{margin:0;color:#666;font-size:14px}
  label{display:grid;gap:6px;font-weight:600;font-size:14px}
  input{font:inherit;padding:10px 12px;border:1px solid #d6d1de;border-radius:10px}
  button{font:inherit;font-weight:700;padding:12px;border:0;border-radius:10px;background:#1a1a1a;color:#fff;cursor:pointer}
  .err{color:#b42318;font-weight:600}
</style></head><body>
<form method="post" action="${LOGIN_PATH}">
  <h1>SELFIT – testsajt</h1>
  <p>Sajten är inte öppen än. Logga in för att fortsätta.</p>
  ${error ? `<p class="err" role="alert">${escape(error)}</p>` : ''}
  <label>Användarnamn<input name="user" autocomplete="username" required autofocus></label>
  <label>Lösenord<input name="password" type="password" autocomplete="current-password" required></label>
  <input type="hidden" name="next" value="${escape(next)}">
  <button type="submit">Logga in</button>
</form></body></html>`;
}

export function siteLock(user: string, password: string): MiddlewareHandler {
  // Kakans värde går inte att räkna fram utan lösenordet. Byts lösenordet blir gamla kakor ogiltiga.
  const token = createHmac('sha256', password).update(`selfit-access:${user}`).digest('hex');
  const basicOk = (c: Context) => {
    const h = c.req.header('authorization') ?? '';
    if (!h.startsWith('Basic ')) return false;
    const [u, ...rest] = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':');
    return same(u, user) && same(rest.join(':'), password);
  };

  return async (c, next) => {
    c.header('X-Robots-Tag', 'noindex');
    if (c.req.path === LOGIN_PATH) {
      if (c.req.method === 'POST') {
        const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
        const goTo = safeNext(form.next);
        if (same(String(form.user ?? ''), user) && same(String(form.password ?? ''), password)) {
          const https = c.req.url.startsWith('https:') || c.req.header('x-forwarded-proto') === 'https';
          setCookie(c, COOKIE, token, { httpOnly: true, secure: https, sameSite: 'Lax', path: '/', maxAge: 30 * 24 * 3600 });
          return c.redirect(goTo, 303);
        }
        await new Promise((r) => setTimeout(r, 600)); // gör det långsamt att gissa lösenord
        return c.html(page(goTo, 'Fel användarnamn eller lösenord.'), 401);
      }
      return c.html(page(safeNext(c.req.query('next'))));
    }
    const cookie = getCookie(c, COOKIE);
    if ((cookie && same(cookie, token)) || basicOk(c)) return next();
    // Sidor får inloggningssidan, anrop till API:t ett kort svar.
    if (c.req.method === 'GET' && !c.req.path.startsWith('/api/') && (c.req.header('accept') ?? '').includes('text/html')) {
      return c.html(page(safeNext(c.req.path + (new URL(c.req.url).search || ''))), 401);
    }
    return c.text('Unauthorized', 401);
  };
}
