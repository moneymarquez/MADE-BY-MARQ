import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// Issue #105 in a real browser: iOS 26 Liquid Glass, Light (Direction A) and
// Obsidian Dark (Direction B). Checks the theme contract (Auto follows the
// OS live, the Light/Dark override persists in localStorage `mbm-theme`, is
// applied before the app's JavaScript runs, beats the OS setting, and keeps
// both theme-color tags in step), the floating tab bar (exactly Home, Calls,
// Email, Leads; hidden on the Lead Card, where the action dock shows), the
// desktop glass rail, no sideways scroll at 375/393, and axe in both modes.
// Screenshots go to IOS26_SHOTS. Synthetic Mesa, AZ listings, fixtures only.
// Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3231;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.IOS26_SHOTS ?? join(process.cwd(), 'test-results', 'ios26');

const NAMES = ['MVP Plumbing', 'Farnsworth Heating & Cooling', 'Discount Locksmith LLC', 'Gilbert Glow Salon', 'Red Mountain Painting', 'East Valley Handyman'];
const IND = ['plumbing', 'hvac', 'locksmith', 'personal_care', 'painting', 'handyman'];
const rec = (n: number) => ({
  source: 'gmaps', release: '2026-12-20', source_id: `gmaps:${7000 + n}`, region: 'Mesa, AZ', name: NAMES[n], industry: IND[n], categories: [],
  websites: [`https://ios${n}.example/`], phones: [`+1480555${String(1900 + n)}`], socials: [], rating: 4.8, review_count: 142 - n,
  address: { freeform: `${n + 1} Main St`, locality: 'Mesa', postcode: '85201', region: 'AZ', country: 'US' }, lat: 33.41, lon: -111.83,
  attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }],
});
const PAGE = (n: number) => `<html><head><title>${NAMES[n]}</title></head><body><h1>${NAMES[n]}</h1><p>Call 480-555-${1900 + n}.</p></body></html>`;
const ok = (r: { status: number; body: any }, what: string) => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const LIGHT = 'rgb(243, 244, 246)';
const DARK = 'rgb(6, 7, 10)';

