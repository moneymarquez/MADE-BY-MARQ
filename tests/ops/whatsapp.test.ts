import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, INTAKE_BROKER_SECRET, SITE_ORIGIN, testConfig, type Harness, type Session } from './harness';
import { WHATSAPP_CONSENT_VERSION } from '../../worker/lib/quiz';
import { FIXTURE_WHATSAPP_APP_SECRET, FIXTURE_WHATSAPP_PHONE_NUMBER_ID, ProviderError, metaWhatsApp, signMetaWebhook, verifyMetaSignature } from '../../server/ops/providers';
import { insideHours, isOptOut, nextAllowedTime, zonesForPhone } from '../../server/ops/messaging';
import { loadOpsConfig, OpsConfigError } from '../../server/ops/config';

// Issue #21 (DEV-053): WhatsApp through the Meta Cloud API. The integration
// tests run on fixture providers; the Meta adapter is tested against a
// stubbed fetch. Nothing here reaches the network.

const VERIFY_TOKEN = 'verify-token-for-tests-0123456789';

/** An Etc/GMT zone whose local time is (or is not) inside 8 AM–9 PM now and
 *  for the next 20 minutes, so the test does not depend on when CI runs. */
function zoneWhere(inside: boolean): string {
  for (let off = -12; off <= 14; off++) {
    const tz = off === 0 ? 'Etc/GMT' : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
    if (insideHours(new Date(), [tz]) === inside && insideHours(new Date(Date.now() + 20 * 60_000), [tz]) === inside) return tz;
  }
  throw new Error('no zone');
}

describe('opt-out keywords', () => {
  it('treats STOP-style replies as opt-outs in English and Spanish, ignoring case and accents', () => {
    for (const s of ['STOP', 'stop', ' Stop. ', 'Stop please', 'UNSUBSCRIBE', 'unsub', 'opt out', 'Cancel', 'END', 'quit', 'PARAR', 'Para', 'baja', 'Baja!', 'darse de baja', 'No más', 'detener', 'STOP ALL']) {
      expect(isOptOut(s), s).toBe(true);
    }
  });
  it('does not treat ordinary messages as opt-outs', () => {
    for (const s of ['', 'Thanks!', 'Para mañana?', 'End of the day works for me', 'Can you stop by tomorrow at 3?', 'I cannot stop thinking about the site', 'cancel my 3pm and book 4pm', null]) {
      expect(isOptOut(s as string), String(s)).toBe(false);
    }
  });
});

describe('recipient quiet hours', () => {
  it('maps country codes to zones and refuses unknown ones', () => {
    expect(zonesForPhone('+18015550199')).toContain('America/Denver');
    expect(zonesForPhone('+525512345678')).toContain('America/Mexico_City');
    expect(zonesForPhone('+50212345678')).toEqual(['America/Guatemala']);
    expect(zonesForPhone('+99912345678')).toBeNull();
  });
  it('defers a 10 PM send to 8 AM recipient time', () => {
    // 2026-12-10 22:00 in Denver (UTC-7) is 05:00Z on the 11th.
    const tenPm = new Date('2026-12-11T05:00:00Z');
    expect(insideHours(tenPm, ['America/Denver'])).toBe(false);
    expect(nextAllowedTime(tenPm, ['America/Denver'])!.toISOString()).toBe('2026-12-11T15:00:00.000Z');
    const noon = new Date('2026-12-10T19:00:00Z');
    expect(nextAllowedTime(noon, ['America/Denver'])).toBe(noon);
    expect(insideHours(new Date('2026-12-11T03:59:00Z'), ['America/Denver'])).toBe(true); // 8:59 PM
    expect(insideHours(new Date('2026-12-11T04:00:00Z'), ['America/Denver'])).toBe(false); // 9:00 PM
  });
  it('needs every zone of a multi-zone country inside the window', () => {
    // 8:30 AM in New York is 5:30 AM in Los Angeles: not yet.
    const t = new Date('2026-12-10T13:30:00Z');
    expect(insideHours(t, ['America/New_York'])).toBe(true);
    expect(insideHours(t, zonesForPhone('+12125550100')!)).toBe(false);
    const next = nextAllowedTime(t, zonesForPhone('+12125550100')!)!;
    expect(insideHours(next, zonesForPhone('+12125550100')!)).toBe(true);
  });
});

