# Owner tasks — Made by Marq operations CRM

This is the running checklist of things **only the owner** can do to get the operations CRM (`server/ops`, `ops-app`) running and keep it running. Claude adds or updates an entry in the same change that introduces an owner dependency. Finished entries stay here with their evidence.

- Code, tests and fixture-backed workflows are built and do not need anything here.
- Everything below involves accounts, secrets, dashboards, approvals or live systems. Claude cannot and must not do these.
- **Secret values never go in this file, the repository, a PR, an issue or a chat.** Put them only in the secret settings of the approved environment (Dokploy application → Environment).
- Variable names below are exact. They are read by `server/ops/config.ts`; the service refuses to start and names the problem when a required one is missing or inconsistent.

Status values: `open` · `decision needed` · `in progress` · `verified` (with evidence and date) · `not needed`.

Environments: `staging` = the authorized staging ops app with `OPS_ENVIRONMENT=staging`; `production` = `OPS_ENVIRONMENT=production`. Each environment has its **own** database, Supabase project or auth settings, storage bucket and provider credentials. Nothing is shared with EcoDeMarq, Mastermind or any other business.

## Open owner decisions

These choices block specific workflows. Everything independent of them is built and tested with fixture providers.

| ID | Decision | Default until decided | Blocks |
|---|---|---|---|
| OT-STRIPE-02 | Payment and countersign sequence | Code enforces the **proposed** sequence: client signs → first installment verified paid (signed Stripe event) → owner countersign → onboarding | Live use of C03 |
| OT-CAL-01 | Scheduling authority: which calendar and organizer, and whether a provider (for example Google Calendar or Cal.com) or the CRM owns slots | Deterministic fixture calendar only. **No real calendar adapter exists yet.** | B03 beyond fixtures, E04 |
| OT-DOCUSEAL-01 (part) | Agreement template and signer roles | Fixture e-signature | C02 beyond fixtures |
| OT-AGENT-01 (part) | Which imported agent roles to activate, model account and spend limits | All SOPs are drafts; all agent capabilities pending | D05 beyond fixtures |
| OT-STAGING-02 | Rollout: pilot scope and go-live | Nothing deployed | E04, any live use |

---

## OT-AUTH-01 — Made by Marq Supabase project and authentication

- [ ] **Status:** open
- **Owner:** Cristopher (owner) · **Environment:** staging, then production · **Checkpoint:** A02, D01

**Action and reason.** Staff and client sign-in uses Supabase Auth (email + password, then a TOTP authenticator; MFA is required before any internal workflow). Use **Made by Marq's own** Supabase project per environment. Do not use the Mastermind project or any EcoDeMarq project.

1. Supabase dashboard → the Made by Marq project for this environment → **Authentication → Sign In / Providers → Email**: enabled. Turn on "Confirm email".
2. **Authentication → Multi-Factor**: enable **TOTP** (app authenticator).
3. **Authentication → URL Configuration**: Site URL = the ops origin (for example `https://ops.madebymarquez.com`). Add the same origin to Redirect URLs. The ops app signs in server-side, so no other redirect URL is needed.
4. Turn off public sign-ups if you only want invited people to create accounts. Invitations are still enforced by the ops app either way: an account without a claimed invitation has no access.
5. **Project Settings → API**: copy the values into the ops app's environment (below).

**Environment variables** (Dokploy → ops application → Environment):

| Variable | Value | Secret? |
|---|---|---|
| `OPS_AUTH_MODE` | `supabase` (fixture mode is refused on staging and production) | no |
| `OPS_SUPABASE_URL` | Project URL, `https://<ref>.supabase.co` | no |
| `OPS_SUPABASE_ANON_KEY` | anon / publishable key | low (public by design), still keep in env |
| `OPS_SUPABASE_JWKS_URL` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (preferred, asymmetric keys) | no |
| `OPS_SUPABASE_JWT_SECRET` | Only if the project still uses the legacy HS256 secret. Set this **or** the JWKS URL. | **yes** |
| `OPS_PUBLIC_ORIGIN` | The ops app's https origin. Must be https on staging/production. | no |
| `OPS_SESSION_IDLE_MINUTES`, `OPS_SESSION_MAX_HOURS`, `OPS_STEP_UP_MINUTES`, `OPS_INVITE_TTL_HOURS` | Optional. Defaults 120, 12, 10, 72. | no |

