import type { Ctx, MembershipRef } from '../../context';
import type { Queryable } from '../../db';
import { one } from '../../db';
import { audit } from '../../audit';
import { projectScope } from '../../delivery';
import { denied, notFound } from '../../errors';
import { isFixtureHost } from './rules';

// Scope for every SEO Studio call: the project must exist in the member's
// organization and the member must have access to its client (another
// organization or an unassigned staff member gets 404; a client login 403).

export interface ProjectRef { id: string; organization_id: string; client_id: string; is_demo: boolean; client_name: string; name: string }

export async function seoProject(q: Queryable, ctx: Ctx, projectId: string): Promise<{ p: ProjectRef; m: MembershipRef }> {
  const { m } = await projectScope(q as Ctx['db'], ctx, projectId);
  const p = await one<ProjectRef>(q, `select p.id, p.organization_id, p.client_id, p.name, c.is_demo, c.name as client_name from ops.projects p join ops.clients c on c.id=p.client_id where p.id=$1 and p.organization_id=$2`, [projectId, m.organizationId]);
  if (!p) throw notFound('project');
  return { p, m };
}

/** Owner or manager only; the refusal is audited. */
export async function leadOnly(ctx: Ctx, m: MembershipRef, action: string, subjectId: string) {
  if (m.role === 'owner' || m.role === 'manager') return;
  await audit(ctx.db, ctx, { action, subjectType: 'project', subjectId, outcome: 'denied', metadata: { reason: 'role', role: m.role } });
  throw denied('Only the owner or a manager can do this.');
}

/** Looks up a row of an SEO table by id within the organization and returns its project id. */
export async function projectOf(q: Queryable, ctx: Ctx, table: string, id: string): Promise<string> {
  const org = ctx.principal.kind === 'user' ? ctx.principal.membership?.organizationId ?? null : null;
  if (!org) throw denied();
  const r = await one<{ project_id: string }>(q, `select project_id from ops.${table} where id=$1 and organization_id=$2`, [id, org]);
  if (!r) throw notFound(table.replace(/^seo_/, '').replace(/_/g, ' ').replace(/s$/, ''));
  return r.project_id;
}

/** Test-provider data is allowed for practice clients or reserved test hosts only. */
export function fixtureAllowed(p: Pick<ProjectRef, 'is_demo'>, siteUrls: string[]) {
  return p.is_demo || (siteUrls.length > 0 && siteUrls.every(isFixtureHost));
}

export const iso = (d: Date) => d.toISOString().slice(0, 10);
