set search_path = ops;
-- 0055 Package terms and cost breakdown on catalog item versions (launch
-- finish line, item 3: Quick Wins catalog and pricing).
--
-- - terms: what the client buys, versioned and owner-approved with the
--   price: summary, deliverables, exclusions, turnaround (business days),
--   revision rounds, fee type (one_time, setup or recurring with an
--   interval), third-party fees (who pays, amount or unknown) and what the
--   client provides. Shown to the client in proposals and agreements.
-- - cost_breakdown: the owner's internal delivery cost, part by part
--   (labor, software, third party, contractor, other). A part whose amount
--   is unknown is stored as null and flagged; it is never counted as zero.
--   Owner only; never sent to managers, staff or clients.
-- Both are left out of a version's content hash while empty, so versions
-- approved before 0055 keep their approved hash.
-- Additive only. Ships empty: the Quick Wins packages are loaded by the
-- owner through the catalog import (drafts, then owner approval).
-- Never applied to staging or production without the owner's approval and
-- a backup. Rollback: 0055_catalog_terms.down.sql.
alter table catalog_item_versions
  add column terms jsonb check (terms is null or jsonb_typeof(terms) = 'object'),
  add column cost_breakdown jsonb not null default '[]' check (jsonb_typeof(cost_breakdown) = 'array');
