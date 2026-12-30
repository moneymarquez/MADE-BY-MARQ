import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// The CEO home and growth screens in a real browser, on real API data: the
// approved Overview with Ask Chief of Staff, Today, Needs you, Handled by
// agents and Departments; a decision card approved through the existing
// approvals queue with a fresh step-up; Autonomy; a channel's Work view;
// and the six Lead generation rows unchanged. Sending stays off, so the
// approved drafts are blocked with the reason shown. axe on each screen.
// Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3197;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');

(ready ? describe : describe.skip)('Growth engine screens in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@growth-ui.test', 'owner');
    await h.user('staff@growth-ui.test', 'staff');
    // Two approved leads whose owners gave an email address, with one observed finding each.
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, cities, industries) values ($1,'Mesa roofers','free_scrape','AZ','{Mesa}','{roofing}') returning id`, [h.orgId])).rows[0].id;
    for (const n of [1, 2]) {
      const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, website, website_domain, phone_e164, hq_city, state, industry)
          values ($1,$2,$3,$4,$5,$6,$7,'Mesa','AZ','roofing') returning id`, [h.orgId, `ui-${n}`, `Canyon Roofing ${n}`, `canyon roofing ${n}`, `https://canyon${n}.example/`, `canyon${n}.example`, `+148055520${n}0`])).rows[0].id;
      await h.db.query(`insert into ops.lie_findings (organization_id, business_id, recipe, recipe_version, finding_key, customer_task, observed, hypothesis, discovery_line, simple_service, technical_scope, source_url, checked_at, strength)
          values ($1,$2,'test',1,'no_booking','Book a job online','The site has no way to book or request a quote online.','Customers may call a competitor','How do people book you?','Online booking','Add a booking form',$3,now(),4)`, [h.orgId, b, `https://canyon${n}.example/`]);
      const o = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, approval_status, approval_at, why_call) values ($1,$2,$3,'{"rule":"single_issue_exception"}','approved',now(),'No online booking') returning id`, [h.orgId, b, camp])).rows[0].id;
      await h.db.query(`insert into ops.lie_interest (opportunity_id, organization_id, contact_name, email) values ($1,$2,'Dana Owner',$3)`, [o, h.orgId, `dana${n}@canyon${n}.example`]);
    }
    await owner.stepUp();
    const v = (await owner.get('/api/growth/autonomy')).body.settings.version;
    expect((await owner.put('/api/growth/settings', { sender: { name: 'Marq', business: 'Made by Marq', address: '100 Main St, Mesa, AZ 85201' }, expectedVersion: v })).status).toBe(200);
    expect((await owner.post('/api/growth/runs', { channel: 'business_prospecting', capability: 'prospecting.outreach_draft', idempotencyKey: key() })).status).toBe(200);
    for (let i = 0; i < 10; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  let factor = '';
  async function signIn(page: any, email: string, next = '/app/overview') {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    factor = (await (await resp).json()).factors[0].id as string;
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
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);

  it('owner on a phone: the CEO home, a typed command, and one decision approved exactly', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } })).newPage();
    await signIn(page, 'owner@growth-ui.test');
    for (const s of ['Ask Chief of Staff', 'Today', 'Needs you', 'Handled by agents', 'Departments', 'Needs your attention']) await page.getByRole('heading', { name: s, exact: true }).waitFor();
    // The approved sections are still there, in the same order, under the CEO block.
    const order = await page.$$eval('.mbm-dash h2', (e: any[]) => e.map((x) => x.textContent));
    expect(order.indexOf('Needs you')).toBeLessThan(order.indexOf('Needs your attention'));
    expect(order.slice(order.indexOf('Needs your attention'))).toEqual(['Needs your attention', 'Your workforce', 'Recent activity', 'Today’s schedule', 'Active projects']);
    const rec = page.locator('.ge-needs .mbm-row-title').first();
    expect(await rec.textContent()).toBe('Approve these 2 exact drafts. Each passed the evidence check and an independent review.');
    expect(await page.locator('.mbm-ceo').innerText()).toContain('Test mode: nothing reaches a real person.');
    // Departments: the same six channels, in the Lead generation order.
    expect(await page.$$eval('.mbm-ceo .ge-deps .mbm-row-title', (e: any[]) => e.map((x) => x.textContent))).toEqual(['Business prospecting', 'Paid advertising', 'Website inquiries', 'Recruitment', 'Referrals', 'Organic marketing']);
    await noSideways(page);
    await axe(page, 'CEO home (phone)');
    await page.screenshot({ path: join(SHOTS, 'after-overview-390.png'), fullPage: true });

    // Ask Chief of Staff answers from real data; "approve" in chat approves nothing.
    await page.getByLabel('Ask a question or give an instruction').fill('What do I need to do today?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.ge-answer').getByText(/needs? you\. Most important first/).waitFor();
    await page.getByLabel('Ask a question or give an instruction').fill('approve all');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.ge-answer').getByText('Nothing said here approves anything', { exact: false }).waitFor();
    expect((await h.db.query(`select count(*)::int n from ops.approvals where kind='growth_batch' and status='pending'`)).rows[0].n).toBe(1);

    // The decision card: recommendation first, the exact drafts, their evidence and reviews.
    await rec.click();
    await page.getByRole('heading', { name: 'First email to a prospect: 2 exact drafts' }).waitFor();
    await page.getByText('Recommendation:', { exact: false }).first().waitFor();
    expect(await page.locator('.ge-draft').count()).toBe(2);
    expect(await page.locator('.ge-draft').first().innerText()).toContain('no way to book');
    expect(await page.locator('.ge-draft .ge-footer').first().innerText()).toContain('Made by Marq');
    await axe(page, 'decision card');
    await page.screenshot({ path: join(SHOTS, 'after-decision-390.png'), fullPage: true });
    await page.getByRole('button', { name: 'Approve all 2' }).click();
    // A fresh step-up is required at the moment of approval.
    const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
    if (await dialog.isVisible().catch(() => false) || await dialog.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      await dialog.getByLabel('Password').fill('pw-owner@growth-ui.test');
      await dialog.getByLabel('Authenticator code').fill(fixtureTotp(factor));
      await dialog.getByRole('button', { name: 'Confirm' }).click();
    }
    await page.getByText('Approved. Each item is checked again right before it goes out.').waitFor();
    for (let i = 0; i < 10; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    const xs = (await h.db.query(`select state, blocked_reason from ops.ge_actions where organization_id=$1`, [h.orgId])).rows;
    expect(xs).toHaveLength(2);
    expect(xs.every((x: any) => x.state === 'blocked' && /OPS_FLAG_OUTREACH/.test(x.blocked_reason))).toBe(true);
    expect(h.providers.state.sentEmails).toHaveLength(0);
    await page.close();
  }, 120_000);

  it('Autonomy, a channel’s Work view and the six Lead generation rows', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 } })).newPage();
    await signIn(page, 'owner@growth-ui.test');
    await page.getByRole('heading', { name: 'Needs you', exact: true }).waitFor();
    // The blocked approved items are one honest decision, not two alerts.
    await page.locator('.ge-needs').getByText(/OPS_FLAG_OUTREACH/).first().waitFor();
    await noSideways(page);
    await axe(page, 'CEO home (desktop)');
    await page.screenshot({ path: join(SHOTS, 'after-overview-1440.png'), fullPage: true });

    await page.goto(`${ORIGIN}/app/outreach/autonomy`);
    await page.getByRole('heading', { name: 'All growth work' }).waitFor();
    for (const s of ['Sender details', 'AI spending', 'Business prospecting', 'Paid advertising', 'Website inquiries', 'Recruitment', 'Referrals', 'Organic marketing', 'Change history']) await page.getByRole('heading', { name: s, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Use $75 a month, $5 a day' }).waitFor();
    // First contact can never be set to Auto: the control is not offered.
    const first = page.locator('.ge-cap', { hasText: 'First email to a prospect' });
    expect(await first.getByRole('button', { name: 'Auto' }).count()).toBe(0);
    expect(await first.innerText()).toContain('Always needs your approval');
    await axe(page, 'Autonomy');
    await page.screenshot({ path: join(SHOTS, 'after-autonomy-1440.png'), fullPage: true });
    // The AI spending card at phone and desktop widths, light and dark.
    const card = page.locator('section[aria-labelledby="ge-sp-h"]');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await card.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
        await axe(page, `AI spending ${width} ${scheme}`);
        await card.screenshot({ path: join(SHOTS, `ai-spending-${width}-${scheme}.png`) });
      }
    }
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(`${ORIGIN}/app/outreach/channel/business_prospecting/work`);
    await page.getByRole('heading', { name: 'Runs' }).waitFor();
    expect(await page.getByRole('link', { name: 'Work', exact: true }).getAttribute('aria-current')).toBe('page');
    await page.getByText('Pitch drafts and call cards').first().waitFor();
    await axe(page, 'channel work');
    await page.screenshot({ path: join(SHOTS, 'after-channel-work-1440.png'), fullPage: true });

    await page.goto(`${ORIGIN}/app/outreach`);
    await page.getByRole('heading', { name: 'Lead generation channels' }).waitFor();
    await page.locator('.ge-leadgen').waitFor();
    expect(await page.$$eval('#or-ch ~ .or-list .or-row strong', (e: any[]) => e.map((x) => x.textContent))).toEqual(['Business prospecting', 'Paid advertising', 'Website inquiries', 'Recruitment', 'Referrals', 'Organic marketing']);
    await axe(page, 'Outreach home');
    await page.screenshot({ path: join(SHOTS, 'after-outreach-1440.png'), fullPage: true });
    await page.close();
  }, 120_000);

  it('staff see no growth controls', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } })).newPage();
    await signIn(page, 'staff@growth-ui.test', '/app/home');
    expect(await page.locator('.mbm-ceo').count()).toBe(0);
    await page.goto(`${ORIGIN}/app/outreach/autonomy`);
    await page.getByText('Autonomy is for the owner and managers.').waitFor();
    await page.close();
  }, 90_000);
});
