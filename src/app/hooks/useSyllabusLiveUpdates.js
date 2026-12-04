'use client'

import { useCallback, useEffect, useRef } from 'react'
import { getSupabaseClient } from '@/app/lib/supabaseClient'
import { connectSyllabusSignal, createSyllabusRevalidator } from '@/app/lib/syllabus/liveUpdates.mjs'

export function useSyllabusLiveUpdates({ learnerId, enabled, paused = false, refresh }) {
  const latest = useRef({ paused, refresh })
  latest.current = { paused, refresh }
  const active = useRef(null)

  useEffect(() => {
    if (!enabled || !learnerId) return undefined
    let connected = false
    const visible = () => document.visibilityState !== 'hidden'
    const queue = createSyllabusRevalidator({
      refresh: (signal) => latest.current.refresh(signal),
      isBlocked: () => latest.current.paused || !visible(),
    })
    active.current = queue
    let disconnect = () => {}
    try {
      disconnect = connectSyllabusSignal({
        client: getSupabaseClient(), learnerId, onInvalidate: () => queue.invalidate(),
        onStatus: (status) => { connected = status === 'SUBSCRIBED' },
      })
    } catch {
      // A missing socket never blocks the already-authorized HTTP syllabus.
    }

    const recover = () => { if (visible()) queue.invalidate() }
    let ticks = 0
    const fallback = window.setInterval(() => {
      // While disconnected, retry every 30 seconds; when connected, occasional
      // reconciliation also protects against dropped/unpublished events.
      ticks += 1
      if (!connected || ticks % 4 === 0) recover()
    }, 30000)
    window.addEventListener('focus', recover)
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', recover)
    return () => {
      active.current = null
      queue.dispose()
      disconnect()
      window.clearInterval(fallback)
      window.removeEventListener('focus', recover)
      window.removeEventListener('online', recover)
      document.removeEventListener('visibilitychange', recover)
    }
  }, [enabled, learnerId])

  useEffect(() => { if (!paused) active.current?.resume() }, [paused])
  return useCallback(() => active.current?.invalidate(), [])
}
