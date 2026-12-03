import test from 'node:test'
import assert from 'node:assert/strict'
import { POST } from '../../api/webb-objectives/route.js'
import { evaluateWebbObjectives } from '../webbObjectiveEvaluation.mjs'
import { createLearnerNote, evaluationSource } from '../webbLearnerEvidence.mjs'
import { classifyWebbObjectiveAttempt, addWebbAssistance, WEBB_ASSISTANCE_TYPES } from '../webbMasteryModel.mjs'
import { WEBB_SNAPSHOT_VERSION, migrateWebbSnapshot, createWritingAttempt, assembleLearnerEssay } from '../webbLearningModel.mjs'
import { emptyWebbObjectiveState, mergeWebbObjectiveResult, reconcileWebbObjectiveState, webbObjectiveProgress, createWebbObjectiveQueue, applyWebbNoteReadiness, prepareWebbWritingReferences } from '../webbObjectiveState.mjs'

const AUTHOR = 'The learner understands that The Magic Finger was written by Roald Dahl.'
const NARRATOR = 'The learner understands that the narrator is a girl.'
const OBJECTIVES = [AUTHOR, NARRATOR]
const judgment = (objectiveIndex = 0, accuracy = 'correct', sentenceOk = true, evidenceKind = 'meaning', noteReady = true) => JSON.stringify({ evaluations: [{ objectiveIndex, accuracy, sentenceOk, noteReady, evidenceKind }] })
const noJudgments = JSON.stringify({ evaluations: [] })
const teacher = (content, id = 'a1') => ({ role: 'assistant', content, id })
const learner = (content, id = 'u1') => ({ role: 'user', content, id })
const first = text => [teacher('What do you already know about The Magic Finger?'), learner(text)]

const GENERATION_LESSON = {
  title: 'A Lost Dog Comes Home', subject: 'language arts', grade: '4',
  shortanswer: [
    { question: 'What problem does the character face?' },
    { question: 'What does the character try first?' },
    { question: 'What clue changes the search?' },
    { question: 'Which event supports the lesson?' },
    { question: 'What lesson does the story suggest about responsibility?' },
  ],
}

const blueprintFor = (rows, {
  controllingIdea = 'A responsible response to a problem develops through connected choices, evidence, and a final lesson.',
  discourseMode = 'explanation',
  closingGoal = 'close by connecting the evidence to the lesson about responsibility',
} = {}) => ({
  controlling_idea: controllingIdea,
  discourse_mode: discourseMode,
  closing_goal: closingGoal,
  body_units: rows.map((row, index) => ({
    id: `body-${index + 1}`,
    atomic_focus: row.atomic_focus,
    objective: row.objective,
    rhetorical_job: index === 0
      ? 'establish the first substantive idea the explanation needs'
      : `develop body idea ${index + 1} in the explanation`,
    connection_from_previous: index === 0
      ? 'establishes the starting point that the later body sequence develops'
      : `builds on the preceding body idea by adding a distinct needed part of the explanation ${index + 1}`,
  })),
  objectives: rows,
})

const VALID_GENERATED_PLAN = blueprintFor([
    { atomic_focus: 'central problem', objective: 'The learner can explain the central problem the character faces.' },
    { atomic_focus: 'first attempt', objective: 'The learner can explain what the character tries first.' },
    { atomic_focus: 'turning clue', objective: 'The learner can explain what clue changes the search.' },
    { atomic_focus: 'supporting event', objective: 'The learner can identify the event that best supports the lesson about responsibility.' },
    { atomic_focus: 'responsibility theme', objective: 'The learner can explain the lesson the story suggests about responsibility.' },
])

async function generateThroughRoute(modelOutputs, onCall = null) {
  let calls = 0
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'generate', lesson: GENERATION_LESSON }),
  }), { apiKey: 'offline-test', callModel: async (system, user, maxTokens, temperature, responseFormat) => {
    const index = calls++
    onCall?.({ index, system, user, maxTokens, temperature, responseFormat })
    const output = modelOutputs[index]
    if (output instanceof Error) throw output
    return typeof output === 'string' ? output : JSON.stringify(output)
  } })
  return { response, calls }
}

async function routeResult(conversation, raw, extra = {}) {
  const request = new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'check', objectives: OBJECTIVES, conversation, priorPromptExposure: { 0: false, 1: false }, ...extra }),
  })
  const response = await POST(request, { apiKey: 'offline-test', callModel: async (system, prompt) => {
    assert.match(system, /Judge that ENTIRE message/)
    assert.doesNotMatch(system, /STUDENT_QUOTE/)
    const input = JSON.parse(prompt)
    assert.equal(typeof input.learner_response, 'string')
    assert.ok(input.context_before_response.every(message => ['user', 'assistant'].includes(message.role)))
    assert.doesNotMatch(system, /MESSAGE_INDEX|STUDENT_QUOTE/)
    assert.equal(input.learner_response, conversation.at(-1).content)
    return raw
  } })
  assert.equal(response.status, 200)
  return response.json()
}

for (const text of ['Roald Dahl wrote the magic finger', 'The Magic Finger was written by Roald Dahl.', 'Roald Dahl']) {
  test('HTTP result -> note -> credit -> next question preserves exact learner text: ' + text, async () => {
    const conversation = first(text)
    const result = await routeResult(conversation, judgment())
    const state = mergeWebbObjectiveResult(OBJECTIVES, emptyWebbObjectiveState(), result, conversation)
    assert.equal(state.learnerNotes[0].text, text)
    assert.equal(state.learnerNotes[0].sourceMessageId, 'u1')
    assert.deepEqual(state.understoodObj, [0])
    const progress = webbObjectiveProgress(OBJECTIVES, state)
    assert.equal(progress.understoodCount, 1)
    assert.deepEqual(progress.remainingObjectives, [NARRATOR])
    assert.deepEqual(progress.completedObjectives, [AUTHOR])
    assert.equal(progress.writingReady, false)
    assert.equal(result.objectiveEvidence[0].mastery, 'mastered')
    assert.equal(result.objectiveEvidence[0].retention, 'not_measured')
    const saved = JSON.parse(JSON.stringify({ snapshotVersion: 5, objectives: OBJECTIVES, chatMessages: conversation, ...state }))
    assert.equal(migrateWebbSnapshot(saved).learnerNotes[0].text, text)
  })
}

