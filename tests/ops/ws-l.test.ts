import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { deflateSync } from 'node:zlib';
import { NOT_CONNECTED } from '../../server/ops/studio-tools/backend/development';

// Run 2 WS-L: two Studio gaps.
//  1. Design Studio direct image upload: the same content sniffing, type and
//     size limits as the questionnaire uploads; private storage; scoped to
//     the design's client (404 across orgs / ungranted clients); audited;
//     downloadable only through the authorized route; usable as `asset:<id>`.
//  2. Backend Studio "Client development" view: files, agent runs and the
//     repository from records only (empty and populated states); recording
//     the repository is owner / manager only, https only, audited.

type R = { status: number; body: any };

/** A real (tiny) PNG of one color (same helper as ws-d-design.test.ts). */
function png(rgb: [number, number, number], size = 4): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('WS-L Studio gaps', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, staff2: Session, other: Session;
  let projectId: string, clientId: string, engagementId: string, docId: string;
  let emptyProjectId: string;
  let otherDocId: string;

  const audits = async (action: string, outcome = 'succeeded') => (await h.db.query(`select subject_id, scope, metadata from ops.audit_events where action=$1 and outcome=$2 order by occurred_at`, [action, outcome])).rows;
  const project = async (s: Session, name: string, orgId: string, by: string) => {
    const lead = ok(await s.post('/api/leads', { businessName: name, contactName: 'Pat', contactEmail: `pat@${name.replace(/\s/g, '').toLowerCase()}.example` }), 'lead');
    const conv = ok(await s.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [orgId, conv.clientId, conv.engagementId, name, by])).rows[0].id as string;
    return { pid, clientId: conv.clientId as string, engagementId: conv.engagementId as string };
  };
  const upload = (s: Session, doc: string, filename: string, mime: string, body: Buffer, note: string | null = null) =>
    s.post(`/api/studio-tools/design/documents/${doc}/assets`, { filename, mime, base64: body.toString('base64'), note });
  const download = (s: Session, id: string) => h.app.inject({ method: 'GET', url: `/api/studio-tools/design/assets/${id}`, headers: { cookie: s.cookie, origin: h.cfg.publicOrigin } });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wsl.test', 'owner');
    manager = await h.user('manager@wsl.test', 'manager');
    staff = await h.user('staff@wsl.test', 'staff');
    staff2 = await h.user('staff2@wsl.test', 'staff');
    other = await h.user('owner@other-wsl.test', 'owner', { orgId: h.org2Id });
    const p = await project(manager, 'Harbor Dental', h.orgId, owner.membershipId);
    ({ pid: projectId, clientId, engagementId } = p);
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);
    docId = ok(await manager.post('/api/studio-tools/design/documents', { engagementId, kind: 'website', template: 'blank' }), 'doc').id;
    const e = await project(manager, 'Empty Co', h.orgId, owner.membershipId);
    emptyProjectId = e.pid;
    otherDocId = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: e.engagementId, kind: 'social', template: 'blank' }), 'doc2').id;
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  let assetId: string;
  it('uploads a real image; refuses a renamed non-image, wrong types and bad sizes (same checks as questionnaire uploads)', async () => {
    const image = png([15, 118, 110], 8);
    const r = ok(await upload(staff, docId, '../Hero photo.png', 'image/png', image, 'Shop front'), 'upload');
    assetId = r.id;
    expect(r).toMatchObject({ filename: 'Hero-photo.png', mime: 'image/png', size: image.length, src: `asset:${r.id}` });
    const row = (await h.db.query(`select client_id, engagement_id, project_id, storage_key, uploaded_by, note from ops.design_assets where id=$1`, [r.id])).rows[0];
    expect(row).toMatchObject({ client_id: clientId, engagement_id: engagementId, project_id: projectId, uploaded_by: staff.membershipId, note: 'Shop front' });
    expect(row.storage_key).toMatch(new RegExp(`^orgs/${h.orgId}/clients/${clientId}/design-assets/`));
    expect((await h.providers.storage.get(row.storage_key))!.body.equals(image)).toBe(true);
    expect((await audits('design.asset_upload')).map((a) => a.subject_id)).toEqual([r.id]);

    // A text file renamed to .png with the browser's image/png type is refused by its content.
    const renamed = await upload(staff, docId, 'not-really.png', 'image/png', Buffer.from('hello, I am a text file'));
    expect(renamed.status).toBe(400);
    expect(renamed.body.details.reason).toBe('content_mismatch');
    // A PNG declared as JPEG is refused too.
    expect((await upload(staff, docId, 'x.jpg', 'image/jpeg', image)).body.details.reason).toBe('content_mismatch');
    // PDFs are fine for questionnaires but cannot be placed in a design.
    expect((await upload(staff, docId, 'brief.pdf', 'application/pdf', Buffer.from('%PDF-1.4 test'))).body.details.reason).toBe('mime');
    expect((await upload(staff, docId, 'x.svg', 'image/svg+xml', Buffer.from('<svg/>'))).body.details.reason).toBe('mime');
    expect((await upload(staff, docId, 'big.png', 'image/png', Buffer.concat([image, Buffer.alloc(5_000_001 - image.length)]))).body.details.reason).toBe('size');
    const denied = await audits('design.asset_upload', 'denied');
    expect(denied.map((a) => a.metadata.reason)).toEqual(['content_mismatch', 'content_mismatch', 'mime', 'mime', 'size']);
    expect(Number((await h.db.query(`select count(*) n from ops.design_assets`)).rows[0].n)).toBe(1);
  });

  it('scopes uploads and downloads to the client: other org and ungranted staff get 404; clients are refused', async () => {
    expect((await upload(staff2, docId, 'a.png', 'image/png', png([1, 2, 3]))).status).toBe(404);
    expect((await upload(other, docId, 'a.png', 'image/png', png([1, 2, 3]))).status).toBe(404);
    expect((await download(staff2, assetId)).statusCode).toBe(404);
    expect((await download(other, assetId)).statusCode).toBe(404);
    const clientUser = await h.user('client@wsl.test', 'client', { clientId });
    expect((await download(clientUser, assetId)).statusCode).toBe(403);
    const d = await download(staff, assetId);
    expect(d.statusCode).toBe(200);
    expect(d.headers['content-type']).toBe('image/png');
    expect(String(d.headers['content-disposition'])).toContain('attachment; filename="Hero-photo.png"');
    expect(d.headers['cache-control']).toBe('private, no-store');
    expect(d.headers['x-content-type-options']).toBe('nosniff');
    expect(d.rawPayload.subarray(0, 8).equals(png([0, 0, 0]).subarray(0, 8))).toBe(true);
    expect((await audits('design.asset_download')).map((a) => a.subject_id)).toEqual([assetId]);
  });

  it('an uploaded image is selectable in the editor and renders; it cannot be placed in another client’s design', async () => {
    const d = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    const a = d.assets.find((x: any) => x.id === assetId);
    expect(a).toMatchObject({ source: 'design', filename: 'Hero-photo.png', previewable: true, note: 'Shop front', uploadedBy: 'staff' });
    expect(d.upload).toEqual({ mimes: ['image/png', 'image/jpeg', 'image/webp'], maxBytes: 5_000_000 });
    const doc = structuredClone(d.doc);
    doc.pages[0].sections.at(-1).elements.push({ id: 'shopfront', type: 'image', src: `asset:${assetId}`, alt: 'Shop front', style: {} });
    const w = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/render`, { doc }));
    expect(w.html).toContain('data:image/png;base64,');
    expect(ok(await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 1, doc })).version).toBe(2);
    expect(ok(await staff.get(`/api/studio-tools/design/documents/${docId}/references/${assetId}/render`)).html).toContain('data:image/png;base64,');
    // The other client's design does not list it and refuses it.
    const o = ok(await manager.get(`/api/studio-tools/design/documents/${otherDocId}`));
    expect(o.assets.map((x: any) => x.id)).not.toContain(assetId);
    const od = structuredClone(o.doc);
    od.frames[0].layers.push({ id: 'foreign', type: 'image', name: 'Foreign', x: 0, y: 0, w: 10, h: 10, src: `asset:${assetId}`, alt: '', fit: 'cover' });
    const bad = await manager.post(`/api/studio-tools/design/documents/${otherDocId}/versions`, { expectedVersion: 1, doc: od });
    expect(bad.status).toBe(400);
    expect(bad.body.details.reason).toBe('asset_unknown');
    expect((await manager.get(`/api/studio-tools/design/documents/${otherDocId}/references/${assetId}/render`)).status).toBe(404);
  });

  it('Client development: empty state says what is missing and why', async () => {
    const v = ok(await manager.get(`/api/studio-tools/backend/projects/${emptyProjectId}/development`));
    expect(v.repository).toMatchObject({ url: null, message: NOT_CONNECTED, canRecord: true });
    expect(v.repository.message).toBe('No repository connected — connect GitHub in Connectors (OT-CONN-01)');
    expect(v.repository.connector.status).toBe('not_registered');
    expect(v.files).toEqual({ artifacts: [], designAssets: [], questionnaireFiles: [] });
    expect(v.agentActivity.runs).toEqual([]);
    expect(v.agentActivity.total).toEqual({ runs: 0, costMinor: 0 });
    expect((await staff2.get(`/api/studio-tools/backend/projects/${emptyProjectId}/development`)).status).toBe(404);
    expect((await other.get(`/api/studio-tools/backend/projects/${projectId}/development`)).status).toBe(404);
    expect(ok(await staff.get(`/api/studio-tools/backend/projects/${projectId}/development`)).repository.canRecord).toBe(false);
  });

  it('records the repository (owner / manager only, public https only, audited) and clears it', async () => {
    const url = `/api/studio-tools/backend/projects/${projectId}/repository`;
    const s = await staff.put(url, { url: 'https://github.com/harbor/site' });
    expect(s.status).toBe(403);
    expect((await audits('backend.repository.record', 'denied')).map((a) => a.metadata.role)).toEqual(['staff']);
    expect((await manager.put(url, { url: 'http://github.com/harbor/site' })).status).toBe(400);
    expect((await manager.put(url, { url: 'https://user:token@github.com/harbor/site' })).body.details.reason).toBe('url');
    expect((await manager.put(url, { url: 'https://github.com/harbor/site?token=abc' })).body.details.reason).toBe('url');
    expect((await manager.put(url, { url: 'https://localhost/harbor' })).body.details.reason).toBe('url');
    expect((await other.put(url, { url: 'https://github.com/harbor/site' })).status).toBe(404);
    expect(ok(await manager.put(url, { url: 'https://github.com/harbor/site/' }))).toEqual({ url: 'https://github.com/harbor/site', unchanged: false });
    expect(ok(await manager.put(url, { url: 'https://github.com/harbor/site' })).unchanged).toBe(true);
    const rec = await audits('backend.repository.record');
    expect(rec).toHaveLength(1);
    expect(rec[0].metadata).toEqual({ from: null, to: 'https://github.com/harbor/site' });
    const v = ok(await staff.get(`/api/studio-tools/backend/projects/${projectId}/development`));
    expect(v.repository).toMatchObject({ url: 'https://github.com/harbor/site', message: null, recordedBy: 'manager' });
    ok(await owner.put(url, { url: null }));
    expect((await audits('backend.repository.clear')).map((a) => a.metadata)).toEqual([{ from: 'https://github.com/harbor/site', to: null }]);
    expect(ok(await staff.get(`/api/studio-tools/backend/projects/${projectId}/development`)).repository.message).toBe(NOT_CONNECTED);
    ok(await owner.put(url, { url: 'https://github.com/harbor/site' }));
  });

  it('Client development: populated from real records (deliverables, design images, agent runs, connector record)', async () => {
    const art = (await h.db.query(`insert into ops.artifacts (organization_id, client_id, project_id, title, kind) values ($1,$2,$3,'Booking page build notes','deliverable') returning id`, [h.orgId, clientId, projectId])).rows[0].id;
    for (const [v, status] of [[1, 'superseded'], [2, 'in_review']] as const) {
      await h.db.query(`insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, status, storage_key, content_hash, byte_size, mime_type, created_by, created_by_kind) values ($1,$2,$3,$4,$5,'k','h',2048,'text/markdown',$6,'user')`,
        [h.orgId, clientId, art, v, status, manager.membershipId]);
    }
    const agent = (await h.db.query(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
       select $1, f.id, 'Backend builder', 'active', 'fixture', 1000, $2 from ops.role_folders f where f.organization_id=$1 order by f.role_key limit 1 returning id`, [h.orgId, owner.membershipId])).rows[0].id;
    const task = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'Wire the booking form','manual',$4) returning id`, [h.orgId, clientId, projectId, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, task_id, capability, model, prompt_version, status, stage, cost_minor, started_at, finished_at, idempotency_key)
       values ($1,$2,$3,$4,'draft_task_output','fixture','v1','proposed','awaiting_review',40, now() - interval '3 seconds', now(), $5)`, [h.orgId, agent, projectId, task, key()]);
    await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, capability, model, prompt_version, status, refusal_reason, idempotency_key)
       values ($1,$2,$3,'draft_task_output','fixture','v1','refused','Budget cap reached',$4)`, [h.orgId, agent, projectId, key()]);
    // A run on another project is not shown here.
    await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, capability, model, prompt_version, status, cost_minor, idempotency_key) values ($1,$2,$3,'x','fixture','v1','completed',999,$4)`, [h.orgId, agent, emptyProjectId, key()]);
    await h.db.query(`insert into ops.integration_connectors (organization_id, key, name, provider_kind, status, created_by) values ($1,'github','GitHub','github','planned',$2)`, [h.orgId, owner.membershipId]);

    const v = ok(await staff.get(`/api/studio-tools/backend/projects/${projectId}/development`));
    expect(v.files.artifacts).toEqual([expect.objectContaining({ title: 'Booking page build notes', kind: 'deliverable', versions: 2, latestVersion: 2, status: 'in_review', mime: 'text/markdown', size: 2048 })]);
    expect(v.files.designAssets).toEqual([expect.objectContaining({ id: assetId, filename: 'Hero-photo.png', href: `/api/studio-tools/design/assets/${assetId}`, by: 'staff' })]);
    expect(v.files.questionnaireFiles).toEqual([]);
    expect(v.agentActivity.total).toEqual({ runs: 2, costMinor: 40 });
    const [refused, first] = [v.agentActivity.runs.find((r: any) => r.stage === 'refused'), v.agentActivity.runs.find((r: any) => r.stage === 'awaiting_review')];
    expect(first).toMatchObject({ agent: 'Backend builder', taskTitle: 'Wire the booking form', costMinor: 40, model: 'fixture' });
    expect(first.durationMs).toBeGreaterThanOrEqual(2900);
    expect(refused).toMatchObject({ refusalReason: 'Budget cap reached', costMinor: 0, durationMs: null });
    expect(v.repository.connector).toMatchObject({ key: 'github', status: 'planned' });
    expect(v.repository.url).toBe('https://github.com/harbor/site');
    // The other org never sees any of it.
    expect((await other.get(`/api/studio-tools/backend/projects/${projectId}/development`)).status).toBe(404);
  });
});
