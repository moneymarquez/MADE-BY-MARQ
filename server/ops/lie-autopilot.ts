import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { requireRole } from './authz';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { enqueue } from './outbox';
import { createRunFor, extractDir, listExtracts, readExtract } from './lie-discovery';
import { sourceFamily } from './lie-model';
import { stateCode } from './us-states';

// Lead autopilot: a saved lead search refills itself once a day.
//
// What it does: when fewer leads than the floor are waiting, it starts
// the same bounded run a person starts from Find leads, continuing where
// the last run stopped in the extract. What it never does: contact
// anyone, approve a lead, change a score, or pull a fresh extract. New
// leads wait for approval exactly as they do after a manual search.
//
// Optional, and separate: a search can also carry a minimum lead score.
// A new lead at or above it, with a phone number and not on the
// do-not-contact list, is approved in the name of the person who set it,
// so it goes straight to the call queue. Each lead is looked at once, so
// a person's later "back to pending" or rejection is never undone.
//
// It is off for every search until an owner or manager switches it on,
// and runs are created in that person's name with their preferences. If
// that person is no longer an active owner or manager, autopilot stops
// and says so.

export const AUTOPILOT_JOB = 'lie.autopilot';
export const AUTO_APPROVE_JOB = 'lie.autopilot_approve';
export type AutopilotAction = 'started' | 'already_ran' | 'enough' | 'running' | 'no_extract' | 'extract_used_up' | 'owner_inactive' | 'off';
export interface AutopilotLast { at: string; day: string; action: AutopilotAction; waiting: number; run_id?: string; file?: string; detail?: string }

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const dedupe = (campaignId: string, day: string) => `${AUTOPILOT_JOB}:${campaignId}:${day}`;

/** Leads of this search still waiting on a person: qualified, pending
 *  approval or approved, and never called. */
const WAITING_SQL = `(select count(*)::int from ops.lie_opportunities o where o.organization_id=c.organization_id and o.campaign_id=c.id
  and o.status='qualified' and o.approval_status in ('pending_approval','approved') and o.last_attempt_at is null)`;

interface CampaignRow {
  id: string; organization_id: string; name: string; mode: string; state: string; industries: string[]; archived_at: Date | null;
  autopilot_enabled: boolean; autopilot_batch: number; autopilot_floor: number; autopilot_by: string | null; autopilot_at: Date | null; autopilot_last: AutopilotLast | null; autopilot_approve_min: number | null; waiting: number;
}

/** Every saved search with its autopilot settings, for the Find leads card. */
export async function autopilotView(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  const rows = await many<CampaignRow>(ctx.db,
    `select c.id, c.organization_id, c.name, c.mode, c.state, c.industries, c.archived_at, c.autopilot_enabled, c.autopilot_batch, c.autopilot_floor, c.autopilot_by, c.autopilot_at, c.autopilot_last, c.autopilot_approve_min,
            ${WAITING_SQL} as waiting
       from ops.lie_campaigns c where c.organization_id=$1 and c.archived_at is null
      order by c.autopilot_enabled desc, c.created_at desc limit 50`, [m.organizationId]);
  return {
    canChange: m.role === 'owner' || m.role === 'manager',
    searches: rows.map((r) => ({
      id: r.id, name: r.name, mode: r.mode, state: r.state, industries: r.industries,
      enabled: r.autopilot_enabled, batch: r.autopilot_batch, floor: r.autopilot_floor, approveMin: r.autopilot_approve_min, since: r.autopilot_at, waiting: r.waiting, last: r.autopilot_last,
    })),
  };
}

/** `approveMin`: a lead score 1-100 turns automatic approval on; null turns it off; undefined leaves it. */
export interface AutopilotInput { enabled: boolean; batch?: number; floor?: number; approveMin?: number | null }
/** Owner or manager switches a search's autopilot on or off. Switching it
 *  on queues today's check right away. */
