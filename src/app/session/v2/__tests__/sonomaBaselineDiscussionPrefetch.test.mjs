import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { prefetchSonomaDiscussionDuringBaseline } from '../sonomaBaselineDiscussionPrefetch.mjs';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve=r; }); return { promise, resolve }; };
const json = payload => ({ ok:true, json:async()=>payload });

test('cold baseline starts both read-only model calls, then primes the first lesson clip without waiting for goals', async () => {
  const requested=[], clips=[], plan=deferred(), text=deferred();
  const lesson={title:'Fractions', subject:'math', vocab:[]};
  const task=prefetchSonomaDiscussionDuringBaseline({ lesson, prefetchSpeech: async value=>clips.push(value),
    fetchImpl(url, init) { requested.push([url,JSON.parse(init.body)]); return url.includes('objectives')?plan.promise:text.promise; },
  });
  assert.deepEqual(requested,[
    ['/api/webb-objectives',{action:'generate',lesson}],
    ['/api/sonoma-discussion',{action:'overview',lesson,vocab:[]}],
  ]);
  text.resolve(json({text:'Hello friend. A fraction names part of a whole. Let us look at an example.'}));
  await task.firstAudio;
  assert.deepEqual(clips,['A fraction names part of a whole.']);
  plan.resolve(json({objectives:['Identify parts of a whole']}));
  assert.deepEqual((await task.goals).objectives,['Identify parts of a whole']);
});

test('cancelled or failed prefetch is benign and does not synthesize a clip', async () => {
  const gates=deferred(), signals=[];
  const task=prefetchSonomaDiscussionDuringBaseline({lesson:{title:'Test'},
    prefetchSpeech(){ assert.fail('abandoned audio'); },
    fetchImpl(_url, init){ signals.push(init.signal); return gates.promise; },
  });
  task.cancel();
  assert.ok(signals.every(x=>x.aborted));
  gates.resolve(json({text:'A late overview.'}));
  assert.deepEqual(await Promise.all([task.goals,task.overview]),[null,null]);
  await task.firstAudio;
});

test('only the same lesson and protected execution can adopt baseline prefetch; baseline never awaits it', () => {
  const page=readFileSync(new URL('../SessionPageV2.jsx',import.meta.url),'utf8');
  const phase=readFileSync(new URL('../DiscussionPhase.jsx',import.meta.url),'utf8');
  assert.match(page,/prefetchSonomaDiscussionDuringBaseline\(\{ lesson: instructionalLessonView/);
  assert.doesNotMatch(page,/await prefetchSonomaDiscussionDuringBaseline/);
  assert.match(page,/plannedDuringBaseline\.lesson === lessonData &&\s+plannedDuringBaseline\.executionId === trackedExecutionSessionIdRef\.current/);
  assert.match(phase,/this\.#baselinePrefetch \? await this\.#baselinePrefetch\.goals : null/);
  assert.match(phase,/this\.#baselinePrefetch \? await this\.#baselinePrefetch\.overview : null/);
});