**Credential placement and privilege.** Only the anon key and the JWT verification material go to the ops app. The ops app never needs the Supabase **service role** key for auth. (Storage uses a separate key: see OT-STORAGE-01.)

**First owner provisioning** (after OT-STAGING-01 migrations):

```sh
node dist-server/ops.js bootstrap-owner made-by-marq "Made by Marq" <owner-email>
```

Run it in the Dokploy ops application's terminal. It prints a single-use claim link (valid 24 hours) to that terminal only; only its hash is stored. Open the link, create the Supabase account, enroll the authenticator, and the owner membership is claimed.

**Prerequisites:** OT-STAGING-01 (database and migrations). **Blocks:** every signed-in workflow on that environment.

**Safe verification.**
1. Sign in as owner, enroll TOTP, see the Overview.
2. Invite a second synthetic staff account (Team → Invite) and a synthetic client contact. Claim both.
3. As staff, open a direct link to a company not assigned to them → "not available to you". As the client, `/` redirects to the portal and the portal shows only their company.
4. As owner, change a role → you are asked for your authenticator code (step-up).

**Expected result:** all four behave as described; Team → Audit shows the denials. **Evidence / date:** _none yet_

---

## OT-STORAGE-01 — Private file storage

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging, production · **Checkpoint:** C04, D03, E01

**Action and reason.** Onboarding uploads and released deliverables are stored as private objects. With `OPS_STORAGE_MODE=fixture` they live in memory and are lost on restart, so production refuses fixture storage.

1. Supabase dashboard (Made by Marq project for this environment) → **Storage → New bucket**: name it, for example, `ops-private`. **Public bucket: off.** No storage policies are needed for browsers; only the server reads and writes.
2. **Project Settings → API → service_role key** → put it in the ops app's environment.

| Variable | Value | Secret? |
|---|---|---|
| `OPS_STORAGE_MODE` | `supabase` | no |
| `OPS_STORAGE_BUCKET` | the bucket name | no |
| `OPS_STORAGE_SERVICE_ROLE_KEY` | service role key of **this** project | **yes — full project privilege; ops server only** |

`OPS_SUPABASE_URL` (OT-AUTH-01) is also used as the storage URL.

**Prerequisites:** OT-AUTH-01 project. **Blocks:** durable onboarding uploads and client file downloads.

**Safe verification.** As a synthetic client, upload a small test file to an onboarding item; restart the ops app; download it from the portal. Confirm in the Supabase dashboard that the object exists and the bucket is private (its public URL returns an error).

**Expected result:** the file survives the restart and is only reachable through the portal. **Evidence / date:** _none yet._ The adapter is tested with a stubbed fetch only (UNVERIFIED against a real bucket).

---

## OT-DOCUSEAL-01 — DocuSeal agreements

- [ ] **Status:** decision needed (template and signer roles)
- **Owner:** owner · **Environment:** staging (sandbox), then production · **Checkpoint:** C02

**Action and reason.** Agreements are created from an owner-approved proposal version and sent through DocuSeal only after a separate owner approval. Use a **Made by Marq** DocuSeal account. Do not use the EcoDeMarq DocuSeal account or its connector.

