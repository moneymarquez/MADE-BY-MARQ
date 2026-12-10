import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess } from './authz';
import { audit } from './audit';
import { conflict, notFound, unprocessable } from './errors';
import { contentHash } from './crypto';
import { CATALOG, isUsable } from './catalog';
import {
  commercialFor, lockEngagementForProposal, priceProposal, setOptionSubmitGate, storeProposalVersion,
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

export interface OptionLineInput { catalogVersionId?: string; recommendationId?: string; quantity: number; pricePoint?: 'min' | 'max' }
export interface OptionInput { name: string; summary?: string | null; lines: OptionLineInput[] }
export interface OptionsProposalInput { currency: string; scope: string; internalNotes?: string; expiresAt?: string | null; paymentPlan: PlanStep[]; options: OptionInput[] }

type CatalogVersionRow = {
  id: string; item_id: string; version: number; status: string; content_hash: string; currency: string;
  price_min_minor: string | null; price_max_minor: string | null; dependencies: string[];
  code: string; name: string; unit: string | null; audience: string; active: boolean;
};

async function loadCatalogVersion(q: Queryable, orgId: string, versionId: string) {
  return one<CatalogVersionRow>(q, `select v.id, v.item_id, v.version, v.status, v.content_hash, v.currency, v.price_min_minor, v.price_max_minor, v.dependencies,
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
      if (!versionId) throw unprocessable('no_catalog_item', 'Each line names a catalog item version or a recommendation.');
      const v = await loadCatalogVersion(q, orgId, versionId);
      const why = await refusal(q, orgId, v, currency);
      if (why) throw unprocessable(why.code, why.message, { option: oi + 1, line: li + 1 });
      if (lines.some((x) => x.catalogItemId === v!.item_id)) throw unprocessable('duplicate_line', `${v!.code} is already in “${name}”; change its quantity instead.`);
      const point = l.pricePoint ?? 'min';
      const unitMinor = catalogPrice(v!, point)!;
      const deps = v!.dependencies ?? [];
      const known = deps.length ? await many<{ code: string }>(q, `select code from ops.catalog_items where organization_id=$1 and code = any($2) and audience='client_service'`, [orgId, deps]) : [];
      lines.push({
        key: `line-${li + 1}`, catalogItemId: v!.item_id, catalogVersionId: v!.id, catalogVersion: v!.version, catalogHash: v!.content_hash,
        code: v!.code, name: v!.name, unit: v!.unit ?? 'flat', quantity: l.quantity, pricePoint: point, unitMinor, amountMinor: unitMinor * l.quantity,
        requires: known.map((k) => k.code).sort(), recommendationId,
      });
    }
    const priced = priceProposal(lines.map((x) => ({ description: x.name, quantity: x.quantity, unitMinor: x.unitMinor })), plan);
    out.push({ key: `option-${oi + 1}`, name, summary: o.summary?.trim() || null, lines, totalMinor: priced.totalMinor, installments: priced.installments });
  }
  return out;
}

// ── Gates ───────────────────────────────────────────────────────────────
export interface Problem { code: 'zero_total' | 'missing_prerequisite' | 'blocker'; message: string; option?: string; line?: string }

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
    if (o.totalMinor <= 0) out.push({ code: 'zero_total', option: o.key, message: `“${o.name}” totals zero. Every option needs a priced line.` });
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
export interface LineStatus { option: string; line: string; status: 'approved' | 'unapproved'; reason: string | null }

export async function priceStatuses(q: Queryable, orgId: string, currency: string, options: ProposalOption[]): Promise<LineStatus[]> {
  const out: LineStatus[] = [];
  for (const o of options) {
    for (const l of o.lines) {
      const v = await loadCatalogVersion(q, orgId, l.catalogVersionId);
      let reason = (await refusal(q, orgId, v, currency))?.message ?? null;
      if (!reason && v!.content_hash !== l.catalogHash) reason = 'the catalog version changed after this proposal was built';
      if (!reason && catalogPrice(v!, l.pricePoint) !== l.unitMinor) reason = 'the approved catalog price is different now';
      out.push({ option: o.key, line: l.key, status: reason ? 'unapproved' : 'approved', reason });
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
  const flagged = statuses.filter((s) => s.status === 'unapproved');
  const missing = flagged.filter((s) => !confirm.includes(keyOf(s)));
  if (missing.length) {
    await audit(ctx.db, ctx, { action: 'proposal.approve', subjectType: 'proposal_version', subjectId: proposalId, outcome: 'denied', metadata: { reason: 'unapproved_price', lines: missing.map(keyOf) } });
    throw conflict('unapproved_price', `${missing.length} line${missing.length === 1 ? ' has a price' : 's have prices'} the catalog no longer approves. Confirm each line explicitly to approve, or reject and rebuild the proposal.`,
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
