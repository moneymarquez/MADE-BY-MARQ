import { useState } from 'react';
import { View, label, navigate, post, useAction, useResource } from '../lib';
import { CallQueue, FollowUps, Pitches, PresalesBoard, Scoreboard, lieStore, SESSION_KEY } from '../lie';
import { OIcon } from './icons';
import { Crumbs } from './ui';
import { PlaybookCard } from './playbook-card';
import { Locked, useDialing } from './perm';
import { ApprovedLeads, Approvals, SessionControls } from './approvals';

// The Lead workspace pages that reuse the LIE screens: Call queue,
// Follow-ups, Analytics (funnel + scoreboard) and the Pitch library.

/* eslint-disable @typescript-eslint/no-explicit-any */
export function CallQueuePage() {
  const dial = useDialing();
  // #76 §5 order: session controls, Approved Leads (folders + queue
  // builder), Approvals, Booked meetings.
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Call queue', null]]} />
      {dial.can('log_follow_ups') ? <RankedQueue /> : null}
      {/* Desktop/iPad command centre: session controls beside Approved Leads, then Approvals full width (about four cards per row). */}
      <div className="or-cmd">
        <div className="or-cmd-side">{dial.can('log_follow_ups') ? <SessionControls /> : <Locked need="log_follow_ups" what="Calling and logging outcomes" />}</div>
        <div className="or-cmd-main">
          {dial.can('log_follow_ups') ? <ApprovedLeads /> : null}
          {dial.can('log_follow_ups') ? (
            <details className="or-card or-more">
              <summary><strong>All callable leads</strong> <span className="or-muted small">pick individual leads instead of folders</span></summary>
              <CallQueue />
            </details>
          ) : null}
        </div>
      </div>
      {dial.can('create_lead_searches') ? <ApproveLink /> : null}
      {dial.can('client_showcase') ? <PresalesBoard /> : null}
    </div>
  );
}

/** Approve new leads (Sales → Approve new leads): found leads wait here
 *  until someone approves or rejects them; only approved leads are called. */
export function ApprovePage() {
  const dial = useDialing();
  return (
    <div className="or">
      <Crumbs items={[['Sales', '/app/outreach/calls'], ['Approve new leads', null]]} />
      {dial.can('create_lead_searches') ? <Approvals /> : <Locked need="create_lead_searches" what="Approving new leads" />}
    </div>
  );
}

/** On the Call queue: how many found leads still wait for approval. */
function ApproveLink() {
  const [r] = useResource<any>('/api/lie/approvals?limit=1');
  const n = r.state === 'ready' ? Number(r.data.total) : null;
  return (
    <a className="or-card mbm-row-card or-approve-link" href="/app/outreach/approve">
      <span><strong>Approve new leads</strong><br /><span className="or-muted small">{n == null ? 'Found leads wait here before they reach the queue' : n ? `${n.toLocaleString()} waiting for approval` : 'Nothing waiting'}</span></span>
      <OIcon name="chevron" size={18} />
    </a>
  );
}

