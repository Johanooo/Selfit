/**
 * Mejl till kunden: mallar (ändras i Admin → Inställningar → Mejl) och hur mejlet ser ut.
 * Samma kod används av servern när mejlet skickas och av förhandsvisningen i Admin.
 */

export type EmailKind = 'order_confirmation' | 'order_shipped' | 'order_cancelled' | 'order_returned';

export interface EmailTemplate {
  enabled: boolean;
  subject: string;
  heading: string;
  intro: string;
  outro: string;
}
export type EmailSettings = Record<EmailKind, EmailTemplate>;

export const EMAIL_KINDS: { kind: EmailKind; name: string; when: string }[] = [
  { kind: 'order_confirmation', name: 'Orderbekräftelse', when: 'Skickas när kunden har betalat.' },
  { kind: 'order_shipped', name: 'Ordern är skickad', when: 'Skickas när du markerar ordern som skickad. Med spårningslänk om du fyller i spårningsnummer.' },
  { kind: 'order_cancelled', name: 'Ordern är avbruten', when: 'Skickas när du avbryter en order. Visar hur mycket som betalas tillbaka.' },
  { kind: 'order_returned', name: 'Returen är mottagen', when: 'Skickas när du registrerar en retur på ordern. Visar varorna som kom tillbaka och hur mycket som betalas tillbaka.' },
];

export const PLACEHOLDERS: { key: string; label: string }[] = [
  { key: '{förnamn}', label: 'Kundens förnamn' },
  { key: '{ordernummer}', label: 'Ordernummer' },
  { key: '{butik}', label: 'Butikens namn' },
  { key: '{fraktbolag}', label: 'Fraktbolag (skickad)' },
  { key: '{belopp}', label: 'Belopp som betalas tillbaka (avbruten och retur)' },
];

export const defaultEmails: EmailSettings = {
  order_confirmation: {
    enabled: true,
    subject: 'Tack för din beställning! Order {ordernummer}',
    heading: 'Tack för din beställning, {förnamn}!',
    intro: 'Vi har tagit emot din order och börjar packa den. Du får ett nytt mejl när paketet är på väg.',
    outro: 'Har du frågor om din order? Svara bara på det här mejlet så hjälper vi dig.',
  },
  order_shipped: {
    enabled: true,
    subject: 'Din order {ordernummer} är på väg',
    heading: 'Nu är paketet på väg!',
    intro: 'Hej {förnamn}! Din order har lämnat vårt lager och är på väg till dig.',
    outro: 'Har du frågor om leveransen? Svara bara på det här mejlet.',
  },
  order_cancelled: {
    enabled: true,
    subject: 'Din order {ordernummer} är avbruten',
    heading: 'Din order är avbruten',
    intro: 'Hej {förnamn}! Vi har avbrutit din order {ordernummer}.',
    outro: 'Undrar du något? Svara bara på det här mejlet så hjälper vi dig.',
  },
  order_returned: {
    enabled: true,
    subject: 'Vi har tagit emot din retur (order {ordernummer})',
    heading: 'Tack, vi har tagit emot din retur',
    intro: 'Hej {förnamn}! Vi har tagit emot det du skickade tillbaka från order {ordernummer}.',
    outro: 'Undrar du något om returen? Svara bara på det här mejlet så hjälper vi dig.',
  },
};

export function normalizeEmails(v: unknown): EmailSettings {
  const src = (v && typeof v === 'object' ? v : {}) as Partial<Record<EmailKind, Partial<EmailTemplate>>>;
  const out = {} as EmailSettings;
  for (const { kind } of EMAIL_KINDS) out[kind] = { ...defaultEmails[kind], ...(src[kind] ?? {}) };
  return out;
}

