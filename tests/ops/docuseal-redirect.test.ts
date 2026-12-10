import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, tokenOf, SITE_ORIGIN, type Harness, type Session } from './harness';
import { FIXTURE_DOCUSEAL_SECRET, FIXTURE_STRIPE_SECRET, parseDocusealSubmission, signStripeLike, type FixtureState } from '../../server/ops/providers';

// Issue #15 (DEV-011, decision D-03 option C): the DocuSeal send carries a
// redirect to the pay page; a webhook changes an agreement only when it is
// authentic AND DocuSeal confirms it on re-read; sends can be paused.
// Fixture providers only.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('DocuSeal redirect to the pay link (issue #15)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let fx: FixtureState;

  const decideAll = async (kind: string) => {
    await owner.stepUp();
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    for (const a of list.filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `decide ${kind}`);
  };
  /** Lead → accepted proposal → agreement approved for sending (not yet sent). */
  const approvedAgreement = async (name: string) => {
    const lead = ok(await manager.post('/api/leads', { businessName: name, contactName: 'Sam', contactEmail: `sam@${name.toLowerCase().replace(/\W/g, '')}.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposals`, { currency: 'USD', scope: 'Rebuild', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 100_000 }], paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Final', percent: 50, dueDays: 30 }] }), 'proposal');
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit');
    await decideAll('proposal');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId }), 'accept');
    const a = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: '42', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }), 'agreement');
    await decideAll('agreement_send');
    return { agreementId: a.id as string, engagementId: conv.engagementId as string };
  };
  const agreement = async (id: string) => (await h.db.query(`select status, external_id from ops.agreement_versions where id=$1`, [id])).rows[0] as { status: string; external_id: string };
  const docuseal = (payload: Record<string, unknown>, auth: { header?: string; path?: string }) => h.app.inject({
    method: 'POST',
    url: `/api/webhooks/docuseal/made-by-marq${auth.path ? `/${auth.path}` : ''}`,
    headers: { 'content-type': 'application/json', ...(auth.header ? { 'x-mbm-webhook-secret': auth.header } : {}) },
    payload: JSON.stringify(payload),
  });
  const signedEvent = (ext: string, ts: string) => ({ event_type: 'form.completed', timestamp: ts, data: { submission_id: ext, role: 'Client' } });
  const sendStripe = (obj: Record<string, unknown>) => {
    const raw = JSON.stringify(obj);
    return h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(FIXTURE_STRIPE_SECRET, raw, Math.floor(Date.now() / 1000)) }, payload: raw });
  };
  const auditCount = async (action: string, outcome: string) => (await h.db.query(`select count(*)::int n from ops.audit_events where action=$1 and outcome=$2`, [action, outcome])).rows[0].n as number;

  beforeAll(async () => {
    h = await harness();
    fx = (h.providers as unknown as { state: FixtureState }).state;
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
  });
  afterAll(async () => { await h?.close(); });

  it('sign → redirected to pay → paid → countersign, with forged and unconfirmed webhooks refused', async () => {
    const { agreementId, engagementId } = await approvedAgreement('Redirect Co');
    await h.work(); // agreement.send
    const ag = await agreement(agreementId);
    expect(ag.status).toBe('sent');

    // The client signer gets the pay page as DocuSeal's redirect; the agency signer doesn't.
    const parties = fx.submissions.get(ag.external_id)!.parties;
    const client = parties.find((p) => p.role === 'Client')!;
    expect(client.completedRedirectUrl!.startsWith(`${SITE_ORIGIN}/#/pay/`)).toBe(true);
    expect(parties.find((p) => p.role === 'Agency')!.completedRedirectUrl).toBeUndefined();
    const token = tokenOf(client.completedRedirectUrl!);
    expect((await h.db.query(`select issued_via, installment_id from ops.pay_links where agreement_version_id=$1 and revoked_at is null`, [agreementId])).rows).toEqual([{ issued_via: 'agreement_send', installment_id: null }]);
    expect(ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).close).toBe('awaiting_signature');

    // Before signing: "please sign first", no checkout.
    expect((await broker(h, 'summary', { token })).body).toEqual({ state: 'not_signed' });
    expect((await broker(h, 'session', { token })).body).toEqual({ state: 'not_signed' });

    // A forged webhook (wrong header or wrong path secret) is refused and audited.
    const deniedBefore = await auditCount('webhook.docuseal', 'denied');
    expect((await docuseal(signedEvent(ag.external_id, '2027-01-01T00:00:00Z'), { header: 'forged' })).statusCode).toBe(400);
    expect((await docuseal(signedEvent(ag.external_id, '2027-01-01T00:00:00Z'), { path: 'forged' })).statusCode).toBe(400);
    expect(await auditCount('webhook.docuseal', 'denied')).toBe(deniedBefore + 2);

    // Authentic, but DocuSeal says the client has not signed: rejected, nothing changes.
    const unconfirmed = await docuseal(signedEvent(ag.external_id, '2027-01-01T00:00:01Z'), { header: FIXTURE_DOCUSEAL_SECRET });
    expect(unconfirmed.json().outcome).toBe('rejected');
    expect((await agreement(agreementId)).status).toBe('sent');
    expect(await auditCount('webhook.docuseal', 'denied')).toBe(deniedBefore + 3);

    // DocuSeal provider outage while confirming: 503, so DocuSeal redelivers; no receipt kept.
    fx.submissions.get(ag.external_id)!.roles.Client = 'completed';
    fx.outages.add('esign');
    try {
      expect((await docuseal(signedEvent(ag.external_id, '2027-01-01T00:00:02Z'), { header: FIXTURE_DOCUSEAL_SECRET })).statusCode).toBe(503);
    } finally { fx.outages.delete('esign'); }

    // The client signs (confirmed on re-read). Delivered with the secret as the URL's last segment.
    const signed = signedEvent(ag.external_id, '2027-01-01T00:00:02Z');
    expect((await docuseal(signed, { path: FIXTURE_DOCUSEAL_SECRET })).json().outcome).toBe('applied');
    expect((await docuseal(signed, { path: FIXTURE_DOCUSEAL_SECRET })).json().outcome).toBe('ignored_duplicate');
    expect((await agreement(agreementId)).status).toBe('client_signed');
    expect(ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).close).toBe('awaiting_payment');

    // OPS_PAYMENTS_PAUSE (DEV-012) also covers the redirect link: no checkout while paused.
    h.cfg.pay.paused = true;
    try {
      expect((await broker(h, 'summary', { token })).body).toEqual({ state: 'unavailable' });
      expect((await broker(h, 'session', { token })).body).toEqual({ state: 'unavailable' });
    } finally { h.cfg.pay.paused = false; }

    // The redirect link now shows payment 1, and countersign waits for it.
    const summary = (await broker(h, 'summary', { token })).body;
    expect(summary.state).toBe('payable');
    expect(summary.summary.dueTodayCents).toBe(50_000);
    await owner.stepUp();
    const early = await owner.post(`/api/agreements/${agreementId}/countersign`, {});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('unpaid');

    // Pay with the redirect link; only the signed Stripe event marks it paid.
    expect((await broker(h, 'session', { token })).body.state).toBe('payable');
    const inst1 = (await h.db.query(`select i.id, i.checkout_ref from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.agreement_version_id=$1 and i.sequence=1`, [agreementId])).rows[0];
    const paid = await sendStripe({ id: 'evt_ds_paid', type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: inst1.checkout_ref, amount_total: 50_000, currency: 'usd', payment_intent: 'pi_ds_paid', metadata: { installment_id: inst1.id } } } });
    expect(paid.json().outcome).toBe('applied');
    expect((await broker(h, 'summary', { token })).body.state).toBe('paid');
    expect(ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).close).toBe('paid');
    ok(await owner.post(`/api/agreements/${agreementId}/countersign`, {}), 'countersign');
    expect(ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).close).toBe('countersigned');
  });

  it('a resend (retry after a failed send) issues a new redirect link and revokes the old one', async () => {
    const { agreementId } = await approvedAgreement('Retry Co');
    fx.outages.add('esign');
    try {
      expect((await h.work()).retried).toBeGreaterThanOrEqual(1);
    } finally { fx.outages.delete('esign'); }
    expect((await agreement(agreementId)).status).toBe('approved');
    await h.db.query(`update ops.outbox_jobs set run_after=now() where kind='agreement.send' and status='pending'`);
    await h.work();
    const ag = await agreement(agreementId);
    expect(ag.status).toBe('sent');
    const links = (await h.db.query(`select revoked_reason from ops.pay_links where agreement_version_id=$1 order by issued_at`, [agreementId])).rows;
    expect(links).toEqual([{ revoked_reason: 'replaced' }, { revoked_reason: null }]);
    const token = tokenOf(fx.submissions.get(ag.external_id)!.parties.find((p) => p.role === 'Client')!.completedRedirectUrl!);
    expect((await broker(h, 'summary', { token })).body).toEqual({ state: 'not_signed' });
  });

  it('OPS_DOCUSEAL_PAUSE_SENDS: an approved agreement is not sent; the job stops for replay', async () => {
    const { agreementId } = await approvedAgreement('Paused Co');
    const before = fx.submissions.size;
    h.cfg.docuseal.pauseSends = true;
    try {
      expect((await h.work()).dead).toBeGreaterThanOrEqual(1);
    } finally { h.cfg.docuseal.pauseSends = false; }
    expect(fx.submissions.size).toBe(before);
    expect((await agreement(agreementId)).status).toBe('approved');
    expect((await h.db.query(`select count(*)::int n from ops.pay_links where agreement_version_id=$1`, [agreementId])).rows[0].n).toBe(0);
    const audited = (await h.db.query(`select metadata from ops.audit_events where action='agreement.send' and outcome='denied' and subject_id=$1`, [agreementId])).rows;
    expect(audited).toEqual([{ metadata: { reason: 'sends_paused' } }]);
  });

  it('parses DocuSeal submission status by signer role', () => {
    expect(parseDocusealSubmission({ status: 'pending', submitters: [{ role: 'Client', status: 'completed', completed_at: '2027-01-01T00:00:00Z' }, { role: 'Agency', status: 'awaiting' }] }))
      .toEqual({ status: 'pending', roles: { Client: 'completed', Agency: 'awaiting' } });
    expect(parseDocusealSubmission({ submitters: [{ role: 'Client', declined_at: '2027-01-01T00:00:00Z' }] }).roles.Client).toBe('declined');
    expect(parseDocusealSubmission(null)).toEqual({ status: 'pending', roles: {} });
  });
});
