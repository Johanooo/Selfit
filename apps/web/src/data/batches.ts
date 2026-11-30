/**
 * Partier och bäst före: gemensamma regler för Admin och API:t.
 * Datum skrivs som YYYY-MM-DD och jämförs i svensk tid.
 */

/** Varna när ett parti går ut inom så här många dagar. */
export const SHORT_DATED_DAYS = 60;

/** Dagens datum i Sverige, t.ex. "2026-11-30". */
export const swedishToday = (now = new Date()) => now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });

/** Antal dagar från i dag till datumet (negativt = redan passerat). */
export function daysUntil(date: string, today = swedishToday()) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export type BatchState = 'ok' | 'short' | 'expired' | 'empty' | 'discarded';

export const BATCH_STATE_LABEL: Record<BatchState, string> = {
  ok: 'Säljbart',
  short: 'Går snart ut',
  expired: 'Utgånget',
  empty: 'Slut',
  discarded: 'Kasserat',
};

export function batchState(b: { quantity: number; status: string; bestBefore: string | null }, today = swedishToday()): BatchState {
  if (b.status === 'discarded') return 'discarded';
  if (b.quantity <= 0) return 'empty';
  if (!b.bestBefore) return 'ok';
  const days = daysUntil(b.bestBefore, today);
  if (days < 0) return 'expired';
  return days <= SHORT_DATED_DAYS ? 'short' : 'ok';
}

/** Giltigt datum i formen YYYY-MM-DD. */
export const isIsoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
