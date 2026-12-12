import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// Workstream E screens in a real browser on real API data: the Automation
// tools on a client's department page (workflow list, canvas and list view of
// the same graph, keyboard selection of a step, a simulator test run), the
// receptionist test conversation, the Backend tools (environments,
// integration checklists with switches, testing) and both global dashboards.
// axe (wcag2a/aa/21aa), no sideways scroll, 390x844 and 1280x800. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3215;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-e');

(ready ? describe : describe.skip)('Workstream E in a browser: Automation and Backend Studio', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let staff: Session;
  let projectId: string;
  let wf: string;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wse-ui.test', 'owner');
    const manager = await h.user('manager@wse-ui.test', 'manager');
    staff = await h.user('staff@wse-ui.test', 'staff');
    await owner.stepUp();
    const approve = async (kind: string, subjectId: string) => {
      const a = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === kind && x.subject_id === subjectId);
      ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }));
    };
    ok(await manager.post('/api/catalog/families', { key: 'wse_ui', title: 'WS-E UI services' }));
    const item = ok(await manager.post('/api/catalog/items', { code: 'WSEU-SHOP', name: 'Shopify store build', familyKey: 'wse_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic', priceMinMinor: 100_000, priceMaxMinor: 100_000 } }));
    ok(await manager.post(`/api/catalog/versions/${item.versionId}/submit`, {}));
    await approve('catalog_version', item.versionId);
    const lead = ok(await manager.post('/api/leads', { businessName: 'Harbor Dental', contactName: 'Jo Park', contactEmail: 'jo@harbor-ui.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, conv.clientId, conv.engagementId, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, options, accepted_option, accepted_at, created_by)
      values ($1,$2,$3,1,'accepted','usd','[]',100000,'Store','h',$4,'option-1',now(),$5)`,
    [h.orgId, conv.clientId, conv.engagementId, JSON.stringify([{ key: 'option-1', name: 'Store', lines: [{ catalogVersionId: item.versionId }] }]), owner.membershipId]);
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, conv.clientId, staff.membershipId, owner.membershipId]);
    // A receptionist workflow whose AI step has a fixture output, so its test passes.
    wf = ok(await staff.post(`/api/studio-tools/automation/projects/${projectId}/workflows`, { name: 'Front desk calls', category: 'receptionists', template: 'receptionist' })).id;
    const v = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
    v.graph.nodes.find((n: any) => n.key === 'ai').config.fixtureOutput = 'Caller wants a cleaning.';
    ok(await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: v.graph, expectedVersion: v.version, note: 'Fixture output' }));
    ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/revisions`, { nodeKey: 'schedule', body: 'Use 45-minute slots.' }));
    const rc = ok(await staff.get(`/api/studio-tools/automation/projects/${projectId}/receptionist`)).config;
    ok(await staff.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { expectedVersion: 0, config: {
      ...rc, timezone: 'America/New_York', greeting: 'Thanks for calling Harbor Dental.',
      businessHours: { mon: [{ open: '09:00', close: '17:00' }], tue: [{ open: '09:00', close: '17:00' }], wed: [{ open: '09:00', close: '17:00' }], thu: [{ open: '09:00', close: '17:00' }], fri: [{ open: '09:00', close: '17:00' }], sat: [], sun: [] },
      qualificationQuestions: [{ id: 'q1', question: 'May I have your name?', field: 'name', required: true }],
      booking: { enabled: true, serviceName: 'cleaning', appointmentMinutes: 60, leadTimeHours: 2, bufferMinutes: 0 },
    } }));
    ok(await manager.put(`/api/studio-tools/backend/projects/${projectId}/environments/staging`, { url: 'https://staging.harbor.example', status: 'live', lastDeployAt: '2026-12-10T10:00:00Z', lastDeployNote: 'First deploy', expectedVersion: 0 }));
    ok(await manager.post(`/api/studio-tools/backend/projects/${projectId}/environments/staging/health`, {}));
    ok(await staff.put(`/api/studio-tools/backend/projects/${projectId}/checks/testing/journeys`, { status: 'passed', evidence: 'Booked in test mode.', evidenceUrl: null, expectedVersion: 0 }));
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
    it(`automation on a client page: canvas, list view by keyboard, test run (${label})`, async () => {
      const page = await open('owner@wse-ui.test', `/app/studio/project/${projectId}/automation`, viewport);
      await page.getByRole('heading', { name: 'Workflows' }).waitFor();
      await page.getByRole('button', { name: /Front desk calls/ }).click();
      await page.getByRole('group', { name: 'Workflow canvas' }).waitFor();
      await page.getByRole('button', { name: 'Schedule, Action, has open revisions' }).waitFor();
      // Keyboard: the list view is the same graph; Enter on "Edit step" opens its settings.
      await page.getByRole('button', { name: 'List', exact: true }).click();
      const edit = page.getByRole('button', { name: 'Edit step AI receptionist' });
      await edit.focus();
      await page.keyboard.press('Enter');
      await page.getByText('AI step settings').waitFor();
      expect(await page.getByLabel('Fixture output for tests').inputValue()).toBe('Caller wants a cleaning.');
      await page.getByRole('button', { name: 'Canvas', exact: true }).click();
      // Keyboard on the canvas: focus a step and select it with Enter.
      await page.getByRole('button', { name: 'Schedule, Action, has open revisions' }).focus();
      await page.keyboard.press('Enter');
      await page.getByText('Use 45-minute slots.').waitFor();
      await noSideways(page);
      await axe(page, `automation project ${label}`);
      if (label === '1280') {
        await page.getByRole('button', { name: 'Run test', exact: true }).click();
        await page.getByText(/Test passed in/).waitFor();
        await page.getByText('Would do').first().waitFor();
        await page.getByText(/Fixture output \(no model called, no cost\)/).first().waitFor();
        await axe(page, `automation after test ${label}`);
      }
      await page.screenshot({ path: join(SHOTS, `automation-project-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`receptionist test conversation (${label})`, async () => {
      const page = await open('owner@wse-ui.test', `/app/studio/project/${projectId}/automation`, viewport);
      await page.getByRole('heading', { name: 'Receptionist' }).waitFor();
      await page.getByRole('switch', { name: /Keep recordings and transcripts/ }).waitFor();
      expect(await page.getByRole('switch', { name: /Keep recordings and transcripts/ }).getAttribute('aria-checked')).toBe('false');
      await page.getByText('Retell AI').first().waitFor();
      if (label === '1280') {
        await page.getByLabel('What the caller says (one line per turn)').fill('I would like a cleaning\nAna Silva\nyes');
        await page.getByLabel('Call time (optional; default now)').fill('2026-12-14T10:00');
        await page.getByRole('button', { name: 'Run test conversation' }).click();
        await page.getByText('Thanks for calling Harbor Dental.').first().waitFor();
        await page.getByText(/Not kept: recording is off/).waitFor();
      }
      await noSideways(page);
      await axe(page, `receptionist ${label}`);
      await page.close();
    }, 120_000);

    it(`backend on a client page: environments, integrations with switches, testing (${label})`, async () => {
      const page = await open('staff@wse-ui.test', `/app/studio/project/${projectId}/backend`, viewport);
      await page.getByRole('heading', { name: 'Environments' }).waitFor();
      await page.getByText(/Fixture result \(no request sent\): OK/).waitFor();
      await page.getByRole('heading', { name: 'Commerce & payments' }).waitFor();
      await page.getByText('Shopify store build (WSEU-SHOP)', { exact: false }).first().waitFor();
      await page.getByText('Only the owner sees client costs.').waitFor();
      if (label === '1280') {
        await page.getByText('Setup steps').nth(0).click();
        await page.getByText('Setup steps').nth(1).click();
        const sw = page.getByRole('switch', { name: /Products, variants and inventory/ });
        await sw.focus();
        await page.keyboard.press('Space');
        await page.getByText('Step done.').waitFor();
        await page.getByRole('switch', { name: /Products, variants and inventory/ }).and(page.locator('[aria-checked="true"]')).waitFor();
        // Owner-only steps are shown but disabled for staff.
        expect(await page.getByRole('switch', { name: /The client adds the payout bank account/ }).getAttribute('aria-disabled')).toBe('true');
      }
      await noSideways(page);
      await axe(page, `backend project ${label}`);
      await page.screenshot({ path: join(SHOTS, `backend-project-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`global dashboards (${label})`, async () => {
      const page = await open('owner@wse-ui.test', '/app/studio/automation', viewport);
      await page.getByRole('heading', { name: 'Automation workflows' }).waitFor();
      await page.getByText(/running, .* testing, .* blocked/).waitFor();
      await noSideways(page);
      await axe(page, `automation dashboard ${label}`);
      await page.close();
      const p2 = await open('owner@wse-ui.test', '/app/studio/backend', viewport);
      await p2.getByRole('heading', { name: 'System health' }).waitFor();
      await p2.getByText(/checked by the fixture only/).waitFor();
      await p2.getByRole('heading', { name: 'Test progress' }).waitFor();
      await p2.getByText('1 of 10 passed').waitFor();
      await noSideways(p2);
      await axe(p2, `backend dashboard ${label}`);
      await p2.screenshot({ path: join(SHOTS, `backend-dashboard-${label}.png`), fullPage: true });
      await p2.close();
    }, 120_000);
  }
});
