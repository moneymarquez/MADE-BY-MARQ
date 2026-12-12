import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// Run 2 WS-B in a real browser on real API data: the War Room on the
// Scaling Map (an @mention that becomes a tracked assignment, the switch
// worked by keyboard, mode and usage), Monitor & Improve in Studio (leads
// and cost per lead from recorded readings and ad spend, health, memory),
// and the AI workspace sheet with War Rooms and team conversations. axe,
// no sideways scroll, phone 390x844 and desktop 1280x800. Skips without a
// built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3212;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-b');

(ready ? describe : describe.skip)('WS-B in a browser: War Room, Monitor & Improve, team conversations', () => {
  let h: Harness;
  let browser: any;
  let owner: Session, manager: Session, staff: Session;
  let projectId: string;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsb-ui.test', 'owner');
    manager = await h.user('manager@wsb-ui.test', 'manager');
    staff = await h.user('staff@wsb-ui.test', 'staff');
    // An activated project (records as the lifecycle writes them).
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Harbor Dental', contactName: 'Jo Park', contactEmail: 'jo@harbor.example', origin: 'cold_call' }));
    const e = p.engagementId as string;
    const one = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, p.clientId, e];
    const pv = await one(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
        values ($1,$2,$3,1,'accepted','usd','[]',100000,'Scope','h1','h1','h1',now(),$4) returning id`, [...base, owner.membershipId]);
    const ag = await one(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, owner.membershipId]);
    const sc = await one(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await one(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    await one(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [e]);
    projectId = ok(await owner.post(`/api/onboarding/profiles/${e}/activate`, { confirm: true })).projectId;
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, staff.membershipId, p.clientId, owner.membershipId]);
    const designAgent = (await h.db.query(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
       select $1, f.id, 'Design Agent', 'active', 'fixture', 1000, $2 from ops.role_folders f where f.organization_id=$1 and f.role_key='design' returning id`, [h.orgId, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.agent_assignments (organization_id, agent_id, project_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, designAgent, projectId, owner.membershipId]);
    const t = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'Brand board','manual',$4) returning id`, [h.orgId, p.clientId, projectId, owner.membershipId])).rows[0].id;
    await h.db.query(`update ops.tasks set status='in_progress' where id=$1`, [t]);
    ok(await manager.post(`/api/war-rooms/${projectId}/messages`, { body: '@Design Agent draft the homepage hero\n- Uses the approved palette', mentions: [{ kind: 'agent', id: designAgent, assign: true }], idempotencyKey: key() }));
    // Growth data: a qualified-leads metric with readings and client ad spend.
    const metric = (await h.db.query(`insert into ops.growth_metrics (organization_id, client_id, dimension, label, unit, baseline_value, baseline_on, target_value, target_on, source, created_by)
        values ($1,$2,'acquisition','Qualified leads per month','leads',10,'2026-06-01',40,'2027-06-01','Client CRM export',$3) returning id`, [h.orgId, p.clientId, owner.membershipId])).rows[0].id;
    for (const [v, on] of [[18, '2026-09-30'], [20, '2026-10-31'], [24, '2026-11-30']] as const) await h.db.query(`insert into ops.growth_readings (organization_id, metric_id, value, measured_on, evidence, recorded_by) values ($1,$2,$3,$4,'CRM export',$5)`, [h.orgId, metric, v, on, owner.membershipId]);
    for (const [amt, on] of [[36000, '2026-10-15'], [48000, '2026-11-15']] as const) await h.db.query(`insert into ops.expenses (organization_id, category, description, amount_minor, incurred_on, allocation, client_id, created_by) values ($1,'advertising','Search ads',$2,$3,'client',$4,$5)`, [h.orgId, amt, on, p.clientId, owner.membershipId]);
    // A team conversation with an unread message for the owner.
    const dm = ok(await staff.post('/api/team-chat/threads', { kind: 'direct', memberIds: [owner.membershipId], idempotencyKey: key() }));
    ok(await staff.post(`/api/team-chat/threads/${dm.id}/messages`, { body: 'The domain is pointed.', idempotencyKey: key() }));
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { for (const c of contexts.values()) await c.close(); await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string, next: string) {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(`${ORIGIN}${next}`);
  }
  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const contexts = new Map<string, any>();
  async function open(email: string, next: string, viewport: { width: number; height: number }) {
    let ctx = contexts.get(email);
    if (!ctx) {
      ctx = await browser.newContext({ bypassCSP: true, viewport });
      const page = await ctx.newPage();
      await page.setViewportSize(viewport);
      await signIn(page, email, next);
      // Kept only once signed in, so one failed sign-in can't break the next test.
      contexts.set(email, ctx);
      return page;
    }
    const page = await ctx.newPage();
    await page.setViewportSize(viewport);
    await page.goto(`${ORIGIN}${next}`);
    return page;
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`War Room on the Scaling Map: events, assignment from an @mention, keyboard switch (${label})`, async () => {
      const page = await open('owner@wsb-ui.test', `/app/scaling-map/project/${projectId}/war-room`, viewport);
      await page.getByRole('heading', { name: 'Coordination' }).waitFor();
      await page.getByText('“Brand board” moved from waiting to in progress.').waitFor();
      await page.getByText('Assignment for Design Agent', { exact: false }).first().waitFor();
      await page.getByRole('heading', { name: 'Open assignments' }).waitFor();
      await page.getByText('draft the homepage hero').first().waitFor();
      await page.getByRole('heading', { name: 'Usage and budget' }).waitFor();
      await noSideways(page);
      await axe(page, `war room ${label}`);
      // Mention a person by keyboard and assign it with the switch (Space).
      await page.getByLabel('Message', { exact: true }).fill(`Check the DNS records ${label}\n- Points at the host`);
      await page.getByLabel('Mention').selectOption({ label: 'staff' });
      await page.getByRole('button', { name: 'Add mention' }).click();
      const sw = page.getByRole('switch', { name: /Assign to @staff as a task/ });
      expect(await sw.getAttribute('aria-checked')).toBe('false');
      await sw.focus();
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      await page.getByRole('button', { name: 'Post' }).click();
      await page.getByText('Posted. 1 assignment(s) created.').waitFor();
      await page.getByText(`Assignment for staff: “Check the DNS records ${label}”`, { exact: false }).waitFor();
      if (label === '1280') {
        await page.getByRole('button', { name: 'Last 7 days' }).click();
        await page.getByText('Assignments created').waitFor();
        await page.getByRole('button', { name: 'Mode and budget' }).click();
        await page.getByRole('button', { name: 'Deep collaboration' }).click();
        await page.getByRole('switch', { name: /Design Agent/ }).waitFor();
        await axe(page, 'war room settings');
      }
      await page.screenshot({ path: join(SHOTS, `war-room-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`Monitor & Improve from recorded data (${label})`, async () => {
      const page = await open('owner@wsb-ui.test', `/app/studio/project/${projectId}/growth`, viewport);
      await page.getByRole('heading', { name: 'Monitor & Improve' }).waitFor();
      await page.getByRole('img', { name: /Qualified leads per month: 2026-09 18, 2026-10 20, 2026-11 24/ }).waitFor();
      await page.getByRole('img', { name: /Cost per lead \(USD\): 2026-10 \$18\.00, 2026-11 \$20\.00/ }).waitFor();
      await page.getByText('Not available').first().waitFor();
      await page.getByRole('heading', { name: 'Scheduled checks' }).waitFor();
      await page.getByText('Accepted proposal').first().waitFor({ state: 'attached' });
      await noSideways(page);
      await axe(page, `growth ${label}`);
      if (label === '1280') {
        await page.getByRole('button', { name: 'Record a review' }).click();
        await page.getByLabel('Current focus').fill('Lead quality from search ads');
        await page.getByRole('button', { name: 'Save review' }).click();
        await page.getByText('Review recorded.').waitFor();
        await page.getByText('Lead quality from search ads').first().waitFor();
      }
      await page.screenshot({ path: join(SHOTS, `growth-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`AI workspace sheet: War Rooms and team conversations (${label})`, async () => {
      const page = await open('owner@wsb-ui.test', '/app', viewport);
      await page.getByRole('button', { name: 'AI workspace' }).click();
      const sheet = page.locator('dialog.ai-sheet');
      await sheet.getByRole('heading', { name: 'War Rooms' }).waitFor();
      await sheet.getByRole('heading', { name: /^Team/ }).waitFor();
      await noSideways(page);
      await axe(page, `ai sheet ${label}`);
      await sheet.getByRole('button', { name: /^staff/ }).click();
      await sheet.getByText('The domain is pointed.').waitFor();
      await sheet.getByLabel('Message', { exact: true }).fill(`Thanks (${label})`);
      await sheet.getByRole('button', { name: 'Send' }).click();
      await sheet.getByText(`Thanks (${label})`).waitFor();
      if (label === '390') await sheet.getByRole('button', { name: 'Back to the workspace' }).click();
      await sheet.getByRole('button', { name: /Harbor Dental/ }).first().click();
      await sheet.getByRole('heading', { name: 'Coordination' }).waitFor();
      await noSideways(page);
      await axe(page, `ai sheet war room ${label}`);
      await page.screenshot({ path: join(SHOTS, `ai-sheet-${label}.png`) });
      await page.close();
    }, 90_000);
  }

  it('staff see the War Room without run or settings controls', async () => {
    const page = await open('staff@wsb-ui.test', `/app/scaling-map/project/${projectId}/war-room`, { width: 1280, height: 800 });
    await page.getByRole('heading', { name: 'Coordination' }).waitFor();
    expect(await page.getByRole('button', { name: 'Mode and budget' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: /^Run / }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Pause agents' }).count()).toBe(0);
    await page.close();
  }, 60_000);
});
