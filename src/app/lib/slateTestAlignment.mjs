import { normalizeSlateCognitiveDemandType, validateSlateCognitiveDemand } from './slateCognitiveDemand.mjs'

// Objective coverage is distinct from topical relevance. A question about the
// same subject does not necessarily assess the skill taught in Liftoff.
// For old Liftoff components without typed evidence, require an explicit
// instruction to give a reason, not the presence of compare or interpret.
const EXPLICIT_REASONING_INSTRUCTION = /(?:^|[.!?;:]\s*|\b(?:and|then|must|can|to)\s+)(?:explain\s+(?:why|how|the\s+reason(?:ing)?)\b|defend\b|justify\b|prove\b|give\s+(?:a|one|the)\s+reason\b)/i
const TYPED_EVIDENCE = new Set(['reasoned_explanation', 'calculation', 'application', 'recognition'])
const LEGACY_REASONING_TITLE = /\b(defend(?:ing|s|ed)?|justif(?:y|ies|ied|ication)|explain(?:ing|s|ed)?|reasonab(?:le|leness)|prov(?:e|ing))\b/i

export function slateObjectiveRequiresExplanation(objective = {}) {
  const evidenceType = text(objective.evidenceType).toLowerCase()
  if (TYPED_EVIDENCE.has(evidenceType)) return evidenceType === 'reasoned_explanation'
  return [objective.name, objective.description].some(value => EXPLICIT_REASONING_INSTRUCTION.test(text(value)))
}
const REASONING_QUESTION = /\b(explain(?:ing)?|justif(?:y|ying)|defend(?:ing)?|prov(?:e|ing)|why|reasoning|describe.{0,35}how|show.{0,20}why|compar(?:e|ing).{0,35}strateg|interpret)\b/i

