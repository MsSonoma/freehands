import { addSyllabusDays, dateOnly, startOfSyllabusWeek } from './timeline.mjs'

export function instructionalForecastWindow(today, targetWeekStart = '') {
  const currentDate = dateOnly(today)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) return { start: '', end: '' }
  const start = startOfSyllabusWeek(targetWeekStart || currentDate)
  if (!start) return { start: '', end: '' }
  return { start, end: addSyllabusDays(start, 6) }
}

// A user preference only, never a source of authorization.
export const AUTOMATIC_FORECAST_KEY = 'syllabus_automatic_forecast'

export function automaticForecastEnabled(metadata) {
  return metadata?.[AUTOMATIC_FORECAST_KEY] !== false
}

export function instructionalForecastMode(today, targetWeekStart, { automaticEnabled = true } = {}) {
  const currentWeek = startOfSyllabusWeek(today)
  const targetWeek = startOfSyllabusWeek(targetWeekStart)
  if (!currentWeek || !targetWeek) return 'none'
  if (targetWeek < currentWeek) return 'past'
  if (automaticEnabled && targetWeek <= addSyllabusDays(currentWeek, 7)) return 'automatic'
  return 'manual'
}