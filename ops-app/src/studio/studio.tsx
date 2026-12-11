import { useState, type FormEvent } from 'react';
import { Empty, View, navigate, post, useAction, useAsk, useResource } from '../lib';
import { Bar, DEPTS, DeptIcon, Mark, Row, deptLabel, shortDate, statusLabel } from './parts';

// Studio (master brief §7, W2). Every figure comes from /api/studio*, which
// counts the one shared task queue on the server. When there is nothing to
// count the screen says "Not available" and why; it never shows a made-up
// number. Department dashboards are purpose-built rows, bars and lists, not
// repeated metric boxes.

type Role = 'owner' | 'manager' | 'staff';
const isDept = (s: string | undefined): s is (typeof DEPTS)[number]['key'] => DEPTS.some((d) => d.key === s);
const UUID = /^[0-9a-f-]{36}$/i;

export function StudioSection({ rest, role }: { rest: string[]; role: Role }) {
  if (rest[0] === 'project' && rest[1] && UUID.test(rest[1])) {
    if (rest[2] === 'growth') return <GrowthView id={rest[1]} />;
    if (isDept(rest[2])) return <ProjectDepartment id={rest[1]} dept={rest[2]} />;
    return <ClientProject id={rest[1]} />;
  }
  if (rest[0] === 'takeover' && rest[1] && UUID.test(rest[1])) return <Takeover id={rest[1]} />;
  if (isDept(rest[0])) return <DepartmentDashboard dept={rest[0]} />;
  return <StudioHome role={role} />;
}

const pct = (p: { percent: number | null }) => (p.percent == null ? 'Not available' : `${p.percent}%`);

function StudioHome({ role }: { role: Role }) {
  const [r, reload] = useResource<any>('/api/studio');
  return (
    <div className="ws">
      <p className="ws-sub" style={{ margin: 0 }}>Client production across Design, Marketing, SEO, Backend and Automation.</p>
      <View r={r} retry={reload} loading="Loading Studio">
        {(d) => (
          <div className="ws-cols ws-section" style={{ gridTemplateColumns: undefined }}>
            <section aria-labelledby="st-projects" style={{ gridColumn: '1 / -1' }}>
              <h2 id="st-projects" className="ws-h2">Projects</h2>
              {d.projects.length ? (
                <div className="ws-cols">
                  {d.projects.map((p: any) => <ProjectCard key={p.id} p={p} />)}
                </div>
              ) : (
                <Empty title="No projects yet." why="A project appears here when the owner activates a profile in Onboarding (approved proposal, signed agreement, verified payment and completed onboarding)." action={<a className="button secondary" href="/app/onboarding">Open Onboarding</a>} />
              )}
            </section>
            <section aria-labelledby="st-depts">
              <h2 id="st-depts" className="ws-h2">Departments</h2>
              <ul className="ws-rows ws-card">
                {DEPTS.map((x) => <li key={x.key}><Row icon={<DeptIcon dept={x.key} />} title={x.label} support={`All client jobs in ${x.label}`} href={`/app/studio/${x.key}`} /></li>)}
              </ul>
            </section>
            {role !== 'staff' ? <Lessons /> : null}
          </div>
        )}
      </View>
    </div>
  );
}

function ProjectCard({ p }: { p: any }) {
  return (
    <article className="ws-card" aria-labelledby={`pc-${p.id}`}>
      <a className="ws-row" href={`/app/studio/project/${p.id}`} style={{ padding: 0 }}>
        <span className="ws-row-text">
          <span className="ws-row-title" id={`pc-${p.id}`}>{p.clientName}</span>
          <span className="ws-row-support">{p.service}{p.activated ? '' : ' · Not activated'}</span>
        </span>
        <span className="ws-row-end">{pct(p.progress)}</span>
      </a>
      <Bar percent={p.progress.percent} label={`${p.clientName} overall progress`} />
      <dl className="ws-kv">
        <dt>Current milestone</dt><dd>{p.currentMilestone?.title ?? (p.planStatus === 'approved' ? 'All milestones done' : 'No approved plan yet')}</dd>
        <dt>Departments working</dt><dd>{p.working} of 5</dd>
        <dt>Needs attention</dt><dd>{p.attentionCount}</dd>
      </dl>
      <ul className="ws-depts" aria-label="Department progress">
        {p.departments.map((x: any) => (
          <li key={x.key}><span className="name">{x.label}</span>
            <span className="ws-muted">{x.total ? <><b>{x.completed}</b> completed · <b>{x.current}</b> current · <b>{x.waiting}</b> waiting</> : 'No jobs'}</span></li>
        ))}
      </ul>
      {p.attention.length ? (
        <ul className="ws-rows" style={{ marginTop: 8 }}>
          {p.attention.map((a: any, i: number) => <li key={i}><Row title={a.title} support={a.support} href={`/app/studio/project/${p.id}`} /></li>)}
        </ul>
      ) : null}
    </article>
  );
}