export interface EmailOrder {
  number: string;
  firstName: string;
  name: string;
  email: string;
  createdAt: string;
  lines: { name: string; quantity: number; total: number }[];
  goods: number;
  discount: number;
  discountLabel: string | null;
  deposit: number;
  shipping: number;
  shippingMethod: string | null;
  vat: number;
  total: number;
  address: { name: string; street: string; postalCode: string; city: string } | null;
  carrier: string | null;
  trackingNumber: string | null;
  /** Belopp i kr som betalas tillbaka (avbruten order, eller den här returen). */
  refunded: number;
  /** Varorna som kom tillbaka (returmejlet). */
  returned?: { lines: { name: string; quantity: number; total: number }[] } | null;
}

export interface EmailContext {
  brand: string;
  /** Logga som PNG/JPG/WebP med full adress. SVG visas inte i alla mejlprogram, då skrivs namnet i stället. */
  logoUrl: string | null;
  storeUrl: string;
  orderUrl: string | null;
  company: { legalName: string; orgNr: string; address: string; email: string; phone: string };
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const kr = (v: number) => `${v.toLocaleString('sv-SE', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })} kr`;

export function trackingUrl(carrier: string | null, number: string | null) {
  if (!number) return null;
  const id = encodeURIComponent(number);
  const c = (carrier ?? '').toLowerCase();
  if (c.includes('postnord')) return `https://tracking.postnord.com/se/?id=${id}`;
  if (c.includes('dhl')) return `https://www.dhl.com/se-sv/home/tracking.html?tracking-id=${id}`;
  if (c.includes('budbee')) return `https://tracking.budbee.com/${id}`;
  if (c.includes('instabox') || c.includes('instabee')) return `https://track.instabee.com/${id}`;
  if (c.includes('bring')) return `https://tracking.bring.se/tracking/${id}`;
  if (c.includes('schenker')) return `https://www.dbschenker.com/app/tracking-public/?refNumber=${id}`;
  return null;
}

export function fill(text: string, o: EmailOrder, ctx: EmailContext) {
  return text
    .replaceAll('{förnamn}', o.firstName || o.name || 'där')
    .replaceAll('{namn}', o.name)
    .replaceAll('{ordernummer}', o.number)
    .replaceAll('{butik}', ctx.brand)
    .replaceAll('{fraktbolag}', o.carrier || 'fraktbolaget')
    .replaceAll('{spårningsnummer}', o.trackingNumber ?? '')
    .replaceAll('{belopp}', kr(o.refunded));
}

const ACCENT = '#4b2a6b';
const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px"><tr><td style="border-radius:8px;background:${ACCENT}"><a href="${esc(href)}" style="display:inline-block;padding:13px 24px;color:#ffffff;font-weight:700;font-size:15px;text-decoration:none;border-radius:8px">${esc(label)}</a></td></tr></table>`;
const paragraphs = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#333333">${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

export function renderEmail(kind: EmailKind, t: EmailTemplate, o: EmailOrder, ctx: EmailContext) {
  const subject = fill(t.subject, o, ctx);
  const heading = fill(t.heading, o, ctx);
  const intro = fill(t.intro, o, ctx);
  const outro = fill(t.outro, o, ctx);
  const track = kind === 'order_shipped' ? trackingUrl(o.carrier, o.trackingNumber) : null;
  const isReturn = kind === 'order_returned';
  const shownLines = isReturn ? (o.returned?.lines ?? []) : o.lines;
  const refundText = (v: number) => (v > 0 ? `Vi betalar tillbaka ${kr(v)}. Pengarna syns på ditt konto inom några bankdagar.` : 'Den här returen ger ingen återbetalning.');

  // ---- Texten för mejlprogram som inte visar HTML
  const textLines = [
    heading,
    '',
    intro,
    '',
    ...(kind === 'order_shipped' && o.trackingNumber ? [`Spårningsnummer: ${o.carrier ? `${o.carrier} ` : ''}${o.trackingNumber}`, ...(track ? [`Spåra paketet: ${track}`] : []), ''] : []),
    ...(kind === 'order_cancelled' ? [o.refunded > 0 ? `Vi betalar tillbaka ${kr(o.refunded)}. Pengarna syns på ditt konto inom några bankdagar.` : 'Ordern var inte betald, så inga pengar har dragits.', ''] : []),
    ...(isReturn ? [refundText(o.refunded), ''] : []),
    isReturn ? `Varor som kom tillbaka (order ${o.number})` : `Order ${o.number}`,
    ...shownLines.map((l) => `${l.quantity} × ${l.name}${isReturn ? '' : `  ${kr(l.total)}`}`),
    ...(isReturn
      ? [`Betalas tillbaka: ${kr(o.refunded)}`, '']
      : [
          ...(o.discount ? [`Rabatt${o.discountLabel ? ` (${o.discountLabel})` : ''}: −${kr(o.discount)}`] : []),
          ...(o.deposit ? [`Pant: ${kr(o.deposit)}`] : []),
          `Frakt${o.shippingMethod ? ` (${o.shippingMethod})` : ''}: ${o.shipping ? kr(o.shipping) : 'Fri frakt'}`,
          `Totalt: ${kr(o.total)} (varav moms ${kr(o.vat)})`,
          '',
          ...(o.address ? ['Leveransadress:', o.address.name, o.address.street, `${o.address.postalCode} ${o.address.city}`, ''] : []),
        ]),
    ...(ctx.orderUrl ? [`Se din order: ${ctx.orderUrl}`, ''] : []),
    outro,
    '',
    `${ctx.brand} · ${ctx.company.legalName}${ctx.company.orgNr ? ` · Org.nr ${ctx.company.orgNr}` : ''}`,
    [ctx.company.email, ctx.company.phone].filter(Boolean).join(' · '),
  ];
  const text = textLines.join('\n');

  // ---- HTML-mejlet (tabeller och stil direkt på elementen, så fungerar det i Outlook och Gmail)
  const row = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:6px 0;font-size:14px;color:${strong ? '#111111' : '#555555'};${strong ? 'font-weight:800;font-size:16px;' : ''}">${label}</td><td align="right" style="padding:6px 0;font-size:14px;color:#111111;${strong ? 'font-weight:800;font-size:16px;' : ''}">${value}</td></tr>`;
  const lines = shownLines
    .map(
      (l) =>
        `<tr><td style="padding:10px 0;border-bottom:1px solid #eeeeee;font-size:14px;color:#111111"><strong>${l.quantity} ×</strong> ${esc(l.name)}</td><td align="right" style="padding:10px 0;border-bottom:1px solid #eeeeee;font-size:14px;color:#111111;white-space:nowrap">${isReturn ? '' : kr(l.total)}</td></tr>`,
    )
    .join('');
  const box = (inner: string, bg = '#f6f4f9') => `<div style="margin:20px 0;padding:16px 18px;border-radius:10px;background:${bg};font-size:14px;line-height:1.5;color:#333333">${inner}</div>`;

  const special =
    kind === 'order_shipped'
      ? o.trackingNumber
        ? box(`<div style="color:#666666;font-size:12px;text-transform:uppercase;letter-spacing:.05em;font-weight:700">Spårningsnummer</div><div style="margin-top:4px;font-size:16px;font-weight:800;color:#111111">${esc(o.carrier ? `${o.carrier} ` : '')}${esc(o.trackingNumber)}</div>`) + (track ? button(track, 'Spåra paketet') : '')
        : ''
      : kind === 'order_cancelled'
        ? box(o.refunded > 0 ? `Vi betalar tillbaka <strong>${kr(o.refunded)}</strong>. Pengarna syns på ditt konto inom några bankdagar.` : 'Ordern var inte betald, så inga pengar har dragits.')
        : isReturn
          ? box(o.refunded > 0 ? `Vi betalar tillbaka <strong>${kr(o.refunded)}</strong>. Pengarna syns på ditt konto inom några bankdagar.` : 'Den här returen ger ingen återbetalning.')
          : ctx.orderUrl
          ? button(ctx.orderUrl, 'Visa din order')
          : '';

  const logo = ctx.logoUrl
    ? `<img src="${esc(ctx.logoUrl)}" alt="${esc(ctx.brand)}" width="140" style="display:block;width:140px;max-width:100%;height:auto;border:0">`
    : `<span style="font-size:24px;font-weight:900;letter-spacing:-.02em;color:#111111">${esc(ctx.brand)}</span>`;

  const html = `<!DOCTYPE html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f2f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden">${esc(intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2f7"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px">
<tr><td style="padding:0 8px 18px"><a href="${esc(ctx.storeUrl)}" style="text-decoration:none">${logo}</a></td></tr>
<tr><td style="background:#ffffff;border-radius:14px;padding:32px 28px">
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25;color:#111111">${esc(heading)}</h1>
${paragraphs(intro)}
${special}
<div style="margin-top:26px;font-size:12px;color:#666666;text-transform:uppercase;letter-spacing:.05em;font-weight:700">${isReturn ? `Varor som kom tillbaka · order ${esc(o.number)}` : `Order ${esc(o.number)}`}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;border-top:1px solid #eeeeee">${lines}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px">
${isReturn ? row('Betalas tillbaka', kr(o.refunded), true) : `${o.discount ? row(`Rabatt${o.discountLabel ? ` <span style="color:#888888">(${esc(o.discountLabel)})</span>` : ''}`, `−${kr(o.discount)}`) : ''}
${o.deposit ? row('Pant', kr(o.deposit)) : ''}
${row(`Frakt${o.shippingMethod ? ` <span style="color:#888888">(${esc(o.shippingMethod)})</span>` : ''}`, o.shipping ? kr(o.shipping) : 'Fri frakt')}
${row('Totalt', kr(o.total), true)}
<tr><td colspan="2" style="padding:0;font-size:12px;color:#888888">Varav moms ${kr(o.vat)}</td></tr>`}
</table>
${o.address && !isReturn ? `<div style="margin-top:24px;font-size:12px;color:#666666;text-transform:uppercase;letter-spacing:.05em;font-weight:700">Leveransadress</div><p style="margin:6px 0 0;font-size:14px;line-height:1.5;color:#333333">${esc(o.address.name)}<br>${esc(o.address.street)}<br>${esc(o.address.postalCode)} ${esc(o.address.city)}</p>` : ''}
<div style="margin-top:26px;padding-top:20px;border-top:1px solid #eeeeee">${paragraphs(outro)}</div>
</td></tr>
<tr><td style="padding:20px 8px;text-align:center;font-size:12px;line-height:1.6;color:#888888">
${esc(ctx.brand)} · ${esc(ctx.company.legalName)}${ctx.company.orgNr ? ` · Org.nr ${esc(ctx.company.orgNr)}` : ''}<br>
${[ctx.company.address, ctx.company.email, ctx.company.phone].filter(Boolean).map(esc).join(' · ')}
</td></tr>
</table></td></tr></table>
</body></html>`;

  return { subject, html, text };
}

/** Exempelorder för förhandsvisningen i Admin. */
export const sampleOrder: EmailOrder = {
  number: 'SF-261129-0042',
  firstName: 'Anna',
  name: 'Anna Svensson',
  email: 'anna@example.se',
  createdAt: new Date().toISOString(),
  lines: [
    { name: 'PWO+ Pre-workout · Blåbär · 12-pack', quantity: 2, total: 558 },
    { name: 'Shaker 600 ml · Svart', quantity: 1, total: 99 },
  ],
  goods: 657,
  discount: 65.7,
  discountLabel: 'VÄLKOMMEN10',
  deposit: 24,
  shipping: 0,
  shippingMethod: 'Ombud',
  vat: 77.05,
  total: 615.3,
  address: { name: 'Anna Svensson', street: 'Storgatan 1', postalCode: '702 10', city: 'Örebro' },
  carrier: 'PostNord',
  trackingNumber: '00370712345678901',
  refunded: 615.3,
  returned: { lines: [{ name: 'PWO+ Pre-workout · Blåbär · 12-pack', quantity: 1, total: 279 }] },
};
