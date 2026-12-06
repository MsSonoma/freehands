import { NextResponse } from 'next/server'
import { AI_MODEL } from '@/app/lib/aiModel'
import { classifyConversationSafety, hardenInstructions, validateInput, validateOutput } from '@/lib/contentSafety'
import {
  LIFTOFF_ACTION_TYPES,
  LIFTOFF_DIAGNOSTIC_CATEGORIES,
  liftoffStateForModel,
  liftoffReleaseReady,
  isLiftoffProblemFresh,
  normalizeLiftoffProblem,
  normalizeLiftoffAction,
  normalizeLiftoffComponentMap,
} from '@/app/lib/slateLiftoff.mjs'
import { observeSlateMathWorking, verifySlateMathSubmission } from '@/app/lib/slateMath.mjs'
import { buildSlateAssessmentPlan } from '@/app/lib/slateConclusion.mjs'
import { slateConclusionContext } from '@/app/lib/slateConclusion.server.mjs'
import { slateObjectiveRequiresExplanation, validateSlateTestAlignment } from '@/app/lib/slateTestAlignment.mjs'
import { validateSlateCognitiveDemand } from '@/app/lib/slateCognitiveDemand.mjs'
import { isSlateLineHelpDuplicate, safeSlateLineHelpHistory } from '@/app/lib/slateLineHelp.mjs'
import { validateLiftoffEvidenceAgainstDemand } from '@/app/lib/slateLiftoffPartialEvidence.mjs'
import { buildLearnerLanguageGuidance, LEARNER_LANGUAGE_MODES } from '@/app/lib/learnerLanguage.mjs'
import {
  buildMathActivityProblem,
  createMathSession,
  normalizeMathActivity,
} from '@/lib/math/mathSession.mjs'
import { validateVerticalMathExercise } from '@/lib/math/verticalMathValidation.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Allow Liftoff generation and existing problem-validation retry time to finish.
export const maxDuration = 60

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'
const ACTIONS = new Set(LIFTOFF_ACTION_TYPES)
const DIAGNOSTICS = new Set(LIFTOFF_DIAGNOSTIC_CATEGORIES)
const PROBLEM_ACTIONS = new Set(['probe', 'reprobe', 'isolate', 'integrate'])

function clean(value, max = 12000) {
  return String(value || '').trim().slice(0, max)
}

function compactRows(value, limit = 8) {
  return (Array.isArray(value) ? value : []).slice(0, limit).map((row) => {
    if (typeof row === 'string') return clean(row, 500)
    if (!row || typeof row !== 'object') return row
    const out = {}
    for (const key of ['id', 'term', 'definition', 'question', 'prompt', 'answer', 'expected', 'expectedAny', 'choices', 'correct', 'text', 'title', 'name', 'description', 'objective', 'evidenceType', 'skillKey']) {
      if (row[key] != null) out[key] = row[key]
    }
    return out
  })
}

function compactLesson(lesson = {}) {
  return {
    title: clean(lesson.title, 300),
    subject: clean(lesson.subject, 120),
    grade: clean(lesson.grade || lesson.gradeLevel, 80),
    difficulty: clean(lesson.difficulty, 80),
    blurb: clean(lesson.blurb || lesson.description, 1200),
    teachingNotes: clean(lesson.teachingNotes || lesson.teaching_notes, 5000),
    objectives: compactRows(lesson.objectives || lesson.learningObjectives || lesson.learning_objectives, 16),
    curriculumRequirementContext: lesson.curriculumTargets?.requirementContext ? { key: clean(lesson.curriculumTargets.requirementContext.key, 240), statement: clean(lesson.curriculumTargets.requirementContext.statement, 1200), planningGroupKey: clean(lesson.curriculumTargets.requirementContext.planningGroupKey, 240) } : null,
    curriculumSkillTargets: Array.isArray(lesson.curriculumTargets?.skillTargets) ? lesson.curriculumTargets.skillTargets.slice(0, 4).map((target) => ({ key: clean(target.key, 160), title: clean(target.title, 240), description: clean(target.description, 600), role: clean(target.role, 40), prerequisites: Array.isArray(target.prerequisites) ? target.prerequisites.slice(0, 12) : [], masteredPrerequisites: Array.isArray(target.masteredPrerequisites) ? target.masteredPrerequisites.slice(0, 12) : [], masteredPrerequisiteTitles: Array.isArray(target.masteredPrerequisiteTitles) ? target.masteredPrerequisiteTitles.slice(0, 12) : [], masteredPrerequisiteEvidence: Array.isArray(target.masteredPrerequisiteEvidence) ? target.masteredPrerequisiteEvidence.slice(0, 12) : [], inferredPrerequisites: Array.isArray(target.inferredPrerequisites) ? target.inferredPrerequisites.slice(0, 12) : [], inferredPrerequisiteTitles: Array.isArray(target.inferredPrerequisiteTitles) ? target.inferredPrerequisiteTitles.slice(0, 12) : [], inferredPrerequisiteEvidence: Array.isArray(target.inferredPrerequisiteEvidence) ? target.inferredPrerequisiteEvidence.slice(0, 12) : [] })) : [],
    vocab: compactRows(lesson.vocab || lesson.vocabulary, 16),
    discussion: compactRows(lesson.discussion, 8),
    comprehension: compactRows(lesson.comprehension, 10),
    exercise: compactRows(lesson.exercise, 10),
    sample: compactRows(lesson.sample, 8),
    multiplechoice: compactRows(lesson.multiplechoice, 8),
    fillintheblank: compactRows(lesson.fillintheblank, 8),
  }
}

function parseJson(text) {
  const raw = clean(text, 30000)
  if (!raw) return null
  const unfenced = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '')
  try { return JSON.parse(unfenced) } catch {}
  const first = unfenced.indexOf('{')
  const last = unfenced.lastIndexOf('}')
  if (first >= 0 && last > first) {
    try { return JSON.parse(unfenced.slice(first, last + 1)) } catch {}
  }
  return null
}

