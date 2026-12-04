import { getSyllabusRequestContext } from './syllabus/request.server.mjs'
import { verifyFacilitatorPinForUser } from './facilitatorPin.server.mjs'
import { normalizeLessonKey } from './lessonKeyNormalization.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function slateConclusionContext(request, body, requirePin = false) {
  const context = await getSyllabusRequestContext(request)
  if (context.error) throw Object.assign(new Error(context.error), { status: context.status })
  const { admin, user } = context
  const { executionSessionId, learnerId, browserSessionId, occurrenceId } = body || {}
  const lessonKey = normalizeLessonKey(body?.lessonKey)
  if (![executionSessionId, learnerId, browserSessionId].every(v => uuid.test(String(v || ''))) || !lessonKey || !occurrenceId) {
    throw Object.assign(new Error('Missing protected Slate execution identity.'), { status: 400 })
  }
  if (requirePin && !await verifyFacilitatorPinForUser(admin, user.id, String(body.pin || ''))) {
    throw Object.assign(new Error('Invalid facilitator PIN.'), { status: 403 })
  }
  async function transact(action, values = {}) {
    const { data, error } = await admin.rpc('slate_conclusion_transaction', {
      p_action: action, p_session_id: executionSessionId, p_learner_id: learnerId, p_facilitator_id: user.id,
      p_lesson_key: lessonKey, p_occurrence_id: occurrenceId, p_browser_id: browserSessionId,
      p_state: values.state || null, p_plan: values.plan || null, p_items: values.items || null,
      p_results: values.results || [], p_assessment_status: values.assessmentStatus || null,
      p_note: String(values.note || '').slice(0, 2000), p_title: String(body.lessonTitle || '').slice(0, 240),
      p_subject: String(body.subject || '').slice(0, 120),
    })
    if (error) throw error
    if (!data?.ok) throw Object.assign(new Error('The protected Slate decision could not be saved: ' + (data?.state || 'unknown')), { status: 409 })
    return data
  }
  return { transact }
}
