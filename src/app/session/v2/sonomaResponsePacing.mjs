// Match Mrs. Webb's default two-minute spacing for every reminder and escalation.
export const SONOMA_RESPONSE_PACING_INTERVAL_SECONDS = 120
export const SONOMA_PAPER_WRITING_DEFAULT_MINUTES = 2
export const SONOMA_PAPER_WRITING_PROMPT = "Now write your answer on your paper. Press Next when you're finished."

export function normalizeSonomaPaperWritingMinutes(value) {
  if (value === null || value === undefined || value === '') return SONOMA_PAPER_WRITING_DEFAULT_MINUTES
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.min(30, Math.round(parsed))) : SONOMA_PAPER_WRITING_DEFAULT_MINUTES
}
export const SONOMA_RESPONSE_PACING_THRESHOLDS_SECONDS = Object.freeze([120, 240, 360, 480, 600])

export const SONOMA_RESPONSE_PACING_REMINDERS = Object.freeze({
  standard: Object.freeze({
    1: "Look back at the question or the last thing I asked. Start with that.",
    2: "If you're stuck, tell me the part you understand or the part you need help with.",
    3: "Focus on the next small part of your work. We can work through the rest together.",
    4: "Please take the next step or tell me where you're stuck. If we can't continue, I'll ask your facilitator to check in.",
  }),
  paperWriting: Object.freeze({
    1: "Keep writing on your paper. Press Next when you're finished.",
    2: "If you're still writing, that's okay. Press Next as soon as you're done.",
    3: "We need to keep moving with the lesson. Please finish writing and press Next.",
    4: "Please finish your writing and press Next. Otherwise I'll need to let your facilitator know.",
  }),
  test: Object.freeze({
    1: "Look back at the question. Give your answer when you're ready.",
    2: "Take the time you need to think, but make sure you give your answer when you're ready.",
    3: "Return to the question you're working on. Finish your answer before moving on.",
    4: "We need to get back to the test. If we don't continue, I'll have to let your facilitator know.",
  }),
})

// When dependent play is enabled, deadline warnings replace response reminders
// during the final ten minutes. The last warning is at one minute remaining.
export const SONOMA_PLAY_DEADLINE_WARNINGS = Object.freeze([
  { remainingSeconds: 600, text: "There are ten minutes or less to finish this work. Keep going so there is time for your next play break." },
  { remainingSeconds: 420, text: "About seven minutes or less remain. I'm getting a little concerned about our time. Stay focused so we can keep your next play break." },
  { remainingSeconds: 300, text: "Five minutes or less left. We need to make progress now to finish in time for the next play break." },
  { remainingSeconds: 180, text: "Less than three minutes remain. I'm concerned we may run out of time for the next play break. Let's keep working." },
  { remainingSeconds: 60, text: "About one minute or less left. We must finish this work on time to keep the next play break. Please focus on finishing." },
])

export function sonomaPlayDeadlineStage(remainingSeconds, limitSeconds) {
  const remaining = Number(remainingSeconds)
  const limit = Number(limitSeconds)
  if (!Number.isFinite(remaining) || !Number.isFinite(limit) || limit <= 0 || remaining <= 0 || remaining > 600) return 0
  // Short phases begin at their current warning stage, not an impossible ten-minute mark.
  const index = SONOMA_PLAY_DEADLINE_WARNINGS.findLastIndex(warning => remaining <= warning.remainingSeconds)
  return index < 0 ? 0 : index + 1
}

export function sonomaPlayDeadlineMessage(stage) {
  return SONOMA_PLAY_DEADLINE_WARNINGS[Number(stage) - 1]?.text || ''
}

export function sonomaPlayDependentReminder(stage, phase, turnKind) {
  if (stage === 4) return turnKind === 'paper-writing'
    ? "Keep writing and press Next when you're finished. If we don't keep working, there won't be enough time for the next play break."
    : "We need to keep working. If we don't, there won't be enough time for the next play break."
  return sonomaReminderForStage(stage, phase, turnKind)
}

export const SONOMA_PLAY_BREAK_LOST_MESSAGE = "The play break after this phase won't be available. Keep working so there's time for the other play breaks."

export const SONOMA_RESPONSE_ACTIVITY_SNOOZE_MS = 60000

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

export function createSonomaResponseTurn({
  phase,
  questionIndex = null,
  itemId = null,
  turnKind = 'question',
  turnId,
  nowMs = Date.now(),
} = {}) {
  const normalizedPhase = String(phase || '').trim().toLowerCase()
  const id = String(turnId || '').trim() || `sonoma-turn-${nowMs}`
  return {
    id,
    phase: normalizedPhase,
    questionIndex: Number.isFinite(Number(questionIndex)) ? Number(questionIndex) : null,
    itemId: itemId == null ? null : String(itemId),
    turnKind: String(turnKind || 'question'),
    startedAt: new Date(nowMs).toISOString(),
    pausedMs: 0,
    pauseStartedAt: null,
    reminderStage: 0,
    escalated: false,
    notificationDelivered: false,
    notificationDeliveredAt: null,
    lastReminderAt: null,
    lastActivityAt: null,
  }
}

