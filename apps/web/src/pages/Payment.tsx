import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { CreditCard, Lock, PackageSearch } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { usePageMeta } from '@/hooks/use-page-meta';
import { kr } from '@/lib/format';

/**
 * Betalsteget. Här visas betalleverantörens kassa (t.ex. Kustom) när avtalet finns.
 * Tills dess: en testbetalning som markerar ordern som betald. Inga pengar dras.
 */

export interface PublicOrder {
  number: string;
  createdAt: string;
  email: string;
  shippingAddress: { name: string; street: string; postalCode: string; city: string } | null;
  shippingMethod: string | null;
  paymentStatus: string;
  paymentProvider: string | null;
  fulfillmentStatus: string;
  carrier: string | null;
  trackingNumber: string | null;
  discountLabel: string | null;
  subtotal: number;
  discount: number;
  deposit: number;
  shipping: number;
  vat: number;
  total: number;
  payBefore: string | null;
  lines: { variantId: string; name: string; sku: string; quantity: number; unitPrice: number; total: number; discount: number; deposit: number }[];
}

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;

export function useOrderFromLink() {
  const params = new URLSearchParams(useSearch());
  const number = params.get('order') ?? '';
  const token = params.get('t') ?? '';
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!number || !token) {
      setLoaded(true);
      return;
    }
    fetch(api(`/orders/${encodeURIComponent(number)}?t=${encodeURIComponent(token)}`))
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (r.ok) setOrder(data);
        else setError(data.error ?? 'Ordern finns inte.');
      })
      .catch(() => setError('Kunde inte nå butiken. Försök igen.'))
      .finally(() => setLoaded(true));
  }, [number, token]);
  return { number, token, order, setOrder, error, loaded };
}

export function OrderMissing({ text }: { text?: string }) {
  return (
    <div className="container page">
      <EmptyState
        icon={<PackageSearch size={28} />}
        title="Ordern hittades inte"
        actions={
          <Link href="/" className="btn btn--primary">
            Till startsidan
          </Link>
        }
      >
        {text ?? 'Länken är fel eller har gått ut. Kontrollera länken i orderbekräftelsen.'}
      </EmptyState>
    </div>
  );
}

export default function PaymentPage() {
  usePageMeta('Betalning', 'Betala din beställning hos SELFIT.');
  const { number, token, order, error, loaded } = useOrderFromLink();
  const [, navigate] = useLocation();
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const confirmUrl = `/orderbekraftelse?order=${encodeURIComponent(number)}&t=${encodeURIComponent(token)}`;

  // Redan betald (t.ex. om kunden laddar om sidan): gå direkt till bekräftelsen.
  useEffect(() => {
    if (order && order.paymentStatus === 'captured') navigate(confirmUrl, { replace: true });
  }, [order]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!loaded) return <div className="container page" aria-busy="true" />;
  if (!order) return <OrderMissing text={error || undefined} />;
  if (order.fulfillmentStatus === 'cancelled' || order.paymentStatus === 'cancelled') {
    return <OrderMissing text="Ordern betalades inte i tid och har avbrutits. Varorna är släppta. Lägg dem i varukorgen igen för att handla." />;
  }

  const pay = async () => {
    setPaying(true);
    setPayError('');
    try {
      const res = await fetch(api(`/orders/${encodeURIComponent(number)}/pay-test`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPayError(data.error ?? 'Betalningen gick inte igenom.');
        setPaying(false);
        return;
      }
      navigate(confirmUrl, { replace: true });
    } catch {
      setPayError('Kunde inte nå butiken. Försök igen.');
      setPaying(false);
    }
  };

  const until = order.payBefore ? new Date(order.payBefore).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) : null;

  return (
    <div className="container container--narrow page payment-page">
      <p className="eyebrow">Steg 2 av 2</p>
      <h1 className="h1">Betalning</h1>
      <p className="muted">
        Order <strong data-testid="text-payment-order">{order.number}</strong>
        {until ? ` · varorna är reserverade till kl. ${until}` : ''}
      </p>

      <section className="card stack-4" aria-labelledby="pay-title">
        <h2 id="pay-title" className="h2" style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
          <CreditCard size={22} aria-hidden="true" /> Testbetalning
        </h2>
        <p className="small muted">
          Betallösningen (t.ex. Kustom med kort, Swish och faktura) är inte kopplad än. Knappen nedan markerar ordern som betald. <strong>Inga pengar dras.</strong>
        </p>
        <div className="summary-row">
          <span>Att betala</span>
          <strong data-testid="text-payment-total">{kr(order.total)}</strong>
        </div>
        {payError && (
          <p className="notice notice--danger" role="alert">
            {payError}
          </p>
        )}
        <button type="button" className="btn btn--checkout btn--block" onClick={pay} disabled={paying} data-testid="button-pay-test">
          <Lock size={18} aria-hidden="true" />
          {paying ? 'Betalar …' : `Betala ${kr(order.total)} (test)`}
        </button>
      </section>
    </div>
  );
}
