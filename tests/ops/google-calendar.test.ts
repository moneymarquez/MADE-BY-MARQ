import { describe, expect, it } from 'vitest';
import { loadOpsConfig } from '../../server/ops/config';
import { buildProviders, ProviderError } from '../../server/ops/providers';
import { googleEventId, GOOGLE_SCOPES, type CalendarCredentials } from '../../server/ops/google';
import { openSecret, sealSecret } from '../../server/ops/crypto';
import { candidateSlots, pickTwo, tzOffsetMinutes, zonedTime } from '../../server/ops/scheduling';

// Issue #20 (DEV-052): the Google Calendar adapter against a stubbed
// fetch, and the pure slot rules. No network.

const KEY_B64 = Buffer.alloc(32, 7).toString('base64');
const env = {
  OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32),
  OPS_PROVIDER_MODE: 'sandbox', OPS_PUBLIC_ORIGIN: 'https://ops.example',
  OPS_GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com', OPS_GOOGLE_CLIENT_SECRET: 'gcs-fixture', OPS_GOOGLE_TOKEN_KEY: KEY_B64,
};
const cfg = loadOpsConfig(env);

type Call = { url: string; init: RequestInit };
function stub(responses: Array<() => Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected call ${url}`);
    return next();
  }) as unknown as typeof fetch;
  return { f, calls };
}
const json = (b: unknown, status = 200) => () => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const token = json({ access_token: 'ya29.fixture', expires_in: 3600 });
const reconnects: string[] = [];
const creds: CalendarCredentials = {
  forOrganizer: async (id) => (id === 'none' ? null : { refreshToken: `rt-${id}`, calendarId: 'primary' }),
  needsReconnect: async (id) => { reconnects.push(id); },
};
const google = (responses: Array<() => Response>) => {
  const s = stub(responses);
  return { cal: buildProviders(cfg, s.f, creds).calendar, calls: s.calls };
};
async function err(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    return e as ProviderError;
  }
  throw new Error('expected a ProviderError');
}
const body = (c: Call) => JSON.parse(String(c.init.body));
const auth = (c: Call) => (c.init.headers as Record<string, string>).authorization;

describe('Google Calendar config', () => {
  it('is all three variables or none, with a 32-byte key', () => {
    expect(cfg.google.clientId).toBe('client-123.apps.googleusercontent.com');
    expect(() => loadOpsConfig({ ...env, OPS_GOOGLE_CLIENT_SECRET: '' })).toThrow(/OPS_GOOGLE_CLIENT_SECRET/);
    expect(() => loadOpsConfig({ ...env, OPS_GOOGLE_TOKEN_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/32 random bytes/);
    expect(loadOpsConfig({ ...env, OPS_GOOGLE_CLIENT_ID: '', OPS_GOOGLE_CLIENT_SECRET: '', OPS_GOOGLE_TOKEN_KEY: '' }).google).toEqual({});
  });

  it('parses working hours and days', () => {
    const s = loadOpsConfig({ ...env, OPS_SCHEDULE_HOURS: '08:30-16:00', OPS_SCHEDULE_DAYS: '1-3,5' }).scheduling;
    expect([s.dayStart, s.dayEnd, s.days]).toEqual([510, 960, [1, 2, 3, 5]]);
    expect(() => loadOpsConfig({ ...env, OPS_SCHEDULE_HOURS: '17:00-09:00' })).toThrow(/OPS_SCHEDULE_HOURS/);
  });

  it('uses Google only with credentials and outside fixture mode', () => {
    expect(buildProviders(cfg, stub([]).f, creds).calendar.kind).toBe('google');
    expect(buildProviders(cfg, stub([]).f).calendar.kind).toBe('fixture');
  });
});

describe('sealed refresh tokens', () => {
  it('round-trips and refuses another row, key or a tampered value', () => {
    const key = Buffer.alloc(32, 1);
    const sealed = sealSecret(key, '1//refresh-token', 'calendar_connection:a');
    expect(sealed).not.toContain('refresh');
    expect(openSecret(key, sealed, 'calendar_connection:a')).toBe('1//refresh-token');
    expect(openSecret(key, sealed, 'calendar_connection:b')).toBeNull();
    expect(openSecret(Buffer.alloc(32, 2), sealed, 'calendar_connection:a')).toBeNull();
    // Change one character in the middle: every bit of a middle base64 character is used, whereas the
    // last character carries spare bits, so changing the tail could leave the bytes unchanged (flaky).
    const i = Math.floor(sealed.length / 2) + [...sealed.slice(Math.floor(sealed.length / 2))].findIndex((c) => /[A-Za-z0-9]/.test(c));
    const tampered = sealed.slice(0, i) + (sealed[i] === 'A' ? 'B' : 'A') + sealed.slice(i + 1);
    expect(tampered).not.toBe(sealed);
    expect(openSecret(key, tampered, 'calendar_connection:a')).toBeNull();
  });
});

describe('Google OAuth (per-user consent)', () => {
  it('builds a PKCE consent URL asking for offline access and both calendar scopes', () => {
    const { cal } = google([]);
    const u = new URL(cal.authUrl({ state: 'st', codeChallenge: 'ch', redirectUri: 'https://ops.example/api/calendar/google/callback', loginHint: 'me@example.test' }));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: 'client-123.apps.googleusercontent.com', response_type: 'code', access_type: 'offline', prompt: 'consent',
      state: 'st', code_challenge: 'ch', code_challenge_method: 'S256', login_hint: 'me@example.test', scope: GOOGLE_SCOPES.join(' '),
    });
    expect(u.searchParams.get('client_secret')).toBeNull();
  });

  it('exchanges the code with the verifier and reads the email from the id_token', async () => {
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'Owner@Example.test', email_verified: true })).toString('base64url')}.sig`;
    const { cal, calls } = google([json({ access_token: 'a', refresh_token: '1//rt', scope: GOOGLE_SCOPES.join(' '), id_token: idToken })]);
    const r = await cal.exchangeCode({ code: 'c0de', codeVerifier: 'ver', redirectUri: 'https://ops.example/cb' });
    expect(r).toEqual({ refreshToken: '1//rt', email: 'owner@example.test', scopes: [...GOOGLE_SCOPES] });
    expect(calls[0].url).toBe('https://oauth2.googleapis.com/token');
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(Object.fromEntries(form)).toMatchObject({ grant_type: 'authorization_code', code: 'c0de', code_verifier: 'ver', client_secret: 'gcs-fixture' });
    expect(calls[0].init.redirect).toBe('error');
  });

  it('refuses a grant without offline access', async () => {
    const { cal } = google([json({ access_token: 'a', scope: '' })]);
    const e = await err(cal.exchangeCode({ code: 'c', codeVerifier: 'v', redirectUri: 'r' }));
    expect(e.retryable).toBe(false);
  });

  it('marks the member for reconnect when Google refuses the refresh token', async () => {
    const { cal } = google([json({ error: 'invalid_grant' }, 400)]);
    const e = await err(cal.busy({ organizer: 'm-revoked', from: new Date(), to: new Date(Date.now() + 3_600_000) }));
    expect(e.retryable).toBe(false);
    expect(reconnects).toContain('m-revoked');
  });

  it('refuses to act for a member who has not connected', async () => {
    const { cal } = google([]);
    expect((await err(cal.busy({ organizer: 'none', from: new Date(), to: new Date() }))).retryable).toBe(false);
  });
});