export function pauseSonomaResponseTurn(turn, nowMs = Date.now()) {
  if (!turn || turn.pauseStartedAt) return turn
  return { ...turn, pauseStartedAt: new Date(nowMs).toISOString() }
}

export function resumeSonomaResponseTurn(turn, nowMs = Date.now()) {
  if (!turn?.pauseStartedAt) return turn
  const pausedAt = toMillis(turn.pauseStartedAt)
  const pauseDelta = pausedAt == null ? 0 : Math.max(0, nowMs - pausedAt)
  return {
    ...turn,
    pausedMs: Math.max(0, Number(turn.pausedMs || 0)) + pauseDelta,
    pauseStartedAt: null,
  }
}

export function sonomaResponseElapsedSeconds(turn, nowMs = Date.now()) {
  const startedAt = toMillis(turn?.startedAt)
  if (startedAt == null) return 0
  const pausedAt = toMillis(turn?.pauseStartedAt)
  const currentPause = pausedAt == null ? 0 : Math.max(0, nowMs - pausedAt)
  const elapsedMs = nowMs - startedAt - Math.max(0, Number(turn?.pausedMs || 0)) - currentPause
  return Math.max(0, Math.floor(elapsedMs / 1000))
}

export function sonomaReminderStageForElapsed(elapsedSeconds, intervalMinutes = 2, graceMinutes = 0) {
  const elapsed = Math.max(0, Number(elapsedSeconds || 0) - normalizeGraceSeconds(graceMinutes))
  const minutes = Math.max(1, Math.min(30, Number(intervalMinutes) || 2))
  const intervalSeconds = minutes * 60
  return Math.min(5, Math.max(0, Math.floor(elapsed / intervalSeconds)))
}

function normalizeGraceSeconds(graceMinutes) {
  const minutes = Number(graceMinutes)
  return Number.isFinite(minutes) ? Math.max(0, Math.min(30, minutes)) * 60 : 0
}

export function sonomaReminderForStage(stage, phase, turnKind = 'question') {
  if (!Number.isFinite(Number(stage)) || stage < 1 || stage > 4) return ''
  const group = turnKind === 'paper-writing'
    ? SONOMA_RESPONSE_PACING_REMINDERS.paperWriting
    : (String(phase || '').toLowerCase() === 'test'
      ? SONOMA_RESPONSE_PACING_REMINDERS.test
      : SONOMA_RESPONSE_PACING_REMINDERS.standard)
  return group[Number(stage)] || ''
}

export function isSameSonomaTurnScope(turn, candidate = {}) {
  if (!turn) return false
  const phase = String(candidate.phase || '').trim().toLowerCase()
  const candidateIndex = Number.isFinite(Number(candidate.questionIndex)) ? Number(candidate.questionIndex) : null
  const turnIndex = Number.isFinite(Number(turn.questionIndex)) ? Number(turn.questionIndex) : null
  if (String(turn.phase || '').trim().toLowerCase() !== phase) return false
  if (phase === 'discussion') return true
  // A question's answer turn and the following paper-writing turn are distinct,
  // even though they refer to the same question index.
  const paperWriting = (kind) => String(kind || '') === 'paper-writing'
  return candidateIndex === turnIndex && paperWriting(turn.turnKind) === paperWriting(candidate.turnKind)
}

export function markSonomaLearnerActivity(turn, nowMs = Date.now()) {
  if (!turn) return turn
  return { ...turn, lastActivityAt: new Date(nowMs).toISOString() }
}

export function isSonomaActivitySnoozed(turn, nowMs = Date.now(), snoozeMs = SONOMA_RESPONSE_ACTIVITY_SNOOZE_MS) {
  const activityAt = toMillis(turn?.lastActivityAt)
  if (activityAt == null) return false
  return Math.max(0, nowMs - activityAt) < Math.max(0, Number(snoozeMs || 0))
}
export function newSonomaTurnId(nowMs = Date.now()) {
  try {
    if (globalThis?.crypto?.randomUUID) return globalThis.crypto.randomUUID()
    if (globalThis?.crypto?.getRandomValues) {
      const bytes = new Uint8Array(16)
      globalThis.crypto.getRandomValues(bytes)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  } catch {}
  const seed = Math.max(0, Number(nowMs || Date.now())).toString(16).padStart(12, '0').slice(-12)
  return `00000000-0000-4000-8000-${seed}`
}