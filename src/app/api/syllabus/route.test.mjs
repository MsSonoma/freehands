import assert from 'node:assert/strict'
import test from 'node:test'
import { GET } from './route.js'

const owner = '11111111-1111-4111-8111-111111111111'
const learner = '22222222-2222-4222-8222-222222222222'
const lessonKey = 'generated/fractions.json'
const now = new Date('2026-09-07T16:00:00Z')
const enabled = { MASTERY_EVIDENCE_ENABLED: 'true' }
const requestContext = { user: { id: owner }, admin: {} }

function request(view) {
  const url = new URL('https://example.invalid/api/syllabus')
  url.searchParams.set('learnerId', learner)
  if (view) url.searchParams.set('view', view)
  return new Request(url)
}

function fixture() {
  const calls = []
  const planned = {
    id: 'forecast-1', lineage_id: 'lineage-1', lesson_key: lessonKey, title: 'Fractions', subject: 'math',
    planned_date: '2026-09-07', sort_order: 0, item_type: 'lesson', origin: 'facilitator',
  }
  const settings = { id: learner, daily_followups_enabled: true, weekly_reviews_enabled: true }
  const repository = {
    async findOwnedLearner(learnerId, ownerId) {
      assert.equal(learnerId, learner)
      assert.equal(ownerId, owner)
      return { ...settings, approved_lessons: {} }
    },
    async findSyllabus() { return { id: 'syllabus-1', active_revision_id: 'revision-1' } },
    async findRevision() {
      return {
        id: 'revision-1', syllabus_id: 'syllabus-1', effective_from: '2026-09-01',
        weekly_pattern: { monday: [{ subject: 'math' }], tuesday: [{ subject: 'math' }] },
      }
    },
    async listForecastItems(revision) {
      calls.push(`forecast:${revision}`)
      return revision === 'proposal-1' ? [] : [planned, {
        ...planned, id: 'forecast-2', lineage_id: 'lineage-2', lesson_key: null,
        title: 'Decimals', planned_date: '2026-09-08',
      }]
    },
    async listSlateCompletions() {
      return [{
        id: 'completion-1', lesson_key: lessonKey, lesson_title: 'Fractions', subject: 'math',
        syllabus_occurrence_id: 'syllabus:forecast-1', run_purpose: 'practice',
        started_at: '2026-09-07T13:00:00Z', completed_at: '2026-09-07T13:30:00Z', source: 'slate_session_v1',
      }]
    },
    async listAllSlateEvidenceSessions() { calls.push('slate-evidence'); return [] },
    async listAllLearningReviewRuns() { calls.push('slate-review-history'); return [] },
    async listLearningReviewItems() { return [] },
    async listLearningReviewEvents() { return [] },
    async findLatestLearningForecastProposal() { calls.push('proposal'); return { id: 'proposal-1' } },
    async listForecastMaterializationStates() {
      calls.push('generation-receipts')
      return [{ lineage_id: 'lineage-2', status: 'generating' }]
    },
    async listDayOffMoves() { calls.push('day-off-moves'); return [] },
  }
  const followUpRepository = {
    async findOwnedLearner() { calls.push('review-learner'); return settings },
    async getProfileTimezone() { return 'UTC' },
    async listEvidenceEvents() { calls.push('review-evidence'); return [] },
    async listReviewRuns() { calls.push('review-runs'); return [] },
    async listReviewItems() { return [] },
    async listReviewEvents() { return [] },
  }
  return { calls, repository, followUpRepository }
}

