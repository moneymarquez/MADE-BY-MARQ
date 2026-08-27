import type { CSSProperties } from 'react';
import { CONTACT_EMAIL, CONTACT_PHONE } from '../config';

// Copy is verbatim from the design spec.

const eyebrow: CSSProperties = {
  fontSize: 12,
  letterSpacing: '0.22em',
  textTransform: 'uppercase',
  color: 'var(--label)',
  fontWeight: 600,
};

const cardStyle: CSSProperties = {
  background: 'var(--color-surface)',
  border: '1px solid var(--color-divider)',
  borderRadius: 14,
  padding: 26,
  display: 'block',
  color: 'inherit',
};

const cardLabel: CSSProperties = {
  fontSize: 11,
  letterSpacing: '0.16em',
  textTransform: 'uppercase',
  color: 'var(--t5)',
  marginBottom: 8,
};

const cardValue: CSSProperties = { fontFamily: 'var(--font-heading)', fontWeight: 600, fontSize: 19 };

export default function Contact() {
  return (
    <main style={{ maxWidth: 860, margin: '0 auto', padding: 'clamp(44px,8cqw,72px) 20px clamp(60px,9cqw,96px)' }}>
      <div style={{ ...eyebrow, marginBottom: 16 }}>Contact</div>
      <h1 style={{ fontSize: 'clamp(34px,5.4cqw,58px)', margin: '0 0 20px', maxWidth: '20ch' }}>Reach me directly.</h1>
      <p style={{ fontSize: 19, color: 'var(--t4)', maxWidth: '46ch', margin: '0 0 44px' }}>
        The fastest path is the audit — I'll have read your answers before we ever talk. But the phone works too.
      </p>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))',
          gap: 18,
          marginBottom: 44,
        }}
      >
        <a href={`mailto:${CONTACT_EMAIL}`} className="card-link" style={cardStyle}>
          <div style={cardLabel}>Email</div>
          <div style={cardValue}>{CONTACT_EMAIL}</div>
        </a>
        {/* Hidden until a real number is set — see CONTACT_PHONE in
            config.ts for why the design's mock number isn't shipped. */}
        {CONTACT_PHONE && (
          <a href={`tel:${CONTACT_PHONE.replace(/[^+\d]/g, '')}`} className="card-link" style={cardStyle}>
            <div style={cardLabel}>Phone</div>
            <div style={cardValue}>{CONTACT_PHONE}</div>
          </a>
        )}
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
    </main>
  );
}
