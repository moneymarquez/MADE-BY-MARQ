import { contentHash } from '../../crypto';

// Marketing Studio pure rules (master brief §7, §4 MB-4.4). No I/O: the
// estimate from owner-entered assumptions, the spend a campaign commits,
// the launch hash the owner approves, and the underperformance rules.

export const PLATFORMS = ['meta', 'google', 'tiktok', 'organic'] as const;
export const OBJECTIVES = ['awareness', 'traffic', 'leads', 'sales', 'engagement'] as const;
export const FORMATS = ['feed', 'stories', 'reels', 'landing', 'organic'] as const;
export const POST_FORMATS = ['feed', 'stories', 'reels', 'organic'] as const;
export const POST_CHANNELS = ['instagram', 'facebook', 'linkedin', 'tiktok', 'google_business', 'other'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABEL: Record<Platform, string> = { meta: 'Meta (Facebook and Instagram)', google: 'Google Ads', tiktok: 'TikTok', organic: 'Organic' };

export interface CampaignBudget {
  platform: string;
  budget_type: 'daily' | 'lifetime' | null;
  budget_minor: number | null;
  start_on: string | null;
  end_on: string | null;
}

const DAY = 86_400_000;
export const usd = (minor: number) => `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;

/** Days a daily budget is committed for: the campaign's dates when both
 *  are set, otherwise 30 (with no end date the spend cap is the stop). */
export function commitmentDays(c: Pick<CampaignBudget, 'start_on' | 'end_on'>): number {
  return c.start_on && c.end_on ? Math.max(1, daysBetween(c.start_on, c.end_on)) : 30;
}

/** The most the campaign can spend under its budget: a daily budget over
 *  its dates (30 days without both), or the whole lifetime budget. What
 *  the owner's cap must cover. */
export function commitmentMinor(c: CampaignBudget): number | null {
  if (c.platform === 'organic') return 0;
  if (c.budget_minor == null || !c.budget_type) return null;
  return c.budget_type === 'daily' ? c.budget_minor * commitmentDays(c) : c.budget_minor;
}

export interface Assumptions { cpcMinor: number | null; ctrBp: number | null; convBp: number | null }

export interface Estimate {
  spendMinor: number | null;
  spendBasis: string;
  clicks: number | null;
  impressions: number | null;
  leads: number | null;
  cplMinor: number | null;
  missing: string[];
}

/** 30-day estimate. Spend from the budget; clicks, impressions and leads
 *  only from the owner's own assumptions (cost per click, click-through
 *  rate, conversion rate). Never a forecast and never a measured value. */
export function estimate30(c: CampaignBudget, a: Assumptions): Estimate {
  let spend: number | null = null;
  let basis = 'No budget set.';
  if (c.platform === 'organic') { spend = 0; basis = 'Organic: no paid budget.'; }
  else if (c.budget_minor != null && c.budget_type === 'daily') { spend = c.budget_minor * 30; basis = 'Daily budget × 30 days.'; }
  else if (c.budget_minor != null && c.budget_type === 'lifetime') {
    if (c.start_on && c.end_on) {
      const d = daysBetween(c.start_on, c.end_on);
      spend = Math.round((c.budget_minor * Math.min(30, d)) / d);
      basis = d <= 30 ? `Lifetime budget over ${d} day${d === 1 ? '' : 's'}.` : `Lifetime budget spread evenly over ${d} days; 30 of them.`;
    } else { spend = c.budget_minor; basis = 'Lifetime budget without dates: assumes all of it could be spent within 30 days.'; }
  }
  const missing = [a.cpcMinor ? null : 'cost per click', a.ctrBp ? null : 'click-through rate', a.convBp ? null : 'conversion rate'].filter((x): x is string => !!x);
  if (spend == null || spend === 0 || missing.length) return { spendMinor: spend, spendBasis: basis, clicks: null, impressions: null, leads: null, cplMinor: null, missing };
  const clicks = Math.floor(spend / a.cpcMinor!);
  const impressions = Math.round(clicks / (a.ctrBp! / 10_000));
  const leads = Math.floor((clicks * a.convBp!) / 10_000);
  return { spendMinor: spend, spendBasis: basis, clicks, impressions, leads, cplMinor: leads > 0 ? Math.round(spend / leads) : null, missing };
}

/** What the owner's launch approval is bound to: the campaign's budget
 *  terms and the spend cap. Any change needs a new approval. */
export function launchHash(c: CampaignBudget & { id: string; name: string; objective: string }, capMinor: number): string {
  return contentHash({ campaign: c.id, name: c.name, platform: c.platform, objective: c.objective, budget_type: c.budget_type, budget_minor: c.budget_minor, start_on: c.start_on, end_on: c.end_on, spend_cap_minor: capMinor });
}

/** Whether a budget change keeps an existing owner authorization: same
 *  platform and a commitment still within the approved cap. An increase
 *  beyond the cap always needs a new approval. */
export function keepsAuthorization(prev: CampaignBudget, next: CampaignBudget, capMinor: number): boolean {
  if (prev.platform !== next.platform) return false;
  // Running longer than approved needs a new approval, even within the cap:
  // an earlier start, a later end, or an end date removed.
  if (next.start_on !== prev.start_on && (!next.start_on || (prev.start_on && next.start_on < prev.start_on))) return false;
  if (next.end_on !== prev.end_on && (!next.end_on || (prev.end_on && next.end_on > prev.end_on))) return false;
  const n = commitmentMinor(next);
  return n != null && n <= capMinor;
}

// ── Performance and the underperformance rules ─────────────────────────

export interface PerfInput {
  /** Recorded advertising spend for the client (null: not visible to this role). */
  spendMinor: number | null;
  /** Inquiries recorded for the period, or null when none were recorded at all. */
  leads: number | null;
  targetCplMinor: number | null;
}

export const cpl = (spend: number | null, leads: number | null) => (spend != null && leads != null && leads > 0 ? Math.round(spend / leads) : null);

export type RuleKey = 'cpl_over_target' | 'spend_no_leads' | 'spend_not_measured' | 'no_target_cpl';
export interface Finding { rule: RuleKey; title: string; detail: string; recommendation: string; evidence: Record<string, number | string | null> }

/** Deterministic rules over recorded data only. No data → no finding. */
export function findings(i: PerfInput, periodLabel: string): Finding[] {
  const out: Finding[] = [];
  if (i.spendMinor == null || i.spendMinor <= 0) return out;
  if (i.leads == null) {
    out.push({ rule: 'spend_not_measured', title: 'Ad spend is recorded but no inquiries are', detail: `${periodLabel}: advertising spend is recorded for this client, but no inquiry numbers were recorded, so cost per lead cannot be calculated.`,
      recommendation: 'Record the client’s weekly inquiries (client record → Portal → Verified numbers), or connect tracking.', evidence: { spend_minor: i.spendMinor, leads: null } });
    return out;
  }
  if (i.leads === 0) {
    out.push({ rule: 'spend_no_leads', title: 'Ad spend with no inquiries', detail: `${periodLabel}: advertising spend is recorded and the recorded inquiries are zero.`,
      recommendation: 'Check the landing page and offer before spending more; a test is proposed as a draft.', evidence: { spend_minor: i.spendMinor, leads: 0 } });
    return out;
  }
  const c = cpl(i.spendMinor, i.leads)!;
  if (i.targetCplMinor == null) {
    out.push({ rule: 'no_target_cpl', title: 'No target cost per lead', detail: `${periodLabel}: cost per lead can be calculated, but the approved strategy has no target to compare it with.`,
      recommendation: 'Set a target cost per lead in the strategy and approve it.', evidence: { spend_minor: i.spendMinor, leads: i.leads, cpl_minor: c } });
  } else if (c > i.targetCplMinor) {
    out.push({ rule: 'cpl_over_target', title: 'Cost per lead is above the target', detail: `${periodLabel}: cost per lead is ${Math.round(((c - i.targetCplMinor) / i.targetCplMinor) * 100)}% above the strategy target.`,
      recommendation: 'Test a different offer or creative before raising any budget; a test is proposed as a draft.', evidence: { spend_minor: i.spendMinor, leads: i.leads, cpl_minor: c, target_cpl_minor: i.targetCplMinor } });
  }
  return out;
}

/** The draft test the monitor proposes for a finding (never executed). */
export function proposedTest(f: Finding, s: { hypotheses: Array<{ hypothesis: string; metric?: string | null }>; offers: string[] }): { hypothesis: string; change: string; successMetric: string } | null {
  if (f.rule !== 'cpl_over_target' && f.rule !== 'spend_no_leads') return null;
  const h = s.hypotheses[0];
  if (h) return { hypothesis: h.hypothesis, change: 'Run the approved strategy’s first test hypothesis as a new creative version against the current one, within the approved spend cap.', successMetric: h.metric?.trim() || 'Cost per lead at or below the target over 14 days' };
  const offer = s.offers[0];
  if (offer) return { hypothesis: `Leading with the offer “${offer}” will lower the cost per lead.`, change: 'Prepare a creative version that leads with this offer and compare it with the current one.', successMetric: 'Cost per lead at or below the target over 14 days' };
  return { hypothesis: 'A clearer offer and call to action on the landing page will raise the inquiry rate.', change: 'Prepare a landing page variant with one offer and one call to action.', successMetric: 'Inquiries per week up with the same spend' };
}

/** Monday on or before a YYYY-MM-DD day. */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * DAY).toISOString().slice(0, 10);
}

/** Weekly buckets covering [fromDate, toDate] for the trend. */
export function buckets(fromDate: string, toDate: string): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (let t = Date.parse(`${fromDate}T00:00:00Z`); t <= Date.parse(`${toDate}T00:00:00Z`); t += 7 * DAY) {
    const from = new Date(t).toISOString().slice(0, 10);
    const end = new Date(Math.min(t + 6 * DAY, Date.parse(`${toDate}T00:00:00Z`))).toISOString().slice(0, 10);
    out.push({ from, to: end });
  }
  return out;
}
