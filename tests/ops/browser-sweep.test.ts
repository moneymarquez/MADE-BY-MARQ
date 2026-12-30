import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// Whole-site sweep (owner, Dec 24): every page in the five-tab menu, opened
// the way a person does (tab, then page), on the phone and on iPad
// landscape. For each page: no script errors, no failed requests, no error
// boxes, nothing scrolls sideways, axe clean, and how long until the page
// shows. A second pass checks pages opened before show at once. Timings go
// to SWEEP_OUT (sweep.json). Synthetic listings, fixtures only. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3233;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.SWEEP_OUT ?? join(process.cwd(), 'test-results', 'sweep');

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

(ready ? describe : describe.skip)('Whole-site sweep: every menu page, phone and iPad', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let state: any;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'sweep-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612200000.ndjson'), NAMES.map((_, i) => JSON.stringify(rec(i))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 0; n < NAMES.length; n++) h.providers.state.lie.pages.set(`https://ios${n}.example/`, { finalUrl: `https://ios${n}.example/`, outcome: 'ok', status: 200, html: PAGE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner: Session = await h.user('owner@sweep.test', 'owner');
    const c = ok(await owner.post('/api/lie/searches', { name: 'East Valley trades', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: [...new Set(IND)], problemFilters: [] }), 'search');
    ok(await owner.post(`/api/lie/searches/${c.id}/runs`, { file: 'az-mesa-gmaps-202612200000.ndjson', target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    for (const card of ok(await owner.get('/api/lie/approvals?limit=200'), 'approvals').cards) ok(await owner.post(`/api/lie/approvals/${card.id}`, { decision: 'approve' }), 'approve');
    browser = await pw!.chromium.launch();
    // Sign in once through the real form; every context reuses the session cookie.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/overview')}`);
    await page.getByLabel('Email').fill('owner@sweep.test');
    await page.getByLabel('Password').fill('pw-owner@sweep.test');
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

  async function axe(page: any) {
    await page.addScriptTag({ content: AXE });
    return page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => `${v.id} ×${v.nodes.length} (${v.nodes.slice(0, 2).map((x: any) => x.target.join(' ')).join(', ')})`);
    });
  }
  const sideways = (page: any) => page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; });
  /** Until no spinner or skeleton is left in the page. */
  const shown = (page: any) => page.waitForFunction(() => !(globalThis as any).document.querySelector('main .spinner, main .mbm-skel, main [aria-busy="true"]'), null, { timeout: 10_000 });

  const PAGES: Array<[string, string]> = [
    ['Home', 'Today'], ['Home', 'Approvals & inbox'], ['Home', 'Calendar'],
    ['Sales', 'Power Hour'], ['Sales', 'Follow-ups'], ['Sales', 'Pipeline'], ['Sales', 'Lead pool'], ['Sales', 'Approve new leads'], ['Sales', 'Find leads'],
    ['Sales', 'Cold email'], ['Sales', 'Website inquiries'], ['Sales', 'Scorecard'], ['Sales', 'Pitches'],
    ['Clients', 'Client profiles'], ['Clients', 'Projects'], ['Clients', 'Studio'], ['Clients', 'Task Desk'],
    ['Management', 'Growth plans'], ['Management', 'Billing & pricing'], ['Management', 'Analytics'], ['Management', 'Integrations'],
    ['Management', 'Social & content'], ['Management', 'Paid ads'], ['Management', 'Referrals'],
    ['Workforce', 'People'], ['Workforce', 'AI workforce'], ['Workforce', 'Agent settings'], ['Workforce', 'Academy'], ['Workforce', 'Recruiting'],
  ];
  const report: Record<string, unknown> = {};
  afterAll(() => { writeFileSync(join(SHOTS, 'sweep.json'), JSON.stringify(report, null, 2)); });

  for (const vp of [{ name: 'phone', width: 390, height: 844 }, { name: 'ipad', width: 1366, height: 1024 }]) {
    it(`every menu page opens cleanly and quickly (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height }, storageState: state, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const problems: string[] = [];
      let where = 'start';
      page.on('pageerror', (e: Error) => problems.push(`${where}: script error ${e.message}`));
      page.on('console', (m: any) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${where}: console ${m.text()}`); });
      page.on('response', (r: any) => { const u = r.url(); if (u.startsWith(ORIGIN) && (r.status() >= 500 || (u.includes('/api/') && r.status() >= 400 && r.status() !== 403))) problems.push(`${where}: ${r.status()} ${u.replace(ORIGIN, '')}`); });
      await page.goto(`${ORIGIN}/app/overview`);
      await shown(page);
      const open = async (tab: string, name: string) => {
        if (vp.name === 'phone') {
          await page.locator('.mbm-tabbar').getByRole('link', { name: tab, exact: true }).click();
          const pill = page.locator('.mbm-subnav').getByRole('link', { name, exact: true });
          if (!(await pill.getAttribute('aria-current'))) await pill.click();
        } else {
          const rail = page.locator('#mbm-side .mbm-rail-tabs');
          await rail.getByRole('link', { name: tab, exact: true }).click();
          await rail.getByRole('link', { name, exact: true }).click();
        }
      };
      const times: Record<string, number> = {};
      for (const [tab, name] of PAGES) {
        where = `${tab} › ${name}`;
        const t0 = Date.now();
        await open(tab, name);
        await shown(page).catch(() => problems.push(`${where}: still loading after 10 s`));
        times[where] = Date.now() - t0;
        await page.waitForLoadState('networkidle');
        const fail = await page.locator('main .state.failure, main .mbm-error, main .note.warn').allInnerTexts();
        for (const f of fail) if (!/no access|not connected|switch on|Test mode|off/i.test(f)) problems.push(`${where}: error box "${f.slice(0, 120)}"`);
        const over = await sideways(page);
        if (over > 0) problems.push(`${where}: scrolls ${over}px sideways`);
        for (const v of await axe(page)) problems.push(`${where}: axe ${v}`);
      }
      // Second pass: pages opened before show at once (cached, refreshed quietly).
      const again: Record<string, number> = {};
      for (const [tab, name] of PAGES.slice(0, 12)) {
        where = `again ${tab} › ${name}`;
        const t0 = Date.now();
        await open(tab, name);
        await shown(page);
        again[`${tab} › ${name}`] = Date.now() - t0;
      }
      report[vp.name] = { first: times, again, problems };
      expect(problems).toEqual([]);
      // Find leads draws the map, so it gets more time; every other page shows within 2.5 s.
      const slow = Object.entries(times).filter(([k, ms]) => ms > (k.endsWith('Find leads') ? 6000 : 2500));
      expect(slow, 'pages slower than their budget to show').toEqual([]);
      await ctx.close();
    }, 300_000);
  }
});
