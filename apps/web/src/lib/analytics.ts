/**
 * Google Analytics 4 och Meta Pixel. Laddas bara efter samtycke (se components/Analytics.tsx).
 * track() skickar en händelse till de verktyg som är laddade, annars händer ingenting.
 */

type Item = { id: string; name: string; price: number; quantity: number };
type W = Window & { gtag?: (...a: unknown[]) => void; fbq?: (...a: unknown[]) => void; dataLayer?: unknown[] };
const w = () => (typeof window === 'undefined' ? null : (window as W));

export function loadGoogleAnalytics(id: string) {
  const win = w();
  if (!win || win.gtag || document.getElementById('ga4-script')) return;
  win.dataLayer = win.dataLayer ?? [];
  win.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    win.dataLayer!.push(arguments);
  };
  win.gtag('js', new Date());
  // Sidvisningar skickas själva vid varje byte av sida (send_page_view: false här).
  win.gtag('config', id, { send_page_view: false, anonymize_ip: true });
  const s = document.createElement('script');
  s.id = 'ga4-script';
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(s);
}

export function loadMetaPixel(id: string) {
  const win = w();
  if (!win || win.fbq || document.getElementById('meta-pixel-script')) return;
  const fbq = function fbq(...args: unknown[]) {
    const f = fbq as unknown as { callMethod?: (...a: unknown[]) => void; queue: unknown[] };
    if (f.callMethod) f.callMethod(...args);
    else f.queue.push(args);
  } as unknown as ((...a: unknown[]) => void) & { queue: unknown[]; loaded: boolean; version: string; push: unknown };
  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = '2.0';
  fbq.push = fbq;
  win.fbq = fbq;
  (win as unknown as { _fbq?: unknown })._fbq = fbq;
  const s = document.createElement('script');
  s.id = 'meta-pixel-script';
  s.async = true;
  s.src = 'https://connect.facebook.net/en_US/fbevents.js';
  document.head.appendChild(s);
  fbq('init', id);
}

export function trackPageView(path: string) {
  const win = w();
  win?.gtag?.('event', 'page_view', { page_path: path, page_location: window.location.href, page_title: document.title });
  win?.fbq?.('track', 'PageView');
}

export function trackAddToCart(item: Item) {
  const win = w();
  win?.gtag?.('event', 'add_to_cart', { currency: 'SEK', value: item.price * item.quantity, items: [{ item_id: item.id, item_name: item.name, price: item.price, quantity: item.quantity }] });
  win?.fbq?.('track', 'AddToCart', { currency: 'SEK', value: item.price * item.quantity, content_ids: [item.id], content_type: 'product' });
}

export function trackBeginCheckout(value: number, items: Item[]) {
  const win = w();
  win?.gtag?.('event', 'begin_checkout', { currency: 'SEK', value, items: items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.price, quantity: i.quantity })) });
  win?.fbq?.('track', 'InitiateCheckout', { currency: 'SEK', value, num_items: items.reduce((n, i) => n + i.quantity, 0) });
}

/** Köp: skickas en gång per order (sparas i webbläsaren så att en omladdning inte räknar köpet två gånger). */
export function trackPurchase(orderNumber: string, value: number, items: Item[]) {
  const win = w();
  if (!win || (!win.gtag && !win.fbq)) return;
  const key = `selfit-tracked-${orderNumber}`;
  try {
    if (window.localStorage.getItem(key)) return;
    window.localStorage.setItem(key, '1');
  } catch {
    /* privat läge */
  }
  win.gtag?.('event', 'purchase', { transaction_id: orderNumber, currency: 'SEK', value, items: items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.price, quantity: i.quantity })) });
  win.fbq?.('track', 'Purchase', { currency: 'SEK', value, content_ids: items.map((i) => i.id), content_type: 'product' }, { eventID: orderNumber });
}
