import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WEBB_SESSION_STAGES,
  WEBB_SNAPSHOT_VERSION,
  assembleLearnerEssay,
  buildWritingGuidanceInstructions,
  createLearnerNote,
  createWritingAttempt,
  migrateWebbSnapshot,
  nextWritingObjectiveIndex,
  parseComprehensionEvaluations,
  restoreWebbCompositionState,
  sanitizeWritingGuidance,
} from '../webbLearningModel.mjs'

test('correct fragment becomes an exact learner note independent of sentence quality', () => {
  const conversation = [{ role: 'user', content: 'I think: taxes with no say', id: 'm1', createdAt: '2026-01-01T00:00:00Z' }]
  const note = createLearnerNote({
    objectiveIndex: 0,
    evaluation: { accuracy: 'correct', sentenceOk: false, sourceMessageIndex: 0, quote: 'taxes with no say' },
    conversation,
    capturedAt: '2026-01-01T00:00:01Z',
  })
  assert.equal(note.text, 'I think: taxes with no say')
  assert.equal(note.sentenceReadyAtCapture, false)
  assert.equal(note.sourceMessageId, 'm1')
})

test('learner note keeps the exact objective question without carrying prior congratulations', () => {
  const objectivePrompt = 'What process do plants use to make their own food?'
  const conversation = [
    {
      role: 'assistant',
      content: `Great job explaining how roots take in water. ${objectivePrompt}`,
      objectivePrompt,
      objectiveIndex: 0,
      objective: 'The learner can explain that plants use photosynthesis to make food.',
      id: 'a-objective',
      createdAt: '2026-01-01T00:00:00Z',
    },
    { role: 'user', content: 'photosynthesis', id: 'u-answer', createdAt: '2026-01-01T00:00:01Z' },
  ]
  const note = createLearnerNote({
    objectiveIndex: 0,
    evaluation: { accuracy: 'correct', sentenceOk: false, sourceMessageIndex: 1 },
    conversation,
    capturedAt: '2026-01-01T00:00:02Z',
  })
  assert.equal(note.text, 'photosynthesis')
  assert.equal(note.objectivePrompt, objectivePrompt)
  assert.equal(note.objectivePromptSourceMessageId, 'a-objective')
  assert.equal(note.objectivePromptSourceMessageIndex, 0)
  assert.doesNotMatch(note.objectivePrompt, /Great job/)
})

test('objective question metadata must belong to the same objective as the learner note', () => {
  const conversation = [
    { role: 'assistant', content: 'Who wrote it?', objectivePrompt: 'Who wrote it?', objectiveIndex: 1, id: 'a-wrong' },
    { role: 'user', content: 'Roald Dahl', id: 'u-answer' },
  ]
  const note = createLearnerNote({
    objectiveIndex: 0,
    evaluation: { accuracy: 'correct', sentenceOk: false, sourceMessageIndex: 1 },
    conversation,
  })
  assert.equal(note.text, 'Roald Dahl')
  assert.equal(note.objectivePrompt, undefined)
})

test('partial, incorrect, manufactured, and wrong-source notes are rejected', () => {
  const conversation = [{ role: 'user', content: 'taxes', id: 'm1' }]
  for (const accuracy of ['partial', 'incorrect']) {
    assert.equal(createLearnerNote({ objectiveIndex: 0, evaluation: { accuracy, sourceMessageIndex: 0 }, conversation }), null)
  }
  assert.equal(createLearnerNote({ objectiveIndex: 0, evaluation: { accuracy: 'correct', sourceMessageIndex: 0, quote: 'taxation without representation' }, conversation }), null)
  assert.equal(createLearnerNote({ objectiveIndex: 0, evaluation: { accuracy: 'correct', sourceMessageIndex: 4, quote: 'taxes' }, conversation }), null)
})

