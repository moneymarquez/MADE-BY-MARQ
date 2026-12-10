import { handleApi } from './router';
import { handlePay, parsePayConfig, RateLimiter } from './lib/pay';
import { handleIntake, intakeLimiter, parseIntakeConfig } from './lib/intake';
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
  ECODEMARQ_BILLING_URL?: string;
  ECODEMARQ_BROKER_SECRET?: string;
  PAY_UPSTREAM?: string;
  OPS_BILLING_URL?: string;
  OPS_BROKER_SECRET?: string;
  PAY_PUBLIC_ORIGIN?: string;
  PAY_STRIPE_MODE?: string;
  INTAKE_OPS_URL?: string;
  INTAKE_BROKER_SECRET?: string;
  INTAKE_PUBLIC_ORIGIN?: string;
}

// Per-isolate only, so weaker than the Node server's limiter; the Worker is
// the rollback path, and the billing upstream applies its own limits as well.
const limiter = new RateLimiter();
const intakeLimits = intakeLimiter();

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/pay/')) {
      const problems: string[] = [];
      const pay = parsePayConfig(env as unknown as Record<string, string | undefined>, problems);
      if (problems.length) console.error(JSON.stringify({ msg: 'pay config invalid', problems }));
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      return handlePay(request, problems.length ? null : pay, ip, {
        fetch: (input, init) => fetch(input, init),
        limiter,
        log: (m) => console.log(JSON.stringify(m)),
      });
    }
    if (url.pathname === '/api/intake') {
      const problems: string[] = [];
      const intake = parseIntakeConfig(env as unknown as Record<string, string | undefined>, problems);
      if (problems.length) console.error(JSON.stringify({ msg: 'intake config invalid', problems }));
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      return handleIntake(request, problems.length ? null : intake, ip, {
        fetch: (input, init) => fetch(input, init),
        limiter: intakeLimits,
        log: (m) => console.log(JSON.stringify(m)),
      });
    }
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
