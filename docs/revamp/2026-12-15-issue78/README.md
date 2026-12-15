# Issue #78: site redesign on main

Branch `claude/new-session-y02hvu` (from main `c953495`). Draft PR only. Nothing deployed.

## The patch

- `madebymarq-redesign.patch`, handed over by the owner: sha256 `4b4616d329aa912072b008322f79013bbdf781c4d1e16e90eb61b50ad841faa5` (matches #78).
- On its stated base `bfffde3` it applies with `git apply --binary` and gives git tree `5ddff0e341132c10bb8009769f175268042017b0`, the preview's tree.
- Main moved to `c953495` since (#79, ops files only; no site file changed), so the same patch applies unchanged on top. It is committed on its own, as received, in the first commit of the PR. The patch file itself is not committed.

## Follow-ups

| #78 | Done | Where | Tests |
|---|---|---|---|
| 1. Update the home page test | Yes | `tests/content.test.ts`: nav is Work / Services / Learn / About; the old closing line is gone from Home; the footer has "Turn your idea into a sellable reality.", `Launch my idea` to `#/launch`, "Find your bottleneck" and a real Learn link; no `$` prices | `content.test.ts` |
| 2. Backend instead of mailto | Yes | `POST /api/launch` and `POST /api/newsletter` in `worker/router.ts` → `worker/handlers/signup.ts`, checked by `worker/lib/launch.ts`. Same path as audits: saved in Supabase (`launch_submissions`, `newsletter_signups` in `supabase/schema.sql`), then Cristopher is emailed through Resend. Pages: `src/pages/Launch.tsx`, `src/pages/Learn.tsx`, `src/signupApi.ts` | `signup.test.ts`, `disabled.test.ts` |
| 3. `INSTAGRAM_URL` stays empty | Yes | `src/config.ts` unchanged; footer shows "Instagram · Soon" | `content.test.ts` |
| 4. Never mention Sandy, Utah | Yes | Removed by the patch; two leftover code comments (`worker/lib/scheduling.ts`, `wrangler.jsonc`) also reworded | `content.test.ts` scans `src/`, `index.html`, `public/` |

### How the two forms behave

- **`#/launch`**: answers are saved on the device first (localStorage, as before), then sent with a per-visit `submissionId`, so a retry never saves twice. Sent → "Your answers reached me." Refused by the server (400) → the field is marked and the message shown. Backend off, down or unreachable → the email fallback screen with the prefilled `mailto:`.
- **Newsletter (`#jr-email`)**: a real submit with inline states: sending, "You're on the list", a bad email, or the server's message when signup is off or down. Signing up twice is not an error.
- Both forms have a hidden honeypot field; a filled one is answered like a person and nothing is saved.
- Nothing is ever sent to the visitor: no confirmation email and no newsletter issue. Cristopher gets one notification per new submission or signup (escaped HTML), only when `RESEND_API_KEY`, `RESEND_FROM_EMAIL` (and optionally `NOTIFY_EMAIL`) are set.
- With `BACKEND_MODE=disabled` (staging today) both routes answer 503 with their own message and make no outbound call, so the pages use the email fallback.

## Deploy notes (owner)

Not deployed. When approved:

1. Run `supabase/schema.sql` again in the Supabase SQL editor. It only adds what is missing (`launch_submissions`, `newsletter_signups`).
2. Deploy as usual. With `BACKEND_MODE=live`, the forms save and notify; otherwise they fall back to email.
3. Rollback: redeploy the previous image. The two tables can stay; nothing else reads them.

## Checks

- Browser check of the built site (server in disabled mode) at 1440px and 390px: Home, Services and a service modal, `#/launch` (email fallback, sent and refused states), `#/learn`, `#/learn/ai-clicks-go-to-websites`, newsletter (off and sent). No horizontal overflow, no "Sandy", no `$` prices on any page, no script errors.
- Screens: `screens/` (fixture data; the sent states use a mocked API response).
