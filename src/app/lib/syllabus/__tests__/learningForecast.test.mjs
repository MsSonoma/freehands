import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import { buildInstructionalForecastPlan, buildLearningForecastSnapshot, filterEvidenceResponsiveProposals, filterSubjectEvidenceDrafts, filterRedundantCurriculumGroupProposals, instructionalEvidenceContext, instructionalSlotsForWeek, instructionalWeekHasAnyPlan, instructionalWeekHasCompleteEvidence, instructionalWeekIsFilled } from '../learningForecast.mjs'
import { forecastCarryLessonKey, lessonGenerationPresentation } from '../lessonGenerationState.mjs'
import { aggregateFacilitatorEvidenceSession, FACILITATOR_EVIDENCE_REPORT_VERSION } from '../../masteryEvidence/reporting.js'
import { createLearningForecastProposal } from '../learningForecast.server.mjs'
import { materializeForecastOccurrence, reconstructForecastCarryForward } from '../materialization.server.mjs'
import { composeSyllabusLessonTimeline } from '../lessonTimeline.mjs'
import { activateProposedSyllabus, adoptLearningForecastLineage, carryForwardLearningForecastProposal, getActiveSyllabus } from '../revisions.server.mjs'
import { validateSnapshot } from '../schema.mjs'
import { syllabusItemActionsFor } from '../timeline.mjs'

const FACILITATOR = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const LEARNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SYLLABUS = 'syllabus-1'
const ACTIVE = 'revision-1'
const NOW = new Date('2026-08-31T14:00:00.000Z')
const LINEAGE_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const LINEAGE_B = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
const LINEAGE_C = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa'
const preserveInferenceSuppression = async () => {}

function activeRevision() {
  return {
    id: ACTIVE, syllabus_id: SYLLABUS, revision_number: 1, base_revision_id: null,
    effective_from: '2026-08-31', schema_version: 1,
    goals: { learning: 'Build conceptual fluency.' },
    subjects: [{ name: 'math' }, { name: 'science' }],
    weekly_pattern: { monday: [{ subject: 'math' }], tuesday: [{ subject: 'science' }] },
    teaching_guidance: { curriculum_preferences: { focus_topics: ['fractions'] } },
    planning_policy: { difficulty: 'intermediate' }, legacy_provenance: { sources: {} },
    change_reason: 'Active plan', activated_at: NOW.toISOString(), proposal_kind: null,
  }
}

function item(overrides = {}) {
  return {
    id: 'item-a', revision_id: ACTIVE, lineage_id: LINEAGE_A, planned_date: '2026-09-07',
    subject: 'math', title: 'Educator-authored fractions', description: 'Preserve this intent.',
    lesson_key: null, item_type: 'lesson', origin: 'facilitator', sort_order: 0, metadata: {},
    ...overrides,
  }
}

function evidence(headline = 'Ready to progress') {
  return [{
    report_version: FACILITATOR_EVIDENCE_REPORT_VERSION,
    lesson: { key: 'math/fractions.json', title: 'Fractions', subject: 'math' },
    completeness: { state: 'complete' }, baseline: { state: 'established' },
    independent_evidence: { state: 'independent_success' }, retention: { state: 'not_measured' },
    learning_summary: { headline, narrative: 'Used equivalent models.', unresolved: { label: 'None' } },
    transcript: 'SECRET RAW TRANSCRIPT', events: [{ raw: true }],
  }]
}

function forecastRepository({ forecast = [item()] } = {}) {
  const state = {
    learner: { id: LEARNER, facilitator_id: FACILITATOR, name: 'Avery', grade: '5th', approved_lessons: {} },
    syllabus: { id: SYLLABUS, facilitator_id: FACILITATOR, learner_id: LEARNER, active_revision_id: ACTIVE },
    revisions: [activeRevision()], forecast: structuredClone(forecast), receipts: [], writes: 0,
    failCommitOnce: false,
  }
  let sequence = 1
  const clone = (value) => value == null ? value : structuredClone(value)
  const repository = {
    state,
    async findOwnedLearner(learnerId, facilitatorId) { return learnerId === LEARNER && facilitatorId === FACILITATOR ? clone(state.learner) : null },
    async findSyllabus(facilitatorId, learnerId) { return facilitatorId === FACILITATOR && learnerId === LEARNER ? clone(state.syllabus) : null },
    async findRevision(id, syllabusId) { return clone(state.revisions.find((row) => row.id === id && row.syllabus_id === syllabusId) || null) },
    async listForecastItems(revisionId) { return clone(state.forecast.filter((row) => row.revision_id === revisionId)) },
    async findFacilitatorTimeZone() { return 'America/New_York' },
    async findLatestLearningForecastProposal(syllabusId, baseRevisionId) {
      return clone(state.revisions.filter((row) => row.syllabus_id === syllabusId && row.base_revision_id === baseRevisionId && row.proposal_kind === 'learning_forecast' && !row.activated_at).at(-1) || null)
    },
    async findForecastMaterialization(syllabusId, lineageId) {
      return clone(state.receipts.find((row) => row.syllabus_id === syllabusId && row.lineage_id === lineageId) || null)
    },
    async replaceLearningForecastProposal({ syllabusId, expectedActiveRevisionId, planning, proposalKey }) {
      assert.equal(state.syllabus.active_revision_id, expectedActiveRevisionId)
      const existing = state.revisions.find((row) => row.proposal_kind === 'learning_forecast' && row.base_revision_id === expectedActiveRevisionId && !row.activated_at)
      if (existing?.proposal_key === proposalKey) return { revision: clone(existing), reused: true }
      if (existing) {
        state.revisions = state.revisions.filter((row) => row.id !== existing.id)
        state.forecast = state.forecast.filter((row) => row.revision_id !== existing.id)
      }
      const revision = { ...clone(planning), id: `learning-${++sequence}`, syllabus_id: syllabusId, revision_number: ++sequence, base_revision_id: expectedActiveRevisionId, proposal_kind: 'learning_forecast', proposal_key: proposalKey, activated_at: null }
      state.revisions.push(revision)
      state.forecast.push(...planning.forecast_items.map((row, index) => ({ ...clone(row), id: `proposal-item-${sequence}-${index}`, revision_id: revision.id })))
      state.writes++
      return { revision: clone(revision), reused: false }
    },
    async createLearningForecastCarryForwardProposal(args) {
      const existing = state.revisions.find((row) => row.proposal_kind === 'learning_forecast' && row.base_revision_id === args.expectedActiveRevisionId && !row.activated_at)
      if (existing?.proposal_key === args.proposalKey) return { revision: clone(existing), reused: true }
      if (existing) { const error = new Error('newer proposal exists'); error.code = '40001'; throw error }
      return this.replaceLearningForecastProposal(args)
    },
    async claimForecastMaterialization({ syllabusId, lineageId, generationInputHash }) {
      let receipt = state.receipts.find((row) => row.syllabus_id === syllabusId && row.lineage_id === lineageId)
      if (!receipt) {
        receipt = { id: `receipt-${++sequence}`, syllabus_id: syllabusId, lineage_id: lineageId, generation_input_hash: generationInputHash, lesson_key: null, status: 'generating' }
        state.receipts.push(receipt)
        return { claimed: true, receipt: clone(receipt) }
      }
      if (receipt.lesson_key) return { claimed: false, receipt: clone(receipt) }
      if (['generation_failed', 'binding_failed'].includes(receipt.status)) {
        receipt.status = 'generating'
        return { claimed: true, receipt: clone(receipt) }
      }
      return { claimed: false, receipt: clone(receipt) }
    },
    async updateForecastMaterialization(id, patch) { Object.assign(state.receipts.find((row) => row.id === id), clone(patch)) },
    async nextRevisionNumber() { return Math.max(...state.revisions.map((row) => row.revision_number || 0)) + 1 },
    async insertRevision(row) { const saved = { ...clone(row), id: `bound-${++sequence}`, activated_at: null }; state.revisions.push(saved); return clone(saved) },
    async insertForecastItems(revisionId, rows) { state.forecast.push(...rows.map((row, index) => ({ ...clone(row), id: `bound-item-${sequence}-${index}`, revision_id: revisionId }))) },
    async commitRevisionActivation({ revisionId, expectedActiveRevisionId }) {
      if (state.failCommitOnce) { state.failCommitOnce = false; const error = new Error('race'); error.code = '40001'; throw error }
      assert.equal(state.syllabus.active_revision_id, expectedActiveRevisionId)
      const revision = state.revisions.find((row) => row.id === revisionId)
      revision.activated_at = NOW.toISOString(); state.syllabus.active_revision_id = revisionId
      return clone(revision)
    },
    async deleteInactiveRevision(revisionId) { state.revisions = state.revisions.filter((row) => row.id !== revisionId); state.forecast = state.forecast.filter((row) => row.revision_id !== revisionId) },
  }
  return repository
}

test('learning forecast schema accepts first-class description and distinct origin', () => {
  const snapshot = { ...activeRevision(), forecast_items: [item({ origin: 'learning_forecast' })] }
  const validated = validateSnapshot(snapshot, { today: '2026-08-31' })
  assert.equal(validated.forecast_items[0].origin, 'learning_forecast')
  assert.equal(validated.forecast_items[0].description, 'Preserve this intent.')
})

test('no-school dates remove forecast slots before generation and change proposal identity', () => {
  const revision = activeRevision()
  const open = buildInstructionalForecastPlan({ activeRevision: revision, today: '2026-08-31' })
  const blocked = buildInstructionalForecastPlan({ activeRevision: revision, noSchoolDates: [{ date: '2026-08-31', reason: 'Holiday' }], today: '2026-08-31' })
  assert.deepEqual(open.slots.map((slot) => [slot.planned_date, slot.subject]), [['2026-08-31', 'math'], ['2026-09-01', 'science']])
  assert.deepEqual(blocked.slots.map((slot) => [slot.planned_date, slot.subject]), [['2026-09-01', 'science']])
  assert.deepEqual(blocked.unfilled_slots.map((slot) => slot.planned_date), ['2026-09-01'])
  assert.notEqual(blocked.proposal_key, open.proposal_key)
})

