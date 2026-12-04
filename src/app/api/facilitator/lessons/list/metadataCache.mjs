// Catalog summaries only. A fresh object listing and authentication always
// happen first; execution uses the authoritative lesson, never this index.
export function createLessonMetadataCache({ maxEntries = 256, ttlMs = 60000, now = Date.now } = {}) {
  const cache = new Map()
  const pending = new Map()
  return (owner, object, load) => {
    if (!owner || !object?.name || !object.updated_at) return Promise.resolve().then(load)
    const key = JSON.stringify([owner, object.name, object.id, object.updated_at, object.metadata?.eTag])
    const cached = cache.get(key)
    if (cached) {
      cache.delete(key)
      if (cached.expires > now()) {
        cache.set(key, cached)
        return Promise.resolve(cached.summary)
      }
    }
    if (pending.has(key)) return pending.get(key)
    const request = Promise.resolve().then(load).then(summary => {
      if (summary) {
        cache.set(key, { summary, expires: now() + ttlMs })
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value)
      }
      return summary
    }).finally(() => pending.delete(key))
    pending.set(key, request)
    return request
  }
}