test('legacy quote capitalization and terminal punctuation do not rewrite or discard the answer', () => {
  const text = 'roald dahl wrote the magic finger'
  const note = createLearnerNote({ objectiveIndex: 0, conversation: first(text), evaluation: { accuracy: 'correct', sourceMessageIndex: 1, quote: 'Roald Dahl wrote The Magic Finger.' } })
  assert.equal(note.text, text)
})

test('source validation rejects wrong roles, invented words, negation changes and malformed indices', () => {
  const conversation = [teacher('Roald Dahl wrote the book.'), learner('Roald Dahl did not write the book.')]
  for (const sourceMessageIndex of [null, undefined, '', -1, 0, '1junk', 1.5, 99]) {
    assert.equal(evaluationSource(conversation, { sourceMessageIndex }), null)
  }
  assert.equal(evaluationSource(conversation, { sourceMessageIndex: 1, quote: 'Roald Dahl wrote the book.' }), null)
  assert.equal(evaluationSource(first('1.5'), { sourceMessageIndex: 1, quote: '15' }), null)
})

test('out-of-target objective judgments are ignored and can never receive credit', async () => {
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'check', objectives: OBJECTIVES, targetObjectiveIndex: 0, conversation: first('Roald Dahl') }),
  }), { apiKey: 'offline-test', callModel: async () => judgment(999) })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(result.newlyCompleted, [])
  assert.deepEqual(result.learnerNotes, {})
  assert.deepEqual(result.objectiveEvidence, {})
})

test('v4 already-demonstrated answer recovers its note on resume without a model call or regrading', () => {
  const conversation = first('The Magic Finger was written by Roald Dahl.')
  const evidence = classifyWebbObjectiveAttempt({ objectiveIndex: 0, objective: AUTHOR, conversation, evaluation: { accuracy: 'correct', sentenceOk: true, sourceMessageIndex: 1 } })
  conversation.push(teacher('Yes, Roald Dahl wrote The Magic Finger. Can you say that again?', 'a2'))
  const saved = { snapshotVersion: 4, objectives: OBJECTIVES, chatMessages: conversation, understoodObj: [0], coveredObj: [0], objectiveEvidence: { 0: evidence }, learnerNotes: {}, writingDraft: 'Keep my draft', writingAttempts: { 0: [{ text: 'Keep my attempt' }] }, acceptedSentences: {} }
  const before = structuredClone(saved)
  const restored = migrateWebbSnapshot(saved)
  assert.equal(restored.snapshotVersion, WEBB_SNAPSHOT_VERSION)
  assert.equal(restored.learnerNotes[0].text, conversation[1].content)
  assert.deepEqual(restored.objectiveEvidence, saved.objectiveEvidence)
  assert.deepEqual(restored.writingAttempts, saved.writingAttempts)
  assert.equal(restored.writingDraft, 'Keep my draft')
  assert.deepEqual(saved, before)
  assert.deepEqual(migrateWebbSnapshot(restored), restored)
})

test('missing source keeps existing comprehension visible but never manufactures a writing note', () => {
  const conversation = first('Roald Dahl wrote The Magic Finger.')
  const evidence = classifyWebbObjectiveAttempt({ objectiveIndex: 0, objective: AUTHOR, conversation, evaluation: { accuracy: 'correct', sourceMessageIndex: 1 } })
  const restored = reconcileWebbObjectiveState([AUTHOR], { understoodObj: [0], objectiveEvidence: { 0: evidence } }, [])
  assert.equal(webbObjectiveProgress([AUTHOR], restored).understoodCount, 1)
  assert.equal(webbObjectiveProgress([AUTHOR], restored).allObjectivesMet, true)
  assert.equal(webbObjectiveProgress([AUTHOR], restored).writingReady, false)
  assert.deepEqual(webbObjectiveProgress([AUTHOR], restored).remainingObjectives, [])
  assert.equal(restored.learnerNotes[0], undefined)
})

test('existing Webb clients recover known comprehension without using note readiness to regrade it', async () => {
  const conversation = first('Roald Dahl wrote The Magic Finger.')
  const evidence = classifyWebbObjectiveAttempt({ objectiveIndex: 0, objective: AUTHOR, conversation, evaluation: { accuracy: 'correct', sourceMessageIndex: 1 } })
  const result = await evaluateWebbObjectives({ objectives: [AUTHOR], conversation, legacyNoteReadyIndices: [], coveredIndices: [0], objectiveEvidence: { 0: evidence }, callModel: async () => { throw new Error('must not regrade') } })
  assert.equal(result.learnerNotes[0].text, conversation[1].content)
  assert.deepEqual(result.newlyCompleted, [0])
  assert.deepEqual(result.objectiveEvidence[0], evidence)
})

test('Sonoma completed indices remain excluded from the shared evaluator', async () => {
  let calls = 0
  const result = await evaluateWebbObjectives({ objectives: [AUTHOR], completedIndices: [0], conversation: first('Roald Dahl'), callModel: async () => { calls++; return noJudgments } })
  assert.equal(calls, 0)
  assert.deepEqual(result.newlyCompleted, [])
})

