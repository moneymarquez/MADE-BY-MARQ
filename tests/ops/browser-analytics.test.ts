import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { FIXTURE_STRIPE_SECRET, signStripeLike } from '../../server/ops/providers';
import { broker, harness, tokenOf, TEST_DB, type Harness, type Session } from './harness';

// Analytics (four sections) and Billing (five sections) in a real browser,
// at 390x844 (phone) and 1280x800 (desktop), on real API data from a
// synthetic organization: one paid deal, one open deal and an expense the
// owner records through the form. axe on every section, no sideways scroll,
// owner-only sections hidden and denied for a manager, staff denied. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3203;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.W3_SHOTS ?? join(process.cwd(), 'test-results');
const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }];

(ready ? describe : describe.skip)('Analytics and Billing in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;

  const ok = (r: { status: number; body: any }, what: string) => { if (r.status !== 200) throw new Error(`${what} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const now = () => Math.floor(Date.now() / 1000);
  async function deal(tag: string, amount: number, paid: boolean) {
    const lead = ok(await manager.post('/api/leads', { businessName: `Synthetic ${tag} Co`, contactName: 'Pat', contactEmail: `pat-${tag}@w3-ui.example` }), 'lead');
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposals`, { currency: 'USD', scope: 'Work', lineItems: [{ description: 'Work', quantity: 1, unitMinor: amount }], paymentPlan: [{ label: 'Full', percent: 100, dueDays: 0 }] }), 'proposal');
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit');
    const decide = async (kind: string) => {
      for (const a of (ok(await owner.get('/api/approvals'), 'approvals') as any[]).filter((x) => x.kind === kind)) ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), 'decide');
    };
    await decide('proposal');
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId }), 'accept');
    const ag = ok(await manager.post(`/api/proposals/${p.id}/agreement`, { templateRef: 'mbm-services', templateVersion: '2026-1', agencySignerName: 'Owner', agencySignerEmail: 'owner@example.test' }), 'agreement');
    await decide('agreement_send');
    await h.work();
    ok(await manager.post('/api/dev/simulate/signature', { agreementId: ag.id }), 'sign');
    const inst = (await h.db.query(`select i.id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [conv.engagementId])).rows[0].id;
    const l = ok(await owner.post(`/api/installments/${inst}/pay-link`, {}), 'pay-link');
    await broker(h, 'session', { token: tokenOf(l.url) });
    if (!paid) return;
    const checkout = (await h.db.query(`select checkout_ref from ops.billing_installments where id=$1`, [inst])).rows[0].checkout_ref;
    const raw = JSON.stringify({ id: `evt_w3ui_${tag}`, type: 'checkout.session.completed', livemode: false, created: now(), data: { object: { id: checkout, object: 'checkout.session', amount_total: amount, currency: 'usd', payment_intent: `pi_w3ui_${tag}`, payment_status: 'paid', metadata: { installment_id: inst } } } });
    await h.app.inject({ method: 'POST', url: '/api/webhooks/stripe/made-by-marq', headers: { 'content-type': 'application/json', 'stripe-signature': signStripeLike(FIXTURE_STRIPE_SECRET, raw, now()) }, payload: raw });
  }

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@w3-ui.test', 'owner');
    manager = await h.user('manager@w3-ui.test', 'manager');
    await h.user('staff@w3-ui.test', 'staff');
    await owner.stepUp();
    await deal('paid', 120_000, true);
    await deal('open', 45_000, false);
    browser = await pw!.chromium.launch();
  }, 180_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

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
    return factor;
  }
  async function axe(page: any, where: string) {
    await page.waitForLoadState('networkidle');
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const tab = (page: any, name: string) => page.getByRole('navigation', { name: 'Sections of this page' }).getByRole('link', { name, exact: true });
  const heading = (page: any, name: string) => page.getByRole('heading', { name, exact: true }).first().waitFor();
  // No bulky box grid: no section repeats a row of identical metric cards.
  const noMetricGrid = async (page: any) => expect(await page.locator('main .mbm-metric, main .metric-grid, main .stat-tile').count()).toBe(0);

  for (const vp of VIEWPORTS) {
    it(`owner: four Analytics sections at ${vp.width}x${vp.height}`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'owner@w3-ui.test', '/app/analytics');
      await page.getByRole('heading', { name: 'Analytics', level: 1 }).waitFor();
      await heading(page, 'Sales funnel');
      await heading(page, 'Revenue and acquisition cost');
      await page.getByText('No calls in this period.', { exact: false }).first().waitFor();
      await page.getByText('No acquisition spend (Billing → Expenses) or earned commission', { exact: false }).first().waitFor();
      await heading(page, 'Client lifecycle and operations');
      expect(await page.getByRole('switch', { name: 'Include practice data' }).getAttribute('aria-checked')).toBe('false');
      await noMetricGrid(page);
      await noSideways(page);
      await axe(page, `analytics agency ${vp.name}`);
      await page.screenshot({ path: join(SHOTS, `w3-analytics-agency-${vp.width}.png`), fullPage: true });

      await page.getByRole('button', { name: '90 days' }).click();
      expect(await page.getByRole('button', { name: '90 days' }).getAttribute('aria-pressed')).toBe('true');
      await page.getByText('Last 90 days', { exact: false }).first().waitFor();

      for (const [name, url, h2] of [['Client growth', 'growth', 'Portfolio'], ['AI workforce', 'workforce', 'Workforce quality'], ['Profitability', 'profitability', 'Revenue and cash']] as const) {
        await tab(page, name).click();
        await page.waitForURL(`${ORIGIN}/app/analytics/${url}`);
        await heading(page, h2);
        await noSideways(page);
        await axe(page, `analytics ${url} ${vp.name}`);
        await page.screenshot({ path: join(SHOTS, `w3-analytics-${url}-${vp.width}.png`), fullPage: true });
      }
      // Profitability states its basis (billing basis, not tax accounting); the bar chart has a table view.
      await page.getByText('Billing-basis figures for management use', { exact: false }).first().waitFor();
      await expect.poll(() => page.locator('main').innerText()).toContain('$1,200.00');
      await page.getByText('Show as table').first().click();
      await page.getByRole('table').first().waitFor();
      // Client growth: open the paid client; scope toggles are switches.
      await tab(page, 'Client growth').click();
      await page.getByRole('button', { name: 'Synthetic paid Co' }).click();
      await heading(page, 'Purchased scope');
      expect(await page.getByRole('switch', { name: 'Website UX' }).getAttribute('aria-checked')).toBe('true');
      await page.getByText('Not available').first().waitFor();
      await axe(page, `analytics growth client ${vp.name}`);
      await ctx.close();
    }, 120_000);

    it(`owner: five Billing sections at ${vp.width}x${vp.height}, recording an expense`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const factor = await signIn(page, 'owner@w3-ui.test', '/app/billing');
      await page.getByRole('heading', { name: 'Billing', level: 1 }).waitFor();
      await heading(page, 'Cash and recurring revenue');
      await expect.poll(() => page.locator('main').innerText()).toContain('$1,200.00');
      await expect.poll(() => page.locator('main').innerText()).toContain('No active recurring service plan');
      await noMetricGrid(page);
      await noSideways(page);
      await axe(page, `billing overview ${vp.name}`);
      await page.screenshot({ path: join(SHOTS, `w3-billing-overview-${vp.width}.png`), fullPage: true });

      await tab(page, 'Client billing').click();
      await page.waitForURL(`${ORIGIN}/app/billing/clients`);
      await heading(page, 'Contracts, plans and schedules');
      await heading(page, 'Balances by engagement');
      await expect.poll(() => page.getByRole('button', { name: /^Rotate link: payment 1 of / }).count()).toBe(1);
      await noSideways(page);
      await axe(page, `billing clients ${vp.name}`);
      await page.screenshot({ path: join(SHOTS, `w3-billing-clients-${vp.width}.png`), fullPage: true });

      await tab(page, 'Expenses').click();
      await page.waitForURL(`${ORIGIN}/app/billing/expenses`);
      await heading(page, 'Entries');
      await page.getByRole('button', { name: 'Add expense' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add expense' });
      await dialog.getByLabel('Amount (USD)').fill('49.99');
      await dialog.getByLabel('Description').fill(`Synthetic hosting ${vp.name}`);
      await axe(page, `billing expense form ${vp.name}`);
      await dialog.getByRole('button', { name: 'Record expense' }).click();
      await page.getByText('Expense recorded.').waitFor();
      await expect.poll(() => page.locator('main').innerText()).toContain(`Synthetic hosting ${vp.name}`);
      expect((await h.db.query(`select amount_minor from ops.expenses where description=$1`, [`Synthetic hosting ${vp.name}`])).rows[0].amount_minor).toBe('4999');
      await noSideways(page);
      await axe(page, `billing expenses ${vp.name}`);
      await page.screenshot({ path: join(SHOTS, `w3-billing-expenses-${vp.width}.png`), fullPage: true });

      for (const [name, url, h2] of [['Services & pricing', 'pricing', 'Services & pricing'], ['Financial forecast', 'forecast', 'Cash-flow scenarios']] as const) {
        await tab(page, name).click();
        await page.waitForURL(`${ORIGIN}/app/billing/${url}`);
        await heading(page, h2);
        await noSideways(page);
        await axe(page, `billing ${url} ${vp.name}`);
        if (url === 'pricing') {
          // Quick Wins: the owner loads the three packages as drafts (fresh step-up), then reads one.
          const load = page.getByRole('button', { name: 'Load the Quick Wins packages' });
          if (await load.count()) {
            await load.click();
            await page.getByRole('dialog', { name: 'Load the Quick Wins packages' }).getByRole('button', { name: 'Load drafts' }).click();
            const up = page.getByRole('dialog', { name: 'Confirm it’s you' });
            if (await up.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
              await up.getByLabel('Password').fill('pw-owner@w3-ui.test');
              await up.getByLabel('Authenticator code').fill(fixtureTotp(factor));
              await up.getByRole('button', { name: 'Confirm' }).click();
            }
            await page.getByText('Quick Wins drafts loaded.', { exact: false }).waitFor();
          }
          await page.getByRole('button', { name: 'Send for approval: QW-STARTER' }).waitFor();
          expect(await load.count()).toBe(0);
          await page.getByRole('button', { name: 'Package details: QW-STARTER' }).click();
          const pkg = page.getByRole('dialog', { name: 'QW-STARTER · Starter website' });
          await pkg.getByRole('heading', { name: 'Not included' }).waitFor();
          expect(await pkg.innerText()).toContain('$500.00');
          expect(await pkg.innerText()).toContain('Unknown');
          for (const scheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme: scheme });
            await noSideways(page);
            await axe(page, `quick wins package ${vp.name} ${scheme}`);
            await page.screenshot({ path: join(SHOTS, `quick-wins-package-${vp.width}-${scheme}.png`) });
          }
          await page.emulateMedia({ colorScheme: 'light' });
          await pkg.getByRole('button', { name: 'Close' }).click();
          // Sprint offers (docs/sprint-90): drafts beside Quick Wins; the step-up above still holds.
          const sprint = page.getByRole('button', { name: 'Load the sprint offers' });
          if (await sprint.count()) {
            await sprint.click();
            const dlg = page.getByRole('dialog', { name: 'Load the sprint offers' });
            expect(await dlg.innerText()).toContain('only with the client');
            await dlg.getByRole('button', { name: 'Load drafts' }).click();
            const up = page.getByRole('dialog', { name: 'Confirm it’s you' });
            if (await up.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
              await up.getByLabel('Password').fill('pw-owner@w3-ui.test');
              await up.getByLabel('Authenticator code').fill(fixtureTotp(factor));
              await up.getByRole('button', { name: 'Confirm' }).click();
            }
            await page.getByText('Sprint offer drafts loaded.', { exact: false }).waitFor();
          }
          await page.getByRole('button', { name: 'Package details: SB-BOOST' }).click();
          const boost = page.getByRole('dialog', { name: 'SB-BOOST · Booking Boost' });
          await boost.getByRole('heading', { name: 'Not included' }).waitFor();
          expect(await boost.innerText()).toContain('$300.00');
          expect(await boost.innerText()).toContain('separate $99 a month agreement');
          await noSideways(page);
          await axe(page, `sprint offer ${vp.name}`);
          await page.screenshot({ path: join(SHOTS, `sprint-offer-boost-${vp.width}.png`) });
          await boost.getByRole('button', { name: 'Close' }).click();
          expect(await page.getByRole('button', { name: 'Package details: QW-STARTER' }).count()).toBe(1);
        }
        await page.screenshot({ path: join(SHOTS, `w3-billing-${url}-${vp.width}.png`), fullPage: true });
      }
      await expect.poll(() => page.locator('main').innerText()).toContain('The bank balance is not recorded');
      // No money-moving buttons anywhere in Billing.
      expect(await page.getByRole('button', { name: /mark paid|refund|charge/i }).count()).toBe(0);
      await ctx.close();
    }, 120_000);
  }

  it('manager: no Profitability, Expenses or Forecast; a direct link is denied by the server', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await signIn(page, 'manager@w3-ui.test', '/app/analytics');
    await heading(page, 'Sales funnel');
    expect(await tab(page, 'Profitability').count()).toBe(0);
    await page.getByText('Owner only', { exact: false }).first().waitFor();
    await page.goto(`${ORIGIN}/app/analytics/profitability`);
    await page.getByText('Only the owner can do this.').waitFor();
    await page.goto(`${ORIGIN}/app/billing`);
    await heading(page, 'Cash and recurring revenue');
    expect(await tab(page, 'Expenses').count()).toBe(0);
    expect(await tab(page, 'Financial forecast').count()).toBe(0);
    await page.getByText('Read-only view.', { exact: false }).waitFor();
    await page.goto(`${ORIGIN}/app/billing/expenses`);
    await page.getByText('Only the owner can do this.').waitFor();
    await axe(page, 'billing expenses denied (manager)');
    await ctx.close();
  }, 90_000);

  it('staff: Analytics and Billing are denied', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'staff@w3-ui.test', '/app/analytics');
    await page.getByText('This section is for the owner and managers.').waitFor();
    await page.goto(`${ORIGIN}/app/billing/forecast`);
    await page.getByText('This section is for the owner and managers.').waitFor();
    await ctx.close();
  }, 90_000);
});