test('current-week forecasting ignores elapsed empty slots for a learner starting midweek', () => {
  const revision = {
    ...activeRevision(),
    effective_from: '2026-09-16',
    subjects: [{ name: 'Math' }, { name: 'Science' }, { name: 'Language Arts' }, { name: 'Social Studies' }],
    weekly_pattern: {
      monday: [{ subject: 'Math' }],
      tuesday: [{ subject: 'Science' }],
      wednesday: [{ subject: 'Language Arts' }],
      thursday: [{ subject: 'Social Studies' }],
    },
  }
  const plan = buildInstructionalForecastPlan({
    activeRevision: revision,
    forecastItems: [],
    timelineItems: [],
    reports: [],
    today: '2026-09-16',
    targetWeekStart: '2026-09-14',
  })
  assert.deepEqual(plan.slots.map((slot) => [slot.planned_date, slot.subject]), [
    ['2026-09-16', 'Language Arts'],
    ['2026-09-17', 'Social Studies'],
  ])
  assert.deepEqual(plan.unfilled_slots.map((slot) => slot.planned_date), ['2026-09-16', '2026-09-17'])
  const built = buildLearningForecastSnapshot({
    activeRevision: revision,
    plan,
    generatedItems: [
      { planning_move: 'branch', strand: 'writing and composition', title: 'Writing a Strong Paragraph', description: 'Build one focused paragraph with supporting details.' },
      { planning_move: 'branch', strand: 'geography and human-environment relationships', title: 'Reading Regional Maps', description: 'Use maps to compare regions and human-environment relationships.' },
    ],
    today: '2026-09-16',
  })
  assert.doesNotThrow(() => validateSnapshot(built.snapshot, { today: '2026-09-16', allowLegacyOrigins: true }))
  assert.deepEqual(built.additions.map((item) => item.planned_date), ['2026-09-16', '2026-09-17'])
})

test('current-week completion ignores elapsed empty slots but still requires today and future slots', () => {
  const revision = {
    ...activeRevision(),
    weekly_pattern: {
      monday: [{ subject: 'math' }],
      tuesday: [{ subject: 'science' }],
      wednesday: [{ subject: 'math' }],
      thursday: [{ subject: 'science' }],
    },
  }
  const wednesday = item({ planned_date: '2026-09-16', subject: 'math', sort_order: 0 })
  const thursday = item({ planned_date: '2026-09-17', subject: 'science', sort_order: 0, lineage_id: LINEAGE_B })
  assert.equal(instructionalWeekIsFilled({
    activeRevision: revision,
    timelineItems: [wednesday],
    weekStart: '2026-09-14',
    today: '2026-09-16',
  }), false)
  assert.equal(instructionalWeekIsFilled({
    activeRevision: revision,
    timelineItems: [wednesday, thursday],
    weekStart: '2026-09-14',
    today: '2026-09-16',
  }), true)
})
test('midweek learner with no prior lessons creates a valid current-week forecast proposal', async () => {
  const repository = forecastRepository({ forecast: [] })
  repository.state.revisions[0] = {
    ...repository.state.revisions[0],
    effective_from: '2026-09-16',
    subjects: [{ name: 'Math' }, { name: 'Science' }, { name: 'Language Arts' }, { name: 'Social Studies' }],
    weekly_pattern: {
      monday: [{ subject: 'Math' }],
      tuesday: [{ subject: 'Science' }],
      wednesday: [{ subject: 'Language Arts' }],
      thursday: [{ subject: 'Social Studies' }],
    },
  }
  const result = await createLearningForecastProposal({
    repository,
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    expectedActiveRevisionId: ACTIVE,
    reports: [],
    now: new Date('2026-09-16T16:00:00.000Z'),
    targetWeekStart: '2026-09-14',
    generateItems: async ({ slots }) => slots.map((slot) => ({
      planning_move: 'branch',
      strand: slot.subject === 'Language Arts' ? 'writing and composition' : 'geography and human-environment relationships',
      title: `${slot.subject} starting point`,
      description: `Begin age-appropriate ${slot.subject} instruction.`,
    })),
  })
  assert.equal(result.kind, 'proposal')
  assert.equal(result.reused, false)
  assert.deepEqual(result.forecast_items.map((row) => row.planned_date), ['2026-09-16', '2026-09-17'])
  assert.equal(repository.state.writes, 1)
})

test('an incomplete current-Syllabus attempt becomes a provisional Forecast carry, never a new scheduled commitment', () => {
  const revision = {
    ...activeRevision(),
    effective_from: '2026-08-01',
    weekly_pattern: { wednesday: [{ subject: 'math' }], thursday: [{ subject: 'science' }] },
  }
  const incomplete = {
    occurrence_id: 'actual:attempt-1', placement_kind: 'actual', actual_kind: 'incomplete',
    planned_date: '2026-08-20', actual_at: '2026-08-20T15:00:00Z', subject: 'math', title: 'Equivalent Fractions',
    lesson_key: 'generated/equivalent-fractions.json', requires_facilitator_carry: true,
    carry_source_occurrence_id: 'syllabus:source-1', carry_source_date: '2026-08-20',
  }
  const plan = buildInstructionalForecastPlan({ activeRevision: revision, timelineItems: [incomplete], today: '2026-08-24' })
  assert.deepEqual(plan.carry_suggestions.map((entry) => [entry.slot.planned_date, entry.lesson_key]), [
    ['2026-08-26', 'generated/equivalent-fractions.json'],
  ])
  assert.deepEqual(plan.unfilled_slots.map((slot) => [slot.planned_date, slot.subject]), [['2026-08-27', 'science']])
  const built = buildLearningForecastSnapshot({
    activeRevision: revision, plan, today: '2026-08-24',
    generatedItems: [{ planning_move: 'branch', strand: 'life science', planning_reason: '', title: 'Plant Adaptations', description: 'Compare plant adaptations.' }],
  })
  const carry = built.additions.find((entry) => forecastCarryLessonKey(entry))
  assert.equal(carry.lesson_key, null)
  assert.equal(carry.origin, 'learning_forecast')
  assert.equal(carry.metadata.learning_forecast.planning_move, 'continue')
  assert.equal(carry.metadata.learning_forecast.carry_source_occurrence_id, 'syllabus:source-1')
  assert.equal(lessonGenerationPresentation(carry).action, 'Carry lesson forward')
  assert.equal(built.additions.some((entry) => entry.planned_date === '2026-08-26' && entry.lesson_key), false)
})

test('unmaterialized learning intent exposes existing binding and generation only to facilitators', () => {
  const actions = syllabusItemActionsFor({ item: item({ origin: 'learning_forecast' }), role: 'facilitator', state: 'future_unfinished' })
  assert.deepEqual(actions, [{ id: 'use_existing', label: 'Use existing lesson' }, { id: 'materialize', label: 'Generate lesson' }])
  assert.equal(syllabusItemActionsFor({ item: item({ origin: 'learning_forecast' }), role: 'learner', state: 'future_unfinished' }).some((action) => action.id === 'use_existing'), false)
})

test('existing lesson binds an active facilitator concept without generation or a receipt', async () => {
  const repository = forecastRepository()
  repository.state.learner.grade = null
  let generatorCalls = 0
  const result = await materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: 'math/fractions.json', title: 'Canonical Fractions', subject: 'math' },
    generateLesson: async () => { generatorCalls++; throw new Error('must not generate') },
  })
  const bound = repository.state.forecast.find((row) => row.revision_id === result.syllabus.active_revision.id && row.lineage_id === LINEAGE_A)
  assert.equal(result.kind, 'existing_lesson_bound')
  assert.equal(bound.lesson_key, 'math/fractions.json')
  assert.equal(bound.title, 'Canonical Fractions')
  assert.equal(bound.subject, 'math')
  assert.equal(bound.metadata.existing_lesson_binding.selected_by, 'facilitator')
  assert.equal(bound.metadata.existing_lesson_binding.prior_concept.title, 'Educator-authored fractions')
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.receipts.length, 0)
})

test('existing lesson adopts one proposal lineage, preserves siblings, and uses canonical artifact metadata', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map((slot) => ({ title: `${slot.subject} suggestion`, description: `Prior ${slot.subject} concept.` })),
  })
  const [selected, sibling] = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  let generatorCalls = 0
  const result = await materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: `${selected.subject}/existing.json`, title: 'Canonical Existing Lesson', subject: selected.subject },
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/incorrect.json' } },
  })
  const activeItem = result.syllabus.forecast_items.find((row) => row.lineage_id === selected.lineage_id)
  assert.equal(activeItem.lesson_key, `${selected.subject}/existing.json`)
  assert.equal(activeItem.title, 'Canonical Existing Lesson')
  assert.equal(activeItem.subject, selected.subject)
  assert.equal(activeItem.metadata.existing_lesson_binding.prior_concept.description, selected.description)
  assert.deepEqual(result.syllabus.proposed_learning_forecast.forecast_items.map((row) => row.lineage_id), [sibling.lineage_id])
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.receipts.length, 0)
})

test('existing lesson cannot bypass unresolved materialization recovery before active mutation', async () => {
  const repository = forecastRepository()
  repository.state.receipts.push({ id: 'receipt-recovery', syllabus_id: SYLLABUS, lineage_id: LINEAGE_A, lesson_key: null, status: 'recovery_required' })
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: 'math/fractions.json', title: 'Fractions', subject: 'math' },
    generateLesson: async () => { generatorCalls++ },
  }), { code: 'MATERIALIZATION_RECOVERY_REQUIRED' })
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(repository.state.writes, 0)
  assert.equal(generatorCalls, 0)
})

test('proposal existing lesson recovery rejection precedes adoption and sibling carry-forward', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map((slot) => ({ title: `${slot.subject} proposal`, description: `Exact ${slot.subject} proposal.` })),
  })
  const selected = proposal.forecast_items.find((row) => row.origin === 'learning_forecast')
  repository.state.receipts.push({ id: 'proposal-recovery', syllabus_id: SYLLABUS, lineage_id: selected.lineage_id, lesson_key: null, status: 'recovery_required' })
  const before = {
    activeRevisionId: repository.state.syllabus.active_revision_id,
    writes: repository.state.writes,
    revisionCount: repository.state.revisions.length,
    proposalActivatedAt: repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at,
  }
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: 'math/existing.json', title: 'Existing Lesson', subject: 'math' },
    generateLesson: async () => { generatorCalls++ },
  }), { code: 'MATERIALIZATION_RECOVERY_REQUIRED' })
  assert.equal(repository.state.syllabus.active_revision_id, before.activeRevisionId)
  assert.equal(repository.state.writes, before.writes)
  assert.equal(repository.state.revisions.length, before.revisionCount)
  assert.equal(repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at, before.proposalActivatedAt)
  assert.equal((await repository.findLatestLearningForecastProposal(SYLLABUS, ACTIVE)).id, proposal.proposal_revision.id)
  assert.equal(repository.state.revisions.filter((row) => row.base_revision_id !== ACTIVE && row.proposal_kind === 'learning_forecast').length, 0)
  assert.equal(generatorCalls, 0)
})

