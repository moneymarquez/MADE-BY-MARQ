import type { Ctx } from '../context';
import { requireRole } from '../authz';
import { tx, many } from '../db';
import { audit } from '../audit';
import { assertCredentialNames } from '../modules';
import type { Family } from './base';

// The known client-delivery connectors. One definition per provider, used
// by every client: per-client access is the CLIENT granting Made by Marq's
// account or app access to their asset (property, ad account, zone,
// store...), never a copy of a client password.
//
// - Links come from the Automation Field Guide (docs/crm/field-guide,
//   field-guide-v1.parsed.json) where it has them.
// - credentialNames are PROPOSED environment variable NAMES (Dokploy env,
//   never chat, never the database). No value is stored anywhere here.
// - verified is false for every entry: no vendor API was called or read
//   for this work. Every capability is unverified until a reviewed PR
//   implements and tests it against a sandbox.

export interface ConnectorDefinition {
  key: string;
  displayName: string;
  /** provider_kind column (lowercase). */
  providerKind: string;
  families: Family[];
  websiteUrl: string | null;
  docsUrls: string[];
  /** Field-guide workflow ids that need it. */
  fieldGuideIds: string[];
  credentialNames: string[];
  flagName: string;
  authModel: { summary: string; verified: boolean; source: string };
  /** The account the owner (and each client) would need. */
  accountSetup: string;
  /** What to do by hand until the connector is live. */
  manualAlternative: string;
  verified: false;
}

const GOOGLE_OAUTH = ['OPS_GOOGLE_CLIENT_ID', 'OPS_GOOGLE_CLIENT_SECRET', 'OPS_GOOGLE_TOKEN_KEY'];
const googleAuth = (scopeNote: string) => ({
  summary: `Google OAuth 2.0 consent, refresh token sealed with OPS_GOOGLE_TOKEN_KEY (the pattern google.ts already uses for Calendar). ${scopeNote}`,
  verified: false,
  source: 'server/ops/google.ts implements this for Google Calendar only; the scopes and API for this product are unverified.',
});
const flag = (key: string) => `OPS_FLAG_CONNECTOR_${key.toUpperCase()}`;

