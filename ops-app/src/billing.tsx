import { useState, type ReactNode } from 'react';
import { Badge, Field, Table, View, day, label, money, post, useAction, useAsk, useResource, when } from './lib';

// DEV-040: Billing tab v1. Owner: everything. Manager: read-only balances
// and payment states (D-11), no history, no export, no actions. Staff and
// clients never reach this section (the server answers 403 as well).
//
// There is deliberately no "mark paid" and no refund button: payments are
// marked paid only by a signed Stripe event, and refunds are issued in the
// Stripe Dashboard and arrive by webhook.

const MODE_TEXT: Record<string, string> = { live: 'Live payments: real money', test: 'Test payments (Stripe test mode)', fixture: 'Fixture payments (no provider)', off: 'Payments off' };

const minorList = (xs: Array<{ id: string; status: string; amount_minor: number }>, currency: string) =>
  xs.map((x) => `${label(x.status)} ${money(x.amount_minor, currency)}`).join(' · ');

async function download(view: 'ledger' | 'installments') {
  // A JSON POST (Origin-checked, and it goes through the step-up dialog when
  // the confirmation is stale); the server sends raw text/csv to API callers
  // that ask for it.
  const out = await post<{ filename: string; csv: string }>('/api/billing/export', { view });
  const url = URL.createObjectURL(new Blob([out.csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = out.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function Billing() {
  const [r, reload] = useResource<any>('/api/billing');
  const [q, reloadQ] = useResource<any>('/api/billing/reconciliation');
  const a = useAction();
  const ask = useAsk();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const done = () => { reload(); reloadQ(); };

  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="grid">
          <section className="card wide" aria-labelledby="bl-mode">
            <h2 id="bl-mode">Payments mode</h2>
            <p className="row wrap">
              <Badge v={d.mode} /> <span>{MODE_TEXT[d.mode] ?? d.mode}{d.paused ? ' · paused: no new pay links or checkouts' : ''}</span>
            </p>
            <p className="muted small">Amounts come only from the ledger and signed Stripe events. There is no “mark paid” here, and no refund button: refunds are issued in the Stripe Dashboard and arrive by webhook.</p>
            {d.canExport ? (
              <div className="row wrap">
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => download('ledger'), 'Ledger CSV downloaded. The export is recorded in the audit log.')}>Export ledger (CSV)</button>
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => download('installments'), 'Payments CSV downloaded. The export is recorded in the audit log.')}>Export payments (CSV)</button>
              </div>
            ) : <p className="muted small">Read-only view. Exports and actions are for the owner.</p>}
            {a.node}
            {link ? (
              <Field label="New pay link (shown once)" hint={`Expires ${day(link.expiresAt)}. Earlier links for this payment no longer work. Send it only to the client.`}>
                <input readOnly value={link.url} onFocus={(x) => x.currentTarget.select()} />
              </Field>
            ) : null}
          </section>

          <section className="card wide" aria-labelledby="bl-bal">
            <h2 id="bl-bal">Balances by engagement</h2>
            <Table empty="No billing schedules yet. A schedule starts when a client signs." rows={d.balances} cols={[
              ['Company', (b) => b.client_name],
              ['Engagement', (b) => <>{b.engagement_title}{b.livemode ? null : <> <span className="muted small">test</span></>}</>],
              ['Scheduled', (b) => money(b.scheduled_minor, b.currency)],
              ['Paid', (b) => money(b.paid_minor, b.currency)],
              ['Refunded', (b) => Number(b.refunded_minor) ? money(b.refunded_minor, b.currency) : '—'],
              ['Disputes', (b) => Number(b.disputed_minor) ? money(b.disputed_minor, b.currency) : '—'],
              ['Net (ledger)', (b) => money(b.net_minor, b.currency)],
              ['Outstanding', (b) => money(b.outstanding_minor, b.currency)],
              ['Attention', (b) => b.needs_reconciliation ? <Badge v="needs_reconciliation" /> : b.disputed_count ? <Badge v="disputed" /> : '—'],
            ]} />
          </section>

          <section className="card wide" aria-labelledby="bl-inst">
            <h2 id="bl-inst">Payments</h2>
            <Table empty="No payments scheduled yet." rows={d.installments} cols={[
              ['Payment', (i) => <>{i.client_name} · {i.engagement_title}<br /><span className="muted small">#{i.sequence} · due {day(i.due_at)}</span></>],
              ['Amount', (i) => money(i.amount_minor, i.currency)],
              ['Status', (i) => <><Badge v={i.status} />{i.livemode ? null : <> <span className="muted small">test</span></>}</>],
              ['Refunded', (i) => Number(i.refunded_minor) ? money(i.refunded_minor, i.currency) : '—'],
              ['Disputes', (i) => i.disputes.length ? minorList(i.disputes, i.currency) : '—'],
              ['Pay link', (i) => <><Badge v={i.link_status} />{i.link_status === 'opened' ? <><br /><span className="muted small">opened {when(i.link_opened_at)}</span></> : null}</>],
              ['Checkout', (i) => i.checkout_status === 'none' ? '—' : <>{label(i.checkout_status)}{i.checkout_attempt ? <span className="muted small"> · attempt {i.checkout_attempt}</span> : null}</>],
              ['Note', (i) => i.last_reason ?? '—'],
              ...(d.canAct ? [['Actions', (i: any) => (
                <div className="row wrap">
                  {['open', 'expired', 'failed'].includes(i.status) ? (
                    <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Rotate link: payment ${i.sequence} of ${i.engagement_title}`}
                      onClick={() => void a.run(async () => { const x = await post<{ url: string; expiresAt: string }>(`/api/billing/installments/${i.id}/pay-link/rotate`, {}); setLink(x); done(); }, 'New pay link issued. Copy it from the box above.')}>Rotate link</button>
                  ) : null}
                  {['issued', 'opened'].includes(i.link_status) ? (
                    <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Revoke link: payment ${i.sequence} of ${i.engagement_title}`}
                      onClick={() => void (async () => {
                        const v = await ask.ask({ title: 'Revoke this pay link', body: 'The client’s link stops working at once. Nothing is charged or refunded.', fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true }], confirmLabel: 'Revoke link', danger: true });
                        if (v) await a.run(async () => { await post(`/api/billing/installments/${i.id}/pay-link/revoke`, { reason: v.reason }); setLink(null); done(); }, 'Pay link revoked.');
                      })()}>Revoke link</button>
                  ) : null}
                </div>
              )] as [string, (r: any) => ReactNode]] : []),
            ]} />
          </section>

          <section className="card wide" aria-labelledby="bl-rq">
            <h2 id="bl-rq">Reconciliation queue</h2>
            <View r={q} retry={reloadQ}>
              {(rq) => (
                <Table empty="Nothing to reconcile." rows={rq.items} cols={[
                  ['Opened', (x) => when(x.opened_at)],
                  ['Kind', (x) => <>{label(x.kind)}{x.livemode ? null : <> <span className="muted small">test</span></>}</>],
                  ['Reference', (x) => x.provider_ref ? <code className="small break">{x.provider_ref}</code> : x.sequence ? `payment #${x.sequence}` : '—'],
                  ['Expected', (x) => x.expected_minor === null ? '—' : money(x.expected_minor, x.currency ?? 'usd')],
                  ['Recorded', (x) => x.actual_minor === null ? '—' : money(x.actual_minor, x.currency ?? 'usd')],
                  ['Resolve', (x) => rq.canResolve ? (
                    <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Resolve: ${label(x.kind)} opened ${when(x.opened_at)}`}
                      onClick={() => void (async () => {
                        const v = await ask.ask({ title: 'Resolve this item', body: 'Say how it was resolved. This changes no money; it is recorded in the audit log.', fields: [{ name: 'note', label: 'Resolution note', type: 'textarea', required: true }], confirmLabel: 'Resolve' });
                        if (v) await a.run(async () => { await post(`/api/billing/reconciliation/items/${x.id}/resolve`, { note: v.note }); done(); }, 'Item resolved.');
                      })()}>Resolve</button>
                  ) : '—'],
                ]} />
              )}
            </View>
          </section>

          {d.history ? (
            <section className="card wide" aria-labelledby="bl-hist">
              <h2 id="bl-hist">Checkout, refund and dispute history</h2>
              <Table empty="No signed payment events yet." rows={d.history} cols={[
                ['Received', (x) => when(x.received_at)],
                ['Event', (x) => <code className="small">{x.kind}</code>],
                ['Payment', (x) => x.sequence ? `${x.engagement_title} #${x.sequence}` : '—'],
                ['Amount', (x) => x.amount_minor === null ? '—' : money(x.amount_minor, x.currency ?? 'usd')],
                ['Outcome', (x) => <><Badge v={x.outcome ?? 'pending'} />{x.outcome_reason ? <><br /><span className="muted small">{x.outcome_reason}</span></> : null}</>],
              ]} />
            </section>
          ) : null}
          {ask.node}
        </div>
      )}
    </View>
  );
}
