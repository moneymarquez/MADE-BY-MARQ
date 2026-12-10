set search_path = ops;
-- Rolling back removes the reconciliation queue, the refund and dispute
-- records, and the dispute hold/release ledger rows (their kinds no longer
-- exist before 0022). The ledger becomes writable again as it was.
drop table if exists reconciliation_items;
drop table if exists reconciliation_runs;

drop trigger if exists ledger_entries_no_truncate on ledger_entries;
drop trigger if exists ledger_entries_append_only on ledger_entries;
drop function if exists ledger_entries_append_only();
delete from ledger_entries where kind in ('dispute_hold', 'dispute_release');
alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('payment', 'refund', 'dispute', 'agent_cost', 'provider_fee'));

drop table if exists billing_disputes;
drop table if exists billing_refunds;
alter table billing_installments drop column if exists refunded_minor;
