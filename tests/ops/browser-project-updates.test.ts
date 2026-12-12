import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness } from './harness';

// Issue #63 in a real browser: the owner's "Client updates" card on the
// project page at phone and desktop widths. Write, preview the exact
// message (From, Reply-To, To, subject, body), edit (a new preview),
// send once, and see it in the history. A manager does not see the card.
// Fixture email provider: nothing leaves this process. Synthetic data.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3225;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'index.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.HOME_SHOTS ?? join(process.cwd(), 'test-results');
const STUDIO = 'MBM Studio <studio@mail.example>';

(ready ? describe : describe.skip)('Client updates card in a browser', () => {
  let h: Harness;
  let browser: any;
  let projectId: string;

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_EMAIL_FROM: 'MBM Team <team@mail.example>', OPS_EMAIL_STUDIO_FROM: STUDIO, OPS_EMAIL_STUDIO_REPLY_TO: 'studio-replies@mail.example',
      OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    const owner = await h.user('owner@pu-ui.test', 'owner');
    await h.user('manager@pu-ui.test', 'manager');
    const clientId = (await owner.post('/api/clients', { name: 'Synthetic Florist' })).body.id;
    const contact = (await h.db.query(`insert into ops.contacts (organization_id, client_id, full_name, email) values ($1,$2,'Fern Florist','fern@florist.example') returning id`, [h.orgId, clientId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage, primary_contact_id) values ($1,$2,1,'Build','execution',$3) returning id`, [h.orgId, clientId, contact])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Florist website',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  async function signIn(page: any, email: string, path: string) {
    await page.goto(`${ORIGIN}/login?next=${encodeURIComponent(path)}`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('pw-' + email);
    const resp = page.waitForResponse((r: { url(): string }) => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Continue' }).click();
    const factor = (await (await resp).json()).factors[0].id as string;
    await page.getByLabel('Authenticator code').fill(fixtureTotp(factor));
    await page.getByRole('button', { name: /^Verify/ }).click();
    await page.waitForURL(ORIGIN + path);
  }
  async function axe(page: any, where: string) {
    await page.addScriptTag({ content: AXE });
    const res = await page.evaluate(async () => {
      const g = globalThis as any;
      const r = await g.axe.run(g.document.querySelector('.pu'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] });
      return r.violations.map((v: any) => ({ id: v.id, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x: any) => x.target.join(' ')) }));
    });
    expect(res, `axe violations on ${where}`).toEqual([]);
  }
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const shown = (l: any) => l.first().waitFor({ state: 'visible', timeout: 8000 });

  for (const vp of [{ name: 'phone', width: 390, height: 844 }, { name: 'small phone', width: 320, height: 700 }, { name: 'desktop', width: 1280, height: 800 }]) {
    it(`owner writes, previews, edits and sends an update (${vp.name})`, async () => {
      const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await signIn(page, 'owner@pu-ui.test', `/app/projects/${projectId}`);
      const card = page.locator('section.pu');
      await shown(card.getByRole('heading', { name: 'Client updates' }));
      await shown(card.getByText(`Sent from ${STUDIO}.`));
      await noSideways(page);
      await axe(page, `composer (${vp.name})`);

      const subject = `Update ${vp.width}`;
      await card.getByLabel('Subject').fill(subject);
      await card.getByLabel('Message').fill('First wording.');
      await shown(card.getByLabel('Progress that will be included'));
      await card.getByRole('button', { name: 'Preview' }).click();
      const pv = card.getByRole('region', { name: 'Preview of the update' });
      await shown(pv);
      await shown(pv.getByText(STUDIO));
      await shown(pv.getByText('studio-replies@mail.example'));
      await shown(pv.getByText('Fern Florist (fern@florist.example)'));
      await shown(pv.getByText('First wording.', { exact: false }));
      await noSideways(page);
      await axe(page, `preview (${vp.name})`);
      await page.screenshot({ path: join(SHOTS, `pu-preview-${vp.width}.png`), fullPage: true });

      // Edit: a new preview replaces the first.
      await pv.getByRole('button', { name: 'Edit' }).click();
      await card.getByLabel('Message').fill('Second wording.');
      await card.getByRole('button', { name: 'Preview' }).click();
      await shown(pv.getByText('Second wording.', { exact: false }));
      // Send (double click sends once).
      await pv.getByRole('button', { name: 'Send to Fern Florist' }).dblclick();
      await shown(card.getByText('Approved and queued to send to Fern Florist.'));
      await h.work();
      const sent = h.providers.state.sentEmails.filter((m) => m.subject === subject);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: 'fern@florist.example', from: STUDIO });
      expect(sent[0].text).toContain('Second wording.');
      await page.reload();
      const hist = card.getByRole('list', { name: 'Client update history' });
      await shown(hist.getByText(subject));
      expect(await hist.getByText(subject).count()).toBe(1); // the replaced draft is not listed
      await noSideways(page);
      expect(errors).toEqual([]);
      await ctx.close();
    }, 120_000);
  }

  it('a manager does not see the card', async () => {
    const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await signIn(page, 'manager@pu-ui.test', `/app/projects/${projectId}`);
    await shown(page.getByRole('heading', { name: 'Tasks' }));
    expect(await page.getByRole('heading', { name: 'Client updates' }).count()).toBe(0);
    await ctx.close();
  }, 60_000);
});
