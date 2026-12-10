import { useState, type FormEvent, type ReactNode } from 'react';
import { AdaptiveQuestionnaire } from './adaptive';
import { Badge, Empty, Field, Table, View, del, label, money, patch, post, put, useAction, useAsk, useResource, when } from './lib';

// Business profile and universal business diagnostic (DEV-125). Every
// button maps to one server action that re-checks role, scope and state;
// approval happens in the owner's approval queue (hash-bound, step-up).

const DIMENSIONS = [
  'identity_ownership', 'products_services', 'target_customers', 'market_demand', 'competition', 'branding',
  'web_presence', 'search', 'social', 'advertising', 'lead_generation', 'sales_conversion', 'retention',
  'reputation', 'pricing_profitability', 'payments_billing', 'fulfillment_ops', 'staffing_training', 'software',
  'automation_readiness', 'legal_industry_constraints', 'capacity', 'goals_opportunities',
];
const SITUATIONS = ['idea', 'early_launch', 'struggling', 'healthy_growth', 'overwhelmed', 'expansion'];
const SIZE_BANDS = ['pre_revenue', 'solo', 'small', 'mid', 'large'];
const KINDS = ['blocker', 'problem', 'unknown', 'specialist_needed', 'opportunity', 'strength'];
const KIND_TITLES: Record<string, string> = { blocker: 'Hard blockers', problem: 'Problems', unknown: 'Unknowns', specialist_needed: 'Specialists needed', opportunity: 'Opportunities', strength: 'Strengths' };
const LABELS = ['verified', 'assumption', 'research', 'hypothesis'];
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const asLines = (v: unknown) => (Array.isArray(v) ? v.join('\n') : '');

/** Evidence label shown as words beside the claim, never colour alone. */
const Evidence = ({ v }: { v: string }) => <span className="badge" title="Evidence label">evidence: {label(v)}</span>;

export function DiagnosticPanel({ clientId, engagements }: { clientId: string; engagements: any[] }) {
  return (
    <section className="card wide" aria-labelledby="dx-h">
      <h2 id="dx-h">Diagnostic</h2>
      <p className="muted small">Diagnose before prescribing: every recommendation names the findings it addresses. The owner approves each version.</p>
      <ProfileForm clientId={clientId} />
      {engagements.map((e) => <AdaptiveQuestionnaire key={`aq-${e.id}`} clientId={clientId} e={e} />)}
      {engagements.map((e) => <EngagementDiagnostics key={e.id} e={e} />)}
    </section>
  );
}

function ProfileForm({ clientId }: { clientId: string }) {
  const [r, reload] = useResource<any>(`/api/clients/${clientId}/profile`);
  // The action lives here so its result survives the editor remounting on the new version.
  const a = useAction();
  return (
    <details className="panel" aria-label="Business profile">
      <summary>Business profile</summary>
      <View r={r} retry={reload}>{(d) => <ProfileEditor key={d.profile?.version ?? 0} p={d.profile} clientId={clientId} a={a} onSaved={reload} />}</View>
      {a.node}
    </details>
  );
}

