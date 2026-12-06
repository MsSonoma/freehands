import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { matchesLessonRefresh, matchesWebbRefreshOwner, takeLessonRefresh } from './lessonRefresh.mjs'

const lesson = 'https://school.example/session?learnerId=A&occurrenceId=1'
function browser(type, initial = lesson, current = lesson) {
  return {
    document: {},
    location: { href: current },
    performance: { getEntriesByType: () => [{ type, name: initial }] },
  }
}

test('one reload of this exact lesson reuses the resume path, not later re-entry', () => {
  const first = browser('reload')
  const claim = takeLessonRefresh(first)
  assert.equal(claim, lesson)
  assert.equal(matchesLessonRefresh(claim, first), true)
  first.location.href = 'https://school.example/learn'
  assert.equal(matchesLessonRefresh(claim, first), false)
  first.location.href = lesson
  assert.equal(takeLessonRefresh(first), null)
  assert.equal(takeLessonRefresh(browser('reload')), lesson)
})

test('opening, history navigation, missing timing, and another occurrence never auto-resume', () => {
  assert.equal(takeLessonRefresh(browser('navigate')), null)
  assert.equal(takeLessonRefresh(browser('back_forward')), null)
  assert.equal(takeLessonRefresh({ document: {}, location: { href: lesson } }), null)
  assert.equal(takeLessonRefresh(null), null)
  const other = browser('reload', lesson, lesson.replace('occurrenceId=1', 'occurrenceId=2'))
  assert.equal(takeLessonRefresh(other), null)
  other.location.href = lesson
  assert.equal(takeLessonRefresh(other), null)
})

test('a fragment does not change the reloaded lesson identity', () => {
  assert.equal(takeLessonRefresh(browser('reload', lesson, lesson + '#transcript')), lesson)
})

test('Webb automatic resume requires its protected learner, lesson and occurrence', () => {
  const identity = { learnerId: 'A', lessonKey: 'english/lesson.json', occurrenceId: '1' }
  assert.equal(matchesWebbRefreshOwner(identity, identity), true)
  for (const key of Object.keys(identity)) {
    assert.equal(matchesWebbRefreshOwner({ ...identity, [key]: 'another' }, identity), false)
    assert.equal(matchesWebbRefreshOwner(identity, { ...identity, [key]: '' }), false)
  }
  assert.equal(matchesWebbRefreshOwner(undefined, identity), false)
})

test('each instructional teacher reuses its existing protected resume entry', () => {
  const sonoma = readFileSync(new URL('./v2/SessionPageV2.jsx', import.meta.url), 'utf8')
  const slate = readFileSync(new URL('./slate/SlateLiftoffExperience.jsx', import.meta.url), 'utf8')
  const webb = readFileSync(new URL('./webb/page.jsx', import.meta.url), 'utf8')
  assert.match(sonoma, /if \(hasResume && !isLessonRefresh\) return;/)
  assert.match(sonoma, /autoStartedLessonRef\.current = identity;\s*void handleStartSessionClick\(\)/)
  assert.match(slate, /if \(hadResumeChoice && !reloadLesson\)/)
  assert.ok(slate.indexOf('if (hadResumeChoice && !reloadLesson)') < slate.indexOf('const started = await startProtectedInstructionalSession'))
  assert.match(webb, /void handleResume\(\{ automatic: true \}\)/)
  assert.match(webb, /automatic && !matchesWebbRefreshOwner\(rawSaved\.refreshOwner/)
  assert.match(webb, /onClick=\{\(\) => handleResume\(\)\}/)
  assert.match(webb, /onClick=\{handleRestartFromPrompt\}/)
})
