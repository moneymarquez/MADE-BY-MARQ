import type { CSSProperties } from 'react';
import { Sweep } from '../components/Sweep';
import { CASE_STUDIES, SHOW_PROOF } from '../config';

// Copy is verbatim from the design spec.

const section: CSSProperties = { maxWidth: 1160, margin: '0 auto', padding: 'clamp(56px,9cqw,96px) 20px 0' };

const eyebrow: CSSProperties = {
  fontSize: 12,
  letterSpacing: '0.22em',
  textTransform: 'uppercase',
  color: 'var(--label)',
  fontWeight: 600,
};

const primaryCta: CSSProperties = {
  fontFamily: 'var(--font-heading)',
  fontWeight: 700,
  fontSize: 18,
  padding: '0 30px',
  minHeight: 60,
  borderRadius: 12,
};

const WHAT_WE_DO = [
  {
    n: '01',
    title: 'Get Found',
    body: 'Google Business Profile setup and optimization, local search, review generation, directory listings (Yelp, Apple Maps, Bing).',
  },
  {
    n: '02',
    title: 'Get Seen',
    body: 'Content creation and posting 3–5x a week, community management, content repurposing across platforms.',
  },
  { n: '03', title: 'Get Them Back', body: 'Promo design, loyalty programs, referral programs, email marketing.' },
  { n: '04', title: "Know What's Working", body: 'Google Analytics setup, KPI dashboards, monthly performance reports.' },
];

const WHY = [
  { h: 'You talk to me, not an account manager.', p: 'One person, start to finish.' },
  {
    h: 'Priced for local businesses.',
    p: "Most agencies quote $2,500–$5,000 a month for this scope. That's not who this is for.",
  },
  {
    h: 'You see everything.',
    p: 'Every client gets a live dashboard: what was posted, what it reached, what it produced.',
  },
  {
    h: 'Built on a real system.',
    p: 'Every engagement starts with the same diagnostic — unit economics, positioning, funnel, retention — not a guess about what might work.',
  },
];

const PAINS = [
  '“People who try us love us — but not enough people try us.”',
  '“I’m posting, but nothing’s happening.”',
  '“I don’t know what’s actually working.”',
];

