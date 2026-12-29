import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess } from './authz';
import { audit } from './audit';
import { conflict, notFound, unprocessable } from './errors';
import { contentHash } from './crypto';
import { CATALOG, isUsable, type Terms } from './catalog';
import {
  commercialFor, isRecurring, lockEngagementForProposal, needsOwnerConfirmation, priceProposal, setOptionSubmitGate, storeProposalVersion,
  type OptionLine, type PlanStep, type ProposalOption,
} from './commercial';

// Catalog-driven proposal builder (DEV-132; spec 12 §7; D-28).
//
// - A proposal version can carry up to three options. Each option is a list
//   of lines; each line names an owner-approved catalog item version (or a
//   diagnostic recommendation that names a catalog item) and a quantity.
//   The browser never sends a price or a total: the unit price is the
//   approved version's price (its minimum, or its maximum when the builder
//   asks for the top of an approved range), and totals and installments are
//   computed here with the existing priceProposal, per option.
// - Only client services (audience `client_service`) whose version is
//   approved, unchanged since approval and priced can be used.
// - Submit is blocked by an unresolved diagnostic blocker, a line whose
//   catalog prerequisite is missing from the same option, or a zero total.
// - At owner approval every line's price is checked against the catalog
//   again. A price that is no longer the approved catalog price needs the
//   owner's explicit confirmation of that line, recorded on the version.
// - A version without options behaves exactly as before (commercial.ts).

export const MAX_OPTIONS = 3;
export const DEFAULT_OPTION_NAMES = ['Essential', 'Growth', 'Scale'] as const;

export interface CustomLineInput { name: string; description?: string | null; unitMinor: number; feeType: 'one_time' | 'setup' | 'recurring'; interval?: 'month' | 'year' | null; reason: string; deliverables?: string[] }
export interface OptionLineInput {
  catalogVersionId?: string; recommendationId?: string; custom?: CustomLineInput; quantity: number; pricePoint?: 'min' | 'max';
  /** A price instead of the catalog price; the owner confirms it at approval. */
  override?: { unitMinor: number; reason: string } | null;
  /** A discount (percent or amount); the owner confirms it at approval. */
  discount?: { percent?: number | null; amountMinor?: number | null; reason: string } | null;
}
export interface OptionInput { name: string; summary?: string | null; lines: OptionLineInput[] }
export interface OptionsProposalInput { currency: string; scope: string; internalNotes?: string; expiresAt?: string | null; paymentPlan: PlanStep[]; options: OptionInput[] }

type CatalogVersionRow = {
  id: string; item_id: string; version: number; status: string; content_hash: string; currency: string;
  price_min_minor: string | null; price_max_minor: string | null; dependencies: string[]; terms: Terms | null;
  code: string; name: string; unit: string | null; audience: string; active: boolean;
};

async function loadCatalogVersion(q: Queryable, orgId: string, versionId: string) {
  return one<CatalogVersionRow>(q, `select v.id, v.item_id, v.version, v.status, v.content_hash, v.currency, v.price_min_minor, v.price_max_minor, v.dependencies, v.terms,
      i.code, i.name, i.unit, i.audience, i.active
    from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where v.id=$1 and v.organization_id=$2`, [versionId, orgId]);
}

/** The approved catalog price for a price point (null: no price). */
function catalogPrice(v: Pick<CatalogVersionRow, 'price_min_minor' | 'price_max_minor'>, point: 'min' | 'max'): number | null {
  const min = v.price_min_minor == null ? null : Number(v.price_min_minor);
  const max = v.price_max_minor == null ? null : Number(v.price_max_minor);
  return point === 'max' ? max ?? min : min ?? max;
}

/** Why a catalog version cannot go into a proposal, or null when it can. */
async function refusal(q: Queryable, orgId: string, v: CatalogVersionRow | null | undefined, currency: string): Promise<{ code: string; message: string } | null> {
  if (!v) return { code: 'not_in_catalog', message: 'That catalog item version does not exist.' };
  if (v.audience !== 'client_service') return { code: 'not_client_service', message: `${v.code} is a Made by Marq internal build, not a client service.` };
  const u = await isUsable(q, CATALOG, v.id, orgId);
  if (!u.usable) return { code: 'not_usable', message: `${v.code} cannot be used in a proposal: ${u.reason}.` };
  if (catalogPrice(v, 'min') == null) return { code: 'no_approved_price', message: `${v.code} has no owner-approved price. Prices are never invented; ask the owner to approve one in the catalog.` };
  if (v.unit === 'pct_ad_spend') return { code: 'unpriceable_unit', message: `${v.code} is priced as a percentage of ad spend and cannot be a fixed proposal line.` };
  if (v.currency !== currency) return { code: 'currency_mismatch', message: `${v.code} is priced in ${v.currency.toUpperCase()}, not ${currency.toUpperCase()}.` };
  return null;
}

