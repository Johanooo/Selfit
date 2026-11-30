import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearch } from 'wouter';
import { Check, Package, Truck, Home, ClipboardList } from 'lucide-react';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { TextField } from '@/components/Field';
import { usePageMeta } from '@/hooks/use-page-meta';
import { ORDER_EXAMPLE, ORDER_PATTERN } from '@/lib/order';

const STEPS = [
  { label: 'Mottagen', text: 'Vi har tagit emot din order.', icon: ClipboardList },
  { label: 'Packad', text: 'Varorna är plockade och packade på lagret.', icon: Package },
  { label: 'Skickad', text: 'Paketet har lämnats till fraktbolaget.', icon: Truck },
  { label: 'Levererad', text: 'Följ paketet hos fraktbolaget för att se när det kommer fram.', icon: Home },
];
const STEP_INDEX: Record<string, number> = { received: 0, packed: 1, shipped: 2 };

interface Tracking {
  number: string;
  createdAt: string;
  step: 'received' | 'packed' | 'shipped' | 'cancelled' | 'unpaid';
  shippingMethod: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  shippedAt: string | null;
  refunded: number;
  lines: { name: string; quantity: number }[];
}

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
const date = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'long' });

export default function TrackingPage() {
  usePageMeta('Orderspårning', 'Spåra din order från SELFIT med ordernumret och din e-postadress.');
  const params = new URLSearchParams(useSearch());
  const initial = params.get('order') ?? '';
  const token = params.get('t') ?? '';
  const [t, setT] = useState<Tracking | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const lookup = async (body: { number: string; email?: string; token?: string }) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(api('/orders/track'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel. Försök igen.');
      setT(data as Tracking);
    } catch (e) {
      setT(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Länken från orderbekräftelsen innehåller ordernummer och nyckel, då visas ordern direkt.
  useEffect(() => {
    if (initial && token) void lookup({ number: initial, token });
  }, [initial, token]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    void lookup({ number: String(data.get('orderNumber') ?? ''), email: String(data.get('orderEmail') ?? '') });
  };

  const stage = t ? STEP_INDEX[t.step] : undefined;

  return (
    <div className="container container--narrow page">
      <Breadcrumbs items={[{ label: 'Kundservice', href: '/support' }, { label: 'Orderspårning' }]} />
      <div className="stack-3" style={{ marginBottom: 'var(--space-6)' }}>
        <p className="eyebrow">Orderspårning</p>
        <h1 className="h1">Var är mitt paket?</h1>
        <p className="lead">Ange ordernumret från din orderbekräftelse och e-postadressen du handlade med.</p>
      </div>
      <form className="card stack-4" onSubmit={submit} aria-label="Spåra order" data-testid="form-tracking">
        <TextField
          id="orderNumber"
          label="Ordernummer"
          required
          defaultValue={initial}
          pattern={ORDER_PATTERN}
          placeholder={ORDER_EXAMPLE}
          autoComplete="off"
          messages={{
            valueMissing: 'Fyll i ditt ordernummer.',
            patternMismatch: `Ordernumret ser ut så här: ${ORDER_EXAMPLE}. Det står i orderbekräftelsen.`,
          }}
        />
        <TextField
          id="orderEmail"
          label="E-post som användes vid köpet"
          type="email"
          required
          autoComplete="email"
          messages={{ valueMissing: 'Fyll i din e-postadress.', typeMismatch: 'Ange en giltig e-postadress.' }}
        />
        <button type="submit" className="btn btn--primary" disabled={busy} data-testid="button-track">
          {busy ? 'Söker …' : 'Spåra'}
        </button>
        {error && (
          <p className="field-error" role="alert" data-testid="text-tracking-error">
            {error}
          </p>
        )}
      </form>

      {t && (
        <section className="section--tight stack-5" aria-labelledby="track-title" aria-live="polite" data-testid="tracking-result">
          <div className="stack-2">
            <h2 id="track-title" className="h2">
              Order {t.number}
            </h2>
            <p className="small muted">Lagd {date(t.createdAt)}</p>
          </div>
          {t.step === 'cancelled' ? (
            <p className="notice">Ordern är avbruten.{t.refunded > 0 ? ` Vi har betalat tillbaka ${t.refunded.toLocaleString('sv-SE')} kr.` : ''}</p>
          ) : t.step === 'unpaid' ? (
            <p className="notice">Ordern väntar på betalning.</p>
          ) : (
            <>
              <dl className="facts card card--surface">
                <dt>Leverans</dt>
                <dd>{t.shippingMethod ?? '–'}</dd>
                <dt>Fraktbolag</dt>
                <dd data-testid="text-carrier">{t.carrier || 'Väljs när paketet skickas'}</dd>
                <dt>Spårningsnummer</dt>
                <dd data-testid="text-tracking-number">
                  {t.trackingNumber ? (
                    t.trackingUrl ? (
                      <a href={t.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-link">
                        {t.trackingNumber} ↗
                      </a>
                    ) : (
                      t.trackingNumber
                    )
                  ) : (
                    'Kommer när paketet är skickat'
                  )}
                </dd>
                <dt>Status</dt>
                <dd>{STEPS[stage ?? 0].label}{t.shippedAt ? ` ${date(t.shippedAt)}` : ''}</dd>
              </dl>
              <ol className="timeline" aria-label="Leveransstatus">
                {STEPS.map((s, i) => {
                  const state = stage === undefined ? 'todo' : i < stage ? 'done' : i === stage ? 'current' : 'todo';
                  const Icon = s.icon;
                  return (
                    <li key={s.label} data-state={state}>
                      <span className="timeline-dot" aria-hidden="true">
                        {state === 'done' ? <Check size={16} /> : <Icon size={16} />}
                      </span>
                      <div>
                        <p>
                          <strong>{s.label}</strong>
                          <span className="sr-only">{state === 'done' ? ' (klar)' : state === 'current' ? ' (pågår)' : ' (väntar)'}</span>
                        </p>
                        <p className="small muted">{s.text}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
          <div className="card card--surface stack-2">
            <strong>Innehåll</strong>
            <ul className="plain-list">
              {t.lines.map((l, i) => (
                <li key={i}>
                  {l.quantity} × {l.name}
                </li>
              ))}
            </ul>
          </div>
          <p className="small">
            Något som inte stämmer?{' '}
            <Link href="/support/kontakt" className="text-link">
              Kontakta kundtjänst
            </Link>
            {t.step === 'shipped' && (
              <>
                {' '}
                ·{' '}
                <Link href={`/retur?order=${encodeURIComponent(t.number)}`} className="text-link">
                  Returnera en vara
                </Link>
              </>
            )}
          </p>
        </section>
      )}
    </div>
  );
}
