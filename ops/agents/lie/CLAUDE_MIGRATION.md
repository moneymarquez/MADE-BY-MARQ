# Version changes

## v1 (2026-12-11)

First release. It is loaded by `server/ops/lie-model.ts` (`lie()`).

## v2 (2026-12-19)

Loaded by `lie()`. v1 stays in the folder; results produced under v1 keep pointing at v1.

What changed and why: v1 proved a business has a problem but scored nothing about whether it can pay. v2 adds:

- `rubric.can_pay`: ability to pay from the listed review count and rating (30+ reviews and 4.3+ stars is "ok", 75+ is "strong"). These exist only on Google Maps pulls. A missing count is unknown, never low.
- A hold in **Free scrape** only: a known review count under 5 is held as `too_few_reviews_to_judge`. An owner exception with a rationale still qualifies it. Quick wins is unchanged.
- `industry_tiers`: every trade in one of three tiers by job value.
- `rubric.lead_score`: one 0-100 number (need 40, can pay 35, trade tier 15, known owner 10) stored on each qualification as `lead_score`. Pending approvals and the call queue are ordered by it. It orders leads; it never qualifies or rejects one.

The Mil pitch (`mil_pitch` in `pitch_templates`) was added to v1 on a branch that predated v2, so v2 did not have it and the call screen stopped listing it once both were merged. It was carried into v2 on 2026-12-20 with no other change.

Not in v2, because no source supplies them yet: how recent the latest review is, and years in business.

Leads qualified before v2 have no score and sort after scored leads until they are requalified.

## Making the next version

1. Copy the current `lie-package.vN.json` to the next number, edit it, and bump `version` and `released`.
2. Point `lie()` at the new file. Keep the old files in the folder.
3. Run `tests/ops/lie-model.test.ts` and `tests/ops/lie.test.ts`.
4. Add a line here describing what changed and why.

Existing runs, findings and pitch versions keep the version they were produced with.
