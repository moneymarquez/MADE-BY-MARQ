import { useState } from 'react';
import { Badge, Empty, Table, View, day, label, useResource } from './lib';

// Scaling Map v1 (DEV-120). The company map and one company's map, both
// read-only and computed on the server (no figure is worked out here).
// Built with the live tokens and components so it restyles with DEV-111.
// Live data says so; planned capabilities carry an outlined "Planned"
// badge. Every map has a "List view" table equivalent, and states are
// written in words, never shown by colour alone.

type Planned = { key: string; label: string; ref: string; note: string };

function PlannedList({ rows, id }: { rows: Planned[]; id: string }) {
  return (
    <section className="card" aria-labelledby={id}>
      <h2 id={id}>Coming later</h2>
      <p className="muted small">These are planned and not built yet. Nothing here is data.</p>
      <ul className="kv">
        {rows.map((p) => (
          <li key={p.key}><span>{p.label} <span className="muted small">({p.ref})</span><br /><span className="muted small">{p.note}</span></span><Badge v="planned" /></li>
        ))}
      </ul>
    </section>
  );
}

const LiveTag = () => <span className="muted small">Live data</span>;

export function ScalingMap({ rest }: { rest: string[] }) {
  if (rest[0] === 'client' && rest[1]) return <ClientMap id={rest[1]} />;
  return <CompanyMap />;
}

