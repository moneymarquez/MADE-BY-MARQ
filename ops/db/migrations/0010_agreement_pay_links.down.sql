set search_path = ops;
drop index if exists pay_links_one_active_agreement;
delete from pay_links where agreement_version_id is not null;
alter table pay_links
  drop constraint if exists pay_links_one_target,
  drop constraint if exists pay_links_agreement_fk,
  drop column if exists agreement_version_id,
  alter column installment_id set not null,
  drop constraint if exists pay_links_issued_via_check,
  add constraint pay_links_issued_via_check check (issued_via in ('staff', 'portal'));
