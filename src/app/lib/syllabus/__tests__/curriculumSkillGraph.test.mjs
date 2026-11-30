import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCurriculumSkillProgress,
  isCurriculumSkillKey,
  projectLiftoffSkillEvidence,
  resolveLiftoffComponentSkillKeys,
} from '../curriculumSkillGraph.mjs'

const requirementKey = 'facilitator:whole-number-operations'
const lessonKey = 'generated/multi-step-math.json'
const target = { lesson_key: lessonKey, requirement_key: requirementKey, planning_group_key: 'math:whole-number-operations' }

function component(id, name, { integrated = false, varied = true, verification = false } = {}) {
  return {
    id,
    name,
    evidenceState: 'independent',
    lastEvidence: { result: 'independent_success', independent: true, varied, integrated },
    verification: { active: verification },
  }
}

test('historical Liftoff components map to stable cross-lesson skill identities', () => {
  assert.equal(isCurriculumSkillKey('math.word_problem.track_remaining_steps'), true)
  assert.equal(isCurriculumSkillKey('model.invented.skill'), false)
  assert.deepEqual(resolveLiftoffComponentSkillKeys({ name: 'Add aligned two-digit and three-digit whole numbers' }), ['math.whole_number.add_multi_digit'])
  assert.deepEqual(resolveLiftoffComponentSkillKeys({ name: 'Solve a scaffolded two-step real-world problem' }), ['math.word_problem.integrate_two_step'])
  assert.deepEqual(resolveLiftoffComponentSkillKeys({ name: 'Solve multi-digit whole-number calculations' }), ['math.whole_number.add_multi_digit', 'math.whole_number.subtract_multi_digit'])
})

test('an independent integrated Liftoff demonstration carries prerequisite evidence forward without inventing a new mastery claim', () => {
  const records = [
    {
      lesson_key: lessonKey,
      lesson_title: 'Multi-Digit Operations in Real Problems (Beginner)',
      completed_at: '2026-10-15T00:19:51.803Z',
      protocol_version: 'liftoff-instruction-v2',
      procedure_released: true,
      integration_confirmed: true,
      variation_confirmed: true,
      component_state: [
        component('place-value-align', 'Align place values vertically'),
        component('objective-1', 'Add aligned two-digit and three-digit whole numbers'),
        component('objective-2', 'Subtract aligned two-digit and three-digit whole numbers'),
        component('objective-3', 'Solve a scaffolded two-step real-world problem', { integrated: true }),
        component('objective-4', 'Regroup while preserving value'),
        component('objective-5', 'Explain and check an operation strategy'),
      ],
    },
    {
      lesson_key: 'generated/error-analysis.json',
      lesson_title: 'Checking Multi-Digit Calculations',
      completed_at: '2026-10-26T15:00:00.000Z',
      protocol_version: 'liftoff-instruction-v2',
      procedure_released: true,
      integration_confirmed: true,
      variation_confirmed: true,
      component_state: [
          component('objective-4', 'Analyze errors in multi-step situations', { integrated: true }),
      component('objective-5', 'Estimate multi-digit operation results'),
      ],
    },
  ]
  const targets = [
    target,
    { ...target, lesson_key: 'generated/error-analysis.json' },
  ]
  const evidence = projectLiftoffSkillEvidence({ records, lessonTargets: targets })
  const progress = buildCurriculumSkillProgress({
    planningGroupKey: 'math:whole-number-operations',
    requirementKey,
    evidenceByRequirement: evidence,
  })

  assert.ok(progress.demonstrated_skill_keys.includes('math.whole_number.add_multi_digit'))
  assert.ok(progress.demonstrated_skill_keys.includes('math.whole_number.subtract_multi_digit'))
  assert.ok(progress.demonstrated_skill_keys.includes('math.whole_number.estimate_check'))
  assert.ok(progress.demonstrated_skill_keys.includes('math.word_problem.integrate_two_step'))
  assert.ok(progress.inferred_skill_keys.includes('math.word_problem.sequence_operations'))
  assert.ok(progress.inferred_skill_keys.includes('math.word_problem.carry_forward_intermediate_result'))
  assert.ok(progress.demonstrated_skill_keys.includes('math.word_problem.analyze_errors'))
  assert.deepEqual(progress.eligible_skill_keys, ['math.word_problem.sequence_operations', 'math.word_problem.carry_forward_intermediate_result', 'math.word_problem.select_operations', 'math.word_problem.track_remaining_steps'])
  assert.equal(progress.recommended_skill_key, 'math.word_problem.sequence_operations')
  assert.ok(!progress.demonstrated_skill_keys.includes('math.word_problem.sequence_operations'), 'inferred evidence must not be mislabeled as direct mastery')
  const tracking = progress.skills.find((skill) => skill.key === 'math.word_problem.track_remaining_steps')
  assert.equal(tracking.role, 'support')
  assert.equal(tracking.status, 'not_measured')
})

test('a later Liftoff contradiction requests verification instead of erasing earlier independent mastery', () => {
  const records = [
    {
      lesson_key: lessonKey,
      completed_at: '2026-10-15T00:00:00.000Z',
      procedure_released: true,
      integration_confirmed: true,
      variation_confirmed: true,
      component_state: [component('a', 'Add aligned two-digit and three-digit whole numbers')],
    },
    {
      lesson_key: lessonKey,
      completed_at: '2026-11-15T00:00:00.000Z',
      component_state: [component('a', 'Add aligned two-digit and three-digit whole numbers', { verification: true })],
    },
  ]
  const evidence = projectLiftoffSkillEvidence({ records, lessonTargets: [target] })
  const progress = buildCurriculumSkillProgress({ planningGroupKey: 'math:whole-number-operations', requirementKey, evidenceByRequirement: evidence })
  const addition = progress.skills.find((skill) => skill.key === 'math.whole_number.add_multi_digit')
  assert.equal(addition.status, 'verification_required')
  assert.ok(progress.verification_required_skill_keys.includes(addition.key))
})

test('an explicit supporting skill maps to its curriculum group without awarding broad requirement mastery', () => {
  const requirements = [{ requirement_key: requirementKey, planning_group_key: 'math:whole-number-operations' }]
  const records = [{
    lesson_key: 'generated/support-only.json',
    lesson_title: 'Keep Track of the Remaining Steps',
    completed_at: '2026-11-30T15:00:00.000Z',
    component_state: [{
      id: 'support-skill',
      name: 'Keep track of the remaining steps',
      skillKey: 'math.word_problem.track_remaining_steps',
      evidenceState: 'independent',
      lastEvidence: { independent: true, result: 'independent_success', varied: true },
      verification: { active: false },
    }],
  }]
  const evidence = projectLiftoffSkillEvidence({ records, lessonTargets: [], requirements })
  const progress = buildCurriculumSkillProgress({ planningGroupKey: 'math:whole-number-operations', requirementKey, evidenceByRequirement: evidence })
  const support = progress.skills.find((skill) => skill.key === 'math.word_problem.track_remaining_steps')
  assert.equal(support.status, 'demonstrated')
  assert.ok(progress.demonstrated_skill_keys.includes(support.key))
  assert.ok(!progress.required_skill_keys.includes(support.key))
})
