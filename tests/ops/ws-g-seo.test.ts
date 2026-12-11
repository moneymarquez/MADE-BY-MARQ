import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import type { Ctx, Role } from '../../server/ops/context';
import { seedConnectorCatalog } from '../../server/ops/connectors';
import { seoFixtureWorld, chooseAuditor, pageFromLighthouse } from '../../server/ops/studio-tools/seo/providers';
import { findingsOf, scoreOf, snippetCheck, compareRuns, napCheck, isFixtureHost } from '../../server/ops/studio-tools/seo/rules';

// Run 2 WS G: SEO Studio tools (master brief §7 SEO Studio, MB-7.5 SEO).
// Every site below is a reserved test host (.example) or a real-looking
// host that must NOT be measured. No live provider is ever called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const B = '/api/studio-tools/seo';

describeDb('SEO Studio tools', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, outsider: Session, clientUser: Session, other: Session;
  let project: string, realProject: string, demoProject: string;
  let clientId: string, realClientId: string, demoClientId: string;
  let site: string, realSite: string;
  const HOST = 'www.harbor-dental.example';
  const world = () => seoFixtureWorld(h.providers);
  const audits = async (action: string) => (await h.db.query(`select outcome, metadata from ops.audit_events where action=$1 order by occurred_at`, [action])).rows;

  async function makeProject(name: string, demo = false) {
    const lead = ok(await manager.post('/api/leads', { businessName: name, contactEmail: `${name.replace(/\W/g, '').toLowerCase()}@lead.example` }), 'lead');
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    if (demo) await h.db.query(`update ops.clients set is_demo=true where id=$1`, [conv.clientId]);
    const p = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [h.orgId, conv.clientId, conv.engagementId, `${name} launch`, owner.membershipId])).rows[0].id;
    return { projectId: p as string, clientId: conv.clientId as string };
  }

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@seo.test', 'owner');
    manager = await h.user('manager@seo.test', 'manager');
    staff = await h.user('staff@seo.test', 'staff');
    outsider = await h.user('outsider@seo.test', 'staff');
    other = await h.user('owner@other-seo.test', 'owner', { orgId: h.org2Id });
    ({ projectId: project, clientId } = await makeProject('Harbor Dental'));
    ({ projectId: realProject, clientId: realClientId } = await makeProject('Real Roofing Co'));
    ({ projectId: demoProject, clientId: demoClientId } = await makeProject('Practice Bakery', true));
    clientUser = await h.user('client@harbor.example', 'client', { clientId });
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('pure rules: findings carry evidence, the score is 100 minus listed deductions, snippets and NAP checks', () => {
    const page = { url: 'https://a.example/', status: 200, https: true, title: 'Hi', metaDescription: null, h1Count: 1, canonical: 'https://a.example/', noindex: false, inSitemap: true, lcpMs: 4200, cls: 0.02, tbtMs: 100, imagesWithoutAlt: 0, links: [{ url: 'https://a.example/x', status: 404 }], contentHash: 'h' };
    const f = findingsOf([page], 'test');
    expect(f.map((x) => x.rule).sort()).toEqual(['broken_link', 'lcp_slow', 'meta_missing', 'title_length']);
    const lcp = f.find((x) => x.rule === 'lcp_slow')!;
    expect(lcp).toMatchObject({ severity: 'high', evidence: { url: 'https://a.example/', metric: 'Largest Contentful Paint (lab)', observed: '4.2 s', threshold: 'at most 2.5 s', source: 'test' } });
    expect(lcp.guide.length).toBeGreaterThan(1);
    const s = scoreOf(f);
    expect(s.score).toBe(100 - s.deductions.reduce((a, d) => a + d.points, 0));
    expect(s.score).toBe(100 - 10 - 10 - 5 - 2);
    // A rule never takes more than 30 points.
    expect(scoreOf(Array.from({ length: 10 }, (_, i) => ({ ...lcp, fingerprint: `x${i}` }))).score).toBe(70);
    expect(snippetCheck('a'.repeat(70), 'b'.repeat(100))).toMatchObject({ title: { length: 70, ok: false }, meta: { length: 100, ok: true } });
    expect(snippetCheck('a'.repeat(70), '').title.preview.length).toBe(60);
    const facts = { business_name: 'Harbor Dental', address: '12 Main Street, Testville', phone: '(555) 010-2000', categories: [], primary_category: 'Dentist' };
    expect(napCheck(facts, { name: 'harbor dental', address: '12 Main St Testville', phone: '+1 555 010 2000', categories: ['Dentist'] }).consistent).toBe(true);
    const bad = napCheck(facts, { name: 'Harbour Dental Clinic', address: '12 Main St Testville', phone: null, categories: [] });
    expect(bad.fields.map((x) => x.state)).toEqual(['mismatch', 'match', 'missing']);
    expect(isFixtureHost('https://www.harbor-dental.example/')).toBe(true);
    expect(isFixtureHost('https://www.realroofing.com/')).toBe(false);
    // Comparisons only between runs measured the same way.
    const run = (id: string, methodKey: string, lcpMs: number) => ({ id, status: 'completed', methodKey, score: 80, createdAt: '', pages: [{ ...page, lcpMs }] });
    expect(compareRuns(run('a', 'fixture:mobile:1', 3000), run('b', 'fixture:desktop:1', 2000))).toMatchObject({ comparable: false });
    const same = compareRuns(run('a', 'fixture:mobile:1', 3000), run('b', 'fixture:mobile:1', 2000));
    expect(same.comparable && same.rows[0]).toMatchObject({ metric: 'LCP (ms)', before: 3000, after: 2000, change: -1000, better: true });
    // The PageSpeed mapping reads Lighthouse audits (no network here).
    const m = pageFromLighthouse('https://x.com/', { lighthouseVersion: '12.0.0', finalDisplayedUrl: 'https://x.com/', audits: { 'largest-contentful-paint': { numericValue: 3100 }, 'cumulative-layout-shift': { numericValue: 0.12 }, 'total-blocking-time': { numericValue: 50 }, 'meta-description': { score: 0 }, 'document-title': { score: 1 }, 'is-crawlable': { score: 1 } } });
    expect(m).toMatchObject({ lcpMs: 3100, cls: 0.12, tbtMs: 50, metaDescription: '', title: null, noindex: false });
  });

  it('provider choice: fixture for test hosts only; a real site is never measured without the PageSpeed flag and key', () => {
    expect(chooseAuditor(h as unknown as Ctx, 'https://www.harbor-dental.example').mode).toBe('fixture');
    const real = chooseAuditor(h as unknown as Ctx, 'https://www.realroofing.com');
    expect(real.mode).toBe('none');
    expect(real.reason).toContain('OPS_FLAG_SEO_PAGESPEED');
    // Even with the flag and a key, the test environment never goes live.
    const cfg = { ...h.cfg, namedFlags: { ...h.cfg.namedFlags, OPS_FLAG_SEO_PAGESPEED: true } };
    expect(chooseAuditor({ cfg, providers: h.providers }, 'https://www.realroofing.com', { OPS_PAGESPEED_API_KEY: 'k' }).mode).toBe('none');
  });

  it('sites and audits: evidence, transparent score, idempotency, scope and roles', async () => {
    expect((await clientUser.get(`${B}/projects/${project}/overview`)).status).toBe(403);
    expect((await other.get(`${B}/projects/${project}/overview`)).status).toBe(404);
    expect((await outsider.get(`${B}/projects/${project}/overview`)).status).toBe(404);
    expect((await staff.post(`${B}/projects/${project}/sites`, { role: 'client', url: 'ftp://x', name: 'x' })).status).toBe(400);
    site = ok(await staff.post(`${B}/projects/${project}/sites`, { role: 'client', url: `https://${HOST}/`, name: 'Harbor Dental website' }), 'site').id;
    expect((await staff.post(`${B}/projects/${project}/sites`, { role: 'client', url: `https://${HOST}`, name: 'dup' })).status).toBe(409);
    const r = ok(await staff.post(`${B}/sites/${site}/audits`, { strategy: 'mobile', idempotencyKey: 'audit-one-001' }), 'audit');
    expect(r).toMatchObject({ status: 'completed', replayed: false });
    expect(r.opened).toBeGreaterThan(5);
    const again = ok(await staff.post(`${B}/sites/${site}/audits`, { strategy: 'mobile', idempotencyKey: 'audit-one-001' }));
    expect(again).toMatchObject({ runId: r.runId, replayed: true });
    const d = ok(await staff.get(`${B}/audits/${r.runId}`));
    expect(d.methodKey).toBe('fixture:mobile:fixture-lab-1');
    expect(d.score).toBe(100 - d.deductions.reduce((s: number, x: any) => s + x.points, 0));
    const rules = d.findings.map((x: any) => x.rule);
    for (const k of ['noindex_in_sitemap', 'broken_link', 'meta_missing', 'cls_high', 'tbt_high', 'title_duplicate', 'h1_missing', 'img_alt_missing', 'title_length', 'lcp_slow']) expect(rules).toContain(k);
    const broken = d.findings.find((x: any) => x.rule === 'broken_link');
    expect(broken.evidence).toMatchObject({ url: `https://${HOST}/`, metric: `Link to https://${HOST}/old-offers`, observed: 'HTTP 404', threshold: 'below 400' });
    const view = ok(await staff.get(`${B}/projects/${project}/audits`));
    expect(view.issues.filter((i: any) => i.status === 'open')).toHaveLength(r.opened);
    expect(view.issues[0].severity).toBe('critical');
    expect(view.scoring.text).toContain('100 minus');
    expect(view.canDelegate).toBe(false);
    expect((await audits('seo.audit_run')).length).toBe(1);
    expect((await other.post(`${B}/sites/${site}/audits`, { strategy: 'mobile' })).status).toBe(404);
  });

  it('a real business site is not measured: no score, no issues, the owner step is shown', async () => {
    realSite = ok(await manager.post(`${B}/projects/${realProject}/sites`, { role: 'client', url: 'https://www.realroofing.com', name: 'Real Roofing' })).id;
    const before = world().audits.length;
    const r = ok(await manager.post(`${B}/sites/${realSite}/audits`, { strategy: 'mobile' }));
    expect(r.status).toBe('not_measured');
    expect(r.reason).toContain('OPS_PAGESPEED_API_KEY');
    expect(world().audits.length).toBe(before);
    const o = ok(await manager.get(`${B}/projects/${realProject}/overview`));
    expect(o.sites[0]).toMatchObject({ measuredBy: 'none', latest: { status: 'not_measured', score: null } });
    expect(o.issues.open).toBe(0);
  });

  it('a fix resolves issues only when re-audited; a regression creates attention; before/after only when comparable', async () => {
    const first = ok(await staff.get(`${B}/projects/${project}/audits`)).runs[0];
    world().patch(HOST, '/services', { metaDescription: 'Cleanings, fillings, crowns and emergency visits, with prices listed and same-week appointments.' });
    world().patch(HOST, '/about', { lcpMs: 5200 });
    const r = ok(await staff.post(`${B}/sites/${site}/audits`, { strategy: 'mobile' }));
    expect(r.resolved).toBe(1);
    const issues = ok(await staff.get(`${B}/projects/${project}/audits`)).issues;
    expect(issues.find((i: any) => i.rule === 'meta_missing' && i.url.endsWith('/services')).status).toBe('resolved');
    const att = ok(await staff.get(`${B}/projects/${project}/overview`)).attention;
    expect(att.some((a: any) => a.kind === 'regression' && a.title.includes('LCP') && a.title.includes('/about'))).toBe(true);
    expect(att.some((a: any) => a.kind === 'new_issue' && a.title.includes('Largest content'))).toBe(true);
    const cmp = ok(await staff.get(`${B}/audits/${r.runId}/compare?before=${first.id}`));
    expect(cmp.comparable).toBe(true);
    expect(cmp.rows.find((x: any) => x.url.endsWith('/about') && x.metric === 'LCP (ms)')).toMatchObject({ before: 1900, after: 5200, better: false });
    const desk = ok(await staff.post(`${B}/sites/${site}/audits`, { strategy: 'desktop' }));
    const nc = ok(await staff.get(`${B}/audits/${desk.runId}/compare?before=${first.id}`));
    expect(nc.comparable).toBe(false);
    expect(nc.reason).toContain('measured differently');
    // Fixing it back resolves the LCP issue; breaking the fix reopens the description issue.
    world().patch(HOST, '/about', { lcpMs: 1900 });
    world().patch(HOST, '/services', { metaDescription: null });
    ok(await staff.post(`${B}/sites/${site}/audits`, { strategy: 'mobile' }));
    const after = ok(await staff.get(`${B}/projects/${project}/audits`)).issues;
    expect(after.find((i: any) => i.rule === 'lcp_slow' && i.url.endsWith('/about')).status).toBe('resolved');
    const back = after.find((i: any) => i.rule === 'meta_missing' && i.url.endsWith('/services'));
    expect(back).toMatchObject({ status: 'open', reopenedCount: 1 });
    expect(ok(await staff.get(`${B}/projects/${project}/overview`)).attention.some((a: any) => a.kind === 'reopened_issue')).toBe(true);
  });

  it('delegation creates one SEO task with evidence and manual steps; staff cannot; agents only via the run gate', async () => {
    const issue = ok(await staff.get(`${B}/projects/${project}/audits`)).issues.find((i: any) => i.rule === 'noindex_in_sitemap');
    expect((await staff.post(`${B}/issues/${issue.id}/delegate`, { assignee: null })).status).toBe(403);
    expect((await audits('seo.issue_delegate')).map((a) => a.outcome)).toEqual(['denied']);
    expect((await other.post(`${B}/issues/${issue.id}/delegate`, { assignee: null })).status).toBe(404);
    // An agent not active on the project is refused.
    expect((await manager.post(`${B}/issues/${issue.id}/delegate`, { assignee: { kind: 'agent', id: '00000000-0000-4000-8000-000000000000' } })).status).toBe(400);
    const d = ok(await manager.post(`${B}/issues/${issue.id}/delegate`, { assignee: { kind: 'membership', id: staff.membershipId } }));
    const t = (await h.db.query(`select title, description, department, origin_ref, evidence_required, assignee_id from ops.tasks where id=$1`, [d.taskId])).rows[0];
    expect(t).toMatchObject({ department: 'seo', origin_ref: `seo_issue:${issue.id}`, evidence_required: true, assignee_id: staff.membershipId });
    expect(t.description).toContain('Evidence: robots meta = noindex');
    expect(t.description).toContain('Manual steps:');
    expect((await manager.post(`${B}/issues/${issue.id}/delegate`, { assignee: null })).body.code).toBe('already_delegated');
    const again = ok(await staff.get(`${B}/projects/${project}/audits`)).issues.find((i: any) => i.id === issue.id);
    expect(again).toMatchObject({ taskId: d.taskId, taskStatus: 'todo' });
    // The SEO department dashboard counts the task.
    const dept = ok(await manager.get('/api/studio/departments/seo'));
    expect(dept.production.some((x: any) => x.id === d.taskId)).toBe(true);
    expect(await h.db.query(`select 1 from ops.agent_runs where task_id=$1`, [d.taskId]).then((r) => r.rowCount)).toBe(0);
  });

  it('keywords: volume and rank only from observations with source and date; real sites are "not measured"', async () => {
    const k = ok(await staff.post(`${B}/projects/${project}/keywords`, { keyword: 'emergency dentist', intent: 'local', location: 'Testville', targetUrl: `https://${HOST}/services` }));
    ok(await staff.post(`${B}/projects/${project}/keywords`, { keyword: 'teeth whitening cost', intent: 'commercial' }));
    expect((await staff.post(`${B}/projects/${project}/keywords`, { keyword: 'Emergency Dentist', intent: 'local', location: 'testville' })).status).toBe(409);
    let v = ok(await staff.get(`${B}/projects/${project}/keywords`));
    expect(v.keywords[0]).toMatchObject({ volume: null, rank: null, opportunity: { level: 'not_measured' }, mapping: { state: 'audited' } });
    ok(await staff.post(`${B}/projects/${project}/keywords/check`, { geoLocations: ['Testville north', 'Testville south'] }));
    v = ok(await staff.get(`${B}/projects/${project}/keywords`));
    const e = v.keywords.find((x: any) => x.id === k.id);
    expect(e.volume).toMatchObject({ source: 'Test provider (fixture)', providerMode: 'fixture' });
    expect(e.volume.observedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof e.volume.value.volume).toBe('number');
    expect(e.rank.value.depth).toBe(30);
    expect(e.opportunity.level).not.toBe('not_measured');
    expect(e.geo).toHaveLength(2);
    // Real business: no provider, refused with the owner step; a person's entry with its source is shown as such.
    ok(await manager.post(`${B}/projects/${realProject}/keywords`, { keyword: 'roof repair', intent: 'local', location: 'Springfield' }));
    const refused = await manager.post(`${B}/projects/${realProject}/keywords/check`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('not_configured');
    const rk = ok(await manager.get(`${B}/projects/${realProject}/keywords`));
    expect(rk.provider.available).toBe(false);
    const kid = rk.keywords[0].id;
    const today = new Date().toISOString().slice(0, 10);
    expect((await manager.post(`${B}/projects/${realProject}/observations`, { kind: 'keyword_rank', keywordId: kid, siteId: realSite, observedOn: '2999-01-01', value: { rank: 4, depth: 100 }, source: 'Search Console export' })).status).toBe(400);
    expect((await manager.post(`${B}/projects/${realProject}/observations`, { kind: 'keyword_rank', keywordId: kid, siteId: realSite, observedOn: today, value: { rank: 0, depth: 100 }, source: 'Search Console export' })).status).toBe(400);
    expect((await manager.post(`${B}/projects/${realProject}/observations`, { kind: 'keyword_rank', keywordId: k.id, siteId: realSite, observedOn: today, value: { rank: 4, depth: 100 }, source: 'Search Console export' })).status).toBe(400);
    ok(await manager.post(`${B}/projects/${realProject}/observations`, { kind: 'keyword_rank', keywordId: kid, siteId: realSite, observedOn: today, value: { rank: 7, depth: 100 }, source: 'Search Console export, average position' }));
    const after = ok(await manager.get(`${B}/projects/${realProject}/keywords`)).keywords[0];
    expect(after.rank).toMatchObject({ value: { rank: 7 }, sourceKind: 'owner_entry', providerMode: null, source: 'Search Console export, average position' });
    expect(after.volume).toBeNull();
    // Observations are append-only.
    await expect(h.db.query(`update ops.seo_observations set value='{"rank":1}' where keyword_id=$1`, [kid])).rejects.toThrow(/append-only/);
    // Edit with a stale version is refused; a keyword with history is kept.
    expect((await staff.patch(`${B}/keywords/${k.id}`, { intent: 'transactional', expectedVersion: 9 })).body.code).toBe('stale');
    ok(await staff.patch(`${B}/keywords/${k.id}`, { intent: 'transactional', expectedVersion: 1 }));
    expect((await staff.del(`${B}/keywords/${k.id}`)).body.code).toBe('has_history');
  });

  it('local SEO: business facts, NAP consistency across recorded listings, categories, photos, reviews with sources', async () => {
    expect((await staff.put(`${B}/projects/${project}/profile`, { businessName: 'Harbor Dental', address: '12 Main Street, Testville', phone: '555-010-2000', primaryCategory: 'Dentist', categories: ['Dentist'], source: 'Client intake form', expectedVersion: 1 })).body.code).toBe('stale');
    ok(await staff.put(`${B}/projects/${project}/profile`, { businessName: 'Harbor Dental', address: '12 Main Street, Testville', phone: '555-010-2000', primaryCategory: 'Dentist', categories: ['Dentist'], source: 'Client intake form', expectedVersion: 0 }));
    let v = ok(await staff.get(`${B}/projects/${project}/local`));
    expect(v.checklist.find((c: any) => c.key === 'gbp').state).toBe('not_recorded');
    const today = new Date().toISOString().slice(0, 10);
    ok(await staff.post(`${B}/projects/${project}/listings`, { platform: 'Google Business Profile', name: 'Harbor Dental', address: '12 Main St, Testville', phone: '(555) 010-2000', categories: ['Dentist'], photosCount: 14, reviewsCount: 31, rating: 4.6, source: 'Owner checked the profile', observedOn: today }));
    const yelp = ok(await staff.post(`${B}/projects/${project}/listings`, { platform: 'Yelp', name: 'Harbour Dental Clinic', address: '12 Main St, Testville', phone: null, categories: [], source: 'Owner checked Yelp', observedOn: today }));
    v = ok(await staff.get(`${B}/projects/${project}/local`));
    const c = Object.fromEntries(v.checklist.map((x: any) => [x.key, x]));
    expect(c.nap).toMatchObject({ state: 'attention' });
    expect(c.nap.detail).toContain('Yelp');
    expect(c.category.state).toBe('done');
    expect(c.photos.detail).toContain('14 photo(s)');
    expect(c.reviews.detail).toContain('31 review(s), average 4.6');
    expect(c.geo.state).toBe('done'); // fixture geo observations from the keyword check
    ok(await staff.put(`${B}/listings/${yelp.id}`, { platform: 'Yelp', name: 'Harbor Dental', address: '12 Main Street, Testville', phone: '555 010 2000', categories: ['Dentist'], source: 'Owner corrected Yelp', observedOn: today, expectedVersion: 1 }));
    v = ok(await staff.get(`${B}/projects/${project}/local`));
    expect(v.checklist.find((x: any) => x.key === 'nap').state).toBe('done');
    expect((await audits('seo.listing_add')).length).toBe(2);
  });

  it('connector sync: real clients never record fixture data; practice clients do, labelled as test data', async () => {
    expect((await staff.post(`${B}/projects/${project}/sync`, {})).status).toBe(403);
    expect((await manager.post(`${B}/projects/${project}/sync`, {})).body.code).toBe('no_connector');
    const ownerCtx: Ctx = { db: h.db, cfg: h.cfg, providers: h.providers, correlationId: 'seo-test', now: () => new Date(),
      principal: { kind: 'user', userId: owner.userId, email: owner.email, sessionId: 't', aal: 'aal2', steppedUpAt: null, membership: { id: owner.membershipId, organizationId: h.orgId, role: 'owner' as Role, status: 'active', clientId: null, email: owner.email, displayName: null } } };
    await seedConnectorCatalog(ownerCtx);
    const mod = ok(await manager.post('/api/modules', { code: 'SEO-CONN', name: 'Synthetic SEO connectors', content: { description: 'Synthetic', requiredConnectors: ['google_business_profile', 'google_analytics', 'google_search_console'], setupChecklist: [{ key: 'c', title: 'Connect' }], testScenarios: [{ key: 'h', description: 'Synthetic' }] } }), 'module');
    const sub = ok(await manager.post(`/api/module-versions/${mod.versionId}/submit`, {}));
    await owner.stepUp();
    ok(await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash }), 'approve');
    const ids = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1 and key in ('google_business_profile','google_analytics','google_search_console')`, [h.orgId])).rows.map((r) => r.id);
    ok(await manager.post(`/api/clients/${clientId}/modules`, { moduleVersionId: mod.versionId, connectorIds: ids }), 'install real');
    ok(await manager.post(`/api/clients/${demoClientId}/modules`, { moduleVersionId: mod.versionId, connectorIds: ids }), 'install demo');
    const real = ok(await manager.post(`${B}/projects/${project}/sync`, {}));
    expect(real.results.every((r: any) => r.outcome.startsWith('skipped'))).toBe(true);
    const demo = ok(await manager.post(`${B}/projects/${demoProject}/sync`, {}));
    expect(demo.results.map((r: any) => r.outcome).sort()).toEqual(['recorded index coverage', 'recorded listings', 'recorded organic sessions and conversions']);
    const loc = ok(await manager.get(`${B}/projects/${demoProject}/local`));
    expect(loc.listings[0]).toMatchObject({ platform: 'Google Business Profile', source_kind: 'provider', provider_mode: 'fixture', reviews_count: 2, rating: 3.5 });
    expect(loc.listings[0].source).toContain('test data');
    ok(await manager.post(`${B}/projects/${demoProject}/sync`, {}));
    expect(ok(await manager.get(`${B}/projects/${demoProject}/local`)).listings).toHaveLength(1); // upserted, not duplicated
    const perf = ok(await manager.get(`${B}/projects/${demoProject}/performance`));
    expect(perf.sections.find((s: any) => s.kind === 'analytics_organic').rows[0].providerMode).toBe('fixture');
    expect(perf.sections.find((s: any) => s.kind === 'search_performance').available).toBe(false);
  });

  it('performance: "Not available" until recorded; CTR computed from recorded impressions and clicks; CRM inquiries from recorded metrics', async () => {
    let p = ok(await staff.get(`${B}/projects/${project}/performance`));
    const sp = p.sections.find((s: any) => s.kind === 'search_performance');
    expect(sp).toMatchObject({ available: false });
    expect(sp.missing).toContain('connect Search Console (owner step');
    expect(p.crm.available).toBe(false);
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 27 * 86_400_000).toISOString().slice(0, 10);
    expect((await staff.post(`${B}/projects/${project}/observations`, { kind: 'search_performance', observedOn: end, value: { impressions: 1000, clicks: 42 }, source: 'Search Console export' })).status).toBe(400); // no period
    expect((await staff.post(`${B}/projects/${project}/observations`, { kind: 'search_performance', periodStart: start, periodEnd: end, observedOn: end, value: { impressions: 10, clicks: 42 }, source: 'Search Console export' })).status).toBe(400);
    ok(await staff.post(`${B}/projects/${project}/observations`, { kind: 'search_performance', periodStart: start, periodEnd: end, observedOn: end, value: { impressions: 1000, clicks: 42 }, source: 'Search Console export' }));
    await h.db.query(`insert into ops.portal_metrics (organization_id, client_id, metric, period_start, value, source, recorded_by) values ($1,$2,'inquiries',$3,7,'CRM count',$4)`, [h.orgId, clientId, end, owner.membershipId]);
    p = ok(await staff.get(`${B}/projects/${project}/performance`));
    expect(p.sections.find((s: any) => s.kind === 'search_performance').rows[0]).toMatchObject({ ctr: 4.2, sourceKind: 'owner_entry', periodStart: start });
    expect(p.crm).toMatchObject({ available: true, total: 7 });
  });

  it('pages: SERP preview from the audit, drafts approved by owner or manager only, never published', async () => {
    const v = ok(await staff.get(`${B}/projects/${project}/pages`));
    const home = v.sites[0].pages.find((x: any) => x.url === `https://${HOST}/`);
    expect(home).toMatchObject({ title: 'Home', check: { title: { length: 4, ok: false } } });
    expect((await staff.post(`${B}/projects/${project}/drafts`, { siteId: site, pageUrl: 'https://elsewhere.example/', proposedTitle: 'x', proposedMeta: 'y' })).status).toBe(400);
    const d = ok(await staff.post(`${B}/projects/${project}/drafts`, { siteId: site, pageUrl: `https://${HOST}/`, proposedTitle: 'Harbor Dental | Family and emergency dentist in Testville', proposedMeta: 'Same-week cleanings, fillings and emergency visits in Testville. Clear prices, gentle care and online booking.' }));
    const row = (await h.db.query(`select current_title, current_source from ops.seo_page_drafts where id=$1`, [d.id])).rows[0];
    expect(row.current_title).toBe('Home');
    expect(row.current_source).toMatch(/^Audit \d{4}-\d{2}-\d{2} \(fixture\)$/);
    ok(await staff.post(`${B}/drafts/${d.id}`, { action: 'submit', expectedVersion: 1 }));
    expect((await staff.post(`${B}/drafts/${d.id}`, { action: 'approve', expectedVersion: 2 })).status).toBe(403);
    expect((await manager.post(`${B}/drafts/${d.id}`, { action: 'approve', expectedVersion: 1 })).body.code).toBe('stale');
    expect((await other.post(`${B}/drafts/${d.id}`, { action: 'approve', expectedVersion: 2 })).status).toBe(404);
    ok(await manager.post(`${B}/drafts/${d.id}`, { action: 'approve', note: 'Good', expectedVersion: 2 }));
    expect((await manager.post(`${B}/drafts/${d.id}`, { action: 'approve', expectedVersion: 3 })).body.code).toBe('bad_state');
    const list = ok(await staff.get(`${B}/projects/${project}/pages`)).drafts;
    expect(list[0]).toMatchObject({ status: 'approved', check: { title: { ok: true }, meta: { ok: true } } });
    expect((await audits('seo.draft_approve')).map((a) => a.outcome)).toEqual(['denied', 'succeeded']);
  });

  it('competitors: gaps only from comparable observations and audits', async () => {
    const c = ok(await staff.post(`${B}/projects/${project}/sites`, { role: 'competitor', url: 'https://www.rival-dental.example', name: 'Rival Dental' })).id;
    world().setRank('www.rival-dental.example', 'teeth whitening cost', null, 2);
    world().setRank(HOST, 'teeth whitening cost', null, 11);
    let v = ok(await staff.get(`${B}/projects/${project}/competitors`));
    expect(v.gaps).toEqual([]);
    ok(await staff.post(`${B}/projects/${project}/keywords/check`, {}));
    world().patch('www.rival-dental.example', '/', { lcpMs: 1200, title: 'Rival Dental | Dentist in Testville with weekend hours' });
    ok(await staff.post(`${B}/sites/${c}/audits`, { strategy: 'mobile' }));
    v = ok(await staff.get(`${B}/projects/${project}/competitors`));
    expect(v.gaps.some((g: any) => g.kind === 'keyword' && g.title.includes('teeth whitening cost') && g.detail.includes('position 2'))).toBe(true);
    expect(v.gaps.some((g: any) => g.kind === 'audit' && g.title.includes('loads faster'))).toBe(true);
    // A competitor audit never creates client issues.
    expect((await h.db.query(`select count(*)::int n from ops.seo_issues where site_id=$1`, [c])).rows[0].n).toBe(0);
  });

  it('monitors: deterministic schedule, one run per slot, regressions and rank drops become attention; real sites are "not allowed"', async () => {
    expect((await staff.post(`${B}/projects/${project}/monitors`, { siteId: site, kind: 'performance', cadenceHours: 24 })).status).toBe(403);
    const perf = ok(await manager.post(`${B}/projects/${project}/monitors`, { siteId: site, kind: 'performance', cadenceHours: 24 })).id;
    ok(await manager.post(`${B}/projects/${project}/monitors`, { siteId: site, kind: 'content_changes', cadenceHours: 24 }));
    ok(await manager.post(`${B}/projects/${project}/monitors`, { siteId: site, kind: 'rank', cadenceHours: 168 }));
    ok(await manager.post(`${B}/projects/${realProject}/monitors`, { siteId: realSite, kind: 'broken_links', cadenceHours: 24 }));
    expect((await manager.post(`${B}/projects/${project}/monitors`, { siteId: site, kind: 'performance', cadenceHours: 168 })).status).toBe(409);
    expect((await staff.post(`${B}/monitors/run-due`, {})).status).toBe(403);
    const auditsBefore = (await h.db.query(`select count(*)::int n from ops.seo_audit_runs where site_id=$1`, [site])).rows[0].n;
    const r1 = ok(await manager.post(`${B}/monitors/run-due`, {}));
    expect(r1.ran).toBe(4);
    expect((await h.db.query(`select count(*)::int n from ops.seo_audit_runs where site_id=$1`, [site])).rows[0].n).toBe(auditsBefore + 1); // shared by the two audit monitors
    const na = r1.results.find((x: any) => x.kind === 'broken_links');
    expect(na.outcome).toBe('not_allowed');
    const ro = ok(await manager.get(`${B}/projects/${realProject}/overview`));
    expect(ro.attention.some((a: any) => a.kind === 'monitor_not_allowed')).toBe(true);
    // Nothing is due again until the cadence passes.
    expect(ok(await manager.post(`${B}/monitors/run-due`, {})).ran).toBe(0);
    world().patch(HOST, '/services', { lcpMs: 6400, contentHash: 'changed-services' });
    world().setRank(HOST, 'teeth whitening cost', null, 19);
    h.clock.advance(25 * 3_600_000);
    const r2 = ok(await manager.post(`${B}/monitors/run-due`, {}));
    expect(r2.results.map((x: any) => x.kind).sort()).toEqual(['broken_links', 'content_changes', 'performance']); // rank is weekly
    const att = ok(await manager.get(`${B}/projects/${project}/overview`)).attention;
    expect(att.some((a: any) => a.kind === 'regression' && a.title.includes('/services'))).toBe(true);
    expect(att.some((a: any) => a.kind === 'content_changed')).toBe(true);
    // Run now: the rank monitor sees the drop from 11 to 19.
    const rank = (await h.db.query(`select id, version from ops.seo_monitors where site_id=$1 and kind='rank'`, [site])).rows[0];
    const rn = ok(await manager.post(`${B}/monitors/${rank.id}/run`, {}));
    expect(rn).toMatchObject({ outcome: 'ran' });
    expect(ok(await manager.get(`${B}/projects/${project}/overview`)).attention.some((a: any) => a.kind === 'rank_drop' && a.title.includes('teeth whitening cost'))).toBe(true);
    expect(ok(await manager.post(`${B}/monitors/${rank.id}/run`, {})).outcome).toBe('already_ran'); // same minute = same slot
    // Disable with version check.
    expect((await manager.patch(`${B}/monitors/${perf}`, { enabled: false, expectedVersion: 5 })).body.code).toBe('stale');
    ok(await manager.patch(`${B}/monitors/${perf}`, { enabled: false, expectedVersion: 1 }));
    h.clock.advance(25 * 3_600_000);
    const r3 = ok(await manager.post(`${B}/monitors/run-due`, {}));
    expect(r3.results.map((x: any) => x.kind)).not.toContain('performance');
    expect((await audits('seo.monitor_run')).length).toBeGreaterThanOrEqual(8);
  });

  it('attention dismissal (owner/manager, audited) and the global SEO dashboard (scoped, filtered, counted)', async () => {
    const o = ok(await manager.get(`${B}/projects/${project}/overview`));
    const a = o.attention[0];
    expect((await staff.post(`${B}/attention/${a.id}/dismiss`, { note: 'Seen it' })).status).toBe(403);
    ok(await manager.post(`${B}/attention/${a.id}/dismiss`, { note: 'Expected after the redesign' }));
    expect((await manager.post(`${B}/attention/${a.id}/dismiss`, { note: 'again' })).status).toBe(409);
    const d = ok(await manager.get(`${B}/dashboard`));
    const harbor = d.clients.find((c: any) => c.clientName === 'Harbor Dental');
    const issueCount = (await h.db.query(`select count(*) filter (where status='open')::int open, count(*) filter (where status='resolved')::int resolved from ops.seo_issues where project_id=$1`, [project])).rows[0];
    expect(harbor).toMatchObject({ open: issueCount.open, resolved: issueCount.resolved });
    expect(harbor.score.value).toBeGreaterThanOrEqual(0);
    expect(d.totals.resolved).toBe(issueCount.resolved);
    expect(d.totals.delegated).toBe(1);
    expect(d.attention.some((x: any) => x.id === a.id)).toBe(false);
    const hi = ok(await manager.get(`${B}/dashboard?severity=high`));
    expect(hi.attention.every((x: any) => x.severity === 'high')).toBe(true);
    const filtered = ok(await manager.get(`${B}/dashboard?clientId=${realClientId}`));
    expect(filtered.clients.map((c: any) => c.clientName)).toEqual(['Real Roofing Co']);
    // Staff see only their clients; another organization sees nothing of ours; clients are refused.
    const s = ok(await staff.get(`${B}/dashboard`));
    expect(s.clients.map((c: any) => c.clientName)).toEqual(['Harbor Dental']);
    expect(s.canRunMonitors).toBe(false);
    expect(ok(await other.get(`${B}/dashboard`)).clients).toEqual([]);
    expect((await clientUser.get(`${B}/dashboard`)).status).toBe(403);
    expect((await manager.get(`${B}/dashboard?severity=urgent`)).status).toBe(400);
    const prov = ok(await staff.get(`${B}/providers`));
    expect(prov.providers.find((p: any) => p.key === 'pagespeed')).toMatchObject({ flag: 'OPS_FLAG_SEO_PAGESPEED', flagOn: false, verified: false, credentials: [{ name: 'OPS_PAGESPEED_API_KEY', present: false }] });
  });
});
