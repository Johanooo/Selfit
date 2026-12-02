import { Link } from 'wouter';
import { useSettings } from '@/state/settings';
import { Logo } from '@/components/Logo';
import { visibleCategories } from '@/data/taxonomy';
import { useCookies } from '@/state/cookies';
import { SOCIAL_NETWORKS } from '@/data/marketing';

/** Enkla ikoner för sociala medier (egna SVG, inga extra paket). */
const SOCIAL_ICONS: Record<string, string> = {
  instagram: 'M12 2.2c3.2 0 3.6 0 4.8.1 3.3.1 4.8 1.7 4.9 4.9.1 1.3.1 1.6.1 4.8s0 3.6-.1 4.8c-.1 3.2-1.7 4.8-4.9 4.9-1.3.1-1.6.1-4.8.1s-3.6 0-4.8-.1c-3.3-.1-4.8-1.7-4.9-4.9C2.2 15.6 2.2 15.2 2.2 12s0-3.6.1-4.8C2.4 3.9 3.9 2.4 7.2 2.3 8.4 2.2 8.8 2.2 12 2.2zm0 4.7a5.1 5.1 0 1 0 0 10.2 5.1 5.1 0 0 0 0-10.2zm0 8.4a3.3 3.3 0 1 1 0-6.6 3.3 3.3 0 0 1 0 6.6zm5.3-9.8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z',
  facebook: 'M13.5 21.9v-7.8h2.6l.4-3h-3V9.2c0-.9.3-1.5 1.6-1.5h1.6V5c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.9v3h2.6v7.8C5.7 21.2 2 17 2 12 2 6.5 6.5 2 12 2s10 4.5 10 10c0 5-3.7 9.2-8.5 9.9z',
  tiktok: 'M16.6 2h-3.3v13.4a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9.2a6.2 6.2 0 1 0 5.3 6.2V8.6a7.9 7.9 0 0 0 4.4 1.4V6.7a4.6 4.6 0 0 1-4.4-4.7z',
  youtube: 'M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4a2.5 2.5 0 0 0-1.8 1.8C2 8.8 2 12 2 12s0 3.2.4 4.8a2.5 2.5 0 0 0 1.8 1.8c1.6.4 7.8.4 7.8.4s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8c.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8zM10 15V9l5.2 3L10 15z',
};

export function Footer() {
  const { openDialog } = useCookies();
  const { company, marketing } = useSettings();
  const socials = SOCIAL_NETWORKS.filter((n) => marketing?.social?.[n.key]);
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div className="stack-4">
            <Logo footer />
            <p className="muted small">
              Träning, hälsa och kroppsvård som är lätt att förstå. Tydliga priser, ärliga innehållsförteckningar och en
              kundtjänst som svarar.
            </p>
            <p className="small">
              <strong>Kundtjänst</strong>
              <br />
              <span className="muted">
                {company.hours} · {company.phone}
              </span>
            </p>
            {socials.length > 0 && (
              <ul className="footer-social" aria-label="Följ oss">
                {socials.map((n) => (
                  <li key={n.key}>
                    <a href={marketing.social[n.key]} target="_blank" rel="noopener noreferrer me" aria-label={`SELFIT på ${n.label}`} data-testid={`link-social-${n.key}`}>
                      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
                        <path d={SOCIAL_ICONS[n.key]} />
                      </svg>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <nav aria-labelledby="f-shop">
            <h2 id="f-shop">Sortiment</h2>
            <ul>
              {visibleCategories().map((c) => (
                <li key={c.slug}>
                  <Link href={`/kategori/${c.slug}`}>{c.name}</Link>
                </li>
              ))}
              <li>
                <Link href="/kollektion/pwo-plus">PWO+</Link>
              </li>
              <li>
                <Link href="/kollektion/bastsaljare">Bästsäljare</Link>
              </li>
              <li>
                <Link href="/varumarke/selfit">Varumärket SELFIT</Link>
              </li>
            </ul>
          </nav>
          <nav aria-labelledby="f-help">
            <h2 id="f-help">Kundservice</h2>
            <ul>
              <li>
                <Link href="/support/kontakt">Kontakt</Link>
              </li>
              <li>
                <Link href="/support/om-selfit">Om SELFIT</Link>
              </li>
              <li>
                <Link href="/support/frakt-och-leverans">Frakt och leverans</Link>
              </li>
              <li>
                <Link href="/support/retur-och-angerratt">Retur och ångerrätt</Link>
              </li>
              <li>
                <Link href="/ordersparning">Spåra order</Link>
              </li>
              <li>
                <Link href="/retur">Anmäl retur</Link>
              </li>
              <li>
                <Link href="/support/vanliga-fragor">Vanliga frågor</Link>
              </li>
            </ul>
          </nav>
          <nav aria-labelledby="f-legal">
            <h2 id="f-legal">Villkor</h2>
            <ul>
              <li>
                <Link href="/support/kopvillkor">Köpvillkor</Link>
              </li>
              <li>
                <Link href="/support/integritet">Integritetspolicy</Link>
              </li>
              <li>
                <Link href="/support/cookies">Om cookies</Link>
              </li>
              <li>
                <button type="button" className="footer-link-btn" onClick={openDialog} data-testid="button-cookie-settings">
                  Cookieinställningar
                </button>
              </li>
            </ul>
          </nav>
        </div>
        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} {company.legalName} · Org.nr {company.orgNr}</span>
        </div>
      </div>
    </footer>
  );
}
