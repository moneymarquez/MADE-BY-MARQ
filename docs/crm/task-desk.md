# Task Desk

The Task Desk is where the 137 workflows from your Automation Field Guide live inside the ops app (**Deliver → Task Desk**). It is not a second system. Each workflow is a row in the Service Catalog, and doing one always creates (or links) an ordinary task on a project. That task holds the progress, the completion evidence and the audit trail, so the project page, "My tasks" and the approval queue work exactly as before.

## What you see

- **Departments → groups → workflows**, in the guide's order. Each department folds open and closed.
- **Search** by code (FG-028), name, group or department.
- **Filter chips:** Client services, **Made by Marq build**, Approved, Drafts, Agent-capable, Implemented, Fixture, Description only.
- **Status chips** on every workflow, always in words (never colour alone). Drafts, unbuilt and unverified items use the outlined (dashed) style:
  - **Approved** / **Draft, not reviewed**: whether you have approved this exact version.
  - **Implementation**, from the reconciliation:
    - *Implemented*: working code exists in the repository, tested on fixtures.
    - *Fixture*: in an open pull request, fixture-tested only.
    - *Description only*: the workflow is written down, but no automation exists yet. People can still do it by hand.
    - *Verified on staging* and *Verified in production* are reserved for when you have checked it there. Nothing is marked verified today.
  - **Not verified**: no workflow and no provider has been checked against a live service.
  - **Made by Marq build**: internal work (49 of 137). It can never be run for a client or put in a proposal.

## A workflow's page ("how to do this")

Everything needed to do the work:
- information you need, prerequisites and owner dependencies;
- the steps ("Do it yourself"), the bot workflow ("AI instructions"), approval and training requirements;
- completion evidence and acceptance criteria, known gaps, and references to DEV briefs.

**Providers** are listed with their API availability (documented, partial, none, internal or unverified) and are always marked **Unverified** until someone checks the vendor. Links open as plain links in a new tab. The app never fetches them.

The **How to do this** panel answers the Explain questions where the data exists: what is this, why it matters, what is happening now (live), what data is used, how the automation works, how to do it by hand, what could go wrong, and how to verify. Until you approve the version, it carries the badge **Draft, not reviewed**.

**Prices, costs and time are blank** for all 137 workflows. The field guide has none, and none were invented. You set them on a version and approve it (D-27, D-28).

## The three ways to do a workflow

| Button | Mode | Who can start it | Needs |
|---|---|---|---|
| **Do it myself** | `owner_manual` (owner) | You | Any version, even a draft. The task is assigned to you. |
| **Do it myself** (manager) | `human_delegate` to themselves | A manager | An approved version. |
| **Delegate** | `human_delegate` | You or a manager | An approved version. Pick the person; the execution gate also applies any limits you set for them. |
| **Assign to agent** | `ai_agent` | You or a manager | An approved version, an agent with access to the project, and an **execution grant you approved** (D-26). |

What happens with an agent (the execution gate, `authorizeExecution`):
- **Not allowed** (no grant, revoked, expired, outside scope, over budget, no current certification): you see the reasons in plain words, and **nothing is created**.
- **Needs your approval** (the grant says every action, or the cost is above its threshold): the run and its task are created and wait. The request appears in your approval queue as **workflow run**. Approving starts the work; rejecting cancels the run and its task. Your approval is bound to the exact run. If the run, the workflow version or the grant changed, it is refused or set aside.
- **Allowed**: the run starts at once, and the task is assigned to the agent.

In every case the agent only **drafts** through the existing supervised path ("Ask agent for a draft" on the project page). Its output is a draft deliverable for a person to review. Nothing is sent, spent or published.

For every run:
- you pick the company and the project, and the task appears on that project;
- a Made by Marq build runs on an internal project (for example, your own company's project) and never carries a client;
- **completing needs evidence**: a note or a file reference that matches the workflow's completion evidence;
- when the person doing the work completes it, the task goes to **in review**, and you or a manager then mark it **done**;
- you or a manager can cancel a run, which cancels its task.

The client record has a **Run a workflow** card that opens the desk for that company. The project page lists the project's **Workflow runs**.

## Importing and approving

1. **Task Desk → Import field guide → Dry run.** This checks all 137 workflows and changes nothing. It shows how many are new, changed, unchanged or refused.
2. **Apply (drafts only).** You confirm with your authenticator code. Every workflow arrives as a **draft**, and nothing is approved automatically.
3. Approve each workflow you want delegated or given to agents: on the workflow, submit its version (`POST /api/catalog/versions/:id/submit`), then approve it in the approval queue. Approval binds the exact content. If anything changes later, you approve again.

**Re-importing is safe.** Importing the same file again does nothing. If the guide changes, only the workflows that changed get a new draft version; the old draft is kept in the history as retired. A draft someone edited by hand in the app is never overwritten. That row is reported instead.

## Traceability

Every workflow keeps its field-guide id:
- the code **is** the id (`FG-001` … `FG-137`);
- `catalog_items.source_id` is unique per organization;
- each version's source reference reads `field-guide v1 FG-###`.

The import file is `ops/catalog/field-guide-v1.json`. It is generated by `node scripts/field-guide-to-catalog.mjs` from `docs/crm/field-guide/field-guide-v1.parsed.json` and `reconciliation-v1.json`; run it with `--check` to confirm the file is current. The mapping:

| Guide | Catalog |
|---|---|
| department | family (`strategy_research`, `design_studio`, `seo`, `marketing`, `sales_client_delivery`, `commerce_finance`, `automation_academy`, `backend_infrastructure`, `product_operations`) and `department` |
| group | `group_name` |
| reconciliation kind | `audience` (client_service or internal_build) |
| steps | workflow and manual instructions |
| do it yourself | the last manual instruction |
| bot workflow | AI instructions |
| completion evidence | completion evidence and acceptance criteria |
| links (+ providers named in the reconciliation) | providers, all unverified; API availability from the classification |
| reconciliation execution modes | execution modes (always including owner manual) |
| reconciliation status | implementation status (exists → implemented, in_pr → fixture, extend/build → description only) |
| owner dependencies, gaps, maps_to | prerequisites, known gaps, references |
| classification | source classification |

## Open questions

- **D-38** (keep or remove Supabase, FG-103) and **D-39** (agents doing client marketing and SEO) are still open. The desk shows those workflows with `ai_agent` as possible. A grant for them should wait for those decisions.
- The guide's §2 suggested internal builds stay out of the catalog. Here they are catalog rows marked **Made by Marq build**, never usable in a proposal, so that the desk can show all 137 in one place.
