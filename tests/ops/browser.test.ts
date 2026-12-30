import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { bootstrapOwner } from '../../server/ops/team';
import { createStaticHandler } from '../../server/static';
import { harness, TEST_DB, type Harness } from './harness';

// A04 (and C04 portal): the built UI in a real browser at three viewport
// classes, with axe accessibility checks. Needs TEST_DATABASE_URL, a built
// dist-ops (npm run build:ops) and Playwright. Skips cleanly otherwise.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3197;
const ORIGIN = `http://localhost:${PORT}`;
// Playwright is optional (not a project dependency), so its types are not
// available to tsc; these aliases cover what this file uses.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
type Locator = any;
type PW = { chromium: { launch(): Promise<Browser> } };
const pw: PW | null = (() => {
  try {
    return createRequire(import.meta.url)('playwright') as PW;
  } catch {
    return null;
  }
})();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';

const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1366, height: 900 },
] as const;

(ready ? describe : describe.skip)('ops UI in a browser', () => {
  let h: Harness;
  let browser: Browser;
  let clientId: string;
  let qToken: string;

  beforeAll(async () => {
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    for (const [email, role] of [['owner@ui.test', 'owner'], ['staff@ui.test', 'staff']] as const) await h.user(email, role);
    const owner = await h.user('owner2@ui.test', 'owner');
    clientId = (await owner.post('/api/clients', { name: 'Portal Bakery' })).body.id;
    await h.user('client@ui.test', 'client', { clientId });
    // (Contexts use bypassCSP only so the test can inject axe; the CSP itself
    // is asserted in the questionnaire test.)
    // A questionnaire link for the public form.
    const lead = (await owner.post('/api/leads', { businessName: 'Form Co', contactEmail: 'f@form.example', contactName: 'Fay' })).body;
    const conv = (await owner.post(`/api/leads/${lead.id}/convert`, {})).body;
    const v = (await h.db.query(`select version from ops.engagements where id=$1`, [conv.engagementId])).rows[0].version;
    await owner.post(`/api/engagements/${conv.engagementId}/transition`, { to: 'questionnaire', expectedVersion: v, idempotencyKey: 'ui-k-000001' });
    qToken = (await owner.post(`/api/engagements/${conv.engagementId}/questionnaire-links`, { contactId: conv.contactId })).body.url.split('#/q/')[1];
    browser = await pw!.chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await h?.close();
  });

  async function signIn(page: Page, email: string, path = '/') {
    await page.goto(ORIGIN + path);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    if (path === '/') await page.waitForURL(`${ORIGIN}/app/overview`);
  }

  const shown = (l: Locator) => l.first().waitFor({ state: 'visible', timeout: 5000 });

  async function axe(page: Page, where: string) {
    await page.addScriptTag({ content: AXE });
    // Runs in the browser page (DOM globals are not in this file's lib).
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await (g.axe as { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: unknown[] }> }> }> }).run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, at: String(v.nodes[0]?.target?.[0] ?? '') }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }

  // Interface v3: owners see Home, Sales, Clients, Management, Workforce;
  // reps (staff) see Today, Power Hour, Follow-ups, My pipeline, Training.
  const TAB_NAMES = ['Home', 'Sales', 'Clients', 'Management', 'Workforce'];
  const STAFF_TABS = ['Today', 'Power Hour', 'Follow-ups', 'My pipeline', 'Training'];
  const OWNER_PAGES = ['Today', 'Approvals & inbox', 'Calendar',
    'Power Hour', 'Follow-ups', 'Pipeline', 'Lead pool', 'Approve new leads', 'Find leads', 'Cold email', 'Website inquiries', 'Scorecard', 'Pitches',
    'Client profiles', 'Projects', 'Studio', 'Task Desk',
    'Growth plans', 'Billing & pricing', 'Analytics', 'Integrations', 'Social & content', 'Paid ads', 'Referrals',
    'People', 'AI workforce', 'Agent settings', 'Academy', 'Recruiting'];
  const STAFF_PAGES = ['Today', 'Approvals & inbox', 'Calendar',
    'Power Hour', 'Lead pool', 'Approve new leads', 'Find leads', 'Cold email', 'Website inquiries', 'Pitches',
    'Follow-ups', 'My pipeline', 'Scorecard', 'Client profiles', 'Projects', 'Studio', 'Task Desk', 'Academy', 'People'];
  const drawerOpen = (page: Page) => page.locator('dialog.mbm-drawer[open]');
  async function openMenu(page: Page) {
    if (await drawerOpen(page).count()) return;
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    const side = page.getByRole('button', { name: 'Show sidebar' });
    if (await menu.isVisible()) await menu.click();
    else if (await side.isVisible()) await side.click();
  }
  /** Tab names: the ☰ menu's groups on the phone layout, the rail's tabs on desktop. */
  async function navNames(page: Page) {
    await openMenu(page);
    if (await drawerOpen(page).count()) return drawerOpen(page).locator('summary').allInnerTexts();
    return page.locator('#mbm-side .mbm-rail-tabs .mbm-tab').allInnerTexts();
  }
  /** Every page the ☰ menu lists, open groups or not. */
  async function pageNames(page: Page) {
    await openMenu(page);
    return drawerOpen(page).getByRole('navigation', { name: 'Sections' }).locator('a').evaluateAll((els: any[]) => els.map((e) => (e.textContent || '').trim()));
  }
  /** Opens a page through the menu: ☰ group then link on the phone, rail tab then its page on desktop. */
  async function goTo(page: Page, tab: string, name: string) {
    await openMenu(page);
    const d = drawerOpen(page);
    if (await d.count()) {
      const g = d.locator('details', { has: page.locator('summary', { hasText: tab }) });
      if (!(await g.evaluate((e: any) => e.open))) await g.locator('summary').click();
      await g.getByRole('link', { name, exact: true }).click();
      return;
    }
    const rail = page.locator('#mbm-side .mbm-rail-tabs');
    await rail.getByRole('link', { name: tab, exact: true }).click();
    await rail.getByRole('link', { name, exact: true }).click();
  }

  for (const vp of VIEWPORTS) {
    it(`owner sees every section, each accessible (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'owner@ui.test');
      await expect.poll(() => navNames(page)).toEqual(TAB_NAMES);
      if (vp.name !== 'desktop') expect(await pageNames(page)).toEqual(OWNER_PAGES);
      for (const s of ['overview', 'overview/inbox', 'overview/calendar', 'outreach/pipeline', 'outreach/leads', 'onboarding', 'studio', 'projects', 'scaling-map', 'taskdesk', 'billing', 'team', 'analytics']) {
        await page.goto(`${ORIGIN}/app/${s}`);
        await page.locator('main [role=status]').first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
        await page.waitForLoadState('networkidle');
        expect(await page.locator('main .state.failure').count()).toBe(0);
        await axe(page, `${s} (${vp.name})`);
      }
      await page.screenshot({ path: join(process.cwd(), 'test-results', `ops-owner-${vp.name}.png`), fullPage: true }).catch(() => {});
      await ctx.close();
    }, 60_000);

    it(`staff nav omits Billing and Analytics and a direct link is denied (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'staff@ui.test');
      await expect.poll(() => navNames(page)).toEqual(STAFF_TABS);
      if (vp.name !== 'desktop') expect(await pageNames(page)).toEqual(STAFF_PAGES);
      for (const s of ['analytics', 'billing']) {
        await page.goto(`${ORIGIN}/app/${s}`);
        await shown(page.getByText('You don’t have access to this'));
        await axe(page, `staff denied ${s} (${vp.name})`);
      }
      await ctx.close();
    }, 60_000);
  }

  it('Scaling Map: a manager sees phases, bottlenecks and the list view, and opens a company map (phone and desktop)', async () => {
    // A new manager: the owner's sign-ins in this file are near the rate limit.
    const email = `map-mgr-${randomUUID().slice(0, 8)}@ui.test`;
    await h.user(email, 'manager');
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, email);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${ORIGIN}/app/scaling-map`);
      await shown(page.getByRole('heading', { name: 'Scaling Map', level: 1 }));
      await shown(page.getByRole('heading', { name: /Attract/, level: 3 }));
      // The questionnaire-stage company from beforeAll, with the lifecycle's own blocker text.
      await shown(page.getByText('No submitted questionnaire yet', { exact: false }));
      await shown(page.getByRole('heading', { name: 'Integrations not live' }));
      await shown(page.getByText('planned', { exact: true }));
      expect(await page.locator('main .state.failure').count()).toBe(0);
      await axe(page, `scaling map (${vp.name})`);
      const toggle = page.getByRole('button', { name: 'List view' });
      await toggle.click();
      expect(await toggle.getAttribute('aria-pressed')).toBe('true');
      await shown(page.getByRole('columnheader', { name: 'Open engagements' }));
      expect(await page.locator('.phases').count()).toBe(0);
      await axe(page, `scaling map list view (${vp.name})`);
      await toggle.click();
      await shown(page.locator('.phases'));
      await page.screenshot({ path: join(process.cwd(), 'test-results', `scaling-map-${vp.name}.png`), fullPage: true }).catch(() => {});
    }
    await page.getByRole('link', { name: 'Form Co' }).first().click();
    await shown(page.getByRole('heading', { name: 'Form Co', level: 2 }));
    await shown(page.getByText('Current stage:'));
    await shown(page.locator('.stepper [aria-current=step]', { hasText: 'Current' }));
    await shown(page.getByText('Proposal accepted'));
    await axe(page, 'client scaling map (desktop)');
    await page.setViewportSize({ width: 390, height: 844 });
    await axe(page, 'client scaling map (phone)');
    await ctx.close();
  }, 60_000);

  // Master brief §2 (Dec 11): one shell at every size. Phones: hamburger menu (a modal drawer), no bottom
  // bar. iPad and desktop: the command center with a collapsible sidebar. A per-device Automatic / Mobile /
  // Desktop preference overrides the automatic choice. Installable (manifest + service worker).
  it('phone shell: safe-area viewport, 16px fields, no bottom bar, modal menu drawer (phone)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'staff@ui.test'); // the owner's sign-ins are near the per-minute limit in this file
    expect(await page.locator('meta[name=viewport]').getAttribute('content')).toContain('viewport-fit=cover');
    // Every form field is at least 16px so iOS does not zoom in on focus.
    await page.goto(`${ORIGIN}/app/outreach/leads`);
    await shown(page.getByRole('heading', { name: 'Outreach', level: 1 }));
    const sizes = await page.locator('main input, main select, main textarea').evaluateAll((els: any[]) => els.map((e: any) => parseFloat((globalThis as any).getComputedStyle(e).fontSize)));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    // No bottom bar and nothing else pinned to the bottom edge of the shell.
    expect(await page.locator('.bottombar').count()).toBe(0);
    expect(await page.getByRole('navigation', { name: 'Quick links' }).count()).toBe(0);
    expect(await page.locator('.mbm-app').getAttribute('data-layout')).toBe('mobile');
    const pinned = await page.evaluate(() => {
      const g = globalThis as any;
      return [...g.document.querySelectorAll('body *')].filter((e: any) => {
        const cs = g.getComputedStyle(e);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
        const r = e.getBoundingClientRect();
        return r.height > 0 && r.bottom >= g.innerHeight - 1 && r.top > g.innerHeight / 2;
      }).length;
    });
    expect(pinned).toBe(0);
    // The menu is a modal drawer: focus moves in, the sections are inside, Escape closes it and focus returns.
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.click();
    const drawer = page.locator('dialog.mbm-drawer[open]');
    await shown(drawer.getByRole('navigation', { name: 'Sections' }));
    expect(await page.evaluate(() => (globalThis as any).document.activeElement?.closest('dialog.mbm-drawer') !== null)).toBe(true);
    await axe(page, 'menu drawer (phone)');
    await page.keyboard.press('Escape');
    await expect.poll(() => drawer.count()).toBe(0);
    expect(await menu.evaluate((b: any) => b === (globalThis as any).document.activeElement)).toBe(true);
    // Widening to a desktop window closes the drawer and shows the sidebar instead.
    await menu.click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(() => page.locator('.mbm-app').getAttribute('data-layout')).toBe('desktop');
    await expect.poll(() => page.locator('dialog.mbm-drawer[open]').count()).toBe(0);
    await ctx.close();
  }, 60_000);

  for (const role of ['owner', 'staff'] as const) {
    it(`phone menu on a short empty Projects page: every item on screen, Sign out reachable (${role}, phone)`, async () => {
      // A fresh account per role: sign-ins are rate limited per account across this file.
      const u = await h.user(`shell-${role}-${randomUUID().slice(0, 8)}@ui.test`, role);
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await signIn(page, u.email);
      await page.goto(`${ORIGIN}/app/projects`);
      // Since DEV-101 an owner (who may create projects) sees "No projects yet."; staff see the view-only line.
      await shown(page.getByText(role === 'owner' ? 'No projects yet.' : 'No projects you can see yet.', { exact: true }));
      await page.getByRole('button', { name: 'Menu' }).click();
      const drawer = page.locator('dialog.mbm-drawer[open]');
      await shown(drawer.getByRole('navigation', { name: 'Sections' }));
      const boxes = await drawer.locator('a, button').evaluateAll((els: any[]) => els.map((e: any) => {
        const r = e.getBoundingClientRect();
        return { name: (e.textContent || e.getAttribute('aria-label') || '').trim(), top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height };
      }));
      expect(boxes.length).toBeGreaterThan(5);
      for (const x of boxes) {
        expect(x.top, `${x.name} top`).toBeGreaterThanOrEqual(0);
        expect(x.left, `${x.name} left`).toBeGreaterThanOrEqual(0);
        expect(x.right, `${x.name} right`).toBeLessThanOrEqual(390);
        expect(x.bottom, `${x.name} bottom`).toBeLessThanOrEqual(844);
        expect(x.h, `${x.name} touch target`).toBeGreaterThanOrEqual(36);
      }
      // The current section is marked; every section the role may open is listed (interface v3:
      // Billing and Analytics sit under Management, for owners and managers only).
      expect(await drawer.locator('a[aria-current=page]').innerText()).toBe('Projects');
      expect(await drawer.locator('summary').allInnerTexts()).toEqual(role === 'owner' ? TAB_NAMES : STAFF_TABS);
      expect(await drawer.getByRole('navigation', { name: 'Sections' }).locator('a').evaluateAll((els: any[]) => els.map((e) => (e.textContent || '').trim()))).toEqual(role === 'owner' ? OWNER_PAGES : STAFF_PAGES);
      if (process.env.OPS_UI_SHOTS) await page.screenshot({ path: join(process.env.OPS_UI_SHOTS, `menu-${role}.png`) });
      await page.keyboard.press('Escape');
      // Sign out lives behind the profile icon and nothing covers it.
      await page.getByRole('button', { name: 'Your profile' }).click();
      const signOut = page.locator('dialog.mbm-popover[open]').getByRole('button', { name: 'Sign out' });
      await shown(signOut);
      expect(await signOut.evaluate((el: any) => {
        const r = el.getBoundingClientRect();
        return el.contains((globalThis as any).document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })).toBe(true);
      await ctx.close();
    }, 60_000);
  }

  it('iPad and desktop: command-center sidebar, no page overflow, layout preference, installable (820, 1440)', async () => {
    const u = await h.user(`shell-wide-${randomUUID().slice(0, 8)}@ui.test`, 'staff');
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, u.email);
    const overflow = () => page.evaluate(() => { const d = (globalThis as any).document.documentElement; return d.scrollWidth - d.clientWidth; });
    // Desktop: the sidebar is open, holds the sections, marks the current one; there is no menu drawer.
    for (const s of ['overview', 'projects', 'outreach/pipeline']) {
      await page.goto(`${ORIGIN}/app/${s}`);
      await page.waitForLoadState('networkidle');
      expect(await page.locator('.mbm-app').getAttribute('data-layout')).toBe('desktop');
      await shown(page.locator('#mbm-side').getByRole('navigation', { name: 'Sections' }));
      expect(await page.getByRole('button', { name: 'Menu' }).count()).toBe(0);
      expect(await page.locator('.bottombar').count()).toBe(0);
      expect(await overflow(), `horizontal overflow on ${s}`).toBeLessThanOrEqual(0);
    }
    expect(await page.locator('#mbm-side a[aria-current=page]').innerText()).toBe('My pipeline');
    await axe(page, 'desktop sidebar (1440)');
    // Collapsing the sidebar is remembered on this device.
    await page.getByRole('button', { name: 'Hide sidebar' }).click();
    expect(await page.locator('#mbm-side').count()).toBe(0);
    await page.reload();
    await shown(page.getByRole('button', { name: 'Show sidebar' }));
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    await shown(page.locator('#mbm-side'));
    // iPad portrait (#105 §5): one centered column with the floating glass tab bar, no sidebar, and
    // nothing scrolls sideways.
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto(`${ORIGIN}/app/projects`);
    await page.waitForLoadState('networkidle');
    expect(await page.locator('.mbm-app').getAttribute('data-layout')).toBe('mobile');
    expect(await page.locator('#mbm-side').count()).toBe(0);
    expect(await page.locator('.mbm-tabbar').getByRole('link').allInnerTexts()).toEqual(STAFF_TABS);
    expect(await page.locator('#mbm-main').evaluate((m: any) => m.getBoundingClientRect().width)).toBeLessThanOrEqual(560);
    expect(await overflow()).toBeLessThanOrEqual(0);
    // Settings → Layout: Mobile forces the phone layout on this device; Automatic restores the desktop.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('button', { name: 'Settings and layout' }).click();
    await page.getByRole('radio', { name: 'Mobile' }).check();
    await expect.poll(() => page.locator('.mbm-app').getAttribute('data-layout')).toBe('mobile');
    await page.keyboard.press('Escape');
    await page.reload();
    expect(await page.locator('.mbm-app').getAttribute('data-layout')).toBe('mobile');
    expect(await page.locator('#mbm-main').evaluate((m: any) => m.getBoundingClientRect().width)).toBeLessThanOrEqual(560);
    await shown(page.getByRole('button', { name: 'Menu' }));
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('button', { name: 'Settings and layout' }).click();
    await page.getByRole('radio', { name: 'Automatic' }).check();
    await expect.poll(() => page.locator('.mbm-app').getAttribute('data-layout')).toBe('desktop');
    // Installable: a manifest with a standalone display and icons, and a worker that is always revalidated.
    expect(await page.locator('link[rel=manifest]').getAttribute('href')).toBe('/manifest.webmanifest');
    const man = await page.request.get(`${ORIGIN}/manifest.webmanifest`);
    expect(man.status()).toBe(200);
    const m = await man.json();
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/app/overview');
    expect(m.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
    for (const i of m.icons) expect((await page.request.get(`${ORIGIN}${i.src}`)).status()).toBe(200);
    // Issue #73: the ops M icon, served without signing in, at the paths
    // iOS and browsers ask for even when no tag names them.
    expect(m.short_name).toBe('Marq Ops');
    for (const [path, type] of [['/apple-touch-icon.png', 'image/png'], ['/icons/apple-touch-icon.png', 'image/png'], ['/favicon-32x32.png', 'image/png'], ['/favicon.ico', 'image/x-icon']]) {
      const r = await page.request.get(`${ORIGIN}${path}`);
      expect(r.status(), path).toBe(200);
      expect(r.headers()['content-type'], path).toContain(type);
    }
    expect(await page.locator('link[rel=apple-touch-icon]').getAttribute('href')).toBe('/apple-touch-icon.png');
    expect(await page.locator('meta[name=apple-mobile-web-app-title]').getAttribute('content')).toBe('Marq Ops');
    const sw = await page.request.get(`${ORIGIN}/sw.js`);
    expect(sw.status()).toBe(200);
    expect(sw.headers()['cache-control']).toBe('no-cache');
    // The worker never caches API responses or page HTML (records stay on the server).
    const swText = await sw.text();
    expect(swText).toContain("url.pathname.startsWith('/api/')");
    expect((await page.request.get(`${ORIGIN}/offline.html`)).status()).toBe(200);
    await ctx.close();
  }, 90_000);

  it('owner adds and converts a lead through the UI', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    // Old #/crm links still land on the new /app/outreach paths.
    await page.goto(`${ORIGIN}/#/crm/leads`);
    await page.waitForURL(`${ORIGIN}/app/outreach/leads`);
    await page.getByLabel('Business name').fill('Clicky Florist');
    await page.getByLabel('Contact email').fill('c@clicky.example');
    await page.getByRole('button', { name: 'Add lead' }).click();
    await shown(page.getByText('Lead added.'));
    await page.getByRole('row', { name: /Clicky Florist/ }).getByRole('button', { name: 'Convert' }).click();
    await shown(page.getByRole('heading', { name: 'Clicky Florist' }));
    await shown(page.getByRole('button', { name: 'Move to questionnaire' }));
    await ctx.close();
  }, 60_000);

  it('owner opens a lead\'s WhatsApp panel, drafts an approved template and sees the send gate (phone and desktop)', async () => {
    const owner = await h.user(`wa-owner-${randomUUID().slice(0, 8)}@ui.test`, 'owner');
    const lead = (await owner.post('/api/leads', { businessName: 'Chat Bakery', contactName: 'Cam', contactEmail: 'cam@chat.example', contactPhone: '+18015550123' })).body;
    await h.db.query(`insert into ops.consents (organization_id, email, phone_e164, channel, kind, reason, source, text_version) values ($1,'cam@chat.example','+18015550123','whatsapp','consent','test','website_quiz','wa-consent-v1')`, [h.orgId]);
    await h.db.query(`insert into ops.message_templates (organization_id, name, language, category, body_preview, param_count, provider_status, approved_by_owner_at) values ($1,'quiz_follow_up','en_US','utility','Hi {{1}}, thanks for taking the quiz.',1,'approved',now())`, [h.orgId]);
    await h.db.query(`update ops.leads set status='reviewing' where id=$1`, [lead.id]);
    // Its own owner and one sign-in: the per-account login limiter is shared across this file.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, owner.email);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${ORIGIN}/app/outreach/leads`);
      await page.getByRole('row', { name: /Chat Bakery/ }).getByRole('button', { name: 'WhatsApp' }).click();
      await shown(page.getByRole('heading', { name: 'WhatsApp: Chat Bakery' }));
      await shown(page.getByText('Closed: only an approved template can be sent'));
      await shown(page.getByRole('heading', { name: 'WhatsApp templates' }));
      await axe(page, `whatsapp panel (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByLabel('Approved template').selectOption({ label: 'quiz_follow_up (en_US)' });
        await page.getByLabel('Value {{1}}').fill('Cam');
        await page.getByRole('button', { name: 'Draft template' }).click();
        await shown(page.getByText('Draft saved. Approve it below to send.'));
        await shown(page.getByRole('cell', { name: 'Hi Cam, thanks for taking the quiz.' }));
        await shown(page.getByRole('button', { name: 'Approve and send' }));
      }
      if (process.env.OPS_UI_SHOTS) await page.screenshot({ path: join(process.env.OPS_UI_SHOTS, `whatsapp-${vp.name}.png`), fullPage: true });
    }
    await ctx.close();
    // Leave no draft behind: the Overview counts drafts waiting for approval.
    for (const d of (await h.db.query(`select id from ops.deliveries where lead_id=$1`, [lead.id])).rows) {
      expect((await owner.post(`/api/deliveries/${d.id}/cancel`, {})).status).toBe(200);
    }
  }, 60_000);

  it('owner runs a website import dry run from the lead inbox; staff never see it', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/leads`);
    await page.getByRole('button', { name: 'Dry run' }).click();
    await shown(page.getByText('Dry run ready. Review the counts before applying.'));
    // This test database has no website tables: nothing to import, so apply stays disabled.
    expect(await page.getByRole('button', { name: 'Apply 0 leads' }).isDisabled()).toBe(true);
    await axe(page, 'import dry run (tablet)');
    await ctx.close();
    const sctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const sp = await sctx.newPage();
    await signIn(sp, 'staff@ui.test');
    await sp.goto(`${ORIGIN}/app/outreach/leads`);
    await sp.waitForLoadState('networkidle');
    expect(await sp.getByRole('heading', { name: 'Import website leads' }).count()).toBe(0);
    await sctx.close();
  }, 60_000);

  it('owner creates and edits a company, then clears the primary-contact blocker from the record (tablet)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/companies`);
    await page.getByRole('button', { name: 'Add company' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Company name').fill('Record Roofing');
    await dlg.getByRole('button', { name: 'Create company' }).click();
    await shown(page.getByRole('heading', { name: 'Record Roofing' }));
    await page.getByRole('button', { name: 'Edit company' }).click();
    await dlg.getByLabel('Website').fill('record-roofing.example');
    await dlg.getByLabel('Status').selectOption('active');
    await dlg.getByRole('button', { name: 'Save company' }).click();
    await shown(page.getByText(/record-roofing\.example/));
    // An engagement whose primary contact has no email is blocked.
    const id = page.url().split('/client/')[1];
    const owner2 = await h.user('owner-rec@ui.test', 'owner');
    await owner2.post(`/api/clients/${id}/engagements`, { title: 'Roof site' });
    await page.reload();
    await shown(page.getByText('Choose a primary contact with an email address.'));
    await page.getByRole('button', { name: 'Add contact' }).click();
    await dlg.getByLabel('Contact name').fill('Rita Roofer');
    await dlg.getByLabel('Email').fill('rita@roofing.example');
    await dlg.getByLabel(/Primary contact for this company/).check();
    await dlg.getByRole('button', { name: 'Save contact' }).click();
    await shown(page.getByText('Contact saved.'));
    await shown(page.getByText('Primary contact: Rita Roofer (rita@roofing.example)'));
    await shown(page.getByRole('button', { name: 'Move to questionnaire' }));
    expect(await page.getByText('Choose a primary contact with an email address.').count()).toBe(0);
    // Next action, a follow-up and a consent record from the same page.
    await page.getByRole('button', { name: 'Edit next action and owner' }).click();
    await dlg.getByLabel('Next action').fill('Send the questionnaire');
    await dlg.getByRole('button', { name: 'Save engagement' }).click();
    await shown(page.getByText('Next action: Send the questionnaire'));
    const fu = page.getByRole('region', { name: 'Follow-ups' });
    await fu.getByLabel('Follow-up', { exact: true }).fill('Call Rita');
    await fu.getByLabel('Due', { exact: true }).fill('2027-03-10T10:00');
    await page.getByRole('button', { name: 'Add follow-up' }).click();
    await shown(page.getByRole('cell', { name: 'Call Rita' }));
    await page.getByRole('button', { name: 'Mark Call Rita done' }).click();
    await shown(page.getByText('1 done.'));
    const cs = page.getByRole('region', { name: 'Consent and suppression' });
    await cs.getByLabel(/^Record/).selectOption('suppression');
    await cs.getByLabel('Reason or evidence').fill('Asked not to be emailed');
    await cs.getByRole('button', { name: 'Record', exact: true }).click();
    await shown(page.getByText('In force: no messages are sent'));
    await page.getByRole('button', { name: 'Lift suppression for rita@roofing.example' }).click();
    await dlg.getByRole('button', { name: 'Lift suppression' }).click();
    await shown(page.getByText(/^Lifted /));
    await axe(page, 'client record editing (tablet)');
    await ctx.close();
  }, 60_000);

  it('Outbound: with email off an approval is recorded but not sent; with it on the owner approves a fixture send (desktop)', async () => {
    const owner = await h.user('owner-out@ui.test', 'owner');
    const id = (await owner.post('/api/clients', { name: 'Outbound Oven' })).body.id;
    await owner.post(`/api/clients/${id}/contacts`, { fullName: 'Otto', email: 'otto@oven.example', isPrimary: true });
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/client/${id}`);
    await shown(page.getByText(/Email sending is off \(OPS_FLAG_EMAIL\)/));
    await page.getByLabel('Subject').fill('Spring tune-up');
    await page.getByLabel('Message', { exact: true }).fill('Hi Otto, a quick note about spring.');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await shown(page.getByText('Draft, waiting for approval'));
    // Outbound drafts are listed under Approvals and inbox, reached from the profile menu.
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('link', { name: 'Approvals and inbox' }).click();
    await page.waitForURL(`${ORIGIN}/app/overview/inbox`);
    await shown(page.getByText(/drafts? waiting for approval, 1 of them outreach/));
    await page.goto(`${ORIGIN}/app/outreach/client/${id}`);
    await page.getByRole('button', { name: 'Approve Spring tune-up' }).click();
    await shown(page.getByText(/Approved, not sent\. Email sending is off/).first());
    expect(await page.getByText('Handed to the email provider').count()).toBe(0);
    expect(h.providers.state.sentEmails.filter((m) => m.to === 'otto@oven.example')).toHaveLength(0);
    // Turn sending on (fixture provider) and approve again.
    h.cfg.flags.email = true;
    h.cfg.flags.outreach = true;
    try {
      await page.reload();
      await shown(page.getByRole('button', { name: 'Approve Spring tune-up' }));
      expect(await page.getByText(/Approving a message records the approval/).count()).toBe(0);
      await page.getByRole('button', { name: 'Approve Spring tune-up' }).click();
      await shown(page.getByText('Approved and queued to send.'));
      await h.db.query(`update ops.outbox_jobs set run_after = now() where kind='delivery.send'`);
      await h.work();
      await page.reload();
      await shown(page.getByText('Handed to the email provider'));
      expect(h.providers.state.sentEmails.filter((m) => m.to === 'otto@oven.example')).toHaveLength(1);
      await axe(page, 'outbound panel (desktop)');
    } finally {
      h.cfg.flags.email = false;
      h.cfg.flags.outreach = false;
      await ctx.close();
    }
  }, 60_000);

  it('staff drafts a proposal and requests a meeting from the client record', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/leads`);
    await page.getByLabel('Business name').fill('Panel Plumbing');
    await page.getByLabel('Contact email').fill('p@panel.example');
    await page.getByRole('button', { name: 'Add lead' }).click();
    await page.getByRole('row', { name: /Panel Plumbing/ }).getByRole('button', { name: 'Convert' }).click();
    await shown(page.getByRole('heading', { name: 'Panel Plumbing' }));
    // DEV-125: the advisory readiness note, and a profile saved with a free-text industry.
    await shown(page.getByText(/No approved diagnostic yet \(advisory\)/));
    await page.getByText('Business profile', { exact: true }).click();
    await page.getByLabel('Business name').fill('Panel Plumbing');
    await page.getByLabel('Industry').fill('mobile sauna rental');
    await page.getByLabel('early launch', { exact: true }).check();
    await page.getByRole('button', { name: 'Save profile' }).click();
    await shown(page.getByText('Profile saved as a new version.'));
    await page.getByText('Proposal, agreement and payment').click();
    // The free-form line form is retired: with no catalog yet, larger work is
    // proposed as custom lines (one-time and recurring), confirmed by the owner.
    expect(await page.getByLabel('Line items').count()).toBe(0);
    const custom = async (name: string, price: string, fee: string) => {
      // The custom-line form stays open after adding a line.
      if (!(await page.locator('details.custom-line').first().evaluate((x: any) => x.open))) await page.getByText('Add a custom line to option 1').click();
      await page.getByLabel('Custom service name (option 1)').fill(name);
      await page.getByLabel('Price (option 1)').fill(price);
      await page.getByLabel('Fee type (option 1)').selectOption(fee);
      await page.getByLabel(/Why it isn.t a catalog service \(option 1/).fill('Not in the catalog yet');
      await page.getByRole('button', { name: 'Add custom line' }).click();
    };
    await custom('Website rebuild', '2400', 'one_time');
    await custom('Monthly SEO', '500', 'recurring');
    await page.getByLabel('What the client gets across all options').fill('Local SEO and booking funnel.');
    await page.getByRole('button', { name: 'Reprice on the server' }).click();
    await shown(page.getByText(/\$2,400\.00 up front, then \$500\.00 per month \(billed separately\)/));
    await page.getByRole('button', { name: 'Save proposal with options' }).click();
    await shown(page.getByText('Proposal with options saved as a draft.'));
    await shown(page.getByRole('cell', { name: '1 option, from $2,400.00' }));
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await shown(page.getByText('Sent to the owner for approval.'));
    await page.getByText('Meetings').first().click();
    await page.getByLabel(/^Start/).fill('2027-03-10T10:00');
    await page.getByRole('button', { name: 'Request meeting' }).click();
    // Calendar integration is off here, so the UI must say no invite was sent.
    await shown(page.getByText('Meeting saved as confirmed in the CRM. Calendar integration is off, so no invite was sent.'));
    await axe(page, 'client record panels (desktop)');
    await ctx.close();
  }, 60_000);

  it('New Project from a client lists engagements with unmet prerequisites as links (phone)', async () => {
    // Fixture: an engagement moved straight to onboarding, with none of the four steps done.
    const o = await h.user('pm@ui.test', 'manager');
    const lead = (await o.post('/api/leads', { businessName: 'Ready Rentals', contactEmail: 'rr@rentals.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [conv.engagementId]);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'pm@ui.test');
    await page.goto(`${ORIGIN}/app/projects`);
    await shown(page.getByRole('heading', { name: 'Projects', level: 1 }));
    // One New project button, whether the list is empty (empty-state action) or not (header).
    await shown(page.getByRole('button', { name: 'New project' }));
    expect(await page.getByRole('button', { name: 'New project' }).count()).toBe(1);
    await page.getByRole('button', { name: 'New project' }).click();
    const dlg = page.getByRole('dialog', { name: 'New project from a client' });
    await shown(dlg.getByText('Ready Rentals'));
    const reqs = dlg.getByRole('list', { name: 'Requirements for Ready Rentals' });
    await expect.poll(() => reqs.getByRole('listitem').allInnerTexts())
      .toEqual(['Not yet Accepted proposal', 'Not yet First payment verified', 'Not yet Agreement countersigned', 'Not yet Onboarding complete']);
    // Each unmet step links to where it is done; Create stays disabled.
    const rec = `/app/outreach/client/${conv.clientId}`;
    const hrefs = await reqs.getByRole('link').evaluateAll((els: Array<{ getAttribute(n: string): string | null }>) => els.map((e) => e.getAttribute('href')));
    expect(hrefs).toEqual([`${rec}#proposal-${conv.engagementId}`, `${rec}#payment-${conv.engagementId}`, `${rec}#agreement-${conv.engagementId}`, `/app/onboarding#onboarding-${conv.engagementId}`]);
    expect(await dlg.getByRole('button', { name: 'Create project for Ready Rentals' }).isDisabled()).toBe(true);
    await axe(page, 'New Project sheet (phone)');
    // The payment link opens the client record with the Payments section shown.
    await reqs.getByRole('link', { name: 'First payment verified' }).click();
    await page.waitForURL(`${ORIGIN}${rec}#payment-${conv.engagementId}`);
    await shown(page.locator(`[id="payment-${conv.engagementId}"]`));
    await ctx.close();
  }, 60_000);

  it('New Project creates the project once for a ready engagement and opens it (desktop)', async () => {
    const o = await h.user('pm-ready@ui.test', 'manager');
    const lead = (await o.post('/api/leads', { businessName: 'Ready Rooftops', contactEmail: 'rt@rooftops.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    // Fixture: all four steps recorded the way the lifecycle stores them.
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    const by = await q(`select id from ops.memberships where organization_id=$1 and role='owner' limit 1`, [h.orgId]);
    const base = [h.orgId, conv.clientId, conv.engagementId];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,'accepted','usd','[]',100000,'Local search','h1','h1','h1',now(),$4) returning id`, [...base, by]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, by]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
                        values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [conv.engagementId]);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'pm-ready@ui.test');
    await page.goto(`${ORIGIN}/app/projects`);
    await page.getByRole('button', { name: 'New project' }).click();
    const dlg = page.getByRole('dialog', { name: 'New project from a client' });
    const reqs = dlg.getByRole('list', { name: 'Requirements for Ready Rooftops' });
    await expect.poll(() => reqs.getByRole('listitem').allInnerTexts())
      .toEqual(['Met Accepted proposal', 'Met First payment verified', 'Met Agreement countersigned', 'Met Onboarding complete']);
    expect(await reqs.getByRole('link').count()).toBe(0);
    const create = dlg.getByRole('button', { name: 'Create project for Ready Rooftops' });
    expect(await create.isEnabled()).toBe(true);
    await create.dblclick();
    await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}$/);
    const rows = (await h.db.query(`select id from ops.projects where engagement_id=$1`, [conv.engagementId])).rows;
    expect(rows).toHaveLength(1);
    expect(page.url()).toBe(`${ORIGIN}/app/projects/${rows[0].id}`);
    await shown(page.getByRole('heading', { name: 'Assign work' }));
    // Back on the list: one New project button (header), and the engagement is no longer offered.
    await page.goto(`${ORIGIN}/app/projects`);
    await shown(page.locator('main table').getByText('Ready Rooftops'));
    expect(await page.getByRole('button', { name: 'New project' }).count()).toBe(1);
    await ctx.close();
  }, 60_000);

  it('New Project shows an owner-waived payment as "Waived by owner" with its reason, and creates the project (desktop)', async () => {
    const o = await h.user('pm-waived@ui.test', 'manager');
    const own = await h.user('owner-waiver@ui.test', 'owner');
    const lead = (await o.post('/api/leads', { businessName: 'Waived Windows', contactEmail: 'ww@windows.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    // Fixture: accepted proposal, countersigned agreement, onboarding complete; first payment NOT paid.
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    const base = [h.orgId, conv.clientId, conv.engagementId];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,'accepted','usd','[]',100000,'Windows','h1','h1','h1',now(),$4) returning id`, [...base, own.membershipId]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, own.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
                        values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, livemode) values ($1,$2,1,100000,'usd',now(),'open',false) returning id`, [h.orgId, sc]);
    await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'manual_authorized',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [conv.engagementId]);
    // The owner (fresh step-up from sign-in) records the explicit waiver.
    expect((await own.post(`/api/engagements/${conv.engagementId}/requirement-waivers`, { requirement: 'payment_verified', reason: 'Paid by bank transfer' })).status).toBe(200);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'pm-waived@ui.test');
    await page.goto(`${ORIGIN}/app/projects`);
    await page.getByRole('button', { name: 'New project' }).click();
    const dlg = page.getByRole('dialog', { name: 'New project from a client' });
    const reqs = dlg.getByRole('list', { name: 'Requirements for Waived Windows' });
    await expect.poll(() => reqs.getByRole('listitem').allInnerTexts()).toHaveLength(4);
    const texts = await reqs.getByRole('listitem').allInnerTexts();
    expect(texts[0]).toBe('Met Accepted proposal');
    expect(texts[1]).toMatch(/^Waived by owner First payment verified \(Paid by bank transfer; .+\)$/);
    expect(texts.slice(2)).toEqual(['Met Agreement countersigned', 'Met Onboarding complete']);
    // A manager sees no Waive action.
    expect(await dlg.getByRole('button', { name: /^Waive / }).count()).toBe(0);
    await axe(page, 'New Project sheet with a waiver (desktop)');
    const create = dlg.getByRole('button', { name: 'Create project for Waived Windows' });
    expect(await create.isEnabled()).toBe(true);
    await create.click();
    await page.waitForURL(/\/app\/projects\/[0-9a-f-]{36}$/);
    expect((await h.db.query(`select count(*)::int n from ops.projects where engagement_id=$1`, [conv.engagementId])).rows[0].n).toBe(1);
    await ctx.close();
  }, 60_000);

  it('staff do not see the New project button; the empty state explains how projects work (tablet)', async () => {
    await h.user('staff-np@ui.test', 'staff');
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'staff-np@ui.test');
    await page.goto(`${ORIGIN}/app/projects`);
    await shown(page.getByRole('heading', { name: 'How projects work' }));
    await expect.poll(() => page.locator('main .state-steps li').allInnerTexts()).toHaveLength(5);
    expect(await page.locator('main .state.empty svg').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'New project' }).count()).toBe(0);
    // Empty states have no dashed border.
    expect(await page.locator('main .state.empty').evaluate((el: any) => (globalThis as any).getComputedStyle(el).borderTopStyle)).not.toBe('dashed');
    await axe(page, 'Projects empty state (staff, tablet)');
    await ctx.close();
  }, 60_000);

  it('project page: plan revision, work assignment, service and agents render for the owner (tablet)', async () => {
    // The lifecycle to reach a project is covered by tests/ops/lifecycle.test.ts;
    // here a project row is inserted directly so the screen itself is tested.
    const o = await h.user('owner3@ui.test', 'owner');
    const lead = (await o.post('/api/leads', { businessName: 'Project Pantry', contactEmail: 'pp@pantry.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by)
        select c.organization_id, c.id, $2, 'Project Pantry scaling', m.id from ops.clients c, ops.memberships m where c.id=$1 and m.organization_id=c.organization_id and m.role='owner' limit 1 returning id`, [conv.clientId, conv.engagementId])).rows[0].id;
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await shown(page.getByRole('heading', { name: 'Assign work' }));
    await page.getByLabel('Task', { exact: true }).fill('Audit Google Business Profile');
    await page.getByRole('button', { name: 'Add task' }).click();
    await shown(page.getByText('Task added.'));
    await shown(page.getByRole('cell', { name: 'Audit Google Business Profile' }));
    await page.getByRole('button', { name: 'Start service plan' }).click();
    await shown(page.getByText('Service plan created.'));
    await page.getByRole('button', { name: 'Activate service' }).click();
    await shown(page.getByText('Service is active.'));
    await page.getByRole('button', { name: 'Schedule next cycle' }).click();
    await shown(page.getByText('Next cycle scheduled.'));
    await axe(page, 'project detail (tablet)');
    await page.goto(`${ORIGIN}/app/team/ai`);
    await shown(page.getByRole('heading', { name: 'Agents' }));
    await ctx.close();
  }, 60_000);

  it('Task Desk: a new manager searches, opens a workflow and starts a "Do it myself" run on a fixture project (phone and desktop)', async () => {
    // Setup through the API with a separate owner (the UI owner's sign-ins
    // are near the per-account limit): import the field guide as drafts and
    // approve one client-service workflow, as the owner would.
    const o = await h.user('owner-td@ui.test', 'owner');
    await o.stepUp();
    const dry = (await o.post('/api/task-desk/import-field-guide', { mode: 'dry_run' })).body;
    if (dry.status === 'dry_run') expect((await o.post('/api/task-desk/import-field-guide', { mode: 'apply', batchId: dry.batchId })).status).toBe(200);
    const fg = (await o.get('/api/task-desk/FG-003')).body;
    if (fg.draft_version) {
      const sub = (await o.post(`/api/catalog/versions/${fg.draft_version.id}/submit`, {})).body;
      expect((await o.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash })).status).toBe(200);
    }
    const lead = (await o.post('/api/leads', { businessName: 'Desk Diner', contactEmail: 'dd@diner.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by)
        select c.organization_id, c.id, $2, 'Desk Diner launch', $3 from ops.clients c where c.id=$1`, [conv.clientId, conv.engagementId, o.membershipId]);
    await h.user('manager-td@ui.test', 'manager');
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'manager-td@ui.test');
      await expect.poll(() => navNames(page)).toContain('Clients');
      if (await drawerOpen(page).count()) { expect(await pageNames(page)).toContain('Task Desk'); await page.keyboard.press('Escape'); }
      await page.goto(`${ORIGIN}/app/taskdesk`);
      await shown(page.getByRole('heading', { name: 'Task Desk', level: 1 }));
      // The inbox opens first (brief §9); the workflow library is the second tab.
      await shown(page.getByRole('tab', { name: /^Needs me/ }));
      await page.getByRole('navigation', { name: 'Task Desk' }).getByRole('link', { name: 'Workflows' }).click();
      await page.waitForURL(`${ORIGIN}/app/taskdesk/workflows`);
      await shown(page.getByText(/Showing 137 of 137 workflows/));
      await page.getByLabel('Search workflows').fill('customer segments');
      await shown(page.getByText(/Showing 1 of 137 workflows/));
      await page.getByRole('button', { name: 'Made by Marq build' }).click();
      await shown(page.getByText(/Showing 0 of 137 workflows/));
      await page.getByRole('button', { name: 'Made by Marq build' }).click();
      await axe(page, `task desk list (${vp.name})`);
      await page.getByRole('link', { name: /FG-003 Products and customer segments/ }).click();
      await shown(page.getByRole('heading', { name: /FG-003 Products and customer segments/ }));
      await shown(page.getByRole('heading', { name: '6. How to do it by hand' }));
      await axe(page, `task desk workflow (${vp.name})`);
      await page.getByRole('button', { name: 'Do it myself' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('combobox', { name: /^Company/ }).selectOption({ label: 'Desk Diner' });
      await dialog.getByRole('combobox', { name: /^Project/ }).selectOption({ label: 'Desk Diner launch (Desk Diner)' });
      await axe(page, `task desk start run (${vp.name})`);
      await dialog.getByRole('button', { name: 'Start' }).click();
      await shown(dialog.getByText('Started. A task was added to the project.'));
      await shown(dialog.getByText('Run started:'));
      await dialog.getByRole('button', { name: 'Close' }).click();
      await shown(page.getByRole('cell', { name: 'Desk Diner launch' }));
      await axe(page, `task desk after run (${vp.name})`);
      // The run's task is now in the manager's inbox; its "How to do this" panel scrolls inside
      // itself (at most 240px or 32% of the screen) and links back to the workflow guide.
      await page.goto(`${ORIGIN}/app/taskdesk`);
      const row = page.locator('.tin-item').filter({ hasText: 'Desk Diner' }).first();
      await row.locator('summary').click();
      const howto = row.getByRole('region', { name: /^How to do this/ });
      await shown(howto);
      const [maxH, h2] = await howto.evaluate((e: any) => [parseFloat((globalThis as any).getComputedStyle(e).maxHeight), e.getBoundingClientRect().height]);
      expect(maxH).toBeLessThanOrEqual(Math.min(240, vp.height * 0.32) + 0.5);
      expect(h2).toBeLessThanOrEqual(maxH + 0.5);
      await shown(howto.getByRole('link', { name: /FG-003 workflow guide/ }));
      await axe(page, `task desk inbox expanded (${vp.name})`);
      await ctx.close();
    }
    const runs = (await h.db.query(`select r.mode, r.status, t.origin, t.assignee_kind from ops.workflow_runs r join ops.tasks t on t.id=r.task_id join ops.catalog_items i on i.id=r.catalog_item_id where i.code='FG-003'`)).rows;
    expect(runs).toEqual([
      { mode: 'human_delegate', status: 'in_progress', origin: 'workflow', assignee_kind: 'membership' },
      { mode: 'human_delegate', status: 'in_progress', origin: 'workflow', assignee_kind: 'membership' },
    ]);
  }, 120_000);

  it('team person page and the access-removal confirm dialog (desktop and phone)', async () => {
    // New people (the owner sign-in limiter is 10 a minute per account).
    const o = await h.user('person-owner@ui.test', 'owner');
    const leaver = await h.user('person-leaver@ui.test', 'staff');
    const cid = (await o.post('/api/clients', { name: 'Synthetic Candle Co' })).body.id;
    expect((await o.post(`/api/team/members/${leaver.membershipId}/access`, { clientId: cid, grant: true })).status).toBe(200);
    const lead = (await o.post('/api/leads', { businessName: 'Synthetic Soap Co', contactEmail: 'soap@soap.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by)
        select c.organization_id, c.id, $2, 'Soap site', $3 from ops.clients c where c.id=$1 returning id`, [conv.clientId, conv.engagementId, o.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by, assignee_kind, assignee_id)
        select organization_id, client_id, id, 'Label artwork', 'manual', $2, 'membership', $3 from ops.projects where id=$1`, [pid, o.membershipId, leaver.membershipId]);

    for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 900 }]) { // phone views; desktop then removes access
      const ctx = await browser.newContext({ bypassCSP: true, viewport: vp });
      const page = await ctx.newPage();
      await signIn(page, 'person-owner@ui.test');
      await page.goto(`${ORIGIN}/app/team`);
      await page.getByRole('link', { name: 'person-leaver' }).click();
      await page.waitForURL(`${ORIGIN}/app/team/person/${leaver.membershipId}`);
      await shown(page.getByRole('heading', { name: 'Onboarding checklist' }));
      await shown(page.getByRole('cell', { name: 'Synthetic Candle Co' }));
      await shown(page.getByRole('link', { name: 'Label artwork' }));
      await page.waitForLoadState('networkidle');
      await axe(page, `person page (${vp.width})`);
      if (vp.width < 1000) { await ctx.close(); continue; }

      // Tick the one manual item.
      await page.getByLabel('Role SOPs read').click();
      await expect.poll(async () => (await h.db.query(`select onboarding ? 'sops_read' as t from ops.memberships where id=$1`, [leaver.membershipId])).rows[0].t).toBe(true);

      // The confirm dialog: nothing happens until the owner confirms.
      await page.getByRole('button', { name: 'Remove access' }).click();
      const dialog = page.getByRole('dialog', { name: 'Remove access for person-leaver' });
      await shown(dialog);
      await shown(dialog.getByText(/Not touched:.*Google Workspace, GitHub, Dokploy, Stripe, DocuSeal and WhatsApp/));
      await axe(page, 'remove-access dialog');
      const confirm = dialog.getByRole('button', { name: 'Remove access' });
      expect(await confirm.isDisabled()).toBe(true);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect((await leaver.get('/api/clients')).status).toBe(200);

      await page.getByRole('button', { name: 'Remove access' }).click();
      await dialog.getByLabel('Hand over their open tasks to').selectOption({ label: 'Leave unassigned and flag' });
      await dialog.getByLabel('Reason').fill('Synthetic contract ended');
      await dialog.getByLabel('I understand this ends their access now').check();
      await confirm.click();
      await shown(page.getByText('Access removed: 1 grant(s) revoked, 1 session(s) ended, 0 task(s) reassigned, 1 left unassigned and flagged, 0 execution grant(s) revoked, 0 workflow run(s) cancelled.'));
      await shown(page.getByRole('heading', { name: 'Left unassigned when access was removed' }));
      expect((await leaver.get('/api/clients')).status).toBe(401);
      await axe(page, 'person page after removal');
      await page.goto(`${ORIGIN}/app/team`);
      await shown(page.getByRole('heading', { name: 'Tasks flagged after access removal' }));
      await ctx.close();
    }
  }, 90_000);

  it('owner sees the Audit and System sections on Team, accessible; denied events are listed (desktop)', async () => {
    // Its own owner account: sign-in attempts are rate limited per account.
    const oa = await h.user('owner-audit@ui.test', 'owner');
    // Make sure a denied event exists, without relying on earlier tests: a staff member opens a company they have no grant for.
    const cid = (await oa.post('/api/clients', { name: 'Audit Denied Co' })).body.id;
    const outsider = await h.user(`audit-outsider-${randomUUID().slice(0, 8)}@ui.test`, 'staff');
    expect((await outsider.get(`/api/clients/${cid}`)).status).toBe(404);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='client.access' and outcome='denied' and subject_id=$1`, [cid])).rows[0].n).toBe(1);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner-audit@ui.test');
    await page.goto(`${ORIGIN}/app/team/integrations`);
    await shown(page.getByRole('heading', { name: 'Audit' }));
    await shown(page.getByRole('heading', { name: 'System' }));
    await shown(page.getByText(/applied · 0 pending/));
    await page.getByLabel('Outcome').selectOption('denied');
    await page.getByRole('table').filter({ hasText: 'Outcome' }).first().waitFor();
    await axe(page, 'team audit and system (desktop)');
    await ctx.close();
  }, 60_000);

  it('adaptive questionnaire: preview, live "required if", and the Question modules list (desktop)', async () => {
    // Its own owner account: sign-in attempts are rate limited per account.
    const o = await h.user('owner-aq@ui.test', 'owner');
    await o.stepUp();
    // Fixture approval of the seeded generic modules, as the owner would do.
    for (const m of (await o.get('/api/question-modules')).body) {
      const s = (await o.post(`/api/question-modules/${m.id}/submit`, {})).body;
      expect((await o.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: s.contentHash })).body.status).toBe('approved');
    }
    const lead = (await o.post('/api/leads', { businessName: 'Sauna Co', contactName: 'Sam', contactEmail: 'sam@sauna-ui.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    expect((await o.put(`/api/clients/${conv.clientId}/profile`, { basedOnVersion: null, businessName: 'Sauna Co', industryText: 'mobile sauna rental', stageSituations: ['idea'] })).status).toBe(200);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner-aq@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/client/${conv.clientId}`);
    await page.getByText(/^Adaptive questionnaire:/).first().click();
    await shown(page.getByText(/questions from 5 approved modules/));
    await page.getByRole('button', { name: 'Fill in with the client' }).click();
    const site = page.getByRole('group', { name: /Do you have a website\?/ });
    await shown(site);
    expect(await page.getByLabel(/Website address/).count()).toBe(0);
    await site.getByLabel('Yes').check();
    await shown(page.getByLabel('Website address (required)'));
    await axe(page, 'adaptive questionnaire (desktop)');
    await page.goto(`${ORIGIN}/app/team/academy`);
    await shown(page.getByRole('heading', { name: 'Question modules' }));
    await shown(page.getByText(/how-you-make-money/));
    await ctx.close();
  }, 60_000);

  it('client portal shows only its own company and is accessible (phone)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'client@ui.test', '/portal.html');
    await shown(page.getByRole('heading', { name: 'Portal Bakery', level: 1 }));
    await axe(page, 'portal');
    // The internal app redirects a client to the portal.
    await page.goto(ORIGIN + '/');
    await page.waitForURL(/portal\.html/);
    await ctx.close();
  }, 60_000);

  it('client portal renders a sent proposal with its line items and plan, and accepts it (phone and desktop)', async () => {
    const o = await h.user('owner4@ui.test', 'owner');
    const cid = (await o.post('/api/clients', { name: 'Proposal Pottery' })).body.id;
    await h.user('potter@ui.test', 'client', { clientId: cid });
    const eid = (await o.post(`/api/clients/${cid}/engagements`, { title: 'Website rebuild' })).body.id;
    const pr = (await o.post(`/api/engagements/${eid}/proposals`, { currency: 'usd', scope: 'A new site with online booking.', lineItems: [{ description: 'Website rebuild', quantity: 1, unitMinor: 240_000 }, { description: 'Monthly SEO', quantity: 3, unitMinor: 50_000 }], paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }] })).body;
    expect(pr.id).toBeTruthy();
    // Owner approval is covered in lifecycle.test.ts; mark it approved and sent here so the screen itself is tested.
    await h.db.query(`update ops.proposal_versions set status='sent', approved_hash=content_hash where id=$1`, [pr.id]);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'potter@ui.test', '/portal.html');
      await shown(page.getByRole('heading', { name: 'Proposal Pottery', level: 1 }));
      // Interface v3: proposals and payments are on the portal's Billing tab.
      await page.getByRole('link', { name: 'Open Billing' }).click();
      await shown(page.getByRole('heading', { name: 'Billing', level: 1 }));
      await shown(page.getByText('Website rebuild × 1 — $2,400.00'));
      await shown(page.getByText('Monthly SEO × 3 — $1,500.00'));
      await shown(page.getByRole('heading', { name: 'Payment plan' }));
      await shown(page.getByText('Balance: 50%, due 30 days after you sign the agreement'));
      await axe(page, `portal with proposal (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByRole('button', { name: 'Accept this proposal' }).click();
        await shown(page.getByText('Thank you — accepted. We will send the agreement next.'));
      }
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }
    expect((await h.db.query(`select status from ops.proposal_versions where id=$1`, [pr.id])).rows[0].status).toBe('accepted');
  }, 90_000);

  it('client portal shows proposal options with server totals; the client picks one to accept (phone and desktop)', async () => {
    // DEV-132. Synthetic catalog, approved through the real owner queue.
    const o = await h.user('owner5@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'synthetic_ui', title: 'Synthetic UI services' });
    const item = async (code: string, name: string, price: number) => {
      const r = (await o.post('/api/catalog/items', { code, name, familyKey: 'synthetic_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic', priceMinMinor: price, priceMaxMinor: price } })).body;
      await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
      await decide('catalog_version', r.versionId);
      return r.versionId as string;
    };
    const site = await item('UI-SITE', 'Website rebuild', 240_000);
    const seo = await item('UI-SEO', 'Monthly SEO', 50_000);
    const cid = (await o.post('/api/clients', { name: 'Options Orchard' })).body.id;
    await h.user('orchard@ui.test', 'client', { clientId: cid });
    const eid = (await o.post(`/api/clients/${cid}/engagements`, { title: 'Growth plan' })).body.id;
    const pr = (await o.post(`/api/engagements/${eid}/proposal-options`, { currency: 'usd', scope: 'Pick the plan that fits.', paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }],
      options: [{ name: 'Essential', summary: 'Just the site.', lines: [{ catalogVersionId: site, quantity: 1 }] }, { name: 'Growth', lines: [{ catalogVersionId: site, quantity: 1 }, { catalogVersionId: seo, quantity: 3 }] }] })).body;
    expect(pr.options.map((x: any) => x.totalMinor)).toEqual([240_000, 390_000]);
    expect((await o.post(`/api/proposals/${pr.id}/submit`, {})).status).toBe(200);
    await decide('proposal', pr.id);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'orchard@ui.test', '/portal.html');
      await shown(page.getByRole('heading', { name: 'Options Orchard', level: 1 }));
      // Interface v3: proposals and payments are on the portal's Billing tab.
      await page.getByRole('link', { name: 'Open Billing' }).click();
      await shown(page.getByRole('heading', { name: 'Billing', level: 1 }));
      await shown(page.getByRole('heading', { name: 'Essential — $2,400.00' }));
      await shown(page.getByRole('heading', { name: 'Growth — $3,900.00' }));
      await shown(page.getByText('Monthly SEO × 3 — $1,500.00'));
      await shown(page.getByText('Deposit $1,950.00 · Balance $1,950.00 (30 days after you sign)'));
      expect(await page.getByRole('button', { name: 'Choose an option to accept' }).isDisabled()).toBe(true);
      await axe(page, `portal with options (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByRole('radio', { name: /Growth/ }).check();
        await page.getByRole('button', { name: 'Accept Growth' }).click();
        await shown(page.getByText('Thank you — you accepted Growth. We will send the agreement next.'));
        await shown(page.getByText('your choice'));
        await axe(page, 'portal after accepting an option (desktop)');
      }
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }
    const row = (await h.db.query(`select status, accepted_option, total_minor from ops.proposal_versions where id=$1`, [pr.id])).rows[0];
    expect(row).toMatchObject({ status: 'accepted', accepted_option: 'option-2' });
    expect(Number(row.total_minor)).toBe(390_000);
  }, 90_000);

  it('one proposal builder: package terms, a price adjustment and a custom line; the client sees what is included (390 and 1440, light and dark)', async () => {
    const o = await h.user('owner-builder@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string, extra: Record<string, unknown> = {}) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      return (await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, ...extra })).body;
    };
    await o.post('/api/catalog/families', { key: 'synthetic_builder', title: 'Synthetic builder services' });
    const r = (await o.post('/api/catalog/items', { code: 'UB-START', name: 'Starter website', familyKey: 'synthetic_builder', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic', priceMinMinor: 50_000, priceMaxMinor: 50_000, terms: { summary: 'A one-page site', deliverables: ['One page', 'Contact form'], exclusions: ['Logo design'], turnaroundMinDays: 5, turnaroundMaxDays: 7, revisionRounds: 2, feeType: 'one_time' } } })).body;
    await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
    expect((await decide('catalog_version', r.versionId)).status).toBe('approved');
    const cid = (await o.post('/api/clients', { name: 'Builder Bakery' })).body.id;
    await o.post(`/api/clients/${cid}/contacts`, { fullName: 'Bea', email: 'bea@bakery.example', isPrimary: true });
    await h.user('bea@bakery.example', 'client', { clientId: cid });
    await o.post(`/api/clients/${cid}/engagements`, { title: 'Quick Win' });
    const shot = async (page: Page, name: string, width: number) => {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        expect(await page.evaluate(() => { const d = (globalThis as any).document.documentElement; return d.scrollWidth - d.clientWidth; }), `${name} ${width} ${scheme}`).toBeLessThanOrEqual(0);
        await axe(page, `${name} ${width} ${scheme}`);
        await page.screenshot({ path: join(process.cwd(), 'test-results', `${name}-${width}-${scheme}.png`), fullPage: true }).catch(() => {});
      }
      await page.emulateMedia({ colorScheme: 'light' });
    };
    let proposalId = '';
    for (const width of [390, 1440]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'owner-builder@ui.test');
      await page.goto(`${ORIGIN}/app/outreach/client/${cid}`);
      await page.getByText('Proposal, agreement and payment').click();
      await page.getByLabel('Add a catalog service to option 1').selectOption({ label: 'Starter website (UB-START) · $500.00 per flat' });
      await page.getByRole('button', { name: 'Add line' }).click();
      await page.getByRole('button', { name: 'Adjust price: Starter website (UB-START)' }).click();
      const dlg = page.getByRole('dialog', { name: 'Adjust the price: Starter website (UB-START)' });
      await dlg.getByLabel('Discount (%)').fill('10');
      await dlg.getByLabel('Reason (team only; recorded)').fill('Launch week');
      await dlg.getByRole('button', { name: 'Apply' }).click();
      await shown(page.getByText('discount 10%: needs owner confirmation'));
      await page.getByText('Add a custom line to option 1').click();
      await page.getByLabel('Custom service name (option 1)').fill('Care plan');
      await page.getByLabel('Price (option 1)').fill('150');
      await page.getByLabel('Fee type (option 1)').selectOption('recurring');
      await page.getByLabel(/Why it isn.t a catalog service \(option 1/).fill('Retainer for this client');
      await page.getByRole('button', { name: 'Add custom line' }).click();
      await page.getByLabel('What the client gets across all options').fill('A starter site, then monthly care.');
      await page.getByRole('button', { name: 'Reprice on the server' }).click();
      await shown(page.getByText(/\$450\.00 up front, then \$150\.00 per month \(billed separately\)/));
      await shot(page, 'proposal-builder', width);
      if (width === 1440) {
        await page.getByRole('button', { name: 'Save proposal with options' }).click();
        await shown(page.getByText('Proposal with options saved as a draft.'));
        proposalId = (await h.db.query(`select p.id from ops.proposal_versions p join ops.engagements e on e.id=p.engagement_id where e.client_id=$1`, [cid])).rows[0].id;
      }
      expect(errors, `page errors (${width})`).toEqual([]);
      await ctx.close();
    }
    expect((await o.post(`/api/proposals/${proposalId}/submit`, {})).status).toBe(200);
    expect((await decide('proposal', proposalId, { confirmPriceLines: ['option-1/line-1', 'option-1/line-2'] })).status).toBe('approved');
    for (const width of [390, 1440]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      await signIn(page, 'bea@bakery.example', '/portal.html');
      await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Billing' }).click();
      await shown(page.getByRole('heading', { name: 'Essential — $450.00' }));
      await shown(page.getByText('Then $150.00 a month, billed separately once your project is live.'));
      await shown(page.getByText('(includes a $50.00 discount)'));
      await page.getByText('What’s included').first().click();
      await shown(page.getByText('Turnaround: 5–7 days'));
      await shown(page.getByText('Revisions: 2 rounds'));
      expect(await page.locator('main').innerText()).not.toMatch(/Launch week|Retainer for this client/);
      await shot(page, 'portal-proposal-terms', width);
      await ctx.close();
    }
  }, 120_000);

  it('project page: "Generate draft plan", then the dependency list and the blocked reason (desktop)', async () => {
    // DEV-140/141 (after the Task Desk test, which counts catalog items). Setup through the API with a new owner (sign-ins are rate limited per user).
    const o = await h.user('owner-plan@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'plan_ui', title: 'Synthetic plan UI services' });
    const r = (await o.post('/api/catalog/items', { code: 'UI-PLAN', name: 'Website rebuild', familyKey: 'plan_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic', priceMinMinor: 100_000, priceMaxMinor: 100_000, workflow: [{ key: 'brief', title: 'Site brief', role: 'manager' }, { key: 'build', title: 'Build site', role: 'web_builder', capabilities: ['web_build'] }] } })).body;
    await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
    await decide('catalog_version', r.versionId);
    const lead = (await o.post('/api/leads', { businessName: 'Plan Pantry', contactEmail: 'pp@planpantry.example', contactName: 'Pip' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pr = (await o.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: r.versionId, quantity: 1 }] }] })).body;
    await o.post(`/api/proposals/${pr.id}/submit`, {});
    await decide('proposal', pr.id);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [pr.id])).rows[0].content_hash;
    expect((await o.post(`/api/proposals/${pr.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' })).status).toBe(200);
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Plan Pantry scaling',$4) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, o.membershipId])).rows[0].id;
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner-plan@ui.test');
    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await page.getByRole('button', { name: 'Generate draft plan' }).click();
    await shown(page.getByText('Draft plan revision 1 generated with 2 tasks.'));
    await page.getByRole('button', { name: 'Submit for approval' }).first().click();
    await shown(page.getByText('Sent to the owner for approval.'));
    const plan = (await h.db.query(`select id from ops.plan_versions where project_id=$1`, [pid])).rows[0].id;
    await decide('plan', plan);
    await page.reload();
    const deps = page.getByRole('list', { name: 'Task dependencies' });
    await shown(deps.getByText('Depends on: Site brief (todo)'));
    await shown(deps.getByText('Blocked: waiting for “Site brief”'));
    await shown(deps.getByText(/Role: web_builder · Capabilities: web_build/));
    await shown(page.getByRole('list', { name: 'Timeline' }).getByText(/Approval: Plan revision 1/));
    await shown(page.getByText('0 of 2 tasks done (0%)'));
    await axe(page, 'project progress and dependencies (desktop)');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 90_000);

  it('project page: "Do this with Task Desk" on a generated task pre-fills the run dialog and links the task; Overview shows the D-29 notice (desktop)', async () => {
    // Setup through the API with a new owner (sign-ins are rate limited per user).
    const o = await h.user('owner-link@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'link_ui', title: 'Synthetic linked UI services' });
    const r = (await o.post('/api/catalog/items', { code: 'UI-LINK', name: 'Booking page', familyKey: 'link_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic', priceMinMinor: 50_000, priceMaxMinor: 50_000, executionModes: ['owner_manual', 'human_delegate', 'ai_agent'], workflow: [{ key: 'setup', title: 'Set up booking page' }] } })).body;
    await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
    await decide('catalog_version', r.versionId);
    const lead = (await o.post('/api/leads', { businessName: 'Link Larder', contactEmail: 'll@linklarder.example', contactName: 'Lin' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pr = (await o.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: r.versionId, quantity: 1 }] }] })).body;
    await o.post(`/api/proposals/${pr.id}/submit`, {});
    await decide('proposal', pr.id);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [pr.id])).rows[0].content_hash;
    expect((await o.post(`/api/proposals/${pr.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' })).status).toBe(200);
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Link Larder launch',$4) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, o.membershipId])).rows[0].id;
    const g = (await o.post(`/api/projects/${pid}/plan/generate`, {})).body;
    await o.post(`/api/plans/${g.id}/submit`, {});
    await decide('plan', g.id);
    const task = (await h.db.query(`select id from ops.tasks where project_id=$1 and origin_ref='ui-link-setup'`, [pid])).rows[0];
    const tasksBefore = (await h.db.query(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).rows[0].n;
    // Five approved diagnostics for real (synthetic, non-practice) companies reach the D-29 checkpoint.
    const before = (await o.get('/api/diagnostics/checkpoint')).body.count as number;
    for (let i = before; i < 5; i += 1) {
      const l = (await o.post('/api/leads', { businessName: `Diag Deli ${i}`, contactEmail: `dd${i}@diagdeli${i}.example`, contactName: `Di ${i}` })).body;
      const c = (await o.post(`/api/leads/${l.id}/convert`, {})).body;
      await o.put(`/api/clients/${c.clientId}/profile`, { basedOnVersion: null, businessName: `Diag Deli ${i}`, industryText: 'synthetic food', stageSituations: ['healthy_growth'] });
      const d = (await o.post(`/api/engagements/${c.engagementId}/diagnostics`, {})).body;
      await o.post(`/api/diagnostics/${d.id}/findings`, { dimension: 'web_presence', kind: 'problem', statement: 'Synthetic: no booking page.', evidenceLabel: 'verified' });
      await o.post(`/api/diagnostics/${d.id}/submit`, {});
      await decide('diagnostic', d.id);
    }
    expect((await o.get('/api/diagnostics/checkpoint')).body.reached).toBe(true);

    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner-link@ui.test');
    // Approvals and inbox: the owner-only D-29 notice, a notice with a link to the evidence and no switch.
    await page.goto(`${ORIGIN}/app/overview/inbox`);
    const notice = page.getByRole('region', { name: 'Decision to review (D-29)' });
    await shown(notice.getByText(/Five diagnostics done: review the evidence and decide whether diagnostics should be required \(D-29\)/));
    await notice.getByRole('link', { name: 'Review the evidence' }).click();
    await shown(notice.getByRole('cell', { name: 'Diag Deli 4' }));
    expect(await notice.getByRole('checkbox').count()).toBe(0);
    expect(await notice.getByRole('switch').count()).toBe(0);
    expect(await notice.getByRole('button').count()).toBe(0);
    await axe(page, 'overview with the D-29 notice (desktop)');

    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await page.getByRole('button', { name: 'Do this with Task Desk' }).click();
    const dialog = page.getByRole('dialog');
    await shown(dialog.getByRole('heading', { name: 'Do this with Task Desk: UI-LINK' }));
    // Options load asynchronously: wait for the pre-selected value rather than reading once.
    await expect.poll(() => dialog.getByRole('combobox', { name: /^Company/ }).inputValue(), { timeout: 10_000 }).toBe(conv.clientId);
    // Options load asynchronously: wait for the pre-selected value rather than reading once.
    await expect.poll(() => dialog.getByRole('combobox', { name: /^Project/ }).inputValue(), { timeout: 10_000 }).toBe(pid);
    expect(await dialog.getByRole('textbox', { name: 'Task' }).inputValue()).toBe('Set up booking page');
    for (const name of ['Do it myself', 'Delegate', 'Assign to agent']) await shown(dialog.getByRole('radio', { name }));
    expect(await dialog.getByRole('radio', { name: 'Do it myself' }).isChecked()).toBe(true);
    await axe(page, 'task desk run dialog from a plan task (desktop)');
    await dialog.getByRole('button', { name: 'Start' }).click();
    await shown(dialog.getByText('Started on the existing task.'));
    await dialog.getByRole('button', { name: 'Close' }).click();
    const runs = (await h.db.query(`select r.task_id, r.mode from ops.workflow_runs r join ops.catalog_items i on i.id=r.catalog_item_id where i.code='UI-LINK'`)).rows;
    expect(runs).toEqual([{ task_id: task.id, mode: 'owner_manual' }]);
    expect((await h.db.query(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).rows[0].n).toBe(tasksBefore);
    expect(errors).toEqual([]);
    await ctx.close();
  }, 120_000);

  it('an older questionnaire link opens the one-question-at-a-time page without an account', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    // Links sent before the new page point at portal.html#/q/<token>; the same token opens questionnaire.html.
    const resp = await page.goto(`${ORIGIN}/portal.html#/q/${qToken}`);
    expect(resp!.headers()['content-security-policy']).toMatch(/script-src 'self'/);
    await page.waitForURL(`${ORIGIN}/questionnaire.html#/q/${qToken}`);
    await shown(page.getByRole('heading', { name: 'Business questionnaire', level: 1 }));
    await axe(page, 'questionnaire (older link)');
    await ctx.close();
  }, 60_000);

  it('Partner Login: the owner sets a private password, then signs in by username and reaches every section (phone)', async () => {
    const { claimUrl } = await bootstrapOwner(h.db, ORIGIN, 'mbm-ui-owner', 'Made by Marq UI', 'zebra@ui.test', 24, 'fluffyzebra');
    const password = `Pw-${randomUUID()}`; // generated per run, never a fixed value
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(claimUrl);
    await shown(page.getByRole('heading', { name: 'Set up your account' }));
    await shown(page.getByText('fluffyzebra'));
    await axe(page, 'account setup (phone)');
    await page.getByLabel(/^Email address/).fill('zebra@ui.test');
    await page.getByLabel(/^New password/).fill(password);
    await page.getByLabel('Confirm new password').fill(password);
    const enroll = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/mfa/enroll'));
    await page.getByRole('button', { name: 'Create account' }).click();
    const factorId = (await (await enroll).json()).factorId as string;
    await shown(page.getByText(/Setup key/));
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await shown(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), / , level: 1 }));
    // Every section through the phone menu drawer, with the active one marked.
    for (const [tab, name, path, heading] of [['Sales', 'Pipeline', 'outreach/pipeline', 'Outreach'], ['Clients', 'Client profiles', 'onboarding', 'Onboarding'], ['Clients', 'Studio', 'studio', 'Studio'], ['Clients', 'Projects', 'projects', 'Projects'], ['Management', 'Billing & pricing', 'billing', 'Billing'], ['Workforce', 'People', 'team', 'Team'], ['Management', 'Analytics', 'analytics', 'Analytics']]) {
      await goTo(page, tab, name);
      await page.waitForURL(`${ORIGIN}/app/${path}`);
      await shown(page.getByRole('heading', { name: heading, level: 1 }));
      await openMenu(page);
      expect(await drawerOpen(page).getByRole('navigation', { name: 'Sections' }).getByRole('link', { name, exact: true }).getAttribute('aria-current')).toBe('page');
      await page.keyboard.press('Escape');
    }
    await goTo(page, 'Home', 'Today');
    await page.waitForURL(`${ORIGIN}/app/overview`);
    // A reload keeps the session.
    await page.reload();
    await shown(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), /, level: 1 }));
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'partner-owner-phone.png'), fullPage: true }).catch(() => {});
    // Sign out (behind the profile icon) ends it: /app now sends you to /login.
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(`${ORIGIN}/login`);
    await page.goto(`${ORIGIN}/app/team`);
    await page.waitForURL(`${ORIGIN}/login?next=%2Fapp%2Fteam`);
    await shown(page.getByRole('heading', { name: 'Partner Login' }));
    await axe(page, 'login (phone)');
    // Wrong password is refused; the right one plus a code lands on the requested page.
    await page.getByLabel('Username or email').fill('fluffyzebra');
    await page.getByLabel('Password').fill(`wrong-${randomUUID()}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await shown(page.getByText('Username, email or password is incorrect.'));
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.waitForURL(`${ORIGIN}/app/team`);
    await shown(page.getByRole('heading', { name: 'Team', level: 1 }));
    await page.goto(`${ORIGIN}/login`);
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(`${ORIGIN}/login`);
    // Forgotten password: request a link, then set a new password on /reset-password.
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Username or email').fill('fluffyzebra');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await shown(page.getByText('If that account exists, a reset link is on its way'));
    const recovery = h.idp.recoveries.find((r) => r.email === 'zebra@ui.test')!.accessToken!;
    await page.goto(`${ORIGIN}/reset-password#access_token=${recovery}&type=recovery`);
    await shown(page.getByRole('heading', { name: 'Choose a new password' }));
    expect(page.url()).toBe(`${ORIGIN}/reset-password`); // token removed from the address bar
    await axe(page, 'reset password (phone)');
    const next = `Pw-${randomUUID()}`;
    await page.getByLabel(/^New password/).fill(next);
    await page.getByLabel('Confirm new password').fill(next);
    await page.getByLabel(/^Authenticator code/).fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Save new password' }).click();
    await shown(page.getByText('Your password was changed and every existing session was signed out.'));
    await ctx.close();
  }, 90_000);

  it('Billing tab: a new owner sees balances, payments and the queue, rotates and revokes a link and resolves an item; no mark-paid or refund button (desktop and phone)', async () => {
    // A new owner (the owner sign-in limiter allows 10 a minute).
    const bo = await h.user('billing-owner@ui.test', 'owner');
    const lead = (await bo.post('/api/leads', { businessName: 'Billing UI Co', contactEmail: 'b@billing-ui.example', contactName: 'Bea' })).body;
    const conv = (await bo.post(`/api/leads/${lead.id}/convert`, {})).body;
    const p = (await bo.post(`/api/engagements/${conv.engagementId}/proposals`, { currency: 'USD', scope: 'Work', lineItems: [{ description: 'Work', quantity: 1, unitMinor: 120_000 }], paymentPlan: [{ label: 'Full', percent: 100, dueDays: 0 }] })).body;
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    await bo.post(`/api/proposals/${p.id}/submit`, {});
    const decide = async (kind: string) => {
      for (const a of ((await bo.get('/api/approvals')).body as Array<{ id: string; kind: string; subject_hash: string }>).filter((x) => x.kind === kind)) {
        await bo.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null });
      }
    };
    await decide('proposal');
    await bo.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId });
    const ag = (await bo.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' })).body;
    await decide('agreement_send');
    await h.work();
    expect((await bo.post('/api/dev/simulate/signature', { agreementId: ag.id })).status).toBe(200);
    const inst = (await h.db.query(`select i.id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [conv.engagementId])).rows[0].id;
    expect((await bo.post(`/api/installments/${inst}/pay-link`, {})).status).toBe(200);
    await h.db.query(`insert into ops.reconciliation_items (organization_id, source, kind, dedupe_key, provider_ref, currency, actual_minor, livemode) values ($1,'webhook','unmatched_event','ui:orphan','dp_ui_orphan','usd',999,false)`, [h.orgId]);

    const noMoneyButtons = async (page: Page) => expect(await page.getByRole('button', { name: /mark.*paid|refund/i }).count()).toBe(0);

    // Desktop: everything, then the three owner actions.
    let ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    let page = await ctx.newPage();
    await signIn(page, 'billing-owner@ui.test');
    await expect.poll(() => navNames(page)).toContain('Clients');
    await goTo(page, 'Management', 'Billing & pricing');
    await page.waitForURL(`${ORIGIN}/app/billing`);
    await shown(page.getByRole('heading', { name: 'Billing', level: 1 }));
    const main = page.locator('main');
    // Overview tab (brief §12): payment mode and the ledger export.
    await expect.poll(() => main.innerText()).toContain('Payments off');
    await expect.poll(() => main.getByRole('button', { name: /^Export ledger/ }).count()).toBe(1);
    await noMoneyButtons(page);
    await page.waitForLoadState('networkidle');
    await axe(page, 'billing overview (desktop)');
    // Client billing tab: balances, links and the reconciliation queue.
    await page.goto(`${ORIGIN}/app/billing/clients`);
    await expect.poll(() => main.innerText()).toContain('Balances by engagement');
    await expect.poll(() => main.getByRole('table').first().innerText()).toContain('Billing UI Co');
    await expect.poll(() => main.innerText()).toContain('dp_ui_orphan');
    await noMoneyButtons(page);
    await page.waitForLoadState('networkidle');
    await axe(page, 'billing clients (desktop)');

    await main.getByRole('button', { name: /^Resolve: unmatched event/ }).click();
    await page.getByLabel('Resolution note').fill('Test dispute, not a client');
    await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    await shown(page.getByText('Item resolved.'));
    await expect.poll(() => main.innerText()).not.toContain('dp_ui_orphan');

    await main.getByRole('button', { name: /^Revoke link: payment 1 of Billing UI Co/ }).click();
    await page.getByLabel('Reason (recorded)').fill('Client asked for a new date');
    await page.getByRole('button', { name: 'Revoke link', exact: true }).click();
    await shown(page.getByText('Pay link revoked.'));
    await expect.poll(() => main.getByRole('button', { name: /^Revoke link: payment 1 of Billing UI Co/ }).count()).toBe(0);

    await main.getByRole('button', { name: /^Rotate link: payment 1 of Billing UI Co/ }).click();
    await shown(page.getByText('New pay link issued.'));
    await expect.poll(() => page.getByLabel('New pay link (shown once)').inputValue()).toContain('/#/pay/');
    await noMoneyButtons(page);
    await axe(page, 'billing after actions (desktop)');
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'ops-billing-desktop.png'), fullPage: true }).catch(() => {});
    const actions = (await h.db.query(`select action from ops.audit_events where actor_id=$1 and outcome='succeeded' and action in ('reconciliation.resolve','pay_link.revoked','pay_link.issued') order by occurred_at`, [bo.membershipId])).rows.map((r: { action: string }) => r.action);
    expect(actions.slice(-3)).toEqual(['reconciliation.resolve', 'pay_link.revoked', 'pay_link.issued']);
    await ctx.close();

    // Phone: the same section through the "More" sheet, accessible.
    ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    page = await ctx.newPage();
    await signIn(page, 'billing-owner@ui.test');
    await expect.poll(() => navNames(page)).toContain('Clients');
    await goTo(page, 'Management', 'Billing & pricing');
    await page.waitForURL(`${ORIGIN}/app/billing`);
    await expect.poll(() => page.locator('main').innerText()).toContain('Payments off');
    await page.goto(`${ORIGIN}/app/billing/clients`);
    await expect.poll(() => page.locator('main').innerText()).toContain('Billing UI Co');
    await expect.poll(() => page.locator('main').innerText()).toContain('Nothing to reconcile.');
    await noMoneyButtons(page);
    await page.waitForLoadState('networkidle');
    await axe(page, 'billing (phone)');
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'ops-billing-phone.png'), fullPage: true }).catch(() => {});
    await ctx.close();
  }, 120_000);

  it('public site footer: "Partner Login" opens the ops sign-in page at every viewport', async () => {
    // Build the marketing site twice: once with the ops sign-in URL configured
    // (as Cloudflare/Docker builds will be) and once without (the honest
    // fallback page). Served by the site's own static handler.
    const { build } = await import('vite');
    const buildSite = async (url: string) => {
      const outDir = mkdtempSync(join(tmpdir(), 'site-'));
      if (url) process.env.VITE_PARTNER_LOGIN_URL = url;
      try {
        await build({ configFile: join(process.cwd(), 'vite.config.ts'), logLevel: 'silent', build: { outDir, emptyOutDir: true } });
      } finally {
        delete process.env.VITE_PARTNER_LOGIN_URL;
      }
      return outDir;
    };
    const serve = async (dir: string, port: number) => {
      const st = await createStaticHandler(dir);
      const srv: Server = createServer((req, res) => void st.handle(req, res));
      await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
      return srv;
    };
    const configured = await serve(await buildSite(`${ORIGIN}/login`), 3207);
    const fallback = await serve(await buildSite(''), 3199);
    try {
      for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
        const page = await ctx.newPage();
        for (const route of ['/', '/#/contact']) {
          await page.goto(`http://localhost:3207${route}`);
          const link = page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true });
          await link.scrollIntoViewIfNeeded();
          expect(await link.isVisible(), `${route} ${vp.name}`).toBe(true);
          expect(await link.getAttribute('href')).toBe(`${ORIGIN}/login`);
          const box = await link.boundingBox();
          expect(box!.height, 'tap target').toBeGreaterThanOrEqual(vp.name === 'desktop' ? 10 : 16);
          await page.screenshot({ path: join(process.cwd(), 'test-results', `site-footer-${vp.name}-${route === '/' ? 'home' : 'inner'}.png`) }).catch(() => {});
        }
        // The existing footer links are all still there.
        for (const name of ['Work', 'Services', 'About', 'How it works', 'Contact']) {
          expect(await page.getByRole('contentinfo').getByRole('link', { name, exact: true }).count(), name).toBe(1);
        }
        await page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true }).click();
        await page.waitForURL(`${ORIGIN}/login`);
        await shown(page.getByRole('heading', { name: 'Partner Login' }));
        await shown(page.getByLabel('Username or email'));
        await ctx.close();
      }
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await page.goto('http://localhost:3199/');
      const link = page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true });
      expect(await link.getAttribute('href')).toBe('#/partner-login');
      await link.click();
      await shown(page.getByRole('heading', { name: 'Partner sign-in isn’t connected on this site yet.' }));
      await ctx.close();
    } finally {
      configured.close();
      fallback.close();
    }
  }, 180_000);
});
