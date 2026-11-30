import { auditQuestions } from '../worker/handlers/audit';
import { json } from '../worker/lib/supabase';
import { CONTACT_EMAIL } from '../src/config';

// The /api/* handler used when BACKEND_MODE is `disabled` (see config.ts).
//
// It never calls the real handlers that need Supabase, so there is no code
// path from a request to a database, Claude, or Resend. What still works:
//
//   GET /api/audit/questions   served from code, no outside service — so
//                              the questionnaire renders exactly as designed
//
// Everything else that exists on the live API answers 503 with a plain
// message, which the frontend already shows in place (the submit and
// booking screens display the server's `error`; autosave falls back to
// "Saved on this device." and keeps the draft in localStorage). Nothing
// crashes, and a visitor's answers are never lost on their device.
//
// Unknown /api/* paths stay 404, matching the live router.

export const DISABLED_MESSAGE =
  `Online audits aren't switched on for this site yet. Your answers are saved on this device — ` +
  `email ${CONTACT_EMAIL} and we'll take it from there.`;

const BACKEND_ROUTES: [method: string, pattern: RegExp][] = [
  ['POST', /^\/api\/audit\/autosave$/],
  ['GET', /^\/api\/audit\/resume$/],
  ['POST', /^\/api\/audit\/submit$/],
  ['GET', /^\/api\/booking\/slots$/],
  ['POST', /^\/api\/booking\/confirm$/],
  ['GET', /^\/api\/audit\/[^/]+$/],
];

export async function disabledApiHandler(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;

  if (pathname === '/api/audit/questions' && method === 'GET') return auditQuestions();

  if (BACKEND_ROUTES.some(([m, re]) => m === method && re.test(pathname))) {
    const res = json({ error: DISABLED_MESSAGE, code: 'backend_disabled' }, 503);
    // Tell well-behaved clients not to hammer it; this isn't a blip.
    res.headers.set('retry-after', '3600');
    return res;
  }

  return json({ error: 'Not found' }, 404);
}
