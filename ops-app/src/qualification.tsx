import { useState, type FormEvent } from 'react';
import { Badge, Field, Table, View, label, post, put, useAction, useResource, when } from './lib';

// The WhatsApp qualification script (issue #22, DEV-054). A fixed,
// deterministic script: three choice questions, two offered times, a
// close message and a handoff. In approve mode every message waits for the
// owner's approval in the conversation below; anything the script cannot
// read is flagged here and answered by a person, never automatically.

const STATE_HELP: Record<string, string> = {
  invited: 'Invitation drafted or sent; waiting for them to say yes.',
  qualifying: 'Asking the three questions.',
  offering: 'Two times offered; waiting for their pick.',
  booked: 'Booked; the close message follows once the calendar confirms.',
  handed_off: 'Booked and handed off: the conversation is yours.',
  stalled: 'No reply after the nudge, or stopped by the team.',
  opted_out: 'They opted out. Nothing more is sent.',
};

/** Shown inside a lead's WhatsApp panel. */
export function QualificationPanel({ leadId, onChange }: { leadId: string; onChange: () => void }) {
  const [r, reload] = useResource<any>(`/api/leads/${leadId}/qualification`);
  const a = useAction();
  const [why, setWhy] = useState('');
  const act = (path: string, body: unknown, msg: string) => void a.run(async () => { await post(`/api/leads/${leadId}/qualification/${path}`, body); reload(); onChange(); }, msg);
  return (
    <section aria-labelledby="qual-h" className="stack">
      <h3 id="qual-h">Qualification script</h3>
      <View r={r} retry={reload}>
        {(v) => {
          const q = v.qualification;
          if (!q) {
            return (
              <div className="row">
                <p className="muted">Not started. {v.enabled ? 'It starts by itself for new quiz leads who ticked WhatsApp consent.' : 'Automatic start is off in the script settings.'}</p>
                <button type="button" disabled={a.busy} onClick={() => act('start', {}, 'Started: the invitation is drafted.')}>Start the script</button>
              </div>
            );
          }
          const question = q.state === 'qualifying' || (q.state === 'stalled' && q.stalledFrom === 'qualifying') ? v.script[q.questionIndex] : null;
          return (
            <>
              <dl className="facts">
                <dt>State</dt><dd><Badge v={q.state} />{q.stalledFrom ? <> (at {label(q.stalledFrom)})</> : null} <span className="muted small">{STATE_HELP[q.state]}</span></dd>
                <dt>Mode</dt><dd>{q.mode === 'auto' ? 'Automatic for the fixed script' : 'You approve each message'}{v.flagOn ? '' : ' · sending is off here (OPS_FLAG_WHATSAPP)'}</dd>
                <dt>Answers</dt><dd>{v.script.map((s: any) => <div key={s.key}>{s.prompt.replace(/^Question \d of \d: /, '')} <strong>{q.answers[s.key] ?? '—'}</strong></div>)}</dd>
                {v.offered.length ? <><dt>Offered</dt><dd>{v.offered.map((o: any, i: number) => <div key={o.id}>{i + 1}) {o.label} <Badge v={o.status} /></div>)}</dd></> : null}
                {v.appointment ? <><dt>Call</dt><dd><Badge v={v.appointment.status} /> {when(v.appointment.starts_at)}{v.appointment.conference_url ? <> · <a href={v.appointment.conference_url} target="_blank" rel="noreferrer">Meet link</a></> : null}</dd></> : null}
                {q.projectDraft ? <><dt>Draft summary</dt><dd>{q.projectDraft.summary}<br /><span className="muted small">Also saved as a note on the engagement.</span></dd></> : null}
              </dl>
              {q.needsOwner ? (
                <div className="note warn stack" role="status">
                  <p><strong>Waiting for you:</strong> {q.needsOwner}</p>
                  <p className="muted small">Reply yourself with a draft below (you approve it), record their answer, or clear this flag.</p>
                  <div className="row">
                    {question ? question.options.map((o: string, i: number) => (
                      <button key={o} type="button" className="secondary" disabled={a.busy} onClick={() => act('answer', { questionIndex: q.questionIndex, choice: i }, 'Answer recorded; the script continues.')}>{i + 1}) {o}</button>
                    )) : null}
                    <button type="button" className="secondary" disabled={a.busy} onClick={() => act('dismiss', {}, 'Flag cleared.')}>Clear flag</button>
                  </div>
                </div>
              ) : null}
              <div className="row">
                {['offering', 'booked', 'handed_off'].includes(q.state) || q.stalledFrom === 'offering'
                  ? <button type="button" className="secondary" disabled={a.busy} onClick={() => act('reoffer', {}, q.appointmentId ? 'Meeting cancelled; new times drafted.' : 'New times drafted.')}>{v.appointment && v.appointment.status !== 'cancelled' ? 'Cancel the call and offer new times' : 'Offer new times'}</button> : null}
                {q.state === 'stalled' ? <button type="button" disabled={a.busy} onClick={() => act('resume', {}, 'Resumed: one message drafted.')}>Resume</button> : null}
              </div>
              {['invited', 'qualifying', 'offering'].includes(q.state) ? (
                <form className="row" onSubmit={(e: FormEvent) => { e.preventDefault(); act('stop', { reason: why.trim() || 'Taken over by the team' }, 'Stopped. Nothing more is sent by the script.'); setWhy(''); }}>
                  <Field label="Stop the script (you take it from here)"><input maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Reason (optional)" /></Field>
                  <button type="submit" className="secondary" disabled={a.busy}>Stop</button>
                </form>
              ) : null}
              <details>
                <summary>History</summary>
                <Table empty="No history." rows={v.transitions} cols={[
                  ['When', (t) => when(t.at)],
                  ['Change', (t) => (t.from_state === t.to_state ? label(t.to_state) : `${label(t.from_state)} → ${label(t.to_state)}`)],
                  ['Why', (t) => <>{t.reason}<br /><span className="muted small">{label(t.cause)}</span></>],
                ]} />
              </details>
            </>
          );
        }}
      </View>
      {a.node}
    </section>
  );
}