export const CONNECTOR_CATALOG: readonly ConnectorDefinition[] = Object.freeze([
  {
    key: 'google_search_console', displayName: 'Google Search Console', providerKind: 'google', families: ['search'],
    websiteUrl: 'https://search.google.com/search-console/',
    docsUrls: ['https://developers.google.com/webmaster-tools', 'https://developers.google.com/search/apis/indexing-api/v3/quickstart'],
    fieldGuideIds: ['FG-027', 'FG-028', 'FG-029', 'FG-030', 'FG-031', 'FG-032', 'FG-033', 'FG-039', 'FG-040'],
    credentialNames: GOOGLE_OAUTH, flagName: flag('google_search_console'),
    authModel: googleAuth('Search Console and Indexing scopes would be added to the Made by Marq Google Cloud project.'),
    accountSetup: 'Made by Marq: a Google Cloud project with the Search Console API enabled (OT-CAL-01 covers Calendar only). Each client: adds the Made by Marq Google account as a user on their property.',
    manualAlternative: 'Sign in to Search Console with the access the client granted; submit sitemaps and read the Pages report by hand; record findings in the client record.',
    verified: false,
  },
  {
    key: 'google_analytics', displayName: 'Google Analytics 4', providerKind: 'google', families: ['analytics'],
    websiteUrl: 'https://analytics.google.com/',
    docsUrls: ['https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1alpha/TopLevel/runReport'],
    fieldGuideIds: ['FG-009', 'FG-023', 'FG-135'],
    credentialNames: GOOGLE_OAUTH, flagName: flag('google_analytics'),
    authModel: googleAuth('A read-only Analytics scope would be requested.'),
    accountSetup: 'Each client: grants the Made by Marq Google account Viewer access on their GA4 property.',
    manualAlternative: 'Open GA4 with Viewer access and export the report (CSV) into the client record.',
    verified: false,
  },
  {
    key: 'google_business_profile', displayName: 'Google Business Profile', providerKind: 'google', families: ['listings'],
    websiteUrl: 'https://business.google.com/',
    docsUrls: ['https://developers.google.com/my-business/content/prereqs?hl=en', 'https://developers.google.com/my-business/content/policies'],
    fieldGuideIds: ['FG-034', 'FG-035', 'FG-037'],
    credentialNames: GOOGLE_OAUTH, flagName: flag('google_business_profile'),
    authModel: googleAuth('The field guide says API access needs Google approval first.'),
    accountSetup: 'Made by Marq: request Business Profile API access for the Google Cloud project. Each client: adds the Made by Marq account as a manager of the profile.',
    manualAlternative: 'Edit hours and description and reply to reviews in business.google.com as a manager, after the client approves the wording.',
    verified: false,
  },
  {
    key: 'google_ads', displayName: 'Google Ads', providerKind: 'google', families: ['ads'],
    websiteUrl: 'https://ads.google.com/',
    docsUrls: ['https://developers.google.com/google-ads/api/docs/campaigns/overview', 'https://developers.google.com/google-ads/api/rest/auth', 'https://developers.google.com/google-ads/api/docs/account-management/create-account?hl=en', 'https://support.google.com/google-ads/answer/2375423'],
    fieldGuideIds: ['FG-047', 'FG-048', 'FG-049', 'FG-051', 'FG-052', 'FG-054'],
    credentialNames: ['OPS_GOOGLE_ADS_DEVELOPER_TOKEN', 'OPS_GOOGLE_ADS_LOGIN_CUSTOMER_ID', ...GOOGLE_OAUTH], flagName: flag('google_ads'),
    authModel: googleAuth('The field guide lists a manager (MCC) account and an API developer token as prerequisites.'),
    accountSetup: 'Made by Marq: a Google Ads manager (MCC) account and an API developer token. Each client: links their Ads account under the manager account and owns billing.',
    manualAlternative: 'Build the campaign paused in ads.google.com from the approved plan; the client or owner enables it after review.',
    verified: false,
  },
  {
    key: 'meta_ads', displayName: 'Meta Ads (Facebook and Instagram)', providerKind: 'meta', families: ['ads'],
    websiteUrl: 'https://www.facebook.com/adsmanager/',
    docsUrls: ['https://developers.facebook.com/docs/business-management-apis/business-manager-api/', 'https://developers.facebook.com/docs/marketing-api/conversions-api/', 'https://www.facebook.com/business/tools/ads-manager'],
    fieldGuideIds: ['FG-041', 'FG-042', 'FG-043', 'FG-044', 'FG-045', 'FG-046', 'FG-054'],
    credentialNames: ['OPS_META_ADS_APP_ID', 'OPS_META_ADS_APP_SECRET', 'OPS_META_ADS_SYSTEM_USER_TOKEN'], flagName: flag('meta_ads'),
    authModel: { summary: 'A Meta app with ads scopes and a Business Manager system-user token (as the field guide describes partner access and app review).', verified: false, source: 'Field guide FG-041..046; no Meta ads code in the repository. The WhatsApp app (D-10, OT-WA-01) is separate.' },
    accountSetup: 'Made by Marq: Business Manager partner setup and app review for ads scopes. Each client: grants partner access to their ad account, Page and dataset, and owns the funding source.',
    manualAlternative: 'Build the campaign paused in Ads Manager with the access the client granted; the client or owner turns it on after review.',
    verified: false,
  },
  {
    key: 'buffer', displayName: 'Buffer', providerKind: 'buffer', families: ['social'],
    websiteUrl: 'https://publish.buffer.com/',
    docsUrls: ['https://developers.buffer.com/guides/getting-started.html', 'https://support.buffer.com/en-us/articles/what-is-buffers-api-GtIYIQilz5'],
    fieldGuideIds: ['FG-056', 'FG-057', 'FG-058', 'FG-059'],
    credentialNames: ['OPS_BUFFER_ACCESS_TOKEN'], flagName: flag('buffer'),
    authModel: { summary: 'An access token for Made by Marq’s Buffer account (proposed). API availability itself is unverified.', verified: false, source: 'Field guide FG-056..059 and reconciliation §5; no Buffer code in the repository.' },
    accountSetup: 'Made by Marq: API access for its Buffer account. Each client: connects their channels to that Buffer organization.',
    manualAlternative: 'Create drafts in publish.buffer.com; schedule only after the client approves each post.',
    verified: false,
  },
  {
    key: 'cloudflare', displayName: 'Cloudflare (DNS and Pages)', providerKind: 'cloudflare', families: ['site'],
    websiteUrl: 'https://dash.cloudflare.com/',
    docsUrls: ['https://developers.cloudflare.com/api/resources/dns/subresources/records/'],
    fieldGuideIds: ['FG-019', 'FG-020', 'FG-027', 'FG-066'],
    credentialNames: ['OPS_CLOUDFLARE_API_TOKEN'], flagName: flag('cloudflare'),
    authModel: { summary: 'An API token scoped per zone (reconciliation §6).', verified: false, source: 'Field guide FG-019/020; the repository has wrangler.jsonc for the website but no Cloudflare API code.' },
    accountSetup: 'Made by Marq: a Cloudflare account. Each client: invites Made by Marq to their zone or issues a token scoped to that zone only.',
    manualAlternative: 'Write the DNS change as a before/after table, get approval, and apply it in dash.cloudflare.com with the client present.',
    verified: false,
  },
  {
    key: 'shopify', displayName: 'Shopify', providerKind: 'shopify', families: ['commerce'],
    websiteUrl: 'https://admin.shopify.com/',
    docsUrls: ['https://shopify.dev/docs/api/admin-graphql/latest', 'https://help.shopify.com/en/manual/markets/seo'],
    fieldGuideIds: ['FG-039', 'FG-082', 'FG-083', 'FG-094'],
    credentialNames: ['OPS_SHOPIFY_APP_CLIENT_ID', 'OPS_SHOPIFY_APP_CLIENT_SECRET'], flagName: flag('shopify'),
    authModel: { summary: 'A Shopify app installed per store (or staff access); per-store tokens would be sealed per installation, not kept in env.', verified: false, source: 'Field guide FG-082/083/094; no Shopify code in the repository.' },
    accountSetup: 'Made by Marq: a Shopify Partner app (read scopes only). Each client: installs it on their store or grants staff access.',
    manualAlternative: 'Export products, inventory and orders as CSV from admin.shopify.com and attach them to the client record.',
    verified: false,
  },
  {
    key: 'quickbooks', displayName: 'QuickBooks Online', providerKind: 'intuit', families: ['accounting'],
    websiteUrl: 'https://qbo.intuit.com/',
    docsUrls: ['https://developer.intuit.com/app/developer/qbo/docs/develop'],
    fieldGuideIds: ['FG-086'],
    credentialNames: ['OPS_QUICKBOOKS_CLIENT_ID', 'OPS_QUICKBOOKS_CLIENT_SECRET'], flagName: flag('quickbooks'),
    authModel: { summary: 'An Intuit developer app with per-company OAuth authorization (reconciliation §6).', verified: false, source: 'Field guide FG-086; no Intuit code in the repository.' },
    accountSetup: 'Made by Marq: an Intuit developer app (read-only accounting scope). Each client: authorizes their company and names a bookkeeper.',
    manualAlternative: 'Ask the client’s bookkeeper for the P&L, open invoices and chart of accounts as exports.',
    verified: false,
  },
  {
    key: 'voice_receptionist', displayName: 'Voice receptionist (vendor undecided, D-37)', providerKind: 'voice', families: ['voice'],
    websiteUrl: null,
    docsUrls: ['docs/crm/research/voice-receptionist.md', 'https://www.twilio.com/docs/voice/twiml/dial'],
    fieldGuideIds: ['FG-068', 'FG-070', 'FG-071', 'FG-093'],
    credentialNames: [], flagName: flag('voice_receptionist'),
    authModel: { summary: 'Decided with the vendor (D-37). The research sketch names per-vendor API key and webhook secret variables.', verified: false, source: 'docs/crm/research/voice-receptionist.md (every vendor fact unverified).' },
    accountSetup: 'After D-37, counsel review (OT-LEGAL-02) and verification (OT-NET-01): one vendor account for Made by Marq, one agent and one number per client.',
    manualAlternative: 'Calls go to the client’s existing line or voicemail; staff return calls and log them in the CRM.',
    verified: false,
  },
] satisfies ConnectorDefinition[]);

