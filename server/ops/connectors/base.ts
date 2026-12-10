import { createHash, randomUUID } from 'node:crypto';
import { ProviderError } from '../providers';
import type { ActionClass } from '../execution';

// Shared machinery for client-delivery connectors (see
// docs/crm/integrations/connector-framework.md).
//
// - Interfaces are capability-based (search, analytics, ads, ...) and
//   vendor-neutral, so a different vendor can sit behind the same family.
// - Every family has a deterministic in-memory FIXTURE, isolated per
//   (organization, client, installation), with failure injection, and a
//   LIVE placeholder that throws ConnectorError('not_configured'). No HTTP
//   code exists for any of these vendors: their APIs are unverified here.
// - Spend, publish and DNS-apply methods are wrapped by `guardAdapter`,
//   which refuses the call without a decision token minted by
//   `authorizeConnectorAction` (server/ops/connectors/index.ts) after
//   `authorizeExecution` answered `allowed` for the right action class.

export const FAMILIES = ['search', 'analytics', 'listings', 'ads', 'social', 'site', 'commerce', 'accounting', 'voice'] as const;
export type Family = (typeof FAMILIES)[number];

export type ConnectorErrorCode =
  | 'rate_limited' | 'provider_outage' // retryable
  | 'auth_expired' | 'permission_denied' | 'not_configured' | 'not_found' | 'invalid' | 'not_authorized'; // permanent
export const RETRYABLE_CODES: ReadonlySet<ConnectorErrorCode> = new Set(['rate_limited', 'provider_outage']);
/** The failures a fixture can simulate. */
export const SIMULATED_FAILURES = ['rate_limited', 'auth_expired', 'permission_denied', 'provider_outage'] as const;
export type SimulatedFailure = (typeof SIMULATED_FAILURES)[number];

/** A ProviderError with a stable code. `retryable` follows the code:
 *  rate limits and outages are retried; an expired or revoked grant, a
 *  missing permission, a missing configuration or a refused authorization
 *  needs a person and is never retried automatically. */
