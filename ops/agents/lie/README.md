# LIE — Lead Intelligence Engine (operating folder, version 1)

This folder is the operating package for the Lead Intelligence Engine. It follows the repository's twelve-file agent convention (see `docs/crm/agent-inventory.md`).

The app reads **one machine file**, `lie-package.v2.json` (v1 is kept for results produced under it). The Markdown files explain it for people and for any agent that runs a role. When the two disagree, the JSON wins, and the Markdown is corrected in the same change.

| File | What it holds |
|---|---|
| `lie-package.v2.json` | Default preferences, territory policy, provider manifest, run limits, 19 trades, 15 detection recipes, qualification rubric with the can-pay rules and lead score, trade tiers, 6-step roadmap, 3 pitch templates, offer catalog, post-call fields, question bank and modules, palette concepts, county seed, output examples |
| `AGENT_IDENTITY.md` | What LIE is, who it serves, what it never does |
| `AGENT_INSTRUCTIONS.md` | Researcher, Verifier and Sales roles: inputs, outputs and limits for each |
| `WORKFLOWS.md` | Find Leads → Start Dialing → follow-up → booking → questionnaire → presales → handoff |
| `TOOLS_AND_INTEGRATIONS.md` | Providers, flags, ceilings, owner tasks |
| `KNOWLEDGE_BASE.md` | Rubric, recipes, offers and roadmap in plain words |
| `COLLABORATION.md` | Who approves what; how corrections flow back |
| `MEMORY_AND_HISTORY.md` | What is versioned and kept (pitch versions, finding history, reschedules) |
| `OPEN_QUESTIONS.md` | Things still to decide or verify |
| `SOURCE_MANIFEST.md` | Where each part of the package came from |
| `CLAUDE_MIGRATION.md` | How a version change is made |
| `CLAUDE_ADAPTATION.md` | Placeholder, as in the convention |

## Versioning

- Each result carries the version it was produced with:
  - Runs: `lie_runs.overrides.package_version` and `preferences_version`.
  - Findings: `lie_findings.recipe_version`.
  - Qualifications: `lie_opportunities.qualification.rubric_version`.
  - Call attempts: the exact pitch version used.
- Pitch templates are copied into the database on first use and versioned there (`lie_pitch_versions`). Each call attempt stores the exact pitch version used.
- To change the package: write the next `lie-package.vN.json`, update `server/ops/lie-model.ts` to load it, keep the older files in the folder, and record the change in `CLAUDE_MIGRATION.md`. Results produced under v1 keep pointing at v1.

## Standing preferences vs one-run overrides

Each person's standing preferences live in `lie_preferences`, versioned per person (`PUT /api/lie/preferences`). Christopher changes his own without touching anyone else's. A run's own choices (territory, trades, size, ceilings) are stored on that campaign and run only. They never change the standing preferences.
