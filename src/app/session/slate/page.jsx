'use client'

import { lazy, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { resolveSlateRouteMode } from './slateRouteMode.mjs'

// Match the existing deep links, but only download the selected experience.
const SlateDrillExperience = lazy(() => import('./SlateDrillExperience'))
const SlateReviewExperience = lazy(() => import('./SlateReviewExperience'))
const SlateLiftoffExperience = lazy(() => import('./SlateLiftoffExperience'))

export default function SlatePage() {
  return (
    <Suspense fallback={
      <div role="status" style={{ background: '#f9fafb', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6b7280', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
        <span>LOADING...</span>
      </div>
    }>
      <SlatePageContent />
    </Suspense>
  )
}

function SlatePageContent() {
  const searchParams = useSearchParams()
  const { mode, reviewRunId, learnerId, lessonKey, occurrenceId } = resolveSlateRouteMode(searchParams)
  if (mode === 'review') return <SlateReviewExperience runId={reviewRunId} />
  if (mode === 'instruction') {
    return <SlateLiftoffExperience learnerId={learnerId} lessonKey={lessonKey} occurrenceId={occurrenceId} />
  }
  return <SlateDrillExperience />
}
