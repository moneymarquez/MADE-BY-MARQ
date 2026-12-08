import { CtaButton, Header } from '../components/Chrome';
import { FEATURED_WORK } from '../config';
import { OFFERS } from '../offers';

// The approved homepage: one gold scene shared by the masthead and hero,
// a charcoal featured-work band, three ways to work together, and one
// closing inquiry call to action.

const HERO_ALT =
  'Concept artwork: a laptop and a phone on a sunlit gold ledge, both showing the same Canyon Supply outdoor-goods storefront — the homepage on the laptop and its mobile layout on the phone.';

export default function Home() {
  return (
    <main>
      <div className="scene">
        {/* Two renderings of the same art: a panel behind the hero on wide
            screens, a block under the copy on narrow ones. CSS hides one,
            which also removes it from the accessibility tree. */}
        <div className="scene__art">
          <img
            src="/work/canyon-supply-hero-1200.webp"
            srcSet="/work/canyon-supply-hero-760.webp 760w, /work/canyon-supply-hero-1200.webp 1200w"
            sizes="(min-width: 900px) 46vw, 1px"
            width={1200}
            height={1261}
            alt={HERO_ALT}
            fetchPriority="high"
          />
        </div>
        <Header route="/" />
        <section className="wrap" aria-labelledby="hero-title">
          <div className="hero">
            <div className="hero__copy">
              <h1 id="hero-title">
                <span>Good design.</span>
                <span>Better business.</span>
              </h1>
              <p className="hero__sub">Websites, marketing, and automation for businesses ready to grow.</p>
              <div className="hero__actions">
                <CtaButton href="#/audit">Start a project</CtaButton>
                <a href="#/work" className="text-link">
                  View the work
                </a>
              </div>
            </div>
          </div>
        </section>
        <figure className="scene-mobile" style={{ margin: 0 }}>
          <img
            src="/work/canyon-supply-hero-760.webp"
            srcSet="/work/canyon-supply-hero-760.webp 760w, /work/canyon-supply-hero-1200.webp 1200w"
            sizes="(max-width: 899px) 100vw, 1px"
            width={1200}
            height={1261}
            alt={HERO_ALT}
            loading="lazy"
          />
        </figure>
      </div>

      <section className="on-charcoal" aria-labelledby="featured-title">
        <div className="feature" style={{ maxWidth: 1440, margin: '0 auto' }}>
          <div className="feature__copy">
            <div className="eyebrow">Featured work</div>
            <h2 id="featured-title">{FEATURED_WORK.name}</h2>
            <p className="feature__label">{FEATURED_WORK.label}</p>
            <p className="feature__body">{FEATURED_WORK.summary}</p>
            <hr className="feature__rule" />
            <a href="#/work" className="feature__link">
              See the concept
            </a>
          </div>
          <div className="feature__media">
            <img
              src="/work/canyon-supply-feature-1400.webp"
              srcSet="/work/canyon-supply-feature-800.webp 800w, /work/canyon-supply-feature-1400.webp 1400w"
              sizes="(min-width: 900px) 64vw, 100vw"
              width={1400}
              height={612}
              loading="lazy"
              alt="Concept product photo: a tan canvas backpack, a steel water bottle and a Canyon Supply cap on red rock above a desert canyon."
            />
          </div>
        </div>
      </section>

      <section className="offers" aria-labelledby="offers-title">
        <div className="wrap">
          <h2 id="offers-title">Ways to work together</h2>
          <div className="offers__grid">
            {OFFERS.map((offer) => (
              <article key={offer.id} className="offer">
                <img src={offer.icon} alt="" width={116} height={116} loading="lazy" />
                <h3>{offer.name}</h3>
                <p>{offer.summary}</p>
                <a href="#/services" className="text-link">
                  More about {offer.name}
                </a>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="on-charcoal" aria-labelledby="closer-title">
        <div className="wrap closer">
          <h2 id="closer-title">Tell me what you’re building.</h2>
          <p>
            Start with a short questionnaire about your business. I read every answer before we talk, and every
            project is scoped and proposed in writing before any work begins.
          </p>
          <a href="#/audit" className="btn btn-gold">
            Start a project
          </a>
        </div>
      </section>
    </main>
  );
}