export default function Home() {
  return (
    <main>
      <section style={{ position: 'relative', overflow: 'hidden', borderBottom: '1px solid var(--color-divider)' }}>
        <Sweep clip="polygon(100% 0,100% 100%,4% 100%,62% 0)" streakLeft="56%" angle={22} glareWidth={260} glareBlur={40} bloom />
        <div
          style={{
            position: 'relative',
            maxWidth: 1160,
            margin: '0 auto',
            padding: 'clamp(60px,11cqw,110px) 20px clamp(56px,9cqw,96px)',
          }}
        >
          <div style={{ ...eyebrow, marginBottom: 26 }}>Marketing &amp; scaling for local business · Sandy, Utah</div>
          <h1 style={{ fontSize: 'clamp(38px,6.4cqw,76px)', lineHeight: 1.02, margin: '0 0 26px', maxWidth: '17ch' }}>
            Your product isn't the problem. Not enough people know you exist.
          </h1>
          <p style={{ fontSize: 'clamp(17px,2cqw,22px)', color: 'var(--t3)', maxWidth: '52ch', margin: '0 0 40px' }}>
            Made by Marq handles the marketing, the visibility, and the systems — so you can run your business instead
            of your Instagram.
          </p>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
            <a href="#/audit" className="btn btn-primary" style={primaryCta}>
              Get your free business audit
            </a>
            <a
              href="#what-we-do"
              style={{
                minHeight: 60,
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 22px',
                fontSize: 17,
                fontWeight: 500,
                color: 'var(--t3)',
                borderRadius: 12,
              }}
            >
              See how it works ↓
            </a>
          </div>
        </div>
      </section>

      <section style={{ ...section, padding: 'clamp(52px,9cqw,88px) 20px 0' }}>
        <div style={{ ...eyebrow, marginBottom: 34 }}>If any of this sounds familiar</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 18 }}>
          {PAINS.map((quote) => (
            <div key={quote} style={{ paddingTop: 20, borderTop: '2px solid var(--label)' }}>
              <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 600, fontSize: 22, lineHeight: 1.25 }}>
                {quote}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section id="what-we-do" style={{ ...section, scrollMarginTop: 90 }}>
        <div style={{ ...eyebrow, marginBottom: 14 }}>What we do</div>
        <h2 style={{ fontSize: 'clamp(30px,4cqw,46px)', margin: '0 0 44px', maxWidth: '24ch' }}>
          Four jobs. In plain English.
        </h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))',
            gap: 'clamp(30px,5cqw,46px) clamp(28px,4cqw,54px)',
          }}
        >
          {WHAT_WE_DO.map((item) => (
            <div key={item.n}>
              <div
                style={{
                  fontFamily: 'var(--font-heading)',
                  fontSize: 13,
                  color: 'var(--color-accent)',
                  fontWeight: 700,
                  marginBottom: 14,
                  letterSpacing: '0.06em',
                }}
              >
                {item.n}
              </div>
              <h3 style={{ fontSize: 26, margin: '0 0 14px' }}>{item.title}</h3>
              <p style={{ color: 'var(--t4)', fontSize: 16, margin: 0 }}>{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section style={section}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: '44px 60px' }}>
          <div>
            <div style={{ ...eyebrow, marginBottom: 14 }}>Why Made by Marq</div>
            <h2 style={{ fontSize: 'clamp(30px,4cqw,46px)', margin: 0, maxWidth: '18ch' }}>
              One person, accountable for the whole thing.
            </h2>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 30 }}>
            {WHY.map((item, i) => (
              <div key={item.h} style={{ display: 'contents' }}>
                {i > 0 && (
                  <div style={{ height: 1, background: 'linear-gradient(to right,var(--color-divider),transparent)' }} />
                )}
                <div>
                  <h4 style={{ fontSize: 20, margin: '0 0 8px' }}>{item.h}</h4>
                  <p style={{ color: 'var(--t4)', margin: 0 }}>{item.p}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {SHOW_PROOF && (
        <section style={section}>
          <div style={{ ...eyebrow, marginBottom: 30 }}>Results</div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))',
              gap: 18,
              maxWidth: 760,
            }}
          >
            {CASE_STUDIES.map((cs) => (
              <article
                key={cs.business}
                style={{
                  background: 'var(--color-surface)',
                  border: '1px solid var(--color-divider)',
                  borderRadius: 14,
                  padding: '30px 28px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 20,
                }}
              >
                <div>
                  <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: 22 }}>{cs.business}</div>
                  <div style={{ fontSize: 14, color: 'var(--t5)' }}>{cs.detail}</div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {[
                    ['The problem', cs.problem],
                    ['What was done', cs.work],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <div
                        style={{
                          fontSize: 11,
                          letterSpacing: '0.16em',
                          textTransform: 'uppercase',
                          color: 'var(--t5)',
                          marginBottom: 5,
                        }}
                      >
                        {label}
                      </div>
                      <div style={{ fontSize: 16, color: 'var(--t2)' }}>{value}</div>
                    </div>
                  ))}
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        letterSpacing: '0.16em',
                        textTransform: 'uppercase',
                        color: 'var(--t5)',
                        marginBottom: 5,
                      }}
                    >
                      The result
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--font-heading)',
                        fontWeight: 700,
                        fontSize: 26,
                        color: 'var(--color-accent)',
                      }}
                    >
                      {cs.result}
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
          <p style={{ color: 'var(--t5)', fontSize: 14, marginTop: 18, maxWidth: '52ch' }}>
            Made by Marq is new and only publishes results it can show. This slot fills as engagements finish.
          </p>
        </section>
      )}

      <section
        style={{
          position: 'relative',
          overflow: 'hidden',
          marginTop: 'clamp(56px,9cqw,96px)',
          borderTop: '1px solid var(--color-divider)',
        }}
      >
        <Sweep
          clip="polygon(100% 0,100% 100%,20% 100%,72% 0)"
          streakLeft="66%"
          angle={20}
          glareWidth={220}
          glareBlur={38}
          streakOpacity={0.45}
        />
        <div style={{ position: 'relative', maxWidth: 1160, margin: '0 auto', padding: 'clamp(56px,9cqw,96px) 20px' }}>
          <h2 style={{ fontSize: 'clamp(30px,4.4cqw,52px)', margin: '0 0 18px', maxWidth: '24ch' }}>
            Find out what's actually holding your business back.
          </h2>
          <p style={{ color: 'var(--t3)', fontSize: 19, margin: '0 0 36px' }}>Free, takes about five minutes.</p>
          <a href="#/audit" className="btn btn-primary" style={primaryCta}>
            Start your free audit
          </a>
        </div>
      </section>
    </main>
  );
}
