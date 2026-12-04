'use client'

import { getSupabaseClient, hasSupabaseEnv } from '../supabaseClient.js'
import { startLessonSession } from '../sessionTracking.js'

// The browser identity is stable for one restart occurrence, not for every
// lesson with the same file name. Never rotate again when that attempt resumes.
export function prepareProtectedBrowserSessionForOccurrence({ learnerId, lessonKey, occurrenceId, resumeExisting = false, startedAt = null, existingBrowserSessionId = null } = {}) {
  if (typeof window === 'undefined' || !String(occurrenceId || '').startsWith('restart:') || !learnerId || !lessonKey) return null
  const scope = `${learnerId}:${lessonKey}:${occurrenceId}`
  const key = `protected_restart_browser:${scope}`
  const startedKey = `protected_restart_started_at:${scope}`
  let value = null
  try { value = localStorage.getItem(key) } catch {}
  if (!value) {
    if (resumeExisting && startedAt) {
      value = /^[0-9a-f-]{36}$/i.test(String(existingBrowserSessionId || '')) ? String(existingBrowserSessionId) : null
      if (!value) try { value = localStorage.getItem('lesson_session_id') } catch {}
    }
    if (!value) value = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : null
    if (value) try { localStorage.setItem(key, value) } catch {}
  }
  if (startedAt) try { localStorage.setItem(startedKey, String(startedAt)) } catch {}
  if (value) {
    try { localStorage.setItem('lesson_session_id', value) } catch {}
    try { sessionStorage.setItem('lesson_session_id', value) } catch {}
  }
  return value
}

function restartScopeFromLocation() {
  if (typeof window === 'undefined' || !window.location?.pathname?.startsWith('/session')) return null
  const query = new URLSearchParams(window.location.search || '')
  const occurrenceId = query.get('occurrenceId')
  if (!String(occurrenceId || '').startsWith('restart:')) return null
  const learnerId = query.get('learnerId')
  const lessonKey = query.get('lessonKey') || (query.get('subject') && query.get('lesson')
    ? `${query.get('subject')}/${query.get('lesson')}` : '')
  if (!learnerId || !lessonKey) return null
  const canonicalKey = lessonKey.endsWith('.json') ? lessonKey : `${lessonKey}.json`
  return { learnerId, lessonKey: canonicalKey, occurrenceId }
}
export function getProtectedBrowserSessionId() {
  if (typeof window === 'undefined') return null
  const restartScope = restartScopeFromLocation()
  if (restartScope) {
    const attemptId = prepareProtectedBrowserSessionForOccurrence(restartScope)
    if (attemptId) return attemptId
  }
  const key = 'lesson_session_id'
  let value = null
  try { value = localStorage.getItem(key) } catch {}
  if (!value) {
    try { value = sessionStorage.getItem(key) } catch {}
  }
  if (!value) {
    value = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : null
  }
  if (value) {
    try { localStorage.setItem(key, value) } catch {}
    try { sessionStorage.setItem(key, value) } catch {}
  }
  return value
}

// A deliberate facilitator restart must not pick up the former attempt snapshot.
export function beginFreshProtectedAttempt() {
  if (typeof window === 'undefined') return null
  const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : null
  if (!id) throw new Error('A fresh lesson session could not be prepared on this device.')
  try { localStorage.setItem('lesson_session_id', id) } catch {}
  try { sessionStorage.setItem('lesson_session_id', id) } catch {}
  return id
}
async function accessToken() {
  if (!hasSupabaseEnv()) throw new Error('Secure lesson authorization is unavailable.')
  const { data } = await getSupabaseClient().auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Sign in is required to authorize this Syllabus lesson.')
  return token
}

export async function loadOwnedInstructionalLesson({ learnerId, lessonKey, signal }, deps = {}) {
  const token = await (deps.accessToken || accessToken)()
  const params = new URLSearchParams({ learnerId, lessonKey })
  const response = await (deps.fetch || fetch)('/api/learner/instructional-lesson?' + params, {
    cache: 'no-store', signal, headers: { Authorization: 'Bearer ' + token },
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.lesson?.lessonKey !== lessonKey) {
    throw new Error(result?.error || 'This lesson could not be loaded.')
  }
  return result.lesson
}

export async function authorizeProtectedOccurrence({ learnerId, lessonKey, occurrenceId = '', instructionalTeacher, activityKind, requestPin }, deps = {}) {
  if (!learnerId || !lessonKey) throw new Error('A learner and lesson are required.')
  const token = await (deps.accessToken || accessToken)()
  const fetchImpl = deps.fetch || fetch
  const request = async (exceptionPin) => {
    const response = await fetchImpl('/api/syllabus/execution', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ learnerId, lessonKey, occurrenceId: String(occurrenceId || '').trim(), ...(instructionalTeacher ? { instructionalTeacher } : {}), ...(activityKind ? { activityKind } : {}), ...(exceptionPin ? { exceptionPin } : {}) }),
    })
    return { response, result: await response.json().catch(() => ({})) }
  }
  let authorization = await request()
  if (authorization.response.status === 409 && authorization.result?.code === 'SYLLABUS_EXECUTION_PIN_REQUIRED') {
    const pin = await requestPin?.({ message: authorization.result.error })
    if (!pin) throw new Error('This Syllabus occurrence was not authorized.')
    authorization = await request(pin)
  }
  const canonicalOccurrenceId = String(authorization.result?.occurrenceId || '').trim()
  if (!authorization.response.ok || !authorization.result?.ok || !canonicalOccurrenceId) {
    throw new Error(authorization.result?.error || 'This Syllabus occurrence is not authorized.')
  }
  if (instructionalTeacher && authorization.result?.instructionalTeacher !== instructionalTeacher) {
    throw new Error('This lesson is assigned to a different instructional teacher.')
  }
  return { ...authorization.result, occurrenceId: canonicalOccurrenceId }
}