export async function setAutopilot(ctx: Ctx, campaignId: string, i: AutopilotInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (i.batch !== undefined && (!Number.isInteger(i.batch) || i.batch < 1 || i.batch > 300)) throw invalid('Leads per day is 1 to 300.');
  if (i.floor !== undefined && (!Number.isInteger(i.floor) || i.floor < 1 || i.floor > 500)) throw invalid('Refill below is 1 to 500.');
  if (i.approveMin !== undefined && i.approveMin !== null && (!Number.isInteger(i.approveMin) || i.approveMin < 1 || i.approveMin > 100)) throw invalid('The approval score is 1 to 100.');
  return tx(ctx.db, async (c) => {
    const cur = await one<{ id: string; autopilot_batch: number; autopilot_floor: number; autopilot_approve_min: number | null }>(c,
      `select id, autopilot_batch, autopilot_floor, autopilot_approve_min from ops.lie_campaigns where organization_id=$1 and id=$2 and archived_at is null for update`, [m.organizationId, campaignId]);
    if (!cur) throw notFound('campaign');
    const batch = i.batch ?? cur.autopilot_batch, floor = i.floor ?? cur.autopilot_floor;
    const approveMin = i.approveMin === undefined ? cur.autopilot_approve_min : i.approveMin;
    await c.query(
      `update ops.lie_campaigns set autopilot_enabled=$2, autopilot_batch=$3, autopilot_floor=$4, autopilot_approve_min=$6,
              autopilot_by=case when $2 then $5::uuid else autopilot_by end, autopilot_at=case when $2 then now() else autopilot_at end
        where id=$1`, [campaignId, i.enabled, batch, floor, m.id, approveMin]);
    // The approval rule applies to leads found from now on. Leads already
    // waiting were found under the old rule and stay with a person.
    if (approveMin !== cur.autopilot_approve_min)
      await c.query(`update ops.lie_opportunities set auto_approve_checked_at=now() where organization_id=$1 and campaign_id=$2 and approval_status='pending_approval' and auto_approve_checked_at is null`, [m.organizationId, campaignId]);
    await audit(c, ctx, { action: 'lie.autopilot_set', subjectType: 'lie_campaign', subjectId: campaignId, outcome: 'succeeded', metadata: { enabled: i.enabled, batch, floor, approveMin } });
    if (i.enabled) {
      const day = dayOf(ctx.now());
      // Its own key, so switching on again the same day checks again; the
      // run's per-day idempotency key still allows one run a day.
      await enqueue(c, { organizationId: m.organizationId, kind: AUTOPILOT_JOB, dedupeKey: `${dedupe(campaignId, day)}:set:${ctx.now().getTime()}`, payload: { campaignId, day }, correlationId: ctx.correlationId, maxAttempts: 3 });
    }
    return { enabled: i.enabled, batch, floor, approveMin };
  });
}

/** Worker tick: one check per enabled search per day. Dedupe keys keep
 *  several workers, and the ten-minute tick, from doubling it. */
export async function enqueueAutopilot(db: Db, now = new Date()) {
  const rows = await many<{ id: string; organization_id: string }>(db, `select id, organization_id from ops.lie_campaigns where autopilot_enabled and archived_at is null`);
  const day = dayOf(now);
  for (const r of rows) {
    await enqueue(db, { organizationId: r.organization_id, kind: AUTOPILOT_JOB, dedupeKey: dedupe(r.id, day), payload: { campaignId: r.id, day }, correlationId: `autopilot:${r.id}:${day}`, maxAttempts: 3 });
  }
  // Automatic approval: a pass for each search that has new, unchecked
  // leads waiting. One pass per search per ten minutes.
  const pending = await many<{ id: string; organization_id: string }>(db,
    `select c.id, c.organization_id from ops.lie_campaigns c where c.autopilot_enabled and c.autopilot_approve_min is not null and c.archived_at is null
        and exists (select 1 from ops.lie_opportunities o where o.organization_id=c.organization_id and o.campaign_id=c.id and o.approval_status='pending_approval' and o.auto_approve_checked_at is null)`);
  const bucket = Math.floor(now.getTime() / 600_000);
  for (const r of pending) {
    await enqueue(db, { organizationId: r.organization_id, kind: AUTO_APPROVE_JOB, dedupeKey: `${AUTO_APPROVE_JOB}:${r.id}:${bucket}`, payload: { campaignId: r.id }, correlationId: `autopilot-approve:${r.id}:${bucket}`, maxAttempts: 3 });
  }
  return { enqueued: rows.length, approvals: pending.length };
}