test('same-key bound receipt permits existing binding without creating another receipt', async () => {
  const repository = forecastRepository()
  repository.state.receipts.push({ id: 'bound-same', syllabus_id: SYLLABUS, lineage_id: LINEAGE_A, lesson_key: 'math/fractions.json', status: 'bound' })
  let generatorCalls = 0
  const result = await materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: 'math/fractions.json', title: 'Fractions', subject: 'math' },
    generateLesson: async () => { generatorCalls++ },
  })
  assert.equal(result.lesson_key, 'math/fractions.json')
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(generatorCalls, 0)
})

test('different-key bound receipt cannot retarget an existing lesson occurrence', async () => {
  const repository = forecastRepository()
  repository.state.receipts.push({ id: 'bound-other', syllabus_id: SYLLABUS, lineage_id: LINEAGE_A, lesson_key: 'math/original.json', status: 'bound' })
  const beforeRevisionCount = repository.state.revisions.length
  await assert.rejects(materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, now: NOW, setInferenceSuppressed: preserveInferenceSuppression,
    existingLesson: { lessonKey: 'math/replacement.json', title: 'Replacement', subject: 'math' },
    generateLesson: async () => { throw new Error('must not generate') },
  }), { code: 'MATERIALIZATION_RECOVERY_REQUIRED' })
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(repository.state.revisions.length, beforeRevisionCount)
  assert.equal(repository.state.forecast[0].lesson_key, null)
})

test('weekly pattern owns rolling-week slot count and snapshot preserves existing intent', () => {
  const active = activeRevision()
  const slots = instructionalSlotsForWeek(active.weekly_pattern, '2026-09-07')
  assert.deepEqual(slots.map(({ planned_date, subject }) => ({ planned_date, subject })), [
    { planned_date: '2026-09-07', subject: 'math' }, { planned_date: '2026-09-08', subject: 'science' },
  ])
  const existing = item({ planned_date: '2026-08-31' })
  const plan = buildInstructionalForecastPlan({ activeRevision: active, forecastItems: [existing], timelineItems: [existing], reports: evidence(), today: '2026-08-31' })
  assert.deepEqual(plan.unfilled_slots.map((slot) => slot.subject), ['science'])
  assert.equal(JSON.stringify(plan.evidence_context).includes('SECRET RAW TRANSCRIPT'), false)
  assert.equal(JSON.stringify(plan.evidence_context).includes('events'), false)
  const built = buildLearningForecastSnapshot({ activeRevision: active, forecastItems: [existing], plan, generatedItems: [{ title: 'Energy transfer', description: 'Trace energy through a simple system.' }], today: '2026-08-31' })
  assert.equal(built.snapshot.forecast_items.find((row) => row.lineage_id === LINEAGE_A).title, existing.title)
  assert.equal(built.additions[0].origin, 'learning_forecast')
  assert.equal(built.additions[0].description, 'Trace energy through a simple system.')
})

test('an unusual eight-lesson week never rewrites a four-day recurring forecast pattern', () => {
  const recurring = {
    ...activeRevision(),
    id: 'four-day-revision',
    subjects: [
      { name: 'math' },
      { name: 'language arts' },
      { name: 'science' },
      { name: 'social studies' },
    ],
    weekly_pattern: {
      sunday: [],
      monday: [{ subject: 'math' }],
      tuesday: [{ subject: 'language arts' }],
      wednesday: [{ subject: 'science' }],
      thursday: [{ subject: 'social studies' }],
      friday: [],
      saturday: [],
    },
  }
  const unusualCurrentWeek = [
    ['2026-09-08', 'math', 0],
    ['2026-09-08', 'math', 1],
    ['2026-09-09', 'science', 0],
    ['2026-09-09', 'science', 1],
    ['2026-09-10', 'language arts', 0],
    ['2026-09-10', 'language arts', 1],
    ['2026-09-11', 'social studies', 0],
    ['2026-09-11', 'social studies', 1],
  ].map(([planned_date, subject, sort_order], index) => ({
    occurrence_id: `catch-up-${index}`,
    planned_date,
    subject,
    sort_order,
    lesson_key: `generated/catch-up-${index}.json`,
  }))
  const plan = buildInstructionalForecastPlan({
    activeRevision: recurring,
    forecastItems: [],
    timelineItems: unusualCurrentWeek,
    reports: [],
    today: '2026-09-10',
    targetWeekStart: '2026-09-14',
  })
  assert.deepEqual(plan.slots.map(({ planned_date, subject, sort_order }) => ({ planned_date, subject, sort_order })), [
    { planned_date: '2026-09-14', subject: 'math', sort_order: 0 },
    { planned_date: '2026-09-15', subject: 'language arts', sort_order: 0 },
    { planned_date: '2026-09-16', subject: 'science', sort_order: 0 },
    { planned_date: '2026-09-17', subject: 'social studies', sort_order: 0 },
  ])
  assert.equal(plan.slots.some((slot) => slot.planned_date === '2026-09-18'), false)
  assert.deepEqual(plan.unfilled_slots.map(slot => slot.planned_date), ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'])
  assert.deepEqual(recurring.weekly_pattern.friday, [])
})
test('production facilitator evidence projects deterministic learning summary without raw authority inputs', () => {
  const report = aggregateFacilitatorEvidenceSession({
    trackedSession: { id: 'real-session', lesson_id: 'math/fractions.json', lesson_title: 'Fractions', subject: 'math', ended_at: '2026-08-28T13:00:00Z' },
    evidenceSession: { session_id: 'real-session', lesson_key: 'math/fractions.json', mastery_protocol_version: 'independent-mastery-v1', retention_protocol_version: 'retention-v1', evidence_status: 'complete' },
    events: [{
      event_type: 'mastery_check_result', event_sequence: 1, occurred_at: '2026-08-28T12:00:00.000Z', concept_id: 'equivalent-fractions',
      stable_item_id: 'fraction-item', item_exposure_id: 'fraction-exposure', assessment_role: 'conversational_mastery_opportunity',
      mastery_outcome: 'independent_success', mastery_check_id: 'fraction-check', mastery_protocol_version: 'independent-mastery-v1',
      payload: { qualification: { interaction_model: 'webb_conversation', webb_classification: { coverage: 'covered', comprehension: 'demonstrated', mastery: 'mastered', retention: 'not_measured' } }, transcript: 'SECRET' },
    }],
  })
  assert.equal(report.learning_summary.headline, report.independent_evidence.label)
  assert.equal(report.learning_summary.narrative, report.independent_evidence.detail)
  const projected = instructionalEvidenceContext([report, ...Array.from({ length: 20 }, () => report)])
  assert.equal(projected.length, 12)
  assert.equal(projected[0].learning_summary.headline, report.independent_evidence.label)
  assert.deepEqual(Object.keys(projected[0]).sort(), ['baseline', 'completeness', 'independent', 'learning_summary', 'lesson', 'report_version', 'retention'])
  assert.doesNotMatch(JSON.stringify(projected), /SECRET|events|transcript|medal|score/i)
})

test('model output cannot recast Slate follow-up work as instructional lessons', () => {
  const active = activeRevision()
  const plan = buildInstructionalForecastPlan({ activeRevision: active, forecastItems: [], timelineItems: [], reports: evidence(), today: '2026-08-31' })
  assert.throws(() => buildLearningForecastSnapshot({
    activeRevision: active, forecastItems: [], plan,
    generatedItems: plan.unfilled_slots.map(() => ({ title: 'Weekly Review', description: 'Run a retention check.' })),
    today: '2026-08-31',
  }), /authority boundary/)
})

test('a filled prior week does not advance the forecast until its lessons have learner evidence', async () => {
  const repository = forecastRepository({ forecast: [item({ planned_date: '2026-08-31' })] })
  let modelCalls = 0
  const generateItems = async ({ slots }) => { modelCalls++; return slots.map((slot) => ({ title: `${slot.subject} direction`, description: `Plan ${slot.subject} deliberately.`, planning_move: 'branch', strand: 'physical science' })) }
  const invoke = (targetWeekStart, automatic = false) => createLearningForecastProposal({ repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE, reports: evidence(), generateItems, now: NOW, targetWeekStart, automatic })
  const first = await invoke('2026-08-31')
  assert.equal(first.reused, false)
  const second = await invoke('2026-08-31')
  assert.equal(second.reused, true)
  assert.equal(modelCalls, 1)
  const blocked = await invoke('2026-09-07', true)
  assert.equal(blocked.kind, 'no_action')
  assert.equal(blocked.reason, 'prior_week_evidence_open')
  assert.equal(modelCalls, 1)
  assert.equal(repository.state.revisions.filter((row) => row.proposal_kind === 'learning_forecast' && !row.activated_at).length, 1)
})

test('automatic current-week refresh does not roll forward on calendar occupancy alone', async () => {
  const repository = forecastRepository({
    forecast: [
      item({
        id: 'current-math',
        lineage_id: LINEAGE_A,
        planned_date: '2026-08-31',
        subject: 'math',
        lesson_key: 'math/current.json',
      }),
      item({
        id: 'current-science',
        lineage_id: LINEAGE_B,
        planned_date: '2026-09-01',
        subject: 'science',
        lesson_key: 'science/current.json',
      }),
    ],
  })
  let calls = 0
  const generateItems = async ({ slots }) => {
    calls++
    return slots.map((slot) => ({
      title: `${slot.subject} next direction`,
      description: `Teach the next ${slot.subject} lesson.`,
    }))
  }

  const result = await createLearningForecastProposal({
    repository,
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    expectedActiveRevisionId: ACTIVE,
    reports: [],
    generateItems,
    now: NOW,
    targetWeekStart: '2026-08-31',
    automatic: true,
  })

  assert.equal(result.kind, 'no_action')
  assert.equal(result.target_week_start, '2026-08-31')
  assert.equal(calls, 0)
})

test('automatic next-week forecasting waits for prior-week coverage and farther weeks require confirmation', async () => {
  const openRepository = forecastRepository({ forecast: [item({ planned_date: '2026-08-31', subject: 'math', lesson_key: 'math/current.json' })] })
  let calls = 0
  const generateItems = async ({ slots }) => { calls++; return slots.map((slot) => ({ title: `${slot.subject} idea`, description: `Teach ${slot.subject}.` })) }
  const blocked = await createLearningForecastProposal({ repository: openRepository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE, reports: [], generateItems, now: NOW, targetWeekStart: '2026-09-07', automatic: true })
  assert.equal(blocked.kind, 'no_action')
  assert.equal(blocked.reason, 'prior_week_evidence_open')
  assert.equal(calls, 0)

  await assert.rejects(createLearningForecastProposal({ repository: openRepository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE, reports: [], generateItems, now: NOW, targetWeekStart: '2026-09-14', automatic: true }), { code: 'FORECAST_CONFIRMATION_REQUIRED' })
  const manual = await createLearningForecastProposal({ repository: openRepository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE, reports: [], generateItems, now: NOW, targetWeekStart: '2026-09-14', automatic: false })
  assert.equal(manual.kind, 'proposal')
  assert.equal(manual.target_week_start, '2026-09-14')
  assert.equal(calls, 1)
})

test('explicit proposal activation preserves learning origin and description', async () => {
  const repository = forecastRepository()
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map(() => ({ title: 'Energy transfer', description: 'Trace energy through a simple system.' })),
  })
  const activated = await activateProposedSyllabus({ repository, facilitatorId: FACILITATOR, learnerId: LEARNER, proposalRevisionId: proposal.proposal_revision.id, expectedActiveRevisionId: ACTIVE, now: NOW, today: '2026-08-31' })
  const forecast = activated.forecast_items.find((row) => row.origin === 'learning_forecast')
  assert.equal(forecast.description, 'Trace energy through a simple system.')
  assert.notEqual(activated.syllabus.active_revision_id, proposal.proposal_revision.id)
  assert.equal(repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at, null)
})

