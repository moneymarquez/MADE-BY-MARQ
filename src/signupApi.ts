// Sends the #/launch questionnaire and the Learn newsletter signup to this
// site's own API (POST /api/launch, POST /api/newsletter). The pages keep a
// copy on the device first, so a failed send never loses anything.

export type SendResult =
  | { ok: true }
  /** The server checked the answers and refused one: fix it and resend. */
  | { ok: false; kind: 'invalid'; field: string | null; error: string }
  /** Not sent: the backend is switched off, down or unreachable. The page
   *  falls back to email. */
  | { ok: false; kind: 'unavailable'; error: string };

export async function sendSignup(path: '/api/launch' | '/api/newsletter', body: unknown): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, kind: 'unavailable', error: 'Couldn’t reach the server. Check your connection and try again.' };
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; field?: string };
  if (res.ok && data.ok) return { ok: true };
  if (res.status === 400) return { ok: false, kind: 'invalid', field: data.field ?? null, error: data.error || 'Some answers aren’t valid.' };
  return { ok: false, kind: 'unavailable', error: data.error || `Something went wrong (${res.status}).` };
}

/** A random id for one visit's submission, so a retry doesn't save twice. */
export function newSubmissionId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
