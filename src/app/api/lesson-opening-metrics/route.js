import { getSyllabusRequestContext } from '../../lib/syllabus/request.server.mjs'
import { normalizeOpeningMetrics, OPENING_METRICS_END, OPENING_METRICS_EVENT } from '../../lib/lessonOpeningMetrics.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request, deps = {}) {
  const reply = status => new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } })
  if ((deps.now ?? Date.now()) >= OPENING_METRICS_END) return reply(410)
  const type = request.headers.get('content-type') || ''
  if (!type.startsWith('application/json')) return reply(415)
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (declaredLength > 768) return reply(413)
  const reader = request.body?.getReader()
  if (!reader) return reply(400)
  const decoder = new TextDecoder()
  let raw = '', byteLength = 0
  let sample
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      byteLength += value.byteLength
      if (byteLength > 768) { await reader.cancel(); return reply(413) }
      raw += decoder.decode(value, { stream: true })
    }
    sample = normalizeOpeningMetrics(JSON.parse(raw + decoder.decode()))
  } catch { return reply(400) }
  finally { reader.releaseLock() }
  if (!sample) return reply(400)
  const context = await getSyllabusRequestContext(request, deps)
  if (context.error) return reply(context.status)
  // This deliberately logs only the allowlisted quantized payload, not the
  // account, credentials, prompt, lesson, media, identifiers, or referrer.
  ;(deps.log || console.info)(OPENING_METRICS_EVENT + ' ' + JSON.stringify(sample))
  return reply(204)
}
