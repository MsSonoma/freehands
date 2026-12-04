// Scope is derived from observed instructional evidence, not model assertions.
export function buildSlateAssessmentPlan(state) {
  const original = (Array.isArray(state?.components) ? state.components : []).filter(c => c && c.id && c.essential !== false)
  const ready = original.filter(c => ['independent', 'retained'].includes(c.evidenceState) && c.verification?.active !== true)
  return {
    version: 1,
    mode: 'selected_objectives',
    originalObjectiveIds: original.map(c => c.id),
    selectedObjectiveIds: ready.map(c => c.id),
    deferredObjectives: original.filter(c => !ready.includes(c)).map(c => ({ id: c.id, name: c.name, evidenceState: c.evidenceState })),
    unresolvedReleaseCriteria: [!state?.integrationConfirmed && 'integration', !state?.variationConfirmed && 'variation'].filter(Boolean),
    evidenceRevision: Number(state?.turnNumber || 0),
  }
}

export function validateSlateConclusionResults(items, results, { interrupted = false } = {}) {
  if (!Array.isArray(items) || !Array.isArray(results) || results.length > items.length ||
      (!interrupted && (!items.length || results.length !== items.length))) return false
  return results.every((r, i) => {
    const item = items[i]
    return r?.itemId === item?.id && r?.objectiveId === (item.objectiveId || item.objective_id) &&
      ['correct', 'partial', 'incorrect'].includes(r.judgmentStatus)
  })
}

export function slateConclusionSummary(state, plan, results = [], note = '') {
  return {
    scope: plan || buildSlateAssessmentPlan(state),
    assessedObjectiveIds: [...new Set(results.map(r => r.objectiveId).filter(Boolean))],
    effort: (state?.trace || []).filter(t => t.answeredProblem).map(t => ({
      turn: t.turn, diagnosis: t.diagnosis, evidence: t.evidence, answeredProblem: t.answeredProblem,
      observations: t.observations,
    })),
    note: String(note || '').trim().slice(0, 2000),
  }
}
