import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, Badge, Field, View, get, label, post, put, useAction, useAsk, useResource, when } from './lib';
import { LIE_TZS, PitchEditor } from './lie';
import { Toggle } from './ui/switch';
import { Locked, useDialing } from './outreach/perm';

// The full-screen call dialog: one persistent native <dialog> for a whole
// session (or one lead reopened from Follow-ups). Each lead's card is keyed
// by its opportunity id, so nothing from one business can appear on the
// next, and every panel starts at the top.

/* eslint-disable @typescript-eslint/no-explicit-any */
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

function useWide() {
  const q = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

export function CallDialog({ sessionId, single, onClose }: { sessionId?: string; single?: string; onClose: (done?: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const [s, reloadS] = useResource<any>(sessionId ? `/api/lie/sessions/${sessionId}` : null);
  const [drawer, setDrawer] = useState<string | null>(null);
  const { ask, node: askNode } = useAsk();
  useEffect(() => {
    opener.current = document.activeElement;
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => { if (d.open) d.close(); (opener.current as HTMLElement | null)?.focus?.(); };
  }, []);
  const close = useCallback(async (done = false) => {
    if (!done) {
      const ok = await ask({ title: 'Leave the call screen?', body: <p>Your place and unsaved notes are kept. You can resume from the Call Queue.</p>, confirmLabel: 'Leave' });
      if (!ok) return;
    }
    onClose(done);
  }, [ask, onClose]);
  const current: string | null = single ?? (s.state === 'ready' && s.data.status === 'open' ? s.data.current : null);
  const finished = !single && s.state === 'ready' && s.data.status !== 'open';
  const move = (pos: number) => void post(`/api/lie/sessions/${sessionId}/position`, { position: pos }).then(reloadS, () => undefined);
  return (
    <dialog ref={ref} className="lie-call" aria-label="Call screen" onCancel={(e) => { e.preventDefault(); if (drawer) setDrawer(null); else void close(); }}>
      {finished ? (
        <div className="lie-end stack">
          <h2>Session finished</h2>
          {s.state === 'ready' ? <ul className="kv">{s.data.leads.map((l: any) => <li key={l.id}><span>{l.name}</span><Badge v={l.status} /></li>)}</ul> : null}
          <button type="button" onClick={() => onClose(true)}>Back to the queue</button>
        </div>
      ) : current ? (
        <LeadCard key={current} opp={current} sessionId={sessionId ?? null} session={s.state === 'ready' ? s.data : null}
          onNav={sessionId ? move : undefined} onSaved={(next) => { if (single) onClose(); else reloadS(); void next; }}
          onInterested={(id) => setDrawer(id)} onClose={() => void close()} ask={ask} />
      ) : s.state === 'error' ? (
        <div className="lie-end stack"><p className="note err">{s.failure.message}</p><button type="button" onClick={() => onClose(true)}>Close</button></div>
      ) : <p className="lie-end">Loading the session…</p>}
      {drawer ? <InterestDrawer key={drawer} opp={drawer} sessionId={sessionId ?? null} onClose={() => { setDrawer(null); if (sessionId) reloadS(); }} /> : null}
      {askNode}
    </dialog>
  );
}

const PANELS: Array<[string, string]> = [['website', 'Website'], ['profile', 'Profile'], ['findings', 'Pain points'], ['pitch', 'Pitch'], ['notes', 'Notes'], ['history', 'History']];

function LeadCard({ opp, sessionId, session, onNav, onSaved, onInterested, onClose, ask }: {
  opp: string; sessionId: string | null; session: any; onNav?: (pos: number) => void; onSaved: (next: string | null) => void; onInterested: (id: string) => void; onClose: () => void;
  ask: ReturnType<typeof useAsk>['ask'];
}) {
  const [r, reload] = useResource<any>(`/api/lie/opportunities/${opp}`);
  const [pitches] = useResource<any[]>('/api/lie/pitches');
  const wide = useWide();
  const draft = session?.drafts?.[opp] ?? {};
  const [notes, setNotes] = useState<string>(draft.notes ?? '');
  const [pitchVersion, setPitchVersion] = useState<string | null>(draft.pitchVersionId ?? null);
  const [panel, setPanel] = useState<string>(draft.panel ?? 'findings');
  const [max, setMax] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ key: string | null; usd: number | null }>({ key: null, usd: null });
  const [saved, setSaved] = useState<string | null>(null);
  // Autosave the draft for THIS lead (the url carries its id).
  const latest = useRef({ notes, pitchVersion, panel });
  useEffect(() => { latest.current = { notes, pitchVersion, panel }; }, [notes, pitchVersion, panel]);
  const flush = useCallback(() => {
    if (!sessionId) return;
    const d = latest.current;
    void put(`/api/lie/sessions/${sessionId}/drafts/${opp}`, { notes: d.notes, pitchVersionId: d.pitchVersion, panel: d.panel }).then(() => setSaved(new Date().toLocaleTimeString()), () => setSaved(null));
  }, [sessionId, opp]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(flush, 800);
    return () => clearTimeout(t);
  }, [notes, pitchVersion, panel, flush]);
  useEffect(() => {
    const vis = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('beforeunload', flush);
    return () => { document.removeEventListener('visibilitychange', vis); window.removeEventListener('beforeunload', flush); };
  }, [flush]);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.scrollTo?.(0, 0); }, []);

  if (r.state !== 'ready') return <div className="lie-end"><View r={r} retry={reload}>{() => null}</View></div>;
  const d = r.data;
  if (d.opportunity.id !== opp) return null; // a late response for another lead is ignored
  const pos = session ? session.leads.findIndex((l: any) => l.id === opp) : 0;
  const total = session?.total ?? 1;
  const chosenPitch = pitches.state === 'ready' ? (pitches.data.find((p) => p.version_id === pitchVersion) ?? pitches.data[0]) : null;
  const pitchId = chosenPitch?.version_id ?? null;
  const panels: Record<string, ReactNode> = {
    website: <WebsitePanel d={d} />, profile: <ProfilePanel d={d} />, findings: <FindingsPanel d={d} reload={reload} />,
    pitch: <PitchPanel d={d} pitches={pitches.state === 'ready' ? pitches.data : []} chosen={chosenPitch} setChosen={(v) => setPitchVersion(v)} offer={offer} setOffer={setOffer} />,
    notes: (
      <div className="stack">
        <Field label="Call notes" hint={saved ? `Draft saved ${saved}` : 'Saves as you type; kept if the tab closes.'}><textarea rows={8} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    ),
    history: <HistoryPanel d={d} />,
  };
  const P = (k: string) => {
    const title = PANELS.find(([x]) => x === k)![1];
    return (
      <section key={k} className={`lie-panel${max === k ? ' max' : ''}`} aria-labelledby={`lp-${k}`}>
        <header><h3 id={`lp-${k}`}>{title}</h3><button type="button" className="link" aria-expanded={max === k} onClick={() => setMax(max === k ? null : k)}>{max === k ? 'Restore' : 'Expand'}</button></header>
        <div className="lie-scroll" tabIndex={0} role="region" aria-label={`${title} content`}>{panels[k]}</div>
      </section>
    );
  };
  const outcome = (body: Record<string, unknown>) => post(`/api/lie/opportunities/${opp}/outcomes`, {
    idempotencyKey: key(), sessionId, pitchVersionId: pitchId, offerKey: offer.key, priceQuotedUsd: offer.key ? offer.usd : null, notes: notes || null, dialedPhone: d.header.phone, ...body,
  });
  return (
    <div className="lie-card" ref={top}>
      <header className="lie-head">
        <div className="lie-head-main">
          <p className="small muted">{session ? `Lead ${pos + 1} of ${total}` : 'Follow-up'} · {d.opportunity.campaign_name}</p>
          <h2 className="lie-company">{d.header.company}</h2>
          <p className="small">{[d.header.town, d.header.county, d.header.state].filter(Boolean).join(', ')} · {d.header.local_time} · {d.header.contact_type === 'owner_direct' ? `Owner direct${d.header.owner_contact?.name ? `: ${d.header.owner_contact.name}` : ''}` : 'Business line'}</p>
        </div>
        <div className="row">
          {d.header.phone ? <a className="button lie-tel" href={`tel:${d.header.phone}`}>Call {d.header.phone_display}</a> : <span className="note warn">No phone on file</span>}
          {onNav ? <><button type="button" className="secondary" disabled={pos <= 0} onClick={() => onNav(pos - 1)} aria-label="Previous lead">‹</button><button type="button" className="secondary" disabled={pos >= total - 1} onClick={() => onNav(pos + 1)} aria-label="Skip to next lead">›</button></> : null}
          <button type="button" className="secondary" onClick={onClose}>Close</button>
        </div>
      </header>
      {d.header.suppressed ? <p className="note err" role="alert">Do not contact: {d.header.suppressed.reason}</p> : null}
      <dl className="lie-pinned" aria-label="Pinned">
        <div><dt>Why call?</dt><dd>{d.pinned.why_call}</dd></div>
        <div><dt>Opening offer</dt><dd>{d.pinned.opening_offer ?? '—'}</dd></div>
        <div><dt>Best question</dt><dd>{d.pinned.best_question}</dd></div>
      </dl>
      {wide ? (
        <div className={`lie-cols${max ? ' has-max' : ''}`}>
          {max ? P(max) : (
            <>
              <div className="lie-col" aria-label="Evidence">{P("website")}{P("profile")}{P("history")}</div>
              <div className="lie-col" aria-label="Conversation">{P("findings")}{P("pitch")}{P("notes")}</div>
            </>
          )}
        </div>
      ) : (
        <div className="lie-one">
          <div className="lie-seg" role="tablist" aria-label="Panels">
            {PANELS.map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={panel === k} className={panel === k ? '' : 'secondary'} onClick={() => setPanel(k)}>{t}</button>)}
          </div>
          {P(panel)}
        </div>
      )}
      <OutcomeBar d={d} ask={ask} outcome={outcome} onSaved={onSaved} onInterested={() => onInterested(opp)} />
    </div>
  );
}

