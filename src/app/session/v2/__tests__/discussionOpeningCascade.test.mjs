import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../DiscussionPhase.jsx', import.meta.url), 'utf8')
  .replace(/^import .*;\s*$/gm, '').replace('export class DiscussionPhase', 'class DiscussionPhase')
  + '\nthis.DiscussionPhase = DiscussionPhase;';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const turns = () => new Promise(resolve => setImmediate(resolve));

function harness({ baselinePrefetch = null } = {}) {
  const goals=deferred(), overview=deferred(), first=deferred(), following=deferred(), greeting=deferred();
  const messages=[], heard=[], synthesized=[];
  const callbacks=new Set();
  const ctx={ console, buildInstructionalLessonView: lesson => lesson, splitSentences: text => text.match(/[^.!?]+[.!?]/g).map(s => s.trim()),
    async fetch(url) {
      assert.equal(baselinePrefetch, null, "prepared discussion must not call either model endpoint again");
      return { ok:true, json: () => url.includes('objectives') ? goals.promise : overview.promise };
    },
    async fetchTTS(text) {
      synthesized.push(text);
      if (text === 'This is the lesson.') return first.promise;
      if (synthesized.length === 2) return following.promise;
      return 'later';
    },
  };
  vm.runInNewContext(source, ctx);
  const audio = {
    on(_event, fn) { callbacks.add(fn); }, off(_event, fn) { callbacks.delete(fn); },
    stop() { for (const fn of [...callbacks]) fn({ skipped:true }); },
    async playAudio(data, [text]) { heard.push([data,text]); if (data === 'bundled') await greeting.promise; },
  };
  const bus = { emit(name, body) { if (name === 'discussionMessage') messages.push(body.text); } };
  const phase=new ctx.DiscussionPhase({ audioEngine:audio,eventBus:bus,lessonData:{title:'Sample'},
    baselinePrefetch, openingGreetingAlreadyPlayed:Boolean(baselinePrefetch),
    scriptedGreeting:{ text:'Recorded greeting.', load:async()=> 'bundled' }, });
  return { phase, goals, overview, first, following, greeting, heard, messages, synthesized, audio };
}

test('bundled greeting plays while model work runs; the first teaching clip does not wait for the second', async () => {
  const h=harness(); const ready=h.phase.prefetch(); h.phase.start(); await turns();
  assert.deepEqual(h.heard,[['bundled','Recorded greeting.']]);
  assert.deepEqual(h.messages,[],'script must not become a durable instructional turn');
  h.overview.resolve({text:'Hello friend. This is the lesson. Here is more.'}); await turns();
  assert.deepEqual(h.synthesized.slice(0,1),['This is the lesson.']);
  assert.equal(h.synthesized.length,2,'one clip of lookahead');
  h.first.resolve('first'); h.greeting.resolve(); await turns();
  assert.equal(h.heard.length,1,'teaching still waits for the objective plan');
  h.goals.resolve({objectives:['One goal']}); await ready; await turns();
  assert.deepEqual(h.heard,[['bundled','Recorded greeting.'],['first','This is the lesson.']]);
  h.phase.nextSentence(); await turns(); assert.equal(h.heard.length,2);
  h.following.resolve('second'); await turns();
  assert.equal(h.heard[2][0],'second');
  assert.equal(h.messages[0],'This is the lesson.');
  h.phase.destroy();
});

test('stopping the bundled greeting or leaving does not leave a slideshow playing behind it', async () => {
  const h=harness(); const ready=h.phase.prefetch(); h.phase.start(); await turns();
  h.phase.destroy();
  h.overview.resolve({text:'This is the lesson.'}); h.goals.resolve({objectives:['One goal']});
  h.first.resolve('first'); h.following.resolve('second'); await ready; await turns();
  assert.equal(h.heard.length,1);
});

test('skipping the greeting audio in the same phase does not block the first prepared clip', async () => {
  const h=harness(); const ready=h.phase.prefetch(); h.phase.start(); await turns();
  h.audio.stop();
  h.overview.resolve({text:'This is the lesson. Here is more.'}); h.goals.resolve({objectives:['One goal']});
  h.first.resolve('first'); await ready; await turns();
  assert.equal(h.heard[1][0],'first'); h.following.resolve('second'); h.phase.destroy();
});

test('a completed baseline reuses the exact overview and objectives with no second AI request or greeting', async () => {
  const h=harness({ baselinePrefetch: {
    goals:Promise.resolve({objectives:['One goal']}), overview:Promise.resolve('Hello friend. This is the lesson.'), cancel() {},
  } });
  const ready=h.phase.prefetch(); h.phase.start();
  h.first.resolve('first'); await ready; await turns();
  assert.deepEqual(h.heard,[['first','This is the lesson.']]);
  assert.deepEqual(Array.from(h.phase.objectivePlan.objectives),['One goal']);
  h.following.resolve('second'); h.phase.destroy();
});
