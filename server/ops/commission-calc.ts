// Pure commission rules (MB-4.6 referral commissions, MB-13.15
// compensation). No database: rows in, lines out, unit-tested in
// tests/ops/ws-i.test.ts. Money is integer minor units (USD cents).

/** A ledger money entry of an attributed client. `payment` is money in;
 *  `refund` and `dispute` (the final debit of a LOST dispute, migration
 *  0022) are money given back and are negative. Dispute holds and releases
 *  are not passed in: an open dispute changes nothing, a won one nets to 0. */
export type MoneyKind = 'payment' | 'refund' | 'dispute';
export interface PaymentRow {
  id: string; clientId: string; kind: MoneyKind; amountMinor: number;
  /** The billing installment the entry belongs to (ledger subject_id): a
   *  refund or lost dispute reverses the payments of its own installment. */
  installmentId: string;
  /** Local business day of the ledger entry (YYYY-MM-DD). */
  day: string; occurredAt: string;
  /** This payment is the client's first payment ever (flat rules pay once). */
  firstPaymentOfClient: boolean;
}
export interface RuleRow { version: number; kind: 'percentage' | 'flat'; percentBp: number | null; flatMinor: number | null; effectiveFrom: string }
export interface CommissionLine {
  paymentId: string; clientId: string; day: string; occurredAt: string; kind: MoneyKind;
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

/** round(a × b / c) half away from zero, exact for any integer minor units. */
function mulDivRound(a: number, b: number, c: number): number {
  const num = BigInt(a) * BigInt(b);
  const den = BigInt(c);
  const neg = (num < 0n) !== (den < 0n);
  const an = num < 0n ? -num : num;
  const ad = den < 0n ? -den : den;
  const q = (2n * an + ad) / (2n * ad);
  return Number(neg ? -q : q);
}

/** Commission lines for one payee's attributed clients.
 *
 *  Earning: a payment earns under the rule in effect on ITS local day.
 *  Percentage rules earn on every payment; flat rules earn once, on the
 *  client's first payment. A payment with no rule in effect earns nothing
 *  (and produces no line).
 *
 *  Reversal (refund, or the final debit of a lost dispute): it reverses
 *  what the payments of the SAME installment earned, pro rata to the share
 *  of those payments given back, whatever rule is in effect on the refund
 *  day (a later rate change never changes a claw-back). This applies to
 *  flat commissions too: a fully refunded or charged-back first payment no
 *  longer earns its bounty. Reversals are cumulative and capped: the money
 *  given back on an installment counts at most once up to what was paid
 *  (a refund after a lost dispute of the same money reverses nothing
 *  more), and the running total is rounded, so partial refunds that add up
 *  to the whole payment reverse exactly what it earned. A reversal on an
 *  installment none of whose payments earned produces no line. */
export function commissionLines(payments: PaymentRow[], rules: RuleRow[]): CommissionLine[] {
  const out: CommissionLine[] = [];
  const inst = new Map<string, { paidMinor: number; earnedMinor: number; reversedMinor: number; clawedMinor: number; ruleVersion: number; rule: string; earning: boolean }>();
  for (const p of [...payments].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id))) {
    if (p.kind === 'payment') {
      const st = inst.get(p.installmentId) ?? { paidMinor: 0, earnedMinor: 0, reversedMinor: 0, clawedMinor: 0, ruleVersion: 0, rule: '', earning: false };
      inst.set(p.installmentId, st);
      st.paidMinor += Math.max(0, p.amountMinor);
      const r = ruleOn(rules, p.day);
      if (!r) continue;
      let c = 0;
      if (r.kind === 'percentage') c = roundMinor((p.amountMinor * (r.percentBp ?? 0)) / 10_000);
      else if (p.firstPaymentOfClient) c = r.flatMinor ?? 0;
      else continue;
      st.earnedMinor += c;
      st.earning = true;
      st.ruleVersion = r.version;
      st.rule = describeRule(r);
      out.push({ paymentId: p.id, clientId: p.clientId, day: p.day, occurredAt: p.occurredAt, kind: p.kind, basisMinor: p.amountMinor, ruleVersion: r.version, rule: st.rule, commissionMinor: c });
      continue;
    }
    const st = inst.get(p.installmentId);
    if (!st || !st.earning || st.paidMinor <= 0) continue;
    const back = Math.min(Math.abs(p.amountMinor), st.paidMinor - st.reversedMinor);
    if (back <= 0) continue;
    st.reversedMinor += back;
    const target = mulDivRound(st.earnedMinor, st.reversedMinor, st.paidMinor);
    const c = -(target - st.clawedMinor);
    st.clawedMinor = target;
    out.push({ paymentId: p.id, clientId: p.clientId, day: p.day, occurredAt: p.occurredAt, kind: p.kind, basisMinor: p.amountMinor, ruleVersion: st.ruleVersion,
      rule: `${p.kind === 'dispute' ? 'Lost dispute' : 'Refund'}: reverses what the payment earned (${st.rule})`, commissionMinor: c });
  }
  return out;
}

export const sumMinor = (lines: Array<{ commissionMinor: number }>) => lines.reduce((s, l) => s + l.commissionMinor, 0);

/** Earned − paid out (voided payouts excluded by the caller). */
export function balance(earnedMinor: number, paidMinor: number) {
  return { earnedMinor, paidMinor, owedMinor: earnedMinor - paidMinor };
}
