-- Distinct terminal educational outcome; existing completed executions are unchanged.
alter table public.lesson_sessions drop constraint if exists lesson_sessions_ended_reason_check;
alter table public.lesson_sessions add constraint lesson_sessions_ended_reason_check
  check (ended_reason is null or ended_reason in ('completed','moved','taken_over','expired','released','concluded'));

alter table public.slate_liftoff_records
  add column if not exists outcome text not null default 'completed' check (outcome in ('completed','concluded')),
  add column if not exists assessment_status text not null default 'full' check (assessment_status in ('full','selected','not_assessed','interrupted')),
  add column if not exists assessment_plan jsonb,
  add column if not exists test_results jsonb not null default '[]'::jsonb check (jsonb_typeof(test_results) = 'array'),
  add column if not exists conclusion_note text,
  add column if not exists conclusion_context jsonb not null default '{}'::jsonb,
  add column if not exists facilitator_fulfillments jsonb not null default '{}'::jsonb;

-- A plan and its question set are immutable once approved, keyed to execution.
create table if not exists public.slate_liftoff_assessment_plans (
  execution_session_id uuid primary key references public.lesson_sessions(id) on delete cascade,
  facilitator_id uuid not null references auth.users(id) on delete cascade,
  learner_id uuid not null references public.learners(id) on delete cascade,
  occurrence_id text not null,
  browser_session_id uuid not null,
  plan jsonb not null,
  instructional_state jsonb not null,
  test_items jsonb not null check (jsonb_typeof(test_items) = 'array' and jsonb_array_length(test_items) > 0),
  test_results jsonb not null default '[]'::jsonb check (jsonb_typeof(test_results) = 'array'),
  conclusion_note text,
  approved_at timestamptz not null default now()
);
alter table public.slate_liftoff_assessment_plans enable row level security;
revoke all on public.slate_liftoff_assessment_plans from public, anon, authenticated;
grant select, insert, update on public.slate_liftoff_assessment_plans to service_role;

