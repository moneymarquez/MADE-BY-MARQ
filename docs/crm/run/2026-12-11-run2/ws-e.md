# Workstream E: Automation Studio and Backend Studio (run 2)

Traceability: MB-7.5 (Automation and Backend parts). Migration `0040`, browser port `3215`.

## Requirement map

| Brief requirement (§7) | Built | Files | Tests |
|---|---|---|---|
| Automation: n8n-like editable canvas, select a node, change its instructions | Workflow documents per client project. The nodes are trigger, condition, action, AI step, wait and human approval, joined by edges. Every save creates an immutable version (enforced by a DB trigger) with optimistic locking. The SVG canvas supports drag, pan, zoom (buttons or Ctrl/⌘ + wheel) and Connect mode. Nodes are focusable buttons: Enter selects one and the arrow keys move it. A list view shows the same graph and works fully by keyboard. An inspector edits each node's instructions and type-specific settings, its connections (with yes/no branches) and deletion | `server/ops/studio-tools/automation/graph.ts`, `.../automation/service.ts`, `server/ops/studio-tools/automation.ts`, `ops-app/src/studio/tools/automation/{canvas,editor,graph}.tsx/ts` | `ws-e.test.ts` (graph rules, versions, stale, invalid, immutable), `browser-ws-e.test.ts` (canvas, list view and canvas used by keyboard) |
| Revision queue, pause/resume, takeover/return | Revision queue per node (add, done, dismiss). Pause and resume are for the owner or a manager and need a reason. Mark blocked and clear block are open to any member with access. Takeover and return are owner only: a takeover pauses the workflow, keeps a snapshot and locks editing for everyone else. A return restores the earlier state; if a running workflow was edited during the takeover, it goes back to testing | service.ts | `ws-e.test.ts` |
| Test runs with a deterministic simulator | Runs the saved version against JSON test input. Conditions, set-field actions and waits actually run. Outside actions (send, create, update, book, notify, HTTP, charge) are only recorded as "would do", with the payload they would carry. Human approvals take their decision from the test input or stop the run there. An AI step uses the agent gate (`authorizeExecution`, action class `draft`) only when an agent and a code are set; the model is called only if the gate says `allowed`. Otherwise it uses the node's fixture output, with the gate's reasons shown. Runs are idempotent by key | graph.ts, service.ts | `ws-e.test.ts` (including a gate denial for an uncertified agent) |
| Execution history, errors, durations, actual costs, time-saving estimate, connected services | Run history shows status, steps, errors, measured simulator time, and cost as recorded. With the fixture provider the cost is 0 and labelled as such. A non-fixture model cost would also be written as an `agent_cost` ledger entry. The time-saving estimate appears only after the owner enters assumptions (owner only); before that it reads "Not estimated". Connected services are listed as "Not connected" with the reason | service.ts, editor.tsx | `ws-e.test.ts` |
| "Running" state | Only the owner can mark a workflow running. It must be in testing, its current version must have a passing test, and the owner must say where it is deployed. Editing a running workflow sends it back to testing. The app never executes workflows live | service.ts | `ws-e.test.ts` |
| Categories | receptionists, sales, support, ecommerce, reputation, internal ops, finance, custom (enforced by a DB check) | migration, graph.ts | — |
| Receptionist: call → AI → qualify → schedule → CRM → confirmation | There is a workflow template with exactly this flow. The configuration form covers greeting, after-hours message, time zone, business hours, voice preference, personality, knowledge entries, qualification questions, booking rules, transfer (E.164, cold or warm), escalation keywords and action, and recording. It is stored in the existing `VoiceAgentConfig` shape plus extensions and is also checked through `FixtureVoice.saveAgentConfigDraft`. `llm.model` stays `unselected` and nothing is provisioned | `.../automation/receptionist.ts`, `ops-app/.../automation/receptionist.tsx` | both test files |
| Test conversations, transcripts only when recording allows | Scripted replies, labelled as such: no model is called. They come from fixed rules over the configuration: hours, knowledge matched by keyword, questions in order, first open slot by the booking rules in the client's time zone, and escalation (transfer inside hours, otherwise take a message). Each test goes through the fixture voice adapter as signed `call.started`/`call.analyzed`/`call.ended` webhooks, with `transferToHuman` when it applies, and the transcript is read back from the adapter. The transcript is stored only when recording is on. Recording is off by default, and turning it on needs the owner, a fresh step-up and a disclosure text (OT-LEGAL-02). Stored transcripts are cleared after the retention period when the receptionist is next opened | service.ts | both test files |
| Provider comparison, no provider chosen | Copied from `docs/crm/research/voice-receptionist.md` §2 into `voice-comparison.ts`, with `verified: false`. Every value is labelled unverified, and no provider is chosen | `.../automation/voice-comparison.ts` | both test files |
| Backend: Environments | Staging and production records per project: https URL, status, last deploy and note. Editing is for the owner or a manager. Health checks run behind an interface: the fixture checker sends no request and is always labelled as a fixture. The HTTP checker runs only when `OPS_FLAG_BACKEND_HTTP_HEALTH` is on outside fixture or test mode; it accepts public https only (no IPs or internal hosts) and does not follow redirects | `server/ops/studio-tools/backend/{service,health}.ts`, `backend.ts`, `ops-app/src/studio/tools/backend.tsx` | both test files |
| Infrastructure and Testing checklists | Template items: hosting, domains, database, storage and security; functional, security, errors and readiness. Teams can add custom items. A done, passed or failed result needs evidence (enforced by the server and a DB check); an evidence https link is optional. A summary counts only recorded results | `backend/templates.ts`, service.ts | both test files |
| Integrations, grouped and scoped to what was purchased | Three groups: Commerce & payments, Website & infrastructure, Business systems. An integration appears only when it matches the purchased scope: the accepted proposal option's catalog services (code, name, family) and installed automation modules (including their required connectors). The reason for each match is shown. The owner or a manager can add another integration with a reason (audited). Steps show links, a delegate/assisted/manual label and owner-only blockers (identity, bank, legal, access, spend); only the owner can confirm a blocker step. Progress comes from recorded steps. Steps use switches | templates.ts, service.ts, backend.tsx | both test files |
| Cost management | Owner only. Shows client-allocated expenses (Finance → Expenses), recorded agent-run costs for the project and automation test-run costs. Anything not present reads "Not recorded" | service.ts | `ws-e.test.ts` |
| Global Backend dashboard | System health counts: live passing, live failing, fixture only, not checked. Active builds come from open backend tasks (`ops.task_department`), test progress per project from recorded results, and an attention list covers failing health, failed checks and blocked backend jobs. Everything is client-scoped | service.ts, backend.tsx | both test files |
| Global Automation dashboard | Live counts of running, testing, blocked, paused and draft workflows from their stored states, a category breakdown and an attention list (blocked, open revisions, taken over) | service.ts, automation.tsx | both test files |

