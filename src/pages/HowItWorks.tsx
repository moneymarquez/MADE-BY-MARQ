import { CtaButton } from '../components/Chrome';
import { CONTACT_EMAIL } from '../config';
import { PROCESS } from '../offers';

const PRINCIPLES: [title: string, body: string][] = [
  [
    'Foundations before amplification',
    'If people can’t find your hours, your site is slow, or your listing is out of date, paying to send more people there wastes money. The basics get fixed first, then campaigns amplify something that already works.',
  ],
  [
    'Your numbers, not a template',
    'The questionnaire asks about your customers, your numbers and what you’ve already tried. The plan is built around those answers.',
  ],
  [
    'One person, start to finish',
    'You work with Cristopher directly, from the first call to launch. There is no account team and no handoff after the sale.',
  ],
];

export default function HowItWorks() {
  return (
    <main className="page">
      <div className="wrap">
        <div className="eyebrow">How it works</div>
        <h1>From first message to a clear proposal.</h1>
        <p className="lede page-intro">
          Every project starts the same way: I learn how your business works before suggesting what to build. You
          see the scope and the cost in writing before you commit to anything.
        </p>

        <ol className="steps">
          {PROCESS.map(([title, body]) => (
            <li key={title}>
              <h2 style={{ fontSize: 'clamp(22px,2vw,27px)', marginBottom: 10 }}>{title}</h2>
              <p>{body}</p>
            </li>
          ))}
        </ol>

        <section className="section grid-2" aria-label="What to expect">
          <div className="card">
            <h2 style={{ fontSize: 'clamp(24px,2.2vw,30px)' }}>The questionnaire</h2>
            <ul className="ticks">
              <li>Questions about your business, your customers and your goals, one per screen</li>
              <li>Answers save as you type, so you can close it and come back</li>
              <li>When you finish, you get a short summary and can pick a time to talk</li>
            </ul>
          </div>
          <div className="card">
            <h2 style={{ fontSize: 'clamp(24px,2.2vw,30px)' }}>The proposal</h2>
            <ul className="ticks">
              <li>What the project covers, and what it doesn’t</li>
              <li>The timeline and what I need from you</li>
              <li>The cost and payment terms for your project, agreed before work starts</li>
            </ul>
          </div>
        </section>

        <section className="section" aria-labelledby="principles-title">
          <h2 id="principles-title">How I approach the work</h2>
          <div className="grid-3" style={{ marginTop: 24 }}>
            {PRINCIPLES.map(([title, body]) => (
              <div key={title} className="rule-top">
                <h3>{title}</h3>
                <p className="muted" style={{ margin: 0 }}>
                  {body}
                </p>
              </div>
            ))}
          </div>
        </section>

        <section className="section" aria-label="Start">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '20px 32px', alignItems: 'center' }}>
            <CtaButton href="#/audit">Start a project</CtaButton>
            <p className="muted" style={{ margin: 0 }}>
              Prefer email? Write to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
