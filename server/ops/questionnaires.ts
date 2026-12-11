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

// Question types: text, long, number, choice, contact (B02), plus palette
// (brand colors as #RRGGBB codes or "Not sure") and upload (logo, photos,
// PDF: private file ids) added by G1 (master brief §6, MB-6.7).
export interface Question { key: string; prompt: string; type: string; category?: string; options?: string[]; required?: boolean; help?: string }

export const LEGACY_TEMPLATE_KEY = 'website-audit';
export const LEGACY_SOURCE_REF = 'mbm-audit-v1 (worker/lib/questions.ts)';
export const ONBOARDING_TEMPLATE_KEY = 'client-onboarding';
export const ONBOARDING_SOURCE_REF = 'mbm-onboarding-v1 (website audit set + brand colors and uploads, G1)';

async function ensureSystemTemplate(q: Queryable, orgId: string, key: string, name: string, questions: Question[], sourceRef: string): Promise<string> {
  const t = (await one<{ id: string }>(q,
    `insert into ops.questionnaire_templates (organization_id, key, name) values ($1,$2,$3)
     on conflict (organization_id, key) do update set name = ops.questionnaire_templates.name returning id`, [orgId, key, name]))!;
  const v = await one<{ id: string }>(q,
    `insert into ops.questionnaire_versions (organization_id, template_id, version, status, questions, content_hash, source_ref, published_at)
     values ($1,$2,1,'published',$3,$4,$5,now()) on conflict (organization_id, template_id, version) do nothing returning id`,
    [orgId, t.id, JSON.stringify(questions), contentHash(questions), sourceRef]);
  return v?.id ?? (await one<{ id: string }>(q, `select id from ops.questionnaire_versions where template_id=$1 and version=1`, [t.id]))!.id;
}

const legacyQuestions = (): Question[] => QUESTIONS.map((x) => ({ key: x.key, prompt: x.prompt, type: x.type, category: x.category, options: x.options }));

export async function ensureLegacyTemplate(q: Queryable, orgId: string): Promise<string> {
  return ensureSystemTemplate(q, orgId, LEGACY_TEMPLATE_KEY, 'Website audit', legacyQuestions(), LEGACY_SOURCE_REF);
}

/** The client onboarding questionnaire (§6): the website audit set with
 *  brand colors and logo / photo uploads before the contact question. */
export function onboardingQuestions(): Question[] {
  const base = legacyQuestions();
  const brand: Question[] = [
    { key: 'brandColors', category: 'Brand and design', type: 'palette', prompt: 'Which colors feel like your brand?', help: 'Pick as many as you like or type your own color codes. Choose "Not sure yet" if you would like our suggestions.' },
    { key: 'logo', category: 'Brand and design', type: 'upload', prompt: 'Do you have a logo? Upload it here.', help: 'PNG, JPEG, WebP or PDF, up to 5 MB each. Skip this if you do not have one yet.' },
    { key: 'photos', category: 'Brand and design', type: 'upload', prompt: 'Any photos of your place, products or work you would like us to use?', help: 'PNG, JPEG, WebP or PDF, up to 5 MB each.' },
  ];
  const at = base.findIndex((x) => x.type === 'contact');
  return at < 0 ? [...base, ...brand] : [...base.slice(0, at), ...brand, ...base.slice(at)];
}

export async function ensureOnboardingTemplate(q: Queryable, orgId: string): Promise<string> {
  return ensureSystemTemplate(q, orgId, ONBOARDING_TEMPLATE_KEY, 'Client onboarding', onboardingQuestions(), ONBOARDING_SOURCE_REF);
}