describe('Meta Cloud API adapter (stubbed fetch)', () => {
  const cfg = (over: Record<string, string> = {}) => loadOpsConfig({
    OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://unused', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32),
    OPS_PROVIDER_MODE: 'sandbox', OPS_FLAG_WHATSAPP: '1', OPS_WHATSAPP_TOKEN: 'EAAG-test-token', OPS_WHATSAPP_PHONE_NUMBER_ID: '1234567890',
    OPS_WHATSAPP_APP_SECRET: 'app-secret-test', OPS_WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN, OPS_WHATSAPP_BUSINESS_ACCOUNT_ID: '999',
    OPS_WHATSAPP_ALLOWED_RECIPIENTS: '+15555550100', ...over,
  });
  const stub = (responses: Array<{ status: number; body: unknown } | 'throw'>) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = responses.shift()!;
      if (r === 'throw') throw new Error('timeout');
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  it('sends a template with body parameters to the Graph API messages endpoint', async () => {
    const { f, calls } = stub([{ status: 200, body: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.ABC' }] } }]);
    const p = metaWhatsApp(cfg(), f);
    const r = await p.send({ to: '+15555550100', idempotencyKey: 'delivery:1', template: { name: 'quiz_follow_up', language: 'en_US', params: ['Pat'] } });
    expect(r).toEqual({ messageId: 'wamid.ABC' });
    expect(calls[0].url).toBe('https://graph.facebook.com/v23.0/1234567890/messages');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer EAAG-test-token');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: '15555550100', type: 'template',
      template: { name: 'quiz_follow_up', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Pat' }] }] },
    });
  });

  it('sends free-form text without link previews', async () => {
    const { f, calls } = stub([{ status: 200, body: { messages: [{ id: 'wamid.T' }] } }]);
    await metaWhatsApp(cfg(), f).send({ to: '+15555550100', idempotencyKey: 'k', text: 'Hi Pat' });
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ type: 'text', text: { preview_url: false, body: 'Hi Pat' } });
  });

  it('refuses numbers outside the sandbox allow-list before any request', async () => {
    const { f, calls } = stub([]);
    await expect(metaWhatsApp(cfg(), f).send({ to: '+15555550199', idempotencyKey: 'k', text: 'x' })).rejects.toMatchObject({ retryable: false });
    expect(calls).toHaveLength(0);
  });

  it('retries only rate limits; a timeout is ambiguous and never retried automatically', async () => {
    const p429 = metaWhatsApp(cfg(), stub([{ status: 429, body: { error: { code: 130429, message: 'rate' } } }]).f);
    await expect(p429.send({ to: '+15555550100', idempotencyKey: 'k', text: 'x' })).rejects.toMatchObject({ retryable: true });
    const p400 = metaWhatsApp(cfg(), stub([{ status: 400, body: { error: { code: 131047, message: 'Re-engagement message' } } }]).f);
    await expect(p400.send({ to: '+15555550100', idempotencyKey: 'k', text: 'x' })).rejects.toMatchObject({ retryable: false, message: 'WhatsApp 400 (code 131047)' });
    const p500 = metaWhatsApp(cfg(), stub([{ status: 500, body: {} }]).f);
    await expect(p500.send({ to: '+15555550100', idempotencyKey: 'k', text: 'x' })).rejects.toMatchObject({ retryable: false });
    const timeout = metaWhatsApp(cfg(), stub(['throw']).f);
    const err = await timeout.send({ to: '+15555550100', idempotencyKey: 'k', text: 'x' }).catch((e: ProviderError) => e);
    expect(err).toMatchObject({ retryable: false, ambiguous: true });
  });

  it('verifies X-Hub-Signature-256 with the app secret', () => {
    const p = metaWhatsApp(cfg(), stub([]).f);
    const raw = '{"object":"whatsapp_business_account"}';
    expect(p.verifyWebhook(raw, signMetaWebhook('app-secret-test', raw))).toBe(true);
    expect(p.verifyWebhook(raw, signMetaWebhook('other', raw))).toBe(false);
    expect(p.verifyWebhook(raw + ' ', signMetaWebhook('app-secret-test', raw))).toBe(false);
    expect(p.verifyWebhook(raw, undefined)).toBe(false);
    // The public fixture secret never verifies against a real adapter.
    expect(p.verifyWebhook(raw, signMetaWebhook(FIXTURE_WHATSAPP_APP_SECRET, raw))).toBe(false);
    expect(verifyMetaSignature(undefined, raw, signMetaWebhook('', raw))).toBe(false);
  });

  it('reads template statuses across pages, following only Graph API links', async () => {
    const { f, calls } = stub([
      { status: 200, body: { data: [{ name: 'quiz_follow_up', language: 'en_US', status: 'APPROVED', category: 'UTILITY' }], paging: { next: 'https://graph.facebook.com/v23.0/999/message_templates?after=abc' } } },
      { status: 200, body: { data: [{ name: 'promo', language: 'en_US', status: 'REJECTED', category: 'MARKETING' }], paging: { next: 'https://evil.example/next' } } },
    ]);
    const list = await metaWhatsApp(cfg(), f).templates();
    expect(list).toEqual([
      { name: 'quiz_follow_up', language: 'en_US', status: 'approved', category: 'utility' },
      { name: 'promo', language: 'en_US', status: 'rejected', category: 'marketing' },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      'https://graph.facebook.com/v23.0/999/message_templates?fields=name,language,status,category&limit=100',
      'https://graph.facebook.com/v23.0/999/message_templates?after=abc',
    ]);
  });

  it('refuses a configuration that would send without its keys or allow-list', () => {
    expect(() => cfg({ OPS_WHATSAPP_TOKEN: '' })).toThrow(OpsConfigError);
    expect(() => cfg({ OPS_WHATSAPP_ALLOWED_RECIPIENTS: '' })).toThrow(/OPS_WHATSAPP_ALLOWED_RECIPIENTS/);
    expect(() => cfg({ OPS_WHATSAPP_ALLOWED_RECIPIENTS: '5555550100' })).toThrow(/E\.164/);
    expect(() => cfg({ OPS_WHATSAPP_VERIFY_TOKEN: 'short' })).toThrow(/at least 16/);
    expect(testConfig().flags.whatsapp).toBe(true);
    expect(testConfig({ OPS_FLAG_WHATSAPP: '' }).flags.whatsapp).toBe(false);
  });
});

