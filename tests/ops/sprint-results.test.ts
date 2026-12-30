import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { addDays, localDay, startOfDay } from '../../server/ops/analytics-period';
import { MIN_COHORT, coach, type Week } from '../../server/ops/sprint-results';

// Sprint results (docs/sprint-90, slice 4). Synthetic fixtures only.

const f = (contacted: number, responded: number, meetings: number, held: number, paid: number) => ({ contacted, responded, meetings, held, paid });
const week = (n: number, total: ReturnType<typeof f>, complete = true): Week => ({ week: n, from: '', to: '', days: 7, complete, lanes: { quick_wins: total, growth: f(0, 0, 0, 0, 0) }, total, netMinor: 0 });

describe('coaching (pure)', () => {
  it('never reads an incomplete week, and says so when the cohort is too small', () => {
    expect(coach([week(1, f(50, 1, 0, 0, 0), false)])).toMatchObject({ week: null, text: expect.stringMatching(/first full week/) });
    const small = coach([week(1, f(12, 3, 1, 1, 0))]);
    expect(small).toMatchObject({ denominator: 12, rate: null, warning: `Not enough data: 12 of ${MIN_COHORT} needed.` });
  });
  it('gives one recommendation with its denominator, in funnel order', () => {
    expect(coach([week(1, f(40, 1, 0, 0, 0))])).toMatchObject({ metric: 'response rate', denominator: 40, rate: 2.5, text: expect.stringMatching(/Tighten the opener/) });
    expect(coach([week(1, f(40, 10, 1, 1, 0))])).toMatchObject({ metric: 'meeting rate', denominator: 40, text: expect.stringMatching(/Ask for the demo/) });
    expect(coach([week(1, f(40, 10, 5, 2, 0))])).toMatchObject({ metric: 'held rate', text: expect.stringMatching(/Confirm the day before/) });
    expect(coach([week(1, f(40, 10, 5, 4, 0))])).toMatchObject({ metric: 'paid rate', rate: 0, text: expect.stringMatching(/same day/) });
    expect(coach([week(1, f(40, 10, 5, 4, 1))])).toMatchObject({ metric: 'paid rate', rate: 2.5, text: expect.stringMatching(/holding/) });
    // The latest complete week decides, not the running one.
    expect(coach([week(1, f(40, 1, 0, 0, 0)), week(2, f(40, 10, 5, 4, 1), false)]).week).toBe(1);
  });
});