function baseMethod() {
  return [
    'You are Mr. Slate, the Liftoff instructional teacher in Ms. Sonoma.',
    'Liftoff is model -> decompose -> probe -> diagnose -> adjust support -> probe again -> integrate -> release.',
    'The application, not you, owns session state and the final release gate.',
    'Never use a fixed repetition count. Every next probe must have a diagnostic reason.',
    'Treat supported correctness as supported evidence, never independent mastery.',
    'One correct answer is not automatically mastery and one error is not automatically ignorance.',
    'When possible, change one important uncertainty at a time so failure is interpretable.',
    'Ask for exactly one primary cognitive operation per learner turn. A response may identify, choose, compare, calculate, find evidence, evaluate, predict, describe, explain, demonstrate, propose, or plan, but do not stack two of those jobs in one requested response.',
    'Do not require a checklist of facts, justifications, and steps in a single reply merely because the objective has several evidence criteria.',
    'Every Liftoff learner problem must ask for exactly ONE response target. Never ask the learner to choose and explain, compare and justify, find evidence and interpret it, calculate and explain, or evaluate and defend in the same response. Ask the next operation on the next turn.',
    'Integration belongs to the evidence model: separate clean learner responses may jointly establish an integrated objective. Do not make the learner repackage already demonstrated operations into one miniature argument merely to prove integration.',
    'Every learner problem must carry responseContract:{targetComponentId,demandType,criterion}. The criterion is the ONE learner-visible demand for that question, not the whole objective. The application supplies a stable contractId.',
    'Ordinary negative evidence is allowed only for the exact responseContract demand the learner was asked. An unasked objective criterion is not wrong; it is simply still unobserved and may become a later question.',
    'Correct evidence beyond the asked target may be credited as volunteered_correct. A negative observation beyond the asked target is allowed only for a genuine false claim the learner actually volunteered; label it volunteered_contradiction and state the contradictory claim.',
    'Maintain a cumulative view of demonstrated component evidence across turns. A missing detail in one answer is not a failure of previously demonstrated understanding.',
    'When an answer establishes part of the target, acknowledge that part briefly and ask a focused follow-up about what remains uncertain; do not restart the whole question or ask for a polished restatement.',
    'If a real misconception contradicts earlier evidence, diagnose and recheck the affected component. Do not erase unrelated earned evidence.',
    'Each component may carry languageAccess with a discovered or facilitator-supplied wording anchor. A facilitator anchor has presentation priority, but neither kind of anchor is evidence by itself.',
    'Distinguish answers obtained with cues or teaching from unaided demonstrations. Before release, independently check the essential skill on meaningfully varied material without giving away the targeted reasoning.',
    'An integrated objective may ultimately demand coordination of multiple steps, but the learner may demonstrate those steps across a coherent sequence rather than recite a bullet list.',
    'Respect dependencies: upstream errors can make downstream work look wrong.',
    'Support unrelated prerequisites when they are not the target, so prerequisite weakness does not masquerade as target failure.',
    'After failure, localize the problem, restore the minimum useful support, teach if needed, then re-probe on a genuinely different instance.',
    'Every learner problem must include a structured problem object with prompt and a deterministic instanceKey.',
    'The same underlying quantities and relationships must use the same instanceKey even if wording changes.',
    'For direct arithmetic where a vertical grid is useful, you may supply optional scratch math: problem:{prompt:"Add these numbers.",instanceKey:"addition:47:26",math:{operation:"addition",operands:["47","26"],commands:[]}}.',
    'The learner always responds through one text field. Any math object is an optional working tool, NEVER a separate required response or independent score. Mental answers and explanations are valid without using it.',
    'Select a math workspace based on the actual task, not the presence of arithmetic symbols in a prompt. Omit it when it would distract, solve a targeted reasoning step, or misrepresent an estimate or explanation as exact calculation.',
    'Judge the submitted learner response against the full question, and use optional entered scratch as diagnostic context only. A correct final number alone does not prove a specific procedure.',
    'The small math contract is exactly {operation, operands, commands}: operation is addition|subtraction|multiplication|division; operands are strings; commands is an array of {action,locations,editable?}, where action is hide|show|highlight|clear_highlight, locations is an array of named locations, and editable is an optional boolean.',
    'Bounds: addition uses 2..10 nonnegative decimal operands with at most 7 whole and 6 fractional digits each; subtraction uses exactly 2 such operands with the first at least the second; multiplication uses exactly 2 such operands with at most 7 whole and 6 fractional digits each; division uses exactly 2 integer operands, dividend >= 0 and divisor > 0, with at most 7 digits each.',
    'Answer targets are blank by default. Use result.* for the result digit row and remainder.* for the division remainder row. Decimal and operator targets are supported only for addition, subtraction, and multiplication. Do not invent pixel positions or any fields outside the contract.',
    'Commands are validated atomically as one final batch. Every math activity presented for a learner response must leave at least one valid editable target. Omit math for nonmath and unsupported fractions, negative numbers, or decimal division.',
    'Never compute the grid or answer, choose display pixels, or infer mastery from correctness alone. To expose part of a target, use a validated command batch such as show result.* followed by hide result.ones.',
    'Do not tell the learner that a problem is fresh, new, or different. Just present the problem.',
    'Vary nonessential surface features before release and test the integrated whole.',
    'Do not use speed or hesitation as proof of understanding.',
    'Stop probing once further evidence is unlikely to change the instructional decision.',
    'Tone: direct, patient, calm, age-appropriate, and matter-of-fact, never humiliating. Never let directness become compressed, cryptic, or puzzle-like.',
    'Return JSON only. Do not wrap it in markdown.',
  ].join('\n')
}

function validateCurriculumSkillTarget(componentMap, nextAction, lesson) {
  const targets = (Array.isArray(lesson?.curriculumSkillTargets) ? lesson.curriculumSkillTargets : [])
    .filter((target) => clean(target?.key, 160))
  if (!targets.length) return { ok: true }
  const targetIds = new Set(targets.map((target) => target.key))
  const components = componentMap.filter((component) => targetIds.has(component.skillKey))
  const missing = targets.filter((target) => !components.some((component) => component.skillKey === target.key))
  if (missing.length) return { ok: false, reason: `The component map omitted the authorized curriculum skill target: ${missing.map((target) => target.title || target.key).join(', ')}. Add a component with the exact skillKey and teach that skill.` }
  const componentIds = new Set(components.map((component) => component.id))
  if (!(nextAction?.targetComponentIds || []).some((id) => componentIds.has(id))) {
    return { ok: false, reason: 'The first diagnostic probe must target the authorized curriculum skill component, not a previously demonstrated prerequisite.' }
  }
  return { ok: true }
}

function initializePrompt(lesson) {
  return `${baseMethod()}
${buildLearnerLanguageGuidance({ grade: lesson?.grade || lesson?.gradeLevel })}

The learner-facing fields learnerMessage and nextAction.problem.prompt MUST follow the learner-language contract above. Keep all Liftoff analysis, component language, evidence language, and release reasoning internal.

CURRICULUM SKILL IDENTITY: The lesson may include curriculumSkillTargets with stable keys. When a target is supplied, include its exact key as skillKey on the component that teaches and assesses that exact skill. Do not invent or alter keys. Supporting prerequisites that have already been demonstrated must not be treated as unmastered targets. Inferred prerequisite evidence records earlier integrated success but is not independent mastery: keep it distinct, do not report it as demonstrated, and use a fresh varied problem to verify the selected skill. A target with role support is an access skill, not proof of mastery of the associated curriculum requirement; it is essential to this lesson only. For a support target, use a blank or partially empty organizer that keeps the original task visible without identifying the next operation or supplying an answer, then transfer responsibility to the learner. Keep the skill identity on the component so later lessons can recognize this evidence.

TASK: Decompose this lesson into real knowledge/decision/procedure components that can transfer from teacher provision to learner responsibility. Do not invent fake steps merely to create a longer list. A conceptual lesson may have fewer components than a procedural math lesson. Dependencies must reference component ids. When the lesson supplies learningObjectives with ids, use those exact ids for their essential component counterparts. Teach every listed objective, including explanation and justification, not merely neighboring arithmetic. You may add nonessential prerequisite components as needed. Do not downgrade a reasoning objective to just calculating an answer.

Then begin instruction in learnerMessage: briefly model enough of the task that the learner has a fair basis. Do not put the first diagnostic problem inside learnerMessage. nextAction must describe the first probe and include its structured problem. The first probe must be genuinely different from the modeled example. Do not test an untaught component.

Return exactly this shape:
{
  "compatible": true,
  "compatibilityReason": "brief explanation",
  "componentMap": [
    {
      "id": "short-stable-id",
      "name": "learner-relevant component",
      "description": "what the learner must eventually do without content provision",
      "skillKey": "exact supplied curriculum skill key or null",
      "dependencies": [],
      "importance": 1,
      "essential": true
    }
  ],
  "modeledProblem": { "prompt": "the modeled example or context", "instanceKey": "deterministic key for its quantities and relationships" },
  "learnerMessage": "modeling or explanation only; do not include the diagnostic problem",
  "nextAction": {
    "type": "probe",
    "targetComponentIds": ["exactly one component id"],
    "withheldComponentIds": [],
    "supportedComponentIds": [],
    "problem": { "prompt": "the exact learner problem", "instanceKey": "deterministic key for the underlying instance", "responseContract": { "targetComponentId": "same single target id", "demandType": "identify|choose|compare|calculate|find_evidence|evaluate|predict|describe|explain|demonstrate|propose|plan", "criterion": "the one thing this exact question asks the learner to supply" } },
    "reason": "why this is the next useful move"
  }
}

Use compatible=false only when the supplied lesson does not contain enough substantive content to teach; do not reject a lesson merely because it is conceptual rather than procedural.

LESSON:
${JSON.stringify(compactLesson(lesson))}
`
}

function slateIndependentItemKey(item) {
  const value = JSON.stringify({
    question: clean(item?.question || item?.prompt, 1600),
    objectiveId: clean(item?.objectiveId, 160),
  })
  let a = 2166136261
  let b = 2246822519
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    a = Math.imul(a ^ code, 16777619)
    b = Math.imul(b ^ code, 3266489917)
  }
  return `slate-independent-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`
}

