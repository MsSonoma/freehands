import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { POST as authorizeExecution } from '../../../api/syllabus/execution/route.js'
import { POST as startExecution } from '../../../api/syllabus/execution/start/route.js'
import { POST as authorizeTakeover } from '../../../api/syllabus/execution/takeover/route.js'
import { requireProtectedSessionCreation } from '../../../session/v2/protectedSessionBoundary.mjs'
import { createSyllabusExecutionProof, createSyllabusTakeoverProof, resolveSyllabusExecution } from '../executionAuthorization.server.mjs'
import { createSyllabusRepository } from '../supabaseRepository.server.mjs'
import { getActiveSyllabus } from '../revisions.server.mjs'

const FACILITATOR = '11111111-1111-4111-8111-111111111111'
const LEARNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const RESUME_BROWSER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function repository({ forecast = [], sessions = [], events = [], timezone = 'America/New_York' } = {}) {
  return {
    async findOwnedLearner(learnerId, facilitatorId) {
      return learnerId === LEARNER && facilitatorId === FACILITATOR ? { id: LEARNER, approved_lessons: {} } : null
    },
    async findFacilitatorTimeZone() { return timezone },
    async findSyllabus() { return { id: 'syllabus-1', active_revision_id: 'revision-1' } },
    async findRevision() {
      return { id: 'revision-1', effective_from: '2026-08-01', weekly_pattern: {
        sunday: [{ subject: 'math' }], monday: [{ subject: 'math' }], tuesday: [{ subject: 'math' }],
      } }
    },
    async listForecastItems() { return structuredClone(forecast) },
    async listLessonAssociations() { return forecast.map((item, index) => ({ id: index + 1, lesson_key: item.lesson_key, subject: item.subject, title: item.title, readiness_state: 'available', instructional_teacher: item.instructional_teacher || 'sonoma' })) },
    async listLessonSchedule() { return [] },
    async listAllTrackedSessions() { return structuredClone(sessions) },
    async listAllLessonSessionEvents() { return structuredClone(events) },
  }
}

function forecast(id, lessonKey, date) {
  return { id, lineage_id: `${id}-lineage`, lesson_key: lessonKey, subject: 'math', title: id, planned_date: date, sort_order: 0, created_at: '2026-08-20T10:00:00Z' }
}

function request(body, cookie = '') {
  return new Request('http://localhost/api/syllabus/execution', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ instructionalTeacher: 'sonoma', ...body }),
  })
}

function executionCookie(scope, now = new Date('2026-08-23T16:00:00Z'), secret = 'test-secret') {
  return `syllabus_execution=${createSyllabusExecutionProof({ instructionalTeacher: 'sonoma', ...scope }, secret, now)}`
}

function takeoverCookies(scope, expectedConflictingSessionId, now = new Date('2026-08-23T16:00:00Z'), secret = 'test-secret') {
  const execution = executionCookie(scope, now, secret)
  const takeover = createSyllabusTakeoverProof({
    facilitatorId: scope.facilitatorId,
    learnerId: scope.learnerId,
    lessonKey: scope.lessonKey,
    occurrenceId: scope.occurrenceId,
    instructionalTeacher: 'sonoma',
    expectedConflictingSessionId,
  }, secret, now)
  return `${execution}; syllabus_takeover=${takeover}`
}

function fakeTransactionalStarter(active = [], options = {}) {
  const state = { active: structuredClone(active), created: [], ended: [], touched: [], calls: [] }
  let nextId = 1
  return {
    state,
    async start(_admin, values) {
      state.calls.push(structuredClone(values))
      if (options.beforeDecision) await options.beforeDecision(state, values)
      const current = state.active.find((row) => row.lesson_id === values.p_lesson_id && !row.ended_at)
      if (current?.session_id === values.p_browser_session_id) {
        for (const row of state.active.filter((item) => !item.ended_at && item.id !== current.id)) {
          row.ended_at = '2026-08-23T16:00:00.000Z'
          state.ended.push(row.id)
        }
        state.touched.push(current.id)
        return { state: 'reused', id: current.id, conflict: false, takeover: false }
      }
      if (current && !values.p_allow_takeover) {
        return { state: 'conflict', id: null, conflict: true, takeover: false, staleConflict: false, existingSession: structuredClone(current) }
      }
      if (current && values.p_expected_conflicting_session_id !== current.id) {
        return { state: 'conflict', id: null, conflict: true, takeover: false, staleConflict: true, existingSession: structuredClone(current) }
      }
      if (!current && values.p_allow_takeover && values.p_expected_conflicting_session_id) {
        return { state: 'conflict', id: null, conflict: true, takeover: false, staleConflict: true, existingSession: null }
      }

      const pendingEnded = state.active.filter((row) => !row.ended_at).map((row) => row.id)
      if (options.failInsert) throw new Error('insert failed')
      for (const id of pendingEnded) {
        const row = state.active.find((item) => item.id === id)
        row.ended_at = '2026-08-23T16:00:00.000Z'
        state.ended.push(id)
      }
      const row = {
        id: `dddddddd-dddd-4ddd-8ddd-${String(nextId++).padStart(12, '0')}`,
        learner_id: values.p_learner_id,
        lesson_id: values.p_lesson_id,
        session_id: values.p_browser_session_id,
        instructional_teacher: values.p_instructional_teacher,
      }
      state.active.push(row)
      state.created.push(row)
      return { state: current ? 'taken_over' : 'started', id: row.id, conflict: false, takeover: Boolean(current), replacedSessionId: current?.id || null }
    },
  }
}

function startDeps(transactionalStarter = fakeTransactionalStarter(), overrides = {}) {
  return {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: { async findOwnedLearner() { return { id: LEARNER } } },
    startSessionTransaction: transactionalStarter.start,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
    verifyFacilitatorPinForUser: async (_admin, _user, pin) => pin === '2468',
    ...overrides,
  }
}