test('base does not read forecast action state, historical Slate reports, or review availability', async () => {
  const { calls, repository, followUpRepository } = fixture()
  const response = await GET(request('base'), { requestContext, repository, followUpRepository, now, env: enabled })
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.projection_mode, 'base')
  assert.equal(data.review_projection_status, 'pending')
  assert.equal(data.forecast_projection_status, 'pending')
  assert.equal(data.active_revision.id, 'revision-1')
  assert.equal(data.proposed_learning_forecast, null)
  assert.equal(data.forecast_items.length, 2)
  assert.ok(data.timeline_items.some((row) => row.occurrence_id === 'syllabus:forecast-1'))
  assert.ok(data.timeline_items.some((row) => row.item_type === 'slate_history' && row.slate_completion_id === 'completion-1' && row.syllabus_occurrence_id === 'syllabus:forecast-1'))
  assert.ok(data.timeline_items.every((row) => row.item_type !== 'review'))
  assert.deepEqual(calls, ['forecast:revision-1'])
  const timing = response.headers.get('server-timing')
  for (const phase of ['auth', 'identity', 'timeline_inputs', 'compose', 'total']) {
    assert.match(timing, new RegExp(`${phase};dur=\\d`))
  }
  assert.doesNotMatch(timing, /reviews;|forecast_metadata;/)
})

test('current week details restores normal reviews and forecast controls without historic Slate annotation reads', async () => {
  const { calls, repository, followUpRepository } = fixture()
  const response = await GET(request('current-details'), { requestContext, repository, followUpRepository, now, env: enabled })
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.projection_mode, 'current-details')
  assert.equal(data.review_projection_status, 'ready')
  assert.equal(data.forecast_projection_status, 'ready')
  assert.equal(data.proposed_learning_forecast.revision.id, 'proposal-1')
  assert.equal(data.forecast_items.find((row) => row.id === 'forecast-2').generation_status, 'generating')
  assert.ok(data.timeline_items.some((row) => row.review_type === 'daily_review'))
  assert.ok(data.timeline_items.some((row) => row.review_type === 'weekly_review'))
  assert.ok(calls.includes('review-evidence'))
  assert.ok(calls.includes('day-off-moves'))
  assert.ok(calls.includes('generation-receipts'))
  assert.ok(!calls.includes('slate-evidence'))
  assert.ok(!calls.includes('slate-review-history'))
  assert.match(response.headers.get('server-timing'), /reviews;dur=\d/)
  assert.match(response.headers.get('server-timing'), /forecast_metadata;dur=\d/)
})

test('default full still reads historical Slate evidence and matches canonical non-annotation rows and reviews', async () => {
  const { calls, repository, followUpRepository } = fixture()
  const deps = { requestContext, repository, followUpRepository, now, env: enabled }
  const fullResponse = await GET(request(), deps)
  const full = await fullResponse.json()
  const current = await (await GET(request('current-details'), deps)).json()
  assert.equal(fullResponse.status, 200)
  assert.equal(full.projection_mode, 'full')
  assert.ok(calls.includes('slate-evidence'))
  assert.ok(calls.includes('slate-review-history'))
  assert.deepEqual(full.timeline_items, current.timeline_items)
  assert.deepEqual(full.forecast_items, current.forecast_items)
})

test('staged views honor ownership and leave disabled or nonactive reviews clear', async () => {
  const { calls, repository, followUpRepository } = fixture()
  const deps = { requestContext, repository, followUpRepository, now, env: {} }
  const disabled = await (await GET(request('base'), deps)).json()
  assert.equal(disabled.review_projection_status, 'disabled')
  const learnerDisabled = await (await GET(request('base'), {
    ...deps, env: enabled, repository: { ...repository, findOwnedLearner: async () => ({ id: learner }) },
  })).json()
  assert.equal(learnerDisabled.review_projection_status, 'disabled')
  const noSyllabus = await (await GET(request('base'), { ...deps, repository: { ...repository, findSyllabus: async () => null } })).json()
  assert.equal(noSyllabus.has_active_syllabus, false)
  assert.equal(noSyllabus.review_projection_status, undefined)
  calls.length = 0
  const forbidden = await GET(request('current-details'), { ...deps, repository: { ...repository, findOwnedLearner: async () => null } })
  assert.equal(forbidden.status, 403)
  assert.deepEqual(calls, [])
})
