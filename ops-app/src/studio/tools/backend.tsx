import { useState, type FormEvent } from 'react';
import { View, post, put, useAction, useResource } from '../../lib';
import { Bar, Row } from '../parts';
import type { ToolProps } from './shared';
import { Switch } from './automation/ui';
import { dt, usd } from './automation/fmt';
import { ClientDevelopment } from './backend/development';

// Backend Studio production tools (master brief §7, MB-7.5 Backend). On a
// client's department page: environments (staging, production), the
// infrastructure checklist, integration setup checklists for the purchased
// scope, testing results with evidence and recorded costs (owner only). On
// the global dashboard: system health, active builds, test progress and
// what needs attention — all from records; nothing is estimated.

export function BackendTools({ projectId }: ToolProps) {
  return projectId ? <ProjectBackend projectId={projectId} /> : <BackendDashboard />;
}

const ENV_STATUS: Record<string, string> = { not_set_up: 'Not set up', building: 'Building', live: 'Live', down: 'Down', paused: 'Paused' };
const CHECK_STATUS: Record<string, string> = { not_checked: 'Not checked', done: 'Done', passed: 'Passed', failed: 'Failed', not_applicable: 'Not applicable' };
const CAT: Record<string, string> = { hosting: 'Hosting', domains: 'Domains', database: 'Database', storage: 'Storage', security: 'Security', functional: 'Functional', errors: 'Errors', readiness: 'Readiness' };
const badge = (s: string) => (s === 'done' || s === 'passed' || s === 'live' ? 'ok' : s === 'failed' || s === 'down' ? 'et-badge-bad' : s === 'building' ? 'info' : '');
const healthText = (h: any) => (!h ? 'Not checked' : `${h.mode === 'fixture' ? 'Fixture result (no request sent)' : 'Live check'}: ${h.ok ? 'OK' : 'Failing'}${h.statusCode ? ` (HTTP ${h.statusCode})` : ''}${h.ms != null ? ` in ${h.ms} ms` : ''} · ${dt(h.checkedAt)}`);

