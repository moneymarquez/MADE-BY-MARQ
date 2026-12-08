// Browser client for this site's own /api/pay/* broker (worker/lib/pay.ts).
// Same origin; the only thing sent is the link token, in the POST body.

import type { PayState, PaySummary, SessionResponse, SummaryResponse } from '../worker/lib/pay';

export type { PayState, PaySummary };

async function post<T extends { state: PayState }>(path: string, token: string): Promise<T> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    const body = (await res.json().catch(() => null)) as T | null;
    return body && typeof body.state === 'string' ? body : ({ state: 'unavailable' } as T);
  } catch {
    return { state: 'unavailable' } as T;
  }
}

export const fetchPaySummary = (token: string) => post<SummaryResponse>('/api/pay/summary', token);
export const fetchPaySession = (token: string) => post<SessionResponse>('/api/pay/session', token);