function WebsitePanel({ d }: { d: any }) {
  const w = d.website;
  const url = d.business.website as string | null;
  if (!w) return <p>{url ? <>No page check yet for <a href={url} target="_blank" rel="noopener noreferrer">{url}</a>.</> : 'No website on the listing. That is not proof the business has none.'}</p>;
  const exact = w.final_url ?? w.url;
  return (
    <div className="stack">
      <p className="small">Checked {when(w.checked_at)} · {label(w.outcome)}{w.http_status ? ` (${w.http_status})` : ''}</p>
      {w.embed === 'allowed' ? (
        <iframe className="lie-frame" title={`${d.header.company} website`} src={exact} sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" />
      ) : (
        <div className="lie-preview">
          <p><strong>{w.capture?.title ?? 'Untitled page'}</strong></p>
          <p className="small break">{exact}</p>
          {w.capture?.text ? <p className="small prewrap">{String(w.capture.text).slice(0, 600)}</p> : null}
          <p className="small muted">The site does not allow embedding (or it could not be confirmed), so this is the dated evidence captured at the check.</p>
        </div>
      )}
      <a href={exact} target="_blank" rel="noopener noreferrer">Open exact page ↗</a>
    </div>
  );
}

function ProfilePanel({ d }: { d: any }) {
  const p = d.profile;
  return (
    <div className="stack">
      <p>Match: <Badge v={p.profile_match ?? 'unknown'} /></p>
      {p.note ? <p className="small">{p.note}</p> : <p className="small">Checked {when(p.checked_at)}{p.url ? <> · <a href={p.url} target="_blank" rel="noopener noreferrer">profile</a></> : null}</p>}
      {p.note ? null : <p className="small muted">Reviews are not shown without an authorized provider; a missing source is never shown as zero reviews.</p>}
      <a href={d.maps_search_url} target="_blank" rel="noopener noreferrer">Search maps for this business ↗</a>
    </div>
  );
}

