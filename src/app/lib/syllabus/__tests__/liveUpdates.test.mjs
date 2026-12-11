import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSyllabusRevalidator, connectSyllabusSignal, syllabusForecastInputIdentity } from '../liveUpdates.mjs'

async function drain() { await new Promise(resolve => setImmediate(resolve)) }
function clock() {
  const pending = new Map()
  let id = 0
  return {
    pending,
    schedule(fn) { pending.set(++id, fn); return id },
    cancel(token) { pending.delete(token) },
    tick() { for (const [key, fn] of [...pending]) { pending.delete(key); fn() } },
  }
}

test('bursts coalesce and a change during an active read is fetched afterward', async () => {
  const timer = clock()
  const calls = []
  let finish
  const queue = createSyllabusRevalidator({ schedule: timer.schedule, cancel: timer.cancel, refresh: signal => {
    calls.push(signal)
    return calls.length === 1 ? new Promise(resolve => { finish = resolve }) : Promise.resolve()
  } })
  queue.invalidate(); queue.invalidate(); queue.invalidate()
  assert.equal(timer.pending.size, 1)
  timer.tick()
  queue.invalidate(); queue.invalidate(); timer.tick()
  assert.equal(calls.length, 1)
  finish()
  await drain()
  assert.equal(timer.pending.size, 1)
  timer.tick()
  await drain()
  assert.equal(calls.length, 2)
  queue.dispose()
  assert.equal(calls[0].aborted, true)
})

test('an open local editor defers a signal without losing it', async () => {
  const timer = clock()
  let blocked = true
  let reads = 0
  const queue = createSyllabusRevalidator({ schedule: timer.schedule, cancel: timer.cancel, isBlocked: () => blocked, refresh: async () => { reads += 1 } })
  queue.invalidate()
  assert.equal(timer.pending.size, 0)
  blocked = false
  queue.resume(); timer.tick(); await drain()
  assert.equal(reads, 1)
  queue.invalidate(); queue.dispose(); timer.tick()
  assert.equal(reads, 1)
})

test('two socket clients revalidate independently, filter other learners, and catch up on rejoin', () => {
  const learnerId = '9ca2f01e-ba10-40b6-b268-67a327ffe159'
  const channels = []
  const client = {
    channel(name) {
      const entries = []
      const ch = { name, entries, on(kind, args, fn) { entries.push({ kind, args, fn }); return this }, subscribe(fn) { this.status = fn; return this } }
      channels.push(ch)
      return ch
    },
    removeChannel(channel) { channel.removed = true },
  }
  const calls = [0, 0]
  const cleanups = calls.map((_, i) => connectSyllabusSignal({ client, learnerId, onInvalidate: () => { calls[i] += 1 } }))
  for (const ch of channels) {
    assert.equal(ch.name, 'syllabus-signal:' + learnerId)
    assert.deepEqual(ch.entries.map(e => e.args.event), ['INSERT','UPDATE'])
    assert.ok(ch.entries.every(e => e.args.filter === 'learner_id=eq.' + learnerId && e.args.table === 'syllabus_live_signals'))
    ch.status('SUBSCRIBED')
    ch.entries[1].fn({ new: { learner_id: 'other' } })
    ch.entries[0].fn({ new: { learner_id: learnerId } })
    ch.status('TIMED_OUT')
    ch.status('SUBSCRIBED')
  }
  assert.deepEqual(calls, [3,3])
  cleanups[0]()
  channels[0].entries[1].fn({ new: { learner_id: learnerId } })
  assert.equal(channels[0].removed, true)
  assert.equal(calls[0], 3)
})

test('an inactive forecast arriving does not trigger another model request', () => {
  const projection = { active_revision: { id: 'one' }, timeline_items: [], resolved_today: '2026-12-03' }
  assert.equal(syllabusForecastInputIdentity(projection), syllabusForecastInputIdentity({ ...projection, proposed_learning_forecast: { revision: 'two' } }))
  assert.notEqual(syllabusForecastInputIdentity(projection), syllabusForecastInputIdentity({ ...projection, timeline_items: [{ lesson: 'completed' }] }))
})

