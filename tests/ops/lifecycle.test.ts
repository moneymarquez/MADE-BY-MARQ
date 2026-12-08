import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';

// A03, B02, B03, C01–C04, D02, D03, E01: the whole lifecycle on fixture
// providers, in order,
// with each gate tried before its prerequisite exists.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('client lifecycle: lead → ongoing service', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientId: string;
  let engagementId: string;
  let contactId: string;
  const st: Record<string, any> = {};

  const eng = async () => (await h.db.query(`select stage, version from ops.engagements where id=$1`, [engagementId])).rows[0] as { stage: string; version: number };
  const go = async (s: Session, to: string, extra: Record<string, unknown> = {}) => s.post(`/api/engagements/${engagementId}/transition`, { to, expectedVersion: (await eng()).version, idempotencyKey: key(), ...extra });
  const decideAll = async (kind: string, approve = true) => {
    await owner.stepUp();
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>;
    const mine = list.filter((a) => a.kind === kind);
    expect(mine.length).toBeGreaterThan(0);
    for (const a of mine) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve, subjectHash: a.subject_hash, reason: approve ? null : 'not yet' }), `decide ${kind}`);
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
  });
  afterAll(async () => { await h?.close(); });

  it('lead intake dedupes and converts into one client + engagement', async () => {
    const a = ok(await manager.post('/api/leads', { businessName: 'Acme Bakery', contactName: 'Ana', contactEmail: 'ana@acme.example', attribution: { channel: 'referral' } }));
    const b = ok(await manager.post('/api/leads', { businessName: 'ACME bakery', contactEmail: 'ANA@acme.example' }));
    expect(b.status).toBe('duplicate');
    expect(b.duplicateOf ?? b.duplicate_of).toBe(a.id);
    // Staff cannot convert.
    expect((await staff.post(`/api/leads/${a.id}/convert`, {})).status).toBe(403);
    const conv = ok(await manager.post(`/api/leads/${a.id}/convert`, {}));
    const again = ok(await manager.post(`/api/leads/${a.id}/convert`, {}));
    expect(again.replayed).toBe(true);
    expect(again.engagementId).toBe(conv.engagementId);
    clientId = conv.clientId;
    engagementId = conv.engagementId;
    contactId = conv.contactId;
    // The lead's contact became the primary contact of the new engagement.
    expect((await h.db.query(`select primary_contact_id from ops.engagements where id=$1`, [engagementId])).rows[0].primary_contact_id).toBe(contactId);
    expect((await eng()).stage).toBe('lead');
  });

  it('staff only see companies they were granted', async () => {
    expect((await staff.get(`/api/clients/${clientId}`)).status).toBe(404);
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
    expect((await staff.get(`/api/clients/${clientId}`)).status).toBe(200);
  });

  it('questionnaire gate: contact, scoped link, autosave, idempotent submit', async () => {
    const v = (await eng()).version;
    ok(await manager.patch(`/api/engagements/${engagementId}`, { expectedVersion: v, nextAction: 'Send questionnaire' }));
    // Stale version is refused.
    expect((await manager.patch(`/api/engagements/${engagementId}`, { expectedVersion: v, nextAction: 'x' })).status).toBe(409);
    ok(await go(manager, 'questionnaire'));
    expect((await go(manager, 'meeting')).status).toBe(409);

    const first = ok(await manager.post(`/api/engagements/${engagementId}/questionnaire-links`, { contactId }));
    const oldTok = first.url.split('#/q/')[1];
    const post = (u: string, body: unknown) => h.app.inject({ method: 'POST', url: u, headers: { origin: h.cfg.publicOrigin, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    const q0 = (await h.app.inject({ method: 'GET', url: `/api/q/${oldTok}` })).json();
    expect((await post(`/api/q/${oldTok}/autosave`, { answers: { [q0.questions[0].key]: 'draft', injected_key: 'dropped' } })).statusCode).toBe(200);
    // Rotating kills the old token and carries the draft forward.
    const link = ok(await manager.post(`/api/questionnaire-links/${first.linkId}/rotate`, {}));
    expect((await h.app.inject({ method: 'GET', url: `/api/q/${oldTok}` })).statusCode).toBe(410);
    const tok = link.url.split('#/q/')[1];
    const load = await h.app.inject({ method: 'GET', url: `/api/q/${tok}` });
    expect(load.statusCode).toBe(200);
    const q = load.json();
    expect(q.answers[q.questions[0].key]).toBe('draft');
    expect(q.answers.injected_key).toBeUndefined();
    const answers = Object.fromEntries(q.questions.map((x: { key: string }) => [x.key, 'answer']));
    const s1 = (await post(`/api/q/${tok}/submit`, { answers })).json();
    const s2 = (await post(`/api/q/${tok}/submit`, { answers })).json();
    expect(s2.replayed).toBe(true);
    expect(s2.submissionId).toBe(s1.submissionId);
    // A guest link cannot reach staff APIs, and cannot be rotated once submitted.
    expect((await h.app.inject({ method: 'GET', url: '/api/clients' })).statusCode).toBe(401);
    expect((await manager.post(`/api/questionnaire-links/${link.linkId}/rotate`, {})).body.code).toBe('submitted');
    await h.work(); // questionnaire.analyze
    ok(await go(manager, 'meeting'));
  });

  it('meeting: DST-correct time zone, idempotent booking, attendance gate', async () => {
    const body = { startsAt: '2027-03-14T15:00:00.000Z', durationMinutes: 30, timezone: 'America/New_York', idempotencyKey: 'appt-key-0001', contactId };
    const a1 = ok(await manager.post(`/api/engagements/${engagementId}/appointments`, body));
    const a2 = ok(await manager.post(`/api/engagements/${engagementId}/appointments`, body));
    expect(a2.replayed).toBe(true);
    expect(a2.id).toBe(a1.id);
    expect((await manager.post(`/api/engagements/${engagementId}/appointments`, { ...body, idempotencyKey: 'appt-key-0002', timezone: 'Mars/Base' })).status).toBe(400);
    await h.work(); // calendar.reserve
    const row = (await h.db.query(`select status, starts_at from ops.appointments where id=$1`, [a1.id])).rows[0];
    expect(row.status).toBe('confirmed');
    expect(new Date(row.starts_at).toISOString()).toBe('2027-03-14T15:00:00.000Z'); // stored in UTC across the DST switch
    expect((await go(manager, 'proposal')).status).toBe(409);
    ok(await manager.post(`/api/appointments/${a1.id}/outcome`, { attended: true, outcome: 'Wants a site rebuild', nextAction: 'Send proposal' }));
    ok(await go(manager, 'proposal'));
  });

  it('proposal: server-priced, owner-approved, accepted by exact hash', async () => {
    const p = ok(await manager.post(`/api/engagements/${engagementId}/proposals`, { currency: 'USD', scope: 'Rebuild', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 300_000 }], paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Final', percent: 50, dueDays: 30 }] }));
    expect(p.totalMinor).toBe(300_000);
    // Client-supplied totals are not part of the schema.
    const tamper = await manager.post(`/api/engagements/${engagementId}/proposals`, { currency: 'USD', scope: 'x', totalMinor: 1, lineItems: [{ description: 'Site', quantity: 1, unitMinor: 300_000 }], paymentPlan: [{ label: 'All', percent: 100, dueDays: 0 }] });
    expect(tamper.status).toBe(400);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    expect((await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId })).body.code).toBe('not_approved');
    const appr = ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    // The manager cannot decide.
    expect((await manager.post(`/api/approvals/${appr.id}/decide`, { approve: true, subjectHash: hash })).status).toBe(403);
    // Wrong hash is refused even for the owner.
    await owner.stepUp();
    expect((await owner.post(`/api/approvals/${appr.id}/decide`, { approve: true, subjectHash: 'f'.repeat(64) })).status).toBe(409);
    await decideAll('proposal');
    expect((await go(manager, 'agreement')).status).toBe(409);
    expect((await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: 'a'.repeat(64), contactId })).body.code).toBe('changed');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId }));
    st.proposalId = p.id;
    ok(await go(manager, 'agreement'));
  });

  it('agreement + payment: signature advances, webhooks dedupe, mismatches never mark paid', async () => {
    const a = ok(await manager.post(`/api/proposals/${st.proposalId}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }));
    st.agreementId = a.id;
    await decideAll('agreement_send');
    await h.work(); // agreement.send
    expect(h.providers.state.submissions.size).toBe(1);
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: a.id }));
    expect((await eng()).stage).toBe('payment');
    await h.work(); // billing.checkout
    const com = ok(await manager.get(`/api/engagements/${engagementId}/commercial`));
    expect(com.installments.map((i: { amount_minor: string }) => Number(i.amount_minor))).toEqual([150_000, 150_000]);
    const inst1 = com.installments[0];
    st.inst1 = inst1;
    expect(inst1.checkout_ref).toBeTruthy();

    // Countersign before payment is refused (and the denial is kept).
    await owner.stepUp();
    expect((await owner.post(`/api/agreements/${a.id}/countersign`, {})).body.code).toBe('unpaid');
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='agreement.countersign' and outcome='denied'`)).rows[0].n).toBe(1);

    const send = (obj: Record<string, unknown>, secret = FIXTURE_STRIPE_SECRET) => {
      const raw = JSON.stringify(obj);
      return h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(secret, raw, Math.floor(Date.now() / 1000)) }, payload: raw });
    };
    const evt = (id: string, over: Record<string, unknown> = {}) => ({ id, type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: inst1.checkout_ref, amount_total: 150_000, currency: 'usd', payment_intent: 'pi_1', metadata: { installment_id: inst1.id }, ...over } } });
    expect((await send(evt('evt_bad'), 'whsec_wrong')).statusCode).toBe(400);
    expect((await send({ ...evt('evt_live'), livemode: true })).json().outcome).toMatch(/mode|rejected|ignored/);
    expect((await send(evt('evt_short', { amount_total: 1 }))).json().outcome).toBe('needs_reconciliation');
    let row = (await h.db.query(`select status from ops.billing_installments where id=$1`, [inst1.id])).rows[0];
    expect(row.status).not.toBe('paid');
    await h.db.query(`update ops.billing_installments set status='open' where id=$1`, [inst1.id]);
    const r1 = (await send(evt('evt_ok'))).json();
    const r2 = (await send(evt('evt_ok'))).json();
    expect(r1.outcome).toBe('applied');
    expect(r2.outcome).toBe('ignored_duplicate');
    row = (await h.db.query(`select status from ops.billing_installments where id=$1`, [inst1.id])).rows[0];
    expect(row.status).toBe('paid');
    // A return URL alone can never unlock countersign: only the receipt did.
    expect((await h.db.query(`select count(*)::int n from ops.provider_receipts where external_id='evt_ok'`)).rows[0].n).toBe(1);
  });

  it('countersign → onboarding exactly once; portal is isolated to its own company', async () => {
    await owner.stepUp();
    ok(await owner.post(`/api/agreements/${st.agreementId}/countersign`, {}));
    expect((await owner.post(`/api/agreements/${st.agreementId}/countersign`, {})).body.replayed).toBe(true);
    expect((await eng()).stage).toBe('onboarding');
    ok(await manager.post(`/api/engagements/${engagementId}/onboarding`, {}));
    const n = (await h.db.query(`select count(*)::int n from ops.onboarding_checklists where engagement_id=$1`, [engagementId])).rows[0].n;
    expect(n).toBe(1);

    const client = await h.user('ana@acme.example', 'client', { clientId });
    const other = ok(await manager.post('/api/clients', { name: 'Other Co' }));
    const intruder = await h.user('intruder@other.example', 'client', { clientId: other.id });
    const home = ok(await client.get('/api/portal'));
    expect(home.client).toBe('Acme Bakery');
    expect(JSON.stringify(home)).not.toMatch(/internal_notes|merchant_account|approved_by/);
    expect((await client.get('/api/clients')).status).toBe(403);
    const ih = ok(await intruder.get('/api/portal'));
    expect(ih.engagements).toEqual([]);
    const clientItems = home.onboarding as Array<{ id: string; key: string }>;
    expect((await intruder.post(`/api/portal/onboarding-items/${clientItems[0].id}`, { note: 'hi' })).status).toBe(404);
    for (const it of clientItems) ok(await client.post(`/api/portal/onboarding-items/${it.id}`, { note: 'done', file: { filename: 'logo.txt', mime: 'text/plain', base64: Buffer.from('logo').toString('base64') } }), 'portal submit');

    const items = ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).onboarding as Array<{ id: string }>;
    expect((await go(manager, 'scaling_project')).status).toBe(409);
    for (const it of items) ok(await manager.post(`/api/onboarding-items/${it.id}`, { status: 'accepted' }));
    ok(await go(manager, 'scaling_project'));
  });

  it('project: plan approval converts milestones to tasks once; evidence and prerequisites enforced', async () => {
    const pr = ok(await manager.post(`/api/engagements/${engagementId}/project`, {}));
    expect(ok(await manager.post(`/api/engagements/${engagementId}/project`, {})).replayed).toBe(true);
    st.projectId = pr.id;
    const plan = ok(await manager.get(`/api/projects/${pr.id}/plan`));
    const latest = plan.versions?.[0]?.version ?? plan.latest?.version ?? 1;
    const rev = ok(await manager.post(`/api/projects/${pr.id}/plan`, { basedOnVersion: latest, objectives: ['More bookings'], baseline: { bookings: 10 }, targets: [{ kpi: 'bookings', from: 10, to: 20 }], strategy: 'Rebuild + SEO', priorities: ['site'], deliverables: ['site'], milestones: [{ key: 'design', title: 'Design' }, { key: 'build', title: 'Build', dependsOn: ['design'] }], changeSummary: 'first plan' }));
    expect((await manager.post(`/api/projects/${pr.id}/plan`, { basedOnVersion: latest, objectives: [], baseline: {}, targets: [], strategy: '', priorities: [], deliverables: [], milestones: [], changeSummary: 'stale' })).status).toBe(409);
    ok(await manager.post(`/api/plans/${rev.id}/submit`, {}));
    expect((await go(manager, 'execution')).status).toBe(409);
    await decideAll('plan');
    const tasks = ok(await manager.get(`/api/tasks?projectId=${pr.id}`)) as Array<{ id: string; title: string; version: number; status: string }>;
    expect(tasks.map((t) => t.title).sort()).toEqual(['Build', 'Design']);
    const build = tasks.find((t) => t.title === 'Build')!;
    expect((await manager.post(`/api/tasks/${build.id}/move`, { status: 'in_progress', expectedVersion: build.version })).status).toBe(409);
    ok(await go(manager, 'execution'));
    st.designTask = tasks.find((t) => t.title === 'Design')!;
  });

  it('release: owner approves a deliverable; the client sees only released files', async () => {
    const av = ok(await staff.post(`/api/projects/${st.projectId}/artifacts`, { title: 'Homepage copy', kind: 'deliverable', content: '# Home', mime: 'text/markdown' }));
    const client = await h.user('ana2@acme.example', 'client', { clientId });
    expect(ok(await client.get('/api/portal')).releases).toEqual([]);
    ok(await staff.post(`/api/artifact-versions/${av.versionId}/submit`, {}));
    ok(await go(manager, 'owner_approval'));
    expect((await go(manager, 'delivery')).status).toBe(409);
    await decideAll('delivery_release');
    const rel = ok(await client.get('/api/portal')).releases;
    expect(rel.length).toBe(1);
    const dl = await client.get(`/api/portal/files/${rel[0].artifact_version_id}`);
    expect(dl.status).toBe(200);
    ok(await go(manager, 'delivery'));
  });

  it('ongoing service: DST-safe cycles, then the final stage', async () => {
    expect((await go(manager, 'ongoing_service')).status).toBe(409);
    const sp = ok(await manager.post(`/api/projects/${st.projectId}/service`, { cadence: 'weekly', checklist: ['Health check'], timezone: 'America/New_York', anchorDate: '2027-03-08' }));
    ok(await manager.post(`/api/service/${sp.id}/status`, { status: 'active' }));
    for (let i = 0; i < 2; i++) ok(await manager.post(`/api/service/${sp.id}/cycles`, {}));
    const cycles = (await h.db.query(`select sequence, period_start from ops.service_cycles where service_plan_id=$1 order by sequence`, [sp.id])).rows;
    // 2027-03-14 is the US DST switch: each cycle starts at local midnight, so the UTC hour shifts by one.
    const hours = cycles.map((c: { period_start: Date }) => new Date(c.period_start).getUTCHours());
    expect(hours).toEqual([5, 4]);
    ok(await go(manager, 'ongoing_service'));
    const tr = (await h.db.query(`select count(*)::int n from ops.stage_transitions where engagement_id=$1`, [engagementId])).rows[0].n;
    expect(tr).toBe(11);
  });

  it('parallel transitions from the same version produce exactly one row', async () => {
    const other = ok(await manager.post('/api/leads', { businessName: 'Parallel LLC', domain: 'par.example' }));
    const conv = ok(await manager.post(`/api/leads/${other.id}/convert`, {}));
    const v0 = (await h.db.query(`select version from ops.engagements where id=$1`, [conv.engagementId])).rows[0].version;
    const blocked = await manager.post(`/api/engagements/${conv.engagementId}/transition`, { to: 'questionnaire', expectedVersion: v0, idempotencyKey: key() });
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.body)).toMatch(/primary contact/);
    const c = ok(await manager.post(`/api/clients/${conv.clientId}/contacts`, { fullName: 'P', email: 'p@par.example', isPrimary: true }));
    ok(await manager.patch(`/api/engagements/${conv.engagementId}`, { expectedVersion: v0, primaryContactId: c.id }));
    const v2 = (await h.db.query(`select version from ops.engagements where id=$1`, [conv.engagementId])).rows[0].version;
    const rs = await Promise.all([1, 2, 3].map(() => manager.post(`/api/engagements/${conv.engagementId}/transition`, { to: 'questionnaire', expectedVersion: v2, idempotencyKey: key() })));
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    expect((await h.db.query(`select count(*)::int n from ops.stage_transitions where engagement_id=$1`, [conv.engagementId])).rows[0].n).toBe(1);
  });
});