async function approvedVersionFor(q: Queryable, orgId: string, code: string) {
  return one<{ id: string }>(q, `select v.id from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id
    where i.organization_id=$1 and i.code=$2 and v.status='approved'`, [orgId, code]);
}

const MAX_LINE_MINOR = 100_000_000; // $1,000,000 per unit: a typo guard, not a business rule

/** Applies an owner-authorized override and a discount to a priced line. */
function adjust(line: OptionLine, l: OptionLineInput, where: Record<string, number>): OptionLine {
  let unit = line.unitMinor;
  if (l.override) {
    const reason = l.override.reason?.trim();
    if (!reason) throw unprocessable('reason_required', 'A price override needs a reason.', where);
    if (!Number.isInteger(l.override.unitMinor) || l.override.unitMinor < 0 || l.override.unitMinor > MAX_LINE_MINOR) throw unprocessable('bad_price', 'An override price is a whole number of cents.', where);
    unit = l.override.unitMinor;
    line.override = { unitMinor: unit, reason };
  }
  const gross = unit * line.quantity;
  let off = 0;
  if (l.discount) {
    const reason = l.discount.reason?.trim();
    if (!reason) throw unprocessable('reason_required', 'A discount needs a reason.', where);
    const pct = l.discount.percent ?? null, amt = l.discount.amountMinor ?? null;
    if ((pct == null) === (amt == null)) throw unprocessable('bad_discount', 'A discount is either a percent or an amount.', where);
    if (pct != null && (!Number.isInteger(pct) || pct < 1 || pct > 100)) throw unprocessable('bad_discount', 'A discount percent is a whole number from 1 to 100.', where);
    if (amt != null && (!Number.isInteger(amt) || amt < 1 || amt > gross)) throw unprocessable('bad_discount', 'A discount amount is more than zero and no more than the line.', where);
    off = pct != null ? Math.round((gross * pct) / 100) : amt!;
    line.discount = { percent: pct, amountMinor: amt, reason };
  }
  return { ...line, unitMinor: unit, amountMinor: gross - off, discountMinor: off };
}

/** A custom service line for a larger engagement: priced by hand, and
 *  always confirmed by the owner at approval. */
function customLine(l: OptionLineInput, li: number, where: Record<string, number>): OptionLine {
  const c = l.custom!;
  const name = c.name?.trim();
  const reason = c.reason?.trim();
  if (!name || name.length > 200) throw unprocessable('bad_custom', 'A custom line needs a name (up to 200 characters).', where);
  if (!reason) throw unprocessable('reason_required', 'A custom line needs a reason (why it isn’t a catalog service).', where);
  if (!Number.isInteger(c.unitMinor) || c.unitMinor < 0 || c.unitMinor > MAX_LINE_MINOR) throw unprocessable('bad_price', 'A custom line price is a whole number of cents.', where);
  if (c.feeType === 'recurring' && !c.interval) throw unprocessable('bad_custom', 'A recurring custom line needs an interval (month or year).', where);
  if (l.override) throw unprocessable('bad_custom', 'A custom line is already priced by hand; it has no override.', where);
  const base: OptionLine = {
    key: `line-${li + 1}`, kind: 'custom', catalogItemId: '', catalogVersionId: '', catalogVersion: 0, catalogHash: '',
    code: 'CUSTOM', name, unit: 'flat', quantity: l.quantity, pricePoint: 'min', unitMinor: c.unitMinor, amountMinor: c.unitMinor * l.quantity,
    requires: [], recommendationId: null, listUnitMinor: null, override: null,
    feeType: c.feeType, interval: c.feeType === 'recurring' ? c.interval! : null,
    terms: { summary: c.description?.trim() || null, deliverables: (c.deliverables ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 30), exclusions: [], turnaroundMinDays: null, turnaroundMaxDays: null, revisionRounds: null },
  };
  return { ...adjust(base, { ...l, override: null }, where), override: null, customReason: reason };
}

/** One-time and setup fees go through the installment plan; recurring fees
 *  are summed per interval and billed separately. */
