import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { beginSyllabusRead, finishSyllabusRead, loadLearnerSyllabus, omitStaleLessonKeys } from '../syllabusRead.mjs'

const initial = { learnerId: '', status: 'idle', payload: null, error: '' }
const payload = { has_active_syllabus: true, active_revision: { id: 'revision' } }

test('same learner keeps the open Syllabus through revalidation and a transient failure', () => {
  const opened = finishSyllabusRead(beginSyllabusRead(initial, 'a'), 'a', { payload })
  const revalidating = beginSyllabusRead(opened, 'a')
  assert.equal(revalidating.status, 'ready')
  assert.equal(revalidating.payload, payload)
  assert.equal(finishSyllabusRead(revalidating, 'a', { error: 'offline' }).payload, payload)
})

test('authorization failure discards a previously loaded Syllabus', async () => {
  const opened = finishSyllabusRead(beginSyllabusRead(initial, 'a'), 'a', { payload })
  const revoked = finishSyllabusRead(opened, 'a', { error: 'Forbidden', discardPayload: true })
  assert.equal(revoked.payload, null)
  await assert.rejects(loadLearnerSyllabus({ learnerId: 'a', getSession: async () => ({ data: { session: null } }) }), { status: 401 })
  await assert.rejects(loadLearnerSyllabus({
    learnerId: 'a', getSession: async () => ({ data: { session: { access_token: 'fixture' } } }),
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) }),
  }), { status: 403 })
})

test('changing learners clears the previous payload and rejects a late response', () => {
  const opened = finishSyllabusRead(beginSyllabusRead(initial, 'a'), 'a', { payload })
  const other = beginSyllabusRead(opened, 'b')
  assert.equal(other.payload, null)
  assert.equal(finishSyllabusRead(other, 'a', { payload }), other)
})

test('an initial read failure resolves the opening state and allows retry', () => {
  const failed = finishSyllabusRead(beginSyllabusRead(initial, 'a'), 'a', { error: 'offline' })
  assert.equal(failed.status, 'ready')
  assert.equal(failed.payload, null)
  assert.equal(finishSyllabusRead(beginSyllabusRead(failed, 'a'), 'a', { payload }).payload, payload)
})

test('repeated stale library keys become a no-op rather than another global refresh', () => {
  const original = { 'math/removed.json': true, 'math/keep.json': true }
  const cleaned = omitStaleLessonKeys(original, ['math/removed.json'])
  assert.deepEqual(cleaned, { 'math/keep.json': true })
  assert.equal(omitStaleLessonKeys(cleaned, ['math/removed.json']), cleaned)
})

test('Syllabus timeout includes an unresolved session lookup', async () => {
  let fetched = false
  await assert.rejects(loadLearnerSyllabus({
    learnerId: 'a',
    getSession: () => new Promise(() => {}),
    fetchImpl: () => { fetched = true },
    timeoutMs: 15,
  }), /timed out/)
  assert.equal(fetched, false)
})

test('Syllabus fetch is authenticated and can be cancelled', async () => {
  const session = { data: { session: { access_token: 'fixture' } } }
  const controller = new AbortController()
  const result = await loadLearnerSyllabus({
    learnerId: 'a',
    getSession: async () => session,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/syllabus?learnerId=a')
      assert.equal(init.headers.Authorization, 'Bearer fixture')
      return { ok: true, json: async () => payload }
    },
  })
  assert.equal(result, payload)
  const pending = loadLearnerSyllabus({
    learnerId: 'a',
    getSession: async () => session,
    fetchImpl: async () => new Promise(() => {}),
    signal: controller.signal,
  })
  controller.abort()
  await assert.rejects(pending, /cancelled/)
})

test('Learn rendering does not depend on an unrelated active-session lookup or cleanup refresh', () => {
  const source = readFileSync(new URL('../LearnerHome.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /sessionGateReady|getActiveLessonSession|cleanupTriggered/)
  assert.match(source, /loadLearnerSyllabus\(\{/)
  assert.match(source, /omitStaleLessonKeys\(current, staleApprovedKeys/)
  assert.match(source, /authorizeProtectedOccurrence/)
})
