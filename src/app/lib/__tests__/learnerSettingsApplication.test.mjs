import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createLearnerProfileSavedEvent,
  learnerProfileSavedEventForAudience,
  selectSonomaNextLessonSettings,
} from '../learnerSettingsApplication.mjs'

test('saved defaults update Learner Home only; they do not change any active teacher', () => {
  const message = createLearnerProfileSavedEvent('learner-a', {
    golden_keys_enabled: false,
    play_timers_enabled: false,
    test_work_min: 2,
    targets: { test: 3 },
    name: 'example',
    slate_settings: { questionSecs: 20 },
  })
  assert.deepEqual(message, {
    type: 'learner-settings-patch',
    effective: 'next-lesson',
    learnerId: 'learner-a',
    patch: { golden_keys_enabled: false },
  })
  assert.deepEqual(learnerProfileSavedEventForAudience(message, 'learner-home'), message)
  assert.equal(learnerProfileSavedEventForAudience(message), null)
  assert.equal(learnerProfileSavedEventForAudience(message, 'active-lesson'), null)
  assert.equal(learnerProfileSavedEventForAudience({ ...message, effective: undefined }, 'learner-home'), null)
})

test('nothing is sent when the home display has no saved change', () => {
  assert.equal(createLearnerProfileSavedEvent('learner-a', { webb_play_time_min: 3 }), null)
  assert.equal(createLearnerProfileSavedEvent('', { golden_keys_enabled: true }), null)
  assert.equal(createLearnerProfileSavedEvent('learner-a', { golden_keys_enabled: 'false' }), null)
})

test('restricted next-lesson editor cannot overwrite another teacher, earned rewards, or learner identity', () => {
  const selected = selectSonomaNextLessonSettings({
    name: 'stale profile data',
    grade: '7',
    golden_keys: 50,
    golden_keys_enabled: false,
    golden_key_bonus_min: 4,
    targets: { test: 8 },
    play_timers_enabled: false,
    discussion_play_min: 7,
    sonoma_paper_writing_min: 0,
    fake_work_min: 6,
    webb_play_time_min: 9,
    slate_settings: { questionSecs: 9 },
    daily_followups_enabled: true,
  })
  assert.deepEqual(selected, {
    golden_key_bonus_min: 4,
    targets: { test: 8 },
    play_timers_enabled: false,
    discussion_play_min: 7,
    sonoma_paper_writing_min: 0,
  })
})
