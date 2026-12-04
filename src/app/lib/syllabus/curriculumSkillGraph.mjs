const SKILLS = [
  { key: 'math.whole_number.align_place_values', subject: 'math', title: 'Align digits by place value', description: 'Place each digit in the correct ones, tens, hundreds, or larger place.', prerequisites: [] },
  { key: 'math.whole_number.regroup_preserving_value', subject: 'math', title: 'Regroup without changing the value', description: 'Regroup quantities while preserving the total value.', prerequisites: ['math.whole_number.align_place_values'] },
  { key: 'math.whole_number.add_multi_digit', subject: 'math', title: 'Add multi-digit whole numbers', description: 'Add aligned multi-digit whole numbers accurately.', prerequisites: ['math.whole_number.align_place_values'] },
  { key: 'math.whole_number.subtract_multi_digit', subject: 'math', title: 'Subtract multi-digit whole numbers', description: 'Subtract aligned multi-digit whole numbers accurately.', prerequisites: ['math.whole_number.align_place_values'] },
  { key: 'math.whole_number.estimate_check', subject: 'math', title: 'Estimate and check multi-digit calculations', description: 'Use estimation or an inverse operation to decide whether a calculation is reasonable.', prerequisites: ['math.whole_number.add_multi_digit', 'math.whole_number.subtract_multi_digit'] },
  { key: 'math.word_problem.select_operations', subject: 'math', title: 'Choose operations from a problem situation', description: 'Identify the operation that represents each change described in a word problem.', prerequisites: ['math.whole_number.add_multi_digit', 'math.whole_number.subtract_multi_digit'], planningPriority: 30 },
  { key: 'math.word_problem.sequence_operations', subject: 'math', title: 'Put multiple operations in the correct order', description: 'Determine which operation must happen first and which operation follows from the updated situation.', prerequisites: ['math.word_problem.select_operations'], planningPriority: 10 },
  { key: 'math.word_problem.carry_forward_intermediate_result', subject: 'math', title: 'Carry an intermediate result into the next operation', description: 'Use the result of one operation as the correct starting quantity for the next operation.', prerequisites: ['math.word_problem.sequence_operations'], planningPriority: 20 },
  { key: 'math.word_problem.integrate_two_step', subject: 'math', title: 'Solve an integrated two-step problem', description: 'Select, sequence, and complete the operations needed to solve a new two-step situation.', prerequisites: ['math.word_problem.select_operations', 'math.word_problem.sequence_operations', 'math.word_problem.carry_forward_intermediate_result'] },
  { key: 'math.word_problem.explain_operation_choices', subject: 'math', title: 'Explain why each operation fits the situation', description: 'Connect each chosen operation to the change described in the problem.', prerequisites: ['math.word_problem.select_operations', 'math.word_problem.sequence_operations'] },
  { key: 'math.word_problem.analyze_errors', subject: 'math', title: 'Analyze errors in multi-step reasoning', description: 'Locate an error in a multi-step solution and distinguish operation selection, sequencing, and calculation errors.', prerequisites: ['math.word_problem.integrate_two_step'] },
  { key: 'math.word_problem.track_remaining_steps', subject: 'math', title: 'Keep track of the remaining steps', description: 'Keep the original question and the remaining operations visible; identify what has been completed and what still needs to happen without being given the next operation.', prerequisites: ['math.word_problem.sequence_operations'], role: 'support', planningPriority: 90 },
]

const BY_KEY = new Map(SKILLS.map((skill) => [skill.key, skill]))

const GROUP_MAPS = {
  'math:whole-number-operations': {
    requiredSkillKeys: [
      'math.whole_number.align_place_values',
      'math.whole_number.regroup_preserving_value',
      'math.whole_number.add_multi_digit',
      'math.whole_number.subtract_multi_digit',
      'math.whole_number.estimate_check',
      'math.word_problem.select_operations',
      'math.word_problem.sequence_operations',
      'math.word_problem.carry_forward_intermediate_result',
      'math.word_problem.integrate_two_step',
      'math.word_problem.explain_operation_choices',
      'math.word_problem.analyze_errors',
    ],
    supportSkillKeys: ['math.word_problem.track_remaining_steps'],
  },
}

