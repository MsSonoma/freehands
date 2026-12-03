import {
  blueprintMatchesObjectives,
  normalizeWebbCompositionBlueprint,
  webbCompositionBlueprintViolations,
} from './webbCompositionBlueprint.mjs'

export const WEBB_COMPOSITION_PROTOCOL_VERSION = 'webb-composition-v5-note-thought'
export const ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION = 'webb-composition-v4-blueprint'
export const PREVIOUS_WEBB_COMPOSITION_PROTOCOL_VERSION = 'webb-composition-v3-structural-frame'
export const OBJECTIVE_BLUEPRINT_WEBB_COMPOSITION_PROTOCOL_VERSION = 'webb-composition-v2-objective-blueprint'
export const LEGACY_WEBB_COMPOSITION_PROTOCOL_VERSION = 'webb-composition-v1'

function clean(value) {
  return String(value || '').trim()
}

function asIndex(value) {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : null
}

export function normalizeWebbCompositionPlan(raw, objectiveCount = 0) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const requestedProtocol = clean(input.protocolVersion || input.protocol_version)
  const protocolVersion = [
    LEGACY_WEBB_COMPOSITION_PROTOCOL_VERSION,
    OBJECTIVE_BLUEPRINT_WEBB_COMPOSITION_PROTOCOL_VERSION,
    PREVIOUS_WEBB_COMPOSITION_PROTOCOL_VERSION,
    ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION,
    WEBB_COMPOSITION_PROTOCOL_VERSION,
  ].includes(requestedProtocol) ? requestedProtocol : WEBB_COMPOSITION_PROTOCOL_VERSION
  const controllingIdea = clean(input.controllingIdea || input.controlling_idea).slice(0, 700)
  const discourseMode = clean(input.discourseMode || input.discourse_mode).slice(0, 100).toLowerCase()
  const closingGoal = clean(input.closingGoal || input.closing_goal).slice(0, 500)
  const bodyUnits = normalizeWebbCompositionBlueprint({
    controllingIdea,
    discourseMode,
    closingGoal,
    bodyUnits: Array.isArray(input.bodyUnits) ? input.bodyUnits : [],
  }).bodyUnits
  const rows = Array.isArray(input.slots) ? input.slots : []
  const slots = rows.map((row, index) => {
    const role = clean(row?.role).toLowerCase()
    const sourceObjectiveIndices = [...new Set((Array.isArray(row?.sourceObjectiveIndices) ? row.sourceObjectiveIndices : row?.source_objective_indices || [])
      .map(asIndex).filter(value => value !== null && value < objectiveCount))]
    return {
      id: clean(row?.id || ((role || 'slot') + '-' + (index + 1))).slice(0, 100),
      role,
      focus: clean(row?.focus).slice(0, 320),
      connection: clean(row?.connection).slice(0, 500),
      rhetoricalJob: clean(row?.rhetoricalJob || row?.rhetorical_job).slice(0, 320),
      sourceObjectiveIndices,
    }
  })
  return { protocolVersion, controllingIdea, discourseMode, closingGoal, bodyUnits, slots }
}


/**
 * Writing groups are a separate planning decision from mastered objectives.
 * Every source objective stays in the research record. A group needs one
 * learner-written thought, not one new fact per source objective.
 */
export function normalizeWebbWritingGroups(proposedGroups, objectiveCount) {
  const total = Number(objectiveCount)
  if (!Number.isInteger(total) || total < 1) return []
  const groups = []
  const assigned = new Set()
  for (const proposed of Array.isArray(proposedGroups) ? proposedGroups : []) {
    const values = Array.isArray(proposed) ? proposed : (proposed?.objectiveIndices || proposed?.sourceObjectiveIndices || [])
    if (!Array.isArray(values)) continue
    const indices = [...new Set(values.map(asIndex).filter(i => i !== null && i < total && !assigned.has(i)))].sort((a, b) => a - b)
    if (!indices.length) continue
    indices.forEach(i => assigned.add(i))
    groups.push(indices)
  }
  for (let index = 0; index < total; index += 1) {
    if (!assigned.has(index)) groups.push([index])
  }
  // Order by first source; do not change the learner's research chronology.
  return groups.sort((a, b) => a[0] - b[0])
}

