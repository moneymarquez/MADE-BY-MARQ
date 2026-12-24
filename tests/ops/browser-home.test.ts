import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness } from './harness';

// The approved home design at /app/home in a real browser, on real API data
// (an empty test organization, nothing invented): header, greeting, metrics,
// every section's honest empty state, the menu, profile, settings (daily
// call goal) and the AI workspace. axe on each, no sideways scroll on
// phones, and staff see no revenue. Skips without a built dist-ops,
// Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3196;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');

(ready ? describe : describe.skip)('Home dashboard in a browser', () => {
  let h: Harness;
  let browser: any;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    await h.user('owner@home-ui.test', 'owner');
    await h.user('staff@home-ui.test', 'staff');
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string) {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/home')}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(`${ORIGIN}/app/home`);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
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

  it('owner on a phone: header, real empty data, menu, settings and AI workspace', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 763 } })).newPage();
    await signIn(page, 'owner@home-ui.test');
    expect(await page.getByRole('heading', { level: 1 }).textContent()).toMatch(/^Good (morning|afternoon|evening), [A-Z][a-z]+\.$/);
    for (const s of ['Needs your attention', 'Your workforce', 'Recent activity', 'Today’s schedule', 'Active projects']) await page.getByRole('heading', { name: s }).waitFor();
    // Nothing invented: an empty organization shows zeros and honest empty rows.
    expect(await page.$$eval('.mbm-metric-value', (e: any[]) => e.map((x) => x.textContent))).toEqual(['0', '0', '20', '$0']);
    for (const t of ['You’re all caught up', 'No agents yet', 'No activity yet', 'Nothing scheduled today', 'No active projects']) await page.getByText(t).waitFor();
    expect(await page.locator('.mbm-bottom, .tabbar, .fab').count()).toBe(0);
    await noSideways(page);
    await axe(page, 'home (phone)');
    await page.screenshot({ path: join(SHOTS, 'home-390.png'), fullPage: true });

    // The header stays reachable while scrolling.
    await page.evaluate(() => { const g = globalThis as any; g.scrollTo(0, g.document.body.scrollHeight); });
    const top = await page.locator('.mbm-header').evaluate((e: any) => e.getBoundingClientRect().top);
    expect(top).toBe(0);

    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('navigation', { name: 'Sections' }).locator('summary', { hasText: 'Leads' }).waitFor();
    await axe(page, 'menu');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Your profile' }).click();
    // The dialog loads the saved goal; a slow load must not overwrite what was already typed.
    const slow = async (route: any) => { await new Promise((r) => setTimeout(r, 800)); await route.continue(); };
    await page.route('**/api/dashboard', slow);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Daily cold-call goal').fill('25');
    await page.waitForTimeout(1000);
    expect(await page.getByLabel('Daily cold-call goal').inputValue()).toBe('25');
    await page.unroute('**/api/dashboard', slow);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText(/^Saved\./).waitFor();
    await axe(page, 'settings');
    await page.keyboard.press('Escape');
    await expect.poll(async () => page.$$eval('.mbm-metric-value', (e: any[]) => e[2].textContent), { timeout: 5000 }).toBe('25');

    await page.getByRole('button', { name: 'AI workspace' }).click();
    await page.getByText('Agent actions are switched off', { exact: false }).first().waitFor();
    await axe(page, 'AI workspace');
    await page.screenshot({ path: join(SHOTS, 'home-ai-390.png') });
    await page.close();
  }, 90_000);

  it('staff get their own sales home, not the owner dashboard, with no revenue (brief §13)', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } })).newPage();
    await signIn(page, 'staff@home-ui.test');
    expect(await page.getByRole('heading', { level: 1 }).first().textContent()).toMatch(/^Good (morning|afternoon|evening), /);
    await page.getByRole('heading', { name: 'Today’s call goal' }).waitFor();
    expect(await page.locator('.mbm-metric').count()).toBe(0);
    expect(await page.locator('main').innerText()).not.toMatch(/\$\s?\d/);
    await noSideways(page);
    await axe(page, 'home (desktop, staff)');
    await page.screenshot({ path: join(SHOTS, 'home-staff-1440.png'), fullPage: true });
    await page.close();
  }, 90_000);

  it('desktop layout', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } })).newPage();
    await signIn(page, 'owner@home-ui.test');
    await page.locator('.mbm-metric-value').first().waitFor();
    const tops = await page.$$eval('.mbm-metric', (e: any[]) => e.map((x) => Math.round(x.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1); // four across
    await noSideways(page);
    await axe(page, 'home (desktop, owner)');
    await page.screenshot({ path: join(SHOTS, 'home-1440.png'), fullPage: true });
    // The AI workspace on desktop: conversations and the open conversation side by side (brief §14).
    await page.getByRole('button', { name: 'AI workspace' }).click();
    const sheet = page.locator('dialog.ai-sheet.wide[open]');
    await sheet.locator('.ai-pane-list').waitFor();
    await sheet.getByText('Choose a conversation, a War Room, a teammate or an agent on the left', { exact: false }).waitFor();
    const [list, main] = await sheet.locator('.ai-split > .ai-body').evaluateAll((els: any[]) => els.map((e) => e.getBoundingClientRect()));
    expect(main.left).toBeGreaterThanOrEqual(list.right - 1);
    expect(main.width).toBeGreaterThan(list.width);
    await axe(page, 'AI workspace (desktop)');
    await page.screenshot({ path: join(SHOTS, 'home-ai-1440.png') });
    await page.close();
  }, 90_000);
});
