-- 0010 Agreement-bound pay links (issue #15, DEV-011; decision D-03 option C).
--
-- When an agreement is sent through DocuSeal, a pay link is issued for the
-- agreement itself and passed to DocuSeal as the client's redirect after
-- signing. Installments only exist once the client has signed, so this link
-- names the agreement; the pay page resolves it to payment 1 of that
-- agreement's schedule, and shows "please sign first" until the signature
-- is confirmed. A link names exactly one installment or one agreement.
-- Sending the agreement again issues a new link and revokes the old one.
set search_path = ops;

alter table pay_links
  alter column installment_id drop not null,
  add column agreement_version_id uuid,
  add constraint pay_links_agreement_fk foreign key (organization_id, agreement_version_id) references agreement_versions (organization_id, id),
  add constraint pay_links_one_target check (num_nonnulls(installment_id, agreement_version_id) = 1),
  drop constraint pay_links_issued_via_check,
  add constraint pay_links_issued_via_check check (issued_via in ('staff', 'portal', 'agreement_send'));

create unique index pay_links_one_active_agreement on pay_links (agreement_version_id) where revoked_at is null and agreement_version_id is not null;
