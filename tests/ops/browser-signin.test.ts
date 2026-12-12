import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harness, TEST_DB, type Harness } from './harness';

// The sign-in page stays put while someone fills it in. Two things used to
// move it: the fixture note arrived after the form and pushed the centered
// card (the Continue button jumped about 30px on a phone), and on a first
// visit the offline worker took control of the page and reloaded it. Either
// could swallow a click on Continue. Skips without a built dist-ops,
// Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3223;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));

(ready ? describe : describe.skip)('Sign-in page stability in a browser', () => {
  let h: Harness;
  let browser: any;

  beforeAll(async () => {
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    await h.user('owner@signin-ui.test', 'owner');
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  for (const width of [390, 1280]) {
    it(`the form waits for the sign-in mode, so nothing moves under the pointer (${width})`, async () => {
      const ctx = await browser.newContext({ viewport: { width, height: 844 } });
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const held: any[] = [];
      let released = false;
      await page.route('**/api/auth/config', (route: any) => { if (released) void route.continue(); else held.push(route); });
      await page.goto(`${ORIGIN}/login`);
      while (!held.length) await page.waitForTimeout(20);
      const continueBtn = page.getByRole('button', { name: 'Continue' });
      expect(await continueBtn.isVisible(), 'form shown before the sign-in mode is known').toBe(false);
      await expect.poll(() => page.getByRole('status').textContent()).toContain('Loading');
      released = true;
      for (const r of held) await r.continue();
      await continueBtn.waitFor();
      await page.getByText('Fixture sign-in: local test accounts only.').waitFor();
      const at = await continueBtn.boundingBox();
      await page.waitForTimeout(500);
      expect(await continueBtn.boundingBox()).toEqual(at);
      await ctx.close();
    }, 60_000);
  }

  it('a first visit is not reloaded when the offline worker takes over, and sign-in goes through', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    let loads = 0;
    page.on('load', () => { loads++; });
    await page.goto(`${ORIGIN}/login`);
    // Wait until the worker controls this page: the moment the old code reloaded.
    await page.waitForFunction(() => Boolean((globalThis as any).navigator.serviceWorker?.controller), undefined, { timeout: 15_000 });
    await page.getByLabel('Email').fill('owner@signin-ui.test');
    await page.getByLabel('Password').fill('pw-owner@signin-ui.test');
    await page.waitForTimeout(500);
    expect(loads, 'page loads').toBe(1);
    expect(await page.getByLabel('Email').inputValue()).toBe('owner@signin-ui.test');
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    expect((await resp).status()).toBe(200);
    await page.getByLabel('Authenticator code').waitFor();
    await ctx.close();
  }, 60_000);
});
