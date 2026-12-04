import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSlateAssessmentPlan, validateSlateConclusionResults } from '../slateConclusion.mjs'
import { liftoffReleaseReady, buildLiftoffSnapshotFeatureState } from '../slateLiftoff.mjs'
import { validateSlateTestAlignment } from '../slateTestAlignment.mjs'
import { resolveLessonSessionLifecycle } from '../lessonSessionLifecycle.mjs'
import { buildDailyReviewCycles, buildSyllabusReviewProjection } from '../syllabus/reviewProjection.mjs'
import { selectDailyReviewAnchors, selectWeeklyReviewAnchors } from '../masteryEvidence/followUps.js'
import { summarizeSlateTestResults } from '../slateTestGradeReport.mjs'

const state = {
  protocolVersion: 'liftoff-v1', turnNumber: 12, procedureReleased: false,
  integrationConfirmed: false, variationConfirmed: true,
  facilitatorFulfillments: { coordinate: { source: 'facilitator' } },
  components: [
    { id: 'multiply', name: 'Multiply', description: 'Calculate a product', essential: true, evidenceState: 'independent' },
    { id: 'subtract', name: 'Subtract', description: 'Calculate a difference', essential: true, evidenceState: 'retained' },
    { id: 'coordinate', name: 'Explain both operations', essential: true, evidenceState: 'supported' },
    { id: 'select', name: 'Select operation', essential: true, evidenceState: 'independent', verification: { active: true } },
  ],
}
const items = Array.from({length: 6}, (_, i) => ({
  id: 'item-'+i, objectiveId: i < 3 ? 'multiply' : 'subtract',
  question: i < 3 ? 'Calculate '+(i+7)+' times 4.' : 'Calculate '+(i+23)+' minus 9.',
  demandType: 'calculate', criterion: 'Calculate the answer', expectedAny: [String(i < 3 ? (i+7)*4 : i+23-9)],
}))

test('ready scope retains all original objectives; facilitator approval and active verification do not confer readiness', () => {
  const plan = buildSlateAssessmentPlan(state)
  assert.deepEqual(plan.originalObjectiveIds, ['multiply','subtract','coordinate','select'])
  assert.deepEqual(plan.selectedObjectiveIds, ['multiply','subtract'])
  assert.deepEqual(plan.deferredObjectives.map(c=>c.id), ['coordinate','select'])
  assert.deepEqual(plan.unresolvedReleaseCriteria, ['integration'])
  assert.equal(liftoffReleaseReady(state), false)
})

test('partial test alignment preserves demand, freshness and full-release gate', () => {
  const lesson = { title: 'Explain two operations' }
  const plan = buildSlateAssessmentPlan(state)
  assert.equal(validateSlateTestAlignment({ lesson, liftoff: state, testItems: items }).ok, false)
  assert.equal(validateSlateTestAlignment({ lesson, liftoff: state, assessmentPlan: plan, testItems: items }).ok, true)
  const wrong = items.map((item, i)=> i === 0 ? {...item, objectiveId:'coordinate'} : item)
  assert.equal(validateSlateTestAlignment({ lesson, liftoff: state, assessmentPlan: plan, testItems: wrong }).ok, false)
  assert.equal(validateSlateTestAlignment({ lesson, liftoff: {...state, problemHistory:[{prompt:items[0].question}]}, assessmentPlan:plan, testItems:items }).ok, false)
})

test('incorrect answers stay in fixed assessment and do not affect coverage', () => {
  const results = items.map((item, i) => ({ itemId:item.id, objectiveId:item.objectiveId, judgmentStatus:i===0?'incorrect':'correct' }))
  assert.equal(validateSlateConclusionResults(items, results), true)
  assert.equal(validateSlateConclusionResults(items, results.slice(1)), false)
  assert.equal(validateSlateConclusionResults(items, results.slice(0,2), {interrupted:true}), true)
  assert.equal(summarizeSlateTestResults(results).percentage,83)
})

test('unassessed is null, not zero; conclusion is not completion', () => {
  assert.equal(buildLiftoffSnapshotFeatureState({liftoff:state, finalPercentage:null}).finalPercentage,null)
  assert.equal(buildLiftoffSnapshotFeatureState({liftoff:state, finalPercentage:0}).finalPercentage,0)
  const session={ ended_at:'2026-12-03T12:00:00Z', ended_reason:'concluded' }
  assert.equal(resolveLessonSessionLifecycle(session,[{event_type:'concluded', occurred_at:session.ended_at}]).status,'concluded')
  assert.equal(resolveLessonSessionLifecycle(session,[]).status,'concluded')
})

test('concluded attempt settles review scheduling but never offers an unrestricted lesson pool', () => {
  const lesson={item_type:'lesson', lesson_key:'math/example.json', occurrence_id:'actual:a', planned_date:'2026-12-03', placement_kind:'actual', actual_kind:'concluded'}
  const [cycle]=buildDailyReviewCycles({timelineItems:[lesson],enabled:true,today:'2026-12-03'})
  assert.equal(cycle.ready,true)
  assert.equal(cycle.completedCount,0)
  assert.equal(cycle.concludedCount,1)
  assert.deepEqual(cycle.lessonKeys,[])
  assert.deepEqual(selectDailyReviewAnchors({cycle,evidenceEvents:[]}),[])
  assert.deepEqual(selectWeeklyReviewAnchors({cycle:{...cycle,windowStart:'2026-12-01',windowEnd:'2026-12-05'},evidenceEvents:[]}),[])
  const projection=buildSyllabusReviewProjection({timelineItems:[lesson],settings:{daily_followups_enabled:true},today:'2026-12-03'})
  assert.equal(projection.items[0].review_status,'no_eligible_review_material')
})
