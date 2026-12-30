import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// Run 2 lead changes in a real browser at 390x844 and 1280x800: the team
// calendar (Overview → Calendar) on real appointment rows, staff seeing only
// their own; and settings switches (role=switch, keyboard operable, saved).
// axe on each screen, no sideways scroll. Skips without a built dist-ops,
// Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3220;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.RUN2_SHOTS ?? join(process.cwd(), 'test-results');
const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }];

(ready ? describe : describe.skip)('Run 2 lead screens in a browser', () => {
  let h: Harness;
  let browser: any;
  let staff: Session, other: Session;

  async function appt(name: string, at: Date, status: string, organizer: string) {
    const c = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,$2,lower($2)) returning id`, [h.orgId, name])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','proposal') returning id`, [h.orgId, c])).rows[0].id;
    await h.db.query(`insert into ops.appointments (organization_id, client_id, engagement_id, provider, provider_account, environment, status, starts_at, ends_at, timezone, organizer_membership_id)
      values ($1,$2,$3,'internal','calendar','fixture',$4,$5,$6,'America/Denver',$7)`, [h.orgId, c, e, status, at, new Date(at.getTime() + 1800_000), organizer]);
  }

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    await h.user('owner@lead2.test', 'owner');
    staff = await h.user('staff@lead2.test', 'staff');
    other = await h.user('other@lead2.test', 'staff');
    // Tomorrow at noon in Denver (the appointments' zone), whatever time the suite runs:
    // "Next" from a one-day range must land on it.
    const denverToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date());
    const base = Date.parse(`${denverToday}T12:00:00-07:00`) + 24 * 3600_000;
    await appt('Synthetic Harbor Bakery', new Date(base), 'confirmed', staff.membershipId);
    await appt('Synthetic Summit Plumbing', new Date(base + 3600_000), 'reserved', other.membershipId);
    await appt('Synthetic Canyon Dental', new Date(base + 2 * 3600_000), 'cancelled', staff.membershipId);
    browser = await pw!.chromium.launch();
  }, 120_000);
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

  for (const vp of VIEWPORTS) {
    it(`calendar lists booked calls; staff see only their own (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'owner@lead2.test', '/app/overview');
      // The profile menu reaches the calendar.
      await page.getByRole('button', { name: 'Your profile' }).click();
      await page.getByRole('dialog').getByRole('link', { name: 'Calendar' }).click();
      await page.waitForURL(`${ORIGIN}/app/overview/calendar`);
      await page.getByRole('heading', { name: 'Calendar', level: 1 }).waitFor();
      const main = page.locator('main');
      await main.getByRole('link', { name: /Harbor Bakery/ }).waitFor();
      expect(await main.getByRole('link', { name: /Summit Plumbing/ }).count()).toBe(1);
      expect(await main.getByText('cancelled').count()).toBeGreaterThan(0);
      await noSideways(page);
      await axe(page, `calendar owner (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `run2-calendar-${vp.name}.png`), fullPage: true });
      await page.getByLabel('Show').selectOption('1');
      await main.getByText('Nothing booked in this range').waitFor();
      await page.getByRole('button', { name: 'Next' }).click();
      await main.getByRole('link', { name: /Harbor Bakery/ }).waitFor();
      await ctx.close();

      const sctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const sp = await sctx.newPage();
      await signIn(sp, 'staff@lead2.test', '/app/overview/calendar');
      await sp.locator('main').getByRole('link', { name: /Harbor Bakery/ }).waitFor();
      expect(await sp.locator('main').getByRole('link', { name: /Summit Plumbing/ }).count()).toBe(0);
      await axe(sp, `calendar staff (${vp.name})`);
      await sctx.close();
    }, 90_000);
  }

  it('settings switches are switches, operable by keyboard, and save', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@lead2.test', '/app/outreach/leads');
    const sw = page.getByRole('switch', { name: /Start automatically/ });
    await sw.waitFor();
    const before = await sw.getAttribute('aria-checked');
    await sw.focus();
    await page.keyboard.press('Space');
    const after = before === 'true' ? 'false' : 'true';
    expect(await sw.getAttribute('aria-checked')).toBe(after);
    await page.getByRole('region', { name: 'WhatsApp qualification script' }).getByRole('button', { name: 'Save' }).click().catch(async () => {
      await page.locator('section[aria-labelledby=qual-set]').getByRole('button', { name: 'Save' }).click();
    });
    await page.getByText('Settings saved.').waitFor();
    await page.reload();
    await page.getByRole('switch', { name: /Start automatically/ }).waitFor();
    expect(await page.getByRole('switch', { name: /Start automatically/ }).getAttribute('aria-checked')).toBe(after);
    await axe(page, 'lead inbox settings (phone)');
    await ctx.close();
  }, 60_000);
});
