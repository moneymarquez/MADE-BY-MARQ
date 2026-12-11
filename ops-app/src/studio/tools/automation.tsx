import { useState, type FormEvent } from 'react';
import { View, post, useAction, useResource } from '../../lib';
import { Row } from '../parts';
import type { ToolProps } from './shared';
import { WorkflowEditor } from './automation/editor';
import { Receptionist } from './automation/receptionist';
import { StateBadge } from './automation/ui';
import { CATEGORY_TEXT, dt } from './automation/fmt';

// Automation Studio production tools (master brief §7, MB-7.5 Automation).
// On a client's department page: the client's workflows by category, the
// workflow editor (canvas + list view of the same graph) and the
// receptionist. On the global dashboard: live counts of running, testing and
// blocked workflows from their real states, and what needs attention.

export function AutomationTools({ projectId }: ToolProps) {
  return projectId ? <ProjectAutomation projectId={projectId} /> : <AutomationDashboard />;
}

function ProjectAutomation({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/automation/projects/${projectId}/workflows`);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <section className="ws-section et" aria-labelledby="at-h">
        <h2 id="at-h">Workflows</h2>
        <View r={r} retry={reload} loading="Loading workflows">
          {(d) => (
            <>
              {d.workflows.length ? (
                <ul className="ws-rows ws-card">
                  {d.workflows.map((w: any) => (
                    <li key={w.id}>
                      <Row title={w.name} onClick={() => setOpen(open === w.id ? null : w.id)}
                        support={[CATEGORY_TEXT[w.category], `Version ${w.currentVersion}`, w.blocked ? `Blocked: ${w.blocked}` : null, w.openRevisions ? `${w.openRevisions} open revision(s)` : null, w.takenOver ? 'Taken over by the owner' : null,
                          w.lastRun ? `Last test ${w.lastRun.status} ${dt(w.lastRun.at)}` : 'Not tested yet'].filter(Boolean).join(' · ')}
                        end={<StateBadge state={w.state} blocked={w.blocked} />} />
                    </li>
                  ))}
                </ul>
              ) : <p className="ws-note" style={{ marginTop: 0 }}>No workflows for this client yet.</p>}
              <NewWorkflow projectId={projectId} categories={d.categories} onCreated={(id) => { reload(); setOpen(id); }} />
              {open && d.workflows.some((w: any) => w.id === open) ? <WorkflowEditor key={open} id={open} onChanged={reload} /> : null}
            </>
          )}
        </View>
      </section>
      <Receptionist projectId={projectId} />
    </>
  );
}

function NewWorkflow({ projectId, categories, onCreated }: { projectId: string; categories: string[]; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ name: '', category: 'custom', template: 'blank' });
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { const r = await post(`/api/studio-tools/automation/projects/${projectId}/workflows`, f); setF({ name: '', category: 'custom', template: 'blank' }); onCreated(r.id); }, 'Workflow created.');
  };
  return (
    <details className="ws-card" style={{ marginTop: 12 }}>
      <summary>New workflow</summary>
      <form className="ws-form" onSubmit={submit} style={{ marginTop: 8 }}>
        <label>Name<input value={f.name} maxLength={120} required onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <div className="et-pair">
          <label>Category<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{categories.map((c) => <option key={c} value={c}>{CATEGORY_TEXT[c]}</option>)}</select></label>
          <label>Start from<select value={f.template} onChange={(e) => setF({ ...f, template: e.target.value, category: e.target.value === 'receptionist' ? 'receptionists' : f.category })}>
            <option value="blank">A trigger only</option><option value="receptionist">Receptionist flow (call → AI → qualify → schedule → CRM → confirmation)</option></select></label>
        </div>
        <div><button type="submit" disabled={a.busy}>Create workflow</button></div>
        {a.node}
      </form>
    </details>
  );
}

function AutomationDashboard() {
  const [r, reload] = useResource<any>('/api/studio-tools/automation/dashboard');
  return (
    <section className="ws-section et" aria-labelledby="ad-h">
      <h2 id="ad-h">Automation workflows</h2>
      <View r={r} retry={reload} loading="Loading workflows">
        {(d) => (
          <>
            <p className="et-sentence">{d.counts.total
              ? <><b>{d.counts.running}</b> running, <b>{d.counts.testing}</b> testing, <b>{d.counts.blocked}</b> blocked, <b>{d.counts.paused}</b> paused and <b>{d.counts.draft}</b> in draft, across {d.counts.total} workflow(s).</>
              : 'No workflows yet. Create one from a client’s Automation page.'}</p>
            <p className="ws-note">{d.note}</p>
            {d.counts.total ? <p className="ws-note">By category: {d.byCategory.filter((c: any) => c.count).map((c: any) => `${CATEGORY_TEXT[c.key]} ${c.count}`).join(' · ')}</p> : null}
            <h3 style={{ marginTop: 16 }}>Needs attention</h3>
            {d.attention.length ? (
              <ul className="ws-rows ws-card">{d.attention.map((w: any) => (
                <li key={w.id}><Row title={`${w.clientName}: ${w.name}`} href={`/app/studio/project/${w.projectId}/automation`}
                  support={[w.blocked ? `Blocked: ${w.blocked}` : null, w.openRevisions ? `${w.openRevisions} open revision(s)` : null, w.takenOver ? 'Taken over by the owner' : null].filter(Boolean).join(' · ')}
                  end={<StateBadge state={w.state} blocked={w.blocked} />} /></li>
              ))}</ul>
            ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing is blocked, waiting for a revision or taken over.</p>}
            {d.workflows.length ? (
              <details className="ws-card" style={{ marginTop: 12 }}>
                <summary>All workflows ({d.workflows.length})</summary>
                <ul className="ws-rows">{d.workflows.map((w: any) => (
                  <li key={w.id}><Row title={`${w.clientName}: ${w.name}`} href={`/app/studio/project/${w.projectId}/automation`} support={`${CATEGORY_TEXT[w.category]} · Version ${w.currentVersion}${w.lastRun ? ` · Last test ${w.lastRun.status}` : ' · Not tested'}`} end={<StateBadge state={w.state} blocked={w.blocked} />} /></li>
                ))}</ul>
              </details>
            ) : null}
          </>
        )}
      </View>
    </section>
  );
}
