import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// G2 (MB-13.14, MB-4.15, MB-10.8 team read): the signed-in member's own
// dialing policy read (the Outreach screens use it to hide what the server
// would refuse), per-pitch conversion stats from recorded call attempts
// (organization-scoped, approved_pitches enforced, staff see only the
// pitches they may use, "not enough data" below the threshold), the pitch
// version recorded with "Meeting booked", and the team-side portal read
// that the authoring card shows. Synthetic businesses only, no providers.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const CAPS = ['business_intelligence', 'client_showcase', 'approved_pitches', 'book_appointments', 'log_follow_ups', 'create_lead_searches', 'assign_leads', 'send_proposals', 'offer_discounts'] as const;
type Cap = (typeof CAPS)[number];
const caps = (on: Cap[]) => Object.fromEntries(CAPS.map((c) => [c, on.includes(c)])) as Record<Cap, boolean>;
const CALLING: Cap[] = ['business_intelligence', 'client_showcase', 'approved_pitches', 'book_appointments', 'log_follow_ups'];

describeDb('G2: self policy, pitch conversion, portal authoring read', () => {
  let h: Harness;
  let owner: Session, manager: Session, rep: Session, basic: Session, noPitch: Session, outsider: Session, client: Session;
  let n = 0;
  let clientId: string;

  async function lead(orgId: string, caller: string | null) {
    n++;
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,'Synthetic search','free_scrape','UT','{Salt Lake}','{plumbing}') returning id`, [orgId])).rows[0].id;
    const b = (await h.db.query(
      `insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, hq_county, state, timezone, industry)
       values ($1,$2,$3,lower($3),$4,'Sandy','Salt Lake','UT','America/Denver','plumbing') returning id`, [orgId, `g2-${n}`, `Synthetic Plumbing ${n}`, `+1801555${String(4000 + n)}`])).rows[0].id;
    return (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, caller_membership_id) values ($1,$2,$3,'{}',$4) returning id`, [orgId, b, camp, caller])).rows[0].id as string;
  }
  async function policy(s: Session, on: Cap[]) {
    ok(await owner.put(`/api/team/dialing/${s.membershipId}`, {
      expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false }, dailyCallGoal: 25,
      capabilities: caps(on), discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [],
    }), 'policy');
  }
  /** Synthetic attempts straight into the table (bulk counts for the threshold). */
  async function attempts(orgId: string, caller: string, versionId: string | null, rows: Array<{ outcome: string; reached: string }>) {
    for (const r of rows) {
      const opp = await lead(orgId, null);
      await h.db.query(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, pitch_version_id, idempotency_key) values ($1,$2,$3,$4,$5,'unknown',$6,$7)`,
        [orgId, opp, caller, r.outcome, r.reached, versionId, key()]);
    }
  }

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    owner = await h.user('owner@g2.test', 'owner');
    manager = await h.user('manager@g2.test', 'manager');
    rep = await h.user('rep@g2.test', 'staff');
    basic = await h.user('basic@g2.test', 'staff');
    noPitch = await h.user('nopitch@g2.test', 'staff');
    outsider = await h.user('owner@other-g2.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();
    await policy(rep, CALLING);
    await policy(noPitch, ['business_intelligence', 'log_follow_ups']);
    clientId = ok(await owner.post('/api/clients', { name: 'Synthetic Dental' })).id;
    client = await h.user('dental@g2.test', 'client', { clientId });
  }, 60_000);
  afterAll(async () => h?.close());

  it('self policy: each member reads only their own effective policy', async () => {
    const b = ok(await basic.get('/api/me/dialing'));
    expect(b.policy).toMatchObject({ membershipId: basic.membershipId, source: 'default', version: 0 });
    expect(b.policy.capabilities.create_lead_searches).toBe(false);
    expect(b.policy.scopes).toEqual({ assigned_leads: true, neighborhoods: false, shared_pool: false });
    expect(b.canEdit).toBe(false);
    expect(b.catalog.capabilities.find((c: any) => c.key === 'create_lead_searches').label).toBe('Create lead searches');
    const r = ok(await rep.get('/api/me/dialing'));
    expect(r.policy).toMatchObject({ source: 'policy', version: 1, dailyCallGoal: 25 });
    expect(r.policy.capabilities).toEqual(caps(CALLING));
    expect(ok(await owner.get('/api/me/dialing')).policy.source).toBe('owner');
    const m = ok(await manager.get('/api/me/dialing')).policy;
    expect(m.source).toBe('manager');
    expect(m.capabilities.create_lead_searches).toBe(true);
    expect(m.capabilities.send_proposals).toBe(false);
    // Another person's policy stays private to staff (404, audited); clients never dial.
    expect((await basic.get(`/api/team/dialing/${rep.membershipId}`)).status).toBe(404);
    expect((await client.get('/api/me/dialing')).status).not.toBe(200);
    // Owner changes are seen on the next read (never cached).
    await policy(basic, [...CALLING, 'create_lead_searches']);
    expect(ok(await basic.get('/api/me/dialing')).policy.capabilities.create_lead_searches).toBe(true);
  });

  it('pitch stats: real counts per version, rates only above the threshold, organization-scoped', async () => {
    const pitches = ok(await owner.get('/api/lie/pitches')) as any[];
    expect(pitches.length).toBeGreaterThanOrEqual(2);
    const [p1, p2] = pitches;
    // Fresh organization: every version is listed with zero and "not enough data".
    const empty = ok(await owner.get('/api/lie/pitches/stats'));
    expect(empty.threshold).toBe(10);
    expect(empty.versions.every((v: any) => v.used === 0 && v.enough === false && v.rates === null)).toBe(true);

    // One outcome through the real route, with the pitch the rep had open.
    const opp = await lead(h.orgId, null);
    ok(await rep.post(`/api/lie/opportunities/${opp}/outcomes`, { idempotencyKey: key(), outcome: 'interested', pitchVersionId: p1.version_id, notes: 'Wants a quote' }), 'outcome');
    // An unknown or foreign pitch version is refused.
    const otherOrgPitch = (ok(await outsider.get('/api/lie/pitches')) as any[])[0].version_id;
    expect((await rep.post(`/api/lie/opportunities/${await lead(h.orgId, null)}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', pitchVersionId: otherOrgPitch })).status).toBe(400);
    // Eleven more for p1 (12 total): 5 owner conversations, 2 meetings; 3 for p2; 2 without a pitch.
    await attempts(h.orgId, rep.membershipId, p1.version_id, [
      ...Array.from({ length: 6 }, () => ({ outcome: 'no_answer', reached: 'nobody' })),
      { outcome: 'not_interested', reached: 'owner' }, { outcome: 'callback', reached: 'gatekeeper' },
      { outcome: 'interested', reached: 'owner' }, { outcome: 'meeting_booked', reached: 'owner' }, { outcome: 'meeting_booked', reached: 'owner' },
    ]);
    await attempts(h.orgId, owner.membershipId, p2.version_id, [{ outcome: 'interested', reached: 'owner' }, { outcome: 'no_answer', reached: 'nobody' }, { outcome: 'no_answer', reached: 'nobody' }]);
    await attempts(h.orgId, rep.membershipId, null, [{ outcome: 'no_answer', reached: 'nobody' }, { outcome: 'no_answer', reached: 'nobody' }]);
    // The other organization's calls with ITS pitch never show up here.
    await attempts(h.org2Id, outsider.membershipId, otherOrgPitch, Array.from({ length: 15 }, () => ({ outcome: 'meeting_booked', reached: 'owner' })));

    const s = ok(await owner.get('/api/lie/pitches/stats'));
    const v1 = s.versions.find((v: any) => v.versionId === p1.version_id);
    const v2 = s.versions.find((v: any) => v.versionId === p2.version_id);
    expect(v1).toMatchObject({ used: 12, conversations: 5, interested: 4, meetings: 2, enough: true, current: true });
    expect(v1.rates).toEqual({ conversation: 41.7, interestPerConversation: 80, meetingPerCall: 16.7 });
    expect(v2).toMatchObject({ used: 3, conversations: 1, interested: 1, meetings: 0, enough: false, rates: null });
    expect(s.callsWithoutPitch).toBe(2); // the refused foreign-pitch attempt was never saved
    expect(s.versions.some((v: any) => v.versionId === otherOrgPitch)).toBe(false);
    const sum = s.versions.reduce((a: number, v: any) => a + v.used, 0);
    expect(sum).toBe(15);
    // No per-caller breakdown in the payload.
    expect(JSON.stringify(s)).not.toContain(rep.membershipId);

    // The other organization sees only its own numbers.
    const o = ok(await outsider.get('/api/lie/pitches/stats'));
    expect(o.versions.find((v: any) => v.versionId === otherOrgPitch)).toMatchObject({ used: 15, meetings: 15 });
    expect(o.versions.some((v: any) => v.versionId === p1.version_id)).toBe(false);
    expect(o.callsWithoutPitch).toBe(0);
  });

  it('pitch stats: staff need Approved pitches (403, audited) and see only base pitches and their own variants', async () => {
    const r = await noPitch.get('/api/lie/pitches/stats');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('dialing_capability');
    const audit = (await h.db.query(`select metadata->>'capability' cap from ops.audit_events where action='dialing.denied' and actor_id=$1`, [noPitch.membershipId])).rows.map((x: any) => x.cap);
    expect(audit).toContain('approved_pitches');
    expect((await client.get('/api/lie/pitches/stats')).status).not.toBe(200);
    // A manager's private variant is not in a rep's stats; the rep's own is.
    const base = (ok(await owner.get('/api/lie/pitches')) as any[])[0];
    const mv = ok(await manager.post('/api/lie/pitches', { name: 'Manager variant', fromTemplateId: base.id }));
    const rv = ok(await rep.post('/api/lie/pitches', { name: 'Rep variant', fromTemplateId: base.id }));
    const repStats = ok(await rep.get('/api/lie/pitches/stats'));
    const ids = new Set(repStats.versions.map((v: any) => v.templateId));
    expect(ids.has(rv.id ?? rv.templateId)).toBe(true);
    expect(ids.has(mv.id ?? mv.templateId)).toBe(false);
    expect(repStats.versions.find((v: any) => v.versionId === base.version_id)).toMatchObject({ used: 12 });
    const mgr = ok(await manager.get('/api/lie/pitches/stats'));
    expect(new Set(mgr.versions.map((v: any) => v.templateId)).has(rv.id ?? rv.templateId)).toBe(true);
  });

  it('meeting booked records the pitch version the rep had open', async () => {
    const pitches = ok(await owner.get('/api/lie/pitches')) as any[];
    const p2 = pitches[1];
    const opp = await lead(h.orgId, null);
    const slots = ok(await owner.get(`/api/lie/opportunities/${opp}/slots`), 'slots');
    expect(slots.slots.length).toBeGreaterThan(0);
    const body = { firstName: 'Dana', lastName: 'Reyes', phone: '(801) 555-0142', service: 'revamp', startsAt: slots.slots[0].start, minutes: slots.minutes, idempotencyKey: key(), pitchVersionId: p2.version_id };
    expect((await owner.post(`/api/lie/opportunities/${opp}/meeting-booked`, { ...body, pitchVersionId: 'not-an-id' })).status).toBe(400);
    ok(await owner.post(`/api/lie/opportunities/${opp}/meeting-booked`, body), 'meeting booked');
    const a = (await h.db.query(`select outcome, pitch_version_id from ops.lie_call_attempts where opportunity_id=$1`, [opp])).rows;
    expect(a).toEqual([{ outcome: 'meeting_booked', pitch_version_id: p2.version_id }]);
    const v2 = ok(await owner.get('/api/lie/pitches/stats')).versions.find((v: any) => v.versionId === p2.version_id);
    expect(v2).toMatchObject({ used: 4, meetings: 1, interested: 2 });
  });

  it('portal authoring read: what the team published, numbers hidden from staff, isolation', async () => {
    ok(await owner.put(`/api/clients/${clientId}/portal/weekly-update`, { weekOf: '2026-12-07', body: 'Your new booking page is live.' }));
    ok(await owner.post(`/api/clients/${clientId}/portal/changelog`, { what: 'Booking page', why: 'Fewer missed calls.', visible: true }));
    ok(await manager.post(`/api/clients/${clientId}/portal/changelog`, { what: 'Internal QA note', visible: false }));
    ok(await manager.post(`/api/clients/${clientId}/portal/resources`, { kind: 'guide', title: 'Edit your hours', url: 'https://guides.example/hours' }));
    ok(await manager.put(`/api/clients/${clientId}/portal/metrics`, { metric: 'inquiries', periodStart: '2026-12-07', value: 14, source: 'Google Business Profile' }));
    // Revenue: managers are refused; the owner records it with a fresh step-up.
    expect((await manager.put(`/api/clients/${clientId}/portal/metrics`, { metric: 'revenue_minor', periodStart: '2026-12-07', value: 120000, source: 'Bank statement' })).status).not.toBe(200);
    ok(await owner.put(`/api/clients/${clientId}/portal/metrics`, { metric: 'revenue_minor', periodStart: '2026-12-07', value: 120000, source: 'Bank statement' }));
    const d = ok(await owner.get(`/api/clients/${clientId}/portal`));
    expect(d.updates[0]).toMatchObject({ week_of: '2026-12-07', body: 'Your new booking page is live.' });
    expect(d.changelog.map((c: any) => `${c.what}:${c.visible_to_client}`)).toEqual(expect.arrayContaining(['Booking page:true', 'Internal QA note:false']));
    expect(d.resources[0]).toMatchObject({ title: 'Edit your hours', url: 'https://guides.example/hours' });
    expect(d.metrics.map((m: any) => `${m.metric}:${m.value}`).sort()).toEqual(['inquiries:14', 'revenue_minor:120000']);
    expect(d).toMatchObject({ canPublish: true, canRecordRevenue: true, canViewAs: true });
    expect(ok(await manager.get(`/api/clients/${clientId}/portal`))).toMatchObject({ canPublish: true, canRecordRevenue: false, canViewAs: false });
    // Staff with access read requests but not the numbers; without access, 404.
    expect((await rep.get(`/api/clients/${clientId}/portal`)).status).toBe(404);
    ok(await owner.post(`/api/team/members/${rep.membershipId}/access`, { clientId, grant: true }));
    const s = ok(await rep.get(`/api/clients/${clientId}/portal`));
    expect(s).toMatchObject({ canPublish: false, metrics: null });
    expect((await outsider.get(`/api/clients/${clientId}/portal`)).status).toBe(404);
    // The client sees the published update and only the visible change.
    const c = ok(await client.get('/api/portal/v2'));
    expect(c.weeklyUpdate.body).toBe('Your new booking page is live.');
    expect(c.changelog.map((x: any) => x.what)).toEqual(['Booking page']);
    expect(c.numbers.inquiries.total).toBe(14);
  });
});
