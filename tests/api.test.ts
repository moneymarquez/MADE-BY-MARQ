import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleApi } from '../worker/router';
import { QUESTIONS } from '../worker/lib/questions';
import {
  installFakeBackends,
  SAMPLE_ANSWERS,
  SAMPLE_CONTACT,
  SERVICE_KEY,
  SUPABASE_URL,
  testEnv,
  type FakeBackends,
} from './helpers';

// Exercises the shared /api/* router and handlers directly, under Node —
// the same code the Docker image runs — against faked Supabase, Resend and
// Anthropic.

const call = (path: string, init?: RequestInit, env = testEnv()) =>
  handleApi(new Request(`http://localhost${path}`, init), env);

const post = (path: string, body: unknown, env = testEnv()) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, env);

let fake: FakeBackends;
beforeEach(() => {
  fake = installFakeBackends();
});
afterEach(() => fake.restore());

describe('routing', () => {
  it('serves the question set from the server', async () => {
    const res = await call('/api/audit/questions');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { questions: unknown[] };
    expect(body.questions).toHaveLength(QUESTIONS.length);
  });

  it('returns a JSON 404 for unknown routes and wrong methods', async () => {
    for (const [path, method] of [
      ['/api/nope', 'GET'],
      ['/api/audit/questions', 'POST'],
      ['/api/audit/submit', 'GET'],
      ['/api/booking/confirm', 'GET'],
    ]) {
      const res = await call(path, { method });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(((await res.json()) as { error: string }).error).toMatch(/^Not found/);
    }
  });
});

