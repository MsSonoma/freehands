import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createLessonMusicAudio, LESSON_MUSIC_SOURCES, lessonMusicTrackSrc, PLAY_TIMER_MUSIC_SRC, switchLessonMusicTrack } from './lessonMusic.mjs';

test('play timers choose the shared play track and work timers restore the lesson track', () => {
  for (const defaultSrc of [LESSON_MUSIC_SOURCES.sonoma, LESSON_MUSIC_SOURCES.webb]) {
    assert.equal(lessonMusicTrackSrc(defaultSrc, false), defaultSrc);
    assert.equal(lessonMusicTrackSrc(defaultSrc, true), PLAY_TIMER_MUSIC_SRC);
    assert.equal(lessonMusicTrackSrc(defaultSrc, false), defaultSrc);
  }
});

function fakeAudio() {
  const calls = [];
  const audio = {
    src: '/media/default.wav',
    loop: false,
    preload: 'none',
    volume: 0,
    pause() { calls.push('pause'); },
    load() { calls.push('load'); },
    play() { calls.push('play'); return Promise.resolve(); },
  };
  return { audio, calls };
}

test('switch pauses old track before playing new track with saved volume', () => {
  const { audio, calls } = fakeAudio();
  switchLessonMusicTrack(audio, PLAY_TIMER_MUSIC_SRC, { volume: 0.27 });
  assert.deepEqual(calls, ['pause', 'load', 'play']);
  assert.equal(audio.src, PLAY_TIMER_MUSIC_SRC);
  assert.equal(audio.volume, 0.27);
  assert.equal(audio.loop, true);
  assert.equal(audio.preload, 'auto');
});

test('muted tracks remain stopped when switching between play and work', () => {
  const { audio, calls } = fakeAudio();
  switchLessonMusicTrack(audio, '/media/default.wav', { muted: true });
  assert.deepEqual(calls, ['pause']);
  assert.equal(audio.src, '/media/default.wav');
  assert.equal(audio.preload, 'none');
});

test('autoplay rejection does not break timer music selection', async () => {
  const { audio } = fakeAudio();
  audio.play = () => Promise.reject(new Error('autoplay blocked'));
  switchLessonMusicTrack(audio, PLAY_TIMER_MUSIC_SRC);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(audio.src, PLAY_TIMER_MUSIC_SRC);
});

test('both lesson music controls follow their own timer mode', () => {
  const sonoma = fs.readFileSync(new URL('../components/SonomaBackgroundMusicControl.jsx', import.meta.url), 'utf8');
  const webb = fs.readFileSync(new URL('../webb/WebbBackgroundMusicControl.jsx', import.meta.url), 'utf8');
  const session = fs.readFileSync(new URL('../v2/SessionPageV2.jsx', import.meta.url), 'utf8');
  const webbSession = fs.readFileSync(new URL('../webb/page.jsx', import.meta.url), 'utf8');
  for (const control of [sonoma, webb]) {
    assert.match(control, /lessonMusicTrackSrc\(TRACK_SRC, playTimerActive\)/);
    assert.match(control, /switchLessonMusicTrack\(audio, trackSrc/);
  }
  assert.match(session, /SonomaBackgroundMusicControl playTimerActive=\{currentTimerMode\[getCurrentPhaseName\(\)\] === 'play'\}/);
  assert.match(webbSession, /WebbBackgroundMusicControl compact=\{keyboardCompact\} playTimerActive=\{!!activePlayBreak\}/);
});

test('default lesson tracks resolve to small loop-compatible MP3 copies', () => {
  const masters = { sonoma: 'Quietly Curious.wav', slate: 'Focus Flow.wav', webb: 'Almost There.wav' };
  for (const [teacher, src] of Object.entries(LESSON_MUSIC_SOURCES)) {
    assert.match(src, /^\/media\/[a-z-]+\.mp3$/);
    const target = fs.statSync('public' + src).size;
    const source = fs.statSync('public/media/' + masters[teacher]).size;
    assert.ok(target > 0 && target < source * 0.2, teacher);
  }
});

test('muted music sets the no-preload policy before the browser sees its source', () => {
  class AudioMock {
    constructor(...args) { assert.deepEqual(args, []); }
    set src(value) { this.preloadAtAssignment = this.preload; this.assigned = value; }
  }
  const src = LESSON_MUSIC_SOURCES.slate;
  const muted = createLessonMusicAudio(src, { muted: true, volume: 0.27, AudioCtor: AudioMock });
  assert.equal(muted.preloadAtAssignment, 'none');
  assert.equal(muted.assigned, src);
  assert.equal(muted.volume, 0.27);
  assert.equal(muted.loop, true);
  const audible = createLessonMusicAudio(src, { AudioCtor: AudioMock });
  assert.equal(audible.preloadAtAssignment, 'auto');
  assert.equal(audible.volume, 0.18);
});
