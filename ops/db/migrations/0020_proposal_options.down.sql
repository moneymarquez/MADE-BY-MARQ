-- Rolling back removes proposal options, the accepted option and the
-- owner's per-line price confirmations. Versions built with options keep
-- their (empty) legacy line items and are no longer acceptable through the
-- options path; take a backup first if any exist.
set search_path = ops;
alter table proposal_versions drop constraint if exists proposal_price_confirmations_shape;
alter table proposal_versions drop constraint if exists proposal_accepted_option;
alter table proposal_versions drop constraint if exists proposal_options_shape;
alter table proposal_versions drop column if exists price_confirmations;
alter table proposal_versions drop column if exists accepted_option;
alter table proposal_versions drop column if exists options;