function FindingsPanel({ d, reload }: { d: any; reload: () => void }) {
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
    reload();
    return true;
  }, (x) => (x ? 'Saved. The finding history keeps the original.' : null));
  if (!d.findings.length) return <p>No findings recorded yet.</p>;
  return (
    <div className="stack">
      {d.findings.map((f: any, i: number) => (
        <details key={f.id} className="lie-finding" open={i === 0}>
          <summary><strong>{f.customer_task}</strong> <Badge v={f.status} /> <span className="muted small">strength {f.strength}</span></summary>
          <p>{f.owner_correction ? <><strong>Owner says:</strong> {f.owner_correction}<br /><span className="muted small">Originally observed: {f.observed}</span></> : f.observed}</p>
          <p className="small"><em>Hypothesis (not verified):</em> {f.hypothesis}</p>
          <p className="small"><strong>Ask:</strong> {f.discovery_line}</p>
          <p className="small"><strong>Simple fix:</strong> {f.simple_service}</p>
          <details><summary className="small">Technical scope</summary><p className="small">{f.technical_scope}</p></details>
          <p className="small muted">{f.source_url ? <a href={f.source_url} target="_blank" rel="noopener noreferrer">Source</a> : 'Source not recorded'} · checked {when(f.checked_at)}</p>
          <div className="row">
            <button type="button" className="secondary" disabled={a.busy} onClick={() => act(f, 'confirm')}>Confirm</button>
            <button type="button" className="secondary" disabled={a.busy} onClick={() => act(f, 'correct')}>Correct</button>
            <button type="button" className="secondary" disabled={a.busy} onClick={() => act(f, 'dismiss')}>Dismiss</button>
          </div>
        </details>
      ))}
      {a.node}{node}
    </div>
  );
}

