import test from 'node:test'
import assert from 'node:assert/strict'
import { POST } from './route.js'
import { createOpeningClock, OPENING_METRICS_END } from '../../lib/lessonOpeningMetrics.mjs'

const sample = { teacher: 'webb', kind: 'greeting', start: 'syllabus', outcome: 'spoken',
  setupMs: 1021, planningMs: 700, responseMs: 3030, synthesisMs: 1250, playbackStartMs: 150, totalMs: 6324 }
const makeRequest = value => new Request('http://localhost/api/lesson-opening-metrics', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
})
const live = { now: OPENING_METRICS_END - 1 }

test('only authenticated, numeric, quantized opening metrics reach the log', async () => {
  const reports = []
  const opts = { ...live, log: line => reports.push(line), requestContext: { user: { id: 'never-log-this' }, admin: {} } }
  assert.equal((await POST(makeRequest(sample), live)).status, 401)
  assert.equal((await POST(makeRequest({ ...sample, title: 'private lesson' }), opts)).status, 400)
  assert.equal((await POST(makeRequest({ ...sample, setupMs: 13000 }), opts)).status, 400)
  assert.equal((await POST(makeRequest({ ...sample, payload: 'x'.repeat(800) }), opts)).status, 413)
  assert.equal((await POST(makeRequest(sample), { ...opts, now: OPENING_METRICS_END })).status, 410)
  const response = await POST(makeRequest(sample), opts)
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(reports, ['lesson-opening-perf-v1 {\"teacher\":\"webb\",\"kind\":\"greeting\",\"outcome\":\"spoken\",\"start\":\"syllabus\",\"setupMs\":1000,\"planningMs\":700,\"responseMs\":3050,\"synthesisMs\":1250,\"playbackStartMs\":150,\"totalMs\":6300}'])
})

test('overlapping model spans and first-clip versus playback delays are not conflated', async () => {
  let now = 0, releasePlan, releaseReply
  const reports = []
  const clock = createOpeningClock({ teacher: 'sonoma', start: 'syllabus', startedAt: 0, time: () => now, report: p => reports.push(p) })
  clock.setKind('discussion')
  now = 500
  const plan = clock.span('planningMs', () => new Promise(resolve => { releasePlan = resolve }))
  const reply = clock.span('responseMs', () => new Promise(resolve => { releaseReply = resolve }))
  now = 2000; releaseReply(); await reply
  now = 2500; releasePlan(); await plan
  await clock.span('synthesisMs', async () => { now = 2800 })
  now = 3700; clock.playRequested()
  now = 3900; clock.finish('spoken'); clock.finish('no_audio')
  assert.deepEqual(reports, [{ teacher: 'sonoma', kind: 'discussion', outcome: 'spoken', start: 'syllabus',
    setupMs: 500, planningMs: 2000, responseMs: 1500, synthesisMs: 300, audioReadyWaitMs: 900, playbackStartMs: 200, totalMs: 3900 }])
})

test('a cancelled or resumed path does not submit an opening sample', () => {
  const report = () => assert.fail('unexpected sample')
  const a = createOpeningClock({ teacher: 'slate', start: 'direct', startedAt: 0, time: () => 1000, report })
  a.finish('spoken')
  a.setKind('liftoff')
  a.cancel()
  a.finish('spoken')
})
