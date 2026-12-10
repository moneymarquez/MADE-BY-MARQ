import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { broker, describeDb, harness, tokenOf, type Harness, type Session } from './harness';
import { FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';
import { csvCell, toCsv } from '../../server/ops/billing';

// DEV-040: the Billing tab v1, on fixture providers only. Nothing here
// reaches Stripe, and nothing here makes a payment or a refund.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const now = () => Math.floor(Date.now() / 1000);
const JSON_ACCEPT = { accept: 'application/json' };
const EVIL = '=HYPERLINK("https://evil.example","open")';

describe('CSV cells are formula-injection safe', () => {
  it('prefixes = + - @ tab and CR text, keeps integers as numbers, quotes per RFC 4180', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe("\"'\rx\"");
    expect(csvCell(EVIL)).toBe(`"'=HYPERLINK(""https://evil.example"",""open"")"`);
    expect(csvCell('Plain, Co')).toBe('"Plain, Co"');
    expect(csvCell(-30_000)).toBe('-30000');
    expect(csvCell(null)).toBe('');
    expect(() => csvCell(1.5)).toThrow();
    expect(toCsv(['a', 'b'], [[1, 'x']])).toBe('a,b\r\n1,x\r\n');
  });
});

describeDb('Billing tab (DEV-040)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let client: Session;
  let n = 0;

  interface Deal { engagement: string; inst: string; amount: number; pi: string; checkout: string; ch: string; token: string }
  const deals: Record<string, Deal> = {};

  const send = async (id: string, type: string, object: Record<string, unknown>) => {
    const raw = JSON.stringify({ id, type, livemode: false, created: now(), data: { object } });
    const r = await h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(FIXTURE_STRIPE_SECRET, raw, now()) }, payload: raw });
    return r.json().outcome as string;
  };
  const decideAll = async (kind: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    for (const a of list.filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `decide ${kind}`);
  };

  /** A signed, one-payment deal with an issued pay link and an open checkout. */
  async function deal(tag: string, amount: number, businessName = `Billing ${tag} ${++n}`): Promise<Deal> {
    const lead = ok(await manager.post('/api/leads', { businessName, contactName: 'Pat', contactEmail: `pat-${tag}@billing.example` }), 'lead');
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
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
    const token = tokenOf(l.url);
    expect((await broker(h, 'session', { token })).body.state).toBe('payable');
    const checkout = (await h.db.query(`select checkout_ref from ops.billing_installments where id=$1`, [inst])).rows[0].checkout_ref as string;
    const d = { engagement: conv.engagementId as string, inst, amount, pi: `pi_bt_${tag}`, checkout, ch: `ch_bt_${tag}`, token };
    deals[tag] = d;
    return d;
  }
  const pay = async (d: Deal) => expect(await send(`evt_bt_pay_${d.ch}`, 'checkout.session.completed', {
    id: d.checkout, object: 'checkout.session', amount_total: d.amount, currency: 'usd', payment_intent: d.pi, payment_status: 'paid', metadata: { installment_id: d.inst } })).toBe('applied');

  const billingOf = async (s: Session) => ok(await s.get('/api/billing'), 'billing');
  const instOf = (b: any, d: Deal) => b.installments.find((i: { id: string }) => i.id === d.inst);
  const balOf = (b: any, d: Deal) => b.balances.find((x: { engagement_id: string }) => x.engagement_id === d.engagement);
  const audits = async (action: string, outcome?: string) =>
    (await h.db.query(`select actor_id, outcome, metadata, subject_id from ops.audit_events where action=$1 ${outcome ? 'and outcome=$2' : ''} order by occurred_at`, outcome ? [action, outcome] : [action])).rows;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@billing.test', 'owner');
    manager = await h.user('manager@billing.test', 'manager');
    staff = await h.user('staff@billing.test', 'staff');
    await owner.stepUp();

    // disputed: paid, partially refunded (charge + the same refund object), then disputed.
    const a = await deal('disputed', 100_000);
    await pay(a);
    expect(await send('evt_bt_ref', 'charge.refunded', { id: a.ch, object: 'charge', amount: a.amount, amount_refunded: 30_000, currency: 'usd', payment_intent: a.pi, metadata: { installment_id: a.inst } })).toBe('applied');
    expect(await send('evt_bt_ref_obj', 'refund.created', { id: 're_bt_1', object: 'refund', amount: 30_000, currency: 'usd', charge: a.ch, payment_intent: a.pi, status: 'succeeded' })).toBe('ignored_stale');
    expect(await send('evt_bt_dp', 'charge.dispute.created', { id: 'dp_bt_1', object: 'dispute', amount: a.amount, currency: 'usd', charge: a.ch, payment_intent: a.pi, status: 'needs_response', reason: 'fraudulent' })).toBe('applied');
    // paid: paid in full, nothing else.
    await pay(await deal('paid', 50_000));
    // open: not paid; the client opened the link. Its company name is a formula.
    const c = await deal('open', 40_000, EVIL);
    expect((await broker(h, 'summary', { token: c.token })).body.state).toBe('payable');
    // An unmatched money event opens a reconciliation item.
    expect(await send('evt_bt_orphan', 'charge.dispute.created', { id: 'dp_bt_orphan', object: 'dispute', amount: 777, currency: 'usd', charge: 'ch_unknown', payment_intent: 'pi_unknown', status: 'needs_response' })).toBe('needs_reconciliation');

    const clientId = (await h.db.query(`select id from ops.clients where organization_id=$1 limit 1`, [h.orgId])).rows[0].id;
    client = await h.user('client@billing.test', 'client', { clientId });
  }, 180_000);
  afterAll(async () => { await h?.close(); });

  it('balances by engagement equal the ledger sums', async () => {
    const b = await billingOf(owner);
    expect(b.mode).toBe('fixture');
    expect(b.canAct).toBe(true);
    expect(b.canExport).toBe(true);
    for (const row of b.balances) {
      const l = (await h.db.query(
        `select coalesce(sum(l.amount_minor),0)::bigint net, coalesce(sum(l.amount_minor) filter (where l.kind='payment'),0)::bigint paid
           from ops.ledger_entries l join ops.billing_installments i on i.id=l.subject_id join ops.billing_schedules s on s.id=i.schedule_id
          where s.engagement_id=$1 and l.subject_type='billing_installment'`, [row.engagement_id])).rows[0];
      expect(row.net_minor).toBe(l.net);
      expect(row.paid_minor).toBe(l.paid);
      expect(Number(row.paid_minor) + Number(row.refunded_minor) + Number(row.disputed_minor)).toBe(Number(row.net_minor));
    }
    expect(balOf(b, deals.disputed)).toMatchObject({ scheduled_minor: '100000', paid_minor: '100000', refunded_minor: '-30000', disputed_minor: '-100000', net_minor: '-30000', outstanding_minor: '0', disputed_count: 1 });
    expect(balOf(b, deals.paid)).toMatchObject({ paid_minor: '50000', net_minor: '50000', outstanding_minor: '0' });
    expect(balOf(b, deals.open)).toMatchObject({ client_name: EVIL, paid_minor: '0', net_minor: '0', outstanding_minor: '40000' });
    const total = (await h.db.query(`select sum(amount_minor)::bigint s from ops.ledger_entries where organization_id=$1 and subject_type='billing_installment'`, [h.orgId])).rows[0].s;
    expect(b.balances.reduce((s: number, x: { net_minor: string }) => s + Number(x.net_minor), 0)).toBe(Number(total));
  });

  it('installments show their state, refunds, disputes, pay link and checkout', async () => {
    const b = await billingOf(owner);
    expect(instOf(b, deals.disputed)).toMatchObject({ status: 'disputed', refunded_minor: '30000', checkout_status: 'open' });
    expect(instOf(b, deals.disputed).disputes).toEqual([expect.objectContaining({ id: 'dp_bt_1', status: 'open', amount_minor: 100_000, inquiry: false })]);
    expect(instOf(b, deals.disputed).refunds).toEqual([expect.objectContaining({ id: 're_bt_1', status: 'succeeded', amount_minor: 30_000, counted: true })]);
    expect(instOf(b, deals.paid)).toMatchObject({ status: 'paid', refunded_minor: '0', link_status: 'issued', disputes: [], refunds: [] });
    expect(instOf(b, deals.open)).toMatchObject({ status: 'open', link_status: 'opened', checkout_status: 'open' });
    // The checkout reference itself is not sent to the browser.
    expect(JSON.stringify(b)).not.toContain(deals.open.checkout);
    // History: the signed events applied to installments (owner only).
    expect(b.history.map((x: { kind: string }) => x.kind)).toEqual(expect.arrayContaining(['checkout.session.completed', 'charge.refunded', 'charge.dispute.created']));
  });

  let itemId: string;
  it('the reconciliation queue lists open items', async () => {
    const q = ok(await owner.get('/api/billing/reconciliation'));
    const it = q.items.find((x: { provider_ref: string }) => x.provider_ref === 'dp_bt_orphan');
    expect(it).toMatchObject({ kind: 'unmatched_event', status: 'open', actual_minor: '777' });
    expect(q.canResolve).toBe(true);
    itemId = it.id;
  });

  it('the owner resolves an item with a note; it is audited', async () => {
    ok(await owner.post(`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'Stripe test dispute, not a client' }), 'resolve');
    expect(ok(await owner.get('/api/billing/reconciliation')).items.some((x: { id: string }) => x.id === itemId)).toBe(false);
    expect(await audits('reconciliation.resolve', 'succeeded')).toEqual([expect.objectContaining({ actor_id: owner.membershipId, subject_id: itemId })]);
  });

  it('the owner rotates and revokes a pay link through the pay-link functions; both audited', async () => {
    const before = (await audits('pay_link.issued', 'succeeded')).length;
    const r = ok(await owner.post(`/api/billing/installments/${deals.open.inst}/pay-link/rotate`, {}), 'rotate');
    expect(r.rotated).toBe(true);
    expect((await broker(h, 'summary', { token: deals.open.token })).body.state).toBe('closed');
    expect(instOf(await billingOf(owner), deals.open).link_status).toBe('issued');
    const issued = await audits('pay_link.issued', 'succeeded');
    expect(issued.length).toBe(before + 1);
    expect(issued.at(-1)).toMatchObject({ actor_id: owner.membershipId, subject_id: deals.open.inst });
    ok(await owner.post(`/api/billing/installments/${deals.open.inst}/pay-link/revoke`, { reason: 'client asked for a new invoice date' }), 'revoke');
    expect((await broker(h, 'summary', { token: tokenOf(r.url) })).body.state).toBe('closed');
    expect(instOf(await billingOf(owner), deals.open).link_status).toBe('revoked');
    expect((await audits('pay_link.revoked', 'succeeded')).at(-1)).toMatchObject({ actor_id: owner.membershipId, subject_id: deals.open.inst });
    // A paid installment gets no new link.
    expect((await owner.post(`/api/billing/installments/${deals.paid.inst}/pay-link/rotate`, {})).status).toBe(409);
  });

  it('D-11: the manager reads balances only; actions and export are 403 and the denials are audited', async () => {
    const b = await billingOf(manager);
    expect(b).toMatchObject({ canAct: false, canExport: false, history: null });
    expect(balOf(b, deals.disputed).net_minor).toBe('-30000');
    await manager.stepUp();
    const open = (await h.db.query(`select id from ops.reconciliation_items where organization_id=$1 and status='open' limit 1`, [h.orgId])).rows[0]?.id
      ?? (await h.db.query(`insert into ops.reconciliation_items (organization_id, source, kind, dedupe_key, livemode) values ($1,'webhook','unmatched_event','bt:manual',false) returning id`, [h.orgId])).rows[0].id;
    expect((await manager.post(`/api/billing/installments/${deals.open.inst}/pay-link/rotate`, {})).status).toBe(403);
    expect((await manager.post(`/api/billing/installments/${deals.open.inst}/pay-link/revoke`, { reason: 'manager try' })).status).toBe(403);
    expect((await manager.post('/api/billing/export', { view: 'ledger' })).status).toBe(403);
    expect((await manager.post('/api/billing/export', { view: 'installments' })).status).toBe(403);
    expect((await manager.post(`/api/billing/reconciliation/items/${open}/resolve`, { note: 'manager says fine' })).status).toBe(403);
    for (const action of ['billing.pay_link.rotate', 'billing.pay_link.revoke', 'billing.export']) {
      expect((await audits(action, 'denied')).some((x) => x.actor_id === manager.membershipId)).toBe(true);
    }
    expect((await audits('billing.export', 'succeeded')).some((x) => x.actor_id === manager.membershipId)).toBe(false);
  });

  it('staff and clients get 403 everywhere in Billing', async () => {
    for (const s of [staff, client]) {
      expect((await s.get('/api/billing')).status).toBe(403);
      expect((await s.get('/api/billing/reconciliation')).status).toBe(403);
      expect((await s.post(`/api/billing/installments/${deals.open.inst}/pay-link/rotate`, {})).status).toBe(403);
      expect((await s.post(`/api/billing/installments/${deals.open.inst}/pay-link/revoke`, { reason: 'try' })).status).toBe(403);
      expect((await s.post('/api/billing/export', { view: 'ledger' })).status).toBe(403);
    }
  });

  it('CSV export: owner only, integers of minor units plus currency, formula cells escaped, audited', async () => {
    const before = (await audits('billing.export', 'succeeded')).length;
    const r = await h.app.inject({ method: 'POST', url: '/api/billing/export', headers: { cookie: owner.cookie, origin: h.cfg.publicOrigin, 'content-type': 'application/json', accept: 'text/csv' }, payload: JSON.stringify({ view: 'ledger' }) });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="billing-ledger-\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = r.body.trim().split('\r\n');
    expect(lines[0]).toBe('occurred_at,kind,amount_minor,currency,mode,client,engagement,installment,installment_status,installment_id,entry_id');
    const rows = lines.slice(1).map((l) => l.split(','));
    const ledgerCount = (await h.db.query(`select count(*)::int n from ops.ledger_entries where organization_id=$1 and subject_type='billing_installment'`, [h.orgId])).rows[0].n;
    expect(rows.length).toBe(ledgerCount);
    for (const c of rows) {
      expect(c[2]).toMatch(/^-?\d+$/); // integer minor units, never formatted or escaped
      expect(c[3]).toBe('usd');
    }
    expect(rows.map((c) => `${c[1]}:${c[2]}`)).toEqual(expect.arrayContaining(['payment:100000', 'refund:-30000', 'dispute_hold:-100000', 'payment:50000']));
    // The payments view carries the formula-named company, escaped.
    const p = ok(await owner.post('/api/billing/export', { view: 'installments' }, JSON_ACCEPT), 'export json');
    expect(p.filename).toMatch(/^billing-installments-/);
    expect(p.csv).toContain(`"'=HYPERLINK(""https://evil.example"",""open"")"`);
    expect(p.csv).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(p.csv.split('\r\n')[0]).toBe('client,engagement,installment,status,amount_minor,refunded_minor,currency,mode,due_at,paid_at,pay_link,checkout,open_disputes,installment_id');
    const after = await audits('billing.export', 'succeeded');
    expect(after.length).toBe(before + 2);
    expect(after.slice(-2).map((x) => [x.actor_id, x.metadata.view])).toEqual([[owner.membershipId, 'ledger'], [owner.membershipId, 'installments']]);
    expect(after.at(-2)!.metadata.rows).toBe(ledgerCount);
  });

  it('no amount is accepted from the browser', async () => {
    const ledgerBefore = (await h.db.query(`select count(*)::int n, sum(amount_minor)::bigint s from ops.ledger_entries`)).rows[0];
    const reqs: Array<[string, Record<string, unknown>]> = [
      [`/api/billing/installments/${deals.disputed.inst}/pay-link/rotate`, { amountMinor: 1 }],
      [`/api/billing/installments/${deals.disputed.inst}/pay-link/revoke`, { reason: 'x', amount_minor: 1 }],
      ['/api/billing/export', { view: 'ledger', amountMinor: 5 }],
      [`/api/billing/reconciliation/items/${itemId}/resolve`, { note: 'settled in cash', amountMinor: 12_345 }],
    ];
    for (const [url, body] of reqs) expect((await owner.post(url, body)).status, url).toBe(400);
    expect((await h.db.query(`select count(*)::int n, sum(amount_minor)::bigint s from ops.ledger_entries`)).rows[0]).toEqual(ledgerBefore);
    expect((await h.db.query(`select amount_minor, refunded_minor, status from ops.billing_installments where id=$1`, [deals.disputed.inst])).rows[0]).toEqual({ amount_minor: '100000', refunded_minor: '30000', status: 'disputed' });
  });

  it('no mark-paid or refund endpoint exists', async () => {
    const id = deals.open.inst;
    const urls = [
      `/api/billing/installments/${id}/mark-paid`, `/api/billing/installments/${id}/mark_paid`, `/api/billing/installments/${id}/paid`, `/api/billing/installments/${id}/pay`,
      `/api/billing/installments/${id}/refund`, `/api/billing/installments/${id}/refunds`, '/api/billing/refunds', '/api/billing/refund', '/api/billing/mark-paid', '/api/billing/payments',
      `/api/installments/${id}/mark-paid`, `/api/installments/${id}/refund`, `/api/installments/${id}/paid`, `/api/billing/disputes/dp_bt_1/close`,
    ];
    for (const u of urls) expect((await owner.post(u, { amountMinor: 40_000 })).status, u).toBe(404);
    expect((await owner.patch(`/api/billing/installments/${id}`, { status: 'paid' })).status).toBe(404);
    expect((await h.db.query(`select status from ops.billing_installments where id=$1`, [id])).rows[0].status).toBe('open');
  });

  it('per-organization isolation', async () => {
    const other = await h.user('owner@other-billing.example', 'owner', { orgId: h.org2Id });
    await other.stepUp();
    const b = await billingOf(other);
    expect(b.balances).toEqual([]);
    expect(b.installments).toEqual([]);
    expect(b.history).toEqual([]);
    expect((await other.post(`/api/billing/installments/${deals.open.inst}/pay-link/rotate`, {})).status).toBe(404);
    expect((await other.post(`/api/billing/installments/${deals.paid.inst}/pay-link/revoke`, { reason: 'not mine' })).status).toBe(404);
    const csv = ok(await other.post('/api/billing/export', { view: 'ledger' }, JSON_ACCEPT)).csv as string;
    expect(csv.trim().split('\r\n')).toHaveLength(1);
    expect(instOf(await billingOf(owner), deals.paid).link_status).toBe('issued');
  });
});
