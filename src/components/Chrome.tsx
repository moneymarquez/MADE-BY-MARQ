import { CONTACT_EMAIL, INSTAGRAM_URL, PARTNER_LOGIN_HREF, SITE_NAME } from '../config';
import { OFFERS } from '../offers';
import './Footer.css';

// Header, footer, and the wordmark they share.

/** The supplied black wavy wordmark. Two pre-rendered colourways ship
 *  (charcoal and cream, transparent PNG); CSS shows the one that suits the
 *  surface, so the mark never sits in a box. */
export function Wordmark({ width, height }: { width: number; height: number }) {
  return (
    <>
      <img
        className="wordmark wordmark--charcoal"
        src="/brand/wordmark-charcoal.png"
        alt={SITE_NAME}
        width={width}
        height={height}
      />
      <img
        className="wordmark wordmark--cream"
        src="/brand/wordmark-cream.png"
        alt={SITE_NAME}
        width={width}
        height={height}
      />
    </>
  );
}

/** Primary navigation. Every entry points at a route that exists, and the
 *  project inquiry lives in page calls to action rather than the bar. */
const NAV: [href: string, label: string][] = [
  ['/work', 'Work'],
  ['/services', 'Services'],
  ['/learn', 'Learn'],
  ['/about', 'About'],
  ['/contact', 'Contact'],
];

export function Header({ route }: { route: string }) {
  const current = route === '/how-it-works' ? '/services' : route;
  return (
    <header className="site-header">
      <div className="wrap">
        <div className="site-header__bar">
          <a href="#/" className="site-header__home" aria-label={`${SITE_NAME}, home`}>
            <Wordmark width={210} height={49} />
          </a>
          <nav className="site-nav" aria-label="Primary">
            {NAV.map(([href, label]) => (
              <a key={href} href={`#${href}`} aria-current={current === href ? 'page' : undefined}>
                {label}
              </a>
            ))}
          </nav>
        </div>
      </div>
    </header>
  );
}

/** Footer, one for every page: a closing call to action, a four-column
 *  directory (studio, navigate, services, connect) and a legal bar. Only real
 *  routes and details from config.ts appear; anything not set up yet (the
 *  Learn tab, an Instagram handle) shows as "Soon" instead of a dead link. */
export function Footer({ variant = 'full' }: { variant?: 'home' | 'full' }) {
  const year = new Date().getFullYear();
  return (
    <footer className={'mf on-charcoal' + (variant === 'home' ? ' mf--home' : '')}>
      <div className="mf__wrap">
        <section className="mf-cta" aria-labelledby="mf-cta-title">
          <div className="mf-cta__copy">
            <p className="mf-eyebrow">Have an idea or a product?</p>
            <h2 id="mf-cta-title">Turn your idea into a sellable reality.</h2>
            <p className="mf-cta__sub">
              You don’t need an established business. Bring the idea or the product, and I’ll build the brand, the
              storefront and the launch that get it selling.
            </p>
          </div>
          <div className="mf-cta__actions">
            <a href="#/launch" className="mf-btn mf-btn--gold">
              Launch my idea
              <svg viewBox="0 0 28 18" fill="none" aria-hidden="true">
                <path d="M1 9h25M18 1.5L26 9l-8 7.5" stroke="currentColor" strokeWidth="2.2" />
              </svg>
            </a>
            <a href="#/quiz" className="mf-cta__alt">
              Already running? <span>Find your bottleneck</span>
            </a>
          </div>
        </section>

        <div className="mf-grid">
          <div className="mf-brand">
            <a href="#/" className="mf-brand__home" aria-label={`${SITE_NAME}, home`}>
              <img className="wordmark" src="/brand/wordmark-cream.png" alt={SITE_NAME} width={640} height={148} />
            </a>
            <p className="mf-brand__line">Independent web design and business growth studio. Websites, marketing and automation for businesses ready to grow.</p>
          </div>

          <nav className="mf-col" aria-labelledby="mf-nav">
            <h3 id="mf-nav">Navigate</h3>
            <ul>
              <li><a href="#/work">Work</a></li>
              <li><a href="#/services">Services</a></li>
              <li><a href="#/how-it-works">How it works</a></li>
              <li><a href="#/about">About</a></li>
              <li><a href="#/contact">Contact</a></li>
              <li><a href="#/learn">Learn</a></li>
            </ul>
          </nav>

          <nav className="mf-col" aria-labelledby="mf-services">
            <h3 id="mf-services">Services</h3>
            <ul>
              <li><a href="#/launch">Create a Business</a></li>
              {OFFERS.map((o) => (
                <li key={o.id}><a href="#/services">{o.name}</a></li>
              ))}
              <li><a href="#/quiz">Bottleneck check</a></li>
            </ul>
          </nav>

          <div className="mf-col">
            <h3>Connect</h3>
            <ul>
              <li><a href={`mailto:${CONTACT_EMAIL}`}>Email Cristopher</a></li>
              <li><a href="#/contact">Contact page</a></li>
              <li><a href={PARTNER_LOGIN_HREF}>Partner Login</a></li>
            </ul>
            <div className="mf-social">
              {INSTAGRAM_URL ? (
                <a href={INSTAGRAM_URL} className="mf-social__btn" target="_blank" rel="noopener noreferrer">
                  <InstagramIcon /> Instagram
                </a>
              ) : (
                <span className="mf-social__btn is-soon" title="Instagram is coming soon">
                  <InstagramIcon /> Instagram <em>Soon</em>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="mf-legal">
          <span>© {year} {SITE_NAME}.<span className="mf-legal__rights"> All rights reserved.</span></span>
          <a href="#/" className="mf-top" onClick={toTop}>
            Back to top
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 10.5V2M2 5.5L6 1.5l4 4" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
          </a>
        </div>
      </div>
    </footer>
  );
}

function toTop(e: React.MouseEvent) {
  e.preventDefault();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function InstagramIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="2.5" y="2.5" width="15" height="15" rx="4.2" />
      <circle cx="10" cy="10" r="3.6" />
      <circle cx="14.6" cy="5.4" r="0.6" fill="currentColor" />
    </svg>
  );
}

/** The approved hero button: charcoal block, cream label, separate arrow
 *  panel. Used wherever the page's one primary action is "Start a project". */
export function CtaButton({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} className="cta">
      <span className="cta__label">{children}</span>
      <span className="cta__arrow" aria-hidden="true">
        <svg width="30" height="20" viewBox="0 0 30 20" fill="none">
          <path d="M1 10h26M19 2l8 8-8 8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square" />
        </svg>
      </span>
    </a>
  );
}
