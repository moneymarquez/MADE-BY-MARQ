import type { Ctx } from '../../context';
import type { Queryable } from '../../db';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { conflict, invalid, notFound } from '../../errors';
import { projectAccess, requireLead } from './common';

// Marketing strategy (master brief §7): objectives, audiences,
// motivations, offers, destination and test hypotheses. Versioned: every
// save is a new draft version; the owner or a manager approves a submitted
// version, which supersedes the previously approved one.

export interface StrategyRow {
  id: string; project_id: string; client_id: string; version: number; status: string;
  objectives: string[]; audiences: Array<{ name: string; description: string }>; motivations: string[]; offers: string[];
  destination_url: string | null; destination_note: string | null; hypotheses: Array<{ hypothesis: string; metric: string | null }>;
  target_cpl_minor: string | null; change_summary: string; created_by: string; created_by_name: string | null; created_at: Date;
  submitted_at: Date | null; decided_by: string | null; decided_by_name: string | null; decided_at: Date | null; decision_note: string | null;
}

const SQL = `select s.*, coalesce(cm.display_name, cm.email) as created_by_name, coalesce(dm.display_name, dm.email) as decided_by_name
  from ops.marketing_strategies s left join ops.memberships cm on cm.id=s.created_by left join ops.memberships dm on dm.id=s.decided_by`;

export const strategyView = (s: StrategyRow | undefined | null) => (s ? {
  id: s.id, version: s.version, status: s.status, objectives: s.objectives, audiences: s.audiences, motivations: s.motivations, offers: s.offers,
  destinationUrl: s.destination_url, destinationNote: s.destination_note, hypotheses: s.hypotheses, targetCplMinor: s.target_cpl_minor == null ? null : Number(s.target_cpl_minor),
  changeSummary: s.change_summary, createdBy: s.created_by_name, createdAt: s.created_at, submittedAt: s.submitted_at,
  decidedBy: s.decided_by_name, decidedAt: s.decided_at, decisionNote: s.decision_note,
} : null);

export async function strategiesOf(q: Queryable, orgId: string, projectId: string) {
  return many<StrategyRow>(q, `${SQL} where s.organization_id=$1 and s.project_id=$2 order by s.version desc limit 50`, [orgId, projectId]);
}
export async function approvedStrategy(q: Queryable, orgId: string, projectId: string) {
  return one<StrategyRow>(q, `${SQL} where s.organization_id=$1 and s.project_id=$2 and s.status='approved'`, [orgId, projectId]);
}

export interface StrategyInput {
  basedOnVersion: number;
  objectives: string[]; audiences: Array<{ name: string; description: string }>; motivations: string[]; offers: string[];
  destinationUrl: string | null; destinationNote: string | null; hypotheses: Array<{ hypothesis: string; metric: string | null }>;
  targetCplMinor: number | null; changeSummary: string;
}

/** Saves a new draft version. Any team member with access to the client
 *  may draft; earlier drafts and submitted versions are superseded. */
export async function saveStrategy(ctx: Ctx, projectId: string, i: StrategyInput) {
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    await c.query(`select id from ops.projects where id=$1 and organization_id=$2 for update`, [projectId, m.organizationId]);
    const last = await one<{ version: number }>(c, `select max(version)::int as version from ops.marketing_strategies where organization_id=$1 and project_id=$2`, [m.organizationId, projectId]);
    const current = last?.version ?? 0;
    if (i.basedOnVersion !== current) throw conflict('version_conflict', `The strategy changed (now version ${current}). Reload and try again.`, { current });
    if (!i.objectives.length) throw invalid('Add at least one objective.');
    await c.query(`update ops.marketing_strategies set status='superseded' where organization_id=$1 and project_id=$2 and status in ('draft','submitted')`, [m.organizationId, projectId]);
    const row = (await one<{ id: string; version: number }>(c,
      `insert into ops.marketing_strategies (organization_id, client_id, project_id, version, objectives, audiences, motivations, offers, destination_url, destination_note, hypotheses, target_cpl_minor, change_summary, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id, version`,
      [m.organizationId, project.client_id, projectId, current + 1, JSON.stringify(i.objectives), JSON.stringify(i.audiences), JSON.stringify(i.motivations), JSON.stringify(i.offers),
        i.destinationUrl, i.destinationNote, JSON.stringify(i.hypotheses), i.targetCplMinor, i.changeSummary, m.id]))!;
    await audit(c, ctx, { action: 'marketing.strategy_save', subjectType: 'marketing_strategy', subjectId: row.id, outcome: 'succeeded', version: row.version, scope: { client_id: project.client_id, project_id: projectId } });
    return row;
  });
}

export async function submitStrategy(ctx: Ctx, projectId: string, version: number) {
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    const s = await one<{ id: string; status: string }>(c, `select id, status from ops.marketing_strategies where organization_id=$1 and project_id=$2 and version=$3 for update`, [m.organizationId, projectId, version]);
    if (!s) throw notFound('strategy version');
    if (s.status !== 'draft') throw conflict('not_draft', `Version ${version} is ${s.status}; only a draft can be submitted.`);
    await c.query(`update ops.marketing_strategies set status='submitted', submitted_at=now() where id=$1`, [s.id]);
    await audit(c, ctx, { action: 'marketing.strategy_submit', subjectType: 'marketing_strategy', subjectId: s.id, outcome: 'succeeded', version, scope: { client_id: project.client_id, project_id: projectId } });
    return { id: s.id, status: 'submitted' };
  });
}

/** Owner or manager decides a submitted version. Approving supersedes the
 *  previously approved version. */
export async function decideStrategy(ctx: Ctx, projectId: string, version: number, approve: boolean, note: string | null) {
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    await requireLead(ctx, m, 'marketing.strategy_decide', projectId);
    const s = await one<{ id: string; status: string }>(c, `select id, status from ops.marketing_strategies where organization_id=$1 and project_id=$2 and version=$3 for update`, [m.organizationId, projectId, version]);
    if (!s) throw notFound('strategy version');
    if (s.status !== 'submitted' && s.status !== 'draft') throw conflict('not_pending', `Version ${version} is ${s.status}.`);
    if (!approve && !note) throw invalid('Say what should change.');
    if (approve) await c.query(`update ops.marketing_strategies set status='superseded' where organization_id=$1 and project_id=$2 and status='approved'`, [m.organizationId, projectId]);
    await c.query(`update ops.marketing_strategies set status=$2, decided_by=$3, decided_at=now(), decision_note=$4, submitted_at=coalesce(submitted_at, now()) where id=$1`, [s.id, approve ? 'approved' : 'rejected', m.id, note]);
    await audit(c, ctx, { action: approve ? 'marketing.strategy_approve' : 'marketing.strategy_reject', subjectType: 'marketing_strategy', subjectId: s.id, outcome: 'succeeded', version, scope: { client_id: project.client_id, project_id: projectId }, metadata: { note } });
    return { id: s.id, status: approve ? 'approved' : 'rejected' };
  });
}
