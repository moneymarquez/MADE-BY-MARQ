import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { SPRINT_OFFERS, sprintOfferRows } from '../../server/ops/sprint-offers';
import { quickWinRows } from '../../server/ops/quick-wins';

// The 90-day sprint offers (docs/sprint-90) and the package checklist.
// Synthetic fixtures only; no payment provider, no messages.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describe('sprint offers (pure)', () => {
  it('Booking Boost $300 once; care $99 a month, separate; Acquisition $2,500 setup + $750 a month', () => {
    const rows = sprintOfferRows();
    expect(rows.map((r) => [r.code, r.content.priceMinMinor, r.content.terms!.feeType, r.content.terms!.interval])).toEqual([
      ['SB-BOOST', 30_000, 'one_time', null], ['SB-CARE', 9_900, 'recurring', 'month'], ['SB-ACQ', 250_000, 'setup', null], ['SB-ACQ-MO', 75_000, 'recurring', 'month']]);
    expect(rows.every((r) => r.familyKey === 'sprint_offers')).toBe(true);
    // Care is never part of the Boost itself, and says so.
    expect(rows[0].content.terms!.exclusions).toEqual(expect.arrayContaining([expect.stringMatching(/separate \$99 a month agreement/)]));
    expect(rows[1].content.terms!.summary).toMatch(/explicit yes; never automatic/);
    // Growth states its monthly terms and keeps ad spend separate; nobody promises results.
    expect(rows[3].content.terms!.exclusions).toEqual(expect.arrayContaining([expect.stringMatching(/Ad spend/)]));
    for (const r of rows) expect(r.content.terms!.exclusions).toEqual(expect.arrayContaining([expect.stringMatching(/Guaranteed bookings/)]));
    // The legacy packages are untouched.
    expect(quickWinRows().map((r) => [r.code, r.content.priceMinMinor])).toEqual([['QW-STARTER', 50_000], ['QW-BOOKING', 75_000], ['QW-SOCIAL', 100_000]]);
    expect(SPRINT_OFFERS.filter((o) => o.checklist.length).map((o) => o.code)).toEqual(['SB-BOOST', 'SB-ACQ']);
  });
});

