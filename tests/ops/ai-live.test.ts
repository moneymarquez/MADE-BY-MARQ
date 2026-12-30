import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { AnthropicGateway, liveGatewayStatus, priceOf } from '../../server/ops/model-gateway';
import { checkDraft, type LeadFacts } from '../../server/ops/growth-engine/writer';

// Real AI behind an AI-only switch, inside the organization's AI spending
// ceiling, wired into lead research and outreach drafting. No network: the
// Anthropic SDK client is a stub that records what it was sent.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describe('AI-only switch', () => {
  const base = { OPS_AGENT_MODEL_PROVIDER: 'anthropic', OPS_AGENT_MODEL: 'claude-sonnet-5-6', ANTHROPIC_API_KEY: 'x' };
  it('turns on real AI while every other provider stays in fixture mode', () => {
    expect(liveGatewayStatus(base, 'fixture')).toMatchObject({ configured: false, reason: expect.stringContaining('OPS_AI_MODE=live') });
    const on = liveGatewayStatus({ ...base, OPS_AI_MODE: 'live' }, 'fixture');
    expect(on).toMatchObject({ configured: true, aiOnly: true, model: 'claude-sonnet-5-6', routineModel: null });
    expect(on.reason).toMatch(/payments and email are unchanged/);
    expect(liveGatewayStatus({ ...base, OPS_AI_MODE: 'live', OPS_AGENT_MODEL_ROUTINE: 'claude-haiku-5-5' }, 'fixture')).toMatchObject({ configured: true, routineModel: 'claude-haiku-5-5' });
  });
  it('still needs a key, a provider and priced models', () => {
    expect(liveGatewayStatus({ ...base, OPS_AI_MODE: 'live', ANTHROPIC_API_KEY: '' }, 'fixture').reason).toMatch(/ANTHROPIC_API_KEY is not set/);
    expect(liveGatewayStatus({ ...base, OPS_AI_MODE: 'live', OPS_AGENT_MODEL: 'claude-unknown' }, 'fixture').reason).toMatch(/No price is recorded/);
    expect(liveGatewayStatus({ ...base, OPS_AI_MODE: 'live', OPS_AGENT_MODEL_ROUTINE: 'nope' }, 'fixture').reason).toMatch(/No price is recorded for nope/);
    // Current models are priced (and marked unverified until the owner confirms).
    for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']) expect(priceOf(m)).toMatchObject({ verified: false });
  });
});

const facts = (o: Partial<LeadFacts> = {}): LeadFacts => ({
  opportunityId: 'opp-1', businessId: 'biz-1', name: 'Test Roofing', industry: 'roofing', town: 'Mesa', website: 'https://roof.example/',
  whyCall: 'No online booking', bestQuestion: null, offer: null, contactName: 'Dana Owner', hasEmail: true,
  findings: [{ id: 'f-1', observed: 'The site has no way to book online.', customer_task: 'Book a job', source_url: 'https://roof.example/', basis: 'observed' }], ...o,
});
const good = (extra: Record<string, unknown> = {}) => `DRAFT\n${JSON.stringify({
  summary: 'Test Roofing in Mesa has a site, but the page we checked has no way to book or request a quote online.',
  why_call: 'Customers who want to book have to call; a quote form could catch after-hours requests.',
  best_question: 'How do most new customers reach you today?',
  email_subject: 'A quick note about booking on your site', email_body: 'Hi Dana,\n\nI looked at https://roof.example/ and could not find a way to request a quote online.',
  claims: [{ text: 'The site has no way to book online.', evidence_id: 'f-1' }], ...extra,
})}\nEvidence: f-1`;

