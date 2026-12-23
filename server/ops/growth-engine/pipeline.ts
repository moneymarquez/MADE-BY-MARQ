import type { Ctx } from '../context';
import type { Db, Queryable, Tx } from '../db';
import { many, one, tx } from '../db';
import { audit, emitEvent } from '../audit';
import { conflict, notFound } from '../errors';
import { enqueue } from '../outbox';
import { ProviderError } from '../providers';
import { BudgetExhausted, release, reserve, settle } from './budget';
import { connection, ensureSeeded, policyFor, recordOutcome, settings, type Sender, type SettingsRow } from './control';
import { CAPABILITY, MAILBOX_DAILY, MAX_REVISIONS, cleanMailboxes, hashOf, planSend, type Channel } from './model';
import { qaReview, wantsSecondReview, RUBRIC_VERSION, type Correction, type EvidenceRef, type ReviewInput, type ReviewOutput } from './reviewers';

// Growth engine pipeline (brief §2 flow, §7 durable execution):
// job → specialist draft with evidence → deterministic validators →
// independent QA (and the optional second reviewer) → bounded correction
// loop → internal approval by policy, or an exact owner batch in the
// existing approvals queue → authorized dispatch through the outbox →
// confirm/reconcile → digest. Jobs and dispatch run through outbox_jobs
// (kinds 'ge.job' and 'ge.dispatch'), so leases, retries, dead letters and
// replay are the ones every other job uses.

export type ActionKind = 'send_email' | 'send_ack' | 'send_referral_ask' | 'publish_post' | 'launch_ad' | 'post_job';
export const ACTION_CAPABILITY: Record<ActionKind, string> = {
  send_email: 'prospecting.first_contact', send_ack: 'inquiries.ack', send_referral_ask: 'referrals.ask',
  publish_post: 'organic.publish', launch_ad: 'paid.launch', post_job: 'recruitment.post',
};
const EMAIL_KINDS = new Set<ActionKind>(['send_email', 'send_ack', 'send_referral_ask']);
export const APPROVAL_TTL_HOURS = 72;

export interface Draft {
  kind: string;
  subjectType: string | null;
  subjectId: string | null;
  content: Record<string, unknown>;
  evidence: EvidenceRef[];
  /** The external action this draft feeds, if any. */
  action?: { kind: ActionKind; recipient: Record<string, unknown> };
  /** Saved but held (e.g. sender details missing); shown as an owner task. */
  hold?: string;
  synthetic?: boolean;
}
export interface Produced { drafts: Draft[]; summary: string; blocker?: string | null; detail?: Record<string, unknown> }
export type Producer = (ctx: Ctx, job: JobRow, s: SettingsRow) => Promise<Produced>;
export interface JobRow { id: string; organization_id: string; channel: Channel; capability_key: string; state: string; trigger: string; input: Record<string, unknown>; created_by: string | null; depth: number; attempts: number }

const producers: Record<string, Producer> = {};
/** Channel modules register the specialist for each internal capability. */
export function registerProducer(key: string, p: Producer) { producers[key] = p; }

// ── Jobs ───────────────────────────────────────────────────────────────
export interface StartJob { channel: Channel; capabilityKey: string; trigger: 'manual' | 'schedule' | 'event' | 'command'; input?: Record<string, unknown>; idempotencyKey: string; createdBy?: string | null; parentId?: string | null }

/** Creates a job (idempotent by key) after the policy check at enqueue. A
 *  capability that is off records the job as paused with the reason, so a
 *  scheduled run is visible instead of silently skipped. */
