import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// The Lead Card call-result dock in a real browser. Each button is checked
// against the server: No answer saves and moves on, Not interested and Do
// not call confirm first, Book meeting opens the booking form, Client
// profile creates one Onboarding profile (a second tap opens the same one).
// Skip and swipe move through the session. Synthetic Mesa, AZ listings,
// fixtures only; sending flags off.
//
// Based on the #105 setup: issue #105 in a real browser: iOS 26 Liquid Glass, Light (Direction A) and
// Obsidian Dark (Direction B). Checks the theme contract (Auto follows the
// OS live, the Light/Dark override persists in localStorage `mbm-theme`, is
// applied before the app's JavaScript runs, beats the OS setting, and keeps
// both theme-color tags in step), the floating tab bar (exactly Home, Calls,
// Email, Leads; hidden on the Lead Card, where the action dock shows), the
// desktop glass rail, no sideways scroll at 375/393, and axe in both modes.
// Screenshots go to IOS26_SHOTS. Synthetic Mesa, AZ listings, fixtures only.
// Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3232;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.DOCK_SHOTS ?? join(process.cwd(), 'test-results', 'call-dock');

const NAMES = ['MVP Plumbing', 'Farnsworth Heating & Cooling', 'Discount Locksmith LLC', 'Gilbert Glow Salon', 'Red Mountain Painting', 'East Valley Handyman'];
const IND = ['plumbing', 'hvac', 'locksmith', 'personal_care', 'painting', 'handyman'];
const rec = (n: number) => ({
  source: 'gmaps', release: '2026-12-20', source_id: `gmaps:${7000 + n}`, region: 'Mesa, AZ', name: NAMES[n], industry: IND[n], categories: [],
  websites: n === 5 ? [] : [`https://ios${n}.example/`], phones: [`+1480555${String(1900 + n)}`], socials: [], rating: 4.8, review_count: 142 - n,
  address: { freeform: `${n + 1} Main St`, locality: 'Mesa', postcode: '85201', region: 'AZ', country: 'US' }, lat: 33.41, lon: -111.83,
  attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }],
});
const PAGE = (n: number) => `<html><head><title>${NAMES[n]}</title></head><body><h1>${NAMES[n]}</h1><p>Call 480-555-${1900 + n}.</p></body></html>`;
const ok = (r: { status: number; body: any }, what: string) => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

