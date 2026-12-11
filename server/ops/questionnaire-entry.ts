import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { enqueue } from './outbox';
import * as qn from './questionnaires';

// Team (phone) entry of the client questionnaire (G1, master brief §6,
// MB-6.6). A team member with access to the client fills in the SAME
// published questionnaire version the client would get by link, during a
// call, one question at a time. It is stored as a questionnaire submission
// (entry_channel 'team', entered_by = the member), validated by the same
// rules as the link (questionnaires.cleanAnswers / missingRequired /
// checkFileAnswers), and its submit emits the same event and analysis job,
// so the "Questionnaire completed" stage derives exactly as for the link.
//
// Authorization: owner, manager or staff, and always assertClientAccess on
// the client (staff only for clients granted to them; any other company or
// organization is a 404 with no existence oracle). Every start, save,
// upload, submit and file download is audited with the member as actor.

interface EntryRow { id: string; organization_id: string; client_id: string; engagement_id: string; version_id: string; status: string; answers: Record<string, string>; resume_key: string | null; entered_by: string | null; submitted_at: Date | null; autosaved_at: Date | null }

async function engagementScope(ctx: Ctx, q: Queryable, engagementId: string) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  const e = await one<{ client_id: string; organization_id: string }>(q, `select client_id, organization_id from ops.engagements where id=$1`, [engagementId]);
  if (!e || e.organization_id !== m.organizationId) throw notFound('profile');
  await assertClientAccess(ctx, q, e.client_id);
  return { m, clientId: e.client_id };
}

async function entryScope(ctx: Ctx, q: Queryable, id: string, lock = false) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  const s = await one<EntryRow>(q, `select id, organization_id, client_id, engagement_id, version_id, status, answers, resume_key, entered_by, submitted_at, autosaved_at
                                      from ops.questionnaire_submissions where id=$1 and organization_id=$2 and entry_channel='team'${lock ? ' for update' : ''}`, [id, m.organizationId]);
  if (!s) throw notFound('questionnaire entry');
  await assertClientAccess(ctx, q, s.client_id);
  const v = (await one<{ questions: qn.Question[]; version: number; name: string }>(q,
    `select v.questions, v.version, t.name from ops.questionnaire_versions v join ops.questionnaire_templates t on t.id=v.template_id where v.id=$1`, [s.version_id]))!;
  return { m, s, v };
}

const resumeOf = (questions: qn.Question[], at: string | null | undefined) => (at && (at === 'review' || questions.some((q) => q.key === at)) ? at : null);

async function view(q: Queryable, s: EntryRow, v: { questions: qn.Question[]; version: number; name: string }) {
  const files = await qn.filesOf(q, s.organization_id, s.id);
  const by = s.entered_by ? await one<{ name: string }>(q, `select coalesce(display_name, email) as name from ops.memberships where id=$1`, [s.entered_by]) : null;
  return {
    id: s.id, engagementId: s.engagement_id, versionId: s.version_id, name: v.name, version: v.version, questions: v.questions,
    answers: s.answers ?? {}, status: s.status, resumeKey: s.resume_key, enteredBy: by?.name ?? null, submittedAt: s.submitted_at, autosavedAt: s.autosaved_at,
    files: files.map((f) => ({ id: f.id, questionKey: f.question_key, filename: f.filename, mime: f.mime_type, size: f.size_bytes })),
  };
}

/** Team entries and every uploaded questionnaire file on a profile. */
export async function listEntries(ctx: Ctx, engagementId: string) {
  const { m } = await engagementScope(ctx, ctx.db, engagementId);
  const [entries, files] = await Promise.all([
    many(ctx.db, `select s.id, s.version_id, s.status, s.submitted_at, s.autosaved_at, coalesce(mm.display_name, mm.email) as entered_by
                    from ops.questionnaire_submissions s left join ops.memberships mm on mm.id=s.entered_by
                   where s.organization_id=$1 and s.engagement_id=$2 and s.entry_channel='team' order by s.created_at desc`, [m.organizationId, engagementId]),
    many(ctx.db, `select f.id, f.submission_id, f.question_key, f.filename, f.mime_type, f.size_bytes, f.created_at, s.entry_channel
                    from ops.questionnaire_files f join ops.questionnaire_submissions s on s.id=f.submission_id
                   where f.organization_id=$1 and f.engagement_id=$2 order by f.created_at`, [m.organizationId, engagementId]),
  ]);
  return { entries, files };
}

/** Starts (or reopens) the team entry for a published version. Idempotent. */
export async function startEntry(ctx: Ctx, engagementId: string, versionId: string) {
  return tx(ctx.db, async (c) => {
    const { m, clientId } = await engagementScope(ctx, c, engagementId);
    const v = await one<{ status: string }>(c, `select status from ops.questionnaire_versions where id=$1 and organization_id=$2`, [versionId, m.organizationId]);
    if (!v) throw notFound('questionnaire');
    if (v.status !== 'published') throw conflict('not_published', 'Only a published questionnaire version can be filled in.');
    const created = await one<{ id: string }>(c,
      `insert into ops.questionnaire_submissions (organization_id, client_id, engagement_id, version_id, entry_channel, entered_by, answers, autosaved_at)
       values ($1,$2,$3,$4,'team',$5,'{}',now())
       on conflict (organization_id, engagement_id, version_id) where entry_channel='team' do nothing returning id`,
      [m.organizationId, clientId, engagementId, versionId, m.id]);
    const id = created?.id ?? (await one<{ id: string }>(c, `select id from ops.questionnaire_submissions where organization_id=$1 and engagement_id=$2 and version_id=$3 and entry_channel='team'`, [m.organizationId, engagementId, versionId]))!.id;
    if (created) await audit(c, ctx, { action: 'questionnaire.team_entry_start', subjectType: 'questionnaire_submission', subjectId: id, outcome: 'succeeded', scope: { client_id: clientId, engagement_id: engagementId }, metadata: { version_id: versionId } });
    const { s, v: ver } = await entryScope(ctx, c, id);
    return view(c, s, ver);
  });
}