describeDb('sprint results', () => {
  let h: Harness;
  let off: Harness;
  let owner: Session;
  beforeAll(async () => {
    h = await harness({ OPS_FLAG_SPRINT: 'on' });
    off = await harness({});
    owner = await h.user('owner@results.test', 'owner');
  });
  afterAll(async () => { await h?.close(); await off?.close(); });

  const TZ = 'America/Denver';
  let start = '';
  let n = 0;
  const campaign = async (mode: string) => (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,$2,$3,'UT','{Salt Lake}','{barber}') returning id`, [h.orgId, `Results ${mode}`, mode])).rows[0].id as string;
  async function contact(camp: string, day: number, outcome = 'no_answer', reached = 'owner', business?: string) {
    n++;
    const b = business ?? (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, state, timezone, industry)
       values ($1,$2,$3,lower($3),$4,'Herriman','UT',$5,'barber') returning id`, [h.orgId, `res-${n}`, `Results Shop ${n}`, `+1801555${String(2000 + n)}`, TZ])).rows[0].id as string;
    const o = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, status, approval_status) values ($1,$2,$3,'{}','qualified','approved') returning id`, [h.orgId, b, camp])).rows[0].id as string;
    const at = new Date(startOfDay(addDays(start, day - 1), TZ).getTime() + 15 * 3600_000);
    await h.db.query(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, idempotency_key, created_at) values ($1,$2,$3,$4,$5,'unknown',$6,$7)`,
      [h.orgId, o, owner.membershipId, outcome, reached, key(), at]);
    return { b, o };
  }
  const results = async (s: Session = owner) => (await s.get('/api/sprint/results'));

  it('owner only, flag on; no sprint → null', async () => {
    const rep = await h.user('rep@results.test', 'staff');
    expect((await rep.get('/api/sprint/results')).status).toBe(403);
    const o2 = await off.user('owner@off-results.test', 'owner');
    expect((await o2.get('/api/sprint/results')).status).toBe(404);
    expect((await results()).body).toEqual({ sprint: null });
  });

  it('weekly cohorts by lane with one denominator; a business counts once across lanes; the running week is incomplete', async () => {
    await owner.post('/api/sprint/start', { idempotencyKey: key() });
    // Day 10 today: weeks 1 (days 1–7, complete) and 2 (days 8–14, running).
    start = addDays(localDay(new Date(), TZ), -9);
    await h.db.query(`update ops.owner_sprints set start_date=$1`, [start]);
    const qw = await campaign('quick_wins'), gr = await campaign('free_scrape');
    // Week 1: 3 Quick Wins reached (1 interested, then booked), 2 Growth reached, 1 nobody (not a contact).
    await contact(qw, 2, 'interested');
    const booked = await contact(qw, 3, 'callback');
    await h.db.query(`insert into ops.lie_bookings (organization_id, opportunity_id, starts_at, ends_at, organizer_timezone, prospect_timezone, save_status, idempotency_key) values ($1,$2,now(),now()+interval '30 minutes',$3,$3,'done',$4)`,
      [h.orgId, booked.o, TZ, key()]);
    await contact(qw, 4);
    const g1 = await contact(gr, 5);
    await contact(gr, 6, 'declined', 'gatekeeper');
    await contact(qw, 6, 'no_answer', 'nobody');
    // The same Growth business reached again in week 2 through a Quick Wins search: still one first contact, in week 1.
    await contact(qw, 9, 'interested', 'owner', g1.b);
    // Week 2: one new Quick Wins contact.
    await contact(qw, 10);
    const r = (await results()).body;
    expect(r.frozen).toBe(false);
    expect(r.sprint).toMatchObject({ day: 10, state: 'active' });
    const [w1, w2] = r.report.weeks;
    expect(w1).toMatchObject({ week: 1, complete: true, days: 7, from: start, to: addDays(start, 6) });
    expect(w1.lanes.quick_wins).toEqual({ contacted: 3, responded: 2, meetings: 1, held: 0, paid: 0 });
    // The Growth business responded later (week 2): it counts for its week-1 cohort.
    expect(w1.lanes.growth).toEqual({ contacted: 2, responded: 1, meetings: 0, held: 0, paid: 0 });
    expect(w1.total.contacted).toBe(5);
    expect(w2).toMatchObject({ week: 2, complete: false });
    expect(w2.total.contacted).toBe(1);
    expect(r.report.coaching).toMatchObject({ week: 1, denominator: 5, warning: expect.stringMatching(/Not enough data: 5 of 20/) });
    expect(r.report.milestones[0]).toMatchObject({ day: 7, targetMinor: 30_000, state: 'closed', cumulativeMinor: 0, met: false });
    expect(r.report.milestones[1]).toMatchObject({ day: 30, state: 'open', met: null });
    expect(r.report.notes.join(' ')).toMatch(/Cold emails are not counted yet/);
  });

  it('cash per week and per milestone: receipts less refunds, demo and pre-sprint excluded', async () => {
    const at = (day: number) => new Date(startOfDay(addDays(start, day - 1), TZ).getTime() + 18 * 3600_000);
    const ins = (kind: string, amt: number, when: Date, demo = false) => h.db.query(
      `insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, is_demo, dedupe_key, occurred_at) values ($1,$2,$3,'usd',false,$4,$5,$6)`, [h.orgId, kind, amt, demo, key(), when]);
    await ins('payment', 30_000, at(3));
    await ins('payment', 30_000, at(6));
    await ins('refund', -5_000, at(9));
    await ins('payment', 99_999, at(4), true);
    await ins('payment', 77_777, at(-2));
    const r = (await results()).body.report;
    expect(r.weeks.map((w: any) => w.netMinor)).toEqual([60_000, -5_000]);
    expect(r.milestones[0]).toMatchObject({ day: 7, cumulativeMinor: 60_000, met: true });
  });

  it('finish freezes the report once; later payments show as a correction, not inside the frozen figure', async () => {
    const t = (await owner.get('/api/sprint/today')).body;
    expect((await owner.post('/api/sprint/finish', { idempotencyKey: key(), expectedRevision: t.sprint.revision, reason: 'Test finish' })).status).toBe(200);
    const a = (await results()).body;
    expect(a.frozen).toBe(true);
    expect(a.report.weeks.map((w: any) => w.netMinor)).toEqual([60_000, -5_000]);
    expect(a.correctionMinor).toBe(0);
    await h.db.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, is_demo, dedupe_key, occurred_at) values ($1,'payment',30000,'usd',false,false,$2,now())`, [h.orgId, key()]);
    const b = (await results()).body;
    expect(b.report).toEqual(a.report);
    expect(b.correctionMinor).toBe(30_000);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='sprint.report_frozen'`)).rows[0].n).toBe(1);
  });

  it('after day 90 the first read freezes the report without finishing, and capped at 13 weeks', async () => {
    await owner.post('/api/sprint/start', { idempotencyKey: key() });
    const s2 = addDays(localDay(new Date(), TZ), -95);
    await h.db.query(`update ops.owner_sprints set start_date=$1 where state='active'`, [s2]);
    const r = (await results()).body;
    expect(r).toMatchObject({ frozen: true, sprint: { day: 91, state: 'active' } });
    expect(r.report.weeks).toHaveLength(13);
    expect(r.report.weeks.at(-1)).toMatchObject({ week: 13, days: 6, complete: true, to: addDays(s2, 89) });
    expect(r.report.milestones.every((m: any) => m.state === 'closed')).toBe(true);
  });
});
