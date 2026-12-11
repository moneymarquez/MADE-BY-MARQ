set search_path = ops;
drop table if exists design_feedback;
drop trigger if exists design_versions_append_only on design_versions;
drop table if exists design_versions;
drop function if exists design_versions_append_only();
drop table if exists design_documents;
