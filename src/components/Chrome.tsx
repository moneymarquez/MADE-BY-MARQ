import { CONTACT_EMAIL, LOCATION, PARTNER_LOGIN_HREF, SITE_NAME } from '../config';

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

/** Footer. Home uses the reference's compact footer (wordmark, line, three
 *  links); inner pages keep the fuller footer so How it works and Contact
 *  stay reachable from every page. */
export function Footer({ variant = 'full' }: { variant?: 'home' | 'full' }) {
  if (variant === 'home') {
    return (
      <footer className="ref-foot">
        <div className="ref-frame ref-foot__frame">
          <hr className="ref-foot__rule" />
          <a href="#/" className="ref-foot__home" aria-label={`${SITE_NAME}, home`}>
            <img className="wordmark" src="/brand/wordmark-cream.png" alt={SITE_NAME} width={640} height={148} />
          </a>
          <p className="ref-foot__tag">Independent web design and business growth studio.</p>
          <nav className="ref-foot__nav" aria-label="Footer">
            <a href="#/work">Work</a>
            <a href="#/services">Services</a>
            <a href="#/about">About</a>
            <a href={PARTNER_LOGIN_HREF} className="ref-foot__partner">Partner Login</a>
          </nav>
        </div>
      </footer>
    );
  }
  return (
    <footer className="site-footer on-charcoal">
      <div className="wrap">
        <div className="site-footer__bar">
          <a href="#/" aria-label={`${SITE_NAME}, home`}>
            <Wordmark width={118} height={27} />
          </a>
          <span className="site-footer__tag">Independent web design and business growth studio.</span>
          <nav aria-label="Footer">
            <a href="#/work">Work</a>
            <a href="#/services">Services</a>
            <a href="#/about">About</a>
            <a href="#/how-it-works">How it works</a>
            <a href="#/contact">Contact</a>
          </nav>
        </div>
        <div className="site-footer__meta">
          <span>
            {LOCATION} · <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </span>
          <a href={PARTNER_LOGIN_HREF} className="site-footer__partner">Partner Login</a>
        </div>
      </div>
    </footer>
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
