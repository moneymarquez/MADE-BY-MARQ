import { useSprintOn } from './sprint-on';
import { DEMO, OBJECTIONS, OFFER, OPENER, presetFor, type Lane } from './playbook';

// The sprint playbook beside a lead: the lane's opener, offer, demo, the
// industry preset and objection replies. Owner only, while the sprint is
// on (the offers are drafts, not approved prices for the team).

export function PlaybookCard({ lane, industry }: { lane: Lane; industry?: string | null }) {
  const on = useSprintOn();
  if (!on) return null;
  const p = presetFor(industry, lane);
  const offer = OFFER[lane];
  return (
    <details className="or-card or-playbook">
      <summary><strong>Playbook · {lane === 'quick_wins' ? 'Quick Wins' : 'Growth'}</strong> <span className="or-muted small">{offer.name}, {offer.price} (draft offer)</span></summary>
      <h3 className="or-h3">Opener</h3>
      <p>{OPENER[lane]}</p>
      {p ? (
        <dl className="or-playbook-preset" aria-label={`${p.industry} preset`}>
          <div><dt>Look for</dt><dd>{p.look}</dd></div>
          <div><dt>Show</dt><dd>{p.show}</dd></div>
          <div><dt>Repeat or referral</dt><dd>{p.repeat}</dd></div>
        </dl>
      ) : industry !== undefined ? <p className="or-muted small">No preset for this industry. Use one fact you verified yourself.</p> : null}
      <h3 className="or-h3">If interested</h3>
      <p>{DEMO[lane]}</p>
      <p className="or-muted small">{offer.note}</p>
      <h3 className="or-h3">Objections</h3>
      <ul className="or-playbook-obj">{OBJECTIONS.map(([k, v]) => <li key={k}><b>{k}.</b> {v}</li>)}</ul>
      <p className="or-muted small">Personalise one verified fact. Nothing here is sent; outreach stays manual or owner-approved. Opt-outs are suppressed at once.</p>
    </details>
  );
}
