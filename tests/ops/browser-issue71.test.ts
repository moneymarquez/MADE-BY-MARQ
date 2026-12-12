import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness } from './harness';

// Issue #70 (part A of #71) in a real browser:
// A1. Team → Integrations rows have no avatar; their name and description
//     must get the row's width, not the 40px avatar column, with the AI
//     workspace closed and open, at 390/768/1280/1920. Opening and closing
//     the workspace leaves the main column's width and the heading where
//     they were. People rows keep their avatar.
// A2. The owner (active, no onboarding row yet) sees Role training as
//     "to finish", not ticked, while the checklist under it is unfinished.
// A3. "0%." in the Conversion rates text never leaves the period alone on
//     a line, from 320 to 1920px.
// Synthetic data only. Skips without a built dist-ops, Playwright or
// TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3224;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');
const WIDTHS = [390, 768, 1280, 1920];

(ready ? describe : describe.skip)('Issue #70: Integrations rows, owner onboarding, conversion text', () => {
  let h: Harness;
  let browser: any;
  let ctx: any;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    await h.user('owner@i71.test', 'owner');
    browser = await pw!.chromium.launch();
    // Sign in once; each test reuses the session at its own viewport size.
    ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/team')}`);
    await page.getByLabel('Email').fill('owner@i71.test');
    await page.getByLabel('Password').fill('pw-owner@i71.test');
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
    await page.waitForURL(`${ORIGIN}/app/team`);
    await page.close();
  }, 120_000);
  afterAll(async () => { await ctx?.close(); await browser?.close(); await h?.close(); });

  const shown = (l: any) => l.first().waitFor({ state: 'visible', timeout: 8000 });
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  async function at(width: number, path: string) {
    const page = await ctx.newPage();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(ORIGIN + path);
    return page;
  }

  // Every Integrations row: the text column is wide, the name stays on few
  // lines, and the status pill sits to the right of the text.
  async function rowsReadable(page: any, where: string) {
    const rows = await page.locator('details.tm-int > summary').evaluateAll((els: any[]) => els.map((s) => {
      const text = s.firstElementChild.getBoundingClientRect();
      const name = s.querySelector('.tm-person-name');
      const nr = name.getBoundingClientRect();
      const lh = parseFloat((globalThis as any).getComputedStyle(name).lineHeight) || 20;
      return { name: name.textContent, textWidth: Math.round(text.width), rowWidth: Math.round(s.getBoundingClientRect().width), nameLines: Math.round(nr.height / lh), columns: (globalThis as any).getComputedStyle(s).gridTemplateColumns.split(' ').length };
    }));
    expect(rows.length, where).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.columns, `${where}: ${r.name} has no avatar column`).toBe(2);
      expect(r.textWidth, `${where}: ${r.name} text width`).toBeGreaterThan(Math.min(160, r.rowWidth * 0.4));
      expect(r.nameLines, `${where}: ${r.name} name lines`).toBeLessThanOrEqual(2);
    }
  }
  const layout = (page: any) => page.evaluate(() => {
    const d = (globalThis as any).document;
    const main = d.getElementById('mbm-main') ?? d.querySelector('main');
    const hd = main.querySelector('h1, h2');
    const m = main.getBoundingClientRect();
    const r = hd.getBoundingClientRect();
    return { mainWidth: Math.round(m.width), mainLeft: Math.round(m.left), headingLeft: Math.round(r.left), headingTop: Math.round(r.top + (globalThis as any).scrollY) };
  });

  for (const w of WIDTHS) {
    it(`A1: Integrations rows are readable with the AI workspace closed and open, layout unchanged after (${w}px)`, async () => {
      const page = await at(w, '/app/team/integrations');
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await shown(page.getByRole('heading', { name: 'Integrations', level: 2 }));
      await shown(page.locator('details.tm-int'));
      await rowsReadable(page, `closed ${w}`);
      await noSideways(page);
      const before = await layout(page);
      await page.screenshot({ path: join(SHOTS, `i71-integrations-${w}.png`), fullPage: true });

      await page.getByRole('button', { name: 'AI workspace' }).click();
      const dlg = page.getByRole('dialog', { name: 'AI workspace' });
      await shown(dlg);
      // The page under the open workspace keeps its rows readable.
      await rowsReadable(page, `open ${w}`);
      await page.screenshot({ path: join(SHOTS, `i71-integrations-ai-open-${w}.png`) });
      await page.getByRole('button', { name: 'Close the AI workspace' }).click();
      await dlg.waitFor({ state: 'hidden' });
      const after = await layout(page);
      expect(after, `main and heading after closing the AI workspace (${w})`).toEqual(before);
      await rowsReadable(page, `after ${w}`);

      // People rows keep their avatar column.
      await page.getByRole('navigation', { name: 'Team sections' }).getByRole('link', { name: 'People' }).click();
      await shown(page.locator('.tm-person-row'));
      const peopleCols = await page.locator('.tm-people > li .tm-person-row').first().evaluate((s: any) => (globalThis as any).getComputedStyle(s).gridTemplateColumns.split(' ').length);
      expect(peopleCols).toBe(3);
      expect(errors).toEqual([]);
      await page.close();
    }, 90_000);
  }

  it('A2: the owner, active with no onboarding row, does not see Role training ticked', async () => {
    const page = await at(390, '/app/team/academy');
    const steps = page.getByRole('list', { name: 'Your onboarding steps' });
    await shown(steps);
    const training = steps.getByRole('listitem').filter({ hasText: 'Role training' });
    await shown(training);
    expect(await training.locator('.tm-tick').getAttribute('class')).not.toContain('done');
    await shown(training.getByText('· to finish'));
    expect(await training.locator('.sr-only').count()).toBe(0);
    // Earlier steps are still done, and Active is the current step.
    const paperwork = steps.getByRole('listitem').filter({ hasText: 'Paperwork' });
    if (await paperwork.count()) expect(await paperwork.locator('.tm-tick').getAttribute('class')).toContain('done');
    expect(await steps.locator('[aria-current="step"]').count()).toBe(1);
    await page.screenshot({ path: join(SHOTS, 'i71-owner-onboarding-390.png'), fullPage: true });
    await page.close();
  }, 60_000);

  it('A3: "0%." stays together in the Conversion rates text from 320 to 1920px', async () => {
    const page = await at(320, '/app/analytics');
    const support = page.locator('section.an-card', { has: page.getByRole('heading', { name: 'Conversion rates' }) }).locator('.an-support');
    await shown(support);
    for (let w = 320; w <= 1920; w += 8) {
      await page.setViewportSize({ width: w, height: 900 });
      const r = await support.evaluate((p: any) => {
        const d = (globalThis as any).document;
        const node = p.querySelector('.an-nowrap')?.firstChild ?? null;
        if (!node) return { ok: false, why: 'no nowrap span' };
        // "0%." must sit on one line: the "0" and the "." share a top.
        const range = d.createRange();
        const text = node.textContent as string;
        range.setStart(node, 0); range.setEnd(node, 1);
        const zero = range.getBoundingClientRect();
        range.setStart(node, text.length - 1); range.setEnd(node, text.length);
        const dot = range.getBoundingClientRect();
        return { ok: Math.abs(zero.top - dot.top) < 2 && text === '0%.', why: `${zero.top} vs ${dot.top}, "${text}"` };
      });
      expect(r.ok, `width ${w}: ${r.why}`).toBe(true);
      await noSideways(page);
    }
    await page.close();
  }, 120_000);
});
