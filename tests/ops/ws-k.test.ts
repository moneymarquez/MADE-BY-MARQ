import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { seoFixtureWorld } from '../../server/ops/studio-tools/seo/providers';
import { runScheduledSeoMonitors } from '../../server/ops/studio-tools/seo/monitors';
import { purgeExpiredReceptionistTranscripts } from '../../server/ops/studio-tools/automation/service';
import { periodicJobs, runPeriodicJobs } from '../../server/ops/worker';

// Run 2 WS K: work that runs on the worker's schedule, without a person.
// SEO monitors (fixture provider only: every measured site is a reserved
// .example host; the real-looking host must be "not allowed"), receptionist
// transcript retention, and the periodic tick surviving a failing job.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const B = '/api/studio-tools/seo';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describeDb('WS K: scheduled work', () => {
  let h: Harness;
  let owner: Session, manager: Session, owner2: Session;
  let p1: { projectId: string; clientId: string }, pReal: { projectId: string; clientId: string }, p2: { projectId: string; clientId: string };
  let site1: string, siteReal: string, site2: string;
  const HOST1 = 'www.alpha-dental.example';
  const HOST2 = 'www.beta-bakery.example';
  let t0: number;

  async function makeProject(who: Session, orgId: string, name: string) {
    const lead = ok(await who.post('/api/leads', { businessName: name, contactEmail: `${name.replace(/\W/g, '').toLowerCase()}@lead.example` }), 'lead');
    const conv = ok(await who.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    const p = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [orgId, conv.clientId, conv.engagementId, `${name} launch`, who.membershipId])).rows[0].id;
    return { projectId: p as string, clientId: conv.clientId as string };
  }

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@k.test', 'owner');
    manager = await h.user('manager@k.test', 'manager');
    owner2 = await h.user('owner@other-k.test', 'owner', { orgId: h.org2Id });
    p1 = await makeProject(manager, h.orgId, 'Alpha Dental');
    pReal = await makeProject(manager, h.orgId, 'Real Roofing K');
    p2 = await makeProject(owner2, h.org2Id, 'Beta Bakery');
    site1 = ok(await manager.post(`${B}/projects/${p1.projectId}/sites`, { role: 'client', url: `https://${HOST1}/`, name: 'Alpha site' }), 'site1').id;
    siteReal = ok(await manager.post(`${B}/projects/${pReal.projectId}/sites`, { role: 'client', url: 'https://www.realroofing-k.com/', name: 'Real site' }), 'siteReal').id;
    site2 = ok(await owner2.post(`${B}/projects/${p2.projectId}/sites`, { role: 'client', url: `https://${HOST2}/`, name: 'Beta site' }), 'site2').id;
    ok(await manager.post(`${B}/projects/${p1.projectId}/keywords`, { keyword: 'emergency dentist', intent: 'local' }), 'kw');
    t0 = Date.now();
    ok(await manager.post(`${B}/projects/${p1.projectId}/monitors`, { siteId: site1, kind: 'performance', cadenceHours: 24 }));
    ok(await manager.post(`${B}/projects/${p1.projectId}/monitors`, { siteId: site1, kind: 'rank', cadenceHours: 168 }));
    ok(await manager.post(`${B}/projects/${pReal.projectId}/monitors`, { siteId: siteReal, kind: 'broken_links', cadenceHours: 24 }));
    ok(await owner2.post(`${B}/projects/${p2.projectId}/monitors`, { siteId: site2, kind: 'broken_links', cadenceHours: 24 }));
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('schedule: runs the due monitors of both organizations with no member, as the system, without crossing data', async () => {
    const world = seoFixtureWorld(h.providers);
    const before = world.audits.length;
    const r = await runScheduledSeoMonitors(h.db, h.cfg, h.providers, new Date(t0 + 60_000));
    expect(r).toMatchObject({ organizations: 2, ran: 4, skipped: [], errors: [] });
    // The fixture measured the two test hosts only; the real host was not called.
    expect(world.audits.slice(before).sort()).toEqual([HOST1, HOST2]);

    const runs = (await h.db.query(`select r.organization_id, mo.organization_id as monitor_org, mo.kind, mo.site_id, r.outcome, r.started_by, r.trigger, a.organization_id as audit_org, a.site_id as audit_site, a.started_by as audit_started_by
        from ops.seo_monitor_runs r join ops.seo_monitors mo on mo.id=r.monitor_id left join ops.seo_audit_runs a on a.id=r.audit_run_id`)).rows;
    expect(runs).toHaveLength(4);
    for (const x of runs) {
      expect(x).toMatchObject({ started_by: null, trigger: 'schedule' });
      expect(x.organization_id).toBe(x.monitor_org);
      if (x.audit_org) { expect(x.audit_org).toBe(x.organization_id); expect(x.audit_site).toBe(x.site_id); expect(x.audit_started_by).toBeNull(); }
    }
    expect(runs.filter((x) => x.organization_id === h.org2Id).map((x) => x.site_id)).toEqual([site2]);
    expect(runs.find((x) => x.site_id === siteReal)).toMatchObject({ outcome: 'not_allowed' });
    expect(runs.find((x) => x.site_id === site2)).toMatchObject({ outcome: 'ran' });
    expect(runs.find((x) => x.kind === 'rank')).toMatchObject({ outcome: 'ran' });
    // Rank observation recorded by no one, as a provider measurement in org 1.
    const obs = (await h.db.query(`select organization_id, recorded_by, source_kind, provider_mode from ops.seo_observations`)).rows;
    expect(obs).toEqual([{ organization_id: h.orgId, recorded_by: null, source_kind: 'provider', provider_mode: 'fixture' }]);
    // Issues and attention stay in the organization of their site.
    const cross = (await h.db.query(`select count(*)::int n from ops.seo_issues i join ops.seo_sites s on s.id=i.site_id where i.organization_id <> s.organization_id`)).rows[0].n;
    expect(cross).toBe(0);
    expect((await h.db.query(`select count(*)::int n from ops.seo_issues where organization_id=$1`, [h.org2Id])).rows[0].n).toBeGreaterThan(0);
    // Audited as the system, in each organization.
    const ev = (await h.db.query(`select organization_id, actor_kind, actor_id, metadata from ops.audit_events where action='seo.monitor_run'`)).rows;
    expect(ev).toHaveLength(4);
    expect(ev.every((e) => e.actor_kind === 'system' && e.actor_id === null && e.metadata.trigger === 'schedule')).toBe(true);
    expect(ev.filter((e) => e.organization_id === h.org2Id)).toHaveLength(1);
    const sched = (await h.db.query(`select organization_id, metadata from ops.audit_events where action='seo.monitor_schedule' order by organization_id`)).rows;
    expect(sched.map((e) => e.metadata.ran).sort()).toEqual([1, 3]);
    // Each organization's screen shows only its own runs.
    const o2 = ok(await owner2.get(`${B}/projects/${p2.projectId}/overview`));
    expect(JSON.stringify(o2)).not.toContain(HOST1);
    expect((await owner2.get(`${B}/projects/${p1.projectId}/overview`)).status).toBe(404);
  });

  it('schedule: skipped when nothing is due; daily monitors come back after a day, weekly ones do not; concurrent workers never double a slot', async () => {
    const again = await runScheduledSeoMonitors(h.db, h.cfg, h.providers, new Date(t0 + 2 * 60_000));
    expect(again).toMatchObject({ ran: 0, errors: [] });
    expect((await h.db.query(`select count(*)::int n from ops.seo_monitor_runs`)).rows[0].n).toBe(4);
    // No audit event for an empty scheduled run.
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='seo.monitor_schedule'`)).rows[0].n).toBe(2);
    // A day later, two workers at once: the three daily monitors run exactly once.
    const at = new Date(t0 + DAY + 2 * 60_000);
    const [a, b] = await Promise.all([runScheduledSeoMonitors(h.db, h.cfg, h.providers, at), runScheduledSeoMonitors(h.db, h.cfg, h.providers, at)]);
    expect(a.ran + b.ran).toBe(3);
    expect([...a.errors, ...b.errors]).toEqual([]);
    const kinds = (await h.db.query(`select mo.kind, count(*)::int n from ops.seo_monitor_runs r join ops.seo_monitors mo on mo.id=r.monitor_id group by mo.kind order by mo.kind`)).rows;
    expect(kinds).toEqual([{ kind: 'broken_links', n: 4 }, { kind: 'performance', n: 2 }, { kind: 'rank', n: 1 }]);
    // A disabled monitor is never run by the schedule.
    await h.db.query(`update ops.seo_monitors set enabled=false where organization_id=$1`, [h.org2Id]);
    const later = await runScheduledSeoMonitors(h.db, h.cfg, h.providers, new Date(t0 + 2 * DAY + 3 * 60_000));
    expect(later.ran).toBe(2);
    expect((await h.db.query(`select count(*)::int n from ops.seo_monitor_runs where organization_id=$1`, [h.org2Id])).rows[0].n).toBe(2);
  });

  it('schedule constraints: a scheduled run has no member; a manual run must have one', async () => {
    const mo = (await h.db.query(`select id from ops.seo_monitors where organization_id=$1 limit 1`, [h.orgId])).rows[0].id;
    await expect(h.db.query(`insert into ops.seo_monitor_runs (organization_id, monitor_id, slot, outcome, started_by, trigger) values ($1,$2,now(),'ran',null,'manual')`, [h.orgId, mo])).rejects.toThrow(/started_by_trigger/);
    await expect(h.db.query(`insert into ops.seo_monitor_runs (organization_id, monitor_id, slot, outcome, started_by, trigger) values ($1,$2,now(),'ran',$3,'schedule')`, [h.orgId, mo, manager.membershipId])).rejects.toThrow(/started_by_trigger/);
    await expect(h.db.query(`insert into ops.seo_audit_runs (organization_id, client_id, project_id, site_id, provider, method_key, strategy, status, trigger, idempotency_key, started_by) values ($1,$2,$3,$4,'none','x','mobile','not_measured','manual','k-null',null)`,
      [h.orgId, p1.clientId, p1.projectId, site1])).rejects.toThrow(/started_by_required/);
    // The manual button still records the member.
    const r = ok(await manager.post(`${B}/monitors/${mo}/run`, {}));
    expect(r.outcome).not.toBe('already_ran');
    const row = (await h.db.query(`select started_by, trigger from ops.seo_monitor_runs where monitor_id=$1 order by created_at desc limit 1`, [mo])).rows[0];
    expect(row).toEqual({ started_by: manager.membershipId, trigger: 'manual' });
  });

  it('receptionist retention: clears only expired kept transcripts, per organization, idempotent and audited as the system', async () => {
    const recCfg = (days: number) => JSON.stringify({ recording: { enabled: true, disclosureText: 'This call may be recorded.', retentionDays: days } });
    const c1 = (await h.db.query(`insert into ops.receptionist_configs (organization_id, client_id, project_id, config, updated_by) values ($1,$2,$3,$4,$5) returning id`, [h.orgId, p1.clientId, p1.projectId, recCfg(30), owner.membershipId])).rows[0].id;
    const c2 = (await h.db.query(`insert into ops.receptionist_configs (organization_id, client_id, project_id, config, updated_by) values ($1,$2,$3,$4,$5) returning id`, [h.org2Id, p2.clientId, p2.projectId, recCfg(7), owner2.membershipId])).rows[0].id;
    const now = new Date();
    const add = async (org: string, cfg: string, by: string, ageDays: number, transcript: unknown[] | null) => (await h.db.query(
      `insert into ops.receptionist_tests (organization_id, config_id, config_version, transcript, outcome, created_by, created_at) values ($1,$2,1,$3,'{}',$4,$5) returning id`,
      [org, cfg, transcript ? JSON.stringify(transcript) : null, by, new Date(now.getTime() - ageDays * DAY)])).rows[0].id as string;
    const turn = [{ role: 'agent', text: 'Hello' }];
    const old1 = await add(h.orgId, c1, owner.membershipId, 31, turn);   // past 30 days: cleared
    const fresh1 = await add(h.orgId, c1, owner.membershipId, 10, turn); // within 30 days: kept
    const old2 = await add(h.org2Id, c2, owner2.membershipId, 10, turn); // past 7 days: cleared
    const fresh2 = await add(h.org2Id, c2, owner2.membershipId, 2, turn); // kept
    const never = await add(h.orgId, c1, owner.membershipId, 60, null);  // nothing to clear

    const r = await purgeExpiredReceptionistTranscripts(h.db, now);
    expect(r).toEqual({ organizations: 2, cleared: 2 });
    const kept = Object.fromEntries((await h.db.query(`select id, transcript is not null as kept from ops.receptionist_tests`)).rows.map((x) => [x.id, x.kept]));
    expect(kept).toEqual({ [old1]: false, [fresh1]: true, [old2]: false, [fresh2]: true, [never]: false });
    const ev = (await h.db.query(`select organization_id, actor_kind, subject_id, metadata from ops.audit_events where action='receptionist.transcript_purge' order by organization_id`)).rows;
    expect(ev).toHaveLength(2);
    expect(ev.every((e) => e.actor_kind === 'system' && e.metadata.cleared === 1)).toBe(true);
    expect(Object.fromEntries(ev.map((e) => [e.organization_id, e.subject_id]))).toEqual({ [h.orgId]: p1.projectId, [h.org2Id]: p2.projectId });
    expect(JSON.stringify(ev)).not.toContain('Hello');
    // Idempotent: nothing more to clear, nothing more audited.
    expect(await purgeExpiredReceptionistTranscripts(h.db, now)).toEqual({ organizations: 2, cleared: 0 });
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='receptionist.transcript_purge'`)).rows[0].n).toBe(2);
  });

  it('periodic tick: a failing job is logged without data and the other jobs still run', async () => {
    const logs: Record<string, unknown>[] = [];
    const ran: string[] = [];
    const jobs = [
      { name: 'first', run: async () => { ran.push('first'); } },
      { name: 'boom', run: async () => { throw new Error('exploded'); } },
      ...periodicJobs(h.db, h.cfg, h.providers).filter((j) => j.name === 'seo.monitors' || j.name === 'receptionist.retention')
        .map((j) => ({ name: j.name, run: async (now: Date) => { const r = await j.run(now); ran.push(j.name); return r; } })),
    ];
    const before = (await h.db.query(`select count(*)::int n from ops.seo_monitor_runs where trigger='schedule'`)).rows[0].n;
    const r = await runPeriodicJobs(jobs, new Date(t0 + 3 * DAY + 4 * 60_000), (m) => logs.push(m));
    expect(r.failed).toEqual(['boom']);
    expect(ran).toEqual(['first', 'seo.monitors', 'receptionist.retention']);
    expect(logs).toEqual([{ level: 'error', msg: 'periodic job failed', job: 'boom', error: 'exploded' }]);
    expect((await h.db.query(`select count(*)::int n from ops.seo_monitor_runs where trigger='schedule'`)).rows[0].n).toBeGreaterThan(before);
    // The worker's list includes both new jobs after the existing ones.
    expect(periodicJobs(h.db, h.cfg, h.providers).map((j) => j.name)).toEqual(['calendar.periodic', 'billing.reconciliation', 'growth.checks', 'lie.autopilot', 'growth.orchestrate', 'voice.retention', 'marketing.monitor', 'seo.monitors', 'receptionist.retention']);
  });
});
