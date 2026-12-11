import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// W4 §10: client portal v2 (Home, Progress, Numbers, Help). Strict client
// isolation, version-specific audited approvals, tickets with attachments,
// verified numbers or "Not available", and the owner's read-only View as
// client. Synthetic companies only.

describeDb('client portal v2', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientA: Session;
  let clientB: Session;
  let a: string;
  let b: string;
  let v1: string;
  let v2: string;
  let bVersion: string;

  async function deliverable(clientId: string, title: string, versions: number) {
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'Build','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    const p = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Website',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    const art = (await h.db.query(`insert into ops.artifacts (organization_id, client_id, project_id, title, kind) values ($1,$2,$3,$4,'deliverable') returning id`, [h.orgId, clientId, p, title])).rows[0].id;
    const ids: string[] = [];
    for (let n = 1; n <= versions; n++) {
      const key = `orgs/${h.orgId}/clients/${clientId}/art/${art}/v${n}.png`;
      await h.providers.storage.put(key, Buffer.from(`png-${title}-${n}`), 'image/png');
      ids.push((await h.db.query(`insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, storage_key, content_hash, byte_size, mime_type, created_by, created_by_kind, summary)
          values ($1,$2,$3,$4,$5,$6,10,'image/png',$7,'user','Home page, mobile') returning id`, [h.orgId, clientId, art, n, key, `h${n}`, owner.membershipId])).rows[0].id);
    }
    // An approved plan with purchased milestones (and an internal budget the client must never see).
    const pv = (await h.db.query(`insert into ops.plan_versions (organization_id, client_id, project_id, version, status, content_hash, created_by, budget_minor, currency, strategy)
        values ($1,$2,$3,1,'approved','x',$4, 999999,'usd','INTERNAL STRATEGY NOTE') returning id`, [h.orgId, clientId, p, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, progress, budget_minor) values ($1,$2,'site','Website launch',100, 777777), ($1,$2,'seo','Search foundation',50, 888888)`, [h.orgId, pv]);
    await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'INTERNAL TASK TITLE','manual',$4)`, [h.orgId, clientId, p, owner.membershipId]);
    return { project: p, versions: ids };
  }

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    owner = await h.user('pv-owner@example.test', 'owner');
    manager = await h.user('pv-manager@example.test', 'manager');
    staff = await h.user('pv-staff@example.test', 'staff');
    a = (await owner.post('/api/clients', { name: 'Synthetic Bakery' })).body.id;
    b = (await owner.post('/api/clients', { name: 'Synthetic Florist' })).body.id;
    clientA = await h.user('pv-a@example.test', 'client', { clientId: a });
    clientB = await h.user('pv-b@example.test', 'client', { clientId: b });
    [v1, v2] = (await deliverable(a, 'Home page design', 2)).versions;
    [bVersion] = (await deliverable(b, 'Florist logo', 1)).versions;
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('team side: only owner and managers publish; staff without access get 404, with access 403', async () => {
    expect((await staff.post(`/api/clients/${a}/portal/reviews`, { artifactVersionId: v1, title: 'Home page' })).status).toBe(404);
    await owner.stepUp();
    expect((await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId: a, grant: true })).status).toBe(200);
    expect((await staff.post(`/api/clients/${a}/portal/reviews`, { artifactVersionId: v1, title: 'Home page' })).status).toBe(403);
    // Another client's version cannot be put in front of this client.
    expect((await owner.post(`/api/clients/${a}/portal/reviews`, { artifactVersionId: bVersion, title: 'Wrong' })).status).toBe(404);
    expect((await owner.post(`/api/clients/${a}/portal/reviews`, { artifactVersionId: v1, title: 'Home page design' })).status).toBe(200);
    expect((await manager.post(`/api/clients/${a}/portal/changelog`, { what: 'Faster home page', why: 'Images were too large for phones.' })).status).toBe(200);
    expect((await manager.post(`/api/clients/${a}/portal/changelog`, { what: 'Draft note', visible: false })).status).toBe(200);
    expect((await manager.put(`/api/clients/${a}/portal/weekly-update`, { weekOf: '2026-12-07', body: 'Home page design is ready for your approval.' })).status).toBe(200);
    expect((await manager.post(`/api/clients/${a}/portal/resources`, { kind: 'video', title: 'How to edit your hours', url: 'http://insecure.example' })).status).toBe(400);
    expect((await manager.post(`/api/clients/${a}/portal/resources`, { kind: 'video', title: 'How to edit your hours', url: 'https://videos.example/hours' })).status).toBe(200);
  });

  it('a client sees only their own company: approvals, progress, change log; nothing internal', async () => {
    const r = await clientA.get('/api/portal/v2');
    expect(r.status).toBe(200);
    const d = r.body;
    expect(d.client.name).toBe('Synthetic Bakery');
    expect(d.readOnly).toBe(false);
    expect(d.approvals).toHaveLength(1);
    expect(d.approvals[0]).toMatchObject({ title: 'Home page design', version: 1, previewable: true, artifactVersionId: v1 });
    expect(d.progress.overall).toBe(75);
    expect(d.progress.milestones.map((m: { title: string; done: boolean }) => `${m.title}:${m.done}`)).toEqual(expect.arrayContaining(['Website launch:true', 'Search foundation:false']));
    expect(d.changelog.map((c: { what: string }) => c.what)).toEqual(['Faster home page']);
    expect(d.weeklyUpdate.body).toMatch(/ready for your approval/);
    expect(d.resources).toHaveLength(1);
    expect(d.team.growthManager).toMatchObject({ kind: 'ai', active: false });
    const json = JSON.stringify(d);
    for (const s of ['INTERNAL TASK TITLE', 'INTERNAL STRATEGY NOTE', '999999', '777777', 'budget', 'margin', b, 'Florist']) expect(json).not.toContain(s);
    const other = (await clientB.get('/api/portal/v2')).body;
    expect(other.client.name).toBe('Synthetic Florist');
    expect(other.approvals).toEqual([]);
    expect(JSON.stringify(other)).not.toContain('Bakery');
  });

  it('client B cannot read or decide client A’s approval, file, ticket or attachment', async () => {
    const rid = (await clientA.get('/api/portal/v2')).body.approvals[0].id;
    expect((await clientB.get(`/api/portal/v2/reviews/${rid}/file`)).status).toBe(404);
    expect((await clientB.post(`/api/portal/v2/reviews/${rid}`, { decision: 'approve', artifactVersionId: v1 })).status).toBe(404);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='portal.review_decide' and outcome='denied' and subject_id=$1`, [rid])).rows[0].n).toBe(1);
    // A client cannot use the owner's View as client.
    expect((await clientB.get(`/api/portal/v2?as=${a}`)).status).toBe(404);
    // A client cannot reach the team side.
    expect((await clientA.get(`/api/clients/${a}/portal`)).status).toBe(403);
  });

  it('approvals are version-specific and audited; requesting changes needs want / avoid / prefer', async () => {
    const d = (await clientA.get('/api/portal/v2')).body;
    const rid = d.approvals[0].id;
    const file = await h.app.inject({ method: 'GET', url: `/api/portal/v2/reviews/${rid}/file`, headers: { cookie: clientA.cookie } });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.body).toBe('png-Home page design-1');
    expect((await clientA.post(`/api/portal/v2/reviews/${rid}`, { decision: 'changes', artifactVersionId: v1, want: 'Bigger photo' })).status).toBe(400);
    // The team moves on to version 2: version 1's request is superseded and a decision on it is refused.
    expect((await owner.post(`/api/clients/${a}/portal/reviews`, { artifactVersionId: v2, title: 'Home page design' })).status).toBe(200);
    const stale = await clientA.post(`/api/portal/v2/reviews/${rid}`, { decision: 'approve', artifactVersionId: v1 });
    expect(stale.status).toBe(409);
    const now = (await clientA.get('/api/portal/v2')).body.approvals;
    expect(now).toHaveLength(1);
    expect(now[0].version).toBe(2);
    expect((await clientA.post(`/api/portal/v2/reviews/${now[0].id}`, { decision: 'approve', artifactVersionId: v1 })).body.code).toBe('stale_version');
    const ch = await clientA.post(`/api/portal/v2/reviews/${now[0].id}`, { decision: 'changes', artifactVersionId: v2, want: 'Bigger photo of the bread', avoid: 'Dark backgrounds', prefer: 'Warm cream tones', element: 'Hero image' });
    expect(ch.status).toBe(200);
    expect(ch.body.ticketId).toBeTruthy();
    expect((await clientA.post(`/api/portal/v2/reviews/${now[0].id}`, { decision: 'approve', artifactVersionId: v2 })).status).toBe(409);
    const audit = (await h.db.query(`select action, metadata from ops.audit_events where action like 'portal.review_%' and outcome='succeeded' order by occurred_at`)).rows;
    expect(audit.map((x) => x.action)).toEqual(['portal.review_request', 'portal.review_request', 'portal.review_changes']);
    expect(audit[2].metadata.artifact_version_id).toBe(v2);
  });

  it('help: tickets with attachments, the team replies, the client resolves; AI is labelled and inactive', async () => {
    const png = Buffer.from('fake-png-bytes').toString('base64');
    expect((await clientA.post('/api/portal/v2/tickets', { kind: 'change_request', title: 'New hours', body: 'Change hours', want: 'Open at 7' })).status).toBe(400);
    expect((await clientA.post('/api/portal/v2/tickets', { kind: 'help', title: 'x', body: 'y', attachment: { filename: '../etc/passwd', mime: 'image/png', base64: png } })).status).toBe(400);
    const t = await clientA.post('/api/portal/v2/tickets', { kind: 'bug', title: 'Menu link broken', body: 'The menu link on mobile goes nowhere.', attachment: { filename: 'screen.png', mime: 'image/png', base64: png } });
    expect(t.status).toBe(200);
    const d = (await clientA.get('/api/portal/v2')).body;
    const ticket = d.tickets.find((x: { id: string }) => x.id === t.body.id);
    expect(ticket).toMatchObject({ kind: 'bug', escalated: true, status: 'open' });
    const msg = ticket.messages[0];
    expect(msg.attachment_name).toBe('screen.png');
    expect((await clientB.get(`/api/portal/v2/messages/${msg.id}/file`)).status).toBe(404);
    expect((await clientB.post(`/api/portal/v2/tickets/${t.body.id}/messages`, { body: 'peek' })).status).toBe(404);
    const dl = await h.app.inject({ method: 'GET', url: `/api/portal/v2/messages/${msg.id}/file`, headers: { cookie: clientA.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('fake-png-bytes');
    // Team reply (staff with access may reply; it marks the ticket answered).
    expect((await staff.post(`/api/clients/${a}/portal/tickets/${t.body.id}/messages`, { body: 'Fixed: the link now opens the menu.' })).status).toBe(200);
    const after = (await clientA.get('/api/portal/v2')).body.tickets.find((x: { id: string }) => x.id === t.body.id);
    expect(after.status).toBe('answered');
    expect(after.messages.map((m: { author: string }) => m.author)).toEqual(['You', 'Made by Marq']);
    expect((await clientA.post(`/api/portal/v2/tickets/${t.body.id}/resolve`, {})).status).toBe(200);
    expect((await clientB.post(`/api/portal/v2/tickets/${t.body.id}/resolve`, {})).status).toBe(404);
    const team = (await manager.get(`/api/clients/${a}/portal`)).body;
    expect(team.tickets.length).toBeGreaterThanOrEqual(2);
  });

  it('numbers: "Not available" until verified numbers exist; revenue needs the owner with step-up; period filter', async () => {
    let n = (await clientA.get('/api/portal/v2?period=30')).body.numbers;
    expect(n.inquiries.total).toBeNull();
    expect(n.inquiries.reason).toMatch(/^Not available/);
    const today = new Date().toISOString().slice(0, 10);
    expect((await manager.put(`/api/clients/${a}/portal/metrics`, { metric: 'inquiries', periodStart: today, value: 14, source: 'Website form submissions (CRM)' })).status).toBe(200);
    expect((await manager.put(`/api/clients/${a}/portal/metrics`, { metric: 'revenue_minor', periodStart: today, value: 120000, source: 'Client POS export' })).status).toBe(403);
    expect((await staff.put(`/api/clients/${a}/portal/metrics`, { metric: 'inquiries', periodStart: today, value: 99, source: 'x' })).status).toBe(403);
    await owner.stepUp();
    expect((await owner.put(`/api/clients/${a}/portal/metrics`, { metric: 'revenue_minor', periodStart: today, value: 120000, source: 'Client POS export' })).status).toBe(200);
    expect((await owner.put(`/api/clients/${a}/portal/metrics`, { metric: 'inquiries', periodStart: '2025-01-06', value: 5, source: 'Website form submissions (CRM)' })).status).toBe(200);
    n = (await clientA.get('/api/portal/v2?period=30')).body.numbers;
    expect(n.inquiries).toMatchObject({ total: 14, source: 'Website form submissions (CRM)' });
    expect(n.revenueMinor.total).toBe(120000);
    expect(n.appointments.total).toBeNull();
    expect((await clientA.get('/api/portal/v2?period=365')).body.numbers.inquiries.total).toBe(14);
    expect((await clientB.get('/api/portal/v2?period=365')).body.numbers.inquiries.total).toBeNull();
  });

  it('View as client: owner only, read-only, audited', async () => {
    const r = await owner.get(`/api/portal/v2?as=${a}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ viewAs: true, readOnly: true, client: { name: 'Synthetic Bakery' } });
    expect((await manager.get(`/api/portal/v2?as=${a}`)).status).toBe(404);
    expect((await staff.get(`/api/portal/v2?as=${a}`)).status).toBe(404);
    // Writes are never possible while viewing as a client.
    const rid = (await owner.get(`/api/portal/v2?as=${a}`)).body.decided[0]?.id ?? r.body.approvals[0]?.id;
    expect((await owner.post(`/api/portal/v2/tickets`, { kind: 'help', title: 'x', body: 'y' })).status).toBe(403);
    if (rid) expect((await owner.post(`/api/portal/v2/reviews/${rid}`, { decision: 'approve', artifactVersionId: v2 })).status).toBe(403);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='portal.view_as' and outcome='allowed' and subject_id=$1`, [a])).rows[0].n).toBeGreaterThanOrEqual(2);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='portal.view_as' and outcome='denied'`)).rows[0].n).toBeGreaterThanOrEqual(2);
  });

  it('the original portal projection still works for the client', async () => {
    const r = await clientA.get('/api/portal');
    expect(r.status).toBe(200);
    expect(r.body.client).toBe('Synthetic Bakery');
  });
});
