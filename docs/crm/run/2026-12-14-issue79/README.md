# Issue #79: owner names, owner-cell lookups and Do Not Call

Branch `claude/new-session-y02hvu` (from main `bfffde3`). Draft PR only. Nothing deployed; nobody was contacted.

## Traceability

| #79 | Status | Where | Tests |
|---|---|---|---|
| §1 Owner name from the business's pages and schema.org `founder` / `Person` markup, fixed rules, no model | Done | `server/ops/lie-owner.ts` (`extractOwner`), called from `reviewBusiness` in `lie-discovery.ts`; About/Team links followed after contact/booking links | `lie-owner` unit tests (schema, text rules, not found, conflicts) and DB test |
| §1 Google profile owner field ("Google profile owner, unverified") | Done | `lie-maps-worker.ts` reads the `owner` column; saved only when it is a person's name | `lie-owner` |
| §1 Free state business records (e.g. Sunbiz) | Not done | Optional in the issue; no bulk file is wired | — |
| §1 Never guess; "Owner unknown"; source link and confidence on Approvals card, Review mode and call screen | Done | `ownerView`; `OwnerLine` and `OwnerPanel` in `ops-app/src/outreach/owner.tsx` | `lie-owner`, `browser-owner` |
| §1 Extra numbers on the business's site or Facebook page, labelled by source | Done for pages the research fetches | `extraPhones`; numbers saved as `listed` candidates | `lie-owner` |
| §2 "Find owner phone" opens TruePeopleSearch searched for name + city/state | Done | `truePeopleSearchUrl` (link only, never fetched) | `lie-owner`, `browser-owner` |
| §2 Owner cell field; saved unconfirmed with who and when; several per lead | Done | `lie_owner_phones`, `POST /api/lie/opportunities/:id/owner-phones` | `lie-owner`, `browser-owner` |
| §3 Reached owner / Wrong person / Disconnected on the call screen and in the outcome | Done | phone buttons and the outcome's "Number you called"; bad numbers refused (409 `number_bad`) | `lie-owner`, `browser-owner` |
| §3 Status shown wherever the number appears | Done | call screen header (confirmed cell as verified direct phone), Owner panel | `browser-owner` |
| §4 `dnc` flag, registry area-code import, block unless the owner overrides with a reason | Done | `lie_dnc_imports`, `lie_dnc_numbers`, chunked import, `assertDialable` (409 `dnc_blocked`) on the number stored with the attempt, owner-only override (audited); owners and managers can also mark a number Do Not Call by hand | `lie-owner`, `browser-owner` |

## Review changes (PR #80 review)

- Every number on the Do Not Call list is blocked, including numbers found on the business's own site (they may be personal cells). Only the owner's override with a reason allows it.
- Pasting a number that research found on the site turns that row into an owner cell (keeping its source link and Do Not Call flag) instead of refusing it as a duplicate.
- The outcome check runs on the number actually stored with the attempt: the typed number, else the chosen owner number, else the business line.
- Owner names: only owner roles count (owner, co-owner, owner/operator, founder, co-founder, proprietor). "President" and staff titles such as Product Owner, Account Owner or Vice President are not taken. A schema.org founder marked as a company is skipped. Markup that names different people is low confidence with the others listed.
- A fresh read of the site replaces the name an older read found, and clears it when the site no longer names anyone. Names a person entered or confirmed are kept.
- Owner panel and "Number you called" buttons are 44px tall on phones. The call-screen header shows the owner's source and confidence.

## Migration, deploy, rollback

- `ops/db/migrations/0049_owner_contacts_dnc.sql` and `.down.sql` (on top of 0048). New tables `lie_owner_phones`, `lie_dnc_imports`, `lie_dnc_numbers`; `lie_call_attempts.owner_phone_id`.
- Deploy as before: backup → staging → `migrate:status` → `migrate` → `/readyz` → smoke (a lead's call screen shows Owner) → production.
- No new setting or flag. Owner names come from the existing web-research fetcher, so they appear only where `OPS_FLAG_LIE_WEB_RESEARCH` (or the maps pull) is on.
- Rollback: redeploy the previous image; the down migration refuses while pasted owner numbers or registry imports exist.

## Limitations

- No live run: names were tested on fixture pages only. Real sites word ownership in many ways; the rules favour missing a name over guessing one.
- Business lines (the main listed phone) are not checked against the registry; Do Not Call applies to the numbers in the Owner panel.
- Facebook pages are not fetched by research (they block automated access), so "Listed on Facebook page" only applies if a fetched page is on facebook.com.
- Free state business records (e.g. Florida Sunbiz bulk files) are not imported.
- The registry import expects the registry's area-code download (one number per line, or area code plus number). The 31-day refresh is a reminder, not enforced.
- Which calls the Do Not Call rules cover is a legal question; the app blocks personal cells on the list and leaves business lines callable.

## Screens

Taken by `tests/ops/browser-owner.test.ts` with fixture data only (fictional business, `.example` sites, 555 numbers).

- Call screen, desktop: [screens/owner-call-desktop.jpg](screens/owner-call-desktop.jpg)
- Call screen, phone (390 px): [screens/owner-call-phone.jpg](screens/owner-call-phone.jpg)
