import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// WS-I screens in a real browser on real API data: city + radius search on
// Find leads, "confirmed no website" evidence on a business card, "Record
// contact attempt" and the five speed-to-lead stages on the lead inbox,
// recruitment and referrals channel panels, and compensation on Team.
// axe on each, no sideways scroll, keyboard use, phone 390x844 and desktop
// 1280x800. Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3219;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-i');
const key = () => randomUUID();
const BARE = (n: number) => `<!doctype html><html><head><title>Biz ${n}</title></head><body><p>Call us</p></body></html>`;
const rec = (n: number) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `wsi-${n}`, region: 'Salt Lake County, UT', name: `Biz ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [`https://wsi${n}.example/`], phones: [`+1801555${String(2000 + n).slice(-4)}`], socials: [],
  address: { freeform: `${n} Main St`, locality: 'Sandy', postcode: '84070', region: 'US-UT', country: 'US' }, lon: -111.86, lat: 40.57,
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }],
});
const PLACES = [
  { state: 'UT', county: 'Utah', name: 'Provo', lat: 40.2338, lng: -111.6585, source: 'census_gazetteer', vintage: '2023' },
  { state: 'UT', county: 'Salt Lake', name: 'Sandy', lat: 40.5649, lng: -111.8389, source: 'census_gazetteer', vintage: '2023' },
];

