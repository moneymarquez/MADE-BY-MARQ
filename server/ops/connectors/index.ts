import type { Ctx } from '../context';
import { one, many } from '../db';
import { requireRole } from '../authz';
import { audit } from '../audit';
import { ApiError, invalid, notFound } from '../errors';
import { namedFlagOn } from '../config';
import { ACTION_CLASSES, type ActionClass, type Subject } from '../execution';
import { recordTest } from '../modules';
import {
  ConnectorError, FAMILIES, fixtureWorld, guardAdapter, notConfiguredAdapter, ruleFor,
  type ConnectorAdapterBase, type ConnectorScope, type Family, type GuardSpec,
} from './base';
import {
  APPROVAL_TTL_DEFAULT_MINUTES, APPROVAL_TTL_MAX_MINUTES, CONNECTOR_ACTIONS, connectorOrg, dbAuthorizationStore, defaultSubject, loadInstallation, recordActionRequest,
  type ConnectorActionMethod,
} from './authorizations';
import { CONNECTOR_CATALOG, REUSED_ADAPTERS, connectorDefinition, credentialPresence, type ConnectorDefinition } from './catalog';
import { FixtureSearch, SEARCH_GUARDS, type SearchConnector } from './search';
import { FixtureAnalytics, ANALYTICS_GUARDS, type AnalyticsConnector } from './analytics';
import { FixtureListings, LISTINGS_GUARDS, type ListingsConnector } from './listings';
import { FixtureAds, ADS_GUARDS, type AdsConnector } from './ads';
import { FixtureSocial, SOCIAL_GUARDS, type SocialConnector } from './social';
import { FixtureSite, SITE_GUARDS, type SiteConnector } from './site';
import { FixtureCommerce, COMMERCE_GUARDS, type CommerceConnector } from './commerce';
import { FixtureAccounting, ACCOUNTING_GUARDS, type AccountingConnector } from './accounting';
import { FixtureVoice, VOICE_GUARDS, type VoiceConnector } from './voice';

export * from './base';
export {
  APPROVAL_TTL_MAX_MINUTES, CONNECTOR_ACTIONS, CONNECTOR_APPROVAL_KINDS, applyConnectorActionDecision, connectorAuthorizationStatus, issueConnectorAuthorization, listConnectorAuthorizations,
  type ConnectorActionMethod,
} from './authorizations';
export { listInstallationCredentials, openInstallationCredential, revokeInstallationCredentials, storeInstallationCredential } from './credentials';
export { CONNECTOR_CATALOG, REUSED_ADAPTERS, connectorDefinition, seedConnectorCatalog } from './catalog';

export interface FamilyAdapters {
  search: SearchConnector; analytics: AnalyticsConnector; listings: ListingsConnector; ads: AdsConnector; social: SocialConnector;
  site: SiteConnector; commerce: CommerceConnector; accounting: AccountingConnector; voice: VoiceConnector;
}

type FixtureCtor = new (...a: ConstructorParameters<typeof FixtureSearch>) => ConnectorAdapterBase;
const FIXTURES: Record<Family, FixtureCtor> = {
  search: FixtureSearch, analytics: FixtureAnalytics, listings: FixtureListings, ads: FixtureAds, social: FixtureSocial,
  site: FixtureSite, commerce: FixtureCommerce, accounting: FixtureAccounting, voice: FixtureVoice,
};
const GUARDS: Record<Family, GuardSpec<never>> = {
  search: SEARCH_GUARDS, analytics: ANALYTICS_GUARDS, listings: LISTINGS_GUARDS, ads: ADS_GUARDS, social: SOCIAL_GUARDS,
  site: SITE_GUARDS, commerce: COMMERCE_GUARDS, accounting: ACCOUNTING_GUARDS, voice: VOICE_GUARDS,
} as unknown as Record<Family, GuardSpec<never>>;

/** Pure mode choice: fixture unless the provider mode is non-fixture, the
 *  connector's flag is on and EVERY credential name is set. */
