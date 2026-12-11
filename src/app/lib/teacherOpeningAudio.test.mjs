import assert from 'node:assert/strict';
import test from 'node:test';
import { omitStandaloneTeacherHello, startTeacherRecordedOpening } from './teacherOpeningAudio.mjs';

function fakeAudio({ blocked = false } = {}) {
  const media = new EventTarget();
  media.play = () => blocked ? Promise.reject(new Error('Autoplay blocked')) : Promise.resolve();
  media.pause = () => { media.pauses = (media.pauses || 0) + 1; };
  return media;
}

test('handoff waits for an already playing recording without overlapping teaching', async () => {
  const audio = fakeAudio();
  const handle = startTeacherRecordedOpening('slate', { audioFactory(url) { assert.equal(url, '/audio/slate-opening-v1.mp3'); return audio; } });
  audio.dispatchEvent(new Event('playing'));
  const { ready, heardGreeting, isPlaying } = handle.handoff();
  assert.equal(isPlaying(), true);
  let completed = false;
  ready.then(() => { completed = true; });
  await Promise.resolve();
  assert.equal(completed, false);
  assert.equal(heardGreeting, true);
  audio.dispatchEvent(new Event('ended'));
  await ready;
  assert.equal(completed, true);
  assert.equal(isPlaying(), false);
});

test('blocked, muted, or late recordings never delay a fast lesson', async () => {
  const blocked = fakeAudio({ blocked: true });
  const rejected = startTeacherRecordedOpening('webb', { audioFactory: () => blocked });
  await Promise.resolve();
  const b = rejected.handoff();
  assert.equal(b.heardGreeting, false);
  assert.equal(b.isPlaying(), false);
  await b.ready;
  assert.equal(blocked.pauses, 1);
  const pending = fakeAudio();
  const waiting = startTeacherRecordedOpening('webb', { audioFactory: () => pending });
  assert.equal(waiting.handoff().heardGreeting, false);
  pending.dispatchEvent(new Event('playing'));
  assert.equal(waiting.handoff().heardGreeting, false);
  assert.equal(pending.pauses, 1);
  const muted = startTeacherRecordedOpening('webb', { canPlay: () => false, audioFactory() { assert.fail('muted audio must not load'); } });
  assert.equal(muted.handoff().heardGreeting, false);
});

test('leaving or muting during a recording releases the handoff safely', async () => {
  const audio = fakeAudio();
  const handle = startTeacherRecordedOpening('webb', { audioFactory: () => audio });
  audio.dispatchEvent(new Event('playing'));
  const next = handle.handoff();
  handle.cancel(); handle.cancel();
  await next.ready;
  assert.equal(next.heardGreeting, true);
  assert.equal(next.isPlaying(), false);
  assert.equal(audio.pauses, 1);
});

test('only a standalone repeated greeting is stripped from the first teaching reply', () => {
  assert.equal(omitStandaloneTeacherHello('Hi! I\'m Mrs. Webb. What did you notice?', true), 'What did you notice?');
  assert.equal(omitStandaloneTeacherHello('Hi! What did you notice?', false), 'Hi! What did you notice?');
  assert.equal(omitStandaloneTeacherHello('Hi, what did you notice?', true), 'Hi, what did you notice?');
});
