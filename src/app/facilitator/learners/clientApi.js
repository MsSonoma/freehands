"use client";

import { getSupabaseClient, hasSupabaseEnv } from '@/app/lib/supabaseClient';
import { featuresForTier, resolveEffectiveTier } from '@/app/lib/entitlements';

const LS_KEY = 'facilitator_learners';

// Adaptive Supabase schema mode for learners table:
// 'flat'   -> columns: comprehension, exercise, worksheet, test (numbers)
// 'json'   -> column: targets (JSONB) with { comprehension, exercise, worksheet, test }
// 'disabled' -> use localStorage fallback due to incompatible schema
let supabaseLearnersMode = null; // null|'flat'|'json'|'disabled'
let supabaseOwnerColumn = null; // null|'facilitator_id'|'owner_id'|'user_id'|'none'
let supabaseLearnersHasCreatedAt = undefined; // undefined => unknown; boolean once probed

const HUMOR_LEVELS = ['calm', 'funny', 'hilarious'];
const DEFAULT_HUMOR_LEVEL = 'calm';

function isUuid(v) {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function isUndefinedColumnOrTable(error) {
  const msg = error?.message || '';
  return (
    error?.code === '42703' || // undefined_column
    error?.code === '42P01' || // undefined_table
    /column .* does not exist/i.test(msg) ||
    /could not find .* column/i.test(msg) ||
    /relation .* does not exist/i.test(msg) ||
    /schema cache/i.test(msg)
  );
}

function resolveHumorLevel(value, fallback = DEFAULT_HUMOR_LEVEL) {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  return HUMOR_LEVELS.includes(normalized) ? normalized : fallback;
}

function readLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.map(item => ({
      ...item,
      humor_level: resolveHumorLevel(item?.humor_level ?? null, DEFAULT_HUMOR_LEVEL),
      auto_advance_phases: item?.auto_advance_phases !== false,
    }));
  } catch { return []; }
}
function writeLocal(list) {
  // IMPORTANT: Do not persist certain per-learner settings to the local cache.
  // This cache can leak across facilitator accounts on a shared device.
  const sanitized = (Array.isArray(list) ? list : []).map((item) => {
    if (!item || typeof item !== 'object') return item;
    const {
      golden_keys_enabled,
      play_comprehension_enabled,
      play_exercise_enabled,
      play_worksheet_enabled,
      play_test_enabled,
      daily_followups_enabled,
      weekly_reviews_enabled,
      weekly_review_day,
      sonoma_work_timer_style,
      sonoma_stall_allowance,
      sonoma_response_reminder_interval_min,
      sonoma_paper_writing_min,
      webb_work_timer_style,
      webb_stall_allowance,
      webb_research_work_min,
      webb_writing_work_min,
      webb_response_pacing_enabled,
      webb_response_reminder_interval_min,
      webb_play_times_enabled,
      webb_play_time_min,
      webb_play_research_midpoint_enabled,
      webb_play_transition_enabled,
      webb_play_writing_midpoint_enabled,
      ...rest
    } = item;
    return rest;
  });
  localStorage.setItem(LS_KEY, JSON.stringify(sanitized));
}

export async function listLearners({ verifiedUserRequest } = {}) {
  const supabase = getSupabaseClient();
  if (supabase && hasSupabaseEnv()) {
    if (supabaseLearnersMode === 'disabled') return readLocal();
    // Only a caller concurrently performing getUser may share that request.
    const { data: userData, error: userErr } = await (verifiedUserRequest ?? supabase.auth.getUser());
    // If there's no session (user not logged in), clear local cache and return empty
    if (userErr || !userData?.user?.id) {
      // Clear any cached learners from previous sessions
      try { writeLocal([]); } catch {}
      return [];
    }
    const uid = userData.user.id;

    // Prefer relying on RLS to scope rows (no owner filter) and avoid 400s
    // from unknown owner columns across environments.
    const result = await selectByOwner(supabase, uid, '*', { orderByCreated: false });
    if (result.error) {
      if (isUndefinedColumnOrTable(result.error)) { supabaseLearnersMode = 'disabled'; return readLocal(); }
      throw new Error(result.error.message || 'Failed to list learners');
    }
    const list = (result.data || []).map(normalizeRow);
    // Keep a local, offline-friendly cache in sync with Supabase results.
    // This clears out any stale, previously hardcoded or demo entries (e.g., "Emma").
    try { writeLocal(list); } catch {}
    return list;
  }
  return readLocal();
}