export function priceOption(key: string, name: string, summary: string | null, lines: OptionLine[], plan: PlanStep[]): ProposalOption {
  const once = lines.filter((x) => !isRecurring(x));
  const priced = priceProposal(once.length ? once.map((x) => ({ description: x.name, quantity: 1, unitMinor: x.amountMinor })) : [{ description: 'none', quantity: 1, unitMinor: 0 }], plan);
  const rec = new Map<'month' | 'year', number>();
  for (const x of lines.filter(isRecurring)) rec.set(x.interval ?? 'month', (rec.get(x.interval ?? 'month') ?? 0) + x.amountMinor);
  return { key, name, summary, lines, totalMinor: priced.totalMinor, installments: priced.installments, ...(rec.size ? { recurring: [...rec].map(([interval, amountMinor]) => ({ interval, amountMinor })) } : {}) };
}

/** Resolves and prices every option on the server. Throws 422 for a line
 *  that cannot be used; the plan and quantities are checked by priceProposal. */
export async function resolveOptions(q: Queryable, orgId: string, clientId: string, currency: string, plan: PlanStep[], input: OptionInput[]): Promise<ProposalOption[]> {
  if (!input.length || input.length > MAX_OPTIONS) throw unprocessable('option_count', `A proposal has one to ${MAX_OPTIONS} options.`);
  const names = new Set<string>();
  const out: ProposalOption[] = [];
  for (const [oi, o] of input.entries()) {
    const name = o.name.trim();
    if (names.has(name.toLowerCase())) throw unprocessable('duplicate_option', `Two options are named “${name}”.`);
    names.add(name.toLowerCase());
    const lines: OptionLine[] = [];
    for (const [li, l] of o.lines.entries()) {
      let versionId = l.catalogVersionId ?? null;
      let recommendationId: string | null = null;
      if (l.recommendationId) {
        const r = await one<{ id: string; item_kind: string; item_code: string | null; decision: string }>(q,
          `select r.id, r.item_kind, r.item_code, r.decision from ops.diagnostic_recommendations r join ops.diagnostics d on d.id=r.diagnostic_id
           where r.id=$1 and r.organization_id=$2 and d.client_id=$3`, [l.recommendationId, orgId, clientId]);
        if (!r) throw unprocessable('not_a_recommendation', 'That recommendation is not part of this client’s diagnostic.');
        if (r.decision === 'excluded') throw unprocessable('excluded_recommendation', 'That recommendation was excluded in the diagnostic.');
        if (r.item_kind !== 'service' || !r.item_code) throw unprocessable('no_catalog_item', 'That recommendation does not name a catalog service.');
        const v = await approvedVersionFor(q, orgId, r.item_code);
        if (!v) throw unprocessable('not_usable', `${r.item_code} has no approved catalog version yet; the owner approves it in the catalog first.`);
        versionId = v.id;
        recommendationId = r.id;
      }
      if (l.custom) {
        if (versionId) throw unprocessable('custom_and_catalog', 'A line is either a catalog service or a custom line, not both.');
        lines.push(customLine(l, li, { option: oi + 1, line: li + 1 }));
        continue;
      }
      if (!versionId) throw unprocessable('no_catalog_item', 'Each line names a catalog item version, a recommendation or a custom line.');
      const v = await loadCatalogVersion(q, orgId, versionId);
      const why = await refusal(q, orgId, v, currency);
      if (why) throw unprocessable(why.code, why.message, { option: oi + 1, line: li + 1 });
      if (lines.some((x) => x.catalogItemId === v!.item_id)) throw unprocessable('duplicate_line', `${v!.code} is already in “${name}”; change its quantity instead.`);
      const point = l.pricePoint ?? 'min';
      const listUnitMinor = catalogPrice(v!, point)!;
      const deps = v!.dependencies ?? [];
      const known = deps.length ? await many<{ code: string }>(q, `select code from ops.catalog_items where organization_id=$1 and code = any($2) and audience='client_service'`, [orgId, deps]) : [];
      const t = v!.terms;
      const feeType = t?.feeType ?? (v!.unit === 'per_month' ? 'recurring' : 'one_time');
      lines.push(adjust({
        key: `line-${li + 1}`, kind: 'catalog', catalogItemId: v!.item_id, catalogVersionId: v!.id, catalogVersion: v!.version, catalogHash: v!.content_hash,
        code: v!.code, name: v!.name, unit: v!.unit ?? 'flat', quantity: l.quantity, pricePoint: point, unitMinor: listUnitMinor, amountMinor: listUnitMinor * l.quantity,
        requires: known.map((k) => k.code).sort(), recommendationId, listUnitMinor,
        feeType, interval: feeType === 'recurring' ? (t?.interval ?? 'month') : null,
        terms: t ? { summary: t.summary ?? null, deliverables: t.deliverables ?? [], exclusions: t.exclusions ?? [], turnaroundMinDays: t.turnaroundMinDays ?? null, turnaroundMaxDays: t.turnaroundMaxDays ?? null, revisionRounds: t.revisionRounds ?? null } : null,
      }, l, { option: oi + 1, line: li + 1 }));
    }
    out.push(priceOption(`option-${oi + 1}`, name, o.summary?.trim() || null, lines, plan));
  }
  return out;
}

