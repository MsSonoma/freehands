import assert from 'node:assert/strict'
import test from 'node:test'
import { createLessonMetadataCache } from './metadataCache.mjs'

test('catalog summaries share one current read only within owner and object version', async () => {
  const cache = createLessonMetadataCache()
  const object = { id: '1', name: 'sample.json', updated_at: 'now' }
  let calls = 0
  const read = () => ({ call: ++calls })
  const a = cache('one', object, read)
  const b = cache('one', object, read)
  assert.equal(a, b)
  assert.deepEqual(await a, { call: 1 })
  assert.deepEqual(await cache('one', object, read), { call: 1 })
  assert.deepEqual(await cache('two', object, read), { call: 2 })
  assert.deepEqual(await cache('one', { ...object, updated_at: 'after' }, read), { call: 3 })
})

test('expiry, failed reads and missing versions do not freeze stale summaries', async () => {
  let now = 100
  const cache = createLessonMetadataCache({ now: () => now, ttlMs: 10 })
  const file = { name: 'sample.json', updated_at: 'now' }
  assert.equal(await cache('one', file, () => null), null)
  assert.equal(await cache('one', file, () => 'first'), 'first')
  now += 11
  assert.equal(await cache('one', file, () => 'second'), 'second')
  assert.equal(await cache('one', { name: 'sample.json' }, () => 'uncached'), 'uncached')
})