export async function createLearner(payload) {
  const supabase = getSupabaseClient();
  if (!supabase || !hasSupabaseEnv()) {
    throw new Error('Please log in to create learners');
  }

  if (supabase) {
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr) throw new Error(userErr.message || 'Auth error');
    const uid = userData?.user?.id;
    if (!uid) throw new Error('Please log in to create learners');

    if (supabaseLearnersMode === 'disabled') {
      // In local mode, still respect the user's actual plan tier if available
      const list = readLocal();
      let tier = 'free';
      try {
        tier = await getPlanTier(supabase, uid);
      } catch {}
      const ent = featuresForTier(tier);
      if (Number.isFinite(ent.learnersMax) && list.length >= ent.learnersMax) {
        throw new Error(`You've reached the maximum learners for your ${tier} plan (${ent.learnersMax}). Upgrade your plan to add more.`);
      }
      return createLocal(payload);
    }
    // Gate by plan: read plan tier and current count
    const planTier = await getPlanTier(supabase, uid);
    const ent = featuresForTier(planTier);
    const currentCount = await countLearners(supabase, uid);
    if (Number.isFinite(ent.learnersMax) && currentCount >= ent.learnersMax) {
      throw new Error(`You've reached the maximum learners for your ${planTier} plan (${ent.learnersMax}). Upgrade your plan to add more.`);
    }
    const flat = toFlatTargets(payload);
    const { humor_level: flatHumorLevel, ...targetValues } = flat;
    const tryFlat = supabaseLearnersMode !== 'json';
    const humorLevel = flatHumorLevel ?? resolveHumorLevel(payload.humor_level, DEFAULT_HUMOR_LEVEL);
    if (tryFlat) {
      const { data, error } = await insertWithOwner(supabase, {
        name: payload.name,
        grade: payload.grade,
        comprehension: targetValues.comprehension,
        exercise: targetValues.exercise,
        worksheet: targetValues.worksheet,
        test: targetValues.test,
        session_timer_minutes: payload.session_timer_minutes,
        golden_keys: payload.golden_keys !== undefined ? Number(payload.golden_keys) : 0,
        active_golden_keys: payload.active_golden_keys || {},
        golden_keys_enabled: payload.golden_keys_enabled !== false,
        play_comprehension_enabled: payload.play_comprehension_enabled !== false,
        play_exercise_enabled: payload.play_exercise_enabled !== false,
        play_worksheet_enabled: payload.play_worksheet_enabled !== false,
        play_test_enabled: payload.play_test_enabled !== false,
        sonoma_work_timer_style: (payload.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown'),
        sonoma_stall_allowance: Number(payload.sonoma_stall_allowance ?? 2),
        sonoma_response_reminder_interval_min: Number(payload.sonoma_response_reminder_interval_min ?? 2),
        sonoma_paper_writing_min: Number(payload.sonoma_paper_writing_min ?? 2),
        webb_work_timer_style: (payload.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup'),
        webb_stall_allowance: Number(payload.webb_stall_allowance ?? 2),
        webb_research_work_min: Number(payload.webb_research_work_min ?? 30),
        webb_writing_work_min: Number(payload.webb_writing_work_min ?? 45),
        webb_response_pacing_enabled: payload.webb_response_pacing_enabled !== false,
        webb_response_reminder_interval_min: payload.webb_response_reminder_interval_min !== undefined ? Number(payload.webb_response_reminder_interval_min) : 2,
        webb_play_times_enabled: payload.webb_play_times_enabled !== false,
        webb_play_time_min: payload.webb_play_time_min !== undefined ? Number(payload.webb_play_time_min) : 5,
        webb_play_research_midpoint_enabled: payload.webb_play_research_midpoint_enabled !== false,
        webb_play_transition_enabled: payload.webb_play_transition_enabled !== false,
        webb_play_writing_midpoint_enabled: payload.webb_play_writing_midpoint_enabled !== false,
        humor_level: humorLevel,
        ask_disabled: !!payload.ask_disabled,
        poem_disabled: !!payload.poem_disabled,
        story_disabled: !!payload.story_disabled,
        fill_in_fun_disabled: !!payload.fill_in_fun_disabled,
        auto_advance_phases: payload.auto_advance_phases !== false,
        tts_unskippable: !!payload.tts_unskippable,
      }, uid);
      if (!error) { supabaseLearnersMode = 'flat'; return normalizeRow(data); }
      if (!isUndefinedColumnOrTable(error)) throw new Error(error.message || 'Failed to create learner');
      // fallthrough to JSON mode
    }
    // Try JSON targets column
    const { data: data2, error: error2 } = await insertWithOwner(supabase, {
      name: payload.name,
      grade: payload.grade,
      targets: targetValues,
      humor_level: humorLevel,
      auto_advance_phases: payload.auto_advance_phases !== false,
      golden_keys_enabled: payload.golden_keys_enabled !== false,
      play_comprehension_enabled: payload.play_comprehension_enabled !== false,
      play_exercise_enabled: payload.play_exercise_enabled !== false,
      play_worksheet_enabled: payload.play_worksheet_enabled !== false,
      play_test_enabled: payload.play_test_enabled !== false,
      sonoma_work_timer_style: (payload.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown'),
      sonoma_stall_allowance: Number(payload.sonoma_stall_allowance ?? 2),
      sonoma_response_reminder_interval_min: Number(payload.sonoma_response_reminder_interval_min ?? 2),
        sonoma_paper_writing_min: Number(payload.sonoma_paper_writing_min ?? 2),
      webb_work_timer_style: (payload.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup'),
      webb_stall_allowance: Number(payload.webb_stall_allowance ?? 2),
      webb_research_work_min: Number(payload.webb_research_work_min ?? 30),
      webb_writing_work_min: Number(payload.webb_writing_work_min ?? 45),
      webb_response_pacing_enabled: payload.webb_response_pacing_enabled !== false,
      webb_response_reminder_interval_min: payload.webb_response_reminder_interval_min !== undefined ? Number(payload.webb_response_reminder_interval_min) : 2,
      webb_play_times_enabled: payload.webb_play_times_enabled !== false,
      webb_play_time_min: payload.webb_play_time_min !== undefined ? Number(payload.webb_play_time_min) : 5,
      webb_play_research_midpoint_enabled: payload.webb_play_research_midpoint_enabled !== false,
      webb_play_transition_enabled: payload.webb_play_transition_enabled !== false,
      webb_play_writing_midpoint_enabled: payload.webb_play_writing_midpoint_enabled !== false,
    }, uid);
    if (!error2) { supabaseLearnersMode = 'json'; return normalizeRow(data2); }
    if (isUndefinedColumnOrTable(error2)) { supabaseLearnersMode = 'disabled'; return createLocal(payload); }
    throw new Error(error2.message || 'Failed to create learner');
  }
  throw new Error('Please log in to create learners');
}

export async function getLearner(id) {
  const supabase = getSupabaseClient();
  if (supabase && hasSupabaseEnv()) {
    if (supabaseLearnersMode === 'disabled') {
      return readLocal().find(x => x.id === id) || null;
    }
    // If id is not a UUID, try to upgrade legacy local id -> Supabase UUID by name
    if (!isUuid(id)) {
      const local = readLocal().find(x => x.id === id) || null;
      // Attempt name-based mapping to a Supabase learner the facilitator owns
      const learnerName = typeof window !== 'undefined' ? (localStorage.getItem('learner_name') || local?.name || '').trim() : '';
      if (learnerName) {
        try {
          // Load current learners (Supabase-first) and find by exact name
          const list = await listLearners();
          const match = Array.isArray(list) ? list.find(x => x?.name === learnerName && isUuid(x?.id)) : null;
          if (match && isUuid(match.id)) {
            try {
              // Persist the upgraded UUID for future navigations
              localStorage.setItem('learner_id', match.id);
              localStorage.setItem('learner_name', match.name);
            } catch {}
            // Use the upgraded id going forward
            id = match.id;
          }
        } catch {}
      }
      // If still not a UUID after attempted upgrade, only return local (avoid invalid UUID query)
      if (!isUuid(id)) {
        return local || null;
      }
    }
    const { data, error } = await supabase.from('learners').select('*').eq('id', id).maybeSingle();
    if (error) {
      if (isUndefinedColumnOrTable(error)) {
        supabaseLearnersMode = 'disabled';
        return readLocal().find(x => x.id === id) || null;
      }
      throw new Error(error.message || 'Failed to fetch learner');
    }
    if (!data) {
      // Fallback to local if id refers to locally-stored learner
      return readLocal().find(x => x.id === id) || null;
    }
    return normalizeRow(data);
  }
  return readLocal().find(x => x.id === id) || null;
}

export async function updateLearner(id, updates) {
  const supabase = getSupabaseClient();
  if (supabase && hasSupabaseEnv()) {
    if (supabaseLearnersMode === 'disabled') return updateLocal(id, updates);
    if (typeof id === 'string' && !/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/i.test(id)) {
      return updateLocal(id, updates);
    }
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr) throw new Error(userErr.message || 'Auth error');
    const uid = userData?.user?.id;
    if (!uid) throw new Error('Please log in to update learners');
    const flat = toFlatTargets(updates);
    const { humor_level: flatHumorLevel, ...targetValues } = flat;
    const humorLevel = flatHumorLevel ?? (updates.humor_level !== undefined ? resolveHumorLevel(updates.humor_level, DEFAULT_HUMOR_LEVEL) : undefined);
    const tryFlat = supabaseLearnersMode !== 'json';
    if (tryFlat) {
      const updatePayload = {
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.grade !== undefined ? { grade: updates.grade } : {}),
        ...(targetValues.comprehension !== undefined ? { comprehension: targetValues.comprehension } : {}),
        ...(targetValues.exercise !== undefined ? { exercise: targetValues.exercise } : {}),
        ...(targetValues.worksheet !== undefined ? { worksheet: targetValues.worksheet } : {}),
        ...(targetValues.test !== undefined ? { test: targetValues.test } : {}),
        ...(updates.session_timer_minutes !== undefined ? { session_timer_minutes: updates.session_timer_minutes } : {}),
        ...(updates.golden_keys !== undefined ? { golden_keys: Number(updates.golden_keys) } : {}),
        ...(updates.active_golden_keys !== undefined ? { active_golden_keys: updates.active_golden_keys } : {}),
        ...(updates.golden_keys_enabled !== undefined ? { golden_keys_enabled: !!updates.golden_keys_enabled } : {}),
        ...(updates.play_comprehension_enabled !== undefined ? { play_comprehension_enabled: !!updates.play_comprehension_enabled } : {}),
        ...(updates.play_exercise_enabled !== undefined ? { play_exercise_enabled: !!updates.play_exercise_enabled } : {}),
        ...(updates.play_worksheet_enabled !== undefined ? { play_worksheet_enabled: !!updates.play_worksheet_enabled } : {}),
        ...(updates.play_test_enabled !== undefined ? { play_test_enabled: !!updates.play_test_enabled } : {}),
        ...(updates.play_timers_enabled !== undefined ? { play_timers_enabled: !!updates.play_timers_enabled } : {}),
        ...(updates.play_dependent_on_work !== undefined ? { play_dependent_on_work: !!updates.play_dependent_on_work } : {}),
        ...(updates.sonoma_work_timer_style !== undefined ? { sonoma_work_timer_style: (updates.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown') } : {}),
        ...(updates.sonoma_stall_allowance !== undefined ? { sonoma_stall_allowance: Number(updates.sonoma_stall_allowance) } : {}),
        ...(updates.sonoma_response_reminder_interval_min !== undefined ? { sonoma_response_reminder_interval_min: Number(updates.sonoma_response_reminder_interval_min) } : {}),
        ...(updates.sonoma_paper_writing_min !== undefined ? { sonoma_paper_writing_min: Number(updates.sonoma_paper_writing_min) } : {}),
        ...(updates.webb_work_timer_style !== undefined ? { webb_work_timer_style: (updates.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup') } : {}),
        ...(updates.webb_stall_allowance !== undefined ? { webb_stall_allowance: Number(updates.webb_stall_allowance) } : {}),
        ...(updates.webb_research_work_min !== undefined ? { webb_research_work_min: Number(updates.webb_research_work_min) } : {}),
        ...(updates.webb_writing_work_min !== undefined ? { webb_writing_work_min: Number(updates.webb_writing_work_min) } : {}),
        ...(updates.webb_response_pacing_enabled !== undefined ? { webb_response_pacing_enabled: !!updates.webb_response_pacing_enabled } : {}),
        ...(updates.webb_response_reminder_interval_min !== undefined ? { webb_response_reminder_interval_min: Number(updates.webb_response_reminder_interval_min) } : {}),
        ...(updates.webb_play_times_enabled !== undefined ? { webb_play_times_enabled: !!updates.webb_play_times_enabled } : {}),
        ...(updates.webb_play_time_min !== undefined ? { webb_play_time_min: Number(updates.webb_play_time_min) } : {}),
        ...(updates.webb_play_research_midpoint_enabled !== undefined ? { webb_play_research_midpoint_enabled: !!updates.webb_play_research_midpoint_enabled } : {}),
        ...(updates.webb_play_transition_enabled !== undefined ? { webb_play_transition_enabled: !!updates.webb_play_transition_enabled } : {}),
        ...(updates.webb_play_writing_midpoint_enabled !== undefined ? { webb_play_writing_midpoint_enabled: !!updates.webb_play_writing_midpoint_enabled } : {}),
        ...(typeof humorLevel === 'string' ? { humor_level: humorLevel } : {}),
        ...(updates.ask_disabled !== undefined ? { ask_disabled: !!updates.ask_disabled } : {}),
        ...(updates.poem_disabled !== undefined ? { poem_disabled: !!updates.poem_disabled } : {}),
        ...(updates.story_disabled !== undefined ? { story_disabled: !!updates.story_disabled } : {}),
        ...(updates.fill_in_fun_disabled !== undefined ? { fill_in_fun_disabled: !!updates.fill_in_fun_disabled } : {}),
        ...(updates.auto_advance_phases !== undefined ? { auto_advance_phases: !!updates.auto_advance_phases } : {}),
        ...(updates.tts_unskippable !== undefined ? { tts_unskippable: !!updates.tts_unskippable } : {}),
        // Phase timer fields (11 total)
        ...(updates.discussion_play_min !== undefined ? { discussion_play_min: Number(updates.discussion_play_min) } : {}),
        ...(updates.discussion_work_min !== undefined ? { discussion_work_min: Number(updates.discussion_work_min) } : {}),
        ...(updates.comprehension_play_min !== undefined ? { comprehension_play_min: Number(updates.comprehension_play_min) } : {}),
        ...(updates.comprehension_work_min !== undefined ? { comprehension_work_min: Number(updates.comprehension_work_min) } : {}),
        ...(updates.exercise_play_min !== undefined ? { exercise_play_min: Number(updates.exercise_play_min) } : {}),
        ...(updates.exercise_work_min !== undefined ? { exercise_work_min: Number(updates.exercise_work_min) } : {}),
        ...(updates.worksheet_play_min !== undefined ? { worksheet_play_min: Number(updates.worksheet_play_min) } : {}),
        ...(updates.worksheet_work_min !== undefined ? { worksheet_work_min: Number(updates.worksheet_work_min) } : {}),
        ...(updates.test_play_min !== undefined ? { test_play_min: Number(updates.test_play_min) } : {}),
        ...(updates.test_work_min !== undefined ? { test_work_min: Number(updates.test_work_min) } : {}),
        ...(updates.golden_key_bonus_min !== undefined ? { golden_key_bonus_min: Number(updates.golden_key_bonus_min) } : {}),
        ...(updates.slate_settings !== undefined ? { slate_settings: updates.slate_settings } : {}),
      };
      console.log('[LEARNER UPDATE] Saving to database:', { id, updatePayload });
      const { data, error } = await updateWithOwner(supabase, id, updatePayload, uid);
      if (!error) { 
        supabaseLearnersMode = 'flat'; 
        const normalized = normalizeRow(data);
        return normalized;
      }
      if (!isUndefinedColumnOrTable(error)) throw new Error(error.message || 'Failed to update learner');
      // fallthrough to JSON mode
    }
    const jsonPayload = {
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.grade !== undefined ? { grade: updates.grade } : {}),
      ...(Object.keys(targetValues).length > 0 ? { targets: targetValues } : {}),
      ...(typeof humorLevel === 'string' ? { humor_level: humorLevel } : {}),
      ...(updates.auto_advance_phases !== undefined ? { auto_advance_phases: !!updates.auto_advance_phases } : {}),
      ...(updates.golden_keys_enabled !== undefined ? { golden_keys_enabled: !!updates.golden_keys_enabled } : {}),
      ...(updates.play_comprehension_enabled !== undefined ? { play_comprehension_enabled: !!updates.play_comprehension_enabled } : {}),
      ...(updates.play_exercise_enabled !== undefined ? { play_exercise_enabled: !!updates.play_exercise_enabled } : {}),
      ...(updates.play_worksheet_enabled !== undefined ? { play_worksheet_enabled: !!updates.play_worksheet_enabled } : {}),
      ...(updates.play_test_enabled !== undefined ? { play_test_enabled: !!updates.play_test_enabled } : {}),
      ...(updates.play_timers_enabled !== undefined ? { play_timers_enabled: !!updates.play_timers_enabled } : {}),
      ...(updates.play_dependent_on_work !== undefined ? { play_dependent_on_work: !!updates.play_dependent_on_work } : {}),
      ...(updates.sonoma_work_timer_style !== undefined ? { sonoma_work_timer_style: (updates.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown') } : {}),
      ...(updates.sonoma_stall_allowance !== undefined ? { sonoma_stall_allowance: Number(updates.sonoma_stall_allowance) } : {}),
      ...(updates.sonoma_response_reminder_interval_min !== undefined ? { sonoma_response_reminder_interval_min: Number(updates.sonoma_response_reminder_interval_min) } : {}),
        ...(updates.sonoma_paper_writing_min !== undefined ? { sonoma_paper_writing_min: Number(updates.sonoma_paper_writing_min) } : {}),
      ...(updates.webb_work_timer_style !== undefined ? { webb_work_timer_style: (updates.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup') } : {}),
      ...(updates.webb_stall_allowance !== undefined ? { webb_stall_allowance: Number(updates.webb_stall_allowance) } : {}),
      ...(updates.webb_research_work_min !== undefined ? { webb_research_work_min: Number(updates.webb_research_work_min) } : {}),
      ...(updates.webb_writing_work_min !== undefined ? { webb_writing_work_min: Number(updates.webb_writing_work_min) } : {}),
      ...(updates.webb_response_pacing_enabled !== undefined ? { webb_response_pacing_enabled: !!updates.webb_response_pacing_enabled } : {}),
      ...(updates.webb_response_reminder_interval_min !== undefined ? { webb_response_reminder_interval_min: Number(updates.webb_response_reminder_interval_min) } : {}),
      ...(updates.webb_play_times_enabled !== undefined ? { webb_play_times_enabled: !!updates.webb_play_times_enabled } : {}),
      ...(updates.webb_play_time_min !== undefined ? { webb_play_time_min: Number(updates.webb_play_time_min) } : {}),
      ...(updates.webb_play_research_midpoint_enabled !== undefined ? { webb_play_research_midpoint_enabled: !!updates.webb_play_research_midpoint_enabled } : {}),
      ...(updates.webb_play_transition_enabled !== undefined ? { webb_play_transition_enabled: !!updates.webb_play_transition_enabled } : {}),
      ...(updates.webb_play_writing_midpoint_enabled !== undefined ? { webb_play_writing_midpoint_enabled: !!updates.webb_play_writing_midpoint_enabled } : {}),
      ...(updates.tts_unskippable !== undefined ? { tts_unskippable: !!updates.tts_unskippable } : {}),
    };
    const { data: data2, error: error2 } = await updateWithOwner(supabase, id, jsonPayload, uid);
    if (!error2) { supabaseLearnersMode = 'json'; return normalizeRow(data2); }
    if (isUndefinedColumnOrTable(error2)) { supabaseLearnersMode = 'disabled'; return updateLocal(id, updates); }
    throw new Error(error2.message || 'Failed to update learner');
  }
  return updateLocal(id, updates);
}

export async function deleteLearner(id) {
  const supabase = getSupabaseClient();
  if (supabase && hasSupabaseEnv()) {
    if (supabaseLearnersMode === 'disabled') return deleteLocal(id);
    if (typeof id === 'string' && !/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/i.test(id)) {
      return deleteLocal(id);
    }
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr) throw new Error(userErr.message || 'Auth error');
    const uid = userData?.user?.id;
    if (!uid) throw new Error('Please log in to delete learners');
    const { error } = await deleteWithOwner(supabase, id, uid);
    if (error) {
      if (isUndefinedColumnOrTable(error)) { supabaseLearnersMode = 'disabled'; return deleteLocal(id); }
      throw new Error(error.message || 'Failed to delete learner');
    }
    return true;
  }
  return deleteLocal(id);
}

export async function setLearnerLessonAvailability({ learnerId, lessonKey, available }) {
  if (!learnerId || !lessonKey || typeof available !== 'boolean') {
    throw new Error('learnerId, lessonKey, and available are required');
  }
  const supabase = getSupabaseClient();
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error('Please log in to update lesson availability');

  const response = await fetch('/api/facilitator/learners/lesson-availability', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ learnerId, lessonKey, available }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json?.ok) {
    throw new Error(json?.error || 'Failed to update lesson availability');
  }
  return json;
}

// Helpers
function normalizeRow(row) {
  if (!row) return row;
  const c = (v)=> (v == null ? undefined : Number(v));
  const humorLevel = resolveHumorLevel(row.humor_level ?? row.preferences?.humor_level ?? null, DEFAULT_HUMOR_LEVEL);
  const merged = {
    ...row,
    comprehension: c(row.comprehension ?? row.targets?.comprehension),
    exercise: c(row.exercise ?? row.targets?.exercise),
    worksheet: c(row.worksheet ?? row.targets?.worksheet),
    test: c(row.test ?? row.targets?.test),
    session_timer_minutes: c(row.session_timer_minutes),
    golden_keys: c(row.golden_keys),
    active_golden_keys: row.active_golden_keys || {},
    golden_keys_enabled: row.golden_keys_enabled !== false,
    play_comprehension_enabled: row.play_comprehension_enabled !== false,
    play_exercise_enabled: row.play_exercise_enabled !== false,
    play_worksheet_enabled: row.play_worksheet_enabled !== false,
    play_test_enabled: row.play_test_enabled !== false,
    humor_level: humorLevel,
    ask_disabled: !!row.ask_disabled,
    poem_disabled: !!row.poem_disabled,
    story_disabled: !!row.story_disabled,
    fill_in_fun_disabled: !!row.fill_in_fun_disabled,
    auto_advance_phases: row.auto_advance_phases !== false,
    tts_unskippable: !!row.tts_unskippable,
    daily_followups_enabled: row.daily_followups_enabled === true,
    weekly_reviews_enabled: row.weekly_reviews_enabled === true,
    weekly_review_day: typeof row.weekly_review_day === 'string' ? row.weekly_review_day : 'friday',
    // Phase timer fields
    discussion_play_min: c(row.discussion_play_min),
    discussion_work_min: c(row.discussion_work_min),
    comprehension_play_min: c(row.comprehension_play_min),
    comprehension_work_min: c(row.comprehension_work_min),
    exercise_play_min: c(row.exercise_play_min),
    exercise_work_min: c(row.exercise_work_min),
    worksheet_play_min: c(row.worksheet_play_min),
    worksheet_work_min: c(row.worksheet_work_min),
    test_play_min: c(row.test_play_min),
    test_work_min: c(row.test_work_min),
    golden_key_bonus_min: c(row.golden_key_bonus_min),
    sonoma_work_timer_style: (row.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown'),
    sonoma_stall_allowance: c(row.sonoma_stall_allowance) ?? 2,
    sonoma_response_reminder_interval_min: c(row.sonoma_response_reminder_interval_min) ?? 2,
    sonoma_paper_writing_min: c(row.sonoma_paper_writing_min) ?? 2,
    webb_work_timer_style: (row.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup'),
    webb_stall_allowance: c(row.webb_stall_allowance) ?? 2,
    webb_research_work_min: c(row.webb_research_work_min) ?? 30,
    webb_writing_work_min: c(row.webb_writing_work_min) ?? 45,
    webb_response_pacing_enabled: row.webb_response_pacing_enabled !== false,
    webb_response_reminder_interval_min: c(row.webb_response_reminder_interval_min),
    webb_play_times_enabled: row.webb_play_times_enabled !== false,
    webb_play_time_min: c(row.webb_play_time_min),
    webb_play_research_midpoint_enabled: row.webb_play_research_midpoint_enabled !== false,
    webb_play_transition_enabled: row.webb_play_transition_enabled !== false,
    webb_play_writing_midpoint_enabled: row.webb_play_writing_midpoint_enabled !== false,
    slate_settings: row.slate_settings || null,
  };
  console.log('[LEARNER NORMALIZE] Input:', { 
    id: row.id, 
    golden_key_bonus_min: row.golden_key_bonus_min 
  }, 'Output:', { 
    id: merged.id, 
    golden_key_bonus_min: merged.golden_key_bonus_min 
  });
  return merged;
}

function toFlatTargets(obj) {
  const t = obj.targets || obj;
  const result = {
    ...(t.comprehension !== undefined ? { comprehension: Number(t.comprehension) } : {}),
    ...(t.exercise !== undefined ? { exercise: Number(t.exercise) } : {}),
    ...(t.worksheet !== undefined ? { worksheet: Number(t.worksheet) } : {}),
    ...(t.test !== undefined ? { test: Number(t.test) } : {}),
  };
  const humor = resolveHumorLevel(obj.humor_level ?? t.humor_level ?? null, null);
  if (typeof humor === 'string') {
    result.humor_level = humor;
  }
  return result;
}
function createLocal(payload) {
  const list = readLocal();
  const id = Date.now().toString(36);
  const flat = toFlatTargets(payload);
  const { humor_level: flatHumorLevel, ...targetValues } = flat;
  const humorLevel = flatHumorLevel ?? resolveHumorLevel(payload.humor_level, DEFAULT_HUMOR_LEVEL);
  const item = { 
    id, 
    name: payload.name, 
    grade: payload.grade, 
    ...targetValues,
    session_timer_minutes: payload.session_timer_minutes !== undefined ? Number(payload.session_timer_minutes) : 60,
    golden_keys: payload.golden_keys !== undefined ? Number(payload.golden_keys) : 0,
    active_golden_keys: payload.active_golden_keys || {},
    humor_level: humorLevel,
    ask_disabled: !!payload.ask_disabled,
    poem_disabled: !!payload.poem_disabled,
    story_disabled: !!payload.story_disabled,
    fill_in_fun_disabled: !!payload.fill_in_fun_disabled,
    auto_advance_phases: payload.auto_advance_phases !== false,
  };
  list.unshift(item); writeLocal(list); return item;
}

function updateLocal(id, updates) {
  const list = readLocal();
  const idx = list.findIndex(x => x.id === id);
  if (idx !== -1) {
    const flat = toFlatTargets(updates);
    const { humor_level: flatHumorLevel, ...targetValues } = flat;
    const humorLevel = flatHumorLevel ?? (updates.humor_level !== undefined ? resolveHumorLevel(updates.humor_level, DEFAULT_HUMOR_LEVEL) : (list[idx].humor_level ?? DEFAULT_HUMOR_LEVEL));
    const updated = { 
      ...list[idx], 
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.grade !== undefined ? { grade: updates.grade } : {}),
      ...targetValues,
      ...(updates.session_timer_minutes !== undefined ? { session_timer_minutes: Number(updates.session_timer_minutes) } : {}),
      ...(updates.golden_keys !== undefined ? { golden_keys: Number(updates.golden_keys) } : {}),
      ...(updates.active_golden_keys !== undefined ? { active_golden_keys: updates.active_golden_keys } : {}),
      humor_level: humorLevel,
      ...(updates.ask_disabled !== undefined ? { ask_disabled: !!updates.ask_disabled } : {}),
      ...(updates.poem_disabled !== undefined ? { poem_disabled: !!updates.poem_disabled } : {}),
      ...(updates.story_disabled !== undefined ? { story_disabled: !!updates.story_disabled } : {}),
      ...(updates.fill_in_fun_disabled !== undefined ? { fill_in_fun_disabled: !!updates.fill_in_fun_disabled } : {}),
      ...(updates.auto_advance_phases !== undefined ? { auto_advance_phases: !!updates.auto_advance_phases } : {}),
      ...(updates.tts_unskippable !== undefined ? { tts_unskippable: !!updates.tts_unskippable } : {}),
      ...(updates.golden_keys_enabled !== undefined ? { golden_keys_enabled: !!updates.golden_keys_enabled } : {}),
      ...(updates.play_comprehension_enabled !== undefined ? { play_comprehension_enabled: !!updates.play_comprehension_enabled } : {}),
      ...(updates.play_exercise_enabled !== undefined ? { play_exercise_enabled: !!updates.play_exercise_enabled } : {}),
      ...(updates.play_worksheet_enabled !== undefined ? { play_worksheet_enabled: !!updates.play_worksheet_enabled } : {}),
      ...(updates.play_test_enabled !== undefined ? { play_test_enabled: !!updates.play_test_enabled } : {}),
      ...(updates.play_timers_enabled !== undefined ? { play_timers_enabled: !!updates.play_timers_enabled } : {}),
      ...(updates.play_dependent_on_work !== undefined ? { play_dependent_on_work: !!updates.play_dependent_on_work } : {}),
      ...(updates.sonoma_work_timer_style !== undefined ? { sonoma_work_timer_style: (updates.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown') } : {}),
      ...(updates.sonoma_stall_allowance !== undefined ? { sonoma_stall_allowance: Number(updates.sonoma_stall_allowance) } : {}),
      ...(updates.sonoma_response_reminder_interval_min !== undefined ? { sonoma_response_reminder_interval_min: Number(updates.sonoma_response_reminder_interval_min) } : {}),
        ...(updates.sonoma_paper_writing_min !== undefined ? { sonoma_paper_writing_min: Number(updates.sonoma_paper_writing_min) } : {}),
      ...(updates.webb_work_timer_style !== undefined ? { webb_work_timer_style: (updates.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup') } : {}),
      ...(updates.webb_stall_allowance !== undefined ? { webb_stall_allowance: Number(updates.webb_stall_allowance) } : {}),
      ...(updates.webb_research_work_min !== undefined ? { webb_research_work_min: Number(updates.webb_research_work_min) } : {}),
      ...(updates.webb_writing_work_min !== undefined ? { webb_writing_work_min: Number(updates.webb_writing_work_min) } : {}),
      ...(updates.webb_response_pacing_enabled !== undefined ? { webb_response_pacing_enabled: !!updates.webb_response_pacing_enabled } : {}),
      ...(updates.webb_response_reminder_interval_min !== undefined ? { webb_response_reminder_interval_min: Number(updates.webb_response_reminder_interval_min) } : {}),
      ...(updates.webb_play_times_enabled !== undefined ? { webb_play_times_enabled: !!updates.webb_play_times_enabled } : {}),
      ...(updates.webb_play_time_min !== undefined ? { webb_play_time_min: Number(updates.webb_play_time_min) } : {}),
      ...(updates.webb_play_research_midpoint_enabled !== undefined ? { webb_play_research_midpoint_enabled: !!updates.webb_play_research_midpoint_enabled } : {}),
      ...(updates.webb_play_transition_enabled !== undefined ? { webb_play_transition_enabled: !!updates.webb_play_transition_enabled } : {}),
      ...(updates.webb_play_writing_midpoint_enabled !== undefined ? { webb_play_writing_midpoint_enabled: !!updates.webb_play_writing_midpoint_enabled } : {}),
    };
    list[idx] = updated; writeLocal(list); return updated;
  }
  return null;
}

function deleteLocal(id) {
  const list = readLocal().filter(x => x.id !== id); writeLocal(list); return true;
}

// Owner scoping helpers
async function selectByOwner(supabase, uid, selectArg = '*', { orderByCreated = false } = {}) {
  const base = () => supabase.from('learners').select(selectArg);

  // One-time probe: check if created_at exists to avoid 400 from PostgREST
  async function ensureCreatedAtProbe() {
    if (!orderByCreated) return;
    if (typeof supabaseLearnersHasCreatedAt === 'boolean') return;
    try {
      const probe = await supabase.from('learners').select('created_at').limit(1);
      supabaseLearnersHasCreatedAt = !probe.error;
    } catch {
      supabaseLearnersHasCreatedAt = false;
    }
  }

  await ensureCreatedAtProbe();

  const run = async (ownerCol) => {
    let q = ownerCol ? base().eq(ownerCol, uid) : base();
    if (orderByCreated && supabaseLearnersHasCreatedAt) {
      q = q.order('created_at', { ascending: false });
    }
    let res = await q;
    // If created_at column is missing, try again without ordering
    if (res.error && isUndefinedColumnOrTable(res.error) && /created_at/i.test(res.error.message || '')) {
      supabaseLearnersHasCreatedAt = false; // remember so future calls skip order
      res = await (ownerCol ? base().eq(ownerCol, uid) : base());
    }
    return res;
  };

  // First try without owner filter to leverage RLS and avoid 400s on unknown columns
  const r0 = await run(null);
  if (!r0.error) { supabaseOwnerColumn = 'none'; return r0; }
  // If it's an unrelated error (not undefined column/table), return it
  if (!isUndefinedColumnOrTable(r0.error)) return r0;

  // Otherwise, try explicit owner columns
  if (supabaseOwnerColumn === 'facilitator_id') {
    return await run('facilitator_id');
  }
  if (supabaseOwnerColumn === 'user_id') {
    return await run('user_id');
  }
  if (supabaseOwnerColumn === 'owner_id') {
    return await run('owner_id');
  }
  // Prefer facilitator_id, then owner_id, then user_id
  const rf = await run('facilitator_id');
  if (!rf.error) { supabaseOwnerColumn = 'facilitator_id'; return rf; }
  if (!isUndefinedColumnOrTable(rf.error)) return rf; // other error
  const r2 = await run('owner_id');
  if (!r2.error) { supabaseOwnerColumn = 'owner_id'; return r2; }
  if (!isUndefinedColumnOrTable(r2.error)) return r2; // other error
  const r1 = await run('user_id');
  if (!r1.error) { supabaseOwnerColumn = 'user_id'; return r1; }
  if (isUndefinedColumnOrTable(r1.error)) { supabaseOwnerColumn = 'none'; }
  return r1;
}

async function insertWithOwner(supabase, row, uid) {
  if (supabaseOwnerColumn === 'facilitator_id') {
    return await supabase.from('learners').insert({ ...row, facilitator_id: uid }).select('*').maybeSingle();
  }
  if (supabaseOwnerColumn === 'owner_id') {
    return await supabase.from('learners').insert({ ...row, owner_id: uid }).select('*').maybeSingle();
  }
  if (supabaseOwnerColumn === 'user_id') {
    return await supabase.from('learners').insert({ ...row, user_id: uid }).select('*').maybeSingle();
  }
  // Try facilitator_id, then owner_id, then user_id
  let rf = await supabase.from('learners').insert({ ...row, facilitator_id: uid }).select('*').maybeSingle();
  if (!rf.error) { supabaseOwnerColumn = 'facilitator_id'; return rf; }
  if (!isUndefinedColumnOrTable(rf.error)) return rf;
  let r2 = await supabase.from('learners').insert({ ...row, owner_id: uid }).select('*').maybeSingle();
  if (!r2.error) { supabaseOwnerColumn = 'owner_id'; return r2; }
  if (!isUndefinedColumnOrTable(r2.error)) return r2;
  let r1 = await supabase.from('learners').insert({ ...row, user_id: uid }).select('*').maybeSingle();
  if (!r1.error) { supabaseOwnerColumn = 'user_id'; return r1; }
  if (isUndefinedColumnOrTable(r1.error)) { supabaseOwnerColumn = 'none'; }
  return r1;
}

async function updateWithOwner(supabase, id, updates, uid) {
  if (supabaseOwnerColumn === 'facilitator_id') {
    return await supabase.from('learners').update(updates).eq('id', id).eq('facilitator_id', uid).select('*').maybeSingle();
  }
  if (supabaseOwnerColumn === 'owner_id') {
    return await supabase.from('learners').update(updates).eq('id', id).eq('owner_id', uid).select('*').maybeSingle();
  }
  if (supabaseOwnerColumn === 'user_id') {
    return await supabase.from('learners').update(updates).eq('id', id).eq('user_id', uid).select('*').maybeSingle();
  }
  // Try with facilitator_id, then owner_id, then user_id; else fallback to id-only
  let rf = await supabase.from('learners').update(updates).eq('id', id).eq('facilitator_id', uid).select('*').maybeSingle();
  if (!rf.error) { supabaseOwnerColumn = 'facilitator_id'; return rf; }
  if (!isUndefinedColumnOrTable(rf.error)) return rf;
  let r2 = await supabase.from('learners').update(updates).eq('id', id).eq('owner_id', uid).select('*').maybeSingle();
  if (!r2.error) { supabaseOwnerColumn = 'owner_id'; return r2; }
  if (!isUndefinedColumnOrTable(r2.error)) return r2;
  let r1 = await supabase.from('learners').update(updates).eq('id', id).eq('user_id', uid).select('*').maybeSingle();
  if (!r1.error) { supabaseOwnerColumn = 'user_id'; return r1; }
  if (isUndefinedColumnOrTable(r1.error)) { supabaseOwnerColumn = 'none'; }
  // Fallback without owner filter (not ideal but avoids hard failure if schema lacks owner column)
  return await supabase.from('learners').update(updates).eq('id', id).select('*').maybeSingle();
}

async function deleteWithOwner(supabase, id, uid) {
  if (supabaseOwnerColumn === 'facilitator_id') {
    return await supabase.from('learners').delete().eq('id', id).eq('facilitator_id', uid);
  }
  if (supabaseOwnerColumn === 'owner_id') {
    return await supabase.from('learners').delete().eq('id', id).eq('owner_id', uid);
  }
  if (supabaseOwnerColumn === 'user_id') {
    return await supabase.from('learners').delete().eq('id', id).eq('user_id', uid);
  }
  // Try with facilitator_id, then owner_id, then user_id; else fallback to id-only
  let rf = await supabase.from('learners').delete().eq('id', id).eq('facilitator_id', uid);
  if (!rf.error) { supabaseOwnerColumn = 'facilitator_id'; return rf; }
  if (!isUndefinedColumnOrTable(rf.error)) return rf;
  let r2 = await supabase.from('learners').delete().eq('id', id).eq('owner_id', uid);
  if (!r2.error) { supabaseOwnerColumn = 'owner_id'; return r2; }
  if (!isUndefinedColumnOrTable(r2.error)) return r2;
  let r1 = await supabase.from('learners').delete().eq('id', id).eq('user_id', uid);
  if (!r1.error) { supabaseOwnerColumn = 'user_id'; return r1; }
  if (isUndefinedColumnOrTable(r1.error)) { supabaseOwnerColumn = 'none'; }
  return await supabase.from('learners').delete().eq('id', id);
}

// Plan and counting helpers for gating
async function getPlanTier(supabase, uid) {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('subscription_tier, plan_tier')
      .eq('id', uid)
      .maybeSingle();
    if (error) return 'free';
    return resolveEffectiveTier(data?.subscription_tier, data?.plan_tier);
  } catch {
    return 'free';
  }
}

async function countLearners(supabase, uid) {
  const res = await selectByOwner(supabase, uid, 'id', { orderByCreated: false });
  if (res.error) return 0;
  return (res.data || []).length;
}