test('today Syllabus occurrence is authorized without legacy availability or Calendar scheduling', async () => {
  const decision = await resolveSyllabusExecution({
    repository: repository({ forecast: [forecast('today', 'math/today.json', '2026-08-23')] }),
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: 'math/today.json',
    occurrenceId: 'syllabus:today',
    now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.equal(decision.allowedWithoutPin, true)
  assert.equal(decision.reason, 'today')
  assert.equal(decision.resumeBrowserSessionId, null)
})

test('an authorized restarted attempt resumes under its actual new teacher, not the older lesson assignment', async () => {
  const browserSessionId = 'f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4'
  const sessionId = 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5'
  const restartOccurrence = 'restart:a6a6a6a6-a6a6-4a6a-8a6a-a6a6a6a6a6a6'
  const lessonKey = 'math/today.json'
  const decision = await resolveSyllabusExecution({
    repository: repository({
      forecast: [forecast('today', lessonKey, '2026-08-23')],
      sessions: [{ id: sessionId, session_id: browserSessionId, learner_id: LEARNER,
        lesson_id: lessonKey, instructional_teacher: 'webb', started_at: '2026-08-23T15:50:00Z', last_activity_at: '2026-08-23T15:55:00Z' }],
      events: [{ id: 'd7d7d7d7-d7d7-4d7d-8d7d-d7d7d7d7d7d7', session_id: sessionId,
        learner_id: LEARNER, lesson_id: lessonKey, event_type: 'started',
        occurred_at: '2026-08-23T15:50:00Z', metadata: { syllabus_occurrence_id: restartOccurrence } }],
    }),
    facilitatorId: FACILITATOR, learnerId: LEARNER,
    lessonKey, occurrenceId: restartOccurrence, now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.equal(decision.instructionalTeacher, 'webb')
  assert.equal(decision.scope.occurrenceId, restartOccurrence)
})

const CHURN_OLD_ID = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2'
const CHURN_CURRENT_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3'
const CHURN_LINEAGE_ID = 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4'
const CHURN_LESSON_KEY = 'generated/syllabus-materialization-example.json'

function revisionChurnRepository({ plannedDate = '2026-08-23', teacher = 'webb' } = {}) {
  const prior = { ...forecast(CHURN_OLD_ID, CHURN_LESSON_KEY, plannedDate), lineage_id: CHURN_LINEAGE_ID }
  const current = { ...prior, id: CHURN_CURRENT_ID, instructional_teacher: teacher }
  return {
    prior,
    current,
    repo: {
      ...repository({ forecast: [current] }),
      async findActivatedSyllabusForecastItem(syllabusId, id) {
        return syllabusId === 'syllabus-1' && id === CHURN_OLD_ID ? prior : null
      },
    },
  }
}

test('Mrs. Webb launches a refreshed occurrence from a verified older revision using the current signed identity', async () => {
  const { prior, current, repo } = revisionChurnRepository()
  const authorization = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: current.lesson_key,
    occurrenceId: `syllabus:${prior.id}`,
    instructionalTeacher: 'webb',
  }), { ...startDeps(), repository: repo })
  assert.equal(authorization.status, 200)
  const authorized = await authorization.json()
  assert.equal(authorized.occurrenceId, `syllabus:${current.id}`)
  assert.equal(authorized.instructionalTeacher, 'webb')
  assert.equal(authorized.authorization, 'today')

  const cookie = (authorization.headers.get('set-cookie') || '').split(';')[0]
  const starter = fakeTransactionalStarter()
  const started = await startExecution(request({
    learnerId: LEARNER,
    lessonId: current.lesson_key,
    browserSessionId: RESUME_BROWSER,
    occurrenceId: authorized.occurrenceId,
    instructionalTeacher: 'webb',
  }, cookie), startDeps(starter))
  assert.equal(started.status, 200)
  assert.ok((await started.json()).id)
  assert.equal(starter.state.calls[0].p_syllabus_occurrence_id, `syllabus:${current.id}`)
  assert.equal(starter.state.calls[0].p_instructional_teacher, 'webb')
})

test('stale occurrence recovery rejects removed, different-key and ambiguous lineages', async () => {
  const make = () => revisionChurnRepository()
  const { prior, current } = make()
  const variants = [
    { label: 'no activated source', prior: null, currentRows: [current] },
    { label: 'different original lesson key', prior: { ...prior, lesson_key: 'math/different.json' }, currentRows: [current] },
    { label: 'removed lineage', prior, currentRows: [] },
    { label: 'replaced lineage', prior, currentRows: [{ ...current, lineage_id: 'different-lineage' }] },
    { label: 'ambiguous current lineage', prior, currentRows: [current, { ...current, id: 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5' }] },
  ]
  for (const variant of variants) {
    const base = make().repo
    const guarded = {
      ...base,
      async listForecastItems() { return variant.currentRows },
      async findActivatedSyllabusForecastItem(syllabusId, id) {
        assert.equal(syllabusId, 'syllabus-1')
        return id === prior.id ? variant.prior : null
      },
    }
    await assert.rejects(
      resolveSyllabusExecution({
        repository: guarded,
        facilitatorId: FACILITATOR,
        learnerId: LEARNER,
        lessonKey: current.lesson_key,
        occurrenceId: `syllabus:${prior.id}`,
        now: new Date('2026-08-23T16:00:00Z'),
      }),
      (error) => error.code === 'SYLLABUS_OCCURRENCE_REQUIRED',
      variant.label,
    )
  }
})

test('stale forecast recovered through a reconciled schedule uses that schedule occurrence', async () => {
  const { prior, current, repo } = revisionChurnRepository()
  repo.listLessonSchedule = async () => [{
    id: 'schedule-123', lesson_key: current.lesson_key, scheduled_date: '2026-08-23',
    created_at: '2026-08-22T12:00:00Z', sort_order: 0,
  }]
  const decision = await resolveSyllabusExecution({
    repository: repo, facilitatorId: FACILITATOR, learnerId: LEARNER,
    lessonKey: current.lesson_key, occurrenceId: `syllabus:${prior.id}`,
    now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.equal(decision.occurrence.placement_kind, 'scheduled')
  assert.equal(decision.scope.occurrenceId, 'scheduled:schedule-123')
})

test('recovered occurrence obeys the current date and teacher PIN protections', async () => {
  const { prior, current, repo } = revisionChurnRepository({ plannedDate: '2026-08-25' })
  const deps = { ...startDeps(), repository: repo }
  const attempt = { learnerId: LEARNER, lessonKey: current.lesson_key, occurrenceId: `syllabus:${prior.id}`, instructionalTeacher: 'webb' }
  const denied = await authorizeExecution(request(attempt), deps)
  assert.equal(denied.status, 409)
  assert.equal((await denied.json()).code, 'SYLLABUS_EXECUTION_PIN_REQUIRED')
  const pin = await authorizeExecution(request({ ...attempt, exceptionPin: '2468' }), deps)
  assert.equal(pin.status, 200)
  assert.equal((await pin.json()).occurrenceId, `syllabus:${current.id}`)
  const wrongTeacher = await authorizeExecution(request({ ...attempt, instructionalTeacher: 'slate' }), deps)
  assert.equal(wrongTeacher.status, 403)
  assert.equal((await wrongTeacher.json()).code, 'INSTRUCTIONAL_TEACHER_MISMATCH')
})

test('stale-forecast repository lookup is scoped to an activated revision of the same Syllabus', async () => {
  const rows = {
    syllabus_forecast_items: [{
      id: CHURN_OLD_ID, revision_id: 'old-revision', lineage_id: CHURN_LINEAGE_ID, lesson_key: CHURN_LESSON_KEY,
    }],
    syllabus_revisions: [{
      id: 'old-revision', syllabus_id: 'syllabus-1', activated_at: '2026-08-22T12:00:00Z',
    }],
  }
  const admin = {
    from(table) {
      const conditions = []
      return {
        select() { return this },
        eq(column, value) { conditions.push([column, value]); return this },
        async maybeSingle() {
          const data = (rows[table] || []).find(row => conditions.every(([key, value]) => row[key] === value)) || null
          return { data, error: null }
        },
      }
    },
  }
  const source = createSyllabusRepository(admin)
  assert.equal((await source.findActivatedSyllabusForecastItem('syllabus-1', CHURN_OLD_ID))?.lineage_id, CHURN_LINEAGE_ID)
  assert.equal(await source.findActivatedSyllabusForecastItem('another-learner-syllabus', CHURN_OLD_ID), null)
  rows.syllabus_revisions[0].activated_at = null
  assert.equal(await source.findActivatedSyllabusForecastItem('syllabus-1', CHURN_OLD_ID), null)
})

test('Mr. Slate practice is authorized on demand without weakening instructional PIN rules', async () => {
  const assigned = forecast('future-practice', 'math/future-practice.json', '2026-08-25')
  const deps = {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: repository({ forecast: [assigned] }),
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
  }
  const slate = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: assigned.lesson_key,
    occurrenceId: 'syllabus:future-practice',
    activityKind: 'slate_practice',
  }), deps)
  assert.equal(slate.status, 200)
  assert.equal((await slate.json()).authorization, 'slate_on_demand')
  assert.equal(slate.headers.get('set-cookie'), null)

  const instruction = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: assigned.lesson_key,
    occurrenceId: 'syllabus:future-practice',
  }), deps)
  assert.equal(instruction.status, 409)
  assert.equal((await instruction.json()).code, 'SYLLABUS_EXECUTION_PIN_REQUIRED')
})

