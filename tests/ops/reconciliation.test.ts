import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { broker, describeDb, harness, tokenOf, type Harness, type Session } from './harness';
import { buildProviders, FIXTURE_STRIPE_ACCOUNT, FIXTURE_STRIPE_SECRET, signStripeLike, type ProviderCharge } from '../../server/ops/providers';
import { loadOpsConfig } from '../../server/ops/config';
import { runOnce } from '../../server/ops/outbox';
import { handlers } from '../../server/ops/jobs';
import { enqueueReconciliation, providerNet } from '../../server/ops/reconciliation';
import { migrate, rollbackTo } from '../../server/ops/db';

// DEV-013 (FG-079): disputes, partial refunds, async payments and
// reconciliation, on fixture providers only. Nothing here reaches Stripe,
// and nothing here issues a payment or a refund.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const now = () => Math.floor(Date.now() / 1000);

describeDb('reconciliation, disputes and partial refunds (DEV-013)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let n = 0;

  interface Deal { inst: string; amount: number; pi: string; checkout: string; ch: string }
  const deals: Record<string, Deal> = {};

  const sendRaw = (raw: string, sig?: string) =>
    h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': sig ?? signStripeLike(FIXTURE_STRIPE_SECRET, raw, now()) }, payload: raw });
  const send = async (id: string, type: string, object: Record<string, unknown>) =>
    (await sendRaw(JSON.stringify({ id, type, livemode: false, created: now(), data: { object } }))).json().outcome as string;

  const decideAll = async (kind: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    for (const a of list.filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `decide ${kind}`);
  };
  const instRow = async (id: string) => (await h.db.query(`select status, refunded_minor::int refunded, checkout_ref, last_reason from ops.billing_installments where id=$1`, [id])).rows[0] as { status: string; refunded: number; checkout_ref: string | null; last_reason: string | null };
  const ledgerOf = async (id: string) => (await h.db.query(`select kind, amount_minor::int amt from ops.ledger_entries where subject_id=$1 order by occurred_at, kind`, [id])).rows as Array<{ kind: string; amt: number }>;
  const sum = (rows: Array<{ amt: number }>) => rows.reduce((s, r) => s + r.amt, 0);

  /** A signed, one-payment deal with an open Checkout Session. */
  async function deal(tag: string, amount: number): Promise<Deal> {
    n++;
    const lead = ok(await manager.post('/api/leads', { businessName: `Recon ${tag} ${n}`, contactName: 'Pat', contactEmail: `pat${n}@recon.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposals`, { currency: 'USD', scope: 'Work', lineItems: [{ description: 'Work', quantity: 1, unitMinor: amount }], paymentPlan: [{ label: 'Full', percent: 100, dueDays: 0 }] }), 'proposal');
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit');
    await decideAll('proposal');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId }), 'accept');
    const a = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }), 'agreement');
    await decideAll('agreement_send');
    await h.work();
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: a.id }), 'sign');
    const inst = (await h.db.query(`select i.id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [conv.engagementId])).rows[0].id as string;
    const l = ok(await manager.post(`/api/installments/${inst}/pay-link`, {}), 'pay-link');
    expect((await broker(h, 'session', { token: tokenOf(l.url) })).body.state).toBe('payable');
    const d = { inst, amount, pi: `pi_${tag}`, checkout: (await instRow(inst)).checkout_ref!, ch: `ch_${tag}` };
    deals[tag] = d;
    return d;
  }
  const session = (d: Deal, over: Record<string, unknown> = {}) => ({ id: d.checkout, object: 'checkout.session', amount_total: d.amount, currency: 'usd', payment_intent: d.pi, payment_status: 'paid', metadata: { installment_id: d.inst }, ...over });
  const pay = async (d: Deal) => expect(await send(`evt_pay_${d.ch}`, 'checkout.session.completed', session(d))).toBe('applied');
  const charge = (d: Deal, amountRefunded: number) => ({ id: d.ch, object: 'charge', amount: d.amount, amount_refunded: amountRefunded, refunded: amountRefunded >= d.amount, currency: 'usd', payment_intent: d.pi, metadata: { installment_id: d.inst } });
  const dispute = (d: Deal, id: string, status: string) => ({ id, object: 'dispute', amount: d.amount, currency: 'usd', charge: d.ch, payment_intent: d.pi, status, reason: 'fraudulent' });
  const refund = (d: Deal, id: string, amount: number, status = 'succeeded') => ({ id, object: 'refund', amount, currency: 'usd', charge: d.ch, payment_intent: d.pi, status });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    // One step-up for the whole file (valid OPS_STEP_UP_MINUTES); verify is rate limited.
    await owner.stepUp();
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  it('OPS_FLAG_RECONCILIATION and OPS_FLAG_PAYMENTS are off by default', async () => {
    expect(h.cfg.flags.reconciliation).toBe(false);
    const base = loadOpsConfig({ OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32) });
    expect(base.flags.reconciliation).toBe(false);
    expect(base.flags.payments).toBe(false);
  });

  it('dispute created → hold; won → hold released; replayed event writes nothing twice', async () => {
    const d = await deal('won', 100_000);
    await pay(d);
    expect(await send('evt_dp_won_c', 'charge.dispute.created', dispute(d, 'dp_won', 'needs_response'))).toBe('applied');
    expect(await send('evt_dp_won_c', 'charge.dispute.created', dispute(d, 'dp_won', 'needs_response'))).toBe('ignored_duplicate');
    expect(await send('evt_dp_won_c2', 'charge.dispute.created', dispute(d, 'dp_won', 'needs_response'))).toBe('ignored_duplicate');
    expect((await instRow(d.inst)).status).toBe('disputed');
    expect(await ledgerOf(d.inst)).toEqual([{ kind: 'payment', amt: 100_000 }, { kind: 'dispute_hold', amt: -100_000 }]);
    expect(await send('evt_dp_won_x', 'charge.dispute.closed', dispute(d, 'dp_won', 'won'))).toBe('applied');
    expect(await send('evt_dp_won_x', 'charge.dispute.closed', dispute(d, 'dp_won', 'won'))).toBe('ignored_duplicate');
    const l = await ledgerOf(d.inst);
    expect(l.map((x) => x.kind).sort()).toEqual(['dispute_hold', 'dispute_release', 'payment']);
    expect(sum(l)).toBe(100_000);
    expect(await instRow(d.inst)).toMatchObject({ status: 'paid', last_reason: 'dispute won at provider (hold released)' });
    const disp = (await h.db.query(`select status, inquiry from ops.billing_disputes where external_id='dp_won'`)).rows[0];
    expect(disp).toEqual({ status: 'won', inquiry: false });
  });

  it('dispute lost → hold released and the final debit written', async () => {
    const d = await deal('lost', 80_000);
    await pay(d);
    expect(await send('evt_dp_lost_c', 'charge.dispute.created', dispute(d, 'dp_lost', 'needs_response'))).toBe('applied');
    expect(await send('evt_dp_lost_x', 'charge.dispute.closed', dispute(d, 'dp_lost', 'lost'))).toBe('applied');
    const l = await ledgerOf(d.inst);
    expect(l.map((x) => `${x.kind}:${x.amt}`).sort()).toEqual(['dispute:-80000', 'dispute_hold:-80000', 'dispute_release:80000', 'payment:80000']);
    expect(sum(l)).toBe(0);
    expect(await instRow(d.inst)).toMatchObject({ status: 'disputed', last_reason: 'dispute lost at provider (final debit)' });
  });

  it('out of order: closed before created keeps the hold logic right (won and lost)', async () => {
    const w = await deal('ooo_won', 50_000);
    await pay(w);
    expect(await send('evt_ooo_w_x', 'charge.dispute.closed', dispute(w, 'dp_ooo_w', 'won'))).toBe('applied');
    expect(await send('evt_ooo_w_c', 'charge.dispute.created', dispute(w, 'dp_ooo_w', 'needs_response'))).toBe('ignored_stale');
    expect(sum(await ledgerOf(w.inst))).toBe(50_000);
    expect((await ledgerOf(w.inst)).filter((x) => x.kind === 'dispute_hold').length).toBe(1);
    expect((await instRow(w.inst)).status).toBe('paid');

    const lo = await deal('ooo_lost', 40_000);
    await pay(lo);
    expect(await send('evt_ooo_l_x', 'charge.dispute.closed', dispute(lo, 'dp_ooo_l', 'lost'))).toBe('applied');
    expect(await send('evt_ooo_l_c', 'charge.dispute.created', dispute(lo, 'dp_ooo_l', 'needs_response'))).toBe('ignored_stale');
    expect(sum(await ledgerOf(lo.inst))).toBe(0);
    expect((await instRow(lo.inst)).status).toBe('disputed');
  });

  it('an inquiry (warning_*) moves no money', async () => {
    const d = await deal('inquiry', 30_000);
    await pay(d);
    expect(await send('evt_inq_c', 'charge.dispute.created', dispute(d, 'dp_inq', 'warning_needs_response'))).toBe('applied');
    expect(await send('evt_inq_x', 'charge.dispute.closed', dispute(d, 'dp_inq', 'warning_closed'))).toBe('applied');
    expect(await ledgerOf(d.inst)).toEqual([{ kind: 'payment', amt: 30_000 }]);
    expect((await instRow(d.inst)).status).toBe('paid');
  });

  it('partial refund sets refunded_minor and keeps the installment paid; refund.* and charge.refunded never double count', async () => {
    const d = await deal('partial', 100_000);
    await pay(d);
    expect(await send('evt_pr_1', 'charge.refunded', charge(d, 30_000))).toBe('applied');
    expect(await instRow(d.inst)).toMatchObject({ status: 'paid', refunded: 30_000 });
    // The same refund announced as a refund object: already counted.
    expect(await send('evt_pr_r1', 'refund.created', refund(d, 're_p1', 30_000))).toBe('ignored_stale');
    // A second partial refund arrives as refund.created first, then the charge.
    expect(await send('evt_pr_r2', 'refund.created', refund(d, 're_p2', 20_000))).toBe('applied');
    expect(await send('evt_pr_2', 'charge.refunded', charge(d, 50_000))).toBe('ignored_stale');
    // A late, older charge.refunded never lowers the total; a replay is ignored.
    expect(await send('evt_pr_old', 'charge.refunded', charge(d, 30_000))).toBe('ignored_stale');
    expect(await send('evt_pr_r2', 'refund.created', refund(d, 're_p2', 20_000))).toBe('ignored_duplicate');
    expect(await instRow(d.inst)).toMatchObject({ status: 'paid', refunded: 50_000, last_reason: 'partially refunded at provider (50000 of 100000)' });
    expect(await ledgerOf(d.inst)).toEqual([{ kind: 'payment', amt: 100_000 }, { kind: 'refund', amt: -30_000 }, { kind: 'refund', amt: -20_000 }]);
    // A refund that fails after it counted is reversed by a new entry.
    expect(await send('evt_pr_f2', 'refund.failed', refund(d, 're_p2', 20_000, 'failed'))).toBe('applied');
    expect(await instRow(d.inst)).toMatchObject({ status: 'paid', refunded: 30_000 });
    expect(sum(await ledgerOf(d.inst))).toBe(70_000);
  });

  it('full refund marks the installment refunded', async () => {
    const d = await deal('full', 60_000);
    await pay(d);
    expect(await send('evt_fr_r', 'refund.created', refund(d, 're_f1', 60_000))).toBe('applied');
    expect(await send('evt_fr_c', 'charge.refunded', charge(d, 60_000))).toBe('ignored_stale');
    expect(await instRow(d.inst)).toMatchObject({ status: 'refunded', refunded: 60_000, last_reason: 'refunded in full at provider' });
    expect(await ledgerOf(d.inst)).toEqual([{ kind: 'payment', amt: 60_000 }, { kind: 'refund', amt: -60_000 }]);
  });

  it('async payment: completed unpaid stays open (processing), then async_payment_succeeded pays it once', async () => {
    const d = await deal('async_ok', 70_000);
    expect(await send('evt_as_c', 'checkout.session.completed', session(d, { payment_status: 'unpaid' }))).toBe('applied');
    expect(await instRow(d.inst)).toMatchObject({ status: 'open', last_reason: 'payment processing (async method)' });
    expect(await ledgerOf(d.inst)).toEqual([]);
    const tok = tokenOf(ok(await manager.post(`/api/installments/${d.inst}/pay-link`, {})).url);
    h.providers.state.checkouts.get(d.checkout)!.status = 'complete';
    expect((await broker(h, 'session', { token: tok })).body.state).toBe('processing');
    expect(await send('evt_as_ok', 'checkout.session.async_payment_succeeded', session(d))).toBe('applied');
    expect(await send('evt_as_ok2', 'checkout.session.async_payment_succeeded', session(d))).toBe('ignored_duplicate');
    expect((await instRow(d.inst)).status).toBe('paid');
    expect(await ledgerOf(d.inst)).toEqual([{ kind: 'payment', amt: 70_000 }]);
  });

  it('async payment failure marks the installment failed and payable again; no ledger entry', async () => {
    const d = await deal('async_fail', 20_000);
    expect(await send('evt_af_c', 'checkout.session.completed', session(d, { payment_status: 'unpaid' }))).toBe('applied');
    expect(await send('evt_af_f', 'checkout.session.async_payment_failed', session(d, { payment_status: 'unpaid' }))).toBe('applied');
    expect(await instRow(d.inst)).toMatchObject({ status: 'failed', checkout_ref: null, last_reason: 'async payment failed' });
    expect(await ledgerOf(d.inst)).toEqual([]);
  });

  it('webhooks are signature-verified: a bad signature is refused and stores nothing', async () => {
    const raw = JSON.stringify({ id: 'evt_forged', type: 'charge.refunded', livemode: false, created: now(), data: { object: charge(deals.won, 100_000) } });
    expect((await sendRaw(raw, signStripeLike('whsec_attacker', raw, now()))).statusCode).toBe(400);
    expect((await sendRaw(raw, 'garbage')).statusCode).toBe(400);
    expect((await h.db.query(`select count(*)::int n from ops.provider_receipts where external_id='evt_forged'`)).rows[0].n).toBe(0);
    expect((await instRow(deals.won.inst)).refunded).toBe(0);
  });

  it('unmatched money events open a reconciliation item', async () => {
    expect(await send('evt_orphan', 'charge.dispute.created', { id: 'dp_orphan', object: 'dispute', amount: 999, currency: 'usd', charge: 'ch_unknown', payment_intent: 'pi_unknown', status: 'needs_response' })).toBe('needs_reconciliation');
    const it = (await h.db.query(`select kind, source, provider_ref from ops.reconciliation_items where dedupe_key='event:evt_orphan'`)).rows[0];
    expect(it).toEqual({ kind: 'unmatched_event', source: 'webhook', provider_ref: 'dp_orphan' });
  });

  /** The fixture month at Stripe: one charge per paid deal, with Stripe's
   *  view of its refunds and disputes. */
  function stripeMonth(): ProviderCharge[] {
    const c = (d: Deal, refunded: number, status: ProviderCharge['status'] = 'succeeded'): ProviderCharge =>
      ({ id: d.ch, paymentIntent: d.pi, installmentId: d.inst, amount: d.amount, amountRefunded: refunded, currency: 'usd', livemode: false, status, created: now() });
    return [c(deals.won, 0), c(deals.lost, 0), c(deals.ooo_won, 0), c(deals.ooo_lost, 0), c(deals.inquiry, 0), c(deals.partial, 30_000), c(deals.full, 60_000), c(deals.async_ok, 0), c(deals.async_fail, 0, 'failed')];
  }
  const month = () => {
    const d = new Date();
    return { from: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(), to: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString() };
  };

  it('ledger sum equals Stripe for the fixture month; a clean run opens no items', async () => {
    h.providers.state.charges = stripeMonth();
    h.providers.state.disputes = [
      { id: 'dp_won', charge: deals.won.ch, paymentIntent: deals.won.pi, amount: 100_000, currency: 'usd', livemode: false, status: 'won', created: now() },
      { id: 'dp_lost', charge: deals.lost.ch, paymentIntent: deals.lost.pi, amount: 80_000, currency: 'usd', livemode: false, status: 'lost', created: now() },
      { id: 'dp_ooo_w', charge: deals.ooo_won.ch, paymentIntent: deals.ooo_won.pi, amount: 50_000, currency: 'usd', livemode: false, status: 'won', created: now() },
      { id: 'dp_ooo_l', charge: deals.ooo_lost.ch, paymentIntent: deals.ooo_lost.pi, amount: 40_000, currency: 'usd', livemode: false, status: 'lost', created: now() },
      { id: 'dp_inq', charge: deals.inquiry.ch, paymentIntent: deals.inquiry.pi, amount: 30_000, currency: 'usd', livemode: false, status: 'warning_closed', created: now() },
    ];
    const expected = h.providers.state.charges.reduce((s, ch) => s + providerNet(ch, h.providers.state.disputes), 0);
    // won 100k + lost 0 + ooo_won 50k + ooo_lost 0 + inquiry 30k + partial 70k + full 0 + async 70k
    expect(expected).toBe(320_000);
    const ledger = (await h.db.query(`select sum(amount_minor)::int s from ops.ledger_entries where organization_id=$1 and subject_type='billing_installment'`, [h.orgId])).rows[0].s;
    expect(ledger).toBe(expected);
    const before = (await h.db.query(`select count(*)::int n from ops.reconciliation_items`)).rows[0].n;
    const r = ok(await owner.post('/api/billing/reconciliation/run', month()), 'run');
    expect(r).toMatchObject({ balanced: true, providerTotals: { usd: 320_000 }, ledgerTotals: { usd: 320_000 }, itemsOpened: 0, chargesSeen: 9 });
    expect((await h.db.query(`select count(*)::int n from ops.reconciliation_items`)).rows[0].n).toBe(before);
    // Read-only: the run created no checkout, refund or ledger entry.
    expect((await h.db.query(`select sum(amount_minor)::int s from ops.ledger_entries where organization_id=$1 and subject_type='billing_installment'`, [h.orgId])).rows[0].s).toBe(320_000);
  });

  let itemId: string;
  it('mismatches open items once: unmatched charge, refund mismatch, amount mismatch', async () => {
    const extra: ProviderCharge = { id: 'ch_stranger', paymentIntent: 'pi_stranger', installmentId: null, amount: 12_345, currency: 'usd', amountRefunded: 0, livemode: false, status: 'succeeded', created: now() };
    const live: ProviderCharge = { ...extra, id: 'ch_live', livemode: true };
    h.providers.state.charges = stripeMonth().map((c) => (c.id === deals.async_ok.ch ? { ...c, amountRefunded: 5_000 } : c)).concat(extra, live);
    const r = ok(await owner.post('/api/billing/reconciliation/run', month()), 'run');
    expect(r.balanced).toBe(false);
    expect(r.itemsOpened).toBe(3);
    const kinds = (await h.db.query(`select kind, provider_ref, expected_minor::int e, actual_minor::int a from ops.reconciliation_items where run_id=$1 order by kind`, [r.runId])).rows;
    expect(kinds).toEqual([
      { kind: 'amount_mismatch', provider_ref: deals.async_ok.ch, e: 65_000, a: 70_000 },
      { kind: 'refund_mismatch', provider_ref: deals.async_ok.ch, e: 5_000, a: 0 },
      { kind: 'unmatched_provider_charge', provider_ref: 'ch_stranger', e: 12_345, a: 0 },
    ]);
    // Running again does not queue the same mismatch twice.
    const again = ok(await owner.post('/api/billing/reconciliation/run', month()), 'run again');
    expect(again.itemsOpened).toBe(0);
    itemId = kinds.length ? (await h.db.query(`select id from ops.reconciliation_items where run_id=$1 and kind='unmatched_provider_charge'`, [r.runId])).rows[0].id : '';
  });

  it('D-11: manager can view the queue but not resolve or run; staff and clients get 403', async () => {
    const q = ok(await manager.get('/api/billing/reconciliation'));
    expect(q.items.some((x: { id: string }) => x.id === itemId)).toBe(true);
    expect(q.canResolve).toBe(false);
    expect(q.runs.length).toBeGreaterThan(0);
    await manager.stepUp();
    expect((await manager.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'looks fine to me' })).status).toBe(403);
    expect((await manager.post('/api/billing/reconciliation/run', month())).status).toBe(403);
    expect((await staff.get('/api/billing/reconciliation')).status).toBe(403);
    expect((await staff.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'looks fine to me' })).status).toBe(403);
    expect((await staff.post('/api/billing/reconciliation/run', month())).status).toBe(403);
    const clientId = (await h.db.query(`select id from ops.clients where organization_id=$1 limit 1`, [h.orgId])).rows[0].id;
    const client = await h.user('client@recon.example', 'client', { clientId });
    expect((await client.get('/api/billing/reconciliation')).status).toBe(403);
    expect((await client.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'looks fine to me' })).status).toBe(403);
    const denials = (await h.db.query(`select count(*)::int n from ops.audit_events where action='reconciliation.resolve' and outcome='denied'`)).rows[0].n;
    expect(denials).toBeGreaterThanOrEqual(2);
    expect((await h.db.query(`select status from ops.reconciliation_items where id=$1`, [itemId])).rows[0].status).toBe('open');
  });

  it('no amount is taken from the request: extra fields are refused', async () => {
    expect((await owner.post('/api/billing/reconciliation/run', { ...month(), amount: 1 })).status).toBe(400);
    expect((await owner.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'paid in cash', amountMinor: 12_345 })).status).toBe(400);
    // And there is no route that marks paid or refunds.
    expect((await owner.post(`/api/installments/${deals.async_fail.inst}/mark-paid`, {})).status).toBe(404);
    expect((await owner.post(`/api/installments/${deals.won.inst}/refund`, {})).status).toBe(404);
  });

  it('owner resolves with a note (step-up, audited, once)', async () => {
    const fresh = await h.user('owner2@example.test', 'owner');
    // Sign-in counts as a step-up; make this session's step-up stale.
    await h.db.query(`update ops.sessions set stepped_up_at = now() - interval '1 day' where user_id=$1`, [fresh.userId]);
    expect((await fresh.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'Stripe test charge, not a client' })).status).toBe(401);
    expect((await owner.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'no' })).status).toBe(400);
    ok(await owner.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'Stripe test charge, not a client' }), 'resolve');
    expect((await owner.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'again and again' })).status).toBe(409);
    const row = (await h.db.query(`select status, resolution_note, resolved_by from ops.reconciliation_items where id=$1`, [itemId])).rows[0];
    expect(row).toEqual({ status: 'resolved', resolution_note: 'Stripe test charge, not a client', resolved_by: owner.membershipId });
    const a = (await h.db.query(`select outcome, actor_id from ops.audit_events where action='reconciliation.resolve' and subject_id=$1`, [itemId])).rows;
    expect(a).toEqual([{ outcome: 'succeeded', actor_id: owner.membershipId }]);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='reconciliation.run' and outcome='succeeded'`)).rows[0].n).toBeGreaterThanOrEqual(3);
    // The resolved mismatch can open again if a later run still sees it.
    expect(ok(await manager.get('/api/billing/reconciliation?status=resolved')).items.map((x: { id: string }) => x.id)).toEqual([itemId]);
  });

  it('per-organization isolation', async () => {
    const other = await h.user('owner@other.example', 'owner', { orgId: h.org2Id });
    await other.stepUp();
    expect(ok(await other.get('/api/billing/reconciliation?status=all')).items).toEqual([]);
    const open = (await h.db.query(`select id from ops.reconciliation_items where organization_id=$1 and status='open' limit 1`, [h.orgId])).rows[0].id;
    expect((await other.post(`/api/billing/reconciliation/items/${open}/resolve`, { note: 'not my organization' })).status).toBe(404);
    expect((await h.db.query(`select status from ops.reconciliation_items where id=$1`, [open])).rows[0].status).toBe('open');
  });

  it('the job runs only with OPS_FLAG_RECONCILIATION on, through the existing outbox runner', async () => {
    const cfgOn = { ...h.cfg, flags: { ...h.cfg.flags, reconciliation: true } };
    await enqueueReconciliation(h.db, h.cfg); // flag off: nothing queued
    expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs where kind='billing.reconcile'`)).rows[0].n).toBe(0);
    await enqueueReconciliation(h.db, cfgOn);
    await enqueueReconciliation(h.db, cfgOn); // same UTC day: one job
    expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs where kind='billing.reconcile'`)).rows[0].n).toBe(1);
    // Turned off after queueing: the job does nothing.
    const runs = async () => (await h.db.query(`select count(*)::int n from ops.reconciliation_runs where trigger='job'`)).rows[0].n;
    await runOnce(h.db, handlers(h.cfg, h.providers), 'w-off', 10);
    expect(await runs()).toBe(0);
    await h.db.query(`insert into ops.outbox_jobs (organization_id, kind, dedupe_key, payload, correlation_id) values ($1,'billing.reconcile','billing.reconcile:manual','{}','t')`, [h.orgId]);
    await runOnce(h.db, handlers(cfgOn, h.providers), 'w-on', 10);
    expect(await runs()).toBe(1);
  });

  it('the ledger is append-only', async () => {
    const id = (await h.db.query(`select id from ops.ledger_entries limit 1`)).rows[0].id;
    await expect(h.db.query(`update ops.ledger_entries set amount_minor=0 where id=$1`, [id])).rejects.toThrow(/append-only/);
    await expect(h.db.query(`delete from ops.ledger_entries where id=$1`, [id])).rejects.toThrow(/append-only/);
    await expect(h.db.query(`truncate ops.ledger_entries`)).rejects.toThrow(/append-only/);
  });

  it('migration 0022 rolls back and re-applies', async () => {
    expect(await rollbackTo(h.db, '0014_scheduling')).toContain('0022_reconciliation');
    const t = (await h.db.query(`select to_regclass('ops.reconciliation_items') a, to_regclass('ops.billing_disputes') b`)).rows[0];
    expect(t).toEqual({ a: null, b: null });
    expect((await h.db.query(`select count(*)::int n from ops.ledger_entries where kind in ('dispute_hold','dispute_release')`)).rows[0].n).toBe(0);
    expect(await migrate(h.db)).toContain('0022_reconciliation');
    expect((await h.db.query(`select refunded_minor from ops.billing_installments limit 1`)).rows[0].refunded_minor).toBe('0');
  });
});

