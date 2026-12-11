import type { Queryable, Tx } from '../../db';
import { many, one, tx } from '../../db';
import type { Ctx, MembershipRef } from '../../context';
import { assertClientAccess, clientScope, internal } from '../../authz';
import { audit } from '../../audit';
import { conflict, denied, invalid, notFound } from '../../errors';
import { contentHash } from '../../crypto';
import { projectScope } from '../../delivery';
import { MAX_UPLOAD_BYTES, PALETTE_NOT_SURE } from '../../questionnaires';
import { DESIGN_ASSET_MIMES } from './assets';
import { assetIds, labelOf, parseDoc, type DesignDoc, type Kind } from './model';
import { renderDoc, renderReference, type AssetMap } from './render';
import { TEMPLATES, buildDoc, type Inputs } from './templates';

// Design Studio server logic (master brief §6 mockups, §7 Design Studio;
// MB-6.10, MB-7.5 Design). Authorization on every call:
//   - internal members only (clients never reach this API);
//   - staff only on clients they may see (assertClientAccess / clientScope);
//   - approval ("ready to send to the client") by the owner or a manager,
//     pinned to one saved version, audited; nothing is sent from here;
//   - an AI revision task is created only by the owner or a manager and is
//     run only through the Task Desk agent gate (academy.runAgentTask).
// Manual edits never call a model and never spend credits. Saved versions
// are immutable; restore writes a new version. Concurrent edits are
// refused with 409 (expectedVersion under a row lock).

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_PREVIEW_IMAGE_BYTES = 3_000_000;

interface DocRow {
  id: string; organization_id: string; client_id: string; engagement_id: string; kind: Kind; title: string; template: string; status: 'draft' | 'in_review' | 'approved';
  head_version: number; review_version: number | null; approved_version: number | null; approved_by: string | null; approved_at: Date | null;
  submitted_by: string | null; submitted_at: Date | null; created_at: Date; updated_at: Date;
}

const canApprove = (m: MembershipRef) => m.role === 'owner' || m.role === 'manager';

async function docFor(c: Queryable, ctx: Ctx, id: string, lock = false): Promise<{ d: DocRow; m: MembershipRef }> {
  const m = internal(ctx);
  const d = await one<DocRow>(c, `select * from ops.design_documents where id=$1 and organization_id=$2${lock ? ' for update' : ''}`, [id, m.organizationId]);
  if (!d) throw notFound('design');
  await assertClientAccess(ctx, c, d.client_id);
  return { d, m };
}

async function projectOf(q: Queryable, orgId: string, engagementId: string) {
  return (await one<{ id: string }>(q, `select id from ops.projects where organization_id=$1 and engagement_id=$2`, [orgId, engagementId]))?.id ?? null;
}

