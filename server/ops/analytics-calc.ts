// Pure calculations behind Analytics and Billing (master brief §11, §12).
// No database access: every function here takes rows and returns numbers,
// so the definitions in docs/crm/metric-dictionary.md are unit-tested
// directly (tests/ops/analytics-calc.test.ts).

/** A rate with its named denominator. `rate` is a percentage with one
 *  decimal, or null when the denominator is zero (never shown as 0%). */
export interface Rate { count: number; denominator: number; denominator_name: string; rate: number | null }
export function rate(count: number, denominator: number, denominatorName: string): Rate {
  return { count, denominator, denominator_name: denominatorName, rate: denominator > 0 ? Math.round((count / denominator) * 1000) / 10 : null };
}

/** A figure that may be unavailable. `reason` says why, in plain words. */
export interface Figure { value: number | null; reason?: string }
export const figure = (value: number | null, reason?: string): Figure => (value === null ? { value: null, reason: reason ?? 'Not available.' } : { value });

// ── Agency funnel (LIE) ─────────────────────────────────────────────────
export const FUNNEL_STAGES = ['dialed', 'conversation', 'interested', 'meeting', 'closed'] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];
/** One dialed opportunity of the cohort, with the stages it ever reached. */
export interface OppFlags { conversation: boolean; interested: boolean; meeting: boolean; closed: boolean }
export interface FunnelCounts { dialed: number; conversation: number; interested: number; meeting: number; closed: number }

export function funnelCounts(rows: OppFlags[]): FunnelCounts {
  const c: FunnelCounts = { dialed: rows.length, conversation: 0, interested: 0, meeting: 0, closed: 0 };
  for (const r of rows) {
    if (r.conversation) c.conversation++;
    if (r.interested) c.interested++;
    if (r.meeting) c.meeting++;
    if (r.closed) c.closed++;
  }
  return c;
}

export function funnelRates(c: FunnelCounts) {
  return {
    contact: rate(c.conversation, c.dialed, 'businesses dialed'),
    interest: rate(c.interested, c.conversation, 'conversations'),
    meeting: rate(c.meeting, c.interested, 'interested prospects'),
    meeting_to_close: rate(c.closed, c.meeting, 'meetings booked'),
    overall: rate(c.closed, c.dialed, 'businesses dialed'),
  };
}

/** Group cohort rows by a key and compute counts and rates per group,
 *  largest group first. A null key becomes "Not recorded". */
export function funnelBy<T extends OppFlags>(rows: T[], key: (r: T) => string | null | undefined) {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r)?.trim() || 'Not recorded';
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  return [...groups.entries()]
    .map(([k, g]) => { const c = funnelCounts(g); return { key: k, ...c, rates: funnelRates(c) }; })
    .sort((a, b) => b.dialed - a.dialed || a.key.localeCompare(b.key));
}

/** Smallest group size a recommendation may rest on. */
export const MIN_SAMPLE = 20;

export interface Recommendation { kind: string; text: string; evidence: string }
/** Recommendations derived only from the data passed in, each with its
 *  evidence. Below MIN_SAMPLE nothing is recommended. */
export function recommendations(i: {
  counts: FunnelCounts;
  byIndustry: ReturnType<typeof funnelBy>;
  byPitch: ReturnType<typeof funnelBy>;
  acquisitionSpendRecorded: boolean;
}): Recommendation[] {
  const out: Recommendation[] = [];
  const c = i.counts;
  if (c.dialed >= MIN_SAMPLE) {
    const steps: Array<[string, Rate]> = [
      ['dialed → conversation', rate(c.conversation, c.dialed, 'businesses dialed')],
      ['conversation → interested', rate(c.interested, c.conversation, 'conversations')],
      ['interested → meeting', rate(c.meeting, c.interested, 'interested prospects')],
      ['meeting → closed', rate(c.closed, c.meeting, 'meetings booked')],
    ];
    const measurable = steps.filter(([, r]) => r.denominator >= MIN_SAMPLE && r.rate !== null);
    if (measurable.length) {
      const [name, worst] = measurable.reduce((a, b) => (b[1].rate! < a[1].rate! ? b : a));
      out.push({ kind: 'bottleneck', text: `The largest drop is ${name}. Focus coaching and scripts on that step first.`, evidence: `${worst.count} of ${worst.denominator} ${worst.denominator_name} (${worst.rate}%).` });
    }
  }
  const compare = (groups: ReturnType<typeof funnelBy>, what: string) => {
    const big = groups.filter((g) => g.dialed >= MIN_SAMPLE && g.key !== 'Not recorded');
    if (big.length < 2) return;
    const byRate = [...big].sort((a, b) => (b.rates.overall.rate ?? 0) - (a.rates.overall.rate ?? 0) || (b.rates.contact.rate ?? 0) - (a.rates.contact.rate ?? 0));
    const best = byRate[0], worst = byRate[byRate.length - 1];
    const meet = (g: typeof best) => rate(g.meeting, g.dialed, 'businesses dialed');
    const bm = meet(best).rate ?? 0, wm = meet(worst).rate ?? 0;
    if (bm > 0 && bm >= 2 * wm) {
      out.push({ kind: `${what}_priority`, text: `Prioritize the ${what} "${best.key}" over "${worst.key}".`,
        evidence: `Meetings per business dialed: ${bm}% (${best.meeting} of ${best.dialed}) versus ${wm}% (${worst.meeting} of ${worst.dialed}).` });
    }
  };
  compare(i.byIndustry, 'industry');
  compare(i.byPitch, 'pitch');
  if (!i.acquisitionSpendRecorded) {
    out.push({ kind: 'record_spend', text: 'Record acquisition spend (Billing → Expenses, allocation "Acquisition") so customer acquisition cost can be calculated.', evidence: 'No acquisition expense is recorded for this period.' });
  }
  return out;
}