test('evaluator parsing advances only strict correct comprehension while retaining separate sentence quality', () => {
  const conversation = [
    { role: 'user', content: 'taxes with no say', id: 'm1' },
    { role: 'user', content: 'taxes', id: 'm2' },
    { role: 'user', content: 'Britain gave every colonist a vote.', id: 'm3' },
  ]
  const parsed = parseComprehensionEvaluations({
    raw: [
      '0|correct|no|0|taxes with no say',
      '1|partial|no|1|taxes',
      '2|incorrect|yes|2|Britain gave every colonist a vote.',
    ].join('\n'),
    objectives: ['taxation', 'protest', 'representation'],
    conversation,
    capturedAt: '2026-01-01T00:00:00Z',
  })
  assert.deepEqual(parsed.newlyUnderstood, [0])
  assert.equal(parsed.learnerNotes[0].text, 'taxes with no say')
  assert.equal(parsed.sentenceQuality[0], false)
  assert.equal(parsed.evaluationStatus[1], 'partial')
  assert.equal(parsed.evaluationStatus[2], 'incorrect')
})

test('writing attempts preserve exact text and require accuracy, sentence form, and essay-position fit', () => {
  const broken = createWritingAttempt({ objectiveIndex: 0, text: 'The colonists Britain taxes no say.', message: { id: 'm2' }, accuracy: 'correct', sentenceOk: false })
  assert.equal(broken.accepted, false)
  assert.equal(broken.text, 'The colonists Britain taxes no say.')
  const disconnected = createWritingAttempt({ objectiveIndex: 1, text: 'This is accurate but belongs somewhere else.', message: { id: 'm-position' }, accuracy: 'correct', sentenceOk: true, positionFit: false })
  assert.equal(disconnected.positionFit, false)
  assert.equal(disconnected.accepted, false)
  const goodText = 'The colonists were angry because Britain taxed them but they did not have a say.'
  const good = createWritingAttempt({ objectiveIndex: 0, text: goodText, message: { id: 'm3' }, accuracy: 'correct', sentenceOk: true, positionFit: true })
  assert.equal(good.accepted, true)
  assert.equal(good.positionFit, true)
  assert.equal(good.text, goodText)
  const conclusion = createWritingAttempt({ slotRole: 'conclusion', text: 'That is why comparing evidence helps historians understand the past.', message: { id: 'm4' }, accuracy: 'correct', sentenceOk: true, slotFit: true, addsNewInformation: false, paragraphFit: true })
  assert.equal(conclusion.accepted, true, 'a valid conclusion may synthesize prior ideas without adding new factual information')
  assert.equal(conclusion.positionFit, true)
  const repetitiveBody = createWritingAttempt({ slotRole: 'body', text: 'This repeats the earlier point.', message: { id: 'm5' }, accuracy: 'correct', sentenceOk: true, slotFit: true, addsNewInformation: false, paragraphFit: true })
  assert.equal(repetitiveBody.accepted, true, 'novelty is diagnostic; a valid note-based thought is not denied just to fill a count')
  assert.equal(nextWritingObjectiveIndex(['one', 'two'], { 0: good }), 1)
  assert.equal(nextWritingObjectiveIndex(['one', 'two'], { 0: good, 1: good }), -1)
})

test('writing guidance contract asks for learner retry and forbids supplied prose', () => {
  const instructions = buildWritingGuidanceInstructions('taxes with no say', { accuracy: 'correct', sentenceOk: false })
  assert.match(instructions, /another attempt in their own words/i)
  assert.match(instructions, /Never write, dictate, complete, rewrite, or offer a model sentence/i)
  assert.match(instructions, /taxes with no say/)
  const unsafe = sanitizeWritingGuidance('You could write: â€œThe colonists opposed taxation without representation.â€')
  assert.doesNotMatch(unsafe, /colonists opposed/i)
  assert.match(unsafe, /try again in your own words/i)
  assert.equal(sanitizeWritingGuidance('Who is your sentence about? Add that, then try again.'), 'Who is your sentence about? Add that, then try again.')
  const positionContext = { objective: 'The learner can explain the next consequence.', objectiveIndex: 1, totalObjectives: 3, priorSentences: ['The first learner sentence.'] }
  const positionEvaluation = { accuracy: 'correct', sentenceOk: true, positionFit: false }
  const positionInstructions = buildWritingGuidanceInstructions('the next consequence', positionEvaluation, positionContext)
  assert.match(positionInstructions, /writing role fit: no/i)
  assert.match(positionInstructions, /sentence 2 of 3/i)
  assert.match(positionInstructions, /accepted learner-written sentences before this one are context only/i)
  assert.match(positionInstructions, /exactly ONE real issue/i)
  const positionFallback = sanitizeWritingGuidance('', positionEvaluation, positionContext)
  assert.match(positionFallback, /wrong job|new idea|research note/i)
  const privateContext = { slot: { role: 'topic', focus: 'how historians compare evidence to understand the past' }, controllingIdea: 'Historians compare evidence to understand the past' }
  const leaked = sanitizeWritingGuidance('Think about historians compare evidence to understand the past.', {}, privateContext)
  assert.doesNotMatch(leaked, /historians compare evidence to understand the past/i)
})

