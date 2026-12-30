import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// G2 in a real browser on real API data, at 390x844 and 1280x800: the owner
// authors the client portal from the client record (weekly update, change
// log entry, revenue with the step-up dialog) and sees it in the read-only
// "View as client" portal; a staff member without "Create lead searches"
// gets the plain explanation instead of the search form; the Pitches page
// shows per-version results or "Not enough data". axe (wcag2a/aa/21aa) on
// each screen and no sideways scroll. Synthetic data only. Skips without a
// built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3209;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');
const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }] as const;

(ready ? describe : describe.skip)('G2: portal authoring, dialing-aware Outreach, pitch results in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let clientId: string;
  const factors = new Map<string, string>();

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@g2-ui.test', 'owner');
    // A staff member with no saved policy: the basic preset (no lead searches).
    await h.user('rep@g2-ui.test', 'staff');
    clientId = (await owner.post('/api/clients', { name: 'Synthetic Bistro' })).body.id;
    await h.user('bistro@g2-ui.test', 'client', { clientId });
    // Pitch results: 12 calls with the first base pitch (enough for rates);
    // the other versions have fewer, so they read "Not enough data".
    const pitches = (await owner.get('/api/lie/pitches')).body as any[];
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,'Synthetic search','free_scrape','UT','{Salt Lake}','{plumbing}') returning id`, [h.orgId])).rows[0].id;
    const outcomes = [...Array(7).fill(['no_answer', 'nobody']), ['interested', 'owner'], ['interested', 'owner'], ['meeting_booked', 'owner'], ['not_interested', 'owner'], ['callback', 'gatekeeper']] as Array<[string, string]>;
    for (const [i, [outcome, reached]] of outcomes.entries()) {
      const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, hq_county, state, timezone, industry)
          values ($1,$2,$3,lower($3),$4,'Sandy','Salt Lake','UT','America/Denver','plumbing') returning id`, [h.orgId, `g2ui-${i}`, `Synthetic Plumbing ${i}`, `+1801555${String(6000 + i)}`])).rows[0].id;
      const o = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification) values ($1,$2,$3,'{}') returning id`, [h.orgId, b, camp])).rows[0].id;
      await h.db.query(`insert into ops.lie_call_attempts (organization_id, opportunity_id, caller_membership_id, outcome, reached, interest, pitch_version_id, idempotency_key) values ($1,$2,$3,$4,$5,'unknown',$6,$7)`,
        [h.orgId, o, owner.membershipId, outcome, reached, pitches[0].version_id, key()]);
    }
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string, path: string) {
    await page.goto(ORIGIN + path);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    factors.set(email, factor);
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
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
  const shown = (l: any) => l.first().waitFor({ state: 'visible', timeout: 10_000 });

  for (const vp of VIEWPORTS) {
    it(`owner authors a weekly update and change on the client record and sees them as the client (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'owner@g2-ui.test', `/login?next=${encodeURIComponent(`/app/outreach/client/${clientId}`)}`);
      await page.waitForURL(`${ORIGIN}/app/outreach/client/${clientId}`);
      const card = page.locator('section.portal-authoring');
      await shown(card.getByRole('heading', { name: 'Client portal', level: 2 }));
      // Honest empty states before anything is published.
      await shown(card.getByText('No deliverable to send for approval.'));
      await shown(card.getByText('No requests from this client yet.'));
      await noSideways(page);
      await axe(page, `client record portal card (${vp.name})`);

      const update = `Menu page is live (${vp.name}).`;
      const weekly = card.getByRole('form', { name: 'Weekly update' });
      await weekly.getByLabel('Update for the client').fill(update);
      await weekly.getByRole('button', { name: 'Publish weekly update' }).click();
      await shown(card.getByText('Weekly update published.'));
      await shown(card.getByText(update));

      const change = `Faster menu page (${vp.name})`;
      const log = card.getByRole('form', { name: 'Add a change log entry' });
      await log.getByLabel('What changed').fill(change);
      await log.getByLabel('Why (optional)').fill('Photos were too large for phones.');
      expect(await log.getByRole('switch', { name: 'Visible to the client' }).getAttribute('aria-checked')).toBe('true');
      await log.getByRole('button', { name: 'Add change' }).click();
      await shown(card.getByText('Added to the change log the client sees.'));
      await shown(card.getByText(change));

      if (vp.name === 'desktop') {
        // Revenue is the owner's, behind the app's step-up dialog.
        const nums = card.getByRole('form', { name: 'Record a verified number' });
        await nums.getByRole('combobox', { name: /^Number/ }).selectOption('revenue_minor');
        await nums.getByLabel('Revenue in dollars').fill('1250.50');
        await nums.getByLabel('Where this number comes from').fill('Bank statement');
        await nums.getByRole('button', { name: 'Record number' }).click();
        const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
        const done = card.getByText('Number recorded.');
        await Promise.race([dialog.waitFor({ state: 'visible', timeout: 10_000 }), done.waitFor({ state: 'visible', timeout: 10_000 })]);
        if (await dialog.isVisible()) {
          await dialog.getByLabel('Password').fill('pw-owner@g2-ui.test');
          await dialog.getByLabel('Authenticator code').fill(fixtureTotp(factors.get('owner@g2-ui.test')!));
          await dialog.getByRole('button', { name: 'Confirm' }).click();
        }
        await shown(done);
        const m = (await h.db.query(`select value::int v, source from ops.portal_metrics where client_id=$1 and metric='revenue_minor'`, [clientId])).rows[0];
        expect(m).toEqual({ v: 125050, source: 'Bank statement' });
        await shown(card.getByText('$1,250.50'));
      }
      await noSideways(page);
      await axe(page, `client record after publishing (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `g2-portal-authoring-${vp.width}.png`), fullPage: true });

      // The owner's read-only View as client shows exactly what was published.
      await page.getByRole('link', { name: 'View as client' }).click();
      await page.waitForURL(`${ORIGIN}/portal.html#/view/${clientId}`);
      await shown(page.getByRole('heading', { name: 'Synthetic Bistro', level: 1 }));
      await shown(page.getByText(/Viewing as the client/));
      await shown(page.getByText(update));
      await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'My project' }).click();
      await shown(page.getByRole('heading', { name: 'What changed' }));
      await shown(page.getByText(change));
      await noSideways(page);
      await axe(page, `view as client progress (${vp.name})`);
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }, 120_000);
  }

  for (const vp of VIEWPORTS) {
    it(`staff without Create lead searches see the explanation, not the search form; pitches show results (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'rep@g2-ui.test', `/login?next=${encodeURIComponent('/app/outreach/find')}`);
      await page.waitForURL(`${ORIGIN}/app/outreach/find`);
      await shown(page.getByText('Ask the owner to switch on Create lead searches.'));
      await shown(page.getByText('Starting lead searches is not part of your dialing permissions.'));
      // The map and coverage stay; the search methods and the form do not.
      await page.locator('svg.or-map').waitFor();
      expect(await page.getByRole('heading', { name: 'New search' }).count()).toBe(0);
      expect(await page.getByRole('heading', { name: 'Recent searches' }).count()).toBe(0);
      expect(await page.getByRole('button', { name: /Free scrape/ }).count()).toBe(0);
      await noSideways(page);
      await axe(page, `find leads, staff without searches (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `g2-find-locked-${vp.width}.png`), fullPage: true });

      // Basic preset: no shared Lead Pool and no neighborhoods either.
      await page.goto(`${ORIGIN}/app/outreach/pool`);
      await shown(page.getByText('Ask the owner to switch on Authorized shared lead pool.'));
      expect(await page.getByRole('form', { name: 'New neighborhood' }).count()).toBe(0);
      await axe(page, `lead pool, staff basic preset (${vp.name})`);

      // Pitches: the basic preset includes Approved pitches; results are org totals.
      await page.goto(`${ORIGIN}/app/outreach/pitches`);
      const stats = page.getByRole('list', { name: 'Results per pitch version' });
      await shown(stats);
      const first = stats.getByRole('listitem').first();
      await shown(first.getByText('12', { exact: true }));
      await shown(first.getByText(/% reach the owner/));
      await shown(stats.getByText(/^Not enough data \(0 of 10 calls\)$/));
      await noSideways(page);
      await axe(page, `pitches with results (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `g2-pitches-${vp.width}.png`), fullPage: true });
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }, 120_000);
  }
});
