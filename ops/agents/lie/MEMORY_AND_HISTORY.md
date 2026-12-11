# Memory and history

- **Runs:** cursor, stage counts, usage against the ceilings, and failures. A run survives restarts and resumes from its line offset.
- **Findings:** status history (`history` jsonb). Owner corrections are kept and never overwritten by a re-check.
- **Pitches:** every edit is a new version. Each attempt stores the pitch version and the offer and price quoted.
- **Call sessions:** the opportunity order is fixed at start, along with the position and per-lead drafts.
- **Follow-ups:** a reschedule history with the reason and who changed it.
- **Questionnaires:** the approved snapshot hash, the send time, the expiry, the answers and the submission.
- **Profiles and artifacts:** a version number and lineage (research, owner input, assumption), with a stale flag.
- **Suppressions:** reason, who added it, and who lifted it and when.