test('authorization returns the facilitator assignment and rejects a learner-requested substitute', async () => {
  const assigned = { ...forecast('today-webb', 'math/today-webb.json', '2026-08-23'), instructional_teacher: 'webb' }
  const deps = {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: repository({ forecast: [assigned] }),
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
  }
  const allowed = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: assigned.lesson_key, occurrenceId: 'syllabus:today-webb', instructionalTeacher: 'webb' }), deps)
  assert.equal(allowed.status, 200)
  assert.equal((await allowed.json()).instructionalTeacher, 'webb')

  const denied = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: assigned.lesson_key, occurrenceId: 'syllabus:today-webb', instructionalTeacher: 'sonoma' }), deps)
  assert.equal(denied.status, 403)
  assert.equal((await denied.json()).code, 'INSTRUCTIONAL_TEACHER_MISMATCH')
})

test('local-calendar midnight authorization uses the profile timezone rather than UTC', async () => {
  const decision = await resolveSyllabusExecution({
    repository: repository({ forecast: [forecast('late-sunday', 'math/late.json', '2026-08-23')] }),
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: 'math/late.json',
    occurrenceId: 'syllabus:late-sunday',
    now: new Date('2026-08-24T02:30:00Z'),
  })
  assert.equal(decision.calendar.today, '2026-08-23')
  assert.equal(decision.allowedWithoutPin, true)
})

test('active read and execution resolution share stored metadata enrichment for actual history', async () => {
  const historyRepository = repository({
    sessions: [{ id: 'generated-history', lesson_id: 'generated/ocean-life.json', started_at: '2026-08-23T14:00:00Z' }],
  })
  const verifyLessonAccess = async ({ lessonKey, requireApproved }) => {
    assert.equal(lessonKey, 'generated/ocean-life.json')
    assert.equal(requireApproved, false)
    return { ok: true, lesson: { subject: 'marine biology', title: 'Life in a Tide Pool' } }
  }
  const active = await getActiveSyllabus({
    repository: historyRepository,
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    now: new Date('2026-08-23T16:00:00Z'),
    verifyLessonAccess,
  })
  const decision = await resolveSyllabusExecution({
    repository: historyRepository,
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: 'generated/ocean-life.json',
    occurrenceId: 'actual:generated-history',
    now: new Date('2026-08-23T16:00:00Z'),
    verifyLessonAccess,
  })
  assert.equal(active.timeline_items[0].subject, 'marine biology')
  assert.equal(active.timeline_items[0].title, 'Life in a Tide Pool')
  assert.equal(decision.occurrence.lesson_key, active.timeline_items[0].lesson_key)
  assert.equal(decision.occurrence.subject, active.timeline_items[0].subject)
  assert.equal(decision.occurrence.title, active.timeline_items[0].title)
  assert.equal(decision.occurrence.planned_date, active.timeline_items[0].planned_date)
  assert.equal(decision.occurrence.occurrence_id, active.timeline_items[0].occurrence_id)
})

test('historical artifact resolution failure leaves active reads on safe fallback metadata', async () => {
  const historyRepository = repository({
    sessions: [{ id: 'missing-history', lesson_id: 'generated/missing.json', started_at: '2026-08-23T14:00:00Z' }],
  })
  const active = await getActiveSyllabus({
    repository: historyRepository,
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    now: new Date('2026-08-23T16:00:00Z'),
    verifyLessonAccess: async () => { throw new Error('missing artifact') },
  })
  assert.equal(active.timeline_items.length, 1)
  assert.equal(active.timeline_items[0].lesson_key, 'generated/missing.json')
  assert.equal(active.timeline_items[0].subject, 'general')
  assert.equal(active.timeline_items[0].occurrence_id, 'actual:missing-history')
})

test('no-active-Syllabus execution compatibility does not require artifact enrichment', async () => {
  let resolverCalls = 0
  const legacyRepository = {
    ...repository(),
    async findOwnedLearner() { return { id: LEARNER, approved_lessons: { 'generated/legacy.json': true } } },
    async findSyllabus() { return null },
  }
  const decision = await resolveSyllabusExecution({
    repository: legacyRepository,
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: 'generated/legacy.json',
    now: new Date('2026-08-23T16:00:00Z'),
    verifyLessonAccess: async () => { resolverCalls += 1; return { ok: false } },
  })
  assert.equal(decision.reason, 'legacy_available')
  assert.equal(decision.allowedWithoutPin, true)
  assert.equal(resolverCalls, 0)
})