describeDb('WhatsApp messaging (issue #21)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let leadId: string;
  let templateId: string;
  const PHONE = '+18015550142';
  const WA_ID = PHONE.slice(1);

  const quiz = async (phone: string, email: string, consent = true) => {
    const r = await h.app.inject({
      method: 'POST', url: '/api/intake/quiz',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${INTAKE_BROKER_SECRET}`, 'x-embed-origin': SITE_ORIGIN },
      payload: JSON.stringify({
        submissionId: randomUUID(),
        answers: { challenge: 'not_buying', source: 'google', response: 'day_plus', urgency: 'this_month' },
        contact: { name: 'Pat Lee', email, businessName: 'Lee Plumbing', phone },
        whatsapp: consent ? { consent: true, textVersion: WHATSAPP_CONSENT_VERSION } : { consent: false },
        evidence: { ipHash: 'b'.repeat(64), userAgent: 'TestAgent/1', page: '/#/quiz' },
      }),
    });
    expect(r.statusCode).toBe(200);
    return (await h.db.query(`select id from ops.leads where contact_email=$1 and status <> 'duplicate' order by received_at desc limit 1`, [email])).rows[0].id as string;
  };
  const hook = async (payload: unknown, signature?: string) => {
    const raw = JSON.stringify(payload);
    const r = await h.app.inject({
      method: 'POST', url: '/api/webhooks/whatsapp/made-by-marq',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature ?? signMetaWebhook(FIXTURE_WHATSAPP_APP_SECRET, raw) },
      payload: raw,
    });
    return { status: r.statusCode, body: r.json() as any };
  };
  const change = (value: Record<string, unknown>, field = 'messages', phoneNumberId = FIXTURE_WHATSAPP_PHONE_NUMBER_ID) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'waba', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550001111', phone_number_id: phoneNumberId }, ...value } }] }],
  });
  const inbound = (from: string, text: string, id = `wamid.in_${randomUUID()}`, ts = Math.floor(Date.now() / 1000)) =>
    change({ contacts: [{ wa_id: from, profile: { name: 'Pat' } }], messages: [{ from, id, timestamp: String(ts), type: 'text', text: { body: text } }] });
  const status = (id: string, s: string, errors?: unknown) => change({ statuses: [{ id, status: s, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: WA_ID, ...(errors ? { errors } : {}) }] });
  const conversation = async (id = leadId) => (await owner.get(`/api/leads/${id}/whatsapp`)).body;
  const draftTemplate = async (id = leadId, params = ['Pat']) => owner.post(`/api/leads/${id}/whatsapp/drafts`, { templateId, params, idempotencyKey: `k-${randomUUID()}` });
  const approve = async (d: { id: string; payloadHash: string }, who: Session = owner) => who.post(`/api/deliveries/${d.id}/approve`, { payloadHash: d.payloadHash });
  const delivery = async (id: string) => (await h.db.query(`select * from ops.deliveries where id=$1`, [id])).rows[0];

  beforeAll(async () => {
    h = await harness({ OPS_WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN });
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    leadId = await quiz(PHONE, 'pat@lee-plumbing.example');
  });
  afterAll(async () => h?.close());

  it('answers Meta\'s webhook handshake only with the verify token', async () => {
    const get = (q: string) => h.app.inject({ method: 'GET', url: `/api/webhooks/whatsapp/made-by-marq?${q}` });
    const ok = await get(`hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1158201444`);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('1158201444');
    expect((await get('hub.mode=subscribe&hub.verify_token=wrong-token-wrong-token&hub.challenge=1')).statusCode).toBe(403);
    expect((await get(`hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=<script>`)).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: `/api/webhooks/whatsapp/nope?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1` })).statusCode).toBe(404);
  });

  it('keeps the template registry: Meta approval and owner approval are both needed, and only utility templates', async () => {
    expect((await manager.post('/api/whatsapp/templates', { name: 'quiz_follow_up', language: 'en_US', category: 'utility', bodyPreview: 'Hi {{1}}, thanks for taking the quiz.', paramCount: 1 })).status).toBe(403);
    expect((await owner.post('/api/whatsapp/templates', { name: 'quiz_follow_up', language: 'en_US', category: 'utility', bodyPreview: 'Hi {{1}}, thanks.', paramCount: 2 })).status).toBe(400);
    const t = await owner.post('/api/whatsapp/templates', { name: 'quiz_follow_up', language: 'en_US', category: 'utility', bodyPreview: 'Hi {{1}}, thanks for taking the quiz. Want to pick a time for a call?', paramCount: 1 });
    expect(t.status).toBe(200);
    templateId = t.body.id;
    const promo = await owner.post('/api/whatsapp/templates', { name: 'winter_promo', language: 'en_US', category: 'marketing', bodyPreview: 'Sale!', paramCount: 0 });

    // Not yet sendable: Meta has not approved it.
    expect((await draftTemplate()).body.code).toBe('template_not_approved');
    h.providers.state.whatsappTemplates.push({ name: 'quiz_follow_up', language: 'en_US', status: 'approved', category: 'utility' }, { name: 'winter_promo', language: 'en_US', status: 'approved', category: 'marketing' });
    expect((await owner.post('/api/whatsapp/templates/sync', {})).body).toEqual({ remote: 2, updated: 2 });
    // Meta approved; the owner has not.
    expect((await draftTemplate()).body.code).toBe('template_not_approved');
    expect((await manager.post(`/api/whatsapp/templates/${templateId}/approve`, {})).status).toBe(403);
    expect((await owner.post(`/api/whatsapp/templates/${promo.body.id}/approve`, {})).body.code).toBe('not_utility');
    expect((await owner.post(`/api/whatsapp/templates/${templateId}/approve`, {})).status).toBe(200);
    expect((await conversation()).templates.map((x: any) => x.name)).toEqual(['quiz_follow_up']);
  });

  it('sends an approved template to a consenting lead after the owner approves it', async () => {
    expect((await staff.get(`/api/leads/${leadId}/whatsapp`)).status).toBe(403);
    // Free-form text before they ever wrote: the 24-hour window is closed.
    const text = await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'Hi Pat', idempotencyKey: `k-${randomUUID()}` });
    expect(text.status).toBe(409);
    expect(text.body.code).toBe('window_closed');

    expect((await owner.post(`/api/leads/${leadId}/whatsapp/timezone`, { timezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await owner.post(`/api/leads/${leadId}/whatsapp/timezone`, { timezone: zoneWhere(true) })).status).toBe(200);
    const d = (await draftTemplate()).body;
    expect(d.status).toBe('draft');
    expect((await delivery(d.id)).payload.text).toBe('Hi Pat, thanks for taking the quiz. Want to pick a time for a call?');
    expect((await approve(d, manager)).status).toBe(400); // the owner approves each message (D-15)
    expect((await approve(d)).body.status).toBe('queued');
    await h.work();
    const sent = h.providers.state.whatsappSent;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: PHONE, template: { name: 'quiz_follow_up', language: 'en_US', params: ['Pat'] } });
    const row = await delivery(d.id);
    expect(row).toMatchObject({ status: 'sent', channel: 'whatsapp', provider_message_id: sent[0].messageId, lead_id: leadId });

    // Status webhooks: delivered, then read.
    expect((await hook(status(sent[0].messageId, 'delivered'))).status).toBe(200);
    expect((await delivery(d.id)).status).toBe('provider_confirmed');
    await hook(status(sent[0].messageId, 'read'));
    expect((await delivery(d.id)).read_at).not.toBeNull();
  });

  it('refuses an unsigned or wrongly signed webhook and ignores other phone numbers', async () => {
    const p = inbound(WA_ID, 'hello');
    expect((await hook(p, 'sha256=' + '0'.repeat(64))).status).toBe(400);
    expect((await hook(p, '')).status).toBe(400);
    const other = await hook({ ...change({ messages: [{ from: WA_ID, id: 'wamid.other', timestamp: '1', type: 'text', text: { body: 'x' } }] }, 'messages', 'someone-elses-number') });
    expect(other.body).toMatchObject({ messages: 0, ignored: 1 });
    expect((await h.db.query(`select count(*)::int as n from ops.inbound_messages`)).rows[0].n).toBe(0);
  });

  it('stores a reply on the thread, opens the 24-hour window, and dedupes retries', async () => {
    const p = inbound(WA_ID, 'Yes, Thursday works', 'wamid.reply1');
    expect((await hook(p)).body).toMatchObject({ messages: 1, duplicates: 0 });
    expect((await hook(p)).body).toMatchObject({ messages: 0, duplicates: 1 });
    const c = await conversation();
    expect(c.thread.windowOpen).toBe(true);
    expect(c.messages.filter((m: any) => m.direction === 'in').map((m: any) => m.text)).toEqual(['Yes, Thursday works']);

    // Inside the window a free-form reply can go out.
    const r = (await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'Great, I will send two times shortly.', idempotencyKey: `k-${randomUUID()}` })).body;
    await approve(r);
    await h.work();
    expect(h.providers.state.whatsappSent.at(-1)).toMatchObject({ to: PHONE, text: 'Great, I will send two times shortly.' });

    // The reply shows on the company timeline once the lead is converted.
    const conv = await owner.post(`/api/leads/${leadId}/convert`, {});
    const tl = (await owner.get(`/api/clients/${conv.body.clientId}/timeline`)).body as any[];
    expect(tl.some((e) => e.kind === 'whatsapp' && e.summary.includes('Yes, Thursday works'))).toBe(true);
    expect(tl.some((e) => e.kind === 'delivery' && e.summary === 'outreach (WhatsApp): sent')).toBe(true);
  });

  it('refuses free-form text once the window has closed, at drafting and again at sending', async () => {
    const open = (await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'Following up', idempotencyKey: `k-${randomUUID()}` })).body;
    await approve(open);
    // The window closes before the job runs (it was opened >24 h ago).
    await h.db.query(`update ops.message_threads set window_expires_at = now() - interval '1 minute' where phone_e164=$1`, [PHONE]);
    const before = h.providers.state.whatsappSent.length;
    await h.work();
    expect(h.providers.state.whatsappSent).toHaveLength(before);
    expect(await delivery(open.id)).toMatchObject({ status: 'blocked', last_error: 'The 24-hour window closed before sending: send an approved template instead.' });
    const late = await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'Still there?', idempotencyKey: `k-${randomUUID()}` });
    expect(late.body.code).toBe('window_closed');
    // A template is still allowed.
    expect((await draftTemplate()).status).toBe(200);
  });

  it('defers a send outside 8 AM–9 PM recipient time instead of sending it', async () => {
    await owner.post(`/api/leads/${leadId}/whatsapp/timezone`, { timezone: zoneWhere(false) });
    const d = (await draftTemplate()).body;
    await approve(d);
    const before = h.providers.state.whatsappSent.length;
    await h.work();
    expect(h.providers.state.whatsappSent).toHaveLength(before);
    const row = await delivery(d.id);
    expect(row.status).toBe('queued');
    expect(row.deferred_until).not.toBeNull();
    expect(row.deferred_until.getTime()).toBeGreaterThan(Date.now());
    const job = (await h.db.query(`select status, run_after from ops.outbox_jobs where kind='delivery.send' and payload->>'deliveryId'=$1 and status='pending'`, [d.id])).rows;
    expect(job).toHaveLength(1);
    expect(job[0].run_after.getTime()).toBe(row.deferred_until.getTime());
    expect((await conversation()).quietHours.insideNow).toBe(false);
  });

  it('STOP suppresses every future send, including one already queued', async () => {
    const queued = (await h.db.query(`select id from ops.deliveries where channel='whatsapp' and status='queued'`)).rows;
    expect(queued).toHaveLength(1);
    const pendingDraft = (await draftTemplate()).body;
    expect((await hook(inbound(WA_ID, 'STOP'))).body).toMatchObject({ messages: 1, optOuts: 1 });

    const sup = (await h.db.query(`select * from ops.consents where channel='whatsapp' and kind='suppression' and phone_e164=$1`, [PHONE])).rows;
    expect(sup).toHaveLength(1);
    expect(sup[0].source).toBe('whatsapp_keyword');
    expect((await delivery(queued[0].id)).status).toBe('blocked');
    expect((await delivery(pendingDraft.id)).status).toBe('blocked');
    expect((await h.db.query(`select count(*)::int as n from ops.outbox_jobs where kind='delivery.send' and status='pending' and payload->>'deliveryId'=$1`, [queued[0].id])).rows[0].n).toBe(0);
    const c = await conversation();
    expect(c.permission).toMatchObject({ allowed: false, reason: 'They opted out of WhatsApp messages.' });
    expect(c.thread.state).toBe('opted_out');
    expect(c.messages.find((m: any) => m.text === 'STOP').intent).toBe('opt_out');

    expect((await draftTemplate()).body.code).toBe('no_consent');
    // Even a message they send afterwards does not reopen sending.
    await hook(inbound(WA_ID, 'one more question'));
    expect((await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'Sure', idempotencyKey: `k-${randomUUID()}` })).body.code).toBe('no_consent');

    // A new consent through the website, given after the STOP, is their current choice.
    await quiz(PHONE, 'pat@lee-plumbing.example');
    expect((await conversation()).permission.allowed).toBe(true);
  });

  it('treats Meta\'s user_preferences "stop" as an opt-out, and "resume" as nothing', async () => {
    const phone = '+18015550177';
    const other = await quiz(phone, 'sam@example.test');
    await hook(change({ user_preferences: [{ wa_id: phone.slice(1), detail: 'User requested to resume marketing messages', category: 'marketing_messages', value: 'resume', timestamp: 1765000000 }] }, 'user_preferences'));
    expect((await conversation(other)).permission.allowed).toBe(true);
    const stop = change({ user_preferences: [{ wa_id: phone.slice(1), detail: 'User requested to stop marketing messages', category: 'marketing_messages', value: 'stop', timestamp: 1765000100 }] }, 'user_preferences');
    expect((await hook(stop)).body).toMatchObject({ optOuts: 1 });
    expect((await hook(stop)).body).toMatchObject({ optOuts: 0, duplicates: 1 });
    expect((await conversation(other)).permission.allowed).toBe(false);
  });

  it('never messages a lead without WhatsApp consent, and an owner-recorded opt-out blocks too', async () => {
    const noConsent = await quiz('+18015550155', 'lou@example.test', false);
    expect((await owner.post(`/api/leads/${noConsent}/whatsapp/drafts`, { templateId, params: ['Lou'], idempotencyKey: `k-${randomUUID()}` })).body.code).toBe('no_consent');

    const phone = '+18015550166';
    const l = await quiz(phone, 'kim@example.test');
    await owner.post(`/api/leads/${l}/whatsapp/timezone`, { timezone: zoneWhere(true) });
    const d = (await owner.post(`/api/leads/${l}/whatsapp/drafts`, { templateId, params: ['Kim'], idempotencyKey: `k-${randomUUID()}` })).body;
    expect((await owner.post(`/api/leads/${l}/whatsapp/opt-out`, { reason: 'Asked by phone not to be messaged' })).status).toBe(200);
    expect((await approve(d)).body.code).toBe('bad_state'); // blocked by the opt-out
    expect((await delivery(d.id)).status).toBe('blocked');
  });

  it('keeps an approved message unsent while OPS_FLAG_WHATSAPP is off', async () => {
    const phone = '+18015550188';
    const l = await quiz(phone, 'ana@example.test');
    await owner.post(`/api/leads/${l}/whatsapp/timezone`, { timezone: zoneWhere(true) });
    const d = (await owner.post(`/api/leads/${l}/whatsapp/drafts`, { templateId, params: ['Ana'], idempotencyKey: `k-${randomUUID()}` })).body;
    h.cfg.flags.whatsapp = false;
    try {
      const r = await approve(d);
      expect(r.body).toMatchObject({ status: 'approved', note: 'WhatsApp sending is off (OPS_FLAG_WHATSAPP).' });
      const before = h.providers.state.whatsappSent.length;
      await h.work();
      expect(h.providers.state.whatsappSent).toHaveLength(before);
    } finally {
      h.cfg.flags.whatsapp = true;
    }
  });

  it('marks a delivery failed from a failed status webhook', async () => {
    const phone = '+18015550199';
    const l = await quiz(phone, 'joe@example.test');
    await owner.post(`/api/leads/${l}/whatsapp/timezone`, { timezone: zoneWhere(true) });
    const d = (await owner.post(`/api/leads/${l}/whatsapp/drafts`, { templateId, params: ['Joe'], idempotencyKey: `k-${randomUUID()}` })).body;
    await approve(d);
    await h.work();
    const sent = await delivery(d.id);
    expect(sent.status).toBe('sent');
    await hook(status(sent.provider_message_id, 'failed', [{ code: 131026, title: 'Message undeliverable' }]));
    expect(await delivery(d.id)).toMatchObject({ status: 'failed', provider_error: '131026 Message undeliverable' });
  });
});