function Lessons() {
  const [r, reload] = useResource<any[]>('/api/studio/lessons');
  return (
    <section aria-labelledby="st-lessons">
      <h2 id="st-lessons" className="ws-h2">Lessons waiting for Academy review</h2>
      <View r={r} retry={reload}>
        {(rows) => rows.length ? (
          <ul className="ws-rows ws-card">
            {rows.map((l) => <li key={l.id}><Row title={l.body} support={`${l.scope === 'client' ? `Client: ${l.client_name}` : l.scope === 'department' ? `Department: ${deptLabel(l.department)}` : 'Agency-wide'} · ${l.status === 'in_review' ? 'Waiting for review' : l.status} · ${l.task_title ?? ''}`} /></li>)}
          </ul>
        ) : <p className="ws-note" style={{ marginTop: 0 }}>No lessons yet. Lessons come from jobs you take over; they are tested in Academy before they change any SOP.</p>}
      </View>
    </section>
  );
}

const WORKSPACE = (p: any) => [
  { icon: 'profile', title: 'Client profile', href: `/app/onboarding/${p.project.engagementId}` },
  { icon: 'map', title: 'Scaling Map', href: `/app/scaling-map/project/${p.project.id}` },
  ...DEPTS.map((x) => ({ icon: x.key, title: x.label, href: `/app/studio/project/${p.project.id}/${x.key}` })),
  { icon: 'tasks', title: 'Task Desk', href: '/app/taskdesk', support: `${p.workspace.taskDeskRuns} workflow run(s) on this project` },
  { icon: 'deliverables', title: 'Deliverables', href: `/app/projects/${p.project.id}`, support: `${p.workspace.deliverables} deliverable(s)${p.workspace.deliverablesInReview ? `, ${p.workspace.deliverablesInReview} in review` : ''}` },
  { icon: 'chat', title: 'Client communication', href: `/app/outreach/client/${p.project.clientId}`, support: 'Messages, drafts and outbound for this company' },
  { icon: 'performance', title: 'Performance', href: `/app/studio/project/${p.project.id}/growth`, support: 'Growth Manager: Monitor & Improve' },
];

