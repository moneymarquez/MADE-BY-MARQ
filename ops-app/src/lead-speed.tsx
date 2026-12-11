import { useState, type FormEvent } from 'react';
import { Dialog, Field, View, post, useAction, useResource, when } from './lib';

// Speed to lead on the lead screen (MB-8.9): "Record contact attempt"
// (owner and manager; POST /api/leads/:id/contact-attempts, append-only and
// audited; nothing is sent from here) and the lead's five stages with
// their recorded times.

/* eslint-disable @typescript-eslint/no-explicit-any */
const CHANNELS: Array<[string, string]> = [['phone', 'Phone call'], ['email', 'Email'], ['text', 'Text message'], ['whatsapp', 'WhatsApp'], ['in_person', 'In person'], ['other', 'Other']];

/** Local "YYYY-MM-DDTHH:MM" for a datetime-local input. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
export const duration = (s: number | null | undefined) => (s == null ? '—' : s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86_400 ? `${Math.round(s / 360) / 10} h` : `${Math.round(s / 8640) / 10} days`);

export function LeadSpeed({ lead, role }: { lead: { id: string; business_name: string }; role: string }) {
  const [open, setOpen] = useState(false);
  const [stages, setStages] = useState(false);
  const [f, setF] = useState({ channel: 'phone', at: localInput(new Date()), note: '' });
  const a = useAction();
  const [version, setVersion] = useState(0);
  if (role !== 'owner' && role !== 'manager') return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const x = await post(`/api/leads/${lead.id}/contact-attempts`, { channel: f.channel, attemptedAt: new Date(f.at).toISOString(), note: f.note.trim() || null });
      setOpen(false);
      setVersion(version + 1);
      return x;
    }, 'Contact attempt recorded.');
  };
  return (
    <div className="stack">
      <div className="row wrap">
        <button type="button" className="secondary" onClick={() => { setF({ channel: 'phone', at: localInput(new Date()), note: '' }); setOpen(true); }}>Record contact attempt</button>
        <button type="button" className="secondary" aria-expanded={stages} onClick={() => setStages(!stages)}>Speed to lead</button>
      </div>
      {a.node}
      {stages ? <Stages key={version} id={lead.id} /> : null}
      <Dialog open={open} title={`Contact attempt: ${lead.business_name}`} onClose={() => setOpen(false)}>
        <form className="stack" onSubmit={submit}>
          <p className="muted small">Record an attempt you made outside the app. Nothing is sent from here.</p>
          <Field label="Channel"><select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{CHANNELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="When"><input type="datetime-local" required value={f.at} max={localInput(new Date())} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
          <Field label="Note"><textarea rows={3} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          <div className="row wrap">
            <button type="submit" disabled={a.busy}>Save attempt</button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function verdict(d: any): string {
  const target = `${d.targetSeconds / 60} minutes`;
  const responded = d.stages.find((s: any) => s.key === 'response')?.at;
  if (responded) return d.missed ? `Missed: the first response came after the ${target} target.` : `Responded within ${target}.`;
  return d.missed ? `Missed: no recorded response within ${target}.` : `No response yet; still within the ${target} target.`;
}

function Stages({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/leads/${id}/speed`);
  return (
    <View r={r} retry={reload} loading="Loading speed to lead">
      {(d) => (
        <div className="stack small" data-testid="lead-stages">
          <ul className="or-stages">
            {d.stages.map((s: any) => (
              <li key={s.key}><span>{s.label}{s.detail ? <span className="muted"> · {s.detail}</span> : null}</span><span>{s.at ? `${when(s.at)}${s.key !== 'received' ? ` (+${duration(s.sinceStart)})` : ''}` : 'Not recorded'}</span></li>
            ))}
          </ul>
          <p className="muted">{verdict(d)}{d.afterHours ? ' Arrived outside working hours.' : ''} Quality: {d.quality === 'unknown' ? 'no qualification outcome yet' : d.quality}.</p>
        </div>
      )}
    </View>
  );
}
