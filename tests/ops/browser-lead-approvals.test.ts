import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness } from './harness';
import { withoutMockupPairs } from './axe-mockup';

// Issue #76 in a real browser at desktop, iPad and phone widths: the Find
// Leads top row (four methods, configuration panel that updates in place),
// then the Calls page — Approvals grid (approve, reject with a reason),
// Review Mode with keyboard shortcuts, Approved Leads folders and the queue
// builder that starts a session. Synthetic Arizona businesses on fixture
// pages; nothing is fetched from the network and nobody is contacted.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3226;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');

const NAMES = ['Desert Fade Barbers', 'Sonoran Shine Detailing', 'Mesa Ink Studio', 'Saguaro Lawn Care', 'Gilbert Glow Salon', 'Red Mountain Painting', 'East Valley Handyman', 'Superstition Photo', 'Usery Pressure Wash', 'Riverview Locksmith'];
const IND = ['personal_care', 'auto_detailing', 'tattoo', 'landscaping', 'personal_care', 'painting', 'handyman', 'photography', 'pressure_washing', 'locksmith'];
const rec = (n: number) => ({
  source: 'gmaps', release: '2026-12-12', source_id: `gmaps:${1000 + n}`, region: 'Mesa, AZ', name: NAMES[n], industry: IND[n], categories: [],
  websites: [`https://qw${n}.example/`], phones: [`+1480555${String(2000 + n)}`], socials: [], rating: 4.5, review_count: 20 + n,
  address: { freeform: `${n + 1} Main St`, locality: 'Mesa', postcode: '85201', region: 'AZ', country: 'US' }, lat: 33.41, lon: -111.83,
  attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }],
});
const PAGE = (n: number) => `<html><head><meta name="viewport" content="width=device-width"><title>${NAMES[n]}</title></head><body><h1>${NAMES[n]}</h1><p>Call 480-555-${2000 + n}. Open 9am-5pm.</p></body></html>`;