const COMPONENT_ALIASES = new Map([
  ['align digits by place value', ['math.whole_number.align_place_values']],
  ['align place values vertically', ['math.whole_number.align_place_values']],
  ['interpret place value and equivalent decompositions', ['math.whole_number.align_place_values']],
  ['represent multi digit operations with place value models', ['math.whole_number.align_place_values']],
  ['regroup while preserving value', ['math.whole_number.regroup_preserving_value']],
  ['add aligned two digit and three digit whole numbers', ['math.whole_number.add_multi_digit']],
  ['subtract aligned two digit and three digit whole numbers', ['math.whole_number.subtract_multi_digit']],
  ['solve multi digit whole number calculations', ['math.whole_number.add_multi_digit', 'math.whole_number.subtract_multi_digit']],
  ['estimate multi digit operation results', ['math.whole_number.estimate_check']],
  ['explain and check an operation strategy', ['math.whole_number.estimate_check', 'math.word_problem.explain_operation_choices']],
  ['solve a scaffolded two step real world problem', ['math.word_problem.integrate_two_step']],
  ['analyze errors in multi step situations', ['math.word_problem.analyze_errors']],
])

function clean(value) { return String(value ?? '').trim() }
function normalizeName(value) {
  return clean(value).normalize('NFKC').toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}
function timestamp(value) {
  const parsed = Date.parse(value || '')
  return Number.isFinite(parsed) ? parsed : 0
}
function evidenceStatus(component) {
  if (component?.verification?.active === true || component?.evidenceState === 'unstable') return 'verification_required'
  if (component?.evidenceState === 'retained') return 'retained'
  if (component?.evidenceState === 'independent') return 'demonstrated'
  if (component?.evidenceState === 'supported') return 'supported'
  if (component?.evidenceState === 'emerging') return 'emerging'
  return 'not_measured'
}
function evidenceStrength(status) {
  return status === 'demonstrated' || status === 'retained' || status === 'inferred_demonstrated'
    ? 3
    : status === 'verification_required' ? 2
      : status === 'supported' ? 1
        : status === 'emerging' ? 0.5 : 0
}

export function isCurriculumSkillKey(value) {
  return BY_KEY.has(clean(value))
}

export function curriculumSkillDefinition(skillKey) {
  return BY_KEY.get(clean(skillKey)) || null
}

export function curriculumSkillKeysForGroup(groupKey) {
  const map = GROUP_MAPS[clean(groupKey)]
  return map ? [...map.requiredSkillKeys, ...map.supportSkillKeys] : []
}

export function curriculumSkillGroupsForKey(skillKey) {
  const key = clean(skillKey)
  if (!isCurriculumSkillKey(key)) return []
  return Object.entries(GROUP_MAPS)
    .filter(([, map]) => map.requiredSkillKeys.includes(key) || map.supportSkillKeys.includes(key))
    .map(([groupKey]) => groupKey)
}

export function resolveLiftoffComponentSkillKeys(component = {}) {
  const explicit = clean(component.skillKey || component.skill_key)
  if (isCurriculumSkillKey(explicit)) return [explicit]
  return COMPONENT_ALIASES.get(normalizeName(component.name)) || []
}

function pushEvidence(byRequirement, requirementKey, skillKey, evidence) {
  if (!requirementKey || !isCurriculumSkillKey(skillKey)) return
  const key = String(requirementKey)
  if (!byRequirement.has(key)) byRequirement.set(key, new Map())
  const bySkill = byRequirement.get(key)
  if (!bySkill.has(skillKey)) bySkill.set(skillKey, [])
  bySkill.get(skillKey).push(evidence)
}

