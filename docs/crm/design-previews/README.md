# DEV-020: design previews for owner approval

**Status:** approved by the owner on 2026-12-10 (OT-DESIGN-01): white page background with cream for raised surfaces only, Fraunces for the Overview title, no changes. DEV-021 builds the live app to match. **The previews themselves change nothing in the live app.** These are static, clickable previews: no data, no API calls, no deploy. Every company, person and amount in them is made-up sample content.

They follow [ADR-09](../plan/02-architecture-decisions.md#adr-09-one-design-system-light-by-default) and the design system in [03 §0](../plan/03-functional-spec.md#0-design-system):
- a light white-and-gold system built on the website's tokens;
- the real wordmark (`public/brand/wordmark-charcoal.png`), and the mark on the tablet rail;
- Fraunces for display, Inter for body text.

## How to view them

1. **Clickable, on any device (easiest on iPad):** the private Claude artifact *Made by Marq Ops · design previews (DEV-020)*. Its link is in the PR. Only you can open it until you share it.
2. **Screenshots:** [`screenshots/`](screenshots/). There's one per screen, surface and width, named `screen-surface-width.jpg`. The PR shows the main ones.
3. **Locally:** open `docs/crm/design-previews/index.html` from a checkout. Some browsers block the fonts on `file://`; if so, run `npx serve docs/crm/design-previews` and open the address it prints.

In the clickable preview:
- use the dark bar at the top to switch between the **White** and **Cream** surfaces, and between **Fraunces** and **MBM Headline** for the Overview title;
- use the side navigation to move between screens;
- on Outreach, try **Board / List / Forecast**, a card's **next-step dot** (activity popover) and its **⋯** button (the "Move to…" menu).

Buttons show what they would do in the app (endpoint and permission) instead of acting.

## What is shown

| Screen | Widths | Notes |
|---|---|---|
| Overview | 390, 820, 1440 | Every tile names a count of real records and says what it opens. The integration tile shows the "Not available" state (never a fake zero). Approvals and recent activity are below. |
| Outreach | 390, 820, 1440, plus list and forecast at 1440 | A Pipedrive-style Deals board (see below). On phones the columns stack into stage sections, with no dragging. |
| Client record | 390, 820, 1440 | Stage strip, timeline, next step, the delivery awaiting approval (with the honest "email sending is off" note), primary contact and consent by channel. |
| Billing | 390, 820, 1440 | Totals, an attention queue with status chips that always carry text, the "Copy pay link" action and the Stripe-webhook rule. |

**Shell:**
- **Desktop (≥1100px):** a sidebar with the groups Today, Sell, Deliver and Business.
- **Tablet (700–1099px):** an icon rail.
- **Phone (<700px):** a bottom bar with Overview, Outreach, Projects, Billing and More.

### Outreach and the Pipedrive reference

I did not receive the Pipedrive Deals board screenshots in this session. The board is built from the written description in the CRM brief and in [03 §3.1](../plan/03-functional-spec.md#31-board-list-and-forecast):
- a column per stage, with count and dollar total;
- the total says its basis ("proposal value", "estimated (manual)", or how many deals have no value);
- each card shows the value, an owner avatar and a next-step dot: green when scheduled, red when overdue with the days, amber when none;
- an activity popover on the dot;
- a Board / List / Forecast toggle, **+ Deal**, and pipeline and owner filters;
- additions from 03 §3.1: the stage-progress dots, the waiting-days ring and the accessible "Move to…" menu.

Attach the screenshots to the PR or this session and I'll match the spacing and card density to them.

The forecast view shows its honest empty state ("needs stage probabilities: owner decision D-14") instead of guessed numbers.

## Accessibility and contrast

`capture.mjs` renders all 27 views (4 screens × 2 surfaces × 3 widths, plus 3 extras). It runs axe (WCAG 2.1 AA, which includes colour contrast) on each. **All 27 views pass with no violations.** The result is in [`axe-report.json`](axe-report.json).

Token pairs used for text:

| Pair | Colours | Contrast |
|---|---|---|
| Ink on white | `#1b1b1b` on `#ffffff` | 17.2:1 |
| Ink on cream | `#1b1b1b` on `#fff7e6` | 16.2:1 |
| Cream on charcoal (primary button) | `#fff7e6` on `#1b1b1b` | 16.2:1 |
| ink-2 on white | `#3a3731` on `#ffffff` | 11.9:1 |
| ink-4 (lightest text allowed) on white | `#625c50` on `#ffffff` | 6.6:1 |
| ink-4 on cream | `#625c50` on `#fff7e6` | 6.2:1 |
| ink-4 on deep cream (cream variant, selected row) | `#625c50` on `#fbecd0` | 5.7:1 |
| gold-ink on white | `#8a5a00` on `#ffffff` | 5.9:1 |
| gold-ink on cream | `#8a5a00` on `#fff7e6` | 5.6:1 |
| OK chip | `#1f7a45` on `#e8f4ec` | 4.7:1 |
| Warning chip | `#8a5a00` on `#fff1d1` | 5.3:1 |
| Error chip | `#b42318` on `#fdeceb` | 5.8:1 |
| Neutral chip | `#3a3731` on `#f1efe9` | 10.3:1 |
| Gold on white (**fills only, never text**) | `#f4b63d` on `#ffffff` | 1.8:1 |

The status colours proposed in 03 §0 (`#1f7a45`, `#8a5a00`, `#b42318`) all pass, so DEV-020 keeps them. Every chip also carries a text label, so no state is shown by colour alone. Touch targets are at least 44px, and every control has the charcoal-and-gold focus ring.

## Decisions for the owner (OT-DESIGN-01)

1. **D-01 surface:** White or Cream page background.
2. **Overview title face:** Fraunces, or the MBM Headline face (wordmark scale).
3. **Approve, or list changes.** DEV-021 (the real design system and shell) starts only after approval.

## Regenerating

```
NODE_PATH=/opt/node-tools/node_modules node docs/crm/design-previews/capture.mjs
```

This needs Playwright with Chromium and `axe-core` (already a dev dependency). It only talks to a local server on 127.0.0.1, and it exits non-zero if any view has an axe violation.

Font licences (SIL OFL) are in `assets/fonts/`.

---

## Next round: DEV-110 preview requirements (December 10 brief; not started)

**Status:** requirements only. DEV-110 builds these as new static views in this folder, using the same method: no data, no API calls, a "Preview: not live" label on every view, and axe at 390, 820 and 1440. **The approved DEV-020 design stays the live design** until the owner picks a variant (OT-DESIGN-02).

| View | What it must show | Decision it informs |
|---|---|---|
| Drawer shell, three widths | Left hamburger drawer with the six groups in [plan 12 §12](../plan/12-scaling-engine-spec.md#12-navigation-proposed-needs-d-24); header with section title; backdrop; first item focused | D-24 |
| Pinned desktop sidebar | Same groups pinned at ≥1100px, collapsible; compared side by side with the drawer | D-25 |
| Current shell, repaired | The DEV-100 fixed bottom bar and safe areas, so the drawer is compared with a working baseline, not a broken one | D-24 |
| Sheets | Bottom sheet (phone), side sheet (tablet/desktop), confirmation sheet with a danger action | none |
| Empty states | Projects, Leads, Approvals, Onboarding: title, one sentence of why, the next step | none |
| New Project sheet | Three paths: from a client (with met and unmet prerequisites), from a template (preview), practice (with its banner) | D-30 |
| Scaling Map, company | Phases over the twelve stages, counts, bottlenecks with blocker text, approvals, integrations; **planned items outlined and labelled**; the list-view toggle | none |
| Scaling Map, client | Stage, diagnostic, services, modules, milestones with dependency edges, gates, blockers | none |
| Explain sheet | The eight answers, with the live "happening now" answer citing its source; a draft-guide badge | D-32 |
| Service Catalog | List with family, phase and complexity filters; detail with versions; "Estimate, not approved" price chip | D-27, D-28 |
| Agents roster | Roles with kind (agent or builder), lifecycle step, planned roles styled as planned | D-26, D-31 |
| Mobile onboarding | Onboarding reached from the drawer and an Overview card | D-34 |

**Rules carried over from DEV-020:**
- The brand tokens, the official wordmark, Fraunces and Inter.
- Contrast at WCAG AA.
- Reduced-motion variants for any animation.
- Synthetic names only (D-33).
