import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { harness, TEST_DB, type Harness, type Session } from './harness';

// G1 (master brief §6, MB-6.6 / MB-6.7) in a real browser on real API
// data: the client's private questionnaire link one question at a time
// (progress, Back / Next by mouse and keyboard, focus on each question),
// the brand palette (named swatches, own code, compatible combinations),
// a private logo upload (client-side refusal of other types), resume after
// a reload, the review step and the unchanged submit; then team entry on
// the onboarding profile during a call. axe wcag2a/aa/21aa on every step
// shown, no sideways scroll, phone 390x844 and desktop 1280x800. Skips
// without a built dist-ops, Playwright or TEST_DATABASE_URL.

const DIST = join(process.cwd(), 'dist-ops');
const PORT = 3208;
const ORIGIN = `http://localhost:${PORT}`;
/* eslint-disable @typescript-eslint/no-explicit-any */
type PW = { chromium: { launch(): Promise<any> } };
const pw: PW | null = (() => { try { return createRequire(import.meta.url)('playwright') as PW; } catch { return null; } })();
const ready = Boolean(TEST_DB && pw && existsSync(join(DIST, 'questionnaire.html')));
const AXE = ready ? readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') : '';
const SHOTS = process.env.QUESTIONNAIRE_SHOTS ?? join(process.cwd(), 'test-results', 'questionnaire');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fixture-png-body')]);

