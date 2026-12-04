import { NextResponse } from 'next/server.js'
import { slateConclusionContext } from '@/app/lib/slateConclusion.server.mjs'
import { buildSlateAssessmentPlan } from '@/app/lib/slateConclusion.mjs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request) {
  try {
    const body = await request.json()
    const read = body.action === 'read'
    const answer = body.action === 'answer'
    const status = body.assessmentStatus
    if (!read && !answer && !['selected', 'not_assessed', 'interrupted'].includes(status)) {
      return NextResponse.json({ error: 'Invalid assessment status.' }, { status: 400 })
    }
    const { transact } = await slateConclusionContext(request, body, !read && !answer && status !== 'selected')
    if (read) return NextResponse.json(await transact('read'))
    const results = Array.isArray(body.results) ? body.results : []
    if (results.length > 150 || JSON.stringify(body).length > 2000000) {
      return NextResponse.json({ error: 'Invalid conclusion payload.' }, { status: 400 })
    }
    if (answer) return NextResponse.json(await transact('answer', { results }))
    const result = await transact('conclude', {
      state: body.state, plan: buildSlateAssessmentPlan(body.state), results, assessmentStatus: status, note: body.note,
    })
    return NextResponse.json(result)
  } catch (error) {
    return NextResponse.json({ error: error?.message || 'Could not save Slate conclusion.' }, { status: error.status || 500 })
  }
}