for (const accuracy of ['partial', 'incorrect']) {
  test(accuracy + ' answers remain uncompleted and cannot become notes', async () => {
    const result = await routeResult(first('The book wrote itself.'), judgment(0, accuracy))
    assert.deepEqual(result.newlyCompleted, [])
    assert.deepEqual(result.learnerNotes, {})
    assert.notEqual(result.objectiveEvidence[0].mastery, 'mastered')
  })
}

test('copied explanations remain exposure, not independent mastery or comprehension', async () => {
  const objective = 'Explain why the colonists objected to taxes.'
  const text = 'The colonists opposed taxes because they had no representation in Parliament.'
  const result = await evaluateWebbObjectives({ objectives: [objective], conversation: [teacher(text), learner(text)], priorPromptExposure: { 0: false }, callModel: async () => judgment() })
  assert.deepEqual(result.newlyCompleted, [])
  assert.deepEqual(result.learnerNotes, {})
  assert.equal(result.evaluationStatus[0], 'reproduced')
  assert.equal(result.objectiveEvidence[0].mastery, 'pending')
})

test('assisted comprehension makes a note without being promoted to independent mastery', async () => {
  const objective = 'Explain why the colonists opposed taxation without representation.'
  const result = await evaluateWebbObjectives({ objectives: [objective], conversation: [teacher('Britain taxed them without representation.'), learner('They paid taxes but had no vote.')], objectiveEvidence: { 0: addWebbAssistance({ objective, attempts: [] }, { type: WEBB_ASSISTANCE_TYPES.CORRECTION, sourceMessageIndex: 0 }) }, priorPromptExposure: { 0: false }, callModel: async () => judgment() })
  assert.deepEqual(result.newlyCompleted, [0])
  assert.equal(result.learnerNotes[0].text, 'They paid taxes but had no vote.')
  assert.equal(result.objectiveEvidence[0].mastery, 'pending')
})

test('retrying the same response never creates duplicate attempts or downgrades evidence', () => {
  const conversation = first('Roald Dahl wrote The Magic Finger.')
  const args = { objectiveIndex: 0, objective: AUTHOR, conversation, evaluation: { accuracy: 'correct', sourceMessageIndex: 1 } }
  const prior = classifyWebbObjectiveAttempt(args)
  const replay = classifyWebbObjectiveAttempt({ ...args, previousEvidence: prior, priorPromptExposed: true })
  assert.deepEqual(replay, prior)
  assert.equal(replay.attempts.length, 1)
})

test('model failure does not mutate supplied learning state', async () => {
  const state = emptyWebbObjectiveState()
  await assert.rejects(evaluateWebbObjectives({ objectives: OBJECTIVES, conversation: first('Roald Dahl'), objectiveEvidence: state.objectiveEvidence, callModel: async () => { throw Error('offline') } }), /offline/)
  assert.deepEqual(state, emptyWebbObjectiveState())
  await assert.rejects(evaluateWebbObjectives({ objectives: OBJECTIVES, conversation: first('Roald Dahl'), callModel: async () => '' }), /no result/)
})

test('objective generation repairs bundled draft rows and exposes only the ordered objective strings', async () => {
  const bundled = blueprintFor([
      { atomic_focus: 'character and problem', objective: 'The learner can explain who the main character is and what problem the character faces.' },
      { atomic_focus: 'first attempt', objective: 'The learner can explain what the character tries first.' },
      { atomic_focus: 'turning clue', objective: 'The learner can explain what clue changes the search.' },
      { atomic_focus: 'resolution', objective: 'The learner can explain how the problem is solved.' },
      { atomic_focus: 'lesson and evidence', objective: 'The learner can explain the lesson about responsibility and identify the event that supports it.' },
  ])
  const repaired = blueprintFor([
      { atomic_focus: 'central problem', objective: 'The learner can explain the central problem the character faces.' },
      { atomic_focus: 'first attempt', objective: 'The learner can explain what the character tries first.' },
      { atomic_focus: 'turning clue', objective: 'The learner can explain what clue changes the search.' },
      { atomic_focus: 'supporting event', objective: 'The learner can identify the event that best supports the lesson about responsibility.' },
      { atomic_focus: 'responsibility theme', objective: 'The learner can explain the lesson the story suggests about responsibility.' },
  ])
  let calls = 0
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'generate', lesson: {
      title: 'A Lost Dog Comes Home', subject: 'language arts', grade: '4',
      shortanswer: [
        { question: 'What problem does the character face?' },
        { question: 'What does the character try first?' },
        { question: 'What clue changes the search?' },
        { question: 'Which event supports the lesson?' },
        { question: 'What lesson does the story suggest about responsibility?' },
      ],
    } }),
  }), { apiKey: 'offline-test', callModel: async (system, user, _maxTokens, _temperature, responseFormat) => {
    calls += 1
    assert.equal(responseFormat?.type, 'json_object')
    if (calls === 1) {
      assert.match(system, /one focused comprehension question/i)
      return JSON.stringify(bundled)
    }
    assert.match(system, /failed the atomic mastery-objective validator/i)
    const repairInput = JSON.parse(user)
    assert.ok(repairInput.validator_violations.some(value => /row 1 combines/.test(value)))
    assert.ok(repairInput.validator_violations.some(value => /row 5 combines/.test(value)))
    return JSON.stringify(repaired)
  } })
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(calls, 2)
  assert.deepEqual(data.objectives, repaired.objectives.map(row => row.objective))
  assert.deepEqual(data.clues, repaired.objectives.map(row => row.atomic_focus))
  assert.equal(data.blueprint.controllingIdea, repaired.controlling_idea)
  assert.equal(data.blueprint.discourseMode, repaired.discourse_mode)
  assert.equal(data.blueprint.closingGoal, repaired.closing_goal)
  assert.deepEqual(data.blueprint.bodyUnits.map(unit => unit.objective), repaired.objectives.map(row => row.objective))
})

