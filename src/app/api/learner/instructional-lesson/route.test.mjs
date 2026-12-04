import test from 'node:test'
import assert from 'node:assert/strict'
import { GET } from './route.js'

const learnerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ownerId = '11111111-1111-4111-8111-111111111111'
const sample = 'math/10th_Conic_Sections_Circles_Parabolas_Intermediate.json'
const request = key => new Request('http://localhost/api/learner/instructional-lesson?' + new URLSearchParams({ learnerId, lessonKey: key }))
const deps = { requestContext: { user: { id: ownerId }, admin: {} }, repository: {
  async findOwnedLearner(learner, owner) { return learner === learnerId && owner === ownerId ? { id: learnerId } : null },
} }

test('requires authentication before reading a lesson', async () => {
  const res = await GET(request(sample), { verifyLessonAccess() { assert.fail('unexpected read') } })
  assert.equal(res.status, 401)
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
})

test('rejects the wrong owner before reading any files', async () => {
  const res = await GET(request('generated/private.json'), {
    ...deps, requestContext: { user: { id: 'not-the-owner' }, admin: {} },
    verifyLessonAccess() { assert.fail('unexpected read') },
  })
  assert.equal(res.status, 403)
})

test('reads exactly the requested bundled lesson and its canonical key', async () => {
  const res = await GET(request(sample), deps)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  const { lesson } = await res.json()
  assert.equal(lesson.lessonKey, sample)
  assert.equal(lesson.subject, 'math')
  assert.ok(lesson.title)
})

test('looks up one generated lesson in the verified owner namespace', async () => {
  const key = 'generated/fake-lesson.json'
  const reads = []
  const res = await GET(request(key), { ...deps, async verifyLessonAccess(args) {
    reads.push([args.userId, args.lessonKey, args.requireApproved])
    return { ok: true, subject: 'language arts', lesson: { title: 'Fixture' } }
  } })
  assert.equal(res.status, 200)
  assert.deepEqual(reads, [[ownerId, key, false]])
  assert.deepEqual((await res.json()).lesson, { lessonKey: key, subject: 'language arts', title: 'Fixture', isGenerated: true, file: 'fake-lesson.json' })
})

test('invalid paths and empty or missing files do not return another lesson', async () => {
  for (const key of ['math/../private.json', 'math/example/other.json', 'math/invalid']) {
    const res = await GET(request(key), { ...deps, verifyLessonAccess() { assert.fail('unexpected read') } })
    assert.equal(res.status, 400)
  }
  const missing = await GET(request('generated/no-such-fixture.json'), { ...deps, async verifyLessonAccess() { return { ok: false } } })
  assert.equal(missing.status, 404)
})

test('keeps support for a legacy general lesson stored in the verified owner folder', async () => {
  const downloaded = []
  const res = await GET(request('general/old-authored.json'), {
    ...deps,
    requestContext: { user: { id: ownerId }, admin: { storage: { from(bucket) {
      assert.equal(bucket, 'lessons')
      return { async download(key) { downloaded.push(key); return { data: new Blob(['{\"title\":\"Old authored lesson\"}']) } } }
    } } } },
    async verifyLessonAccess() { return { ok: false } },
  })
  assert.equal(res.status, 200)
  assert.deepEqual(downloaded, ['facilitator-lessons/' + ownerId + '/old-authored.json'])
  assert.equal((await res.json()).lesson.subject, 'general')
})
