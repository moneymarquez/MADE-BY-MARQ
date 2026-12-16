import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';
import { withoutMockupPairs } from './axe-mockup';

// LIE screens in a real browser (fixtures only, no network, no outreach):
// Find Leads with a finished run, the calling workspace on desktop and
// phone, the Interested drawer (meeting prep) with booking, Follow-ups, Scoreboard
// and the prospect's questionnaire with palette swatches. axe on each.
// Screenshots go to LIE_SHOTS (or test-results). Skips without a built
// dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3198;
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

(ready ? describe : describe.skip)('LIE screens in a browser', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let caller: Session;
  let guestToken: string;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'lie-ui-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'sandy-fixture.ndjson'), Array.from({ length: 14 }, (_, i) => JSON.stringify(rec(i + 1))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 1; n <= 14; n++) h.providers.state.lie.pages.set(`https://biz${n}.example/`, { finalUrl: `https://biz${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@lie-ui.test', 'owner');
    caller = await h.user('caller@lie-ui.test', 'staff');
    // §13: the LIE routes enforce dialing permissions; without a saved policy
    // staff get the basic preset (no lead searches, no proposals), so the
    // owner sets this caller's policy through the real API (fresh step-up).
    await owner.stepUp();
    ok(await owner.put(`/api/team/dialing/${caller.membershipId}`, {
      expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false }, dailyCallGoal: 20,
      capabilities: { business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true, create_lead_searches: true, assign_leads: false, send_proposals: true, offer_discounts: false },
      discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [],
    }), 'dialing policy');
    const camp = ok(await caller.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'campaign');
    const run = ok(await caller.post(`/api/lie/searches/${camp.id}/runs`, { file: 'sandy-fixture.ndjson', target: 10, idempotencyKey: key() }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    // #76: Find Leads results wait in Approvals; approve them all before calling.
    for (const c of ok(await owner.get('/api/lie/approvals?limit=200'), 'approvals').cards) ok(await owner.post(`/api/lie/approvals/${c.id}`, { decision: 'approve' }), 'approve lead');
    localStorage_run = run.id;
    // History for Follow-ups, Scoreboard and the guest form: a callback, a decline, and an interested prospect with a sent questionnaire.
    const q: any[] = ok(await caller.get('/api/lie/queue'), 'queue');
    const [a, b, c] = q;
    ok(await caller.post(`/api/lie/opportunities/${a.id}/outcomes`, { idempotencyKey: key(), outcome: 'callback', callback: { reason: 'Owner on a job until 3', localDateTime: '2026-12-14T15:00', timezone: 'America/Denver', askFor: 'Dana' } }), 'callback');
    ok(await caller.post(`/api/lie/opportunities/${b.id}/outcomes`, { idempotencyKey: key(), outcome: 'declined', declinedStage: 'after_offer', declinedReason: 'price' }), 'declined');
    ok(await caller.put(`/api/lie/opportunities/${c.id}/interest`, { contactName: 'Sam Rivera', email: 'sam@prospect.example', servicesPitched: ['website', 'booking'], servicesWanted: ['website', 'local_seo'], tags: [] }), 'interest');
    ok(await caller.post(`/api/lie/opportunities/${c.id}/outcomes`, { idempotencyKey: key(), outcome: 'interested' }), 'interested');
    ok(await caller.post(`/api/lie/opportunities/${c.id}/save-prospect`, {}), 'save');
    const qn = ok(await caller.post(`/api/lie/opportunities/${c.id}/questionnaires`, {}), 'qn');
    ok(await caller.post(`/api/lie/questionnaires/${qn.id}/approve`, {}), 'approve');
    guestToken = ok(await caller.post(`/api/lie/questionnaires/${qn.id}/send`, {}), 'send').url.split('#/lq/')[1];
    void owner;
    browser = await pw!.chromium.launch();
  }, 120_000);
  let localStorage_run = '';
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
  const pos = (page: any, text: string) => page.getByTestId('sc-pos').filter({ hasText: text }).waitFor({ state: 'attached' });
  async function axe(page: any, where: string, mockup = false) {
    await page.addScriptTag({ content: AXE });
    const raw = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, nodes: v.nodes.map((x: any) => ({ target: x.target, any: x.any.map((a: any) => ({ data: a.data && typeof a.data === 'object' ? { fgColor: a.data.fgColor, bgColor: a.data.bgColor } : undefined })) })) }));
    });
    expect(withoutMockupPairs(raw, mockup), `axe violations on ${where}`).toEqual([]);
  }
  const shot = (page: any, name: string, fullPage = false) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });

  it('Find Leads, calling workspace, drawer, follow-ups, scoreboard (three viewports)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'caller@lie-ui.test');
    await page.evaluate((id: string) => (globalThis as any).localStorage.setItem('lie.activeRun', id), localStorage_run);
    for (const [name, w, hgt] of [['desktop', 1440, 900], ['tablet', 820, 1180], ['phone', 390, 844]] as const) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.goto(`${ORIGIN}/app/outreach/find`);
      await page.getByRole('heading', { name: 'Search progress' }).waitFor();
      await page.getByText(/places screened/).waitFor();
      await page.waitForLoadState('networkidle');
      await axe(page, `find leads (${name})`);
      await shot(page, `find-leads-${name}`, true);
    }

    // Calling workspace, desktop: three-column showcase, persistent outcome column.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/app/outreach/calls`);
    await page.getByRole('heading', { name: 'Approved leads' }).waitFor();
    // #76: the queue builder takes a count from a County × Industry folder group.
    await page.locator('.or-groups input.or-num').first().fill('5');
    await page.getByRole('button', { name: 'Start dialing 5' }).click();
    await page.waitForURL(/\/app\/outreach\/call\/[0-9a-f-]{36}$/);
    await pos(page, 'Prospect 1 of 5');
    await page.getByRole('heading', { name: /Problems found/ }).waitFor();
    // #88: the review card's two columns (520px + the rest).
    const cols = await page.locator('.sc-wrap').evaluate((el: any) => (globalThis as any).getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(cols).toBe(2);
    const first = await page.locator('.sc .ios-title').innerText();
    await axe(page, 'calling workspace (desktop)', true);
    // #88: the Showcase's Notes are the lead's note (autosave); finding
    // actions open from the problem row; Previous interactions expands.
    await page.locator('.sc').getByRole('textbox', { name: 'Notes' }).fill('Ask for the owner after 3pm');
    await page.getByText('Saved just now').waitFor();
    await page.getByTestId('sc-finding').first().getByRole('button').click();
    await page.locator('.sc-detail').getByRole('button', { name: 'Confirm' }).click();
    await page.getByText('Saved. The finding keeps its history.').waitFor();
    await page.getByTestId('sc-prev').getByRole('button').click();
    await page.getByText('No earlier calls.').waitFor();
    const noted = (await h.db.query(`select n.body from ops.lie_lead_notes n join ops.lie_businesses b on b.id=n.business_id where b.name=$1`, [first])).rows;
    expect(noted.map((r: any) => r.body)).toEqual(['Ask for the owner after 3pm']);
    await shot(page, 'call-workspace-desktop');
    // A saved outcome advances to a clean card.
    await page.getByRole('button', { name: 'No answer' }).click();
    await pos(page, 'Prospect 2 of 5');
    expect(await page.locator('.sc .ios-title').innerText()).not.toBe(first);
    // Intake and meeting prep (the Interested drawer, inline) with booking.
    await page.getByRole('button', { name: 'Intake and meeting prep' }).click();
    const drawer = page.getByRole('complementary', { name: 'Interested' });
    await drawer.getByRole('heading', { name: 'Booking' }).waitFor();
    await drawer.getByLabel('Name').fill('Jordan Lee');
    await drawer.getByLabel('Best email').fill('jordan@prospect.example');
    await drawer.getByRole('button', { name: 'Save intake and mark Interested' }).click();
    await drawer.getByText('Intake saved').waitFor();
    await drawer.getByRole('button', { name: 'Save prospect' }).click();
    await drawer.getByRole('button', { name: 'Show free times' }).waitFor();
    await drawer.getByRole('button', { name: 'Show free times' }).click();
    await drawer.locator('.lie-slot').first().click();
    await drawer.getByRole('button', { name: 'Review' }).click();
    await drawer.getByRole('button', { name: 'Confirm booking' }).waitFor();
    await axe(page, 'interested drawer (desktop)', true);
    await shot(page, 'interested-drawer-desktop', true);
    await drawer.getByRole('button', { name: 'Confirm booking' }).click();
    await drawer.getByText('Booked.').waitFor();
    await drawer.getByText(/waits for owner approval in Deliveries/).waitFor();
    await shot(page, 'booking-status-desktop');
    await drawer.getByRole('button', { name: 'Close drawer' }).click();
    await pos(page, 'Prospect 3 of 5');

    // Phone: one column, natural scroll, same tabs and outcome.
    await page.setViewportSize({ width: 390, height: 844 });
    // One column on a phone: the review card's mobile order.
    expect(await page.locator('.sc-wrap').evaluate((el: any) => (globalThis as any).getComputedStyle(el).display)).toBe('flex');
    await axe(page, 'calling workspace (phone)', true);
    await shot(page, 'call-workspace-phone', true);
    await page.getByRole('tab', { name: 'Pitch' }).click();
    await shot(page, 'call-workspace-phone-pitch');
    await page.setViewportSize({ width: 820, height: 1180 });
    // The shell opens its side drawer when the viewport crosses into tablet; reload for a clean tablet view.
    await page.reload();
    await page.getByRole('tab', { name: 'Showcase' }).click();
    await shot(page, 'call-workspace-tablet');

    for (const [name, w, hgt] of [['desktop', 1440, 900], ['phone', 390, 844]] as const) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.goto(`${ORIGIN}/app/outreach/follow-ups`);
      await page.getByText('Owner on a job until 3').waitFor();
      await axe(page, `follow-ups (${name})`);
      await shot(page, `follow-ups-${name}`, true);
      await page.goto(`${ORIGIN}/app/outreach/scoreboard`);
      await page.getByRole('heading', { name: 'Rates' }).waitFor();
      await page.waitForLoadState('networkidle');
      await axe(page, `scoreboard (${name})`);
      await shot(page, `scoreboard-${name}`, true);
    }
    // Reopen a follow-up's showcase without a session.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/app/outreach/follow-ups`);
    await page.getByRole('link', { name: 'Reopen showcase' }).first().click();
    await pos(page, 'Reopened lead');
    await page.getByRole('heading', { name: 'Call outcome' }).waitFor();
    await ctx.close();
  }, 180_000);

  it('the prospect questionnaire renders palette ideas with contrast checks (phone and desktop)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/portal.html#/lq/${guestToken}`);
    await page.getByRole('heading', { name: /A few questions for/ }).waitFor();
    expect(await page.getByText(/password/i).count()).toBeLessThanOrEqual(1); // only "We never ask for passwords."
    await page.getByLabel(/color word or hex/).fill('navy');
    await page.getByRole('button', { name: 'Show ideas' }).click();
    await page.locator('.lie-pal').first().waitFor();
    await page.locator('.lie-pal').first().getByRole('button', { name: 'Use this' }).click();
    await page.getByText(/saved \d/).waitFor({ timeout: 5000 });
    await page.locator('.lie-pals').scrollIntoViewIfNeeded();
    await axe(page, 'guest questionnaire (phone)');
    await shot(page, 'guest-questionnaire-phone');
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, 'guest-questionnaire-desktop', true);
    await ctx.close();
  }, 60_000);
});
