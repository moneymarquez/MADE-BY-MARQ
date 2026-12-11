import { useState } from 'react';
import { View, get, post, useAction, useResource } from '../lib';
import { shortDate } from '../studio/parts';
import './generated.css';

// Generated onboarding work (master brief §6): a questionnaire tailored from
// the profile's records, and a business plan drafted from the questionnaire,
// discovery and proposal scope. Both are rule-based and deterministic; every
// question and plan section keeps the records it came from. Nothing here is
// sent: a tailored questionnaire is a draft until an owner or manager
// publishes it, then it follows the normal review and private-link steps.

const SOURCE: Record<string, string> = {
  rule: 'Standard module', discovery: 'Discovery note', note: 'Call note', business_profile: 'Business profile', client: 'Company record',
  lie_business: 'Research', lie_finding: 'Research finding', lie_evidence: 'Website check', lie_profile: 'Research profile', proposal: 'Proposal scope', questionnaire: 'Earlier answer',
};

function agentNote(g: any): string {
  const a = g.agent_result ?? g.agent;
  const base = g.path === 'agent_assisted' ? 'An agent drafted alongside the rule-based generator.' : 'Made by the rule-based generator (no agent).';
  if (!a || !a.requested) return base;
  if (a.status === 'proposed') return base;
  return `${base} The agent was not used: ${a.reason ?? 'not certified for this work'}.`;
}