export async function listTemplates(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  await ensureLegacyTemplate(ctx.db, m.organizationId);
  await ensureOnboardingTemplate(ctx.db, m.organizationId);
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
    // One question at a time (G1): the questionnaire page, not the portal.
    const url = `${ctx.cfg.publicOrigin}/questionnaire.html#/q/${token}`;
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

// ── Answer cleaning (shared by the link and by team entry) ─────────────
export const PALETTE_NOT_SURE = 'Not sure';
export const MAX_PALETTE = 8;
export const MAX_FILES_PER_QUESTION = 6;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "#c0392b, 1f2937" → "#C0392B, #1F2937"; "not sure" → "Not sure". */
export function normalizePalette(raw: string): string {
  const v = raw.trim();
  if (!v) return '';
  if (/^not sure( yet)?$/i.test(v)) return PALETTE_NOT_SURE;
  const out: string[] = [];
  for (const part of v.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(part);
    if (!m) throw invalid('Colors must be codes like #1F2937.', { reason: 'palette_invalid' });
    const hex = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!;
    const code = `#${hex.toUpperCase()}`;
    if (!out.includes(code)) out.push(code);
  }
  if (out.length > MAX_PALETTE) throw invalid(`Choose up to ${MAX_PALETTE} colors.`, { reason: 'palette_too_many' });
  return out.join(', ');
}

/** "id1,id2" → the same ids, checked for shape and count (ownership is checked in checkFileAnswers). */
export function normalizeUpload(raw: string): string {
  const ids = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  if (ids.length > MAX_FILES_PER_QUESTION) throw invalid(`Attach up to ${MAX_FILES_PER_QUESTION} files to one question.`, { reason: 'upload_too_many' });
  if (!ids.every((x) => UUID_RE.test(x))) throw invalid('That file reference is not valid.', { reason: 'upload_invalid' });
  return ids.map((x) => x.toLowerCase()).join(',');
}

export function cleanAnswers(questions: Question[], answers: Record<string, unknown>): Record<string, string> {
  const allowed = new Map(questions.map((q) => [q.key, q]));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(answers ?? {})) {
    const q = allowed.get(k);
    if (!q) continue; // unknown keys are dropped, never stored
    if (q.type === 'palette' || q.type === 'upload') {
      const raw = Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join(',') : typeof v === 'string' ? v : null;
      if (raw === null) continue;
      const n = q.type === 'palette' ? normalizePalette(raw.slice(0, 400)) : normalizeUpload(raw.slice(0, 400));
      if (n) out[k] = n;
      continue;
    }
    if (typeof v === 'string') out[k] = v.slice(0, 4000);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v);
    else if (v && typeof v === 'object' && q.type === 'contact') out[k] = JSON.stringify(v).slice(0, 1000);
  }
  return out;
}

export const missingRequired = (questions: Question[], clean: Record<string, string>) => questions.filter((q) => q.required && !clean[q.key]).map((q) => q.key);

/** Every file id in an upload answer must be a file uploaded to THIS
 *  submission for THAT question. Anything else is refused. */
export async function checkFileAnswers(q: Queryable, orgId: string, submissionId: string | null, questions: Question[], clean: Record<string, string>) {
  for (const qu of questions.filter((x) => x.type === 'upload' && clean[x.key])) {
    const ids = clean[qu.key]!.split(',');
    const n = submissionId ? (await one<{ n: number }>(q, `select count(*)::int n from ops.questionnaire_files where organization_id=$1 and submission_id=$2 and question_key=$3 and id = any($4::uuid[])`, [orgId, submissionId, qu.key, ids]))!.n : 0;
    if (n !== ids.length) throw invalid('That file was not uploaded to this questionnaire.', { reason: 'upload_unknown', key: qu.key });
  }
}

// ── Uploads (private storage only; never a public URL) ─────────────────
export const UPLOAD_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] as const;
export type UploadMime = (typeof UPLOAD_MIMES)[number];
export const MAX_UPLOAD_BYTES = 5_000_000;
export interface UploadInput { questionKey: string; filename: string; mime: string; base64: string }

/** The declared type must match the file's own first bytes. Shared with
 *  Design Studio asset uploads (studio-tools/design/assets.ts). */