export function PitchPanel({ d, pitches, chosen, setChosen, offer, setOffer }: { d: any; pitches: any[]; chosen: any; setChosen: (v: string) => void; offer: { key: string | null; usd: number | null }; setOffer: (o: { key: string | null; usd: number | null }) => void }) {
  const [editing, setEditing] = useState(false);
  const offers = d.offers as any[];
  return (
    <div className="stack">
      <Field label="Pitch">
        <select value={chosen?.version_id ?? ''} onChange={(e) => setChosen(e.target.value)}>
          {pitches.map((p) => <option key={p.version_id} value={p.version_id}>{p.name} (v{p.current_version}{p.kind === 'variant' ? ', my variant' : ''})</option>)}
        </select>
      </Field>
      {chosen ? (
        <>
          {d.prep ? (
            <div className="lie-prep" aria-label="Prepared lines">
              <p className="small"><strong>{d.prep.intro}</strong>{d.prep.noticed ? <> {d.prep.noticed}</> : null}</p>
              {d.prep.county ? <p className="small muted">{d.prep.county.note}</p> : null}
              <p className="small muted">{d.prep.rule}</p>
            </div>
          ) : null}
          <p className="lie-opener">{fill(chosen.body.opener_line, d)}</p>
          {chosen.body.follow ? <p className="small">{fill(chosen.body.follow, d)}</p> : null}
          {chosen.body.script?.length ? (
            <dl className="lie-script" aria-label="Script">
              {chosen.body.script.map((s: { when: string; say: string }, i: number) => (
                <div key={i}><dt className="small muted">{s.when}</dt><dd>{fill(s.say, d)}</dd></div>
              ))}
            </dl>
          ) : null}
          {chosen.body.notes?.length ? <ul className="small muted">{chosen.body.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul> : null}
          <ol className="small">{chosen.body.roadmap.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>
          <button type="button" className="link" onClick={() => setEditing(!editing)}>{editing ? 'Stop editing' : 'Edit this pitch'}</button>
          {editing ? <PitchEditor p={chosen} offers={offers} onSaved={(v) => { setEditing(false); if (v) setChosen(v); }} /> : null}
        </>
      ) : null}
      <h4>Offers</h4>
      <div className="stack">
        {offers.map((o) => (
          <label key={o.key} className={`lie-offer${offer.key === o.key ? ' on' : ''}`}>
            <span className="row nowrap"><input type="radio" name={`offer-${d.opportunity.id}`} checked={offer.key === o.key} onChange={() => setOffer({ key: o.key, usd: o.opening_usd ?? null })} />
              <strong>{o.label}</strong>{o.opening_usd ? ` — $${Number(o.opening_usd).toLocaleString()}` : ' — custom'}{o.key === d.recommended_offer ? <Badge v="recommended" /> : null}</span>
            <span className="small">{o.reason}</span>
            {Array.isArray(o.includes) ? <span className="small muted">Includes: {o.includes.join('; ')}</span> : null}
            {o.cash_terms ? <span className="small muted">{o.cash_terms}</span> : null}
            {o.fallback ? <span className="small lie-internal">Internal floor exists (do not quote it first).</span> : null}
          </label>
        ))}
        {offer.key ? <Field label="Price you quoted (USD)"><input type="number" min={0} value={offer.usd ?? ''} onChange={(e) => setOffer({ ...offer, usd: e.target.value === '' ? null : Number(e.target.value) })} /></Field> : <p className="small muted">Pick the offer you mention so the record shows what was actually quoted.</p>}
      </div>
    </div>
  );
}

/** Fills the script's placeholders from this lead; your own name stays a prompt. */
export const fill = (t: string, d: any) => t.replace(/\{caller\}/g, '[your name]').replace(/\{company\}/g, d.header.company).replace(/\{(finding|observed)\}/g, d.findings[0]?.observed ?? 'one thing you noticed on their site')
  .replace(/\{town\}/g, d.header.town ?? 'your area').replace(/\{county\}/g, d.prep?.county?.name ?? d.header.town ?? 'your area').replace(/\{job\}/g, '[their main job]')
  .replace(/\{signal\}/g, d.opportunity.signal?.description ?? '[the recent event]');

function HistoryPanel({ d }: { d: any }) {
  return (
    <div className="stack">
      {d.attempts.length ? (
        <ul className="timeline">
          {d.attempts.map((a: any) => (
            <li key={a.id}><strong>{label(a.outcome)}</strong> · {when(a.created_at)}{a.pitch_name ? ` · ${a.pitch_name} v${a.pitch_version}` : ''}{a.offer_key ? ` · ${label(a.offer_key)}${a.price_quoted_usd != null ? ` $${a.price_quoted_usd}` : ''}` : ''}
              {a.declined_reason ? <span className="small"> · {label(a.declined_stage)} / {label(a.declined_reason)}</span> : null}
              {a.notes ? <p className="small prewrap">{a.notes}</p> : null}{a.exact_words ? <p className="small">“{a.exact_words}”</p> : null}</li>
          ))}
        </ul>
      ) : <p>No earlier calls.</p>}
      {d.follow_ups.length ? <><h4>Callbacks</h4><ul className="small">{d.follow_ups.map((u: any) => <li key={u.id}>{label(u.status)} · {when(u.due_at, u.timezone)} — {u.reason}</li>)}</ul></> : null}
    </div>
  );
}

// ── Outcomes ─────────────────────────────────────────────────────────────
function OutcomeBar({ d, ask, outcome, onSaved, onInterested }: { d: any; ask: ReturnType<typeof useAsk>['ask']; outcome: (b: Record<string, unknown>) => Promise<any>; onSaved: (next: string | null) => void; onInterested: () => void }) {
  const [form, setForm] = useState<null | 'declined' | 'callback' | 'front_desk'>(null);
  const a = useAction();
  const pc = d.post_call;
  const save = (body: Record<string, unknown>) => void a.run(async () => { const r = await outcome(body); onSaved(r.next); return r; });
  const [dec, setDec] = useState({ stage: '', reason: '', words: '' });
  const [cb, setCb] = useState({ reason: '', local: '', tz: d.header.timezone, askFor: '', withCallback: false });
  const callback = cb.local ? { reason: cb.reason || 'Asked to call back', localDateTime: cb.local.slice(0, 16), timezone: cb.tz, askFor: cb.askFor || null } : null;
  const blocked = Boolean(d.header.suppressed);
  return (
    <div className="lie-bar" role="group" aria-label="Call outcome">
      {form === 'declined' ? (
        <div className="lie-form stack">
          <fieldset><legend>How far did you get?</legend><div className="lie-seg">{pc.declined_stages.map((s: string) => <label key={s} className="check"><input type="radio" name="dstage" checked={dec.stage === s} onChange={() => setDec({ ...dec, stage: s })} /> {label(s)}</label>)}</div></fieldset>
          <fieldset><legend>Why?</legend><div className="lie-seg">{pc.declined_reasons.map((s: string) => <label key={s} className="check"><input type="radio" name="dreason" checked={dec.reason === s} onChange={() => setDec({ ...dec, reason: s })} /> {label(s)}</label>)}</div></fieldset>
          <Field label="Their words (optional)"><input value={dec.words} onChange={(e) => setDec({ ...dec, words: e.target.value })} /></Field>
          <div className="row"><button type="button" disabled={a.busy || !dec.stage || !dec.reason} onClick={() => save({ outcome: 'declined', declinedStage: dec.stage, declinedReason: dec.reason, exactWords: dec.words || null })}>Save declined</button><button type="button" className="secondary" onClick={() => setForm(null)}>Back</button></div>
        </div>
      ) : form === 'callback' || form === 'front_desk' ? (
        <div className="lie-form stack">
          {form === 'front_desk' ? <label className="check"><input type="checkbox" checked={cb.withCallback} onChange={(e) => setCb({ ...cb, withCallback: e.target.checked })} /> They gave a time to call back</label> : null}
          {form === 'callback' || cb.withCallback ? (
            <div className="lie-grid3">
              <Field label="Reason"><input value={cb.reason} onChange={(e) => setCb({ ...cb, reason: e.target.value })} /></Field>
              <Field label="Their local date and time"><input type="datetime-local" value={cb.local} onChange={(e) => setCb({ ...cb, local: e.target.value })} /></Field>
              <Field label="Time zone"><select value={cb.tz} onChange={(e) => setCb({ ...cb, tz: e.target.value })}>{[...new Set([d.header.timezone, ...LIE_TZS])].map((z) => <option key={z}>{z}</option>)}</select></Field>
              <Field label="Ask for"><input value={cb.askFor} onChange={(e) => setCb({ ...cb, askFor: e.target.value })} /></Field>
            </div>
          ) : null}
          <div className="row">
            <button type="button" disabled={a.busy || ((form === 'callback' || cb.withCallback) && !callback)} onClick={() => save({ outcome: form, callback: form === 'callback' || cb.withCallback ? callback : null })}>Save {form === 'callback' ? 'callback' : 'front desk'}</button>
            <button type="button" className="secondary" onClick={() => setForm(null)}>Back</button>
          </div>
        </div>
      ) : (
        <div className="lie-btns">
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => save({ outcome: 'no_answer' })}>No answer</button>
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => save({ outcome: 'voicemail' })}>Voicemail</button>
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => setForm('front_desk')}>Front desk</button>
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => save({ outcome: 'wrong_number' })}>Wrong number</button>
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => setForm('declined')}>Declined</button>
          <button type="button" className="secondary" disabled={a.busy || blocked} onClick={() => setForm('callback')}>Callback</button>
          <button type="button" disabled={a.busy || blocked} onClick={onInterested}>Interested</button>
          <button type="button" className="danger" disabled={a.busy || blocked} onClick={() => void (async () => {
            const ok = await ask({ title: 'Do not contact', body: <p>This stops every future call, email and invitation to this business across all searches and sessions.</p>, fields: [{ name: 'why', label: 'What they said (optional)' }], confirmLabel: 'Record do not contact', danger: true });
            if (ok) save({ outcome: 'do_not_contact', notes: ok.why ? String(ok.why) : null });
          })()}>Do not contact</button>
        </div>
      )}
      {a.node}
    </div>
  );
}

