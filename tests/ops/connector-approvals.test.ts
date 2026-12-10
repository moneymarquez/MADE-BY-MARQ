import { afterAll, beforeAll, expect, it } from 'vitest';
import { PRACTICE_REASON } from '../../server/ops/practice';
import type { FastifyInstance } from 'fastify';
import { describeDb, harness, type Harness, type Session } from './harness';
import type { Ctx, Role } from '../../server/ops/context';
import { buildOpsApp } from '../../server/ops/app';
import { createDb, migrate, migrationStatus, rollbackTo, type Db } from '../../server/ops/db';
import { fixtureProviders } from '../../server/ops/providers';
import { sha256hex } from '../../server/ops/crypto';
import { decide } from '../../server/ops/approvals';
import {
  CONNECTOR_CATALOG, ConnectorError, authorizeConnectorAction, connectorAuthorizationStatus, issueConnectorAuthorization, listInstallationCredentials,
  openInstallationCredential, resolveConnector, revokeInstallationCredentials, seedConnectorCatalog, storeInstallationCredential,
  type ConnectorActionMethod,
} from '../../server/ops/connectors';

// N-02 (FG-109): spend-, publish- and DNS-bound owner approvals, the durable
// single-use authorization store, and sealed per-client credentials.
// Fixtures only; every client, account, audience, token and value below is
// SYNTHETIC. No network call is made.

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

