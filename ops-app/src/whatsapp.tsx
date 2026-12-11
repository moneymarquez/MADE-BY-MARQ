import { useState, type FormEvent } from 'react';
import { Badge, Field, Table, View, label, post, useAction, useResource, when } from './lib';
import { QualificationPanel } from './qualification';

// WhatsApp (issue #21). Every message is drafted here and approved by the
// owner before it leaves; the server re-checks consent, the 24-hour window
// and recipient quiet hours right before sending.

const newKey = () => `wa-${crypto.randomUUID()}`;

/** One lead's WhatsApp conversation: messages, the send gate's current
 *  answers, and drafting. Shown below the lead inbox. */
export function WhatsAppPanel({ leadId, name, owner, onClose }: { leadId: string; name: string; owner: boolean; onClose: () => void }) {
  const [r, reload] = useResource<any>(`/api/leads/${leadId}/whatsapp`);
  const a = useAction();
  const [text, setText] = useState('');
  const [tpl, setTpl] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [tz, setTz] = useState('');

  return (
    <section className="card wide" aria-labelledby="wa-h">
      <div className="row between">
        <h2 id="wa-h">WhatsApp: {name}</h2>
        <button type="button" className="secondary" onClick={onClose}>Close</button>
      </div>
      <View r={r} retry={reload}>
        {(c) => {
          const template = c.templates.find((t: any) => t.id === tpl);
          const draft = (body: Record<string, unknown>, done: () => void) => void a.run(async () => {
            await post(`/api/leads/${leadId}/whatsapp/drafts`, { ...body, idempotencyKey: newKey() });
            done();
            reload();
          }, owner ? 'Draft saved. Approve it below to send.' : 'Draft saved for the owner to approve.');
          const sendTemplate = (e: FormEvent) => { e.preventDefault(); draft({ templateId: tpl, params }, () => { setTpl(''); setParams([]); }); };
          const sendText = (e: FormEvent) => { e.preventDefault(); draft({ text }, () => setText('')); };
          if (!c.phone) return <p className="note warn">This lead has no phone number in international format (+1…), so WhatsApp is not available.</p>;
          return (
            <>
              <dl className="facts">
                <dt>Number</dt><dd>{c.phone}</dd>
                <dt>Consent</dt><dd>{c.permission?.allowed ? <>Yes, since {when(c.permission.consentAt)}</> : <span className="err">{c.permission?.reason}</span>}</dd>
                <dt>24-hour window</dt><dd>{c.thread?.windowOpen ? <>Open until {when(c.thread.windowExpiresAt)}</> : 'Closed: only an approved template can be sent'}</dd>
                <dt>Their time</dt><dd>{c.quietHours.zones ? (c.quietHours.insideNow ? 'Between 8 AM and 9 PM: sends go now' : <>Quiet hours: sends wait until {when(c.quietHours.nextAllowed)}</>) : 'Unknown time zone: set it below before sending'}
                  {c.thread?.timezone ? <> ({c.thread.timezone})</> : c.quietHours.zones?.length > 1 ? <> (all {c.quietHours.zones.length} zones for this country code)</> : null}</dd>
                <dt>Sending</dt><dd>{c.flagOn ? 'On' : 'Off for this environment (OPS_FLAG_WHATSAPP): approved messages wait'}</dd>
              </dl>

              {c.permission?.allowed || c.thread ? <QualificationPanel leadId={leadId} onChange={reload} /> : null}

              <h3>Messages</h3>
              <Table empty="No messages yet." rows={c.messages} cols={[
                ['When', (m) => when(m.at)],
                ['', (m) => (m.direction === 'in' ? 'Them' : 'Us')],
                ['Message', (m) => <>{m.text ?? `[${label(m.message_type)}]`}{m.intent === 'opt_out' ? <> <Badge v="opted_out" /></> : null}</>],
                ['Status', (m) => m.direction === 'out' ? <><Badge v={m.status} />{m.deferred_until && m.status === 'queued' ? <><br /><span className="muted small">Waits until {when(m.deferred_until)}</span></> : null}{m.last_error && m.status !== 'queued' ? <><br /><span className="muted small">{m.last_error}</span></> : null}</> : null],
                ['Action', (m) => m.direction === 'out' && owner && (m.status === 'draft' || m.status === 'approved') ? (
                  <div className="row">
                    <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const res = await post(`/api/deliveries/${m.id}/approve`, { payloadHash: m.payload_hash }); reload(); return res; }, (res: any) => res?.note ?? 'Approved and queued.')}>Approve and send</button>
                    <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/deliveries/${m.id}/cancel`, {}); reload(); }, 'Cancelled.')}>Cancel</button>
                  </div>
                ) : null],
              ]} />

              {c.permission?.allowed ? (
                <div className="grid">
                  <form className="stack" onSubmit={sendTemplate}>
                    <h3>Template</h3>
                    {c.templates.length ? (
                      <>
                        <Field label="Approved template">
                          <select value={tpl} onChange={(e) => { setTpl(e.target.value); setParams(Array(c.templates.find((t: any) => t.id === e.target.value)?.paramCount ?? 0).fill('')); }}>
                            <option value="">Choose…</option>
                            {c.templates.map((t: any) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                          </select>
                        </Field>
                        {template ? <p className="muted small">{template.bodyPreview}</p> : null}
                        {params.map((p, i) => (
                          <Field key={i} label={`Value {{${i + 1}}}`}><input required maxLength={200} value={p} onChange={(e) => setParams(params.map((x, j) => (j === i ? e.target.value : x)))} /></Field>
                        ))}
                        <button type="submit" disabled={a.busy || !tpl}>Draft template</button>
                      </>
                    ) : <p className="muted">No template is approved by both Meta and the owner yet.</p>}
                  </form>
                  <form className="stack" onSubmit={sendText}>
                    <h3>Reply</h3>
                    <Field label="Message" hint={c.thread?.windowOpen ? undefined : 'Free-form replies are only allowed within 24 hours of their last message.'}>
                      <textarea rows={3} maxLength={4096} required disabled={!c.thread?.windowOpen} value={text} onChange={(e) => setText(e.target.value)} />
                    </Field>
                    <button type="submit" disabled={a.busy || !c.thread?.windowOpen || !text.trim()}>Draft reply</button>
                  </form>
                </div>
              ) : null}

              <form className="row" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/leads/${leadId}/whatsapp/timezone`, { timezone: tz.trim() || null }); setTz(''); reload(); }, 'Time zone saved.'); }}>
                <Field label="Their time zone (IANA, e.g. America/Denver)"><input value={tz} onChange={(e) => setTz(e.target.value)} placeholder={c.thread?.timezone ?? ''} /></Field>
                <button type="submit" className="secondary" disabled={a.busy}>Save time zone</button>
              </form>
              {c.permission?.allowed ? (
                <button type="button" className="secondary danger" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/leads/${leadId}/whatsapp/opt-out`, { reason: 'Recorded by the team' }); reload(); }, 'Opt-out recorded. No WhatsApp message will be sent to this number.')}>Record opt-out</button>
              ) : null}
            </>
          );
        }}
      </View>
      {a.node}
    </section>
  );
}

/** Owner-only registry of WhatsApp templates. Wording is registered here
 *  as submitted to Meta; a template is usable once Meta approved it (sync)
 *  and the owner approved the wording. */
export function WhatsAppTemplates() {
  const [r, reload] = useResource<any[]>('/api/whatsapp/templates');
  const a = useAction();
  const [f, setF] = useState({ name: '', language: 'en_US', category: 'utility', bodyPreview: '' });
  const params = new Set([...f.bodyPreview.matchAll(/\{\{(\d+)\}\}/g)].map((x) => x[1])).size;
  const save = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post('/api/whatsapp/templates', { ...f, paramCount: params }); setF({ ...f, name: '', bodyPreview: '' }); reload(); }, 'Template saved. Approve it once Meta has.');
  };
  return (
    <section className="card wide" aria-labelledby="wa-tpl">
      <div className="row between">
        <h2 id="wa-tpl">WhatsApp templates</h2>
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const s = await post<{ remote: number; updated: number }>('/api/whatsapp/templates/sync', {}); reload(); return s; }, (s) => `Checked ${s.remote} template(s) at Meta; updated ${s.updated}.`)}>Check status at Meta</button>
      </div>
      <p className="muted">Only utility templates can start a conversation. Edit the wording and your approval is withdrawn.</p>
      <View r={r} retry={reload}>
        {(rows) => <Table empty="No templates yet." rows={rows} cols={[
          ['Name', (t) => <>{t.name}<br /><span className="muted small">{t.language} · {t.category}</span></>],
          ['Wording', (t) => t.body_preview],
          ['Meta', (t) => <Badge v={t.provider_status} />],
          ['Owner', (t) => t.approved_by_owner_at ? <>Approved {when(t.approved_by_owner_at)}</> : t.category === 'utility'
            ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/whatsapp/templates/${t.id}/approve`, {}); reload(); }, 'Wording approved.')}>Approve wording</button>
            : 'Not usable'],
        ]} />}
      </View>
      <form className="stack" onSubmit={save}>
        <div className="row">
          <Field label="Name (as at Meta)"><input required pattern="[a-z0-9_]+" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Language"><input required value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })} /></Field>
          <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{['utility', 'marketing', 'authentication'].map((c) => <option key={c}>{c}</option>)}</select></Field>
        </div>
        <Field label="Wording" hint="Use {{1}}, {{2}} … for the values filled in per message."><textarea required rows={3} maxLength={1024} value={f.bodyPreview} onChange={(e) => setF({ ...f, bodyPreview: e.target.value })} /></Field>
        <button type="submit" disabled={a.busy}>Save template</button>
      </form>
      {a.node}
    </section>
  );
}
