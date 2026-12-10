# Client-delivery connector framework

Status: **fixtures only.** No vendor API is called, no account exists, and every vendor capability below is **unverified**. Nothing in this framework can spend money, publish, or change DNS without the execution gate's approval. Code: `server/ops/connectors/`. Tests: `tests/ops/connectors.test.ts`.

This answers the top gap in `docs/crm/plan/13-field-guide-reconciliation.md` (on branch `claude/new-session-y02hvu`) ("no connectors for client work") at the interface level. The real adapters come later, one reviewed PR per vendor.

## 1. How one connector serves many clients

- **One definition per provider** (`CONNECTOR_CATALOG` in `connectors/catalog.ts`), seeded once into `integration_connectors`. It holds the provider's name, links, feature flag and the **names** of the environment variables that hold Made by Marq's own app credentials. It never holds a value.
- **One installation per client** (`client_module_installations`, from PR #44). The installation binds the connectors its module needs (`installation_connectors`).
- **Per-client access is a grant, not a password.** Each client gives Made by Marq's account or app access to *their* asset: a Search Console property, a GA4 property, a Business Profile, an ad account, a DNS zone, a store or a company file. Made by Marq never asks a client for their password.
- **Every read and write is scoped** to (organization, client, installation). In the fixture, data is keyed by all three, and a client B installation can never read client A's data (tested). Live adapters must keep that rule: they will look up the client's own asset ids from the installation, never from the caller.
- **Capability families, not vendors.** The interfaces are `search`, `analytics`, `listings`, `ads`, `social`, `site`, `commerce`, `accounting` and `voice`. Meta Ads and Google Ads share one `ads` interface, so another vendor can be swapped in behind the same family.

### Which adapter runs (`resolveConnector`)

`resolveConnector(ctx, installationId, family)` returns the **fixture** unless all of these are true:

1. the provider mode is not `fixture` and the environment is not `test`;
2. the connector's flag `OPS_FLAG_CONNECTOR_<KEY>` is on (all default off);
3. every credential name the connector lists is set in the environment.

Then it returns the **live placeholder**, which throws `ConnectorError('not_configured')` on every call until a later PR implements that vendor. The resolution never returns or logs a credential value; the catalog API reports only each name and whether it is set.

Only owners and managers (or a system or agent principal of the organization, for future executors) can resolve a connector. Staff and clients are refused.

### Safety guards

| Method | Needs | Enforced by |
|---|---|---|
| `ads.createPausedCampaign` (always created **paused**), `ads.pauseCampaign` | `spend` authorization and `budgetMinor` ≤ the authorized amount | `guardAdapter` |
| `social.createPost` with `mode: 'scheduled'` (it will publish by itself) | `external_send` authorization | `guardAdapter` |
| `site.applyDnsChange` | `deploy` or `code_change` authorization; **in fixture mode it never applies** | `guardAdapter` + fixture |
| Everything else (reads, drafts, DNS proposals as a diff) | owner/manager or an executor principal | `resolveConnector` |

- An authorization comes only from `authorizeConnectorAction`. It calls `authorizeExecution` (see [execution-model.md](../execution-model.md)) with the installation's module code, and mints a token **only when the decision is `allowed`**. The token is bound to the organization, installation, action class and budget. It expires after 15 minutes and is single-use: it is spent on success and kept after a failed call, so a retry with the same idempotency key can reuse it. A look-alike token, an altered one, one for another installation, an expired one or a used one is refused. Both decisions are audited (`execution.authorize`, `connector.authorize`).
- No method enables a campaign, raises a budget, publishes immediately or applies DNS for real. Those are later, separately reviewed features.
- No API endpoint performs a spend, publish or DNS action. Those will come through Task Desk runs plus authorization.

### Failures

A fixture can simulate `rate_limited`, `provider_outage` (both **retryable**), `auth_expired` and `permission_denied` (both **permanent**: a person must reconnect or the client must grant access). Errors are `ConnectorError`, a subclass of `ProviderError` with a `code`. `withConnectorRetry` retries only retryable errors, with backoff.

### API (read-only)

- `GET /api/connectors/catalog` (owner, manager): definitions, links, flag state, credential **names** with a present/absent boolean, `verified: false`.
- `POST /api/module-installations/:id/connectors/:key/check` (owner, manager): runs the fixture "test connection" for each family of a connector bound to the installation. It records the result as `connector:<key>` through the existing installation test path (`recordTest`) when the installation is `configured` or `tested`. A failing check fails the recorded run.
- The seed helper `seedConnectorCatalog(ctx)` inserts missing catalog rows at status `fixture`. It never changes an existing row and never sets `live_ready`. It has no endpoint yet.

## 2. Setup the owner will do per provider (later, not now)

For every provider, the steps are:

1. Create or confirm the account type listed below.
2. Put each credential in the **Dokploy environment** of the ops app. Never put it in chat, an issue, a document or the database.
3. Turn on `OPS_FLAG_CONNECTOR_<KEY>` only after a reviewed PR implements and tests the live adapter against a sandbox.
4. Per client: the client grants access to their asset as described. Record the grant as checklist evidence on the client's installation.
5. Mark the connector `live_ready` (owner, step-up; the flag must be on).

The credential names are **proposals**. Google connectors reuse the existing `OPS_GOOGLE_CLIENT_ID`, `OPS_GOOGLE_CLIENT_SECRET` and `OPS_GOOGLE_TOKEN_KEY` (`google.ts` already uses them for Calendar). Per-client tokens (for example, a Shopify store token or a per-client Google refresh token) do **not** go in environment variables. They would be sealed per installation, as Calendar tokens are per member, which needs a later migration.

## 3. Providers

Links come from the Automation Field Guide (`docs/crm/field-guide/field-guide-v1.parsed.json`) on branch `claude/new-session-y02hvu`. **Every capability is unverified.** No vendor page was opened for this work, and no API was called.

| Connector (key) | Family | Website | Docs | Credential names (proposed) | Account needed | Capabilities (all unverified) | Manual alternative |
|---|---|---|---|---|---|---|---|
| Google Search Console (`google_search_console`) | search | [search.google.com/search-console](https://search.google.com/search-console/) | [webmaster-tools](https://developers.google.com/webmaster-tools), [Indexing API quickstart](https://developers.google.com/search/apis/indexing-api/v3/quickstart) | `OPS_GOOGLE_CLIENT_ID`, `OPS_GOOGLE_CLIENT_SECRET`, `OPS_GOOGLE_TOKEN_KEY` | Made by Marq Google Cloud project with the API enabled; the client adds Made by Marq to their property | list properties, submit sitemap, coverage summary, request indexing where permitted (unverified) | Use Search Console with the granted access; record the findings |
| Google Analytics 4 (`google_analytics`) | analytics | [analytics.google.com](https://analytics.google.com/) | [runReport](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1alpha/TopLevel/runReport) | same Google names | The client grants Viewer on their property | list properties, run a basic report (unverified) | Export the report as CSV |
| Google Business Profile (`google_business_profile`) | listings | [business.google.com](https://business.google.com/) | [prerequisites](https://developers.google.com/my-business/content/prereqs?hl=en), [policies](https://developers.google.com/my-business/content/policies) | same Google names | API access approval for Made by Marq; the client adds Made by Marq as manager | list locations, draft hours/description, list reviews, draft reply (unverified) | Edit in business.google.com after the client approves the wording |
| Google Ads (`google_ads`) | ads | [ads.google.com](https://ads.google.com/) | [campaigns](https://developers.google.com/google-ads/api/docs/campaigns/overview), [auth](https://developers.google.com/google-ads/api/rest/auth), [create account](https://developers.google.com/google-ads/api/docs/account-management/create-account?hl=en), [help 2375423](https://support.google.com/google-ads/answer/2375423) | `OPS_GOOGLE_ADS_DEVELOPER_TOKEN`, `OPS_GOOGLE_ADS_LOGIN_CUSTOMER_ID` + Google names | Manager (MCC) account and developer token; the client links under the MCC and owns billing | list accounts/campaigns, create paused campaign, read spend, pause (unverified) | Build it paused in the Ads UI; the client or owner enables it |
| Meta Ads (`meta_ads`) | ads | [Ads Manager](https://www.facebook.com/adsmanager/) | [Business Manager API](https://developers.facebook.com/docs/business-management-apis/business-manager-api/), [Conversions API](https://developers.facebook.com/docs/marketing-api/conversions-api/), [Ads Manager tools](https://www.facebook.com/business/tools/ads-manager) | `OPS_META_ADS_APP_ID`, `OPS_META_ADS_APP_SECRET`, `OPS_META_ADS_SYSTEM_USER_TOKEN` | Business Manager partner setup and app review; the client grants partner access and owns funding. Separate from the WhatsApp app (D-10) | same as Google Ads (unverified) | Build it paused in Ads Manager |
| Buffer (`buffer`) | social | [publish.buffer.com](https://publish.buffer.com/) | [getting started](https://developers.buffer.com/guides/getting-started.html), [what is Buffer's API](https://support.buffer.com/en-us/articles/what-is-buffers-api-GtIYIQilz5) | `OPS_BUFFER_ACCESS_TOKEN` | API access for Made by Marq's Buffer account; the client connects channels | list channels, create draft or scheduled post, delete draft (unverified; API availability itself unknown) | Draft in Buffer; schedule after the client approves |
| Cloudflare (`cloudflare`) | site | [dash.cloudflare.com](https://dash.cloudflare.com/) | [DNS records](https://developers.cloudflare.com/api/resources/dns/subresources/records/) | `OPS_CLOUDFLARE_API_TOKEN` | A token scoped per zone, or the client invites Made by Marq to the zone | read zone records, propose DNS diff, apply (authorized), list Pages projects (unverified) | Before/after table, approval, applied in the dashboard with the client |
| Shopify (`shopify`) | commerce | [admin.shopify.com](https://admin.shopify.com/) | [Admin GraphQL](https://shopify.dev/docs/api/admin-graphql/latest), [Markets SEO](https://help.shopify.com/en/manual/markets/seo) | `OPS_SHOPIFY_APP_CLIENT_ID`, `OPS_SHOPIFY_APP_CLIENT_SECRET` | A Shopify app with read scopes, installed per store, or staff access | product, inventory and order reads (unverified) | CSV exports |
| QuickBooks Online (`quickbooks`) | accounting | [qbo.intuit.com](https://qbo.intuit.com/) | [QBO develop](https://developer.intuit.com/app/developer/qbo/docs/develop) | `OPS_QUICKBOOKS_CLIENT_ID`, `OPS_QUICKBOOKS_CLIENT_SECRET` | An Intuit developer app; the client authorizes their company | accounts, invoices, P&L reads (unverified) | Exports from the client's bookkeeper |
| Voice receptionist (`voice_receptionist`) | voice | none (vendor undecided, D-37) | `docs/crm/research/voice-receptionist.md` (on branch `claude/new-session-y02hvu`), [Twilio Dial](https://www.twilio.com/docs/voice/twiml/dial) | none until the vendor is chosen | One vendor account; one agent and number per client, after OT-LEGAL-02 and OT-NET-01 | agent config draft, number reference, signed call webhooks, transfer to a person, transcripts (interface and fixture only) | The client's existing line; staff log callbacks |

### Reused, not duplicated

Stripe, DocuSeal, Google Calendar and Meet, WhatsApp (Meta Cloud API) and Resend already have adapters in `server/ops/providers.ts` and `server/ops/google.ts`. The connector catalog lists them under `reused_adapters` and adds nothing for them.

## 4. What is not built yet

- Live adapters for every family (each throws `not_configured`).
- Storage for per-client OAuth tokens (sealed, per installation). This needs a migration.
- An endpoint or UI to run the catalog seed, and an executor that calls `authorizeConnectorAction` from a Task Desk run.
- Authorization tokens are held in process memory, so they work only when the gate and the call run in the same process. A shared store is needed before the worker runs spend actions.
