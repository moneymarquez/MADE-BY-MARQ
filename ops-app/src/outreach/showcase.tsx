import { useState, type CSSProperties, type ReactNode } from 'react';
import { label, post, useAction, useAsk, when } from '../lib';
import { IconTile, InsetList, InsetRow, InsetSection, IosIcon, SourceLink, ToolbarButton, WorkingList } from '../ui/ios';
import { WebsiteEvidence } from './website-evidence';
import { websiteState } from './intel';
import { host, leadRows, shortDate } from './lead-rows';

// #88: the Showcase on the call screen in the review card layout
// (docs/design/mockups/showcase-mobile.html, showcase-desktop.html). Each
// section is an inset list in the mockup's style. Everything the old
// Showcase showed (intel.tsx) is still here: what the mockup doesn't show
// sits in the same lists as extra rows, and finding actions (Confirm /
// Correct / Dismiss) open from each problem row.

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Mobile and desktop place sections differently (DESIGN.md 4.3): each block
 *  carries its order for both; the columns are `display: contents` on mobile. */
export function Slot({ m, d, children, className = '' }: { m: number; d: number; children: ReactNode; className?: string }) {
  return <div className={`sc-slot ${className}`.trim()} style={{ '--om': m, '--od': d } as CSSProperties}>{children}</div>;
}

const MOBILE_FORM = new Set(['mobile_viewport', 'tap_to_call', 'form_setup_copy', 'booking_link_broken']);
const SOCIAL: Array<[string, string, RegExp]> = [
  ['Facebook', 'facebook.com', /facebook\.com|fb\.com/i], ['Instagram', 'instagram.com', /instagram\.com/i], ['LinkedIn', 'linkedin.com', /linkedin\.com/i],
  ['TikTok', 'tiktok.com', /tiktok\.com/i], ['YouTube', 'youtube.com', /youtube\.com|youtu\.be/i], ['Yelp', 'yelp.com', /yelp\.com/i],
];
const OUTCOME: Record<string, string> = { ok: 'Loaded' };
const Ext = () => <IosIcon name="ext" />;

export const liveFindings = (d: any) => (d.findings as any[]).filter((f) => f.status !== 'dismissed');
export const showcaseRows = (d: any) => leadRows({ findings: liveFindings(d), checks: d.checks ?? {} });

/** Problems found: the mockup rows; a finding row opens its evidence and the Confirm / Correct / Dismiss actions. */
export function Problems({ d, rows, onChanged }: { d: any; rows: ReturnType<typeof leadRows>; onChanged?: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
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
  const tz = d.header.timezone;
  return (
    <InsetSection title="Problems found" count={rows.problems.length} id="sc-prob">
      {rows.problems.length ? (
        <InsetList icons label="Problems found">
          {rows.problems.flatMap((r) => {
            const f = r.finding;
            const sub = f?.owner_correction ? `Owner says: ${f.owner_correction}` : r.subtitle;
            if (!f) return [<InsetRow key={r.key} icon={r.icon} tone={r.tone} title={r.title} subtitle={sub} source={r.source} />];
            const id = `sc-f-${f.id}`;
            const isOpen = open === f.id;
            const row = (
              <li key={r.key} className="ios-row" data-testid="sc-finding">
                <button type="button" className="ios-row-btn" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? null : f.id)}>
                  <IconTile icon={r.icon} tone={r.tone} />
                  <span className="ios-tx"><span className="ios-tx-a" style={{ display: 'block' }}>{r.title}</span><span className="ios-tx-b" style={{ display: 'block' }}>{sub}</span></span>
                </button>
                {r.source ? <SourceLink href={r.source} /> : null}
              </li>
            );
            if (!isOpen) return [row];
            return [row, (
              <li key={`${r.key}-d`} className="ios-row sc-detail" id={id}>
                <div className="sc-detail-in">
                  <p>{f.observed}</p>
                  {f.owner_correction ? <p><b>Owner says:</b> {f.owner_correction}</p> : null}
                  <p className="sc-sub">Strength {f.strength} of 5 · {label(f.status)} · checked {shortDate(f.checked_at, tz)}{f.source_url ? null : ' · source not recorded'}</p>
                  {onChanged ? (
                    <div className="sc-tools">
                      <ToolbarButton label="Confirm" onClick={() => act(f, 'confirm')} />
                      <ToolbarButton label="Correct" onClick={() => act(f, 'correct')} />
                      <ToolbarButton label="Dismiss" onClick={() => act(f, 'dismiss')} />
                    </div>
                  ) : null}
                </div>
              </li>
            )];
          })}
        </InsetList>
      ) : <InsetList label="Problems found"><InsetRow title="No problems recorded yet" subtitle="Precompute research from Find leads before calling." /></InsetList>}
      {a.node}{node}
    </InsetSection>
  );
}

