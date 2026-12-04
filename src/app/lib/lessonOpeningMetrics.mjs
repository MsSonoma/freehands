export const OPENING_METRICS_EVENT = 'lesson-opening-perf-v1'
export const OPENING_METRICS_END = Date.parse('2026-12-11T00:00:00Z')
const kinds = { sonoma: ['baseline', 'discussion', 'scripted'], slate: ['liftoff', 'scripted'], webb: ['greeting', 'scripted'] }
const fields = ['setupMs', 'planningMs', 'responseMs', 'synthesisMs', 'clipFetchMs', 'audioReadyWaitMs', 'playbackStartMs', 'totalMs']
const outcomes = new Set(['spoken', 'no_audio'])
const starts = new Set(['syllabus', 'direct'])
const maximum = 180000
const step = 50

export function normalizeOpeningMetrics(value) {
  if (!value || typeof value.teacher !== 'string' || !Object.hasOwn(kinds, value.teacher) || !kinds[value.teacher].includes(value.kind) ||
      !outcomes.has(value.outcome) || !starts.has(value.start) || typeof value.totalMs !== 'number') return null
  if (Object.keys(value).some(key => !['teacher', 'kind', 'outcome', 'start', ...fields].includes(key))) return null
  const result = { teacher: value.teacher, kind: value.kind, outcome: value.outcome, start: value.start }
  for (const field of fields) {
    if (value[field] === undefined) continue
    const ms = value[field]
    if (!Number.isFinite(ms) || ms < 0 || ms > maximum || ms > value.totalMs) return null
    result[field] = Math.round(ms / step) * step
  }
  return result
}

// Deliberately independent of React and lesson/user data. Timed spans may
// overlap (Sonoma requests the objective plan and overview together).
export function createOpeningClock({ teacher, start, startedAt, time, report }) {
  let kind = null, done = false, firstWork, endTts, playAt
  const durations = {}
  const stamp = value => Math.max(0, value - startedAt)
  return {
    fork() { return createOpeningClock({ teacher, start, startedAt, time, report }) },
    setKind(next) { if (!done && kinds[teacher]?.includes(next)) kind = next },
    async span(field, run) {
      if (done || !['planningMs', 'responseMs', 'synthesisMs', 'clipFetchMs'].includes(field)) return run()
      const begun = time()
      firstWork ??= begun
      try { return await run() } finally {
        const end = time()
        durations[field] = end - begun
        if (field === 'synthesisMs' || field === 'clipFetchMs') endTts = end
      }
    },
    playRequested() { if (!done) playAt ??= time() },
    finish(outcome) {
      if (done || !kind) return
      done = true
      const ended = time()
      const sample = normalizeOpeningMetrics({ teacher, kind, start, outcome, ...durations,
        setupMs: stamp(firstWork ?? playAt ?? ended),
        ...(playAt === undefined ? {} : { playbackStartMs: ended - playAt }),
        ...(endTts === undefined || playAt === undefined ? {} : { audioReadyWaitMs: Math.max(0, playAt - endTts) }),
        totalMs: stamp(ended),
      })
      if (sample) try { report(sample) } catch {}
    },
    cancel() { done = true },
  }
}