// ── Gates ───────────────────────────────────────────────────────────────
export interface Problem { code: 'zero_total' | 'recurring_only' | 'missing_prerequisite' | 'blocker'; message: string; option?: string; line?: string }

/** Unresolved blocker findings in the engagement's current diagnostic (the
 *  latest version that is not superseded), else in the client's approved one. */
export async function unresolvedBlockers(q: Queryable, engagementId: string, clientId: string) {
  const d = (await one<{ id: string }>(q, `select id from ops.diagnostics where engagement_id=$1 and status <> 'superseded' order by version desc limit 1`, [engagementId]))
    ?? (await one<{ id: string }>(q, `select id from ops.diagnostics where client_id=$1 and status='approved' order by approved_at desc limit 1`, [clientId]));
  if (!d) return [];
  return many<{ id: string; statement: string }>(q, `select id, statement from ops.diagnostic_findings where diagnostic_id=$1 and kind='blocker' and resolved_at is null and not not_applicable order by sort, created_at`, [d.id]);
}

export async function submitProblems(q: Queryable, p: { engagement_id: string; client_id: string; options: ProposalOption[] }): Promise<Problem[]> {
  const out: Problem[] = [];
  for (const o of p.options) {
    if (o.totalMinor <= 0 && o.recurring?.length) out.push({ code: 'recurring_only', option: o.key, message: `“${o.name}” has only recurring fees. Recurring billing isn’t set up yet, so add a one-time or setup fee the client pays first.` });
    else if (o.totalMinor <= 0) out.push({ code: 'zero_total', option: o.key, message: `“${o.name}” totals zero. Every option needs a priced line.` });
    const codes = new Set(o.lines.map((l) => l.code));
    for (const l of o.lines) {
      for (const need of l.requires) {
        if (!codes.has(need)) out.push({ code: 'missing_prerequisite', option: o.key, line: l.key, message: `${l.code} in “${o.name}” needs ${need} in the same option.` });
      }
    }
  }
  for (const b of await unresolvedBlockers(q, p.engagement_id, p.client_id)) out.push({ code: 'blocker', message: `Unresolved diagnostic blocker: ${b.statement}` });
  return out;
}

async function gate(c: Tx, _ctx: Ctx, p: { engagement_id: string; client_id: string; options: ProposalOption[] }) {
  const problems = await submitProblems(c, p);
  if (problems.length) throw conflict(problems[0].code, problems.map((x) => x.message).join(' '), { problems });
}
setOptionSubmitGate(gate);

// ── Live price status (panel flags and the owner's approval) ────────────
/** 'confirm': a custom line, override or discount the owner confirms at approval
 *  (and, once the version is approved, has confirmed). 'unapproved': the catalog
 *  no longer approves the price. Both need explicit confirmation to approve. */
export interface LineStatus { option: string; line: string; status: 'approved' | 'confirm' | 'unapproved'; reason: string | null }

const m$ = (n: number, cur: string) => `${cur === 'usd' ? '$' : ''}${(n / 100).toFixed(2)}${cur === 'usd' ? '' : ` ${cur.toUpperCase()}`}`;
function ownerReason(l: OptionLine, cur: string): string {
  const parts: string[] = [];
  if (l.kind === 'custom') parts.push(`custom line at ${m$(l.unitMinor, cur)}: ${l.customReason ?? ''}`.trim());
  if (l.override) parts.push(`price override ${m$(l.override.unitMinor, cur)} instead of ${m$(l.listUnitMinor ?? 0, cur)}: ${l.override.reason}`);
  if (l.discount) parts.push(`discount ${l.discount.percent != null ? `${l.discount.percent}%` : m$(l.discount.amountMinor ?? 0, cur)} (${m$(l.discountMinor ?? 0, cur)} off): ${l.discount.reason}`);
  return `needs your confirmation: ${parts.join('; ')}`;
}

