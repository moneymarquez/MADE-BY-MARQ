import { describe, expect, it } from 'vitest';
import {
  allocateOverhead, funnelBy, funnelCounts, funnelRates, growthScore, metricProgress, monthKeys, mrr, projectExpenses, rate, recommendations, scenario, splitByWeights,
  type OppFlags,
} from '../../server/ops/analytics-calc';
import { resolvePeriod } from '../../server/ops/analytics-period';

// Master brief §11/§12: the calculations behind Analytics and Billing, as
// defined in docs/crm/metric-dictionary.md (2026-12-11.1). Synthetic
// numbers only.

const opp = (stage: 0 | 1 | 2 | 3 | 4, extra: Record<string, string> = {}): OppFlags & Record<string, unknown> =>
  ({ conversation: stage >= 1, interested: stage >= 2, meeting: stage >= 3, closed: stage >= 4, ...extra });

describe('rates', () => {
  it('a rate names its denominator and is null (never 0%) without one', () => {
    expect(rate(1, 3, 'calls')).toEqual({ count: 1, denominator: 3, denominator_name: 'calls', rate: 33.3 });
    expect(rate(0, 0, 'calls').rate).toBeNull();
  });

  it('agency funnel counts and stage rates', () => {
    const rows = [opp(0), opp(0), opp(1), opp(1), opp(2), opp(3), opp(4), opp(4)];
    const c = funnelCounts(rows);
    expect(c).toEqual({ dialed: 8, conversation: 6, interested: 4, meeting: 3, closed: 2 });
    const r = funnelRates(c);
    expect(r.contact).toMatchObject({ count: 6, denominator: 8, rate: 75 });
    expect(r.interest).toMatchObject({ count: 4, denominator: 6, rate: 66.7 });
    expect(r.meeting).toMatchObject({ count: 3, denominator: 4, rate: 75 });
    expect(r.meeting_to_close).toMatchObject({ count: 2, denominator: 3, rate: 66.7, denominator_name: 'meetings booked' });
    expect(r.overall).toMatchObject({ count: 2, denominator: 8, rate: 25 });
  });

  it('groups by a dimension, largest first, with missing keys as "Not recorded"', () => {
    const rows = [opp(4, { industry: 'Dental' }), opp(0, { industry: 'Dental' }), opp(1, { industry: 'Roofing' }), opp(0, {})];
    const g = funnelBy(rows, (r) => r.industry as string | undefined);
    expect(g.map((x) => [x.key, x.dialed, x.closed])).toEqual([['Dental', 2, 1], ['Not recorded', 1, 0], ['Roofing', 1, 0]]);
    expect(g[0].rates.overall.rate).toBe(50);
  });

  it('recommends only from samples of at least 20, with evidence', () => {
    const small = [opp(0, { industry: 'A' }), opp(3, { industry: 'B' })];
    const none = recommendations({ counts: funnelCounts(small), byIndustry: funnelBy(small, (r) => r.industry as string), byPitch: [], acquisitionSpendRecorded: true });
    expect(none).toEqual([]);
    const a = Array.from({ length: 20 }, (_, i) => opp(i < 8 ? 3 : 1, { industry: 'Dental' }));
    const b = Array.from({ length: 20 }, (_, i) => opp(i < 2 ? 3 : 1, { industry: 'Roofing' }));
    const rows = [...a, ...b];
    const recs = recommendations({ counts: funnelCounts(rows), byIndustry: funnelBy(rows, (r) => r.industry as string), byPitch: [], acquisitionSpendRecorded: false });
    expect(recs.map((x) => x.kind)).toEqual(['bottleneck', 'industry_priority', 'record_spend']);
    expect(recs[1].text).toContain('"Dental"');
    expect(recs[1].evidence).toContain('40% (8 of 20)');
    expect(recs[0].evidence).toMatch(/of \d+ /);
  });
});

describe('client growth score', () => {
  it('metric progress from baseline toward target, both directions, clamped', () => {
    expect(metricProgress(10, 20, 15)).toBe(50);
    expect(metricProgress(10, 20, 30)).toBe(100);
    expect(metricProgress(10, 20, 5)).toBe(0);
    expect(metricProgress(5, 2, 3)).toBe(66.7); // lower is better (e.g. days to quote)
    expect(metricProgress(10, 20, null)).toBeNull();
    expect(metricProgress(10, 10, 12)).toBeNull();
  });

  it('weights 30/25/15/15/15 when every dimension is measured', () => {
    const s = growthScore([
      { dimension: 'acquisition', applicable: true, metrics: [{ progress: 100 }] },
      { dimension: 'revenue_conversion', applicable: true, metrics: [{ progress: 0 }] },
      { dimension: 'website_ux', applicable: true, metrics: [{ progress: 50 }] },
      { dimension: 'marketing_search', applicable: true, metrics: [{ progress: 50 }] },
      { dimension: 'operations', applicable: true, metrics: [{ progress: 50 }] },
    ]);
    // (30*100 + 25*0 + 45*50) / 100 = 52.5 → 53
    expect(s.score).toBe(53);
    expect(s.confidence).toBe(1);
    expect(s.confidence_label).toBe('high');
    expect(s.bottleneck).toBe('revenue_conversion');
    expect(s.dimensions.map((d) => d.weight)).toEqual([30, 25, 15, 15, 15]);
  });

  it('missing data lowers confidence, not the score', () => {
    const full = growthScore([
      { dimension: 'acquisition', applicable: true, metrics: [{ progress: 80 }] },
      { dimension: 'revenue_conversion', applicable: true, metrics: [{ progress: 80 }] },
    ]);
    // Only 55 of 100 applicable weight has evidence; the score is not dragged toward 0.
    expect(full.score).toBe(80);
    expect(full.confidence).toBe(0.55);
    expect(full.confidence_label).toBe('medium');
    expect(full.missing).toEqual(['website_ux', 'marketing_search', 'operations']);
    // An unmeasured metric (no reading) counts as missing too.
    const unread = growthScore([{ dimension: 'acquisition', applicable: true, metrics: [{ progress: 60 }] }, { dimension: 'operations', applicable: true, metrics: [{ progress: null }] }]);
    expect(unread.score).toBe(60);
    expect(unread.missing).toContain('operations');
  });

  it('non-applicable dimensions are excluded and the weights renormalize', () => {
    const s = growthScore([
      { dimension: 'acquisition', applicable: true, metrics: [{ progress: 40 }] },
      { dimension: 'revenue_conversion', applicable: false, metrics: [{ progress: 100 }] },
      { dimension: 'website_ux', applicable: false, metrics: [] },
      { dimension: 'marketing_search', applicable: false, metrics: [] },
      { dimension: 'operations', applicable: false, metrics: [] },
    ]);
    expect(s.score).toBe(40);
    expect(s.confidence).toBe(1);
    expect(s.excluded).toEqual(['revenue_conversion', 'website_ux', 'marketing_search', 'operations']);
    expect(s.dimensions[0].weight).toBe(100);
    expect(s.dimensions[1]).toMatchObject({ weight: 0, score: null });
  });

  it('no evidence: no score, with the reason, and confidence none', () => {
    const s = growthScore([]);
    expect(s.score).toBeNull();
    expect(s.confidence_label).toBe('none');
    expect(s.reason).toMatch(/No measured evidence/);
  });
});

