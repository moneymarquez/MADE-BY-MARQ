import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Dialog, Field, Table, View, day, label, money, post, put, useAction, useAsk, useResource, when, todayIn } from './lib';
import { Bars, Facts, Fig, PairBars, Panel, PeriodFilter, PeriodNote, Switch, Tabs, periodQuery, usePeriod, type PeriodValue } from './analytics/charts';

// Billing (master brief §12): Overview, Client billing, Expenses, Services
// & pricing and Financial forecast. Owner: everything. Manager: read-only
// balances and payment states (D-11), no history, export, expenses,
// forecast or actions. Staff and clients never reach this section (the
// server answers 403 as well). The DEV-040 ledger view (balances, payments
// with pay-link rotate/revoke, reconciliation queue, history) lives in
// Client billing, unchanged.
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

/** Client billing ledger (DEV-040, unchanged behaviour): balances,
 *  payments with rotate/revoke, the reconciliation queue and history. */
function BillingLedger() {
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
          {link ? (
            <section className="card wide" aria-labelledby="bl-link">
              <h2 id="bl-link">New pay link</h2>
              <Field label="New pay link (shown once)" hint={`Expires ${day(link.expiresAt)}. Earlier links for this payment no longer work. Send it only to the client.`}>
                <input readOnly value={link.url} onFocus={(x) => x.currentTarget.select()} />
              </Field>
            </section>
          ) : null}
          {a.node ? <div className="wide">{a.node}</div> : null}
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

type Role = 'owner' | 'manager' | 'staff' | 'client';
const usd = (n: number | string) => money(n, 'usd');
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'clients', label: 'Client billing' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'pricing', label: 'Services & pricing' },
  { key: 'forecast', label: 'Financial forecast' },
];

export function Billing({ rest = [], role = 'owner' }: { rest?: string[]; role?: Role }) {
  const owner = role === 'owner';
  const tabs = owner ? TABS : TABS.filter((t) => t.key !== 'expenses' && t.key !== 'forecast');
  const tab = tabs.some((t) => t.key === rest[0]) || ['expenses', 'forecast'].includes(rest[0] ?? '') ? rest[0] : 'overview';
  return (
    <div className="an-page">
      <Tabs base="/app/billing" tabs={tabs} current={tab} />
      {tab === 'overview' ? <Overview owner={owner} />
        : tab === 'clients' ? <ClientBilling />
          : tab === 'expenses' ? <Expenses />
            : tab === 'pricing' ? <Pricing owner={owner} />
              : <Forecast />}
    </div>
  );
}

// ── Overview ─────────────────────────────────────────────────────────────
function Overview({ owner }: { owner: boolean }) {
  const [period, setPeriod] = usePeriod('30');
  const [r, reload] = useResource<any>(`/api/billing/summary?${periodQuery(period)}`);
  const a = useAction();
  return (
    <>
      <PeriodFilter value={period} onChange={setPeriod} />
      <View r={r} retry={reload}>
        {(d) => (
          <div className="an-grid">
            <Panel title="Cash and recurring revenue" support="Cash is the net of every payment, refund and dispute entry in the ledger. Amounts come only from the ledger and signed Stripe events.">
              <PeriodNote period={d.period} />
              <Facts rows={[
                ['Cash collected', usd(d.cashCollected.net_minor), `${usd(d.cashCollected.payments_minor)} paid · ${usd(d.cashCollected.refunds_minor)} refunded · ${usd(d.cashCollected.disputes_minor)} disputes`],
                ['Monthly recurring revenue', <Fig key="mrr" f={d.mrr} fmt={usd} />, d.mrr.plans ? `${d.mrr.plans} active recurring plans` : undefined],
                ['Outstanding (due now)', usd(d.outstanding.total_minor), `${d.outstanding.count} payments`],
                ['Upcoming (next 30 days)', usd(d.upcoming.total_minor), `${d.upcoming.count} payments`],
                ['Open reconciliation items', String(d.openReconciliation), d.openReconciliation ? 'Resolve them in Client billing.' : undefined],
              ]} />
            </Panel>
            <Panel title="Payments mode" support="There is no “mark paid” here, and no refund button: refunds are issued in the Stripe Dashboard and arrive by webhook.">
              <p className="row wrap"><Badge v={d.mode} /> <span>{MODE_TEXT[d.mode] ?? d.mode}{d.paused ? ' · paused: no new pay links or checkouts' : ''}</span></p>
              <p className="an-note">Figures below are {d.reportedMode === 'live' ? 'live payments' : 'test payments'}; test and live money are never added together.</p>
              {d.canExport && owner ? (
                <div className="an-actions">
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => download('ledger'), 'Ledger CSV downloaded. The export is recorded in the audit log.')}>Export ledger (CSV)</button>
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(() => download('installments'), 'Payments CSV downloaded. The export is recorded in the audit log.')}>Export payments (CSV)</button>
                </div>
              ) : <p className="an-note">Read-only view. Exports and actions are for the owner.</p>}
              {a.node}
            </Panel>
            <Panel title="Cash collected by month" support="The last six months, in the business time zone.">
              <Bars caption="Net cash collected per month" columns={['Month', 'Cash collected']} empty="No payments yet."
                rows={d.collectedByMonth.some((m: any) => m.net_minor) ? d.collectedByMonth.map((m: any) => ({ label: m.month, value: m.net_minor, display: usd(m.net_minor) })) : []} />
            </Panel>
            <Panel title="Due now and upcoming" support="Unpaid installments due now, then those due in the next 30 days.">
              <Table empty="Nothing is due." rows={[...d.outstanding.rows, ...d.upcoming.rows]} cols={[
                ['Payment', (i) => <>{i.client_name} · {i.engagement_title}<span className="an-sub">#{i.sequence} · due {day(i.due_at)}</span></>],
                ['Amount', (i) => usd(i.amount_minor)], ['Status', (i) => <Badge v={new Date(i.due_at) <= new Date() ? 'overdue' : i.status} />],
              ]} />
            </Panel>
          </div>
        )}
      </View>
    </>
  );
}

