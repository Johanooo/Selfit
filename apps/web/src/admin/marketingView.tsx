import { useState } from 'react';
import { SOCIAL_ICONS, SOCIAL_NETWORKS, type MarketingSettings } from '@/data/marketing';
import { PageHeading } from './adminUi';
import { MediaPicker } from './mediaViews';
import { SaveBar, useSettingsForm } from './storeSettingsViews';

/**
 * Admin → Inställningar → SEO och sociala medier: titel och beskrivning för startsidan, delningsbild,
 * länkar till sociala medier, Search Console, Google Analytics och Meta Pixel.
 */
/** Kopplingarna i panelen "Google och Meta". */
const TRACKERS = [
  { key: 'googleVerification', label: 'Google Search Console', short: 'SC', badge: 'google', placeholder: '<meta name="google-site-verification" content="…" />', testId: 'input-google-verification', hint: 'Search Console: Lägg till egendom → Webbadressprefix → Verifiera med HTML-tagg. Klistra in hela taggen.' },
  { key: 'googleAnalyticsId', label: 'Google Analytics 4', short: 'GA', badge: 'analytics', placeholder: 'G-ABC123XYZ', testId: 'input-ga-id', hint: 'Google Analytics: Administratör → Dataströmmar → välj webbplatsen → Mät-ID.' },
  { key: 'metaPixelId', label: 'Meta Pixel', short: 'M', badge: 'meta', placeholder: '1234567890123456', testId: 'input-meta-pixel', hint: 'Meta Business: Händelsehanteraren → Datakällor → välj pixeln. ID:t står under namnet.' },
] as const;