export async function getEntry(ctx: Ctx, id: string) {
  const { s, v } = await entryScope(ctx, ctx.db, id);
  return view(ctx.db, s, v);
}

/** Autosave while the call goes on (draft only). */
export async function saveEntry(ctx: Ctx, id: string, answers: Record<string, unknown>, at?: string | null) {
  return tx(ctx.db, async (c) => {
    const { m, s, v } = await entryScope(ctx, c, id, true);
    if (s.status !== 'draft') throw conflict('already_submitted', 'These answers were already submitted.');
    const clean = qn.cleanAnswers(v.questions, answers);
    await qn.checkFileAnswers(c, s.organization_id, s.id, v.questions, clean);
    const resume = resumeOf(v.questions, at);
    await c.query(`update ops.questionnaire_submissions set answers=$2, autosaved_at=now(), entered_by=$3, resume_key=coalesce($4, resume_key) where id=$1`, [s.id, JSON.stringify(clean), m.id, resume]);
    const changed = Object.keys({ ...s.answers, ...clean }).filter((k) => (s.answers ?? {})[k] !== clean[k]);
    if (changed.length) await audit(c, ctx, { action: 'questionnaire.team_entry_save', subjectType: 'questionnaire_submission', subjectId: s.id, outcome: 'succeeded', scope: { client_id: s.client_id, engagement_id: s.engagement_id }, metadata: { questions: changed.slice(0, 40) } });
    return { saved: Object.keys(clean).length, resumeKey: resume };
  });
}

export async function uploadEntryFile(ctx: Ctx, id: string, f: qn.UploadInput) {
  return tx(ctx.db, async (c) => {
    const { m, s, v } = await entryScope(ctx, c, id, true);
    if (s.status !== 'draft') throw conflict('already_submitted', 'These answers were already submitted.');
    const file = await qn.storeQuestionFile(c, ctx, { organizationId: s.organization_id, clientId: s.client_id, engagementId: s.engagement_id, submissionId: s.id, uploadedBy: m.id }, v.questions, f);
    await audit(c, ctx, { action: 'questionnaire.file_upload', subjectType: 'questionnaire_file', subjectId: file.id, outcome: 'succeeded', scope: { client_id: s.client_id, engagement_id: s.engagement_id }, metadata: { channel: 'team', question: file.questionKey, mime: file.mime, size: file.size } });
    return file;
  });
}

/** Same rules and the same downstream effects as the link's submit:
 *  required answers, files owned by this submission, one submit wins,
 *  `questionnaire.submitted` event and the analysis job. */
export async function submitEntry(ctx: Ctx, id: string, answers?: Record<string, unknown>) {
  return tx(ctx.db, async (c: Tx) => {
    const { m, s, v } = await entryScope(ctx, c, id, true);
    if (s.status === 'submitted') return { submissionId: s.id, submittedAt: s.submitted_at, replayed: true };
    const clean = qn.cleanAnswers(v.questions, answers ?? s.answers ?? {});
    const missing = qn.missingRequired(v.questions, clean);
    if (missing.length) throw invalid('Please answer the required questions.', { missing });
    await qn.checkFileAnswers(c, s.organization_id, s.id, v.questions, clean);
    const done = (await one<{ submitted_at: Date }>(c, `update ops.questionnaire_submissions set answers=$2, status='submitted', submitted_at=now(), entered_by=$3, resume_key=null where id=$1 returning submitted_at`, [s.id, JSON.stringify(clean), m.id]))!;
    await audit(c, ctx, { action: 'questionnaire.submit', subjectType: 'questionnaire_submission', subjectId: s.id, outcome: 'succeeded', scope: { client_id: s.client_id, engagement_id: s.engagement_id }, metadata: { channel: 'team', entered_by: m.id } });
    await emitEvent(c, { organizationId: s.organization_id, name: 'questionnaire.submitted', dedupeKey: `qsub:${s.id}`, engagementId: s.engagement_id, clientId: s.client_id });
    await enqueue(c, { organizationId: s.organization_id, kind: 'questionnaire.analyze', dedupeKey: `analyze:${s.id}`, payload: { submissionId: s.id }, correlationId: ctx.correlationId, maxAttempts: 4 });
    return { submissionId: s.id, submittedAt: done.submitted_at, replayed: false };
  });
}

/** A questionnaire file for the team (either channel), from private storage. */
export async function downloadFile(ctx: Ctx, fileId: string) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  const f = await one<{ id: string; client_id: string; engagement_id: string; storage_key: string; mime_type: string; filename: string }>(ctx.db,
    `select id, client_id, engagement_id, storage_key, mime_type, filename from ops.questionnaire_files where id=$1 and organization_id=$2`, [fileId, m.organizationId]);
  if (!f) throw notFound('file');
  await assertClientAccess(ctx, ctx.db, f.client_id);
  const obj = await ctx.providers.storage.get(f.storage_key);
  if (!obj) throw new ApiError(503, 'storage_unavailable', 'The file is temporarily unavailable. Try again shortly.');
  await audit(ctx.db, ctx, { action: 'questionnaire.file_download', subjectType: 'questionnaire_file', subjectId: f.id, outcome: 'succeeded', scope: { client_id: f.client_id, engagement_id: f.engagement_id } });
  return { body: obj.body, mime: f.mime_type, filename: f.filename };
}