export function TailoredQuestionnaire({ id, reload }: { id: string; reload: () => void }) {
  const [r, again] = useResource<any>(`/api/onboarding/profiles/${id}/questionnaire-generations`);
  const a = useAction();
  const [open, setOpen] = useState(false);
  const refresh = () => { again(); reload(); };
  return (
    <View r={r} retry={again} loading="Loading tailored questionnaires">
      {(d) => {
        const g = d.generations[0] ?? null;
        const inc = g ? g.modules.filter((m: any) => m.included) : [];
        const exc = g ? g.modules.filter((m: any) => !m.included) : [];
        return (
          <div className="gn" aria-labelledby="gn-q">
            <h3 id="gn-q" className="gn-h">Tailored questionnaire</h3>
            {g ? (
              <>
                <p className="ws-note" style={{ marginTop: 0 }}>Version {g.version} · {g.status === 'draft' ? 'draft, not published' : g.status} · {g.questions.length} questions · made {shortDate(g.created_at)}{g.created_by_name ? ` by ${g.created_by_name}` : ''}. {agentNote(g)}</p>
                <p className="ws-note">Included: {inc.map((m: any) => m.title).join(', ')}.{exc.length ? ` Left out: ${exc.map((m: any) => `${m.title} (${String(m.reason).replace(/^Left out:\s*/i, '').replace(/\.$/, '')})`).join('; ')}.` : ''}</p>
                <button type="button" className="secondary sm" aria-expanded={open} aria-controls="gn-qlist" onClick={() => setOpen(!open)}>{open ? 'Hide questions' : 'Show questions and where they came from'}</button>
                {open ? (
                  <ol id="gn-qlist" className="gn-scroll" tabIndex={0} aria-label="Tailored questions and their sources">
                    {g.questions.map((q: any) => (
                      <li key={q.key}>
                        <span className="gn-q">{q.prompt}</span>
                        <span className="gn-src">{(g.provenance[q.key] ?? []).map((p: any, i: number) => <span key={i}>{SOURCE[p.source] ?? p.source}{p.excerpt ? `: ${p.excerpt}` : ''}</span>)}</span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </>
            ) : <p className="ws-note" style={{ marginTop: 0 }}>No tailored questionnaire yet. Generating one reads discovery and call notes, research, website checks, the industry and the proposal's services, then picks and orders question modules for this client.</p>}
            {d.canGenerate ? (
              <div className="ws-actions">
                <button type="button" className={g ? 'secondary' : undefined} disabled={a.busy} onClick={() => void a.run(() => post(`/api/onboarding/profiles/${id}/questionnaire-generate`, {}), (x: any) => (x.replayed ? 'Nothing changed in the records, so the existing draft stands.' : `Draft version ${x.version} made with ${x.questions} questions. Review it, then publish.`)).then(refresh)}>
                  {g ? 'Regenerate from records' : 'Generate tailored questionnaire'}
                </button>
                {g && g.status === 'draft' ? <button type="button" disabled={a.busy} onClick={() => void a.run(() => post(`/api/questionnaires/versions/${g.version_id}/publish`, {}), 'Published. Mark it reviewed below, then create the private link.').then(refresh)}>Publish this draft</button> : null}
              </div>
            ) : null}
            {a.node}
          </div>
        );
      }}
    </View>
  );
}

/** Generation, approval, structured parts and version comparison for the
 *  business plan. The plan text itself is edited in the section fields. */
export function PlanTools({ id, reload }: { id: string; reload: () => void }) {
  const [r, again] = useResource<any>(`/api/onboarding/profiles/${id}/plan/versions`);
  const a = useAction();
  const refresh = () => { again(); reload(); };
  return (
    <View r={r} retry={again} loading="Loading plan versions">
      {(d) => {
        const latest = d.versions[0] ?? null;
        const gen = latest?.generation ?? null;
        return (
          <div className="gn">
            <p className="ws-note" style={{ marginTop: 0 }}>
              {latest ? (latest.approved ? `Version ${latest.version} approved by ${latest.approved_by_name ?? 'the owner'} on ${shortDate(latest.approved_at)}.` : `Version ${latest.version} is not approved.`) : 'No plan version yet.'}
              {gen ? ` This version was built by the ${gen.path === 'agent_assisted' ? 'rule-based generator with an agent draft' : 'rule-based generator (no agent)'}${gen.filled?.length ? `; it filled ${gen.filled.length} section(s)` : ''}.` : latest ? ' This version was written by hand.' : ''}
            </p>
            {d.canGenerate || (d.canApprove && latest && !latest.approved) ? (
              <div className="ws-actions">
                {d.canGenerate ? (
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => post(`/api/onboarding/profiles/${id}/plan/generate`, { basedOnVersion: latest?.version ?? 0, mode: 'fill' }),
                    (x: any) => (x.replayed ? 'No new information for the empty sections; nothing changed.' : `Version ${x.version} drafted from ${x.evidence} record(s)${x.filled?.length ? `; filled: ${x.filled.length} section(s)` : ''}. Sections you wrote were kept.`)).then(refresh)}>
                    {latest ? 'Fill empty sections from records' : 'Generate from records'}
                  </button>
                ) : null}
                {d.canApprove && latest && !latest.approved ? (
                  <button type="button" disabled={a.busy} onClick={() => void a.run(() => post(`/api/onboarding/profiles/${id}/plan/approve`, { version: latest.version, contentHash: latest.content_hash }), `Version ${latest.version} approved.`).then(refresh)}>Approve version {latest.version}</button>
                ) : null}
              </div>
            ) : null}
            {a.node}
            {latest ? <Structured v={latest} /> : null}
            {d.versions.length > 1 ? <Compare id={id} versions={d.versions.map((v: any) => v.version)} /> : null}
          </div>
        );
      }}
    </View>
  );
}

function Structured({ v }: { v: any }) {
  const objectives = v.objectives ?? [];
  const milestones = v.milestones ?? [];
  const depts = v.departments ?? [];
  if (!objectives.length && !milestones.length && !depts.length) return <p className="ws-note">No objectives, milestones or departments recorded on this version yet. Generating fills them from the questionnaire and proposal.</p>;
  return (
    <div className="gn-struct">
      <h3 className="gn-h">Objectives and success measures</h3>
      {objectives.length ? (
        <ul className="gn-list">{objectives.map((o: any) => <li key={o.key}><strong>{o.title}</strong><span className="gn-src">Measure: {o.measure} · Baseline: {o.baseline} · Target: {o.target ?? 'to agree with the client'}</span></li>)}</ul>
      ) : <p className="ws-note">Not recorded.</p>}
      <h3 className="gn-h">Milestones</h3>
      {milestones.length ? (
        <ol className="gn-list">{milestones.map((m: any) => <li key={m.key}><strong>{m.title}</strong><span className="gn-src">{m.department} · {m.window}{m.services?.length ? ` · ${m.services.join(', ')}` : ''}{m.dependsOn?.length ? ` · after ${m.dependsOn.map((x: string) => x.replace(/^ms-/, '')).join(' and ')}` : ''}</span></li>)}</ol>
      ) : <p className="ws-note">Not recorded.</p>}
      <p className="ws-note">Departments: {depts.length ? depts.join(', ') : 'Not recorded'}. Windows are targets, not promises.</p>
    </div>
  );
}

function Compare({ id, versions }: { id: string; versions: number[] }) {
  const [from, setFrom] = useState<number>(versions[1]!);
  const [to, setTo] = useState<number>(versions[0]!);
  const [diff, setDiff] = useState<any>(null);
  const a = useAction();
  const run = () => void a.run(async () => { setDiff(await get(`/api/onboarding/profiles/${id}/plan/diff?from=${from}&to=${to}`)); });
  return (
    <div className="gn-cmp">
      <h3 className="gn-h">Compare versions</h3>
      <div className="gn-cmp-row">
        <label>From<select value={from} onChange={(e) => { setFrom(Number(e.target.value)); setDiff(null); }}>{versions.map((v) => <option key={v} value={v}>Version {v}</option>)}</select></label>
        <label>To<select value={to} onChange={(e) => { setTo(Number(e.target.value)); setDiff(null); }}>{versions.map((v) => <option key={v} value={v}>Version {v}</option>)}</select></label>
        <button type="button" className="secondary sm" disabled={a.busy || from === to} onClick={run}>Compare</button>
      </div>
      {a.node}
      {diff ? (
        <div className="gn-scroll" tabIndex={0} aria-label={`Changes from version ${diff.from} to ${diff.to}`}>
          <p className="ws-note" style={{ marginTop: 0 }}>{diff.changed} section(s) changed.{diff.departments.added.length ? ` Departments added: ${diff.departments.added.join(', ')}.` : ''}{diff.departments.removed.length ? ` Departments removed: ${diff.departments.removed.join(', ')}.` : ''}{diff.objectives.length ? ` Objectives changed: ${diff.objectives.length}.` : ''}{diff.milestones.length ? ` Milestones changed: ${diff.milestones.length}.` : ''}</p>
          {diff.sections.filter((s: any) => s.state !== 'unchanged').map((s: any) => (
            <div key={s.key} className="gn-diff">
              <h4>{s.label} <span className="gn-src">({s.state})</span></h4>
              <ul>{s.lines.filter((l: any) => l.op !== 'same').map((l: any, i: number) => <li key={i} className={l.op}><span className="sr">{l.op === 'add' ? 'Added: ' : 'Removed: '}</span><span aria-hidden="true">{l.op === 'add' ? '+ ' : '− '}</span>{l.text || ' '}</li>)}</ul>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
