import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';
import { passPractical } from './practical-fixture';

// Run 2 workstream A in a real browser on real API data: Team → AI
// workforce (runs with lifecycle and review, budgets, assignment switches)
// and Team → Academy (knowledge library, evaluations and regression,
// revocations, training performance). axe (wcag2a/aa/21aa), no sideways
// scroll and keyboard use at 390x844 and 1280x800. Fixture model only.
// Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3211;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-a');

(ready ? describe : describe.skip)('ws-a in a browser: agent runs, budgets, Academy loop', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let agentId: string;
  let projectId: string;
  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '1', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@ws-a-ui.test', 'owner');
    manager = await h.user('manager@ws-a-ui.test', 'manager');
    const clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Harbor Bakery','harbor bakery') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    const sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where v.organization_id=$1 and f.role_key='orchestrator'`, [h.orgId])).rows[0].id;
    await owner.stepUp();
    agentId = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Drafting Agent', budgetMinor: 50000 })).id;
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    await passPractical(h, owner, manager, agentId);
    ok(await manager.post(`/api/agents/${agentId}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id }));
    await owner.stepUp();
    const ap = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === 'capability');
    ok(await owner.post(`/api/approvals/${ap.id}/decide`, { approve: true, subjectHash: ap.subject_hash }));
    ok(await owner.post(`/api/agents/${agentId}/projects`, { projectId, assign: true }));
    const task = async (title: string) => (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, created_by, assignee_kind, assignee_id) values ($1,$2,$3,$4,'Synthetic brief','manual',$5,'agent',$6) returning id`,
      [h.orgId, clientId, projectId, title, owner.membershipId, agentId])).rows[0].id as string;
    // Runs: two awaiting review (one per viewport), one rejected (lesson candidate), one refused by a task cap.
    for (const t of ['Homepage copy', 'Menu page copy', 'About page copy']) ok(await manager.post('/api/agent-runs', { agentId, taskId: await task(t), idempotencyKey: `ui-run-${t.replace(/\W/g, '')}` }));
    const runs = ok(await manager.get('/api/agent-runs')).runs;
    const about = runs.find((r: any) => r.task_title === 'About page copy');
    ok(await manager.post(`/api/agent-runs/${about.id}/review`, { decision: 'rejected', reason: 'Too long for a bakery site.' }));
    const capped = await task('Gallery captions');
    await owner.stepUp();
    ok(await owner.put('/api/agent-budgets', { scope: 'task', id: capped, capMinor: 10, expectedVersion: 0 }));
    ok(await manager.post('/api/agent-runs', { agentId, taskId: capped, idempotencyKey: 'ui-run-capped' }));
    ok(await manager.post(`/api/academy/sops/${sopId}/controlled-evaluation`, { capability: 'draft_task_output' }));
    // A takeover lesson waiting for review.
    const tk = (await h.db.query(`insert into ops.job_takeovers (organization_id, client_id, project_id, task_id, taken_by, reason, snapshot) values ($1,$2,$3,$4,$5,'Owner rewrote the tone','{}') returning id`,
      [h.orgId, clientId, projectId, capped, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.studio_lessons (organization_id, scope, client_id, takeover_id, task_id, body, created_by) values ($1,'client',$2,$3,$4,'Harbor Bakery prefers short, warm sentences.',$5)`,
      [h.orgId, clientId, tk, capped, owner.membershipId]);
    browser = await pw!.chromium.launch();
  }, 180_000);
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

  for (const [label, viewport, taskTitle] of [['390', { width: 390, height: 844 }, 'Homepage copy'], ['1280', { width: 1280, height: 800 }, 'Menu page copy']] as const) {
    it(`AI workforce: runs, review by keyboard, budgets, assignment switch (${label})`, async () => {
      const page = await open('manager@ws-a-ui.test', '/app/team/ai', viewport);
      const runs = page.getByRole('region', { name: 'Agent runs' });
      await runs.getByText('Gallery captions').waitFor();
      await runs.locator('.tm-pill', { hasText: 'Awaiting review' }).first().waitFor();
      await runs.locator('.tm-pill', { hasText: 'Refused' }).first().waitFor();
      const budgets = page.getByRole('region', { name: 'Budgets' });
      await budgets.getByText('of $0.10', { exact: false }).first().waitFor();
      await noSideways(page);
      await axe(page, `ai workforce ${label}`);
      // Keyboard: open the run, accept the draft.
      const row = runs.getByRole('button', { name: new RegExp(`^${taskTitle}`) });
      await row.focus();
      await page.keyboard.press('Enter');
      expect(await row.getAttribute('aria-expanded')).toBe('true');
      await runs.getByText('Evidence').first().waitFor();
      const accept = runs.getByRole('button', { name: 'Accept draft' });
      await accept.focus();
      await page.keyboard.press('Enter');
      await page.getByText('Accepted. The draft is now the task’s evidence.').waitFor();
      await axe(page, `ai workforce after review ${label}`);
      // Assignment switch by keyboard: pause, then resume.
      const sw = page.getByRole('switch', { name: /Drafting Agent on Harbor launch/ });
      await sw.focus();
      await page.keyboard.press('Space');
      await page.getByText('Paused on this project.').waitFor();
      await page.locator('[role="switch"][aria-checked="false"]', { hasText: '' }).first().waitFor();
      await page.getByRole('switch', { name: /Drafting Agent on Harbor launch/ }).focus();
      await page.keyboard.press('Space');
      await page.getByText('Resumed.').waitFor();
      await noSideways(page);
      await page.screenshot({ path: join(SHOTS, `ai-workforce-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`Academy: knowledge library, evaluations, revocation rule, training performance (${label})`, async () => {
      const page = await open('owner@ws-a-ui.test', '/app/team/academy', viewport);
      const know = page.getByRole('region', { name: 'Knowledge library' });
      await know.getByText('Too long for a bakery site.', { exact: false }).waitFor();
      const loop = page.getByRole('region', { name: 'Evaluations, regression and rollback' });
      await loop.getByText('score 1.00', { exact: false }).first().waitFor();
      await loop.getByText('No capability has been revoked.').waitFor();
      const perf = page.getByRole('region', { name: 'Training performance' });
      await perf.getByText('Reviewed drafts per agent').waitFor();
      await noSideways(page);
      await axe(page, `academy ${label}`);
      if (label === '390') {
        // Keyboard: approve the takeover lesson into the library.
        const approve = know.getByRole('button', { name: 'Approve' }).first();
        await approve.focus();
        await page.keyboard.press('Enter');
        await page.getByText('Added to the library.').waitFor();
        await know.getByText('From an owner takeover', { exact: false }).waitFor();
        await axe(page, `academy after approve ${label}`);
      }
      await page.screenshot({ path: join(SHOTS, `academy-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }
});
