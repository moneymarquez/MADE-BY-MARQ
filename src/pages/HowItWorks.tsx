import type { CSSProperties } from 'react';

// Copy is verbatim from the design spec.

const eyebrow: CSSProperties = {
  fontSize: 12,
  letterSpacing: '0.22em',
  textTransform: 'uppercase',
  color: 'var(--label)',
  fontWeight: 600,
};

const card: CSSProperties = {
  background: 'var(--color-surface)',
  border: '1px solid var(--color-divider)',
  borderRadius: 14,
  padding: '32px 28px',
};

const STEPS = [
  {
    n: 'STEP 01',
    title: 'Audit',
    body: "A short questionnaire about your business: your customers, your numbers, what you've already tried. Free, no call required to start.",
  },
  {
    n: 'STEP 02',
    title: 'Plan',
    body: 'I build a specific plan around your actual numbers, not a template. We walk through it on a call.',
  },
  {
    n: 'STEP 03',
    title: 'Launch',
    body: 'Month one is foundation: Google Business Profile, content calendar, first campaign live.',
  },
  {
    n: 'STEP 04',
    title: 'Optimize',
    body: 'Ongoing posting, campaign management, and monthly reporting. We adjust based on what the numbers say.',
  },
];

const MONTH_ONE = [
  'Google Business Profile built and verified',
  'Directory listings corrected',
  'Content calendar built',
  'First promotional campaign designed and launched',
  'Analytics installed, so month two has real data',
];

const ONGOING = [
  '3–5 posts per week across your platforms',
  'Community management',
  'Campaign monitoring and adjustment',
  'Monthly performance report',
];

function Checklist({ title, items }: { title: string; items: string[] }) {
  return (
    <div style={card}>
      <h3 style={{ fontSize: 22, margin: '0 0 20px' }}>{title}</h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {items.map((item) => (
          <li key={item} style={{ display: 'flex', gap: 12, color: 'var(--t2)', fontSize: 16 }}>
            <span style={{ color: 'var(--color-accent)' }} aria-hidden="true">
              —
            </span>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function HowItWorks() {
  return (
    <main style={{ maxWidth: 1160, margin: '0 auto', padding: 'clamp(44px,8cqw,72px) 20px 0' }}>
      <div style={{ ...eyebrow, marginBottom: 16 }}>How it works</div>
      <h1 style={{ fontSize: 'clamp(34px,5.4cqw,60px)', margin: '0 0 64px', maxWidth: '20ch' }}>
        Four steps. Starting with the free one.
      </h1>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(250px,1fr))', gap: 34 }}>
        {STEPS.map((step, i) => (
          <div
            key={step.n}
            style={{
              // Step 01 is accented because it's the only free one and the
              // only thing the page is actually asking for.
              borderTop: i === 0 ? '2px solid var(--color-accent)' : '1px solid var(--color-divider)',
              paddingTop: 20,
            }}
          >
            <div
              style={{
                fontFamily: 'var(--font-heading)',
                fontWeight: 700,
                fontSize: 13,
                color: i === 0 ? 'var(--color-accent)' : 'var(--t5)',
                letterSpacing: '0.1em',
                marginBottom: 12,
              }}
            >
              {step.n}
            </div>
            <h3 style={{ fontSize: 26, margin: '0 0 12px' }}>{step.title}</h3>
            <p style={{ color: 'var(--t4)', fontSize: 16, margin: 0 }}>{step.body}</p>
          </div>
        ))}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))',
          gap: 18,
          marginTop: 88,
        }}
      >
        <Checklist title="Month one — foundation" items={MONTH_ONE} />
        <Checklist title="Ongoing" items={ONGOING} />
      </div>

      <section style={{ marginTop: 'clamp(56px,9cqw,96px)', maxWidth: 820 }}>
        <div style={{ ...eyebrow, marginBottom: 16 }}>Why visibility comes before ads</div>
        <p style={{ fontSize: 20, lineHeight: 1.5, color: 'var(--t2)', margin: '0 0 20px' }}>
          Most people want to jump straight to running ads. Here's why we don't start there.
        </p>
        <p style={{ fontSize: 18, color: 'var(--t4)', margin: '0 0 20px' }}>
          If nobody can find your hours on Google, if your listing says you're closed when you're open, if there's no
          recent content when someone checks you out — then paid ads are pouring water into a leaky bucket. You pay to
          send people somewhere that doesn't convert them.
        </p>
        <p style={{ fontSize: 18, color: 'var(--t4)', margin: 0 }}>
          Fix the free stuff first: Google Business Profile, consistent posting, reviews. Then ads amplify something
          that already works instead of exposing something that doesn't.
        </p>
        <div style={{ marginTop: 44, borderLeft: '2px solid var(--color-accent)', padding: '4px 0 4px 28px' }}>
          <h3 style={{ fontSize: 24, margin: '0 0 12px' }}>The Pond and the Bait</h3>
          <p style={{ fontSize: 18, color: 'var(--t4)', margin: 0 }}>
            Your city is a pond. Right now you're using one kind of bait and catching one kind of fish — mostly people
            who already know you. There are two or three other kinds of fish in that same pond who'd bite too. They just
            haven't seen your bait yet.
          </p>
        </div>
      </section>

      <section
        style={{
          marginTop: 'clamp(52px,9cqw,88px)',
          padding: '40px 0 clamp(60px,9cqw,96px)',
          borderTop: '1px solid var(--color-divider)',
        }}
      >
        <div style={{ display: 'flex', gap: 38, flexWrap: 'wrap', marginBottom: 40 }}>
          <div style={{ fontSize: 17, color: 'var(--t2)' }}>No long-term contracts</div>
          <div style={{ fontSize: 17, color: 'var(--t2)' }}>Everything visible in your dashboard</div>
          <div style={{ fontSize: 17, color: 'var(--t2)' }}>Direct line to Cristopher, not a support queue</div>
        </div>
        <a
          href="#/audit"
          className="btn btn-primary"
          style={{
            fontFamily: 'var(--font-heading)',
            fontWeight: 700,
            fontSize: 18,
            padding: '0 30px',
            minHeight: 60,
            borderRadius: 12,
          }}
        >
          Get your free business audit
        </a>
      </section>
    </main>
  );
}
