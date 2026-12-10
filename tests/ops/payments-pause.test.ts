import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, testConfig, tokenOf, type Harness, type Session } from './harness';
import { FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';

// Issue #17 (DEV-012): the payments pause switch, webhooks while payments
// are off, and the /readyz payments banner. Fixture providers only.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('payments pause (issue #17)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let inst: Array<{ id: string; sequence: number; amount_minor: string }>;

  const sendStripe = (obj: Record<string, unknown>, secret = FIXTURE_STRIPE_SECRET) => {
    const raw = JSON.stringify(obj);
    return h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(secret, raw, Math.floor(Date.now() / 1000)) }, payload: raw });
  };
  const installment = async (id: string) => (await h.db.query(`select status, checkout_ref from ops.billing_installments where id=$1`, [id])).rows[0] as { status: string; checkout_ref: string | null };
  const paidEvent = async (i: { id: string; amount_minor: string }, evtId: string) => ({
    id: evtId, type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000),
    data: { object: { id: (await installment(i.id)).checkout_ref, amount_total: Number(i.amount_minor), currency: 'usd', payment_intent: `pi_${evtId}`, metadata: { installment_id: i.id } } },
  });
  const decideAll = async (kind: string) => {
    await owner.stepUp();
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    for (const a of list.filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `decide ${kind}`);
  };
  const readyz = async () => (await h.app.inject({ method: 'GET', url: '/readyz' })).json();

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    const lead = ok(await manager.post('/api/leads', { businessName: 'Pause Co', contactName: 'Pia', contactEmail: 'pia@pause.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposals`, { currency: 'USD', scope: 'Rebuild', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 200_000 }], paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Final', percent: 50, dueDays: 30 }] }), 'proposal');
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit');
    await decideAll('proposal');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId }), 'accept');
    const a = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }), 'agreement');
    await decideAll('agreement_send');
    await h.work();
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: a.id }));
    inst = (await h.db.query(`select i.id, i.sequence, i.amount_minor from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1 order by i.sequence`, [conv.engagementId])).rows;
  });
  afterAll(async () => {
    h.cfg.pay.paused = false;
    h.cfg.flags.payments = true;
    await h?.close();
  });

  it('config: OPS_PAYMENTS_PAUSE is off by default, on when set, and shows in the run manifest', async () => {
    expect(testConfig().pay.paused).toBe(false);
    expect(testConfig({ OPS_PAYMENTS_PAUSE: '1' }).pay.paused).toBe(true);
    const r = await readyz();
    expect(r.manifest.payments_paused).toBe(false);
    expect(r.payments).toEqual({ enabled: true, paused: false, mode: 'fixture', live_approval_ref: 'unset' });
    expect(r.banner).toBe('Fixture payments (no provider)');
  });

  it('pausing blocks new pay links and checkouts, but a paid webhook is still applied', async () => {
    // Before the pause: a link and an open checkout exist for payment 1.
    const l = ok(await manager.post(`/api/installments/${inst[0].id}/pay-link`, {}), 'link');
    const token = tokenOf(l.url);
    expect((await broker(h, 'session', { token })).body.state).toBe('payable');
    expect((await installment(inst[0].id)).checkout_ref).toBeTruthy();

    h.cfg.pay.paused = true;
    try {
      const r = await readyz();
      expect(r.payments.paused).toBe(true);
      expect(r.banner).toBe('Fixture payments (no provider) · PAUSED: no new pay links or checkouts; webhooks still applied');

      // No new link (staff route), and the pay page shows "unavailable".
      const refused = await manager.post(`/api/installments/${inst[0].id}/pay-link`, {});
      expect(refused.status).toBe(503);
      expect(refused.body.code).toBe('payments_paused');
      expect((await broker(h, 'summary', { token })).body).toEqual({ state: 'unavailable' });
      expect((await broker(h, 'session', { token })).body).toEqual({ state: 'unavailable' });
      const refusedAudit = (await h.db.query(`select count(*)::int n from ops.audit_events where action='pay_link.issued' and subject_id=$1`, [inst[0].id])).rows[0].n;
      expect(refusedAudit).toBe(1); // only the pre-pause link

      // The client had already paid at Stripe: the webhook is applied.
      const res = await sendStripe(await paidEvent(inst[0], 'evt_paused_paid'));
      expect(res.statusCode).toBe(200);
      expect(res.json().outcome).toBe('applied');
      expect((await installment(inst[0].id)).status).toBe('paid');
      expect((await installment(inst[1].id)).status).toBe('open');
      // A paid installment still says paid while paused.
      expect((await broker(h, 'summary', { token })).body.state).toBe('paid');
    } finally {
      h.cfg.pay.paused = false;
    }
    // Resumed: payment 2 can be linked again.
    ok(await manager.post(`/api/installments/${inst[1].id}/pay-link`, {}), 'link after resume');
  });

  it('payments switched off: a verified webhook is stored as rejected and answered 200 (never 503); nothing is applied', async () => {
    h.cfg.flags.payments = false;
    try {
      expect((await readyz()).banner).toBe('Payments off');
      const ev = await paidEvent(inst[1], 'evt_while_off');
      const res = await sendStripe(ev);
      expect(res.statusCode).toBe(200);
      expect(res.json().outcome).toBe('rejected');
      const rec = (await h.db.query(`select outcome, outcome_reason from ops.provider_receipts where external_id='evt_while_off'`)).rows;
      expect(rec).toEqual([{ outcome: 'rejected', outcome_reason: 'payments_disabled' }]);
      expect((await installment(inst[1].id)).status).toBe('open');
      // Redelivery is a duplicate, not a second receipt.
      expect((await sendStripe(ev)).json().outcome).toBe('ignored_duplicate');
      // A forged signature is still refused outright.
      expect((await sendStripe(ev, 'whsec_wrong')).statusCode).toBe(400);
    } finally {
      h.cfg.flags.payments = true;
    }
  });
});
