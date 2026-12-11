import { many, one, tx } from './db';
import type { Queryable } from './db';
import type { Ctx } from './context';
import { requireRole } from './authz';
import { audit } from './audit';
import { conflict, denied, notFound } from './errors';
import { moveTaskIn, projectScope } from './delivery';
import { checkConnector } from './connectors';
import { connectorDefinition } from './connectors/catalog';

// Tasks blocked on an owner authorization (master brief §9, MB-9.5).
//
//   require  an owner or manager marks a task as needing a connector
//            authorization on the client's installation (for example Search
//            Console access). One open authorization per installation and
//            connector is shared by every task that needs it; each task is
//            linked and moved to "blocked" (its prior status is kept).
//   complete the owner completes the authorization through the existing
//            credential flow (connectors/credentials.ts: sealed, per
//            installation, never returned or logged). Nothing here reads or
//            stores a credential value.
//   verify   checks that an active, unexpired credential with the required
//            scopes exists (metadata only) and runs the connector's own
//            check (checkConnector: the fixture in tests and by default).
//            Each attempt is recorded (pass/fail per check, no values) and
//            audited. On a pass every linked task is unblocked: it resumes
//            to "in progress" ONLY when it has a workflow run that was
//            authorized to run (status in progress, no active takeover) and
//            no prerequisite is open; otherwise it returns to "to do".
//            Tasks still waiting on another authorization stay blocked.

type AuthRow = { id: string; organization_id: string; client_id: string; installation_id: string; connector_key: string; required_scopes: string[]; status: string; checks: unknown[]; version: number; verified_at: Date | null };

export async function authorizationsForTask(q: Queryable, orgId: string, taskId: string) {
  return many<{ id: string; connector_key: string; connector_name: string | null; installation_id: string; required_scopes: string[]; status: string; checks: unknown[]; verified_at: Date | null; blocked_from: string; resumed_at: Date | null; resumed_to: string | null }>(q,
    `select a.id, a.connector_key, a.installation_id, a.required_scopes, a.status, a.checks, a.verified_at, l.blocked_from, l.resumed_at, l.resumed_to, null::text as connector_name
       from ops.task_authorization_links l join ops.task_authorizations a on a.id=l.authorization_id and a.organization_id=l.organization_id
      where l.organization_id=$1 and l.task_id=$2 order by l.created_at`, [orgId, taskId]).then((rows) => rows.map((r) => ({ ...r, connector_name: connectorDefinition(r.connector_key)?.displayName ?? r.connector_key })));
}