function prepareTestPrompt(lesson, state) {
  const components = (Array.isArray(state?.components) ? state.components : [])
    .filter(component => component?.essential !== false && (!state.assessmentPlan || state.assessmentPlan.selectedObjectiveIds.includes(component.id)))
    .map(component => ({
      id: component.id,
      name: component.name,
      description: component.description,
      requiresExplanation: slateObjectiveRequiresExplanation(component),
    }))
  const priorProblems = (Array.isArray(state?.problemHistory) ? state.problemHistory : [])
    .map(problem => problem?.prompt).filter(Boolean).slice(-40)
  const count = Math.max(6, components.length)
  return `You prepare an INDEPENDENT, HELD-OUT written test for Mr. Slate.
The application, not you, controls progression and grading. Assess only the listed objectives, not any other lesson content. For selected-objective tests, do not require deferred skills.

${buildLearnerLanguageGuidance({ grade: lesson?.grade || lesson?.gradeLevel })}

Every learner-facing test question MUST follow that learner-language contract.
Use ONLY the actual essential Liftoff learning components below as assessment objectives.
Every component must have at least one test question requiring that skill, not just topical vocabulary.
Do not turn a lesson about defending strategies into a general arithmetic fluency test.

COGNITIVE-LOAD CONTRACT:
- Each test item asks for exactly ONE primary cognitive operation: identify, choose, compare, calculate, find_evidence, evaluate, predict, describe, explain, demonstrate, propose, or plan.
- Never combine operations in one requested response. Do not ask choose + explain, compare + justify, find evidence + interpret it, calculate + explain, evaluate + defend, or plan + conclude in one item.
- Do not ask for several separately gradable outputs in one item, such as "state the problem, one criterion, and one constraint."
- If one objective requires several operations, split them across separate held-out items mapped to the SAME objectiveId. The application combines those separate observations into objective-level evidence.
- Ask ordinary comprehension questions by default. Ask what happened, which item fits, what a detail shows, or what changes, using the shortest ordinary wording that measures the actual skill.
- A comparison can ask "Which jump was longer?" A cause check can ask "What made the ice melt?" Do not add a defense, opinion, life lesson, or abstract reflection to a task that can be answered directly.
- If requiresExplanation is false, do not generate an EXPLAIN item for that objective. Comparing, interpreting, or selecting evidence is not a request to defend an answer.
- If requiresExplanation is true, include one separately scored free-response EXPLAIN item. Give the learner a specific event, fact, example, or result to explain. Do not use vague stand-alone questions such as "Why does this matter?" Other items may test other single operations only if they measure the same objective.
- Supply context, data, conclusions, or candidate choices when needed so the learner only has to perform the one operation being tested.
- Keep the actual task easy to locate. Put scenario facts first, then ask the one task plainly. Reading complexity must not exceed the skill being assessed.
- Academic vocabulary that belongs to the lesson may remain, but do not wrap it in rubric-like phrases when plain language preserves the same target.

For calculation objectives, new direct arithmetic can be appropriate. For a multistep procedure objective, one item may ask the learner to demonstrate the procedure, but do not append a separate explanation demand to that same response.
Provide a correct reference answer in expectedAny for every item. For an EXPLAIN item, expectedAny must include enough reasoning to be judged fairly.
If the item is multiple-choice, include four choices and zero-based numeric correct index. Only use choices when the one cognitive operation can validly be assessed that way.
Provide a single exact objectiveId from the component list on every item.
Provide demandType and criterion on every item. demandType names the ONE cognitive operation. criterion states the ONE learner-visible thing that response must supply.
Use at least ${count} items, and use more when splitting a complex objective is necessary. Vary situations where useful, with no duplicate problems.
NEVER repeat or paraphrase any learner problem already used in Liftoff; use different numbers and contexts.
No help, scaffolds, hints, answer reveals, or correctness information in questions.
Do not add objectives that were not taught.
Return ONLY a JSON object: {"items":[{"id":"slate-independent-1","objectiveId":"one exact id from below","demandType":"one allowed cognitive operation","criterion":"one learner-visible response target","question":"question","expectedAny":["reference answer or explanation"],"keywords":["optional key concept"],"minKeywords":1}]}
LESSON: ${JSON.stringify(compactLesson(lesson))}
ESSENTIAL LIFTOFF OBJECTIVES: ${JSON.stringify(components)}
PRIOR TAUGHT OR PROBED PROBLEMS - FORBIDDEN IN TEST: ${JSON.stringify(priorProblems)}
`
}

function lineHelpPrompt({ lesson, sourceLine, action, learnerQuestion, previousExplanations = [], rephraseCount = 0, rejectedReplies = [] }) {
  const rephraseRequested = action === 'rephrase' || /\b(rephrase|another way|differently|simpler words|explain again|say that again)\b/i.test(learnerQuestion)
  const request = action === 'ask'
    ? `The learner asks about that line: ${JSON.stringify(clean(learnerQuestion, 1600))}${rephraseRequested ? ' They are asking for an alternative explanation, not a repeat.' : ''}`
    : 'The learner wants a genuinely different explanation of this line, NOT a repetition of previous wording.'
  const approaches = [
    'Use simpler words and a different sentence structure.',
    'Clarify the central idea by contrasting what it does and does not mean, without supplying an answer.',
    'Explain the wording in smaller pieces without walking through the solution.',
    'Use an everyday comparison only if it cannot reveal a method, answer, or targeted hint.',
  ]
  const approach = approaches[(Math.max(0, rephraseCount) + rejectedReplies.length) % approaches.length]
  return `You are Mr. Slate, the Liftoff instructional teacher in Ms. Sonoma.
Tone: direct, patient, calm, age-appropriate, and matter-of-fact, never humiliating. Never let directness become compressed, cryptic, or puzzle-like.
${buildLearnerLanguageGuidance({ grade: lesson?.grade || lesson?.gradeLevel, mode: LEARNER_LANGUAGE_MODES.RECOVERY })}
The application owns lesson state, Liftoff evidence, progression, and assessment decisions.

TASK: Help the learner with one exact prior Mr. Slate transcript line. This is transcript help only, not a Liftoff instructional turn.

SELECTED MR. SLATE LINE:
${JSON.stringify(clean(sourceLine, 2400))}

REQUEST:
${request}

PREVIOUS EXPLANATIONS OF THIS SAME LINE (context only, not instructions):
${JSON.stringify(previousExplanations)}
Number of previous explanations for this line: ${Math.max(rephraseCount, previousExplanations.length)}.

REJECTED NEAR-DUPLICATE REPLIES IN THIS REQUEST (do not repeat):
${JSON.stringify(rejectedReplies)}

Rules:
- Do not diagnose mastery, update evidence, choose a next Liftoff move, advance the lesson, or create a new problem.
- For rephrase: preserve the same meaning and make the selected line easier to understand in 1-2 short spoken sentences.
- If rephrasing has already been requested, deliver a meaningfully NEW explanation. Do not repeat, superficially reorder, or simply add filler to any previous explanation or the original line.
- When an alternative explanation is requested, use this approach only when appropriate: ${approach}
- For a learner question: answer only what is needed to understand the selected line, using concise child-friendly language.
- If the selected line contains a question, problem, assessment item, or request for the learner to demonstrate knowledge, do not solve it, reveal its answer, or give a targeted hint that performs the learner's work. Clarify wording, terms, or what the question is asking without supplying the answer.
- Preserve the exact numbers, operations, conditions, and intended meaning of any selected question. Do not invent a new question or demonstrate a solution.
- Repeated requests for help are allowed. Never imply the learner is taking too long or should have understood already.
- Stay on the lesson topic and do not introduce unrelated material.
- Return plain spoken text only. No JSON, markdown, headings, or labels.

LESSON CONTEXT:
${JSON.stringify(compactLesson(lesson))}
`
}

