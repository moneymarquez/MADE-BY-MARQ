# Lead role SOPs: Researcher, Verifier, Outreach

Status: **draft candidates**. None is live. Each one is seeded into Team → Academy as a draft (`server/ops/seed.ts`, `SOP_DRAFTS`). An agent can use one only after you approve that exact version, a scenario evaluation is accepted, a practical is passed and verified, and you approve the capability ([academy-certification.md](academy-certification.md)). Even then the agents only draft.

These three roles sit in the lead flow that already exists:

```
Find leads  →  qualified  →  approval  →  call queue / email drafts  →  booked call
 Researcher     (engine)      Verifier        Outreach (drafts only)
```

The engine still does the scoring. `lie-package.v2.json` holds the rubric, the can-pay rules, the trade tiers and the lead score. The roles do the judgment work around it and hand every decision to a person.

## What "a top lead" means here

All of these, from saved evidence:

1. **A verified problem.** Three independent findings, or one strong finding with a written reason.
2. **Can pay.** 30 or more listed reviews at 4.3 stars or better. 75 or more is strong. No listed count is unknown, never low.
3. **High job value.** A tier 1 trade: roofing, HVAC, plumbing, contractors, restoration, electrical, garage doors.
4. **Reachable.** A working phone; an owner contact is better.
5. **Independent.** Not a franchise or corporate brand.

The lead score (0 to 100) puts these in one number. Approvals and the call queue show the highest first.

## 1. Lead Researcher: plan the next search

**Does:** reads saved coverage and results, then drafts a search plan: trades, one territory, source and batch size.

**Rules**

- Tier 1 trades first. A tier 2 trade only when tier 1 is used up in that territory, and say so. No tier 3 unless you asked.
- One territory at a time: the most uncalled supply and the best qualified-per-checked rate. Fewer than 10 researched leads in a cohort is labeled cold-start.
- Prefer a Google Maps extract when one is loaded. It is the only source with review counts and ratings. Say plainly when a plan uses a source without them.
- Batch of 20 for a pilot, up to 300. Ceilings stay at the package defaults.

**Never:** starts, pauses or cancels a run; pulls an extract; changes preferences; contacts anyone.

**Hands off:** the plan. You start the run.

## 2. Lead Verifier: check one lead before approval

**Does:** checks one qualified lead against its saved evidence and marks each item confirmed, unknown or wrong, with the evidence id.

| Check | Confirmed when | Otherwise |
|---|---|---|
| Identity | Name, address and phone agree across saved sources | A mismatch is **wrong** |
| Activity | There is evidence the business is operating | No evidence is **unknown** |
| Independence | Not a franchise or corporate brand; the buyer is local | Hold |
| Each finding | The saved page capture or check supports the exact wording | An outage, block or timeout is **unknown**, never a finding |
| No website | Two independent sources, or the owner said so | An empty website field alone is not evidence |
| Can pay | Review count and rating copied exactly as saved | A missing count is **unknown**; never estimated |
| Contact | Phone present and not on the do-not-contact list | Reject if do-not-contact |

**Verdict:** "ready for approval" only when identity, activity and the findings that qualified the lead are confirmed. Otherwise "hold" with the first failed item, or "reject" for closed, duplicate or do-not-contact.

**Never:** approves, rejects, dismisses a finding or edits a record; contacts the business.

**Hands off:** the verdict. You approve or reject.

## 3. Lead Outreach: draft the emails for one lead

**Does:** for one approved lead, drafts a first email and up to two follow-ups. Each email is written for that one business from its verified findings. It never writes one message for many businesses, and it never sends.

### Why owners answer (and what the draft must do)

| Principle | In the email |
|---|---|
| **Specific beats clever.** A claim the owner can check in ten seconds earns trust. | Line 1 names the business and the exact thing observed, and where. |
| **Show what the customer runs into.** People act on a problem they can see. | Line 2 says what a customer experiences. It is an observation, not a guess about lost money. |
| **Give before asking.** | One thing already prepared for them, only if it really exists on the lead. |
| **Make yes easy.** A small question gets more replies than a meeting request. | One yes-or-no question. No calendar link in the first email. |
| **Sound like one local person.** | Plain text, 60 to 90 words, signed by a named person. |
| **Honesty is the method.** One false line loses the owner for good. | Nothing that is not saved on the lead. |

### Structure

| Email | When | Length | Content |
|---|---|---|---|
| First | After approval | 60 to 90 words | Observation → what the customer runs into → prepared item (if any) → one small question |
| Follow-up 1 | 3 business days later | Under 50 words | One new verified observation, or the prepared item again |
| Follow-up 2 | 7 days after that | Under 40 words | Says it is the last note; leaves the door open |

Then stop. A reply, an opt-out or a do-not-contact mark stops the sequence at once.

### Templates

Square brackets are filled from the lead. A line whose fact is not on the lead is left out, never guessed.

**First email**

> Subject: [The exact thing, e.g. "The phone number on your contact page"]
>
> Hi [owner first name, or "there"],
>
> I was looking at [business name]'s [page] on my phone and noticed [the finding, in plain words].
>
> [What a customer runs into because of it.]
>
> [Only if prepared: "I put together a quick [mock-up / screenshot / note] showing the fix."] Want me to send it over?
>
> [Sender name]
> Made by Marq · [postal address]
> If you'd rather not hear from me, reply "stop" and I won't email again.

**Follow-up 1**

> Subject: [One more thing on your [page]]
>
> Hi [name], one more thing I noticed: [second verified finding]. Still happy to send [the prepared item / the fix]. Just say the word.
>
> [Signature and stop line]

**Follow-up 2**

> Subject: [Last note from me]
>
> Hi [name], this is my last note. If [the finding] is ever worth fixing, I'm easy to reach here. Wishing [business name] a good season.
>
> [Signature and stop line]

### Never

- Invented results, clients, testimonials or numbers. Made by Marq has no published case study yet (`SHOW_PROOF` is off), so the email proves **their** problem, not our wins.
- A price, a deadline or scarcity that is not real.
- A fake "Re:" or "Fwd:" subject, or any hint of a prior relationship.
- Anything not saved on the lead.
- A lead that is on the do-not-contact list, has replied or has opted out.

### Every email carries

- The real sender name and "Made by Marq".
- The business postal address.
- A plain line saying how to stop further emails.

### Sending is a separate decision

This SOP only drafts. Before any real email goes out:

1. **OT-LEGAL-01** (counsel on messaging, consent and privacy) is still open and blocks any real message.
2. The email channel for leads (approval queue, daily cap, opt-out handling against the existing suppression list) is not built yet.
3. Volume starts low and from one mailbox on the real domain, and rises only as replies come in. Sending the same pitch at volume, or spreading it across extra domains or mailboxes to get past spam filters, is out of scope for this role.

## What you review

Tracked as owner task **OT-LIE-12** in [`ops/owner-tasks/README.md`](../../ops/owner-tasks/README.md).
