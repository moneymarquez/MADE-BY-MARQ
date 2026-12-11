import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, INTAKE_BROKER_SECRET, SITE_ORIGIN, type Harness, type Session } from './harness';
import { WHATSAPP_CONSENT_VERSION } from '../../worker/lib/quiz';
import { FIXTURE_WHATSAPP_APP_SECRET, FIXTURE_WHATSAPP_PHONE_NUMBER_ID, signMetaWebhook } from '../../server/ops/providers';
import { insideHours } from '../../server/ops/messaging';
import { AUTO_AFTER_HANDOFFS, MAX_OFFERS, SCRIPT, autoRefusal, choiceOf, decide, isReschedule, type Machine } from '../../server/ops/qualification';
import { testConfig } from './harness';

// Issue #22 (DEV-054): the WhatsApp qualification script. Fixture
// providers only; nothing here reaches the network.

const at = (state: Machine['state'], over: Partial<Machine> = {}): Machine => ({ state, questionIndex: 0, stalledFrom: null, offersMade: 1, ...over });

describe('qualification transitions (pure)', () => {
  it('invited: yes starts the questions, anything else waits for the owner', () => {
    for (const t of ['Yes', 'yes!', 'ok', 'Sí', 'hola', 'Continue on WhatsApp']) expect(decide(at('invited'), t), t).toMatchObject({ kind: 'ask', index: 0 });
    expect(decide(at('invited'), 'How much does it cost?')).toMatchObject({ kind: 'owner', reason: 'Unexpected reply to the invitation' });
  });

  it('qualifying: a number or the exact wording answers; the third answer leads to the offer', () => {
    expect(decide(at('qualifying'), '2')).toEqual({ kind: 'ask', index: 1, answer: { key: 'goal', value: SCRIPT[0].options[1] }, reason: 'Answered question 1' });
    expect(decide(at('qualifying', { questionIndex: 1 }), ' paper or SPREADSHEETS. ')).toMatchObject({ kind: 'ask', index: 2, answer: { key: 'tracking', value: 'Paper or spreadsheets' } });
    expect(decide(at('qualifying', { questionIndex: 2 }), '#4')).toMatchObject({ kind: 'offer', answer: { key: 'budget', value: 'Not sure yet' } });
    expect(decide(at('qualifying'), 'option 3')).toMatchObject({ kind: 'ask', index: 1 });
  });

  it('qualifying: an unexpected answer is never answered automatically', () => {
    for (const t of ['7', 'maybe the second one?', 'Can you call me instead?', '']) {
      expect(decide(at('qualifying', { questionIndex: 1 }), t), t).toMatchObject({ kind: 'owner', reason: 'Unexpected answer to question 2' });
    }
  });

  it('offering: 1 or 2 books, "other times" re-offers up to the limit, else the owner', () => {
    expect(decide(at('offering'), '1')).toMatchObject({ kind: 'book', choice: 0 });
    expect(decide(at('offering'), '2.')).toMatchObject({ kind: 'book', choice: 1 });
    for (const t of ['other times', 'Neither works', 'none', '3', 'can\'t make it', 'otro horario']) expect(decide(at('offering'), t), t).toMatchObject({ kind: 'reoffer' });
    expect(decide(at('offering', { offersMade: MAX_OFFERS }), 'other times')).toMatchObject({ kind: 'owner', reason: 'Asked for other times again' });
    expect(decide(at('offering'), 'Tuesday afternoon?')).toMatchObject({ kind: 'owner', reason: 'Unexpected reply to the offered times' });
  });

  it('booked and handed off: a reschedule request goes to the owner; other replies just land on the thread', () => {
    for (const s of ['booked', 'handed_off'] as const) {
      expect(decide(at(s), 'Can we reschedule?')).toMatchObject({ kind: 'owner', reason: 'Asked to reschedule the call' });
      expect(decide(at(s), 'Thanks, see you then!')).toEqual({ kind: 'ignore' });
      expect(decide(at(s), '1')).toEqual({ kind: 'ignore' }); // a second pick never books twice
    }
  });

  it('stalled answers as the step it stalled in; opted_out never moves', () => {
    expect(decide(at('stalled', { stalledFrom: 'qualifying', questionIndex: 2 }), '1')).toMatchObject({ kind: 'offer' });
    expect(decide(at('stalled', { stalledFrom: 'invited' }), 'yes')).toMatchObject({ kind: 'ask', index: 0 });
    expect(decide(at('opted_out'), 'yes')).toEqual({ kind: 'ignore' });
  });

  it('parses choices strictly', () => {
    expect(choiceOf('5', ['a', 'b'])).toBeNull();
    expect(choiceOf('1 and 2', ['a', 'b'])).toBeNull();
    expect(choiceOf('B', ['a', 'b'])).toBe(1);
    expect(isReschedule('Something came up, can we move the call?')).toBe(true);
    expect(isReschedule('Great, see you Tuesday')).toBe(false);
  });

  it('refuses auto mode on staging and before 20 approved handoffs (D-15)', () => {
    const prod = { ...testConfig(), environment: 'production' as const };
    expect(autoRefusal({ ...prod, environment: 'staging' }, 500)).toMatch(/Staging always approves/);
    expect(autoRefusal(prod, AUTO_AFTER_HANDOFFS - 1)).toMatch(/after 20 real leads/);
    expect(autoRefusal(prod, AUTO_AFTER_HANDOFFS)).toBeNull();
  });
});