create or replace function public.slate_conclusion_transaction(
  p_action text, p_session_id uuid, p_learner_id uuid, p_facilitator_id uuid,
  p_lesson_key text, p_occurrence_id text, p_browser_id uuid,
  p_state jsonb, p_plan jsonb, p_items jsonb, p_results jsonb,
  p_assessment_status text, p_note text, p_title text, p_subject text
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_session public.lesson_sessions%rowtype;
  v_plan public.slate_liftoff_assessment_plans%rowtype;
  v_record public.slate_liftoff_records%rowtype;
  v_state jsonb;
  v_now timestamptz := clock_timestamp();
  v_score numeric;
  v_n integer;
  v_i integer;
begin
  select * into v_session from public.lesson_sessions where id=p_session_id for update;
  if not found or v_session.learner_id is distinct from p_learner_id
    or v_session.lesson_id is distinct from p_lesson_key
    or v_session.instructional_teacher is distinct from 'slate'
    or v_session.session_id is distinct from p_browser_id
    or not exists (select 1 from public.learners where id=p_learner_id and facilitator_id=p_facilitator_id)
    or not exists (select 1 from public.lesson_session_events where session_id=p_session_id
      and event_type='started' and metadata->>'syllabus_occurrence_id'=p_occurrence_id
      and metadata->>'instructional_teacher'='slate')
  then return jsonb_build_object('ok',false,'state','identity_mismatch'); end if;

  select * into v_record from public.slate_liftoff_records where execution_session_id=p_session_id;
  if found then
    if v_record.outcome='concluded' and p_action='read' then return jsonb_build_object('ok',true,'record',to_jsonb(v_record)); end if;
    if v_record.outcome='concluded' and p_action='conclude'
      and v_record.assessment_status=p_assessment_status and v_record.test_results=coalesce(p_results,'[]'::jsonb)
    then return jsonb_build_object('ok',true,'record',to_jsonb(v_record),'existing',true); end if;
    return jsonb_build_object('ok',false,'state','already_ended');
  end if;
  if v_session.ended_at is not null then return jsonb_build_object('ok',false,'state','already_ended'); end if;

  select * into v_plan from public.slate_liftoff_assessment_plans where execution_session_id=p_session_id;
  if p_action='read' then
    return jsonb_build_object('ok',true,'approved',case when v_plan.execution_session_id is not null then to_jsonb(v_plan) else null end);
  end if;
  if p_action='approve' then
    if v_plan.execution_session_id is not null then
      return jsonb_build_object('ok',true,'approved',to_jsonb(v_plan),'existing',true);
    end if;
    if p_plan->>'mode' is distinct from 'selected_objectives'
      or jsonb_typeof(p_plan->'selectedObjectiveIds') is distinct from 'array'
      or jsonb_array_length(p_plan->'selectedObjectiveIds')=0
      or jsonb_typeof(p_items) is distinct from 'array'
      or jsonb_array_length(p_items)<6
    then return jsonb_build_object('ok',false,'state','invalid_plan'); end if;
    insert into public.slate_liftoff_assessment_plans(execution_session_id, facilitator_id, learner_id, occurrence_id, browser_session_id, plan, instructional_state, test_items, conclusion_note)
      values(p_session_id,p_facilitator_id,p_learner_id,p_occurrence_id,p_browser_id,p_plan,p_state,p_items,left(p_note,2000))
      returning * into v_plan;
    return jsonb_build_object('ok',true,'approved',to_jsonb(v_plan));
  end if;
  if p_action='answer' then
    if v_plan.execution_session_id is null or jsonb_typeof(p_results) is distinct from 'array' then
      return jsonb_build_object('ok',false,'state','missing_plan'); end if;
    v_n := jsonb_array_length(p_results);
    if v_n<>1 then return jsonb_build_object('ok',false,'state','invalid_answer'); end if;
    v_i := jsonb_array_length(v_plan.test_results);
    if v_i>0 and v_plan.test_results->(v_i-1)=p_results->0 then
      return jsonb_build_object('ok',true,'results',v_plan.test_results,'existing',true); end if;
    if v_i>=jsonb_array_length(v_plan.test_items)
      or p_results->0->>'itemId' is distinct from v_plan.test_items->v_i->>'id'
      or p_results->0->>'objectiveId' is distinct from coalesce(v_plan.test_items->v_i->>'objectiveId',v_plan.test_items->v_i->>'objective_id')
      or coalesce(p_results->0->>'judgmentStatus','') not in ('correct','partial','incorrect')
    then return jsonb_build_object('ok',false,'state','invalid_result_identity'); end if;
    update public.slate_liftoff_assessment_plans set test_results=test_results||p_results where execution_session_id=p_session_id
      returning * into v_plan;
    return jsonb_build_object('ok',true,'results',v_plan.test_results);
  end if;
  if p_action is distinct from 'conclude' then return jsonb_build_object('ok',false,'state','invalid_action'); end if;
  if p_assessment_status not in ('selected','not_assessed','interrupted')
    or jsonb_typeof(p_results) is distinct from 'array'
  then return jsonb_build_object('ok',false,'state','invalid_results'); end if;
  v_n := jsonb_array_length(p_results);
  if p_assessment_status='not_assessed' then
    if v_plan.execution_session_id is not null or v_n<>0 then return jsonb_build_object('ok',false,'state','assessment_already_approved'); end if;
    v_state := p_state;
  else
    if v_plan.execution_session_id is null or v_n>jsonb_array_length(v_plan.test_items)
      or (p_assessment_status='selected' and v_n<>jsonb_array_length(v_plan.test_items))
    then return jsonb_build_object('ok',false,'state','invalid_results'); end if;
    if p_results is distinct from v_plan.test_results then return jsonb_build_object('ok',false,'state','results_not_saved'); end if;
    v_state := v_plan.instructional_state;
    for v_i in 0..v_n-1 loop
      if p_results->v_i->>'itemId' is distinct from v_plan.test_items->v_i->>'id'
        or p_results->v_i->>'objectiveId' is distinct from coalesce(v_plan.test_items->v_i->>'objectiveId',v_plan.test_items->v_i->>'objective_id')
        or coalesce(p_results->v_i->>'judgmentStatus','') not in ('correct','partial','incorrect')
      then return jsonb_build_object('ok',false,'state','invalid_result_identity'); end if;
    end loop;
    if p_assessment_status='selected' then
      select round(100 * sum(case value->>'judgmentStatus' when 'correct' then 1 when 'partial' then 0.5 else 0 end)/v_n)
      into v_score from jsonb_array_elements(p_results);
    end if;
  end if;
  if jsonb_typeof(v_state->'components') is distinct from 'array' or nullif(v_state->>'protocolVersion','') is null
    then return jsonb_build_object('ok',false,'state','invalid_instructional_state'); end if;

  insert into public.slate_liftoff_records(
    facilitator_id,learner_id,lesson_key,syllabus_occurrence_id,execution_session_id,lesson_title,subject,protocol_version,
    started_at,completed_at,independent_test_percentage,component_state,responsibility_trace,integration_confirmed,
    variation_confirmed,procedure_released,outcome,assessment_status,assessment_plan,test_results,conclusion_note,conclusion_context,facilitator_fulfillments
  ) values (
    p_facilitator_id,p_learner_id,p_lesson_key,p_occurrence_id,p_session_id,p_title,p_subject,v_state->>'protocolVersion',
    v_session.started_at,v_now,v_score,v_state->'components',coalesce(v_state->'trace','[]'::jsonb),
    coalesce((v_state->>'integrationConfirmed')::boolean,false),coalesce((v_state->>'variationConfirmed')::boolean,false),
    false,'concluded',p_assessment_status,coalesce(v_plan.plan,p_plan),p_results,coalesce(nullif(left(p_note,2000),''),v_plan.conclusion_note),jsonb_build_object('effort',coalesce(v_state->'instructionalEffort','[]'::jsonb),'recommendation',v_state->'reviewRecommendation'),coalesce(v_state->'facilitatorFulfillments','{}'::jsonb)
  ) returning * into v_record;
  update public.lesson_sessions set ended_at=v_now,ended_reason='concluded',last_activity_at=v_now where id=p_session_id;
  insert into public.lesson_session_events(session_id,learner_id,lesson_id,event_type,occurred_at,metadata)
    values(p_session_id,p_learner_id,p_lesson_key,'concluded',v_now,
      jsonb_build_object('syllabus_occurrence_id',p_occurrence_id,'instructional_teacher','slate','source','slate-liftoff',
      'assessment_status',p_assessment_status,'record_id',v_record.id,'test_percentage',v_score));
  return jsonb_build_object('ok',true,'record',to_jsonb(v_record));
end;
$$;
revoke all on function public.slate_conclusion_transaction(text,uuid,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,jsonb,text,text,text,text) from public, anon, authenticated;
grant execute on function public.slate_conclusion_transaction(text,uuid,uuid,uuid,text,text,uuid,jsonb,jsonb,jsonb,jsonb,text,text,text,text) to service_role;
notify pgrst, 'reload schema';
