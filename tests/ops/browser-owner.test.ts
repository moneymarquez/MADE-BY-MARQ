import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness } from './harness';
import { withoutMockupPairs } from './axe-mockup';

// Issue #79 in a real browser: the owner line on Approvals cards and in
// Review mode ("Owner unknown" when nothing was found), and the call
// screen's Owner panel — the TruePeopleSearch button (a link only; nothing
// is fetched), pasting an owner cell, number status from the outcome, and a
// Do-Not-Call personal cell that only the owner can allow. Fixture pages and
// synthetic numbers; nobody is called.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3227;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');

const NAMES = ['Desert Fade Barbers', 'Gilbert Glow Salon'];
const rec = (n: number) => ({
  source: 'gmaps', release: '2026-12-14', source_id: `gmaps:${8000 + n}`, region: 'Mesa, AZ', name: NAMES[n], industry: 'personal_care', categories: [],
  websites: [`https://own${n}.example/`], phones: [`+1480555${6000 + n}`], socials: [], rating: 4.7, review_count: 40,
  address: { freeform: `${n + 1} Main St`, locality: 'Mesa', postcode: '85201', region: 'AZ', country: 'US' }, lat: 33.41, lon: -111.83,
  attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }],
});

(ready ? describe : describe.skip)('#79 owner and owner numbers in a browser', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let fade = '';

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'lie-79b-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612140100.ndjson'), NAMES.map((_, i) => JSON.stringify(rec(i))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    const P = h.providers.state.lie.pages;
    const html = (b: string) => `<html><head><meta name="viewport" content="width=device-width"><title>x</title></head><body>${b}</body></html>`;
    P.set('https://own0.example/', { finalUrl: 'https://own0.example/', outcome: 'ok', status: 200, frameAllowed: true, html: html('<h1>Desert Fade Barbers</h1><p>Call 480-555-6000.</p><a href="/about">About us</a>') });
    P.set('https://own0.example/about', { finalUrl: 'https://own0.example/about', outcome: 'ok', status: 200, frameAllowed: true, html: html('<p>Owned and operated by Maria Lopez since 2012. Text her at 480-555-7100.</p>') });
    P.set('https://own1.example/', { finalUrl: 'https://own1.example/', outcome: 'ok', status: 200, frameAllowed: true, html: html('<h1>Gilbert Glow Salon</h1><p>Family owned. Call 480-555-6001.</p>') });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@own-ui.test', 'owner');
    const c = (await owner.post('/api/lie/searches', { name: 'Mesa owners', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: ['personal_care'], problemFilters: [] })).body.id;
    await owner.post(`/api/lie/searches/${c}/runs`, { file: 'az-mesa-gmaps-202612140100.ndjson', target: 10, idempotencyKey: key(), limits: { pages: 20, pages_per_business: 2 } });
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    fade = (await h.db.query(`select o.id from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where b.name='Desert Fade Barbers'`)).rows[0].id;
    // A registry file that lists the cell the caller will paste.
    await owner.post('/api/lie/dnc/import', { fileName: '480.txt', csv: '480,5558888\n' });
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
  const shot = (page: any, name: string) => page.screenshot({ path: join(SHOTS, `owner-${name}.png`), fullPage: true });

  it('shows the owner (with source) or "Owner unknown" on Approvals cards and in Review mode', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner@own-ui.test', '/app/outreach/calls');
    const fadeCard = page.locator('.or-ap-card').filter({ hasText: 'Desert Fade Barbers' });
    await fadeCard.getByText('Maria Lopez, owner').waitFor();
    expect(await fadeCard.getByRole('link', { name: /Business website/ }).getAttribute('href')).toBe('https://own0.example/about');
    await fadeCard.getByText('medium confidence').waitFor();
    await page.locator('.or-ap-card').filter({ hasText: 'Gilbert Glow Salon' }).getByText('Owner unknown').waitFor();
    await page.getByRole('button', { name: 'Review mode' }).click();
    const dlg = page.getByRole('dialog', { name: 'Review mode' });
    await dlg.locator('.ios-info').getByText('Maria Lopez, owner').waitFor();
    await axe(page, 'review mode with owner', '.rv', true);
    await page.keyboard.press('Escape');
    await noSideways(page);
    expect(errors).toEqual([]);
    await ctx.close();
  });

  for (const vp of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }] as const) {
    it(`call screen: find owner phone, paste a cell, statuses and Do Not Call (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'owner@own-ui.test', `/app/outreach/call/lead/${fade}`);
      const panel = page.locator('.or-ownerp');
      await panel.getByText('Maria Lopez, owner').waitFor();
      const tps = panel.getByRole('link', { name: /Find owner phone/ });
      expect(await tps.getAttribute('href')).toBe('https://www.truepeoplesearch.com/results?name=Maria%20Lopez&citystatezip=Mesa%2C%20AZ');
      expect(await tps.getAttribute('target')).toBe('_blank');
      // The extra number from the About page is listed with its source.
      await panel.getByText('(480) 555-7100').waitFor();
      await panel.getByText('Listed on website').waitFor();
      // Call details name the owner with the source and confidence.
      await page.getByRole('list', { name: 'Call details' }).getByText(/Business website.* confidence/).waitFor();
      if (vp.name === 'phone') {
        // Touch targets in the Owner panel are at least 44px tall on a phone.
        const heights = await panel.locator('a.button, button').evaluateAll((els: any[]) => els.filter((e) => e.offsetParent && !e.classList.contains('link')).map((e) => [e.textContent.trim(), Math.round(e.getBoundingClientRect().height)]));
        expect(heights.length).toBeGreaterThan(3);
        for (const [t, ht] of heights) expect(ht, t).toBeGreaterThanOrEqual(44);
      }
      if (vp.name === 'desktop') {
        // Paste two cells: one ordinary, one on the imported Do Not Call list.
        await panel.getByLabel('Owner cell').fill('(480) 555-8801');
        await panel.getByRole('button', { name: 'Add number' }).click();
        await panel.getByText('(480) 555-8801').waitFor();
        await panel.getByLabel('Owner cell').fill('480-555-8888');
        await panel.getByRole('button', { name: 'Add number' }).click();
        const dncRow = panel.locator('.or-phones li').filter({ hasText: '(480) 555-8888' });
        await dncRow.getByText('On the Do Not Call list: calling is blocked.').waitFor();
        expect(await dncRow.getByRole('link', { name: 'Call' }).count()).toBe(0);
        // Mark the first cell disconnected from the outcome panel.
        const row = panel.locator('.or-phones li').filter({ hasText: '(480) 555-8801' });
        expect(await row.getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('tel:+14805558801');
        await row.getByRole('link', { name: 'Call' }).evaluate((a: any) => a.addEventListener('click', (e: any) => e.preventDefault(), { once: true }));
        await row.getByRole('link', { name: 'Call' }).click();
        const oc = page.locator('.or-outcome');
        await oc.getByText('Number you called: (480) 555-8801').waitFor();
        await oc.getByRole('button', { name: 'Disconnected' }).click();
        await oc.getByRole('button', { name: 'No answer' }).click();
        await expect.poll(async () => (await h.db.query(`select status, bad_reason from ops.lie_owner_phones where phone_e164='+14805558801'`)).rows[0]).toEqual({ status: 'bad', bad_reason: 'disconnected' });
        // The owner allows the DNC cell with a reason.
        await page.goto(`${ORIGIN}/app/outreach/call/lead/${fade}`);
        const dncRow2 = page.locator('.or-ownerp .or-phones li').filter({ hasText: '(480) 555-8888' });
        await dncRow2.getByRole('button', { name: 'Override (owner)' }).click();
        await dncRow2.getByLabel('Why calling is allowed').fill('Written permission from the owner on file');
        await dncRow2.getByRole('button', { name: 'Allow calls' }).click();
        await dncRow2.getByText('owner allowed').waitFor();
        await page.locator('.or-ownerp .or-phones li').filter({ hasText: '(480) 555-8801' }).getByText('Bad number: disconnected').waitFor();
      }
      await page.waitForLoadState('networkidle');
      await noSideways(page);
      await axe(page, `call screen owner (${vp.name})`, 'main', true);
      await shot(page, `call-${vp.name}`);
      expect(errors).toEqual([]);
      await ctx.close();
    });
  }
});