/** Conservative fallback when semantic grouping is unavailable. */
export function fallbackWebbWritingGroups(objectives = [], learnerNotes = {}) {
  const groups = []
  for (let index = 0; index < objectives.length; index += 1) {
    const note = clean(learnerNotes?.[index]?.text)
    const match = note && groups.find(group => {
      const prior = clean(learnerNotes?.[group[0]]?.text)
      return prior && writingSentenceSimilarity(note, prior) >= 0.65
    })
    if (match) match.push(index)
    else groups.push([index])
  }
  return groups
}

export function buildWebbCompositionPlan(objectives = [], learnerNotes = {}, blueprint = null, writingGroups = null, existingPlan = null, acceptedSentences = {}) {
  const list = Array.isArray(objectives) ? objectives.map(value => clean(value)).filter(Boolean) : []
  if (list.length < 1) throw new Error('Composition planning requires a mastery objective')
  const missingNotes = list
    .map((_, objectiveIndex) => objectiveIndex)
    .filter(objectiveIndex => learnerNotes?.[objectiveIndex]?.provenance !== 'learner-message' || !clean(learnerNotes?.[objectiveIndex]?.text))
  if (missingNotes.length) throw new Error('Composition planning requires one learner-authored note for every mastery objective')

  const normalizedBlueprint = normalizeWebbCompositionBlueprint(blueprint || {})
  const blueprintViolations = webbCompositionBlueprintViolations(normalizedBlueprint, {
    allowNearDuplicates: existingPlan?.protocolVersion === ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION,
  })
  const useBlueprint = blueprintViolations.length === 0 && blueprintMatchesObjectives(normalizedBlueprint, list)

  if (useBlueprint) {
    const groups = normalizeWebbWritingGroups(writingGroups, list.length)
    const base = normalizedBlueprint.bodyUnits
    const oldSlots = Array.isArray(existingPlan?.slots) ? existingPlan.slots : []
    const acceptedIndices = Object.entries(acceptedSentences || {})
      .filter(([rawIndex, sentence]) => Number.isInteger(Number(rawIndex))
        && Number(rawIndex) >= 0 && Number(rawIndex) < oldSlots.length - 1
        && sentence?.provenance === 'learner-message' && clean(sentence?.text))
      .map(([rawIndex]) => Number(rawIndex))
    // Never remove or shift an accepted sentence. Preserve all prior slots up to
    // the last accepted index, even if a partially saved older plan has gaps.
    const lockedThrough = acceptedIndices.length ? Math.max(...acceptedIndices) : -1
    const retained = lockedThrough >= 0
      ? oldSlots.slice(0, lockedThrough + 1).map(slot => ({
        ...slot, sourceObjectiveIndices: [...(slot.sourceObjectiveIndices || [])],
      }))
      : [{
        id: 'topic', role: 'topic',
        focus: normalizedBlueprint.controllingIdea,
        connection: 'frames the composition before the learner develops the planned body sequence',
        sourceObjectiveIndices: [],
      }]
    const covered = new Set(retained.filter(slot => slot.role === 'body').flatMap(slot => slot.sourceObjectiveIndices || []))
    const bodies = []
    for (const group of groups) {
      const anchor = retained.find(slot => slot.role === 'body'
        && (slot.sourceObjectiveIndices || []).some(index => group.includes(index)))
      const uncovered = group.filter(index => !covered.has(index))
      if (anchor) {
        anchor.sourceObjectiveIndices = [...new Set([...anchor.sourceObjectiveIndices, ...uncovered])].sort((a, b) => a - b)
      } else if (uncovered.length) {
        const unit = base[uncovered[0]]
        bodies.push({
          id: unit.id || ('objective-' + (uncovered[0] + 1)),
          role: 'body',
          focus: unit.objective,
          connection: unit.connection,
          rhetoricalJob: unit.rhetoricalJob,
          sourceObjectiveIndices: uncovered,
        })
      }
      uncovered.forEach(index => covered.add(index))
    }
    return {
      protocolVersion: WEBB_COMPOSITION_PROTOCOL_VERSION,
      controllingIdea: normalizedBlueprint.controllingIdea,
      discourseMode: normalizedBlueprint.discourseMode,
      closingGoal: normalizedBlueprint.closingGoal,
      bodyUnits: base,
      slots: [
        ...retained, ...bodies,
        oldSlots.length && lockedThrough >= 0 ? {
          ...oldSlots.at(-1), sourceObjectiveIndices: [],
        } : {
          id: 'conclusion', role: 'conclusion',
          focus: normalizedBlueprint.closingGoal,
          connection: 'synthesizes the body sequence without replacing a mastery objective',
          sourceObjectiveIndices: [],
        },
      ],
    }
  }

  // Legacy rescue only. Existing v1-v3 sessions never had a retained blueprint,
  // so preserve their objective order and previously accepted writing instead of
  // pretending a v4 blueprint can be reconstructed after instruction.
  return {
    protocolVersion: PREVIOUS_WEBB_COMPOSITION_PROTOCOL_VERSION,
    controllingIdea: list.join(' ').slice(0, 500),
    slots: [
      {
        id: 'topic',
        role: 'topic',
        focus: 'introduce the overall idea that connects the mastered lesson content',
        connection: 'frames the paragraph before the learner develops each mastered idea',
        sourceObjectiveIndices: [],
      },
      ...list.map((objective, index) => ({
        id: 'objective-' + (index + 1),
        role: 'body',
        focus: objective,
        connection: index === 0
          ? 'begins the essay body with the first mastered idea'
          : 'continues the legacy objective order without reinterpreting learner evidence',
        sourceObjectiveIndices: [index],
      })),
      {
        id: 'conclusion',
        role: 'conclusion',
        focus: 'close the paragraph by synthesizing the mastered ideas already developed',
        connection: 'closes the paragraph without replacing a mastery objective',
        sourceObjectiveIndices: [],
      },
    ],
  }
}