describe('Google Calendar API calls', () => {
  const from = new Date('2027-01-11T16:00:00Z');
  const to = new Date('2027-01-11T23:00:00Z');

  it('reads busy times with freeBusy, and treats a calendar error as unknown, never free', async () => {
    const { cal, calls } = google([token, json({ calendars: { primary: { busy: [{ start: '2027-01-11T17:00:00Z', end: '2027-01-11T18:00:00Z' }] } } })]);
    expect(await cal.busy({ organizer: 'm1', from, to })).toEqual([{ start: new Date('2027-01-11T17:00:00Z'), end: new Date('2027-01-11T18:00:00Z') }]);
    expect(calls[1].url).toBe('https://www.googleapis.com/calendar/v3/freeBusy');
    expect(auth(calls[1])).toBe('Bearer ya29.fixture');
    expect(body(calls[1])).toEqual({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] });

    const g = google([token, json({ calendars: { primary: { errors: [{ reason: 'notFound' }] } } })]);
    expect((await err(g.cal.busy({ organizer: 'm2', from, to }))).retryable).toBe(true);
  });

  it('inserts with a deterministic id, a Meet request and invites, and reads it back on 409', async () => {
    const id = googleEventId('appt:1');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    const { cal, calls } = google([
      token,
      json({ error: { code: 409 } }, 409),
      json({ id, status: 'confirmed', conferenceData: { createRequest: { status: { statusCode: 'success' } }, entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] } }),
    ]);
    const r = await cal.reserve({ organizer: 'm3', startsAt: from, endsAt: new Date(from.getTime() + 20 * 60_000), timezone: 'America/Denver', idempotencyKey: 'appt:1', summary: 'Call', attendees: ['pat@example.test'] });
    expect(r).toEqual({ externalId: id, conferenceUrl: 'https://meet.google.com/abc-defg-hij', conferenceStatus: 'ready' });
    expect(calls[1].url).toBe('https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all');
    expect(body(calls[1])).toMatchObject({
      id, summary: 'Call', attendees: [{ email: 'pat@example.test' }],
      start: { dateTime: from.toISOString(), timeZone: 'America/Denver' },
      conferenceData: { createRequest: { requestId: id, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    });
    expect(calls[2].url).toBe(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`);
  });

  it('reports a pending Meet link', async () => {
    const { cal } = google([token, json({ id: 'mbmabc', conferenceData: { createRequest: { status: { statusCode: 'pending' } } } })]);
    const r = await cal.reserve({ organizer: 'm4', startsAt: from, endsAt: to, timezone: 'UTC', idempotencyKey: 'k' });
    expect(r.conferenceStatus).toBe('pending');
    expect(r.conferenceUrl).toBeNull();
  });

  it('counts only other, opaque, accepted events as overlaps', async () => {
    const own = 'mbmown';
    const items = [
      { id: own, status: 'confirmed' },
      { id: 'free', transparency: 'transparent' },
      { id: 'gone', status: 'cancelled' },
      { id: 'declined', attendees: [{ self: true, responseStatus: 'declined' }] },
    ];
    const a = google([token, json({ items })]);
    expect(await a.cal.overlaps({ organizer: 'm5', externalId: own, startsAt: from, endsAt: to })).toBe(false);
    const b = google([token, json({ items: [...items, { id: 'dentist', status: 'confirmed' }] })]);
    expect(await b.cal.overlaps({ organizer: 'm6', externalId: own, startsAt: from, endsAt: to })).toBe(true);
  });

  it('pages incremental sync and signals a reset on 410', async () => {
    const { cal, calls } = google([
      token,
      json({ items: [{ id: 'e1', status: 'cancelled' }], nextPageToken: 'p2' }),
      json({ items: [{ id: 'e2', status: 'confirmed', start: { dateTime: '2027-01-12T17:00:00Z' }, end: { dateTime: '2027-01-12T17:20:00Z' } }], nextSyncToken: 'sync-2' }),
    ]);
    const r = await cal.changes({ organizer: 'm7', syncToken: 'sync-1' });
    expect(r.nextSyncToken).toBe('sync-2');
    expect(r.events.map((e) => [e.externalId, e.status])).toEqual([['e1', 'cancelled'], ['e2', 'confirmed']]);
    expect(new URL(calls[1].url).searchParams.get('syncToken')).toBe('sync-1');
    expect(new URL(calls[2].url).searchParams.get('pageToken')).toBe('p2');

    const g = google([token, json({ error: 'gone' }, 410)]);
    expect(await g.cal.changes({ organizer: 'm8', syncToken: 'old' })).toEqual({ events: [], nextSyncToken: null, reset: true });
  });

  it('cancels with sendUpdates and tolerates an already-deleted event', async () => {
    const { cal, calls } = google([token, () => new Response(null, { status: 410 })]);
    await cal.cancel('mbmx', 'm9');
    expect(calls[1].init.method).toBe('DELETE');
    expect(calls[1].url).toContain('/events/mbmx?sendUpdates=all');
  });

  it('opens a watch channel with our token', async () => {
    const { cal, calls } = google([token, json({ resourceId: 'res-1', expiration: String(Date.parse('2027-01-18T00:00:00Z')) })]);
    const w = await cal.watch({ organizer: 'm10', channelId: 'ch-1', token: 'tok', address: 'https://ops.example/api/webhooks/google-calendar' });
    expect(w).toEqual({ resourceId: 'res-1', expiresAt: new Date('2027-01-18T00:00:00Z') });
    expect(body(calls[1])).toMatchObject({ id: 'ch-1', type: 'web_hook', token: 'tok', address: 'https://ops.example/api/webhooks/google-calendar' });
  });

  it('retries rate limits and server errors but not missing permissions', async () => {
    const limited = google([token, () => new Response('{"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', { status: 403 })]);
    expect((await err(limited.cal.busy({ organizer: 'm11', from, to }))).retryable).toBe(true);
    const forbidden = google([token, () => new Response('{"error":{"errors":[{"reason":"forbidden"}]}}', { status: 403 })]);
    expect((await err(forbidden.cal.busy({ organizer: 'm12', from, to }))).retryable).toBe(false);
    const down = google([token, () => new Response('', { status: 503 })]);
    expect((await err(down.cal.busy({ organizer: 'm13', from, to }))).retryable).toBe(true);
  });
});

describe('slot rules', () => {
  const rules = { timezone: 'America/Denver', dayStart: 9 * 60, dayEnd: 17 * 60, days: [1, 2, 3, 4, 5], noticeHours: 24, bufferMinutes: 15, meetingMinutes: 20, horizonDays: 14, holdHours: 24, busyDayCalls: 3 };

  it('converts wall-clock time across the DST change', () => {
    // Denver: MST (UTC-7) before 14 March 2027, MDT (UTC-6) after.
    expect(zonedTime(2027, 3, 12, 9 * 60, 'America/Denver').toISOString()).toBe('2027-03-12T16:00:00.000Z');
    expect(zonedTime(2027, 3, 15, 9 * 60, 'America/Denver').toISOString()).toBe('2027-03-15T15:00:00.000Z');
    expect(tzOffsetMinutes(new Date('2027-07-01T12:00:00Z'), 'America/Denver')).toBe(-360);
  });

  it('respects notice, working days, hours and buffers', () => {
    const now = new Date('2027-01-08T15:00:00Z'); // Friday 08:00 in Denver
    const busy = [{ start: new Date('2027-01-11T16:00:00Z'), end: new Date('2027-01-11T17:00:00Z') }]; // Monday 09:00–10:00
    const slots = candidateSlots(rules, now, busy);
    // Nothing within 24 hours, nothing on the weekend: Monday is first.
    expect(slots[0].start.toISOString()).toBe('2027-01-11T17:30:00.000Z'); // 10:30, after the 15-minute buffer
    for (const s of slots) {
      const local = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(s.start);
      const wd = local.find((p) => p.type === 'weekday')!.value;
      const hour = Number(local.find((p) => p.type === 'hour')!.value);
      expect(['Sat', 'Sun']).not.toContain(wd);
      expect(hour).toBeGreaterThanOrEqual(9);
      expect(hour).toBeLessThan(17);
    }
  });

  it('picks two times on different days', () => {
    const now = new Date('2027-01-08T15:00:00Z');
    const [a, b] = pickTwo(candidateSlots(rules, now, []), rules.timezone);
    expect(a.start.toISOString()).toBe('2027-01-11T16:00:00.000Z');
    expect(b.start.toISOString()).toBe('2027-01-12T16:00:00.000Z');
  });
});