// ── Onboarding inputs (the client's own answers) ───────────────────────
export async function loadInputs(q: Queryable, orgId: string, clientId: string, engagementId: string): Promise<Inputs> {
  const client = (await one<{ name: string }>(q, `select name from ops.clients where organization_id=$1 and id=$2`, [orgId, clientId]))!;
  const sub = await one<{ id: string; answers: Record<string, string> }>(q,
    `select id, answers from ops.questionnaire_submissions where organization_id=$1 and engagement_id=$2 and status='submitted' order by submitted_at desc limit 1`, [orgId, engagementId]);
  const a = sub?.answers ?? {};
  const used: string[] = [];
  const missing: string[] = [];
  const pick = (key: string, label: string) => {
    const v = typeof a[key] === 'string' ? a[key]!.trim() : '';
    if (v) { used.push(`${label} (questionnaire answer)`); return v.slice(0, 2000); }
    missing.push(`${label}: not answered`);
    return null;
  };
  const bizName = pick('bizName', 'Business name');
  const businessName = (bizName ?? client.name).slice(0, 120);
  if (!bizName) used.push('Business name (client record)');
  const bizType = pick('bizType', 'Kind of business');
  const location = pick('location', 'Location');
  const hours = pick('hours', 'Hours');
  const different = pick('different', 'What makes them different');
  const whyPick = pick('whyPick', 'Why customers choose them');
  // Brand colors as the client chose them; "Not sure" → none chosen.
  const raw = typeof a.brandColors === 'string' ? a.brandColors : '';
  const palette = raw && raw !== PALETTE_NOT_SURE ? raw.split(/,\s*/).filter((x) => /^#[0-9A-F]{6}$/i.test(x)).map((x) => x.toUpperCase()).slice(0, 8) : [];
  if (palette.length) used.push('Brand colors (questionnaire answer)');
  else missing.push(raw === PALETTE_NOT_SURE ? 'Brand colors: client is not sure yet (neutral placeholder colors used)' : 'Brand colors: not answered (neutral placeholder colors used)');
  // Uploads: only images of this client (PDFs cannot be placed in a design).
  const files = await clientImages(q, orgId, clientId);
  const imageIds = new Set(files.map((f) => f.id));
  const ids = (k: string) => (typeof a[k] === 'string' ? a[k]!.split(',') : []).filter((x) => imageIds.has(x));
  const logo = ids('logo')[0] ?? null;
  const photos = ids('photos').slice(0, 6);
  if (logo) used.push('Logo (client upload)'); else missing.push('Logo: no image uploaded');
  if (photos.length) used.push(`${photos.length} photo(s) (client uploads)`); else missing.push('Photos: none uploaded');
  // Services: the project plan's deliverables, else the business plan's offers.
  let services: string[] = [];
  const projectId = await projectOf(q, orgId, engagementId);
  if (projectId) {
    const pv = await one<{ deliverables: unknown }>(q, `select deliverables from ops.plan_versions where organization_id=$1 and project_id=$2 order by (status='approved') desc, version desc limit 1`, [orgId, projectId]);
    if (Array.isArray(pv?.deliverables)) services = pv!.deliverables.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    if (services.length) used.push('Services (project plan)');
  }
  if (!services.length) {
    const bp = await one<{ sections: Record<string, string> }>(q, `select sections from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 order by version desc limit 1`, [orgId, engagementId]);
    const offers = typeof bp?.sections?.offers === 'string' ? bp.sections.offers : '';
    services = offers.split('\n').map((x) => x.replace(/^[\s*•-]+/, '').trim()).filter((x) => x.length > 0 && x.length <= 120);
    if (services.length) used.push('Services (business plan offers)');
  }
  services = services.slice(0, 6).map((s) => s.slice(0, 120));
  if (!services.length) missing.push('Services: not recorded in the plan yet');
  return { businessName, bizType, location, hours, different, whyPick, services, palette, logo, photos, submissionId: sub?.id ?? null, used, missing };
}

/** Every image of this client that a design may use: the client's
 *  questionnaire uploads (images only) and the images designers uploaded in
 *  the Design Studio (design_assets, WS-L). Parameters: $1 org, $2 client,
 *  $3 image mime types. */
const CLIENT_IMAGES = `(select id, question_key, filename, mime_type, size_bytes, storage_key, created_at, 'questionnaire'::text as source, null::text as note, null::uuid as uploaded_by
       from ops.questionnaire_files where organization_id=$1 and client_id=$2 and mime_type = any($3::text[])
     union all
     select id, 'design'::text, filename, mime_type, size_bytes, storage_key, created_at, 'design'::text, note, uploaded_by
       from ops.design_assets where organization_id=$1 and client_id=$2 and mime_type = any($3::text[]))`;

async function clientImages(q: Queryable, orgId: string, clientId: string) {
  return many<{ id: string; question_key: string; filename: string; mime_type: string; size_bytes: number; storage_key: string; created_at: Date; source: 'questionnaire' | 'design'; note: string | null; uploaded_by_name: string | null }>(q,
    `select i.*, coalesce(mm.display_name, mm.email) as uploaded_by_name from ${CLIENT_IMAGES} i left join ops.memberships mm on mm.id=i.uploaded_by
      order by i.created_at desc limit 120`, [orgId, clientId, IMAGE_MIMES]);
}

/** Loads the referenced client uploads as data: URIs for a preview. */
async function assetsFor(ctx: Ctx, q: Queryable, orgId: string, clientId: string, ids: string[]): Promise<AssetMap> {
  const map = new Map<string, { dataUri: string | null; reason?: string }>();
  if (!ids.length) return map;
  const rows = await many<{ id: string; mime_type: string; size_bytes: number; storage_key: string }>(q,
    `select id, mime_type, size_bytes, storage_key from ${CLIENT_IMAGES} i where id = any($4::uuid[])`, [orgId, clientId, IMAGE_MIMES, ids]);
  for (const r of rows) {
    if (Number(r.size_bytes) > MAX_PREVIEW_IMAGE_BYTES) { map.set(r.id, { dataUri: null, reason: 'Image is larger than 3 MB, so it is not shown in the preview' }); continue; }
    const f = await ctx.providers.storage.get(r.storage_key);
    map.set(r.id, f ? { dataUri: `data:${r.mime_type};base64,${f.body.toString('base64')}` } : { dataUri: null, reason: 'Image file is missing from storage' });
  }
  return map;
}

async function checkAssets(q: Queryable, orgId: string, clientId: string, d: DesignDoc) {
  const ids = assetIds(d);
  if (!ids.length) return;
  const n = (await one<{ n: number }>(q, `select count(*)::int n from ${CLIENT_IMAGES} i where id = any($4::uuid[])`, [orgId, clientId, IMAGE_MIMES, ids]))!.n;
  if (n !== ids.length) throw invalid('An image in this design is not one of this client’s uploaded images.', { reason: 'asset_unknown' });
}

function validDoc(raw: unknown, kind: Kind): DesignDoc {
  const r = parseDoc(raw);
  if (!r.ok) throw invalid(`The design is not valid: ${r.problems.join(' ')}`, { problems: r.problems });
  if (r.doc.kind !== kind) throw invalid('The design kind cannot change.');
  return r.doc;
}

// ── Lists ───────────────────────────────────────────────────────────────
const LIST_SQL = `
  select d.id, d.kind, d.title, d.template, d.status, d.head_version, d.review_version, d.approved_version, d.updated_at, d.client_id, c.name as client_name, d.engagement_id,
         (select p.id from ops.projects p where p.organization_id=d.organization_id and p.engagement_id=d.engagement_id) as project_id,
         (select count(*)::int from ops.design_feedback f where f.document_id=d.id and f.status='open') as open_feedback,
         (select count(*)::int from ops.design_feedback f where f.document_id=d.id and f.status='open' and f.assignee_membership_id=$2) as assigned_to_me,
         (select count(*)::int from ops.design_feedback f where f.document_id=d.id and f.status='resolved') as resolved_feedback
    from ops.design_documents d join ops.clients c on c.id=d.client_id`;

export async function listDocuments(ctx: Ctx, f: { projectId?: string; status?: string; clientId?: string }) {
  let m = internal(ctx);
  let engagementId: string | null = null;
  let project: { id: string; clientId: string; engagementId: string } | null = null;
  if (f.projectId) {
    const s = await projectScope(ctx.db, ctx, f.projectId);
    m = s.m;
    engagementId = s.p.engagement_id;
    project = { id: s.p.id, clientId: s.p.client_id, engagementId: s.p.engagement_id };
  }
  const scope = clientScope(m, 'd.client_id', 6);
  const rows = await many<Record<string, unknown> & { status: string; open_feedback: number; assigned_to_me: number }>(ctx.db,
    `${LIST_SQL} where d.organization_id=$1 and ($3::uuid is null or d.engagement_id=$3) and ($4::text is null or d.status=$4) and ($5::uuid is null or d.client_id=$5) and ${scope.sql}
     order by d.updated_at desc limit 300`, [m.organizationId, m.id, engagementId, f.status ?? null, f.clientId ?? null, ...scope.params]);
  const all = f.status || f.clientId ? await many<{ status: string; open_feedback: number; assigned_to_me: number }>(ctx.db,
    `${LIST_SQL} where d.organization_id=$1 and ($3::uuid is null or d.engagement_id=$3) and ${clientScope(m, 'd.client_id', 4).sql}`, [m.organizationId, m.id, engagementId, ...scope.params]) : rows;
  const count = (s: string) => all.filter((r) => r.status === s).length;
  return {
    project,
    documents: rows,
    totals: {
      documents: all.length, draft: count('draft'), inReview: count('in_review'), approved: count('approved'),
      openFeedback: all.reduce((s, r) => s + r.open_feedback, 0), assignedToMe: all.reduce((s, r) => s + r.assigned_to_me, 0),
    },
    templates: TEMPLATES,
    canApprove: canApprove(m),
  };
}

/** Onboarding profiles (engagements) a mockup can be made for. */
export async function sources(ctx: Ctx, projectId?: string) {
  const m = internal(ctx);
  if (projectId) {
    const { p } = await projectScope(ctx.db, ctx, projectId);
    return many(ctx.db, `select e.id as engagement_id, e.title, c.id as client_id, c.name as client_name, $3::uuid as project_id,
        exists (select 1 from ops.questionnaire_submissions s where s.organization_id=e.organization_id and s.engagement_id=e.id and s.status='submitted') as has_answers
        from ops.engagements e join ops.clients c on c.id=e.client_id where e.organization_id=$1 and e.id=$2`, [m.organizationId, p.engagement_id, p.id]);
  }
  const scope = clientScope(m, 'e.client_id', 2);
  return many(ctx.db, `select e.id as engagement_id, e.title, c.id as client_id, c.name as client_name,
      (select p.id from ops.projects p where p.organization_id=e.organization_id and p.engagement_id=e.id) as project_id,
      exists (select 1 from ops.questionnaire_submissions s where s.organization_id=e.organization_id and s.engagement_id=e.id and s.status='submitted') as has_answers
      from ops.engagements e join ops.clients c on c.id=e.client_id
     where e.organization_id=$1 and (e.status in ('open','paused') or exists (select 1 from ops.project_activations pa where pa.engagement_id=e.id)) and ${scope.sql}
     order by c.name limit 200`, [m.organizationId, ...scope.params]);
}

// ── Create from a template (deterministic, from the client's answers) ──
export async function createDocument(ctx: Ctx, i: { engagementId: string; kind: Kind; template: string; title?: string | null }) {
  const m0 = internal(ctx);
  const tpl = TEMPLATES[i.kind].find((t) => t.key === i.template);
  if (!tpl) throw invalid('Choose one of the listed templates.');
  return tx(ctx.db, async (c) => {
    const e = await one<{ client_id: string }>(c, `select client_id from ops.engagements where id=$1 and organization_id=$2`, [i.engagementId, m0.organizationId]);
    if (!e) throw notFound('profile');
    const m = await assertClientAccess(ctx, c, e.client_id);
    const inputs = await loadInputs(c, m.organizationId, e.client_id, i.engagementId);
    if (tpl.needsAnswers && !inputs.submissionId) throw conflict('no_onboarding_answers', 'This template is built from the client’s onboarding answers, and none are submitted yet. Complete the onboarding questionnaire first, or start from a blank template.');
    const kindLabel = { website: 'Website mockup', logo: 'Logo and brand kit', social: 'Social profile and posts', ad: 'Ad creatives' }[i.kind];
    const title = (i.title?.trim() || `${kindLabel}: ${inputs.businessName}`).slice(0, 160);
    const doc = validDoc(buildDoc(i.kind, i.template, inputs, title), i.kind);
    const d = (await one<{ id: string }>(c, `insert into ops.design_documents (organization_id, client_id, engagement_id, kind, title, template, head_version, created_by) values ($1,$2,$3,$4,$5,$6,1,$7) returning id`,
      [m.organizationId, e.client_id, i.engagementId, i.kind, title, i.template, m.id]))!;
    await c.query(`insert into ops.design_versions (organization_id, client_id, document_id, version, doc, content_hash, source, note, created_by) values ($1,$2,$3,1,$4,$5,$6,$7,$8)`,
      [m.organizationId, e.client_id, d.id, JSON.stringify(doc), contentHash(doc), i.template === 'blank' ? 'blank' : 'template', `Created from the "${tpl.label}" template`, m.id]);
    await audit(c, ctx, { action: 'design.create', subjectType: 'design_document', subjectId: d.id, outcome: 'succeeded', version: 1, scope: { client_id: e.client_id }, metadata: { kind: i.kind, template: i.template } });
    return { id: d.id, version: 1, missing: inputs.missing };
  });
}

// ── Read ────────────────────────────────────────────────────────────────
export async function getDocument(ctx: Ctx, id: string) {
  const { d, m } = await docFor(ctx.db, ctx, id);
  const [head, versions, feedback, images, members, client, projectId] = await Promise.all([
    one<{ doc: DesignDoc }>(ctx.db, `select doc from ops.design_versions where organization_id=$1 and document_id=$2 and version=$3`, [m.organizationId, id, d.head_version]),
    many(ctx.db, `select v.version, v.source, v.restored_from, v.note, v.content_hash, v.created_at, coalesce(mm.display_name, mm.email) as created_by_name
                    from ops.design_versions v left join ops.memberships mm on mm.id=v.created_by where v.organization_id=$1 and v.document_id=$2 order by v.version desc`, [m.organizationId, id]),
    many(ctx.db, `select f.id, f.version, f.element_id, f.element_label, f.body, f.status, f.assignee_membership_id, coalesce(a.display_name, a.email) as assignee_name, f.resolution, f.resolved_at, f.task_id, f.row_version, f.created_at,
                         coalesce(cb.display_name, cb.email) as created_by_name, (select t.status from ops.tasks t where t.id=f.task_id) as task_status
                    from ops.design_feedback f left join ops.memberships a on a.id=f.assignee_membership_id left join ops.memberships cb on cb.id=f.created_by
                   where f.organization_id=$1 and f.document_id=$2 order by (f.status='open') desc, f.created_at desc`, [m.organizationId, id]),
    clientImages(ctx.db, m.organizationId, d.client_id),
    assignable(ctx.db, m.organizationId, d.client_id),
    one<{ name: string }>(ctx.db, `select name from ops.clients where id=$1`, [d.client_id]),
    projectOf(ctx.db, m.organizationId, d.engagement_id),
  ]);
  const who = async (mid: string | null) => (mid ? (await one<{ n: string }>(ctx.db, `select coalesce(display_name, email) n from ops.memberships where id=$1`, [mid]))?.n ?? null : null);
  return {
    document: { id: d.id, kind: d.kind, title: d.title, template: d.template, status: d.status, headVersion: d.head_version, reviewVersion: d.review_version,
      approvedVersion: d.approved_version, approvedAt: d.approved_at, approvedBy: await who(d.approved_by), submittedAt: d.submitted_at, submittedBy: await who(d.submitted_by),
      clientId: d.client_id, clientName: client?.name ?? '', engagementId: d.engagement_id, projectId, updatedAt: d.updated_at },
    doc: head?.doc ?? null,
    versions,
    feedback,
    assets: images.map((f) => ({ id: f.id, filename: f.filename, questionKey: f.question_key, source: f.source, note: f.note, uploadedBy: f.uploaded_by_name, createdAt: f.created_at,
      mime: f.mime_type, size: Number(f.size_bytes), previewable: Number(f.size_bytes) <= MAX_PREVIEW_IMAGE_BYTES })),
    upload: { mimes: DESIGN_ASSET_MIMES, maxBytes: MAX_UPLOAD_BYTES },
    members,
    canApprove: canApprove(m),
    canRequestAiRevision: canApprove(m) && Boolean(projectId),
    aiRevisionNote: projectId ? null : 'AI revision tasks need a Studio project; this client is not activated yet. Edit manually instead.',
  };
}

async function assignable(q: Queryable, orgId: string, clientId: string) {
  return many<{ id: string; name: string; role: string }>(q,
    `select mm.id, coalesce(mm.display_name, mm.email) as name, mm.role from ops.memberships mm
      where mm.organization_id=$1 and mm.status='active' and mm.role in ('owner','manager','staff')
        and (mm.role <> 'staff' or exists (select 1 from ops.client_access ca where ca.organization_id=$1 and ca.client_id=$2 and ca.membership_id=mm.id and ca.revoked_at is null)
             or exists (select 1 from ops.clients cx where cx.id=$2 and cx.owner_membership_id=mm.id))
      order by name`, [orgId, clientId]);
}

export async function getVersion(ctx: Ctx, id: string, version: number) {
  const { m } = await docFor(ctx.db, ctx, id);
  const v = await one<{ doc: DesignDoc; version: number; created_at: Date; source: string; note: string | null }>(ctx.db,
    `select doc, version, created_at, source, note from ops.design_versions where organization_id=$1 and document_id=$2 and version=$3`, [m.organizationId, id, version]);
  if (!v) throw notFound('version');
  return v;
}

// ── Render (deterministic, no model) ────────────────────────────────────
export async function renderWorking(ctx: Ctx, id: string, raw: unknown, part: string | null) {
  const { d, m } = await docFor(ctx.db, ctx, id);
  const doc = validDoc(raw, d.kind);
  await checkAssets(ctx.db, m.organizationId, d.client_id, doc);
  return { html: renderDoc(doc, await assetsFor(ctx, ctx.db, m.organizationId, d.client_id, assetIds(doc)), part) };
}

export async function renderVersion(ctx: Ctx, id: string, version: number, part: string | null) {
  const { d, m } = await docFor(ctx.db, ctx, id);
  const v = await one<{ doc: DesignDoc }>(ctx.db, `select doc from ops.design_versions where organization_id=$1 and document_id=$2 and version=$3`, [m.organizationId, id, version]);
  if (!v) throw notFound('version');
  return { html: renderDoc(v.doc, await assetsFor(ctx, ctx.db, m.organizationId, d.client_id, assetIds(v.doc)), part) };
}

export async function renderReferenceImage(ctx: Ctx, id: string, fileId: string) {
  const { d, m } = await docFor(ctx.db, ctx, id);
  const f = await one<{ filename: string }>(ctx.db, `select filename from ${CLIENT_IMAGES} i where id=$4`, [m.organizationId, d.client_id, IMAGE_MIMES, fileId]);
  if (!f) throw notFound('reference image');
  const a = (await assetsFor(ctx, ctx.db, m.organizationId, d.client_id, [fileId])).get(fileId);
  return { html: renderReference(f.filename, a?.dataUri ?? null, a?.reason ?? 'Image not available') };
}

// ── Save / restore (immutable versions) ─────────────────────────────────
async function writeVersion(c: Tx, ctx: Ctx, d: DocRow, m: MembershipRef, doc: DesignDoc, source: 'manual' | 'restore', note: string | null, restoredFrom: number | null) {
  const n = d.head_version + 1;
  const hash = contentHash(doc);
  await c.query(`insert into ops.design_versions (organization_id, client_id, document_id, version, doc, content_hash, source, restored_from, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [d.organization_id, d.client_id, d.id, n, JSON.stringify(doc), hash, source, restoredFrom, note, m.id]);
  // A new version leaves review / approval: the approval was for an older version.
  const wasPinned = d.status !== 'draft';
  await c.query(`update ops.design_documents set head_version=$2, title=$3, status='draft', review_version=null, submitted_by=null, submitted_at=null,
                   approved_version=null, approved_by=null, approved_at=null, updated_at=now() where id=$1`, [d.id, n, doc.title.slice(0, 160)]);
  if (wasPinned) await audit(c, ctx, { action: 'design.review_reset', subjectType: 'design_document', subjectId: d.id, outcome: 'succeeded', version: n, metadata: { from_status: d.status, reason: 'new version saved' } });
  return { version: n, contentHash: hash, status: 'draft' as const };
}

export async function saveVersion(ctx: Ctx, id: string, i: { expectedVersion: number; doc: unknown; note?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { d, m } = await docFor(c, ctx, id, true);
    if (d.head_version !== i.expectedVersion) throw conflict('version_conflict', `Someone saved version ${d.head_version} while you were editing. Reload to see it; your unsaved changes stay in this window.`, { headVersion: d.head_version });
    const doc = validDoc(i.doc, d.kind);
    await checkAssets(c, m.organizationId, d.client_id, doc);
    const head = (await one<{ content_hash: string }>(c, `select content_hash from ops.design_versions where document_id=$1 and version=$2`, [id, d.head_version]))!;
    if (head.content_hash === contentHash(doc)) return { version: d.head_version, unchanged: true, status: d.status };
    const r = await writeVersion(c, ctx, d, m, doc, 'manual', i.note?.trim() || null, null);
    await audit(c, ctx, { action: 'design.save', subjectType: 'design_document', subjectId: id, outcome: 'succeeded', version: r.version, scope: { client_id: d.client_id } });
    return { ...r, unchanged: false };
  });
}

export async function restoreVersion(ctx: Ctx, id: string, i: { expectedVersion: number; fromVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { d, m } = await docFor(c, ctx, id, true);
    if (d.head_version !== i.expectedVersion) throw conflict('version_conflict', `The design changed (now version ${d.head_version}). Reload and try again.`, { headVersion: d.head_version });
    const old = await one<{ doc: DesignDoc }>(c, `select doc from ops.design_versions where organization_id=$1 and document_id=$2 and version=$3`, [m.organizationId, id, i.fromVersion]);
    if (!old) throw notFound('version');
    if (i.fromVersion === d.head_version) throw conflict('already_current', 'That version is already the current one.');
    const doc = validDoc(old.doc, d.kind);
    const r = await writeVersion(c, ctx, d, m, doc, 'restore', `Restored from version ${i.fromVersion}`, i.fromVersion);
    await audit(c, ctx, { action: 'design.restore', subjectType: 'design_document', subjectId: id, outcome: 'succeeded', version: r.version, scope: { client_id: d.client_id }, metadata: { from_version: i.fromVersion } });
    return r;
  });
}

// ── Internal review and approval (no sending) ──────────────────────────
export async function submitForReview(ctx: Ctx, id: string, i: { expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { d, m } = await docFor(c, ctx, id, true);
    if (d.head_version !== i.expectedVersion) throw conflict('version_conflict', `Save or reload first: the current version is ${d.head_version}.`, { headVersion: d.head_version });
    if (d.status !== 'draft') throw conflict('bad_state', d.status === 'in_review' ? 'This version is already in review.' : 'This version is already approved.');
    await c.query(`update ops.design_documents set status='in_review', review_version=$2, submitted_by=$3, submitted_at=now(), updated_at=now() where id=$1`, [id, d.head_version, m.id]);
    await audit(c, ctx, { action: 'design.submit_review', subjectType: 'design_document', subjectId: id, outcome: 'succeeded', version: d.head_version, scope: { client_id: d.client_id } });
    return { status: 'in_review', version: d.head_version };
  });
}

/** Owner or manager: approve the version in review as "ready to send to the
 *  client" (nothing is sent), or return it to draft with a reason. */
export async function decide(ctx: Ctx, id: string, i: { expectedVersion: number; approve: boolean; reason?: string | null }) {
  const m0 = internal(ctx);
  if (!canApprove(m0)) {
    await audit(ctx.db, ctx, { action: i.approve ? 'design.approve' : 'design.request_changes', subjectType: 'design_document', subjectId: id, outcome: 'denied', metadata: { reason: 'role', role: m0.role } });
    throw denied('Only the owner or a manager can approve a design.', 'approver_only');
  }
  return tx(ctx.db, async (c) => {
    const { d, m } = await docFor(c, ctx, id, true);
    if (d.status !== 'in_review') throw conflict('bad_state', 'Submit the design for review first.');
    if (d.review_version !== i.expectedVersion || d.head_version !== i.expectedVersion) throw conflict('version_conflict', `The version in review is ${d.review_version}; reload before deciding.`, { headVersion: d.head_version });
    if (i.approve) {
      const open = (await one<{ n: number }>(c, `select count(*)::int n from ops.design_feedback where document_id=$1 and status='open'`, [id]))!.n;
      if (open) throw conflict('open_feedback', `Resolve the ${open} open revision${open === 1 ? '' : 's'} before approving.`, { open });
      await c.query(`update ops.design_documents set status='approved', approved_version=$2, approved_by=$3, approved_at=now(), updated_at=now() where id=$1`, [id, d.head_version, m.id]);
    } else {
      if (!i.reason?.trim()) throw invalid('Say what needs to change.');
      await c.query(`update ops.design_documents set status='draft', review_version=null, submitted_by=null, submitted_at=null, updated_at=now() where id=$1`, [id]);
    }
    await audit(c, ctx, { action: i.approve ? 'design.approve' : 'design.request_changes', subjectType: 'design_document', subjectId: id, outcome: 'succeeded', version: d.head_version,
      scope: { client_id: d.client_id }, metadata: { reason: i.reason?.trim() || null, sent: false } });
    return { status: i.approve ? 'approved' : 'draft', version: d.head_version };
  });
}

// ── Targeted feedback and the revision queue ────────────────────────────
async function checkAssignee(q: Queryable, orgId: string, clientId: string, assigneeId: string | null | undefined) {
  if (!assigneeId) return;
  const ok = (await assignable(q, orgId, clientId)).some((x) => x.id === assigneeId);
  if (!ok) throw invalid('That person cannot work on this client.', { reason: 'assignee' });
}

export async function addFeedback(ctx: Ctx, id: string, i: { version: number; elementId: string; body: string; assigneeId?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { d, m } = await docFor(c, ctx, id, true);
    const v = await one<{ doc: DesignDoc }>(c, `select doc from ops.design_versions where organization_id=$1 and document_id=$2 and version=$3`, [m.organizationId, id, i.version]);
    if (!v) throw notFound('version');
    const label = labelOf(v.doc, i.elementId);
    if (!label) throw invalid('That element is not in this version of the design.', { reason: 'element' });
    await checkAssignee(c, m.organizationId, d.client_id, i.assigneeId);
    const f = (await one<{ id: string }>(c, `insert into ops.design_feedback (organization_id, client_id, document_id, version, element_id, element_label, body, assignee_membership_id, created_by)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [m.organizationId, d.client_id, id, i.version, i.elementId, label, i.body.trim(), i.assigneeId ?? null, m.id]))!;
    await c.query(`update ops.design_documents set updated_at=now() where id=$1`, [id]);
    await audit(c, ctx, { action: 'design.feedback_add', subjectType: 'design_feedback', subjectId: f.id, outcome: 'succeeded', scope: { client_id: d.client_id, document_id: id } });
    return { id: f.id, elementLabel: label };
  });
}