test('essay assembly is deterministic and requires traceable learner-authored sentences', () => {
  const objectives = ['one', 'two']
  const accepted = {
    0: { text: 'First learner sentence.', provenance: 'learner-message' },
    1: { text: 'Second learner sentence!', provenance: 'learner-message' },
  }
  assert.equal(assembleLearnerEssay(objectives, accepted), 'First learner sentence. Second learner sentence!')
  assert.equal(assembleLearnerEssay(objectives, { 0: accepted[0] }), '')
  assert.equal(assembleLearnerEssay(objectives, { ...accepted, 1: { text: 'AI sentence.', provenance: 'generated' } }), '')
})

test('v1 resume migration keeps only responses traceable to learner messages and requires writing', () => {
  const migrated = migrateWebbSnapshot({
    completedObj: [0, 1],
    objResponses: { 0: 'taxes with no say', 1: 'manufactured quote' },
    chatMessages: [{ role: 'user', content: 'taxes with no say', id: 'old-m1' }],
    essay: 'AI edited essay',
    essayMode: true,
  })
  assert.deepEqual(migrated.understoodObj, [0])
  assert.equal(migrated.learnerNotes[0].text, 'taxes with no say')
  assert.deepEqual(migrated.acceptedSentences, {})
  assert.equal(migrated.essay, null)
  assert.equal(migrated.essayMode, false)
})

test('v2 resume restores comprehension, notes, attempts, accepted sentences, and writing position separately', () => {
  const snapshot = {
    snapshotVersion: 2,
    understoodObj: [0, 1],
    learnerNotes: { 0: { text: 'rough note', provenance: 'learner-message' } },
    writingAttempts: { 0: [{ text: 'broken attempt', accepted: false }] },
    acceptedSentences: { 0: { text: 'Learner sentence.', provenance: 'learner-message' } },
    writingMode: true,
    writingIndex: 1,
    essay: null,
    essayMode: false,
  }
  const restored = migrateWebbSnapshot(snapshot)
  assert.deepEqual(restored.understoodObj, [0, 1])
  assert.equal(restored.learnerNotes[0].text, 'rough note')
  assert.equal(restored.writingAttempts[0][0].text, 'broken attempt')
  assert.equal(restored.acceptedSentences[0].text, 'Learner sentence.')
  assert.equal(restored.writingMode, true)
  assert.equal(restored.writingIndex, 1)
})


test('v3 resume migrates into explicit writing subphases without losing learner work', () => {
  const restored = migrateWebbSnapshot({
    snapshotVersion: 3,
    objectives: ['one'],
    understoodObj: [0],
    coveredObj: [0],
    objectiveEvidence: { 0: { coverage: 'covered' } },
    learnerNotes: { 0: { text: 'rough note', accuracy: 'correct', provenance: 'learner-message' } },
    writingAttempts: { 0: [{ text: 'first try', accepted: false }] },
    acceptedSentences: {},
    writingMode: true,
    writingIndex: 0,
  })
  assert.equal(restored.snapshotVersion, WEBB_SNAPSHOT_VERSION)
  assert.equal(restored.writingSubphase, 'focus')
  assert.equal(restored.writingDraft, '')
  assert.equal(restored.learnerNotes[0].text, 'rough note')
  assert.equal(restored.writingAttempts[0][0].text, 'first try')
})