1. DocuSeal → create or choose the Made by Marq workspace. Create the agreement **template**. Note its numeric template id (entered as the template reference when creating an agreement). The template must have exactly two signer roles named **`Client`** and **`Agency`**: these are the role names the ops app sends (`server/ops/commercial.ts`). **Decision needed:** approve the template text and who signs as `Agency`.
2. DocuSeal → **Settings → API**: create an API key.
3. DocuSeal → **Settings → Webhooks**: add the URL `https://<ops-origin>/api/webhooks/docuseal/made-by-marq`. Events: submission/form completed, declined, expired. Add a **custom header** named `x-mbm-webhook-secret` with a long random value; put the same value in `OPS_DOCUSEAL_WEBHOOK_SECRET`. (The header-based check matches DocuSeal's custom webhook headers; UNVERIFIED against a live account.)
4. For staging, use only synthetic recipients you control (see OT-EMAIL-01).

| Variable | Value | Secret? |
|---|---|---|
| `OPS_DOCUSEAL_API_URL` | `https://api.docuseal.com` (or your self-hosted / EU URL) | no |
| `OPS_DOCUSEAL_API_KEY` | API key | **yes — can send documents** |
| `OPS_DOCUSEAL_WEBHOOK_SECRET` | value of the custom header | **yes** |
| `OPS_DOCUSEAL_ACCOUNT` | a label for this account, for example `mbm-staging` (receipts are deduplicated per account and environment) | no |
| `OPS_PROVIDER_MODE` | `sandbox` on staging | no |

**Callback route:** `POST /api/webhooks/docuseal/made-by-marq` (header `x-mbm-webhook-secret`).

**Prerequisites:** OT-STAGING-01, OT-EMAIL-01 synthetic inbox. **Blocks:** real signing (C02 sandbox evidence, E04).

**Safe verification.** On staging, with a synthetic client: approve a proposal, record acceptance, create the agreement, approve the send. Sign it as the synthetic client. Then, in DocuSeal, **resend** the same webhook.

**Expected result:** the agreement shows `client_signed` on the engagement timeline; the resent webhook is recorded as `ignored_duplicate` and changes nothing. **Evidence / date:** _none yet._

---

## OT-CAL-01 — Calendar and meeting links

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging, production · **Checkpoint:** B03

**Action and reason.** The CRM records appointments (timezone, organizer, status, external id) and supports book, reschedule, cancel and outcome, all against a **deterministic fixture calendar**. No real calendar provider is connected, because the scheduling authority has not been chosen.

**Decision needed:**
1. Which calendar and organizer account is authoritative (for example the owner's Google Workspace calendar, or a Cal.com/Calendly event type).
2. Whether the provider owns availability (CRM sends a booking link and reconciles webhooks) or the CRM owns slots (as the website's `booking_availability` table does today).
3. Whether the public website booking (`/api/booking/*`) moves to the same authority.

After the decision, Claude builds the adapter and adds the exact variables, scopes and callback route here. `OPS_FLAG_CALENDAR` stays off until then.

**Blocks:** real meeting invitations and reconciliation. Calendar-link **email** sends (from the client record) already work through the email outbox with fixture email.

**Safe verification (after build):** synthetic booking, reschedule and cancel on a test calendar appear on the matching engagement timeline. **Evidence / date:** _none yet._

---

## OT-STRIPE-01 — Stripe account, keys and webhook

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging (test mode), production (live, only after OT-STAGING-02) · **Checkpoint:** C03

**Action and reason.** Installments are charged through Stripe Checkout created server-side from the stored billing schedule. Amounts and terms never come from the browser, and a return URL never marks anything paid: only a signed webhook does. Use **Made by Marq's own** Stripe account. Today the website brokers payments to EcoDeMarq billing (`worker/lib/pay.ts`); the CRM does not use that path.

1. Stripe dashboard → confirm the account is Made by Marq's (Settings → Business details). Note the account id (`acct_…`).
2. **Test mode** → Developers → API keys: create a **restricted key** with write access to Checkout Sessions only (read is enough for everything else). Test keys start with `rk_test_` or `sk_test_`; the app refuses a live key in test mode and vice versa.
3. Developers → **Webhooks** → Add endpoint `https://<ops-origin>/api/webhooks/stripe/made-by-marq`. Events: `checkout.session.completed`, `checkout.session.expired`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`. Copy the signing secret.
4. Branding (Settings → Branding): Made by Marq logo and colors for Checkout.

| Variable | Value | Secret? |
|---|---|---|
| `OPS_STRIPE_MODE` | `test` (staging). `live` is refused unless `OPS_PROVIDER_MODE=live`. | no |
| `OPS_STRIPE_SECRET_KEY` | restricted key | **yes — can create charges** |
| `OPS_STRIPE_WEBHOOK_SECRET` | `whsec_…` for this endpoint | **yes** |
| `OPS_STRIPE_ACCOUNT_ID` | `acct_…`; events that name a different account, or the other mode, are rejected | no |
| `OPS_FLAG_PAYMENTS` | `true` only when checkout should be created | no |
| `OPS_SITE_ORIGIN` | `https://madebymarquez.com` (Checkout return pages live on the website) | no |

**Callback route:** `POST /api/webhooks/stripe/made-by-marq` (header `stripe-signature`).

**Prerequisites:** OT-STAGING-01, OT-STRIPE-02. **Blocks:** real payments.

**Safe verification (test mode only).** On staging, take a synthetic engagement to a signed agreement; the worker creates the first installment's Checkout. Pay with Stripe test card `4242 4242 4242 4242`. Then resend the same event from the Stripe dashboard.

**Expected result:** the payment appears in the **Made by Marq test account**; the installment is `paid`; the resent event is `ignored_duplicate`. A `charge.refunded` test shows "needs reconciliation" on the Overview. **Evidence / date:** _none yet._

## OT-STRIPE-02 — Approve the payment and countersign sequence

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** all · **Checkpoint:** C03, C04

**Decision.** The code implements the brief's **proposed** policy: (1) client signs in DocuSeal → (2) the first installment opens and must be verified paid by a signed Stripe event, with the expected amount, currency, account and mode → (3) the owner countersigns (fresh step-up) → (4) the client onboarding checklist and invitation are created once. Countersign before payment is refused and audited. An owner-recorded **manual onboarding** path (with a reason) exists for engagements without a payment gate.

Confirm this order, or say what should differ (for example countersign before payment, or a deposit percentage). Record the decision and date here.

**Blocks:** going live with payments. Fixture flows already prove the proposed order (`tests/ops/lifecycle.test.ts`).

---

## OT-EMAIL-01 — Email sender, synthetic inbox and recipients

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging, production · **Checkpoint:** B02, B04, C04

**Action and reason.** Questionnaire links, calendar links, approved outreach drafts and client invitations are sent by the outbox worker through Resend, only after a human approves the exact payload. With `OPS_PROVIDER_MODE=sandbox` (staging), every recipient must be on an explicit allow-list; the service refuses to start with email on and an empty list.

1. Resend → **Domains**: add and verify the sending domain (DNS records at your DNS provider), for example `mail.madebymarquez.com`. Use a Made by Marq Resend account or API key, separate from the website's key.
2. Resend → **API Keys**: create a key with **Sending access** for that domain only.
3. Create one synthetic inbox you control for staging (for example a `+staging` alias).

| Variable | Value | Secret? |
|---|---|---|
| `OPS_EMAIL_FROM` | for example `Made by Marq <team@mail.madebymarquez.com>` | no |
| `OPS_EMAIL_REPLY_TO` | the address replies should reach | no |
| `OPS_RESEND_API_KEY` | sending-only key | **yes** |
| `OPS_EMAIL_ALLOWED_RECIPIENTS` | comma-separated synthetic addresses (required in sandbox mode). Any other recipient is refused. | no (but it is personal data; keep it in env, not in git) |
| `OPS_FLAG_EMAIL` | `true` to send | no |
| `OPS_FLAG_OUTREACH` | `true` to allow approved outreach drafts to send | no |

**Prerequisites:** OT-STAGING-01. **Blocks:** any real email.

**Safe verification.** On staging, with the synthetic inbox as the contact: send a questionnaire link, a calendar link and a client invitation from the client record.

**Expected result:** all three arrive in the synthetic inbox from the verified sender, and each appears as `sent` (then `provider-confirmed` when the provider acknowledges) on the correct engagement timeline. A send to an address not on the allow-list is refused. **Evidence / date:** _none yet._

---

## OT-AGENT-01 — Agent role review and activation

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging, production · **Checkpoint:** D04, D05

**Action and reason.** `seed-academy` creates six role folders from `moneymarquez/ecodemarq-workspace` (revision `cc5d048`) with dispositions (orchestrator, marketing, seo: adapt; assistant, design, backend: defer) and **draft** SOP candidates. Nothing is active. The exports were never manually reviewed (their tracker says so), so they are candidates only. See `docs/crm/agent-inventory.md`.

1. Team → Academy: read each draft SOP and its provenance. Approve (step-up) only the versions you accept. Overlapping roles (orchestrator vs assistant) need your call.
2. Run the fixture evaluation for each approved version; review the result (pass / fail / needs work).
3. Create an agent identity with a **budget** (minor units), grant only the capabilities you accept, and assign it to specific projects.
4. **Model account and spend:** the agent runner currently uses a **fixture model** only. Decide the model provider account, monthly spend limit and whether any agent may run against real data. Claude then adds the variables here.

| Variable | Value |
|---|---|
| `OPS_FLAG_AGENT_ACTIONS` | `true` only after the steps above. Off = agents can draft nothing. |

**Blocks:** D05 beyond fixtures. **Safe verification:** an approved SOP version runs a fixture assignment that ends in owner review, and Team → Audit shows the approval record. **Evidence / date:** _none yet._

---

## OT-DATA-01 — Import website leads

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging (copy), then production · **Checkpoint:** B01

**Action and reason.** Existing website leads (`public.leads`, `audits`, `bookings`) are brought into the CRM inbox by an **additive import** with a dry-run manifest (counts by stage, rejected rows, duplicates) and an external-id map. The website keeps working unchanged. The import reads `public.leads` from the ops database, so it only finds rows if the ops database is the same Made by Marq Postgres as the website, or a restored copy of it.

1. Decide where the ops database lives (same Made by Marq Supabase Postgres in the `ops` schema, or a separate database with a restored copy of the website tables).
2. As owner: **CRM & outreach → Lead inbox → Import website leads → Dry run**. Review the manifest (rows read, accepted, rejected, already imported, counts by website status).
3. **Apply** (asks for your authenticator code). If it looks wrong, **Roll back this import** (also step-up); only leads from that batch that nobody has worked on are removed. Website statuses map as: new → new; contacted, booked, won → reviewing; lost → disqualified. Audit references (`MBM-XXXXX`) are kept in the lead's snapshot.

**Blocks:** historical leads in the CRM. **Safe verification:** dry-run counts match `select status, count(*) from public.leads group by 1`. **Evidence / date:** _none yet._

---

## OT-STAGING-01 — Staging environment, database and migrations

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging · **Checkpoint:** A01, E03

**Action and reason.** The ops app is a **second Dokploy application** that runs the same Docker image as the website with a different command. See `ops/README.md` for the full procedure.

1. Dokploy → new application from the same image tag. Command: `node --enable-source-maps dist-server/ops.js serve`. Port `3100`. Health check path `/readyz`.
2. Domain: for example `ops-staging.madebymarquez.com` (https).
3. Database: a dedicated Postgres for staging. Put its URL in `OPS_DATABASE_URL` (user with rights on schema `ops` and the `public.ops_schema_migrations` ledger only).
4. **Migration approval:** run `node dist-server/ops.js migrate:status`, review the pending list, then `node dist-server/ops.js migrate`. Migrations are additive (schema `ops`), each has a down file, and they run under an advisory lock.
5. Backups: enable the database provider's daily backups. Do one manual restore drill (procedure in `ops/README.md`).

| Variable | Value | Secret? |
|---|---|---|
| `OPS_ENVIRONMENT` | `staging` | no |
| `OPS_DATABASE_URL` | Postgres URL | **yes** |
| `OPS_PUBLIC_ORIGIN` | `https://ops-staging.…` | no |
| `OPS_PROVIDER_MODE` | `fixture` first; `sandbox` only after the provider tasks above | no |
| `OPS_STORAGE_MODE` | `supabase` (OT-STORAGE-01) | no |
| `OPS_EMBEDDED_WORKER` | `true` to run the outbox worker inside the web process, or run a second app with command `… ops.js worker` | no |
| `APP_VERSION` | image tag or commit; shown by `/readyz` | no |
| `OPS_PORT`, `OPS_HOST`, `OPS_STATIC_DIR` | optional (3100, 0.0.0.0, dist-ops) | no |
| `OPS_QUESTIONNAIRE_LINK_TTL_HOURS` | optional (168) | no |

Never set `OPS_FIXTURE_AUTH_SECRET` on staging or production; fixture auth is refused there.

**Safe verification.** `GET /readyz` returns `ok` with database, static files, migrations (none pending) and the config manifest (no secrets shown). Then `node dist-server/ops.js seed-academy` (drafts only).

**Expected result:** ready, version attributable to the deployed image. **Evidence / date:** _none yet._

## OT-STAGING-02 — Synthetic end-to-end run and rollout decision

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging → production · **Checkpoint:** E04

**Action.** After OT-AUTH-01 … OT-EMAIL-01 are verified on staging with `OPS_PROVIDER_MODE=sandbox`, run one synthetic lead-to-service flow: lead → questionnaire → meeting → proposal → agreement (DocuSeal sandbox) → payment (Stripe test) → countersign → onboarding → scaling project → one real human task assignment and one fixture agent draft → owner approval → delivery release → first service cycle. Record the evidence in the PR.

**Live activation** additionally requires `OPS_ENVIRONMENT=production`, `OPS_PROVIDER_MODE=live` and `OPS_LIVE_APPROVAL_REF` set to a reference for your written approval (for example the PR comment or RUN id). The service refuses live mode without it. Flags (`OPS_FLAG_*`) are switched on one at a time.

**Blocks:** the PR leaving draft (E04), any production use. **Evidence / date:** _none yet._