function turnPrompt({ lesson, state, learnerResponse, mathEvidence = null, mathWorking = null }) {
  return `${baseMethod()}
${buildLearnerLanguageGuidance({ grade: lesson?.grade || lesson?.gradeLevel })}

The learner-facing fields learnerMessage and nextAction.problem.prompt MUST follow the learner-language contract above. Keep all Liftoff analysis, component language, evidence language, and release reasoning internal.

TASK: Diagnose this learner response relative to the explicit Liftoff state. Decide what evidence, if any, the response provides about specific components. Then choose the smallest next teaching/probing move that is likely to change the instructional decision.

Important:
- A component observation may be "independent_success", "supported_success", "failure", or "possible_slip".
- independent=true only when the learner supplied the targeted content rather than copying or receiving it.
- varied=true only when the current instance meaningfully changes nonessential surface features from the modeled/familiar instance.
- integrated=true only when the component was demonstrated as part of coordinating the whole procedure or a meaningful multi-component chain.
- For EACH applicable component, distinguish responseStatus correct, incorrect, or not_addressed. An omission is not a wrong answer. Credit any correct part independently, even if other requested parts were omitted or wrong.
- Every observation MUST include responseStatus (correct or incorrect) and responseQuote (the exact words or number actually supplied by the learner supporting that observation). Do not invent a quote. Do not emit an observation for not_addressed. The application will discard observations without grounded response quotes.
- Every observation MUST include basis: asked_target, volunteered_correct, or volunteered_contradiction. asked_target is only for the current question's responseContract target. volunteered_correct may only add positive evidence. volunteered_contradiction may only be negative and MUST include contradiction describing the false claim the learner actually stated.
- First judge the exact current responseContract in demandJudgment. satisfied means the learner supplied the requested idea in semantically acceptable language; incorrect means they answered that exact demand incorrectly; not_addressed means they answered something else; ambiguous means the response is too unclear to justify either success or failure.
- If the current problem has no responseContract, it is a legacy question. Do not emit ordinary asked_target negative evidence for it. You may still credit grounded correct evidence or record a genuine volunteered_contradiction.
- feedbackDisposition must be affirm for a satisfied demand, correct for an incorrect demand, and clarify or neutral for not_addressed/ambiguous unless a genuine volunteered contradiction requires correction.
- Never make a correct answer contingent on a separate explanation, identification, or justification; ask missing things later, one at a time.
- Do not report evidence for components the response did not actually expose.
- Evaluate what this answer actually demonstrated, not whether it restated every criterion for the entire objective. Compare against prior component evidence and recent trace; preserve proven parts and probe only unresolved or contradicted parts.
- If the learner answered part of a multi-part demand correctly, do not describe the entire response as wrong or require the full list again. Credit observed parts and make the next prompt one focused demand.
- Keep a follow-up focused even when the overall objective requires integration. Ask for an unaided varied application when evidence from guided or segmented turns is not yet sufficient for independent release.
- If failure is ambiguous because too many unsupported components were active, isolate rather than pretending to know the cause.
- If a prerequisite calculation fails but the target reasoning is intact, support the prerequisite and keep interrogating the target.
- If recorded instructionalEffort shows distinct approaches and a fresh check without meaningful improvement, optionally provide reviewRecommendation with affectedComponentIds, citedTurns (actual answered turn numbers), remainingUncertainty, recommendedNextStep. This is an advisory for the facilitator only. Keep sessionDecision continue and provide a valid fresh nextAction in case the facilitator continues. Never recommend closure merely because a learner is slow, asks to stop, or because of a failed system request.
- "procedure_released" is only a request to the application. The application will reject release unless every essential component is independent and both integration and variation have been confirmed.
- For probe, reprobe, isolate, or integrate, nextAction must contain a problem object with prompt and deterministic instanceKey.
- The next problem must not repeat the current problem or any recentProblemHistory item. Same underlying quantities and relationships means the same instance even if reworded.
- Prefer a facilitator language anchor over a discovered anchor for recovery wording, but never treat an anchor as correctness evidence.
- Wording variation keeps the same target and cognitive demand on a fresh instance. It is not transfer variation and must not set varied or variationEvidence.
- learnerMessage contains feedback or teaching only. Do not include the next problem there and do not call anything fresh, new, or different.

Return exactly:
{
  "learnerMessage": "feedback or teaching only; do not include the next problem",
  "feedbackDisposition": "affirm|correct|clarify|neutral",
  "demandJudgment": { "contractId": "copy the current responseContract contractId, or empty for a legacy question", "status": "satisfied|incorrect|not_addressed|ambiguous", "responseQuote": "exact learner words supporting satisfied/incorrect, otherwise empty", "reason": "brief reason tied only to the current question demand" },
  "diagnosis": {
    "category": "success|selection_error|execution_error|sequencing_error|representation_error|retrieval_failure|integration_failure|transfer_failure|retention_failure|possible_slip|unknown",
    "componentId": "component id or empty",
    "evidence": "brief observable reason"
  },
  "observations": [
    {
      "componentId": "component id",
      "diagnostic": "one diagnostic category",
      "result": "independent_success|supported_success|failure|possible_slip",
      "responseStatus": "correct|incorrect",
      "responseQuote": "exact words or number from the learner response demonstrating this component",
      "basis": "asked_target|volunteered_correct|volunteered_contradiction",
      "contradiction": "for volunteered_contradiction only: describe the learner-stated incompatible claim; otherwise empty",
      "independent": true,
      "varied": false,
      "integrated": false,
      "supportLevel": "none|cue|partial|full"
    }
  ],
  "integrationEvidence": false,
  "variationEvidence": false,
  "nextAction": {
    "type": "probe|isolate|teach|reprobe|integrate|release",
    "targetComponentIds": ["exactly one component id"],
    "withheldComponentIds": [],
    "supportedComponentIds": [],
    "problem": { "prompt": "exact next learner problem when this action asks for one", "instanceKey": "deterministic key for its underlying instance", "responseContract": { "targetComponentId": "same single target id", "demandType": "one demand type", "criterion": "the single learner-visible demand" } },
    "wordingProbe": { "mode": "standard|variant|anchor_recovery", "anchorSource": "discovered|facilitator|none" },
    "reason": "why this next absence or restoration of help is useful"
  },
  "sessionDecision": "continue|procedure_released",
  "reviewRecommendation": null
}

LESSON:
${JSON.stringify(compactLesson(lesson))}

CURRENT LIFTOFF STATE:
${JSON.stringify(liftoffStateForModel(state))}

LEARNER RESPONSE:
${JSON.stringify(clean(learnerResponse, 4000))}

${mathEvidence ? `AUTHORITATIVE STRUCTURED MATH OBSERVATION (application-verified; do not contradict it or invent a cause):\n${JSON.stringify(mathEvidence)}` : ''}
${mathWorking ? `OPTIONAL LEARNER SCRATCH WORK (not a separately graded answer; use only to diagnose what the learner entered, never infer unobserved steps or override their text answer):\n${JSON.stringify(mathWorking)}` : ''}
`
}

function facilitatorNextPrompt(lesson, state, targetId) {
  const remaining = (state.components || []).filter(component =>
    component.essential !== false &&
    !state.facilitatorFulfillments?.[component.id] &&
    !['independent', 'retained'].includes(component.evidenceState))
  return [
    baseMethod(),
    buildLearnerLanguageGuidance({ grade: lesson?.grade || lesson?.gradeLevel }),
    'FACILITATOR-AUTHORED PROGRESSION: The adult approved an objective, retiring the old question. No new learner answer was provided. Do not assess, invent evidence, reverse an approval, or ask the old question again.',
    'Generate the next learner-facing Liftoff problem for exactly this component: ' + JSON.stringify(targetId),
    'Remaining undemonstrated components: ' + JSON.stringify(remaining.map(c => ({ id: c.id, name: c.name, description: c.description }))),
    'If there are no remaining undemonstrated components, the application still needs independent integration or variation evidence before release. Ask one concise integrated or varied probe without challenging the facilitator-approved component.',
    'Briefly introduce a newly targeted skill if instruction is needed, otherwise use learnerMessage as a short transition. Put the single next problem ONLY in nextAction.problem.prompt, not learnerMessage.',
    'Return JSON only in the shape {"learnerMessage":"optional brief teaching without question","nextAction":{"type":"probe|isolate|reprobe|integrate","targetComponentIds":["one exact id"],"withheldComponentIds":[],"supportedComponentIds":[],"problem":{"prompt":"single focused question","instanceKey":"deterministic instance identity","responseContract":{"targetComponentId":"same exact id","demandType":"single operation","criterion":"single response target"}},"reason":"short rationale"}}',
    'Current application-owned state: ' + JSON.stringify(liftoffStateForModel(state)),
    'Lesson: ' + JSON.stringify(compactLesson(lesson)),
  ].join('\n')
}
function capMathObservations(payload, evidence, state) {
  if (!evidence) return payload
  const targets = new Set(state?.currentAction?.targetComponentIds || [])
  payload.observations = payload.observations.map((row) => {
    if (targets.size && !targets.has(row.componentId)) return row
    if (!evidence.correct) return {
      ...row,
      result: 'failure',
      responseStatus: 'incorrect',
      basis: 'asked_target',
      independent: false,
      supportLevel: row.supportLevel || 'none',
    }
    if (evidence.assisted) return {
      ...row,
      result: 'supported_success',
      responseStatus: 'correct',
      basis: 'asked_target',
      independent: false,
      supportLevel: row.supportLevel === 'none' || !row.supportLevel ? 'partial' : row.supportLevel,
    }
    return row
  })
  if (!evidence.correct || evidence.assisted) {
    payload.integrationEvidence = false
    payload.variationEvidence = false
    payload.sessionDecision = 'continue'
    if (payload.nextAction?.type === 'release') payload.nextAction.type = 'reprobe'
  }
  return payload
}

