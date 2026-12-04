const MAX_CACHE_SIZE = 10
const MAX_PREFETCHES = 2

// A short, browser-local cache for Sonoma's one synthesis voice. No shared
// server cache, persistence, text logging, or retries for speculative audio.
export class TTSCache {
  constructor({ fetchImpl = (...args) => fetch(...args), timeoutMs = 12000 } = {}) {
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
    this.cache = new Map()
    this.pending = new Map()
  }

  normalizeText(text) { return String(text || '').trim() }

  get(text) {
    const key = this.normalizeText(text)
    const audio = this.cache.get(key)
    if (!audio) return null
    this.cache.delete(key)
    this.cache.set(key, audio)
    return audio
  }

  set(text, audio) {
    const key = this.normalizeText(text)
    if (!key || !audio) return
    this.cache.delete(key)
    this.cache.set(key, audio)
    while (this.cache.size > MAX_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value)
  }

  load(text, { prefetch = false } = {}) {
    const key = this.normalizeText(text)
    if (!key) return Promise.resolve(null)
    const cached = this.get(key)
    if (cached) return Promise.resolve(cached)
    const inFlight = this.pending.get(key)
    if (inFlight) {
      if (!prefetch) inFlight.foreground = true
      return inFlight.promise
    }
    if (prefetch && [...this.pending.values()].filter(entry => entry.speculative).length >= MAX_PREFETCHES) {
      return Promise.resolve(null)
    }

    const controller = new AbortController()
    const entry = { controller, speculative: prefetch, foreground: !prefetch, promise: null }
    entry.promise = Promise.resolve().then(async () => {
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const response = await this.fetchImpl('/api/tts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: key }), signal: controller.signal,
        })
        if (!response.ok) return null
        const data = await response.json()
        const audio = typeof data?.audio === 'string' ? data.audio : null
        if (audio && !controller.signal.aborted && this.pending.get(key) === entry) this.set(key, audio)
        return controller.signal.aborted ? null : audio
      } catch {
        return null
      } finally {
        clearTimeout(timeout)
        if (this.pending.get(key) === entry) this.pending.delete(key)
      }
    })
    this.pending.set(key, entry)
    return entry.promise
  }

  async prefetch(text, onComplete) {
    const audio = await this.load(text, { prefetch: true })
    if (audio && onComplete) onComplete(null, audio)
    return audio
  }

  cancelPrefetch(text) {
    const key = this.normalizeText(text)
    const entry = this.pending.get(key)
    if (!entry || entry.foreground) return
    this.pending.delete(key)
    entry.controller.abort()
  }

  clear() {
    for (const [key] of this.pending) this.cancelPrefetch(key)
    this.pending.clear()
    this.cache.clear()
  }

  getStats() { return { size: this.cache.size, pending: this.pending.size, maxSize: MAX_CACHE_SIZE } }
}

export const ttsCache = new TTSCache()
