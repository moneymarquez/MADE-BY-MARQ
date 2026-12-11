import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';
import { passPractical } from './practical-fixture';

// Run 2 workstream J in a real browser on real API data: rejecting an
// agent's draft in the AI workspace asks why (the reason becomes an Academy
// lesson) and rejects the agent run with it. axe (wcag2a/aa/21aa) and no
// sideways scroll at 1280x800. Fixture model only.
// Skips without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3221;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-j');

(ready ? describe : describe.skip)('ws-j in a browser: workspace review decides the agent run', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let runId: string;
  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '1', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@ws-j-ui.test', 'owner');
    manager = await h.user('manager@ws-j-ui.test', 'manager');
    const clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Harbor Bakery','harbor bakery') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    const sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where v.organization_id=$1 and f.role_key='orchestrator'`, [h.orgId])).rows[0].id;
    await owner.stepUp();
    const agentId = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Drafting Agent', budgetMinor: 50000 })).id;
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    await passPractical(h, owner, manager, agentId);
    ok(await manager.post(`/api/agents/${agentId}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id }));
    await owner.stepUp();
    const ap = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === 'capability');
    ok(await owner.post(`/api/approvals/${ap.id}/decide`, { approve: true, subjectHash: ap.subject_hash }));
    ok(await owner.post(`/api/agents/${agentId}/projects`, { projectId, assign: true }));
    const taskId = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, created_by, assignee_kind, assignee_id) values ($1,$2,$3,'Homepage copy','Synthetic brief','manual',$4,'agent',$5) returning id`,
      [h.orgId, clientId, projectId, owner.membershipId, agentId])).rows[0].id;
    const thread = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [agentId], idempotencyKey: 'ws-j-ui-thread-01' }));
    const d = ok(await owner.post(`/api/ai/threads/${thread.id}/delegate`, { agentId, taskId, idempotencyKey: 'ws-j-ui-delegate-01' }));
    expect(d.status).toBe('proposed');
    runId = d.runId;
    browser = await pw!.chromium.launch();
  }, 180_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }

  it('reject in the AI workspace asks why, then the run is rejected with that reason', async () => {
    const page = await (await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/home')}`);
    await page.getByLabel('Email').fill('owner@ws-j-ui.test');
    await page.getByLabel('Password').fill('pw-owner@ws-j-ui.test');
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.waitForURL(`${ORIGIN}/app/home`);
    await page.getByRole('button', { name: 'AI workspace' }).click();
    const sheet = page.locator('dialog.ai-sheet[open]');
    await sheet.getByRole('button', { name: /Drafting Agent/ }).first().click();
    await sheet.getByText('Draft ready for review', { exact: false }).waitFor();
    await sheet.getByRole('button', { name: 'Reject', exact: true }).click();
    const ask = page.getByRole('dialog', { name: 'Reject this draft?' });
    await ask.waitFor();
    await axe(page, 'reject dialog');
    await ask.getByLabel('Why reject it').fill('Too long for a bakery homepage.');
    await ask.getByRole('button', { name: 'Reject draft' }).click();
    await sheet.getByText('Rejected. The run is rejected and the reason is a lesson candidate in the Academy.').waitFor();
    await sheet.getByText('Review: Rejected: Too long for a bakery homepage.').waitFor();
    expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
    await axe(page, 'workspace after review');
    await page.screenshot({ path: join(SHOTS, 'workspace-reject-1280.png') });
    const run = (await h.db.query(`select stage, review_reason from ops.agent_runs where id=$1`, [runId])).rows[0];
    expect(run).toEqual({ stage: 'rejected', review_reason: 'Too long for a bakery homepage.' });
    expect((await h.db.query(`select count(*)::int n from ops.academy_knowledge where source_run_id=$1 and status='candidate'`, [runId])).rows[0].n).toBe(1);
    await page.close();
  }, 90_000);
});
