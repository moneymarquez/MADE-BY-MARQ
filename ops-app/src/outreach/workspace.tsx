import { useEffect, useRef, useState, type TouchEvent } from 'react';
import { ApiError, Field, View, get, label, navigate, post, useAction, useAsk, useResource } from '../lib';
import { InterestDrawer, PitchPanel, fill } from '../lie-call';
import { lieStore, SESSION_KEY } from '../lie';
import { OIcon } from './icons';
import { ShowcaseSections } from './intel';
import { Crumbs, GoalBar } from './ui';
import { useDialing } from './perm';
import { OwnerPanel, PHONE_STATUS } from './owner';
import { HIcon } from '../ui/home-icons';
import { LeadNotes } from './lead-note';
import { PlaybookCard } from './playbook-card';
import { laneOf } from './playbook';

// The calling workspace (master brief §5): one prospect at a time from a
// call session (or one lead reopened from Follow-ups / the Lead Pool).
// Header, Showcase / Roadmap / Pitch tabs that keep the prospect and the
// outcome in progress, and the call outcome always at the bottom (a
// persistent side column on a wide desktop). Calls are placed by the
// caller (tel: link); nothing here dials, texts or emails.

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function CallingWorkspace({ sessionId, single }: { sessionId?: string; single?: string }) {
  const [s, reloadS] = useResource<any>(sessionId ? `/api/lie/sessions/${sessionId}` : null);
  useEffect(() => { if (sessionId) lieStore.set(SESSION_KEY, sessionId); }, [sessionId]);
  if (single) return <Lead key={single} opp={single} session={null} sessionId={null} onAdvance={() => navigate('/app/outreach/follow-ups')} reloadSession={() => undefined} />;
  return (
    <View r={s} retry={reloadS} loading="Opening the call session">
      {(d) => d.status !== 'open' ? (
        <div className="or">
          <Crumbs items={[['Call queue', '/app/outreach/calls'], ['Session finished', null]]} />
          <section className="or-card">
            <h2 className="or-title">Session finished</h2>
            <ul className="or-plain">{d.leads.map((l: any) => <li key={l.id}><span>{l.name}</span><span className="or-muted">{label(l.status)}</span></li>)}</ul>
            <a className="button or-black" href="/app/outreach/calls" onClick={() => lieStore.set(SESSION_KEY, null)}>Back to the call queue</a>
          </section>
        </div>
      ) : <Lead key={d.current} opp={d.current} session={d} sessionId={sessionId!} onAdvance={reloadS} reloadSession={reloadS} />}
    </View>
  );
}

