import type { Ctx } from '../context';
import { many, one } from '../db';
import { requireRole } from '../authz';
import { notFound } from '../errors';
import { spendSummary } from './budget';
import { capabilityViews } from './control';
import { CAPABILITY, CHANNELS, rate, sortDecisions, type Channel, type Urgency } from './model';

// The CEO home (brief §1): Today (3–5 real metrics), Needs you (owner
// decisions and blocked dependencies only, recommendation first), Handled
// by agents (a digest, failures apart), and the six departments as a
// compact projection of the same channel records. Nothing is invented:
// a value that cannot be measured says so.

export interface Decision {
  key: string;
  kind: 'batch' | 'approval' | 'exception' | 'owner_task' | 'reply' | 'critical';
  urgency: Urgency;
  title: string;
  channel: Channel | null;
  recommendation: string;
  outcome: string;
  cost: string;
  why_owner: string;
  policy: string | null;
  state: string;
  href: string;
  due_at: string | null;
  created_at: string;
  count?: number;
  snoozed_until?: string | null;
  approval?: { id: string; subject_hash: string } | null;
}

const OTHER_APPROVAL: Record<string, string> = {
  proposal: 'Approve a proposal', agreement_send: 'Send an agreement', delivery_release: 'Release a delivery', outreach_send: 'Approve an outreach message', plan: 'Approve a project plan',
  capability: 'Approve an agent capability', document_send: 'Send a document', marketing_launch: 'Approve a marketing launch', ad_change: 'Approve an ad change', publish: 'Approve a publish', dns_change: 'Approve a DNS change',
  workflow_run: 'Approve a workflow run', academy_practical: 'Approve an Academy practical', execution_grant: 'Approve an execution grant',
};

