import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// One catalog-based proposal builder: owner-confirmed price overrides,
// discounts and custom lines; one-time, setup and recurring fees; package
// terms carried into the proposal. Synthetic fixtures only.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];

describeDb('unified proposal builder: overrides, discounts, custom lines, fee types', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  const v: Record<string, string> = {};

  const approvalFor = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === kind && a.subject_id === subjectId)!;
  };
  const approve = async (kind: string, subjectId: string, extra: Record<string, unknown> = {}) => {
    const a = await approvalFor(kind, subjectId);
    return owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null, ...extra });
  };
  const catalogItem = async (code: string, content: Record<string, unknown>, unit = 'flat') => {
    const r = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'synthetic_pricing', phase: 'synthetic', complexity: 'basic', unit, content: { description: 'Synthetic fixture', ...content } }), `item ${code}`);
    ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}), `submit ${code}`);
    expect(ok(await approve('catalog_version', r.versionId)).status).toBe('approved');
    return r.versionId as string;
  };
  let n = 0;
  const engagement = async () => {
    n += 1;
    const lead = ok(await manager.post('/api/leads', { businessName: `Pricing Co ${n}`, contactName: `Riley ${n}`, contactEmail: `riley${n}@pricing${n}.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    return { clientId: conv.clientId as string, engagementId: conv.engagementId as string, contactId: conv.contactId as string, email: `riley${n}@pricing${n}.example` };
  };
  const body = (lines: unknown[], extra: unknown[] = []) => ({ currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options: [{ name: 'Essential', lines }, ...extra] });
  const row = async (id: string) => (await h.db.query(`select * from ops.proposal_versions where id=$1`, [id])).rows[0];
  const custom = (over: Record<string, unknown> = {}) => ({ name: 'Custom integration', unitMinor: 400_000, feeType: 'one_time', reason: 'Larger engagement, not in the catalog', ...over });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@pricing.test', 'owner');
    manager = await h.user('manager@pricing.test', 'manager');
    await owner.stepUp();
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_pricing', title: 'Synthetic pricing' }));
    v.SITE = await catalogItem('PR-SITE', {
      priceMinMinor: 50_000, priceMaxMinor: 50_000,
      terms: { summary: 'A starter site', deliverables: ['Five pages', 'Contact form'], exclusions: ['Copywriting'], turnaroundMinDays: 5, turnaroundMaxDays: 7, revisionRounds: 2, feeType: 'one_time' },
    });
    v.CARE = await catalogItem('PR-CARE', { priceMinMinor: 15_000, priceMaxMinor: 15_000, terms: { feeType: 'recurring', interval: 'month', deliverables: ['Updates'] } });
    v.SETUP = await catalogItem('PR-SETUP', { priceMinMinor: 20_000, priceMaxMinor: 20_000, terms: { feeType: 'setup' } });
  });
  afterAll(async () => { await h?.close(); });

  it('package terms and fee types are carried into the lines; recurring fees are not in the up-front total', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ catalogVersionId: v.SITE, quantity: 1 }, { catalogVersionId: v.SETUP, quantity: 1 }, { catalogVersionId: v.CARE, quantity: 1 }])));
    const o = (await row(p.id)).options[0];
    expect(o.totalMinor).toBe(70_000);
    expect(o.recurring).toEqual([{ interval: 'month', amountMinor: 15_000 }]);
    expect(o.installments.map((i: any) => i.amountMinor)).toEqual([35_000, 35_000]);
    expect(o.lines.map((l: any) => [l.code, l.feeType, l.interval])).toEqual([['PR-SITE', 'one_time', null], ['PR-SETUP', 'setup', null], ['PR-CARE', 'recurring', 'month']]);
    expect(o.lines[0].terms).toEqual({ summary: 'A starter site', deliverables: ['Five pages', 'Contact form'], exclusions: ['Copywriting'], turnaroundMinDays: 5, turnaroundMaxDays: 7, revisionRounds: 2 });
    // Plain catalog prices need no confirmation.
    const flags = ok(await manager.get(`/api/engagements/${e.engagementId}/commercial`)).proposals[0].price_flags;
    expect(flags.every((f: any) => f.status === 'approved')).toBe(true);
    // An option with only recurring fees can't be submitted: recurring billing is a separate step.
    const pre = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options/preview`, body([{ catalogVersionId: v.CARE, quantity: 1 }])));
    expect(pre.problems.map((x: any) => x.code)).toEqual(['recurring_only']);
  });

  it('an override and a discount price on the server, and the owner must confirm each line to approve', async () => {
    const e = await engagement();
    const lines = [
      { catalogVersionId: v.SITE, quantity: 2, override: { unitMinor: 45_000, reason: 'Two locations' }, discount: { percent: 10, reason: 'Launch week' } },
      { catalogVersionId: v.SETUP, quantity: 1, discount: { amountMinor: 5_000, reason: 'Referral' } },
    ];
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body(lines)));
    const o = (await row(p.id)).options[0];
    expect(o.lines[0]).toMatchObject({ listUnitMinor: 50_000, unitMinor: 45_000, discountMinor: 9_000, amountMinor: 81_000, override: { unitMinor: 45_000, reason: 'Two locations' }, discount: { percent: 10, amountMinor: null, reason: 'Launch week' } });
    expect(o.lines[1]).toMatchObject({ unitMinor: 20_000, discountMinor: 5_000, amountMinor: 15_000 });
    expect(o.totalMinor).toBe(96_000);
    const flags = ok(await manager.get(`/api/engagements/${e.engagementId}/commercial`)).proposals[0].price_flags;
    expect(flags.map((f: any) => f.status)).toEqual(['confirm', 'confirm']);
    expect(flags[0].reason).toMatch(/price override \$450\.00 instead of \$500\.00: Two locations; discount 10% \(\$90\.00 off\): Launch week/);
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    const refused = await approve('proposal', p.id);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('unapproved_price');
    expect(JSON.stringify(refused.body)).toMatch(/2 lines are a custom line, price override or discount/);
    expect((await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-1'] })).status).toBe(409);
    expect(ok(await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-1', 'option-1/line-2'] })).status).toBe('approved');
    const r = await row(p.id);
    expect(r.price_confirmations.map((c: any) => [c.line, c.unitMinor, c.confirmedBy])).toEqual([['option-1/line-1', 45_000, owner.membershipId], ['option-1/line-2', 20_000, owner.membershipId]]);
  });

  it('refuses bad overrides, discounts and custom lines, and still refuses browser-sent amounts', async () => {
    const e = await engagement();
    const at = `/api/engagements/${e.engagementId}/proposal-options/preview`;
    const site = (x: Record<string, unknown>) => body([{ catalogVersionId: v.SITE, quantity: 1, ...x }]);
    const cases: Array<[unknown, number, string?]> = [
      [site({ override: { unitMinor: 1, reason: '' } }), 400],
      [site({ discount: { percent: 10, reason: '' } }), 400],
      [site({ discount: { percent: 10, amountMinor: 100, reason: 'x' } }), 422, 'bad_discount'],
      [site({ discount: { reason: 'x' } }), 422, 'bad_discount'],
      [site({ discount: { amountMinor: 50_001, reason: 'x' } }), 422, 'bad_discount'],
      [site({ discount: { percent: 101, reason: 'x' } }), 400],
      [site({ unitMinor: 1 }), 400],
      [site({ amountMinor: 1 }), 400],
      [site({ discountMinor: 1 }), 400],
      [body([{ custom: custom(), catalogVersionId: v.SITE, quantity: 1 }]), 400],
      [body([{ custom: custom({ feeType: 'recurring' }), quantity: 1 }]), 422, 'bad_custom'],
      [body([{ custom: custom(), quantity: 1, override: { unitMinor: 1, reason: 'x' } }]), 422, 'bad_custom'],
      [body([{ custom: custom({ reason: '' }), quantity: 1 }]), 400],
      [body([{ custom: custom({ feeType: 'weekly' }), quantity: 1 }]), 400],
    ];
    for (const [b, status, code] of cases) {
      const r = await manager.post(at, b);
      expect(r.status, JSON.stringify(b)).toBe(status);
      if (code) expect(r.body.code).toBe(code);
    }
  });

  it('custom lines: one-time and recurring, confirmed by the owner, shown to the client without internal reasons, billed one-time only', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([
      { catalogVersionId: v.SITE, quantity: 1 },
      { custom: custom({ description: 'Connect the booking system', deliverables: ['API connection', 'Testing'] }), quantity: 1, discount: { amountMinor: 50_000, reason: 'Bundle' } },
      { custom: custom({ name: 'Monthly retainer', unitMinor: 120_000, feeType: 'recurring', interval: 'month', reason: 'Ongoing work' }), quantity: 1 },
    ])));
    const o = (await row(p.id)).options[0];
    expect(o.lines[1]).toMatchObject({ kind: 'custom', code: 'CUSTOM', catalogVersionId: '', unitMinor: 400_000, discountMinor: 50_000, amountMinor: 350_000, feeType: 'one_time', customReason: 'Larger engagement, not in the catalog', terms: { summary: 'Connect the booking system', deliverables: ['API connection', 'Testing'] } });
    expect(o.totalMinor).toBe(400_000);
    expect(o.recurring).toEqual([{ interval: 'month', amountMinor: 120_000 }]);
    // The owner sees the costs as unknown for custom lines, never zero.
    const costs = ok(await owner.get(`/api/proposals/${p.id}/costs`));
    expect(costs.options[0].unknownCosts).toEqual(expect.arrayContaining([{ code: 'Custom integration', label: 'custom line: no catalog cost' }]));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    expect((await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-2'] })).status).toBe(409);
    expect(ok(await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-2', 'option-1/line-3'] })).status).toBe('approved');
    // The client sees terms, the discount and the recurring fee; never reasons or catalog ids.
    const client = await h.user(e.email, 'client', { clientId: e.clientId });
    const shown = ok(await client.get('/api/portal')).proposals[0];
    const so = shown.options[0];
    expect(so.recurring).toEqual([{ interval: 'month', amountMinor: 120_000 }]);
    expect(so.lines[0].terms).toMatchObject({ deliverables: ['Five pages', 'Contact form'], turnaroundMinDays: 5, revisionRounds: 2 });
    expect(so.lines[1]).toMatchObject({ amountMinor: 350_000, discountMinor: 50_000, feeType: 'one_time' });
    expect(so.lines[2]).toMatchObject({ feeType: 'recurring', interval: 'month' });
    expect(JSON.stringify(shown.options)).not.toMatch(/Larger engagement|Ongoing work|Bundle|customReason|override|listUnitMinor|catalogVersionId/);
    // Agreement → signature → the schedule bills the one-time lines after discount only.
    ok(await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: shown.content_hash, option: 'option-1' }));
    const ag = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@pricing.test' }));
    expect(ok(await approve('agreement_send', ag.id)).status).toBe('approved');
    await h.work();
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: ag.id }));
    const s = (await h.db.query(`select total_minor from ops.billing_schedules where agreement_version_id=$1`, [ag.id])).rows[0];
    expect(Number(s.total_minor)).toBe(400_000);
    const inst = (await h.db.query(`select i.amount_minor from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.agreement_version_id=$1 order by i.sequence`, [ag.id])).rows;
    expect(inst.map((x: any) => Number(x.amount_minor))).toEqual([200_000, 200_000]);
  });
});
