import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { contentHash, newToken, sha256 } from './crypto';
import { enqueue } from './outbox';
import { QUESTIONS } from '../../worker/lib/questions';
import { createDeliveryDraft } from './deliveries';

// Versioned, CRM-managed questionnaires (B02). Model adapted from
// Mastermind schema_188 (template versions; each send and response pinned
// to one version). The website audit question set becomes template
// `website-audit` version 1, pinned by content hash, so legacy audits map
// onto it without change.

export interface Question { key: string; prompt: string; type: string; category?: string; options?: string[]; required?: boolean }

export const LEGACY_TEMPLATE_KEY = 'website-audit';
export const LEGACY_SOURCE_REF = 'mbm-audit-v1 (worker/lib/questions.ts)';

export async function ensureLegacyTemplate(q: Queryable, orgId: string): Promise<string> {
  const t = (await one<{ id: string }>(q,
    `insert into ops.questionnaire_templates (organization_id, key, name) values ($1,$2,'Website audit')
     on conflict (organization_id, key) do update set name = ops.questionnaire_templates.name returning id`, [orgId, LEGACY_TEMPLATE_KEY]))!;
  const questions: Question[] = QUESTIONS.map((x) => ({ key: x.key, prompt: x.prompt, type: x.type, category: x.category, options: x.options }));
  const v = await one<{ id: string }>(q,
    `insert into ops.questionnaire_versions (organization_id, template_id, version, status, questions, content_hash, source_ref, published_at)
     values ($1,$2,1,'published',$3,$4,$5,now()) on conflict (organization_id, template_id, version) do nothing returning id`,
    [orgId, t.id, JSON.stringify(questions), contentHash(questions), LEGACY_SOURCE_REF]);
  return v?.id ?? (await one<{ id: string }>(q, `select id from ops.questionnaire_versions where template_id=$1 and version=1`, [t.id]))!.id;
}

export async function listTemplates(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  await ensureLegacyTemplate(ctx.db, m.organizationId);
  return many(ctx.db, `select t.key, t.name, v.id as version_id, v.version, v.status, v.content_hash, v.source_ref, v.published_at, jsonb_array_length(v.questions) as question_count
                         from ops.questionnaire_templates t join ops.questionnaire_versions v on v.template_id=t.id where t.organization_id=$1 order by t.key, v.version desc`, [m.organizationId]);
}

export async function createVersion(ctx: Ctx, templateKey: string, name: string, questions: Question[]) {
  const m = requireRole(ctx, 'owner', 'manager');
  const keys = new Set<string>();
  for (const q of questions) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(q.key) || keys.has(q.key)) throw invalid(`Question key "${q.key}" is invalid or repeated.`);
    keys.add(q.key);
  }
  return tx(ctx.db, async (c) => {
    const t = (await one<{ id: string }>(c, `insert into ops.questionnaire_templates (organization_id, key, name) values ($1,$2,$3)
                 on conflict (organization_id, key) do update set name=excluded.name returning id`, [m.organizationId, templateKey, name]))!;
    const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.questionnaire_versions where template_id=$1`, [t.id]))!.n;
    const v = (await one<{ id: string }>(c, `insert into ops.questionnaire_versions (organization_id, template_id, version, questions, content_hash) values ($1,$2,$3,$4,$5) returning id`,
      [m.organizationId, t.id, n, JSON.stringify(questions), contentHash(questions)]))!;
    await audit(c, ctx, { action: 'questionnaire.version_create', subjectType: 'questionnaire_version', subjectId: v.id, outcome: 'succeeded', version: n });
    return { id: v.id, version: n };
  });
}

export async function publishVersion(ctx: Ctx, versionId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.questionnaire_versions set status='published', published_by=$3, published_at=now() where id=$1 and organization_id=$2 and status='draft'`, [versionId, m.organizationId, m.id]);
    if (!r.rowCount) throw conflict('not_draft', 'Only a draft version can be published.');
    await audit(c, ctx, { action: 'questionnaire.publish', subjectType: 'questionnaire_version', subjectId: versionId, outcome: 'succeeded' });
    return { ok: true };
  });
}