// ── Client growth score ─────────────────────────────────────────────────
export const GROWTH_DIMENSIONS = ['acquisition', 'revenue_conversion', 'website_ux', 'marketing_search', 'operations'] as const;
export type GrowthDimension = (typeof GROWTH_DIMENSIONS)[number];
/** Example weights from the brief; renormalized over applicable dimensions. */
export const GROWTH_WEIGHTS: Record<GrowthDimension, number> = { acquisition: 30, revenue_conversion: 25, website_ux: 15, marketing_search: 15, operations: 15 };

/** Progress of one metric from baseline toward target, 0..100. Works for
 *  "lower is better" targets too (target below baseline). Past the target
 *  is 100; worse than baseline is 0. Null without a current value. */
export function metricProgress(baseline: number, target: number, current: number | null): number | null {
  if (current === null || !Number.isFinite(current) || target === baseline) return null;
  const p = (current - baseline) / (target - baseline);
  return Math.round(Math.min(1, Math.max(0, p)) * 1000) / 10;
}

export interface GrowthInput { dimension: GrowthDimension; applicable: boolean; metrics: Array<{ progress: number | null }> }
export interface GrowthScore {
  score: number | null;
  confidence: number;            // 0..1: share of applicable weight that has evidence
  confidence_label: 'none' | 'low' | 'medium' | 'high';
  dimensions: Array<{ dimension: GrowthDimension; applicable: boolean; weight: number; score: number | null; measured: boolean }>;
  missing: GrowthDimension[];
  excluded: GrowthDimension[];
  bottleneck: GrowthDimension | null;
  reason?: string;
}

/** Weighted score over applicable dimensions that have evidence. A
 *  dimension with no evidence is left out of the score (it does not count
 *  as zero) and lowers confidence instead. Non-applicable dimensions are
 *  excluded from both. */
export function growthScore(input: GrowthInput[]): GrowthScore {
  const dims = GROWTH_DIMENSIONS.map((d) => {
    const x = input.find((i) => i.dimension === d) ?? { dimension: d, applicable: true, metrics: [] };
    const vals = x.metrics.map((m) => m.progress).filter((p): p is number => p !== null);
    const score = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
    return { dimension: d, applicable: x.applicable, raw: GROWTH_WEIGHTS[d], score, measured: x.applicable && score !== null };
  });
  const applicable = dims.filter((d) => d.applicable);
  const totalW = applicable.reduce((s, d) => s + d.raw, 0);
  const measured = applicable.filter((d) => d.measured);
  const measuredW = measured.reduce((s, d) => s + d.raw, 0);
  const confidence = totalW ? Math.round((measuredW / totalW) * 100) / 100 : 0;
  const score = measuredW ? Math.round(measured.reduce((s, d) => s + d.raw * d.score!, 0) / measuredW) : null;
  const label = measuredW === 0 ? 'none' : confidence >= 0.8 ? 'high' : confidence >= 0.5 ? 'medium' : 'low';
  const bottleneck = measured.length ? measured.reduce((a, b) => (b.score! < a.score! ? b : a)).dimension : null;
  return {
    score,
    confidence,
    confidence_label: label,
    dimensions: dims.map((d) => ({ dimension: d.dimension, applicable: d.applicable, weight: d.applicable && totalW ? Math.round((d.raw / totalW) * 1000) / 10 : 0, score: d.applicable ? d.score : null, measured: d.measured })),
    missing: applicable.filter((d) => !d.measured).map((d) => d.dimension),
    excluded: dims.filter((d) => !d.applicable).map((d) => d.dimension),
    bottleneck,
    ...(score === null ? { reason: totalW ? 'No measured evidence yet: add a metric with a baseline, a target and a reading.' : 'Every dimension is switched off for this client.' } : {}),
  };
}

