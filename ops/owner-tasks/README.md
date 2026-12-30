# Owner tasks — Made by Marq operations CRM

This is the running checklist of things **only the owner** can do to get the operations CRM (`server/ops`, `ops-app`) running and keep it running. Claude adds or updates an entry in the same change that introduces an owner dependency. Finished entries stay here with their evidence.

- Code, tests and fixture-backed workflows are built and do not need anything here.
- Everything below involves accounts, secrets, dashboards, approvals or live systems. Claude cannot and must not do these.
- **Secret values never go in this file, the repository, a PR, an issue or a chat.** Put them only in the secret settings of the approved environment (Dokploy application → Environment).
- Variable names below are exact. They are read by `server/ops/config.ts`; the service refuses to start and names the problem when a required one is missing or inconsistent.

Status values: `open` · `decision needed` · `in progress` · `verified` (with evidence and date) · `not needed`.

Environments: `staging` = the authorized staging ops app with `OPS_ENVIRONMENT=staging`; `production` = `OPS_ENVIRONMENT=production`. Each environment has its **own** database, Supabase project or auth settings, storage bucket and provider credentials. Nothing is shared with EcoDeMarq, Mastermind or any other business.

## Owner dashboard (as of 2026-12-11)

**This file is the one canonical owner-task register** (ADR-10, confirmed by the owner as D-19 on Dec 10). GitHub Issues may mirror an entry where useful, and each mirrored issue links back here. If the two disagree, this file wins and the issue is corrected. The plan tracker (`docs/crm/plan/07-task-tracker.md`) and the coordination workspace (`madebymarq-workspace/open-tasks/`) link here and don't keep their own copy.

| Total | Completed or closed | Remaining | Open (can do now) | Decision needed | Blocked by another task |
|---|---|---|---|---|---|
| 54 | 5 | 49 | 22 | 11 | 16 |

### Blocking a working staging app (do in this order)
1. **OT-STAGING-01**: staging app, database and migrations on Dokploy.
2. **OT-AUTH-01**: Supabase Auth and the owner bootstrap.
3. **OT-STORAGE-01**: private bucket, needed for uploads.

After these three, every fixture workflow can run on staging.