function legacyCompositionPlanViolations(normalized, objectiveCount = 0) {
  const violations = []
  const { slots } = normalized
  if (!normalized.controllingIdea) violations.push('missing controlling idea')
  if (slots.length < 4 || slots.length > 7) violations.push('composition must contain 4 to 7 sentences')
  if (slots[0]?.role !== 'topic') violations.push('first slot must be topic')
  if (slots.at(-1)?.role !== 'conclusion') violations.push('last slot must be conclusion')
  const bodies = slots.filter(slot => slot.role === 'body')
  if (bodies.length < 2 || bodies.length > 5) violations.push('composition must contain 2 to 5 body slots')
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]
    const expected = index === 0 ? 'topic' : (index === slots.length - 1 ? 'conclusion' : 'body')
    if (slot.role !== expected) violations.push('slot ' + (index + 1) + ' has invalid role')
    if (!slot.id || !slot.focus || !slot.connection) violations.push('slot ' + (index + 1) + ' is incomplete')
    if (slot.role === 'body' && slot.sourceObjectiveIndices.length === 0) violations.push('body slot ' + (index + 1) + ' has no source objective')
    if (slot.role !== 'body' && slot.sourceObjectiveIndices.length > 0) violations.push(slot.role + ' slot must not be tied to a mastery objective')
  }
  const bodySources = bodies.flatMap(slot => slot.sourceObjectiveIndices)
  if (new Set(bodySources).size < Math.min(2, objectiveCount || 2)) violations.push('body slots do not draw from enough distinct mastery objectives')
  if (new Set(slots.map(slot => slot.id)).size !== slots.length) violations.push('slot ids must be unique')
  return violations
}