/** An Etc/GMT zone whose local time is inside 8 AM–9 PM now and for the
 *  next 20 minutes, so sends are not deferred whenever CI runs. */
function zoneInside(): string {
  for (let off = -12; off <= 14; off++) {
    const tz = off === 0 ? 'Etc/GMT' : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`;
    if (insideHours(new Date(), [tz]) && insideHours(new Date(Date.now() + 20 * 60_000), [tz])) return tz;
  }
  throw new Error('no zone');
}

interface Ctx { h: Harness; owner: Session }

function helpers(x: () => Ctx) {
  const quiz = async (phone: string, email: string, o: { consent?: boolean; urgency?: string; name?: string } = {}) => {
    const { h } = x();
    const r = await h.app.inject({
      method: 'POST', url: '/api/intake/quiz',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${INTAKE_BROKER_SECRET}`, 'x-embed-origin': SITE_ORIGIN },
      payload: JSON.stringify({
        submissionId: randomUUID(),
        answers: { challenge: 'not_buying', source: 'google', response: 'day_plus', urgency: o.urgency ?? 'this_month' },
        contact: { name: o.name ?? 'Pat Lee', email, businessName: `Biz ${email.split('@')[0]}`, phone },
        whatsapp: o.consent === false ? { consent: false } : { consent: true, textVersion: WHATSAPP_CONSENT_VERSION },
        evidence: { ipHash: 'b'.repeat(64), userAgent: 'TestAgent/1', page: '/#/quiz' },
      }),
    });
    expect(r.statusCode).toBe(200);
    return (await h.db.query(`select id from ops.leads where contact_email=$1 and status <> 'duplicate' order by received_at desc limit 1`, [email])).rows[0].id as string;
  };
  const reply = async (phone: string, text: string, id = `wamid.in_${randomUUID()}`) => {
    const { h } = x();
    const wa = phone.slice(1);
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550001111', phone_number_id: FIXTURE_WHATSAPP_PHONE_NUMBER_ID },
        contacts: [{ wa_id: wa, profile: { name: 'Pat' } }], messages: [{ from: wa, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }],
    });
    const r = await h.app.inject({ method: 'POST', url: '/api/webhooks/whatsapp/made-by-marq', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(FIXTURE_WHATSAPP_APP_SECRET, raw) }, payload: raw });
    expect(r.statusCode).toBe(200);
    await h.work();
    return id;
  };
  const q = async (leadId: string) => (await x().h.db.query(`select * from ops.lead_qualifications where lead_id=$1`, [leadId])).rows[0];
  const outbound = async (leadId: string) => (await x().h.db.query(`select id, status, payload, payload_hash, last_error, idempotency_key from ops.deliveries where lead_id=$1 and channel='whatsapp' order by created_at, idempotency_key`, [leadId])).rows;
  /** The owner approves every scripted draft (approve mode), then the outbox runs. */
  const approveDrafts = async (leadId: string) => {
    const { h, owner } = x();
    const drafts = (await outbound(leadId)).filter((d) => d.status === 'draft');
    for (const d of drafts) expect((await owner.post(`/api/deliveries/${d.id}/approve`, { payloadHash: d.payload_hash })).status).toBe(200);
    await h.work();
    return drafts.length;
  };
  const dueNow = async (kind: string, qualificationId: string) => {
    await x().h.db.query(`update ops.outbox_jobs set run_after=now() where kind=$1 and status='pending' and payload->>'qualificationId'=$2`, [kind, qualificationId]);
    await x().h.work();
  };
  return { quiz, reply, q, outbound, approveDrafts, dueNow };
}

