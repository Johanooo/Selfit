/**
 * Skickar mejl. Inställningarna ligger i miljövariabler (sätts i Hostinger), inte i databasen,
 * så att lösenordet aldrig hamnar i en backup:
 *
 *   SMTP_HOST   t.ex. smtp.hostinger.com
 *   SMTP_PORT   465 (standard) eller 587
 *   SMTP_USER   t.ex. order@selfit.se
 *   SMTP_PASS   lösenordet till mejlkontot
 *   MAIL_FROM   avsändaradress (standard: SMTP_USER)
 *
 * Saknas SMTP_HOST skickas inget, men det syns i orderns historik att mejlet inte gick iväg.
 */
import { randomBytes } from 'node:crypto';
import { smtpSend } from './smtp.ts';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  fromName?: string;
  replyTo?: string;
}

export function mailConfig() {
  const host = process.env.SMTP_HOST?.trim() ?? '';
  const user = process.env.SMTP_USER?.trim() ?? '';
  return {
    configured: Boolean(host),
    host,
    port: Number(process.env.SMTP_PORT ?? 465) || 465,
    user,
    pass: process.env.SMTP_PASS ?? '',
    from: (process.env.MAIL_FROM?.trim() || user).trim(),
  };
}

/** Text som kan ha å, ä, ö i rubriker skrivs som =?UTF-8?B?…?=. */
const encodeWord = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text).toString('base64')}?=`);
const base64Lines = (text: string) => (Buffer.from(text).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
const cleanHeader = (v: string) => v.replace(/[\r\n]+/g, ' ').trim();
export const isEmail = (v: string) => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(v);

export function buildMessage(from: string, m: MailMessage) {
  const boundary = `selfit-${randomBytes(12).toString('hex')}`;
  const domain = from.split('@')[1] ?? 'selfit.local';
  const headers = [
    `From: ${m.fromName ? `${encodeWord(cleanHeader(m.fromName))} ` : ''}<${from}>`,
    `To: <${m.to}>`,
    ...(m.replyTo && isEmail(m.replyTo) ? [`Reply-To: <${m.replyTo}>`] : []),
    `Subject: ${encodeWord(cleanHeader(m.subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  return [
    ...headers,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(m.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(m.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

export type MailResult = { status: 'sent'; response: string } | { status: 'skipped'; reason: string } | { status: 'failed'; error: string };

export async function sendMail(m: MailMessage): Promise<MailResult> {
  const cfg = mailConfig();
  if (!cfg.configured) return { status: 'skipped', reason: 'Mejl är inte inställt (SMTP_HOST saknas).' };
  if (!isEmail(m.to)) return { status: 'failed', error: 'Mottagarens e-postadress är ogiltig.' };
  if (!isEmail(cfg.from)) return { status: 'failed', error: 'Avsändaradressen (MAIL_FROM eller SMTP_USER) saknas eller är ogiltig.' };
  try {
    const r = await smtpSend({ host: cfg.host, port: cfg.port, user: cfg.user, pass: cfg.pass, clientName: cfg.from.split('@')[1] }, { from: cfg.from, to: [m.to] }, buildMessage(cfg.from, m));
    return { status: 'sent', response: r.response };
  } catch (e) {
    return { status: 'failed', error: e instanceof Error ? e.message : String(e) };
  }
}