export async function updateFeedback(ctx: Ctx, feedbackId: string, i: { expectedRowVersion: number; status?: 'open' | 'resolved'; assigneeId?: string | null; resolution?: string | null }) {
  return tx(ctx.db, async (c) => {
    const m0 = internal(ctx);
    const f = await one<{ id: string; document_id: string; client_id: string; status: string; row_version: number; assignee_membership_id: string | null }>(c,
      `select * from ops.design_feedback where id=$1 and organization_id=$2 for update`, [feedbackId, m0.organizationId]);
    if (!f) throw notFound('feedback');
    const m = await assertClientAccess(ctx, c, f.client_id);
    if (f.row_version !== i.expectedRowVersion) throw conflict('version_conflict', 'This revision changed while you were looking at it. Reload and try again.');
    if (i.assigneeId !== undefined) await checkAssignee(c, m.organizationId, f.client_id, i.assigneeId);
    const status = i.status ?? f.status;
    const resolving = status === 'resolved' && f.status !== 'resolved';
    const reopening = status === 'open' && f.status === 'resolved';
    await c.query(`update ops.design_feedback set status=$2, assignee_membership_id=$3,
                     resolution=case when $4 then $5 when $6 then null else resolution end,
                     resolved_by=case when $4 then $7::uuid when $6 then null else resolved_by end,
                     resolved_at=case when $4 then now() when $6 then null else resolved_at end,
                     row_version=row_version+1, updated_at=now() where id=$1`,
      [feedbackId, status, i.assigneeId !== undefined ? i.assigneeId : f.assignee_membership_id, resolving, i.resolution?.trim() || null, reopening, m.id]);
    await c.query(`update ops.design_documents set updated_at=now() where id=$1`, [f.document_id]);
    await audit(c, ctx, { action: resolving ? 'design.feedback_resolve' : reopening ? 'design.feedback_reopen' : 'design.feedback_assign', subjectType: 'design_feedback', subjectId: feedbackId, outcome: 'succeeded',
      scope: { client_id: f.client_id, document_id: f.document_id } });
    return { ok: true, status };
  });
}