function ProjectBackend({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/backend/projects/${projectId}`);
  return (
    <View r={r} retry={reload} loading="Loading backend">
      {(d) => (
        <div className="et">
          <section className="ws-section" aria-labelledby="be-env"><h2 id="be-env">Environments</h2>
            <p className="ws-note" style={{ marginTop: 0 }}>Health checks: {d.healthChecker.mode === 'fixture' ? `fixture checker (${d.healthChecker.reason}); no request is sent.` : 'live HTTP check of the address.'}</p>
            <div className="et-pair">{d.environments.map((e: any) => <Environment key={e.kind} e={e} projectId={projectId} canEdit={d.can.editEnvironments} reload={reload} />)}</div>
          </section>
          <Checks title="Infrastructure" area="infrastructure" list={d.infrastructure} projectId={projectId} reload={reload} cats={['hosting', 'domains', 'database', 'storage', 'security']} />
          <Integrations d={d.integrations} projectId={projectId} reload={reload} />
          <Checks title="Testing" area="testing" list={d.testing} projectId={projectId} reload={reload} cats={['functional', 'security', 'errors', 'readiness']} />
          <ClientDevelopment projectId={projectId} />
          <Costs projectId={projectId} canSee={d.can.seeCosts} />
        </div>
      )}
    </View>
  );
}

function Environment({ e, projectId, canEdit, reload }: { e: any; projectId: string; canEdit: boolean; reload: () => void }) {
  const [edit, setEdit] = useState<any>(null);
  const a = useAction();
  const name = e.kind === 'staging' ? 'Staging' : 'Production';
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      await put(`/api/studio-tools/backend/projects/${projectId}/environments/${e.kind}`, { url: edit.url.trim() || null, status: edit.status, lastDeployAt: edit.lastDeployAt ? new Date(edit.lastDeployAt).toISOString() : null, lastDeployNote: edit.note.trim() || null, expectedVersion: e.version });
      setEdit(null);
      reload();
    }, `${name} saved.`);
  };
  return (
    <article className="ws-card" aria-labelledby={`env-${e.kind}`}>
      <div className="ws-head-row"><h3 id={`env-${e.kind}`} style={{ margin: 0 }}>{name}</h3><span className={`ws-badge ${badge(e.status)}`}>{ENV_STATUS[e.status]}</span></div>
      <dl className="et-kv">
        <dt>Address</dt><dd>{e.url ? <a href={e.url} target="_blank" rel="noreferrer noopener">{e.url}</a> : 'Not recorded'}</dd>
        <dt>Last deploy</dt><dd>{e.lastDeployAt ? `${dt(e.lastDeployAt)}${e.lastDeployNote ? ` · ${e.lastDeployNote}` : ''}` : 'Not recorded'}</dd>
        <dt>Health</dt><dd>{healthText(e.health)}</dd>
      </dl>
      {canEdit ? (
        <div className="ws-actions">
          <button type="button" className="secondary sm" aria-label={`Edit ${name}`} onClick={() => setEdit(edit ? null : { url: e.url ?? '', status: e.status, lastDeployAt: e.lastDeployAt ? new Date(e.lastDeployAt).toISOString().slice(0, 16) : '', note: e.lastDeployNote ?? '' })}>{edit ? 'Cancel' : 'Edit'}</button>
          {e.url ? <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Check health of ${name}`} onClick={() => void a.run(async () => { const r = await post(`/api/studio-tools/backend/projects/${projectId}/environments/${e.kind}/health`, {}); reload(); return r; }, (r: any) => ({ ok: r.ok, text: healthText(r) }))}>Check health</button> : null}
        </div>
      ) : <p className="ws-note">Only the owner or a manager changes environments.</p>}
      {edit ? (
        <form className="ws-form" onSubmit={save} style={{ marginTop: 12 }} aria-label={`${name} details`}>
          <label>{name} address (https)<input type="url" value={edit.url} pattern="https://.+" placeholder="https://" onChange={(x) => setEdit({ ...edit, url: x.target.value })} /></label>
          <label>{name} status<select value={edit.status} onChange={(x) => setEdit({ ...edit, status: x.target.value })}>{Object.entries(ENV_STATUS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
          <label>{name} last deploy<input type="datetime-local" value={edit.lastDeployAt} onChange={(x) => setEdit({ ...edit, lastDeployAt: x.target.value })} /></label>
          <label>{name} deploy note<input maxLength={500} value={edit.note} onChange={(x) => setEdit({ ...edit, note: x.target.value })} /></label>
          <div><button type="submit" disabled={a.busy}>Save {name.toLowerCase()}</button></div>
        </form>
      ) : null}
      {a.node}
    </article>
  );
}

