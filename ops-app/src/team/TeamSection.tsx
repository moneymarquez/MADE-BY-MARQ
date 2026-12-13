import { QuestionModules } from '../adaptive';
import { AgentsPanel } from '../panels';
import { PersonPage } from '../person';
import { View, useResource } from '../lib';
import { Academy, AuditLog, SystemStatus, TeamAdmin, type TeamMe } from './legacy';
import { OnboardingTab, MyOnboarding } from './Onboarding';
import { PeopleTab } from './People';
import { CompensationPanel } from './Compensation';
import { Pill } from './ui';
import { AssignmentSwitches, BudgetsPanel, RunsPanel } from './Runtime';
import { EvaluationLoopPanel, KnowledgePanel, TrainingPerformancePanel } from './AcademyLoop';
import './team.css';

// /app/team: People, AI workforce, Academy, Onboarding (and Integrations
// for owner and manager). Everything that used to sit on the single Team
// page stays reachable: invitations, roles and client access (People),
// agents (AI workforce), SOPs, evaluations and question modules (Academy),
// the audit log and system status (Integrations, owner only).

type Role = 'owner' | 'manager' | 'staff';

const TABS: Array<{ key: string; title: string; roles: Role[] }> = [
  { key: '', title: 'People', roles: ['owner', 'manager', 'staff'] },
  { key: 'ai', title: 'AI workforce', roles: ['owner', 'manager'] },
  { key: 'academy', title: 'Academy', roles: ['owner', 'manager', 'staff'] },
  { key: 'onboarding', title: 'Onboarding', roles: ['owner', 'manager', 'staff'] },
  { key: 'integrations', title: 'Integrations', roles: ['owner', 'manager'] },
];

export function TeamSection({ rest, me, refresh }: { rest: string[]; me: TeamMe; refresh: () => void }) {
  if (rest[0] === 'person' && rest[1]) return <PersonPage key={rest[1]} id={rest[1]} />;
  const role = me.membership!.role as Role;
  const tabs = TABS.filter((t) => t.roles.includes(role));
  const tab = tabs.find((t) => t.key === (rest[0] ?? '')) ?? (rest[0] === 'compensation' ? null : tabs[0]!);
  return (
    <div className="tm">
      <nav className="tm-tabs" aria-label="Team sections">
        {tabs.map((t) => <a key={t.key} href={`/app/team${t.key ? `/${t.key}` : ''}`} aria-current={tab?.key === t.key ? 'page' : undefined}>{t.title}</a>)}
      </nav>
      {tab === null ? <Compensation id={me.membership!.id} /> : null}
      {tab?.key === '' ? <>
        <PeopleTab me={me} refresh={refresh} />
        {role !== 'staff' ? <TeamAdmin owner={role === 'owner'} /> : null}
      </> : null}
      {tab?.key === 'ai' ? <AiWorkforce owner={role === 'owner'} /> : null}
      {tab?.key === 'academy' ? <>
        {role !== 'staff' ? <Academy owner={role === 'owner'} /> : null}
        {role !== 'staff' ? <KnowledgePanel /> : null}
        {role !== 'staff' ? <EvaluationLoopPanel /> : null}
        {role !== 'staff' ? <TrainingPerformancePanel /> : null}
        <section className="tm-card" aria-labelledby="tm-my-training"><h2 id="tm-my-training">Your role training</h2><MyOnboarding embedded /></section>
        {role !== 'staff' ? <QuestionModules /> : null}
      </> : null}
      {tab?.key === 'onboarding' ? (role === 'staff'
        ? <section className="tm-card" aria-labelledby="tm-my-ob2"><h2 id="tm-my-ob2">Your onboarding</h2><MyOnboarding embedded /></section>
        : <OnboardingTab canDecide={role === 'owner'} selfId={me.membership!.id} />) : null}
      {tab?.key === 'integrations' ? <>
        <Integrations />
        {role === 'owner' ? <SystemStatus /> : null}
        {role === 'owner' ? <AuditLog /> : null}
      </> : null}
    </div>
  );
}

function AiWorkforce({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/academy');
  return (
    <>
      <section className="tm-card" aria-labelledby="tm-ai-h">
        <h2 id="tm-ai-h">AI workforce</h2>
        <p className="tm-sub">Agents work only from an approved SOP, inside their budget, and every outward action still needs approval. Agent actions are {r.state === 'ready' && r.data.flags?.agentActions ? 'on' : 'off'}.</p>
        <View r={r} retry={reload}>{(d) => <AgentsPanel d={d} owner={owner} onDone={reload} />}</View>
      </section>
      {r.state === 'ready' ? <AssignmentSwitches assignments={r.data.assignments} onDone={reload} /> : null}
      <RunsPanel onChange={reload} />
      <BudgetsPanel owner={owner} />
    </>
  );
}

function Compensation({ id }: { id: string }) {
  return (
    <section className="tm-card" aria-labelledby="tm-comp-h">
      <h2 id="tm-comp-h">My compensation</h2>
      <p className="tm-sub">Your plan as the owner recorded it, and commission earned from payments by clients credited to you. Your signed agreement still governs; ask the owner if anything differs.</p>
      <CompensationPanel membershipId={id} idPrefix="my-comp" />
    </section>
  );
}

interface Integ {
  environment: string; providerMode: string; howToChange: string;
  providers: Array<{ key: string; name: string; does: string; ownerTask: string; variables: string[]; configured: boolean; mode: string; flags: Array<{ name: string; on: boolean }>; steps: string[] }>;
  flags: Array<{ name: string; on: boolean; does: string; ownerTask: string | null }>;
}

function Integrations() {
  const [r, reload] = useResource<Integ>('/api/team/integrations');
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <>
          <section className="tm-card" aria-labelledby="tm-int-h">
            <h2 id="tm-int-h">Integrations</h2>
            <p className="tm-sub">Read-only. Environment: {d.environment}; providers run in {d.providerMode} mode. {d.howToChange}</p>
            <ul className="tm-people">
              {d.providers.map((p) => (
                <li key={p.key}>
                  <details className="tm-int">
                    <summary className="tm-person-row">
                      <span><span className="tm-person-name">{p.name}</span><span className="tm-person-meta" style={{ display: 'block' }}>{p.does}</span></span>
                      <span className="tm-row" style={{ gap: 8 }}><Pill v={p.configured ? 'active' : 'pending'}>{p.configured ? 'Connected' : 'Not connected'}</Pill></span>
                    </summary>
                    <div className="tm-person-body">
                      <p className="tm-small">Mode: {p.mode}. Owner task {p.ownerTask}.</p>
                      {p.flags.length ? <p className="tm-small">Switches: {p.flags.map((f) => `${f.name} ${f.on ? 'on' : 'off'}`).join(', ')}</p> : null}
                      <p className="tm-small">Settings (names only): {p.variables.join(', ')}</p>
                      <h3>Setup steps</h3>
                      <ol className="tm-ol">{p.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </section>
          <section className="tm-card" aria-labelledby="tm-flags-h">
            <h2 id="tm-flags-h">Feature switches</h2>
            <p className="tm-sub">Each switch is set in the deployment environment. This list only reports them.</p>
            <ul className="tm-kv">
              {d.flags.map((f) => <li key={f.name}><span><strong>{f.name}</strong><br /><span className="tm-muted tm-small">{f.does}{f.ownerTask ? ` (${f.ownerTask})` : ''}</span></span><span style={{ flex: 'none' }}><Pill v={f.on ? 'on' : 'off'}>{f.on ? 'On' : 'Off'}</Pill></span></li>)}
            </ul>
          </section>
        </>
      )}
    </View>
  );
}
