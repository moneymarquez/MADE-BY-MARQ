import { Wordmark } from '../components/Chrome';
import { OfferIcon } from '../components/OfferIcon';
import { FEATURED_WORK, SITE_NAME } from '../config';
import { OFFERS } from '../offers';

// The approved homepage, reproduced from the owner's reference mockup
// (docs/revamp/fidelity/reference-approved.jpg). From 900 px up every element sits at
// the mockup's own coordinates, scaled by --u (1 mockup pixel), so the page
// keeps the mockup's composition at 1024, 1280 and 1440 px. Below 900 px the
// same markup reflows into a stacked layout. Styles: `.ref` in index.css.

const HERO_ALT =
  'Concept artwork: a laptop and a phone on a sunlit gold ledge, both showing the same Canyon Supply outdoor-goods storefront — the homepage on the laptop and its mobile layout on the phone.';

/** Primary navigation as the reference shows it: Work, Services, About. */
const HOME_NAV: [href: string, label: string][] = [
  ['/work', 'Work'],
  ['/services', 'Services'],
  ['/about', 'About'],
];

export default function Home() {
  return (
    <main className="ref">
      <div className="ref-hero">
        <div className="ref-frame ref-hero__frame">
          <img
            className="ref-hero__art"
            src="/work/hero-scene-1680.webp"
            srcSet="/work/hero-scene-760.webp 760w, /work/hero-scene-1100.webp 1100w, /work/hero-scene-1680.webp 1680w"
            sizes="(min-width: 900px) 82vw, 100vw"
            width={1685}
            height={1261}
            alt={HERO_ALT}
            fetchPriority="high"
          />
          <header className="ref-head">
            <a href="#/" className="ref-head__home" aria-label={`${SITE_NAME}, home`}>
              <Wordmark width={640} height={148} />
            </a>
            <nav className="ref-head__nav" aria-label="Primary">
              {HOME_NAV.map(([href, label]) => (
                <a key={href} href={`#${href}`}>
                  {label}
                </a>
              ))}
            </nav>
            <hr className="ref-head__rule" />
          </header>
          <section className="ref-hero__copy" aria-labelledby="hero-title">
            <h1 id="hero-title" className="ref-h1">
              <span>Good design.</span> <span>Better business.</span>
            </h1>
            <p className="ref-hero__sub">Websites, marketing, and automation for businesses ready to grow.</p>
            {/* D-16: the quiz is the front door; the full audit stays as
                the deeper step (the closer below and the quiz result). */}
            <a href="#/quiz" className="ref-cta">
              <span className="ref-cta__label">Get my bottleneck</span>
              <span className="ref-cta__arrow" aria-hidden="true">
                <svg viewBox="0 0 28 18" fill="none">
                  <path d="M1 9h25M18 1.5L26 9l-8 7.5" stroke="currentColor" strokeWidth="2.2" />
                </svg>
              </span>
            </a>
            <a href="#/work" className="ref-hero__view">
              View the work
            </a>
          </section>
        </div>
      </div>

      <section className="ref-feature" aria-labelledby="featured-title">
        <div className="ref-frame ref-feature__frame">
          <div className="ref-feature__copy">
            <p className="ref-feature__eyebrow">Featured work</p>
            <h2 id="featured-title">
              <span>Canyon</span> <span>Supply</span>
            </h2>
            <p className="ref-feature__label">{FEATURED_WORK.label}</p>
            <p className="ref-feature__body">{FEATURED_WORK.summary}</p>
            <span className="ref-feature__accent" aria-hidden="true" />
          </div>
          <img
            className="ref-feature__photo"
            src="/work/canyon-supply-feature-1400.webp"
            srcSet="/work/canyon-supply-feature-800.webp 800w, /work/canyon-supply-feature-1400.webp 1400w"
            sizes="(min-width: 900px) 67vw, 100vw"
            width={1400}
            height={612}
            loading="lazy"
            alt="Concept product photo: a tan canvas backpack, a steel water bottle and a Canyon Supply cap on red rock above a desert canyon."
          />
        </div>
      </section>

      <section className="ref-offers" aria-labelledby="offers-title">
        <div className="ref-frame ref-offers__frame">
          <h2 id="offers-title">Ways to work together</h2>
          <div className="ref-offers__grid">
            {OFFERS.map((offer) => (
              <article key={offer.id} className={`ref-offer ref-offer--${offer.id}`}>
                <a href="#/services" className="ref-offer__link">
                  <span className="ref-offer__icon">
                    <OfferIcon id={offer.id} />
                  </span>
                  <h3>{withPlainAmpersand(offer.name)}</h3>
                </a>
                <p>
                  {offer.summaryLines.map((text) => (
                    <span key={text}>{text} </span>
                  ))}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="ref-closer" aria-labelledby="closer-title">
        <div className="ref-frame ref-closer__frame">
          <h2 id="closer-title">Tell me what you’re building.</h2>
          <a href="#/audit" className="ref-closer__btn">
            Start a project
          </a>
        </div>
      </section>
    </main>
  );
}

/** Fraunces draws a decorative "&" at display sizes; the reference shows a
 *  plain one, which Fraunces draws at its smallest optical size. */
function withPlainAmpersand(name: string) {
  const [before, after] = name.split(' & ');
  if (after === undefined) return name;
  return (
    <>
      {before} <span className="ref-amp">&amp;</span> {after}
    </>
  );
}
