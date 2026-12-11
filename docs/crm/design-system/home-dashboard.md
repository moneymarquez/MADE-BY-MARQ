# Home dashboard: approved design, tokens and components

**Source of truth:** the owner's two iPhone screenshots, "Made by Marq — Final Approved CRM Design" (chat, Dec 11). They show one continuous scroll at two positions. The names and numbers in them are demo data and are never hard-coded; the live screen draws only `GET /api/dashboard`.

**Where it lives:** `/app/home` only, until the owner approves the working preview (OT-DESIGN-03). Every other CRM screen keeps its current shell. Code: `ops-app/src/ui/home.tsx` (shell, menu, profile, settings), `dashboard.tsx` (the screen), `home-icons.tsx`, `home.css` (tokens), `home-layout.css` (layout), `ai-workspace.tsx` and `ai.css` (AI workspace). Preview: `ops-app/preview/` (synthetic data, never built into the ops app).

## Measurements (390 pt reference; 1 CSS px = 1 iOS pt)

| Element | Reference | Built |
|---|---|---|
| Page margins | 16 | 16 |
| Header | menu left, logo centred (~118 wide), bot ~x313, profile circle 29 at x342–371 | 50 high, sticky with safe-area padding and blur; logo 118 |
| Greeting | 2 lines, ~30 px weight 800, 28 px line pitch | 30/29 px, 800 |
| Subtitle | ~14 px muted, ~271 wide | 14/19 px |
| Metrics | 2×2, cards ~172 wide, gap 10; rows 61 and 71 high, 9 apart | same grid; rows 62 and 72 |
| Metric text | label ~12.5 px, value ~26 px bold, pills ~11.5 px | 12.5 / min(26 px, 6.6vw) / 11.5 |
| Section headings | ~22.5 px weight 800; paired headings ~20.5 px | 22.5 / 20.5 |
| Attention rows | 42 pitch; title ~13.5 px bold, client ~12 px | 42; 13.5 / 12 |
| Workforce / activity | two panels; rows ~34 | two **equal** panels (owner's text), rows 34; long names wrap instead of shrinking |
| Schedule rows | 46 pitch, title ~14.5 px | 46; 14.5 |
| Project rows | 42 pitch, gold bar ~7 high, bold % | 42; bar 7 high, width tracks the screen |

## Tokens (`home.css`, scoped to `.mbm`)

| Token | Value | Use |
|---|---|---|
| `--m-bg` / `--m-card` | `#fff` | page and cards |
| `--m-ink` | `#0b0b0b` | titles, numbers, icons |
| `--m-ink-2` / `--m-muted` | `#3c3c43` / `#6b6b70` | secondary text |
| `--m-line` | `#ececee` | row dividers |
| `--m-card-border` | `1px solid rgba(0,0,0,.045)` | card edge |
| `--m-shadow` | `0 1px 2px rgba(0,0,0,.04), 0 4px 14px rgba(0,0,0,.045)` | card lift |
| `--m-gold` / `--m-gold-soft` / `--m-gold-ink` | `#f0a81c` / `#fbf0d6` / `#6b4a00` | metric icons, progress, Daily Goal pill |
| `ok` / `warn` / `idle` | green, amber, grey pairs | status pills and dots |
| `--m-radius` / `--m-radius-sm` | 14 / 10 | cards / controls |
| Type | SF Pro on Apple devices, Inter elsewhere | |
| Icons | 24-unit grid, 1.6 stroke, round caps, outlined | `home-icons.tsx` |

## Components

Header (`mbm-header`), menu drawer (`mbm-drawer`, a modal `<dialog>`), profile and settings popovers (`mbm-popover`), metric card (`mbm-metric` with `mbm-pill ok|gold|down`), grouped list card (`mbm-card mbm-list` with `mbm-row`; variants `mbm-compact`, `mbm-tall`, `mbm-projects`), status pill (`mbm-status ok|warn|idle`), progress bar (`mbm-bar`, `role=progressbar`), skeleton (`mbm-skel`) and the honest empty row (`mbm-empty`).

## Responsive

- **Phones (below 700):** the reference composition.
- **Tablet (700–1099):** the same composition centred at 720, with roomier rows.
- **Desktop (1100 and up):** metrics four across; attention, schedule and projects on the left, workforce and activity on the right.
- **Everywhere:** navigation only in the menu, with no bottom bar or floating button.

## Visual comparison (Dec 11)

Screens are in [`home-screens/`](home-screens/):

- Each mobile width has an initial and a scrolled capture (`w375-*`, `w390-*`, `w430-*`).
- Tablet and desktop are `w820-full` and `w1440-full`.
- `cmp-top` and `cmp-scrolled` put three images side by side: the reference (status bar removed), the build, and a 50% overlay of the two.
- `interact` shows the menu, profile, settings, AI workspace and an agent conversation.

**Findings after correction:**
- Header, greeting, metrics, Needs your attention, Today's schedule and Active projects line up within a few points.
- The test machine renders Inter, which is about 4–6% wider than the SF Pro an iPhone uses. Text in these captures therefore runs slightly longer than on the owner's phone.
- **Workforce and activity panels.** The reference panels are unequal (about 188 and 173 wide) and their text is very small. The build follows the owner's written rule (equal widths, wrap rather than shrink), so "Support Agent", "Operations Agent" and "Analytics Agent" wrap onto two lines at 390.
- **Scrolled reference.** It shows white space below Active projects. The build adds no artificial gap, so the page simply ends there; the overlay was aligned on the "Today's schedule" heading.
- **Fidelity still needs the owner.** It is not claimed from automated tests. The owner should check it on the phone (OT-DESIGN-03).
