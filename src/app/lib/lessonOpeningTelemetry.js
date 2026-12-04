'use client'

import { getSupabaseClient } from './supabaseClient.js'
import { createOpeningClock, OPENING_METRICS_END } from './lessonOpeningMetrics.mjs'

const launchKey = 'sonoma:opening-launch'
const open = () => typeof window !== 'undefined' && Date.now() < OPENING_METRICS_END

export function noteLessonOpeningTap(teacher) {
  if (!open()) return
  try { sessionStorage.setItem(launchKey, JSON.stringify([teacher, Date.now()])) } catch {}
}

async function report(sample) {
  try {
    performance.measure('sonoma:opening:' + sample.teacher + ':' + sample.kind + ':' + sample.outcome,
      { start: Math.max(0, performance.now() - sample.totalMs), end: performance.now(), detail: sample })
  } catch {}
  try {
    const { data } = await getSupabaseClient()?.auth.getSession() || {}
    const token = data?.session?.access_token
    if (!token || !open()) return
    await fetch('/api/lesson-opening-metrics', {
      method: 'POST', keepalive: true, referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(sample),
    })
  } catch { /* Metrics never affect a lesson. */ }
}

export function beginLessonOpeningTelemetry(teacher, { directAt } = {}) {
  if (!open()) return null
  const now = Date.now()
  let tappedAt
  try {
    const [name, ms] = JSON.parse(sessionStorage.getItem(launchKey) || '[]')
    sessionStorage.removeItem(launchKey)
    if (name === teacher && Number.isFinite(ms) && ms <= now && now - ms < 30000) tappedAt = ms
  } catch {}
  return createOpeningClock({ teacher, time: () => performance.now(),
    startedAt: tappedAt ? performance.now() - (now - tappedAt) : (directAt ?? performance.now()),
    start: tappedAt ? 'syllabus' : 'direct', report })
}
