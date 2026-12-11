import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// W2 screens in a real browser on real API data (a test organization whose
// records are created through the API, nothing invented in the UI):
// Onboarding list and profile (seven stages), Studio, the client project
// page (title/support spacing correction), a department dashboard (no
// metric-box grid), the four Scaling Map views and an owner takeover. axe
// on each, no sideways scroll, phone 390x844 and desktop 1280x800. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3202;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.STUDIO_SHOTS ?? join(process.cwd(), 'test-results', 'studio');

(ready ? describe : describe.skip)('Onboarding and Studio in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let fresh: string;
  let projectId: string;
  let takeoverId: string;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@studio-ui.test', 'owner');
    manager = await h.user('manager@studio-ui.test', 'manager');
    // A new profile (only the first stage done).
    fresh = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Brightside Wellness', contactName: 'Sam Lee', contactEmail: 'sam@brightside.example', origin: 'scratch' })).engagementId;
    ok(await owner.post(`/api/onboarding/profiles/${fresh}/discovery`, { topic: 'liked', body: 'Liked calm, earthy colors and simple booking.' }));
    // A profile that passed every gate, activated by the owner.
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Summit Roofing', contactName: 'Alex Kim', contactEmail: 'alex@summit.example', origin: 'cold_call' }));
    const q = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, p.clientId, p.engagementId];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,'accepted','usd','[]',100000,'Complete business revamp','h1','h1','h1',now(),$4) returning id`, [...base, owner.membershipId]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, owner.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding', title='Complete business revamp' where id=$1`, [p.engagementId]);
    projectId = ok(await owner.post(`/api/onboarding/profiles/${p.engagementId}/activate`, { confirm: true })).projectId;
    const mk = async (title: string, department: string | null, dependsOn: string[] = []) => {
      const id = ok(await manager.post(`/api/projects/${projectId}/tasks`, { title, dependsOn, description: `Steps for ${title.toLowerCase()}.` })).id as string;
      if (department) ok(await manager.post(`/api/studio/tasks/${id}/department`, { department }));
      return id;
    };
    const move = async (id: string, status: string) => {
      const v = (await h.db.query(`select version from ops.tasks where id=$1`, [id])).rows[0].version;
      ok(await manager.post(`/api/tasks/${id}/move`, { status, expectedVersion: v }));
    };
    const brand = await mk('Brand identity approved', 'design');
    await mk('Website homepage designed', 'design', [brand]);
    const ads = await mk('Approve advertising creatives', 'marketing');
    const audit = await mk('Review technical audit', 'seo');
    const domain = await mk('Connect client domain', 'backend');
    await mk('Missed-call text back', 'automation');
    await move(brand, 'done');
    await move(ads, 'in_review');
    await move(audit, 'in_review');
    await move(domain, 'blocked');
    takeoverId = ok(await owner.post(`/api/studio/tasks/${audit}/takeover`, { reason: 'The client asked for mobile speed first.' })).takeoverId;
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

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
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const go = async (page: any, path: string, heading: string) => {
    await page.goto(`${ORIGIN}${path}`);
    await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
  };
  /** Title and supporting text never share a line: support starts at least 8px below the title. */
  const spacingOk = async (page: any, scope: string) => {
    const gaps = await page.$$eval(`${scope} .ws-row-text`, (els: any[]) => els.map((e) => {
      const t = e.querySelector('.ws-row-title'); const s = e.querySelector('.ws-row-support');
      if (!t || !s) return null;
      return Math.round(s.getBoundingClientRect().top - t.getBoundingClientRect().bottom);
    }).filter((x: number | null) => x !== null));
    expect(gaps.length).toBeGreaterThan(0);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(7);
  };

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`onboarding list and profile (${label})`, async () => {
      const page = await (await browser.newContext({ bypassCSP: true, viewport })).newPage();
      await signIn(page, 'owner@studio-ui.test', '/app/onboarding');
      await page.getByRole('heading', { name: 'Profiles' }).waitFor();
      const stages = page.getByRole('list', { name: 'Brightside Wellness onboarding stages' });
      expect(await stages.locator('li').allTextContents()).toEqual([
        'Client profile created (done)', 'Discovery chat (done)', 'Questionnaire completed (next)', 'Business plan & mockups (not started)', 'Proposal (not started)', 'Contract & payment (not started)', 'Activate project (not started)',
      ]);
      await noSideways(page);
      await axe(page, `onboarding list ${label}`);
      await page.screenshot({ path: join(SHOTS, `onboarding-list-${label}.png`), fullPage: true });

      await page.getByRole('link', { name: /Brightside Wellness/ }).click();
      await page.getByRole('heading', { name: 'The next workflow' }).waitFor();
      expect(await page.locator('.ws-steps li.next .ws-row-title').textContent()).toBe('Questionnaire completed');
      expect(await page.locator('.ws-steps li.done').count()).toBe(2);
      await page.getByText('Proposal readiness').first().waitFor();
      await spacingOk(page, '.ws-steps');
      await noSideways(page);
      await axe(page, `onboarding profile ${label}`);
      await page.screenshot({ path: join(SHOTS, `onboarding-profile-${label}.png`), fullPage: true });

      if (label === '390') {
        // Create profile from scratch: lands on the new profile, nothing activated.
        await page.goto(`${ORIGIN}/app/onboarding`);
        await page.getByRole('button', { name: 'Create profile' }).click();
        await page.getByLabel('From scratch').check();
        await page.getByLabel('Business name').fill('Harbor Dental');
        await axe(page, 'create profile dialog');
        await page.getByRole('dialog').getByRole('button', { name: 'Create profile' }).click();
        await page.getByRole('heading', { name: 'Harbor Dental' }).waitFor();
        expect((await h.db.query(`select count(*)::int n from ops.projects p join ops.clients c on c.id=p.client_id where c.name='Harbor Dental'`)).rows[0].n).toBe(0);
      }
      await page.close();
    }, 90_000);

    it(`studio, client project page and department dashboard (${label})`, async () => {
      const page = await (await browser.newContext({ bypassCSP: true, viewport })).newPage();
      await signIn(page, 'owner@studio-ui.test', '/app/studio');
      await page.getByRole('heading', { name: 'Projects' }).waitFor();
      await page.getByText('Summit Roofing').first().waitFor();
      await noSideways(page);
      await axe(page, `studio ${label}`);
      await page.screenshot({ path: join(SHOTS, `studio-${label}.png`), fullPage: true });

      await go(page, `/app/studio/project/${projectId}`, 'Summit Roofing');
      expect(await page.locator('.ws-sub').first().textContent()).toBe('Complete business revamp');
      // The corrected header: title and supporting text on separate lines.
      const [t, s] = await Promise.all([page.locator('.ws-title').boundingBox(), page.locator('.ws-sub').first().boundingBox()]);
      expect(s.y - (t.y + t.height)).toBeGreaterThanOrEqual(7);
      await page.getByRole('heading', { name: 'Needs your attention' }).waitFor();
      await spacingOk(page, '[aria-labelledby="cp-att"]');
      const att = await page.locator('[aria-labelledby="cp-att"] .ws-row-title').allTextContents();
      expect(att).toEqual(expect.arrayContaining(['Approve advertising creatives', 'Review technical audit', 'Connect client domain']));
      expect(await page.locator('.ws-big strong').first().textContent()).toBe('17%'); // 1 of 6 done
      const ws = await page.locator('[aria-labelledby="cp-ws"] .ws-row-title').allTextContents();
      expect(ws).toEqual(['Client profile', 'Scaling Map', 'Design', 'Marketing', 'SEO', 'Backend', 'Automation', 'Task Desk', 'Deliverables', 'Client communication', 'Performance']);
      const design = page.getByRole('article').filter({ hasText: 'Design' }).filter({ hasText: 'Completed' });
      await design.getByText('Brand identity approved').waitFor();
      await design.getByText('Website homepage designed').waitFor();
      if (label === '1280') {
        // Desktop is multi-column: the summary and the workspace sit side by side.
        const [a, b] = await Promise.all([page.locator('[aria-label="Project summary"]').boundingBox(), page.locator('[aria-labelledby="cp-ws"]').boundingBox()]);
        expect(Math.abs(a.y - b.y)).toBeLessThan(60);
        expect(b.x).toBeGreaterThan(a.x + a.width - 1);
      }
      await noSideways(page);
      await axe(page, `client project ${label}`);
      await page.screenshot({ path: join(SHOTS, `project-${label}.png`), fullPage: true });

      // Every workspace row opens a real screen.
      for (const [name, heading] of [['Performance', 'Monitor & Improve'], ['SEO', 'SEO'], ['Client profile', 'The next workflow']] as const) {
        await go(page, `/app/studio/project/${projectId}`, 'Summit Roofing');
        await page.locator('[aria-labelledby="cp-ws"]').getByRole('link', { name: new RegExp(`^${name}`) }).click();
        await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
        await axe(page, `workspace → ${name} ${label}`);
      }

      await go(page, '/app/studio/seo', 'SEO');
      await page.getByRole('heading', { name: 'Department activity' }).waitFor();
      expect(await page.locator('.ws-seg').count()).toBe(1);
      expect(await page.locator('.mbm-metric, .metric, .stat-card').count()).toBe(0);
      await page.getByRole('heading', { name: 'Live production' }).waitFor();
      const prod = page.locator('[aria-labelledby="dd-prod"]');
      await prod.getByRole('button', { name: 'Done', exact: true }).click();
      await page.getByText('No jobs match this filter.').waitFor();
      await prod.getByRole('button', { name: 'All', exact: true }).click();
      await page.locator('[aria-labelledby="dd-prod"]').getByText('Review technical audit').waitFor();
      await noSideways(page);
      await axe(page, `seo dashboard ${label}`);
      await page.screenshot({ path: join(SHOTS, `seo-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`scaling map views and takeover (${label})`, async () => {
      const page = await (await browser.newContext({ bypassCSP: true, viewport })).newPage();
      await signIn(page, 'owner@studio-ui.test', `/app/scaling-map/project/${projectId}`);
      await page.getByRole('heading', { name: 'Objectives and success measures' }).waitFor();
      await axe(page, `map roadmap ${label}`);
      for (const [view, heading] of [['live', null], ['dependencies', 'Graph'], ['war-room', 'Coordination']] as const) {
        await page.getByRole('navigation', { name: 'Scaling Map views' }).getByRole('link').nth(['roadmap', 'live', 'dependencies', 'war-room'].indexOf(view)).click();
        await page.waitForURL(`${ORIGIN}/app/scaling-map/project/${projectId}/${view}`);
        if (heading) await page.getByRole('heading', { name: heading }).waitFor();
        else await page.getByText('Ordered by how much other work').waitFor();
        await noSideways(page);
        await axe(page, `map ${view} ${label}`);
        await page.screenshot({ path: join(SHOTS, `map-${view}-${label}.png`), fullPage: true });
      }
      await page.getByText('Project activated by the owner.', { exact: false }).waitFor();
      await page.getByText('The owner took over “Review technical audit”', { exact: false }).waitFor();

      await go(page, `/app/studio/takeover/${takeoverId}`, 'Review technical audit');
      await page.getByText('The client asked for mobile speed first.').waitFor();
      await noSideways(page);
      await axe(page, `takeover ${label}`);
      await page.screenshot({ path: join(SHOTS, `takeover-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }
});
