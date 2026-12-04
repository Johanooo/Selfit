import { useEffect, useState } from 'react';

/**
 * Admin → Produkt → Rekommendationer.
 * "Passar bra med" väljs för hand (merförsäljning). "Liknande produkter" är automatiskt
 * (samma underkategori) om inget väljs. "Mer från varumärket" är alltid automatiskt.
 */

/** Samma antal som butiken visar i en rad. */
export const MAX_RECOMMENDATIONS = 4;

export interface ProductOption {
  id: string;
  name: string;
  brand: string;
  status: 'draft' | 'published' | 'archived';
}

const api = (path: string) => `${import.meta.env.BASE_URL.replace(/\/$/, '')}/api${path}`;

function Picker({
  id,
  label,
  value,
  options,
  selfId,
  onChange,
}: {
  id: string;
  label: string;
  value: string[];
  options: ProductOption[];
  selfId?: string;
  onChange: (next: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const byId = (x: string) => options.find((o) => o.id === x);
  const full = value.length >= MAX_RECOMMENDATIONS;
  const q = query.trim().toLowerCase();
  const matches = q
    ? options.filter((o) => o.id !== selfId && o.status !== 'archived' && !value.includes(o.id) && `${o.name} ${o.brand}`.toLowerCase().includes(q)).slice(0, 8)
    : [];
  const move = (i: number, to: number) => {
    const next = [...value];
    const [item] = next.splice(i, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  return (
    <div className="pf-recs" data-testid={`recommendations-${id}`}>
      {value.length > 0 && (
        <ol className="pf-recs-list">
          {value.map((x, i) => {
            const o = byId(x);
            return (
              <li key={x} data-testid={`row-recommendation-${id}-${i}`}>
                <span className="pf-recs-name">
                  {o?.name ?? 'Okänd produkt'}
                  {o && o.status !== 'published' && <small> ({o.status === 'draft' ? 'utkast, visas inte' : 'arkiverad, visas inte'})</small>}
                </span>
                <span className="pf-recs-actions">
                  <button type="button" className="pf-link" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Flytta ${o?.name ?? 'produkten'} upp`}>
                    Upp
                  </button>
                  <button type="button" className="pf-link" disabled={i === value.length - 1} onClick={() => move(i, i + 1)} aria-label={`Flytta ${o?.name ?? 'produkten'} ner`}>
                    Ner
                  </button>
                  <button type="button" className="pf-link danger" onClick={() => onChange(value.filter((y) => y !== x))} aria-label={`Ta bort ${o?.name ?? 'produkten'}`} data-testid={`button-remove-recommendation-${id}-${i}`}>
                    Ta bort
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {full ? (
        <p className="pf-help">Du har valt {MAX_RECOMMENDATIONS} produkter, lika många som visas i butiken. Ta bort en för att välja en annan.</p>
      ) : (
        <div className="pf-recs-search">
          <label htmlFor={`recs-${id}`} className="pf-label">
            {label}
          </label>
          <input
            id={`recs-${id}`}
            className="pf-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Sök på produktnamn eller varumärke"
            autoComplete="off"
            data-testid={`input-search-recommendation-${id}`}
          />
          {q && (
            <ul className="pf-recs-matches" role="list">
              {matches.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange([...value, o.id]);
                      setQuery('');
                    }}
                    data-testid={`button-add-recommendation-${id}-${o.id}`}
                  >
                    {o.name} <small>{o.brand}</small>
                  </button>
                </li>
              ))}
              {!matches.length && <li className="pf-help">Ingen produkt matchar.</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function RecommendationsCard({
  selfId,
  brandName,
  pairsWith,
  similar,
  onChange,
}: {
  selfId?: string;
  brandName?: string;
  pairsWith: string[];
  similar: string[];
  onChange: (key: 'pairsWith' | 'similar', next: string[]) => void;
}) {
  const [options, setOptions] = useState<ProductOption[]>([]);
  const [manualSimilar, setManualSimilar] = useState(similar.length > 0);
  useEffect(() => {
    fetch(api('/admin/products'))
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: ProductOption[]) => setOptions(rows.map(({ id, name, brand, status }) => ({ id, name, brand, status }))))
      .catch(() => undefined);
  }, []);

  return (
    <>
      <p className="pf-help">Raderna visas längst ner på produktsidan. En rad utan produkter visas inte. Samma produkt visas bara i en rad.</p>

      <div className="pf-recs-block">
        <h3 className="pf-recs-title">Passar bra med</h3>
        <p className="pf-help">Produkter som kunden kan vilja köpa till, till exempel en shaker till ett proteinpulver. 2–4 produkter brukar vara lagom.</p>
        <Picker id="pairs" label="Lägg till produkt" value={pairsWith} options={options} selfId={selfId} onChange={(next) => onChange('pairsWith', next)} />
      </div>

      <div className="pf-recs-block">
        <h3 className="pf-recs-title">Liknande produkter</h3>
        <div className="pf-recs-mode" role="radiogroup" aria-label="Liknande produkter">
          <label className="pf-toggle">
            <input
              type="radio"
              name="similar-mode"
              checked={!manualSimilar}
              onChange={() => {
                setManualSimilar(false);
                onChange('similar', []);
              }}
              data-testid="radio-similar-auto"
            />
            Automatiskt: andra produkter i samma underkategori
          </label>
          <label className="pf-toggle">
            <input type="radio" name="similar-mode" checked={manualSimilar} onChange={() => setManualSimilar(true)} data-testid="radio-similar-manual" />
            Välj själv
          </label>
        </div>
        {manualSimilar && <Picker id="similar" label="Lägg till produkt" value={similar} options={options} selfId={selfId} onChange={(next) => onChange('similar', next)} />}
        {manualSimilar && !similar.length && <p className="pf-help">Inga produkter valda än. Tills du väljer visas den automatiska raden.</p>}
      </div>

      <div className="pf-recs-block">
        <h3 className="pf-recs-title">Mer från {brandName || 'varumärket'}</h3>
        <p className="pf-help">Automatiskt: andra produkter från samma varumärke. Inget att välja.</p>
      </div>
    </>
  );
}