export function chooseMode(cfg: Ctx['cfg'], def: ConnectorDefinition, env: Record<string, string | undefined> = process.env): { mode: 'fixture' | 'live'; reason: string } {
  if (cfg.providerMode === 'fixture' || cfg.environment === 'test') return { mode: 'fixture', reason: 'providers are in fixture mode' };
  if (!namedFlagOn(cfg, def.flagName)) return { mode: 'fixture', reason: `${def.flagName} is off` };
  const missing = credentialPresence(def, env).filter((c) => !c.present).map((c) => c.name);
  if (missing.length) return { mode: 'fixture', reason: `credentials not set (${missing.join(', ')})` };
  return { mode: 'live', reason: 'flag on and credentials present' };
}

export interface ResolvedConnector<F extends Family> {
  adapter: FamilyAdapters[F];
  family: F;
  connectorKey: string;
  mode: 'fixture' | 'live';
  reason: string;
  scope: ConnectorScope;
}

/** The adapter for one installation and capability family. The connector
 *  must be bound to the installation (installation_connectors) and its
 *  catalog definition must cover the family. Never returns credential values. */
export async function resolveConnector<F extends Family>(ctx: Ctx, installationId: string, family: F, opts: { connectorKey?: string; env?: Record<string, string | undefined> } = {}): Promise<ResolvedConnector<F>> {
  if (!(FAMILIES as readonly string[]).includes(family)) throw notFound('connector family');
  const orgId = connectorOrg(ctx);
  const inst = await loadInstallation(ctx.db, orgId, installationId);
  const bound = await many<{ key: string }>(ctx.db, `select c.key from ops.installation_connectors ic join ops.integration_connectors c on c.id=ic.connector_id
     where ic.installation_id=$1 and ic.organization_id=$2 order by c.key`, [installationId, orgId]);
  const candidates = bound.map((b) => connectorDefinition(b.key)).filter((d): d is ConnectorDefinition => !!d && d.families.includes(family) && (!opts.connectorKey || d.key === opts.connectorKey));
  if (!candidates.length) throw notFound(`${opts.connectorKey ?? family} connector on this installation`);
  const def = candidates[0];
  const scope: ConnectorScope = { organizationId: orgId, clientId: inst.client_id, installationId: inst.id };
  const { mode, reason } = chooseMode(ctx.cfg, def, opts.env);
  const raw = mode === 'live'
    ? notConfiguredAdapter<ConnectorAdapterBase>(family, def.key)
    : new FIXTURES[family](fixtureWorld(ctx.providers), scope, def.key, ctx.now);
  const adapter = guardAdapter(raw, GUARDS[family] as GuardSpec<ConnectorAdapterBase>, scope, dbAuthorizationStore(ctx)) as unknown as FamilyAdapters[F];
  return { adapter, family, connectorKey: def.key, mode, reason, scope };
}

export interface ConnectorActionRequest {
  installationId: string;
  /** Which guarded call, e.g. 'ads.createPausedCampaign'. */
  method: ConnectorActionMethod;
  /** The call's input, without `authorization`. Its payload (account,
   *  audience/target, budget ceiling, content) is what gets approved. */
  input: Record<string, unknown>;
  actionClass: ActionClass;
  connectorKey?: string;
  /** Who performs it; defaults to the signed-in member or agent principal. */
  subject?: Subject;
  /** How long the owner's approval stays usable (default 24 h, max 7 days). */
  approvalTtlMinutes?: number;
}

/** Step 1 of a connector action (N-02). Computes the exact payload with
 *  the same guard rule the adapter enforces, asks authorizeExecution, and
 *  records the request. External classes (and grants whose policy asks for
 *  it) open an owner approval of kind ad_change, publish or dns_change
 *  bound to the payload hash; the token comes later from
 *  issueConnectorAuthorization. The module code comes from the
 *  installation, never from the caller. */
