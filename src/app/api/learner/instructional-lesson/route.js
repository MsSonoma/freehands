import { NextResponse } from 'next/server.js'
import { getSyllabusRequestContext } from '../../../lib/syllabus/request.server.mjs'
import { createSyllabusRepository } from '../../../lib/syllabus/supabaseRepository.server.mjs'
import { SyllabusError, validateLearnerId } from '../../../lib/syllabus/schema.mjs'
import { normalizeLessonKey } from '../../../lib/lessonKeyNormalization.js'
import { verifyFacilitatorLessonAccess } from '../../../lib/serverLessonAccess.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body, status) => NextResponse.json(body, { status, headers })

// Read one exact file for the verified owner; this does not authorize execution.
export async function GET(request, deps = {}) {
  try {
    const context = await getSyllabusRequestContext(request, deps)
    if (context.error) return reply({ error: context.error }, context.status)
    const params = new URL(request.url).searchParams
    const learnerId = validateLearnerId(params.get('learnerId'))
    const lessonKey = normalizeLessonKey(params.get('lessonKey'))
    const [subject, filename, ...extra] = (lessonKey || '').split('/')
    if (!subject || !filename || extra.length || !filename.toLowerCase().endsWith('.json') || filename.includes('..')) {
      return reply({ error: 'An exact lesson key is required.' }, 400)
    }
    const repository = deps.repository || createSyllabusRepository(context.admin)
    if (!await repository.findOwnedLearner(learnerId, context.user.id)) {
      return reply({ error: 'Learner not found or unauthorized.' }, 403)
    }
    const access = await (deps.verifyLessonAccess || verifyFacilitatorLessonAccess)({
      admin: context.admin, userId: context.user.id, lessonKey, requireApproved: false,
    })
    let content = access.ok ? access.lesson : null
    if (!content && subject === 'general') {
      // The old Webb picker also allowed facilitator-owned legacy general files.
      const { data } = await context.admin.storage.from('lessons')
        .download('facilitator-lessons/' + context.user.id + '/' + filename)
      if (data) content = JSON.parse((await data.text()).replace(/^\uFEFF/, ''))
    }
    if (!content) return reply({ error: 'This lesson could not be loaded.' }, 404)
    return reply({ lesson: {
      ...content, lessonKey, file: filename,
      subject: subject === 'generated' ? access.subject : subject,
      ...(subject === 'generated' ? { isGenerated: true } : {}),
    } }, 200)
  } catch (error) {
    if (error instanceof SyllabusError) return reply({ error: error.message }, error.status)
    return reply({ error: 'This lesson could not be loaded.' }, 500)
  }
}