// ── Client billing ───────────────────────────────────────────────────────
function ClientBilling() {
  const [r, reload] = useResource<any>('/api/billing/clients');
  return (
    <>
    <div className="an-grid">
      <Panel title="Contracts, plans and schedules" wide support="Per client: agreements, recurring service plans and billing schedules with what has been paid (ledger) and what is still owed.">
        <View r={r} retry={reload}>
          {(d) => (
            <Table empty="No client has a contract or billing schedule yet. A schedule starts when a client signs." rows={d.clients} cols={[
              ['Client', (c) => c.name],
              ['Contracts', (c) => c.contracts.length ? c.contracts.map((x: any) => <span key={x.id} className="an-sub">{x.engagement} v{x.version}: {label(x.status)}{x.environment !== 'live' ? ` (${x.environment})` : ''}</span>) : '—'],
              ['Plans', (c) => c.plans.length ? c.plans.map((x: any) => <span key={x.id} className="an-sub">{label(x.cadence)} · {label(x.status)}{x.billed ? '' : ' · not billed'}</span>) : '—'],
              ['Schedules', (c) => c.schedules.length ? c.schedules.map((x: any) => (
                <span key={x.id} className="an-sub">{x.engagement}: {money(x.total_minor, x.currency)} · paid {money(x.paid_minor, x.currency)} · owed {money(x.owed_minor, x.currency)} · {x.installments} installments{x.livemode ? '' : ' · test'}</span>
              )) : '—'],
            ]} />
          )}
        </View>
      </Panel>
    </div>
    <BillingLedger />
    </>
  );
}

// ── Expenses (owner only) ────────────────────────────────────────────────
const CATEGORIES = ['software', 'ai', 'infrastructure', 'team', 'contractor', 'advertising'];
const CAT_LABEL: Record<string, string> = { software: 'Software', ai: 'AI', infrastructure: 'Infrastructure', team: 'Team', contractor: 'Contractor', advertising: 'Advertising' };
const ALLOC_LABEL: Record<string, string> = { overhead: 'Overhead (shared)', acquisition: 'Acquisition (our own marketing and sales)', client: 'One client', service: 'One service' };