test('a still-current learning forecast is accepted days later through a fresh local-date revision', async () => {
  const repository = forecastRepository({ forecast: [] })
  repository.state.revisions[0].weekly_pattern.thursday = [{ subject: 'science' }]
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map((slot) => ({ title: `${slot.subject} progression`, description: `Advance the ${slot.subject} sequence.` })),
  })
  const accepted = await activateProposedSyllabus({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, expectedActiveRevisionId: ACTIVE,
    now: new Date('2026-09-03T14:00:00.000Z'), today: '2026-09-03',
  })
  assert.equal(accepted.active_revision.effective_from, '2026-09-03')
  assert.ok(accepted.forecast_items.some(row => row.planned_date === '2026-09-03'))
  assert.notEqual(accepted.active_revision.id, proposal.proposal_revision.id)
  assert.equal(repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at, null)
})

test('legacy mastery proposals cannot be activated through the current proposal path', async () => {
  const repository = forecastRepository()
  const mastery = {
    ...activeRevision(), id: 'mastery-proposal', revision_number: 2, base_revision_id: ACTIVE,
    effective_from: '2026-08-31', activated_at: null, proposal_kind: 'mastery_reforecast', proposal_key: 'mastery-key',
  }
  repository.state.revisions.push(mastery)
  repository.state.forecast.push(item({ id: 'mastery-item', revision_id: mastery.id, origin: 'mastery_reforecast', item_type: 'review' }))
  await assert.rejects(activateProposedSyllabus({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: mastery.id, expectedActiveRevisionId: ACTIVE,
    now: new Date('2026-09-03T14:00:00.000Z'), today: '2026-09-03',
  }), { code: 'PROPOSAL_KIND_RETIRED' })
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
})

test('materializing one proposed lineage adopts only that concept and leaves siblings inactive', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map(() => ({ title: 'Repeated title', description: 'A distinct conceptual progression.' })),
  })
  const proposedConcepts = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  assert.equal(proposedConcepts.length, 2)
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  const selected = proposedConcepts[1]
  const later = new Date('2026-09-01T14:00:00.000Z')
  let generatorCalls = 0
  const materialized = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: later,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/selected.json' } },
  })
  const finalItems = repository.state.forecast.filter((row) => row.revision_id === materialized.syllabus.active_revision.id)
  assert.deepEqual(finalItems.map((row) => row.lineage_id), [selected.lineage_id])
  assert.equal(finalItems[0].lesson_key, 'generated/selected.json')
  const originalProposalItems = repository.state.forecast.filter((row) => row.revision_id === proposal.proposal_revision.id && row.origin === 'learning_forecast')
  assert.equal(originalProposalItems.length, 2)
  assert.equal(repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at, null)
  const sibling = proposedConcepts.find((row) => row.lineage_id !== selected.lineage_id)
  assert.equal(finalItems.some((row) => row.lineage_id === sibling.lineage_id), false)
  const retry = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: selected.lineage_id,
    expectedActiveRevisionId: materialized.syllabus.active_revision.id, now: later,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/duplicate.json' } },
  })
  assert.equal(retry.lesson_key, 'generated/selected.json')
  assert.equal(generatorCalls, 1)
})

test('X then Y materialization carries exact remaining siblings forward and exhausts with whole adoption', async () => {
  const repository = forecastRepository({ forecast: [] })
  const active = repository.state.revisions.find((row) => row.id === ACTIVE)
  active.subjects.push({ name: 'language arts' })
  active.weekly_pattern.wednesday = [{ subject: 'language arts' }]
  let forecastModelCalls = 0
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => {
      forecastModelCalls++
      return slots.map((slot, index) => ({ title: `Concept ${index + 1}`, description: `Exact ${slot.subject} description ${index + 1}.` }))
    },
  })
  const [x, y, z] = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  assert.equal(forecastModelCalls, 1)
  const originalEvidence = structuredClone(repository.state.forecast.filter((row) => row.revision_id === proposal.proposal_revision.id))
  const exactConcept = ({ lineage_id, title, description, subject, planned_date }) => ({ lineage_id, title, description, subject, planned_date })
  let lessonGeneratorCalls = 0

  const afterX = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: x.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => { lessonGeneratorCalls++; return { lessonKey: 'generated/x.json' } },
  })
  const activeAfterX = repository.state.forecast.filter((row) => row.revision_id === afterX.syllabus.active_revision.id)
  assert.deepEqual(activeAfterX.map((row) => row.lineage_id), [x.lineage_id])
  assert.equal(activeAfterX[0].lesson_key, 'generated/x.json')
  assert.deepEqual(repository.state.forecast.filter((row) => row.revision_id === proposal.proposal_revision.id), originalEvidence)
  const p2 = afterX.syllabus.proposed_learning_forecast
  assert.equal(p2.revision.base_revision_id, afterX.syllabus.active_revision.id)
  assert.deepEqual(p2.forecast_items.map(exactConcept), [y, z].map(exactConcept))
  assert.match(p2.revision.proposal_key, /^learning-forecast-rebase-v1:/)
  assert.equal(p2.revision.legacy_provenance.learning_forecast_rebase.root_source_proposal_revision_id, proposal.proposal_revision.id)

  await assert.rejects(adoptLearningForecastLineage({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: y.lineage_id,
    expectedActiveRevisionId: afterX.syllabus.active_revision.id, now: NOW, today: '2026-08-31',
  }), { code: 'FORECAST_PROPOSAL_STALE' })

  const afterY = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: p2.revision.id, lineageId: y.lineage_id,
    expectedActiveRevisionId: afterX.syllabus.active_revision.id, now: NOW,
    generateLesson: async () => { lessonGeneratorCalls++; return { lessonKey: 'generated/y.json' } },
  })
  const activeAfterY = repository.state.forecast.filter((row) => row.revision_id === afterY.syllabus.active_revision.id)
  assert.deepEqual(activeAfterY.map((row) => [row.lineage_id, row.lesson_key]), [
    [x.lineage_id, 'generated/x.json'],
    [y.lineage_id, 'generated/y.json'],
  ])
  const p3 = afterY.syllabus.proposed_learning_forecast
  assert.equal(p3.revision.base_revision_id, afterY.syllabus.active_revision.id)
  assert.deepEqual(p3.forecast_items.map(exactConcept), [exactConcept(z)])
  assert.equal(forecastModelCalls, 1)
  assert.equal(lessonGeneratorCalls, 2)

  const exhausted = await activateProposedSyllabus({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: p3.revision.id, expectedActiveRevisionId: afterY.syllabus.active_revision.id,
    now: NOW, today: '2026-08-31',
  })
  assert.deepEqual(exhausted.forecast_items.map((row) => row.lineage_id), [x.lineage_id, y.lineage_id, z.lineage_id])
  assert.equal(await repository.findLatestLearningForecastProposal(SYLLABUS, exhausted.active_revision.id), null)
  assert.equal(forecastModelCalls, 1)
})

test('carry-forward drops a sibling that conflicts with active educator intent', async () => {
  const repository = forecastRepository()
  const proposal = {
    ...activeRevision(), id: 'conflicting-proposal', revision_number: 2, base_revision_id: ACTIVE,
    activated_at: null, proposal_kind: 'learning_forecast', proposal_key: 'conflicting-source',
  }
  repository.state.revisions.push(proposal)
  repository.state.forecast.push(
    item({ id: 'selected', revision_id: proposal.id, lineage_id: LINEAGE_B, planned_date: '2026-09-08', subject: 'science', title: 'Selected science', description: 'Adopt this one.', origin: 'learning_forecast' }),
    item({ id: 'conflict', revision_id: proposal.id, lineage_id: LINEAGE_C, title: 'Conflicting AI math', description: 'Must not replace educator intent.', origin: 'learning_forecast' }),
  )
  const adopted = await adoptLearningForecastLineage({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.id, lineageId: LINEAGE_B, expectedActiveRevisionId: ACTIVE,
    now: NOW, today: '2026-08-31',
  })
  assert.equal(adopted.carry_forward.status, 'exhausted')
  const activeItems = repository.state.forecast.filter((row) => row.revision_id === adopted.active_revision.id)
  assert.equal(activeItems.find((row) => row.lineage_id === LINEAGE_A).title, 'Educator-authored fractions')
  assert.equal(activeItems.some((row) => row.lineage_id === LINEAGE_C), false)
  assert.equal(await repository.findLatestLearningForecastProposal(SYLLABUS, adopted.active_revision.id), null)
})

test('a superseded learning proposal cannot adopt or carry a lineage into authority', async () => {
  const repository = forecastRepository({ forecast: [] })
  const older = { ...activeRevision(), id: 'older-learning', revision_number: 2, base_revision_id: ACTIVE, activated_at: null, proposal_kind: 'learning_forecast', proposal_key: 'older-key' }
  const newer = { ...activeRevision(), id: 'newer-learning', revision_number: 3, base_revision_id: ACTIVE, activated_at: null, proposal_kind: 'learning_forecast', proposal_key: 'newer-key' }
  repository.state.revisions.push(older, newer)
  repository.state.forecast.push(
    item({ id: 'older-item', revision_id: older.id, origin: 'learning_forecast' }),
    item({ id: 'newer-item', revision_id: newer.id, lineage_id: LINEAGE_B, origin: 'learning_forecast' }),
  )
  await assert.rejects(adoptLearningForecastLineage({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: older.id, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE,
    now: NOW, today: '2026-08-31',
  }), { code: 'PROPOSAL_SUPERSEDED' })
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(repository.state.writes, 0)
})

