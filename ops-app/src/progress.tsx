import { Badge, Table, View, day, label, post, useAction, useResource } from './lib';

// DEV-140/141 on the project page: "Generate draft plan" (owner and
// manager), progress and health computed on the server, the dependency
// list with blocked reasons, and gates on the timeline.

const KIND: Record<string, string> = { gate: 'Approval', milestone: 'Milestone', task_gate: 'Gate' };

export function ProjectProgress({ projectId, onGenerated }: { projectId: string; onGenerated: () => void }) {
  const [r, reload] = useResource<any>(`/api/projects/${projectId}/progress`);
  const a = useAction();
  return (
    <section className="card wide" aria-labelledby="pj-g">
      <h2 id="pj-g">Progress and dependencies</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <div className="stack">
            {d.canGenerate ? (
              <div className="row">
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => {
                  const g = await post<any>(`/api/projects/${projectId}/plan/generate`, {});
                  reload();
                  onGenerated();
                  return g;
                }, (g: any) => g.replayed ? `Plan revision ${g.version} already holds this generation (${g.tasks} tasks).` : `Draft plan revision ${g.version} generated with ${g.tasks} tasks. Submit it for approval in the Scaling plan.`)}>Generate draft plan</button>
                <span className="small muted">From the option the client accepted and the approved diagnostic roadmap.</span>
              </div>
            ) : null}
            {a.node}
            <p>
              <strong>Health: </strong><Badge v={d.health.status} />{' '}
              <span>{d.progress.done} of {d.progress.total} tasks done ({d.progress.percent}%)</span>
            </p>
            <progress max={100} value={d.progress.percent} aria-label="Project progress">{d.progress.percent}%</progress>
            {d.health.reasons.length ? (
              <ul aria-label="Health reasons">{d.health.reasons.map((x: any) => <li key={`${x.kind}-${x.taskId}`}>{x.message}</li>)}</ul>
            ) : <p className="small muted">Nothing is overdue or blocked.</p>}
            <h3>Milestones</h3>
            <Table empty="No approved plan milestones yet." rows={d.milestones} cols={[
              ['Milestone', (m) => m.title],
              ['Progress', (m) => `${m.done}/${m.total} (${m.progress}%)`],
              ['Due', (m) => (m.due_at ? day(m.due_at) : '—')],
            ]} />
            <h3>Dependencies</h3>
            {d.tasks.length ? (
              <ul aria-label="Task dependencies" className="stack">
                {d.tasks.map((t: any) => (
                  <li key={t.id}>
                    <strong>{t.title}</strong> <Badge v={t.status} />
                    {t.role ? <span className="small"> · Role: {t.role}{t.capabilities.length ? ` · Capabilities: ${t.capabilities.join(', ')}` : ''}</span> : null}
                    {t.catalogCode ? <span className="small"> · <a href={`/app/taskdesk/${encodeURIComponent(t.catalogCode)}`}>{t.catalogCode}</a>{t.sourceId ? ` (${t.sourceId})` : ''}</span> : null}
                    {t.dependsOn.length ? <div className="small">Depends on: {t.dependsOn.map((p: any) => `${p.title} (${label(p.status)})`).join(', ')}</div> : null}
                    {t.blocked && t.waitingFor.length ? <div className="small" role="note">Blocked: waiting for {t.waitingFor.map((p: any) => `“${p.title}”`).join(', ')}</div> : null}
                    {t.overdue ? <div className="small">Overdue (due {day(t.due_at)})</div> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="small muted">No tasks yet. Approve a plan to create them.</p>}
            <h3>Timeline</h3>
            {d.timeline.length ? (
              <ol aria-label="Timeline">
                {d.timeline.map((x: any, i: number) => <li key={`${x.kind}-${x.ref}-${i}`}>{x.at ? day(x.at) : 'No date'} · {KIND[x.kind] ?? x.kind}: {x.title} · {label(x.status)}</li>)}
              </ol>
            ) : <p className="small muted">No gates or dated milestones yet.</p>}
          </div>
        )}
      </View>
    </section>
  );
}
