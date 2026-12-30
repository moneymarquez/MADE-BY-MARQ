import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { breakdownTotal, hashVersion, CATALOG, normalizeContent } from '../../server/ops/catalog';
import { QUICK_WINS, quickWinRows } from '../../server/ops/quick-wins';

// Quick Wins packages and package terms on catalog versions (migration 0055).
// Synthetic clients only. The three prices are the owner's ($500/$750/$1,000);
// everything else loads as a draft the owner edits and approves.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'On launch', percent: 50, dueDays: 14 }];

describe('package terms and cost breakdown (pure)', () => {
  it('the three packages carry the owner’s prices, deliverables, exclusions, turnaround and revisions', () => {
    const rows = quickWinRows();
    expect(rows.map((r) => [r.code, r.content.priceMinMinor, r.content.priceMaxMinor])).toEqual([['QW-STARTER', 50_000, 50_000], ['QW-BOOKING', 75_000, 75_000], ['QW-SOCIAL', 100_000, 100_000]]);
    for (const r of rows) {
      const t = r.content.terms!;
      expect(t.deliverables!.length).toBeGreaterThan(2);
      expect(t.exclusions!.length).toBeGreaterThan(2);
      expect(t).toMatchObject({ feeType: 'one_time', interval: null, revisionRounds: 2, turnaroundMinDays: expect.any(Number) });
      // Third-party amounts and labor nobody confirmed are unknown, not zero.
      expect(t.thirdPartyFees!.every((f) => f.amountMinor === null && f.paidBy === 'client')).toBe(true);
      expect(breakdownTotal(r.content.costBreakdown!)).toEqual({ totalMinor: null, unknown: [expect.stringMatching(/Build and launch/)] });
    }
    expect(QUICK_WINS.map((q) => q.turnaround[0])).toEqual([5, 7, 10]);
  });

  it('the estimate follows the breakdown: its total when known, none while a part is unknown', () => {
    const known = normalizeContent(CATALOG, { costBreakdown: [{ label: 'Labor', kind: 'labor', amountMinor: 20_000 }, { label: 'Theme', kind: 'software', amountMinor: 5_000 }] });
    expect(known.costEstimateMinor).toBe(25_000);
    const partial = normalizeContent(CATALOG, { costBreakdown: [{ label: 'Labor', kind: 'labor', amountMinor: null }, { label: 'Theme', kind: 'software', amountMinor: 5_000 }] });
    expect(partial.costEstimateMinor).toBeNull();
    expect(() => normalizeContent(CATALOG, { costEstimateMinor: 5_000, costBreakdown: [{ label: 'Labor', kind: 'labor', amountMinor: null }] })).toThrow(/unknown \(Labor\)/);
    expect(() => normalizeContent(CATALOG, { costEstimateMinor: 1, costBreakdown: [{ label: 'Labor', kind: 'labor', amountMinor: 2 }] })).toThrow(/must equal/);
  });

  it('checks fee type, interval and turnaround', () => {
    expect(() => normalizeContent(CATALOG, { terms: { feeType: 'recurring', interval: null } })).toThrow(/needs an interval/);
    expect(() => normalizeContent(CATALOG, { terms: { feeType: 'one_time', interval: 'month' } })).toThrow(/Only a recurring fee/);
    expect(() => normalizeContent(CATALOG, { terms: { turnaroundMinDays: 9, turnaroundMaxDays: 3 } })).toThrow(/turnaround minimum/);
    expect(normalizeContent(CATALOG, { terms: { feeType: 'recurring', interval: 'month' } }).terms).toEqual({ feeType: 'recurring', interval: 'month' });
  });

  it('versions without terms keep the hash they were approved with', () => {
    const parent = { code: 'X-1', name: 'X', family_key: 'f', phase: null, complexity: null, unit: null };
    const before = normalizeContent(CATALOG, { priceMinMinor: 100 });
    const { terms: _t, costBreakdown: _c, ...old } = before;
    expect(hashVersion(CATALOG, parent, before)).toBe(hashVersion(CATALOG, parent, old));
    expect(hashVersion(CATALOG, parent, normalizeContent(CATALOG, { priceMinMinor: 100, terms: { revisionRounds: 2 } }))).not.toBe(hashVersion(CATALOG, parent, before));
  });
});

