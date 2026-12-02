import { useEffect } from 'react';
import { useLocation } from 'wouter';
import { loadGoogleAnalytics, loadMetaPixel, trackPageView } from '@/lib/analytics';
import { useCookies } from '@/state/cookies';
import { useSettings } from '@/state/settings';

/**
 * Laddar Google Analytics (cookies för statistik) och Meta Pixel (cookies för marknadsföring)
 * först när kunden har godkänt dem, och skickar en sidvisning vid varje byte av sida.
 */
export function Analytics() {
  const { marketing } = useSettings();
  const { prefs, decided } = useCookies();
  const [location] = useLocation();
  const ga = decided && prefs.analytics && marketing?.googleAnalyticsId ? marketing.googleAnalyticsId : '';
  const pixel = decided && prefs.marketing && marketing?.metaPixelId ? marketing.metaPixelId : '';

  useEffect(() => {
    if (ga) loadGoogleAnalytics(ga);
    if (pixel) loadMetaPixel(pixel);
  }, [ga, pixel]);

  useEffect(() => {
    if (!ga && !pixel) return;
    // Vänta tills sidan har satt sin titel.
    const t = window.setTimeout(() => trackPageView(location), 50);
    return () => window.clearTimeout(t);
  }, [location, ga, pixel]);

  return null;
}