test('no-active-Syllabus route canonicalizes an empty occurrence while active Syllabus rejects invented identity even with PIN', async () => {
  const legacyRepository = {
    ...repository(),
    async findOwnedLearner() { return { id: LEARNER, approved_lessons: { 'generated/legacy.json': true } } },
    async findSyllabus() { return null },
  }
  const legacy = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: 'generated/legacy.json', occurrenceId: '' }), {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: legacyRepository,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
  })
  assert.equal(legacy.status, 200)
  assert.equal((await legacy.json()).occurrenceId, 'legacy:generated/legacy.json:2026-08-23')

  const activeRepository = repository({ forecast: [forecast('real', 'math/real.json', '2026-08-23')] })
  const invented = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: 'math/real.json', occurrenceId: 'syllabus:invented', exceptionPin: '2468' }), {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: activeRepository,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
    verifyFacilitatorPinForUser: async () => true,
  })
  assert.equal(invented.status, 403)
  assert.equal((await invented.json()).code, 'SYLLABUS_OCCURRENCE_REQUIRED')
})

test('direct session authorization PIN-gates future and completed historical occurrences', async () => {
  const futureRepo = repository({ forecast: [forecast('future', 'math/future.json', '2026-08-25')] })
  const baseDeps = { requestContext: { user: { id: FACILITATOR }, admin: {} }, repository: futureRepo, now: new Date('2026-08-23T16:00:00Z'), proofSecret: 'test-secret', verifyFacilitatorPinForUser: async (_admin, _user, pin) => pin === '2468' }
  const body = { learnerId: LEARNER, lessonKey: 'math/future.json', occurrenceId: 'syllabus:future' }
  const missing = await authorizeExecution(request(body), baseDeps)
  assert.equal(missing.status, 409)
  assert.equal((await missing.json()).code, 'SYLLABUS_EXECUTION_PIN_REQUIRED')
  const invalid = await authorizeExecution(request({ ...body, exceptionPin: '0000', facilitatorSectionActive: true }), baseDeps)
  assert.equal(invalid.status, 403)
  assert.equal((await invalid.json()).code, 'INVALID_FACILITATOR_PIN')
  const allowed = await authorizeExecution(request({ ...body, exceptionPin: '2468' }), baseDeps)
  assert.equal(allowed.status, 200)
  const setCookie = allowed.headers.get('set-cookie') || ''
  assert.match(setCookie, /syllabus_execution=/i)
  assert.match(setCookie, /HttpOnly/i)
  assert.match(setCookie, /Path=\//i)

  const completedRepo = repository({
    sessions: [{ id: 'done', lesson_id: 'math/done.json', started_at: '2026-08-20T10:00:00Z', ended_at: '2026-08-20T11:00:00Z' }],
  })
  const completed = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: 'math/done.json', occurrenceId: 'actual:done' }), { ...baseDeps, repository: completedRepo })
  assert.equal(completed.status, 409)
  assert.equal((await completed.json()).reason, 'completed_repeat')
})


test('an off-day syllabus launch PIN approves the exact destination request without a second prompt', async () => {
  const lessonKey = 'math/future.json'
  const repo = repository({ forecast: [
    forecast('future-first', lessonKey, '2026-08-25'),
    forecast('future-second', lessonKey, '2026-08-26'),
  ] })
  let pinChecks = 0
  const deps = {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: repo,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
    verifyFacilitatorPinForUser: async (_admin, _user, pin) => { pinChecks += 1; return pin === '2468' },
  }
  const scope = { learnerId: LEARNER, lessonKey, occurrenceId: 'syllabus:future-first' }
  const beforePin = await authorizeExecution(request(scope), deps)
  assert.equal(beforePin.status, 409)
  assert.equal((await beforePin.json()).code, 'SYLLABUS_EXECUTION_PIN_REQUIRED')

  const approved = await authorizeExecution(request({ ...scope, exceptionPin: '2468' }), deps)
  assert.equal(approved.status, 200)
  assert.equal((await approved.json()).authorization, 'fresh_pin')
  const cookie = (approved.headers.get('set-cookie') || '').split(';')[0]
  assert.match(cookie, /^syllabus_execution=/)

  const inLesson = await authorizeExecution(request(scope, cookie), deps)
  assert.equal(inLesson.status, 200)
  assert.equal((await inLesson.json()).authorization, 'scoped_pin_proof')
  assert.equal(pinChecks, 1, 'the destination must not require the facilitator PIN again')

  const otherOccurrence = await authorizeExecution(request({
    ...scope, occurrenceId: 'syllabus:future-second',
  }, cookie), deps)
  assert.equal(otherOccurrence.status, 409, 'approval must not carry to a different occurrence')
  assert.equal((await otherOccurrence.json()).code, 'SYLLABUS_EXECUTION_PIN_REQUIRED')

  const expired = await authorizeExecution(request(scope, cookie), {
    ...deps, now: new Date('2026-08-23T16:03:00Z'),
  })
  assert.equal(expired.status, 409, 'the scoped authorization must expire')
  assert.equal(pinChecks, 1)
})

test('historical continuation authorizes and launches with the canonical source occurrence', async () => {
  const original = forecast('resume-source', 'math/resume.json', '2026-08-20')
  const resumeRepository = repository({
    forecast: [original],
    sessions: [{
      id: 'resume-session',
      session_id: RESUME_BROWSER,
      learner_id: LEARNER,
      lesson_id: original.lesson_key,
      instructional_teacher: 'sonoma',
      started_at: '2026-08-20T14:00:00Z',
      ended_at: '2026-08-20T15:00:00Z',
      last_activity_at: '2026-08-20T14:55:00Z',
    }],
    events: [
      { id: 'resume-started', session_id: 'resume-session', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'started', occurred_at: '2026-08-20T14:00:00Z', metadata: { syllabus_occurrence_id: 'syllabus:resume-source', instructional_teacher: 'sonoma' } },
      { id: 'resume-incomplete', session_id: 'resume-session', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'incomplete', occurred_at: '2026-08-20T15:00:00Z', metadata: { reason: 'auto-marked-stale' } },
    ],
  })
  const deps = {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: resumeRepository,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
    verifyFacilitatorPinForUser: async (_admin, _user, pin) => pin === '2468',
  }

  const denied = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'syllabus:resume-source',
    exceptionPin: '0000',
  }), deps)
  assert.equal(denied.status, 403)

  const allowed = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'syllabus:resume-source',
    exceptionPin: '2468',
  }), deps)
  assert.equal(allowed.status, 200)
  const result = await allowed.json()
  assert.equal(result.occurrenceId, 'syllabus:resume-source')
  assert.notEqual(result.occurrenceId, 'actual:resume-session')
  assert.equal(result.resumeBrowserSessionId, RESUME_BROWSER)

  const scopedCookie = (allowed.headers.get('set-cookie') || '').split(';')[0]
  const sessions = fakeTransactionalStarter()
  const started = await startExecution(request({
    learnerId: LEARNER,
    lessonId: original.lesson_key,
    browserSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    occurrenceId: result.occurrenceId,
  }, scopedCookie), startDeps(sessions))
  assert.equal(started.status, 200)
  assert.equal(sessions.state.calls[0].p_syllabus_occurrence_id, 'syllabus:resume-source')

  const retry = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'actual:resume-session',
    exceptionPin: '2468',
  }), deps)
  assert.equal(retry.status, 200)
  assert.equal((await retry.json()).resumeBrowserSessionId, null)
})