export function Working({ rows }: { rows: ReturnType<typeof leadRows> }) {
  return (
    <>
      {rows.working.length ? (
        <InsetSection title="What’s working" count={rows.working.length}>
          <WorkingList label="What’s working" items={rows.working.map((r) => ({ label: r.title, icon: r.icon, value: r.value }))} />
        </InsetSection>
      ) : null}
      {rows.unknown.length ? (
        <InsetSection title="Not checked" count={rows.unknown.length}>
          <InsetList label="Not checked">{rows.unknown.map((r) => <InsetRow key={r.key} title={r.title} value={r.value} />)}</InsetList>
        </InsetSection>
      ) : null}
    </>
  );
}

export function Reviews({ d }: { d: any }) {
  const tz = d.header.timezone;
  const ev = (d.evidence as any[]).find((e) => e.reviews && (e.reviews.count != null || e.reviews.rating != null));
  const rev = ev?.reviews ?? null;
  const listed = d.checks?.listed_rating?.rating != null ? d.checks.listed_rating : null;
  const src = (s: string | null | undefined) => (s === 'gmaps' ? 'Google Maps' : s ? label(s) : 'Listing');
  return (
    <InsetSection title="Reviews & reputation" id="sc-rep"
      footnote={rev ? undefined : 'No review source is connected, so likes and complaints are unknown (not zero).'}>
      <InsetList label="Reviews & reputation">
        {rev ? (
          <InsetRow title={`${rev.rating != null ? `${rev.rating} ★` : 'Rating not given'} · ${rev.count != null ? `${rev.count} reviews` : 'count not given'}`}
            subtitle={`${rev.provider} · checked ${shortDate(rev.retrieved_at, tz)}`} source={rev.links?.[0] ?? ev?.url ?? null} />
        ) : listed ? (
          <InsetRow title={`${listed.rating} ★ · ${listed.review_count ?? 'unknown'} reviews`} subtitle={`${src(listed.source)} · checked ${shortDate(listed.checked_at, tz)}`} />
        ) : <InsetRow title="Rating and reviews unknown" subtitle="No review source is connected (not zero)." />}
        {Array.isArray(rev?.distribution) ? <InsetRow title="Ratings" subtitle={rev.distribution.map((n: number, i: number) => `${5 - i} ★ ${n}`).join(' · ')} /> : null}
        {rev?.likes?.length ? <InsetRow title="What customers like" subtitle={rev.likes.join('; ')} /> : null}
        {rev?.complaints?.length ? <InsetRow title="Complaints" subtitle={rev.complaints.join('; ')} /> : null}
        {(rev?.links ?? []).slice(1).map((u: string) => <InsetRow key={u} title="Original review" href={u} />)}
        <InsetRow title="Profile match" value={label(d.profile?.profile_match ?? 'unknown')} />
        <InsetRow title="Search maps for their reviews" href={d.maps_search_url} />
      </InsetList>
    </InsetSection>
  );
}

