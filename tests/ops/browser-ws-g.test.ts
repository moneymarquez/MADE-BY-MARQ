import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { seoFixtureWorld } from '../../server/ops/studio-tools/seo/providers';
import { businessDay, harness, TEST_DB, type Harness, type Session } from './harness';

// Run 2 WS G: SEO Studio tools in a real browser on real API data. The
// global SEO dashboard and every client tab (Overview, Audits, Keywords,
// Local SEO, Pages, Competitors, Performance) at 390x844 and 1280x800, axe
// (wcag2a/aa/21aa), no sideways scroll, and keyboard use of the new
// controls. Test sites only (.example). Skips without a built dist-ops,
// Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3217;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-g');
const B = '/api/studio-tools/seo';
const HOST = 'www.summit-roofing.example';

(ready ? describe : describe.skip)('WS G in a browser: SEO Studio tools', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let staff: Session;
  let projectId: string;
  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsg-ui.test', 'owner');
    staff = await h.user('staff@wsg-ui.test', 'staff');
    const lead = ok(await owner.post('/api/leads', { businessName: 'Summit Roofing', contactName: 'Alex Kim', contactEmail: 'alex@summit.example' }));
    const conv = ok(await owner.post(`/api/leads/${lead.id}/convert`, {}));
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Summit launch',$4) returning id`, [h.orgId, conv.clientId, conv.engagementId, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, conv.clientId, staff.membershipId, owner.membershipId]);
    const site = ok(await owner.post(`${B}/projects/${projectId}/sites`, { role: 'client', url: `https://${HOST}`, name: 'Summit Roofing website' })).id;
    ok(await owner.post(`${B}/sites/${site}/audits`, { strategy: 'mobile' }));
    seedOf(h).patch(HOST, '/services', { metaDescription: 'Roof repairs, replacements and inspections across the valley, with written quotes and a ten-year workmanship warranty.' });
    ok(await owner.post(`${B}/sites/${site}/audits`, { strategy: 'mobile' }));
    ok(await owner.post(`${B}/projects/${projectId}/keywords`, { keyword: 'roof repair', intent: 'local', location: 'Testville', targetUrl: `https://${HOST}/services` }));
    ok(await owner.post(`${B}/projects/${projectId}/keywords/check`, { geoLocations: ['Downtown'] }));
    ok(await owner.put(`${B}/projects/${projectId}/profile`, { businessName: 'Summit Roofing', address: '9 Ridge Road, Testville', phone: '555-010-3000', primaryCategory: 'Roofing contractor', categories: [], source: 'Client intake form', expectedVersion: 0 }));
    ok(await owner.post(`${B}/projects/${projectId}/listings`, { platform: 'Google Business Profile', name: 'Summit Roofing', address: '9 Ridge Rd, Testville', phone: '(555) 010-3000', categories: ['Roofing contractor'], photosCount: 8, reviewsCount: 12, rating: 4.8, source: 'Owner checked the profile', observedOn: businessDay() }));
    ok(await owner.post(`${B}/projects/${projectId}/sites`, { role: 'competitor', url: 'https://www.peak-roofs.example', name: 'Peak Roofs' }));
    ok(await owner.post(`${B}/projects/${projectId}/monitors`, { siteId: site, kind: 'performance', cadenceHours: 24 }));
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { for (const c of contexts.values()) await c.close(); await browser?.close(); await h?.close(); });
  const seedOf = (x: Harness) => seoFixtureWorld(x.providers);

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
  const noSideways = async (page: any, where: string) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; }), `sideways scroll on ${where}`).toBeLessThanOrEqual(0);
  const tab = (page: any, name: string) => page.getByRole('group', { name: 'SEO tools section' }).getByRole('button', { name, exact: true });

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`global SEO dashboard (${label})`, async () => {
      const page = await open('owner@wsg-ui.test', '/app/studio/seo', viewport);
      await page.getByRole('heading', { name: 'Search results work' }).waitFor();
      await page.getByText('resolved, 1 in the last 30 days', { exact: false }).waitFor();
      await page.getByRole('heading', { name: 'Client SEO progress' }).waitFor();
      await page.getByText(/Technical score \d+ \(was \d+\)/).first().waitFor();
      await page.getByRole('heading', { name: 'Measurement providers' }).waitFor();
      // Keyboard: the severity filter.
      const high = page.getByRole('group', { name: 'Filter by severity' }).getByRole('button', { name: 'High' });
      await high.focus();
      await page.keyboard.press('Enter');
      expect(await high.getAttribute('aria-pressed')).toBe('true');
      await noSideways(page, `dashboard ${label}`);
      await axe(page, `dashboard ${label}`);
      await page.screenshot({ path: join(SHOTS, `dashboard-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`client SEO: overview, audits with evidence, keyboard (${label})`, async () => {
      const page = await open('owner@wsg-ui.test', `/app/studio/project/${projectId}/seo`, viewport);
      await page.getByRole('heading', { name: 'SEO tools' }).waitFor();
      await page.getByRole('heading', { name: 'Technical score' }).waitFor();
      await page.getByText(/previous comparable audit \d+/).waitFor();
      // The monitor switch works from the keyboard.
      const sw = page.getByRole('switch').first();
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      await noSideways(page, `overview ${label}`);
      await axe(page, `overview ${label}`);
      if (label === '1280') {
        await sw.focus();
        await page.keyboard.press('Space');
        await page.getByText('Monitor off.').waitFor();
        await expect.poll(() => page.getByRole('switch').first().getAttribute('aria-checked')).toBe('false');
        await page.getByRole('switch').first().focus();
        await page.keyboard.press('Space');
        await page.getByText('Monitor on.').waitFor();
        await expect.poll(() => page.getByRole('switch').first().getAttribute('aria-checked')).toBe('true');
      }
      await page.screenshot({ path: join(SHOTS, `overview-${label}.png`), fullPage: true });
      const audits = tab(page, 'Audits');
      await audits.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: 'Audit history' }).waitFor();
      const issue = page.getByText('Page is in the sitemap but blocked from indexing (noindex)');
      await issue.click();
      await page.getByText('Threshold').first().waitFor();
      await page.getByText('indexable (page is listed in the sitemap)').waitFor();
      await page.getByRole('heading', { name: 'Manual steps' }).first().waitFor();
      await page.getByRole('button', { name: /^Resolved 1$/ }).waitFor();
      await noSideways(page, `audits ${label}`);
      await axe(page, `audits ${label}`);
      if (label === '1280') {
        await page.getByRole('button', { name: 'Create task' }).first().click();
        await page.getByRole('dialog').getByRole('button', { name: 'Create task' }).click();
        await page.getByText('Task created.').waitFor();
        await page.getByText('Delegated: SEO fix', { exact: false }).first().waitFor();
        await page.getByRole('button', { name: `Run mobile audit of ${HOST}` }).click();
        await page.getByText(/Audit done: score \d+/).waitFor();
      }
      await page.screenshot({ path: join(SHOTS, `audits-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`client SEO: keywords, local, pages, competitors, performance (${label})`, async () => {
      const page = await open('owner@wsg-ui.test', `/app/studio/project/${projectId}/seo#keywords`, viewport);
      await page.getByRole('heading', { name: 'Track a keyword' }).waitFor();
      await page.getByText('Test provider (fixture)', { exact: false }).first().waitFor();
      await page.getByText(/Downtown: (Position \d+|Not in the first 30)/).waitFor();
      await noSideways(page, `keywords ${label}`);
      await axe(page, `keywords ${label}`);

      await tab(page, 'Local SEO').click();
      await page.getByRole('heading', { name: 'Business Profile and listings checklist' }).waitFor();
      await page.getByText('All 1 listing(s) match.').waitFor();
      await page.getByText('12 review(s), average 4.8', { exact: false }).waitFor();
      await noSideways(page, `local ${label}`);
      await axe(page, `local ${label}`);

      await tab(page, 'Pages').click();
      await page.getByRole('heading', { name: 'Pages in search results' }).waitFor();
      await page.getByText('Title: 4 characters (outside 30–60)').waitFor();
      if (label === '1280') {
        await page.getByRole('button', { name: `Draft a new title and description for ${HOST}/`, exact: true }).click();
        await page.getByLabel('Title', { exact: true }).fill('Summit Roofing | Roof repair and replacement in Testville');
        await page.getByText(/^Title: \d+ characters \(within 30–60\)$/).first().waitFor();
        await page.getByRole('button', { name: 'Save draft' }).click();
        await page.getByText('Draft saved.', { exact: false }).waitFor();
        await page.getByRole('button', { name: 'Submit for approval' }).click();
        await page.getByText('Waiting for approval', { exact: false }).waitFor();
        await page.getByRole('button', { name: 'Approve' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
        await page.getByText('Approved: apply it in the site editor', { exact: false }).waitFor();
      }
      await noSideways(page, `pages ${label}`);
      await axe(page, `pages ${label}`);
      await page.screenshot({ path: join(SHOTS, `pages-${label}.png`), fullPage: true });

      await tab(page, 'Competitors').click();
      await page.getByRole('heading', { name: 'Gaps' }).waitFor();
      await page.getByText('Peak Roofs').first().waitFor();
      await noSideways(page, `competitors ${label}`);
      await axe(page, `competitors ${label}`);

      await tab(page, 'Performance').click();
      await page.getByText('Not available — connect Search Console', { exact: false }).first().waitFor();
      await page.getByText('Not available — no inquiries recorded', { exact: false }).waitFor();
      await noSideways(page, `performance ${label}`);
      await axe(page, `performance ${label}`);
      await page.screenshot({ path: join(SHOTS, `performance-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }

  it('staff see the tools without owner-only controls', async () => {
    const page = await open('staff@wsg-ui.test', `/app/studio/project/${projectId}/seo`, { width: 390, height: 844 });
    await tab(page, 'Audits').click();
    await page.getByRole('heading', { name: 'Audit history' }).waitFor();
    await page.getByText('Page has no main heading (H1)').first().click();
    await page.locator('details[open]').getByText('The owner or a manager can delegate this as a task.').waitFor();
    expect(await page.getByRole('button', { name: 'Create task' }).count()).toBe(0);
    await tab(page, 'Overview').click();
    await page.getByRole('heading', { name: 'Monitoring' }).waitFor();
    expect(await page.getByRole('switch').count()).toBe(0);
    await axe(page, 'staff audits');
    await page.close();
  }, 90_000);
});