test('takeover continuation resolves the one active execution instead of treating repeated actual rows as ambiguous', async () => {
  const original = forecast('takeover-source', 'math/takeover-source.json', '2026-08-23')
  const newBrowser = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const decision = await resolveSyllabusExecution({
    repository: repository({
      forecast: [original],
      sessions: [
        {
          id: 'old-execution', session_id: RESUME_BROWSER, learner_id: LEARNER, lesson_id: original.lesson_key,
          instructional_teacher: 'sonoma', started_at: '2026-08-23T14:00:00Z', ended_at: '2026-08-23T14:20:00Z', ended_reason: 'taken_over',
        },
        {
          id: 'new-execution', session_id: newBrowser, learner_id: LEARNER, lesson_id: original.lesson_key,
          instructional_teacher: 'sonoma', started_at: '2026-08-23T14:20:00Z', ended_at: null,
        },
      ],
      events: [
        { id: 'old-started', session_id: 'old-execution', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'started', occurred_at: '2026-08-23T14:00:00Z', metadata: { syllabus_occurrence_id: 'syllabus:takeover-source', instructional_teacher: 'sonoma' } },
        { id: 'old-restarted', session_id: 'old-execution', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'restarted', occurred_at: '2026-08-23T14:20:00Z', metadata: { reason: 'taken_over', replacement_browser_session_id: newBrowser } },
        { id: 'new-started', session_id: 'new-execution', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'started', occurred_at: '2026-08-23T14:20:00Z', metadata: { syllabus_occurrence_id: 'syllabus:takeover-source', instructional_teacher: 'sonoma', continuation_of_session_id: 'old-execution', continuation_reason: 'takeover' } },
      ],
    }),
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'syllabus:takeover-source',
    now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.equal(decision.occurrence.occurrence_id, 'actual:new-execution')
  assert.equal(decision.resumeBrowserSessionId, newBrowser)
  assert.equal(decision.allowedWithoutPin, true)
})
test('completed source occurrence never grants snapshot resume authority', async () => {
  const original = forecast('completed-source', 'math/completed-source.json', '2026-08-20')
  const completedRepository = repository({
    forecast: [original],
    sessions: [{
      id: 'completed-session',
      session_id: RESUME_BROWSER,
      learner_id: LEARNER,
      lesson_id: original.lesson_key,
      instructional_teacher: 'sonoma',
      started_at: '2026-08-20T14:00:00Z',
      ended_at: '2026-08-20T15:00:00Z',
    }],
    events: [
      { id: 'completed-started', session_id: 'completed-session', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'started', occurred_at: '2026-08-20T14:00:00Z', metadata: { syllabus_occurrence_id: 'syllabus:completed-source', instructional_teacher: 'sonoma' } },
      { id: 'completed-event', session_id: 'completed-session', learner_id: LEARNER, lesson_id: original.lesson_key, event_type: 'completed', occurred_at: '2026-08-20T15:00:00Z', metadata: { syllabus_occurrence_id: 'syllabus:completed-source', instructional_teacher: 'sonoma' } },
    ],
  })
  const response = await authorizeExecution(request({
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'syllabus:completed-source',
    exceptionPin: '2468',
  }), {
    requestContext: { user: { id: FACILITATOR }, admin: {} },
    repository: completedRepository,
    now: new Date('2026-08-23T16:00:00Z'),
    proofSecret: 'test-secret',
    verifyFacilitatorPinForUser: async () => true,
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).resumeBrowserSessionId, null)
})

test('non-instructional actual occurrence never grants snapshot resume authority', async () => {
  const original = forecast('slate-source', 'math/slate-source.json', '2026-08-20')
  const decision = await resolveSyllabusExecution({
    repository: repository({
      forecast: [original],
      sessions: [{
        id: 'slate-session',
        session_id: RESUME_BROWSER,
        learner_id: LEARNER,
        lesson_id: original.lesson_key,
        instructional_teacher: 'slate',
        started_at: '2026-08-20T14:00:00Z',
        last_activity_at: '2026-08-20T14:30:00Z',
      }],
      events: [{
        id: 'slate-started',
        session_id: 'slate-session',
        learner_id: LEARNER,
        lesson_id: original.lesson_key,
        event_type: 'started',
        occurred_at: '2026-08-20T14:00:00Z',
        metadata: { syllabus_occurrence_id: 'syllabus:slate-source', instructional_teacher: 'slate' },
      }],
    }),
    admin: {},
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lessonKey: original.lesson_key,
    occurrenceId: 'syllabus:slate-source',
    now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.notEqual(decision.occurrence.actual_instructional_teacher, 'sonoma')
  assert.equal(decision.resumeBrowserSessionId, null)
})

test('protected start rejects raw takeover PIN and expired or missing scoped authorization', async () => {
  for (const [cookie, body] of [
    ['', { takeoverPin: '2468' }],
    ['', {}],
    [executionCookie({ facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }, new Date('2026-08-23T15:00:00Z')), {}],
  ]) {
    const sessions = fakeTransactionalStarter()
    const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ...body, occurrenceId: 'syllabus:today' }, cookie), startDeps(sessions))
    assert.equal(response.status, 403)
    assert.equal((await response.json()).code, 'SYLLABUS_EXECUTION_DENIED')
    assert.equal(sessions.state.calls.length, 0)
  }
})

test('no active session starts transactionally and a non-today authorization starts only through its scoped proof', async () => {
  const todayScope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const todaySessions = fakeTransactionalStarter()
  const today = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today' }, executionCookie(todayScope)), startDeps(todaySessions))
  assert.equal(today.status, 200)
  assert.ok((await today.json()).id)
  assert.equal(todaySessions.state.created.length, 1)
  assert.equal(todaySessions.state.calls[0].p_allow_takeover, false)
  assert.equal(todaySessions.state.calls[0].p_syllabus_occurrence_id, 'syllabus:today')

  const futureRepo = repository({ forecast: [forecast('future-proof', 'math/future.json', '2026-08-25')] })
  const authorize = await authorizeExecution(request({ learnerId: LEARNER, lessonKey: 'math/future.json', occurrenceId: 'syllabus:future-proof', exceptionPin: '2468' }), {
    ...startDeps(fakeTransactionalStarter()), repository: futureRepo,
  })
  assert.equal(authorize.status, 200)
  const scopedCookie = (authorize.headers.get('set-cookie') || '').split(';')[0]
  const futureSessions = fakeTransactionalStarter()
  const future = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/future.json', browserSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', occurrenceId: 'syllabus:future-proof' }, scopedCookie), startDeps(futureSessions))
  assert.equal(future.status, 200)
  assert.equal(futureSessions.state.created.length, 1)
})