function ClientProject({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/studio/projects/${id}`);
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / Projects</p>
      <View r={r} retry={reload} loading="Loading the project">
        {(d) => (
          <>
            <h2 className="ws-title">{d.project.clientName}</h2>
            <span className="ws-sub">{d.project.service}{d.project.activatedAt ? '' : ' · Not activated yet'}</span>
            <div className="ws-cols ws-section">
              <div>
                <section className="ws-card" aria-label="Project summary">
                  <div className="ws-big"><span className="ws-muted">Overall project progress</span><strong>{pct(d.progress)}</strong></div>
                  <Bar percent={d.progress.percent} label="Overall project progress" />
                  <dl className="ws-kv">
                    <dt>Departments working</dt><dd>{d.working} of 5</dd>
                    <dt>Current milestone</dt><dd>{d.currentMilestone?.title ?? (d.project.planStatus === 'approved' ? 'All milestones done' : 'No approved plan yet')}</dd>
                    <dt>Tasks done</dt><dd>{d.progress.total ? `${d.progress.done} of ${d.progress.total}` : 'Not available: no tasks yet'}</dd>
                  </dl>
                </section>
                <section className="ws-section" aria-labelledby="cp-att">
                  <h2 id="cp-att">Needs your attention</h2>
                  {d.attention.length ? (
                    <ul className="ws-rows ws-card">
                      {d.attention.map((a: any, i: number) => <li key={i}><Row title={a.title} support={a.support} href={a.href ?? `/app/scaling-map/project/${id}/live`} /></li>)}
                    </ul>
                  ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing needs you on this project right now.</p>}
                </section>
              </div>
              <section aria-labelledby="cp-ws">
                <h2 id="cp-ws" className="ws-h2">Project workspace</h2>
                <ul className="ws-rows ws-card">
                  {WORKSPACE(d).map((w: any) => <li key={w.title}><Row icon={<DeptIcon dept={w.icon} />} title={w.title} support={w.support} href={w.href} /></li>)}
                </ul>
              </section>
            </div>
            <section className="ws-section" aria-labelledby="cp-dp">
              <h2 id="cp-dp">Department progress</h2>
              <div className="ws-cols">
                {d.departments.map((x: any) => <DepartmentProgress key={x.key} x={x} href={`/app/studio/project/${id}/${x.key}`} />)}
              </div>
              {d.unassignedDepartment.length ? <p className="ws-note">{d.unassignedDepartment.length} task(s) have no department yet. Set one from the department view or the Scaling Map.</p> : null}
            </section>
          </>
        )}
      </View>
    </div>
  );
}

function DepartmentProgress({ x, href }: { x: any; href: string }) {
  const list = (cls: string, title: string, rows: any[], state: 'done' | 'current' | 'waiting') => (
    <div className={cls}>
      <h4>{title}</h4>
      {rows.length ? <ul>{rows.slice(0, 6).map((t) => <li key={t.id}><Mark state={state} className="" />{t.title}{t.status === 'blocked' ? ' (blocked)' : t.status === 'in_review' ? ' (in review)' : ''}</li>)}{rows.length > 6 ? <li className="ws-muted">and {rows.length - 6} more</li> : null}</ul> : <p className="ws-muted ws-small" style={{ margin: 0 }}>None</p>}
    </div>
  );
  return (
    <article className="ws-card" aria-labelledby={`dp-${x.key}`}>
      <a className="ws-dept-head" href={href} style={{ textDecoration: 'none' }}>
        <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><DeptIcon dept={x.key} /><span className="ws-h3" id={`dp-${x.key}`}>{x.label}</span></span>
        <span className="pct">{x.total ? `${x.percent}%` : 'No jobs'}</span>
      </a>
      {x.total ? <Bar percent={x.percent} label={`${x.label} progress`} /> : null}
      {x.total ? (
        <div className="ws-lists">
          {list('c-done', 'Completed', x.completed, 'done')}
          {list('c-current', 'Current', x.current, 'current')}
          {list('c-waiting', 'Waiting', x.waiting, 'waiting')}
        </div>
      ) : <p className="ws-note">No {x.label} jobs on this project.</p>}
    </article>
  );
}

function TaskRows({ tasks, canTakeOver, reload, showClient }: { tasks: any[]; canTakeOver: boolean; reload: () => void; showClient?: boolean }) {
  const a = useAction();
  const q = useAsk();
  const takeOver = async (t: any) => {
    const v = await q.ask({ title: `Take over: ${t.title}`, body: 'The job is paused (open agent runs stop), the current version is kept, and you become the assignee until you return it.', fields: [{ name: 'reason', label: 'Why are you taking this over?', type: 'textarea', required: true }], confirmLabel: 'Take over' });
    if (!v) return;
    const r = await a.run(() => post<{ takeoverId: string }>(`/api/studio/tasks/${t.id}/takeover`, { reason: v.reason }));
    if (r) navigate(`/app/studio/takeover/${r.takeoverId}`);
    else reload();
  };
  return (
    <>
      <ul className="ws-rows ws-card">
        {tasks.map((t) => (
          <li key={t.id}>
            <div className="ws-row">
              <span className="ws-row-text">
                <span className="ws-row-title">{t.title}</span>
                <span className="ws-row-support">{[showClient ? t.clientName : null, statusLabel(t.status), t.assignee?.name ?? 'Unassigned', t.run ? `Task Desk run ${t.run.status.replace(/_/g, ' ')}` : null, t.dueAt ? `Due ${shortDate(t.dueAt)}` : null].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="ws-row-end">
                {t.takeoverId ? <a className="button secondary sm" href={`/app/studio/takeover/${t.takeoverId}`}>Open takeover</a>
                  : canTakeOver && t.status !== 'done' ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void takeOver(t)}>Take over</button> : null}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {a.node}
      {q.node}
    </>
  );
}

function ProjectDepartment({ id, dept }: { id: string; dept: string }) {
  const [r, reload] = useResource<any>(`/api/studio/projects/${id}/departments/${dept}`);
  return (
    <div className="ws">
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <p className="ws-crumb"><a href="/app/studio">Studio</a> / <a href={`/app/studio/project/${id}`}>{d.project.clientName}</a></p>
            <h2 className="ws-title">{d.department.label}</h2>
            <span className="ws-sub">{d.progress.total ? `${d.progress.done} of ${d.progress.total} jobs done (${d.progress.percent}%)` : 'No jobs in this department on this project.'}</span>
            <section className="ws-section" aria-label={`${d.department.label} jobs`}>
              {d.tasks.length ? <TaskRows tasks={d.tasks} canTakeOver={d.canTakeOver} reload={reload} /> : <Empty title={`No ${d.department.label} jobs yet.`} why="Jobs come from the approved scaling plan, Task Desk runs or tasks added to the project, with their department set." />}
            </section>
            <DepartmentTools dept={dept} />
          </>
        )}
      </View>
    </div>
  );
}

const PURPOSE: Record<string, string> = {
  design: 'Websites, brand, social and ad creative.',
  marketing: 'Campaigns, creatives, content and performance.',
  seo: 'Get discovered. Build authority. Grow organically.',
  backend: 'Builds, environments, integrations and infrastructure.',
  automation: 'Workflows, receptionists and business automations.',
};

const TOOLS: Record<string, string[]> = {
  design: ['Live website preview (mobile, tablet, desktop) and visual editor', 'Element-level feedback and revision queue', 'Editable logo, brand and social layers'],
  marketing: ['Campaign readiness (strategy, creative, account, tracking, budget authorization)', 'Spend, leads, cost per lead and attributed revenue (7/30/90 days)', 'Creative versions with rationale and approval'],
  seo: ['Technical audits with evidence (Lighthouse/PageSpeed)', 'Keyword rank and local Business Profile observations', 'Search Console and Analytics impressions, clicks and inquiries'],
  backend: ['System health, environments and deployments', 'Integration setup checklists (payments, calendars, CRM)', 'Test progress and cost management'],
  automation: ['Workflow canvas with node-level instructions', 'Receptionist configuration and test conversations', 'Execution history, errors and costs'],
};

function DepartmentTools({ dept }: { dept: string }) {
  return (
    <section className="ws-section" aria-labelledby={`tools-${dept}`}>
      <h2 id={`tools-${dept}`}>Department tools</h2>
      <ul className="ws-rows ws-card">
        {(TOOLS[dept] ?? []).map((t) => <li key={t}><Row title={t} support="Not available yet: the tool and its provider connection are not built or verified." end={<span className="ws-badge">Not built</span>} /></li>)}
      </ul>
    </section>
  );
}

const SEGMENTS = [
  { key: 'building', label: 'Building' }, { key: 'review', label: 'In review' }, { key: 'monitoring', label: 'Monitoring' }, { key: 'complete', label: 'Complete' },
];

function DepartmentDashboard({ dept }: { dept: string }) {
  const [status, setStatus] = useState<string>('');
  const [clientId, setClientId] = useState<string>('');
  const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(clientId ? { clientId } : {}) }).toString();
  const [r, reload] = useResource<any>(`/api/studio/departments/${dept}${qs ? `?${qs}` : ''}`);
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / {deptLabel(dept)}</p>
      <h2 className="ws-title">{deptLabel(dept)}</h2>
      <span className="ws-sub">{PURPOSE[dept]}</span>
      <View r={r} retry={reload} loading={`Loading ${deptLabel(dept)}`}>
        {(d) => {
          const total = d.segments.reduce((s: number, x: any) => s + x.count, 0);
          return (
            <>
              <section className="ws-section" aria-labelledby="dd-act">
                <h2 id="dd-act">Department activity</h2>
                <p style={{ margin: 0, fontSize: 16, lineHeight: '24px' }}>
                  {d.totals.jobs ? <><b>{d.totals.open}</b> open {d.totals.open === 1 ? 'job' : 'jobs'} across <b>{d.clients.length}</b> {d.clients.length === 1 ? 'client' : 'clients'}. <b>{d.totals.resolved}</b> {dept === 'seo' ? 'issues resolved' : 'jobs completed'}, {d.totals.resolved30} in the last 30 days.</> : `No ${deptLabel(dept)} jobs yet.`}
                </p>
                {total ? (
                  <>
                    <div className="ws-seg" role="img" aria-label={SEGMENTS.map((s) => `${s.label}: ${d.segments.find((x: any) => x.key === s.key).count}`).join(', ')}>
                      {SEGMENTS.map((s) => { const c = d.segments.find((x: any) => x.key === s.key).count; return c ? <span key={s.key} className={`s-${s.key}`} style={{ width: `${(c / total) * 100}%` }} /> : null; })}
                    </div>
                    <ul className="ws-legend">
                      {SEGMENTS.map((s) => <li key={s.key}><i className={`s-${s.key}`} style={{ background: s.key === 'building' ? 'var(--ws-gold)' : s.key === 'review' ? '#1f4fd1' : s.key === 'monitoring' ? 'var(--ws-ok)' : '#9a9aa0' }} />{s.label} {d.segments.find((x: any) => x.key === s.key).count}</li>)}
                    </ul>
                    <p className="ws-note">Counted per client: in review if anything waits for review, building if work is open, monitoring once all work is done and a service plan is active.</p>
                  </>
                ) : null}
                {d.unassignedDepartment ? <p className="ws-note">{d.unassignedDepartment} open task(s) across Studio have no department and are not counted here.</p> : null}
              </section>
              <section className="ws-section" aria-labelledby="dd-att">
                <h2 id="dd-att">Needs your attention</h2>
                {d.attention.length ? (
                  <ul className="ws-rows ws-card">{d.attention.map((a: any, i: number) => <li key={i}><Row title={a.title} support={`${a.clientName} · ${a.support.split(' · ').slice(1).join(' · ')}`} href={a.projectId ? `/app/scaling-map/project/${a.projectId}/live` : undefined} /></li>)}</ul>
                ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing in {deptLabel(dept)} needs you right now.</p>}
              </section>
              <div className="ws-cols ws-section">
                <section aria-labelledby="dd-prod">
                  <h2 id="dd-prod" className="ws-h2">Live production</h2>
                  <div className="ws-tabs" role="group" aria-label="Filter by status" style={{ marginTop: 0 }}>
                    {[['', 'All'], ['building', 'Building'], ['review', 'Review'], ['blocked', 'Blocked'], ['done', 'Done']].map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}
                  </div>
                  {d.filterClients.length > 1 ? (
                    <label className="ws-field" style={{ marginTop: 12 }}>Client
                      <select value={clientId} onChange={(e) => setClientId(e.target.value)}><option value="">All clients</option>{d.filterClients.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    </label>
                  ) : null}
                  <div style={{ marginTop: 12 }}>
                    {d.production.length ? <TaskRows tasks={d.production} canTakeOver={false} reload={reload} showClient /> : <p className="ws-note" style={{ marginTop: 0 }}>No jobs match this filter.</p>}
                  </div>
                </section>
                <section aria-labelledby="dd-clients">
                  <h2 id="dd-clients" className="ws-h2">Client progress</h2>
                  {d.clients.length ? (
                    <ul className="ws-rows ws-card">
                      {d.clients.map((c: any) => <li key={c.projectId}><a className="ws-row" href={`/app/studio/project/${c.projectId}/${dept}`} style={{ display: 'block' }}>
                        <span className="ws-row-title">{c.clientName}</span>
                        <span className="ws-row-support">{SEGMENTS.find((s) => s.key === c.state)?.label} · {c.progress.done} of {c.progress.total} done</span>
                        <Bar percent={c.progress.percent} label={`${c.clientName} ${deptLabel(dept)} progress`} />
                      </a></li>)}
                    </ul>
                  ) : <p className="ws-note" style={{ marginTop: 0 }}>No client has {deptLabel(dept)} jobs yet.</p>}
                  <h2 className="ws-h2" style={{ marginTop: 24 }}>Recent activity</h2>
                  {d.activity.length ? (
                    <ul className="ws-rows">{d.activity.map((t: any) => <li key={t.id}><Row title={t.title} support={`${t.clientName} · ${statusLabel(t.status)} · ${shortDate(t.updatedAt)}`} /></li>)}</ul>
                  ) : <p className="ws-note" style={{ marginTop: 0 }}>No activity yet.</p>}
                </section>
              </div>
              <DepartmentTools dept={dept} />
            </>
          );
        }}
      </View>
    </div>
  );
}

function Takeover({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/studio/takeovers/${id}`);
  const a = useAction();
  const [edit, setEdit] = useState<{ title: string; description: string; why: string } | null>(null);
  const [lesson, setLesson] = useState({ scope: 'client', body: '' });
  const [note, setNote] = useState('');
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / Takeover</p>
      <View r={r} retry={reload} loading="Loading the job">
        {(d) => {
          const e = edit ?? { title: d.task.title, description: d.task.description, why: '' };
          const saveEdit = (ev: FormEvent) => { ev.preventDefault(); void a.run(async () => { await post(`/api/studio/takeovers/${id}/edit`, { title: e.title, description: e.description, expectedVersion: d.task.version, why: e.why }); setEdit(null); reload(); }, 'Saved. Your version is kept when you return the job.'); };
          return (
            <>
              <h2 className="ws-title">{d.task.title}</h2>
              <span className="ws-sub">{d.status === 'active' ? 'You have taken this job over. Agent work on it is paused.' : 'Returned to the agent. Your edits were kept.'}</span>
              <div className="ws-cols ws-section">
                <section className="ws-card" aria-labelledby="tk-why">
                  <h2 id="tk-why" className="ws-h3">Why you took over</h2>
                  <p className="ws-note">{d.reason}</p>
                  <h3 className="ws-h3" style={{ marginTop: 16 }}>Preserved version (before takeover)</h3>
                  <p className="ws-note"><b>{d.snapshot.title}</b></p>
                  <p className="ws-note" style={{ whiteSpace: 'pre-wrap' }}>{d.snapshot.description || 'No instructions.'}</p>
                  <p className="ws-note">Status then: {statusLabel(d.snapshot.status)} · {d.pausedRuns.length} agent run(s) paused</p>
                  {d.edits.length ? <><h3 className="ws-h3" style={{ marginTop: 16 }}>Your edits</h3><ul className="ws-rows">{d.edits.map((x: any, i: number) => <li key={i}><Row title={x.why} support={`${x.fields.join(', ')} · ${shortDate(x.at)}`} /></li>)}</ul></> : null}
                </section>
                {d.canEdit ? (
                  <form className="ws-card ws-form" onSubmit={saveEdit} aria-label="Edit the job manually">
                    <h2 className="ws-h3">Edit manually</h2>
                    <label>Title<input value={e.title} maxLength={300} onChange={(x) => setEdit({ ...e, title: x.target.value })} /></label>
                    <label>Instructions<textarea value={e.description} maxLength={20000} onChange={(x) => setEdit({ ...e, description: x.target.value })} /></label>
                    <label>Explain why<input required minLength={3} value={e.why} onChange={(x) => setEdit({ ...e, why: x.target.value })} /></label>
                    <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save edit</button></div>
                  </form>
                ) : null}
              </div>
              <div className="ws-cols ws-section">
                <section className="ws-card" aria-labelledby="tk-lesson">
                  <h2 id="tk-lesson" className="ws-h3">Save a lesson</h2>
                  <p className="ws-note">Lessons go to Academy review. They are tested before they change any SOP; nothing is promoted automatically.</p>
                  {d.lessons.length ? <ul className="ws-rows">{d.lessons.map((l: any) => <li key={l.id}><Row title={l.body} support={`${l.scope} · ${l.status === 'in_review' ? 'Waiting for Academy review' : l.status}`} /></li>)}</ul> : null}
                  {d.canEdit || d.status === 'returned' ? (
                    <form className="ws-form" style={{ marginTop: 12 }} onSubmit={(ev) => { ev.preventDefault(); void a.run(async () => { await post(`/api/studio/takeovers/${id}/lessons`, lesson); setLesson({ ...lesson, body: '' }); reload(); }, 'Lesson saved for Academy review.'); }}>
                      <fieldset className="ws-fieldset"><legend>Applies to</legend>
                        {[['client', 'This client'], ['department', 'This department'], ['agency', 'The whole agency']].map(([k, l]) => <label key={k} className="ws-choice"><input type="radio" name="scope" value={k} checked={lesson.scope === k} onChange={() => setLesson({ ...lesson, scope: k })} /> {l}</label>)}
                      </fieldset>
                      <label>Lesson<textarea required minLength={5} maxLength={4000} value={lesson.body} onChange={(x) => setLesson({ ...lesson, body: x.target.value })} /></label>
                      <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className="secondary" disabled={a.busy}>Save lesson</button></div>
                    </form>
                  ) : null}
                </section>
                {d.canEdit ? (
                  <form className="ws-card ws-form" aria-label="Return to the agent" onSubmit={(ev) => { ev.preventDefault(); void a.run(async () => { await post(`/api/studio/takeovers/${id}/return`, { note }); reload(); }, 'Returned. Your edits stay; paused runs resume.'); }}>
                    <h2 className="ws-h3">Return to the agent</h2>
                    <p className="ws-note" style={{ marginTop: 0 }}>Your edits are kept. The previous assignee comes back and paused runs resume where they were.</p>
                    <label>Note for the agent<textarea required minLength={3} maxLength={2000} value={note} onChange={(x) => setNote(x.target.value)} /></label>
                    <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Return job</button></div>
                  </form>
                ) : null}
              </div>
              {a.node}
            </>
          );
        }}
      </View>
    </div>
  );
}

