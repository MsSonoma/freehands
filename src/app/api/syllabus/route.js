import { NextResponse } from 'next/server.js'
import { getSyllabusRequestContext } from '../../lib/syllabus/request.server.mjs'
import { createSyllabusRepository } from '../../lib/syllabus/supabaseRepository.server.mjs'
import { getActiveSyllabus } from '../../lib/syllabus/revisions.server.mjs'
import { SyllabusError, validateLearnerId } from '../../lib/syllabus/schema.mjs'
import { isMasteryEvidenceEnabled } from '../../lib/masteryEvidence/constants.js'
import { buildFollowUpAvailability, normalizeFollowUpSettings } from '../../lib/masteryEvidence/followUps.service.js'
import { createSupabaseFollowUpRepository, loadLessonForFollowUp } from '../../lib/masteryEvidence/followUps.server.js'
import { buildSyllabusReviewProjection } from '../../lib/syllabus/reviewProjection.mjs'

export const dynamic = 'force-dynamic'

export async function GET(request, deps = {}) {
  const started = performance.now()
  const timings = []
  const markPhase = (name, phaseStarted) => {
    timings.push(`${name};dur=${(performance.now() - phaseStarted).toFixed(1)}`)
  }
  const json = (body, status = 200) => {
    markPhase('total', started)
    return NextResponse.json(body, { status, headers: { 'Server-Timing': timings.join(', ') } })
  }

  try {
    const context = await getSyllabusRequestContext(request, deps)
    markPhase('auth', started)
    if (context.error) return json({ error: context.error }, context.status)
    const url = new URL(request.url)
    const learnerId = validateLearnerId(url.searchParams.get('learnerId'))
    const requestedView = url.searchParams.get('view')
    const view = ['shell', 'base', 'current-details'].includes(requestedView) ? requestedView : 'full'
    const repository = deps.repository || createSyllabusRepository(context.admin)
    const result = await getActiveSyllabus({
      repository,
      admin: context.admin,
      facilitatorId: context.user.id,
      learnerId,
      fallbackTimeZone: context.user?.user_metadata?.timezone,
      now: deps.now,
      verifyLessonAccess: deps.verifyLessonAccess,
      view,
      markPhase,
    })
    if (view !== 'shell') result.projection_mode = view
    if (view !== 'shell' && result?.has_active_syllabus && Array.isArray(result.timeline_items)) {
      result.forecast_projection_status = view === 'base' ? 'pending' : 'ready'
      const reviewsEnabled = isMasteryEvidenceEnabled(deps.env)
      if (!reviewsEnabled || result.review_projection_status === 'disabled') {
        result.review_projection_status = 'disabled'
      } else if (view === 'base') {
        result.review_projection_status = 'pending'
      } else {
        const reviewsStarted = performance.now()
        try {
          const followUpRepository = deps.followUpRepository || createSupabaseFollowUpRepository(context.admin)
          const [learner, dayOffMoves] = await Promise.all([
            followUpRepository.findOwnedLearner({ userId: context.user.id, learnerId }),
            repository.listDayOffMoves(context.user.id, learnerId).catch(() => []),
          ])
          const settings = normalizeFollowUpSettings(learner || {})
          const projectionInput = {
            timelineItems: result.timeline_items,
            settings,
            today: result.resolved_today,
            timeZone: result.resolved_timezone || 'UTC',
            dayOffMoves,
          }
          const preliminary = buildSyllabusReviewProjection(projectionInput)
          // Daily and weekly cycles may each need the same lesson artifact.
          // Reuse reads within this request only; never share one across learners.
          const lessons = new Map()
          const availability = await buildFollowUpAvailability({
            repository: followUpRepository,
            userId: context.user.id,
            learnerId,
            loadLesson: (lessonKey) => {
              if (!lessons.has(lessonKey)) {
                lessons.set(lessonKey, (deps.loadLessonForFollowUp || loadLessonForFollowUp)({
                  lessonKey,
                  facilitatorId: context.user.id,
                  admin: context.admin,
                }))
              }
              return lessons.get(lessonKey)
            },
            now: (deps.now || new Date()).toISOString(),
            dailyReviewCycles: preliminary.dailyReviewCycles,
            weeklyReviewCycles: preliminary.weeklyReviewCycles,
          })
          if (availability.kind !== 'ok') throw new Error('Review availability could not be determined')
          const projection = buildSyllabusReviewProjection({ ...projectionInput, availability })
          result.timeline_items = [...result.timeline_items, ...projection.items]
          result.review_settings = settings
          result.review_projection_status = 'ready'
        } catch {
          result.review_projection_status = 'unavailable'
        } finally {
          markPhase('reviews', reviewsStarted)
        }
      }
    }
    return json(result)
  } catch (error) {
    const status = error instanceof SyllabusError ? error.status : 500
    return json({ error: error.message || 'Internal server error' }, status)
  }
}
