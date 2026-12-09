# 08. Risk register

**Date:** 2026-12-09.

**Scales:**
- **Likelihood (L)** and **Impact (I):** 1 is low, 3 is high.
- **Score** = L × I.
- **Owner:** the person or task that closes the risk.

| ID | Risk | L | I | Score | Mitigation | Owner / task |
|---|---|---|---|---|---|---|
| R-01 | **A client sees a blank portal at the money step** (portal crash B-01) | 3 | 3 | 9 | Fix and add a browser test before any client invite | DEV-001 |
| R-02 | **Real clients get no pay button, or later installments stall** (B-02, B-04) | 3 | 3 | 9 | Mint the pay link and session on demand for any installment | DEV-010 |
| R-03 | **Someone trusts fixture-only tests as proof** that Stripe, DocuSeal, Resend or Supabase work | 3 | 3 | 9 | Owner-run sandbox journeys with evidence; "verified" status only with evidence | OT-PAY-E2E, OT-AUTH-01 |
| R-04 | **A payment is marked paid on a browser return**, or by a forged webhook | 1 | 3 | 3 | Webhook-only fulfillment with signature verification (kept); return page only polls; HMAC or API re-read for DocuSeal | DEV-010, DEV-011 |
| R-05 | **A pause drops payment webhooks** (the 503 at `app.ts:612`) | 2 | 3 | 6 | Separate the pause from the "not configured" state; always store receipts | DEV-012 |
| R-06 | **Ledger drift from Stripe** (disputes, partial refunds, async ACH) | 2 | 3 | 6 | Ledger kinds, refunded amount, daily reconciliation queue | DEV-013 |
| R-07 | **An unauthorized automatic charge** (saved card, subscription) | 1 | 3 | 3 | Not built without written owner authorization plus a client mandate (D-08) | Owner |
| R-08 | **A WhatsApp message is sent without consent or outside the rules** (marketing template to US numbers, quiet hours, STOP ignored) | 2 | 3 | 6 | Send gate (consent, suppression, 24-hour window, utility template, hours); opt-out wins; legal review before go-live; approval-bound mode first | DEV-053, OT-LEGAL-01 |
| R-09 | **A tenancy bug leaks data across organizations** (no RLS) | 1 | 3 | 3 | Application scoping plus composite foreign keys today; RLS before a second organization | DEV-091 |
| R-10 | **Double-booked meetings** | 2 | 2 | 4 | Database exclusion constraint on holds, freeBusy re-check, post-insert overlap check, reconcile | DEV-052 |
| R-11 | **Google refresh token expires after 7 days** (OAuth app left in Testing) | 2 | 2 | 4 | Set the app to "In production", or use a Workspace Internal app; a token-health check on the System tab | OT-GOOGLE-01, DEV-006 |
| R-12 | **Misleading progress numbers** (milestone progress never written; invented stats on Overview or Analytics) | 3 | 2 | 6 | Compute progress from tasks; data-quality badges; "Not available" instead of 0 | DEV-060, DEV-030, DEV-080 |
| R-13 | **Agent spend overrun, or agents acting beyond approval** | 2 | 3 | 6 | Dedicated Anthropic workspace with a spend limit; pre-flight budget check; drafts only; pause and revoke | DEV-070, OT-AGENT-01 |
| R-14 | **Scope creep toward a generic CRM** (multiple pipelines, products, many modules) | 2 | 2 | 4 | One pipeline; features tied to the lifecycle; defer anything without an owner need | Plan review |
| R-15 | **Imported agent text carries prompt injection or other-business content** | 2 | 3 | 6 | Review → sanitize → re-author; reject the SEO prompt appendices; never load verbatim | DEV-072, OT-AGENT-02 |
| R-16 | **The EcoDeMarq pay broker breaks** (its endpoints exist only on an unmerged branch) | 3 | 2 | 6 | Ops-owned pay API; `PAY_UPSTREAM` switch; then remove EcoDeMarq | DEV-010, DEV-041 |
| R-17 | **Owner bottleneck**: approvals pile up | 2 | 2 | 4 | One approval queue on Overview; batching; mobile layout; a notification digest (later) | DEV-030 |
| R-18 | **The site backend stays disabled**, so there is no live lead ingest | 3 | 2 | 6 | Decide D-17; broker only the intake route; keep the outbound allow-list minimal | DEV-051 |
| R-19 | **Tax mistakes** (Utah services sourcing, prewritten software) | 2 | 3 | 6 | CPA advice before live; Products with tax codes; Stripe Tax only after registration | OT-TAX-01 |
| R-20 | **Docs drift** (stale "not merged" notes, wrong refund expectation, missing audit view) | 3 | 1 | 3 | DEV-007; progress entries updated with every PR | DEV-007 |
| R-21 | **Vendor facts are stale**, because official pages were blocked during research | 2 | 2 | 4 | DEV-002 verification; labels kept until checked | OT-NET-01 |
| R-22 | **No deployment evidence** for anything | 3 | 2 | 6 | Staging first, with dated `/readyz` evidence | OT-STAGING-01 |
| R-23 | **Unreviewed rollback** in production | 1 | 3 | 3 | Rollback gate with an approval reference | DEV-008 |
| R-24 | **Secrets or PII leak into issues, docs or logs** | 1 | 3 | 3 | Env-var names only; audit redaction (exists); hashed phone and IP in consent evidence | All |
