import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link, useSearch } from 'wouter';
import { CheckCircle2, ImagePlus, X } from 'lucide-react';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { TextField, swedishMessage } from '@/components/Field';
import { usePageMeta } from '@/hooks/use-page-meta';
import { ORDER_EXAMPLE, ORDER_PATTERN } from '@/lib/order';
import { useSettings } from '@/state/settings';

const REASONS = ['Ångrat köpet (oöppnad vara)', 'Fel vara levererad', 'Skadad eller trasig vara', 'Fel på varan (smak, konsistens m.m.)', 'Annat'];
/** Anledningar där en bild gör att vi kan hjälpa snabbare. */
const DEFECT = new Set(REASONS.slice(1, 4));
const MAX_FILES = 4;

export default function ReturnPage() {
  const { policies } = useSettings();
  usePageMeta('Anmäl retur', `Returnera en vara från SELFIT. ${policies.openPurchaseDays} dagars öppet köp på oöppnade varor.`);
  const initialOrder = new URLSearchParams(useSearch()).get('order') ?? '';
  const [done, setDone] = useState<{ number: string; returnAddress: { name: string; address: string }; email: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const [fileError, setFileError] = useState('');
  const [dragging, setDragging] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);

  /** Kontrollerar valda bilder (från knappen eller när de dras in). */
  const pickFiles = (input: HTMLInputElement) => {
    const list = Array.from(input.files ?? []);
    if (list.length > MAX_FILES) {
      setFileError(`Välj högst ${MAX_FILES} bilder.`);
      input.value = '';
      setFiles([]);
      return;
    }
    setFileError('');
    setFiles(list.map((f) => f.name));
  };
  const dropFiles = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    const input = photoInput.current;
    if (!input) return;
    const images = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    const dt = new DataTransfer();
    images.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    pickFiles(input);
  };
  const clearFiles = () => {
    if (photoInput.current) photoInput.current.value = '';
    setFiles([]);
    setFileError('');
  };
  const defect = DEFECT.has(reason);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    const body = new FormData();
    body.append('number', String(data.get('returnOrder') ?? ''));
    body.append('email', String(data.get('returnEmail') ?? ''));
    body.append('reason', String(data.get('reason') ?? ''));
    body.append('comment', String(data.get('comment') ?? ''));
    for (const f of Array.from(photoInput.current?.files ?? [])) body.append('photos', f);
    setSending(true);
    setSendError('');
    try {
      const res = await fetch(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/api/orders/return-request`, { method: 'POST', body });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((json as { error?: string }).error ?? 'Något gick fel. Försök igen.');
      setDone(json as NonNullable<typeof done>);
      window.scrollTo(0, 0);
    } catch (err) {
      setSendError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="container page">
      <Breadcrumbs items={[{ label: 'Kundservice', href: '/support' }, { label: 'Retur' }]} />
      <div className="two-col">
        <div className="stack-6">
          <div className="stack-3">
            <p className="eyebrow">Retur</p>
            <h1 className="h1">Returnera en vara</h1>
            <p className="lead">
              Du har 14 dagars ångerrätt och {policies.openPurchaseDays} dagars öppet köp på oöppnade varor. Anmäl returen här så får du veta
              hur du skickar tillbaka varan.
            </p>
          </div>

          {done ? (
            <div className="card stack-4" role="status" data-testid="text-return-success">
              <p className="notice notice--success">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>
                  <strong>Tack! Vi har tagit emot returanmälan för order {done.number}.</strong> Vi tittar på den och hör av oss om vi behöver veta
                  mer.
                </span>
              </p>
              {done.returnAddress.address && (
                <div className="stack-2">
                  <strong>Skicka paketet till</strong>
                  <p>
                    {done.returnAddress.name}
                    <br />
                    {done.returnAddress.address}
                  </p>
                  <p className="small muted">Skriv ordernumret {done.number} på en lapp i paketet. Spara kvittot och kollinumret från ombudet.</p>
                </div>
              )}
              {done.email && (
                <p className="small">
                  Frågor? Mejla <a href={`mailto:${done.email}`} className="text-link">{done.email}</a>.
                </p>
              )}
            </div>
          ) : (
            <form className="card stack-4" onSubmit={submit} aria-label="Returformulär" data-testid="form-return">
              <TextField
                id="returnOrder"
                label="Ordernummer"
                required
                pattern={ORDER_PATTERN}
                placeholder={ORDER_EXAMPLE}
                defaultValue={initialOrder}
                autoComplete="off"
                messages={{
                  valueMissing: 'Fyll i ordernumret.',
                  patternMismatch: `Ordernumret ser ut så här: ${ORDER_EXAMPLE}. Det står i orderbekräftelsen.`,
                }}
              />
              <TextField
                id="returnEmail"
                label="E-post som användes vid köpet"
                type="email"
                required
                autoComplete="email"
                messages={{ valueMissing: 'Fyll i din e-postadress.', typeMismatch: 'Ange en giltig e-postadress.' }}
              />
              <div className="field">
                <label htmlFor="reason">Anledning</label>
                <select
                  id="reason"
                  name="reason"
                  className="select"
                  required
                  defaultValue=""
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? 'reason-error' : undefined}
                  onInvalid={(e) => {
                    const m = swedishMessage(e.currentTarget, { valueMissing: 'Välj en anledning.' });
                    e.currentTarget.setCustomValidity(m);
                    setReasonError(m);
                  }}
                  onChange={(e) => {
                    e.currentTarget.setCustomValidity('');
                    setReasonError('');
                    setReason(e.currentTarget.value);
                  }}
                  data-testid="select-reason"
                >
                  <option value="" disabled>
                    Välj anledning
                  </option>
                  {REASONS.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
                {reasonError && (
                  <p id="reason-error" className="field-error" role="alert">
                    {reasonError}
                  </p>
                )}
              </div>
              <div className="field">
                <label htmlFor="comment">
                  Vilka varor vill du returnera? <span className="muted">(valfritt)</span>
                </label>
                <textarea id="comment" name="comment" className="textarea" data-testid="input-comment" />
              </div>
              <div className={`field${defect ? ' field--highlight' : ''}`}>
                <label htmlFor="photos">
                  Bilder på varan <span className="muted">(valfritt, max {MAX_FILES})</span>
                </label>
                <p id="photos-hint" className="small muted">
                  {defect
                    ? 'Med en bild på felet, förpackningen och bäst före-datumet kan vi oftast lösa ärendet direkt – utan att du behöver skicka tillbaka något. Utan bild behöver vi i regel få tillbaka varan först, och det tar längre tid.'
                    : 'En bild hjälper oss att hantera returen snabbare.'}
                </p>
                <div className="upload">
                  <input
                    ref={photoInput}
                    id="photos"
                    name="photos"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="upload-input"
                    aria-describedby={fileError ? 'photos-hint photos-error' : 'photos-hint'}
                    onChange={(e) => pickFiles(e.currentTarget)}
                    data-testid="input-photos"
                  />
                  <label
                    htmlFor="photos"
                    className={`upload-zone${dragging ? ' upload-zone--active' : ''}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={dropFiles}
                    data-testid="upload-zone"
                  >
                    <ImagePlus size={28} aria-hidden="true" />
                    <span className="upload-button">{files.length ? 'Byt bilder' : 'Välj bilder'}</span>
                    <span className="upload-hint">eller dra in dem hit · högst {MAX_FILES} bilder</span>
                  </label>
                </div>
                {fileError && (
                  <p id="photos-error" className="field-error" role="alert">
                    {fileError}
                  </p>
                )}
                {files.length > 0 && (
                  <div className="upload-files">
                    <ul aria-label="Valda bilder">
                      {files.map((f) => (
                        <li key={f}>
                          <CheckCircle2 size={16} aria-hidden="true" /> {f}
                        </li>
                      ))}
                    </ul>
                    <button type="button" className="upload-clear" onClick={clearFiles} data-testid="button-clear-photos">
                      <X size={14} aria-hidden="true" /> Ta bort bilderna
                    </button>
                  </div>
                )}
              </div>
              <button type="submit" className="btn btn--primary" disabled={sending} data-testid="button-submit-return">
                {sending ? 'Skickar …' : 'Skicka returanmälan'}
              </button>
              {sendError && (
                <p className="field-error" role="alert" data-testid="text-return-error">
                  {sendError}
                </p>
              )}
            </form>
          )}
        </div>
        <aside className="summary" aria-labelledby="howto">
          <h2 id="howto" className="h2">
            Så går returen till
          </h2>
          <ol className="numbered">
            <li>
              <span>Anmäl returen i formuläret.</span>
            </li>
            <li>
              <span>Packa varorna väl, gärna i originalkartongen.</span>
            </li>
            <li>
              <span>Skicka paketet till adressen du får när du anmält returen, och lämna det hos närmaste ombud.</span>
            </li>
            <li>
              <span>Vi kontrollerar varan. Pengarna, inklusive pant, återbetalas inom 5 vardagar efter att vi tagit emot och godkänt returen.</span>
            </li>
          </ol>
          <p className="small muted">
            Öppnade livsmedel och kosttillskott kan av hygienskäl inte returneras om de inte är felaktiga. Spara kvittot och kollinumret från ombudet.{' '}
            <Link href="/support/retur-och-angerratt" className="text-link">
              Läs villkoren
            </Link>
          </p>
        </aside>
      </div>
    </div>
  );
}