// ── Interested drawer: intake → booking → questionnaire → presales ──────
const SERVICES = ['website', 'booking', 'social', 'local_seo', 'advanced_seo', 'campaign', 'ecommerce', 'expansion', 'b2b'];
export function InterestDrawer({ opp, sessionId, onClose }: { opp: string; sessionId: string | null; onClose: () => void }) {
  const [r, reload] = useResource<any>(`/api/lie/opportunities/${opp}`);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <aside className="lie-drawer" ref={ref} tabIndex={-1} aria-label="Interested">
      <div className="row between"><h2>Interested</h2><button type="button" className="secondary" onClick={onClose}>Close drawer</button></div>
      <View r={r} retry={reload}>
        {(d) => d.opportunity.id !== opp ? null : (
          <div className="stack">
            <p><strong>{d.header.company}</strong> · {d.header.phone_display}</p>
            <Intake d={d} sessionId={sessionId} onSaved={reload} />
            <Booking d={d} onChange={reload} />
            <QuestionnaireBuilder opp={opp} />
            <Presales opp={opp} />
          </div>
        )}
      </View>
    </aside>
  );
}

function Intake({ d, sessionId, onSaved }: { d: any; sessionId: string | null; onSaved: () => void }) {
  const i = d.interest ?? {};
  const pc = d.post_call;
  const [f, setF] = useState(() => ({
    contactName: i.contact_name ?? d.header.owner_contact?.name ?? '', contactRole: i.contact_role ?? '', bestPhone: i.best_phone ?? d.header.phone ?? '', email: i.email ?? '', calendarPref: i.calendar_pref ?? '',
    recap: i.recap ?? '', problemsFeedback: i.problems_feedback ?? '', servicesPitched: (i.services_pitched ?? []) as string[], servicesWanted: (i.services_wanted ?? []) as string[], other: '',
    meetingValue: i.meeting_value ?? '', attendees: i.attendees ?? '', tags: (i.tags ?? []) as string[], visionCustomer: i.vision_customer ?? '', visionJobs: i.vision_jobs ?? '', privateImpressions: i.private_impressions ?? '',
  }));
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const tog = (l: string[], v: string) => (l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);
  const marked = d.attempts.some((a: any) => a.outcome === 'interested');
  const idem = useRef(key());
  const a = useAction();
  const save = () => void a.run(async () => {
    const wanted = [...f.servicesWanted, ...f.other.split(',').map((x) => x.trim()).filter(Boolean)];
    const res = await put(`/api/lie/opportunities/${d.opportunity.id}/interest`, {
      contactName: f.contactName || null, contactRole: f.contactRole || null, bestPhone: f.bestPhone || null, email: f.email || null, calendarPref: f.calendarPref || null,
      recap: f.recap || null, problemsFeedback: f.problemsFeedback || null, servicesPitched: f.servicesPitched, servicesWanted: wanted, meetingValue: f.meetingValue || null, attendees: f.attendees || null,
      tags: f.tags, visionCustomer: f.visionCustomer || null, visionJobs: f.visionJobs || null, privateImpressions: f.privateImpressions || null, expectedVersion: i.version ?? null,
    });
    if (!marked) await post(`/api/lie/opportunities/${d.opportunity.id}/outcomes`, { idempotencyKey: idem.current, sessionId, outcome: 'interested', notes: f.recap || null, dialedPhone: d.header.phone });
    onSaved();
    return res;
  }, 'Intake saved and the call is recorded as Interested.');
  return (
    <section className="card" aria-labelledby="lie-intake">
      <h3 id="lie-intake">Intake</h3>
      <div className="lie-grid3">
        <Field label="Name"><input value={f.contactName} onChange={(e) => set({ contactName: e.target.value })} /></Field>
        <Field label="Role"><input value={f.contactRole} onChange={(e) => set({ contactRole: e.target.value })} /></Field>
        <Field label="Is this the best phone to reach you?"><input type="tel" value={f.bestPhone} onChange={(e) => set({ bestPhone: e.target.value })} /></Field>
        <Field label="Best email"><input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Calendar they use"><select value={f.calendarPref} onChange={(e) => set({ calendarPref: e.target.value })}><option value="">Not asked</option>{pc.calendars.map((c: string) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
      </div>
      <Field label={pc.interest_prompts[0]}><textarea rows={2} value={f.recap} onChange={(e) => set({ recap: e.target.value })} /></Field>
      <Field label={pc.interest_prompts[1]}><textarea rows={2} value={f.problemsFeedback} onChange={(e) => set({ problemsFeedback: e.target.value })} /></Field>
      <fieldset className="option"><legend>{pc.interest_prompts[2]}</legend>
        <p className="small muted">Pitched</p>
        <div className="lie-checks">{SERVICES.map((s) => <label key={s} className="check"><input type="checkbox" checked={f.servicesPitched.includes(s)} onChange={() => set({ servicesPitched: tog(f.servicesPitched, s) })} /> {label(s)}</label>)}</div>
        <p className="small muted">They want</p>
        <div className="lie-checks">{SERVICES.map((s) => <label key={s} className="check"><input type="checkbox" checked={f.servicesWanted.includes(s)} onChange={() => set({ servicesWanted: tog(f.servicesWanted, s) })} /> {label(s)}</label>)}</div>
        <Field label="Something not listed (comma separated)"><input value={f.other} onChange={(e) => set({ other: e.target.value })} /></Field>
      </fieldset>
      <Field label={pc.interest_prompts[3]}><textarea rows={2} value={f.meetingValue} onChange={(e) => set({ meetingValue: e.target.value })} /></Field>
      <Field label="Who else should attend?"><input value={f.attendees} onChange={(e) => set({ attendees: e.target.value })} /></Field>
      <div className="lie-checks" role="group" aria-label="Quick tags">{pc.quick_tags.map((t: string) => <label key={t} className="check"><input type="checkbox" checked={f.tags.includes(t)} onChange={() => set({ tags: tog(f.tags, t) })} /> {label(t)}</label>)}</div>
      <details><summary>Vision (optional)</summary>
        <Field label={pc.vision[0]}><textarea rows={2} value={f.visionCustomer} onChange={(e) => set({ visionCustomer: e.target.value })} /></Field>
        <Field label={pc.vision[1]}><textarea rows={2} value={f.visionJobs} onChange={(e) => set({ visionJobs: e.target.value })} /></Field>
      </details>
      <Field label="Private impressions (only you and managers see these)"><textarea rows={2} value={f.privateImpressions} onChange={(e) => set({ privateImpressions: e.target.value })} /></Field>
      <button type="button" disabled={a.busy} onClick={save}>{marked ? 'Save intake' : 'Save intake and mark Interested'}</button>
      {a.node}
    </section>
  );
}

