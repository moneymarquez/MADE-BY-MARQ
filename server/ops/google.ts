import type { OpsConfig } from './config';
import { ProviderError, type CalendarEventChange, type CalendarProvider, type ConferenceStatus } from './providers';
import { sha256hex } from './crypto';

// Google Calendar + Meet adapter (issue #20, DEV-052; ADR-06, D-09).
//
// Each team member connects their own Google account by OAuth consent
// (authorization code + PKCE, offline access). That works the same for a
// Google Workspace account and a personal Gmail account; the only
// difference is on the Google Cloud side (OT-CAL-01): a Workspace org can
// mark the OAuth app Internal, a Gmail account needs the app published "In
// production" or its refresh tokens expire after 7 days.
//
// Evidence label: written against Google's documented REST endpoints and
// exercised in tests with a stubbed fetch. UNVERIFIED against a live
// Google account in this PR (this session's network blocks Google).

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  // Create, move and delete the events we book, and read events for the
  // overlap check and sync.
  'https://www.googleapis.com/auth/calendar.events',
  // Busy times only, never event details from other calendars.
  'https://www.googleapis.com/auth/calendar.freebusy',
] as const;

export const REQUIRED_SCOPES = GOOGLE_SCOPES.slice(2);

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const TIMEOUT_MS = 15_000;

export interface CalendarCredentials {
  /** The member's sealed refresh token, opened; null when not connected. */
  forOrganizer(membershipId: string): Promise<{ refreshToken: string; calendarId: string } | null>;
  /** Google refused the refresh token (revoked, expired, password change). */
  needsReconnect(membershipId: string, reason: string): Promise<void>;
}

/** Google event ids: base32hex characters (a–v, 0–9), 5–1024 long. A hex
 *  digest is a subset of that alphabet, so a hash of our idempotency key is
 *  a valid, deterministic id: a retried insert hits 409 instead of creating
 *  a second event. */
export const googleEventId = (idempotencyKey: string) => `mbm${sha256hex(idempotencyKey).slice(0, 40)}`;

