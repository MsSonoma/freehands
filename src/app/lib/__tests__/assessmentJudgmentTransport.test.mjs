import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  JUDGMENT_POLICIES, postSavedJudgment,
} from '../assessmentJudgmentTransport.mjs'

const valid = result => ['correct', 'partial', 'incorrect'].includes(result?.status)

test('network fault retries an identical submission; actual incorrect result is returned without retries', async () => {
  const requests = []
  const result = await postSavedJudgment({
    url: '/judge', isValid: valid, body: { answer: 'Do not alter these words.' }, retryDelayMs: 0,
    fetcher: async (_, init) => {
      requests.push(init)
      if (requests.length === 1) return { ok: false, status: 503, json: async () => ({}) }
      return { ok: true, json: async () => ({ status: 'incorrect' }) }
    },
  })
  assert.equal(result.status, 'incorrect')
  assert.equal(requests.length, 2)
  assert.equal(requests[0].body, requests[1].body)
  assert.notEqual(requests[0].signal, requests[1].signal)
})

test('deadline covers response parsing and aborts the request even if parsing never settles', async () => {
  let signal
  await assert.rejects(postSavedJudgment({
    url: '/judge', body: { answer: 'Keep this answer.' }, isValid: valid,
    attempts: 1, timeoutMs: 8, budgetMs: 15, retryDelayMs: 0,
    fetcher: async (_, init) => {
      signal = init.signal
      return { ok: true, json: () => new Promise(() => {}) }
    },
  }), /saved answer/)
  assert.equal(signal.aborted, true)
})

test('a result from a superseded submission is not applied', async () => {
  let active = true
  await assert.rejects(postSavedJudgment({
    url: '/judge', body: {}, isValid: valid, stillCurrent: () => active,
    fetcher: async () => ({ ok: true, json: async () => { active = false; return { status: 'correct' } } }),
  }), /no longer current/)
})

test('short grading budget fits the existing Sonoma whole-turn watchdog', () => {
  assert.ok(JUDGMENT_POLICIES.shortAnswer.budgetMs < 35_000)
  assert.ok(JUDGMENT_POLICIES.longAnswer.timeoutMs < JUDGMENT_POLICIES.longAnswer.budgetMs)
})

test('optional Sonoma checks cannot turn a grader failure into incorrect evidence', () => {
  const page = fs.readFileSync('src/app/session/v2/SessionPageV2.jsx', 'utf8')
  for (const name of ['Retention', 'Baseline']) {
    const start = page.indexOf('const handle'+name+'Submit')
    const finish = page.indexOf('\n  }, [', start)
    const handler = page.slice(start, finish)
    assert.ok(start > 0 && finish > start)
    assert.match(handler, /catch\s*\{[^]*?SAVED_ANSWER_RETRY_MESSAGE[^]*?return;/)
    assert.doesNotMatch(handler, /catch\s*\{\s*isCorrect = false/)
    assert.ok(handler.indexOf('Answer(response);') < handler.indexOf('await judgeAnswer('))
  }
})