// ── Profitability ───────────────────────────────────────────────────────
export interface MarginRow { key: string; revenue: number; direct: number }
/** Contribution margin per row, then overhead allocated by revenue share
 *  (largest-remainder, so the allocated parts add up to the overhead
 *  exactly). Rows with no revenue get no overhead. */
export function allocateOverhead(rows: MarginRow[], overhead: number) {
  const totalRev = rows.reduce((s, r) => s + Math.max(0, r.revenue), 0);
  const parts = rows.map((r) => (totalRev > 0 ? (Math.max(0, r.revenue) * overhead) / totalRev : 0));
  const floors = parts.map(Math.floor);
  let rest = totalRev > 0 ? overhead - floors.reduce((s, x) => s + x, 0) : 0;
  const order = parts.map((p, i) => [p - Math.floor(p), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rest <= 0) break; floors[i]++; rest--; }
  return rows.map((r, i) => {
    const contribution = r.revenue - r.direct;
    return {
      ...r,
      contribution,
      contribution_margin: r.revenue > 0 ? Math.round((contribution / r.revenue) * 1000) / 10 : null,
      overhead: floors[i],
      after_overhead: contribution - floors[i],
    };
  });
}

/** Split an amount across weights (integers, largest remainder). */
export function splitByWeights(amount: number, weights: number[]): number[] {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (!total) return weights.map(() => 0);
  const parts = weights.map((w) => (Math.max(0, w) * amount) / total);
  const out = parts.map((p) => Math.trunc(p));
  let rest = amount - out.reduce((s, x) => s + x, 0);
  const step = rest >= 0 ? 1 : -1;
  const order = parts.map((p, i) => [Math.abs(p - Math.trunc(p)), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rest === 0) break; out[i] += step; rest -= step; }
  return out;
}

// ── Forecast ────────────────────────────────────────────────────────────
/** Months as YYYY-MM from `start` for `n` months. */
export function monthKeys(start: string, n: number): string[] {
  let [y, m] = start.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

export interface RecurringExpense { amount: number; incurredOn: string; recurrence: 'none' | 'monthly' | 'yearly' }
/** Projected outflow per month: one-off rows in their own month; monthly
 *  rows every month from their first month; yearly rows in their
 *  anniversary month. Only months at or after the row's own month. */
export function projectExpenses(rows: RecurringExpense[], months: string[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(months.map((k) => [k, 0]));
  for (const r of rows) {
    const first = r.incurredOn.slice(0, 7);
    for (const k of months) {
      if (k < first) continue;
      if (r.recurrence === 'none' ? k === first : r.recurrence === 'monthly' ? true : k.slice(5) === first.slice(5)) out[k] += r.amount;
    }
  }
  return out;
}

/** Cash-flow scenario: inflow per month scaled by a collection rate
 *  (0..1), minus projected outflow; with the running total. */
export function scenario(months: string[], inflow: Record<string, number>, outflow: Record<string, number>, collectionRate: number) {
  let running = 0;
  return months.map((k) => {
    const inn = Math.round((inflow[k] ?? 0) * collectionRate);
    const net = inn - (outflow[k] ?? 0);
    running += net;
    return { month: k, inflow: inn, outflow: outflow[k] ?? 0, net, cumulative: running };
  });
}

/** Monthly recurring revenue from recurring plans: a plan's typical
 *  installment normalized to a month by its cadence. */
export const CADENCE_PER_MONTH: Record<string, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3 };
export function mrr(plans: Array<{ cadence: string; installmentMinor: number }>): number {
  return Math.round(plans.reduce((s, p) => s + p.installmentMinor * (CADENCE_PER_MONTH[p.cadence] ?? 0), 0));
}

// ── Speed to lead (MB-8.9; metric dictionary 2026-12-11.2) ──────────────
/** Percentile of numbers with linear interpolation between closest ranks
 *  (the same method as Postgres percentile_cont). Empty input → null. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export interface LeadTiming {
  channel: string | null; createdAt: Date | string; firstAttemptAt: Date | string | null;
  // Run 2 (WS-I) stage timestamps, all optional so older callers still work:
  // in CRM (row created), in-app notification sent, booking; the
  // qualification outcome; and whether the inquiry arrived outside working hours.
  inCrmAt?: Date | string | null; notifiedAt?: Date | string | null; bookedAt?: Date | string | null;
  quality?: 'qualified' | 'disqualified' | 'unknown' | null; afterHours?: boolean;
}
export interface StageMedians { receivedToCrm: number | null; crmToNotified: number | null; notifiedToResponse: number | null; responseToBooking: number | null }
export interface SpeedGroup {
  channel: string; leads: number; contacted: number; notContacted: number;
  medianSeconds: number | null; p90Seconds: number | null; within5Minutes: Rate;
  /** No recorded attempt within the target (never, or later than the target). */
  missed: number; missedRate: Rate;
  afterHours: number; missedAfterHours: number;
  booked: number; bookingRate: Rate;
  quality: { qualified: number; disqualified: number; unknown: number; rate: Rate };
  stages: StageMedians;
}
const SPEED_TARGET_SECONDS = 300;

