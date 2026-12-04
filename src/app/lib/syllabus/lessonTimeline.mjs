import { lessonKeyBasename, normalizeLessonKey, resolveLessonKeyAgainst } from '../lessonKeyNormalization.js'
import { dateOnly } from './timeline.mjs'
import { calendarDateInTimeZone } from '../calendarDate.mjs'
import { slateRunPurpose } from '../slateLearningModel.mjs'
import { normalizeReviewTeacher, normalizeReviewTeacherSelection } from '../reviewTeacher.js'
import { latestExplicitLessonSessionEvent, lifecycleEventActualKind, resolveLessonSessionLifecycle } from '../lessonSessionLifecycle.mjs'
import { normalizeInstructionalTeacher } from './instructionalTeacher.mjs'
import { annotateSyllabusItemsWithSlateEvidence } from './slateEvidenceAnnotations.mjs'
import { removedLessonBlocksInference, visibleLessonTimeline } from './lessonRemovalProjection.mjs'
import { noSchoolDateSet } from './noSchoolDates.mjs'
import { isDayOffMovedToDate } from './dayOffMoves.mjs'

const DAY_MS = 86400000
const DAY_KEYS = Object.freeze(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'])
const FORECAST_HORIZON_DAYS = 371
const SUPPLEMENTAL_SLATE_SORT_ORDER = 1_000_000
const LEGACY_SESSION_V2_SONOMA_CUTOFF = Date.parse('2026-08-29T00:00:00.000Z')
const SERVER_VERIFIED_LEGACY_PROVENANCE = 'server_verified_legacy_transcript_v1'

function clean(value) { return String(value || '').trim() }
function subjectKey(value) { return clean(value).toLocaleLowerCase() }
function isoDate(value) { return dateOnly(value) }
function validDate(value) { return /^\d{4}-\d{2}-\d{2}$/.test(isoDate(value)) }
function compareTimestamp(left, right) {
  const leftTime = Date.parse(left)
  const rightTime = Date.parse(right)
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return leftTime - rightTime
  return String(left || '').localeCompare(String(right || ''))
}
function patternEntries(weeklyPattern, plannedDate) {
  const date = new Date(`${plannedDate}T12:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return []
  const rows = weeklyPattern?.[DAY_KEYS[date.getUTCDay()]]
  return Array.isArray(rows) ? rows.map((row, index) => ({
    index,
    subject: clean(typeof row === 'string' ? row : row?.subject),
    slot: `${plannedDate}:${index}`,
  })) : []
}
function reserveExplicitSlot({ weeklyPattern, plannedDate, subject, preferredIndex, occupied }) {
  const slots = patternEntries(weeklyPattern, plannedDate)
  const target = subjectKey(subject)
  const preferred = slots.find((slot) => slot.index === Number(preferredIndex) && subjectKey(slot.subject) === target && !occupied.has(slot.slot))
  const matching = preferred || slots.find((slot) => subjectKey(slot.subject) === target && !occupied.has(slot.slot))
  const available = matching || slots.find((slot) => !occupied.has(slot.slot))
  if (!available) return { slot: null, capacity_conflict: slots.length ? 'daily_capacity' : 'no_capacity' }
  occupied.add(available.slot)
  return { slot: available, capacity_conflict: subjectKey(available.subject) === target ? null : 'subject_capacity' }
}
function inferredSubjectSlot({ weeklyPattern, subject, afterDate, occupied, blockedDates = new Set() }) {
  const start = new Date(`${afterDate}T12:00:00.000Z`)
  if (Number.isNaN(start.getTime())) return null
  const target = subjectKey(subject)
  for (let offset = 0; offset <= FORECAST_HORIZON_DAYS; offset++) {
    const cursor = new Date(start.getTime() + offset * DAY_MS)
    const plannedDate = cursor.toISOString().slice(0, 10)
    if (blockedDates.has(plannedDate)) continue
    for (const entry of patternEntries(weeklyPattern, plannedDate)) {
      if (subjectKey(entry.subject) === target && !occupied.has(entry.slot)) {
        return { planned_date: plannedDate, sort_order: entry.index, slot: entry.slot }
      }
    }
  }
  return null
}
function defaultMetadata(key, row = {}) {
  const normalized = normalizeLessonKey(key)
  const prefix = normalized?.includes('/') ? normalized.split('/')[0] : ''
  const suppliedSubject = clean(row.subject)
  return {
    subject: suppliedSubject && subjectKey(suppliedSubject) !== 'generated' ? suppliedSubject : (prefix && prefix !== 'generated' ? prefix : 'general'),
    title: clean(row.title) || lessonKeyBasename(normalized).replace(/[_-]+/g, ' ') || 'Lesson',
    assigned_instructional_teacher: 'sonoma',
  }
}
function readinessRank(state) {
  return { saved: 0, draft: 1, approved: 2, available: 3, in_progress: 4, completed: 5 }[state] ?? 0
}
function intentWasCreatedAfterCompletion(intent, activeRevision, completedAt) {
  if (!completedAt) return true
  const provenance = intent.kind === 'syllabus'
    ? (intent.row?.created_at || activeRevision?.activated_at || activeRevision?.created_at)
    // lesson_schedule rows are updated only by the explicit reschedule path. Its
    // updated_at is therefore the trustworthy intent time when it is later than
    // created_at, rather than letting the original insert forever win.
    : [intent.row?.created_at, intent.row?.updated_at].filter(Boolean)
      .sort((left, right) => compareTimestamp(right, left))[0]
  return Boolean(provenance && compareTimestamp(provenance, completedAt) > 0)
}

function intentOccurrenceId(intent) {
  return `${intent.kind}:${clean(intent.row?.id || intent.row?.lineage_id) || `${intent.key}:${intent.planned_date}:${intent.sort_order}`}`
}

export function composeSyllabusLessonTimeline({
  activeRevision = {}, forecastItems = [], associations = [], approvedLessons = {}, schedules = [], restartIntents = [], sessions = [], sessionEvents = [],
  legacyActivities = [], noSchoolDates = [], intentSourceDates = [], lessonMetadata = [], slateAssignments = [], slateCompletions = [], slateEvidenceReports = [], slateReviewReports = [], removedOccurrences = [],
  today = new Date().toISOString().slice(0, 10),
  timeZone = 'UTC',
} = {}) {
  const blockedDates = noSchoolDateSet(noSchoolDates)
  const concreteKeys = [
    ...forecastItems.map((row) => row?.lesson_key), ...associations.map((row) => row?.lesson_key), ...Object.keys(approvedLessons || {}),
    ...schedules.map((row) => row?.lesson_key), ...sessions.map((row) => row?.lesson_id || row?.lesson_key),
    ...sessionEvents.map((row) => row?.lesson_id || row?.lesson_key),
    ...legacyActivities.map((row) => row?.lesson_key),
    ...slateCompletions.map((row) => row?.lesson_key),
  ].map(normalizeLessonKey).filter((key) => key?.includes('/'))
  const resolveKey = (value) => resolveLessonKeyAgainst(value, concreteKeys)
  const availableLessonKeys = new Set(Object.entries(approvedLessons || {})
    .filter(([, available]) => available === true)
    .map(([rawKey]) => resolveKey(rawKey))
    .filter(Boolean))
  const supplementalMetadata = new Map()
  for (const row of lessonMetadata || []) {
    const key = resolveKey(row?.lesson_key)
    if (!key) continue
    const subject = clean(row?.subject)
    const title = clean(row?.title)
    supplementalMetadata.set(key, {
      ...(subject && subjectKey(subject) !== 'generated' ? { subject } : {}),
      ...(title ? { title } : {}),
    })
  }
  const metadata = new Map()
  const setReadiness = (entry, state) => {
    if (entry && readinessRank(state) >= readinessRank(entry.readiness_state)) entry.readiness_state = state
  }
  const ensureMetadata = (rawKey, row = {}) => {
    const key = resolveKey(rawKey)
    if (!key) return null
    if (!metadata.has(key)) metadata.set(key, { lesson_key: key, ...defaultMetadata(key, supplementalMetadata.get(key)), readiness_state: 'saved' })
    const entry = metadata.get(key)
    if (clean(row.subject) && subjectKey(row.subject) !== 'generated') entry.subject = clean(row.subject)
    if (clean(row.title)) entry.title = clean(row.title)
    if (availableLessonKeys.has(key)) setReadiness(entry, 'available')
    return entry
  }
  for (const association of associations || []) {
    const entry = ensureMetadata(association.lesson_key, association)
    if (!entry) continue
    entry.association_id = association.id
    entry.association_source = association.association_source
    entry.inferred_placement_suppressed = association.inferred_placement_suppressed
    entry.assigned_instructional_teacher = normalizeInstructionalTeacher(association.instructional_teacher) || 'sonoma'
    setReadiness(entry, association.readiness_state || 'saved')
  }
  for (const item of forecastItems || []) if (item?.lesson_key) ensureMetadata(item.lesson_key, item)

  const lifecycleEventsBySession = new Map()
  const occurrenceBySession = new Map()
  for (const event of sessionEvents || []) {
    const sessionId = clean(event?.session_id)
    const occurrenceId = clean(event?.metadata?.syllabus_occurrence_id)
    if (sessionId && occurrenceId) occurrenceBySession.set(sessionId, occurrenceId)
    if (!sessionId) continue
    const rows = lifecycleEventsBySession.get(sessionId) || []
    rows.push(event)
    lifecycleEventsBySession.set(sessionId, rows)
  }
  const actuals = []
  const actualDate = (value) => {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? isoDate(value) : calendarDateInTimeZone(parsed, timeZone)
  }
  const knownSessionIds = new Set()
  for (const session of sessions || []) {
    const sessionIds = [session?.id, session?.session_id].map(clean).filter(Boolean)
    sessionIds.forEach((id) => knownSessionIds.add(id))
    const sessionLifecycleEvents = sessionIds.flatMap((id) => lifecycleEventsBySession.get(id) || [])
    const lifecycle = resolveLessonSessionLifecycle(session, sessionLifecycleEvents)
    const terminal = lifecycle.event
    const startedEvent = [...sessionLifecycleEvents]
      .filter((event) => clean(event?.event_type) === 'started')
      .sort((left, right) => compareTimestamp(left?.occurred_at, right?.occurred_at) || clean(left?.id).localeCompare(clean(right?.id)))[0] || null
    const key = resolveKey(terminal?.lesson_id || terminal?.lesson_key || session?.lesson_id || session?.lesson_key)
    if (!key) continue
    const identity = clean(session?.id || session?.session_id) || clean(terminal?.id)
    const occurrenceId = sessionIds.map((id) => occurrenceBySession.get(id)).find(Boolean) || clean(session?.syllabus_occurrence_id)
    const historicalTeacher = normalizeInstructionalTeacher(session?.instructional_teacher)
    const startedAt = session.started_at || lifecycle.occurredAt
    const legacySessionV2SonomaCandidate = session?.instructional_teacher === null
      && terminal?.event_type === 'completed'
      && clean(terminal?.metadata?.source) === 'session-v2'
      && Number.isFinite(Date.parse(session?.started_at))
      && Date.parse(session.started_at) < LEGACY_SESSION_V2_SONOMA_CUTOFF
      && Number.isFinite(Date.parse(terminal?.occurred_at))
      && Date.parse(terminal.occurred_at) < LEGACY_SESSION_V2_SONOMA_CUTOFF
    const actual = {
      key,
      id: identity,
      browserSessionId: clean(session?.session_id) || null,
      occurrenceId,
      instructionalTeacher: legacySessionV2SonomaCandidate ? 'sonoma' : historicalTeacher,
      storedInstructionalTeacher: session?.instructional_teacher ?? null,
      instructionalTeacherProvenance: legacySessionV2SonomaCandidate ? 'legacy_session_v2_sonoma_attribution' : null,
      kind: lifecycle.status,
      occurred_at: lifecycle.occurredAt,
      started_at: startedAt,
      continuationOfSessionId: clean(startedEvent?.metadata?.continuation_of_session_id) || null,
      terminalReason: clean(terminal?.metadata?.reason) || null,
      replacementBrowserSessionId: clean(terminal?.metadata?.replacement_browser_session_id) || null,
    }
    if (terminal) actuals.push(actual)
    else if (['completed','concluded'].includes(lifecycle.status)) actuals.push({ ...actual, kind: lifecycle.status })
    else if (session?.started_at) actuals.push({ ...actual, kind: 'in_progress', occurred_at: session.started_at, started_at: session.started_at })
  }
  for (const event of sessionEvents || []) {
    if (!event?.occurred_at || knownSessionIds.has(clean(event.session_id)) || !latestExplicitLessonSessionEvent([event])) continue
    const key = resolveKey(event.lesson_id || event.lesson_key)
    if (key) actuals.push({ key, id: clean(event.id) || `${key}:${event.occurred_at}:${event.event_type}`, kind: lifecycleEventActualKind(event.event_type), occurred_at: event.occurred_at, started_at: event.occurred_at })
  }
  const continuedExecutionIds = new Set(actuals.map((actual) => clean(actual.continuationOfSessionId)).filter(Boolean))
  for (const source of actuals) {
    if (source.terminalReason !== 'taken_over' || !source.replacementBrowserSessionId || !source.occurrenceId || !source.instructionalTeacher) continue
    const continuation = actuals.find((candidate) => candidate.id !== source.id
      && candidate.key === source.key
      && candidate.occurrenceId === source.occurrenceId
      && candidate.browserSessionId === source.replacementBrowserSessionId
      && candidate.instructionalTeacher === source.instructionalTeacher)
    if (continuation) continuedExecutionIds.add(source.id)
  }
  const instructionalActuals = actuals.filter((actual) => !continuedExecutionIds.has(actual.id))
  instructionalActuals.sort((left, right) => compareTimestamp(left.started_at, right.started_at) || compareTimestamp(left.occurred_at, right.occurred_at) || left.id.localeCompare(right.id))
  const latestCompletionByKey = new Map()
  for (const actual of instructionalActuals) {
    ensureMetadata(actual.key)
    if (actual.kind !== 'completed') continue
    const current = latestCompletionByKey.get(actual.key)
    if (!current || compareTimestamp(actual.occurred_at, current) > 0) latestCompletionByKey.set(actual.key, actual.occurred_at)
  }

  const effectiveFrom = isoDate(activeRevision?.effective_from)
  const scheduleIntents = []
  for (const row of schedules || []) {
    if (!validDate(row?.scheduled_date) || (validDate(effectiveFrom) && isoDate(row.scheduled_date) < effectiveFrom)) continue
    const key = resolveKey(row.lesson_key)
    if (key) {
      ensureMetadata(key, row)
      scheduleIntents.push({ kind: 'scheduled', key, row, planned_date: isoDate(row.scheduled_date), sort_order: Number(row.sort_order || 0) })
    }
  }
  // Restarts are independent educator-authored attempts. Never reconcile them
  // into the original scheduled/forecast occurrence for this lesson.
  for (const row of restartIntents || []) {
    if (!validDate(row?.scheduled_date)) continue
    const key = resolveKey(row.lesson_key)
    if (key) {
      ensureMetadata(key, row)
      scheduleIntents.push({ kind: 'restart', key, row, planned_date: isoDate(row.scheduled_date), sort_order: 0 })
    }
  }
  const forecastIntents = []
  for (const row of forecastItems || []) {
    if (!row?.lesson_key || !validDate(row?.planned_date)) continue
    const key = resolveKey(row.lesson_key)
    if (key) forecastIntents.push({ kind: 'syllabus', key, row, planned_date: isoDate(row.planned_date), sort_order: Number(row.sort_order || 0) })
  }
  const consumedForecasts = new Set()
  const scheduleCountByKey = new Map()
  for (const intent of scheduleIntents) scheduleCountByKey.set(intent.key, (scheduleCountByKey.get(intent.key) || 0) + 1)
  const rowIdentities = (row) => [
    row?.forecast_item_id,
    row?.syllabus_forecast_item_id,
    row?.forecast_lineage_id,
    row?.syllabus_lineage_id,
    row?.metadata?.forecast_item_id,
    row?.metadata?.forecast_lineage_id,
  ].map(clean).filter(Boolean)
  for (const schedule of scheduleIntents.filter((intent) => intent.kind === 'scheduled')) {
    const candidates = forecastIntents.filter((forecast) => forecast.key === schedule.key && !consumedForecasts.has(forecast))
    const identities = new Set(rowIdentities(schedule.row))
    let match = identities.size
      ? candidates.find((forecast) => identities.has(clean(forecast.row?.id)) || identities.has(clean(forecast.row?.lineage_id)))
      : null
    if (!match && identities.size === 0 && !isDayOffMovedToDate(schedule.row, schedule.planned_date)) {
      const exactDate = candidates.filter((forecast) => forecast.planned_date === schedule.planned_date)
      if (exactDate.length === 1) match = exactDate[0]
    }
    if (!match && identities.size === 0 && !isDayOffMovedToDate(schedule.row, schedule.planned_date) && candidates.length === 1 && scheduleCountByKey.get(schedule.key) === 1) match = candidates[0]
    if (match) {
      consumedForecasts.add(match)
      schedule.reconciled_forecast_id = clean(match.row?.id || match.row?.lineage_id)
    }
  }
  const intents = [...scheduleIntents, ...forecastIntents.filter((intent) => !consumedForecasts.has(intent))]
  const externalIntentDates = new Map((intentSourceDates || []).map((row) => [clean(row?.occurrence_id), row]))
  for (const actual of instructionalActuals) {
    if (!actual.occurrenceId) continue
    const sourceMatches = intents.filter((intent) => intent.key === actual.key && intentOccurrenceId(intent) === actual.occurrenceId)
    if (sourceMatches.length === 1) actual.sourceIntentPlannedDate = sourceMatches[0].planned_date
    if (!actual.sourceIntentPlannedDate) {
      const external = externalIntentDates.get(clean(actual.occurrenceId))
      const externalKey = resolveKey(external?.lesson_key)
      if (externalKey === actual.key && validDate(external?.planned_date)) actual.sourceIntentPlannedDate = isoDate(external.planned_date)
    }
  }
  const activeIntents = intents.filter((intent) => intentWasCreatedAfterCompletion(intent, activeRevision, latestCompletionByKey.get(intent.key)))
    .sort((left, right) => (left.kind === right.kind ? 0 : left.kind === 'scheduled' ? -1 : 1)
      || left.planned_date.localeCompare(right.planned_date) || left.sort_order - right.sort_order
      || clean(left.row?.id || left.row?.lineage_id).localeCompare(clean(right.row?.id || right.row?.lineage_id)))

  const legacyInstructionalRows = []
  const historicallySatisfiedIntents = new Set()
  for (const record of legacyActivities || []) {
    if (record?.activity_type !== 'instructional_completion' || !record?.occurred_at) continue
    const key = resolveKey(record.lesson_key)
    const occurrenceId = clean(record.syllabus_occurrence_id)
    const instructionalTeacher = normalizeInstructionalTeacher(record.instructional_teacher)
    if (!key || !occurrenceId || !instructionalTeacher) continue
    if (clean(record.provenance) !== SERVER_VERIFIED_LEGACY_PROVENANCE) {
      const exactIntents = activeIntents.filter((intent) => intent.key === key && intentOccurrenceId(intent) === occurrenceId)
      if (exactIntents.length === 1) historicallySatisfiedIntents.add(exactIntents[0])
    }
    legacyInstructionalRows.push({
      key,
      id: clean(record.id) || clean(record.source_identity),
      occurrenceId,
      instructionalTeacher,
      occurred_at: record.occurred_at,
      provenance: clean(record.provenance),
    })
  }

  const occupied = new Set()
  const actualCapacity = new Map()
  for (const actual of instructionalActuals) {
    if (actualDate(actual.occurred_at) !== today) continue
    const details = metadata.get(actual.key) || ensureMetadata(actual.key)
    actualCapacity.set(actual, reserveExplicitSlot({
      weeklyPattern: activeRevision?.weekly_pattern,
      plannedDate: today,
      subject: details?.subject,
      preferredIndex: null,
      occupied,
    }))
  }
  const consumedIntents = new Set(historicallySatisfiedIntents)
  // An actual attempt consumes the exact intent it came from even after that day has
  // passed.  A missed or incomplete lesson is evidence for Forecast; the read model
  // never earns authority to move the intent onto another date by itself.
  for (const actual of instructionalActuals) {
    const candidates = activeIntents.filter((intent) => !consumedIntents.has(intent) && intent.key === actual.key)
    const actualDay = actualDate(actual.occurred_at)
    const proven = actual.occurrenceId
      ? candidates.filter((intent) => intentOccurrenceId(intent) === actual.occurrenceId)
      : []
    const sameDay = candidates.filter((intent) => intent.planned_date === actualDay)
    const overdueToday = actualDay === today ? candidates.filter((intent) => intent.planned_date < today) : []
    const match = proven.length === 1
      ? proven[0]
      : (sameDay.length === 1 ? sameDay[0] : (candidates.length === 1 && overdueToday.length === 1 ? overdueToday[0] : null))
    if (!match) continue
    consumedIntents.add(match)
    actual.consumedIntentOccurrenceId = intentOccurrenceId(match)
    actual.consumedIntentPlannedDate = match.planned_date
  }
  const placedIntents = activeIntents.filter((intent) => !consumedIntents.has(intent))
  for (const intent of placedIntents) {
    const details = metadata.get(intent.key) || ensureMetadata(intent.key, intent.row)
    const overdue = intent.planned_date < today
    if (overdue) {
      // Preserve the original authored/scheduled date. Forecast may recommend a
      // carry on a future open slot, but only the facilitator can accept that carry.
      intent.capacity = { slot: null, capacity_conflict: null }
      intent.rendered_date = intent.planned_date
      intent.needs_placement = false
    } else if (isDayOffMovedToDate(intent.row, intent.planned_date)) {
      // The educator already authorized this one-time overflow. It does not
      // consume or replace a regular weekly-pattern slot on the make-up day.
      intent.capacity = { slot: { index: intent.sort_order }, capacity_conflict: null }
      intent.rendered_date = intent.planned_date
      intent.needs_placement = false
    } else {
      intent.capacity = reserveExplicitSlot({ weeklyPattern: activeRevision?.weekly_pattern, plannedDate: intent.planned_date, subject: details?.subject, preferredIndex: intent.sort_order, occupied })
      intent.rendered_date = intent.planned_date
      intent.needs_placement = false
    }
  }
  const standaloneForecastCapacity = new Map()
  for (const item of (forecastItems || []).filter((row) => !row?.lesson_key && validDate(row?.planned_date))) {
    if (isoDate(item.planned_date) < today) {
      standaloneForecastCapacity.set(item, { slot: null, capacity_conflict: null, rendered_date: isoDate(item.planned_date), needs_placement: false })
    } else if (isDayOffMovedToDate(item, item.planned_date)) {
      standaloneForecastCapacity.set(item, {
        slot: { index: Number(item.sort_order || 0) },
        capacity_conflict: null,
        rendered_date: isoDate(item.planned_date),
        needs_placement: false,
      })
    } else {
      const capacity = reserveExplicitSlot({ weeklyPattern: activeRevision?.weekly_pattern, plannedDate: isoDate(item.planned_date), subject: item.subject, preferredIndex: Number(item.sort_order || 0), occupied })
      standaloneForecastCapacity.set(item, { ...capacity, rendered_date: isoDate(item.planned_date), needs_placement: false })
    }
  }

  // A facilitator restart supersedes its previous incomplete attempt in the
  // active weekly Syllabus. Preserve the source session, events, and evidence
  // in history; it must not reappear as a second active Slate lesson.
  const supersededActuals = new Set((restartIntents || [])
    .map((intent) => clean(intent?.source_occurrence_id))
    .filter((id) => id.startsWith('actual:')))
  const visibleInstructionalActuals = instructionalActuals.filter((actual) => !(
    actual.terminalReason === 'facilitator_restart'
    && supersededActuals.has(`actual:${actual.id}`)
  ))
  const output = visibleInstructionalActuals.map((actual) => {
    const details = metadata.get(actual.key) || defaultMetadata(actual.key)
    const capacity = actualCapacity.get(actual)
    return {
      ...details, id: `actual:${actual.id}`, occurrence_id: `actual:${actual.id}`, planned_date: actualDate(actual.occurred_at), sort_order: capacity?.slot?.index ?? 0,
      item_type: 'lesson', placement_kind: 'actual', actual_kind: actual.kind, actual_at: actual.occurred_at,
      scheduled_date: actual.sourceIntentPlannedDate || actual.consumedIntentPlannedDate || null,
      started_at: actual.started_at || null,
      completed_at: actual.kind === 'completed' ? actual.occurred_at : null,
      source_occurrence_id: actual.occurrenceId || null,
      actual_browser_session_id: actual.browserSessionId || null,
      actual_instructional_teacher: actual.instructionalTeacher || null,
      stored_instructional_teacher: actual.storedInstructionalTeacher ?? null,
      actual_instructional_teacher_provenance: actual.instructionalTeacherProvenance || null,
      historical_record: actual.historicalRecord === true,
      historical_provenance: actual.provenance || null,
      actual_started_date: actualDate(actual.started_at),
      readiness_state: actual.kind === 'concluded' ? 'concluded' : actual.kind === 'completed' ? 'completed' : (actual.kind === 'in_progress' ? 'in_progress' : details.readiness_state),
      requires_facilitator_carry: actual.kind === 'incomplete' && Boolean(actual.consumedIntentOccurrenceId),
      carry_source_occurrence_id: actual.kind === 'incomplete' ? (actual.consumedIntentOccurrenceId || null) : null,
      carry_source_date: actual.kind === 'incomplete' ? (actual.consumedIntentPlannedDate || null) : null,
      is_explicit_schedule: false, is_provisional: false, needs_placement: false, capacity_conflict: capacity?.capacity_conflict || null,
    }
  })

  for (const historical of legacyInstructionalRows) {
    const details = metadata.get(historical.key) || defaultMetadata(historical.key)
    output.push({
      ...details,
      id: `historical:${historical.id}`,
      occurrence_id: `historical:${historical.id}`,
      lesson_key: historical.key,
      planned_date: actualDate(historical.occurred_at),
      sort_order: 0,
      item_type: 'lesson',
      placement_kind: 'historical',
      actual_kind: 'completed',
      actual_at: historical.occurred_at,
      completed_at: historical.occurred_at,
      scheduled_date: null,
      source_occurrence_id: historical.occurrenceId,
      actual_instructional_teacher: historical.instructionalTeacher,
      historical_record: true,
      historical_provenance: historical.provenance || null,
      is_explicit_schedule: false,
      is_provisional: false,
      needs_placement: false,
      capacity_conflict: null,
    })
  }

  for (const intent of placedIntents) {
    const details = metadata.get(intent.key) || defaultMetadata(intent.key, intent.row)
    const overdue = intent.planned_date < today
    const occurrenceId = intentOccurrenceId(intent)
    output.push({
      ...details, ...intent.row, id: intent.row?.id || occurrenceId, occurrence_id: occurrenceId, lesson_key: intent.key,
      planned_date: intent.rendered_date, sort_order: intent.capacity?.slot?.index ?? intent.sort_order,
      item_type: intent.row?.item_type || 'lesson', placement_kind: intent.kind, is_explicit_schedule: intent.kind === 'scheduled',
      is_provisional: false, needs_placement: intent.needs_placement, capacity_conflict: intent.capacity?.capacity_conflict || null,
      is_overdue_intent: overdue, original_placement_date: overdue ? intent.planned_date : null,
      requires_facilitator_carry: overdue,
      is_deliberate_repeat: latestCompletionByKey.has(intent.key),
      reconciled_forecast_id: intent.reconciled_forecast_id || null,
      original_scheduled_date: intent.kind === 'scheduled' ? intent.planned_date : null,
      assigned_instructional_teacher: intent.kind === 'restart' ? intent.row.instructional_teacher : (details.assigned_instructional_teacher || 'sonoma'),
    })
  }

  const keysWithActualOrIntent = new Set([...instructionalActuals.map((actual) => actual.key), ...activeIntents.map((intent) => intent.key)])
  const inferenceCandidates = [...metadata.values()].filter((entry) => (
    !keysWithActualOrIntent.has(entry.lesson_key) && entry.inferred_placement_suppressed !== true
      && !removedLessonBlocksInference(entry.lesson_key, removedOccurrences)
  ))
    .sort((left, right) => clean(left.association_id).localeCompare(clean(right.association_id)) || left.lesson_key.localeCompare(right.lesson_key))
  for (const entry of inferenceCandidates) {
    const slot = inferredSubjectSlot({ weeklyPattern: activeRevision?.weekly_pattern, subject: entry.subject, afterDate: today, occupied, blockedDates })
    if (slot) occupied.add(slot.slot)
    output.push({
      ...entry, id: `inferred:${entry.association_id || entry.lesson_key}`, occurrence_id: `inferred:${entry.association_id || entry.lesson_key}`,
      planned_date: slot?.planned_date || today, sort_order: slot?.sort_order || 0, item_type: 'lesson', origin: 'facilitator',
      placement_kind: slot ? 'inferred' : 'needs_placement', is_explicit_schedule: false, is_provisional: Boolean(slot),
      needs_placement: !slot, is_overdue_intent: false, original_placement_date: null,
    })
  }

  for (const item of forecastItems || []) {
    if (item?.lesson_key) continue
    const overdue = isoDate(item.planned_date) < today
    const capacity = standaloneForecastCapacity.get(item)
    output.push({
      ...item, occurrence_id: `syllabus:${item.id || item.lineage_id || `${isoDate(item.planned_date)}:${item.sort_order || 0}:${item.title}`}`,
      planned_date: capacity?.rendered_date || item.planned_date, sort_order: capacity?.slot?.index ?? Number(item.sort_order || 0),
      placement_kind: 'syllabus', readiness_state: 'saved', is_explicit_schedule: false, capacity_conflict: capacity?.capacity_conflict || null,
      is_provisional: false, needs_placement: Boolean(capacity?.needs_placement), is_overdue_intent: overdue, original_placement_date: overdue ? isoDate(item.planned_date) : null,
      requires_facilitator_carry: overdue,
      ...((item.item_type || 'lesson') === 'lesson' ? { assigned_instructional_teacher: 'sonoma' } : {}),
    })
  }
  const instructionalOutput = output.sort((left, right) => left.planned_date.localeCompare(right.planned_date)
    || Number(left.sort_order || 0) - Number(right.sort_order || 0)
    || String(left.occurrence_id || left.id || '').localeCompare(String(right.occurrence_id || right.id || '')))
  const slateSessionCountsByParent = new Map()
  const assignmentEvents = []
  for (const assignment of slateAssignments || []) {
    const parentOccurrenceId = clean(assignment?.syllabus_occurrence_id)
    const lessonKey = resolveKey(assignment?.lesson_key)
    if (!assignment?.id || !parentOccurrenceId || !lessonKey) continue
    const parents = instructionalOutput.filter((item) => (
      normalizeLessonKey(item?.lesson_key) === lessonKey
        && (clean(item?.occurrence_id) === parentOccurrenceId || clean(item?.source_occurrence_id) === parentOccurrenceId)
        && item?.historical_activity_only !== true
    ))
    if (parents.length !== 1) continue
    const parent = parents[0]
    const scheduledDate = isoDate(assignment?.scheduled_date)
    const hasAuthoritativeSchedule = validDate(scheduledDate)
    const renderedParentId = clean(parent.occurrence_id || parent.id)
    slateSessionCountsByParent.set(renderedParentId, (slateSessionCountsByParent.get(renderedParentId) || 0) + 1)
    assignmentEvents.push({
      id: `slate-assignment:${assignment.id}`,
      occurrence_id: `slate-assignment:${assignment.id}`,
      assignment_id: assignment.id,
      parent_occurrence_id: parentOccurrenceId,
      practice_occurrence_id: parentOccurrenceId,
      lesson_key: lessonKey,
      subject: parent.subject,
      title: `Daily Review: ${parent.title}`,
      description: 'Separately scheduled Daily Review for this lesson.',
      review_teacher: normalizeReviewTeacherSelection(assignment?.review_teacher),
      planned_date: hasAuthoritativeSchedule ? scheduledDate : parent.planned_date,
      sort_order: hasAuthoritativeSchedule ? SUPPLEMENTAL_SLATE_SORT_ORDER : Number(parent.sort_order || 0) + 0.5,
      run_purpose: slateRunPurpose(assignment?.run_purpose),
      legacy_schedule_fallback: !hasAuthoritativeSchedule,
      supplemental: true,
      item_type: 'slate_assignment',
      placement_kind: 'slate_assignment',
      readiness_state: parent.readiness_state,
      assigned_at: assignment.assigned_at || assignment.created_at || null,
      scheduled_at: assignment.assigned_at || assignment.created_at || null,
      is_explicit_schedule: false,
      is_provisional: false,
      needs_placement: false,
      capacity_conflict: null,
    })
  }
  const ordered = [...instructionalOutput.map((item) => ({
    ...item,
    has_slate_sessions: slateSessionCountsByParent.has(clean(item.occurrence_id || item.id)),
    slate_session_count: slateSessionCountsByParent.get(clean(item.occurrence_id || item.id)) || 0,
  })), ...assignmentEvents].sort((left, right) => left.planned_date.localeCompare(right.planned_date)
    || Number(left.sort_order || 0) - Number(right.sort_order || 0)
    || String(left.occurrence_id || left.id || '').localeCompare(String(right.occurrence_id || right.id || '')))
  const canonical = annotateSyllabusItemsWithSlateEvidence(ordered, slateEvidenceReports, slateReviewReports)
  const historicalSlateByOccurrence = new Map()
  const standaloneHistoricalSlate = []
  for (const record of legacyActivities || []) {
    if (record?.activity_type !== 'slate_drill_completion') continue
    const occurrenceId = clean(record.syllabus_occurrence_id)
    const lessonKey = resolveKey(record.lesson_key)
    if (!occurrenceId || !lessonKey) continue
    const serverVerified = clean(record.provenance) === SERVER_VERIFIED_LEGACY_PROVENANCE
    const evidenceDate = actualDate(record.occurred_at)
    const canonicalActualMatches = canonical.filter((item) => (
      item?.placement_kind === 'actual'
        && item?.historical_record !== true
        && normalizeLessonKey(item?.lesson_key) === lessonKey
        && (!serverVerified && clean(item?.source_occurrence_id) === occurrenceId)
    ))
    const nonActualMatches = canonical.filter((item) => (
      item?.placement_kind !== 'actual'
        && item?.historical_record !== true
        && normalizeLessonKey(item?.lesson_key) === lessonKey
        && clean(item?.occurrence_id) === occurrenceId
    ))
    let match = null
    if (serverVerified) {
      const instructionalRepresentations = canonical.filter((item) => (
        normalizeLessonKey(item?.lesson_key) === lessonKey
          && ((item?.placement_kind === 'actual' && item?.historical_record !== true)
            || (item?.placement_kind === 'historical' && item?.actual_instructional_teacher))
      ))
      const sameDate = instructionalRepresentations.filter((item) => item?.planned_date === evidenceDate)
      if (sameDate.length === 1) match = sameDate[0]
      else if (sameDate.length > 1) {
        const completed = sameDate.filter((item) => item?.actual_kind === 'completed')
        if (completed.length === 1) match = completed[0]
      } else if (instructionalRepresentations.length === 1) match = instructionalRepresentations[0]
    } else {
      const matches = [...canonicalActualMatches, ...nonActualMatches]
      if (matches.length === 1) match = matches[0]
    }
    const details = metadata.get(lessonKey) || defaultMetadata(lessonKey)
    const annotation = {
      kind: 'slate_drill_history',
      label: 'Mr. Slate drill completed · historical record',
      provenance: clean(record.provenance),
      historical_activity_id: clean(record.id) || null,
      occurred_at: record.occurred_at || null,
      planned_date: evidenceDate || null,
      lesson_key: lessonKey,
      title: clean(details.title) || 'Lesson',
      subject: clean(details.subject) || 'General',
    }
    if (match) {
      const identity = clean(match.occurrence_id || match.id)
      historicalSlateByOccurrence.set(identity, [...(historicalSlateByOccurrence.get(identity) || []), annotation])
      continue
    }
    if (!serverVerified || !record?.occurred_at) continue
    standaloneHistoricalSlate.push({
      ...details,
      id: `historical:${clean(record.id) || clean(record.source_identity)}`,
      occurrence_id: `historical:${clean(record.id) || clean(record.source_identity)}`,
      lesson_key: lessonKey,
      planned_date: evidenceDate,
      sort_order: 0,
      item_type: 'lesson',
      placement_kind: 'historical',
      actual_kind: null,
      actual_at: record.occurred_at,
      source_occurrence_id: occurrenceId,
      assigned_instructional_teacher: null,
      actual_instructional_teacher: null,
      historical_record: true,
      historical_activity_only: true,
      historical_provenance: clean(record.provenance),
      is_explicit_schedule: false,
      is_provisional: false,
      needs_placement: false,
      capacity_conflict: null,
      slate_annotations: [],
      historical_activity_annotations: [annotation],
    })
  }
  const currentSlateHistory = (slateCompletions || []).map((row) => {
    const lessonKey = resolveKey(row?.lesson_key) || normalizeLessonKey(row?.lesson_key)
    const supplied = metadata.get(lessonKey) || defaultMetadata(lessonKey, row)
    const completedAt = new Date(row?.completed_at || '')
    const plannedDate = Number.isNaN(completedAt.getTime()) ? '' : calendarDateInTimeZone(completedAt, timeZone)
    if (!lessonKey || !plannedDate || !row?.completed_at) return null
    const identity = clean(row?.id || row?.source_identity)
    if (!identity) return null
    return {
      id: 'slate-completion:' + identity,
      occurrence_id: 'slate-completion:' + identity,
      item_type: 'slate_history',
      lesson_key: lessonKey,
      planned_date: plannedDate,
      sort_order: SUPPLEMENTAL_SLATE_SORT_ORDER,
      title: clean(row?.lesson_title) || clean(supplied.title) || 'Lesson',
      subject: clean(row?.subject) || clean(supplied.subject) || 'General',
      occurred_at: row.completed_at,
      started_at: row.started_at || null,
      run_purpose: slateRunPurpose(row?.run_purpose),
      review_teacher: normalizeReviewTeacher(row?.review_teacher),
      slate_completion_id: clean(row?.id) || null,
      syllabus_occurrence_id: clean(row?.syllabus_occurrence_id) || null,
      source: clean(row?.source) || 'slate_session_v1',
    }
  }).filter(Boolean)

  return visibleLessonTimeline([...canonical.map((item) => ({
    ...item,
    historical_activity_annotations: historicalSlateByOccurrence.get(clean(item.occurrence_id || item.id)) || [],
  })), ...standaloneHistoricalSlate, ...currentSlateHistory], removedOccurrences).sort((left, right) => left.planned_date.localeCompare(right.planned_date)
    || Number(left.sort_order || 0) - Number(right.sort_order || 0)
    || String(left.occurrence_id || left.id || '').localeCompare(String(right.occurrence_id || right.id || '')))
}
