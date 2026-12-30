import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness } from './harness';

// Interface v3, step A, in a real browser: the three role menus (owner,
// rep, client), the first-login tour for each (shown once, saved on the
// server, replayable), and the old addresses still opening the same
// screens. axe on each screen, nothing scrolls sideways, and screenshots
// at 390 and 1440 in light and dark for review. Synthetic fixtures only.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3240;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.V3_SHOTS ?? join(process.cwd(), 'test-results', 'interface-v3');

(ready ? describe : describe.skip)('interface v3 step A in a browser', () => {
  let h: Harness;
  let browser: any;
  const state: Record<string, any> = {};

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_TOURS: 'on', OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@v3-ui.test', 'owner');
    await h.user('rep@v3-ui.test', 'staff');
    const cid = (await owner.post('/api/clients', { name: 'Synthetic Summit Co' })).body.id;
    await h.user('client@v3-ui.test', 'client', { clientId: cid });
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string, path: string) {
    await page.goto(`${ORIGIN}${path}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
  }
  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const sideways = (page: any) => page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; });
  const settle = (page: any) => page.waitForFunction(() => !(globalThis as any).document.querySelector('main .spinner, main .mbm-skel, main [aria-busy="true"], main [role=status].loading'), null, { timeout: 10_000 }).catch(() => {});
  const tour = (page: any) => page.locator('dialog.mbm-tour[open]');

  /** The tour opens by itself on first sign-in; walk all five steps and finish. */
  async function walkTour(page: any, titles: string[], shot: string) {
    const d = tour(page);
    await d.waitFor();
    for (let i = 0; i < titles.length; i++) {
      expect(await d.getByRole('heading', { level: 2 }).innerText()).toBe(titles[i]);
      expect(await d.locator('.mbm-tour-step').innerText()).toBe(`Step ${i + 1} of 5`);
      if (i === 0) { await page.waitForTimeout(300); await axe(page, `${shot} tour`); await page.screenshot({ path: join(SHOTS, `${shot}-tour-1440-light.png`) }); }
      await d.getByRole('button', { name: i === titles.length - 1 ? 'Done' : 'Next' }).click();
    }
    await d.waitFor({ state: 'detached' }).catch(() => {});
    expect(await tour(page).count()).toBe(0);
  }

  it('owner: tour once, the five areas, replay from the profile menu', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    await signIn(page, 'owner@v3-ui.test', '/login?next=%2Fapp%2Foverview');
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await walkTour(page, ['Home', 'Sales', 'Clients', 'Management', 'Workforce'], 'owner');
    expect((await h.db.query(`select onboarding->'tour_owner_v1'->>'status' as s from ops.memberships where email='owner@v3-ui.test'`)).rows[0].s).toBe('done');
    expect(await page.locator('#mbm-side .mbm-rail-tabs .mbm-tab').allInnerTexts()).toEqual(['Home', 'Sales', 'Clients', 'Management', 'Workforce']);
    // Seen once: a reload does not show it again.
    await page.reload();
    await settle(page);
    await page.waitForTimeout(500);
    expect(await tour(page).count()).toBe(0);
    // Replay from the profile menu, then skip.
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('button', { name: 'Take the tour' }).click();
    await tour(page).waitFor();
    await tour(page).getByRole('button', { name: 'Skip tour' }).click();
    await tour(page).waitFor({ state: 'detached' });
    expect((await h.db.query(`select onboarding->'tour_owner_v1'->>'status' as s from ops.memberships where email='owner@v3-ui.test'`)).rows[0].s).toBe('skipped');
    // The old Call queue address opens Power Hour under Sales.
    await page.goto(`${ORIGIN}/app/outreach/calls`);
    await settle(page);
    expect(await page.locator('#mbm-side .mbm-rail-tabs .mbm-tab[aria-current]').innerText()).toBe('Sales');
    expect(await page.locator('#mbm-side .mbm-rail-sub a[aria-current=page]').innerText()).toBe('Power Hour');
    state.owner = await ctx.storageState();
    await ctx.close();
  }, 120_000);

  it('rep: their own five areas and tour', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    await signIn(page, 'rep@v3-ui.test', '/login?next=%2Fapp%2Foverview');
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await walkTour(page, ['Today', 'Power Hour', 'Follow-ups', 'My pipeline', 'Training'], 'rep');
    expect(await page.locator('#mbm-side .mbm-rail-tabs .mbm-tab').allInnerTexts()).toEqual(['Today', 'Power Hour', 'Follow-ups', 'My pipeline', 'Training']);
    // Pages outside the rep menu still open at their address with the same access as before.
    await page.goto(`${ORIGIN}/app/outreach/channel/organic_marketing`);
    await settle(page);
    expect(await page.locator('main .state.failure').count()).toBe(0);
    await page.goto(`${ORIGIN}/app/billing`);
    await page.getByText('You don’t have access to this').first().waitFor();
    state.rep = await ctx.storageState();
    await ctx.close();
  }, 120_000);

  it('client: Overview, My project, Results, Billing, Support, the tour and the old addresses', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    await signIn(page, 'client@v3-ui.test', '/portal.html');
    await page.getByRole('heading', { name: 'Synthetic Summit Co', level: 1 }).waitFor();
    await walkTour(page, ['Overview', 'My project', 'Results', 'Billing', 'Support'], 'client');
    const nav = page.getByRole('navigation', { name: 'Portal sections' });
    expect(await nav.getByRole('link').allInnerTexts()).toEqual(['Overview', 'My project', 'Results', 'Billing', 'Support']);
    await page.getByRole('link', { name: 'Open Billing' }).click();
    await page.getByRole('heading', { name: 'Billing', level: 1 }).waitFor();
    await page.getByText('No proposals or payments yet.').waitFor();
    // The Guide button replays the tour.
    await page.getByRole('button', { name: 'Guide' }).click();
    await tour(page).waitFor();
    await page.keyboard.press('Escape');
    await tour(page).waitFor({ state: 'detached' });
    // Addresses from before v3 open the renamed tabs.
    for (const [old, h1] of [['progress', 'My project'], ['numbers', 'Results'], ['help', 'Support']]) {
      await page.goto(`${ORIGIN}/portal.html#/${old}`);
      await page.getByRole('heading', { name: h1, level: 1 }).waitFor();
      expect(await nav.locator('a[aria-current=page]').innerText()).toBe(h1);
    }
    state.client = await ctx.storageState();
    await ctx.close();
  }, 120_000);

  const SCREENS: Array<[string, string, string]> = [
    ['owner', 'home', '/app/overview'],
    ['owner', 'sales', '/app/outreach/calls'],
    ['owner', 'management', '/app/scaling-map'],
    ['owner', 'workforce', '/app/team'],
    ['rep', 'today', '/app/overview'],
    ['rep', 'power-hour', '/app/outreach/calls'],
    ['client', 'overview', '/portal.html'],
    ['client', 'billing', '/portal.html#/billing'],
  ];
  for (const scheme of ['light', 'dark'] as const) {
    for (const w of [390, 1440] as const) {
      it(`screens for review: ${scheme} ${w}px, axe, no sideways scroll`, async () => {
        const problems: string[] = [];
        for (const role of ['owner', 'rep', 'client']) {
          const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: w < 700 ? 844 : 900 }, colorScheme: scheme, storageState: state[role] });
          const page = await ctx.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e: Error) => errors.push(e.message));
          for (const [r, name, path] of SCREENS.filter((s) => s[0] === role)) {
            await page.goto(`${ORIGIN}${path}`);
            await page.getByRole('heading', { level: 1 }).first().waitFor();
            await settle(page);
            await page.waitForTimeout(250);
            if (await tour(page).count()) problems.push(`${r} ${name}: tour opened again`);
            const over = await sideways(page);
            if (over > 0) problems.push(`${r} ${name}: ${over}px sideways`);
            await axe(page, `${r} ${name} ${scheme} ${w}`);
            await page.screenshot({ path: join(SHOTS, `${r}-${name}-${w}-${scheme}.png`), fullPage: false });
          }
          if (role !== 'client' && w === 390) {
            await page.getByRole('button', { name: 'Menu', exact: true }).click();
            await page.locator('dialog.mbm-drawer[open]').waitFor();
            await page.waitForTimeout(250);
            await axe(page, `${role} menu ${scheme}`);
            await page.screenshot({ path: join(SHOTS, `${role}-menu-390-${scheme}.png`) });
          }
          expect(errors, `${role} page errors`).toEqual([]);
          await ctx.close();
        }
        expect(problems).toEqual([]);
      }, 180_000);
    }
  }
});
