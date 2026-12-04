export const LEARNER_PROFILE_EFFECT = 'next-lesson'
export const LEARNER_HOME_SETTINGS_AUDIENCE = 'learner-home'

export const NEXT_LESSON_SETTINGS_COPY =
  'These settings take effect the next time a lesson opens. They do not change a lesson that is already open.'
export const ACTIVE_LESSON_TIMER_COPY =
  'To pause or adjust the current timer, use Timer Controls in the lesson.'
export const UPCOMING_REVIEW_SETTINGS_COPY =
  'Changes save here and affect upcoming reviews in Learn. A review that is already open is not interrupted.'

// The browser event is only for the home display. Do not publish lesson
// settings, grading criteria, or profile data to other open tabs.
export function createLearnerProfileSavedEvent(learnerId, patch) {
  const id = typeof learnerId === 'string' ? learnerId.trim() : ''
  if (!id || typeof patch?.golden_keys_enabled !== 'boolean') return null
  return {
    type: 'learner-settings-patch',
    effective: LEARNER_PROFILE_EFFECT,
    learnerId: id,
    patch: { golden_keys_enabled: patch.golden_keys_enabled },
  }
}

export function learnerProfileSavedEventForAudience(message, audience) {
  if (audience !== LEARNER_HOME_SETTINGS_AUDIENCE ||
      message?.type !== 'learner-settings-patch' ||
      message.effective !== LEARNER_PROFILE_EFFECT) return null
  return createLearnerProfileSavedEvent(message.learnerId, message.patch)
}

const nextLessonTimerField = /^(?:discussion|comprehension|exercise|worksheet|test)_(?:play|work)_min$/
const sonomaTimerFields = new Set([
  'golden_key_bonus_min', 'play_timers_enabled', 'play_dependent_on_work',
  'play_comprehension_enabled', 'play_exercise_enabled',
  'play_worksheet_enabled', 'play_test_enabled',
  'sonoma_work_timer_style', 'sonoma_stall_allowance',
  'sonoma_response_reminder_interval_min', 'sonoma_paper_writing_min',
])

// This restricted dialog appears inside Sonoma. It must not overwrite
// account settings, earned rewards, or another teacher's preferences.
export function selectSonomaNextLessonSettings(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return {}
  return Object.fromEntries(Object.entries(fields).filter(([key]) =>
    key === 'targets' || sonomaTimerFields.has(key) || nextLessonTimerField.test(key)
  ))
}