export function Website({ d }: { d: any }) {
  const tz = d.header.timezone;
  const state = websiteState(d);
  const w = d.website;
  const url = w?.final_url ?? w?.url ?? d.business.website;
  const mobile = liveFindings(d).filter((f) => MOBILE_FORM.has(f.recipe));
  return (
    <InsetSection title="Website" id="sc-web">
      {state === 'has_site' ? (
        <InsetList label="Website">
          <InsetRow title={host(url)} href={url}
            subtitle={w ? `Checked ${shortDate(w.checked_at, tz)} · ${OUTCOME[w.outcome] ?? label(w.outcome)}${w.http_status ? ` (${w.http_status})` : ''}` : 'Not checked yet'} />
          {w?.capture?.title ? <InsetRow title="Page title" value={w.capture.title} /> : null}
          <InsetRow title="Mobile and forms" subtitle={mobile.length ? mobile.map((f) => f.customer_task).join('; ') : w ? 'No mobile or form problem found on the checked pages' : 'Unknown until the page is checked'} />
          {w?.capture?.screenshot_url ? (
            <li className="ios-row sc-shot"><span className="ios-tx"><span className="ios-tx-a" style={{ display: 'block' }}>Screenshot</span>
              <img src={w.capture.screenshot_url} alt={`Screenshot of ${d.header.company}'s website`} /></span></li>
          ) : <InsetRow title="Screenshot" value="Not captured" />}
        </InsetList>
      ) : null}
      {/* MB-5.5: the no-website verdict comes only from dated evidence with its source. */}
      <div className={`sc-evidence${state === 'has_site' ? '' : ' alone'}`}><WebsiteEvidence businessId={d.business.id} /></div>
    </InsetSection>
  );
}

export function Social({ d }: { d: any }) {
  const verified = (d.evidence as any[]).filter((e) => e.kind === 'profile' && e.profile_match === 'exact' && e.url).map((e) => e.url as string);
  const listing = (d.listing_socials ?? []) as string[];
  const q = (domain: string) => `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} "${d.header.company}" ${d.header.town ?? ''}`.trim())}`;
  return (
    <InsetSection title="Social media" id="sc-soc" footnote="Check the name, town and phone on a profile before you mention it.">
      <InsetList label="Social media">
        {SOCIAL.map(([name, domain, re]) => {
          const v = verified.find((u) => re.test(u));
          const l = listing.find((u) => re.test(u));
          return <InsetRow key={name} title={name} value={v ? 'Verified profile' : l ? 'From the listing, not cross-checked' : 'Search'} valueHref={v ?? l ?? q(domain)} />;
        })}
      </InsetList>
    </InsetSection>
  );
}

export function Help({ d }: { d: any }) {
  const offer = (d.offers as any[]).find((o) => o.key === d.recommended_offer);
  return (
    <InsetSection title="How we can help" id="sc-help"
      footnote="Client showcase: proposed designs, plans and presentations are prepared privately in Meeting prep and stay private until you share the Made by Marq link. Internal notes are never shown to the business.">
      <InsetList label="How we can help">
        {offer ? <InsetRow title={`Recommended: ${offer.label}`} subtitle={offer.reason} value={offer.opening_usd ? `from $${Number(offer.opening_usd).toLocaleString()}` : undefined} />
          : <InsetRow title="No recommended service yet" />}
        {liveFindings(d).map((f) => <InsetRow key={f.id} title={f.simple_service} subtitle={`Ask: ${f.discovery_line}`} />)}
      </InsetList>
    </InsetSection>
  );
}

export function Previous({ d }: { d: any }) {
  const [open, setOpen] = useState(false);
  const n = d.attempts.length + d.follow_ups.length;
  return (
    <InsetSection className="sc-prev">
      <InsetList label="Previous interactions">
        <InsetRow title="Previous interactions" value={String(n)} chevron onClick={() => setOpen(!open)} expanded={open} controls="sc-prev-list" testId="sc-prev" />
      </InsetList>
      {open ? (
        <div id="sc-prev-list" className="sc-prev-list">
          <InsetList label="Earlier calls and follow-ups">
            {d.attempts.length ? d.attempts.map((a: any) => <InsetRow key={a.id} title={label(a.outcome)} subtitle={a.notes || undefined} value={when(a.created_at)} />)
              : <InsetRow title="No earlier calls." />}
            {d.follow_ups.map((u: any) => <InsetRow key={u.id} title={`${label(u.status)} follow-up`} subtitle={u.reason} value={when(u.due_at, u.timezone)} />)}
          </InsetList>
        </div>
      ) : null}
    </InsetSection>
  );
}

export { Ext };