export async function decisions(ctx: Ctx, filter: 'awaiting' | 'critical' | 'snoozed' | 'resolved' = 'awaiting'): Promise<Decision[]> {
  const m = requireRole(ctx, 'owner', 'manager');
  const org = m.organizationId;
  const now = ctx.now();
  const out: Decision[] = [];
  if (filter === 'resolved') {
    const rows = await many<{ id: string; kind: string; status: string; decided_at: Date; reason: string | null; title: string | null; channel: Channel | null }>(ctx.db,
      `select a.id, a.kind, a.status, a.decided_at, a.reason, b.title, b.channel from ops.approvals a left join ops.ge_batches b on b.id=a.subject_id and a.kind='growth_batch'
        where a.organization_id=$1 and a.status<>'pending' and a.decided_at > now() - interval '7 days' order by a.decided_at desc limit 50`, [org]);
    return rows.map((r) => ({ key: `approval:${r.id}`, kind: 'approval', urgency: 'low', title: r.title ?? OTHER_APPROVAL[r.kind] ?? r.kind, channel: r.channel, recommendation: '', outcome: r.status, cost: '', why_owner: '', policy: r.reason, state: r.status, href: r.kind === 'growth_batch' ? `/app/overview/decision/approval:${r.id}` : '/app/overview/inbox', due_at: null, created_at: new Date(r.decided_at).toISOString() }));
  }
  // 1. Exact growth batches waiting for the owner.
  const batches = await many<{ approval_id: string; subject_hash: string; batch_id: string; title: string; channel: Channel; n: number; requested_at: Date; cap: string; synthetic: boolean }>(ctx.db, `
    select a.id approval_id, a.subject_hash, b.id batch_id, b.title, b.channel, cardinality(b.action_ids) n, a.requested_at, a.recipient_scope->>'capability' cap,
      exists (select 1 from ops.ge_actions x where x.batch_id=b.id and x.synthetic) synthetic
      from ops.approvals a join ops.ge_batches b on b.id=a.subject_id where a.organization_id=$1 and a.kind='growth_batch' and a.status='pending'`, [org]);
  for (const b of batches) {
    const def = CAPABILITY[b.cap];
    out.push({
      key: `approval:${b.approval_id}`, kind: 'batch', urgency: b.channel === 'website_inquiries' ? 'high' : 'normal',
      title: `${b.synthetic ? '[Sandbox] ' : ''}${b.title}`, channel: b.channel,
      recommendation: `Approve these ${b.n} exact draft${b.n === 1 ? '' : 's'}. Each passed the evidence check and an independent review.`,
      outcome: b.channel === 'website_inquiries' ? 'Faster first reply to people who asked' : 'Each recipient gets exactly the text shown',
      cost: 'No new spend', why_owner: def?.ownerAlways ? 'You approve every one of these' : 'Not yet trusted to run on its own (Prepare)',
      policy: `${b.cap} policy`, state: 'Owner approval required', href: `/app/overview/decision/approval:${b.approval_id}`,
      due_at: b.channel === 'website_inquiries' ? new Date(new Date(b.requested_at).getTime() + 3_600_000).toISOString() : null,
      created_at: new Date(b.requested_at).toISOString(), count: b.n, approval: { id: b.approval_id, subject_hash: b.subject_hash },
    });
  }
  // 2. Every other approval in the existing queue (decided where it always was).
  const others = await many<{ id: string; kind: string; requested_at: Date }>(ctx.db, `select id, kind, requested_at from ops.approvals where organization_id=$1 and status='pending' and kind<>'growth_batch'`, [org]);
  for (const a of others) out.push({ key: `approval:${a.id}`, kind: 'approval', urgency: 'normal', title: OTHER_APPROVAL[a.kind] ?? `Approve: ${a.kind.replace(/_/g, ' ')}`, channel: null, recommendation: 'Open it in Approvals and inbox.', outcome: '', cost: 'See the item', why_owner: 'Owner approval is required for this kind', policy: null, state: 'Owner approval required', href: '/app/overview/inbox', due_at: null, created_at: new Date(a.requested_at).toISOString() });
  // 3. Exceptions: reviewers disagreed, evidence is stale, or revisions ran out.
  const esc = await many<{ id: string; kind: string; channel: Channel; validation: { why?: string; code?: string }; content: Record<string, unknown>; updated_at: Date; synthetic: boolean }>(ctx.db,
    `select id, kind, channel, validation, content, updated_at, synthetic from ops.ge_artifacts where organization_id=$1 and status='escalated' order by updated_at desc limit 30`, [org]);
  for (const e of esc) out.push({ key: `artifact:${e.id}`, kind: 'exception', urgency: 'high', title: `${e.synthetic ? '[Sandbox] ' : ''}Check a ${e.kind.replace(/_/g, ' ')}${e.content.business ? ` for ${e.content.business}` : ''}`, channel: e.channel,
    recommendation: e.validation.why ?? 'Look at the draft and its evidence.', outcome: 'Resolve, then it continues or stops', cost: 'No new spend', why_owner: 'The agents could not settle it within two tries', policy: e.validation.code ?? null, state: 'Exception', href: `/app/overview/decision/artifact:${e.id}`, due_at: null, created_at: new Date(e.updated_at).toISOString() });
  // 4. Held work that needs an owner setup step (one card per reason).
  const held = await many<{ why: string; channel: Channel; n: number; at: Date }>(ctx.db, `select validation->>'why' why, min(channel) channel, count(*)::int n, max(updated_at) at from ops.ge_artifacts where organization_id=$1 and status='held' group by 1`, [org]);
  for (const h of held) out.push({ key: `held:${(h.why ?? '').slice(0, 60)}`, kind: 'owner_task', urgency: 'normal', title: `${h.n} draft${h.n === 1 ? '' : 's'} waiting on a setup step`, channel: h.channel, recommendation: h.why ?? 'See the drafts', outcome: 'The drafts can go for approval', cost: 'No new spend', why_owner: 'Only you can set this up', policy: null, state: 'Blocked', href: '/app/outreach/autonomy', due_at: null, created_at: new Date(h.at).toISOString(), count: h.n });
  // 5. Approved actions that could not leave (switch off, not connected): blocked dependencies.
  const stuck = await many<{ why: string; n: number; at: Date; channel: Channel }>(ctx.db, `select blocked_reason why, count(*)::int n, max(updated_at) at, min(channel) channel from ops.ge_actions where organization_id=$1 and state='blocked' and authorized_at is not null and updated_at > now() - interval '14 days' group by 1`, [org]);
  for (const s of stuck) out.push({ key: `blocked:${(s.why ?? '').slice(0, 60)}`, kind: 'owner_task', urgency: 'normal', title: `${s.n} approved item${s.n === 1 ? '' : 's'} did not go out`, channel: s.channel, recommendation: s.why ?? 'See Activity', outcome: 'Fix the cause, then approve again', cost: 'No new spend', why_owner: 'A switch or connection only you control', policy: null, state: 'Blocked', href: '/app/outreach/autonomy', due_at: null, created_at: new Date(s.at).toISOString(), count: s.n });
  // 6. Replies a person should handle.
  const replies = await many<{ id: string; classification: string; excerpt: string; received_at: Date; name: string | null }>(ctx.db, `select r.id, r.classification, r.excerpt, r.received_at, b.name from ops.ge_replies r left join ops.lie_businesses b on b.id=r.business_id
      where r.organization_id=$1 and r.handled_at is null and r.classification in ('positive','question','objection','ambiguous') and r.received_at > now() - interval '14 days' order by r.received_at desc limit 20`, [org]);
  for (const r of replies) out.push({ key: `reply:${r.id}`, kind: 'reply', urgency: r.classification === 'positive' ? 'high' : 'normal', title: `${r.name ?? 'A prospect'} replied (${r.classification})`, channel: 'business_prospecting', recommendation: r.classification === 'positive' ? 'Call them or offer two times.' : 'Read it and answer yourself.', outcome: 'A conversation', cost: 'No new spend', why_owner: 'Replies get a person', policy: null, state: 'Awaiting you', href: `/app/overview/decision/reply:${r.id}`, due_at: null, created_at: new Date(r.received_at).toISOString() });
  // 7. Critical: a capability stopped itself, or work is uncertain at a provider.
  const v = await capabilityViews(ctx, ctx.db, org);
  for (const c of v.capabilities.filter((x) => x.critical_at)) out.push({ key: `critical:${c.key}`, kind: 'critical', urgency: 'critical', title: `${c.title} stopped`, channel: c.channel, recommendation: `Read why, then clear it in Autonomy: ${c.critical_reason ?? ''}`, outcome: 'It can run again', cost: 'No new spend', why_owner: 'Only you can clear a critical stop', policy: null, state: 'Paused', href: '/app/outreach/autonomy', due_at: null, created_at: new Date(c.critical_at as Date).toISOString() });
  const uncertain = (await one<{ n: number }>(ctx.db, `select count(*)::int n from ops.ge_actions where organization_id=$1 and state='uncertain'`, [org]))!.n;
  if (uncertain) out.push({ key: 'uncertain', kind: 'critical', urgency: 'critical', title: `${uncertain} send${uncertain === 1 ? '' : 's'} with an unknown result`, channel: null, recommendation: 'They are being reconciled with the provider; nothing is re-sent blindly.', outcome: 'Each ends confirmed or blocked', cost: 'No new spend', why_owner: 'You should know', policy: null, state: 'Reconciling', href: '/app/outreach/autonomy', due_at: null, created_at: now.toISOString() });

  const snoozes = new Map((await many<{ decision_key: string; snoozed_until: Date }>(ctx.db, `select decision_key, snoozed_until from ops.ge_decision_states where organization_id=$1 and snoozed_until > now()`, [org])).map((s) => [s.decision_key, s.snoozed_until]));
  const withSnooze = out.map((d) => ({ ...d, snoozed_until: snoozes.has(d.key) ? new Date(snoozes.get(d.key)!).toISOString() : null }));
  const shown = filter === 'snoozed' ? withSnooze.filter((d) => d.snoozed_until) : filter === 'critical' ? withSnooze.filter((d) => d.urgency === 'critical' && !d.snoozed_until) : withSnooze.filter((d) => !d.snoozed_until);
  return sortDecisions(shown);
}

