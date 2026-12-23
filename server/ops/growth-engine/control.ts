import type { Ctx } from '../context';
import type { Queryable } from '../db';
import { many, one, tx } from '../db';
import { member, requireOwnerStepUp, requireRole } from '../authz';
import { audit } from '../audit';
import { conflict, invalid, notFound } from '../errors';
import {
  CAPABILITIES, CAPABILITY, CHANNELS, applyOutcome, effectiveMode, promotionBlockers,
  type AuditOutcome, type CapState, type Channel, type Gate, type Mode, MAILBOX_DAILY, cleanMailboxes } from './model';

// Growth engine control plane: the global pause, channel pauses and goals,
// capability modes and limits, and the trust record. Policy order (brief
// §2): global pause > tenant > certification > channel > consent >
// provider > budget > approved version > job. Every change is versioned in
// ge_policy_history with the old and new state.

export interface SettingsRow { organization_id: string; paused: boolean; paused_reason: string | null; paused_at: Date | null; objective: Record<string, unknown>; daily_cap_minor: string; monthly_cap_minor: string; second_review: 'off' | 'shadow' | 'on'; sender: Sender; autorun: boolean; version: number }
export interface ChannelRow { channel: Channel; paused: boolean; paused_reason: string | null; goal: Record<string, unknown>; version: number }
export interface CapRow extends CapState { id: string; channel: Channel; effect: 'internal' | 'external'; limits: Record<string, number>; policy_version: number; version: number; last_run_at: Date | null; updated_at: Date }

/** Creates the organization's settings, channel and capability rows once. Safe to repeat. */
export async function ensureSeeded(q: Queryable, orgId: string) {
  await q.query(`insert into ops.ge_settings (organization_id) values ($1) on conflict do nothing`, [orgId]);
  await q.query(`insert into ops.ge_channels (organization_id, channel) select $1, unnest($2::text[]) on conflict do nothing`, [orgId, [...CHANNELS]]);
  for (const c of CAPABILITIES) {
    await q.query(`insert into ops.ge_capabilities (organization_id, channel, key, effect, desired_mode, limits) values ($1,$2,$3,$4,$5,$6) on conflict (organization_id, key) do nothing`,
      [orgId, c.channel, c.key, c.effect, c.defaultMode, JSON.stringify(c.defaultLimits)]);
  }
}

export async function settings(q: Queryable, orgId: string): Promise<SettingsRow> {
  await ensureSeeded(q, orgId);
  return (await one<SettingsRow>(q, `select * from ops.ge_settings where organization_id=$1`, [orgId]))!;
}

/** Academy certification: an active agent holds the matching active capability. */
export async function certifiedSet(q: Queryable, orgId: string): Promise<Set<string>> {
  const rows = await many<{ capability: string }>(q, `select distinct c.capability from ops.agent_capabilities c join ops.agent_identities a on a.id=c.agent_id
     where c.organization_id=$1 and c.status='active' and a.status='active'`, [orgId]);
  return new Set(rows.map((r) => r.capability));
}

/** Whether an external capability could reach its provider (names only, no secrets). */
export function connection(ctx: Pick<Ctx, 'cfg'>, key: string): { connected: boolean; reason: string | null } {
  const def = CAPABILITY[key];
  if (!def || def.effect === 'internal') return { connected: true, reason: null };
  const f = ctx.cfg.flags;
  if (key === 'prospecting.first_contact') return f.outreach && f.email ? { connected: true, reason: null } : { connected: false, reason: 'Sending is off (OPS_FLAG_OUTREACH and OPS_FLAG_EMAIL)' };
  if (key === 'inquiries.ack' || key === 'referrals.ask') return f.email ? { connected: true, reason: null } : { connected: false, reason: 'Email is off (OPS_FLAG_EMAIL)' };
  if (key === 'organic.publish') return { connected: false, reason: 'No publishing account is connected; approved posts are handed to you to post' };
  if (key === 'paid.launch') return { connected: false, reason: 'No ad account is connected' };
  if (key === 'recruitment.post') return { connected: false, reason: 'No job board is connected; approved posts are handed to you' };
  return { connected: false, reason: 'Not connected' };
}

export interface CapView extends CapRow {
  title: string; what: string; owner_always: boolean;
  effective: Mode; effective_reason: string | null; certified: boolean; connected: boolean; connection_reason: string | null;
  promotion_blockers: string[];
}

