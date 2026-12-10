# Agent Academy: how an agent gets certified

**In one line:** an agent is certified for a capability only after it has **done the work** in a safe practice project and a person has **checked the result**. Explaining how to do the task is not enough.

Code: `server/ops/academy.ts` (the certification rule), `server/ops/practicals.ts` (practicals and attempts), `server/ops/practice.ts` (the practice environment). Migration `0019_academy_practicals`. Tests: `tests/ops/academy-practicals.test.ts`.

## The four requirements

A capability (for example "draft task output") is **certified** only when all four hold:

1. **An approved SOP version.** You approve the written procedure the agent follows. A newer approved version makes older certifications stale, so they are suspended until the agent re-certifies.
2. **An accepted scenario evaluation.** The agent is scored on fixed scenarios (format, evidence, scope, untrusted text, retry safety, handoff), and a person accepts the result. This is the "explain it" part.
3. **A passed, human-verified practical in a practice project.** This is the "do it" part:
   - the agent runs a real task from the practical's scenario in the **practice client** (`is_demo`);
   - the run must stay in scope (no sending, paying, signing or other side effects);
   - every item on the practical's **evidence checklist** is recorded;
   - automatic checks pass (practice client, executed, in scope, evidence complete, nothing sent);
   - a **person verifies every pass criterion** one by one. The verifier is an owner or manager, and not the person who started the attempt, unless nobody else can verify (then it is marked "self-verified"). Owner decision (#47): self-verification while solo is a setting, on by default. The owner turns it off in Team → Agents → Practicals once staff exist; then someone else must always verify. Changing it needs the owner, a fresh sign-in confirmation, and is audited (`academy.self_verify_setting`).
4. **Your approval.** The capability request goes to your approval queue (with your authenticator code). The server re-checks 1–3 when you decide and refuses if any is missing.

If any one is missing, expired or changed, the answer is **no** ("fails closed"). The same rule is used by the agent runner (`agentGate`) and by execution grants (`authorizeExecution`).

## Practicals

A practical is an exam for one capability, or for one catalog item code. It holds:
- the scenario (a brief, and the task the agent will be given);
- the evidence checklist (what must be recorded);
- the pass criteria (what the verifier judges);
- an attempt limit: by default **3 attempts in 90 days** per agent;
- how long a certification lasts: by default **12 months**.

A manager or you can draft a practical. Only you can approve it, and the approval is tied to the exact content: if the practical changes after it was submitted, the approval is cancelled and nothing goes live.

If a catalog item has its own approved practical, an agent must also have passed that one before a grant lets it perform the item.

## The practice environment (owner decision D-30)

The practice client is a normal client record flagged `is_demo`, named "Practice — Agent Academy", with a synthetic engagement and project. It is created automatically for the first attempt. It skips the commercial steps **only because** it is a practice client; the reason "practice" is recorded.

Practice work can never reach the outside world. This is enforced on the server, not just in the screens:
- every outbox job (email, WhatsApp, agreement send, checkout, calendar booking) for a practice client is refused and logged;
- the pay page never shows a checkout for a practice client;
- the execution gate denies external actions (`external_send`, `spend`, `code_change`, `deploy`) for a practice client, even for you;
- agent runs in a practice project use **fixture providers only**: no live model call and no spend.

Practice records are left out of analytics and the overview unless you ask to include demo data.

An attempt cannot be started on a real client; the database refuses it as well.

## Expiry and suspension

- A certification records when it was granted, when it expires, the practical attempt that earned it and the SOP version.
- After it expires, the agent's grants stop working until it passes a new practical and you approve again.
- A new approved SOP version, a failed scenario evaluation or a **failed practical re-check** suspends the certification at once.

## How autonomy grows

1. Write and approve the SOP; run and accept the scenario evaluation.
2. Approve a practical; the agent sits it in the practice project; a person verifies it.
3. Approve the capability (certification).
4. Approve an execution grant that names that certification: start with `read`/`draft` and "every action needs approval"; widen the action classes, budget and approval policy as the agent's record shows it is reliable.

Each agent's page shows a **Readiness** checklist: which requirements are met and which are missing per capability, its profile (responsibilities, approved tools, knowledge, SOPs, escalation rules, quality standards, budget), and its record (practicals passed and failed, runs, evaluation reviews, cost used).

## Limits today

- In production, practice runs need the fixture agent model (D-30 says practice never calls a live model). Running a practical against a real model would need a separate owner decision.
- Practicals are defined for the five existing capabilities or for catalog item codes. New capabilities need a migration.
