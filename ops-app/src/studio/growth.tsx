import { useState, type FormEvent } from 'react';
import { View, money, post, useAction, useResource, when } from '../lib';
import { Row, shortDate } from './parts';
import './collab.css';

// Monitor & Improve for one client project (master brief §8; run 2 WS-B).
// Every figure comes from /api/growth/projects/:id, which reads recorded
// data only (metric readings with evidence, client-allocated ad spend,
// module installations, deliveries, service issues, the checks' findings).
// Anything not measured says "Not available" with the reason and the step.

/* eslint-disable @typescript-eslint/no-explicit-any */
const STATE: Record<string, string> = { ok: 'Healthy', warning: 'Warning', critical: 'Critical', not_available: 'Not available', out_of_scope: 'Not in scope' };
const KIND: Record<string, string> = { routine: 'Routine', spend: 'New spend', strategy: 'Strategy change', sensitive: 'Sensitive change' };
const NA = ({ x }: { x: any }) => <span className="ws-row-support">{x.available ? (x.text ?? (x.at ? `${when(x.at)}${x.by ? ` by ${x.by}` : ''}` : '')) : `Not available: ${x.reason}`}</span>;

export function GrowthView({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/growth/projects/${id}`);
  return (
    <div className="ws cb-growth">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / <a href={`/app/studio/project/${id}`}>Project</a> / Performance</p>
      <h2 className="ws-title">Monitor &amp; Improve</h2>
      <View r={r} retry={reload} loading="Loading Monitor & Improve">
        {(d) => (
          <>
            <span className="ws-sub">{d.manager ? `${d.manager.name} · persistent identity, no model running. Agent work happens only through War Room assignments and the agent gate.` : 'No Growth Manager yet: it is created when the owner activates the project.'}</span>
            <p className="ws-note">{d.scope.active ? `Monitoring basis: ${d.scope.basis}.` : d.scope.reason}</p>
            <div className="ws-cols ws-section">
              <Review d={d} id={id} reload={reload} />
              <Health d={d} />
            </div>
            <Leads d={d} />
            <Opportunities d={d} id={id} reload={reload} />
            <div className="ws-cols ws-section">
              <Memory d={d} id={id} reload={reload} />
              <Checks d={d} />
            </div>
            <section className="ws-section" aria-labelledby="gm-coord">
              <h2 id="gm-coord">Recent coordination</h2>
              {d.coordination.length ? <ul className="ws-msgs">{d.coordination.map((m: any) => <li key={m.id} className="system"><span className="who">{m.kind.replace(/_/g, ' ')} · {when(m.created_at)}</span>{m.body || 'Agent draft or review (open the War Room to read it).'}</li>)}</ul>
                : <p className="ws-note" style={{ marginTop: 0 }}>No War Room activity yet.</p>}
              <div className="ws-actions"><a className="button secondary" href={`/app/scaling-map/project/${id}/war-room`}>Open War Room</a></div>
            </section>
          </>
        )}
      </View>
    </div>
  );
}

function Review({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState('');
  const [note, setNote] = useState('');
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/growth/projects/${id}/review`, { focus, note: note || null }); setOpen(false); setFocus(''); setNote(''); reload(); }, 'Review recorded.');
  };
  return (
    <section className="ws-card" aria-labelledby="gm-review">
      <h2 id="gm-review" className="ws-h3">Review and focus</h2>
      <ul className="ws-rows" style={{ marginTop: 8 }}>
        <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Last review</span><NA x={d.lastReview} /></span></div></li>
        <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Current focus</span><NA x={d.currentFocus} /></span></div></li>
        <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Last weekly strategy check</span><span className="ws-row-support">{d.lastStrategyCheck.available ? `${when(d.lastStrategyCheck.at)} · ${d.lastStrategyCheck.findings} finding(s)` : `Not available: ${d.lastStrategyCheck.reason}`}</span></span></div></li>
      </ul>
      {d.canEdit && d.manager ? (open ? (
        <form className="ws-form" onSubmit={submit} style={{ marginTop: 12 }}>
          <label>Current focus<input required minLength={3} maxLength={300} value={focus} onChange={(e) => setFocus(e.target.value)} /></label>
          <label>Review notes (optional)<textarea maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save review</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      ) : <div className="ws-actions"><button type="button" className="secondary sm" onClick={() => setOpen(true)}>Record a review</button></div>) : null}
      {a.node}
    </section>
  );
}

