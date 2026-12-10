import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, key, tokenOf, type Harness, type Session } from './harness';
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

  const send = (obj: Record<string, unknown>, secret = FIXTURE_STRIPE_SECRET) => {
    const raw = JSON.stringify(obj);
    return h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(secret, raw, Math.floor(Date.now() / 1000)) }, payload: raw });
  };
  const stripeEvt = (id: string, type: string, inst: { id: string; checkout_ref: string | null; amount_minor: string }, over: Record<string, unknown> = {}) =>
    ({ id, type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: inst.checkout_ref, amount_total: Number(inst.amount_minor), currency: 'usd', payment_intent: 'pi_1', metadata: { installment_id: inst.id } } }, ...over });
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
    let com = ok(await manager.get(`/api/engagements/${engagementId}/commercial`));
    expect(com.installments.map((i: { amount_minor: string }) => Number(i.amount_minor))).toEqual([150_000, 150_000]);
    expect(com.installments[0].checkout_ref).toBeNull(); // no session until the client asks to pay
    // Staff cannot issue a pay link; the manager can. The client opens it and
    // the checkout session is minted on demand.
    expect((await staff.post(`/api/installments/${com.installments[0].id}/pay-link`, {})).status).toBe(403);
    const link = ok(await manager.post(`/api/installments/${com.installments[0].id}/pay-link`, {}));
    expect((await broker(h, 'session', { token: tokenOf(link.url) })).body.state).toBe('payable');
    com = ok(await manager.get(`/api/engagements/${engagementId}/commercial`));
    const inst1 = com.installments[0];
    st.inst1 = inst1;
    expect(inst1.checkout_ref).toBeTruthy();

    // Countersign before payment is refused (and the denial is kept).
    await owner.stepUp();
    expect((await owner.post(`/api/agreements/${a.id}/countersign`, {})).body.code).toBe('unpaid');
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='agreement.countersign' and outcome='denied'`)).rows[0].n).toBe(1);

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
    // The portal gets flat arrays, never the stored { items, plan } object (the old portal crashed on it).
    expect(home.proposals[0].lineItems).toEqual([{ description: 'Site', quantity: 1, unitMinor: 300_000 }]);
    expect(home.proposals[0].paymentPlan).toEqual([{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Final', percent: 50, dueDays: 30 }]);
    expect(home.proposals[0]).not.toHaveProperty('line_items');
    expect((await client.get('/api/clients')).status).toBe(403);
    const ih = ok(await intruder.get('/api/portal'));
    expect(ih.engagements).toEqual([]);
    const clientItems = home.onboarding as Array<{ id: string; key: string }>;
    expect((await intruder.post(`/api/portal/onboarding-items/${clientItems[0].id}`, { note: 'hi' })).status).toBe(404);
    for (const it of clientItems) ok(await client.post(`/api/portal/onboarding-items/${it.id}`, { note: 'done', file: { filename: 'logo.txt', mime: 'text/plain', base64: Buffer.from('logo').toString('base64') } }), 'portal submit');

    const items = ok(await manager.get(`/api/engagements/${engagementId}/commercial`)).onboarding as Array<{ id: string }>;
    expect((await go(manager, 'scaling_project')).status).toBe(409);
    // DEV-101: New Project lists this engagement with each D-04 step: proposal
    // accepted, first payment verified (signed webhook above), countersigned,
    // onboarding still open, so it is not ready and creating is refused.
    type Cand = { engagement_id: string; proposal_accepted: boolean; payment_verified: boolean; countersigned: boolean; onboarding_complete: boolean; ready: boolean };
    const cand = (s: Session) => s.get('/api/project-candidates').then((r) => ok(r) as Cand[]);
    const mine = (await cand(manager)).find((c) => c.engagement_id === engagementId)!;
    expect(mine).toMatchObject({ proposal_accepted: true, payment_verified: true, countersigned: true, onboarding_complete: false, ready: false });
    expect((await manager.post(`/api/engagements/${engagementId}/project`, {})).status).toBe(409);
    // Staff granted this client see it (same fields); staff without access do not; clients cannot use the list.
    expect((await cand(staff)).find((c) => c.engagement_id === engagementId)).toEqual(mine);
    const unscoped = await h.user('unscoped@example.test', 'staff');
    expect((await cand(unscoped)).some((c) => c.engagement_id === engagementId)).toBe(false);
    expect((await unscoped.post(`/api/engagements/${engagementId}/project`, {})).status).toBe(404);
    expect((await client.get('/api/project-candidates')).status).toBe(403);
    for (const it of items) ok(await manager.post(`/api/onboarding-items/${it.id}`, { status: 'accepted' }));
    expect((await cand(manager)).find((c) => c.engagement_id === engagementId)).toMatchObject({ proposal_accepted: true, payment_verified: true, countersigned: true, onboarding_complete: true, ready: true });
    // An engagement at onboarding with nothing recorded shows every step unmet.
    const bare = ok(await manager.post(`/api/leads/${ok(await manager.post('/api/leads', { businessName: 'Bare Co', contactEmail: 'b@bare.example' })).id}/convert`, {}));
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [bare.engagementId]);
    expect((await cand(manager)).find((c) => c.engagement_id === bare.engagementId)).toMatchObject({ proposal_accepted: false, payment_verified: false, countersigned: false, onboarding_complete: false, ready: false });
    expect((await cand(unscoped)).some((c) => c.engagement_id === bare.engagementId)).toBe(false);
    ok(await go(manager, 'scaling_project'));
  });

  it('project: plan approval converts milestones to tasks once; evidence and prerequisites enforced', async () => {
    const pr = ok(await manager.post(`/api/engagements/${engagementId}/project`, {}));
    expect(ok(await manager.post(`/api/engagements/${engagementId}/project`, {})).replayed).toBe(true);
    // Once it has a project, the engagement leaves the New Project list.
    expect((ok(await manager.get('/api/project-candidates')) as Array<{ engagement_id: string }>).some((c) => c.engagement_id === engagementId)).toBe(false);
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

  it('C03 edges: wrong account rejected; refunds recorded; out-of-order events are stale; signature duplicates ignored', async () => {
    const inst1 = st.inst1;
    expect((await send(stripeEvt('evt_acct', 'checkout.session.completed', inst1, { account: 'acct_someone_else' }))).json().outcome).toBe('rejected');
    expect((await send(stripeEvt('evt_late_exp', 'checkout.session.expired', inst1))).json().outcome).toBe('ignored_stale');
    expect((await send(stripeEvt('evt_late_fail', 'payment_intent.payment_failed', inst1))).json().outcome).toBe('ignored_stale');
    expect((await send(stripeEvt('evt_refund', 'charge.refunded', inst1))).json().outcome).toBe('applied');
    const row = (await h.db.query(`select status from ops.billing_installments where id=$1`, [inst1.id])).rows[0];
    expect(row.status).toBe('refunded');
    const ledger = (await h.db.query(`select kind, amount_minor::int amt from ops.ledger_entries where subject_id=$1 order by kind`, [inst1.id])).rows;
    expect(ledger).toEqual([{ kind: 'payment', amt: 150_000 }, { kind: 'refund', amt: -150_000 }]);
    // Receipts are stored redacted (no customer details), one per provider event id.
    const receipts = (await h.db.query(`select count(*)::int n, count(distinct external_id)::int d from ops.provider_receipts where provider in ('fixture','stripe')`)).rows[0];
    expect(receipts.n).toBe(receipts.d);

    const ext = (await h.db.query(`select external_id from ops.agreement_versions where id=$1`, [st.agreementId])).rows[0].external_id;
    const raw = JSON.stringify({ event_type: 'form.completed', timestamp: '2027-01-01T00:00:00Z', data: { submission_id: ext, role: 'Client' } });
    const ds = (secret: string) => h.app.inject({ method: 'POST', url: '/api/webhooks/docuseal/made-by-marq', headers: { 'content-type': 'application/json', 'x-mbm-webhook-secret': secret }, payload: raw });
    expect((await ds('wrong')).statusCode).toBe(400);
    const a = (await ds('docuseal_fixture_only')).json();
    const b = (await ds('docuseal_fixture_only')).json();
    expect([a.outcome, b.outcome]).toEqual(['ignored_stale', 'ignored_duplicate']);
    expect((await h.db.query(`select status from ops.agreement_versions where id=$1`, [st.agreementId])).rows[0].status).toBe('countersigned');
  });

  it('D03: dispatch captures become unassigned drafts; only people with access can capture', async () => {
    const cap = ok(await staff.post(`/api/projects/${st.projectId}/captures`, { body: 'Client wants a gallery page\nfrom call notes', source: 'meeting_note' }));
    const t = ok(await manager.post(`/api/captures/${cap.id}/triage`, { decision: 'draft' }));
    const task = (await h.db.query(`select title, assignee_id, origin, status from ops.tasks where id=$1`, [t.taskId])).rows[0];
    expect(task).toEqual({ title: 'Client wants a gallery page', assignee_id: null, origin: 'dispatch', status: 'todo' });
    expect((await manager.post(`/api/captures/${cap.id}/triage`, { decision: 'draft' })).status).toBe(409);
    const outsider = await h.user('outsider@example.test', 'staff');
    expect((await outsider.post(`/api/projects/${st.projectId}/captures`, { body: 'x' })).status).toBe(404);
  });

  it('E01: service cycles keep invoice references across pause, resume and cancel', async () => {
    const sp = (await h.db.query(`select id from ops.service_plans where project_id=$1`, [st.projectId])).rows[0].id;
    ok(await manager.post(`/api/service/${sp}/cycles/1/complete`, { healthReview: 'All good', invoiceRef: 'INV-0001' }));
    ok(await manager.post(`/api/service/${sp}/status`, { status: 'paused', reason: 'client holiday' }));
    expect((await manager.post(`/api/service/${sp}/cycles`, {})).body.code).toBe('not_active');
    ok(await manager.post(`/api/service/${sp}/status`, { status: 'active' }));
    ok(await manager.post(`/api/service/${sp}/cycles`, {}));
    ok(await manager.post(`/api/service/${sp}/status`, { status: 'cancelled', reason: 'contract ended' }));
    expect((await manager.post(`/api/service/${sp}/cycles`, {})).status).toBe(409);
    const cycles = (await h.db.query(`select sequence, invoice_ref, status from ops.service_cycles where service_plan_id=$1 order by sequence`, [sp])).rows;
    expect(cycles.map((c: { sequence: number }) => c.sequence)).toEqual([1, 2, 3]);
    expect(cycles[0]).toMatchObject({ invoice_ref: 'INV-0001', status: 'completed' });
    expect((await staff.post(`/api/service/${sp}/status`, { status: 'active' })).status).toBeGreaterThanOrEqual(400);
  });

  it('B02/B03/C01 edges: AI outage keeps answers; calendar outage, reschedule and cancel; expired and superseded proposals', async () => {
    const lead = ok(await manager.post('/api/leads', { businessName: 'Edge Cafe', contactEmail: 'e@edge.example', contactName: 'Eve' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const eid = conv.engagementId;
    const ver = async () => (await h.db.query(`select version from ops.engagements where id=$1`, [eid])).rows[0].version;
    ok(await manager.post(`/api/engagements/${eid}/transition`, { to: 'questionnaire', expectedVersion: await ver(), idempotencyKey: key() }));
    const link = ok(await manager.post(`/api/engagements/${eid}/questionnaire-links`, { contactId: conv.contactId }));
    const tok = link.url.split('#/q/')[1];
    const q = (await h.app.inject({ method: 'GET', url: `/api/q/${tok}` })).json();
    h.providers.state.outages.add('analyzer');
    const sub = (await h.app.inject({ method: 'POST', url: `/api/q/${tok}/submit`, headers: { origin: h.cfg.publicOrigin, 'content-type': 'application/json' }, payload: JSON.stringify({ answers: Object.fromEntries(q.questions.map((x: { key: string }) => [x.key, 'a'])) }) })).json();
    expect((await h.work()).retried).toBeGreaterThanOrEqual(1);
    await h.db.query(`update ops.outbox_jobs set attempts = max_attempts - 1, run_after = now() where dedupe_key=$1`, [`analyze:${sub.submissionId}`]);
    await h.work();
    h.providers.state.outages.delete('analyzer');
    const srow = (await h.db.query(`select status, analysis_status, answers from ops.questionnaire_submissions where id=$1`, [sub.submissionId])).rows[0];
    expect(srow.status).toBe('submitted');
    expect(srow.analysis_status).toBe('unavailable');
    expect(Object.keys(srow.answers).length).toBe(q.questions.length);
    ok(await manager.post(`/api/engagements/${eid}/transition`, { to: 'meeting', expectedVersion: await ver(), idempotencyKey: key() }));

    h.providers.state.outages.add('calendar');
    const appt = ok(await manager.post(`/api/engagements/${eid}/appointments`, { startsAt: '2027-11-07T14:00:00.000Z', durationMinutes: 45, timezone: 'Europe/London', idempotencyKey: key(), contactId: conv.contactId }));
    expect(appt.status).toBe('reserved');
    expect((await h.work()).retried).toBeGreaterThanOrEqual(1);
    expect((await h.db.query(`select status from ops.appointments where id=$1`, [appt.id])).rows[0].status).toBe('reserved');
    h.providers.state.outages.delete('calendar');
    await h.db.query(`update ops.outbox_jobs set run_after=now() where kind='calendar.reserve' and status='pending'`);
    await h.work();
    expect((await h.db.query(`select status from ops.appointments where id=$1`, [appt.id])).rows[0].status).toBe('confirmed');
    const moved = ok(await manager.post(`/api/appointments/${appt.id}/reschedule`, { startsAt: '2027-11-08T14:00:00.000Z', durationMinutes: 45, timezone: 'Europe/London', idempotencyKey: key() }));
    await h.work();
    expect((await h.db.query(`select status from ops.appointments where id=$1`, [appt.id])).rows[0].status).toBe('cancelled');
    ok(await manager.post(`/api/appointments/${moved.id}/cancel`, { reason: 'client asked' }));
    expect(ok(await manager.post(`/api/appointments/${moved.id}/cancel`, { reason: 'again' })).replayed).toBe(true);
    await h.work();

    const mk = (expiresAt?: string) => manager.post(`/api/engagements/${eid}/proposals`, { currency: 'usd', scope: 'Menu site', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 50_000 }], paymentPlan: [{ label: 'All', percent: 100, dueDays: 0 }], ...(expiresAt ? { expiresAt } : {}) });
    const p1 = ok(await mk());
    const a1 = ok(await manager.post(`/api/proposals/${p1.id}/submit`, {}));
    const p2 = ok(await mk(new Date(Date.now() + 3600_000).toISOString()));
    expect((await h.db.query(`select status from ops.approvals where id=$1`, [a1.id])).rows[0].status).toBe('invalidated');
    expect((await h.db.query(`select status from ops.proposal_versions where id=$1`, [p1.id])).rows[0].status).toBe('superseded');
    ok(await manager.post(`/api/proposals/${p2.id}/submit`, {}));
    await decideAll('proposal');
    h.clock.advance(2 * 3600_000);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p2.id])).rows[0].content_hash;
    expect((await manager.post(`/api/proposals/${p2.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId })).body.code).toBe('expired');
  });

  it('E02: analytics are versioned and exclude demo records unless asked', async () => {
    ok(await manager.post('/api/leads', { businessName: 'Demo Shop', contactEmail: 'demo@demo.example', isDemo: true, attribution: { channel: 'demo-channel' } }));
    const from = new Date(Date.now() - 86400_000).toISOString();
    const to = new Date(Date.now() + 7 * 86400_000).toISOString();
    const real = ok(await manager.get(`/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    const all = ok(await manager.get(`/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&includeDemo=true`));
    expect(real.metricsVersion).toBe('2026-12-01.1');
    const ch = (x: { sources: Array<{ source: string }> }) => x.sources.map((s) => s.source);
    expect(ch(real)).not.toContain('demo-channel');
    expect(ch(all)).toContain('demo-channel');
    // Funnel counts match the fixture event ledger exactly.
    const ledger = (await h.db.query(`select count(distinct engagement_id)::int n from ops.domain_events where name='engagement.stage_entered' and props->>'to'='ongoing_service' and not is_demo`)).rows[0].n;
    expect(real.funnel.stages.find((s: { stage: string }) => s.stage === 'ongoing_service').engagements).toBe(ledger);
    expect(ledger).toBe(1);
    expect((await staff.get(`/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).status).toBe(403);
    const ov = ok(await owner.get('/api/overview'));
    expect(ov).toBeTruthy();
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
