import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z, ZodError, type ZodType } from 'zod';
import type { OpsConfig } from './config';
import { namedFlagOn, runManifest } from './config';
import type { Db } from './db';
import { migrationStatus, one } from './db';
import * as sys from './system';
import type { Ctx, Principal } from './context';
import type { Providers } from './providers';
import { FIXTURE_DOCUSEAL_SECRET, FIXTURE_STRIPE_SECRET, signStripeLike, type FixtureState } from './providers';
import { ApiError, fromPg, unauthenticated } from './errors';
import { createVerifier, type VerifyAccessToken } from './auth/jwt';
import { IdpError, type IdentityProvider } from './auth/idp';
import { clearCookie, cookieMaxAge, cookieName, createSession, markSteppedUp, membershipFor, resolveSession, revokeSession, revokeUserSessions, sessionCookie } from './auth/sessions';
import { audit } from './audit';
import { RateLimiter } from '../../worker/lib/pay';
import { createStaticHandler } from '../static';
import * as crm from './crm';
import * as team from './team';
import * as tours from './tours';
import * as sprint from './sprint';
import * as sprintResults from './sprint-results';
import * as people from './people';
import * as qn from './questionnaires';
import * as appt from './appointments';
import * as sched from './scheduling';
import * as dl from './deliveries';
import * as com from './commercial';
import * as del from './delivery';
import * as plangen from './plan-generation';
import * as acad from './academy';
import * as prac from './practicals';
import * as appr from './approvals';
import * as an from './analytics';
import * as portal from './portal';
import * as pay from './pay';
import * as intake from './intake';
import * as wa from './messaging';
import * as dx from './diagnostics';
import * as aq from './adaptive';
import * as cat from './catalog';
import * as qw from './quick-wins';
import * as offers from './sprint-offers';
import * as mods from './modules';
import * as ex from './execution';
import * as td from './taskdesk';
import * as prop from './proposals';
import * as conn from './connectors';
import * as recon from './reconciliation';
import * as dash from './dashboard';
import * as billing from './billing';
import * as sm from './scalingmap';
import { registerLieRoutes } from './lie-routes';
import { registerAiRoutes } from './ai-routes';
import { inbox as taskInbox } from './task-inbox';
import { registerStudioRoutes } from './studio-routes';
import { registerStudioToolRoutes } from './studio-tools';
import { registerQuestionnaireFlowRoutes } from './questionnaire-flow-routes';
import { registerAnalyticsRoutes } from './analytics-routes';
import { registerBillingRoutes } from './billing-routes';
import { registerTeamRoutes } from './team-routes';
import { registerPortalRoutes } from './portal-routes';
import { registerG3Routes } from './g3-routes';
import { registerCollabRoutes } from './collab-routes';
import { registerVoiceRoutes } from './voice-routes';
import { registerAgentRuntimeRoutes } from './agent-runtime-routes';
import { registerOutreachPeopleRoutes } from './outreach-people-routes';
import { registerGuidedRoutes } from './guided-routes';
import { registerGrowthRoutes } from './growth-engine/routes';
import * as qual from './qualification';
import * as pu from './project-updates';
import { safeEqual } from './crypto';
import { transition, blockers, nextStage, STAGES, type EngagementRow } from './lifecycle';
import { replay } from './outbox';
import { assertClientAccess, member, requireRole } from './authz';

// The ops HTTP surface. Same-origin JSON API under /api, the ops SPA
// (index.html) and the client portal (portal.html) from OPS_STATIC_DIR.
//
// Request safety:
//   - every body/param/query is parsed with a Zod schema (typed validation)
//   - state-changing requests must come from OPS_PUBLIC_ORIGIN (Origin
//     header) and be JSON; provider webhooks are the only exception and are
//     authenticated by signature instead
//   - the session is an HttpOnly cookie; membership is re-read per request
//   - errors never echo internals; 5xx are logged with a correlation id

