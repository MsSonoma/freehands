import test from 'node:test'
import assert from 'node:assert/strict'
import { AUTOMATIC_FORECAST_KEY, automaticForecastEnabled, instructionalForecastMode } from '../forecastWindow.mjs'
const today = '2026-12-09'
const weeks = ['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23']
test('existing accounts retain automatic forecasting for this and next week', () => {
  assert.equal(automaticForecastEnabled(undefined), true)
  assert.equal(automaticForecastEnabled({ [AUTOMATIC_FORECAST_KEY]: true }), true)
  assert.deepEqual(weeks.map(week => instructionalForecastMode(today, week)), ['past', 'automatic', 'automatic', 'manual'])
})
test('opt-out makes all eligible weeks manual without enabling the past', () => {
  const automaticEnabled = automaticForecastEnabled({ [AUTOMATIC_FORECAST_KEY]: false })
  assert.equal(automaticEnabled, false)
  assert.deepEqual(weeks.map(week => instructionalForecastMode(today, week, { automaticEnabled })), ['past', 'manual', 'manual', 'manual'])
  assert.equal(instructionalForecastMode('', weeks[1], { automaticEnabled }), 'none')
})

test('server stops a stale automatic request before it can read or generate, but permits the manual request', async () => {
  const { POST } = await import('../../../api/syllabus/forecast/route.js')
  const requestContext = { user: { id: '11111111-1111-4111-8111-111111111111', user_metadata: { [AUTOMATIC_FORECAST_KEY]: false } } }
  const syllabusAccess = { can_change_intent: true }
  let calls = 0
  const repository = { findOwnedLearner: async () => { calls++; return null } }
  const makeRequest = automatic => new Request('http://localhost/api/syllabus/forecast', {
    method: 'POST', body: JSON.stringify({ learnerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', automatic }),
  })
  const deps = { requestContext, syllabusAccess, repository, generateItems: () => assert.fail('no live generation') }
  const paused = await POST(makeRequest(true), deps)
  assert.equal(paused.status, 200)
  assert.equal((await paused.json()).kind, 'no_action')
  assert.equal(calls, 0)
  const manual = await POST(makeRequest(false), deps)
  assert.equal(manual.status, 403)
  assert.equal(calls, 1)
  const unauthorized = await POST(makeRequest(true), { ...deps, syllabusAccess: { can_change_intent: false } })
  assert.equal(unauthorized.status, 403)
  assert.equal(calls, 1)
})
