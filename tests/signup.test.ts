import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApi } from '../worker/router';
import { parseLaunch, parseNewsletter, LAUNCH_CHOICE_IDS, LAUNCH_OPEN_IDS } from '../worker/lib/launch';
import { CHOICES } from '../src/launchQuestions';
import { sendSignup, newSubmissionId } from '../src/signupApi';
import { installFakeBackends, testEnv, type FakeBackends } from './helpers';

// #78: the #/launch questionnaire and the Learn newsletter, on the same
// Supabase-then-Resend path as audits. Fixtures only: Supabase and Resend
// are faked, and nothing is ever sent to the visitor.

const post = (path: string, body: unknown, env = testEnv()) =>
  handleApi(new Request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);

const ID = '6f0c2a6e-6b3e-4c39-9d1a-2f4c8a1b7e55';
const launch = (over: Record<string, unknown> = {}) => ({
  submissionId: ID,
  answers: {
    idea: 'Small-batch hot sauce from my grandmother’s recipe <b>',
    buyer: 'Food lovers who want real heat',
    look: 'Bold labels like craft breweries',
    selling: 'physical',
    stage: 'some-sales',
    firstSale: 'store',
    timeline: 'quarter',
  },
  name: 'Rosa Vega',
  email: 'Rosa@Example.com',
  phone: '(801) 555-0123',
  website: '',
  ...over,
});
const notify = { RESEND_API_KEY: 'test-resend-key', RESEND_FROM_EMAIL: 'studio@example.com', NOTIFY_EMAIL: 'owner@example.com' };

let fake: FakeBackends;
beforeEach(() => {
  fake = installFakeBackends();
});
afterEach(() => fake.restore());

describe('checking a launch submission', () => {
  it('accepts a complete one and normalises the contact details', () => {
    const r = parseLaunch(launch());
    expect(r).toMatchObject({ ok: true, value: { submissionId: ID, email: 'rosa@example.com', phone: '+18015550123', name: 'Rosa Vega' } });
  });

  it('names the first answer that is missing or not one of the offered choices', () => {
    const a = launch().answers;
    expect(parseLaunch(launch({ answers: { ...a, idea: '  ' } }))).toEqual({ ok: false, field: 'idea' });
    expect(parseLaunch(launch({ answers: { ...a, selling: 'crypto' } }))).toEqual({ ok: false, field: 'selling' });
    expect(parseLaunch(launch({ answers: { ...a, extra: 'x' } }))).toEqual({ ok: false, field: 'extra' });
    expect(parseLaunch(launch({ answers: { ...a, look: 'x'.repeat(2001) } }))).toEqual({ ok: false, field: 'look' });
    expect(parseLaunch(launch({ email: 'not-an-email' }))).toEqual({ ok: false, field: 'email' });
    expect(parseLaunch(launch({ phone: '555' }))).toEqual({ ok: false, field: 'phone' });
    expect(parseLaunch(launch({ name: '' }))).toEqual({ ok: false, field: 'name' });
    expect(parseLaunch(launch({ submissionId: 'abc' }))).toEqual({ ok: false, field: 'submissionId' });
    expect(parseLaunch([])).toEqual({ ok: false, field: 'body' });
  });

  it('drops a filled honeypot silently', () => {
    expect(parseLaunch(launch({ website: 'http://spam.example' }))).toEqual({ ok: 'spam' });
    expect(parseNewsletter({ email: 'a@b.co', website: 'x' })).toEqual({ ok: 'spam' });
  });

  it('checks against the same questions the page shows', () => {
    expect(LAUNCH_OPEN_IDS).toEqual(['idea', 'buyer', 'look']);
    expect(LAUNCH_CHOICE_IDS).toEqual(CHOICES.map((c) => c.id));
    expect(LAUNCH_OPEN_IDS.length + LAUNCH_CHOICE_IDS.length + 1).toBe(8); // "Answer 8 quick questions"
  });
});

