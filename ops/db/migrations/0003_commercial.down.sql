set search_path = ops;
drop table if exists onboarding_items, onboarding_checklists, deliveries, approvals, billing_installments,
  billing_schedules, agreement_versions, proposal_versions, appointments, questionnaire_submissions,
  questionnaire_links, questionnaire_versions, questionnaire_templates cascade;
drop function if exists forbid_livemode_change();