(ready ? describe : describe.skip)('#105 iOS 26 Liquid Glass, Light and Dark', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let state: any;
  let sessionId = '';

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'ios26-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612200000.ndjson'), NAMES.map((_, i) => JSON.stringify(rec(i))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 0; n < NAMES.length; n++) h.providers.state.lie.pages.set(`https://ios${n}.example/`, { finalUrl: `https://ios${n}.example/`, outcome: 'ok', status: 200, html: PAGE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner: Session = await h.user('owner@ios26.test', 'owner');
    const c = ok(await owner.post('/api/lie/searches', { name: 'East Valley trades', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: [...new Set(IND)], problemFilters: [] }), 'search');
    ok(await owner.post(`/api/lie/searches/${c.id}/runs`, { file: 'az-mesa-gmaps-202612200000.ndjson', target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    for (const card of ok(await owner.get('/api/lie/approvals?limit=200'), 'approvals').cards) ok(await owner.post(`/api/lie/approvals/${card.id}`, { decision: 'approve' }), 'approve');
    sessionId = ok(await owner.post('/api/lie/sessions', { size: 3, idempotencyKey: key() }), 'session').id;
    browser = await pw!.chromium.launch();
    // Sign in once through the real form; every context reuses the session cookie.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/overview')}`);
    await page.getByLabel('Email').fill('owner@ios26.test');
    await page.getByLabel('Password').fill('pw-owner@ios26.test');
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
    await page.waitForURL(`${ORIGIN}/app/overview`);
    state = await ctx.storageState();
    await ctx.close();
  }, 180_000);
  afterAll(async () => { await browser?.close(); await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const bg = (page: any) => page.evaluate(() => (globalThis as any).getComputedStyle((globalThis as any).document.documentElement).backgroundColor);
  const themeColors = (page: any) => page.evaluate(() => Array.from((globalThis as any).document.querySelectorAll('meta[name="theme-color"]')).map((m: any) => m.getAttribute('content')));
  const sideways = (page: any) => page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; });
  const settle = async (page: any) => {
    await page.locator('main [role=status]').first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    await page.waitForLoadState('networkidle');
  };

  it('Auto follows the OS live; the override persists, applies before the app loads and beats the OS', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, colorScheme: 'dark', storageState: state, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/app/overview`);
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    // Auto: no attribute, dark canvas, media-specific theme colours.
    expect(await page.evaluate(() => (globalThis as any).document.documentElement.getAttribute('data-theme'))).toBeNull();
    expect(await bg(page)).toBe(DARK);
    expect(await themeColors(page)).toEqual(['#E6EEF9', '#06070A']);
    expect(await page.evaluate(() => (globalThis as any).document.querySelector('meta[name="viewport"]').content)).toContain('viewport-fit=cover');
    // iOS switches appearance: applies live, no reload.
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => bg(page)).toBe(LIGHT);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => bg(page)).toBe(DARK);

    // The control lives in the profile menu (and Settings): Light applies at once.
    await page.getByRole('button', { name: 'Your profile' }).click();
    const group = page.getByRole('dialog').getByRole('radiogroup', { name: 'Appearance' });
    expect(await group.getByRole('radio').count()).toBe(3);
    await page.screenshot({ path: join(SHOTS, 'appearance-control-dark-390.png') });
    await group.getByRole('radio', { name: 'Light' }).check();
    expect(await page.evaluate(() => (globalThis as any).document.documentElement.getAttribute('data-theme'))).toBe('light');
    expect(await page.evaluate(() => (globalThis as any).localStorage.getItem('mbm-theme'))).toBe('light');
    await expect.poll(() => bg(page)).toBe(LIGHT); // override beats the dark OS setting
    expect(await themeColors(page)).toEqual(['#E6EEF9', '#E6EEF9']);
    await page.screenshot({ path: join(SHOTS, 'appearance-control-light-390.png') });

    // Reload with the app's JavaScript held back: the saved theme is already on
    // <html> from /theme-boot.js, so there is no flash of the OS theme.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    await page.route('**/assets/*.js', async (route: any) => { await held; await route.continue(); });
    const nav = page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => (globalThis as any).document.body !== null);
    expect(await page.evaluate(() => ({ t: (globalThis as any).document.documentElement.getAttribute('data-theme'), root: (globalThis as any).document.getElementById('root')?.childElementCount }))).toEqual({ t: 'light', root: 0 });
    expect(await themeColors(page)).toEqual(['#E6EEF9', '#E6EEF9']);
    release();
    await nav;
    await page.unroute('**/assets/*.js');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    expect(await bg(page)).toBe(LIGHT);

    // Dark override under a light OS, then back to Auto restores the media colours.
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByRole('button', { name: 'Your profile' }).click();
    await page.getByRole('dialog').getByRole('radio', { name: 'Dark' }).check();
    await expect.poll(() => bg(page)).toBe(DARK);
    expect(await themeColors(page)).toEqual(['#06070A', '#06070A']);
    await page.getByRole('dialog').getByRole('radio', { name: 'Auto' }).check();
    await expect.poll(() => bg(page)).toBe(LIGHT);
    expect(await themeColors(page)).toEqual(['#E6EEF9', '#06070A']);
    expect(await page.evaluate(() => (globalThis as any).localStorage.getItem('mbm-theme'))).toBe('auto');
    await ctx.close();
  }, 120_000);

  const SCREENS: Array<[string, string, string]> = [
    ['home', '/app/overview', 'Home'],
    ['calls', '/app/outreach/calls', 'Sales'],
    ['leadcard', '', 'detail'],
    ['email', '/app/outreach/channel/business_prospecting', 'Sales'],
    ['leads', '/app/outreach/pool', 'Sales'],
    ['outreach', '/app/outreach', 'Sales'],
    ['billing', '/app/billing', 'Management'],
    ['team', '/app/team', 'Workforce'],
    ['analytics', '/app/analytics', 'Management'],
    ['studio', '/app/studio', 'Clients'],
    ['inquiries', '/app/outreach/channel/website_inquiries', 'Sales'],
    ['social', '/app/outreach/channel/organic_marketing', 'Management'],
  ];
  for (const scheme of ['light', 'dark'] as const) {
    for (const w of [390, 1440] as const) {
      it(`${scheme} ${w}px: tab bar or rail, dock on the Lead Card, no sideways scroll, axe`, async () => {
        const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: w < 700 ? 852 : 900 }, colorScheme: scheme, storageState: state });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e: Error) => errors.push(e.message));
        const problems: string[] = [];
        for (const [name, path, tab] of SCREENS) {
          await page.goto(`${ORIGIN}${path || `/app/outreach/call/${sessionId}`}`);
          await settle(page);
          if (name === 'leadcard') await page.getByText(/Prospect 1 of 3/).waitFor();
          else await page.getByRole('heading', { level: 1 }).first().waitFor();
          expect(await bg(page)).toBe(scheme === 'dark' ? DARK : LIGHT);
          const over = await sideways(page);
          if (over > 0) problems.push(`${name}: ${over}px sideways`);
          const bar = page.locator(w < 1100 ? '.mbm-tabbar' : '.mbm-rail-tabs');
          if (tab === 'detail') {
            if (await page.locator('.mbm-tabbar').count()) problems.push('tab bar shown on the Lead Card');
            const dock = page.locator('.mbm-dock');
            expect(await dock.count(), 'dock on the Lead Card').toBe(1);
            expect((await dock.innerText()).replace(/\s+/g, ' ')).toMatch(/No answer.*Not interested.*Do not call.*Book meeting.*Client profile/);
          } else {
            expect(await bar.locator('.mbm-tab').allInnerTexts()).toEqual(['Home', 'Sales', 'Clients', 'Management', 'Workforce']);
            const current = await bar.locator('.mbm-tab[aria-current]').allInnerTexts();
            expect(current, `${name} active tab`).toEqual([tab]);
          }
          if (w < 1100) {
            // The last item clears the floating bar: the main column's bottom padding is at least the bar.
            const pad = await page.locator('main').evaluate((el: any) => parseFloat((globalThis as any).getComputedStyle(el).paddingBottom));
            expect(pad, `${name} bottom padding`).toBeGreaterThanOrEqual(tab === 'detail' ? 72 + 24 : 66 + 24);
          }
          await axe(page, `${name} ${scheme} ${w}`);
          await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${w}.png`), fullPage: false });
        }
        expect(problems).toEqual([]);
        expect(errors).toEqual([]);
        await ctx.close();
      }, 240_000);
    }
  }

  it('375px and 393px: nothing clipped sideways on the four mockup screens', async () => {
    for (const w of [375, 393]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: 812 }, storageState: state });
      const page = await ctx.newPage();
      for (const path of ['/app/overview', '/app/outreach/calls', `/app/outreach/call/${sessionId}`, '/app/outreach/channel/business_prospecting']) {
        await page.goto(ORIGIN + path);
        await settle(page);
        expect(await sideways(page), `${path} at ${w}`).toBeLessThanOrEqual(0);
      }
      await ctx.close();
    }
  }, 120_000);

  it('signed-out Partner Login in both modes', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      for (const w of [390, 1440]) {
        const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: w < 700 ? 852 : 900 }, colorScheme: scheme });
        const page = await ctx.newPage();
        await page.goto(`${ORIGIN}/login`);
        await page.getByLabel('Email').waitFor();
        expect(await bg(page)).toBe(scheme === 'dark' ? DARK : LIGHT);
        await axe(page, `login ${scheme} ${w}`);
        await page.screenshot({ path: join(SHOTS, `login-${scheme}-${w}.png`) });
        await ctx.close();
      }
    }
  }, 120_000);

  it('iPad Pro landscape (1366): compact rail tabs, no duplicate Overview, Today block without gaps', async () => {
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 1024 }, colorScheme: theme, storageState: state, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await page.goto(`${ORIGIN}/app/overview`);
      await page.locator('.mbm-today .mbm-row-card').first().waitFor();
      await settle(page);
      const side = page.locator('#mbm-side');
      const tabs = side.locator('.mbm-rail-tabs .mbm-tab');
      expect(await tabs.count()).toBe(5);
      const boxes = await Promise.all((await tabs.all()).map((t: any) => t.boundingBox()));
      // Home is open: its three pages sit under it, then the other tabs follow closely.
      expect(await side.locator('.mbm-rail-sub a').allInnerTexts()).toEqual(['Today', 'Approvals & inbox', 'Calendar']);
      for (let i = 2; i < boxes.length; i++) expect(boxes[i].y - boxes[i - 1].y).toBeLessThan(60);
      expect(await side.getByRole('link', { name: 'Overview', exact: true }).count()).toBe(0);
      // Pointing at Sales with a mouse shows its pages beside the rail.
      await side.getByRole('link', { name: 'Sales', exact: true }).hover();
      const fly = page.locator('.mbm-flyout');
      await fly.waitFor();
      expect(await fly.locator('a').allInnerTexts()).toEqual(['Power Hour', 'Follow-ups', 'Pipeline', 'Lead pool', 'Approve new leads', 'Find leads', 'Cold email', 'Website inquiries', 'Scorecard', 'Pitches']);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(SHOTS, `menu-flyout-${theme}-1366.png`) });
      await fly.getByRole('link', { name: 'Approve new leads' }).click();
      await page.waitForURL(/\/app\/outreach\/approve$/);
      await page.locator('#ap-h').waitFor();
      expect(await side.locator('.mbm-rail-sub a[aria-current=page]').innerText()).toBe('Approve new leads');
      await axe(page, `approve ${theme} 1366`);
      await page.goto(`${ORIGIN}/app/overview`);
      await page.locator('.mbm-today .mbm-row-card').first().waitFor();
      await settle(page);
      // The rings card ends level with the right column (no empty gap), and Up next sits below both.
      const rings = await page.locator('.mbm-today > .mbm-rings').boundingBox();
      const email = await page.locator('.mbm-today > .mbm-row-card').boundingBox();
      expect(Math.abs((rings.y + rings.height) - (email.y + email.height))).toBeLessThan(4);
      const next = page.locator('.mbm-today > .mbm-next');
      if (await next.count()) expect((await next.boundingBox()).y).toBeGreaterThan(rings.y + rings.height);
      // No empty score badges.
      for (const b of await page.locator('.mbm-today .mbm-score').all()) expect((await b.innerText()).trim()).not.toBe('');
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await axe(page, `home ${theme} 1366`);
      // Phone: five tabs in the bar, the open tab's pages as pills, the ☰ menu as five groups.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${ORIGIN}/app/outreach/calls`);
      await settle(page);
      expect(await page.locator('.mbm-subnav a').allInnerTexts()).toEqual(['Power Hour', 'Follow-ups', 'Pipeline', 'Lead pool', 'Approve new leads', 'Find leads', 'Cold email', 'Website inquiries', 'Scorecard', 'Pitches']);
      expect(await page.locator('.mbm-subnav a[aria-current=page]').innerText()).toBe('Power Hour');
      await page.screenshot({ path: join(SHOTS, `menu-phone-${theme}-390.png`) });
      await page.getByRole('button', { name: 'Menu', exact: true }).click();
      const drawer = page.locator('dialog.mbm-drawer[open]');
      expect(await drawer.locator('summary').allInnerTexts()).toEqual(['Home', 'Sales', 'Clients', 'Management', 'Workforce']);
      expect(await drawer.locator('details[open] summary').innerText()).toBe('Sales');
      await page.waitForTimeout(200);
      await axe(page, `menu ${theme} 390`);
      await page.screenshot({ path: join(SHOTS, `menu-drawer-${theme}-390.png`) });
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: 1366, height: 1024 });
      await page.goto(`${ORIGIN}/app/overview`);
      await page.locator('.mbm-today .mbm-row-card').first().waitFor();
      await settle(page);
      await page.screenshot({ path: join(SHOTS, `home-${theme}-1366.png`) });
      await ctx.close();
    }
  }, 120_000);
});