describe('audit autosave and resume', () => {
  it('rejects a malformed body', async () => {
    const res = await call('/api/audit/autosave', { method: 'POST', body: 'not json' });
    expect(res.status).toBe(400);
  });

  it('mints a session, then updates it, using the service-role key', async () => {
    const first = await post('/api/audit/autosave', {
      sessionToken: null,
      answers: { bizName: 'Test Taqueria', notAQuestion: 'dropped' },
      confidence: { avgTicket: 'confirmed', bizName: 'bogus' },
      contact: SAMPLE_CONTACT,
      step: 3,
    });
    expect(first.status).toBe(200);
    const { sessionToken } = (await first.json()) as { sessionToken: string };
    expect(sessionToken).toMatch(/^[0-9a-f-]{36}$/);

    const saved = fake.tables.audit_sessions[0];
    expect(saved.answers).toEqual({ bizName: 'Test Taqueria' });
    expect(saved.answer_confidence).toEqual({ avgTicket: 'confirmed' });

    const supabaseCall = fake.calls.find((c) => c.url.startsWith(SUPABASE_URL))!;
    expect(supabaseCall.headers.apikey).toBe(SERVICE_KEY);
    expect(supabaseCall.headers.authorization).toBe(`Bearer ${SERVICE_KEY}`);

    const second = await post('/api/audit/autosave', { sessionToken, answers: { bizName: 'Renamed' }, step: 4 });
    expect(((await second.json()) as { sessionToken: string }).sessionToken).toBe(sessionToken);
    expect(fake.tables.audit_sessions).toHaveLength(1);
    expect(fake.tables.audit_sessions[0].answers).toEqual({ bizName: 'Renamed' });

    const resume = await call(`/api/audit/resume?session=${sessionToken}`);
    expect(resume.status).toBe(200);
    expect(((await resume.json()) as { step: number }).step).toBe(4);
  });

  it('404s a resume with a non-UUID token without querying Supabase', async () => {
    const res = await call('/api/audit/resume?session=../../etc');
    expect(res.status).toBe(404);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('audit submit', () => {
  it('requires at least three answers', async () => {
    const res = await post('/api/audit/submit', { answers: { bizName: 'x' }, contact: SAMPLE_CONTACT });
    expect(res.status).toBe(400);
    expect(fake.tables.leads).toHaveLength(0);
  });

  it('saves the lead and audit, generates a diagnosis with Claude, and emails a notification', async () => {
    const env = testEnv({
      ANTHROPIC_API_KEY: 'test-anthropic-key',
      RESEND_API_KEY: 'test-resend-key',
      RESEND_FROM_EMAIL: 'hello@example.com',
      NOTIFY_EMAIL: 'owner-alerts@example.com',
    });
    const res = await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;

    expect(body.audit_ref).toMatch(/^MBM-[A-HJ-NP-Z2-9]{5}$/);
    expect(body.diagnosis_core).toBe('visibility, not retention');
    expect(body.diagnosis_text).not.toContain('**');
    expect(fake.anthropicCalls).toBe(1);
    const anthropicCall = fake.calls.find((c) => c.url.includes('api.anthropic.com'))!;
    expect(anthropicCall.headers['x-api-key']).toBe('test-anthropic-key');

    expect(fake.tables.leads).toHaveLength(1);
    expect(fake.tables.leads[0].business_name).toBe('Test Taqueria');
    expect(fake.tables.audits).toHaveLength(1);

    expect(fake.emails).toHaveLength(1);
    expect(fake.emails[0].to).toEqual(['owner-alerts@example.com']);
    expect(fake.emails[0].subject).toContain(body.audit_ref);
    const resendCall = fake.calls.find((c) => c.url.includes('api.resend.com'))!;
    expect(resendCall.headers.authorization).toBe('Bearer test-resend-key');
  });

  it('still saves the lead with a holding message when no Anthropic key is set', async () => {
    const res = await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body.diagnosis_text).toMatch(/reading through them personally/);
    expect(fake.anthropicCalls).toBe(0);
    expect(fake.emails).toHaveLength(0); // no Resend key either
    expect(fake.tables.leads).toHaveLength(1);
  });

  it('is idempotent per session: a resubmit returns the stored audit without a second lead or Claude call', async () => {
    const env = testEnv({ ANTHROPIC_API_KEY: 'k' });
    const saved = await post('/api/audit/autosave', { answers: SAMPLE_ANSWERS }, env);
    const { sessionToken } = (await saved.json()) as { sessionToken: string };

    const first = (await (await post('/api/audit/submit', { sessionToken, answers: SAMPLE_ANSWERS }, env)).json()) as Record<string, string>;
    const second = (await (await post('/api/audit/submit', { sessionToken, answers: SAMPLE_ANSWERS }, env)).json()) as Record<string, string>;

    expect(second.audit_id).toBe(first.audit_id);
    expect(second.audit_ref).toBe(first.audit_ref);
    expect(fake.tables.leads).toHaveLength(1);
    expect(fake.anthropicCalls).toBe(1);
  });

  it('returns a clean 500 when Supabase is down', async () => {
    fake.supabaseDown = true;
    const res = await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/Could not save/);
  });
});

describe('audit retrieval', () => {
  it('returns only the narrow public view of an audit', async () => {
    const submit = await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT });
    const { audit_id } = (await submit.json()) as { audit_id: string };

    const res = await call(`/api/audit/${audit_id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.business_name).toBe('Test Taqueria');
    expect(body).not.toHaveProperty('contact_email');
    expect(body).not.toHaveProperty('lead_id');
  });

  it('404s a non-UUID id', async () => {
    expect((await call('/api/audit/not-a-uuid')).status).toBe(404);
  });
});

describe('booking', () => {
  async function submittedAudit(env = testEnv()) {
    const res = await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT }, env);
    return ((await res.json()) as { audit_id: string }).audit_id;
  }

  async function firstSlot(): Promise<string> {
    const res = await call('/api/booking/slots');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { timezone: string; days: { slots: { at: string }[] }[] };
    expect(body.timezone).toBe('America/Denver');
    const slot = body.days.flatMap((d) => d.slots)[0];
    expect(slot).toBeDefined();
    return slot.at;
  }

  it('lists slots and books one, emailing the prospect and the owner', async () => {
    const env = testEnv({ RESEND_API_KEY: 'r', RESEND_FROM_EMAIL: 'hello@example.com' });
    const auditId = await submittedAudit(env);
    fake.emails.length = 0;
    const at = await firstSlot();

    const res = await post('/api/booking/confirm', { auditId, at }, env);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);

    expect(fake.tables.bookings).toHaveLength(1);
    expect(fake.tables.leads[0].status).toBe('booked');
    expect(fake.emails.map((e) => e.to[0]).sort()).toEqual(['hello@example.com', 'owner@example.com']);
  });

  it('hides a booked slot from the list and rejects double-booking it', async () => {
    const auditId = await submittedAudit();
    const at = await firstSlot();
    expect((await post('/api/booking/confirm', { auditId, at })).status).toBe(200);

    expect(await firstSlot()).not.toBe(at);
    const again = await post('/api/booking/confirm', { auditId, at });
    expect(again.status).toBe(409);
  });

  it('rejects a time that is not on offer', async () => {
    const auditId = await submittedAudit();
    const odd = new Date(Date.now() + 3 * 86_400_000);
    odd.setUTCHours(10, 17, 0, 0); // 3:17/4:17am Denver — never offered
    const res = await post('/api/booking/confirm', { auditId, at: odd.toISOString() });
    expect(res.status).toBe(409);
  });

  it('validates input', async () => {
    expect((await post('/api/booking/confirm', { auditId: 'nope', at: new Date().toISOString() })).status).toBe(400);
    const auditId = await submittedAudit();
    expect((await post('/api/booking/confirm', { auditId })).status).toBe(400);
    expect((await post('/api/booking/confirm', { auditId, at: '2000-01-01T00:00:00Z' })).status).toBe(400);
  });
});
