import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, tokenOf, type Harness, type Session } from './harness';
import { FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';

// Analytics v2 and Billing v2 (master brief §11, §12) on fixture providers
// and synthetic records only. Nothing here reaches Stripe, charges, refunds
// or sends. Covers: ledger reconciliation (every cash figure equals the
// ledger sum), recognized revenue, expenses (CRUD and audit), profit and
// margins, the agency funnel from LIE rows, client growth scores, the AI
// workforce, services & pricing (future-only), the forecast, and the
// authorization negatives (staff denied, managers denied finance, other
// organizations isolated).

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const now = () => Math.floor(Date.now() / 1000);
const today = () => new Date().toISOString().slice(0, 10);

describeDb('Analytics and Billing v2 (W3)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let otherOwner: Session;
  let n = 0;
  interface Deal { engagement: string; inst: string; amount: number; pi: string; checkout: string; ch: string; clientId: string }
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
  async function deal(tag: string, amount: number): Promise<Deal> {
    const lead = ok(await manager.post('/api/leads', { businessName: `Synthetic ${tag} ${++n}`, contactName: 'Pat', contactEmail: `pat-${tag}@w3.example` }), 'lead');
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
    const row = (await h.db.query(`select i.id, s.client_id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [conv.engagementId])).rows[0];
    const l = ok(await owner.post(`/api/installments/${row.id}/pay-link`, {}), 'pay-link');
    expect((await broker(h, 'session', { token: tokenOf(l.url) })).body.state).toBe('payable');
    const checkout = (await h.db.query(`select checkout_ref from ops.billing_installments where id=$1`, [row.id])).rows[0].checkout_ref as string;
    const d = { engagement: conv.engagementId as string, inst: row.id as string, amount, pi: `pi_w3_${tag}`, checkout, ch: `ch_w3_${tag}`, clientId: row.client_id as string };
    deals[tag] = d;
    return d;
  }
  const pay = async (d: Deal) => expect(await send(`evt_w3_pay_${d.ch}`, 'checkout.session.completed', {
    id: d.checkout, object: 'checkout.session', amount_total: d.amount, currency: 'usd', payment_intent: d.pi, payment_status: 'paid', metadata: { installment_id: d.inst } })).toBe('applied');
  const ledgerNet = async (orgId: string) => Number((await h.db.query(
    `select coalesce(sum(amount_minor),0)::bigint s from ops.ledger_entries where organization_id=$1 and kind in ('payment','refund','dispute','dispute_hold','dispute_release') and currency='usd' and not livemode and not is_demo`, [orgId])).rows[0].s);
  const audits = async (action: string, outcome?: string) =>
    (await h.db.query(`select actor_id, outcome, metadata, subject_id from ops.audit_events where action=$1 ${outcome ? 'and outcome=$2' : ''} order by occurred_at`, outcome ? [action, outcome] : [action])).rows;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@w3.test', 'owner');
    manager = await h.user('manager@w3.test', 'manager');
    staff = await h.user('staff@w3.test', 'staff');
    otherOwner = await h.user('owner@other-w3.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();

    const a = await deal('refund', 100_000);
    await pay(a);
    expect(await send('evt_w3_ref', 'charge.refunded', { id: a.ch, object: 'charge', amount: a.amount, amount_refunded: 30_000, currency: 'usd', payment_intent: a.pi, metadata: { installment_id: a.inst } })).toBe('applied');
    await pay(await deal('paid', 50_000));
    await deal('open', 40_000);
  }, 180_000);
  afterAll(async () => { await h?.close(); });

  it('Billing overview: cash collected equals the ledger sum; outstanding is the unpaid installment', async () => {
    const s = ok(await owner.get('/api/billing/summary?days=30'), 'summary');
    expect(s.reportedMode).toBe('test');
    expect(s.cashCollected.net_minor).toBe(await ledgerNet(h.orgId));
    expect(s.cashCollected).toMatchObject({ net_minor: 120_000, payments_minor: 150_000, refunds_minor: -30_000 });
    expect(s.outstanding).toMatchObject({ total_minor: 40_000, count: 1 });
    expect(s.mrr.value).toBeNull();
    expect(s.mrr.reason).toMatch(/recurring service plan/);
    expect(s.collectedByMonth.reduce((t: number, m: { net_minor: number }) => t + m.net_minor, 0)).toBe(120_000);
    expect(s.period).toMatchObject({ days: 30, timezone: h.cfg.scheduling.timezone });
    // Manager: read-only balances (D-11), no export.
    const m = ok(await manager.get('/api/billing/summary?days=7'));
    expect(m.canExport).toBe(false);
    expect(m.cashCollected.net_minor).toBe(120_000);
    // Another organization sees none of it.
    expect(ok(await otherOwner.get('/api/billing/summary')).cashCollected.net_minor).toBe(0);
  });

  it('Client billing lists contracts and schedules per client, from stored rows', async () => {
    const c = ok(await owner.get('/api/billing/clients'));
    const row = c.clients.find((x: { id: string }) => x.id === deals.refund.clientId);
    expect(row.contracts[0]).toMatchObject({ status: 'client_signed' });
    expect(row.schedules[0]).toMatchObject({ total_minor: 100_000, paid_minor: 70_000, owed_minor: 0 });
    expect(c.clients.find((x: { id: string }) => x.id === deals.open.clientId).schedules[0].owed_minor).toBe(40_000);
    expect(ok(await otherOwner.get('/api/billing/clients')).clients).toEqual([]);
  });

  let expenseId: string;
  it('Expenses: owner-only create, edit (versioned) and void, each audited; nothing is deleted', async () => {
    const base = { incurredOn: today(), description: 'Synthetic hosting' };
    const e1 = ok(await owner.post('/api/billing/expenses', { ...base, category: 'software', amountMinor: 10_000, recurrence: 'monthly' }), 'e1');
    ok(await owner.post('/api/billing/expenses', { ...base, category: 'advertising', amountMinor: 5_000, allocation: 'acquisition', channel: 'prospecting' }), 'e2');
    ok(await owner.post('/api/billing/expenses', { ...base, category: 'contractor', amountMinor: 2_000, allocation: 'client', clientId: deals.refund.clientId }), 'e3');
    ok(await owner.post('/api/billing/expenses', { ...base, category: 'advertising', amountMinor: 7_000, allocation: 'client', clientId: deals.refund.clientId, clientAdFunds: true }), 'e4');
    const mistake = ok(await owner.post('/api/billing/expenses', { ...base, category: 'ai', amountMinor: 999 }), 'e5');
    expenseId = e1.id;
    // Validation: no fractional cents, no unknown fields, ad funds belong to a client.
    expect((await owner.post('/api/billing/expenses', { ...base, category: 'ai', amountMinor: 1.5 })).status).toBe(400);
    expect((await owner.post('/api/billing/expenses', { ...base, category: 'ai', amountMinor: 1, total: 5 })).status).toBe(400);
    expect((await owner.post('/api/billing/expenses', { ...base, category: 'ai', amountMinor: 1, clientAdFunds: true })).status).toBe(400);
    expect((await owner.post('/api/billing/expenses', { ...base, category: 'ai', amountMinor: 1, allocation: 'client', clientId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
    // Edit with the current version; a stale version is refused.
    expect(ok(await owner.put(`/api/billing/expenses/${e1.id}`, { ...base, category: 'software', amountMinor: 10_000, recurrence: 'monthly', vendor: 'Synthetic Host', version: 1 })).version).toBe(2);
    expect((await owner.put(`/api/billing/expenses/${e1.id}`, { ...base, category: 'software', amountMinor: 1, version: 1 })).body.code).toBe('stale');
    ok(await owner.post(`/api/billing/expenses/${mistake.id}/void`, { reason: 'Entered twice' }), 'void');
    expect((await owner.post(`/api/billing/expenses/${mistake.id}/void`, { reason: 'again' })).status).toBe(409);
    expect((await owner.put(`/api/billing/expenses/${mistake.id}`, { ...base, category: 'ai', amountMinor: 1, version: 2 })).body.code).toBe('voided');
    expect((await h.db.query(`select count(*)::int n from ops.expenses where organization_id=$1`, [h.orgId])).rows[0].n).toBe(5);
    expect((await audits('expense.create', 'succeeded')).length).toBe(5);
    expect((await audits('expense.update', 'succeeded'))[0].metadata).toMatchObject({ before: { amount_minor: 10_000 }, after: { amount_minor: 10_000 } });
    expect((await audits('expense.void', 'succeeded'))[0]).toMatchObject({ subject_id: mistake.id, actor_id: owner.membershipId });

    const list = ok(await owner.get('/api/billing/expenses?days=30'));
    expect(list.rows.length).toBe(4);
    expect(list.totals).toEqual({ operating_minor: 17_000, client_ad_funds_minor: 7_000 });
    expect(ok(await owner.get('/api/billing/expenses?days=30&includeVoided=true')).rows.length).toBe(5);
  });

  it('Expenses are owner only (denials audited) and isolated per organization', async () => {
    for (const s of [manager, staff]) {
      expect((await s.get('/api/billing/expenses')).status).toBe(403);
      expect((await s.post('/api/billing/expenses', { incurredOn: today(), description: 'x', category: 'ai', amountMinor: 1 })).status).toBe(403);
      expect((await s.post(`/api/billing/expenses/${expenseId}/void`, { reason: 'x' })).status).toBe(403);
    }
    expect((await audits('expense.create', 'denied')).map((a) => a.actor_id)).toEqual([manager.membershipId, staff.membershipId]);
    expect(ok(await otherOwner.get('/api/billing/expenses')).rows).toEqual([]);
    expect((await otherOwner.put(`/api/billing/expenses/${expenseId}`, { incurredOn: today(), description: 'x', category: 'ai', amountMinor: 1, version: 2 })).status).toBe(404);
    expect((await otherOwner.post(`/api/billing/expenses/${expenseId}/void`, { reason: 'x' })).status).toBe(404);
  });

  it('Profitability: recognized revenue vs collected cash, expenses, profit before tax, margins; ad funds kept apart', async () => {
    const p = ok(await owner.get('/api/analytics/profitability?days=30'), 'profit');
    expect(p.metricsVersion).toBe('2026-12-11.2');
    expect(p.collectedCash.net_minor).toBe(await ledgerNet(h.orgId));
    // Billed 190,000 in the period less the 30,000 refund.
    const billed = Number((await h.db.query(`select sum(amount_minor)::bigint s from ops.billing_installments where organization_id=$1 and status <> 'void'`, [h.orgId])).rows[0].s);
    expect(p.recognizedRevenue.total_minor).toBe(billed - 30_000);
    expect(p.recognizedRevenue.total_minor).toBe(160_000);
    expect(p.timingDifference_minor).toBe(160_000 - 120_000);
    expect(p.expenses).toMatchObject({ total_minor: 17_000, recorded_minor: 17_000, provider_fees_minor: 0 });
    expect(p.operatingProfitBeforeTax).toEqual({ value: 143_000, cash_basis: 103_000 });
    expect(p.clientAdFunds.total_minor).toBe(7_000);
    expect(p.overhead.total_minor).toBe(10_000);
    const byClient = p.margins.byClient as Array<{ key: string; revenue: number; direct: number; overhead: number; contribution: number }>;
    expect(byClient.reduce((s, r) => s + r.overhead, 0)).toBe(10_000);
    expect(byClient.reduce((s, r) => s + r.revenue, 0)).toBe(160_000);
    const a = byClient.find((r) => r.direct === 2_000)!;
    expect(a).toMatchObject({ revenue: 70_000, contribution: 68_000 });
    expect(p.margins.byService).toEqual([expect.objectContaining({ key: 'Not attributed', revenue: 160_000 })]);
    expect(p.margins.byChannel.find((c: { key: string }) => c.key === 'prospecting')).toMatchObject({ direct: 5_000 });
    // Owner only.
    expect((await manager.get('/api/analytics/profitability')).status).toBe(403);
    expect((await staff.get('/api/analytics/profitability')).status).toBe(403);
    expect((await audits('analytics.profitability', 'denied')).length).toBe(2);
    expect(ok(await otherOwner.get('/api/analytics/profitability')).recognizedRevenue.total_minor).toBe(0);
  });

  it('Made by Marq: funnel from LIE calls with named denominators, breakdowns, revenue and CAC (owner only)', async () => {
    const q = (sql: string, p: unknown[]) => h.db.query(sql, p).then((r) => r.rows[0]);
    const camp = await q(`insert into ops.lie_campaigns (organization_id, name, mode, state) values ($1,'Synthetic campaign','free_scrape','CO') returning id`, [h.orgId]);
    const tpl = await q(`insert into ops.lie_pitch_templates (organization_id, key, name, kind, opener) values ($1,'synthetic','Synthetic pitch','base','permission_first') returning id`, [h.orgId]);
    const pv = await q(`insert into ops.lie_pitch_versions (organization_id, template_id, version, body) values ($1,$2,1,'{}') returning id`, [h.orgId, tpl.id]);
    // Five businesses: dialed only, conversation, interested, booked, closed.
    const plan: Array<{ industry: string; reached: string; outcome: string; interest: string; booked?: boolean; won?: boolean }> = [
      { industry: 'Dental', reached: 'nobody', outcome: 'no_answer', interest: 'unknown' },
      { industry: 'Dental', reached: 'owner', outcome: 'declined', interest: 'none' },
      { industry: 'Roofing', reached: 'owner', outcome: 'interested', interest: 'interested' },
      { industry: 'Roofing', reached: 'owner', outcome: 'interested', interest: 'interested', booked: true },
      { industry: 'Roofing', reached: 'owner', outcome: 'interested', interest: 'interested', booked: true, won: true },
    ];
    let i = 0;
    for (const x of plan) {
      i++;
      const b = await q(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, industry, state, hq_county) values ($1,$2,$3,$3,$4,'CO','Denver') returning id`, [h.orgId, `w3-${i}`, `Synthetic Biz ${i}`, x.industry]);
      const o = await q(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, status, recommended_offer) values ($1,$2,$3,'{}',$4,'website') returning id`,
        [h.orgId, b.id, camp.id, x.won ? 'won' : x.booked ? 'booked' : 'qualified']);
      await q(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, pitch_version_id, idempotency_key) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [h.orgId, o.id, manager.membershipId, x.outcome, x.reached, x.interest, pv.id, `w3-call-${i}`]);
      if (x.booked) await q(`insert into ops.lie_bookings (organization_id, opportunity_id, starts_at, ends_at, organizer_timezone, prospect_timezone, save_status, idempotency_key) values ($1,$2,now()+interval '1 day',now()+interval '25 hours','America/Denver','America/Denver','done',$3)`, [h.orgId, o.id, `w3-bk-${i}`]);
      if (x.won) await q(`insert into ops.lie_handoffs (organization_id, opportunity_id, engagement_id) values ($1,$2,$3)`, [h.orgId, o.id, deals.paid.engagement]);
    }
    // A second call to the first business: two calls, still one business.
    await q(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, idempotency_key)
             select organization_id, opportunity_id, caller_membership_id, 'voicemail', 'nobody', 'unknown', 'w3-call-again' from ops.lie_call_attempts where idempotency_key='w3-call-1'`, []);

    const a = ok(await owner.get('/api/analytics/agency?days=7'), 'agency');
    expect(a.calls).toBe(6);
    expect(a.funnel).toEqual({ dialed: 5, conversation: 4, interested: 3, meeting: 2, closed: 1 });
    expect(a.rates.contact).toMatchObject({ count: 4, denominator: 5, rate: 80, denominator_name: 'businesses dialed' });
    expect(a.rates.meeting_to_close).toMatchObject({ count: 1, denominator: 2, rate: 50 });
    expect(a.rates.overall.rate).toBe(20);
    expect(a.breakdowns.industry.map((g: { key: string; dialed: number }) => [g.key, g.dialed])).toEqual([['Roofing', 3], ['Dental', 2]]);
    expect(a.breakdowns.pitch[0]).toMatchObject({ key: 'Synthetic pitch v1', dialed: 5 });
    expect(a.breakdowns.person[0]).toMatchObject({ key: 'manager', dialed: 5 });
    expect(a.breakdowns.territory[0].key).toBe('CO · Denver');
    expect(a.breakdowns.service[0].key).toBe('website');
    // Revenue from the ledger; two clients paid for the first time in range.
    expect(a.revenue.collected.net_minor).toBe(await ledgerNet(h.orgId));
    expect(a.revenue.newPayingClients).toBe(2);
    expect(a.revenue.acquisitionSpendMinor).toBe(5_000);
    expect(a.revenue.cac).toEqual({ value: 2_500 });
    // Recommendations need samples of 20: none from five businesses.
    expect(a.recommendations.map((r: { kind: string }) => r.kind)).toEqual([]);
    expect(a.channels.length).toBeGreaterThan(0);
    // Managers see the funnel and revenue but not CAC (built from expenses).
    const m = ok(await manager.get('/api/analytics/agency?days=7'));
    expect(m.funnel.dialed).toBe(5);
    expect(m.revenue.cac.value).toBeNull();
    expect(m.revenue.cac.reason).toMatch(/Owner only/);
    expect(m.revenue.acquisitionSpendMinor).toBeNull();
    // Custom period before any data: zero cohort, rates null (not 0%).
    const empty = ok(await owner.get('/api/analytics/agency?days=custom&from=2020-01-01&to=2020-01-31'));
    expect(empty.funnel.dialed).toBe(0);
    expect(empty.rates.contact.rate).toBeNull();
    expect((await owner.get('/api/analytics/agency?days=custom&from=2020-02-01')).status).toBe(400);
    expect(ok(await otherOwner.get('/api/analytics/agency?days=7')).funnel.dialed).toBe(0);
  });

  it('Client growth: score from evidence, scope toggles, confidence; readings append-only', async () => {
    const cid = deals.refund.clientId;
    const g0 = ok(await manager.get(`/api/analytics/growth/clients/${cid}`));
    expect(g0.score).toBeNull();
    expect(g0.confidence_label).toBe('none');
    const m1 = ok(await manager.post(`/api/analytics/growth/clients/${cid}/metrics`, { dimension: 'acquisition', label: 'Qualified leads per month', unit: 'leads', baselineValue: 10, baselineOn: '2026-10-01', targetValue: 30, source: 'Client CRM export' }), 'metric');
    const m2 = ok(await manager.post(`/api/analytics/growth/clients/${cid}/metrics`, { dimension: 'operations', label: 'Days to send a quote', unit: 'days', baselineValue: 5, baselineOn: '2026-10-01', targetValue: 1, source: 'Job tracker' }), 'metric2');
    expect((await manager.post(`/api/analytics/growth/clients/${cid}/metrics`, { dimension: 'acquisition', label: 'x', unit: 'x', baselineValue: 1, baselineOn: '2026-10-01', targetValue: 1, source: 'x' })).status).toBe(400);
    ok(await manager.post(`/api/analytics/growth/metrics/${m1.id}/readings`, { value: 20, measuredOn: '2026-12-01', evidence: 'November report' }), 'reading');
    ok(await manager.post(`/api/analytics/growth/metrics/${m2.id}/readings`, { value: 4, measuredOn: '2026-12-01', evidence: 'Tracker export' }), 'reading2');
    expect((await manager.post(`/api/analytics/growth/metrics/${m1.id}/readings`, { value: 25, measuredOn: '2026-12-01', evidence: 'again' })).body.code).toBe('duplicate_reading');
    await expect(h.db.query(`update ops.growth_readings set value=99 where metric_id=$1`, [m1.id])).rejects.toThrow(/append-only/);
    let g = ok(await owner.get(`/api/analytics/growth/clients/${cid}`));
    // acquisition 50 (w30), operations 25 (w15): (30*50 + 15*25) / 45 = 41.7 → 42.
    expect(g.score).toBe(42);
    expect(g.confidence).toBe(0.45);
    expect(g.confidence_label).toBe('low');
    expect(g.bottleneck).toBe('operations');
    expect(g.missing).toEqual(['revenue_conversion', 'website_ux', 'marketing_search']);
    // Out of the purchased scope: switched off, with a reason; confidence rises, score unchanged.
    expect((await manager.put(`/api/analytics/growth/clients/${cid}/scope`, { dimension: 'website_ux', applicable: false })).status).toBe(400);
    for (const d of ['website_ux', 'marketing_search']) ok(await manager.put(`/api/analytics/growth/clients/${cid}/scope`, { dimension: d, applicable: false, reason: 'Not in the purchased scope' }), 'scope');
    g = ok(await owner.get(`/api/analytics/growth/clients/${cid}`));
    expect(g.score).toBe(42);
    expect(g.excluded).toEqual(['website_ux', 'marketing_search']);
    expect(g.confidence).toBe(0.64);
    expect(g.metrics.find((x: { id: string }) => x.id === m1.id)).toMatchObject({ baseline_value: 10, current_value: 20, target_value: 30, progress: 50, evidence: 'November report' });
    const port = ok(await manager.get('/api/analytics/growth'));
    expect(port.clients.find((c: { id: string }) => c.id === cid)).toMatchObject({ score: 42, confidence_label: 'medium' });
    expect((await audits('growth.scope', 'succeeded')).length).toBe(2);
    expect((await audits('growth.reading', 'succeeded')).length).toBe(2);
    // Staff denied (audited), other organization isolated.
    expect((await staff.get('/api/analytics/growth')).status).toBe(403);
    expect((await staff.post(`/api/analytics/growth/metrics/${m1.id}/readings`, { value: 1, measuredOn: '2026-12-02', evidence: 'x' })).status).toBe(403);
    expect((await audits('growth.reading', 'denied')).length).toBe(1);
    expect((await otherOwner.get(`/api/analytics/growth/clients/${cid}`)).status).toBe(404);
    expect((await otherOwner.post(`/api/analytics/growth/metrics/${m1.id}/readings`, { value: 1, measuredOn: '2026-12-03', evidence: 'x' })).status).toBe(404);
    expect(ok(await otherOwner.get('/api/analytics/growth')).clients).toEqual([]);
  });

  it('AI workforce: verified tasks, first-pass acceptance, corrections, reliability and cost per task', async () => {
    const q = (sql: string, p: unknown[]) => h.db.query(sql, p).then((r) => r.rows[0]);
    const folder = await q(`select id from ops.role_folders where organization_id=$1 limit 1`, [h.orgId]);
    const agent = await q(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, created_by) values ($1,$2,'Synthetic Agent','active',$3) returning id`, [h.orgId, folder.id, owner.membershipId]);
    const run = (status: string, key: string) => q(`insert into ops.agent_runs (organization_id, agent_id, capability, model, prompt_version, status, cost_minor, idempotency_key) values ($1,$2,'draft_task_output','fixture','v1',$3,5,$4) returning id`, [h.orgId, agent.id, status, key]);
    const good = await run('proposed', 'w3-run-1');
    const bad = await run('proposed', 'w3-run-2');
    await run('failed', 'w3-run-3');
    await run('refused', 'w3-run-4');
    const thread = await q(`insert into ops.ai_threads (organization_id, kind, title, idempotency_key, created_by) values ($1,'direct','Synthetic','w3-thread',$2) returning id`, [h.orgId, owner.membershipId]);
    for (const [r, verdict] of [[good, 'Accepted.'], [bad, 'Rejected: wrong tone']] as const) {
      const out = await q(`insert into ops.ai_messages (organization_id, thread_id, author_kind, author_id, kind, body, agent_run_id, idempotency_key) values ($1,$2,'agent',$3,'agent_output','Draft ready',$4,$5) returning id`, [h.orgId, thread.id, agent.id, r.id, `w3-out-${r.id}`]);
      await q(`insert into ops.ai_messages (organization_id, thread_id, author_kind, author_id, kind, body, reviews_message_id, idempotency_key) values ($1,$2,'membership',$3,'review',$4,$5,$6)`, [h.orgId, thread.id, owner.membershipId, verdict, out.id, `w3-rev-${r.id}`]);
    }
    const w = ok(await manager.get('/api/analytics/workforce?days=7'), 'workforce');
    expect(w.totals).toMatchObject({ runs: 4, drafts: 2, refused: 1, failed: 1, verified: 1, corrected: 1, awaiting_review: 0, cost_minor: 20 });
    expect(w.totals.first_pass).toMatchObject({ count: 1, denominator: 2, rate: 50 });
    expect(w.totals.reliability).toMatchObject({ count: 3, denominator: 4, rate: 75 });
    expect(w.totals.cost_per_verified).toEqual({ value: 20 });
    expect(w.totals.median_hours_to_verify.value).not.toBeNull();
    const a = w.agents.find((x: { id: string }) => x.id === agent.id);
    expect(a).toMatchObject({ name: 'Synthetic Agent', runs: 4, verified: 1 });
    expect(w.academy).toBe('/app/team/academy');
    expect(w.allocation.value).toBeNull();
    expect((await staff.get('/api/analytics/workforce')).status).toBe(403);
    expect(ok(await otherOwner.get('/api/analytics/workforce?days=7')).totals.runs).toBe(0);
  });

  it('Services & pricing: estimated margin from the approved version; a new price is future-only', async () => {
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_w3', title: 'Synthetic family' }), 'family');
    const item = ok(await manager.post('/api/catalog/items', { code: 'W3-SVC', name: 'Synthetic service', familyKey: 'synthetic_w3', complexity: 'basic', content: { priceMinMinor: 100_000, costEstimateMinor: 40_000, timeEstimateMinMinutes: 600, timeEstimateMaxMinutes: 900 } }), 'item');
    const approve = async (versionId: string) => {
      ok(await manager.post(`/api/catalog/versions/${versionId}/submit`, {}), 'submit');
      const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; subject_id: string; subject_hash: string }>;
      const a = list.find((x) => x.subject_id === versionId)!;
      ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash }), 'decide');
    };
    await approve(item.versionId);
    let pr = ok(await owner.get('/api/billing/pricing'));
    let it2 = pr.items.find((x: { code: string }) => x.code === 'W3-SVC');
    expect(it2.estimated_margin).toEqual({ value: 60_000, percent: 60 });
    expect(it2.approved).toMatchObject({ time_min_minutes: 600, time_max_minutes: 900 });
    const before = (await h.db.query(`select id, amount_minor from ops.billing_installments where organization_id=$1 order by id`, [h.orgId])).rows;
    const proposalsBefore = (await h.db.query(`select id, total_minor, content_hash from ops.proposal_versions where organization_id=$1 order by id`, [h.orgId])).rows;
    const v2 = ok(await manager.post(`/api/catalog/items/${item.id}/versions`, { priceMinMinor: 120_000 }), 'v2');
    await approve(v2.id);
    pr = ok(await owner.get('/api/billing/pricing'));
    it2 = pr.items.find((x: { code: string }) => x.code === 'W3-SVC');
    expect(it2.approved.version).toBe(2);
    expect(it2.versions.map((v: { version: number; status: string }) => [v.version, v.status])).toEqual([[2, 'approved'], [1, 'retired']]);
    expect(it2.estimated_margin).toEqual({ value: 80_000, percent: 66.7 });
    // Nothing already agreed changes.
    expect((await h.db.query(`select id, amount_minor from ops.billing_installments where organization_id=$1 order by id`, [h.orgId])).rows).toEqual(before);
    expect((await h.db.query(`select id, total_minor, content_hash from ops.proposal_versions where organization_id=$1 order by id`, [h.orgId])).rows).toEqual(proposalsBefore);
    // Managers see prices, not recorded costs.
    const m = ok(await manager.get('/api/billing/pricing'));
    expect(m.showsCosts).toBe(false);
    expect(m.items.find((x: { code: string }) => x.code === 'W3-SVC').direct_cost).toBeNull();
    // No cost estimate or margin leaves the server for a manager (review finding).
    const mi = m.items.find((x: { code: string }) => x.code === 'W3-SVC');
    expect(JSON.stringify(mi)).not.toContain('cost_estimate_minor');
    expect(mi.estimated_margin).toEqual({ value: null, reason: 'Owner only.' });
    expect((await staff.get('/api/billing/pricing')).status).toBe(403);
    expect(ok(await otherOwner.get('/api/billing/pricing')).items).toEqual([]);
  });

  it('Financial forecast: projected vs actual by month and three cash-flow scenarios (owner only)', async () => {
    const f = ok(await owner.get('/api/billing/forecast'), 'forecast');
    expect(f.months.length).toBe(9);
    const cur = f.months.find((x: { current: boolean }) => x.current);
    expect(cur.actual_in_minor).toBe(await ledgerNet(h.orgId));
    expect(cur.projected_in_minor).toBe(190_000);
    expect(cur.actual_out_minor).toBe(17_000);
    expect(cur.projected_out_minor).toBe(17_000);
    expect(f.months.filter((x: { past: boolean; current: boolean }) => !x.past && !x.current).every((x: { projected_out_minor: number; actual_out_minor: null }) => x.projected_out_minor === 10_000 && x.actual_out_minor === null)).toBe(true);
    expect(f.overdue_minor).toBe(40_000);
    const all = f.scenarios.find((s: { key: string }) => s.key === 'all_paid');
    expect(all.rows[0]).toMatchObject({ inflow: 40_000, outflow: 17_000, net: 23_000 });
    expect(all.rows[5].cumulative).toBe(23_000 - 5 * 10_000);
    expect(f.scenarios.find((s: { key: string }) => s.key === 'no_overdue').rows[0].inflow).toBe(0);
    expect(f.startingBalance.value).toBeNull();
    expect((await manager.get('/api/billing/forecast')).status).toBe(403);
    expect((await staff.get('/api/billing/forecast')).status).toBe(403);
  });

  it('staff and clients are denied every Analytics and Billing v2 route', async () => {
    const cid = deals.refund.clientId;
    const client = await h.user('client@w3.example', 'client', { clientId: cid });
    for (const s of [staff, client]) {
      for (const url of ['/api/analytics/agency', '/api/analytics/workforce', '/api/analytics/profitability', '/api/analytics/growth', `/api/analytics/growth/clients/${cid}`,
        '/api/billing/summary', '/api/billing/clients', '/api/billing/pricing', '/api/billing/forecast', '/api/billing/expenses']) {
        expect([401, 403], `${s.email} ${url}`).toContain((await s.get(url)).status);
      }
    }
  });
});