export function compositionPlanViolations(plan, objectiveCount = 0) {
  const normalized = normalizeWebbCompositionPlan(plan, objectiveCount)
  if (normalized.protocolVersion === LEGACY_WEBB_COMPOSITION_PROTOCOL_VERSION) {
    return [...new Set(legacyCompositionPlanViolations(normalized, objectiveCount))]
  }
  if (normalized.protocolVersion === OBJECTIVE_BLUEPRINT_WEBB_COMPOSITION_PROTOCOL_VERSION) {
    const violations = []
    const { slots } = normalized
    if (!normalized.controllingIdea) violations.push('missing controlling idea')
    if (slots.length !== objectiveCount) violations.push('composition must contain exactly one sentence slot per mastery objective')
    for (let index = 0; index < slots.length; index += 1) {
      const slot = slots[index]
      const expectedRole = index === 0 ? 'topic' : (index === slots.length - 1 ? 'conclusion' : 'body')
      if (slot.role !== expectedRole) violations.push('slot ' + (index + 1) + ' has invalid role')
      if (!slot.id || !slot.focus || !slot.connection) violations.push('slot ' + (index + 1) + ' is incomplete')
      if (slot.sourceObjectiveIndices.length !== 1 || slot.sourceObjectiveIndices[0] !== index) violations.push('slot ' + (index + 1) + ' must derive from objective ' + index)
    }
    if (new Set(slots.map(slot => slot.id)).size !== slots.length) violations.push('slot ids must be unique')
    return [...new Set(violations)]
  }
  if (normalized.protocolVersion === WEBB_COMPOSITION_PROTOCOL_VERSION) {
    const violations = webbCompositionBlueprintViolations({
      controllingIdea: normalized.controllingIdea,
      discourseMode: normalized.discourseMode,
      closingGoal: normalized.closingGoal,
      bodyUnits: normalized.bodyUnits,
    }, { allowNearDuplicates: true })
    const { slots } = normalized
    if (normalized.bodyUnits.length !== objectiveCount) violations.push('source blueprint must match recorded mastery objectives')
    if (slots.length < 3 || slots.length > objectiveCount + 2) violations.push('composition needs framing and at least one distinct body thought')
    const usedSources = new Set()
    for (let index = 0; index < slots.length; index += 1) {
      const slot = slots[index]
      const expected = index === 0 ? 'topic' : index === slots.length - 1 ? 'conclusion' : 'body'
      if (slot.role !== expected) violations.push('slot ' + (index + 1) + ' has invalid role')
      if (!slot.id || !slot.focus || !slot.connection) violations.push('slot ' + (index + 1) + ' is incomplete')
      if (expected === 'body') {
        if (!slot.sourceObjectiveIndices.length) violations.push('body slot ' + (index + 1) + ' has no research source')
        for (const sourceIndex of slot.sourceObjectiveIndices) {
          if (usedSources.has(sourceIndex)) violations.push('mastery note ' + sourceIndex + ' assigned to multiple writing thoughts')
          usedSources.add(sourceIndex)
        }
      } else if (slot.sourceObjectiveIndices.length) {
        violations.push(slot.role + ' cannot replace a mastery objective')
      }
    }
    for (let index = 0; index < objectiveCount; index += 1) {
      if (!usedSources.has(index)) violations.push('mastery note ' + index + ' lacks provenance in the writing plan')
    }
    if (new Set(slots.map(slot => slot.id)).size !== slots.length) violations.push('slot ids must be unique')
    return [...new Set(violations)]
  }
  const violations = []
  const { slots } = normalized
  if (normalized.protocolVersion === ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION) {
    violations.push(...webbCompositionBlueprintViolations({
      controllingIdea: normalized.controllingIdea,
      discourseMode: normalized.discourseMode,
      closingGoal: normalized.closingGoal,
      bodyUnits: normalized.bodyUnits,
    }, { allowNearDuplicates: true }))
    if (normalized.bodyUnits.length !== objectiveCount) violations.push('blueprint body-unit count must match mastery objectives')
  }
  if (!normalized.controllingIdea) violations.push('missing controlling idea')
  if (slots.length !== objectiveCount + 2) violations.push('composition must contain a topic sentence, one body sentence per mastery objective, and a conclusion')
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]
    const expectedRole = index === 0 ? 'topic' : (index === slots.length - 1 ? 'conclusion' : 'body')
    if (slot.role !== expectedRole) violations.push('slot ' + (index + 1) + ' has invalid role')
    if (!slot.id || !slot.focus || !slot.connection) violations.push('slot ' + (index + 1) + ' is incomplete')
    if (slot.role === 'body') {
      const objectiveIndex = index - 1
      if (slot.sourceObjectiveIndices.length !== 1 || slot.sourceObjectiveIndices[0] !== objectiveIndex) {
        violations.push('slot ' + (index + 1) + ' must derive from objective ' + objectiveIndex)
      }
    } else if (slot.sourceObjectiveIndices.length) {
      violations.push(slot.role + ' slot must not be tied to a mastery objective')
    }
  }
  const bodies = slots.filter(slot => slot.role === 'body')
  if (bodies.length !== objectiveCount) violations.push('composition must contain exactly one body sentence per mastery objective')
  if (new Set(slots.map(slot => slot.id)).size !== slots.length) violations.push('slot ids must be unique')
  return [...new Set(violations)]
}
export function compositionResearchSnapshot(objectives = [], learnerNotes = {}) {
  return (objectives || []).map((objective, objectiveIndex) => {
    const note = learnerNotes?.[objectiveIndex]
    return {
      objectiveIndex,
      objective: clean(objective),
      note: note?.provenance === 'learner-message' && clean(note?.text) ? {
        text: clean(note.text),
        sourceMessageId: note.sourceMessageId || null,
        sourceMessageCreatedAt: note.sourceMessageCreatedAt || null,
        noteReady: note.noteReady !== false,
        ...(['mrs-webb-assisted-note-recovery', 'mrs-webb-contextual-note-recovery'].includes(note.assistance) ? { assistance: note.assistance, priorComprehensionSourceMessageId: note.priorComprehensionSourceMessageId || null } : {}),
        ...(clean(note.noteContext) ? { noteContext: clean(note.noteContext) } : {}),
        ...(clean(note.objectivePrompt) ? {
          objectivePrompt: clean(note.objectivePrompt),
          objectivePromptSourceMessageIndex: Number.isInteger(note.objectivePromptSourceMessageIndex) ? note.objectivePromptSourceMessageIndex : null,
          objectivePromptSourceMessageId: note.objectivePromptSourceMessageId || null,
          objectivePromptSourceMessageCreatedAt: note.objectivePromptSourceMessageCreatedAt || null,
        } : {}),
        provenance: 'learner-message',
      } : null,
    }
  })
}

