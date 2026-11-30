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

export function AdminNav({ go, isActive, allowed, testPrefix, label, badges = {} }: { go: (path: string) => void; isActive: (path: string) => boolean; allowed: (path: string) => boolean; testPrefix: string; label: string; badges?: Record<string, number> }) {
  // Bara det rollen får se. Grupper utan några tillåtna sidor döljs helt.
  const visible = navGroups.map((g) => ({ ...g, links: g.links.filter((l) => allowed(l.path)) })).filter((g) => g.links.length > 0);
  const settings = visible.find((g) => g.label === 'Inställningar');
  const main = visible.filter((g) => g !== settings);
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
          {!open && g.links.reduce((n, l) => n + (badges[l.path] ?? 0), 0) > 0 && <span className="admin-nav-badge">{g.links.reduce((n, l) => n + (badges[l.path] ?? 0), 0)}</span>}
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
                {(badges[link.path] ?? 0) > 0 && (
                  <span className="admin-nav-badge" title="Att skicka">
                    {badges[link.path]}
                  </span>
                )}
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
