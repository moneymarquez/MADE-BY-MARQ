import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { conflict, notFound, unprocessable } from './errors';
import { requireRoleAudited } from './analytics-period';
import type { ProposalOption } from './commercial';
import { breakdownTotal, type CostPart } from './catalog';

// Proposal tiers with cost and margin (master brief §6, MB-6.11; G3).
//
// - Each option of a proposal version can carry the owner's internal
//   estimated delivery cost (minor units). It lives in
//   ops.proposal_option_costs, keyed by the proposal version and option key:
//   it is versioned with the proposal version but is NOT part of the version
//   row or of its content hash, so approval, acceptance and agreement hashes
//   never change when a cost changes.
// - Owner only, server-side. Managers, staff and clients get 403 here, and no
//   other response reads this table, so a cost never reaches them (commercial
//   panel, approvals, portal, pay links and agreements read only
//   ops.proposal_versions).
// - Default: when the owner has not set a cost, the catalog estimate is
//   shown, from the cost_estimate_minor of the exact catalog version each
//   line was priced from (quantity × estimate). It is labelled as an estimate
//   and is never stored until the owner saves a cost. A line whose catalog
//   version has no estimate makes the default "Not available".
// - Every change is audited (`proposal.cost_set`, from/to, proposal version).
// - Nothing here moves money; the owner approval flow is unchanged.

type ProposalRow = { id: string; organization_id: string; version: number; status: string; currency: string; total_minor: string; options: ProposalOption[] | null };

const WHOLE = 'all';

function optionsOf(p: ProposalRow) {
  return p.options?.length
    ? p.options.map((o) => ({ key: o.key, name: o.name, priceMinor: o.totalMinor, lines: o.lines }))
    : [{ key: WHOLE, name: 'Whole proposal', priceMinor: Number(p.total_minor), lines: [] as ProposalOption['lines'] }];
}

/** Margin of a price over a cost; percent to one decimal. Null cost → null. */
export function marginOf(priceMinor: number, costMinor: number | null) {
  if (costMinor === null) return { marginMinor: null, marginPercent: null };
  const marginMinor = priceMinor - costMinor;
  return { marginMinor, marginPercent: priceMinor > 0 ? Math.round((marginMinor / priceMinor) * 1000) / 10 : null };
}

async function loadProposal(q: Queryable, orgId: string, id: string, lock = false) {
  return one<ProposalRow>(q, `select id, organization_id, version, status, currency, total_minor, options from ops.proposal_versions
    where id=$1 and organization_id=$2${lock ? ' for update' : ''}`, [id, orgId]);
}

