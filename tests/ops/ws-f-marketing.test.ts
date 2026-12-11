import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { addDays, localDay } from '../../server/ops/analytics-period';
import { buckets, commitmentMinor, cpl, estimate30, findings, keepsAuthorization, launchHash, proposedTest, weekStart } from '../../server/ops/studio-tools/marketing/calc';

// Run 2 WS-F: Marketing Studio (master brief §7 Marketing Studio; §4
// MB-4.4 app side). Strategy versions and approval, campaigns with a
// 30-day estimate from owner assumptions, readiness from real state, the
// launch request as an owner approval with a spend cap that never
// launches, creative versions, the content calendar, performance from
// recorded data, and the deterministic underperformance monitor. Role,
// tenant, audit, version and budget refusals. Synthetic fixtures only.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const B = '/api/studio-tools/marketing';

describe('WS-F pure rules', () => {
  const daily = { platform: 'meta', budget_type: 'daily' as const, budget_minor: 5000, start_on: null, end_on: null };
  it('commitment: 30 days of a daily budget, the whole lifetime budget, 0 for organic', () => {
    expect(commitmentMinor(daily)).toBe(150_000);
    expect(commitmentMinor({ ...daily, budget_type: 'lifetime', budget_minor: 90_000 })).toBe(90_000);
    expect(commitmentMinor({ ...daily, platform: 'organic', budget_type: null, budget_minor: null })).toBe(0);
    expect(commitmentMinor({ ...daily, budget_type: null, budget_minor: null })).toBeNull();
  });
  it('30-day estimate only from entered assumptions', () => {
    const none = estimate30(daily, { cpcMinor: null, ctrBp: null, convBp: null });
    expect(none).toMatchObject({ spendMinor: 150_000, clicks: null, leads: null, cplMinor: null });
    expect(none.missing).toEqual(['cost per click', 'click-through rate', 'conversion rate']);
    expect(estimate30(daily, { cpcMinor: 250, ctrBp: 150, convBp: 500 })).toMatchObject({ spendMinor: 150_000, clicks: 600, impressions: 40_000, leads: 30, cplMinor: 5000, missing: [] });
    // Lifetime over 60 days → half of it in 30 days.
    expect(estimate30({ ...daily, budget_type: 'lifetime', budget_minor: 120_000, start_on: '2026-01-01', end_on: '2026-03-01' }, { cpcMinor: null, ctrBp: null, convBp: null }).spendMinor).toBe(60_000);
    expect(estimate30({ ...daily, budget_type: 'lifetime', budget_minor: 10_000, start_on: '2026-01-01', end_on: '2026-01-10' }, { cpcMinor: null, ctrBp: null, convBp: null }).spendMinor).toBe(10_000);
    expect(estimate30(daily, { cpcMinor: 100_000, ctrBp: 100, convBp: 1 })).toMatchObject({ clicks: 1, leads: 0, cplMinor: null });
  });
  it('authorization survives a decrease, never an increase past the cap or a platform change', () => {
    expect(keepsAuthorization(daily, { ...daily, budget_minor: 4000 }, 150_000)).toBe(true);
    expect(keepsAuthorization(daily, { ...daily, budget_minor: 5001 }, 150_000)).toBe(false);
    expect(keepsAuthorization(daily, { ...daily, platform: 'google' }, 150_000)).toBe(false);
    // Dates bound the commitment, and running longer needs a new approval.
    const dated = { ...daily, start_on: '2027-01-01', end_on: '2027-01-10' };
    expect(commitmentMinor(dated)).toBe(50_000);
    expect(keepsAuthorization(dated, { ...dated, end_on: '2027-01-05' }, 50_000)).toBe(true);
    expect(keepsAuthorization(dated, { ...dated, end_on: '2027-12-31' }, 50_000)).toBe(false);
    expect(keepsAuthorization(dated, { ...dated, end_on: null }, 150_000)).toBe(false);
    expect(keepsAuthorization(dated, { ...dated, start_on: '2026-12-20' }, 150_000)).toBe(false);
    const c = { ...daily, id: 'x', name: 'n', objective: 'leads' };
    expect(launchHash(c, 150_000)).toBe(launchHash({ ...c }, 150_000));
    expect(launchHash(c, 150_000)).not.toBe(launchHash(c, 150_001));
    expect(launchHash(c, 150_000)).not.toBe(launchHash({ ...c, budget_minor: 4000 }, 150_000));
  });
  it('rules fire only on recorded data', () => {
    expect(findings({ spendMinor: null, leads: 10, targetCplMinor: 1000 }, 'P')).toEqual([]);
    expect(findings({ spendMinor: 0, leads: 10, targetCplMinor: 1000 }, 'P')).toEqual([]);
    expect(findings({ spendMinor: 5000, leads: null, targetCplMinor: 1000 }, 'P').map((f) => f.rule)).toEqual(['spend_not_measured']);
    expect(findings({ spendMinor: 5000, leads: 0, targetCplMinor: 1000 }, 'P').map((f) => f.rule)).toEqual(['spend_no_leads']);
    expect(findings({ spendMinor: 50_000, leads: 10, targetCplMinor: null }, 'P').map((f) => f.rule)).toEqual(['no_target_cpl']);
    expect(findings({ spendMinor: 50_000, leads: 10, targetCplMinor: 5000 }, 'P')).toEqual([]);
    const over = findings({ spendMinor: 60_000, leads: 10, targetCplMinor: 5000 }, 'P');
    expect(over.map((f) => f.rule)).toEqual(['cpl_over_target']);
    expect(over[0].detail).toContain('20% above');
    expect(cpl(60_000, 10)).toBe(6000);
    expect(cpl(60_000, 0)).toBeNull();
    expect(proposedTest(over[0], { hypotheses: [{ hypothesis: 'H1', metric: 'CPL' }], offers: [] })).toMatchObject({ hypothesis: 'H1', successMetric: 'CPL' });
    expect(proposedTest(over[0], { hypotheses: [], offers: ['Free inspection'] })!.hypothesis).toContain('Free inspection');
    expect(proposedTest(findings({ spendMinor: 50_000, leads: 10, targetCplMinor: null }, 'P')[0], { hypotheses: [], offers: [] })).toBeNull();
  });
  it('weeks and buckets', () => {
    expect(weekStart('2026-12-11')).toBe('2026-12-07');
    expect(weekStart('2026-12-07')).toBe('2026-12-07');
    expect(buckets('2026-12-01', '2026-12-14')).toEqual([{ from: '2026-12-01', to: '2026-12-07' }, { from: '2026-12-08', to: '2026-12-14' }]);
    expect(buckets('2026-12-01', '2026-12-03')).toEqual([{ from: '2026-12-01', to: '2026-12-03' }]);
  });
});

