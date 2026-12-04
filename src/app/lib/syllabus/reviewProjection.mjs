import { dateOnly } from './timeline.mjs'

const DAY_MS = 86400000
const WEEKDAYS = Object.freeze(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'])

function clean(value) { return String(value || '').trim() }

function dateInTimeZone(value, timeZone = 'UTC') {
  const parsed = new Date(value || '')
  if (Number.isNaN(parsed.getTime())) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(parsed)
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
    return `${values.year}-${values.month}-${values.day}`
  } catch {
    return parsed.toISOString().slice(0, 10)
  }
}

function utcDate(value) {
  const day = dateOnly(value)
  const parsed = new Date(`${day}T12:00:00.000Z`)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function addDays(value, days) {
  const parsed = utcDate(value)
  if (!parsed) return ''
  return new Date(parsed.getTime() + (days * DAY_MS)).toISOString().slice(0, 10)
}

function weekdayIndex(value) {
  const parsed = utcDate(value)
  return parsed ? parsed.getUTCDay() : -1
}

function nextReviewDate(value, reviewDay) {
  const current = weekdayIndex(value)
  const target = WEEKDAYS.indexOf(clean(reviewDay).toLowerCase())
  if (current < 0 || target < 0) return ''
  let delta = (target - current + 7) % 7
  if (delta === 0) delta = 7
  return addDays(value, delta)
}

// An instructional occurrence keeps its source-cycle identity when a Day Off
// moves it. Reviews can then travel with that occurrence without merging into
// a different day's review or changing historical evidence keys.
function sourceInstructionDate(item = {}) {
  const recordedMoves = item?.metadata?.day_off_moves
  const original = Array.isArray(recordedMoves) && recordedMoves.length
    ? dateOnly(recordedMoves[0]?.source_date)
    : ''
  return original || dateOnly(item?.day_off_move_source_date) || dateOnly(item?.planned_date)
}

export function resolveOneTimeReviewDate(sourceDate, dayOffMoves = []) {
  let date = dateOnly(sourceDate)
  const seen = new Set()
  const moves = new Map((dayOffMoves || [])
    .map((move) => [dateOnly(move?.source_date || move?.date), dateOnly(move?.destination_date || move?.move_to_date)])
    .filter(([source, destination]) => source && destination && source !== destination))
  while (moves.has(date) && !seen.has(date)) {
    seen.add(date)
    const next = moves.get(date)
    if (seen.has(next)) break
    date = next
  }
  return date
}

function lessonIdentity(item = {}) {
  return clean(
    item.source_occurrence_id
      || item.occurrence_id
      || item.lineage_id
      || item.id
      || `${item.lesson_key || ''}:${item.planned_date || ''}:${item.sort_order || 0}`,
  )
}

function isInstructionalLesson(item = {}) {
  if ((item.item_type || 'lesson') !== 'lesson') return false
  if (!clean(item.lesson_key)) return false
  if (item.historical_record === true) return false
  return Boolean(dateOnly(item.planned_date))
}

function isCompleted(item = {}) {
  if (item.actual_kind === 'concluded' || item.readiness_state === 'concluded') return false
  return item.readiness_state === 'completed' || item.actual_kind === 'completed'
}

function isSettled(item = {}) {
  return isCompleted(item) || item.actual_kind === 'concluded'
}

function dedupeLessons(items = []) {
  const chosen = new Map()
  for (const item of items || []) {
    if (!isInstructionalLesson(item)) continue
    const id = lessonIdentity(item)
    if (!id) continue
    const current = chosen.get(id)
    if (!current
      || (isCompleted(item) && !isCompleted(current))
      || (isSettled(item) && !isSettled(current))) chosen.set(id, item)
  }
  return [...chosen.values()]
}

function lessonProgress(item = {}) {
  return {
    id: lessonIdentity(item),
    lesson_key: clean(item.lesson_key),
    title: clean(item.title) || 'Lesson',
    subject: clean(item.subject) || 'General',
    completed: isCompleted(item),
    concluded: item.actual_kind === 'concluded',
    settled: isSettled(item),
  }
}

function reviewSubject(lessons = []) {
  const subjects = [...new Set((lessons || []).map((lesson) => clean(lesson?.subject)).filter(Boolean))]
  return subjects.length ? subjects.join(' · ') : 'Review'
}

export function buildDailyReviewCycles({
  timelineItems = [],
  enabled = false,
  today = '',
  timeZone = 'UTC',
  dayOffMoves = [],
} = {}) {
  if (!enabled) return []
  const grouped = new Map()
  for (const lesson of dedupeLessons(timelineItems)) {
    const sourceDate = sourceInstructionDate(lesson)
    if (!sourceDate) continue
    if (!grouped.has(sourceDate)) grouped.set(sourceDate, [])
    grouped.get(sourceDate).push(lesson)
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([sourceReviewDate, lessons]) => {
      const movedDate = lessons.map((lesson) => dateOnly(lesson.planned_date))
        .find((date) => date && date !== sourceReviewDate)
      const reviewDate = resolveOneTimeReviewDate(sourceReviewDate, dayOffMoves)
      const destination = reviewDate === sourceReviewDate ? (movedDate || reviewDate) : reviewDate
      const progress = lessons.map(lessonProgress)
      const completedCount = progress.filter((entry) => entry.completed).length
      const concludedCount = progress.filter((entry) => entry.concluded).length
      const settledCount = progress.filter((entry) => entry.settled).length
      return {
        review_type: 'daily_review',
        cycleKey: `${timeZone}:${sourceReviewDate}`,
        reviewDate: destination,
        sourceReviewDate,
        timeZone,
        lessonKeys: [...new Set(progress.filter(entry => entry.completed).map((entry) => entry.lesson_key).filter(Boolean))],
        lessons: progress,
        lessonCount: progress.length,
        completedCount,
        concludedCount,
        settledCount,
        ready: progress.length > 0 && settledCount === progress.length && (!today || destination === dateOnly(today)),
      }
    })
}

export function buildWeeklyReviewCycles({
  timelineItems = [],
  enabled = false,
  reviewDay = 'friday',
  today = '',
  timeZone = 'UTC',
  dayOffMoves = [],
} = {}) {
  if (!enabled) return []
  const grouped = new Map()
  for (const lesson of dedupeLessons(timelineItems)) {
    const plannedDate = sourceInstructionDate(lesson)
    const reviewDate = nextReviewDate(plannedDate, reviewDay)
    if (!reviewDate) continue
    if (!grouped.has(reviewDate)) grouped.set(reviewDate, [])
    grouped.get(reviewDate).push(lesson)
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([sourceReviewDate, lessons]) => {
      const reviewDate = resolveOneTimeReviewDate(sourceReviewDate, dayOffMoves)
      const progress = lessons.map(lessonProgress)
      const completedCount = progress.filter((entry) => entry.completed).length
      const concludedCount = progress.filter((entry) => entry.concluded).length
      const settledCount = progress.filter((entry) => entry.settled).length
      return {
        review_type: 'weekly_review',
        cycleKey: `${timeZone}:${sourceReviewDate}`,
        reviewDate,
        sourceReviewDate,
        timeZone,
        windowStartDate: addDays(sourceReviewDate, -7),
        windowEndDate: sourceReviewDate,
        lessonKeys: [...new Set(progress.filter(entry => entry.completed).map((entry) => entry.lesson_key).filter(Boolean))],
        lessons: progress,
        lessonCount: progress.length,
        completedCount,
        concludedCount,
        settledCount,
        ready: progress.length > 0 && settledCount === progress.length && (!today || reviewDate <= dateOnly(today)),
      }
    })
}

export function buildSyllabusReviewProjection({
  timelineItems = [],
  settings = {},
  today = '',
  timeZone = 'UTC',
  availability = null,
  dayOffMoves = [],
} = {}) {
  const daily = buildDailyReviewCycles({
    timelineItems,
    enabled: settings.daily_followups_enabled === true,
    today,
    timeZone,
    dayOffMoves,
  })
  const weekly = buildWeeklyReviewCycles({
    timelineItems,
    enabled: settings.weekly_reviews_enabled === true,
    reviewDay: settings.weekly_review_day || 'friday',
    today,
    timeZone,
    dayOffMoves,
  })
  const cards = Array.isArray(availability?.cards) ? availability.cards : []
  const completedCycles = Array.isArray(availability?.completed_cycles) ? availability.completed_cycles : []
  const teacherPreferences = Array.isArray(availability?.review_teacher_preferences) ? availability.review_teacher_preferences : []
  const cardByCycle = new Map(cards.map((card) => [`${card.review_type}:${card.cycle_key}`, card]))
  const completedByCycle = new Map(completedCycles.map((run) => [`${run.review_type}:${run.cycle_key}`, run]))
  const teacherPreferenceByCycle = new Map(teacherPreferences.map((preference) => [`${preference.review_type}:${preference.cycle_key}`, preference]))

  const items = [...daily, ...weekly].map((cycle) => {
    const key = `${cycle.review_type}:${cycle.cycleKey}`
    const card = cardByCycle.get(key) || null
    const completedRun = completedByCycle.get(key) || null
    const teacherPreference = teacherPreferenceByCycle.get(key) || null
    const completed = Boolean(completedRun)
    if (today && cycle.reviewDate < dateOnly(today) && !card && !completed) return null
    const status = completed
      ? 'completed'
      : card?.resume
        ? 'in_progress'
        : card
          ? 'available'
          : cycle.ready
            ? (cycle.lessonKeys.length ? 'waiting_review_material' : 'no_eligible_review_material')
            : 'pending_lessons'
    const label = cycle.review_type === 'daily_review' ? 'Daily Review' : 'Weekly Review'
    return {
      id: `review:${key}`,
      occurrence_id: `review:${key}`,
      item_type: 'review',
      review_type: cycle.review_type,
      cycle_key: cycle.cycleKey,
      ...(cycle.sourceReviewDate !== cycle.reviewDate ? { review_source_date: cycle.sourceReviewDate } : {}),
      planned_date: completedRun?.completed_at ? (dateInTimeZone(completedRun.completed_at, cycle.timeZone || timeZone) || cycle.reviewDate) : cycle.reviewDate,
      sort_order: 1000000,
      subject: reviewSubject(cycle.lessons),
      title: label,
      description: cycle.review_type === 'daily_review'
        ? 'Review the learning completed on this day.'
        : 'Review recent learning from this weekly cycle.',
      placement_kind: 'review',
      readiness_state: completed ? 'completed' : status,
      review_status: status,
      review_ready: Boolean(card) && !completed,
      review_card_id: card?.id || null,
      review_run_id: card?.run_id || null,
      review_teacher: completedRun?.instructional_teacher || card?.instructional_teacher || teacherPreference?.instructional_teacher || null,
      review_question_count: card?.item_count ?? completedRun?.item_count ?? null,
      review_remaining_count: card?.remaining_count ?? null,
      review_progress: {
        completed_count: cycle.completedCount,
        concluded_count: cycle.concludedCount,
        settled_count: cycle.settledCount,
        total_count: cycle.lessonCount,
        lessons: cycle.lessons,
      },
      completed_at: completedRun?.completed_at || null,
    }
  }).filter(Boolean)

  return {
    dailyReviewCycles: daily,
    weeklyReviewCycles: weekly,
    items,
  }
}
