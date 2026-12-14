# Tools and integrations

| Provider | Role | Default | Cost | Flag / setting | Status |
|---|---|---|---|---|---|
| Overture Places (S3, anonymous) | Discovery | on | free | `LIE_EXTRACT_DIR` + `scripts/lie/overture_extract.py` | Verified: real Salt Lake County extract, release 2026-11-18.0 |
| Built-in web research (static GET) | Evidence | **off** | free | `OPS_FLAG_LIE_WEB_RESEARCH` | Built and fixture-tested. **Not verified live** (business sites are unreachable from the build environment) |
| OpenStreetMap (Overpass) pull | Discovery (fresh extract) | **off** | free | `OPS_FLAG_LIE_OSM_PULL`, `OPS_OVERPASS_URLS` | Built and fixture-tested (#75). **Not verified live** (Overpass unreachable from the build environment). OT-LIE-07 |
| Google Maps scraper worker (self-hosted) | Discovery (owner only) | **off** | VPS resources | `OPS_FLAG_LIE_MAPS_PULL`, `OPS_MAPS_SCRAPER_URL`, `OPS_MAPS_SCRAPER_TOKEN` | Built and fixture-tested against the worker's REST shape. **Not verified live**. OT-LIE-08 |
| Seeded county list (all 50 states + DC) | Territory picker | on | free | in package | Every state has a timezone (AZ = `America/Phoenix`); counties seeded for UT, FL and AZ (Maricopa, Pinal); others come from the Census places file when present (OT-LIE-03) |
| Browser-audit worker (Lighthouse + screenshot) | Evidence | **off** | browser seconds | `OPS_FLAG_LIE_BROWSER_AUDIT`, `OPS_BROWSER_AUDIT_URL`, `OPS_BROWSER_AUDIT_TOKEN`, `browser_seconds` ceiling (0) | Client built and fixture-tested (#76); no Chromium in the ops container; worker not provided. OT-LIE-09 |
| NWS alerts | High Demand signal | manual | free | signal entered by caller with source | Manual in v1 |
| Owner name (business pages + schema.org) | Owner contact | on with web research | free | `OPS_FLAG_LIE_WEB_RESEARCH` (same fetcher) | #79: fixed rules, no model; About/Team pages followed only after contact and booking pages; "Owner unknown" when nothing is found |
| Google profile owner field | Owner contact (unverified) | with Maps pulls | free | `OPS_FLAG_LIE_MAPS_PULL` | #79: only when it is a person's name, not the business name |
| TruePeopleSearch | Owner cell lookup | manual link | free | none | #79: opened by a person in a new tab; never fetched, scraped or automated |
| National Do Not Call Registry files | Owner cell check | manual import | free (up to 5 area codes) | Find leads → Do Not Call list | #79: OT-LIE-11; personal cells on the list are blocked unless the owner allows one with a reason |
| Registrar / domain availability | Questionnaire domain check | off | varies | owner task OT-LIE-04 | Answers *unknown* until a provider is chosen |
| Google Places, Yelp (Apify) | Optional reviews/profile | off | paid | not wired | Optional by design; reviews show *unknown* without them |
| Google Calendar + Meet | Booking | per `OPS_FLAG_CALENDAR` | — | existing OT-CAL-01 | Off → ICS draft fallback |
| Email | Invites, questionnaire links | per `OPS_FLAG_EMAIL` | — | existing OT-EMAIL-01 | Drafts need approval either way |

## Per-run ceilings (defaults in the package)

`pages` 900, `pages_per_business` 3, `per_page` 50 candidates per step, `browser_seconds` 0, `tokens` 0, `cash_cents` 0. Usage is recorded on the run and shown beside each ceiling.

## Fetcher rules (`server/ops/lie-providers.ts`)

- GET requests only, with user agent `MadeByMarqResearch/1.0`.
- robots.txt is honoured.
- Only public destinations: private addresses and ports are refused, and every redirect hop is checked again.
- One request at a time per domain.
- Each request has a 10-second timeout and a 1.5 MB cap.
- A page is embedded in the call screen only when its `X-Frame-Options` and CSP allow it.

## Evidence states (#76)

Every check is saved with one of five states: `confirmed` (two independent sources agree, or the page was fetched), `observed` (one source says so), `unknown` (not checked), `unavailable` (the check could not run, e.g. no provider), `not_applicable`. "No website" is only `confirmed` when two source families (e.g. Google Maps and OpenStreetMap) both list none; one empty field stays `observed` and the lead is held as `website_observed_needs_verification`. Third-party booking pages (Square, Booksy, Vagaro and others in the package) count as booking.

## Approvals (#76)

New leads are `pending_approval` and cannot be dialed. Approving never starts a call; Call queue → Approved leads builds the queue from the county and industry groups you tick. Rejecting needs a reason; "Do not contact" also suppresses the business. Pitch prep is template-based and deterministic; pitch versions that claim local clients ("I help a lot of businesses in …") are refused.