/** Existing adapters in server/ops/providers.ts. Reused, never duplicated here. */
export const REUSED_ADAPTERS: ReadonlyArray<{ provider: string; where: string; use: string }> = Object.freeze([
  { provider: 'Stripe', where: 'server/ops/providers.ts (stripe)', use: 'Made by Marq’s own payments. Client-account Stripe use is unverified.' },
  { provider: 'DocuSeal', where: 'server/ops/providers.ts (docuseal)', use: 'Agreements and e-signature.' },
  { provider: 'Google Calendar and Meet', where: 'server/ops/google.ts', use: 'Booking and meetings per team member.' },
  { provider: 'WhatsApp (Meta Cloud API)', where: 'server/ops/providers.ts (metaWhatsApp)', use: 'Made by Marq’s own WhatsApp (D-10).' },
  { provider: 'Resend (email)', where: 'server/ops/providers.ts (resendEmail)', use: 'Transactional email.' },
]);

export function connectorDefinition(key: string): ConnectorDefinition | undefined {
  return CONNECTOR_CATALOG.find((d) => d.key === key);
}

/** Which credential names are set in this process. Booleans only: a value
 *  never leaves this function. */
export function credentialPresence(def: ConnectorDefinition, env: Record<string, string | undefined> = process.env): Array<{ name: string; present: boolean }> {
  return def.credentialNames.map((name) => ({ name, present: !!env[name]?.trim() }));
}

