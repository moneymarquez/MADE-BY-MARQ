import { useState } from 'react';
import { View, label, useResource, when } from './lib';
import { TaskDesk } from './taskdesk';
import { TaskGuide } from './taskguide';
import { IntegrationsRegistry } from './registry';
import './taskinbox.css';

// Task Desk (master brief §9): a prioritized inbox of real work — Needs me,
// Workforce, Client actions — above the field-guide workflow library. Every
// row is an existing record (approval, project task, onboarding item); the
// inbox only orders and explains them. Expanding a row shows why it matters,
// its dependencies and a scrollable "How to do this" panel.

type Role = 'owner' | 'manager' | 'staff';
interface Item {
  key: string; type: 'approval' | 'task' | 'client_item'; title: string; objective: string; client: string | null; project: string | null;
  assignee: string | null; status: string; dueAt: string | null; waitingOn: number; unlocks: number; priority: number; why: string[]; href: string; steps: string[]; workflow: string | null;
}
interface Inbox { counts: { needsMe: number; workforce: number; clientActions: number }; needsMe: Item[]; workforce: Item[]; clientActions: Item[] }

const GROUPS = [
  { key: 'needsMe', label: 'Needs me', empty: 'Nothing needs you right now. Approvals, your tasks and blocked work land here.' },
  { key: 'workforce', label: 'Workforce', empty: 'No work is assigned to teammates or agents yet.' },
  { key: 'clientActions', label: 'Client actions', empty: 'No client owes anything right now.' },
] as const;

export function TaskDeskHome({ rest, who }: { rest: string[]; who: { role: Role; membershipId: string } }) {
  const tab = rest[0] === 'workflows' ? 'workflows' : rest[0] === 'integrations' ? 'integrations' : rest[0] ? 'detail' : 'inbox';
  if (tab === 'detail') return <TaskDesk rest={rest} who={who} />;
  return (
    <div className="tin">
      <nav className="tin-tabs" aria-label="Task Desk">
        <a href="/app/taskdesk" aria-current={tab === 'inbox' ? 'page' : undefined}>Inbox</a>
        <a href="/app/taskdesk/workflows" aria-current={tab === 'workflows' ? 'page' : undefined}>Workflows</a>
        <a href="/app/taskdesk/integrations" aria-current={tab === 'integrations' ? 'page' : undefined}>Integrations</a>
      </nav>
      {tab === 'inbox' ? <InboxView /> : tab === 'integrations' ? <IntegrationsRegistry rest={rest.slice(1)} /> : <TaskDesk rest={[]} who={who} />}
    </div>
  );
}

function InboxView() {
  const [r, reload] = useResource<Inbox>('/api/task-inbox');
  const [group, setGroup] = useState<(typeof GROUPS)[number]['key']>('needsMe');
  return (
    <View r={r} retry={reload}>
      {(d) => {
        const g = GROUPS.find((x) => x.key === group)!;
        const items = d[group];
        return (
          <>
            <div className="tin-seg" role="tablist" aria-label="Inbox groups">
              {GROUPS.map((x) => (
                <button key={x.key} type="button" role="tab" id={`tin-tab-${x.key}`} aria-selected={group === x.key} aria-controls="tin-panel" onClick={() => setGroup(x.key)}>
                  {x.label} <span className="tin-count">{d.counts[x.key]}</span>
                </button>
              ))}
            </div>
            <section id="tin-panel" role="tabpanel" aria-labelledby={`tin-tab-${group}`}>
              {items.length === 0 ? <p className="tin-empty">{g.empty}</p> : (
                <ol className="tin-list">
                  {items.map((i) => <Row key={i.key} i={i} />)}
                </ol>
              )}
            </section>
          </>
        );
      }}
    </View>
  );
}

function Row({ i }: { i: Item }) {
  const late = i.dueAt && new Date(i.dueAt).getTime() < Date.now();
  const [guide, setGuide] = useState(false);
  const taskId = i.type === 'task' ? i.key.slice(5) : null;
  return (
    <li className="tin-item">
      <details>
        <summary>
          <span className="tin-prio" aria-label={`Priority ${i.priority} of 100`}><i style={{ width: `${i.priority}%` }} /></span>
          <span className="tin-main">
            <span className="tin-title">{i.title}</span>
            <span className="tin-sub">{[i.client, i.project, i.assignee].filter(Boolean).join(' · ') || label(i.type)}</span>
          </span>
          <span className={late ? 'tin-due late' : 'tin-due'}>{i.dueAt ? (late ? `Overdue · ${when(i.dueAt)}` : `Due ${when(i.dueAt)}`) : label(i.status)}</span>
        </summary>
        <div className="tin-body">
          <p className="tin-objective">{i.objective}</p>
          <dl className="tin-facts">
            <div><dt>Why now</dt><dd>{i.why.join(' · ')}</dd></div>
            <div><dt>Status</dt><dd>{label(i.status)}</dd></div>
            {i.type === 'task' ? <div><dt>Dependencies</dt><dd>{i.waitingOn ? `Waiting on ${i.waitingOn}` : 'Nothing blocks it'}{i.unlocks ? ` · unlocks ${i.unlocks}` : ''}</dd></div> : null}
          </dl>
          <div className="tin-howto" tabIndex={0} role="region" aria-label={`How to do this: ${i.title}`}>
            <h3>How to do this</h3>
            {i.steps.length ? <ol>{i.steps.map((s, n) => <li key={n}>{s}</li>)}</ol> : <p>No written steps yet. Open the record to see its details.</p>}
            {i.workflow ? <p><a href={`/app/taskdesk/${encodeURIComponent(i.workflow)}`}>Open the {i.workflow} workflow guide</a> for the manual steps, the agent option and the evidence to keep.</p> : null}
          </div>
          {taskId && guide ? <TaskGuide taskId={taskId} /> : null}
          <div className="tin-actions">
            {taskId ? <button type="button" className="secondary sm" aria-label={`${guide ? 'Hide guide' : 'Explain / Guided'} for ${i.title}`} aria-expanded={guide} onClick={() => setGuide(!guide)}>{guide ? 'Hide guide' : 'Explain / Guided'}</button> : null}
            <a className="tin-open" href={i.href}>Open</a>
          </div>
        </div>
      </details>
    </li>
  );
}
