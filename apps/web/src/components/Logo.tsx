import type { CSSProperties } from 'react';
import { Link } from 'wouter';
import { branding } from '@/data/branding';
import { useSettings } from '@/state/settings';

/** Loggan från Admin → Innehåll → Logga och favicon. footer = den svarta sidfoten. */
export function Logo({ footer = false }: { footer?: boolean }) {
  const b = branding();
  const brand = useSettings().company.brand || 'SELFIT';
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const src = b.logo.startsWith('/') ? `${base}${b.logo}` : b.logo;
  // Bredden på dator, och lite mindre på små skärmar (samma förhållande som tidigare: 6,5–8,5 rem).
  const style = { width: `clamp(${Math.round(b.logoWidth * 0.76)}px, 9vw, ${b.logoWidth}px)` } as CSSProperties;
  return (
    <Link href="/" className="logo" style={style} aria-label={`${brand}, till startsidan`} data-testid="link-logo">
      <img className={`logo-mark${footer && b.footerLogo === 'original' ? ' logo-mark--original' : ''}`} src={src} alt="" />
    </Link>
  );
}
