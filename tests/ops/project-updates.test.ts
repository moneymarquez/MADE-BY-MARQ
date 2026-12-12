import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { isMailbox, loadOpsConfig } from '../../server/ops/config';
import { studioSender } from '../../server/ops/project-updates';
import { buildProviders } from '../../server/ops/providers';

// Issue #63 (part B of #71): project status updates the owner writes,
// previews and sends from the studio sender. Fixture providers and
// synthetic people only; nothing leaves this process.

const STUDIO = 'MBM Studio <studio@mail.example>';
const STUDIO_REPLY = 'studio-replies@mail.example';
const DEFAULT_FROM = 'MBM Team <team@mail.example>';

async function setup(h: Harness) {
  const owner = await h.user('owner@pu.test', 'owner');
  const manager = await h.user('manager@pu.test', 'manager');
  const staff = await h.user('staff@pu.test', 'staff');
  const clientId = (await owner.post('/api/clients', { name: 'Synthetic Bakery' })).body.id as string;
  const otherClientId = (await owner.post('/api/clients', { name: 'Other Synthetic Co' })).body.id as string;
  const client = await h.user('bakery@pu.test', 'client', { clientId });
  const contact = async (cid: string, name: string, email: string | null) =>
    (await h.db.query(`insert into ops.contacts (organization_id, client_id, full_name, email) values ($1,$2,$3,$4) returning id`, [h.orgId, cid, name, email])).rows[0].id as string;
  const primary = await contact(clientId, 'Pat Primary', 'pat@bakery.example');
  const second = await contact(clientId, 'Sam Second', 'sam@bakery.example');
  const archived = await contact(clientId, 'Ari Archived', 'ari@bakery.example');
  await h.db.query(`update ops.contacts set archived_at=now() where id=$1`, [archived]);
  const outsider = await contact(otherClientId, 'Olive Outsider', 'olive@other.example');
  const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage, primary_contact_id) values ($1,$2,1,'Website build','execution',$3) returning id`, [h.orgId, clientId, primary])).rows[0].id as string;
  const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Bakery website',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id as string;
  // One released deliverable and one still in review.
  const art = async (title: string, status: string) => {
    const a = (await h.db.query(`insert into ops.artifacts (organization_id, client_id, project_id, title, kind) values ($1,$2,$3,$4,'deliverable') returning id`, [h.orgId, clientId, projectId, title])).rows[0].id;
    return (await h.db.query(`insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, storage_key, content_hash, byte_size, mime_type, created_by, created_by_kind, status)
      values ($1,$2,$3,1,$4,$5,10,'text/plain',$6,'user',$7) returning id`, [h.orgId, clientId, a, `k/${a}`, `h-${a}`, owner.membershipId, status])).rows[0].id as string;
  };
  const released = await art('Home page design', 'released');
  const inReview = await art('Menu page draft', 'in_review');
  const appr = (await h.db.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at) values ($1,'delivery_release','artifact_version',$2,'h','approved',$3,$3,now()) returning id`, [h.orgId, released, owner.membershipId])).rows[0].id;
  await h.db.query(`insert into ops.releases (organization_id, client_id, project_id, artifact_version_id, approval_id, released_by) values ($1,$2,$3,$4,$5,$6)`, [h.orgId, clientId, projectId, released, appr, owner.membershipId]);
  return { owner, manager, staff, client, clientId, projectId, primary, second, archived, outsider, released, inReview };
}
type S = Awaited<ReturnType<typeof setup>>;

const draft = (s: Session, projectId: string, over: Record<string, unknown> = {}) => s.post(`/api/projects/${projectId}/updates`, {
  contactId: over.contactId, subject: 'Your website this week', body: 'Hi Pat, the home page is ready for you to look at.', includeProgress: true, deliverableVersionIds: [], idempotencyKey: key(), ...over,
});
const audits = async (h: Harness, action: string) => (await h.db.query(`select outcome, scope, metadata, actor_id from ops.audit_events where action=$1 order by occurred_at`, [action])).rows;