/** Owner settings: automatic start, the two templates, the call host and
 *  D-15's approve-each vs automatic mode. */
export function QualificationSettings() {
  const [r, reload] = useResource<any>('/api/qualification/settings');
  const a = useAction();
  return (
    <section className="card wide" aria-labelledby="qual-set">
      <h2 id="qual-set">WhatsApp qualification script</h2>
      <View r={r} retry={reload}>
        {(s) => <SettingsForm s={s} busy={a.busy} save={(body) => void a.run(async () => { await put('/api/qualification/settings', body); reload(); }, 'Settings saved.')} />}
      </View>
      {a.node}
    </section>
  );
}

function SettingsForm({ s, busy, save }: { s: any; busy: boolean; save: (b: Record<string, unknown>) => void }) {
  const [f, setF] = useState({ enabled: s.enabled, mode: s.mode, inviteTemplate: s.inviteTemplate ?? '', nudgeTemplate: s.nudgeTemplate ?? '', templateLanguage: s.templateLanguage });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save({ ...f, inviteTemplate: f.inviteTemplate.trim() || null, nudgeTemplate: f.nudgeTemplate.trim() || null, organizerMembershipId: s.organizerMembershipId });
  };
  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">Script {s.scriptVersion}: three choice questions, two offered times, then the close message and a handoff email to you. Replies the script cannot read always come to you.</p>
      <ol className="small">{s.script.map((q: any) => <li key={q.key}>{q.prompt.replace(/^Question \d of \d: /, '')} <span className="muted">({q.options.join(' · ')})</span></li>)}</ol>
      <label className="row"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Start automatically for quiz leads who ticked WhatsApp consent (not for “just exploring”)</label>
      <fieldset className="stack">
        <legend>Messages</legend>
        <label className="row"><input type="radio" name="qual-mode" checked={f.mode === 'approve'} onChange={() => setF({ ...f, mode: 'approve' })} /> I approve each message</label>
        <label className="row"><input type="radio" name="qual-mode" disabled={!s.autoAllowed && s.mode !== 'auto'} checked={f.mode === 'auto'} onChange={() => setF({ ...f, mode: 'auto' })} /> Automatic for the fixed script only</label>
        {s.autoRefusal ? <p className="muted small">{s.autoRefusal}</p> : null}
      </fieldset>
      <div className="row">
        <Field label="Invitation template (name)"><input pattern="[a-z0-9_]+" value={f.inviteTemplate} onChange={(e) => setF({ ...f, inviteTemplate: e.target.value })} /></Field>
        <Field label="Nudge template (name)"><input pattern="[a-z0-9_]+" value={f.nudgeTemplate} onChange={(e) => setF({ ...f, nudgeTemplate: e.target.value })} /></Field>
        <Field label="Language"><input required value={f.templateLanguage} onChange={(e) => setF({ ...f, templateLanguage: e.target.value })} /></Field>
      </div>
      <p className="muted small">Sending is {s.flagOn ? 'on' : 'off'} in this environment (OPS_FLAG_WHATSAPP). With it off, nothing is sent in either mode.</p>
      <button type="submit" disabled={busy}>Save</button>
    </form>
  );
}