export async function authorizeProtectedTakeover({ learnerId, lessonKey, occurrenceId, instructionalTeacher, expectedConflictingSessionId, takeoverPin }, deps = {}) {
  if (!learnerId || !lessonKey || !occurrenceId || !instructionalTeacher || !expectedConflictingSessionId || !takeoverPin) {
    throw new Error('Takeover authorization requires the learner, lesson, occurrence, conflict, and Facilitator PIN.')
  }
  const token = await (deps.accessToken || accessToken)()
  const fetchImpl = deps.fetch || fetch
  const response = await fetchImpl('/api/syllabus/execution/takeover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ learnerId, lessonKey, occurrenceId, instructionalTeacher, expectedConflictingSessionId, takeoverPin }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || !result?.ok) throw new Error(result?.error || 'This lesson takeover could not be authorized.')
  return result
}
// A stale proof is not a change to the facilitator's authority. Retry only
// the specific pre-mutation proof rejection, never an ownership/PIN denial.
export async function startWithRefreshedExecutionProof({ occurrenceId, start, refreshAuthorization, stillCurrent = () => true }) {
  if (!stillCurrent()) throw new Error('Opening was cancelled.')
  try { return await start(occurrenceId) }
  catch (error) {
    if (error?.code !== 'SYLLABUS_EXECUTION_DENIED') throw error
    if (!stillCurrent()) throw new Error('Opening was cancelled.')
    const refreshed = await refreshAuthorization()
    if (!stillCurrent()) throw new Error('Opening was cancelled.')
    if (refreshed?.occurrenceId !== occurrenceId) {
      throw new Error('This scheduled lesson changed while the page was open. Your saved work was kept. Open the lesson from the Syllabus again.')
    }
    return start(occurrenceId)
  }
}

export async function startProtectedInstructionalSession({ learnerId, lessonKey, occurrenceId, instructionalTeacher, requestPin, beforeStart, stillCurrent = () => true }, deps = {}) {
  if (!['sonoma', 'webb', 'slate'].includes(instructionalTeacher)) throw new Error('A valid instructional teacher assignment is required.')
  const authorize = deps.authorizeProtectedOccurrence || authorizeProtectedOccurrence
  const requestAuthorization = () => authorize({ learnerId, lessonKey, occurrenceId, instructionalTeacher, requestPin }, deps)
  const authorization = await requestAuthorization()
  const assertCurrent = () => { if (!stillCurrent()) throw new Error('Opening was cancelled.') }
  assertCurrent()
  // Planning may run after permission but must finish before writing a session.
  if (beforeStart) await beforeStart()
  const browserSessionId = (deps.getProtectedBrowserSessionId || getProtectedBrowserSessionId)()
  if (!browserSessionId) throw new Error('A secure browser session identity is required.')
  const deviceName = typeof navigator !== 'undefined' ? navigator.userAgent : null
  const start = deps.startLessonSession || startLessonSession
  let result = await startWithRefreshedExecutionProof({
    occurrenceId: authorization.occurrenceId, refreshAuthorization: requestAuthorization, stillCurrent,
    start: refreshedId => start(learnerId, lessonKey, browserSessionId, deviceName, null, null, refreshedId, instructionalTeacher),
  })
  if (result?.conflict) {
    assertCurrent()
    const takeoverPin = await requestPin?.({ message: 'This lesson is active on another device. Enter the Facilitator PIN to continue here.' })
    if (!takeoverPin) throw new Error('This lesson remains active on another device.')
    assertCurrent()
    const authorizeTakeover = deps.authorizeProtectedTakeover || authorizeProtectedTakeover
    await authorizeTakeover({
      learnerId,
      lessonKey,
      occurrenceId: authorization.occurrenceId,
      instructionalTeacher,
      expectedConflictingSessionId: result.existingSession?.id,
      takeoverPin,
    }, deps)
    assertCurrent()
    result = await start(learnerId, lessonKey, browserSessionId, deviceName, true, result.existingSession?.id, authorization.occurrenceId, instructionalTeacher)
  }
  if (!result?.id || result?.conflict) throw new Error('Unable to confirm this protected lesson session.')
  return { ...result, occurrenceId: authorization.occurrenceId }
}