function summarizeEvidence(rows = []) {
  const ordered = [...rows].sort((a, b) => timestamp(a.observed_at) - timestamp(b.observed_at))
  const direct = ordered.filter((row) => ['demonstrated', 'retained'].includes(row.status))
  const inferred = ordered.filter((row) => row.status === 'inferred_demonstrated')
  const verification = ordered.filter((row) => row.status === 'verification_required')
  const latestDirect = direct.at(-1) || null
  const latestInferred = inferred.at(-1) || null
  const latestVerification = verification.at(-1) || null
  const latestPositive = latestDirect || latestInferred
  if (latestVerification && (!latestPositive || timestamp(latestVerification.observed_at) >= timestamp(latestPositive.observed_at))) {
    return { status: 'verification_required', latest: latestVerification, evidence_count: ordered.length }
  }
  if (latestDirect) return { status: latestDirect.status, latest: latestDirect, evidence_count: ordered.length }
  if (latestInferred) return { status: 'inferred_demonstrated', latest: latestInferred, evidence_count: ordered.length }
  const supported = ordered.filter((row) => ['supported', 'emerging'].includes(row.status)).at(-1) || null
  return { status: supported?.status || 'not_measured', latest: supported, evidence_count: ordered.length }
}

export function projectLiftoffSkillEvidence({ records = [], lessonTargets = [], requirements = [] } = {}) {
  const targetsByLesson = new Map()
  for (const target of lessonTargets) {
    const lessonKey = clean(target?.lesson_key)
    if (!lessonKey) continue
    if (!targetsByLesson.has(lessonKey)) targetsByLesson.set(lessonKey, [])
    targetsByLesson.get(lessonKey).push(target)
  }

  const byRequirement = new Map()
  for (const record of records) {
    const lessonKey = clean(record?.lesson_key)
    const targets = targetsByLesson.get(lessonKey) || []
    const components = Array.isArray(record.component_state) ? record.component_state : []
    const hasExplicitSkillTarget = components.some((component) => clean(component?.skillKey || component?.skill_key))
    if (!targets.length && !hasExplicitSkillTarget) continue
    const observedAt = record.completed_at || record.started_at || null
    for (const component of components) {
      const skillKeys = resolveLiftoffComponentSkillKeys(component)
      if (!skillKeys.length) continue
      const testContradicts = record.outcome === 'concluded' && (record.test_results || []).some(result => result.objectiveId === component.id && result.judgmentStatus !== 'correct')
      const status = testContradicts ? 'verification_required' : evidenceStatus(component)
      if (status === 'not_measured') continue
      const lastEvidence = component.lastEvidence || {}
      const evidence = {
        status,
        evidence_kind: 'observed_liftoff_component',
        observed_at: observedAt,
        lesson_key: lessonKey,
        lesson_title: clean(record.lesson_title),
        component_id: clean(component.id),
        component_name: clean(component.name),
        independent: ['demonstrated', 'retained'].includes(status),
        varied: lastEvidence.varied === true,
        integrated: lastEvidence.integrated === true,
        protocol_version: clean(record.protocol_version),
        procedure_released: record.procedure_released === true,
        integration_confirmed: record.integration_confirmed === true,
        variation_confirmed: record.variation_confirmed === true,
      }
      for (const skillKey of skillKeys) {
        const groups = curriculumSkillGroupsForKey(skillKey)
        const targetRequirementKeys = new Set(targets
          .filter((target) => groups.includes(clean(target.planning_group_key)))
          .map((target) => clean(target.requirement_key))
          .filter(Boolean))
        // New skill-targeted lessons can be supporting instruction rather than
        // direct instruction toward a standard. Their stable skill key maps to
        // its curated group without falsely attaching standard-level assessment credit.
        if (clean(component.skillKey || component.skill_key)) {
          for (const requirement of requirements) {
            if (groups.includes(clean(requirement.planning_group_key))) targetRequirementKeys.add(clean(requirement.requirement_key))
          }
        }
        for (const requirementKey of targetRequirementKeys) {
          pushEvidence(byRequirement, requirementKey, skillKey, evidence)
          // A varied, independent integrated demonstration is evidence of the
          // component operations it coordinates. Keep the inference explicit.
          if (skillKey === 'math.word_problem.integrate_two_step'
            && status === 'demonstrated'
            && evidence.varied
            && evidence.integrated
            && evidence.procedure_released
            && evidence.integration_confirmed
            && evidence.variation_confirmed) {
            for (const inferredKey of [
              'math.word_problem.select_operations',
              'math.word_problem.sequence_operations',
              'math.word_problem.carry_forward_intermediate_result',
              'math.word_problem.explain_operation_choices',
            ]) {
              pushEvidence(byRequirement, requirementKey, inferredKey, {
                ...evidence,
                status: 'inferred_demonstrated',
                evidence_kind: 'inferred_from_integrated_liftoff_demonstration',
                component_skill_key: skillKey,
              })
            }
          }
        }
      }
    }
  }

  const output = new Map()
  for (const [requirementKey, bySkill] of byRequirement) {
    output.set(requirementKey, Object.fromEntries([...bySkill].map(([skillKey, rows]) => [skillKey, summarizeEvidence(rows)])))
  }
  return output
}

