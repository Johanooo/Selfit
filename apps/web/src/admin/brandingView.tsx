import { useEffect, useState } from 'react';
import { DEFAULT_FAVICON, DEFAULT_LOGO, defaultBranding } from '@/data/branding';
import { PageHeading } from './adminUi';
import { MediaPicker, uploadImage, type MediaItem } from './mediaViews';
import { SaveBar, useSettingsForm } from './storeSettingsViews';

/**
 * Admin → Innehåll → Logga och favicon. Sparas som inställningen "branding".
 * Loggan syns i sidhuvudet, menyn, kassan och sidfoten. Faviconen är ikonen i webbläsarfliken.
 */

const base = import.meta.env.BASE_URL.replace(/\/$/, '');
const url = (src: string) => (src.startsWith('/') ? `${base}${src}` : src);
const api = (path: string) => `${base}/api${path}`;

/**
 * Gör om en bild till en kvadratisk PNG på 180 × 180 px (fungerar som favicon i alla webbläsare
 * och som ikon när någon sparar butiken på hemskärmen). Bilden centreras och får genomskinlig kant.
 */
async function faviconPng(file: File): Promise<File> {
  const bmp = await createImageBitmap(file);
  const size = 180;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const scale = Math.min(size / bmp.width, size / bmp.height);
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('Kunde inte göra om bilden.');
  return new File([blob], `${file.name.replace(/\.\w+$/, '')}-favicon.png`, { type: 'image/png' });
}

/** Laddar upp utan att göra om till WebP (för faviconen, som ska vara PNG). */
async function uploadRaw(file: File, alt: string): Promise<MediaItem> {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('alt', alt);
  const res = await fetch(api('/admin/media'), { method: 'POST', body: fd });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? 'Uppladdningen misslyckades.');
  return body as MediaItem;
}

/** Bildens storlek, för att varna om en favicon som inte är kvadratisk eller är för liten. */
function useImageSize(src: string) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    setSize(null);
    const img = new Image();
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = url(src);
  }, [src]);
  return size;
}

