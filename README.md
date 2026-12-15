# Made by Marq

The marketing and client-intake site for **Made by Marq** — Cristopher Marquez's marketing and business-scaling agency for local businesses.

Completely standalone: its own repo, its own Supabase project, its own deployment, its own secrets. It shares no code, no database, and no deployment with any other project.

## Operations CRM (internal)

The internal CRM for running client work (lead inbox → questionnaire → meeting → proposal → agreement → payment → onboarding → scaling project → delivery → ongoing service) is a separate service in this repository: `server/ops/` (API), `ops-app/` (staff app and client portal) and `ops/db/migrations/` (its own `ops` schema). It runs from the same Docker image as a second application with its own origin and credentials. The public site and its routes are unchanged.

- **Owner setup checklist: [`ops/owner-tasks/README.md`](ops/owner-tasks/README.md)** (accounts, secrets, callbacks and approvals only the owner can do)
- Operator handoff (deploy, migrate, roll back, back up, restore): [`ops/README.md`](ops/README.md)
- Permissions, provenance, metrics and agent inventory: [`docs/crm/`](docs/crm/)

## Architecture

> **Hosting is moving from Cloudflare Workers to a Docker container on Dokploy (Hetzner).** See [DEPLOYMENT.md](DEPLOYMENT.md). Both runtimes share the same API code (`worker/router.ts`), and the Worker stays deployable as the rollback path until the cutover is verified.

One process serves both the built site and its API, so the browser calls the same origin it's already on — no CORS, no preflight, no second deploy to keep in sync. In the Docker image that process is the Node.js server in `server/`. On Cloudflare it is the Worker in `worker/index.ts`.

```
┌─────────────────────────────────────────────┐
│  made-by-marq Worker                        │
│                                             │
│  GET  /*                → dist/ (the site)  │
│                                             │
│  GET  /api/audit/questions                  │
│  POST /api/audit/autosave                   │
│  GET  /api/audit/resume?session=…           │
│  POST /api/audit/submit  ──┐                │
│  GET  /api/audit/:id       │                │
│  GET  /api/booking/slots   │                │
│  POST /api/booking/confirm │                │
└────────────┬───────────────┼────────────────┘
             │               │
             ▼               ▼
      Supabase          Anthropic API
   (leads, audits,     (the diagnosis
    bookings)           shown on results)
             │
             ▼
          Resend
   (new-lead alert + booking confirmation)
```

## Setup

### 1. Database

Create a Supabase project, then run [`supabase/schema.sql`](supabase/schema.sql) in its SQL editor. It creates seven tables (including `launch_submissions` and `newsletter_signups` for the `#/launch` questionnaire and the Learn newsletter) and seeds weekday booking availability. The file is safe to run again on an existing project: it only adds what is missing.

There are **no Supabase Auth users** in this project — every visitor is anonymous, and only the Worker reads or writes, using the service-role key. So every table enables RLS with **no policies**, which denies the anon and authenticated roles outright. That's deliberate: without it, the anon key (public by definition) could read every lead.

### 2. Configuration

**Dokploy / Docker:** set the variables below in the application's Environment tab. The image contains no credentials. With no Supabase credentials the server runs with the backend **disabled**: the site and questionnaire work, but saving, the AI diagnosis, email and booking are off, and all outbound HTTP is blocked. That is how fresh-start staging runs. See [DEPLOYMENT.md](DEPLOYMENT.md#backend-modes).

**Cloudflare Worker (legacy, until cutover):**

`BOOKING_TIMEZONE` is committed in `wrangler.jsonc`. Everything else is set in the Cloudflare dashboard (Workers & Pages → made-by-marq → Settings → Variables and Secrets) or via `wrangler secret put` — **never in this repo, which is public**.

| Name | Kind | Required | Notes |
| --- | --- | --- | --- |
| `SUPABASE_URL` | variable | yes | `https://xxxx.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **secret** | yes | Bypasses RLS. The tables have no policies, so this is the only way in — it must never reach the browser. |
| `ANTHROPIC_API_KEY` | **secret** | no | Without it the audit still saves the lead and shows a holding message instead of a generated diagnosis. It does not fail. |
| `RESEND_API_KEY` | **secret** | no | Without it no email is sent; the lead is still saved. |
| `RESEND_FROM_EMAIL` | variable | no | A sender address verified in your Resend account. |
| `NOTIFY_EMAIL` | variable | no | Where new-lead and booking alerts go. Defaults to `RESEND_FROM_EMAIL`. |

⚠️ A plain `wrangler deploy` replaces the Worker's whole variable set with what's declared in `wrangler.jsonc`, which can wipe dashboard-set values. If that bites, set them with `wrangler secret bulk` as part of the deploy command instead.

### 3. Before going live

Two things in [`src/config.ts`](src/config.ts) are deliberately held back:

- **`CONTACT_PHONE`** is empty. The design mocked up `(801) 555-0134`, which is a reserved fake-number range; the Contact page hides the phone card until a real number is set.
- **`SHOW_PROOF`** is `false`. The only case study from the design is titled "Placeholder Taqueria" with a "Placeholder metric". Flip it on once `CASE_STUDIES` holds something real.

## Running it

```bash
npm install
npm run build      # tsc -b (app + worker + server) && vite build
npm run build:server  # bundle the Node server to dist-server/server.js
npm start          # run the Node server on :3000 (serves dist/ + /api)
npm run dev:node   # build:all, then start with .env loaded
npm test           # vitest: API handlers + HTTP server, all external services faked
docker build -t made-by-marq .   # production image (runs the tests while building)
npm run dev        # vite dev server on :5173, /api proxied to :8787
npm run dev:api    # wrangler dev on :8787 — the real Worker, needs dist/
npm run lint       # oxlint
npm run preview    # serve the production build on :4173
npx wrangler deploy
```

For full-stack local development run `npm run dev:api` and `npm run dev` together: Vite serves the UI with hot reload and proxies `/api` to the real Worker, so the app code needs no dev-only branch.

## Reading your leads

Every submission emails the full answers via Resend, so the inbox is the primary view. For a table, run this in the Supabase SQL editor:

```sql
select l.created_at, l.business_name, l.contact_name, l.contact_email,
       l.contact_phone, l.status, a.audit_ref, a.public_diagnosis,
       a.answers, b.scheduled_at
