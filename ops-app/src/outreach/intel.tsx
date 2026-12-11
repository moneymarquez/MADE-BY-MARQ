import { useState } from 'react';
import { Badge, View, label, post, useAction, useAsk, useResource, when } from '../lib';
import { OIcon } from './icons';

// The precomputed intelligence for one lead, in the order the caller reads
// it (master brief §5): Reviews & reputation, Website, Pain points, How we
// can help, Social media, then Previous interactions (the only collapsed
// part). The same sections fill the calling workspace and the expandable
// card in the Lead Pool, search results and Follow-ups. Unknown is said
// out loud; nothing is guessed.

/* eslint-disable @typescript-eslint/no-explicit-any */
const MOBILE_FORM = new Set(['mobile_viewport', 'tap_to_call', 'form_setup_copy', 'booking_link_broken']);
const SOCIAL: Array<[string, string, RegExp]> = [
  ['Instagram', 'instagram.com', /instagram\.com/i], ['Facebook', 'facebook.com', /facebook\.com|fb\.com/i], ['LinkedIn', 'linkedin.com', /linkedin\.com/i],
  ['TikTok', 'tiktok.com', /tiktok\.com/i], ['YouTube', 'youtube.com', /youtube\.com|youtu\.be/i], ['Yelp', 'yelp.com', /yelp\.com/i],
];

export function websiteState(d: any): 'has_site' | 'confirmed_none' | 'none_found' {
  if (d.business.website) return 'has_site';
  const confirmed = (d.evidence as any[]).some((e) => e.kind === 'website' && e.outcome === 'not_found' && !e.url);
  return confirmed ? 'confirmed_none' : 'none_found';
}

function Reputation({ d }: { d: any }) {
  const rev = (d.evidence as any[]).find((e) => e.reviews && (e.reviews.count != null || e.reviews.rating != null))?.reviews ?? null;
  return (
    <section className="or-sec" data-area="rep" aria-labelledby={`rep-${d.opportunity.id}`}>
      <h3 id={`rep-${d.opportunity.id}`}><OIcon name="star" size={18} /> Reviews &amp; reputation</h3>
      {rev ? (
        <>
          <p className="or-big">{rev.rating != null ? `${rev.rating} ★` : 'Rating not given'} <span className="or-muted">· {rev.count != null ? `${rev.count} reviews` : 'count not given'} · {rev.provider}, {when(rev.retrieved_at)}</span></p>
          {Array.isArray(rev.distribution) ? (
            <ul className="or-bars">{rev.distribution.map((n: number, i: number) => <li key={i}><span>{5 - i} ★</span><span className="or-bar" aria-hidden="true"><span style={{ width: `${(n / Math.max(...rev.distribution, 1)) * 100}%` }} /></span><strong>{n}</strong></li>)}</ul>
          ) : null}
          {rev.likes?.length ? <p><strong>What customers like:</strong> {rev.likes.join('; ')}</p> : null}
          {rev.complaints?.length ? <p><strong>Complaints:</strong> {rev.complaints.join('; ')}</p> : null}
          {rev.links?.length ? <ul className="or-links">{rev.links.map((u: string) => <li key={u}><a href={u} target="_blank" rel="noopener noreferrer">Original review ↗</a></li>)}</ul> : null}
        </>
      ) : (
        <p>No review source is connected, so rating, count, likes and complaints are unknown (not zero).</p>
      )}
      <p className="or-muted small">Profile match: {label(d.profile?.profile_match ?? 'unknown')}</p>
      <a href={d.maps_search_url} target="_blank" rel="noopener noreferrer">Search maps for their reviews ↗</a>
    </section>
  );
}