(ready ? describe : describe.skip)('Questionnaire one question at a time in a browser', () => {
  let h: Harness;
  let browser: any;
  let owner: Session;
  let manager: Session;
  let n = 0;

  const ok = (r: { status: number; body: any }) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    h = await harness({ OPS_PUBLIC_ORIGIN: ORIGIN, OPS_STATIC_DIR: DIST, OPS_FLAG_EMAIL: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    await h.app.listen({ port: PORT, host: '127.0.0.1' });
    owner = await h.user('owner@q-ui.test', 'owner');
    manager = await h.user('manager@q-ui.test', 'manager');
    browser = await pw!.chromium.launch();
  }, 120_000);
  afterAll(async () => { await browser?.close(); await h?.close(); });

  /** A profile with the client onboarding questionnaire reviewed by the owner and a private link (draft message, never sent). */
  async function newLink() {
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: `Lantern Cafe ${++n}`, contactName: 'Ana Ruiz', contactEmail: `ana${n}@lantern.example`, origin: 'scratch' }));
    const prof = ok(await owner.get(`/api/onboarding/profiles/${p.engagementId}`));
    const v = prof.questionnaire.published.find((x: any) => x.key === 'client-onboarding');
    ok(await owner.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-review`, { versionId: v.id }));
    const link = ok(await owner.post(`/api/onboarding/profiles/${p.engagementId}/questionnaire-link`, { versionId: v.id, contactId: prof.contacts[0].id }));
    const text = (await h.db.query(`select payload->>'text' as t from ops.deliveries where id=$1`, [link.deliveryId])).rows[0].t as string;
    const url = /(https?:\/\/\S+#\/q\/[A-Za-z0-9_-]+)/.exec(text)![1]!;
    const tok = url.split('#/q/')[1]!;
    const questions = (await h.app.inject({ method: 'GET', url: `/api/q/${tok}` })).json().questions as Array<{ key: string; prompt: string; type: string }>;
    return { e: p.engagementId as string, url, tok, questions };
  }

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
  const noSideways = async (page: any) => expect(await page.evaluate(() => { const g = globalThis as any; return g.document.documentElement.scrollWidth - g.innerWidth; })).toBeLessThanOrEqual(0);
  const focusedId = (page: any) => page.evaluate(() => (globalThis as any).document.activeElement?.id ?? '');
  const progress = (page: any) => page.locator('.qf-progress-text span').first().textContent();
  /** Next until the question with this prompt is shown (Back/Next only; nothing typed). */
  async function nextUntil(page: any, prompt: string) {
    for (let i = 0; i < 40; i++) {
      if (await page.getByRole('heading', { name: prompt, exact: false }).count()) return;
      const before = await progress(page);
      await page.getByRole('button', { name: /^(Next|Review answers)$/ }).click();
      await page.waitForFunction((b: string) => (globalThis as any).document.querySelector('.qf-progress-text span')?.textContent !== b, before);
    }
    throw new Error(`never reached "${prompt}"`);
  }

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`client link: one question at a time, palette, upload, resume, review and submit (${label})`, async () => {
      const { url, tok, questions } = await newLink();
      expect(url.startsWith(`${ORIGIN}/questionnaire.html#/q/`)).toBe(true);
      const total = questions.length;
      const ctx = await browser.newContext({ bypassCSP: true, viewport });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      const resp = await page.goto(url);
      expect(resp!.headers()['content-security-policy']).toMatch(/script-src 'self'/);
      await page.getByRole('heading', { name: 'Business questionnaire', level: 1 }).waitFor();
      expect(await progress(page)).toBe(`Question 1 of ${total}`);
      // Exactly one question on screen.
      expect(await page.locator('.qf-q').count()).toBe(1);
      await expect(page.getByRole('progressbar', { name: 'Questionnaire progress' }).getAttribute('aria-valuetext')).resolves.toBe(`Question 1 of ${total}`);
      await noSideways(page);
      await axe(page, `question 1 (${label})`);
      await page.screenshot({ path: join(SHOTS, `link-question-${label}.png`), fullPage: true });

      // Keyboard: type, Enter moves to the next question and focus lands on its heading.
      const first = page.getByRole('textbox', { name: questions[0]!.prompt });
      await first.fill('Lantern Cafe');
      await first.press('Enter');
      await page.getByRole('heading', { name: questions[1]!.prompt }).waitFor();
      expect(await progress(page)).toBe(`Question 2 of ${total}`);
      expect(await focusedId(page)).toBe('qf-title');
      // Back by keyboard (Tab to Back, Enter) keeps the answer.
      await page.keyboard.press('Tab'); // the answer field
      await page.keyboard.press('Tab'); // Back
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: questions[0]!.prompt }).waitFor();
      expect(await page.getByRole('textbox', { name: questions[0]!.prompt }).inputValue()).toBe('Lantern Cafe');
      expect(await page.getByRole('button', { name: 'Back' }).isDisabled()).toBe(true);

      // A choice question is a labelled radio group.
      const choice = questions.find((q) => q.type === 'choice')!;
      await nextUntil(page, choice.prompt);
      const group = page.getByRole('radiogroup', { name: choice.prompt });
      await group.getByRole('radio').first().check();
      await axe(page, `choice question (${label})`);

      // Palette: named swatches (never color alone), own code, compatible combinations, a sample.
      await nextUntil(page, 'Which colors feel like your brand?');
      const red = page.getByRole('button', { name: 'Red #C0392B', exact: true });
      await red.click();
      expect(await red.getAttribute('aria-pressed')).toBe('true');
      await page.getByLabel('Your own color code').fill('#1f7a3a');
      await page.getByRole('button', { name: 'Add color' }).click();
      await page.getByText('Your colors (2 of 8)').waitFor();
      await page.getByText('Goes well with Custom color #1F7A3A').waitFor();
      await page.getByRole('button', { name: 'Remove Custom color #1F7A3A' }).waitFor();
      await page.getByLabel('Your own color code').fill('blue');
      await page.getByRole('button', { name: 'Add color' }).click();
      await page.getByText('Type a color code like #1F2937.').waitFor();
      await page.getByLabel('Your own color code').fill('#');
      await noSideways(page);
      await axe(page, `palette (${label})`);
      await page.screenshot({ path: join(SHOTS, `link-palette-${label}.png`), fullPage: true });

      // Upload: other types are refused in the page (and on the server); a PNG is stored privately.
      await page.getByRole('button', { name: 'Next' }).click();
      await page.getByRole('heading', { name: 'Do you have a logo? Upload it here.' }).waitFor();
      const file = page.getByLabel('Choose files');
      await file.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
      await page.getByText('notes.txt: upload a PNG, JPEG or WebP image, or a PDF.').waitFor();
      await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
      await page.getByText('logo.png uploaded.').waitFor();
      await page.getByRole('list', { name: 'Attached files' }).getByText(/^logo\.png ·/).waitFor();
      await noSideways(page);
      await axe(page, `upload (${label})`);
      await page.screenshot({ path: join(SHOTS, `link-upload-${label}.png`), fullPage: true });

      // Resume after a reload: same question, answers and file are back from the server.
      await page.waitForFunction(() => [...(globalThis as any).document.querySelectorAll('.qf-status')].some((x: any) => /Saved at/.test(x.textContent ?? '')));
      await page.reload();
      await page.getByText(/Welcome back/).waitFor();
      await page.getByRole('heading', { name: 'Do you have a logo? Upload it here.' }).waitFor();
      await page.getByRole('list', { name: 'Attached files' }).getByText(/^logo\.png ·/).waitFor();
      await page.getByRole('button', { name: 'Back' }).click();
      await page.getByRole('heading', { name: 'Which colors feel like your brand?' }).waitFor();
      expect(await page.getByRole('button', { name: 'Red #C0392B', exact: true }).getAttribute('aria-pressed')).toBe('true');

      // Review, then the same submit as before.
      await nextUntil(page, 'Check your answers');
      expect(await progress(page)).toBe('Review your answers');
      const review = page.locator('.qf-review');
      await review.getByText('Red #C0392B, Custom color #1F7A3A').waitFor();
      await review.getByText('logo.png').waitFor();
      await page.getByRole('button', { name: `Edit answer: ${questions[0]!.prompt}` }).waitFor();
      await noSideways(page);
      await axe(page, `review (${label})`);
      await page.screenshot({ path: join(SHOTS, `link-review-${label}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Submit answers' }).click();
      await page.getByText('Thank you — your answers are in.').waitFor();
      await axe(page, `submitted (${label})`);
      const row = (await h.db.query(`select s.status, s.answers, s.entry_channel from ops.questionnaire_submissions s join ops.questionnaire_links l on l.id=s.link_id where l.token_hash=sha256($1::bytea)`, [Buffer.from(tok)])).rows[0];
      expect(row).toMatchObject({ status: 'submitted', entry_channel: 'link' });
      expect(row.answers).toMatchObject({ [questions[0]!.key]: 'Lantern Cafe', brandColors: '#C0392B, #1F7A3A' });
      expect(row.answers.logo).toMatch(/^[0-9a-f-]{36}$/);
      expect(errors).toEqual([]);
      await ctx.close();
    }, 120_000);
  }

  for (const [label, viewport] of [['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 800 }]] as const) {
    it(`team entry during a call on the onboarding profile, resumable and audited (${label})`, async () => {
      const { e, questions } = await newLink();
      const email = `caller-${label}@q-ui.test`;
      await h.user(email, 'owner');
      const ctx = await browser.newContext({ bypassCSP: true, viewport });
      const page = await ctx.newPage();
      await signIn(page, email, `/app/onboarding/${e}`);
      await page.getByRole('heading', { name: 'Fill in during a call' }).waitFor();
      await page.getByRole('button', { name: 'Start entering answers' }).click();
      await page.getByRole('heading', { name: questions[0]!.prompt }).waitFor();
      expect(await progress(page)).toBe(`Question 1 of ${questions.length}`);
      await page.getByRole('textbox', { name: questions[0]!.prompt }).fill('Told us by phone');
      await page.getByRole('button', { name: 'Next' }).click();
      await page.getByRole('heading', { name: questions[1]!.prompt }).waitFor();
      await noSideways(page);
      await axe(page, `team entry (${label})`);
      await page.screenshot({ path: join(SHOTS, `team-entry-${label}.png`), fullPage: true });
      // Resume after reload: Continue reopens the draft at the saved question.
      await page.waitForFunction(() => [...(globalThis as any).document.querySelectorAll('.qf-status')].some((x: any) => /Saved at/.test(x.textContent ?? '')));
      await page.reload();
      await page.getByRole('button', { name: 'Continue entering answers' }).click();
      await page.getByRole('heading', { name: questions[1]!.prompt }).waitFor();
      await page.getByRole('button', { name: 'Back' }).click();
      expect(await page.getByRole('textbox', { name: questions[0]!.prompt }).inputValue()).toBe('Told us by phone');
      await nextUntil(page, 'Check your answers');
      await page.getByRole('button', { name: 'Submit for the client' }).click();
      await page.getByText('Answers submitted and recorded as entered by you.', { exact: false }).waitFor();
      await page.getByText(/Entered during a call by/).waitFor();
      expect(await page.locator('.ws-steps li').nth(2).getAttribute('class')).toBe('done');
      await axe(page, `team entry submitted (${label})`);
      const s = (await h.db.query(`select s.entry_channel, s.status, m.email from ops.questionnaire_submissions s join ops.memberships m on m.id=s.entered_by where s.engagement_id=$1 and s.entry_channel='team'`, [e])).rows[0];
      expect(s).toMatchObject({ entry_channel: 'team', status: 'submitted', email });
      expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='questionnaire.submit' and metadata->>'channel'='team' and scope->>'engagement_id'=$1`, [e])).rows[0].n).toBe(1);
      await ctx.close();
    }, 120_000);
  }
});
