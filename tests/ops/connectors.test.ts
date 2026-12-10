import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import type { Ctx } from '../../server/ops/context';
import type { Role } from '../../server/ops/context';
import {
  CONNECTOR_CATALOG, ConnectorError, FAMILIES, authorizeConnectorAction, chooseMode, connectorDefinition, fixtureWorld, issueConnectorAuthorization,
  resolveConnector, seedConnectorCatalog, withConnectorRetry, type ConnectorActionMethod, type ConnectorAuthorization,
} from '../../server/ops/connectors';
import { signFixtureVoiceWebhook, FIXTURE_VOICE_SIGNATURE_HEADER } from '../../server/ops/connectors/voice';
import { ProviderError } from '../../server/ops/providers';

// Client-delivery connectors: fixtures only. Every client, module and
// value below is SYNTHETIC. No network call is made: there is no HTTP code
// in server/ops/connectors at all.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const rejectsWith = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, `expected ${code}`).toBeInstanceOf(ConnectorError);
  expect((err as ConnectorError).code).toBe(code);
  return err as ConnectorError;
};

describeDb('client-delivery connectors (fixtures)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientUser: Session;
  let clientA: string;
  let clientB: string;
  let instA: string;
  let instB: string;
  let ownerCtx: Ctx;
  let clientCtx: Ctx;

  const ctxFor = (s: Session, role: Role, clientId: string | null = null, orgId = h.orgId): Ctx => ({
    db: h.db, cfg: h.cfg, providers: h.providers, correlationId: 'connectors-test', now: () => new Date(),
    principal: { kind: 'user', userId: s.userId, email: s.email, sessionId: 'test', aal: 'aal2', steppedUpAt: null, membership: { id: s.membershipId, organizationId: orgId, role, status: 'active', clientId, email: s.email, displayName: null } },
  });
  const ownerSubject = () => ({ kind: 'membership' as const, membershipId: owner.membershipId });
  // N-02: request (payload hashed) → owner approves with step-up → token issued.
  const authorize = async (installationId: string, actionClass: 'spend' | 'deploy' | 'external_send', method: ConnectorActionMethod, input: Record<string, unknown>, connectorKey?: string) => {
    const r = await authorizeConnectorAction(ownerCtx, { installationId, subject: ownerSubject(), actionClass, method, input, connectorKey });
    expect(r.status).toBe('needs_approval');
    ok(await owner.post(`/api/approvals/${r.approvalId}/decide`, { approve: true, subjectHash: r.subjectHash }), 'approve action');
    return issueConnectorAuthorization(ownerCtx, r.authorizationId!);
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    clientA = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client A','synthetic client a') returning id`, [h.orgId])).rows[0].id;
    clientB = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client B','synthetic client b') returning id`, [h.orgId])).rows[0].id;
    clientUser = await h.user('client@synthetic.example', 'client', { clientId: clientA });
    await owner.stepUp();
    ownerCtx = ctxFor(owner, 'owner');
    clientCtx = ctxFor(clientUser, 'client', clientA);
  });
  afterAll(async () => { await h?.close(); });

  it('the catalog seed is idempotent, starts at fixture and never sets live_ready', async () => {
    await expect(seedConnectorCatalog(clientCtx)).rejects.toMatchObject({ status: 403 });
    await expect(seedConnectorCatalog(ctxFor(staff, 'staff'))).rejects.toMatchObject({ status: 403 });
    const first = await seedConnectorCatalog(ownerCtx);
    expect(first.created.sort()).toEqual(CONNECTOR_CATALOG.map((d) => d.key).sort());
    const rows = (await h.db.query(`select key, status, flag_name, credential_ref_names from ops.integration_connectors where organization_id=$1`, [h.orgId])).rows;
    expect(rows).toHaveLength(CONNECTOR_CATALOG.length);
    for (const r of rows) {
      expect(r.status).toBe('fixture');
      expect(r.flag_name).toBe(`OPS_FLAG_CONNECTOR_${r.key.toUpperCase()}`);
      expect(r.credential_ref_names).toEqual(connectorDefinition(r.key)!.credentialNames);
    }
    // The owner's edits survive a re-run, and a re-run creates nothing.
    await h.db.query(`update ops.integration_connectors set status='planned', name='Owner renamed' where key='buffer' and organization_id=$1`, [h.orgId]);
    const second = await seedConnectorCatalog(ctxFor(manager, 'manager'));
    expect(second.created).toEqual([]);
    expect(second.existing.sort()).toEqual(first.created.sort());
    const buffer = (await h.db.query(`select status, name from ops.integration_connectors where key='buffer'`)).rows[0];
    expect(buffer).toEqual({ status: 'planned', name: 'Owner renamed' });
    await h.db.query(`update ops.integration_connectors set status='fixture' where key='buffer'`);
    expect((await h.db.query(`select count(*)::int n from ops.integration_connectors where status='live_ready'`)).rows[0].n).toBe(0);
    for (const d of CONNECTOR_CATALOG) {
      expect(d.verified).toBe(false);
      expect(d.authModel.verified).toBe(false);
      expect(d.flagName).toMatch(/^OPS_FLAG_CONNECTOR_[A-Z0-9_]+$/);
      for (const n of d.credentialNames) expect(n).toMatch(/^OPS_[A-Z0-9_]+$/);
    }
    // Default config: every connector flag is off.
    expect(Object.keys(h.cfg.namedFlags).filter((k) => k.startsWith('OPS_FLAG_CONNECTOR_'))).toEqual([]);
  });

  it('installs a synthetic module for two clients, bound to every connector', async () => {
    const keys = CONNECTOR_CATALOG.map((d) => d.key);
    const m = ok(await manager.post('/api/modules', {
      code: 'SYNTH-CONN', name: 'Synthetic connector module',
      content: { description: 'Synthetic', requiredConnectors: keys, setupChecklist: [{ key: 'connect', title: 'Synthetic connect' }], testScenarios: [{ key: 'happy', description: 'Synthetic' }] },
    }), 'module');
    const sub = ok(await manager.post(`/api/module-versions/${m.versionId}/submit`, {}));
    ok(await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash }), 'approve');
    const ids = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1`, [h.orgId])).rows.map((r) => r.id);
    instA = ok(await manager.post(`/api/clients/${clientA}/modules`, { moduleVersionId: m.versionId, connectorIds: ids }), 'install A').id;
    instB = ok(await manager.post(`/api/clients/${clientB}/modules`, { moduleVersionId: m.versionId, connectorIds: ids }), 'install B').id;
  });

  it('each family fixture: happy path', async () => {
    const search = (await resolveConnector(ownerCtx, instA, 'search')).adapter;
    const props = await search.listProperties();
    expect(props).toHaveLength(2);
    const prefix = props.find((p) => p.kind === 'url_prefix')!;
    expect(await search.submitSitemap({ propertyId: prefix.id, sitemapUrl: `${prefix.siteUrl}sitemap.xml` })).toMatchObject({ status: 'submitted' });
    expect(await search.listSitemaps({ propertyId: prefix.id })).toHaveLength(1);
    const cov = await search.coverageSummary({ propertyId: prefix.id });
    expect(cov.indexed).toBeGreaterThan(0);
    expect(await search.coverageSummary({ propertyId: prefix.id })).toEqual(cov); // deterministic
    expect(await search.requestIndexing({ propertyId: prefix.id, url: `${prefix.siteUrl}page` })).toMatchObject({ status: 'requested' });
    await rejectsWith(search.requestIndexing({ propertyId: props.find((p) => p.kind === 'domain')!.id, url: 'https://x.example/' }), 'permission_denied');

    const analytics = (await resolveConnector(ownerCtx, instA, 'analytics')).adapter;
    const [gp] = await analytics.listProperties();
    const rep = await analytics.runReport({ propertyId: gp.id, startDate: '2026-01-01', endDate: '2026-01-07', metrics: ['sessions', 'conversions'], dimensions: ['date'] });
    expect(rep.rows).toHaveLength(7);
    expect(rep.totals[0]).toBe(rep.rows.reduce((a, r) => a + r.values[0], 0));
    await rejectsWith(analytics.runReport({ propertyId: gp.id, startDate: '2026-01-01', endDate: '2026-01-02', metrics: ['revenue' as never] }), 'invalid');

    const listings = (await resolveConnector(ownerCtx, instA, 'listings')).adapter;
    const [loc] = await listings.listLocations();
    const hours = await listings.draftHoursUpdate({ locationId: loc.id, hours: { sat: [{ open: '10:00', close: '14:00' }] } });
    expect(hours.status).toBe('draft');
    await listings.draftDescriptionUpdate({ locationId: loc.id, description: 'Synthetic new description' });
    const reviews = await listings.listReviews({ locationId: loc.id });
    await listings.draftReviewReply({ locationId: loc.id, reviewId: reviews[1].id, text: 'Synthetic reply' });
    expect((await listings.listDrafts()).map((d) => d.kind)).toEqual(['hours', 'description', 'review_reply']);
    expect((await listings.listLocations())[0].hours).toEqual(loc.hours); // drafts never applied
    expect((await listings.listReviews({ locationId: loc.id }))[1].reply).toBeNull();

    const ads = (await resolveConnector(ownerCtx, instA, 'ads', { connectorKey: 'meta_ads' })).adapter;
    const [acct] = await ads.listAdAccounts();
    expect(await ads.listCampaigns({ accountId: acct.id })).toHaveLength(1);
    const spend = await ads.readSpend({ accountId: acct.id, from: '2026-01-01', to: '2026-01-31' });
    expect(spend.spendMinor).toBe(spend.byCampaign.reduce((a, c) => a + c.spendMinor, 0));
    const campIn = { accountId: acct.id, name: 'Synthetic draft', objective: 'leads', dailyBudgetMinor: 500, idempotencyKey: 'synthetic-camp-1', budgetMinor: 1000 };
    const camp = await ads.createPausedCampaign({ ...campIn, authorization: await authorize(instA, 'spend', 'ads.createPausedCampaign', campIn, 'meta_ads') });
    expect(camp.status).toBe('paused');
    // Same idempotency key: same campaign, no second one.
    const again = await ads.createPausedCampaign({ ...campIn, authorization: await authorize(instA, 'spend', 'ads.createPausedCampaign', campIn, 'meta_ads') });
    expect(again.id).toBe(camp.id);
    expect(await ads.listCampaigns({ accountId: acct.id })).toHaveLength(2);
    expect(Object.keys(ads)).not.toContain('enableCampaign');
    expect((ads as unknown as Record<string, unknown>).enableCampaign).toBeUndefined();

    const social = (await resolveConnector(ownerCtx, instA, 'social')).adapter;
    const [ch] = await social.listChannels();
    const draft = await social.createPost({ channelId: ch.id, text: 'Synthetic draft post', mode: 'draft', idempotencyKey: 'synthetic-post-1' });
    expect(draft.status).toBe('draft');
    expect(await social.deleteDraft({ postId: draft.id })).toEqual({ deleted: true });
    expect(await social.listPosts({ channelId: ch.id })).toEqual([]);

    const site = (await resolveConnector(ownerCtx, instA, 'site')).adapter;
    const [zone] = await site.listZones();
    const before = await site.readZoneRecords({ zoneId: zone.id });
    const prop = await site.proposeDnsChange({ zoneId: zone.id, changes: [{ op: 'create', type: 'TXT', name: zone.name, content: 'synthetic-verification' }, { op: 'update', recordId: before[0].id, content: '192.0.2.20' }] });
    expect(prop.applied).toBe(false);
    expect(prop.diff.map((d) => d.op)).toEqual(['create', 'update']);
    expect(prop.diff[1].before!.content).toBe('192.0.2.10');
    expect(await site.readZoneRecords({ zoneId: zone.id })).toEqual(before);
    expect(await site.listPagesProjects()).toHaveLength(1);

    const commerce = (await resolveConnector(ownerCtx, instA, 'commerce')).adapter;
    const products = await commerce.listProducts();
    expect(products).toHaveLength(3);
    expect(await commerce.inventoryLevels({ productId: products[0].id })).toHaveLength(1);
    expect(await commerce.listOrders({ since: '2026-01-03T00:00:00Z' })).toHaveLength(2);

    const accounting = (await resolveConnector(ownerCtx, instA, 'accounting')).adapter;
    expect(await accounting.listAccounts()).toHaveLength(3);
    expect(await accounting.listInvoices({ status: 'open' })).toHaveLength(1);
    const pl = await accounting.profitAndLoss({ from: '2026-01-01', to: '2026-01-31' });
    expect(pl.netMinor).toBe(pl.incomeMinor - pl.expenseMinor);

    const voice = (await resolveConnector(ownerCtx, instA, 'voice')).adapter;
    expect((await voice.getAgentConfig()).recording.enabled).toBe(false);
    expect((await voice.saveAgentConfigDraft({ greeting: 'Synthetic hello', transfer: { mode: 'warm', targetE164: '+15555550100' } })).status).toBe('draft');
    expect((await voice.phoneNumber()).e164).toMatch(/^\+1555010\d\d$/);
    const agentRef = (voice as unknown as { agentRef: string }).agentRef;
    const send = (event: unknown, ref = agentRef) => {
      const rawBody = JSON.stringify({ agentRef: ref, event });
      return voice.receiveWebhook({ rawBody, headers: { [FIXTURE_VOICE_SIGNATURE_HEADER]: signFixtureVoiceWebhook(rawBody) } });
    };
    await send({ type: 'call.started', callId: 'call-1', from: '+15555550101', to: '+15555550102', at: '2026-01-01T00:00:00Z' });
    expect((await voice.transferToHuman({ callId: 'call-1', mode: 'warm', targetE164: '+15555550100' })).type).toBe('call.transferred');
    await send({ type: 'call.ended', callId: 'call-1', durationSec: 42, endedReason: 'transferred', at: '2026-01-01T00:01:00Z' });
    await send({ type: 'call.analyzed', callId: 'call-1', transcript: [{ role: 'caller', text: 'Synthetic question', atSec: 1 }], summary: 'Synthetic summary', at: '2026-01-01T00:02:00Z' });
    expect((await voice.transcript({ callId: 'call-1' })).summary).toBe('Synthetic summary');
    expect((await voice.listCalls())[0]).toMatchObject({ status: 'ended', durationSec: 42 });
    await rejectsWith(voice.receiveWebhook({ rawBody: '{}', headers: { [FIXTURE_VOICE_SIGNATURE_HEADER]: 'sha256=00' } }), 'permission_denied');
    await rejectsWith(send({ type: 'call.started', callId: 'x', from: '+1', to: '+1', at: 'x' }, 'fx_agent_someone_else'), 'permission_denied');
  });

  it('simulated failures map to retryable or permanent errors', async () => {
    const r = await resolveConnector(ownerCtx, instA, 'analytics');
    const world = fixtureWorld(h.providers);
    for (const [kind, retryable] of [['rate_limited', true], ['provider_outage', true], ['auth_expired', false], ['permission_denied', false]] as const) {
      world.simulateFailure(kind, { scope: r.scope, family: 'analytics' });
      const e = await rejectsWith(r.adapter.listProperties(), kind);
      expect(e).toBeInstanceOf(ProviderError);
      expect(e.retryable).toBe(retryable);
      expect(e.provider).toBe('google_analytics');
    }
    // Retryable: retried and recovers. Permanent: thrown at once.
    const sleeps: number[] = [];
    const sleep = async (ms: number) => { sleeps.push(ms); };
    world.simulateFailure('rate_limited', { scope: r.scope, family: 'analytics', times: 2 });
    expect(await withConnectorRetry(() => r.adapter.listProperties(), { attempts: 3, sleep })).toHaveLength(1);
    expect(sleeps).toEqual([1000, 1000]);
    world.simulateFailure('provider_outage', { scope: r.scope, family: 'analytics', times: 5 });
    await rejectsWith(withConnectorRetry(() => r.adapter.listProperties(), { attempts: 3, sleep }), 'provider_outage');
    world.clearFailures();
    const calls = world.calls.length;
    world.simulateFailure('auth_expired', { scope: r.scope, family: 'analytics', times: 5 });
    await rejectsWith(withConnectorRetry(() => r.adapter.listProperties(), { attempts: 3, sleep }), 'auth_expired');
    expect(world.calls.length - calls).toBe(1);
    world.clearFailures();
    // A failure scoped to client A never hits client B.
    world.simulateFailure('provider_outage', { scope: r.scope });
    expect(await (await resolveConnector(ownerCtx, instB, 'analytics')).adapter.listProperties()).toHaveLength(1);
    world.clearFailures();
  });

  it('spend, publish and DNS-apply methods need an authorization from the execution gate', async () => {
    const ads = (await resolveConnector(ownerCtx, instA, 'ads', { connectorKey: 'google_ads' })).adapter;
    const [acct] = await ads.listAdAccounts();
    const base = { accountId: acct.id, name: 'Synthetic guarded', objective: 'traffic', dailyBudgetMinor: 100, idempotencyKey: 'synthetic-guard-1', budgetMinor: 500 };
    await rejectsWith(ads.createPausedCampaign({ ...base } as never), 'not_authorized');
    const forged: ConnectorAuthorization = { decisionId: '00000000-0000-4000-8000-000000000000', token: 'forged-token-value-0123456789', organizationId: h.orgId, installationId: instA, connectorKey: 'google_ads', actionClass: 'spend', budgetMinor: 500, payloadHash: '0'.repeat(64), grantId: null, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: forged }), 'not_authorized');
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: { ...forged, decisionId: '' } }), 'not_authorized');
    // A client is denied by the gate: no approval and no authorization row.
    const denied = await authorizeConnectorAction(ownerCtx, { installationId: instA, subject: { kind: 'membership', membershipId: clientUser.membershipId }, actionClass: 'spend', method: 'ads.createPausedCampaign', input: base, connectorKey: 'google_ads' });
    expect(denied.status).toBe('denied');
    expect(denied.decision.decision).toBe('denied');
    expect(denied.authorizationId).toBeNull();
    // Wrong class: refused at request time.
    await expect(authorizeConnectorAction(ownerCtx, { installationId: instA, subject: ownerSubject(), actionClass: 'read', method: 'ads.createPausedCampaign', input: base, connectorKey: 'google_ads' })).rejects.toMatchObject({ status: 400 });
    // A changed budget, another installation, or an altered token: refused.
    await rejectsWith(ads.createPausedCampaign({ ...base, budgetMinor: 501, authorization: await authorize(instA, 'spend', 'ads.createPausedCampaign', base, 'google_ads') }), 'not_authorized');
    const [acctB] = await (await resolveConnector(ownerCtx, instB, 'ads', { connectorKey: 'google_ads' })).adapter.listAdAccounts();
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: await authorize(instB, 'spend', 'ads.createPausedCampaign', { ...base, accountId: acctB.id }, 'google_ads') }), 'not_authorized');
    const real = await authorize(instA, 'spend', 'ads.createPausedCampaign', base, 'google_ads');
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: { ...real, budgetMinor: 5000 } }), 'not_authorized');
    // A retryable failure leaves the token usable; success spends it.
    fixtureWorld(h.providers).simulateFailure('rate_limited', { family: 'ads' });
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: real }), 'rate_limited');
    const c = await ads.createPausedCampaign({ ...base, authorization: real });
    expect(c.status).toBe('paused');
    await rejectsWith(ads.createPausedCampaign({ ...base, authorization: real }), 'not_authorized');
    // Expired tokens are refused.
    const base3 = { ...base, idempotencyKey: 'synthetic-guard-3' };
    const old = await authorize(instA, 'spend', 'ads.createPausedCampaign', base3, 'google_ads');
    await h.db.query(`update ops.connector_action_authorizations set expires_at=now() - interval '1 minute' where id=$1`, [old.decisionId]);
    await rejectsWith(ads.createPausedCampaign({ ...base3, authorization: { ...old, expiresAt: (await h.db.query(`select expires_at from ops.connector_action_authorizations where id=$1`, [old.decisionId])).rows[0].expires_at.toISOString() } }), 'not_authorized');
    // Pause is spend-affecting too.
    const pauseIn = { accountId: acct.id, campaignId: c.id, budgetMinor: 0 };
    await rejectsWith(ads.pauseCampaign(pauseIn as never), 'not_authorized');
    expect((await ads.pauseCampaign({ ...pauseIn, authorization: await authorize(instA, 'spend', 'ads.pauseCampaign', pauseIn, 'google_ads') })).status).toBe('paused');
    // Every attempt asked the gate, which audited it.
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='execution.authorize'`)).rows[0].n).toBeGreaterThan(5);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='connector.authorize'`)).rows[0].n).toBeGreaterThan(5);

    const site = (await resolveConnector(ownerCtx, instA, 'site')).adapter;
    const [zone] = await site.listZones();
    const before = await site.readZoneRecords({ zoneId: zone.id });
    const p = await site.proposeDnsChange({ zoneId: zone.id, changes: [{ op: 'delete', recordId: before[2].id }] });
    await rejectsWith(site.applyDnsChange({ proposalId: p.proposalId } as never), 'not_authorized');
    await expect(authorizeConnectorAction(ownerCtx, { installationId: instA, subject: ownerSubject(), actionClass: 'spend', method: 'site.applyDnsChange', input: { proposalId: p.proposalId } })).rejects.toMatchObject({ status: 400 });
    const applied = await site.applyDnsChange({ proposalId: p.proposalId, authorization: await authorize(instA, 'deploy', 'site.applyDnsChange', { proposalId: p.proposalId }) });
    expect(applied).toMatchObject({ applied: false, simulated: true });
    expect(await site.readZoneRecords({ zoneId: zone.id })).toEqual(before); // never applied in fixture mode

    const social = (await resolveConnector(ownerCtx, instA, 'social')).adapter;
    const [ch] = await social.listChannels();
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const schedIn = { channelId: ch.id, text: 'Synthetic scheduled', mode: 'scheduled' as const, scheduledAt: at, idempotencyKey: 'synthetic-sched-1' };
    await rejectsWith(social.createPost(schedIn as never), 'not_authorized');
    const sched = await social.createPost({ ...schedIn, authorization: await authorize(instA, 'external_send', 'social.createPost', schedIn) });
    expect(sched.status).toBe('scheduled');
    await rejectsWith(social.deleteDraft({ postId: sched.id }), 'invalid');
  });

  it('per-client isolation: client B never sees client A’s fixture data', async () => {
    const adsA = (await resolveConnector(ownerCtx, instA, 'ads', { connectorKey: 'meta_ads' })).adapter;
    const adsB = (await resolveConnector(ownerCtx, instB, 'ads', { connectorKey: 'meta_ads' })).adapter;
    const [a] = await adsA.listAdAccounts();
    const [b] = await adsB.listAdAccounts();
    expect(a.id).not.toBe(b.id);
    await rejectsWith(adsB.listCampaigns({ accountId: a.id }), 'not_found');
    expect((await adsB.listCampaigns({ accountId: b.id })).some((c) => c.createdBy === 'connector')).toBe(false);

    const socialA = (await resolveConnector(ownerCtx, instA, 'social')).adapter;
    const socialB = (await resolveConnector(ownerCtx, instB, 'social')).adapter;
    const [chA] = await socialA.listChannels();
    const post = await socialA.createPost({ channelId: chA.id, text: 'Synthetic A only', mode: 'draft', idempotencyKey: 'synthetic-iso-1' });
    await rejectsWith(socialB.listPosts({ channelId: chA.id }), 'not_found');
    await rejectsWith(socialB.deleteDraft({ postId: post.id }), 'not_found');
    // Same idempotency key in B makes B's own post, not A's.
    const [chB] = await socialB.listChannels();
    expect((await socialB.createPost({ channelId: chB.id, text: 'Synthetic B', mode: 'draft', idempotencyKey: 'synthetic-iso-1' })).id).not.toBe(post.id);

    const listingsB = (await resolveConnector(ownerCtx, instB, 'listings')).adapter;
    expect(await listingsB.listDrafts()).toEqual([]);
    const [locA] = await (await resolveConnector(ownerCtx, instA, 'listings')).adapter.listLocations();
    await rejectsWith(listingsB.listReviews({ locationId: locA.id }), 'not_found');
    const [zoneA] = await (await resolveConnector(ownerCtx, instA, 'site')).adapter.listZones();
    await rejectsWith((await resolveConnector(ownerCtx, instB, 'site')).adapter.readZoneRecords({ zoneId: zoneA.id }), 'not_found');
    expect(await (await resolveConnector(ownerCtx, instB, 'voice')).adapter.listCalls()).toEqual([]);
    const [pA] = await (await resolveConnector(ownerCtx, instA, 'search')).adapter.listProperties();
    await rejectsWith((await resolveConnector(ownerCtx, instB, 'search')).adapter.coverageSummary({ propertyId: pA.id }), 'not_found');

    // Installations of another organization are invisible.
    const other = await h.user('owner@other.example', 'owner', { orgId: h.org2Id });
    await expect(resolveConnector(ctxFor(other, 'owner', null, h.org2Id), instA, 'ads')).rejects.toMatchObject({ status: 404 });
    // Clients and staff cannot resolve connectors.
    await expect(resolveConnector(clientCtx, instA, 'ads')).rejects.toMatchObject({ status: 403 });
    await expect(resolveConnector(ctxFor(staff, 'staff'), instA, 'ads')).rejects.toMatchObject({ status: 403 });
    await expect(authorizeConnectorAction(clientCtx, { installationId: instA, subject: ownerSubject(), actionClass: 'spend', method: 'ads.pauseCampaign', input: { accountId: 'x', campaignId: 'y', budgetMinor: 1 } })).rejects.toMatchObject({ status: 403 });
  });

  it('resolution: fixture unless the flag is on and every credential is set; the live placeholder throws not_configured', async () => {
    const def = connectorDefinition('google_ads')!;
    const allCreds = Object.fromEntries(def.credentialNames.map((n) => [n, 'synthetic-value']));
    const dev = (flags: Record<string, boolean>) => ({ ...h.cfg, providerMode: 'sandbox' as const, environment: 'development' as const, namedFlags: flags });
    const on = { [def.flagName]: true };
    expect(chooseMode(h.cfg, def, allCreds)).toMatchObject({ mode: 'fixture' });
    expect(chooseMode({ ...h.cfg, namedFlags: on }, def, allCreds)).toMatchObject({ mode: 'fixture' }); // test/fixture: always fixture
    expect(chooseMode(dev({}), def, allCreds)).toMatchObject({ mode: 'fixture', reason: `${def.flagName} is off` });
    expect(chooseMode(dev(on), def, { ...allCreds, OPS_GOOGLE_ADS_DEVELOPER_TOKEN: '' }).reason).toMatch(/OPS_GOOGLE_ADS_DEVELOPER_TOKEN/);
    expect(chooseMode(dev(on), def, allCreds)).toMatchObject({ mode: 'live' });

    const offCtx = { ...ownerCtx, cfg: dev({}) };
    expect((await resolveConnector(offCtx, instA, 'ads', { connectorKey: 'google_ads', env: allCreds })).mode).toBe('fixture');
    const liveCtx = { ...ownerCtx, cfg: dev(on) };
    const live = await resolveConnector(liveCtx, instA, 'ads', { connectorKey: 'google_ads', env: allCreds });
    expect(live.mode).toBe('live');
    await rejectsWith(live.adapter.listAdAccounts(), 'not_configured');
    await rejectsWith(live.adapter.testConnection(), 'not_configured');
    // Guards apply to the live placeholder as well.
    await rejectsWith(live.adapter.createPausedCampaign({} as never), 'not_authorized');
    const e = await rejectsWith(live.adapter.readSpend({ accountId: 'x', from: '2026-01-01', to: '2026-01-02' }), 'not_configured');
    expect(e.retryable).toBe(false);
    // The resolution carries no credential value.
    const { adapter: _a, ...rest } = live;
    expect(JSON.stringify(rest)).not.toContain('synthetic-value');
    for (const f of FAMILIES) expect((await resolveConnector(ownerCtx, instA, f)).mode).toBe('fixture');
  });

  it('API: catalog and connector check are owner/manager only and never return credential values', async () => {
    const SECRET = 'synthetic-secret-value-never-returned-0123';
    process.env.OPS_BUFFER_ACCESS_TOKEN = SECRET;
    try {
      expect((await clientUser.get('/api/connectors/catalog')).status).toBe(403);
      expect((await staff.get('/api/connectors/catalog')).status).toBe(403);
      const cat = ok(await manager.get('/api/connectors/catalog'), 'catalog');
      expect(cat.connectors).toHaveLength(CONNECTOR_CATALOG.length);
      expect(cat.connectors.every((c: any) => c.verified === false && c.flag_on === false && c.live_implemented === false)).toBe(true);
      const buffer = cat.connectors.find((c: any) => c.key === 'buffer');
      expect(buffer.credentials).toEqual([{ name: 'OPS_BUFFER_ACCESS_TOKEN', present: true }]);
      expect(buffer.website_url).toBe('https://publish.buffer.com/');
      expect(JSON.stringify(cat)).not.toContain(SECRET);
      ok(await owner.get('/api/connectors/catalog'));

      const url = (inst: string, key: string) => `/api/module-installations/${inst}/connectors/${key}/check`;
      expect((await clientUser.post(url(instA, 'buffer'), {})).status).toBe(403);
      expect((await staff.post(url(instA, 'buffer'), {})).status).toBe(403);
      expect((await manager.post(url(instA, 'Bad-Key'), {})).status).toBe(400);
      expect((await manager.post(url(instA, 'not_a_connector'), {})).status).toBe(404);
      expect((await manager.post(url(instA, 'buffer'), { extra: 1 })).status).toBe(400);
      // A planned installation: the check runs but tests are recorded only once configured.
      const early = ok(await manager.post(url(instA, 'buffer'), {}), 'check');
      expect(early).toMatchObject({ connector: 'buffer', passed: true, recorded: false });
      expect(early.families[0]).toMatchObject({ family: 'social', mode: 'fixture', passed: true });
      expect(JSON.stringify(early)).not.toContain(SECRET);

      ok(await manager.post(`/api/module-installations/${instA}/checklist`, { key: 'connect', done: true }));
      const v = ok(await manager.get(`/api/module-installations/${instA}`)).installation.version;
      ok(await manager.post(`/api/module-installations/${instA}/transition`, { to: 'configured', expectedVersion: v }));
      ok(await manager.post(`/api/module-installations/${instA}/test`, { results: [{ key: 'happy', passed: true }] }));
      const good = ok(await manager.post(url(instA, 'buffer'), {}));
      expect(good.recorded).toBe(true);
      expect(good.test).toMatchObject({ mode: 'fixture', passed: true });
      expect(good.test.results).toEqual([{ key: 'happy', passed: true }, { key: 'connector:buffer', passed: true }]);
      expect(JSON.stringify(good)).not.toContain(SECRET);

      // A simulated outage is reported as retryable and fails the recorded run.
      fixtureWorld(h.providers).simulateFailure('provider_outage', { family: 'social' });
      const bad = ok(await manager.post(url(instA, 'buffer'), {}));
      expect(bad.passed).toBe(false);
      expect(bad.families[0].error).toMatchObject({ code: 'provider_outage', retryable: true });
      expect(bad.test.passed).toBe(false);
      expect(bad.test.results.filter((r: any) => r.key === 'connector:buffer')).toEqual([{ key: 'connector:buffer', passed: false }]);
      const row = (await h.db.query(`select last_test from ops.client_module_installations where id=$1`, [instA])).rows[0].last_test;
      expect(row.passed).toBe(false);
      expect(JSON.stringify(row)).not.toContain(SECRET);
      // A connector not bound to the installation is not found.
      await h.db.query(`delete from ops.installation_connectors where installation_id=$1 and connector_id=(select id from ops.integration_connectors where key='quickbooks')`, [instB]);
      expect((await manager.post(url(instB, 'quickbooks'), {})).status).toBe(404);
      const audits = (await h.db.query(`select metadata from ops.audit_events where action='connector.check'`)).rows;
      expect(audits.length).toBeGreaterThan(2);
      expect(JSON.stringify(audits)).not.toContain(SECRET);
    } finally {
      delete process.env.OPS_BUFFER_ACCESS_TOKEN;
    }
  });

  it('no API route spends, publishes or applies DNS', async () => {
    const routes = h.app.printRoutes({ commonPrefix: false });
    // Nothing about ads, DNS, scheduling or spend exists in the API at all.
    expect(routes).not.toMatch(/spend|campaign|dns|schedule-post|ad-account/i);
    expect(h.app.hasRoute({ method: 'GET', url: '/api/connectors/catalog' })).toBe(true);
    expect(h.app.hasRoute({ method: 'POST', url: '/api/module-installations/:id/connectors/:key/check' })).toBe(true);
  });
});