describe('POST /api/launch', () => {
  it('saves the answers, then emails Cristopher the full idea, escaped', async () => {
    const res = await post('/api/launch', launch(), testEnv(notify));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.tables.launch_submissions).toHaveLength(1);
    expect(fake.tables.launch_submissions[0]).toMatchObject({
      submission_id: ID,
      contact_name: 'Rosa Vega',
      contact_email: 'rosa@example.com',
      contact_phone: '+18015550123',
      answers: { selling: 'physical', timeline: 'quarter' },
    });
    expect(fake.emails).toHaveLength(1);
    const mail = fake.emails[0];
    expect(mail.to).toEqual(['owner@example.com']);
    expect(mail.subject).toBe('New launch idea: Rosa Vega');
    expect(mail.html).toContain('A physical product'); // the label, not the id
    expect(mail.html).toContain('recipe &lt;b&gt;');
    expect(mail.html).not.toContain('<b>');
  });

  it('saves and notifies once when the same submission is sent twice', async () => {
    await post('/api/launch', launch(), testEnv(notify));
    const again = await post('/api/launch', launch(), testEnv(notify));
    expect(again.status).toBe(200);
    expect(fake.tables.launch_submissions).toHaveLength(1);
    expect(fake.emails).toHaveLength(1);
  });

  it('refuses an invalid submission with the field, and saves nothing', async () => {
    const res = await post('/api/launch', launch({ phone: '12' }), testEnv(notify));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field: 'phone' });
    expect(fake.tables.launch_submissions).toHaveLength(0);
    expect(fake.emails).toHaveLength(0);
  });

  it('answers a bot like a person and saves nothing', async () => {
    const res = await post('/api/launch', launch({ website: 'spam' }), testEnv(notify));
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.calls).toHaveLength(0);
  });

  it('fails clearly when Supabase is down, and sends no email', async () => {
    fake.supabaseDown = true;
    const res = await post('/api/launch', launch(), testEnv(notify));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/saved on this device/);
    expect(fake.emails).toHaveLength(0);
  });

  it('still saves when email is not configured', async () => {
    const res = await post('/api/launch', launch());
    expect(res.status).toBe(200);
    expect(fake.tables.launch_submissions).toHaveLength(1);
    expect(fake.calls.some((c) => c.url.includes('resend'))).toBe(false);
  });
});

describe('POST /api/newsletter', () => {
  it('adds the address once, notifies once, and never emails the visitor', async () => {
    expect(await (await post('/api/newsletter', { email: ' Reader@Example.com ', website: '' }, testEnv(notify))).json()).toEqual({ ok: true });
    expect(await (await post('/api/newsletter', { email: 'reader@example.com' }, testEnv(notify))).json()).toEqual({ ok: true });
    expect(fake.tables.newsletter_signups).toHaveLength(1);
    expect(fake.tables.newsletter_signups[0]).toMatchObject({ email: 'reader@example.com', source: 'learn' });
    expect(fake.emails).toHaveLength(1);
    expect(fake.emails[0].to).toEqual(['owner@example.com']);
  });

  it('refuses a bad address and fails clearly when Supabase is down', async () => {
    const bad = await post('/api/newsletter', { email: 'nope' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ field: 'email' });
    fake.supabaseDown = true;
    const down = await post('/api/newsletter', { email: 'reader@example.com' });
    expect(down.status).toBe(500);
  });
});

describe('the pages’ sender', () => {
  const stub = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it('reports sent, invalid with its field, or unavailable (backend off, down or unreachable)', async () => {
    stub(200, { ok: true });
    expect(await sendSignup('/api/newsletter', {})).toEqual({ ok: true });
    stub(400, { error: 'Bad phone', field: 'phone' });
    expect(await sendSignup('/api/launch', {})).toEqual({ ok: false, kind: 'invalid', field: 'phone', error: 'Bad phone' });
    stub(503, { error: 'Off', code: 'backend_disabled' });
    expect(await sendSignup('/api/launch', {})).toEqual({ ok: false, kind: 'unavailable', error: 'Off' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(await sendSignup('/api/launch', {})).toMatchObject({ ok: false, kind: 'unavailable' });
  });

  it('makes a fresh v4 id per visit', () => {
    const a = newSubmissionId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newSubmissionId()).not.toBe(a);
  });
});
