# G1 evidence: one-question-at-a-time questionnaire and phone entry (brief §6, MB-6.6 / MB-6.7)

Branch: this worktree's branch, reset to `origin/claude/new-session-y02hvu` (bf6f0fb) before work.
Migration **0034_questionnaire_flow** (+ down). No other migration number used.

Tests:
- `tests/ops/questionnaire-flow.test.ts`: 5 integration tests (autosave + resume position,
  palette normalization and refusals, uploads incl. rejected MIME / content mismatch / oversize /
  wrong question / foreign file id, guest token scope, team entry authorized + audited + same
  submission and stage, other-org 404, unpublished version, required answers).
- `tests/ops/browser-questionnaire.test.ts`: 4 browser tests on port 3208 (client link and team
  entry, each at 390x844 and 1280x800; axe wcag2a/aa/21aa on every step shown, no sideways
  scroll, keyboard Enter/Tab/Back, focus on each new question, resume after reload, review,
  submit). Screenshots: `test-results/questionnaire/*.png` (regenerated, not committed).
- Existing suites re-run green: `browser.test.ts`, `browser-studio.test.ts`, `lifecycle.test.ts`,
  `studio.test.ts`, `migrations.test.ts`, `adaptive.test.ts`, `portal-v2.test.ts`, `storage.test.ts`
  and every other non-browser `tests/ops` file. Both tsc configs clean; lint 0 errors.

## Requirement map

| Req | Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|---|
| MB-6.7 | One clear question at a time, progress, Back/Next | implemented | `ops-app/src/questionnaire-flow.tsx` (`QuestionFlow`), `questionnaire-flow.css`, `ops-app/questionnaire.html`, `ops-app/src/questionnaire-page.tsx` | browser "client link …" (390, 1280) | none |
| MB-6.7 | Server-side autosave; resume on reload / another device | implemented (answers + `resume_key` on the submission) | `questionnaires.ts` `guestAutosave(…, at)`, `guestLoad`; route `POST /api/q/:token/save` | flow "guest autosave…"; browser resume after reload | none |
| MB-6.7 | Keyboard and screen reader | implemented: each question is a form (Enter = Next, Ctrl/Cmd+Enter in long text), heading focused on every move, inputs labelled by the question, help/error via `aria-describedby`, `role=alert` errors, labelled progressbar with text value, polite save status, review "Edit answer: <question>" | `questionnaire-flow.tsx` | browser (keyboard, focus, axe) | none |
| MB-6.7 | Phone first | implemented (single column, 48px controls, no sideways scroll at 390) | `questionnaire-flow.css` | browser 390x844 | none |
| MB-6.7 | Color palette question (pick or enter brand colors; never color-only) | implemented: 17 named swatches (text name + hex as accessible name, `aria-pressed`), own hex code with native picker, "Not sure yet", up to 8; compatible combinations computed from the latest color and a short visual sample (contrast-safe button text) | `questionnaire-flow.tsx` `Palette`; server `normalizePalette` | flow (normalize, invalid, >8); browser palette + axe | review the preset list / names |
| MB-6.7 | File upload question (logo / photos), private storage, images/PDF, size cap | implemented: PNG/JPEG/WebP/PDF only, checked against the file's own bytes, 5 MB (same cap as portal attachments), 6 per question, 30 per questionnaire; stored by key via `providers.storage` (no URL); answer may only name files uploaded to that submission and question | `questionnaires.ts` `storeQuestionFile`, `checkFileAnswers`, `guestUpload`; route `POST /api/q/:token/files`; `questionnaire_files` | flow "uploads…", "guest token…"; browser upload | none |
| MB-6.7 | Existing semantics and validation intact; same submit | implemented: `cleanAnswers` (unknown keys dropped), `required`, idempotent submit, event + analysis job unchanged; `/api/q/:token`, `/autosave`, `/submit` routes untouched | `questionnaires.ts` | lifecycle.test (unchanged, green); flow tests | none |
| MB-6.7 | Brand colors + uploads in a real questionnaire | implemented: system template `client-onboarding` v1 (website audit set + `brandColors`, `logo`, `photos` before the contact question), published in every org on first use | `questionnaires.ts` `ensureOnboardingTemplate`; `onboarding-flow.ts` `profile` | flow + browser use it | choose it when reviewing a client's questionnaire |
| MB-6.6 | Manual phone entry of the SAME questionnaire on the onboarding profile | implemented: "Fill in during a call" card, any published version (default Client onboarding), one question at a time, resumable draft (Continue), uploads, files list with private download | `ops-app/src/onboarding/phone-entry.tsx`, `onboarding.tsx`; `server/ops/questionnaire-entry.ts`; routes in `questionnaire-flow-routes.ts` | flow "team entry…"; browser "team entry…" (390, 1280) | none |
| MB-6.6 | Recorded as entered by that member (audited) | implemented: `entry_channel='team'`, `entered_by`; audit `questionnaire.team_entry_start`, `…_save` (question keys only, no values), `questionnaire.file_upload`, `questionnaire.submit` (`channel: team`, `entered_by`), `questionnaire.file_download` | `questionnaire-entry.ts` | flow (audit rows and actors) | none |
| MB-6.6 | Same submission, stage derives normally | implemented: row in `questionnaire_submissions` (status submitted), same `questionnaire.submitted` event and `questionnaire.analyze` job; profile shows "Entered during a call by …" | `questionnaire-entry.ts` `submitEntry` | flow (stage done, event, job); browser (stage check) | none |
| Rules | Server-side authorization | guest: token only reaches its own link's submission and files (foreign file ids refused; no download route for guests); team: owner/manager/staff + `assertClientAccess` on every call (staff only for granted clients; other org/company 404) | `questionnaire-entry.ts`, `questionnaires.ts` | flow tests | none |
| §6 | Old links (`portal.html#/q/<token>`) one at a time | **not changed** (portal files are outside G1): links made before G1 keep the old all-on-one-page form; new links point to `questionnaire.html#/q/<token>` | — | `browser.test.ts` guest test (unchanged, green) | replace the portal's `Questionnaire` with `GuestQuestionnaire` (one import + one line in `portal.tsx`) when the portal owner agrees |
| §6 | Owner-built versions using palette/upload | not available via API: `POST /api/questionnaires` type enum lives in `app.ts` (edit limit) | — | — | add `'palette','upload'` to that enum (one line in `app.ts`) |

