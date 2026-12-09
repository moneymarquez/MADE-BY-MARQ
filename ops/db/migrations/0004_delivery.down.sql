set search_path = ops;
drop table if exists service_issues, service_cycles, service_plans, releases, artifact_versions, artifacts,
  dispatch_captures, task_dependencies, tasks, plan_milestones, plan_versions, projects cascade;