test('protected start binds the signed proof and started-event metadata to the requested occurrence', async () => {
  const occurrenceA = 'syllabus:today-a'
  const scopeA = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: occurrenceA, today: '2026-08-23' }
  const sessions = fakeTransactionalStarter()
  const allowed = await startExecution(request({
    learnerId: LEARNER,
    lessonId: 'math/today.json',
    browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    occurrenceId: occurrenceA,
  }, executionCookie(scopeA)), startDeps(sessions))
  assert.equal(allowed.status, 200)
  assert.equal(sessions.state.calls[0].p_syllabus_occurrence_id, occurrenceA)

  const mismatchStore = fakeTransactionalStarter()
  const mismatch = await startExecution(request({
    learnerId: LEARNER,
    lessonId: 'math/today.json',
    browserSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    occurrenceId: 'syllabus:today-b',
  }, executionCookie(scopeA)), startDeps(mismatchStore))
  assert.equal(mismatch.status, 403)
  assert.equal((await mismatch.json()).code, 'SYLLABUS_EXECUTION_DENIED')
  assert.equal(mismatchStore.state.calls.length, 0)
})

test('protected start rejects an instructional teacher that differs from the signed proof', async () => {
  const sessions = fakeTransactionalStarter()
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const response = await startExecution(request({
    learnerId: LEARNER,
    lessonId: 'math/today.json',
    browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    occurrenceId: 'syllabus:today',
    instructionalTeacher: 'webb',
  }, executionCookie(scope)), startDeps(sessions))
  assert.equal(response.status, 403)
  assert.equal(sessions.state.calls.length, 0)
})

