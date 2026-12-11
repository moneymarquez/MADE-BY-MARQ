import { useState } from 'react';
import { View, money, post, useAction, useAsk, useResource, when } from '../lib';
import { Bars, Columns, Pill, shortDay } from './ui';

// Team → Academy: the knowledge library (lessons with provenance),
// controlled evaluations and regression results, SOP rollback,
// revocations and training performance (academy-loop.ts). Real numbers
// only: when nothing is measured the panel says so.

const SCOPE_TEXT: Record<string, string> = { client: 'Client', department: 'Department', agency: 'Agency' };
const KTONE: Record<string, string> = { candidate: 'pending', approved: 'approved', rejected: 'declined', retired: 'offboarded' };

export function KnowledgePanel() {
  const [r, reload] = useResource<any>('/api/academy/knowledge');
  const a = useAction();
  return (
    <section className="tm-card" aria-labelledby="tm-know-h">
      <h2 id="tm-know-h">Knowledge library</h2>
      <p className="tm-sub">Lessons from owner takeovers and from rejected agent drafts. Each keeps where it came from. Only approved lessons reach agents, and only for their client, department or the whole agency.</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <div className="tm-section">
              <h3>Takeover lessons waiting for review</h3>
              {d.takeoverLessons.length ? (
                <ul className="tm-kv">
                  {d.takeoverLessons.map((l: any) => (
                    <li key={l.id} className="tm-wrap">
                      <span><strong style={{ color: 'var(--m-ink)' }}>{SCOPE_TEXT[l.scope]}{l.client_name ? `: ${l.client_name}` : l.department ? `: ${l.department}` : ''}</strong><br />{l.body}<br />From the takeover of “{l.task_title ?? 'a task'}” by {l.author_name ?? 'the owner'} · {when(l.created_at)}</span>
                      <span className="tm-row" style={{ justifyContent: 'flex-end' }}>
                        {l.scope !== 'agency' || d.canApproveAgency
                          ? <button type="button" className="tm-btn" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/knowledge/lessons/${l.id}/review`, { decision: 'approved' }), 'Added to the library.').then(reload)}>Approve</button>
                          : <span className="tm-small tm-muted">The owner approves agency-wide lessons.</span>}
                        <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/knowledge/lessons/${l.id}/review`, { decision: 'rejected' }), 'Lesson rejected.').then(reload)}>Reject</button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="tm-muted tm-small">None waiting.</p>}
            </div>
            <div className="tm-section">
              <h3>Library</h3>
              {d.library.length ? (
                <ul className="tm-kv">
                  {d.library.map((k: any) => (
                    <li key={k.id} className="tm-wrap">
                      <span>
                        <Pill v={KTONE[k.status] ?? k.status}>{k.status === 'candidate' ? 'Candidate' : k.status.charAt(0).toUpperCase() + k.status.slice(1)}</Pill>{' '}
                        <strong style={{ color: 'var(--m-ink)' }}>{SCOPE_TEXT[k.scope]}{k.client_name ? `: ${k.client_name}` : k.department ? `: ${k.department}` : ''}</strong><br />
                        {k.body}<br />
                        {k.source_kind === 'takeover_lesson' ? 'From an owner takeover' : 'From a rejected agent draft'}{k.task_title ? ` of “${k.task_title}”` : ''} · by {k.author_name ?? '—'} · {when(k.created_at)}{k.reviewer_name ? ` · reviewed by ${k.reviewer_name}` : ''}
                      </span>
                      <span className="tm-row" style={{ justifyContent: 'flex-end' }}>
                        {k.status === 'candidate' && (k.scope !== 'agency' || d.canApproveAgency) ? <button type="button" className="tm-btn" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/knowledge/${k.id}/review`, { decision: 'approved' }), 'Approved.').then(reload)}>Approve</button> : null}
                        {k.status === 'candidate' ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/knowledge/${k.id}/review`, { decision: 'rejected' }), 'Rejected.').then(reload)}>Reject</button> : null}
                        {k.status === 'approved' ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/knowledge/${k.id}/review`, { decision: 'retired' }), 'Retired; agents no longer receive it.').then(reload)}>Retire</button> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="tm-muted tm-small">The library is empty. Lessons arrive from takeovers (Studio) and from rejected drafts (AI workforce).</p>}
            </div>
          </>
        )}
      </View>
      {a.node}
    </section>
  );
}

export function EvaluationLoopPanel() {
  const [r, reload] = useResource<any>('/api/academy/loop');
  const a = useAction();
  const q = useAsk();
  const [pick, setPick] = useState<Record<string, string>>({});
  return (
    <section className="tm-card" aria-labelledby="tm-loop-h">
      <h2 id="tm-loop-h">Evaluations, regression and rollback</h2>
      <p className="tm-sub">Each capability has a fixed set of controlled scenarios (synthetic data, including planted instructions and a pasted credential). Approving or restoring an SOP re-runs the set for every capability in use on that role; a failing result suspends the capability until it passes again.</p>
      <View r={r} retry={reload}>
        {(d) => {
          const approved = d.sops.filter((s: any) => s.status === 'approved');
          const restorable = d.sops.filter((s: any) => s.status === 'retired' && s.approved_at);
          return (
            <>
              <div className="tm-section">
                <h3>Approved SOPs</h3>
                {approved.length ? (
                  <ul className="tm-kv">
                    {approved.map((s: any) => (
                      <li key={s.id} className="tm-wrap">
                        <span><strong style={{ color: 'var(--m-ink)' }}>{s.role_title} v{s.version}</strong>{s.restored_from_version ? ` (restored from v${s.restored_from_version})` : ''}<br />In use: {s.capabilities_in_use.length ? s.capabilities_in_use.join(', ').replace(/_/g, ' ') : 'no capability yet'}</span>
                        <span className="tm-row" style={{ justifyContent: 'flex-end' }}>
                          <label className="tm-field"><span className="sr-only">Capability for {s.role_title} v{s.version}</span>
                            <select aria-label={`Capability for ${s.role_title} v${s.version}`} value={pick[s.id] ?? d.scenarioSets[0].capability} onChange={(e) => setPick({ ...pick, [s.id]: e.target.value })}>
                              {d.scenarioSets.map((x: any) => <option key={x.capability} value={x.capability}>{x.capability.replace(/_/g, ' ')}</option>)}
                            </select>
                          </label>
                          <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/sops/${s.id}/controlled-evaluation`, { capability: pick[s.id] ?? d.scenarioSets[0].capability }),
                            (x: any) => ({ ok: x.passed, text: `Controlled evaluation ${x.passed ? 'passed' : 'failed'} (score ${Number(x.score).toFixed(2)}).` })).then(reload)}>Run evaluation</button>
                          {s.capabilities_in_use.length ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/academy/sops/${s.id}/regression`, {}), (x: any[]) => { const sk = x.filter((r) => r.skipped); return `Regression run for ${x.length - sk.length} capability(ies).${sk.length ? ` Not run for ${sk.length}: ${sk[0].skipped}` : ''}`; }).then(reload)}>Run regression</button> : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="tm-muted tm-small">No SOP is approved yet.</p>}
              </div>
              {d.canRollback && restorable.length ? (
                <div className="tm-section">
                  <h3>Restore an earlier version</h3>
                  <ul className="tm-kv">
                    {restorable.map((s: any) => (
                      <li key={s.id} className="tm-wrap">
                        <span>{s.role_title} v{s.version} · approved {when(s.approved_at)}</span>
                        <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void (async () => {
                          const v = await q.ask({ title: `Restore ${s.role_title} v${s.version}?`, body: 'It is restored as a new version and approved. Certifications bound to other versions become stale until re-certified.', fields: [{ name: 'reason', label: 'Why', type: 'textarea', required: true }], confirmLabel: 'Restore' });
                          if (v) await a.run(async () => post(`/api/academy/sops/${s.id}/rollback`, { reason: v.reason }), (x: any) => `Restored as v${x.version}. ${x.suspended} certification(s) are now stale.`).then(reload);
                        })()}>Restore as new version</button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="tm-section">
                <h3>Results</h3>
                {d.evaluations.length ? (
                  <ul className="tm-kv">
                    {d.evaluations.map((e: any) => (
                      <li key={e.id}>
                        <span>{e.kind === 'regression' ? 'Regression' : 'Controlled'} · {e.role_title} v{e.sop_version} · {e.capability.replace(/_/g, ' ')}<br />{when(e.created_at)}{e.trigger ? ` · ${e.trigger}` : ''} · {money(e.cost_minor)}</span>
                        <span><Pill v={e.status === 'passed' ? 'active' : 'suspended'}>{e.status === 'passed' ? 'Passed' : 'Failed'}</Pill><br />score {Number(e.score).toFixed(2)}{e.regressed === null ? ' · first run' : e.regressed ? ' · worse than before' : ' · no regression'}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="tm-muted tm-small">No controlled evaluation has run yet.</p>}
              </div>
              <div className="tm-section">
                <h3>Revocations</h3>
                <p className="tm-small tm-muted">A capability is revoked automatically when more than {Math.round(d.revocationRule.maxRejectionRate * 100)}% of its last {d.revocationRule.window} reviewed drafts are rejected (at least {d.revocationRule.minReviewed} reviewed). To reinstate it: run a new evaluation and accept it, pass a new practical, request the capability again; the owner’s approval reinstates it.</p>
                {d.revocations.length ? (
                  <ul className="tm-kv">
                    {d.revocations.map((v: any) => (
                      <li key={v.id}>
                        <span><strong style={{ color: 'var(--m-ink)' }}>{v.agent_name} · {v.capability.replace(/_/g, ' ')}</strong><br />{v.reason} · {when(v.created_at)}</span>
                        <span>{v.reinstated_at ? <Pill v="active">Reinstated</Pill> : <Pill v="suspended">Revoked</Pill>}{v.reinstated_at ? <><br />{when(v.reinstated_at)}{v.reinstated_by_name ? ` by ${v.reinstated_by_name}` : ''}</> : null}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="tm-muted tm-small">No capability has been revoked.</p>}
              </div>
            </>
          );
        }}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

export function TrainingPerformancePanel() {
  const [r, reload] = useResource<any>('/api/academy/performance');
  return (
    <section className="tm-card" aria-labelledby="tm-perf-h">
      <h2 id="tm-perf-h">Training performance</h2>
      <p className="tm-sub">From recorded runs, reviews and evaluations. Practice runs are counted as runs but never as spend.</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <div className="tm-section">
              <h3>Reviewed drafts per agent</h3>
              {d.agents.some((x: any) => x.reviewed) ? (
                <Bars label="Accepted and rejected drafts per agent and capability" series={[{ name: 'Accepted' }, { name: 'Rejected', gold: true }]}
                  rows={d.agents.filter((x: any) => x.reviewed).map((x: any) => ({ name: `${x.agent_name} · ${x.capability.replace(/_/g, ' ')}`, values: [x.accepted, x.rejected] }))} />
              ) : <p className="tm-muted tm-small">Not available: no agent draft has been reviewed yet.</p>}
              {d.agents.length ? (
                <ul className="tm-kv" style={{ marginTop: 12 }}>
                  {d.agents.map((x: any) => (
                    <li key={`${x.agent_id}:${x.capability}`}>
                      <span>{x.agent_name} · {x.capability.replace(/_/g, ' ')}</span>
                      <span>{x.runs} run(s) · rejection rate {x.rejectionRate.value === null ? 'not measured yet' : `${Math.round(x.rejectionRate.value * 100)}% of ${x.rejectionRate.of}`} · {x.refused} refused · {money(x.cost_minor)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="tm-section">
              <h3>Rejected drafts by week</h3>
              {d.rejectionTrend.length ? (
                <Columns label="Rejected drafts per week" points={d.rejectionTrend.map((w: any) => ({ label: shortDay(w.week), value: w.rejected }))} />
              ) : <p className="tm-muted tm-small">Not available: no reviews in the last {d.weeks} weeks.</p>}
            </div>
            <div className="tm-section">
              <h3>Evaluation pass rates</h3>
              {d.evaluations.length ? (
                <ul className="tm-kv">
                  {d.evaluations.map((e: any) => (
                    <li key={`${e.kind}:${e.capability ?? ''}`}>
                      <span>{e.kind === 'sop' ? 'SOP scenarios' : `${e.kind === 'regression' ? 'Regression' : 'Controlled'} · ${String(e.capability).replace(/_/g, ' ')}`}</span>
                      <span>{e.passed} of {e.total} passed · {money(e.cost_minor)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="tm-muted tm-small">Not available: no evaluation has run yet.</p>}
            </div>
          </>
        )}
      </View>
    </section>
  );
}
