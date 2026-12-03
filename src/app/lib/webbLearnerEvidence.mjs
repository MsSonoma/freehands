/** Source identity, not model-authored prose, owns a learner note. */
export function learnerMessageIndex(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null
  const index = Number(value)
  return Number.isSafeInteger(index) && index >= 0 ? index : null
}

export function sourceLearnerMessage(conversation, sourceMessageIndex) {
  const index = learnerMessageIndex(sourceMessageIndex)
  if (index === null) return null
  const message = conversation?.[index]
  if (message?.role !== 'user' || typeof message.content !== 'string' || !message.content.trim()) return null
  return { message, index, text: message.content }
}

// Legacy replies only. New replies select the whole message without echoing text.
// Preserve numbers, negation and word order when tolerating harmless formatting.
function normalizeQuote(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')
}

export function evaluationSource(conversation, evaluation) {
  const source = sourceLearnerMessage(conversation, evaluation?.sourceMessageIndex)
  if (!source) return null
  const quote = String(evaluation?.quote ?? '').trim()
  if (quote && !source.text.includes(quote)) {
    const normalized = normalizeQuote(quote)
    if (!normalized || !normalizeQuote(source.text).includes(normalized)) return null
  }
  return source
}

export function objectivePromptBeforeLearner(conversation, sourceMessageIndex, objectiveIndex) {
  const learnerIndex = learnerMessageIndex(sourceMessageIndex)
  const wantedObjectiveIndex = learnerMessageIndex(objectiveIndex)
  if (learnerIndex === null || wantedObjectiveIndex === null) return null
  for (let index = learnerIndex - 1; index >= 0; index -= 1) {
    const message = conversation?.[index]
    if (message?.role === 'user') break
    if (message?.role !== 'assistant') continue
    const prompt = String(message.objectivePrompt || '').trim()
    if (!prompt || learnerMessageIndex(message.objectiveIndex) !== wantedObjectiveIndex) continue
    return {
      text: prompt,
      sourceMessageIndex: index,
      sourceMessageId: message.id || null,
      sourceMessageCreatedAt: message.createdAt || null,
    }
  }
  return null
}

export function createLearnerNote({ objectiveIndex, evaluation, conversation, capturedAt }) {
  if (evaluation?.accuracy !== 'correct' || evaluation?.noteReady === false) return null
  const source = evaluationSource(conversation, evaluation)
  const objectivePrompt = source ? objectivePromptBeforeLearner(conversation, source.index, objectiveIndex) : null
  if (!source) return null
  return {
    objectiveIndex,
    text: source.text,
    sourceMessageIndex: source.index,
    sourceMessageId: source.message.id || null,
    sourceMessageCreatedAt: source.message.createdAt || null,
    ...(objectivePrompt ? {
      objectivePrompt: objectivePrompt.text,
      objectivePromptSourceMessageIndex: objectivePrompt.sourceMessageIndex,
      objectivePromptSourceMessageId: objectivePrompt.sourceMessageId,
      objectivePromptSourceMessageCreatedAt: objectivePrompt.sourceMessageCreatedAt,
    } : {}),
    accuracy: 'correct',
    noteReady: true,
    sentenceReadyAtCapture: evaluation.sentenceOk === true,
    capturedAt: capturedAt || new Date().toISOString(),
    assistance: 'mrs-webb-research-conversation',
    provenance: 'learner-message',
  }
}

function verifiedAttemptSource(attempt, conversation) {
  if (!attempt) return null
  let index = learnerMessageIndex(attempt.sourceMessageIndex)
  if (attempt.sourceMessageId) {
    const matches = (conversation || []).map((message, i) => ({ message, i }))
      .filter(({ message }) => message?.id === attempt.sourceMessageId)
    if (matches.length !== 1) return null
    index = matches[0].i
  }
  const source = sourceLearnerMessage(conversation, index)
  return source && source.text === attempt.text ? source : null
}

