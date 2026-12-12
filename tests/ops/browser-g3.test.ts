import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { addDays, localDay } from '../../server/ops/analytics-period';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// G3 screens in a real browser on real API data: delivery targets on the
// Scaling Map Roadmap header (owner sets one; staff read only), speed to
// lead in Analytics → Made by Marq, and the owner-only cost and margin of a
// proposal's options on the client record (absent for a manager). axe on
// each, no sideways scroll, phone 390x844 and desktop 1280x800. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3210;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'g3');
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];

(ready ? describe : describe.skip)('G3 in a browser: delivery targets, speed to lead, proposal costs', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let projectId: string;
  let clientId: string;
  let today: string;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@g3-ui.test', 'owner');
    manager = await h.user('manager@g3-ui.test', 'manager');
    staff = await h.user('staff@g3-ui.test', 'staff');
    await owner.stepUp();
    today = localDay(new Date(), h.cfg.scheduling.timezone);
    const approve = async (kind: string, subjectId: string) => {
      const a = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === kind && x.subject_id === subjectId);
      ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }));
    };
    ok(await manager.post('/api/catalog/families', { key: 'g3_ui', title: 'G3 UI services' }));
    const item = async (code: string, content: Record<string, unknown>) => {
      const r = ok(await manager.post('/api/catalog/items', { code, name: code === 'G3U-A' ? 'Website build' : 'Local SEO', familyKey: 'g3_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic fixture', ...content } }));
      ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}));
      await approve('catalog_version', r.versionId);
      return r.versionId as string;
    };
    const A = await item('G3U-A', { priceMinMinor: 240_000, priceMaxMinor: 240_000, costEstimateMinor: 90_000 });
    const B = await item('G3U-B', { priceMinMinor: 50_000, priceMaxMinor: 50_000, costEstimateMinor: 15_000 });
    // Client record with a three-option proposal.
    const lead = ok(await manager.post('/api/leads', { businessName: 'Harbor Dental', contactName: 'Jo Park', contactEmail: 'jo@harbor.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    clientId = conv.clientId;
    ok(await manager.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Website and local search', paymentPlan: HALF, options: [
      { name: 'Essential', lines: [{ catalogVersionId: A, quantity: 1 }] },
      { name: 'Growth', lines: [{ catalogVersionId: A, quantity: 1 }, { catalogVersionId: B, quantity: 1 }] },
      { name: 'Scale', lines: [{ catalogVersionId: A, quantity: 1 }, { catalogVersionId: B, quantity: 3 }] },
    ] }));
    // A project with an approved plan, milestones and real tasks.
    const l2 = ok(await manager.post('/api/leads', { businessName: 'Summit Roofing', contactName: 'Alex Kim', contactEmail: 'alex@summit.example' }));
    const c2 = ok(await manager.post(`/api/leads/${l2.id}/convert`, {}));
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    projectId = await q(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Summit launch',$4) returning id`, [h.orgId, c2.clientId, c2.engagementId, owner.membershipId]);
    const plan = await q(`insert into ops.plan_versions (organization_id, client_id, project_id, version, status, content_hash, created_by, approved_at, objectives) values ($1,$2,$3,1,'approved','h',$4,now(),'["More booked jobs"]') returning id`,
      [h.orgId, c2.clientId, projectId, owner.membershipId]);
    await h.db.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, due_at) values ($1,$2,'launch','Website launch',$3), ($1,$2,'brand','Brand and design',null)`,
      [h.orgId, plan, new Date(`${addDays(today, 6)}T18:00:00Z`)]);
    for (const [title, origin, ref, status] of [['Launch the website', 'milestone', 'launch', 'todo'], ['Brand board', 'milestone', 'brand', 'blocked'], ['Connect domain', 'manual', null, 'in_progress']]) {
      await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, origin_ref, status, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [h.orgId, c2.clientId, projectId, title, origin, ref, status, owner.membershipId]);
    }
    ok(await manager.put(`/api/studio/projects/${projectId}/targets`, { milestoneKey: 'brand', targetOn: addDays(today, 2), note: null, expectedVersion: 0 }));
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, c2.clientId, staff.membershipId, owner.membershipId]);
    // Leads with recorded contact attempts.
    for (const [name, channel, secs] of [['Lead One', 'website', 90], ['Lead Two', 'website', 600], ['Lead Three', 'website', null], ['Lead Four', 'referral', 45]] as const) {
      const l = ok(await manager.post('/api/leads', { businessName: name, contactEmail: `${name.replace(' ', '').toLowerCase()}@lead.example`, attribution: { channel } }));
      const at = new Date(Date.now() - 2 * 3600_000);
      await h.db.query(`update ops.leads set received_at=$2 where id=$1`, [l.id, at]);
      if (secs !== null) ok(await manager.post(`/api/leads/${l.id}/contact-attempts`, { channel: 'phone', attemptedAt: new Date(+at + secs * 1000).toISOString() }));
    }
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { for (const c of contexts.values()) await c.close(); await browser?.close(); await h?.close(); });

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
  /** One signed-in context per user (the login endpoint is rate limited);
   *  each test opens a page at its own viewport. */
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

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`delivery targets on the Scaling Map roadmap (${label})`, async () => {
      const page = await open('owner@g3-ui.test', `/app/scaling-map/project/${projectId}`, viewport);
      const sec = page.getByRole('region', { name: 'Delivery targets' });
      await sec.getByText('Project delivery').waitFor();
      await sec.getByText('No target set').first().waitFor();
      await sec.getByText('At risk').first().waitFor(); // brand: blocked, target in 2 days
      await sec.getByText('Plan date', { exact: false }).first().waitFor();
      await noSideways(page);
      await axe(page, `targets ${label}`);
      if (label === '1280') {
        await page.getByRole('button', { name: 'Set target: Project delivery' }).click();
        await page.getByLabel('Target day for Project delivery').fill(addDays(today, 14));
        await page.getByRole('button', { name: 'Save target' }).click();
        await page.getByText('Target saved.').waitFor();
        await sec.getByText(/^Target /).first().waitFor();
        await axe(page, `targets after set ${label}`);
      }
      await page.screenshot({ path: join(SHOTS, `targets-owner-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`staff read delivery targets without editing (${label})`, async () => {
      const page = await open('staff@g3-ui.test', `/app/scaling-map/project/${projectId}`, viewport);
      const sec = page.getByRole('region', { name: 'Delivery targets' });
      await sec.getByText('Brand and design').first().waitFor();
      await sec.getByText('Only the owner or a manager can change a target.', { exact: false }).waitFor();
      expect(await page.getByRole('button', { name: /^Set target/ }).count()).toBe(0);
      await noSideways(page);
      await axe(page, `targets staff ${label}`);
      await page.close();
    }, 90_000);

    it(`speed to lead in Analytics (${label})`, async () => {
      const page = await open('owner@g3-ui.test', '/app/analytics', viewport);
      await page.getByRole('heading', { name: 'Speed to lead' }).waitFor();
      await page.getByText('2 of 3 contacted', { exact: false }).first().waitFor();
      await noSideways(page);
      await axe(page, `speed to lead ${label}`);
      await page.screenshot({ path: join(SHOTS, `speed-to-lead-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`owner-only cost and margin on proposal options (${label})`, async () => {
      const page = await open('owner@g3-ui.test', `/app/outreach/client/${clientId}`, viewport);
      await page.getByText('Proposal, agreement and payment').click();
      await page.getByText('Version 1: 3 options').click();
      const costs = page.getByRole('region', { name: 'Cost and margin (owner only)' });
      await costs.getByText('catalog estimate, not confirmed').first().waitFor();
      await costs.getByText('62.5%').first().waitFor(); // Essential: 2,400 − 900 = 1,500
      if (label === '1280') {
        await costs.getByRole('button', { name: 'Set cost: Scale' }).click();
        await page.getByLabel(/Estimated delivery cost for Scale/).fill('1500');
        await page.getByRole('button', { name: 'Save cost' }).click();
        await page.getByText('Cost saved (owner only, audited).').waitFor();
        await costs.getByText('set by', { exact: false }).first().waitFor();
      }
      await noSideways(page);
      await axe(page, `proposal costs ${label}`);
      await page.screenshot({ path: join(SHOTS, `proposal-costs-${label}.png`), fullPage: true });
      await page.close();

      const mp = await open('manager@g3-ui.test', `/app/outreach/client/${clientId}`, viewport);
      await mp.getByText('Proposal, agreement and payment').click();
      await mp.getByText('Version 1: 3 options').click();
      await mp.getByRole('heading', { name: /Essential ·/ }).waitFor();
      expect(await mp.getByText('Cost and margin').count()).toBe(0);
      expect(await mp.getByText('Estimated delivery cost').count()).toBe(0);
      await mp.close();
    }, 90_000);
  }
});
