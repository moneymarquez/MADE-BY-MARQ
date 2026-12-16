import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, label, navigate, post, useAction, useResource } from '../lib';
import { SESSION_KEY, lieStore } from '../lie';
import { OIcon } from './icons';
import { OwnerLine } from './owner';
import './review.css';
import { BottomActionBar, InfoList, InsetList, InsetRow, InsetSection, IosBarSpacer, IosButton, IosNavBar, IosTopBar, LeadHeader, PhoneBlock, Pill, WhyCall, WorkingList } from '../ui/ios';
import { LeadNotes } from './lead-note';
import { eyebrow, foundLong, foundShort, host, leadRows } from './lead-rows';

// Calls page (issue #76 §5), in order: session controls, Approved Leads
// (County folders × Industry groups with the queue builder), Approvals (a
// bounded grid with Approve/Reject on each card, and an immersive Review
// Mode with swipe, buttons and keyboard shortcuts). A rejection always has
// a structured reason; approving never starts a session by itself.

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function SessionControls() {
  const [session] = useState<string | null>(() => lieStore.get(SESSION_KEY));
  const [s] = useResource<any>(session ? `/api/lie/sessions/${session}` : null);
  const open = s.state === 'ready' && s.data.status === 'open';
  return (
    <section className="or-card or-session" aria-labelledby="sc-h">
      <div className="or-split"><h2 id="sc-h" className="or-h2">Dialing session</h2>
        {open ? <a className="button" href={`/app/outreach/call/${session}`}>Resume session · {Math.min(s.data.position + 1, s.data.total)} of {s.data.total}</a> : null}</div>
      <p className="or-muted small">{open ? 'Your open session keeps its order and its leases; resume where you stopped.' : 'No open session. Pick counties and industries in Approved Leads below, then start dialing: only approved leads are called, and each session holds its leads so no one else calls them.'}</p>
    </section>
  );
}

