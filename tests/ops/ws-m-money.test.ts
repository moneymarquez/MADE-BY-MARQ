import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { commissionLines, sumMinor, type MoneyKind, type PaymentRow, type RuleRow } from '../../server/ops/commission-calc';
import {
  AnthropicGateway, ModelSpendError, OpenAiStyleGateway, approxTokens, conservativeTokens, costFor, estimateLive, priceOf, worstInputTokens,
  type GatewayRequest,
} from '../../server/ops/model-gateway';
import { addDays, localDay } from '../../server/ops/analytics-period';

// Run 2 workstream M: money correctness. Commission claw-backs reverse what
// the refunded payment earned (pro rata), lost disputes reverse like
// refunds, one payee earns per client, and model calls that spend tokens
// before failing are costed. No live model or payment provider: the
// gateways get a stub client / injected fetch.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

const pct = (version: number, percentBp: number, effectiveFrom: string): RuleRow => ({ version, kind: 'percentage', percentBp, flatMinor: null, effectiveFrom });
const row = (id: string, amountMinor: number, day: string, o: { kind?: MoneyKind; inst?: string; first?: boolean } = {}): PaymentRow =>
  ({ id, clientId: 'c1', kind: o.kind ?? 'payment', amountMinor, installmentId: o.inst ?? id, day, occurredAt: `${day}T12:00:00.000Z`, firstPaymentOfClient: o.first ?? false });
const amounts = (lines: Array<{ paymentId: string; commissionMinor: number }>) => lines.map((l) => [l.paymentId, l.commissionMinor]);

describe('WS-M commission reversal rules', () => {
  const rules = [pct(1, 1000, '2026-01-01'), pct(2, 2500, '2026-06-01')];

  it('a refund after a rate change claws back exactly what the payment earned, not the current rate', () => {
    const lines = commissionLines([row('p', 100_000, '2026-03-01'), row('r', -100_000, '2026-07-01', { kind: 'refund', inst: 'p' })], rules);
    expect(amounts(lines)).toEqual([['p', 10_000], ['r', -10_000]]);
    expect(lines[1].ruleVersion).toBe(1);
    expect(sumMinor(lines)).toBe(0);
    // A rate cut works the same way: never claws back less than was earned.
    const cut = commissionLines([row('p', 100_000, '2026-07-01'), row('r', -100_000, '2026-08-01', { kind: 'refund', inst: 'p' })], [...rules, pct(3, 0, '2026-07-15')]);
    expect(sumMinor(cut)).toBe(0);
  });

  it('partial refunds are pro rata and add up to exactly the earning; over-refunds are capped', () => {
    const r1 = [pct(1, 1500, '2026-01-01')];
    const lines = commissionLines([
      row('p', 33_333, '2026-03-01'),
      row('r1', -11_111, '2026-03-02', { kind: 'refund', inst: 'p' }),
      row('r2', -22_222, '2026-03-03', { kind: 'refund', inst: 'p' }),
      row('r3', -5_000, '2026-03-04', { kind: 'refund', inst: 'p' }),
    ], r1);
    // 15% of 33,333 = 4,999.95 → 5,000; a third back → 1,667; the rest → 3,333; nothing left for r3.
    expect(amounts(lines)).toEqual([['p', 5_000], ['r1', -1_667], ['r2', -3_333]]);
    expect(sumMinor(lines)).toBe(0);
    // A refund only touches its own installment.
    const two = commissionLines([row('a', 100_000, '2026-03-01'), row('b', 100_000, '2026-07-01'), row('r', -50_000, '2026-07-02', { kind: 'refund', inst: 'b' })], rules);
    expect(amounts(two)).toEqual([['a', 10_000], ['b', 25_000], ['r', -12_500]]);
  });

  it('a lost dispute reverses like a refund, once; a reversal with nothing earned has no line', () => {
    const lines = commissionLines([
      row('p', 100_000, '2026-03-01'),
      row('d', -100_000, '2026-07-01', { kind: 'dispute', inst: 'p' }),
      row('r', -100_000, '2026-07-02', { kind: 'refund', inst: 'p' }),
      row('x', -5_000, '2026-07-03', { kind: 'refund', inst: 'unknown' }),
    ], rules);
    expect(amounts(lines)).toEqual([['p', 10_000], ['d', -10_000]]);
    expect(lines[1].rule).toMatch(/^Lost dispute: reverses what the payment earned \(10% of each payment\)/);
    // Before any rule existed the payment earned nothing; its refund reverses nothing.
    expect(commissionLines([row('p', 100_000, '2025-03-01'), row('r', -100_000, '2026-07-01', { kind: 'refund', inst: 'p' })], rules)).toEqual([]);
  });

  it('flat commissions: a refund or lost dispute of the first payment reverses the bounty, pro rata', () => {
    const flat: RuleRow[] = [{ version: 1, kind: 'flat', percentBp: null, flatMinor: 25_000, effectiveFrom: '2026-01-01' }];
    const lines = commissionLines([row('p', 100_000, '2026-03-01', { first: true }), row('q', 50_000, '2026-03-05'), row('d', -40_000, '2026-04-01', { kind: 'dispute', inst: 'p' })], flat);
    expect(amounts(lines)).toEqual([['p', 25_000], ['d', -10_000]]);
  });
});