describeDb('project updates from the studio sender (#63)', () => {
  let h: Harness;
  let s: S;
  beforeAll(async () => {
    h = await harness({ OPS_EMAIL_FROM: DEFAULT_FROM, OPS_EMAIL_STUDIO_FROM: STUDIO, OPS_EMAIL_STUDIO_REPLY_TO: STUDIO_REPLY });
    s = await setup(h);
  });
  afterAll(async () => { await h?.close(); });

  it('the owner drafts, previews the exact message and sends it from the studio sender', async () => {
    const comp = await s.owner.get(`/api/projects/${s.projectId}/updates/composer`);
    expect(comp.status).toBe(200);
    expect(comp.body.recipients.map((r: { id: string }) => r.id)).toEqual([s.primary, s.second]); // primary first; archived left out
    expect(comp.body.deliverables.map((d: { version_id: string }) => d.version_id)).toEqual([s.released]); // released only
    expect(comp.body.progress).toMatch(/^Status: In progress, \d+% complete/);
    expect(comp.body.sender).toMatchObject({ from: STUDIO, replyTo: STUDIO_REPLY, studio: true, note: null });

    const d = await draft(s.owner, s.projectId, { contactId: s.primary, deliverableVersionIds: [s.released] });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.preview).toMatchObject({ from: STUDIO, replyTo: STUDIO_REPLY, to: 'pat@bakery.example', toName: 'Pat Primary', subject: 'Your website this week' });
    expect(d.body.preview.text).toContain('the home page is ready');
    expect(d.body.preview.text).toContain('Status: In progress');
    expect(d.body.preview.text).toContain(`${h.cfg.publicOrigin}/api/portal/files/${s.released}`);
    const row = (await h.db.query(`select kind, project_id, sender_from, sender_reply_to, status from ops.deliveries where id=$1`, [d.body.id])).rows[0];
    expect(row).toEqual({ kind: 'project_update', project_id: s.projectId, sender_from: STUDIO, sender_reply_to: STUDIO_REPLY, status: 'draft' });
    expect(h.providers.state.sentEmails).toHaveLength(0); // a preview sends nothing

    // Double click: both requests succeed, one email goes out.
    const [a, b] = await Promise.all([1, 2].map(() => s.owner.post(`/api/projects/${s.projectId}/updates/${d.body.id}/send`, { payloadHash: d.body.payloadHash })));
    expect([a.status, b.status]).toEqual([200, 200]);
    await h.work();
    await h.work();
    const sent = h.providers.state.sentEmails.filter((m) => m.idempotencyKey === `delivery:${d.body.id}`);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'pat@bakery.example', from: STUDIO, replyTo: STUDIO_REPLY, subject: 'Your website this week', text: d.body.preview.text });
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [d.body.id])).rows[0].status).toBe('sent');

    // History on the card, and the client's Outbound panel lists it too.
    const hist = await s.owner.get(`/api/projects/${s.projectId}/updates`);
    expect(hist.body[0]).toMatchObject({ id: d.body.id, status: 'sent', subject: 'Your website this week', to_email: 'pat@bakery.example', sender_from: STUDIO });
    const outbound = await s.owner.get(`/api/clients/${s.clientId}/deliveries`);
    expect(outbound.body.some((x: { id: string; kind: string }) => x.id === d.body.id && x.kind === 'project_update')).toBe(true);

    for (const action of ['project_update.draft', 'project_update.approve']) {
      const rows = await audits(h, action);
      expect(rows.length, action).toBeGreaterThan(0);
      expect(rows[0].scope).toMatchObject({ project_id: s.projectId, client_id: s.clientId });
    }
    const sentAudit = (await h.db.query(`select scope from ops.audit_events where action='delivery.sent' and subject_id=$1`, [d.body.id])).rows;
    expect(sentAudit).toHaveLength(1);
    expect(sentAudit[0].scope).toMatchObject({ project_id: s.projectId, client_id: s.clientId });
  });

  it('manager, staff and client are refused on every route, and each refusal is audited', async () => {
    const d = await draft(s.owner, s.projectId, { contactId: s.second });
    const before = (await audits(h, 'project_update.refused')).length;
    let refusals = 0;
    for (const who of [s.manager, s.staff, s.client]) {
      const tries = [
        await who.get(`/api/projects/${s.projectId}/updates/composer`),
        await who.get(`/api/projects/${s.projectId}/updates`),
        await draft(who, s.projectId, { contactId: s.second }),
        await who.post(`/api/projects/${s.projectId}/updates/${d.body.id}/send`, { payloadHash: d.body.payloadHash }),
        // The generic delivery routes refuse this kind too.
        await who.post(`/api/deliveries/${d.body.id}/approve`, { payloadHash: d.body.payloadHash }),
      ];
      for (const t of tries) expect([403, 404]).toContain(t.status);
      refusals += tries.length;
    }
    // Team members are refused by the owner-only rule; the client principal
    // is refused before (no team membership) or by the same rule.
    const rows = await audits(h, 'project_update.refused');
    expect(rows.length - before).toBeGreaterThanOrEqual(10);
    expect(rows.length - before).toBeLessThanOrEqual(refusals);
    const mgr = rows.find((r) => r.actor_id === s.manager.membershipId);
    expect(mgr?.outcome).toBe('denied');
    expect(mgr?.scope).toMatchObject({ project_id: s.projectId, client_id: s.clientId });
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [d.body.id])).rows[0].status).toBe('draft');
  });

  it('a recipient of another client, an archived contact, or a deliverable not released is refused', async () => {
    const before = (await audits(h, 'project_update.refused')).length;
    expect((await draft(s.owner, s.projectId, { contactId: s.outsider })).status).toBe(400);
    expect((await audits(h, 'project_update.refused')).length).toBe(before + 1);
    expect((await draft(s.owner, s.projectId, { contactId: s.archived })).status).toBe(400);
    expect((await draft(s.owner, s.projectId, { contactId: s.primary, deliverableVersionIds: [s.inReview] })).status).toBe(400);
  });

  it('a changed message must be previewed again; editing replaces the earlier draft', async () => {
    const first = await draft(s.owner, s.projectId, { contactId: s.second, body: 'First wording.' });
    const second = await draft(s.owner, s.projectId, { contactId: s.second, body: 'Second wording.', replaces: first.body.id });
    expect(second.body.payloadHash).not.toBe(first.body.payloadHash);
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [first.body.id])).rows[0].status).toBe('cancelled');
    // The old preview's hash does not send the new message.
    const stale = await s.owner.post(`/api/projects/${s.projectId}/updates/${second.body.id}/send`, { payloadHash: first.body.payloadHash });
    expect(stale.status).toBe(409);
    // The payload itself changed after preview (e.g. edited in the database): refused.
    await h.db.query(`update ops.deliveries set payload = jsonb_set(payload, '{text}', '"Tampered."'), payload_hash = 'x' || substr(payload_hash, 2) where id=$1`, [second.body.id]);
    expect((await s.owner.post(`/api/projects/${s.projectId}/updates/${second.body.id}/send`, { payloadHash: second.body.payloadHash })).status).toBe(409);
    // Replaced drafts are not listed in the history.
    const hist = (await s.owner.get(`/api/projects/${s.projectId}/updates`)).body as Array<{ id: string }>;
    expect(hist.some((x) => x.id === first.body.id)).toBe(false);
  });

  it('a contact suppressed or archived after approval is blocked at send time', async () => {
    const d = await draft(s.owner, s.projectId, { contactId: s.second, subject: 'Blocked check' });
    expect((await s.owner.post('/api/consents', { email: 'sam@bakery.example', channel: 'email', kind: 'suppression', reason: 'asked', source: 'test' })).status).toBeLessThan(300);
    await s.owner.post(`/api/projects/${s.projectId}/updates/${d.body.id}/send`, { payloadHash: d.body.payloadHash });
    await h.work();
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [d.body.id])).rows[0].status).toBe('blocked');
    expect(h.providers.state.sentEmails.some((m) => m.idempotencyKey === `delivery:${d.body.id}`)).toBe(false);

    const d2 = await draft(s.owner, s.projectId, { contactId: s.primary, subject: 'Archived check' });
    await s.owner.post(`/api/projects/${s.projectId}/updates/${d2.body.id}/send`, { payloadHash: d2.body.payloadHash });
    await h.db.query(`update ops.contacts set archived_at=now() where id=$1`, [s.primary]);
    await h.work();
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [d2.body.id])).rows[0].status).toBe('blocked');
    await h.db.query(`update ops.contacts set archived_at=null where id=$1`, [s.primary]);
    expect((await audits(h, 'delivery.blocked')).some((r) => r.scope?.project_id === s.projectId)).toBe(true);
  });

  it('a contact whose address changed after the preview is blocked', async () => {
    const d = await draft(s.owner, s.projectId, { contactId: s.primary, subject: 'Address check' });
    await h.db.query(`update ops.contacts set email='pat.new@bakery.example' where id=$1`, [s.primary]);
    await s.owner.post(`/api/projects/${s.projectId}/updates/${d.body.id}/send`, { payloadHash: d.body.payloadHash });
    await h.work();
    const r = (await h.db.query(`select status, last_error from ops.deliveries where id=$1`, [d.body.id])).rows[0];
    expect(r.status).toBe('blocked');
    expect(r.last_error).toMatch(/changed after the preview/);
    await h.db.query(`update ops.contacts set email='pat@bakery.example' where id=$1`, [s.primary]);
  });

  it('migration 0047 keeps every existing kind up and down, and refuses to roll back over sent updates', async () => {
    const KINDS = ['document', 'calendar_link', 'questionnaire_link', 'outreach', 'release_notice', 'client_invite'];
    const def = async (q: { query: Harness['db']['query'] }) => (await q.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='deliveries_kind_check'`)).rows[0].d as string;
    const up = await def(h.db);
    for (const k of [...KINDS, 'project_update']) expect(up).toContain(`'${k}'`);
    const down = readFileSync(join(process.cwd(), 'ops/db/migrations/0047_project_updates.down.sql'), 'utf8');
    const c = await h.db.connect();
    try {
      // Updates exist (from the tests above): rolling back is refused.
      await c.query('begin');
      await expect(c.query(down)).rejects.toThrow(/project_update rows/);
      await c.query('rollback');
      // Without them it rolls back, keeping every earlier kind.
      await c.query('begin');
      await c.query(`delete from ops.deliveries where kind='project_update'`);
      await c.query(down);
      const after = await def(c);
      for (const k of KINDS) expect(after).toContain(`'${k}'`);
      expect(after).not.toContain('project_update');
      expect((await c.query(`select count(*)::int n from information_schema.columns where table_schema='ops' and table_name='deliveries' and column_name in ('project_id','sender_from','sender_reply_to')`)).rows[0].n).toBe(0);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  it('other kinds keep OPS_EMAIL_FROM', async () => {
    const d = await s.owner.post(`/api/clients/${s.clientId}/deliveries`, { contactId: s.primary, kind: 'calendar_link', subject: 'Book a call', text: 'Here is the link.', idempotencyKey: key() });
    expect(d.status).toBe(200);
    const hash = (await h.db.query(`select payload_hash from ops.deliveries where id=$1`, [d.body.id])).rows[0].payload_hash;
    await s.owner.post(`/api/deliveries/${d.body.id}/approve`, { payloadHash: hash });
    await h.work();
    const m = h.providers.state.sentEmails.find((x) => x.idempotencyKey === `delivery:${d.body.id}`);
    expect(m).toBeTruthy();
    expect(m!.from).toBeUndefined(); // the provider uses OPS_EMAIL_FROM
    expect(m!.replyTo).toBeUndefined();
    expect((await h.db.query(`select sender_from from ops.deliveries where id=$1`, [d.body.id])).rows[0].sender_from).toBeNull();
  });
});

describeDb('project updates with the studio sender unset, and with email off', () => {
  let h: Harness;
  let s: S;
  beforeAll(async () => {
    h = await harness({ OPS_EMAIL_FROM: DEFAULT_FROM, OPS_EMAIL_REPLY_TO: 'team-replies@mail.example', OPS_FLAG_EMAIL: '0' });
    s = await setup(h);
  });
  afterAll(async () => { await h?.close(); });

  it('falls back to OPS_EMAIL_FROM, says so in the preview, and with email off approves without sending', async () => {
    const comp = (await s.owner.get(`/api/projects/${s.projectId}/updates/composer`)).body;
    expect(comp.sender).toMatchObject({ from: DEFAULT_FROM, replyTo: 'team-replies@mail.example', studio: false });
    expect(comp.sender.note).toMatch(/OPS_EMAIL_STUDIO_FROM/);
    expect(comp.emailOn).toBe(false);
    const d = await draft(s.owner, s.projectId, { contactId: s.primary, includeProgress: false });
    expect(d.body.preview).toMatchObject({ from: DEFAULT_FROM, replyTo: 'team-replies@mail.example' });
    expect(d.body.preview.text).not.toContain('Status:');
    expect(d.body.senderNote).toMatch(/OPS_EMAIL_FROM/);
    const r = await s.owner.post(`/api/projects/${s.projectId}/updates/${d.body.id}/send`, { payloadHash: d.body.payloadHash });
    expect(r.body).toMatchObject({ status: 'approved', note: 'Email sending is off (OPS_FLAG_EMAIL).' });
    await h.work();
    expect(h.providers.state.sentEmails).toHaveLength(0);
    expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs where kind='delivery.send'`)).rows[0].n).toBe(0);
    expect((await h.db.query(`select sender_from, status from ops.deliveries where id=$1`, [d.body.id])).rows[0]).toEqual({ sender_from: DEFAULT_FROM, status: 'approved' });
  });
});