function Website({ d }: { d: any }) {
  const state = websiteState(d);
  const w = d.website;
  const url = w?.final_url ?? w?.url ?? d.business.website;
  const mobile = (d.findings as any[]).filter((f) => MOBILE_FORM.has(f.recipe) && f.status !== 'dismissed');
  return (
    <section className="or-sec" data-area="web" aria-labelledby={`web-${d.opportunity.id}`}>
      <h3 id={`web-${d.opportunity.id}`}><OIcon name="globe" size={18} /> Website</h3>
      {state === 'none_found' ? <p><strong>No website found.</strong> The listing has none and no page was checked. That is not proof they have no site: ask.</p> : null}
      {state === 'confirmed_none' ? <p><strong>Confirmed: no website.</strong> A check found no site for this business.</p> : null}
      {state === 'has_site' ? (
        <>
          <p className="or-break"><a href={url} target="_blank" rel="noopener noreferrer">{url} ↗</a></p>
          {w ? <p className="or-muted small">Checked {when(w.checked_at)} · {label(w.outcome)}{w.http_status ? ` (${w.http_status})` : ''}</p> : <p className="or-muted small">Not checked yet.</p>}
          {w?.capture?.screenshot_url ? <img className="or-shot" src={w.capture.screenshot_url} alt={`Screenshot of ${d.header.company}'s website`} /> : <p className="or-muted small">No screenshot captured (the screenshot step is not connected).</p>}
          {w?.capture?.title ? <p className="small"><strong>Page title:</strong> {w.capture.title}</p> : null}
          <p className="small"><strong>Mobile and forms:</strong> {mobile.length ? mobile.map((f) => f.customer_task).join('; ') : w ? 'No mobile or form problem found on the checked pages.' : 'Unknown until the page is checked.'}</p>
        </>
      ) : null}
    </section>
  );
}

