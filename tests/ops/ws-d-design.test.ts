import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { parseDoc, type DesignDoc, type WebsiteDoc } from '../../server/ops/studio-tools/design/model';
import { renderDoc, renderWebsite, renderLayered, wrap } from '../../server/ops/studio-tools/design/render';
import { TEMPLATES, buildDoc, firstSentence, type Inputs } from '../../server/ops/studio-tools/design/templates';

// Run 2 WS-D (master brief §6 mockups, §7 Design Studio; MB-6.10, MB-7.5
// Design): structured design documents (website pages / layered frames),
// deterministic sanitized rendering, mockups built from the client's own
// onboarding answers, immutable versions with restore-as-new, targeted
// feedback and the revision queue, internal approval by owner/manager
// (audited, nothing sent), AI revision only as a task for the Task Desk
// gate, org / client scoping. No model is ever called here.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

/** A real (tiny) PNG of one color. */
export function png(rgb: [number, number, number], size = 4): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const INPUTS: Inputs = {
  businessName: 'Harbor Dental', bizType: 'Family dentist', location: 'Fresno, CA', hours: 'Mon–Fri 8am–5pm',
  different: 'We see kids and grandparents in the same visit. Evening appointments too.', whyPick: 'Gentle care and no surprise bills.',
  services: ['Cleanings', 'Whitening'], palette: ['#0F766E', '#F0FDFA'], logo: '11111111-1111-4111-8111-111111111111', photos: ['22222222-2222-4222-8222-222222222222'],
  submissionId: '33333333-3333-4333-8333-333333333333', used: ['Business name (questionnaire answer)'], missing: [],
};
const none = { get: () => undefined };

