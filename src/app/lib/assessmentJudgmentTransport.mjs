// Transport only: retry the same saved submission, never decide correctness here.
export const SAVED_ANSWER_RETRY_MESSAGE =
  'Your answer is still here. Checking did not finish. Try again without typing it again.'

// Short questions stay inside Sonoma's 35-second UI watchdog. Slate and Webb
// may ask their 60-second server routes to evaluate longer work. Keep a total
// budget so multiplying retries cannot leave the learner waiting indefinitely.
export const JUDGMENT_POLICIES = Object.freeze({
  shortAnswer: Object.freeze({ attempts: 3, timeoutMs: 8_000, budgetMs: 27_000, retryDelayMs: 400 }),
  longAnswer: Object.freeze({ attempts: 3, timeoutMs: 62_000, budgetMs: 75_000, retryDelayMs: 750 }),
})

export function isRetryableJudgmentStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

export async function postSavedJudgment({
  url, body, isValid, attempts = JUDGMENT_POLICIES.longAnswer.attempts,
  timeoutMs = JUDGMENT_POLICIES.longAnswer.timeoutMs,
  budgetMs = JUDGMENT_POLICIES.longAnswer.budgetMs,
  retryDelayMs = JUDGMENT_POLICIES.longAnswer.retryDelayMs,
  stillCurrent = () => true, onRetry = () => {}, fetcher = fetch,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!url || typeof isValid !== 'function') throw new Error('Judgment request configuration is invalid.')
  const serializedBody = JSON.stringify(body)
  const deadline = Date.now() + budgetMs
  const assertCurrent = () => {
    if (!stillCurrent()) throw new Error('This answer is no longer current.')
  }
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    assertCurrent()
    const remaining = deadline - Date.now()
    // Do not start a full new request if a long attempt already used the budget.
    if (remaining <= 0 || (attempt > 1 && lastError?.name === 'TimeoutError' && remaining < timeoutMs)) break
    const controller = new AbortController()
    let timeoutId
    try {
      const result = await Promise.race([
        (async () => {
          const response = await fetcher(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: serializedBody,
            signal: controller.signal,
          })
          const data = await response.json().catch(() => null)
          if (response.ok && isValid(data)) return data
          const error = new Error(!response.ok && typeof data?.error === 'string' ? data.error : 'The evaluator did not return a usable result.')
          if (!response.ok && !isRetryableJudgmentStatus(response.status)) error.retryable = false
          throw error
        })(),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            const error = new Error('Judgment deadline elapsed.')
            error.name = 'TimeoutError'
            reject(error)
            controller.abort()
          }, Math.min(timeoutMs, remaining))
        }),
      ])
      assertCurrent()
      return result
    } catch (error) {
      assertCurrent()
      if (error?.retryable === false) throw error
      lastError = error
    } finally {
      clearTimeout(timeoutId)
    }
    if (attempt >= attempts || deadline - Date.now() <= retryDelayMs * attempt) break
    assertCurrent()
    onRetry({ attempt, attempts })
    if (retryDelayMs > 0) await delay(retryDelayMs * attempt)
  }
  throw new Error('The evaluator could not finish checking the saved answer. Try again without typing it again.', { cause: lastError })
}