test('objective generation accepts a shorter distinct mastery map without padding it', async () => {
  const four = blueprintFor(VALID_GENERATED_PLAN.objectives.slice(0, 4))
  const { response, calls } = await generateThroughRoute([four], ({ responseFormat }) => {
    assert.equal(responseFormat?.type, 'json_object')
  })
  assert.equal(response.status, 200)
  assert.equal(calls, 1)
  assert.deepEqual((await response.json()).objectives, four.body_units.map(row => row.objective))
})

test('objective generation repairs an initial plan with too many objectives', async () => {
  const tooMany = blueprintFor([
    ...VALID_GENERATED_PLAN.objectives,
    ...Array.from({ length: 4 }, (_, index) => ({
      atomic_focus: `extra ${index}`, objective: `The learner can explain extra detail ${index}.`,
    })),
  ])
  const { response, calls } = await generateThroughRoute([tooMany, VALID_GENERATED_PLAN])
  assert.equal(response.status, 200)
  assert.equal(calls, 2)
  assert.deepEqual((await response.json()).objectives, VALID_GENERATED_PLAN.objectives.map(row => row.objective))
})

test('objective generation repairs malformed JSON before failing lesson startup', async () => {
  const { response, calls } = await generateThroughRoute(['{not valid json', VALID_GENERATED_PLAN], ({ index, user }) => {
    if (index === 1) {
      const repairInput = JSON.parse(user)
      assert.match(repairInput.validator_violations.join(' '), /invalid JSON/i)
      assert.equal(repairInput.raw_draft, '{not valid json')
    }
  })
  assert.equal(response.status, 200)
  assert.equal(calls, 2)
  assert.deepEqual((await response.json()).objectives, VALID_GENERATED_PLAN.objectives.map(row => row.objective))
})

test('objective generation makes one fresh regeneration after a failed repair', async () => {
  const tooFew = blueprintFor([])
  const { response, calls } = await generateThroughRoute([tooFew, '{still invalid', VALID_GENERATED_PLAN], ({ index, system }) => {
    if (index === 2) assert.match(system, /Start over and return one fresh complete composition blueprint/i)
  })
  assert.equal(response.status, 200)
  assert.equal(calls, 3)
  assert.deepEqual((await response.json()).objectives, VALID_GENERATED_PLAN.objectives.map(row => row.objective))
})

test('objective generation fails cleanly only after generation, repair, and fresh regeneration are all invalid', async () => {
  const tooFew = blueprintFor([])
  const { response, calls } = await generateThroughRoute([tooFew, '{still invalid', tooFew])
  assert.equal(response.status, 500)
  assert.equal(calls, 3)
  assert.deepEqual(await response.json(), { error: 'Internal error' })
})

test('objective clue translation returns a retrieval cue without returning the hidden objective', async () => {
  const hiddenObjective = 'The learner can explain why colonists opposed taxation without representation.'
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'clues', lesson: { title: 'Colonial America', subject: 'history', grade: '4' }, objectives: [hiddenObjective] }),
  }), { apiKey: 'offline-test', callModel: async (system, user, _maxTokens, _temperature, responseFormat) => {
    assert.equal(responseFormat?.type, 'json_object')
    assert.match(system, /must not state the proposition being tested/i)
    assert.deepEqual(JSON.parse(user).hidden_objectives, [hiddenObjective])
    return JSON.stringify({ clues: ['Colonial taxation'] })
  } })
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.deepEqual(data, { clues: ['Colonial taxation'] })
  assert.equal(JSON.stringify(data).includes(hiddenObjective), false)
})

test('answer-bearing clue text is rejected in favor of a neutral fallback', async () => {
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'clues', lesson: { title: 'Colonial America' }, objectives: ['The learner can explain why taxation led to colonial protest.'] }),
  }), { apiKey: 'offline-test', callModel: async () => JSON.stringify({ clues: ['Taxation caused protests'] }) })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { clues: ['Goal 1'] })
})

test('writing evaluator returns a separate structural-position judgment bound to prior learner prose', async () => {
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'check-writing', objective: NARRATOR, note: 'the narrator is a girl', text: 'The narrator is a girl.',
      lesson: { title: 'Book response', subject: 'language arts', grade: '5' },
      objectiveIndex: 1, totalObjectives: 3, priorSentences: ['This story begins with an unusual problem.'],
    }),
  }), { apiKey: 'offline-test', callModel: async (system, user) => {
    assert.match(system, /SLOT_FIT/)
    assert.match(system, /ADDS_NEW_INFORMATION/)
    assert.match(system, /Do not require a transition word/)
    const input = JSON.parse(user)
    assert.equal(input.slot.role, 'body')
    assert.deepEqual(input.prior_accepted_learner_sentences, ['This story begins with an unusual problem.'])
    assert.equal(input.learner_proposed_sentence, 'The narrator is a girl.')
    return 'correct|yes|no|yes|yes'
  } })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { accuracy: 'correct', conceptFit: 'correct', sentenceOk: true, slotFit: false, addsNewInformation: true, paragraphFit: true, positionFit: false, duplicateOfIndex: null })
})

test('explicitly contradictory discourse cues cannot override essay position even when the model says yes', async () => {
  const cases = [
    { text: 'Finally, seeds need water to begin growing.', objectiveIndex: 0, totalObjectives: 5, objective: 'The learner can explain what a seed needs to begin growing.' },
    { text: 'First, plants are important because they provide food for animals.', objectiveIndex: 4, totalObjectives: 5, objective: 'The learner can explain why plants are important in an ecosystem.' },
  ]
  for (const testCase of cases) {
    const response = await POST(new Request('http://localhost/api/webb-objectives', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'check-writing', note: 'accurate learner note', lesson: { title: 'Plants', subject: 'science', grade: '4' }, ...testCase }),
    }), { apiKey: 'offline-test', callModel: async () => 'correct|yes|yes|yes|yes' })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { accuracy: 'correct', conceptFit: 'correct', sentenceOk: true, slotFit: false, addsNewInformation: true, paragraphFit: true, positionFit: false, duplicateOfIndex: null })
  }
})