export function compositionSlotSource(slot, objectives = [], learnerNotes = {}) {
  if (!slot) return { objectives: [], notes: [] }
  const role = clean(slot.role).toLowerCase()
  if (role === 'topic' || role === 'conclusion') return { objectives: [], notes: [] }
  const sourceObjectiveIndices = Array.isArray(slot.sourceObjectiveIndices) ? slot.sourceObjectiveIndices : []
  const sourceObjectives = []
  const sourceNotes = []
  for (const objectiveIndex of sourceObjectiveIndices) {
    const objective = clean(objectives?.[objectiveIndex])
    const note = learnerNotes?.[objectiveIndex]
    if (objective) sourceObjectives.push({ objectiveIndex, objective })
    if (note?.provenance === 'learner-message' && clean(note?.text)) {
      sourceNotes.push({
        objectiveIndex,
        text: clean(note.text),
        sourceMessageId: note.sourceMessageId || null,
        sourceMessageCreatedAt: note.sourceMessageCreatedAt || null,
        ...(['mrs-webb-assisted-note-recovery', 'mrs-webb-contextual-note-recovery'].includes(note.assistance) ? { assistance: note.assistance, priorComprehensionSourceMessageId: note.priorComprehensionSourceMessageId || null } : {}),
        ...(clean(note.noteContext) ? { noteContext: clean(note.noteContext) } : {}),
        ...(clean(note.objectivePrompt) ? {
          objectivePrompt: clean(note.objectivePrompt),
          objectivePromptSourceMessageIndex: Number.isInteger(note.objectivePromptSourceMessageIndex) ? note.objectivePromptSourceMessageIndex : null,
          objectivePromptSourceMessageId: note.objectivePromptSourceMessageId || null,
          objectivePromptSourceMessageCreatedAt: note.objectivePromptSourceMessageCreatedAt || null,
        } : {}),
        provenance: 'learner-message',
      })
    }
  }
  return { objectives: sourceObjectives, notes: sourceNotes }
}