export async function authorizeConnectorAction(ctx: Ctx, i: ConnectorActionRequest) {
  const orgId = connectorOrg(ctx);
  const spec = (CONNECTOR_ACTIONS as Record<string, { family: Family; kind: string }>)[i.method];
  if (!spec) throw invalid(`Unknown connector action ${i.method}.`);
  if (!(ACTION_CLASSES as readonly string[]).includes(i.actionClass)) throw invalid(`Unknown action class ${i.actionClass}.`);
  const ttl = i.approvalTtlMinutes ?? APPROVAL_TTL_DEFAULT_MINUTES;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > APPROVAL_TTL_MAX_MINUTES) throw invalid(`The approval lasts 1 to ${APPROVAL_TTL_MAX_MINUTES} minutes.`);
  const inst = await loadInstallation(ctx.db, orgId, i.installationId);
  const r = await resolveConnector(ctx, inst.id, spec.family, { connectorKey: i.connectorKey });
  const input = { ...i.input };
  delete input.authorization;
  const rule = ruleFor(GUARDS[spec.family] as GuardSpec<ConnectorAdapterBase>, i.method.split('.')[1], input);
  if (!rule) throw invalid('This call needs no authorization.');
  if (!rule.classes.includes(i.actionClass)) throw invalid(`${i.method} needs a ${rule.classes.join(' or ')} authorization, not ${i.actionClass}.`);
  if (rule.budget && (typeof input.budgetMinor !== 'number' || !Number.isInteger(input.budgetMinor) || input.budgetMinor < 0)) throw invalid('budgetMinor (a whole, non-negative amount) is required.');
  const payload = await rule.payload(input, r.adapter as ConnectorAdapterBase);
  return recordActionRequest(ctx, {
    orgId, installation: inst, connectorKey: r.connectorKey, method: i.method, actionClass: i.actionClass,
    subject: i.subject ?? defaultSubject(ctx), payload, approvalTtlMinutes: ttl,
  });
}

// ── Read-only API ──────────────────────────────────────────────────────
export function catalogView(ctx: Ctx) {
  requireRole(ctx, 'owner', 'manager');
  return {
    connectors: CONNECTOR_CATALOG.map((d) => ({
      key: d.key, display_name: d.displayName, provider_kind: d.providerKind, families: d.families, website_url: d.websiteUrl, docs_urls: d.docsUrls,
      field_guide_ids: d.fieldGuideIds, flag_name: d.flagName, flag_on: namedFlagOn(ctx.cfg, d.flagName),
      // Names and whether each is set; never a value.
      credentials: credentialPresence(d), auth_model: d.authModel, account_setup: d.accountSetup, manual_alternative: d.manualAlternative,
      verified: d.verified, fixture: true, live_implemented: false,
    })),
    reused_adapters: REUSED_ADAPTERS,
    provider_mode: ctx.cfg.providerMode,
  };
}

/** Runs the connector's "test connection" for each family it covers on
 *  this installation and records the result through the installation
 *  test path (recordTest) as `connector:<key>`, merged with earlier results. */
export async function checkConnector(ctx: Ctx, installationId: string, key: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const def = connectorDefinition(key);
  if (!def) throw notFound('catalog connector');
  const families = [];
  for (const family of def.families) {
    const r = await resolveConnector(ctx, installationId, family, { connectorKey: key });
    try {
      const t = await r.adapter.testConnection();
      families.push({ family, mode: r.mode, passed: true, account: t.account, detail: t.detail });
    } catch (err) {
      if (!(err instanceof ConnectorError)) throw err;
      families.push({ family, mode: r.mode, passed: false, error: { code: err.code, retryable: err.retryable, message: err.message } });
    }
  }
  const passed = families.every((f) => f.passed);
  const prev = await one<{ last_test: { results?: Array<{ key: string; passed: boolean }> } | null }>(ctx.db, `select last_test from ops.client_module_installations where id=$1 and organization_id=$2`, [installationId, m.organizationId]);
  const results = [...(prev?.last_test?.results ?? []).filter((r) => r.key !== `connector:${key}`), { key: `connector:${key}`, passed }];
  let recorded: unknown = null;
  let notRecorded: string | null = null;
  try {
    recorded = await recordTest(ctx, installationId, results);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 409) throw err;
    notRecorded = err.message;
  }
  await audit(ctx.db, ctx, { action: 'connector.check', subjectType: 'module_installation', subjectId: installationId, outcome: 'succeeded', metadata: { connector: key, passed, modes: families.map((f) => f.mode), recorded: !!recorded } });
  return { connector: key, passed, families, recorded: !!recorded, test: recorded, not_recorded_reason: notRecorded };
}