describe('studio sender settings and the Resend adapter', () => {
  const base = {
    OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32),
    OPS_PROVIDER_MODE: 'sandbox', OPS_FLAG_EMAIL: 'true', OPS_EMAIL_FROM: DEFAULT_FROM, OPS_RESEND_API_KEY: 're_fixture',
    OPS_EMAIL_ALLOWED_RECIPIENTS: 'synthetic@inbox.example', OPS_SITE_ORIGIN: 'https://site.example',
  };

  it('validates the studio addresses only when they are set', () => {
    expect(() => loadOpsConfig(base)).not.toThrow();
    expect(() => loadOpsConfig({ ...base, OPS_EMAIL_STUDIO_FROM: STUDIO, OPS_EMAIL_STUDIO_REPLY_TO: STUDIO_REPLY })).not.toThrow();
    expect(() => loadOpsConfig({ ...base, OPS_EMAIL_STUDIO_FROM: 'not an address' })).toThrow(/OPS_EMAIL_STUDIO_FROM/);
    expect(() => loadOpsConfig({ ...base, OPS_EMAIL_STUDIO_REPLY_TO: 'a@x.example, b@x.example' })).toThrow(/OPS_EMAIL_STUDIO_REPLY_TO/);
    // Nothing new is needed with email off or in fixture mode.
    expect(() => loadOpsConfig({ ...base, OPS_PROVIDER_MODE: 'fixture', OPS_FLAG_EMAIL: 'false' })).not.toThrow();
    expect(isMailbox('Made by Marq Studio <studio@madebymarquez.example>')).toBe(true);
    expect(isMailbox('studio@x.example\r\nBcc: y@x.example')).toBe(false);
  });

  it('sends a project update from the studio sender; the sandbox allowlist still refuses other recipients', async () => {
    const cfg = loadOpsConfig({ ...base, OPS_EMAIL_STUDIO_FROM: STUDIO, OPS_EMAIL_STUDIO_REPLY_TO: STUDIO_REPLY });
    const calls: Array<{ body: string }> = [];
    const f = (async (_url: string, init: RequestInit) => { calls.push({ body: String(init.body) }); return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }); }) as unknown as typeof fetch;
    const email = buildProviders(cfg, f).email;
    const sender = studioSender(cfg);
    await email.send({ to: 'synthetic@inbox.example', subject: 'Update', text: 'Body', idempotencyKey: 'delivery:1', from: sender.from!, replyTo: sender.replyTo! });
    expect(JSON.parse(calls[0].body)).toMatchObject({ from: STUDIO, reply_to: STUDIO_REPLY });
    await email.send({ to: 'synthetic@inbox.example', subject: 'Other', text: 'Body', idempotencyKey: 'delivery:2' });
    expect(JSON.parse(calls[1].body).from).toBe(DEFAULT_FROM);
    await expect(email.send({ to: 'real.client@example.com', subject: 'Update', text: 'Body', idempotencyKey: 'delivery:3', from: STUDIO })).rejects.toThrow(/OPS_EMAIL_ALLOWED_RECIPIENTS/);
    expect(calls).toHaveLength(2);
  });
});
