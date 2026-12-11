import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// G1 (master brief §6, MB-6.6 / MB-6.7): the client questionnaire one
// question at a time with server-side resume, a brand palette question, a
// private upload question (images / PDF, 5 MB, content-checked), token
// scope (a link reaches only its own questionnaire) and team entry during
// a call (client access required, audited, same submission and stage).

type R = { status: number; body: any; headers?: Record<string, unknown> };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fixture-png-body')]);
const PDF = Buffer.from('%PDF-1.4\n% fixture\n');
const b64 = (b: Buffer) => b.toString('base64');

describeDb('questionnaire flow: one at a time, palette, uploads, team entry', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let other: Session;
  let n = 0;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@qflow.test', 'owner');
    manager = await h.user('manager@qflow.test', 'manager');
    staff = await h.user('staff@qflow.test', 'staff');
    other = await h.user('owner@other-qflow.test', 'owner', { orgId: h.org2Id });
  });
  afterAll(async () => { await h?.close(); });

  const guest = async (method: 'GET' | 'POST', url: string, body?: unknown): Promise<R> => {
    const r = await h.app.inject({ method, url, headers: method === 'POST' ? { origin: h.cfg.publicOrigin, 'content-type': 'application/json' } : {}, payload: body === undefined ? undefined : JSON.stringify(body) });
    let parsed: unknown;
    try { parsed = r.json(); } catch { parsed = r.body; }
    return { status: r.statusCode, body: parsed, headers: r.headers };
  };
  const count = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0].n as number;

  /** A profile with the client onboarding questionnaire reviewed and a private link made. */
  async function profileWithLink() {
    const name = `Palette Co ${++n}`;
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: name, contactName: 'Rae Doe', contactEmail: `rae${n}@palette.example`, origin: 'scratch' }), 'profile');
    const prof = ok(await owner.get(`/api/onboarding/profiles/${p.engagementId}`));
    const v = prof.questionnaire.published.find((x: any) => x.key === 'client-onboarding');
    expect(v, 'client onboarding questionnaire is published in every organization').toBeTruthy();
    ok(await owner.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-review`, { versionId: v.id }));
    const link = ok(await owner.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-link`, { versionId: v.id, contactId: prof.contacts[0].id }));
    // The token lives only in the delivery draft (nothing is sent); read it the way the owner would copy it.
    const text = (await h.db.query(`select payload->>'text' as t from ops.deliveries where id=$1`, [link.deliveryId])).rows[0].t as string;
    const tok = /#\/q\/([A-Za-z0-9_-]+)/.exec(text)![1]!;
    return { e: p.engagementId as string, clientId: p.clientId as string, versionId: v.id as string, tok };
  }

  it('guest autosave keeps answers and the resume position; the palette is validated and normalized', async () => {
    const { tok } = await profileWithLink();
    const load = ok(await guest('GET', `/api/q/${tok}`));
    expect(load.questions.map((q: any) => q.type)).toEqual(expect.arrayContaining(['palette', 'upload']));
    expect(load.resumeKey).toBeNull();
    expect(load.files).toEqual([]);
    const first = load.questions[0].key;
    expect(ok(await guest('POST', `/api/q/${tok}/save`, { answers: { [first]: 'Rae’s Bakery', brandColors: '#c0392b, 1f2937 #C0392B', injected: 'x' }, at: 'brandColors' })).resumeKey).toBe('brandColors');
    const again = ok(await guest('GET', `/api/q/${tok}`));
    expect(again.answers).toEqual({ [first]: 'Rae’s Bakery', brandColors: '#C0392B, #1F2937' });
    expect(again.resumeKey).toBe('brandColors');
    // An unknown resume key is ignored (position kept), never stored.
    ok(await guest('POST', `/api/q/${tok}/save`, { answers: again.answers, at: 'notAQuestion' }));
    expect(ok(await guest('GET', `/api/q/${tok}`)).resumeKey).toBe('brandColors');
    // "Not sure" is an answer; bad codes and too many colors are refused.
    ok(await guest('POST', `/api/q/${tok}/save`, { answers: { brandColors: 'not sure yet' }, at: 'review' }));
    expect(ok(await guest('GET', `/api/q/${tok}`))).toMatchObject({ answers: { brandColors: 'Not sure' }, resumeKey: 'review' });
    const bad = await guest('POST', `/api/q/${tok}/save`, { answers: { brandColors: 'red' } });
    expect(bad.status).toBe(400);
    expect(bad.body.details.reason).toBe('palette_invalid');
    const many = await guest('POST', `/api/q/${tok}/save`, { answers: { brandColors: Array.from({ length: 9 }, (_, i) => `#00000${i}`).join(',') } });
    expect(many.status).toBe(400);
    expect(many.body.details.reason).toBe('palette_too_many');
    // The original autosave route keeps working, unchanged.
    expect((await guest('POST', `/api/q/${tok}/autosave`, { answers: { [first]: 'Still here' } })).status).toBe(200);
  });

  it('uploads: images and PDF only, content-checked, 5 MB cap, private storage, answer must name this submission’s files', async () => {
    const { tok } = await profileWithLink();
    const up = (body: unknown) => guest('POST', `/api/q/${tok}/files`, body);
    const logo = ok(await up({ questionKey: 'logo', filename: 'my logo (final).png', mime: 'image/png', base64: b64(PNG) }));
    expect(logo).toMatchObject({ questionKey: 'logo', filename: 'my-logo-final-.png', mime: 'image/png', size: PNG.length });
    const menu = ok(await up({ questionKey: 'photos', filename: 'menu.pdf', mime: 'application/pdf', base64: b64(PDF) }));
    // Rejected MIME, declared type that does not match the bytes, oversize, empty, non-upload question.
    const reasons = async (body: unknown) => { const r = await up(body); expect(r.status).toBe(400); return r.body.details.reason; };
    expect(await reasons({ questionKey: 'logo', filename: 'notes.txt', mime: 'text/plain', base64: b64(Buffer.from('hello')) })).toBe('mime');
    expect(await reasons({ questionKey: 'logo', filename: 'x.svg', mime: 'image/svg+xml', base64: b64(Buffer.from('<svg/>')) })).toBe('mime');
    expect(await reasons({ questionKey: 'logo', filename: 'fake.png', mime: 'image/png', base64: b64(Buffer.from('MZ not a png')) })).toBe('content_mismatch');
    expect(await reasons({ questionKey: 'logo', filename: 'big.png', mime: 'image/png', base64: b64(Buffer.concat([PNG, Buffer.alloc(5_000_001 - PNG.length)])) })).toBe('size');
    expect(await reasons({ questionKey: 'brandColors', filename: 'a.png', mime: 'image/png', base64: b64(PNG) })).toBe('not_upload');
    // Stored privately by key (no URL anywhere), recorded and audited.
    const row = (await h.db.query(`select storage_key, uploaded_by, mime_type from ops.questionnaire_files where id=$1`, [logo.id])).rows[0];
    expect(row.uploaded_by).toBeNull();
    expect(row.storage_key).toMatch(/^orgs\/.+\/questionnaires\/.+/);
    expect(h.providers.state.objects.get(row.storage_key)?.body.equals(PNG)).toBe(true);
    expect(await count(`select count(*)::int n from ops.audit_events where action='questionnaire.file_upload' and subject_id=$1 and actor_kind='guest'`, [logo.id])).toBe(1);
    expect(JSON.stringify(ok(await guest('GET', `/api/q/${tok}`)))).not.toMatch(/orgs\/|storage|https?:/);
    // A file id under the wrong question, or an invented id, is refused.
    expect((await guest('POST', `/api/q/${tok}/save`, { answers: { logo: menu.id } })).body.details.reason).toBe('upload_unknown');
    expect((await guest('POST', `/api/q/${tok}/save`, { answers: { logo: '00000000-0000-4000-8000-000000000000' } })).body.details.reason).toBe('upload_unknown');
    ok(await guest('POST', `/api/q/${tok}/save`, { answers: { logo: logo.id, photos: [menu.id] }, at: 'photos' }));
    const load = ok(await guest('GET', `/api/q/${tok}`));
    expect(load.answers).toMatchObject({ logo: logo.id, photos: menu.id });
    expect(load.files.map((f: any) => f.filename).sort()).toEqual(['menu.pdf', 'my-logo-final-.png']);
    // Submit is the same endpoint and flow; the profile's stage derives.
    const s = ok(await guest('POST', `/api/q/${tok}/submit`, { answers: load.answers }));
    expect(s.replayed).toBe(false);
    expect((await up({ questionKey: 'logo', filename: 'late.png', mime: 'image/png', base64: b64(PNG) })).body.code).toBe('already_submitted');
  });

  it('a guest token reaches only its own questionnaire', async () => {
    const a = await profileWithLink();
    const b = await profileWithLink();
    ok(await guest('POST', `/api/q/${b.tok}/save`, { answers: { bizName: 'Secret B' } }));
    const fileB = ok(await guest('POST', `/api/q/${b.tok}/files`, { questionKey: 'logo', filename: 'b.png', mime: 'image/png', base64: b64(PNG) }));
    const loadA = ok(await guest('GET', `/api/q/${a.tok}`));
    expect(JSON.stringify(loadA)).not.toContain('Secret B');
    expect(loadA.files).toEqual([]);
    // B's file cannot be claimed through A's link (save or submit).
    expect((await guest('POST', `/api/q/${a.tok}/save`, { answers: { logo: fileB.id } })).body.details.reason).toBe('upload_unknown');
    expect((await guest('POST', `/api/q/${a.tok}/submit`, { answers: { logo: fileB.id } })).status).toBe(400);
    // Guessed or malformed tokens are 404; a guest cannot use team routes or download files.
    expect((await guest('GET', `/api/q/${'x'.repeat(43)}`)).status).toBe(404);
    expect((await guest('POST', `/api/q/${'x'.repeat(43)}/files`, { questionKey: 'logo', filename: 'a.png', mime: 'image/png', base64: b64(PNG) })).status).toBe(404);
    expect((await guest('GET', `/api/questionnaire-files/${fileB.id}`)).status).toBe(401);
    expect((await guest('GET', `/api/onboarding/profiles/${a.e}/questionnaire-entries`)).status).toBe(401);
    expect(await count(`select count(*)::int n from ops.questionnaire_submissions where engagement_id=$1 and status='submitted'`, [a.e])).toBe(0);
  });

  it('team entry during a call: client access required, audited as the member, same submission and stage', async () => {
    const { e, clientId } = await profileWithLink();
    const prof = ok(await manager.get(`/api/onboarding/profiles/${e}`));
    expect(prof.stages[2]).toMatchObject({ key: 'questionnaire', state: 'pending' });
    const versionId = prof.questionnaire.published.find((x: any) => x.key === 'client-onboarding').id;
    // Staff without access to this client, and another organization: 404, no oracle.
    expect((await staff.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId })).status).toBe(404);
    expect((await other.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId })).status).toBe(404);
    const entry = ok(await manager.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId }));
    expect(entry).toMatchObject({ status: 'draft', answers: {}, resumeKey: null, enteredBy: 'manager' });
    // Idempotent: the same draft comes back.
    expect(ok(await manager.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId })).id).toBe(entry.id);
    expect((await other.get(`/api/questionnaire-entries/${entry.id}`)).status).toBe(404);
    expect((await staff.get(`/api/questionnaire-entries/${entry.id}`)).status).toBe(404);
    expect((await staff.put(`/api/questionnaire-entries/${entry.id}/answers`, { answers: { bizName: 'x' } })).status).toBe(404);
    // Granted access, staff can continue the same entry.
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
    ok(await staff.put(`/api/questionnaire-entries/${entry.id}/answers`, { answers: { bizName: 'Phone Bakery', brandColors: '#1f7a3a' }, at: 'logo' }));
    const file = ok(await staff.post(`/api/questionnaire-entries/${entry.id}/files`, { questionKey: 'logo', filename: 'logo.png', mime: 'image/png', base64: b64(PNG) }));
    expect((await staff.post(`/api/questionnaire-entries/${entry.id}/files`, { questionKey: 'logo', filename: 'x.gif', mime: 'image/gif', base64: b64(Buffer.from('GIF89a')) })).body.details.reason).toBe('mime');
    const resumed = ok(await staff.get(`/api/questionnaire-entries/${entry.id}`));
    expect(resumed).toMatchObject({ resumeKey: 'logo', answers: { bizName: 'Phone Bakery', brandColors: '#1F7A3A' }, enteredBy: 'staff' });
    expect(resumed.files).toEqual([expect.objectContaining({ id: file.id, questionKey: 'logo', filename: 'logo.png' })]);
    // Same validation as the link.
    expect((await staff.put(`/api/questionnaire-entries/${entry.id}/answers`, { answers: { brandColors: 'blue-ish' } })).status).toBe(400);
    // Team download is private (attachment, no-store); other org and a guest cannot.
    const dl = await h.app.inject({ method: 'GET', url: `/api/questionnaire-files/${file.id}`, headers: { cookie: staff.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(PNG)).toBe(true);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(dl.headers['cache-control']).toBe('private, no-store');
    expect((await other.get(`/api/questionnaire-files/${file.id}`)).status).toBe(404);
    // Submit: same submission table, entered by the member, same event and analysis job.
    const s = ok(await staff.post(`/api/questionnaire-entries/${entry.id}/submit`, { answers: { ...resumed.answers, logo: file.id } }));
    expect(s.replayed).toBe(false);
    expect(ok(await staff.post(`/api/questionnaire-entries/${entry.id}/submit`, {})).replayed).toBe(true);
    const row = (await h.db.query(`select status, entry_channel, entered_by, link_id, answers from ops.questionnaire_submissions where id=$1`, [entry.id])).rows[0];
    expect(row).toMatchObject({ status: 'submitted', entry_channel: 'team', entered_by: staff.membershipId, link_id: null });
    expect(row.answers).toMatchObject({ bizName: 'Phone Bakery', logo: file.id });
    expect(await count(`select count(*)::int n from ops.domain_events where name='questionnaire.submitted' and dedupe_key=$1`, [`qsub:${entry.id}`])).toBe(1);
    expect(await count(`select count(*)::int n from ops.outbox_jobs where kind='questionnaire.analyze' and dedupe_key=$1`, [`analyze:${entry.id}`])).toBe(1);
    const audits = (await h.db.query(`select action, actor_id::text, metadata from ops.audit_events where subject_id=$1 and outcome='succeeded' order by occurred_at`, [entry.id])).rows;
    expect(audits.map((a: any) => a.action)).toEqual(['questionnaire.team_entry_start', 'questionnaire.team_entry_save', 'questionnaire.submit']);
    expect(audits[2].metadata).toMatchObject({ channel: 'team', entered_by: staff.membershipId });
    expect(await count(`select count(*)::int n from ops.audit_events where action='questionnaire.file_upload' and subject_id=$1 and actor_kind='user'`, [file.id])).toBe(1);
    // The stage derives from the team submission; edits after submit are refused.
    const after = ok(await manager.get(`/api/onboarding/profiles/${e}`));
    expect(after.stages[2].state).toBe('done');
    expect(after.questionnaire.submissions.find((x: any) => x.id === entry.id)).toMatchObject({ entry_channel: 'team', entered_by_name: 'staff' });
    expect((await staff.put(`/api/questionnaire-entries/${entry.id}/answers`, { answers: {} })).body.code).toBe('already_submitted');
    const list = ok(await manager.get(`/api/onboarding/profiles/${e}/questionnaire-entries`));
    expect(list.entries.map((x: any) => x.id)).toEqual([entry.id]);
    expect(list.files.map((f: any) => f.id)).toEqual([file.id]);
    expect((await other.get(`/api/onboarding/profiles/${e}/questionnaire-entries`)).status).toBe(404);
  });

  it('owner-built questionnaires can use palette and upload questions', async () => {
    const tpl = ok(await owner.post('/api/questionnaires', { key: `brand-${Date.now()}`, name: 'Brand', questions: [
      { key: 'colors', prompt: 'Which colors feel like your brand?', type: 'palette' },
      { key: 'logo', prompt: 'Upload your logo', type: 'upload' },
    ] }));
    expect(tpl.id).toBeTruthy();
    expect((await owner.post('/api/questionnaires', { key: `bad-${Date.now()}`, name: 'Bad', questions: [{ key: 'x', prompt: 'X', type: 'video' }] })).status).toBe(400);
  });

  it('team entry refuses unpublished versions and enforces required answers', async () => {
    const { e } = await profileWithLink();
    const tpl = ok(await owner.post('/api/questionnaires', { key: `phone-${n}`, name: 'Phone', questions: [{ key: 'goal', prompt: 'What is your main goal?', type: 'text', required: true }] }));
    expect((await manager.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId: tpl.id })).body.code).toBe('not_published');
    ok(await owner.post(`/api/questionnaires/versions/${tpl.id}/publish`, {}));
    const entry = ok(await manager.post(`/api/onboarding/profiles/${e}/questionnaire-entries`, { versionId: tpl.id }));
    const missing = await manager.post(`/api/questionnaire-entries/${entry.id}/submit`, { answers: {} });
    expect(missing.status).toBe(400);
    expect(missing.body.details.missing).toEqual(['goal']);
    ok(await manager.post(`/api/questionnaire-entries/${entry.id}/submit`, { answers: { goal: 'More bookings' } }));
  });
});