function Health({ d }: { d: any }) {
  return (
    <section className="ws-card" aria-labelledby="gm-health">
      <h2 id="gm-health" className="ws-h3">System health</h2>
      <ul className="ws-rows" style={{ marginTop: 8 }}>
        {d.health.map((h: any) => (
          <li key={h.key}>
            <details className="ws-details">
              <summary className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{h.label}</span><span className="ws-row-support">{h.detail}</span></span>
                <span className={`cb-state ${h.state}`}>{STATE[h.state] ?? h.state}</span></summary>
              <div className="cb-detail">
                {h.signals.length ? <ul className="cb-list">{h.signals.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul> : <p className="ws-note" style={{ marginTop: 0 }}>No signals recorded.</p>}
                {h.ownerStep ? <p className="ws-note">{h.ownerStep}</p> : null}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One series per chart, one axis, values in a table beside it. */
function Bars({ label, points, value, fmt }: { label: string; points: any[]; value: (p: any) => number | null; fmt: (v: number) => string }) {
  const rows = points.filter((p) => value(p) != null);
  if (!rows.length) return null;
  const max = Math.max(...rows.map((p) => value(p)!), 1);
  const W = 320; const H = 140; const pad = 22; const bw = Math.min(36, (W - 8) / points.length - 6);
  return (
    <figure style={{ margin: 0 }}>
      <figcaption className="ws-h3">{label}</figcaption>
      <svg className="cb-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${rows.map((p) => `${p.month} ${fmt(value(p)!)}`).join(', ')}`}>
        <line className="axis" x1="0" x2={W} y1={H - pad} y2={H - pad} />
        {points.map((p, i) => {
          const v = value(p);
          const x = 4 + i * ((W - 8) / points.length) + 3;
          const h = v == null ? 0 : Math.max(2, ((H - pad - 16) * v) / max);
          return (
            <g key={p.month}>
              {v != null ? <rect className="bar" x={x} y={H - pad - h} width={bw} height={h} rx="4"><title>{`${p.month}: ${fmt(v)}`}</title></rect> : null}
              <text x={x + bw / 2} y={H - 6} textAnchor="middle">{p.month.slice(5)}</text>
              {v != null && i === points.length - 1 ? <text x={x + bw / 2} y={H - pad - h - 4} textAnchor="middle">{fmt(v)}</text> : null}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function Leads({ d }: { d: any }) {
  const l = d.leads;
  return (
    <section className="ws-section" aria-labelledby="gm-leads">
      <h2 id="gm-leads">Qualified leads and cost per lead</h2>
      <div className="ws-card">
        {!l.available ? (
          <>
            <p className="ws-note" style={{ marginTop: 0 }}>Not available: {l.reason}</p>
            {l.ownerStep ? <p className="ws-note">{l.ownerStep}</p> : null}
          </>
        ) : (
          <>
            <p className="ws-note" style={{ marginTop: 0 }}>{l.metric.label} (source: {l.metric.source}). Baseline {l.metric.baseline} on {l.metric.baselineOn}; target {l.metric.target}{l.metric.targetOn ? ` by ${l.metric.targetOn}` : ''} (a target, not a promise).</p>
            <div className="cb-charts">
              <Bars label="Qualified leads per month" points={l.points} value={(p) => p.leads} fmt={(v) => String(v)} />
              {l.cpl.available ? <Bars label="Cost per lead (USD)" points={l.points} value={(p) => p.cplMinor} fmt={(v) => money(v)} /> : <p className="ws-note">Cost per lead not available: {l.cpl.reason}</p>}
            </div>
            <details className="ws-details" style={{ marginTop: 8 }}>
              <summary className="ws-row" style={{ minHeight: 44 }}><span className="ws-row-title">Show as a table</span></summary>
              <table className="cb-table">
                <thead><tr><th scope="col">Month</th><th scope="col">Qualified leads</th><th scope="col">Ad spend</th><th scope="col">Cost per lead</th></tr></thead>
                <tbody>{l.points.map((p: any) => <tr key={p.month}><td>{p.month}</td><td>{p.leads ?? 'Not measured'}</td><td>{p.spendMinor == null ? 'None recorded' : money(p.spendMinor)}</td><td>{p.cplMinor == null ? 'Not available' : money(p.cplMinor)}</td></tr>)}</tbody>
              </table>
            </details>
          </>
        )}
      </div>
    </section>
  );
}

function Opportunities({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ area: 'website', title: '', detail: '', changeKind: 'routine' });
  const decide = (o: any, decision: string) => a.run(async () => { await post(`/api/growth/opportunities/${o.id}/decide`, { decision, expectedVersion: o.version }); reload(); }, `Marked ${decision}.`);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/growth/projects/${id}/opportunities`, { ...f, detail: f.detail || null }); setOpen(false); setF({ area: 'website', title: '', detail: '', changeKind: 'routine' }); reload(); }, 'Opportunity added.');
  };
  return (
    <section className="ws-section" aria-labelledby="gm-opp">
      <h2 id="gm-opp">Improvement opportunities</h2>
      {d.opportunities.length ? (
        <ul className="ws-rows ws-card">
          {d.opportunities.map((o: any) => {
            const mayDecide = o.needsOwner ? d.isOwner : d.canEdit;
            return (
              <li key={o.id}>
                <details className="ws-details">
                  <summary className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{o.title}</span>
                    <span className="ws-row-support">{o.areaLabel} · {KIND[o.changeKind]}{o.needsOwner ? ' · needs the owner’s approval' : ''} · {o.source === 'rule' ? `rule ${o.rule}` : 'proposed by a person'} · {shortDate(o.createdAt)}</span></span>
                    <span className="ws-row-end">{o.status}</span></summary>
                  <div className="cb-detail">
                    {o.detail ? <p className="ws-note cb-pre" style={{ marginTop: 0 }}>{o.detail}</p> : null}
                    {o.decidedAt ? <p className="ws-note">{o.status} by {o.decidedBy} on {shortDate(o.decidedAt)}{o.decisionNote ? `: ${o.decisionNote}` : ''}{o.taskId ? '. A task was created.' : ''}</p> : null}
                    {mayDecide && o.status === 'open' ? (
                      <div className="ws-actions">
                        <button type="button" className="sm" disabled={a.busy} onClick={() => void decide(o, 'approved')}>Approve: {o.title}</button>
                        <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void decide(o, 'rejected')}>Reject</button>
                        <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void decide(o, 'dismissed')}>Dismiss</button>
                      </div>
                    ) : null}
                    {d.canEdit && o.status === 'approved' ? <div className="ws-actions"><button type="button" className="secondary sm" disabled={a.busy} onClick={() => void decide(o, 'done')}>Mark done</button></div> : null}
                    {!mayDecide && o.status === 'open' ? <p className="ws-note">{o.needsOwner ? 'Only the owner decides spend, strategy and sensitive changes.' : 'An owner or manager decides this.'}</p> : null}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      ) : <p className="ws-note" style={{ marginTop: 0 }}>None yet. The scheduled checks add them from rules (failed modules, open service issues, lead drops, rising cost per lead), and anyone on the project can propose one.</p>}
      {open ? (
        <form className="ws-form ws-card" onSubmit={submit} style={{ marginTop: 12 }} aria-label="Propose an improvement">
          <label>Area<select value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}>{['website', 'marketing', 'seo', 'automation', 'crm', 'leads', 'other'].map((x) => <option key={x} value={x}>{x === 'crm' ? 'CRM' : x === 'seo' ? 'SEO' : x[0].toUpperCase() + x.slice(1)}</option>)}</select></label>
          <label>Title<input required minLength={3} maxLength={300} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label>Detail<textarea maxLength={4000} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} /></label>
          <label>Kind of change<select value={f.changeKind} onChange={(e) => setF({ ...f, changeKind: e.target.value })}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}{k === 'routine' ? '' : ' (owner approval)'}</option>)}</select></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Add opportunity</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      ) : <div className="ws-actions"><button type="button" className="secondary sm" onClick={() => setOpen(true)}>Propose an improvement</button></div>}
      {a.node}
    </section>
  );
}

function Memory({ d, id, reload }: { d: any; id: string; reload: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ category: 'feedback', title: '', note: '' });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/growth/projects/${id}/memory`, { category: f.category, title: f.title, note: f.note }); setOpen(false); setF({ category: 'feedback', title: '', note: '' }); reload(); }, 'Saved to memory.');
  };
  const retire = (mid: string) => a.run(async () => { await post(`/api/growth/memory/${mid}/supersede`, {}); reload(); }, 'Retired.');
  return (
    <section aria-labelledby="gm-mem">
      <h2 id="gm-mem" className="ws-h2">Memory (references and notes, with where each came from)</h2>
      <ul className="ws-rows ws-card">
        {d.memory.map((c: any) => (
          <li key={c.key}>
            <details className="ws-details">
              <summary className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{c.label}</span><span className="ws-row-support">{c.items.length ? `${c.items.length} record(s)` : 'Nothing recorded'}</span></span></summary>
              {c.items.length ? (
                <ul className="ws-rows">{c.items.map((x: any) => (
                  <li key={x.id}><Row title={x.title} support={`${x.note ? `${x.note} · ` : ''}${x.refType ? `${x.refType.replace(/_/g, ' ')} reference · ` : ''}${x.source === 'person' ? `recorded by ${x.recordedBy}` : x.source === 'activation' ? 'from activation' : 'from a scheduled check'} · ${shortDate(x.at)}`}
                    end={d.canEdit ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void retire(x.id)} aria-label={`Retire ${x.title}`}>Retire</button> : undefined} /></li>
                ))}</ul>
              ) : null}
            </details>
          </li>
        ))}
      </ul>
      {d.canEdit && d.manager ? (open ? (
        <form className="ws-form ws-card" onSubmit={submit} style={{ marginTop: 12 }} aria-label="Add a memory note">
          <label>Category<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{d.memory.map((c: any) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
          <label>Title<input required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label>Note<textarea required maxLength={4000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      ) : <div className="ws-actions"><button type="button" className="secondary sm" onClick={() => setOpen(true)}>Add a note</button></div>) : null}
      {a.node}
    </section>
  );
}

function Checks({ d }: { d: any }) {
  return (
    <section aria-labelledby="gm-checks">
      <h2 id="gm-checks" className="ws-h2">Scheduled checks</h2>
      <ul className="ws-rows ws-card">
        {d.checks.map((c: any) => <li key={c.cadence}><Row title={c.text} support={c.lastRunAt ? `Last run ${when(c.lastRunAt)} · ${c.findings} finding(s)${c.skipped.includes('no_active_contract') ? ' · skipped: no active contract' : ''}` : 'Not run yet'} /></li>)}
      </ul>
      <p className="ws-note">Checks are rules over recorded data. They never call a model and stay inside the contracted scope.</p>
      <h3 className="ws-h3" style={{ marginTop: 16 }}>Recent findings</h3>
      {d.findings.length ? <ul className="ws-rows ws-card" style={{ marginTop: 8 }}>{d.findings.map((f: any) => <li key={f.id}><Row title={f.title} support={`${f.cadence} · ${shortDate(f.created_at)}${f.detail ? ` · ${f.detail.split('\n')[0]}` : ''}`} end={<span className={`cb-state ${f.severity === 'info' ? '' : f.severity}`}>{f.severity}</span>} /></li>)}</ul>
        : <p className="ws-note">None yet.</p>}
    </section>
  );
}
