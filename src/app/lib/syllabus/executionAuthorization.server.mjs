import { createHmac, timingSafeEqual } from 'node:crypto'
import { normalizeLessonKey, resolveLessonKeyAgainst } from '../lessonKeyNormalization.js'
import { resolveCalendarContext } from '../calendarDate.mjs'
import { SyllabusError } from './schema.mjs'
import { composeSyllabusLessonTimeline } from './lessonTimeline.mjs'
import { loadSyllabusTimelineInputs } from './lessonTimelineInputs.server.mjs'
import { DEFAULT_INSTRUCTIONAL_TEACHER, normalizeInstructionalTeacher } from './instructionalTeacher.mjs'

export const SYLLABUS_EXECUTION_COOKIE = 'syllabus_execution'
export const SYLLABUS_TAKEOVER_COOKIE = 'syllabus_takeover'
const PROOF_TTL_SECONDS = 120

function clean(value) { return String(value || '').trim() }
function isUuid(value) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clean(value)) }
function proofKey(secret) {
  if (!secret) throw new SyllabusError('Syllabus execution authorization is not configured', 500, 'EXECUTION_NOT_CONFIGURED')
  return createHmac('sha256', secret).update('ms-sonoma-syllabus-execution-v1').digest()
}
function signature(payload, secret) {
  return createHmac('sha256', proofKey(secret)).update(payload).digest('base64url')
}
function takeoverProofKey(secret) {
  if (!secret) throw new SyllabusError('Syllabus takeover authorization is not configured', 500, 'EXECUTION_NOT_CONFIGURED')
  return createHmac('sha256', secret).update('ms-sonoma-syllabus-takeover-v1').digest()
}
function takeoverSignature(payload, secret) {
  return createHmac('sha256', takeoverProofKey(secret)).update(payload).digest('base64url')
}
function safeEqual(left, right) {
  const a = Buffer.from(left || '')
  const b = Buffer.from(right || '')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createSyllabusExecutionProof(scope, secret, now = new Date()) {
  const payload = Buffer.from(JSON.stringify({ ...scope, exp: Math.floor(now.getTime() / 1000) + PROOF_TTL_SECONDS })).toString('base64url')
  return `${payload}.${signature(payload, secret)}`
}

export function readSyllabusExecutionProof(value, secret, now = new Date()) {
  try {
    const [payload, suppliedSignature] = clean(value).split('.')
    if (!payload || !suppliedSignature || !safeEqual(signature(payload, secret), suppliedSignature)) return null
    const proof = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return Number(proof.exp) >= Math.floor(now.getTime() / 1000) ? proof : null
  } catch {
    return null
  }
}

export function executionProofMatches(proof, scope) {
  return Boolean(proof
    && proof.facilitatorId === scope.facilitatorId
    && proof.learnerId === scope.learnerId
    && proof.lessonKey === scope.lessonKey
    && proof.occurrenceId === scope.occurrenceId
    && proof.instructionalTeacher === scope.instructionalTeacher
    && proof.today === scope.today)
}

export function createSyllabusTakeoverProof(scope, secret, now = new Date()) {
  const payload = Buffer.from(JSON.stringify({ ...scope, exp: Math.floor(now.getTime() / 1000) + PROOF_TTL_SECONDS })).toString('base64url')
  return `${payload}.${takeoverSignature(payload, secret)}`
}

export function readSyllabusTakeoverProof(value, secret, now = new Date()) {
  try {
    const [payload, suppliedSignature] = clean(value).split('.')
    if (!payload || !suppliedSignature || !safeEqual(takeoverSignature(payload, secret), suppliedSignature)) return null
    const proof = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return Number(proof.exp) >= Math.floor(now.getTime() / 1000) ? proof : null
  } catch {
    return null
  }
}

export function takeoverProofMatches(proof, scope) {
  return Boolean(proof
    && proof.facilitatorId === scope.facilitatorId
    && proof.learnerId === scope.learnerId
    && proof.lessonKey === scope.lessonKey
    && proof.occurrenceId === scope.occurrenceId
    && proof.instructionalTeacher === scope.instructionalTeacher
    && proof.expectedConflictingSessionId === scope.expectedConflictingSessionId)
}
export async function resolveSyllabusExecution({
  repository,
  admin,
  facilitatorId,
  learnerId,
  lessonKey,
  occurrenceId = '',
  now = new Date(),
  fallbackTimeZone,
  verifyLessonAccess,
}) {
  const learner = await repository.findOwnedLearner(learnerId, facilitatorId)
  if (!learner) throw new SyllabusError('Learner not found or unauthorized', 403, 'FORBIDDEN')
  const [profileTimeZone, syllabus] = await Promise.all([
    typeof repository.findFacilitatorTimeZone === 'function' ? repository.findFacilitatorTimeZone(facilitatorId) : null,
    repository.findSyllabus(facilitatorId, learnerId),
  ])
  const calendar = resolveCalendarContext({ now, profileTimeZone, fallbackTimeZone })
  if (!syllabus?.active_revision_id) {
    // Compatibility applies only while no active Syllabus exists. Once active,
    // the canonical occurrence below is the sole instructional-date authority.
    const normalizedKey = normalizeLessonKey(lessonKey)
    const approved = Object.entries(learner.approved_lessons || {}).some(([key, available]) => available === true && normalizeLessonKey(key) === normalizedKey)
    const [legacySchedules, association] = await Promise.all([
      typeof repository.listLessonSchedule === 'function' ? repository.listLessonSchedule(facilitatorId, learnerId, calendar.today) : [],
      typeof repository.findLessonAssociation === 'function' ? repository.findLessonAssociation(facilitatorId, learnerId, normalizedKey) : null,
    ])
    const scheduledToday = legacySchedules.some((row) => normalizeLessonKey(row?.lesson_key) === normalizedKey && String(row?.scheduled_date || '').slice(0, 10) === calendar.today)
    const legacyOccurrenceId = `legacy:${normalizedKey}:${calendar.today}`
    const instructionalTeacher = normalizeInstructionalTeacher(association?.instructional_teacher) || DEFAULT_INSTRUCTIONAL_TEACHER
    return {
      allowedWithoutPin: approved || scheduledToday,
      requiresPin: !approved && !scheduledToday,
      reason: approved || scheduledToday ? 'legacy_available' : 'legacy_exception',
      occurrence: { occurrence_id: legacyOccurrenceId, lesson_key: normalizedKey, planned_date: calendar.today },
      instructionalTeacher,
      scope: { facilitatorId, learnerId, lessonKey: normalizedKey, occurrenceId: legacyOccurrenceId, instructionalTeacher, today: calendar.today },
      calendar,
    }
  }
  const revision = await repository.findRevision(syllabus.active_revision_id, syllabus.id)
  if (!revision) throw new SyllabusError('The active Syllabus revision could not be found', 500, 'ACTIVE_REVISION_MISSING')
  const { forecastItems, associations, schedules, restartIntents, sessions, sessionEvents, lessonMetadata, removedOccurrences } = await loadSyllabusTimelineInputs({
    repository, admin, facilitatorId, learner, activeRevision: revision, verifyLessonAccess, executionOnly: true,
  })
  const timeline = composeSyllabusLessonTimeline({
    activeRevision: revision,
    forecastItems,
    associations,
    approvedLessons: learner.approved_lessons || {},
    schedules,
    restartIntents,
    sessions,
    sessionEvents,
    lessonMetadata,
    removedOccurrences,
    today: calendar.today,
    timeZone: calendar.timeZone,
  })
  const concreteKeys = timeline.map((item) => item.lesson_key).filter(Boolean)
  const normalizedKey = resolveLessonKeyAgainst(normalizeLessonKey(lessonKey), concreteKeys)
  const candidates = timeline.filter((item) => item.lesson_key === normalizedKey)
  const requestedOccurrenceId = clean(occurrenceId)
  const directMatches = requestedOccurrenceId
    ? candidates.filter((item) => clean(item.occurrence_id) === requestedOccurrenceId)
    : []
  const sourceMatches = requestedOccurrenceId
    ? candidates.filter((item) => item?.placement_kind === 'actual' && clean(item.source_occurrence_id) === requestedOccurrenceId)
    : []
  const sourceInProgress = sourceMatches.filter((item) => item?.actual_kind === 'in_progress')
  const sourceCompleted = sourceMatches.filter((item) => ['completed', 'concluded'].includes(item?.actual_kind))
  const sourceIncomplete = sourceMatches.filter((item) => item?.actual_kind === 'incomplete')
  const latestActual = (items) => [...items].sort((left, right) => {
    const leftTime = Date.parse(left?.actual_started_date || left?.actual_at || left?.planned_date || '')
    const rightTime = Date.parse(right?.actual_started_date || right?.actual_at || right?.planned_date || '')
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return rightTime - leftTime
    return String(right?.occurrence_id || '').localeCompare(String(left?.occurrence_id || ''))
  })[0] || null
  const continuedSource = sourceInProgress.length === 1
    ? sourceInProgress[0]
    : (sourceInProgress.length > 1
        ? null
        : (sourceCompleted.length > 0 ? latestActual(sourceCompleted) : latestActual(sourceIncomplete)))
  let rebasedOccurrence = null
  // A revision rebuild gives the same lesson lineage a new forecast row ID.
  // Recover a stale ID only after proving its original, activated Syllabus membership
  // and uniquely matching that lineage and lesson key in the current revision.
  if (requestedOccurrenceId.startsWith('syllabus:')
      && directMatches.length === 0
      && sourceMatches.length === 0
      && typeof repository.findActivatedSyllabusForecastItem === 'function') {
    const oldForecastId = requestedOccurrenceId.slice('syllabus:'.length)
    if (isUuid(oldForecastId)) {
      const prior = await repository.findActivatedSyllabusForecastItem(syllabus.id, oldForecastId)
      if (prior?.lineage_id && normalizeLessonKey(prior.lesson_key) === normalizedKey) {
        const currentForecasts = forecastItems.filter((item) => (
          clean(item?.lineage_id) === clean(prior.lineage_id)
          && normalizeLessonKey(item?.lesson_key) === normalizedKey
        ))
        if (currentForecasts.length === 1) {
          const currentForecastId = clean(currentForecasts[0].id)
          const matches = candidates.filter((item) => (
            (item.placement_kind === 'syllabus' && clean(item.occurrence_id) === `syllabus:${currentForecastId}`)
            || (item.placement_kind === 'scheduled' && clean(item.reconciled_forecast_id) === currentForecastId)
          ))
          if (matches.length === 1) rebasedOccurrence = matches[0]
        }
      }
    }
  }
  const occurrence = sourceMatches.length > 0
    ? continuedSource
    : (directMatches.length === 1
        ? directMatches[0]
        : (rebasedOccurrence || (!requestedOccurrenceId && candidates.length === 1 ? candidates[0] : null)))
  if (!occurrence) {
    throw new SyllabusError('The requested Syllabus occurrence is missing or ambiguous', 403, 'SYLLABUS_OCCURRENCE_REQUIRED')
  }
  const isToday = clean(occurrence.planned_date).slice(0, 10) === calendar.today
  const completedRepeat = ['completed', 'concluded'].includes(occurrence.actual_kind)
  const instructionalTeacher = normalizeInstructionalTeacher(
    requestedOccurrenceId.startsWith('restart:') && occurrence.placement_kind === 'actual'
      ? occurrence.actual_instructional_teacher
      : (occurrence.assigned_instructional_teacher || occurrence.instructional_teacher)
  ) || DEFAULT_INSTRUCTIONAL_TEACHER
  const resolvedFromSourceOccurrence = sourceMatches.length > 0 && occurrence === continuedSource
  const resumeBrowserSessionId = resolvedFromSourceOccurrence
    && occurrence?.placement_kind === 'actual'
    && normalizeInstructionalTeacher(occurrence?.actual_instructional_teacher) === 'sonoma'
    && !completedRepeat
    && isUuid(occurrence?.actual_browser_session_id)
      ? clean(occurrence.actual_browser_session_id)
      : null
  return {
    allowedWithoutPin: isToday && !completedRepeat,
    requiresPin: !isToday || completedRepeat,
    reason: completedRepeat ? 'completed_repeat' : (!isToday ? 'non_today' : 'today'),
    occurrence,
    resumeBrowserSessionId,
    instructionalTeacher,
    scope: {
      facilitatorId,
      learnerId,
      lessonKey: normalizedKey,
      occurrenceId: rebasedOccurrence ? occurrence.occurrence_id : (requestedOccurrenceId || occurrence.occurrence_id),
      instructionalTeacher,
      today: calendar.today,
    },
    calendar,
  }
}

export { PROOF_TTL_SECONDS }