function Lead({ opp, session, sessionId, onAdvance, reloadSession }: { opp: string; session: any; sessionId: string | null; onAdvance: () => void; reloadSession: () => void }) {
  const [r, reload] = useResource<any>(`/api/lie/opportunities/${opp}`);
  const [note] = useResource<any>(`/api/lie/opportunities/${opp}/note`);
  const [goal, reloadGoal] = useResource<any>('/api/lie/outreach/goal');
  const dial = useDialing();
  const [pitches] = useResource<any[]>(dial.can('approved_pitches') ? '/api/lie/pitches' : null);
  const [tab, setTab] = useState<'showcase' | 'roadmap' | 'pitch'>('showcase');
  const [pitchVersion, setPitchVersion] = useState<string | null>(session?.drafts?.[opp]?.pitchVersionId ?? null);
  const [offer, setOffer] = useState<{ key: string | null; usd: number | null }>({ key: null, usd: null });
  const [prep, setPrep] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dialedId, setDialedId] = useState<string | null>(null);
  const [dockReq, setDockReq] = useState<DockRequest>({ kind: null, n: 0 });
  const dock = (kind: DockKind) => setDockReq((x) => ({ kind, n: x.n + 1 }));
  const profileAct = useAction();
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'start' }); }, []);
  if (r.state !== 'ready') return <div className="or"><View r={r} retry={reload} loading="Loading the prospect">{() => null}</View></div>;
  const d = r.data;
  if (d.opportunity.id !== opp) return null;
  const pos = session ? session.leads.findIndex((l: any) => l.id === opp) : 0;
  const chosen = pitches.state === 'ready' ? (pitches.data.find((p) => p.version_id === pitchVersion) ?? pitches.data[0]) : null;
  const move = (p: number) => sessionId && void post(`/api/lie/sessions/${sessionId}/position`, { position: p }).then(reloadSession, () => undefined);
  const copy = () => { void navigator.clipboard?.writeText(d.header.phone_display || d.header.phone).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => undefined); };
  const owner = d.header.owner_contact;
  const directPhone = owner && (owner.attribution === 'published' || owner.attribution === 'owner_confirmed') && owner.phone ? owner.phone : null;
  const confirmedCell = (d.owner_phones as any[] ?? []).find((p) => p.kind === 'owner_cell' && p.status === 'confirmed' && p.callable);
  const dialedPhone = (d.owner_phones as any[] ?? []).find((p) => p.id === dialedId && p.callable) ?? null;
  const county = d.header.county ? `${d.header.county} County` : 'County unknown';
  const tabs: Array<[typeof tab, string]> = [['showcase', 'Showcase'], ['roadmap', 'Roadmap'], ['pitch', 'Pitch']];
  const initials = String(d.header.company ?? '').split(/\s+/).filter((w: string) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase() || '?';
  const hot = Number(d.score.value) >= 85;
  const phoneLabel = ['Business phone', d.owner?.known ? `${d.owner.label} (owner)` : null].filter(Boolean).join(' · ');
  const locked = Boolean(d.header.suppressed) || Boolean(d.lease && !d.lease.mine);
  const canProfile = dial.role === 'owner' || dial.role === 'manager';
  // Create client profile: an Onboarding profile from this lead (origin
  // cold call). It never contacts anyone or starts a project, and a second
  // tap on the same business opens the same profile (deduped by phone or site).
  const createProfile = () => void profileAct.run(async () => {
    const b = d.business ?? {};
    const note = [`From a cold call (score ${d.score.value}, ${d.score.findings} findings).`, [d.header.town, d.header.state].filter(Boolean).join(', '),
      b.industry ? `Industry: ${label(b.industry)}.` : null, b.website ? `Website: ${b.website}` : null].filter(Boolean).join(' ');
    const x = await post<{ engagementId: string }>('/api/onboarding/profiles', {
      businessName: String(d.header.company ?? '').slice(0, 200), contactName: d.owner?.known ? String(d.owner.label).slice(0, 200) : null, contactEmail: null,
      contactPhone: d.header.phone ?? null, domain: b.website_domain ?? null, origin: 'cold_call', note,
    });
    navigate(`/app/onboarding/${x.engagementId}`);
  });
  // Swipe the lead header left to skip, right to go back (phones).
  const onTouchStart = (e: TouchEvent) => { const t = e.touches[0]; swipe.current = t ? { x: t.clientX, y: t.clientY } : null; };
  const onTouchEnd = (e: TouchEvent) => {
    const s0 = swipe.current; swipe.current = null; const t = e.changedTouches[0];
    if (!s0 || !t || !session) return;
    const dx = t.clientX - s0.x; const dy = t.clientY - s0.y;
    if (Math.abs(dx) < 80 || Math.abs(dy) > 50) return;
    if (dx < 0 && pos < session.total - 1) move(pos + 1);
    else if (dx > 0 && pos > 0) move(pos - 1);
  };
  return (
    <div className="or or-call" ref={top}>
      <Crumbs items={[['Call queue', '/app/outreach/calls'], [session ? county : `${county} · single lead`, null]]} />
      <header className="or-call-head" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <div className="or-call-meta">
          <p className="or-muted">{session ? `Prospect ${pos + 1} of ${session.total}` : 'Reopened lead'} · {d.opportunity.campaign_name}</p>
          <GoalBar goal={goal.state === 'ready' ? goal.data : null} compact />
        </div>
        <div className="mbm-lead-hero">
          <span className="mbm-mono is-hero" aria-hidden="true">{initials}</span>
          <h2 className="or-company">{d.header.company}</h2>
          <p className="or-facts">{[d.header.town, county, d.header.state].filter(Boolean).join(', ')} · {label(d.business.industry ?? 'industry unknown')} · their time {d.header.local_time}</p>
          <p className="mbm-chips">
            <span className={`mbm-score${hot ? ' is-hot' : ''}`} title={`${d.score.findings} findings`}>Score {d.score.value}</span>
            <span className="mbm-tag">{d.score.findings} {d.score.findings === 1 ? 'finding' : 'findings'}</span>
            {d.owner?.known ? <span className="mbm-tag">Owner known</span> : null}
          </p>
        </div>
        {d.header.phone ? (
          <a className="mbm-phonebar mbm-glass mbm-pressable" href={`tel:${d.header.phone}`} onClick={() => setDialedId(null)} aria-label={`Call business, ${d.header.phone_display || d.header.phone}`}>
            <span className="mbm-phonebar-t"><span className="mbm-phonebar-l">{phoneLabel}</span><span className="mbm-phonebar-n">{d.header.phone_display || d.header.phone}</span></span>
            <span className="mbm-phonebar-btn" aria-hidden="true"><HIcon name="phone" size={24} stroke={2} /></span>
          </a>
        ) : null}
        {note.state === 'ready' ? <LeadNotes key={opp} opportunityId={opp} initial={note.data} /> : note.state === 'error' ? <p className="or-muted small">Notes are not available right now.</p> : null}
        <PlaybookCard lane={laneOf(d.opportunity.mode)} industry={d.business.industry} />
        <dl className="or-contact">
          <div><dt>Owner</dt><dd>{d.owner?.known ? <>{d.owner.label}{d.owner.sourceLabel || d.owner.confidence ? <span className="or-muted small"> · {[d.owner.sourceLabel, d.owner.confidence ? `${d.owner.confidence} confidence` : null].filter(Boolean).join(' · ')}</span> : null}</> : 'Owner unknown'}</dd></div>
          <div><dt>Business phone</dt><dd>{d.header.phone_display || 'None on file'}</dd></div>
          <div><dt>Verified direct phone</dt><dd>{directPhone ?? (confirmedCell ? `${confirmedCell.phone_display} (${PHONE_STATUS.confirmed.toLowerCase()})` : 'Not verified')}</dd></div>
          <div><dt>Email</dt><dd>{d.interest?.email ?? 'No verified email'}</dd></div>
        </dl>
        {d.header.suppressed ? <p className="note err" role="alert">Do not contact: {d.header.suppressed.reason}</p> : null}
        {d.lease && !d.lease.mine ? <p className="note warn" role="status">Another caller is working this business right now.</p> : null}
        <div className="or-call-actions">
          {d.header.phone ? <button type="button" className="secondary" onClick={copy}><OIcon name="copy" size={18} /> {copied ? 'Copied' : 'Copy phone'}</button> : null}
          {session ? <button type="button" className="secondary" disabled={pos <= 0} onClick={() => move(pos - 1)}>Previous</button> : null}
          {session ? <button type="button" className="secondary" disabled={pos >= session.total - 1} onClick={() => move(pos + 1)}><HIcon name="skip" size={18} stroke={1.9} /> Skip</button> : null}
        </div>
      </header>

      <div className="or-call-body">
        <div className="or-call-main">
          <div className="or-tabs" role="tablist" aria-label="Prospect views">
            {tabs.map(([k, t]) => <button key={k} id={`tab-${k}`} type="button" role="tab" aria-selected={tab === k} aria-controls={`panel-${k}`} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>)}
          </div>
          <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} className="or-tabpanel">
            {tab === 'showcase' ? <ShowcaseSections d={d} onChanged={reload} /> : null}
            {tab === 'roadmap' ? <Roadmap d={d} pitch={chosen} /> : null}
            {tab === 'pitch' ? <div className="or-sec"><PitchPanel d={d} pitches={pitches.state === 'ready' ? pitches.data : []} chosen={chosen} setChosen={setPitchVersion} offer={offer} setOffer={setOffer} /></div> : null}
          </div>
        </div>
        <aside className="or-call-side" aria-label="Call outcome">
          <OutcomePanel d={d} sessionId={sessionId} pitchVersionId={chosen?.version_id ?? null} offer={offer} ownerPhone={dialedPhone} dockRequest={dockReq}
            onSaved={() => { reloadGoal(); onAdvance(); }} />
          <button type="button" className="secondary or-prep-btn" aria-expanded={prep} onClick={() => setPrep(!prep)}>{prep ? 'Hide meeting prep' : 'Intake and meeting prep'}</button>
          {!dial.can('send_proposals') ? <p className="or-muted small">Questionnaires and proposals: {dial.why('send_proposals')}</p> : null}
          <OwnerPanel d={d} onChanged={reload} dialed={dialedId} onDial={setDialedId} />
        </aside>
      </div>
      {/* Floating action dock (DESIGN-IOS26 §3): one tap per call result. */}
      <nav className="mbm-dock mbm-dock-5" aria-label="Call results">
        <button type="button" className="mbm-dock-item mbm-pressable" disabled={locked || !dial.can('log_follow_ups')} onClick={() => dock('no_answer')}><HIcon name="phone" size={18} stroke={2} /><span>No answer</span></button>
        <button type="button" className="mbm-dock-item mbm-pressable" disabled={locked || !dial.can('log_follow_ups')} onClick={() => dock('not_interested')}><HIcon name="skip" size={18} stroke={2} /><span>Not interested</span></button>
        <button type="button" className="mbm-dock-item is-danger mbm-pressable" disabled={locked} onClick={() => dock('dnc')}><HIcon name="shield" size={18} stroke={2} /><span>Do not call</span></button>
        <button type="button" className="mbm-dock-item mbm-pressable" disabled={locked || !dial.can('book_appointments')} onClick={() => dock('meeting')}><HIcon name="calendar" size={18} stroke={2} /><span>Book meeting</span></button>
        <button type="button" className="mbm-dock-item is-primary mbm-pressable" disabled={profileAct.busy || !canProfile} title={canProfile ? undefined : 'Only an owner or manager creates a client profile.'} onClick={createProfile}><HIcon name="star" size={18} stroke={2} /><span>Client profile</span></button>
      </nav>
      {profileAct.node}
      {prep ? <div className="or-prep"><InterestDrawer opp={opp} sessionId={sessionId} onClose={() => { setPrep(false); reloadGoal(); reloadSession(); }} /></div> : null}
    </div>
  );
}