async function view(q: Queryable, p: ProposalRow) {
  const opts = optionsOf(p);
  // Custom lines have no catalog version: their cost is unknown until the owner sets the option's cost.
  const versionIds = [...new Set(opts.flatMap((o) => o.lines.map((l) => l.catalogVersionId).filter(Boolean)))];
  const est = versionIds.length ? await many<{ id: string; cost: string | null; parts: CostPart[] }>(q,
    `select id, cost_estimate_minor::text cost, cost_breakdown parts from ops.catalog_item_versions where organization_id=$1 and id = any($2::uuid[])`, [p.organization_id, versionIds]) : [];
  const estOf = new Map(est.map((e) => [e.id, e.cost === null ? null : Number(e.cost)]));
  // Cost parts nobody knows yet, per catalog version: named, never counted as zero.
  const unknownOf = new Map(est.map((e) => [e.id, breakdownTotal(e.parts ?? []).unknown]));
  const stored = await many<{ option_key: string; cost_minor: string; note: string | null; version: number; updated_at: Date; set_by_name: string | null }>(q,
    `select c.option_key, c.cost_minor, c.note, c.version, c.updated_at, coalesce(mm.display_name, mm.email) set_by_name
       from ops.proposal_option_costs c left join ops.memberships mm on mm.id=c.set_by
      where c.organization_id=$1 and c.proposal_version_id=$2`, [p.organization_id, p.id]);
  return {
    proposalId: p.id, version: p.version, status: p.status, currency: p.currency,
    note: 'Internal estimate for the owner only. Never shown to the client, managers or staff, and not part of the proposal the client accepts.',
    options: opts.map((o) => {
      const missing = o.lines.filter((l) => estOf.get(l.catalogVersionId) == null).map((l) => (l.kind === 'custom' ? `${l.name} (custom)` : l.code));
      const catalogEstimateMinor = o.lines.length && !missing.length ? o.lines.reduce((s, l) => s + (estOf.get(l.catalogVersionId) as number) * l.quantity, 0) : null;
      const s = stored.find((x) => x.option_key === o.key);
      const costMinor = s ? Number(s.cost_minor) : catalogEstimateMinor;
      return {
        key: o.key, name: o.name, priceMinor: o.priceMinor,
        costMinor, costSource: s ? 'owner' : catalogEstimateMinor !== null ? 'catalog_estimate' : null,
        catalogEstimateMinor, estimateMissing: missing,
        unknownCosts: o.lines.flatMap((l) => l.kind === 'custom' ? [{ code: l.name, label: 'custom line: no catalog cost' }] : (unknownOf.get(l.catalogVersionId) ?? []).map((label) => ({ code: l.code, label }))),
        ...marginOf(o.priceMinor, costMinor),
        costVersion: s?.version ?? 0, costNote: s?.note ?? null, costUpdatedAt: s?.updated_at ?? null, costSetBy: s?.set_by_name ?? null,
      };
    }),
  };
}

/** GET /api/proposals/:id/costs (owner only). */
export async function proposalCosts(ctx: Ctx, proposalId: string) {
  const m = await requireRoleAudited(ctx, 'proposal.costs', 'owner');
  const p = await loadProposal(ctx.db, m.organizationId, proposalId);
  if (!p) throw notFound('proposal');
  return view(ctx.db, p);
}

/** PUT /api/proposals/:id/costs/:option (owner only, audited). `expectedVersion`
 *  is the cost row's version the owner saw (0 when none was set). */
export async function setProposalCost(ctx: Ctx, proposalId: string, optionKey: string, i: { costMinor: number; note?: string | null; expectedVersion: number }) {
  const m = await requireRoleAudited(ctx, 'proposal.cost_set', 'owner');
  return tx(ctx.db, async (c) => {
    const p = await loadProposal(c, m.organizationId, proposalId, true);
    if (!p) throw notFound('proposal');
    if (!optionsOf(p).some((o) => o.key === optionKey)) throw unprocessable('unknown_option', `This proposal version has no option “${optionKey}”.`);
    const cur = await one<{ cost_minor: string; version: number }>(c,
      `select cost_minor, version from ops.proposal_option_costs where organization_id=$1 and proposal_version_id=$2 and option_key=$3`, [m.organizationId, p.id, optionKey]);
    if ((cur?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This cost changed since you opened it. Reload and try again.');
    const note = i.note?.trim() || null;
    const r = cur
      ? await c.query(`update ops.proposal_option_costs set cost_minor=$4, note=$5, version=version+1, set_by=$6, updated_at=now()
                        where organization_id=$1 and proposal_version_id=$2 and option_key=$3 returning version`, [m.organizationId, p.id, optionKey, i.costMinor, note, m.id])
      : await c.query(`insert into ops.proposal_option_costs (organization_id, proposal_version_id, option_key, cost_minor, currency, note, set_by)
                        values ($1,$2,$3,$4,$5,$6,$7) returning version`, [m.organizationId, p.id, optionKey, i.costMinor, p.currency, note, m.id]);
    await audit(c, ctx, {
      action: 'proposal.cost_set', subjectType: 'proposal_version', subjectId: p.id, outcome: 'succeeded', version: r.rows[0].version,
      metadata: { option: optionKey, proposalVersion: p.version, fromMinor: cur ? Number(cur.cost_minor) : null, toMinor: i.costMinor, currency: p.currency },
    });
    return view(c, p);
  });
}