test('a different tab proof cannot start or take over the current page occurrence', async () => {
  const pageOccurrence = 'syllabus:today-a'
  const overwrittenScope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today-b', today: '2026-08-23' }
  const activeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  for (const takeover of [false, true]) {
    const sessions = fakeTransactionalStarter([{ id: activeId, session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json' }])
    let pinChecks = 0
    const response = await startExecution(request({
      learnerId: LEARNER,
      lessonId: 'math/today.json',
      browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      occurrenceId: pageOccurrence,
      ...(takeover ? { takeoverPin: '2468', expectedConflictingSessionId: activeId } : {}),
    }, executionCookie(overwrittenScope)), startDeps(sessions, {
      verifyFacilitatorPinForUser: async () => { pinChecks += 1; return true },
    }))
    assert.equal(response.status, 403)
    assert.equal((await response.json()).code, 'SYLLABUS_EXECUTION_DENIED')
    assert.equal(pinChecks, 0)
    assert.equal(sessions.state.calls.length, 0)
    assert.equal(sessions.state.active[0].ended_at, undefined)
  }
})

test('starting a new lesson atomically replaces every prior active learner lesson without takeover', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'science/lesson-b.json', occurrenceId: 'syllabus:lesson-b', today: '2026-08-23' }
  const prior = [
    { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', lesson_id: 'math/lesson-a.json' },
    { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'reading/legacy-race.json' },
  ]
  const sessions = fakeTransactionalStarter(prior)
  const response = await startExecution(request({
    learnerId: LEARNER,
    lessonId: 'science/lesson-b.json',
    browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    occurrenceId: 'syllabus:lesson-b',
  }, executionCookie(scope)), startDeps(sessions))
  const result = await response.json()
  assert.equal(response.status, 200)
  assert.equal(result.takeover, false)
  assert.deepEqual(sessions.state.ended.sort(), prior.map((row) => row.id).sort())
  const active = sessions.state.active.filter((row) => !row.ended_at)
  assert.equal(active.length, 1)
  assert.equal(active[0].lesson_id, 'science/lesson-b.json')
})

test('failed new-lesson creation restores every prior active learner lesson', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'science/lesson-b.json', occurrenceId: 'syllabus:lesson-b', today: '2026-08-23' }
  const prior = [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', lesson_id: 'math/lesson-a.json' }]
  const sessions = fakeTransactionalStarter(prior, { failInsert: true })
  const response = await startExecution(request({
    learnerId: LEARNER,
    lessonId: 'science/lesson-b.json',
    browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    occurrenceId: 'syllabus:lesson-b',
  }, executionCookie(scope)), startDeps(sessions))
  assert.equal(response.status, 500)
  assert.deepEqual(sessions.state.active, prior)
  assert.deepEqual(sessions.state.ended, [])
})

test('same browser reuses and touches its active session', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const activeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const sessions = fakeTransactionalStarter([{ id: activeId, session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', lesson_id: 'math/today.json', device_name: 'This device' }])
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today' }, executionCookie(scope)), startDeps(sessions))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).id, activeId)
  assert.deepEqual(sessions.state.touched, [activeId])
  assert.equal(sessions.state.created.length, 0)
})

test('different browser conflicts without takeover authorization and does not mutate', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const activeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const active = [{ id: activeId, session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json', device_name: 'Other device' }]

  const missingPinStore = fakeTransactionalStarter(active)
  const conflict = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today' }, executionCookie(scope)), startDeps(missingPinStore))
  assert.equal(conflict.status, 200)
  assert.equal((await conflict.json()).conflict, true)
  assert.deepEqual(missingPinStore.state.active, active)
  assert.deepEqual(missingPinStore.state.created, [])
})

test('different browser takeover requires a separately signed takeover proof scoped to the exact conflict', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const activeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const active = [{ id: activeId, session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json', device_name: 'Other device' }]

  const rawPinStore = fakeTransactionalStarter(active)
  const rawPin = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today', takeoverPin: '2468', expectedConflictingSessionId: activeId }, executionCookie(scope)), startDeps(rawPinStore))
  assert.equal(rawPin.status, 403)
  assert.equal((await rawPin.json()).code, 'TAKEOVER_AUTHORIZATION_REQUIRED')
  assert.equal(rawPinStore.state.calls.length, 0)

  const successStore = fakeTransactionalStarter(active)
  const success = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today', takeoverAuthorized: true, expectedConflictingSessionId: activeId }, takeoverCookies(scope, activeId)), startDeps(successStore))
  assert.equal(success.status, 200)
  assert.equal((await success.json()).takeover, true)
  assert.equal(successStore.state.created.length, 1)
  assert.deepEqual(successStore.state.ended, [activeId])
  assert.equal(successStore.state.calls[0].p_allow_takeover, true)
  assert.equal(successStore.state.calls[0].p_expected_conflicting_session_id, activeId)

  const wrongConflictStore = fakeTransactionalStarter(active)
  const wrongConflict = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today', takeoverAuthorized: true, expectedConflictingSessionId: activeId }, takeoverCookies(scope, 'ffffffff-ffff-4fff-8fff-ffffffffffff')), startDeps(wrongConflictStore))
  assert.equal(wrongConflict.status, 403)
  assert.equal((await wrongConflict.json()).code, 'TAKEOVER_AUTHORIZATION_REQUIRED')
  assert.equal(wrongConflictStore.state.calls.length, 0)
})

test('takeover authorization verifies one 4-8 digit Facilitator PIN and mints both scoped proofs', async () => {
  const assigned = forecast('today', 'math/today.json', '2026-08-23')
  let pinChecks = 0
  const response = await authorizeTakeover(request({
    learnerId: LEARNER,
    lessonKey: assigned.lesson_key,
    occurrenceId: 'syllabus:today',
    expectedConflictingSessionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    takeoverPin: '24682468',
  }), {
    ...startDeps(fakeTransactionalStarter()),
    repository: repository({ forecast: [assigned] }),
    verifyFacilitatorPinForUser: async (_admin, _user, pin) => { pinChecks += 1; return pin === '24682468' },
  })
  assert.equal(response.status, 200)
  assert.equal(pinChecks, 1)
  const cookies = response.headers.get('set-cookie') || ''
  assert.match(cookies, /syllabus_execution=/)
  assert.match(cookies, /syllabus_takeover=/)
})

test('a competing session appearing before the transactional decision cannot be silently replaced', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const competitor = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json' }
  const sessions = fakeTransactionalStarter([], { beforeDecision(state) { state.active.push(structuredClone(competitor)) } })
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today' }, executionCookie(scope)), startDeps(sessions))
  assert.equal((await response.json()).conflict, true)
  assert.deepEqual(sessions.state.active, [competitor])
  assert.equal(sessions.state.created.length, 0)
})

test('stale expected conflict identity cannot replace a newer active session', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const newer = { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json' }
  const sessions = fakeTransactionalStarter([newer])
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today', takeoverAuthorized: true, expectedConflictingSessionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }, takeoverCookies(scope, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')), startDeps(sessions))
  const result = await response.json()
  assert.equal(result.conflict, true)
  assert.equal(result.staleConflict, true)
  assert.deepEqual(sessions.state.active, [newer])
})

test('failed transactional replacement preserves the existing active session', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const activeId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const active = [{ id: activeId, session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lesson_id: 'math/today.json' }]
  const sessions = fakeTransactionalStarter(active, { failInsert: true })
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurrenceId: 'syllabus:today', takeoverAuthorized: true, expectedConflictingSessionId: activeId }, takeoverCookies(scope, activeId)), startDeps(sessions))
  assert.equal(response.status, 500)
  assert.deepEqual(sessions.state.active, active)
  assert.deepEqual(sessions.state.ended, [])
})

test('protected start rejects a missing browser session identity before mutation', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const sessions = fakeTransactionalStarter()
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', occurrenceId: 'syllabus:today' }, executionCookie(scope)), startDeps(sessions))
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'BROWSER_SESSION_ID_REQUIRED')
  assert.equal(sessions.state.calls.length, 0)
})

test('protected start rejects a missing requested occurrence before mutation', async () => {
  const scope = { facilitatorId: FACILITATOR, learnerId: LEARNER, lessonKey: 'math/today.json', occurrenceId: 'syllabus:today', today: '2026-08-23' }
  const sessions = fakeTransactionalStarter()
  const response = await startExecution(request({ learnerId: LEARNER, lessonId: 'math/today.json', browserSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }, executionCookie(scope)), startDeps(sessions))
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'SYLLABUS_OCCURRENCE_REQUIRED')
  assert.equal(sessions.state.calls.length, 0)
})

test('protected session creation failure prevents the instruction continuation', async () => {
  let orchestratorStarted = false
  await assert.rejects(async () => {
    await requireProtectedSessionCreation(async () => null)
    orchestratorStarted = true
  }, /Unable to confirm this lesson session/)
  assert.equal(orchestratorStarted, false)

  await assert.rejects(async () => {
    await requireProtectedSessionCreation(async () => { throw new Error('Secure lesson start timed out') })
    orchestratorStarted = true
  }, /timed out/)
  assert.equal(orchestratorStarted, false)

  const result = await requireProtectedSessionCreation(async () => ({ id: 'authorized-session' }))
  assert.equal(result.id, 'authorized-session')
})