function CompanyMap() {
  const [demo, setDemo] = useState(false);
  const [list, setList] = useState(false);
  const [r, reload] = useResource<any>(`/api/scaling-map${demo ? '?demo=true' : ''}`);
  return (
    <View r={r} retry={reload} loading="Loading the Scaling Map">
      {(d) => (
        <>
          <div className="row map-tools">
            <button type="button" className="secondary sm" aria-pressed={list} onClick={() => setList((x) => !x)}>List view</button>
            <label className="check"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Include practice data</label>
            <span className="muted small">Showing {d.scope === 'organization' ? 'the whole organization' : 'only your companies'}. <LiveTag />, as of {new Date(d.generatedAt).toLocaleTimeString()}.</span>
          </div>
          <div className="grid">
            <section className="card wide" aria-labelledby="sm-ph">
              <h2 id="sm-ph">Open engagements by phase</h2>
              {d.empty ? (
                <Empty title="No open engagements yet.">
                  <p>Phases fill in as companies move through the lifecycle. Add a lead under Outreach to start.</p>
                </Empty>
              ) : list ? (
                <Table empty="" rows={d.phases.flatMap((p: any) => p.stages.map((s: any) => ({ id: s.stage, phase: p.label, ...s })))} cols={[
                  ['Phase', (x) => x.phase], ['Stage', (x) => label(x.stage)], ['Open engagements', (x) => x.count],
                ]} />
              ) : (
                <ol className="phases">
                  {d.phases.map((p: any, i: number) => (
                    <li key={p.key} className="phase">
                      <h3><span className="muted small">{i + 1}.</span> {p.label}</h3>
                      <p className="phase-count"><strong>{p.count}</strong> <span className="muted small">open</span></p>
                      <ul className="kv">
                        {p.stages.map((s: any) => <li key={s.stage}><span>{label(s.stage)}</span><span>{s.count}</span></li>)}
                      </ul>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <section className="card wide" aria-labelledby="sm-bn">
              <h2 id="sm-bn">Bottlenecks</h2>
              <p className="muted small">Engagements whose next step is blocked, oldest first. The reason is the lifecycle check’s own text.</p>
              <Table empty="Nothing is blocked." rows={d.bottlenecks.map((b: any) => ({ id: b.engagementId, ...b }))} cols={[
                ['Company', (b) => <a href={`/app/scaling-map/client/${b.clientId}`}>{b.clientName}</a>],
                ['Stage', (b) => `${label(b.stage)} → ${label(b.next)}`],
                ['Blocked by', (b) => <ul className="plain">{b.blockers.map((t: string) => <li key={t}>{t}</li>)}</ul>],
                ['Waiting', (b) => `${b.ageDays} ${b.ageDays === 1 ? 'day' : 'days'}`],
              ]} />
            </section>
            <section className="card" aria-labelledby="sm-ap">
              <h2 id="sm-ap">Pending approvals</h2>
              <Table empty="Nothing is waiting for a decision." rows={d.approvals.byKind.map((a: any) => ({ id: a.kind, ...a }))} cols={[
                ['Kind', (a) => label(a.kind)], ['Waiting', (a) => a.count], ['Oldest', (a) => `${a.oldestDays} ${a.oldestDays === 1 ? 'day' : 'days'}`],
              ]} />
            </section>
            <section className="card" aria-labelledby="sm-in">
              <h2 id="sm-in">Integrations not live</h2>
              <p className="muted small">Provider mode: {d.integrations.providerMode}.</p>
              <Table empty="Every integration is live." rows={d.integrations.notLive.map((x: any) => ({ id: x.key, ...x }))} cols={[
                ['Integration', (x) => <>{x.name}{x.note ? <><br /><span className="muted small">{x.note}</span></> : null}</>],
                ['State', (x) => <Badge v={x.state} />],
                ['Set by', (x) => <code>{x.control}</code>],
              ]} />
            </section>
            <PlannedList rows={d.planned} id="sm-pl" />
          </div>
        </>
      )}
    </View>
  );
}

const STATE_TEXT: Record<string, string> = { done: 'Done', current: 'Current', upcoming: 'Upcoming' };

function ClientMap({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/clients/${id}/scaling-map`);
  return (
    <View r={r} retry={reload} loading="Loading this company’s map">
      {(d) => (
        <>
          <p className="row"><a href="/app/scaling-map">← Company map</a><a href={`/app/outreach/client/${id}`}>Open the company record</a></p>
          <div className="grid">
            <section className="card wide" aria-labelledby="cm-h">
              <h2 id="cm-h">{d.client.name}</h2>
              {d.current ? (
                <p>Current stage: <strong>{label(d.current.stage)}</strong> · Phase: <strong>{label(d.current.phase ?? 'none')}</strong> · <LiveTag /></p>
              ) : <Empty title="No engagements yet." />}
            </section>
            {d.engagements.map((e: any) => <EngagementMap key={e.id} e={e} />)}
            <section className="card" aria-labelledby="cm-ap">
              <h2 id="cm-ap">Pending approvals</h2>
              <Table empty="Nothing for this company is waiting for a decision." rows={d.approvals} cols={[
                ['Kind', (a) => label(a.kind)], ['Waiting', (a) => `${a.ageDays} ${a.ageDays === 1 ? 'day' : 'days'}`],
              ]} />
            </section>
            <PlannedList rows={d.planned} id="cm-pl" />
          </div>
        </>
      )}
    </View>
  );
}

function EngagementMap({ e }: { e: any }) {
  const h = `cm-e-${e.id}`;
  return (
    <section className="card wide" aria-labelledby={h}>
      <h2 id={h}>{e.title} <span className="muted small">#{e.sequence}</span> <Badge v={e.status} /></h2>
      <h3>Journey</h3>
      <ol className="stepper" aria-label={`Journey for ${e.title}`}>
        {e.journey.map((p: any) => (
          <li key={p.key} className={`step s-${p.state}`} aria-current={p.state === 'current' ? 'step' : undefined}>
            <span className="step-name">{p.label}</span>
            <span className="step-state">{STATE_TEXT[p.state]}</span>
          </li>
        ))}
      </ol>
      <div className="grid">
        <div>
          <h3>Gates</h3>
          <ul className="kv">
            {e.gates.map((g: any) => (
              <li key={g.key}><span>{g.label}{g.detail ? <><br /><span className="muted small">{g.detail}</span></> : null}</span><Badge v={g.met ? 'met' : 'not_met'} /></li>
            ))}
          </ul>
        </div>
        <div>
          <h3>Blockers</h3>
          {e.blockers.length ? (
            <>
              <p className="muted small">Before moving to {label(e.next)}:</p>
              <ul>{e.blockers.map((b: any) => <li key={b.text}>{b.text}</li>)}</ul>
            </>
          ) : <p className="muted">{e.next ? `Nothing blocks the move to ${label(e.next)}.` : 'No next step.'}</p>}
        </div>
      </div>
      <h3>Milestones</h3>
      {e.project ? (
        <>
          <p className="muted small">Project <a href={`/app/projects/${e.project.id}`}>{e.project.name}</a>{e.project.plan ? ` · plan version ${e.project.plan.version} (${label(e.project.plan.status)})` : ' · no plan yet'}</p>
          <Table empty="No milestones in the plan yet." rows={e.milestones.map((x: any) => ({ id: x.key, ...x }))} cols={[
            ['Milestone', (x) => x.title], ['Due', (x) => day(x.dueAt)], ['Progress', (x) => `${x.progress}%`],
            ['Depends on', (x) => x.dependsOn.length ? x.dependsOn.map((dd: any) => dd.title).join(', ') : 'Nothing'],
          ]} />
          {e.tasks.some((t: any) => t.dependsOn.length || t.status === 'blocked') ? (
            <>
              <h3>Tasks waiting on others</h3>
              <Table empty="" rows={e.tasks.filter((t: any) => t.dependsOn.length || t.status === 'blocked')} cols={[
                ['Task', (t) => t.title], ['Status', (t) => <Badge v={t.status} />], ['Depends on', (t) => t.dependsOn.join(', ') || 'Nothing'],
              ]} />
            </>
          ) : null}
        </>
      ) : <p className="muted">No project yet. Milestones appear once a scaling project starts.</p>}
    </section>
  );
}
