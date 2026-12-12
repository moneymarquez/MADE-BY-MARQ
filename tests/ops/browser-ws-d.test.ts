import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// WS-D Design Studio in a real browser on real API data: the global Design
// dashboard (documents across clients, real counts), the client Design
// page with the editor (preview at mobile / tablet / desktop in a
// sandboxed srcdoc iframe, edit-mode switch, keyboard and click selection,
// inspector edits, undo / redo, save version, feedback and revision queue,
// history restore-as-new, compare) and owner/manager approval. axe on each
// app screen (the mockup inside the sandboxed iframe is the client's
// design, not app UI, so axe does not descend into it), no sideways
// scroll, phone 390x844 and desktop 1280x800. One context keeps the app's
// real CSP to prove the srcdoc preview renders under it. Skips without a
// built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3214;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-d');

function png(rgb: [number, number, number], size = 8): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

(ready ? describe : describe.skip)('WS-D Design Studio in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let projectId: string;
  const docs: Record<string, string> = {};

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsd-ui.test', 'owner');
    manager = await h.user('manager@wsd-ui.test', 'manager');
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Harbor Dental', contactName: 'Jo Park', contactEmail: 'jo@harbor.example', origin: 'scratch' }));
    const prof = ok(await manager.get(`/api/onboarding/profiles/${p.engagementId}`));
    const versionId = prof.questionnaire.published.find((x: any) => x.key === 'client-onboarding').id;
    const entry = ok(await manager.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-entries`, { versionId }));
    const logo = ok(await manager.post(`/api/questionnaire-entries/${entry.id}/files`, { questionKey: 'logo', filename: 'harbor-logo.png', mime: 'image/png', base64: png([15, 118, 110]).toString('base64') }));
    const photo = ok(await manager.post(`/api/questionnaire-entries/${entry.id}/files`, { questionKey: 'photos', filename: 'front-desk.png', mime: 'image/png', base64: png([210, 140, 60]).toString('base64') }));
    ok(await manager.post(`/api/questionnaire-entries/${entry.id}/submit`, { answers: {
      bizName: 'Harbor Dental', bizType: 'Family dentist', location: 'Fresno, CA', hours: 'Mon–Fri 8am–5pm', whyPick: 'Gentle care and no surprise bills.', different: 'Evening appointments for working families.',
      brandColors: '#0f766e, #f0fdfa', logo: logo.id, photos: photo.id,
    } }));
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, p.clientId, p.engagementId, owner.membershipId])).rows[0].id;
    docs.site = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: p.engagementId, kind: 'website', template: 'classic' })).id;
    docs.social = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: p.engagementId, kind: 'social', template: 'grid-bold' })).id;
    // A second client, so the global dashboard spans clients.
    const p2 = ok(await manager.post('/api/onboarding/profiles', { businessName: 'Summit Roofing', origin: 'scratch' }));
    docs.blank = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: p2.engagementId, kind: 'logo', template: 'wordmark' })).id;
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
      const r = await g.axe.run(g.document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'], iframes: false });
      return r.violations.map((v: any) => ({ id: v.id, impact: v.impact, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const contexts = new Map<string, any>();
  async function open(email: string, next: string, viewport: { width: number; height: number }, bypassCSP = true) {
    const k = `${email}:${bypassCSP}`;
    let ctx = contexts.get(k);
    if (!ctx) {
      ctx = await browser.newContext({ bypassCSP, viewport });
      const page = await ctx.newPage();
      await signIn(page, email, '/app/studio');
      // Kept only once signed in, so one failed sign-in can't break the next test.
      contexts.set(k, ctx);
      await page.goto(`${ORIGIN}${next}`);
      return page;
    }
    const page = await ctx.newPage();
    await page.setViewportSize(viewport);
    await page.goto(`${ORIGIN}${next}`);
    return page;
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const preview = (page: any) => page.frameLocator('iframe[title$="preview, desktop"], iframe[title$="preview, mobile"], iframe[title$="preview, tablet"]');

  it('the preview renders under the app’s real CSP (srcdoc, sandboxed, no scripts)', async () => {
    const page = await open('manager@wsd-ui.test', `/app/studio/project/${projectId}/design?design=${docs.site}`, { width: 1280, height: 800 }, false);
    const errors: string[] = [];
    page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.getByRole('heading', { name: /Website mockup: Harbor Dental/ }).waitFor();
    await preview(page).getByRole('heading', { name: 'Harbor Dental', level: 1 }).waitFor();
    const attrs = await page.locator('iframe[title$="preview, desktop"]').evaluate((f: any) => ({ sandbox: f.getAttribute('sandbox'), srcdoc: f.getAttribute('srcdoc') as string }));
    expect(attrs.sandbox).toBe('allow-same-origin');
    expect(attrs.srcdoc).not.toMatch(/<script/i);
    expect(attrs.srcdoc).toContain(`default-src 'none'`);
    // The client's uploaded photo is inlined as a data: image and actually decodes.
    const img = preview(page).locator('img').first();
    await img.waitFor();
    expect(await img.evaluate((i: any) => i.complete && i.naturalWidth > 0)).toBe(true);
    expect(errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
    await page.close();
  }, 90_000);

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`global Design dashboard lists real documents across clients (${label})`, async () => {
      const page = await open('owner@wsd-ui.test', '/app/studio/design', viewport);
      const sec = page.getByRole('region', { name: 'Design documents' });
      await sec.getByText(/3 designs across your clients/).waitFor();
      await sec.getByRole('link', { name: /Website mockup: Harbor Dental/ }).waitFor();
      await sec.getByRole('link', { name: /Logo and brand kit: Summit Roofing/ }).waitFor();
      await sec.getByRole('button', { name: 'In review' }).click();
      await sec.getByText('No designs match this filter.').waitFor();
      await sec.getByRole('button', { name: 'All' }).click();
      await sec.getByText('New mockup').click();
      await sec.getByLabel('Client').waitFor();
      await noSideways(page);
      await axe(page, `design dashboard ${label}`);
      await page.screenshot({ path: join(SHOTS, `dashboard-${label}.png`), fullPage: true });
      await page.close();
    }, 90_000);

    it(`editor: devices, edit mode, keyboard and click selection, edits, undo / redo (${label})`, async () => {
      const page = await open('owner@wsd-ui.test', `/app/studio/project/${projectId}/design?design=${docs.site}`, viewport);
      await page.getByRole('heading', { name: /Website mockup: Harbor Dental/ }).waitFor();
      await preview(page).getByText('Family dentist in Fresno, CA').waitFor();
      // Three preview widths.
      for (const [name, w] of [['Mobile 375', 375], ['Tablet 768', 768], ['Desktop 1280', 1280]] as const) {
        await page.getByRole('button', { name }).click();
        expect(await page.locator('.dz-stage iframe').evaluate((f: any) => f.style.width)).toBe(`${w}px`);
      }
      await noSideways(page);
      // Edit mode switch by keyboard.
      const sw = page.getByRole('switch', { name: 'Edit mode' });
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      await sw.focus();
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('false');
      await page.keyboard.press('Space');
      expect(await sw.getAttribute('aria-checked')).toBe('true');
      // Keyboard selection from the structure list.
      const node = page.getByRole('button', { name: 'Headline: Harbor Dental', exact: true });
      await node.focus();
      await page.keyboard.press('Enter');
      expect(await node.getAttribute('aria-pressed')).toBe('true');
      await preview(page).locator('[data-el="hero-title"][data-selected]').waitFor();
      const text = page.getByLabel('Headline text');
      await text.fill('Harbor Dental of Fresno');
      await preview(page).getByRole('heading', { name: 'Harbor Dental of Fresno' }).waitFor();
      await page.getByLabel('Text color code').fill('#123456');
      await page.getByRole('spinbutton', { name: 'Size (px)' }).fill('44');
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.getByRole('button', { name: 'Undo' }).click();
      await preview(page).getByRole('heading', { name: 'Harbor Dental', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Redo' }).click();
      await preview(page).getByRole('heading', { name: 'Harbor Dental of Fresno' }).waitFor();
      // Click selection inside the preview.
      await preview(page).getByRole('link', { name: 'Get in touch' }).click();
      await page.getByRole('heading', { name: 'Button: Get in touch' }).waitFor();
      expect(page.url()).toContain(`?design=${docs.site}`); // the mockup link did not navigate
      await page.getByText('Unsaved changes', { exact: false }).waitFor();
      await noSideways(page);
      await axe(page, `editor ${label}`);
      await page.screenshot({ path: join(SHOTS, `editor-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }

  it('save, feedback on an element, revision queue, history restore, compare and approval (1280)', async () => {
    const viewport = { width: 1280, height: 800 };
    const page = await open('owner@wsd-ui.test', `/app/studio/project/${projectId}/design?design=${docs.site}`, viewport);
    await page.getByRole('heading', { name: /Website mockup: Harbor Dental/ }).waitFor();
    await page.getByRole('button', { name: 'Headline: Harbor Dental', exact: true }).click();
    await page.getByLabel('Headline text').fill('Harbor Dental, Fresno');
    await page.getByRole('button', { name: 'Save version' }).click();
    await page.getByLabel('What changed? (optional)').fill('Headline copy');
    await page.getByRole('dialog').getByRole('button', { name: 'Save version' }).click();
    await page.getByText('Saved version 2.').waitFor();
    await page.getByText('Version 2', { exact: false }).first().waitFor();
    // Feedback on the selected element, assigned, then resolved.
    await page.getByRole('button', { name: /^Feedback/ }).click();
    await page.getByLabel('Feedback', { exact: true }).fill('Headline should be shorter on mobile.');
    await page.getByLabel('Assign to').selectOption({ label: 'manager (manager)' });
    await page.getByRole('button', { name: 'Add to revision queue' }).click();
    await page.getByText('Feedback added to the revision queue.').waitFor();
    await page.getByRole('list', { name: 'Open revisions' }).getByText('Headline should be shorter on mobile.').waitFor();
    await preview(page).locator('[data-el="hero-title"][data-feedback]').waitFor();
    await axe(page, 'feedback panel');
    // Submit; approval is blocked while the revision is open.
    await page.getByRole('button', { name: 'Submit for internal review' }).click();
    await page.getByText('Submitted for internal review.').waitFor();
    await page.getByText('1 open revision must be resolved before approval.', { exact: false }).waitFor();
    expect(await page.getByRole('button', { name: 'Approve as ready for the client' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Resolve', exact: true }).click();
    await page.getByRole('dialog').getByLabel('What was done? (optional)').fill('Shortened.');
    await page.getByRole('dialog').getByRole('button', { name: 'Resolve' }).click();
    await page.getByText('Resolved.').waitFor();
    await page.getByRole('button', { name: 'Approve as ready for the client' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await page.getByText('Approved: ready to send to the client. Nothing was sent.').waitFor();
    await page.getByText(/Approved version 2 by owner/).waitFor();
    await axe(page, 'approved');
    // History: restore version 1 as a new version (returns to draft).
    await page.getByRole('button', { name: 'History' }).click();
    const v1 = page.locator('li').filter({ hasText: /^Version 1/ });
    await v1.getByRole('button', { name: 'Restore as new version' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Restore as new version' }).click();
    await page.getByText('Restored as version 3.').waitFor();
    await page.getByText('Version 3 (current)').waitFor();
    await preview(page).getByRole('heading', { name: 'Harbor Dental', exact: true }).waitFor();
    // Compare version 2 with a reference image (the client's upload), side by side.
    await page.locator('li').filter({ hasText: /^Version 2/ }).getByRole('button', { name: 'Compare with working copy' }).click();
    await page.getByLabel('Right').selectOption({ label: 'Reference: harbor-logo.png' });
    await page.frameLocator('iframe[title="Compare: Version 2"]').getByRole('heading', { name: 'Harbor Dental, Fresno' }).waitFor();
    await page.frameLocator('iframe[title="Compare: Reference: harbor-logo.png"]').locator('img').waitFor();
    await noSideways(page);
    await axe(page, 'compare');
    await page.screenshot({ path: join(SHOTS, 'compare-1280.png'), fullPage: true });
    await page.close();
    const audits = (await h.db.query(`select action from ops.audit_events where subject_id=$1 and outcome='succeeded' order by occurred_at`, [docs.site])).rows.map((r: any) => r.action);
    expect(audits).toEqual(expect.arrayContaining(['design.save', 'design.submit_review', 'design.approve', 'design.restore']));
    expect(Number((await h.db.query(`select count(*) n from ops.agent_runs`)).rows[0].n)).toBe(0);
  }, 180_000);

  it('layered social document: frames and layers select and edit (390)', async () => {
    const page = await open('owner@wsd-ui.test', `/app/studio/design?design=${docs.social}`, { width: 390, height: 844 });
    await page.getByRole('heading', { name: /Social profile and posts: Harbor Dental/ }).waitFor();
    await preview(page).locator('svg[aria-label="Post 1"]').waitFor();
    await page.getByRole('button', { name: 'Heading (text)' }).first().click();
    await page.getByRole('heading', { name: 'Layer: Heading' }).waitFor();
    await page.getByLabel('Text', { exact: true }).fill('Now booking evenings');
    await preview(page).locator('tspan', { hasText: 'Now booking' }).first().waitFor();
    const vis = page.getByRole('switch', { name: 'Visible' });
    await vis.focus();
    await page.keyboard.press('Space');
    expect(await vis.getAttribute('aria-checked')).toBe('false');
    await noSideways(page);
    await axe(page, 'social editor 390');
    await page.screenshot({ path: join(SHOTS, 'social-390.png'), fullPage: true });
    await page.close();
  }, 90_000);
});
