import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';
import { withoutMockupPairs } from './axe-mockup';

// Outreach screens in a real browser (fixtures only, no network, no sends):
// the Outreach home, a channel dashboard (paid ads, honestly not connected),
// Find leads with the US map zooming to a state's counties and the demand
// overlay toggle, the Lead Pool with neighborhoods and batch actions, and the
// calling workspace (multi-column on desktop, natural scroll on a phone) with
// the Callback outcome. 390x844 and 1280x800, axe on each screen.
// Screenshots go to LIE_SHOTS (or test-results). Skips without a built
// dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3201;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.LIE_SHOTS ?? join(process.cwd(), 'test-results');

const BARE = (n: number) => `<html><head><title>Biz ${n} Plumbing — Sandy, UT</title></head><body><h1>Plumbing</h1><p>Call 801-555-${String(1000 + n).slice(-4)} today.</p></body></html>`;
const rec = (n: number) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `src-${n}`, region: 'Salt Lake County, UT', name: `Biz ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [`https://biz${n}.example/`], phones: [`+1801555${String(1000 + n).slice(-4)}`], socials: [],
  address: { freeform: `${n} Main St`, locality: 'Sandy', postcode: '84070', region: 'US-UT', country: 'US' }, lon: -111.86, lat: 40.57,
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }],
});
const ok = (r: { status: number; body: any }, what: string) => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