export async function snooze(ctx: Ctx, key: string, hours: number) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (key.startsWith('critical')) return { snoozed: false, reason: 'Critical items cannot be snoozed.' };
  const until = new Date(ctx.now().getTime() + hours * 3_600_000);
  await ctx.db.query(`insert into ops.ge_decision_states (organization_id, decision_key, snoozed_until, updated_by) values ($1,$2,$3,$4)
      on conflict (organization_id, decision_key) do update set snoozed_until=excluded.snoozed_until, updated_by=excluded.updated_by, updated_at=now()`, [m.organizationId, key, hours > 0 ? until : null, m.id]);
  return { snoozed: hours > 0, until: hours > 0 ? until.toISOString() : null };
}

/** One decision in full: the exact items, their evidence and reviews. */
export async function decisionDetail(ctx: Ctx, key: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const org = m.organizationId;
  const [type, id] = key.split(':') as [string, string];
  if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) throw notFound('decision');
  if (type === 'approval') {
    const a = await one<{ id: string; kind: string; status: string; subject_id: string; subject_hash: string; requested_at: Date; reason: string | null }>(ctx.db, `select * from ops.approvals where organization_id=$1 and id=$2`, [org, id]);
    if (!a || a.kind !== 'growth_batch') throw notFound('decision');
    const b = (await one<{ id: string; title: string; channel: Channel; status: string }>(ctx.db, `select id, title, channel, status from ops.ge_batches where id=$1`, [a.subject_id]))!;
    const items = await many(ctx.db, `select x.id, x.kind, x.state, x.recipient, x.payload, x.payload_hash, x.blocked_reason, x.synthetic, ar.id artifact_id, ar.version, ar.evidence, ar.revisions,
        (select coalesce(json_agg(json_build_object('role', r.reviewer_role, 'identity', r.reviewer_identity, 'verdict', r.verdict, 'reasons', r.reason_codes, 'rationale', r.rationale, 'version', r.artifact_version, 'shadow', r.shadow) order by r.created_at), '[]') from ops.ge_reviews r where r.artifact_id=ar.id) reviews
        from ops.ge_actions x join ops.ge_artifacts ar on ar.id=x.artifact_id where x.organization_id=$1 and (x.batch_id=$2 or x.id = any((select action_ids from ops.ge_batches where id=$2)::uuid[])) order by x.created_at`, [org, b.id]);
    const pol = await capabilityViews(ctx, ctx.db, org);
    const capKey = (items[0] as { kind?: string } | undefined) ? (await one<{ k: string }>(ctx.db, `select capability_key k from ops.ge_actions where batch_id=$1 or id=any((select action_ids from ops.ge_batches where id=$1)::uuid[]) limit 1`, [b.id]))?.k : null;
    const cap = pol.capabilities.find((c) => c.key === capKey) ?? null;
    return { key, kind: 'batch', title: b.title, channel: b.channel, status: a.status, batch_status: b.status, reason: a.reason, approval: { id: a.id, subject_hash: a.subject_hash }, requested_at: a.requested_at, items,
      policy: cap ? { key: cap.key, title: cap.title, desired: cap.desired_mode, effective: cap.effective, reason: cap.effective_reason, owner_always: cap.owner_always, streak: cap.audit_streak } : null,
      cost: 'No new spend', alternatives: ['Approve all', 'Edit one draft (it gets its own approval)', 'Remove a draft from the batch', 'Reject with a reason'] };
  }
  if (type === 'artifact') {
    const a = await one(ctx.db, `select ar.*, (select coalesce(json_agg(json_build_object('role', r.reviewer_role, 'identity', r.reviewer_identity, 'verdict', r.verdict, 'reasons', r.reason_codes, 'rationale', r.rationale, 'version', r.artifact_version, 'shadow', r.shadow) order by r.created_at), '[]') from ops.ge_reviews r where r.artifact_id=ar.id) reviews
        from ops.ge_artifacts ar where ar.organization_id=$1 and ar.id=$2`, [org, id]);
    if (!a) throw notFound('decision');
    return { key, kind: 'artifact', artifact: a };
  }
  if (type === 'reply') {
    const r = await one(ctx.db, `select r.*, b.name business, b.phone_e164 phone from ops.ge_replies r left join ops.lie_businesses b on b.id=r.business_id where r.organization_id=$1 and r.id=$2`, [org, id]);
    if (!r) throw notFound('decision');
    return { key, kind: 'reply', reply: r };
  }
  throw notFound('decision');
}

