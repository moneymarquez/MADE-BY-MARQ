import { useState } from 'react';
import { View, get, post, useAction, useAsk, useResource } from '../../../lib';
import { B, Note, Section, Sev, shortUrl, when, type Any } from './common';

// Audits: sites, audit runs with the score and its deductions, issues with
// evidence (URL, metric, observed value, threshold), severity, fix, success
// metric, manual steps, delegation to a task, and before/after comparisons.

const RULE: Record<string, string> = {
  page_error: 'Page error', no_https: 'No HTTPS', noindex_in_sitemap: 'Noindex in sitemap', title_missing: 'Missing title', title_length: 'Title length', meta_missing: 'Missing description',
  meta_length: 'Description length', h1_missing: 'Missing H1', canonical_missing: 'Missing canonical', lcp_slow: 'Slow LCP', cls_high: 'Layout shift', tbt_high: 'Blocking time',
  img_alt_missing: 'Missing alt text', broken_link: 'Broken link', title_duplicate: 'Duplicate title',
};

export function SeoAudits({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<Any>(`${B}/projects/${projectId}/audits`);
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  return (
    <View r={r} retry={reload} loading="Loading audits">
      {(d) => (
        <>
          <Sites d={d} projectId={projectId} reload={reload} />
          <Runs d={d} />
          <Section id="seo-issues" title="Issues">
            <Note>{d.scoring.text}</Note>
            <div className="ws-tabs" role="group" aria-label="Show issues" style={{ margin: '12px 0' }}>
              <button type="button" aria-pressed={filter === 'open'} onClick={() => setFilter('open')}>Open {d.issues.filter((i: Any) => i.status === 'open').length}</button>
              <button type="button" aria-pressed={filter === 'resolved'} onClick={() => setFilter('resolved')}>Resolved {d.issues.filter((i: Any) => i.status === 'resolved').length}</button>
            </div>
            {d.issues.filter((i: Any) => i.status === filter).length ? (
              <div className="ws-card" style={{ padding: '4px 16px' }}>
                {d.issues.filter((i: Any) => i.status === filter).map((i: Any) => <Issue key={i.id} i={i} d={d} reload={reload} />)}
              </div>
            ) : <Note>{filter === 'open' ? (d.runs.some((x: Any) => x.status === 'completed') ? 'No open issues.' : 'Run an audit to find issues.') : 'Nothing resolved yet. An issue resolves when a later audit no longer finds it.'}</Note>}
          </Section>
        </>
      )}
    </View>
  );
}

function Sites({ d, projectId, reload }: { d: Any; projectId: string; reload: () => void }) {
  const a = useAction();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const own = d.sites.filter((s: Any) => s.role === 'client');
  const run = (s: Any, strategy: 'mobile' | 'desktop') => a.run(() => post<Any>(`${B}/sites/${s.id}/audits`, { strategy }),
    (x) => (x.status === 'completed' ? `Audit done: score ${x.score}, ${x.findings} finding(s), ${x.resolved} resolved.` : { ok: false, text: x.reason ?? 'Not measured.' })).then(reload);
  return (
    <Section id="seo-sites" title="Website">
      {own.length ? (
        <ul className="ws-rows ws-card">
          {own.map((s: Any) => (
            <li key={s.id}>
              <div className="ws-row" style={{ display: 'block' }}>
                <span className="ws-row-title">{shortUrl(s.url)}</span>
                <span className="ws-row-support">{s.name} · {s.provider.mode === 'fixture' ? 'Test site: measured by the test provider' : s.provider.mode === 'live' ? 'PageSpeed Insights' : s.provider.reason}</span>
                <div className="ws-actions"><button type="button" className="secondary sm" disabled={a.busy} aria-label={`Run mobile audit of ${shortUrl(s.url)}`} onClick={() => void run(s, 'mobile')}>Audit (mobile)</button>
                  <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Run desktop audit of ${shortUrl(s.url)}`} onClick={() => void run(s, 'desktop')}>Desktop</button></div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="seo-form" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void a.run(() => post(`${B}/projects/${projectId}/sites`, { role: 'client', url: url.trim(), name: name.trim() || url.trim() }), 'Website added.').then(() => { setUrl(''); setName(''); reload(); }); }}>
        <div className="pair">
          <label>Website address<input type="url" required placeholder="https://www.example.com" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <label>Name<input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
        </div>
        <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" className={own.length ? 'secondary' : undefined} disabled={a.busy}>Add website</button></div>
      </form>
      {a.node}
    </Section>
  );
}

function Runs({ d }: { d: Any }) {
  const a = useAction();
  const [cmp, setCmp] = useState<Any>(null);
  const runs = d.runs.filter((x: Any) => d.sites.find((s: Any) => s.id === x.siteId)?.role === 'client');
  const compare = async (x: Any) => {
    const prev = runs.find((y: Any) => y.siteId === x.siteId && y.status === 'completed' && new Date(y.createdAt) < new Date(x.createdAt) && y.methodKey === x.methodKey)
      ?? runs.find((y: Any) => y.siteId === x.siteId && y.status === 'completed' && new Date(y.createdAt) < new Date(x.createdAt));
    if (!prev) { a.setMsg({ ok: false, text: 'No earlier audit of this site to compare with.' }); return; }
    const c = await a.run(() => get<Any>(`${B}/audits/${x.id}/compare?before=${prev.id}`));
    if (c) setCmp(c);
  };
  return (
    <Section id="seo-runs" title="Audit history">
      {runs.length ? (
        <ul className="ws-rows ws-card">
          {runs.slice(0, 12).map((x: Any) => (
            <li key={x.id}>
              <details className="seo-issue">
                <summary>
                  <span className="ws-row-text">
                    <span className="ws-row-title">{x.status === 'completed' ? `Score ${x.score}` : x.status === 'not_measured' ? 'Not measured' : 'Failed'} · {x.strategy}</span>
                    <span className="ws-row-support">{when(x.createdAt)} · {x.trigger === 'monitor' ? 'Monitor' : 'Manual'} · {x.status === 'completed' ? `${x.pagesCount} page(s), ${x.findingsCount} finding(s) · ${x.methodKey}` : x.reason}</span>
                  </span>
                </summary>
                {x.status === 'completed' ? (
                  <div className="body">
                    <div className="seo-scroll">
                      <table className="seo-table">
                        <caption className="visually-hidden">Where the points went</caption>
                        <thead><tr><th scope="col">Rule</th><th scope="col">Severity</th><th scope="col">Findings</th><th scope="col">Points</th></tr></thead>
                        <tbody>{x.deductions.map((g: Any) => <tr key={`${g.rule}${g.severity}`}><td>{RULE[g.rule] ?? g.rule}</td><td><Sev s={g.severity} /></td><td>{g.count}</td><td>−{g.points}{g.capped ? ' (capped)' : ''}</td></tr>)}</tbody>
                      </table>
                    </div>
                    <div className="ws-actions" style={{ marginTop: 0 }}><button type="button" className="secondary sm" disabled={a.busy} onClick={() => void compare(x)}>Compare with the previous audit</button></div>
                  </div>
                ) : null}
              </details>
            </li>
          ))}
        </ul>
      ) : <Note>No audits yet.</Note>}
      {a.node}
      {cmp ? (
        <div className="ws-card" style={{ marginTop: 12 }} role="region" aria-label="Before and after">
          <h3>Before and after</h3>
          {cmp.comparable ? (
            <>
              <p className="ws-note" style={{ marginTop: 0 }}>{when(cmp.before.createdAt)} → {when(cmp.after.createdAt)} · {cmp.methodKey} · score {cmp.score.before} → {cmp.score.after}</p>
              <div className="seo-scroll">
                <table className="seo-table">
                  <thead><tr><th scope="col">Page</th><th scope="col">Metric</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th></tr></thead>
                  <tbody>{cmp.rows.map((row: Any) => <tr key={row.url + row.metric}><td>{new URL(row.url).pathname}</td><td>{row.metric}</td><td>{row.before}</td><td>{row.after}</td><td>{row.change === 0 ? 'No change' : row.better ? `Better (${row.change})` : `Worse (+${row.change})`}</td></tr>)}</tbody>
                </table>
              </div>
            </>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>{cmp.reason}</p>}
        </div>
      ) : null}
    </Section>
  );
}

function Issue({ i, d, reload }: { i: Any; d: Any; reload: () => void }) {
  const a = useAction();
  const q = useAsk();
  const [assignee, setAssignee] = useState('');
  const delegate = async () => {
    const [kind, id] = assignee ? assignee.split(':') : [null, null];
    const ok = await q.ask({ title: `Delegate: ${i.title}`, body: kind === 'agent' ? 'A task is created for the agent. It works on it only when someone starts a supervised run from Task Desk (certification, permission and budget checks apply).' : 'A task with the evidence, fix, success metric and manual steps is created in this project (SEO department).', confirmLabel: 'Create task' });
    if (ok) await a.run(() => post(`${B}/issues/${i.id}/delegate`, { assignee: kind ? { kind, id } : null }), 'Task created.').then(reload);
  };
  return (
    <details className="seo-issue">
      <summary>
        <span className="ws-row-text">
          <span className="ws-row-title">{i.title}</span>
          <span className="ws-row-support">{shortUrl(i.url)} · {i.evidence.metric}: {i.evidence.observed}{i.taskId ? ` · Task: ${i.taskStatus?.replace(/_/g, ' ')}` : ''}{i.reopenedCount ? ` · came back ${i.reopenedCount}×` : ''}</span>
        </span>
        <Sev s={i.severity} />
      </summary>
      <div className="body">
        <dl className="seo-kv">
          <dt>Page</dt><dd>{i.evidence.url}</dd>
          <dt>Measured</dt><dd>{i.evidence.metric}: {i.evidence.observed}</dd>
          <dt>Threshold</dt><dd>{i.evidence.threshold}</dd>
          <dt>Source</dt><dd>{i.evidence.source}</dd>
          <dt>Fix</dt><dd>{i.fix}</dd>
          <dt>Success metric</dt><dd>{i.successMetric}</dd>
          {i.resolvedAt ? <><dt>Resolved</dt><dd>{when(i.resolvedAt)} (verified by re-audit)</dd></> : null}
        </dl>
        <div>
          <h3>Manual steps</h3>
          <ol className="seo-steps">{i.guide.map((g: string) => <li key={g}>{g}</li>)}</ol>
        </div>
        {i.taskId ? <p className="ws-note" style={{ marginTop: 0 }}>Delegated: {i.taskTitle} · {i.taskAssignee ?? 'Unassigned'} · {i.taskStatus?.replace(/_/g, ' ')} · <a href="/app/taskdesk">Task Desk</a></p>
          : i.status === 'open' && d.canDelegate ? (
            <div className="seo-form">
              <label>Delegate to<select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">Unassigned (assign later)</option>
                {d.assignees.people.map((p: Any) => <option key={p.id} value={`membership:${p.id}`}>{p.name}</option>)}
                {d.assignees.agents.map((p: Any) => <option key={p.id} value={`agent:${p.id}`}>Agent: {p.name}</option>)}
              </select></label>
              <div className="ws-actions" style={{ marginTop: 0 }}><button type="button" className="secondary" disabled={a.busy} onClick={() => void delegate()}>Create task</button></div>
            </div>
          ) : i.status === 'open' ? <p className="ws-note" style={{ marginTop: 0 }}>The owner or a manager can delegate this as a task.</p> : null}
        {a.node}{q.node}
      </div>
    </details>
  );
}