describe('WS-D design model and renderer (pure)', () => {
  it('every template builds a valid, draft-marked document from the client inputs', () => {
    for (const [kind, list] of Object.entries(TEMPLATES)) {
      for (const t of list) {
        const d = buildDoc(kind as DesignDoc['kind'], t.key, INPUTS, `T ${kind} ${t.key}`);
        const r = parseDoc(d);
        expect(r.ok, `${kind}/${t.key}: ${r.ok ? '' : r.problems.join(' ')}`).toBe(true);
        expect(d.draft).toBe(true);
      }
    }
    const site = buildDoc('website', 'classic', INPUTS, 'x') as WebsiteDoc;
    const text = JSON.stringify(site);
    for (const v of ['Harbor Dental', 'Family dentist in Fresno, CA', 'Gentle care and no surprise bills.', 'Cleanings', 'Mon–Fri 8am–5pm', 'asset:22222222-2222-4222-8222-222222222222']) expect(text).toContain(v);
    expect(site.palette).toEqual(['#0F766E', '#F0FDFA']);
  });

  it('missing answers leave sections out (nothing invented)', () => {
    const bare: Inputs = { ...INPUTS, bizType: null, location: null, hours: null, different: null, whyPick: null, services: [], palette: [], logo: null, photos: [] };
    const site = buildDoc('website', 'classic', bare, 'x') as WebsiteDoc;
    expect(site.pages[0]!.sections.map((s) => s.name)).toEqual(['Navigation', 'Hero', 'Contact']);
    expect(JSON.stringify(site)).not.toContain('asset:');
    const social = buildDoc('social', 'grid-clean', bare, 'x');
    expect(parseDoc(social).ok).toBe(true);
    expect(firstSentence('One. Two.')).toBe('One.');
  });

  it('rejects unsafe values: script links, CSS injection, foreign images, duplicate ids', () => {
    const base = buildDoc('website', 'blank', INPUTS, 'x') as WebsiteDoc;
    const mut = (f: (d: any) => void) => { const d = structuredClone(base) as any; f(d); return parseDoc(d); };
    expect(mut((d) => { d.pages[0].sections[0].elements[0].links[0].href = 'javascript:alert(1)'; }).ok).toBe(false);
    expect(mut((d) => { d.pages[0].sections[0].elements[0].style.color = 'red;background:url(https://x)'; }).ok).toBe(false);
    expect(mut((d) => { d.pages[0].sections[1].elements.push({ id: 'img', type: 'image', src: 'https://evil.example/x.png', alt: '', style: {} }); }).ok).toBe(false);
    expect(mut((d) => { d.pages[0].sections[1].elements.push({ id: 'nav', type: 'text', text: 'dup', style: {} }); }).ok).toBe(false);
    expect(mut((d) => { d.pages[0].sections[1].elements.push({ id: 'x1', type: 'text', text: 'ok', style: {}, onclick: 'x' }); }).ok).toBe(false);
  });

  it('renders deterministically, escaped, with its own CSP, no scripts and allowlisted links', () => {
    const d = buildDoc('website', 'classic', { ...INPUTS, businessName: '<script>alert(1)</script> & "Co"' }, 'x') as WebsiteDoc;
    const a = renderDoc(d, none);
    expect(renderDoc(d, none)).toBe(a);
    expect(a).not.toMatch(/<script/i);
    expect(a).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;');
    expect(a).toContain(`default-src 'none'`);
    expect(a).toContain('Draft mockup for internal review');
    expect(a).toContain('data-el="hero-title"');
    expect(a).toMatch(/Image not available to this client/);
    // Defence in depth: the renderer drops unsafe values even if validation were bypassed.
    const evil = structuredClone(d) as any;
    evil.pages[0].sections[0].elements[0].links[0].href = 'javascript:alert(1)';
    evil.pages[0].sections[0].style.background = 'red;x:url(y)';
    evil.pages[0].sections[1].elements.push({ id: 'i9', type: 'image', src: 'asset:11111111-1111-4111-8111-111111111111', alt: 'a', style: {} });
    const out = renderWebsite(evil, { get: () => ({ dataUri: 'https://evil.example/x.png' }) });
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('url(y)');
    expect(out).not.toContain('evil.example');
    const layered = buildDoc('ad', 'offer', INPUTS, 'Ad') as Extract<DesignDoc, { frames: unknown }>;
    const svg = renderLayered(layered, { get: (id) => (id === '22222222-2222-4222-8222-222222222222' ? { dataUri: `data:image/png;base64,${png([1, 2, 3]).toString('base64')}` } : undefined) });
    expect(svg).toContain('<svg');
    expect(svg).toContain('data:image/png;base64,');
    expect(svg).toContain('data-el="ad-feed-cta"');
    expect(wrap('aaa bbb ccc', 25, 10)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(wrap('aaa bbb ccc', 45, 10)).toEqual(['aaa bbb', 'ccc']);
  });
});

describeDb('WS-D Design Studio API', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, staff2: Session, clientUser: Session, other: Session;
  let engagementId: string, clientId: string, bareEngagementId: string, bareClientId: string;
  let logoId: string, photoId: string, foreignFileId: string;

  async function profileWithAnswers(name: string, answers: Record<string, string>, uploads: Array<[string, Buffer]>) {
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: name, contactName: 'Jo Park', contactEmail: `jo@${name.replace(/\W/g, '').toLowerCase()}.example`, origin: 'scratch' }), 'profile');
    const prof = ok(await manager.get(`/api/onboarding/profiles/${p.engagementId}`));
    const versionId = prof.questionnaire.published.find((x: any) => x.key === 'client-onboarding').id;
    const entry = ok(await manager.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-entries`, { versionId }));
    const files: Record<string, string[]> = {};
    for (const [key, body] of uploads) {
      const f = ok(await manager.post(`/api/questionnaire-entries/${entry.id}/files`, { questionKey: key, filename: `${key}.png`, mime: 'image/png', base64: body.toString('base64') }));
      (files[key] ??= []).push(f.id);
    }
    const all = { ...answers, ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.join(',')])) };
    ok(await manager.post(`/api/questionnaire-entries/${entry.id}/submit`, { answers: all }), 'submit');
    return { engagementId: p.engagementId as string, clientId: p.clientId as string, files };
  }

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wsd.test', 'owner');
    manager = await h.user('manager@wsd.test', 'manager');
    staff = await h.user('staff@wsd.test', 'staff');
    staff2 = await h.user('staff2@wsd.test', 'staff');
    other = await h.user('owner@other-wsd.test', 'owner', { orgId: h.org2Id });
    const a = await profileWithAnswers('Harbor Dental', { bizName: 'Harbor Dental', bizType: 'Family dentist', location: 'Fresno, CA', hours: 'Mon–Fri 8am–5pm', whyPick: 'Gentle care and no surprise bills.', different: 'Evening appointments.', brandColors: '#0f766e, #f0fdfa' },
      [['logo', png([15, 118, 110])], ['photos', png([200, 100, 50])]]);
    engagementId = a.engagementId; clientId = a.clientId; logoId = a.files.logo![0]!; photoId = a.files.photos![0]!;
    const b = await profileWithAnswers('Other Client', { bizName: 'Other Client' }, [['logo', png([1, 1, 1])]]);
    foreignFileId = b.files.logo![0]!;
    const bare = ok(await manager.post('/api/onboarding/profiles', { businessName: 'No Answers Yet', origin: 'scratch' }));
    bareEngagementId = bare.engagementId; bareClientId = bare.clientId;
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);
    clientUser = await h.user('client@wsd.test', 'client', { clientId });
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  const count = async (sql: string, p: unknown[] = []) => Number((await h.db.query(sql, p)).rows[0].n);
  let docId: string;

  it('creates a website mockup from the client’s own answers and uploads (draft, provenance listed)', async () => {
    const r = ok(await staff.post('/api/studio-tools/design/documents', { engagementId, kind: 'website', template: 'split' }));
    docId = r.id;
    expect(r.version).toBe(1);
    expect(r.missing).toEqual(expect.arrayContaining(['Services: not recorded in the plan yet']));
    const d = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    expect(d.document).toMatchObject({ kind: 'website', status: 'draft', headVersion: 1, clientName: 'Harbor Dental', projectId: null });
    expect(d.doc.draft).toBe(true);
    expect(d.doc.palette).toEqual(['#0F766E', '#F0FDFA']);
    expect(JSON.stringify(d.doc)).toContain(`asset:${photoId}`);
    expect(d.doc.provenance.used).toEqual(expect.arrayContaining(['Business name (questionnaire answer)', 'Logo (client upload)', 'Brand colors (questionnaire answer)']));
    expect(d.assets.map((x: any) => x.id).sort()).toEqual([logoId, photoId].sort());
    expect(d.versions).toHaveLength(1);
    expect(d.canApprove).toBe(false);
    expect(d.canRequestAiRevision).toBe(false);
    // Every kind and template is creatable.
    for (const kind of ['logo', 'social', 'ad'] as const) for (const t of TEMPLATES[kind]) ok(await manager.post('/api/studio-tools/design/documents', { engagementId, kind, template: t.key }), `${kind}/${t.key}`);
    expect(await count(`select count(*) n from ops.audit_events where action='design.create' and subject_id=$1`, [docId])).toBe(1);
  });

  it('templates that need answers refuse without a submitted questionnaire; blank works', async () => {
    const r = await manager.post('/api/studio-tools/design/documents', { engagementId: bareEngagementId, kind: 'website', template: 'classic' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('no_onboarding_answers');
    const b = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: bareEngagementId, kind: 'website', template: 'blank' }));
    const d = ok(await manager.get(`/api/studio-tools/design/documents/${b.id}`));
    expect(JSON.stringify(d.doc)).toContain('No Answers Yet');
    expect((await manager.post('/api/studio-tools/design/documents', { engagementId, kind: 'website', template: 'nope' })).status).toBe(400);
  });

  it('renders the working copy and saved versions with the client’s images inlined, nothing else', async () => {
    const d = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    const w = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/render`, { doc: d.doc }));
    expect(w.html).toContain('data:image/png;base64,');
    expect(w.html).not.toMatch(/<script/i);
    const v = ok(await staff.get(`/api/studio-tools/design/documents/${docId}/versions/1/render`));
    expect(v.html).toBe(w.html);
    const ref = ok(await staff.get(`/api/studio-tools/design/documents/${docId}/references/${logoId}/render`));
    expect(ref.html).toContain('data:image/png;base64,');
    expect((await staff.get(`/api/studio-tools/design/documents/${docId}/references/${foreignFileId}/render`)).status).toBe(404);
    // Another client's upload cannot be placed in this design.
    const bad = structuredClone(d.doc);
    bad.pages[0].sections[1].elements.push({ id: 'foreign', type: 'image', src: `asset:${foreignFileId}`, alt: 'x', style: {} });
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/render`, { doc: bad })).status).toBe(400);
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 1, doc: bad })).body.details.reason).toBe('asset_unknown');
  });

  it('saves immutable versions with a version check; unchanged saves are no-ops; invalid documents are refused', async () => {
    const d = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    const edited = structuredClone(d.doc);
    edited.pages[0].sections[1].elements[0].text = 'Harbor Dental, Fresno';
    edited.pages[0].sections[1].elements[0].style = { color: '#0F766E', size: 48, weight: 800, align: 'center', padY: 8 };
    const s = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 1, doc: edited, note: 'Headline copy' }));
    expect(s).toMatchObject({ version: 2, unchanged: false, status: 'draft' });
    const stale = await manager.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 1, doc: d.doc });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
    expect(ok(await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 2, doc: edited })).unchanged).toBe(true);
    const evil = structuredClone(edited);
    evil.pages[0].sections[0].elements[0].links[0].href = 'javascript:alert(1)';
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 2, doc: evil })).status).toBe(400);
    const kindSwap = { ...buildDoc('logo', 'wordmark', INPUTS, 'x'), provenance: undefined };
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 2, doc: JSON.parse(JSON.stringify(kindSwap)) })).status).toBe(400);
    const v1 = ok(await staff.get(`/api/studio-tools/design/documents/${docId}/versions/1`));
    expect(v1.doc.pages[0].sections[1].elements[0].text).toBe('Harbor Dental');
    await expect(h.db.query(`update ops.design_versions set note='x' where document_id=$1`, [docId])).rejects.toThrow(/append-only/);
    await expect(h.db.query(`delete from ops.design_versions where document_id=$1`, [docId])).rejects.toThrow(/append-only/);
  });

  it('targeted feedback on an element, revision queue with assignee, then internal approval by owner/manager only', async () => {
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/feedback`, { version: 2, elementId: 'no-such', body: 'x' })).body.details.reason).toBe('element');
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/feedback`, { version: 2, elementId: 'hero-title', body: 'Bigger', assigneeId: staff2.membershipId })).body.details.reason).toBe('assignee');
    const f = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/feedback`, { version: 2, elementId: 'hero-title', body: 'Make the headline larger on mobile.', assigneeId: staff.membershipId }));
    expect(f.elementLabel).toMatch(/^Headline: Harbor Dental, Fresno/);
    const list = ok(await staff.get('/api/studio-tools/design/documents'));
    expect(list.documents.find((x: any) => x.id === docId)).toMatchObject({ open_feedback: 1, assigned_to_me: 1 });
    // Submit for review; approval refused for staff (audited), and while feedback is open.
    ok(await staff.post(`/api/studio-tools/design/documents/${docId}/submit`, { expectedVersion: 2 }));
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/submit`, { expectedVersion: 2 })).status).toBe(409);
    const denied = await staff.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 2, approve: true });
    expect(denied.status).toBe(403);
    expect(await count(`select count(*) n from ops.audit_events where action='design.approve' and outcome='denied' and subject_id=$1`, [docId])).toBe(1);
    const blocked = await manager.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 2, approve: true });
    expect(blocked.body.code).toBe('open_feedback');
    const fb = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`)).feedback[0];
    expect((await staff.patch(`/api/studio-tools/design/feedback/${fb.id}`, { expectedRowVersion: fb.row_version + 5, status: 'resolved' })).status).toBe(409);
    ok(await staff.patch(`/api/studio-tools/design/feedback/${fb.id}`, { expectedRowVersion: fb.row_version, status: 'resolved', resolution: 'Raised to 48px.' }));
    expect((await manager.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 1, approve: true })).body.code).toBe('version_conflict');
    const ap = ok(await manager.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 2, approve: true }));
    expect(ap).toMatchObject({ status: 'approved', version: 2 });
    const d = ok(await owner.get(`/api/studio-tools/design/documents/${docId}`));
    expect(d.document).toMatchObject({ status: 'approved', approvedVersion: 2, approvedBy: 'manager' });
    const audit = (await h.db.query(`select actor_id, metadata from ops.audit_events where action='design.approve' and outcome='succeeded' and subject_id=$1`, [docId])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_id).toBe(manager.membershipId);
    expect(audit[0].metadata.sent).toBe(false);
    // Nothing is sent: no delivery drafts for this client from the design flow.
    expect(await count(`select count(*) n from ops.deliveries where client_id=$1 and kind not in ('questionnaire_link')`, [clientId])).toBe(0);
  });

  it('a new version leaves approval; restore writes a NEW version (audited); request changes needs a reason', async () => {
    const d = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    const edited = structuredClone(d.doc);
    edited.pages[0].sections[1].elements[0].text = 'Harbor Dental — gentle care';
    ok(await staff.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 2, doc: edited }));
    const after = ok(await staff.get(`/api/studio-tools/design/documents/${docId}`));
    expect(after.document).toMatchObject({ status: 'draft', headVersion: 3, approvedVersion: null });
    expect(await count(`select count(*) n from ops.audit_events where action='design.review_reset' and subject_id=$1`, [docId])).toBe(1);
    expect((await staff.post(`/api/studio-tools/design/documents/${docId}/restore`, { expectedVersion: 2, fromVersion: 1 })).status).toBe(409);
    const r = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/restore`, { expectedVersion: 3, fromVersion: 1 }));
    expect(r.version).toBe(4);
    const v4 = ok(await staff.get(`/api/studio-tools/design/documents/${docId}/versions/4`));
    const v1 = ok(await staff.get(`/api/studio-tools/design/documents/${docId}/versions/1`));
    expect(v4.doc).toEqual(v1.doc);
    expect(v4.source).toBe('restore');
    expect(await count(`select count(*) n from ops.audit_events where action='design.restore' and subject_id=$1`, [docId])).toBe(1);
    expect(await count(`select count(*) n from ops.design_versions where document_id=$1`, [docId])).toBe(4);
    ok(await staff.post(`/api/studio-tools/design/documents/${docId}/submit`, { expectedVersion: 4 }));
    expect((await owner.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 4, approve: false })).status).toBe(400);
    expect(ok(await owner.post(`/api/studio-tools/design/documents/${docId}/decision`, { expectedVersion: 4, approve: false, reason: 'Use the client photo larger.' })).status).toBe('draft');
    expect(await count(`select count(*) n from ops.audit_events where action='design.request_changes' and subject_id=$1`, [docId])).toBe(1);
  });

  it('scoping: other organization and ungranted staff get 404, client users 403, lists only show visible clients', async () => {
    for (const s of [other, staff2]) {
      expect((await s.get(`/api/studio-tools/design/documents/${docId}`)).status).toBe(404);
      expect((await s.post(`/api/studio-tools/design/documents/${docId}/render`, { doc: {} })).status).toBe(404);
      expect((await s.post(`/api/studio-tools/design/documents`, { engagementId, kind: 'website', template: 'blank' })).status).toBe(404);
    }
    expect((await clientUser.get(`/api/studio-tools/design/documents/${docId}`)).status).toBe(403);
    expect((await clientUser.get(`/api/studio-tools/design/documents`)).status).toBe(403);
    expect(ok(await staff2.get('/api/studio-tools/design/documents')).documents).toEqual([]);
    expect(ok(await other.get('/api/studio-tools/design/documents')).documents).toEqual([]);
    const mine = ok(await staff.get('/api/studio-tools/design/documents'));
    expect(new Set(mine.documents.map((x: any) => x.client_id))).toEqual(new Set([clientId]));
    const all = ok(await owner.get('/api/studio-tools/design/documents'));
    expect(new Set(all.documents.map((x: any) => x.client_id))).toEqual(new Set([clientId, bareClientId]));
    expect(all.totals.documents).toBe(all.documents.length);
    const filtered = ok(await owner.get('/api/studio-tools/design/documents?status=draft'));
    expect(filtered.documents.every((x: any) => x.status === 'draft')).toBe(true);
    expect(filtered.totals.documents).toBe(all.documents.length);
    expect(ok(await staff.get('/api/studio-tools/design/sources')).map((x: any) => x.client_id)).toEqual([clientId]);
    const fb = ok(await owner.get(`/api/studio-tools/design/documents/${docId}`)).feedback[0];
    expect((await staff2.patch(`/api/studio-tools/design/feedback/${fb.id}`, { expectedRowVersion: fb.row_version, status: 'open' })).status).toBe(404);
  });

  it('AI revision is only a task for the Task Desk gate: owner/manager, needs a project, idempotent, no model call', async () => {
    const f = ok(await staff.post(`/api/studio-tools/design/documents/${docId}/feedback`, { version: 4, elementId: 'hero-cta', body: 'Try a warmer button color.' }));
    expect((await staff.post(`/api/studio-tools/design/feedback/${f.id}/ai-task`, {})).status).toBe(403);
    expect((await manager.post(`/api/studio-tools/design/feedback/${f.id}/ai-task`, {})).body.code).toBe('no_project');
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, clientId, engagementId, owner.membershipId])).rows[0].id;
    const t = ok(await manager.post(`/api/studio-tools/design/feedback/${f.id}/ai-task`, {}));
    expect(t.replayed).toBe(false);
    expect(ok(await manager.post(`/api/studio-tools/design/feedback/${f.id}/ai-task`, {}))).toMatchObject({ taskId: t.taskId, replayed: true });
    const task = (await h.db.query(`select project_id, department, origin, origin_ref, status, assignee_id, description from ops.tasks where id=$1`, [t.taskId])).rows[0];
    expect(task).toMatchObject({ project_id: projectId, department: 'design', origin: 'revision', origin_ref: f.id, status: 'todo', assignee_id: null });
    expect(task.description).toContain('"id":"hero-cta"');
    expect(task.description).not.toContain('Gentle care'); // only the targeted element, not the whole design
    expect(await count(`select count(*) n from ops.agent_runs`)).toBe(0);
    expect(await count(`select count(*) n from ops.ledger_entries where kind='agent_cost'`)).toBe(0);
    // The project view lists this client's designs only.
    const pv = ok(await staff.get(`/api/studio-tools/design/documents?projectId=${projectId}`));
    expect(pv.project.id).toBe(projectId);
    expect(pv.documents.every((x: any) => x.client_id === clientId)).toBe(true);
    expect((await staff2.get(`/api/studio-tools/design/documents?projectId=${projectId}`)).status).toBe(404);
    const d = ok(await manager.get(`/api/studio-tools/design/documents/${docId}`));
    expect(d.canRequestAiRevision).toBe(true);
  });
});