/** Upserts the catalog into integration_connectors (owner/manager). Rows
 *  that already exist are left exactly as they are, so running it again
 *  changes nothing and never undoes the owner's edits. New rows start at
 *  `fixture` (every definition has a fixture) and never at `live_ready`. */
export async function seedConnectorCatalog(ctx: Ctx): Promise<{ created: string[]; existing: string[] }> {
  const m = requireRole(ctx, 'owner', 'manager');
  for (const d of CONNECTOR_CATALOG) assertCredentialNames(d.credentialNames);
  return tx(ctx.db, async (c) => {
    const created: string[] = [];
    for (const d of CONNECTOR_CATALOG) {
      const r = await c.query(
        `insert into ops.integration_connectors (organization_id, key, name, provider_kind, capabilities, credential_ref_names, flag_name, status, notes, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,'fixture',$8,$9) on conflict (organization_id, key) do nothing`,
        [m.organizationId, d.key, d.displayName, d.providerKind, d.families, d.credentialNames, d.flagName, 'Seeded from the connector catalog. Fixture only; every vendor capability unverified.', m.id]);
      if (r.rowCount) created.push(d.key);
    }
    const keys = CONNECTOR_CATALOG.map((d) => d.key);
    const existing = (await many<{ key: string }>(c, `select key from ops.integration_connectors where organization_id=$1 and key = any($2)`, [m.organizationId, keys])).map((r) => r.key).filter((k) => !created.includes(k));
    await audit(c, ctx, { action: 'connector.seed_catalog', subjectType: 'integration_connector', outcome: 'succeeded', metadata: { created, existing } });
    return { created, existing };
  });
}
