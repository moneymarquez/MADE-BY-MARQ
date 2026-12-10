import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { handleApi } from '../worker/router';
import type { ServerConfig } from './config';
import { createStaticHandler } from './static';
import { disabledApiHandler } from './disabled';
import { handlePay, RateLimiter, type PayDeps } from '../worker/lib/pay';
import { handleIntake, intakeLimiter, type IntakeDeps } from '../worker/lib/intake';

// The Node.js HTTP server: one process serves the compiled frontend and the
// /api/* routes from the same origin, exactly as the Cloudflare Worker did.
//
//   GET  /healthz          liveness — the process is up and serving
//   GET  /readyz           readiness — config loaded, site build present,
//                          Supabase reachable (read-only probe; skipped
//                          when the backend is disabled)
//   ANY  /api/*            worker/router.ts (shared with the Worker), or
//                          disabled.ts when BACKEND_MODE is disabled
//   GET  /*                dist/ with SPA fallback (static.ts)
//
// The API handlers are written against the Fetch API, so this file's job
// is translating Node's IncomingMessage/ServerResponse to and from
// Request/Response, plus the things the Workers runtime used to provide
// implicitly: a body size limit, a catch-all for thrown errors (so one bad
// request can't take the process down), and request logging.

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLargeError();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  res.end(payload);
}

/** Audit ids and session tokens are bearer credentials (see
 *  handlers/audit.ts), so they never go into logs. */
function redact(path: string): string {
  return path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id');
}

function toHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else headers.set(name, value);
  }
  return headers;
}

async function writeResponse(res: ServerResponse, response: Response, method: string): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  const body = method === 'HEAD' || response.body === null ? null : Buffer.from(await response.arrayBuffer());
  if (body) res.setHeader('Content-Length', body.length);
  res.end(body ?? undefined);
}

/** The visitor's address for rate limiting. Behind Traefik the last
 *  X-Forwarded-For entry is the one the proxy itself appended; earlier
 *  entries are whatever the client claimed, so they're ignored. */
function clientKey(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const list = (Array.isArray(xff) ? xff.join(',') : (xff ?? '')).split(',').map((s) => s.trim()).filter(Boolean);
  return list.at(-1) ?? req.socket.remoteAddress ?? 'unknown';
}

export interface Logger {
  info(msg: Record<string, unknown>): void;
  error(msg: Record<string, unknown>): void;
}

export const jsonLogger: Logger = {
  info: (m) => console.log(JSON.stringify({ level: 'info', time: new Date().toISOString(), ...m })),
  error: (m) => console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), ...m })),
};

export const silentLogger: Logger = { info: () => {}, error: () => {} };

/** Read-only probe: selects one column of one row from a table the site
 *  already reads on every booking page load. Writes nothing. */