test('v5 writing artifacts override a stale false writingMode flag on resume', () => {
  const restored = migrateWebbSnapshot({
    snapshotVersion: 5,
    objectives: ['first', 'second', 'third'],
    chatMessages: [{ role: 'assistant', content: 'Now use the next note.', kind: 'writing', id: 'a1' }],
    learnerNotes: {
      0: { text: 'first note', accuracy: 'correct', provenance: 'learner-message' },
      1: { text: 'second note', accuracy: 'correct', provenance: 'learner-message' },
      2: { text: 'third note', accuracy: 'correct', provenance: 'learner-message' },
    },
    acceptedSentences: { 0: { text: 'First sentence.', provenance: 'learner-message', accepted: true, sourceMessageId: 'u1' } },
    writingAttempts: {},
    writingMode: false, writingIndex: 1, writingSubphase: 'idle', writingDraft: 'Second sentence draft', essayMode: false,
  })
  assert.equal(restored.snapshotVersion, WEBB_SNAPSHOT_VERSION)
  assert.equal(restored.webbStage, WEBB_SESSION_STAGES.WRITING)
  assert.equal(restored.writingMode, true)
  assert.equal(restored.writingIndex, 1)
  assert.equal(restored.writingSubphase, 'focus')
  assert.equal(restored.writingDraft, 'Second sentence draft')
})

test('an interrupted writing submission is recovered as writing review, never as a research answer', () => {
  const pendingMessage = { role: 'user', content: 'The narrator is a girl.', id: 'pending-writing', createdAt: '2026-09-10T12:00:00Z' }
  const restored = restoreWebbCompositionState({
    snapshotVersion: 5,
    objectives: ['first', 'second'],
    chatMessages: [{ role: 'assistant', content: 'Turn the next note into a sentence.', kind: 'writing', id: 'a2' }, pendingMessage],
    acceptedSentences: { 0: { text: 'First sentence.', provenance: 'learner-message', accepted: true, sourceMessageId: 'u1' } },
    writingAttempts: {},
    writingMode: true, writingIndex: 1, writingSubphase: 'focus', writingDraft: pendingMessage.content,
  }, ['first', 'second'])
  assert.equal(restored.webbStage, WEBB_SESSION_STAGES.WRITING)
  assert.equal(restored.pendingWritingReview.objectiveIndex, 1)
  assert.equal(restored.pendingWritingReview.message.id, pendingMessage.id)
  assert.equal(restored.writingDraft, pendingMessage.content)
})

test('an old failed writing evaluation resumes the original saved sentence', () => {
  const pendingMessage = { role: 'user', content: 'The narrator is a girl.', id: 'failed-writing', kind: 'writing-attempt' }
  const snapshot = {
    snapshotVersion: 5, objectives: ['first', 'second'],
    chatMessages: [pendingMessage, { role: 'assistant', kind: 'writing', content: 'I could not review that sentence just yet. Your words are still here, so please try submitting it again.' }],
    acceptedSentences: { 0: { text: 'First sentence.', provenance: 'learner-message', accepted: true, sourceMessageId: 'u1' } },
    writingAttempts: {}, writingMode: true, writingIndex: 1, writingSubphase: 'focus', writingDraft: pendingMessage.content,
  }
  const restored = restoreWebbCompositionState(snapshot, snapshot.objectives)
  assert.equal(restored.pendingWritingReview.message.id, pendingMessage.id)
  assert.equal(restored.writingDraft, pendingMessage.content)
  const changed = restoreWebbCompositionState({ ...snapshot, writingDraft: 'A different draft.' }, snapshot.objectives)
  assert.equal(changed.pendingWritingReview, null)
})

