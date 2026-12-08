set search_path = ops;
alter table memberships drop constraint if exists memberships_organization_id_client_id_fkey;
alter table invitations drop constraint if exists invitations_organization_id_client_id_fkey;
drop table if exists follow_ups, notes, consents, attributions, external_id_map, leads, import_batches,
  stage_transitions, engagements, contacts, client_access, clients cascade;
