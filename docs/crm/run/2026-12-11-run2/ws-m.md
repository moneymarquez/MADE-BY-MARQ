# Workstream M: money correctness (independent review findings)

**Branch:** `worktree-agent-a91ac46c10af70ba3` (from `claude/new-session-y02hvu` at `d2c423e`) · **Migration:** none (0047 not used, see finding 2)

Commissions are still calculated and shown only. Nothing pays out, and no amount comes from the browser. No live model or payment provider is called. The gateways are tested with a stub Anthropic client and an injected `fetch`.

## Finding 1: commission claw-back used the wrong rule; charge-backs kept their commission

**Confirmed.** `commissionLines` looked up the rule in effect on the refund's own day (`ruleOn(rules, p.day)` for every row). A refund after a rate change was therefore clawed back at the new rate, and a refund under a flat rule clawed back nothing. `paymentsFor` read only `payment` and `refund` (`le.kind in ('payment','refund')`), so a lost dispute's final debit never reduced commission.

**How disputes are represented (0022, `reconciliation.ts`):** when a dispute opens, a `dispute_hold` (−amount) is written. When it closes, a `dispute_release` (+amount) is written. A lost dispute also writes `dispute` (−amount), the final debit. Inquiries move no money. A won dispute is therefore hold + release, which nets to 0. A lost one nets to −amount.

**Rule chosen (documented on `commissionLines` and `paymentsFor`):**
- A payment earns under the rule in effect on **its own** local day. This is unchanged.
- A `refund`, or a `dispute` (the final debit of a lost dispute), reverses what the payments of **the same billing installment** (ledger `subject_id`) earned. The reversal is pro rata to the share of those payments given back, whatever rule is in effect at the time of the reversal. The line keeps the original rule version.
- Reversals are cumulative and capped. Money given back on an installment counts only up to what was paid on it, so a refund after a lost dispute of the same money reverses nothing more. The running total is rounded with exact BigInt arithmetic, half away from zero, so partial refunds that add up to the whole payment reverse exactly what it earned.
- `dispute_hold` and `dispute_release` are ignored. An open dispute leaves the commission earned until it is lost, and a won dispute changes nothing.
- **Behaviour change:** flat commissions are reversed too. A refunded or charged-back first payment no longer keeps its bounty; the reversal is pro rata, like percentage commissions. A refund of a *later* payment still leaves a flat commission alone, because that payment earned nothing. Before this change, flat rules were "never clawed back".
- A reversal on an installment whose payments earned nothing (for example, payments made before any rule existed) produces no line.

**Change:** `server/ops/commission-calc.ts`: `PaymentRow` gains `installmentId`, kind `MoneyKind = payment | refund | dispute`, and `commissionLines` is rewritten. `server/ops/people-money.ts` (`paymentsFor`): reads `payment`, `refund` and `dispute`, and passes the installment id. Its joins to installments and schedules are now also org-scoped.

## Finding 2: "one live attribution per client" was not enforced across lead → client