test('generation failure leaves multi-sibling carry-forward current and independently actionable', async () => {
  const repository = forecastRepository({ forecast: [] })
  const active = repository.state.revisions.find((row) => row.id === ACTIVE)
  active.subjects.push({ name: 'language arts' })
  active.weekly_pattern.wednesday = [{ subject: 'language arts' }]
  let forecastModelCalls = 0
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => {
      forecastModelCalls++
      return slots.map((slot, index) => ({ title: `Failure concept ${index}`, description: `Preserve ${slot.subject} ${index}.` }))
    },
  })
  const [x, y, z] = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  const exact = ({ lineage_id, title, description, subject, planned_date, metadata }) => ({ lineage_id, title, description, subject, planned_date, metadata })
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: x.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => { generatorCalls++; throw new Error('generator offline') },
  }), { code: 'MATERIALIZATION_GENERATION_FAILED' })

  const activeBId = repository.state.syllabus.active_revision_id
  const activeB = repository.state.forecast.filter((row) => row.revision_id === activeBId)
  assert.deepEqual(activeB.map((row) => [row.lineage_id, row.lesson_key]), [[x.lineage_id, null]])
  const p2 = await repository.findLatestLearningForecastProposal(SYLLABUS, activeBId)
  assert.ok(p2)
  assert.deepEqual((await repository.listForecastItems(p2.id)).map(exact), [y, z].map(exact))
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(repository.state.receipts[0].status, 'generation_failed')
  assert.equal(generatorCalls, 1)
  assert.equal(forecastModelCalls, 1)

  const actedOnY = await adoptLearningForecastLineage({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: p2.id, lineageId: y.lineage_id, expectedActiveRevisionId: activeBId,
    now: NOW, today: '2026-08-31',
  })
  assert.deepEqual(actedOnY.forecast_items.map((row) => row.lineage_id), [x.lineage_id, y.lineage_id])
  assert.deepEqual(actedOnY.carry_forward.forecast_items.map(exact), [exact(z)])
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(generatorCalls, 1)
  assert.equal(forecastModelCalls, 1)
})

test('PIN-authorized out-of-pattern occurrence binds an existing generated artifact without reauthorizing placement', async () => {
  const repository = forecastRepository({ forecast: [item({
    origin: 'facilitator',
    planned_date: '2026-09-02',
    subject: 'science',
    sort_order: 1,
    title: 'Circulatory System',
    metadata: { facilitator_planning: { version: 1, action: 'created_day', active_revision_id: ACTIVE } },
  })] })
  const receipt = {
    id: 'capacity-retry-receipt',
    syllabus_id: SYLLABUS,
    lineage_id: LINEAGE_A,
    lesson_key: 'generated/circulatory-system.json',
    status: 'binding_failed',
    generation_input_hash: '',
  }
  repository.state.receipts.push(receipt)
  repository.claimForecastMaterialization = async ({ generationInputHash }) => {
    receipt.generation_input_hash = generationInputHash
    return { claimed: false, receipt: structuredClone(receipt) }
  }
  let generatorCalls = 0
  const result = await materializeForecastOccurrence({
    repository,
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE,
    now: NOW,
    setInferenceSuppressed: preserveInferenceSuppression,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/duplicate.json' } },
  })
  const bound = result.syllabus.forecast_items.find((row) => row.lineage_id === LINEAGE_A)
  assert.equal(generatorCalls, 0)
  assert.equal(result.reused, true)
  assert.equal(bound.lesson_key, 'generated/circulatory-system.json')
  assert.equal(bound.planned_date, '2026-09-02')
  assert.equal(bound.subject, 'science')
  assert.equal(bound.sort_order, 1)
  assert.equal(repository.state.receipts[0].status, 'bound')
})

test('existing-lesson binding that changes subject still enforces weekly-pattern capacity', async () => {
  const repository = forecastRepository({ forecast: [item({
    origin: 'facilitator',
    planned_date: '2026-09-01',
    subject: 'science',
    sort_order: 0,
  })] })
  await assert.rejects(materializeForecastOccurrence({
    repository,
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE,
    existingLesson: { lessonKey: 'math/existing.json', title: 'Existing Math Lesson', subject: 'math' },
    now: NOW,
    setInferenceSuppressed: preserveInferenceSuppression,
    generateLesson: async () => { throw new Error('must not generate') },
  }), { code: 'SYLLABUS_CAPACITY_PIN_REQUIRED' })
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
})
test('binding failure keeps B-based siblings current and retry reuses artifact before rebasing onto C', async () => {
  const repository = forecastRepository({ forecast: [] })
  const active = repository.state.revisions.find((row) => row.id === ACTIVE)
  active.subjects.push({ name: 'language arts' })
  active.weekly_pattern.wednesday = [{ subject: 'language arts' }]
  let forecastModelCalls = 0
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => {
      forecastModelCalls++
      return slots.map((slot, index) => ({ title: `Binding concept ${index}`, description: `Preserve ${slot.subject} binding ${index}.` }))
    },
  })
  const [x, y, z] = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  const exact = ({ lineage_id, title, description, subject, planned_date, metadata }) => ({ lineage_id, title, description, subject, planned_date, metadata })
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: x.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => {
      generatorCalls++
      repository.state.failCommitOnce = true
      return { lessonKey: 'generated/retry-x.json' }
    },
  }), { code: 'ACTIVATION_CONFLICT' })

  const activeBId = repository.state.syllabus.active_revision_id
  const activeB = repository.state.forecast.filter((row) => row.revision_id === activeBId)
  assert.deepEqual(activeB.map((row) => [row.lineage_id, row.lesson_key]), [[x.lineage_id, null]])
  const p2 = await repository.findLatestLearningForecastProposal(SYLLABUS, activeBId)
  assert.ok(p2)
  assert.deepEqual((await repository.listForecastItems(p2.id)).map(exact), [y, z].map(exact))
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(repository.state.receipts[0].lesson_key, 'generated/retry-x.json')
  assert.equal(repository.state.receipts[0].status, 'binding_failed')

  const retried = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    lineageId: x.lineage_id, expectedActiveRevisionId: activeBId, now: NOW,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/duplicate.json' } },
  })
  assert.equal(retried.reused, true)
  assert.equal(retried.lesson_key, 'generated/retry-x.json')
  assert.equal(generatorCalls, 1)
  assert.equal(forecastModelCalls, 1)
  const activeCId = retried.syllabus.active_revision.id
  assert.notEqual(activeCId, activeBId)
  assert.equal(retried.syllabus.forecast_items.find((row) => row.lineage_id === x.lineage_id).lesson_key, 'generated/retry-x.json')
  const p3 = retried.syllabus.proposed_learning_forecast
  assert.equal(p3.revision.base_revision_id, activeCId)
  assert.deepEqual(p3.forecast_items.map(exact), [y, z].map(exact))
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(repository.state.receipts[0].status, 'bound')
})

test('failed first post-adoption carry preserves adoption and reconstructs without generation', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map((slot) => ({ title: `${slot.subject} concept`, description: `Exact ${slot.subject} concept.` })),
  })
  const [selected, sibling] = proposal.forecast_items.filter((row) => row.origin === 'learning_forecast')
  const createCarry = repository.createLearningForecastCarryForwardProposal
  repository.createLearningForecastCarryForwardProposal = async () => { throw new Error('temporary write failure') }
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW, today: '2026-08-31',
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/must-not-run.json' } },
  }), { code: 'FORECAST_CARRY_FORWARD_FAILED' })
  const adoptedRevisionId = repository.state.syllabus.active_revision_id
  const adoptedItems = repository.state.forecast.filter((row) => row.revision_id === adoptedRevisionId)
  assert.deepEqual(adoptedItems.map((row) => [row.lineage_id, row.lesson_key]), [[selected.lineage_id, null]])
  assert.equal(await repository.findLatestLearningForecastProposal(SYLLABUS, adoptedRevisionId), null)
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.receipts.length, 0)
  repository.createLearningForecastCarryForwardProposal = createCarry
  const reconstructedResult = await reconstructForecastCarryForward({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    sourceProposalRevisionId: proposal.proposal_revision.id,
    expectedActiveRevisionId: adoptedRevisionId, now: NOW,
  })
  const reconstructed = reconstructedResult.carry_forward
  assert.equal(reconstructed.status, 'created')
  assert.deepEqual(reconstructed.forecast_items.map((row) => row.lineage_id), [sibling.lineage_id])
  const repeatedResult = await reconstructForecastCarryForward({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    sourceProposalRevisionId: proposal.proposal_revision.id,
    expectedActiveRevisionId: adoptedRevisionId, now: NOW,
  })
  const repeated = repeatedResult.carry_forward
  assert.equal(repeated.status, 'reused')
  assert.equal(repository.state.revisions.filter((row) => row.base_revision_id === adoptedRevisionId && row.proposal_kind === 'learning_forecast').length, 1)
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.receipts.length, 0)
})

test('materialization binds canonical lesson key to exact lineage and timeline has no inferred duplicate', async () => {
  const repository = forecastRepository({ forecast: [
    item({ origin: 'learning_forecast', title: 'Repeated title' }),
    item({ id: 'item-b', lineage_id: LINEAGE_B, planned_date: '2026-09-08', subject: 'science', origin: 'learning_forecast', title: 'Repeated title' }),
  ] })
  let generatorCalls = 0
  const result = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_B,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/repeated_title.json' } },
  })
  assert.equal(generatorCalls, 1)
  const bound = repository.state.forecast.filter((row) => row.revision_id === result.syllabus.active_revision.id)
  assert.equal(bound.find((row) => row.lineage_id === LINEAGE_B).lesson_key, 'generated/repeated_title.json')
  assert.equal(bound.find((row) => row.lineage_id === LINEAGE_A).lesson_key, null)
  const timeline = composeSyllabusLessonTimeline({ activeRevision: result.syllabus.active_revision, forecastItems: bound, associations: [{ lesson_key: 'generated/repeated_title.json', learner_id: LEARNER, readiness_state: 'draft' }], today: '2026-08-31' })
  assert.equal(timeline.filter((row) => row.lesson_key === 'generated/repeated_title.json').length, 1)
})