describeDb('WS-F Marketing Studio', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, outsider: Session, otherOwner: Session;
  let projectId: string, clientId: string, otherProject: string;
  let today: string;

  const audits = async (action: string, outcome = 'succeeded') => Number((await h.db.query(`select count(*)::int n from ops.audit_events where action=$1 and outcome=$2`, [action, outcome])).rows[0].n);
  const ws = async (s: Session = manager) => ok(await s.get(`${B}/projects/${projectId}`), 'workspace');

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wsf.test', 'owner');
    manager = await h.user('manager@wsf.test', 'manager');
    staff = await h.user('staff@wsf.test', 'staff');
    outsider = await h.user('outsider@wsf.test', 'staff');
    otherOwner = await h.user('owner@other-wsf.test', 'owner', { orgId: h.org2Id });
    today = localDay(new Date(), h.cfg.scheduling.timezone);
    const mk = async (name: string) => {
      const lead = ok(await manager.post('/api/leads', { businessName: name, contactName: 'Pat Lee', contactEmail: `pat@${name.replace(/\s/g, '').toLowerCase()}.example` }));
      const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
      const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`,
        [h.orgId, conv.clientId, conv.engagementId, `${name} growth`, owner.membershipId])).rows[0].id as string;
      return { pid, clientId: conv.clientId as string };
    };
    const a = await mk('Summit Roofing');
    projectId = a.pid; clientId = a.clientId;
    otherProject = (await mk('Harbor Dental')).pid;
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  it('scoping: staff with access reads, others get 404; nothing is launched or measured on an empty project', async () => {
    const d = await ws(staff);
    expect(d.project.clientName).toBe('Summit Roofing');
    expect(d.can).toMatchObject({ manage: false, decide: false, decideLaunch: false, seeSpend: false });
    expect(d.campaigns).toEqual([]);
    expect(d.strategy.current).toBeNull();
    expect(d.funnel.map((f: any) => [f.key, f.configured, f.measured])).toEqual([['ad', false, false], ['landing', false, false], ['inquiry', false, false], ['crm', false, false], ['sale', false, false]]);
    expect((await outsider.get(`${B}/projects/${projectId}`)).status).toBe(404);
    expect((await otherOwner.get(`${B}/projects/${projectId}`)).status).toBe(404);
    expect((await otherOwner.get(`${B}/projects/${projectId}/performance?days=7`)).status).toBe(404);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='client.access' and outcome='denied'`)).rows[0].n).toBeGreaterThan(0);
    // The global dashboard: an outsider sees no client.
    const o = ok(await outsider.get(`${B}/overview`));
    expect(o.campaigns).toEqual([]);
    expect(o.filters.clients).toEqual([]);
  });

  let strategyBody: any;
  it('strategy: versioned drafts, submit, owner/manager approval; staff cannot approve', async () => {
    strategyBody = {
      basedOnVersion: 0, objectives: ['More booked roof inspections'], audiences: [{ name: 'Homeowners after storms', description: 'Within 20 miles' }],
      motivations: ['Leak worries'], offers: ['Free inspection'], destinationUrl: 'https://summit.example/inspection', destinationNote: null,
      hypotheses: [{ hypothesis: 'A before/after photo beats a plain offer', metric: 'Cost per lead' }], targetCplMinor: 4000, changeSummary: 'First strategy',
    };
    const v1 = ok(await staff.post(`${B}/projects/${projectId}/strategy`, strategyBody), 'save v1');
    expect(v1.version).toBe(1);
    expect((await staff.post(`${B}/projects/${projectId}/strategy`, strategyBody)).status).toBe(409); // stale basedOnVersion
    expect((await staff.post(`${B}/projects/${projectId}/strategy`, { ...strategyBody, basedOnVersion: 1, objectives: [] })).status).toBe(400);
    expect((await staff.post(`${B}/projects/${projectId}/strategy`, { ...strategyBody, basedOnVersion: 1, destinationUrl: 'http://insecure.example' })).status).toBe(400);
    ok(await staff.post(`${B}/projects/${projectId}/strategy/1/submit`, {}));
    expect((await staff.post(`${B}/projects/${projectId}/strategy/1/decide`, { approve: true })).status).toBe(403);
    expect(await audits('marketing.strategy_decide', 'denied')).toBe(1);
    expect((await otherOwner.post(`${B}/projects/${projectId}/strategy/1/decide`, { approve: true })).status).toBe(404);
    expect((await manager.post(`${B}/projects/${projectId}/strategy/1/decide`, { approve: false })).status).toBe(400); // reject needs a note
    ok(await manager.post(`${B}/projects/${projectId}/strategy/1/decide`, { approve: true, note: null }));
    // A second version supersedes the first once approved.
    ok(await manager.post(`${B}/projects/${projectId}/strategy`, { ...strategyBody, basedOnVersion: 1, targetCplMinor: 4000, changeSummary: 'Tighter audience' }));
    let d = await ws();
    expect(d.strategy.current.version).toBe(2);
    expect(d.strategy.approved.version).toBe(1);
    ok(await owner.post(`${B}/projects/${projectId}/strategy/2/decide`, { approve: true }));
    d = await ws();
    expect(d.strategy.approved.version).toBe(2);
    expect(d.strategy.versions.map((v: any) => [v.version, v.status])).toEqual([[2, 'approved'], [1, 'superseded']]);
    expect(await audits('marketing.strategy_approve')).toBe(2);
    expect(d.funnel.find((f: any) => f.key === 'landing')).toMatchObject({ configured: true, measured: false });
  });

  let campaign: any;
  it('campaign: staff cannot create; readiness from real state; the 30-day estimate uses entered assumptions', async () => {
    const body = { name: 'Storm season leads', platform: 'meta', objective: 'leads', formats: ['feed', 'reels'], budgetType: 'daily', budgetMinor: 5000 };
    expect((await staff.post(`${B}/projects/${projectId}/plans`, body)).status).toBe(403);
    expect((await manager.post(`${B}/projects/${projectId}/plans`, { ...body, platform: 'organic' })).status).toBe(400); // organic has no budget
    expect((await manager.post(`${B}/projects/${projectId}/plans`, { ...body, budgetType: null })).status).toBe(400);
    ok(await manager.post(`${B}/projects/${projectId}/plans`, body));
    campaign = (await ws()).campaigns[0];
    expect(campaign.status).toBe('draft');
    expect(campaign.launched).toBe(false);
    const st = Object.fromEntries(campaign.checklist.map((c: any) => [c.key, c.ready]));
    expect(st).toEqual({ strategy: true, creative: false, account: false, tracking: false, budget: false });
    expect(campaign.checklist.find((c: any) => c.key === 'account').reason).toContain('OT-ADS-01');
    expect(campaign.checklist.find((c: any) => c.key === 'tracking').state).toBe('Not measured');
    expect(campaign.estimate).toMatchObject({ spendMinor: 150_000, clicks: null, leads: null });
    expect(campaign.canRequestLaunch).toBe(false);
    expect(campaign.requestBlockedBy).toBe('an approved creative');
    const r = await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 150_000, expectedVersion: campaign.version });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('not_ready');
    // Assumptions (owner-entered, shown as assumptions).
    expect((await staff.put(`${B}/plans/${campaign.id}/assumptions`, { cpcMinor: 250, ctrBp: 150, convBp: 500, note: null, expectedVersion: campaign.version })).status).toBe(403);
    ok(await manager.put(`${B}/plans/${campaign.id}/assumptions`, { cpcMinor: 250, ctrBp: 150, convBp: 500, note: 'From the client’s last campaign', expectedVersion: campaign.version }));
    expect((await manager.put(`${B}/plans/${campaign.id}/assumptions`, { cpcMinor: 250, ctrBp: 150, convBp: 500, note: null, expectedVersion: campaign.version })).status).toBe(409);
    campaign = (await ws()).campaigns[0];
    expect(campaign.estimate).toMatchObject({ spendMinor: 150_000, clicks: 600, impressions: 40_000, leads: 30, cplMinor: 5000 });
    expect((await otherOwner.put(`${B}/plans/${campaign.id}/assumptions`, { cpcMinor: 1, ctrBp: 1, convBp: 1, note: null, expectedVersion: campaign.version })).status).toBe(404);
  });

  it('creatives: versions with rationale, optional Design reference, owner/manager approval', async () => {
    const base = { title: 'Before and after', format: 'feed', campaignId: campaign.id, headline: 'Storm damage? Free inspection', body: 'Book today', callToAction: 'Book now', rationale: 'Leak worry is the top motivation', designRef: null, previewUrl: 'https://cdn.example/preview.png' };
    expect((await staff.post(`${B}/projects/${projectId}/creatives`, { ...base, rationale: '' })).status).toBe(400);
    expect((await staff.post(`${B}/projects/${projectId}/creatives`, { ...base, campaignId: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    const k = ok(await staff.post(`${B}/projects/${projectId}/creatives`, base));
    expect((await staff.post(`${B}/creatives/${k.id}/decide`, { version: 1, approve: true })).status).toBe(403);
    ok(await manager.post(`${B}/creatives/${k.id}/decide`, { version: 1, approve: false, note: 'Show the roof' }));
    expect((await manager.post(`${B}/creatives/${k.id}/decide`, { version: 1, approve: true })).status).toBe(409);
    expect((await staff.post(`${B}/creatives/${k.id}/versions`, { ...base, basedOnVersion: 1 })).status).toBe(400); // title/format are not version fields
    const { title: _t, format: _f, campaignId: _c, ...v } = base;
    expect((await staff.post(`${B}/creatives/${k.id}/versions`, { ...v, basedOnVersion: 2 })).status).toBe(409);
    ok(await staff.post(`${B}/creatives/${k.id}/versions`, { ...v, headline: 'See the roof we saved', designRef: 'design-doc-123', basedOnVersion: 1 }));
    expect((await otherOwner.post(`${B}/creatives/${k.id}/decide`, { version: 2, approve: true })).status).toBe(404);
    ok(await owner.post(`${B}/creatives/${k.id}/decide`, { version: 2, approve: true, note: null }));
    const d = await ws();
    const cr = d.creatives[0];
    expect(cr.current).toMatchObject({ version: 2, status: 'approved', designRef: 'design-doc-123' });
    expect(cr.versions.map((x: any) => x.status)).toEqual(['approved', 'changes_requested']);
    campaign = d.campaigns[0];
    expect(campaign.checklist.find((c: any) => c.key === 'creative').ready).toBe(true);
    expect(campaign.canRequestLaunch).toBe(true);
  });

  it('request launch: an owner approval with a spend cap; even approved it never launches', async () => {
    expect((await staff.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 150_000, expectedVersion: campaign.version })).status).toBe(403);
    const low = await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 149_999, expectedVersion: campaign.version });
    expect(low.status, JSON.stringify(low.body)).toBe(400);
    expect(low.body.error).toContain('$1,500.00');
    const req = ok(await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 150_000, expectedVersion: campaign.version }));
    expect((await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 150_000, expectedVersion: req.version })).status).toBe(409);
    await owner.stepUp();
    const pending = (ok(await owner.get('/api/approvals')) as any[]).find((a) => a.id === req.approvalId);
    expect(pending).toMatchObject({ kind: 'marketing_launch', subject_type: 'marketing_campaign', subject_id: campaign.id });
    expect(pending.recipient_scope).toMatchObject({ spend_cap_minor: 150_000, platform: 'meta', budget_minor: 5000 });
    // The owner's queue routes to the campaign's own rule: a stale hash is refused there too.
    expect((await owner.post(`/api/approvals/${req.approvalId}/decide`, { approve: true, subjectHash: 'e'.repeat(64) })).status).toBe(409);
    let c = (await ws(owner)).campaigns[0];
    expect(c.status).toBe('launch_requested');
    expect(c.approvalHash).toBe(pending.subject_hash);
    expect((await ws(manager)).campaigns[0].approvalHash).toBeNull();
    // Manager cannot decide (audited); other org 404; stale hash 409.
    expect((await manager.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: true, reason: null, subjectHash: pending.subject_hash })).status).toBe(403);
    expect(await audits('marketing.launch_decide', 'denied')).toBe(1);
    expect((await otherOwner.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: true, reason: null, subjectHash: pending.subject_hash })).status).toBe(404);
    expect((await owner.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: true, reason: null, subjectHash: 'f'.repeat(64) })).status).toBe(409);
    // Decided from the owner's approval queue (same rule as the campaign card).
    const dec = ok(await owner.post(`/api/approvals/${req.approvalId}/decide`, { approve: true, reason: 'Within the season budget', subjectHash: pending.subject_hash }));
    expect(dec).toEqual({ status: 'approved_not_launched', launched: false });
    c = (await ws(owner)).campaigns[0];
    expect(c.status).toBe('approved_not_launched');
    expect(c.statusLabel).toBe('Approved — not launched: no ad account connected (OT-ADS-01)');
    expect(c.launched).toBe(false);
    expect(c.authorizedCapMinor).toBe(150_000);
    expect(c.checklist.find((x: any) => x.key === 'budget').ready).toBe(true);
    expect(c.checklist.find((x: any) => x.key === 'account').ready).toBe(false);
    expect((await h.db.query(`select status from ops.approvals where id=$1`, [req.approvalId])).rows[0].status).toBe('approved');
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='approval.decide' and subject_id=$1`, [campaign.id])).rows[0].n).toBe(1);
    expect((await owner.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: true, reason: null, subjectHash: pending.subject_hash })).status).toBe(409);
    campaign = c;
  });

  it('no budget increase without a new approval; a pending request is withdrawn when the campaign changes', async () => {
    const body = { name: campaign.name, platform: 'meta', objective: 'leads', formats: ['feed'], budgetType: 'daily', budgetMinor: 4000, startOn: null, endOn: null };
    let u = ok(await manager.put(`${B}/plans/${campaign.id}`, { ...body, expectedVersion: campaign.version }));
    expect(u.status).toBe('approved_not_launched'); // a decrease keeps the authorization
    expect((await manager.put(`${B}/plans/${campaign.id}`, { ...body, budgetMinor: 6000, expectedVersion: campaign.version })).status).toBe(409); // stale version
    u = ok(await manager.put(`${B}/plans/${campaign.id}`, { ...body, budgetMinor: 6000, expectedVersion: u.version }));
    expect(u.status).toBe('draft');
    let c = (await ws(owner)).campaigns[0];
    expect(c.authorizedCapMinor).toBeNull();
    expect(c.lastDecision).toContain('go beyond what was approved');
    expect(await audits('marketing.campaign_authorization_dropped')).toBe(1);
    const req = ok(await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 200_000, expectedVersion: c.version }));
    u = ok(await manager.put(`${B}/plans/${campaign.id}`, { ...body, budgetMinor: 6500, expectedVersion: req.version }));
    expect(u.status).toBe('draft');
    expect((await h.db.query(`select status from ops.approvals where id=$1`, [req.approvalId])).rows[0].status).toBe('invalidated');
    c = (await ws(owner)).campaigns[0];
    expect(c.lastDecision).toContain('withdrawn');
    // Rejection needs a reason and returns the campaign to draft.
    const r2 = ok(await manager.post(`${B}/plans/${campaign.id}/request-launch`, { spendCapMinor: 195_000, expectedVersion: c.version }));
    const hash = (await ws(owner)).campaigns[0].approvalHash;
    expect((await owner.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: false, reason: null, subjectHash: hash })).status).toBe(400);
    expect(ok(await owner.post(`${B}/plans/${campaign.id}/launch-decision`, { approve: false, reason: 'Wait for spring', subjectHash: hash })).status).toBe('draft');
    expect((await h.db.query(`select status from ops.approvals where id=$1`, [r2.approvalId])).rows[0].status).toBe('rejected');
  });

  it('content calendar: drafts, owner/manager approval, edits return to draft, never published', async () => {
    const at = new Date(`${addDays(today, 3)}T16:00:00Z`).toISOString();
    const p = ok(await staff.post(`${B}/projects/${projectId}/posts`, { channel: 'instagram', format: 'reels', scheduledFor: at, caption: 'Storm checklist', campaignId: null }));
    expect((await staff.post(`${B}/posts/${p.id}/approve`, { expectedVersion: 1 })).status).toBe(403);
    expect((await otherOwner.post(`${B}/posts/${p.id}/approve`, { expectedVersion: 1 })).status).toBe(404);
    const a = ok(await manager.post(`${B}/posts/${p.id}/approve`, { expectedVersion: 1 }));
    expect(a.status).toBe('approved');
    let list = ok(await staff.get(`${B}/projects/${projectId}/posts?from=${today}&to=${addDays(today, 6)}`));
    expect(list.posts).toHaveLength(1);
    expect(list.posts[0]).toMatchObject({ status: 'approved', published: false });
    expect(list.publishing.available).toBe(false);
    const e = ok(await staff.put(`${B}/posts/${p.id}`, { channel: 'instagram', format: 'reels', scheduledFor: at, caption: 'Storm checklist v2', campaignId: null, expectedVersion: a.version }));
    expect(e.status).toBe('draft');
    expect((await staff.get(`${B}/projects/${projectId}/posts?from=${today}&to=${addDays(today, 90)}`)).status).toBe(400);
    list = ok(await staff.get(`${B}/projects/${projectId}/posts?from=${addDays(today, 10)}&to=${addDays(today, 16)}`));
    expect(list.posts).toEqual([]);
  });

  it('performance 7/30/90 from recorded data only; spend is the owner’s; platform metrics not available', async () => {
    let p = ok(await owner.get(`${B}/projects/${projectId}/performance?days=30`));
    expect(p.figures.spend.value).toBeNull();
    expect(p.figures.spend.reason).toContain('No advertising spend');
    expect(p.figures.leads.value).toBeNull();
    expect(p.figures.attributedRevenue.reason).toContain('Not available — connect ad account');
    expect(p.platform.every((x: any) => x.value === null && x.reason === 'Not available — connect ad account (OT-ADS-01)')).toBe(true);
    expect(p.recommendations).toEqual([]);
    // Record spend (owner, Billing → Expenses) and weekly inquiries (Verified numbers).
    ok(await owner.post('/api/billing/expenses', { category: 'advertising', description: 'Meta ads, storm campaign', amountMinor: 60_000, incurredOn: addDays(today, -3), allocation: 'client', clientId }));
    ok(await owner.post('/api/billing/expenses', { category: 'software', description: 'Not ads', amountMinor: 9_999, incurredOn: addDays(today, -3), allocation: 'client', clientId }));
    ok(await manager.put(`/api/clients/${clientId}/portal/metrics`, { metric: 'inquiries', periodStart: addDays(today, -6), value: 10, source: 'Client booking calendar' }));
    p = ok(await owner.get(`${B}/projects/${projectId}/performance?days=30`));
    expect(p.figures.spend.value).toBe(60_000);
    expect(p.figures.leads.value).toBe(10);
    expect(p.figures.cpl.value).toBe(6000);
    expect(p.figures.targetCpl.value).toBe(4000);
    expect(p.sources.leads).toEqual(['Client booking calendar']);
    expect(p.trend.reduce((s: number, b: any) => s + (b.spendMinor ?? 0), 0)).toBe(60_000);
    expect(p.recommendations.map((r: any) => r.rule)).toEqual(['cpl_over_target']);
    const p90 = ok(await owner.get(`${B}/projects/${projectId}/performance?days=90`));
    expect(p90.trend.length).toBeGreaterThanOrEqual(13);
    const m = ok(await manager.get(`${B}/projects/${projectId}/performance?days=30`));
    expect(m.figures.spend).toEqual({ value: null, reason: 'Owner only: spend comes from expenses.' });
    expect(m.figures.leads.value).toBe(10);
    expect(m.figures.cpl.value).toBeNull();
    expect(m.recommendations).toEqual([]);
    expect(m.trend.every((b: any) => b.spendMinor === null)).toBe(true);
    const s = ok(await staff.get(`${B}/projects/${projectId}/performance?days=7`));
    expect(s.figures.leads.value).toBeNull();
    expect(s.figures.clientRevenue.value).toBeNull();
    expect(s.trend).toEqual([]);
    expect((await owner.get(`${B}/projects/${projectId}/performance?days=14`)).status).toBe(400);
  });

  it('underperformance monitor: deterministic attention items and draft tests, idempotent, never executes', async () => {
    expect((await staff.post(`${B}/monitor/run`, {})).status).toBe(403);
    expect(await audits('marketing.monitor_run', 'denied')).toBe(1);
    const r1 = ok(await manager.post(`${B}/monitor/run`, {}));
    expect(r1).toMatchObject({ created: 1, tests: 1 });
    const r2 = ok(await manager.post(`${B}/monitor/run`, {}));
    expect(r2).toMatchObject({ created: 0, tests: 0 });
    const [c1, c2] = await Promise.all([manager.post(`${B}/monitor/run`, {}), owner.post(`${B}/monitor/run`, {})]);
    expect(c1.body.created + c2.body.created).toBe(0);
    let d = await ws(owner);
    expect(d.attention).toHaveLength(1);
    expect(d.attention[0]).toMatchObject({ rule: 'cpl_over_target', title: 'Cost per lead is above the target' });
    expect(d.attention[0].evidence).toMatchObject({ spend_minor: 60_000, leads: 10, cpl_minor: 6000, target_cpl_minor: 4000 });
    expect(d.tests[0]).toMatchObject({ status: 'draft', proposedBy: 'monitor', hypothesis: 'A before/after photo beats a plain offer' });
    const md = await ws(manager);
    expect(md.attention[0].evidence).toBeNull();
    expect(md.attention[0].detail).toContain('only the owner');
    // The monitor proposes; nothing ran: the campaign is untouched.
    expect(d.campaigns[0].status).toBe('draft');
    expect((await staff.post(`${B}/tests/${d.tests[0].id}/decide`, { accept: true })).status).toBe(403);
    expect(ok(await manager.post(`${B}/tests/${d.tests[0].id}/decide`, { accept: true }))).toMatchObject({ status: 'accepted', executed: false });
    expect((await manager.post(`${B}/tests/${d.tests[0].id}/decide`, { accept: false })).status).toBe(409);
    expect((await otherOwner.post(`${B}/attention/${d.attention[0].id}/dismiss`, {})).status).toBe(404);
    ok(await manager.post(`${B}/attention/${d.attention[0].id}/dismiss`, {}));
    d = await ws(owner);
    expect(d.attention).toEqual([]);
    expect(await audits('marketing.monitor_run')).toBeGreaterThanOrEqual(4);
  });

  it('global dashboard: real campaigns across clients with filters; tenant isolated', async () => {
    ok(await manager.post(`${B}/projects/${otherProject}/plans`, { name: 'Smile search', platform: 'google', objective: 'leads', formats: [], budgetType: 'lifetime', budgetMinor: 90_000, startOn: today, endOn: addDays(today, 59) }));
    const all = ok(await owner.get(`${B}/overview`));
    expect(all.campaigns.map((c: any) => c.clientName).sort()).toEqual(['Harbor Dental', 'Summit Roofing']);
    expect(all.totals).toMatchObject({ campaigns: 2, launched: 0 });
    expect(all.campaigns.find((c: any) => c.platform === 'google').estimate.spendMinor).toBe(45_000);
    const g = ok(await owner.get(`${B}/overview?platform=google`));
    expect(g.campaigns.map((c: any) => c.name)).toEqual(['Smile search']);
    const byClient = ok(await owner.get(`${B}/overview?clientId=${clientId}`));
    expect(byClient.campaigns.map((c: any) => c.name)).toEqual(['Storm season leads']);
    expect(byClient.creatives.length).toBe(1);
    expect(byClient.upcoming.length).toBe(1);
    // Staff with access to one client sees that client only.
    const s = ok(await staff.get(`${B}/overview`));
    expect(s.campaigns.map((c: any) => c.clientName)).toEqual(['Summit Roofing']);
    expect(s.canRunMonitor).toBe(false);
    expect(ok(await otherOwner.get(`${B}/overview`)).campaigns).toEqual([]);
    expect((await owner.get(`${B}/overview?status=launched`)).status).toBe(400);
  });

  it('archive withdraws; audit trail covers privileged writes', async () => {
    const c = (await ws(owner)).campaigns[0];
    expect((await staff.post(`${B}/plans/${c.id}/archive`, { expectedVersion: c.version })).status).toBe(403);
    ok(await manager.post(`${B}/plans/${c.id}/archive`, { expectedVersion: c.version }));
    expect((await ws(owner)).campaigns).toEqual([]);
    for (const a of ['marketing.strategy_save', 'marketing.campaign_create', 'marketing.campaign_update', 'marketing.launch_request', 'marketing.creative_approve', 'marketing.post_approve', 'marketing.campaign_archive']) {
      expect(await audits(a), a).toBeGreaterThan(0);
    }
  });
});

describeDb('marketing monitor on the worker tick (run 2)', () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(() => h.close());
  it('runs for every organization and is idempotent per week', async () => {
    const { runScheduledMarketingMonitor } = await import('../../server/ops/studio-tools/marketing/performance');
    const first = await runScheduledMarketingMonitor(h.db, h.cfg, new Date());
    expect(first.organizations).toBeGreaterThanOrEqual(1);
    const again = await runScheduledMarketingMonitor(h.db, h.cfg, new Date());
    expect(again.created).toBe(0);
  });
});
