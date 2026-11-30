import { handleApi } from './router';
import type { Env as ApiEnv } from './lib/supabase';

// Cloudflare Worker entry point for Made by Marq.
//
// The site is migrating to a Node.js container on Dokploy (see server/ and
// DEPLOYMENT.md). This Worker is kept, unchanged in behaviour, as the
// rollback path until that cutover is verified — both runtimes share the
// same routing table (router.ts) and handlers.
//
// One Worker serves both the built site and its API. Same origin means no
// CORS, no preflight, and no cross-site cookie or referrer questions — the
// browser just calls /api/... on the page it's already on.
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
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
