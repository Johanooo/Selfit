import type { MouseEvent, ReactNode } from 'react';

/**
 * Gemensamma byggstenar för Admin, så att alla sidor följer samma struktur:
 * sidhuvud (liten rubrik, rubrik, beskrivning, knappar) och rader som går att klicka på.
 */

export function PageHeading({ kicker, title, description, actions, badge }: { kicker: string; title: string; description?: ReactNode; actions?: ReactNode; badge?: ReactNode }) {
  return (
    <div className="admin-page-heading">
      <div>
        <p className="admin-kicker">{kicker}</p>
        <h1>
          {title}
          {badge}
        </h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="admin-actions">{actions}</div>}
    </div>
  );
}

/**
 * Gör hela tabellraden klickbar. Knappar, länkar och fält i raden fungerar som vanligt.
 * Använd: <tr {...rowLink(() => go('/admin/...'))}>
 */
export function rowLink(open: () => void, label?: string) {
  return {
    className: 'admin-row-link',
    tabIndex: 0,
    'aria-label': label,
    onClick: (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('button, a, input, select, textarea, label')) return;
      open();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
        e.preventDefault();
        open();
      }
    },
  };
}

/** Sidor som bara visar exempeldata än. De byggs på riktigt med kassan och lagret. */
export const DEMO_ROUTES: { prefix: string; note: string }[] = [
  { prefix: '/admin/order', note: 'Ordrar kommer när kassan byggs.' },
  { prefix: '/admin/manuella-order', note: 'Manuella ordrar kommer när kassan byggs.' },
  { prefix: '/admin/returer', note: 'Returer kommer när kassan byggs.' },
  { prefix: '/admin/kunder', note: 'Kunder skapas när någon handlar i den riktiga kassan.' },
  { prefix: '/admin/saldo', note: 'Saldot här är exempel. Saldot på produkterna (Katalog → Produkter) är på riktigt.' },
  { prefix: '/admin/inkop', note: 'Inköp kommer med lagret (DSV).' },
  { prefix: '/admin/partier', note: 'Partier och bäst före kommer med lagret (DSV).' },
  { prefix: '/admin/lager', note: 'Lagerkopplingen till DSV är inte byggd än.' },
  { prefix: '/admin/flyttar', note: 'Lagerflyttar kommer med lagret (DSV).' },
  { prefix: '/admin/inventering', note: 'Inventering kommer med lagret (DSV).' },
  { prefix: '/admin/plock-pack', note: 'Plock och pack kommer med lagret.' },
  { prefix: '/admin/eget-lager', note: 'Plock och pack kommer med lagret.' },
  { prefix: '/admin/rapporter', note: 'Rapporterna räknas på riktiga ordrar när kassan finns.' },
  { prefix: '/admin/mejlmallar', note: 'Mejlmallarna sparas inte än. De byggs med kassan.' },
  { prefix: '/admin/omdirigeringar', note: 'Omdirigeringarna sparas inte och används inte av butiken än.' },
  { prefix: '/admin/installningar/roller', note: 'Användare och behörigheter byggs med admin-inloggningen.' },
];

export const demoNoteFor = (route: string) => (route === '/admin' || route === '/admin/' ? 'Siffrorna på översikten är exempel tills kassan och lagret finns.' : DEMO_ROUTES.find((d) => route === d.prefix || route.startsWith(`${d.prefix}/`))?.note);

export function DemoBanner({ note }: { note: string }) {
  return (
    <div className="admin-demo-banner" role="note" data-testid="banner-demo">
      <strong>Exempeldata</strong>
      <span>Den här sidan visar påhittade exempel och sparar inget på riktigt. {note}</span>
    </div>
  );
}
