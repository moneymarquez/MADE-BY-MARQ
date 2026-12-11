import type { Ctx, MembershipRef } from '../../context';
import type { Queryable } from '../../db';
import { one } from '../../db';
import { audit } from '../../audit';
import { denied, notFound } from '../../errors';
import { projectScope } from '../../delivery';
import { chooseMode, connectorDefinition } from '../../connectors';
import type { Platform } from './calc';

// Shared access rules for Marketing Studio. Every read and write goes
// through projectScope (organization + client access; another
// organization's or an unreachable project answers 404, never 403).

export const isLead = (m: MembershipRef) => m.role === 'owner' || m.role === 'manager';

export async function projectAccess(ctx: Ctx, q: Queryable, projectId: string) {
  const { p, m } = await projectScope(q as never, ctx, projectId);
  const row = await one<{ id: string; name: string; client_id: string; client_name: string }>(q,
    `select p.id, p.name, p.client_id, c.name as client_name from ops.projects p join ops.clients c on c.id=p.client_id and c.organization_id=p.organization_id
      where p.id=$1 and p.organization_id=$2`, [p.id, m.organizationId]);
  if (!row) throw notFound('project');
  return { m, project: row };
}

/** Owner or manager, with the denial written to the audit log. */
export async function requireLead(ctx: Ctx, m: MembershipRef, action: string, subjectId: string) {
  if (isLead(m)) return;
  await audit(ctx.db, ctx, { action, subjectType: 'project', subjectId, outcome: 'denied', metadata: { reason: 'role', role: m.role } });
  throw denied('Only the owner or a manager can do this.');
}

export const OT_ADS = 'OT-ADS-01';

/** Whether the platform's ad (or social) account is connected. Live
 *  adapters are not built (connectors/index.ts returns a not-configured
 *  adapter in live mode), so this is honestly never "connected" today;
 *  the reason names what is missing. */
export function accountState(ctx: Pick<Ctx, 'cfg'>, platform: Platform): { ready: false; label: string; reason: string } {
  const key = platform === 'meta' ? 'meta_ads' : platform === 'google' ? 'google_ads' : platform === 'organic' ? 'buffer' : null;
  if (!key) return { ready: false, label: 'Not connected', reason: `No TikTok connector exists yet. Connect an ad account first (${OT_ADS}).` };
  const def = connectorDefinition(key)!;
  const mode = chooseMode(ctx.cfg, def);
  const why = mode.mode === 'fixture' ? `${def.displayName}: ${mode.reason}` : `${def.displayName}: flag and credentials are set, but the live adapter is not built`;
  return { ready: false, label: 'Not connected', reason: `No ${platform === 'organic' ? 'social' : 'ad'} account connected (${OT_ADS}). ${why}.` };
}

/** Conversion tracking (Meta Pixel / Conversions API, GA4 events). Set
 *  up by Backend Studio; not measurable until a source is connected. */
export function trackingState(ctx: Pick<Ctx, 'cfg'>, destination: string | null): { ready: false; label: string; reason: string } {
  const ga = chooseMode(ctx.cfg, connectorDefinition('google_analytics')!);
  if (!destination) return { ready: false, label: 'Not configured', reason: 'The approved strategy has no destination (landing page) yet.' };
  return { ready: false, label: 'Not measured', reason: `No tracking source connected (Meta Pixel / Conversions API or Google Analytics 4: ${ga.mode === 'fixture' ? ga.reason : 'live adapter not built'}). Backend Studio sets this up (${OT_ADS}).` };
}

export const num = (v: unknown) => (v == null ? null : Number(v));
