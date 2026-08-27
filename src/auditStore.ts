import type { SubmitResult } from './api';

// Small localStorage-backed store shared by the audit flow and the results
// screen.
//
// Two jobs. First, it holds the session token that ties this browser to its
// server-side draft, so closing the tab mid-questionnaire and coming back
// resumes rather than restarts. Second, it holds the submit result, so a
// refresh on /results (or landing there from a bookmark) still shows the
// diagnosis instead of an empty screen — the alternative is re-running a
// paid Claude call on every reload.
//
// Every accessor is wrapped: localStorage throws outright in some private
// browsing modes, and a marketing site must not white-screen over it.

const SESSION_KEY = 'mbm-audit-session';
const DRAFT_KEY = 'mbm-audit-draft';
const RESULT_KEY = 'mbm-audit-result';

export interface Draft {
  answers: Record<string, string>;
  confidence: Record<string, string>;
  contact: { name: string; email: string; phone: string };
  step: number;
}

export const emptyDraft: Draft = { answers: {}, confidence: {}, contact: { name: '', email: '', phone: '' }, step: 0 };

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Full or unavailable storage — the server-side autosave is the real
    // durability guarantee, so this is a soft failure by design.
  }
}

export function getSessionToken(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function setSessionToken(token: string): void {
  try {
    localStorage.setItem(SESSION_KEY, token);
  } catch {
    // See above.
  }
}

export const getDraft = (): Draft | null => read<Draft>(DRAFT_KEY);
export const saveDraft = (draft: Draft): void => write(DRAFT_KEY, draft);

export const getResult = (): SubmitResult | null => read<SubmitResult>(RESULT_KEY);
export const saveResult = (result: SubmitResult): void => write(RESULT_KEY, result);

/** Called after a booking is confirmed so the next visitor on this device
 *  starts clean rather than resuming a finished audit. */
export function clearAudit(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // See above.
  }
}