export function MarketingSettingsView() {
  const f = useSettingsForm('marketing');
  const m = f.value as MarketingSettings;
  const [picker, setPicker] = useState(false);
  const field = (key: keyof MarketingSettings) => f.errors[key];
  const social = (label: string) => (f.errors.social?.includes(label) ? f.errors.social : undefined);
  const shownDesc = m.seoDescription.length > 160 ? `${m.seoDescription.slice(0, 157)}…` : m.seoDescription;

  return (
    <>
      <PageHeading
        kicker="Inställningar"
        title="SEO och sociala medier"
        description="Hur butiken syns i Google och när någon delar en länk, länkar till era sociala medier, och koppling till Google Analytics och Meta. Produkter och kategorier får sin egen titel, beskrivning och bild automatiskt."
      />
      {!f.loaded && <p>Laddar …</p>}
      {f.loaded && (
        <>
          <div className="admin-grid two">
            <section className="admin-panel">
              <div className="admin-panel-head">
                <div>
                  <h2>Startsidan i Google</h2>
                  <p>Används också för sidor som inte har en egen titel.</p>
                </div>
              </div>
              <div className="admin-panel-body seo-form">
                <div className="pf-serp seo-serp" data-testid="preview-home-serp">
                  <span className="pf-serp-url">selfit.se</span>
                  <span className="pf-serp-title">{m.seoTitle || 'Titel'}</span>
                  <span className="pf-serp-desc">{shownDesc || 'Beskrivning'}</span>
                </div>
                <label className="admin-field">
                  Titel ({m.seoTitle.length} av ca 60 tecken)
                  <input className="admin-control" value={m.seoTitle} maxLength={70} onChange={(e) => f.set('seoTitle', e.target.value)} data-testid="input-seo-title" />
                  {field('seoTitle') && <span className="admin-field-error">{field('seoTitle')}</span>}
                </label>
                <label className="admin-field">
                  Beskrivning ({m.seoDescription.length} av ca 155 tecken)
                  <textarea className="admin-control" rows={3} value={m.seoDescription} maxLength={300} onChange={(e) => f.set('seoDescription', e.target.value)} data-testid="input-seo-description" />
                  {field('seoDescription') && <span className="admin-field-error">{field('seoDescription')}</span>}
                </label>
              </div>
            </section>

            <section className="admin-panel">
              <div className="admin-panel-head">
                <div>
                  <h2>Bild när en länk delas</h2>
                  <p>Visas när någon delar startsidan på Facebook, Instagram, Messenger eller i sms. Produkter visar sin egen bild. Bäst: 1200 × 630 px.</p>
                </div>
              </div>
              <div className="admin-panel-body seo-form">
                <div className="seo-share-card" data-testid="preview-share">
                  {m.shareImage ? <img src={m.shareImage} alt="" /> : <div className="seo-share-empty">Ingen bild vald</div>}
                  <div>
                    <span className="seo-share-host">SELFIT.SE</span>
                    <strong>{m.seoTitle}</strong>
                    <span>{shownDesc}</span>
                  </div>
                </div>
                <div className="admin-actions">
                  <button type="button" className="admin-btn" onClick={() => setPicker(true)} data-testid="button-pick-share-image">
                    Välj bild
                  </button>
                  {m.shareImage && (
                    <button type="button" className="admin-btn" onClick={() => f.set('shareImage', '')}>
                      Ta bort (använd loggan)
                    </button>
                  )}
                </div>
                {field('shareImage') && <span className="admin-field-error">{field('shareImage')}</span>}
              </div>
            </section>
          </div>

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Sociala medier</h2>
                <p>Länkarna visas som ikoner i sidfoten, och Google får veta att kontona hör till butiken. Lämna tomt för de ni inte har.</p>
              </div>
            </div>
            <div className="admin-panel-body flush seo-rows">
              {SOCIAL_NETWORKS.map((n) => {
                const value = m.social[n.key];
                return (
                  <div key={n.key} className="seo-row">
                    <div className="seo-row-label">
                      <span className={`seo-badge seo-badge--${n.key}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                          <path d={SOCIAL_ICONS[n.key]} />
                        </svg>
                      </span>
                      <div>
                        <label htmlFor={`social-${n.key}`}>{n.label}</label>
                        <small>{value ? 'Visas i sidfoten' : 'Inte ifylld – visas inte'}</small>
                      </div>
                    </div>
                    <div className="seo-row-input">
                      <input id={`social-${n.key}`} className="admin-control" value={value} onChange={(e) => f.set('social', { ...m.social, [n.key]: e.target.value })} placeholder={n.example} data-testid={`input-social-${n.key}`} />
                      {social(n.label) && <span className="admin-field-error">{social(n.label)}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Google och Meta</h2>
                <p>
                  Klistra in ID:t, eller hela koden så plockar vi ut ID:t. Statistik och Meta laddas <strong>bara</strong> för besökare som godkänt cookies för statistik respektive
                  marknadsföring. Då skickas sidvisningar, "lagt i varukorg", "påbörjat kassan" och köp (med belopp) automatiskt.
                </p>
              </div>
            </div>
            <div className="admin-panel-body flush seo-rows">
              {TRACKERS.map((tr) => {
                const value = m[tr.key];
                return (
                  <div key={tr.key} className="seo-row">
                    <div className="seo-row-label">
                      <span className={`seo-badge seo-badge--${tr.badge}`} aria-hidden="true">{tr.short}</span>
                      <div>
                        <label htmlFor={`tracker-${tr.key}`}>{tr.label}</label>
                        <small className={value ? 'seo-status-on' : undefined}>{value ? '● Kopplad' : 'Inte kopplad'}</small>
                      </div>
                    </div>
                    <div className="seo-row-input">
                      <input id={`tracker-${tr.key}`} className="admin-control" value={value} onChange={(e) => f.set(tr.key, e.target.value)} placeholder={tr.placeholder} data-testid={tr.testId} spellCheck={false} />
                      <span className="admin-field-hint">{tr.hint}</span>
                      {field(tr.key) && <span className="admin-field-error">{field(tr.key)}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="admin-panel">
            <div className="admin-panel-head">
              <div>
                <h2>Det här sköts automatiskt</h2>
              </div>
            </div>
            <div className="admin-panel-body">
              <ul className="seo-auto">
                <li>
                  <strong>Sitemap</strong> med alla produkter, kategorier och sidor: <a href="/sitemap.xml" target="_blank" rel="noopener">/sitemap.xml</a>. Skicka in den i Search Console när butiken öppnar.
                </li>
                <li>
                  <strong>Titel, beskrivning och bild</strong> för varje produkt, kategori, kampanj och kundservicesida. Produkter kan få en egen text i produktformuläret.
                </li>
                <li>
                  <strong>Pris och lagerstatus</strong> till Google (strukturerad data), så att de kan visas direkt i sökresultatet.
                </li>
                <li>Kassa, varukorg och Admin visas inte i Google. Så länge testsajten har lösenord syns ingenting i Google.</li>
              </ul>
            </div>
          </section>

          <SaveBar dirty={f.dirty} status={f.status} onSave={f.save} onReset={f.reset} />
          <MediaPicker
            open={picker}
            onClose={() => setPicker(false)}
            already={[]}
            onPick={(items) => {
              if (items[0]) f.set('shareImage', items[0].src);
              setPicker(false);
            }}
          />
        </>
      )}
    </>
  );
}