export function buildCurriculumSkillProgress({ planningGroupKey, requirementKey, evidenceByRequirement } = {}) {
  const map = GROUP_MAPS[clean(planningGroupKey)]
  if (!map) return null
  const evidence = evidenceByRequirement?.get?.(clean(requirementKey)) || {}
  const required = map.requiredSkillKeys.map((key) => ({ ...BY_KEY.get(key), role: 'required' }))
  const support = map.supportSkillKeys.map((key) => ({ ...BY_KEY.get(key), role: 'support' }))
  const all = [...required, ...support]
  const mastered = new Set(all.filter((skill) => ['demonstrated', 'retained'].includes(evidence[skill.key]?.status)).map((skill) => skill.key))
  const prerequisiteReady = new Set(all.filter((skill) => ['demonstrated', 'retained', 'inferred_demonstrated'].includes(evidence[skill.key]?.status)).map((skill) => skill.key))
  const available = all.filter((skill) => !mastered.has(skill.key)
    && skill.prerequisites.every((prerequisite) => prerequisiteReady.has(prerequisite)))
    .sort((a, b) => Number(a.planningPriority || 100) - Number(b.planningPriority || 100))
  const rows = all.map((skill) => {
    const item = evidence[skill.key] || { status: 'not_measured', latest: null, evidence_count: 0 }
    const latest = item.latest || null
    return {
      key: skill.key,
      title: skill.title,
      description: skill.description,
      role: skill.role,
      prerequisites: [...skill.prerequisites],
      status: item.status || 'not_measured',
      evidence_kind: latest?.evidence_kind || null,
      evidence_count: Number(item.evidence_count || 0),
      last_evidence_at: latest?.observed_at || null,
      last_lesson_title: latest?.lesson_title || null,
    }
  })
  return {
    version: 1,
    source: 'curated_skill_graph_and_liftoff_evidence',
    map_key: clean(planningGroupKey),
    required_skill_keys: [...map.requiredSkillKeys],
    required_mastery_complete: map.requiredSkillKeys.every((key) => mastered.has(key)),
    support_skill_keys: [...map.supportSkillKeys],
    demonstrated_skill_keys: [...mastered],
    inferred_skill_keys: rows.filter((row) => row.status === 'inferred_demonstrated').map((row) => row.key),
    recommended_skill_key: available.find((skill) => skill.role !== 'support')?.key || available[0]?.key || null,
    unobserved_skill_keys: rows.filter((row) => row.status === 'not_measured').map((row) => row.key),
    verification_required_skill_keys: rows.filter((row) => row.status === 'verification_required').map((row) => row.key),
    eligible_skill_keys: available.map((skill) => skill.key),
    skills: rows,
  }
}