async function setupTemplates(h: Harness, owner: Session) {
  const inv = await owner.post('/api/whatsapp/templates', { name: 'qualification_invite', language: 'en_US', category: 'utility', bodyPreview: 'Hi {{1}}, thanks for taking the quiz. Can we ask 3 quick questions here to set up a call? Reply YES to start, or STOP to opt out.', paramCount: 1 });
  const nudge = await owner.post('/api/whatsapp/templates', { name: 'qualification_nudge', language: 'en_US', category: 'utility', bodyPreview: 'Just checking in about your quiz. Reply here whenever you are ready, or STOP to opt out.', paramCount: 0 });
  h.providers.state.whatsappTemplates.push(
    { name: 'qualification_invite', language: 'en_US', status: 'approved', category: 'utility' },
    { name: 'qualification_nudge', language: 'en_US', status: 'approved', category: 'utility' });
  await owner.post('/api/whatsapp/templates/sync', {});
  for (const t of [inv, nudge]) expect((await owner.post(`/api/whatsapp/templates/${t.body.id}/approve`, {})).status).toBe(200);
}

describeDb('qualification script (issue #22)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  const { quiz, reply, q, outbound, approveDrafts, dueNow } = helpers(() => ({ h, owner }));
  const tz = zoneInside();
  const setTz = async (leadId: string) => expect((await owner.post(`/api/leads/${leadId}/whatsapp/timezone`, { timezone: tz })).status).toBe(200);
  const settings = { enabled: true, mode: 'approve', inviteTemplate: 'qualification_invite', nudgeTemplate: 'qualification_nudge', templateLanguage: 'en_US', organizerMembershipId: null };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    await setupTemplates(h, owner);
  });
  afterAll(async () => h?.close());

  it('keeps the settings to the owner and refuses auto mode until D-15 allows it', async () => {
    expect((await manager.put('/api/qualification/settings', settings)).status).toBe(403);
    // (Switching to auto needs a fresh step-up; this login is one.)
    const r = await owner.put('/api/qualification/settings', { ...settings, mode: 'auto' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('auto_refused');
    const ok = await owner.put('/api/qualification/settings', settings);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ enabled: true, mode: 'approve', autoAllowed: false, approvedHandoffs: 0 });
    expect((await manager.get('/api/qualification/settings')).body.script).toHaveLength(3);
  });

  it('runs quiz → template → 3 answers → engagement draft → two slots → pick → Meet event → close → handoff, every message approved', async () => {
    const PHONE = '+18015550201';
    const leadId = await quiz(PHONE, 'pat@happy.example');
    await setTz(leadId);
    await h.work(); // qualification.start
    let row = await q(leadId);
    expect(row).toMatchObject({ state: 'invited', mode: 'approve', script_version: 'qual-v1' });

    // Approve mode: the invitation is a draft until the owner approves it.
    let out = await outbound(leadId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: 'draft' });
    expect(out[0].payload.whatsapp.template).toEqual({ name: 'qualification_invite', language: 'en_US', params: ['Pat'] });
    expect(h.providers.state.whatsappSent.filter((m) => m.to === PHONE)).toHaveLength(0);
    // Managers cannot approve outreach; the owner can.
    expect((await manager.post(`/api/deliveries/${out[0].id}/approve`, { payloadHash: out[0].payload_hash })).status).toBe(400);
    expect(await approveDrafts(leadId)).toBe(1);
    expect(h.providers.state.whatsappSent.filter((m) => m.to === PHONE)).toHaveLength(1);

    await reply(PHONE, 'Yes');
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'qualifying', question_index: 0 });
    out = await outbound(leadId);
    expect(out.at(-1).payload.text).toContain('Three quick questions');
    expect(out.at(-1).payload.text).toContain('Question 1 of 3');
    await approveDrafts(leadId);

    await reply(PHONE, '2');
    await approveDrafts(leadId);
    await reply(PHONE, 'Paper or spreadsheets');
    await approveDrafts(leadId);
    expect((await q(leadId)).question_index).toBe(2);
    await reply(PHONE, '4');

    row = await q(leadId);
    expect(row.state).toBe('offering');
    expect(row.answers).toEqual({ goal: SCRIPT[0].options[1], tracking: 'Paper or spreadsheets', budget: 'Not sure yet' });
    expect(row.engagement_id).not.toBeNull();
    expect(row.project_draft).toMatchObject({ status: 'draft', answers: row.answers });
    expect(row.project_draft.analysis.summary).toMatch(/Fixture analysis/);
    // The lead became a company with an open engagement and a draft note.
    const lead = (await h.db.query(`select status, client_id, engagement_id from ops.leads where id=$1`, [leadId])).rows[0];
    expect(lead).toMatchObject({ status: 'converted', engagement_id: row.engagement_id });
    const note = (await h.db.query(`select body from ops.notes where engagement_id=$1`, [row.engagement_id])).rows;
    expect(note).toHaveLength(1);
    expect(note[0].body).toMatch(/^Draft project summary/);
    const holds = (await h.db.query(`select starts_at from ops.slot_holds where offer_id=$1 and status='held' order by starts_at`, [row.offer_id])).rows;
    expect(holds).toHaveLength(2);
    out = await outbound(leadId);
    expect(out.at(-1).payload.text).toMatch(/Two times for a \d+-minute Google Meet call:\n1\) .+\n2\) .+\nReply 1 or 2/);
    await approveDrafts(leadId);

    await reply(PHONE, '1');
    row = await q(leadId);
    expect(row.state).toBe('booked');
    const appt = (await h.db.query(`select * from ops.appointments where id=$1`, [row.appointment_id])).rows[0];
    expect(appt.starts_at.getTime()).toBe(holds[0].starts_at.getTime());
    // OPS_FLAG_CALENDAR is on here: the calendar job reserved the event.
    // The handoff waits for the calendar job, retrying until it confirms.
    for (let i = 0; i < 3 && (await q(leadId)).state === 'booked'; i++) await dueNow('qualification.after_booking', row.id);
    const confirmed = (await h.db.query(`select status, conference_url, external_id from ops.appointments where id=$1`, [row.appointment_id])).rows[0];
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.conference_url).toMatch(/^https:\/\/meet\.fixture\.invalid\//);
    row = await q(leadId);
    expect(row.state).toBe('handed_off');
    out = await outbound(leadId);
    expect(out.at(-1).payload.text).toContain('We have enough to hop on the call');
    expect(out.at(-1).payload.text).toContain(confirmed.conference_url);
    await approveDrafts(leadId);
    await h.work();
    const mail = h.providers.state.sentEmails.find((e) => e.subject === `Call booked: Biz pat`);
    expect(mail?.to).toBe('owner@example.test');
    expect(mail?.text).not.toContain(PHONE);

    // Every message went out after the owner approved it, and every one is on the timeline.
    const sent = h.providers.state.whatsappSent.filter((m) => m.to === PHONE);
    expect(sent).toHaveLength(6); // invite, q1, q2, q3, offer, close
    const tl = (await owner.get(`/api/clients/${lead.client_id}/timeline`)).body as any[];
    expect(tl.filter((e) => e.kind === 'whatsapp')).toHaveLength(5);
    expect(tl.filter((e) => e.kind === 'delivery' && e.summary === 'outreach (WhatsApp): sent')).toHaveLength(6);
    const states = tl.filter((e) => e.kind === 'qualification').map((e) => e.summary).reverse();
    expect(states.some((s) => s.includes('invited → qualifying'))).toBe(true);
    expect(states.some((s) => s.includes('qualifying → offering'))).toBe(true);
    expect(states.some((s) => s.includes('offering → booked'))).toBe(true);
    expect(states.at(-1)).toContain('booked → handed_off');

    // A second "1" after booking books nothing more; a reschedule request goes to the owner.
    await reply(PHONE, '1');
    expect((await h.db.query(`select count(*)::int as n from ops.appointments where engagement_id=$1`, [row.engagement_id])).rows[0].n).toBe(1);
    const before = (await outbound(leadId)).length;
    await reply(PHONE, 'Something came up, can we reschedule?');
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'handed_off', needs_owner: 'Asked to reschedule the call' });
    expect(await outbound(leadId)).toHaveLength(before); // nothing automatic
    const view = (await owner.post(`/api/leads/${leadId}/qualification/reoffer`, {})).body;
    expect(view.qualification).toMatchObject({ state: 'offering', needsOwner: null });
    expect((await h.db.query(`select status from ops.appointments where id=$1`, [appt.id])).rows[0].status).toBe('cancelled');
    expect(view.offered).toHaveLength(2);
  });

  it('flags an unexpected answer for the owner, who can record the answer and continue', async () => {
    const PHONE = '+18015550202';
    const leadId = await quiz(PHONE, 'sam@flag.example', { name: 'Sam Ray' });
    await setTz(leadId);
    await h.work();
    await approveDrafts(leadId);
    await reply(PHONE, 'ok');
    await approveDrafts(leadId);
    const n = (await outbound(leadId)).length;
    await reply(PHONE, 'Honestly a bit of everything? What does it cost?');
    let row = await q(leadId);
    expect(row).toMatchObject({ state: 'qualifying', question_index: 0, needs_owner: 'Unexpected answer to question 1' });
    expect(await outbound(leadId)).toHaveLength(n);
    await h.work();
    expect(h.providers.state.sentEmails.some((e) => e.subject === 'Needs you: Biz sam')).toBe(true);
    // A free-form reply from the owner is a normal approval-bound draft.
    const d = await owner.post(`/api/leads/${leadId}/whatsapp/drafts`, { text: 'It depends on scope; we cover that on the call. Which one matters most first?', idempotencyKey: `k-${randomUUID()}` });
    expect(d.body.status).toBe('draft');
    expect((await manager.post(`/api/leads/${leadId}/qualification/answer`, { questionIndex: 1, choice: 0 })).status).toBe(409);
    const v = await manager.post(`/api/leads/${leadId}/qualification/answer`, { questionIndex: 0, choice: 3 });
    expect(v.status).toBe(200);
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'qualifying', question_index: 1, needs_owner: null });
    expect(row.answers).toEqual({ goal: SCRIPT[0].options[3] });
  });

  it('nudges once after 24 hours without a reply (template, window closed), then stalls; a later reply resumes', async () => {
    const PHONE = '+18015550203';
    const leadId = await quiz(PHONE, 'kim@quiet.example', { name: 'Kim' });
    await setTz(leadId);
    await h.work();
    await approveDrafts(leadId);
    let row = await q(leadId);
    const timer = (await h.db.query(`select payload, run_after from ops.outbox_jobs where kind='qualification.timer' and status='pending' and payload->>'qualificationId'=$1`, [row.id])).rows;
    expect(timer).toHaveLength(1);
    expect(timer[0].payload).toMatchObject({ step: 'nudge', version: row.version });
    expect(timer[0].run_after.getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);

    await dueNow('qualification.timer', row.id);
    row = await q(leadId);
    expect(row.state).toBe('invited');
    expect(row.nudged_at).not.toBeNull();
    const out = await outbound(leadId);
    expect(out.at(-1).payload.whatsapp.template).toEqual({ name: 'qualification_nudge', language: 'en_US', params: [] });
    // The same nudge job again (a replay) does nothing: one nudge only.
    await h.db.query(`update ops.outbox_jobs set status='pending', run_after=now() where kind='qualification.timer' and payload->>'step'='nudge' and payload->>'qualificationId'=$1`, [row.id]);
    await h.work();
    expect(await outbound(leadId)).toHaveLength(out.length);

    await dueNow('qualification.timer', row.id); // the stall timer
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'stalled', stalled_from: 'invited' });

    // Any reply wakes it up at its step; one the script cannot read goes to the owner.
    await reply(PHONE, 'yes sorry, was busy');
    expect(await q(leadId)).toMatchObject({ state: 'invited', stalled_from: null, needs_owner: 'Unexpected reply to the invitation' });
    await reply(PHONE, 'yes');
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'qualifying', question_index: 0, stalled_from: null });
  });

  it('re-offers fresh times on "other times" and when the picked time was taken', async () => {
    const PHONE = '+18015550204';
    const leadId = await quiz(PHONE, 'lou@busy.example', { name: 'Lou' });
    await setTz(leadId);
    await h.work();
    await approveDrafts(leadId);
    for (const t of ['yes', '1', '1', '1']) await reply(PHONE, t);
    let row = await q(leadId);
    expect(row).toMatchObject({ state: 'offering', offers_made: 1 });
    const first = row.offer_id;

    await reply(PHONE, 'neither works for me');
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'offering', offers_made: 2 });
    expect(row.offer_id).not.toBe(first);
    expect((await h.db.query(`select count(*)::int as n from ops.slot_holds where offer_id=$1 and status='held'`, [first])).rows[0].n).toBe(0);

    // Something lands on the organizer's calendar at time 1 before they pick it.
    const hold = (await h.db.query(`select starts_at, ends_at from ops.slot_holds where offer_id=$1 order by starts_at limit 1`, [row.offer_id])).rows[0];
    h.providers.state.busy.set(owner.membershipId, [{ start: hold.starts_at, end: hold.ends_at }]);
    await reply(PHONE, '1');
    row = await q(leadId);
    expect(row).toMatchObject({ state: 'offering', offers_made: 3, appointment_id: null });
    expect((await outbound(leadId)).at(-1).payload.text).toMatch(/^Sorry, that time was just taken/);
    h.providers.state.busy.delete(owner.membershipId);
  });

  it('books once under a double pick (two quick replies) and stops everything on STOP', async () => {
    const PHONE = '+18015550205';
    const leadId = await quiz(PHONE, 'dee@double.example', { name: 'Dee' });
    await setTz(leadId);
    await h.work();
    await approveDrafts(leadId);
    for (const t of ['yes', '1', '1', '1']) await reply(PHONE, t);
    // Both replies arrive before the outbox runs.
    const { h: hh } = { h };
    const id1 = `wamid.in_${randomUUID()}`;
    const id2 = `wamid.in_${randomUUID()}`;
    for (const [id, text] of [[id1, '2'], [id2, '2']]) {
      const wa = PHONE.slice(1);
      const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: FIXTURE_WHATSAPP_PHONE_NUMBER_ID }, messages: [{ from: wa, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] });
      await hh.app.inject({ method: 'POST', url: '/api/webhooks/whatsapp/made-by-marq', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(FIXTURE_WHATSAPP_APP_SECRET, raw) }, payload: raw });
    }
    await h.work();
    await h.work();
    const row = await q(leadId);
    expect(row.state).toBe('booked');
    expect((await h.db.query(`select count(*)::int as n from ops.appointments where engagement_id=$1`, [row.engagement_id])).rows[0].n).toBe(1);

    // STOP: opted_out at once; unsent messages blocked; timers cancelled; later replies ignored.
    const pending = (await outbound(leadId)).filter((d) => d.status === 'draft').length;
    expect(pending).toBeGreaterThan(0);
    await reply(PHONE, 'STOP');
    const after = await q(leadId);
    expect(after.state).toBe('opted_out');
    expect((await outbound(leadId)).filter((d) => d.status === 'draft')).toHaveLength(0);
    expect((await h.db.query(`select count(*)::int as n from ops.outbox_jobs where kind like 'qualification.%' and kind <> 'qualification.notify_owner' and status='pending' and payload->>'qualificationId'=$1`, [row.id])).rows[0].n).toBe(0);
    const n = (await outbound(leadId)).length;
    await reply(PHONE, 'actually 1');
    expect((await q(leadId)).state).toBe('opted_out');
    expect(await outbound(leadId)).toHaveLength(n);
    expect((await owner.post(`/api/leads/${leadId}/qualification/resume`, {})).status).toBe(409);
  });

  it('opts out at any step, including before the first answer', async () => {
    const PHONE = '+18015550206';
    const leadId = await quiz(PHONE, 'ola@early.example');
    await setTz(leadId);
    await h.work();
    await reply(PHONE, 'Baja');
    expect((await q(leadId)).state).toBe('opted_out');
    expect((await outbound(leadId)).map((d) => d.status)).toEqual(['blocked']);
  });

  it('never starts without consent, for "just exploring" leads, or for practice leads', async () => {
    const noConsent = await quiz('+18015550207', 'no@consent.example', { consent: false });
    const exploring = await quiz('+18015550208', 'just@looking.example', { urgency: 'exploring' });
    await h.work();
    expect(await q(noConsent)).toBeUndefined();
    expect(await q(exploring)).toBeUndefined();
    expect((await owner.post(`/api/leads/${noConsent}/qualification/start`, {})).body.code).toBe('no_consent');
    const demo = await owner.post('/api/leads', { businessName: 'Practice Co', contactName: 'Prax', contactPhone: '+18015550209', isDemo: true });
    expect((await owner.post(`/api/leads/${demo.body.id}/qualification/start`, {})).body.code).toBe('practice');
    // The owner can still start a "just exploring" lead by hand.
    const v = await manager.post(`/api/leads/${exploring}/qualification/start`, {});
    expect(v.status).toBe(200);
    expect(v.body.qualification).toMatchObject({ state: 'invited' });
  });

  it('lets the team stop the script, resume it with one message, and clear a flag', async () => {
    const PHONE = '+18015550211';
    const leadId = await quiz(PHONE, 'max@manual.example', { name: 'Max' });
    await setTz(leadId);
    await h.work();
    await approveDrafts(leadId);
    const stop = await manager.post(`/api/leads/${leadId}/qualification/stop`, { reason: 'Calling them directly' });
    expect(stop.body.qualification).toMatchObject({ state: 'stalled', stalledFrom: 'invited' });
    expect(stop.body.transitions[0].reason).toBe('Stopped by the team: Calling them directly');
    expect((await manager.post(`/api/leads/${leadId}/qualification/stop`, { reason: 'again' })).status).toBe(409);
    const n = (await outbound(leadId)).length;
    // The window never opened (they have not written), so resuming uses the invitation template.
    const res = await manager.post(`/api/leads/${leadId}/qualification/resume`, {});
    expect(res.body.qualification).toMatchObject({ state: 'invited', stalledFrom: null });
    const out = await outbound(leadId);
    expect(out).toHaveLength(n + 1);
    expect(out.at(-1)).toMatchObject({ status: 'draft' });
    expect(out.at(-1).payload.whatsapp.template.name).toBe('qualification_invite');
    await reply(PHONE, 'Who is this?');
    expect((await q(leadId)).needs_owner).toBe('Unexpected reply to the invitation');
    const d = await owner.post(`/api/leads/${leadId}/qualification/dismiss`, {});
    expect(d.body.qualification).toMatchObject({ state: 'invited', needsOwner: null });
  });

  it('starts with the first question when a consenting quiz lead writes first ("Continue on WhatsApp")', async () => {
    await owner.put('/api/qualification/settings', { ...settings, enabled: false });
    const PHONE = '+18015550210';
    const leadId = await quiz(PHONE, 'wren@first.example', { name: 'Wren' });
    await h.work();
    expect(await q(leadId)).toBeUndefined(); // disabled: no automatic start
    await owner.put('/api/qualification/settings', settings);
    await reply(PHONE, 'Hi!');
    const row = await q(leadId);
    expect(row).toMatchObject({ state: 'qualifying', question_index: 0 });
    const out = await outbound(leadId);
    expect(out).toHaveLength(1);
    expect(out[0].payload.whatsapp.text).toMatch(/^Hi Wren! Thanks for taking the quiz/);
  });
});