function ProfileEditor({ p, clientId, a, onSaved }: { p: any | null; clientId: string; a: ReturnType<typeof useAction>; onSaved: () => void }) {
  const [f, setF] = useState({
    businessName: p?.business_name ?? '', industryText: p?.industry_text ?? '', naicsCode: p?.naics_code ?? '', businessModel: p?.business_model ?? '',
    situations: (p?.stage_situations ?? []) as string[], sizeBand: p?.size_band ?? '',
    geographies: asLines(p?.geographies), customerTypes: asLines(p?.customer_types), goals: asLines(p?.goals), constraints: asLines(p?.constraints),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const toggle = (s: string) => setF({ ...f, situations: f.situations.includes(s) ? f.situations.filter((x) => x !== s) : [...f.situations, s] });
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    if (!f.situations.length) { a.setMsg({ ok: false, text: 'Choose at least one situation.' }); return; }
    void a.run(async () => {
      await put(`/api/clients/${clientId}/profile`, {
        basedOnVersion: p?.version ?? null, businessName: f.businessName, industryText: f.industryText, naicsCode: f.naicsCode.trim() || null,
        businessModel: f.businessModel || null, stageSituations: f.situations, sizeBand: f.sizeBand || null,
        geographies: lines(f.geographies), customerTypes: lines(f.customerTypes), goals: lines(f.goals), constraints: lines(f.constraints),
      });
      onSaved();
    }, 'Profile saved as a new version.');
  };
  return (
    <form className="stack" onSubmit={save}>
      <p className="muted small">{p ? `Version ${p.version}, saved ${when(p.created_at)}${p.created_by_name ? ` by ${p.created_by_name}` : ''}. Saving creates a new version.` : 'No profile yet.'}</p>
      <div className="row wrap">
        <Field label="Business name"><input required maxLength={200} value={f.businessName} onChange={set('businessName')} /></Field>
        <Field label="Industry" hint="Any industry — there is no fixed list"><input required maxLength={300} value={f.industryText} onChange={set('industryText')} /></Field>
        <Field label="NAICS code (optional)" hint="2 to 6 digits"><input inputMode="numeric" pattern="[0-9]{2,6}" maxLength={6} value={f.naicsCode} onChange={set('naicsCode')} /></Field>
        <Field label="Size band">
          <select value={f.sizeBand} onChange={set('sizeBand')}>
            <option value="">Not known yet</option>
            {SIZE_BANDS.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
        </Field>
      </div>
      <fieldset>
        <legend>Situation (choose all that apply)</legend>
        <div className="row wrap">
          {SITUATIONS.map((s) => <label key={s} className="check"><input type="checkbox" checked={f.situations.includes(s)} onChange={() => toggle(s)} /> {label(s)}</label>)}
        </div>
      </fieldset>
      <Field label="Business model"><textarea rows={2} maxLength={2000} value={f.businessModel} onChange={set('businessModel')} /></Field>
      <div className="row wrap">
        <Field label="Geographies" hint="One per line"><textarea rows={2} value={f.geographies} onChange={set('geographies')} /></Field>
        <Field label="Customer types" hint="One per line"><textarea rows={2} value={f.customerTypes} onChange={set('customerTypes')} /></Field>
        <Field label="Goals" hint="One per line"><textarea rows={2} value={f.goals} onChange={set('goals')} /></Field>
        <Field label="Constraints" hint="One per line"><textarea rows={2} value={f.constraints} onChange={set('constraints')} /></Field>
      </div>
      <button type="submit" disabled={a.busy}>Save profile</button>
    </form>
  );
}

function EngagementDiagnostics({ e }: { e: any }) {
  const [r, reload] = useResource<any>(`/api/engagements/${e.id}/diagnostics`);
  const [open, setOpen] = useState<string | null>(null);
  const a = useAction();
  return (
    <details className="panel" aria-label={`Diagnostics for ${e.title}`}>
      <summary>Diagnostics: {e.title}</summary>
      <View r={r} retry={reload}>
        {(d) => {
          const hasOpen = d.diagnostics.some((x: any) => x.status === 'draft' || x.status === 'in_review');
          const shown = open ?? d.diagnostics[0]?.id ?? null;
          return (
            <>
              <Table empty="No diagnostic yet." rows={d.diagnostics} cols={[
                ['Version', (x) => `v${x.version}`],
                ['Status', (x) => <Badge v={x.status} />],
                ['Profile', (x) => `v${x.profile_version}`],
                ['Findings', (x) => x.findings],
                ['Approved', (x) => when(x.approved_at)],
                ['Action', (x) => (
                  <div className="row wrap">
                    <button type="button" className="secondary" aria-pressed={shown === x.id} onClick={() => setOpen(x.id)}>Open</button>
                    {x.status === 'approved' && !hasOpen ? (
                      <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const n = await post<{ id: string }>(`/api/diagnostics/${x.id}/new-version`, {}); setOpen(n.id); reload(); }, 'New draft version created from the approved one.')}>New version</button>
                    ) : null}
                  </div>
                )],
              ]} />
              {!hasOpen && !d.diagnostics.length ? (
                d.latestProfileVersion ? (
                  <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const n = await post<{ id: string }>(`/api/engagements/${e.id}/diagnostics`, {}); setOpen(n.id); reload(); }, 'Diagnostic draft started.')}>Start diagnostic</button>
                ) : <p className="muted small">Save the business profile first; the diagnostic is drafted from it.</p>
              ) : null}
              {a.node}
              {shown ? <DiagnosticEditor key={shown} id={shown} onChange={reload} /> : null}
            </>
          );
        }}
      </View>
    </details>
  );
}

