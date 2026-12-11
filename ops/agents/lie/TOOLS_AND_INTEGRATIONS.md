# Tools and integrations

| Provider | Role | Default | Cost | Flag / setting | Status |
|---|---|---|---|---|---|
| Overture Places (S3, anonymous) | Discovery | on | free | `LIE_EXTRACT_DIR` + `scripts/lie/overture_extract.py` | Verified: real Salt Lake County extract, release 2026-11-18.0 |
| Built-in web research (static GET) | Evidence | **off** | free | `OPS_FLAG_LIE_WEB_RESEARCH` | Built and fixture-tested. **Not verified live** (business sites are unreachable from the build environment) |
| Seeded county list (UT, FL) | Territory picker | on | free | in package | Seed only; Census gazetteer import not wired (OT-LIE-03) |
| Browser rendering | JS-only sites | off | browser seconds | `browser_seconds` ceiling (0) | Not built in v1 |
| NWS alerts | High Demand signal | manual | free | signal entered by caller with source | Manual in v1 |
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