async function checkSupabase(cfg: ServerConfig): Promise<boolean> {
  try {
    const res = await fetch(`${cfg.env.SUPABASE_URL}/rest/v1/booking_availability?select=weekday&limit=1`, {
      headers: {
        apikey: cfg.env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${cfg.env.SUPABASE_SERVICE_ROLE_KEY}`,
      },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface AppOptions {
  logger?: Logger;
  /** Injected in tests; defaults to the shared router (or the disabled
   *  handler when the backend is disabled). */
  apiHandler?: typeof handleApi;
  version?: string;
  /** Injected in tests: the fetch the payment broker uses. */
  payFetch?: typeof fetch;
  /** Injected in tests: the fetch the quiz intake broker uses. */
  intakeFetch?: typeof fetch;
}

export async function createApp(cfg: ServerConfig, opts: AppOptions = {}): Promise<Server> {
  const logger = opts.logger ?? jsonLogger;
  const apiHandler = opts.apiHandler ?? (cfg.backendMode === 'disabled' ? disabledApiHandler : handleApi);
  const version = opts.version ?? process.env.APP_VERSION ?? 'dev';
  const statics = await createStaticHandler(cfg.staticDir);
  if (!statics.ready) logger.error({ msg: 'index.html not found', staticDir: cfg.staticDir });

  const startedAt = Date.now();
  const payDeps: PayDeps = {
    // Looked up per call so the outbound guard installed in main.ts (which
    // lets only the EcoDeMarq origin through) applies.
    fetch: opts.payFetch ?? ((input, init) => globalThis.fetch(input, init)),
    limiter: new RateLimiter(),
    log: (m) => logger.info(m),
  };
  const intakeDeps: IntakeDeps = {
    fetch: opts.intakeFetch ?? ((input, init) => globalThis.fetch(input, init)),
    limiter: intakeLimiter(),
    log: (m) => logger.info(m),
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];

    if (path === '/healthz' && (method === 'GET' || method === 'HEAD')) {
      return sendJson(res, 200, { status: 'ok', version, uptime_s: Math.round((Date.now() - startedAt) / 1000) });
    }

    if (path === '/readyz' && (method === 'GET' || method === 'HEAD')) {
      // With the backend disabled there is nothing to probe — and probing
      // would be an outbound call, which that mode forbids.
      const disabled = cfg.backendMode === 'disabled';
      const supabase = disabled ? 'disabled' : (await checkSupabase(cfg)) ? 'ok' : 'unreachable';
      const ok = statics.ready && supabase !== 'unreachable';
      return sendJson(res, ok ? 200 : 503, {
        status: ok ? 'ok' : 'unavailable',
        version,
        backend: cfg.backendMode,
        checks: { static: statics.ready ? 'ok' : 'missing', supabase },
        // Optional integrations degrade gracefully rather than failing, so
        // they're reported, not checked — useful when verifying staging.
        features: {
          ai_diagnosis: Boolean(cfg.env.ANTHROPIC_API_KEY),
          email: Boolean(cfg.env.RESEND_API_KEY && cfg.env.RESEND_FROM_EMAIL),
          payments: cfg.pay ? cfg.pay.stripeMode : 'off',
          intake: cfg.intake ? 'on' : 'off',
        },
      });
    }

    if (path.startsWith('/api/')) {
      let body: Buffer | undefined;
      if (method !== 'GET' && method !== 'HEAD') {
        try {
          body = await readBody(req, cfg.maxBodyBytes);
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            res.setHeader('Connection', 'close');
            return sendJson(res, 413, { error: 'Request too large.' });
          }
          throw err;
        }
      }
      // The origin is irrelevant to the handlers (they only read the path
      // and query), so a fixed one avoids trusting the Host header.
      const request = new Request(new URL(req.url ?? '/', 'http://localhost'), {
        method,
        headers: toHeaders(req),
        body: body && body.length ? new Uint8Array(body) : undefined,
      });
      const response = path.startsWith('/api/pay/')
        ? await handlePay(request, cfg.pay, clientKey(req), payDeps)
        : path === '/api/intake'
          ? await handleIntake(request, cfg.intake, clientKey(req), intakeDeps)
          : await apiHandler(request, cfg.env);
      return writeResponse(res, response, method);
    }

    return statics.handle(req, res);
  }

  const server = createServer((req, res) => {
    const start = performance.now();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

    res.on('finish', () => {
      const path = (req.url ?? '/').split('?')[0];
      // Static hits and health probes would drown the log; API calls are
      // what matter for debugging.
      if (path.startsWith('/api/') || res.statusCode >= 500) {
        logger.info({
          msg: 'request',
          method: req.method,
          path: redact(path),
          status: res.statusCode,
          ms: Math.round(performance.now() - start),
        });
      }
    });

    route(req, res).catch((err: unknown) => {
      logger.error({
        msg: 'unhandled error',
        method: req.method,
        path: redact((req.url ?? '/').split('?')[0]),
        error: err instanceof Error ? (err.stack ?? err.message) : String(err),
      });
      if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong — try again in a moment.' });
      else res.destroy();
    });
  });

  // Dokploy fronts the container with Traefik, which keeps upstream
  // connections alive for up to 90s. Node must hold them open longer than
  // the proxy does, or Traefik can reuse a socket Node just closed and the
  // visitor gets a 502.
  server.keepAliveTimeout = 95_000;
  server.headersTimeout = 96_000;
  // Generous: an audit submit waits on a Claude call.
  server.requestTimeout = 120_000;

  return server;
}