test('generation failure preserves planned concept and successful binding retry reuses artifact', async () => {
  const failed = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  await assert.rejects(materializeForecastOccurrence({ repository: failed, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW, generateLesson: async () => { throw new Error('offline') }, setInferenceSuppressed: preserveInferenceSuppression }), { code: 'MATERIALIZATION_GENERATION_FAILED' })
  assert.equal(failed.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(failed.state.forecast[0].lesson_key, null)

  const retry = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  retry.state.failCommitOnce = true
  let calls = 0
  await assert.rejects(materializeForecastOccurrence({ repository: retry, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW, generateLesson: async () => { calls++; return { lessonKey: 'generated/fractions.json' } }, setInferenceSuppressed: preserveInferenceSuppression }), { code: 'ACTIVATION_CONFLICT' })
  const repaired = await materializeForecastOccurrence({ repository: retry, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW, generateLesson: async () => { calls++; return { lessonKey: 'generated/duplicate.json' } }, setInferenceSuppressed: preserveInferenceSuppression })
  assert.equal(calls, 1)
  assert.equal(repaired.lesson_key, 'generated/fractions.json')
})

test('a generating receipt retry is recovery-only and binds the exact recovered artifact', async () => {
  const repository = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  repository.claimForecastMaterialization = async ({ syllabusId, lineageId, generationInputHash }) => {
    const receipt = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', syllabus_id: syllabusId, lineage_id: lineageId, generation_input_hash: generationInputHash, lesson_key: null, status: 'generating' }
    repository.state.receipts.push(receipt)
    return { claimed: false, receipt: structuredClone(receipt) }
  }
  let recoveryCalls = 0
  const result = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async ({ materializationOperation }) => {
      recoveryCalls++
      assert.equal(materializationOperation.recoverOnly, true)
      assert.equal(materializationOperation.lineageId, LINEAGE_A)
      return { lessonKey: 'generated/syllabus-materialization-dddddddd-dddd-4ddd-8ddd-dddddddddddd.json', recovered: true }
    },
  })
  assert.equal(recoveryCalls, 1)
  assert.equal(result.lesson_key, 'generated/syllabus-materialization-dddddddd-dddd-4ddd-8ddd-dddddddddddd.json')
  assert.equal(repository.state.receipts[0].status, 'bound')
})

test('true materialization ambiguity enters recovery-required without blind regeneration', async () => {
  const repository = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  repository.claimForecastMaterialization = async ({ syllabusId, lineageId, generationInputHash }) => {
    const receipt = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', syllabus_id: syllabusId, lineage_id: lineageId, generation_input_hash: generationInputHash, lesson_key: null, status: 'generating' }
    repository.state.receipts.push(receipt)
    return { claimed: false, receipt: structuredClone(receipt) }
  }
  let attempts = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async ({ materializationOperation }) => {
      attempts++
      assert.equal(materializationOperation.recoverOnly, true)
      throw Object.assign(new Error('No exact artifact exists at the deterministic path.'), { code: 'MATERIALIZATION_RECOVERY_REQUIRED', operation: { id: materializationOperation.id, lineageId: LINEAGE_A } })
    },
  }), { code: 'MATERIALIZATION_RECOVERY_REQUIRED' })
  assert.equal(attempts, 1)
  assert.equal(repository.state.receipts[0].status, 'recovery_required')
  assert.equal(repository.state.receipts[0].lesson_key, null)
})

test('facilitator retry reclaims an interrupted generation and produces a reviewable draft', async () => {
  const repository = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  const receiptId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  repository.claimForecastMaterialization = async ({ syllabusId, lineageId, generationInputHash }) => {
    const existing = repository.state.receipts.find((row) => row.id === receiptId)
    if (existing) return { claimed: false, receipt: structuredClone(existing) }
    const receipt = { id: receiptId, syllabus_id: syllabusId, lineage_id: lineageId, generation_input_hash: generationInputHash, lesson_key: null, status: 'recovery_required' }
    repository.state.receipts.push(receipt)
    return { claimed: false, receipt: structuredClone(receipt) }
  }
  let claims = 0
  repository.claimRecoveryMaterialization = async (id) => {
    claims++
    const receipt = repository.state.receipts.find((row) => row.id === id)
    if (receipt?.status !== 'recovery_required') return false
    receipt.status = 'generating'
    return true
  }
  const result = await materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, retryRecovery: true, now: NOW,
    generateLesson: async ({ materializationOperation }) => {
      assert.equal(materializationOperation.recoverOnly, false)
      return { lessonKey: 'generated/syllabus-materialization-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.json' }
    },
  })
  assert.equal(claims, 1)
  assert.equal(result.lesson_key, 'generated/syllabus-materialization-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.json')
  assert.equal(repository.state.receipts[0].status, 'bound')
})

test('retry replaces only an unbound interrupted receipt when generation instructions changed', async () => {
  const repository = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  const obsolete = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', syllabus_id: SYLLABUS,
    lineage_id: LINEAGE_A, generation_input_hash: 'outdated', lesson_key: null, status: 'recovery_required' }
  repository.state.receipts.push(obsolete)
  repository.claimForecastMaterialization = async () => ({ claimed: false, receipt: structuredClone(repository.state.receipts[0]) })
  let replaced = false
  repository.restartChangedMaterialization = async (receipt, hash) => {
    assert.equal(receipt.id, obsolete.id)
    replaced = true
    const next = { ...receipt, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', generation_input_hash: hash, status: 'generating' }
    repository.state.receipts[0] = next
    return structuredClone(next)
  }
  const result = await materializeForecastOccurrence({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A,
    expectedActiveRevisionId: ACTIVE, retryRecovery: true, now: NOW,
    setInferenceSuppressed: preserveInferenceSuppression,
    generateLesson: async ({ materializationOperation }) => {
      assert.equal(materializationOperation.id, 'ffffffff-ffff-4fff-8fff-ffffffffffff')
      assert.equal(materializationOperation.recoverOnly, false)
      return { lessonKey: 'generated/syllabus-materialization-ffffffff-ffff-4fff-8fff-ffffffffffff.json' }
    },
  })
  assert.equal(replaced, true)
  assert.equal(result.lesson_key, 'generated/syllabus-materialization-ffffffff-ffff-4fff-8fff-ffffffffffff.json')
  assert.equal(repository.state.receipts[0].status, 'bound')
})

test('missing authoritative learner grade fails before adoption or generation', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map(() => ({ title: 'Concept', description: 'A bounded concept.' })),
  })
  const selected = proposal.forecast_items.find((row) => row.origin === 'learning_forecast')
  repository.state.learner.grade = null
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/fabricated-grade.json' } },
  }), { code: 'MATERIALIZATION_GRADE_REQUIRED' })
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(repository.state.receipts.length, 0)
})

test('a newer active revision blocks proposed-lineage adoption before generation', async () => {
  const repository = forecastRepository({ forecast: [] })
  const proposal = await createLearningForecastProposal({
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE,
    reports: evidence(), now: NOW,
    generateItems: async ({ slots }) => slots.map(() => ({ title: 'Concept', description: 'A bounded concept.' })),
  })
  const selected = proposal.forecast_items.find((row) => row.origin === 'learning_forecast')
  repository.state.syllabus.active_revision_id = 'newer-active-revision'
  let generatorCalls = 0
  await assert.rejects(materializeForecastOccurrence({
    setInferenceSuppressed: preserveInferenceSuppression,
    repository, facilitatorId: FACILITATOR, learnerId: LEARNER,
    proposalRevisionId: proposal.proposal_revision.id, lineageId: selected.lineage_id,
    expectedActiveRevisionId: ACTIVE, now: NOW,
    generateLesson: async () => { generatorCalls++; return { lessonKey: 'generated/stale.json' } },
  }), { code: 'MATERIALIZATION_CONFLICT' })
  assert.equal(generatorCalls, 0)
  assert.equal(repository.state.revisions.find((row) => row.id === proposal.proposal_revision.id).activated_at, null)
})

test('unauthorized learner and active-revision conflicts fail closed', async () => {
  const repository = forecastRepository({ forecast: [item({ origin: 'learning_forecast' })] })
  const generateLesson = async () => ({ lessonKey: 'generated/nope.json' })
  await assert.rejects(materializeForecastOccurrence({ repository, facilitatorId: OTHER, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: ACTIVE, now: NOW, generateLesson, setInferenceSuppressed: preserveInferenceSuppression }), { code: 'FORECAST_OCCURRENCE_NOT_FOUND' })
  await assert.rejects(materializeForecastOccurrence({ repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: LINEAGE_A, expectedActiveRevisionId: 'stale', now: NOW, generateLesson, setInferenceSuppressed: preserveInferenceSuppression }), { code: 'MATERIALIZATION_CONFLICT' })
})

test('migration generalizes proposal authority and adds durable materialization receipts', () => {
  const sql = fs.readFileSync(new URL('../../../../../supabase/migrations/20260831201314_add_learning_forecast_foundation.sql', import.meta.url), 'utf8')
  assert.match(sql, /add column if not exists description text/i)
  assert.match(sql, /learning_forecast/i)
  assert.match(sql, /replace_syllabus_proposal/i)
  assert.match(sql, /syllabus_forecast_materializations/i)
  assert.match(sql, /unique \(syllabus_id, lineage_id\)/i)
  assert.match(sql, /claim_syllabus_forecast_materialization/i)
  assert.match(sql, /grant select, insert, update on table public\.syllabus_forecast_materializations to service_role/i)
  assert.match(sql, /p_proposal_kind = 'mastery_reforecast' and p_effective_from is distinct from current_date/i)
  assert.match(sql, /p_proposal_kind = 'learning_forecast'[\s\S]*abs\(p_effective_from - current_date\) > 1/i)
  assert.match(sql, /if found and not p_replace_existing[\s\S]*A newer Syllabus proposal already exists/i)
  assert.match(sql, /abs\(proposed_revision\.effective_from - current_date\) > 1/i)
})

test('forecast route stays separate from full-generation quota and materialization reuses canonical generator', () => {
  const forecastRoute = fs.readFileSync(new URL('../../../api/syllabus/forecast/route.js', import.meta.url), 'utf8')
  const materializeRoute = fs.readFileSync(new URL('../../../api/syllabus/materialize/route.js', import.meta.url), 'utf8')
  assert.doesNotMatch(forecastRoute, /lifetime_generations_used|lessons\/generate/)
  assert.match(materializeRoute, /facilitator\/lessons\/generate\/route\.js/)
  assert.match(materializeRoute, /mode:\s*'proposal'/)
  assert.doesNotMatch(materializeRoute, /lesson_schedule|scheduleLesson/)
})