test('session boundary uses server authorization and does not accept cached facilitator state or raw PIN persistence', () => {
  const session = fs.readFileSync(path.resolve('src/app/session/v2/SessionPageV2.jsx'), 'utf8')
  const route = fs.readFileSync(path.resolve('src/app/api/syllabus/execution/route.js'), 'utf8')
  const startRoute = fs.readFileSync(path.resolve('src/app/api/syllabus/execution/start/route.js'), 'utf8')
  const tracking = fs.readFileSync(path.resolve('src/app/lib/sessionTracking.js'), 'utf8')
  assert.match(session, /fetch\('\/api\/syllabus\/execution'/)
  assert.match(session, /executionAuthorization !== 'allowed'/)
  assert.doesNotMatch(session, /facilitator_section_active/)
  assert.match(route, /verifyFacilitatorPinForUser/)
  assert.match(route, /httpOnly: true/)
  assert.doesNotMatch(route, /ensurePinAllowed/)
  assert.match(startRoute, /readSyllabusExecutionProof/)
  assert.match(startRoute, /SYLLABUS_EXECUTION_DENIED/)
  assert.match(startRoute, /lessonKey,\s+occurrenceId,\s+instructionalTeacher,\s+today: proof\.today/)
  assert.doesNotMatch(startRoute, /occurrenceId:\s*proof\.occurrenceId/)
  assert.match(session, /startWithRefreshedExecutionProof\(\{\s*occurrenceId: authorizedOccurrenceId,[\s\S]*?startTrackedSession\(browserSessionId, deviceName, null, null, authorizedId, 'sonoma'\)/)
  assert.match(session, /fetch\('\/api\/syllabus\/execution\/takeover'/)
  assert.match(session, /startTrackedSession\([\s\S]{0,500}true,[\s\S]{0,500}expectedConflict\.id/)
  assert.match(startRoute, /start_lesson_session_transactional/)
  assert.doesNotMatch(startRoute, /from\('lesson_sessions'\)/)
  assert.doesNotMatch(startRoute, /createSessionStore|listActiveForLesson|listActiveForLearner/)
  assert.match(tracking, /fetch\('\/api\/syllabus\/execution\/start'/)
  assert.doesNotMatch(tracking, /from\('lesson_sessions'\)[\s\S]{0,400}insert\(insertPayload\)/)
  assert.doesNotMatch(session, /localStorage\.setItem\([^\n]*exceptionPin|sessionStorage\.setItem\([^\n]*exceptionPin/)
  assert.match(session, /setExecutionAuthorizationError\(cause\?\.message/)
  assert.match(session, /executionAuthorization === 'denied'[\s\S]*\{executionAuthorizationError\}/)
  assert.match(session, /setStartSessionError\(msg \|\| 'Unable to start\. Please try again\.'/)
  assert.match(session, /\{startSessionError\}/)
})

test('transactional session-start migration locks, checks, replaces, and restricts execution in PostgreSQL', () => {
  const migration = fs.readFileSync(path.resolve('supabase/migrations/20260827174540_transactional_lesson_session_start.sql'), 'utf8')
  assert.match(migration, /from public\.learners[\s\S]*for update/i)
  assert.match(migration, /from public\.lesson_sessions[\s\S]*ended_at is null[\s\S]*for update/i)
  assert.match(migration, /where learner_id = p_learner_id\s+and ended_at is null\s+for update/i)
  assert.match(migration, /p_browser_session_id is null[\s\S]*raise exception/i)
  assert.match(migration, /v_requested_active\.session_id = p_browser_session_id[\s\S]*last_activity_at = v_now/i)
  assert.match(migration, /not coalesce\(p_allow_takeover, false\)[\s\S]*'conflict', true/i)
  assert.match(migration, /p_expected_conflicting_session_id <> v_requested_active\.id[\s\S]*'staleConflict', true/i)
  assert.match(migration, /update public\.lesson_sessions\s+set ended_at = v_now\s+where learner_id = p_learner_id\s+and ended_at is null[\s\S]*insert into public\.lesson_sessions/i)
  assert.match(migration, /for v_replaced in[\s\S]*event_type, occurred_at, metadata[\s\S]*'restarted'/i)
  assert.match(migration, /set_config\('app\.transactional_lesson_session_start', 'on', true\)/i)
  assert.match(migration, /drop trigger if exists auto_deactivate_old_lesson_sessions/i)
  assert.match(migration, /drop function if exists public\.deactivate_old_lesson_sessions\(\)/i)
  assert.match(migration, /current_setting\('app\.transactional_lesson_session_start', true\) is distinct from 'on'/i)
  assert.match(migration, /set search_path = ''/i)
  assert.match(migration, /revoke all on function public\.start_lesson_session_transactional[\s\S]*from public, anon, authenticated/i)
  assert.match(migration, /grant execute on function public\.start_lesson_session_transactional[\s\S]*to service_role/i)
  assert.match(migration, /revoke insert on table public\.lesson_sessions from authenticated/i)
  assert.doesNotMatch(migration, /drop index[^\n]*unique_active_lesson_session/i)
  assert.doesNotMatch(migration, /p_(?:raw_)?pin\b/i)
})

test('persistent restarted occurrence authorizes the learner with the selected teacher', async () => {
  const teacher = 'webb'
  const restartId = '88888888-8888-4888-8888-888888888888'
  const prior = forecast('today', 'math/today.json', '2026-08-23')
  const repo = {
    ...repository({ forecast: [prior] }),
    async listSyllabusRestartIntents() {
      return [{ id: restartId, lesson_key: prior.lesson_key, instructional_teacher: teacher,
        scheduled_date: '2026-08-23', source_occurrence_id: 'syllabus:today', created_at: '2026-08-23T15:00:00Z' }]
    },
  }
  const resolved = await resolveSyllabusExecution({ repository: repo,
    facilitatorId: FACILITATOR, learnerId: LEARNER,
    lessonKey: prior.lesson_key, occurrenceId: `restart:${restartId}`,
    now: new Date('2026-08-23T16:00:00Z'),
  })
  assert.equal(resolved.instructionalTeacher, teacher)
  assert.equal(resolved.scope.occurrenceId, `restart:${restartId}`)
  assert.equal(resolved.allowedWithoutPin, true)
})

test('the three lesson launch decisions skip display-only sources but still use exact occurrence inputs', async () => {
  for (const teacher of ['sonoma', 'slate', 'webb']) {
    const lessonKey = 'math/startup.json'
    const repo = repository({ forecast: [{ ...forecast('startup', lessonKey, '2026-08-23'), instructional_teacher: teacher }] })
    const skipped = ['listSlateAssignments', 'listSlateCompletions', 'listLegacyActivityRecords', 'listNoSchoolDates', 'listSyllabusIntentSourceDates']
    skipped.forEach(name => { repo[name] = async () => assert.fail('display-only source was read: ' + name) })
    const response = await authorizeExecution(request({ learnerId: LEARNER, lessonKey, occurrenceId: 'syllabus:startup', instructionalTeacher: teacher }), {
      repository: repo, requestContext: { user: { id: FACILITATOR }, admin: {} }, proofSecret: 'test-secret', now: new Date('2026-08-23T16:00:00Z'),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('server-timing'), /auth;dur=.*occurrence;dur=.*total;dur=/)
    assert.equal((await response.json()).instructionalTeacher, teacher)
  }
})