### Blocking the staging journeys
- **Payments journey (#16, OT-PAY-E2E):** OT-STRIPE-01 (sandbox keys) and OT-DOCUSEAL-01 (template and signer roles).
- **Intake journey (#23, OT-FUNNEL-E2E):** OT-CAL-01, OT-WA-01, OT-EMAIL-01 and OT-INTAKE-01, plus DEV-054 (code).

### Blocking production (in addition to everything above)
OT-STAGING-02 (rollout decision), OT-STRIPE-02 (payment order), OT-STRIPE-03 (live payments runbook), OT-LEGAL-01 (counsel: messaging), OT-TAX-01 (CPA), OT-PAY-E2E and OT-FUNNEL-E2E (evidence packs), OT-LOGIN-01 (live domain), OT-ECO-01 (no stray pay links).

### Blocking each integration
| Integration | Owner tasks | Flag that stays off until then |
|---|---|---|
| Sign-in (Supabase Auth) | OT-AUTH-01 | n/a: fixture IdP outside staging |
| Stripe (test, then live) | OT-STRIPE-01 → OT-STRIPE-02 → OT-TAX-01 → OT-STRIPE-03 | `OPS_FLAG_PAYMENTS` |
| DocuSeal | OT-DOCUSEAL-01 | fixture e-signature |
| Google Calendar and Meet | OT-CAL-01 | `OPS_FLAG_CALENDAR` |
| Email | OT-EMAIL-01 | `OPS_FLAG_EMAIL` |
| WhatsApp (Meta Cloud API) | OT-WA-01, OT-LEGAL-01 | `OPS_FLAG_WHATSAPP` |
| Website quiz intake | OT-INTAKE-01 | site `/api/intake` |
| File storage | OT-STORAGE-01 | fixture storage |
| AI agents (Anthropic) | OT-AGENT-01, then OT-AGENT-02 | `OPS_FLAG_AGENT_ACTIONS` |
| AI receptionist (research only) | OT-LEGAL-02, OT-NET-01 (to verify `docs/crm/research/voice-receptionist.md`; every figure is currently unverified) | not built |
| Service and automation catalogs | OT-BRIEF-01 | tables stay empty, nothing is invented |

### Needs you now (no setup required)
- **OT-REVIEW-02:** review the draft PRs #37–#41 (and the new ones as they open). Decisions D-19 and D-24…D-37 were all answered on Dec 10.
- **OT-DESIGN-04**: approve the full shell and new screens (phone, iPad, desktop) from the PR #66 screenshots.
- **OT-DESIGN-03**: open the home preview on your phone and approve it, or list the changes. Nothing else in the CRM is restyled before this.
- **OT-BRIEF-01**: send the three source documents.

### Register index (every owner task)
"Steps" points to the section below, where the exact instructions are.

| ID | Task | Status | Blocks | Steps |
|---|---|---|---|---|
| OT-VOICE-01 | Choose a speech-to-text provider and budget; voice delegation is built (run 2) with a test transcriber | decision needed | live transcription of voice notes (brief §14) | [section](#ot-voice-01--speech-provider-for-voice-delegation) |
| OT-TEAM-01 | After deploying, set each rep's dialing permissions and record each person's compensation plan | open (after OT-DEPLOY-01) | reps' lead searches, Lead Pool and neighborhoods | [section](#ot-team-01--set-each-reps-dialing-permissions) |
| OT-FIN-01 | Accountant review: recognized revenue (installment due date) vs on delivery; "operating profit before tax" definition | decision needed | trusting Profitability figures | [section](#ot-fin-01--accountant-review-of-revenue-recognition) |
| OT-FIN-02 | Billing history: import EcoDeMarq history read-only or start fresh (D-21) | decision needed | historical billing totals | [section](#ot-fin-02--billing-history-import-or-start-fresh) |
| OT-ADS-01 | Approve and connect Meta Ads, Google Ads and an organic analytics source | decision needed | Paid ads / Organic channel dashboards (show "Not available") | [section](#ot-ads-01--connect-ad-and-organic-sources) |
| OT-SEO-01 | Optional: create a Google Cloud key restricted to the PageSpeed Insights API for real SEO audits | decision needed | live page-speed scores in Studio → SEO (fixture until then) | [section](#ot-seo-01--pagespeed-insights-key-for-seo-audits) |
| OT-LIE-06 | Approve NOAA demand data: allow api.weather.gov and set `OPS_LIE_DEMAND=noaa` | decision needed | High-demand lead search overlay | [section](#ot-lie-06--approve-noaa-demand-data) |
| OT-LIE-10 | #76: apply migration 0048 and deploy the lead approvals build; review the pending-approval backlog once | open (PR for #76 must merge) | approvals, queue builder, Quick Wins | [section](#ot-lie-10--apply-migration-0048-and-deploy-lead-approvals) |
| OT-LIE-11 | #79: get a free Do Not Call Registry account, download your area codes, import them in Find leads; re-import every 31 days | open (#79 PR must merge) | calling owner cells safely | [section](#ot-lie-11--do-not-call-registry-and-owner-cell-lookups) |
| OT-LIE-12 | Lead role SOPs: run `seed-academy`, then read and approve (or reject) the Researcher, Verifier and Outreach drafts in Team → Academy | open (after the lead-role-sops PR merges and deploys) | lead agents that plan searches, check leads and draft emails | [section](#ot-lie-12--review-the-lead-role-sops) |
| OT-LIE-07 | #75: allow Overpass hosts and turn on `OPS_FLAG_LIE_OSM_PULL` | decision needed | fresh OpenStreetMap pulls in Find Leads | [section](#ot-lie-07--openstreetmap-pulls) |
| OT-LIE-08 | #75: run the Google Maps scraper worker beside ops, set `OPS_MAPS_SCRAPER_URL`, turn on `OPS_FLAG_LIE_MAPS_PULL` | decision needed (your call on Google's terms) | owner-only Google Maps pulls | [section](#ot-lie-08--google-maps-scraper-worker) |
| OT-LIE-09 | #76: optional browser-audit worker (Lighthouse + screenshot) outside the ops container | decision needed | Lighthouse scores and screenshots on lead cards | [section](#ot-lie-09--browser-audit-worker) |
| OT-DEPLOY-01 | Apply the pending ops migrations on production (fixes "dashboard couldn't load" on `/app/home`), then deploy PR #66 and the run-2 PR staging → production | open (PR #66 merged; run-2 PR pending your review) | the new screens on production | [section](#ot-deploy-01--apply-migrations-and-deploy-the-master-run) |
| OT-PWA-01 | Install the app on your iPhone and iPad and confirm the icon, name and standalone window | open (after OT-DEPLOY-01) | sign-off of the PWA | [section](#ot-pwa-01--install-check-on-iphone-and-ipad) |
| OT-DESIGN-04 | Approve the full shell and new screens (phone, iPad, desktop); supersedes OT-DESIGN-03's "menu only on desktop" point | open | design sign-off | [section](#ot-design-04--approve-the-full-shell-and-new-screens) |
| OT-REVIEW-02 | Review the Dec 10 draft PRs | open (all Dec 10 decisions answered; PR review remains) | merging | [section](#ot-review-02--review-the-december-10-reconciliation-and-authorize-the-first-work) |
| OT-BRIEF-01 | Provide the redesign brief and the two catalogs | open | DEV-130 seed, DEV-160 seed | [section](#ot-brief-01--provide-the-three-source-documents-the-brief-refers-to) |
| OT-DESIGN-03 | Approve the working home dashboard preview (Dec 11 final design) | open (preview link in the section) | DEV-111…DEV-114 rollout | [section](#ot-design-03--approve-the-working-home-dashboard-preview) |
| OT-DESIGN-02 | Approve the DEV-110 visual design | superseded by OT-DESIGN-03 (Dec 11) | none | [section](#ot-design-02--choose-the-navigation-and-new-screen-designs) |
| OT-LEGAL-02 | Counsel: receptionist call recording | open | any voice pilot | [section](#ot-legal-02--counsel-review-ai-receptionist-call-recording) |
| OT-WORKSPACE-02 | Move Made by Marq notes out of EcoDeMarq's workspace? | open | none | [section](#ot-workspace-02--made-by-marq-notes-stored-in-ecodemarqs-workspace) |
| OT-STAGING-01 | Staging app, DB, migrations | open | staging | [section](#ot-staging-01--staging-environment-database-and-migrations) |
| OT-AUTH-01 | Supabase Auth and owner bootstrap | open | staging | [section](#ot-auth-01--made-by-marq-supabase-project-and-authentication) |
| OT-STORAGE-01 | Private storage bucket | open | uploads on staging | [section](#ot-storage-01--private-file-storage) |
| OT-STRIPE-01 | Stripe sandbox keys and webhook | open | payments journey | [section](#ot-stripe-01--stripe-account-keys-and-webhook) |
| OT-STRIPE-02 | Payment and countersign order | decision needed | production | [section](#ot-stripe-02--approve-the-payment-and-countersign-sequence) |
| OT-STRIPE-03 | Live payments readiness | blocked (STRIPE-01, STRIPE-02, STAGING-02) | live payments | [section](#ot-stripe-03--live-payments-readiness-pause-and-daily-reconciliation) |
| OT-DOCUSEAL-01 | DocuSeal template and signer roles | open (D-03 decided) | payments journey | [section](#ot-docuseal-01--docuseal-agreements) |
| OT-CAL-01 | Google Workspace OAuth client | open (D-09 decided) | intake journey | [section](#ot-cal-01--google-calendar-and-meet) |
| OT-EMAIL-01 | Sender domain and synthetic inbox | open | intake journey | [section](#ot-email-01--email-sender-synthetic-inbox-and-recipients) |
| OT-WA-01 | Meta Cloud API, number, webhook | open (D-10 decided) | intake journey | [section](#ot-wa-01--whatsapp-connect-the-meta-cloud-api-staging-first) |
| OT-INTAKE-01 | Connect the website quiz | blocked (STAGING-01) | intake journey | [section](#ot-intake-01--quiz-intake-connect-the-website-to-the-lead-inbox) |
| OT-LOGIN-01 | Partner Login domain | blocked (STAGING-01) | production | [section](#ot-login-01--point-the-websites-partner-login-link-at-the-ops-sign-in-page) |
| OT-DATA-01 | Import legacy website leads | blocked (STAGING-01) | none | [section](#ot-data-01--import-website-leads) |
| OT-AGENT-01 | Agent roles, Anthropic workspace, cap | decision needed (D-13, D-23) | real agent runs | [section](#ot-agent-01--agent-role-review-and-activation) |
| OT-AGENT-02 | Review agent-folder packets | blocked (DEV-072) | agent review | [section](#ot-agent-02--review-the-agent-folder-packets) |
| OT-STAGING-02 | Synthetic end-to-end run and rollout | decision needed (D-20) | production | [section](#ot-staging-02--synthetic-end-to-end-run-and-rollout-decision) |
| OT-PAY-E2E | Staging payment journey (#16) | blocked (STRIPE-01, DOCUSEAL-01) | production | [section](#ot-pay-e2e--staging-test-mode-payment-journey-issue-16) |
| OT-FUNNEL-E2E | Staging intake journey (#23) | blocked (QUAL-01, WA-01, CAL-01) | production | [section](#ot-funnel-e2e--staging-intake-journey-issue-23) |
| OT-LEGAL-01 | Counsel: WhatsApp consent, TCPA/Utah, privacy | open | any real message | [section](#ot-legal-01--counsel-messaging-consent-and-privacy) |
| OT-TAX-01 | CPA: Utah taxability and tax codes | open | live payments | [section](#ot-tax-01--cpa-sales-tax) |
| OT-NET-01 | Allow vendor-doc hosts, or paste pages | open | DEV-002, DEV-162 research | [section](#ot-net-01--let-research-reach-vendor-documentation) |
| OT-WORKSPACE-01 | Review `madebymarq-workspace` PR #1 | open | workspace becomes the hub | [section](#ot-workspace-01--review-the-workspace-governance-pr) |
| OT-ECO-01 | Confirm no real client got an EcoDeMarq pay link | open | production | [section](#ot-eco-01--confirm-no-stray-ecodemarq-pay-links) |
| OT-QUAL-01 | Approve the WhatsApp script wording and templates; keep approve-each mode (D-15) | open (DEV-054 merged in #62) | intake journey | [section](#ot-qual-01--approve-the-whatsapp-qualification-script) |
| OT-FUNNEL-DECIDE | Remaining items in #18 | **done** (#18 closed) | n/a | [section](#ot-funnel-decide--close-out-issue-18) |
| OT-QMOD-01 | Approve the generic question modules (at least the core) | blocked (PR #43 must merge first) | adaptive questionnaires | [section](#ot-qmod-01--approve-the-generic-question-modules) |
| OT-FG-01 | Import the 137 field-guide workflows and approve the first ones | blocked (PRs #44 and #46 must merge and run where you can sign in) | Task Desk workflows usable for runs and proposals | [section](#ot-fg-01--import-and-approve-the-field-guide-workflows) |
| OT-ACAD-01 | Approve the first practice exam and certify the first agent | blocked (PR #47 must merge; decisions D-40, D-41, D-13) | any AI agent execution | [section](#ot-acad-01--approve-the-first-practice-exam-and-certify-an-agent) |
| OT-CONN-01 | Set up one client connector at a time (Google, Meta Ads, Buffer, Cloudflare and others) | blocked (PR #45 must merge; live adapter code not written yet) | real client integrations | [section](#ot-conn-01--set-up-client-connectors-one-at-a-time) |
| OT-BACKUP-01 | Choose backup destination, retention and RPO/RTO; schedule daily backup and quarterly restore drill | blocked (OT-STAGING-01; PR #55 must merge) | production readiness | full steps arrive with PR #55 (`ops/owner-tasks/README.md` § OT-BACKUP-01) |
| OT-LIE-01 | LIE: generate a territory extract on staging and set `LIE_EXTRACT_DIR` | blocked (STAGING-01; LIE PR must merge) | Find Leads on staging | [section](#ot-lie-01--lie-territory-extract-on-staging) |
| OT-LIE-02 | LIE: approve a bounded live web-research pilot (`OPS_FLAG_LIE_WEB_RESEARCH`) | decision needed | live findings | [section](#ot-lie-02--lie-bounded-live-web-research-pilot) |
| OT-LIE-03 | LIE: Census gazetteer import for the territory picker | open (not built) | full city lists beyond UT/FL seed | [section](#ot-lie-03--lie-census-places-and-optional-providers) |
| OT-LIE-04 | LIE: choose a domain-availability provider (or keep "unknown") | decision needed | real domain checks in questionnaires | [section](#ot-lie-03--lie-census-places-and-optional-providers) |
| OT-LIE-05 | LIE: review package v1 (offers, $500 floor, pitches, questions) | open | owner sign-off on scripts and prices | [section](#ot-lie-05--lie-review-the-v1-operating-package) |
| OT-DESIGN-01 | Approve DEV-020 previews | **done** (Dec 10, PR #30) | n/a | n/a |
| OT-REVIEW-01 | Review the Dec 9 plan | **done** (per-issue authorizations) | n/a | n/a |
| OT-GOOGLE-01 | Google choice | **closed** (merged into OT-CAL-01) | n/a | n/a |

## Open owner decisions

These choices block specific workflows. Everything independent of them is built and tested with fixture providers.

| ID | Decision | Default until decided | Blocks |
|---|---|---|---|
| OT-STRIPE-02 | Payment and countersign sequence | Code enforces the **proposed** sequence: client signs → first installment verified paid (signed Stripe event) → owner countersign → onboarding | Live use of C03 |
| OT-CAL-01 | Decided (D-09): Google Calendar + Meet on **Google Workspace**, Internal consent screen (owner, Dec 10). Setup steps remain. | Google adapter built (issue #20); fixture calendar until the Google variables are set and `OPS_FLAG_CALENDAR` is on | Real invites and Meet links |
| OT-REVIEW-02 | December 10 brief: D-25…D-37 in the consolidated table in `docs/crm/plan/10-owner-decisions.md` (D-24 decided: drawer) | DEV-100, DEV-101, DEV-110 and DEV-125 authorized and in draft PRs; the live design is unchanged until the owner approves the Dec 11 home preview (OT-DESIGN-03) | DEV-111 onward |
| OT-DOCUSEAL-01 (part) | Agreement template and signer roles | Fixture e-signature | C02 beyond fixtures |
| OT-AGENT-01 (part) | Which imported agent roles to activate, model account and spend limits | All SOPs are drafts; all agent capabilities pending | D05 beyond fixtures |
| OT-STAGING-02 | Rollout: pilot scope and go-live | Nothing deployed | E04, any live use |

---

## OT-QW-01 — Quick Wins packages: apply migration 0055, then approve the packages

**Action and reason.** The three Quick Wins packages ($500 starter website; $750 website + booking + foundational SEO; $1,000 website + booking + SEO + social profiles) live in the service catalog with their deliverables, exclusions, turnaround, revisions and cost breakdown. That needs migration `0055_catalog_terms` (two added columns on catalog versions; additive only).

1. Take a database backup, then apply `ops/db/migrations/0055_catalog_terms.sql` yourself. Rollback: `0055_catalog_terms.down.sql` (it refuses while an approved package has terms).
2. **Management → Billing & pricing → Services & pricing → Load the Quick Wins packages.** This creates three drafts (step-up asked).
3. Open **Details** on each. The deliverables, exclusions, turnaround and revisions are a first draft written for you: change anything that isn't how you sell it (Propose new price, or edit the draft in the catalog).
4. Set your labor cost: each package has one "Build and launch" cost part marked **Unknown**. Until it has an amount, margins show as incomplete (never as zero).
5. **Send for approval** on each, then approve them in **Overview → approvals**. Only approved packages can go into a proposal.

## OT-AI-01 — Turn on real AI (AI only; payments and email unchanged)

**Action and reason.** Agents, lead research and outreach drafts use real Claude only when you switch it on. The AI-only switch does not make payments, email or any other provider live. In Dokploy, on the ops app, set:

| Variable | Value |
|---|---|
| `OPS_AI_MODE` | `live` |
| `OPS_AGENT_MODEL_PROVIDER` | `anthropic` |
| `OPS_AGENT_MODEL` | `claude-sonnet-5-6` (main model) |
| `OPS_AGENT_MODEL_ROUTINE` | `claude-haiku-5-5` (lead research and drafts; cheapest) |
| `ANTHROPIC_API_KEY` | your key, entered in Dokploy only (never in chat, the repo or a ticket) |

Redeploy. Then, in **Workforce → Agent settings → AI spending**, press **Use $75 a month, $5 a day** (or type your own) and **Save ceilings**. With no ceiling, no paid call is made. Every paid call reserves its worst case first, so calls running together can't pass the ceiling.

**Check.** The AI spending card says "AI is on". Run **Sales → Cold email → Prepare** on a few approved leads: each call card shows `written: ai` with the model, tokens and cost, and the spend line goes up by that cost. Nothing is sent.

**Prices.** The app's prices for `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5` are copied from Anthropic's model table and marked unverified (OT-AGENT-PRICING). Confirm them in the Anthropic console; your console's own spend limit is a second safety net worth setting at the same $75.

## OT-UI-01 — Interface v3: review the new menus, then switch on the first-login tours

**Action and reason.** Step A (PR #120) changes the menus to the v3 layout (owner: Home, Sales, Clients, Management, Workforce; reps: Today, Power Hour, Follow-ups, My pipeline, Training; clients: Overview, My project, Results, Billing, Support) and adds a five-step tour per role. Review the screenshots on the PR and the map in `docs/interface/route-map-v3.md`. After the merge and redeploy, set `OPS_FLAG_TOURS=on` in Dokploy if you want each person to see their tour once at their next sign-in. Without it, the tour only opens from **profile → Take the tour** (or **Guide** in the client portal).

**Check.** Sign in: the tour opens once; finishing or skipping is remembered; **Take the tour** replays it. No migration.

## OT-SPRINT-01 — 90-day sprint: review the Today panel, apply 0056, switch it on

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging first, then production, each after a backup

**Action and reason.** The owner-only sprint panel on Home (docs/sprint-90, slice 1) guides the selling day: one next action from your real callbacks, meetings, client tasks and call lists, cash collected since Start, the Quick Wins and Growth lanes, and close-out. Review the screenshots on the PR and `docs/sprint-90/PROGRESS.md`. After the merge: back up, apply migration 0056 with `npm run ops:migrate` (`npm run ops:status` shows what is pending), then set `OPS_FLAG_SPRINT=on` in Dokploy → the ops app → **Environment**, and redeploy. Nothing starts until you press **Start day 1** on Home. No key, payment or message is involved.

**Check.** Sign in as the owner: Home shows "Your guided sales day" above the usual dashboard; managers and reps do not see it. Press Start: "Day 1 of 90" with today's Denver date. **Rollback:** set `OPS_FLAG_SPRINT` off and redeploy; the panel hides and the rows stay. **Evidence / date:** _none yet._

## OT-SPRINT-02 — Sprint offers: load, review and approve

- [ ] **Status:** open
- **Owner:** owner · **Needs:** migration 0055 applied (OT-QW-01 step 1)

**Action and reason.** The 90-day sprint sells two offers (docs/sprint-90): Booking Boost $300 once, with optional $99 a month care only by the client's separate yes, and the Customer Acquisition System, $2,500 setup and $750 a month. They load as drafts beside the Quick Wins packages, which stay as they are.

1. **Management → Billing & pricing → Services & pricing → Load the sprint offers** (step-up asked).
2. Open **Details** on each SB- item. Change anything that isn't how you sell it. Set the delivery labor cost (shown as Unknown until you do).
3. **Send for approval**, then approve each in **Overview → approvals**. Only approved offers can go into a proposal.

**Check.** Proposal builder lists the approved SB- offers; the Quick Wins packages still show their prices. A paid, countersigned Booking Boost sale gets an 8-step checklist when its project starts. **Recurring billing** for $99 and $750 is not tested and not live: bill those manually until it is. **Rollback:** retire the items in the catalog. **Evidence / date:** _none yet._

## OT-AUTH-01 — Made by Marq Supabase project and authentication

- [ ] **Status:** open
- **Owner:** Cristopher (owner) · **Environment:** staging, then production · **Checkpoint:** A02, D01

**Action and reason.** Staff and client sign-in uses Supabase Auth (email + password, then a TOTP authenticator; MFA is required before any internal workflow). Use **Made by Marq's own** Supabase project per environment. Do not use the Mastermind project or any EcoDeMarq project.

1. Supabase dashboard → the Made by Marq project for this environment → **Authentication → Sign In / Providers → Email**: enabled. Turn on "Confirm email".
2. **Authentication → Multi-Factor**: enable **TOTP** (app authenticator).
3. **Authentication → URL Configuration**: Site URL = the ops origin's sign-in page `https://ops.madebymarquez.com/login` (staging: `https://ops-staging.madebymarquez.com/login`). Add **`https://ops.madebymarquez.com/reset-password`** (staging: `https://ops-staging.madebymarquez.com/reset-password`) to Redirect URLs: the "Forgot your password?" email sends people there.
4. **Leave "Allow new users to sign up" on.** The ops app creates the account through Supabase's sign-up endpoint, but only after it has checked an open invitation link (there is no public self-registration in the app: `/api/auth/signup` refuses any request without one). Turning it off in Supabase would block invited people too. A Supabase account without a claimed invitation has no access to anything in the ops app.
5. **Authentication → Emails → Reset password** template: the default works (it links to the redirect URL above). Send-from address: see OT-EMAIL-01.
6. **Project Settings → API**: copy the values into the ops app's environment (below).

**Environment variables** (Dokploy → ops application → Environment):

| Variable | Value | Secret? |
|---|---|---|
| `OPS_AUTH_MODE` | `supabase` (fixture mode is refused on staging and production) | no |
| `OPS_SUPABASE_URL` | Project URL, `https://<ref>.supabase.co` | no |
| `OPS_SUPABASE_ANON_KEY` | anon / publishable key | low (public by design), still keep in env |
| `OPS_SUPABASE_JWKS_URL` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (preferred, asymmetric keys) | no |
| `OPS_SUPABASE_JWT_SECRET` | Only if the project still uses the legacy HS256 secret. Set this **or** the JWKS URL. | **yes** |
| `OPS_PUBLIC_ORIGIN` | The ops app's https origin. Must be https on staging/production. | no |
| `OPS_SESSION_IDLE_MINUTES`, `OPS_SESSION_MAX_HOURS`, `OPS_STEP_UP_MINUTES`, `OPS_INVITE_TTL_HOURS` | Optional. Defaults 10080 (7-day sliding sign-in window, 1440–43200), 720 (30-day absolute cap, 24–2160), 10, 72. Sessions never end sooner than 24 hours after sign-in while in use (#84). | no |

**Credential placement and privilege.** Only the anon key and the JWT verification material go to the ops app. The ops app never needs the Supabase **service role** key for auth. (Storage uses a separate key: see OT-STORAGE-01.)

**First owner provisioning: username `fluffyzebra`** (after OT-STAGING-01 migrations, so migration 0007 is applied):

No password exists anywhere until you choose it. Nobody else sees it: it goes from your browser to the ops server and straight to Supabase, which stores only a hash.

1. In the Dokploy ops application's **terminal** (not a chat, issue or PR), run:
   ```sh
   node dist-server/ops.js bootstrap-owner made-by-marq "Made by Marq" <owner-email> --username fluffyzebra
   ```
   `<owner-email>` is the private address you want password-reset emails sent to. The command prints a **single-use setup link** (valid 24 hours) to that terminal only. Only a hash of it is stored. Do not paste the link anywhere else; if it leaks, run the command again (that revokes the old link).
2. Open the link **in a private window on your own device**. The page shows the username `fluffyzebra` and a masked email.
3. Type the full email address the invitation was sent to (the page shows it masked), then choose a new password (at least 12 characters; a passphrase is best; it must not contain the username) and type it twice. The link creates **one** account only: once you press "Create account" nobody else can use it, even before you finish. Use your password manager. **Do not reuse a password from anywhere else, and never write it in GitHub, email or chat.**
4. If Supabase asks you to confirm your email, click the link in that email, come back to the same setup link and choose "I already have an account: sign in".
5. Add the account to an authenticator app (scan the QR code or type the setup key) and enter the 6-digit code. The owner membership is claimed and you land on **Overview** (`/app/overview`).
6. From then on, sign in at `https://ops.madebymarquez.com/login` (or the website footer's **Partner Login**) with `fluffyzebra` (or the email), your password, and an authenticator code.

Losing the authenticator: there is no in-app bypass on purpose. Remove the factor in Supabase (Authentication → Users → the user → MFA factors), then sign in and enroll a new one.

**Prerequisites:** OT-STAGING-01 (database and migrations). **Blocks:** every signed-in workflow on that environment.

**Safe verification.**
1. Sign in as owner (`fluffyzebra`), enroll TOTP, land on the Overview at `/app/overview`. Reload: you stay signed in. Sign out: `/app/overview` now sends you to `/login`. A wrong password is refused with "Username, email or password is incorrect."
1a. Use "Forgot your password?" with `fluffyzebra`: the reset email arrives at the owner email, the link opens `/reset-password`, and after saving (with an authenticator code) every other session is signed out.
1b. **Reset needs the authenticator against live Supabase.** On the same reset link, first try saving **without** a code, then with a **wrong** code: both must be refused and your old password must still work. Only a current code succeeds. If instead every reset is refused with "This reset can't be completed without your authenticator", live Supabase does not list factors for recovery links: the app is failing closed as designed. Record that here, and reset the password from the Supabase dashboard (Authentication → Users) until Claude adapts the flow.
1c. Open an already-used setup link: it says "This setup link can't be used." A second sign-up on one link is refused.
2. Invite a second synthetic staff account (Team → Invite) and a synthetic client contact. Claim both.
3. As staff, open a direct link to a company not assigned to them → "not available to you". As the client, `/` redirects to the portal and the portal shows only their company.
4. As owner, change a role → you are asked for your authenticator code (step-up).

**Expected result:** all four behave as described, and the denials are recorded in the audit log. Team → Audit, the screen that lists them, comes with DEV-006 (`docs/crm/plan/06-implementation-briefs.md`). Until that is merged, ask Claude to read the denials from `ops.audit_events` on staging. **Evidence / date:** _none yet_

---

## OT-LOGIN-01 — Point the website's "Partner Login" link at the ops sign-in page

- [ ] **Status:** blocked by OT-STAGING-01 (domain decided)
- **Owner:** owner · **Environment:** staging, then production

**Action and reason.** The public site's footer has a discreet **Partner Login** link on every page. Its target is the ops app's `/login` page, which runs on its own origin, so the site needs that URL at build time. Until it is set, the link opens the site's `#/partner-login` page, which says plainly that partner sign-in is not connected yet.

**Decided: the domain.** The owner decided on Dec 9, 2026 (issue #12) that the ops CRM and Partner Login use **`ops.madebymarquez.com`**, with the z. Staging uses `ops-staging.madebymarquez.com`. Use the same origin for `OPS_PUBLIC_ORIGIN` (OT-AUTH-01) and below. The public website's own domain and contact address are not changed by this decision.

| Where | Variable | Value | Secret? |
|---|---|---|---|
| Cloudflare → Workers & Pages → `made-by-marq` → Settings → Build → **Variables and secrets** (build variable, not runtime) | `VITE_PARTNER_LOGIN_URL` | `https://ops.madebymarquez.com/login` (staging site: `https://ops-staging.madebymarquez.com/login`) | no (it is shown in the page) |
| Docker / Dokploy website build, if used | build arg `VITE_PARTNER_LOGIN_URL` | same | no |

Only an `https://` URL is accepted (or `http://localhost` for local testing); anything else falls back to the "not connected yet" page. Rebuild the site after setting it.

**Safe verification.** On the staging site, at phone and desktop widths: the footer shows **Partner Login**; clicking it opens `https://ops-staging.madebymarquez.com/login` (production: `https://ops.madebymarquez.com/login`) with the "Partner Login" heading. **Evidence / date:** _none yet_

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

- [ ] **Status:** open (D-03 decided; the template and signer-role setup remains)
- **Owner:** owner · **Environment:** staging (sandbox), then production · **Checkpoint:** C02

**Action and reason.** Agreements are created from an owner-approved proposal version and sent through DocuSeal only after a separate owner approval. Use a **Made by Marq** DocuSeal account. Do not use the EcoDeMarq DocuSeal account or its connector.

1. DocuSeal → create or choose the Made by Marq workspace. Create the agreement **template**. Note its numeric template id (entered as the template reference when creating an agreement). The template must have exactly two signer roles named **`Client`** and **`Agency`**: these are the role names the ops app sends (`server/ops/commercial.ts`). **Decision needed:** approve the template text and who signs as `Agency`.
2. DocuSeal → **Settings → API**: create an API key. The app uses it to create submissions and to **read a submission back** before it applies any webhook (DEV-011), so the key needs read access to submissions too.
3. DocuSeal → **Settings → Webhooks**: events submission/form completed, declined, expired. Generate one long random value (40+ characters, letters and digits only) and put it in `OPS_DOCUSEAL_WEBHOOK_SECRET`. Then use **one** of these:
   - **Custom header (preferred):** URL `https://<ops-origin>/api/webhooks/docuseal/made-by-marq`, with a custom header `x-mbm-webhook-secret` set to the value.
   - **If your plan can't add headers:** put the value at the end of the URL instead: `https://<ops-origin>/api/webhooks/docuseal/made-by-marq/<value>`. The app never writes that last segment to its logs.

   Either way, a webhook changes an agreement only after the app re-reads the submission from DocuSeal and DocuSeal confirms the signature or decline. A forged webhook is refused (400) and audited. **UNVERIFIED:** whether DocuSeal also offers a signed (HMAC) webhook on your plan. docuseal.com could not be reached from Claude's session (DEV-002), so the app does not rely on one. If you see a "signing secret" option in the webhook settings, tell Claude so it can be added as a third check.
4. **Redirect after signing (D-03, option C).** Nothing to set up in DocuSeal: each send passes `completed_redirect_url` for the `Client` signer only, pointing at a fresh pay link (`<OPS_SITE_ORIGIN>/#/pay/<token>`). After signing, the client lands on the pay page for payment 1. Until DocuSeal confirms the signature, that page says "please sign first". Sending again (a retry) issues a new link and turns the old one off.
5. For staging, use only synthetic recipients you control (see OT-EMAIL-01).

| Variable | Value | Secret? |
|---|---|---|
| `OPS_DOCUSEAL_API_URL` | `https://api.docuseal.com` (or your self-hosted / EU URL) | no |
| `OPS_DOCUSEAL_API_KEY` | API key | **yes — can send documents** |
| `OPS_DOCUSEAL_WEBHOOK_SECRET` | the webhook secret (custom header value, or the URL's last segment) | **yes** |
| `OPS_DOCUSEAL_PAUSE_SENDS` | optional, default off. `true` stops agreement sends: an approved agreement stays approved and its send job stops (audited). Replay the job from Analytics → Operations → Dead-lettered jobs after resuming. | no |
| `OPS_DOCUSEAL_ACCOUNT` | a label for this account, for example `mbm-staging` (receipts are deduplicated per account and environment) | no |
| `OPS_PROVIDER_MODE` | `sandbox` on staging | no |

**Callback routes:** `POST /api/webhooks/docuseal/made-by-marq` (header `x-mbm-webhook-secret`) or `POST /api/webhooks/docuseal/made-by-marq/<secret>`.

**Prerequisites:** OT-STAGING-01, OT-EMAIL-01 synthetic inbox. **Blocks:** real signing (C02 sandbox evidence, E04).

**Safe verification.** On staging (DocuSeal sandbox, Stripe test mode), with a synthetic client: approve a proposal, record acceptance, create the agreement, approve the send. Sign it as the synthetic client. You should land on the Made by Marq pay page; pay with test card `4242 4242 4242 4242`. Then, in DocuSeal, **resend** the same webhook, and countersign in the app.

**Expected result:** the client record's "Contract and first payment" steps go Awaiting signature → Awaiting payment → Paid → Countersigned; the agreement shows `client_signed`, then `countersigned`; payment 1 is `paid`; the resent webhook is recorded as `ignored_duplicate` and changes nothing. Countersign is refused before the payment. **Evidence / date:** _none yet._

---

## OT-CAL-01 — Google Calendar and Meet

- [ ] **Status:** open (D-09 decided: Google Calendar + Meet on **Google Workspace**, with an Internal consent screen; owner, Dec 10.)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** B03, issue #20 (DEV-052)

**Action and reason.** Each team member connects **their own** Google account from **Team → Your Google Calendar** (OAuth consent, authorization code with PKCE, offline access). The same flow works for Google Workspace and personal Gmail; only the Google Cloud setup below differs. Offered times are checked against that member's busy times just before they're held, and again at booking. A booked call becomes a Google Calendar event with a Meet link, and Google sends the client the invite.

**Google Cloud project (once per environment; use Made by Marq's own project, not EcoDeMarq's or Mastermind's):**
1. **APIs & Services → Library:** enable **Google Calendar API**.
2. **OAuth consent screen:**
   - **Workspace (decided):** User type **Internal**. Only accounts in your Workspace can connect, and no Google verification is needed.
   - **Personal Gmail (not used; kept for reference):** User type **External**, then **Publish app** ("In production"). While an External app is in "Testing", Google expires its refresh tokens after 7 days and members would have to reconnect weekly. Google may ask you to verify the app for the calendar scopes; until then, people see an "unverified app" warning they can click through.
   - Scopes: `openid`, `email`, `https://www.googleapis.com/auth/calendar.events`, `https://www.googleapis.com/auth/calendar.freebusy`. Nothing else is requested.
3. **Credentials → Create OAuth client ID → Web application.** Authorized redirect URI: `https://<ops origin>/api/calendar/google/callback` (staging: `https://ops-staging.madebymarquez.com/api/calendar/google/callback`).
4. Push notifications go to `https://<ops origin>/api/webhooks/google-calendar`. No domain verification is needed for Calendar watch channels; each channel carries its own secret token, which the app checks.

**Ops app variables:**

| Variable | Value | Secret? |
|---|---|---|
| `OPS_GOOGLE_CLIENT_ID` | the OAuth client ID | no |
| `OPS_GOOGLE_CLIENT_SECRET` | the OAuth client secret | **yes** |
| `OPS_GOOGLE_TOKEN_KEY` | `openssl rand -base64 32`. Seals members' refresh tokens at rest. Losing it means everyone reconnects; changing it does too. | **yes** |
| `OPS_FLAG_CALENDAR` | `true` only when booked calls should create real events and Google invites | no |
| `OPS_SCHEDULE_TIMEZONE` | default `America/Denver` | no |
| `OPS_SCHEDULE_HOURS` / `OPS_SCHEDULE_DAYS` | default `09:00-17:00` / `1-5` (Mon–Fri) | no |
| `OPS_SCHEDULE_MEETING_MINUTES` | default `60` (1 hour), 15–120. Each offer can pick 30 minutes to 2 hours on the Meetings panel ("Call length"). | no |
| `OPS_SCHEDULE_BUFFER_MINUTES`, `OPS_SCHEDULE_NOTICE_HOURS`, `OPS_SCHEDULE_HORIZON_DAYS`, `OPS_SCHEDULE_HOLD_HOURS` | defaults 15, 24, 14, 24 | no |
| `OPS_FLAG_REMINDERS` | default **off**. Appointment reminders (FG-065): each booked call gets a reminder 24 h and 2 h before. Off, every due reminder is recorded "Skipped: reminders are off" and nothing is sent. Needs `OPS_FLAG_EMAIL` on as well. | no |
| `OPS_FLAG_REMINDERS_AUTO` | default **off** (D-15). Off, each reminder is drafted from the fixed script and waits for approval on the client record. On, the fixed script is queued without a per-message approval. Refused on staging. Turn it on only after approving reminders in staging and for the first 20 real leads. | no |
| `OPS_SCHEDULE_BUSY_DAY_CALLS` | default `3`. With `OPS_FLAG_CALENDAR` on, a day on which one host has this many calls booked shows a "Busy day" heads-up on Overview, and active owners get one email for that day when `OPS_FLAG_EMAIL` is on. | no |

The client ID, secret and key are all three or none; `OPS_PROVIDER_MODE` must be `sandbox` or `live` for Google to be used. With the Google variables set and `OPS_FLAG_CALENDAR` off, members can connect and times are offered from their real busy times, but booking records the call in the CRM only: no event and no invite.

**Blocks:** real invitations, Meet links and two-way sync. DEV-054 (offering times to leads over WhatsApp) builds on this.

**Safe verification (staging, your own test calendar).**
1. Connect from Team → Your Google Calendar. **Expected:** "Connected as …"; the run manifest shows `google_calendar: configured`.
2. Add a busy event tomorrow morning in Google Calendar. On a synthetic client's Meetings panel, press **Offer two times**. **Expected:** two times on different days, inside working hours, none overlapping your event.
3. With `OPS_FLAG_CALENDAR=true`, use a contact whose email is your own test inbox and press **Book this time**. **Expected:** the event appears in your calendar with a Meet link, the test inbox gets the Google invite, and the Meetings row shows "Join link".
4. Delete the event in Google Calendar. **Expected:** within a minute or so the Meetings row shows cancelled ("Cancelled in Google Calendar"). The daily reconcile catches it if a notification was missed.
5. Disconnect. **Expected:** the app disappears from your Google account's third-party access list.

**Evidence / date:** _none yet._

---

## OT-STRIPE-01 — Stripe account, keys and webhook

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging (test mode), production (live, only after OT-STAGING-02) · **Checkpoint:** C03

**Action and reason.** Installments are charged through Stripe Embedded Checkout. The session is created server-side, on demand, when the client opens their pay link and presses Pay, and the amount comes from the stored billing schedule. Amounts and terms never come from the browser, and a return URL never marks anything paid: only a signed webhook does. Use **Made by Marq's own** Stripe account. The website brokers its pay page to EcoDeMarq billing by default (`worker/lib/pay.ts`). Setting `PAY_UPSTREAM=ops` on the website points it at this app's `/api/pay/*` instead (issue #14, [docs/PAYMENTS.md](../../docs/PAYMENTS.md#ops-upstream-pay_upstreamops)).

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
| `OPS_FLAG_PAYMENTS` | `true` only when checkout should be created. While off, a verified webhook is stored as `rejected` (`payments_disabled`) and answered 200, so Stripe does not keep retrying. | no |
| `OPS_PAYMENTS_PAUSE` | optional, default off. `true` stops new pay links and checkouts; webhooks are still applied (see OT-STRIPE-03). | no |
| `OPS_STRIPE_PUBLISHABLE_KEY` | `pk_test_…` (or `pk_live_…` in live mode); payments stay off without it | no |
| `OPS_SITE_ORIGIN` | `https://madebymarquez.com`. Pay links (`/#/pay/<token>`) and the Checkout return page live on the website. | no |
| `OPS_PAY_BROKER_SECRET` | 32+ random characters; the website's `OPS_BROKER_SECRET` holds the same value | **yes** |
| `OPS_PAY_LINK_TTL_DAYS` | optional, default `30` | no |

On the **website** for the same environment: `PAY_UPSTREAM=ops`, `OPS_BILLING_URL` (this app's origin), `OPS_BROKER_SECRET` (same as `OPS_PAY_BROKER_SECRET`, **secret**), `PAY_PUBLIC_ORIGIN` (equal to `OPS_SITE_ORIGIN`) and `PAY_STRIPE_MODE=test`.

**Callback route:** `POST /api/webhooks/stripe/made-by-marq` (header `stripe-signature`).

**Added by DEV-013 (reconciliation, disputes and partial refunds).**
- Also enable these webhook events on the same endpoint (test, and later live):
  - `charge.dispute.closed`
  - `refund.created`
  - `refund.updated`
  - `refund.failed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
- The restricted key also needs **read** access to Charges and Disputes: reconciliation only lists them and never writes.
- New flag `OPS_FLAG_RECONCILIATION` (not secret, default **off**). Off: reconciliation runs only when you start it (owner, with step-up). On: the worker also queues one read-only reconciliation per day. Outside fixture mode it needs `OPS_FLAG_PAYMENTS`.

**Prerequisites:** OT-STAGING-01, OT-STRIPE-02. **Blocks:** real payments.

**Safe verification (test mode only).** On staging, take a synthetic engagement to a signed agreement. On the client record's Payments table, press **Copy pay link**, open it, and press Pay. Pay with Stripe test card `4242 4242 4242 4242`. Then resend the same event from the Stripe dashboard. Repeat for payment 2 once payment 1 shows paid.

**Expected result:** the payment appears in the **Made by Marq test account**; the installment is `paid`; the resent event is `ignored_duplicate`. A refund of that paid installment from the Stripe Dashboard marks it `refunded`, adds a negative ledger entry and records the receipt as `applied` (`server/ops/commercial.ts`). Only a refund event for an installment that was never paid shows "needs reconciliation". **Evidence / date:** _none yet._

## OT-STRIPE-02 — Approve the payment and countersign sequence

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** all · **Checkpoint:** C03, C04

**Decision.** The code implements the brief's **proposed** policy: (1) client signs in DocuSeal → (2) the first installment opens and must be verified paid by a signed Stripe event, with the expected amount, currency, account and mode → (3) the owner countersigns (fresh step-up) → (4) the client onboarding checklist and invitation are created once. Countersign before payment is refused and audited. An owner-recorded **manual onboarding** path (with a reason) exists for engagements without a payment gate.

Confirm this order, or say what should differ (for example countersign before payment, or a deposit percentage). Record the decision and date here.

**Blocks:** going live with payments. Fixture flows already prove the proposed order (`tests/ops/lifecycle.test.ts`).

## OT-STRIPE-03 — Live payments: readiness, pause and daily reconciliation

- [ ] **Status:** open (only after OT-STRIPE-01, OT-STRIPE-02 and OT-STAGING-02)
- **Owner:** owner · **Environment:** production · **Checkpoint:** C03, E04

**Action and reason.** Real money moves only after this checklist is complete and you have written the approval reference. Claude never turns live payments on, never sets live keys and never sends a real pay link (issue #17, DEV-012).

### 1. Pre-flight (every item, in order, before the first live payment)

1. **Account.** Stripe live account activated for Made by Marq: business details, bank account and statement descriptor (Settings → Business; Settings → Public details). The descriptor should read as Made by Marq so clients recognise the charge.
2. **Production ops app.** A separate production ops app and database (`OPS_ENVIRONMENT=production`), with its own Supabase auth and storage (OT-AUTH-01 and OT-STORAGE-01 on production). Never reuse the staging database.
3. **Live restricted key.** Live mode → Developers → API keys → create a **restricted key** with write access to Checkout Sessions only (as in OT-STRIPE-01, step 2). It starts with `rk_live_`. The app refuses a test key in live mode and the reverse.
4. **Separate live webhook.** Live mode → Developers → Webhooks → a **new** endpoint `https://<production-ops-origin>/api/webhooks/stripe/made-by-marq` with the same events as OT-STRIPE-01, step 3. Its signing secret is different from the test one. Events from test mode are rejected (`mode_mismatch`), and so are events that name another account.
5. **Contract and amounts.** The final DocuSeal contract template is approved (OT-DOCUSEAL-01), and the first real proposal's amounts and payment plan are approved by you in the app.
6. **Environment (production).** `OPS_PROVIDER_MODE=live`, `OPS_STRIPE_MODE=live`, `OPS_STRIPE_SECRET_KEY` (**secret**), `OPS_STRIPE_WEBHOOK_SECRET` (**secret**), `OPS_STRIPE_ACCOUNT_ID`, `OPS_STRIPE_PUBLISHABLE_KEY` (`pk_live_…`), `OPS_PAY_BROKER_SECRET` (**secret**, new for production), and `OPS_LIVE_APPROVAL_REF` set to a reference for your written approval (for example the PR comment or RUN id). The service refuses `OPS_PROVIDER_MODE=live` without `OPS_ENVIRONMENT=production` and the approval reference.
7. **Start paused.** Deploy first with `OPS_FLAG_PAYMENTS=true` **and** `OPS_PAYMENTS_PAUSE=true`.
8. **Check `/readyz`.** `https://<production-ops-origin>/readyz` must show `"banner": "LIVE PAYMENTS: real money · PAUSED: …"`, `payments.mode` `live`, `payments.paused` `true` and `payments.live_approval_ref` `set`. If it says `test`, `fixture` or `off`, stop and fix the variables.
9. **Website.** On the production website: `PAY_UPSTREAM=ops`, `OPS_BILLING_URL` (production ops origin), `OPS_BROKER_SECRET` (same value as `OPS_PAY_BROKER_SECRET`, **secret**), `PAY_PUBLIC_ORIGIN` and `PAY_STRIPE_MODE=live`.
10. **Unpause and take one real payment.** Remove `OPS_PAYMENTS_PAUSE` (or set it to `false`) and redeploy. Pay the first, smallest real installment yourself or with a consenting client. Confirm the installment shows `paid`, the receipt is `applied`, and the amount matches the Stripe Dashboard. Then record the evidence below.

### 2. Pausing payments (incident switch)

Set `OPS_PAYMENTS_PAUSE=true` and redeploy. While paused:

- no pay link can be issued (staff and the portal get "Payments are paused") and the pay page shows "temporarily unavailable, nothing charged" instead of a checkout;
- **Stripe webhooks are still verified and applied**, so a client who already paid is marked paid and the next installment opens. Nothing backs up at Stripe.

Use the pause, **not** `OPS_FLAG_PAYMENTS=false`, to stop payments. With the flag off, webhooks are only stored as `rejected` (`payments_disabled`) and nothing is applied, so a payment made in that window must be reconciled by hand (step 3, last item).

### 3. Daily reconciliation (live)

Once a day while live payments are on, and before any refund or payout question:

1. **Stripe Dashboard → Payments** (yesterday, live mode): every succeeded payment matches exactly one installment marked `paid` in the ops app, with the same amount and currency.
2. **Ops → Analytics → Operations**: "Needs reconciliation" is `0`, and webhooks "unprocessed / rejected (30 days)" did not grow. Open any item and resolve it with a note.
3. **Stripe → Developers → Webhooks → the live endpoint**: no failed deliveries. If some failed, fix the cause, then use **Resend**; a resent event is `ignored_duplicate` when it was already applied.
4. **Refunds and disputes** are made in the Stripe Dashboard only. They arrive by webhook: a full refund marks the installment `refunded`, a partial refund keeps it `paid` with the refunded amount recorded, and a dispute marks it `disputed` (DEV-013). There is no refund button in the app.
5. **Payments made while `OPS_FLAG_PAYMENTS` was off** (receipts with reason `payments_disabled`): ask Claude for a reconciliation fix before turning payments back on. Do not edit installments in the database by hand.

**Expected result:** `/readyz` shows the live banner, one real payment is recorded once, and reconciliation is clean for a week. **Evidence / date:** _none yet._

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
| `OPS_EMAIL_STUDIO_FROM` | optional; sender for project status updates only (issue #63), for example `Made by Marq Studio <studio@madebymarquez.com>`. Unset: updates use `OPS_EMAIL_FROM` and the preview says so. | no |
| `OPS_EMAIL_STUDIO_REPLY_TO` | optional; where replies to project updates go (one address) | no |

**Studio sender (project updates).** `studio@` sends with the same Resend account, the same `OPS_RESEND_API_KEY` and the same verified domain: no new key. Use an address on the domain verified in step 1 (if the domain is `mail.madebymarquez.com`, the studio address must be on it too, or verify `madebymarquez.com` as well). Resend receiving stays off: replies go to `OPS_EMAIL_STUDIO_REPLY_TO`, a normal mailbox you read. Project updates need `OPS_FLAG_EMAIL`; `OPS_FLAG_OUTREACH` does not apply to them. Only the owner can write, preview and send one, from the project page's **Client updates** card; nothing sends on a schedule, on a status change or from an agent. In sandbox mode the allow-list applies to updates too. To verify on staging: set both names, send an update to the synthetic inbox contact, and check the From and Reply-To headers in the inbox match the preview.

**Prerequisites:** OT-STAGING-01. **Blocks:** any real email.

**Safe verification.** On staging, with the synthetic inbox as the contact: draft a questionnaire link and a calendar link from the client record, approve each send, and send a client invitation.

Approving a send needs the deliveries panel from DEV-004 (`docs/crm/plan/06-implementation-briefs.md`). Until that is merged, the approve step is only available through the API.

**Expected result:** all three arrive in the synthetic inbox from the verified sender, and each appears as `sent` on the correct engagement timeline. There is no email-provider webhook yet, so a delivery never moves past `sent` to provider-confirmed. A send to an address not on the allow-list is refused. **Evidence / date:** _none yet._

---

## OT-AGENT-01 — Agent role review and activation

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging, production · **Checkpoint:** D04, D05

**Action and reason.** `seed-academy` creates six role folders from `moneymarquez/ecodemarq-workspace` (revision `cc5d048`) with dispositions (orchestrator, marketing, seo: adapt; assistant, design, backend: defer) and **draft** SOP candidates. Nothing is active. The exports were never manually reviewed (their tracker says so), so they are candidates only. See `docs/crm/agent-inventory.md`.

1. Team → Academy: read each draft SOP and its provenance. Approve (step-up) only the versions you accept. Overlapping roles (orchestrator vs assistant) need your call.
2. Run the fixture evaluation for each approved version; review the result (pass / fail / needs work).
3. Create an agent identity with a **budget** (minor units), grant only the capabilities you accept, and assign it to specific projects.
4. **Model account and spend:** the agent runner currently uses a **fixture model** only. Decide the model provider account, monthly spend limit and whether any agent may run against real data.

Run 2 built the runtime (queued → running → review, cancellation, cost per task, budget caps checked before each run). These variables turn on real model calls; set them only after the decision above:

| Variable | Value |
|---|---|
| `OPS_FLAG_AGENT_LIVE_MODEL` | `true` to call a real model for certified agents |
| `OPS_AGENT_MODEL_PROVIDER`, `OPS_AGENT_MODEL` | provider (`anthropic` or `openai`) and the model name you chose |
| `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` | the key, in Dokploy only; the Anthropic console is https://console.anthropic.com (set a monthly spend limit there too) |
| `OPS_FLAG_AGENT_ACTIONS` | `true` only after the steps above. Off = agents can draft nothing. |

**Blocks:** D05 beyond fixtures. **Safe verification:** an approved SOP version runs a fixture assignment that ends in owner review, and the approval record is in the audit log (Team → Audit once DEV-006 is merged). **Evidence / date:** _none yet._

---

## OT-DATA-01 — Import website leads

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging (copy), then production · **Checkpoint:** B01

**Action and reason.** Existing website leads (`public.leads`, `audits`, `bookings`) are brought into the CRM inbox by an **additive import** with a dry-run manifest (counts by stage, rejected rows, duplicates) and an external-id map. The website keeps working unchanged. The import reads `public.leads` from the ops database, so it only finds rows if the ops database is the same Made by Marq Postgres as the website, or a restored copy of it.

1. Decide where the ops database lives (same Made by Marq Supabase Postgres in the `ops` schema, or a separate database with a restored copy of the website tables).
2. As owner: **Outreach → Lead inbox → Import website leads → Dry run**. Review the manifest (rows read, accepted, rejected, already imported, counts by website status).
3. **Apply** (asks for your authenticator code). If it looks wrong, **Roll back this import** (also step-up); only leads from that batch that nobody has worked on are removed. Website statuses map as: new → new; contacted, booked, won → reviewing; lost → disqualified. Audit references (`MBM-XXXXX`) are kept in the lead's snapshot.

**Blocks:** historical leads in the CRM. **Safe verification:** dry-run counts match `select status, count(*) from public.leads group by 1`. **Evidence / date:** _none yet._

---

## OT-INTAKE-01 — Quiz intake: connect the website to the lead inbox

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** issue #19 (DEV-051)

**Action and reason.** The quiz at `/#/quiz` (D-16 Candidate A) sends finished quizzes through the website's own `/api/intake` to the ops lead inbox (D-17: the site backend brokers only intake and pay). Nothing is sent to the visitor automatically; you follow up. The quiz still shows its result with intake off, but the page then says nothing was saved, so set this up before the home page's "Get my bottleneck" button goes live.

On the **ops app** for the environment:

| Variable | Value | Secret? |
|---|---|---|
| `OPS_INTAKE_BROKER_SECRET` | 32+ random characters, **different** from `OPS_PAY_BROKER_SECRET` | **yes** |
| `OPS_INTAKE_ORG` | the organization slug quiz leads land in, e.g. `made-by-marq` | no |
| `OPS_SITE_ORIGIN` | the website origin (already set for pay links) | no |

On the **website** for the same environment: `INTAKE_OPS_URL` (the ops app's origin), `INTAKE_BROKER_SECRET` (same value as `OPS_INTAKE_BROKER_SECRET`, **secret**) and `INTAKE_PUBLIC_ORIGIN` (equal to `OPS_SITE_ORIGIN`). All three or none; a partial set stops the site from starting.

1. Read the WhatsApp consent sentence in `worker/lib/quiz.ts` (`WHATSAPP_CONSENT_TEXT`, version `wa-consent-v1`). Changing the words needs a new version, so earlier consents keep the words people agreed to. Counsel review (OT-LEGAL-01) gates turning WhatsApp **sending** on (DEV-053), not collecting consent.
2. Set the variables above on staging and redeploy both apps. `/readyz` on the website shows `"intake":"on"`; the ops run manifest shows `intake_broker: configured`.
3. Optional owner alert: with `OPS_FLAG_EMAIL` on, each quiz lead emails the organization's active owners (business name and bottleneck only, no contact details). With it off, the alert is skipped and audited; the lead is in the inbox either way.

**Safe verification (staging).** Take the quiz with a synthetic business and your own test email, tick the WhatsApp box with a test number, and submit twice (double-click). **Expected:** one lead in **Outreach → Lead inbox** with source "Website quiz", a "Quiz: …" line naming the bottleneck, and a "WhatsApp OK" badge; a second run with the same phone and a different email shows as a duplicate of the first. Untick the box on a third run: no new WhatsApp consent. **Evidence / date:** _none yet._

---

## OT-WA-01 — WhatsApp: connect the Meta Cloud API (staging first)

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** issue #21 (DEV-053)

**Action and reason.** The ops app sends and receives WhatsApp messages through the Meta Cloud API directly (D-10, ADR-07). Every message is drafted on a lead's **WhatsApp** panel (Outreach → Lead inbox) and sent only after **you** approve it (D-15). Right before sending, the server checks again: a current WhatsApp consent (newer than any opt-out), the 24-hour window for free-form text (otherwise only a utility template approved by Meta **and** by you), and 8 AM–9 PM recipient time (otherwise the send waits). STOP, UNSUBSCRIBE, PARAR, BAJA and similar replies, and Meta's `user_preferences` "stop", record an opt-out before anything else. **Counsel review (OT-LEGAL-01) gates turning sending on in production, not this setup.** Facts about Meta below are from the plan's research and are **unverified** against the live dashboard (DEV-002).

**In Meta (Business Manager and the developer app):**
1. Business verification, a WhatsApp Business Account and a **new dedicated number** (D-10) that is not on the WhatsApp consumer or Business app. Add a payment method.
2. A system user with a permanent token that has `whatsapp_business_messaging` and `whatsapp_business_management` on that account.
3. Submit the first template as a **utility** template (marketing templates are not delivered to US numbers). Keep the wording identical to what you register in the ops app.
4. Webhook: callback URL `https://<ops origin>/api/webhooks/whatsapp/<organization slug>` (for example `https://ops-staging.madebymarquez.com/api/webhooks/whatsapp/made-by-marq`), the verify token below, and subscribe to the **messages** and **user_preferences** fields.

**On the ops app** for the environment:

| Variable | Value | Secret? |
|---|---|---|
| `OPS_WHATSAPP_TOKEN` | the system user's token | **yes** |
| `OPS_WHATSAPP_APP_SECRET` | the developer app's secret (signs webhooks, `X-Hub-Signature-256`) | **yes** |
| `OPS_WHATSAPP_VERIFY_TOKEN` | 16+ random characters, also typed into Meta's webhook form | **yes** |
| `OPS_WHATSAPP_PHONE_NUMBER_ID` | the number's id (not the phone number) | no |
| `OPS_WHATSAPP_BUSINESS_ACCOUNT_ID` | the WhatsApp Business Account id (template status checks) | no |
| `OPS_WHATSAPP_GRAPH_VERSION` | the Graph API version shown in the dashboard, default `v23.0` | no |
| `OPS_WHATSAPP_ALLOWED_RECIPIENTS` | **sandbox only:** comma-separated test numbers in `+1…` form | no |
| `OPS_FLAG_WHATSAPP` | `true` to let approved messages leave; leave **off** until the checks below pass | no |

With the app secret and verify token set, the webhook works even while `OPS_FLAG_WHATSAPP` is off, so opt-outs and replies are recorded from day one. `OPS_PROVIDER_MODE=sandbox` refuses any number outside `OPS_WHATSAPP_ALLOWED_RECIPIENTS`.

1. Set the variables (flag off) and redeploy. The run manifest shows `whatsapp: meta`. Save the webhook in Meta: it must verify.
2. Outreach → Lead inbox → **WhatsApp templates**: register the template with the same name, language and wording, click **Check status at Meta** until it shows approved, then **Approve wording**.
3. Turn `OPS_FLAG_WHATSAPP` on in staging only.

**Safe verification (staging, your own test phone on the allow-list).** Take the quiz with the test number and tick the WhatsApp box. On that lead's WhatsApp panel: (a) a free-form reply is refused ("only an approved template"); (b) draft the template, approve it, and it arrives; (c) reply from the phone, and the reply shows on the panel and the window shows open; (d) set the lead's time zone to one where it is after 9 PM, approve a template, and it shows "Waits until …" instead of sending; (e) reply STOP: the panel shows the opt-out, the waiting message is blocked, and a new draft is refused. **Evidence / date:** _none yet._

---

## OT-STAGING-01 — Staging environment, database and migrations

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging · **Checkpoint:** A01, E03

**Action and reason.** The ops app is a **second Dokploy application** that runs the same Docker image as the website with a different command. See `ops/README.md` for the full procedure.

1. Dokploy → new application from the same image tag. Command: `node --enable-source-maps dist-server/ops.js serve`. Port `3100`. Health check path `/readyz`.
2. Domain: `ops-staging.madebymarquez.com` (https). Production later uses `ops.madebymarquez.com`.
3. Database: a dedicated Postgres for staging. Put its URL in `OPS_DATABASE_URL` (user with rights on schema `ops` and the `public.ops_schema_migrations` ledger only).
4. **Migration approval:** run `node dist-server/ops.js migrate:status`, review the pending list, then `node dist-server/ops.js migrate`. Migrations are additive (schema `ops`), each has a down file, and they run under an advisory lock.
5. Backups: enable the database provider's daily backups. Off-host backups and the timed restore drill are OT-BACKUP-01.

| Variable | Value | Secret? |
|---|---|---|
| `OPS_ENVIRONMENT` | `staging` | no |
| `OPS_DATABASE_URL` | Postgres URL | **yes** |
| `OPS_PUBLIC_ORIGIN` | `https://ops-staging.madebymarquez.com` | no |
| `OPS_PROVIDER_MODE` | `fixture` first; `sandbox` only after the provider tasks above | no |
| `OPS_STORAGE_MODE` | `supabase` (OT-STORAGE-01) | no |
| `OPS_EMBEDDED_WORKER` | `true` to run the outbox worker inside the web process, or run a second app with command `… ops.js worker` | no |
| `APP_VERSION` | image tag or commit; shown by `/readyz` | no |
| `OPS_PORT`, `OPS_HOST`, `OPS_STATIC_DIR` | optional (3100, 0.0.0.0, dist-ops) | no |
| `OPS_QUESTIONNAIRE_LINK_TTL_HOURS` | optional (168) | no |

Never set `OPS_FIXTURE_AUTH_SECRET` on staging or production; fixture auth is refused there.

**Safe verification.** `GET /readyz` returns `ok` with database, static files, migrations (none pending) and the config manifest (no secrets shown). Then `node dist-server/ops.js seed-academy` (drafts only).

**Expected result:** ready, version attributable to the deployed image. **Evidence / date:** _none yet._

## OT-BACKUP-01 — Off-host ops backups and restore drills

- [ ] **Status:** blocked by OT-STAGING-01
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** E03 · **Field guide:** FG-104, FG-105 (brief N-04)

**Action and reason.** `scripts/ops-backup.sh` makes an encrypted backup of the ops data with a sha-256 manifest. `scripts/ops-restore-drill.sh` restores it into an empty scratch database and proves the counts, ledger sums and migrations match. Both are tested locally. **Nothing runs until you schedule it.** The full procedure, the trade-offs and what's unverified are in [`docs/crm/runbooks/backup-and-restore.md`](../../docs/crm/runbooks/backup-and-restore.md).

1. **Choose the off-host destination:** a different provider or account from the database host, for example a Cloudflare R2 bucket (S3-compatible; **unverified** with these scripts). Create a key that can only write to that bucket, if the provider allows it. Set a lifecycle rule for remote retention.
   Until the upload has run against that bucket, backups are only on the backup host's disk and are **not** off-host.
   Also keep a copy of `OPS_GOOGLE_TOKEN_KEY` in your password manager, apart from the backups: it isn't in the backup, and without it restored Google tokens can't be decrypted.
2. **Choose retention:** days of daily backups to keep locally (`--retention-days`) and remotely (the lifecycle rule).
3. **Set RPO and RTO** (runbook §5). If the RPO must be shorter than a day, choose a point-in-time recovery option from runbook §6 (WAL-G, pgBackRest or a managed provider). That's a separate build.
4. **Create the encryption key on your own device:** `age-keygen -o ops-backup.key`. The public key (`age1…`) goes to the backup job. Store the private key in your password manager and give it only to the drill job. Never paste either in a chat, issue or PR.
5. **Set the variables in Dokploy** (job → Environment), never in chat:

| Variable | Value | Secret? |
|---|---|---|
| `OPS_DATABASE_URL` | the environment's ops database URL (backup job) | **yes** |
| `OPS_BACKUP_DIR` | a persistent volume path in the job container | no |
| `OPS_BACKUP_AGE_RECIPIENT` | the age public key (backup job) | no |
| `OPS_BACKUP_AGE_IDENTITY` or `OPS_BACKUP_AGE_IDENTITY_FILE` | the age private key, or a mounted file holding it (drill job only) | **yes** |
| `OPS_BACKUP_RETENTION_DAYS` | your local retention | no |
| `OPS_BACKUP_S3_BUCKET`, `OPS_BACKUP_S3_ENDPOINT`, `OPS_BACKUP_S3_PREFIX` | the off-host bucket (**unverified**) | no |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | the bucket's write key | **yes** |
| `OPS_RESTORE_DATABASE_URL` | an empty scratch database, created for each drill (drill job only) | **yes** |

6. **Schedule:** a daily backup job (`scripts/ops-backup.sh`) and a quarterly drill job (`scripts/ops-restore-drill.sh`) in Dokploy (runbook §4; Dokploy's scheduling and alerting are **unverified**). Make sure a failed run alerts you.
7. **First drill:** run the drill against a backup downloaded from the off-host bucket, following runbook §7. Record the evidence below (runbook §8).

**Prerequisites:** OT-STAGING-01 (a database to back up). **Blocks:** production use without a tested recovery (E03).

**Safe verification.** The drill prints `"ok": true` and exits 0 against a scratch database restored from the **off-host** copy. Point it at the source database once and confirm it refuses with exit 2.

**Expected result:** daily encrypted backups off-host, a quarterly drill, and a measured RTO and RPO. **Evidence / date:** _none yet._ Record: the drill date, the backup name and `recovery_point`, `total_ms`, the measured RTO (including provisioning and download) and the RPO achieved.

## OT-STAGING-02 — Synthetic end-to-end run and rollout decision

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging → production · **Checkpoint:** E04

**Action.** After OT-AUTH-01 … OT-EMAIL-01 are verified on staging with `OPS_PROVIDER_MODE=sandbox`, run one synthetic lead-to-service flow: lead → questionnaire → meeting → proposal → agreement (DocuSeal sandbox) → payment (Stripe test) → countersign → onboarding → scaling project → one real human task assignment and one fixture agent draft → owner approval → delivery release → first service cycle. Record the evidence in the PR.

**Live activation** additionally requires `OPS_ENVIRONMENT=production`, `OPS_PROVIDER_MODE=live` and `OPS_LIVE_APPROVAL_REF` set to a reference for your written approval (for example the PR comment or RUN id). The service refuses live mode without it. Flags (`OPS_FLAG_*`) are switched on one at a time. For payments, follow OT-STRIPE-03.

**Blocks:** the PR leaving draft (E04), any production use. **Evidence / date:** _none yet._

---

## OT-REVIEW-02 — Review the December 10 reconciliation and authorize the first work

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none (review) · **Checkpoint:** `docs/crm/plan/11-reconciliation-2026-12-10.md`

**Action and reason.** The December 10 master brief adds a Business Scaling Engine (diagnostic, service catalog, automation modules, Scaling Map, Explain and Guided Mode, practice projects, agents and playbooks). The plan reconciles it with what is already built, so nothing is rebuilt and nothing you approved earlier is reversed silently.

1. **Done Dec 10:** you authorized DEV-100, DEV-101, DEV-110 and DEV-125, and decided D-24 (left drawer).
2. Review the draft PRs, but don't merge them until you say so:
   - **#37**: the plan, with the consolidated decision table;
   - **#38**: DEV-100 phone shell fixes;
   - **#39**: DEV-101 empty states and New Project;
   - **#40**: DEV-110 previews;
   - the DEV-125 diagnostic PR, once opened.
3. **Done Dec 10:** D-19 and D-25…D-37 answered (option A, with clarifications on D-26, D-29 and D-37).
4. Say which PRs to merge, and in what order. Recommended: #38, then #39 (keep both PROGRESS entries), then #37, then #40 after you approve the visuals.

**Evidence / date:** _none yet._

---

## OT-BRIEF-01 — Provide the three source documents the brief refers to

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none · **Checkpoint:** DEV-130, DEV-160

**Action and reason.** The December 10 brief cites the **December 10 redesign brief**, the **Complete Business Scaling Task Catalog** and the **Made by Marq AI Automation Catalog**. None of them is in any repository. Without them the catalog tables can be built, but they stay empty: the plan will not invent hundreds of services or prices.

1. Add the three files to `madebymarq-workspace` (for example under `briefs/` and `catalogs/`) in a PR, or paste them into a session.
2. If a file contains client names or prices you do not want in a repository, say so; the importer can read a local file instead.

**Evidence / date:** _none yet._

---

## OT-DEPLOY-01 — Apply migrations and deploy the master run

- [ ] **Status:** open (after you merge PR #66)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** new screens live

**Action and reason.** Production `/app/home` shows "dashboard couldn't load" because the ops migrations were never applied there. The master run (PR #66) adds more migrations. Follow `docs/crm/run/2026-12-11-master/DEPLOY.md` exactly: backup, deploy the image to staging, `node dist-server/ops.js migrate:status`, `migrate`, check `/readyz` returns 200, run the smoke tests, then repeat on production with the same image tag. No provider flag is switched on.

**Run 2 (after you merge its PR):** migrations 0036–0044 and the extra smoke tests are in `docs/crm/run/2026-12-11-run2/DEPLOY.md`. No new required variable. `migrate` applies every pending migration in order, so if run 1 was never applied, one `migrate` covers both.

**Evidence / date:** _none yet._

---

## OT-PWA-01 — Install check on iPhone and iPad

- [ ] **Status:** open (after OT-DEPLOY-01)
- **Owner:** owner · **Environment:** production (or staging) · **Checkpoint:** PWA sign-off

**Action and reason.** Automated tests check the manifest, icons, service-worker headers and the offline page, but only a real device proves installation.
1. iPhone and iPad: open the ops site in Safari → Share → **Add to Home Screen**. Confirm the name "Made by Marq" and the gold mark on black.
2. Open it from the home screen: it opens without the Safari address bar and lands on Overview.
3. Turn on airplane mode and reopen: you see the "You're offline" page, never stale client data.

**Evidence / date:** _none yet._

---

## OT-DESIGN-04 — Approve the full shell and new screens

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging (or the screenshots on PR #66) · **Checkpoint:** design sign-off for the master run

**Action and reason.** The master brief asks for two layouts: a phone workspace and a desktop command center (also used on iPad). Desktop and iPad now have a left sidebar that can be hidden; this replaces OT-DESIGN-03's "navigation only in the menu on desktop" point. Screenshots at phone, iPad and desktop widths are linked from `docs/crm/run/2026-12-11-master/HANDOFF.md`. Reply "approved" or list the changes per screen.

**Evidence / date:** _none yet._

---

## OT-FIN-01 — Accountant review of revenue recognition

- [ ] **Status:** decision needed
- **Owner:** owner + CPA · **Environment:** none · **Checkpoint:** relying on Analytics → Profitability

**Action and reason.** Profitability shows recognized revenue on a billing basis (installment due date) and "operating profit before tax". This is a management figure, not tax accounting. Ask your CPA whether service revenue should be recognized on delivery instead. The definition is versioned in `docs/crm/metric-dictionary.md` (2026-12-11.1), so it can change without losing history.

**Evidence / date:** _none yet._

---

## OT-FIN-02 — Billing history: import or start fresh

- [ ] **Status:** decision needed (D-21)
- **Owner:** owner · **Environment:** production · **Checkpoint:** historical billing totals

**Action and reason.** Billing totals start from the ops ledger only. No EcoDeMarq data was migrated. Choose: import EcoDeMarq billing history as read-only records marked `source = ecodemarq`, or start fresh. Claude builds the import only after you decide.

**Evidence / date:** _none yet._

---

## OT-ADS-01 — Connect ad and organic sources

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging first · **Checkpoint:** Paid ads and Organic channel dashboards

**Action and reason.** Outreach → Paid advertising and Organic show spend, leads, CPL and revenue as "Not available — connect …" because no source is connected. Decide which accounts to connect (Meta Ads, Google Ads, Google Search Console / Analytics). Each needs its own read-only credential added through the environment's secret settings, never in chat. Nothing is connected or spent until you approve.

Run 2 added Studio → Marketing (strategy, campaigns, creatives, calendar). A campaign launch goes to your approval queue; approving records the spend cap only and never launches an ad. Launching needs these connections first.

**Evidence / date:** _none yet._

---

## OT-SEO-01 — PageSpeed Insights key for SEO audits

- [ ] **Status:** decision needed (optional)
- **Owner:** owner · **Environment:** staging first · **Checkpoint:** real page-speed scores in Studio → SEO

**Action and reason.** Studio → SEO runs audits against a test page-speed source until a key is set. The PageSpeed Insights API is a free Google API with a daily quota.
1. In Google Cloud console (https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com) enable the PageSpeed Insights API in a Made by Marq project.
2. Create an API key (APIs & Services → Credentials) and restrict it to the PageSpeed Insights API.
3. In Dokploy → the ops app → Environment set `OPS_PAGESPEED_API_KEY` and `OPS_FLAG_SEO_PAGESPEED=true`, then redeploy. Never paste the key into chat.
4. Studio → SEO → a client site → Run audit: the result names PageSpeed as its source.

**Evidence / date:** _none yet._

---

## OT-LIE-06 — Approve NOAA demand data

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging first · **Checkpoint:** "High demand" lead search overlay

**Action and reason.** The High-demand search method can use public NOAA weather alerts (free, no key) to highlight counties with storm demand. It is off (`OPS_LIE_DEMAND` unset), and tests use a fixture. To turn it on: allow outbound `api.weather.gov` from the ops app, set `OPS_LIE_DEMAND=noaa` in Dokploy → Environment, redeploy, and check Outreach → Find leads → High demand.

**Evidence / date:** _none yet._

---

## OT-LIE-10 — Apply migration 0048 and deploy lead approvals

- [ ] **Status:** open (the #76 PR must merge first)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** Outreach → Call queue shows Approvals and Approved leads

**Action and reason.** Migration `0048_lead_approvals_quick_wins.sql` adds approval states, evidence states, Quick Wins mode, the `gmaps` source kind and the pull log. Existing leads are backfilled as **approved**, so nothing you could dial before disappears. New leads start as **pending approval** and cannot be dialed until someone approves them. Apply it the same way as OT-DEPLOY-01: backup, deploy the image to staging, `node dist-server/ops.js migrate:status`, `migrate`, check `/readyz`, then production with the same image tag (steps in `docs/crm/run/2026-12-13-issue76/README.md`). Rollback: `0048_lead_approvals_quick_wins.down.sql` refuses to run while Quick Wins searches, Google Maps runs or check/Lighthouse/screenshot evidence exist; delete those rows first if you really need to roll back. After deploying, open Call queue → Approvals and work through the first pending leads (Review mode: → approve, ← reject).

**Evidence / date:** _none yet._

---

## OT-LIE-11 — Do Not Call registry and owner-cell lookups

- [ ] **Status:** open (the #79 PR must merge first)
- **Owner:** owner · **Environment:** production after deploy · **Checkpoint:** Find leads → Do Not Call list shows your area codes

**Action and reason.** Owner cell numbers are personal numbers, so they are checked against the National Do Not Call Registry before anyone calls them. Create an organization account on the registry's telemarketer site (free for up to five area codes), download the files for the area codes you call (for example 480, 602, 623, 520), and import them in Outreach → Find leads → Do Not Call list. Large files upload in parts automatically. Matching owner cells are blocked from calling; only you can allow one, with a reason (for example, written permission), and that is audited. The registry expects lists to be refreshed at least every 31 days, so re-import monthly. Business lines are shown with the flag but not blocked; confirm with your advisor how the rules apply to your calls.

**Owner-cell lookups.** "Find owner phone" opens TruePeopleSearch in a new tab, already searched for the owner's name and town. Its terms forbid automated access, so the app never fetches or scrapes it: a person reads the results and pastes a number into Owner cell. Pasted numbers start as unconfirmed and record who added them; "Reached owner" confirms a number, "Wrong person" and "Disconnected" hide it from calling.

**Evidence / date:** _none yet._

---

## OT-LIE-12 — Review the lead role SOPs

- [ ] **Status:** open (after the lead-role-sops PR merges and deploys)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** Team → Academy shows three new draft SOPs

**Action and reason.** Three role folders were added for the lead flow: **Lead Researcher** (plans the next search, tier 1 trades first), **Lead Verifier** (checks one lead against its saved evidence before approval) and **Lead Outreach** (drafts a first email and up to two follow-ups for one lead). Each has one **draft** SOP. Nothing is live, and agents only draft. The plain-words version, with the email structure and templates, is [`docs/crm/lead-sops.md`](../../docs/crm/lead-sops.md).

1. After deploying, run `node dist-server/ops.js seed-academy` once. It adds the three folders and drafts and leaves everything else alone.
2. In Team → Academy, read each draft and its provenance. Approve only the versions you accept (step-up), or edit and save a new version first.
3. Activation then follows OT-AGENT-01: model account and spend limits, a passing human-accepted evaluation, a verified practical, and your approval of each capability.

**Not unlocked by this task.** Approving the Outreach SOP lets an agent **draft** emails. It does not send one. Real email to leads still needs OT-LEGAL-01 (counsel on messaging), OT-EMAIL-01 (sender domain) and a lead email channel with an approval queue, a daily cap and opt-out handling, which is not built yet.

**Evidence / date:** _none yet._

---

## OT-LIE-07 — OpenStreetMap pulls

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging first · **Checkpoint:** Find leads → Sources → Pull fresh leads → OpenStreetMap

**Action and reason.** Owners and managers can pull a bounded OpenStreetMap extract (state, city or N-mile radius; up to 10 industries) straight into the extract folder. It is free and needs no key, but it sends requests to public Overpass servers, so it is off. To turn it on: allow outbound `overpass-api.de` and `overpass.kumi.systems` (or set `OPS_OVERPASS_URLS` to a comma-separated list of HTTPS mirrors you prefer), set `OPS_FLAG_LIE_OSM_PULL=on`, redeploy. Optional: `OPS_LIE_PULL_COOLDOWN_MINUTES` (default 10) between pulls per org. With the switch on, **lead autopilot also pulls by itself** when a search has used up every loaded extract for its state: its radius (up to 50 miles), else its one city, else the state, for its industries. Limits: `OPS_LIE_AUTOPULL_MIN_DAYS` (default 7) days between automatic pulls for one search, `OPS_LIE_AUTOPULL_MAX_PER_DAY` (default 5; 0 turns automatic pulls off) per organization a day. Known businesses come back as duplicates, never new leads; a failed pull shows on the search's autopilot line and is tried again the next day. Data is © OpenStreetMap contributors (ODbL); the attribution is saved with each record.

**Evidence / date:** _none yet._

---

## OT-LIE-08 — Google Maps scraper worker

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** the VPS, beside ops · **Checkpoint:** Find leads → Sources → Pull fresh leads → Google Maps (owner only)

**Action and reason.** Google Maps pulls go through a separate, self-hosted scraper container (the open-source `gosom/google-maps-scraper` in web/REST mode), never through the ops container. Automated collection from Google Maps may conflict with Google's terms; that is your decision, which is why it is owner-only and off. To turn it on: run the worker as its own Dokploy service with a memory limit (it uses a headless browser; on the 4 GB VPS keep one job at a time), keep it on the internal network, set `OPS_MAPS_SCRAPER_URL` to its internal URL and, if you put a token in front of it, `OPS_MAPS_SCRAPER_TOKEN` (enter it in Dokploy → Environment, never in chat or the repo). Then set `OPS_FLAG_LIE_MAPS_PULL=on` and redeploy. Ops creates one job, checks it every minute for up to 45 minutes, downloads the CSV and writes an extract file. Ratings and review counts are stored as listed, never as reviews.

**Evidence / date:** _none yet._

---

## OT-LIE-09 — Browser-audit worker

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** the VPS, as its own service · **Checkpoint:** lead cards show Lighthouse scores and a screenshot

**Action and reason.** Lighthouse and screenshots need Chromium, which is not installed in the ops container on purpose. If you want them, run a separate worker that accepts `POST /audit {"url": …}` and returns `{scores: {performance, accessibility, best_practices, seo} (0–1), screenshot_url (https), viewport, seconds}`. Set `OPS_BROWSER_AUDIT_URL` (and `OPS_BROWSER_AUDIT_TOKEN` if it needs one, entered in Dokploy), set `OPS_FLAG_LIE_BROWSER_AUDIT=on`, and give each search run a `browser_seconds` budget (the default is 0, so nothing runs until you raise it). Without the worker, lead cards say the check is unavailable rather than guessing.

**Evidence / date:** _none yet._

---

## OT-TEAM-01 — Set each rep's dialing permissions

- [ ] **Status:** open (after OT-DEPLOY-01)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** reps can work their full calling workflow

**Action and reason.** The server now enforces dialing permissions on every lead route. A rep with no saved policy gets the basic preset: their assigned leads only, with no lead searches, shared pool, neighborhoods or questionnaire sends. For each rep, open Team → People → the rep → Permissions and turn on the switches they need. Also set their territories, industries and daily goal. Saving asks for your authenticator code, and every change is versioned and audited.

**Compensation (run 2).** Team → People → the person → Compensation: record each person's actual plan (base, commission rates, referral terms). Until you do, their "My compensation" page says "No plan recorded in the app". Commissions are calculated and shown in the app; paying them stays outside it.

Two commission rules to confirm or change (built as described, `docs/crm/run/2026-12-11-run2/ws-m.md`): (1) commission stays earned while a dispute is open and is reversed only if the dispute is lost; (2) a flat referral bounty is reversed, pro rata, when the first payment is refunded or charged back.

**Evidence / date:** _none yet._

---

## OT-VOICE-01 — Speech provider for voice delegation

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** none · **Checkpoint:** voice delegation (speak → Orchestrator structures it → you review → delegate)

**Action and reason.** Run 2 built voice delegation in the AI workspace: recording permission per person, consent, audio retention, the Orchestrator's structured draft, your review and the delegated tasks. Tests use a test transcriber, so nothing is sent anywhere. Live transcription needs a paid speech-to-text API, an account and a monthly cap. No provider was chosen or contacted.

1. Pick one of the supported providers (Deepgram, OpenAI or AssemblyAI) and check its current per-minute price on its own pricing page, or say "not now".
2. Ask counsel to read the consent text shown before recording (with OT-LEGAL-02).
3. In Dokploy → the ops app → Environment, set `OPS_VOICE_TRANSCRIPTION_PROVIDER` (`deepgram`, `openai` or `assemblyai`) and the matching key (`OPS_DEEPGRAM_API_KEY`, `OPS_OPENAI_API_KEY` or `OPS_ASSEMBLYAI_API_KEY`), then `OPS_FLAG_VOICE_TRANSCRIPTION=true`. Live calls also need `OPS_PROVIDER_MODE=live`. Never paste the key into chat.
4. In the app: Settings → voice recording on, then grant recording to each person who should use it.

**Safe verification:** record a ten-second note on staging and check that the draft appears for your review and nothing is delegated until you approve it.

**Evidence / date:** _none yet._

---

## OT-DESIGN-03 — Approve the working home dashboard preview

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none (synthetic preview) · **Checkpoint:** rolling the design out to the rest of the CRM (DEV-111…DEV-114)

**Action and reason.** You asked to approve the actual working dashboard before the design is applied anywhere else.
1. On your phone, open the private preview at https://claude.ai/artifact/XFfnZ9YvWAhHYkZQNcs9UW (only you can see it). It runs the real screen with synthetic data. Tap the menu, the bot, the profile (Settings changes the daily call goal) and a workforce row.
2. Compare it with your two screenshots. Side-by-side and overlay images are in `docs/crm/design-system/home-screens/` on the draft PR.
3. Reply "approved", or list the changes. Also confirm two reconciliation points:
   - Navigation is only in the menu on desktop too. This replaces the pinned desktop sidebar of D-25.
   - The workforce and activity panels have equal widths, so long agent names wrap.

**Evidence / date:** _none yet._

---

## OT-DESIGN-02 — Choose the navigation and new screen designs

- [x] **Status:** superseded on 2026-12-11 by OT-DESIGN-03: the owner sent the final approved design (two phone screenshots), which replaces the DEV-110 visuals.
- **Owner:** owner · **Environment:** none · **Checkpoint:** DEV-111, DEV-112

**Action and reason.** You approved the left drawer (D-24, Dec 10) and asked to approve the actual visuals before the redesign is built.
1. Open the private preview page at https://claude.ai/artifact/QXi6Zgs3QctxsfehubLGv1 (only you can see it). You can also use PR #40 → Files → `docs/crm/design-previews/dev110/screenshots/`, or open `dev110/index.html` from the branch `claude/dev-110-design-previews` in a browser.
2. Use the toolbar to switch views and widths, and to compare **drawer everywhere**, **pinned sidebar on desktop** (D-25) and the current bar.
3. Reply with "approved", or with the changes you want. (D-25, D-31 and D-34 were answered on Dec 10: pinned sidebar on desktop, Academy under Agents, Onboarding in the drawer.)

**Evidence / date:** _none yet._

---

## OT-LEGAL-02 — Counsel review: AI receptionist call recording

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none · **Checkpoint:** DEV-162 (before any voice pilot)

**Action and reason.** An AI receptionist that records or transcribes calls needs a disclosure, and some states require every party's consent. Ask counsel for the disclosure wording and the states where recording must stay off. Nothing is built against a real voice provider before this.

**Evidence / date:** _none yet._

---

## OT-WORKSPACE-02 — Made by Marq notes stored in EcoDeMarq's workspace

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none · **Checkpoint:** after OT-WORKSPACE-01

**Action and reason.** `ecodemarq-workspace` has a `knowledge/madebymarq/` folder (current state, decisions, roadmap). Made by Marq's records belong in its own workspace. Decide whether to re-verify and move them; nothing is copied without your approval.

**Evidence / date:** _none yet._

---

## OT-AGENT-02 — Review the agent-folder packets

- [ ] **Status:** blocked (by DEV-072, which builds the review packets)
- **Owner:** owner · **Environment:** none · **Checkpoint:** DEV-150

**Action and reason.** Each imported agent folder becomes a review packet: its role, SOP, tools and risks. When DEV-072 produces them, read each one and reply per folder with "keep as draft", "send to review" or "retire". Nothing is activated by this step.

**Evidence / date:** _none yet._

---

## OT-PAY-E2E — Staging test-mode payment journey (issue #16)

- [ ] **Status:** blocked (by OT-STRIPE-01 and OT-DOCUSEAL-01)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** C02–C04

**Action and reason.** This proves contract to cash on staging with test money. Do it only after the two blockers are done.
1. Follow the checklist in issue #16, using a synthetic client and a Stripe test card.
2. Record the evidence the issue asks for (screenshots with dates, the webhook outcome, countersign, onboarding start) in a comment on #16.
3. Reply "pay journey passed" or describe what failed.

**Evidence / date:** _none yet._

---

## OT-FUNNEL-E2E — Staging intake journey (issue #23)

- [ ] **Status:** blocked (by OT-QUAL-01, OT-WA-01 and OT-CAL-01)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** B01–B04

**Action and reason.** This proves quiz → lead → message → meeting on staging with synthetic people only.
1. Follow the checklist in issue #23.
2. Post the evidence pack and your go or no-go on #23.

**Evidence / date:** _none yet._

---

## OT-LEGAL-01 — Counsel: messaging consent and privacy

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none · **Checkpoint:** before any real WhatsApp, SMS or email outreach

**Action and reason.** Real outreach needs reviewed consent wording, TCPA and Utah rules, and a privacy policy.
1. Send counsel the current consent text (on the website quiz and in `docs/crm/` from DEV-051), the WhatsApp template list, and the privacy policy page.
2. Record the written advice, or a link to it, here. Don't paste privileged text into a public place.

**Evidence / date:** _none yet._

---

## OT-TAX-01 — CPA: sales tax

- [ ] **Status:** open
- **Owner:** owner · **Environment:** none · **Checkpoint:** before live payments (OT-STRIPE-03)

**Action and reason.** Ask your CPA whether Made by Marq's services are taxable in Utah (and anywhere else you sell), which registrations you need, and which Stripe Tax codes apply. Record the answer here. No code changes are needed until it is known.

**Evidence / date:** _none yet._

---

## OT-NET-01 — Let research reach vendor documentation

- [ ] **Status:** open
- **Owner:** owner · **Environment:** Claude cloud environment settings · **Checkpoint:** DEV-002, DEV-162

**Action and reason.** This session's network blocks most vendor sites, so prices and features can't be verified and stay marked "unverified". Pick one:
- A. In the Claude Code environment settings, allow the specific vendor documentation hosts a session asks for.
- B. Paste the vendor pages into a session.

**Evidence / date:** _none yet._

---

## OT-WORKSPACE-01 — Review the workspace governance PR

- [ ] **Status:** open
- **Owner:** owner · **Environment:** GitHub · **Checkpoint:** `madebymarq-workspace` becomes the coordination hub

**Action and reason.** `madebymarq-workspace` PR #1 (your branch `setup/mbm-001-workspace-governance`) adds the session SOP, Progress and Open Tasks folders. A follow-up PR stacked on it fills in the current status.
1. Review PR #1 and merge it when you're happy.
2. Then review the stacked PR (its base is your branch) and merge it after #1.

**Evidence / date:** _none yet._

---

## OT-ECO-01 — Confirm no stray EcoDeMarq pay links

- [ ] **Status:** open
- **Owner:** owner · **Environment:** EcoDeMarq Stripe dashboard (read-only check) · **Checkpoint:** before production (D-21)

**Action and reason.** Payments for Made by Marq must run only through Made by Marq's own Stripe account.
1. In EcoDeMarq's Stripe dashboard, check Payment Links and Checkout Sessions for any Made by Marq client.
2. Reply "none found", or list what you found here without amounts or personal data.

**Evidence / date:** _none yet._

---

## OT-QUAL-01 — Approve the WhatsApp qualification script

- [ ] **Status:** open (DEV-054 merged in PR #62)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** OT-FUNNEL-E2E

**Action and reason.** The script that qualifies quiz leads on WhatsApp sends fixed wording. You approve that wording, the two templates it starts with, and how its messages are released.
1. Read the script in **Outreach → Leads → WhatsApp qualification script**. The same text is in `server/ops/qualification.ts` (`SCRIPT` and `COPY`): an invitation, three choice questions, the two-time offer and the close message. Reply on #22 with "approved" or your edits.
2. Register two **utility** templates at Meta and in **WhatsApp templates**, then approve their wording:
   - an invitation with one value, the first name (for example: "Hi {{1}}, thanks for taking the quiz. Can we ask 3 quick questions here to set up a call? Reply YES to start, or STOP to opt out.");
   - a nudge with no values (for example: "Just checking in about your quiz. Reply here whenever you are ready, or STOP to opt out.").
3. In the script settings, enter the two template names, keep **I approve each message** (D-15), and tick **Start automatically** only when you are ready for staging tests.
4. On staging only, and only for the intake journey: turn on `OPS_FLAG_WHATSAPP` (and `OPS_FLAG_CALENDAR` and `OPS_FLAG_EMAIL` for the Meet event and the handoff email) yourself, in the staging environment's settings. Nothing in the code turns them on.
5. Automatic mode stays unavailable on staging. On production it opens only after 20 real leads have been handed off with every message approved (D-15).

**Evidence / date:** _none yet._

---

## OT-FUNNEL-DECIDE — Close out issue #18

- [x] **Status:** done
- **Owner:** owner · **Environment:** GitHub · **Checkpoint:** none

**Action and reason.** Most of #18 is decided (D-09, D-10, D-15, D-16, D-17). Read the remaining unchecked items on issue #18, answer them in a comment, and close the issue.

**Evidence / date:** issue #18 is closed (checked Dec 11).

---

## OT-QMOD-01 — Approve the generic question modules

- [ ] **Status:** blocked (until PR #41 and PR #43 are merged and running somewhere you can sign in, either staging or locally)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** DEV-126

**Action and reason.** Adaptive questionnaires use only question modules that you have approved. The system ships 15 generic modules as **drafts**: the universal core, six situations and eight business models. They contain no prices and no client names. Until at least the core is approved, starting a questionnaire returns "modules not approved". Nothing else is affected.
1. Sign in as the owner and open **Question modules** (in the client record's Diagnostic area, or the modules list).
2. Read the **core** module and press **Submit for approval**. Then open **Overview → Approvals** and approve it (this needs step-up).
3. Repeat for any situation or business-model modules you want active. Unapproved ones are simply left out.

**Unlocks:** adaptive questionnaires and prefilling a diagnostic from answers. **Verify:** start a questionnaire on a synthetic client; it shows the core questions.

**Evidence / date:** _none yet._

---
## OT-FG-01 — Import and approve the field-guide workflows

- [ ] **Status:** blocked (until PRs #44 and #46 are merged and running on staging or locally)
- **Owner:** owner · **Environment:** staging first · **Checkpoint:** Task Desk

**Action and reason.** The 137 workflows from the automation field guide become catalog items, but only as **drafts**. A draft can't be run by anyone else, offered in a proposal, or given to an agent. Prices, costs and times are blank, and every provider is marked unverified. Nothing is invented.
1. Sign in as the owner and open **Delivery → Task Desk**.
2. Press **Import field guide** and read the dry-run summary: it should say 137 rows, 88 client services and 49 internal builds, with nothing written yet.
3. Press **Apply**. Running it again changes nothing.
4. Open the workflows you want first. Fill in or correct the steps, prices and times, then press **Submit for approval** and approve in **Overview → Approvals** (this needs step-up).

**Unlocks:** delegated and agent runs of those workflows, and offering them in proposals. You can do any workflow yourself ("Do it myself") as soon as it's imported. **Verify:** start a run on a synthetic client; a task appears on the project and asks for completion evidence.

**Evidence / date:** _none yet._

---
## OT-ACAD-01 — Approve the first practice exam and certify an agent

- [ ] **Status:** blocked (until PR #47 is merged; decide D-40, D-41 and D-13 first)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** Academy

**Action and reason.** An AI agent can act only after it has shown it can do the job: a passed practice run in a practice client, checked by a person, plus your approval. Certification expires (12 months by default).
1. Open **Team → Agents → Practicals**, read the exam and approve it (this needs step-up).
2. Press **Start attempt** for the agent and let it run in the practice client.
3. Check the evidence against each pass criterion and record your verdicts.
4. Open **Readiness**: when every item is ticked, approve the capability in **Overview → Approvals**.

**Unlocks:** execution grants for that agent and capability. **Verify:** Readiness shows "certified" with an expiry date.

**Evidence / date:** _none yet._

---
## OT-CONN-01 — Set up client connectors one at a time

- [ ] **Status:** blocked (until PR #45 is merged; each provider also needs its live adapter written and staging-verified)
- **Owner:** owner · **Environment:** staging, then production · **Checkpoint:** per connector

**Action and reason.** One connector serves every client: you set up the developer account once, and each client grants access to their own account. Everything runs on test data until you do this. Credential **names** are listed in `docs/crm/integrations/connector-framework.md`. Put the values in Dokploy's environment settings, **never in chat**.
1. Pick a provider (Google comes first, because Search Console, GA4 and Business Profile share one setup).
2. Create the developer or app account the doc names. Note any cost before you create it, and don't create a paid account without deciding to.
3. Put the credentials into staging, then turn on that connector's `OPS_FLAG_CONNECTOR_<KEY>` flag on staging only.
4. Run **Check connection** on a synthetic installation.

**Unlocks:** real reads for that provider. Spend and publishing still need a budgeted execution grant and approval. **Verify:** the check passes on staging and no value appears in any log or response.

**Evidence / date:** _none yet._

## OT-LIE-01 — LIE territory extract on staging

- [ ] **Status:** blocked (OT-STAGING-01; the LIE PR must merge)
- **Owner:** owner · **Environment:** staging · **Checkpoint:** Find Leads lists the extract

**Action and reason.** Find Leads reads Overture Places extracts from a directory on the server. Nothing is fetched from Overture at request time. The extract is free: anonymous public S3, no key needed.
1. On a machine with Python and `pip install pyarrow`, run `python scripts/lie/overture_extract.py --release <latest release> --bbox <west,south,east,north> --region "<name>" --out <file>.ndjson`.
   - Salt Lake County used `-112.26,40.41,-111.55,40.92`: 77,173 places scanned, 12,857 kept, about 2 seconds.
2. Copy the file into a persistent volume on the staging app and set `LIE_EXTRACT_DIR` to that directory. The default is `ops/lie-data` inside the app.
3. Open Outreach → Find Leads and confirm the extract shows its release and attribution.

**Unlocks:** discovery runs on staging. **Verify:** a 50-lead pilot run completes or reports a shortfall with its reason. **Evidence / date:** _none yet._

## OT-LIE-02 — LIE bounded live web-research pilot

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging · **Checkpoint:** pilot report

**Action and reason.** Website checks are off by default (`OPS_FLAG_LIE_WEB_RESEARCH` unset). While they are off, runs screen candidates but record no findings, so no lead qualifies automatically.
- The fetcher was tested only with fixtures, because the build environment cannot reach business websites.
- Its rules: GET requests only, robots.txt honoured, one request at a time per domain, public hosts only, never submits a form.

To run the pilot:
1. Set `OPS_FLAG_LIE_WEB_RESEARCH=1` on staging only.
2. Start a 50-lead run with the default ceilings: 900 pages, 3 per business.
3. Hand-check 10 qualified leads against their live sites. Record false findings, and check that outages show as *retry*, not as problems.
4. Decide whether to keep the flag on.

**Unlocks:** automatically qualified leads. **Verify:** at least 9 of the 10 hand-checked leads have three real, independent issues. **Evidence / date:** _none yet._

## OT-LIE-03 — LIE Census places and optional providers

- [ ] **Status:** open (OT-LIE-03 not built) · decision needed (OT-LIE-04)
- **Owner:** owner

**OT-LIE-03 (Census places).** The state → city picker uses a seeded Utah and Florida county list, plus the cities found in the extract. A full Census gazetteer import is not built, because census.gov was unreachable from the build environment. Decide whether you want it. It is free.

**OT-LIE-04 (domain availability).**
- Questionnaire domain checks answer *unknown*, with the time checked, until a registrar or RDAP provider is chosen.
- Pick one, or keep *unknown*.
- Note any cost before creating an account, and put keys only in Dokploy, never in chat.

**Optional paid providers** (Google Places, Apify Yelp) for review counts stay off. The review experiment stays disabled until you choose one.

## OT-LIE-05 — LIE: review the v1 operating package

- [ ] **Status:** open
- **Owner:** owner · **Checkpoint:** approve or edit `ops/agents/lie/lie-package.v1.json`

**Action and reason.** Prices, scripts and questions were taken from your brief and re-worded. Review these items:
- the four offers, including the internal $500 floor on the $1,000 opener;
- the three pitch templates and the 6-step roadmap;
- the 10 core questions and the modules;
- the 19 trade profiles.

Request changes on the PR, or edit the file. A change becomes package v2 (see `ops/agents/lie/CLAUDE_MIGRATION.md`). **Evidence / date:** _none yet._

## OT-GROWTH-01 — Approve migration 0053 (growth engine)

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging first, then production · **Checkpoint:** backup taken

**Action and reason.** `ops/db/migrations/0053_growth_engine.sql` adds the growth engine's tables and adds `growth_batch` to the approvals kind check. It has not been applied anywhere.
1. Take a backup.
2. Apply it to staging and open Overview: the CEO block should load with every capability in Prepare and scheduled runs off.
3. Rollback: `0053_growth_engine.down.sql`. It refuses while any growth approval is pending; decide or reject those first.

**Unlocks:** everything below. **Evidence / date:** _none yet._

## OT-GROWTH-02 — Choose the rollout stage

- [ ] **Status:** decision needed
- **Owner:** owner

The staged plan is in `docs/crm/run/2026-12-21-growth/README.md` (Rollout). Stage 1 is manual runs with nothing sent. Move to the next stage only after the previous one's check passes. **Evidence / date:** _none yet._

## OT-GROWTH-03 — Set the sender details

- [ ] **Status:** open
- **Owner:** owner · **Where:** Outreach → Autonomy → Sender details

Every email carries your business name, a physical postal address and an opt-out line. Until they are set, email drafts are held and show as one item under Needs you. Changing them later withdraws waiting email approvals so nothing goes out with old details. **Evidence / date:** _none yet._

## OT-GROWTH-04 — Decide on sending

- [ ] **Status:** decision needed
- **Owner:** owner · **Environment:** staging, sandbox recipients first

Approved emails stay blocked, with the reason shown, while `OPS_FLAG_OUTREACH` and `OPS_FLAG_EMAIL` are off. Turn them on only after OT-GROWTH-03 and OT-GROWTH-10, and on staging with the existing sandbox recipient allow-list first. First contact always needs your approval, whatever the setting. **Evidence / date:** _none yet._

## OT-GROWTH-05 — Spend ceilings

- [ ] **Status:** open (default: no spend)
- **Owner:** owner · **Where:** Autonomy → Spend and second review

The ceilings start at $0, so no paid model call is made; the specialists and the quality reviewer are rules-based. Set a daily and a monthly ceiling only if you switch on the second reviewer (OT-GROWTH-07). **Evidence / date:** _none yet._

## OT-GROWTH-06 — Scheduled runs

- [ ] **Status:** decision needed (default: off)
- **Owner:** owner · **Where:** Autonomy → All growth work

While off, agents run only when you or a manager starts them (Run now, or Ask Chief of Staff). When on, the existing worker starts at most: inquiries hourly, prospecting and recruitment daily, content and referrals weekly. They only prepare and review; nothing leaves without the approvals above. Suggested: turn on after one week of manual runs with no rejected batches. **Evidence / date:** _none yet._

## OT-GROWTH-07 — Optional second reviewer (xAI)

- [ ] **Status:** decision needed (default: off)
- **Owner:** owner · **Environment:** Dokploy settings only, never chat

Settings: `OPS_FLAG_SECOND_REVIEWER`, `OPS_XAI_API_KEY`, `OPS_XAI_MODEL`, `OPS_XAI_INPUT_PER_MTOK_MINOR`, `OPS_XAI_OUTPUT_PER_MTOK_MINOR`, optional `OPS_XAI_BASE_URL`.
1. Check the model's current prices on the provider's pricing page and enter them in minor units per million tokens.
2. Set spend ceilings (OT-GROWTH-05).
3. Start in Shadow (records only) for two weeks, then decide whether to use On (must agree).

The adapter was tested only with fixtures; no live call has been made. **Evidence / date:** _none yet._

## OT-GROWTH-08 — Certify agents before any Auto

- [ ] **Status:** open
- **Owner:** owner · **Where:** Team → Academy

A capability can be raised to Auto only when a certified agent holds the matching Academy capability, it has 20 unchanged audited approvals in a row, no recent rejection, and you switch it on. Twenty approvals make it a candidate; they never promote it on their own. Owner-only kinds (first contact, publishing, ads, hiring, referral asks) never get Auto. **Evidence / date:** _none yet._

## OT-GROWTH-09 — Connections not built

- [ ] **Status:** decision needed
- **Owner:** owner

No ad account, social publishing account or job board is connected. Approved posts, campaigns and job posts are handed to you to place by hand; an ad never launches from this app. Decide which, if any, to connect later (each is its own owner-approved change). **Evidence / date:** _none yet._

## OT-GROWTH-10 — Counsel and policy review

- [ ] **Status:** open
- **Owner:** owner · counsel

Before OT-GROWTH-04, have counsel review:
- first-contact email to people who gave their address on a call (consent wording, opt-out handling, sender details);
- referral asks and any incentive terms;
- the recruiting rubric and job-post wording.

See also OT-LEGAL-01. **Evidence / date:** _none yet._
## OT-GROWTH-11 — A sending domain and mailboxes for 100 first emails a day

- [ ] **Status:** open
- **Owner:** owner · **Where:** your domain registrar, the email provider (Resend), then Outreach → Autonomy · **Cost:** a domain (about $10–20 a year); check the email provider's plan for the volume

To send about 100 first emails a day without hurting madebymarquez.com:

1. Buy a separate outreach domain that looks like yours (for example a close variant). Keep the main domain for clients.
2. Verify it with the email provider: add the SPF, DKIM and DMARC records it gives you, and wait until it shows verified.
3. Create five addresses on it (for example your first name and four variants). Point replies to an inbox you read, using the Reply-to field.
4. Warm the mailboxes up for two to four weeks before full volume: start at about 5 a day each and raise slowly.
5. In Outreach → Autonomy → Sender details, list the five addresses and keep 20 a day per mailbox. Under Business prospecting → First email to a prospect, set "Most a day" to 100.

The app then sends each approved first email from the least-used mailbox, never more than 20 a mailbox or 100 in total in any 24 hours. Approved emails over the limit wait for the next free slot. Nothing sends until OT-GROWTH-04 is done. **Evidence / date:** _none yet._

## OT-NOTES-01 — Approve migration 0054 (lead notes)

- [ ] **Status:** open
- **Owner:** owner · **Environment:** staging first, then production, each after a backup

Adds `ops.lie_lead_notes` (one note per lead, up to 4,000 characters). Until it is applied, the Lead Card shows "Notes are not available right now" and everything else works. Apply with `npm run ops:migrate` after a backup; `npm run ops:status` shows what is pending. The rollback (`0054_lead_notes.down.sql`) refuses while any note has text. **Evidence / date:** _none yet._
