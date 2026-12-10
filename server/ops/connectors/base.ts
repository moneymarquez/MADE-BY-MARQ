import { createHash } from 'node:crypto';
import { contentHash } from '../crypto';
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
//   which refuses the call without a single-use token from the durable
//   store (connectors/authorizations.ts). A token is issued only after
//   `authorizeExecution` did not deny the action AND the owner approved the
//   exact payload (approval kinds ad_change, publish, dns_change; N-02).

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

/** Provider answers that mean the action was not performed. */
const PRE_EXECUTION_CODES: ReadonlySet<string> = new Set(['rate_limited', 'provider_outage', 'auth_expired', 'permission_denied', 'not_configured', 'not_found', 'invalid']);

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
/** Proof that the owner approved (or the gate allowed) ONE exact connector
 *  action. Issued only by `issueConnectorAuthorization`
 *  (server/ops/connectors/authorizations.ts) and stored durably in
 *  ops.connector_action_authorizations as a sha-256 hash of `token`. A
 *  look-alike object is refused because its token hash is not stored; an
 *  altered one because its fields no longer match the stored row. */
export interface ConnectorAuthorization {
  /** The authorization row id (kept as `decisionId` for callers). */
  readonly decisionId: string;
  /** The bearer secret. Only its sha-256 hash is stored. */
  readonly token: string;
  readonly organizationId: string;
  readonly installationId: string;
  readonly connectorKey: string;
  readonly actionClass: ActionClass;
  /** The budget ceiling the owner approved, in minor units. */
  readonly budgetMinor: number;
  /** sha-256 over the exact action payload (see actionPayloadHash). */
  readonly payloadHash: string;
  readonly grantId: string | null;
  readonly expiresAt: string;
}
export const AUTHORIZATION_TTL_MS = 15 * 60_000;

/** The reviewable part of one guarded call: which provider account, which
 *  audience or target, the budget ceiling and the content (post text, DNS
 *  diff, campaign settings). Computed by the guard rule from the call
 *  input, both when the authorization is requested and when it is used. */
export interface ActionPayload { accountRef: string; target: string | null; budgetMinor: number; content: unknown }

/** The hash an approval and a token are bound to. Any change to the
 *  client, installation, connector, method, class, account, target,
 *  budget or content changes it. */
export function actionPayloadHash(b: { organizationId: string; clientId: string; installationId: string; connectorKey: string; method: string; actionClass: string; payload: ActionPayload }): string {
  return contentHash({
    v: 1, organization_id: b.organizationId, client_id: b.clientId, installation_id: b.installationId, connector_key: b.connectorKey,
    method: b.method, action_class: b.actionClass, account: b.payload.accountRef, target: b.payload.target, budget_minor: b.payload.budgetMinor,
    content: b.payload.content ?? null,
  });
}

/** Which action classes a guarded call needs, whether a budget is part of
 *  it, and how to read its payload from the call input (the adapter is
 *  passed for payloads that live with the provider, such as a DNS diff). */
export interface GuardRule {
  method: string;
  classes: ActionClass[];
  budget: boolean;
  payload: (input: Record<string, unknown>, adapter: ConnectorAdapterBase) => ActionPayload | Promise<ActionPayload>;
}
export type GuardSpec<T> = Partial<Record<keyof T & string, GuardRule | ((input: Record<string, unknown>) => GuardRule | null)>>;
export const ruleFor = <T>(spec: GuardSpec<T>, method: string, input: Record<string, unknown>): GuardRule | null => {
  const r = (spec as Record<string, GuardRule | ((i: Record<string, unknown>) => GuardRule | null) | undefined>)[method];
  if (!r) return null;
  return typeof r === 'function' ? r(input) : r;
};

export function refuse(provider: string, why: string): never {
  throw new ConnectorError(provider, 'not_authorized', `Refused: ${why} Spend, publish and DNS changes run only with a single-use token issued after the owner approved this exact action.`);
}

/** The durable store the guard claims tokens from (authorizations.ts). */
export interface AuthorizationClaim { complete(): Promise<void>; release(): Promise<void> }
export interface AuthorizationStore {
  claim(i: { provider: string; scope: ConnectorScope; connectorKey: string; rule: GuardRule; input: Record<string, unknown>; payload: ActionPayload }): Promise<AuthorizationClaim>;
}

/** Wraps an adapter so guarded methods need a valid, unused, unexpired
 *  token for this installation, connector, action class and exact payload.
 *  The token is claimed atomically in the database before the call; it is
 *  spent when the call succeeds, and released only when the provider
 *  refused before acting (so a retry can reuse it until it expires). An
 *  ambiguous failure keeps it spent (fail closed). */
export function guardAdapter<T extends ConnectorAdapterBase>(adapter: T, spec: GuardSpec<T>, scope: ConnectorScope, store: AuthorizationStore): T {
  return new Proxy(adapter, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof prop !== 'string' || typeof v !== 'function') return v;
      if (!spec[prop as keyof T & string]) return v.bind(target);
      return async (input: Record<string, unknown>, ...rest: unknown[]) => {
        const rule = ruleFor(spec, prop, input ?? {});
        if (!rule) return v.call(target, input, ...rest);
        const auth = input?.authorization as ConnectorAuthorization | undefined;
        if (!auth || typeof auth !== 'object') refuse(target.connectorKey, 'no authorization was given.');
        if (typeof auth.decisionId !== 'string' || !auth.decisionId || typeof auth.token !== 'string' || !auth.token) refuse(target.connectorKey, 'the authorization was not issued by the execution gate.');
        const payload = await rule.payload(input, target);
        const claim = await store.claim({ provider: target.connectorKey, scope, connectorKey: target.connectorKey, rule, input, payload });
        let out: unknown;
        try {
          out = await v.call(target, input, ...rest);
        } catch (err) {
          // Release only when the provider definitively refused BEFORE acting
          // (rate limit, expired auth, permission, outage answer, not configured).
          // Any other failure (timeout, network, unknown) may have executed a
          // spend, publish or DNS change, so the token stays spent: fail closed,
          // and a retry needs a fresh authorization.
          if (err instanceof ConnectorError && PRE_EXECUTION_CODES.has(err.code)) await claim.release();
          throw err;
        }
        await claim.complete();
        return out;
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