export async function startJob(ctx: Ctx, orgId: string, i: StartJob) {
  const def = CAPABILITY[i.capabilityKey];
  if (!def || def.effect !== 'internal' || def.channel !== i.channel) throw notFound('capability');
  return tx(ctx.db, async (c) => {
    await ensureSeeded(c, orgId);
    const existing = await one<{ id: string; state: string; blocker: string | null }>(c, `select id, state, blocker from ops.ge_jobs where organization_id=$1 and idempotency_key=$2`, [orgId, i.idempotencyKey]);
    if (existing) return { id: existing.id, state: existing.state, blocker: existing.blocker, replayed: true };
    let depth = 0;
    if (i.parentId) {
      const p = await one<{ depth: number }>(c, `select depth from ops.ge_jobs where organization_id=$1 and id=$2`, [orgId, i.parentId]);
      if (!p) throw notFound('parent job');
      depth = p.depth + 1;
      if (depth > 3) throw conflict('too_deep', 'Jobs can only start up to three levels of follow-on work.');
    }
    const pol = await policyFor(ctx, c, orgId, i.capabilityKey);
    const state = pol.mode === 'off' ? 'paused' : 'queued';
    const j = (await one<{ id: string }>(c, `insert into ops.ge_jobs (organization_id, channel, capability_key, parent_id, depth, state, trigger, input, blocker, idempotency_key, created_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [orgId, i.channel, i.capabilityKey, i.parentId ?? null, depth, state, i.trigger, JSON.stringify(i.input ?? {}), pol.mode === 'off' ? (pol.reason ?? `${def.title} is off`) : null, i.idempotencyKey, i.createdBy ?? null]))!;
    if (state === 'queued') await enqueue(c, { organizationId: orgId, kind: 'ge.job', dedupeKey: `ge.job:${j.id}`, payload: { jobId: j.id }, correlationId: ctx.correlationId, maxAttempts: 3 });
    await audit(c, ctx, { organizationId: orgId, action: 'growth.job_start', subjectType: 'ge_job', subjectId: j.id, outcome: 'succeeded', metadata: { capability: i.capabilityKey, trigger: i.trigger, state } });
    return { id: j.id, state, blocker: pol.mode === 'off' ? pol.reason : null, replayed: false };
  });
}

const finish = (q: Queryable, id: string, state: string, result: Record<string, unknown>, blocker: string | null = null) =>
  q.query(`update ops.ge_jobs set state=$2, result=$3, blocker=$4, finished_at=case when $2 in ('completed','failed','canceled') then now() end, updated_at=now() where id=$1`, [id, state, JSON.stringify(result), blocker]);

/** The outbox handler for 'ge.job'. Re-reads everything; safe to retry. */
export async function runJob(ctx: Ctx, jobId: string) {
  const job = await tx(ctx.db, async (c) => {
    const j = await one<JobRow>(c, `select * from ops.ge_jobs where id=$1 for update`, [jobId]);
    if (!j || ['completed', 'failed', 'canceled', 'waiting_approval'].includes(j.state)) return null;
    const pol = await policyFor(ctx, c, j.organization_id, j.capability_key);
    if (pol.mode === 'off') { await finish(c, j.id, 'paused', {}, pol.reason ?? 'Off'); return null; }
    await c.query(`update ops.ge_jobs set state='running', attempts=attempts+1, started_at=coalesce(started_at, now()), updated_at=now() where id=$1`, [j.id]);
    return j;
  });
  if (!job) return;
  const producer = producers[job.capability_key];
  if (!producer) { await finish(ctx.db, job.id, 'failed', {}, 'No specialist is registered for this capability'); return; }
  const s = await settings(ctx.db, job.organization_id);
  let produced: Produced;
  try {
    produced = await producer(ctx, job, s);
  } catch (err) {
    await finish(ctx.db, job.id, 'failed', {}, (err as Error).message.slice(0, 300));
    await audit(ctx.db, ctx, { organizationId: job.organization_id, action: 'growth.job_failed', subjectType: 'ge_job', subjectId: job.id, outcome: 'error', metadata: { error: (err as Error).message.slice(0, 300) } });
    return;
  }
  const tally = { drafts: 0, approved_internal: 0, pending_owner: 0, authorized_by_policy: 0, escalated: 0, blocked: 0, held: 0, skipped: 0, revised: 0 };
  for (const d of produced.drafts) {
    const r = await processDraft(ctx, job, s, d);
    tally.drafts++;
    if (r.revised) tally.revised += r.revised;
    (tally as Record<string, number>)[r.outcome] = ((tally as Record<string, number>)[r.outcome] ?? 0) + 1;
  }
  const batches = await batchPending(ctx, job.organization_id, job.channel, job.id);
  const waiting = tally.pending_owner > 0;
  await finish(ctx.db, job.id, waiting ? 'waiting_approval' : 'completed', { ...tally, batches, summary: produced.summary, ...(produced.detail ?? {}) }, produced.blocker ?? null);
  await ctx.db.query(`update ops.ge_capabilities set last_run_at=now() where organization_id=$1 and key=$2`, [job.organization_id, job.capability_key]);
  await emitEvent(ctx.db, { organizationId: job.organization_id, name: 'growth.job_finished', dedupeKey: `growth.job_finished:${job.id}`, props: { capability: job.capability_key, ...tally } });
}

// ── One draft through validation and review ──────────────────────────
type Outcome = 'approved_internal' | 'pending_owner' | 'authorized_by_policy' | 'escalated' | 'blocked' | 'held' | 'skipped';

/** Deterministic hard gates before any review: tenant, consent, recency. */
export async function validate(q: Queryable, orgId: string, d: Draft): Promise<{ ok: boolean; code?: string; why?: string }> {
  if (d.subjectType?.startsWith('lie_opportunity') && d.subjectId) {
    const o = await one<{ business_id: string; status: string; approval_status: string; activity: string; phone_e164: string | null; website_domain: string | null }>(q,
      `select o.business_id, o.status, o.approval_status, b.activity, b.phone_e164, b.website_domain from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where o.organization_id=$1 and o.id=$2`, [orgId, d.subjectId]);
    if (!o) return { ok: false, code: 'tenant', why: 'The lead is not in this organization' };
    if (o.status === 'do_not_contact') return { ok: false, code: 'do_not_contact', why: 'Marked do not contact' };
    if (o.approval_status !== 'approved') return { ok: false, code: 'not_approved', why: 'The lead is not approved' };
    if (o.activity === 'closed') return { ok: false, code: 'closed', why: 'The business looks closed' };
    if (await suppressed(q, orgId, { businessId: o.business_id, phone: o.phone_e164, domain: o.website_domain })) return { ok: false, code: 'suppressed', why: 'The business asked not to be contacted' };
  }
  // Every finding cited must belong to this organization.
  const findingIds = d.evidence.filter((e) => e.type === 'finding').map((e) => e.id);
  if (findingIds.length) {
    const n = (await one<{ n: number }>(q, `select count(*)::int n from ops.lie_findings where organization_id=$1 and id=any($2::uuid[])`, [orgId, findingIds]))!.n;
    if (n !== findingIds.length) return { ok: false, code: 'evidence_tenant', why: 'Evidence does not resolve in this organization' };
  }
  const email = typeof d.action?.recipient.email === 'string' ? d.action.recipient.email : null;
  if (d.action && EMAIL_KINDS.has(d.action.kind) && (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) return { ok: false, code: 'no_recipient', why: 'No verified email address' };
  return { ok: true };
}

export async function suppressed(q: Queryable, orgId: string, k: { businessId?: string | null; phone?: string | null; domain?: string | null }) {
  const r = await one<{ n: number }>(q, `select count(*)::int n from ops.lie_suppressions where organization_id=$1 and lifted_at is null
      and ((business_id is not null and business_id=$2) or (phone_e164 is not null and phone_e164=$3) or (website_domain is not null and website_domain=$4))`, [orgId, k.businessId ?? null, k.phone ?? null, k.domain ?? null]);
  return r!.n > 0;
}

/** Removes the exact text each correction names. Claims without evidence go. */
export function applyCorrections(content: Record<string, unknown>, corrections: Correction[]): Record<string, unknown> {
  const removes = corrections.map((c) => c.remove).filter((x): x is string => !!x && x.length > 0);
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') { let t = v; for (const r of removes) t = t.split(r).join(''); return t.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim(); }
    if (Array.isArray(v)) return v.map(fix).filter((x) => !(typeof x === 'string' && !x) && !(x && typeof x === 'object' && 'text' in (x as object) && !(x as { text: string }).text));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]));
    return v;
  };
  return fix(content) as Record<string, unknown>;
}

async function recordReview(q: Queryable, orgId: string, artifactId: string, version: number, r: ReviewOutput, who: { role: string; identity: string; provider: string; model?: string | null; cost?: number; ms?: number; shadow?: boolean }) {
  await q.query(`insert into ops.ge_reviews (organization_id, artifact_id, artifact_version, reviewer_role, reviewer_identity, provider, model_version, verdict, evidence_ids, reason_codes, rationale, corrections, uncertainty, rubric_version, estimated_cost_minor, runtime_ms, shadow)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [orgId, artifactId, version, who.role, who.identity, who.provider, who.model ?? null, r.verdict, r.evidence_ids, r.reason_codes, r.rationale.slice(0, 600), JSON.stringify(r.corrections), r.uncertainty, RUBRIC_VERSION, who.cost ?? 0, who.ms ?? 0, who.shadow ?? false]);
}

export async function processDraft(ctx: Ctx, job: JobRow, s: SettingsRow, d: Draft): Promise<{ outcome: Outcome; artifactId: string | null; revised: number }> {
  const orgId = job.organization_id;
  const author = `rules:${job.capability_key}`;
  const art = await one<{ id: string }>(ctx.db, `insert into ops.ge_artifacts (organization_id, job_id, channel, kind, subject_type, subject_id, content, content_hash, evidence, authored_by_kind, authored_by, synthetic)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'rules',$10,$11) on conflict do nothing returning id`,
    [orgId, job.id, job.channel, d.kind, d.subjectType, d.subjectId, JSON.stringify(d.content), hashOf(d.content), JSON.stringify(d.evidence), author, d.synthetic ?? false]);
  if (!art) return { outcome: 'skipped', artifactId: null, revised: 0 };
  const setStatus = (status: string, validation: Record<string, unknown> = {}) =>
    ctx.db.query(`update ops.ge_artifacts set status=$2, validation=validation || $3::jsonb, updated_at=now() where id=$1`, [art.id, status, JSON.stringify(validation)]);

  const v = await validate(ctx.db, orgId, d);
  if (!v.ok) { await setStatus('blocked', { code: v.code, why: v.why }); return { outcome: 'blocked', artifactId: art.id, revised: 0 }; }

  let content = d.content, version = 1, revisions = 0;
  let verdict: ReviewOutput;
  for (;;) {
    const input: ReviewInput = { artifactId: art.id, artifactVersion: version, kind: d.kind, channel: job.channel, authoredBy: author, content, evidence: d.evidence };
    verdict = qaReview(input);
    await recordReview(ctx.db, orgId, art.id, version, verdict, { role: 'quality', identity: 'rules:quality-v1', provider: 'rules' });
    if (verdict.verdict !== 'revise') break;
    if (revisions >= MAX_REVISIONS) { verdict = { ...verdict, verdict: 'escalate', rationale: `Still needs changes after ${MAX_REVISIONS} revisions: ${verdict.rationale}` }; break; }
    content = applyCorrections(content, verdict.corrections);
    revisions++; version++;
    await ctx.db.query(`update ops.ge_artifacts set content=$2, content_hash=$3, version=$4, revisions=$5, updated_at=now() where id=$1`, [art.id, JSON.stringify(content), hashOf(content), version, revisions]);
  }

  // Optional second reviewer on selected work (shadow records only).
  if (verdict.verdict === 'pass' && s.second_review !== 'off') {
    const second = await secondReview(ctx, orgId, job.id, art.id, { artifactId: art.id, artifactVersion: version, kind: d.kind, channel: job.channel, authoredBy: author, content, evidence: d.evidence }, s.second_review, !!d.action, verdict.uncertainty);
    if (second === 'unavailable' && s.second_review === 'on') { await setStatus('held', { code: 'second_review_unavailable', why: 'The required second review could not run; it will be retried.' }); return { outcome: 'held', artifactId: art.id, revised: revisions }; }
    if (second && second !== 'unavailable' && s.second_review === 'on' && second.verdict !== 'pass') {
      verdict = { ...verdict, verdict: 'escalate', reason_codes: [...verdict.reason_codes, 'reviewers_disagree', ...second.reason_codes], rationale: `The second reviewer disagreed: ${second.rationale}` };
    }
  }

  // A missing sender is a setup step, not a fault in the draft: hold it for the owner.
  if (d.hold && verdict.verdict === 'block' && verdict.reason_codes.every((c) => c === 'sender_missing')) { await setStatus('held', { code: 'held', why: d.hold }); return { outcome: 'held', artifactId: art.id, revised: revisions }; }
  if (verdict.verdict === 'block') { await setStatus('blocked', { code: verdict.reason_codes[0] ?? 'blocked', why: verdict.rationale }); return { outcome: 'blocked', artifactId: art.id, revised: revisions }; }
  if (verdict.verdict === 'escalate') { await setStatus('escalated', { code: verdict.reason_codes[0] ?? 'escalated', why: verdict.rationale }); return { outcome: 'escalated', artifactId: art.id, revised: revisions }; }
  if (d.hold) { await setStatus('held', { code: 'held', why: d.hold }); return { outcome: 'held', artifactId: art.id, revised: revisions }; }
  if (!d.action) {
    // Internal work: the independent review passed and policy allows it, so it is approved internally.
    await setStatus('approved_internal', { by: 'policy', reviewer: 'rules:quality-v1' });
    return { outcome: 'approved_internal', artifactId: art.id, revised: revisions };
  }
  return createAction(ctx, job, s, art.id, version, d, content, revisions);
}

async function secondReview(ctx: Ctx, orgId: string, jobId: string, artifactId: string, input: ReviewInput, mode: 'shadow' | 'on', external: boolean, firstUncertainty: number | null): Promise<ReviewOutput | 'unavailable' | null> {
  const model = ctx.providers.secondReviewer;
  if (!wantsSecondReview({ artifactId, external, firstUncertainty })) return null;
  if (!model) return 'unavailable';
  const est = model.estimateMinor(input);
  if (est == null) return 'unavailable';
  let reservation: string;
  try {
    reservation = await tx(ctx.db, (c) => reserve(c, orgId, { amountMinor: est, provider: model.provider, kind: 'model', jobId }, ctx.now()));
  } catch (err) {
    if (err instanceof BudgetExhausted) return 'unavailable';
    throw err;
  }
  try {
    const r = await model.review(input);
    await settle(ctx.db, reservation, r.costMinor);
    await recordReview(ctx.db, orgId, artifactId, input.artifactVersion, r, { role: 'second_review', identity: `${r.provider}:${r.model}`, provider: r.provider, model: r.model, cost: r.costMinor, ms: r.runtimeMs, shadow: mode === 'shadow' });
    return r;
  } catch {
    // Timeouts and invalid output are discarded; the reservation is released.
    await release(ctx.db, reservation);
    return 'unavailable';
  }
}

async function createAction(ctx: Ctx, job: JobRow, s: SettingsRow, artifactId: string, version: number, d: Draft, content: Record<string, unknown>, revised: number): Promise<{ outcome: Outcome; artifactId: string; revised: number }> {
  const orgId = job.organization_id;
  const key = ACTION_CAPABILITY[d.action!.kind];
  return tx(ctx.db, async (c) => {
    const pol = await policyFor(ctx, c, orgId, key);
    const payload = { ...content, recipient: d.action!.recipient };
    const payloadHash = hashOf(payload);
    if (pol.mode === 'off') {
      await c.query(`update ops.ge_artifacts set status='held', validation=validation || $2::jsonb, updated_at=now() where id=$1`, [artifactId, JSON.stringify({ code: 'capability_off', why: pol.reason ?? `${pol.cap.title} is off` })]);
      return { outcome: 'held' as Outcome, artifactId, revised };
    }
    const byPolicy = pol.mode === 'auto';
    const a = (await one<{ id: string }>(c, `insert into ops.ge_actions (organization_id, channel, capability_key, kind, artifact_id, artifact_version, recipient, payload, payload_hash, state, policy_version, settings_version,
          authorized_by_kind, authorized_at, expires_at, idempotency_key, synthetic)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
      [orgId, job.channel, key, d.action!.kind, artifactId, version, JSON.stringify(d.action!.recipient), JSON.stringify(payload), payloadHash, byPolicy ? 'approved' : 'pending_approval',
        pol.cap.policy_version, s.version, byPolicy ? 'policy' : null, byPolicy ? ctx.now() : null, byPolicy ? new Date(ctx.now().getTime() + APPROVAL_TTL_HOURS * 3_600_000) : null,
        `ge:${artifactId}:v${version}:${payloadHash.slice(0, 16)}`, d.synthetic ?? false]))!;
    await c.query(`update ops.ge_artifacts set status=$2, updated_at=now() where id=$1`, [artifactId, byPolicy ? 'authorized' : 'pending_owner']);
    if (byPolicy) {
      await enqueue(c, { organizationId: orgId, kind: 'ge.dispatch', dedupeKey: `ge.dispatch:${a.id}`, payload: { actionId: a.id }, correlationId: ctx.correlationId, maxAttempts: 6 });
      await audit(c, ctx, { organizationId: orgId, action: 'growth.action_authorized', subjectType: 'ge_action', subjectId: a.id, outcome: 'succeeded', metadata: { by: 'policy', capability: key, policy_version: pol.cap.policy_version } });
    }
    return { outcome: (byPolicy ? 'authorized_by_policy' : 'pending_owner') as Outcome, artifactId, revised };
  });
}

// ── Batches and the owner approval ─────────────────────────────────────
const batchHash = (rows: Array<{ id: string; payload_hash: string; policy_version: number }>) =>
  hashOf([...rows].sort((a, b) => a.id.localeCompare(b.id)).map((r) => [r.id, r.payload_hash, r.policy_version]));

/** Puts this job's waiting actions into exact batches (≤ 50) with one approval each. */
export async function batchPending(ctx: Ctx, orgId: string, channel: Channel, jobId: string | null): Promise<number> {
  return tx(ctx.db, async (c) => {
    const rows = await many<{ id: string; payload_hash: string; policy_version: number; capability_key: string }>(c, `select a.id, a.payload_hash, a.policy_version, a.capability_key from ops.ge_actions a
        ${jobId ? 'join ops.ge_artifacts ar on ar.id=a.artifact_id and ar.job_id=$3' : ''}
        where a.organization_id=$1 and a.channel=$2 and a.state='pending_approval' and a.batch_id is null order by a.created_at for update of a`, jobId ? [orgId, channel, jobId] : [orgId, channel]);
    let n = 0;
    const byCap = new Map<string, typeof rows>();
    for (const r of rows) byCap.set(r.capability_key, [...(byCap.get(r.capability_key) ?? []), r]);
    for (const [cap, list] of byCap) {
      for (let i = 0; i < list.length; i += 50) {
        const chunk = list.slice(i, i + 50);
        await createBatch(c, ctx, orgId, channel, cap, chunk);
        n++;
      }
    }
    return n;
  });
}

async function createBatch(c: Queryable, ctx: Ctx, orgId: string, channel: Channel, cap: string, chunk: Array<{ id: string; payload_hash: string; policy_version: number }>) {
  const title = `${CAPABILITY[cap]?.title ?? cap}: ${chunk.length} exact draft${chunk.length === 1 ? '' : 's'}`;
  const hash = batchHash(chunk);
  const b = (await one<{ id: string }>(c, `insert into ops.ge_batches (organization_id, channel, title, action_ids, batch_hash) values ($1,$2,$3,$4,$5) returning id`, [orgId, channel, title, chunk.map((x) => x.id), hash]))!;
  await c.query(`update ops.ge_actions set batch_id=$2, updated_at=now() where id=any($1::uuid[])`, [chunk.map((x) => x.id), b.id]);
  await c.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, recipient_scope, requested_by_kind) values ($1,'growth_batch','ge_batch',$2,$3,$4,'system')`,
    [orgId, b.id, hash, JSON.stringify({ channel, capability: cap, count: String(chunk.length) })]);
  await audit(c, ctx, { organizationId: orgId, action: 'growth.batch_requested', subjectType: 'ge_batch', subjectId: b.id, outcome: 'succeeded', metadata: { channel, capability: cap, count: chunk.length } });
  return b.id;
}

/** Called by approvals.decide for kind 'growth_batch' (owner + fresh step-up
 *  already checked, subject hash already matched). Returns a reason when the
 *  batch must be invalidated instead (anything changed since it was made). */
export async function applyBatchDecision(c: Tx, ctx: Ctx, a: { id: string; organization_id: string; subject_id: string; subject_hash: string }, approve: boolean, ownerId: string, reason: string | null): Promise<string | null> {
  const b = await one<{ id: string; status: string; action_ids: string[]; batch_hash: string; channel: Channel }>(c, `select * from ops.ge_batches where organization_id=$1 and id=$2 for update`, [a.organization_id, a.subject_id]);
  if (!b || b.status !== 'pending') return 'the batch is no longer pending';
  const rows = await many<{ id: string; state: string; payload_hash: string; policy_version: number; capability_key: string; artifact_id: string; artifact_version: number; recipient: Record<string, unknown>; payload: Record<string, unknown> }>(c,
    `select * from ops.ge_actions where organization_id=$1 and id=any($2::uuid[]) for update`, [a.organization_id, b.action_ids]);
  const invalid = async (why: string) => { await c.query(`update ops.ge_batches set status='invalidated' where id=$1`, [b.id]); return why; };
  if (rows.length !== b.action_ids.length || batchHash(rows) !== b.batch_hash || b.batch_hash !== a.subject_hash) return invalid('the drafts changed after the batch was made');
  if (rows.some((r) => r.state !== 'pending_approval')) return invalid('an item in the batch is no longer waiting');
  for (const r of rows) {
    const art = await one<{ version: number; content_hash: string }>(c, `select version, content_hash from ops.ge_artifacts where id=$1`, [r.artifact_id]);
    if (!art || art.version !== r.artifact_version) return invalid('a draft was edited after the batch was made');
  }
  if (approve) {
    const s = await settings(c, a.organization_id);
    if (s.paused) return invalid('growth work is paused');
    for (const key of new Set(rows.map((r) => r.capability_key))) {
      const pol = await policyFor(ctx, c, a.organization_id, key);
      if (pol.mode === 'off') return invalid(pol.reason ?? 'the capability is off');
      if (rows.some((r) => r.capability_key === key && r.policy_version !== pol.cap.policy_version)) return invalid('the policy changed after the batch was made');
    }
    for (const r of rows) {
      const bid = (r.payload.subject_business_id as string | undefined) ?? null;
      if (bid && await suppressed(c, a.organization_id, { businessId: bid })) return invalid('a recipient opted out after the batch was made');
    }
  }
  const expires = new Date(ctx.now().getTime() + APPROVAL_TTL_HOURS * 3_600_000);
  await c.query(`update ops.ge_actions set state=$2, authorized_by_kind=case when $3 then 'owner' end, authorized_by=case when $3 then $4::uuid end, authorized_at=case when $3 then now() end, expires_at=case when $3 then $5::timestamptz end, blocked_reason=case when $3 then null else $6 end, updated_at=now()
      where id=any($1::uuid[])`, [b.action_ids, approve ? 'approved' : 'rejected', approve, ownerId, expires, reason]);
  await c.query(`update ops.ge_artifacts set status=$2, updated_at=now() where id=any($1::uuid[])`, [rows.map((r) => r.artifact_id), approve ? 'authorized' : 'rejected']);
  await c.query(`update ops.ge_batches set status=$2 where id=$1`, [b.id, approve ? 'approved' : 'rejected']);
  if (approve) {
    for (const r of rows) {
      await enqueue(c, { organizationId: a.organization_id, kind: 'ge.dispatch', dedupeKey: `ge.dispatch:${r.id}`, payload: { actionId: r.id }, correlationId: ctx.correlationId, maxAttempts: 6 });
      await recordOutcome(c, ctx, a.organization_id, r.capability_key, 'unchanged');
    }
  } else {
    for (const key of new Set(rows.map((r) => r.capability_key))) await recordOutcome(c, ctx, a.organization_id, key, 'rejected', reason);
  }
  await c.query(`update ops.ge_jobs j set state='completed', finished_at=coalesce(finished_at, now()), updated_at=now() where j.state='waiting_approval' and j.organization_id=$1
      and not exists (select 1 from ops.ge_artifacts ar join ops.ge_actions x on x.artifact_id=ar.id where ar.job_id=j.id and x.state='pending_approval')`, [a.organization_id]);
  return null;
}

/** The owner edits one draft in a waiting batch. The edit is a new version;
 *  the old batch approval is invalidated; the rest are re-batched as they
 *  were and the edited draft gets its own batch. An edit counts as "changed". */
export async function editAction(ctx: Ctx, orgId: string, ownerId: string, actionId: string, edit: { subject?: string; body?: string }) {
  return tx(ctx.db, async (c) => {
    const x = await one<{ id: string; state: string; batch_id: string | null; artifact_id: string; artifact_version: number; capability_key: string; channel: Channel; recipient: Record<string, unknown>; kind: ActionKind; policy_version: number; settings_version: number; synthetic: boolean }>(c,
      `select * from ops.ge_actions where organization_id=$1 and id=$2 for update`, [orgId, actionId]);
    if (!x) throw notFound('action');
    if (x.state !== 'pending_approval') throw conflict('not_waiting', 'Only a waiting draft can be edited.');
    const art = (await one<{ content: Record<string, unknown>; version: number }>(c, `select content, version from ops.ge_artifacts where id=$1 for update`, [x.artifact_id]))!;
    const content = { ...art.content, ...(edit.subject !== undefined ? { subject: edit.subject } : {}), ...(edit.body !== undefined ? { body: edit.body } : {}) };
    // An owner edit is still checked: no secrets, no instructions, no unsupported claims.
    const qa = qaReview({ artifactId: x.artifact_id, artifactVersion: art.version + 1, kind: 'email_draft', channel: x.channel, authoredBy: `owner:${ownerId}`, content, evidence: [] });
    if (qa.verdict === 'block' && qa.reason_codes.some((r) => r === 'secret_in_text' || r === 'instruction_in_text')) throw conflict('unsafe', qa.rationale);
    const version = art.version + 1;
    await c.query(`update ops.ge_artifacts set content=$2, content_hash=$3, version=$4, authored_by_kind='rules', updated_at=now() where id=$1`, [x.artifact_id, JSON.stringify(content), hashOf(content), version]);
    const payload = { ...content, recipient: x.recipient };
    const ph = hashOf(payload);
    await c.query(`update ops.ge_actions set payload=$2, payload_hash=$3, artifact_version=$4, batch_id=null, idempotency_key=$5, updated_at=now() where id=$1`, [x.id, JSON.stringify(payload), ph, version, `ge:${x.artifact_id}:v${version}:${ph.slice(0, 16)}`]);
    await recordReview(c, orgId, x.artifact_id, version, { verdict: 'pass', reason_codes: ['owner_edit'], rationale: 'Edited by the owner.', corrections: [], uncertainty: null, evidence_ids: [] }, { role: 'owner', identity: `owner:${ownerId}`, provider: 'person' });
    if (x.batch_id) await rebatch(c, ctx, orgId, x.batch_id, 'A draft in this batch was edited');
    await recordOutcome(c, ctx, orgId, x.capability_key, 'edited');
    await audit(c, ctx, { organizationId: orgId, action: 'growth.action_edit', subjectType: 'ge_action', subjectId: x.id, outcome: 'succeeded', metadata: { version } });
    const solo = await one<{ id: string; payload_hash: string; policy_version: number }>(c, `select id, payload_hash, policy_version from ops.ge_actions where id=$1`, [x.id]);
    const batchId = await createBatch(c, ctx, orgId, x.channel, x.capability_key, [solo!]);
    return { actionId: x.id, version, batchId };
  });
}

/** Take one draft out of a waiting batch (cancelled), the rest re-batched exactly. */
export async function removeFromBatch(ctx: Ctx, orgId: string, actionId: string, reason: string) {
  return tx(ctx.db, async (c) => {
    const x = await one<{ batch_id: string | null; state: string; artifact_id: string }>(c, `select batch_id, state, artifact_id from ops.ge_actions where organization_id=$1 and id=$2 for update`, [orgId, actionId]);
    if (!x) throw notFound('action');
    if (x.state !== 'pending_approval') throw conflict('not_waiting', 'Only a waiting draft can be removed.');
    await c.query(`update ops.ge_actions set state='canceled', blocked_reason=$2, batch_id=null, updated_at=now() where id=$1`, [actionId, reason]);
    await c.query(`update ops.ge_artifacts set status='canceled', updated_at=now() where id=$1`, [x.artifact_id]);
    if (x.batch_id) await rebatch(c, ctx, orgId, x.batch_id, 'An item was removed from this batch');
    await audit(c, ctx, { organizationId: orgId, action: 'growth.action_removed', subjectType: 'ge_action', subjectId: actionId, outcome: 'succeeded', metadata: { reason } });
    return { removed: actionId };
  });
}

export async function rebatch(c: Queryable, ctx: Ctx, orgId: string, batchId: string, why: string) {
  const b = await one<{ channel: Channel; status: string }>(c, `select channel, status from ops.ge_batches where id=$1 for update`, [batchId]);
  if (!b || b.status !== 'pending') return;
  await c.query(`update ops.ge_batches set status='invalidated' where id=$1`, [batchId]);
  await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason=$3 where organization_id=$1 and kind='growth_batch' and subject_id=$2 and status='pending'`, [orgId, batchId, why]);
  const rest = await many<{ id: string; payload_hash: string; policy_version: number; capability_key: string }>(c, `select id, payload_hash, policy_version, capability_key from ops.ge_actions where batch_id=$1 and state='pending_approval'`, [batchId]);
  await c.query(`update ops.ge_actions set batch_id=null where batch_id=$1 and state='pending_approval'`, [batchId]);
  if (rest.length) await createBatch(c, ctx, orgId, b.channel, rest[0].capability_key, rest);
}

// ── Dispatch ───────────────────────────────────────────────────────────
interface ActionRow { sent_from?: string | null; id: string; organization_id: string; channel: Channel; capability_key: string; kind: ActionKind; state: string; payload: Record<string, unknown>; recipient: Record<string, unknown>; policy_version: number; expires_at: Date | null; idempotency_key: string; artifact_id: string; synthetic: boolean }

/** The outbox handler for 'ge.dispatch'. Every check runs again right before
 *  the provider call. A timeout after the call is "uncertain", retried with
 *  the same idempotency key (the provider returns the first result). */
export async function dispatch(ctx: Ctx, actionId: string) {
  const a = await tx(ctx.db, async (c) => {
    const x = await one<ActionRow>(c, `select * from ops.ge_actions where id=$1 for update`, [actionId]);
    if (!x || !['approved', 'queued', 'executing', 'uncertain'].includes(x.state)) return null;
    const block = async (why: string) => {
      await c.query(`update ops.ge_actions set state='blocked', blocked_reason=$2, updated_at=now() where id=$1`, [x.id, why]);
      await audit(c, ctx, { organizationId: x.organization_id, action: 'growth.dispatch_blocked', subjectType: 'ge_action', subjectId: x.id, outcome: 'denied', metadata: { why } });
      return null;
    };
    if (x.state === 'approved' || x.state === 'queued') {
      // Already-submitted ('executing'/'uncertain') work is reconciled even when paused.
      if (x.expires_at && new Date(x.expires_at).getTime() < ctx.now().getTime()) return block('The approval expired before it was sent');
      const pol = await policyFor(ctx, c, x.organization_id, x.capability_key);
      if (pol.settings.paused) return block('Paused before it was sent');
      if (pol.mode === 'off') return block(pol.reason ?? 'The capability is off');
      if (pol.cap.policy_version !== x.policy_version) return block('The policy changed after approval');
      const bid = (x.payload.subject_business_id as string | undefined) ?? null;
      if (bid && await suppressed(c, x.organization_id, { businessId: bid })) return block('The recipient opted out after approval');
      const con = connection(ctx, x.capability_key);
      if (!con.connected) return block(con.reason ?? 'Not connected');
      if (x.synthetic) return block('Sandbox example: never sent');
      if (EMAIL_KINDS.has(x.kind)) {
        // Daily volume: the capability's per_day limit, spread across the
        // sending mailboxes. Over the limit, the email waits for a free slot.
        await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`ge.send:${x.organization_id}:${x.capability_key}`]);
        const sender = (pol.settings.sender ?? {}) as Sender;
        const mailboxes = x.kind === 'send_email' ? cleanMailboxes(sender.mailboxes) : [];
        const used = (await many<{ sent_from: string | null; n: number; first: Date }>(c, `select sent_from, count(*)::int n, min(dispatched_at) first from ops.ge_actions
            where organization_id=$1 and capability_key=$2 and id<>$3 and dispatched_at > $4 and state in ('executing','confirmed','uncertain') group by sent_from`,
          [x.organization_id, x.capability_key, x.id, new Date(ctx.now().getTime() - 86_400_000)])).map((u) => ({ from: u.sent_from, n: u.n, first: new Date(u.first) }));
        const perDay = Number(pol.cap.limits?.per_day ?? CAPABILITY[x.capability_key]?.defaultLimits?.per_day ?? 0);
        const plan = planSend({ perDay, mailboxes, perMailbox: sender.per_mailbox_daily ?? MAILBOX_DAILY, used, now: ctx.now() });
        if ('wait' in plan) {
          await c.query(`update ops.ge_actions set state='queued', blocked_reason=$2, updated_at=now() where id=$1`, [x.id, `Daily sending limit reached; waits until ${plan.wait.toISOString()}`]);
          await enqueue(c, { organizationId: x.organization_id, kind: 'ge.dispatch', dedupeKey: `ge.dispatch:${x.id}:${plan.wait.getTime()}`, payload: { actionId: x.id }, correlationId: ctx.correlationId, maxAttempts: 6, runAfter: plan.wait });
          return null;
        }
        x.sent_from = plan.from;
      }
    }
    await c.query(`update ops.ge_actions set state='executing', blocked_reason=null, sent_from=coalesce(sent_from, $2), dispatched_at=coalesce(dispatched_at, now()), updated_at=now() where id=$1`, [x.id, x.sent_from ?? null]);
    return x;
  });
  if (!a) return;
  if (!EMAIL_KINDS.has(a.kind)) {
    await ctx.db.query(`update ops.ge_actions set state='blocked', blocked_reason='No provider for this action', updated_at=now() where id=$1`, [a.id]);
    return;
  }
  try {
    const p = a.payload as { subject?: string; body?: string; footer?: Record<string, string> };
    const f = p.footer ?? {};
    const text = [p.body ?? '', '', '—', [f.name, f.business].filter(Boolean).join(', '), f.address ?? '', f.opt_out ?? ''].filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');
    const r = await ctx.providers.email.send({ ...(a.sent_from ? { from: a.sent_from } : {}), to: String(a.recipient.email), subject: String(p.subject ?? ''), text, idempotencyKey: a.idempotency_key, replyTo: f.reply_to || undefined });
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.ge_actions set state='confirmed', provider_ref=$2, confirmed_at=now(), updated_at=now() where id=$1`, [a.id, r.messageId]);
      await audit(c, ctx, { organizationId: a.organization_id, action: 'growth.dispatched', subjectType: 'ge_action', subjectId: a.id, outcome: 'succeeded', metadata: { kind: a.kind, provider_ref: r.messageId } });
      await emitEvent(c, { organizationId: a.organization_id, name: 'growth.action_confirmed', dedupeKey: `growth.action_confirmed:${a.id}`, props: { kind: a.kind, channel: a.channel } });
    });
  } catch (err) {
    if (err instanceof ProviderError && !err.retryable) {
      await ctx.db.query(`update ops.ge_actions set state='blocked', blocked_reason=$2, updated_at=now() where id=$1`, [a.id, err.message.slice(0, 300)]);
      return;
    }
    // Unknown outcome: mark uncertain and let the outbox retry with the same key.
    await ctx.db.query(`update ops.ge_actions set state='uncertain', blocked_reason=$2, updated_at=now() where id=$1`, [a.id, (err as Error).message.slice(0, 300)]);
    throw err;
  }
}

/** Cancel a job and anything it prepared that has not been sent. */
export async function cancelJob(ctx: Ctx, orgId: string, jobId: string) {
  return tx(ctx.db, async (c) => {
    const j = await one<{ state: string }>(c, `select state from ops.ge_jobs where organization_id=$1 and id=$2 for update`, [orgId, jobId]);
    if (!j) throw notFound('job');
    if (['completed', 'failed', 'canceled'].includes(j.state)) throw conflict('finished', 'This job already finished.');
    await c.query(`update ops.ge_jobs set state='canceled', finished_at=now(), updated_at=now() where id=$1`, [jobId]);
    const xs = await many<{ batch_id: string | null }>(c, `update ops.ge_actions x set state='canceled', blocked_reason='Job cancelled', updated_at=now() from ops.ge_artifacts ar
        where ar.id=x.artifact_id and ar.job_id=$1 and x.state in ('pending_approval','approved','queued') returning x.batch_id`, [jobId]);
    for (const b of new Set(xs.map((x) => x.batch_id).filter((x): x is string => !!x))) {
      await c.query(`update ops.ge_batches set status='invalidated' where id=$1 and status='pending'`, [b]);
      await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='Job cancelled' where organization_id=$1 and kind='growth_batch' and subject_id=$2 and status='pending'`, [orgId, b]);
    }
    await audit(c, ctx, { organizationId: orgId, action: 'growth.job_cancel', subjectType: 'ge_job', subjectId: jobId, outcome: 'succeeded' });
    return { canceled: jobId };
  });
}

/** Retry a failed or paused job as a new attempt (same input, new key). */
export async function retryJob(ctx: Ctx, orgId: string, jobId: string, by: string) {
  const j = await one<JobRow & { idempotency_key: string }>(ctx.db, `select * from ops.ge_jobs where organization_id=$1 and id=$2`, [orgId, jobId]);
  if (!j) throw notFound('job');
  if (!['failed', 'paused'].includes(j.state)) throw conflict('not_retryable', 'Only a failed or paused job can be retried.');
  return startJob(ctx, orgId, { channel: j.channel, capabilityKey: j.capability_key, trigger: 'manual', input: j.input, idempotencyKey: `${j.idempotency_key}:retry:${j.attempts + 1}:${Date.now()}`, createdBy: by, parentId: null });
}

export type { Db };
