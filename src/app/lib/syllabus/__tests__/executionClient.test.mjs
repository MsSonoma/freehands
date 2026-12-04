import assert from 'node:assert/strict'
import test from 'node:test'

import { authorizeProtectedOccurrence, getProtectedBrowserSessionId, prepareProtectedBrowserSessionForOccurrence, startWithRefreshedExecutionProof, startProtectedInstructionalSession } from '../executionClient.js'

const LEARNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const LEGACY_OCCURRENCE = 'legacy:generated/legacy.json:2026-08-28'

test('no-active-Syllabus authorization reaches the server with an empty occurrence and requires its canonical response', async () => {
  const bodies = []
  const result = await authorizeProtectedOccurrence({
    learnerId: LEARNER,
    lessonKey: 'generated/legacy.json',
    occurrenceId: '',
  }, {
    accessToken: async () => 'token',
    fetch: async (_url, options) => {
      bodies.push(JSON.parse(options.body))
      return new Response(JSON.stringify({ ok: true, occurrenceId: LEGACY_OCCURRENCE, lessonKey: 'generated/legacy.json' }), { status: 200 })
    },
  })
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].occurrenceId, '')
  assert.equal(result.occurrenceId, LEGACY_OCCURRENCE)
})

test('authorization never accepts a successful response without a server occurrence identity', async () => {
  await assert.rejects(() => authorizeProtectedOccurrence({
    learnerId: LEARNER,
    lessonKey: 'generated/legacy.json',
  }, {
    accessToken: async () => 'token',
    fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  }), /not authorized/i)
})

