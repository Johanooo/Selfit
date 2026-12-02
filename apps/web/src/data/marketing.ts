/**
 * SEO, sociala medier och spårning (Admin → Inställningar → SEO och sociala medier).
 * Servern använder detta för titel, beskrivning och delningsbild i sidans HTML.
 * Google Analytics och Meta Pixel laddas bara när kunden har godkänt cookies för statistik respektive marknadsföring.
 */

export interface MarketingSettings {
  /** Titel för startsidan och standard för sidor utan egen titel. */
  seoTitle: string;
  /** Beskrivning för startsidan och standard för sidor utan egen beskrivning (högst ca 160 tecken visas i Google). */
  seoDescription: string;
  /** Bild som visas när någon delar startsidan (eller en sida utan egen bild). Helst 1200×630 px. */
  shareImage: string;
  social: { instagram: string; facebook: string; tiktok: string; youtube: string };
  /** Koden från Google Search Console (meta-taggen "google-site-verification"). */
  googleVerification: string;
  /** Mät-ID från Google Analytics 4, t.ex. G-ABC123XYZ. */
  googleAnalyticsId: string;
  /** Pixel-ID från Meta (Facebook/Instagram), bara siffror. */
  metaPixelId: string;
}

export const SOCIAL_NETWORKS = [
  { key: 'instagram', label: 'Instagram', host: 'instagram.com', example: 'https://www.instagram.com/ert-namn/' },
  { key: 'facebook', label: 'Facebook', host: 'facebook.com', example: 'https://www.facebook.com/ert-namn' },
  { key: 'tiktok', label: 'TikTok', host: 'tiktok.com', example: 'https://www.tiktok.com/@ert-namn' },
  { key: 'youtube', label: 'YouTube', host: 'youtube.com', example: 'https://www.youtube.com/@ert-namn' },
] as const;

export const defaultMarketing: MarketingSettings = {
  seoTitle: 'SELFIT – Träning, hälsa & välmående',
  seoDescription: 'Träning, hälsa och kroppsvård från SELFIT. Tydliga priser, snabb leverans och kundtjänst som svarar.',
  shareImage: '/images/hero.webp',
  social: { instagram: '', facebook: '', tiktok: '', youtube: '' },
  googleVerification: '',
  googleAnalyticsId: '',
  metaPixelId: '',
};

/** Klistrar man in hela meta-taggen från Search Console plockas koden ut. */
export function cleanVerification(v: string) {
  const m = v.match(/content=["']([^"']+)["']/i);
  return (m ? m[1] : v).trim();
}
/** Klistrar man in hela Google-koden plockas G-…-ID:t ut. */
export function cleanGaId(v: string) {
  const m = v.toUpperCase().match(/G-[A-Z0-9]{4,15}/);
  return m ? m[0] : v.trim().toUpperCase();
}
/** Klistrar man in hela Meta-koden plockas pixel-ID:t ut. */
export function cleanPixelId(v: string) {
  const m = v.match(/fbq\(\s*['"]init['"]\s*,\s*['"](\d{8,20})['"]/) ?? v.match(/\b(\d{8,20})\b/);
  return m ? m[1] : v.trim();
}

export function normalizeMarketing(v: unknown): MarketingSettings {
  const m = (v ?? {}) as Partial<MarketingSettings>;
  return {
    ...defaultMarketing,
    ...m,
    social: { ...defaultMarketing.social, ...(m.social ?? {}) },
  };
}

/** Enkla ikoner för sociala medier (egna SVG, inga extra paket). */
export const SOCIAL_ICONS: Record<string, string> = {
  instagram: 'M12 2.2c3.2 0 3.6 0 4.8.1 3.3.1 4.8 1.7 4.9 4.9.1 1.3.1 1.6.1 4.8s0 3.6-.1 4.8c-.1 3.2-1.7 4.8-4.9 4.9-1.3.1-1.6.1-4.8.1s-3.6 0-4.8-.1c-3.3-.1-4.8-1.7-4.9-4.9C2.2 15.6 2.2 15.2 2.2 12s0-3.6.1-4.8C2.4 3.9 3.9 2.4 7.2 2.3 8.4 2.2 8.8 2.2 12 2.2zm0 4.7a5.1 5.1 0 1 0 0 10.2 5.1 5.1 0 0 0 0-10.2zm0 8.4a3.3 3.3 0 1 1 0-6.6 3.3 3.3 0 0 1 0 6.6zm5.3-9.8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z',
  facebook: 'M13.5 21.9v-7.8h2.6l.4-3h-3V9.2c0-.9.3-1.5 1.6-1.5h1.6V5c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6v7.8C5.7 21.2 2 17 2 12 2 6.5 6.5 2 12 2s10 4.5 10 10c0 5-3.7 9.2-8.5 9.9z',
  tiktok: 'M16.6 2h-3.3v13.4a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9.2a6.2 6.2 0 1 0 5.3 6.2V8.6a7.9 7.9 0 0 0 4.4 1.4V6.7a4.6 4.6 0 0 1-4.4-4.7z',
  youtube: 'M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4a2.5 2.5 0 0 0-1.8 1.8C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8c1.6.4 7.8.4 7.8.4s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8zM10 15V9l5.2 3L10 15z',
};