**Confirmed.** The unique indexes in 0044 cover `client_id` and `lead_id` separately. The cross-check in `attribute()` (a lead's `client_id` against a direct client credit) was a read with no lock, so two concurrent requests could both pass it. A test that removes the lock gets `[200, 200]`. Separately, a lead credited *before* it is linked to a client that already has a credit (a conversion, or `crm.ts` linking merged duplicates) left two live credits. `paymentsFor` then let **both** payees earn on the same payments.

**Rule chosen:** only one payee ever earns on a client's payments. Among the live attributions that resolve to the client (directly, or through `leads.client_id`), the one that earns is chosen by earliest `attributed_at`, then earliest `created_at`, then lowest id. A later credit can never take earnings from an earlier one. Voiding the winner hands the client to the next live credit.

**Change (`server/ops/people-money.ts`):**
- `attribute()` takes a transaction advisory lock per organization (`referral_attribution:<org>`) before its checks. It also share-locks the lead row so that a conversion cannot link the lead in the middle of the check.
- A new SQL fragment, `CREDITED_CLIENTS`, uses `distinct on (client)` ordered by the rule above. `paymentsFor` uses it, so only the winning payee's clients feed commission.
- `listAttributions` returns an `earns` flag, so the owner can see which of two credits is the one that earns. The UI does not show it yet.

**Migration 0047: not added.** The invariant spans `referral_attributions` and `leads.client_id`. `leads.client_id` changes after attribution (conversion, merging duplicates), and refusing those updates in a trigger would block normal CRM operations. A trigger on `referral_attributions` alone would only repeat what the lock already guarantees. The earning-time resolution is what makes double earning impossible in every case, including the lead linked later, and it needs no schema change.

## Finding 3: model gateway cost accounting

**Confirmed.**
- (a) `AnthropicGateway.complete` threw a plain `ProviderError` on `stop_reason: 'refusal'` after tokens were spent. The runtime's catch called `finish` with no cost, so the run ended `failed` with cost 0, and neither `spent_minor`, the ledger nor the caps saw the spend. In practice the unpriced-returned-model path fell back to the requested price, but it would still have thrown with nothing booked if neither model was priced.
- (b) For OpenAI-style responses, `usage?.prompt_tokens ?? 0` meant a response with no usage cost 0.
- (c) The estimate used chars/4, which undercounts non-Latin text by up to 4×.

**Change:**
- `server/ops/model-gateway.ts`:
  - New `ModelSpendError` carries `spent` (cost, usage, model, priceVerified). It mirrors `ProviderError`'s fields rather than extending it, because `providers.ts` imports this module and a subclass hit a circular-import crash.
  - Anthropic: the requested model must be priced before the call. After the call, the cost is always computed. On a refusal, or when the returned model has no price, the gateway throws `ModelSpendError`. An unpriced returned model is costed at the requested model's price, with `priceVerified=false`, and the draft is discarded.
  - Missing Anthropic usage fields fall back to the worst case.
  - OpenAI-style: a missing or invalid `prompt_tokens` uses the conservative prompt estimate, and a missing `completion_tokens` uses the full `maxOutputTokens`. `usageEstimated: true` is set on the response.
  - The estimate is now `conservativeTokens` = ceil(UTF-8 bytes / 3) + 16 framing tokens per message, plus the full output allowance. That is about a third above English token counts, and it stays above the real count for CJK text. `approxTokens` (chars/4) is now used only for the fixture's reported usage.
  - The Anthropic gateway accepts an injected client, for tests.
- `server/ops/agent-runtime.ts`: the catch around `gateway.complete` passes `ModelSpendError.spent` to `finish`. `finish` already books `cost_minor`, tokens, `spent_minor` and an `agent_cost` ledger entry whenever cost > 0.

## Tests

| File | Count | Covers |
|---|---|---|
| `tests/ops/ws-m-money.test.ts` (new) | 13 (4 commission rules, 5 gateway, 4 DB) | Pure: rate raised and rate cut between payment and refund (claw-back = original earning), partial refunds that are pro rata and sum exactly, over-refund cap, refund only on its own installment, lost dispute reverses once (no double reversal with a later refund), no line when nothing was earned, flat bounty reversed pro rata. Gateway (stub client / injected fetch): conservative estimate incl. CJK, Anthropic refusal → `ModelSpendError` with cost 80, unpriced returned model costed at requested price, unpriced requested model refused before any call, OpenAI-style no usage = worst-case estimate, partial usage. DB: rate change between payment and refunds (−4,000 at v1, then 0 total), lost dispute reverses / won dispute and open dispute do not, concurrent lead + client credit → exactly one 200 and one 409 (×4), lead credited before being linked to an already credited client → only the first credit earns, `earns` flag, void hands over. |
| `tests/ops/ws-a-runtime.test.ts` | 14 (1 new) | New: a refused live call books its cost of 20 to `agent_runs.cost_minor`, the tokens, the ledger and `spent_minor`; an OpenAI-style response with no usage books cost = the run's `estimate_minor`. |
| `tests/ops/ws-i.test.ts` | 11 | Pure test updated for `installmentId` (the refund is tied to the 15% payment, −3,000 at v2). |
| `tests/ops/analytics-billing.test.ts` | 11 | unchanged, passes |
| `tests/ops/migrations.test.ts` | 8 | unchanged, passes (no migration added) |

Full `tests/ops` run: 66 files passed, 21 skipped (browser); 742 tests passed, 148 skipped. `npx tsc --noEmit -p tsconfig.server.json` is clean. `npm run lint` exits 0, with no new warnings in the touched files.

## What is left

- **Academy live evaluations (`academy-loop.ts`):** if a live call throws `ModelSpendError` partway through the scenario set, the whole evaluation aborts. The spend of earlier calls, and of the failing one, is not booked, because the ledger row is keyed on the evaluation id, which does not exist yet. The ceiling still bounds it. It should book what was spent before rethrowing, which needs a subject id for an aborted evaluation.
- **UI:** the attributions list could show the new `earns` flag ("not earning: another credit came first"). Statement lines already show the `Refund:` / `Lost dispute:` rule text and the kind label.
- **Open disputes keep commission earned until they are lost.** If the owner wants commission held while a dispute is open, the rule would treat `dispute_hold`/`dispute_release` as a temporary reversal. That is a product choice.
- The flat-commission reversal is a behaviour change: tell the owner before relying on old flat statements.
