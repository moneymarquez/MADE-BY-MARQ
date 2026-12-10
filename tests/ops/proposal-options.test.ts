import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { migrate, rollbackTo } from '../../server/ops/db';
import { contentHash } from '../../server/ops/crypto';

// DEV-132: catalog-driven proposal builder. Synthetic fixtures only; no
// provider leaves the fixture layer.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];

describeDb('proposal options (DEV-132)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  const v: Record<string, string> = {};

  // One step-up per run: the step-up endpoint is rate limited per user.
  const approvalFor = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === kind && a.subject_id === subjectId)!;
  };
  const approve = async (kind: string, subjectId: string, extra: Record<string, unknown> = {}) => {
    const a = await approvalFor(kind, subjectId);
    return owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null, ...extra });
  };
  const catalogItem = async (code: string, content: Record<string, unknown>, opts: { approveIt?: boolean; unit?: string } = {}) => {
    const r = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'synthetic_svc', phase: 'synthetic', complexity: 'basic', unit: opts.unit ?? 'flat', content: { description: 'Synthetic fixture', ...content } }), `item ${code}`);
    if (opts.approveIt !== false) {
      ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}), `submit ${code}`);
      expect(ok(await approve('catalog_version', r.versionId)).status).toBe('approved');
    }
    return r as { id: string; versionId: string };
  };
  let n = 0;
  const engagement = async () => {
    n += 1;
    const lead = ok(await manager.post('/api/leads', { businessName: `Options Co ${n}`, contactName: `Casey ${n}`, contactEmail: `casey${n}@options${n}.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    return { clientId: conv.clientId as string, engagementId: conv.engagementId as string, contactId: conv.contactId as string, email: `casey${n}@options${n}.example` };
  };
  const body = (options: unknown[], over: Record<string, unknown> = {}) => ({ currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options, ...over });
  const line = (catalogVersionId: string, quantity = 1, extra: Record<string, unknown> = {}) => ({ catalogVersionId, quantity, ...extra });
  const row = async (id: string) => (await h.db.query(`select * from ops.proposal_versions where id=$1`, [id])).rows[0];

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    await owner.stepUp();
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_svc', title: 'Synthetic services' }));
    v.A = (await catalogItem('SYN-A', { priceMinMinor: 100_000, priceMaxMinor: 100_000 })).versionId;
    const b = await catalogItem('SYN-B', { priceMinMinor: 50_000, priceMaxMinor: 80_000, dependencies: ['SYN-A'] });
    v.B = b.versionId;
    v.Z = (await catalogItem('SYN-Z', { priceMinMinor: 0, priceMaxMinor: 0 })).versionId;
    v.NOPRICE = (await catalogItem('SYN-N', {})).versionId;
    v.DRAFT = (await catalogItem('SYN-D', { priceMinMinor: 10_000, priceMaxMinor: 10_000 }, { approveIt: false })).versionId;
    const internalItem = await catalogItem('SYN-I', { priceMinMinor: 10_000, priceMaxMinor: 10_000 });
    v.INTERNAL = internalItem.versionId;
    // Audience is not part of the approved hash; only the importer sets it.
    await h.db.query(`update ops.catalog_items set audience='internal_build' where id=$1`, [internalItem.id]);
    v.ADS = (await catalogItem('SYN-P', { priceMinMinor: 1_500, priceMaxMinor: 1_500 }, { unit: 'pct_ad_spend' })).versionId;
  });
  afterAll(async () => { await h?.close(); });

  it('a version with no options behaves exactly as before; naming an option is a 422', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposals`, { currency: 'USD', scope: 'Legacy', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 300_000 }], paymentPlan: HALF }));
    expect(p.totalMinor).toBe(300_000);
    const r0 = await row(p.id);
    expect(r0.options).toBeNull();
    expect(r0.content_hash).toBe(contentHash({ currency: 'usd', lineItems: [{ description: 'Site', quantity: 1, unitMinor: 300_000 }], paymentPlan: HALF, scope: 'Legacy', totalMinor: 300_000, expiresAt: null }));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    expect(ok(await approve('proposal', p.id)).status).toBe('approved');
    const bad = await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: r0.content_hash, contactId: e.contactId, option: 'option-1' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('unknown_option');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: r0.content_hash, contactId: e.contactId }));
    const r1 = await row(p.id);
    expect(r1.status).toBe('accepted');
    expect(r1.accepted_hash).toBe(r1.content_hash);
    expect(r1.accepted_option).toBeNull();
    expect(Number(r1.total_minor)).toBe(300_000);
  });

  it('prices every option on the server from approved catalog versions', async () => {
    const e = await engagement();
    const opts = [
      { name: 'Essential', lines: [line(v.A)] },
      { name: 'Growth', lines: [line(v.A), line(v.B, 2, { pricePoint: 'max' })] },
      { name: 'Scale', lines: [line(v.A, 2), line(v.B, 3)] },
    ];
    const pre = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options/preview`, body(opts)));
    expect(pre.options.map((o: any) => o.totalMinor)).toEqual([100_000, 260_000, 350_000]);
    expect(pre.problems).toEqual([]);
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body(opts)), 'create');
    expect(p.options.map((o: any) => [o.key, o.name, o.totalMinor])).toEqual([['option-1', 'Essential', 100_000], ['option-2', 'Growth', 260_000], ['option-3', 'Scale', 350_000]]);
    expect(p.options[1].installments.map((i: any) => i.amountMinor)).toEqual([130_000, 130_000]);
    const r = await row(p.id);
    expect(r.options[1].lines[1]).toMatchObject({ code: 'SYN-B', catalogVersionId: v.B, quantity: 2, pricePoint: 'max', unitMinor: 80_000, amountMinor: 160_000, requires: ['SYN-A'] });
    expect(Number(r.total_minor)).toBe(100_000); // lowest option until one is picked
    expect(r.line_items).toEqual({ items: [], plan: HALF });
    // Builder sources flag what cannot be used.
    const src = ok(await manager.get(`/api/engagements/${e.engagementId}/proposal-builder`));
    const by = (code: string) => src.catalog.find((x: any) => x.code === code);
    expect(by('SYN-A')).toMatchObject({ usable: true, priceStatus: 'approved', priceMinMinor: 100_000 });
    expect(by('SYN-N')).toMatchObject({ usable: false, priceStatus: 'unapproved' });
    expect(by('SYN-D')).toMatchObject({ usable: false, priceStatus: 'unapproved' });
    expect(by('SYN-I')).toBeUndefined(); // internal builds never appear
  });

  it('a browser-supplied price or total is refused, and nothing is stored', async () => {
    const e = await engagement();
    const before = (await h.db.query(`select count(*)::int n from ops.proposal_versions where engagement_id=$1`, [e.engagementId])).rows[0].n;
    const forged = [
      body([{ name: 'Essential', totalMinor: 1, lines: [line(v.A)] }]),
      body([{ name: 'Essential', lines: [line(v.A, 1, { unitMinor: 1 })] }]),
      body([{ name: 'Essential', lines: [line(v.A, 1, { amountMinor: 1 })] }]),
      { ...body([{ name: 'Essential', lines: [line(v.A)] }]), totalMinor: 1 },
      body([{ name: 'Essential', lines: [line(v.A, 1, { pricePoint: 12345 })] }]),
      body([{ name: 'Essential', lines: [line(v.A)] }], { lineItems: [{ description: 'x', quantity: 1, unitMinor: 1 }] }),
    ];
    for (const f of forged) {
      expect((await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, f)).status).toBe(400);
      expect((await manager.post(`/api/engagements/${e.engagementId}/proposal-options/preview`, f)).status).toBe(400);
    }
    expect((await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([1, 2, 3, 4].map((i) => ({ name: `O${i}`, lines: [line(v.A)] }))))).status).toBe(400);
    expect((await h.db.query(`select count(*)::int n from ops.proposal_versions where engagement_id=$1`, [e.engagementId])).rows[0].n).toBe(before);
  });

  it('refuses internal builds, unapproved, unpriced and percentage-priced items (422)', async () => {
    const e = await engagement();
    const tryLine = async (id: string) => manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(id)] }]));
    const cases: Array<[string, string]> = [[v.INTERNAL, 'not_client_service'], [v.DRAFT, 'not_usable'], [v.NOPRICE, 'no_approved_price'], [v.ADS, 'unpriceable_unit'], ['00000000-0000-4000-8000-000000000000', 'not_in_catalog']];
    for (const [id, code] of cases) {
      const r = await tryLine(id);
      expect(r.status, code).toBe(422);
      expect(r.body.code).toBe(code);
    }
    const dup = await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A), line(v.A)] }]));
    expect(dup.body.code).toBe('duplicate_line');
    const cur = await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }], { currency: 'eur' }));
    expect(cur.body.code).toBe('currency_mismatch');
    expect((await h.db.query(`select count(*)::int n from ops.proposal_versions where engagement_id=$1`, [e.engagementId])).rows[0].n).toBe(0);
  });

  it('a zero total or a missing prerequisite blocks submit', async () => {
    const e = await engagement();
    const zero = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.Z)] }])));
    const z = await manager.post(`/api/proposals/${zero.id}/submit`, {});
    expect(z.status).toBe(409);
    expect(z.body.code).toBe('zero_total');
    const pre = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }, { name: 'Growth', lines: [line(v.B)] }])));
    const m = await manager.post(`/api/proposals/${pre.id}/submit`, {});
    expect(m.status).toBe(409);
    expect(m.body.code).toBe('missing_prerequisite');
    expect(m.body.details.problems[0]).toMatchObject({ option: 'option-2', line: 'line-1' });
    expect(await approvalFor('proposal', pre.id)).toBeUndefined();
    const fixed = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }, { name: 'Growth', lines: [line(v.A), line(v.B)] }])));
    ok(await manager.post(`/api/proposals/${fixed.id}/submit`, {}), 'submit fixed');
  });

  it('an unresolved diagnostic blocker blocks submit; recommendations resolve to approved catalog lines', async () => {
    const e = await engagement();
    ok(await manager.put(`/api/clients/${e.clientId}/profile`, { basedOnVersion: null, businessName: 'Options Co', industryText: 'synthetic services', stageSituations: ['healthy_growth'] }));
    const d = ok(await manager.post(`/api/engagements/${e.engagementId}/diagnostics`, {}));
    const f = ok(await manager.post(`/api/diagnostics/${d.id}/findings`, { dimension: 'web_presence', kind: 'blocker', statement: 'Synthetic: no domain access.', evidenceLabel: 'verified' }));
    const rec = ok(await manager.post(`/api/diagnostics/${d.id}/recommendations`, { findingIds: [f.id], itemKind: 'service', itemCode: 'SYN-A', title: 'Synthetic rebuild', decision: 'recommended', rationale: 'Synthetic' }));
    const excluded = ok(await manager.post(`/api/diagnostics/${d.id}/recommendations`, { findingIds: [f.id], itemKind: 'service', itemCode: 'SYN-B', title: 'Not now', decision: 'excluded', rationale: 'Synthetic' }));
    expect((await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [{ recommendationId: excluded.id, quantity: 1 }] }]))).body.code).toBe('excluded_recommendation');
    expect((await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [{ recommendationId: rec.id, quantity: 1, catalogVersionId: v.A }] }]))).status).toBe(400);
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [{ recommendationId: rec.id, quantity: 1 }] }])));
    expect((await row(p.id)).options[0].lines[0]).toMatchObject({ code: 'SYN-A', catalogVersionId: v.A, recommendationId: rec.id, unitMinor: 100_000 });
    const src = ok(await manager.get(`/api/engagements/${e.engagementId}/proposal-builder`));
    expect(src.recommendations.map((r: any) => r.id)).toEqual([rec.id]);
    expect(src.blockers).toHaveLength(1);
    const blocked = await manager.post(`/api/proposals/${p.id}/submit`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('blocker');
    ok(await manager.patch(`/api/diagnostic-findings/${f.id}`, { resolved: true }));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit after resolving');
  });

  it('staff and managers cannot approve; another client (or organization) never sees or accepts it', async () => {
    const e = await engagement();
    const other = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }])));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    const a = await approvalFor('proposal', p.id);
    expect((await staff.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe(403);
    expect((await manager.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe(403);
    expect(ok(await approve('proposal', p.id)).status).toBe('approved');
    const hash = (await row(p.id)).content_hash;
    const otherClient = await h.user(`portal-${other.email}`, 'client', { clientId: other.clientId });
    const foreign = await h.user('foreign@other.example', 'client', { orgId: h.org2Id, clientId: (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Foreign','foreign') returning id`, [h.org2Id])).rows[0].id });
    const foreignOwner = await h.user('foreign-owner@other.example', 'owner', { orgId: h.org2Id });
    for (const s of [otherClient, foreign]) {
      expect((await s.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: hash, option: 'option-1' })).status).toBe(404);
      expect(ok(await s.get('/api/portal')).proposals).toEqual([]);
    }
    expect((await foreignOwner.get(`/api/engagements/${e.engagementId}/proposal-builder`)).status).toBe(404);
    expect((await foreignOwner.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }]))).status).toBe(404);
    expect((await staff.get(`/api/engagements/${e.engagementId}/proposal-builder`)).status).toBe(404); // staff without access to this client
    expect((await row(p.id)).status).toBe('approved');
  });

  it('the client picks one option: 422 for an unknown one; the hash covers it; the schedule is built from it', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([
      { name: 'Essential', summary: 'The basics', lines: [line(v.A)] },
      { name: 'Growth', lines: [line(v.A), line(v.B, 2, { pricePoint: 'max' })] },
    ])));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    expect(ok(await approve('proposal', p.id)).status).toBe('approved');
    const client = await h.user(e.email, 'client', { clientId: e.clientId });
    const home = ok(await client.get('/api/portal'));
    const shown = home.proposals[0];
    expect(shown.options.map((o: any) => [o.key, o.name, o.totalMinor])).toEqual([['option-1', 'Essential', 100_000], ['option-2', 'Growth', 260_000]]);
    expect(JSON.stringify(shown.options)).not.toMatch(/catalogVersionId|catalogHash|catalogItemId|recommendationId/);
    const hash = shown.content_hash;
    for (const bad of [{}, { option: 'option-3' }, { option: 'option-9' }, { option: 'Growth' }]) {
      const r = await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: hash, ...bad });
      expect(r.status, JSON.stringify(bad)).toBe(422);
    }
    expect((await row(p.id)).status).toBe('approved');
    expect((await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: 'f'.repeat(64), option: 'option-2' })).status).toBe(409);
    const acc = ok(await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: hash, option: 'option-2' }));
    expect(acc).toMatchObject({ ok: true, replayed: false, option: 'option-2', totalMinor: 260_000 });
    const r = await row(p.id);
    expect(r.accepted_option).toBe('option-2');
    expect(r.accepted_hash).toBe(contentHash({ proposal: r.content_hash, option: r.options[1] }));
    expect(r.accepted_hash).not.toBe(r.content_hash);
    expect(Number(r.total_minor)).toBe(260_000);
    // Replays: same option is a replay; a different option is refused.
    expect(ok(await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: hash, option: 'option-2' })).replayed).toBe(true);
    expect((await client.post(`/api/portal/proposals/${p.id}/accept`, { contentHash: hash, option: 'option-1' })).status).toBe(409);
    // The database also refuses an accepted option that is not in the version.
    await expect(h.db.query(`update ops.proposal_versions set accepted_option='option-3' where id=$1`, [p.id])).rejects.toThrow(/proposal_accepted_option/);
    // Agreement → signature → billing from the picked option only.
    const ag = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }));
    expect((await h.db.query(`select content_hash from ops.agreement_versions where id=$1`, [ag.id])).rows[0].content_hash)
      .toBe(contentHash({ proposal: r.accepted_hash, templateRef: 'mbm-services', templateVersion: '2026-1', parties: [{ role: 'Client', name: `Casey ${n}`, email: e.email }, { role: 'Agency', name: 'Owner', email: 'owner@example.test' }] }));
    expect(ok(await approve('agreement_send', ag.id)).status).toBe('approved');
    await h.work();
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: ag.id }));
    const s = (await h.db.query(`select total_minor from ops.billing_schedules where agreement_version_id=$1`, [ag.id])).rows[0];
    expect(Number(s.total_minor)).toBe(260_000);
    const inst = (await h.db.query(`select i.sequence, i.amount_minor from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.agreement_version_id=$1 order by i.sequence`, [ag.id])).rows;
    expect(inst.map((x: any) => Number(x.amount_minor))).toEqual([130_000, 130_000]);
  });

  it('a price the catalog no longer approves is refused at approval unless the owner confirms that line', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A), line(v.Z)] }])));
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}));
    // The owner approves a new SYN-A price after the proposal was built.
    const itemA = (await h.db.query(`select item_id from ops.catalog_item_versions where id=$1`, [v.A])).rows[0].item_id;
    const v2 = ok(await manager.post(`/api/catalog/items/${itemA}/versions`, { priceMinMinor: 120_000, priceMaxMinor: 120_000 }));
    ok(await manager.post(`/api/catalog/versions/${v2.id}/submit`, {}));
    expect(ok(await approve('catalog_version', v2.id)).status).toBe('approved');
    const flags = ok(await manager.get(`/api/engagements/${e.engagementId}/commercial`)).proposals[0].price_flags;
    expect(flags).toEqual([
      { option: 'option-1', line: 'line-1', status: 'unapproved', reason: expect.stringContaining('retired') },
      { option: 'option-1', line: 'line-2', status: 'approved', reason: null },
    ]);
    const refused = await approve('proposal', p.id);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('unapproved_price');
    expect(refused.body.details.lines).toEqual([{ key: 'option-1/line-1', reason: expect.any(String) }]);
    expect((await row(p.id)).status).toBe('draft');
    expect((await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-9'] })).status).toBe(422);
    expect((await approve('proposal', p.id, { confirmPriceLines: ['option-2/line-1'] })).status).toBe(422);
    const okd = ok(await approve('proposal', p.id, { confirmPriceLines: ['option-1/line-1'] }));
    expect(okd.status).toBe('approved');
    const r = await row(p.id);
    expect(r.status).toBe('approved');
    expect(r.options[0].lines[0].unitMinor).toBe(100_000); // the confirmed price, unchanged
    expect(r.price_confirmations).toEqual([{ line: 'option-1/line-1', code: 'SYN-A', unitMinor: 100_000, reason: expect.any(String), confirmedBy: owner.membershipId, confirmedAt: expect.any(String) }]);
    const denied = (await h.db.query(`select count(*)::int n from ops.audit_events where action='proposal.approve' and outcome='denied' and subject_id=$1`, [p.id])).rows[0].n;
    expect(denied).toBeGreaterThanOrEqual(1);
    // New proposals price from the newly approved version only.
    const e2 = await engagement();
    expect((await manager.post(`/api/engagements/${e2.engagementId}/proposal-options`, body([{ name: 'Essential', lines: [line(v.A)] }]))).body.code).toBe('not_usable');
    const fresh = ok(await manager.post(`/api/engagements/${e2.engagementId}/proposal-options/preview`, body([{ name: 'Essential', lines: [line(v2.id)] }])));
    expect(fresh.options[0].totalMinor).toBe(120_000);
  });

  it('migration 0020 rolls back and re-applies cleanly', async () => {
    const rolled = await rollbackTo(h.db, '0019_academy_practicals');
    expect(rolled).toContain('0020_proposal_options');
    const cols = (await h.db.query(`select column_name from information_schema.columns where table_schema='ops' and table_name='proposal_versions'`)).rows.map((x: any) => x.column_name);
    expect(cols).not.toContain('options');
    expect(cols).not.toContain('accepted_option');
    expect(cols).not.toContain('price_confirmations');
    expect(await migrate(h.db)).toContain('0020_proposal_options');
    const back = (await h.db.query(`select column_name from information_schema.columns where table_schema='ops' and table_name='proposal_versions'`)).rows.map((x: any) => x.column_name);
    expect(back).toEqual(expect.arrayContaining(['options', 'accepted_option', 'price_confirmations']));
  });
});
