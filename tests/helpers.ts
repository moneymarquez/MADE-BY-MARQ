import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { Env } from '../worker/lib/supabase';

// A fake of the three outside services the API talks to — Supabase
// (PostgREST), Resend, and Anthropic — installed by stubbing global fetch.
// Nothing in the test suite touches a real network service or real data.
//
// Requests to 127.0.0.1/localhost pass through to the real fetch, so the
// server integration tests can call the running server while its own
// outbound calls are intercepted.

export const SUPABASE_URL = 'https://fake-project.supabase.co';
export const SERVICE_KEY = 'test-service-role-key';

export const testEnv = (overrides: Partial<Env> = {}): Env => ({
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  BOOKING_TIMEZONE: 'America/Denver',
  ...overrides,
});

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface Row extends Record<string, unknown> {
  id: string;
}

export interface FakeBackends {
  calls: RecordedCall[];
  tables: Record<string, Row[]>;
  emails: { to: string[]; subject: string; html: string }[];
  /** Set to make every Supabase call fail, as in an outage. */
  supabaseDown: boolean;
  /** What the fake Claude returns. */
  diagnosis: string;
  anthropicCalls: number;
  restore(): void;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Parses the subset of PostgREST filters the handlers actually use. */
function filterRows(rows: Row[], params: URLSearchParams): Row[] {
  let out = rows;
  for (const [key, value] of params) {
    if (['select', 'order', 'limit'].includes(key)) continue;
    if (value.startsWith('eq.')) {
      const v = value.slice(3);
      out = out.filter((r) => String(r[key]) === v);
    } else if (value === 'not.is.null') {
      out = out.filter((r) => r[key] != null);
    } else if (value.startsWith('gte.')) {
      const v = new Date(value.slice(4)).getTime();
      out = out.filter((r) => new Date(String(r[key])).getTime() >= v);
    } else if (value.startsWith('in.(')) {
      const set = new Set(value.slice(4, -1).split(','));
      out = out.filter((r) => set.has(String(r[key])));
    }
  }
  return out;
}

export function installFakeBackends(): FakeBackends {
  const realFetch = globalThis.fetch;

  const state: FakeBackends = {
    calls: [],
    tables: {
      // Every day of the week, two slots, so the schedule is never empty
      // whatever day the suite runs on.
      booking_availability: [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [
        { id: randomUUID(), weekday, start_time: '09:00:00', duration_minutes: 20, active: true },
        { id: randomUUID(), weekday, start_time: '14:30:00', duration_minutes: 20, active: true },
      ]),
      bookings: [],
      leads: [],
      audits: [],
      audit_sessions: [],
      launch_submissions: [],
      newsletter_signups: [],
    },
    emails: [],
    supabaseDown: false,
    diagnosis:
      'You have built real loyalty, but the problem is **visibility, not retention**. Three things need fixing first, ' +
      'and one of them is free and can be done this week. A short call with Cristopher will walk through them.',
    anthropicCalls: 0,
    restore: () => vi.unstubAllGlobals(),
  };

  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);

    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init);

    const text = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
    const body = text ? JSON.parse(text) : undefined;
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    state.calls.push({ url: req.url, method: req.method, headers, body });

    if (url.origin === SUPABASE_URL) {
      if (state.supabaseDown) return jsonResponse({ message: 'down' }, 503);
      if (headers.apikey !== SERVICE_KEY) return jsonResponse({ message: 'bad key' }, 401);
      const table = url.pathname.replace('/rest/v1/', '');
      const rows = state.tables[table];
      if (!rows) return jsonResponse({ message: 'no table' }, 404);

      if (req.method === 'GET') {
        let out = filterRows(rows, url.searchParams);
        // Embedded resources the handlers select.
        const select = url.searchParams.get('select') ?? '';
        if (table === 'audits' && select.includes('leads(')) {
          out = out.map((a) => ({ ...a, leads: state.tables.leads.find((l) => l.id === a.lead_id) ?? null }));
        }
        if (table === 'audit_sessions' && select.includes('audits!')) {
          out = out.map((s) => ({ ...s, audits: state.tables.audits.find((a) => a.id === s.submitted_audit_id) ?? null }));
        }
        const limit = Number(url.searchParams.get('limit'));
        return jsonResponse(limit ? out.slice(0, limit) : out);
      }
      if (req.method === 'POST') {
        const row: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...(body as object) };
        if (table === 'audit_sessions') row.session_token = randomUUID();
        if (table === 'bookings' && rows.some((b) => b.scheduled_at === row.scheduled_at && b.status === 'booked')) {
          return jsonResponse({ code: '23505' }, 409);
        }
        // PostgREST upsert: ?on_conflict=col with Prefer resolution=ignore-duplicates
        // inserts nothing (and returns []) when the key already exists.
        const conflict = url.searchParams.get('on_conflict');
        if (conflict && rows.some((r) => r[conflict] === row[conflict])) {
          if (headers.prefer?.includes('resolution=ignore-duplicates')) return jsonResponse([], 201);
          return jsonResponse({ code: '23505' }, 409);
        }
        rows.push(row);
        return jsonResponse([row], 201);
      }
      if (req.method === 'PATCH') {
        const matched = filterRows(rows, url.searchParams);
        for (const r of matched) Object.assign(r, body);
        return headers.prefer?.includes('return=representation') ? jsonResponse(matched) : new Response(null, { status: 204 });
      }
    }

    if (url.hostname === 'api.resend.com') {
      const b = body as { to: string[]; subject: string; html: string };
      state.emails.push({ to: b.to, subject: b.subject, html: b.html });
      return jsonResponse({ id: randomUUID() });
    }

    if (url.hostname === 'api.anthropic.com') {
      state.anthropicCalls++;
      return jsonResponse({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'claude-test',
        content: [{ type: 'text', text: state.diagnosis }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      });
    }

    throw new Error(`Unexpected outbound request in test: ${req.method} ${req.url}`);
  };

  vi.stubGlobal('fetch', vi.fn(fake));
  return state;
}

/** A complete, valid set of answers (more than the 3-answer minimum). */
export const SAMPLE_ANSWERS = {
  bizName: 'Test Taqueria',
  bizType: 'Food truck',
  howLong: 'Two years',
  location: 'Sandy, UT',
  avgTicket: '14',
  bottleneck: 'Getting people to know we exist',
};

export const SAMPLE_CONTACT = { name: 'Test Owner', email: 'owner@example.com', phone: '555-0100' };