describeDb('connector approvals (N-02) and the durable authorization store', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientUser: Session;
  let clientA: string;
  let clientB: string;
  let instA: string;
  let instB: string;
  let moduleCode: string;
  let ownerCtx: Ctx;
  let acctA: string;

  const ctxFor = (s: Session, role: Role, o: { clientId?: string | null; orgId?: string; db?: Db; providers?: Ctx['providers']; now?: () => Date; steppedUpAt?: Date | null } = {}): Ctx => ({
    db: o.db ?? h.db, cfg: h.cfg, providers: o.providers ?? h.providers, correlationId: 'connector-approvals-test', now: o.now ?? (() => new Date()),
    principal: { kind: 'user', userId: s.userId, email: s.email, sessionId: 'test', aal: 'aal2', steppedUpAt: o.steppedUpAt === undefined ? null : o.steppedUpAt?.toISOString() ?? null, membership: { id: s.membershipId, organizationId: o.orgId ?? h.orgId, role, status: 'active', clientId: o.clientId ?? null, email: s.email, displayName: null } },
  } as Ctx);
  const ownerSubject = () => ({ kind: 'membership' as const, membershipId: owner.membershipId });
  const campaign = (over: Record<string, unknown> = {}) => ({ accountId: acctA, name: 'Synthetic N-02 campaign', objective: 'leads', dailyBudgetMinor: 400, idempotencyKey: `synthetic-n02-${Math.random().toString(36).slice(2)}`, budgetMinor: 1000, audience: 'synthetic-audience-1', ...over });
  const request = (installationId: string, method: ConnectorActionMethod, input: Record<string, unknown>, actionClass: 'spend' | 'external_send' | 'deploy' = 'spend', extra: Record<string, unknown> = {}) =>
    authorizeConnectorAction(ownerCtx, { installationId, method, input, actionClass, subject: ownerSubject(), connectorKey: method.startsWith('ads.') ? 'meta_ads' : undefined, ...extra });
  const approve = async (r: { approvalId: string | null; subjectHash: string | null }) => ok(await owner.post(`/api/approvals/${r.approvalId}/decide`, { approve: true, subjectHash: r.subjectHash }), 'approve');
  const authorize = async (installationId: string, method: ConnectorActionMethod, input: Record<string, unknown>, actionClass: 'spend' | 'external_send' | 'deploy' = 'spend') => {
    const r = await request(installationId, method, input, actionClass);
    expect(r.status).toBe('needs_approval');
    await approve(r);
    return issueConnectorAuthorization(ownerCtx, r.authorizationId!);
  };
  const adsFor = async (ctx: Ctx, inst: string) => (await resolveConnector(ctx, inst, 'ads', { connectorKey: 'meta_ads' })).adapter;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    clientA = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client A','synthetic client a') returning id`, [h.orgId])).rows[0].id;
    clientB = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client B','synthetic client b') returning id`, [h.orgId])).rows[0].id;
    clientUser = await h.user('client@synthetic.example', 'client', { clientId: clientA });
    ownerCtx = ctxFor(owner, 'owner');
    await seedConnectorCatalog(ownerCtx);
    moduleCode = 'SYNTH-N02';
    const m = ok(await manager.post('/api/modules', {
      code: moduleCode, name: 'Synthetic N-02 module',
      content: { description: 'Synthetic', requiredConnectors: CONNECTOR_CATALOG.map((d) => d.key), setupChecklist: [{ key: 'connect', title: 'Synthetic connect' }], testScenarios: [{ key: 'happy', description: 'Synthetic' }] },
    }), 'module');
    const sub = ok(await manager.post(`/api/module-versions/${m.versionId}/submit`, {}));
    await approve({ approvalId: sub.approvalId, subjectHash: sub.contentHash });
    const ids = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1`, [h.orgId])).rows.map((r) => r.id);
    instA = ok(await manager.post(`/api/clients/${clientA}/modules`, { moduleVersionId: m.versionId, connectorIds: ids }), 'install A').id;
    instB = ok(await manager.post(`/api/clients/${clientB}/modules`, { moduleVersionId: m.versionId, connectorIds: ids }), 'install B').id;
    [{ id: acctA }] = await (await adsFor(ownerCtx, instA)).listAdAccounts();
  });
  afterAll(async () => { await h?.close(); });

  it('request → owner approval (hash-bound) → one token → the fixture acts only with a consumed valid token', async () => {
    const input = campaign();
    const url = `/api/module-installations/${instA}/connector-actions`;
    const body = { call: { method: 'ads.createPausedCampaign', input }, actionClass: 'spend', connectorKey: 'meta_ads' };
    // Strict zod; clients and staff never.
    expect((await clientUser.post(url, body)).status).toBe(403);
    expect((await staff.post(url, body)).status).toBe(403);
    expect((await manager.post(url, { ...body, extra: 1 })).status).toBe(400);
    expect((await manager.post(url, { ...body, call: { method: 'ads.enableCampaign', input } })).status).toBe(400);
    expect((await manager.post(url, { ...body, call: { method: 'ads.createPausedCampaign', input: { ...input, authorization: {} } } })).status).toBe(400);
    const r = ok(await manager.post(url, body), 'request');
    expect(r).toMatchObject({ status: 'needs_approval', decision: { decision: 'allowed', mode: 'human_delegate' } });
    expect(r.approvalId).toBeTruthy();
    expect(JSON.stringify(r)).not.toMatch(/"token"/);
    // The owner's queue shows what is being approved.
    const queued = ok(await owner.get('/api/approvals')).find((a: any) => a.id === r.approvalId);
    expect(queued).toMatchObject({ kind: 'ad_change', subject_type: 'connector_action_authorization', subject_hash: r.subjectHash });
    expect(queued.recipient_scope).toMatchObject({ client_id: clientA, provider_account: acctA, target: 'synthetic-audience-1', budget_minor: 1000, payload_hash: r.payloadHash });
    // Status: owner/manager only, never a token.
    expect((await clientUser.get(`/api/connector-authorizations/${r.authorizationId}`)).status).toBe(403);
    expect((await staff.get(`/api/connector-authorizations/${r.authorizationId}`)).status).toBe(403);
    expect(ok(await manager.get(`/api/connector-authorizations/${r.authorizationId}`))).toMatchObject({ status: 'awaiting_approval', kind: 'ad_change', approval_status: 'pending', payload: { budget_minor: 1000, provider_account: acctA } });
    // No token before approval.
    await expect(issueConnectorAuthorization(ownerCtx, r.authorizationId)).rejects.toMatchObject({ status: 409, code: 'needs_approval' });
    await approve(r);
    expect(ok(await manager.get(`/api/connector-authorizations/${r.authorizationId}`)).status).toBe('approved');
    const tok = await issueConnectorAuthorization(ctxFor(manager, 'manager'), r.authorizationId);
    await expect(issueConnectorAuthorization(ownerCtx, r.authorizationId)).rejects.toMatchObject({ status: 409, code: 'already_issued' });
    // Only the sha-256 of the token is stored.
    const row = (await h.db.query(`select row_to_json(x)::text j, token_hash from ops.connector_action_authorizations x where id=$1`, [r.authorizationId])).rows[0];
    expect(row.token_hash).toBe(sha256hex(tok.token));
    expect(row.j).not.toContain(tok.token);
    const ads = await adsFor(ownerCtx, instA);
    const c = await ads.createPausedCampaign({ ...input, authorization: tok });
    expect(c).toMatchObject({ status: 'paused', audience: 'synthetic-audience-1' });
    expect(ok(await manager.get(`/api/connector-authorizations/${r.authorizationId}`)).status).toBe('consumed');
    await rejectsWith(ads.createPausedCampaign({ ...input, authorization: tok }), 'not_authorized');
    // The token never reaches the audit log.
    const audits = (await h.db.query(`select action, metadata::text m from ops.audit_events where action like 'connector.%'`)).rows;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['connector.authorize_request', 'connector.action_approve', 'connector.authorize', 'connector.consume']));
    expect(JSON.stringify(audits)).not.toContain(tok.token);
    // No route returns, spends, publishes or applies anything.
    const routes = h.app.printRoutes({ commonPrefix: false });
    expect(routes).not.toMatch(/spend|campaign|dns|schedule-post|ad-account/i);
    expect(h.app.hasRoute({ method: 'GET', url: '/api/connector-authorizations/:id' })).toBe(true);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) expect(h.app.hasRoute({ method: m, url: '/api/connector-authorizations/:id' })).toBe(false);
    expect(routes).not.toMatch(/connector-authorizations\/:id\/|connector-actions\/:/);
  });

  it('the durable token is single-use across two app instances sharing one DB; concurrent consumes give exactly one success', async () => {
    const db2 = createDb(h.cfg.databaseUrl, 5);
    const providers2 = fixtureProviders();
    let app2: FastifyInstance | null = null;
    try {
      app2 = await buildOpsApp({ db: db2, cfg: h.cfg, providers: providers2, idp: h.idp, log: () => undefined });
      const ctx2 = ctxFor(owner, 'owner', { db: db2, providers: providers2 });
      // Issued by instance 1, used by instance 2, refused again on instance 1.
      const in1 = campaign();
      const t1 = await authorize(instA, 'ads.createPausedCampaign', in1);
      expect((await (await adsFor(ctx2, instA)).createPausedCampaign({ ...in1, authorization: t1 })).status).toBe('paused');
      await rejectsWith((await adsFor(ownerCtx, instA)).createPausedCampaign({ ...in1, authorization: t1 }), 'not_authorized');
      const st = await app2.inject({ method: 'GET', url: `/api/connector-authorizations/${t1.decisionId}`, headers: { cookie: owner.cookie } });
      expect(st.json().status).toBe('consumed');
      // Ten concurrent consumes across both instances: exactly one wins.
      const in2 = campaign();
      const t2 = await authorize(instA, 'ads.createPausedCampaign', in2);
      const a1 = await adsFor(ownerCtx, instA);
      const a2 = await adsFor(ctx2, instA);
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => (i % 2 ? a1 : a2).createPausedCampaign({ ...in2, authorization: t2 })));
      expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      for (const x of results.filter((y): y is PromiseRejectedResult => y.status === 'rejected')) expect((x.reason as ConnectorError).code).toBe('not_authorized');
      expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='connector.consume' and metadata->>'decision_id'=$1`, [t2.decisionId])).rows[0].n).toBe(1);
    } finally {
      await app2?.close();
      await db2.end();
    }
  });

  it('the approval binds the hash: a changed budget, audience, account or content is refused and needs a new approval', async () => {
    const ads = await adsFor(ownerCtx, instA);
    const input = campaign();
    const tok = await authorize(instA, 'ads.createPausedCampaign', input);
    await rejectsWith(ads.createPausedCampaign({ ...input, budgetMinor: 900, authorization: tok }), 'not_authorized'); // lower ceiling: still a change
    await rejectsWith(ads.createPausedCampaign({ ...input, budgetMinor: 1001, authorization: tok }), 'not_authorized');
    const e = await rejectsWith(ads.createPausedCampaign({ ...input, audience: 'synthetic-audience-2', authorization: tok }), 'not_authorized');
    expect(e.message).toMatch(/differs from what was approved/);
    await rejectsWith(ads.createPausedCampaign({ ...input, accountId: 'act_000000_other', authorization: tok }), 'not_authorized');
    await rejectsWith(ads.createPausedCampaign({ ...input, dailyBudgetMinor: 999, authorization: tok }), 'not_authorized');
    // Refused attempts did not spend it: the exact approved payload still works.
    expect((await ads.createPausedCampaign({ ...input, authorization: tok })).status).toBe('paused');

    // A changed payload gets a new approval with a different hash.
    const a = await request(instA, 'ads.createPausedCampaign', input);
    const b = await request(instA, 'ads.createPausedCampaign', { ...input, budgetMinor: 2000 });
    expect(b.approvalId).not.toBe(a.approvalId);
    expect(b.payloadHash).not.toBe(a.payloadHash);
    // Approving with another approval's hash is refused.
    expect((await owner.post(`/api/approvals/${a.approvalId}/decide`, { approve: true, subjectHash: b.subjectHash })).body.code).toBe('changed');
    // A row changed after the request is invalidated at decision time.
    await h.db.query(`update ops.connector_action_authorizations set budget_minor=5000 where id=$1`, [a.authorizationId]);
    expect(ok(await owner.post(`/api/approvals/${a.approvalId}/decide`, { approve: true, subjectHash: a.subjectHash }))).toMatchObject({ status: 'invalidated' });
    expect((await h.db.query(`select status from ops.connector_action_authorizations where id=$1`, [a.authorizationId])).rows[0].status).toBe('invalidated');
    await expect(issueConnectorAuthorization(ownerCtx, a.authorizationId!)).rejects.toMatchObject({ status: 409 });
    // A rejected action never gets a token.
    ok(await owner.post(`/api/approvals/${b.approvalId}/decide`, { approve: false, subjectHash: b.subjectHash, reason: 'Synthetic no' }));
    await expect(issueConnectorAuthorization(ownerCtx, b.authorizationId!)).rejects.toMatchObject({ status: 409, code: 'not_approved' });

    // Publish and DNS kinds bind the post text and the diff.
    const social = (await resolveConnector(ownerCtx, instA, 'social')).adapter;
    const [ch] = await social.listChannels();
    const post = { channelId: ch.id, text: 'Synthetic approved text', mode: 'scheduled' as const, scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: 'synthetic-n02-post-1' };
    const pr = await request(instA, 'social.createPost', post, 'external_send');
    expect((await h.db.query(`select kind from ops.approvals where id=$1`, [pr.approvalId])).rows[0].kind).toBe('publish');
    await approve(pr);
    const ptok = await issueConnectorAuthorization(ownerCtx, pr.authorizationId!);
    await rejectsWith(social.createPost({ ...post, text: 'Synthetic edited text', authorization: ptok }), 'not_authorized');
    expect((await social.createPost({ ...post, authorization: ptok })).status).toBe('scheduled');
    const site = (await resolveConnector(ownerCtx, instA, 'site')).adapter;
    const [zone] = await site.listZones();
    const recs = await site.readZoneRecords({ zoneId: zone.id });
    const p1 = await site.proposeDnsChange({ zoneId: zone.id, changes: [{ op: 'update', recordId: recs[0].id, content: '192.0.2.30' }] });
    const p2 = await site.proposeDnsChange({ zoneId: zone.id, changes: [{ op: 'update', recordId: recs[0].id, content: '192.0.2.31' }] });
    const dr = await request(instA, 'site.applyDnsChange', { proposalId: p1.proposalId }, 'deploy');
    expect((await h.db.query(`select kind from ops.approvals where id=$1`, [dr.approvalId])).rows[0].kind).toBe('dns_change');
    expect(ok(await owner.get(`/api/connector-authorizations/${dr.authorizationId}`)).payload.content.diff[0].after.content).toBe('192.0.2.30');
    await approve(dr);
    const dtok = await issueConnectorAuthorization(ownerCtx, dr.authorizationId!);
    await rejectsWith(site.applyDnsChange({ proposalId: p2.proposalId, authorization: dtok }), 'not_authorized');
    expect(await site.applyDnsChange({ proposalId: p1.proposalId, authorization: dtok })).toMatchObject({ applied: false, simulated: true });
  });

  it('an expired approval or token is refused', async () => {
    const later = (ms: number) => () => new Date(Date.now() + ms);
    // Expired before the owner decided: the decision invalidates it.
    const r1 = await request(instA, 'ads.createPausedCampaign', campaign(), 'spend', { approvalTtlMinutes: 5 });
    const ownerLater = ctxFor(owner, 'owner', { now: later(10 * 60_000), steppedUpAt: new Date(Date.now() + 10 * 60_000 - 1000) });
    expect(await decide(ownerLater, r1.approvalId!, true, null, r1.subjectHash!)).toMatchObject({ status: 'invalidated', reason: 'the approval expired before it was decided' });
    await expect(issueConnectorAuthorization(ownerCtx, r1.authorizationId!)).rejects.toMatchObject({ status: 409 });
    // Approved, but expired before the token was issued.
    const r2 = await request(instA, 'ads.createPausedCampaign', campaign(), 'spend', { approvalTtlMinutes: 5 });
    await approve(r2);
    await expect(issueConnectorAuthorization(ctxFor(owner, 'owner', { now: later(10 * 60_000) }), r2.authorizationId!)).rejects.toMatchObject({ status: 409, code: 'expired' });
    expect((await connectorAuthorizationStatus(ownerCtx, r2.authorizationId!)).status).toBe('invalidated');
    // The token never outlives the approval, and an expired token is refused.
    const input = campaign();
    const r3 = await request(instA, 'ads.createPausedCampaign', input, 'spend', { approvalTtlMinutes: 5 });
    await approve(r3);
    const tok = await issueConnectorAuthorization(ownerCtx, r3.authorizationId!);
    expect(new Date(tok.expiresAt).getTime()).toBeLessThanOrEqual(new Date(r3.approvalExpiresAt!).getTime());
    await rejectsWith((await adsFor(ctxFor(owner, 'owner', { now: later(16 * 60_000) }), instA)).createPausedCampaign({ ...input, authorization: tok }), 'not_authorized');
    await h.db.query(`update ops.connector_action_authorizations set expires_at=now() - interval '1 second' where id=$1`, [tok.decisionId]);
    const exp = (await h.db.query(`select expires_at from ops.connector_action_authorizations where id=$1`, [tok.decisionId])).rows[0].expires_at.toISOString();
    await rejectsWith((await adsFor(ownerCtx, instA)).createPausedCampaign({ ...input, authorization: { ...tok, expiresAt: exp } }), 'not_authorized');
    expect((await connectorAuthorizationStatus(ownerCtx, tok.decisionId)).status).toBe('expired');
  });

  it('step-up is required; manager, staff and client cannot approve', async () => {
    const r = await request(instA, 'ads.createPausedCampaign', campaign());
    const stale = ctxFor(owner, 'owner', { steppedUpAt: new Date(Date.now() - 60 * 60_000) });
    await expect(decide(stale, r.approvalId!, true, null, r.subjectHash!)).rejects.toMatchObject({ status: 401, code: 'step_up_required' });
    await expect(decide(ctxFor(owner, 'owner', { steppedUpAt: null }), r.approvalId!, true, null, r.subjectHash!)).rejects.toMatchObject({ status: 401 });
    for (const s of [manager, staff, clientUser]) {
      expect((await s.post(`/api/approvals/${r.approvalId}/decide`, { approve: true, subjectHash: r.subjectHash })).status).toBe(403);
    }
    await expect(decide(ctxFor(manager, 'manager', { steppedUpAt: new Date() }), r.approvalId!, true, null, r.subjectHash!)).rejects.toMatchObject({ status: 403 });
    expect((await connectorAuthorizationStatus(ownerCtx, r.authorizationId!)).status).toBe('awaiting_approval');
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='approval.decide' and outcome='denied'`)).rows[0].n).toBeGreaterThan(0);
  });

  it('a grant policy routes through the gate: over budget is denied; above_threshold opens an approval; spend is recorded on use', async () => {
    const g = ok(await manager.post('/api/execution/grants', {
      subject: { kind: 'membership', membershipId: manager.membershipId }, scopeKind: 'automation_module', scopeCodes: [moduleCode], actionClasses: ['spend'],
      budgetCapMinor: 3000, budgetPeriod: 'month', approvalPolicy: 'above_threshold', approvalThresholdMinor: 100, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }), 'grant');
    await approve({ approvalId: g.approvalId, subjectHash: g.contentHash });
    const mgr = ctxFor(manager, 'manager');
    const over = await authorizeConnectorAction(mgr, { installationId: instA, method: 'ads.createPausedCampaign', input: campaign({ budgetMinor: 5000 }), actionClass: 'spend', connectorKey: 'meta_ads' });
    expect(over).toMatchObject({ status: 'denied', authorizationId: null, approvalId: null });
    const input = campaign({ budgetMinor: 500 });
    const r = await authorizeConnectorAction(mgr, { installationId: instA, method: 'ads.createPausedCampaign', input, actionClass: 'spend', connectorKey: 'meta_ads' });
    expect(r).toMatchObject({ status: 'needs_approval', decision: { decision: 'needs_approval', grantId: g.id } });
    await approve(r);
    const tok = await issueConnectorAuthorization(mgr, r.authorizationId!);
    expect(tok.grantId).toBe(g.id);
    await (await adsFor(mgr, instA)).createPausedCampaign({ ...input, authorization: tok });
    expect((await h.db.query(`select amount_minor::int a from ops.execution_usage where grant_id=$1`, [g.id])).rows).toEqual([{ a: 500 }]);
    // A grant revoked after approval stops issuance.
    const r2 = await authorizeConnectorAction(mgr, { installationId: instA, method: 'ads.createPausedCampaign', input: campaign({ budgetMinor: 600 }), actionClass: 'spend', connectorKey: 'meta_ads' });
    await approve(r2);
    ok(await owner.post(`/api/execution/grants/${g.id}/revoke`, { reason: 'Synthetic revoke' }));
    // Without the grant the manager falls back to role-based access, so it is
    // still gated by the owner approval already given; revoke a delegate's
    // membership instead to see a denial.
    await h.db.query(`update ops.memberships set status='suspended' where id=$1`, [manager.membershipId]);
    try {
      await expect(issueConnectorAuthorization(ownerCtx, r2.authorizationId!)).rejects.toMatchObject({ status: 409, code: 'denied' });
    } finally {
      await h.db.query(`update ops.memberships set status='active' where id=$1`, [manager.membershipId]);
    }
  });

  it('per-client isolation: tokens, statuses and requests stay with their client and organization', async () => {
    const input = campaign();
    const tok = await authorize(instA, 'ads.createPausedCampaign', input);
    // A token for client A cannot act on client B's installation.
    const adsB = await adsFor(ownerCtx, instB);
    await rejectsWith(adsB.createPausedCampaign({ ...input, authorization: tok }), 'not_authorized');
    // ... nor on another connector of the same family.
    await rejectsWith((await resolveConnector(ownerCtx, instA, 'ads', { connectorKey: 'google_ads' })).adapter.createPausedCampaign({ ...input, authorization: tok }), 'not_authorized');
    // Another organization sees nothing.
    const other = await h.user('owner@other.example', 'owner', { orgId: h.org2Id });
    expect((await other.get(`/api/connector-authorizations/${tok.decisionId}`)).status).toBe(404);
    expect((await other.post(`/api/module-installations/${instA}/connector-actions`, { call: { method: 'ads.pauseCampaign', input: { accountId: acctA, campaignId: 'c1', budgetMinor: 0 } }, actionClass: 'spend' })).status).toBe(404);
    expect((await other.get(`/api/module-installations/${instA}/credentials`)).status).toBe(404);
    // The owner's view of B lists only B's authorizations.
    const listB = ok(await owner.get(`/api/module-installations/${instB}/connector-actions`));
    expect(listB.every((x: any) => x.client_id === clientB)).toBe(true);
    expect(listB.some((x: any) => x.id === tok.decisionId)).toBe(false);
  });

  it('per-client credentials are sealed, never returned, audited or logged, and revocable by owner/manager', async () => {
    const SECRET_A = 'synthetic-oauth-refresh-token-client-A-0123456789';
    const SECRET_B = 'synthetic-oauth-refresh-token-client-B-9876543210';
    const logs: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    try {
      await expect(storeInstallationCredential(ctxFor(staff, 'staff'), { installationId: instA, connectorKey: 'meta_ads', secret: SECRET_A, scopes: ['ads_read'] })).rejects.toMatchObject({ status: 403 });
      await expect(storeInstallationCredential(ctxFor(clientUser, 'client', { clientId: clientA }), { installationId: instA, connectorKey: 'meta_ads', secret: SECRET_A, scopes: ['ads_read'] })).rejects.toMatchObject({ status: 403 });
      const a = await storeInstallationCredential(ctxFor(manager, 'manager'), { installationId: instA, connectorKey: 'meta_ads', secret: SECRET_A, scopes: ['ads_read', 'ads_management'], expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
      await storeInstallationCredential(ownerCtx, { installationId: instB, connectorKey: 'meta_ads', secret: SECRET_B, scopes: ['ads_read'] });
      expect(JSON.stringify(a)).not.toContain(SECRET_A);
      // Sealed at rest, bound to the row.
      const rows = (await h.db.query(`select id, sealed_token, row_to_json(x)::text j from ops.installation_credentials x`)).rows;
      expect(rows.every((r) => r.sealed_token.startsWith('v1.'))).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(SECRET_A);
      expect(JSON.stringify(rows)).not.toContain(SECRET_B);
      expect(await openInstallationCredential(ownerCtx, instA, 'meta_ads')).toEqual({ value: SECRET_A, scopes: ['ads_read', 'ads_management'] });
      expect((await openInstallationCredential(ownerCtx, instB, 'meta_ads'))!.value).toBe(SECRET_B);
      // A sealed value copied onto another client's row does not open.
      const rowA = rows.find((r) => r.id === a.id)!;
      await h.db.query(`update ops.installation_credentials set sealed_token=$1 where installation_id=$2 and revoked_at is null`, [rowA.sealed_token, instB]);
      expect(await openInstallationCredential(ownerCtx, instB, 'meta_ads')).toBeNull();
      // Listings carry metadata only.
      expect((await clientUser.get(`/api/module-installations/${instA}/credentials`)).status).toBe(403);
      expect((await staff.get(`/api/module-installations/${instA}/credentials`)).status).toBe(403);
      const list = ok(await manager.get(`/api/module-installations/${instA}/credentials`));
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ connector_key: 'meta_ads', scopes: ['ads_read', 'ads_management'], has_value: true, revoked_at: null });
      expect(Object.keys(list[0])).not.toContain('sealed_token');
      expect(JSON.stringify(list)).not.toContain(SECRET_A);
      // Revoke: owner/manager only, strict body; erases the sealed value.
      const rv = `/api/module-installations/${instA}/credentials/revoke`;
      expect((await clientUser.post(rv, { reason: 'x' })).status).toBe(403);
      expect((await staff.post(rv, { reason: 'x' })).status).toBe(403);
      expect((await manager.post(rv, { reason: 'x', value: SECRET_A })).status).toBe(400);
      const out = ok(await manager.post(rv, { connectorKey: 'meta_ads', reason: 'Synthetic client offboarded' }));
      expect(out.revoked).toEqual([{ id: a.id, connector_key: 'meta_ads' }]);
      expect(JSON.stringify(out)).not.toContain(SECRET_A);
      expect((await manager.post(rv, { reason: 'again' })).status).toBe(409);
      expect((await h.db.query(`select sealed_token, revoked_by from ops.installation_credentials where id=$1`, [a.id])).rows[0]).toEqual({ sealed_token: null, revoked_by: manager.membershipId });
      expect(await openInstallationCredential(ownerCtx, instA, 'meta_ads')).toBeNull();
      expect(ok(await owner.get(`/api/module-installations/${instA}/credentials`))[0]).toMatchObject({ has_value: false });
      await revokeInstallationCredentials(ownerCtx, instB, { reason: 'Synthetic' });
      expect((await listInstallationCredentials(ownerCtx, instB))[0].revoked_at).not.toBeNull();
      // Neither value appears in any audit row or log line.
      const audits = (await h.db.query(`select action, metadata::text m from ops.audit_events where action like 'connector.credential_%'`)).rows;
      expect(audits.map((x) => x.action).sort()).toEqual(['connector.credential_revoke', 'connector.credential_revoke', 'connector.credential_store', 'connector.credential_store']);
      const allAudit = (await h.db.query(`select row_to_json(a)::text j from ops.audit_events a`)).rows.map((x) => x.j).join('\n');
      expect(allAudit).not.toContain(SECRET_A);
      expect(allAudit).not.toContain(SECRET_B);
      expect(logs.join('\n')).not.toContain(SECRET_A);
    } finally {
      console.error = orig;
    }
  });

  it('a practice (is_demo) client: ad_change, publish and dns_change are denied even for the owner, at request and at issue (owner review C)', async () => {
    const demo = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, is_demo) values ($1,'Synthetic Practice Co','synthetic practice co',true) returning id`, [h.orgId])).rows[0].id;
    const mv = (await h.db.query(`select v.id from ops.automation_module_versions v join ops.automation_modules a on a.id=v.module_id where a.organization_id=$1 and a.code=$2 and v.status='approved'`, [h.orgId, moduleCode])).rows[0].id;
    const ids = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1`, [h.orgId])).rows.map((r) => r.id);
    const instP = ok(await manager.post(`/api/clients/${demo}/modules`, { moduleVersionId: mv, connectorIds: ids }), 'install practice').id;
    const before = (await h.db.query(`select count(*)::int n from ops.approvals where kind in ('ad_change','publish','dns_change')`)).rows[0].n;
    const [acct] = await (await adsFor(ownerCtx, instP)).listAdAccounts();
    const ad = await request(instP, 'ads.createPausedCampaign', campaign({ accountId: acct.id }), 'spend');
    const social = (await resolveConnector(ownerCtx, instP, 'social')).adapter;
    const [ch] = await social.listChannels();
    const pub = await request(instP, 'social.createPost', { channelId: ch.id, text: 'Synthetic practice post', mode: 'scheduled', scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: 'synthetic-practice-post' }, 'external_send');
    const site = (await resolveConnector(ownerCtx, instP, 'site')).adapter;
    const [zone] = await site.listZones();
    const recs = await site.readZoneRecords({ zoneId: zone.id });
    const prop = await site.proposeDnsChange({ zoneId: zone.id, changes: [{ op: 'update', recordId: recs[0].id, content: '192.0.2.40' }] });
    const dns = await request(instP, 'site.applyDnsChange', { proposalId: prop.proposalId }, 'deploy');
    for (const r of [ad, pub, dns]) {
      expect(r.status).toBe('denied');
      expect(r.decision.reasons).toContain(PRACTICE_REASON);
      expect(r.approvalId).toBeNull();
    }
    expect((await h.db.query(`select count(*)::int n from ops.approvals where kind in ('ad_change','publish','dns_change')`)).rows[0].n).toBe(before);
    // Issue re-checks the gate with the client: approved while real, refused once the client is a practice client.
    const r = await request(instB, 'ads.createPausedCampaign', campaign({ accountId: (await (await adsFor(ownerCtx, instB)).listAdAccounts())[0].id }), 'spend');
    expect(r.status).toBe('needs_approval');
    await approve(r);
    await h.db.query(`update ops.clients set is_demo=true where id=$1`, [clientB]);
    try {
      await expect(issueConnectorAuthorization(ownerCtx, r.authorizationId!)).rejects.toMatchObject({ status: 409, code: 'denied' });
    } finally {
      await h.db.query(`update ops.clients set is_demo=false where id=$1`, [clientB]);
    }
  });

  it('migration: the kind list holds every kind; 0021 rolls back to the 0019 list and re-applies', async () => {
    const kinds = async () => (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    const all = ['proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan', 'capability', 'import_apply', 'manual_onboarding', 'access_grant',
      'questionnaire_send', 'document_send', 'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run', 'academy_practical'];
    const now = await kinds();
    for (const k of [...all, 'ad_change', 'publish', 'dns_change']) expect(now).toContain(`'${k}'`);
    // Roll back to the migration just below 0021 (0020 once the whole chain is merged), so only 0021 and later go.
    const applied = (await migrationStatus(h.db)).applied.sort();
    const rolled = await rollbackTo(h.db, applied[applied.indexOf('0021_connector_approvals') - 1]);
    expect(rolled).toContain('0021_connector_approvals');
    const back = await kinds();
    for (const k of all) expect(back).toContain(`'${k}'`);
    for (const k of ['ad_change', 'publish', 'dns_change']) expect(back).not.toContain(`'${k}'`);
    expect((await h.db.query(`select to_regclass('ops.connector_action_authorizations') a, to_regclass('ops.installation_credentials') b`)).rows[0]).toEqual({ a: null, b: null });
    expect((await h.db.query(`select count(*)::int n from ops.approvals where kind in ('ad_change','publish','dns_change')`)).rows[0].n).toBe(0);
    expect(await migrate(h.db)).toContain('0021_connector_approvals');
    expect((await h.db.query(`select count(*)::int n from ops.connector_action_authorizations`)).rows[0].n).toBe(0);
    for (const k of ['ad_change', 'publish', 'dns_change']) expect(await kinds()).toContain(`'${k}'`);
  });
});
