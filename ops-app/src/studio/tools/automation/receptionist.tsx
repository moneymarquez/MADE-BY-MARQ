import { useState, type FormEvent } from 'react';
import { View, post, put, useAction, useResource } from '../../../lib';
import { Switch } from './ui';
import { dt } from './fmt';

// Receptionist configuration (master brief §7): incoming call → AI →
// qualify → schedule → CRM → confirmation. No vendor is chosen (D-37);
// test conversations are scripted from this configuration and go through
// the fixture voice adapter. Transcripts are kept only when the owner turned
// recording on (default off, OT-LEGAL-02).

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']] as const;
const STAGE: Record<string, string> = { call: 'Incoming call', ai: 'AI', qualify: 'Qualify', schedule: 'Schedule', crm: 'CRM', confirmation: 'Confirmation' };
const slug = (s: string, used: string[]) => {
  const b = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'item';
  let k = b; let i = 2;
  while (used.includes(k)) k = `${b}-${i++}`;
  return k;
};

export function Receptionist({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/automation/projects/${projectId}/receptionist`);
  return (
    <section className="ws-section et" aria-labelledby="rc-h">
      <h2 id="rc-h">Receptionist</h2>
      <View r={r} retry={reload} loading="Loading receptionist">{(d) => <Body key={d.version} d={d} projectId={projectId} reload={reload} />}</View>
    </section>
  );
}

function Body({ d, projectId, reload }: { d: any; projectId: string; reload: () => void }) {
  const [c, setC] = useState<any>(() => structuredClone(d.config));
  const a = useAction();
  const set = (fn: (x: any) => void) => setC((x: any) => { const y = structuredClone(x); fn(y); return y; });
  const save = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: c, expectedVersion: d.version }); reload(); }, 'Receptionist saved (draft; nothing is provisioned).');
  };
  const stages = ['call', 'ai', 'qualify', 'schedule', 'crm', 'confirmation'];
  return (
    <>
      <p className="ws-note" style={{ marginTop: 0 }}>{d.provider.decision}</p>
      <ol className="et-flow" aria-label="Receptionist flow">{stages.map((s) => <li key={s}>{STAGE[s]}</li>)}</ol>
      <form className="ws-card ws-form" onSubmit={save} style={{ marginTop: 12 }} aria-label="Receptionist configuration">
        <h3>Greeting and hours</h3>
        <label>Greeting<textarea value={c.greeting} maxLength={500} required onChange={(e) => set((x) => { x.greeting = e.target.value; })} /></label>
        <label>After-hours message<textarea value={c.afterHoursMessage} maxLength={500} required onChange={(e) => set((x) => { x.afterHoursMessage = e.target.value; })} /></label>
        <label>Time zone<input value={c.timezone} maxLength={60} required onChange={(e) => set((x) => { x.timezone = e.target.value; })} /></label>
        <fieldset className="ws-fieldset"><legend>Business hours</legend>
          {DAYS.map(([k, name]) => {
            const w = c.businessHours[k]?.[0];
            return (
              <div key={k} className="et-inline">
                <div style={{ flex: '1 1 160px' }}><Switch label={name} checked={!!w} onChange={(on) => set((x) => { x.businessHours[k] = on ? [{ open: '09:00', close: '17:00' }] : []; })} /></div>
                {w ? <>
                  <label className="ws-field">Opens on {name}<input type="time" value={w.open} required onChange={(e) => set((x) => { x.businessHours[k][0].open = e.target.value; })} /></label>
                  <label className="ws-field">Closes on {name}<input type="time" value={w.close} required onChange={(e) => set((x) => { x.businessHours[k][0].close = e.target.value; })} /></label>
                </> : null}
              </div>
            );
          })}
        </fieldset>

        <h3>Voice and personality</h3>
        <label>Voice preference<input value={c.voice.preference} maxLength={120} placeholder="For example: calm, warm, US English" onChange={(e) => set((x) => { x.voice.preference = e.target.value; })} /></label>
        <label>Personality<textarea value={c.personality} maxLength={1000} onChange={(e) => set((x) => { x.personality = e.target.value; })} /></label>

        <h3>Knowledge</h3>
        {c.knowledge.length ? c.knowledge.map((k: any, i: number) => (
          <fieldset key={k.id} className="ws-fieldset ws-card"><legend>Entry {i + 1}</legend>
            <label>Question<input value={k.question} maxLength={200} required onChange={(e) => set((x) => { x.knowledge[i].question = e.target.value; })} /></label>
            <label>Answer<textarea value={k.answer} maxLength={1000} required onChange={(e) => set((x) => { x.knowledge[i].answer = e.target.value; })} /></label>
            <label>Keywords (comma separated)<input value={k.keywords.join(', ')} onChange={(e) => set((x) => { x.knowledge[i].keywords = e.target.value.split(',').map((s: string) => s.trim()).filter((s: string) => s.length >= 2).slice(0, 10); })} /></label>
            <div><button type="button" className="secondary sm" onClick={() => set((x) => { x.knowledge.splice(i, 1); })}>Remove entry {i + 1}</button></div>
          </fieldset>
        )) : <p className="ws-note" style={{ marginTop: 0 }}>No knowledge entries yet.</p>}
        <div><button type="button" className="secondary sm" disabled={c.knowledge.length >= 50} onClick={() => set((x) => { x.knowledge.push({ id: slug(`entry-${x.knowledge.length + 1}`, x.knowledge.map((y: any) => y.id)), question: '', answer: '', keywords: [] }); })}>Add knowledge entry</button></div>

        <h3>Qualification questions</h3>
        {c.qualificationQuestions.length ? c.qualificationQuestions.map((q: any, i: number) => (
          <fieldset key={q.id} className="ws-fieldset ws-card"><legend>Question {i + 1}</legend>
            <label>Question<input value={q.question} maxLength={200} required onChange={(e) => set((x) => { x.qualificationQuestions[i].question = e.target.value; })} /></label>
            <label>Saved as field<input value={q.field} pattern="[a-z][a-z0-9_]{0,39}" required onChange={(e) => set((x) => { x.qualificationQuestions[i].field = e.target.value; })} /></label>
            <Switch label="Required to qualify" checked={q.required} onChange={(v) => set((x) => { x.qualificationQuestions[i].required = v; })} />
            <div><button type="button" className="secondary sm" onClick={() => set((x) => { x.qualificationQuestions.splice(i, 1); })}>Remove question {i + 1}</button></div>
          </fieldset>
        )) : <p className="ws-note" style={{ marginTop: 0 }}>No questions yet: every caller counts as qualified once they say why they called.</p>}
        <div><button type="button" className="secondary sm" disabled={c.qualificationQuestions.length >= 15} onClick={() => set((x) => { const n = x.qualificationQuestions.length + 1; x.qualificationQuestions.push({ id: slug(`q-${n}`, x.qualificationQuestions.map((y: any) => y.id)), question: '', field: `answer_${n}`, required: true }); })}>Add question</button></div>

        <h3>Booking rules</h3>
        <Switch label="Offer appointments" checked={c.booking.enabled} onChange={(v) => set((x) => { x.booking.enabled = v; })} />
        {c.booking.enabled ? (
          <div className="et-pair">
            <label>Service name<input value={c.booking.serviceName} maxLength={80} onChange={(e) => set((x) => { x.booking.serviceName = e.target.value; })} /></label>
            <label>Appointment length (minutes)<input type="number" min={15} max={240} value={c.booking.appointmentMinutes} onChange={(e) => set((x) => { x.booking.appointmentMinutes = Number(e.target.value); })} /></label>
            <label>Earliest booking (hours ahead)<input type="number" min={0} max={336} value={c.booking.leadTimeHours} onChange={(e) => set((x) => { x.booking.leadTimeHours = Number(e.target.value); })} /></label>
            <label>Buffer after (minutes)<input type="number" min={0} max={120} value={c.booking.bufferMinutes} onChange={(e) => set((x) => { x.booking.bufferMinutes = Number(e.target.value); })} /></label>
          </div>
        ) : null}

        <h3>Transfer and escalation</h3>
        <div className="et-pair">
          <label>Transfer number (E.164)<input value={c.transfer.targetE164 ?? ''} placeholder="+15555550100" onChange={(e) => set((x) => { x.transfer.targetE164 = e.target.value.trim() || null; })} /></label>
          <label>Transfer type<select value={c.transfer.mode} onChange={(e) => set((x) => { x.transfer.mode = e.target.value; })}><option value="cold">Cold (straight through)</option><option value="warm">Warm (introduce the caller)</option></select></label>
          <label>Escalation keywords (comma separated)<input value={c.escalation.keywords.join(', ')} onChange={(e) => set((x) => { x.escalation.keywords = e.target.value.split(',').map((s: string) => s.trim()).filter((s: string) => s.length >= 2).slice(0, 20); })} /></label>
          <label>On escalation<select value={c.escalation.action} onChange={(e) => set((x) => { x.escalation.action = e.target.value; })}><option value="transfer">Transfer (inside business hours)</option><option value="take_message">Take a message</option></select></label>
        </div>
        <label>Escalation message<input value={c.escalation.message} maxLength={500} required onChange={(e) => set((x) => { x.escalation.message = e.target.value; })} /></label>

        <h3>Recordings and transcripts</h3>
        <Switch label="Keep recordings and transcripts" disabled={!d.canEnableRecording && !c.recording.enabled}
          help={d.canEnableRecording ? 'Off by default. Turn on only after counsel review (OT-LEGAL-02). Needs a fresh authenticator check.' : 'Only the owner turns this on (OT-LEGAL-02).'}
          checked={c.recording.enabled} onChange={(v) => set((x) => { x.recording.enabled = v; })} />
        {c.recording.enabled ? (
          <div className="et-pair">
            <label>Disclosure read to callers<textarea value={c.recording.disclosureText ?? ''} maxLength={500} required onChange={(e) => set((x) => { x.recording.disclosureText = e.target.value || null; })} /></label>
            <label>Keep for (days)<input type="number" min={1} max={730} value={c.recording.retentionDays} onChange={(e) => set((x) => { x.recording.retentionDays = Number(e.target.value); })} /></label>
          </div>
        ) : null}
        <div className="ws-actions"><button type="submit" disabled={a.busy}>Save receptionist</button>{d.saved ? <span className="ws-muted ws-small">Version {d.version} · saved {dt(d.updatedAt)}</span> : <span className="ws-muted ws-small">Not saved yet</span>}</div>
        {a.node}
      </form>

      {d.saved ? <TestConversation projectId={projectId} d={d} reload={reload} /> : <p className="ws-note">Save the configuration to run a test conversation.</p>}
      <Comparison c={d.comparison} />
    </>
  );
}

function TestConversation({ projectId, d, reload }: { projectId: string; d: any; reload: () => void }) {
  const [lines, setLines] = useState('');
  const [at, setAt] = useState('');
  const [res, setRes] = useState<any>(null);
  const a = useAction();
  const run = (e: FormEvent) => {
    e.preventDefault();
    const callerTurns = lines.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 20);
    void a.run(async () => { const r = await post(`/api/studio-tools/automation/projects/${projectId}/receptionist/tests`, { callerTurns, at: at ? new Date(at).toISOString() : null }); setRes(r); reload(); return r; }, (r: any) => r.summary);
  };
  return (
    <section className="ws-card" style={{ marginTop: 12 }} aria-labelledby="rc-test">
      <h3 id="rc-test">Test conversation</h3>
      <p className="ws-note" style={{ marginTop: 0 }}>Scripted from this configuration by fixed rules and passed through the fixture voice adapter. No model is called and no call is placed.</p>
      <form className="ws-form" onSubmit={run}>
        <label>What the caller says (one line per turn)<textarea rows={4} value={lines} required onChange={(e) => setLines(e.target.value)} placeholder={'I would like a cleaning\nAna Silva\nyes'} /></label>
        <label>Call time (optional; default now)<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
        <div><button type="submit" disabled={a.busy || !lines.trim()}>Run test conversation</button></div>
      </form>
      {a.node}
      {res ? <Transcript t={res.transcript} outcome={res.outcome} note={`${res.keptNote} ${res.adapter.note}`} /> : null}
      {d.tests.length ? (
        <details style={{ marginTop: 12 }}>
          <summary>Earlier tests ({d.tests.length})</summary>
          <ul className="ws-rows">{d.tests.map((t: any) => (
            <li key={t.id}>
              <div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{t.outcome.summary}</span><span className="ws-row-support">{dt(t.at)} · configuration version {t.configVersion} · {t.transcriptKept ? 'Transcript kept' : 'Transcript not kept (recording off or past retention)'}</span></span></div>
              {t.transcript ? <Transcript t={t.transcript} outcome={t.outcome} /> : null}
            </li>
          ))}</ul>
        </details>
      ) : null}
    </section>
  );
}

function Transcript({ t, outcome, note }: { t: Array<{ role: string; text: string; atSec: number }>; outcome: any; note?: string }) {
  return (
    <div style={{ marginTop: 12 }}>
      <ol className="et-transcript" aria-label="Transcript">{t.map((x, i) => <li key={i} className={x.role}><span className="who">{x.role === 'agent' ? 'Receptionist' : 'Caller'} · {x.atSec}s</span>{x.text}</li>)}</ol>
      <ol className="et-steps" aria-label="Flow result" style={{ marginTop: 12 }}>
        {outcome.flow.map((f: any) => (
          <li key={f.stage}><div className="head"><span className="title">{STAGE[f.stage]}</span><span className={`ws-badge ${f.status === 'done' ? 'ok' : f.status === 'would_do' ? 'warn' : ''}`}>{f.status === 'done' ? 'Done' : f.status === 'would_do' ? 'Would do' : 'Skipped'}</span></div><span className="detail">{f.detail}</span></li>
        ))}
      </ol>
      {note ? <p className="ws-note">{note}</p> : null}
    </div>
  );
}

function Comparison({ c }: { c: any }) {
  return (
    <section className="ws-card" style={{ marginTop: 12 }} aria-labelledby="rc-cmp">
      <h3 id="rc-cmp">Voice providers compared (unverified)</h3>
      <p className="ws-note" style={{ marginTop: 0 }}>From {c.source}, prepared {c.preparedOn}. Every value is unverified (search summaries; no vendor page was opened, OT-NET-01). Scores 1 (poor) to 5 (strong); “?” means no data. No provider is chosen.</p>
      {c.candidates.map((name: string, i: number) => (
        <details key={name}>
          <summary>{name}</summary>
          <dl className="et-kv">{c.rows.map((r: any) => <div key={r.criterion}><dt>{r.criterion}</dt><dd>{r.values[i]}</dd></div>)}</dl>
        </details>
      ))}
    </section>
  );
}
