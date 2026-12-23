import type { Ctx } from '../context';
import type { Db } from '../db';
import { many } from '../db';
import { enqueue } from '../outbox';
import { audit } from '../audit';
import { capabilityViews } from './control';
import { startJob } from './pipeline';
import type { Channel } from './model';

// Growth Orchestrator (brief §8 "Orchestrator daily"). It coordinates; the
// specialists do the work. Inbound first (inquiries each hour), then the
// daily call cards and capacity check, then the weekly content plan and
// referral asks. Only for organizations whose owner switched autorun on,
// never while paused, and only capabilities that are not off. Every job is
// keyed by its period, so several workers or ticks never double it.

export const ORCHESTRATE_JOB = 'ge.orchestrate';

export async function enqueueOrchestrator(db: Db, now = new Date()) {
  const orgs = await many<{ organization_id: string }>(db, `select organization_id from ops.ge_settings where autorun and not paused`);
  const hour = now.toISOString().slice(0, 13);
  for (const o of orgs) await enqueue(db, { organizationId: o.organization_id, kind: ORCHESTRATE_JOB, dedupeKey: `${ORCHESTRATE_JOB}:${o.organization_id}:${hour}`, payload: { at: now.toISOString() }, correlationId: `orchestrate-${hour}`, maxAttempts: 2 });
  return { organizations: orgs.length };
}

function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  return `${y}-W${String(Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7)).padStart(2, '0')}`;
}

export async function orchestrate(ctx: Ctx, orgId: string, at: Date) {
  const v = await capabilityViews(ctx, ctx.db, orgId);
  if (!v.settings.autorun || v.settings.paused) return { started: [], skipped: ['paused or autorun off'] };
  const hour = at.toISOString().slice(0, 13), day = at.toISOString().slice(0, 10), week = isoWeek(at);
  const plan: Array<[string, Channel, string]> = [
    ['inquiries.triage', 'website_inquiries', `auto:inquiries:${hour}`],
    ['prospecting.outreach_draft', 'business_prospecting', `auto:prospecting:${day}`],
    ['recruitment.plan', 'recruitment', `auto:recruitment:${day}`],
    ['organic.plan', 'organic_marketing', `auto:organic:${week}`],
    ['referrals.prepare', 'referrals', `auto:referrals:${week}`],
  ];
  const started: string[] = [], skipped: string[] = [];
  for (const [key, channel, idem] of plan) {
    const c = v.capabilities.find((x) => x.key === key);
    if (!c || c.effective === 'off') { skipped.push(key); continue; }
    const j = await startJob(ctx, orgId, { channel, capabilityKey: key, trigger: 'schedule', idempotencyKey: idem });
    if (!j.replayed) started.push(key);
  }
  await audit(ctx.db, ctx, { organizationId: orgId, action: 'growth.orchestrate', outcome: 'succeeded', metadata: { started, skipped } });
  return { started, skipped };
}