(ready ? describe : describe.skip)('WS-I in a browser: radius search, website evidence, speed to lead, recruitment, referrals, compensation', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let owner: Session;
  let staff: Session;

  const ok = (r: { status: number; body: any }, what = '') => { if (r.status !== 200) throw new Error(`${what} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'wsi-ui-'));
    process.env.LIE_EXTRACT_DIR = dir;
    process.env.OPS_PLACES_FILE = join(dir, 'places.ndjson');
    writeFileSync(process.env.OPS_PLACES_FILE, PLACES.map((p) => JSON.stringify(p)).join('\n'));
    writeFileSync(join(dir, 'sandy.ndjson'), Array.from({ length: 6 }, (_, i) => JSON.stringify(rec(i + 1))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 1; n <= 6; n++) h.providers.state.lie.pages.set(`https://wsi${n}.example/`, { finalUrl: `https://wsi${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsi-ui.test', 'owner');
    staff = await h.user('staff@wsi-ui.test', 'staff');
    await owner.stepUp();
    const camp = ok(await owner.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'campaign');
    ok(await owner.post(`/api/lie/searches/${camp.id}/runs`, { file: 'sandy.ndjson', target: 6, idempotencyKey: key() }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    // Leads in the inbox: one inquiry two hours ago with no response yet.
    const l = ok(await owner.post('/api/leads', { businessName: 'Canyon Bakery', contactEmail: 'hi@canyon.example', attribution: { channel: 'website' } }), 'lead');
    await h.db.query(`update ops.leads set received_at = now() - interval '2 hours' where id=$1`, [l.id]);
    // A compensation plan for staff, recorded by the owner (step-up held).
    ok(await owner.post(`/api/compensation/${staff.membershipId}/plans`, { baseKind: 'hourly', baseMinor: 2000, commissionPercent: 5, effectiveFrom: '2026-01-01', note: null, expectedVersion: 0 }), 'plan');
    browser = await pw!.chromium.launch();
  }, 180_000);
  afterAll(async () => {
    for (const c of contexts.values()) await c.close();
    await browser?.close(); await h?.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.LIE_EXTRACT_DIR; delete process.env.OPS_PLACES_FILE;
  });

  async function signIn(page: any, email: string, next: string) {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(`${ORIGIN}${next}`);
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
  const contexts = new Map<string, any>();
  async function open(email: string, next: string, viewport: { width: number; height: number }) {
    let ctx = contexts.get(email);
    if (!ctx) {
      ctx = await browser.newContext({ bypassCSP: true, viewport });
      const page = await ctx.newPage();
      await page.setViewportSize(viewport);
      await signIn(page, email, next);
      // Kept only once signed in, so one failed sign-in can't break the next test.
      contexts.set(email, ctx);
      return page;
    }
    const page = await ctx.newPage();
    await page.setViewportSize(viewport);
    await page.goto(`${ORIGIN}${next}`);
    return page;
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);

  for (const [name, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`city and radius search on Find leads (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/outreach/find', viewport);
      await page.locator('svg.or-map').waitFor();
      await page.locator('.or-territory').getByRole('combobox', { name: 'State' }).selectOption('UT');
      await page.getByLabel('Find a city').fill('Provo');
      await page.getByRole('button', { name: 'Add city' }).click();
      await page.getByRole('button', { name: 'Remove Provo' }).first().waitFor();
      // Keyboard: the radius switch toggles with Space.
      const sw = page.getByRole('switch', { name: 'Radius search' });
      await sw.focus();
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      await page.getByRole('region', { name: 'Territory' }).getByLabel('Miles', { exact: true }).fill('15');
      await page.locator('svg.or-map circle.radius').waitFor();
      // #76: the Find Leads panel shows the radius it will search.
      await page.locator('.or-config').getByText('15 mi around Provo', { exact: false }).waitFor();
      await noSideways(page);
      await axe(page, `radius ${name}`);
      await page.screenshot({ path: join(SHOTS, `radius-${name}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`website evidence on a business card (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/outreach/pool', viewport);
      await page.locator('.or-poollist li').first().waitFor();
      const card = page.locator('.or-poollist li').first();
      await card.locator('button.or-intel-name').click();
      const ev = page.getByTestId('website-evidence').first();
      await ev.getByRole('button', { name: 'They have no website' }).waitFor();
      await noSideways(page);
      await axe(page, `website evidence ${name}`);
      if (name === '1280') {
        await ev.getByRole('button', { name: 'Check listed website' }).click();
        await page.getByText('Listed website checked: Has a website.').waitFor();
        await ev.getByRole('button', { name: 'They have no website' }).click();
        await page.getByRole('dialog').getByLabel('What they said').fill('Owner said the site was taken down');
        await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
        // The business told the rep it has no site, and the site is listed: the listed site is gone.
        await ev.getByText('Confirmed: the listed website is gone.').waitFor();
        await ev.getByText(/Website evidence \(\d+\)/).click();
        await ev.getByText('Owner said the site was taken down', { exact: false }).waitFor();
        await axe(page, `website evidence after ${name}`);
      }
      await page.screenshot({ path: join(SHOTS, `website-evidence-${name}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`record a contact attempt and see the speed-to-lead stages (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/outreach/leads', viewport);
      const row = page.locator('tr, li, .card').filter({ hasText: 'Canyon Bakery' }).last();
      await row.getByRole('button', { name: 'Speed to lead' }).click();
      const st = page.getByTestId('lead-stages').first();
      await st.getByText('Inquiry received', { exact: false }).waitFor();
      if (name === '390') await st.getByText('Missed: no recorded response', { exact: false }).waitFor();
      await noSideways(page);
      await axe(page, `lead stages ${name}`);
      if (name === '1280') {
        await row.getByRole('button', { name: 'Record contact attempt' }).click();
        const dlg = page.getByRole('dialog');
        await dlg.getByLabel('Note').fill('Left a voicemail');
        await dlg.getByRole('button', { name: 'Save attempt' }).click();
        await page.getByText('Contact attempt recorded.').waitFor();
        await page.getByTestId('lead-stages').first().getByText('Missed: the first response came after', { exact: false }).waitFor();
        await axe(page, `lead stages after attempt ${name}`);
      }
      await page.screenshot({ path: join(SHOTS, `lead-speed-${name}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`recruitment pipeline (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/outreach/channel/recruitment', viewport);
      const form = page.locator('section[aria-labelledby="rc-add"]');
      await form.getByLabel('Name').fill(`Casey ${name}`);
      await form.getByLabel('Role', { exact: true }).fill('Sales representative');
      await form.getByRole('button', { name: 'Add candidate' }).click();
      const li = page.locator('section[aria-labelledby="rc-list"] li').filter({ hasText: `Casey ${name}` }).first();
      await li.waitFor();
      await li.getByRole('button', { name: /^Move to / }).first().click();
      await page.getByRole('heading', { name: /Hiring funnel/ }).waitFor();
      await noSideways(page);
      await axe(page, `recruitment ${name}`);
      await page.screenshot({ path: join(SHOTS, `recruitment-${name}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`referral partners and commission rules (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/outreach/channel/referrals', viewport);
      const panel = page.getByTestId('referrals-panel');
      const add = panel.locator('section[aria-labelledby="rf-add"]');
      await add.getByLabel('Name').fill(`Partner ${name}`);
      await add.getByRole('button', { name: 'Add partner' }).click();
      await page.getByText('Partner added.').waitFor();
      const li = panel.locator('section[aria-labelledby="rf-list"] li').filter({ hasText: `Partner ${name}` }).first();
      await li.getByText('Commission and payouts').click();
      await li.getByRole('button', { name: 'Save rule' }).click();
      await page.getByText('New commission rule saved (versioned).').waitFor();
      await li.getByText('No payment from a credited client', { exact: false }).waitFor();
      await noSideways(page);
      await axe(page, `referrals ${name}`);
      await page.screenshot({ path: join(SHOTS, `referrals-${name}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`compensation on Team: owner sees and changes, staff read their own (${name})`, async () => {
      const page = await open('owner@wsi-ui.test', '/app/team', viewport);
      await page.locator('.tm-person-row').filter({ hasText: 'staff@wsi-ui.test' }).click();
      const comp = page.getByTestId('compensation').first();
      await comp.getByText('5% commission', { exact: false }).first().waitFor();
      await noSideways(page);
      await axe(page, `compensation owner ${name}`);
      if (name === '1280') {
        await comp.getByRole('button', { name: 'Change plan' }).click();
        await comp.getByLabel('Commission on payments from credited clients (%)').fill('7.5');
        await comp.getByRole('button', { name: 'Save plan' }).click();
        await comp.getByText('7.5% commission', { exact: false }).first().waitFor();
        await comp.getByText('Plan history (2 versions)').waitFor();
      }
      await page.screenshot({ path: join(SHOTS, `compensation-owner-${name}.png`), fullPage: true });
      await page.close();

      const sp = await open('staff@wsi-ui.test', '/app/team/compensation', viewport);
      await sp.getByRole('heading', { name: 'My compensation' }).waitFor();
      await sp.getByTestId('compensation').getByText('% commission', { exact: false }).first().waitFor();
      expect(await sp.getByRole('button', { name: /Change plan|Record plan/ }).count()).toBe(0);
      await noSideways(sp);
      await axe(sp, `compensation staff ${name}`);
      await sp.close();
    }, 90_000);
  }
});