test('two completed concepts unlock writing, not automatic essay sentences; refresh preserves retries', async () => {
  const conversation = first('Roald Dahl wrote The Magic Finger.')
  let state = mergeWebbObjectiveResult(OBJECTIVES, emptyWebbObjectiveState(), await routeResult(conversation, judgment()), conversation)
  conversation.push(teacher('Who tells the story?', 'a2'), learner('a girl', 'u2'))
  state = mergeWebbObjectiveResult(OBJECTIVES, state, await routeResult(conversation, judgment(1, 'correct', false), { understoodIndices: state.understoodObj, objectiveEvidence: state.objectiveEvidence }), conversation)
  assert.equal(webbObjectiveProgress(OBJECTIVES, state).writingReady, true)
  const rejected = createWritingAttempt({ objectiveIndex: 1, text: 'a girl', message: conversation[3], accuracy: 'correct', sentenceOk: false })
  assert.equal(rejected.accepted, false)
  const accepted = { 0: createWritingAttempt({ objectiveIndex: 0, text: conversation[1].content, message: conversation[1], accuracy: 'correct', sentenceOk: true }) }
  const saved = migrateWebbSnapshot(JSON.parse(JSON.stringify({ snapshotVersion: 5, objectives: OBJECTIVES, chatMessages: conversation, ...state, writingMode: true, writingIndex: 1, writingSubphase: 'review', writingDraft: 'The narrator is', writingAttempts: { 1: [rejected] }, acceptedSentences: accepted })))
  assert.equal(saved.writingDraft, 'The narrator is')
  assert.equal(saved.writingSubphase, 'review')
  assert.equal(assembleLearnerEssay(OBJECTIVES, saved.acceptedSentences), '')
  accepted[1] = createWritingAttempt({ objectiveIndex: 1, text: 'The narrator is a girl.', message: learner('The narrator is a girl.', 'u3'), accuracy: 'correct', sentenceOk: true })
  assert.equal(assembleLearnerEssay(OBJECTIVES, accepted), 'Roald Dahl wrote The Magic Finger. The narrator is a girl.')
})

test('serialized checks see current state and invalidated in-flight work cannot publish', async () => {
  const queue = createWebbObjectiveQueue()
  const events = []
  let release
  const delayed = new Promise(resolve => { release = resolve })
  const firstRun = queue.run(async isCurrent => { events.push('first'); await delayed; if (isCurrent()) events.push('published-old') })
  const secondRun = queue.run(() => events.push('second'))
  await Promise.resolve()
  queue.invalidate()
  release()
  await Promise.all([firstRun, secondRun])
  await queue.run(() => events.push('new-run'))
  assert.deepEqual(events, ['first', 'new-run'])
})

test('a model-supplied message number cannot redirect credit or notes to the teacher', async () => {
  const conversation = first('Roald Dahl wrote the magic finger')
  const result = await routeResult(conversation, JSON.stringify({ evaluations: [{ objectiveIndex: 0, accuracy: 'correct', sentenceOk: true, evidenceKind: 'fixed_fact', sourceMessageIndex: 0 }] }))
  assert.equal(result.learnerNotes[0].sourceMessageId, 'u1')
  assert.deepEqual(result.newlyCompleted, [0])
})


test('I do not know cannot complete an objective even if the evaluator would return correct', async () => {
  let modelCalls = 0
  const result = await evaluateWebbObjectives({
    objectives: OBJECTIVES,
    conversation: first("I don't know"),
    callModel: async () => { modelCalls += 1; return judgment(0, 'correct', true, 'fixed_fact') },
  })
  assert.equal(modelCalls, 0)
  assert.deepEqual(result.newlyCompleted, [])
  assert.deepEqual(result.learnerNotes, {})
  assert.deepEqual(result.objectiveEvidence, {})
  assert.equal(result.evaluationStatus[0], 'no_answer')
  assert.equal(result.sentenceQuality[0], false)
})
test('information requests and bare acknowledgements are rejected before semantic evaluation', async () => {
  for (const [text, status] of [
    ['what is a concluding sentence', 'information_request'],
    ['Can you explain that?', 'information_request'],
    ['okay', 'acknowledgement'],
  ]) {
    let modelCalls = 0
    const result = await evaluateWebbObjectives({
      objectives: OBJECTIVES,
      targetObjectiveIndex: 0,
      conversation: first(text),
      callModel: async () => { modelCalls += 1; return judgment(0, 'correct') },
    })
    assert.equal(modelCalls, 0)
    assert.deepEqual(result.newlyCompleted, [])
    assert.deepEqual(result.learnerNotes, {})
    assert.equal(result.evaluationStatus[0], status)
  }
})

