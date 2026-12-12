import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, key, TEST_DB, type Harness, type Session } from './harness';

// Run 2 WS-L screens in a real browser on real API data: the Design Studio
// image upload (labelled file input, a renamed non-image refused with the
// server's message, a real image uploaded and chosen as an image source,
// shown in the preview) and the Backend Studio "Client development" panel
// (empty state with the not-connected message, recording a repository as a
// manager, a populated view for staff with no record button). axe
// (wcag2a/aa/21aa), no sideways scroll, 390x844 and 1280x800. Skips without
// a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3222;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = join(process.cwd(), 'test-results', 'ws-l');

function png(rgb: [number, number, number], size = 8): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

(ready ? describe : describe.skip)('WS-L Studio gaps in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let projectId: string;
  let emptyProjectId: string;
  let docId: string;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const project = async (name: string) => {
    const lead = ok(await manager.post('/api/leads', { businessName: name, contactName: 'Jo Park', contactEmail: `jo@${name.replace(/\W/g, '').toLowerCase()}-ui.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [h.orgId, conv.clientId, conv.engagementId, `${name} launch`, owner.membershipId])).rows[0].id as string;
    return { pid, clientId: conv.clientId as string, engagementId: conv.engagementId as string };
  };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@wsl-ui.test', 'owner');
    manager = await h.user('manager@wsl-ui.test', 'manager');
    staff = await h.user('staff@wsl-ui.test', 'staff');
    const p = await project('Harbor Dental');
    projectId = p.pid;
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, p.clientId, staff.membershipId, owner.membershipId]);
    docId = ok(await manager.post('/api/studio-tools/design/documents', { engagementId: p.engagementId, kind: 'website', template: 'blank' })).id;
    const d = ok(await manager.get(`/api/studio-tools/design/documents/${docId}`));
    d.doc.pages[0].sections.at(-1).elements.push({ id: 'shopfront', type: 'image', src: '', alt: 'Shop front', style: {} });
    ok(await manager.post(`/api/studio-tools/design/documents/${docId}/versions`, { expectedVersion: 1, doc: d.doc }));
    emptyProjectId = (await project('Summit Roofing')).pid;
    // Populated records for the Harbor project: a deliverable and an agent run.
    const art = (await h.db.query(`insert into ops.artifacts (organization_id, client_id, project_id, title, kind) values ($1,$2,$3,'Booking page build notes','deliverable') returning id`, [h.orgId, p.clientId, projectId])).rows[0].id;
    await h.db.query(`insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, status, storage_key, content_hash, byte_size, mime_type, created_by, created_by_kind) values ($1,$2,$3,1,'in_review','k','h',2048,'text/markdown',$4,'user')`, [h.orgId, p.clientId, art, manager.membershipId]);
    const agent = (await h.db.query(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
       select $1, f.id, 'Backend builder', 'active', 'fixture', 1000, $2 from ops.role_folders f where f.organization_id=$1 order by f.role_key limit 1 returning id`, [h.orgId, owner.membershipId])).rows[0].id;
    await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, capability, model, prompt_version, status, stage, cost_minor, started_at, finished_at, idempotency_key)
       values ($1,$2,$3,'draft_task_output','fixture','v1','proposed','awaiting_review',40, now() - interval '2 seconds', now(), $4)`, [h.orgId, agent, projectId, key()]);
    ok(await manager.put(`/api/studio-tools/backend/projects/${projectId}/repository`, { url: 'https://github.com/harbor/site' }));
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
  async function open(email: string, next: string, viewport: { width: number; height: number }) {
    let ctx = contexts.get(email);
    if (!ctx) {
      ctx = await browser.newContext({ bypassCSP: true, viewport });
      const page = await ctx.newPage();
      await page.setViewportSize(viewport);
      await signIn(page, email, '/app/studio');
      // Kept only once signed in, so one failed sign-in can't break the next test.
      contexts.set(email, ctx);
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

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`design editor: upload an image (renamed file refused), choose it as an image source (${label})`, async () => {
      const page = await open('owner@wsl-ui.test', `/app/studio/project/${projectId}/design?design=${docId}`, viewport);
      await page.getByRole('heading', { name: /Website mockup: Harbor Dental/ }).waitFor();
      const input = page.getByLabel('Upload an image');
      // A text file renamed to .png: the browser says image/png; the server reads the content and refuses it.
      await input.setInputFiles({ name: `renamed-${label}.png`, mimeType: 'image/png', buffer: Buffer.from('this is plain text, not an image') });
      await page.getByRole('button', { name: 'Upload image' }).click();
      await page.getByRole('alert').filter({ hasText: 'The file’s content must match its type.' }).waitFor();
      // A real PNG uploads.
      await input.setInputFiles({ name: `shop-front-${label}.png`, mimeType: 'image/png', buffer: png([210, 140, 60]) });
      await page.getByLabel('Note (optional)').fill('Taken at the front desk');
      await page.getByRole('button', { name: 'Upload image' }).click();
      await page.getByRole('status').filter({ hasText: `shop-front-${label}.png uploaded` }).waitFor();
      await page.getByRole('link', { name: `Download shop-front-${label}.png` }).waitFor();
      // Choose it for the image element.
      const node = page.getByRole('button', { name: 'Image: Shop front', exact: true });
      await node.focus();
      await page.keyboard.press('Enter');
      const pick = page.getByLabel('Image (client and designer uploads)');
      const value = await pick.locator('option', { hasText: `shop-front-${label}.png (designer upload)` }).getAttribute('value');
      expect(value).toMatch(/^asset:[0-9a-f-]{36}$/);
      await pick.selectOption(value);
      await preview(page).locator('[data-el="shopfront"] img[src^="data:image/png;base64,"], img[data-el="shopfront"][src^="data:image/png;base64,"]').first().waitFor();
      await noSideways(page);
      await axe(page, `design upload ${label}`);
      await page.screenshot({ path: join(SHOTS, `design-upload-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);

    it(`backend client development: empty state, record a repository (manager) (${label})`, async () => {
      if (label === '1280') ok(await manager.put(`/api/studio-tools/backend/projects/${emptyProjectId}/repository`, { url: null }));
      const page = await open('manager@wsl-ui.test', `/app/studio/project/${emptyProjectId}/backend`, viewport);
      await page.getByRole('heading', { name: 'Client development' }).waitFor();
      await page.getByText('No repository connected — connect GitHub in Connectors (OT-CONN-01)').waitFor();
      await page.getByText('No files recorded for this project yet', { exact: false }).waitFor();
      await page.getByText('No agent has run on this project.', { exact: false }).waitFor();
      await noSideways(page);
      await axe(page, `client development empty ${label}`);
      await page.getByRole('button', { name: 'Record repository' }).click();
      const url = page.getByLabel('Repository address (https)');
      await url.fill('https://user:secret@github.com/summit/site');
      await page.getByRole('button', { name: 'Save repository' }).click();
      await page.getByRole('alert').filter({ hasText: 'public https:// address' }).waitFor();
      await url.fill('https://github.com/summit/site');
      await page.getByRole('button', { name: 'Save repository' }).click();
      await page.getByRole('link', { name: 'https://github.com/summit/site' }).waitFor();
      await noSideways(page);
      await axe(page, `client development recorded ${label}`);
      await page.close();
    }, 120_000);

    it(`backend client development: populated view for staff, no record button (${label})`, async () => {
      const page = await open('staff@wsl-ui.test', `/app/studio/project/${projectId}/backend`, viewport);
      await page.getByRole('heading', { name: 'Client development' }).waitFor();
      await page.getByRole('link', { name: 'https://github.com/harbor/site' }).waitFor();
      await page.getByText('Only the owner or a manager records the repository.').waitFor();
      expect(await page.getByRole('button', { name: 'Record repository' }).count()).toBe(0);
      await page.getByText('Booking page build notes').waitFor();
      await page.getByText('Backend builder: draft_task_output').waitFor();
      await page.getByText('1 recorded run', { exact: false }).waitFor();
      await page.getByText('Awaiting review', { exact: true }).first().waitFor();
      await noSideways(page);
      await axe(page, `client development populated ${label}`);
      await page.screenshot({ path: join(SHOTS, `client-development-${label}.png`), fullPage: true });
      await page.close();
    }, 120_000);
  }
});
