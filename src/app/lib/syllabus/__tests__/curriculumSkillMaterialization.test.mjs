import test from 'node:test'
import assert from 'node:assert/strict'

import { curriculumTargetsFromForecastItem } from '../materialization.server.mjs'

test('a supporting skill materializes with requirement context but without standard-level target association', () => {
  const targets = curriculumTargetsFromForecastItem({
    subject: 'math',
    metadata: {
      learning_forecast: {
        curriculum_guidance: {
          requirement_key: 'facilitator:whole-number-operations',
          statement: 'Build fluency with multi-digit whole-number operations and solve multi-step problems.',
          planning_group_key: 'math:whole-number-operations',
          contract_version_id: 'contract-1',
          skill_target: {
            key: 'math.word_problem.track_remaining_steps',
            title: 'Keep track of the remaining steps',
            description: 'Keep the original question and remaining operations visible.',
            role: 'support',
            prerequisites: ['math.word_problem.sequence_operations'],
            mastered_prerequisites: ['math.word_problem.sequence_operations'],
            mastered_prerequisite_titles: ['Put multiple operations in the correct order'],
            mastered_prerequisite_evidence: [{
              key: 'math.word_problem.sequence_operations',
              title: 'Put multiple operations in the correct order',
              status: 'inferred_demonstrated',
              evidence_kind: 'inferred_from_integrated_liftoff_demonstration',
              last_lesson_title: 'Multi-Digit Operations in Real Problems',
            }],
          },
        },
      },
    },
  })
  assert.equal(targets.primaryRequirement, null)
  assert.equal(targets.requirementContext.key, 'facilitator:whole-number-operations')
  assert.deepEqual(targets.supportingRequirementKeys, [])
  assert.equal(targets.skillTargets[0].key, 'math.word_problem.track_remaining_steps')
  assert.equal(targets.skillTargets[0].role, 'support')
  assert.deepEqual(targets.skillTargets[0].masteredPrerequisiteTitles, ['Put multiple operations in the correct order'])
  assert.equal(targets.skillTargets[0].masteredPrerequisiteEvidence[0].evidence_kind, 'inferred_from_integrated_liftoff_demonstration')
})

test('a required curriculum skill keeps its standard-level target association', () => {
  const targets = curriculumTargetsFromForecastItem({
    subject: 'math',
    metadata: {
      learning_forecast: {
        curriculum_guidance: {
          requirement_key: 'facilitator:whole-number-operations',
          statement: 'Build fluency with multi-digit whole-number operations.',
          planning_group_key: 'math:whole-number-operations',
          skill_target: {
            key: 'math.whole_number.add_multi_digit',
            title: 'Perform multi-digit whole-number calculations',
            description: 'Select and perform the required calculation.',
            role: 'required',
          },
        },
      },
    },
  })
  assert.equal(targets.primaryRequirement.key, 'facilitator:whole-number-operations')
  assert.equal(targets.skillTargets[0].role, 'required')
})
