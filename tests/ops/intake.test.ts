import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, INTAKE_BROKER_SECRET, SITE_ORIGIN, type Harness, type Session } from './harness';
import { WHATSAPP_CONSENT_TEXT, WHATSAPP_CONSENT_VERSION } from '../../worker/lib/quiz';
import { sha256hex } from '../../server/ops/crypto';

// Issue #19 (DEV-051): quiz intake into the lead inbox, on fixture
// providers. Nothing here reaches the network.

const IP_HASH = 'a'.repeat(64);

const submission = (over: Record<string, unknown> = {}) => ({
  submissionId: randomUUID(),
  answers: { challenge: 'not_buying', source: 'google', response: 'day_plus', urgency: 'this_month' },
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  contact: { name: 'Pat Lee', email: 'pat@lee-plumbing.example', businessName: 'Lee Plumbing', phone: '+18015550199' },
  whatsapp: { consent: false },
  utm: { source: 'newsletter', campaign: 'winter' },
  landingPath: '/#/quiz',
  evidence: { ipHash: IP_HASH, userAgent: 'TestAgent/1', page: '/#/quiz' },
  // The browser can't choose the segment: ops ignores this.
  segment: 'presence_gap',
  ...over,
});

describeDb('quiz intake (issue #19)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;

  const send = async (body: unknown, headers: Record<string, string> = {}) => {
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/intake/quiz',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${INTAKE_BROKER_SECRET}`, 'x-embed-origin': SITE_ORIGIN, ...headers },
      payload: JSON.stringify(body),
    });
    return { status: r.statusCode, body: r.json() as any };
  };
  const leads = async () => (await manager.get('/api/leads')).body as any[];

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
  });
  afterAll(async () => h?.close());

  it('answers a bare 404 unless both broker headers match', async () => {
    const bad: Array<Record<string, string>> = [{ authorization: 'Bearer wrong-secret-wrong-secret-wrong-secret' }, { 'x-embed-origin': 'https://evil.test' }, { authorization: '' }];
    for (const headers of bad) {
      const r = await send(submission(), headers);
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ error: 'Not found.', code: 'not_found' });
    }
    // The pay broker's secret is not the intake secret.
    expect((await send(submission(), { authorization: `Bearer ${'pay-broker-secret-for-tests-only-0123456789'}` })).status).toBe(404);
    expect((await h.db.query(`select count(*)::int as n from ops.leads`)).rows[0].n).toBe(0);
  });

  it('creates a website_quiz lead with a server-computed result and no consent when unticked', async () => {
    const s = submission();
    const r = await send(s);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, next_step: 'book' });

    const lead = (await h.db.query(`select * from ops.leads where source='website_quiz'`)).rows[0];
    expect(lead).toMatchObject({ status: 'new', business_name: 'Lee Plumbing', contact_email: 'pat@lee-plumbing.example', contact_phone: '+18015550199', source_ref: `quiz:${s.submissionId}`, client_id: null });
    expect(lead.submitted_snapshot).toMatchObject({ segment: 'conversion_gap', next_step: 'book', whatsapp_consent: false });

    const session = (await h.db.query(`select * from ops.intake_sessions where lead_id=$1`, [lead.id])).rows[0];
    expect(session).toMatchObject({ quiz_version: 'quiz-a-v1', segment: 'conversion_gap', bottleneck: 'Inquiries not turning into customers', next_step: 'book', utm: { source: 'newsletter', campaign: 'winter' } });
    expect(session.started_at).not.toBeNull();

    expect((await h.db.query(`select count(*)::int as n from ops.consents where channel='whatsapp'`)).rows[0].n).toBe(0);
    const events = (await h.db.query(`select name from ops.domain_events where name like 'quiz.%' or name like 'lead.%' order by name`)).rows.map((e) => e.name);
    expect(events).toEqual(['lead.received', 'quiz.completed', 'quiz.started']);

    const row = (await leads()).find((l) => l.id === lead.id);
    expect(row).toMatchObject({ source: 'website_quiz', first_source: 'website_quiz', quiz_bottleneck: 'Inquiries not turning into customers', whatsapp_consent: false });
  });

  it('is idempotent per quiz run', async () => {
    const s = submission({ contact: { name: 'Sam', email: 'sam@retry.example', businessName: 'Retry Co' } });
    expect((await send(s)).status).toBe(200);
    expect((await send(s)).status).toBe(200);
    const n = await h.db.query(`select count(*)::int as n from ops.leads where contact_email='sam@retry.example'`);
    expect(n.rows[0].n).toBe(1);
    const sessions = await h.db.query(`select count(*)::int as n from ops.intake_sessions s join ops.leads l on l.id=s.lead_id where l.contact_email='sam@retry.example'`);
    expect(sessions.rows[0].n).toBe(1);
  });

  it('records ticked WhatsApp consent keyed by phone, with the text version and hashed evidence', async () => {
    const r = await send(submission({
      contact: { name: 'Ana', email: 'ana@bakery.example', businessName: 'Ana Bakery', phone: '+18015550111' },
      whatsapp: { consent: true, textVersion: WHATSAPP_CONSENT_VERSION },
    }));
    expect(r.status).toBe(200);
    const c = (await h.db.query(`select * from ops.consents where channel='whatsapp'`)).rows;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: 'consent', phone_e164: '+18015550111', email: 'ana@bakery.example', text_version: WHATSAPP_CONSENT_VERSION, source: 'website_quiz', lifted_at: null });
    expect(c[0].evidence).toEqual({ page: '/#/quiz', ip_hash: IP_HASH, user_agent: 'TestAgent/1', text_sha256: sha256hex(WHATSAPP_CONSENT_TEXT) });

    // Ticking again (a new run) replaces the active consent; history is kept.
    await send(submission({
      contact: { name: 'Ana', email: 'ana@bakery.example', businessName: 'Ana Bakery', phone: '+18015550111' },
      whatsapp: { consent: true, textVersion: WHATSAPP_CONSENT_VERSION },
    }));
    const all = (await h.db.query(`select lifted_at from ops.consents where channel='whatsapp' order by created_at`)).rows;
    expect(all).toHaveLength(2);
    expect(all[0].lifted_at).not.toBeNull();
    expect(all[1].lifted_at).toBeNull();

    const row = (await leads()).find((l) => l.contact_email === 'ana@bakery.example' && l.status === 'new');
    expect(row.whatsapp_consent).toBe(true);
  });

  it('refuses consent without a phone, unknown answers and a bad phone', async () => {
    const before = (await h.db.query(`select count(*)::int as n from ops.leads`)).rows[0].n;
    expect((await send(submission({ contact: { name: 'X', email: 'x@x.example', businessName: 'X' }, whatsapp: { consent: true, textVersion: WHATSAPP_CONSENT_VERSION } }))).status).toBe(400);
    expect((await send(submission({ answers: { challenge: 'all_of_it', source: 'google', response: 'hour', urgency: 'exploring' } }))).status).toBe(400);
    expect((await send(submission({ contact: { name: 'X', email: 'x@x.example', businessName: 'X', phone: '12' } }))).status).toBe(400);
    expect((await h.db.query(`select count(*)::int as n from ops.leads`)).rows[0].n).toBe(before);
  });

  it('matches a live lead by phone as a duplicate and never merges into a client', async () => {
    const dupEvents = async () => (await h.db.query(`select count(*)::int as n from ops.domain_events where name='lead.duplicate_received'`)).rows[0].n as number;
    const before = await dupEvents();
    const r = await send(submission({ contact: { name: 'Pat L', email: 'pat.personal@mail.example', businessName: 'Lee Plumbing LLC', phone: '+18015550199' } }));
    expect(r.status).toBe(200);
    const original = (await h.db.query(`select id from ops.leads where contact_email='pat@lee-plumbing.example'`)).rows[0];
    const dup = (await h.db.query(`select status, duplicate_of, client_id from ops.leads where contact_email='pat.personal@mail.example'`)).rows[0];
    expect(dup).toEqual({ status: 'duplicate', duplicate_of: original.id, client_id: null });
    expect(await dupEvents()).toBe(before + 1);
  });

  it('notifies active owners by email with no contact details, and skips when email is off', async () => {
    h.providers.state.sentEmails.length = 0;
    await h.work();
    const mails = h.providers.state.sentEmails.filter((m) => m.subject.startsWith('New quiz lead'));
    expect(mails.length).toBeGreaterThan(0);
    expect(new Set(mails.map((m) => m.to))).toEqual(new Set([owner.email]));
    const text = mails.map((m) => `${m.subject}\n${m.text}`).join('\n');
    expect(text).toContain('Lee Plumbing');
    expect(text).toContain(`${h.cfg.publicOrigin}/app/outreach/leads`);
    for (const pii of ['pat@lee-plumbing.example', '8015550199', 'ana@bakery.example', 'Pat Lee']) expect(text).not.toContain(pii);

    h.cfg.flags.email = false;
    try {
      h.providers.state.sentEmails.length = 0;
      await send(submission({ contact: { name: 'Q', email: 'q@quiet.example', businessName: 'Quiet Co' } }));
      await h.work();
      expect(h.providers.state.sentEmails).toHaveLength(0);
      const skipped = (await h.db.query(`select count(*)::int as n from ops.audit_events where action='intake.notify_owner' and outcome='denied'`)).rows[0].n;
      expect(skipped).toBe(1);
      // The lead is in the inbox either way.
      expect((await leads()).some((l) => l.contact_email === 'q@quiet.example')).toBe(true);
    } finally {
      h.cfg.flags.email = true;
    }
  });

  it('stays off when intake is not configured', async () => {
    const h2 = await harness({ OPS_INTAKE_BROKER_SECRET: '', OPS_INTAKE_ORG: '' });
    try {
      const r = await h2.app.inject({ method: 'POST', url: '/api/intake/quiz', headers: { 'content-type': 'application/json', authorization: 'Bearer ', 'x-embed-origin': SITE_ORIGIN }, payload: JSON.stringify(submission()) });
      expect(r.statusCode).toBe(404);
    } finally {
      await h2.close();
    }
  });
});
