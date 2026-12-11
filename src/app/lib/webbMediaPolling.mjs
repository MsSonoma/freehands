// A lesson with playable or requested media keeps the existing ten-second cadence.
export function needsFastWebbMediaChecks(rows, { overlay, videoId, articleId, choosingMedia } = {}) {
  return Boolean(overlay || videoId || articleId || choosingMedia ||
    rows?.some(row => row?.status === 'approved' || row?.status === 'pending'))
}

export function createWebbMediaPoller({
  refresh, now = Date.now, schedule = setTimeout, cancel = clearTimeout,
  fastMs = 10000, idleMs = 30000, minFocusGapMs = 2000, requestTimeoutMs = 9000,
}) {
  let fast = true
  let timer = null
  let due = null
  let lastStarted = null
  let running = false
  let disposed = false
  let stopRead = null

  function arm(at) {
    if (disposed || running || due === at) return
    if (timer !== null) cancel(timer)
    due = at
    timer = schedule(() => { timer = null; due = null; void run() }, Math.max(0, at - now()))
  }

  function regular() {
    arm(lastStarted === null ? now() : lastStarted + (fast ? fastMs : idleMs))
  }

  async function run() {
    if (disposed || running) return
    running = true
    lastStarted = now()
    const controller = new AbortController()
    let timeout
    const deadline = new Promise(resolve => {
      stopRead = () => {
        if (timeout !== undefined) cancel(timeout)
        controller.abort()
        resolve()
      }
      timeout = schedule(stopRead, requestTimeoutMs)
    })
    try { await Promise.race([refresh(controller.signal), deadline]) }
    catch { /* The caller owns visible errors; keep the retry cadence. */ }
    finally {
      if (timeout !== undefined) cancel(timeout)
      stopRead = null
      running = false
      regular()
    }
  }

  return {
    start: regular,
    setFast(value) {
      const next = Boolean(value)
      if (next === fast) return
      fast = next
      regular()
    },
    requestSoon() {
      if (lastStarted === null) { regular(); return }
      arm(Math.min(due ?? Infinity, Math.max(now(), lastStarted + minFocusGapMs)))
    },
    dispose() {
      disposed = true
      stopRead?.()
      if (timer !== null) cancel(timer)
      timer = null
      due = null
    },
  }
}