(ready ? describe : describe.skip)('Outreach screens in a browser', () => {
  let h: Harness;
  let browser: any;
  let dir: string;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'outreach-ui-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'sandy-fixture.ndjson'), Array.from({ length: 14 }, (_, i) => JSON.stringify(rec(i + 1))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 1; n <= 14; n++) h.providers.state.lie.pages.set(`https://biz${n}.example/`, { finalUrl: `https://biz${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner: Session = await h.user('owner@outreach-ui.test', 'owner');
    const caller: Session = await h.user('caller@outreach-ui.test', 'staff');
    // §13: the LIE routes enforce dialing permissions; without a saved policy
    // staff get the basic preset (no shared Lead Pool, no neighborhoods), so
    // the owner sets this caller's policy through the real API (fresh step-up).
    await owner.stepUp();
    ok(await owner.put(`/api/team/dialing/${caller.membershipId}`, {
      expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: true, shared_pool: true }, dailyCallGoal: 20,
      capabilities: { business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true, create_lead_searches: false, assign_leads: true, send_proposals: false, offer_discounts: false },
      discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [],
    }), 'dialing policy');
    const camp = ok(await owner.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'campaign');
    ok(await owner.post(`/api/lie/searches/${camp.id}/runs`, { file: 'sandy-fixture.ndjson', target: 10, idempotencyKey: key() }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    // #76: only approved leads can be dialed.
    for (const c of ok(await owner.get('/api/lie/approvals?limit=200'), 'approvals').cards) ok(await owner.post(`/api/lie/approvals/${c.id}`, { decision: 'approve' }), 'approve lead');
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  async function signIn(page: any, email: string) {
    await page.goto(ORIGIN + '/');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.waitForURL(`${ORIGIN}/app/overview`);
  }
  // mockup = true: the call screen uses the iOS mockup colours, so the
  // documented low-contrast token pairs in axe-mockup.ts are reported there.
  async function axe(page: any, where: string, mockup = false) {
    await page.addScriptTag({ content: AXE });
    const raw = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, nodes: v.nodes.map((x: any) => ({ target: x.target, any: x.any.map((a: any) => ({ data: a.data && typeof a.data === 'object' ? { fgColor: a.data.fgColor, bgColor: a.data.bgColor } : undefined })) })) }));
    });
    expect(withoutMockupPairs(raw, mockup), `axe violations on ${where}`).toEqual([]);
  }
  const shot = (page: any, name: string, fullPage = false) => page.screenshot({ path: join(SHOTS, `outreach-${name}.png`), fullPage });
  const columns = (page: any, sel: string) => page.locator(sel).first().evaluate((el: any) => (globalThis as any).getComputedStyle(el).gridTemplateColumns.split(' ').length);

  for (const [name, w, hgt, email] of [['desktop', 1280, 800, 'owner@outreach-ui.test'], ['phone', 390, 844, 'caller@outreach-ui.test']] as const) {
    it(`Outreach home, channel, Find leads map, Lead Pool and calling workspace (${name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: w, height: hgt } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, email);

      // Home: goal, Continue calling, two groups, channels with real counts only.
      await page.goto(`${ORIGIN}/app/outreach`);
      await page.getByText('Every conversation is an opportunity').waitFor();
      await page.getByText('Lead generation channels').waitFor();
      await page.getByRole('link', { name: /Continue calling/ }).waitFor();
      for (const t of ['Find leads', 'Call queue', 'Follow-ups', 'Analytics', 'Pitches', 'Business prospecting', 'Paid advertising', 'Website inquiries', 'Recruitment', 'Referrals', 'Organic marketing']) {
        expect(await page.getByRole('link', { name: new RegExp(t) }).count(), t).toBeGreaterThan(0);
      }
      await axe(page, `outreach home (${name})`);
      await shot(page, `home-${name}`, true);

      // Paid advertising: performance first, honest "not connected", period filters.
      await page.getByRole('link', { name: /Paid advertising/ }).click();
      await page.waitForURL(`${ORIGIN}/app/outreach/channel/paid_advertising`);
      await page.getByText(/Not available — connect Meta/).first().waitFor();
      await page.getByRole('button', { name: 'Last 90 days' }).click();
      expect(await page.getByRole('button', { name: 'Last 90 days' }).getAttribute('aria-pressed')).toBe('true');
      await axe(page, `paid advertising (${name})`);
      await shot(page, `channel-paid-${name}`, true);
      if (name === 'desktop') {
        await page.goto(`${ORIGIN}/app/outreach/channel/business_prospecting`);
        await page.getByRole('button', { name: 'Last 30 days' }).waitFor();
        await page.waitForLoadState('networkidle');
        await axe(page, `business prospecting (${name})`);
      } else {
        // Staff are told channel numbers are for owners and managers, not shown an error.
        await page.goto(`${ORIGIN}/app/outreach/channel/business_prospecting`);
        await page.getByText(/owners and managers/).first().waitFor();
      }

      // Find leads: lazy map, a state is never red, zoom into Utah's counties.
      await page.goto(`${ORIGIN}/app/outreach/find`);
      const map = page.locator('svg.or-map');
      await map.waitFor();
      expect(await page.locator('svg.or-map path.st').count()).toBeGreaterThan(48);
      expect(await page.locator('svg.or-map path.st.worked').count()).toBe(0);
      expect(await page.locator('svg.or-map path.st.working').count()).toBeGreaterThan(0);
      await axe(page, `find leads (${name})`);
      await shot(page, `find-${name}`, true);
      if (name === 'desktop') await page.locator('svg.or-map path.st').filter({ has: page.locator('title', { hasText: /^Utah$/ }) }).click();
      else await page.locator('.or-territory').getByRole('combobox', { name: 'State' }).selectOption('UT');
      await page.getByRole('img', { name: 'Map of Utah counties with campaign coverage' }).waitFor();
      expect(await page.locator('svg.or-map path.ct').count()).toBe(29);
      await page.getByLabel('Find a county').fill('Utah');
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      await page.getByText(/Selected in UT:.*Utah County/).waitFor();
      await page.getByRole('switch', { name: 'Demand overlay' }).click();
      expect(await page.getByRole('switch', { name: 'Demand overlay' }).getAttribute('aria-checked')).toBe('true');
      await page.getByText('The demand overlay is off.', { exact: false }).waitFor();
      await axe(page, `find leads Utah (${name})`);
      await shot(page, `find-utah-${name}`, true);

      // Lead Pool: create a neighborhood, add two businesses, call through the neighborhood.
      await page.goto(`${ORIGIN}/app/outreach/pool`);
      await page.getByRole('heading', { name: 'Lead Pool' }).waitFor();
      await page.locator('.or-poollist li').first().waitFor();
      const hood = `Sandy ${name}`;
      await page.getByRole('form', { name: 'New neighborhood' }).getByLabel('Name').fill(hood);
      await page.getByRole('form', { name: 'New neighborhood' }).getByRole('button', { name: /Create/ }).click();
      await page.getByText('Neighborhood created.', { exact: false }).waitFor();
      const free = page.locator('.or-poollist li').filter({ hasNot: page.getByText('Another caller has it') });
      await free.nth(0).getByRole('checkbox').check();
      await free.nth(1).getByRole('checkbox').check();
      await page.getByLabel('Neighborhood for the selection').selectOption({ label: hood });
      await page.getByRole('group', { name: 'Selected businesses' }).getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByText(/Called 0 of 2/).waitFor();
      await axe(page, `lead pool (${name})`);
      await shot(page, `pool-${name}`, true);
      // Batch select shows the call button for callable selections; the neighborhood starts the session.
      await free.nth(2).getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Call 1 selected' }).waitFor();
      await free.nth(2).getByRole('checkbox').uncheck();
      await page.locator('.or-hoods li').filter({ hasText: hood }).getByRole('button', { name: 'Continue calling' }).click();

      // Calling workspace: multi-column at 1280, one column on a phone; Callback outcome.
      await page.waitForURL(/\/app\/outreach\/call\/[0-9a-f-]+$/);
      await page.getByTestId('sc-pos').filter({ hasText: 'Prospect 1 of 2' }).waitFor({ state: 'attached' });
      await page.getByRole('heading', { name: 'Call outcome' }).waitFor();
      expect(await page.locator('.sc a.ios-call').getAttribute('href')).toMatch(/^tel:\+1801555/);
      expect(await page.getByText('Proposed website concept').count()).toBe(0);
      // #88: two columns from 1024px, the one-column review card order below.
      if (name === 'desktop') expect(await columns(page, '.sc-wrap')).toBe(2);
      else expect(await page.locator('.sc-wrap').evaluate((el: any) => (globalThis as any).getComputedStyle(el).display)).toBe('flex');
      await axe(page, `calling workspace (${name})`, true);
      await shot(page, `workspace-${name}`, true);
      await page.getByRole('tab', { name: 'Roadmap' }).click();
      await page.getByRole('tab', { name: 'Showcase' }).click();
      await page.getByRole('button', { name: 'Callback' }).click();
      await page.getByRole('button', { name: 'Bad timing' }).click();
      await page.getByLabel('Best date').fill('2026-12-21');
      await page.getByLabel('Best time').fill('10:30');
      await axe(page, `callback form (${name})`, true);
      await page.getByRole('button', { name: 'Save callback' }).click();
      await page.getByTestId('sc-pos').filter({ hasText: 'Prospect 2 of 2' }).waitFor({ state: 'attached' });
      await ctx.close();
      expect(errors).toEqual([]);
    }, 180_000);
  }
});