export class ConnectorError extends ProviderError {
  code: ConnectorErrorCode;
  retryAfterMs: number | null;
  constructor(provider: string, code: ConnectorErrorCode, message: string, retryAfterMs: number | null = null) {
    super(provider, RETRYABLE_CODES.has(code), message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

const FAILURE_TEXT: Record<SimulatedFailure, string> = {
  rate_limited: 'rate limit reached (fixture); retry later',
  provider_outage: 'provider unavailable (fixture outage); retry later',
  auth_expired: 'the client’s authorization expired or was revoked (fixture); reconnect before retrying',
  permission_denied: 'the account lacks permission for this (fixture); ask the client to grant access',
};

/** Who a fixture's data belongs to. Every read and write is keyed by all three. */
export interface ConnectorScope { organizationId: string; clientId: string; installationId: string }
export const scopeKey = (s: ConnectorScope) => `${s.organizationId}:${s.clientId}:${s.installationId}`;

/** Deterministic short hash, so each scope gets its own, stable fixture data. */
export function seedOf(...parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}
export function seedInt(seed: string, i: number, mod: number): number {
  return parseInt(seed.slice((i * 4) % 56, ((i * 4) % 56) + 6), 16) % mod;
}

/** In-memory state for every fixture family, one per Providers object (so
 *  each test harness gets its own). Buckets are keyed by scope. */
export class ConnectorFixtureWorld {
  private buckets = new Map<string, Map<string, unknown>>();
  private failures: Array<{ scope: string | '*'; family: Family | '*'; kind: SimulatedFailure; remaining: number }> = [];
  private seq = 0;
  /** Calls made, for tests (family.method, scope key). */
  calls: Array<{ family: Family; method: string; scope: string }> = [];

  bucket<T>(scope: ConnectorScope, family: Family, make: () => T): T {
    const k = `${scopeKey(scope)}#${family}`;
    let b = this.buckets.get(k);
    if (!b) { b = new Map(); this.buckets.set(k, b); }
    if (!b.has('state')) b.set('state', make());
    return b.get('state') as T;
  }

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_fx_${String(this.seq).padStart(5, '0')}`;
  }

  /** The next `times` calls on that scope/family fail with `kind`. */
  simulateFailure(kind: SimulatedFailure, opts: { scope?: ConnectorScope; family?: Family; times?: number } = {}) {
    this.failures.push({ scope: opts.scope ? scopeKey(opts.scope) : '*', family: opts.family ?? '*', kind, remaining: opts.times ?? 1 });
  }

  clearFailures() { this.failures = []; }

  /** Called by every fixture method before it does anything. */
  enter(scope: ConnectorScope, family: Family, method: string, provider: string) {
    const sk = scopeKey(scope);
    this.calls.push({ family, method, scope: sk });
    const f = this.failures.find((x) => x.remaining > 0 && (x.scope === '*' || x.scope === sk) && (x.family === '*' || x.family === family));
    if (!f) return;
    f.remaining -= 1;
    throw new ConnectorError(provider, f.kind, `${provider} ${family}.${method}: ${FAILURE_TEXT[f.kind]}`, f.kind === 'rate_limited' ? 1000 : null);
  }
}

const worlds = new WeakMap<object, ConnectorFixtureWorld>();
/** The fixture world for one Providers object (ctx.providers). */
export function fixtureWorld(owner: object): ConnectorFixtureWorld {
  let w = worlds.get(owner);
  if (!w) { w = new ConnectorFixtureWorld(); worlds.set(owner, w); }
  return w;
}

/** Every adapter, whatever the family, says what it is and can be checked. */
export interface ConnectorAdapterBase {
  readonly family: Family;
  readonly connectorKey: string;
  readonly mode: 'fixture' | 'live';
  /** A harmless read that proves access works (the "test connection"). */
  testConnection(): Promise<{ ok: true; account: string; detail: string }>;
}

/** The live placeholder: no vendor API is implemented or verified yet, so
 *  every method throws not_configured. A later PR replaces it per family. */
export function notConfiguredAdapter<T extends ConnectorAdapterBase>(family: Family, connectorKey: string): T {
  const base = { family, connectorKey, mode: 'live' as const };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return async () => {
        throw new ConnectorError(connectorKey, 'not_configured', `${connectorKey} (${family}) has no live implementation yet; it runs on its fixture until a reviewed PR adds one.`);
      };
    },
  }) as unknown as T;
}

// ── Authorization tokens ───────────────────────────────────────────────
/** Proof that `authorizeExecution` answered `allowed` for this action.
 *  Minted only by `mintAuthorization` (called by authorizeConnectorAction);
 *  a look-alike object is refused because its decision id is not registered. */
export interface ConnectorAuthorization {
  readonly decisionId: string;
  readonly organizationId: string;
  readonly installationId: string;
  readonly actionClass: ActionClass;
  /** The most this action may commit, in minor units. */
  readonly budgetMinor: number;
  readonly grantId: string | null;
  readonly expiresAt: string;
}

interface TokenRecord { token: ConnectorAuthorization; state: 'ready' | 'in_use' | 'used' }
const tokens = new Map<string, TokenRecord>();
export const AUTHORIZATION_TTL_MS = 15 * 60_000;

export function mintAuthorization(i: Omit<ConnectorAuthorization, 'decisionId' | 'expiresAt'>, now: Date): ConnectorAuthorization {
  const token: ConnectorAuthorization = Object.freeze({ ...i, decisionId: randomUUID(), expiresAt: new Date(now.getTime() + AUTHORIZATION_TTL_MS).toISOString() });
  tokens.set(token.decisionId, { token, state: 'ready' });
  return token;
}

/** Which action classes a guarded call needs, and whether a budget is part of it. */
export interface GuardRule { classes: ActionClass[]; budget: boolean }
export type GuardSpec<T> = Partial<Record<keyof T & string, GuardRule | ((input: Record<string, unknown>) => GuardRule | null)>>;

function refuse(provider: string, why: string): never {
  throw new ConnectorError(provider, 'not_authorized', `Refused: ${why} Spend, publish and DNS changes run only after the execution gate answers "allowed" (Task Desk run + authorization).`);
}

function claim(provider: string, scope: ConnectorScope, rule: GuardRule, input: Record<string, unknown> | undefined, now: Date): TokenRecord {
  const auth = input?.authorization as ConnectorAuthorization | undefined;
  if (!auth || typeof auth !== 'object') refuse(provider, 'no authorization was given.');
  if (typeof auth.decisionId !== 'string' || !auth.decisionId) refuse(provider, 'the authorization has no decision id.');
  const rec = tokens.get(auth.decisionId);
  if (!rec) refuse(provider, 'the authorization was not issued by the execution gate.');
  const t = rec.token;
  if (t !== auth && JSON.stringify(t) !== JSON.stringify(auth)) refuse(provider, 'the authorization was altered.');
  if (rec.state === 'used') refuse(provider, 'the authorization was already used.');
  if (rec.state === 'in_use') refuse(provider, 'the authorization is being used by another call.');
  if (new Date(t.expiresAt).getTime() <= now.getTime()) refuse(provider, 'the authorization expired.');
  if (t.organizationId !== scope.organizationId || t.installationId !== scope.installationId) refuse(provider, 'the authorization is for a different installation.');
  if (!rule.classes.includes(t.actionClass)) refuse(provider, `this needs a ${rule.classes.join(' or ')} authorization, not ${t.actionClass}.`);
  if (rule.budget) {
    const b = input?.budgetMinor;
    if (typeof b !== 'number' || !Number.isInteger(b) || b < 0) refuse(provider, 'budgetMinor (a whole, non-negative amount) is required.');
    if (b > t.budgetMinor) refuse(provider, `budgetMinor ${b} is above the authorized ${t.budgetMinor}.`);
  }
  return rec;
}

/** Wraps an adapter so guarded methods need a valid, unused, unexpired
 *  decision token for this installation and action class. A token is
 *  spent only when the call succeeds, so a retry after a retryable
 *  failure can reuse it (with the same idempotency key) until it expires. */
export function guardAdapter<T extends ConnectorAdapterBase>(adapter: T, spec: GuardSpec<T>, scope: ConnectorScope, now: () => Date): T {
  return new Proxy(adapter, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof prop !== 'string' || typeof v !== 'function') return v;
      const r = spec[prop as keyof T & string];
      if (!r) return v.bind(target);
      return async (input: Record<string, unknown>, ...rest: unknown[]) => {
        const rule: GuardRule | null = typeof r === 'function' ? (r as (i: Record<string, unknown>) => GuardRule | null)(input ?? {}) : (r as GuardRule);
        if (!rule) return v.call(target, input, ...rest);
        const rec = claim(target.connectorKey, scope, rule, input, now());
        rec.state = 'in_use';
        try {
          const out = await v.call(target, input, ...rest);
          rec.state = 'used';
          return out;
        } catch (err) {
          rec.state = 'ready';
          throw err;
        }
      };
    },
  });
}

/** Retries retryable connector errors (rate limits, outages) with backoff;
 *  permanent ones are thrown at once. */
export async function withConnectorRetry<T>(fn: () => Promise<T>, opts: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ProviderError) || !err.retryable || i >= attempts) throw err;
      const wait = err instanceof ConnectorError && err.retryAfterMs ? err.retryAfterMs : 250 * 2 ** (i - 1);
      await sleep(wait);
    }
  }
}

/** Shared fixture plumbing for one family. */
export class FixtureBase {
  protected world: ConnectorFixtureWorld;
  protected scope: ConnectorScope;
  readonly connectorKey: string;
  protected now: () => Date;
  constructor(world: ConnectorFixtureWorld, scope: ConnectorScope, connectorKey: string, now: () => Date) {
    this.world = world;
    this.scope = scope;
    this.connectorKey = connectorKey;
    this.now = now;
  }
  readonly mode = 'fixture' as const;
  protected seed(...extra: string[]) { return seedOf(scopeKey(this.scope), this.connectorKey, ...extra); }
  protected enter(family: Family, method: string) { this.world.enter(this.scope, family, method, this.connectorKey); }
  protected notFound(what: string): never { throw new ConnectorError(this.connectorKey, 'not_found', `${what} not found for this client.`); }
  protected invalid(why: string): never { throw new ConnectorError(this.connectorKey, 'invalid', why); }
  protected forbidden(why: string): never { throw new ConnectorError(this.connectorKey, 'permission_denied', why); }
  protected short() { return this.seed().slice(0, 6); }
}
