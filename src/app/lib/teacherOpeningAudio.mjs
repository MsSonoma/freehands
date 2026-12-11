export const TEACHER_RECORDED_OPENINGS = Object.freeze({
  slate: '/audio/slate-opening-v1.mp3',
  webb: '/audio/webb-opening-v1.mp3',
});

// A recorded welcome is optional audio, never an authorization or readiness
// gate. The lesson can continue on a blocked, muted, or slow browser.
export function startTeacherRecordedOpening(teacher, {
  canPlay = () => true,
  audioFactory = url => new Audio(url),
  maxMs = 9000,
  openingProbe = null,
} = {}) {
  const fallback = { cancel() {}, handoff() { return { heardGreeting: false, ready: Promise.resolve(), isPlaying: () => false }; } };
  const asset = TEACHER_RECORDED_OPENINGS[teacher];
  if (!asset || !canPlay()) return fallback;
  const probe = openingProbe?.fork();
  probe?.setKind('scripted');
  let audio, started = false, finished = false, timer, release;
  const ready = new Promise(resolve => { release = resolve; });
  const startedPlaying = () => {
    if (finished) return;
    if (!canPlay() || audio.muted) return cancel();
    started = true;
    probe?.finish('spoken');
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try {
      audio?.removeEventListener('playing', startedPlaying);
      for (const name of ['ended', 'error', 'abort', 'pause']) audio?.removeEventListener(name, cancel);
      audio?.pause();
    } catch {}
    if (!started) probe?.cancel();
    release();
  };
  try {
    audio = audioFactory(asset);
    audio.preload = 'auto';
    audio.addEventListener('playing', startedPlaying);
    for (const name of ['ended', 'error', 'abort', 'pause']) audio.addEventListener(name, cancel);
    timer = setTimeout(cancel, maxMs);
    probe?.playRequested();
    Promise.resolve(audio.play()).catch(cancel);
  } catch { cancel(); }
  return {
    cancel,
    handoff() {
      if (!started) cancel();
      return { heardGreeting: started, ready, isPlaying: () => started && !finished };
    },
  };
}

// Remove a standalone hello, not an instructional sentence or its question.
export function omitStandaloneTeacherHello(text, heardGreeting) {
  if (!heardGreeting || typeof text !== 'string') return text;
  const result = text.replace(/^\s*(?:hi|hello|hey)(?:[ ,]+(?:there|friend|everyone|again))?[!.]\s*/i, '')
    .replace(/^\s*I(?:['\u2019]m| am) (?:Mr\. Slate|Mrs\. Webb)[!.]\s*/i, '');
  return result.trim() || text;
}
