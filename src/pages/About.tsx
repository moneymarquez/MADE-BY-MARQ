import { CtaButton } from '../components/Chrome';
import { LOCATION } from '../config';

export default function About() {
  return (
    <main className="page">
      <div className="wrap">
        <div className="eyebrow">About</div>
        <h1>Who you’re actually hiring.</h1>

        <div className="grid-2" style={{ alignItems: 'start', marginTop: 'clamp(28px,4vw,48px)' }}>
          {/* No portrait yet. Rather than ship an empty "photo goes here"
              frame, this panel carries the studio's one-line positioning.
              Swap in an approved portrait when there is one. */}
          <div
            className="on-charcoal"
            style={{
              padding: 'clamp(28px,4vw,48px)',
              display: 'flex',
              flexDirection: 'column',
              gap: 22,
              justifyContent: 'space-between',
              minHeight: 'min(70vw, 420px)',
            }}
          >
            <img src="/brand/wordmark-cream.png" alt="" width={220} height={51} style={{ height: 'auto' }} />
            <p
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: 'clamp(26px,2.6vw,36px)',
                lineHeight: 1.15,
                letterSpacing: '-0.02em',
                margin: 0,
              }}
            >
              Independent web design and business growth studio.
            </p>
            <div style={{ height: 4, width: 62, background: 'var(--gold)' }} />
          </div>

          <div>
            <h2>Cristopher Marquez</h2>
            <p className="lede" style={{ marginTop: 0 }}>
              I’m the founder of Made by Marq, based in {LOCATION}. I work with owners directly: no account team, no
              handoff after the sale.
            </p>
            <p className="muted">
              I design and build websites, storefronts and the marketing around them. Just as often, the job is the
              system behind the site: how a lead gets followed up, how an order moves, which task someone repeats
              every week that a small automation could take over.
            </p>
            <p className="muted">
              Before I suggest anything, I want to understand how your business makes money, who your customers are,
              and where people drop off. That’s why every project starts with the same questionnaire, and why the work
              looks different for a shop than for a service business.
            </p>
            <p className="muted" style={{ marginBottom: 30 }}>
              If you’re deciding whether to work with me, start a project. It takes a few minutes, and you’ll come
              away with a clearer picture of your business either way.
            </p>
            <CtaButton href="#/audit">Start a project</CtaButton>
          </div>
        </div>
      </div>
    </main>
  );
}
