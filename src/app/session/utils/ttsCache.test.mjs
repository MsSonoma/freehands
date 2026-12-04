import assert from 'node:assert/strict'
import test from 'node:test'
import { TTSCache } from './ttsCache.js'

function fixture() {
  const calls = []
  const cache = new TTSCache({ fetchImpl: async (_url, options) => {
    const text = JSON.parse(options.body).text
    calls.push(text)
    return { ok: true, async json() { return { audio: 'audio:' + text } } }
  } })
  return { cache, calls }
}

test('foreground, speculative and replay requests share one synthesis for exact text', async () => {
  const { cache, calls } = fixture()
  assert.deepEqual(await Promise.all([cache.prefetch(' Word '), cache.load('Word'), cache.load('Word')]), Array(3).fill('audio:Word'))
  assert.equal(await cache.load('Word'), 'audio:Word')
  assert.equal(await cache.load('WORD'), 'audio:WORD')
  assert.deepEqual(calls, ['Word', 'WORD'])
})

test('speculation is bounded and cannot make foreground speech wait for a slot', async () => {
  const { cache, calls } = fixture()
  const tasks = [cache.prefetch('one'), cache.prefetch('two'), cache.prefetch('three'), cache.load('now')]
  assert.deepEqual(await Promise.all(tasks), ['audio:one', 'audio:two', null, 'audio:now'])
  assert.deepEqual(calls, ['one', 'two', 'now'])
})

test('failed speculation does not generate extra HTTP requests or block a foreground retry', async () => {
  let calls = 0
  const cache = new TTSCache({ fetchImpl: async () => ++calls === 1 ? { ok: false } : { ok: true, json: async () => ({ audio: 'retry' }) } })
  assert.equal(await cache.prefetch('say'), null)
  assert.equal(calls, 1)
  assert.equal(await cache.load('say'), 'retry')
})

test('cancelling speculation leaves speech that has joined it alone', async () => {
  const { cache } = fixture()
  const prefetched = cache.prefetch('word')
  const playback = cache.load('word')
  cache.cancelPrefetch('word')
  assert.equal(await prefetched, 'audio:word')
  assert.equal(await playback, 'audio:word')
})