/** A person dealt with a reply (called, answered, or decided to leave it). */
export async function handleReply(ctx: Ctx, id: string, note: string | null) {
  const m = requireRole(ctx, 'owner', 'manager');
  const r = await one<{ id: string }>(ctx.db, `update ops.ge_replies set handled_at=coalesce(handled_at, now()), handled_by=coalesce(handled_by, $3), handled_note=coalesce(handled_note, $4) where organization_id=$1 and id=$2 returning id`, [m.organizationId, id, m.id, note]);
  if (!r) throw notFound('reply');
  return { handled: id };
}

/** Resolve an exception: drop it, or send it back for one more pass. */
export async function resolveArtifact(ctx: Ctx, id: string, i: { decision: 'dismiss' | 'retry'; note?: string | null }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const a = await one<{ status: string; job_id: string }>(ctx.db, `select status, job_id from ops.ge_artifacts where organization_id=$1 and id=$2`, [m.organizationId, id]);
  if (!a) throw notFound('artifact');
  if (!['escalated', 'held', 'blocked'].includes(a.status)) return { status: a.status };
  await ctx.db.query(`update ops.ge_artifacts set status=$2, validation=validation || $3::jsonb, updated_at=now() where id=$1`, [id, 'canceled', JSON.stringify({ resolved_by: m.id, decision: i.decision, note: i.note ?? null })]);
  return { status: 'canceled', retry: i.decision === 'retry' };
}

