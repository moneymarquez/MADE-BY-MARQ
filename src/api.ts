// The client for this site's own API, served by the same Cloudflare Worker
// that serves these pages (worker/index.ts). Same origin, so the paths are
// relative and there is no CORS involved.
//
// Every call is unauthenticated by design — the visitor is a local business
// owner who has never been here before and has no account.

export type QuestionType = 'text' | 'long' | 'number' | 'choice' | 'contact';

export interface AuditQuestion {
  key: string;
  category: string;
  prompt: string;
  type: QuestionType;
  placeholder?: string;
  prefix?: string;
  options?: string[];
  note?: string;
}

export interface SubmitResult {
  audit_id: string;
  audit_ref: string;
  diagnosis_text: string;
  /** Pre-split server-side so the results screen can bold the core phrase
   *  without parsing model output in the browser. */
  diagnosis_pre: string;
  diagnosis_core: string;
  diagnosis_post: string;
  booking_url: string;
}

export interface Slot {
  at: string;
  time: string;
  duration_minutes: number;
}

export interface ScheduleDay {
  date: string;
  dow: string;
  label: string;
  slots: Slot[];
}

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError("Couldn't reach the server — check your connection and try again.");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(body.error || `Something went wrong (${res.status}).`);
  }
  return (await res.json()) as T;
}

/** The question set is served by the Worker rather than bundled here: it
 *  feeds the analysis prompt, so letting the browser supply it would let
 *  anyone rewrite that prompt. */
export function fetchQuestions(): Promise<{ questions: AuditQuestion[] }> {
  return request('/api/audit/questions');
}

export interface AutosavePayload {
  sessionToken: string | null;
  answers: Record<string, string>;
  confidence: Record<string, string>;
  contact: { name: string; email: string; phone: string };
  step: number;
}

export function autosave(payload: AutosavePayload): Promise<{ ok: boolean; sessionToken: string }> {
  return request('/api/audit/autosave', { method: 'POST', body: JSON.stringify(payload) });
}

export interface ResumeResult {
  answers: Record<string, string>;
  answer_confidence: Record<string, string>;
  contact: { name?: string; email?: string; phone?: string };
  step: number;
  submitted_audit_id: string | null;
}

export function resumeSession(token: string): Promise<ResumeResult> {
  return request(`/api/audit/resume?session=${encodeURIComponent(token)}`);
}

export function submitAudit(payload: Omit<AutosavePayload, 'step'>): Promise<SubmitResult> {
  return request('/api/audit/submit', { method: 'POST', body: JSON.stringify(payload) });
}

export function fetchSlots(): Promise<{ timezone: string; days: ScheduleDay[] }> {
  return request('/api/booking/slots');
}

export function confirmBooking(auditId: string, at: string): Promise<{ ok: boolean; label: string }> {
  return request('/api/booking/confirm', { method: 'POST', body: JSON.stringify({ auditId, at }) });
}
