import { navGroups } from './mockData';
import { demoNoteFor } from './adminUi';

/**
 * Admin-menyn, som i Shopify: bara huvudrubrikerna syns. Den grupp man är i fälls ut och visar
 * sina underval. Ett klick på en rubrik öppnar gruppens första sida. Inställningar ligger längst ner.
 */

const GROUP_ICONS: Record<string, string> = {
  Översikt: '◫',
  Försäljning: '▣',
  Marknadsföring: '★',
  Katalog: '▤',
  Innehåll: '▭',
  Lager: '▦',
  Rapporter: '▥',
  Inställningar: '⚙',
};

type Group = (typeof navGroups)[number];

export function AdminNav({ go, isActive, testPrefix, label }: { go: (path: string) => void; isActive: (path: string) => boolean; testPrefix: string; label: string }) {
  const settings = navGroups.find((g) => g.label === 'Inställningar');
  const main = navGroups.filter((g) => g !== settings);
  const testId = (path: string) => `${testPrefix}-${path.split('/').filter(Boolean).join('-')}`;

  const renderGroup = (g: Group) => {
    const open = g.links.some((l) => isActive(l.path));
    const single = g.links.length === 1;
    const first = g.links[0];
    const id = `admin-nav-${g.label.toLowerCase().replace(/[^a-zåäö]/g, '')}-${testPrefix}`;
    return (
      <div className={`admin-nav-group${open ? ' is-open' : ''}`} key={g.label}>
        <button
          type="button"
          className="admin-nav-link admin-nav-top"
          aria-current={single && open ? 'page' : undefined}
          aria-expanded={single ? undefined : open}
          aria-controls={single ? undefined : id}
          onClick={() => go(first.path)}
          data-testid={single ? testId(first.path) : `${testPrefix}-group-${g.label.toLowerCase()}`}
        >
          <span className="admin-nav-icon" aria-hidden="true">
            {GROUP_ICONS[g.label] ?? first.icon}
          </span>
          {g.label}
          {!single && (
            <span className="admin-nav-chevron" aria-hidden="true">
              {open ? '▾' : '▸'}
            </span>
          )}
        </button>
        {!single && open && (
          <div className="admin-nav-sub" id={id}>
            {g.links.map((link) => (
              <button
                className="admin-nav-link admin-nav-sublink"
                key={link.path}
                aria-current={isActive(link.path) ? 'page' : undefined}
                onClick={() => go(link.path)}
                data-testid={testId(link.path)}
              >
                {link.label}
                {demoNoteFor(link.path) && <span className="admin-nav-demo" title="Visar exempeldata, sparar inget än">exempel</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <nav className="admin-nav" aria-label={label}>
      <div className="admin-nav-main">{main.map(renderGroup)}</div>
      {settings && <div className="admin-nav-bottom">{renderGroup(settings)}</div>}
    </nav>
  );
}