describe('Stripe adapter: reconciliation list calls are read-only', () => {
  it('GETs charges and disputes with pagination, never POSTs', async () => {
    const cfg = loadOpsConfig({
      OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32), OPS_PROVIDER_MODE: 'sandbox',
      OPS_FLAG_PAYMENTS: 'true', OPS_STRIPE_MODE: 'test', OPS_STRIPE_SECRET_KEY: 'rk_test_fixture', OPS_STRIPE_WEBHOOK_SECRET: 'whsec_fixture', OPS_STRIPE_ACCOUNT_ID: FIXTURE_STRIPE_ACCOUNT, OPS_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
      OPS_SITE_ORIGIN: 'https://site.example',
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const pages = [
      { data: [{ id: 'ch_1', payment_intent: 'pi_1', metadata: { installment_id: 'i1' }, amount: 100, amount_refunded: 10, currency: 'usd', livemode: false, status: 'succeeded', created: 1 }], has_more: true },
      { data: [{ id: 'ch_2', payment_intent: null, amount: 50, amount_refunded: 0, currency: 'usd', livemode: false, status: 'failed', created: 2 }], has_more: false },
      { data: [{ id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 90, currency: 'usd', livemode: false, status: 'under_review', created: 3 }], has_more: false },
    ];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(pages.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const pay = buildProviders(cfg, f).payments;
    const w = { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z') };
    const charges = await pay.listCharges(w);
    expect(charges.map((c) => [c.id, c.installmentId, c.status, c.amountRefunded])).toEqual([['ch_1', 'i1', 'succeeded', 10], ['ch_2', null, 'failed', 0]]);
    expect((await pay.listDisputes(w)).map((d) => d.status)).toEqual(['under_review']);
    expect(calls.every((c) => c.init.method === 'GET' && !c.init.body)).toBe(true);
    expect(calls[0].url).toContain('https://api.stripe.com/v1/charges?');
    expect(calls[0].url).toContain(`created%5Bgte%5D=${Date.parse('2026-11-01T00:00:00Z') / 1000}`);
    expect(calls[1].url).toContain('starting_after=ch_1');
    expect(calls[2].url).toContain('https://api.stripe.com/v1/disputes?');
  });
});
