import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, tokenOf, PAY_BROKER_SECRET, SITE_ORIGIN, type Harness, type Session } from './harness';
import { FIXTURE_STRIPE_PUBLISHABLE_KEY, FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';

// Issue #14 (DEV-010): pay links and the on-demand Checkout Session, on
// fixture providers. Nothing here reaches the network.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('pay links (issue #14)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientId: string;
  let engagementId: string;
  let agreementId: string;
  let inst: Array<{ id: string; sequence: number; amount_minor: string; status: string }>;

  const sendStripe = (obj: Record<string, unknown>) => {
    const raw = JSON.stringify(obj);
    return h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(FIXTURE_STRIPE_SECRET, raw, Math.floor(Date.now() / 1000)) }, payload: raw });
  };
  const row = async (id: string) => (await h.db.query(`select status, checkout_ref, checkout_attempt, checkout_expires_at from ops.billing_installments where id=$1`, [id])).rows[0] as { status: string; checkout_ref: string | null; checkout_attempt: number; checkout_expires_at: Date | null };
  const paidByWebhook = async (id: string, evtId: string) => {
    const r = await row(id);
    const amount = Number(inst.find((i) => i.id === id)!.amount_minor);
    return (await sendStripe({ id: evtId, type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: r.checkout_ref, amount_total: amount, currency: 'usd', payment_intent: `pi_${evtId}`, metadata: { installment_id: id } } } })).json();
  };
  const decideAll = async (kind: string) => {
    await owner.stepUp();
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    for (const a of list.filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `decide ${kind}`);
  };
  const link = async (installmentId: string, as: Session = owner) => ok(await as.post(`/api/installments/${installmentId}/pay-link`, {}), 'pay-link') as { url: string; expiresAt: string; rotated: boolean };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    // Lead → proposal (3 payments) → agreement sent. Signature happens in a test.
    const lead = ok(await manager.post('/api/leads', { businessName: 'Pay Co', contactName: 'Pat', contactEmail: 'pat@payco.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    clientId = conv.clientId;
    engagementId = conv.engagementId;
    const p = ok(await manager.post(`/api/engagements/${engagementId}/proposals`, { currency: 'USD', scope: 'Rebuild', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 300_000 }], paymentPlan: [{ label: 'Deposit', percent: 40, dueDays: 0 }, { label: 'Middle', percent: 30, dueDays: 30 }, { label: 'Final', percent: 30, dueDays: 60 }] }), 'proposal');
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit');
    await decideAll('proposal');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId }), 'accept');
    const a = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }), 'agreement');
    agreementId = a.id;
    await decideAll('agreement_send');
    await h.work(); // agreement.send
  });
  afterAll(async () => { await h?.close(); });

  it('broker auth: every mismatch is a bare 404', async () => {
    const tok = 'A'.repeat(43);
    const bare = { error: 'Not found.', code: 'not_found' };
    const bad: Array<Record<string, string>> = [
      { authorization: 'Bearer wrong-secret-wrong-secret-wrong-secret' },
      { authorization: `Bearer ${PAY_BROKER_SECRET}x` },
      { authorization: PAY_BROKER_SECRET },
      { 'x-embed-origin': 'https://evil.example' },
      { 'x-embed-origin': `${SITE_ORIGIN}/` },
    ];
    for (const headers of bad) {
      for (const action of ['summary', 'session'] as const) {
        const r = await broker(h, action, { token: tok }, headers);
        expect(r.status).toBe(404);
        expect(r.body).toEqual(bare);
      }
    }
    // No headers at all, and a browser-style call with a cookie session.
    const none = await h.app.inject({ method: 'POST', url: '/api/pay/summary', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ token: tok }) });
    expect(none.statusCode).toBe(404);
    expect((await manager.post('/api/pay/summary', { token: tok })).status).toBe(404);
    // Authorized but unknown token: a state, not a 404.
    expect((await broker(h, 'summary', { token: tok })).body).toEqual({ state: 'not_found' });
    expect((await broker(h, 'summary', { token: 'short' })).body).toEqual({ state: 'not_found' });
  });

  it('broker is off (404) when no secret is configured', async () => {
    const off = await harness({ OPS_PAY_BROKER_SECRET: '' });
    try {
      const r = await broker(off, 'summary', { token: 'A'.repeat(43) });
      expect(r.status).toBe(404);
    } finally { await off.close(); }
  });

  it('before signature: no installments to link; summary says not_signed once a link exists', async () => {
    // The schedule only exists after the client signs; nothing can be linked yet.
    expect((await h.db.query(`select count(*)::int n from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [engagementId])).rows[0].n).toBe(0);
    ok(await manager.post('/api/dev/simulate/signature', { agreementId }));
    inst = (await h.db.query(`select i.id, i.sequence, i.amount_minor, i.status from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1 order by i.sequence`, [engagementId])).rows;
    expect(inst.map((i) => Number(i.amount_minor))).toEqual([120_000, 90_000, 90_000]);
    expect(inst.map((i) => i.status)).toEqual(['open', 'pending', 'pending']);
    // No session is minted at signature time any more.
    expect((await row(inst[0].id)).checkout_ref).toBeNull();
    // A link whose agreement is (made to look) unsigned says not_signed.
    const l = await link(inst[0].id);
    await h.db.query(`update ops.agreement_versions set status='sent' where id=$1`, [agreementId]);
    try {
      expect((await broker(h, 'summary', { token: tokenOf(l.url) })).body).toEqual({ state: 'not_signed' });
      expect((await broker(h, 'session', { token: tokenOf(l.url) })).body).toEqual({ state: 'not_signed' });
    } finally {
      await h.db.query(`update ops.agreement_versions set status='client_signed' where id=$1`, [agreementId]);
    }
  });

  it('mint: owner only (D-42), hash stored, URL shown once, audited', async () => {
    expect((await staff.post(`/api/installments/${inst[0].id}/pay-link`, {})).status).toBe(403);
    // D-42: managers can no longer issue or revoke pay links (owner only, as in the Billing tab).
    expect((await manager.post(`/api/installments/${inst[0].id}/pay-link`, {})).status).toBe(403);
    expect((await manager.post(`/api/installments/${inst[0].id}/pay-link/revoke`, { reason: 'manager attempt' })).status).toBe(403);
    const l = await link(inst[0].id, owner);
    expect(l.url.startsWith(`${SITE_ORIGIN}/#/pay/`)).toBe(true);
    const tok = tokenOf(l.url);
    expect(tok).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = (await h.db.query(`select token_hash, issued_via, livemode from ops.pay_links where installment_id=$1 and revoked_at is null`, [inst[0].id])).rows;
    expect(stored).toHaveLength(1);
    expect(stored[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(tok);
    expect(stored[0].issued_via).toBe('staff');
    // Not payable yet: installment 2 is pending.
    expect((await owner.post(`/api/installments/${inst[1].id}/pay-link`, {})).body.code).toBe('not_payable');
    const audits = (await h.db.query(`select metadata from ops.audit_events where action='pay_link.issued' and subject_id=$1 and outcome='succeeded'`, [inst[0].id])).rows;
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audits)).not.toContain(tok);
  });

  it('summary mirrors the website contract and never takes an amount', async () => {
    const tok = tokenOf((await link(inst[0].id)).url);
    const s = (await broker(h, 'summary', { token: tok, amountCents: 1, dueTodayCents: 1 })).body;
    expect(s.state).toBe('payable');
    expect(s.summary).toEqual({
      projectLabel: expect.any(String),
      currency: 'usd',
      kind: 'installment_plan',
      dueTodayCents: 120_000,
      totalCents: 300_000,
      schedule: [
        { label: 'Payment 2', amountCents: 90_000, due: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
        { label: 'Payment 3', amountCents: 90_000, due: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      ],
      livemode: false,
    });
    expect((await h.db.query(`select last_opened_at from ops.pay_links where token_hash=encode(sha256($1::bytea),'hex')`, [tok])).rows[0].last_opened_at).not.toBeNull();
    // The session ignores browser-supplied amounts too: Stripe gets the stored amount.
    const sess = (await broker(h, 'session', { token: tok, amountCents: 1, amount: 1, currency: 'eur' })).body;
    expect(sess.state).toBe('payable');
    expect(sess.publishableKey).toBe(FIXTURE_STRIPE_PUBLISHABLE_KEY);
    expect(sess.livemode).toBe(false);
    expect(sess.clientSecret).toMatch(/_secret_/);
    const ref = (await row(inst[0].id)).checkout_ref!;
    const co = h.providers.state.checkouts.get(ref)!;
    expect(co.amountMinor).toBe(120_000);
    expect(co.currency).toBe('usd');
    expect(co.returnUrl).toBe(`${SITE_ORIGIN}/#/pay/return?session_id={CHECKOUT_SESSION_ID}`);
  });

  it('session: reused while open, re-minted when expired, processing once complete', async () => {
    const tok = tokenOf((await link(inst[0].id)).url);
    const a = (await broker(h, 'session', { token: tok })).body;
    const b = (await broker(h, 'session', { token: tok })).body;
    expect(b.clientSecret).toBe(a.clientSecret);
    const before = await row(inst[0].id);
    expect(before.checkout_attempt).toBe(1);
    expect(before.checkout_expires_at).not.toBeNull();
    // Expired at Stripe (e.g. 24h passed): the next call mints attempt 2.
    h.providers.state.checkouts.get(before.checkout_ref!)!.status = 'expired';
    const c = (await broker(h, 'session', { token: tok })).body;
    expect(c.state).toBe('payable');
    expect(c.clientSecret).not.toBe(a.clientSecret);
    const after = await row(inst[0].id);
    expect(after.checkout_attempt).toBe(2);
    expect(after.checkout_ref).not.toBe(before.checkout_ref);
    // The expired webhook marks the row expired; the link still re-mints.
    const exp = (await sendStripe({ id: 'evt_exp_1', type: 'checkout.session.expired', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: after.checkout_ref, amount_total: 120_000, currency: 'usd', metadata: { installment_id: inst[0].id } } } })).json();
    expect(exp.outcome).toBe('applied');
    expect((await row(inst[0].id)).status).toBe('expired');
    h.providers.state.checkouts.get(after.checkout_ref!)!.status = 'expired';
    expect((await broker(h, 'summary', { token: tok })).body.state).toBe('payable');
    const d = (await broker(h, 'session', { token: tok })).body;
    expect(d.state).toBe('payable');
    const third = await row(inst[0].id);
    expect(third.checkout_attempt).toBe(3);
    expect(third.status).toBe('open');
    // Paid at Stripe, webhook not in yet: never a second session.
    h.providers.state.checkouts.get(third.checkout_ref!)!.status = 'complete';
    expect((await broker(h, 'session', { token: tok })).body).toEqual({ state: 'processing' });
    // Nothing above marked anything paid: only the webhook does.
    expect((await row(inst[0].id)).status).toBe('open');
    expect((await h.db.query(`select count(*)::int n from ops.ledger_entries where subject_id=$1`, [inst[0].id])).rows[0].n).toBe(0);
    h.providers.state.checkouts.get(third.checkout_ref!)!.status = 'open';
  });

  it('rotate and revoke: the old token stops working; expiry is enforced', async () => {
    const first = tokenOf((await link(inst[0].id)).url);
    const second = await link(inst[0].id);
    expect(second.rotated).toBe(true);
    expect((await broker(h, 'summary', { token: first })).body).toEqual({ state: 'closed' });
    expect((await broker(h, 'session', { token: first })).body).toEqual({ state: 'closed' });
    expect((await broker(h, 'summary', { token: tokenOf(second.url) })).body.state).toBe('payable');
    expect((await h.db.query(`select count(*)::int n from ops.pay_links where installment_id=$1 and revoked_at is null`, [inst[0].id])).rows[0].n).toBe(1);
    // Revoke.
    expect((await staff.post(`/api/installments/${inst[0].id}/pay-link/revoke`, { reason: 'x' })).status).toBe(403);
    expect(ok(await owner.post(`/api/installments/${inst[0].id}/pay-link/revoke`, { reason: 'sent to wrong person' })).revoked).toBe(true);
    expect((await broker(h, 'summary', { token: tokenOf(second.url) })).body).toEqual({ state: 'closed' });
    // Expiry (the link TTL, default 30 days).
    const third = await link(inst[0].id);
    expect(third.rotated).toBe(false);
    expect(new Date(third.expiresAt).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    await h.db.query(`update ops.pay_links set expires_at=now() - interval '1 minute' where installment_id=$1 and revoked_at is null`, [inst[0].id]);
    expect((await broker(h, 'summary', { token: tokenOf(third.url) })).body).toEqual({ state: 'expired' });
    expect((await broker(h, 'session', { token: tokenOf(third.url) })).body).toEqual({ state: 'expired' });
  });

  it('mode mismatch or payments off → unavailable, never a checkout', async () => {
    const tok = tokenOf((await link(inst[0].id)).url);
    const payments = h.providers.payments as { livemode: boolean };
    const created = h.providers.state.checkouts.size;
    payments.livemode = true;
    try {
      expect((await broker(h, 'summary', { token: tok })).body).toEqual({ state: 'unavailable' });
      expect((await broker(h, 'session', { token: tok })).body).toEqual({ state: 'unavailable' });
      expect((await owner.post(`/api/installments/${inst[0].id}/pay-link`, {})).body.code).toBe('mode_mismatch');
    } finally { payments.livemode = false; }
    h.cfg.flags.payments = false;
    try {
      expect((await broker(h, 'session', { token: tok })).body).toEqual({ state: 'unavailable' });
    } finally { h.cfg.flags.payments = true; }
    expect(h.providers.state.checkouts.size).toBe(created);
  });

  it('the return page marks nothing paid; installment 2 is payable after 1 is paid by webhook', async () => {
    const tok = tokenOf((await link(inst[0].id)).url);
    const s = (await broker(h, 'session', { token: tok })).body;
    expect(s.state).toBe('payable');
    // The website's return page only calls summary again: still payable.
    expect((await broker(h, 'summary', { token: tok })).body.state).toBe('payable');
    expect((await row(inst[0].id)).status).toBe('open');
    expect((await paidByWebhook(inst[0].id, 'evt_pay_1')).outcome).toBe('applied');
    expect((await row(inst[0].id)).status).toBe('paid');
    expect((await broker(h, 'summary', { token: tok })).body.state).toBe('paid');
    expect((await broker(h, 'session', { token: tok })).body).toEqual({ state: 'paid' });
    expect((await owner.post(`/api/installments/${inst[0].id}/pay-link`, {})).body.code).toBe('not_payable');
    // Installment 2 opened; its own link and session work.
    expect((await row(inst[1].id)).status).toBe('open');
    const tok2 = tokenOf((await link(inst[1].id)).url);
    const sum2 = (await broker(h, 'summary', { token: tok2 })).body;
    expect(sum2.state).toBe('payable');
    expect(sum2.summary.dueTodayCents).toBe(90_000);
    expect(sum2.summary.schedule.map((x: { label: string }) => x.label)).toEqual(['Payment 3']);
    const s2 = (await broker(h, 'session', { token: tok2 })).body;
    expect(s2.state).toBe('payable');
    const r2 = await row(inst[1].id);
    expect(r2.checkout_ref).toBeTruthy();
    expect(h.providers.state.checkouts.get(r2.checkout_ref!)!.amountMinor).toBe(90_000);
    expect((await paidByWebhook(inst[1].id, 'evt_pay_2')).outcome).toBe('applied');
    expect((await row(inst[2].id)).status).toBe('open');
  });

  it('portal: a client gets a link for their own open installment only', async () => {
    const client = await h.user('pat@payco.example', 'client', { clientId });
    const other = ok(await manager.post('/api/clients', { name: 'Other Pay Co' }));
    const intruder = await h.user('intruder@other.example', 'client', { clientId: other.id });
    const home = ok(await client.get('/api/portal'));
    const mine = (home.installments as Array<{ id: string; payable: boolean; status: string }>);
    expect(mine.find((i) => i.id === inst[2].id)?.payable).toBe(true);
    expect(mine.find((i) => i.id === inst[0].id)?.payable).toBe(false);
    expect(JSON.stringify(home)).not.toMatch(/checkoutUrl|checkout_ref/);
    const l = ok(await client.post(`/api/portal/installments/${inst[2].id}/pay-link`, {}));
    expect(l.url.startsWith(`${SITE_ORIGIN}/#/pay/`)).toBe(true);
    expect((await h.db.query(`select issued_via from ops.pay_links where installment_id=$1 and revoked_at is null`, [inst[2].id])).rows[0].issued_via).toBe('portal');
    expect((await intruder.post(`/api/portal/installments/${inst[2].id}/pay-link`, {})).status).toBe(404);
    expect((await client.post(`/api/portal/installments/${inst[0].id}/pay-link`, {})).body.code).toBe('not_payable');
    // Staff routes are closed to clients.
    expect((await client.post(`/api/installments/${inst[2].id}/pay-link`, {})).status).toBe(403);
  });
});