describeDb('qualification script with OPS_FLAG_WHATSAPP off', () => {
  let h: Harness;
  let owner: Session;
  const { quiz, reply, q, outbound } = helpers(() => ({ h, owner }));

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_WHATSAPP: '' });
    owner = await h.user('owner@example.test', 'owner');
    await setupTemplates(h, owner);
    // Auto mode (set directly: the API refuses it before 20 handoffs).
    await h.db.query(`insert into ops.qualification_settings (organization_id, enabled, mode, invite_template, nudge_template) values ($1, true, 'auto', 'qualification_invite', 'qualification_nudge')`, [h.orgId]);
  });
  afterAll(async () => h?.close());

  it('sends nothing in auto mode or after an approval while the flag is off', async () => {
    const PHONE = '+18015550301';
    const leadId = await quiz(PHONE, 'flag@off.example');
    await h.work();
    expect((await q(leadId)).mode).toBe('auto');
    let out = await outbound(leadId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: 'approved', last_error: 'WhatsApp sending is off (OPS_FLAG_WHATSAPP).' });
    await reply(PHONE, 'yes');
    out = await outbound(leadId);
    expect(out).toHaveLength(2);
    expect(out.every((d) => d.status === 'approved')).toBe(true);
    expect((await owner.post(`/api/deliveries/${out[1].id}/approve`, { payloadHash: out[1].payload_hash })).body.status).toBe('approved');
    await h.work();
    expect(h.providers.state.whatsappSent).toHaveLength(0);
    expect((await h.db.query(`select count(*)::int as n from ops.outbox_jobs where kind='delivery.send'`)).rows[0].n).toBe(0);
  });
});

