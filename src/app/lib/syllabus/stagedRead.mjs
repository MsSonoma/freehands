import { startOfSyllabusWeek } from './timeline.mjs'

export function needsSyllabusHistory({ view, weekStart, today } = {}) {
  if (view === 'month') return true
  const selected = startOfSyllabusWeek(weekStart)
  const current = startOfSyllabusWeek(today)
  return Boolean(selected && current && selected < current)
}

// Allow the base document to paint before the optional/enrichment request.
export function afterSyllabusPaint() {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0)
      return
    }
    const fallback = setTimeout(resolve, 100)
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      clearTimeout(fallback)
      resolve()
    }))
  })
}

export async function readSyllabusInStages({
  read, onBase, onDetails, wantsHistory = () => false, isCurrent = () => true,
  afterPaint = afterSyllabusPaint, role = "view",
}) {
  const started = globalThis.performance?.now?.()
  const base = await read('base')
  if (!isCurrent()) return
  onBase(base)
  if (!base?.has_active_syllabus) return
  await afterPaint()
  if (!isCurrent()) return
  if (Number.isFinite(started) && typeof globalThis.performance?.measure === 'function') {
    try {
      const name = `sonoma:syllabus:${role}:first-week`
      globalThis.performance.clearMeasures?.(name)
      globalThis.performance.measure(name, { start: started, end: globalThis.performance.now() })
    } catch {}
  }
  const detailView = wantsHistory(base.resolved_today) ? 'full' : 'current-details'
  const details = await read(detailView)
  if (isCurrent()) onDetails(details, detailView)
}