describeDb('sprint offers in the catalog; one checklist per paid, signed sale', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let n = 0;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@offers.test', 'owner');
    manager = await h.user('manager@offers.test', 'manager');
    staff = await h.user('staff@offers.test', 'staff');
    await owner.stepUp();
  });
  afterAll(async () => { await h?.close(); });

  it('load as drafts beside Quick Wins; loading twice adds nothing; nothing usable until approved', async () => {
    expect((await staff.post('/api/catalog/sprint-offers/dry-run', {})).status).toBe(403);
    const qwDry = ok(await manager.post('/api/catalog/quick-wins/dry-run', {}));
    ok(await owner.post(`/api/catalog/import/${qwDry.batchId}/apply`, {}));
    const before = ok(await owner.get('/api/billing/pricing')).items.filter((x: any) => x.code.startsWith('QW-')).map((x: any) => [x.code, x.draft?.price_min_minor]);
    const dry = ok(await manager.post('/api/catalog/sprint-offers/dry-run', {}), 'dry run');
    expect(dry.manifest).toMatchObject({ accepted: 4, creates: 4, rejected: [], families_to_create: ['sprint_offers'] });
    expect((await manager.post(`/api/catalog/import/${dry.batchId}/apply`, {})).status).toBe(403);
    ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {}), 'apply');
    expect(ok(await manager.post('/api/catalog/sprint-offers/dry-run', {})).manifest.accepted).toBe(0);
    const items = ok(await owner.get('/api/billing/pricing')).items;
    const sb = items.filter((x: any) => x.code.startsWith('SB-'));
    expect(sb.map((x: any) => [x.code, x.approved, x.draft.status, x.draft.price_min_minor]).sort()).toEqual([
      ['SB-ACQ', null, 'draft', 250_000], ['SB-ACQ-MO', null, 'draft', 75_000], ['SB-BOOST', null, 'draft', 30_000], ['SB-CARE', null, 'draft', 9_900]]);
    // The legacy packages are exactly as they were.
    expect(items.filter((x: any) => x.code.startsWith('QW-')).map((x: any) => [x.code, x.draft?.price_min_minor])).toEqual(before);
  });

  /** An engagement whose accepted option sells `codes`, stored the way the lifecycle stores it. */
  async function sale(codes: string[], s: { payment: boolean; countersign: boolean }) {
    const lead = ok(await manager.post('/api/leads', { businessName: `Offer Co ${++n}`, contactEmail: `o${n}@offers.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const base = [h.orgId, conv.clientId, conv.engagementId];
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    const options = [{ key: 'option-1', name: 'Chosen', summary: null, totalMinor: 30_000, lines: codes.map((code) => ({ code })) }, { key: 'option-2', name: 'Other', summary: null, totalMinor: 1, lines: [{ code: 'SB-ACQ' }] }];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by, options, accepted_option)
                        values ($1,$2,$3,1,'accepted','usd','[]',30000,'Scope','h1','h1','h1',now(),$4,$5,'option-1') returning id`, [...base, owner.membershipId, JSON.stringify(options)]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,$5,'tpl','1','[]','h2','fixture','fixture','fixture',now(),$6,$7,$7) returning id`,
      [...base, pv, s.countersign ? 'countersigned' : 'client_signed', s.countersign ? new Date() : null, owner.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
                        values ($1,$2,$3,$4,'usd',30000,'acct_fixture',false) returning id`, [...base, ag]);
    await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,30000,'usd',now(),$3,$4,false) returning id`,
      [h.orgId, sc, s.payment ? 'paid' : 'failed', s.payment ? new Date() : null]);
    await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [conv.engagementId]);
    return conv.engagementId as string;
  }
  const checklist = async (e: string) => (await h.db.query(
    `select t.title, t.origin_ref from ops.tasks t join ops.projects p on p.id=t.project_id where p.engagement_id=$1 and t.origin_ref like 'pkg-%' order by t.origin_ref`, [e])).rows;

  it('a paid, countersigned Booking Boost sale creates its checklist once; retries add nothing', async () => {
    const e = await sale(['SB-BOOST'], { payment: true, countersign: true });
    const p = ok(await manager.post(`/api/engagements/${e}/project`, {}), 'project');
    expect(p.replayed).toBe(false);
    const rows = await checklist(e);
    expect(rows).toHaveLength(8);
    expect(rows[0]).toEqual({ title: expect.stringMatching(/never passwords/), origin_ref: 'pkg-sb-boost-01' });
    expect(rows.at(-1).title).toMatch(/Seven-day check/);
    // Retrying (double click, second device) replays and adds no tasks.
    const again = await Promise.all([manager.post(`/api/engagements/${e}/project`, {}), owner.post(`/api/engagements/${e}/project`, {})]);
    expect(again.map((r) => [r.status, r.body.replayed])).toEqual([[200, true], [200, true]]);
    expect(await checklist(e)).toHaveLength(8);
    const a = (await h.db.query(`select metadata from ops.audit_events where action='project.create' and subject_id=$1 and outcome='succeeded'`, [p.id])).rows;
    expect(a).toEqual([{ metadata: expect.objectContaining({ package_checklist_tasks: 8 }) }]);
  });

  it('an Acquisition System sale gets its own checklist; optional care adds none; a legacy package adds none', async () => {
    const e = await sale(['SB-ACQ', 'SB-ACQ-MO', 'SB-CARE'], { payment: true, countersign: true });
    ok(await manager.post(`/api/engagements/${e}/project`, {}));
    const rows = await checklist(e);
    expect(rows).toHaveLength(10);
    expect(rows.every((r: any) => r.origin_ref.startsWith('pkg-sb-acq-'))).toBe(true);
    expect(rows[0].title).toMatch(/Written scope signed/);
    const legacy = await sale(['QW-STARTER'], { payment: true, countersign: true });
    ok(await manager.post(`/api/engagements/${legacy}/project`, {}));
    expect(await checklist(legacy)).toHaveLength(0);
  });

  it('a failed payment or a missing countersignature creates no project and no checklist', async () => {
    for (const s of [{ payment: false, countersign: true }, { payment: true, countersign: false }]) {
      const e = await sale(['SB-BOOST'], s);
      const r = await manager.post(`/api/engagements/${e}/project`, {});
      expect(r.status).toBe(409);
      expect((await h.db.query(`select count(*)::int n from ops.projects where engagement_id=$1`, [e])).rows[0].n).toBe(0);
    }
  });
});
