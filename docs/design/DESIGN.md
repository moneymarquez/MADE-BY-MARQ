# Made by Marq ops: design reference for the iOS-style redesign

**Scope:** GitHub issues #85 (epic), #86 (tokens and components), #87 (review card + Notes), #88 (Showcase in the review-card layout), #89 (Partner Login), #90 (rollout to the rest of ops). Repo `moneymarquez/MADE-BY-MARQ`, checked at `main` @ `5b56bf1`.

**Source of truth, in this order:**
1. The approved mockup HTML/CSS in `mockups/` (pixel-identical copies of the files that produced the PNGs; verified by re-rendering).
2. The approved PNGs in `mockups/`.
3. This document, which transcribes 1 and 2.
4. The issue text.

If this document and the mockup code ever disagree, **follow the mockup code**. If something is still unclear, list it in the PR instead of inventing a design.

| Mockup | HTML | PNG | Canvas |
|---|---|---|---|
| Review card, mobile viewport | `mockups/review-mobile.html` | `mockups/a-review-mobile.png` (780×1688 = 390×844 @2x) | 390×844, bottom bar fixed, content clipped |
| Review card, mobile full page | `mockups/review-mobile-full.html` | `mockups/a-review-mobile-full.png` (780×1946) | 390 wide, whole card |
| Review card, desktop | `mockups/review-desktop.html` | `mockups/a-review-desktop.png` (2880×1800 = 1440×900 @2x) | 1440×900 |
| Showcase, mobile | `mockups/showcase-mobile.html` | `mockups/b-showcase-mobile.png` (780×3242) | 390 wide, whole page |
| Showcase, desktop | `mockups/showcase-desktop.html` | `mockups/b-showcase-desktop.png` (2880×2618) | 1440 wide, whole page |
| Partner Login, mobile | `mockups/partner-login-mobile.html` | `mockups/c-partner-login-mobile.png` (780×1688) | 390×844 |

**Ignore** anything with "black and white", "bw" or "tiles" in its name, and the `review-*-before-notes.html` files. Those are rejected or earlier drafts (the owner: *"The black and white"*, *"I want the showcase to be what i just sent you"*).

**The status bar** (9:41, signal, Wi-Fi, battery, 54px tall) in the mobile mockups is only a phone frame for the picture. **Do not build it.** On a real phone the iOS status bar / safe area sits there.

---

## 1. Principles

- **Apple / iOS look**, modeled on apple.com product pages and iOS Settings: light gray page, white rounded cards and inset grouped lists, SF system type, large bold titles, small gray uppercase section headers, hairline separators, restrained color.
- **Informational, not salesy.** The lead card shows what the owner needs to decide and to call: who the business is, the phone number big, why to call, the problems found, what's working. Plain, short copy. No hype, no filler, no marketing headlines.
- **The phone number is obvious**: large, formatted with parentheses, e.g. **(480) 818-4516**, next to a green Call button. Never small text.
- **Problems are shown**: "Problems found" is a list with colored icons and Source links.
- **The owner can write on the lead card**: a Notes field that saves.
- **One flow for the whole app.** The owner: *"We need to make the whole web app have this exact flow"* and *"I love how that looks."* Every ops screen follows the review card's look.
- **Showcase = review card layout.** Same header, phone block, Notes, Why call, Problems found and What's working, then the remaining showcase data as the same inset lists.

---

## 2. Design tokens

