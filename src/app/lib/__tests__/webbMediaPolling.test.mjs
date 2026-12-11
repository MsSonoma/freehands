import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createWebbMediaPoller, needsFastWebbMediaChecks } from '../webbMediaPolling.mjs'

function makeClock() {
  let time = 0, counter = 0
  const jobs = new Map()
  return {
    now: () => time,
    schedule(fn, delay) { const id = ++counter; jobs.set(id, { fn, at: time + delay }); return id },
    cancel(id) { jobs.delete(id) },
    async to(goal) {
      for (;;) {
        const item = [...jobs].filter(([, job]) => job.at <= goal).sort((a, b) => a[1].at - b[1].at)[0]
        if (!item) break
        const [id, job] = item
        time = job.at
        jobs.delete(id)
        job.fn()
        await new Promise(resolve => setImmediate(resolve))
      }
      time = goal
    },
  }
}

test('a clean empty lesson makes one immediate request then two per minute', async () => {
  const c = makeClock()
  const at = []
  let poll
  poll = createWebbMediaPoller({ ...c, refresh: async () => { at.push(c.now()); poll.setFast(false) } })
  poll.start()
  await c.to(60000)
  assert.deepEqual(at, [0, 30000, 60000])
  poll.dispose()
})

test('playable or pending media keeps the ten-second cadence and restores it from idle', async () => {
  const c = makeClock()
  const at = []
  const poll = createWebbMediaPoller({ ...c, refresh: async () => { at.push(c.now()) } })
  poll.start()
  await c.to(20000)
  assert.deepEqual(at, [0, 10000, 20000])
  poll.setFast(false)
  await c.to(35500)
  poll.setFast(true)
  await c.to(35500)
  assert.deepEqual(at, [0, 10000, 20000, 35500])
  poll.dispose()
  for (const status of ['pending', 'approved']) assert.equal(needsFastWebbMediaChecks([{ status }]), true)
  assert.equal(needsFastWebbMediaChecks([{ status: 'rejected' }], { videoId: 'visible-video' }), true)
  assert.equal(needsFastWebbMediaChecks([{ status: 'rejected' }]), false)
})

test('focus recovery coalesces and a hung read is aborted before the next active check', async () => {
  const c = makeClock()
  const calls = []
  const poll = createWebbMediaPoller({
    ...c,
    refresh: signal => { calls.push({ at: c.now(), signal }); return new Promise(() => {}) },
  })
  poll.start()
  await c.to(250)
  poll.requestSoon(); poll.requestSoon()
  await c.to(9500)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal.aborted, true)
  await c.to(10000)
  assert.deepEqual(calls.map(x => x.at), [0, 10000])
  poll.dispose()
  await c.to(35000)
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(calls.length, 2)
})

test('resuming focus on idle media does not wait for the idle timer', async () => {
  const c = makeClock()
  const at = []
  const poll = createWebbMediaPoller({ ...c, refresh: async () => { at.push(c.now()) } })
  poll.start(); poll.setFast(false)
  await c.to(13000)
  poll.requestSoon(); poll.requestSoon()
  await c.to(13000)
  assert.deepEqual(at, [0, 13000])
  poll.dispose()
})

test('Webb applies approvals to the current run and discards late revoked article data', () => {
  const s = readFileSync(new URL('../../session/webb/page.jsx', import.meta.url), 'utf8')
  const block = s.slice(s.indexOf('// One observer handles'), s.indexOf('// One observer handles') + 5200)
  assert.match(block, /runGenerationRef\.current === mediaRun/)
  assert.match(block, /phase !== PHASE\.CHATTING/)
  assert.match(block, /videoId && !currentVideoApproved\(videoId\)[\s\S]*setVideoResource/)
  assert.match(block, /stopArticle\(\)[\s\S]*setArticleLoading\(false\)/)
  assert.match(block, /!isCurrent\(job\.controller\.signal\) \|\| articleJob !== job \|\| !articleApproved\(id\)/)
  assert.match(block, /poll\.dispose\(\)/)
  assert.doesNotMatch(s, /preloadResources\(/)
})