/** Creates a scoped link and a delivery DRAFT the sender must review. */
export async function createLink(ctx: Ctx, engagementId: string, contactId: string, versionId?: string) {
  return tx(ctx.db, async (c) => {
    const e = await one<{ client_id: string; organization_id: string }>(c, `select client_id, organization_id from ops.engagements where id=$1`, [engagementId]);
    if (!e) throw notFound('engagement');
    const m = await assertClientAccess(ctx, c, e.client_id);
    const vId = versionId ?? (await ensureLegacyTemplate(c, m.organizationId));
    const v = await one<{ status: string }>(c, `select status from ops.questionnaire_versions where id=$1 and organization_id=$2`, [vId, m.organizationId]);
    if (v?.status !== 'published') throw conflict('not_published', 'Only a published questionnaire version can be sent.');
    const token = newToken();
    const link = (await one<{ id: string; expires_at: Date }>(c,
      `insert into ops.questionnaire_links (organization_id, client_id, engagement_id, contact_id, version_id, token_hash, expires_at, created_by)
       values ($1,$2,$3,$4,$5,$6, now() + make_interval(hours => $7), $8) returning id, expires_at`,
      [m.organizationId, e.client_id, engagementId, contactId, vId, sha256(token), ctx.cfg.questionnaireLinkTtlHours, m.id]))!;
    const url = `${ctx.cfg.publicOrigin}/portal.html#/q/${token}`;
    const delivery = await createDeliveryDraft(c, ctx, {
      organizationId: m.organizationId, clientId: e.client_id, engagementId, contactId, kind: 'questionnaire_link',
      subjectType: 'questionnaire_link', subjectId: link.id,
      payload: { subject: 'A few questions before we meet', text: `Here is your private questionnaire link (valid until ${link.expires_at.toISOString().slice(0, 10)}):\n${url}\n\nYour answers save as you go.` },
      idempotencyKey: `qlink:${link.id}`,
    });
    await audit(c, ctx, { action: 'questionnaire.link_create', subjectType: 'questionnaire_link', subjectId: link.id, outcome: 'succeeded', scope: { client_id: e.client_id } });
    return { linkId: link.id, expiresAt: link.expires_at, deliveryId: delivery.id, url };
  });
}

export async function rotateLink(ctx: Ctx, linkId: string) {
  const old = await one<{ engagement_id: string; contact_id: string; version_id: string; client_id: string }>(ctx.db, `select engagement_id, contact_id, version_id, client_id from ops.questionnaire_links where id=$1`, [linkId]);
  if (!old) throw notFound('link');
  await assertClientAccess(ctx, ctx.db, old.client_id);
  const sub = await one(ctx.db, `select 1 from ops.questionnaire_submissions where link_id=$1 and status='submitted'`, [linkId]);
  if (sub) throw conflict('submitted', 'This questionnaire was already submitted.');
  const fresh = await createLink(ctx, old.engagement_id, old.contact_id, old.version_id);
  await ctx.db.query(`update ops.questionnaire_links set revoked_at=now(), rotated_to=$2 where id=$1`, [linkId, fresh.linkId]);
  // Carry the draft answers forward so the client does not lose work.
  await ctx.db.query(`update ops.questionnaire_submissions set link_id=$2 where link_id=$1 and status='draft'`, [linkId, fresh.linkId]);
  return fresh;
}

// ── Guest (public link) side ────────────────────────────────────────────
interface LinkRow { id: string; organization_id: string; client_id: string; engagement_id: string; version_id: string; expires_at: Date; revoked_at: Date | null }

async function linkFor(q: Queryable, token: string): Promise<LinkRow> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new ApiError(404, 'link_invalid', 'This link is not valid.');
  const l = await one<LinkRow>(q, `select * from ops.questionnaire_links where token_hash=$1`, [sha256(token)]);
  if (!l) throw new ApiError(404, 'link_invalid', 'This link is not valid.');
  if (l.revoked_at) throw new ApiError(410, 'link_rotated', 'This link was replaced. Use the newest link we sent you.');
  if (l.expires_at <= new Date()) throw new ApiError(410, 'link_expired', 'This link has expired. Reply to our email and we will send a fresh one.');
  return l;
}

function cleanAnswers(questions: Question[], answers: Record<string, unknown>): Record<string, string> {
  const allowed = new Map(questions.map((q) => [q.key, q]));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(answers ?? {})) {
    const q = allowed.get(k);
    if (!q) continue; // unknown keys are dropped, never stored
    if (typeof v === 'string') out[k] = v.slice(0, 4000);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v);
    else if (v && typeof v === 'object' && q.type === 'contact') out[k] = JSON.stringify(v).slice(0, 1000);
  }
  return out;
}