export async function priceStatuses(q: Queryable, orgId: string, currency: string, options: ProposalOption[]): Promise<LineStatus[]> {
  const out: LineStatus[] = [];
  for (const o of options) {
    for (const l of o.lines) {
      let reason: string | null = null;
      if (l.kind !== 'custom') {
        const v = await loadCatalogVersion(q, orgId, l.catalogVersionId);
        reason = (await refusal(q, orgId, v, currency))?.message ?? null;
        if (!reason && v!.content_hash !== l.catalogHash) reason = 'the catalog version changed after this proposal was built';
        if (!reason && catalogPrice(v!, l.pricePoint) !== (l.listUnitMinor ?? l.unitMinor)) reason = 'the approved catalog price is different now';
      }
      // Anything other than the plain approved price is the owner's call.
      if (reason) out.push({ option: o.key, line: l.key, status: 'unapproved', reason });
      else if (needsOwnerConfirmation(l)) out.push({ option: o.key, line: l.key, status: 'confirm', reason: ownerReason(l, currency) });
      else out.push({ option: o.key, line: l.key, status: 'approved', reason: null });
    }
  }
  return out;
}

/** Called by approvals.decide for an options version before approving it.
 *  Returns the confirmations to record; throws when the gates fail again, a
 *  confirmation names no line, or an unapproved price is not confirmed. */
export async function checkOptionsApproval(c: Tx, ctx: Ctx, proposalId: string, confirm: string[]) {
  const p = (await one<{ engagement_id: string; client_id: string; organization_id: string; currency: string; options: ProposalOption[] }>(c,
    `select engagement_id, client_id, organization_id, currency, options from ops.proposal_versions where id=$1`, [proposalId]))!;
  await gate(c, ctx, p);
  const statuses = await priceStatuses(c, p.organization_id, p.currency, p.options);
  const keyOf = (s: { option: string; line: string }) => `${s.option}/${s.line}`;
  const all = new Set(statuses.map(keyOf));
  const unknown = confirm.filter((k) => !all.has(k));
  if (unknown.length) throw unprocessable('unknown_line', `Not a line of this proposal: ${unknown.join(', ')}.`);
  const flagged = statuses.filter((s) => s.status !== 'approved');
  const missing = flagged.filter((s) => !confirm.includes(keyOf(s)));
  if (missing.length) {
    await audit(ctx.db, ctx, { action: 'proposal.approve', subjectType: 'proposal_version', subjectId: proposalId, outcome: 'denied', metadata: { reason: 'unapproved_price', lines: missing.map(keyOf) } });
    const stale = missing.filter((s) => s.status === 'unapproved').length;
    const own = missing.length - stale;
    const what = [stale ? `${stale} line${stale === 1 ? ' has a price' : 's have prices'} the catalog no longer approves` : '', own ? `${own} line${own === 1 ? ' is' : 's are'} a custom line, price override or discount` : ''].filter(Boolean).join(', and ');
    throw conflict('unapproved_price', `${what}. Confirm each line explicitly to approve, or reject and rebuild the proposal.`,
      { lines: missing.map((s) => ({ key: keyOf(s), reason: s.reason })) });
  }
  return flagged.map((s) => {
    const line = p.options.find((o) => o.key === s.option)!.lines.find((l) => l.key === s.line)!;
    return { line: keyOf(s), code: line.code, unitMinor: line.unitMinor, reason: s.reason };
  });
}

// ── API ─────────────────────────────────────────────────────────────────
const versionHash = (i: OptionsProposalInput, currency: string, options: ProposalOption[]) =>
  contentHash({ kind: 'options', currency, scope: i.scope, paymentPlan: i.paymentPlan, expiresAt: i.expiresAt ?? null, options });

/** Reprice without saving: the builder's “Reprice” button. */
export async function previewOptions(ctx: Ctx, engagementId: string, i: OptionsProposalInput) {
  const e = await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, ctx.db, e.client_id);
  const currency = i.currency.toLowerCase();
  const options = await resolveOptions(ctx.db, m.organizationId, e.client_id, currency, i.paymentPlan, i.options);
  const problems = await submitProblems(ctx.db, { engagement_id: engagementId, client_id: e.client_id, options });
  return { currency, options, problems };
}