/** Owner or manager: the task needs this authorization before it can go on. */
export async function requireAuthorization(ctx: Ctx, taskId: string, i: { installationId: string; connectorKey: string; requiredScopes?: string[] }) {
  return tx(ctx.db, async (c) => {
    const t = await one<{ id: string; project_id: string; client_id: string; status: string; version: number; organization_id: string }>(c, `select id, project_id, client_id, status, version, organization_id from ops.tasks where id=$1 for update`, [taskId]);
    if (!t) throw notFound('task');
    const { m } = await projectScope(c, ctx, t.project_id);
    if (m.role !== 'owner' && m.role !== 'manager') throw denied('Only an owner or manager sets an authorization requirement.');
    if (t.status === 'done' || t.status === 'cancelled') throw conflict('bad_state', `This task is ${t.status}.`);
    const inst = await one<{ id: string; client_id: string }>(c, `select id, client_id from ops.client_module_installations where id=$1 and organization_id=$2`, [i.installationId, m.organizationId]);
    if (!inst) throw notFound('installation');
    if (inst.client_id !== t.client_id) throw conflict('client_mismatch', 'That installation belongs to a different company than this task.');
    const bound = await one(c, `select 1 from ops.installation_connectors ic join ops.integration_connectors k on k.id=ic.connector_id and k.organization_id=ic.organization_id
       where ic.organization_id=$1 and ic.installation_id=$2 and k.key=$3`, [m.organizationId, inst.id, i.connectorKey]);
    if (!bound) throw notFound(`${i.connectorKey} connector on this installation`);
    const scopes = [...new Set(i.requiredScopes ?? [])].sort();
    let a = await one<AuthRow>(c, `select * from ops.task_authorizations where organization_id=$1 and installation_id=$2 and connector_key=$3 and status in ('waiting','failed') for update`, [m.organizationId, inst.id, i.connectorKey]);
    if (!a) {
      a = (await one<AuthRow>(c, `insert into ops.task_authorizations (organization_id, client_id, installation_id, connector_key, required_scopes, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
        [m.organizationId, inst.client_id, inst.id, i.connectorKey, scopes, m.id]))!;
    } else if (scopes.some((s) => !a!.required_scopes.includes(s))) {
      a = (await one<AuthRow>(c, `update ops.task_authorizations set required_scopes=$2, version=version+1, updated_at=now() where id=$1 returning *`, [a.id, [...new Set([...a.required_scopes, ...scopes])].sort()]))!;
    }
    const linked = await one(c, `select 1 from ops.task_authorization_links where organization_id=$1 and authorization_id=$2 and task_id=$3`, [m.organizationId, a.id, taskId]);
    if (linked) return { authorizationId: a.id, status: a.status, linked: false };
    await c.query(`insert into ops.task_authorization_links (organization_id, authorization_id, task_id, blocked_from, created_by) values ($1,$2,$3,$4,$5)`, [m.organizationId, a.id, taskId, t.status, m.id]);
    if (t.status !== 'blocked') await moveTaskIn(c, ctx, taskId, 'blocked', t.version);
    await audit(c, ctx, { action: 'task_authorization.require', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', scope: { client_id: t.client_id, project_id: t.project_id },
      metadata: { authorization_id: a.id, connector: i.connectorKey, installation_id: inst.id, scopes, blocked_from: t.status } });
    return { authorizationId: a.id, status: a.status, linked: true };
  });
}

/** Owner or manager: run the verification, record it and, on a pass,
 *  unblock and resume the linked tasks that may run. */
export async function verifyAuthorization(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const a0 = await one<AuthRow>(ctx.db, `select * from ops.task_authorizations where id=$1 and organization_id=$2`, [id, m.organizationId]);
  if (!a0) throw notFound('authorization');
  if (a0.status === 'cancelled') throw conflict('bad_state', 'This authorization requirement was cancelled.');
  if (a0.status === 'verified') return { id, status: 'verified', passed: true, replayed: true, resumed: [] };
  // 1. Credential metadata only: active, unexpired, with the scopes. Never the value.
  const cred = await one<{ scopes: string[]; token_expires_at: Date | null; has_value: boolean }>(ctx.db,
    `select scopes, token_expires_at, (sealed_token is not null) as has_value from ops.installation_credentials
      where organization_id=$1 and installation_id=$2 and connector_key=$3 and revoked_at is null order by created_at desc limit 1`, [m.organizationId, a0.installation_id, a0.connector_key]);
  const now = ctx.now();
  const missingScopes = cred ? a0.required_scopes.filter((s) => !cred.scopes.includes(s)) : a0.required_scopes;
  const checks: Array<{ key: string; passed: boolean; detail: string }> = [];
  if (!cred || !cred.has_value) checks.push({ key: 'credential', passed: false, detail: 'No active authorization is stored for this connector on this installation yet. The owner completes it first.' });
  else if (cred.token_expires_at && new Date(cred.token_expires_at).getTime() <= now.getTime()) checks.push({ key: 'credential', passed: false, detail: 'The stored authorization has expired. The owner authorizes again.' });
  else if (missingScopes.length) checks.push({ key: 'credential', passed: false, detail: `The authorization lacks the required scope(s): ${missingScopes.join(', ')}.` });
  else checks.push({ key: 'credential', passed: true, detail: `An active authorization is stored${a0.required_scopes.length ? ` with ${a0.required_scopes.join(', ')}` : ''}${cred.token_expires_at ? `, valid until ${new Date(cred.token_expires_at).toISOString().slice(0, 16)}Z` : ''}.` });
  // 2. The connector's own check (fixture unless the connector is live).
  let families: Array<{ family: string; mode: string; passed: boolean }> = [];
  if (checks[0]!.passed) {
    const r = await checkConnector(ctx, a0.installation_id, a0.connector_key);
    families = r.families.map((f) => ({ family: f.family, mode: f.mode, passed: f.passed }));
    checks.push({ key: 'connector_check', passed: r.passed, detail: r.passed ? `Connection check passed (${[...new Set(families.map((f) => f.mode))].join(', ')}).` : `Connection check failed: ${r.families.filter((f) => !f.passed).map((f) => `${f.family} ${'error' in f && f.error ? f.error.code : ''}`).join(', ')}.` });
  }
  const passed = checks.every((x) => x.passed);
  const attempt = { at: now.toISOString(), by: m.id, passed, checks, families };
  return tx(ctx.db, async (c) => {
    const a = (await one<AuthRow>(c, `select * from ops.task_authorizations where id=$1 for update`, [id]))!;
    if (a.status === 'verified') return { id, status: 'verified', passed: true, replayed: true, resumed: [] };
    if (a.version !== a0.version) throw conflict('stale', 'This authorization changed while it was being verified. Verify again.');
    await c.query(`update ops.task_authorizations set status=$2, checks = checks || $3::jsonb, verified_at=case when $4 then now() end, verified_by=case when $4 then $5::uuid end, version=version+1, updated_at=now() where id=$1`,
      [id, passed ? 'verified' : 'failed', JSON.stringify([attempt]), passed, m.id]);
    await audit(c, ctx, { action: 'task_authorization.verify', subjectType: 'task_authorization', subjectId: id, outcome: passed ? 'succeeded' : 'denied', scope: { client_id: a.client_id },
      metadata: { connector: a.connector_key, installation_id: a.installation_id, passed, checks: checks.map((x) => `${x.key}:${x.passed ? 'pass' : 'fail'}`).join(',') } });
    const resumed: Array<{ taskId: string; to: string | null; reason: string }> = [];
    if (!passed) return { id, status: 'failed', passed, checks, replayed: false, resumed };
    const links = await many<{ id: string; task_id: string; blocked_from: string }>(c, `select id, task_id, blocked_from from ops.task_authorization_links where organization_id=$1 and authorization_id=$2 and resumed_at is null order by created_at`, [m.organizationId, id]);
    for (const l of links) {
      const t = (await one<{ id: string; status: string; version: number; project_id: string }>(c, `select id, status, version, project_id from ops.tasks where id=$1 for update`, [l.task_id]))!;
      // Evidence on the task: what was checked, never a value.
      await c.query(`update ops.tasks set evidence = evidence || $2::jsonb, version=version+1, updated_at=now() where id=$1`,
        [t.id, JSON.stringify([{ label: 'Authorization verified', ref: `${a.connector_key}: ${checks.map((x) => x.detail).join(' ')}`.slice(0, 500) }])]);
      t.version += 1;
      let to: string | null = null;
      let reason: string;
      const others = await one<{ n: number }>(c, `select count(*)::int n from ops.task_authorization_links k join ops.task_authorizations x on x.id=k.authorization_id
        where k.organization_id=$1 and k.task_id=$2 and x.id<>$3 and x.status <> 'verified' and x.status <> 'cancelled'`, [m.organizationId, t.id, id]);
      if (t.status !== 'blocked') reason = `The task is ${t.status}; nothing to resume.`;
      else if (others!.n > 0) reason = `Still waiting on ${others!.n} other authorization(s).`;
      else {
        const prereq = await one(c, `select 1 from ops.task_dependencies d join ops.tasks x on x.id=d.depends_on_task_id where d.task_id=$1 and x.status <> 'done' limit 1`, [t.id]);
        const run = await one(c, `select 1 from ops.workflow_runs r where r.organization_id=$1 and r.task_id=$2 and r.status='in_progress'
            and not exists (select 1 from ops.job_takeovers k where k.task_id=r.task_id and k.status='active') limit 1`, [m.organizationId, t.id]);
        if (run && !prereq) { to = 'in_progress'; reason = 'Resumed: its workflow run was authorized to run.'; }
        else { to = 'todo'; reason = prereq ? 'Unblocked; it still waits for its prerequisite tasks.' : 'Unblocked; no authorized run, so a person starts it (or the owner approves its run).'; }
        await moveTaskIn(c, ctx, t.id, to, t.version);
      }
      await c.query(`update ops.task_authorization_links set resumed_at=now(), resumed_to=$2 where id=$1`, [l.id, to]);
      await audit(c, ctx, { action: 'task_authorization.resume', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', scope: { project_id: t.project_id }, metadata: { authorization_id: id, to, reason } });
      resumed.push({ taskId: t.id, to, reason });
    }
    return { id, status: 'verified', passed, checks, replayed: false, resumed };
  });
}

/** The owner's steps for an authorization: from the connector catalog. */
export function authorizationSteps(connectorKey: string) {
  const d = connectorDefinition(connectorKey);
  if (!d) return { name: connectorKey, steps: ['Complete the authorization for this connector on the client installation.'], manual: null, links: [] as Array<{ label: string; url: string }> };
  return {
    name: d.displayName,
    steps: [d.accountSetup, `Authorize Made by Marq's access for this client (${d.authModel.summary}) The credential is sealed on the installation; it never appears in tasks, chat or logs.`, 'Then press Verify: the connection is checked and the waiting tasks resume.'],
    manual: d.manualAlternative,
    links: [...(d.websiteUrl ? [{ label: `Open ${d.displayName}`, url: d.websiteUrl }] : []), ...d.docsUrls.map((u, i) => ({ label: `${d.displayName} documentation${d.docsUrls.length > 1 ? ` ${i + 1}` : ''}`, url: u }))],
  };
}