export async function guestLoad(db: Queryable, token: string) {
  const l = await linkFor(db, token);
  const v = (await one<{ questions: Question[]; version: number }>(db, `select questions, version from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
  const s = await one<{ answers: Record<string, string>; status: string; submitted_at: Date | null }>(db, `select answers, status, submitted_at from ops.questionnaire_submissions where link_id=$1`, [l.id]);
  return { version: v.version, questions: v.questions, answers: s?.answers ?? {}, status: s?.status ?? 'draft', expiresAt: l.expires_at };
}

export async function guestAutosave(ctx: Ctx, token: string, answers: Record<string, unknown>) {
  return tx(ctx.db, async (c) => {
    const l = await linkFor(c, token);
    const v = (await one<{ questions: Question[] }>(c, `select questions from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
    const clean = cleanAnswers(v.questions, answers);
    const r = await one<{ status: string }>(c,
      `insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, link_id, version_id, answers, autosaved_at)
       values ($1,$2,$3,$4,$5,$6, now())
       on conflict (organization_id, link_id) do update set answers = case when ops.questionnaire_submissions.status='draft' then excluded.answers else ops.questionnaire_submissions.answers end,
         autosaved_at = case when ops.questionnaire_submissions.status='draft' then now() else ops.questionnaire_submissions.autosaved_at end
       returning status`,
      [l.organization_id, l.client_id, l.engagement_id, l.id, l.version_id, JSON.stringify(clean)]);
    if (r!.status !== 'draft') throw conflict('already_submitted', 'You already submitted this questionnaire — thank you.');
    return { saved: Object.keys(clean).length };
  });
}

/** Idempotent and race-safe: the first submit wins; repeats return the
 *  same result. The submission is persisted BEFORE analysis or any
 *  notification; analysis runs from the outbox and degrades honestly. */
export async function guestSubmit(ctx: Ctx, token: string, answers: Record<string, unknown>) {
  return tx(ctx.db, async (c: Tx) => {
    const l = await linkFor(c, token);
    const v = (await one<{ questions: Question[] }>(c, `select questions from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
    const clean = cleanAnswers(v.questions, answers);
    const missing = v.questions.filter((q) => q.required && !clean[q.key]).map((q) => q.key);
    if (missing.length) throw invalid('Please answer the required questions.', { missing });
    await c.query(`insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, link_id, version_id, answers)
                   values ($1,$2,$3,$4,$5,$6) on conflict (organization_id, link_id) do nothing`,
      [l.organization_id, l.client_id, l.engagement_id, l.id, l.version_id, JSON.stringify(clean)]);
    const s = (await one<{ id: string; status: string; submitted_at: Date | null }>(c, `select id, status, submitted_at from ops.questionnaire_submissions where link_id=$1 for update`, [l.id]))!;
    if (s.status === 'submitted') return { submissionId: s.id, submittedAt: s.submitted_at, replayed: true };
    const done = (await one<{ submitted_at: Date }>(c, `update ops.questionnaire_submissions set answers=$2, status='submitted', submitted_at=now() where id=$1 returning submitted_at`, [s.id, JSON.stringify(clean)]))!;
    const guestCtx = { ...ctx, principal: { kind: 'guest' as const, organizationId: l.organization_id, scope: 'questionnaire' } };
    await audit(c, guestCtx, { action: 'questionnaire.submit', subjectType: 'questionnaire_submission', subjectId: s.id, outcome: 'succeeded', scope: { engagement_id: l.engagement_id } });
    await emitEvent(c, { organizationId: l.organization_id, name: 'questionnaire.submitted', dedupeKey: `qsub:${s.id}`, engagementId: l.engagement_id, clientId: l.client_id });
    await enqueue(c, { organizationId: l.organization_id, kind: 'questionnaire.analyze', dedupeKey: `analyze:${s.id}`, payload: { submissionId: s.id }, correlationId: ctx.correlationId, maxAttempts: 4 });
    return { submissionId: s.id, submittedAt: done.submitted_at, replayed: false };
  });
}

export async function submissionsFor(ctx: Ctx, engagementId: string) {
  const e = await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  await assertClientAccess(ctx, ctx.db, e.client_id);
  return many(ctx.db, `select s.id, s.status, s.autosaved_at, s.submitted_at, s.analysis_status, s.analysis, s.answers, v.version, v.questions, s.legacy_audit_ref
                         from ops.questionnaire_submissions s join ops.questionnaire_versions v on v.id=s.version_id where s.engagement_id=$1 order by s.created_at desc`, [engagementId]);
}