function text(value) { return String(value ?? '').trim() }
function question(item = {}) { return text(item?.question || item?.prompt || item?.text) }
function fingerprint(value) { return text(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() }
function items(value) {
  return Array.isArray(value) ? value : (Array.isArray(value?.questions) ? value.questions : [])
}

function assessmentObjectives(lesson, liftoff) {
  const components = Array.isArray(liftoff?.components) ? liftoff.components.filter(c => c?.essential !== false) : []
  const authored = items(lesson?.learningObjectives || lesson?.objectives)
  return (components.length ? components : authored).map(row => ({
    id: text(row.id),
    name: text(row.name || row.title),
    description: text(row.description || row.demonstration || row.objective),
    evidenceType: text(row.evidenceType),
  })).filter(row => row.id)
}

function numericSignature(value) {
  const digits = text(value).match(/[0-9][0-9,.]*/g) || []
  const normalized = digits.map(token => token.replace(/,/g, '')).filter(Boolean)
  return normalized.length >= 2 ? normalized.sort().join(':') : ''
}

function priorQuestions(lesson, liftoff) {
  const fields = ['baseline', 'sample', 'truefalse', 'multiplechoice', 'fillintheblank', 'shortanswer', 'wordProblems', 'worksheet', 'discussion', 'comprehension', 'exercise']
  const fromLesson = fields.flatMap(key => items(lesson?.[key]).map(question))
  const history = Array.isArray(liftoff?.problemHistory) ? liftoff.problemHistory.map(x => text(x?.prompt)) : []
  return new Set([...fromLesson, ...history].map(fingerprint).filter(Boolean))
}

export function validateSlateTestAlignment({ lesson = {}, liftoff = null, testItems = [], assessmentPlan = liftoff?.assessmentPlan, newTest = false } = {}) {
  const originalObjectives = assessmentObjectives(lesson, liftoff)
  const selected = assessmentPlan?.mode === 'selected_objectives' ? new Set(Array.isArray(assessmentPlan.selectedObjectiveIds) ? assessmentPlan.selectedObjectiveIds : []) : null
  const objectives = selected ? originalObjectives.filter(row => selected.has(row.id)) : originalObjectives
  const problems = items(testItems)
  const errors = []
  const liftoffAssessment = Array.isArray(liftoff?.components) && liftoff.components.length > 0
  if (selected && (!selected.size || selected.size !== objectives.length || !Array.isArray(assessmentPlan.originalObjectiveIds) || originalObjectives.length !== assessmentPlan.originalObjectiveIds.length || originalObjectives.some(row => !assessmentPlan.originalObjectiveIds.includes(row.id)) || [...selected].some(id => !(liftoff?.components || []).some(c => c.id === id && ['independent', 'retained'].includes(c.evidenceState) && c.verification?.active !== true)))) errors.push('invalid_assessment_scope')
  if (!objectives.length) errors.push('no_objectives')
  if (problems.length < Math.max(6, objectives.length)) errors.push('insufficient_test_items')
  const objectiveIds = new Set(objectives.map(x => x.id))
  if (objectiveIds.size !== objectives.length) errors.push('duplicate_objective_ids')
  if (!liftoffAssessment) {
    for (const objective of objectives) {
      if (!TYPED_EVIDENCE.has(objective.evidenceType)) errors.push(`invalid_evidence_type:${objective.id}`)
    }
  }

  const seenObjectives = new Set()
  const reasoningCovered = new Set()
  const seenQuestions = new Set()
  const exposedQuestions = priorQuestions(lesson, liftoff)
  const taughtMathInstances = new Set((Array.isArray(liftoff?.problemHistory) ? liftoff.problemHistory : [])
    .map(problem => numericSignature(problem?.prompt)).filter(Boolean))

  for (let index = 0; index < problems.length; index++) {
    const item = problems[index] || {}
    const prompt = question(item)
    const key = fingerprint(prompt)
    const id = text(item.objectiveId || item.objective_id)
    const objective = objectives.find(x => x.id === id)

    if (!key || seenQuestions.has(key)) errors.push(`duplicate_or_empty_test_question:${index + 1}`)
    if (key && exposedQuestions.has(key)) errors.push(`exposed_test_question:${index + 1}`)
    const mathSignature = numericSignature(prompt)
    if (mathSignature && taughtMathInstances.has(mathSignature)) errors.push(`repeated_math_instance:${index + 1}`)
    seenQuestions.add(key)

    if (!id || !objectiveIds.has(id)) errors.push(`unmapped_test_question:${index + 1}`)
    else seenObjectives.add(id)

    if (liftoffAssessment && prompt) {
      const cognitive = validateSlateCognitiveDemand({
        prompt,
        criterion: text(item.criterion),
        demandType: text(item.demandType),
      })
      if (!cognitive.ok) errors.push(`${cognitive.reason}:${index + 1}`)
    }

    const choices = Array.isArray(item.choices) ? item.choices : []
    const isChoice = choices.length > 0
    const isBoolean = typeof item.answer === 'boolean' || typeof item.correct === 'boolean'
    const expected = items(item.expectedAny).map(text).filter(Boolean)
    const hasAnswer = expected.length || text(item.expected) || text(item.answer) || isBoolean ||
      (isChoice && (Number.isInteger(item.correct) || text(item.correct)))
    if (!hasAnswer) errors.push(`missing_answer_key:${index + 1}`)
    if (isChoice && (choices.length !== 4 || !Number.isInteger(item.correct) || item.correct < 0 || item.correct > 3)) {
      errors.push(`invalid_choices:${index + 1}`)
    }

    const mustExplain = Boolean(objective && slateObjectiveRequiresExplanation(objective))
    const demandType = normalizeSlateCognitiveDemandType(item.demandType)
    const itemExplains = !isChoice && !isBoolean && (demandType ? demandType === 'explain' : REASONING_QUESTION.test(prompt))
    // Apply the new writing rule only when generating. Do not invalidate a
    // previously approved test or reset answers when a learner resumes it.
    if (newTest && liftoffAssessment && objective && itemExplains && !mustExplain) {
      errors.push('unrequested_explanation:' + id)
    }
    const hasReasoningReference = [...expected, text(item.expected)]
      .some(answer => (answer.match(/[a-z]+/gi) || []).length >= 4)

    if (mustExplain && liftoffAssessment) {
      if (itemExplains) {
        reasoningCovered.add(id)
        if (!hasReasoningReference) errors.push(`reasoning_reference_missing:${id || index + 1}`)
      }
    } else if (mustExplain) {
      if (!itemExplains) errors.push(`reasoning_not_assessed:${id || index + 1}`)
      if (!hasReasoningReference) errors.push(`reasoning_reference_missing:${id || index + 1}`)
    }
  }

  for (const obj of objectives) {
    if (!seenObjectives.has(obj.id)) errors.push(`objective_not_assessed:${obj.id}`)
    const mustExplain = slateObjectiveRequiresExplanation(obj)
    if (liftoffAssessment && mustExplain && !reasoningCovered.has(obj.id)) {
      errors.push(`reasoning_not_assessed:${obj.id}`)
    }
  }

  const lessonDemandsReasoning = !liftoffAssessment && LEGACY_REASONING_TITLE.test(
    [lesson?.title, lesson?.blurb, lesson?.description].map(text).join(' '))
  if (!selected && lessonDemandsReasoning && !objectives.some(slateObjectiveRequiresExplanation)) {
    errors.push('lesson_reasoning_missing_from_objectives')
  }
  if (!selected && lessonDemandsReasoning && !problems.some(item =>
    !items(item?.choices).length && REASONING_QUESTION.test(question(item)))) {
    errors.push('lesson_reasoning_missing_from_test')
  }

  return { ok: errors.length === 0, errors, objectiveIds: objectives.map(x => x.id), coveredIds: [...seenObjectives] }
}
