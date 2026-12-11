# Deploying run 2 (Dec 11, 2026)

Nothing in run 2 was deployed, merged, migrated on a live database, sent,
charged or switched on. Every step below is for the owner, after the owner
reviews and merges the run-2 pull request. The run-1 steps in
[`../2026-12-11-master/DEPLOY.md`](../2026-12-11-master/DEPLOY.md) still apply
(backup, staging first, `migrate:status`, `/readyz`, rollback). This file only
adds what run 2 changes.

Dashboards (owner signs in; Claude has no access): Dokploy (your server's
Dokploy URL) · GitHub Actions <https://github.com/moneymarquez/MADE-BY-MARQ/actions>.

## 1. Migrations

Pending after this PR, on a database that already has 0001–0035 (run 1). Workstreams J and M added no migration:

```
0036_agent_runtime              (A: run lifecycle, budget caps, knowledge library, evaluations, revocations)
0037_war_room_growth            (B: War Room messages and modes, team conversations, notifications, Growth Manager memory and checks)
0038_voice_delegation           (C: voice policy, grants, consent, recordings, transcripts, delegation items)
0039_design_studio              (D: design documents, versions, feedback, approvals)
0040_automation_backend_studio  (E: workflows, versions, test runs, receptionist config, environments, checklists, integrations)
0041_marketing_studio           (F: strategy versions, campaigns, creatives, content calendar, attention items; adds approval kind marketing_launch)
0042_seo_studio                 (G: sites, audits, findings, keywords, observations, listings, monitors)
0043_guided_work                (H: generated questionnaires and plans, guide progress, task authorizations, registry facts)
0044_outreach_people_money      (I: places, website evidence, lead stages, recruitment, partners, commissions, compensation)
0045_scheduled_seo_monitors     (K: SEO monitor runs and observations may be recorded by the scheduler; trigger column)
0046_studio_assets_dev          (L: design image uploads; project repository address)
```

Each has a `.down.sql`. `tests/ops/migrations.test.ts` applies all of them to
an empty database, rolls every one back and applies them again. All are
additive; the previous image runs against the newer schema.

**If production still lacks 0026–0035** (OT-DEPLOY-01 was not done), apply
the run-1 list first; `migrate` applies everything pending in name order.

## 2. Environment variables

No new **required** variable. Every new one is optional and off by default;
without it the feature shows "Not configured" or uses its test stand-in.
Do not set any of them as part of this deploy.

| Variable | Turns on | Also needs |
|---|---|---|
| `OPS_FLAG_AGENT_LIVE_MODEL`, `OPS_AGENT_MODEL_PROVIDER`, `OPS_AGENT_MODEL`, `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) | Real model calls for certified agents | `OPS_PROVIDER_MODE=live` (which needs `OPS_ENVIRONMENT=production` and `OPS_LIVE_APPROVAL_REF`), verified prices, budget caps, certified agents (OT-AGENT-01, OT-ACAD-01). `OPS_FLAG_AGENT_ACTIONS` stays off |
| `OPS_FLAG_VOICE_TRANSCRIPTION`, `OPS_VOICE_TRANSCRIPTION_PROVIDER`, `OPS_DEEPGRAM_API_KEY` / `OPS_OPENAI_API_KEY` / `OPS_ASSEMBLYAI_API_KEY` | Live speech-to-text for voice delegation | OT-VOICE-01 (vendor, price, counsel review of consent text) |
| `OPS_FLAG_SEO_PAGESPEED`, `OPS_PAGESPEED_API_KEY` | PageSpeed Insights audits of real sites | A Google Cloud key restricted to the PageSpeed Insights API |
| `OPS_FLAG_BACKEND_HTTP_HEALTH` | Real HTTPS health checks of client environments | Only public https addresses are checked |
| `OPS_FLAG_LIE_WEB_RESEARCH` | Live website research for "no website" evidence | OT-LIE-02 |
| `OPS_PLACES_FILE` | Census place coordinates for radius search | Run `scripts/lie/census_places.mjs` (OT-LIE-03) |

Secrets go in Dokploy's environment settings, never in the repository or chat.

## 3. Behavior changes to know about

- **Microphone:** the app's `Permissions-Policy` now allows the microphone for
  its own pages (`microphone=(self)`), so voice notes can be recorded once the
  owner turns recording on. Camera and location stay blocked.
- **Worker tick** (every 10 minutes) now also: queues Growth Manager checks,
  purges voice audio past its retention, and runs the marketing
  underperformance rules (drafts and attention items only).
- **Worker tick** also runs due SEO monitors (one per organization at a
  time; real-site PageSpeed only once OT-SEO-01 is done) and clears expired
  receptionist test transcripts. A failing periodic job is logged and the
  others still run.
- **Reviewing an AI draft** in the AI workspace or a War Room now also
  decides the agent run (and the reverse). Rejecting needs a reason.
  Verifying a practical moves its practice run to accepted or rejected.
- **Commissions:** refunds and lost disputes reverse exactly what the
  payment earned; one payee per client. See ws-m.md.
- **Live model evaluations** are owner-only, need agent actions on, and
  stop above 500 cents; their cost is in the ledger.
- **Taking over a job** now also cancels the agent runs queued on it and asks
  running ones to stop.
- **Owner approval queue** can decide marketing launch requests; approving
  one records the spend cap and never launches anything.

## 4. Smoke tests (in addition to run 1's)

| Check | Expected |
|---|---|
| Studio → a client → Design → Edit → Images | "Upload an image"; a renamed text file is refused |
| Studio → a client → Backend → Client development | "No repository connected — connect GitHub in Connectors (OT-CONN-01)" until a repository is recorded |
| Profile → Calendar | agenda of booked calls; staff see only their own |
| Team → AI workforce | runs, budgets and pause switches; no run starts without a certified agent |
| Team → Academy | knowledge library, evaluations, rollback, revocations |
| AI workspace (bot icon) | War Rooms, team conversations, voice notes panel (says why recording is unavailable until the owner turns it on and grants the person) |
| Studio → a project → Design / Marketing / SEO / Backend / Automation | each tool loads; nothing publishes, launches or runs live |
| Task Desk → a task → Explain / Guided | three tabs; Details lists owner authorizations |
| Outreach → Find leads | radius switch; Referrals and Recruitment pages load |
| Team → My compensation | statement, or "No plan recorded in the app" |

## 5. Rollback

Same as run 1: point the ops app back at the previous image. Schema rollback
(`node dist-server/ops.js rollback <id> --approval-ref … --confirm <id>`) drops
the run-2 tables and their data; back up first. Roll back in reverse order
(0044 first).
