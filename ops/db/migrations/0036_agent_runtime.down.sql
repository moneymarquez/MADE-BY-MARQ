set search_path = ops;
drop table if exists capability_revocations;
alter table sop_versions drop constraint if exists sop_versions_restored_from_fk;
alter table sop_versions drop column if exists restored_from;
-- Controlled and regression evaluations have no meaning before 0036: the
-- older certification query would read them as SOP evaluations.
update agent_capabilities set evaluation_id = null,
       status = case when status = 'active' then 'suspended' else status end,
       status_reason = case when status = 'active' then 'Rolled back below 0036: its evaluation no longer exists.' else status_reason end
 where evaluation_id in (select id from evaluations where kind is distinct from 'sop');
delete from evaluations where kind is distinct from 'sop';
drop index if exists evaluations_capability;
alter table evaluations drop constraint if exists evaluations_previous_fk;
alter table evaluations drop constraint if exists evaluations_capability_kind;
alter table evaluations drop column if exists kind, drop column if exists capability, drop column if exists scenario_set_hash, drop column if exists trigger,
  drop column if exists previous_evaluation_id, drop column if exists regressed, drop column if exists cost_minor;
drop table if exists academy_knowledge;
alter table agent_assignments drop column if exists paused_at, drop column if exists paused_by, drop column if exists pause_reason;
drop table if exists agent_budget_caps;
drop index if exists agent_runs_agent_reviewed;
drop index if exists agent_runs_task;
drop index if exists agent_runs_stage;
alter table agent_runs drop constraint if exists agent_runs_reviewed_by_fk;
alter table agent_runs drop constraint if exists agent_runs_triggered_by_fk;
alter table agent_runs drop constraint if exists agent_runs_stage_check;
drop trigger if exists agent_runs_stage_default on agent_runs;
drop function if exists agent_runs_stage_default();
-- Outcomes the earlier schema cannot hold: a run that never finished, or
-- was cancelled, is recorded as failed (it produced nothing accepted).
update agent_runs set status = 'failed' where status in ('pending', 'cancelled');
-- An accepted draft is the earlier "completed".
update agent_runs set status = 'completed' where stage = 'accepted' and status = 'proposed';
alter table agent_runs drop column if exists stage, drop column if exists triggered_by, drop column if exists queued_at, drop column if exists started_at,
  drop column if exists finished_at, drop column if exists estimate_minor, drop column if exists provider, drop column if exists input_tokens,
  drop column if exists output_tokens, drop column if exists price_verified, drop column if exists context_refs, drop column if exists step_log,
  drop column if exists cancel_requested_at, drop column if exists cancel_requested_by, drop column if exists cancel_reason,
  drop column if exists reviewed_by, drop column if exists reviewed_at, drop column if exists review_reason, drop column if exists version;
alter table agent_runs drop constraint agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check check (status in ('proposed', 'refused', 'failed', 'completed'));
