export const SYLLABUS_SIGNAL_TABLE = 'syllabus_live_signals'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

// The socket is only an invalidation hint. Fetch the authoritative, scoped
// read model, coalescing bursts and never cancelling an already-started read.
export function createSyllabusRevalidator({
  refresh, isBlocked = () => false, delay = 180,
  schedule = setTimeout, cancel = clearTimeout,
}) {
  let dirty = false
  let running = false
  let disposed = false
  let timer = null
  const controller = new AbortController()

  function arm() {
    if (disposed || !dirty || running || timer !== null || isBlocked()) return
    timer = schedule(() => { timer = null; void flush() }, delay)
  }

  async function flush() {
    if (disposed || !dirty || running || isBlocked()) return
    dirty = false
    running = true
    try {
      // A page can defer application if an editor opened during the fetch.
      if (await refresh(controller.signal) === false && isBlocked()) dirty = true
    } catch {
      // Existing page/UI owns errors. Focus or connection fallback retries.
    } finally {
      running = false
      arm()
    }
  }

  return {
    invalidate() { if (!disposed) { dirty = true; arm() } },
    resume: arm,
    dispose() {
      disposed = true
      if (timer !== null) cancel(timer)
      controller.abort()
    },
  }
}

export function connectSyllabusSignal({ client, learnerId, onInvalidate, onStatus = () => {} }) {
  if (!client || !UUID.test(String(learnerId || ''))) return () => {}
  let disposed = false
  const channel = client.channel(`syllabus-signal:${learnerId}`)
  const invalidate = ({ new: row } = {}) => {
    if (!disposed && row?.learner_id === learnerId) onInvalidate()
  }
  for (const event of ['INSERT', 'UPDATE']) {
    channel.on('postgres_changes', {
      event, schema: 'public', table: SYLLABUS_SIGNAL_TABLE, filter: `learner_id=eq.${learnerId}`,
    }, invalidate)
  }
  channel.subscribe((status) => {
    if (disposed) return
    onStatus(status)
    // Catch events while offline or between the initial read and subscribe.
    if (status === 'SUBSCRIBED') onInvalidate()
  })
  return () => { disposed = true; void client.removeChannel(channel) }
}

// Proposal-only and refresh bookkeeping changes should not request a fresh AI forecast.
export function syllabusForecastInputIdentity(payload = {}) {
  return JSON.stringify([
    payload?.active_revision?.id ?? null,
    payload?.resolved_today ?? null,
    payload?.timeline_items ?? [],
    payload?.review_settings ?? null,
  ])
}
