# Lead autopilot

A saved lead search can refill itself once a day. Switch it on per search in **Find leads → Autopilot**.

## What it does

Once a day, for each search that has it on:

1. Counts the leads of that search still waiting on a person: qualified, pending approval or approved, and never called.
2. If that count is at or above **Refill when fewer than**, it does nothing.
3. Otherwise it starts one run looking for **Leads to find a day** more qualified leads. It is the same bounded run as the Find leads button, with the same ceilings, and it continues where the last run stopped in the extract, so nothing is researched twice.
4. New leads are scored and wait in Approvals, highest lead score first.

It picks the extract itself: one that has records for the search's state, Google Maps extracts first because only they carry review counts for the can-pay score.

## Approving by itself (optional)

Each search can also carry **Approve by itself at lead score** (1 to 100, blank = off). With a score set, a new lead goes straight to the call queue when all of these hold:

- its lead score is at or above the number,
- it has a phone number,
- it is not on the do-not-contact list.

Everything else waits in Approvals as before. The approval is recorded in the name of the person who set the score, with the note "Approved by autopilot: lead score N (minimum M)", and each one is in the audit log (`lie.lead_auto_approve`).

Three rules keep a person in charge:

- **New leads only.** Setting or changing the score applies to leads found from then on. Leads already waiting stay with a person.
- **Looked at once.** A lead autopilot has looked at is never looked at again, so sending one back to pending, or rejecting it, is never undone.
- **Same person rule.** If the person who set it is no longer an active owner or manager, nothing is approved.

The lead score is need 40, can pay 35, trade tier 15, known owner 10. Without Google Maps review data the can-pay part sits at 14 of 35, so the highest possible score is 79. Pick the number after looking at the scores on your approved leads.

## What it never does

- Contact a business, by any channel.
- Reject a lead, or approve one unless a score is set for it (above).
- Change a score, a preference or a run ceiling.
- Pull a fresh extract. When the loaded extracts for a state are used up it stops and says so on the card.

## Who can switch it on

An owner or manager. Runs are created in that person's name and use their saved preferences. If that person is later suspended or is no longer an owner or manager, autopilot stops for that search until someone switches it on again.

## What the card shows

| Last check | Meaning | What to do |
|---|---|---|
| Started a search | A run is looking for more leads | Nothing. Leads arrive in Approvals |
| Already ran today | Today's run exists; one run a day | Nothing |
| Enough leads waiting | The queue is at or above the refill number | Approve and call |
| A search is still running | An earlier run has not finished | Nothing |
| No extract for this state | No loaded extract has records for the state | Load or pull one from Sources |
| Extract used up | Every loaded extract for the state was searched to the end | Pull a fresh one from Sources |
| Stopped | The person who switched it on is no longer an active owner or manager | Switch it on again |

Every switch and every daily check is in the audit log (`lie.autopilot_set`, `lie.autopilot_check`).

## Settings

| Setting | Default | Range |
|---|---|---|
| Leads to find a day | 25 | 1 to 300 |
| Refill when fewer than | 30 | 1 to 500 |
| Approve by itself at lead score | Off | 1 to 100 |

No environment variable or flag is needed. It is off for every search until someone switches it on. The worker checks every ten minutes and runs each search at most once a day (UTC).
