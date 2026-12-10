# Private payment page

PR 3 of 3. This adds the branded payment page that EcoDeMarq links to, at `#/pay/<token>`. The public site still has **no general checkout**: the page opens only from a private agreement link, which EcoDeMarq issues.

- **EcoDeMarq side:** PR 2 in `moneymarquez/ecodemarq`. It covers the embed endpoints, signature gate, session creation and reuse, webhook state, and the Billing "copy link" action.
- **This repo:** `worker/lib/pay.ts` (the same-origin broker, shared by the Node server and the Worker), `src/pages/Pay.tsx` and `src/payApi.ts` (the page), and the configuration in `server/config.ts`.

## How it behaves

| State (from EcoDeMarq) | Page shows |
| --- | --- |
| `payable` | Project label, amount due today, agreement total, currency, the remaining schedule, and a **Pay … now** button. The button asks for a session and mounts Stripe Embedded Checkout (`createEmbeddedCheckoutPage`). |
| `processing` | "Payment processing". No second payment is offered, and the page updates when the payment is confirmed. |
| `paid` | "Payment received". Countersigning stays with the owner, in EcoDeMarq. |
| `not_signed` | "Sign the agreement first", with a re-check button. |
| `expired` / `closed` / `not_found` | Link no longer active, with an email path for a new link. |
| `unavailable` | "Temporarily unavailable, nothing has been charged", with a retry button and the email address. This covers EcoDeMarq down, a configuration mismatch, a test/live mode mismatch, or Stripe.js failing to load. |

- **After Stripe's `onComplete`, or a return from a redirect-based method:** the page polls `summary` until EcoDeMarq reports `paid`, then shows `processing` if confirmation takes longer. Neither the callback nor the return URL unlocks anything.
- **Double click or reload:** the button is guarded on the client, and EcoDeMarq reuses the one open session for the deposit, so a second payable session is never created.
- **Privacy:**
  - The token is held in the URL fragment, so it is never sent to a server or included in `Referer`. It is copied to `sessionStorage` for the return page and then removed from the address bar.
  - It is sent only in same-origin POST bodies. Requests are logged by path only.
  - Responses are `no-store` and `noindex`. The page title is generic and the route is `noindex`. The site has no analytics.
- **Stripe.js** is loaded from `js.stripe.com` with `@stripe/stripe-js/pure`, and only after the client clicks Pay. The payment page is a lazy chunk, so marketing pages never load it.

## Contract (EcoDeMarq ⇄ Made by Marq), v1

### Roles
- EcoDeMarq owns agreements, prices, terms, Stripe secret keys, webhooks, and billing state. It validates the pay token, rechecks the signature, and creates or reuses the Checkout Session.
- Made by Marq (MBM) shows the authorized summary and mounts Stripe Embedded Checkout. The browser only ever talks to MBM on its own origin. MBM's server brokers each request to EcoDeMarq server-to-server. EcoDeMarq never receives a browser request for this flow, so its same-origin CSRF guard and CSP stay as they are.
- The browser never supplies amounts, terms, mode, or anything other than the token.

### Link
- URL: `https://<mbm-origin>/#/pay/<token>`. The token is the existing EcoDeMarq pay token (32 random bytes, base64url, 43 characters; only its SHA-256 is stored).
- The token lives in the URL fragment, which browsers do not send to servers or in `Referer`. MBM's server therefore never logs it as part of a URL. It travels only in the POST body of the same-origin broker request, and from there in the body of the server-to-server request.
- Expiry: EcoDeMarq records `pay_token_issued_at`. The embed endpoints refuse tokens older than `BILLING_PAY_LINK_TTL_DAYS` (default 30) with `expired`. They also refuse legacy tokens that have no issue time.
- Revocation: issuing a new token replaces the stored hash, so every earlier link for that agreement stops working. A cancelled or completed agreement returns `closed`.

### EcoDeMarq endpoints (server-to-server only)
All endpoints are `POST`, take a JSON body `{"token": "<43 chars>"}`, and send `Cache-Control: no-store`.

