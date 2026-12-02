import { Link } from 'wouter';
import { Check } from 'lucide-react';
import { usePageMeta } from '@/hooks/use-page-meta';
import { kr } from '@/lib/format';
import { useSettings } from '@/state/settings';
import { useEffect } from 'react';
import { trackPurchase } from '@/lib/analytics';
import { OrderMissing, useOrderFromLink } from './Payment';

/** Orderbekräftelsen. Hämtar ordern från servern med länken (ordernummer och hemlig nyckel). */
export default function OrderConfirmationPage() {
  const { policies } = useSettings();
  usePageMeta('Orderbekräftelse', 'Tack för din beställning hos SELFIT.');
  const { number, token, order, error, loaded } = useOrderFromLink();

  // Köpet till Google/Meta (bara om kunden godkänt cookies). Vänta lite så att verktygen hinner laddas.
  useEffect(() => {
    if (!order || order.paymentStatus !== 'captured') return;
    const t = window.setTimeout(() => trackPurchase(order.number, order.total, order.lines.map((l) => ({ id: l.variantId, name: l.name, price: l.quantity ? l.total / l.quantity : l.total, quantity: l.quantity }))), 1500);
    return () => window.clearTimeout(t);
  }, [order]);

  if (!loaded) return <div className="container page" aria-busy="true" />;
  if (!order) return <OrderMissing text={error || undefined} />;

  const paid = order.paymentStatus === 'captured';
  const cancelled = order.fulfillmentStatus === 'cancelled';
  const a = order.shippingAddress;

  return (
    <div className="container container--narrow page">
      <div className="confirm-hero">
        {paid && (
          <span className="check-circle" aria-hidden="true">
            <Check size={34} />
          </span>
        )}
        <p className="eyebrow">{cancelled ? 'Avbruten' : paid ? 'Betald' : 'Inte betald än'}</p>
        <h1 className="h1">{cancelled ? 'Ordern är avbruten' : paid ? 'Tack! Din order är lagd.' : 'Din order väntar på betalning'}</h1>
        <p className="muted">Ordernummer</p>
        <p className="order-number" data-testid="text-order-number">
          {order.number}
        </p>
        {paid && order.paymentProvider === 'test' && <p className="small muted">Testbetalning: inga pengar har dragits.</p>}
        {!paid && !cancelled && (
          <Link href={`/kassa/betala?order=${encodeURIComponent(number)}&t=${encodeURIComponent(token)}`} className="btn btn--primary" data-testid="link-go-pay">
            Gå till betalning
          </Link>
        )}
        {paid && (
          <p className="lead">
            En bekräftelse skickas till <strong>{order.email}</strong>. Spara gärna den här sidan, länken visar alltid din order.
          </p>
        )}
      </div>

      <section className="card stack-4" aria-labelledby="sum-title">
        <h2 id="sum-title" className="h2">
          Sammanfattning
        </h2>
        <ul className="mini-lines">
          {order.lines.map((l) => (
            <li key={l.variantId} className="summary-row" data-testid={`row-confirm-${l.variantId}`}>
              <span>
                {l.quantity} × {l.name}
              </span>
              <span>{kr(l.total)}</span>
            </li>
          ))}
        </ul>
        <dl className="totals">
          <div className="summary-row">
            <dt>Varor</dt>
            <dd>{kr(order.subtotal)}</dd>
          </div>
          {order.discount > 0 && (
            <div className="summary-row">
              <dt>Rabatt{order.discountLabel ? ` (${order.discountLabel})` : ''}</dt>
              <dd>−{kr(order.discount)}</dd>
            </div>
          )}
          {order.deposit > 0 && (
            <div className="summary-row">
              <dt>Pant</dt>
              <dd>{kr(order.deposit)}</dd>
            </div>
          )}
          <div className="summary-row">
            <dt>Frakt{order.shippingMethod ? ` (${order.shippingMethod.toLowerCase()})` : ''}</dt>
            <dd>{order.shipping === 0 ? 'Fri' : kr(order.shipping)}</dd>
          </div>
          <div className="summary-row summary-total">
            <dt>
              <strong>Totalt</strong>
            </dt>
            <dd>
              <strong data-testid="text-confirm-total">{kr(order.total)}</strong>
            </dd>
          </div>
          <div className="summary-row small muted">
            <dt>Varav moms</dt>
            <dd>{kr(order.vat)}</dd>
          </div>
        </dl>
        {a && (
          <p className="small">
            <strong>Levereras till</strong>
            <br />
            {a.name}, {a.street}, {a.postalCode} {a.city}
          </p>
        )}
      </section>

      {paid && (
        <section className="section--tight stack-4" aria-labelledby="next-title">
          <h2 id="next-title" className="h2">
            Vad händer nu?
          </h2>
          <ol className="numbered">
            <li>
              <span>
                <strong>Vi plockar din order</strong>
                <br />
                <span className="muted">Skickas inom {policies.dispatchDays}.</span>
              </span>
            </li>
            <li>
              <span>
                <strong>Du får ett spårningsnummer</strong>
                <br />
                <span className="muted">{order.trackingNumber ? `${order.carrier ?? ''} ${order.trackingNumber}`.trim() : 'När paketet har skickats.'}</span>
              </span>
            </li>
            <li>
              <span>
                <strong>{order.shippingMethod ?? 'Leverans'}</strong>
                <br />
                <span className="muted">{order.deposit > 0 ? 'Kom ihåg att panta burkarna.' : 'Hämta eller ta emot paketet.'}</span>
              </span>
            </li>
          </ol>
          <div className="empty-actions" style={{ justifyContent: 'flex-start' }}>
            <Link href="/" className="btn btn--secondary">
              Fortsätt handla
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
