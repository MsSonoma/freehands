-- Small owner-scoped Realtime invalidation; no lesson, answer or plan data is published.
create schema if not exists syllabus_internal;
revoke all on schema syllabus_internal from public, anon, authenticated;

create table public.syllabus_live_signals (
  learner_id uuid primary key references public.learners(id) on delete cascade,
  version bigint not null default 1,
  changed_at timestamptz not null default clock_timestamp()
);
alter table public.syllabus_live_signals enable row level security;
revoke all on public.syllabus_live_signals from public, anon, authenticated;
grant select on public.syllabus_live_signals to authenticated;
create policy syllabus_live_signals_owner_read
  on public.syllabus_live_signals for select to authenticated
  using (exists (
    select 1 from public.learners l
    where l.id = syllabus_live_signals.learner_id
      and l.facilitator_id = (select auth.uid())
  ));

-- Runs only as a trigger on the tables below; authenticated users cannot call
-- it or write a signal directly. Actual syllabus reads still use the existing API.
create function syllabus_internal.mark_syllabus_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_id uuid;
  new_id uuid;
begin
  if tg_op = 'UPDATE' and to_jsonb(old) is not distinct from to_jsonb(new) then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    old_id := (to_jsonb(old)->>tg_argv[0])::uuid;
  end if;
  if tg_op <> 'DELETE' then
    new_id := (to_jsonb(new)->>tg_argv[0])::uuid;
  end if;
  insert into public.syllabus_live_signals as signals (learner_id)
    select l.id from public.learners l
    where l.id = old_id or l.id = new_id
    order by l.id
    on conflict (learner_id) do update
      set version = signals.version + 1, changed_at = clock_timestamp();
  return null;
end
$$;
revoke all on function syllabus_internal.mark_syllabus_changed() from public, anon, authenticated;

-- Only active planning changes and committed execution/review changes are live.
-- Exclude session heartbeats and unadopted forecast revision inserts.
create trigger syllabus_live_active_plan
after insert or update of active_revision_id or delete on public.syllabi
for each row execute function syllabus_internal.mark_syllabus_changed('learner_id');

create trigger syllabus_live_learner_review_settings
after update of approved_lessons, daily_followups_enabled, weekly_reviews_enabled, weekly_review_day on public.learners
for each row execute function syllabus_internal.mark_syllabus_changed('id');

create trigger syllabus_live_lesson_attempt
after insert or update of ended_at, ended_reason, instructional_teacher or delete on public.lesson_sessions
for each row execute function syllabus_internal.mark_syllabus_changed('learner_id');

create trigger syllabus_live_terminal_event
after insert on public.lesson_session_events
for each row when (new.event_type in ('completed','incomplete','restarted','exited','concluded'))
execute function syllabus_internal.mark_syllabus_changed('learner_id');

create trigger syllabus_live_evidence_conclusion
after update of ended_at, evidence_status on public.learning_evidence_sessions
for each row execute function syllabus_internal.mark_syllabus_changed('learner_id');

do $$
declare
  source_name text;
begin
  -- All of these supply learner-scoped rows to the two Syllabus projections.
  foreach source_name in array array[
    'lesson_schedule', 'syllabus_lesson_associations', 'syllabus_slate_assignments',
    'no_school_dates', 'syllabus_lesson_removals', 'syllabus_legacy_activity_records',
    'learning_review_runs', 'learning_review_events', 'learning_review_teacher_preferences'
  ]
  loop
    execute format(
      'create trigger syllabus_live_projection_change after insert or update or delete on public.%I for each row execute function syllabus_internal.mark_syllabus_changed(%L)',
      source_name, 'learner_id'
    );
  end loop;
end
$$;

alter publication supabase_realtime add table public.syllabus_live_signals;