Every request needs both headers below. If either is wrong, or the feature is off, the response is a bare 404.
- `Authorization: Bearer <BILLING_EMBED_BROKER_SECRET>`, compared in constant time.
- `X-Embed-Origin: <BILLING_EMBED_ORIGIN>`, which must match exactly.

### `POST /api/billing/embed/summary`
Response `200 { state, summary? }`.

- `state` is one of `payable | processing | paid | not_signed | expired | closed | not_found | unavailable`.
  - `awaiting_signature` triggers the same DocuSeal re-read as the hosted pay route. If the client has signed, the agreement moves to `awaiting_initial_payment` and the state is `payable`.
- `summary` is present only for `payable`, `processing` and `paid`:
  ```
  { projectLabel: string, currency: "usd", kind: "installment_plan"|"one_time"|"retainer",
    dueTodayCents: int, totalCents: int|null,
    schedule: [{ label: string, amountCents: int, due: "YYYY-MM-DD"|null }],
    livemode: boolean }
  ```
  - `schedule` lists the payments after today. For a retainer it is a single "Monthly" entry with `due: null`.
  - No customer email, address, Stripe IDs, agreement ID or terms text is returned.

### `POST /api/billing/embed/session`
Response `200 { state: "payable", clientSecret, publishableKey, livemode, expiresAt }`, or `200 { state }` for any other state.

1. Re-runs every check from `summary`, then the existing `createPaymentLink` guards: billing enabled and not paused, mode match, status, kind, and not already paid.
2. Creates or reuses one open Checkout Session with `ui_mode: "embedded_page"`, `redirect_on_completion: "if_required"` and `return_url: "<origin>/#/pay/return"`.
   - The idempotency key is per agreement and attempt.
   - An open session is reused if it expires more than 60 seconds from now; its `client_secret` is fetched from Stripe and never stored.
3. If an open hosted session exists for the deposit, it is expired at Stripe first. The same happens in reverse when the owner creates a hosted link while an embedded session is open. This guarantees one payable session per deposit.
4. `publishableKey` comes from `STRIPE_PUBLISHABLE_KEY` (must start with `pk_test_`) or `STRIPE_LIVE_PUBLISHABLE_KEY` (must start with `pk_live_`), matching the running mode. A mismatched key prefix is a startup config error.

### Owner: `POST /api/billing/agreements/:id/embed-link` (owner session, same-origin)
- Allowed only in `awaiting_initial_payment`, with the feature on.
- Rotates the token, which revokes earlier links, and returns `{ url, expiresAt }`. The Billing UI copies the URL to the clipboard.

### Configuration
EcoDeMarq (feature off unless `BILLING_EMBED_ORIGIN` is set; misconfiguration fails at startup):
- `BILLING_EMBED_ORIGIN`: the https origin of the Made by Marq site for this environment. Use `http://localhost:*` only for local development.
- `BILLING_EMBED_BROKER_SECRET`: at least 32 characters, shared only with MBM's server for the same environment.
- `STRIPE_PUBLISHABLE_KEY` / `STRIPE_LIVE_PUBLISHABLE_KEY`: the publishable key for the running mode.
- `BILLING_EMBED_AFTER_SIGNING`: a separate switch, default off. When on, DocuSeal's `completed_redirect_url` becomes `<origin>/#/pay/<token>`. When off, the existing hosted `/api/billing/pay/<token>` redirect is unchanged, and it remains the fallback.
- `BILLING_PAY_LINK_TTL_DAYS`: default 30.
- `BILLING_PUBLIC_URL` is not repurposed.

