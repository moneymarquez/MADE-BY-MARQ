import { auditQuestions, auditAutosave, auditResume, auditSubmit, auditGet } from './handlers/audit';
import { bookingSlots, bookingConfirm } from './handlers/booking';
import { json, type Env as ApiEnv } from './lib/supabase';

// Cloudflare Worker entry point for Made by Marq.
//
// One Worker serves both the built site and its API. Same origin means no
// CORS, no preflight, and no cross-site cookie or referrer questions — the
// browser just calls /api/... on the page it's already on.
//
// This site is completely standalone: no shared code, no shared database,
// no shared deployment with anything else. Its secrets are its own.
//
// not_found_handling is single-page-application in wrangler.jsonc so a deep
// link resolves to index.html; routing itself is hash-based, so that's
// belt-and-braces.
interface Env extends ApiEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      // Every endpoint here is unauthenticated by design — see
      // handlers/audit.ts for what that means for input handling.
      if (url.pathname === '/api/audit/questions' && request.method === 'GET') return auditQuestions();
      if (url.pathname === '/api/audit/autosave' && request.method === 'POST') return auditAutosave(request, env);
      if (url.pathname === '/api/audit/resume' && request.method === 'GET') return auditResume(request, env);
      if (url.pathname === '/api/audit/submit' && request.method === 'POST') return auditSubmit(request, env);
      if (url.pathname === '/api/booking/slots' && request.method === 'GET') return bookingSlots(env);
      if (url.pathname === '/api/booking/confirm' && request.method === 'POST') return bookingConfirm(request, env);

      // Matched last so the literal routes above always win. An audit id is
      // a UUID and could never collide with them, but ordering makes that
      // independent of the id format.
      const auditMatch = url.pathname.match(/^\/api\/audit\/([^/]+)$/);
      if (auditMatch && request.method === 'GET') return auditGet(env, auditMatch[1]);

      return json({ error: 'Not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