export async function createOptionsProposal(ctx: Ctx, engagementId: string, i: OptionsProposalInput) {
  const currency = i.currency.toLowerCase();
  return tx(ctx.db, async (c) => {
    const { e, m } = await lockEngagementForProposal(c, ctx, engagementId);
    const options = await resolveOptions(c, m.organizationId, e.client_id, currency, i.paymentPlan, i.options);
    const row = await storeProposalVersion(c, ctx, {
      organizationId: m.organizationId, clientId: e.client_id, engagementId, createdBy: m.id, currency,
      // Legacy columns: no flat line items; the stored total is the lowest
      // option total until the client picks one (then the picked total).
      lineItems: { items: [], plan: i.paymentPlan }, totalMinor: Math.min(...options.map((o) => o.totalMinor)),
      scope: i.scope, internalNotes: i.internalNotes ?? null, contentHash: versionHash(i, currency, options), expiresAt: i.expiresAt ?? null, options,
    });
    return { id: row.id, version: row.version, options: options.map((o) => ({ key: o.key, name: o.name, totalMinor: o.totalMinor, installments: o.installments })) };
  });
}

/** What the builder can offer for this engagement: client services with
 *  their approved version and price status, and the diagnostic's
 *  recommendations that name a catalog service. */
export async function builderSources(ctx: Ctx, engagementId: string) {
  const e = await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, ctx.db, e.client_id);
  const items = await many<{ id: string; code: string; name: string; unit: string | null; family_key: string; version_id: string | null }>(ctx.db,
    `select i.id, i.code, i.name, i.unit, f.key as family_key,
        (select v.id from ops.catalog_item_versions v where v.item_id=i.id and v.status='approved') as version_id
     from ops.catalog_items i join ops.service_families f on f.id=i.family_id
     where i.organization_id=$1 and i.active and i.audience='client_service' order by i.code`, [m.organizationId]);
  const catalog = [];
  for (const it of items) {
    const v = it.version_id ? await loadCatalogVersion(ctx.db, m.organizationId, it.version_id) : null;
    const why = v ? await refusal(ctx.db, m.organizationId, v, v.currency) : { code: 'not_usable', message: 'No owner-approved version yet.' };
    catalog.push({
      itemId: it.id, code: it.code, name: it.name, unit: it.unit ?? 'flat', family: it.family_key, versionId: v?.id ?? null, version: v?.version ?? null,
      currency: v?.currency ?? null, priceMinMinor: v && !why ? catalogPrice(v, 'min') : null, priceMaxMinor: v && !why ? catalogPrice(v, 'max') : null,
      priceStatus: why ? 'unapproved' : 'approved', usable: !why, reason: why?.message ?? null,
    });
  }
  const d = await one<{ id: string; version: number; status: string }>(ctx.db, `select id, version, status from ops.diagnostics where engagement_id=$1 and status <> 'superseded' order by version desc limit 1`, [engagementId]);
  const recs = d ? await many<{ id: string; title: string; item_code: string; decision: string }>(ctx.db,
    `select id, title, item_code, decision from ops.diagnostic_recommendations where diagnostic_id=$1 and item_kind='service' and item_code is not null and decision <> 'excluded' order by sort, created_at`, [d.id]) : [];
  const usableByCode = new Map(catalog.filter((x) => x.usable).map((x) => [x.code, x]));
  const blockers = await unresolvedBlockers(ctx.db, engagementId, e.client_id);
  return {
    maxOptions: MAX_OPTIONS, defaultNames: DEFAULT_OPTION_NAMES, catalog,
    diagnostic: d ? { id: d.id, version: d.version, status: d.status } : null,
    recommendations: recs.map((r) => ({ id: r.id, title: r.title, itemCode: r.item_code, decision: r.decision, usable: usableByCode.has(r.item_code), name: usableByCode.get(r.item_code)?.name ?? null })),
    blockers,
  };
}

/** commercialFor plus, for open options versions, each line's live price status. */
export async function commercialWithFlags(ctx: Ctx, engagementId: string) {
  const r = await commercialFor(ctx, engagementId);
  const proposals = [];
  for (const p of r.proposals as Array<Record<string, unknown> & { options: ProposalOption[] | null; status: string; organization_id: string; currency: string }>) {
    if (p.options && ['draft', 'approved', 'sent'].includes(p.status)) proposals.push({ ...p, price_flags: await priceStatuses(ctx.db, p.organization_id, p.currency, p.options) });
    else proposals.push(p);
  }
  return { ...r, proposals };
}