function Roadmap({ d, pitch }: { d: any; pitch: any }) {
  const [done, setDone] = useState<number[]>([]);
  const top = (d.findings as any[]).find((f) => f.status !== 'dismissed');
  const offer = (d.offers as any[]).find((o) => o.key === d.recommended_offer);
  const steps: Array<[string, string]> = [
    ['Local approach', `Open with ${d.header.town ?? 'their town'}: ${pitch ? fill(pitch.body.opener_line, d) : 'ask permission for thirty seconds.'}`],
    ['Discovery', d.pinned.best_question ?? (top ? top.discovery_line : 'Ask how new customers find them today.')],
    ['Cost of the problem', top ? `${top.customer_task}: ${top.observed} Ask what that costs them in a busy week.` : 'No observed problem yet: ask what slows new customers down.'],
    ['Solution', top ? top.simple_service : 'Describe the one change that would help most.'],
    ['Service', offer ? `${offer.label}${offer.opening_usd ? ` (from $${Number(offer.opening_usd).toLocaleString()})` : ''}: ${offer.reason}` : 'Pick the service in the Pitch tab.'],
    ['Book the meeting', 'Offer two times from the calendar and confirm the decision-maker attends. Use Meeting booked below.'],
  ];
  return (
    <section className="or-sec" aria-labelledby="rm-h">
      <h3 id="rm-h">Roadmap for {d.header.company}</h3>
      <ol className="or-roadmap">
        {steps.map(([t, body], i) => (
          <li key={t} className={done.includes(i) ? 'done' : ''}>
            <button type="button" className="or-check" aria-pressed={done.includes(i)} aria-label={`Mark "${t}" done`} onClick={() => setDone(done.includes(i) ? done.filter((x) => x !== i) : [...done, i])}>
              {done.includes(i) ? <OIcon name="check" size={16} /> : null}
            </button>
            <div><strong>{t}</strong><p className="small">{body}</p></div>
          </li>
        ))}
      </ol>
      <p className="or-muted small">{done.length} of {steps.length} done. The checklist is for this call only.</p>
    </section>
  );
}

