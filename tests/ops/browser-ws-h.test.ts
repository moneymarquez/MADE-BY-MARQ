import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';
import type { Ctx, Role } from '../../server/ops/context';
import { seedConnectorCatalog, storeInstallationCredential } from '../../server/ops/connectors';

// Workstream H screens in a real browser on real API data: Explain, Guided
// and Details on a Task Desk inbox task (tabs and step buttons by keyboard,
// owner authorization Verify that fails, then passes once the credential
// exists); the same guide from a Studio department's task rows; the
// tailored questionnaire and business plan generation on an onboarding
// profile; and registry facts with the verified switch. axe on each, no
// sideways scroll, phone 390x844 and desktop 1280x800. Skips without a
// built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3218;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-h');

(ready ? describe : describe.skip)('H in a browser: guided mode, authorization verify, generation, registry', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  const v: Record<string, any> = {};

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const ctxFor = (s: Session, role: Role): Ctx => ({
    db: h.db, cfg: h.cfg, providers: h.providers, correlationId: 'ws-h-ui', now: () => new Date(),
    principal: { kind: 'user', userId: s.userId, email: s.email, sessionId: 'test', aal: 'aal2', steppedUpAt: null, membership: { id: s.membershipId, organizationId: h.orgId, role, status: 'active', clientId: null, email: s.email, displayName: null } },
  });

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@h-ui.test', 'owner');
    manager = await h.user('manager@h-ui.test', 'manager');
    await owner.stepUp();
    const approve = async (kind: string, subjectId: string) => {
      const a = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === kind && x.subject_id === subjectId);
      ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }));
    };
    // Onboarding profile with discovery notes, a proposal and a hand-written plan v1.
    const lead = ok(await manager.post('/api/leads', { businessName: 'Harbor Bakery', contactName: 'Sam Lee', contactEmail: 'sam@harbor-bakery.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    v.eng = conv.engagementId; v.client = conv.clientId;
    for (const [topic, body] of [['discussed', 'No website yet; most orders come by phone and missed calls hurt.'], ['liked', 'Liked a competitor with big product photos.'], ['goal', 'Wants 20 more catering leads every month.'], ['concern', 'Worried about the cost of ads.']]) {
      ok(await manager.post(`/api/onboarding/profiles/${v.eng}/discovery`, { topic, body }));
    }
    ok(await manager.post('/api/catalog/families', { key: 'h_ui_design', title: 'Design studio' }));
    const web = ok(await manager.post('/api/catalog/items', { code: 'HU-WEB', name: 'Website build', familyKey: 'h_ui_design', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic fixture', priceMinMinor: 100_000, priceMaxMinor: 100_000 } }));
    ok(await manager.post(`/api/catalog/versions/${web.versionId}/submit`, {}));
    await approve('catalog_version', web.versionId);
    ok(await manager.post(`/api/engagements/${v.eng}/proposal-options`, { currency: 'usd', scope: 'A new website', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: web.versionId, quantity: 1 }] }] }));
    ok(await manager.post(`/api/onboarding/profiles/${v.eng}/plan`, { basedOnVersion: 0, sections: { identity: 'A family bakery on the harbor.' }, changeSummary: 'First notes' }));
    // A Task Desk workflow (SEO) with an owner-manual run on a project.
    ok(await manager.post('/api/catalog/families', { key: 'h_ui_seo', title: 'SEO' }));
    ok(await manager.post('/api/catalog/items', { code: 'HU-GSC', name: 'Search Console setup', familyKey: 'h_ui_seo', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: {
      description: 'Connect Search Console and submit the sitemap.', executionModes: ['owner_manual', 'human_delegate', 'ai_agent'],
      manualInstructions: ['Open Google Search Console and add the property', 'Submit the sitemap', 'Record the coverage report'],
      providers: [{ name: 'Google Search Console', docsUrl: 'https://developers.google.com/webmaster-tools', apiAvailability: 'documented', limitations: 'Quota per project', verified: false }],
      completionEvidence: ['Screenshot of the submitted sitemap'], acceptanceCriteria: ['Sitemap shows Success'], timeEstimateMinMinutes: 30, timeEstimateMaxMinutes: 60, costEstimateMinor: 0,
    } }));
    await h.db.query(`update ops.catalog_items set department='SEO' where organization_id=$1 and code='HU-GSC'`, [h.orgId]);
    v.project = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, v.client, v.eng, owner.membershipId])).rows[0].id;
    const run = ok(await owner.post('/api/task-desk/HU-GSC/runs', { mode: 'owner_manual', clientId: v.client, projectId: v.project, idempotencyKey: key() }));
    v.task = run.run.task_id;
    v.title = (await h.db.query(`select title from ops.tasks where id=$1`, [v.task])).rows[0].title;
    // The task waits on an owner authorization for Search Console.
    await seedConnectorCatalog(ctxFor(owner, 'owner'));
    const mod = ok(await manager.post('/api/modules', { code: 'HU-CONN', name: 'Synthetic search module', content: { description: 'Synthetic', requiredConnectors: ['google_search_console'], setupChecklist: [{ key: 'connect', title: 'Connect' }], testScenarios: [{ key: 'happy', description: 'Synthetic' }] } }));
    const sub = ok(await manager.post(`/api/module-versions/${mod.versionId}/submit`, {}));
    ok(await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash }));
    const gsc = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1 and key='google_search_console'`, [h.orgId])).rows[0].id;
    v.inst = ok(await manager.post(`/api/clients/${v.client}/modules`, { moduleVersionId: mod.versionId, connectorIds: [gsc] })).id;
    ok(await manager.post(`/api/tasks/${v.task}/authorizations`, { installationId: v.inst, connectorKey: 'google_search_console' }));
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
      return r.violations.map((x: any) => ({ id: x.id, impact: x.impact, n: x.nodes.length, t: x.nodes.slice(0, 3).map((y: any) => y.target.join(' ')) }));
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
  const panelFits = async (page: any) => {
    const hgt = await page.locator('.tg-panel').first().evaluate((el: any) => el.getBoundingClientRect().height);
    expect(hgt).toBeLessThanOrEqual(242);
  };

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`Task Desk inbox: Explain, Guided and Details by keyboard; Verify an authorization (${label})`, async () => {
      const page = await open('owner@h-ui.test', '/app/taskdesk', viewport);
      await page.locator('summary', { hasText: v.title }).first().click();
      const toggle = page.getByRole('button', { name: `Explain / Guided for ${v.title}` });
      await toggle.focus();
      await page.keyboard.press('Enter');
      expect(await page.getByRole('button', { name: `Hide guide for ${v.title}` }).getAttribute('aria-expanded')).toBe('true');
      const explain = page.getByRole('tab', { name: 'Explain' });
      await explain.waitFor();
      expect(await explain.getAttribute('aria-selected')).toBe('true');
      await page.locator('.tg-panel').getByText('Connect Search Console and submit the sitemap.').waitFor();
      await panelFits(page);
      await noSideways(page);
      await axe(page, `inbox explain ${label}`);
      // Arrow keys move between tabs.
      await explain.focus();
      await page.keyboard.press('ArrowRight');
      const guided = page.getByRole('tab', { name: /^Guided/ });
      expect(await guided.getAttribute('aria-selected')).toBe('true');
      expect(await page.evaluate(() => (globalThis as any).document.activeElement?.getAttribute('role'))).toBe('tab');
      const step1 = page.getByRole('button', { name: 'Step 1 done' });
      const before = await step1.getAttribute('aria-pressed');
      await step1.focus();
      await page.keyboard.press('Space');
      await page.waitForFunction((b: string) => (globalThis as any).document.querySelector('.tg-done')?.getAttribute('aria-pressed') !== b, before);
      await page.locator('.tg-panel').getByText(/steps done \(your progress\)/).waitFor();
      await page.getByRole('link', { name: /Google Search Console documentation/ }).first().waitFor();
      await noSideways(page);
      await axe(page, `inbox guided ${label}`);
      await page.getByRole('tab', { name: /^Guided/ }).focus();
      await page.keyboard.press('ArrowRight');
      const panel = page.locator('.tg-panel');
      await panel.getByText('Owner authorizations').waitFor();
      await panel.getByText('Search Console', { exact: false }).first().waitFor();
      await panel.getByText('Unverified', { exact: false }).or(panel.getByText('(unverified)', { exact: false })).first().waitFor();
      if (label === '390') {
        // No credential yet: the check fails and is shown; the task stays blocked.
        await panel.getByRole('button', { name: 'Verify' }).click();
        await panel.getByText('Check failed').waitFor();
        expect((await h.db.query(`select status from ops.tasks where id=$1`, [v.task])).rows[0].status).toBe('blocked');
      } else {
        await storeInstallationCredential(ctxFor(owner, 'owner'), { installationId: v.inst, connectorKey: 'google_search_console', secret: 'synthetic-refresh-token-not-real', scopes: ['openid'] });
        await panel.getByRole('button', { name: 'Verify' }).click();
        await page.getByText('Verification recorded.').waitFor();
        await page.getByRole('tab', { name: 'Details' }).click();
        await page.locator('.tg-panel').getByText(/this task went to in progress/).waitFor();
        expect((await h.db.query(`select status from ops.tasks where id=$1`, [v.task])).rows[0].status).toBe('in_progress');
        expect(await page.content()).not.toContain('synthetic-refresh-token-not-real');
      }
      await panelFits(page);
      await noSideways(page);
      await axe(page, `inbox details ${label}`);
      await page.screenshot({ path: join(SHOTS, `inbox-guide-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`Studio task rows open the same guide (${label})`, async () => {
      const page = await open('owner@h-ui.test', `/app/studio/project/${v.project}/seo`, viewport);
      const btn = page.getByRole('button', { name: `Explain / Guided for ${v.title}` });
      await btn.waitFor();
      await btn.focus();
      await page.keyboard.press('Enter');
      expect(await btn.getAttribute('aria-expanded')).toBe('true');
      await page.getByRole('tablist', { name: `Guide for ${v.title}` }).waitFor();
      await page.getByRole('tab', { name: /^Guided/ }).click();
      await page.getByRole('button', { name: 'Step 2 done' }).waitFor();
      await panelFits(page);
      await noSideways(page);
      await axe(page, `studio guide ${label}`);
      await page.screenshot({ path: join(SHOTS, `studio-guide-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`onboarding: tailored questionnaire and business plan from records (${label})`, async () => {
      const page = await open('manager@h-ui.test', `/app/onboarding/${v.eng}`, viewport);
      await page.getByRole('button', { name: /^(Generate tailored questionnaire|Regenerate from records)$/ }).click();
      await page.getByText(/Draft version \d+ made with \d+ questions|existing draft stands/).waitFor();
      await page.getByText('Made by the rule-based generator (no agent).', { exact: false }).waitFor();
      await page.getByRole('button', { name: 'Show questions and where they came from' }).click();
      const list = page.getByRole('list', { name: 'Tailored questions and their sources' });
      await list.getByText('Discovery note', { exact: false }).first().waitFor();
      await page.getByRole('button', { name: 'Publish this draft' }).waitFor();
      await page.getByRole('button', { name: /^(Fill empty sections from records|Generate from records)$/ }).click();
      await page.getByText(/drafted from \d+ record|nothing changed/).waitFor();
      await page.getByRole('heading', { name: 'Objectives and success measures' }).waitFor();
      await page.getByText('Not recorded', { exact: false }).first().waitFor();
      // The hand-written identity is kept.
      expect(await page.getByLabel('Identity', { exact: false }).first().inputValue()).toContain('A family bakery on the harbor.');
      await page.getByRole('heading', { name: 'Compare versions' }).waitFor();
      await page.getByRole('button', { name: 'Compare' }).click();
      await page.getByText(/section\(s\) changed/).waitFor();
      expect(await page.getByRole('button', { name: /^Approve version/ }).count()).toBe(0); // manager: owner approves
      await noSideways(page);
      await axe(page, `onboarding manager ${label}`);
      await page.screenshot({ path: join(SHOTS, `onboarding-${label}.png`), fullPage: true });
      await page.close();
      const op = await open('owner@h-ui.test', `/app/onboarding/${v.eng}`, viewport);
      await op.getByRole('button', { name: /^Approve version \d+$/ }).waitFor();
      await noSideways(op);
      await axe(op, `onboarding owner ${label}`);
      await op.close();
    }, 90_000);

    it(`registry facts with a source and the verified switch (${label})`, async () => {
      const page = await open('manager@h-ui.test', '/app/taskdesk/integrations', viewport);
      await page.getByRole('link', { name: /Google Search Console/ }).first().click();
      await page.getByRole('heading', { name: /Integration: google search console/i }).waitFor();
      await page.getByText('Conditional until verified').first().waitFor();
      await noSideways(page);
      await axe(page, `registry list ${label}`);
      if (label === '1280') {
        await page.getByRole('button', { name: 'Add Rate limits and quotas' }).click();
        await page.getByLabel('Rate limits and quotas', { exact: true }).fill('1,200 queries per minute per project');
        await page.getByLabel('Official source (https)').fill('https://developers.google.com/webmaster-tools/limits');
        const sw = page.getByRole('switch', { name: 'I checked this against the official source today' });
        expect(await sw.getAttribute('aria-checked')).toBe('false');
        await sw.focus();
        await page.keyboard.press('Space');
        expect(await sw.getAttribute('aria-checked')).toBe('true');
        await axe(page, `registry form ${label}`);
        await page.getByRole('button', { name: 'Save' }).click();
        await page.getByText(/^Verified /).first().waitFor();
        await page.getByText('1 of 8 core facts verified', { exact: false }).waitFor();
      }
      await page.screenshot({ path: join(SHOTS, `registry-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);
  }
});