function Checks({ title, area, list, projectId, reload, cats }: { title: string; area: string; list: any; projectId: string; reload: () => void; cats: string[] }) {
  const [open, setOpen] = useState<any>(null);
  const [add, setAdd] = useState({ category: cats[0], title: '' });
  const a = useAction();
  const s = list.summary;
  const statuses = area === 'testing' ? ['not_checked', 'passed', 'failed', 'not_applicable'] : ['not_checked', 'done', 'failed', 'not_applicable'];
  const record = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => {
      await put(`/api/studio-tools/backend/projects/${projectId}/checks/${area}/${open.key}`, { status: open.status, evidence: open.evidence.trim() || null, evidenceUrl: open.evidenceUrl.trim() || null, expectedVersion: open.version });
      setOpen(null);
      reload();
    }, 'Result recorded.');
  };
  const pct = s.applicable ? Math.round((s.good / s.applicable) * 100) : null;
  return (
    <section className="ws-section" aria-labelledby={`be-${area}`}>
      <h2 id={`be-${area}`}>{title}</h2>
      <p className="ws-note" style={{ marginTop: 0 }}>{s.good} of {s.applicable} {area === 'testing' ? 'passed' : 'done'}{s.failed ? `, ${s.failed} failed` : ''}{s.notChecked ? `, ${s.notChecked} not checked` : ''}. A result counts only with recorded evidence.</p>
      <Bar percent={pct} label={`${title} progress`} />
      {cats.map((c) => {
        const items = list.items.filter((x: any) => x.category === c);
        if (!items.length) return null;
        return (
          <div key={c}>
            <h4>{CAT[c]}</h4>
            <ul className="ws-rows ws-card">{items.map((x: any) => (
              <li key={x.key}>
                <Row title={x.title} support={x.status === 'not_checked' ? 'Not checked yet' : `${x.evidence ?? 'No evidence'}${x.by ? ` · ${x.by}, ${dt(x.at)}` : ''}`}
                  end={<><span className={`ws-badge ${badge(x.status)}`}>{CHECK_STATUS[x.status]}</span>
                    <button type="button" className="secondary sm" aria-label={`Record result: ${x.title}`} onClick={() => setOpen(open?.key === x.key ? null : { key: x.key, title: x.title, status: x.status === 'not_checked' ? statuses[1] : x.status, evidence: x.evidence ?? '', evidenceUrl: x.evidenceUrl ?? '', version: x.version })}>Record</button></>} />
                {x.evidenceUrl ? <p className="ws-note" style={{ marginTop: -8, marginBottom: 12 }}><a href={x.evidenceUrl} target="_blank" rel="noreferrer noopener">Evidence link</a></p> : null}
                {open?.key === x.key ? (
                  <form className="ws-form" onSubmit={record} style={{ paddingBottom: 12 }} aria-label={`Result for ${x.title}`}>
                    <label>Result<select value={open.status} onChange={(e) => setOpen({ ...open, status: e.target.value })}>{statuses.map((k) => <option key={k} value={k}>{CHECK_STATUS[k]}</option>)}</select></label>
                    <label>Evidence: what was checked and what you saw<textarea maxLength={2000} required={['done', 'passed', 'failed'].includes(open.status)} value={open.evidence} onChange={(e) => setOpen({ ...open, evidence: e.target.value })} /></label>
                    <label>Evidence link (optional, https)<input type="url" pattern="https://.+" value={open.evidenceUrl} onChange={(e) => setOpen({ ...open, evidenceUrl: e.target.value })} /></label>
                    <div><button type="submit" disabled={a.busy}>Save result</button></div>
                  </form>
                ) : null}
              </li>
            ))}</ul>
          </div>
        );
      })}
      <form className="et-inline" style={{ marginTop: 12 }} aria-label={`Add a ${title.toLowerCase()} item`}
        onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/studio-tools/backend/projects/${projectId}/checks/${area}`, add); setAdd({ ...add, title: '' }); reload(); }, 'Item added.'); }}>
        <label className="ws-field">Category<select value={add.category} onChange={(e) => setAdd({ ...add, category: e.target.value })}>{cats.map((c) => <option key={c} value={c}>{CAT[c]}</option>)}</select></label>
        <label className="ws-field">New item<input value={add.title} maxLength={200} required onChange={(e) => setAdd({ ...add, title: e.target.value })} /></label>
        <button type="submit" className="secondary" disabled={a.busy}>Add item</button>
      </form>
      {a.node}
    </section>
  );
}

function Integrations({ d, projectId, reload }: { d: any; projectId: string; reload: () => void }) {
  const [add, setAdd] = useState({ key: '', reason: '' });
  const a = useAction();
  return (
    <section className="ws-section" aria-labelledby="be-int">
      <h2 id="be-int">Integrations</h2>
      <p className="ws-note" style={{ marginTop: 0 }}>{d.scope.sources.length ? `Shown for the purchased scope: ${d.scope.sources.join('; ')}.` : d.scope.hasAcceptedOption ? 'The accepted option has no services that need an integration.' : 'No accepted proposal option or installed module yet, so no integration is in scope.'} Vendor menus and links are unverified until someone walks through them.</p>
      {d.groups.map((g: any) => (
        <div key={g.key}>
          <h3 style={{ marginTop: 16 }}>{g.label}</h3>
          {g.items.map((it: any) => <Integration key={it.key} it={it} projectId={projectId} reload={reload} />)}
        </div>
      ))}
      {d.addable.length ? (
        <form className="ws-form ws-card" style={{ marginTop: 12 }} aria-label="Add an integration outside the matched scope"
          onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/studio-tools/backend/projects/${projectId}/integrations`, add); setAdd({ key: '', reason: '' }); reload(); }, 'Integration added.'); }}>
          <label>Add an integration<select value={add.key} required onChange={(e) => setAdd({ ...add, key: e.target.value })}><option value="">Choose one</option>{d.addable.map((x: any) => <option key={x.key} value={x.key}>{x.name}</option>)}</select></label>
          <label>Why it is in scope<input value={add.reason} maxLength={500} required onChange={(e) => setAdd({ ...add, reason: e.target.value })} /></label>
          <div><button type="submit" className="secondary" disabled={a.busy}>Add integration</button></div>
          {a.node}
        </form>
      ) : null}
    </section>
  );
}