test('failed forecast reload and retry keep one active lineage and reuse its generation receipt', async () => {
  const repository = forecastRepository({ forecast: [] })
  repository.listForecastMaterializationStates = async () => repository.state.receipts
  const proposal = await createLearningForecastProposal({ repository, facilitatorId: FACILITATOR, learnerId: LEARNER, expectedActiveRevisionId: ACTIVE, reports: [], now: NOW,
    generateItems: async ({ slots }) => slots.map(slot => ({ title: `${slot.subject} lesson`, description: 'Explain one idea.' })),
  })
  const selected = proposal.forecast_items.find(row => row.origin === 'learning_forecast')
  const common = { repository, facilitatorId: FACILITATOR, learnerId: LEARNER, lineageId: selected.lineage_id, now: NOW, setInferenceSuppressed: preserveInferenceSuppression }
  await assert.rejects(materializeForecastOccurrence({ ...common, proposalRevisionId: proposal.proposal_revision.id, expectedActiveRevisionId: ACTIVE,
    generateLesson: async () => { throw new Error('Controlled first-attempt failure') },
  }), { code: 'MATERIALIZATION_GENERATION_FAILED' })
  const receipt = structuredClone(repository.state.receipts[0])
  const reload = await getActiveSyllabus({ repository, facilitatorId: FACILITATOR, learnerId: LEARNER, now: NOW })
  const failed = reload.timeline_items.find(row => row.lineage_id === selected.lineage_id)
  assert.equal(failed.generation_status, 'generation_failed')
  assert.equal(failed.lesson_key, null)
  assert.equal(failed.planned_date, selected.planned_date)
  assert.equal(JSON.stringify(reload).includes('Controlled first-attempt failure'), false)
  const result = await materializeForecastOccurrence({ ...common, expectedActiveRevisionId: reload.active_revision.id,
    generateLesson: async ({ materializationOperation }) => {
      assert.equal(materializationOperation.id, receipt.id)
      assert.equal(materializationOperation.recoverOnly, false)
      return { lessonKey: 'generated/retried-exact.json' }
    },
  })
  assert.equal(repository.state.receipts.length, 1)
  assert.equal(repository.state.receipts[0].status, 'bound')
  assert.equal(result.syllabus.forecast_items.filter(row => row.lineage_id === selected.lineage_id).length, 1)
  assert.equal(result.lesson_key, 'generated/retried-exact.json')
})


test('two unfinished placements of the same lesson release the next subject slot for fresh instruction', async () => {
  const { repeatedUnfinishedLessons, filterRepeatedCarryProposals } = await import('../learningForecast.mjs')
  const revision = { ...activeRevision(), effective_from: '2026-11-16' }
  const key = 'generated/multi-step.json'
  const first = { placement_kind: 'actual', actual_kind: 'incomplete', planned_date: '2026-11-02', actual_at: '2026-11-02T15:00:00Z', lesson_key: key, subject: 'math', title: 'Multi-Step Errors', requires_facilitator_carry: true, carry_source_occurrence_id: 'first', carry_source_date: '2026-11-02' }
  const second = { ...first, planned_date: '2026-11-16', actual_at: '2026-11-16T15:00:00Z', carry_source_occurrence_id: 'second', carry_source_date: '2026-11-16' }
  const carried = { origin: 'learning_forecast', planned_date: '2026-11-16', lesson_key: key, metadata: { learning_forecast: { carry_existing_lesson_key: key } } }
  const stale = { ...carried, planned_date: '2026-11-30', lesson_key: null, sort_order: 0 }
  const other = { planned_date: '2026-12-01', subject: 'science', sort_order: 0, origin: 'learning_forecast', title: 'Forces' }
  const manual = { ...stale, origin: 'facilitator' }
  for (const timelineItems of [[first, second], [second]]) {
    const deferred = repeatedUnfinishedLessons({ timelineItems, forecastItems: [carried], today: '2026-11-30' })
    assert.deepEqual(deferred.map(row => row.lesson_key), [key])
    assert.deepEqual(filterRepeatedCarryProposals([stale, other, manual, carried], deferred), [other, manual, carried])
    const proposed = filterRepeatedCarryProposals([stale, other], deferred)
    const plan = buildInstructionalForecastPlan({ activeRevision: revision, timelineItems, forecastItems: [carried], proposedForecastItems: proposed, today: '2026-11-30' })
    assert.equal(plan.carry_suggestions.length, 0)
    assert.deepEqual(plan.unfilled_slots.map(slot => slot.subject), ['math'])
    assert.equal(plan.deferred_lessons[0].title, 'Multi-Step Errors')
    const built = buildLearningForecastSnapshot({ activeRevision: revision, forecastItems: [carried], existingProposalItems: proposed, plan, today: '2026-11-30', generatedItems: [{ title: 'Fraction Models', description: 'Compare visual fractions.', planning_move: 'branch', strand: 'fractions' }] })
    assert.equal(built.snapshot.forecast_items.length, 2)
    assert.equal(built.snapshot.forecast_items[0].title, 'Fraction Models')
    assert.equal(built.snapshot.forecast_items[1].title, 'Forces')
  }
  const complete = { ...second, actual_kind: 'completed', planned_date: '2026-11-17', actual_at: '2026-11-17T15:00:00Z' }
  assert.deepEqual(repeatedUnfinishedLessons({ timelineItems: [first, second, complete], forecastItems: [carried], today: '2026-11-30' }), [])
  assert.deepEqual(repeatedUnfinishedLessons({ timelineItems: [first, second], today: '2026-11-30' }).map(row => row.lesson_key), [key])
  assert.deepEqual(repeatedUnfinishedLessons({ timelineItems: [second, { ...second }], today: '2026-11-30' }), [])
})

test('renamed stalled-group drafts reopen the current week but preserve authored and materialized plans', async () => {
  const { filterDeferredCurriculumProposals } = await import('../learningForecast.mjs')
  const stale = { origin: 'learning_forecast', lesson_key: null, subject: 'math', title: 'Plan, Solve, and Check', planned_date: '2026-11-30', sort_order: 0, metadata: { learning_forecast: { curriculum_guidance: { planning_group_key: 'math:operations' } } } }
  const nextWeek = { ...stale, planned_date: '2026-12-07' }
  const authored = { ...stale, origin: 'facilitator' }
  const materialized = { ...stale, lesson_key: 'generated/saved.json' }
  const replaced = { ...stale, metadata: { ...stale.metadata, learning_forecast_replacement: { facilitator_change_request: 'Keep this' } } }
  const science = { ...stale, subject: 'science', planned_date: '2026-12-01' }
  const guidance = { subjects: { math: { deferred_group_keys: ['math:operations'] } } }
  const items = [stale, nextWeek, authored, materialized, replaced, science]
  assert.deepEqual(filterDeferredCurriculumProposals(items, guidance, { today: '2026-11-30', weekStart: '2026-11-30' }), [nextWeek, authored, materialized, replaced, science])
  assert.deepEqual(filterDeferredCurriculumProposals(items, null, { today: '2026-11-30', weekStart: '2026-11-30' }), items)
})

test('repeated unfinished curriculum groups keep only a newly eligible skill-specific forecast', async () => {
  const { filterDeferredCurriculumProposals } = await import('../learningForecast.mjs')
  const candidate = {
    requirement_key: 'math:whole-number-operations',
    skill_map: { version: 1, eligible_skill_keys: ['math.word_problem.track_remaining_steps'], recommended_skill_key: 'math.word_problem.track_remaining_steps' },
  }
  const guidance = {
    subjects: {
      math: {
        candidates: [candidate],
        deferred_group_keys: ['math:whole-number-operations'],
      },
    },
  }
  const base = {
    origin: 'learning_forecast', lesson_key: null, subject: 'math',
    planned_date: '2026-11-30', sort_order: 0,
    metadata: { learning_forecast: { curriculum_guidance: { skill_map_version: 1, requirement_key: candidate.requirement_key, planning_group_key: 'math:whole-number-operations' } } },
  }
  const stale = { ...base, lineage_id: 'stale' }
  const fresh = { ...base, lineage_id: 'fresh', metadata: { learning_forecast: { curriculum_guidance: { ...base.metadata.learning_forecast.curriculum_guidance, skill_key: 'math.word_problem.track_remaining_steps' } } } }
  const authored = { ...base, lineage_id: 'authored', origin: 'facilitator' }
  const materialized = { ...base, lineage_id: 'materialized', lesson_key: 'generated/saved.json' }
  const later = { ...stale, lineage_id: 'later', planned_date: '2026-12-07' }
  const result = filterDeferredCurriculumProposals([stale, fresh, authored, materialized, later], guidance, { today: '2026-11-30', weekStart: '2026-11-30' })
  assert.deepEqual(result.map((item) => item.lineage_id), ['fresh', 'authored', 'materialized', 'later'])
})

test('forecast snapshot pins the server-recommended skill and preserves inferred prerequisite evidence separately', () => {
  const revision = activeRevision()
  const requirementKey = 'facilitator:whole-number-operations'
  const skillKey = 'math.word_problem.sequence_operations'
  const inferred = {
    key: 'math.word_problem.select_operations',
    title: 'Choose operations from a problem situation',
    status: 'inferred_demonstrated',
    evidence_kind: 'inferred_from_integrated_liftoff_demonstration',
    last_lesson_title: 'Multi-Digit Operations in Real Problems',
    last_evidence_at: '2026-10-15T00:19:51.803Z',
  }
  const candidate = {
    requirement_key: requirementKey,
    eligible: true,
    statement: 'Solve multi-step whole-number problems.',
    planning_group_key: 'math:whole-number-operations',
    decision_kind: 'continue',
    must_learn: true,
    attention: null,
    state: { mastery: 'unresolved', coverage: 'developing', retention: 'not_measured', consecutive_exposures: 1 },
    reasons: [],
    goal_reasons: [],
    unmet_prerequisite_keys: [],
    unlocks_requirement_keys: [],
    skill_map: {
      version: 1,
      recommended_skill_key: skillKey,
      eligible_skill_keys: [skillKey, 'math.word_problem.carry_forward_intermediate_result'],
      skills: [
        { key: skillKey, title: 'Put multiple operations in the correct order', description: 'Sequence the operations in a new problem.', role: 'required', prerequisites: [inferred.key], status: 'inferred_demonstrated' },
        { key: inferred.key, title: inferred.title, description: 'Identify each operation.', role: 'required', prerequisites: [], status: inferred.status, evidence_kind: inferred.evidence_kind, last_lesson_title: inferred.last_lesson_title, last_evidence_at: inferred.last_evidence_at },
      ],
    },
  }
  const plan = {
    proposal_key: 'skill-forecast-test',
    target_week_start: '2026-11-30',
    target_week_end: '2026-12-06',
    unfilled_slots: [{ planned_date: '2026-11-30', subject: 'math', sort_order: 0 }],
    carry_suggestions: [],
    curriculum_guidance: {
      contract_version_id: 'contract-1',
      period: { id: 'period-1', label: 'Fall', ends_on: '2027-01-15' },
      subjects: {
        math: {
          candidates: [candidate],
          eligible_requirement_keys: [requirementKey],
          coverage_pressure: { state: 'on_pace' },
          required_remaining: 1,
          remaining_instructional_capacity: 10,
        },
      },
    },
  }
  const generated = {
    title: 'Put the Operations in Order',
    description: 'Use a new situation and a blank step organizer to identify which operation comes first and which follows.',
    planning_move: 'continue',
    strand: 'Multi-step problem organization',
    planning_reason: 'Prior integrated work suggests readiness, but independent transfer of operation sequencing needs verification.',
    instructional_change: 'Use a blank visible organizer and a new context; do not reteach multiplication or subtraction.',
    requirement_key: requirementKey,
    skill_key: skillKey,
  }
  const result = buildLearningForecastSnapshot({ activeRevision: revision, forecastItems: [], plan, generatedItems: [generated], today: '2026-11-30' })
  const metadata = result.additions[0].metadata.learning_forecast
  assert.equal(metadata.curriculum_guidance.skill_map_version, 1)
  assert.equal(metadata.curriculum_guidance.skill_key, skillKey)
  assert.deepEqual(metadata.curriculum_guidance.skill_target.mastered_prerequisites, [])
  assert.deepEqual(metadata.curriculum_guidance.skill_target.inferred_prerequisites, [inferred.key])
  assert.deepEqual(metadata.curriculum_guidance.skill_target.inferred_prerequisite_titles, [inferred.title])
  assert.equal(metadata.curriculum_guidance.skill_target.inferred_prerequisite_evidence[0].evidence_kind, inferred.evidence_kind)
})

