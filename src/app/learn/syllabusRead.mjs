// A Syllabus read belongs to one learner, independently of the supporting library.
export function beginSyllabusRead(current, learnerId) {
  if (current.learnerId === learnerId && current.status === 'ready') {
    return { ...current, error: '' }
  }
  return { learnerId, status: 'loading', payload: null, error: '' }
}

export function finishSyllabusRead(current, learnerId, { payload = null, error = '', discardPayload = false } = {}) {
  if (current.learnerId !== learnerId) return current
  if (error) return { ...current, status: 'ready', payload: discardPayload ? null : current.payload, error }
  return { learnerId, status: 'ready', payload, error: '' }
}

export function omitStaleLessonKeys(current, staleKeys, normalizeKey = (key) => key) {
  if (!Array.isArray(staleKeys) || staleKeys.length === 0) return current
  const stale = new Set(staleKeys.map(normalizeKey))
  const entries = Object.entries(current || {})
  const kept = entries.filter(([key]) => !stale.has(normalizeKey(key)))
  return kept.length === entries.length ? current : Object.fromEntries(kept)
}

export async function loadLearnerSyllabus({ learnerId, getSession, fetchImpl = fetch, signal, timeoutMs = 35000, view = "full" }) {
  const controller = new AbortController()
  let timer
  let onAbort
  const deadline = new Promise((_, reject) => {
    onAbort = () => {
      controller.abort()
      reject(new Error('Syllabus request cancelled'))
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('The Syllabus request timed out.'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([deadline, (async () => {
      if (controller.signal.aborted) throw new Error('Syllabus request cancelled')
      const { data: { session } = {} } = await getSession() || {}
      if (!session?.access_token) throw Object.assign(new Error('Syllabus access is unavailable in this session'), { status: 401 })
      if (controller.signal.aborted) throw new Error('Syllabus request cancelled')
      const suffix = ["base", "current-details"].includes(view) ? `&view=${view}` : "";
      const response = await fetchImpl(`/api/syllabus?learnerId=${encodeURIComponent(learnerId)}${suffix}`, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${session.access_token}` },
        signal: controller.signal,
      })
      const json = await response.json().catch(() => null)
      if (!response.ok) throw Object.assign(new Error(json?.error || 'Could not load the Syllabus'), { status: response.status })
      if (!json || typeof json !== 'object') throw new Error('Invalid Syllabus response')
      return json
    })()])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