function Integration({ it, projectId, reload }: { it: any; projectId: string; reload: () => void }) {
  const a = useAction();
  return (
    <article className="ws-card" aria-labelledby={`int-${it.key}`}>
      <div className="ws-head-row"><h4 id={`int-${it.key}`} style={{ margin: 0, textTransform: 'none', letterSpacing: 0, color: 'inherit', fontSize: 16 }}>{it.name}</h4><span className="ws-muted ws-small">{it.progress.done} of {it.progress.total} steps</span></div>
      <p className="ws-note" style={{ marginTop: 4 }}>{it.purpose} {it.matchedBy.length ? `In scope because of ${it.matchedBy.join('; ')}.` : it.addedReason ? `Added: ${it.addedReason}` : ''}</p>
      <Bar percent={it.progress.percent} label={`${it.name} setup progress`} />
      {it.ownerBlockers.length ? <p className="ws-note" role="note">Waiting on the owner or client for {it.ownerBlockers.join(', ')}.</p> : null}
      <details style={{ marginTop: 8 }}>
        <summary>Setup steps</summary>
        <ol className="et-steps" style={{ maxHeight: 420, overflowY: 'auto' }} tabIndex={0} aria-label={`${it.name} steps`}>
          {it.steps.map((s: any) => (
            <li key={s.key}>
              <Switch label={s.text} checked={s.done} disabled={!s.canToggle || a.busy}
                help={<>{s.modeText}{s.ownerOnly ? ` · Owner only: ${s.ownerOnlyText}` : ''}{s.done ? ` · Done by ${s.doneBy}, ${dt(s.doneAt)}` : ''}</>}
                onChange={(v) => void a.run(async () => { await put(`/api/studio-tools/backend/projects/${projectId}/integrations/${it.key}/steps/${s.key}`, { done: v, note: null, expectedVersion: it.version }); reload(); }, v ? 'Step done.' : 'Step reopened.')} />
              {s.link ? <a className="ws-small" href={s.link} target="_blank" rel="noreferrer noopener">Open {new URL(s.link).hostname}</a> : null}
            </li>
          ))}
        </ol>
      </details>
      {a.node}
    </article>
  );
}