export function ApprovedLeads() {
  const [r, reload] = useResource<any>('/api/lie/approved/folders');
  const [counts, setCounts] = useState<Record<string, number>>({});
  const a = useAction();
  const gk = (county: string | null, industry: string | null) => `${county ?? ''}|${industry ?? ''}`;
  const chosen = useMemo(() => Object.entries(counts).filter(([, n]) => n > 0), [counts]);
  const total = chosen.reduce((n, [, c]) => n + c, 0);
  const start = () => void a.run(async () => {
    const groups = chosen.map(([k, count]) => { const [county, industry] = k.split('|'); return { county: county || null, industry: industry || null, count }; });
    const s = await post('/api/lie/approved/queue', { groups, idempotencyKey: key() });
    lieStore.set(SESSION_KEY, s.id);
    navigate(`/app/outreach/call/${s.id}`);
    return s;
  });
  return (
    <section className="or-card" aria-labelledby="al-h">
      <div className="or-split"><h2 id="al-h" className="or-h2">Approved leads</h2>
        <button type="button" disabled={a.busy || !total || total > 30} onClick={start}>{total ? `Start dialing ${total}` : 'Choose leads to dial'}</button></div>
      {total > 30 ? <p className="note warn" role="status">A session is at most 30 leads; {total} are chosen.</p> : null}
      {a.node}
      <View r={r} retry={reload}>
        {(d) => d.folders.length ? (
          <>
            <p className="or-muted small">{d.totals.callable} of {d.totals.approved} approved leads can be called now (the rest are in a session, a callback, or another caller's hands).</p>
            <ul className="or-list or-folders">
              {d.folders.map((f: any) => (
                <li key={`${f.state}|${f.county}`}>
                  <details className="or-folder" open={d.folders.length <= 3}>
                    <summary className="or-row"><span className="or-ico"><OIcon name="folder" /></span>
                      <span className="or-row-t"><strong>{f.label}</strong><span>{f.callable} callable · {f.approved} approved · {f.groups.length} {f.groups.length === 1 ? 'industry' : 'industries'}</span></span></summary>
                    <ul className="or-groups">
                      {f.groups.map((g: any) => {
                        const k = gk(f.county, g.industry);
                        const n = counts[k] ?? 0;
                        return (
                          <li key={k}>
                            <label className="or-cb"><input type="checkbox" disabled={!g.callable} checked={n > 0} onChange={(e) => setCounts({ ...counts, [k]: e.target.checked ? Math.min(g.callable, 10) : 0 })} />
                              <span><strong>{g.label}</strong> <span className="or-muted small">{g.callable} callable of {g.approved}</span></span></label>
                            <input className="or-num" type="number" min={0} max={g.callable} value={n} disabled={!g.callable} aria-label={`How many ${g.label} in ${f.label}`}
                              onChange={(e) => setCounts({ ...counts, [k]: Math.max(0, Math.min(g.callable, Number(e.target.value) || 0)) })} />
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          </>
        ) : <p className="or-muted">No approved leads yet. Approve leads in Approvals below after a Find Leads search.</p>}
      </View>
    </section>
  );
}

const CHECK_LABEL: Record<string, string> = {
  website_presence: 'Website', online_booking: 'Online booking', mobile_viewport: 'Mobile layout', tap_to_call: 'Tap to call', https: 'HTTPS', socials: 'Social links', hours: 'Hours shown', site_reachable: 'Site loads', listed_rating: 'Listed rating',
};
const STATE_LABEL: Record<string, string> = { confirmed: 'Confirmed', observed: 'Observed', unknown: 'Unknown', unavailable: 'Unavailable', not_applicable: 'Not applicable' };
const RULE_LABEL: Record<string, string> = { quick_win: 'Quick win', three_issues: 'Three issues', single_issue_exception: 'Single-issue exception', manual_entry: 'Manual entry' };

/** One line per check: what was seen, and how sure (evidence state). */
function checkLine(k: string, c: any): string {
  const st = STATE_LABEL[c.state] ?? c.state;
  if (k === 'website_presence') return c.state === 'confirmed' ? `No website · confirmed by ${(c.sources ?? []).length} sources` : c.state === 'observed' ? 'No website listed · one source (unverified)' : c.state === 'not_applicable' ? 'Website listed' : `Website ${st.toLowerCase()}`;
  if (k === 'online_booking') return c.present ? `Books online${c.platforms?.length ? ` · ${c.platforms.map(label).join(', ')}` : ''}` : 'No form or booking link found';
  if (k === 'listed_rating') return `${c.rating ?? '—'}★ · ${c.review_count ?? 'unknown'} reviews (${c.source === 'gmaps' ? 'Google Maps' : c.source})`;
  if (k === 'site_reachable') return c.state === 'unavailable' ? `Did not load (${c.outcome}) · not proof it is missing` : c.state === 'unknown' ? 'Not checked (research off)' : 'Loads';
  if ('present' in c) return `${c.present ? 'Yes' : 'No'} · ${st.toLowerCase()}`;
  if ('https' in c) return c.https ? 'Yes' : 'No';
  return st;
}

function Evidence({ card, max = 5 }: { card: any; max?: number }) {
  const order = ['website_presence', 'online_booking', 'site_reachable', 'mobile_viewport', 'tap_to_call', 'listed_rating', 'https', 'socials', 'hours'];
  const rows = order.filter((k) => card.checks[k]).slice(0, max);
  if (!rows.length) return <p className="or-muted small">No checks recorded yet.</p>;
  return <dl className="or-ev">{rows.map((k) => <div key={k}><dt>{CHECK_LABEL[k] ?? label(k)}</dt><dd className={`st-${card.checks[k].state}`}>{checkLine(k, card.checks[k])}</dd></div>)}</dl>;
}

function RejectReasons({ reasons, onPick, busy, autoFocus }: { reasons: any[]; onPick: (k: string) => void; busy: boolean; autoFocus?: boolean }) {
  return (
    <fieldset className="or-reasons">
      <legend>Why reject? (required)</legend>
      <div>{reasons.map((r: any, i: number) => <button key={r.key} type="button" className="secondary sm" disabled={busy} autoFocus={autoFocus && i === 0} onClick={() => onPick(r.key)}>{i < 9 ? <kbd>{i + 1}</kbd> : null} {r.label}</button>)}</div>
    </fieldset>
  );
}

function Card({ c, reasons, onDecided }: { c: any; reasons: any[]; onDecided: () => void }) {
  const [rejecting, setRejecting] = useState(false);
  const a = useAction();
  const decide = (decision: 'approve' | 'reject', reason?: string) => void a.run(async () => { await post(`/api/lie/approvals/${c.id}`, { decision, reason: reason ?? null }); onDecided(); });
  return (
    <li className="or-ap-card">
      <div className="or-ap-head">
        <strong>{c.name}</strong>
        <span className="or-muted small">{[c.industryLabel, c.city, c.county ? `${c.county} County` : null, c.state].filter(Boolean).join(' · ')}</span>
      </div>
      {c.rule ? <span className="or-pill gold">{RULE_LABEL[c.rule] ?? label(c.rule)}</span> : null}
      <p className="small or-ap-why">{c.whyCall}</p>
      <OwnerLine o={c.owner} compact />
      <Evidence card={c} max={3} />
      {rejecting ? <RejectReasons reasons={reasons} busy={a.busy} onPick={(k) => decide('reject', k)} /> : null}
      <div className="or-ap-actions">
        <button type="button" className="secondary sm or-x" disabled={a.busy} aria-label={`Reject ${c.name}`} aria-expanded={rejecting} onClick={() => setRejecting(!rejecting)}><span aria-hidden="true">✕</span> Reject</button>
        <button type="button" className="sm or-ok" disabled={a.busy} aria-label={`Approve ${c.name}`} onClick={() => decide('approve')}><OIcon name="check" size={16} /> Approve</button>
      </div>
      {a.node}
    </li>
  );
}

export function Approvals() {
  const [r, reload] = useResource<any>('/api/lie/approvals?limit=200');
  const [review, setReview] = useState(false);
  return (
    <section className="or-card" aria-labelledby="ap-h">
      <div className="or-split"><h2 id="ap-h" className="or-h2">Approvals {r.state === 'ready' ? <span className="or-count">{r.data.total}</span> : null}</h2>
        <button type="button" className="secondary" disabled={r.state !== 'ready' || !r.data.cards.length} onClick={() => setReview(true)}><OIcon name="layers" size={18} /> Review mode</button></div>
      <p className="or-muted small">New leads from Find Leads wait here. Approving moves a lead to Approved Leads; it is not dialed until you build a session.</p>
      <View r={r} retry={reload}>
        {(d) => d.cards.length ? (
          <div className="or-ap-scroll" tabIndex={0} aria-label="Leads waiting for approval">
            <ul className="or-ap-grid">{d.cards.map((c: any) => <Card key={c.id} c={c} reasons={d.reasons} onDecided={reload} />)}</ul>
          </div>
        ) : <p className="or-muted">Nothing waiting for approval. <a href="/app/outreach/find">Find leads</a> to fill this list.</p>}
      </View>
      {review && r.state === 'ready' ? <ReviewMode cards={r.data.cards} reasons={r.data.reasons} onClose={() => { setReview(false); reload(); }} /> : null}
    </section>
  );
}

/** Immersive review (#87): one lead at a time in the iOS review-card layout
 *  (docs/design/mockups/review-*.html). Swipe or press → / A to approve,
 *  ← / R to reject (then a reason: rows or 1–9), U to undo the last
 *  decision, Esc to close. Notes autosave per lead. */
export function ReviewMode({ cards, reasons, onClose }: { cards: any[]; reasons: any[]; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [last, setLast] = useState<{ id: string; i: number } | null>(null);
  const [dx, setDx] = useState(0);
  const [done, setDone] = useState(0);
  const start = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const a = useAction();
  const c = cards[i];
  const decide = useCallback((decision: 'approve' | 'reject', reason?: string) => {
    if (!c || a.busy) return;
    void a.run(async () => {
      await post(`/api/lie/approvals/${c.id}`, { decision, reason: reason ?? null });
      setLast({ id: c.id, i }); setRejecting(false); setDx(0); setDone((n) => n + 1); setI((n) => n + 1);
      box.current?.scrollTo?.({ top: 0 });
    });
  }, [a, c, i]);
  const undo = useCallback(() => {
    if (!last || a.busy) return;
    void a.run(async () => { await post(`/api/lie/approvals/${last.id}`, { decision: 'reset' }); setI(last.i); setDone((n) => Math.max(0, n - 1)); setLast(null); setRejecting(false); }, 'Last decision undone.');
  }, [a, last]);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') { e.preventDefault(); if (rejecting) setRejecting(false); else onClose(); return; }
      if (!c) return;
      if (rejecting && /^[1-9]$/.test(e.key)) { const r = reasons[Number(e.key) - 1]; if (r) { e.preventDefault(); decide('reject', r.key); } return; }
      if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'a') { e.preventDefault(); decide('approve'); }
      else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'r') { e.preventDefault(); setRejecting(true); }
      else if (e.key.toLowerCase() === 'u') { e.preventDefault(); undo(); }
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [c, rejecting, reasons, decide, undo, onClose]);
  // Swipe never starts on a control or inside the Notes box (text selection).
  const onDown = (e: React.PointerEvent) => { if ((e.target as HTMLElement).closest('button, a, textarea, input, label')) return; start.current = e.clientX; };
  const onMove = (e: React.PointerEvent) => { if (start.current !== null) setDx(e.clientX - start.current); };
  const onUp = () => {
    if (start.current === null) return;
    start.current = null;
    if (dx > 110) decide('approve'); else if (dx < -110) { setRejecting(true); setDx(0); } else setDx(0);
  };
  const pos = c ? `${i + 1} of ${cards.length}` : `Done · ${done} reviewed`;
  const rows = c ? leadRows(c) : null;
  const owner = c?.owner?.known ? c.owner : null;
  const undoAct = last ? [{ label: 'Undo', onClick: undo }] : [];
  return (
    <div className="ios ios-page rv" role="dialog" aria-modal="true" aria-labelledby="rv-h" ref={box} tabIndex={-1}>
      <h2 id="rv-h" className="sr">Review mode</h2>
      <IosNavBar title="Review" back={{ label: 'Calls', onClick: onClose }} actions={[...undoAct, { label: 'Close', onClick: onClose }]} />
      <IosTopBar title="Review mode" subtitle={`${pos} · Approvals`} tools={[{ label: 'Undo', icon: 'undo', onClick: undo, testId: 'rv-undo' }, { label: 'Close', onClick: onClose }]} />
      <p className="sr" aria-live="polite" data-testid="rv-pos">{pos}</p>
      {c && rows ? (
        <div className={`ios-wrap rv-card${dx > 60 ? ' yes' : dx < -60 ? ' no' : ''}`} style={{ transform: dx ? `translateX(${dx}px) rotate(${dx / 40}deg)` : undefined }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { start.current = null; setDx(0); }}>
          <div className="ios-col-l rv-left">
            <LeadHeader eyebrow={eyebrow(c)} title={c.name}
              meta={<>{c.rule ? <Pill>{RULE_LABEL[c.rule] ?? label(c.rule)}</Pill> : null}
                <span className="ios-found">{[c.county ? `${c.county} County` : null].filter(Boolean).map((x) => `${x} · `)}<span className="rv-m">{foundShort(c.foundAt, c.timezone)}</span><span className="rv-d">{foundLong(c.foundAt, c.timezone)}</span></span></>}
              position={<span className="rv-m" aria-hidden="true">{i + 1} of {cards.length}</span>} />
            <PhoneBlock
              label={<><span className="rv-m">Business phone · {owner ? owner.label : 'Owner unknown'}</span><span className="rv-d">Business phone</span></>}
              phone={c.phoneDisplay ?? c.phone} tel={c.phone} website={host(c.website)} websiteHref={c.website}
              extra={owner ? <p className="rv-m rv-owner-src"><OwnerSource o={owner} /></p> : null} />
            <div className="rv-notes"><LeadNotes key={c.id} opportunityId={c.id} initial={c.note} id={`note-${c.id}`} /></div>
            <div className="rv-why"><WhyCall>{c.whyCall}</WhyCall></div>
            <div className="rv-info"><InfoList rows={[
              { label: 'Owner', value: owner ? <OwnerSource o={owner} name /> : 'Owner unknown' },
              ...(c.website ? [{ label: 'Website', value: host(c.website), href: c.website }] : []),
            ]} /></div>
          </div>
          <div className="ios-col-r">
            {rows.problems.length ? (
              <InsetSection title="Problems found" count={rows.problems.length}>
                <InsetList icons fixed label="Problems found">{rows.problems.map((r) => <InsetRow key={r.key} icon={r.icon} tone={r.tone} title={r.title} subtitle={r.full ? <span title={r.full}>{r.subtitle}</span> : r.subtitle} source={r.source} />)}</InsetList>
              </InsetSection>
            ) : null}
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
            {c.audit?.lighthouse ? (
              <InsetSection title="Lighthouse">
                <InsetList label="Lighthouse">{Object.entries(c.audit.lighthouse.scores ?? {}).filter(([, v]) => v !== null).map(([k, v]) => <InsetRow key={k} title={label(k)} value={String(Math.round((v as number) * 100))} />)}</InsetList>
              </InsetSection>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="ios-wrap"><div className="ios-col-l"><LeadHeader title={`All ${cards.length} leads reviewed.`} /></div></div>
      )}
      {a.node ? <div className="rv-msg">{a.node}</div> : null}
      <IosBarSpacer />
      {c && rejecting ? (
        <div className="rv-sheet" role="group" aria-labelledby="rv-why">
          <InsetSection title={<span id="rv-why">Why reject? (required)</span>}>
            <InsetList label="Why reject?">
              {reasons.map((r: any, n: number) => <InsetRow key={r.key} title={r.label} value={n < 9 ? String(n + 1) : undefined} onClick={() => decide('reject', r.key)} testId={`rv-reason-${r.key}`} />)}
            </InsetList>
          </InsetSection>
        </div>
      ) : null}
      {c ? (
        <BottomActionBar hintLeft="← Reject, then pick a reason · U undo · Esc close" hintRight="→ Approve">
          <IosButton kind="secondary" icon="x" disabled={a.busy} onClick={() => setRejecting(true)} ariaKeyShortcuts="ArrowLeft">Reject</IosButton>
          <IosButton kind="primary" icon="check" disabled={a.busy} onClick={() => decide('approve')} ariaKeyShortcuts="ArrowRight">Approve</IosButton>
        </BottomActionBar>
      ) : null}
    </div>
  );
}

/** Owner name (optional), source link and confidence, as OwnerLine shows them. */
function OwnerSource({ o, name }: { o: any; name?: boolean }) {
  const conf: Record<string, string> = { high: 'high confidence', medium: 'medium confidence', low: 'low confidence' };
  const parts: React.ReactNode[] = [];
  if (name) parts.push(o.label);
  if (o.sourceLabel) parts.push(o.source_url ? <a key="s" href={o.source_url} target="_blank" rel="noopener noreferrer">{o.sourceLabel} ↗</a> : o.sourceLabel);
  if (o.confidence) parts.push(conf[o.confidence]);
  return <>{parts.map((p, n) => <span key={n}>{n ? ' · ' : ''}{p}</span>)}</>;
}
