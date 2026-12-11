import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveSlateRouteMode } from '../slateRouteMode.mjs'

test('existing Slate review links take precedence over the instruction flag', () => {
  const p = new URLSearchParams('reviewRunId=existing-run&purpose=instruction')
  assert.deepEqual(resolveSlateRouteMode(p), { mode: 'review', reviewRunId: 'existing-run' })
})

test('instruction passes original learner, artifact, and occurrence identifiers through', () => {
  const p = new URLSearchParams({ purpose: ' Instruction ', learnerId: 'test-only-learner', lessonKey: 'generated/sample.json', occurrenceId: 'plan:mon' })
  assert.deepEqual(resolveSlateRouteMode(p), { mode: 'instruction', learnerId: 'test-only-learner', lessonKey: 'generated/sample.json', occurrenceId: 'plan:mon' })
})

test('practice and old unqualified Slate links still open the drill', () => {
  for (const p of [null, new URLSearchParams(''), new URLSearchParams('purpose=practice&occurrenceId=legacy')]) {
    assert.deepEqual(resolveSlateRouteMode(p), { mode: 'practice' })
  }
})

test('the Slate route keeps mode-specific modules out of the initial imports', () => {
  const page = readFileSync(new URL('../page.jsx', import.meta.url), 'utf8')
  for (const name of ['SlateDrillExperience','SlateReviewExperience','SlateLiftoffExperience']) {
    assert.ok(page.includes("lazy(() => import('./" + name + "'))"))
    assert.doesNotMatch(page, new RegExp('import\\s+' + name + '\\s+from'))
  }
  assert.match(page, /<Suspense fallback=/)
})
