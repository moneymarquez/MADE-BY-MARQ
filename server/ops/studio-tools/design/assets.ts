import type { Ctx } from '../../context';
import { one, tx } from '../../db';
import { assertClientAccess, internal } from '../../authz';
import { audit } from '../../audit';
import { invalid, notFound, unavailable } from '../../errors';
import { decodeUpload, safeFilename, type UploadMime } from '../../questionnaires';

// Design Studio direct image upload (run 2 WS-L; closes the WS-D gap
// "designers cannot upload images"). The SAME checks as the questionnaire
// uploads (questionnaires.decodeUpload): an allowed declared type, 1 byte to
// 5 MB, and the file's own first bytes must match the declared type, so a
// renamed non-image is refused whatever the browser says. Images only:
// a PDF cannot be placed in a design. Private storage through the
// StorageProvider; downloaded only through an authorized route. Scope: the
// design's client (assertClientAccess: another org or an ungranted client
// is 404). Every upload and download is audited.

export const DESIGN_ASSET_MIMES: readonly UploadMime[] = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_ASSETS_PER_CLIENT = 200;
const TYPE_MESSAGE = 'Upload a PNG, JPEG or WebP image. The file’s content must match its type.';

export async function uploadAsset(ctx: Ctx, documentId: string, f: { filename: string; mime: string; base64: string; note?: string | null }) {
  const m0 = internal(ctx);
  return tx(ctx.db, async (c) => {
    const d = await one<{ id: string; client_id: string; engagement_id: string }>(c,
      `select id, client_id, engagement_id from ops.design_documents where id=$1 and organization_id=$2`, [documentId, m0.organizationId]);
    if (!d) throw notFound('design');
    const m = await assertClientAccess(ctx, c, d.client_id);
    let body: Buffer;
    try {
      body = decodeUpload(f, DESIGN_ASSET_MIMES, TYPE_MESSAGE);
    } catch (e) {
      // Refusals are audited too (a renamed file is worth seeing later).
      await audit(ctx.db, ctx, { action: 'design.asset_upload', subjectType: 'design_document', subjectId: d.id, outcome: 'denied',
        scope: { client_id: d.client_id }, metadata: { reason: (e as { details?: { reason?: string } }).details?.reason ?? 'invalid', declared_mime: f.mime.slice(0, 100) } });
      throw e;
    }
    // Serialize per client so the cap holds under concurrent uploads.
    await c.query(`select pg_advisory_xact_lock(hashtext('design_assets:' || $1::text))`, [d.client_id]);
    const count = (await one<{ n: number }>(c, `select count(*)::int n from ops.design_assets where organization_id=$1 and client_id=$2`, [m.organizationId, d.client_id]))!.n;
    if (count >= MAX_ASSETS_PER_CLIENT) throw invalid(`This client already has the most design images it can hold (${MAX_ASSETS_PER_CLIENT}).`, { reason: 'too_many' });
    const projectId = (await one<{ id: string }>(c, `select id from ops.projects where organization_id=$1 and engagement_id=$2`, [m.organizationId, d.engagement_id]))?.id ?? null;
    const id = (await one<{ id: string }>(c, `select gen_random_uuid() as id`))!.id;
    const key = `orgs/${m.organizationId}/clients/${d.client_id}/design-assets/${id}`;
    const stored = await ctx.providers.storage.put(key, body, f.mime);
    const filename = safeFilename(f.filename);
    const note = f.note?.trim() || null;
    await c.query(`insert into ops.design_assets (id, organization_id, client_id, engagement_id, project_id, filename, mime_type, size_bytes, sha256, storage_key, note, uploaded_by)
                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, m.organizationId, d.client_id, d.engagement_id, projectId, filename, f.mime, body.length, stored.sha256, key, note, m.id]);
    await audit(c, ctx, { action: 'design.asset_upload', subjectType: 'design_asset', subjectId: id, outcome: 'succeeded',
      scope: { client_id: d.client_id, document_id: d.id }, metadata: { mime: f.mime, size: body.length, project_id: projectId } });
    return { id, filename, mime: f.mime, size: body.length, src: `asset:${id}` };
  });
}

/** A designer-uploaded image, for an internal member who can see the client. */
export async function downloadAsset(ctx: Ctx, assetId: string) {
  const m = internal(ctx);
  const f = await one<{ id: string; client_id: string; storage_key: string; mime_type: string; filename: string }>(ctx.db,
    `select id, client_id, storage_key, mime_type, filename from ops.design_assets where id=$1 and organization_id=$2`, [assetId, m.organizationId]);
  if (!f) throw notFound('image');
  await assertClientAccess(ctx, ctx.db, f.client_id);
  const obj = await ctx.providers.storage.get(f.storage_key);
  if (!obj) throw unavailable('storage_unavailable', 'The image is missing from storage or storage is unavailable. Try again shortly.');
  await audit(ctx.db, ctx, { action: 'design.asset_download', subjectType: 'design_asset', subjectId: f.id, outcome: 'succeeded', scope: { client_id: f.client_id } });
  return { body: obj.body, mime: f.mime_type, filename: f.filename };
}