test('Webb protected start uses only the occurrence returned by server authorization', async () => {
  const starts = []
  const result = await startProtectedInstructionalSession({
    learnerId: LEARNER,
    lessonKey: 'generated/legacy.json',
    occurrenceId: '',
    instructionalTeacher: 'webb',
  }, {
    authorizeProtectedOccurrence: async (scope) => {
      assert.equal(scope.instructionalTeacher, 'webb')
      return { ok: true, occurrenceId: LEGACY_OCCURRENCE, instructionalTeacher: 'webb' }
    },
    getProtectedBrowserSessionId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    startLessonSession: async (...args) => {
      starts.push(args)
      return { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
    },
  })
  assert.equal(starts.length, 1)
  assert.equal(starts[0][6], LEGACY_OCCURRENCE)
  assert.equal(starts[0][7], 'webb')
  assert.equal(result.occurrenceId, LEGACY_OCCURRENCE)
})

test('facilitator restart uses a new browser ID but refresh reuses the same attempt', () => {
  const previous = { window: globalThis.window, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage }
  const makeStorage = () => {
    const data = new Map()
    return { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, String(value)) }
  }
  const learnerId = LEARNER
  const lessonKey = 'generated/fractions.json'
  const occurrenceId = 'restart:11111111-1111-4111-8111-111111111111'
  try {
    globalThis.window = { location: { pathname: '/learn', search: '' } }
    globalThis.localStorage = makeStorage()
    globalThis.sessionStorage = makeStorage()
    globalThis.localStorage.setItem('lesson_session_id', 'old-browser-session')
    const fresh = prepareProtectedBrowserSessionForOccurrence({ learnerId, lessonKey, occurrenceId })
    assert.ok(fresh)
    assert.notEqual(fresh, 'old-browser-session')
    assert.equal(prepareProtectedBrowserSessionForOccurrence({ learnerId, lessonKey, occurrenceId }), fresh)
    globalThis.window.location = { pathname: '/session', search: `?learnerId=${learnerId}&subject=generated&lesson=fractions.json&occurrenceId=${occurrenceId}` }
    assert.equal(getProtectedBrowserSessionId(), fresh)
    const another = prepareProtectedBrowserSessionForOccurrence({ learnerId, lessonKey,
      occurrenceId: 'restart:22222222-2222-4222-8222-222222222222' })
    assert.notEqual(another, fresh)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

test('an already-started Sonoma restart keeps its original tracked browser ID', () => {
  const previous = { window: globalThis.window, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage }
  try {
    const store = () => { const data = new Map(); return { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, String(value)) } }
    globalThis.window = { location: { pathname: '/learn', search: '' } }
    globalThis.localStorage = store(); globalThis.sessionStorage = store()
    const scope = { learnerId: LEARNER, lessonKey: 'generated/fractions.json',
      occurrenceId: 'restart:33333333-3333-4333-8333-333333333333',
      resumeExisting: true, startedAt: '2026-11-02T16:48:55Z',
      existingBrowserSessionId: 'a00261cf-aad0-4706-a86d-6ab412571186' }
    const id = prepareProtectedBrowserSessionForOccurrence(scope)
    assert.equal(id, scope.existingBrowserSessionId)
    assert.equal(globalThis.localStorage.getItem(`protected_restart_started_at:${scope.learnerId}:${scope.lessonKey}:${scope.occurrenceId}`), scope.startedAt)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

test('Webb can prepare after authorization but session creation waits, including a replaced proof', async () => {
  const calls=[];
  let count=0, prepared;
  const gate=new Promise(resolve => { prepared=resolve; });
  const task=startProtectedInstructionalSession({
    learnerId: LEARNER, lessonKey:'generated/legacy.json', instructionalTeacher:'webb',
    beforeStart: async () => { calls.push('prepare'); await gate; },
  }, {
    authorizeProtectedOccurrence: async () => { calls.push('authorize'); return {occurrenceId:LEGACY_OCCURRENCE}; },
    getProtectedBrowserSessionId: () => 'browser',
    startLessonSession: async () => {
      calls.push('start');
      if (++count === 1) throw Object.assign(new Error('proof replaced'), {code:'SYLLABUS_EXECUTION_DENIED'});
      return {id:'only created session'};
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls,['authorize','prepare']);
  prepared();
  assert.equal((await task).id,'only created session');
  assert.deepEqual(calls,['authorize','prepare','start','authorize','start']);
});

test('a denied or abandoned opening cannot proceed to a protected session', async () => {
  const scope={ learnerId:LEARNER, lessonKey:'generated/legacy.json', instructionalTeacher:'webb' };
  const noStart={getProtectedBrowserSessionId:()=> 'browser', startLessonSession(){ assert.fail('start not permitted'); }};
  await assert.rejects(startProtectedInstructionalSession({ ...scope, beforeStart(){ assert.fail('authorization failed'); } }, {
    ...noStart, authorizeProtectedOccurrence:async()=>{ throw new Error('PIN denied'); },
  }),/PIN denied/);
  let waiting=true;
  await assert.rejects(startProtectedInstructionalSession({
    ...scope, beforeStart:async()=>{ waiting=false; }, stillCurrent:()=>waiting,
  },{ ...noStart, authorizeProtectedOccurrence:async()=>({occurrenceId:LEGACY_OCCURRENCE}) }),/cancelled/);
});

test('a long-open lesson can resume or restart after one stale-proof denial', async () => {
  const calls=[];
  const result=await startWithRefreshedExecutionProof({
    occurrenceId: LEGACY_OCCURRENCE,
    start: async occurrence => {
      assert.equal(occurrence, LEGACY_OCCURRENCE);
      calls.push('start');
      if (calls.length === 1) throw Object.assign(new Error('expired'), { code:'SYLLABUS_EXECUTION_DENIED' });
      return {id:'same protected attempt'};
    },
    refreshAuthorization:async()=>{ calls.push('refresh'); return {occurrenceId:LEGACY_OCCURRENCE}; },
  });
  assert.equal(result.id,'same protected attempt');
  assert.deepEqual(calls,['start','refresh','start']);
});

test('an ownership denial is not retried and a different occurrence is not silently restarted', async () => {
  const reject = code => Object.assign(new Error('denied'), {code});
  await assert.rejects(startWithRefreshedExecutionProof({
    occurrenceId:LEGACY_OCCURRENCE, start:async()=>{throw reject('FORBIDDEN');},
    refreshAuthorization:async()=>assert.fail('ownership must not be retried'),
  }), /denied/);
  let starts=0;
  await assert.rejects(startWithRefreshedExecutionProof({
    occurrenceId:LEGACY_OCCURRENCE, start: async()=>{ starts++; throw reject('SYLLABUS_EXECUTION_DENIED'); },
    refreshAuthorization:async()=>({occurrenceId:'a different scheduled lesson'}),
  }), /saved work was kept/);
  assert.equal(starts,1);
});