/** Recover only an already-qualified attempt whose exact original words exist. */
export function noteFromQualifiedAttempt({ objectiveIndex, objective, attempt, conversation }) {
  if (attempt?.accuracy !== 'correct' || attempt.comprehension !== 'demonstrated'
    || attempt.noteReady === false
    || (attempt.reproduction && attempt.evidenceKind !== 'fixed_fact')
    || attempt.answerRequested || attempt.objective !== objective) return null
  const source = verifiedAttemptSource(attempt, conversation)
  if (!source) return null
  return createLearnerNote({
    objectiveIndex, conversation,
    evaluation: { accuracy: 'correct', sentenceOk: attempt.sentenceOk, noteReady: attempt.noteReady !== false, sourceMessageIndex: source.index },
    capturedAt: attempt.occurredAt,
  })
}

/** Recover an assisted writing reference only after separately demonstrated comprehension.
 * This does not change the assessment, learner's words, or independent mastery.
 */
export function recoverAssistedWebbNote({ objectiveIndex, objective, attempts = [], conversation = [] }) {
  const demonstrated = attempts.filter(attempt => attempt?.objective === objective
    && attempt.accuracy === 'correct' && attempt.comprehension === 'demonstrated'
    && (!attempt.reproduction || attempt.evidenceKind === 'fixed_fact')
    && !attempt.answerRequested && !attempt.ineligibleResponse)
    .map(attempt => verifiedAttemptSource(attempt, conversation)).filter(Boolean)
  if (!demonstrated.length) return null
  for (const attempt of attempts) {
    if (attempt?.objective !== objective || attempt.accuracy !== 'correct'
      || !attempt.reproduction || attempt.noteReady !== true
      || attempt.answerRequested || attempt.ineligibleResponse) continue
    const source = verifiedAttemptSource(attempt, conversation)
    const prior = source && demonstrated.find(item => item.index < source.index)
    if (!prior) continue
    const note = createLearnerNote({
      objectiveIndex, conversation,
      evaluation: { accuracy: 'correct', noteReady: true, sentenceOk: attempt.sentenceOk, sourceMessageIndex: source.index },
      capturedAt: attempt.occurredAt,
    })
    if (note) return {
      ...note,
      assistance: 'mrs-webb-assisted-note-recovery',
      priorComprehensionSourceMessageIndex: prior.index,
      priorComprehensionSourceMessageId: prior.message.id || null,
    }
  }
  return null
}

/** Recover a correct contextual answer as a writing reference, not new mastery. */
export function recoverContextualWebbNote({ objectiveIndex, objective, attempts = [], conversation = [] }) {
  const usable = attempts.filter(attempt => attempt?.objective === objective
    && attempt.accuracy === 'correct' && !attempt.answerRequested && !attempt.ineligibleResponse)
    .map(attempt => ({ attempt, source: verifiedAttemptSource(attempt, conversation) }))
    .filter(row => row.source)
  const demonstrated = usable.filter(({ attempt }) => attempt.comprehension === 'demonstrated'
    && (!attempt.reproduction || attempt.evidenceKind === 'fixed_fact'))
  if (!demonstrated.length) return null
  const eligible = usable.filter(({ attempt, source }) => demonstrated.some(row => row.source.index === source.index)
    || (attempt.reproduction && demonstrated.some(row => row.source.index < source.index)))
  const rank = ({ attempt }) => (attempt.noteReady === true ? 4 : 0) + (attempt.sentenceOk === true ? 2 : 0)
  eligible.sort((a, b) => rank(b) - rank(a) || b.source.index - a.source.index)
  const chosen = eligible[0]
  if (!chosen) return null
  const { attempt, source } = chosen
  const note = createLearnerNote({
    objectiveIndex, conversation, capturedAt: attempt.occurredAt,
    evaluation: { accuracy: 'correct', noteReady: true, sentenceOk: attempt.sentenceOk, sourceMessageIndex: source.index },
  })
  return note ? {
    ...note,
    assistance: 'mrs-webb-contextual-note-recovery',
    noteContext: objective,
    priorComprehensionSourceMessageId: demonstrated[0].source.message.id || null,
  } : null
}

export function isSourceVerifiedNote(note, conversation, objectiveIndex) {
  if (note?.provenance !== 'learner-message' || note.accuracy !== 'correct'
    || Number(note.objectiveIndex) !== objectiveIndex) return false
  const source = sourceLearnerMessage(conversation, note.sourceMessageIndex)
  return !!source && source.text === note.text
    && (!note.sourceMessageId || note.sourceMessageId === source.message.id)
}
