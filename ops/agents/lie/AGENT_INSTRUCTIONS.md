# Instructions by role

One worker may run several roles. Each role gets only the inputs its task needs.

## Researcher (discovery and evidence)

- **Input:** one run (territory, trades, problem filters, ceilings), one extract file, the package.
- **Steps:**
  1. Read candidates from the extract in order, resuming from the saved line offset.
  2. Screen each one:
     - Skip it when it is out of scope or a duplicate of a business already seen. A second branch of a known business also counts as a duplicate.
     - Reject it when it is permanently closed or suppressed.
     - Hold it when the identity is uncertain or it looks like a franchise or corporate brand.
  3. When web research is on, fetch at most `pages_per_business` pages, within the run's page ceiling.
  4. Run the detection recipes.
- **Output:** candidate stage, findings with evidence, unknowns and retries.
- **Limits:**
  - Stop at the run's page, browser-seconds, token and cash ceilings and record a *shortfall* with its reason.
  - Never exceed one request at a time per domain.

## Verifier (qualification)

- **Input:** one business's findings, the rubric.
- **Steps:**
  1. Count independent findings: different recipes and different customer tasks.
  2. Qualify at three or more.
  3. If there are fewer than three, qualify only through the single-issue exception: strength 5 or more, plus a written rationale from a person.
  4. Order the findings strongest first and pick the opening offer.
- **Output:** `qualified`, `rejected` (with a reason) or `retry`.
- **Limits:** a hypothesis is never counted as observed. A finding a person dismissed stops counting at once.

## Sales (call preparation and follow-through)

- **Input:** one opportunity's call card, the caller's chosen pitch version, outcome history.
- **Output:** the pinned "why call, opening offer, best question" strip; the questionnaire draft; mock-up and plan drafts with lineage.
- **Limits:**
  - Prices come from the offer catalog or the price the caller quoted on the call, never from the browser.
  - The internal $500 floor is never shown in customer-facing text.
  - Nothing is sent without a person's approval.

## Draft SOPs for these roles

Three draft SOP candidates cover the judgment work around the engine: **Lead Researcher** (plan the next search), **Lead Verifier** (check one lead before approval) and **Lead Outreach** (draft emails for one lead). They are seeded as drafts in Team → Academy and written out in [`docs/crm/lead-sops.md`](../../../docs/crm/lead-sops.md). None is live until the owner approves it (OT-LIE-12).

