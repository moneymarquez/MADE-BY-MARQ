# WS-L: Studio gaps — Design image upload and Backend Client Development (run 2)

**Scope:** the two gaps left by WS-D ("designers cannot upload images") and WS-E ("Client Development view not built"; master brief §7 Backend: "Client Development files/code/repo/agent activity").
**Migration:** `0046_studio_assets_dev` · **Browser port:** 3222

## Requirement map

| Requirement | What was built | Files | Tests |
|---|---|---|---|
| Design Studio direct image upload, new table | `ops.design_assets`: org, client, engagement, optional project, safe filename, mime (PNG/JPEG/WebP), size 1 B–5 MB, sha256, private storage key, note, uploader. Composite FKs `(organization_id, client_id, engagement_id)` → engagements, `(organization_id, client_id, project_id)` → projects, `(organization_id, uploaded_by)` → memberships. Down migration drops it | `ops/db/migrations/0046_studio_assets_dev{,.down}.sql` | `migrations.test.ts` |
| Same sniffing / type / size limits as questionnaire uploads | The questionnaire checks were moved into one exported helper `decodeUpload` (allowed declared type, base64 alphabet, 1 B–5 MB, first bytes must match the declared type) plus `sniffUpload`. Questionnaire uploads and design uploads both call it. The browser's type is never trusted: a text file renamed to `.png` is refused with `content_mismatch`. PDFs and SVGs are refused for designs (`mime`). A limit of 200 images per client is enforced under an advisory lock | `server/ops/questionnaires.ts`, `server/ops/studio-tools/design/assets.ts` | `ws-l.test.ts` (renamed text, PNG declared as JPEG, PDF, SVG, 5 MB + 1), `questionnaire-flow.test.ts` regression |
| StorageProvider, authorized download only | Stored with `ctx.providers.storage.put` under `orgs/<org>/clients/<client>/design-assets/<id>` (the fixture provider in tests). Download is only through `GET /api/studio-tools/design/assets/:id`: internal member, `assertClientAccess`, `attachment`, `private, no-store`, `nosniff` | `assets.ts`, `studio-tools/design.ts` | `ws-l.test.ts` |
| Scope and audit | Upload goes through the design document, so it uses the document's org and `assertClientAccess`. Another org, or a staff member without a grant, gets 404; a client login gets 403. `design.asset_upload` is audited in the transaction; refusals are audited as `denied` with the reason; `design.asset_download` is audited | `assets.ts` | `ws-l.test.ts` |
| Selectable as image sources wherever questionnaire uploads are | The design service's client-image source is now the union of questionnaire images and design assets. The editor's asset list, the "Image" pickers (website image element, layered image layer), the preview render, save validation (`asset_unknown` for another client's image) and Compare references all use it. Picker labels say "client logo", "client photo" or "designer upload" | `design/service.ts`, `Inspector.tsx`, `Editor.tsx` | `ws-l.test.ts`, `browser-ws-l.test.ts` |
| Accessible input, honest errors | Edit tab → "Images": a file input with a visible label "Upload an image" and help text (types, 5 MB, content checked), an optional note, and the server's own error shown in an alert. Uploaded images are listed with a download link | `design/Assets.tsx`, `design.css` | `browser-ws-l.test.ts` (axe, 390/1280) |
| Backend Studio Client Development view | A "Client development" section on the Backend project page, from records only. **Repository:** the recorded URL (who and when), otherwise "No repository connected — connect GitHub in Connectors (OT-CONN-01)". The GitHub connector record from `ops.integration_connectors` (provider_kind or key `github`) is read and its status shown when one exists, otherwise "not registered". Commits and pull requests are explicitly not shown because nothing calls GitHub. **Files and deliverables:** project artifacts with their latest version, status, type, size and agent/user author; the client's design images; the engagement's questionnaire uploads (authorized download links). **Agent activity:** `ops.agent_runs` on the project (agent, task or capability, stage, recorded cost, run time, model, refusal reason) plus totals. Every empty list explains why | `server/ops/studio-tools/backend/development.ts`, `ops-app/src/studio/tools/backend/development.tsx`, `backend.tsx` | `ws-l.test.ts` (empty and populated), `browser-ws-l.test.ts` |
| Record / clear the repository URL | `projects.repository_url` (+ `repository_recorded_by`, `repository_recorded_at`, with an https-only DB check) in 0046. `PUT /api/studio-tools/backend/projects/:id/repository`: owner or manager only (staff get 403, audited `denied`). Only a public https URL is accepted: no credentials, query, fragment, IP or internal host, and it must have a path. Recording is audited as `backend.repository.record` and clearing as `backend.repository.clear`, with from/to values. Saving the same URL again changes nothing | `development.ts`, `studio-tools/backend.ts` | `ws-l.test.ts`, browser |

## Shared-file edits

- `server/ops/questionnaires.ts`: the private `sniff` is now exported as `sniffUpload`. New exported `decodeUpload`, and `storeQuestionFile` calls it. The checks, messages and reason codes are unchanged for questionnaires.
- `server/ops/studio-tools/design/service.ts` (WS-D): client images are the union of questionnaire images and design assets. `getDocument` also returns `upload` limits and per-asset `source/note/uploadedBy/createdAt/size`.
- `server/ops/studio-tools/design.ts`, `server/ops/studio-tools/backend.ts`: new routes.
- `ops-app/src/studio/tools/design/{Editor,Inspector}.tsx`, `design.css`: the uploader is mounted and picker labels updated (the Image picker label is now "Image (client and designer uploads)").
- `ops-app/src/studio/tools/backend.tsx`: renders `<ClientDevelopment/>` after Testing.

## Tests (all run locally)

- `tests/ops/ws-l.test.ts`: 6 passed (upload sniffing and limits, scope and audit, the editor using the image and the cross-client refusal, dev view empty, repository permissions and validation, dev view populated).
- `tests/ops/browser-ws-l.test.ts`: 6 passed at 390×844 and 1280×800, on port 3222, with axe (wcag2a/aa/21aa) and a no-sideways-scroll check. The renamed file is refused in the UI, a real upload is chosen by keyboard selection and the picker and shown in the preview, the empty state is shown with the not-connected text, a manager records a repository (a credentialed URL is refused), and staff see the populated view with no record button.
- Regression: `migrations.test.ts`, `ws-d-design.test.ts`, `ws-e.test.ts`, `questionnaire-flow.test.ts` passed. Together with `ws-l` that is 50 tests in one run. `browser-ws-d` (7), `browser-ws-e` (8) and `browser-questionnaire` (4) passed after `npm run build:ops`.
- `tsc` server and app: clean. `npm run lint`: exit 0, with no new warnings in the new files.

## What is left and why

- **Repository activity (owner, then code):** commits, branches and PRs need a GitHub connector (OT-CONN-01) and a read adapter. Until then the view shows only the recorded URL and the connector record's status.
- **Deleting design images (code):** not built. Saved versions are immutable and may reference an image, so deletion needs a "still used by version N" check first.
- **Artifact downloads in the dev view (code):** there is no team download route for artifact versions yet (only the client release flow). Deliverables are listed with their metadata, not as links.
- An orphaned storage object can remain if the database insert fails after the storage put. This is the same behaviour as questionnaire uploads; no cleanup job exists.
