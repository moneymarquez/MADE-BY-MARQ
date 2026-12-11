import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// W2 (master brief §6-§8): onboarding stages derived from records, the
// server-side activation gate (negatives first), Growth Manager + War Room
// at activation, Studio read models over the one task queue, owner
// takeover/return without overwriting, lessons waiting for Academy review,
// the four Scaling Map views and authorization (staff scope, other org).

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('onboarding lifecycle and Studio', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let other: Session;
  let n = 0;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@studio.test', 'owner');
    manager = await h.user('manager@studio.test', 'manager');
    staff = await h.user('staff@studio.test', 'staff');
    other = await h.user('owner@other-agency.test', 'owner', { orgId: h.org2Id });
  });
  afterAll(async () => { await h?.close(); });

  type Facts = { proposal?: boolean; payment?: boolean; countersign?: boolean; onboarding?: boolean };
  /** A profile created through the API, with commercial facts stored the way the lifecycle stores them. */
  async function profileWith(s: Facts) {
    const name = `Studio Co ${++n}`;
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: name, contactName: 'Pat Doe', contactEmail: `pat${n}@studio.example`, origin: 'cold_call' }), 'create profile');
    const e = p.engagementId as string;
    const q = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, p.clientId, e];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,$4,'usd','[]',100000,'Scope','h1','h1',$5,$6,$7) returning id`,
      [...base, s.proposal ? 'accepted' : 'approved', s.proposal ? 'h1' : null, s.proposal ? new Date() : null, owner.membershipId]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,$5,'tpl','1','[]','h2','fixture','fixture','fixture',now(),$6,$7,$7) returning id`,
      [...base, pv, s.countersign ? 'countersigned' : 'client_signed', s.countersign ? new Date() : null, owner.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
                        values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),$3,$4,false) returning id`,
      [h.orgId, sc, s.payment ? 'paid' : 'open', s.payment ? new Date() : null]);
    await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',$4) returning id`, [...base, s.onboarding ? new Date() : null]);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [e]);
    return { e, clientId: p.clientId as string, name };
  }
  const activate = (s: Session, e: string, body: unknown = { confirm: true }) => s.post(`/api/onboarding/profiles/${e}/activate`, body);
  const count = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0].n as number;

  it('create profile: lead conversion makes a profile with seven derived stages and never a project', async () => {
    const r = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Cold Call Bakery', contactEmail: 'owner@coldcall.example', origin: 'cold_call', note: 'Called from the Brooklyn list.' }));
    const prof = ok(await manager.get(`/api/onboarding/profiles/${r.engagementId}`));
    expect(prof.stages.map((s: any) => s.label)).toEqual(['Client profile created', 'Discovery chat', 'Questionnaire completed', 'Business plan & mockups', 'Proposal', 'Contract & payment', 'Activate project']);
    expect(prof.stages.map((s: any) => s.state)).toEqual(['done', 'next', 'pending', 'pending', 'pending', 'pending', 'pending']);
    expect(prof.notes.map((x: any) => x.body)).toContain('Called from the Brooklyn list.');
    expect(await count(`select count(*)::int n from ops.projects where engagement_id=$1`, [r.engagementId])).toBe(0);
    expect(await count(`select count(*)::int n from ops.project_activations where engagement_id=$1`, [r.engagementId])).toBe(0);
    const list = ok(await manager.get('/api/onboarding/profiles'));
    expect(list.profiles.find((p: any) => p.engagementId === r.engagementId)).toMatchObject({ name: 'Cold Call Bakery', next: 'discovery', doneCount: 1 });
    // Staff cannot create profiles; a bad origin is a 400.
    expect((await staff.post('/api/onboarding/profiles', { businessName: 'X', origin: 'scratch' })).status).toBe(403);
    expect((await manager.post('/api/onboarding/profiles', { businessName: 'X', origin: 'website' })).status).toBe(400);
  });

  it('discovery, versioned business plan and proposal readiness come from records', async () => {
    const { e } = await profileWith({});
    ok(await owner.post(`/api/onboarding/profiles/${e}/discovery`, { topic: 'liked', body: 'Liked the dark green palette of the competitor site.' }));
    let prof = ok(await owner.get(`/api/onboarding/profiles/${e}`));
    expect(prof.stages[1].state).toBe('done');
    expect(prof.proposalReadiness.score).toBe(10 + 15); // contact + discovery
    const v1 = ok(await owner.post(`/api/onboarding/profiles/${e}/plan`, { basedOnVersion: 0, sections: { identity: 'Family-owned bakery, two owners.', objectives: 'Double catering orders.' }, changeSummary: 'First draft' }));
    expect(v1.version).toBe(1);
    // Stale edit is refused; unknown sections are refused.
    expect((await owner.post(`/api/onboarding/profiles/${e}/plan`, { basedOnVersion: 0, sections: {}, changeSummary: 'x' })).body.code).toBe('stale');
    expect((await owner.post(`/api/onboarding/profiles/${e}/plan`, { basedOnVersion: 1, sections: { pricing_hack: 'x' }, changeSummary: 'x' })).status).toBe(400);
    // Staff may edit but not mark ready.
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId: prof.engagement.clientId, grant: true }));
    expect((await staff.post(`/api/onboarding/profiles/${e}/plan`, { basedOnVersion: 1, sections: {}, changeSummary: 'x', markReady: true })).status).toBe(403);
    const v2 = ok(await owner.post(`/api/onboarding/profiles/${e}/plan`, { basedOnVersion: 1, sections: { risks: 'Seasonality.' }, changeSummary: 'Ready to present', markReady: true }));
    expect(v2).toMatchObject({ version: 2, status: 'ready' });
    prof = ok(await owner.get(`/api/onboarding/profiles/${e}`));
    expect(prof.plan.latest.sections).toMatchObject({ identity: 'Family-owned bakery, two owners.', risks: 'Seasonality.' });
    expect(prof.stages[3].state).toBe('done');
    expect(prof.stages[2].state).toBe('next'); // questionnaire still missing
    const plan = prof.proposalReadiness.criteria.find((c: any) => c.key === 'plan_sections');
    expect(plan.detail).toBe('3 of 14 sections');
    expect(prof.proposalReadiness.score).toBe(10 + 15 + Math.round(25 * 3 / 14) + 15);
  });

  it('questionnaire link needs an owner review first and stays an unsent draft', async () => {
    const { e } = await profileWith({});
    const prof = ok(await owner.get(`/api/onboarding/profiles/${e}`));
    const contact = prof.contacts[0].id;
    // A published version to review (the legacy website set is created on demand).
    const tpl = ok(await owner.post('/api/questionnaires', { key: `discovery-${n}`, name: 'Discovery', questions: [{ key: 'goal', prompt: 'What is your main goal?', type: 'text' }] }));
    const versionId = tpl.versionId ?? tpl.id;
    ok(await owner.post(`/api/questionnaires/versions/${versionId}/publish`, {}));
    const before = await owner.post(`/api/onboarding/profiles/${e}/questionnaire-link`, { versionId, contactId: contact });
    expect(before.status).toBe(409);
    expect(before.body.code).toBe('not_reviewed');
    expect((await staff.post(`/api/onboarding/profiles/${e}/questionnaire-review`, { versionId })).status).toBe(404); // no access to this client
    ok(await owner.post(`/api/onboarding/profiles/${e}/questionnaire-review`, { versionId, note: 'One clear question at a time.' }));
    const link = ok(await owner.post(`/api/onboarding/profiles/${e}/questionnaire-link`, { versionId, contactId: contact }));
    expect(link.sent).toBe(false);
    expect(link.url).toBeUndefined();
    const d = (await h.db.query(`select status from ops.deliveries where id=$1`, [link.deliveryId])).rows[0];
    expect(d.status).toBe('draft');
  });

  it('activation gate: refused for every missing requirement, for non-owners and on lead conversion', async () => {
    for (const [missing, facts] of [
      ['proposal_accepted', { payment: true, countersign: true, onboarding: true }],
      ['payment_verified', { proposal: true, countersign: true, onboarding: true }],
      ['countersigned', { proposal: true, payment: true, onboarding: true }],
      ['onboarding_complete', { proposal: true, payment: true, countersign: true }],
    ] as const) {
      const { e } = await profileWith(facts);
      const r = await activate(owner, e);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('not_ready');
      expect(r.body.details.missing).toEqual([missing]);
      expect(await count(`select count(*)::int n from ops.projects where engagement_id=$1`, [e])).toBe(0);
    }
    const { e } = await profileWith({ proposal: true, payment: true, countersign: true, onboarding: true });
    // Managers and staff cannot activate even when ready; the denial is audited.
    expect((await activate(manager, e)).status).toBe(403);
    expect((await activate(staff, e)).status).toBe(404);
    expect((await other.post(`/api/onboarding/profiles/${e}/activate`, { confirm: true })).status).toBe(404);
    // No explicit confirmation = 400.
    expect((await activate(owner, e, {})).status).toBe(400);
    expect((await activate(owner, e, { confirm: false })).status).toBe(400);
    expect(await count(`select count(*)::int n from ops.audit_events where action='project.activate' and outcome='denied' and subject_id=$1`, [e])).toBeGreaterThanOrEqual(1);
    expect(await count(`select count(*)::int n from ops.project_activations where engagement_id=$1`, [e])).toBe(0);
  });

  it('owner activation creates the project, a pending Growth Manager and a War Room; idempotent', async () => {
    const { e, name } = await profileWith({ proposal: true, payment: true, countersign: true, onboarding: true });
    const a = ok(await activate(owner, e));
    expect(a.replayed).toBe(false);
    const again = ok(await activate(owner, e));
    expect(again).toMatchObject({ replayed: true, projectId: a.projectId });
    const gm = (await h.db.query(`select a.status, a.model_policy, f.role_key, a.name from ops.growth_managers g join ops.agent_identities a on a.id=g.agent_id join ops.role_folders f on f.id=a.role_folder_id where g.project_id=$1`, [a.projectId])).rows;
    expect(gm).toEqual([{ status: 'pending', model_policy: 'fixture', role_key: 'growth-manager', name: `Growth Manager · ${name}` }]);
    const notes = (await h.db.query(`select author_kind, kind from ops.ai_messages where thread_id=$1`, [a.warRoomThreadId])).rows;
    expect(notes).toEqual([{ author_kind: 'system', kind: 'system' }]);
    const prof = ok(await owner.get(`/api/onboarding/profiles/${e}`));
    expect(prof.stages.every((s: any) => s.state === 'done' || s.key === 'discovery' || s.key === 'questionnaire' || s.key === 'plan')).toBe(true);
    expect(prof.stages[6].state).toBe('done');
    expect(prof.activation.override).toBe(false);
    const g = ok(await owner.get(`/api/studio/projects/${a.projectId}/growth`));
    expect(g.manager.status).toBe('pending');
    expect(g.lastReview.available).toBe(false);
    expect(g.leads).toMatchObject({ available: false });
  });

  it('exceptional override: owner + step-up + reason waives only payment/countersign; audited', async () => {
    const hard = await profileWith({ payment: true, countersign: true, onboarding: true });
    const r1 = await activate(owner, hard.e, { confirm: true, override: { reason: 'Client paid in cash at the meeting', waive: ['payment_verified'] } });
    expect(r1.status).toBe(409);
    expect(r1.body.code).toBe('not_overridable');
    const { e } = await profileWith({ proposal: true, countersign: true, onboarding: true });
    // Owner without a fresh step-up is refused.
    const owner2 = await h.user('owner2@studio.test', 'owner');
    await h.db.query(`update ops.sessions set stepped_up_at=null where user_id=$1`, [owner2.userId]);
    const r2 = await activate(owner2, e, { confirm: true, override: { reason: 'Client paid by bank transfer on 3 Dec', waive: ['payment_verified'] } });
    expect(r2.status).toBe(401);
    expect((await activate(owner, e, { confirm: true, override: { reason: 'short', waive: ['payment_verified'] } })).status).toBe(400);
    expect((await activate(manager, e, { confirm: true, override: { reason: 'Client paid by bank transfer on 3 Dec', waive: ['payment_verified'] } })).status).toBe(403);
    const a = ok(await activate(owner, e, { confirm: true, override: { reason: 'Client paid by bank transfer on 3 Dec', waive: ['payment_verified'] } }));
    const row = (await h.db.query(`select override, override_reason from ops.project_activations where id=$1`, [a.activationId])).rows[0];
    expect(row).toEqual({ override: true, override_reason: 'Client paid by bank transfer on 3 Dec' });
    expect(await count(`select count(*)::int n from ops.audit_events where action='project.requirement_waived' and subject_id=$1 and outcome='succeeded'`, [e])).toBe(1);
    expect(await count(`select count(*)::int n from ops.audit_events where action='project.activate' and outcome='succeeded' and (metadata->>'override')::boolean`, [])).toBeGreaterThanOrEqual(1);
  });

  it('Studio: departments, attention and progress are counted from tasks; takeover/return keeps edits; lessons wait for review', async () => {
    const { e } = await profileWith({ proposal: true, payment: true, countersign: true, onboarding: true });
    const { projectId } = ok(await activate(owner, e));
    let page = ok(await owner.get(`/api/studio/projects/${projectId}`));
    expect(page.progress).toMatchObject({ total: 0, percent: null });
    const mk = async (title: string, dependsOn: string[] = []) => ok(await manager.post(`/api/projects/${projectId}/tasks`, { title, dependsOn })).id as string;
    const brand = await mk('Brand identity');
    const home = await mk('Homepage design', [brand]);
    const audit = await mk('Technical SEO audit');
    const loose = await mk('Kickoff call notes');
    ok(await manager.post(`/api/studio/tasks/${brand}/department`, { department: 'design' }));
    ok(await manager.post(`/api/studio/tasks/${home}/department`, { department: 'design' }));
    ok(await manager.post(`/api/studio/tasks/${audit}/department`, { department: 'seo' }));
    expect((await staff.post(`/api/studio/tasks/${audit}/department`, { department: 'seo' })).status).toBe(404);
    const ver = async (id: string) => (await h.db.query(`select version from ops.tasks where id=$1`, [id])).rows[0].version as number;
    ok(await manager.post(`/api/tasks/${brand}/move`, { status: 'done', expectedVersion: await ver(brand) }));
    ok(await manager.post(`/api/tasks/${audit}/move`, { status: 'in_review', expectedVersion: await ver(audit) }));
    page = ok(await owner.get(`/api/studio/projects/${projectId}`));
    expect(page.progress).toMatchObject({ done: 1, total: 4, percent: 25 });
    const design = page.departments.find((d: any) => d.key === 'design');
    expect([design.completed.map((x: any) => x.title), design.current.length, design.waiting.map((x: any) => x.title)]).toEqual([['Brand identity'], 0, ['Homepage design']]);
    expect(page.departments.find((d: any) => d.key === 'seo').current.map((x: any) => x.title)).toEqual(['Technical SEO audit']);
    expect(page.working).toBe(1);
    expect(page.unassignedDepartment.map((x: any) => x.id)).toEqual([loose]);
    expect(page.attention.map((a: any) => [a.title, a.support])).toEqual([['Technical SEO audit', 'SEO · Ready for your review']]);
    const ov = ok(await owner.get('/api/studio'));
    expect(ov.projects.find((p: any) => p.id === projectId)).toMatchObject({ activated: true, working: 1, attentionCount: 1 });
    const seo = ok(await owner.get('/api/studio/departments/seo'));
    expect(seo.segments.find((s: any) => s.key === 'review').count).toBeGreaterThanOrEqual(1);
    expect(seo.production.some((t: any) => t.id === audit)).toBe(true);
    expect(ok(await owner.get('/api/studio/departments/seo?status=done')).production.some((t: any) => t.id === audit)).toBe(false);
    expect((await owner.get('/api/studio/departments/sales')).status).toBe(400);

    // Takeover: owner only; snapshot preserved; edits kept on return.
    expect((await manager.post(`/api/studio/tasks/${home}/takeover`, { reason: 'Client wants a different hero' })).status).toBe(403);
    // An agent run queued on the job is cancelled by the takeover (run 2).
    const gmAgent = (await h.db.query(`select agent_id from ops.growth_managers where project_id=$1`, [projectId])).rows[0].agent_id;
    const queued = (await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, task_id, capability, model, prompt_version, status, stage, idempotency_key)
       values ($1,$2,$3,$4,'draft_task_output','fixture','v1','proposed','queued','takeover-test') returning id`, [h.orgId, gmAgent, projectId, home])).rows[0].id;
    const tk = ok(await owner.post(`/api/studio/tasks/${home}/takeover`, { reason: 'Client wants a different hero' }));
    expect(tk.cancelledAgentRuns).toBe(1);
    expect((await h.db.query(`select stage, cancel_reason from ops.agent_runs where id=$1`, [queued])).rows[0]).toMatchObject({ stage: 'cancelled', cancel_reason: expect.stringMatching(/took the job over/) });
    expect((await owner.post(`/api/studio/tasks/${home}/takeover`, { reason: 'Again please' })).body.code).toBe('already_taken_over');
    const view = ok(await owner.get(`/api/studio/takeovers/${tk.takeoverId}`));
    expect(view.snapshot.title).toBe('Homepage design');
    expect((await owner.post(`/api/studio/takeovers/${tk.takeoverId}/edit`, { title: 'Homepage design (photo hero)', expectedVersion: 1, why: 'x y z' })).body.code).toBe('stale');
    ok(await owner.post(`/api/studio/takeovers/${tk.takeoverId}/edit`, { title: 'Homepage design (photo hero)', description: 'Use the bakery storefront photo.', expectedVersion: view.task.version, why: 'Client feedback on call' }));
    const lesson = ok(await owner.post(`/api/studio/takeovers/${tk.takeoverId}/lessons`, { scope: 'department', body: 'Ask for real storefront photos before designing heroes.' }));
    expect(lesson.status).toBe('in_review');
    ok(await owner.post(`/api/studio/takeovers/${tk.takeoverId}/lessons`, { scope: 'client', body: 'This client prefers real photos over illustrations.' }));
    expect((await manager.post(`/api/studio/takeovers/${tk.takeoverId}/return`, { note: 'nope' })).status).toBe(403);
    const back = ok(await owner.post(`/api/studio/takeovers/${tk.takeoverId}/return`, { note: 'Edited the brief; continue from here.' }));
    expect(back.restoredAssignee).toBe(true);
    const t = (await h.db.query(`select title, description, assignee_id from ops.tasks where id=$1`, [home])).rows[0];
    expect(t).toEqual({ title: 'Homepage design (photo hero)', description: 'Use the bakery storefront photo.', assignee_id: null });
    expect((await owner.post(`/api/studio/takeovers/${tk.takeoverId}/return`, { note: 'twice' })).body.code).toBe('returned');
    const ls = ok(await owner.get('/api/studio/lessons'));
    expect(ls.filter((l: any) => l.status === 'in_review').map((l: any) => [l.scope, l.department])).toEqual(expect.arrayContaining([['department', 'design'], ['client', null]]));
    expect((await staff.get('/api/studio/lessons')).status).toBe(403);
    const msgs = (await h.db.query(`select body from ops.ai_messages m join ops.ai_threads t on t.id=m.thread_id where t.project_id=$1 order by m.seq`, [projectId])).rows.map((r: any) => r.body);
    expect(msgs.some((b: string) => b.startsWith('The owner took over'))).toBe(true);
    expect(msgs.some((b: string) => b.startsWith('The owner returned'))).toBe(true);

    // Scaling Map four views from the same records.
    ok(await owner.post(`/api/studio/tasks/${home}/notes`, { body: 'Hero photo approved by phone.' }));
    const map = ok(await owner.get(`/api/studio/projects/${projectId}/map`));
    expect(map.header.progress).toMatchObject({ done: 1, total: 4 });
    expect(map.live.find((x: any) => x.id === home).notes[0].body).toBe('Hero photo approved by phone.');
    expect(map.dependencies.nodes.find((x: any) => x.id === home)).toMatchObject({ depth: 1, dependsOn: [brand] });
    expect(map.dependencies.independent.map((x: any) => x.id)).toEqual(expect.arrayContaining([home, loose]));
    expect(map.warRoom.threadId).toBeTruthy();
    expect(map.warRoom.messages.length).toBeGreaterThanOrEqual(3);
    expect(map.roadmap.otherWork.map((g: any) => g.label)).toEqual(['Design', 'SEO', 'No department']);
  });

  it('authorization: staff see only granted companies, other organizations see nothing', async () => {
    const { e, clientId } = await profileWith({ proposal: true, payment: true, countersign: true, onboarding: true });
    const { projectId } = ok(await activate(owner, e));
    const s2 = await h.user('staff2@studio.test', 'staff');
    expect((await s2.get(`/api/onboarding/profiles/${e}`)).status).toBe(404);
    expect((await s2.get(`/api/studio/projects/${projectId}`)).status).toBe(404);
    expect((await s2.get(`/api/studio/projects/${projectId}/map`)).status).toBe(404);
    expect(ok(await s2.get('/api/studio')).projects.some((p: any) => p.id === projectId)).toBe(false);
    expect(ok(await s2.get('/api/onboarding/profiles')).profiles.some((p: any) => p.engagementId === e)).toBe(false);
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${s2.membershipId}/access`, { clientId, grant: true }));
    expect((await s2.get(`/api/studio/projects/${projectId}`)).status).toBe(200);
    const t = ok(await manager.post(`/api/projects/${projectId}/tasks`, { title: 'Staff job' })).id;
    expect((await s2.post(`/api/studio/tasks/${t}/takeover`, { reason: 'I want this one' })).status).toBe(403);
    for (const url of [`/api/onboarding/profiles/${e}`, `/api/studio/projects/${projectId}`, `/api/studio/projects/${projectId}/growth`, `/api/studio/projects/${projectId}/map`]) {
      expect((await other.get(url)).status).toBe(404);
    }
    expect(ok(await other.get('/api/studio')).projects).toEqual([]);
    expect((await other.post(`/api/studio/tasks/${t}/takeover`, { reason: 'Not my org' })).status).toBe(404);
    // Unknown body fields are refused (strict bodies).
    expect((await owner.post(`/api/studio/tasks/${t}/takeover`, { reason: 'Valid reason', agentId: 'x' })).status).toBe(400);
  });
});
