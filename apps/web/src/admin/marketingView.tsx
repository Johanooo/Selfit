import { useState } from 'react';
import { SOCIAL_NETWORKS, type MarketingSettings } from '@/data/marketing';
import { PageHeading } from './adminUi';
import { MediaPicker } from './mediaViews';
import { SaveBar, useSettingsForm } from './storeSettingsViews';

/**
 * Admin → Inställningar → SEO och sociala medier: titel och beskrivning för startsidan, delningsbild,
 * länkar till sociala medier, Search Console, Google Analytics och Meta Pixel.
 */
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
            <div className="admin-panel-body seo-social">
              {SOCIAL_NETWORKS.map((n) => (
                <label key={n.key} className="admin-field">
                  {n.label}
                  <input className="admin-control" value={m.social[n.key]} onChange={(e) => f.set('social', { ...m.social, [n.key]: e.target.value })} placeholder={n.example} data-testid={`input-social-${n.key}`} />
                  {social(n.label) && <span className="admin-field-error">{social(n.label)}</span>}
                </label>
              ))}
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
            <div className="admin-panel-body seo-social">
              <label className="admin-field">
                Google Search Console (verifieringskod)
                <input className="admin-control" value={m.googleVerification} onChange={(e) => f.set('googleVerification', e.target.value)} placeholder='<meta name="google-site-verification" content="…" />' data-testid="input-google-verification" />
                <span className="admin-field-hint">I Search Console: Lägg till egendom → Webbadressprefix → Verifiera med HTML-tagg.</span>
                {field('googleVerification') && <span className="admin-field-error">{field('googleVerification')}</span>}
              </label>
              <label className="admin-field">
                Google Analytics 4 (Mät-ID)
                <input className="admin-control" value={m.googleAnalyticsId} onChange={(e) => f.set('googleAnalyticsId', e.target.value)} placeholder="G-ABC123XYZ" data-testid="input-ga-id" />
                <span className="admin-field-hint">I Google Analytics: Administratör → Dataströmmar → välj webbplatsen → Mät-ID.</span>
                {field('googleAnalyticsId') && <span className="admin-field-error">{field('googleAnalyticsId')}</span>}
              </label>
              <label className="admin-field">
                Meta Pixel (Pixel-ID)
                <input className="admin-control" value={m.metaPixelId} onChange={(e) => f.set('metaPixelId', e.target.value)} placeholder="1234567890123456" data-testid="input-meta-pixel" />
                <span className="admin-field-hint">I Meta Business: Händelsehanteraren → Datakällor → välj pixeln → ID står under namnet.</span>
                {field('metaPixelId') && <span className="admin-field-error">{field('metaPixelId')}</span>}
              </label>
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