describe('profitability and billing', () => {
  it('overhead is shared by revenue and adds up exactly', () => {
    const rows = allocateOverhead([{ key: 'A', revenue: 100_00, direct: 20_00 }, { key: 'B', revenue: 200_00, direct: 0 }, { key: 'C', revenue: 0, direct: 5_00 }], 1_000);
    expect(rows.map((r) => r.overhead)).toEqual([333, 667, 0]);
    expect(rows.reduce((s, r) => s + r.overhead, 0)).toBe(1_000);
    expect(rows[0]).toMatchObject({ contribution: 80_00, contribution_margin: 80, after_overhead: 80_00 - 333 });
    expect(rows[2]).toMatchObject({ contribution: -5_00, contribution_margin: null });
  });

  it('splits revenue by weights without losing a cent', () => {
    expect(splitByWeights(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitByWeights(-100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(-100);
    expect(splitByWeights(100, [0, 0])).toEqual([0, 0]);
  });

  it('MRR normalizes cadences to a month', () => {
    expect(mrr([{ cadence: 'monthly', installmentMinor: 1000_00 }, { cadence: 'quarterly', installmentMinor: 3000_00 }, { cadence: 'weekly', installmentMinor: 120_00 }])).toBe(1000_00 + 1000_00 + 520_00);
  });

  it('projects one-off, monthly and yearly expenses only from their own month', () => {
    const months = monthKeys('2026-11', 4);
    expect(months).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    const p = projectExpenses([
      { amount: 100, incurredOn: '2026-12-05', recurrence: 'none' },
      { amount: 10, incurredOn: '2026-12-01', recurrence: 'monthly' },
      { amount: 1000, incurredOn: '2026-01-15', recurrence: 'yearly' },
      { amount: 7, incurredOn: '2025-02-01', recurrence: 'yearly' },
    ], months);
    expect(p).toEqual({ '2026-11': 0, '2026-12': 110, '2027-01': 1010, '2027-02': 17 });
  });

  it('cash-flow scenario applies a collection rate and keeps a running total', () => {
    const rows = scenario(['a', 'b'], { a: 1000, b: 500 }, { a: 300, b: 300 }, 0.5);
    expect(rows).toEqual([{ month: 'a', inflow: 500, outflow: 300, net: 200, cumulative: 200 }, { month: 'b', inflow: 250, outflow: 300, net: -50, cumulative: 150 }]);
  });
});

describe('reporting periods', () => {
  const cfg = { scheduling: { timezone: 'America/Denver' } } as never;
  it('last N days are whole local days ending today, in the business time zone', () => {
    const p = resolvePeriod({ cfg, now: () => new Date('2026-12-11T05:00:00Z') }, { days: '7' });
    // 05:00 UTC is still Dec 10 in Denver.
    expect(p).toMatchObject({ fromDate: '2026-12-04', toDate: '2026-12-10', days: 7, timezone: 'America/Denver' });
    expect(p.from.toISOString()).toBe('2026-12-04T07:00:00.000Z');
    expect(p.to.toISOString()).toBe('2026-12-11T07:00:00.000Z');
  });
  it('custom periods are validated', () => {
    const ctx = { cfg, now: () => new Date('2026-12-11T18:00:00Z') };
    expect(resolvePeriod(ctx, { days: 'custom', from: '2026-11-01', to: '2026-11-30' })).toMatchObject({ days: 30, label: '2026-11-01 to 2026-11-30' });
    expect(() => resolvePeriod(ctx, { days: 'custom', from: '2026-12-01', to: '2026-11-01' })).toThrow(/after/);
    expect(() => resolvePeriod(ctx, { days: 'custom', from: '2026-02-30', to: '2026-03-01' })).toThrow(/YYYY-MM-DD/);
    expect(() => resolvePeriod(ctx, { days: 'custom', from: '2020-01-01', to: '2026-01-01' })).toThrow(/three years/);
  });
});