**Scope and audit.** Every route checks scope with `projectScope`, which uses `assertClientAccess`: another organization, or a project without access, gets a 404. Role refusals are 403 and are audited as `denied`, and every write is audited (`automation.*`, `receptionist.*`, `backend.*`). A client-portal login is refused.

## Assumptions

- Workflows and the receptionist belong to a project, the unit the Studio department page uses (the client comes from the project).
- In run 2, "running" means the owner confirmed that a tested version is deployed elsewhere. The app has no live workflow engine.
- Testing progress counts the 10 template items plus custom items, minus those marked not applicable.
- The integration step texts and vendor links are general guidance. They are labelled unverified, because no vendor page was opened.
- On the business-hours form, one window per day can be edited, although the schema allows up to three.

## Shared-file edits

None. All code is in my own files and folders, migration `0040_*`, and `tests/ops/ws-e.test.ts` and `tests/ops/browser-ws-e.test.ts`.

## Test results

- `tests/ops/ws-e.test.ts`: 17 passed.
- `tests/ops/browser-ws-e.test.ts`: 8 passed (390×844 and 1280×800, axe wcag2a/aa/21aa, no sideways scroll, keyboard).
- `migrations.test.ts`, `studio.test.ts`, `connectors.test.ts` (regression): passed (42 total with ws-e).
- Both `tsc` configs are clean. `npm run lint` has 0 errors and no warnings in the new files.

## What is left and why

- **Live execution of workflows (code):** there is no workflow runtime. That needs a runtime or deployment target, which the owner chooses on the automation platform integration (spend). Until then, "running" is an owner-confirmed state.
- **Voice vendor (owner):** D-37 decision, verification (OT-NET-01) and counsel review of recording (OT-LEGAL-02). Until a vendor is approved, test conversations stay scripted and on the fixture.
- **Live health checks (owner):** set `OPS_FLAG_BACKEND_HTTP_HEALTH=1` in a non-fixture deployment. DNS-rebinding protection beyond the hostname checks is not implemented.
- **Client Development view (code, not in this task's list):** the files, code and repo activity view from §7 Backend is not built.
- **Transcript retention (code):** clearing happens when the receptionist is opened, not on a scheduled job.
- **Canvas (code):** in a narrow column the canvas fits the whole graph, so labels are small. Use Zoom, or the list view.
