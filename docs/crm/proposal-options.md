# Proposal options (DEV-132)

A proposal version can now offer the client **up to three options** (by default "Essential", "Growth" and "Scale"; you can rename them). Each option is built from services in your **Service Catalog**, and the client picks one when accepting. Proposals with free-form lines still work exactly as before.

## Where prices come from

- A line names a catalog service and a quantity. **The price is never typed in.** It is the price you approved on that service's current catalog version (D-28).
  - When the approved price is a range, the builder chooses the low or the high end of it. Nothing in between.
  - The browser never sends a price or a total. A request that tries is refused.
- Totals and installments are worked out on the server, per option, with the same rules as before (whole cents; percentages add up to 100).
- The only services you can add are **client services** whose version you approved, that haven't changed since, and that have a price. Services that can't be added yet are listed in the builder as **unapproved**, with the reason. Made by Marq internal builds never appear.
- A line can also start from a **diagnostic recommendation** that names a catalog service. The price still comes from the catalog: a recommendation's cost estimate is ignored.

## Before you can submit

Submitting for your approval is blocked while any of these is true:
- the client's diagnostic has an **unresolved blocker** finding;
- a service needs another service (a catalog *dependency*) that isn't in the **same option**;
- an option **totals zero**.

The builder's **Reprice on the server** button shows each option's total and lists these problems before you save.

## Your approval

Approval is unchanged: owner only, with a fresh confirmation (step-up), bound to the exact version.

When you approve, every line is checked against the catalog again. If a price is **no longer the approved catalog price** (for example, you approved a new price for that service since the proposal was built), the approval is refused until you **confirm that line explicitly**. Your confirmation is recorded on the proposal and in the audit log. To use the new price instead, reject the proposal and build a new version.

## The client's choice

- In the portal the client sees every option with its lines, total and payment schedule, picks one, and accepts.
- Picking an option that isn't in the proposal is refused (422).
- The acceptance is bound to the version **and** the picked option. The agreement is drafted from that acceptance, and the billing schedule is built **from the picked option only**.
- Clients only ever see their own company's proposals.

## For developers

- Migration `0020_proposal_options` (with `.down.sql`) adds `proposal_versions.options` (jsonb, 1 to 3 server-priced options), `accepted_option` and `price_confirmations`. A database check ensures that an accepted option exists in the version.
- Code: `server/ops/proposals.ts` (builder, gates, live price status), plus `server/ops/commercial.ts` (acceptance, accepted hash, billing) and `server/ops/approvals.ts` (per-line confirmation).
- Endpoints:
  - `GET /api/engagements/:id/proposal-builder`
  - `POST /api/engagements/:id/proposal-options/preview`
  - `POST /api/engagements/:id/proposal-options`
  - `record-acceptance` and the portal accept route take `option`.
  - Approval decide takes `confirmPriceLines`, for example `["option-1/line-2"]`.
- Tests: `tests/ops/proposal-options.test.ts`, plus the portal browser test in `tests/ops/browser.test.ts`.
