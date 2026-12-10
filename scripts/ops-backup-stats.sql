-- Integrity fingerprint of the ops data, used by scripts/ops-backup.sh (inside
-- the same snapshot pg_dump reads) and scripts/ops-restore-drill.sh (on the
-- restored copy). Both must print byte-identical JSON for the drill to pass,
-- so every object and array below has a fixed order.
--
-- Prints ONE line of JSON. Read-only. Contains counts, sums and migration
-- ids only: no names, emails or other client data.
select json_build_object(
  'organizations', (select count(*) from ops.organizations),
  'clients', (select count(*) from ops.clients),
  'engagements', (select count(*) from ops.engagements),
  'approvals', (select count(*) from ops.approvals),
  'ledger_entries', (select count(*) from ops.ledger_entries),
  -- Integer minor units per currency and kind, as text so no JSON reader
  -- rounds a bigint.
  'ledger_sums', coalesce((
    select json_object_agg(k, s order by k) from (
      select currency || ':' || kind as k, sum(amount_minor)::text as s
      from ops.ledger_entries group by currency, kind) x), '{}'::json),
  'row_counts', coalesce((
    select json_object_agg(tablename,
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text::bigint
      order by tablename)
    from pg_tables where schemaname = 'ops'), '{}'::json),
  'tables', (select count(*) from pg_tables where schemaname = 'ops'),
  'indexes', (select count(*) from pg_indexes where schemaname = 'ops'),
  'constraints', (select count(*) from pg_constraint where connamespace = 'ops'::regnamespace),
  'constraints_not_validated', (select count(*) from pg_constraint where connamespace = 'ops'::regnamespace and not convalidated),
  'triggers', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
               where c.relnamespace = 'ops'::regnamespace and not t.tgisinternal),
  'migrations', (select coalesce(json_agg(json_build_object('id', id, 'checksum', checksum) order by id), '[]'::json)
                 from public.ops_schema_migrations)
);
