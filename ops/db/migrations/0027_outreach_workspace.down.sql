drop table if exists lie_leases;
drop table if exists lie_neighborhood_members;
drop table if exists lie_neighborhoods;
delete from lie_call_attempts where outcome in ('not_interested', 'meeting_booked');
alter table lie_call_attempts drop constraint lie_call_attempts_outcome_check;
alter table lie_call_attempts add constraint lie_call_attempts_outcome_check
  check (outcome in ('no_answer', 'voicemail', 'front_desk', 'wrong_number', 'declined', 'callback', 'interested', 'do_not_contact'));