test('a live learner turn can only affect the backend-selected objective', async () => {
  const objectives = [
    'The learner can explain that a paragraph should focus on one main idea.',
    "The learner can explain that supporting details stay connected to the paragraph's main idea.",
    'The learner can explain that examples, facts, and reasons can be supporting details.',
  ]
  const conversation = [teacher('What should a paragraph focus on?'), learner('i love cats cause they are fluffy and cute')]
  const result = await evaluateWebbObjectives({
    objectives,
    targetObjectiveIndex: 0,
    conversation,
    priorPromptExposure: { 0: false, 1: false, 2: false },
    callModel: async () => JSON.stringify({ evaluations: [
      { objectiveIndex: 0, accuracy: 'incorrect', sentenceOk: true, evidenceKind: 'meaning' },
      { objectiveIndex: 1, accuracy: 'correct', sentenceOk: true, evidenceKind: 'meaning' },
      { objectiveIndex: 2, accuracy: 'correct', sentenceOk: true, evidenceKind: 'meaning' },
    ] }),
  })
  assert.deepEqual(result.newlyCompleted, [])
  assert.deepEqual(Object.keys(result.objectiveEvidence), ['0'])
  assert.equal(result.evaluationStatus[0], 'incorrect')
  assert.equal(result.evaluationStatus[1], undefined)
  assert.equal(result.evaluationStatus[2], undefined)
})

test('one correct response cannot complete more than its active objective', async () => {
  const objectives = [
    'The learner can explain that good writers check whether each sentence fits the topic.',
    'The learner can explain that a paragraph with a clear topic sentence is easier to understand.',
  ]
  const conversation = [teacher('How can a writer keep a paragraph focused?'), learner('a sentence needs supporting details, a topic sentence, and conclusion.')]
  const result = await evaluateWebbObjectives({
    objectives,
    targetObjectiveIndex: 0,
    conversation,
    priorPromptExposure: { 0: false, 1: false },
    callModel: async () => JSON.stringify({ evaluations: [
      { objectiveIndex: 0, accuracy: 'correct', sentenceOk: true, evidenceKind: 'meaning' },
      { objectiveIndex: 1, accuracy: 'correct', sentenceOk: true, evidenceKind: 'meaning' },
    ] }),
  })
  assert.deepEqual(result.newlyCompleted, [0])
  assert.equal(result.learnerNotes[0].text, conversation[1].content)
  assert.equal(result.learnerNotes[1], undefined)
})

test('a valid answer still completes exactly the active objective', async () => {
  const objectives = [
    'The learner can explain that a paragraph should focus on one main idea.',
    'The learner can explain what supporting details do.',
  ]
  const conversation = [teacher('What should a paragraph focus on?'), learner('a paragraph should have one main idea')]
  const result = await evaluateWebbObjectives({
    objectives,
    targetObjectiveIndex: 0,
    conversation,
    priorPromptExposure: { 0: false, 1: false },
    callModel: async () => JSON.stringify({ evaluations: [
      { objectiveIndex: 0, accuracy: 'correct', sentenceOk: true, evidenceKind: 'meaning' },
    ] }),
  })
  assert.deepEqual(result.newlyCompleted, [0])
  assert.equal(result.learnerNotes[0].text, conversation[1].content)
})
test('correct fixed facts taught by Webb count as assisted comprehension without requiring invented synonyms', async () => {
  const conversation = [teacher('Roald Dahl wrote The Magic Finger. Who wrote it?'), learner('Roald Dahl wrote The Magic Finger.')]
  const result = await routeResult(conversation, judgment(0, 'correct', true, 'fixed_fact'))
  assert.deepEqual(result.newlyCompleted, [0])
  assert.equal(result.evaluationStatus[0], 'correct')
  assert.equal(result.learnerNotes[0].text, conversation[1].content)
  assert.equal(result.objectiveEvidence[0].mastery, 'pending')
  assert.equal(result.objectiveEvidence[0].latestAttempt.masteryOutcome, 'assisted_success')
  assert.ok(result.objectiveEvidence[0].latestAttempt.reproduction)
  const restored = migrateWebbSnapshot({ snapshotVersion: 5, objectives: OBJECTIVES, chatMessages: conversation, objectiveEvidence: result.objectiveEvidence })
  assert.equal(restored.learnerNotes[0].text, conversation[1].content)
  assert.equal(restored.objectiveEvidence[0].mastery, 'pending')
})

test('a wrong fixed fact is not accepted just because the evaluator identifies the task type', async () => {
  const result = await routeResult(first('Dr. Seuss wrote The Magic Finger.'), judgment(0, 'incorrect', true, 'fixed_fact'))
  assert.deepEqual(result.newlyCompleted, [])
  assert.deepEqual(result.learnerNotes, {})
})


test('short supplied factual names remain assisted, never independent mastery', async () => {
  const conversation = [teacher('Roald Dahl wrote The Magic Finger. Who wrote it?'), learner('Roald Dahl')]
  const result = await routeResult(conversation, judgment(0, 'correct', false, 'fixed_fact'))
  assert.deepEqual(result.newlyCompleted, [0])
  assert.equal(result.objectiveEvidence[0].mastery, 'pending')
  assert.equal(result.objectiveEvidence[0].latestAttempt.masteryOutcome, 'assisted_success')
  assert.equal(result.learnerNotes[0].text, 'Roald Dahl')
})

test('current-turn binding cannot silently substitute an earlier answer', async () => {
  const conversation = [...first('The Magic Finger was written by Roald Dahl.'), teacher('Who is the narrator?', 'a2'), learner('a girl', 'u2')]
  const result = await routeResult(conversation, judgment(1, 'correct', false, 'fixed_fact'), { targetObjectiveIndex: 1 })
  assert.equal(result.learnerNotes[1].sourceMessageId, 'u2')
  assert.equal(result.learnerNotes[1].text, 'a girl')
  assert.deepEqual(result.newlyCompleted, [1])
})