(ready ? describe : describe.skip)('#76 Find Leads and Calls in a browser', () => {
  let h: Harness;
  let browser: any;
  let dir: string;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'lie-76-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612120000.ndjson'), NAMES.map((_, i) => JSON.stringify(rec(i))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_LIE_OSM_PULL: 'true', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 0; n < NAMES.length; n++) h.providers.state.lie.pages.set(`https://qw${n}.example/`, { finalUrl: `https://qw${n}.example/`, outcome: 'ok', status: 200, html: PAGE(n), frameAllowed: true });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@la-ui.test', 'owner');
    const c = (await owner.post('/api/lie/searches', { name: 'Mesa quick wins', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: [...new Set(IND)], problemFilters: [] })).body.id;
    await owner.post(`/api/lie/searches/${c}/runs`, { file: 'az-mesa-gmaps-202612120000.ndjson', target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } });
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  async function signIn(page: any, email: string, path: string) {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent(path)}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
    await page.waitForURL(ORIGIN + path);
  }
  // mockup = true: the screen uses the iOS mockup colours, so the documented
  // low-contrast token pairs in axe-mockup.ts are reported there, not here.
  async function axe(page: any, where: string, selector = 'main', mockup = false) {
    await page.addScriptTag({ content: AXE });
    const raw = await page.evaluate(async (sel: string) => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document.querySelector(sel) ?? g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, nodes: v.nodes.map((x: any) => ({ target: x.target, any: x.any.map((a: any) => ({ data: a.data && typeof a.data === 'object' ? { fgColor: a.data.fgColor, bgColor: a.data.bgColor } : undefined })) })) }));
    }, selector);
    const res = withoutMockupPairs(raw, mockup);
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const shot = (page: any, name: string, fullPage = true) => page.screenshot({ path: join(SHOTS, `lead-acq-${name}.png`), fullPage });

  const VPS = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'ipad', width: 820, height: 1180 }, { name: 'phone', width: 390, height: 844 }] as const;

  it('Find Leads: four methods in order and a configuration panel that updates in place (three widths)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner@la-ui.test', '/app/outreach/find');
    for (const vp of VPS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${ORIGIN}/app/outreach/find`);
      const methods = page.locator('.or-methods .or-method strong');
      await methods.first().waitFor();
      expect(await methods.allInnerTexts()).toEqual(['Free scrape', 'High demand', 'Quick wins', 'Growth signals']);
      await page.getByRole('heading', { name: 'Quick Wins' }).waitFor();
      await page.getByText('Maricopa County').first().waitFor();
      const y0 = await page.evaluate(() => (globalThis as any).scrollY);
      await page.getByRole('button', { name: /High demand/ }).click();
      await page.getByRole('heading', { name: 'High Demand' }).waitFor();
      await page.getByText('Which signal?').waitFor();
      expect(await page.evaluate(() => (globalThis as any).scrollY)).toBe(y0); // no auto-scroll
      await page.getByRole('button', { name: /Quick wins/ }).click();
      await page.getByRole('checkbox', { name: /Barbers/ }).check();
      await page.getByRole('button', { name: '50', exact: true }).click();
      await page.getByRole('button', { name: 'Find 50 leads' }).waitFor();
      await page.getByRole('heading', { name: 'Sources' }).first().waitFor();
      await page.waitForLoadState('networkidle');
      await noSideways(page);
      await axe(page, `find leads (${vp.name})`);
      await shot(page, `find-${vp.name}`);
      if (vp.name === 'desktop') {
        const cols = await page.locator('.or-find-top').evaluate((el: any) => (globalThis as any).getComputedStyle(el).gridTemplateColumns.split(' ').length);
        expect(cols).toBe(2);
      }
    }
    expect(errors).toEqual([]);
    await ctx.close();
  });

  it('Calls: approve and reject on cards, Review Mode with the keyboard, then build a queue from Approved Leads', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner@la-ui.test', '/app/outreach/calls');
    const grid = page.locator('.or-ap-grid');
    await grid.waitFor();
    const before = await page.locator('.or-ap-card').count();
    expect(before).toBe(10);
    const box = await page.locator('.or-ap-scroll').boundingBox();
    expect(box.height).toBeLessThanOrEqual(481);
    for (const vp of VPS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);
      await noSideways(page);
      await axe(page, `calls (${vp.name})`);
      await shot(page, `calls-${vp.name}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // Card buttons: approve one; reject one, which needs a reason.
    await page.getByRole('button', { name: 'Approve Desert Fade Barbers' }).click();
    await page.getByRole('button', { name: 'Reject Sonoran Shine Detailing' }).click();
    await page.getByRole('button', { name: /Already has a good website/ }).first().click();
    await expect.poll(() => page.locator('.or-ap-card').count()).toBe(8);

    // Review Mode: → approves, ← then 2 rejects with the second reason, U undoes.
    await page.getByRole('button', { name: 'Review mode' }).click();
    const dlg = page.getByRole('dialog', { name: 'Review mode' });
    await dlg.waitFor();
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^1 of 8$/ }).waitFor({ state: 'attached' });
    await axe(page, 'review mode', '.rv', true);
    await shot(page, 'review-desktop', false);
    // #87 Notes: autosaves, and typing in it never triggers the shortcuts.
    const notes = dlg.getByRole('textbox', { name: 'Notes' });
    await notes.fill('Called 12/15, ask for owner after 3pm');
    await dlg.getByText('Saved just now').waitFor();
    await notes.press('a'); await notes.press('ArrowRight'); await notes.press('u');
    await dlg.getByText('Saved just now').waitFor();
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^1 of 8$/ }).waitFor({ state: 'attached' });
    await expect.poll(async () => (await h.db.query(`select body from ops.lie_lead_notes`)).rows.map((r: any) => r.body)).toEqual(['Called 12/15, ask for owner after 3pmau']);
    await notes.evaluate((el: any) => el.blur());
    await page.keyboard.press('ArrowRight');
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^2 of 8$/ }).waitFor({ state: 'attached' });
    await page.keyboard.press('ArrowLeft');
    await dlg.getByText('Why reject? (required)').waitFor();
    await page.keyboard.press('2');
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^3 of 8$/ }).waitFor({ state: 'attached' });
    await page.keyboard.press('u');
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^2 of 8$/ }).waitFor({ state: 'attached' });
    await page.keyboard.press('ArrowRight');
    await dlg.locator('[data-testid=rv-pos]', { hasText: /^3 of 8$/ }).waitFor({ state: 'attached' });
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'review-phone', false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    // The note survives a reload: it comes back with the lead.
    await page.reload();
    const back = await page.evaluate(async () => { const g = globalThis as any; const r = await g.fetch('/api/lie/approvals?status=approved&limit=50'); return (await r.json()).cards.map((c: any) => c.note.body).filter(Boolean); });
    expect(back).toEqual(['Called 12/15, ask for owner after 3pmau']);
    const st = (await h.db.query(`select approval_status, count(*)::int as n from ops.lie_opportunities group by 1 order by 1`)).rows;
    expect(st).toEqual([{ approval_status: 'approved', n: 3 }, { approval_status: 'pending_approval', n: 6 }, { approval_status: 'rejected', n: 1 }]);
    expect((await h.db.query(`select count(*)::int as n from ops.lie_call_sessions`)).rows[0].n).toBe(0); // approving never dials

    // Approved Leads: Maricopa folder, choose groups, start dialing.
    await page.reload();
    const folder = page.locator('.or-folders');
    await folder.getByText('Maricopa County, AZ').waitFor();
    const boxes = folder.locator('.or-groups input[type="checkbox"]:not([disabled])');
    const n = await boxes.count();
    for (let i = 0; i < n; i++) await boxes.nth(i).check();
    await page.getByRole('button', { name: 'Start dialing 3' }).click();
    await page.waitForURL(/\/app\/outreach\/call\/[0-9a-f-]{36}$/);
    await page.getByTestId('sc-pos').filter({ hasText: 'Prospect 1 of 3' }).waitFor({ state: 'attached' });
    expect(errors).toEqual([]);
    await ctx.close();
  });
});
