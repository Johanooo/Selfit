import { useEffect, useRef, useState } from 'react';
import { EMAIL_KINDS, PLACEHOLDERS, type EmailKind, type EmailSettings, type EmailTemplate } from '@/data/emails';
import { PageHeading } from './adminUi';
import { SaveBar } from './storeSettingsViews';
import { OrderAlertSettings } from './orderAlerts';

/**
 * Admin → Inställningar → Mejl till kunden: om mejl fungerar, testmejl, mallar och förhandsvisning.
 */

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(api(path), { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Något gick fel.');
  return data as T;
}

interface MailStatus {
  configured: boolean;
  host: string;
  port: number;
  from: string;
  user: string;
  hasPassword: boolean;
}
type Status = { kind: 'idle' | 'saving' | 'saved' | 'error'; text?: string };

function SetupGuide() {
  return (
    <div className="email-setup">
      <p>
        <strong>Så kopplar du in mejlen (en gång):</strong>
      </p>
      <ol>
        <li>
          Skapa en e-postadress i Hostinger, till exempel <code>order@dindomän.se</code> (hPanel → E-post).
        </li>
        <li>
          Öppna webbplatsens inställningar för Node.js i Hostinger och lägg till de här <strong>miljövariablerna</strong>:
          <table className="email-env">
            <tbody>
              <tr>
                <td>
                  <code>SMTP_HOST</code>
                </td>
                <td>
                  <code>smtp.hostinger.com</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>SMTP_PORT</code>
                </td>
                <td>
                  <code>465</code>
                </td>
              </tr>
              <tr>
                <td>
                  <code>SMTP_USER</code>
                </td>
                <td>e-postadressen, t.ex. order@dindomän.se</td>
              </tr>
              <tr>
                <td>
                  <code>SMTP_PASS</code>
                </td>
                <td>lösenordet till e-postadressen</td>
              </tr>
            </tbody>
          </table>
        </li>
        <li>Publicera om webbplatsen. Kom sedan tillbaka hit och skicka ett testmejl till dig själv.</li>
      </ol>
      <p className="admin-muted">Lösenordet sparas bara i Hostinger, aldrig i databasen eller i backupen.</p>
    </div>
  );
}

export function EmailSettingsView() {
  const [status, setStatus] = useState<MailStatus | null>(null);
  const [saved, setSaved] = useState<EmailSettings | null>(null);
  const [value, setValue] = useState<EmailSettings | null>(null);
  const [kind, setKind] = useState<EmailKind>('order_confirmation');
  const [saveStatus, setSaveStatus] = useState<Status>({ kind: 'idle' });
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const lastField = useRef<keyof EmailTemplate>('intro');

  useEffect(() => {
    call<{ status: MailStatus; templates: EmailSettings }>('GET', '/admin/email')
      .then((d) => {
        setStatus(d.status);
        setSaved(d.templates);
        setValue(d.templates);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const t = value?.[kind];
  // Förhandsvisningen uppdateras en kort stund efter att man slutat skriva.
  useEffect(() => {
    if (!t) return;
    const timer = window.setTimeout(() => {
      call<{ subject: string; html: string }>('POST', '/admin/email/preview', { kind, template: t })
        .then(setPreview)
        .catch(() => undefined);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [kind, t]);

  if (!value || !t) return <p>{error || 'Laddar …'}</p>;
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  const set = (field: keyof EmailTemplate, v: string | boolean) => {
    setValue({ ...value, [kind]: { ...t, [field]: v } });
    if (saveStatus.kind !== 'idle') setSaveStatus({ kind: 'idle' });
  };
  const insert = (key: string) => {
    const field = lastField.current === 'enabled' ? 'intro' : lastField.current;
    const current = String(t[field] ?? '');
    set(field, `${current}${current && !current.endsWith(' ') ? ' ' : ''}${key}`);
  };
  const save = async () => {
    setSaveStatus({ kind: 'saving' });
    try {
      const r = await call<{ templates: EmailSettings }>('PUT', '/admin/email/templates', value);
      setSaved(r.templates);
      setValue(r.templates);
      setSaveStatus({ kind: 'saved', text: 'Sparat. Nästa mejl till kunderna ser ut så här.' });
    } catch (e) {
      setSaveStatus({ kind: 'error', text: (e as Error).message });
    }
  };
  const sendTest = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      await call('POST', '/admin/email/test', { to: testTo, kind });
      setTestMsg({ ok: true, text: `Testmejlet är skickat till ${testTo}. Titta i inkorgen (och skräpposten).` });
    } catch (e) {
      setTestMsg({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };
  const info = EMAIL_KINDS.find((k) => k.kind === kind)!;
  const field = (name: 'subject' | 'heading', label: string) => (
    <div className="admin-field">
      <label htmlFor={`email-${name}`}>{label}</label>
      <input id={`email-${name}`} className="admin-control" value={t[name]} onFocus={() => (lastField.current = name)} onChange={(e) => set(name, e.target.value)} data-testid={`input-email-${name}`} />
    </div>
  );
  const area = (name: 'intro' | 'outro', label: string, hint: string) => (
    <div className="admin-field">
      <label htmlFor={`email-${name}`}>{label}</label>
      <textarea id={`email-${name}`} className="admin-control" rows={4} value={t[name]} onFocus={() => (lastField.current = name)} onChange={(e) => set(name, e.target.value)} data-testid={`input-email-${name}`} />
      <p className="admin-field-hint">{hint}</p>
    </div>
  );

  return (
    <>
      <PageHeading kicker="Inställningar" title="Mejl" description="Mejl till kunden skickas av sig själva när en order betalas, skickas, avbryts eller returneras. Här ändrar du texterna och ser hur de ser ut, och väljer vem i butiken som får mejl om nya ordrar." />
      <OrderAlertSettings />
      {error && (
        <div className="admin-inline-message" role="alert">
          {error}
        </div>
      )}

      <section className="admin-panel">
        <header className="admin-panel-head">
          <div>
            <h2>Utskick</h2>
            <p>{status?.configured ? 'Mejl är inställt och skickas till kunderna.' : 'Mejl är inte inställt än. Inga mejl skickas till kunderna.'}</p>
          </div>
          <span className={`admin-status ${status?.configured ? 'good' : 'warn'}`} data-testid="status-email-configured">
            {status?.configured ? 'Påslaget' : 'Inte inställt'}
          </span>
        </header>
        <div className="admin-panel-body">
          {status?.configured ? (
            <>
              <dl className="email-facts">
                <div>
                  <dt>Skickas från</dt>
                  <dd>{status.from || '–'}</dd>
                </div>
                <div>
                  <dt>Mejlserver</dt>
                  <dd>
                    {status.host}:{status.port}
                  </dd>
                </div>
              </dl>
              {!status.hasPassword && <div className="admin-notice">Lösenordet (SMTP_PASS) saknas i Hostinger. Mejlen kommer troligen inte fram.</div>}
              <form
                className="email-test"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendTest();
                }}
              >
                <div className="admin-field">
                  <label htmlFor="email-test-to">Skicka ett testmejl ({info.name.toLowerCase()})</label>
                  <input id="email-test-to" className="admin-control" type="email" placeholder="din@epost.se" value={testTo} onChange={(e) => setTestTo(e.target.value)} data-testid="input-email-test" />
                </div>
                <button type="submit" className="admin-btn primary" disabled={!testTo.trim() || testing} data-testid="button-email-test">
                  {testing ? 'Skickar …' : 'Skicka testmejl'}
                </button>
              </form>
              {testMsg && <div className={`admin-notice ${testMsg.ok ? 'success' : 'error'}`}>{testMsg.text}</div>}
            </>
          ) : (
            <SetupGuide />
          )}
        </div>
      </section>

      <div className="email-tabs" role="tablist" aria-label="Mejl">
        {EMAIL_KINDS.map((k) => (
          <button key={k.kind} type="button" role="tab" aria-selected={k.kind === kind} className={k.kind === kind ? 'is-on' : ''} onClick={() => setKind(k.kind)} data-testid={`tab-email-${k.kind}`}>
            <strong>{k.name}</strong>
            <span className={`admin-status ${value[k.kind].enabled ? 'good' : ''}`}>{value[k.kind].enabled ? 'På' : 'Av'}</span>
          </button>
        ))}
      </div>

      <div className="admin-grid email-layout">
        <section className="admin-panel">
          <header className="admin-panel-head">
            <div>
              <h2>{info.name}</h2>
              <p>{info.when}</p>
            </div>
          </header>
          <div className="admin-panel-body email-form">
            <label className="email-toggle">
              <input type="checkbox" checked={t.enabled} onChange={(e) => set('enabled', e.target.checked)} data-testid="check-email-enabled" />
              <span>
                <strong>Skicka det här mejlet</strong>
                <small>{t.enabled ? 'Kunden får mejlet automatiskt.' : 'Avstängt. Du kan fortfarande skicka det för hand från ordern.'}</small>
              </span>
            </label>
            {field('subject', 'Ämnesrad')}
            {field('heading', 'Rubrik i mejlet')}
            {area('intro', 'Text överst', 'Tom rad = nytt stycke.')}
            {area('outro', 'Text längst ner', 'Visas efter orderns innehåll.')}
            <div className="email-placeholders">
              <span className="admin-field-hint">Klicka för att lägga in. Byts ut mot riktiga uppgifter i varje mejl:</span>
              <div>
                {PLACEHOLDERS.map((p) => (
                  <button key={p.key} type="button" className="email-chip" title={p.label} onClick={() => insert(p.key)}>
                    {p.key}
                  </button>
                ))}
              </div>
            </div>
            <p className="admin-field-hint">{kind === 'order_returned' ? 'Varorna som kom tillbaka och beloppet som betalas tillbaka' : `Orderns varor, priser, adress${kind === 'order_shipped' ? ', spårningsnummer' : kind === 'order_cancelled' ? ', belopp som betalas tillbaka' : ' och länk till ordern'}`} läggs till av sig själva.</p>
          </div>
        </section>

        <section className="admin-panel email-preview-panel">
          <header className="admin-panel-head">
            <div>
              <h2>Förhandsvisning</h2>
              <p>Med en exempelorder.</p>
            </div>
          </header>
          <div className="email-preview-subject">
            <span>Ämne</span>
            <strong data-testid="text-email-preview-subject">{preview?.subject ?? ''}</strong>
          </div>
          {preview && <iframe className="email-preview-frame" title="Förhandsvisning av mejlet" srcDoc={preview.html} sandbox="" data-testid="frame-email-preview" />}
        </section>
      </div>

      <SaveBar dirty={dirty} status={saveStatus} onSave={() => void save()} onReset={() => saved && setValue(saved)} />
    </>
  );
}
