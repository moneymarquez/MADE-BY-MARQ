import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { addDays, localDay } from '../../server/ops/analytics-period';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// WS-F Marketing Studio in a real browser on real API data: the client
// project's Marketing workspace (Overview, Strategy, Campaigns, Creatives,
// Content, Performance) and the global Marketing dashboard. axe on each
// view, no sideways scroll, phone 390x844 and desktop 1280x800, keyboard
// use of the new controls. Skips without dist-ops, Playwright or a DB.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3216;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-f');
const B = '/api/studio-tools/marketing';

(ready ? describe : describe.skip)('WS-F Marketing Studio in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session, manager: Session;
  let projectId: string;
  let today: string;
  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsf-ui.test', 'owner');
    manager = await h.user('manager@wsf-ui.test', 'manager');
    await owner.stepUp();
    today = localDay(new Date(), h.cfg.scheduling.timezone);
    const lead = ok(await manager.post('/api/leads', { businessName: 'Summit Roofing', contactName: 'Alex Kim', contactEmail: 'alex@summit.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Summit growth',$4) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, owner.membershipId])).rows[0].id;
    ok(await manager.post(`${B}/projects/${projectId}/strategy`, {
      basedOnVersion: 0, objectives: ['More booked roof inspections'], audiences: [{ name: 'Homeowners after storms', description: 'Within 20 miles' }], motivations: ['Leak worries'],
      offers: ['Free inspection'], destinationUrl: 'https://summit.example/inspection', destinationNote: null, hypotheses: [{ hypothesis: 'Before/after photos beat a plain offer', metric: 'Cost per lead' }],
      targetCplMinor: 4000, changeSummary: 'First strategy',
    }));
    ok(await manager.post(`${B}/projects/${projectId}/strategy/1/decide`, { approve: true }));
    // Campaign A: authorized by the owner (never launched). Campaign B: ready to request.
    for (const name of ['Storm season leads', 'Spring roof checks']) {
      ok(await manager.post(`${B}/projects/${projectId}/plans`, { name, platform: 'meta', objective: 'leads', formats: ['feed', 'reels'], budgetType: 'daily', budgetMinor: 5000 }));
    }
    const ws = ok(await manager.get(`${B}/projects/${projectId}`));
    const [a, b] = ws.campaigns;
    ok(await manager.put(`${B}/plans/${a.id}/assumptions`, { cpcMinor: 250, ctrBp: 150, convBp: 500, note: 'Client’s 2025 campaign', expectedVersion: a.version }));
    for (const c of [a, b]) {
      const k = ok(await manager.post(`${B}/projects/${projectId}/creatives`, { title: `Creative for ${c.name}`, format: 'feed', campaignId: c.id, headline: 'Storm damage? Free inspection', body: 'Book today', callToAction: 'Book now', rationale: 'Leak worry is the top motivation', designRef: null, previewUrl: null }));
      ok(await manager.post(`${B}/creatives/${k.id}/decide`, { version: 1, approve: true }));
    }
    ok(await manager.post(`${B}/projects/${projectId}/creatives`, { title: 'Reel idea', format: 'reels', campaignId: null, headline: 'Watch a roof get fixed', body: '', callToAction: null, rationale: 'Reels reach new homeowners', designRef: 'design-42', previewUrl: 'https://cdn.example/reel.png' }));
    const a2 = ok(await manager.get(`${B}/projects/${projectId}`)).campaigns[0];
    const req = ok(await manager.post(`${B}/plans/${a2.id}/request-launch`, { spendCapMinor: 150_000, expectedVersion: a2.version }));
    const pending = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.id === req.approvalId);
    ok(await owner.post(`${B}/plans/${a2.id}/launch-decision`, { approve: true, reason: null, subjectHash: pending.subject_hash }));
    ok(await manager.post(`${B}/projects/${projectId}/posts`, { channel: 'instagram', format: 'reels', scheduledFor: new Date(`${addDays(today, 1)}T17:00:00Z`).toISOString(), caption: 'Storm checklist', campaignId: null }));
    ok(await owner.post('/api/billing/expenses', { category: 'advertising', description: 'Meta ads', amountMinor: 60_000, incurredOn: addDays(today, -3), allocation: 'client', clientId: conv.clientId }));
    ok(await manager.put(`/api/clients/${conv.clientId}/portal/metrics`, { metric: 'inquiries', periodStart: addDays(today, -6), value: 10, source: 'Client booking calendar' }));
    ok(await manager.post(`${B}/monitor/run`, {}));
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
  const contexts = new Map<string, any>();
  async function open(email: string, next: string, viewport: { width: number; height: number }) {
    let ctx = contexts.get(email);
    if (!ctx) {
      // The browser runs in the studio's time zone, so "this week" on the calendar
      // is the same week the test computes `today` in.
      ctx = await browser.newContext({ bypassCSP: true, viewport, timezoneId: h.cfg.scheduling.timezone });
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
  /** Moves keyboard focus to a control and activates it with the keyboard. */
  const press = async (loc: any, key = 'Enter') => { await loc.focus(); await loc.press(key); };

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`client Marketing workspace: every section (${label})`, async () => {
      const page = await open('owner@wsf-ui.test', `/app/studio/project/${projectId}/marketing`, viewport);
      const mk = page.getByRole('region', { name: 'Marketing workspace' });
      await mk.getByText('Funnel: ad → landing → inquiry → CRM → sale').waitFor();
      await mk.getByText('Cost per lead is above the target').first().waitFor();
      await mk.getByText('Before/after photos beat a plain offer').first().waitFor();
      await noSideways(page);
      await axe(page, `overview ${label}`);
      await page.screenshot({ path: join(SHOTS, `overview-${label}.png`), fullPage: true });

      await press(mk.getByRole('button', { name: 'Strategy', exact: true }));
      await mk.getByRole('heading', { name: 'Strategy version 1' }).waitFor();
      await mk.getByText('More booked roof inspections').waitFor();
      await noSideways(page);
      await axe(page, `strategy ${label}`);

      await press(mk.getByRole('button', { name: 'Campaigns', exact: true }), ' ');
      await mk.getByRole('heading', { name: 'Storm season leads' }).waitFor();
      await mk.getByText('Approved — not launched: no ad account connected (OT-ADS-01).').waitFor();
      await mk.getByText('Assumptions, not results', { exact: false }).first().waitFor();
      expect(await mk.getByRole('list', { name: 'Storm season leads readiness' }).getByRole('listitem').count()).toBe(5);
      await noSideways(page);
      await axe(page, `campaigns ${label}`);
      await page.screenshot({ path: join(SHOTS, `campaigns-${label}.png`), fullPage: true });

      await press(mk.getByRole('button', { name: 'Creatives', exact: true }));
      await mk.getByRole('heading', { name: 'Reel idea' }).waitFor();
      await mk.getByText('Design Studio document: design-42').waitFor();
      await noSideways(page);
      await axe(page, `creatives ${label}`);

      // "Storm checklist" is planned for tomorrow. The calendar opens on this
      // week (Monday to Sunday) and on today's month, so on a Sunday, or on the
      // last day of a month, the test moves to the period that holds tomorrow.
      const tomorrow = addDays(today, 1);
      const sunday = new Date(`${today}T12:00:00Z`).getUTCDay() === 0;
      await press(mk.getByRole('button', { name: 'Content', exact: true }));
      if (sunday) await press(mk.getByRole('button', { name: 'Next week' }));
      await mk.getByText('Storm checklist').waitFor();
      await press(mk.getByRole('button', { name: 'Month', exact: true }));
      // Moving a week moved the calendar's anchor date with it.
      const anchor = sunday ? addDays(today, 7) : today;
      if (tomorrow.slice(0, 7) < anchor.slice(0, 7)) await press(mk.getByRole('button', { name: 'Previous month' }));
      else if (tomorrow.slice(0, 7) > anchor.slice(0, 7)) await press(mk.getByRole('button', { name: 'Next month' }));
      await mk.getByText('Storm checklist').waitFor();
      await noSideways(page);
      await axe(page, `content ${label}`);

      await press(mk.getByRole('button', { name: 'Performance', exact: true }));
      await mk.getByText('Recorded results').waitFor();
      await mk.getByText('$600.00').first().waitFor();
      await mk.getByText('Not available — connect ad account (OT-ADS-01)').first().waitFor();
      await press(mk.getByRole('button', { name: '90 days' }));
      await mk.getByText(/^Last 90 days: \w{3} \d/).waitFor();
      await mk.getByRole('table', { name: 'Weekly trend' }).waitFor();
      await noSideways(page);
      await axe(page, `performance ${label}`);
      await page.screenshot({ path: join(SHOTS, `performance-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`manager plans and approves a post and requests launch; owner approves the cap (${label})`, async () => {
      const page = await open('manager@wsf-ui.test', `/app/studio/project/${projectId}/marketing`, viewport);
      const mk = page.getByRole('region', { name: 'Marketing workspace' });
      await press(mk.getByRole('button', { name: 'Content', exact: true }));
      await press(mk.getByRole('button', { name: 'Plan a post' }));
      const caption = `Gutter tips ${label}`;
      await mk.getByLabel('Planned for').fill(`${addDays(today, 2)}T10:30`);
      await mk.getByLabel('Caption').fill(caption);
      await press(mk.getByRole('button', { name: 'Save as draft' }));
      await mk.getByText(caption).waitFor();
      // The calendar opens on this week (Monday to Sunday). Two days ahead
      // falls in next week from Saturday or Sunday, so move there first.
      const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
      if (weekday + 2 > 6) await press(mk.getByRole('button', { name: 'Next week' }));
      await press(mk.getByRole('button', { name: /^Approve — Instagram feed/ }).first());
      await mk.getByText('Approved. It is not published.').waitFor();
      await noSideways(page);
      await axe(page, `content after approve ${label}`);
      if (label === '1280') {
        await press(mk.getByRole('button', { name: 'Campaigns', exact: true }));
        await mk.getByRole('heading', { name: 'Spring roof checks' }).waitFor();
        await press(mk.getByRole('button', { name: 'Request launch' }));
        await page.getByRole('dialog').getByLabel('Spend cap in dollars').waitFor();
        await press(page.getByRole('button', { name: 'Send to the owner' }));
        await mk.getByText('Sent to the owner for approval.').waitFor();
        await mk.getByText('Only the owner approves the spend cap.').waitFor();
        await axe(page, `campaign requested ${label}`);
        await page.close();

        const op = await open('owner@wsf-ui.test', `/app/studio/project/${projectId}/marketing`, viewport);
        const om = op.getByRole('region', { name: 'Marketing workspace' });
        await press(om.getByRole('button', { name: 'Campaigns', exact: true }));
        await press(om.getByRole('button', { name: 'Approve spend cap' }));
        await press(op.getByRole('button', { name: 'Approve cap' }));
        const stepUp = op.getByRole('dialog').getByLabel('Authenticator code');
        if (await stepUp.isVisible({ timeout: 1500 }).catch(() => false)) {
          await op.getByRole('dialog').getByLabel('Password').fill('pw-owner@wsf-ui.test');
          await stepUp.fill(fixtureTotp(owner.factorId));
          await op.getByRole('button', { name: 'Confirm' }).click();
        }
        await om.getByText('Approved — not launched.').waitFor();
        await om.getByText('Approved — not launched: no ad account connected (OT-ADS-01).').nth(1).waitFor(); // both campaigns: authorized, never launched
        await noSideways(op);
        await axe(op, `campaign approved ${label}`);
        await op.screenshot({ path: join(SHOTS, `campaigns-approved-${label}.png`), fullPage: true });
        await op.close();
      } else await page.close();
    }, 120_000);

    it(`global Marketing dashboard with filters (${label})`, async () => {
      const page = await open('owner@wsf-ui.test', '/app/studio/marketing', viewport);
      const sec = page.getByRole('region', { name: 'Campaigns and creatives' });
      await sec.getByText('Storm season leads', { exact: true }).waitFor();
      await sec.getByText('Cost per lead is above the target').waitFor();
      await sec.getByText('Watch a roof get fixed').waitFor();
      await noSideways(page);
      await axe(page, `global ${label}`);
      await sec.getByLabel('Platform').focus();
      await sec.getByLabel('Platform').selectOption('google');
      await sec.getByText('No campaigns match these filters.').waitFor();
      await sec.getByLabel('Platform').selectOption('');
      await sec.getByText('Storm season leads', { exact: true }).waitFor();
      await page.screenshot({ path: join(SHOTS, `global-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }
});
