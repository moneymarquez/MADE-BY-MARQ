import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness } from './harness';

// Every main screen of the master run at the seven widths the brief names
// (phones, iPad portrait/landscape, laptop, large desktop): no sideways
// scroll, no failed screen, axe wcag2a/aa/21aa, the right layout (drawer on
// phones, sidebar from iPad up), and a real screenshot of each for the
// visual comparison (tab bar below 1100px since #105). Data is synthetic and created through the API: two
// onboarding profiles named "(synthetic)". Skips without a built dist-ops,
// Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3206;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.SCREEN_SHOTS ?? join(process.cwd(), 'test-results', 'screens');

const WIDTHS = [
  { w: 375, h: 812 }, { w: 390, h: 844 }, { w: 430, h: 932 },
  { w: 820, h: 1180 }, { w: 1180, h: 820 }, { w: 1440, h: 900 }, { w: 1920, h: 1080 },
] as const;
export const SCREENS = [
  'overview', 'overview/inbox', 'overview/calendar', 'outreach', 'onboarding', 'studio', 'scaling-map',
  'taskdesk', 'taskdesk/workflows', 'billing', 'analytics', 'team',
];
// Screenshots for the comparison are kept at the three reference sizes.
const SHOT_AT = new Set([390, 820, 1440]);

(ready ? describe : describe.skip)('Main screens at every width', () => {
  let h: Harness;
  let browser: any;
  let state: any;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@screens.test', 'owner');
    for (const [businessName, origin] of [['Harbor Bakery (synthetic)', 'cold_call'], ['Summit Plumbing (synthetic)', 'scratch']] as const) {
      const r = await owner.post('/api/onboarding/profiles', { businessName, origin, contactName: 'Sample Contact' }, { 'idempotency-key': key() });
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    }
    browser = await pw!.chromium.launch();
    // Sign in once; every width reuses the session.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/overview')}`);
    await page.getByLabel('Email').fill('owner@screens.test');
    await page.getByLabel('Password').fill('pw-owner@screens.test');
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(`${ORIGIN}/app/overview`);
    state = await ctx.storageState();
    await ctx.close();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function axe(page: any) {
    await page.addScriptTag({ content: AXE });
    return page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, n: v.nodes.length, at: v.nodes[0]?.target.join(' ') }));
    });
  }

  for (const { w, h: height } of WIDTHS) {
    it(`${w}px: every screen fits, loads and is accessible`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height }, storageState: state });
      const page = await ctx.newPage();
      const problems: string[] = [];
      for (const s of SCREENS) {
        await page.goto(`${ORIGIN}/app/${s}`);
        await page.locator('main [role=status]').first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
        await page.waitForLoadState('networkidle');
        await page.getByRole('heading', { level: 1 }).first().waitFor();
        if (await page.locator('main .state.failure').count()) problems.push(`${s}: failure state`);
        const over = await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; });
        if (over > 0) problems.push(`${s}: ${over}px sideways scroll`);
        // Phones and iPad get the floating tab bar; 1100px and up get the glass rail (#105 §5).
        const layout = await page.locator('.mbm-app').getAttribute('data-layout');
        if (layout !== (w < 1100 ? 'mobile' : 'desktop')) problems.push(`${s}: layout ${layout}`);
        for (const v of await axe(page)) problems.push(`${s}: axe ${v.id} ×${v.n} at ${v.at}`);
        if (SHOT_AT.has(w)) await page.screenshot({ path: join(SHOTS, `${s.replace('/', '-')}-${w}.png`), fullPage: true });
      }
      expect(problems).toEqual([]);
      await ctx.close();
    }, 180_000);
  }
});
