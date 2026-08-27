import type { CSSProperties } from 'react';

// Copy is verbatim from the design spec.

const eyebrow: CSSProperties = {
  fontSize: 12,
  letterSpacing: '0.22em',
  textTransform: 'uppercase',
  color: 'var(--label)',
  fontWeight: 600,
};

const body: CSSProperties = { fontSize: 18, color: 'var(--t4)' };

export default function About() {
  return (
    <main style={{ maxWidth: 1000, margin: '0 auto', padding: 'clamp(44px,8cqw,72px) 20px clamp(60px,9cqw,96px)' }}>
      <div style={{ ...eyebrow, marginBottom: 16 }}>About</div>
      <h1 style={{ fontSize: 'clamp(34px,5.4cqw,58px)', margin: '0 0 56px', maxWidth: '22ch' }}>
        Who you're actually hiring.
      </h1>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))',
          gap: 48,
          alignItems: 'start',
        }}
      >
        {/* Placeholder frame, exactly as the design leaves it. Drop a
            portrait at public/cristopher.jpg and swap this for an <img>. */}
        <div
          style={{
            aspectRatio: '4/5',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-divider)',
            borderRadius: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: 24,
          }}
        >
          <span style={{ fontSize: 14, color: 'var(--t6)', lineHeight: 1.5 }}>
            Photo of Cristopher
            <br />— drop a portrait here
          </span>
        </div>
        <div>
          <h2 style={{ fontSize: 30, margin: '0 0 20px' }}>Cristopher Marquez</h2>
          <p style={{ fontSize: 18, color: 'var(--t2)' }}>
            I'm a young founder in Sandy, Utah, and I work with local owners directly — no account team, no handoff
            after the sale.
          </p>
          <p style={body}>
            What I actually do is build systems. Before I touch a post or a campaign, I want to understand your unit
            economics, your positioning, and where people fall out of your funnel. That diagnostic is the same one every
            client gets, and it's why the work looks different for a food truck than for a barbershop.
          </p>
          <p style={body}>
            I also build Masterminds by MARQ, the platform this all runs on — which is how you get a live dashboard
            instead of a monthly PDF you have to take my word for.
          </p>
          <p style={body}>
            If you're deciding whether to trust me with your marketing: start with the free audit. It costs you five
            minutes, and you'll learn something either way.
          </p>
          <a
            href="#/audit"
            className="btn btn-primary"
            style={{
              marginTop: 14,
              fontFamily: 'var(--font-heading)',
              fontWeight: 700,
              fontSize: 17,
              padding: '0 26px',
              minHeight: 56,
              borderRadius: 12,
            }}
          >
            Start the free audit
          </a>
        </div>
      </div>
    </main>
  );
}