// ── Call outcome ─────────────────────────────────────────────────────────
const CALLBACK_REASONS = ['Not available', 'Spoke to receptionist', 'Bad timing'];
const SERVICES: Array<[string, string]> = [['revamp', 'Revamp'], ['basic_scale', 'Basic scale'], ['complete_full_scale', 'Complete full scale'], ['new_build', 'New build']];
type Mode = null | 'not_interested' | 'callback' | 'interested' | 'meeting' | 'dnc';
type DockKind = null | 'no_answer' | 'not_interested' | 'dnc' | 'meeting';
type DockRequest = { kind: DockKind; n: number };

function OutcomePanel({ d, sessionId, pitchVersionId, offer, ownerPhone, onSaved, dockRequest = { kind: null, n: 0 } }: { d: any; sessionId: string | null; pitchVersionId: string | null; offer: { key: string | null; usd: number | null }; ownerPhone: any; onSaved: () => void; dockRequest?: DockRequest }) {
  const [phoneResult, setPhoneResult] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const a = useAction();
  const dial = useDialing();
  const canBook = dial.can('book_appointments');
  const canLog = dial.can('log_follow_ups');
  const { ask, node } = useAsk();
  const tz = d.header.timezone;
  const [cb, setCb] = useState({ reason: '', date: '', time: '' });
  const [it, setIt] = useState({ notes: '', date: '', time: '' });
  const [mb, setMb] = useState({ first: '', last: '', phone: '', email: '', service: '', slot: '' });
  const [slots, setSlots] = useState<any>(null);
  const idem = useRef(key());
  const blocked = Boolean(d.header.suppressed) || Boolean(d.lease && !d.lease.mine);
  const outcome = (body: Record<string, unknown>) => post(`/api/lie/opportunities/${d.opportunity.id}/outcomes`, {
    idempotencyKey: idem.current, sessionId, pitchVersionId, offerKey: offer.key, priceQuotedUsd: offer.key ? offer.usd : null, dialedPhone: ownerPhone?.phone_e164 ?? d.header.phone,
    ownerPhoneId: ownerPhone?.id ?? null, ownerPhoneResult: ownerPhone ? phoneResult : null, ...body,
  });
  const save = (body: Record<string, unknown>, ok: string) => void a.run(async () => { const x = await outcome(body); onSaved(); return x; }, ok);
  const loadSlots = () => void a.run(async () => { setSlots(await get(`/api/lie/opportunities/${d.opportunity.id}/slots`)); });
  useEffect(() => { if (mode === 'meeting' && !slots) loadSlots(); }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  // The dock's call results run here so they share the outcome rules
  // (idempotency key, session, dialed number). No answer saves at once and
  // the lead comes back for a retry; the others confirm first.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const k = dockRequest.kind;
    if (!dockRequest.n || !k || blocked) return;
    a.setMsg(null);
    if (k === 'no_answer') { save({ outcome: 'no_answer' }, 'Saved: no answer. It comes back for a retry.'); return; }
    if (k === 'meeting') { if (canBook) { setMode('meeting'); panel.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); } return; }
    void (async () => {
      if (k === 'not_interested') {
        if (await ask({ title: 'Not interested', body: <p>Close {d.header.company} as not interested? It leaves the queue.</p>, confirmLabel: 'Close lead' })) save({ outcome: 'not_interested' }, 'Closed as not interested.');
      } else if (k === 'dnc') {
        if (await ask({ title: 'Do not contact', body: <p>This stops every future call, email and invitation to this business, across all searches and callers.</p>, confirmLabel: 'Record do not contact', danger: true })) save({ outcome: 'do_not_contact' }, 'Recorded. The business is suppressed everywhere.');
      }
    })();
  }, [dockRequest.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const book = () => void a.run(async () => {
    try {
      const x = await post(`/api/lie/opportunities/${d.opportunity.id}/meeting-booked`, {
        firstName: mb.first, lastName: mb.last, phone: mb.phone, email: mb.email || null, service: mb.service, startsAt: mb.slot, minutes: slots.minutes, sessionId, idempotencyKey: idem.current, pitchVersionId,
      });
      onSaved();
      return x;
    } catch (e) {
      if (e instanceof ApiError && e.failure.kind === 'conflict' && e.failure.code === 'slot_taken') { setSlots({ ...slots, slots: (e.failure.details as any)?.alternatives ?? [] }); setMb({ ...mb, slot: '' }); idem.current = key(); }
      throw e;
    }
  }, 'Meeting booked. The prospect is saved in Onboarding with the research and the appointment.');
  const local = (dt: { date: string; time: string }) => (dt.date && dt.time ? `${dt.date}T${dt.time}` : '');
  const pick = (m: Mode) => { setMode(mode === m ? null : m); a.setMsg(null); };
  const btn = (m: Mode, text: string, cls = 'secondary') => <button type="button" className={`${cls}${mode === m ? ' on' : ''}`} aria-pressed={mode === m} disabled={a.busy || blocked} onClick={() => pick(m)}>{text}</button>;
  return (
    <section ref={panel} className="or-card or-outcome" aria-labelledby="oc-h">
      <h3 id="oc-h">Call outcome</h3>
      {ownerPhone ? (
        <fieldset className="or-oc-number"><legend>Number you called: {ownerPhone.phone_display}</legend>
          <div className="or-seg">
            {([['reached_owner', 'Reached owner'], ['wrong_person', 'Wrong person'], ['disconnected', 'Disconnected']] as const).map(([k, t]) => (
              <button key={k} type="button" className={phoneResult === k ? '' : 'secondary'} aria-pressed={phoneResult === k} onClick={() => setPhoneResult(phoneResult === k ? null : k)}>{t}</button>
            ))}
          </div>
          <p className="or-muted small">Saved with the outcome. Wrong person and disconnected hide the number from calling.</p>
        </fieldset>
      ) : <p className="or-muted small">Calling the business line. To log an owner cell, use Call next to it under Owner.</p>}
      <div className="or-oc-btns">
        <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => save({ outcome: 'no_answer' }, 'Saved: no answer. It comes back for a retry.')}>No answer</button>
        {btn('not_interested', 'Not interested')}
        {btn('callback', 'Callback')}
        {btn('interested', 'Interested')}
        {canBook ? btn('meeting', 'Meeting booked') : null}
        <button type="button" className="danger" disabled={a.busy || blocked} onClick={() => void (async () => {
          const ok = await ask({ title: 'Do not contact', body: <p>This stops every future call, email and invitation to this business, across all searches and callers.</p>, confirmLabel: 'Record do not contact', danger: true });
          if (ok) save({ outcome: 'do_not_contact' }, 'Recorded. The business is suppressed everywhere.');
        })()}>Do not contact</button>
      </div>
      {mode === 'not_interested' ? (
        <div className="or-oc-form">
          <p>Close {d.header.company} as not interested?</p>
          <button type="button" disabled={a.busy} onClick={() => save({ outcome: 'not_interested' }, 'Closed as not interested.')}>Close lead</button>
        </div>
      ) : null}
      {mode === 'callback' ? (
        <div className="or-oc-form">
          <fieldset><legend>Reason</legend>
            <div className="or-seg">{CALLBACK_REASONS.map((x) => <button key={x} type="button" className={cb.reason === x ? '' : 'secondary'} aria-pressed={cb.reason === x} onClick={() => setCb({ ...cb, reason: x })}>{x}</button>)}</div>
          </fieldset>
          <div className="or-dt">
            <Field label="Best date"><input type="date" value={cb.date} onChange={(e) => setCb({ ...cb, date: e.target.value })} /></Field>
            <Field label="Best time"><input type="time" value={cb.time} onChange={(e) => setCb({ ...cb, time: e.target.value })} /></Field>
          </div>
          <p className="or-muted small">In the prospect's time zone ({tz}).</p>
          <button type="button" disabled={a.busy || !cb.reason || !local(cb)} onClick={() => save({ outcome: 'callback', callback: { reason: cb.reason, localDateTime: local(cb), timezone: tz } }, 'Callback saved in Follow-ups.')}>Save callback</button>
        </div>
      ) : null}
      {mode === 'interested' ? (
        <div className="or-oc-form">
          <Field label="Conversation notes"><textarea rows={3} value={it.notes} onChange={(e) => setIt({ ...it, notes: e.target.value })} /></Field>
          <div className="or-dt">
            <Field label="Follow-up date"><input type="date" value={it.date} onChange={(e) => setIt({ ...it, date: e.target.value })} /></Field>
            <Field label="Follow-up time"><input type="time" value={it.time} onChange={(e) => setIt({ ...it, time: e.target.value })} /></Field>
          </div>
          <p className="or-muted small">In the prospect's time zone ({tz}).</p>
          <button type="button" disabled={a.busy || !it.notes.trim() || !local(it)} onClick={() => save({ outcome: 'interested', notes: it.notes, callback: { reason: 'Interested: follow up', localDateTime: local(it), timezone: tz } }, 'Saved as interested with a follow-up.')}>Save interested</button>
        </div>
      ) : null}
      {mode === 'meeting' ? (
        <div className="or-oc-form">
          <div className="or-dt">
            <Field label="First name"><input autoComplete="off" value={mb.first} onChange={(e) => setMb({ ...mb, first: e.target.value })} /></Field>
            <Field label="Last name"><input autoComplete="off" value={mb.last} onChange={(e) => setMb({ ...mb, last: e.target.value })} /></Field>
          </div>
          <Field label="Preferred phone"><input type="tel" autoComplete="off" value={mb.phone} onChange={(e) => setMb({ ...mb, phone: e.target.value })} /></Field>
          {d.header.phone ? <button type="button" className="link" onClick={() => setMb({ ...mb, phone: d.header.phone_display || d.header.phone })}>Use number I called</button> : null}
          <Field label="Preferred email"><input type="email" autoComplete="off" value={mb.email} onChange={(e) => setMb({ ...mb, email: e.target.value })} /></Field>
          <fieldset><legend>Service</legend>
            <div className="or-seg">{SERVICES.map(([k, t]) => <button key={k} type="button" className={mb.service === k ? '' : 'secondary'} aria-pressed={mb.service === k} onClick={() => setMb({ ...mb, service: k })}>{t}</button>)}</div>
          </fieldset>
          <fieldset><legend>Time (their time, {slots?.prospect_timezone ?? tz})</legend>
            {slots ? slots.slots.length ? (
              <div className="or-slots">
                {slots.slots.slice(0, 9).map((s: any) => <button key={s.start} type="button" className={mb.slot === s.start ? '' : 'secondary'} aria-pressed={mb.slot === s.start} onClick={() => setMb({ ...mb, slot: s.start })}>{s.prospect_local}</button>)}
              </div>
            ) : <p className="note warn">No free times in the booking window.</p> : <p className="or-muted">Checking the calendar…</p>}
            {slots ? <p className="or-muted small">{slots.minutes} minutes · calendar {slots.calendar === 'off' ? 'off here (the invitation waits as a draft for owner approval)' : slots.calendar} · times already booked are not offered.</p> : null}
          </fieldset>
          <button type="button" disabled={a.busy || !mb.first.trim() || !mb.last.trim() || !mb.phone.trim() || !mb.service || !mb.slot} onClick={book}>Book meeting</button>
        </div>
      ) : null}
      {blocked && !d.header.suppressed ? <p className="or-muted small">Outcomes are locked while another caller holds this lead.</p> : null}
      {!canBook ? <p className="or-muted small">Booking meetings: {dial.why('book_appointments')}</p> : null}
      {!canLog ? <p className="note" role="note">Logging call outcomes: {dial.why('log_follow_ups')}</p> : null}
      {a.node}{node}
    </section>
  );
}
