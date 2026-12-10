import { useState, type FormEvent } from 'react';
import { Badge, Field, Table, View, label, post, put, useAction, useResource, when } from './lib';

// Adaptive questionnaires (DEV-126). The question set is composed on the
// server from owner-approved modules and pinned per engagement; staff fill
// it in with the client. Show/hide and "required if" are applied here for
// display only: the server re-evaluates every save and submit, drops hidden
// answers and enforces the rules.

type Cond = { key: string; eq?: string | number | boolean; in?: string[]; gt?: number; lt?: number; answered?: boolean } | { all: Cond[] } | { any: Cond[] };
type Q = { key: string; label: string; help?: string; section?: string; type: string; options?: string[]; required?: boolean; requiredIf?: Cond; showIf?: Cond; exclusive?: string[]; maps_to: string; module: string };
type Answers = Record<string, string | number | string[]>;

function holds(c: Cond, a: Answers): boolean {
  if ('all' in c) return c.all.every((x) => holds(x, a));
  if ('any' in c) return c.any.some((x) => holds(x, a));
  const v = a[c.key];
  const has = v !== undefined && v !== '' && !(Array.isArray(v) && !v.length);
  if (c.answered !== undefined) return has === c.answered;
  if (!has) return false;
  if (c.eq !== undefined) return Array.isArray(v) ? v.includes(String(c.eq)) : String(v) === String(c.eq);
  if (c.in) return Array.isArray(v) ? v.some((x) => c.in!.includes(x)) : c.in.includes(String(v));
  if (c.gt !== undefined) return Number(v) > c.gt;
  if (c.lt !== undefined) return Number(v) < c.lt;
  return false;
}

/** Same order-dependent walk as the server: hidden answers do not count. */
function live(questions: Q[], answers: Answers) {
  const kept: Answers = {};
  const shown: Array<Q & { req: boolean }> = [];
  for (const q of questions) {
    if (q.showIf && !holds(q.showIf, kept)) continue;
    if (answers[q.key] !== undefined) kept[q.key] = answers[q.key];
    shown.push({ ...q, req: Boolean(q.required) || Boolean(q.requiredIf && holds(q.requiredIf, kept)) });
  }
  return { shown, kept };
}

export function AdaptiveQuestionnaire({ clientId, e }: { clientId: string; e: any }) {
  const [pv, reloadPv] = useResource<any>(`/api/clients/${clientId}/adaptive-preview`);
  const [list, reloadList] = useResource<any[]>(`/api/engagements/${e.id}/adaptive-questionnaires`);
  const [open, setOpen] = useState<string | null>(null);
  const a = useAction();
  return (
    <details className="panel" aria-label={`Adaptive questionnaire for ${e.title}`}>
      <summary>Adaptive questionnaire: {e.title}</summary>
      <p className="muted small">Questions adapt to this client’s profile: the universal core, their situations and business model, plus any approved playbook. Industry never limits the set.</p>
      <View r={pv} retry={reloadPv}>{(d) => <Preview d={d} />}</View>
      <View r={list} retry={reloadList}>
        {(rows) => {
          const draft = rows.find((x) => x.status === 'draft');
          const shown = open ?? draft?.id ?? rows[0]?.id ?? null;
          return (
            <>
              <Table empty="No adaptive questionnaire yet." rows={rows} cols={[
                ['Started', (x) => when(x.created_at)],
                ['Status', (x) => <Badge v={x.status} />],
                ['Questions', (x) => x.question_count],
                ['Modules', (x) => (x.module_versions as any[]).map((m) => `${m.key} v${m.version}`).join(', ')],
                ['Action', (x) => <button type="button" className="secondary" aria-pressed={shown === x.id} onClick={() => setOpen(x.id)}>Open</button>],
              ]} />
              {!draft ? (
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const n = await post<{ id: string }>(`/api/engagements/${e.id}/adaptive-questionnaires`, {}); setOpen(n.id); reloadList(); }, 'Questionnaire started with the current approved modules.')}>Fill in with the client</button>
              ) : null}
              {a.node}
              {shown ? <FillIn key={shown} id={shown} onChange={reloadList} /> : null}
            </>
          );
        }}
      </View>
    </details>
  );
}