test('both syllabus entry points use realtime invalidation, not socket payloads as lesson state', () => {
  for (const name of ['../../../learn/LearnerHome.js','../../../facilitator/page.js']) {
    const source = readFileSync(new URL(name, import.meta.url),'utf8')
    assert.match(source,/useSyllabusLiveUpdates\(\{/)
    assert.match(source,/loadLearnerSyllabus\(\{/)
  }
})

test('learner and facilitator converge on the committed revision after an event is missed offline', async () => {
  const learnerId = '9ca2f01e-ba10-40b6-b268-67a327ffe159'
  const timer = clock()
  let committedRevision = 'one'
  function openContext() {
    let visibleRevision = 'one'
    let online = true
    let change
    let status
    const queue = createSyllabusRevalidator({
      schedule: timer.schedule, cancel: timer.cancel,
      refresh: async () => { if (online) visibleRevision = committedRevision },
    })
    const channel = {
      on(_kind, _filter, fn) { change = fn; return this },
      subscribe(fn) { status = fn; fn('SUBSCRIBED'); return this },
    }
    const close = connectSyllabusSignal({
      client: { channel: () => channel, removeChannel: () => {} },
      learnerId, onInvalidate: () => queue.invalidate(),
    })
    return {
      current: () => visibleRevision,
      change: () => { if (online) change({ new: { learner_id: learnerId } }) },
      disconnect() { online = false; status('CLOSED') },
      reconnect() { online = true; status('SUBSCRIBED') },
      close() { close(); queue.dispose() },
    }
  }
  const facilitator = openContext()
  const learner = openContext()
  timer.tick(); await drain()
  committedRevision = 'two'
  facilitator.change(); learner.change()
  timer.tick(); await drain()
  assert.equal(learner.current(), 'two')
  learner.disconnect()
  committedRevision = 'three'
  facilitator.change(); learner.change()
  timer.tick(); await drain()
  assert.equal(facilitator.current(), 'three')
  assert.equal(learner.current(), 'two')
  learner.reconnect()
  timer.tick(); await drain()
  assert.equal(learner.current(), 'three')
  learner.close(); facilitator.close()
})

test('a successful startup read after first subscribe covers just the redundant catch-up', async () => {
  const timer = clock()
  let reads = 0
  const queue = createSyllabusRevalidator({ schedule: timer.schedule, cancel: timer.cancel, refresh: async () => { reads++ } })
  assert.equal(queue.hasInitialCatchup(), false)
  queue.invalidate('initial-subscription')
  assert.equal(queue.hasInitialCatchup(), true)
  queue.coverInitialCatchup()
  timer.tick(); await drain()
  assert.equal(reads, 0)
  queue.invalidate('reconnect')
  timer.tick(); await drain()
  assert.equal(reads, 1)
  queue.dispose()
})

test('an actual change overlapping startup still refreshes even after the initial catch-up is covered', async () => {
  const timer = clock()
  let reads = 0
  const queue = createSyllabusRevalidator({ schedule: timer.schedule, cancel: timer.cancel, refresh: async () => { reads++ } })
  queue.invalidate('initial-subscription')
  queue.invalidate()
  queue.coverInitialCatchup()
  timer.tick(); await drain()
  assert.equal(reads, 1)
  queue.dispose()
})

test('a queued initial refresh rechecks its receipt after waiting for the active startup request', async () => {
  const timer = clock()
  let release, reads = 0
  const startup = new Promise(resolve => { release = resolve })
  const queue = createSyllabusRevalidator({
    schedule: timer.schedule, cancel: timer.cancel,
    refresh: async (signal, stillNeeded) => { await startup; if (!signal.aborted && stillNeeded()) reads++ },
  })
  queue.invalidate('initial-subscription')
  timer.tick()
  queue.coverInitialCatchup()
  release()
  await drain()
  assert.equal(reads, 0)
  queue.dispose()
})

test('late initial connection or failed startup does not lose the catch-up request', async () => {
  const timer = clock()
  let reads = 0
  const queue = createSyllabusRevalidator({ schedule: timer.schedule, cancel: timer.cancel, refresh: async () => { reads++ } })
  assert.equal(queue.hasInitialCatchup(), false)
  queue.invalidate('initial-subscription')
  timer.tick(); await drain()
  assert.equal(reads, 1)
  queue.dispose()
})

test('the learner fetches the full Owned catalog on demand, preserving targeted history lookup', () => {
  const source = readFileSync(new URL('../../../learn/LearnerHome.js', import.meta.url), 'utf8')
  const start = source.indexOf('// Fetch the full catalog only when someone opens Owned')
  const end = source.indexOf('// Back-fill metadata', start)
  const owned = source.slice(start, end)
  assert.ok(start > 0 && end > start)
  assert.match(owned, /listTab !== 'owned'/)
  assert.match(owned, /\/api\/facilitator\/lessons\/list/)
  assert.match(owned, /signal: controller\.signal/)
  assert.match(owned, /controller\.abort\(\)/)
  const targeted = source.slice(end, end + 5000)
  assert.match(targeted, /\/api\/lessons\/meta/)
  assert.match(targeted, /\.\.\.scheduledKeys, \.\.\.approvedOwnedKeys/)
})