from leads l
left join audits a on a.lead_id = l.id
left join bookings b on b.lead_id = l.id and b.status = 'booked'
order by l.created_at desc;
```

## Structure

```
src/
  config.ts          Contact details, feature flags, featured work
  offers.ts          The three offers and the inquiry-to-proposal process
  seo.ts             Per-route titles and descriptions (applyMeta.ts sets them)
  api.ts             Typed client for /api/* (same origin)
  auditStore.ts      localStorage: session token, draft, submitted result
  hooks.ts           Hash routing; clears the retired theme preference
  index.css          Design tokens, components, and the reference-scaled home layout (.ref)
  components/        Chrome (header, footer, wordmark, CTA button), Sweep (results page)
  pages/             Home, Work, Services, HowItWorks, About, Contact, Audit, Results
server/              Node.js runtime (the Docker image)
  main.ts            Entry point: config, listen, graceful shutdown
  app.ts             HTTP server: /healthz, /readyz, /api/* → router, static
  static.ts          dist/ serving: caching, compression, SPA fallback
  config.ts          Environment variables and BACKEND_MODE, validated at startup
  disabled.ts        /api/* handler when the backend is disabled (503s, no outside calls)
  outbound.ts        Blocks all outbound HTTP when the backend is disabled
tests/               vitest suites (fake Supabase/Resend/Anthropic)
worker/
  router.ts          /api/* routing table, shared by both runtimes
  index.ts           Cloudflare Worker entry (legacy): /api/* to router, else assets
  handlers/
    audit.ts         questions, autosave, resume, submit, get
    booking.ts       slots, confirm
  lib/
    questions.ts     The canonical 23-question set
    analysis.ts      The diagnosis prompt and its guardrails
    scheduling.ts    Timezone-correct slot generation
    supabase.ts      PostgREST helpers, input sanitising, Resend
supabase/schema.sql  The whole database
```

## The audit flow

23 questions, one per screen, across nine sections. Five question types: `text`, `long`, `number`, `choice`, `contact`. Numeric questions carry an optional **Tracked / Rough guess** tag that reaches the prompt as `confirmed` / `estimated` — untagged is treated as estimated, the cautious default, since an untagged number is one nobody explicitly stood behind.

The question set is **served by the Worker**, not bundled into the frontend. It feeds the analysis prompt, so letting the browser supply it would let anyone rewrite that prompt on an endpoint the whole internet can reach.

Answers autosave per field (800ms debounce) against a server-side session keyed by an opaque token in `localStorage`, so closing the tab and coming back resumes rather than restarts. Nothing becomes a lead until submit — an abandoned questionnaire stays in `audit_sessions`.

Submit is idempotent per session: a double tap or a retry returns the stored result rather than creating a second lead or paying for a second Claude call. If the Claude call fails, the lead is still saved and the visitor sees a holding message.

## The diagnosis

Public mode only. One paragraph, 40–90 words, that names the core problem, says how many things need fixing without naming any of them, mentions one is free, and points at the call. It must never mention price, name a specific service or tactic, or give a step someone could act on without talking to Cristopher — those are business rules, not style preferences, because the text is shown to someone unqualified who may be a competitor.

The model wraps the core diagnosis in `**markers**`; the Worker splits it out server-side so the results screen can emphasise that phrase without parsing model output in the browser.

## Booking

The results screen renders a native slot picker rather than a third-party embed, so availability lives in `booking_availability` as recurring weekly rules in **local wall-clock time**. Concrete dates are generated forward at request time and filtered against existing bookings.

Times are stored as `time`, not with a baked-in UTC offset, so a 9:00 AM slot stays 9:00 AM across a DST boundary. Double-booking is prevented by a partial unique index on `bookings.scheduled_at` — two visitors can confirm the same slot milliseconds apart, and that's a race no UI check can win.

Confirmations are **email only**. The design promised "email and text"; SMS needs a provider that isn't in this stack, and the copy says what actually happens rather than over-promising.

## Notes on the design

The site follows the approved cream, gold and charcoal homepage. The audit, inventory, asset list and open owner decisions are in [docs/REVAMP.md](docs/REVAMP.md), with screenshots in `docs/revamp/`.

- **One theme.** The approved cream, gold and charcoal design. The earlier charcoal theme switch is retired; a stored preference from the old site is cleared.
- **Accent.** Gold `#F4B63D` is used for fills only. Text-level accents on cream use `#8A5A00` for contrast.
- **No prices.** The offers are inquiry-led. `tests/content.test.ts` fails if any public source carries a price.
- **Booking confirmation copy.** Email only. SMS needs a provider that isn't in this stack.
