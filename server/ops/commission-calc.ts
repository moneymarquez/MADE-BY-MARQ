// Pure commission rules (MB-4.6 referral commissions, MB-13.15
// compensation). No database: rows in, lines out, unit-tested in
// tests/ops/ws-i.test.ts. Money is integer minor units (USD cents).

export interface PaymentRow {
  id: string; clientId: string; kind: 'payment' | 'refund'; amountMinor: number;
  /** Local business day of the ledger entry (YYYY-MM-DD). */
  day: string; occurredAt: string;
  /** This payment is the client's first payment ever (flat rules pay once). */
  firstPaymentOfClient: boolean;
}
export interface RuleRow { version: number; kind: 'percentage' | 'flat'; percentBp: number | null; flatMinor: number | null; effectiveFrom: string }
export interface CommissionLine {
  paymentId: string; clientId: string; day: string; occurredAt: string; kind: 'payment' | 'refund';
  basisMinor: number; ruleVersion: number; rule: string; commissionMinor: number;
}

/** The rule version in effect on a day: the latest effective date on or
 *  before it; on the same date the higher version wins. */
export function ruleOn<T extends { version: number; effectiveFrom: string }>(rules: T[], day: string): T | null {
  let best: T | null = null;
  for (const r of rules) {
    if (r.effectiveFrom > day) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom || (r.effectiveFrom === best.effectiveFrom && r.version > best.version)) best = r;
  }
  return best;
}

/** Round half away from zero, so a refund claws back exactly what its payment earned. */
export const roundMinor = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

export const describeRule = (r: Pick<RuleRow, 'kind' | 'percentBp' | 'flatMinor'>) =>
  r.kind === 'percentage' ? `${(r.percentBp ?? 0) / 100}% of each payment` : `$${((r.flatMinor ?? 0) / 100).toFixed(2)} on the first payment`;

/** Commission lines for one payee's attributed clients. Percentage rules
 *  earn on every payment and are reduced by refunds; flat rules earn once,
 *  on the client's first payment, and are not clawed back. A payment with
 *  no rule in effect earns nothing (and produces no line). */
export function commissionLines(payments: PaymentRow[], rules: RuleRow[]): CommissionLine[] {
  const out: CommissionLine[] = [];
  for (const p of [...payments].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id))) {
    const r = ruleOn(rules, p.day);
    if (!r) continue;
    let c = 0;
    if (r.kind === 'percentage') c = roundMinor((p.amountMinor * (r.percentBp ?? 0)) / 10_000);
    else if (p.kind === 'payment' && p.firstPaymentOfClient) c = r.flatMinor ?? 0;
    else continue;
    out.push({ paymentId: p.id, clientId: p.clientId, day: p.day, occurredAt: p.occurredAt, kind: p.kind, basisMinor: p.amountMinor, ruleVersion: r.version, rule: describeRule(r), commissionMinor: c });
  }
  return out;
}

export const sumMinor = (lines: Array<{ commissionMinor: number }>) => lines.reduce((s, l) => s + l.commissionMinor, 0);

/** Earned − paid out (voided payouts excluded by the caller). */
export function balance(earnedMinor: number, paidMinor: number) {
  return { earnedMinor, paidMinor, owedMinor: earnedMinor - paidMinor };
}