function DiagnosticEditor({ id, onChange }: { id: string; onChange: () => void }) {
  const [r, reload] = useResource<any>(`/api/diagnostics/${id}`);
  const a = useAction();
  const q = useAsk();
  const done = () => { reload(); onChange(); };
  const remove = (path: string, what: string) => void (async () => {
    if (await q.ask({ title: `Remove this ${what}?`, confirmLabel: 'Remove', danger: true })) await a.run(async () => { await del(path); done(); }, `The ${what} was removed.`);
  })();
  return (
    <View r={r} retry={reload}>
      {(d) => {
        const draft = d.diagnostic.status === 'draft';
        const byId = new Map<string, any>(d.findings.map((f: any) => [f.id, f]));
        return (
          <div className="stack">
            <h4>Version {d.diagnostic.version} <Badge v={d.diagnostic.status} /></h4>
            <p className="muted small">
              {draft ? 'Draft: findings, recommendations and the roadmap can be changed until it is submitted.'
                : d.diagnostic.status === 'in_review' ? 'Waiting for the owner in the approval queue. It cannot be changed while in review.'
                  : d.diagnostic.status === 'approved' ? `Approved ${when(d.diagnostic.approved_at)}. To change it, start a new version.` : 'Superseded by a newer approved version.'}
              {d.approval?.status === 'rejected' && draft ? ` Last request was rejected: ${d.approval.reason ?? 'no reason given'}.` : ''}
            </p>
            {draft ? <button type="button" disabled={a.busy || !d.findings.length} onClick={() => void a.run(async () => { await post(`/api/diagnostics/${id}/submit`, {}); done(); }, 'Sent to the owner for approval.')}>Submit for approval</button> : null}
            {a.node}
            {q.node}
            <h4>Findings</h4>
            {!d.findings.length ? <Empty title="No findings yet." /> : KINDS.map((k) => {
              const rows = d.findings.filter((f: any) => f.kind === k);
              if (!rows.length) return null;
              return (
                <section key={k} aria-label={KIND_TITLES[k]}>
                  <h5>{KIND_TITLES[k]} ({rows.length})</h5>
                  <ul>
                    {rows.map((f: any) => (
                      <li key={f.id}>
                        <span className="muted small">{label(f.dimension)}</span> · {f.statement} <Evidence v={f.evidence_label} />{' '}
                        <span className="small">severity {f.severity} · confidence {f.confidence}</span>
                        {f.not_applicable ? <> · <span className="badge">not applicable: {f.not_applicable_reason}</span></> : null}
                        {f.kind === 'blocker' ? <> · <span className="badge">{f.resolved_at ? 'resolved' : 'unresolved'}</span></> : null}
                        {f.root_cause_hypothesis ? <div className="small">Root-cause hypothesis: {f.root_cause_hypothesis}</div> : null}
                        {draft ? (
                          <div className="row wrap">
                            {f.kind === 'blocker' ? <ResolveButton f={f} onDone={done} /> : null}
                            <button type="button" className="secondary" disabled={a.busy} onClick={() => remove(`/api/diagnostic-findings/${f.id}`, 'finding')}>Remove</button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {draft ? <AddFinding id={id} onDone={done} /> : null}
            <h4>Recommendations</h4>
            <Table empty="No recommendations yet." rows={d.recommendations} cols={[
              ['Item', (x) => <>{x.title}{x.item_code ? <span className="muted small"> ({x.item_code})</span> : null} <span className="badge">{x.item_kind}</span></>],
              ['Decision', (x) => <Badge v={x.decision} />],
              ['Why', (x) => x.rationale],
              ['Addresses', (x) => x.human_added && !x.finding_ids.length ? <span className="badge">human-added</span> : <ul>{x.finding_ids.map((fid: string) => <li key={fid} className="small">{byId.get(fid)?.statement ?? '—'}</li>)}</ul>],
              ['Expected impact (hypothesis)', (x) => x.expected_impact ?? '—'],
              ['Estimate', (x) => [x.effort_estimate, x.cost_estimate_minor !== null ? `${money(x.cost_estimate_minor)} (unapproved)` : null].filter(Boolean).join(' · ') || '—'],
              ['Action', (x) => draft ? <button type="button" className="secondary" disabled={a.busy} onClick={() => remove(`/api/diagnostic-recommendations/${x.id}`, 'recommendation')}>Remove</button> : '—'],
            ]} />
            {draft ? <AddRecommendation id={id} findings={d.findings} onDone={done} /> : null}
            <h4>30 / 60 / 90-day roadmap</h4>
            <div className="row wrap">
              {[30, 60, 90].map((w) => (
                <section key={w} aria-label={`${w} days`}>
                  <h5>{w} days</h5>
                  {d.roadmap.filter((x: any) => x.window_days === w).length ? (
                    <ul>
                      {d.roadmap.filter((x: any) => x.window_days === w).map((x: any) => (
                        <li key={x.id}>
                          {x.title}
                          {x.depends_on.length ? <span className="muted small"> · after {x.depends_on.map((dep: string) => d.roadmap.find((y: any) => y.id === dep)?.title).filter(Boolean).join(', ')}</span> : null}
                          {draft ? <> <button type="button" className="secondary" disabled={a.busy} onClick={() => remove(`/api/diagnostic-roadmap-items/${x.id}`, 'roadmap item')}>Remove</button></> : null}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="muted small">Nothing yet.</p>}
                </section>
              ))}
            </div>
            {draft ? <AddRoadmapItem id={id} recs={d.recommendations} items={d.roadmap} onDone={done} /> : null}
            <Report r={d.report} />
          </div>
        );
      }}
    </View>
  );
}

function ResolveButton({ f, onDone }: { f: any; onDone: () => void }) {
  const a = useAction();
  return (
    <>
      <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => {
        await patch(`/api/diagnostic-findings/${f.id}`, { resolved: !f.resolved_at });
        onDone();
      })}>{f.resolved_at ? 'Mark unresolved' : 'Mark resolved'}</button>
      {a.node}
    </>
  );
}

function AddFinding({ id, onDone }: { id: string; onDone: () => void }) {
  const a = useAction();
  const blank = { dimension: 'market_demand', kind: 'problem', statement: '', evidenceLabel: 'assumption', severity: '2', confidence: 'medium', source: '', rootCause: '', notApplicable: false, reason: '' };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      await post(`/api/diagnostics/${id}/findings`, {
        dimension: f.dimension, kind: f.kind, statement: f.statement, evidenceLabel: f.evidenceLabel, severity: Number(f.severity), confidence: f.confidence,
        evidence: f.source.trim() ? { source: f.source.trim() } : undefined, rootCauseHypothesis: f.rootCause || null,
        notApplicable: f.notApplicable || undefined, notApplicableReason: f.notApplicable ? f.reason : undefined,
      });
      setF(blank);
      onDone();
    }, 'Finding added.');
  };
  return (
    <form className="stack" onSubmit={submit} aria-label="Add a finding">
      <h5>Add a finding</h5>
      <div className="row wrap">
        <Field label="Dimension"><select value={f.dimension} onChange={set('dimension')}>{DIMENSIONS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Kind"><select value={f.kind} onChange={set('kind')}>{KINDS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Evidence label"><select value={f.evidenceLabel} onChange={set('evidenceLabel')}>{LABELS.map((x) => <option key={x} value={x}>{x}</option>)}</select></Field>
        <Field label="Severity"><select value={f.severity} onChange={set('severity')}><option value="1">1 (low)</option><option value="2">2</option><option value="3">3 (high)</option></select></Field>
        <Field label="Confidence"><select value={f.confidence} onChange={set('confidence')}><option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></Field>
      </div>
      <Field label="Statement"><textarea required rows={2} maxLength={2000} value={f.statement} onChange={set('statement')} /></Field>
      <div className="row wrap">
        <Field label="Evidence source (optional)" hint="Document, call, record or cited page"><input maxLength={300} value={f.source} onChange={set('source')} /></Field>
        <Field label="Root-cause hypothesis (optional)"><input maxLength={2000} value={f.rootCause} onChange={set('rootCause')} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={f.notApplicable} onChange={(e) => setF({ ...f, notApplicable: e.target.checked })} /> This dimension does not apply</label>
      {f.notApplicable ? <Field label="Why it does not apply"><input required maxLength={500} value={f.reason} onChange={set('reason')} /></Field> : null}
      <button type="submit" disabled={a.busy}>Add finding</button>
      {a.node}
    </form>
  );
}

function AddRecommendation({ id, findings, onDone }: { id: string; findings: any[]; onDone: () => void }) {
  const a = useAction();
  const blank = { title: '', itemCode: '', itemKind: 'service', decision: 'recommended', rationale: '', expectedImpact: '', effort: '', cost: '', humanAdded: false, findingIds: [] as string[] };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const toggle = (x: string) => setF({ ...f, findingIds: f.findingIds.includes(x) ? f.findingIds.filter((y) => y !== x) : [...f.findingIds, x] });
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!f.findingIds.length && !f.humanAdded) { a.setMsg({ ok: false, text: 'Link at least one finding, or mark it as human-added.' }); return; }
    const cost = f.cost.trim() ? Math.round(Number(f.cost.replace(/[^0-9.]/g, '')) * 100) : null;
    void a.run(async () => {
      await post(`/api/diagnostics/${id}/recommendations`, {
        findingIds: f.findingIds, title: f.title, itemCode: f.itemCode || null, itemKind: f.itemKind, decision: f.decision, rationale: f.rationale,
        expectedImpact: f.expectedImpact || null, effortEstimate: f.effort || null, costEstimateMinor: cost !== null && Number.isFinite(cost) ? cost : null, humanAdded: f.humanAdded,
      });
      setF(blank);
      onDone();
    }, 'Recommendation added.');
  };
  return (
    <form className="stack" onSubmit={submit} aria-label="Add a recommendation">
      <h5>Add a recommendation</h5>
      <div className="row wrap">
        <Field label="Service or automation"><input required maxLength={300} value={f.title} onChange={set('title')} /></Field>
        <Field label="Code (optional)" hint="Free text until the catalog exists"><input maxLength={120} value={f.itemCode} onChange={set('itemCode')} /></Field>
        <Field label="Type"><select value={f.itemKind} onChange={set('itemKind')}><option value="service">service</option><option value="automation">automation</option></select></Field>
        <Field label="Decision"><select value={f.decision} onChange={set('decision')}><option value="recommended">recommended</option><option value="optional">optional</option><option value="excluded">excluded</option></select></Field>
      </div>
      <Field label="Rationale (required)" hint="Why this is recommended, optional or excluded"><textarea required rows={2} maxLength={4000} value={f.rationale} onChange={set('rationale')} /></Field>
      <fieldset>
        <legend>Findings it addresses</legend>
        {findings.length ? findings.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={f.findingIds.includes(x.id)} onChange={() => toggle(x.id)} /> {label(x.kind)}: {x.statement}</label>) : <p className="muted small">Add findings first.</p>}
        <label className="check"><input type="checkbox" checked={f.humanAdded} onChange={(e) => setF({ ...f, humanAdded: e.target.checked })} /> Human-added (not tied to a finding; the rationale explains it)</label>
      </fieldset>
      <div className="row wrap">
        <Field label="Expected impact (hypothesis)"><input maxLength={2000} value={f.expectedImpact} onChange={set('expectedImpact')} /></Field>
        <Field label="Effort estimate"><input maxLength={200} value={f.effort} onChange={set('effort')} /></Field>
        <Field label="Cost estimate (USD, unapproved)"><input inputMode="decimal" value={f.cost} onChange={set('cost')} /></Field>
      </div>
      <button type="submit" disabled={a.busy}>Add recommendation</button>
      {a.node}
    </form>
  );
}

function AddRoadmapItem({ id, recs, items, onDone }: { id: string; recs: any[]; items: any[]; onDone: () => void }) {
  const a = useAction();
  const blank = { windowDays: '30', title: '', recommendationId: '', dependsOn: [] as string[] };
  const [f, setF] = useState(blank);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      await post(`/api/diagnostics/${id}/roadmap`, { windowDays: Number(f.windowDays), title: f.title, recommendationId: f.recommendationId || null, dependsOn: f.dependsOn });
      setF(blank);
      onDone();
    }, 'Roadmap item added.');
  };
  return (
    <form className="stack" onSubmit={submit} aria-label="Add a roadmap item">
      <h5>Add a roadmap item</h5>
      <div className="row wrap">
        <Field label="Window"><select value={f.windowDays} onChange={(e) => setF({ ...f, windowDays: e.target.value })}><option value="30">30 days</option><option value="60">60 days</option><option value="90">90 days</option></select></Field>
        <Field label="Title"><input required maxLength={300} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="For recommendation (optional)"><select value={f.recommendationId} onChange={(e) => setF({ ...f, recommendationId: e.target.value })}><option value="">None</option>{recs.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
      </div>
      {items.length ? (
        <fieldset>
          <legend>Depends on</legend>
          {items.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={f.dependsOn.includes(x.id)} onChange={() => setF({ ...f, dependsOn: f.dependsOn.includes(x.id) ? f.dependsOn.filter((y) => y !== x.id) : [...f.dependsOn, x.id] })} /> {x.window_days} days: {x.title}</label>)}
        </fieldset>
      ) : null}
      <button type="submit" disabled={a.busy}>Add roadmap item</button>
      {a.node}
    </form>
  );
}

function Section({ title, rows, render }: { title: string; rows: any[]; render: (x: any) => ReactNode }) {
  return (
    <section aria-label={title}>
      <h5>{title}</h5>
      {rows.length ? <ul>{rows.map((x, i) => <li key={x.id ?? i}>{render(x)}</li>)}</ul> : <p className="muted small">None.</p>}
    </section>
  );
}

function Report({ r }: { r: any }) {
  const f = (x: any) => <>{x.statement} <span className="muted small">({label(x.dimension)})</span> <Evidence v={x.evidence_label} /></>;
  const rec = (x: any) => <>{x.title} <Badge v={x.decision} /> <span className="small">— {x.rationale}</span></>;
  const s = r.executive_summary;
  return (
    <details className="panel" aria-label="Report">
      <summary>Report</summary>
      <section aria-label="Executive summary">
        <h5>Executive summary</h5>
        <p>{s.business_name ?? 'This business'} ({s.industry ?? 'industry not set'}), {(s.situations ?? []).map(label).join(', ') || 'situation not set'}. Status: {label(s.status)}.
          {' '}{s.counts.problem} problem(s), {s.counts.opportunity} opportunity(ies), {s.counts.strength} strength(s), {s.counts.unknown} unknown(s), {s.open_blockers} unresolved hard blocker(s); {s.recommended} recommended item(s).</p>
      </section>
      <section aria-label="Situation">
        <h5>Situation</h5>
        <p className="small">Profile v{r.situation.profile_version} · {r.situation.industry_text}{r.situation.naics_code ? ` · NAICS ${r.situation.naics_code}` : ''}{r.situation.size_band ? ` · ${label(r.situation.size_band)}` : ''}</p>
        {r.situation.goals.length ? <p className="small">Goals: {r.situation.goals.join('; ')}</p> : null}
        {r.situation.constraints.length ? <p className="small">Constraints: {r.situation.constraints.join('; ')}</p> : null}
      </section>
      <Section title="Verified findings" rows={r.verified_findings} render={f} />
      <Section title="Assumptions to confirm" rows={r.assumptions_to_confirm} render={f} />
      <Section title="Strengths" rows={r.strengths} render={f} />
      <Section title="Problems and root-cause hypotheses" rows={r.problems} render={(x) => <>{f(x)}{x.root_cause_hypothesis ? <div className="small">Hypothesis: {x.root_cause_hypothesis}</div> : null}</>} />
      <Section title="Opportunities" rows={r.opportunities} render={f} />
      <Section title="Hard blockers" rows={r.hard_blockers} render={f} />
      <Section title="Unknowns" rows={r.unknowns} render={f} />
      <Section title="Specialists needed" rows={r.specialists_needed} render={f} />
      <Section title="Recommended services" rows={r.recommended_services} render={rec} />
      <Section title="Recommended automations" rows={r.recommended_automations} render={rec} />
      <Section title="Excluded, and why" rows={r.excluded} render={rec} />
      <Section title="Effort and cost assumptions" rows={r.effort_and_cost_assumptions} render={(x) => <>{x.title}: {[x.effort_estimate, x.cost_estimate_minor !== null ? `${money(x.cost_estimate_minor)} (unapproved)` : null].filter(Boolean).join(' · ')}</>} />
      <Section title="Expected impact (hypotheses)" rows={r.expected_impact} render={(x) => <>{x.title}: {x.expected_impact} <Evidence v="hypothesis" /></>} />
      <Section title="Dependencies" rows={r.dependencies} render={(x) => <>{x.title} after {x.depends_on.join(', ')}</>} />
      <Section title="30/60/90 roadmap" rows={[30, 60, 90].flatMap((w) => r.roadmap[w].map((x: any) => ({ ...x, w })))} render={(x) => <>{x.w} days: {x.title}</>} />
      <Section title="Owner decisions required" rows={r.owner_decisions_required.map((t: string) => ({ t }))} render={(x) => x.t} />
      <section aria-label="Draft proposal">
        <h5>Draft proposal</h5>
        <p className="muted small">{r.draft_proposal.note}</p>
      </section>
    </details>
  );
}

/** Soft, advisory readiness note on the proposal step (D-29): never blocks. */
export function DiagnosticNote({ engagementId }: { engagementId: string }) {
  const [r] = useResource<{ diagnostic: 'approved' | 'none' | 'draft' }>(`/api/engagements/${engagementId}/diagnostic-readiness`);
  if (r.state !== 'ready' || r.data.diagnostic === 'approved') return null;
  return <p className="note warn small" role="note">No approved diagnostic yet (advisory). {r.data.diagnostic === 'draft' ? 'A diagnostic is in progress.' : 'Start one in the Diagnostic panel.'} Proposals are not blocked.</p>;
}
