import { resolveCalendarContext } from '../calendarDate.mjs'
import { loadRecentMasteryReports } from './masteryReports.server.mjs'
import { composeSyllabusLessonTimeline } from './lessonTimeline.mjs'
import { loadSyllabusTimelineInputs } from './lessonTimelineInputs.server.mjs'
import { buildInstructionalForecastPlan, buildLearningForecastSnapshot, instructionalWeekIsFilled, repeatedUnfinishedLessons, filterRepeatedCarryProposals } from './learningForecast.mjs'
import { instructionalForecastMode } from './forecastWindow.mjs'
import { addSyllabusDays, startOfSyllabusWeek } from './timeline.mjs'
import { SyllabusError, validateSnapshot } from './schema.mjs'
import { loadActiveCurriculumPlanningContext } from './curriculumGuidance.server.mjs'

function conflict() {
  return new SyllabusError('The active Syllabus changed while the instructional forecast was being prepared.', 409, 'LEARNING_FORECAST_CONFLICT')
}

export async function createLearningForecastProposal({
  repository,
  admin,
  facilitatorId,
  learnerId,
  expectedActiveRevisionId,
  reports,
  loadReports = loadRecentMasteryReports,
  generateItems,
  resolveLesson,
  now = new Date(),
  fallbackTimeZone,
  targetWeekStart = '',
  automatic = false,
}) {
  const learner = await repository.findOwnedLearner(learnerId, facilitatorId)
  if (!learner) throw new SyllabusError('Learner not found or unauthorized', 403, 'FORBIDDEN')
  const syllabus = await repository.findSyllabus(facilitatorId, learnerId)
  if (!syllabus?.active_revision_id) throw new SyllabusError('An active Syllabus is required before forecasting', 409, 'ACTIVE_SYLLABUS_REQUIRED')
  if (!expectedActiveRevisionId || syllabus.active_revision_id !== expectedActiveRevisionId) throw conflict()
  const activeRevision = await repository.findRevision(syllabus.active_revision_id, syllabus.id)
  if (!activeRevision) throw new SyllabusError('The active Syllabus revision could not be found', 500, 'ACTIVE_REVISION_MISSING')
  const profileTimeZone = typeof repository.findFacilitatorTimeZone === 'function' ? await repository.findFacilitatorTimeZone(facilitatorId) : null
  const calendar = resolveCalendarContext({ now, profileTimeZone, fallbackTimeZone })
  const inputs = await loadSyllabusTimelineInputs({ repository, admin, facilitatorId, learner, activeRevision, includeSlateEvidence: false })
  const timelineItems = composeSyllabusLessonTimeline({
    activeRevision,
    ...inputs,
    approvedLessons: learner.approved_lessons || {},
    today: calendar.today,
    timeZone: calendar.timeZone,
  })
  let requestedWeek = startOfSyllabusWeek(targetWeekStart || calendar.today)
  let forecastMode = instructionalForecastMode(calendar.today, requestedWeek)
  if (!requestedWeek || forecastMode === 'past' || forecastMode === 'none') {
    throw new SyllabusError('Forecasting is only available for the current or a future Syllabus week.', 422, 'FORECAST_WEEK_INVALID')
  }
  if (automatic && forecastMode === 'manual') {
    throw new SyllabusError('This week requires facilitator confirmation before forecasting.', 409, 'FORECAST_CONFIRMATION_REQUIRED')
  }
  const existing = await repository.findLatestLearningForecastProposal(syllabus.id, activeRevision.id)
  const rawProposalItems = existing ? await repository.listForecastItems(existing.id) : []
  const repeated = repeatedUnfinishedLessons({ timelineItems, forecastItems: inputs.forecastItems, today: calendar.today })
  const existingProposalItems = filterRepeatedCarryProposals(rawProposalItems, repeated)
  const currentWeekStart = startOfSyllabusWeek(calendar.today)
  if (automatic && requestedWeek === currentWeekStart) {
    const currentWeekFilled = instructionalWeekIsFilled({
      activeRevision,
      timelineItems,
      proposedForecastItems: existingProposalItems,
      noSchoolDates: inputs.noSchoolDates || [],
      weekStart: currentWeekStart,
      today: calendar.today,
    })
    if (currentWeekFilled) {
      requestedWeek = addSyllabusDays(currentWeekStart, 7)
      forecastMode = instructionalForecastMode(calendar.today, requestedWeek)
    }
  }
  if (automatic && requestedWeek === addSyllabusDays(startOfSyllabusWeek(calendar.today), 7)) {
    const priorWeekFilled = instructionalWeekIsFilled({
      activeRevision,
      timelineItems,
      proposedForecastItems: existingProposalItems,
      noSchoolDates: inputs.noSchoolDates || [],
      weekStart: startOfSyllabusWeek(calendar.today),
      today: calendar.today,
    })
    if (!priorWeekFilled) {
      return { kind: 'no_action', active_revision_id: activeRevision.id, target_week_start: requestedWeek, reason: 'prior_week_open', message: 'The prior week still has open lesson slots.' }
    }
  }
  const authorizedReports = reports || await loadReports({ repository, facilitatorId, learnerId, resolveLesson })
  let plan = buildInstructionalForecastPlan({
    activeRevision,
    forecastItems: inputs.forecastItems,
    proposedForecastItems: existingProposalItems,
    timelineItems,
    reports: authorizedReports,
    learnerGrade: learner.grade || null,
    noSchoolDates: inputs.noSchoolDates || [],
    today: calendar.today,
    targetWeekStart: requestedWeek,
  })
  const curriculumGuidance = await loadActiveCurriculumPlanningContext({
    repository,
    facilitatorId,
    learnerId,
    activeRevision,
    learnerGrade: learner.grade || null,
    reports: authorizedReports,
    timelineItems,
    proposedForecastItems: existingProposalItems,
    noSchoolDates: inputs.noSchoolDates || [],
    requestedSubjects: plan.unfilled_slots.map((slot) => slot.subject),
    requestedSlots: plan.unfilled_slots,
    today: calendar.today,
    targetWeekStart: plan.target_week_start,
  })
  if (curriculumGuidance?.blocked) {
    throw new SyllabusError(
      `Curriculum Guidance for ${curriculumGuidance.period?.label || 'the current planning period'} does not cover ${curriculumGuidance.blocked_date || 'this forecast date'}. Review the next planning period before forecasting beyond the current curriculum contract.`,
      409,
      'CURRICULUM_PERIOD_REVIEW_REQUIRED',
    )
  }
  if (curriculumGuidance) {
    plan = buildInstructionalForecastPlan({
      activeRevision,
      forecastItems: inputs.forecastItems,
      proposedForecastItems: existingProposalItems,
      timelineItems,
      reports: authorizedReports,
      learnerGrade: learner.grade || null,
      noSchoolDates: inputs.noSchoolDates || [],
      curriculumGuidance,
      today: calendar.today,
      targetWeekStart: requestedWeek,
    })
  }
  if (existing?.proposal_key === plan.proposal_key && String(existing.effective_from).slice(0, 10) === calendar.today) {
    return {
      kind: 'proposal', reused: true, active_revision_id: activeRevision.id,
      proposal_revision: existing, forecast_items: await repository.listForecastItems(existing.id),
      target_week_start: plan.target_week_start, additions: plan.unfilled_slots.length + (plan.carry_suggestions || []).length,
    }
  }
  if (!plan.unfilled_slots.length && !(plan.carry_suggestions || []).length) {
    if (existing) return { kind: 'proposal', reused: true, active_revision_id: activeRevision.id, proposal_revision: existing, forecast_items: existingProposalItems, target_week_start: plan.target_week_start, additions: 0 }
    return { kind: 'no_action', active_revision_id: activeRevision.id, target_week_start: plan.target_week_start, message: plan.slots.length ? 'Every lesson slot in this week already has a plan.' : 'There are no teaching slots in this week. Your weekly pattern and days off are unchanged.' }
  }
  let generatedItems = []
  if (plan.unfilled_slots.length) {
    if (typeof generateItems !== 'function') throw new SyllabusError('Instructional forecasting is unavailable', 503, 'FORECAST_MODEL_UNAVAILABLE')
    try {
      generatedItems = await generateItems({
        slots: plan.unfilled_slots,
        context: {
          learner: { grade: learner.grade || null },
          syllabus: {
            subjects: activeRevision.subjects,
            teaching_guidance: activeRevision.teaching_guidance,
            planning_policy: activeRevision.planning_policy,
          },
          evidence_summaries: plan.evidence_context,
          subject_breadth: plan.subject_breadth,
          deferred_lessons: plan.deferred_lessons.map(({ subject, title, source_date }) => ({ subject, title, source_date })),
          curriculum_guidance: plan.curriculum_guidance,
        },
      })
    } catch {
      throw new SyllabusError('The instructional forecast could not be generated. The active Syllabus was not changed.', 502, 'FORECAST_GENERATION_FAILED')
    }
  }
  let built
  let planning
  try {
    built = buildLearningForecastSnapshot({ activeRevision, forecastItems: inputs.forecastItems, existingProposalItems: existing ? existingProposalItems : null, plan, generatedItems, today: calendar.today })
    planning = validateSnapshot(built.snapshot, { today: calendar.today, allowLegacyOrigins: true })
  } catch {
    throw new SyllabusError('The instructional forecast could not be generated. The active Syllabus was not changed.', 502, 'FORECAST_GENERATION_FAILED')
  }
  let result
  try {
    result = await repository.replaceLearningForecastProposal({
      syllabusId: syllabus.id,
      expectedActiveRevisionId: activeRevision.id,
      planning,
      proposalKey: plan.proposal_key,
    })
    const current = await repository.findSyllabus(facilitatorId, learnerId)
    if (current?.active_revision_id !== activeRevision.id) throw conflict()
  } catch (error) {
    if (error.code === '40001') throw conflict()
    throw error
  }
  if (!result?.revision?.id) throw new SyllabusError('Instructional forecast persistence returned no revision', 500, 'PROPOSAL_WRITE_FAILED')
  return {
    kind: 'proposal', reused: result.reused === true, active_revision_id: activeRevision.id,
    proposal_revision: result.revision, forecast_items: await repository.listForecastItems(result.revision.id),
    target_week_start: plan.target_week_start, additions: built.additions.length,
  }
}
