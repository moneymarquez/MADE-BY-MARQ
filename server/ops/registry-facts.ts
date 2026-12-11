import { many, one, tx } from './db';
import type { Queryable } from './db';
import type { Ctx } from './context';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { SECRETISH } from './academy';
import { CONNECTOR_CATALOG, connectorDefinition } from './connectors/catalog';

// Registry facts for workflows (catalog item codes) and integrations
// (connector keys), master brief §9 / MB-9.10: official API docs, auth,
// scopes, setup, limits, pricing, terms, owner-only steps, manual fallback,
// isolation, approval and tests. Each fact has a source URL and
// verified_at; null means unverified and is labeled so. A workflow's
// classification stays "conditional until verified" until every core fact
// is recorded AND verified. Changing a fact's value or source clears its
// verification. Owner and manager edit (audited); every internal member
// reads. Facts are names and public documentation only, never secrets.

export const FACTS = [
  { key: 'api_docs', label: 'Official API documentation', core: true },
  { key: 'auth', label: 'Authentication', core: true },
  { key: 'scopes', label: 'Scopes and permissions', core: true },
  { key: 'setup', label: 'Setup', core: false },
  { key: 'limits', label: 'Rate limits and quotas', core: true },
  { key: 'pricing', label: 'Pricing', core: true },
  { key: 'terms', label: 'Terms and policies', core: true },
  { key: 'owner_only_steps', label: 'Owner-only steps', core: true },
  { key: 'manual_fallback', label: 'Manual fallback', core: true },
  { key: 'isolation', label: 'Client isolation', core: false },
  { key: 'approval', label: 'Approval required', core: false },
  { key: 'tests', label: 'Tests', core: false },
] as const;
export type FactKey = (typeof FACTS)[number]['key'];
export const FACT_KEYS = FACTS.map((f) => f.key) as unknown as readonly [FactKey, ...FactKey[]];
export const SUBJECT_KINDS = ['workflow', 'connector'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

type FactRow = { fact: FactKey; value: string; source_url: string | null; verified_at: Date | null; version: number; updated_at: Date; updated_by_name: string | null; verified_by_name: string | null };

async function subjectExists(q: Queryable, orgId: string, kind: SubjectKind, key: string) {
  if (kind === 'connector') return Boolean(connectorDefinition(key) ?? await one(q, `select 1 from ops.integration_connectors where organization_id=$1 and key=$2`, [orgId, key]));
  return Boolean(await one(q, `select 1 from ops.catalog_items where organization_id=$1 and code=$2 and active`, [orgId, key]));
}

/** What the catalog already says (field guide / connector catalog), shown
 *  next to each empty fact as an unverified suggestion, never stored as one. */
async function catalogHints(q: Queryable, orgId: string, kind: SubjectKind, key: string): Promise<Partial<Record<FactKey, { value: string; url: string | null }>>> {
  if (kind === 'connector') {
    const d = connectorDefinition(key);
    if (!d) return {};
    return {
      api_docs: d.docsUrls.length ? { value: d.docsUrls.join(' · '), url: d.docsUrls[0] ?? null } : undefined,
      auth: { value: d.authModel.summary, url: null },
      setup: { value: d.accountSetup, url: d.websiteUrl },
      manual_fallback: { value: d.manualAlternative, url: null },
    } as Partial<Record<FactKey, { value: string; url: string | null }>>;
  }
  const v = await one<{ providers: Array<{ name: string; docsUrl?: string; websiteUrl?: string; authRequirements?: string; limitations?: string; apiAvailability?: string }>; manual_instructions: string[]; approval_requirements: string[] }>(q,
    `select v.providers, v.manual_instructions, v.approval_requirements from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id
      where i.organization_id=$1 and i.code=$2 and v.status in ('approved','draft') order by (v.status='approved') desc limit 1`, [orgId, key]);
  if (!v) return {};
  const ps = v.providers ?? [];
  const docs = ps.filter((p) => p.docsUrl);
  const out: Partial<Record<FactKey, { value: string; url: string | null }>> = {};
  if (docs.length) out.api_docs = { value: docs.map((p) => `${p.name}: ${p.docsUrl}`).join(' · '), url: docs[0]!.docsUrl ?? null };
  const auth = ps.filter((p) => p.authRequirements);
  if (auth.length) out.auth = { value: auth.map((p) => `${p.name}: ${p.authRequirements}`).join(' · '), url: null };
  const lim = ps.filter((p) => p.limitations);
  if (lim.length) out.limits = { value: lim.map((p) => `${p.name}: ${p.limitations}`).join(' · '), url: null };
  if (v.manual_instructions?.length) out.manual_fallback = { value: v.manual_instructions.join(' / ').slice(0, 1000), url: null };
  if (v.approval_requirements?.length) out.approval = { value: v.approval_requirements.join(' / ').slice(0, 1000), url: null };
  return out;
}

export function classify(rows: Array<{ fact: string; verified_at: Date | string | null }>) {
  const core = FACTS.filter((f) => f.core).map((f) => f.key as string);
  const verified = core.filter((k) => rows.some((r) => r.fact === k && r.verified_at));
  const recorded = core.filter((k) => rows.some((r) => r.fact === k));
  const done = verified.length === core.length;
  return {
    classification: done ? 'verified' : 'conditional_until_verified',
    label: done ? 'Verified' : 'Conditional until verified',
    coreVerified: verified.length, coreRecorded: recorded.length, coreTotal: core.length,
    missing: core.filter((k) => !verified.includes(k)),
  };
}

export async function factsFor(q: Queryable, orgId: string, kind: SubjectKind, key: string) {
  const rows = await many<FactRow>(q, `select f.fact, f.value, f.source_url, f.verified_at, f.version, f.updated_at,
      coalesce(u.display_name, u.email) as updated_by_name, coalesce(v.display_name, v.email) as verified_by_name
     from ops.registry_facts f left join ops.memberships u on u.id=f.updated_by left join ops.memberships v on v.id=f.verified_by
    where f.organization_id=$1 and f.subject_kind=$2 and f.subject_key=$3`, [orgId, kind, key]);
  const hints = await catalogHints(q, orgId, kind, key);
  return {
    facts: FACTS.map((f) => {
      const r = rows.find((x) => x.fact === f.key);
      return {
        key: f.key, label: f.label, core: f.core,
        value: r?.value ?? null, sourceUrl: r?.source_url ?? null, verifiedAt: r?.verified_at ?? null, verified: Boolean(r?.verified_at),
        version: r?.version ?? 0, updatedAt: r?.updated_at ?? null, updatedBy: r?.updated_by_name ?? null, verifiedBy: r?.verified_by_name ?? null,
        catalogHint: hints[f.key] ?? null,
      };
    }),
    ...classify(rows),
  };
}

export async function getFacts(ctx: Ctx, kind: SubjectKind, key: string) {
  const m = internal(ctx);
  if (!(await subjectExists(ctx.db, m.organizationId, kind, key))) throw notFound(kind === 'workflow' ? 'workflow' : 'integration');
  return { subject: { kind, key }, ...(await factsFor(ctx.db, m.organizationId, kind, key)), canEdit: m.role === 'owner' || m.role === 'manager' };
}

export interface FactInput { value: string; sourceUrl?: string | null; verified: boolean; expectedVersion: number }

/** Owner or manager. Optimistic concurrency on the fact's version. Marking
 *  a fact verified needs a source URL; a changed value or source clears an
 *  earlier verification unless it is re-verified in the same edit. */
export async function setFact(ctx: Ctx, kind: SubjectKind, key: string, fact: FactKey, i: FactInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (!(await subjectExists(ctx.db, m.organizationId, kind, key))) throw notFound(kind === 'workflow' ? 'workflow' : 'integration');
  const value = i.value.trim();
  const url = i.sourceUrl?.trim() || null;
  if (SECRETISH.test(value) || (url && SECRETISH.test(url))) throw invalid('This looks like it contains a credential. Registry facts hold public documentation only.');
  if (i.verified && !url) throw invalid('Add the official source URL before marking a fact verified.');
  return tx(ctx.db, async (c) => {
    const prev = await one<{ id: string; value: string; source_url: string | null; verified_at: Date | null; version: number }>(c,
      `select id, value, source_url, verified_at, version from ops.registry_facts where organization_id=$1 and subject_kind=$2 and subject_key=$3 and fact=$4 for update`, [m.organizationId, kind, key, fact]);
    if ((prev?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This fact changed since you opened it. Reload and try again.', { current: prev?.version ?? 0 });
    const changed = !prev || prev.value !== value || prev.source_url !== url;
    const keepVerified = !changed && Boolean(prev?.verified_at) && i.verified;
    const verifiedAt = keepVerified ? prev!.verified_at : i.verified ? ctx.now() : null;
    let id: string;
    if (prev) {
      await c.query(`update ops.registry_facts set value=$2, source_url=$3, verified_at=$4, verified_by=case when $4::timestamptz is null then null when $5 then verified_by else $6 end,
          version=version+1, updated_by=$6, updated_at=now() where id=$1`, [prev.id, value, url, verifiedAt, keepVerified, m.id]);
      id = prev.id;
    } else {
      id = (await one<{ id: string }>(c, `insert into ops.registry_facts (organization_id, subject_kind, subject_key, fact, value, source_url, verified_at, verified_by, updated_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [m.organizationId, kind, key, fact, value, url, verifiedAt, verifiedAt ? m.id : null, m.id]))!.id;
    }
    await audit(c, ctx, { action: 'registry.fact_set', subjectType: 'registry_fact', subjectId: id, outcome: 'succeeded', version: (prev?.version ?? 0) + 1,
      metadata: { subject_kind: kind, subject_key: key, fact, verified: Boolean(verifiedAt), cleared_verification: Boolean(prev?.verified_at && !verifiedAt) } });
    return { subject: { kind, key }, ...(await factsFor(c, m.organizationId, kind, key)) };
  });
}

/** The integrations (connector catalog) with their classification. */
export async function listConnectorRegistry(ctx: Ctx) {
  const m = internal(ctx);
  const rows = await many<{ subject_key: string; fact: string; verified_at: Date | null }>(ctx.db,
    `select subject_key, fact, verified_at from ops.registry_facts where organization_id=$1 and subject_kind='connector'`, [m.organizationId]);
  return {
    connectors: CONNECTOR_CATALOG.map((d) => ({ key: d.key, name: d.displayName, families: d.families, fieldGuideIds: d.fieldGuideIds, ...classify(rows.filter((r) => r.subject_key === d.key)) })),
    canEdit: m.role === 'owner' || m.role === 'manager',
  };
}