describeDb('Quick Wins in the catalog and the proposal builder', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  const approvalFor = async (subjectId: string) => (ok(await owner.get('/api/approvals')) as Array<any>).find((a) => a.kind === 'catalog_version' && a.subject_id === subjectId);
  const pricing = async (s: Session = owner) => ok(await s.get('/api/billing/pricing'));
  const qw = async (code: string, s: Session = owner) => (await pricing(s)).items.find((x: any) => x.code === code);

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    await owner.stepUp();
  });
  afterAll(async () => { await h?.close(); });

  it('loads as drafts through the import: manager dry run, owner applies, nothing usable yet', async () => {
    expect((await staff.post('/api/catalog/quick-wins/dry-run', {})).status).toBe(403);
    const dry = ok(await manager.post('/api/catalog/quick-wins/dry-run', {}), 'dry run');
    expect(dry.manifest).toMatchObject({ accepted: 3, creates: 3, rejected: [], families_to_create: ['quick_wins'] });
    expect((await manager.post(`/api/catalog/import/${dry.batchId}/apply`, {})).status).toBe(403);
    ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {}), 'apply');
    // Loading again changes nothing: the drafts are open for the owner.
    const again = ok(await manager.post('/api/catalog/quick-wins/dry-run', {})).manifest;
    expect(again.accepted).toBe(0);
    expect(again.rejected.map((r: any) => [r.code, r.reason])).toEqual(['QW-STARTER', 'QW-BOOKING', 'QW-SOCIAL'].map((c) => [c, expect.stringMatching(/open draft/)]));
    const s = await qw('QW-STARTER');
    expect(s).toMatchObject({ family: 'Quick Wins', approved: null, draft: { status: 'draft', pending_approval: false, price_min_minor: 50000, terms: { revisionRounds: 2, turnaroundMinDays: 5 } } });
    expect(s.draft.cost_breakdown).toEqual([expect.objectContaining({ kind: 'labor', amountMinor: null })]);
  });

  it('the owner approves a package; then it prices into a proposal at its approved price, and its margin is incomplete, not zero', async () => {
    const versions: Record<string, string> = {};
    for (const code of ['QW-STARTER', 'QW-BOOKING']) {
      const it = await qw(code);
      ok(await manager.post(`/api/catalog/versions/${it.draft.id}/submit`, {}), `submit ${code}`);
      expect((await qw(code)).draft.pending_approval).toBe(true);
      const a = await approvalFor(it.draft.id);
      expect(ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe('approved');
      versions[code] = it.draft.id;
    }
    const s = await qw('QW-STARTER');
    expect(s.approved).toMatchObject({ terms: { deliverables: expect.arrayContaining([expect.stringMatching(/3 mobile-friendly pages/)]) } });
    expect(s.estimated_margin).toMatchObject({ value: null, reason: expect.stringMatching(/Incomplete: unknown cost for Build and launch/) });
    expect(s.unknown_costs).toHaveLength(1);
    // Managers see the package but never its costs.
    const m = await qw('QW-STARTER', manager);
    expect(m.approved.cost_breakdown).toBeUndefined();
    expect(m.approved.terms.exclusions.length).toBeGreaterThan(2);

    const lead = ok(await manager.post('/api/leads', { businessName: 'Quick Wins Synthetic Co', contactName: 'Robin Synthetic', contactEmail: 'robin@qw-synthetic.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const src = ok(await manager.get(`/api/engagements/${conv.engagementId}/proposal-builder`));
    expect(src.catalog.filter((c: any) => c.code.startsWith('QW-')).map((c: any) => [c.code, c.usable, c.priceMinMinor])).toEqual([
      ['QW-BOOKING', true, 75_000], ['QW-SOCIAL', false, null], ['QW-STARTER', true, 50_000]]);
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposal-options`, {
      currency: 'usd', scope: 'Quick Wins', paymentPlan: HALF,
      options: [{ name: 'Starter', lines: [{ catalogVersionId: versions['QW-STARTER'], quantity: 1 }] }, { name: 'Booking', lines: [{ catalogVersionId: versions['QW-BOOKING'], quantity: 1 }] }],
    }), 'proposal');
    expect(p.options.map((o: any) => o.totalMinor)).toEqual([50_000, 75_000]);
    // The draft package cannot be used.
    const draft = (await qw('QW-SOCIAL')).draft.id;
    const bad = await manager.post(`/api/engagements/${conv.engagementId}/proposal-options/preview`, { currency: 'usd', scope: 'x', paymentPlan: HALF, options: [{ name: 'Social', lines: [{ catalogVersionId: draft, quantity: 1 }] }] });
    expect(bad.status).toBe(422);
    // The owner's cost view names the unknown part instead of a zero cost.
    const costs = ok(await owner.get(`/api/proposals/${p.id}/costs`));
    expect(costs.options[0]).toMatchObject({ costMinor: null, marginMinor: null, unknownCosts: [{ code: 'QW-STARTER', label: expect.stringMatching(/Build and launch/) }] });
  });
});
