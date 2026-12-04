import test from 'node:test'
import assert from 'node:assert/strict'
import { needsSyllabusHistory, readSyllabusInStages } from '../stagedRead.mjs'

// A blocked review read cannot delay the first document render.
test('base rows reach the screen before deferred review details are requested', async () => {
  let releasePaint
  const paint = new Promise(resolve => { releasePaint = resolve })
  const trace = []
  const loading = readSyllabusInStages({
    read: async view => { trace.push(view); return { has_active_syllabus: true, resolved_today: '2026-12-03', timeline_items: [{ occurrence_id: 'actual:example' }] } },
    onBase: base => { assert.equal(base.timeline_items[0].occurrence_id, 'actual:example'); trace.push('visible') },
    onDetails: () => trace.push('reviews'),
    afterPaint: () => paint,
  })
  await Promise.resolve()
  assert.deepEqual(trace, ['base','visible'])
  releasePaint()
  await loading
  assert.deepEqual(trace, ['base','visible','current-details','reviews'])
})

test('only history navigation requests the full projection', async () => {
  const today = '2026-12-03'
  assert.equal(needsSyllabusHistory({ view: 'week', weekStart: '2026-11-30', today }), false)
  assert.equal(needsSyllabusHistory({ view: 'week', weekStart: '2026-11-23', today }), true)
  assert.equal(needsSyllabusHistory({ view: 'week', weekStart: '2026-12-07', today }), false)
  assert.equal(needsSyllabusHistory({ view: 'month', weekStart: '2026-12-07', today }), true)
  const views = []
  await readSyllabusInStages({
    read: async view => { views.push(view); return { has_active_syllabus: true, resolved_today: today } },
    onBase: () => {},
    onDetails: () => {},
    afterPaint: async () => {},
    wantsHistory: (date) => needsSyllabusHistory({ view: 'week', weekStart: '2026-11-23', today: date }),
  })
  assert.deepEqual(views, ['base','full'])
})

test('an old learner response cannot replace the visible learner or start detail hydration', async () => {
  let current = true
  const trace = []
  await readSyllabusInStages({
    read: async view => { trace.push(view); return { has_active_syllabus: true } },
    onBase: () => { current = false },
    onDetails: () => assert.fail('obsolete detail'),
    afterPaint: async () => {},
    isCurrent: () => current,
  })
  assert.deepEqual(trace, ['base'])
})
