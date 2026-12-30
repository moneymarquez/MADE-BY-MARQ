import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness } from './harness';

// The owner's 90-day sprint panel on Home, in a real browser: Start, the
// next action from a real callback, opening the record and coming back to
// the queue, a delivery day that keeps the promise, close-out, the panel
// hidden for managers and reps and when the flag is off, and the offline
// state. axe on each state, nothing scrolls sideways, and screenshots at
// 390 and 1440 in light and dark. Synthetic fixtures only.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3241;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.SPRINT_SHOTS ?? join(process.cwd(), 'test-results', 'sprint');

(ready ? describe : describe.skip)('owner sprint panel in a browser', () => {
  let h: Harness;
  let browser: any;
  let callbackOpp = '';

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_SPRINT: 'on', OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@sprint-ui.test', 'owner');
    await h.user('manager@sprint-ui.test', 'manager');
    await h.user('rep@sprint-ui.test', 'staff');
    // Synthetic call lists: twelve Quick Wins and four Growth leads, one callback.
    const camp = async (mode: string) => (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,$2,$3,'UT','{Salt Lake}','{barber}') returning id`, [h.orgId, `Synthetic ${mode}`, mode])).rows[0].id as string;
    const qw = await camp('quick_wins');
    const gr = await camp('free_scrape');
    let n = 0;
    const lead = async (c: string, status = 'qualified') => {
      n++;
      const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, hq_county, state, timezone, industry)
        values ($1,$2,$3,lower($3),$4,'Herriman','Salt Lake','UT','America/Denver','barber') returning id`, [h.orgId, `ui-${n}`, `Synthetic Barber ${n}`, `+1801555${String(2000 + n)}`])).rows[0].id;
      return (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, status, approval_status) values ($1,$2,$3,'{}',$4,'approved') returning id`, [h.orgId, b, c, status])).rows[0].id as string;
    };
    callbackOpp = await lead(qw, 'callback');
    await h.db.query(`insert into ops.lie_follow_ups (organization_id, opportunity_id, reason, due_at, timezone, assigned_to) values ($1,$2,'Asked to talk after lunch', now() - interval '5 minutes','America/Denver',$3)`, [h.orgId, callbackOpp, owner.membershipId]);
    for (let i = 0; i < 12; i++) await lead(qw);
    for (let i = 0; i < 4; i++) await lead(gr);
    await h.db.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, is_demo, dedupe_key, occurred_at) values ($1,'payment',30000,'usd',false,false,$2, now() + interval '1 second')`, [h.orgId, key()]);
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string, path = '/app/overview') {
    await page.goto(`${ORIGIN}${path}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
  }
  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const sideways = (page: any) => page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; });
  const panel = (page: any) => page.locator('section.sp-panel');

  it('owner: Start, the callback first, open it, return to the queue, delivery day keeps the promise', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    await signIn(page, 'owner@sprint-ui.test');
    const p = panel(page);
    await p.getByRole('heading', { name: 'Your guided sales day' }).waitFor();
    // Home below the panel is unchanged.
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.waitForTimeout(300);
    await axe(page, 'sprint before start');
    await page.screenshot({ path: join(SHOTS, 'owner-before-start-1440-light.png') });
    await p.getByRole('button', { name: 'Start day 1' }).click();
    const d = page.locator('dialog[open]');
    await d.getByRole('button', { name: 'Start day 1' }).click();
    await p.getByRole('heading', { name: 'Day 1 of 90' }).waitFor();
    const next = p.locator('article.sp-next');
    expect(await next.getByRole('heading', { level: 3 }).innerText()).toMatch(/^Call back Synthetic Barber/);
    expect(await next.innerText()).toContain('They asked for a callback: Asked to talk after lunch');
    // Promises cannot be deferred from here.
    expect(await next.getByRole('button', { name: 'Defer' }).count()).toBe(0);
    expect(await p.innerText()).toContain('$300 collected since Start');
    expect(await p.innerText()).toContain('First $300 reached.');
    expect(await p.locator('.sp-lanes li').first().innerText()).toContain('12 ready');
    // Opening the record goes to the lead; coming back recomputes the queue.
    await next.getByRole('link', { name: 'Open' }).click();
    await page.waitForURL(`**/app/outreach/call/lead/${callbackOpp}`);
    await page.goBack();
    await p.getByRole('heading', { name: 'Day 1 of 90' }).waitFor();
    // A delivery day needs a reason and keeps the callback first; lanes hide.
    await p.locator('summary', { hasText: 'Today’s plan' }).click();
    const suggested = await p.locator('.sp-mode').innerText();
    if (suggested !== 'Delivery only') {
      await p.getByRole('button', { name: 'Delivery only' }).click();
      await d.getByLabel('Why').fill('Client launch due today');
      await d.getByRole('button', { name: 'Switch' }).click();
    }
    await page.waitForFunction(() => (globalThis as any).document.querySelector('.sp-mode')?.textContent === 'Delivery only');
    expect(await p.locator('.sp-lanes').count()).toBe(0);
    expect(await next.getByRole('heading', { level: 3 }).innerText()).toMatch(/^Call back/);
    const day = (await h.db.query(`select mode, mode_reason from ops.owner_sprint_days`)).rows[0];
    expect(day.mode).toBe('delivery');
    await p.getByRole('button', { name: 'Sales day' }).click();
    if (await d.count()) { await d.getByLabel('Why').fill('Back to selling'); await d.getByRole('button', { name: 'Switch' }).click(); }
    await page.waitForFunction(() => (globalThis as any).document.querySelector('.sp-mode')?.textContent === 'Sales day');
    // Close out: before 5 PM it asks for the blocker and next action.
    await p.getByRole('button', { name: 'Close out the day' }).click();
    await d.getByLabel('Blocker').fill('Waiting on a client’s booking login');
    await d.getByLabel('Next action').fill('Call Synthetic Barber 2 at 9');
    await d.getByRole('button', { name: 'Close the day' }).click();
    await p.locator('.sp-closed').waitFor();
    await axe(page, 'sprint closed');
    await p.locator('.sp-closed').getByRole('button', { name: 'Reopen' }).click();
    await p.locator('.sp-closed').waitFor({ state: 'detached' });
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action like 'sprint.%'`)).rows[0].n).toBeGreaterThanOrEqual(4);
    // Nothing was sent or queued by any of this.
    expect((await h.db.query(`select count(*)::int n from ops.outbox_jobs`)).rows[0].n).toBe(0);
    await ctx.close();
  });

  it('Power Hour: Quick Wins / Growth / All lanes and the owner playbook', async () => {
    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await signIn(page, 'owner@sprint-ui.test', '/app/outreach/calls');
      await page.getByRole('group', { name: 'Lane' }).waitFor();
      await page.goto(`${ORIGIN}/app/outreach/calls?lane=quick_wins`);
      const lanes = page.getByRole('group', { name: 'Lane' });
      await lanes.waitFor();
      // The callback lead is in Follow-ups, not the queue: 12 Quick Wins, 4 Growth.
      expect(await lanes.getByRole('button', { name: /Quick Wins/ }).getAttribute('aria-pressed')).toBe('true');
      expect(await lanes.getByRole('button', { name: /Quick Wins/ }).innerText()).toMatch(/12/);
      expect(await lanes.getByRole('button', { name: /Growth/ }).innerText()).toMatch(/4/);
      expect(await page.getByRole('button', { name: 'Call these 12' }).count()).toBe(1);
      const pb = page.locator('details.or-playbook');
      await pb.locator('summary').click();
      expect(await pb.innerText()).toContain('Booking Boost');
      expect(await pb.innerText()).toContain('shorter path from that post to an appointment');
      await page.waitForTimeout(300);
      await axe(page, `power hour ${width} ${scheme}`);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: join(SHOTS, `power-hour-lanes-${width}-${scheme}.png`), fullPage: true });
      await lanes.getByRole('button', { name: /Growth/ }).click();
      expect(page.url()).toContain('lane=growth');
      expect(await page.getByRole('button', { name: 'Call these 4' }).count()).toBe(1);
      expect(await page.locator('details.or-playbook summary').innerText()).toContain('Customer Acquisition System');
      await lanes.getByRole('button', { name: /All/ }).click();
      expect(page.url()).not.toContain('lane=');
      expect(await page.locator('details.or-playbook').count()).toBe(0);
      await ctx.close();
    }
    // On a lead, the owner sees the preset for its industry.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const id = (await h.db.query(`select o.id from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id where c.mode='quick_wins' and o.status='qualified' limit 1`)).rows[0].id;
    await signIn(page, 'owner@sprint-ui.test', `/app/outreach/call/lead/${id}`);
    const pb = page.locator('details.or-playbook');
    await pb.waitFor();
    await pb.locator('summary').click();
    expect(await pb.innerText()).toContain('Chair to time slot');
    await axe(page, 'lead playbook');
    await ctx.close();
  });

  it('results page: weekly cohort by lane, milestones, one recommendation, CSV; owner only', async () => {
    // Three first contacts today: two Quick Wins (one interested), one Growth.
    const opps = (await h.db.query(`select o.id, c.mode from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id where o.status='qualified' order by c.mode desc, o.created_at limit 20`)).rows;
    const qw = opps.filter((o: any) => o.mode === 'quick_wins').slice(-2), gr = opps.filter((o: any) => o.mode !== 'quick_wins').slice(-1);
    const owner = (await h.db.query(`select m.id from ops.memberships m where m.role='owner' and m.organization_id=$1 limit 1`, [h.orgId])).rows[0].id;
    for (const [o, outcome] of [[qw[0].id, 'interested'], [qw[1].id, 'declined'], [gr[0].id, 'declined']]) {
      await h.db.query(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, idempotency_key) values ($1,$2,$3,$4,'owner','unknown',$5)`, [h.orgId, o, owner, outcome, key()]);
    }
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await signIn(page, 'owner@sprint-ui.test');
    await panel(page).getByRole('link', { name: 'Results' }).click();
    await page.waitForURL('**/app/overview/sprint');
    for (const [width, scheme] of [[1440, 'light'], [390, 'dark']] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: scheme });
      const r = page.locator('section.sp-results');
      await r.getByRole('heading', { name: /^Results · day \d+$/ }).waitFor();
      if (width === 1440) {
        const rows = r.locator('table.sp-table tbody tr');
        expect(await rows.count()).toBe(2);
        expect(await rows.nth(0).innerText()).toMatch(/Quick Wins\s+2\s+1\s+50%/);
        expect(await rows.nth(1).innerText()).toMatch(/Growth\s+1\s+0/);
        expect(await r.locator('table.sp-table tbody th').first().innerText()).toMatch(/running/i);
      } else {
        const wk = r.locator('ol.sp-weeks > li').first();
        expect(await wk.innerText()).toMatch(/Week 1[\s\S]*running/);
        expect(await wk.getByLabel('Quick Wins').innerText()).toMatch(/Reached 2[\s\S]*Responded 1 \(50%\)/);
      }
      expect(await r.locator('article.sp-next h3').innerText()).toBe('Finish the first full week before changing anything.');
      expect(await r.locator('.sp-miles li').first().innerText()).toMatch(/\$300[\s\S]*Day 7 goal \$300 · in progress/);
      const csv = await r.getByRole('link', { name: 'Download CSV' }).getAttribute('href');
      expect(decodeURIComponent(csv!.split(',').slice(1).join(','))).toContain('1,');
      await page.waitForTimeout(300);
      await axe(page, `results ${width} ${scheme}`);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: join(SHOTS, `sprint-results-${width}-${scheme}.png`), fullPage: true });
    }
    await ctx.close();
  });

  it('screens at 390 and 1440, light and dark: axe-clean, nothing sideways', async () => {
    // One sign-in (the login limit is 10 a minute); viewport and scheme change in place.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, colorScheme: 'light', deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await signIn(page, 'owner@sprint-ui.test');
    await panel(page).getByRole('heading', { name: 'Day 1 of 90' }).waitFor();
    await panel(page).locator('details.sp-queue summary').click();
    for (const width of [390, 1440]) {
      for (const scheme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(350);
        await axe(page, `sprint ${width} ${scheme}`);
        expect(await sideways(page), `sideways at ${width} ${scheme}`).toBeLessThanOrEqual(0);
        await page.evaluate(() => (globalThis as any).scrollTo(0, 0));
        await page.screenshot({ path: join(SHOTS, `owner-today-${width}-${scheme}.png`), fullPage: true });
      }
    }
    await ctx.close();
  });

  it('managers and reps never see it; flag off or offline keeps Home working', async () => {
    for (const email of ['manager@sprint-ui.test', 'rep@sprint-ui.test']) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      const calls: string[] = [];
      page.on('request', (r: { url(): string }) => { if (r.url().includes('/api/sprint')) calls.push(r.url()); });
      await signIn(page, email);
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await page.waitForTimeout(500);
      expect(await panel(page).count(), email).toBe(0);
      expect(calls, email).toEqual([]);
      await ctx.close();
    }
    // Flag off: the server answers enabled:false and Home is as before.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.route('**/api/sprint/today', (route: any) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false }) }));
    await signIn(page, 'owner@sprint-ui.test');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.waitForTimeout(400);
    expect(await panel(page).count()).toBe(0);
    await page.unroute('**/api/sprint/today');
    // Offline: the panel says so and replays nothing.
    await page.reload();
    await panel(page).getByRole('heading', { name: 'Day 1 of 90' }).waitFor();
    await page.route('**/api/sprint/today', (route: any) => route.abort('internetdisconnected'));
    await ctx.setOffline(true);
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event('offline')));
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event('mbm:refresh')));
    await panel(page).getByText(/offline/i).first().waitFor();
    await ctx.setOffline(false);
    await page.unroute('**/api/sprint/today');
    await page.evaluate(() => (globalThis as any).dispatchEvent(new Event('online')));
    await panel(page).getByRole('heading', { name: 'Day 1 of 90' }).waitFor();
    // Home below came back too.
    await page.locator('.mbm-metrics').waitFor();
    await ctx.close();
  });
});