interface GEvent {
  id: string;
  status?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  hangoutLink?: string;
  attendees?: Array<{ self?: boolean; responseStatus?: string }>;
  conferenceData?: {
    createRequest?: { status?: { statusCode?: string } };
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
}

function conference(e: GEvent): { status: ConferenceStatus; url: string | null } {
  const url = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? e.hangoutLink ?? null;
  if (url) return { status: 'ready', url };
  const code = e.conferenceData?.createRequest?.status?.statusCode;
  if (code === 'pending') return { status: 'pending', url: null };
  if (code === 'failure') return { status: 'failed', url: null };
  return { status: e.conferenceData ? 'pending' : 'none', url: null };
}

const when = (t?: { dateTime?: string; date?: string }) => (t?.dateTime ? new Date(t.dateTime) : t?.date ? new Date(`${t.date}T00:00:00Z`) : null);

function toChange(e: GEvent): CalendarEventChange {
  const c = conference(e);
  return {
    externalId: e.id,
    status: e.status === 'cancelled' ? 'cancelled' : e.status === 'tentative' ? 'tentative' : 'confirmed',
    startsAt: when(e.start),
    endsAt: when(e.end),
    conferenceUrl: c.url,
    conferenceStatus: c.status,
  };
}

/** The id_token came straight from Google's token endpoint over TLS, so
 *  its payload is read without re-verifying the signature (OpenID Connect
 *  Core §3.1.3.7, the token endpoint case). Only the email is used, for
 *  display. */
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const p = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown; email_verified?: unknown };
    return typeof p.email === 'string' && p.email_verified !== false ? p.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function googleCalendar(cfg: OpsConfig, creds: CalendarCredentials, fetchImpl: typeof fetch = globalThis.fetch): CalendarProvider {
  const { clientId, clientSecret } = cfg.google;
  if (!clientId || !clientSecret) throw new Error('Google Calendar is not configured');
  const access = new Map<string, { token: string; exp: number }>();

  const call = async (url: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new ProviderError('google', true, `Google unreachable (${err instanceof Error ? err.name : 'error'})`);
    }
  };

  const tokenRequest = async (params: Record<string, string>) => {
    const res = await call(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { res, body };
  };

  const accessFor = async (organizer: string): Promise<{ token: string; calendarId: string }> => {
    const c = await creds.forOrganizer(organizer);
    if (!c) throw new ProviderError('google', false, 'This organizer has not connected Google Calendar.');
    const cached = access.get(organizer);
    if (cached && cached.exp > Date.now() + 60_000) return { token: cached.token, calendarId: c.calendarId };
    const { res, body } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: c.refreshToken });
    if (res.status === 400 && body.error === 'invalid_grant') {
      await creds.needsReconnect(organizer, 'Google refused the saved access (revoked or expired). Reconnect Google Calendar.');
      throw new ProviderError('google', false, 'Google Calendar access was revoked or expired; the organizer must reconnect.');
    }
    if (!res.ok || typeof body.access_token !== 'string') throw new ProviderError('google', res.status >= 500 || res.status === 429, `Google token refresh failed (${res.status})`);
    access.set(organizer, { token: body.access_token, exp: Date.now() + Number(body.expires_in ?? 3600) * 1000 });
    return { token: body.access_token, calendarId: c.calendarId };
  };

  const api = async <T>(organizer: string, method: string, path: (calendarId: string) => string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; body: T }> => {
    const a = await accessFor(organizer);
    const res = await call(`${API}${path(encodeURIComponent(a.calendarId))}`, {
      method,
      headers: { authorization: `Bearer ${a.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) access.delete(organizer);
    const text = await res.text();
    if (!res.ok && !okStatuses.includes(res.status)) {
      // 403 is a rate limit only when Google says so; otherwise it's a
      // missing permission, which a retry can't fix.
      const rateLimited = res.status === 403 && /rateLimitExceeded|userRateLimitExceeded/i.test(text);
      const retryable = res.status === 401 || res.status === 429 || res.status >= 500 || rateLimited;
      throw new ProviderError('google', retryable, `Google Calendar ${method} failed (${res.status})`);
    }
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
  };

  const getEvent = async (organizer: string, id: string): Promise<GEvent | null> => {
    const r = await api<GEvent>(organizer, 'GET', (cal) => `/calendars/${cal}/events/${encodeURIComponent(id)}`, undefined, [404, 410]);
    return r.status === 200 ? r.body : null;
  };

  return {
    account: 'google-calendar',
    kind: 'google',

    async busy(i) {
      const a = await accessFor(i.organizer);
      const r = await api<{ calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }> }>(i.organizer, 'POST', () => '/freeBusy', {
        timeMin: i.from.toISOString(),
        timeMax: i.to.toISOString(),
        items: [{ id: a.calendarId }],
      });
      const cal = r.body.calendars?.[a.calendarId];
      // A calendar error means we can't see busy times: never treat that as free.
      if (!cal || (cal.errors && cal.errors.length)) throw new ProviderError('google', true, 'Google Calendar did not return busy times.');
      return (cal.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
    },

    async reserve(i) {
      const id = googleEventId(i.idempotencyKey);
      const event = {
        id,
        summary: i.summary ?? 'Made by Marq call',
        start: { dateTime: i.startsAt.toISOString(), timeZone: i.timezone },
        end: { dateTime: i.endsAt.toISOString(), timeZone: i.timezone },
        attendees: (i.attendees ?? []).map((email) => ({ email })),
        conferenceData: { createRequest: { requestId: id, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      };
      const r = await api<GEvent>(i.organizer, 'POST', (cal) => `/calendars/${cal}/events?conferenceDataVersion=1&sendUpdates=all`, event, [409]);
      // 409: this id exists already (a retried job). Read it back.
      const e = r.status === 409 ? await getEvent(i.organizer, id) : r.body;
      if (!e) throw new ProviderError('google', true, 'The event exists but could not be read back.');
      const c = conference(e);
      return { externalId: id, conferenceUrl: c.url, conferenceStatus: c.status };
    },

    async overlaps(i) {
      const q = new URLSearchParams({ timeMin: i.startsAt.toISOString(), timeMax: i.endsAt.toISOString(), singleEvents: 'true', maxResults: '50' });
      const r = await api<{ items?: GEvent[] }>(i.organizer, 'GET', (cal) => `/calendars/${cal}/events?${q}`);
      return (r.body.items ?? []).some((e) =>
        e.id !== i.externalId
        && e.status !== 'cancelled'
        && e.transparency !== 'transparent'
        && !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'));
    },

    async get(i) {
      const e = await getEvent(i.organizer, i.externalId);
      return e ? toChange(e) : null;
    },

    async cancel(externalId, organizer) {
      if (!organizer) throw new ProviderError('google', false, 'Cancelling a Google event needs its organizer.');
      await api(organizer, 'DELETE', (cal) => `/calendars/${cal}/events/${encodeURIComponent(externalId)}?sendUpdates=all`, undefined, [404, 410]);
    },

    async changes(i) {
      const events: CalendarEventChange[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ showDeleted: 'true', maxResults: '250' });
        if (i.syncToken) q.set('syncToken', i.syncToken);
        else q.set('timeMin', new Date(Date.now() - 86_400_000).toISOString());
        if (pageToken) q.set('pageToken', pageToken);
        const r = await api<{ items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string }>(i.organizer, 'GET', (cal) => `/calendars/${cal}/events?${q}`, undefined, [410]);
        if (r.status === 410) return { events: [], nextSyncToken: null, reset: true };
        events.push(...(r.body.items ?? []).map(toChange));
        if (r.body.nextPageToken) pageToken = r.body.nextPageToken;
        else return { events, nextSyncToken: r.body.nextSyncToken ?? null };
      }
      throw new ProviderError('google', true, 'Calendar sync did not finish paging.');
    },

    async watch(i) {
      const r = await api<{ resourceId?: string; expiration?: string }>(i.organizer, 'POST', (cal) => `/calendars/${cal}/events/watch`, {
        id: i.channelId,
        type: 'web_hook',
        address: i.address,
        token: i.token,
        params: { ttl: String(7 * 86_400) },
      });
      if (!r.body.resourceId) throw new ProviderError('google', true, 'Google did not return a watch channel.');
      return { resourceId: r.body.resourceId, expiresAt: new Date(Number(r.body.expiration ?? Date.now() + 86_400_000)) };
    },

    async stopWatch(i) {
      await api(i.organizer, 'POST', () => '/channels/stop', { id: i.channelId, resourceId: i.resourceId }, [404]);
    },

    authUrl(i) {
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: i.redirectUri,
        response_type: 'code',
        scope: GOOGLE_SCOPES.join(' '),
        access_type: 'offline',
        // Always return a refresh token, even if the account consented before.
        prompt: 'consent',
        include_granted_scopes: 'true',
        state: i.state,
        code_challenge: i.codeChallenge,
        code_challenge_method: 'S256',
      });
      if (i.loginHint) q.set('login_hint', i.loginHint);
      return `${AUTH}?${q}`;
    },

    async exchangeCode(i) {
      const { res, body } = await tokenRequest({ grant_type: 'authorization_code', code: i.code, code_verifier: i.codeVerifier, redirect_uri: i.redirectUri });
      if (!res.ok) throw new ProviderError('google', res.status >= 500, `Google sign-in failed (${res.status}${typeof body.error === 'string' ? `: ${body.error}` : ''})`);
      if (typeof body.refresh_token !== 'string') throw new ProviderError('google', false, 'Google did not return offline access. Remove the app under your Google account permissions and connect again.');
      const scopes = typeof body.scope === 'string' ? body.scope.split(' ').filter(Boolean) : [];
      return { refreshToken: body.refresh_token, email: emailFromIdToken(body.id_token), scopes };
    },

    async revoke(token) {
      // Best effort: the local copy is erased whatever Google answers.
      await call(REVOKE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }) }).catch(() => undefined);
    },
  };
}
