# Issue #105: iOS 26 Liquid Glass, Light (Direction A) + Obsidian Dark (Direction B)

Date: Dec 21, 2026. Branch `claude/ios26-liquid-glass-105`, from `main` at 69fbc18.
Status: draft PR. Not merged, not deployed. No database migration.

## What changed

| Area | File(s) | What |
|---|---|---|
| Tokens | `ops-app/src/ui/tokens-ios26.css` | The exact `tokens-ios26.css` from #105, unedited. |
| Theme switching | `ops-app/public/theme-boot.js`, `ops-app/index.html`, `ops-app/src/ui/theme.ts` | Auto follows `prefers-color-scheme` live. The Light or Dark override sets `<html data-theme>` and is saved in `localStorage` under `mbm-theme` (`auto`, `light` or `dark`). Two `theme-color` tags (`#E6EEF9` / `#06070A`) follow forced overrides and are restored for Auto. `viewport-fit=cover` was already set; `color-scheme` is now `light dark`. |
| Boot script | `public/theme-boot.js` | The ops CSP allows only same-origin scripts (`script-src 'self'`), so the spec's inline `<head>` snippet is shipped as a tiny synchronous file loaded from `<head>` instead. Same effect: the override is applied before first paint. |
| Auto / Light / Dark control | `ui/home.tsx` (`AppearanceControl`) | Three filter pills in the profile menu (opened from the initials avatar pill). Applies immediately, no reload. |
| Shared primitives + older layers | `ops-app/src/ui/glass.css` (imported last by `ops.tsx`) | Points `tokens.css` (`--ink`, `--surface`…), `home.css` (`--m-*`) and Outreach at the `--mbm-*` tokens. Adds glass cards, glass dialogs and sheets, nav pills, the floating tab bar, the desktop glass rail, the action dock, CTA, score, tags, filters, rings, initials tiles and the status pill. Status text colours use `light-dark()`: the existing AA-checked light values in Light and the token values in Dark. |
| Shell | `ui/home.tsx` | A floating glass tab bar with exactly **Home, Calls, Email, Leads** on phone and iPad. On 1100px and up, the sidebar becomes a floating glass left rail with the same four tabs above the full section list. The tab bar is hidden on the Lead Card, where the dock shows. The avatar pill shows initials. Every other section stays in the menu and the rail. |
| Layout threshold | `ui/home.tsx` | Automatic now picks the desktop layout from **1100px** (was 700px), so iPad gets the centered column (max 560px) with the floating tab bar (§5). The Settings → Layout override (Automatic / Mobile / Desktop) is unchanged. |
| Home | `ui/today.tsx`, `ui/dashboard.tsx` | A Today block under the greeting: **Today's progress** rings, the call queue status pill, **Start / Continue Calling Queue**, **Cold Email Drafts**, and **Up next in queue**. The approved sections below it are unchanged. |
| Lead Card | `outreach/workspace.tsx` | A centered hero (68px initials tile, 30px name, score chip that turns amber at 85+), a glass phone bar that dials `tel:` with the round emerald button, and the floating **action dock**. |
| Every other screen | CSS only | `--m-*`, `--ink*` and `--surface*` now resolve to the tokens. Hard-coded white or grey surfaces and ink fills in ops CSS were replaced with tokens. The client portal, questionnaire and pay pages (`styles.css`, `portal-home.css`, `questionnaire-flow.css`, `project-updates.css`) are untouched. |

### Where the real app differs from the mockup (owner questions)
These are not built as fake controls. Each uses the closest feature that already exists.

1. **Dock: "Send $250 Link" and "Book Mockup"** do not exist on `main`. The dock has **Skip** (the session's next prospect), **Call** (`tel:`) and **Book meeting** (opens the existing *Meeting booked* form). If you want a $250 pay link sent from the Lead Card, or a "Book Mockup" step, those are new features. Tell me how each should work and I'll build them.
2. **Email tab / Cold Email "Today's Batch"**: the 100/day curated batch with **Approve & Queue Batch** is part of draft PR #104 (Growth Engine), not `main`. Until #104 lands, the Email tab opens *Business prospecting*, where outreach email drafts wait for approval.
3. **Rings**: *Calls* is real progress (calls made against the daily goal). On `main` there is no daily email target and no pipeline target. The second and third rings therefore show **Email drafts** (waiting for approval) and **Revenue MTD**, each with an empty track instead of an invented goal. #104's sends and targets can fill them later.
4. **Call Queue**: the queue page keeps its existing sections (session controls, Approved Leads folders, Approvals, Booked meetings), now in glass. Two parts of the mockup need new queue features: the filter pills (*All · No Website · Score 75+*) and swipe-to-skip.
5. **Lead Notes (#93/#87)** are not on `main`. They live in draft PR #93 with migration 0050, which has not been applied. #105 says to stop if a migration seems needed, so Notes are not ported here. Once #93 lands, its Notes card picks up this look through the shared tokens; a small class mapping may still be needed.
6. **Desktop Calls split view** (queue left, Lead Card right): not done. On desktop, Calls and the Lead Card are glass pages under the left rail.

## Kept as is
- **7-day sliding session (#91):** no auth or session code changed.
- Call queue ordering, outcomes, booking, Do not contact, autopilot, scoring and email draft approval keep their behavior and copy. The Lead Card keeps every control it had, plus the dock. The only exception is *Skip*, which moved from the header to the dock.

## Verification
- `tests/ops/browser-ios26.test.ts` (new, 7 tests):
  - **Theme contract:**
    - Auto follows the OS live: emulated light → dark → light changes the canvas with no reload.
    - The override beats the OS setting.
    - The choice persists in `mbm-theme` and is applied before the app's JavaScript runs. The test holds `/assets/*.js` and checks that `<html data-theme>` and the forced `theme-color` are already set while `#root` is empty.
    - Going back to Auto restores the media-specific colors.
  - **Screens, in Light and Dark at 390 and 1440:**
    - Exactly **Home, Calls, Email, Leads** in the tab bar or rail, with the right tab marked current.
    - On the Lead Card, no tab bar and a dock reading *Skip · Call · Book meeting*.
    - Bottom padding clears the bar or dock.
    - No sideways scroll.
    - **axe wcag2a/aa/21aa with no violations in either mode.**
  - **375 and 393 px:** no sideways clipping on the four mockup screens.
  - **Partner Login:** light and dark.
- Updated existing tests for the new iPad layout: `browser-screens` (layout switches at 1100px) and `browser` (iPad portrait shows the tab bar).
- Full suite: see the PR for counts.
- `npm run typecheck` and `npm run lint` (oxlint): 0 errors.

## Screenshots
In `screens/`: `{home,calls,leadcard,email,leads,outreach,billing,team,analytics,studio}-{light,dark}-{390,1440}.png`, `login-{light,dark}-{390,1440}.png` and `appearance-control-{dark,light}-390.png`. Desktop shots are downscaled 2×, and all are palette-compressed.

## Alignment with draft PR #104 (Growth Engine + CEO home)
- #104 adds a `ceo` slot to `Dashboard` right after the metrics; #105 adds a `today` slot right after the greeting. Both edit `ui/dashboard.tsx`, `ui/home.tsx`, `ops.tsx` and `outreach/index.tsx`/`channels.tsx`. Expect small, mechanical merge conflicts.
- #104's `growth.css` uses the `--m-*` home tokens, so it inherits Light and Dark automatically. Its explicit desktop grid-row shift (`.has-ceo`) has to combine with #105's `:has(> .mbm-today)` shift (one more row).
- Once #104 lands, point the **Email** tab at its batch approval screen, and feed the Email and Pipeline rings from its counts.