test('legacy recovery binds each response chronologically rather than asking the model to locate a message', async () => {
  const conversation = [...first('The Magic Finger was written by Roald Dahl.'), teacher('Who is the narrator?', 'a2'), learner('a girl', 'u2')]
  const seen = []
  const result = await evaluateWebbObjectives({ objectives: OBJECTIVES, conversation, recoverNotes: true,
    callModel: async (_system, prompt) => {
      const input = JSON.parse(prompt); seen.push(input.learner_response)
      return judgment(input.learner_response === 'a girl' ? 1 : 0, 'correct', input.learner_response !== 'a girl', 'fixed_fact')
    } })
  assert.deepEqual(seen, [conversation[1].content, 'a girl'])
  assert.deepEqual(result.newlyCompleted, [0, 1])
  assert.equal(result.learnerNotes[0].sourceMessageId, 'u1')
  assert.equal(result.learnerNotes[1].sourceMessageId, 'u2')
})


test('v4 mastery can succeed while a context-dependent answer is withheld from writing notes', async () => {
  const objective = 'The learner can determine whether a detail directly answers the research question.'
  const bodyUnit = {
    id: 'body-1',
    objective,
    clue: 'relevant evidence',
    rhetoricalJob: 'move from evaluating sources to selecting evidence that answers the question',
    connection: 'uses the focused question to decide which evidence belongs in the research',
  }
  const conversation = [
    { role: 'assistant', content: 'Does this detail directly answer the research question?', id: 'a-note-1', objectiveIndex: 0, objectivePrompt: 'Does this detail directly answer the research question?' },
    { role: 'user', content: 'Hunting In winter can make Bears cold, which is why they have thick fur.', id: 'u-note-1' },
  ]
  const result = await evaluateWebbObjectives({
    objectives: [objective],
    conversation,
    blueprint: { bodyUnits: [bodyUnit] },
    priorPromptExposure: { 0: false },
    callModel: async (system, user) => {
      assert.match(system, /noteReady/i)
      const input = JSON.parse(user)
      assert.equal(input.remaining_objectives[0].body_unit.rhetoricalJob, bodyUnit.rhetoricalJob)
      return JSON.stringify({ evaluations: [{
        objectiveIndex: 0,
        accuracy: 'correct',
        sentenceOk: true,
        noteReady: false,
        evidenceKind: 'meaning',
      }] })
    },
  })

  assert.deepEqual(result.newlyCompleted, [0])
  assert.deepEqual(result.learnerNotes, {})
  assert.equal(result.objectiveEvidence[0].comprehension, 'demonstrated')
  assert.equal(result.objectiveEvidence[0].latestAttempt.noteReady, false)

  const state = mergeWebbObjectiveResult([objective], emptyWebbObjectiveState(), result, conversation)
  const progress = webbObjectiveProgress([objective], state)
  assert.equal(progress.allObjectivesMet, true)
  assert.equal(progress.writingReady, false)
  assert.deepEqual(progress.missingNoteIndices, [0])
})

test('a later assisted standalone note repairs writing readiness without changing prior comprehension evidence', () => {
  const objective = 'Explain where a prefix is placed in a word.'
  const noteText = 'A prefix is a word part placed at the beginning of a word.'
  const conversation = [
    teacher(noteText, 'a-instruction'),
    learner('in the beginning', 'u-demonstrated'),
    teacher('Write a short note about where the prefix goes.', 'a-capture'),
    learner(noteText, 'u-note'),
  ]
  const prior = { objective, sourceMessageIndex: 1, sourceMessageId: 'u-demonstrated', text: 'in the beginning',
    accuracy: 'correct', comprehension: 'demonstrated', noteReady: false, sentenceOk: false }
  const later = { objective, sourceMessageIndex: 3, sourceMessageId: 'u-note', text: noteText,
    accuracy: 'correct', comprehension: 'not_demonstrated', noteReady: true, sentenceOk: true,
    reproduction: { kind: 'exact_substring', copied: true }, masteryOutcome: 'unavailable' }
  const evidence = { objective, comprehension: 'demonstrated', mastery: 'pending', attempts: [prior, later], latestAttempt: later }
  const result = reconcileWebbObjectiveState([objective], { understoodObj: [0], objectiveEvidence: { 0: evidence } }, conversation)
  assert.equal(result.learnerNotes[0].text, noteText)
  assert.equal(result.learnerNotes[0].sourceMessageId, 'u-note')
  assert.equal(result.learnerNotes[0].assistance, 'mrs-webb-assisted-note-recovery')
  assert.equal(result.learnerNotes[0].priorComprehensionSourceMessageId, 'u-demonstrated')
  assert.deepEqual(result.objectiveEvidence[0], evidence)
  assert.equal(webbObjectiveProgress([objective], result).writingReady, true)
  const onlyCopy = reconcileWebbObjectiveState([objective], { understoodObj: [], objectiveEvidence: { 0: { ...evidence, comprehension: 'not_demonstrated', attempts: [later] } } }, conversation)
  assert.deepEqual(onlyCopy.learnerNotes, {})
  assert.deepEqual(onlyCopy.understoodObj, [])
  const mismatch = reconcileWebbObjectiveState([objective], { understoodObj: [0], objectiveEvidence: { 0: evidence } }, conversation.slice(0, 3))
  assert.deepEqual(mismatch.learnerNotes, {})
})

