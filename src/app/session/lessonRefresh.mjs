// Navigation Timing describes the document navigation, not a Next.js route
// transition. Keep the reload token in memory so it can't survive re-entry.
const claimedDocuments = new WeakSet()

function pageKey(address) {
  try {
    const url = new URL(address)
    return url.origin + url.pathname + url.search
  } catch {
    return null
  }
}

export function takeLessonRefresh(browser = typeof window === 'undefined' ? null : window) {
  const document = browser?.document
  if (!document || claimedDocuments.has(document)) return null
  claimedDocuments.add(document)
  const entry = browser.performance?.getEntriesByType?.('navigation')?.[0]
  const initial = pageKey(entry?.name)
  const current = pageKey(browser.location?.href)
  if (entry?.type !== 'reload' || !initial || initial !== current) return null
  return initial
}

export function matchesLessonRefresh(claim, browser = typeof window === 'undefined' ? null : window) {
  return Boolean(claim && claim === pageKey(browser?.location?.href))
}

// Legacy Webb snapshots were keyed only by lesson. Only skip confirmation
// for snapshots bound to this learner and occurrence.
export function matchesWebbRefreshOwner(savedOwner, currentOwner) {
  return ['learnerId', 'lessonKey', 'occurrenceId'].every(key => (
    typeof currentOwner?.[key] === 'string' && currentOwner[key].length > 0 &&
    savedOwner?.[key] === currentOwner[key]
  ))
}