export function FollowUpsPage({ role }: { role: string }) {
  const dial = useDialing();
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Follow-ups', null]]} />
      {dial.can('log_follow_ups') ? <>
        <p className="or-muted">Callbacks and interested prospects land here automatically from the call outcome. Expand a business for its intelligence.</p>
        <FollowUps role={role} />
      </> : <Locked need="log_follow_ups" what="Follow-ups" />}
    </div>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
function Funnel() {
  const now = new Date();
  const [r, reload] = useResource<any>(`/api/lie/scoreboard?from=${iso(new Date(now.getTime() - 30 * 86_400_000))}T00:00:00Z&to=${iso(new Date(now.getTime() + 86_400_000))}T00:00:00Z`);
  return (
    <section className="or-card" aria-labelledby="fn-h">
      <h2 id="fn-h" className="or-h2">Funnel, last 30 days</h2>
      <View r={r} retry={reload}>
        {(d) => {
          const c = d.counts;
          const steps: Array<[string, number]> = [['Calls', c.attempts], ['Conversations', c.owner_conversations], ['Interested', c.interested_owners], ['Meetings', c.meetings_booked], ['Closed won', c.won]];
          const max = Math.max(c.attempts, 1);
          const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : 'no basis');
          return (
            <>
              <ul className="or-bars funnel">{steps.map(([t, n]) => <li key={t}><span>{t}</span><span className="or-bar" aria-hidden="true"><span style={{ width: `${(n / max) * 100}%` }} /></span><strong>{n}</strong></li>)}</ul>
              <dl className="or-metrics">
                <div><dt>Contact rate</dt><dd>{pct(c.owner_conversations, c.attempts)} <span className="or-muted small">conversations per call</span></dd></div>
                <div><dt>Interest rate</dt><dd>{pct(c.interested_owners, c.owner_conversations)} <span className="or-muted small">per conversation</span></dd></div>
                <div><dt>Meeting to close</dt><dd>{pct(c.won, c.meetings_booked)} <span className="or-muted small">wins per meeting</span></dd></div>
                <div><dt>Overall</dt><dd>{pct(c.won, c.attempts)} <span className="or-muted small">wins per call</span></dd></div>
                <div><dt>Revenue</dt><dd>${(c.fees_agreed_minor / 100).toLocaleString()} <span className="or-muted small">agreed · ${(c.cash_received_minor / 100).toLocaleString()} received</span></dd></div>
                <div><dt>Customer acquisition cost</dt><dd><span className="or-na">Not available: no acquisition cost is recorded yet.</span></dd></div>
              </dl>
              <p className="or-muted small">{d.caution} Recruitment is measured separately under Lead generation channels.</p>
            </>
          );
        }}
      </View>
    </section>
  );
}
export function OutreachAnalytics({ role }: { role: string }) {
  const dial = useDialing();
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Analytics', null]]} />
      {dial.can('business_intelligence') ? <>
        <Funnel />
        <h2 className="or-h2">Scoreboard</h2>
        <Scoreboard role={role} />
      </> : <Locked need="business_intelligence" what="Outreach analytics" />}
    </div>
  );
}

