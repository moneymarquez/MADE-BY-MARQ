# How work gets done: owner, team, and trained agents

**Status:** foundation built on `claude/catalog-foundations` (migration 0017, `server/ops/execution.ts`). Nothing executes yet: this is the gate that execution will call. Plain-language summary for the owner.

## Three ways to perform any service or automation

Every catalog item and automation module version says which of these it allows (`execution_modes`; at least one; default: the first two).

| Mode | Who | What it needs |
|---|---|---|
| `owner_manual` | You | Nothing beyond your normal owner access. |
| `human_delegate` | A manager or staff member | Their normal role access. Optionally, you can set limits on a person with a grant (below). |
| `ai_agent` | A trained agent | An **execution grant** you approved, a **current certification**, room in the **budget**, and the grant's **approval policy**. |

A version that you have not approved cannot be performed by anyone but you, and cannot be used in a proposal.

## Execution grants

A grant is your written permission for one agent (or a limit on one team member). It says:
- **What:** which catalog item or module codes it covers.
- **Which kinds of action** (action classes): `read`, `draft`, `write_internal`, `external_send`, `spend`, `code_change`, `deploy`.
- **Budget:** a cap per day, week, month or in total. Spending is recorded in a usage ledger, and the gate adds it up for the current period.
- **Approval policy:**
  - `every_action`: every action comes back to you first;
  - `above_threshold`: actions estimated above an amount come back to you; smaller ones go ahead;
  - `post_review`: the action goes ahead and a person reviews the result afterwards.
- **Certification:** the Academy capability the agent must hold. If the SOP changes, an evaluation fails, or the capability is suspended, the grant stops working until the agent is re-certified.
- **Expiry:** at most one year. You can revoke a grant at any moment; it stops at once.

A manager can prepare a grant; it does nothing until **you** approve it in the approval queue (with your authenticator code). If anyone changes a grant after you approved it, it stops working.

## The gate (`authorizeExecution`)

If the request names a **practice client** (`is_demo`), `external_send`, `spend`, `code_change` and `deploy` are always denied, for everyone, including you.

Before anything is performed, the gate answers **allowed**, **needs approval** or **denied**, always with the reason. It refuses when anything is missing or unclear (it "fails closed"). For an agent it checks, in order:
1. the code exists, is not retired, and has a version you approved that has not changed since;
2. the agent is active and the item allows `ai_agent`;
3. there is a grant that is approved, not revoked and not expired;
4. the action class is in the grant;
5. the certification is current: approved SOP, accepted scenario evaluation, a **passed, human-verified practical run in a practice project**, owner approval, not expired (see [academy-certification.md](academy-certification.md)); if the item has its own approved practical, the agent must have passed that too;
6. for `external_send`, `spend`, `code_change` and `deploy`, the switch `OPS_FLAG_AGENT_ACTIONS` is on;
7. the budget for the period has room;
8. the approval policy.

Every decision, including every refusal, writes a row to the audit log (who asked, for whom, which code and action, the estimate, the decision and why).

## Connector actions: spend, publish and DNS need your approval of the exact action (N-02)

When a client connector would spend money (an ad change), publish (a scheduled post) or change DNS, the gate is only the first step:
1. The request records exactly what will happen: which client, which ad account or channel or DNS zone, the audience or target, the most it may spend, and the content (post text, DNS diff, campaign settings). It is reduced to a fingerprint (a sha-256 hash).
2. If the gate does not refuse, you get an approval of kind **ad change**, **publish** or **DNS change** in the approval queue. It shows that summary and an expiry (one day by default, at most seven). You approve with your authenticator code. These action classes always come to you, and so does anything a grant marks `every_action`, or `above_threshold` when the amount is above the threshold.
3. Only then is a one-time pass issued to the executor. It lasts 15 minutes at most and never longer than your approval. The database keeps only a fingerprint of the pass. The pass works once, even if two workers try at the same moment.
4. The action must match what you approved. A different budget, audience, account, text or DNS change is refused and needs a new approval. Spend is recorded against the grant's budget when the action succeeds.

Revoking the grant, suspending the person or agent, or letting the approval expire stops the action before the pass is issued. Code: `server/ops/connectors/authorizations.ts`; details in [connector-framework.md](integrations/connector-framework.md).

## How autonomy grows over time

Nothing is hard-coded as "agents may only draft". Autonomy grows one grant at a time, as an agent earns trust:

1. **Draft:** `read` and `draft`, `every_action`. The agent prepares; you or the team decide.
2. **Internal work:** add `write_internal` with `above_threshold`, so small internal changes go ahead.
3. **External with approval:** add `external_send` (or `code_change`, for example website or SEO implementation) with `every_action`, and turn on `OPS_FLAG_AGENT_ACTIONS`.
4. **External within a budget:** move to `above_threshold` or `post_review` with a budget cap you are comfortable with.

At every step you can narrow, pause the agent, revoke the grant, or turn off the switch, and the next action stops.

## What is not built yet

- Nothing calls the gate to execute real work; there is no executor, dispatch queue or budget reservation yet (DEV-151, DEV-070). Connector actions have the approval and one-time pass described above, but no executor uses them yet.
- The Task Desk ([task-desk.md](task-desk.md)) is the first caller. When a workflow run gets "needs approval", it creates an owner approval of kind `workflow_run`, bound to the exact run. Approving starts the run; rejecting cancels it and its task.
- For anything other than connector actions and Task Desk runs, when the gate says "needs approval", no approval request is created automatically yet.
- The catalog and module tables are empty until you provide the real catalogs; no prices, costs or hours were invented.