describe('WS-M model gateway cost accounting', () => {
  const req = (over: Partial<GatewayRequest> = {}): GatewayRequest => ({
    system: 'You draft briefs.', task: 'Draft the brief.', documents: [{ ref: 'task:1', kind: 'task_description', title: 'T', text: 'x'.repeat(3000) }],
    toolsAllowed: [], maxOutputTokens: 4000, checkpoint: async () => {}, ...over,
  });
  const anthropicStub = (message: Record<string, unknown>) => {
    const calls: unknown[] = [];
    return { calls, client: { messages: { create: async (b: unknown) => { calls.push(b); return message as any; } } } };
  };

  it('the estimate is conservative: bytes/3 plus framing, and the full output allowance', () => {
    expect(conservativeTokens('a'.repeat(300))).toBe(116);
    expect(approxTokens('a'.repeat(300))).toBe(75);
    // A CJK character is 3 bytes and about one token: chars/4 undercounted it 4×.
    expect(conservativeTokens('漢'.repeat(100))).toBe(116);
    const r = req();
    const p = priceOf('claude-opus-5-5')!;
    expect(estimateLive('claude-opus-5-5', r)).toBe(costFor(p, worstInputTokens(r), 4000));
    expect(worstInputTokens(r)).toBeGreaterThan(Math.ceil(3000 / 3));
    expect(estimateLive('not-a-priced-model', r)).toBeNull();
  });

  it('Anthropic refusal: tokens are costed and carried on the error', async () => {
    const { client } = anthropicStub({ model: 'claude-opus-5-5', stop_reason: 'refusal', content: [], usage: { input_tokens: 100_000, output_tokens: 20_000 } });
    const g = new AnthropicGateway('claude-opus-5-5', 'unused', client);
    const err = await g.complete(req()).catch((e) => e);
    expect(err).toBeInstanceOf(ModelSpendError);
    expect(err.spent).toMatchObject({ costMinor: 80, usage: { inputTokens: 100_000, outputTokens: 20_000 }, model: 'claude-opus-5-5', priceVerified: false });
    expect(err.message).toMatch(/declined/);
  });

  it('Anthropic unpriced returned model: costed at the requested model price, then fails', async () => {
    const { client } = anthropicStub({ model: 'claude-mystery-9', stop_reason: 'end_turn', content: [{ type: 'text', text: 'DRAFT' }], usage: { input_tokens: 1_000_000, output_tokens: 0 } });
    const err = await new AnthropicGateway('claude-sonnet-5-5', 'unused', client).complete(req()).catch((e) => e);
    expect(err).toBeInstanceOf(ModelSpendError);
    expect(err.spent).toMatchObject({ costMinor: 200, model: 'claude-mystery-9', priceVerified: false });
  });

  it('Anthropic: an unpriced requested model is refused before anything is sent; normal answers cost their usage', async () => {
    const s = anthropicStub({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'DRAFT\nACTION: send_email client' }], usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 } });
    await expect(new AnthropicGateway('nope', 'unused', s.client).complete(req())).rejects.toThrow(/No price is recorded/);
    expect(s.calls.length).toBe(0);
    const out = await new AnthropicGateway('claude-haiku-5-5', 'unused', s.client).complete(req());
    expect(out).toMatchObject({ costMinor: 60, usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 }, proposedActions: [{ type: 'send_email', target: 'client' }] });
    expect(out.usageEstimated).toBeUndefined();
  });

  it('OpenAI-style: missing usage books the worst-case estimate, never zero', async () => {
    const fetchWith = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const r = req();
    const g = new OpenAiStyleGateway('claude-opus-5-5', 'unused', fetchWith({ choices: [{ message: { content: 'DRAFT' } }] }));
    const out = await g.complete(r);
    expect(out.usageEstimated).toBe(true);
    expect(out.usage).toEqual({ inputTokens: worstInputTokens(r), outputTokens: 4000 });
    expect(out.costMinor).toBe(g.estimateMinor(r));
    expect(out.costMinor).toBeGreaterThan(0);
    // Partial usage: only the missing half is estimated.
    const half = await new OpenAiStyleGateway('claude-opus-5-5', 'unused', fetchWith({ choices: [{ message: { content: 'DRAFT' } }], usage: { prompt_tokens: 10 } })).complete(r);
    expect(half.usage).toEqual({ inputTokens: 10, outputTokens: 4000 });
    const full = await new OpenAiStyleGateway('claude-opus-5-5', 'unused', fetchWith({ choices: [{ message: { content: 'DRAFT' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } })).complete(r);
    expect(full).toMatchObject({ costMinor: 400, usage: { inputTokens: 1_000_000, outputTokens: 0 } });
    expect(full.usageEstimated).toBeUndefined();
  });
});