/** Owner / manager: turns one feedback item into a design revision task on
 *  the shared queue (ops.tasks). The task carries ONLY the targeted
 *  element and the comment (relevant context). Nothing runs here: an agent
 *  works on it only when someone runs it through the Task Desk agent gate
 *  (certification, budget, flags), and its output is a draft for review
 *  that a person applies in the editor. Idempotent per feedback item. */
export async function createAiRevisionTask(ctx: Ctx, feedbackId: string) {
  const m0 = internal(ctx);
  if (!canApprove(m0)) throw denied('Only the owner or a manager can queue an AI revision.', 'approver_only');
  return tx(ctx.db, async (c) => {
    const f = await one<{ id: string; document_id: string; client_id: string; version: number; element_id: string; element_label: string; body: string; status: string; task_id: string | null }>(c,
      `select * from ops.design_feedback where id=$1 and organization_id=$2 for update`, [feedbackId, m0.organizationId]);
    if (!f) throw notFound('feedback');
    const m = await assertClientAccess(ctx, c, f.client_id);
    if (f.task_id) return { taskId: f.task_id, replayed: true };
    if (f.status !== 'open') throw conflict('bad_state', 'This revision is already resolved.');
    const d = (await one<{ engagement_id: string; title: string }>(c, `select engagement_id, title from ops.design_documents where id=$1`, [f.document_id]))!;
    const projectId = await projectOf(c, m.organizationId, d.engagement_id);
    if (!projectId) throw conflict('no_project', 'AI revision tasks need a Studio project; this client is not activated yet. Edit manually instead.');
    const v = (await one<{ doc: DesignDoc }>(c, `select doc from ops.design_versions where document_id=$1 and version=$2`, [f.document_id, f.version]))!;
    const element = findElement(v.doc, f.element_id);
    const description = [
      `Design revision for "${d.title}" (version ${f.version}). Change only the element below; a person reviews and applies the result in the Design Studio editor.`,
      `Element: ${f.element_label} (id ${f.element_id})`,
      `Feedback: ${f.body}`,
      `Current element source (JSON): ${JSON.stringify(element).slice(0, 4000)}`,
    ].join('\n');
    const t = (await one<{ id: string }>(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, department, created_by)
                 values ($1,$2,$3,$4,$5,'revision',$6,'design',$7) returning id`, [m.organizationId, f.client_id, projectId, `Design revision: ${f.element_label}`.slice(0, 200), description, f.id, m.id]))!;
    await c.query(`update ops.design_feedback set task_id=$2, row_version=row_version+1, updated_at=now() where id=$1`, [f.id, t.id]);
    await audit(c, ctx, { action: 'design.ai_revision_task', subjectType: 'design_feedback', subjectId: f.id, outcome: 'succeeded', scope: { client_id: f.client_id, task_id: t.id } });
    return { taskId: t.id, projectId, replayed: false };
  });
}

function findElement(d: DesignDoc, elementId: string): unknown {
  if (d.kind === 'website') {
    for (const p of d.pages) for (const s of p.sections) {
      if (s.id === elementId) return { ...s, elements: s.elements.map((e) => e.id) };
      const e = s.elements.find((x) => x.id === elementId);
      if (e) return e;
    }
    return null;
  }
  for (const f of d.frames) {
    if (f.id === elementId) return { ...f, layers: f.layers.map((l) => l.id) };
    const l = f.layers.find((x) => x.id === elementId);
    if (l) return l;
  }
  return null;
}