/** Looks once at each new lead of a search and approves the ones at or
 *  above its minimum lead score that have a phone number and are not on
 *  the do-not-contact list. Everything else stays with a person. */
export async function autoApprove(ctx: Ctx, campaignId: string): Promise<{ checked: number; approved: number }> {
  return tx(ctx.db, async (c) => {
    const camp = await one<{ organization_id: string; autopilot_enabled: boolean; autopilot_approve_min: number | null; autopilot_by: string | null; archived_at: Date | null }>(c,
      `select organization_id, autopilot_enabled, autopilot_approve_min, autopilot_by, archived_at from ops.lie_campaigns where id=$1 for update`, [campaignId]);
    if (!camp || camp.archived_at || !camp.autopilot_enabled || camp.autopilot_approve_min == null || !camp.autopilot_by) return { checked: 0, approved: 0 };
    const by = await one<{ id: string }>(c, `select id from ops.memberships where organization_id=$1 and id=$2 and status='active' and role in ('owner','manager')`, [camp.organization_id, camp.autopilot_by]);
    if (!by) return { checked: 0, approved: 0 };
    const min = camp.autopilot_approve_min;
    const rows = await many<{ id: string; score: number | null; ok: boolean }>(c,
      `select o.id, (o.qualification->'lead_score'->>'score')::int as score,
              (o.status='qualified' and b.phone_e164 is not null and coalesce((o.qualification->'lead_score'->>'score')::int, 0) >= $3
               and not exists (select 1 from ops.lie_suppressions s where s.organization_id=o.organization_id and s.lifted_at is null
                     and (s.business_id=o.business_id or (s.phone_e164 is not null and s.phone_e164=b.phone_e164) or (s.website_domain is not null and s.website_domain=b.website_domain)))) as ok
         from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id
        where o.organization_id=$1 and o.campaign_id=$2 and o.approval_status='pending_approval' and o.auto_approve_checked_at is null
        order by o.created_at limit 200 for update of o`, [camp.organization_id, campaignId, min]);
    let approved = 0;
    for (const r of rows) {
      if (r.ok) {
        await c.query(
          `update ops.lie_opportunities set approval_status='approved', approval_auto=true, approval_by=$2, approval_at=$3, approval_reason=null, approval_note=$4,
                  auto_approve_checked_at=$3, updated_at=now(), version=version+1 where id=$1`,
          [r.id, by.id, ctx.now(), `Approved by autopilot: lead score ${r.score} (minimum ${min}).`]);
        await audit(c, ctx, { organizationId: camp.organization_id, action: 'lie.lead_auto_approve', subjectType: 'lie_opportunity', subjectId: r.id, outcome: 'succeeded', metadata: { score: r.score, min, onBehalfOf: by.id } });
        approved++;
      } else {
        await c.query(`update ops.lie_opportunities set auto_approve_checked_at=$2 where id=$1`, [r.id, ctx.now()]);
      }
    }
    return { checked: rows.length, approved };
  });
}

/** Extracts that hold records for this state: Google Maps first (the
 *  only source with review counts for the can-pay score), then newest. */
export function extractsForState(state: string): Array<{ file: string; records: number; family: string }> {
  const out: Array<{ file: string; records: number; family: string; mtime: number }> = [];
  for (const e of listExtracts()) {
    const rows = readExtract(e.file);
    if (!rows.some((r) => (stateCode(r.address?.region) ?? stateCode(r.region)) === state)) continue;
    let mtime = 0;
    try { mtime = statSync(join(extractDir(), e.file)).mtimeMs; } catch { /* listed a moment ago; treat as oldest */ }
    out.push({ file: e.file, records: rows.length, family: sourceFamily(e.source), mtime });
  }
  return out.sort((a, b) => Number(b.family === 'gmaps') - Number(a.family === 'gmaps') || b.mtime - a.mtime).map((r) => ({ file: r.file, records: r.records, family: r.family }));
}

/** The daily check for one search. Returns what it did; the same record
 *  is saved on the search so the Find leads card can show it. */
