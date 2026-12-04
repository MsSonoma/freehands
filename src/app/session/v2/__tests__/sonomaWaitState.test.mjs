import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { getSonomaWaitState } from '../sonomaWaitState.mjs';

test('reports active lesson, reply, grading, and current audio waits', () => {
  assert.equal(getSonomaWaitState({ restoringSession: true }), 'lesson');
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'loading' }), 'lesson');
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'awaiting-response' }), 'thinking');
  assert.equal(getSonomaWaitState({ phase:'exercise', exerciseState:'awaiting-response' }), 'thinking');
  assert.equal(getSonomaWaitState({ checking:true, learnerCanAnswerOpening:true }), 'checking');
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'playing-greeting', preparingSpeech:true }), 'audio');
  assert.equal(getSonomaWaitState({ playback:'buffering' }), 'audio');
});

test('does not animate while teaching, listening, paused, or waiting on a learner action', () => {
  for (const blocker of [{ blocked:true }, { recording:true }, { playback:'playing' }, { playback:'paused' }]) {
    assert.equal(getSonomaWaitState({ ...blocker, preparingSession:true, phase:'discussion', discussionState:'awaiting-response' }), null);
  }
  assert.equal(getSonomaWaitState({ learnerCanAnswerOpening:true, preparingSession:true }), null);
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'playing-greeting', waitingForNext:true }), null);
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'awaiting-next' }), null);
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'reply-unavailable' }), null);
  assert.equal(getSonomaWaitState({ phase:'discussion', discussionState:'chatting' }), null);
});

test('AudioEngine separates actual playback from a pending browser audio load', async () => {
  let clip;
  class FakeAudio {
    constructor() { clip=this; this.paused=true; }
    play() { this.paused=false; return new Promise(resolve => { this.release=resolve; }); }
    pause() { this.paused=true; this.onpause?.(); }
  }
  const source=readFileSync(new URL('../AudioEngine.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\s*$/gm,'').replace('export class AudioEngine','class AudioEngine')
    + '\nthis.AudioEngine = AudioEngine;';
  const context={ Audio:FakeAudio, Blob, URL, atob, clearTimeout, setTimeout, console };
  vm.runInNewContext(source,context);
  const engine=new context.AudioEngine();
  const states=[];
  engine.on('playbackStatus', value=>states.push(value));
  const task=engine.playAudio('AQID',['Hello.']);
  assert.equal(states.at(-1),'buffering');
  clip.onplaying(); clip.release();
  assert.equal(states.at(-1),'playing');
  await Promise.resolve();
  clip.onwaiting();
  assert.equal(states.at(-1),'buffering');
  engine.pause(); clip.onwaiting();
  assert.equal(states.at(-1),'paused');
  clip.onended(); await task;
  assert.equal(states.at(-1),'idle');
});

test('indicator ships the full ring animation with its route-local stylesheet', () => {
  const styles = readFileSync(new URL('../../components/SonomaWaitIndicator.module.css', import.meta.url), 'utf8');
  assert.match(styles, /@keyframes sonomaWaitSpin/);
  assert.match(styles, /border-top-color: #fff/);
  assert.match(styles, /border-top-color: #c7442e/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
});