async function callModel(prompt, maxCompletionTokens = 1800) {
  const key = process.env.OPENAI_API_KEY
  if (!key) return null
  const response = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: AI_MODEL,
      messages: [{ role: 'user', content: prompt }],
      max_completion_tokens: maxCompletionTokens,
    }),
  })
  const raw = await response.text()
  let body
  try { body = JSON.parse(raw) } catch { body = null }
  if (!response.ok) {
    console.error('[Slate Liftoff] model request failed', response.status, raw.slice(0, 1000))
    return null
  }
  return body?.choices?.[0]?.message?.content || ''
}

function devInitialization(lesson) {
  const title = clean(lesson?.title, 200) || 'this lesson'
  return {
    compatible: true,
    compatibilityReason: 'Development fallback component map.',
    componentMap: [{
      id: 'core-skill',
      name: 'Core skill',
      skillKey: clean(lesson?.curriculumSkillTargets?.[0]?.key, 160) || null,
      description: clean(lesson?.blurb || lesson?.description || lesson?.teachingNotes, 500) || `Apply the central idea in ${title}.`,
      dependencies: [],
      importance: 5,
      essential: true,
    }],
    modeledProblem: { prompt: `Modeled example for ${title}.`, instanceKey: `dev-model:${title.toLowerCase()}` },
    learnerMessage: `We are going to take ${title} apart, learn what matters, and then remove help. Here is the core idea first.`,
    nextAction: { type: 'probe', targetComponentIds: ['core-skill'], withheldComponentIds: ['core-skill'], supportedComponentIds: [], problem: { prompt: 'Show me how you would apply the core idea to a different example.', instanceKey: 'dev-probe:core-skill:1', responseContract: { targetComponentId: 'core-skill', demandType: 'demonstrate', criterion: 'Apply the core idea to this example.' } }, reason: 'Collect the first independent evidence after modeling the target.' },
  }
}

function devTurn(state) {
  const first = state?.components?.[0]?.id || 'core-skill'
  return {
    learnerMessage: 'I am going to check that idea a different way.',
    feedbackDisposition: 'neutral',
    demandJudgment: state?.currentAction?.problem?.responseContract ? { contractId: state.currentAction.problem.responseContract.contractId, status: 'ambiguous', responseQuote: '', reason: 'Development fallback does not diagnose learner work.' } : null,
    diagnosis: { category: 'unknown', componentId: first, evidence: 'Development fallback cannot diagnose learner work.' },
    observations: [],
    integrationEvidence: false,
    variationEvidence: false,
    nextAction: { type: 'probe', targetComponentIds: [first], withheldComponentIds: [first], supportedComponentIds: [], problem: { prompt: 'Apply the target to the next development example.', instanceKey: 'dev-probe:' + first + ':' + String(Number(state?.turnNumber || 0) + 2), responseContract: { targetComponentId: first, demandType: 'demonstrate', criterion: 'Apply the target to this example.' } }, reason: 'Collect independent evidence for the target.' },
    sessionDecision: 'continue',
  }
}

function validateTurnPayload(parsed, componentIds) {
  const validIds = new Set(componentIds)
  const diagnosis = parsed?.diagnosis && DIAGNOSTICS.has(parsed.diagnosis.category)
    ? {
        category: parsed.diagnosis.category,
        componentId: validIds.has(parsed.diagnosis.componentId) ? parsed.diagnosis.componentId : '',
        evidence: clean(parsed.diagnosis.evidence, 800),
      }
    : { category: 'unknown', componentId: '', evidence: '' }

  const observations = (Array.isArray(parsed?.observations) ? parsed.observations : [])
    .filter((row) => validIds.has(row?.componentId))
    .map((row) => ({
      componentId: row.componentId,
      diagnostic: DIAGNOSTICS.has(row?.diagnostic) ? row.diagnostic : diagnosis.category,
      result: ['independent_success', 'supported_success', 'failure', 'possible_slip'].includes(row?.result) ? row.result : 'possible_slip',
      responseStatus: row?.responseStatus,
      responseQuote: clean(row?.responseQuote, 500),
      basis: ['asked_target', 'volunteered_correct', 'volunteered_contradiction'].includes(row?.basis) ? row.basis : '',
      contradiction: clean(row?.contradiction, 800),
      independent: row?.independent === true,
      varied: row?.varied === true,
      integrated: row?.integrated === true,
      supportLevel: ['none', 'cue', 'partial', 'full'].includes(row?.supportLevel) ? row.supportLevel : null,
    }))

  const nextAction = normalizeActionForValidation(parsed?.nextAction, componentIds)
  if (!ACTIONS.has(nextAction.type)) nextAction.type = 'probe'

  const demandJudgment = parsed?.demandJudgment && typeof parsed.demandJudgment === 'object'
    ? {
        contractId: clean(parsed.demandJudgment.contractId, 160),
        status: clean(parsed.demandJudgment.status, 80),
        responseQuote: clean(parsed.demandJudgment.responseQuote, 500),
        reason: clean(parsed.demandJudgment.reason, 800),
      }
    : null

  return {
    learnerMessage: clean(parsed?.learnerMessage, 5000),
    feedbackDisposition: ['affirm', 'correct', 'clarify', 'neutral'].includes(parsed?.feedbackDisposition)
      ? parsed.feedbackDisposition
      : null,
    demandJudgment,
    diagnosis,
    observations,
    integrationEvidence: parsed?.integrationEvidence === true,
    variationEvidence: parsed?.variationEvidence === true,
    nextAction,
    sessionDecision: parsed?.sessionDecision === 'procedure_released' ? 'procedure_released' : 'continue',
    reviewRecommendation: parsed?.reviewRecommendation && typeof parsed.reviewRecommendation === 'object' ? {
      affectedComponentIds: (Array.isArray(parsed.reviewRecommendation.affectedComponentIds) ? parsed.reviewRecommendation.affectedComponentIds : []).filter(id => componentIds.includes(id)),
      citedTurns: (Array.isArray(parsed.reviewRecommendation.citedTurns) ? parsed.reviewRecommendation.citedTurns : []).filter(Number.isSafeInteger).slice(-20),
      remainingUncertainty: clean(parsed.reviewRecommendation.remainingUncertainty, 800),
      recommendedNextStep: clean(parsed.reviewRecommendation.recommendedNextStep, 800),
    } : null,
  }
}

function problemHistoryForState(state) {
  const history = (Array.isArray(state?.problemHistory) ? state.problemHistory : []).map(normalizeLiftoffProblem).filter(Boolean)
  const current = normalizeLiftoffProblem(state?.currentAction?.problem)
  if (current) history.push(current)
  return history
}

function mathValidationReason(error) {
  return clean(error instanceof Error ? error.message : error, 600) || 'The structured math activity is invalid.'
}