function Expenses() {
  const [period, setPeriod] = usePeriod('90');
  const [voided, setVoided] = useState(false);
  const [r, reload] = useResource<any>(`/api/billing/expenses?${periodQuery(period)}${voided ? '&includeVoided=true' : ''}`);
  const [edit, setEdit] = useState<any | null>(null);
  const a = useAction();
  const ask = useAsk();
  return (
    <>
      <PeriodFilter value={period} onChange={setPeriod}>
        <button type="button" className="secondary sm" aria-pressed={voided} onClick={() => setVoided(!voided)}>{voided ? 'Hide voided' : 'Show voided'}</button>
      </PeriodFilter>
      <View r={r} retry={reload}>
        {(d) => (
          <div className="an-grid">
            <Panel title="Expenses" support="Your own bookkeeping entries. An expense is a record, not a payment: nothing here charges, pays or refunds anyone. A mistaken entry is voided with a reason, never deleted.">
              <PeriodNote period={d.period} />
              <Facts rows={[
                ['Operating expenses', usd(d.totals.operating_minor)],
                ['Client ad funds (kept separate)', usd(d.totals.client_ad_funds_minor), 'Not our expense and not our revenue'],
              ]} />
              <div className="an-actions"><button type="button" onClick={() => setEdit({})}>Add expense</button></div>
              {a.node}
            </Panel>
            <Panel title="By category" support="Operating expenses in the period (client ad funds excluded).">
              <Bars caption="Expenses by category" columns={['Category', 'Amount']} empty="No expenses recorded in this period."
                rows={d.byCategory.filter((c: any) => c.total_minor).map((c: any) => ({ label: CAT_LABEL[c.category], value: c.total_minor, display: usd(c.total_minor) }))} />
            </Panel>
            <Panel title="Entries" wide>
              <Table empty="No expenses recorded in this period." rows={d.rows} cols={[
                ['Date', (x) => x.incurred_on], ['Expense', (x) => <>{x.description}<span className="an-sub">{CAT_LABEL[x.category]}{x.vendor ? ` · ${x.vendor}` : ''}{x.recurrence !== 'none' ? ` · repeats ${x.recurrence}` : ''}</span></>],
                ['Amount', (x) => usd(x.amount_minor)],
                ['Belongs to', (x) => <>{x.allocation === 'client' ? x.client_name : x.allocation === 'service' ? x.service_code : label(x.allocation)}{x.channel ? <span className="an-sub">channel {label(x.channel)}</span> : null}{x.client_ad_funds ? <span className="an-sub">client ad funds</span> : null}</>],
                ['', (x) => x.voided_at ? <span className="an-na">Voided: {x.void_reason}</span> : (
                  <div className="an-actions">
                    <button type="button" className="secondary sm" aria-label={`Edit: ${x.description}`} onClick={() => setEdit(x)}>Edit</button>
                    <button type="button" className="secondary sm" aria-label={`Void: ${x.description}`} disabled={a.busy} onClick={() => void (async () => {
                      const v = await ask.ask({ title: 'Void this expense', body: 'It stays in the record, marked void, and no longer counts. Nothing is paid or refunded.', fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true }], confirmLabel: 'Void expense', danger: true });
                      if (v) await a.run(async () => { await post(`/api/billing/expenses/${x.id}/void`, { reason: v.reason }); reload(); }, 'Expense voided.');
                    })()}>Void</button>
                  </div>
                )],
              ]} />
            </Panel>
            <ExpenseForm row={edit} clients={d.clients} timezone={d.period?.timezone} onClose={() => setEdit(null)} onSaved={(msg) => { setEdit(null); a.setMsg({ ok: true, text: msg }); reload(); }} />
            {ask.node}
          </div>
        )}
      </View>
    </>
  );
}

