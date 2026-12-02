import { Link } from 'wouter';
import { useSettings } from '@/state/settings';
import { Logo } from '@/components/Logo';
import { visibleCategories } from '@/data/taxonomy';
import { useCookies } from '@/state/cookies';
import { SOCIAL_ICONS, SOCIAL_NETWORKS } from '@/data/marketing';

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