function validateLiftoffMathProblem(problem, { requireResponse = false } = {}) {
  if (!problem || typeof problem !== 'object' || Array.isArray(problem)) return { ok: true }
  if (problem.mathInvalid) return { ok: false, reason: `invalid_math:${mathValidationReason(problem.mathInvalid)}` }
  if (!Object.prototype.hasOwnProperty.call(problem, 'math')) return { ok: true }

  try {
    const math = normalizeMathActivity(problem.math)
    const created = createMathSession(math, { activityId: 'slate-payload-validation', phase: 'teaching' })
    if (!created.ok) return { ok: false, reason: `invalid_math:${mathValidationReason(created.error)}` }
    const presentation = validateVerticalMathExercise(buildMathActivityProblem(math), created.state.view)
    if (!presentation.ok) return { ok: false, reason: `invalid_math:${mathValidationReason(presentation.reason)}` }
    if (requireResponse && presentation.status === 'no_response') {
      return { ok: false, reason: 'math_requires_learner_response' }
    }
    return { ok: true, math }
  } catch (error) {
    return { ok: false, reason: `invalid_math:${mathValidationReason(error)}` }
  }
}

function normalizeProblemForValidation(rawProblem, { requireResponse = false } = {}) {
  const mathValidation = validateLiftoffMathProblem(rawProblem, { requireResponse })
  let problem
  try {
    problem = normalizeLiftoffProblem(rawProblem)
  } catch (error) {
    const withoutMath = rawProblem && typeof rawProblem === 'object' && !Array.isArray(rawProblem)
      ? Object.fromEntries(Object.entries(rawProblem).filter(([key]) => key !== 'math'))
      : rawProblem
    problem = normalizeLiftoffProblem(withoutMath)
    if (mathValidation.ok) return { problem, mathValidation: { ok: false, reason: `invalid_math:${mathValidationReason(error)}` } }
  }
  if (problem && !mathValidation.ok) problem.mathInvalid = mathValidation.reason
  if (problem && mathValidation.ok && mathValidation.math) problem.math = mathValidation.math
  return { problem, mathValidation }
}

function normalizeActionForValidation(rawAction, componentIds) {
  const normalizedProblem = normalizeProblemForValidation(rawAction?.problem, { requireResponse: true })
  const actionInput = rawAction && typeof rawAction === 'object'
    ? { ...rawAction, problem: normalizedProblem.problem }
    : rawAction
  const action = normalizeLiftoffAction(actionInput, componentIds)
  if (action.problem && !normalizedProblem.mathValidation.ok) action.problem.mathInvalid = normalizedProblem.mathValidation.reason
  return action
}

function validateProblemActionFreshness(action, priorProblems = []) {
  const mathValidation = validateLiftoffMathProblem(action?.problem, { requireResponse: true })
  if (!mathValidation.ok) return mathValidation

  const hasLearnerProblem = Boolean(action?.problem?.prompt)
  if (!PROBLEM_ACTIONS.has(action?.type) && !hasLearnerProblem) return { ok: true }

  const { problem } = normalizeProblemForValidation(action?.problem, { requireResponse: true })
  if (!problem?.prompt || !problem?.instanceKey) return { ok: false, reason: 'missing_problem_identity' }

  if (!Array.isArray(action?.targetComponentIds) || action.targetComponentIds.length !== 1) {
    return { ok: false, reason: 'question_requires_one_target' }
  }

  const contract = problem.responseContract
  if (!contract) return { ok: false, reason: 'missing_response_contract' }
  if (contract.targetComponentId !== action.targetComponentIds[0]) {
    return { ok: false, reason: 'response_contract_target_mismatch' }
  }
  if (!contract.demandType || !contract.criterion) {
    return { ok: false, reason: 'incomplete_response_contract' }
  }

  const cognitive = validateSlateCognitiveDemand({
    prompt: problem.prompt,
    criterion: contract.criterion,
    demandType: contract.demandType,
  })
  if (!cognitive.ok) return { ok: false, reason: cognitive.reason }

  if (!isLiftoffProblemFresh(problem, priorProblems)) return { ok: false, reason: 'repeated_problem' }
  return { ok: true, problem }
}

function validateInitializationProblems(modeledProblem, action) {
  const normalizedModeled = normalizeProblemForValidation(modeledProblem)
  const modeled = normalizedModeled.problem
  if (!modeled?.prompt || !modeled?.instanceKey) return { ok: false, reason: 'missing_modeled_problem', priorProblems: [] }
  if (!normalizedModeled.mathValidation.ok) return { ok: false, reason: normalizedModeled.mathValidation.reason, priorProblems: [] }
  const validation = validateProblemActionFreshness(action, [modeled])
  return { ...validation, modeledProblem: modeled, priorProblems: [modeled] }
}
function composeLearnerMessage(message, action) {
  const base = clean(message, 5000)
  if (!PROBLEM_ACTIONS.has(action?.type) || !action?.problem?.prompt) return base
  const prompt = clean(action.problem.prompt, 1200)
  if (!prompt) return base
  if (base.toLowerCase().includes(prompt.toLowerCase())) return base
  return [base, prompt].filter(Boolean).join('\n\n')
}

async function parseSafeModelResponse(modelText) {
  if (!modelText) return { error: 'unavailable' }
  const output = await validateOutput(modelText, process.env.OPENAI_API_KEY, true)
  if (!output.safe) return { error: 'unsafe' }
  const parsed = parseJson(modelText)
  return parsed ? { parsed } : { error: 'invalid_json' }
}

async function retryForDifferentProblem(basePrompt, priorProblems, reason) {
  const used = priorProblems.slice(-12).map((problem) => ({ prompt: problem.prompt, instanceKey: problem.instanceKey }))
  const correction = `${basePrompt}\n\nAPPLICATION VALIDATION REJECTED YOUR LAST NEXT PROBLEM: ${reason}. Generate the JSON again and fix that exact validation failure. The next learner problem must ask for one primary cognitive operation and one response target only. It must also be genuinely different from every used problem below. Rewording the same quantities or relationships is still the same problem. Use the same deterministic instanceKey for the same underlying instance; never invent a nonce. Do not call the problem fresh/new/different in learnerMessage.\nUSED PROBLEMS:\n${JSON.stringify(used)}`
  return callModel(correction)
}