describeDb('WS-M commissions in the database', () => {
  let h: Harness;
  let owner: Session, manager: Session;
  let n = 0;
  const today = () => localDay(new Date(), 'America/Denver');

  const newLead = async () => { n += 1; return ok(await manager.post('/api/leads', { businessName: `WSM Co ${n}`, contactName: `Lee ${n}`, contactEmail: `lee${n}@wsm-${n}.example` }), 'lead') as { id: string }; };
  /** A converted lead whose client has one billing installment. */
  const client = async () => {
    const l = await newLead();
    const conv = ok(await manager.post(`/api/leads/${l.id}/convert`, {}), 'convert');
    const q = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, conv.clientId, conv.engagementId];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,'accepted','usd','[]',100000,'WSM scope','h1','h1','h1',now(),$4) returning id`, [...base, owner.membershipId]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, owner.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    const inst = await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    return { leadId: l.id, clientId: conv.clientId as string, inst };
  };
  /** Ledger entry on the installment, `daysAgo` days back. */
  const entry = async (inst: string, kind: string, amount: number, daysAgo: number) => {
    n += 1;
    await h.db.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, subject_type, subject_id, dedupe_key, occurred_at) values ($1,$2,$3,'usd',false,'billing_installment',$4,$5, now() - make_interval(days => $6))`,
      [h.orgId, kind, amount, inst, `wsm-${n}`, daysAgo]);
  };
  const partner = async (name: string, percent: number, effectiveFrom = addDays(today(), -80)) => {
    const p = ok(await manager.post('/api/referrals/partners', { name, kind: 'partner' }), 'partner');
    await owner.stepUp();
    ok(await owner.post(`/api/referrals/partners/${p.id}/rules`, { kind: 'percentage', percent, effectiveFrom, expectedVersion: 0 }), 'rule');
    return p.id as string;
  };
  const statement = async (id: string) => ok(await owner.get(`/api/referrals/partners/${id}/statement`), 'statement');

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wsm.test', 'owner');
    manager = await h.user('manager@wsm.test', 'manager');
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  it('rate raised between payment and refund: the claw-back equals the original earning', async () => {
    const pid = await partner('WSM Rate Change', 10);
    const c = await client();
    ok(await manager.post('/api/referrals/attributions', { partnerId: pid, clientId: c.clientId }));
    await entry(c.inst, 'payment', 100_000, 30);
    await owner.stepUp();
    ok(await owner.post(`/api/referrals/partners/${pid}/rules`, { kind: 'percentage', percent: 25, effectiveFrom: addDays(today(), -10), expectedVersion: 1 }), 'raise');
    await entry(c.inst, 'refund', -40_000, 2);
    let s = await statement(pid);
    expect(s.lines.map((l: any) => [l.kind, l.commissionMinor, l.ruleVersion])).toEqual([['payment', 10_000, 1], ['refund', -4_000, 1]]);
    await entry(c.inst, 'refund', -60_000, 1);
    s = await statement(pid);
    expect(s.earnedMinor).toBe(0);
  });

  it('a lost dispute reverses the commission; a won one (hold + release) does not', async () => {
    const pid = await partner('WSM Disputes', 10);
    const lost = await client();
    const won = await client();
    ok(await manager.post('/api/referrals/attributions', { partnerId: pid, clientId: lost.clientId }));
    ok(await manager.post('/api/referrals/attributions', { partnerId: pid, leadId: won.leadId }));
    await entry(lost.inst, 'payment', 100_000, 20);
    await entry(won.inst, 'payment', 50_000, 20);
    await entry(lost.inst, 'dispute_hold', -100_000, 10);
    await entry(won.inst, 'dispute_hold', -50_000, 10);
    // Open disputes leave the commission earned.
    expect((await statement(pid)).earnedMinor).toBe(15_000);
    await entry(lost.inst, 'dispute_release', 100_000, 5);
    await entry(lost.inst, 'dispute', -100_000, 5);
    await entry(won.inst, 'dispute_release', 50_000, 5);
    const s = await statement(pid);
    expect(s.earnedMinor).toBe(5_000);
    expect(s.lines.find((l: any) => l.kind === 'dispute')).toMatchObject({ commissionMinor: -10_000, clientId: lost.clientId });
  });

  it('a lead credit and a client credit for the same client, sent at once: exactly one is recorded', async () => {
    const a = await partner('WSM Race A', 10);
    const b = await partner('WSM Race B', 20);
    for (let i = 0; i < 4; i += 1) {
      const c = await client();
      const res = await Promise.all([
        manager.post('/api/referrals/attributions', { partnerId: a, leadId: c.leadId }),
        manager.post('/api/referrals/attributions', { partnerId: b, clientId: c.clientId }),
      ]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    }
  });

  it('a lead credited before it was linked to an already credited client: one payee earns (the first credit)', async () => {
    const first = await partner('WSM First Credit', 10);
    const second = await partner('WSM Second Credit', 20);
    const unlinked = await newLead();
    ok(await manager.post('/api/referrals/attributions', { partnerId: first, leadId: unlinked.id }));
    h.clock.advance(60_000);
    const c = await client();
    ok(await manager.post('/api/referrals/attributions', { partnerId: second, clientId: c.clientId }));
    // The lead is linked to that client afterwards (as a merged duplicate is).
    await h.db.query(`update ops.leads set client_id=$2 where id=$1`, [unlinked.id, c.clientId]);
    await entry(c.inst, 'payment', 100_000, 3);
    expect((await statement(first)).earnedMinor).toBe(10_000);
    expect((await statement(second)).earnedMinor).toBe(0);
    const atts = ok(await owner.get('/api/referrals/attributions')).filter((x: any) => x.client_id === c.clientId);
    expect(atts.map((x: any) => [x.partner_id, x.earns]).sort()).toEqual([[first, true], [second, false]].sort());
    // Voiding the winner hands the client to the remaining credit.
    await owner.stepUp();
    ok(await owner.post(`/api/referrals/attributions/${atts.find((x: any) => x.partner_id === first).id}/void`, { reason: 'Credited twice' }));
    expect((await statement(second)).earnedMinor).toBe(20_000);
    expect((await statement(first)).earnedMinor).toBe(0);
  });
});
