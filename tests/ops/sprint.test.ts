import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { localDay } from '../../server/ops/analytics-period';
import {
  DEFAULT_POLICY, allowedIn, businessDaysBetween, dayNumber, laneGap, orderQueue, routineDue, suggestMode, targetFor, type QueueItem,
} from '../../server/ops/sprint';
import { PRESETS, laneOf, presetFor } from '../../ops-app/src/outreach/playbook';

// The owner's 90-day sprint (docs/sprint-90): Home → Today. Synthetic
// fixtures only; no message, call or payment leaves the test database.

const item = (over: Partial<QueueItem>): QueueItem => ({
  kind: 'call', sourceType: 'lane', sourceId: 'x', title: 't', reason: 'r', dueAt: null, createdAt: '2027-01-04T15:00:00.000Z', href: '/app', deferrable: true, ...over,
});

describe('sprint rules', () => {
  it('counts days by the Denver calendar across both DST changes', () => {
    // Spring forward 2027-03-14, fall back 2027-11-07: a day is a date, not 24 hours.
    expect(dayNumber('2027-03-10', '2027-03-15')).toBe(6);
    expect(dayNumber('2027-11-01', '2027-11-08')).toBe(8);
    expect(localDay(new Date('2027-03-14T08:30:00Z'), 'America/Denver')).toBe('2027-03-14');
    expect(localDay(new Date('2027-03-15T05:59:00Z'), 'America/Denver')).toBe('2027-03-14');
    expect(localDay(new Date('2027-11-08T06:59:00Z'), 'America/Denver')).toBe('2027-11-07');
    expect(localDay(new Date('2027-11-08T07:00:00Z'), 'America/Denver')).toBe('2027-11-08');
    expect(dayNumber('2027-01-04', '2027-04-03')).toBe(90);
    expect(dayNumber('2027-01-04', '2027-04-04')).toBe(91);
  });
  it('computes each lane gap from today’s first contacts and ready leads', () => {
    expect(laneGap(30, 8, 12)).toBe(10);
    expect(laneGap(10, 3, 9)).toBe(0);
    expect(laneGap(30, 40, 0)).toBe(0);
  });
  it('orders promises before delivery, routine work, new leads and review', () => {
    const q = orderQueue([
      item({ kind: 'review', sourceType: 'approvals', sourceId: 'pending' }),
      item({ kind: 'call', sourceId: 'quick_wins' }),
      ...Array.from({ length: 15 }, (_, n) => item({ kind: 'routine', sourceType: 'opportunity', sourceId: `r${n}` })),
      item({ kind: 'promise', sourceType: 'callback', sourceId: 'cb', dueAt: '2027-01-04T17:00:00.000Z', deferrable: false }),
      item({ kind: 'delivery_overdue', sourceType: 'task', sourceId: 't1', dueAt: '2027-01-03T17:00:00.000Z', deferrable: false }),
    ]);
    expect(q[0].sourceId).toBe('cb');
    expect(q[1].sourceId).toBe('t1');
    expect(q.at(-1)!.kind).toBe('review');
    // Ties break by due, then created, then id.
    const tie = orderQueue([item({ kind: 'routine', sourceId: 'b' }), item({ kind: 'routine', sourceId: 'a' })]);
    expect(tie.map((x) => x.sourceId)).toEqual(['a', 'b']);
  });
  it('delivery and weekend days keep promises and due work, nothing else', () => {
    for (const mode of ['delivery', 'commitments'] as const) {
      expect(allowedIn(mode, 'promise')).toBe(true);
      expect(allowedIn(mode, 'delivery_due')).toBe(true);
      expect(allowedIn(mode, 'call')).toBe(false);
      expect(allowedIn(mode, 'routine')).toBe(false);
    }
    expect(suggestMode('2027-01-09', 0)).toBe('commitments'); // Saturday
    expect(suggestMode('2027-01-11', 1)).toBe('delivery');
    expect(suggestMode('2027-01-11', 0)).toBe('sales');
  });
  it('suggests a follow-up at +3 business days, a final one at +7, then closes', () => {
    expect(businessDaysBetween('2027-01-08', '2027-01-13')).toBe(3); // Fri → Wed
    expect(routineDue('2027-01-08', 1, '2027-01-12')).toBeNull();
    expect(routineDue('2027-01-08', 1, '2027-01-13')).toBe('first');
    expect(routineDue('2027-01-08', 2, '2027-01-14')).toBeNull();
    expect(routineDue('2027-01-08', 2, '2027-01-19')).toBe('final');
    expect(routineDue('2027-01-08', 3, '2027-01-30')).toBe('closed');
  });
  it('targets are cumulative milestones', () => {
    expect(targetFor(DEFAULT_POLICY, 1)).toEqual({ day: 7, minor: 30_000 });
    expect(targetFor(DEFAULT_POLICY, 31)).toEqual({ day: 60, minor: 800_000 });
    expect(targetFor(DEFAULT_POLICY, 120)).toEqual({ day: 90, minor: 1_500_000 });
  });
});