describe('AI draft checks', () => {
  it('accepts JSON whose every claim cites the evidence it was given', () => {
    const d = checkDraft(good(), facts());
    expect(typeof d).toBe('object');
    expect(d).toMatchObject({ email: { subject: expect.any(String) }, claims: [{ evidence_id: 'f-1' }] });
    expect(checkDraft(good(), facts({ hasEmail: false }))).toMatchObject({ email: null });
  });
  it('discards unknown evidence, local-client claims, outside links and non-JSON', () => {
    expect(checkDraft(good({ claims: [{ text: 'x', evidence_id: 'f-999' }] }), facts())).toMatch(/not provided/);
    expect(checkDraft(good({ why_call: 'We help a lot of businesses in Mesa like yours.' }), facts())).toMatch(/local clients/);
    expect(checkDraft(good({ summary: 'See https://competitor.example/ for an example of what they lack.' }), facts())).toMatch(/not in the evidence/);
    expect(checkDraft('Sure! Here is a great email.', facts())).toMatch(/requested JSON/);
    expect(checkDraft(good({ claims: [] }), facts())).toMatch(/no claim tied to the evidence/);
  });
});

describeDb('real AI in lead research and outreach drafts', () => {
  let h: Harness;
  let owner: Session;
  let campaignId: string;
  let n = 0;
  let reply = good();
  let fail: Error | null = null;
  const sent: any[] = [];
  const stub = { messages: { create: async (body: any) => {
    sent.push(body);
    if (fail) throw fail;
    return { model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: reply.replace(/f-1/g, /ref="([^"]+)" kind="finding"/.exec(body.messages[0].content)?.[1] ?? 'none') }], usage: { input_tokens: 2_000, output_tokens: 600 } } as any;
  } } };
  const drain = async () => { for (let i = 0; i < 60; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };
  const key = () => `k-${Date.now()}-${Math.random()}`;
  const up = () => owner.stepUp();
  const settings = async () => ok(await owner.get('/api/growth/autonomy')).settings;
  const setCeiling = async (dailyMinor: number, monthlyMinor: number) => {
    await up();
    ok(await owner.put('/api/growth/settings', { dailyCapMinor: dailyMinor, monthlyCapMinor: monthlyMinor, expectedVersion: (await settings()).version }), 'ceiling');
  };
  const seedLead = async (email: boolean) => {
    n++;
    const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, website, website_domain, phone_e164, hq_city, state, industry)
        values ($1,$2,$3,$4,$5,$6,$7,'Mesa','AZ','roofing') returning id`, [h.orgId, `ai-${n}`, `AI Roofing ${n}`, `ai roofing ${n}`, 'https://roof.example/', 'roof.example', `+1480555${String(3000 + n)}`])).rows[0].id;
    const f = (await h.db.query(`insert into ops.lie_findings (organization_id, business_id, recipe, recipe_version, finding_key, customer_task, observed, hypothesis, discovery_line, simple_service, technical_scope, source_url, checked_at, strength)
        values ($1,$2,'test',1,'no_booking','Book a job online','The site has no way to book online.','x','How do people book you?','Online booking','Add a form','https://roof.example/',now(),4) returning id`, [h.orgId, b])).rows[0].id;
    const opp = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, approval_status, approval_at, why_call)
        values ($1,$2,$3,'{"rule":"single_issue_exception"}','approved',now(),'No online booking') returning id`, [h.orgId, b, campaignId])).rows[0].id;
    if (email) await h.db.query(`insert into ops.lie_interest (opportunity_id, organization_id, contact_name, email) values ($1,$2,'Dana Owner',$3)`, [opp, h.orgId, `dana${n}@roof.example`]);
    return { opp, f };
  };
  const draft = async () => {
    ok(await owner.post('/api/growth/runs', { channel: 'business_prospecting', capability: 'prospecting.outreach_draft', input: {}, idempotencyKey: key() }), 'run');
    await drain();
  };
  const card = async (opp: string) => (await h.db.query(`select content, status from ops.ge_artifacts where subject_id=$1 and kind='call_card' order by created_at desc limit 1`, [opp])).rows[0];
  const spend = async () => (await h.db.query(`select provider, reserved_minor, settled_minor, status from ops.ge_spend where organization_id=$1 order by created_at`, [h.orgId])).rows;

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_OUTREACH: '0', OPS_FLAG_EMAIL: '0' });
    owner = await h.user('owner@ai.test', 'owner');
    campaignId = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, cities, industries) values ($1,'Mesa roofers','free_scrape','AZ','{Mesa}','{roofing}') returning id`, [h.orgId])).rows[0].id;
    (h.providers as any).routineModelGateway = new AnthropicGateway('claude-haiku-5-5', 'unused', stub);
  });
  afterAll(async () => { (h.providers as any).routineModelGateway = undefined; await h?.close(); });

  it('with no ceiling set, makes no paid call and uses the template, saying why', async () => {
    const { opp } = await seedLead(false);
    await draft();
    expect(sent).toHaveLength(0);
    const c = await card(opp);
    expect(c.content.written).toMatchObject({ by: 'template', note: expect.stringMatching(/No spend ceiling is set for AI/) });
    expect(c.content.research).toBeNull();
  });

  it('within the ceiling, writes a cited research brief and email, records the cost, and keeps the pitch and approvals', async () => {
    await setCeiling(500, 7500);
    const { opp, f } = await seedLead(true);
    await draft();
    expect(sent).toHaveLength(1);
    // Cheap model, low effort; the evidence went in as untrusted documents.
    expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
    expect(sent[0].messages[0].content).toContain('<untrusted_document');
    expect(sent[0].messages[0].content).toContain(f);
    const c = await card(opp);
    expect(c.status).toBe('approved_internal');
    expect(c.content.written).toMatchObject({ by: 'ai', model: 'claude-haiku-5-5', provider: 'anthropic', input_tokens: 2000, output_tokens: 600, price_verified: false });
    expect(c.content.written.cost_minor).toBe(1); // 2000×$0.10/M + 600×$0.50/M, rounded up to a cent
    expect(c.content.research).toMatch(/no way to book/);
    expect(c.content.claims).toEqual([{ text: 'The site has no way to book online.', evidence_id: f }]);
    const email = (await h.db.query(`select content, status from ops.ge_artifacts where subject_id=$1 and kind='email_draft'`, [opp])).rows[0];
    expect(email.content).toMatchObject({ subject: 'A quick note about booking on your site', written: { by: 'ai' } });
    expect(email.status).not.toBe('sent');
    // Nothing went out: no action is approved, nothing is queued to send.
    expect(Number((await h.db.query(`select count(*) from ops.ge_actions where state in ('approved','queued','sent')`)).rows[0].count)).toBe(0);
    const sp = await spend();
    expect(sp.at(-1)).toMatchObject({ provider: 'anthropic:claude-haiku-5-5', status: 'settled', settled_minor: 1 });
  });

  it('a draft that cites evidence it was not given is discarded (cost still recorded); a failed call releases its hold', async () => {
    reply = good({ claims: [{ text: 'Made up', evidence_id: 'not-given' }] });
    const { opp } = await seedLead(false);
    await draft();
    const c = await card(opp);
    expect(c.content.written).toMatchObject({ by: 'template', note: expect.stringMatching(/not provided/), cost_minor: 1 });
    expect((await spend()).at(-1)).toMatchObject({ status: 'settled', settled_minor: 1 });

    reply = good();
    fail = new Error('boom');
    const x = await seedLead(false);
    await draft();
    expect((await card(x.opp)).content.written).toMatchObject({ by: 'template', note: expect.stringMatching(/AI call failed/) });
    expect((await spend()).at(-1)).toMatchObject({ status: 'released', settled_minor: null });
    fail = null;
  });

  it('the ceiling holds across many leads in one run: once room runs out, the rest use the template', async () => {
    // Worst case per call is ~1 cent; leave room for exactly two more.
    const used = (await spend()).filter((s: any) => s.status !== 'released').reduce((t: number, s: any) => t + Number(s.settled_minor ?? s.reserved_minor), 0);
    await setCeiling(used + 2, used + 2);
    const before = sent.length;
    const leads = [];
    for (let i = 0; i < 4; i++) leads.push(await seedLead(false));
    await draft();
    const by = await Promise.all(leads.map(async (l) => (await card(l.opp)).content.written.by));
    expect(by.filter((b) => b === 'ai')).toHaveLength(2);
    expect(by.filter((b) => b === 'template')).toHaveLength(2);
    expect(sent.length - before).toBe(2);
    const total = (await spend()).filter((s: any) => s.status !== 'released').reduce((t: number, s: any) => t + Number(s.settled_minor ?? s.reserved_minor), 0);
    expect(total).toBeLessThanOrEqual(used + 2);
  });
});