export function sniffUpload(body: Buffer): UploadMime | null {
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (body.length >= 12 && body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (body.length >= 5 && body.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/** Decodes one base64 upload and checks it: the declared type is allowed,
 *  the size is 1 byte to 5 MB, and the content's own first bytes match the
 *  declared type (the browser's type is never trusted). Used by the
 *  questionnaire uploads and the Design Studio asset uploads. */
export function decodeUpload(f: { mime: string; base64: string }, allowed: readonly UploadMime[], typeMessage: string): Buffer {
  if (!(allowed as readonly string[]).includes(f.mime)) throw invalid(typeMessage, { reason: 'mime' });
  if (!/^[A-Za-z0-9+/=\s]*$/.test(f.base64)) throw invalid('The file could not be read.', { reason: 'encoding' });
  const body = Buffer.from(f.base64, 'base64');
  if (body.length === 0 || body.length > MAX_UPLOAD_BYTES) throw invalid('Files must be between 1 byte and 5 MB.', { reason: 'size' });
  if (sniffUpload(body) !== f.mime) throw invalid(typeMessage, { reason: 'content_mismatch' });
  return body;
}

export const safeFilename = (name: string) => {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+/, '').slice(-120);
  return clean || 'file';
};

/** Validates and stores one file for an upload question of a submission
 *  (both channels). Same limits as the portal's attachments (5 MB), images
 *  and PDF only, checked against the content itself. */
export async function storeQuestionFile(c: Tx, ctx: Ctx, s: { organizationId: string; clientId: string; engagementId: string; submissionId: string; uploadedBy: string | null }, questions: Question[], f: UploadInput) {
  const q = questions.find((x) => x.key === f.questionKey);
  if (!q || q.type !== 'upload') throw invalid('That question does not take files.', { reason: 'not_upload' });
  const body = decodeUpload(f, UPLOAD_MIMES, 'Upload a PNG, JPEG or WebP image, or a PDF.');
  const count = (await one<{ n: number }>(c, `select count(*)::int n from ops.questionnaire_files where organization_id=$1 and submission_id=$2`, [s.organizationId, s.submissionId]))!.n;
  if (count >= 30) throw invalid('This questionnaire already has the most files it can hold (30).', { reason: 'too_many' });
  const id = (await one<{ id: string }>(c, `select gen_random_uuid() as id`))!.id;
  const key = `orgs/${s.organizationId}/clients/${s.clientId}/questionnaires/${s.submissionId}/${id}`;
  const stored = await ctx.providers.storage.put(key, body, f.mime);
  const filename = safeFilename(f.filename);
  await c.query(`insert into ops.questionnaire_files (id, organization_id, client_id, engagement_id, submission_id, question_key, filename, mime_type, size_bytes, sha256, storage_key, uploaded_by)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, s.organizationId, s.clientId, s.engagementId, s.submissionId, q.key, filename, f.mime, body.length, stored.sha256, key, s.uploadedBy]);
  return { id, questionKey: q.key, filename, mime: f.mime, size: body.length };
}

export const filesOf = (q: Queryable, orgId: string, submissionId: string) =>
  many<{ id: string; question_key: string; filename: string; mime_type: string; size_bytes: number }>(q,
    `select id, question_key, filename, mime_type, size_bytes from ops.questionnaire_files where organization_id=$1 and submission_id=$2 order by created_at`, [orgId, submissionId]);

const guestCtxOf = (ctx: Ctx, orgId: string): Ctx => ({ ...ctx, principal: { kind: 'guest' as const, organizationId: orgId, scope: 'questionnaire' } });

export async function guestLoad(db: Queryable, token: string) {
  const l = await linkFor(db, token);
  const v = (await one<{ questions: Question[]; version: number }>(db, `select questions, version from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
  const s = await one<{ id: string; answers: Record<string, string>; status: string; submitted_at: Date | null; resume_key: string | null }>(db, `select id, answers, status, submitted_at, resume_key from ops.questionnaire_submissions where link_id=$1`, [l.id]);
  const files = s ? await filesOf(db, l.organization_id, s.id) : [];
  return { version: v.version, questions: v.questions, answers: s?.answers ?? {}, status: s?.status ?? 'draft', expiresAt: l.expires_at, resumeKey: s?.resume_key ?? null,
    files: files.map((f) => ({ id: f.id, questionKey: f.question_key, filename: f.filename, mime: f.mime_type, size: f.size_bytes })) };
}

/** A resume position: a question key of this version, or "review". */
const resumeOf = (questions: Question[], at: string | null | undefined) => (at && (at === 'review' || questions.some((q) => q.key === at)) ? at : null);

export async function guestAutosave(ctx: Ctx, token: string, answers: Record<string, unknown>, at?: string | null) {
  return tx(ctx.db, async (c) => {
    const l = await linkFor(c, token);
    const v = (await one<{ questions: Question[] }>(c, `select questions from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
    const clean = cleanAnswers(v.questions, answers);
    const resume = resumeOf(v.questions, at);
    const r = await one<{ id: string; status: string }>(c,
      `insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, link_id, version_id, answers, autosaved_at, resume_key)
       values ($1,$2,$3,$4,$5,$6, now(), $7)
       on conflict (organization_id, link_id) do update set answers = case when ops.questionnaire_submissions.status='draft' then excluded.answers else ops.questionnaire_submissions.answers end,
         autosaved_at = case when ops.questionnaire_submissions.status='draft' then now() else ops.questionnaire_submissions.autosaved_at end,
         resume_key = case when ops.questionnaire_submissions.status='draft' then coalesce(excluded.resume_key, ops.questionnaire_submissions.resume_key) else ops.questionnaire_submissions.resume_key end
       returning id, status`,
      [l.organization_id, l.client_id, l.engagement_id, l.id, l.version_id, JSON.stringify(clean), resume]);
    if (r!.status !== 'draft') throw conflict('already_submitted', 'You already submitted this questionnaire — thank you.');
    await checkFileAnswers(c, l.organization_id, r!.id, v.questions, clean);
    return { saved: Object.keys(clean).length, resumeKey: resume };
  });
}

/** A file for an upload question, through the client's own link only. */
export async function guestUpload(ctx: Ctx, token: string, f: UploadInput) {
  return tx(ctx.db, async (c) => {
    const l = await linkFor(c, token);
    const v = (await one<{ questions: Question[] }>(c, `select questions from ops.questionnaire_versions where id=$1`, [l.version_id]))!;
    await c.query(`insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, link_id, version_id, answers, autosaved_at)
                   values ($1,$2,$3,$4,$5,'{}', now()) on conflict (organization_id, link_id) do nothing`, [l.organization_id, l.client_id, l.engagement_id, l.id, l.version_id]);
    const s = (await one<{ id: string; status: string }>(c, `select id, status from ops.questionnaire_submissions where organization_id=$1 and link_id=$2 for update`, [l.organization_id, l.id]))!;
    if (s.status !== 'draft') throw conflict('already_submitted', 'You already submitted this questionnaire — thank you.');
    const file = await storeQuestionFile(c, ctx, { organizationId: l.organization_id, clientId: l.client_id, engagementId: l.engagement_id, submissionId: s.id, uploadedBy: null }, v.questions, f);
    await audit(c, guestCtxOf(ctx, l.organization_id), { action: 'questionnaire.file_upload', subjectType: 'questionnaire_file', subjectId: file.id, outcome: 'succeeded', scope: { engagement_id: l.engagement_id }, metadata: { channel: 'link', question: file.questionKey, mime: file.mime, size: file.size } });
    return file;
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
    const missing = missingRequired(v.questions, clean);
    if (missing.length) throw invalid('Please answer the required questions.', { missing });
    await c.query(`insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, link_id, version_id, answers)
                   values ($1,$2,$3,$4,$5,$6) on conflict (organization_id, link_id) do nothing`,
      [l.organization_id, l.client_id, l.engagement_id, l.id, l.version_id, JSON.stringify(clean)]);
    const s = (await one<{ id: string; status: string; submitted_at: Date | null }>(c, `select id, status, submitted_at from ops.questionnaire_submissions where link_id=$1 for update`, [l.id]))!;
    if (s.status === 'submitted') return { submissionId: s.id, submittedAt: s.submitted_at, replayed: true };
    await checkFileAnswers(c, l.organization_id, s.id, v.questions, clean);
    const done = (await one<{ submitted_at: Date }>(c, `update ops.questionnaire_submissions set answers=$2, status='submitted', submitted_at=now() where id=$1 returning submitted_at`, [s.id, JSON.stringify(clean)]))!;
    await audit(c, guestCtxOf(ctx, l.organization_id), { action: 'questionnaire.submit', subjectType: 'questionnaire_submission', subjectId: s.id, outcome: 'succeeded', scope: { engagement_id: l.engagement_id } });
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
