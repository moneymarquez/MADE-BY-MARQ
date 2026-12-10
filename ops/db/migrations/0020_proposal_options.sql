-- 0020 Proposal options (DEV-132; spec 12 §7, D-28).
--
-- A proposal version can carry up to three options, each built on the
-- server from owner-approved catalog item versions (and, optionally,
-- diagnostic recommendations that name a catalog item). Prices and totals
-- are computed on the server and snapshotted into `options`; the content
-- hash covers them. The client accepts exactly one option: its key is
-- `accepted_option`, and the accepted hash covers the version plus that
-- option. `price_confirmations` records the owner's explicit, per-line
-- confirmation of a price that was no longer approved in the catalog at
-- approval time.
--
-- A version with `options is null` behaves exactly as before. Additive
-- only: the approvals kind check is unchanged (proposals keep kind
-- `proposal`).
set search_path = ops;

alter table proposal_versions
  add column options jsonb,
  add column accepted_option text,
  add column price_confirmations jsonb not null default '[]';

alter table proposal_versions add constraint proposal_options_shape check (
  options is null or (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 1 and 3));
alter table proposal_versions add constraint proposal_accepted_option check (
  accepted_option is null or (
    status = 'accepted'
    and accepted_option ~ '^option-[1-3]$'
    and options @> jsonb_build_array(jsonb_build_object('key', accepted_option))));
alter table proposal_versions add constraint proposal_price_confirmations_shape check (jsonb_typeof(price_confirmations) = 'array');