test('a versioned complete skill map preserves an integrated requirement-level verification forecast', async () => {
  const { filterDeferredCurriculumProposals } = await import('../learningForecast.mjs')
  const requirementKey = 'math:whole-number-operations'
  const candidate = {
    requirement_key: requirementKey,
    skill_map: { version: 1, required_mastery_complete: true, eligible_skill_keys: [], recommended_skill_key: null },
  }
  const item = {
    lineage_id: 'integrated-check',
    origin: 'learning_forecast',
    lesson_key: null,
    subject: 'math',
    planned_date: '2026-11-30',
    sort_order: 0,
    metadata: {
      learning_forecast: {
        curriculum_guidance: {
          skill_map_version: 1,
          requirement_key: requirementKey,
          planning_group_key: 'math:whole-number-operations',
        },
      },
    },
  }
  const guidance = { subjects: { math: { candidates: [candidate], deferred_group_keys: [] } } }
  assert.deepEqual(filterDeferredCurriculumProposals([item], guidance, { today: '2026-11-30', weekStart: '2026-11-30' }), [item])
})

test('a planned instructional week requires actual evidence from every scheduled subject before advancing', () => {
  const revision = activeRevision()
  const mathOnly = [{
    placement_kind: 'actual', actual_kind: 'completed', planned_date: '2026-08-31',
    subject: 'math', sort_order: 0, actual_at: '2026-08-31T15:00:00.000Z',
  }]
  assert.equal(instructionalWeekHasAnyPlan({
    activeRevision: revision,
    proposedForecastItems: [item({ planned_date: '2026-08-31', subject: 'math' })],
    weekStart: '2026-08-31',
  }), true)
  assert.equal(instructionalWeekHasCompleteEvidence({ activeRevision: revision, timelineItems: mathOnly, weekStart: '2026-08-31' }), false)
  assert.equal(instructionalWeekHasCompleteEvidence({
    activeRevision: revision,
    timelineItems: [...mathOnly, {
      placement_kind: 'actual', actual_kind: 'incomplete', planned_date: '2026-09-01',
      subject: 'science', sort_order: 0, actual_at: '2026-09-01T15:00:00.000Z',
    }],
    weekStart: '2026-08-31',
  }), true)
})

test('new prior-week evidence reopens only the matching subject forecast and preserves materialized work', () => {
  const math = {
    origin: 'learning_forecast', lesson_key: null, subject: 'math', planned_date: '2026-09-07',
    metadata: { learning_forecast: { reforecast_after_prior_week_evidence: true } },
  }
  const science = { ...math, subject: 'science' }
  const materializedMath = { ...math, lesson_key: 'generated/math.json' }
  const filtered = filterEvidenceResponsiveProposals([math, science, materializedMath], {
    proposalCreatedAt: '2026-08-30T15:00:00.000Z',
    weekStart: '2026-09-07',
    timelineItems: [{
      placement_kind: 'actual', actual_kind: 'completed', subject: 'math',
      planned_date: '2026-08-31', actual_at: '2026-08-31T16:00:00.000Z',
    }],
  })
  assert.deepEqual(filtered, [science, materializedMath])
})

test('redundant broad curriculum-group proposals are removed while explicit progression is preserved', () => {
  const make = (subject, group, plannedDate, title, instructionalChange = null) => ({
    origin: 'learning_forecast', lesson_key: null, subject, planned_date: plannedDate, title,
    metadata: { learning_forecast: { instructional_change: instructionalChange, curriculum_guidance: { planning_group_key: group } } },
  })
  const civicsFirst = make('social studies', 'social-studies:civics', '2026-12-03', 'Rights and Responsibilities')
  const civicsRepeat = make('social studies', 'social-studies:civics', '2026-12-10', 'How Communities Make Decisions')
  const researchFirst = make('language arts', 'language-arts:research-speaking', '2026-12-02', 'Comparing Sources')
  const researchNext = make('language arts', 'language-arts:research-speaking', '2026-12-09', 'Build a Research Presentation', 'Move from source comparison to organizing a claim with evidence.')
  assert.deepEqual(filterRedundantCurriculumGroupProposals([civicsFirst, civicsRepeat, researchFirst, researchNext]), [civicsFirst, researchFirst, researchNext])
})

test('future proposal items are marked provisional until the prior week has evidence', () => {
  const active = activeRevision()
  const future = item({
    planned_date: '2026-09-07',
    origin: 'learning_forecast',
    metadata: { learning_forecast: { planning_move: 'branch' } },
  })
  const plan = {
    proposal_key: 'provisional-future-test',
    target_week_start: '2026-08-31',
    target_week_end: '2026-09-06',
    unfilled_slots: [],
    carry_suggestions: [],
  }
  const built = buildLearningForecastSnapshot({
    activeRevision: active,
    forecastItems: [],
    existingProposalItems: [future],
    plan,
    generatedItems: [],
    today: '2026-08-31',
  })
  assert.equal(built.snapshot.forecast_items[0].metadata.learning_forecast.reforecast_after_prior_week_evidence, true)
})

test('a full current-week proposal is cleaned and future items remain provisional without changing the active syllabus', async () => {
  const repository = forecastRepository({ forecast: [] })
  const priorProposal = {
    ...activeRevision(),
    id: 'proposal-old',
    revision_number: 2,
    base_revision_id: ACTIVE,
    proposal_kind: 'learning_forecast',
    proposal_key: 'old-forecast',
    created_at: '2026-08-30T12:00:00.000Z',
    activated_at: null,
  }
  repository.state.revisions.push(priorProposal)
  const proposalItems = [
    item({ id: 'current-math', lineage_id: LINEAGE_A, revision_id: priorProposal.id, planned_date: '2026-08-31', subject: 'math', origin: 'learning_forecast', title: 'Current math' }),
    item({ id: 'current-science', lineage_id: LINEAGE_B, revision_id: priorProposal.id, planned_date: '2026-09-01', subject: 'science', origin: 'learning_forecast', title: 'Current science' }),
    item({ id: 'future-math', lineage_id: LINEAGE_C, revision_id: priorProposal.id, planned_date: '2026-09-07', subject: 'math', origin: 'learning_forecast', title: 'Future math', metadata: { learning_forecast: { planning_move: 'branch' } } }),
  ]
  repository.state.forecast.push(...proposalItems)
  const result = await createLearningForecastProposal({
    repository,
    facilitatorId: FACILITATOR,
    learnerId: LEARNER,
    expectedActiveRevisionId: ACTIVE,
    reports: [],
    generateItems: async () => { throw new Error('No new slot should be generated') },
    now: NOW,
    targetWeekStart: '2026-08-31',
  })
  assert.equal(result.kind, 'proposal')
  assert.equal(result.reused, false)
  assert.equal(repository.state.syllabus.active_revision_id, ACTIVE)
  assert.equal(repository.state.writes, 1)
  const future = result.forecast_items.find((row) => row.lineage_id === LINEAGE_C)
  assert.equal(future.metadata.learning_forecast.reforecast_after_prior_week_evidence, true)
  assert.ok(result.forecast_items.some((row) => row.lineage_id === LINEAGE_A))
  assert.ok(result.forecast_items.some((row) => row.lineage_id === LINEAGE_B))
})

test('fresh bounded evidence reopens only its unbound subject draft and not other weeks or educator choices', () => {
  const revision = activeRevision()
  const known = evidence()
  const plan = buildInstructionalForecastPlan({ activeRevision: revision, reports: known, today: '2026-08-31' })
  const draft = {
    ...item({ planned_date: '2026-08-31', subject: 'Mathematics', origin: 'learning_forecast' }),
    metadata: { learning_forecast: { subject_evidence_key: plan.subject_evidence_keys.math } },
  }
  const science = { ...draft, subject: 'science' }
  const gone = { ...draft, planned_date: '2026-08-30' }
  const future = { ...draft, planned_date: '2026-09-07' }
  const bound = { ...draft, lesson_key: 'math/finished.json' }
  const edited = { ...draft, metadata: { ...draft.metadata, learning_forecast_replacement: true } }
  const carry = { ...draft, metadata: { learning_forecast: { ...draft.metadata.learning_forecast, carry_existing_lesson_key: 'math/started.json' } } }
  const moments = { weekStart: '2026-08-31', today: '2026-08-31' }
  const newer = known.map(report => ({
    ...report,
    independent_evidence: { ...report.independent_evidence, state: 'needs_recovery' },
  }))
  assert.deepEqual(filterSubjectEvidenceDrafts([draft], { reports: known, ...moments }), [draft])
  assert.deepEqual(filterSubjectEvidenceDrafts([draft, science, gone, future, bound, edited, carry], { reports: newer, ...moments }),
    [science, gone, future, bound, edited, carry])
  assert.deepEqual(filterSubjectEvidenceDrafts([draft], { reports: [], ...moments }), [draft])
})

test('a deliberately concluded attempt settles the forecast gate without inventing mastery', () => {
  const revision = { ...activeRevision(), weekly_pattern: { monday: [{ subject: 'math' }] } }
  const attempted = { placement_kind: 'actual', actual_kind: 'concluded', planned_date: '2026-08-31', subject: 'math' }
  assert.equal(instructionalWeekHasCompleteEvidence({ activeRevision: revision, timelineItems: [attempted], weekStart: '2026-08-31' }), true)
  const plan = buildInstructionalForecastPlan({ activeRevision: revision, timelineItems: [attempted], reports: [], today: '2026-08-31' })
  assert.deepEqual(plan.evidence_context, [])
})