function Booking({ d, onChange }: { d: any; onChange: () => void }) {
  const opp = d.opportunity.id;
  const saved = Boolean(d.opportunity.engagement_id);
  const [st, reloadSt] = useResource<any[]>(`/api/lie/opportunities/${opp}/booking`);
  const [slots, setSlots] = useState<any>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [meet, setMeet] = useState(true);
  const [invite, setInvite] = useState(true);
  const [review, setReview] = useState(false);
  const [later, setLater] = useState(false);
  const a = useAction();
  const idem = useRef(key());
  const booked = st.state === 'ready' && st.data.some((b) => b.appointment && ['reserved', 'confirmed', 'requested'].includes(b.appointment.status));
  const loadSlots = () => void a.run(async () => { setSlots(await get(`/api/lie/opportunities/${opp}/slots`)); setPick(null); setReview(false); });
  const chosen = slots?.slots.find((s: any) => s.start === pick);
  const confirm = () => void a.run(async () => {
    try {
      const r = await post(`/api/lie/opportunities/${opp}/book`, { startsAt: pick, minutes: slots.minutes, createMeet: meet, sendInvite: invite, idempotencyKey: idem.current });
      setReview(false); reloadSt(); onChange();
      return r;
    } catch (e) {
      if (e instanceof ApiError && e.failure.kind === 'conflict' && e.failure.code === 'slot_taken') {
        const alt = (e.failure.details as any)?.alternatives ?? [];
        setSlots({ ...slots, slots: alt }); setPick(null); setReview(false); idem.current = key();
      }
      throw e;
    }
  }, 'Booked. Status below.');
  return (
    <section className="card" aria-labelledby="lie-book">
      <h3 id="lie-book">Booking</h3>
      <ol className="lie-steps">
        <li className={saved ? 'done' : ''}>
          <strong>1. Save prospect to Made by Marq</strong> {saved ? <Badge v="done" /> : null}
          {!saved ? <div><button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post(`/api/lie/opportunities/${opp}/save-prospect`, {}); onChange(); return r; }, 'Saved as a company, contact and engagement.')}>Save prospect</button></div> : <p className="small muted">Company, contact and engagement exist. Origin is recorded.</p>}
        </li>
        <li className={booked ? 'done' : ''}>
          <strong>2. Pick a time</strong> {!saved ? <span className="small muted">(after step 1)</span> : null}
          {saved && !booked ? (
            <div className="stack">
              <div className="row"><button type="button" className="secondary" disabled={a.busy} onClick={loadSlots}>{slots ? 'Refresh times' : 'Show free times'}</button>
                <label className="check"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Save the profile and schedule later</label></div>
              {later ? <p className="small muted">The intake is saved; the prospect stays Interested until a time is picked.</p> : null}
              {slots && !later ? (
                <>
                  <p className="small">{slots.minutes} minutes · you: {slots.organizer_timezone} · them: {slots.prospect_timezone} · calendar: {slots.calendar}</p>
                  {slots.slots.length ? (
                    <div className="lie-slots" role="radiogroup" aria-label="Free times">
                      {slots.slots.slice(0, 12).map((s: any) => <label key={s.start} className={`lie-slot${pick === s.start ? ' on' : ''}`}><input type="radio" name={`slot-${opp}`} checked={pick === s.start} onChange={() => setPick(s.start)} /> <span>{s.prospect_local}<br /><span className="small muted">you: {s.organizer_local}</span></span></label>)}
                    </div>
                  ) : <p className="note warn">No free times in the booking window.</p>}
                  <Toggle checked={meet} onChange={setMeet}>Create Google Meet</Toggle>
                  <Toggle checked={invite} onChange={setInvite}>Send calendar invitation</Toggle>
                  <button type="button" disabled={!pick} onClick={() => setReview(true)}>Review</button>
                  {review && chosen ? (
                    <div className="note" role="status">
                      <p><strong>Made by Marq × {d.header.company}</strong></p>
                      <p className="small">Them: {chosen.prospect_local} · You: {chosen.organizer_local} · {slots.minutes} min</p>
                      <p className="small">Recipient: {d.interest?.email ?? <em>no email saved — add it in the intake</em>} · Organizer: you</p>
                      <p className="small">Will: reserve the time{meet ? ', create a Meet link' : ''}{invite ? ', send the invitation' : ''}. {slots.calendar === 'off' ? 'Calendar is off here, so an .ics invitation draft waits for owner approval in Deliveries.' : ''}</p>
                      <button type="button" disabled={a.busy} onClick={confirm}>Confirm booking</button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </li>
        <li>
          <strong>3. Meeting and invitation status</strong> <button type="button" className="link" onClick={reloadSt}>Refresh</button>
          <View r={st} retry={reloadSt}>
            {(rows) => rows.length ? (
              <ul className="small">{rows.map((b) => <li key={b.id}>{b.appointment ? when(b.appointment.starts_at) : '—'} · Meet <Badge v={b.meet_status} /> · Invite <Badge v={b.invite_status} />{b.next_step ? <p>{b.next_step}</p> : null}</li>)}</ul>
            ) : <p className="small muted">Nothing booked yet.</p>}
          </View>
        </li>
      </ol>
      {a.node}
    </section>
  );
}

function QuestionnaireBuilder({ opp }: { opp: string }) {
  const dial = useDialing();
  // Drafting and sending a questionnaire need "Send approved proposals" (server: lie-routes.ts).
  if (!dial.can('send_proposals')) return (
    <section className="card" aria-labelledby="lie-qn">
      <h3 id="lie-qn">Questionnaire</h3>
      <Locked need="send_proposals" what="Drafting and sending questionnaires" />
    </section>
  );
  return <QuestionnaireBuilderBody opp={opp} />;
}

function QuestionnaireBuilderBody({ opp }: { opp: string }) {
  const [r, reload] = useResource<any[]>(`/api/lie/opportunities/${opp}/questionnaires`);
  const a = useAction();
  const latest = r.state === 'ready' ? r.data[0] : null;
  return (
    <section className="card" aria-labelledby="lie-qn">
      <h3 id="lie-qn">Questionnaire</h3>
      {r.state !== 'ready' ? <View r={r} retry={reload}>{() => null}</View> : !latest || latest.status === 'superseded' ? (
        <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/lie/opportunities/${opp}/questionnaires`, {}); reload(); })}>Draft questionnaire</button>
      ) : <QnEditor key={`${latest.id}:${latest.status}`} qn={latest} reload={reload} opp={opp} />}
      {a.node}
    </section>
  );
}

function QnEditor({ qn, reload, opp }: { qn: any; reload: () => void; opp: string }) {
  const [fields, setFields] = useState<any[]>(() => [...qn.fields].sort((x, y) => x.order - y.order));
  const [intro, setIntro] = useState(qn.intro);
  const draft = qn.status === 'draft';
  const a = useAction();
  const mv = (i: number, by: number) => { const n = [...fields]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x); setFields(n); };
  const upd = (i: number, p: any) => { const n = [...fields]; n[i] = { ...n[i], ...p }; setFields(n); };
  const save = () => a.run(async () => { await put(`/api/lie/questionnaires/${qn.id}`, { fields: fields.map((f) => ({ id: f.id, prompt: f.prompt, required: f.required, removed: Boolean(f.removed) })), intro }); }, 'Draft saved.');
  const visible = fields.filter((f) => !f.removed);
  return (
    <div className="stack">
      <p className="small">Version {qn.version} · <Badge v={qn.status} />{qn.approved_at ? ` · approved ${when(qn.approved_at)}` : ''}{qn.submitted_at ? ` · answered ${when(qn.submitted_at)}` : ''} · {visible.length} questions</p>
      <div className="lie-qn">
        <ol className="lie-qfields">
          {fields.map((f, i) => (
            <li key={f.id} className={f.removed ? 'removed' : ''}>
              {draft ? <input aria-label={`Question ${i + 1}`} value={f.prompt} onChange={(e) => upd(i, { prompt: e.target.value })} /> : <span>{f.prompt}</span>}
              <span className="small muted">{label(f.type)}{f.prefill ? <> · prefilled <Badge v={f.prefill.provenance} /></> : ''}</span>
              {draft ? (
                <span className="row">
                  <button type="button" className="link" disabled={i === 0} onClick={() => mv(i, -1)} aria-label={`Move question ${i + 1} up`}>Up</button>
                  <button type="button" className="link" disabled={i === fields.length - 1} onClick={() => mv(i, 1)} aria-label={`Move question ${i + 1} down`}>Down</button>
                  <label className="check small"><input type="checkbox" checked={Boolean(f.required)} onChange={(e) => upd(i, { required: e.target.checked })} /> Required</label>
                  <button type="button" className="link" onClick={() => upd(i, { removed: !f.removed })}>{f.removed ? 'Restore' : 'Remove'}</button>
                </span>
              ) : null}
            </li>
          ))}
        </ol>
        <div className="lie-phone" aria-label="Phone preview">
          <p className="small muted">How it looks to them</p>
          <div className="lie-phone-frame">
            <p className="brand">Made by Marq</p>
            <p className="small">{intro.text}</p>
            {visible.map((f) => <div key={f.id} className="lie-pq"><strong className="small">{f.prompt}{f.required ? ' *' : ''}</strong>{f.prefill ? <span className="small muted">Pre-filled: {String(typeof f.prefill.value === 'object' ? JSON.stringify(f.prefill.value) : f.prefill.value)}</span> : null}</div>)}
          </div>
        </div>
      </div>
      {draft ? (
        <>
          <Field label="Email subject"><input value={intro.subject} onChange={(e) => setIntro({ ...intro, subject: e.target.value })} /></Field>
          <Field label="Email text"><textarea rows={3} value={intro.text} onChange={(e) => setIntro({ ...intro, text: e.target.value })} /></Field>
          <div className="row">
            <button type="button" className="secondary" disabled={a.busy} onClick={() => void save()}>Save draft</button>
            <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await put(`/api/lie/questionnaires/${qn.id}`, { fields: fields.map((f) => ({ id: f.id, prompt: f.prompt, required: f.required, removed: Boolean(f.removed) })), intro }); await post(`/api/lie/questionnaires/${qn.id}/approve`, {}); reload(); })}>Approve this version</button>
          </div>
        </>
      ) : qn.status === 'approved' ? (
        <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const x = await post(`/api/lie/questionnaires/${qn.id}/send`, {}); reload(); return x; }, 'Link created. The email is a draft waiting for owner approval in Deliveries.')}>Create link and email draft</button>
      ) : (
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/lie/opportunities/${opp}/questionnaires`, {}); reload(); })}>Start a new version</button>
      )}
      {a.node}
    </div>
  );
}