export async function autopilotTick(ctx: Ctx, campaignId: string, day: string): Promise<AutopilotLast> {
  const camp = await one<CampaignRow>(ctx.db,
    `select c.id, c.organization_id, c.name, c.mode, c.state, c.industries, c.archived_at, c.autopilot_enabled, c.autopilot_batch, c.autopilot_floor, c.autopilot_by, c.autopilot_at, c.autopilot_last, c.autopilot_approve_min,
            ${WAITING_SQL} as waiting
       from ops.lie_campaigns c where c.id=$1`, [campaignId]);
  const at = ctx.now().toISOString();
  if (!camp || camp.archived_at || !camp.autopilot_enabled || !camp.autopilot_by) return { at, day, action: 'off', waiting: camp?.waiting ?? 0 };
  const save = async (last: AutopilotLast) => {
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.lie_campaigns set autopilot_last=$2 where id=$1`, [campaignId, JSON.stringify(last)]);
      await audit(c, ctx, { organizationId: camp.organization_id, action: 'lie.autopilot_check', subjectType: 'lie_campaign', subjectId: campaignId, outcome: 'succeeded',
        metadata: { action: last.action, waiting: last.waiting, ...(last.run_id ? { runId: last.run_id } : {}), ...(last.file ? { file: last.file } : {}) } });
    });
    return last;
  };
  const base = { at, day, waiting: camp.waiting };

  // The person who switched it on must still be an active owner or manager.
  const by = await one<{ id: string }>(ctx.db, `select id from ops.memberships where organization_id=$1 and id=$2 and status='active' and role in ('owner','manager')`, [camp.organization_id, camp.autopilot_by]);
  if (!by) return save({ ...base, action: 'owner_inactive', detail: 'The person who switched autopilot on is no longer an active owner or manager. Switch it on again to continue.' });

  const busy = await one<{ id: string }>(ctx.db, `select id from ops.lie_runs where organization_id=$1 and campaign_id=$2 and status in ('queued','running') limit 1`, [camp.organization_id, campaignId]);
  if (busy) return save({ ...base, action: 'running', run_id: busy.id, detail: 'A search for this is still running.' });

  if (camp.waiting >= camp.autopilot_floor) return save({ ...base, action: 'enough', detail: `${camp.waiting} leads are waiting; refills start below ${camp.autopilot_floor}.` });

  const files = extractsForState(camp.state);
  if (!files.length) return save({ ...base, action: 'no_extract', detail: `No loaded extract has records for ${camp.state}. Load or pull one from Sources.` });
  // Continue each extract where this search's last run stopped in it.
  const used = await many<{ file: string; offset: number }>(ctx.db,
    `select cursor->>'file' as file, max((cursor->>'offset')::int)::int as offset from ops.lie_runs where organization_id=$1 and campaign_id=$2 group by 1`, [camp.organization_id, campaignId]);
  const offsetOf = (file: string) => used.find((u) => u.file === file)?.offset ?? 0;
  const pick = files.find((f) => offsetOf(f.file) < f.records);
  if (!pick) return save({ ...base, action: 'extract_used_up', detail: `Every loaded extract for ${camp.state} has been searched to the end. Pull a fresh one from Sources.` });

  const run = await createRunFor(ctx, { organizationId: camp.organization_id, id: by.id }, campaignId, {
    file: pick.file, target: camp.autopilot_batch, startOffset: offsetOf(pick.file), idempotencyKey: `autopilot:${campaignId}:${day}`, overrides: { autopilot: true, day },
    // A run checks its target once a page, so a small batch uses a small
    // page: it stops close to the number asked for, not a full page past it.
    limits: { per_page: Math.min(50, Math.max(10, camp.autopilot_batch)) },
  });
  // One run a day: a second check on the same day finds the day's run already there.
  if (run.replayed) return save({ ...base, action: 'already_ran', run_id: run.id, detail: 'Today\'s refill already ran. The next check is tomorrow.' });
  return save({ ...base, action: 'started', run_id: run.id, file: pick.file, detail: `Looking for ${camp.autopilot_batch} more qualified leads.` });
}