test('a research-stage trailing learner message is not reclassified as writing', () => {
  const restored = restoreWebbCompositionState({
    snapshotVersion: 5,
    chatMessages: [{ role: 'user', content: 'Roald Dahl wrote it.', id: 'research-u1' }],
    writingMode: false, writingIndex: 0, writingSubphase: 'idle', writingDraft: '', writingAttempts: {}, acceptedSentences: {},
  }, ['author', 'narrator'])
  assert.equal(restored.webbStage, WEBB_SESSION_STAGES.RESEARCH)
  assert.equal(restored.pendingWritingReview, null)
})


test('all accepted sentences recover the final learner-controlled gate even if the old writingMode flag is stale', () => {
  const accepted = {
    0: { text: 'First.', provenance: 'learner-message' },
    1: { text: 'Second.', provenance: 'learner-message' },
  }
  const restored = restoreWebbCompositionState({
    snapshotVersion: 5, writingMode: false, writingSubphase: 'idle', writingIndex: 1,
    acceptedSentences: accepted, writingAttempts: {}, essay: null, essayMode: false,
  }, ['one', 'two'])
  assert.equal(restored.webbStage, WEBB_SESSION_STAGES.WRITING)
  assert.equal(restored.writingMode, true)
  assert.equal(restored.writingSubphase, 'committed')
  assert.equal(restored.writingIndex, 1)
  assert.equal(restored.essayMode, false)
})

test('completed essay stage survives refresh without forcing a deliberately closed essay overlay open', () => {
  const accepted = {
    0: { text: 'First.', provenance: 'learner-message' },
    1: { text: 'Second.', provenance: 'learner-message' },
  }
  const restored = restoreWebbCompositionState({
    snapshotVersion: 6, webbStage: 'essay', writingMode: false, writingSubphase: 'idle', writingIndex: 1,
    acceptedSentences: accepted, writingAttempts: {}, essay: 'First. Second.', essayMode: false,
  }, ['one', 'two'])
  assert.equal(restored.webbStage, WEBB_SESSION_STAGES.ESSAY)
  assert.equal(restored.writingMode, false)
  assert.equal(restored.essay, 'First. Second.')
  assert.equal(restored.essayMode, false)
})


test('writing retry exposes only the highest-priority problem when several checks fail', () => {
  const reply = sanitizeWritingGuidance('', {
    accuracy: 'partial',
    sentenceOk: false,
    slotFit: false,
    positionFit: false,
    addsNewInformation: false,
    paragraphFit: false,
  }, { slot: { role: 'body' } })

  assert.match(reply, /does not show the idea this part is about/i)
  assert.doesNotMatch(reply, /complete sentence/i)
  assert.doesNotMatch(reply, /repeats|already said/i)
  assert.doesNotMatch(reply, /wrong job/i)
  assert.doesNotMatch(reply, /connect to the paragraph/i)
})


test('v10 snapshot migration preserves the retained pre-instruction composition blueprint', () => {
  const compositionBlueprint = {
    blueprintVersion: 'webb-blueprint-v1',
    controllingIdea: 'Research moves from a focused question to relevant, traceable evidence.',
    discourseMode: 'process',
    closingGoal: 'close by connecting the research steps into a responsible process',
    bodyUnits: [
      { id: 'body-1', objective: 'Focus the question.', clue: 'focused question', rhetoricalJob: 'establish the starting question', connection: 'starts the research process' },
      { id: 'body-2', objective: 'Evaluate the author.', clue: 'source author', rhetoricalJob: 'begin source evaluation', connection: 'evaluates a source after the question is focused' },
    ],
  }
  const restored = migrateWebbSnapshot({
    snapshotVersion: WEBB_SNAPSHOT_VERSION,
    objectives: ['Focus the question.', 'Evaluate the author.'],
    objectiveClues: ['focused question', 'source author'],
    compositionBlueprint,
    understoodObj: [],
    coveredObj: [],
    objectiveEvidence: {},
    learnerNotes: {},
    writingAttempts: {},
    acceptedSentences: {},
    writingMode: false,
  })
  assert.deepEqual(restored.compositionBlueprint, compositionBlueprint)
})