function Costs({ projectId, canSee }: { projectId: string; canSee: boolean }) {
  return (
    <section className="ws-section" aria-labelledby="be-cost">
      <h2 id="be-cost">Cost management</h2>
      {canSee ? <CostBody projectId={projectId} /> : <p className="ws-note" style={{ marginTop: 0 }}>Only the owner sees client costs.</p>}
    </section>
  );
}
function CostBody({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/backend/projects/${projectId}/costs`);
  return (
    <View r={r} retry={reload} loading="Loading costs">
      {(c) => (
        <>
          <p className="ws-note" style={{ marginTop: 0 }}>{c.note}</p>
          {c.expensesRecorded ? (
            <>
              <p className="et-sentence">{c.byCategory.map((x: any) => `${x.category[0].toUpperCase() + x.category.slice(1)} ${usd(x.totalMinor)}`).join(' · ')}</p>
              <ul className="ws-rows ws-card" style={{ marginTop: 12 }}>{c.expenses.map((e: any) => <li key={e.id}><Row title={`${e.description}${e.vendor ? ` (${e.vendor})` : ''}`} support={`${e.category} · ${e.incurredOn}${e.recurrence !== 'none' ? ` · ${e.recurrence}` : ''}`} end={usd(e.amountMinor)} /></li>)}</ul>
            </>
          ) : <p className="et-sentence">Infrastructure and external costs: Not recorded. Record them in Finance → Expenses, allocated to this client.</p>}
          <p className="ws-note">Agent runs: {c.agentRuns ? `${usd(c.agentRuns.totalMinor)} over ${c.agentRuns.runs} run(s)` : 'Not recorded'}. Automation tests: {c.automationTests ? `${usd(c.automationTests.totalMinor)} over ${c.automationTests.runs} run(s). ${c.automationTests.note}` : 'Not recorded'}.</p>
        </>
      )}
    </View>
  );
}

function BackendDashboard() {
  const [r, reload] = useResource<any>('/api/studio-tools/backend/dashboard');
  return (
    <View r={r} retry={reload} loading="Loading backend">
      {(d) => {
        const c = d.systemHealth.counts;
        return (
          <div className="et">
            <section className="ws-section" aria-labelledby="bd-h"><h2 id="bd-h">System health</h2>
              <p className="et-sentence">{d.systemHealth.environments.length
                ? <><b>{c.liveOk}</b> passing and <b>{c.liveFailing}</b> failing live checks; <b>{c.fixtureOnly}</b> checked by the fixture only; <b>{c.notChecked}</b> not checked.</>
                : 'No environments recorded yet.'}</p>
              <p className="ws-note">Checker: {d.systemHealth.checker}.</p>
              {d.systemHealth.environments.length ? (
                <ul className="ws-rows ws-card" style={{ marginTop: 12 }}>{d.systemHealth.environments.map((e: any) => (
                  <li key={`${e.projectId}-${e.kind}`}><Row title={`${e.clientName} · ${e.kind === 'staging' ? 'Staging' : 'Production'}`} href={`/app/studio/project/${e.projectId}/backend`} support={`${e.url ?? 'No address'} · ${healthText(e.health)}`} end={<span className={`ws-badge ${badge(e.status)}`}>{ENV_STATUS[e.status]}</span>} /></li>
                ))}</ul>
              ) : null}
            </section>
            <section className="ws-section" aria-labelledby="bd-b"><h2 id="bd-b">Active builds</h2>
              {d.activeBuilds.length ? (
                <ul className="ws-rows ws-card">{d.activeBuilds.map((b: any) => <li key={b.projectId}><Row title={b.clientName} href={`/app/studio/project/${b.projectId}/backend`} support={`${b.open} open backend job(s): ${b.inProgress} in progress, ${b.review} in review, ${b.blocked} blocked`} /></li>)}</ul>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>No open backend jobs on active projects.</p>}
            </section>
            <section className="ws-section" aria-labelledby="bd-t"><h2 id="bd-t">Test progress</h2>
              {d.testProgress.length ? (
                <ul className="ws-rows ws-card">{d.testProgress.map((t: any) => (
                  <li key={t.projectId}><a className="ws-row" href={`/app/studio/project/${t.projectId}/backend`} style={{ display: 'block' }}>
                    <span className="ws-row-title">{t.clientName}</span>
                    <span className="ws-row-support">{t.passed} of {t.applicable} passed{t.failed ? `, ${t.failed} failed` : ''}</span>
                    <Bar percent={t.percent} label={`${t.clientName} test progress`} />
                  </a></li>
                ))}</ul>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>No test results recorded yet.</p>}
            </section>
            <section className="ws-section" aria-labelledby="bd-a"><h2 id="bd-a">Needs attention</h2>
              {d.attention.length ? (
                <ul className="ws-rows ws-card">{d.attention.map((x: any, i: number) => <li key={i}><Row title={x.title} support={x.support} href={`/app/studio/project/${x.projectId}/backend`} /></li>)}</ul>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing in Backend needs you right now.</p>}
            </section>
          </div>
        );
      }}
    </View>
  );
}
