// The lesson's regular music returns as soon as the work timer resumes.
export const LESSON_MUSIC_SOURCES = Object.freeze({
  sonoma: '/media/quietly-curious.mp3',
  slate: '/media/focus-flow.mp3',
  webb: '/media/almost-there.mp3',
});

export function createLessonMusicAudio(src, { muted = false, volume = 0.18, AudioCtor = globalThis.Audio } = {}) {
  // Set preload before assigning the source; a saved mute does not need a download.
  const audio = new AudioCtor();
  audio.loop = true;
  audio.preload = muted ? 'none' : 'auto';
  audio.volume = volume;
  audio.src = src;
  return audio;
}

export const PLAY_TIMER_MUSIC_SRC = '/media/Sunny%20Learning%20Groove.mp3';

export function lessonMusicTrackSrc(defaultSrc, playTimerActive = false) {
  return playTimerActive ? PLAY_TIMER_MUSIC_SRC : defaultSrc;
}

// Reuse one audio element so the two tracks cannot overlap.
export function switchLessonMusicTrack(audio, nextSrc, { muted = false, volume = 0.18 } = {}) {
  if (!audio) return;
  try { audio.pause(); } catch {}
  try {
    audio.loop = true;
    audio.preload = muted ? 'none' : 'auto';
    audio.volume = volume;
    audio.src = nextSrc;
    if (!muted) audio.load();
  } catch {
    return;
  }
  if (muted) return;
  try {
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
  } catch {}
}