/** Every capability with its desired and effective mode and why. */
export async function capabilityViews(ctx: Pick<Ctx, 'cfg' | 'now'>, q: Queryable, orgId: string): Promise<{ settings: SettingsRow; channels: ChannelRow[]; capabilities: CapView[] }> {
  const s = await settings(q, orgId);
  const channels = await many<ChannelRow>(q, `select channel, paused, paused_reason, goal, version from ops.ge_channels where organization_id=$1`, [orgId]);
  const caps = await many<CapRow>(q, `select * from ops.ge_capabilities where organization_id=$1`, [orgId]);
  const cert = await certifiedSet(q, orgId);
  const order = new Map(CAPABILITIES.map((c, i) => [c.key, i]));
  caps.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
  const now = ctx.now();
  return {
    settings: s, channels: CHANNELS.map((c) => channels.find((x) => x.channel === c)!),
    capabilities: caps.filter((c) => CAPABILITY[c.key]).map((c) => {
      const def = CAPABILITY[c.key];
      const ch = channels.find((x) => x.channel === c.channel)!;
      const con = connection(ctx, c.key);
      const certified = cert.has(def.academy);
      const g: Gate = { globalPaused: s.paused, globalReason: s.paused_reason, channelPaused: ch.paused, channelReason: ch.paused_reason, certified, connected: con.connected, connectionReason: con.reason };
      const eff = effectiveMode(c, g);
      return { ...c, title: def.title, what: def.what, owner_always: def.ownerAlways, effective: eff.mode, effective_reason: eff.reason, certified, connected: con.connected, connection_reason: con.reason, promotion_blockers: promotionBlockers(c, { certified }, now) };
    }),
  };
}

/** The policy decision for one capability right now (checked at enqueue and again before dispatch). */
export async function policyFor(ctx: Pick<Ctx, 'cfg' | 'now'>, q: Queryable, orgId: string, key: string) {
  const v = await capabilityViews(ctx, q, orgId);
  const c = v.capabilities.find((x) => x.key === key);
  if (!c) throw notFound('capability');
  return { cap: c, settings: v.settings, mode: c.effective, reason: c.effective_reason };
}