function PainPoints({ d, onChanged }: { d: any; onChanged?: () => void }) {
  const { ask, node } = useAsk();
  const a = useAction();
  const act = (f: any, action: string) => void a.run(async () => {
    let text: string | undefined;
    if (action === 'correct') {
      const v = await ask({ title: 'Owner correction', fields: [{ name: 'text', label: 'What the owner said', type: 'textarea', required: true }] });
      if (!v) return null;
      text = String(v.text);
    }
    await post(`/api/lie/findings/${f.id}`, { action, text });
    onChanged?.();
    return true;
  }, (x) => (x ? 'Saved. The finding keeps its history.' : null));
  const live = (d.findings as any[]).filter((f) => f.status !== 'dismissed');
  return (
    <section className="or-sec" data-area="pain" aria-labelledby={`pain-${d.opportunity.id}`}>
      <h3 id={`pain-${d.opportunity.id}`}><OIcon name="alert" size={18} /> Pain points</h3>
      {live.length ? (
        <ol className="or-findings">
          {live.map((f) => (
            <li key={f.id}>
              <p><strong>{f.customer_task}</strong> <span className="or-muted small">strength {f.strength} of 5 · {label(f.status)}</span></p>
              <p className="small">{f.owner_correction ? <>Owner says: {f.owner_correction}</> : f.observed}</p>
              <p className="or-muted small">{f.source_url ? <a href={f.source_url} target="_blank" rel="noopener noreferrer">Evidence ↗</a> : 'Source not recorded'} · checked {when(f.checked_at)}</p>
              {onChanged ? (
                <div className="or-mini">
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => act(f, 'confirm')}>Confirm</button>
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => act(f, 'correct')}>Correct</button>
                  <button type="button" className="secondary sm" disabled={a.busy} onClick={() => act(f, 'dismiss')}>Dismiss</button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : <p>No problems recorded yet. Precompute research from Find leads before calling.</p>}
      {a.node}{node}
    </section>
  );
}

function HowWeHelp({ d }: { d: any }) {
  const live = (d.findings as any[]).filter((f) => f.status !== 'dismissed');
  const offer = (d.offers as any[]).find((o) => o.key === d.recommended_offer);
  return (
    <section className="or-sec" data-area="help" aria-labelledby={`help-${d.opportunity.id}`}>
      <h3 id={`help-${d.opportunity.id}`}><OIcon name="check" size={18} /> How we can help</h3>
      {offer ? <p><strong>Recommended: {offer.label}</strong>{offer.opening_usd ? ` · from $${Number(offer.opening_usd).toLocaleString()}` : ''}<br /><span className="small">{offer.reason}</span></p> : <p className="or-muted">No recommended service yet.</p>}
      {live.length ? <ul className="or-help">{live.map((f) => <li key={f.id}><strong>{f.simple_service}</strong><span className="small"> Ask: {f.discovery_line}</span></li>)}</ul> : null}
      <p className="or-muted small">Client showcase: proposed designs, plans and presentations are prepared privately in Meeting prep and stay private until you share the Made by Marq link. Internal notes are never shown to the business.</p>
    </section>
  );
}

function Social({ d }: { d: any }) {
  const verified = (d.evidence as any[]).filter((e) => e.kind === 'profile' && e.profile_match === 'exact' && e.url).map((e) => e.url as string);
  const listing = (d.listing_socials ?? []) as string[];
  const q = (domain: string) => `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} "${d.header.company}" ${d.header.town ?? ''}`.trim())}`;
  return (
    <section className="or-sec" data-area="social" aria-labelledby={`soc-${d.opportunity.id}`}>
      <h3 id={`soc-${d.opportunity.id}`}><OIcon name="share" size={18} /> Social media</h3>
      <ul className="or-plain">
        {SOCIAL.map(([name, domain, re]) => {
          const v = verified.find((u) => re.test(u));
          const l = listing.find((u) => re.test(u));
          return (
            <li key={name}>
              <span>{name}</span>
              {v ? <a href={v} target="_blank" rel="noopener noreferrer">Verified profile ↗</a>
                : l ? <a href={l} target="_blank" rel="noopener noreferrer">From the listing, not cross-checked ↗</a>
                  : <a href={q(domain)} target="_blank" rel="noopener noreferrer">Search (fallback) ↗</a>}
            </li>
          );
        })}
      </ul>
      <p className="or-muted small">Check the name, town and phone on a profile before you mention it.</p>
    </section>
  );
}

function Previous({ d }: { d: any }) {
  const n = d.attempts.length + d.follow_ups.length;
  return (
    <details className="or-sec or-prev" data-area="prev">
      <summary>Previous interactions ({n})</summary>
      {d.attempts.length ? (
        <ul className="or-plain">
          {d.attempts.map((a: any) => <li key={a.id}><span><strong>{label(a.outcome)}</strong>{a.notes ? ` — ${a.notes}` : ''}</span><span className="or-muted">{when(a.created_at)}</span></li>)}
        </ul>
      ) : <p className="or-muted">No earlier calls.</p>}
      {d.follow_ups.length ? <ul className="or-plain">{d.follow_ups.map((u: any) => <li key={u.id}><span>{label(u.status)} follow-up · {u.reason}</span><span className="or-muted">{when(u.due_at, u.timezone)}</span></li>)}</ul> : null}
    </details>
  );
}

export function ShowcaseSections({ d, onChanged }: { d: any; onChanged?: () => void }) {
  return (
    <div className="or-showcase">
      <Reputation d={d} />
      <Website d={d} />
      <PainPoints d={d} onChanged={onChanged} />
      <HowWeHelp d={d} />
      <Social d={d} />
      <Previous d={d} />
    </div>
  );
}

/** The expandable intelligence card: the business name is the toggle. */
export function IntelCard({ opp, name, meta }: { opp: string; name: string; meta?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="or-intel">
      <button type="button" className="link or-intel-name" aria-expanded={open} onClick={() => setOpen(!open)}>{name}</button>
      {meta ? <span className="or-muted small"> {meta}</span> : null}
      {open ? <IntelBody opp={opp} /> : null}
    </div>
  );
}
function IntelBody({ opp }: { opp: string }) {
  const [r, reload] = useResource<any>(`/api/lie/opportunities/${opp}`);
  return (
    <View r={r} retry={reload} loading="Loading intelligence">
      {(d) => (
        <div className="or-intel-body">
          <p className="small">{[d.header.town, d.header.county ? `${d.header.county} County` : null, d.header.state].filter(Boolean).join(', ')} · {label(d.business.industry ?? 'industry unknown')} · score {d.score.value} · <Badge v={d.opportunity.status} />
            {' '}· {d.header.phone_display || 'no phone'} · owner {d.header.owner_contact?.name ?? 'not verified'}</p>
          <ShowcaseSections d={d} />
        </div>
      )}
    </View>
  );
}