const gap = (from: Date | string | null | undefined, to: Date | string | null | undefined) =>
  from == null || to == null ? null : Math.max(0, (+new Date(to) - +new Date(from)) / 1000);
const medianOf = (xs: Array<number | null>) => {
  const v = percentile(xs.filter((x): x is number => x !== null), 0.5);
  return v === null ? null : Math.round(v);
};

function speedGroup(channel: string, rows: LeadTiming[]): SpeedGroup {
  const secs = rows.filter((r) => r.firstAttemptAt != null)
    .map((r) => Math.max(0, (+new Date(r.firstAttemptAt!) - +new Date(r.createdAt)) / 1000));
  const round = (x: number | null) => (x === null ? null : Math.round(x));
  const isMissed = (r: LeadTiming) => { const g = gap(r.createdAt, r.firstAttemptAt); return g === null || g > SPEED_TARGET_SECONDS; };
  const missed = rows.filter(isMissed).length;
  const booked = rows.filter((r) => r.bookedAt != null).length;
  const q = { qualified: rows.filter((r) => r.quality === 'qualified').length, disqualified: rows.filter((r) => r.quality === 'disqualified').length };
  return {
    channel, leads: rows.length, contacted: secs.length, notContacted: rows.length - secs.length,
    medianSeconds: round(percentile(secs, 0.5)), p90Seconds: round(percentile(secs, 0.9)),
    within5Minutes: rate(secs.filter((x) => x <= SPEED_TARGET_SECONDS).length, secs.length, 'leads contacted'),
    missed, missedRate: rate(missed, rows.length, 'leads received'),
    afterHours: rows.filter((r) => r.afterHours).length, missedAfterHours: rows.filter((r) => r.afterHours && isMissed(r)).length,
    booked, bookingRate: rate(booked, rows.length, 'leads received'),
    quality: { ...q, unknown: rows.length - q.qualified - q.disqualified, rate: rate(q.qualified, q.qualified + q.disqualified, 'leads with a qualification outcome') },
    stages: {
      receivedToCrm: medianOf(rows.map((r) => gap(r.createdAt, r.inCrmAt))),
      crmToNotified: medianOf(rows.map((r) => gap(r.inCrmAt ?? r.createdAt, r.notifiedAt))),
      notifiedToResponse: medianOf(rows.map((r) => gap(r.notifiedAt, r.firstAttemptAt))),
      responseToBooking: medianOf(rows.map((r) => gap(r.firstAttemptAt, r.bookedAt))),
    },
  };
}

/** True when `at` falls outside the working days and hours (minutes after
 *  local midnight) in `timezone`. */
export function outsideHours(at: Date | string, rules: { timezone: string; dayStart: number; dayEnd: number; days: number[] }): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: rules.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(at)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  const iso = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[parts.weekday] ?? 0;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return !rules.days.includes(iso) || minutes < rules.dayStart || minutes >= rules.dayEnd;
}

/** Time from a lead's creation to its first recorded contact attempt:
 *  median and 90th percentile over the leads that were attempted, overall
 *  and per channel. Leads with no attempt yet are counted as not contacted
 *  and left out of the times (they have no time to measure). */
export function speedToLead(rows: LeadTiming[]) {
  const by = new Map<string, LeadTiming[]>();
  for (const r of rows) {
    const k = r.channel?.trim() || 'Not recorded';
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return {
    targetSeconds: SPEED_TARGET_SECONDS,
    // LIE prospects arrive in bulk from discovery runs, not as inquiries, so
    // they appear per channel but stay out of the headline figures.
    overall: speedGroup('All channels', rows.filter((r) => r.channel !== 'lie_prospecting')),
    byChannel: [...by.entries()].map(([k, v]) => speedGroup(k, v)).sort((a, b) => b.leads - a.leads || a.channel.localeCompare(b.channel)),
  };
}