export function BrandingAdminView() {
  const form = useSettingsForm('branding');
  const [picker, setPicker] = useState<null | 'logo' | 'favicon'>(null);
  const [busy, setBusy] = useState<'' | 'logo' | 'favicon'>('');
  const [error, setError] = useState('');
  const b = form.value;
  const icon = useImageSize(b.favicon);
  if (!form.loaded && form.status.kind !== 'error') return <p>Laddar …</p>;

  const upload = async (kind: 'logo' | 'favicon', files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusy(kind);
    setError('');
    try {
      if (kind === 'logo') {
        // PNG och WebP behåller genomskinlig bakgrund. JPEG har alltid en bakgrund.
        const item = await uploadImage(file, 'Logga');
        form.set('logo', item.src);
      } else {
        const item = await uploadRaw(await faviconPng(file), 'Favicon');
        form.set('favicon', item.src);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const isJpeg = /\.jpe?g$/i.test(b.logo);
  const notSquare = b.favicon !== DEFAULT_FAVICON && icon && Math.abs(icon.w - icon.h) > Math.max(icon.w, icon.h) * 0.05;
  const tooSmall = icon && Math.max(icon.w, icon.h) < 48 && !b.favicon.endsWith('.svg');

  const footerWhite = b.footerLogo === 'white';
  return (
    <>
      <PageHeading
        kicker="Innehåll"
        title="Logga och favicon"
        description="Loggan syns i sidhuvudet, menyn, kassan och sidfoten. Faviconen är den lilla ikonen i webbläsarfliken."
      />
      {(error || (form.status.kind === 'error' && !form.loaded)) && (
        <div className="admin-inline-message" role="alert">
          {error || form.status.text}
        </div>
      )}

      <div className="admin-grid brand-admin">
        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Logga</h2>
              <p>Bäst är en PNG eller WebP med genomskinlig bakgrund, gärna bredare än hög.</p>
            </div>
          </div>
          <div className="brand-body">
            <div className="brand-block">
              <span className="brand-label">Förhandsvisning</span>
              <div className="brand-stage">
                <div className="brand-preview brand-preview--header" aria-label="Förhandsvisning av sidhuvudet">
                  <span className="brand-preview-menu" aria-hidden="true">☰</span>
                  <img src={url(b.logo)} alt="Loggan i sidhuvudet" style={{ width: b.logoWidth }} data-testid="img-logo-preview" />
                  <span className="brand-preview-bag" aria-hidden="true">🛍</span>
                </div>
                <div className="brand-preview brand-preview--footer" aria-label="Förhandsvisning av sidfoten">
                  <img src={url(b.logo)} alt="Loggan i sidfoten" style={{ width: Math.min(b.logoWidth, 160), filter: footerWhite ? 'brightness(0) invert(1)' : undefined }} />
                </div>
                <div className="brand-stage-caption">
                  <span>Sidhuvud</span>
                  <span>Sidfot</span>
                </div>
              </div>
            </div>

            <div className="brand-buttons">
              <label className="admin-btn primary">
                {busy === 'logo' ? 'Laddar upp …' : 'Ladda upp ny logga'}
                <input type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(e) => void upload('logo', e.target.files)} data-testid="input-logo-upload" />
              </label>
              <button type="button" className="admin-btn" onClick={() => setPicker('logo')} data-testid="button-pick-logo">
                Välj från mediebiblioteket
              </button>
              {b.logo !== DEFAULT_LOGO && (
                <button type="button" className="admin-btn ghost" onClick={() => form.set('logo', DEFAULT_LOGO)}>
                  Använd SELFIT-loggan igen
                </button>
              )}
            </div>
            {isJpeg && <div className="admin-notice">JPEG har alltid en bakgrund (oftast vit). Ladda gärna upp en PNG i stället, så smälter loggan in i sidan.</div>}
            {form.errors.logo && <p className="admin-field-error">{form.errors.logo}</p>}

            <div className="brand-block brand-divider">
              <div className="brand-label-row">
                <label className="brand-label" htmlFor="logo-width">
                  Storlek på dator
                </label>
                <span className="brand-value" data-testid="text-logo-width">
                  {b.logoWidth} px
                </span>
              </div>
              <input
                id="logo-width"
                className="brand-range"
                type="range"
                min={80}
                max={240}
                step={4}
                value={b.logoWidth}
                onChange={(e) => form.set('logoWidth', Number(e.target.value))}
                data-testid="input-logo-width"
              />
              <div className="brand-range-scale" aria-hidden="true">
                <span>Liten</span>
                <span>Stor</span>
              </div>
              <p className="admin-field-hint">
                På mobilen blir den lite mindre av sig själv. Standard är {defaultBranding.logoWidth} px.
                {b.logoWidth !== defaultBranding.logoWidth && (
                  <>
                    {' '}
                    <button type="button" className="brand-link" onClick={() => form.set('logoWidth', defaultBranding.logoWidth)}>
                      Återställ
                    </button>
                  </>
                )}
              </p>
            </div>

            <div className="brand-divider">
            <fieldset className="brand-block">
              <legend className="brand-label">Loggan i sidfoten</legend>
              <div className="brand-choices">
                <label className={`brand-choice${footerWhite ? ' is-on' : ''}`}>
                  <input type="radio" name="footer-logo" checked={footerWhite} onChange={() => form.set('footerLogo', 'white')} />
                  <span className="brand-choice-swatch">
                    <img src={url(b.logo)} alt="" style={{ filter: 'brightness(0) invert(1)' }} />
                  </span>
                  <span className="brand-choice-text">
                    <strong>Gör loggan vit</strong>
                    <span>Bäst om loggan har genomskinlig bakgrund.</span>
                  </span>
                </label>
                <label className={`brand-choice${!footerWhite ? ' is-on' : ''}`}>
                  <input type="radio" name="footer-logo" checked={!footerWhite} onChange={() => form.set('footerLogo', 'original')} data-testid="radio-footer-original" />
                  <span className="brand-choice-swatch">
                    <img src={url(b.logo)} alt="" />
                  </span>
                  <span className="brand-choice-text">
                    <strong>Visa som den är</strong>
                    <span>Välj detta om loggan har en egen bakgrund.</span>
                  </span>
                </label>
              </div>
            </fieldset>
            </div>
          </div>
        </section>

        <section className="admin-panel">
          <div className="admin-panel-head">
            <div>
              <h2>Favicon</h2>
              <p>En kvadratisk bild, gärna en enkel symbol eller en bokstav. Vi gör om den till rätt storlek (180 × 180 px) åt dig.</p>
            </div>
          </div>
          <div className="brand-body">
            <div className="brand-block">
              <span className="brand-label">Förhandsvisning</span>
              <div className="brand-stage brand-stage--favicon">
                <div className="brand-tab" aria-label="Förhandsvisning av webbläsarfliken">
                  <span className="brand-tab-inner">
                    <img src={url(b.favicon)} alt="Favicon" width={16} height={16} data-testid="img-favicon-preview" />
                    <span>SELFIT – träning, kost och hälsa</span>
                    <span aria-hidden="true">✕</span>
                  </span>
                </div>
                <div className="brand-homescreen">
                  <div className="brand-app">
                    <img src={url(b.favicon)} alt="" width={60} height={60} />
                    <span>SELFIT</span>
                  </div>
                  <p>Så ser den ut i webbläsarfliken och på mobilens hemskärm.</p>
                </div>
              </div>
            </div>

            <div className="brand-buttons">
              <label className="admin-btn primary">
                {busy === 'favicon' ? 'Laddar upp …' : 'Ladda upp ny favicon'}
                <input type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(e) => void upload('favicon', e.target.files)} data-testid="input-favicon-upload" />
              </label>
              <button type="button" className="admin-btn" onClick={() => setPicker('favicon')}>
                Välj från mediebiblioteket
              </button>
              {b.favicon !== DEFAULT_FAVICON && (
                <button type="button" className="admin-btn ghost" onClick={() => form.set('favicon', DEFAULT_FAVICON)}>
                  Använd standardikonen igen
                </button>
              )}
            </div>
            {notSquare && (
              <div className="admin-notice">
                Bilden är inte kvadratisk ({icon!.w} × {icon!.h} px). Den kan se klämd eller liten ut i fliken. Ladda upp den igen, så görs den kvadratisk.
              </div>
            )}
            {tooSmall && (
              <div className="admin-notice">
                Bilden är liten ({icon!.w} × {icon!.h} px) och kan bli suddig. Använd minst 180 × 180 px.
              </div>
            )}
            {form.errors.favicon && <p className="admin-field-error">{form.errors.favicon}</p>}
            <p className="admin-field-hint brand-divider">Webbläsare sparar faviconen ett tag. Syns inte den nya direkt: ladda om sidan, eller stäng fliken och öppna igen.</p>
          </div>
        </section>
      </div>

      <SaveBar dirty={form.dirty} status={form.status} onSave={form.save} onReset={form.reset} />
      <MediaPicker
        open={picker !== null}
        onClose={() => setPicker(null)}
        already={[]}
        onPick={(items) => {
          if (picker && items[0]) form.set(picker, items[0].src);
          setPicker(null);
        }}
      />
    </>
  );
}
