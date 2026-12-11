import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, PAY_BROKER_SECRET, type Harness, type Session } from './harness';
import { assertDialing, dialingPolicy } from '../../server/ops/dialing';
import type { Ctx } from '../../server/ops/context';
import { ApiError } from '../../server/ops/errors';

// W4 §13: dialing permissions (switches, server-enforced), the human
// onboarding pipeline, the sales rep home, offboarding of leads and the
// read-only integrations page. Synthetic people and businesses only.

describeDb('team: dialing permissions, onboarding pipeline, sales home, offboarding', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let rep: Session;
  let rep2: Session;

  const ctxFor = async (s: Session): Promise<Ctx> => {
    const m = (await h.db.query(`select id, organization_id, role, status, client_id, email, display_name from ops.memberships where id=$1`, [s.membershipId])).rows[0];
    return {
      db: h.db, cfg: h.cfg, providers: h.providers, correlationId: 'test', now: () => new Date(),
      principal: { kind: 'user', userId: s.userId, email: s.email, sessionId: 's', aal: 'aal2', steppedUpAt: null,
        membership: { id: m.id, organizationId: m.organization_id, role: m.role, status: m.status, clientId: m.client_id, email: m.email, displayName: m.display_name } },
    };
  };
  const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e instanceof ApiError ? { status: e.status, code: e.code } : { status: 0, code: String(e) }; } };
  const allCaps = (on: boolean) => ({ business_intelligence: on, client_showcase: on, approved_pitches: on, book_appointments: on, log_follow_ups: on, create_lead_searches: on, assign_leads: on, send_proposals: on, offer_discounts: on });
  const policyBody = (over: Record<string, unknown> = {}) => ({
    expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false }, dailyCallGoal: 45,
    capabilities: { ...allCaps(false), business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true },
    discountLimitPercent: null, territories: ['UT/Salt Lake County'], industries: ['Home services'], campaignIds: [], clientIds: [], ...over,
  });

  // LIE fixture rows for one caller.
  async function lieFixture(caller: string, n: { calls: number; bookings: number; followUps: number }) {
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state) values ($1,'Synthetic campaign','free_scrape','UT') returning id`, [h.orgId])).rows[0].id;
    const ids: string[] = [];
    for (let i = 0; i < Math.max(n.bookings, 1); i++) {
      const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name) values ($1,$2,$3,$3) returning id`, [h.orgId, `syn-${caller}-${i}`, `Synthetic Plumbing ${i}`])).rows[0].id;
      ids.push((await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, caller_membership_id, status) values ($1,$2,$3,'{}',$4,'callback') returning id`, [h.orgId, b, camp, caller])).rows[0].id);
    }
    for (let i = 0; i < n.calls; i++) {
      await h.db.query(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, idempotency_key) values ($1,$2,$3,$4,$5,'unknown',$6)`,
        [h.orgId, ids[0], caller, i % 2 ? 'interested' : 'no_answer', i % 2 ? 'owner' : 'nobody', `k-${caller}-${i}`]);
    }
    for (let i = 0; i < n.bookings; i++) {
      await h.db.query(`insert into ops.lie_bookings (organization_id, opportunity_id, starts_at, ends_at, organizer_timezone, prospect_timezone, idempotency_key) values ($1,$2, now() + interval '2 days', now() + interval '2 days 30 minutes','America/Denver','America/Denver',$3)`,
        [h.orgId, ids[i], `b-${caller}-${i}`]);
    }
    for (let i = 0; i < n.followUps; i++) {
      await h.db.query(`insert into ops.lie_follow_ups (organization_id, opportunity_id, reason, due_at, timezone, assigned_to) values ($1,$2,'callback', now() - interval '1 hour','America/Denver',$3)`, [h.orgId, ids[0], caller]);
    }
    return { camp, opportunities: ids };
  }

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    owner = await h.user('td-owner@example.test', 'owner');
    manager = await h.user('td-manager@example.test', 'manager');
    rep = await h.user('td-rep@example.test', 'staff');
    rep2 = await h.user('td-rep2@example.test', 'staff');
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  describe('dialing permissions', () => {
    it('a rep without a policy has the basic preset; owner and manager defaults', async () => {
      const r = await rep.get('/api/me/dialing');
      expect(r.status).toBe(200);
      expect(r.body.policy.source).toBe('default');
      expect(r.body.policy.capabilities).toEqual({ ...allCaps(false), business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true });
      expect(r.body.policy.scopes).toEqual({ assigned_leads: true, neighborhoods: false, shared_pool: false });
      expect(r.body.canEdit).toBe(false);
      expect(r.body.catalog.capabilities.map((c: { label: string }) => c.label)).toEqual(['Business intelligence', 'Client showcase', 'Approved pitches', 'Book appointments', 'Log follow-ups', 'Create lead searches', 'Assign leads to other representatives', 'Send approved proposals', 'Offer authorized discounts']);
      expect((await owner.get('/api/me/dialing')).body.policy.capabilities).toEqual(allCaps(true));
      // No financial access by default, even for a manager.
      const mp = (await manager.get('/api/me/dialing')).body.policy;
      expect(mp.capabilities.send_proposals).toBe(false);
      expect(mp.capabilities.offer_discounts).toBe(false);
      expect(mp.capabilities.create_lead_searches).toBe(true);
    });

    it('staff cannot read another rep’s permissions (404) or edit any (403); manager cannot edit; owner needs a fresh step-up', async () => {
      expect((await rep.get(`/api/team/dialing/${rep2.membershipId}`)).status).toBe(404);
      const denied = (await h.db.query(`select count(*)::int n from ops.audit_events where action='dialing.view' and outcome='denied' and subject_id=$1`, [rep2.membershipId])).rows[0].n;
      expect(denied).toBe(1);
      expect((await rep.put(`/api/team/dialing/${rep.membershipId}`, policyBody({ capabilities: allCaps(true), discountLimitPercent: 50 }))).status).toBe(403);
      expect((await manager.put(`/api/team/dialing/${rep.membershipId}`, policyBody())).status).toBe(403);
      h.clock.advance(11 * 60_000); // past the step-up window of the sign-in
      const noStep = await owner.put(`/api/team/dialing/${rep.membershipId}`, policyBody());
      expect(noStep.status).toBe(401);
      expect(noStep.body.code).toBe('step_up_required');
      // The rep's permissions are unchanged by any of these.
      expect((await rep.get('/api/me/dialing')).body.policy.source).toBe('default');
    });

    it('owner edits with switches: versioned, audited, discount needs a limit, owners are not editable', async () => {
      await owner.stepUp();
      expect((await owner.put(`/api/team/dialing/${rep.membershipId}`, policyBody({ capabilities: { ...allCaps(false), offer_discounts: true } }))).status).toBe(400);
      expect((await owner.put(`/api/team/dialing/${owner.membershipId}`, policyBody())).status).toBe(400);
      const ok = await owner.put(`/api/team/dialing/${rep.membershipId}`, policyBody({ capabilities: { ...policyBody().capabilities, offer_discounts: true }, discountLimitPercent: 10 }));
      expect(ok.status).toBe(200);
      expect(ok.body.policy).toMatchObject({ source: 'policy', version: 1, dailyCallGoal: 45, discountLimitPercent: 10, territories: ['UT/Salt Lake County'] });
      // A stale screen cannot overwrite it.
      const stale = await owner.put(`/api/team/dialing/${rep.membershipId}`, policyBody());
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('stale');
      const a = (await h.db.query(`select metadata, subject_version from ops.audit_events where action='dialing.policy_update' and subject_id=$1 and outcome='succeeded'`, [rep.membershipId])).rows;
      expect(a).toHaveLength(1);
      expect(a[0].subject_version).toBe(1);
      expect(a[0].metadata.changed).toMatchObject({ offer_discounts: true, daily_call_goal: 45 });
      // Unknown fields are refused (a browser cannot sneak in extra powers).
      expect((await owner.put(`/api/team/dialing/${rep.membershipId}`, { ...policyBody({ expectedVersion: 1 }), admin: true })).status).toBe(400);
    });

    it('assertDialing refuses a disabled capability, an over-limit discount and out-of-scope leads, and audits the refusal', async () => {
      const ctx = await ctxFor(rep);
      expect(await refusal(assertDialing(ctx, 'create_lead_searches'))).toEqual({ status: 403, code: 'dialing_capability' });
      expect(await refusal(assertDialing(ctx, 'assign_leads'))).toEqual({ status: 403, code: 'dialing_capability' });
      expect(await refusal(assertDialing(ctx, 'offer_discounts', { discountPercent: 15 }))).toEqual({ status: 403, code: 'dialing_discount_limit' });
      expect(await refusal(assertDialing(ctx, 'offer_discounts'))).toEqual({ status: 403, code: 'dialing_discount_unspecified' });
      expect(await refusal(assertDialing(ctx, 'offer_discounts', { discountPercent: 10 }))).toBeNull();
      expect(await refusal(assertDialing(ctx, 'business_intelligence', { territory: 'FL/Miami-Dade County' }))).toEqual({ status: 403, code: 'dialing_outside_scope' });
      expect(await refusal(assertDialing(ctx, 'business_intelligence', { territory: 'UT/Salt Lake County' }))).toBeNull();
      expect(await refusal(assertDialing(ctx, 'log_follow_ups', { scope: 'shared_pool' }))).toEqual({ status: 403, code: 'dialing_scope' });
      const rows = (await h.db.query(`select metadata->>'capability' cap, metadata->>'reason' reason from ops.audit_events where action='dialing.denied' and actor_id=$1 order by occurred_at`, [rep.membershipId])).rows;
      expect(rows.map((r) => `${r.cap}:${r.reason}`)).toEqual(['create_lead_searches:capability', 'assign_leads:capability', 'offer_discounts:discount_limit', 'offer_discounts:discount_unspecified', 'business_intelligence:outside_scope', 'log_follow_ups:scope']);
      // Owner: everything; a suspended rep: nothing.
      expect(await refusal(assertDialing(await ctxFor(owner), 'offer_discounts', { discountPercent: 40 }))).toBeNull();
      await h.db.query(`update ops.memberships set status='suspended' where id=$1`, [rep2.membershipId]);
      expect((await dialingPolicy(h.db, h.orgId, rep2.membershipId)).source).toBe('inactive');
      await h.db.query(`update ops.memberships set status='active' where id=$1`, [rep2.membershipId]);
      // A client is never a dialer.
      const cid = (await owner.post('/api/clients', { name: 'Synthetic Dialing Client' })).body.id;
      const client = await h.user('td-client@example.test', 'client', { clientId: cid });
      expect((await client.get('/api/me/dialing')).status).toBe(403);
    });
  });

  describe('human onboarding pipeline', () => {
    let cand: Session;
    let candId: string;

    async function invited(email: string, track: string, paperwork: string[]) {
      await owner.stepUp();
      const inv = await owner.post('/api/team/onboarding/invitations', { email, role: 'staff', track, paperwork });
      expect(inv.status).toBe(200);
      expect(inv.body.claimUrl).toMatch(/\/login#\/claim\//);
      const token = inv.body.claimUrl.split('/claim/')[1];
      // The person signs up (their account exists in the IdP) and claims.
      const s = await h.user(email, 'staff', { orgId: h.org2Id });
      await h.db.query(`update ops.memberships set user_id=null, status='offboarded' where id=$1`, [s.membershipId]);
      const c = await s.post('/api/team/claim', { token });
      expect(c.status).toBe(200);
      expect(c.body.status).toBe('review_requested');
      return { s, id: c.body.membershipId as string };
    }

    it('invites create a private link only: no email is queued; staff and managers cannot invite', async () => {
      expect((await rep.post('/api/team/onboarding/invitations', { email: 'x@example.test', role: 'staff', track: 'sales' })).status).toBe(403);
      expect((await manager.post('/api/team/onboarding/invitations', { email: 'x@example.test', role: 'staff', track: 'sales' })).status).toBe(403);
      const before = (await h.db.query(`select count(*)::int n from ops.outbox_jobs`)).rows[0].n;
      ({ s: cand, id: candId } = await invited('td-cand@example.test', 'sales', ['nda', 'contractor_agreement']));
      expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs`)).rows[0].n).toBe(before);
    });

    it('while waiting for review the person reaches only their onboarding; paperwork comes first', async () => {
      expect((await cand.get('/api/clients')).status).toBe(403);
      const me = await cand.get('/api/team/onboarding/me');
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ stage: 'paperwork', track: 'sales' });
      expect(me.body.documents.map((d: { kind: string; status: string }) => `${d.kind}:${d.status}`)).toEqual(['nda:required', 'contractor_agreement:required']);
      const blocked = await cand.put('/api/team/onboarding/me/profile', { expectedVersion: me.body.version, timezone: 'America/Denver', availability: { mon: ['09:00-17:00'] } });
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe('paperwork');
      // The person cannot mark their own paperwork signed.
      expect((await cand.post(`/api/team/documents/${me.body.documents[0].id}`, { status: 'signed', providerRef: 'DS-1' })).status).toBe(403);
    });

    it('owner records verified paperwork with a reference, never a link; then the profile is resumable', async () => {
      const d = (await owner.get(`/api/team/onboarding/${candId}`)).body.documents;
      await owner.stepUp();
      expect((await owner.post(`/api/team/documents/${d[0].id}`, { status: 'signed', providerRef: 'https://docuseal.example/s/secret-token' })).status).toBe(400);
      expect((await owner.post(`/api/team/documents/${d[0].id}`, { status: 'signed', providerRef: null })).status).toBe(400);
      expect((await owner.post(`/api/team/documents/${d[0].id}`, { status: 'signed', providerRef: 'DocuSeal submission 1042' })).status).toBe(200);
      expect((await owner.post(`/api/team/documents/${d[1].id}`, { status: 'waived', note: null })).status).toBe(400);
      expect((await owner.post(`/api/team/documents/${d[1].id}`, { status: 'waived', note: 'Employment agreement covers it' })).status).toBe(200);
      let me = (await cand.get('/api/team/onboarding/me')).body;
      expect(me.stage).toBe('profile');
      expect((await cand.put('/api/team/onboarding/me/profile', { expectedVersion: me.version, timezone: 'Mars/Olympus', availability: {} })).status).toBe(400);
      expect((await cand.put('/api/team/onboarding/me/profile', { expectedVersion: me.version, timezone: 'America/Denver', availability: { mon: ['17:00-09:00'] } })).status).toBe(400);
      const saved = await cand.put('/api/team/onboarding/me/profile', { expectedVersion: me.version, preferredName: 'Sam', timezone: 'America/Denver', availability: { mon: ['09:00-12:00', '13:00-17:00'] } });
      expect(saved.status).toBe(200);
      expect(saved.body.stage).toBe('profile'); // saved, not finished: resumable
      me = (await cand.get('/api/team/onboarding/me')).body;
      expect(me.profile).toMatchObject({ preferredName: 'Sam', timezone: 'America/Denver', availability: { mon: ['09:00-12:00', '13:00-17:00'] } });
      const fin = await cand.put('/api/team/onboarding/me/profile', { expectedVersion: me.version, preferredName: 'Sam', timezone: 'America/Denver', availability: { mon: ['09:00-17:00'] }, finish: true });
      expect(fin.body.stage).toBe('assessment');
    });

    it('the assessment asks only role-relevant questions and adapts to answers', async () => {
      let me = (await cand.get('/api/team/onboarding/me')).body;
      const keys = me.questions.map((q: { key: string }) => q.key);
      expect(keys).toContain('calling_experience');
      expect(keys).toContain('comp_expectation');
      expect(keys).not.toContain('portfolio_url'); // not asked of a sales rep
      expect(keys).not.toContain('calls_per_day'); // only after they say they have experience
      expect(keys).not.toContain('ai_tools');
      const draft = await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: me.version, answers: { calling_experience: '1–3 years', calls_per_day: 80, ai_proficiency: 'Every day', portfolio_url: 'https://x.example' } });
      expect(draft.status).toBe(200);
      expect(draft.body.questions.map((q: { key: string }) => q.key)).toEqual(expect.arrayContaining(['calls_per_day', 'ai_tools']));
      expect(draft.body.answers.portfolio_url).toBeUndefined(); // irrelevant answers are dropped
      me = draft.body;
      const incomplete = await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: me.version, submit: true, answers: me.answers });
      expect(incomplete.status).toBe(400);
      expect((await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: me.version, answers: { calling_experience: 'Forever' } })).status).toBe(400);
      const sub = await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: me.version, submit: true, answers: { ...me.answers, objection: 'Ask what the site brought in last month.', comp_model: 'Base plus commission', comp_expectation: '$18/hour plus 10%' } });
      expect(sub.status).toBe(200);
      expect(sub.body.stage).toBe('submitted');
      // Locked while under review.
      expect((await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: sub.body.version, answers: {} })).status).toBe(409);
    });

    it('owner review: staff and managers cannot decide; corrections then approval; activation after training', async () => {
      const det = (await owner.get(`/api/team/onboarding/${candId}`)).body;
      expect(det.answers.comp_expectation).toBe('$18/hour plus 10%');
      expect((await rep.get(`/api/team/onboarding/${candId}`)).status).toBe(403);
      expect((await manager.post(`/api/team/onboarding/${candId}/decision`, { decision: 'approve', expectedVersion: det.version })).status).toBe(403);
      await owner.stepUp();
      expect((await owner.post(`/api/team/onboarding/${candId}/decision`, { decision: 'corrections', note: null, expectedVersion: det.version })).status).toBe(400);
      expect((await owner.post(`/api/team/onboarding/${candId}/decision`, { decision: 'corrections', note: 'Add your typical daily call count.', expectedVersion: det.version })).status).toBe(200);
      let me = (await cand.get('/api/team/onboarding/me')).body;
      expect(me).toMatchObject({ stage: 'corrections', reviewNote: 'Add your typical daily call count.' });
      me = (await cand.put('/api/team/onboarding/me/assessment', { expectedVersion: me.version, submit: true, answers: { ...me.answers, calls_per_day: 120 } })).body;
      expect(me.stage).toBe('submitted');
      const v = (await owner.get(`/api/team/onboarding/${candId}`)).body.version;
      expect((await owner.post(`/api/team/onboarding/${candId}/decision`, { decision: 'approve', expectedVersion: v - 1 })).status).toBe(409);
      expect((await owner.post(`/api/team/onboarding/${candId}/decision`, { decision: 'approve', expectedVersion: v })).status).toBe(200);
      expect((await h.db.query(`select status from ops.memberships where id=$1`, [candId])).rows[0].status).toBe('active');
      // Approved but still in role training: no dialing, no activation yet.
      expect((await cand.get('/api/me/dialing')).body.policy).toMatchObject({ source: 'inactive', inactiveReason: 'Role training is not finished yet.' });
      expect((await owner.post(`/api/team/onboarding/${candId}/activate`, {})).status).toBe(409);
      me = (await cand.get('/api/team/onboarding/me')).body;
      expect(me.stage).toBe('training');
      for (const t of me.training.filter((x: { who: string }) => x.who === 'self')) expect((await cand.post('/api/team/onboarding/me/training', { key: t.key })).status).toBe(200);
      expect((await cand.post('/api/team/onboarding/me/training', { key: 'practical' })).status).toBe(403);
      expect((await owner.post(`/api/team/onboarding/${candId}/certify`, { key: 'practical', done: true })).status).toBe(200);
      const act = await owner.post(`/api/team/onboarding/${candId}/activate`, {});
      expect(act.status).toBe(200);
      expect(act.body.dialingPreset).toBe(true);
      const pol = (await cand.get('/api/me/dialing')).body.policy;
      expect(pol.source).toBe('policy');
      expect(pol.capabilities.book_appointments).toBe(true);
      expect(pol.capabilities.send_proposals).toBe(false);
      const actions = (await h.db.query(`select action from ops.audit_events where subject_id=$1 and action like 'team.onboarding.%' and outcome='succeeded' order by occurred_at`, [candId])).rows.map((r) => r.action);
      expect(actions).toEqual(expect.arrayContaining(['team.onboarding.corrections', 'team.onboarding.approve', 'team.onboarding.activate']));
    });

    it('welcome walkthrough: each step is saved on the server before it counts; unknown steps are refused', async () => {
      expect((await cand.post('/api/team/onboarding/me/welcome', { step: 'everything', status: 'done' })).status).toBe(400);
      let r;
      for (const step of ['install', 'walkthrough', 'how_it_works']) {
        r = await cand.post('/api/team/onboarding/me/welcome', { step, status: step === 'install' ? 'skipped' : 'done' });
        expect(r.status).toBe(200);
        expect(r.body.complete).toBe(false);
      }
      r = await cand.post('/api/team/onboarding/me/welcome', { step: 'start_here', status: 'done' });
      expect(r.body.complete).toBe(true);
    });

    it('decline ends access in the same transaction', async () => {
      const { s, id } = await invited('td-decline@example.test', 'design', []);
      await owner.stepUp();
      const v = (await owner.get(`/api/team/onboarding/${id}`)).body.version;
      expect((await owner.post(`/api/team/onboarding/${id}/decision`, { decision: 'decline', note: 'Not a fit for this role.', expectedVersion: v })).status).toBe(200);
      expect((await h.db.query(`select status from ops.memberships where id=$1`, [id])).rows[0].status).toBe('offboarded');
      expect((await s.get('/api/team/onboarding/me')).status).toBe(401);
    });

    it('design track asks for a portfolio, not calling experience', async () => {
      const { s } = await invited('td-designer@example.test', 'design', []);
      const me = (await s.get('/api/team/onboarding/me')).body;
      const keys = me.questions.map((q: { key: string }) => q.key);
      expect(keys).toContain('portfolio_url');
      expect(keys).toContain('design_focus');
      expect(keys).not.toContain('calling_experience');
    });
  });

  describe('sales home, sales bars and offboarding', () => {
    let fx: { camp: string; opportunities: string[] };
    it('sales home shows only the signed-in rep’s own numbers', async () => {
      fx = await lieFixture(rep.membershipId, { calls: 4, bookings: 2, followUps: 1 });
      await lieFixture(rep2.membershipId, { calls: 7, bookings: 1, followUps: 0 });
      const r = (await rep.get('/api/team/sales-home')).body;
      expect(r.goal).toMatchObject({ value: 45, made: 4 });
      expect(r.followUps).toEqual({ overdue: 1, today: 0, upcoming: 0 });
      expect(r.appointments.upcoming).toBe(2);
      expect(r.appointments.next.map((x: { business: string }) => x.business)).toEqual(expect.arrayContaining(['Synthetic Plumbing 0', 'Synthetic Plumbing 1']));
      expect(r.weeklyMeetings).toHaveLength(8);
      expect(r.weeklyMeetings.reduce((s: number, w: { meetings: number }) => s + w.meetings, 0)).toBe(2);
      const bars = (await rep.get('/api/team/sales')).body.reps;
      expect(bars).toHaveLength(1);
      expect(bars[0]).toMatchObject({ membership_id: rep.membershipId, calls: 4, conversations: 2, interested: 2, meetings: 2 });
      const all = (await owner.get('/api/team/sales?days=30')).body.reps;
      expect(all.map((x: { membership_id: string }) => x.membership_id).sort()).toEqual([rep.membershipId, rep2.membershipId].sort());
      // The directory: staff see only themselves.
      const dir = (await rep.get('/api/team/directory')).body;
      expect(dir.people).toHaveLength(1);
      expect(dir.counts).toBeNull();
      const odir = (await owner.get('/api/team/directory')).body;
      expect(odir.counts.total).toBeGreaterThanOrEqual(4);
    });

    it('removing access reclaims leads, closes call sessions, hands over follow-ups and lists the external steps', async () => {
      await h.db.query(`insert into ops.lie_call_sessions (organization_id, caller_membership_id, opportunity_ids, idempotency_key) values ($1,$2,$3,'sess-1')`, [h.orgId, rep.membershipId, fx.opportunities]);
      expect((await rep.get(`/api/team/people/${rep.membershipId}/external-actions`)).status).toBe(404);
      await owner.stepUp();
      const r = await owner.post(`/api/team/people/${rep.membershipId}/remove-access`, { reassignTo: rep2.membershipId, reason: 'Synthetic contract ended' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ leadsReclaimed: 2, callSessionsClosed: 1, followUpsReassigned: 1 });
      expect(r.body.externalActions.map((x: { key: string }) => x.key)).toEqual(expect.arrayContaining(['google_workspace', 'github', 'dokploy', 'stripe', 'docuseal', 'whatsapp', 'shared_credentials']));
      expect((await h.db.query(`select count(*)::int n from ops.lie_opportunities where caller_membership_id=$1`, [rep2.membershipId])).rows[0].n).toBe(3);
      expect((await h.db.query(`select assigned_to from ops.lie_follow_ups where opportunity_id=$1`, [fx.opportunities[0]])).rows[0].assigned_to).toBe(rep2.membershipId);
      expect((await rep.get('/api/team/sales-home')).status).toBe(401);
      // Repeat is safe and changes nothing.
      const again = (await owner.post(`/api/team/people/${rep.membershipId}/remove-access`, { reassignTo: null, reason: 'retry' })).body;
      expect(again).toMatchObject({ leadsReclaimed: 0, callSessionsClosed: 0, followUpsReassigned: 0, changed: false });
      expect(again.externalActions).toHaveLength(7);
      const list = (await owner.get(`/api/team/people/${rep.membershipId}/external-actions`)).body;
      expect((await manager.post(`/api/team/external-actions/${list[0].id}`, { status: 'done' })).status).toBe(403);
      expect((await owner.post(`/api/team/external-actions/${list[0].id}`, { status: 'done' })).status).toBe(200);
      expect((await owner.get(`/api/team/people/${rep.membershipId}/external-actions`)).body[0].status).toBe('done');
    });
  });

  it('integrations: read-only status for owner and manager, never a secret value; staff refused', async () => {
    expect((await rep2.get('/api/team/integrations')).status).toBe(403);
    const r = await owner.get('/api/team/integrations');
    expect(r.status).toBe(200);
    expect(r.body.readOnly).toBe(true);
    expect(r.body.providers.map((p: { key: string }) => p.key)).toEqual(expect.arrayContaining(['auth', 'storage', 'stripe', 'docuseal', 'google', 'email', 'whatsapp', 'intake']));
    const flags = Object.fromEntries(r.body.flags.map((f: { name: string; on: boolean }) => [f.name, f.on]));
    expect(flags).toMatchObject({ OPS_FLAG_EMAIL: false, OPS_FLAG_PAYMENTS: false, OPS_FLAG_LIE_WEB_RESEARCH: false });
    expect(r.body.providers.find((p: { key: string }) => p.key === 'pay_broker').configured).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(PAY_BROKER_SECRET);
    expect(JSON.stringify(r.body)).not.toContain(h.cfg.auth.fixtureSecret!);
    expect((await manager.get('/api/team/integrations')).status).toBe(200);
  });
});
