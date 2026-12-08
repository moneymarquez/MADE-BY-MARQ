import { CtaButton } from '../components/Chrome';
import { CONTACT_EMAIL, CONTACT_PHONE, LOCATION } from '../config';

const cardLabel = { marginBottom: 8, fontSize: 12 } as const;
const cardValue = {
  fontFamily: 'var(--font-display)',
  fontWeight: 600,
  fontSize: 'clamp(19px,1.8vw,23px)',
  overflowWrap: 'anywhere',
} as const;

export default function Contact() {
  return (
    <main className="page">
      <div className="wrap">
        <div className="eyebrow">Contact</div>
        <h1>Let’s talk about what you’re building.</h1>
        <p className="lede page-intro">
          The best way to start is the project questionnaire: I read your answers before we speak, so our first
          conversation is about your business. If you’d rather write, email works too.
        </p>

        <div className="grid-3" style={{ marginBottom: 'clamp(36px,5vw,56px)' }}>
          <a href="#/audit" className="card card-link">
            <div className="eyebrow" style={cardLabel}>
              Start a project
            </div>
            <div style={cardValue}>Answer a few questions →</div>
          </a>
          <a href={`mailto:${CONTACT_EMAIL}`} className="card card-link">
            <div className="eyebrow" style={cardLabel}>
              Email
            </div>
            <div style={cardValue}>{CONTACT_EMAIL}</div>
          </a>
          {/* Hidden until a real number is set — see CONTACT_PHONE in
              config.ts for why the design's mock number isn't shipped. */}
          {CONTACT_PHONE && (
            <a href={`tel:${CONTACT_PHONE.replace(/[^+\d]/g, '')}`} className="card card-link">
              <div className="eyebrow" style={cardLabel}>
                Phone
              </div>
              <div style={cardValue}>{CONTACT_PHONE}</div>
            </a>
          )}
          <div className="card">
            <div className="eyebrow" style={cardLabel}>
              Based in
            </div>
            <div style={cardValue}>{LOCATION}</div>
          </div>
        </div>

        <CtaButton href="#/audit">Start a project</CtaButton>
        <p className="note" style={{ marginTop: 18, maxWidth: '40em' }}>
          If the online questionnaire is unavailable, your answers stay saved on your device. Email {CONTACT_EMAIL} and
          we’ll take it from there.
        </p>
      </div>
    </main>
  );
}
