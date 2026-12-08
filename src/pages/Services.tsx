import { CtaButton } from '../components/Chrome';
import { OFFERS, PROCESS } from '../offers';

export default function Services() {
  return (
    <main className="page">
      <div className="wrap">
        <div className="eyebrow">Services</div>
        <h1>Ways to work together.</h1>
        <p className="lede page-intro">
          Three starting points, each shaped to your business. There are no fixed packages or public prices: every
          project is scoped with you and quoted in a written proposal.
        </p>

        <div className="grid-3">
          {OFFERS.map((offer) => (
            <article key={offer.id} id={offer.id} className="rule-top" style={{ scrollMarginTop: 24 }}>
              <img src={offer.icon} alt="" width={84} height={84} style={{ marginBottom: 12 }} />
              <h2 style={{ marginBottom: 10 }}>{offer.name}</h2>
              <p style={{ margin: '0 0 18px', color: 'var(--t3)' }}>{offer.fit}</p>
              <h3 className="eyebrow" style={{ fontSize: 12, margin: '0 0 12px' }}>
                What it can cover
              </h3>
              <ul className="ticks">
                {offer.covers.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>

        <section className="section" aria-labelledby="process-title">
          <h2 id="process-title">From inquiry to proposal</h2>
          <p className="muted" style={{ maxWidth: '38em', margin: '0 0 32px' }}>
            Whichever starting point fits, the process is the same.{' '}
            <a href="#/how-it-works">How it works, in more detail</a>.
          </p>
          <ol className="steps">
            {PROCESS.map(([title, body]) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="section" aria-labelledby="services-cta">
          <div className="card" style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'center' }}>
            <div style={{ flex: '1 1 320px' }}>
              <h2 id="services-cta" style={{ marginBottom: 8 }}>
                Not sure which fits?
              </h2>
              <p className="muted" style={{ margin: 0 }}>
                You don’t need to choose before you start. Tell me what you’re building and I’ll suggest a starting
                point.
              </p>
            </div>
            <CtaButton href="#/audit">Start a project</CtaButton>
          </div>
        </section>
      </div>
    </main>
  );
}
