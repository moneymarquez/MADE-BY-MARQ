import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { SAMPLE_AUDIO } from '../../server/ops/transcription';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// Workstream C in a real browser: voice delegation inside the AI workspace.
// Phone (390x844): the panel is full screen; the consent dialog appears
// before the first recording; an uploaded WAV goes through the test
// transcription provider; the review screen assigns and delegates real
// tasks. Desktop (1280x800): the panel sits alongside the conversation
// list; the record button is used by keyboard with Chromium's fake
// microphone (MediaRecorder → WebM), aria-pressed and the live region
// follow it. axe on each screen, no sideways scroll.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3213;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(o?: any): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-c');

(ready ? describe : describe.skip)('voice delegation in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let dana: Session;
  let projectId: string;
  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@voice-ui.test', 'owner');
    dana = await h.user('dana@voice-ui.test', 'staff');
    const c = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, status) values ($1,'Brightside Wellness','brightside wellness','active') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, c])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Website development',$4) returning id`, [h.orgId, c, e, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, dana.membershipId, c, owner.membershipId]);
    await owner.stepUp();
    ok(await owner.put('/api/voice/policy', { enabled: true, defaultRetentionDays: 30, managersSeeAll: false, modelStructuring: false, expectedVersion: 0 }));
    browser = await pw!.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  }, 120_000);
  afterAll(async () => { for (const c of contexts) await c.close(); await browser?.close(); await h?.close(); });

  const contexts: any[] = [];
  async function page(viewport: { width: number; height: number }, allowMic = false) {
    // Service workers are blocked so page.route sees the document request.
    const ctx = await browser.newContext({ bypassCSP: true, viewport, serviceWorkers: 'block' });
    contexts.push(ctx);
    await ctx.grantPermissions(['microphone'], { origin: ORIGIN });
    const p = await ctx.newPage();
    if (allowMic) {
      // The app's Permissions-Policy header blocks the microphone today
      // (server/ops/app.ts: microphone=()). This simulates the one-token
      // change the lead must make (microphone=(self)) for this page only.
      await p.route(`${ORIGIN}/**`, async (route: any) => {
        if (route.request().resourceType() !== 'document') return route.continue();
        const resp = await route.fetch();
        await route.fulfill({ response: resp, headers: { ...resp.headers(), 'permissions-policy': 'camera=(), microphone=(self), geolocation=()' } });
      });
    }
    await p.goto(`${ORIGIN}/login?next=${encodeURIComponent('/app/home')}`);
    await p.getByLabel('Email').fill('owner@voice-ui.test');
    await p.getByLabel('Password').fill('pw-owner@voice-ui.test');
    const resp = p.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await p.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await p.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await p.getByRole('button', { name: 'Verify' }).click();
    await p.waitForURL(`${ORIGIN}/app/home`);
    return p;
  }
  async function axe(p: any, where: string) {
    await p.addScriptTag({ content: AXE });
    const res = await p.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const noSideways = async (p: any) => {
    expect(await p.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
    expect(await p.evaluate(() => { const el = (globalThis as any).document.querySelector('.vd-body'); return el ? el.scrollWidth - el.clientWidth : 0; })).toBeLessThanOrEqual(0);
  };
  async function openVoice(p: any) {
    await p.getByRole('button', { name: 'AI workspace' }).click();
    await p.getByRole('button', { name: /Voice delegation/ }).click();
    await p.getByRole('region', { name: 'Voice delegation' }).waitFor();
    const panel = p.locator('#vd-panel');
    await panel.getByRole('heading', { name: 'Record', exact: true }).waitFor();
    return panel;
  }

  it('phone: full-screen panel, consent before the first recording, upload, review and delegate (390)', async () => {
    const p = await page({ width: 390, height: 844 });
    const panel = await openVoice(p);
    const box = await panel.boundingBox();
    expect(box).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
    await panel.getByText('Test provider (no outside vendor is called)').waitFor();
    // With the app's current security headers the microphone is blocked, and the panel says so.
    await panel.getByText(/blocked by this app's security settings/).waitFor();
    expect(await panel.getByRole('button', { name: 'Start recording' }).count()).toBe(0);
    await panel.getByText(/^Using the rule-based structurer\./).waitFor();
    await noSideways(p);
    await axe(p, 'voice panel (390)');
    await p.screenshot({ path: join(SHOTS, 'voice-home-390.png') });

    await panel.locator('input[type=file]').setInputFiles({ name: 'note.wav', mimeType: 'audio/wav', buffer: SAMPLE_AUDIO() });
    await panel.getByText('note.wav is ready to send.').waitFor();
    await panel.getByRole('button', { name: 'Send for transcription' }).click();
    // Consent first: a dialog with the policy's retention days.
    const dialog = p.getByRole('dialog', { name: 'Consent to voice recording' });
    await dialog.waitFor();
    expect(await dialog.innerText()).toMatch(/stored privately for 30 days/);
    await axe(p, 'consent dialog (390)');
    await dialog.getByRole('button', { name: 'I agree' }).click();
    await panel.getByText('Consent saved. You can record now.').waitFor();
    await panel.getByRole('button', { name: 'Send for transcription' }).click();
    await p.getByRole('heading', { name: 'Review voice note' }).waitFor();
    await panel.getByText('Have Dana draft the homepage copy for Brightside Wellness by Friday.').waitFor();
    const items = panel.locator('.vd-item');
    await expect.poll(() => items.count()).toBe(2);
    expect(await items.nth(0).getByLabel('Title').inputValue()).toBe('Draft the homepage copy for Brightside Wellness');
    expect(await items.nth(0).getByLabel('Assign to').inputValue()).toBe(`membership:${dana.membershipId}`);
    expect(await items.nth(0).getByLabel('Project').inputValue()).toBe(projectId);
    // Nothing is delegated before the review is confirmed.
    expect((await h.db.query(`select count(*)::int n from ops.tasks`)).rows[0].n).toBe(0);
    // Edit the second item: assign it to the owner, then drop and keep it again.
    await items.nth(1).getByLabel('Assign to').selectOption(`membership:${owner.membershipId}`);
    await expect.poll(() => panel.locator('.vd-item').nth(1).getByLabel('Assign to').inputValue()).toBe(`membership:${owner.membershipId}`);
    await noSideways(p);
    await axe(p, 'review (390)');
    await p.screenshot({ path: join(SHOTS, 'voice-review-390.png'), fullPage: true });
    await panel.getByRole('button', { name: 'Delegate 2 tasks' }).click();
    await panel.getByText('Delegated: 2 tasks created.').waitFor();
    const tasks = (await h.db.query(`select title, assignee_id from ops.tasks where origin_ref like 'voice:%' order by title`)).rows;
    expect(tasks.map((t: any) => t.title)).toEqual(['Draft the homepage copy for Brightside Wellness', 'Review keywords for Brightside Wellness']);
    expect(tasks.map((t: any) => t.assignee_id)).toEqual([dana.membershipId, owner.membershipId]);
    await panel.getByText('Delegated. The tasks are in their projects.').waitFor();
    // Escape closes the panel and returns focus to its opener.
    await p.keyboard.press('Escape');
    await expect.poll(() => p.evaluate(() => (globalThis as any).document.activeElement?.textContent ?? '')).toMatch(/Voice delegation/);
    await p.close();
  }, 90_000);

  it('desktop: alongside the conversation list; the record button works by keyboard (1280)', async () => {
    const p = await page({ width: 1280, height: 800 }, true);
    const panel = await openVoice(p);
    const box = await panel.boundingBox();
    expect(box.width).toBeLessThan(640);
    expect(Math.round(box.x + box.width)).toBe(1280);
    const list = await p.locator('dialog.ai-sheet.wide[open] .ai-pane-list').boundingBox();
    expect(list.x + list.width).toBeLessThanOrEqual(box.x + 1); // the conversation list stays visible beside it
    const rec = panel.getByRole('button', { name: 'Start recording' });
    expect(await rec.getAttribute('aria-pressed')).toBe('false');
    await panel.getByText('Microphone: allowed.', { exact: false }).waitFor();
    await rec.focus();
    await p.keyboard.press('Enter');
    const stop = panel.getByRole('button', { name: 'Stop recording' });
    await stop.waitFor();
    expect(await stop.getAttribute('aria-pressed')).toBe('true');
    await panel.getByRole('status').filter({ hasText: 'Recording. Press the button again to stop.' }).waitFor();
    await p.waitForTimeout(1200);
    await stop.focus();
    await p.keyboard.press('Space');
    await panel.getByText('Recording stopped. Check it, then send it for transcription.').waitFor();
    expect(await panel.getByRole('button', { name: 'Start recording' }).getAttribute('aria-pressed')).toBe('false');
    await panel.getByLabel('Test transcript (test provider only)').fill('Have Dana call the printer tomorrow.');
    await axe(p, 'voice panel with a recording (1280)');
    await panel.getByRole('button', { name: 'Send for transcription' }).click();
    await p.getByRole('heading', { name: 'Review voice note' }).waitFor();
    await panel.getByText('(typed test transcript)', { exact: false }).waitFor();
    expect(await panel.locator('.vd-item').first().getByLabel('Title').inputValue()).toBe('Call the printer');
    const rows = (await h.db.query(`select mime_type, size_bytes from ops.voice_recordings order by created_at desc limit 1`)).rows[0];
    expect(rows.mime_type).toBe('audio/webm');
    expect(rows.size_bytes).toBeGreaterThan(100);
    await noSideways(p);
    await axe(p, 'review (1280)');
    await p.screenshot({ path: join(SHOTS, 'voice-review-1280.png') });
    // Back to the list: the owner's settings use switches.
    await panel.getByRole('button', { name: 'Back to voice notes' }).click();
    const sw = panel.getByRole('switch', { name: /^Voice recording/ });
    expect(await sw.getAttribute('aria-checked')).toBe('true');
    expect(await panel.getByRole('switch', { name: /^dana/ }).getAttribute('aria-checked')).toBe('false');
    await axe(p, 'voice settings (1280)');
    await p.screenshot({ path: join(SHOTS, 'voice-home-1280.png'), fullPage: true });
    await p.close();
  }, 90_000);
});
