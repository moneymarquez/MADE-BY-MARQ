import { useState, type FormEvent } from 'react';
import { Mark } from '../../parts';
import { post, put, shortDateOr, useAction, useAsk } from './api';
import { FORMATS, OBJECTIVES, PLATFORM_LABEL, badgeClass, cap, fromBp, fromMinor, toBp, toMinor, usd, type Any } from './util';

// Campaigns: platform, objective, budget, the 30-day estimate from the
// owner's assumptions, readiness, and "Request launch" (an owner approval
// with a spend cap). Nothing is launched from here.

export function CampaignsTab({ d, reload }: { d: Any; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="mk-head">
        <h3>Campaigns</h3>
        {d.can.manage && !adding ? <button type="button" className="secondary sm" onClick={() => setAdding(true)}>New campaign</button> : null}
      </div>
      {!d.can.manage ? <p className="ws-note">The owner or a manager creates campaigns and sets budgets.</p> : null}
      {adding ? <CampaignForm projectId={d.project.id} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} /> : null}
      {d.campaigns.length ? d.campaigns.map((c: Any) => <CampaignCard key={c.id} c={c} can={d.can} reload={reload} />)
        : !adding ? <p className="ws-note">No campaigns yet. A campaign starts as a draft; launching needs an approved strategy, an approved creative and the owner’s spend cap, and an ad account that is not connected yet (OT-ADS-01).</p> : null}
    </>
  );
}

function CampaignForm({ projectId, c, onDone, onCancel }: { projectId: string; c?: Any; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({
    name: c?.name ?? '', platform: c?.platform ?? 'meta', objective: c?.objective ?? 'leads', formats: (c?.formats ?? ['feed']) as string[],
    budgetType: c?.budgetType ?? 'daily', budget: fromMinor(c?.budgetMinor), startOn: c?.startOn ?? '', endOn: c?.endOn ?? '',
  });
  const a = useAction();
  const organic = f.platform === 'organic';
  const budget = organic ? null : toMinor(f.budget);
  const valid = f.name.trim() && !Number.isNaN(budget) && (!f.startOn || !f.endOn || f.endOn >= f.startOn);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const body = { name: f.name.trim(), platform: f.platform, objective: f.objective, formats: f.formats, budgetType: organic || budget == null ? null : f.budgetType, budgetMinor: organic ? null : budget, startOn: f.startOn || null, endOn: f.endOn || null };
    void a.run(() => (c ? put(`/api/studio-tools/marketing/plans/${c.id}`, { ...body, expectedVersion: c.version }) : post(`/api/studio-tools/marketing/projects/${projectId}/plans`, body)))
      .then((r) => { if (r) onDone(); });
  };
  const toggle = (x: string) => setF({ ...f, formats: f.formats.includes(x) ? f.formats.filter((y) => y !== x) : [...f.formats, x] });
  const id = c ? `mk-cf-${c.id}` : 'mk-cf-new';
  return (
    <form className="mk-form ws-card" onSubmit={submit} aria-labelledby={id} style={{ marginTop: 12 }}>
      <h4 id={id} className="ws-h3">{c ? `Edit ${c.name}` : 'New campaign'}</h4>
      {c && c.status === 'approved_not_launched' ? <p className="ws-note" style={{ marginTop: 0 }}>The owner authorized a spend cap of {usd(c.authorizedCapMinor)}. A budget above it removes the authorization and needs a new approval.</p> : null}
      {c && c.status === 'launch_requested' ? <p className="ws-note" style={{ marginTop: 0 }}>Changing the campaign withdraws the launch request waiting for the owner.</p> : null}
      <label className="ws-field">Name<input value={f.name} maxLength={160} required onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <div className="two">
        <label className="ws-field">Platform<select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{Object.entries(PLATFORM_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="ws-field">Objective<select value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })}>{OBJECTIVES.map((k) => <option key={k} value={k}>{cap(k)}</option>)}</select></label>
      </div>
      <fieldset>
        <legend>Formats</legend>
        <div className="mk-chips">{FORMATS.map((x) => <button key={x} type="button" aria-pressed={f.formats.includes(x)} onClick={() => toggle(x)}>{cap(x)}</button>)}</div>
      </fieldset>
      {organic ? <p className="ws-note" style={{ marginTop: 0 }}>Organic campaigns have no paid budget.</p> : (
        <div className="two">
          <label className="ws-field">Budget type<select value={f.budgetType} onChange={(e) => setF({ ...f, budgetType: e.target.value })}><option value="daily">Daily</option><option value="lifetime">Lifetime</option></select></label>
          <label className="ws-field">Budget in dollars<input inputMode="decimal" value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value })} aria-invalid={Number.isNaN(budget)} /></label>
        </div>
      )}
      <div className="two">
        <label className="ws-field">Start date (optional)<input type="date" value={f.startOn} onChange={(e) => setF({ ...f, startOn: e.target.value })} /></label>
        <label className="ws-field">End date (optional)<input type="date" value={f.endOn} onChange={(e) => setF({ ...f, endOn: e.target.value })} /></label>
      </div>
      <div className="ws-actions" style={{ marginTop: 0 }}>
        <button type="submit" disabled={a.busy || !valid}>{c ? 'Save campaign' : 'Create draft campaign'}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
      {a.node}
    </form>
  );
}

