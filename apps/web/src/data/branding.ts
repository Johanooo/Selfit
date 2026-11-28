/**
 * Logga och favicon (Admin → Innehåll → Logga och favicon).
 * Servern bäddar in inställningen i sidan (#branding-data) och byter favicon i sidans HTML,
 * så att rätt logga syns direkt utan att sidan blinkar.
 */

export interface BrandingSettings {
  /** Loggans bild, t.ex. /images/selfit-logo.svg eller en uppladdad bild. */
  logo: string;
  /** Loggans bredd i sidhuvudet på dator, i pixlar (mindre på mobil). */
  logoWidth: number;
  /** Sidfoten är svart: "white" gör loggan vit, "original" visar den som den är. */
  footerLogo: 'white' | 'original';
  /** Ikonen i webbläsarfliken, t.ex. /favicon.svg eller en uppladdad bild. */
  favicon: string;
}

export const DEFAULT_LOGO = '/images/selfit-logo.svg';
export const DEFAULT_FAVICON = '/favicon.svg';

export const defaultBranding: BrandingSettings = {
  logo: DEFAULT_LOGO,
  logoWidth: 136,
  footerLogo: 'white',
  favicon: DEFAULT_FAVICON,
};

export function normalizeBranding(v: unknown): BrandingSettings {
  const b = { ...defaultBranding, ...((v ?? {}) as Partial<BrandingSettings>) };
  return {
    logo: b.logo || DEFAULT_LOGO,
    logoWidth: Math.min(240, Math.max(80, Math.round(Number(b.logoWidth) || defaultBranding.logoWidth))),
    footerLogo: b.footerLogo === 'original' ? 'original' : 'white',
    favicon: b.favicon || DEFAULT_FAVICON,
  };
}

/** Filtyp för <link rel="icon">. */
export function iconType(src: string) {
  const ext = src.split('?')[0].split('.').pop()?.toLowerCase();
  return ext === 'svg' ? 'image/svg+xml' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'ico' ? 'image/x-icon' : 'image/jpeg';
}

let current: BrandingSettings = defaultBranding;
export function replaceBranding(v: unknown) {
  current = normalizeBranding(v);
}
export const branding = () => current;