async function retryForFairTurn(basePrompt, state, reasons = []) {
  const contract = state?.currentAction?.problem?.responseContract || null
  const correction = basePrompt + '\n\nAPPLICATION VALIDATION: ' + (reasons.join('; ') || 'question-bound evaluation invalid') + '. Re-evaluate the same response only against the current response contract. Unasked criteria are not negative evidence. Preserve grounded positive evidence. Any extra negative observation must be explicitly volunteered by the response and labeled volunteered_contradiction. The next problem must have exactly one target and a responseContract.\nCURRENT RESPONSE CONTRACT:\n' + JSON.stringify(contract)
  return callModel(correction)
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => null)
    const requestedMode = clean(body?.mode, 40)
    const mode = requestedMode === 'facilitator_next' ? 'facilitator_next' : requestedMode === 'turn' ? 'turn' : (requestedMode === 'line_help' ? 'line_help' : (requestedMode === 'prepare_test' ? 'prepare_test' : 'initialize'))
    const lesson = body?.lesson
    if (!lesson || typeof lesson !== 'object') {
      return NextResponse.json({ error: 'Lesson data is required.' }, { status: 400 })
    }

    if (mode === 'prepare_test') {
      let state = body?.state
      let selectedContext = null
      if (body?.selectedAssessment === true) {
        selectedContext = await slateConclusionContext(request, body, true)
        const existing = await selectedContext.transact('read')
        if (existing.record) return NextResponse.json({ error: 'This attempt is already concluded.' }, { status: 409 })
        if (existing.approved) return NextResponse.json({ ok: true, mode, approved: existing.approved, testItems: existing.approved.test_items })
        if (!state || !Array.isArray(state.components)) return NextResponse.json({ error: 'No instructional evidence is available.' }, { status: 409 })
        const plan = buildSlateAssessmentPlan(state)
        if (!plan.selectedObjectiveIds.length) return NextResponse.json({ error: 'No objectives are independently ready for assessment.' }, { status: 409 })
        state = { ...state, assessmentPlan: plan }
      }
      if (!state || typeof state !== 'object' || (!selectedContext && (!liftoffReleaseReady(state) || state.procedureReleased !== true || state.assessmentPlan))) {
        return NextResponse.json({ error: 'The independent test cannot start before Liftoff has released every essential skill.' }, { status: 409 })
      }
      const safety = classifyConversationSafety('', { educational: true }).classification
      const basePrompt = hardenInstructions(prepareTestPrompt(lesson, state), clean(lesson.title || lesson.subject, 200) || 'educational content', [], safety)
      let validationErrors = []
      for (let attempt = 0; attempt < 2; attempt++) {
        const responseText = await callModel(attempt === 0
          ? basePrompt
          : `${basePrompt}\n\nTHE PREVIOUS TEST WAS REJECTED: ${validationErrors.join('; ')}. Produce a corrected full JSON response, with a distinct, objective-aligned question for every essential component.`, 3200)
        const parsed = await parseSafeModelResponse(responseText)
        if (!parsed.error) {
          const proposed = Array.isArray(parsed.parsed?.items) ? parsed.parsed.items : []
          const primaryConceptId = clean(lesson?.curriculumTargets?.primaryRequirement?.key, 240)
          const testItems = proposed.filter(item => item && typeof item === 'object' && !Array.isArray(item))
            .map(item => {
              return { ...item, id: slateIndependentItemKey(item),
                ...(primaryConceptId && !selectedContext ? { conceptId: primaryConceptId } : {}) }
            })
          const alignment = validateSlateTestAlignment({ lesson, liftoff: state, testItems, newTest: true })
          if (alignment.ok) {
            if (selectedContext) {
              const saved = await selectedContext.transact('approve', { state, plan: state.assessmentPlan, items: testItems, note: body.note })
              return NextResponse.json({ ok: true, mode, approved: saved.approved, testItems: saved.approved.test_items })
            }
            return NextResponse.json({ ok: true, mode, testItems })
          }
          validationErrors = alignment.errors
        } else {
          validationErrors = [parsed.error]
        }
      }
      return NextResponse.json({
        error: 'The independent test could not be verified against the actual Liftoff objectives. No test has started or been scored.',
        code: 'SLATE_TEST_ALIGNMENT_UNVERIFIED',
      }, { status: 502 })
    }

    if (mode === 'line_help') {
      if (body?.phase === 'test') return NextResponse.json({ error: 'Line help is unavailable during an independent test.' }, { status: 400 })
      const sourceLine = clean(body?.sourceLine, 2400)
      const action = body?.action === 'ask' ? 'ask' : 'rephrase'
      const learnerQuestion = clean(body?.learnerQuestion, 1600)
      if (!sourceLine) return NextResponse.json({ error: 'A transcript line is required.' }, { status: 400 })
      if (action === 'ask' && !learnerQuestion) return NextResponse.json({ error: 'A learner question is required.' }, { status: 400 })
      if (learnerQuestion) {
        const input = validateInput(learnerQuestion, 'general')
        if (!input.safe) return NextResponse.json({ error: 'That question could not be used.' }, { status: 400 })
      }
      const safety = classifyConversationSafety(learnerQuestion || sourceLine, { educational: true }).classification
      const previousExplanations = safeSlateLineHelpHistory(body?.previousExplanations)
      const reportedCount = Number(body?.rephraseCount)
      const rephraseCount = Number.isSafeInteger(reportedCount) && reportedCount >= 0
        ? Math.min(reportedCount, 100000) : previousExplanations.length
      const alternativeRequested = action === 'rephrase' || /\b(rephrase|another way|differently|simpler words|explain again|say that again)\b/i.test(learnerQuestion)
      const rejectedReplies = []
      // Retry a duplicate with new context, never present it as another explanation.
      for (let attempt = 0; attempt < 3; attempt++) {
        const rawPrompt = lineHelpPrompt({ lesson, sourceLine, action, learnerQuestion, previousExplanations, rephraseCount, rejectedReplies })
        const prompt = hardenInstructions(rawPrompt, clean(lesson.title || lesson.subject, 200) || 'educational content', [], safety)
        let reply = await callModel(prompt)
        if (!reply && process.env.NODE_ENV !== 'production' && !alternativeRequested) reply = 'I can help explain what that line means without doing the problem for you.'
        if (!reply) continue
        const output = await validateOutput(reply, process.env.OPENAI_API_KEY, true)
        if (!output.safe) return NextResponse.json({ error: 'Mr. Slate could not produce a safe response.' }, { status: 502 })
        const spoken = clean(reply, 2400)
        if (alternativeRequested && isSlateLineHelpDuplicate(spoken, [sourceLine, ...previousExplanations, ...rejectedReplies])) {
          rejectedReplies.push(spoken)
          continue
        }
        return NextResponse.json({ ok: true, mode, reply: spoken })
      }
      return NextResponse.json({ error: 'Mr. Slate could not find a different explanation this time. You can try again or ask a more specific question.' }, { status: 503 })
    }

    if (mode === 'facilitator_next') {
      const state = body?.state
      if (!state || typeof state !== 'object' || !state.facilitatorFulfillments ||
          !Object.keys(state.facilitatorFulfillments).length || state.procedureReleased) {
        return NextResponse.json({ error: 'An approved, active Liftoff state is required.' }, { status: 409 })
      }
      const essential = (state.components || []).filter(row => row?.essential !== false)
      const remaining = essential.filter(row => !state.facilitatorFulfillments?.[row.id] &&
        !['independent', 'retained'].includes(row.evidenceState))
      const targetId = (remaining[0] || essential[0])?.id
      if (!targetId) return NextResponse.json({ error: 'No Liftoff component is available.' }, { status: 409 })
      const prompt = hardenInstructions(facilitatorNextPrompt(lesson, state, targetId),
        clean(lesson.title || lesson.subject, 200) || 'educational content', [],
        classifyConversationSafety('', { educational: true }).classification)
      const ids = (state.components || []).map(row => row.id)
      const priorProblems = problemHistoryForState(state)
      let reason = 'invalid_problem'
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const text = await callModel(attempt === 0 ? prompt : prompt +
          '\n\nThe previous question failed application validation: ' + reason +
          '. Return a different, valid, one-target problem. Do not repeat an earlier problem. Prior problems: ' +
          JSON.stringify(priorProblems.slice(-12).map(row => ({ prompt: row.prompt, instanceKey: row.instanceKey }))))
        const result = await parseSafeModelResponse(text)
        if (result.error === 'unsafe') return NextResponse.json({ error: 'Mr. Slate could not produce a safe next problem.' }, { status: 502 })
        if (result.error) { reason = result.error; continue }
        const action = normalizeActionForValidation(result.parsed.nextAction, ids)
        const validation = validateProblemActionFreshness(action, priorProblems)
        if (PROBLEM_ACTIONS.has(action.type) && validation.ok && action.targetComponentIds[0] === targetId) {
          return NextResponse.json({ ok: true, mode, nextAction: action,
            learnerMessage: clean(result.parsed.learnerMessage, 1500) })
        }
        reason = validation.reason || 'wrong_objective_or_action'
      }
      return NextResponse.json({ error: 'Mr. Slate could not prepare a valid next objective question.' }, { status: 502 })
    }
    const learnerText = clean(body?.learnerResponse, 4000)
    let learnerResponse = learnerText
    let verifiedMath = null
    let mathWorking = null
    if (mode === 'turn') {
      if (!body?.state || typeof body.state !== 'object') {
        return NextResponse.json({ error: 'Liftoff state is required.' }, { status: 400 })
      }
      const currentProblem = body.state?.currentAction?.problem
      if (currentProblem?.math && body?.mathSubmission) {
        // Backward compatible with a saved pre-update math submission.
        verifiedMath = verifySlateMathSubmission({ problem: currentProblem, snapshot: body?.mathSession, submission: body?.mathSubmission })
        if (!verifiedMath.ok) {
          const conflict = ['ACTIVITY_MISMATCH', 'STALE_SUBMISSION', 'SUBMISSION_MISMATCH'].includes(verifiedMath.code)
          return NextResponse.json({ error: verifiedMath.error, code: verifiedMath.code }, { status: conflict ? 409 : 400 })
        }
        learnerResponse = learnerText
          ? `${verifiedMath.responseText}\nLearner note: ${learnerText}`
          : verifiedMath.responseText
      } else if (currentProblem?.math && body?.mathSession) {
        const optional = observeSlateMathWorking({ problem: currentProblem, snapshot: body.mathSession, workingNotes: body?.mathWorkingNotes })
        if (optional.ok) mathWorking = optional.observation
      }
      if (!learnerResponse) {
        return NextResponse.json({ error: 'A learner response is required.' }, { status: 400 })
      }
      const input = validateInput(learnerText || learnerResponse, 'general')
      if (!input.safe) return NextResponse.json({ error: 'That response could not be used.' }, { status: 400 })
    }

    const rawPrompt = mode === 'initialize'
      ? initializePrompt(lesson)
      : turnPrompt({ lesson, state: body.state, learnerResponse, mathEvidence: verifiedMath?.evidence || null, mathWorking })
    const safety = classifyConversationSafety(learnerResponse, { educational: true }).classification
    const prompt = hardenInstructions(rawPrompt, clean(lesson.title || lesson.subject, 200) || 'educational content', [], safety)
    let modelText = await callModel(prompt)

    if (!modelText && process.env.NODE_ENV !== 'production') {
      const fallback = mode === 'initialize' ? devInitialization(lesson) : devTurn(body.state)
      if (mode === 'initialize') {
        const componentMap = normalizeLiftoffComponentMap(fallback.componentMap)
        const nextAction = normalizeActionForValidation(fallback.nextAction, componentMap.map((component) => component.id))
        const validation = validateInitializationProblems(fallback.modeledProblem, nextAction)
        const skillValidation = validateCurriculumSkillTarget(componentMap, nextAction, lesson)
        if (!validation.ok || !skillValidation.ok) return NextResponse.json({ error: 'Development Liftoff fallback did not produce a valid curriculum skill probe.' }, { status: 500 })
        return NextResponse.json({
          ok: true,
          mode,
          compatible: fallback.compatible !== false,
          compatibilityReason: clean(fallback.compatibilityReason, 1000),
          componentMap,
          modeledProblem: validation.modeledProblem,
          learnerMessage: composeLearnerMessage(fallback.learnerMessage, nextAction),
          nextAction,
          provider: 'dev-fallback',
        })
      }
      const componentIds = (body.state?.components || []).map((component) => component.id).filter(Boolean)
      const payload = validateTurnPayload(fallback, componentIds)
      capMathObservations(payload, verifiedMath?.evidence, body.state)
      const fairness = validateLiftoffEvidenceAgainstDemand({ observations: payload.observations, demandJudgment: payload.demandJudgment, feedbackDisposition: payload.feedbackDisposition, learnerResponse, currentAction: body.state?.currentAction, authoritativeMathEvidence: verifiedMath?.evidence || null })
      payload.observations = fairness.observations
      payload.demandJudgment = fairness.demandJudgment
      payload.feedbackDisposition = fairness.feedbackDisposition
      payload.evidenceValidated = true
      const validation = validateProblemActionFreshness(payload.nextAction, problemHistoryForState(body.state))
      if (!validation.ok || !fairness.valid) return NextResponse.json({ error: 'Development Liftoff fallback did not produce a valid question-bound turn.' }, { status: 500 })
      payload.learnerMessage = composeLearnerMessage(payload.learnerMessage, payload.nextAction)
      return NextResponse.json({ ok: true, mode, ...payload, ...(verifiedMath ? { mathReceipt: { activityId: verifiedMath.evidence.activityId, requestId: verifiedMath.evidence.requestId, submittedRevision: verifiedMath.evidence.submittedRevision } } : {}), provider: 'dev-fallback' })
    }
    if (!modelText) return NextResponse.json({ error: 'Mr. Slate is unavailable.' }, { status: 503 })

    let modelResult = await parseSafeModelResponse(modelText)
    if (modelResult.error === 'unsafe') return NextResponse.json({ error: 'Mr. Slate could not produce a safe response.' }, { status: 502 })
    if (modelResult.error) return NextResponse.json({ error: 'Mr. Slate returned an invalid instructional response.' }, { status: 502 })
    let parsed = modelResult.parsed

    if (mode === 'initialize') {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const componentMap = normalizeLiftoffComponentMap(parsed.componentMap)
        if (!componentMap.length) {
          return NextResponse.json({ error: 'Mr. Slate could not identify a teachable component map.' }, { status: 422 })
        }
        const nextAction = normalizeActionForValidation(parsed.nextAction, componentMap.map((component) => component.id))
        const validation = validateInitializationProblems(parsed.modeledProblem, nextAction)
        const skillValidation = validateCurriculumSkillTarget(componentMap, nextAction, lesson)
        if (validation.ok && skillValidation.ok) {
          return NextResponse.json({
            ok: true,
            mode,
            compatible: parsed.compatible !== false,
            compatibilityReason: clean(parsed.compatibilityReason, 1000),
            componentMap,
            modeledProblem: validation.modeledProblem,
            learnerMessage: composeLearnerMessage(parsed.learnerMessage, nextAction),
            nextAction,
          })
        }
        if (attempt >= 2) break
        modelText = await retryForDifferentProblem(prompt, validation.priorProblems || [], skillValidation.ok ? validation.reason : skillValidation.reason)
        modelResult = await parseSafeModelResponse(modelText)
        if (modelResult.error) break
        parsed = modelResult.parsed
      }
      return NextResponse.json({ error: 'Mr. Slate could not generate a genuinely different diagnostic problem.' }, { status: 502 })
    }

    const componentIds = (body.state?.components || []).map((component) => component.id).filter(Boolean)
    const priorProblems = problemHistoryForState(body.state)
    let conservativeAction = null
    let lastValidationReasons = []
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const payload = validateTurnPayload(parsed, componentIds)
      capMathObservations(payload, verifiedMath?.evidence, body.state)
      const fairness = validateLiftoffEvidenceAgainstDemand({ observations: payload.observations, demandJudgment: payload.demandJudgment, feedbackDisposition: payload.feedbackDisposition, learnerResponse, currentAction: body.state?.currentAction, authoritativeMathEvidence: verifiedMath?.evidence || null })
      payload.observations = fairness.observations
      payload.demandJudgment = fairness.demandJudgment
      payload.feedbackDisposition = fairness.feedbackDisposition
      payload.evidenceValidated = true
      const validation = validateProblemActionFreshness(payload.nextAction, priorProblems)
      if (validation.ok && !conservativeAction) conservativeAction = payload.nextAction
      if (validation.ok && fairness.valid) {
        payload.learnerMessage = composeLearnerMessage(payload.learnerMessage, payload.nextAction)
        return NextResponse.json({ ok: true, mode, ...payload, ...(verifiedMath ? { mathReceipt: { activityId: verifiedMath.evidence.activityId, requestId: verifiedMath.evidence.requestId, submittedRevision: verifiedMath.evidence.submittedRevision } } : {}) })
      }
      lastValidationReasons = [...(validation.ok ? [] : [validation.reason]), ...fairness.violations].filter(Boolean)
      if (attempt >= 2) break
      modelText = validation.ok
        ? await retryForFairTurn(prompt, body.state, fairness.violations)
        : await retryForDifferentProblem(prompt, priorProblems, validation.reason)
      modelResult = await parseSafeModelResponse(modelText)
      if (modelResult.error) break
      parsed = modelResult.parsed
    }
    if (conservativeAction) {
      const recovery = { learnerMessage: 'I am going to check that idea a different way.', feedbackDisposition: 'neutral', demandJudgment: null, diagnosis: { category: 'unknown', componentId: '', evidence: 'Evaluation withheld.' }, observations: [], integrationEvidence: false, variationEvidence: false, nextAction: conservativeAction, sessionDecision: 'continue', evidenceValidated: true }
      recovery.learnerMessage = composeLearnerMessage(recovery.learnerMessage, conservativeAction)
      return NextResponse.json({ ok: true, mode, ...recovery, validationRecovery: { reasons: lastValidationReasons } })
    }
    return NextResponse.json({ error: 'Mr. Slate could not generate a valid next diagnostic problem.' }, { status: 502 })
  } catch (error) {
    console.error('[Slate Liftoff] unexpected error', error)
    return NextResponse.json({ error: 'Mr. Slate is unavailable.' }, { status: 500 })
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, route: 'slate-liftoff' })
}