describe('sprint playbook', () => {
  it('has the twenty presets, ten per lane, and matches industry keys', () => {
    expect(PRESETS).toHaveLength(20);
    expect(PRESETS.filter((p) => p.lane === 'quick_wins')).toHaveLength(10);
    expect(presetFor('barber', 'quick_wins')?.industry).toBe('Barber');
    expect(presetFor('Mobile Detailing', 'quick_wins')?.show).toBe('ZIP to service selection');
    expect(presetFor('commercial_cleaning', 'growth')?.industry).toBe('Commercial cleaning');
    expect(presetFor('roofing_contractor', 'growth')?.industry).toBe('Roofing');
    expect(presetFor('general_contractor', 'growth')?.industry).toBe('Remodeling');
    expect(presetFor('plumbing', 'growth')).toBeNull();
    expect(presetFor(null, 'growth')).toBeNull();
    expect(laneOf('quick_wins')).toBe('quick_wins');
    expect(laneOf('free_scrape')).toBe('growth');
  });
});

describeDb('owner sprint: Home → Today', () => {
  let h: Harness;
  let off: Harness;
  let owner: Session;
  beforeAll(async () => {
    h = await harness({ OPS_FLAG_SPRINT: 'on' });
    off = await harness({});
    owner = await h.user('owner@sprint.test', 'owner');
  });
  afterAll(async () => { await h?.close(); await off?.close(); });

  const today = async (s: Session = owner) => (await s.get('/api/sprint/today')).body;
  let n = 0;
  async function lead(campaign: string, status = 'qualified', approval = 'approved', phone = true) {
    n++;
    const b = (await h.db.query(
      `insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, hq_county, state, timezone, industry)
       values ($1,$2,$3,lower($3),$4,'Herriman','Salt Lake','UT','America/Denver','barber') returning id`,
      [h.orgId, `sprint-${n}`, `Synthetic Shop ${n}`, phone ? `+1801555${String(1000 + n)}` : null])).rows[0].id as string;
    const o = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, status, approval_status) values ($1,$2,$3,'{}',$4,$5) returning id`,
      [h.orgId, b, campaign, status, approval])).rows[0].id as string;
    return { b, o };
  }
  const campaign = async (mode: string) => (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,$2,$3,'UT','{Salt Lake}','{barber}') returning id`, [h.orgId, `Synthetic ${mode}`, mode])).rows[0].id as string;
  const attempt = (o: string, reached: string, at = new Date()) => h.db.query(
    `insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, idempotency_key, created_at) values ($1,$2,$3,$4,$5,'unknown',$6,$7)`,
    [h.orgId, o, owner.membershipId, reached === 'nobody' ? 'no_answer' : 'interested', reached, key(), at]);

  it('is off by default and owner-only at the API', async () => {
    const o2 = await off.user('owner@off.test', 'owner');
    expect((await o2.get('/api/sprint/today')).body).toEqual({ enabled: false });
    expect((await o2.post('/api/sprint/start', { idempotencyKey: key() })).status).toBe(404);
    for (const role of ['manager', 'staff'] as const) {
      const s = await h.user(`${role}@sprint.test`, role);
      expect((await s.get('/api/sprint/today')).status).toBe(403);
      expect((await s.post('/api/sprint/start', { idempotencyKey: key() })).status).toBe(403);
    }
    const cid = (await owner.post('/api/clients', { name: 'Sprint Synthetic Client' })).body.id;
    const client = await h.user('client@sprint.test', 'client', { clientId: cid });
    expect((await client.get('/api/sprint/today')).status).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: '/api/sprint/today' })).statusCode).toBe(401);
  });

  it('before Start shows no sprint; concurrent starts make exactly one', async () => {
    const before = await today();
    expect(before).toMatchObject({ enabled: true, sprint: null, timezone: 'America/Denver' });
    const k = key();
    const results = await Promise.all([owner.post('/api/sprint/start', { idempotencyKey: k }), owner.post('/api/sprint/start', { idempotencyKey: key() }), owner.post('/api/sprint/start', { idempotencyKey: k })]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect((await h.db.query(`select count(*)::int n from ops.owner_sprints`)).rows[0].n).toBe(1);
    const t = await today();
    expect(t.sprint).toMatchObject({ day: 1, days: 90, state: 'active', revision: 1, frozen: false });
    expect(t.localDate).toBe(localDay(new Date(), 'America/Denver'));
    expect(t.money).toMatchObject({ netMinor: 0, firstCashMinor: 30_000 });
    const audits = (await h.db.query(`select count(*)::int n from ops.audit_events where action='sprint.started'`)).rows[0].n;
    expect(audits).toBe(1);
    // Another workspace's owner does not see it.
    const other = await h.user('owner@other.test', 'owner', { orgId: h.org2Id });
    expect((await today(other)).sprint).toBeNull();
  });

  it('lanes count only eligible unsent leads and first contacts once per business', async () => {
    const qw = await campaign('quick_wins');
    const gr = await campaign('free_scrape');
    for (let i = 0; i < 12; i++) await lead(qw);
    for (let i = 0; i < 8; i++) { const { o } = await lead(qw, 'interested'); await attempt(o, 'owner'); }
    // A business reached twice today still counts once.
    const twice = await lead(qw, 'interested');
    await attempt(twice.o, 'owner');
    await attempt(twice.o, 'owner');
    // Not ready: pending approval, suppressed, no phone, leased by someone else, unanswered.
    await lead(qw, 'qualified', 'pending_approval');
    const sup = await lead(qw);
    await h.db.query(`insert into ops.lie_suppressions (organization_id, business_id, reason, source) values ($1,$2,'opt_out','test')`, [h.orgId, sup.b]);
    await lead(qw, 'qualified', 'approved', false);
    const rep = await h.user('rep@sprint.test', 'staff');
    const leased = await lead(qw);
    await h.db.query(`insert into ops.lie_leases (opportunity_id, organization_id, membership_id, expires_at) values ($1,$2,$3, now() + interval '1 hour')`, [leased.o, h.orgId, rep.membershipId]);
    const noAnswer = await lead(qw, 'no_answer');
    await attempt(noAnswer.o, 'nobody');
    for (let i = 0; i < 9; i++) await lead(gr);
    for (let i = 0; i < 3; i++) { const { o } = await lead(gr, 'interested'); await attempt(o, 'owner'); }
    const t = await today();
    const q = t.lanes.find((l: { lane: string }) => l.lane === 'quick_wins');
    const g = t.lanes.find((l: { lane: string }) => l.lane === 'growth');
    expect(q).toMatchObject({ cap: 30, ready: 12, contactedToday: 9, gap: 9 });
    expect(g).toMatchObject({ cap: 10, ready: 9, contactedToday: 3, gap: 0 });
    expect(t.counts.pendingApproval).toBe(1);
    expect(t.next).toMatchObject({ kind: 'call', title: 'Power Hour · Quick Wins', href: '/app/outreach/calls?lane=quick_wins' });
    expect(t.queue.map((i: QueueItem) => i.kind)).toEqual(expect.arrayContaining(['call', 'review', 'supply']));
    expect(t.blockers.join(' ')).toContain('Quick Wins is 9 leads short');
    // Reading changed nothing.
    expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs`)).rows[0].n).toBe(0);
  });

  it('a callback due now comes first and survives a delivery day', async () => {
    const qw = (await h.db.query(`select id from ops.lie_campaigns where mode='quick_wins' limit 1`)).rows[0].id;
    const { o } = await lead(qw, 'callback');
    await h.db.query(`insert into ops.lie_follow_ups (organization_id, opportunity_id, reason, due_at, timezone, assigned_to) values ($1,$2,'Asked to talk after lunch', now() - interval '5 minutes','America/Denver',$3)`, [h.orgId, o, owner.membershipId]);
    let t = await today();
    expect(t.next).toMatchObject({ kind: 'promise', sourceType: 'callback', href: `/app/outreach/call/lead/${o}`, deferrable: false });
    // Switching to delivery needs a reason when it differs from the suggestion.
    const suggested = t.day.suggestedMode;
    const target = suggested === 'delivery' ? 'sales' : 'delivery';
    const bad = await owner.post('/api/sprint/day', { idempotencyKey: key(), expectedRevision: t.sprint.revision, mode: target });
    expect(bad.status).toBe(400);
    const ok = await owner.post('/api/sprint/day', { idempotencyKey: key(), expectedRevision: t.sprint.revision, mode: 'delivery', reason: 'Client launch due' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    t = await today();
    expect(t.day.mode).toBe('delivery');
    expect(t.next.sourceType).toBe('callback');
    expect(t.queue.some((i: QueueItem) => i.kind === 'call')).toBe(false);
    expect(t.counts.held).toBeGreaterThan(0);
    await owner.post('/api/sprint/day', { idempotencyKey: key(), expectedRevision: t.sprint.revision, mode: 'sales', reason: suggested === 'sales' ? undefined : 'Back to selling' });
  });

  it('stale edits are refused, retries are not applied twice, promises cannot be deferred', async () => {
    let t = await today();
    const rev = t.sprint.revision;
    const k = key();
    const a = await owner.post('/api/sprint/day', { idempotencyKey: k, expectedRevision: rev, minutesAvailable: 300 });
    expect(a.body).toMatchObject({ replayed: false, revision: rev + 1 });
    const again = await owner.post('/api/sprint/day', { idempotencyKey: k, expectedRevision: rev, minutesAvailable: 300 });
    expect(again.body).toMatchObject({ replayed: true, revision: rev + 1 });
    const stale = await owner.post('/api/sprint/day', { idempotencyKey: key(), expectedRevision: rev, minutesAvailable: 200 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale');
    t = await today();
    expect(t.day.minutesAvailable).toBe(300);
    const cb = t.queue.find((i: QueueItem) => i.sourceType === 'callback');
    const tomorrow = new Date(Date.parse(`${t.localDate}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect((await owner.post('/api/sprint/defer', { idempotencyKey: key(), expectedRevision: t.sprint.revision, sourceType: 'callback', sourceId: cb.sourceId, reason: 'busy', until: tomorrow })).status).toBe(400);
    // A lane can be deferred with a reason and a later date only.
    expect((await owner.post('/api/sprint/defer', { idempotencyKey: key(), expectedRevision: t.sprint.revision, sourceType: 'lane', sourceId: 'growth', reason: 'Quick Wins only today', until: t.localDate })).status).toBe(400);
    const d = await owner.post('/api/sprint/defer', { idempotencyKey: key(), expectedRevision: t.sprint.revision, sourceType: 'lane', sourceId: 'growth', reason: 'Quick Wins only today', until: tomorrow });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    t = await today();
    expect(t.queue.some((i: QueueItem) => i.sourceType === 'lane' && i.sourceId === 'growth')).toBe(false);
    expect(t.counts.deferred).toBe(1);
  });

  it('collected cash is payments less refunds since Start, excluding demo and earlier receipts', async () => {
    const ins = (kind: string, minor: number, at: string, demo = false) => h.db.query(
      `insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, is_demo, dedupe_key, occurred_at) values ($1,$2,$3,'usd',false,$4,$5,$6)`,
      [h.orgId, kind, minor, demo, key(), at]);
    const now = new Date();
    await ins('payment', 30_000, now.toISOString());
    await ins('payment', 30_000, now.toISOString());
    await ins('refund', -5_000, now.toISOString());
    await ins('payment', 99_900, now.toISOString(), true);
    await ins('payment', 50_000, new Date(now.getTime() - 3 * 86_400_000).toISOString());
    const t = await today();
    expect(t.money).toMatchObject({ paymentsMinor: 60_000, refundsMinor: 5_000, netMinor: 55_000 });
  });

  it('status is true for the owner only; the call queue carries each lead’s lane', async () => {
    expect((await owner.get('/api/sprint/status')).body).toEqual({ enabled: true });
    const rep = await h.user('rep2@sprint.test', 'staff');
    expect((await rep.get('/api/sprint/status')).body).toEqual({ enabled: false });
    const o2 = await off.user('owner2@off.test', 'owner');
    expect((await o2.get('/api/sprint/status')).body).toEqual({ enabled: false });
    const q = (await owner.get('/api/lie/queue')).body as Array<{ lane: string }>;
    expect(q.length).toBeGreaterThan(0);
    expect(new Set(q.map((x) => x.lane))).toEqual(new Set(['quick_wins', 'growth']));
  });

  it('closing early needs a blocker and next action; reopen works once; finish freezes the report', async () => {
    let t = await today();
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    const bare = await owner.post('/api/sprint/close', { idempotencyKey: key(), expectedRevision: t.sprint.revision });
    expect(bare.status).toBe(hour < 17 ? 400 : 200);
    t = await today();
    if (!t.day.closedAt) {
      const c = await owner.post('/api/sprint/close', { idempotencyKey: key(), expectedRevision: t.sprint.revision, blocker: 'Waiting on client logins', nextAction: 'Call Synthetic Shop 1 at 9' });
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      t = await today();
    }
    expect(t.day.closedAt).not.toBeNull();
    expect((await owner.post('/api/sprint/reopen', { idempotencyKey: key(), expectedRevision: t.sprint.revision })).status).toBe(200);
    t = await today();
    expect(t.day.closedAt).toBeNull();
    expect((await owner.post('/api/sprint/reopen', { idempotencyKey: key(), expectedRevision: t.sprint.revision })).status).toBe(409);
    // Policy change is audited with the old and new values.
    t = await today();
    expect((await owner.post('/api/sprint/policy', { idempotencyKey: key(), expectedRevision: t.sprint.revision, caps: { quick_wins: 25 }, reason: 'Fewer calls this week' })).status).toBe(200);
    const pol = (await h.db.query(`select metadata from ops.audit_events where action='sprint.policy_changed'`)).rows[0].metadata;
    expect(pol.old.caps.quick_wins).toBe(30);
    expect(pol.new.caps.quick_wins).toBe(25);
    t = await today();
    expect(t.lanes.find((l: { lane: string }) => l.lane === 'quick_wins').cap).toBe(25);
    const id = t.sprint.id;
    expect((await owner.post('/api/sprint/finish', { idempotencyKey: key(), expectedRevision: t.sprint.revision, reason: 'Synthetic test end' })).status).toBe(200);
    t = await today();
    expect(t.sprint).toMatchObject({ id, state: 'finished', frozen: true });
    expect(t.next).toBeNull();
    expect((await owner.post('/api/sprint/day', { idempotencyKey: key(), expectedRevision: t.sprint.revision, minutesAvailable: 10 })).status).toBe(409);
    // A new sprint starts only on an explicit press.
    const again = await owner.post('/api/sprint/start', { idempotencyKey: key() });
    expect(again.body.id).not.toBe(id);
    expect((await h.db.query(`select count(*)::int n from ops.owner_sprints`)).rows[0].n).toBe(2);
  });
});
