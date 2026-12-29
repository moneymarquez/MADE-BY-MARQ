# Made by Marq — rules for Claude

## Client builds (websites, web apps, CRMs, dashboards)

Follow `docs/sops/build-sops.md` (the Build SOPs) for every client build. Read the
relevant sections before starting. In short:

- **Pipeline:** 12 stages with gates (§1). Scope, intake, copy and design
  direction come before any code. Aim for a near-final first review.
- **One feature per PR** (§10.5), with mobile (390) and desktop (1440)
  screenshots, light and dark, attached (§10.6–10.7). The owner reviews on
  iPad and iPhone.
- **Polish pass** before QA: all 17 items in §7.1 (template T8).
- **Motion by name** from the menus in §8.2–8.4, within the budget in §8.5:
  transform/opacity only, `prefers-reduced-motion` respected, no layout shift,
  UI transitions about 120–320 ms.
- **Design system first** (§6): tokens only, no one-off styles.
- **Apps and CRMs** (§12): data model first, roles, migrations the owner
  applies, audit logs and approvals.
- **SEO, Core Web Vitals, WCAG 2.2, analytics** (§13–15), then QA (§16, T5),
  launch (§18, T6) and handoff (§19, T7). Retainer care: §20.
- **Definition of done:** the checklists in §23 pass.

## This repository's ops app

The same polish and motion rules apply to the ops app (`ops-app/`): Liquid
Glass tokens in `ops-app/src/ui/tokens-ios26.css`, light and dark, axe-clean,
nothing scrolls sideways, and the whole-site check in
`tests/ops/browser-sweep.test.ts` stays green.