function Presales({ opp }: { opp: string }) {
  const [r, reload] = useResource<any>(`/api/lie/opportunities/${opp}/presales`);
  const a = useAction();
  const [mo, setMo] = useState({ held: true, decision: 'proposal_requested', revisedScope: '', objections: '' });
  const gen = (kind: string) => void a.run(async () => { const x = await post(`/api/lie/opportunities/${opp}/artifacts`, { kind, idempotencyKey: key() }); reload(); return x; }, (x: any) => `Version ${x.version} made${x.missing.length ? `; ${x.missing.length} items still missing` : ''}.`);
  return (
    <section className="card" aria-labelledby="lie-pre">
      <h3 id="lie-pre">Meeting prep</h3>
      <View r={r} retry={reload}>
        {(d) => (
          <div className="stack">
            {d.item?.stale_reason ? <p className="note warn">{d.item.stale_reason}</p> : null}
            {d.item?.missing?.length ? <p className="small">Missing: {d.item.missing.join('; ')}</p> : null}
            <div className="row"><button type="button" className="secondary" disabled={a.busy} onClick={() => gen('mockup')}>Generate mock-up brief</button><button type="button" className="secondary" disabled={a.busy} onClick={() => gen('plan')}>Generate plan</button></div>
            {d.artifacts.map((x: any) => (
              <details key={x.id}><summary>{label(x.kind)} v{x.version} · profile v{x.profile_version} · {when(x.created_at)} <Badge v={x.visibility ?? 'private'} /></summary>
                <ul className="kv small">
                  {Object.entries(x.content).map(([k, v]) => <li key={k}><span>{label(k)} {x.lineage?.[k] ? <Badge v={x.lineage[k].basis} /> : null}</span><span className="break">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span></li>)}
                </ul>
              </details>
            ))}
            <fieldset className="option"><legend>Meeting outcome</legend>
              <label className="check"><input type="checkbox" checked={mo.held} onChange={(e) => setMo({ ...mo, held: e.target.checked })} /> Meeting held</label>
              <Field label="Decision"><select value={mo.decision} onChange={(e) => setMo({ ...mo, decision: e.target.value })}>{['proposal_requested', 'thinking', 'declined', 'no_show'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
              <Field label="Revised scope"><textarea rows={2} value={mo.revisedScope} onChange={(e) => setMo({ ...mo, revisedScope: e.target.value })} /></Field>
              <Field label="Objections"><textarea rows={2} value={mo.objections} onChange={(e) => setMo({ ...mo, objections: e.target.value })} /></Field>
              <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const x = await post(`/api/lie/opportunities/${opp}/meeting-outcome`, { ...mo, revisedScope: mo.revisedScope || undefined, objections: mo.objections || undefined }); reload(); return x; }, 'Meeting outcome saved.')}>Save outcome</button>
            </fieldset>
            {d.handoff ? <p className="note ok">Handed off to project{d.handoff.project_id ? '' : ' (no project yet)'} · contracted ${(Number(d.handoff.contracted_minor) / 100).toLocaleString()} · invoiced ${(Number(d.handoff.invoiced_minor) / 100).toLocaleString()} · received ${(Number(d.handoff.received_minor) / 100).toLocaleString()}</p> : (
              <div><button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const x = await post(`/api/lie/opportunities/${opp}/handoff`, {}); reload(); return x; }, 'Handed off to one engagement and project.')}>Hand off to delivery</button>
                <p className="small muted">Needs an accepted proposal. Contract, invoice and payment gates stay in the engagement.</p></div>
            )}
          </div>
        )}
      </View>
      {a.node}
    </section>
  );
}