## Assumptions (owner asleep, documented instead of asked)

- "Required if" semantics belong to the adaptive questionnaire (`adaptive.ts`), which is left
  untouched; link questionnaires keep their `required` flag rule. Neither changed.
- The SAME questionnaire = the same published version the client gets by link, not the adaptive
  modules. One team entry per profile and version (unique index); it is a draft until submitted.
- `entered_by` is the member who last saved/submitted; every save and the submit are audited with
  their actor, so earlier contributors remain visible in the audit log.
- Resume: the position is saved with each answer change immediately, and position-only moves after
  a 1.2 s pause (quick Next presses cost one request, keeping the 60/min guest limiter safe).
- Removing a file from an answer only unlinks it; the stored object and its row remain (private,
  audited) for the team. No delete was added.
- Palette answers are stored as text `#RRGGBB, #RRGGBB` (or `Not sure`) so the existing analyzer
  and staff views read them without changes; upload answers are file ids.
- The client page is a separate entry (`questionnaire.html`), light theme, MBM wordmark, no account.
  `ops.tsx` line 611 builds `origin + url` while `url` is already absolute (pre-existing; not touched).

## Shared-file edits

- `server/ops/app.ts`: one import + `registerQuestionnaireFlowRoutes(route, db, guestGuard);`
  after `registerLieRoutes`.
- `server/ops/questionnaires.ts`: palette/upload validation, file storage, resume position, the
  `client-onboarding` system template, link URL now `questionnaire.html#/q/<token>`.
- `server/ops/onboarding-flow.ts`: `profile` ensures the two system questionnaires and returns
  `entry_channel` / `entered_by_name` per submission.
- `ops-app/src/onboarding/onboarding.tsx`: import + `<PhoneEntry>` and the note text.
- `vite.ops.config.ts`: `questionnaire.html` build input.
- Not touched: `ops.tsx`, `portal*`, `lie-*`, `team*`, `billing*`, `analytics*`, `studio.ts`,
  `studio-routes.ts`, existing tests.