describeDb('qualification script in auto mode (fixed script only)', () => {
  let h: Harness;
  let owner: Session;
  const { quiz, reply, q, outbound } = helpers(() => ({ h, owner }));

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    await setupTemplates(h, owner);
    await h.db.query(`insert into ops.qualification_settings (organization_id, enabled, mode, invite_template, nudge_template) values ($1, true, 'auto', 'qualification_invite', 'qualification_nudge')`, [h.orgId]);
  });
  afterAll(async () => h?.close());

  it('sends the fixed script without a click, but never answers an unexpected reply', async () => {
    const PHONE = '+18015550401';
    const leadId = await quiz(PHONE, 'auto@mode.example');
    await h.work(); // starts: the invitation is queued at once
    await h.db.query(`update ops.message_threads set timezone=$2 where phone_e164=$1`, [PHONE, zoneInside()]);
    await h.work(); // sends it
    expect(h.providers.state.whatsappSent.map((m) => m.template?.name ?? 'text')).toEqual(['qualification_invite']);
    const appr = (await h.db.query(`select a.status, a.requested_by_kind, a.reason from ops.approvals a join ops.deliveries d on d.approval_id=a.id where d.lead_id=$1`, [leadId])).rows;
    expect(appr[0]).toMatchObject({ status: 'approved', requested_by_kind: 'system', reason: 'Fixed qualification script, auto mode (D-15)' });
    await reply(PHONE, 'yes');
    await h.work();
    expect(h.providers.state.whatsappSent.at(-1)?.text).toContain('Question 1 of 3');
    const n = h.providers.state.whatsappSent.length;
    const d = (await outbound(leadId)).length;
    await reply(PHONE, 'What do you charge for a website?');
    await h.work();
    expect(h.providers.state.whatsappSent).toHaveLength(n);
    expect(await outbound(leadId)).toHaveLength(d);
    expect((await q(leadId)).needs_owner).toBe('Unexpected answer to question 1');
  });
});