export interface OpsAppDeps {
  db: Db;
  cfg: OpsConfig;
  providers: Providers;
  idp: IdentityProvider;
  verify?: VerifyAccessToken;
  now?: () => Date;
  log?: (m: Record<string, unknown>) => void;
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
    ctx: Ctx;
  }
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const idParams = z.object({ id: uuid });
const versioned = z.object({ expectedVersion: z.number().int().min(1) });
const iso = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time');
const email = z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address');
const shortText = (max = 200) => z.string().trim().min(1).max(max);
/** A proposal option key. Deliberately loose: an option that is not in the version is a 422 from the server, not a 400. */
const optionKey = z.string().trim().min(1).max(40);
const empty = z.object({}).strict();

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function parse<T>(schema: ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value ?? {});
  } catch (err) {
    if (err instanceof ZodError) {
      throw new ApiError(400, 'invalid', 'Some fields are missing or not valid.', { fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    throw err;
  }
}

function readCookie(req: FastifyRequest, name: string): string | undefined {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

export async function buildOpsApp(deps: OpsAppDeps): Promise<FastifyInstance> {
  const { db, cfg, providers, idp } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m) => console.log(JSON.stringify({ time: new Date().toISOString(), ...m })));
  const verify = deps.verify ?? createVerifier(
    cfg.auth.mode === 'fixture'
      ? { hsSecret: cfg.auth.fixtureSecret }
      : {
          hsSecret: cfg.auth.jwtSecret,
          issuer: `${cfg.auth.supabaseUrl}/auth/v1`,
          jwks: cfg.auth.jwksUrl
            ? async () => {
                const r = await fetch(cfg.auth.jwksUrl!, { signal: AbortSignal.timeout(5000) });
                return ((await r.json()) as { keys: never[] }).keys;
              }
            : undefined,
        },
  );
  const loginLimiter = new RateLimiter(10, 60_000);
  // Password attempts: per IP+identifier (above), per identifier from any IP
  // (stops a distributed guess at one account) and per IP across identifiers.
  const accountLimiter = new RateLimiter(cfg.environment === 'test' ? 1000 : 20, 60_000);
  const loginIpLimiter = new RateLimiter(cfg.environment === 'test' ? 100_000 : 30, 60_000);
  const recoverLimiter = new RateLimiter(5, 15 * 60_000);
  // Per-factor limit stops code guessing; the per-IP ceiling stops spraying.
  const ipLimiter = new RateLimiter(cfg.environment === 'test' ? 100_000 : 120, 60_000);
  const guestLimiter = new RateLimiter(60, 60_000);
  // The website already limits each visitor; these cap the broker as a whole
  // and any single link.
  const payBrokerLimiter = new RateLimiter(cfg.environment === 'test' ? 100_000 : 600, 60_000);
  const payTokenLimiter = new RateLimiter(30, 60_000);
  // All quiz submissions arrive from the website's one server; the
  // per-visitor limit lives there. This only caps a runaway broker.
  const intakeLimiter = new RateLimiter(cfg.environment === 'test' ? 100_000 : 120, 60_000);
  const statics = await createStaticHandler(cfg.staticDir);

  const app = Fastify({ logger: false, bodyLimit: 8 * 1024 * 1024, trustProxy: true, genReqId: (req) => String(req.headers['x-request-id'] ?? randomUUID()).slice(0, 64) });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as FastifyRequest).rawBody = body as string;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'invalid_json', 'The request body is not valid JSON.'), undefined);
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.header(k, v);
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    const isWebhook = req.url.startsWith('/api/webhooks/');
    // The pay broker is server to server (the website's own server), so it
    // carries no browser Origin; it is authenticated by bearer secret instead.
    const isPayBroker = req.url.startsWith('/api/pay/') || req.url === '/api/intake/quiz';
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/') && !isWebhook) {
      const origin = req.headers.origin;
      if (!isPayBroker && origin !== cfg.publicOrigin) throw new ApiError(403, 'bad_origin', 'Cross-site request refused.');
      const ct = String(req.headers['content-type'] ?? '');
      if (!ct.startsWith('application/json')) throw new ApiError(415, 'json_only', 'Send JSON.');
    }
  });

  app.decorateRequest('ctx', null as unknown as Ctx);
  app.addHook('preHandler', async (req, reply) => {
    let principal: Principal = { kind: 'guest', organizationId: '', scope: 'anonymous' };
    if (req.url.startsWith('/api/') && !req.url.startsWith('/api/webhooks/') && !req.url.startsWith('/api/pay/') && req.url !== '/api/intake/quiz') {
      const token = readCookie(req, cookieName(cfg));
      const r = await resolveSession(db, cfg, token, req.headers['x-ops-org'] as string | undefined);
      if (r) {
        principal = r.principal;
        // Sliding renewal: logout and sign-in set their own cookie later and win.
        if (r.renewMaxAgeSec !== null && token) reply.header('Set-Cookie', sessionCookie(cfg, token, r.renewMaxAgeSec));
      }
    }
    req.ctx = { db, cfg, providers, principal, correlationId: String(req.id), now };
  });

  app.setErrorHandler(async (err, req, reply) => {
    const api = err instanceof ApiError ? err : fromPg(err);
    if (api) return reply.status(api.status).send({ error: api.message, code: api.code, ...(api.details ? { details: api.details } : {}), correlation_id: req.id });
    const fe = err as { statusCode?: number; code?: string };
    if (fe.statusCode && fe.statusCode < 500) return reply.status(fe.statusCode).send({ error: 'Request not accepted.', code: fe.code ?? 'bad_request', correlation_id: req.id });
    log({ level: 'error', msg: 'unhandled', path: req.url.split('?')[0].replace(/[0-9a-f-]{36}/gi, ':id').replace(/\/(q|lq|claim)\/[^/]+/, '/$1/:token').replace(/(\/webhooks\/docuseal\/[^/]+)\/[^/?]+/, '$1/:secret'), correlation_id: req.id, error: (err as Error).message });
    return reply.status(500).send({ error: 'Something went wrong. Try again; if it keeps happening, share this reference with the owner.', code: 'internal', correlation_id: req.id });
  });

  app.addHook('onResponse', async (req, reply) => {
    if (req.url.startsWith('/api/')) {
      log({ level: 'info', msg: 'request', method: req.method, path: req.url.split('?')[0].replace(/[0-9a-f-]{36}/gi, ':id').replace(/\/(q|lq|claim)\/[^/]+/, '/$1/:token').replace(/(\/webhooks\/docuseal\/[^/]+)\/[^/?]+/, '$1/:secret'), status: reply.statusCode, ms: Math.round(reply.elapsedTime), correlation_id: req.id });
    }
  });

  // Small route helper: typed params/body/query → handler(ctx, input).
  type H<P, B, Q> = (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>;
  function route<P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> }, h: H<P, B, Q>) {
    app.route({
      method,
      url,
      handler: async (req, reply) => {
        const params = s.params ? parse(s.params, req.params) : (undefined as P);
        const body = s.body ? parse(s.body, req.body) : (undefined as B);
        const query = s.query ? parse(s.query, req.query) : (undefined as Q);
        const out = await h(req.ctx, { params, body, query, req, reply });
        if (reply.sent) return reply;
        return reply.send(out ?? { ok: true });
      },
    });
  }

  // ── Health ────────────────────────────────────────────────────────────
  app.get('/healthz', async () => ({ status: 'ok', version: cfg.version }));
  // What a payment made right now would be: real money (live), Stripe test
  // mode, fixture, or nothing (off). Names and booleans only.
  const paymentsState = () => ({
    enabled: cfg.flags.payments,
    paused: cfg.pay.paused,
    mode: !cfg.flags.payments ? 'off' : providers.mode === 'fixture' ? 'fixture' : providers.payments.livemode ? 'live' : 'test',
    live_approval_ref: cfg.liveApprovalRef ? 'set' : 'unset',
  });
  const paymentsBanner = () => {
    const p = paymentsState();
    const mode = p.mode === 'live' ? 'LIVE PAYMENTS: real money' : p.mode === 'test' ? 'Test payments (Stripe test mode)' : p.mode === 'fixture' ? 'Fixture payments (no provider)' : 'Payments off';
    return p.paused && p.mode !== 'off' ? `${mode} · PAUSED: no new pay links or checkouts; webhooks still applied` : mode;
  };
  app.get('/readyz', async (_req, reply) => {
    let database = 'ok';
    let migrations: { pending: string[]; drift: string[]; applied: number } | null = null;
    try {
      const s = await migrationStatus(db);
      migrations = { pending: s.pending, drift: s.drift, applied: s.applied.length };
      if (s.pending.length || s.drift.length) database = 'migrations_pending';
    } catch {
      database = 'unreachable';
    }
    const ok = database === 'ok' && statics.ready;
    return reply.status(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable', banner: paymentsBanner(), payments: paymentsState(), checks: { database, static: statics.ready ? 'ok' : 'missing' }, migrations, manifest: runManifest(cfg) });
  });

  // ── Auth ──────────────────────────────────────────────────────────────
  route('GET', '/api/auth/config', {}, async () => ({ mode: cfg.auth.mode, environment: cfg.environment, providerMode: cfg.providerMode }));

  const authFail = (err: unknown): never => {
    if (err instanceof IdpError) {
      const status = err.code === 'unavailable' ? 503 : err.code === 'exists' ? 409 : err.code === 'password_rejected' ? 400 : 401;
      throw new ApiError(status, err.code, err.code === 'unavailable' ? 'Sign-in is temporarily unavailable. Try again in a minute.' : err.message);
    }
    throw err;
  };

  const tooMany = () => new ApiError(429, 'rate_limited', 'Too many attempts. Wait a minute and try again.');
  const badLogin = () => new ApiError(401, 'invalid_credentials', 'Username, email or password is incorrect.');

  // Sign-in accepts a username or an email. A username is only mapped to the
  // account's email here; the IdP still checks the password, the
  // authenticator code is still required, and the role still comes from the
  // membership. An unknown username gets the same answer as a wrong password.
  route('POST', '/api/auth/login', {
    body: z.object({ identifier: z.string().trim().min(1).max(254).optional(), email: z.string().trim().min(1).max(254).optional(), password: z.string().min(1).max(200) })
      .refine((b) => Boolean(b.identifier ?? b.email), { message: 'Enter your username or email.', path: ['identifier'] }),
  }, async (ctx, { body, req }) => {
    const identifier = (body.identifier ?? body.email!).toLowerCase();
    if (!loginIpLimiter.allow(`${req.ip}:login`) || !loginLimiter.allow(`${req.ip}:${identifier}`) || !accountLimiter.allow(`acct:${identifier}`)) throw tooMany();
    const loginEmail = await team.resolveLoginEmail(db, identifier);
    if (!loginEmail) {
      await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'login' } }, { action: 'auth.password', outcome: 'denied', organizationId: null, metadata: { reason: 'unknown_identifier' } });
      throw badLogin();
    }
    const r = await idp.signIn(loginEmail, body.password).catch(async (err) => {
      if (err instanceof IdpError && err.code === 'invalid_credentials') {
        await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'login' } }, { action: 'auth.password', outcome: 'denied', organizationId: null, metadata: { reason: 'invalid_credentials' } });
        throw badLogin();
      }
      return authFail(err);
    });
    const verified = r.factors.filter((f) => f.status === 'verified');
    await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'login' } }, { action: 'auth.password', outcome: 'succeeded', organizationId: null, metadata: { email: loginEmail } });
    return { next: verified.length ? 'verify' : 'enroll', pending: r.accessToken, factors: verified.map((f) => ({ id: f.id })) };
  });

  // Account setup is invitation-only: there is no public self-registration.
  // The email comes from the invitation, never from the browser, and the
  // password is chosen by the invitee on this page and sent only to the IdP.
  const inviteToken = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, 'That link is not valid.');
  const mask = (e: string) => {
    const [local, domain] = e.split('@');
    return `${local.slice(0, 1)}${'•'.repeat(Math.max(local.length - 1, 2))}@${domain}`;
  };
  // One answer for every unusable link: unknown, expired, revoked, claimed,
  // already used for a sign-up, or addressed to a different email.
  const inviteUnavailable = () => new ApiError(403, 'invite_unavailable', 'This setup link can’t be used. Ask the owner for a new one.');
  route('POST', '/api/auth/invitation', { body: z.object({ token: inviteToken }) }, async (_ctx, { body, req }) => {
    if (!loginIpLimiter.allow(`${req.ip}:invitation`)) throw tooMany();
    const inv = await team.openInvitation(db, body.token);
    if (!inv) throw inviteUnavailable();
    return { email: mask(inv.email), username: inv.username, role: inv.role };
  });

  route('POST', '/api/auth/signup', { body: z.object({ token: inviteToken, email: z.string().trim().min(3).max(254), password: z.string().min(12, 'Use at least 12 characters.').max(200) }) }, async (ctx, { body, req }) => {
    if (!loginIpLimiter.allow(`${req.ip}:signup`) || !accountLimiter.allow(`signup:${body.token}`)) throw tooMany();
    const guest = { ...ctx, principal: { kind: 'guest' as const, organizationId: '', scope: 'signup' } };
    const peek = await team.openInvitation(db, body.token);
    if (peek?.username && body.password.toLowerCase().includes(peek.username)) throw new ApiError(400, 'invalid', 'Choose a password that does not contain your username.');
    // Check and lock in one statement: open, unexpired, not yet used for a
    // sign-up, and addressed to the email entered here.
    const inv = await team.lockInvitationForSignup(db, body.token, body.email);
    if (!inv) {
      await audit(db, guest, { action: 'auth.signup', outcome: 'denied', organizationId: null, metadata: { reason: 'invitation_unavailable_or_mismatch' } });
      throw inviteUnavailable();
    }
    let r: Awaited<ReturnType<typeof idp.signUp>>;
    try {
      r = await idp.signUp(inv.email, body.password);
    } catch (err) {
      await team.releaseSignupLock(db, inv.id);
      return authFail(err);
    }
    await audit(db, guest, { action: 'auth.signup', subjectType: 'invitation', subjectId: inv.id, outcome: 'succeeded', organizationId: null, metadata: { role: inv.role } });
    return r.confirmationRequired ? { next: 'confirm_email' } : { next: 'enroll', pending: r.accessToken };
  });

  // Password recovery. The IdP emails a link to /reset-password; that page
  // posts the recovery token back with the new password and, when the
  // account has an authenticator, a current code. Every ops session for the
  // account is revoked afterwards. The answer never says whether the
  // account exists.
  route('POST', '/api/auth/recover', { body: z.object({ identifier: z.string().trim().min(1).max(254) }) }, async (ctx, { body, req }) => {
    const identifier = body.identifier.toLowerCase();
    if (!recoverLimiter.allow(`${req.ip}:recover`) || !recoverLimiter.allow(`acct:${identifier}`)) throw tooMany();
    const e = await team.resolveLoginEmail(db, identifier);
    if (e) await idp.recover(e, `${cfg.publicOrigin}/reset-password`).catch(authFail);
    await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'recover' } }, { action: 'auth.recover', outcome: e ? 'succeeded' : 'denied', organizationId: null });
    return { ok: true, message: 'If that account exists, a reset link is on its way to the email on file.' };
  });

  route('POST', '/api/auth/reset', {
    body: z.object({ recovery: z.string().min(20).max(4096), password: z.string().min(12, 'Use at least 12 characters.').max(200), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.').optional() }),
  }, async (ctx, { body, req, reply }) => {
    if (!loginIpLimiter.allow(`${req.ip}:reset`) || !ipLimiter.allow(`${req.ip}:mfa`)) throw tooMany();
    const claims = await verify(body.recovery).catch(() => {
      throw unauthenticated('This reset link has expired. Request a new one.');
    });
    // Fails closed: a reset always needs a verified authenticator and a
    // current code from it. If the factors cannot be read, or none come back
    // (whether the account has none or the IdP does not list them for a
    // recovery token), the reset is refused rather than allowed without a
    // second factor. The new password is only set with the aal2 token that
    // verifying the code returns, for the same user as the recovery link.
    const refuse = async (reason: string, status = 403, message = 'This reset can’t be completed without your authenticator. Ask the owner to reset your access.') => {
      await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'reset' } }, { action: 'auth.password_reset', outcome: 'denied', organizationId: null, metadata: { reason } });
      throw new ApiError(status, reason === 'factors_unavailable' ? 'mfa_unverifiable' : 'mfa_required', message);
    };
    let factors: Awaited<ReturnType<typeof idp.factors>>;
    try {
      factors = await idp.factors(body.recovery);
    } catch {
      return refuse('factors_unavailable', 503, 'Your authenticator could not be checked, so the password was not changed. Try again in a few minutes.');
    }
    const verified = factors.filter((f) => f.status === 'verified');
    if (!verified.length) return refuse((await team.hasMfaEvidence(db, claims.sub)) ? 'factors_missing_for_mfa_account' : 'no_verified_factor');
    if (!body.code) throw new ApiError(400, 'code_required', 'Enter the 6-digit code from your authenticator app.');
    if (!loginLimiter.allow(`mfa:${verified[0].id}`)) throw tooMany();
    const stepped = await idp.verifyTotp(body.recovery, verified[0].id, body.code).catch(authFail);
    const strong = await verify(stepped.accessToken).catch(() => null);
    if (!strong || strong.aal !== 'aal2' || strong.sub !== claims.sub) return refuse('aal2_not_confirmed');
    await idp.updatePassword(stepped.accessToken, body.password).catch(authFail);
    const revoked = await revokeUserSessions(db, claims.sub, 'password_reset');
    reply.header('Set-Cookie', clearCookie(cfg));
    await audit(db, { ...ctx, principal: { kind: 'guest', organizationId: '', scope: 'reset' } }, { action: 'auth.password_reset', outcome: 'succeeded', organizationId: null, metadata: { sessions_revoked: revoked } });
    return { ok: true };
  });

  route('POST', '/api/auth/mfa/enroll', { body: z.object({ pending: z.string().min(20).max(4096) }) }, async (_ctx, { body }) => {
    await verify(body.pending).catch(() => {
      throw unauthenticated('Your sign-in step expired. Start again.');
    });
    return idp.enrollTotp(body.pending).catch(authFail);
  });

  route('POST', '/api/auth/mfa/verify', {
    body: z.object({ pending: z.string().min(20).max(4096), factorId: z.string().min(1).max(100), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.'), purpose: z.enum(['login', 'step_up']).default('login') }),
  }, async (ctx, { body, reply, req }) => {
    if (!loginLimiter.allow(`mfa:${body.factorId}`) || !ipLimiter.allow(`${req.ip}:mfa`)) throw new ApiError(429, 'rate_limited', 'Too many attempts. Wait a minute and try again.');
    const r = await idp.verifyTotp(body.pending, body.factorId, body.code).catch(authFail);
    const claims = await verify(r.accessToken).catch(() => {
      throw unauthenticated('Could not confirm your sign-in. Start again.');
    });
    if (claims.aal !== 'aal2') throw new ApiError(401, 'mfa_required', 'Authenticator verification did not complete.');
    if (body.purpose === 'step_up') {
      const p = ctx.principal;
      if (p.kind !== 'user' || p.userId !== claims.sub) throw new ApiError(401, 'step_up_mismatch', 'Confirm with the account you are signed in as.');
      await markSteppedUp(db, p.sessionId, p.userId, now());
      await audit(db, ctx, { action: 'auth.step_up', outcome: 'succeeded' });
      return { ok: true, steppedUpUntil: new Date(now().getTime() + cfg.session.stepUpMinutes * 60_000).toISOString() };
    }
    const s = await createSession(db, cfg, { sub: claims.sub, email: claims.email, aal: 'aal2' }, now());
    reply.header('Set-Cookie', sessionCookie(cfg, s.token, cookieMaxAge(cfg, cfg.session.maxHours * 3600)));
    const m = await membershipFor(db, claims.sub);
    await audit(db, { ...ctx, principal: { kind: 'user', userId: claims.sub, email: claims.email, sessionId: s.id, aal: 'aal2', steppedUpAt: now(), membership: m } }, { action: 'auth.session', outcome: 'succeeded', organizationId: m?.organizationId ?? null });
    return { ok: true, membership: m ? { role: m.role, status: m.status } : null };
  });

  route('POST', '/api/auth/logout', { body: empty.optional() }, async (ctx, { reply }) => {
    if (ctx.principal.kind === 'user') await revokeSession(db, ctx.principal.sessionId, 'logout');
    reply.header('Set-Cookie', clearCookie(cfg));
    return { ok: true };
  });

  route('GET', '/api/me', {}, async (ctx) => {
    const p = ctx.principal;
    if (p.kind !== 'user') throw unauthenticated();
    const steppedUntil = p.steppedUpAt ? new Date(new Date(p.steppedUpAt).getTime() + cfg.session.stepUpMinutes * 60_000) : null;
    const org = p.membership ? await one<{ name: string; slug: string }>(db, 'select name, slug from ops.organizations where id=$1', [p.membership.organizationId]) : null;
    return {
      email: p.email,
      aal: p.aal,
      membership: p.membership ? { id: p.membership.id, role: p.membership.role, status: p.membership.status, displayName: p.membership.displayName, clientId: p.membership.clientId } : null,
      organization: org,
      steppedUpUntil: steppedUntil && steppedUntil > now() ? steppedUntil.toISOString() : null,
      flags: cfg.flags,
      providerMode: cfg.providerMode,
      environment: cfg.environment,
    };
  });

  // ── Team ──────────────────────────────────────────────────────────────
  route('POST', '/api/team/claim', { body: z.object({ token: z.string().min(20).max(100) }) }, (ctx, { body }) => team.claimInvitation(ctx, body.token));
  route('GET', '/api/team', {}, (ctx) => team.teamOverview(ctx));
  route('GET', '/api/team/assignable', {}, (ctx) => team.listAssignable(ctx));
  route('GET', '/api/me/checklist', {}, (ctx) => team.myChecklist(ctx));
  // First-login tours (interface v3): shown once per person, role and tour
  // version when OPS_FLAG_TOURS is on; replayable from the menu at any time.
  route('GET', '/api/me/tour', {}, (ctx) => tours.getTour(ctx, namedFlagOn(cfg, 'OPS_FLAG_TOURS')));
  route('POST', '/api/me/tour', { body: z.object({ version: z.number().int().min(1).max(1000), status: z.enum(['done', 'skipped']) }).strict() }, (ctx, { body }) => tours.recordTour(ctx, body));
  // Owner's 90-day sprint (docs/sprint-90), behind OPS_FLAG_SPRINT. Owner only.
  const sprintOn = () => namedFlagOn(cfg, 'OPS_FLAG_SPRINT');
  const sprintGuard = () => { if (!sprintOn()) throw new ApiError(404, 'not_found', 'That sprint does not exist or is not available to you.'); };
  const sprintChange = z.object({ idempotencyKey: z.string().min(8).max(120), expectedRevision: z.number().int().min(1) });
  const sprintText = z.string().trim().max(500);
  route('GET', '/api/sprint/today', {}, (ctx) => sprint.today(ctx, sprintOn()));
  route('GET', '/api/sprint/status', {}, (ctx) => sprint.status(ctx, sprintOn()));
  route('GET', '/api/sprint/results', {}, (ctx) => sprintResults.results(ctx, sprintOn()));
  route('POST', '/api/sprint/start', { body: z.object({ idempotencyKey: z.string().min(8).max(120) }).strict() }, (ctx, { body }) => sprint.start(ctx, sprintOn(), body));
  route('POST', '/api/sprint/day', { body: sprintChange.extend({ mode: z.enum(['sales', 'delivery', 'commitments']).optional(), reason: sprintText.nullish(), minutesAvailable: z.number().int().min(0).max(1440).nullish(), blocker: sprintText.nullish(), nextAction: sprintText.nullish() }).strict() },
    (ctx, { body }) => { sprintGuard(); return sprint.setDay(ctx, body); });
  route('POST', '/api/sprint/close', { body: sprintChange.extend({ blocker: sprintText.nullish(), nextAction: sprintText.nullish() }).strict() }, (ctx, { body }) => { sprintGuard(); return sprint.closeDay(ctx, body); });
  route('POST', '/api/sprint/reopen', { body: sprintChange.strict() }, (ctx, { body }) => { sprintGuard(); return sprint.reopenDay(ctx, body); });
  route('POST', '/api/sprint/defer', { body: sprintChange.extend({ sourceType: z.string().regex(/^[a-z][a-z_]{1,40}$/), sourceId: z.string().min(1).max(100), reason: sprintText.min(1), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict() },
    (ctx, { body }) => { sprintGuard(); return sprint.defer(ctx, body); });
  route('POST', '/api/sprint/policy', { body: sprintChange.extend({ reason: sprintText.min(1), market: z.string().trim().min(1).max(200).optional(), caps: z.object({ quick_wins: z.number().int().min(0).max(100), growth: z.number().int().min(0).max(100), routine: z.number().int().min(0).max(100), demos: z.number().int().min(0).max(50) }).partial().strict().optional() }).strict() },
    (ctx, { body }) => { sprintGuard(); return sprint.setPolicy(ctx, body); });
  route('POST', '/api/sprint/finish', { body: sprintChange.extend({ reason: sprintText.min(1) }).strict() }, (ctx, { body }) => { sprintGuard(); return sprint.finish(ctx, body); });
  route('POST', '/api/me/checklist', { body: z.object({ key: shortText(40) }) }, (ctx, { body }) => team.completeChecklistItem(ctx, body.key));
  route('PATCH', '/api/me/profile', { body: z.object({ displayName: shortText(80) }) }, (ctx, { body }) => team.updateProfile(ctx, body.displayName));
  route('POST', '/api/team/invitations', { body: z.object({ email, role: z.enum(['owner', 'manager', 'staff', 'client']), clientId: uuid.nullish() }) }, (ctx, { body }) => team.createInvitation(ctx, body));
  route('POST', '/api/team/invitations/:id/revoke', { params: idParams, body: empty.optional() }, (ctx, { params }) => team.revokeInvitation(ctx, params.id));
  route('POST', '/api/team/members/:id/status', { params: idParams, body: z.object({ status: z.enum(['active', 'suspended', 'offboarded']), reason: shortText(500) }) }, (ctx, { params, body }) => team.setMembershipStatus(ctx, params.id, body.status, body.reason));
  route('POST', '/api/team/members/:id/role', { params: idParams, body: z.object({ role: z.enum(['owner', 'manager', 'staff']) }) }, (ctx, { params, body }) => team.setRole(ctx, params.id, body.role));
  route('POST', '/api/team/members/:id/access', { params: idParams, body: z.object({ clientId: uuid, grant: z.boolean() }) }, (ctx, { params, body }) => team.grantClientAccess(ctx, params.id, body.clientId, body.grant));
  // DEV-062 / FG-133: person page, onboarding checklist ticks, access removal.
  route('GET', '/api/team/people/:id', { params: idParams }, (ctx, { params }) => people.personPage(ctx, params.id));
  route('POST', '/api/team/people/:id/checklist', { params: idParams, body: z.object({ key: shortText(40), done: z.boolean() }) }, (ctx, { params, body }) => people.tickChecklist(ctx, params.id, body.key, body.done));
  route('POST', '/api/team/people/:id/remove-access', { params: idParams, body: z.object({ reassignTo: uuid.nullable(), reason: shortText(500) }) }, (ctx, { params, body }) => people.removeAccess(ctx, params.id, body));

  // ── CRM: companies, contacts, notes, follow-ups ───────────────────────
  route('GET', '/api/clients', { query: z.object({ q: z.string().max(100).optional(), owner: uuid.optional(), status: z.enum(['prospect', 'active', 'former']).optional(), stage: z.enum([...STAGES, 'closed']).optional(), archived: z.enum(['true', 'false']).optional() }) },
    (ctx, { query }) => crm.listClients(ctx, { ...query, archived: query.archived === 'true' }));
  route('POST', '/api/clients', { body: z.object({ name: shortText(), domain: z.string().max(200).nullish(), ownerMembershipId: uuid.nullish(), isDemo: z.boolean().optional() }) }, (ctx, { body }) => crm.createClient(ctx, body));
  route('GET', '/api/clients/:id', { params: idParams }, (ctx, { params }) => crm.getClient(ctx, params.id));
  route('PATCH', '/api/clients/:id', { params: idParams, body: versioned.extend({ name: shortText().optional(), domain: z.string().max(200).nullish(), ownerMembershipId: uuid.optional(), status: z.enum(['prospect', 'active', 'former']).optional() }) },
    (ctx, { params, body }) => crm.updateClient(ctx, params.id, body.expectedVersion, body));
  route('POST', '/api/clients/:id/archive', { params: idParams, body: z.object({ archived: z.boolean() }) }, (ctx, { params, body }) => crm.archiveClient(ctx, params.id, body.archived));
  route('GET', '/api/clients/:id/timeline', { params: idParams }, (ctx, { params }) => crm.timeline(ctx, params.id));
  route('POST', '/api/clients/:id/contacts', { params: idParams, body: z.object({ id: uuid.optional(), expectedVersion: z.number().int().optional(), fullName: shortText(), email: z.string().max(254).nullish(), phone: z.string().max(40).nullish(), title: z.string().max(100).nullish(), isPrimary: z.boolean().optional() }) },
    (ctx, { params, body }) => crm.upsertContact(ctx, params.id, body));
  route('POST', '/api/clients/:id/contacts/:contactId/archive', { params: z.object({ id: uuid, contactId: uuid }), body: empty.optional() }, (ctx, { params }) => crm.archiveContact(ctx, params.id, params.contactId));
  route('POST', '/api/clients/:id/notes', { params: idParams, body: z.object({ body: shortText(10000), engagementId: uuid.nullish() }) }, (ctx, { params, body }) => crm.addNote(ctx, params.id, body.body, body.engagementId));
  route('POST', '/api/clients/:id/follow-ups', { params: idParams, body: z.object({ title: shortText(), dueAt: iso, assigneeMembershipId: uuid.optional(), engagementId: uuid.nullish() }) }, (ctx, { params, body }) => crm.addFollowUp(ctx, params.id, body));
  route('POST', '/api/clients/:id/follow-ups/:fid/done', { params: z.object({ id: uuid, fid: uuid }), body: empty.optional() }, (ctx, { params }) => crm.completeFollowUp(ctx, params.id, params.fid));
  route('POST', '/api/clients/:id/engagements', { params: idParams, body: z.object({ title: shortText(), primaryContactId: uuid.nullish() }) }, (ctx, { params, body }) => crm.createEngagement(ctx, params.id, body));
  route('GET', '/api/clients/:id/deliveries', { params: idParams }, (ctx, { params }) => dl.deliveriesFor(ctx, params.id));
  route('GET', '/api/clients/:id/appointments', { params: idParams }, (ctx, { params }) => appt.appointmentsFor(ctx, params.id));
  route('POST', '/api/clients/:id/deliveries', { params: idParams, body: z.object({ engagementId: uuid.nullish(), contactId: uuid, kind: z.enum(['document', 'calendar_link', 'outreach']), subject: shortText(200), text: shortText(20000), subjectType: z.enum(['proposal_version', 'artifact_version', 'appointment']).optional(), subjectId: uuid.optional(), idempotencyKey: z.string().min(8).max(120) }) },
    (ctx, { params, body }) => dl.draftDelivery(ctx, params.id, body));

  // ── Pipeline & lifecycle ──────────────────────────────────────────────
  route('GET', '/api/pipeline', { query: z.object({ q: z.string().max(100).optional(), owner: uuid.optional(), stage: z.enum([...STAGES, 'closed']).optional(), status: z.enum(['open', 'paused', 'won', 'lost', 'completed']).optional(), nextActionDue: z.enum(['overdue', 'week', 'none']).optional() }) },
    (ctx, { query }) => crm.pipeline(ctx, query));
  route('PATCH', '/api/engagements/:id', { params: idParams, body: versioned.extend({ nextAction: z.string().max(300).nullish(), nextActionDue: iso.nullish(), primaryContactId: uuid.nullish(), ownerMembershipId: uuid.nullish(), status: z.enum(['open', 'paused', 'won', 'completed']).optional() }) },
    (ctx, { params, body }) => crm.updateEngagement(ctx, params.id, body.expectedVersion, body));
  route('GET', '/api/engagements/:id/blockers', { params: idParams }, async (ctx, { params }) => {
    member(ctx);
    const e = await one<EngagementRow>(db, `select * from ops.engagements where id=$1`, [params.id]);
    if (!e) throw new ApiError(404, 'not_found', 'That engagement does not exist.');
    await assertClientAccess(ctx, db, e.client_id);
    const next = nextStage(e.stage);
    return { stage: e.stage, next, reasons: next ? await blockers(db, e, next) : [] };
  });
  route('POST', '/api/engagements/:id/transition', { params: idParams, body: versioned.extend({ to: z.enum([...STAGES, 'closed']), idempotencyKey: z.string().min(8).max(120), reason: z.string().max(500).optional(), override: z.boolean().optional() }) },
    (ctx, { params, body }) => transition(ctx, { engagementId: params.id, ...body }));
  route('GET', '/api/engagements/:id/commercial', { params: idParams }, (ctx, { params }) => prop.commercialWithFlags(ctx, params.id));

  // Scaling Map (DEV-120): read-only, scoped like the client record.
  route('GET', '/api/scaling-map', { query: z.object({ demo: z.enum(['true', 'false']).optional() }).strict() }, (ctx, { query }) => sm.companyMap(ctx, { includeDemo: query.demo === 'true' }));
  route('GET', '/api/clients/:id/scaling-map', { params: idParams }, (ctx, { params }) => sm.clientMap(ctx, params.id));
  route('GET', '/api/engagements/:id/questionnaires', { params: idParams }, (ctx, { params }) => qn.submissionsFor(ctx, params.id));

  // ── Leads, consent, imports ───────────────────────────────────────────
  route('GET', '/api/leads', { query: z.object({ status: z.enum(['new', 'reviewing', 'converted', 'disqualified', 'duplicate']).optional(), source: z.string().max(40).optional() }) }, (ctx, { query }) => crm.leadInbox(ctx, query));
  route('POST', '/api/leads', { body: z.object({ businessName: shortText(), contactName: z.string().max(200).nullish(), contactEmail: z.string().max(254).nullish(), contactPhone: z.string().max(40).nullish(), domain: z.string().max(200).nullish(), attribution: z.object({ channel: shortText(40), campaign: z.string().max(100).optional() }).optional(), isDemo: z.boolean().optional() }) },
    (ctx, { body }) => crm.createManualLead(ctx, body));
  route('POST', '/api/leads/:id/convert', { params: idParams, body: z.object({ clientId: uuid.optional() }) }, (ctx, { params, body }) => crm.convertLead(ctx, params.id, body));
  route('POST', '/api/leads/:id/disqualify', { params: idParams, body: z.object({ reason: shortText(300) }) }, (ctx, { params, body }) => crm.disqualifyLead(ctx, params.id, body.reason));
  // WhatsApp (issue #21): owner/manager only; every send is owner-approved.
  route('GET', '/api/leads/:id/whatsapp', { params: idParams }, (ctx, { params }) => wa.leadConversation(ctx, params.id));
  route('POST', '/api/leads/:id/whatsapp/drafts', { params: idParams, body: z.object({ templateId: uuid.optional(), params: z.array(z.string().max(200)).max(10).optional(), text: z.string().trim().min(1).max(4096).optional(), idempotencyKey: z.string().min(8).max(120) }) },
    (ctx, { params, body }) => wa.draftWhatsapp(ctx, params.id, body));
  route('POST', '/api/leads/:id/whatsapp/timezone', { params: idParams, body: z.object({ timezone: z.string().max(64).nullable() }) }, (ctx, { params, body }) => wa.setThreadTimezone(ctx, params.id, body.timezone));
  route('POST', '/api/leads/:id/whatsapp/opt-out', { params: idParams, body: z.object({ reason: shortText(300) }) }, (ctx, { params, body }) => wa.optOutLead(ctx, params.id, body.reason));
  // Lead qualification script (issue #22, DEV-054): owner/manager; the
  // settings are the owner's, and auto mode needs a step-up (D-15).
  route('GET', '/api/leads/:id/qualification', { params: idParams }, (ctx, { params }) => qual.qualificationView(ctx, params.id));
  route('POST', '/api/leads/:id/qualification/start', { params: idParams, body: empty.optional() }, (ctx, { params }) => qual.startForLead(ctx, params.id));
  route('POST', '/api/leads/:id/qualification/answer', { params: idParams, body: z.object({ questionIndex: z.number().int().min(0).max(2), choice: z.number().int().min(0).max(9) }) },
    (ctx, { params, body }) => qual.recordAnswer(ctx, params.id, body));
  route('POST', '/api/leads/:id/qualification/reoffer', { params: idParams, body: empty.optional() }, (ctx, { params }) => qual.reofferForLead(ctx, params.id));
  route('POST', '/api/leads/:id/qualification/resume', { params: idParams, body: empty.optional() }, (ctx, { params }) => qual.resumeForLead(ctx, params.id));
  route('POST', '/api/leads/:id/qualification/stop', { params: idParams, body: z.object({ reason: shortText(300) }) }, (ctx, { params, body }) => qual.stopForLead(ctx, params.id, body.reason));
  route('POST', '/api/leads/:id/qualification/dismiss', { params: idParams, body: empty.optional() }, (ctx, { params }) => qual.dismissForLead(ctx, params.id));
  route('GET', '/api/qualification/settings', {}, (ctx) => qual.getSettings(ctx));
  route('PUT', '/api/qualification/settings', { body: z.object({
    enabled: z.boolean(), mode: z.enum(['approve', 'auto']),
    inviteTemplate: z.string().regex(/^[a-z0-9_]{1,512}$/).nullable(), nudgeTemplate: z.string().regex(/^[a-z0-9_]{1,512}$/).nullable(),
    templateLanguage: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/), organizerMembershipId: uuid.nullable(),
  }) }, (ctx, { body }) => qual.saveSettings(ctx, body));
  route('GET', '/api/whatsapp/templates', {}, (ctx) => wa.listTemplates(ctx));
  route('POST', '/api/whatsapp/templates', { body: z.object({ name: z.string().regex(/^[a-z0-9_]{1,512}$/), language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/), category: z.enum(['utility', 'marketing', 'authentication']), bodyPreview: shortText(1024), paramCount: z.number().int().min(0).max(10) }) },
    (ctx, { body }) => wa.saveTemplate(ctx, body));
  route('POST', '/api/whatsapp/templates/:id/approve', { params: idParams, body: empty.optional() }, (ctx, { params }) => wa.approveTemplate(ctx, params.id));
  route('POST', '/api/whatsapp/templates/sync', { body: empty.optional() }, (ctx) => wa.syncTemplates(ctx));
  route('POST', '/api/consents', { body: z.object({ email, channel: z.enum(['email', 'sms', 'phone', 'all']), kind: z.enum(['consent', 'suppression']), reason: shortText(300), source: shortText(60) }) }, (ctx, { body }) => crm.recordConsent(ctx, body));
  route('POST', '/api/consents/:id/lift', { params: idParams, body: empty.optional() }, (ctx, { params }) => crm.liftSuppression(ctx, params.id));
  const importRow = z.object({ sourceRef: shortText(100), businessName: z.string().max(200).default(''), contactName: z.string().max(200).nullish(), contactEmail: z.string().max(254).nullish(), contactPhone: z.string().max(40).nullish(), domain: z.string().max(200).nullish(), legacyStatus: z.string().max(30).optional(), receivedAt: iso.optional(), organizationSlug: z.string().max(63).optional() });
  route('POST', '/api/imports/dry-run', { body: z.object({ source: z.enum(['csv', 'website_legacy']), rows: z.array(importRow).max(5000).optional() }) }, async (ctx, { body }) => {
    requireRole(ctx, 'owner', 'manager');
    const rows = body.source === 'website_legacy' ? await crm.readLegacyWebsite(db) : (body.rows ?? []);
    return crm.importDryRun(ctx, body.source, rows);
  });
  route('POST', '/api/imports/:id/apply', { params: idParams, body: empty.optional() }, (ctx, { params }) => crm.importApply(ctx, params.id));
  route('POST', '/api/imports/:id/rollback', { params: idParams, body: empty.optional() }, (ctx, { params }) => crm.importRollback(ctx, params.id));

  // ── Questionnaires (staff) ────────────────────────────────────────────
  route('GET', '/api/questionnaires', {}, (ctx) => qn.listTemplates(ctx));
  route('POST', '/api/questionnaires', { body: z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/), name: shortText(), questions: z.array(z.object({ key: z.string().max(41), prompt: shortText(500), type: z.enum(['text', 'long', 'number', 'choice', 'contact', 'palette', 'upload']), category: z.string().max(80).optional(), options: z.array(z.string().max(200)).max(20).optional(), required: z.boolean().optional() })).min(1).max(80) }) },
    (ctx, { body }) => qn.createVersion(ctx, body.key, body.name, body.questions));
  route('POST', '/api/questionnaires/versions/:id/publish', { params: idParams, body: empty.optional() }, (ctx, { params }) => qn.publishVersion(ctx, params.id));
  route('POST', '/api/engagements/:id/questionnaire-links', { params: idParams, body: z.object({ contactId: uuid, versionId: uuid.optional() }) }, (ctx, { params, body }) => qn.createLink(ctx, params.id, body.contactId, body.versionId));
  route('POST', '/api/questionnaire-links/:id/rotate', { params: idParams, body: empty.optional() }, (ctx, { params }) => qn.rotateLink(ctx, params.id));

  // ── Questionnaires (guest, scoped link) ───────────────────────────────
  const token = z.object({ token: z.string().min(20).max(100) });
  const guestGuard = (req: FastifyRequest) => {
    if (!guestLimiter.allow(req.ip)) throw new ApiError(429, 'rate_limited', 'Slow down a little and try again.');
  };
  route('GET', '/api/q/:token', { params: token }, async (_ctx, { params, req }) => { guestGuard(req); return qn.guestLoad(db, params.token); });
  route('POST', '/api/q/:token/autosave', { params: token, body: z.object({ answers: z.record(z.string(), z.unknown()) }) }, async (ctx, { params, body, req }) => { guestGuard(req); return qn.guestAutosave(ctx, params.token, body.answers); });
  registerLieRoutes(route, db, guestGuard);
  registerQuestionnaireFlowRoutes(route, db, guestGuard);
  registerAiRoutes(route, db);
  registerStudioRoutes(route, db);
  registerStudioToolRoutes(route, db);
  registerAnalyticsRoutes(route, db);
  registerBillingRoutes(route, db);
  registerTeamRoutes(route, db);
  registerPortalRoutes(route, db);
  registerG3Routes(route, db);
  registerCollabRoutes(route, db);
  registerVoiceRoutes(route, db);
  registerAgentRuntimeRoutes(route, db);
  registerOutreachPeopleRoutes(route, db);
  registerGuidedRoutes(route, db);
  registerGrowthRoutes(route, db);
  route('POST', '/api/q/:token/submit', { params: token, body: z.object({ answers: z.record(z.string(), z.unknown()) }) }, async (ctx, { params, body, req }) => { guestGuard(req); return qn.guestSubmit(ctx, params.token, body.answers); });

  // ── Appointments & deliveries ─────────────────────────────────────────
  const apptBody = z.object({ startsAt: iso, durationMinutes: z.number().int().min(10).max(120), timezone: shortText(60), idempotencyKey: z.string().min(8).max(120) });
  route('POST', '/api/engagements/:id/appointments', { params: idParams, body: apptBody.extend({ contactId: uuid.nullish(), organizerMembershipId: uuid.optional() }) }, (ctx, { params, body }) => appt.requestAppointment(ctx, params.id, body));
  route('POST', '/api/appointments/:id/cancel', { params: idParams, body: z.object({ reason: shortText(300) }) }, (ctx, { params, body }) => appt.cancelAppointment(ctx, params.id, body.reason));
  route('POST', '/api/appointments/:id/reschedule', { params: idParams, body: apptBody }, (ctx, { params, body }) => appt.rescheduleAppointment(ctx, params.id, body));
  route('POST', '/api/appointments/:id/outcome', { params: idParams, body: z.object({ attended: z.boolean(), outcome: shortText(2000), nextAction: z.string().max(300).optional() }) }, (ctx, { params, body }) => appt.recordOutcome(ctx, params.id, body));
  // ── Scheduling: Google Calendar + Meet (issue #20) ────────────────────
  route('GET', '/api/calendar/connection', {}, (ctx) => sched.connectionStatus(ctx));
  route('POST', '/api/calendar/connect', { body: empty.optional() }, (ctx) => sched.startConnect(ctx));
  route('POST', '/api/calendar/disconnect', { body: empty.optional() }, (ctx) => sched.disconnect(ctx));
  // Google sends the browser back here (a top-level GET). Every outcome is
  // a redirect to the Team page with a short status word; nothing else
  // about the attempt is shown.
  app.get('/api/calendar/google/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const pick = (v: unknown) => (typeof v === 'string' && v.length <= 2048 ? v : undefined);
    const outcome = await sched.finishConnect(req.ctx, { code: pick(q.code), state: pick(q.state), error: pick(q.error) });
    return reply.redirect(`/app/team?calendar=${outcome}`, 303);
  });
  route('POST', '/api/engagements/:id/offer', { params: idParams, body: z.object({ organizerMembershipId: uuid.optional(), minutes: z.number().int().min(15).max(120).multipleOf(15).optional() }) }, (ctx, { params, body }) => sched.offerTimes(ctx, params.id, body));
  route('GET', '/api/engagements/:id/holds', { params: idParams }, (ctx, { params }) => sched.holdsFor(ctx, params.id));
  route('POST', '/api/holds/:id/book', { params: idParams, body: z.object({ contactId: uuid.nullish(), idempotencyKey: z.string().min(8).max(120) }) }, (ctx, { params, body }) => sched.bookHold(ctx, params.id, body));
  route('POST', '/api/offers/:id/release', { params: idParams, body: empty.optional() }, (ctx, { params }) => sched.releaseOffer(ctx, params.id));
  route('POST', '/api/appointments/:id/calendar-link', { params: idParams, body: empty.optional() }, (ctx, { params }) => appt.draftCalendarLink(ctx, params.id));
  route('POST', '/api/deliveries/:id/approve', { params: idParams, body: z.object({ payloadHash: z.string().length(64) }) }, (ctx, { params, body }) => dl.approveDelivery(ctx, params.id, body.payloadHash));
  route('POST', '/api/deliveries/:id/cancel', { params: idParams, body: empty.optional() }, (ctx, { params }) => dl.cancelDelivery(ctx, params.id));
  route('POST', '/api/deliveries/:id/retry', { params: idParams, body: empty.optional() }, (ctx, { params }) => dl.retryDelivery(ctx, params.id));

  // ── Proposals, agreements, billing, onboarding ────────────────────────
  route('POST', '/api/engagements/:id/proposals', { params: idParams, body: z.object({
    currency: z.string().length(3), scope: shortText(20000), internalNotes: z.string().max(5000).optional(), expiresAt: iso.nullish(),
    lineItems: z.array(z.object({ description: shortText(300), quantity: z.number().int().min(1).max(1000), unitMinor: z.number().int().min(0).max(1e10) }).strict()).min(1).max(50),
    paymentPlan: z.array(z.object({ label: shortText(80), percent: z.number().int().min(1).max(100), dueDays: z.number().int().min(0).max(365) }).strict()).min(1).max(12),
  // strict: a browser-sent total, amount or discount is refused, not silently ignored.
  }).strict() }, (ctx, { params, body }) => com.createProposalVersion(ctx, params.id, body));
  route('POST', '/api/proposals/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => com.submitProposal(ctx, params.id));
  route('POST', '/api/proposals/:id/record-acceptance', { params: idParams, body: z.object({ contentHash: z.string().length(64), contactId: uuid, option: optionKey.optional() }) }, (ctx, { params, body }) => com.recordAcceptance(ctx, params.id, body.contentHash, body.contactId, body.option ?? null));
  // ── Proposal options builder (DEV-132): prices come only from approved catalog versions ──
  const optionsBody = z.object({
    currency: z.string().length(3), scope: shortText(20000), internalNotes: z.string().max(5000).optional(), expiresAt: iso.nullish(),
    paymentPlan: z.array(z.object({ label: shortText(80), percent: z.number().int().min(1).max(100), dueDays: z.number().int().min(0).max(365) }).strict()).min(1).max(12),
    options: z.array(z.object({
      name: shortText(60), summary: z.string().max(2000).nullish(),
      lines: z.array(z.object({
        catalogVersionId: uuid.optional(), recommendationId: uuid.optional(), quantity: z.number().int().min(1).max(1000), pricePoint: z.enum(['min', 'max']).optional(),
        // A custom line, a price override or a discount: each with a reason, and each confirmed by the owner at approval.
        custom: z.object({
          name: shortText(200), description: z.string().trim().max(2000).nullish(), unitMinor: z.number().int().min(0).max(100_000_000),
          feeType: z.enum(['one_time', 'setup', 'recurring']), interval: z.enum(['month', 'year']).nullish(), reason: shortText(500),
          deliverables: z.array(shortText(300)).max(30).optional(),
        }).strict().optional(),
        override: z.object({ unitMinor: z.number().int().min(0).max(100_000_000), reason: shortText(500) }).strict().nullish(),
        discount: z.object({ percent: z.number().int().min(1).max(100).nullish(), amountMinor: z.number().int().min(1).max(100_000_000).nullish(), reason: shortText(500) }).strict().nullish(),
      }).strict()
        .refine((l) => [l.catalogVersionId, l.recommendationId, l.custom].filter(Boolean).length === 1, 'Give one of: a catalog version, a recommendation or a custom line.')).min(1).max(30),
    }).strict()).min(1).max(prop.MAX_OPTIONS),
  // strict: a browser-sent total or line amount is refused, not silently ignored. Prices
  // other than the approved catalog price come only as a reasoned override, discount or
  // custom line, which the owner confirms line by line before approving.
  }).strict();
  route('GET', '/api/engagements/:id/proposal-builder', { params: idParams }, (ctx, { params }) => prop.builderSources(ctx, params.id));
  route('POST', '/api/engagements/:id/proposal-options/preview', { params: idParams, body: optionsBody }, (ctx, { params, body }) => prop.previewOptions(ctx, params.id, body));
  route('POST', '/api/engagements/:id/proposal-options', { params: idParams, body: optionsBody }, (ctx, { params, body }) => prop.createOptionsProposal(ctx, params.id, body));
  route('POST', '/api/proposals/:id/agreement', { params: idParams, body: z.object({ templateRef: shortText(60), templateVersion: shortText(40), agencySignerName: shortText(), agencySignerEmail: email }) }, (ctx, { params, body }) => com.createAgreementDraft(ctx, params.id, body));
  route('POST', '/api/agreements/:id/countersign', { params: idParams, body: empty.optional() }, (ctx, { params }) => com.countersign(ctx, params.id));
  route('POST', '/api/agreements/:id/cancel', { params: idParams, body: z.object({ reason: shortText(300) }) }, (ctx, { params, body }) => com.cancelAgreement(ctx, params.id, body.reason));
  // DEV-101: each waived project requirement is named explicitly (owner + step-up, audited).
  const waivable = z.enum(['payment_verified', 'countersigned']);
  const waiverReason = z.string().trim().min(5).max(500);
  route('POST', '/api/engagements/:id/manual-onboarding', { params: idParams, body: z.object({
    reason: waiverReason,
    waive: z.array(waivable).min(1).max(2).refine((a) => new Set(a).size === a.length, 'Each requirement can be waived once.'),
  }).strict() }, (ctx, { params, body }) => com.authorizeManualOnboarding(ctx, params.id, body.reason, body.waive));
  route('POST', '/api/engagements/:id/requirement-waivers', { params: idParams, body: z.object({ requirement: waivable, reason: waiverReason }).strict() },
    (ctx, { params, body }) => com.waiveProjectRequirement(ctx, params.id, body.requirement, body.reason));
  route('POST', '/api/engagements/:id/onboarding', { params: idParams, body: empty.optional() }, (ctx, { params }) => com.startOnboarding(ctx, params.id));
  route('GET', '/api/onboarding-items/:id/file', { params: idParams }, async (ctx, { params, reply }) => {
    const f = await sys.onboardingFile(ctx, params.id);
    reply.header('Content-Type', f.mime).header('Content-Disposition', `attachment; filename="${f.filename.replace(/[^\w.-]/g, '_')}"`).header('Cache-Control', 'no-store');
    return reply.send(f.body);
  });
  route('POST', '/api/onboarding-items/:id', { params: idParams, body: z.object({ status: z.enum(['accepted', 'waived', 'returned', 'submitted']), note: z.string().max(1000).optional() }) }, (ctx, { params, body }) => com.setOnboardingItem(ctx, params.id, body.status, body.note));

  // ── Projects, plans, tasks, dispatch, artifacts, service ──────────────
  route('GET', '/api/projects', {}, (ctx) => del.projectsList(ctx));
  route('GET', '/api/project-candidates', {}, (ctx) => del.projectCandidates(ctx));
  route('POST', '/api/engagements/:id/project', { params: idParams, body: z.object({ name: shortText().optional() }) }, (ctx, { params, body }) => del.createProject(ctx, params.id, body.name));
  route('GET', '/api/projects/:id/plan', { params: idParams }, (ctx, { params }) => del.planView(ctx, params.id));
  route('POST', '/api/projects/:id/plan', { params: idParams, body: z.object({
    basedOnVersion: z.number().int().min(1), objectives: z.array(shortText(300)).max(20), baseline: z.record(z.string(), z.unknown()),
    targets: z.array(z.object({ kpi: shortText(100), from: z.number().nullish(), to: z.number(), by: z.string().max(40).nullish() })).max(20), strategy: z.string().max(20000),
    priorities: z.array(shortText(200)).max(20), deliverables: z.array(shortText(200)).max(50), budgetMinor: z.number().int().min(0).nullish(),
    milestones: z.array(z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), title: shortText(), dueAt: iso.nullish(), ownerMembershipId: uuid.nullish(), budgetMinor: z.number().int().min(0).nullish(), dependsOn: z.array(z.string()).max(20).optional() })).max(50),
    changeSummary: shortText(500),
  }) }, (ctx, { params, body }) => del.revisePlan(ctx, params.id, body));
  // DEV-140/141: generate a draft plan from the accepted option; progress, health and gates.
  route('POST', '/api/projects/:id/plan/generate', { params: idParams, body: empty.optional() }, (ctx, { params }) => plangen.generatePlan(ctx, params.id));
  route('GET', '/api/projects/:id/progress', { params: idParams }, (ctx, { params }) => plangen.projectProgress(ctx, params.id));
  // Project status updates to the client (issue #63). Owner only; nothing
  // sends without the owner's preview and separate Send click.
  route('GET', '/api/projects/:id/updates/composer', { params: idParams }, (ctx, { params }) => pu.composer(ctx, params.id));
  route('GET', '/api/projects/:id/updates', { params: idParams }, (ctx, { params }) => pu.history(ctx, params.id));
  route('POST', '/api/projects/:id/updates', { params: idParams, body: z.object({ contactId: uuid, subject: shortText(200), body: shortText(10000), includeProgress: z.boolean(), deliverableVersionIds: z.array(uuid).max(20), idempotencyKey: z.string().min(8).max(120), replaces: uuid.nullish() }).strict() },
    (ctx, { params, body }) => pu.draftUpdate(ctx, params.id, body));
  route('POST', '/api/projects/:id/updates/:did/send', { params: z.object({ id: uuid, did: uuid }), body: z.object({ payloadHash: z.string().length(64) }).strict() },
    (ctx, { params, body }) => pu.sendUpdate(ctx, params.id, params.did, body.payloadHash));
  route('POST', '/api/projects/:id/updates/:did/discard', { params: z.object({ id: uuid, did: uuid }), body: empty.optional() }, (ctx, { params }) => pu.discardUpdate(ctx, params.id, params.did));
  route('POST', '/api/plans/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => del.submitPlan(ctx, params.id));
  route('GET', '/api/tasks', { query: z.object({ projectId: uuid.optional(), mine: z.enum(['true', 'false']).optional(), status: z.string().max(20).optional() }) }, (ctx, { query }) => del.tasksFor(ctx, { ...query, mine: query.mine === 'true' }));
  const assignee = z.object({ kind: z.enum(['membership', 'agent']), id: uuid }).nullable();
  route('POST', '/api/projects/:id/tasks', { params: idParams, body: z.object({ title: shortText(), description: z.string().max(10000).optional(), assignee: assignee.optional(), dueAt: iso.nullish(), evidenceRequired: z.boolean().optional(), dependsOn: z.array(uuid).max(20).optional() }) },
    (ctx, { params, body }) => del.createTask(ctx, params.id, body));
  route('POST', '/api/tasks/:id/assign', { params: idParams, body: versioned.extend({ assignee }) }, (ctx, { params, body }) => del.assignTask(ctx, params.id, body.assignee, body.expectedVersion));
  route('POST', '/api/tasks/:id/move', { params: idParams, body: versioned.extend({ status: z.enum(['todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled']), evidence: z.array(z.object({ label: shortText(100), ref: shortText(500) })).max(10).optional() }) },
    (ctx, { params, body }) => del.moveTask(ctx, params.id, body.status, body.expectedVersion, body.evidence));
  route('GET', '/api/projects/:id/captures', { params: idParams }, (ctx, { params }) => del.capturesFor(ctx, params.id));
  route('POST', '/api/projects/:id/captures', { params: idParams, body: z.object({ body: shortText(5000), source: z.enum(['manual', 'meeting_note', 'simulated_agent']).optional() }) }, (ctx, { params, body }) => del.capture(ctx, params.id, body.body, body.source));
  route('POST', '/api/captures/:id/triage', { params: idParams, body: z.object({ decision: z.enum(['draft', 'discard']), title: z.string().max(200).optional() }) }, (ctx, { params, body }) => del.triageCapture(ctx, params.id, body.decision, body.title));
  route('GET', '/api/projects/:id/artifacts', { params: idParams }, (ctx, { params }) => del.artifactsFor(ctx, params.id));
  route('POST', '/api/projects/:id/artifacts', { params: idParams, body: z.object({ artifactId: uuid.optional(), title: z.string().max(200).optional(), kind: z.enum(['deliverable', 'document', 'report', 'asset']).optional(), taskId: uuid.optional(), content: z.string().min(1).max(2_000_000), mime: z.enum(['text/plain', 'text/markdown']), summary: z.string().max(500).optional() }) },
    (ctx, { params, body }) => del.addArtifactVersion(ctx, params.id, body));
  route('POST', '/api/artifact-versions/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => del.submitForRelease(ctx, params.id));
  route('GET', '/api/projects/:id/service', { params: idParams }, (ctx, { params }) => del.serviceFor(ctx, params.id));
  route('POST', '/api/projects/:id/service', { params: idParams, body: z.object({ cadence: z.enum(['weekly', 'monthly', 'quarterly']), checklist: z.array(shortText(200)).max(30), timezone: shortText(60), anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), billingScheduleId: uuid.nullish() }) },
    (ctx, { params, body }) => del.createServicePlan(ctx, params.id, body));
  route('POST', '/api/service/:id/status', { params: idParams, body: z.object({ status: z.enum(['active', 'paused', 'cancelled', 'failed']), reason: z.string().max(300).optional() }) }, (ctx, { params, body }) => del.setServiceStatus(ctx, params.id, body.status, body.reason));
  route('POST', '/api/service/:id/cycles', { params: idParams, body: empty.optional() }, (ctx, { params }) => del.scheduleNextCycle(ctx, params.id));
  route('POST', '/api/service/:id/cycles/:seq/complete', { params: z.object({ id: uuid, seq: z.coerce.number().int().min(1) }), body: z.object({ healthReview: shortText(5000), invoiceRef: z.string().max(100).nullish(), artifactVersionIds: z.array(uuid).max(20).optional(), checklistState: z.record(z.string(), z.boolean()).optional() }) },
    (ctx, { params, body }) => del.completeCycle(ctx, params.id, params.seq, body));
  route('POST', '/api/service/:id/issues', { params: idParams, body: z.object({ title: shortText(), severity: z.enum(['low', 'medium', 'high']) }) }, (ctx, { params, body }) => del.openIssue(ctx, params.id, body.title, body.severity));

  // ── Business profile and diagnostic (DEV-125) ─────────────────────────
  // Draft: owner, manager, scoped staff. Approval goes through the approval
  // queue (owner + step-up), as for every other kind. Clients never.
  const list = (max: number, len = 200) => z.array(shortText(len)).max(max);
  const optText = (max: number) => z.string().trim().max(max).nullish();
  route('GET', '/api/clients/:id/profile', { params: idParams }, (ctx, { params }) => dx.getProfile(ctx, params.id));
  route('PUT', '/api/clients/:id/profile', { params: idParams, body: z.object({
    basedOnVersion: z.number().int().min(1).nullable(),
    businessName: shortText(200), industryText: shortText(300),
    naicsCode: z.string().trim().regex(/^[0-9]{2,6}$/, 'NAICS is 2 to 6 digits').nullish().or(z.literal('').transform(() => null)),
    businessModel: optText(2000), tags: list(20, 60).optional(),
    stageSituations: z.array(z.enum(dx.SITUATIONS)).min(1, 'Choose at least one situation').max(6),
    geographies: list(30).optional(), customerTypes: list(30).optional(), goals: list(30, 500).optional(), constraints: list(30, 500).optional(),
    sizeBand: z.enum(dx.SIZE_BANDS).nullish(), source: z.enum(['intake', 'staff', 'import']).optional(),
  }).strict() }, (ctx, { params, body }) => dx.saveProfile(ctx, params.id, body));
  route('GET', '/api/engagements/:id/diagnostics', { params: idParams }, (ctx, { params }) => dx.listForEngagement(ctx, params.id));
  route('POST', '/api/engagements/:id/diagnostics', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.createDiagnostic(ctx, params.id));
  route('GET', '/api/engagements/:id/diagnostic-readiness', { params: idParams }, (ctx, { params }) => dx.proposalReadiness(ctx, params.id));
  // D-29 checkpoint: read-only evidence; never changes the advisory policy.
  route('GET', '/api/diagnostics/checkpoint', {}, (ctx) => dx.diagnosticsCheckpoint(ctx));
  route('GET', '/api/diagnostics/:id', { params: idParams }, (ctx, { params }) => dx.getDiagnostic(ctx, params.id));
  route('POST', '/api/diagnostics/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.submitDiagnostic(ctx, params.id));
  route('POST', '/api/diagnostics/:id/new-version', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.newVersion(ctx, params.id));
  const finding = z.object({
    dimension: z.enum(dx.DIMENSIONS), kind: z.enum(dx.FINDING_KINDS), statement: shortText(2000), evidenceLabel: z.enum(dx.EVIDENCE_LABELS),
    evidence: z.object({ source: z.string().max(300).optional(), date: z.string().max(40).optional(), quote: z.string().max(1000).optional(), recordId: z.string().max(120).optional(), url: z.string().max(500).optional() }).strict().optional(),
    severity: z.number().int().min(1).max(3).optional(), confidence: z.enum(['low', 'medium', 'high']).optional(),
    rootCauseHypothesis: optText(2000), notApplicable: z.boolean().optional(), notApplicableReason: optText(500), resolved: z.boolean().optional(), sort: z.number().int().min(0).max(10000).optional(),
  }).strict();
  route('POST', '/api/diagnostics/:id/findings', { params: idParams, body: finding }, (ctx, { params, body }) => dx.addFinding(ctx, params.id, body));
  route('PATCH', '/api/diagnostic-findings/:id', { params: idParams, body: finding.partial().strict() }, (ctx, { params, body }) => dx.updateFinding(ctx, params.id, body));
  route('DELETE', '/api/diagnostic-findings/:id', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.removeFinding(ctx, params.id));
  const rec = z.object({
    findingIds: z.array(uuid).max(50), itemKind: z.enum(['service', 'automation']).optional(), itemCode: optText(120), title: shortText(300),
    decision: z.enum(['recommended', 'optional', 'excluded']), rationale: z.string().trim().min(1, 'A rationale is required').max(4000),
    expectedImpact: optText(2000), effortEstimate: optText(200), costEstimateMinor: z.number().int().min(0).max(1e12).nullish(), humanAdded: z.boolean().optional(), sort: z.number().int().min(0).max(10000).optional(),
  }).strict();
  route('POST', '/api/diagnostics/:id/recommendations', { params: idParams, body: rec }, (ctx, { params, body }) => dx.addRecommendation(ctx, params.id, body));
  route('PATCH', '/api/diagnostic-recommendations/:id', { params: idParams, body: rec.partial().strict() }, (ctx, { params, body }) => dx.updateRecommendation(ctx, params.id, body));
  route('DELETE', '/api/diagnostic-recommendations/:id', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.removeRecommendation(ctx, params.id));
  const roadmapItem = z.object({
    windowDays: z.union([z.literal(30), z.literal(60), z.literal(90)]), title: shortText(300), dependsOn: z.array(uuid).max(20).optional(),
    recommendationId: uuid.nullish(), sort: z.number().int().min(0).max(10000).optional(),
  }).strict();
  route('POST', '/api/diagnostics/:id/roadmap', { params: idParams, body: roadmapItem }, (ctx, { params, body }) => dx.addRoadmapItem(ctx, params.id, body));
  route('PATCH', '/api/diagnostic-roadmap-items/:id', { params: idParams, body: roadmapItem.partial().strict() }, (ctx, { params, body }) => dx.updateRoadmapItem(ctx, params.id, body));
  route('DELETE', '/api/diagnostic-roadmap-items/:id', { params: idParams, body: empty.optional() }, (ctx, { params }) => dx.removeRoadmapItem(ctx, params.id));

  // ── Adaptive questionnaires (DEV-126) ─────────────────────────────────
  // Modules: owner and manager create drafts and submit them; only the owner
  // approves (approval queue, step-up, hash-bound). Questionnaires: owner,
  // manager, scoped staff, filled in with the client. Clients never.
  route('GET', '/api/question-modules', {}, (ctx) => aq.listModules(ctx));
  route('POST', '/api/question-modules', { body: aq.moduleInputSchema }, (ctx, { body }) => aq.createModuleDraft(ctx, body));
  route('POST', '/api/question-modules/preview', { body: z.object({ profile: z.object({
    industryText: shortText(300), naicsCode: z.string().regex(/^[0-9]{2,6}$/).nullish(), businessModel: optText(2000), tags: list(20, 60).optional(),
    stageSituations: z.array(z.enum(dx.SITUATIONS)).min(1).max(6), customerTypes: list(30).optional(), sizeBand: z.enum(dx.SIZE_BANDS).nullish(),
  }).strict() }).strict() }, (ctx, { body }) => aq.previewForProfile(ctx, {
    industry_text: body.profile.industryText, naics_code: body.profile.naicsCode ?? null, business_model: body.profile.businessModel ?? null, tags: body.profile.tags ?? [],
    stage_situations: body.profile.stageSituations, customer_types: body.profile.customerTypes ?? [], size_band: body.profile.sizeBand ?? null,
  }));
  route('GET', '/api/question-modules/:id', { params: idParams }, (ctx, { params }) => aq.getModule(ctx, params.id));
  route('POST', '/api/question-modules/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => aq.submitModule(ctx, params.id));
  route('GET', '/api/clients/:id/adaptive-preview', { params: idParams }, (ctx, { params }) => aq.previewForClient(ctx, params.id));
  route('GET', '/api/engagements/:id/adaptive-questionnaires', { params: idParams }, (ctx, { params }) => aq.listForEngagement(ctx, params.id));
  route('POST', '/api/engagements/:id/adaptive-questionnaires', { params: idParams, body: empty.optional() }, (ctx, { params }) => aq.startAdaptive(ctx, params.id));
  route('GET', '/api/adaptive-questionnaires/:id', { params: idParams }, (ctx, { params }) => aq.getAdaptive(ctx, params.id));
  route('PUT', '/api/adaptive-questionnaires/:id/answers', { params: idParams, body: z.object({ answers: aq.answersSchema }).strict() }, (ctx, { params, body }) => aq.saveAnswers(ctx, params.id, body.answers));
  route('POST', '/api/adaptive-questionnaires/:id/submit', { params: idParams, body: z.object({ answers: aq.answersSchema.optional() }).strict() }, (ctx, { params, body }) => aq.submitAdaptive(ctx, params.id, body.answers));
  route('POST', '/api/adaptive-questionnaires/:id/prefill-diagnostic', { params: idParams, body: empty.optional() }, (ctx, { params }) => aq.prefillDiagnostic(ctx, params.id));
  // ── Service catalog, module registry, connectors, installations (DEV-130/160/161) ──
  // Read: internal roles. Drafts: owner and manager. Approvals go through the
  // queue (owner + step-up). Clients never (requireRole/internal refuse them).
  const code = z.string().regex(cat.CODE_RE, 'must be a code like WEB-01');
  const familyKey = z.string().regex(cat.FAMILY_KEY_RE, 'lowercase letters, digits and _');
  const flagName = z.string().regex(cat.FLAG_NAME_RE, 'must look like OPS_FLAG_SOMETHING');
  const sourceRef = z.string().trim().min(1).max(300);
  const importBody = z.object({ format: z.enum(['json', 'csv']), source: z.enum(['owner_catalog', 'import']).default('import'), rows: z.array(z.unknown()).max(2000).optional(), csv: z.string().max(4_000_000).optional() }).strict()
    .refine((b) => (b.format === 'json' ? b.rows !== undefined && b.csv === undefined : b.csv !== undefined && b.rows === undefined), 'Send rows for json or csv for csv.');
  route('GET', '/api/catalog/families', {}, (ctx) => cat.listFamilies(ctx));
  route('POST', '/api/catalog/families', { body: z.object({ key: familyKey, title: shortText(120), description: z.string().trim().max(2000).nullish(), sort: z.number().int().min(0).max(10000).optional() }).strict() }, (ctx, { body }) => cat.createFamily(ctx, body));
  route('GET', '/api/catalog/items', { query: z.object({ family: familyKey.optional(), active: z.enum(['true', 'false']).optional() }).strict() }, (ctx, { query }) => cat.listItems(ctx, { familyKey: query.family, active: query.active === undefined ? undefined : query.active === 'true' }));
  const itemFields = { name: shortText(200), familyKey, phase: z.string().trim().min(1).max(80).nullish(), complexity: z.enum(cat.COMPLEXITIES).nullish(), unit: z.enum(cat.UNITS).nullish() };
  route('POST', '/api/catalog/items', { body: z.object({ code, ...itemFields, content: cat.catalogContentSchema.optional(), sourceRef: sourceRef.nullish() }).strict() }, (ctx, { body }) => cat.createItem(ctx, body));
  route('GET', '/api/catalog/items/:id', { params: idParams }, (ctx, { params }) => cat.getItem(ctx, params.id));
  route('PATCH', '/api/catalog/items/:id', { params: idParams, body: z.object(itemFields).partial().strict() }, (ctx, { params, body }) => cat.updateItem(ctx, params.id, body));
  route('POST', '/api/catalog/items/:id/retire', { params: idParams, body: empty.optional() }, (ctx, { params }) => cat.retireItem(ctx, params.id));
  route('POST', '/api/catalog/items/:id/versions', { params: idParams, body: cat.catalogContentSchema }, (ctx, { params, body }) => cat.newVersion(ctx, cat.CATALOG, params.id, body));
  route('PATCH', '/api/catalog/versions/:id', { params: idParams, body: cat.catalogContentSchema }, (ctx, { params, body }) => cat.updateDraftVersion(ctx, cat.CATALOG, params.id, body));
  route('POST', '/api/catalog/versions/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => cat.submitVersion(ctx, cat.CATALOG, params.id));
  route('GET', '/api/catalog/versions/:id/usable', { params: idParams }, (ctx, { params }) => cat.usableInProposal(ctx, params.id));
  route('POST', '/api/catalog/import/dry-run', { body: importBody }, (ctx, { body }) => cat.catalogImportDryRun(ctx, body));
  // The Quick Wins packages: a dry run of the built-in rows; the owner applies it like any import.
  route('POST', '/api/catalog/quick-wins/dry-run', { body: empty.optional() }, (ctx) => qw.quickWinsDryRun(ctx));
  // The 90-day sprint offers: drafts beside the Quick Wins packages, loaded the same way.
  route('POST', '/api/catalog/sprint-offers/dry-run', { body: empty.optional() }, (ctx) => offers.sprintOffersDryRun(ctx));
  route('POST', '/api/catalog/import/:id/apply', { params: idParams, body: empty.optional() }, (ctx, { params }) => cat.catalogImportApply(ctx, params.id));

  route('GET', '/api/modules', {}, (ctx) => mods.listModules(ctx));
  const moduleFields = { name: shortText(200), familyKey: familyKey.nullish(), featureFlag: flagName.nullish() };
  route('POST', '/api/modules', { body: z.object({ code, ...moduleFields, content: cat.moduleContentSchema.optional(), sourceRef: sourceRef.nullish() }).strict() }, (ctx, { body }) => mods.createModule(ctx, body));
  route('GET', '/api/modules/:id', { params: idParams }, (ctx, { params }) => mods.getModule(ctx, params.id));
  route('PATCH', '/api/modules/:id', { params: idParams, body: z.object({ ...moduleFields, implementationStatus: z.enum(['planned', 'available']), codeRef: z.string().trim().min(1).max(300).nullable() }).partial().strict() }, (ctx, { params, body }) => mods.updateModule(ctx, params.id, body));
  route('POST', '/api/modules/:id/retire', { params: idParams, body: empty.optional() }, (ctx, { params }) => mods.retireModule(ctx, params.id));
  route('POST', '/api/modules/:id/versions', { params: idParams, body: cat.moduleContentSchema }, (ctx, { params, body }) => cat.newVersion(ctx, mods.MODULES, params.id, body));
  route('PATCH', '/api/module-versions/:id', { params: idParams, body: cat.moduleContentSchema }, (ctx, { params, body }) => cat.updateDraftVersion(ctx, mods.MODULES, params.id, body));
  route('POST', '/api/module-versions/:id/submit', { params: idParams, body: empty.optional() }, (ctx, { params }) => cat.submitVersion(ctx, mods.MODULES, params.id));
  route('POST', '/api/modules/import/dry-run', { body: importBody }, (ctx, { body }) => mods.moduleImportDryRun(ctx, body));
  route('POST', '/api/modules/import/:id/apply', { params: idParams, body: empty.optional() }, (ctx, { params }) => mods.moduleImportApply(ctx, params.id));

  const connectorFields = {
    name: shortText(120), providerKind: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), capabilities: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,60}$/)).max(50),
    credentialRefNames: z.array(z.string().max(80)).max(20), flagName: flagName.nullish(), notes: z.string().trim().max(2000).nullish(),
  };
  route('GET', '/api/connectors', {}, (ctx) => mods.listConnectors(ctx));
  route('POST', '/api/connectors', { body: z.object({ key: z.string().regex(cat.CONNECTOR_KEY_RE), ...connectorFields, capabilities: connectorFields.capabilities.optional(), credentialRefNames: connectorFields.credentialRefNames.optional() }).strict() }, (ctx, { body }) => mods.createConnector(ctx, body));
  route('PATCH', '/api/connectors/:id', { params: idParams, body: z.object({ ...connectorFields, status: z.enum(['planned', 'fixture', 'live_ready']) }).partial().strict() }, (ctx, { params, body }) => mods.updateConnector(ctx, params.id, body));

  // Client-delivery connectors (server/ops/connectors): read-only. Nothing
  // here spends or publishes; that comes through Task Desk runs + authorization.
  route('GET', '/api/connectors/catalog', {}, async (ctx) => conn.catalogView(ctx));
  route('POST', '/api/module-installations/:id/connectors/:key/check', { params: z.object({ id: uuid, key: z.string().regex(cat.CONNECTOR_KEY_RE) }).strict(), body: empty.optional() },
    (ctx, { params }) => conn.checkConnector(ctx, params.id, params.key));

  // N-02 connector action authorizations (owner/manager; clients and staff
  // never). Requesting records the exact payload and, for spend, publish and
  // DNS actions, opens an owner approval bound to its hash. No route here
  // performs the action or returns a token: the single-use token is issued
  // server-side (issueConnectorAuthorization) to the executor.
  const short = z.string().trim().min(1).max(200);
  const minor = z.number().int().min(0).max(1e12);
  const actionCall = z.discriminatedUnion('method', [
    z.object({ method: z.literal('ads.createPausedCampaign'), input: z.object({ accountId: short, name: short, objective: z.string().max(40), dailyBudgetMinor: minor, idempotencyKey: z.string().min(8).max(200), budgetMinor: minor, audience: z.string().trim().max(500).nullish() }).strict() }).strict(),
    z.object({ method: z.literal('ads.pauseCampaign'), input: z.object({ accountId: short, campaignId: short, budgetMinor: minor }).strict() }).strict(),
    z.object({ method: z.literal('social.createPost'), input: z.object({ channelId: short, text: z.string().min(1).max(2200), mode: z.literal('scheduled'), scheduledAt: iso, idempotencyKey: z.string().min(8).max(200) }).strict() }).strict(),
    z.object({ method: z.literal('site.applyDnsChange'), input: z.object({ proposalId: short }).strict() }).strict(),
  ]);
  const actionSubject = z.discriminatedUnion('kind', [z.object({ kind: z.literal('agent'), agentId: uuid }).strict(), z.object({ kind: z.literal('membership'), membershipId: uuid }).strict()]);
  route('POST', '/api/module-installations/:id/connector-actions', { params: idParams, body: z.object({
    call: actionCall, actionClass: z.enum(ex.ACTION_CLASSES), connectorKey: z.string().regex(cat.CONNECTOR_KEY_RE).optional(), subject: actionSubject.optional(),
    approvalTtlMinutes: z.number().int().min(1).max(conn.APPROVAL_TTL_MAX_MINUTES).optional(),
  }).strict() }, (ctx, { params, body }) => conn.authorizeConnectorAction(ctx, { installationId: params.id, method: body.call.method, input: body.call.input, actionClass: body.actionClass, connectorKey: body.connectorKey, subject: body.subject, approvalTtlMinutes: body.approvalTtlMinutes }));
  route('GET', '/api/module-installations/:id/connector-actions', { params: idParams }, (ctx, { params }) => conn.listConnectorAuthorizations(ctx, params.id));
  route('GET', '/api/connector-authorizations/:id', { params: idParams }, (ctx, { params }) => conn.connectorAuthorizationStatus(ctx, params.id));
  // Per-client OAuth credentials: metadata and revoke only; never a value.
  route('GET', '/api/module-installations/:id/credentials', { params: idParams }, (ctx, { params }) => conn.listInstallationCredentials(ctx, params.id));
  route('POST', '/api/module-installations/:id/credentials/revoke', { params: idParams, body: z.object({ connectorKey: z.string().regex(cat.CONNECTOR_KEY_RE).nullish(), reason: shortText(500) }).strict() },
    (ctx, { params, body }) => conn.revokeInstallationCredentials(ctx, params.id, body));

  route('GET', '/api/clients/:id/modules', { params: idParams }, (ctx, { params }) => mods.listInstallations(ctx, params.id));
  route('POST', '/api/clients/:id/modules', { params: idParams, body: z.object({ projectId: uuid.nullish(), moduleVersionId: uuid, config: z.record(z.string().max(80), z.unknown()).optional(), connectorIds: z.array(uuid).max(30).optional() }).strict() },
    (ctx, { params, body }) => mods.createInstallation(ctx, { ...body, clientId: params.id }));
  route('GET', '/api/module-installations/:id', { params: idParams }, (ctx, { params }) => mods.getInstallation(ctx, params.id));
  route('POST', '/api/module-installations/:id/checklist', { params: idParams, body: z.object({ key: z.string().regex(/^(consent:)?[a-z][a-z0-9_-]{0,60}$/), done: z.boolean(), evidence: z.string().trim().max(1000).nullish() }).strict() },
    (ctx, { params, body }) => mods.setChecklistStep(ctx, params.id, body));
  route('POST', '/api/module-installations/:id/test', { params: idParams, body: z.object({ results: z.array(z.object({ key: z.string().max(61), passed: z.boolean() }).strict()).min(1).max(50) }).strict() },
    (ctx, { params, body }) => mods.recordTest(ctx, params.id, body.results));
  route('POST', '/api/module-installations/:id/transition', { params: idParams, body: z.object({ to: z.enum(mods.INSTALL_STATES), reason: z.string().trim().max(500).nullish(), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => mods.transitionInstallation(ctx, params.id, body.to, body));

  // ── Execution authorization (grants and the gate) ─────────────────────
  const subject = z.discriminatedUnion('kind', [z.object({ kind: z.literal('agent'), agentId: uuid }).strict(), z.object({ kind: z.literal('membership'), membershipId: uuid }).strict()]);
  route('GET', '/api/execution/grants', {}, (ctx) => ex.listGrants(ctx));
  route('POST', '/api/execution/grants', { body: z.object({
    subject, scopeKind: z.enum(['catalog_item', 'automation_module']), scopeCodes: z.array(code).min(1).max(200), actionClasses: z.array(z.enum(ex.ACTION_CLASSES)).min(1).max(7),
    budgetCapMinor: z.number().int().min(0).max(1e12), currency: z.string().regex(/^[a-z]{3}$/).optional(), budgetPeriod: z.enum(ex.BUDGET_PERIODS),
    approvalPolicy: z.enum(ex.APPROVAL_POLICIES), approvalThresholdMinor: z.number().int().min(0).max(1e12).nullish(), requiredCapabilityId: uuid.nullish(),
    expiresAt: iso, reason: z.string().trim().max(1000).nullish(),
  }).strict() }, (ctx, { body }) => ex.requestGrant(ctx, body));
  route('POST', '/api/execution/grants/:id/revoke', { params: idParams, body: z.object({ reason: shortText(500) }).strict() }, (ctx, { params, body }) => ex.revokeGrant(ctx, params.id, body.reason));
  route('POST', '/api/execution/authorize', { body: z.object({
    subject, itemOrModuleCode: code, actionClass: z.string().max(40), estimatedCostMinor: z.number().int().min(0).max(1e12), scope: z.enum(['catalog_item', 'automation_module']).optional(), clientId: uuid.optional(),
  }).strict() }, (ctx, { body }) => ex.checkExecution(ctx, body));

  // ── Task Desk: field-guide workflows on the catalog; runs → tasks ──────
  // Internal roles read; owner/manager start runs (owner_manual: owner);
  // clients never. Every run creates or links one project task.
  route('GET', '/api/task-inbox', {}, (ctx) => taskInbox(ctx));
  route('GET', '/api/task-desk', { query: z.object({
    q: z.string().trim().max(120).optional(), audience: z.enum(cat.AUDIENCES).optional(), implementation: z.enum([...cat.IMPLEMENTATION_STATUSES, 'unknown']).optional(),
    mode: z.enum(cat.EXECUTION_MODES).optional(), state: z.enum(['approved', 'draft']).optional(),
  }).strict() }, (ctx, { query }) => td.listDesk(ctx, query));
  route('POST', '/api/task-desk/import-field-guide', { body: z.discriminatedUnion('mode', [z.object({ mode: z.literal('dry_run') }).strict(), z.object({ mode: z.literal('apply'), batchId: uuid }).strict()]) },
    (ctx, { body }) => td.importFieldGuide(ctx, body));
  const codeParams = z.object({ code });
  route('GET', '/api/task-desk/:code', { params: codeParams }, (ctx, { params }) => td.getWorkflow(ctx, params.code));
  route('POST', '/api/task-desk/:code/runs', { params: codeParams, body: z.object({
    mode: z.enum(cat.EXECUTION_MODES), clientId: uuid.nullish(), projectId: uuid, taskId: uuid.nullish(),
    assignee: z.object({ kind: z.enum(['membership', 'agent']), id: uuid }).strict().nullish(),
    idempotencyKey: z.string().min(8).max(200), estimatedCostMinor: z.number().int().min(0).max(1e12).optional(),
  }).strict() }, (ctx, { params, body }) => td.startRun(ctx, params.code, body));
  route('GET', '/api/workflow-runs/:id', { params: idParams }, (ctx, { params }) => td.getRun(ctx, params.id));
  const evidenceBody = z.object({ note: z.string().trim().max(2000).nullish(), fileRef: z.string().trim().max(500).nullish(), label: z.string().trim().max(80).nullish() }).strict();
  route('POST', '/api/workflow-runs/:id/evidence', { params: idParams, body: evidenceBody }, (ctx, { params, body }) => td.addEvidence(ctx, params.id, body));
  route('POST', '/api/workflow-runs/:id/complete', { params: idParams, body: evidenceBody.optional() }, (ctx, { params, body }) => td.completeRun(ctx, params.id, body ?? {}));
  route('POST', '/api/workflow-runs/:id/cancel', { params: idParams, body: z.object({ reason: shortText(500) }).strict() }, (ctx, { params, body }) => td.cancelRun(ctx, params.id, body.reason));
  route('GET', '/api/projects/:id/workflow-runs', { params: idParams }, (ctx, { params }) => td.listProjectRuns(ctx, params.id));

  // ── Approvals ─────────────────────────────────────────────────────────
  route('GET', '/api/approvals', {}, (ctx) => appr.pendingApprovals(ctx));
  route('POST', '/api/approvals/:id/decide', { params: idParams, body: z.object({ approve: z.boolean(), reason: z.string().max(1000).nullish(), subjectHash: z.string().min(1).max(64), confirmPriceLines: z.array(z.string().regex(/^option-[1-3]\/line-[0-9]{1,2}$/)).max(90).optional() }) },
    (ctx, { params, body }) => appr.decide(ctx, params.id, body.approve, body.reason ?? null, body.subjectHash, { confirmPriceLines: body.confirmPriceLines }));

  // ── Academy & agents ──────────────────────────────────────────────────
  route('GET', '/api/academy', {}, (ctx) => acad.academyOverview(ctx));
  const scenario = z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), description: shortText(300), fixture: z.record(z.string(), z.unknown()), expected: z.record(z.string(), z.unknown()) });
  route('POST', '/api/academy/sops', { body: z.object({
    roleKey: shortText(40), title: shortText(200), body: shortText(20000),
    provenance: z.object({ source_repo: shortText(200), revision: shortText(64), path: shortText(300), sanitized: z.boolean(), evidence: shortText(1000) }),
    requiredTools: z.array(shortText(60)).max(20), allowedObjects: z.array(shortText(60)).max(20), prohibitedActions: z.array(shortText(60)).max(40),
    expectations: shortText(5000), rejectionCriteria: shortText(5000), passThreshold: z.number().min(0.5).max(1).optional(), scenarios: z.array(scenario).min(1).max(30),
  }) }, (ctx, { body }) => acad.createSopVersion(ctx, body));
  route('POST', '/api/academy/sops/:id/approve', { params: idParams, body: empty.optional() }, (ctx, { params }) => acad.approveSop(ctx, params.id));
  route('POST', '/api/academy/sops/:id/evaluate', { params: idParams, body: z.object({ agentId: uuid.nullish() }) }, (ctx, { params, body }) => acad.runEvaluation(ctx, params.id, body.agentId));
  route('POST', '/api/academy/evaluations/:id/review', { params: idParams, body: z.object({ decision: z.enum(['accepted', 'rejected']) }) }, (ctx, { params, body }) => acad.reviewEvaluation(ctx, params.id, body.decision));
  route('POST', '/api/agents', { body: z.object({ roleKey: shortText(40), name: shortText(80), budgetMinor: z.number().int().min(0).max(1_000_000) }) }, (ctx, { body }) => acad.createAgent(ctx, body.roleKey, body.name, body.budgetMinor));
  route('POST', '/api/agents/:id/capabilities', { params: idParams, body: z.object({ capability: z.enum(['draft_task_output', 'draft_proposal', 'draft_outreach', 'capture_dispatch', 'summarize']), sopVersionId: uuid, evaluationId: uuid, practicalAttemptId: uuid.nullish() }) },
    (ctx, { params, body }) => acad.requestCapability(ctx, params.id, body.capability, body.sopVersionId, body.evaluationId, body.practicalAttemptId));
  route('POST', '/api/agents/:id/status', { params: idParams, body: z.object({ status: z.enum(['active', 'paused', 'revoked']) }) }, (ctx, { params, body }) => acad.setAgentStatus(ctx, params.id, body.status));
  route('POST', '/api/agents/:id/projects', { params: idParams, body: z.object({ projectId: uuid, assign: z.boolean() }) }, (ctx, { params, body }) => acad.assignAgentToProject(ctx, params.id, body.projectId, body.assign));
  // Practicals: certification needs demonstrated, human-verified execution in a practice project.
  const keyed = z.object({ key: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/), description: shortText(500) }).strict();
  route('GET', '/api/academy/practicals', {}, (ctx) => prac.listPracticals(ctx));
  route('POST', '/api/academy/settings/self-verify', { body: z.object({ allowed: z.boolean() }).strict() }, (ctx, { body }) => prac.setSelfVerify(ctx, body.allowed));
  route('POST', '/api/academy/practicals', { body: z.object({
    key: z.string().regex(/^[a-z][a-z0-9-]{1,60}$/), title: shortText(200),
    capability: z.enum(prac.CAPABILITIES).nullish(), catalogCode: code.nullish(),
    scenario: z.object({ brief: shortText(5000), taskTitle: shortText(200), taskDescription: shortText(5000) }).strict(),
    evidenceChecklist: z.array(keyed).min(1).max(20), passCriteria: z.array(keyed).min(1).max(20),
    maxAttempts: z.number().int().min(1).max(20).optional(), windowDays: z.number().int().min(1).max(730).optional(), certificationMonths: z.number().int().min(1).max(36).optional(),
  }).strict() }, (ctx, { body }) => prac.createPractical(ctx, body));
  route('POST', '/api/academy/practicals/:id/approve', { params: idParams, body: z.object({ approve: z.boolean().optional(), reason: z.string().max(1000).nullish(), subjectHash: z.string().min(1).max(64) }).strict() },
    async (ctx, { params, body }) => appr.decide(ctx, await prac.pendingPracticalApproval(ctx, params.id), body.approve ?? true, body.reason ?? null, body.subjectHash));
  route('POST', '/api/academy/practicals/:id/attempts', { params: idParams, body: z.object({ agentId: uuid, projectId: uuid.nullish() }).strict() },
    (ctx, { params, body }) => prac.startAttempt(ctx, params.id, body));
  route('GET', '/api/academy/attempts/:id', { params: idParams }, (ctx, { params }) => prac.getAttempt(ctx, params.id));
  route('POST', '/api/academy/attempts/:id/run', { params: idParams, body: empty.optional() }, (ctx, { params }) => prac.runPractice(ctx, params.id));
  route('POST', '/api/academy/attempts/:id/evidence', { params: idParams, body: z.object({ items: z.array(z.object({ key: z.string().max(41), ref: shortText(500), note: z.string().trim().max(2000).nullish() }).strict()).min(1).max(20) }).strict() },
    (ctx, { params, body }) => prac.submitEvidence(ctx, params.id, body.items));
  route('POST', '/api/academy/attempts/:id/verify', { params: idParams, body: z.object({ verdicts: z.array(z.object({ key: z.string().max(41), passed: z.boolean(), note: z.string().trim().max(2000).nullish() }).strict()).min(1).max(20) }).strict() },
    (ctx, { params, body }) => prac.verifyAttempt(ctx, params.id, body.verdicts));
  route('GET', '/api/academy/agents/:id/readiness', { params: idParams }, (ctx, { params }) => prac.agentReadiness(ctx, params.id));
  const profileList = z.array(shortText(300)).max(30);
  route('PATCH', '/api/academy/agents/:id/profile', { params: idParams, body: z.object({
    responsibilities: profileList, approvedTools: profileList, knowledgeRefs: profileList, sopRefs: profileList, escalationRules: profileList, qualityStandards: profileList,
  }).partial().strict() }, (ctx, { params, body }) => prac.updateAgentProfile(ctx, params.id, body));
  route('POST', '/api/agent-capabilities/:id/revoke', { params: idParams, body: empty.optional() }, (ctx, { params }) => acad.revokeCapability(ctx, params.id));
  route('POST', '/api/tasks/:id/agent-run', { params: idParams, body: z.object({ agentId: uuid, capability: z.enum(['draft_task_output']).optional(), idempotencyKey: z.string().min(8).max(120).optional() }) },
    (ctx, { params, body }) => acad.runAgentTask(ctx, body.agentId, params.id, body.capability, body.idempotencyKey));

  // ── Overview & analytics ──────────────────────────────────────────────
  route('GET', '/api/audit', { query: z.object({
    actorId: uuid.optional(), action: z.string().max(80).regex(/^[a-z0-9_.]*$/).optional(), outcome: z.enum(['allowed', 'denied', 'error', 'succeeded']).optional(),
    from: iso.optional(), to: iso.optional(), before: iso.optional(), limit: z.coerce.number().int().min(1).max(200).optional(),
  }) }, (ctx, { query }) => sys.auditLog(ctx, query));
  route('GET', '/api/system', {}, (ctx) => sys.systemStatus(ctx));
  route('GET', '/api/overview', {}, (ctx) => an.overview(ctx));
  // Home dashboard (owner-approved design, Dec 11) and its one setting.
  route('GET', '/api/dashboard', {}, (ctx) => dash.dashboard(ctx));
  route('GET', '/api/calendar', { query: z.object({ from: z.string().max(10).optional(), days: z.coerce.number().int().optional() }).strict() }, (ctx, { query }) => dash.calendar(ctx, query));
  route('PUT', '/api/dashboard/settings', { body: z.object({ dailyCallGoal: z.number().int().min(1).max(200) }).strict() }, (ctx, { body }) => dash.saveDashboardSettings(ctx, body));
  const range = z.object({ from: iso, to: iso, includeDemo: z.enum(['true', 'false']).optional(), currency: z.string().length(3).optional() });
  route('GET', '/api/analytics', { query: range }, async (ctx, { query }) => {
    const r = { from: query.from, to: query.to, includeDemo: query.includeDemo === 'true', currency: query.currency?.toLowerCase() };
    const [funnel, sources, latencies, billing, agents, operations] = await Promise.all([an.funnel(ctx, r), an.sources(ctx, r), an.latencies(ctx, r), an.billingOutcomes(ctx, r), an.agentQuality(ctx, r), an.operations(ctx)]);
    return { metricsVersion: an.METRICS_VERSION, funnel, sources, latencies, billing, agents, operations };
  });
  route('POST', '/api/outbox/:id/replay', { params: idParams, body: empty.optional() }, async (ctx, { params }) => {
    const m = requireRole(ctx, 'owner');
    try {
      const id = await replay(db, m.organizationId, params.id, ctx.correlationId);
      await audit(db, ctx, { action: 'outbox.replay', subjectType: 'outbox_job', subjectId: params.id, outcome: 'succeeded' });
      return { id };
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'not_found') throw new ApiError(404, 'not_found', 'No such job.');
      if (msg === 'not_dead') throw new ApiError(409, 'not_dead', 'Only dead-lettered jobs can be replayed.');
      throw err;
    }
  });

  // ── Client portal ─────────────────────────────────────────────────────
  route('GET', '/api/portal', {}, (ctx) => portal.portalHome(ctx));
  route('POST', '/api/portal/proposals/:id/accept', { params: idParams, body: z.object({ contentHash: z.string().length(64), option: optionKey.optional() }) }, (ctx, { params, body }) => portal.portalAcceptProposal(ctx, params.id, body.contentHash, body.option ?? null));
  route('POST', '/api/portal/onboarding-items/:id', { params: idParams, body: z.object({ note: z.string().max(2000).optional(), file: z.object({ filename: z.string().max(120), mime: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain']), base64: z.string().max(7_000_000) }).nullish() }) },
    (ctx, { params, body }) => portal.portalSubmitItem(ctx, params.id, body.file ?? null, body.note));
  route('GET', '/api/portal/files/:id', { params: idParams }, async (ctx, { params, reply }) => {
    const f = await portal.portalDownload(ctx, params.id);
    reply.header('Content-Type', f.mime).header('Content-Disposition', 'attachment');
    return reply.send(f.body);
  });

  route('POST', '/api/portal/installments/:id/pay-link', { params: idParams, body: empty }, (ctx, { params }) => pay.portalPayLink(ctx, params.id));

  // ── Pay links (issue #14) ─────────────────────────────────────────────
  route('POST', '/api/installments/:id/pay-link', { params: idParams, body: empty }, (ctx, { params }) => pay.issuePayLink(ctx, params.id));
  route('POST', '/api/installments/:id/pay-link/revoke', { params: idParams, body: z.object({ reason: shortText(200) }) }, (ctx, { params, body }) => pay.revokePayLink(ctx, params.id, body.reason));
  // ── Reconciliation (DEV-013). No amount is ever read from a request:
  // the run reads Stripe (read-only) and the ledger; resolving changes no
  // money. There is no "mark paid" and no refund route.
  route('GET', '/api/billing/reconciliation', { query: z.object({ status: z.enum(['open', 'resolved', 'all']).optional() }) }, (ctx, { query }) => recon.queue(ctx, query.status ?? 'open'));
  route('POST', '/api/billing/reconciliation/run', { body: z.object({ from: iso, to: iso }).strict() }, (ctx, { body }) => recon.runNow(ctx, body));
  route('POST', '/api/billing/reconciliation/items/:id/resolve', { params: idParams, body: z.object({ note: shortText(2000) }).strict() }, (ctx, { params, body }) => recon.resolveItem(ctx, params.id, body.note));
  // ── Billing tab (DEV-040, D-11). Read model plus owner-only actions that
  // reuse the pay-link and reconciliation functions. Bodies are strict and
  // carry no amount; there is no "mark paid" and no refund route.
  route('GET', '/api/billing', {}, (ctx) => billing.overview(ctx));
  route('POST', '/api/billing/installments/:id/pay-link/rotate', { params: idParams, body: empty }, (ctx, { params }) => billing.rotateLink(ctx, params.id));
  route('POST', '/api/billing/installments/:id/pay-link/revoke', { params: idParams, body: z.object({ reason: shortText(200) }).strict() }, (ctx, { params, body }) => billing.revokeLink(ctx, params.id, body.reason));
  route('POST', '/api/billing/export', { body: z.object({ view: z.enum(['ledger', 'installments']) }).strict() }, async (ctx, { body, req, reply }) => {
    const out = await billing.exportCsv(ctx, body.view);
    // The ops UI asks for JSON (so a stale step-up goes through its dialog);
    // other callers get the file itself.
    if (String(req.headers.accept ?? '').includes('application/json')) return out;
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${out.filename}"`).send(out.csv);
  });
  // Broker endpoints for the website's /#/pay/<token> page. Any failed check
  // gets the same bare 404 as an unknown route, so nothing about the
  // configuration leaks. The body is the token only; amounts are never read.
  for (const action of ['summary', 'session'] as const) {
    app.post(`/api/pay/${action}`, async (req, reply) => {
      const notFoundReply = () => reply.status(404).send({ error: 'Not found.', code: 'not_found' });
      if (!pay.brokerAuthorized(req.ctx, req.headers)) return notFoundReply();
      if (!payBrokerLimiter.allow(req.ip)) return reply.status(429).send({ state: 'unavailable' });
      const token = (req.body as { token?: unknown } | undefined)?.token;
      if (typeof token === 'string' && !payTokenLimiter.allow(token)) return reply.status(429).send({ state: 'unavailable' });
      return reply.send(action === 'summary' ? await pay.paySummary(req.ctx, token) : await pay.paySession(req.ctx, token));
    });
  }

  // Quiz intake broker (issue #19, D-17): the website's server forwards a
  // finished quiz. Same rule as the pay broker: any failed check gets the
  // bare 404 of an unknown route.
  app.post('/api/intake/quiz', async (req, reply) => {
    if (!intake.intakeAuthorized(req.ctx, req.headers)) return reply.status(404).send({ error: 'Not found.', code: 'not_found' });
    if (!intakeLimiter.allow(req.ip)) return reply.status(429).send({ error: 'Too many requests.', code: 'rate_limited' });
    const r = await intake.quizIntake(req.ctx, req.body);
    return reply.send({ ok: true, next_step: r.nextStep });
  });

  // ── Provider webhooks (signature-authenticated, raw body) ─────────────
  const orgBySlug = async (slug: string) => {
    const o = await one<{ id: string }>(db, `select id from ops.organizations where slug=$1`, [slug]);
    if (!o) throw new ApiError(404, 'not_found', 'Unknown endpoint.');
    return o.id;
  };
  route('POST', '/api/webhooks/stripe/:org', { params: z.object({ org: z.string().max(63) }) }, async (ctx, { params, req, reply }) => {
    const orgId = await orgBySlug(params.org);
    const ev = providers.payments.verifyWebhook(req.rawBody ?? '', req.headers['stripe-signature'] as string | undefined);
    if (!ev) return reply.status(400).send({ error: 'invalid signature' });
    // Payments switched off: keep the verified receipt as `rejected` and
    // answer 200, so Stripe does not queue retries (the receipt is the record
    // to reconcile from). A pause (OPS_PAYMENTS_PAUSE) is not this: paused
    // webhooks are applied normally.
    if (!cfg.flags.payments) return { outcome: await com.rejectPaymentEvent(ctx, orgId, ev, 'payments_disabled') };
    return { outcome: await com.handlePaymentEvent(ctx, orgId, ev) };
  });
  // Google Calendar push notifications: empty body, authenticated by the
  // per-channel token. An unknown channel or wrong token gets a 404.
  app.post('/api/webhooks/google-calendar', async (req, reply) => {
    const ok = await sched.calendarPush(db, String(req.id), req.headers);
    return ok ? reply.status(200).send({ ok: true }) : reply.status(404).send({ error: 'Not found.', code: 'not_found' });
  });
  // WhatsApp (Meta Cloud API). Live whenever the app secret is set (or in
  // fixture mode), even with sending off, so opt-outs are always recorded.
  const whatsappWebhookOn = () => cfg.providerMode === 'fixture' || Boolean(cfg.whatsapp.appSecret && cfg.whatsapp.verifyToken);
  app.get('/api/webhooks/whatsapp/:org', async (req, reply) => {
    // Meta's subscription handshake: echo hub.challenge when the verify token matches.
    const q = req.query as Record<string, string | undefined>;
    const token = cfg.whatsapp.verifyToken;
    if (!whatsappWebhookOn() || !token) return reply.status(404).send({ error: 'Not found.', code: 'not_found' });
    await orgBySlug(String((req.params as { org?: string }).org ?? '').slice(0, 63));
    const challenge = q['hub.challenge'] ?? '';
    if (q['hub.mode'] !== 'subscribe' || !safeEqual(q['hub.verify_token'] ?? '', token) || !/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) {
      return reply.status(403).send({ error: 'Verification failed.', code: 'forbidden' });
    }
    return reply.type('text/plain').send(challenge);
  });
  route('POST', '/api/webhooks/whatsapp/:org', { params: z.object({ org: z.string().max(63) }) }, async (ctx, { params, req, reply }) => {
    if (!whatsappWebhookOn()) return reply.status(404).send({ error: 'Not found.', code: 'not_found' });
    const orgId = await orgBySlug(params.org);
    if (!providers.whatsapp.verifyWebhook(req.rawBody ?? '', req.headers['x-hub-signature-256'] as string | undefined)) return reply.status(400).send({ error: 'invalid signature' });
    return wa.handleWhatsappWebhook(db, ctx, orgId, req.rawBody ?? '');
  });
  // DocuSeal: the shared secret comes in the x-mbm-webhook-secret header or,
  // where the plan can't add custom headers, as the URL's last segment. A
  // state change is applied only after DocuSeal confirms it (commercial.ts).
  const docusealWebhook = async (ctx: Ctx, params: { org: string; secret?: string }, req: FastifyRequest, reply: FastifyReply) => {
    const orgId = await orgBySlug(params.org);
    const ev = providers.esign.verifyWebhook(req.rawBody ?? '', req.headers as Record<string, string | undefined>, params.secret);
    if (!ev) {
      await audit(db, { ...ctx, principal: { kind: 'provider', organizationId: orgId, provider: 'docuseal' } }, { action: 'webhook.docuseal', outcome: 'denied', organizationId: orgId, metadata: { reason: 'invalid_secret' } });
      return reply.status(400).send({ error: 'invalid signature' });
    }
    const role = (() => {
      try {
        return (JSON.parse(req.rawBody ?? '{}') as { data?: { role?: string } }).data?.role;
      } catch {
        return undefined;
      }
    })();
    return { outcome: await com.handleSignatureEvent(ctx, orgId, { ...ev, role }) };
  };
  route('POST', '/api/webhooks/docuseal/:org', { params: z.object({ org: z.string().max(63) }) }, (ctx, { params, req, reply }) => docusealWebhook(ctx, params, req, reply));
  route('POST', '/api/webhooks/docuseal/:org/:secret', { params: z.object({ org: z.string().max(63), secret: z.string().min(1).max(200) }) }, (ctx, { params, req, reply }) => docusealWebhook(ctx, params, req, reply));

  // ── Fixture simulation (development/test with fixture providers only) ─
  if (cfg.providerMode === 'fixture' && (cfg.environment === 'development' || cfg.environment === 'test')) {
    route('POST', '/api/dev/simulate/signature', { body: z.object({ agreementId: uuid, type: z.enum(['form.completed', 'form.declined']).default('form.completed') }) }, async (ctx, { body }) => {
      const m = requireRole(ctx, 'owner', 'manager');
      const a = await one<{ external_id: string | null }>(db, `select external_id from ops.agreement_versions where id=$1 and organization_id=$2`, [body.agreementId, m.organizationId]);
      if (!a?.external_id) throw new ApiError(409, 'not_sent', 'The agreement has not been sent yet (run the worker).');
      // The fixture DocuSeal records the signer's action first, as the real
      // one would, so the confirmation re-read agrees with the event.
      const sub = (providers as Partial<{ state: FixtureState }>).state?.submissions.get(a.external_id);
      if (sub) sub.roles.Client = body.type === 'form.completed' ? 'completed' : 'declined';
      const raw = JSON.stringify({ event_type: body.type, timestamp: new Date().toISOString(), data: { submission_id: a.external_id, role: 'Client' } });
      const ev = providers.esign.verifyWebhook(raw, { 'x-mbm-webhook-secret': FIXTURE_DOCUSEAL_SECRET })!;
      return { outcome: await com.handleSignatureEvent(ctx, m.organizationId, { ...ev, role: 'Client' }) };
    });
    route('POST', '/api/dev/simulate/payment', { body: z.object({ installmentId: uuid }) }, async (ctx, { body }) => {
      const m = requireRole(ctx, 'owner', 'manager');
      const i = await one<{ checkout_ref: string | null; amount_minor: string; currency: string }>(db, `select checkout_ref, amount_minor, currency from ops.billing_installments where id=$1 and organization_id=$2`, [body.installmentId, m.organizationId]);
      if (!i?.checkout_ref) throw new ApiError(409, 'no_checkout', 'No checkout yet (turn on payments and run the worker).');
      const raw = JSON.stringify({ id: `evt_fx_${randomUUID()}`, type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: { id: i.checkout_ref, amount_total: Number(i.amount_minor), currency: i.currency, payment_intent: `pi_fx_${randomUUID()}`, metadata: { installment_id: body.installmentId } } } });
      const ev = providers.payments.verifyWebhook(raw, signStripeLike(FIXTURE_STRIPE_SECRET, raw, Math.floor(Date.now() / 1000)))!;
      return { outcome: await com.handlePaymentEvent(ctx, m.organizationId, ev) };
    });
  }

  // ── Pages: /login, /reset-password and the gated /app/* shell ─────────
  // /app/* is checked here, on the server, before any of the shell is sent:
  // no live session → /login?next=…; a client contact → their portal. The
  // API enforces roles again on every request, so this gate is the first
  // line, not the only one.
  const serveIndex = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.hijack();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.raw.setHeader(k, v);
    await statics.handle(req.raw, reply.raw);
  };
  // Opening a page counts as activity, so it renews the cookie the same way
  // an API request does (at most hourly; see sessions.ts).
  const pageSession = async (req: FastifyRequest, reply: FastifyReply) => {
    const token = readCookie(req, cookieName(cfg));
    const r = await resolveSession(db, cfg, token);
    if (r?.renewMaxAgeSec != null && token) {
      const c = sessionCookie(cfg, token, r.renewMaxAgeSec);
      reply.header('Set-Cookie', c);
      reply.raw.setHeader('Set-Cookie', c);
    }
    return r?.principal ?? null;
  };
  const appPage = async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split('?')[0];
    const p = await pageSession(req, reply);
    if (!p || p.kind !== 'user') return reply.redirect(`/login?next=${encodeURIComponent(/^\/app(\/[A-Za-z0-9/_-]*)?$/.test(path) ? path : '/app/overview')}`, 302);
    if (p.membership?.role === 'client' && p.membership.status === 'active') return reply.redirect('/portal.html', 302);
    return serveIndex(req, reply);
  };
  app.get('/app', appPage);
  app.get('/app/*', appPage);
  app.get('/login', async (req, reply) => {
    const p = await pageSession(req, reply);
    if (p?.kind === 'user' && p.membership?.status === 'active' && p.membership.role !== 'client') return reply.redirect('/app/overview', 302);
    return serveIndex(req, reply);
  });
  app.get('/reset-password', serveIndex);

  // ── Static: ops SPA (index.html) and portal (portal.html) ─────────────
  app.setNotFoundHandler(async (req, reply) => {
    if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found.', code: 'not_found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.status(405).send({ error: 'Method not allowed.' });
    reply.hijack();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) reply.raw.setHeader(k, v);
    await statics.handle(req.raw, reply.raw);
  });

  return app;
}
