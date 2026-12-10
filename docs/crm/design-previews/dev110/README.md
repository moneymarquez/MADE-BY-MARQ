# DEV-110 design previews: drawer navigation and Scaling Engine screens

Static, clickable previews for owner approval. **Previews change nothing in the live app.** They have no data and no API calls, and they need no network. Every view shows a "Preview: not live" label. All names and numbers are synthetic (D-33).

The approved DEV-020 look carries over unchanged: a white page, cream (`#fffdf7`) for raised surfaces only, Fraunces headings, Inter body text and the official wordmark (from `../assets/`). On top of that, this round adds a cleaner, mobile-first layer:

- large titles;
- inset grouped lists;
- a translucent compact header;
- sheets;
- segmented controls.

No Apple fonts or icons are used. The icons are simple line drawings made for this preview.

## How to view

Open `index.html` directly in a browser. The dark toolbar at the top is not part of the app. Use it to switch views and the navigation variant. URL options (for links and screenshots):

- `#overview`, `#components`, `#empty`, `#projects`, `#map`, `#client-map`, `#catalog`, `#agents`, `#diagnostic`
- `?nav=drawer|pinned|bar`
- `?open=drawer|sheet|confirm|toast|newproject|explain|catalog`
- `?path=client|template|practice`
- `?mode=list`
- `?loading=1`
- `?collapsed=1`

## What is shown

| View | Contents |
|---|---|
| Drawer shell (390 / 820 / 1440) | Compact header with hamburger and section title. Left drawer with Today, Sales, Delivery, Automation, Business and Help (plan 12 §12). Backdrop. Focus moves to the first item, Escape closes, and focus returns to the hamburger. The page behind is `inert`. |
| Navigation variants | Drawer at all widths. Pinned sidebar at ≥1100px, collapsible to icons (falls back to the drawer below 1100px). Current shell, repaired: the fixed bottom bar with safe areas, kept as a baseline for comparison. |
| Sheets, chips, toast, loading | Bottom sheet (phone) or side sheet (≥700px). Confirmation sheet with a danger action, where Cancel gets the initial focus. Toast with Undo. Skeleton loading. Status chips: **Planned is outlined and dashed** and always carries its word. |
| Empty states | Projects, Leads, Approvals, Onboarding: each has a title, one sentence of why, and a next step. |
| New Project sheet | From a client, showing "Accepted proposal" and "Onboarding complete" as met or not met; Create stays unavailable until both are met. From a template, with a preview and the note "Applies only to a client that passed proposal, payment and onboarding". Practice project, with the banner "Practice — nothing is sent, charged, signed or spent". |
| Scaling Map, company | Six phases over the twelve stages, with counts. Bottlenecks with their blocker text. Pending approvals. Integrations not live. A "List view" toggle that shows the same data as a table. |
| Scaling Map, client | Stage and phase stepper; approved diagnostic; services and modules (planned ones outlined); gates; blockers. Milestones with dependency arrows, and each dependency is also written in words. |
| Explain sheet | The eight answers. "What's happening now" is marked Live and cites its source. Badge: "Draft guide, not reviewed". |
| Service Catalog | List with family, phase, complexity and approval filters. Detail sheet with versions and an "Estimate, not approved" price chip. |
| Agents roster | Kind (AI agent or Builder), lifecycle step out of 10, planned roles outlined. Backend appears as "Builder (Claude Code), not an in-app agent". Academy is a tab under Agents. |
| Client diagnostic tab | Findings grouped as strengths, problems, opportunities, blockers, unknowns and specialist needed. Each finding has an evidence chip: Verified, Research, Assumption or Hypothesis. |

## Decisions it informs

- **D-24** (approved): left hamburger drawer replaces the phone bottom bar and tablet icon rail.
- **D-25** (open): drawer at every width, or a pinned sidebar on desktop at ≥1100px. Both are shown; use the toolbar's Navigation switch.
- **D-31**: Academy sits under Automation → Agents (shown as a tab on Agents).
- **D-34**: Onboarding is reached from the drawer and from an Overview card.
- **D-30**: practice projects, through the New Project sheet's third path.
- **D-32**: guides. Draft guide content shows the "Draft guide, not reviewed" badge in Explain.

## Accessibility and contrast

`capture.mjs` renders 64 screenshots: 19 views × 3 widths, plus pinned, collapsed and current-bar variants. It runs axe (`wcag2a`, `wcag2aa`, `wcag21aa`, including colour contrast) on each. **All 64 pass with no violations.** It also checks the following at all three widths, and all checks pass:

- focus moves into the drawer, and the page behind is inert;
- Escape closes the drawer and focus returns to the hamburger;
- sheet focus and focus return;
- transitions are `0s` under `prefers-reduced-motion`.

Results are in [`axe-report.json`](axe-report.json). Gold `#f4b63d` is only ever a fill; gold text is `#8a5a00`.

| Pair | Colours | Contrast |
|---|---|---|
| Ink on white | `#1b1b1b` on `#ffffff` | 17.2:1 |
| Ink on raised | `#1b1b1b` on `#fffdf7` | 16.9:1 |
| Cream on charcoal (primary button) | `#fff7e6` on `#1b1b1b` | 16.2:1 |
| ink-3 (Planned chip text) on white | `#4d4940` on `#ffffff` | 9.1:1 |
| ink-4 (lightest text) on white | `#625c50` on `#ffffff` | 6.6:1 |
| ink-4 on cream | `#625c50` on `#fff7e6` | 6.2:1 |
| Gold text on white / cream | `#8a5a00` on `#ffffff` / `#fff7e6` | 5.9:1 / 5.6:1 |
| OK chip | `#1f7a45` on `#e8f4ec` | 4.7:1 |
| Warning chip | `#8a5a00` on `#fff1d1` | 5.3:1 |
| Error chip | `#b42318` on `#fdeceb` | 5.8:1 |
| White on danger button | `#ffffff` on `#b42318` | 6.6:1 |

## Regenerate

```
NODE_PATH=/opt/node-tools/node_modules node docs/crm/design-previews/dev110/capture.mjs
```

This needs Playwright with Chromium and axe-core. It writes `screenshots/*.jpg` (quality 70) and `axe-report.json`, and exits 1 on any violation or failed keyboard check.
