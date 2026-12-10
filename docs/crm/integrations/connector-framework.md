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

| Method | Needs | Owner approval kind | Enforced by |
|---|---|---|---|
| `ads.createPausedCampaign` (always created **paused**), `ads.pauseCampaign` | `spend` token; the call's `budgetMinor` must equal the approved ceiling | `ad_change` | `guardAdapter` + durable store |
| `social.createPost` with `mode: 'scheduled'` (it will publish by itself) | `external_send` token | `publish` | `guardAdapter` + durable store |
| `site.applyDnsChange` | `deploy` or `code_change` token; **in fixture mode it never applies** | `dns_change` | `guardAdapter` + durable store + fixture |
| Everything else (reads, drafts, DNS proposals as a diff, `site.getDnsProposal`) | owner/manager or an executor principal | none | `resolveConnector` |

### Spend-, publish- and DNS-bound approvals (N-02, FG-109)

Code: `server/ops/connectors/authorizations.ts`; table `ops.connector_action_authorizations` (migration `0021_connector_approvals`).

1. **Request.** `authorizeConnectorAction(ctx, { installationId, method, input, actionClass, connectorKey?, subject?, approvalTtlMinutes? })` (or `POST /api/module-installations/:id/connector-actions`). It computes the call's **payload** with the same guard rule the adapter enforces: the provider account reference, the audience or target (ad audience, campaign, scheduled time, DNS proposal), the budget ceiling and the content (campaign settings, post text, DNS diff read back from the provider). It hashes the payload together with the organization, client, installation, connector, method and action class (sha-256, `actionPayloadHash`). Then it calls `authorizeExecution` with the installation's module code.
   - `denied`: nothing is stored apart from the audit row.
   - The class is external (`external_send`, `spend`, `deploy`, `code_change`), or the grant's policy is `every_action` or `above_threshold` (the gate answered `needs_approval`): a row is stored as `awaiting_approval` and an owner approval of kind `ad_change`, `publish` or `dns_change` is opened. The approval is bound to the payload hash, who acts, and an approval expiry (default 24 hours, at most 7 days). Its `recipient_scope` shows the client, account, target, budget and expiry in the queue. Every guarded method today is external, so every one needs the owner.
2. **Approve.** The owner decides in the approval queue (owner only, fresh step-up, the hash they saw must match). `approvals.ts` routes the three kinds to `applyConnectorActionDecision`. That function recomputes both hashes from the stored row, and invalidates the approval if the row changed or the approval expired.
3. **Issue.** `issueConnectorAuthorization(ctx, id)` runs server-side only; no route returns a token. It checks that the row is approved, the approval is approved with the same hash, the approval has not expired, and the gate does not now deny (for example a revoked grant or a suspended member). Then it issues **one** random token. It stores only `sha256(token)`, and the token expires after 15 minutes, never later than the approval.
4. **Consume.** The guarded method looks the token up by its hash. It refuses a token that is forged, altered (any field differs from the row), for another installation, client or connector, for the wrong method or class, expired, used or in use. It also refuses a call whose payload no longer hashes to the approved one: any change to the budget, audience, account, target, text or diff needs a new approval. It then claims the token atomically (`update … set consumed_at=now() where consumed_at is null and expires_at > now() returning`), so exactly one caller wins across processes and workers. A failed call releases the claim, so a retry with the same idempotency key can reuse the token until it expires. A successful call marks it completed, records `spend` against the grant in `execution_usage`, and audits `connector.consume`.

Audit actions: `connector.authorize_request`, `connector.action_approve` / `connector.action_reject`, `connector.authorize` (issue), `connector.consume`, plus `execution.authorize` for every gate decision. No audit row holds a token or a credential value.

- No method enables a campaign, raises a budget, publishes immediately or applies DNS for real. Those are later, separately reviewed features.
- No API endpoint performs a spend, publish or DNS action, and none returns a token. In live mode every family is still the `not_configured` placeholder.

### Per-client credentials (prepared, unused live)

Table `ops.installation_credentials` (`connectors/credentials.ts`). There is one active row per (installation, connector). The token blob is sealed with `sealSecret` (AES-256-GCM, with AAD binding it to its row) under `OPS_GOOGLE_TOKEN_KEY`, the same key and helper as the Google Calendar tokens. Development and test use a fixed fixture key; any other environment without the key refuses. Each row also holds the scopes, the token expiry and `revoked_at`. Revoking erases the sealed value. `storeInstallationCredential` and `openInstallationCredential` are server-side helpers with no endpoint, and no live adapter calls them yet. Listings return metadata only (`has_value`), never the value or the sealed blob.

### Failures

A fixture can simulate `rate_limited`, `provider_outage` (both **retryable**), `auth_expired` and `permission_denied` (both **permanent**: a person must reconnect or the client must grant access). Errors are `ConnectorError`, a subclass of `ProviderError` with a `code`. `withConnectorRetry` retries only retryable errors, with backoff.

**Practice clients.** Both the request and the token issue pass the installation's client to the execution gate, so for a practice (`is_demo`) client every ad change, publish and DNS change is denied, for the owner too. No approval is opened. `tests/ops/connector-approvals.test.ts` covers this.

### API

- `GET /api/connectors/catalog` (owner, manager): definitions, links, flag state, credential **names** with a present/absent boolean, `verified: false`.
- `POST /api/module-installations/:id/connectors/:key/check` (owner, manager): runs the fixture "test connection" for each family of a connector bound to the installation. It records the result as `connector:<key>` through the existing installation test path (`recordTest`) when the installation is `configured` or `tested`. A failing check fails the recorded run.
- `POST /api/module-installations/:id/connector-actions` (owner, manager; strict zod per method): request an authorization. Returns `needs_approval` with the approval id and hashes, or `denied` with the gate's reasons. It never returns a token.
- `GET /api/module-installations/:id/connector-actions` and `GET /api/connector-authorizations/:id` (owner, manager): status (`awaiting_approval`, `approved`, `rejected`, `invalidated`, `expired`, `issued`, `in_use`, `consumed`) and the reviewed payload. They never return the token or its hash.
- `GET /api/module-installations/:id/credentials` (owner, manager): credential metadata only.
- `POST /api/module-installations/:id/credentials/revoke` (owner, manager; `{ connectorKey?, reason }`): revokes and erases at once.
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
- An OAuth connect flow that fills `installation_credentials` (the storage, sealing and revoke exist; nothing writes real tokens).
- An endpoint or UI to run the catalog seed, and an executor that calls `authorizeConnectorAction` from a Task Desk run.
- A UI for connector approvals beyond the generic approval queue (the queue shows the kind and `recipient_scope`).