function Assumptions({ c, onDone, onCancel }: { c: Any; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({ cpc: fromMinor(c.assumptions.cpcMinor), ctr: fromBp(c.assumptions.ctrBp), conv: fromBp(c.assumptions.convBp), note: c.assumptions.note ?? '' });
  const a = useAction();
  const cpc = toMinor(f.cpc), ctr = toBp(f.ctr), conv = toBp(f.conv);
  const valid = ![cpc, ctr, conv].some((x) => Number.isNaN(x));
  return (
    <form className="mk-form" style={{ marginTop: 12 }} aria-labelledby={`mk-as-${c.id}`} onSubmit={(e) => {
      e.preventDefault();
      if (!valid) return;
      void a.run(() => put(`/api/studio-tools/marketing/plans/${c.id}/assumptions`, { cpcMinor: cpc, ctrBp: ctr, convBp: conv, note: f.note.trim() || null, expectedVersion: c.version })).then((r) => { if (r) onDone(); });
    }}>
      <h5 id={`mk-as-${c.id}`} className="ws-h3">Estimate assumptions</h5>
      <p className="ws-note" style={{ marginTop: 0 }}>Your own assumptions, for example from the client’s past campaigns. They are shown as assumptions, never as results.</p>
      <div className="two">
        <label className="ws-field">Cost per click in dollars<input inputMode="decimal" value={f.cpc} onChange={(e) => setF({ ...f, cpc: e.target.value })} aria-invalid={Number.isNaN(cpc)} /></label>
        <label className="ws-field">Click-through rate %<input inputMode="decimal" value={f.ctr} onChange={(e) => setF({ ...f, ctr: e.target.value })} aria-invalid={Number.isNaN(ctr)} /></label>
        <label className="ws-field">Conversion rate % (click to inquiry)<input inputMode="decimal" value={f.conv} onChange={(e) => setF({ ...f, conv: e.target.value })} aria-invalid={Number.isNaN(conv)} /></label>
        <label className="ws-field">Where these come from<input value={f.note} maxLength={1000} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      </div>
      <div className="ws-actions" style={{ marginTop: 0 }}>
        <button type="submit" disabled={a.busy || !valid}>Save assumptions</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
      {a.node}
    </form>
  );
}

function CampaignCard({ c, can, reload }: { c: Any; can: Any; reload: () => void }) {
  const [mode, setMode] = useState<'' | 'edit' | 'assumptions'>('');
  const a = useAction();
  const q = useAsk();
  const e = c.estimate;
  const budget = c.platform === 'organic' ? 'No paid budget' : c.budgetMinor == null ? 'No budget set' : `${c.budgetType === 'daily' ? 'Daily' : 'Lifetime'} ${usd(c.budgetMinor)}`;
  const dates = c.startOn || c.endOn ? ` · ${c.startOn ? shortDateOr(`${c.startOn}T12:00:00`) : '…'} to ${c.endOn ? shortDateOr(`${c.endOn}T12:00:00`) : '…'}` : '';
  const requestLaunch = async () => {
    const v = await q.ask({
      title: `Request launch: ${c.name}`,
      body: <p className="ws-note" style={{ marginTop: 0 }}>This asks the owner to authorize a spend cap. Even when approved, nothing launches until an ad account is connected (OT-ADS-01). {c.platform === 'organic' ? 'Organic campaigns have a cap of $0.' : `The cap must cover ${usd(c.commitmentMinor)} (${c.budgetType === 'daily' ? `${c.commitmentDays ?? 30} days of the daily budget` : 'the lifetime budget'}).`}</p>,
      fields: c.platform === 'organic' ? [] : [{ name: 'cap', label: 'Spend cap in dollars', type: 'number', required: true, min: 0, initial: c.commitmentMinor / 100 }],
      confirmLabel: 'Send to the owner',
    });
    if (!v) return;
    await a.run(() => post(`/api/studio-tools/marketing/plans/${c.id}/request-launch`, { spendCapMinor: c.platform === 'organic' ? 0 : Math.round(Number(v.cap) * 100), expectedVersion: c.version }), 'Sent to the owner for approval.');
    reload();
  };
  const decide = async (approve: boolean) => {
    let reason: string | null = null;
    const v = await q.ask(approve
      ? { title: `Approve spend cap ${usd(c.requestedCapMinor)}`, body: <p className="ws-note" style={{ marginTop: 0 }}>This authorizes {c.name} up to {usd(c.requestedCapMinor)}. It does not launch anything: no ad account is connected (OT-ADS-01). A later budget increase needs a new approval.</p>, fields: [{ name: 'reason', label: 'Note (optional)', type: 'textarea' }], confirmLabel: 'Approve cap' }
      : { title: `Reject launch: ${c.name}`, fields: [{ name: 'reason', label: 'Why?', type: 'textarea', required: true }], confirmLabel: 'Reject', danger: true });
    if (!v) return;
    reason = String(v.reason ?? '').trim() || null;
    await a.run(() => post(`/api/studio-tools/marketing/plans/${c.id}/launch-decision`, { approve, reason, subjectHash: c.approvalHash }), approve ? 'Approved — not launched.' : 'Rejected.');
    reload();
  };
  const archive = async () => {
    const v = await q.ask({ title: `Archive ${c.name}?`, body: <p style={{ margin: 0 }}>A waiting launch request is withdrawn and any authorization is removed.</p>, confirmLabel: 'Archive', danger: true });
    if (!v) return;
    await a.run(() => post(`/api/studio-tools/marketing/plans/${c.id}/archive`, { expectedVersion: c.version }), 'Archived.');
    reload();
  };
  return (
    <article className="ws-card" aria-labelledby={`mk-c-${c.id}`} style={{ marginTop: 12 }}>
      <div className="mk-head">
        <h3 id={`mk-c-${c.id}`}>{c.name}</h3>
        <span className={badgeClass(c.status)}>{c.status === 'approved_not_launched' ? 'Approved — not launched' : c.statusLabel}</span>
      </div>
      <p className="ws-note">{c.platformLabel} · {cap(c.objective)}{c.formats.length ? ` · ${c.formats.map(cap).join(', ')}` : ''} · {budget}{dates}</p>
      {c.status === 'approved_not_launched' ? <p className="ws-note"><b>{c.statusLabel}.</b> Authorized up to {usd(c.authorizedCapMinor)}{c.authorizedBy ? ` by ${c.authorizedBy}` : ''}{c.authorizedAt ? ` on ${shortDateOr(c.authorizedAt)}` : ''}.</p> : null}
      {c.lastDecision ? <p className="mk-quote">{c.lastDecision}</p> : null}

      <h4 className="ws-h3" style={{ marginTop: 16 }}>30-day estimate</h4>
      <dl className="mk-fig">
        <dt>Spend</dt><dd>{usd(e.spendMinor)}</dd>
        <dd className="na">{e.spendBasis}</dd>
        {e.missing.length || e.spendMinor === 0 || e.spendMinor == null ? null : <>
          <dt>Clicks</dt><dd>{e.clicks.toLocaleString()}</dd>
          <dt>Impressions</dt><dd>{e.impressions.toLocaleString()}</dd>
          <dt>Inquiries</dt><dd>{e.leads.toLocaleString()}</dd>
          <dt>Cost per inquiry</dt><dd>{e.cplMinor == null ? '—' : usd(e.cplMinor)}</dd>
        </>}
      </dl>
      <p className="ws-note">{e.missing.length ? `No click or inquiry estimate: enter ${e.missing.join(', ')}.` : `Assumptions, not results: cost per click ${usd(c.assumptions.cpcMinor)}, click-through ${c.assumptions.ctrBp / 100}%, conversion ${c.assumptions.convBp / 100}%${c.assumptions.note ? ` (${c.assumptions.note})` : ''}.`}</p>
      {mode === 'assumptions' ? <Assumptions c={c} onDone={() => { setMode(''); reload(); }} onCancel={() => setMode('')} /> : null}

      <h4 className="ws-h3" style={{ marginTop: 16 }}>Readiness · {c.ready} of {c.readyOf}</h4>
      <ul className="mk-check" aria-label={`${c.name} readiness`}>
        {c.checklist.map((r: Any) => (
          <li key={r.key} className={r.ready ? 'ok' : undefined}>
            <Mark state={r.ready ? 'done' : 'pending'} />
            <span><span className="t">{r.title}: {r.state}</span><span className="r">{r.reason}</span></span>
          </li>
        ))}
      </ul>
      {c.status === 'draft' && c.requestBlockedBy ? <p className="ws-note">Request launch needs {c.requestBlockedBy}.</p> : null}
      {mode === 'edit' ? <CampaignForm projectId="" c={c} onDone={() => { setMode(''); reload(); }} onCancel={() => setMode('')} /> : null}
      <div className="ws-actions">
        {can.manage && c.canRequestLaunch ? <button type="button" disabled={a.busy} onClick={() => void requestLaunch()}>Request launch</button> : null}
        {can.decideLaunch && c.status === 'launch_requested' && c.approvalHash ? <>
          <button type="button" disabled={a.busy} onClick={() => void decide(true)}>Approve spend cap</button>
          <button type="button" className="secondary" disabled={a.busy} onClick={() => void decide(false)}>Reject</button>
        </> : null}
        {can.manage && mode === '' ? <>
          <button type="button" className="secondary sm" onClick={() => setMode('edit')}>Edit campaign<span className="visually-hidden"> — {c.name}</span></button>
          {c.platform !== 'organic' ? <button type="button" className="secondary sm" onClick={() => setMode('assumptions')}>Edit assumptions<span className="visually-hidden"> — {c.name}</span></button> : null}
          <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void archive()}>Archive<span className="visually-hidden"> — {c.name}</span></button>
        </> : null}
      </div>
      {c.status === 'launch_requested' && !can.decideLaunch ? <p className="ws-note">Only the owner approves the spend cap.</p> : null}
      {a.node}{q.node}
    </article>
  );
}