function ExpenseForm({ row, clients, timezone, onClose, onSaved }: { row: any | null; clients: Array<{ id: string; name: string }>; timezone?: string; onClose: () => void; onSaved: (msg: string) => void }) {
  return row ? <ExpenseFormOpen key={row.id ?? 'new'} row={row} clients={clients} timezone={timezone} onClose={onClose} onSaved={onSaved} /> : null;
}
function ExpenseFormOpen({ row, clients, timezone, onClose, onSaved }: { row: any; clients: Array<{ id: string; name: string }>; timezone?: string; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({
    category: row.category ?? 'software', description: row.description ?? '', vendor: row.vendor ?? '', amount: row.amount_minor ? (Number(row.amount_minor) / 100).toFixed(2) : '',
    incurredOn: row.incurred_on ?? todayIn(timezone), recurrence: row.recurrence ?? 'none', allocation: row.allocation ?? 'overhead', clientId: row.client_id ?? '',
    serviceCode: row.service_code ?? '', channel: row.channel ?? '', clientAdFunds: Boolean(row.client_ad_funds), note: row.note ?? '',
  });
  const a = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Dollars and cents typed by the owner become whole cents (minor units).
    const m = /^\d{1,9}(\.\d{1,2})?$/.exec(f.amount.trim());
    if (!m) { a.setMsg({ ok: false, text: 'Enter the amount in dollars, for example 49.99.' }); return; }
    const [whole, cents = ''] = f.amount.trim().split('.');
    const body = {
      category: f.category, description: f.description, vendor: f.vendor || null, amountMinor: Number(whole) * 100 + Number(cents.padEnd(2, '0')), incurredOn: f.incurredOn, recurrence: f.recurrence,
      allocation: f.allocation, clientId: f.allocation === 'client' ? f.clientId || null : null, serviceCode: f.allocation === 'service' ? f.serviceCode.trim().toUpperCase() || null : null,
      channel: f.channel.trim() ? f.channel.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') : null, clientAdFunds: f.allocation === 'client' && f.clientAdFunds, note: f.note || null,
    };
    void a.run(async () => {
      if (row.id) await put(`/api/billing/expenses/${row.id}`, { ...body, version: row.version });
      else await post('/api/billing/expenses', body);
      onSaved(row.id ? 'Expense updated.' : 'Expense recorded.');
    });
  };
  return (
    <Dialog open title={row.id ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      <form className="an-form two" onSubmit={submit}>
        <Field label="Category"><select value={f.category} onChange={set('category')}>{CATEGORIES.map((c) => <option key={c} value={c}>{CAT_LABEL[c]}</option>)}</select></Field>
        <Field label="Amount (USD)"><input required inputMode="decimal" value={f.amount} onChange={set('amount')} placeholder="0.00" /></Field>
        <div className="full"><Field label="Description"><input required maxLength={300} value={f.description} onChange={set('description')} /></Field></div>
        <Field label="Vendor (optional)"><input maxLength={200} value={f.vendor} onChange={set('vendor')} /></Field>
        <Field label="Date"><input required type="date" value={f.incurredOn} onChange={set('incurredOn')} /></Field>
        <Field label="Repeats (for the forecast)"><select value={f.recurrence} onChange={set('recurrence')}><option value="none">Does not repeat</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
        <Field label="Belongs to"><select value={f.allocation} onChange={set('allocation')}>{Object.entries(ALLOC_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {f.allocation === 'client' ? (
          <>
            <Field label="Client"><select required value={f.clientId} onChange={set('clientId')}><option value="">Choose a client</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <div className="full">
              <Switch checked={f.clientAdFunds} label="Client ad funds (money held for this client’s own ads; kept out of profit)" onChange={(v) => setF({ ...f, clientAdFunds: v })} />
            </div>
          </>
        ) : null}
        {f.allocation === 'service' ? <Field label="Service code (from the catalog)"><input required value={f.serviceCode} onChange={set('serviceCode')} placeholder="WEB-BUILD" /></Field> : null}
        {f.allocation === 'acquisition' ? <Field label="Channel (optional)" hint="For example prospecting, referral or website_audit."><input value={f.channel} onChange={set('channel')} /></Field> : null}
        <div className="full"><Field label="Note (optional)"><textarea rows={2} maxLength={2000} value={f.note} onChange={set('note')} /></Field></div>
        <div className="an-actions full"><button type="submit" disabled={a.busy}>{row.id ? 'Save changes' : 'Record expense'}</button><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
        <div className="full">{a.node}</div>
      </form>
    </Dialog>
  );
}

// ── Services & pricing ───────────────────────────────────────────────────
const mins = (a: number | null, b: number | null) => (a == null && b == null ? '—' : `${Math.round((a ?? b)! / 60)}–${Math.round((b ?? a)! / 60)} h`);
const range = (v: any) => (!v ? '—' : v.price_min_minor == null && v.price_max_minor == null ? 'No price' : v.price_max_minor != null && v.price_max_minor !== v.price_min_minor && v.price_min_minor != null
  ? `${money(v.price_min_minor, v.currency)}–${money(v.price_max_minor, v.currency)}` : money(v.price_min_minor ?? v.price_max_minor, v.currency));

const FEE_TEXT: Record<string, string> = { one_time: 'One-time fee', setup: 'Setup fee', recurring: 'Recurring fee' };
const RECURS_TEXT: Record<string, string> = { one_time: 'once', month: 'a month', year: 'a year' };
/** One line about a package: fee type, turnaround and revisions. */
function termsLine(t: any): string | null {
  if (!t) return null;
  const fee = t.feeType === 'recurring' ? `${FEE_TEXT.recurring} (${RECURS_TEXT[t.interval] ?? t.interval})` : FEE_TEXT[t.feeType ?? 'one_time'];
  const days = t.turnaroundMinDays ? ` · ${t.turnaroundMinDays}${t.turnaroundMaxDays && t.turnaroundMaxDays !== t.turnaroundMinDays ? `–${t.turnaroundMaxDays}` : ''} business days` : '';
  const rev = t.revisionRounds != null ? ` · ${t.revisionRounds} revision round${t.revisionRounds === 1 ? '' : 's'}` : '';
  return `${fee}${days}${rev}`;
}
function List({ title, items }: { title: string; items?: string[] }) {
  if (!items?.length) return null;
  return <><h3>{title}</h3><ul>{items.map((x) => <li key={x}>{x}</li>)}</ul></>;
}

/** What a package includes and leaves out; the cost breakdown for the owner. */
function PackageDialog({ x, v, onClose }: { x: any; v: any; onClose: () => void }) {
  const t = v.terms ?? {};
  return (
    <Dialog open title={`${x.code} · ${x.name}`} onClose={onClose}>
      <div className="stack">
        <p><strong>{range(v)}</strong> · {termsLine(t) ?? 'One-time fee'} <span className="an-sub">v{v.version} · {v.status === 'approved' ? `approved ${day(v.approved_at)}` : v.pending_approval ? 'waiting for the owner' : 'draft, not sent for approval'}</span></p>
        {t.summary ? <p>{t.summary}</p> : null}
        <List title="Included" items={t.deliverables} />
        <List title="Not included" items={t.exclusions} />
        <List title="The client provides" items={t.clientProvides} />
        {t.thirdPartyFees?.length ? <><h3>Third-party fees</h3><ul>{t.thirdPartyFees.map((f: any) => (
          <li key={f.name}>{f.name}: {f.amountMinor == null ? 'amount not known yet' : `${money(f.amountMinor, v.currency)} ${RECURS_TEXT[f.recurs]}`}, paid by {f.paidBy === 'client' ? 'the client' : 'Made by Marq'}{f.note ? `. ${f.note}` : ''}</li>))}</ul></> : null}
        {v.cost_breakdown?.length ? <><h3>Cost breakdown (owner only)</h3><ul>{v.cost_breakdown.map((c: any) => (
          <li key={c.label}>{c.label}: {c.amountMinor == null ? <span className="an-na">Unknown</span> : money(c.amountMinor, v.currency)}{c.note ? <span className="an-sub">{c.note}</span> : null}</li>))}</ul>
          <p className="muted small">{v.cost_estimate_minor != null ? `Estimated cost ${money(v.cost_estimate_minor, v.currency)}.` : 'The cost estimate is incomplete until every part is known; unknown parts are never counted as zero.'}</p></> : null}
        <div className="an-actions"><button type="button" className="secondary" onClick={onClose}>Close</button></div>
      </div>
    </Dialog>
  );
}

function Pricing({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/billing/pricing');
  const a = useAction();
  const ask = useAsk();
  const [open, setOpen] = useState<{ x: any; v: any } | null>(null);
  const loadQuickWins = () => void (async () => {
    const dry = await a.run(() => post<any>('/api/catalog/quick-wins/dry-run', {}));
    if (!dry) return;
    const mf = dry.manifest;
    if (!mf.accepted) { a.setMsg({ ok: true, text: mf.unchanged.length ? 'The Quick Wins packages are already loaded.' : `Nothing to load: ${mf.rejected.map((x: any) => `${x.code}: ${x.reason}`).join('; ')}` }); return; }
    const ok = await ask.ask({ title: 'Load the Quick Wins packages', body: `This adds ${mf.accepted} draft package${mf.accepted === 1 ? '' : 's'} (Starter website $500, Website + booking + SEO $750, Website + booking + SEO + social $1,000). Review the details of each, then send it for approval. Nothing can go in a proposal until you approve it.`, confirmLabel: 'Load drafts' });
    if (!ok) return;
    await a.run(async () => { await post(`/api/catalog/import/${dry.batchId}/apply`, {}); reload(); }, 'Quick Wins drafts loaded. Open each one, then send it for approval.');
  })();
  const loadSprintOffers = () => void (async () => {
    const dry = await a.run(() => post<any>('/api/catalog/sprint-offers/dry-run', {}));
    if (!dry) return;
    const mf = dry.manifest;
    if (!mf.accepted) { a.setMsg({ ok: true, text: mf.unchanged.length ? 'The sprint offers are already loaded.' : `Nothing to load: ${mf.rejected.map((x: any) => `${x.code}: ${x.reason}`).join('; ')}` }); return; }
    const ok = await ask.ask({ title: 'Load the sprint offers', body: `This adds ${mf.accepted} draft offer${mf.accepted === 1 ? '' : 's'}: Booking Boost $300 once, optional care $99 a month (only with the client's separate yes), Customer Acquisition System $2,500 setup and $750 a month. The Quick Wins packages and every signed quote stay as they are. Nothing can go in a proposal until you approve it.`, confirmLabel: 'Load drafts' });
    if (!ok) return;
    await a.run(async () => { await post(`/api/catalog/import/${dry.batchId}/apply`, {}); reload(); }, 'Sprint offer drafts loaded. Open each one, then send it for approval.');
  })();
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="an-grid">
          <Panel title="Services & pricing" wide support="Prices come from the service catalog. A price change is a new version that the owner approves; it applies only to proposals priced after approval. Proposals, agreements and payments already made keep their own amounts.">
            {owner && !d.items.some((x: any) => String(x.code).startsWith('QW-')) ? (
              <div className="an-actions"><button type="button" disabled={a.busy} onClick={loadQuickWins}>Load the Quick Wins packages</button></div>
            ) : null}
            {owner && !d.items.some((x: any) => String(x.code).startsWith('SB-')) ? (
              <div className="an-actions"><button type="button" disabled={a.busy} onClick={loadSprintOffers}>Load the sprint offers</button></div>
            ) : null}
            <Bars caption="Estimated margin per service (approved price less cost estimate)" columns={['Service', 'Estimated margin']} empty="No approved service with a price and a cost estimate yet."
              rows={d.items.filter((x: any) => x.estimated_margin.value !== null).map((x: any) => ({ label: `${x.code} ${x.name}`, value: x.estimated_margin.value, display: usd(x.estimated_margin.value), note: `${x.estimated_margin.percent}%` }))} />
            <Table empty="The catalog is empty. Services are added to the catalog first (owner catalog import or Studio)." rows={d.items} cols={[
              ['Service', (x) => {
                const v = x.approved ?? x.draft;
                const line = termsLine(v?.terms);
                return <>{x.code} · {x.name}<span className="an-sub">{x.family}{x.active ? '' : ' · retired'}{line ? ` · ${line}` : ''}</span>
                  {v?.terms ? <button type="button" className="secondary sm" aria-label={`Package details: ${x.code}`} onClick={() => setOpen({ x, v })}>Details</button> : null}</>;
              }],
              ['Approved price', (x) => x.approved ? <>{range(x.approved)}<span className="an-sub">v{x.approved.version} · approved {day(x.approved.approved_at)}</span></> : <span className="an-na">Not approved</span>],
              ['Cost estimate', (x) => x.approved?.cost_estimate_minor != null ? usd(x.approved.cost_estimate_minor) : x.unknown_costs?.length ? <span className="an-na">Incomplete</span> : '—'],
              ['Estimated margin', (x) => <Fig f={x.estimated_margin} fmt={(n) => `${usd(n)} (${x.estimated_margin.percent}%)`} />],
              ['Delivery estimate', (x) => mins(x.approved?.time_min_minutes ?? null, x.approved?.time_max_minutes ?? null)],
              ['Contracted', (x) => x.contracted.proposals ? <>{usd(x.contracted.minor)}<span className="an-sub">{x.contracted.proposals} accepted proposals</span></> : '—'],
              ...(d.showsCosts ? [['Recorded direct cost', (x: any) => x.direct_cost?.minor ? usd(x.direct_cost.minor) : '—']] as Array<[string, (x: any) => ReactNode]> : []),
              ['Pending change', (x) => x.draft ? (x.draft.pending_approval
                ? <>{range(x.draft)}<span className="an-sub">v{x.draft.version} · {owner ? 'approve it in Overview → approvals' : 'waiting for the owner'}</span></>
                : <>{range(x.draft)}<span className="an-sub">v{x.draft.version} draft, not sent yet</span>
                    <button type="button" className="secondary sm" aria-label={`Send for approval: ${x.code}`} disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/catalog/versions/${x.draft.id}/submit`, {}); reload(); }, `${x.code} sent for the owner’s approval.`)}>Send for approval</button></>) : (
                x.active ? <button type="button" className="secondary sm" aria-label={`Propose a new price: ${x.code}`} disabled={a.busy} onClick={() => void (async () => {
                  // With a cost breakdown the estimate follows its parts, so only the price is asked here.
                  const parts = (x.approved?.cost_breakdown ?? []).length > 0;
                  const v = await ask.ask({ title: `New price for ${x.code}`, body: 'This creates a new version for the owner to approve. It never changes existing proposals, agreements or payments.', fields: [
                    { name: 'price', label: 'Price (USD)', type: 'number', required: true, min: 0, initial: x.approved?.price_min_minor != null ? Number(x.approved.price_min_minor) / 100 : '' },
                    ...(parts ? [] : [{ name: 'cost', label: 'Cost estimate (USD, optional)', type: 'number' as const, min: 0, initial: x.approved?.cost_estimate_minor != null ? Number(x.approved.cost_estimate_minor) / 100 : '' }])], confirmLabel: 'Send for approval' });
                  if (!v) return;
                  await a.run(async () => {
                    const price = Math.round(Number(v.price) * 100);
                    const cost = parts || v.cost == null || String(v.cost) === '' || Number.isNaN(Number(v.cost)) ? null : Math.round(Number(v.cost) * 100);
                    const nv = await post<{ id: string }>(`/api/catalog/items/${x.id}/versions`, { priceMinMinor: price, priceMaxMinor: price, ...(cost === null ? {} : { costEstimateMinor: cost }) });
                    await post(`/api/catalog/versions/${nv.id}/submit`, {});
                    reload();
                  }, 'New price sent for the owner’s approval.');
                })()}>Propose new price</button> : '—'
              )],
            ]} />
            {a.node}
            {ask.node}
            {open ? <PackageDialog x={open.x} v={open.v} onClose={() => setOpen(null)} /> : null}
          </Panel>
        </div>
      )}
    </View>
  );
}

// ── Financial forecast (owner only) ──────────────────────────────────────
function Forecast() {
  const [r, reload] = useResource<any>('/api/billing/forecast');
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="an-grid">
          <Panel title="Money in: projected and actual" support={`Projected is what was scheduled to fall due each month; actual is net cash collected (ledger). Months in ${d.timezone}; ${d.reportedMode} payments.`}>
            <PairBars caption="Money in per month" series={['Projected (scheduled)', 'Actual (collected)']}
              rows={d.months.map((m: MonthRow) => ({ label: m.current ? `${m.month} (now)` : m.month, a: m.projected_in_minor, b: m.actual_in_minor, fa: usd(m.projected_in_minor), fb: m.actual_in_minor === null ? '—' : usd(m.actual_in_minor) }))} />
          </Panel>
          <Panel title="Money out: projected and actual" support="Projected repeats monthly and yearly expenses from their own month; actual is what was recorded.">
            <PairBars caption="Money out per month" series={['Projected', 'Actual (recorded)']}
              rows={d.months.map((m: MonthRow) => ({ label: m.current ? `${m.month} (now)` : m.month, a: m.projected_out_minor, b: m.actual_out_minor, fa: usd(m.projected_out_minor), fb: m.actual_out_minor === null ? '—' : usd(m.actual_out_minor) }))} />
          </Panel>
          <Panel title="Cash-flow scenarios" wide support={<>Net cash flow over the next six months from money still owed and projected expenses. Overdue now: {usd(d.overdue_minor)}. Starting balance: <Fig f={d.startingBalance} fmt={usd} /></>}>
            {d.scenarios.map((s: any) => (
              <div key={s.key}>
                <h3>{s.label}</h3>
                {s.rows ? (
                  <Bars caption={`Running total: ${s.label}`} columns={['Month', 'Running total']} rows={s.rows.map((x: any) => ({ label: x.month, value: x.cumulative, display: usd(x.cumulative), note: `in ${usd(x.inflow)} · out ${usd(x.outflow)}` }))} />
                ) : <p className="an-empty">Not available: {s.reason}</p>}
              </div>
            ))}
          </Panel>
        </div>
      )}
    </View>
  );
}
interface MonthRow { month: string; current: boolean; projected_in_minor: number; actual_in_minor: number | null; projected_out_minor: number; actual_out_minor: number | null }
export type { PeriodValue };
