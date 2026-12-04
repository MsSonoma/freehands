const preparingReply = new Set(['awaiting-response', 'generating-facilitator-next']);
const beforeSpeech = new Set(['playing-reply-feedback', 'playing-reply-question', 'playing-intro', 'playing-feedback']);

// Explicit waits only. Warming future audio, waiting for Next, and waiting
// for the learner to answer must never stand in for teacher activity.
export function getSonomaWaitState({
  blocked = false, recording = false, playback = 'idle',
  phase = 'idle', discussionState, exerciseState, comprehensionState,
  worksheetState, testState, waitingForNext = false,
  preparingSpeech = false, checking = false, openingActionBusy = false,
  baselineGreeting = false, learnerCanAnswerOpening = false,
  preparingSession = false, restoringSession = false, teachingBusy = false,
} = {}) {
  if (blocked || recording || playback === 'playing' || playback === 'paused') return null;
  if (playback === 'buffering' || preparingSpeech || baselineGreeting) return 'audio';
  if (checking) return 'checking';
  if (openingActionBusy) return 'thinking';
  if (restoringSession || (preparingSession && !learnerCanAnswerOpening)) return 'lesson';
  if ((phase === 'discussion' && discussionState === 'loading') || (phase === 'teaching' && teachingBusy)) return 'lesson';
  if ((phase === 'discussion' && preparingReply.has(discussionState)) ||
      (phase === 'exercise' && preparingReply.has(exerciseState))) return 'thinking';
  const activeState = { discussion: discussionState, exercise: exerciseState, comprehension: comprehensionState, worksheet: worksheetState, test: testState }[phase];
  if (!waitingForNext && beforeSpeech.has(activeState)) return 'audio';
  return null;
}

export const SONOMA_WAIT_LABELS = Object.freeze({
  lesson: 'Getting your lesson ready...',
  thinking: 'Thinking...',
  checking: 'Checking your answer...',
  audio: 'Getting the audio ready...',
});
