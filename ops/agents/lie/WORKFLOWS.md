# Workflows

All screens live under **Outreach** (`/app/outreach/find`, `/calls`, `/follow-ups`, `/scoreboard`).

1. **Find Leads.**
   - Choose a mode, then a territory: a state, then cities or counties, or the agent's recommended territory.
   - Choose trades and optional problem filters, and an extract.
   - Set the batch size: the default is 300; a smaller pilot is allowed.
   - Set the ceilings.
   - Mode signals:
     - *High Demand* requires a weather warning or a documented local impact (date, description, source).
     - *Growth Signals* requires a dated growth signal.
   - The run is a resumable job (`lie.run_step`): it can be paused, resumed or cancelled, and it streams qualified leads as they arrive.
2. **Start Dialing.**
   - Pick 20–30 eligible leads; the order is fixed when the session starts.
   - One full-screen dialog opens: sticky header, pinned strip, evidence and conversation columns, and outcome controls in the bottom-right.
   - Notes are drafts, saved per lead.
3. **Outcomes:** no answer, voicemail, front desk, wrong number, declined (stage and reason), callback (reason, local date/time and time zone, ask-for), interested, do-not-contact. Each outcome is saved once and idempotently, and the dialog moves to the next lead.
4. **Follow-ups:** buckets for overdue, today and upcoming. A reschedule keeps its history.
5. **Interested** opens the intake drawer, then booking with three explicit actions:
   1. Save the prospect to Made by Marq (company, contact, engagement and a converted lead with origin).
   2. Choose a free slot, with optional Meet and invite.
   3. Check the status, which is reconciled from the appointment and the delivery.

   With the calendar flag off, an ICS email draft is created for approval instead.
6. **Questionnaire:**
   - The draft is assembled from about 10 core prompts plus service modules, each with a provenance badge.
   - Edit it, approve that exact version, then send. Sending creates an expiring, scoped link and an email draft for approval.
   - The guest page (`/portal.html#/lq/<token>`) offers palette swatches with contrast checks, domain checks and autosave.
7. **Presales:**
   - A versioned business profile; the respondent's corrections win over research.
   - Mock-up brief and plan artifacts with lineage; they are marked stale when the profile changes.
   - Then the meeting outcome.
8. **Handoff:** it needs an accepted proposal version. It links exactly one engagement and project (unique per engagement), and payments come from billing, never from LIE.
9. **Scoreboard:** every rate shows its count and its named denominator.
