import { auditQuestions, auditAutosave, auditResume, auditSubmit, auditGet } from './handlers/audit';
import { bookingSlots, bookingConfirm } from './handlers/booking';
import { launchSubmit, newsletterSignup } from './handlers/signup';
import { json, type Env } from './lib/supabase';

// The /api/* routing table, shared by both runtimes:
//
//   - worker/index.ts  — the Cloudflare Worker (kept as the rollback path
//                        until the Dokploy migration is complete)
//   - server/app.ts    — the Node.js server that runs in the Docker image
//
// Everything below speaks the standard Fetch API (Request in, Response
// out), which both Workers and Node 22+ implement natively, so the handlers
// run unchanged in either place.
//
// Every endpoint here is unauthenticated by design — see handlers/audit.ts
// for what that means for input handling.
export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/audit/questions' && method === 'GET') return auditQuestions();
  if (path === '/api/audit/autosave' && method === 'POST') return auditAutosave(request, env);
  if (path === '/api/audit/resume' && method === 'GET') return auditResume(request, env);
  if (path === '/api/audit/submit' && method === 'POST') return auditSubmit(request, env);
  if (path === '/api/booking/slots' && method === 'GET') return bookingSlots(env);
  if (path === '/api/booking/confirm' && method === 'POST') return bookingConfirm(request, env);
  if (path === '/api/launch' && method === 'POST') return launchSubmit(request, env);
  if (path === '/api/newsletter' && method === 'POST') return newsletterSignup(request, env);

  // Matched last so the literal routes above always win. An audit id is
  // a UUID and could never collide with them, but ordering makes that
  // independent of the id format.
  const auditMatch = path.match(/^\/api\/audit\/([^/]+)$/);
  if (auditMatch && method === 'GET') return auditGet(env, auditMatch[1]);

  return json({ error: 'Not found' }, 404);
}