test('completed research recovers all verified contextual notes without new mastery or a full sentence', () => {
  const objectives = ['Explain where a suffix goes.', 'Explain what a glossary helps you do.']
  const conversation = [
    teacher('Where does a suffix go?', 'a1'), learner('at the end', 'u1'),
    teacher('What does a glossary help you do?', 'a2'), learner('it helps you understand what photosynthesis means', 'u2'),
  ]
  const evidence = Object.fromEntries(objectives.map((objective, i) => {
    const attempt = { objective, sourceMessageIndex: 2*i+1, sourceMessageId: 'u'+(i+1),
      text: conversation[2*i+1].content, accuracy: 'correct', comprehension: 'demonstrated', noteReady: false, sentenceOk: false }
    return [i, { objective, comprehension: 'demonstrated', mastery: 'pending', attempts: [attempt], latestAttempt: attempt }]
  }))
  const state = { understoodObj: [0,1], coveredObj: [0,1], learnerNotes: {}, objectiveEvidence: evidence }
  const prepared = prepareWebbWritingReferences(objectives, state, conversation)
  assert.equal(webbObjectiveProgress(objectives, prepared).writingReady, true)
  assert.equal(prepared.learnerNotes[0].text, 'at the end')
  assert.equal(prepared.learnerNotes[1].noteContext, objectives[1])
  assert.equal(prepared.learnerNotes[0].assistance, 'mrs-webb-contextual-note-recovery')
  assert.deepEqual(prepared.objectiveEvidence, evidence)
  assert.deepEqual(prepared.understoodObj, [0,1])
  assert.equal(prepareWebbWritingReferences(objectives, { ...state, understoodObj: [0] }, conversation).learnerNotes[0], undefined)
  assert.equal(prepareWebbWritingReferences(objectives, state, conversation.slice(0, 2)).learnerNotes[1], undefined)
})

test('legacy preflight rejects bear-detail and paraphrasing-example notes without erasing mastery', async () => {
  const objectives = [
    'The learner can determine whether a detail directly answers the research question.',
    "The learner can distinguish paraphrasing from copying by recognizing that paraphrasing restates a source's idea in original wording.",
  ]
  const learnerNotes = {
    0: {
      objectiveIndex: 0,
      text: 'Hunting In winter can make Bears cold, which is why they have thick fur.',
      accuracy: 'correct',
      provenance: 'learner-message',
    },
    1: {
      objectiveIndex: 1,
      text: 'Polar bears wait by breathing holes to hunt seals.',
      accuracy: 'correct',
      provenance: 'learner-message',
    },
  }
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'validate-notes',
      objectives,
      learnerNotes,
      blueprint: {
        bodyUnits: objectives.map((objective, index) => ({
          id: `body-${index + 1}`,
          objective,
          rhetoricalJob: index === 0 ? 'select evidence that answers the question' : 'explain how source ideas are restated in original wording',
          connection: index === 0 ? 'moves into evidence selection' : 'moves from selecting evidence to recording it in original words',
        })),
      },
    }),
  }), {
    apiKey: 'offline-test',
    callModel: async (system, user, _maxTokens, _temperature, responseFormat) => {
      assert.match(system, /NOT a mastery re-grade/i)
      assert.equal(responseFormat?.type, 'json_object')
      const input = JSON.parse(user)
      assert.equal(input.notes[0].learnerNote, learnerNotes[0].text)
      assert.equal(input.notes[1].learnerNote, learnerNotes[1].text)
      return JSON.stringify({ evaluations: [
        { objectiveIndex: 0, noteReady: false },
        { objectiveIndex: 1, noteReady: false },
      ] })
    },
  })

  assert.equal(response.status, 200)
  const validation = await response.json()
  assert.deepEqual(validation.invalidIndices, [0, 1])

  const state = {
    coveredObj: [0, 1],
    understoodObj: [0, 1],
    learnerNotes,
    objectiveEvidence: {
      0: { objective: objectives[0], comprehension: 'demonstrated', mastery: 'mastered', attempts: [{ comprehension: 'demonstrated', noteReady: true }] },
      1: { objective: objectives[1], comprehension: 'demonstrated', mastery: 'mastered', attempts: [{ comprehension: 'demonstrated', noteReady: true }] },
    },
  }
  const repaired = applyWebbNoteReadiness(state, validation)
  assert.deepEqual(repaired.understoodObj, [0, 1])
  assert.equal(repaired.objectiveEvidence[0].mastery, 'mastered')
  assert.equal(repaired.objectiveEvidence[1].mastery, 'mastered')
  assert.deepEqual(repaired.learnerNotes, {})
  assert.equal(repaired.objectiveEvidence[0].attempts[0].noteReady, false)
  assert.equal(repaired.objectiveEvidence[1].attempts[0].noteReady, false)
})

test('staged Webb preparation runs exactly one AI call per request, retaining validator repair semantics', async () => {
  let calls = 0
  const malformed = blueprintFor([])
  const inputs = [
    { stage: 'initial' },
    { stage: 'repair', draft: JSON.stringify(malformed) },
    { stage: 'fresh', draft: JSON.stringify(malformed) },
  ]
  for (let index = 0; index < inputs.length; index += 1) {
    const request = new Request('http://localhost/api/webb-objectives', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate-step', lesson: GENERATION_LESSON, ...inputs[index] }),
    })
    const response = await POST(request, {
      apiKey: 'offline-test',
      callModel: async () => {
        calls += 1
        return JSON.stringify(index === 2 ? VALID_GENERATED_PLAN : malformed)
      },
    })
    assert.equal(response.status, 200)
    const data = await response.json()
    if (index === 0) assert.deepEqual({ nextStage: data.nextStage }, { nextStage: 'repair' })
    if (index === 1) assert.deepEqual({ nextStage: data.nextStage }, { nextStage: 'fresh' })
    if (index === 2) assert.deepEqual(data.objectives, VALID_GENERATED_PLAN.objectives.map(row => row.objective))
    assert.equal(calls, index + 1)
  }
})

test('staged Webb preparation reports a validation error without inventing objectives', async () => {
  const malformed = blueprintFor([])
  const response = await POST(new Request('http://localhost/api/webb-objectives', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'generate-step', stage: 'fresh', lesson: GENERATION_LESSON }),
  }), {
    apiKey: 'offline-test',
    callModel: async () => JSON.stringify(malformed),
  })
  assert.equal(response.status, 422)
  assert.deepEqual(await response.json(), {
    error: 'Mrs. Webb could not validate the lesson goals.',
    code: 'WEBB_BLUEPRINT_INVALID',
  })
})