// ── Overview ───────────────────────────────────────────────────────────
export async function overview(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const org = m.organizationId;
  const now = ctx.now();
  const live = ctx.providers.mode === 'live';
  const [meet, pipe, rev, spend, crit, digest, fresh, v, decs, channelRows] = await Promise.all([
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.lie_bookings where organization_id=$1 and created_at > now() - interval '7 days'`, [org]),
    one<{ leads: number; inquiries: number }>(ctx.db, `select (select count(*)::int from ops.lie_opportunities where organization_id=$1 and approval_status='approved' and coalesce(approval_at, created_at) > now() - interval '7 days') leads,
        (select count(*)::int from ops.leads where organization_id=$1 and not is_demo and source in ('website_audit','website_booking','website_quiz') and received_at > now() - interval '7 days') inquiries`, [org]),
    one<{ cur: string | null }>(ctx.db, `select sum(case when kind='payment' then amount_minor else -abs(amount_minor) end)::text cur from ops.ledger_entries where organization_id=$1 and kind in ('payment','refund') and not is_demo and livemode=$2 and currency='usd' and occurred_at >= date_trunc('month', now())`, [org, live]),
    spendSummary(ctx.db, org, now),
    one<{ failed: number; uncertain: number; dead: number }>(ctx.db, `select (select count(*)::int from ops.ge_jobs where organization_id=$1 and state='failed' and updated_at > now() - interval '1 day') failed,
        (select count(*)::int from ops.ge_actions where organization_id=$1 and state='uncertain') uncertain,
        (select count(*)::int from ops.outbox_jobs where organization_id=$1 and kind like 'ge.%' and status='dead') dead`, [org]),
    digestOf(ctx, org, 24),
    one<{ at: Date | null }>(ctx.db, `select max(coalesce(finished_at, updated_at)) at from ops.ge_jobs where organization_id=$1`, [org]),
    capabilityViews(ctx, ctx.db, org),
    decisions(ctx, 'awaiting'),
    many<{ channel: Channel; pending: number; prepared: number }>(ctx.db, `select x.channel, count(*) filter (where x.state='pending_approval')::int pending, 0 prepared from ops.ge_actions x where organization_id=$1 group by 1
        union all select channel, 0, count(*)::int from ops.ge_artifacts where organization_id=$1 and status='approved_internal' and created_at > now() - interval '7 days' group by 1`, [org]),
  ]);
  const critical = crit!.failed + crit!.uncertain + crit!.dead + v.capabilities.filter((c) => c.critical_at).length + (v.settings.paused ? 1 : 0);
  return {
    asOf: now.toISOString(), freshness: fresh?.at ? new Date(fresh.at).toISOString() : null, mode: ctx.providers.mode,
    paused: v.settings.paused, pausedReason: v.settings.paused_reason, settingsVersion: v.settings.version,
    today: [
      { key: 'meetings', label: 'Meetings booked (7 days)', value: meet!.n, href: '/app/outreach/analytics' },
      { key: 'pipeline', label: 'New pipeline (7 days)', value: pipe!.leads + pipe!.inquiries, detail: `${pipe!.leads} approved leads · ${pipe!.inquiries} inquiries`, href: '/app/outreach' },
      { key: 'revenue', label: 'Collected (month)', valueMinor: rev?.cur == null ? null : Number(rev.cur), note: live ? null : 'Test mode: test payments only', href: '/app/billing' },
      { key: 'spend', label: 'Growth spend today', valueMinor: spend.todayMinor, capMinor: spend.dailyCapMinor, note: spend.dailyCapMinor ? null : 'No ceiling set: no paid model calls', href: '/app/outreach/autonomy' },
      { key: 'critical', label: 'Critical issues', value: critical, href: critical ? '/app/overview/decisions?filter=critical' : null },
    ],
    needsYou: decs.slice(0, 8), needsYouTotal: decs.length,
    handled: digest,
    departments: CHANNELS.map((ch) => {
      const caps = v.capabilities.filter((c) => c.channel === ch);
      const chan = v.channels.find((c) => c.channel === ch)!;
      const mode = chan.paused || v.settings.paused ? 'Paused' : caps.some((c) => c.effective === 'auto') ? 'Auto' : caps.some((c) => c.effective === 'prepare') ? 'Prepare' : 'Off';
      const rows = channelRows.filter((r) => r.channel === ch);
      return { channel: ch, mode, pending: rows.reduce((a, r) => a + r.pending, 0), prepared7d: rows.reduce((a, r) => a + r.prepared, 0), href: `/app/outreach/channel/${ch}` };
    }),
  };
}

/** What the agents did in the last N hours: results, not attempts; failures apart. */
export async function digestOf(ctx: Ctx, org: string, hours: number) {
  const r = (await one<{ jobs: number; internal: number; revised: number; blocked_by_review: number; confirmed: number; failed_jobs: number; blocked_actions: number; pending: number }>(ctx.db, `
    select (select count(*)::int from ops.ge_jobs where organization_id=$1 and state in ('completed','waiting_approval') and coalesce(finished_at, updated_at) > now() - ($2 || ' hours')::interval) jobs,
           (select count(*)::int from ops.ge_artifacts where organization_id=$1 and status='approved_internal' and updated_at > now() - ($2 || ' hours')::interval) internal,
           (select coalesce(sum(revisions), 0)::int from ops.ge_artifacts where organization_id=$1 and updated_at > now() - ($2 || ' hours')::interval) revised,
           (select count(*)::int from ops.ge_artifacts where organization_id=$1 and status='blocked' and updated_at > now() - ($2 || ' hours')::interval) blocked_by_review,
           (select count(*)::int from ops.ge_actions where organization_id=$1 and state='confirmed' and confirmed_at > now() - ($2 || ' hours')::interval) confirmed,
           (select count(*)::int from ops.ge_jobs where organization_id=$1 and state='failed' and updated_at > now() - ($2 || ' hours')::interval) failed_jobs,
           (select count(*)::int from ops.ge_actions where organization_id=$1 and state='blocked' and updated_at > now() - ($2 || ' hours')::interval) blocked_actions,
           (select count(*)::int from ops.ge_actions where organization_id=$1 and state='pending_approval') pending`, [org, String(hours)]))!;
  const recent = await many<{ id: string; capability_key: string; state: string; result: Record<string, unknown> | null; blocker: string | null; at: Date }>(ctx.db,
    `select id, capability_key, state, result, blocker, coalesce(finished_at, updated_at) at from ops.ge_jobs where organization_id=$1 order by coalesce(finished_at, updated_at) desc limit 8`, [org]);
  return {
    hours, completed: { jobs: r.jobs, approvedInternally: r.internal, revisions: r.revised, stoppedByReview: r.blocked_by_review, sentAndConfirmed: r.confirmed, waitingForYou: r.pending },
    failures: { jobs: r.failed_jobs, blockedActions: r.blocked_actions },
    recent: recent.map((j) => ({ id: j.id, title: CAPABILITY[j.capability_key]?.title ?? j.capability_key, state: j.state, summary: (j.result?.summary as string | undefined) ?? j.blocker ?? null, at: new Date(j.at).toISOString() })),
  };
}

/** Funnel from observed records, with numerators and denominators. */
export async function funnel(ctx: Ctx, days = 30) {
  const m = requireRole(ctx, 'owner', 'manager');
  const f = (await one<{ researched: number; eligible: number; called: number; conversations: number; booked: number; held: number; won: number }>(ctx.db, `
    select (select count(*)::int from ops.lie_businesses where organization_id=$1 and created_at > now() - ($2 || ' days')::interval) researched,
           (select count(*)::int from ops.lie_opportunities where organization_id=$1 and approval_status='approved' and created_at > now() - ($2 || ' days')::interval) eligible,
           (select count(distinct opportunity_id)::int from ops.lie_call_attempts where organization_id=$1 and created_at > now() - ($2 || ' days')::interval) called,
           (select count(distinct opportunity_id)::int from ops.lie_call_attempts where organization_id=$1 and created_at > now() - ($2 || ' days')::interval and outcome in ('interested','callback','declined','not_interested','meeting_booked')) conversations,
           (select count(*)::int from ops.lie_bookings where organization_id=$1 and created_at > now() - ($2 || ' days')::interval) booked,
           (select count(*)::int from ops.lie_opportunities where organization_id=$1 and status in ('meeting_held','proposal','won') and updated_at > now() - ($2 || ' days')::interval) held,
           (select count(*)::int from ops.lie_opportunities where organization_id=$1 and status='won' and updated_at > now() - ($2 || ' days')::interval) won`, [m.organizationId, String(days)]))!;
  return {
    days, counts: f,
    rates: { eligible_of_researched: rate(f.eligible, f.researched), called_of_eligible: rate(f.called, f.eligible), conversation_of_called: rate(f.conversations, f.called), booked_of_conversation: rate(f.booked, f.conversations), won_of_held: rate(f.won, f.held) },
  };
}