Made by Marq (`/api/pay/*` returns 503 `{state:"unavailable"}` unless all are set):
- `PAY_UPSTREAM`: `ecodemarq` (default) or `ops`. It picks which upstream the broker calls and which pair of variables below it reads. See [Ops upstream](#ops-upstream-pay_upstreamops).
- `ECODEMARQ_BILLING_URL`: the https origin of the EcoDeMarq environment.
- `ECODEMARQ_BROKER_SECRET`: the same value as `BILLING_EMBED_BROKER_SECRET`.
- `PAY_PUBLIC_ORIGIN`: this site's origin, sent as `X-Embed-Origin`.
- `PAY_STRIPE_MODE`: `test` or `live`. MBM rejects any response whose `livemode` or publishable key prefix disagrees, and answers `unavailable` instead.

### Authority
- Payment success and countersign eligibility come only from EcoDeMarq's verified webhook state. The return URL, the Stripe.js `onComplete` callback and the page's own state unlock nothing.
- After checkout, MBM polls `summary` and shows `processing` until EcoDeMarq reports `paid`.
- The owner countersigns in the existing flow, which still requires the deposit installment to be `paid`.

## Made by Marq configuration

The full table is in [DEPLOYMENT.md](../DEPLOYMENT.md#environment-variables), and placeholders are in `.env.example`.

- Set all four variables or none. A partial set makes the container exit at startup and name what is missing.
- Payments do not depend on `BACKEND_MODE`. With the backend disabled, the outbound block still refuses everything except the configured EcoDeMarq origin.
- `/readyz` reports `features.payments` as `off`, `test` or `live`, and never shows the secret or the URL.
- Before any deploy, confirm the two real staging origins (Made by Marq staging and EcoDeMarq staging). Set:
  - `PAY_PUBLIC_ORIGIN` here and `BILLING_EMBED_ORIGIN` there to the Made by Marq staging origin;
  - `ECODEMARQ_BILLING_URL` here to the EcoDeMarq staging origin;
  - one new broker secret, on both sides;
  - `PAY_STRIPE_MODE=test`.

## Ops upstream (`PAY_UPSTREAM=ops`)

Issue #14. The same page and the same v1 contract, with the Made by Marq operations app (`server/ops`) as the upstream in place of EcoDeMarq. EcoDeMarq stays the default and is not removed; switching back is one variable.

**Website (this server or the Worker):**
- `PAY_UPSTREAM=ops`
- `OPS_BILLING_URL`: the https origin of the ops app for this environment. The outbound allow-list lets only this origin through.
- `OPS_BROKER_SECRET`: 32+ characters, the same value as the ops app's `OPS_PAY_BROKER_SECRET`.
- `PAY_PUBLIC_ORIGIN` and `PAY_STRIPE_MODE`, as above. `PAY_PUBLIC_ORIGIN` must equal the ops app's `OPS_SITE_ORIGIN`.

**Ops app:**
- `OPS_PAY_BROKER_SECRET`: 32+ characters. Unset means `/api/pay/*` answers a bare 404 to everything.
- `OPS_SITE_ORIGIN`: the website's origin. Pay links are `<OPS_SITE_ORIGIN>/#/pay/<token>`, and the broker's `X-Embed-Origin` must equal it.
- `OPS_STRIPE_PUBLISHABLE_KEY`: `pk_test_…` or `pk_live_…`, matching `OPS_STRIPE_MODE`. It is required, with the secret key, for payments to turn on.
- `OPS_PAY_LINK_TTL_DAYS`: default 30 (1 to 120).

**Endpoints**, both `POST` with body `{ "token": "…" }` and nothing else used:
- `/api/pay/summary` and `/api/pay/session` answer exactly the v1 shapes above.
- Authentication: `Authorization: Bearer <OPS_PAY_BROKER_SECRET>` and `X-Embed-Origin: <OPS_SITE_ORIGIN>`, both compared in constant time. Any mismatch, or no secret configured, gets the same bare `404 {"error":"Not found.","code":"not_found"}`.
- Rate limits: per caller and per token. Over the limit is `429 {"state":"unavailable"}`.
- No browser Origin and no session cookie are involved; these are server-to-server calls.

**Pay links.**
- One per installment. The token is 32 random bytes (base64url, 43 characters), and only its SHA-256 is stored (`ops.pay_links`, migration `0009`).
- Issued by the owner or a manager ("Copy pay link" on the client record's Payments table, `POST /api/installments/:id/pay-link`). The URL is shown once.
- Issuing again rotates: the previous link answers `closed`. `POST /api/installments/:id/pay-link/revoke` revokes without a replacement. Both are audited.
- A signed-in client can also press **Pay securely** in the portal. That issues a fresh link for their own open installment, which rotates any link sent earlier.
- States:
  - unknown token → `not_found`;
  - revoked → `closed`;
  - past `expires_at` → `expired`;
  - payments off, or a test link on a live server (or the reverse) → `unavailable`;
  - agreement not yet signed by the client → `not_signed`;
  - installment `paid` → `paid`;
  - installment `open`, `expired` or `failed` → `payable`;
  - a later installment still `pending` → `unavailable`.

**Checkout Session**, created on demand by `session`:
- It is created for whichever installment the link names, so installments 2 and later get one too. A session is no longer created by a job at signature time.
- The installment row is locked for the call. An open session with more than a minute left is reused, with the same client secret.
- A session that is expired, or about to expire, is expired at Stripe and replaced. The new one uses the idempotency key `checkout:<installment>:<attempt>`.
- A session Stripe reports `complete` before the webhook arrives answers `processing`, never a second session.
- Embedded mode: `ui_mode=embedded_page`, with `return_url=<OPS_SITE_ORIGIN>/#/pay/return?session_id={CHECKOUT_SESSION_ID}`.
- The amount and currency come only from the stored installment.
- Only the signed Stripe webhook (`/api/webhooks/stripe/made-by-marq`) marks an installment paid and opens the next one. The return page and `onComplete` change nothing.

## Rollout and rollback

1. **PR 2 on EcoDeMarq staging.** Run in test mode with `BILLING_EMBED_ORIGIN` set and `BILLING_EMBED_AFTER_SIGNING` off. The hosted flow is unchanged.
2. **This PR on Made by Marq staging,** with the four payment variables set.
3. **Copy-link journey.** Use a synthetic agreement in Stripe sandbox: the owner copies the Made by Marq link from Billing, opens it, pays with a test card, the webhook marks the deposit paid, and countersigning unlocks.
4. **Post-signing journey.** Turn on `BILLING_EMBED_AFTER_SIGNING` on EcoDeMarq staging. Sign a new synthetic agreement and confirm DocuSeal lands on the Made by Marq page.
5. **Production and live mode** need explicit owner approval.

**Rollback:** unset `BILLING_EMBED_AFTER_SIGNING` on EcoDeMarq. DocuSeal goes back to the hosted Stripe redirect. To switch the page off entirely, unset the payment variables here (the page then shows its contact fallback) or `BILLING_EMBED_ORIGIN` there. No data migration is involved on this side.

## Verification (local)

| Check | Result |
| --- | --- |
| `tests/pay.test.ts` (32 tests) | Covers: config all-or-none and validation; only the token is forwarded, with the broker headers; `no-store`, `noindex` and `no-referrer` on responses; every state passes through; extra fields are stripped; a malformed token is answered locally; summary, publishable key, client secret and `livemode` must all match the mode; malformed amounts are rejected; provider and network failures become `unavailable`; the token and client secret are never logged; cross-site requests, wrong methods and unknown paths are refused; 503 when not configured; per-visitor rate limit; the outbound guard lets only the EcoDeMarq origin through; Node server end to end with the backend disabled. |
| Full suite, build, lint | See the PR description. |
| Browser, local, against a fake EcoDeMarq | Every state rendered at 1440 px, with payable and paid also at 390 px (`docs/revamp/pay-*.jpg`). The title is generic and `robots` is `noindex`. The token leaves the address bar. A double click on Pay sends one session request. Stripe.js is blocked in this sandbox, so the page shows `unavailable` as designed. |
| Embedded checkout with Stripe sandbox, webhook confirmation, countersign unlock | **Not verified here.** That needs PR 2 deployed on staging with sandbox keys, and owner authorization. |