All values are copied from the mockup CSS (`base.css` plus each file's `<style>`). Also provided as `tokens.css`.

### 2.1 Color

| Token | Value | Where it is used in the mockups |
|---|---|---|
| Page background `--bg` | `#F2F2F7` | Every screen |
| Card `--card` | `#FFFFFF` | Lists, cards, phone block, Notes box, Reject button |
| Primary label `--label` | `#000000` (#000) | Business name, row titles, phone number, Notes text, login labels |
| Strong dark | `#1C1C1E` | Approve / Continue buttons, selected toolbar tab, pill text, Reject text |
| Secondary label `--secondary` | `rgba(60,60,67,.6)` | Eyebrow, meta line, section headers, Notes header and status, row subtitles, right-side values, keyboard hints, login subtitle and footer |
| Tertiary `--tertiary` | `rgba(60,60,67,.3)` | Login placeholders, disclosure chevron |
| Separator `--sep` | `rgba(60,60,67,.16)`, 0.5px | Hairlines between rows, top/bottom bar edges |
| Fill `--fill` | `rgba(120,120,128,.12)` | Quick win pill, toolbar buttons |
| Blue `--blue` | `#007AFF` | Links, website link, Source, back chevron, Close / Roadmap nav actions, Forgot password |
| Green `--green` | `#34C759` | Call button, What's working icon tiles and check circles |
| Red `--red` | `#FF3B30` | Severe problem icon tiles (No online booking, No tap-to-call) |
| Orange `--orange` | `#FF9500` | Lesser problem icon tiles (No hours shown, No social links, No service area listed) |
| White on fills | `#fff` | Button labels on dark, glyphs on colored tiles and Call button |

No other colors appear. The current ops theme (cream `#fff7e6`, gold `#f4b63d`, Fraunces) is replaced inside ops.

### 2.2 Outlines, bars, shadows

| Item | Value |
|---|---|
| Secondary button (Reject) outline | `box-shadow: inset 0 0 0 1px rgba(60,60,67,.14)` on `#fff` |
| Notes box outline | `box-shadow: inset 0 0 0 1px rgba(60,60,67,.08)` on `#fff` |
| Desktop top bar | `background: rgba(255,255,255,.8)`, `border-bottom: .5px solid var(--sep)` |
| Desktop bottom action bar | `background: rgba(242,242,247,.9)`, `border-top: .5px solid var(--sep)` |
| Mobile bottom action bar | `background: rgba(242,242,247,.92)`, `border-top: .5px solid var(--sep)` |
| Drop shadows | **None.** No mockup uses a drop shadow. |
| Blur | **None.** No mockup uses `backdrop-filter`. Bars are translucent colors only. |

### 2.3 Type

Font stack (everything): `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Inter", system-ui, sans-serif`.
Base: `-webkit-font-smoothing: antialiased`; `letter-spacing: -0.01em` on `html, body`. No serif display font in ops.

Where a line-height is not listed, the mockup leaves it at `normal`.

| Role | Mobile (390) | Desktop (1440) |
|---|---|---|
| Large title (business name) | 34px / 41px, 700, -0.022em | 52px / 58px, 700, -0.025em |
| Phone number | 32px / 38px, 600, -0.02em, tabular-nums | 46px / 54px, 600, -0.025em, tabular-nums |
| Why call sentence | 17px / 22px, 400, -0.012em | 21px / 29px, 400, -0.014em |
| Why call label | 13px, 600, uppercase, .02em, secondary | 13px, 600, uppercase, .03em, secondary |
| Eyebrow (category · city, state) | 13px, 500, secondary | 15px, 500, secondary |
| Meta line (county · found, position) | 13px, 400, secondary; position uses tabular-nums | 14px, 400, secondary |
| Pill | 13px, 600, `#1C1C1E` | 14px, 600, `#1C1C1E` |
| Phone block label | 13px, 500, secondary | 14px, 500, secondary |
| Phone block website link | 13px, blue | 15px, blue |
| Section header | 13px, 400, uppercase, .01em, secondary; count 400 | 13px, 600, uppercase, .03em, secondary; count 600 |
| Notes header label / status | 13px, 400, uppercase label (.01em); status not uppercase, secondary | 13px, 600, uppercase label (.03em); status 400, no uppercase, letter-spacing 0 |
| Notes text | 16px / 21px, -0.012em | 17px / 24px, -0.012em |
| Row title | 16px / 20px, 500, -0.012em | 17px / 22px, 500, -0.012em |
| Row subtitle | 13px / 16px, secondary | 14px / 18px, secondary |
| Row trailing value | 16px, secondary (links blue) | 16px, secondary (links blue) |
| Source link | 14px, blue | 15px, blue |
| What's working grid item (mobile) | 15px, 500, -0.012em | n/a (desktop uses rows) |
| Info list row (Owner / Website, desktop) | n/a | 16px; value secondary, link blue |
| Mobile nav bar title / actions | 17px; title 600; actions blue 400 | n/a |
| Desktop top bar title / subtitle | n/a | title 17px / 20px, 600; subtitle 12px, secondary |
| Desktop toolbar button / tab | n/a | 15px, 500 |
| Desktop back link | n/a | 17px, blue |
| Button label (Reject / Approve / Continue) | 17px, 600 | 17px, 600 |
| Desktop keyboard hints | n/a | 13px, secondary |
| Footnote under a list (Social media) | 12px, secondary | 13px, secondary |
| Login title | 28px, 700, -0.02em, centered | same (no desktop login mockup) |
| Login subtitle | 15px, secondary | same |
| Login field label / placeholder / input | 17px | same |
| Login Forgot password | 15px, blue | same |
| Login footer | 13px, secondary | same |

### 2.4 Spacing (as used)

Mobile: 2, 3, 4, 6, 7, 8, 10, 12, 14, 16, 18, 20, 22 (px). Desktop: 2, 4, 6, 8, 10, 14, 16, 18, 22, 24, 26, 28, 32, 40, 48, 56, 64, 80 (px).
Use only these values for new spacing in ops. Gutters: **16px** for lists/cards/phone/Notes, **20px** for header and Why call text on mobile. Desktop content column padding: 80px inside a 1360px max-width wrapper (content starts 120px from each edge at 1440).

### 2.5 Radii

| Element | Mobile | Desktop |
|---|---|---|
| Inset grouped list, What's working card, login group | 12px | 14px |
| Notes box | 12px | 14px |
| Phone block | 16px | 18px |
| Info list (Owner / Website) | n/a | 14px |
| Buttons (Reject, Approve, Continue) | 14px | 14px |
| Row icon tile | 7px | 8px |
| Pill, check circle, mobile Call button | 999px / 50% | 999px / 50% |
| Desktop Call pill | n/a | 28px |
| Toolbar button | n/a | 9px |

### 2.6 Breakpoints

The mockups are fixed canvases (390 and 1440) with **no `@media` rules**. See §9 for the recommended switch point and how to handle widths in between.

### 2.7 Motion

The mockups define **no transitions or animations**. Keep the existing swipe drag feedback in Review mode (`translateX` / rotate on the card) and the existing `prefers-reduced-motion` rules in `outreach.css`. Don't add new animations.

### 2.8 Ready-to-paste tokens

See `tokens.css` (same values, mobile as base, desktop overrides in a `min-width` block).

---

## 3. Components

Measurements are from the mockup CSS and verified against the rendered layout.

### 3.1 Inset grouped list

- White (`#fff`), `overflow: hidden`. Radius **12** mobile / **14** desktop.
- Mobile: side margin 16 (list is 358 wide at 390).
- Section header above it (`.sec h2`): small uppercase secondary label, optional count on the right (`<b>`). Padding `0 16px 7px` mobile / `0 18px 8px` desktop.
- Section wrapper `.sec`: `margin: 14px 16px 0` mobile. Desktop: `.sec + .sec { margin-top: 28px }`, and in the Showcase left column `.left .sec { margin-top: 28px }`.

### 3.2 List row

Anatomy: [optional icon tile] [text block: title + optional subtitle] …… [optional trailing: Source link, value, link value, chevron].

| | Mobile | Desktop |
|---|---|---|
| Height | 44px fixed in Review; `height:auto; min-height:44px; padding-top/bottom: 8px` in Showcase | 62px (Problems / What's working); left-column Showcase rows `min-height: 52px`, padding 10px top/bottom |
| Horizontal padding | 16px | 18px |
| Gap between parts | 12px | 14px |
| Separator | `.row + .row::before`: 0.5px `--sep`, from left inset to right edge 0 | same |
| Separator inset, rows with icon tiles | 58px | 64px |
| Separator inset, rows without icons | 16px | 18px |

Text block: `flex: 1; min-width: 0`. Title `.a`, subtitle `.b` with `margin-top: 1px`.
Trailing value `.val`: secondary, `flex: none`. Link title `.tx .a.link` and link value `.val.link`: blue; `.val.link` is inline-flex with the external-link icon (gap 1 mobile / 2 desktop; icon 14 / 15px).
Disclosure chevron `.chev`: right-pointing chevron, `--tertiary`, 15px mobile / 16px desktop.

### 3.3 Row icon tile

- Rounded square, **30×30 radius 7** mobile / **32×32 radius 8** desktop, `flex: none`.
- White glyph centered: **19px** mobile / **20px** desktop. Stroke icons use `stroke: #fff`, stroke-width 2, round caps/joins; the star is filled white.
- Colors: `.red` = `#FF3B30`, `.org` = `#FF9500`, `.grn` = `#34C759`.
- Icon per row in the mockups: No online booking = calendar-x (red); No tap-to-call = phone (red); No hours shown = clock (orange); No social links = share nodes (orange); No service area listed = map pin (orange); Site loads = globe (green); Mobile layout = phone (green); HTTPS = lock (green); rating = star (green). SVG paths are in the mockup files' icon script.

### 3.4 Source link

- Text "Source" + external-link arrow icon (↗ style: `M8 16L16 8M9.5 8H16v6.5`), blue, `flex: none`.
- 14px, icon 14px, gap 1 mobile; 15px, icon 15px, gap 2 desktop.
- Shown only on rows that have a source URL today (in the mockup: No online booking and No service area listed; Reviews & reputation first row). Keep each existing Source URL and `target="_blank" rel="noopener noreferrer"`.

### 3.5 Phone block (big phone number + Call)

Card with the label, the number, the website link, and the Call button on the right (`display:flex; align-items:center; justify-content:space-between`).

| | Mobile | Desktop |
|---|---|---|
| Card | `margin: 12px 16px 0`, radius 16, `padding: 14px 16px 14px 18px`; rendered 358×101 | `margin-top: 32px`, radius 18, `padding: 22px 24px 22px 26px`; rendered 520×140 |
| Label | "Business phone · Owner unknown", 13px 500 secondary | "Business phone", 14px 500 secondary |
| Number | **(480) 818-4516**, 32/38, 600, -0.02em, tabular-nums, `margin-top: 1px` | 46/54, 600, -0.025em, tabular-nums, `margin-top: 2px` |
| Website link | 13px blue + 13px external icon, gap 2, `margin-top: 2px` | 15px blue + 15px icon, gap 3, `margin-top: 4px` |
| Call button | **56×56 circle**, green, white handset **28px** | **pill 56 high, radius 28**, green, `padding: 0 22px 0 18px`, gap 9, handset 24px + "Call" 17px 600 white; rendered 104×56 |

- Number format is always `(AAA) PPP-LLLL` with parentheses, a space after the closing parenthesis, and a hyphen. `formatPhone()` in `server/ops/lie-model.ts` already returns this form.
- Call keeps today's `tel:` behavior (call screen: `<a href="tel:{phone}">`).
- If there is no phone, don't invent one; show the existing "None on file" state in the same block, without a Call button.

### 3.6 Notes field

| | Mobile | Desktop |
|---|---|---|
| Placement | Directly under the phone block, above Why call (`.notesec { margin-top: 16px }`) | Left column, under Why call (`.notes { margin-top: 28px }`) |
| Header row | `padding: 0 16px 6px`, 13px secondary uppercase .01em; "Notes" left, status right | `padding: 0 18px 8px`, 13px 600 secondary uppercase .03em; status 400, not uppercase |
| Status text in mockup | "Saved" | "Saved just now" |
| Box | white, radius 12, `min-height: 64px`, `padding: 11px 16px`, 16/21, -0.012em, `box-shadow: inset 0 0 0 1px rgba(60,60,67,.08)` | white, radius 14, `min-height: 88px`, `padding: 14px 18px`, 17/24, same outline |
| Sample content | "Called 12/15, ask for owner after 3pm" | same |

Behavior (#87):
- A real multi-line `<textarea>` (the mockup shows a `div`). Placeholder **"Add a note…"** when empty, placeholder color `--tertiary`.
- Autosave: save on change after a short pause and on blur. Status shows "Saved" / "Saved just now" after a successful save (the mockups show no "saving" text); show a short error if saving fails and keep the typed text.
- The note belongs to the **lead** and is the same note in Review mode and on the Showcase / call screen. It survives reload and the next review.
- No existing storage fits (see #87: `ops.notes` is per CRM client, `approval_note` is per decision, `lie_call_sessions.drafts` is per call session, `lie_call_attempts.notes` is per outcome). A small migration may be added to the repo as a file; **never apply it** on staging or production.
- Typing in Notes must not trigger Review mode shortcuts: the existing key handler already ignores keys from `input`/`textarea`; keep that. Swipe must not start from inside the Notes box while selecting text (existing handler only ignores `button`; exclude the textarea too).

### 3.7 Why call

- Label "Why call" → rendered uppercase **WHY CALL**. Mobile `padding: 12px 20px 0` on the block; desktop `margin-top: 32px`.
- Sentence below, `margin-top: 4px` mobile / 6px desktop. Example: "Their website gives visitors a phone number, but no way to book, text, or request a quote."

### 3.8 Problems found list

- Header "Problems found" + count on the right.
- One inset list; each row = colored icon tile + title + subtitle + optional Source.
- Mockup rows: No online booking (red, Source) / No tap-to-call (red) / No hours shown (orange) / No social links (orange) / No service area listed (orange, Source).
- Severity colors: use red for the severe findings and orange for the rest, as in the mockup. Map real findings to the closest icon; if none fits, use a neutral-looking existing glyph in the same tile. Don't add colors.

### 3.9 What's working

- **Mobile:** one white card, radius 12, `display: grid; grid-template-columns: 1fr 1fr; padding: 6px 0`. Items `.oki`: flex, gap 8, `padding: 7px 16px`, 15px 500, -0.012em, nowrap. Check `.ck`: 18px green circle with white check 11px. Order: Site loads | Mobile layout / HTTPS | 4.6 ★ · 129 reviews. Rendered card 358×78.
- **Desktop:** inset list of rows (62px) with green icon tiles (globe, phone, lock, star) and a right-aligned secondary value: "Yes", "Yes", "Yes", "Google Maps".

### 3.10 Pill (badge)

Quick win and similar rule labels. `border-radius: 999px`, background `rgba(120,120,128,.12)`, color `#1C1C1E`, weight 600.
Mobile: 13px, `padding: 3px 10px` (rendered 81×22). Desktop: 14px, `padding: 4px 11px` (rendered 87×25).
Selected/dark variant (from the Showcase desktop selected tab): background `#1C1C1E`, text `#fff`.

### 3.11 Buttons

| Button | Style |
|---|---|
| Primary (Approve, Continue) | background `#1C1C1E`, text `#fff`, radius 14, 17px 600, centered content, gap 8 between icon and label |
| Secondary (Reject) | background `#fff`, text `#1C1C1E`, `box-shadow: inset 0 0 0 1px rgba(60,60,67,.14)`, radius 14, 17px 600 |
| Size mobile | height 50, `flex: 1`, two buttons side by side with gap 12 (each 173 wide at 390) |
| Size desktop | **220×52** |
| Icons | ✕ on Reject, ✓ on Approve, 20×20, `currentColor` |
| Toolbar button (desktop) | height 34, `padding: 0 14px`, radius 9, background `--fill`, 15px 500 `#1C1C1E`, icon 16px, gap 6 |
| Selected toolbar tab | `.tb.on`: background `#1C1C1E`, color `#fff` |
| Call | see §3.5 |

No hover, pressed, focus or disabled styles are shown in the mockups. Keep visible keyboard focus (an outline in `#1C1C1E` or the existing focus ring) and the existing disabled behavior; don't add colored hover states.

### 3.12 Bottom action bar (Review mode only)

- **Mobile:** fixed to the bottom, `padding: 10px 16px 18px`, background `rgba(242,242,247,.92)`, `border-top: .5px solid var(--sep)`; rendered 390×79. Buttons: Reject (left), Approve (right). Add `padding-bottom: calc(18px + env(safe-area-inset-bottom))` for iPhone Safari / Home Screen app. Content must scroll clear of the bar.
- **Desktop:** fixed bottom, height 96, flex centered, gap 16, background `rgba(242,242,247,.9)`, hairline top. Hints: left `"← Reject, then pick a reason · U undo · Esc close"` at `left: 40px`; right `"→ Approve"` at `right: 40px`; 13px secondary.
- The Showcase / call screen has **no** Reject/Approve bar.

### 3.13 Navigation bars

**Mobile nav bar** (Review and Showcase): height 44, `padding: 0 16px`, flex space-between, page background (no fill, no border in the mockup).
- Left: blue back, 22px chevron + label, gap 2, 17px. Review and Showcase both show "‹ Calls".
- Center: title, 17px 600, absolutely centered.
- Right: blue text action 17px: "Close" (Review) or "Roadmap" (Showcase).
- Sits below the device status bar / safe area: use `padding-top: env(safe-area-inset-top)` on the real app.

**Desktop top bar:** height 64, `padding: 0 40px`, background `rgba(255,255,255,.8)`, hairline bottom.
- Left: wordmark `public/brand/wordmark-charcoal.png`, height 26 (rendered 112×26).
- Center: absolutely centered; bold title 17/20 600 + subtitle 12px secondary. Review: "Review mode" / "1 of 39 · Approvals". Showcase: "Showcase" / "Prospect 1 of 39 · Call queue".
- Review right: toolbar buttons "Undo" (with undo icon) and "Close", gap 10.
- Showcase: blue back "‹ Calls" after the wordmark (`margin-left: 28px; margin-right: auto`), and on the right the tabs "Showcase" (selected, dark), "Roadmap", "Pitch" as toolbar buttons.

### 3.14 Header block (lead identity)

- Mobile `.head { padding: 10px 20px 0 }`: eyebrow, h1 (`margin-top: 2px`), meta row (`margin-top: 8px`, gap 8): pill, "Maricopa County · Found Dec 14", and "1 of 39" pushed right (`margin-left: auto`, tabular-nums).
- Desktop: eyebrow, h1 (`margin-top: 4px`), meta row (`margin-top: 14px`, gap 10): pill, "Maricopa County · Found Dec 14, 2026 at 7:16 AM". The position is in the top bar instead.
- Eyebrow example: "Landscaping, irrigation and snow · Chandler, AZ".

### 3.15 Info list (desktop, Owner / Website)

White, radius 14, `margin-top: 32px`. Rows `.irow`: height 48, `padding: 0 18px`, 16px, space-between. Separator inset 18px. Label black left; value right: "Owner unknown" secondary; website blue with external icon.

### 3.16 Segmented tabs / tab pills

The Showcase desktop uses toolbar buttons as tabs (selected = dark). The mobile Showcase nav shows "Roadmap" as a blue right action. Keep `role="tablist"` / `role="tab"` / `aria-selected` from `workspace.tsx`. No iOS segmented-control (gray track with white thumb) appears in the mockups; don't introduce one.

### 3.17 Login form

See §4.4.

### 3.18 Footnote

`.foot` under the Social media list: "Check the name, town and phone on a profile before you mention it." 12px mobile (`padding: 6px 16px 0`) / 13px desktop (`padding: 7px 18px 0`), secondary.

---

## 4. Screen specs

### 4.1 Review card, mobile (390)

Top to bottom (positions from `review-mobile-full.html`):
1. Status bar area (device; 54px in the picture, not built).
2. Nav bar 44: "‹ Calls" · "Review" · "Close".
3. Header: eyebrow; "House of Yards" 34/41 700; meta row: pill "Quick win", "Maricopa County · Found Dec 14", "1 of 39".
4. Phone block (y 209, 358×101): "Business phone · Owner unknown", "(480) 818-4516", website link, green circle Call.
5. Notes (y 326): "NOTES" / "Saved", box 358×64.
6. Why call (y 424).
7. Problems found (y 514): list of 5 rows × 44.
8. What's working (y 771): 2×2 check card.
9. Bottom action bar fixed: Reject | Approve.

On a 390×844 screen (`a-review-mobile.png`) the fixed bar covers the lower part: What's working is below the fold and the content scrolls. `a-review-mobile-full.png` shows the whole card. (`review-mobile-full.html` draws the bar in normal flow at the end; in the app it stays fixed.)

Behavior kept: swipe right approves, swipe left rejects (threshold 110px, existing drag transform), buttons, keys → / A approve, ← / R reject then reason (1–9 or tap), U undo, Esc close (Esc first cancels the reason picker). Reject opens the existing reason picker "Why reject? (required)"; restyle it with the system (white grouped list or sheet, rows ≥ 44px) without changing reasons. Undo and Close stay available (nav "Close"; Undo via keyboard on mobile, plus the existing Undo control restyled). Position counter "1 of 39" stays live. End state "All N leads reviewed." uses the same style.

### 4.2 Review card, desktop (1440×900)

1. Top bar 64: wordmark · "Review mode" / "1 of 39 · Approvals" · Undo, Close.
2. Two columns: wrapper `max-width: 1360px; margin: 0 auto; padding: 48px 80px 0`, `grid-template-columns: 520px 1fr; gap: 56px`. Left column x 120–640, right column x 696–1320.
   - Left: eyebrow, name 52/58, pill + county/found, phone block (y 264, 140 high) with green "Call" pill, Why call (y 436), Notes (y 544, box 520×88, "Saved just now"), Owner / Website list (y 688).
   - Right: Problems found (y 112), What's working (y 474) as rows with values.
3. Bottom bar 96 (y 804–900): hints left, Reject + Approve centered, "→ Approve" right.

### 4.3 Showcase in the review card layout

Same components as the review card. **No Reject/Approve bar.**

**Mobile order** (`showcase-mobile.html`): nav "‹ Calls" · "Showcase" · "Roadmap" → header → phone block → Notes → Why call → Problems found → What's working → Reviews & reputation → Website → Social media → Previous interactions → 32px end padding.

**Desktop** (`showcase-desktop.html`): top bar with "‹ Calls", tabs Showcase / Roadmap / Pitch; same two-column grid, `padding: 48px 80px 64px`.
- Left: header, phone block, Why call, Notes, Owner / Website, **Website**, **Previous interactions**.
- Right: **Problems found**, **What's working**, **Reviews & reputation**, **Social media**.

Showcase lists content (mockup):
- **Reviews & reputation:** "4.6 ★ · 129 reviews" / "Google Maps · checked Dec 14" + Source; "Profile match" → "Exact"; blue row "Search maps for their reviews" + external icon.
- **Website:** blue "arizona.houseofyards.com" / "Checked Dec 14 · Loaded (200)" + external icon; "Page title" → "House of Yards | Landscaping"; "Mobile and forms" / "No booking form found on the checked pages"; "Screenshot" → "Not captured".
- **Social media:** Facebook / Instagram / LinkedIn, each with blue "Search" + external icon; footnote below.
- **Previous interactions:** one row, value = count ("0"), disclosure chevron; expands to the existing attempts and follow-ups.

Data rules: keep every piece of information the current Showcase shows (`ShowcaseSections` in `intel.tsx`: Reviews & reputation incl. distribution, likes, complaints, original review links; Website incl. screenshot and WebsiteEvidence; Pain points incl. Confirm / Correct / Dismiss and owner corrections; How we can help incl. recommended offer and discovery lines; Social media incl. verified / from listing / search fallback states; Previous interactions). Where the mockup doesn't show an item, put it in the matching list as extra rows in the same row style. Pain points map to Problems found; How we can help may appear as rows in the same style (e.g. under What's working or as its own list "How we can help") with its content kept. Keep actions reachable as row actions or trailing buttons restyled as toolbar buttons. Keep unknown-state wording ("unknown", not zero).

Call screen kept: Showcase / Roadmap / Pitch tabs, Previous / Skip, Call business / Copy phone (the green Call button is the main Call action; keep Copy phone reachable, e.g. as a toolbar button or row action), outcome panel, meeting prep, owner panel, Do Not Call / suppressed warning, "Another caller is working this business right now.", permissions including `client_showcase`.

### 4.4 Partner Login (mobile mockup; desktop same layout centered)

Positions at 390×844:
1. Wordmark centered, `margin-top: 84px` below the status bar area, height 44 (rendered 190×44), `wordmark-charcoal.png`.
2. "Partner Login": centered, 28px 700, -0.02em, `margin-top: 36px`.
3. "Sign in to Made by Marq ops": centered, 15px secondary, `margin-top: 6px`.
4. Field group: `margin: 32px 16px 0`, white, radius 12. Two rows 52 high, `padding: 0 16px`, 17px; label column 104px wide, black; separator between rows inset 16px.
   - "Username" + placeholder "Username or email" (`--tertiary`).
   - "Password" + placeholder "Required". (The mockup has an empty `.eye` slot; no eye icon is drawn. Don't add one unless asked.)
5. Continue: `margin: 24px 16px 0`, height 52, radius 14, `#1C1C1E`, white 17px 600.
6. "Forgot password?": centered, `margin-top: 20px`, 15px blue. (Current code says "Forgot your password?"; the mockup wording wins.)
7. "Access is by invitation only.": centered at the bottom (`bottom: 44px`), 13px secondary.

Use real `<input>` elements inside the rows, borderless and transparent, 17px (16px minimum prevents iOS zoom). Keep `autoComplete="username"`, `autoComplete="current-password"`, `autoCapitalize="none"`, `spellCheck={false}`, and the form submit, so iOS password autofill / Keychain keeps working. Keep labels associated with inputs.

Same style for: authenticator step (6-digit code, `autoComplete="one-time-code"`, `inputMode="numeric"`, QR / setup key), recovery request, reset password (`/reset-password`), invitation setup (`/login#/claim/<token>`). Same field group, dark primary button, blue text links. Keep all 2FA, recovery, invitation and security behavior. Don't change session length (#84 is separate).

Desktop login: no mockup. Center a column of max width about 400px with the same elements.

### 4.5 Remaining screens (#90)

Apply the system, don't redesign:
- Page background `#F2F2F7`; content in white inset grouped lists and cards with the radii above.
- Page titles as large titles (34/41 mobile, and a large title on desktop sized between 34 and 52 as fits; the mockups only define 52 for the lead name).
- Section headers: small uppercase secondary, with the mobile/desktop weights above.
- Rows ≥ 44px with hairline separators inset to the text; trailing values secondary; links blue; disclosure chevrons tertiary.
- App shell: wordmark, iOS "‹ Back" in blue on sub-pages (#81), phone menu / desktop sidebar restyled with the same grays, fills and dark selected state.
- Primary actions dark `#1C1C1E`, secondary white with hairline outline.
- Forms: login-style grouped fields (label left, input right) or stacked fields in white cards.
- Tables: grouped lists or cards on mobile; on desktop keep tables but with white card, hairline rows, secondary headers.
- Dialogs and sheets: white, radius 14, system type, dark primary button.
- Empty, loading, error and blocked states: same cards, secondary text, existing wording.
- Any lead or client phone number: (480) 818-4516 form; use the big phone block on lead/client detail views.
- Notes-style text areas use the Notes box style.
- Not in scope unless the owner asks: client portal, questionnaire, pay links. Keep the M logo / manifest / favicon (#73).
- The cold email feature (#83), when built, uses this system.

---

## 5. Behavior that must be preserved

| Area | Keep |
|---|---|
| Review mode | Swipe right = approve, swipe left = reject (110px threshold, drag feedback); buttons; → / A approve; ← / R reject; 1–9 pick reason; U undo; Esc cancels picker or closes; rejection always requires a structured reason; Undo resets last decision; position counter; end state; focus on open; `role="dialog" aria-modal` |
| Source links | Same URLs, new tab, noopener |
| Evidence | All checks and states; don't drop information, restyle it |
| Call screen | Showcase / Roadmap / Pitch tabs and state, Previous / Skip, Call business (`tel:`) / Copy phone, outcome logging, meeting prep, owner panel, finding Confirm / Correct / Dismiss |
| Warnings | Do Not Call / suppressed ("Do not contact: …"), "Another caller is working this business right now." |
| Permissions | Existing permission checks (approvals, `business_intelligence`, `client_showcase`, `send_proposals`, etc.); the new Notes read/write route uses the same checks as approvals |
| Login | Sign-in, 2FA authenticator, recovery, reset, invitation claim; iOS password autofill attributes; security checks |
| Sessions | Session length unchanged (#84 separate) |
| Brand | Wordmark `public/brand/wordmark-charcoal.png` |
| Contact | Never call, email or contact leads from the app automatically |

---

## 6. Mapping: spec → repo

| Spec | Repo file / component (main @ 5b56bf1) | Issue |
|---|---|---|
| Tokens, base type | `ops-app/src/ui/tokens.css` (current cream/Fraunces theme), or new `ops-app/src/ui/ios-tokens.css` | #86 |
| Shared components (InsetList, InsetRow, SectionHeader, Card, Pill, PhoneBlock, NotesField, NavBar, BottomActionBar, Button, LoginFieldGroup) | new files in `ops-app/src/ui/` | #86 |
| Review card mobile + desktop, bottom bar, reason picker | `ReviewMode`, `Evidence`, `RejectReasons`, `Card` in `ops-app/src/outreach/approvals.tsx`; styles in `ops-app/src/outreach/outreach.css` (`.or-review*`); data `server/ops/lie-approvals.ts` | #87 |
| Notes storage + API | new migration in `ops/db/migrations/` (next after 0049) + `.down.sql`, `tests/ops/migrations.test.ts`, route in `server/ops/lie-routes.ts` | #87 |
| Showcase | `ShowcaseSections` and its sections in `ops-app/src/outreach/intel.tsx`; `.or-showcase` in `outreach.css`; data `showcase()` in `server/ops/lie-calls.ts` via `GET /api/lie/opportunities/:id` | #88 |
| Call screen header, tabs, actions, outcome panel | `CallingWorkspace` in `ops-app/src/outreach/workspace.tsx` (`/app/outreach/call/...`) | #88 / #90 |
| Phone formatting | `formatPhone()` in `server/ops/lie-model.ts` | all |
| Partner Login and related steps | `ops-app/src/signin.tsx` | #89 |
| App shell, nav, back buttons | `ops-app/src/ui/shell.tsx`, `ops-app/src/ui/nav.ts`, `ops-app/src/ui/ops.css` | #90 |
| Wordmark | `public/brand/wordmark-charcoal.png` (also `ops-app/src/ui/assets/wordmark-charcoal.png`) | all |

---

## 7. Do / Don't for Claude

**Do**
- Copy values from the mockup HTML/CSS. Reuse the shared components from #86 on every screen.
- Build mobile to match 390 and desktop to match 1440.
- Keep all behavior, data, routes and permissions listed in §5.
- Format phone numbers as (480) 818-4516 and show them large.
- Respect safe areas and 44px minimum tap targets.
- Open a **draft** PR per slice with before/after screenshots at 390×844 and 1440 wide, and list every difference from the mockup.
- Write migrations as files only.

**Don't**
- Don't restyle beyond the mockups, and don't add colors, gradients, drop shadows, blurs, illustrations or animations that aren't in them.
- Don't use the rejected black-and-white or stat-tile showcase designs.
- Don't bring back the cream/gold/Fraunces ops theme inside ops.
- Don't build the phone status bar (9:41…).
- Don't add a Reject/Approve bar to the Showcase.
- Don't remove information or actions that exist today.
- Don't mention Sandy, Utah anywhere: UI, copy, code comments, tests, PR text.
- Don't apply migrations on staging or production, don't deploy, don't merge.
- Don't change session length, login security, or client-facing pages.
- Don't contact leads.

---

## 8. Visual QA checklist

For each slice:
1. Render the implementation at **390×844** and **1440** wide (deviceScaleFactor 2), with the same sample lead as the mockup (House of Yards) where possible.
2. Put the screenshots side by side with the matching PNG in `mockups/`. For mobile Review compare both `a-review-mobile.png` (viewport, fixed bar) and `a-review-mobile-full.png` (whole card).
3. Check:
   - [ ] Page background #F2F2F7; cards white; no cream, gold or serif.
   - [ ] Large title size/weight/tracking (34/41 mobile, 52/58 desktop).
   - [ ] Phone number (480) 818-4516 at 32/38 mobile, 46/54 desktop; green Call circle 56 mobile / pill with "Call" desktop.
   - [ ] Notes directly under the phone block on mobile; under Why call on desktop; box style and outline match.
   - [ ] Section headers uppercase, secondary, right count.
   - [ ] List radius 12 mobile / 14 desktop; row heights 44 mobile / 62 desktop; separators 0.5px inset 58/64 after icons, 16/18 otherwise.
   - [ ] Icon tiles 30/7 mobile, 32/8 desktop; red / orange / green as in the mockup.
   - [ ] What's working: 2×2 check grid on mobile; rows with values on desktop.
   - [ ] Bottom bar: Reject white with hairline outline, Approve dark; desktop hints.
   - [ ] Nav: blue ‹ back, centered title, right action; desktop top bar 64 with wordmark 26 high.
   - [ ] Showcase: same layout as review card, no approve bar, sections in the orders in §4.3.
   - [ ] Login: wordmark, title, field group, Continue, Forgot password?, footer positions.
   - [ ] Gutters 16 (cards) and 20 (text) on mobile; desktop columns 520 + flexible, gap 56.
4. Functional checks: swipe, buttons, keys, reason picker, Undo, Close, Source links, Notes save/reload on Review and Showcase, tabs, tel: links, login + 2FA + autofill.
5. Check iPhone Safari widths (375, 390, 430) for overflow and safe areas.

---

## 9. Ambiguities and inconsistencies in the mockups (decide as noted, or ask)

1. **Breakpoint not defined.** Mockups are fixed at 390 and 1440. Recommended: mobile layout below 1024px, desktop layout from 1024px. Between 768 and 1023 use the mobile layout (single column) with content max-width about 680px centered. Between 1024 and 1439 keep the desktop layout with the left column 520px and fluid right column. Not owner-approved; mention it in the PR.
2. **Notes position differs by device:** under the phone block on mobile, under Why call on desktop. Follow each mockup.
3. **Phone label:** mobile "Business phone · Owner unknown"; desktop "Business phone" (Owner is in the info list). Mobile has no Owner / Website list.
4. **Saved status text:** "Saved" on mobile, "Saved just now" on desktop. Either is acceptable; suggested: "Saved just now" right after saving, "Saved" otherwise.
5. **Section header style differs:** mobile 400 weight, .01em; desktop 600, .03em. Why call label is 600 on both.
6. **Date format:** mobile "Found Dec 14"; desktop "Found Dec 14, 2026 at 7:16 AM". Keep the existing `when()` output if unsure; the difference is minor.
7. **Row subtitle wording** differs slightly (mobile "Phone number isn’t a call link on mobile" vs desktop "The phone number isn’t a call link on mobile"; "No profiles linked from the site" vs "No social profiles linked from the site"). Use the real data text.
8. **Showcase mobile nav right action "Roadmap"** doesn't show the Pitch tab; desktop shows all three tabs. Keep all three tabs reachable on mobile (e.g. keep the existing tab row restyled as toolbar buttons below the nav) and say so in the PR.
9. **Showcase desktop top bar** has no tabs-vs-actions conflict, but the call screen's Call business / Copy phone / Previous / Skip and outcome panel are not in the mockups. Keep them, restyled (§4.3).
10. **Unused CSS in the mockups** (defined but not rendered): `.prog` progress bars, `.fade`, `.grid`/`.tile`, `.hint`, `.dot`, `.list.ok`, `.ic.sm`. Don't build them.
11. **Login eye icon:** an empty `.eye` element exists but nothing is drawn. Don't add a show/hide icon.
12. **No desktop login mockup.** Use the mobile layout centered, max width ~400px.
13. **Fonts:** the PNGs were rendered on Linux, where the stack falls back to **Inter**. On Apple devices it renders in SF Pro, with slightly different glyph widths. Compare with Inter on Linux; small text-width differences on Apple devices are expected.
14. **Bottom bar opacity** differs: .92 mobile, .9 desktop. Use each as shown.
15. `.tb.on` (selected dark tab) is defined only in the Showcase desktop file; reuse it for selected tabs elsewhere.
16. Issue #88 says Pain points / How we can help content is "covered by Problems found / Why call"; their extra data and actions still need a home (§4.3).
