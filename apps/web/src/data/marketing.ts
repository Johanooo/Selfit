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