function GrowthView({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/studio/projects/${id}/growth`);
  const NA = ({ x }: { x: any }) => <span className="ws-row-support">{x.available ? (x.text ?? x.detail ?? (x.at ? shortDate(x.at) : '')) : `Not available: ${x.reason}`}</span>;
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / <a href={`/app/studio/project/${id}`}>Project</a> / Performance</p>
      <h2 className="ws-title">Monitor &amp; Improve</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <span className="ws-sub">{d.manager ? `${d.manager.name} · ${d.manager.status === 'pending' ? 'identity created, no model running' : d.manager.status}` : 'No Growth Manager yet: it is created when the owner activates the project.'}</span>
            <div className="ws-cols ws-section">
              <section className="ws-card" aria-label="Review and focus">
                <ul className="ws-rows">
                  <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Last review</span><NA x={d.lastReview} /></span></div></li>
                  <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Current focus</span><NA x={d.currentFocus} /></span></div></li>
                  <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Qualified leads and cost per lead</span><NA x={d.leads} /></span></div></li>
                  {d.manager ? <li><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Memory (references only)</span><span className="ws-row-support">{d.manager.memory.length ? d.manager.memory.join(', ').replace(/_/g, ' ') : 'None yet'}</span></span></div></li> : null}
                </ul>
              </section>
              <section className="ws-card" aria-labelledby="gm-health">
                <h2 id="gm-health" className="ws-h3">System health</h2>
                <ul className="ws-rows" style={{ marginTop: 8 }}>
                  {d.health.map((h: any) => <li key={h.key}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{h.label}</span><NA x={h} /></span></div></li>)}
                </ul>
              </section>
            </div>
            <section className="ws-section" aria-labelledby="gm-opp">
              <h2 id="gm-opp">Improvement opportunities</h2>
              {d.opportunities.length ? <ul className="ws-rows ws-card">{d.opportunities.map((o: any) => <li key={o.id}><Row title={o.title} support={`${o.severity} severity · opened ${shortDate(o.openedAt)} · needs your approval before any change`} /></li>)}</ul>
                : <p className="ws-note" style={{ marginTop: 0 }}>None recorded. Opportunities come from open service issues; the Growth Manager proposes none until it runs.</p>}
            </section>
            <section className="ws-section" aria-labelledby="gm-coord">
              <h2 id="gm-coord">Recent coordination</h2>
              {d.coordination.length ? <ul className="ws-msgs">{d.coordination.map((m: any) => <li key={m.id} className={m.author_kind}><span className="who">{m.author_kind === 'system' ? 'Status note' : m.author_kind}</span>{m.body}</li>)}</ul>
                : <p className="ws-note" style={{ marginTop: 0 }}>No War Room activity yet.</p>}
              <div className="ws-actions"><a className="button secondary" href={`/app/scaling-map/project/${id}/war-room`}>Open War Room</a></div>
            </section>
          </>
        )}
      </View>
    </div>
  );
}