export function nextCompositionSlotIndex(plan, acceptedSentences = {}) {
  const slots = Array.isArray(plan?.slots) ? plan.slots : []
  return slots.findIndex((_, index) => !acceptedSentences?.[index])
}

export function assembleWebbCompositionEssay(plan, acceptedSentences = {}) {
  const slots = Array.isArray(plan?.slots) ? plan.slots : []
  if (!slots.length) return ''
  const sentences = slots.map((_, index) => acceptedSentences?.[index])
  if (sentences.some(sentence => sentence?.provenance !== 'learner-message' || !clean(sentence?.text))) return ''
  return sentences.map(sentence => clean(sentence.text)).join(' ')
}

function normalizedWords(value) {
  const stop = new Set(['a','an','and','are','as','at','be','because','but','by','for','from','has','have','in','is','it','of','on','or','that','the','their','there','they','this','to','was','were','when','with'])
  return clean(value).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(word => word && !stop.has(word))
}

export function writingSentenceSimilarity(left, right) {
  const leftWords = new Set(normalizedWords(left))
  const rightWords = new Set(normalizedWords(right))
  if (!leftWords.size || !rightWords.size) return 0
  let intersection = 0
  for (const word of leftWords) if (rightWords.has(word)) intersection += 1
  const union = new Set([...leftWords, ...rightWords]).size
  return union ? intersection / union : 0
}

export function findNearDuplicateAcceptedSentence(text, acceptedSentences = {}, currentIndex = null) {
  const wanted = clean(text)
  if (!wanted) return null
  const normalized = wanted.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
  for (const [rawIndex, sentence] of Object.entries(acceptedSentences || {})) {
    const index = Number(rawIndex)
    if (!Number.isInteger(index) || index === currentIndex) continue
    const other = clean(sentence?.text)
    if (!other) continue
    const otherNormalized = other.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '')
    const similarity = writingSentenceSimilarity(wanted, other)
    if (normalized === otherNormalized || (similarity >= 0.72 && normalized.split(' ').length >= 5 && otherNormalized.split(' ').length >= 5)) {
      return { index, similarity: normalized === otherNormalized ? 1 : similarity }
    }
  }
  return null
}

export function normalizeAcceptedCompositionSentences(raw = {}, plan = null) {
  const slots = Array.isArray(plan?.slots) ? plan.slots : []
  const accepted = {}
  for (const [rawIndex, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    const index = asIndex(rawIndex)
    if (index === null || index >= slots.length || !value || typeof value !== 'object') continue
    const text = clean(value.text).slice(0, 4000)
    if (!text || value.provenance !== 'learner-message') continue
    accepted[index] = {
      ...value,
      text,
      slotId: slots[index]?.id || value.slotId || null,
      slotRole: slots[index]?.role || value.slotRole || null,
      provenance: 'learner-message',
    }
  }
  return accepted
}
