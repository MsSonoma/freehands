import { NextResponse } from 'next/server.js'
import { getSyllabusRequestContext } from '../../../lib/syllabus/request.server.mjs'
import { createSyllabusRepository } from '../../../lib/syllabus/supabaseRepository.server.mjs'
import { SyllabusError, validateLearnerId } from '../../../lib/syllabus/schema.mjs'
import { verifyFacilitatorPinForUser } from '../../../lib/facilitatorPin.server.mjs'
import {
  createSyllabusExecutionProof,
  executionProofMatches,
  PROOF_TTL_SECONDS,
  readSyllabusExecutionProof,
  resolveSyllabusExecution,
  SYLLABUS_EXECUTION_COOKIE,
} from '../../../lib/syllabus/executionAuthorization.server.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function cookieValue(request, name) {
  const source = request.headers.get('cookie') || ''
  const prefix = `${name}=`
  const row = source.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))
  return row ? decodeURIComponent(row.slice(prefix.length)) : ''
}

export async function POST(request, deps = {}) {
  const start = performance.now()
  const timing = []
  const mark = (name, from) => timing.push(name + ';dur=' + (performance.now() - from).toFixed(1))
  const reply = (body, init = {}) => {
    mark('total', start)
    return NextResponse.json(body, { ...init, headers: { 'Server-Timing': timing.join(', '), 'Cache-Control': 'private, no-store' } })
  }
  try {
    const context = await getSyllabusRequestContext(request, deps)
    mark('auth', start)
    if (context.error) return reply({ error: context.error }, { status: context.status })
    const body = await request.json().catch(() => null)
    const learnerId = validateLearnerId(body?.learnerId)
    const lessonKey = String(body?.lessonKey || '').trim()
    if (!lessonKey) throw new SyllabusError('A lessonKey is required')
    const now = deps.now || new Date()
    const repository = deps.repository || createSyllabusRepository(context.admin)
    const resolveStarted = performance.now()
    const decision = await resolveSyllabusExecution({
      repository,
      admin: context.admin,
      facilitatorId: context.user.id,
      learnerId,
      lessonKey,
      occurrenceId: body?.occurrenceId,
      now,
      fallbackTimeZone: context.user?.user_metadata?.timezone,
    })
    mark('occurrence', resolveStarted)
    const requestedInstructionalTeacher = String(body?.instructionalTeacher || '').trim().toLowerCase()
    const activityKind = String(body?.activityKind || 'instruction').trim().toLowerCase()
    if (!['instruction', 'slate_practice'].includes(activityKind)) {
      throw new SyllabusError('Invalid Syllabus activity kind', 400, 'INVALID_ACTIVITY_KIND')
    }
    if (requestedInstructionalTeacher && requestedInstructionalTeacher !== decision.instructionalTeacher) {
      return reply({
        error: 'This lesson is assigned to a different instructional teacher.',
        code: 'INSTRUCTIONAL_TEACHER_MISMATCH',
      }, { status: 403 })
    }
    const secret = deps.proofSecret || process.env.SUPABASE_SERVICE_ROLE_KEY
    const existingProof = readSyllabusExecutionProof(cookieValue(request, SYLLABUS_EXECUTION_COOKIE), secret, now)
    const slateOnDemand = activityKind === 'slate_practice' && decision.reason !== 'legacy_exception'
    let authorization = slateOnDemand ? 'slate_on_demand' : (decision.allowedWithoutPin ? 'today' : null)
    if (!authorization && executionProofMatches(existingProof, decision.scope)) authorization = 'scoped_pin_proof'
    if (!authorization && body?.exceptionPin) {
      const verifyPin = deps.verifyFacilitatorPinForUser || verifyFacilitatorPinForUser
      if (!await verifyPin(context.admin, context.user.id, body.exceptionPin)) {
        return reply({ error: 'Invalid Facilitator PIN', code: 'INVALID_FACILITATOR_PIN' }, { status: 403 })
      }
      authorization = 'fresh_pin'
    }
    if (!authorization) {
      return reply({
        error: decision.reason === 'completed_repeat'
          ? 'A fresh Facilitator PIN is required to repeat completed work.'
          : 'A fresh Facilitator PIN is required to start a non-today Syllabus occurrence.',
        code: 'SYLLABUS_EXECUTION_PIN_REQUIRED',
        reason: decision.reason,
      }, { status: 409 })
    }
    const response = reply({
      ok: true,
      authorization,
      occurrenceId: decision.scope.occurrenceId,
      resumeBrowserSessionId: decision.resumeBrowserSessionId || null,
      lessonKey: decision.scope.lessonKey,
      instructionalTeacher: decision.instructionalTeacher,
      today: decision.calendar.today,
      timeZone: decision.calendar.timeZone,
    })
    if (activityKind === 'instruction') {
      response.cookies.set(SYLLABUS_EXECUTION_COOKIE, createSyllabusExecutionProof(decision.scope, secret, now), {
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: PROOF_TTL_SECONDS,
      })
    }
    return response
  } catch (error) {
    const status = error instanceof SyllabusError ? error.status : 500
    return reply({ error: error.message || 'Internal server error', code: error.code || 'INTERNAL_ERROR' }, { status })
  }
}
