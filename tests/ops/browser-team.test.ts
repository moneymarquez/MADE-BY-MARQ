import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// W4 (§13, §10) in a real browser on real API data, at 390x844 and
// 1280x800: Team tabs, the dialing permission switches (role=switch,
// aria-checked, keyboard toggling, confirm-then-save), the onboarding
// pipeline, Integrations (read-only), the sales home links, and the client
// portal's four tabs with a version-specific approval and the owner's
// read-only View as client. axe on each screen, no sideways scroll.
// Synthetic data only. Skips without a built dist-ops, Playwright or
// TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3204;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');
const VIEWPORTS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }];
// A 1x1 PNG so the approval preview is a real image.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');

(ready ? describe : describe.skip)('Team and client portal in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let rep: Session;
  let clientId: string;
  let reviewId: string;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@team-ui.test', 'owner');
    rep = await h.user('rep@team-ui.test', 'staff');
    await h.db.query(`update ops.memberships set display_name='Riley Rep' where id=$1`, [rep.membershipId]);
    // Client company with one deliverable version waiting for approval.
    clientId = (await owner.post('/api/clients', { name: 'Synthetic Salon' })).body.id;
    await h.user('salon@team-ui.test', 'client', { clientId });
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'Build','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    const p = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Website',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    const art = (await h.db.query(`insert into ops.artifacts (organization_id, client_id, project_id, title, kind) values ($1,$2,$3,'Home page design','deliverable') returning id`, [h.orgId, clientId, p])).rows[0].id;
    const key = `orgs/${h.orgId}/clients/${clientId}/art/${art}/v1.png`;
    await h.providers.storage.put(key, PNG, 'image/png');
    const av = (await h.db.query(`insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, storage_key, content_hash, byte_size, mime_type, created_by, created_by_kind, summary)
        values ($1,$2,$3,1,$4,'h1',$5,'image/png',$6,'user','Home page, mobile') returning id`, [h.orgId, clientId, art, key, PNG.length, owner.membershipId])).rows[0].id;
    reviewId = (await owner.post(`/api/clients/${clientId}/portal/reviews`, { artifactVersionId: av, title: 'Home page design' })).body.id;
    expect(reviewId).toBeTruthy();
    await owner.put(`/api/clients/${clientId}/portal/weekly-update`, { weekOf: '2026-12-07', body: 'The home page design is ready for you.' });
    await owner.post(`/api/clients/${clientId}/portal/changelog`, { what: 'Faster home page', why: 'Smaller images for phones.' });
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
  const shown = (l: any) => l.first().waitFor({ state: 'visible', timeout: 8000 });

  for (const vp of VIEWPORTS) {
    it(`owner: Team tabs, dialing switches by keyboard, onboarding and integrations (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'owner@team-ui.test', `/login?next=${encodeURIComponent('/app/team')}`);
      await page.waitForURL(`${ORIGIN}/app/team`);
      const tabs = page.getByRole('navigation', { name: 'Team sections' });
      for (const t of ['People', 'AI workforce', 'Academy', 'Onboarding', 'Integrations']) await shown(tabs.getByRole('link', { name: t }));
      await shown(page.getByRole('heading', { name: 'People', level: 2 }));
      await shown(page.getByRole('button', { name: 'Invite' }));
      await shown(page.getByRole('heading', { name: /^Sales, last 30 days/ }));
      await noSideways(page);
      await axe(page, `team people (${vp.name})`);

      // Expand the rep and edit dialing permissions with the keyboard.
      await page.getByRole('button', { name: /Riley Rep/ }).click();
      const perms = page.getByRole('group', { name: 'Dialing permissions for Riley Rep' });
      await shown(perms);
      const sw = perms.getByRole('switch', { name: 'Create lead searches' });
      await shown(sw);
      expect(await sw.getAttribute('aria-checked')).toBe('false');
      await sw.focus();
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      await page.keyboard.press('Enter');
      expect(await sw.getAttribute('aria-checked')).toBe('false');
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      // Switches have no strikethrough.
      expect(await perms.locator('.tm-switch-label').first().evaluate((el: any) => (globalThis as any).getComputedStyle(el).textDecorationLine)).toBe('none');
      await axe(page, `dialing permissions (${vp.name})`);
      if (vp.name === 'desktop') {
        await perms.getByRole('button', { name: 'Save permissions' }).click();
        await page.getByRole('button', { name: 'Save permissions' }).last().click();
        await shown(page.getByText('Saved. The new permissions apply on their next request.'));
        const row = (await h.db.query(`select cap_create_lead_searches, version from ops.dialing_policies where membership_id=$1`, [rep.membershipId])).rows[0];
        expect(row).toMatchObject({ cap_create_lead_searches: true, version: 1 });
      }
      await page.screenshot({ path: join(SHOTS, `team-people-${vp.width}.png`), fullPage: true });

      await tabs.getByRole('link', { name: 'Onboarding' }).click();
      await shown(page.getByRole('heading', { name: 'Onboarding pipeline' }));
      await axe(page, `team onboarding (${vp.name})`);

      await tabs.getByRole('link', { name: 'Integrations' }).click();
      await shown(page.getByRole('heading', { name: 'Integrations', level: 2 }));
      await shown(page.getByRole('heading', { name: 'Feature switches' }));
      await shown(page.getByText('OPS_FLAG_EMAIL', { exact: true }));
      // Read-only: no control on this page changes a flag.
      expect(await page.getByRole('switch').count()).toBe(0);
      await noSideways(page);
      await axe(page, `team integrations (${vp.name})`);

      await tabs.getByRole('link', { name: 'Academy' }).click();
      await shown(page.getByRole('heading', { name: 'Academy', level: 2 }));
      await tabs.getByRole('link', { name: 'AI workforce' }).click();
      await shown(page.getByRole('heading', { name: 'AI workforce' }));
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }, 120_000);
  }

  it('staff: only their own row, permissions read-only, no admin tabs (phone)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'rep@team-ui.test', `/login?next=${encodeURIComponent('/app/team')}`);
    await page.waitForURL(`${ORIGIN}/app/team`);
    const tabs = page.getByRole('navigation', { name: 'Team sections' });
    await shown(tabs.getByRole('link', { name: 'People' }));
    expect(await tabs.getByRole('link', { name: 'Integrations' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Invite' }).count()).toBe(0);
    await page.getByRole('button', { name: /Riley Rep/ }).click();
    const sw = page.getByRole('switch', { name: 'Create lead searches' });
    await shown(sw);
    expect(await sw.getAttribute('aria-disabled')).toBe('true');
    const before = await sw.getAttribute('aria-checked');
    await sw.focus();
    await page.keyboard.press('Space');
    expect(await sw.getAttribute('aria-checked')).toBe(before);
    await shown(page.getByText('Only the owner changes these.'));
    await noSideways(page);
    await axe(page, 'team (staff)');
    await page.goto(`${ORIGIN}/app/team/integrations`);
    expect(await page.getByRole('heading', { name: 'Feature switches' }).count()).toBe(0);
    await ctx.close();
  }, 90_000);

  for (const vp of VIEWPORTS) {
    it(`client portal: Home, Progress, Numbers, Help with a version-specific approval (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'salon@team-ui.test', '/portal.html');
      await shown(page.getByRole('heading', { name: 'Synthetic Salon', level: 1 }));
      await shown(page.getByRole('img', { name: 'Made by Marq' }));
      await shown(page.getByRole('heading', { name: 'Waiting for your approval' }));
      await shown(page.getByText('The home page design is ready for you.'));
      const nav = page.getByRole('navigation', { name: 'Portal sections' });
      for (const t of ['Overview', 'My project', 'Results', 'Billing', 'Support']) await shown(nav.getByRole('link', { name: t }));
      if (vp.name === 'phone') {
        // Bottom tab bar on phones.
        const box = await nav.boundingBox();
        expect(Math.round(box.y + box.height)).toBe(vp.height);
      }
      await noSideways(page);
      await axe(page, `portal home (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `portal-home-${vp.width}.png`), fullPage: true });
      if (vp.name === 'desktop') {
        await page.getByRole('button', { name: 'Request changes' }).click();
        await page.getByLabel('What do you want?').fill('A bigger booking button.');
        await page.getByLabel('What should we avoid?').fill('Small grey text.');
        await page.getByLabel('What would you prefer instead?').fill('Gold, like the logo.');
        await page.getByRole('button', { name: 'Send change request' }).click();
        await shown(page.getByText('Nothing needs your approval right now.'));
        const r = (await h.db.query(`select status from ops.portal_reviews where id=$1`, [reviewId])).rows[0];
        expect(r.status).toBe('changes_requested');
      }
      await nav.getByRole('link', { name: 'My project' }).click();
      await shown(page.getByRole('heading', { name: 'What changed' }));
      await shown(page.getByText('Faster home page'));
      await axe(page, `portal progress (${vp.name})`);
      await nav.getByRole('link', { name: 'Results' }).click();
      await shown(page.getByRole('heading', { name: 'Inquiries' }));
      await shown(page.getByText(/^Not available/));
      await page.getByText('90 days').click();
      await shown(page.getByText(/^Not available/));
      await axe(page, `portal numbers (${vp.name})`);
      await nav.getByRole('link', { name: 'Support' }).click();
      await shown(page.getByRole('heading', { name: /Growth Manager/ }));
      await shown(page.getByText('AI', { exact: true }));
      await page.getByLabel('Subject').fill('Opening hours');
      await page.getByLabel('Details').fill('How do I change my opening hours?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await shown(page.getByText('Opening hours'));
      await noSideways(page);
      await axe(page, `portal help (${vp.name})`);
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }, 120_000);
  }

  it('a new hire waiting for review sees only their onboarding steps, not the app (phone)', async () => {
    await h.user('newhire@team-ui.test', 'staff', { status: 'review_requested' });
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'newhire@team-ui.test', `/login?next=${encodeURIComponent('/app/overview')}`);
    await shown(page.getByRole('heading', { name: 'Waiting for owner review', level: 1 }));
    await shown(page.getByRole('list', { name: 'Your onboarding steps' }));
    expect(await page.getByRole('navigation', { name: 'Sections' }).count()).toBe(0);
    await axe(page, 'review gate with onboarding (phone)');
    await ctx.close();
  }, 60_000);

  it('owner: read-only View as client; another team member is sent back to the app (desktop)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@team-ui.test', `/login?next=${encodeURIComponent('/app/team')}`);
    await page.waitForURL(`${ORIGIN}/app/team`);
    // The client record links the owner to the read-only portal view.
    await page.goto(`${ORIGIN}/app/outreach/client/${clientId}`);
    await page.getByRole('link', { name: 'View as client' }).click();
    await page.waitForURL(`${ORIGIN}/portal.html#/view/${clientId}`);
    await shown(page.getByRole('heading', { name: 'Synthetic Salon', level: 1 }));
    await shown(page.getByText(/Viewing as the client/));
    expect(await page.getByRole('button', { name: /^Approve/ }).count()).toBe(0);
    await page.getByRole('navigation', { name: 'Portal sections' }).getByRole('link', { name: 'Support' }).click();
    await shown(page.getByRole('heading', { name: 'Your requests' }));
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(0);
    await axe(page, 'view as client');
    await ctx.close();

    const ctx2 = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
    const p2 = await ctx2.newPage();
    await signIn(p2, 'rep@team-ui.test', `/login?next=${encodeURIComponent('/app/team')}`);
    await p2.waitForURL(`${ORIGIN}/app/team`);
    await p2.goto(`${ORIGIN}/portal.html#/view/${clientId}`);
    await p2.waitForURL((u: URL) => !u.pathname.includes('portal'));
    await ctx2.close();
  }, 90_000);
});
