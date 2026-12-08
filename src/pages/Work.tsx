import { CtaButton } from '../components/Chrome';
import { FEATURED_WORK } from '../config';

// Only one project is shown, and it is a concept. Client work appears here
// only with the client's approval and permission to use the assets.

export default function Work() {
  return (
    <main>
      <div className="page" style={{ paddingBottom: 0 }}>
        <div className="wrap">
          <div className="eyebrow">Work</div>
          <h1>{FEATURED_WORK.name}</h1>
          <p className="lede" style={{ maxWidth: '36em', margin: '0 0 18px' }}>
            {FEATURED_WORK.summary} One storefront, designed to feel the same on a laptop and a phone.
          </p>
          {FEATURED_WORK.isConcept && (
            <p className="concept-note">
              {FEATURED_WORK.label} · Canyon Supply is a fictional brand, not a client.
            </p>
          )}
        </div>
      </div>

      <figure style={{ margin: 'clamp(32px,4vw,56px) 0 0', background: 'var(--scene-gold)' }}>
        <img
          src="/work/canyon-supply-hero-1200.webp"
          srcSet="/work/canyon-supply-hero-760.webp 760w, /work/canyon-supply-hero-1200.webp 1200w"
          sizes="(min-width: 1000px) 900px, 100vw"
          width={1200}
          height={1261}
          style={{ display: 'block', width: '100%', maxWidth: 900, height: 'auto', margin: '0 auto' }}
          alt="Concept artwork: the Canyon Supply storefront on a laptop and a phone. Both show the headline “Gear for farther days.”, a hiker in a red-rock canyon and a “Shop the collection” button; the laptop adds links to Packs, Camp and Shelter."
        />
      </figure>

      <div className="page" style={{ paddingTop: 0 }}>
        <div className="wrap">
          <div className="grid-2 section">
            <section>
              <h2>The idea</h2>
              <p className="muted">
                Canyon Supply is an imagined outdoor goods shop. The concept shows how a small brand can look
                established online: a strong photograph, one clear headline, and a single next step.
              </p>
              <p className="muted">
                It is here to show the kind of storefront work I do. It is not a record of a client project, and no
                results are claimed for it.
              </p>
            </section>
            <section>
              <h2>What it shows</h2>
              <ul className="ticks">
                <li>Desktop and phone layouts designed together, so the brand feels the same on both</li>
                <li>Collection entry points (Packs, Camp, Shelter) that get shoppers to products in one tap</li>
                <li>A single, visible call to action instead of competing banners</li>
                <li>Photography and type that carry the brand without extra decoration</li>
              </ul>
            </section>
          </div>

          <figure style={{ margin: 'clamp(44px,6vw,80px) 0 0' }}>
            <img
              src="/work/canyon-supply-feature-1400.webp"
              srcSet="/work/canyon-supply-feature-800.webp 800w, /work/canyon-supply-feature-1400.webp 1400w"
              sizes="(min-width: 1240px) 1160px, 100vw"
              width={1400}
              height={612}
              loading="lazy"
              style={{ display: 'block', width: '100%', height: 'auto' }}
              alt="Concept product photo: a tan canvas backpack, a steel water bottle and a Canyon Supply cap on red rock above a desert canyon."
            />
            <figcaption className="note" style={{ marginTop: 10 }}>
              Concept product photography for the Canyon Supply storefront.
            </figcaption>
          </figure>

          <section className="section" aria-labelledby="client-work">
            <div className="rule-top grid-2">
              <div>
                <h2 id="client-work">Client work</h2>
                <p className="muted" style={{ margin: 0 }}>
                  Client projects are published here only with the client’s approval. If you would like to see work
                  closer to your business, ask on the intro call.
                </p>
              </div>
              <div style={{ alignSelf: 'center' }}>
                <CtaButton href="#/audit">Start a project</CtaButton>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