(ready ? describe : describe.skip)('Lead Card call-result dock', () => {
  let h: Harness;
  let browser: any;
  let dir: string;
  let state: any;
  let sessionId = '';
  let owner: Session;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dir = mkdtempSync(join(tmpdir(), 'calldock-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612200000.ndjson'), NAMES.map((_, i) => JSON.stringify(rec(i))).join('\n'));
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    for (let n = 0; n < NAMES.length; n++) h.providers.state.lie.pages.set(`https://ios${n}.example/`, { finalUrl: `https://ios${n}.example/`, outcome: 'ok', status: 200, html: PAGE(n), frameAllowed: false });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@ios26.test', 'owner');
    const c = ok(await owner.post('/api/lie/searches', { name: 'East Valley trades', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: [...new Set(IND)], problemFilters: [] }), 'search');
    ok(await owner.post(`/api/lie/searches/${c.id}/runs`, { file: 'az-mesa-gmaps-202612200000.ndjson', target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    for (const card of ok(await owner.get('/api/lie/approvals?limit=200'), 'approvals').cards) ok(await owner.post(`/api/lie/approvals/${card.id}`, { decision: 'approve' }), 'approve');
    sessionId = ok(await owner.post('/api/lie/sessions', { size: 5, idempotencyKey: key() }), 'session').id;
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
  const lead = async (theme: 'light' | 'dark' = 'light', touch = false) => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, colorScheme: theme, storageState: state, serviceWorkers: 'block', hasTouch: touch, isMobile: touch });
    const page = await ctx.newPage();
    await page.goto(`${ORIGIN}/app/outreach/call/${sessionId}`);
    await page.locator('.or-company').waitFor();
    return { ctx, page };
  };
  const company = (page: any) => page.locator('.or-company').innerText();
  const dock = (page: any) => page.getByRole('navigation', { name: 'Call results' });

  it('shows the five call results, passes axe in light and dark, and hides the tab bar', async () => {
    for (const theme of ['light', 'dark'] as const) {
      const { ctx, page } = await lead(theme);
      const names = await dock(page).getByRole('button').allInnerTexts();
      expect(names.map((t: string) => t.replace(/\s+/g, ' ').trim())).toEqual(['No answer', 'Not interested', 'Do not call', 'Book meeting', 'Client profile']);
      expect(await page.locator('.mbm-tabbar').count()).toBe(0);
      expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
      // Each dock button is a 44px-plus touch target.
      for (const b of await dock(page).getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await axe(page, `lead card ${theme}`);
      await page.screenshot({ path: join(SHOTS, `lead-dock-${theme}-390.png`) });
      await ctx.close();
    }
  }, 120_000);

  it('Skip and a left swipe move to the next lead; a right swipe goes back', async () => {
    const { ctx, page } = await lead('light', true);
    const first = await company(page);
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => company(page)).not.toBe(first);
    const second = await company(page);
    const swipe = (dx: number) => page.evaluate((dx: number) => {
      const g = globalThis as any;
      const el = g.document.querySelector('.or-call-head');
      const r = el.getBoundingClientRect();
      const mk = (x: number) => new g.Touch({ identifier: 1, target: el, clientX: x, clientY: r.top + 40 });
      const x0 = r.left + r.width / 2;
      el.dispatchEvent(new g.TouchEvent('touchstart', { bubbles: true, touches: [mk(x0)], changedTouches: [mk(x0)] }));
      el.dispatchEvent(new g.TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [mk(x0 + dx)] }));
    }, dx);
    await swipe(140);
    await expect.poll(() => company(page)).toBe(first);
    await swipe(-140);
    await expect.poll(() => company(page)).toBe(second);
    // A small drag (a scroll, not a swipe) does nothing.
    await swipe(-30);
    await page.waitForTimeout(300);
    expect(await company(page)).toBe(second);
    await ctx.close();
  }, 60_000);

  it('No answer saves at once and moves on; Not interested and Do not call confirm first', async () => {
    const { ctx, page } = await lead();
    const first = await company(page);
    await dock(page).getByRole('button', { name: 'No answer' }).click();
    await expect.poll(() => company(page)).not.toBe(first);

    const second = await company(page);
    await dock(page).getByRole('button', { name: 'Not interested' }).click();
    const dlg = page.getByRole('dialog', { name: 'Not interested' });
    await dlg.waitFor();
    // Cancel keeps the lead.
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    expect(await company(page)).toBe(second);
    await dock(page).getByRole('button', { name: 'Not interested' }).click();
    await page.getByRole('dialog', { name: 'Not interested' }).getByRole('button', { name: 'Close lead' }).click();
    await expect.poll(() => company(page)).not.toBe(second);

    const third = await company(page);
    await dock(page).getByRole('button', { name: 'Do not call' }).click();
    const dnc = page.getByRole('dialog', { name: 'Do not contact' });
    await dnc.getByRole('button', { name: 'Record do not contact' }).click();
    await expect.poll(() => company(page)).not.toBe(third);
    await ctx.close();

    // The server has the three outcomes.
    const names = [first, second, third];
    const rows = await h.db.query(`select b.name, a.outcome from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_businesses b on b.id=o.business_id where b.name = any($1) order by a.created_at`, [names]);
    expect(rows.rows.map((r: any) => [r.name, r.outcome])).toEqual([[first, 'no_answer'], [second, 'not_interested'], [third, 'do_not_contact']]);
  }, 90_000);

  it('Book meeting opens the booking form; Client profile creates one Onboarding profile and reopens it', async () => {
    const { ctx, page } = await lead();
    const name = await company(page);
    await dock(page).getByRole('button', { name: 'Book meeting' }).click();
    await page.getByLabel('First name').waitFor();
    expect(await page.getByRole('button', { name: 'Meeting booked' }).getAttribute('aria-pressed')).toBe('true');

    await dock(page).getByRole('button', { name: 'Client profile' }).click();
    await page.waitForURL(/\/app\/onboarding\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').pop();
    await page.getByRole('heading', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().waitFor();
    await axe(page, 'onboarding profile from a lead');
    await page.screenshot({ path: join(SHOTS, 'client-profile-from-lead-390.png') });
    // A second tap on the same business opens the same profile.
    await page.goto(`${ORIGIN}/app/outreach/call/${sessionId}`);
    await page.locator('.or-company').waitFor();
    expect(await company(page)).toBe(name);
    await dock(page).getByRole('button', { name: 'Client profile' }).click();
    await page.waitForURL(/\/app\/onboarding\//);
    expect(page.url().split('/').pop()).toBe(id);
    const n = await h.db.query(`select count(*)::int as n from ops.clients where name=$1`, [name]);
    expect(n.rows[0].n).toBe(1);
    await ctx.close();
  }, 90_000);

  it('Call Queue: ranked list with real filter counts; Call these starts a session with the filtered leads', async () => {
    const api = ok(await owner.get('/api/lie/queue'), 'queue') as any[];
    for (const theme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, colorScheme: theme, storageState: state, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await page.goto(`${ORIGIN}/app/outreach/calls`);
      const q = page.getByRole('region', { name: 'Call Queue' });
      await q.locator('.mbm-qcard').first().waitFor();
      const pills = q.getByRole('group', { name: 'Filter the queue' });
      const count = async (name: RegExp) => Number((await pills.getByRole('button', { name }).locator('strong').innerText()).trim());
      expect(await count(/^All/)).toBe(api.length);
      expect(await count(/^No website/)).toBe(api.filter((x) => x.no_website).length);
      expect(await count(/^Score 75\+/)).toBe(api.filter((x) => Number(x.lead_score ?? 0) >= 75).length);
      expect(await q.locator('.mbm-qcard').count()).toBe(api.length);
      expect(await q.locator('.mbm-qcard .nm').first().innerText()).toBe(api[0].name);
      expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
      await axe(page, `call queue ${theme}`);
      await page.screenshot({ path: join(SHOTS, `call-queue-${theme}-390.png`) });
      if (theme === 'dark') {
        await pills.getByRole('button', { name: /^No website/ }).click();
        expect(await pills.getByRole('button', { name: /^No website/ }).getAttribute('aria-pressed')).toBe('true');
        const n = api.filter((x) => x.no_website).length;
        expect(await q.locator('.mbm-qcard').count()).toBe(n);
        if (n) {
          await q.getByRole('button', { name: `Call these ${n}` }).click();
          await page.waitForURL(/\/app\/outreach\/call\/[0-9a-f-]{36}$/);
          await page.locator('.or-company').waitFor();
          expect(api.filter((x) => x.no_website).map((x) => x.name)).toContain(await page.locator('.or-company').innerText());
        }
      }
      await ctx.close();
    }
  }, 120_000);

  it('Notes on the Lead Card autosave, survive a reload and pass axe', async () => {
    const { ctx, page } = await lead('dark');
    const box = page.getByRole('textbox', { name: 'Notes' });
    await box.fill('Ask for Dana after 3pm. Wants online booking.');
    await page.getByText('✓ Saved just now').waitFor();
    await axe(page, 'lead card with notes');
    await page.screenshot({ path: join(SHOTS, 'lead-notes-dark-390.png') });
    await page.reload();
    await expect.poll(() => page.getByRole('textbox', { name: 'Notes' }).inputValue()).toBe('Ask for Dana after 3pm. Wants online booking.');
    await ctx.close();
  }, 60_000);
});

