import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { bootstrapOwner } from '../../server/ops/team';
import { createStaticHandler } from '../../server/static';
import { harness, TEST_DB, type Harness } from './harness';

// A04 (and C04 portal): the built UI in a real browser at three viewport
// classes, with axe accessibility checks. Needs TEST_DATABASE_URL, a built
// dist-ops (npm run build:ops) and Playwright. Skips cleanly otherwise.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3197;
const ORIGIN = `http://localhost:${PORT}`;
// Playwright is optional (not a project dependency), so its types are not
// available to tsc; these aliases cover what this file uses.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any;
type Page = any;
type Locator = any;
type PW = { chromium: { launch(): Promise<Browser> } };
const pw: PW | null = (() => {
  try {
    return createRequire(import.meta.url)('playwright') as PW;
  } catch {
    return null;
  }
})();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';

const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1366, height: 900 },
] as const;

(ready ? describe : describe.skip)('ops UI in a browser', () => {
  let h: Harness;
  let browser: Browser;
  let clientId: string;
  let qToken: string;

  beforeAll(async () => {
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    for (const [email, role] of [['owner@ui.test', 'owner'], ['staff@ui.test', 'staff']] as const) await h.user(email, role);
    const owner = await h.user('owner2@ui.test', 'owner');
    clientId = (await owner.post('/api/clients', { name: 'Portal Bakery' })).body.id;
    await h.user('client@ui.test', 'client', { clientId });
    // (Contexts use bypassCSP only so the test can inject axe; the CSP itself
    // is asserted in the questionnaire test.)
    // A questionnaire link for the public form.
    const lead = (await owner.post('/api/leads', { businessName: 'Form Co', contactEmail: 'f@form.example', contactName: 'Fay' })).body;
    const conv = (await owner.post(`/api/leads/${lead.id}/convert`, {})).body;
    const v = (await h.db.query(`select version from ops.engagements where id=$1`, [conv.engagementId])).rows[0].version;
    await owner.post(`/api/engagements/${conv.engagementId}/transition`, { to: 'questionnaire', expectedVersion: v, idempotencyKey: 'ui-k-000001' });
    qToken = (await owner.post(`/api/engagements/${conv.engagementId}/questionnaire-links`, { contactId: conv.contactId })).body.url.split('#/q/')[1];
    browser = await pw!.chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await h?.close();
  });

  async function signIn(page: Page, email: string, path = '/') {
    await page.goto(ORIGIN + path);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    if (path === '/') await page.waitForURL(`${ORIGIN}/app/overview`);
  }

  const shown = (l: Locator) => l.first().waitFor({ state: 'visible', timeout: 5000 });

  async function axe(page: Page, where: string) {
    await page.addScriptTag({ content: AXE });
    // Runs in the browser page (DOM globals are not in this file's lib).
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await (g.axe as { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: unknown[] }> }> }).run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }

  async function navNames(page: Page) {
    const menu = page.getByRole('button', { name: 'More' });
    if (await menu.isVisible()) await menu.click();
    return page.getByRole('navigation', { name: 'Sections' }).getByRole('link').allInnerTexts();
  }

  for (const vp of VIEWPORTS) {
    it(`owner sees all six sections, each accessible (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'owner@ui.test');
      await expect.poll(() => navNames(page)).toEqual(['Overview', 'Outreach', 'Onboarding', 'Projects', 'Task Desk', 'Analytics', 'Team']);
      for (const s of ['overview', 'outreach/pipeline', 'outreach/leads', 'onboarding', 'projects', 'taskdesk', 'team', 'analytics']) {
        await page.goto(`${ORIGIN}/app/${s}`);
        await page.locator('main [role=status]').first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
        await page.waitForLoadState('networkidle');
        expect(await page.locator('main .state.failure').count()).toBe(0);
        await axe(page, `${s} (${vp.name})`);
      }
      await page.screenshot({ path: join(process.cwd(), 'test-results', `ops-owner-${vp.name}.png`), fullPage: true }).catch(() => {});
      await ctx.close();
    }, 60_000);

    it(`staff nav omits Analytics and a direct link is denied (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'staff@ui.test');
      await expect.poll(() => navNames(page)).toEqual(['Overview', 'Outreach', 'Onboarding', 'Projects', 'Task Desk', 'Team']);
      await page.goto(`${ORIGIN}/app/analytics`);
      await shown(page.getByText('You don’t have access to this'));
      await axe(page, `staff denied (${vp.name})`);
      await ctx.close();
    }, 60_000);
  }

  it('owner adds and converts a lead through the UI', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    // Old #/crm links still land on the new /app/outreach paths.
    await page.goto(`${ORIGIN}/#/crm/leads`);
    await page.waitForURL(`${ORIGIN}/app/outreach/leads`);
    await page.getByLabel('Business name').fill('Clicky Florist');
    await page.getByLabel('Contact email').fill('c@clicky.example');
    await page.getByRole('button', { name: 'Add lead' }).click();
    await shown(page.getByText('Lead added.'));
    await page.getByRole('row', { name: /Clicky Florist/ }).getByRole('button', { name: 'Convert' }).click();
    await shown(page.getByRole('heading', { name: 'Clicky Florist' }));
    await shown(page.getByRole('button', { name: 'Move to questionnaire' }));
    await ctx.close();
  }, 60_000);

  it('owner opens a lead\'s WhatsApp panel, drafts an approved template and sees the send gate (phone and desktop)', async () => {
    const owner = await h.user(`wa-owner-${randomUUID().slice(0, 8)}@ui.test`, 'owner');
    const lead = (await owner.post('/api/leads', { businessName: 'Chat Bakery', contactName: 'Cam', contactEmail: 'cam@chat.example', contactPhone: '+18015550123' })).body;
    await h.db.query(`insert into ops.consents (organization_id, email, phone_e164, channel, kind, reason, source, text_version) values ($1,'cam@chat.example','+18015550123','whatsapp','consent','test','website_quiz','wa-consent-v1')`, [h.orgId]);
    await h.db.query(`insert into ops.message_templates (organization_id, name, language, category, body_preview, param_count, provider_status, approved_by_owner_at) values ($1,'quiz_follow_up','en_US','utility','Hi {{1}}, thanks for taking the quiz.',1,'approved',now())`, [h.orgId]);
    await h.db.query(`update ops.leads set status='reviewing' where id=$1`, [lead.id]);
    // Its own owner and one sign-in: the per-account login limiter is shared across this file.
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, owner.email);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${ORIGIN}/app/outreach/leads`);
      await page.getByRole('row', { name: /Chat Bakery/ }).getByRole('button', { name: 'WhatsApp' }).click();
      await shown(page.getByRole('heading', { name: 'WhatsApp: Chat Bakery' }));
      await shown(page.getByText('Closed: only an approved template can be sent'));
      await shown(page.getByRole('heading', { name: 'WhatsApp templates' }));
      await axe(page, `whatsapp panel (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByLabel('Approved template').selectOption({ label: 'quiz_follow_up (en_US)' });
        await page.getByLabel('Value {{1}}').fill('Cam');
        await page.getByRole('button', { name: 'Draft template' }).click();
        await shown(page.getByText('Draft saved. Approve it below to send.'));
        await shown(page.getByRole('cell', { name: 'Hi Cam, thanks for taking the quiz.' }));
        await shown(page.getByRole('button', { name: 'Approve and send' }));
      }
      if (process.env.OPS_UI_SHOTS) await page.screenshot({ path: join(process.env.OPS_UI_SHOTS, `whatsapp-${vp.name}.png`), fullPage: true });
    }
    await ctx.close();
    // Leave no draft behind: the Overview counts drafts waiting for approval.
    for (const d of (await h.db.query(`select id from ops.deliveries where lead_id=$1`, [lead.id])).rows) {
      expect((await owner.post(`/api/deliveries/${d.id}/cancel`, {})).status).toBe(200);
    }
  }, 60_000);

  it('owner runs a website import dry run from the lead inbox; staff never see it', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/leads`);
    await page.getByRole('button', { name: 'Dry run' }).click();
    await shown(page.getByText('Dry run ready. Review the counts before applying.'));
    // This test database has no website tables: nothing to import, so apply stays disabled.
    expect(await page.getByRole('button', { name: 'Apply 0 leads' }).isDisabled()).toBe(true);
    await axe(page, 'import dry run (tablet)');
    await ctx.close();
    const sctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const sp = await sctx.newPage();
    await signIn(sp, 'staff@ui.test');
    await sp.goto(`${ORIGIN}/app/outreach/leads`);
    await sp.waitForLoadState('networkidle');
    expect(await sp.getByRole('heading', { name: 'Import website leads' }).count()).toBe(0);
    await sctx.close();
  }, 60_000);

  it('owner creates and edits a company, then clears the primary-contact blocker from the record (tablet)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/companies`);
    await page.getByRole('button', { name: 'Add company' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Company name').fill('Record Roofing');
    await dlg.getByRole('button', { name: 'Create company' }).click();
    await shown(page.getByRole('heading', { name: 'Record Roofing' }));
    await page.getByRole('button', { name: 'Edit company' }).click();
    await dlg.getByLabel('Website').fill('record-roofing.example');
    await dlg.getByLabel('Status').selectOption('active');
    await dlg.getByRole('button', { name: 'Save company' }).click();
    await shown(page.getByText(/record-roofing\.example/));
    // An engagement whose primary contact has no email is blocked.
    const id = page.url().split('/client/')[1];
    const owner2 = await h.user('owner-rec@ui.test', 'owner');
    await owner2.post(`/api/clients/${id}/engagements`, { title: 'Roof site' });
    await page.reload();
    await shown(page.getByText('Choose a primary contact with an email address.'));
    await page.getByRole('button', { name: 'Add contact' }).click();
    await dlg.getByLabel('Contact name').fill('Rita Roofer');
    await dlg.getByLabel('Email').fill('rita@roofing.example');
    await dlg.getByLabel(/Primary contact for this company/).check();
    await dlg.getByRole('button', { name: 'Save contact' }).click();
    await shown(page.getByText('Contact saved.'));
    await shown(page.getByText('Primary contact: Rita Roofer (rita@roofing.example)'));
    await shown(page.getByRole('button', { name: 'Move to questionnaire' }));
    expect(await page.getByText('Choose a primary contact with an email address.').count()).toBe(0);
    // Next action, a follow-up and a consent record from the same page.
    await page.getByRole('button', { name: 'Edit next action and owner' }).click();
    await dlg.getByLabel('Next action').fill('Send the questionnaire');
    await dlg.getByRole('button', { name: 'Save engagement' }).click();
    await shown(page.getByText('Next action: Send the questionnaire'));
    const fu = page.getByRole('region', { name: 'Follow-ups' });
    await fu.getByLabel('Follow-up', { exact: true }).fill('Call Rita');
    await fu.getByLabel('Due', { exact: true }).fill('2027-03-10T10:00');
    await page.getByRole('button', { name: 'Add follow-up' }).click();
    await shown(page.getByRole('cell', { name: 'Call Rita' }));
    await page.getByRole('button', { name: 'Mark Call Rita done' }).click();
    await shown(page.getByText('1 done.'));
    const cs = page.getByRole('region', { name: 'Consent and suppression' });
    await cs.getByLabel(/^Record/).selectOption('suppression');
    await cs.getByLabel('Reason or evidence').fill('Asked not to be emailed');
    await cs.getByRole('button', { name: 'Record', exact: true }).click();
    await shown(page.getByText('In force: no messages are sent'));
    await page.getByRole('button', { name: 'Lift suppression for rita@roofing.example' }).click();
    await dlg.getByRole('button', { name: 'Lift suppression' }).click();
    await shown(page.getByText(/^Lifted /));
    await axe(page, 'client record editing (tablet)');
    await ctx.close();
  }, 60_000);

  it('Outbound: with email off an approval is recorded but not sent; with it on the owner approves a fixture send (desktop)', async () => {
    const owner = await h.user('owner-out@ui.test', 'owner');
    const id = (await owner.post('/api/clients', { name: 'Outbound Oven' })).body.id;
    await owner.post(`/api/clients/${id}/contacts`, { fullName: 'Otto', email: 'otto@oven.example', isPrimary: true });
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/client/${id}`);
    await shown(page.getByText(/Email sending is off \(OPS_FLAG_EMAIL\)/));
    await page.getByLabel('Subject').fill('Spring tune-up');
    await page.getByLabel('Message', { exact: true }).fill('Hi Otto, a quick note about spring.');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await shown(page.getByText('Draft, waiting for approval'));
    await page.getByRole('link', { name: 'Overview' }).first().click();
    await shown(page.getByText(/drafts? waiting for approval, 1 of them outreach/));
    await page.goto(`${ORIGIN}/app/outreach/client/${id}`);
    await page.getByRole('button', { name: 'Approve Spring tune-up' }).click();
    await shown(page.getByText(/Approved, not sent\. Email sending is off/).first());
    expect(await page.getByText('Handed to the email provider').count()).toBe(0);
    expect(h.providers.state.sentEmails.filter((m) => m.to === 'otto@oven.example')).toHaveLength(0);
    // Turn sending on (fixture provider) and approve again.
    h.cfg.flags.email = true;
    h.cfg.flags.outreach = true;
    try {
      await page.reload();
      await shown(page.getByRole('button', { name: 'Approve Spring tune-up' }));
      expect(await page.getByText(/Approving a message records the approval/).count()).toBe(0);
      await page.getByRole('button', { name: 'Approve Spring tune-up' }).click();
      await shown(page.getByText('Approved and queued to send.'));
      await h.db.query(`update ops.outbox_jobs set run_after = now() where kind='delivery.send'`);
      await h.work();
      await page.reload();
      await shown(page.getByText('Handed to the email provider'));
      expect(h.providers.state.sentEmails.filter((m) => m.to === 'otto@oven.example')).toHaveLength(1);
      await axe(page, 'outbound panel (desktop)');
    } finally {
      h.cfg.flags.email = false;
      h.cfg.flags.outreach = false;
      await ctx.close();
    }
  }, 60_000);

  it('staff drafts a proposal and requests a meeting from the client record', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/leads`);
    await page.getByLabel('Business name').fill('Panel Plumbing');
    await page.getByLabel('Contact email').fill('p@panel.example');
    await page.getByRole('button', { name: 'Add lead' }).click();
    await page.getByRole('row', { name: /Panel Plumbing/ }).getByRole('button', { name: 'Convert' }).click();
    await shown(page.getByRole('heading', { name: 'Panel Plumbing' }));
    // DEV-125: the advisory readiness note, and a profile saved with a free-text industry.
    await shown(page.getByText(/No approved diagnostic yet \(advisory\)/));
    await page.getByText('Business profile', { exact: true }).click();
    await page.getByLabel('Business name').fill('Panel Plumbing');
    await page.getByLabel('Industry').fill('mobile sauna rental');
    await page.getByLabel('early launch', { exact: true }).check();
    await page.getByRole('button', { name: 'Save profile' }).click();
    await shown(page.getByText('Profile saved as a new version.'));
    await page.getByText('Proposal, agreement and payment').click();
    await page.getByLabel('Scope (client-visible)').fill('Local SEO and booking funnel.');
    await page.getByLabel('Line items').fill('Website rebuild | 1 | 2400\nMonthly SEO | 3 | 500');
    await page.getByRole('button', { name: 'Save proposal draft' }).click();
    await shown(page.getByText('Proposal draft saved.'));
    await shown(page.getByRole('cell', { name: '$3,900.00' }));
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await shown(page.getByText('Sent to the owner for approval.'));
    await page.getByText('Meetings').first().click();
    await page.getByLabel(/^Start/).fill('2027-03-10T10:00');
    await page.getByRole('button', { name: 'Request meeting' }).click();
    // Calendar integration is off here, so the UI must say no invite was sent.
    await shown(page.getByText('Meeting saved as confirmed in the CRM. Calendar integration is off, so no invite was sent.'));
    await axe(page, 'client record panels (desktop)');
    await ctx.close();
  }, 60_000);

  it('project page: plan revision, work assignment, service and agents render for the owner (tablet)', async () => {
    // The lifecycle to reach a project is covered by tests/ops/lifecycle.test.ts;
    // here a project row is inserted directly so the screen itself is tested.
    const o = await h.user('owner3@ui.test', 'owner');
    const lead = (await o.post('/api/leads', { businessName: 'Project Pantry', contactEmail: 'pp@pantry.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by)
        select c.organization_id, c.id, $2, 'Project Pantry scaling', m.id from ops.clients c, ops.memberships m where c.id=$1 and m.organization_id=c.organization_id and m.role='owner' limit 1 returning id`, [conv.clientId, conv.engagementId])).rows[0].id;
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@ui.test');
    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await shown(page.getByRole('heading', { name: 'Assign work' }));
    await page.getByLabel('Task', { exact: true }).fill('Audit Google Business Profile');
    await page.getByRole('button', { name: 'Add task' }).click();
    await shown(page.getByText('Task added.'));
    await shown(page.getByRole('cell', { name: 'Audit Google Business Profile' }));
    await page.getByRole('button', { name: 'Start service plan' }).click();
    await shown(page.getByText('Service plan created.'));
    await page.getByRole('button', { name: 'Activate service' }).click();
    await shown(page.getByText('Service is active.'));
    await page.getByRole('button', { name: 'Schedule next cycle' }).click();
    await shown(page.getByText('Next cycle scheduled.'));
    await axe(page, 'project detail (tablet)');
    await page.goto(`${ORIGIN}/app/team`);
    await shown(page.getByRole('heading', { name: 'Agents' }));
    await ctx.close();
  }, 60_000);

  it('Task Desk: a new manager searches, opens a workflow and starts a "Do it myself" run on a fixture project (phone and desktop)', async () => {
    // Setup through the API with a separate owner (the UI owner's sign-ins
    // are near the per-account limit): import the field guide as drafts and
    // approve one client-service workflow, as the owner would.
    const o = await h.user('owner-td@ui.test', 'owner');
    await o.stepUp();
    const dry = (await o.post('/api/task-desk/import-field-guide', { mode: 'dry_run' })).body;
    if (dry.status === 'dry_run') expect((await o.post('/api/task-desk/import-field-guide', { mode: 'apply', batchId: dry.batchId })).status).toBe(200);
    const fg = (await o.get('/api/task-desk/FG-003')).body;
    if (fg.draft_version) {
      const sub = (await o.post(`/api/catalog/versions/${fg.draft_version.id}/submit`, {})).body;
      expect((await o.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash })).status).toBe(200);
    }
    const lead = (await o.post('/api/leads', { businessName: 'Desk Diner', contactEmail: 'dd@diner.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by)
        select c.organization_id, c.id, $2, 'Desk Diner launch', $3 from ops.clients c where c.id=$1`, [conv.clientId, conv.engagementId, o.membershipId]);
    await h.user('manager-td@ui.test', 'manager');
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await signIn(page, 'manager-td@ui.test');
      await expect.poll(() => navNames(page)).toContain('Task Desk');
      await page.goto(`${ORIGIN}/app/taskdesk`);
      await shown(page.getByRole('heading', { name: 'Task Desk', level: 1 }));
      await shown(page.getByText(/Showing 137 of 137 workflows/));
      await page.getByLabel('Search workflows').fill('customer segments');
      await shown(page.getByText(/Showing 1 of 137 workflows/));
      await page.getByRole('button', { name: 'Made by Marq build' }).click();
      await shown(page.getByText(/Showing 0 of 137 workflows/));
      await page.getByRole('button', { name: 'Made by Marq build' }).click();
      await axe(page, `task desk list (${vp.name})`);
      await page.getByRole('link', { name: /FG-003 Products and customer segments/ }).click();
      await shown(page.getByRole('heading', { name: /FG-003 Products and customer segments/ }));
      await shown(page.getByRole('heading', { name: '6. How to do it by hand' }));
      await axe(page, `task desk workflow (${vp.name})`);
      await page.getByRole('button', { name: 'Do it myself' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('combobox', { name: /^Company/ }).selectOption({ label: 'Desk Diner' });
      await dialog.getByRole('combobox', { name: /^Project/ }).selectOption({ label: 'Desk Diner launch (Desk Diner)' });
      await axe(page, `task desk start run (${vp.name})`);
      await dialog.getByRole('button', { name: 'Start' }).click();
      await shown(dialog.getByText('Started. A task was added to the project.'));
      await shown(dialog.getByText('Run started:'));
      await dialog.getByRole('button', { name: 'Close' }).click();
      await shown(page.getByRole('cell', { name: 'Desk Diner launch' }));
      await axe(page, `task desk after run (${vp.name})`);
      await ctx.close();
    }
    const runs = (await h.db.query(`select r.mode, r.status, t.origin, t.assignee_kind from ops.workflow_runs r join ops.tasks t on t.id=r.task_id join ops.catalog_items i on i.id=r.catalog_item_id where i.code='FG-003'`)).rows;
    expect(runs).toEqual([
      { mode: 'human_delegate', status: 'in_progress', origin: 'workflow', assignee_kind: 'membership' },
      { mode: 'human_delegate', status: 'in_progress', origin: 'workflow', assignee_kind: 'membership' },
    ]);
  }, 120_000);

  it('owner sees the Audit and System sections on Team, accessible; denied events are listed (desktop)', async () => {
    // Its own owner account: sign-in attempts are rate limited per account.
    await h.user('owner-audit@ui.test', 'owner');
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner-audit@ui.test');
    await page.goto(`${ORIGIN}/app/team`);
    await shown(page.getByRole('heading', { name: 'Audit' }));
    await shown(page.getByRole('heading', { name: 'System' }));
    await shown(page.getByText(/applied · 0 pending/));
    await page.getByLabel('Outcome').selectOption('denied');
    await page.getByRole('table').filter({ hasText: 'Outcome' }).first().waitFor();
    await axe(page, 'team audit and system (desktop)');
    await ctx.close();
  }, 60_000);

  it('adaptive questionnaire: preview, live "required if", and the Question modules list (desktop)', async () => {
    // Its own owner account: sign-in attempts are rate limited per account.
    const o = await h.user('owner-aq@ui.test', 'owner');
    await o.stepUp();
    // Fixture approval of the seeded generic modules, as the owner would do.
    for (const m of (await o.get('/api/question-modules')).body) {
      const s = (await o.post(`/api/question-modules/${m.id}/submit`, {})).body;
      expect((await o.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: s.contentHash })).body.status).toBe('approved');
    }
    const lead = (await o.post('/api/leads', { businessName: 'Sauna Co', contactName: 'Sam', contactEmail: 'sam@sauna-ui.example' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    expect((await o.put(`/api/clients/${conv.clientId}/profile`, { basedOnVersion: null, businessName: 'Sauna Co', industryText: 'mobile sauna rental', stageSituations: ['idea'] })).status).toBe(200);
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner-aq@ui.test');
    await page.goto(`${ORIGIN}/app/outreach/client/${conv.clientId}`);
    await page.getByText(/^Adaptive questionnaire:/).first().click();
    await shown(page.getByText(/questions from 5 approved modules/));
    await page.getByRole('button', { name: 'Fill in with the client' }).click();
    const site = page.getByRole('group', { name: /Do you have a website\?/ });
    await shown(site);
    expect(await page.getByLabel(/Website address/).count()).toBe(0);
    await site.getByLabel('Yes').check();
    await shown(page.getByLabel('Website address (required)'));
    await axe(page, 'adaptive questionnaire (desktop)');
    await page.goto(`${ORIGIN}/app/team`);
    await shown(page.getByRole('heading', { name: 'Question modules' }));
    await shown(page.getByText(/how-you-make-money/));
    await ctx.close();
  }, 60_000);

  it('client portal shows only its own company and is accessible (phone)', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'client@ui.test', '/portal.html');
    await shown(page.getByRole('heading', { name: 'Portal Bakery', level: 1 }));
    await axe(page, 'portal');
    // The internal app redirects a client to the portal.
    await page.goto(ORIGIN + '/');
    await page.waitForURL(/portal\.html/);
    await ctx.close();
  }, 60_000);

  it('client portal renders a sent proposal with its line items and plan, and accepts it (phone and desktop)', async () => {
    const o = await h.user('owner4@ui.test', 'owner');
    const cid = (await o.post('/api/clients', { name: 'Proposal Pottery' })).body.id;
    await h.user('potter@ui.test', 'client', { clientId: cid });
    const eid = (await o.post(`/api/clients/${cid}/engagements`, { title: 'Website rebuild' })).body.id;
    const pr = (await o.post(`/api/engagements/${eid}/proposals`, { currency: 'usd', scope: 'A new site with online booking.', lineItems: [{ description: 'Website rebuild', quantity: 1, unitMinor: 240_000 }, { description: 'Monthly SEO', quantity: 3, unitMinor: 50_000 }], paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }] })).body;
    expect(pr.id).toBeTruthy();
    // Owner approval is covered in lifecycle.test.ts; mark it approved and sent here so the screen itself is tested.
    await h.db.query(`update ops.proposal_versions set status='sent', approved_hash=content_hash where id=$1`, [pr.id]);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'potter@ui.test', '/portal.html');
      await shown(page.getByRole('heading', { name: 'Proposal Pottery', level: 1 }));
      await shown(page.getByText('Website rebuild × 1 — $2,400.00'));
      await shown(page.getByText('Monthly SEO × 3 — $1,500.00'));
      await shown(page.getByRole('heading', { name: 'Payment plan' }));
      await shown(page.getByText('Balance: 50%, due 30 days after you sign the agreement'));
      await axe(page, `portal with proposal (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByRole('button', { name: 'Accept this proposal' }).click();
        await shown(page.getByText('Thank you — accepted. We will send the agreement next.'));
      }
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }
    expect((await h.db.query(`select status from ops.proposal_versions where id=$1`, [pr.id])).rows[0].status).toBe('accepted');
  }, 90_000);

  it('client portal shows proposal options with server totals; the client picks one to accept (phone and desktop)', async () => {
    // DEV-132. Synthetic catalog, approved through the real owner queue.
    const o = await h.user('owner5@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'synthetic_ui', title: 'Synthetic UI services' });
    const item = async (code: string, name: string, price: number) => {
      const r = (await o.post('/api/catalog/items', { code, name, familyKey: 'synthetic_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic', priceMinMinor: price, priceMaxMinor: price } })).body;
      await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
      await decide('catalog_version', r.versionId);
      return r.versionId as string;
    };
    const site = await item('UI-SITE', 'Website rebuild', 240_000);
    const seo = await item('UI-SEO', 'Monthly SEO', 50_000);
    const cid = (await o.post('/api/clients', { name: 'Options Orchard' })).body.id;
    await h.user('orchard@ui.test', 'client', { clientId: cid });
    const eid = (await o.post(`/api/clients/${cid}/engagements`, { title: 'Growth plan' })).body.id;
    const pr = (await o.post(`/api/engagements/${eid}/proposal-options`, { currency: 'usd', scope: 'Pick the plan that fits.', paymentPlan: [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }],
      options: [{ name: 'Essential', summary: 'Just the site.', lines: [{ catalogVersionId: site, quantity: 1 }] }, { name: 'Growth', lines: [{ catalogVersionId: site, quantity: 1 }, { catalogVersionId: seo, quantity: 3 }] }] })).body;
    expect(pr.options.map((x: any) => x.totalMinor)).toEqual([240_000, 390_000]);
    expect((await o.post(`/api/proposals/${pr.id}/submit`, {})).status).toBe(200);
    await decide('proposal', pr.id);
    for (const vp of [VIEWPORTS[0], VIEWPORTS[2]]) {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'orchard@ui.test', '/portal.html');
      await shown(page.getByRole('heading', { name: 'Options Orchard', level: 1 }));
      await shown(page.getByRole('heading', { name: 'Essential — $2,400.00' }));
      await shown(page.getByRole('heading', { name: 'Growth — $3,900.00' }));
      await shown(page.getByText('Monthly SEO × 3 — $1,500.00'));
      await shown(page.getByText('Deposit $1,950.00 · Balance $1,950.00 (30 days after you sign)'));
      expect(await page.getByRole('button', { name: 'Choose an option to accept' }).isDisabled()).toBe(true);
      await axe(page, `portal with options (${vp.name})`);
      if (vp.name === 'desktop') {
        await page.getByRole('radio', { name: /Growth/ }).check();
        await page.getByRole('button', { name: 'Accept Growth' }).click();
        await shown(page.getByText('Thank you — you accepted Growth. We will send the agreement next.'));
        await shown(page.getByText('your choice'));
        await axe(page, 'portal after accepting an option (desktop)');
      }
      expect(errors, `page errors (${vp.name})`).toEqual([]);
      await ctx.close();
    }
    const row = (await h.db.query(`select status, accepted_option, total_minor from ops.proposal_versions where id=$1`, [pr.id])).rows[0];
    expect(row).toMatchObject({ status: 'accepted', accepted_option: 'option-2' });
    expect(Number(row.total_minor)).toBe(390_000);
  }, 90_000);

  it('project page: "Generate draft plan", then the dependency list and the blocked reason (desktop)', async () => {
    // DEV-140/141 (after the Task Desk test, which counts catalog items). Setup through the API with a new owner (sign-ins are rate limited per user).
    const o = await h.user('owner-plan@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'plan_ui', title: 'Synthetic plan UI services' });
    const r = (await o.post('/api/catalog/items', { code: 'UI-PLAN', name: 'Website rebuild', familyKey: 'plan_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic', priceMinMinor: 100_000, priceMaxMinor: 100_000, workflow: [{ key: 'brief', title: 'Site brief', role: 'manager' }, { key: 'build', title: 'Build site', role: 'web_builder', capabilities: ['web_build'] }] } })).body;
    await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
    await decide('catalog_version', r.versionId);
    const lead = (await o.post('/api/leads', { businessName: 'Plan Pantry', contactEmail: 'pp@planpantry.example', contactName: 'Pip' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pr = (await o.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: r.versionId, quantity: 1 }] }] })).body;
    await o.post(`/api/proposals/${pr.id}/submit`, {});
    await decide('proposal', pr.id);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [pr.id])).rows[0].content_hash;
    expect((await o.post(`/api/proposals/${pr.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' })).status).toBe(200);
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Plan Pantry scaling',$4) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, o.membershipId])).rows[0].id;
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner-plan@ui.test');
    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await page.getByRole('button', { name: 'Generate draft plan' }).click();
    await shown(page.getByText('Draft plan revision 1 generated with 2 tasks.'));
    await page.getByRole('button', { name: 'Submit for approval' }).first().click();
    await shown(page.getByText('Sent to the owner for approval.'));
    const plan = (await h.db.query(`select id from ops.plan_versions where project_id=$1`, [pid])).rows[0].id;
    await decide('plan', plan);
    await page.reload();
    const deps = page.getByRole('list', { name: 'Task dependencies' });
    await shown(deps.getByText('Depends on: Site brief (todo)'));
    await shown(deps.getByText('Blocked: waiting for “Site brief”'));
    await shown(deps.getByText(/Role: web_builder · Capabilities: web_build/));
    await shown(page.getByRole('list', { name: 'Timeline' }).getByText(/Approval: Plan revision 1/));
    await shown(page.getByText('0 of 2 tasks done (0%)'));
    await axe(page, 'project progress and dependencies (desktop)');
    expect(errors).toEqual([]);
    await ctx.close();
  }, 90_000);

  it('project page: "Do this with Task Desk" on a generated task pre-fills the run dialog and links the task; Overview shows the D-29 notice (desktop)', async () => {
    // Setup through the API with a new owner (sign-ins are rate limited per user).
    const o = await h.user('owner-link@ui.test', 'owner');
    await o.stepUp();
    const decide = async (kind: string, subjectId: string) => {
      const a = (await o.get('/api/approvals')).body.find((x: any) => x.kind === kind && x.subject_id === subjectId);
      expect((await o.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).body.status).toBe('approved');
    };
    await o.post('/api/catalog/families', { key: 'link_ui', title: 'Synthetic linked UI services' });
    const r = (await o.post('/api/catalog/items', { code: 'UI-LINK', name: 'Booking page', familyKey: 'link_ui', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic', priceMinMinor: 50_000, priceMaxMinor: 50_000, executionModes: ['owner_manual', 'human_delegate', 'ai_agent'], workflow: [{ key: 'setup', title: 'Set up booking page' }] } })).body;
    await o.post(`/api/catalog/versions/${r.versionId}/submit`, {});
    await decide('catalog_version', r.versionId);
    const lead = (await o.post('/api/leads', { businessName: 'Link Larder', contactEmail: 'll@linklarder.example', contactName: 'Lin' })).body;
    const conv = (await o.post(`/api/leads/${lead.id}/convert`, {})).body;
    const pr = (await o.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: r.versionId, quantity: 1 }] }] })).body;
    await o.post(`/api/proposals/${pr.id}/submit`, {});
    await decide('proposal', pr.id);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [pr.id])).rows[0].content_hash;
    expect((await o.post(`/api/proposals/${pr.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' })).status).toBe(200);
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Link Larder launch',$4) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, o.membershipId])).rows[0].id;
    const g = (await o.post(`/api/projects/${pid}/plan/generate`, {})).body;
    await o.post(`/api/plans/${g.id}/submit`, {});
    await decide('plan', g.id);
    const task = (await h.db.query(`select id from ops.tasks where project_id=$1 and origin_ref='ui-link-setup'`, [pid])).rows[0];
    const tasksBefore = (await h.db.query(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).rows[0].n;
    // Five approved diagnostics for real (synthetic, non-practice) companies reach the D-29 checkpoint.
    const before = (await o.get('/api/diagnostics/checkpoint')).body.count as number;
    for (let i = before; i < 5; i += 1) {
      const l = (await o.post('/api/leads', { businessName: `Diag Deli ${i}`, contactEmail: `dd${i}@diagdeli${i}.example`, contactName: `Di ${i}` })).body;
      const c = (await o.post(`/api/leads/${l.id}/convert`, {})).body;
      await o.put(`/api/clients/${c.clientId}/profile`, { basedOnVersion: null, businessName: `Diag Deli ${i}`, industryText: 'synthetic food', stageSituations: ['healthy_growth'] });
      const d = (await o.post(`/api/engagements/${c.engagementId}/diagnostics`, {})).body;
      await o.post(`/api/diagnostics/${d.id}/findings`, { dimension: 'web_presence', kind: 'problem', statement: 'Synthetic: no booking page.', evidenceLabel: 'verified' });
      await o.post(`/api/diagnostics/${d.id}/submit`, {});
      await decide('diagnostic', d.id);
    }
    expect((await o.get('/api/diagnostics/checkpoint')).body.reached).toBe(true);

    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await signIn(page, 'owner-link@ui.test');
    // Overview: the owner-only D-29 notice, a notice with a link to the evidence and no switch.
    const notice = page.getByRole('region', { name: 'Decision to review (D-29)' });
    await shown(notice.getByText(/Five diagnostics done: review the evidence and decide whether diagnostics should be required \(D-29\)/));
    await notice.getByRole('link', { name: 'Review the evidence' }).click();
    await shown(notice.getByRole('cell', { name: 'Diag Deli 4' }));
    expect(await notice.getByRole('checkbox').count()).toBe(0);
    expect(await notice.getByRole('switch').count()).toBe(0);
    expect(await notice.getByRole('button').count()).toBe(0);
    await axe(page, 'overview with the D-29 notice (desktop)');

    await page.goto(`${ORIGIN}/app/projects/${pid}`);
    await page.getByRole('button', { name: 'Do this with Task Desk' }).click();
    const dialog = page.getByRole('dialog');
    await shown(dialog.getByRole('heading', { name: 'Do this with Task Desk: UI-LINK' }));
    // Options load asynchronously: wait for the pre-selected value rather than reading once.
    await expect.poll(() => dialog.getByRole('combobox', { name: /^Company/ }).inputValue(), { timeout: 10_000 }).toBe(conv.clientId);
    // Options load asynchronously: wait for the pre-selected value rather than reading once.
    await expect.poll(() => dialog.getByRole('combobox', { name: /^Project/ }).inputValue(), { timeout: 10_000 }).toBe(pid);
    expect(await dialog.getByRole('textbox', { name: 'Task' }).inputValue()).toBe('Set up booking page');
    for (const name of ['Do it myself', 'Delegate', 'Assign to agent']) await shown(dialog.getByRole('radio', { name }));
    expect(await dialog.getByRole('radio', { name: 'Do it myself' }).isChecked()).toBe(true);
    await axe(page, 'task desk run dialog from a plan task (desktop)');
    await dialog.getByRole('button', { name: 'Start' }).click();
    await shown(dialog.getByText('Started on the existing task.'));
    await dialog.getByRole('button', { name: 'Close' }).click();
    const runs = (await h.db.query(`select r.task_id, r.mode from ops.workflow_runs r join ops.catalog_items i on i.id=r.catalog_item_id where i.code='UI-LINK'`)).rows;
    expect(runs).toEqual([{ task_id: task.id, mode: 'owner_manual' }]);
    expect((await h.db.query(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).rows[0].n).toBe(tasksBefore);
    expect(errors).toEqual([]);
    await ctx.close();
  }, 120_000);

  it('public questionnaire autosaves and submits without an account', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 820, height: 1180 } });
    const page = await ctx.newPage();
    const resp = await page.goto(`${ORIGIN}/portal.html#/q/${qToken}`);
    expect(resp!.headers()['content-security-policy']).toMatch(/script-src 'self'/);
    await shown(page.getByRole('heading', { name: 'Business questionnaire' }));
    await axe(page, 'questionnaire');
    const inputs = page.locator('form input:not([type=file]), form textarea, form select');
    const n = await inputs.count();
    for (let i = 0; i < n; i++) {
      const el = inputs.nth(i);
      const tag = await el.evaluate((e: { tagName: string }) => e.tagName);
      if (tag === 'SELECT') await el.selectOption({ index: 1 });
      else await el.fill((await el.getAttribute('type')) === 'number' ? '5' : 'answer');
    }
    await shown(page.getByText(/last saved/));
    await page.getByRole('button', { name: 'Submit answers' }).click();
    await shown(page.getByText('Thank you — your answers are in.'));
    await ctx.close();
  }, 60_000);

  it('Partner Login: the owner sets a private password, then signs in by username and reaches all six sections (phone)', async () => {
    const { claimUrl } = await bootstrapOwner(h.db, ORIGIN, 'mbm-ui-owner', 'Made by Marq UI', 'zebra@ui.test', 24, 'fluffyzebra');
    const password = `Pw-${randomUUID()}`; // generated per run, never a fixed value
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(claimUrl);
    await shown(page.getByRole('heading', { name: 'Set up your account' }));
    await shown(page.getByText('fluffyzebra'));
    await axe(page, 'account setup (phone)');
    await page.getByLabel(/^Email address/).fill('zebra@ui.test');
    await page.getByLabel(/^New password/).fill(password);
    await page.getByLabel('Confirm new password').fill(password);
    const enroll = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/mfa/enroll'));
    await page.getByRole('button', { name: 'Create account' }).click();
    const factorId = (await (await enroll).json()).factorId as string;
    await shown(page.getByText(/Setup key/));
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await shown(page.getByRole('heading', { name: 'Overview', level: 1 }));
    // All six sections through the phone "More" sheet, with the active one marked.
    for (const [name, path] of [['Outreach', 'outreach'], ['Onboarding', 'onboarding'], ['Projects', 'projects'], ['Team', 'team'], ['Analytics', 'analytics'], ['Overview', 'overview']]) {
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name }).click();
      await page.waitForURL(`${ORIGIN}/app/${path}`);
      await shown(page.getByRole('heading', { name, level: 1 }));
      await page.getByRole('button', { name: 'More' }).click();
      expect(await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name }).getAttribute('aria-current')).toBe('page');
      await page.getByRole('button', { name: 'More' }).click();
    }
    // A reload keeps the session.
    await page.reload();
    await shown(page.getByRole('heading', { name: 'Overview', level: 1 }));
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'partner-owner-phone.png'), fullPage: true }).catch(() => {});
    // Sign out ends it: /app now sends you to /login.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(`${ORIGIN}/login`);
    await page.goto(`${ORIGIN}/app/team`);
    await page.waitForURL(`${ORIGIN}/login?next=%2Fapp%2Fteam`);
    await shown(page.getByRole('heading', { name: 'Partner Login' }));
    await axe(page, 'login (phone)');
    // Wrong password is refused; the right one plus a code lands on the requested page.
    await page.getByLabel('Username or email').fill('fluffyzebra');
    await page.getByLabel('Password').fill(`wrong-${randomUUID()}`);
    await page.getByRole('button', { name: 'Continue' }).click();
    await shown(page.getByText('Username, email or password is incorrect.'));
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.waitForURL(`${ORIGIN}/app/team`);
    await shown(page.getByRole('heading', { name: 'Team', level: 1 }));
    await page.goto(`${ORIGIN}/login`);
    await page.waitForURL(`${ORIGIN}/app/overview`);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(`${ORIGIN}/login`);
    // Forgotten password: request a link, then set a new password on /reset-password.
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Username or email').fill('fluffyzebra');
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await shown(page.getByText('If that account exists, a reset link is on its way'));
    const recovery = h.idp.recoveries.find((r) => r.email === 'zebra@ui.test')!.accessToken!;
    await page.goto(`${ORIGIN}/reset-password#access_token=${recovery}&type=recovery`);
    await shown(page.getByRole('heading', { name: 'Choose a new password' }));
    expect(page.url()).toBe(`${ORIGIN}/reset-password`); // token removed from the address bar
    await axe(page, 'reset password (phone)');
    const next = `Pw-${randomUUID()}`;
    await page.getByLabel(/^New password/).fill(next);
    await page.getByLabel('Confirm new password').fill(next);
    await page.getByLabel(/^Authenticator code/).fill(fixtureTotp(factorId));
    await page.getByRole('button', { name: 'Save new password' }).click();
    await shown(page.getByText('Your password was changed and every existing session was signed out.'));
    await ctx.close();
  }, 90_000);

  it('public site footer: "Partner Login" opens the ops sign-in page at every viewport', async () => {
    // Build the marketing site twice: once with the ops sign-in URL configured
    // (as Cloudflare/Docker builds will be) and once without (the honest
    // fallback page). Served by the site's own static handler.
    const { build } = await import('vite');
    const buildSite = async (url: string) => {
      const outDir = mkdtempSync(join(tmpdir(), 'site-'));
      if (url) process.env.VITE_PARTNER_LOGIN_URL = url;
      try {
        await build({ configFile: join(process.cwd(), 'vite.config.ts'), logLevel: 'silent', build: { outDir, emptyOutDir: true } });
      } finally {
        delete process.env.VITE_PARTNER_LOGIN_URL;
      }
      return outDir;
    };
    const serve = async (dir: string, port: number) => {
      const st = await createStaticHandler(dir);
      const srv: Server = createServer((req, res) => void st.handle(req, res));
      await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
      return srv;
    };
    const configured = await serve(await buildSite(`${ORIGIN}/login`), 3198);
    const fallback = await serve(await buildSite(''), 3199);
    try {
      for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
        const page = await ctx.newPage();
        for (const route of ['/', '/#/contact']) {
          await page.goto(`http://localhost:3198${route}`);
          const link = page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true });
          await link.scrollIntoViewIfNeeded();
          expect(await link.isVisible(), `${route} ${vp.name}`).toBe(true);
          expect(await link.getAttribute('href')).toBe(`${ORIGIN}/login`);
          const box = await link.boundingBox();
          expect(box!.height, 'tap target').toBeGreaterThanOrEqual(vp.name === 'desktop' ? 10 : 16);
          await page.screenshot({ path: join(process.cwd(), 'test-results', `site-footer-${vp.name}-${route === '/' ? 'home' : 'inner'}.png`) }).catch(() => {});
        }
        // The existing footer links are all still there.
        for (const name of ['Work', 'Services', 'About', 'How it works', 'Contact']) {
          expect(await page.getByRole('contentinfo').getByRole('link', { name, exact: true }).count(), name).toBe(1);
        }
        await page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true }).click();
        await page.waitForURL(`${ORIGIN}/login`);
        await shown(page.getByRole('heading', { name: 'Partner Login' }));
        await shown(page.getByLabel('Username or email'));
        await ctx.close();
      }
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await page.goto('http://localhost:3199/');
      const link = page.getByRole('contentinfo').getByRole('link', { name: 'Partner Login', exact: true });
      expect(await link.getAttribute('href')).toBe('#/partner-login');
      await link.click();
      await shown(page.getByRole('heading', { name: 'Partner sign-in isn’t connected on this site yet.' }));
      await ctx.close();
    } finally {
      configured.close();
      fallback.close();
    }
  }, 180_000);
});