async function history(q: Queryable, ctx: Ctx, orgId: string, scope: 'global' | 'channel' | 'capability' | 'settings', key: string, oldState: unknown, newState: unknown, reason: string | null) {
  const actor = ctx.principal.kind === 'user' ? { kind: 'user', id: ctx.principal.membership?.id ?? null } : ctx.principal.kind === 'agent' ? { kind: 'agent', id: ctx.principal.agentId } : { kind: 'system', id: null };
  await q.query(`insert into ops.ge_policy_history (organization_id, scope, scope_key, actor_kind, actor_id, old_state, new_state, reason) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [orgId, scope, key, actor.kind, actor.id, JSON.stringify(oldState), JSON.stringify(newState), reason]);
}

/** Pause is easy (owner or manager, no step-up): it only stops new work.
 *  Resuming needs the owner with a fresh step-up. Pausing never cancels
 *  what a provider already accepted; those actions are reconciled and listed. */
export async function setGlobalPause(ctx: Ctx, i: { paused: boolean; reason?: string | null; expectedVersion: number }) {
  const m = i.paused ? requireRole(ctx, 'owner', 'manager') : null;
  return tx(ctx.db, async (c) => {
    const who = m ?? await requireOwnerStepUp(ctx, c, 'growth.resume');
    await ensureSeeded(c, who.organizationId);
    const s = (await one<SettingsRow>(c, `select * from ops.ge_settings where organization_id=$1 for update`, [who.organizationId]))!;
    if (s.version !== i.expectedVersion) throw conflict('stale', 'Someone changed this a moment ago. Reload and try again.');
    if (i.paused && !i.reason?.trim()) throw invalid('Say why you are pausing.');
    await c.query(`update ops.ge_settings set paused=$2, paused_reason=$3, paused_by=$4, paused_at=case when $2 then now() end, version=version+1, updated_by=$4, updated_at=now() where organization_id=$1`,
      [who.organizationId, i.paused, i.paused ? i.reason!.trim() : null, who.id]);
    await history(c, ctx, who.organizationId, 'global', 'pause', { paused: s.paused, reason: s.paused_reason }, { paused: i.paused, reason: i.reason ?? null }, i.reason ?? null);
    // Not yet sent actions stop here; anything already with a provider stays listed for reconciliation.
    const held = i.paused ? (await c.query(`update ops.ge_actions set state='blocked', blocked_reason='Paused before it was sent', updated_at=now() where organization_id=$1 and state in ('approved','queued') returning id`, [who.organizationId])).rowCount : 0;
    const inFlight = (await one<{ n: number }>(c, `select count(*)::int n from ops.ge_actions where organization_id=$1 and state in ('executing','uncertain')`, [who.organizationId]))!.n;
    await audit(c, ctx, { action: i.paused ? 'growth.pause' : 'growth.resume', subjectType: 'ge_settings', outcome: 'succeeded', metadata: { reason: i.reason ?? null, held, in_flight: inFlight } });
    return { paused: i.paused, held, in_flight: inFlight, note: inFlight ? `${inFlight} action${inFlight === 1 ? ' was' : 's were'} already with a provider; they are being reconciled, not stopped.` : null };
  });
}

export async function setChannel(ctx: Ctx, channel: Channel, i: { paused?: boolean; reason?: string | null; goal?: Record<string, number>; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const pausingOnly = i.paused === true && i.goal === undefined;
    const who = pausingOnly ? requireRole(ctx, 'owner', 'manager') : await requireOwnerStepUp(ctx, c, 'growth.channel');
    await ensureSeeded(c, who.organizationId);
    const ch = (await one<ChannelRow>(c, `select channel, paused, paused_reason, goal, version from ops.ge_channels where organization_id=$1 and channel=$2 for update`, [who.organizationId, channel]))!;
    if (ch.version !== i.expectedVersion) throw conflict('stale', 'Someone changed this a moment ago. Reload and try again.');
    if (i.paused && !i.reason?.trim()) throw invalid('Say why you are pausing.');
    const next = { paused: i.paused ?? ch.paused, paused_reason: i.paused === false ? null : i.paused ? i.reason!.trim() : ch.paused_reason, goal: i.goal ?? ch.goal };
    await c.query(`update ops.ge_channels set paused=$3, paused_reason=$4, goal=$5, version=version+1, updated_by=$6, updated_at=now() where organization_id=$1 and channel=$2`,
      [who.organizationId, channel, next.paused, next.paused_reason, JSON.stringify(next.goal), who.id]);
    await history(c, ctx, who.organizationId, 'channel', channel, ch, next, i.reason ?? null);
    await audit(c, ctx, { action: 'growth.channel_set', subjectType: 'ge_channel', outcome: 'succeeded', metadata: { channel, ...next } });
    return { channel, ...next, version: ch.version + 1 };
  });
}

/** Choose a capability's mode and limits. Lowering a mode or a limit is
 *  allowed to owner/manager; raising anything needs the owner with step-up,
 *  and Auto also needs the promotion rule. The policy version goes up, so
 *  approvals given under the old policy no longer dispatch. */
export async function setCapability(ctx: Ctx, key: string, i: { mode?: Mode; limits?: Record<string, number>; clearCritical?: boolean; reason?: string | null; expectedVersion: number }) {
  const RANK: Record<Mode, number> = { off: 0, prepare: 1, auto: 2 };
  return tx(ctx.db, async (c) => {
    const base = member(ctx);
    await ensureSeeded(c, base.organizationId);
    const cap = await one<CapRow>(c, `select * from ops.ge_capabilities where organization_id=$1 and key=$2 for update`, [base.organizationId, key]);
    if (!cap || !CAPABILITY[key]) throw notFound('capability');
    if (cap.version !== i.expectedVersion) throw conflict('stale', 'Someone changed this a moment ago. Reload and try again.');
    const raising = (i.mode && RANK[i.mode] > RANK[cap.desired_mode]) || i.clearCritical
      || (i.limits && Object.entries(i.limits).some(([k, v]) => v > (cap.limits[k] ?? 0)));
    const who = raising ? await requireOwnerStepUp(ctx, c, 'growth.capability') : requireRole(ctx, 'owner', 'manager');
    if (i.limits) for (const [k, v] of Object.entries(i.limits)) if (!/^per_(run|day|week)$/.test(k) || !Number.isInteger(v) || v < 0 || v > 500) throw invalid(`Limit ${k} must be a whole number from 0 to 500.`);
    if (i.mode === 'auto' && cap.desired_mode !== 'auto') {
      const cert = await certifiedSet(c, who.organizationId);
      const blockers = promotionBlockers(cap, { certified: cert.has(CAPABILITY[key].academy) }, ctx.now());
      if (blockers.length) throw conflict('not_eligible', `Auto is not available yet: ${blockers.join('; ')}.`, { blockers });
    }
    const next = {
      desired_mode: i.mode ?? cap.desired_mode,
      limits: i.limits ? { ...cap.limits, ...i.limits } : cap.limits,
      critical_at: i.clearCritical ? null : cap.critical_at,
      critical_reason: i.clearCritical ? null : cap.critical_reason ?? null,
    };
    await c.query(`update ops.ge_capabilities set desired_mode=$3, limits=$4, critical_at=$5, critical_reason=$6, policy_version=policy_version+1, version=version+1,
        demoted_reason=case when $3='auto' then null else demoted_reason end, updated_by=$7, updated_at=now() where organization_id=$1 and key=$2`,
      [who.organizationId, key, next.desired_mode, JSON.stringify(next.limits), next.critical_at, next.critical_reason, who.id]);
    // Approvals waiting under the old policy are no longer valid.
    const voided = await invalidatePending(c, who.organizationId, key, 'The policy changed after this was prepared');
    await history(c, ctx, who.organizationId, 'capability', key, { desired_mode: cap.desired_mode, limits: cap.limits, critical_at: cap.critical_at }, next, i.reason ?? null);
    await audit(c, ctx, { action: 'growth.capability_set', subjectType: 'ge_capability', subjectId: cap.id, outcome: 'succeeded', metadata: { key, ...next, voided } });
    return { key, ...next, policy_version: cap.policy_version + 1, version: cap.version + 1, voided };
  });
}

/** Settings the owner approves: objective, spend ceilings, the second reviewer. */
export interface Sender { name?: string; business?: string; address?: string; reply_to?: string; /** First emails rotate across these (same verified domain). */ mailboxes?: string[]; per_mailbox_daily?: number }
export async function setSettings(ctx: Ctx, i: { objective?: Record<string, number>; dailyCapMinor?: number; monthlyCapMinor?: number; secondReview?: 'off' | 'shadow' | 'on'; sender?: Sender; autorun?: boolean; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const who = await requireOwnerStepUp(ctx, c, 'growth.settings');
    await ensureSeeded(c, who.organizationId);
    const s = (await one<SettingsRow>(c, `select * from ops.ge_settings where organization_id=$1 for update`, [who.organizationId]))!;
    if (s.version !== i.expectedVersion) throw conflict('stale', 'Someone changed this a moment ago. Reload and try again.');
    if (i.secondReview && i.secondReview !== 'off' && !ctx.providers.secondReviewer) throw conflict('not_connected', 'The second reviewer is not connected. See owner task OT-GROWTH-07.');
    const next = { objective: i.objective ?? s.objective, daily_cap_minor: i.dailyCapMinor ?? Number(s.daily_cap_minor), monthly_cap_minor: i.monthlyCapMinor ?? Number(s.monthly_cap_minor), second_review: i.secondReview ?? s.second_review, sender: i.sender ? { ...i.sender, mailboxes: cleanMailboxes(i.sender.mailboxes), per_mailbox_daily: Math.min(50, Math.max(1, Math.round(i.sender.per_mailbox_daily ?? MAILBOX_DAILY))) } : s.sender, autorun: i.autorun ?? s.autorun };
    if (next.daily_cap_minor > next.monthly_cap_minor && next.monthly_cap_minor > 0) throw invalid('The daily ceiling cannot be above the monthly ceiling.');
    await c.query(`update ops.ge_settings set objective=$2, daily_cap_minor=$3, monthly_cap_minor=$4, second_review=$5, sender=$6, autorun=$7, version=version+1, updated_by=$8, updated_at=now() where organization_id=$1`,
      [who.organizationId, JSON.stringify(next.objective), next.daily_cap_minor, next.monthly_cap_minor, next.second_review, JSON.stringify(next.sender), next.autorun, who.id]);
    // A changed sender changes every draft's footer: waiting first emails are re-prepared.
    // Mailboxes are not in the footer, so changing only them keeps the drafts.
    const footer = (x: Sender | null | undefined) => JSON.stringify([x?.name ?? '', x?.business ?? '', x?.address ?? '', x?.reply_to ?? '']);
    if (i.sender && footer(i.sender) !== footer(s.sender)) {
      await invalidatePending(c, who.organizationId, 'prospecting.first_contact', 'The sender details changed after this was prepared');
      await invalidatePending(c, who.organizationId, 'referrals.ask', 'The sender details changed after this was prepared');
      // Drafts held only for missing sender details are released, so the next run prepares them again.
      await c.query(`update ops.ge_artifacts set status='canceled', updated_at=now() where organization_id=$1 and status in ('held','pending_owner') and kind in ('email_draft','referral_ask')`, [who.organizationId]);
    }
    await history(c, ctx, who.organizationId, 'settings', 'settings', { objective: s.objective, daily_cap_minor: Number(s.daily_cap_minor), monthly_cap_minor: Number(s.monthly_cap_minor), second_review: s.second_review, sender: s.sender, autorun: s.autorun }, next, null);
    await audit(c, ctx, { action: 'growth.settings_set', subjectType: 'ge_settings', outcome: 'succeeded', metadata: next });
    return { ...next, version: s.version + 1 };
  });
}

/** Approvals waiting for a capability become invalid (policy, consent or body changed). */
export async function invalidatePending(q: Queryable, orgId: string, key: string, why: string): Promise<number> {
  const rows = await many<{ batch_id: string }>(q, `update ops.ge_actions set state='blocked', blocked_reason=$3, updated_at=now()
      where organization_id=$1 and capability_key=$2 and state in ('pending_approval','approved','queued') returning batch_id`, [orgId, key, why]);
  const batches = [...new Set(rows.map((r) => r.batch_id).filter(Boolean))];
  if (batches.length) {
    await q.query(`update ops.ge_batches set status='invalidated' where organization_id=$1 and id=any($2::uuid[]) and status='pending'`, [orgId, batches]);
    await q.query(`update ops.approvals set status='invalidated', decided_at=now(), reason=$3 where organization_id=$1 and kind='growth_batch' and subject_id=any($2::uuid[]) and status='pending'`, [orgId, batches, why]);
  }
  return rows.length;
}

/** Records one audited decision on a capability's trust record. */
export async function recordOutcome(q: Queryable, ctx: Pick<Ctx, 'now' | 'principal' | 'correlationId'>, orgId: string, key: string, outcome: AuditOutcome, reason: string | null = null) {
  const cap = await one<CapRow>(q, `select * from ops.ge_capabilities where organization_id=$1 and key=$2 for update`, [orgId, key]);
  if (!cap) return null;
  const u = applyOutcome(cap, outcome, ctx.now(), reason);
  await q.query(`update ops.ge_capabilities set audit_streak=$3, rejections=$4, desired_mode=$5, critical_at=$6, critical_reason=$7, demoted_reason=$8, updated_at=now(),
      policy_version=case when $5 <> desired_mode or ($6::timestamptz is not null and critical_at is null) then policy_version+1 else policy_version end where organization_id=$1 and key=$2`,
    [orgId, key, u.audit_streak, JSON.stringify(u.rejections), u.desired_mode, u.critical_at, u.critical_reason, u.demoted_reason]);
  if (u.desired_mode !== cap.desired_mode || (u.critical_at && !cap.critical_at)) {
    await q.query(`insert into ops.ge_policy_history (organization_id, scope, scope_key, actor_kind, old_state, new_state, reason) values ($1,'capability',$2,'system',$3,$4,$5)`,
      [orgId, key, JSON.stringify({ desired_mode: cap.desired_mode, critical_at: cap.critical_at }), JSON.stringify({ desired_mode: u.desired_mode, critical_at: u.critical_at }), u.demoted_reason ?? u.critical_reason]);
    await audit(q, ctx, { organizationId: orgId, action: 'growth.capability_demoted', subjectType: 'ge_capability', subjectId: cap.id, outcome: 'succeeded', metadata: { key, from: cap.desired_mode, to: u.desired_mode, critical: !!u.critical_at, reason: u.demoted_reason ?? u.critical_reason } });
  }
  return u;
}

export async function policyHistory(ctx: Ctx, limit = 50) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db, `select h.scope, h.scope_key, h.actor_kind, coalesce(mm.display_name, mm.email) actor, h.old_state, h.new_state, h.reason, h.occurred_at
      from ops.ge_policy_history h left join ops.memberships mm on mm.id=h.actor_id where h.organization_id=$1 order by h.occurred_at desc limit $2`, [m.organizationId, limit]);
}