function Preview({ d }: { d: any }) {
  const sections = new Map<string, Q[]>();
  for (const q of d.questions as Q[]) sections.set(q.section ?? '', [...(sections.get(q.section ?? '') ?? []), q]);
  return (
    <div className="stack">
      <p className="small">
        {d.questions.length} questions from {d.modules.length} approved module{d.modules.length === 1 ? '' : 's'}
        {d.tags.length ? <> · business model read as {d.tags.map((t: string) => label(t)).join(', ')}</> : null}
        {' · '}{d.playbookMatched ? 'playbook matched' : 'no playbook: core, situation and business-model questions, plus “how your business makes money”'}
      </p>
      {d.missingDimensions.length ? <p className="note err" role="alert">Not covered yet: {d.missingDimensions.map(label).join(', ')}{d.coreApproved ? '' : ' (the core module is not approved yet)'}.</p> : null}
      {d.pending.length ? <p className="muted small">Waiting for owner approval (not asked): {d.pending.map((m: any) => `${m.title} v${m.version}`).join(', ')}.</p> : null}
      {d.questions.length ? (
        <details>
          <summary>Preview the questions</summary>
          {[...sections].map(([s, qs]) => (
            <div key={s}>
              <h4>{s}</h4>
              <ol className="small">{qs.map((q) => <li key={q.key}>{q.label} <span className="muted">({label(q.maps_to)}{q.showIf ? ', conditional' : ''})</span></li>)}</ol>
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

function FillIn({ id, onChange }: { id: string; onChange: () => void }) {
  const [r, reload] = useResource<any>(`/api/adaptive-questionnaires/${id}`);
  return <View r={r} retry={reload}>{(d) => <Form key={d.questionnaire.status} q={d.questionnaire} onDone={() => { reload(); onChange(); }} />}</View>;
}

function Form({ q, onDone }: { q: any; onDone: () => void }) {
  const [answers, setAnswers] = useState<Answers>(q.answers ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const a = useAction();
  const locked = q.status !== 'draft';
  const { shown } = live(q.questions, answers);
  const set = (k: string, v: string | number | string[] | undefined) => {
    const next = { ...answers };
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete next[k];
    else next[k] = v;
    setAnswers(next);
  };
  const save = () => void a.run(async () => {
    const res = await put<{ missing: string[]; errors: Record<string, string> }>(`/api/adaptive-questionnaires/${q.id}/answers`, { answers });
    setErrors(res.errors);
    return res;
  }, (res) => (Object.keys(res.errors).length ? { ok: false, text: 'Saved, except the answers marked below.' } : res.missing.length ? `Saved. ${res.missing.length} required question${res.missing.length === 1 ? '' : 's'} left.` : 'Saved. Everything required is answered.'));
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void a.run(async () => { await post(`/api/adaptive-questionnaires/${q.id}/submit`, { answers }); onDone(); }, 'Submitted.');
  };
  const prefill = () => void a.run(
    async () => { const res = await post<{ findings: number; unknowns: number; created: boolean }>(`/api/adaptive-questionnaires/${q.id}/prefill-diagnostic`, {}); onDone(); return res; },
    (res) => `Diagnostic draft ${res.created ? 'started and ' : ''}prefilled: ${res.findings} findings (${res.unknowns} unknown). Answers are labelled “assumption” until you verify them; nothing was submitted or approved.`,
  );
  return (
    <form className="stack" onSubmit={submit} aria-label="Adaptive questionnaire answers">
      <p className="muted small">Status: <Badge v={q.status} />{q.prefilled_at ? ` · prefilled the diagnostic ${when(q.prefilled_at)}` : ''}. Profile v{q.profile_version}.</p>
      {shown.map((x, i) => (
        <div key={x.key}>
          {x.section && x.section !== shown[i - 1]?.section ? <h4>{x.section}</h4> : null}
          <Input q={x} req={x.req} value={answers[x.key]} disabled={locked} onChange={(v) => set(x.key, v)} />
          {errors[x.key] ? <p className="note err" role="alert">{errors[x.key]}</p> : null}
        </div>
      ))}
      {locked ? (
        q.prefilled_diagnostic_id ? null : <button type="button" disabled={a.busy} onClick={prefill}>Prefill diagnostic</button>
      ) : (
        <div className="row">
          <button type="button" className="secondary" disabled={a.busy} onClick={save}>Save answers</button>
          <button type="submit" disabled={a.busy}>Submit questionnaire</button>
        </div>
      )}
      {a.node}
    </form>
  );
}

function Input({ q, req, value, disabled, onChange }: { q: Q; req: boolean; value: unknown; disabled: boolean; onChange: (v: string | number | string[] | undefined) => void }) {
  const text = `${q.label}${req ? ' (required)' : ''}`;
  if (q.type === 'multi' || q.type === 'yes_no') {
    const opts = q.type === 'yes_no' ? ['yes', 'no'] : q.options ?? [];
    const picked = Array.isArray(value) ? value : [];
    return (
      <fieldset disabled={disabled}>
        <legend>{text}</legend>
        {q.help ? <p className="muted small">{q.help}</p> : null}
        <div className="row wrap">
          {opts.map((o) => q.type === 'yes_no' ? (
            <label key={o} className="check"><input type="radio" name={q.key} checked={value === o} onChange={() => onChange(o)} /> {o === 'yes' ? 'Yes' : 'No'}</label>
          ) : (
            <label key={o} className="check"><input type="checkbox" checked={picked.includes(o)} onChange={() => {
              if (picked.includes(o)) return onChange(picked.filter((x) => x !== o));
              // An exclusive option ("None yet") replaces the others, and the others replace it.
              const ex = q.exclusive ?? [];
              onChange(ex.includes(o) ? [o] : [...picked.filter((x) => !ex.includes(x)), o]);
            }} /> {o}</label>
          ))}
        </div>
      </fieldset>
    );
  }
  const v = value === undefined ? '' : String(value);
  return (
    <Field label={text} hint={q.help}>
      {q.type === 'long_text' ? <textarea rows={3} maxLength={4000} disabled={disabled} value={v} onChange={(e) => onChange(e.target.value)} />
        : q.type === 'choice' ? (
          <select disabled={disabled} value={v} onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">Choose…</option>
            {q.options?.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : q.type === 'number' || q.type === 'money' || q.type === 'percent' ? (
          <input type="number" inputMode="decimal" min={q.type === 'number' ? undefined : 0} max={q.type === 'percent' ? 100 : undefined} step="any" disabled={disabled} value={v}
            onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
        ) : q.type === 'date' ? <input type="date" disabled={disabled} value={v} onChange={(e) => onChange(e.target.value || undefined)} />
          : <input maxLength={1000} disabled={disabled} value={v} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

const EXAMPLE = JSON.stringify({
  key: 'custom-example', kind: 'custom', title: 'Extra questions for one business', appliesWhen: { industry_keywords: ['example'] },
  questions: [{ key: 'example_question', label: 'Write the question here', type: 'long_text', maps_to: 'products_services' }],
}, null, 2);

/** Owner and manager: module versions with status, submit for approval and
 *  a plain JSON draft editor. Approval happens in the approval queue. */
export function QuestionModules() {
  const [r, reload] = useResource<any[]>('/api/question-modules');
  const a = useAction();
  const [json, setJson] = useState(EXAMPLE);
  const create = (ev: FormEvent) => {
    ev.preventDefault();
    let body: unknown;
    try { body = JSON.parse(json); } catch { a.setMsg({ ok: false, text: 'That is not valid JSON.' }); return; }
    void a.run(async () => { const d = await post<{ key: string; version: number }>('/api/question-modules', body); reload(); return d; }, (d) => `Draft ${d.key} v${d.version} created. Submit it for owner approval when ready.`);
  };
  return (
    <section className="card wide" aria-labelledby="tm-qm">
      <h2 id="tm-qm">Question modules</h2>
      <p className="muted small">Adaptive questionnaires use approved versions only. Drafts (including the system’s generic modules) are never asked until the owner approves them.</p>
      <View r={r} retry={reload}>
        {(rows) => (
          <Table empty="No modules." rows={rows} cols={[
            ['Module', (m) => <>{m.title}<br /><span className="muted small">{m.key} · {label(m.kind)}{m.source === 'system' ? ' · system' : ''}</span></>],
            ['Version', (m) => `v${m.version}`],
            ['Status', (m) => <Badge v={m.status} />],
            ['Questions', (m) => m.question_count],
            ['Approval', (m) => (m.approval_status ? <Badge v={m.approval_status} /> : '—')],
            ['Action', (m) => (m.status === 'draft' && m.approval_status !== 'pending' ? (
              <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/question-modules/${m.id}/submit`, {}); reload(); }, 'Sent to the owner’s approval queue.')}>Submit for approval</button>
            ) : null)],
          ]} />
        )}
      </View>
      <details>
        <summary>New draft module (JSON)</summary>
        <form className="stack" onSubmit={create}>
          <Field label="Module JSON" hint="A new version is created for an existing key. Retired question keys can never be reused."><textarea rows={12} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} /></Field>
          <button type="submit" disabled={a.busy}>Create draft</button>
        </form>
      </details>
      {a.node}
    </section>
  );
}