const FOLDERS: Array<[string, string, (p: any) => boolean]> = [
  ['website', 'Website sales', (p) => ['permission_first', 'customer_path'].includes(p.opener)],
  ['seo', 'SEO & marketing', () => false],
  ['ai', 'AI & automation', () => false],
  ['recruitment', 'Recruitment', () => false],
  ['scaling', 'Full business scaling', (p) => p.opener === 'demand_growth'],
];
export function PitchLibrary() {
  const allowed = useDialing().can('approved_pitches');
  if (!allowed) {
    return (
      <div className="or">
        <Crumbs items={[['Outreach', '/app/outreach'], ['Pitches', null]]} />
        <Locked need="approved_pitches" what="The pitch library" />
      </div>
    );
  }
  return <PitchLibraryInner />;
}
function PitchLibraryInner() {
  const [r, reload] = useResource<any[]>('/api/lie/pitches');
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Pitches', null]]} />
      <PitchStats />
      <View r={r} retry={reload}>
        {(rows) => (
          <section className="or-group" aria-labelledby="pf-h">
            <h2 id="pf-h">Folders</h2>
            <ul className="or-list">
              {FOLDERS.map(([k, t, test]) => {
                const n = rows.filter(test).length;
                return (
                  <li key={k}>
                    <details className="or-folder">
                      <summary className="or-row"><span className="or-ico"><OIcon name="folder" /></span><span className="or-row-t"><strong>{t}</strong><span>{n ? `${n} ${n === 1 ? 'script' : 'scripts'}` : 'No scripts yet'}</span></span></summary>
                      <ul className="or-plain">{rows.filter(test).map((p) => <li key={p.id}><span>{p.name} <span className="or-muted small">v{p.current_version} · {label(p.kind)}</span></span><span className="or-muted small">{p.body.opener_line.slice(0, 80)}</span></li>)}</ul>
                    </details>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </View>
      <p className="or-muted">Edit scripts below. Each save is a new version, and calls record the version used.</p>
      <Pitches />
    </div>
  );
}

// MB-4.15: conversion per pitch version, from the calls logged with that
// version open. Organization totals only; rates appear once a version has
// enough calls behind it.
function PitchStats() {
  const [r, reload] = useResource<any>('/api/lie/pitches/stats');
  const pct = (v: number | null) => (v === null ? 'no basis' : `${v}%`);
  return (
    <section className="or-card" aria-labelledby="ps-h">
      <h2 id="ps-h" className="or-h2">Pitch results</h2>
      <View r={r} retry={reload} loading="Loading pitch results">
        {(d) => {
          const used = d.versions.filter((v: any) => v.used > 0 || v.current);
          return (
            <>
              <p className="or-muted small">Counts every call logged with a version open, across the whole team. Rates show once a version has {d.threshold} calls.</p>
              {used.length ? (
                <ul className="or-plain or-pitchstats" aria-label="Results per pitch version">
                  {used.map((v: any) => (
                    <li key={v.versionId}>
                      <span><strong>{v.name}</strong> <span className="or-muted small">v{v.version}{v.current ? ' · current' : ''}</span></span>
                      <dl className="or-metrics or-ps-counts">
                        <div><dt>Used on calls</dt><dd><strong>{v.used}</strong></dd></div>
                        <div><dt>Conversations</dt><dd><strong>{v.conversations}</strong></dd></div>
                        <div><dt>Interested</dt><dd><strong>{v.interested}</strong></dd></div>
                        <div><dt>Meetings</dt><dd><strong>{v.meetings}</strong></dd></div>
                        <div><dt>Rates</dt><dd>{v.enough ? <>{pct(v.rates.conversation)} reach the owner · {pct(v.rates.interestPerConversation)} interested per conversation · {pct(v.rates.meetingPerCall)} meetings per call</>
                          : <span className="or-na">Not enough data ({v.used} of {d.threshold} calls)</span>}</dd></div>
                      </dl>
                    </li>
                  ))}
                </ul>
              ) : <p className="or-muted">No pitch versions yet.</p>}
              {d.callsWithoutPitch ? <p className="or-muted small">{d.callsWithoutPitch} {d.callsWithoutPitch === 1 ? 'call was' : 'calls were'} logged without a pitch open and {d.callsWithoutPitch === 1 ? 'is' : 'are'} not counted here.</p> : null}
            </>
          );
        }}
      </View>
    </section>
  );
}

// Ranked call queue (DESIGN-IOS26 Call Queue): every callable lead in the
// server's order, filter pills with real counts, and "Call these" starts a
// session with the filtered leads (up to 30). Tap a card to open its Lead
// Card; the Call pill dials from the phone.
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
type QFilter = 'all' | 'no_site' | 'score75';
type LaneFilter = 'all' | 'quick_wins' | 'growth';
const laneFromUrl = (): LaneFilter => { const v = new URLSearchParams(window.location.search).get('lane'); return v === 'quick_wins' || v === 'growth' ? v : 'all'; };

export function RankedQueue() {
  const [r, reload] = useResource<any[]>('/api/lie/queue');
  const [f, setF] = useState<QFilter>('all');
  // Quick Wins / Growth / All (sprint lanes): Quick Wins are leads from
  // Quick Wins searches; Growth is every other search.
  const [lane, setLaneState] = useState<LaneFilter>(laneFromUrl);
  const setLane = (l: LaneFilter) => {
    setLaneState(l);
    const u = new URL(window.location.href);
    if (l === 'all') u.searchParams.delete('lane'); else u.searchParams.set('lane', l);
    window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  };
  const a = useAction();
  return (
    <section className="or-card mbm-rq" aria-labelledby="rq-h">
      <h2 id="rq-h" className="or-h2">Call Queue</h2>
      <View r={r} retry={reload}>
        {(rows) => {
          const score = (x: any) => (x.lead_score == null ? null : Math.round(Number(x.lead_score)));
          const tests: Record<QFilter, (x: any) => boolean> = { all: () => true, no_site: (x) => Boolean(x.no_website), score75: (x) => (score(x) ?? 0) >= 75 };
          const inLane = rows.filter((x) => lane === 'all' || x.lane === lane);
          const shown = inLane.filter(tests[f]);
          const pills: Array<[QFilter, string]> = [['all', 'All'], ['no_site', 'No website'], ['score75', 'Score 75+']];
          const lanes: Array<[LaneFilter, string]> = [['quick_wins', 'Quick Wins'], ['growth', 'Growth'], ['all', 'All']];
          const start = () => void a.run(async () => {
            const s = await post<{ id: string }>('/api/lie/sessions', { opportunityIds: shown.slice(0, 30).map((x) => x.id), idempotencyKey: key() });
            lieStore.set(SESSION_KEY, s.id);
            navigate(`/app/outreach/call/${s.id}`);
          });
          return (
            <>
              <p className="or-muted">Qualified leads first, then ones not called yet, then by can-pay score.</p>
              <div className="mbm-filters" role="group" aria-label="Lane">
                {lanes.map(([k, t]) => <button key={k} type="button" className="mbm-filter" aria-pressed={lane === k} onClick={() => setLane(k)}>{t} <strong>{rows.filter((x) => k === 'all' || x.lane === k).length}</strong></button>)}
              </div>
              <div className="mbm-filters" role="group" aria-label="Filter the queue">
                {pills.map(([k, t]) => <button key={k} type="button" className="mbm-filter" aria-pressed={f === k} onClick={() => setF(k)}>{t} <strong>{inLane.filter(tests[k]).length}</strong></button>)}
              </div>
              {lane !== 'all' ? <PlaybookCard lane={lane} /> : null}
              {a.node}
              {shown.length ? (
                <>
                  <button type="button" className="or-black mbm-rq-start" disabled={a.busy} onClick={start}>{`Call these ${Math.min(shown.length, 30)}`}</button>
                  <ol className="mbm-rq-list">
                    {shown.slice(0, 50).map((x, i) => {
                      const sc = score(x);
                      return (
                        <li key={x.id} className="mbm-qcard mbm-glass">
                          <span className="rank" aria-hidden="true">{i + 1}</span>
                          <a className="mbm-rq-open" href={`/app/outreach/call/lead/${x.id}`}>
                            <span className="nm">{x.name}</span>
                            <span className="sub">{[label(x.industry ?? 'industry unknown'), [x.hq_city, x.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                          </a>
                          {sc != null ? <span className={`mbm-score${sc >= 85 ? ' is-hot' : ''}`}>{sc}</span> : <span className="mbm-tag">No score</span>}
                          <span className="tags">
                            {x.no_website ? <span className="mbm-tag">No website</span> : null}
                            {x.findings ? <span className="mbm-tag">{x.findings} {x.findings === 1 ? 'finding' : 'findings'}</span> : null}
                            {x.phone_e164 ? <a className="mbm-call mbm-pressable" href={`tel:${x.phone_e164}`} aria-label={`Call ${x.name}`}>Call</a> : null}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                  {shown.length > 50 ? <p className="or-muted small">Showing the first 50 of {shown.length}.</p> : null}
                </>
              ) : <p className="or-muted">{rows.length ? (inLane.length ? 'No leads match this filter.' : `No ${lane === 'quick_wins' ? 'Quick Wins' : 'Growth'} leads ready. Approve or find more, or pick another lane.`) : 'No one to call right now. Run Find Leads, or check Follow-ups for callbacks that are due.'}</p>}
            </>
          );
        }}
      </View>
    </section>
  );
}
