import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness } from './harness';

// Issue #81: on a phone (often a Home Screen launch, with no browser back
// button) every page below a top-level menu destination has a "‹ Back"
// control under the header. With in-app history it steps back; from a deep
// link it goes up to the logical parent; it never leaves the app. Real
// browser, real API, axe. Skips without a built dist-ops, Playwright or
// TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3228;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.BACK_SHOTS ?? join(process.cwd(), 'test-results');

(ready ? describe : describe.skip)('Back buttons on a phone (#81)', () => {
  let h: Harness;
  let browser: any;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    await h.user('owner@back-ui.test', 'owner');
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function phone() {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })).newPage();
    const email = 'owner@back-ui.test';
    await page.goto(ORIGIN + '/');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(/\/app\//);
    return page;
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
  const h1 = (page: any, name: string) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
  const path = (page: any) => new URL(page.url()).pathname;
  /** Follow an in-app link the way a tap on any /app link does (pushState). */
  const tapLink = (page: any, href: string) => page.evaluate((to: string) => {
    const d = (globalThis as any).document;
    const a = d.createElement('a');
    a.href = to;
    a.textContent = 'go';
    d.body.append(a);
    a.click();
    a.remove();
  }, href);

  it('deep link: Back is a 44px "Back" control that goes up to the parent, then hides on the top level', async () => {
    const page = await phone();
    await page.goto(`${ORIGIN}/app/outreach/pool`);
    await h1(page, 'Outreach');
    const back = page.getByRole('link', { name: 'Back', exact: true });
    await back.waitFor();
    const box = await back.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeLessThan(40); // top-left, under the header
    expect(box.y).toBeGreaterThan(await page.locator('.mbm-header').evaluate((e: any) => e.getBoundingClientRect().bottom - 1));
    expect(await back.textContent()).toBe('Back');
    expect(await back.getAttribute('href')).toBe('/app/outreach/find');
    await axe(page, 'Lead Pool with Back (phone)');
    await page.screenshot({ path: join(SHOTS, 'back-pool-390.png') });

    // Fresh launch: no in-app page behind, so Back goes to the parent
    // (Lead Pool -> Find leads -> Outreach) and stays in the app.
    await back.tap();
    await page.waitForURL(`${ORIGIN}/app/outreach/find`);
    await page.getByRole('heading', { name: 'Search method' }).first().waitFor();
    await page.screenshot({ path: join(SHOTS, 'back-find-390.png') });
    await page.getByRole('link', { name: 'Back', exact: true }).tap();
    await page.waitForURL(`${ORIGIN}/app/outreach`);
    await h1(page, 'Outreach');
    expect(await page.getByRole('link', { name: 'Back', exact: true }).count()).toBe(0);
    // Up-navigation replaces the entry instead of stacking one, so there is
    // still no in-app page behind this one (no bouncing child <-> parent).
    expect(await page.evaluate(() => (globalThis as any).history.state?.mbmDepth ?? 0)).toBe(0);

    // Detail routes go up to their list, skipping grouping segments.
    for (const [from, to] of [
      ['/app/outreach/client/00000000-0000-4000-8000-000000000000', '/app/outreach/companies'],
      ['/app/projects/00000000-0000-4000-8000-000000000000', '/app/projects'],
      ['/app/overview/calendar', '/app/overview'],
    ]) {
      await page.goto(ORIGIN + from);
      await page.getByRole('link', { name: 'Back', exact: true }).tap();
      await page.waitForURL(ORIGIN + to);
    }
  });

  it('with in-app history Back returns to the previous page, also from the keyboard', async () => {
    const page = await phone();
    await page.goto(`${ORIGIN}/app/billing`);
    await h1(page, 'Billing');
    expect(await page.getByRole('link', { name: 'Back', exact: true }).count()).toBe(0);
    await tapLink(page, '/app/outreach/pool');
    await page.waitForURL(`${ORIGIN}/app/outreach/pool`);
    await h1(page, 'Outreach');
    // The previous page was Billing, not the parent (Find leads): history wins.
    await page.getByRole('link', { name: 'Back', exact: true }).tap();
    await page.waitForURL(`${ORIGIN}/app/billing`);
    await h1(page, 'Billing');

    await tapLink(page, '/app/outreach/find');
    await page.waitForURL(`${ORIGIN}/app/outreach/find`);
    const back = page.getByRole('link', { name: 'Back', exact: true });
    await back.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(`${ORIGIN}/app/billing`);
    expect(path(page)).toBe('/app/billing');
  });
});
