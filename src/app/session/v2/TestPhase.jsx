/**
 * TestPhase - Graded assessment questions with review
 * 
 * Consumes AudioEngine for question playback.
 * Manages test progression, grading, and review.
 * Zero coupling to session state or other phases.
 * 
 * Architecture:
 * - Loads test questions (MC/TF/fill-in-blank)
 * - Plays each question with TTS
 * - Prefetches N+1 question during N playback (eliminates wait times)
 * - Presents appropriate UI (radio/text input)
 * - Validates answers and tracks results
 * - Calculates grade and shows review
 * - Emits testComplete with final grade
 * 
 * Usage:
 *   const phase = new TestPhase({ audioEngine, questions });
 *   phase.on('testComplete', (results) => saveGrade(results));
 *   await phase.start();
 */

import { fetchTTS } from './services';
import { ttsCache } from '../utils/ttsCache';
import { buildAcceptableList, judgeTestAnswer } from './judging';
import { summarizeSlateTestResults } from '@/app/lib/slateTestGradeReport.mjs';
import { normalizeSavedSonomaTestAnswers } from '@/app/lib/sonomaTestGradeReport.mjs';
import { SONOMA_PAPER_WRITING_PROMPT } from './sonomaResponsePacing.mjs';
import { deriveCorrectAnswerText, ensureQuestionMark, formatQuestionForSpeech, isFillInBlank, isMultipleChoice, isTrueFalse } from '../utils/questionFormatting';

// Intro phrases for phase start (matches V1 pacing)
const INTRO_PHRASES = [
  "Time for the test.",
  "Let's start the test.",
  "Ready for your test?",
  "Let's see what you learned."
];

export class TestPhase {
  // Private state
  #audioEngine = null;
  #eventBus = null;
  #timerService = null;
  #questions = [];
  
  #state = 'idle'; // 'idle' | 'playing-question' | 'awaiting-answer' | 'reviewing' | 'complete'
  #currentQuestionIndex = 0;
  #answers = []; // Array of { question, userAnswer, correctAnswer, isCorrect, type }
  #score = 0;
  #reviewIndex = 0;
  #timerMode = 'play'; // 'play' | 'work'
  
  #listeners = new Map();
  #audioEndListener = null;
  #learnerTurnAudioEndListener = null;
  #questionPlaybackToken = 0;
  #interactionInFlight = false;
  #reviewRevealsEmitted = false;
  #resumeState = null;

  
  constructor(options = {}) {
    this.#audioEngine = options.audioEngine;
    this.#eventBus = options.eventBus;
    this.#timerService = options.timerService;
    this.#questions = options.questions || [];
    this.#resumeState = options.resumeState || null;
    
    if (!this.#audioEngine) {
      throw new Error('TestPhase requires audioEngine');
    }
    
    if (this.#questions.length === 0) {
      throw new Error('TestPhase requires at least one question');
    }
    
    // Normalize questions to standard format
    this.#questions = this.#questions.map((q, index) => {
      const type = q.type || (isTrueFalse(q) ? 'tf' : (isMultipleChoice(q) ? 'mc' : (isFillInBlank(q) ? 'fib' : 'short')));

      const opts = Array.isArray(q.options) ? q.options : (Array.isArray(q.choices) ? q.choices : []);
      const correctIndex = typeof q.correct === 'number'
        ? q.correct
        : (typeof q.answer === 'number' ? q.answer : null);

      let answer = q.answer ?? q.correct ?? '';
      if (typeof answer === 'number' && Number.isFinite(answer) && opts && opts.length) {
        const anyLabel = /^\s*\(?[A-Z]\)?\s*[\.:\)\-]\s*/i;
        const raw = String(opts[answer] ?? '').trim();
        answer = raw.replace(anyLabel, '').trim();
      }

      return {
        ...q, // Preserve question provenance, objective, and assessment role for evidence.
        id: q.id || `q${index}`,
        type,
        sourceType: (type === 'fill' || type === 'fib') ? 'fib' : (q.sourceType || null),
        question: q.question || q.text || '',
        options: opts,
        answer,
        correct: correctIndex,
        hint: q.hint || '',
        expectedAny: Array.isArray(q.expectedAny) ? q.expectedAny : undefined,
        keywords: Array.isArray(q.keywords) ? q.keywords : undefined,
        minKeywords: Number.isInteger(q.minKeywords) ? q.minKeywords : undefined
      };
    });
  }
  
  // Public API: Event subscription
  on(event, callback) {
    if (!this.#listeners.has(event)) {
      this.#listeners.set(event, []);
    }
    this.#listeners.get(event).push(callback);
  }
  
  off(event, callback) {
    if (!this.#listeners.has(event)) return;
    const callbacks = this.#listeners.get(event);
    const index = callbacks.indexOf(callback);
    if (index > -1) {
      callbacks.splice(index, 1);
    }
  }
  
  #emit(event, data) {
    if (!this.#listeners.has(event)) return;
    this.#listeners.get(event).forEach(callback => {
      try {
        callback(data);
      } catch (err) {
        console.error('[TestPhase] Event callback error:', event, err);
      }
    });
  }
  
  // Public API: Expose current internal state so callers can branch after start()
  getState() { return this.#state; }

  // Public API: Start phase
  async start(options = {}) {
    const skipPlayPortion = options?.skipPlayPortion === true;
    // Resume path: restore either play gate (awaiting-go) or work Q&A/review
    // depending on the stored timerMode.
    if (this.#resumeState) {
      if (Array.isArray(this.#resumeState.questions) && this.#resumeState.questions.length) {
        this.#questions = this.#resumeState.questions;
      }

      this.#answers = normalizeSavedSonomaTestAnswers(this.#resumeState.answers);
      this.#score = summarizeSlateTestResults(this.#answers).points;
      const nextIndex = Math.min(
        Math.max(this.#resumeState.nextQuestionIndex ?? 0, 0),
        this.#questions.length
      );
      this.#currentQuestionIndex = nextIndex;

      const explicitMode = this.#resumeState.timerMode;
      const hasWorkProgress = (this.#answers && this.#answers.length > 0)
        || nextIndex > 0
        || Number(this.#resumeState.score || 0) > 0
        || (this.#resumeState.reviewIndex ?? null) !== null;

      const inferredMode = (explicitMode === 'play' || explicitMode === 'work')
        ? explicitMode
        : (hasWorkProgress ? 'work' : 'play');

      this.#timerMode = skipPlayPortion ? 'work' : inferredMode;

      // Avoid resetting TimerService timers on refresh resume.
      if (skipPlayPortion && this.#timerService) {
        this.#timerService.transitionToWork('test');
      }

      if (this.#timerMode === 'play') {
        this.#state = 'awaiting-go';
        this.#emit('stateChange', { state: 'awaiting-go', timerMode: this.#timerMode });
        return;
      }

      if (this.#resumeState.awaitingWriting === true) {
        this.#showPaperWritingPrompt();
        return;
      }

      // If questions already finished, restore review position.
      if (this.#currentQuestionIndex >= this.#questions.length) {
        this.#state = 'reviewing';
        this.#reviewIndex = Math.max(Math.min(this.#resumeState.reviewIndex ?? 0, this.#answers.length), 0);
        this.startReview({ preserveIndex: true });
        return;
      }

      this.#state = 'awaiting-answer';
      this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
      await this.#playCurrentQuestion();
      return;
    }

    // Skip intro + play timer and jump straight into work mode.
    if (skipPlayPortion) {
      this.#state = 'awaiting-go';
      this.#timerMode = 'work';
      // Work timer already started by SessionPageV2 handleBeginPhase
      this.#emit('stateChange', { state: 'awaiting-go', timerMode: 'work' });
      // Don't auto-call go() - wait for user to click Go button
      return;
    }

    // Begin gate reached: show Go + Opening Actions. Phase intro is spoken after Go.
    this.#state = 'awaiting-go';
    this.#timerMode = 'play';

    // Start play timer (exploration time)
    if (this.#timerService) {
      this.#timerService.startPlayTimer('test');
    }

    this.#emit('stateChange', { state: 'awaiting-go', timerMode: 'play' });
  }
  
  // Public API: User clicked Go button
  async go() {
    if (this.#state !== 'awaiting-go') {
      console.warn('[TestPhase] Cannot go in state:', this.#state);
      return;
    }

    // Transition to work mode (timer already running if skipPlayPortion)
    if (this.#timerMode === 'play' && this.#timerService) {
      this.#timerService.transitionToWork('test');
    }
    this.#timerMode = 'work';
    
    this.#currentQuestionIndex = 0;
    this.#answers = [];
    this.#score = 0;
    this.#reviewIndex = 0;

    // Snapshot gate: Go has been pressed (work mode) but no answers yet.
    this.#emit('requestSnapshotSave', {
      trigger: 'test-go',
      data: {
        nextQuestionIndex: 0,
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode,
        reviewIndex: this.#reviewIndex
      }
    });

    // Speak the phase intro AFTER Go and BEFORE the first question.
    // IMPORTANT: Do not await AudioEngine.playAudio() here. If the user presses
    // Skip (AudioEngine.stop), AudioEngine intentionally removes HTMLAudio/WebAudio
    // handlers, which can leave the underlying playback promise unresolved.
    // We must advance on the AudioEngine 'end' event (completed OR skipped).
    const intro = INTRO_PHRASES[Math.floor(Math.random() * INTRO_PHRASES.length)];
    this.#state = 'playing-intro';
    this.#emit('stateChange', { state: 'playing-intro', timerMode: this.#timerMode });

    const finishIntro = () => {
      if (this.#state !== 'playing-intro') return;
      this.#playCurrentQuestion();
    };

    // Stop any in-flight audio (e.g. the "play until timer runs out" line still
    // speaking) BEFORE registering the audioEndListener.  That call to stop()
    // fires 'end' synchronously with { skipped: true } right now, before our
    // listener is attached, so it cannot prematurely trigger finishIntro() and
    // advance to awaiting-answer before the intro TTS is ready.
    this.#audioEngine.stop();

    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
    }
    this.#audioEndListener = (data) => {
      if (data.completed || data.skipped) {
        finishIntro();
      }
    };
    this.#audioEngine.on('end', this.#audioEndListener);

    try {
      const introAudio = await fetchTTS(intro);
      this.#audioEngine.playAudio(introAudio || '', [intro]).catch((err) => {
        console.error('[TestPhase] Intro playback error:', err);
        finishIntro();
      });
    } catch (err) {
      console.error('[TestPhase] Intro TTS failed:', err);
      finishIntro();
    }
  }
  
  // Public API: Submit answer
  async submitAnswer(answer) {
    if (this.#state !== 'awaiting-answer') {
      console.warn('[TestPhase] Cannot submit answer in state:', this.#state);
      return;
    }

    // Prevent double-submits / submit+skip races while judging/feedback is in-flight.
    if (this.#interactionInFlight) {
      return;
    }
    this.#interactionInFlight = true;
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    this.#emit('learnerTurnEnded', { phase: 'test', questionIndex: this.#currentQuestionIndex, itemId: question?.id || null, turnKind: 'question', reason: 'response' });
    
    try {
      const acceptable = buildAcceptableList(question);
      const submissionToken = this.#questionPlaybackToken;
      const judgment = await judgeTestAnswer(answer, acceptable, question);
      if (submissionToken !== this.#questionPlaybackToken || question !== this.#questions[this.#currentQuestionIndex]) return;
      const correctText = deriveCorrectAnswerText(question, acceptable) || String(question.answer ?? '');
      const result = {
        questionId: question.id, type: question.type,
        question: question.question, options: question.options,
        userAnswer: answer, correctAnswer: correctText,
        isCorrect: judgment.status === 'correct',
        judgmentStatus: judgment.status, judgmentReason: judgment.reason,
        evaluationMode: judgment.evaluationMode,
      };
      this.#answers.push(result);
      this.#score = summarizeSlateTestResults(this.#answers).points;
      this.#emit('answerSubmitted', {
        questionIndex: this.#currentQuestionIndex, question, answer,
        isCorrect: result.isCorrect, judgmentStatus: judgment.status,
        judgmentReason: judgment.reason, evaluationMode: judgment.evaluationMode,
        attemptNumber: 1, isFirstResponse: true,
        // The evidence service keeps the reference key; the active Test UI does not reveal it.
        correctAnswer: correctText,
        score: this.#score, totalQuestions: this.#questions.length,
      });

      // The saved deck must include the just-graded response.
      this.#emit('requestSnapshotSave', {
        trigger: 'test-answer',
        data: {
          nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
          score: this.#score, totalQuestions: this.#questions.length,
          questions: this.#questions, answers: [...this.#answers],
          timerMode: this.#timerMode, reviewIndex: this.#reviewIndex,
        },
      });
      this.#showPaperWritingPrompt();
    } finally {
      this.#interactionInFlight = false;
    }
  }
  
  // Public API: Skip question (counts as incorrect)
  skip() {
    if (this.#state !== 'awaiting-answer') return;

    // Prevent skip racing with an in-flight submit.
    if (this.#interactionInFlight) {
      return;
    }
    this.#interactionInFlight = true;
    
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    this.#emit('learnerTurnEnded', { phase: 'test', questionIndex: this.#currentQuestionIndex, itemId: question?.id || null, turnKind: 'question', reason: 'skip' });

    // Stop any current question TTS so it cannot continue after skipping.
    try {
      this.#audioEngine.stop();
    } catch {}
    
    // Skipped answers count as zero credit, not a missing model judgment.
    this.#answers.push({
      questionId: question.id, type: question.type,
      question: question.question, options: question.options,
      userAnswer: null,
      correctAnswer: deriveCorrectAnswerText(question, buildAcceptableList(question)) || String(question.answer ?? ''),
      isCorrect: false, judgmentStatus: 'incorrect',
      judgmentReason: 'The question was skipped without an answer.',
      evaluationMode: 'skipped', skipped: true,
    });
    this.#score = summarizeSlateTestResults(this.#answers).points;
    this.#emit('questionSkipped', {
      questionIndex: this.#currentQuestionIndex, question,
      answer: null, isCorrect: false, judgmentStatus: 'incorrect',
      judgmentReason: 'The question was skipped without an answer.',
      evaluationMode: 'skipped', attemptNumber: 1, isFirstResponse: true,
      score: this.#score, totalQuestions: this.#questions.length,
    });

    this.#emit('requestSnapshotSave', {
      trigger: 'test-skip',
      data: {
        nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode,
        reviewIndex: this.#reviewIndex
      }
    });
    
    this.#showPaperWritingPrompt();
    this.#interactionInFlight = false;
  }

  // Public API: Recover from a stuck state (e.g. TTS/API timeout).
  // Resets to awaiting-answer so the learner can re-submit without reloading.
  recover() {
    if (this.#state === 'complete' || this.#state === 'idle' || this.#state === 'reviewing' || this.#state === 'awaiting-writing') return;
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    try { this.#audioEngine.stop(); } catch {}
    this.#interactionInFlight = false;
    this.#state = 'awaiting-answer';
    this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
    const question = this.#questions[this.#currentQuestionIndex];
    this.#emit('learnerTurnReady', { phase: 'test', questionIndex: this.#currentQuestionIndex, itemId: question?.id || null, question, turnKind: 'recovery' });
  }
  
  // Public API: Start review
  startReview({ preserveIndex = false } = {}) {
    if (this.#state !== 'reviewing' && this.#answers.length === 0) return;
    
    if (!preserveIndex) this.#reviewIndex = 0;
    this.#state = 'reviewing';
    
    this.#emit('reviewStart', {
      totalQuestions: this.#answers.length,
      score: this.#score,
      percentage: this.#calculateGrade()
    });
    
    this.#emitReviewReveals();
    this.#showReviewQuestion();
  }
  
  // Public API: Navigate review
  nextReview() {
    if (this.#state !== 'reviewing') return;
    
    this.#reviewIndex++;
    if (this.#reviewIndex >= this.#answers.length) {
      this.#complete();
    } else {
      this.#showReviewQuestion();
    }
  }
  
  previousReview() {
    if (this.#state !== 'reviewing') return;
    
    if (this.#reviewIndex > 0) {
      this.#reviewIndex--;
      this.#showReviewQuestion();
    }
  }
  
  skipReview() {
    if (this.#state !== 'reviewing') return;
    this.#complete();
  }
  
  // Getters
  /** Replace only the current unanswered question. Prior learner evidence is immutable. */
  replacePendingQuestion(expectedId, proposal, { silent = false } = {}) {
    const original = this.#questions[this.#currentQuestionIndex];
    if (this.#state !== 'awaiting-answer' || !original || !proposal?.question ||
        String(original.id || '') !== String(expectedId || '') ||
        this.#answers.some(row => Number(row.questionIndex) === this.#currentQuestionIndex)) return false;
    this.#questionPlaybackToken++;
    this.#questions = [...this.#questions];
    this.#questions[this.#currentQuestionIndex] = { ...proposal };
    try { this.#audioEngine.stop(); } catch {}
    if (!silent) this.announceCurrentQuestionReplacement();
    return true;
  }

  announceCurrentQuestionReplacement() {
    const question = this.#questions[this.#currentQuestionIndex];
    if (this.#state !== 'awaiting-answer' || !question) return false;
    this.#emit('questionStart', {
      questionIndex: this.#currentQuestionIndex, question,
      totalQuestions: this.#questions.length, facilitatorReplacement: true,
    });
    this.#emit('questionReady', { questionIndex: this.#currentQuestionIndex, question });
    this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
    return true;
  }
  get questions() { return [...this.#questions]; }
  get state() {
    return this.#state;
  }
  
  get currentQuestion() {
    if (this.#currentQuestionIndex >= this.#questions.length) return null;
    return this.#questions[this.#currentQuestionIndex];
  }
  
  get currentQuestionIndex() {
    return this.#currentQuestionIndex;
  }
  
  get totalQuestions() {
    return this.#questions.length;
  }
  
  get score() {
    return this.#score;
  }
  
  get answers() {
    return [...this.#answers];
  }

  getResults() {
    const summary = summarizeSlateTestResults(this.#answers);
    const percentage = this.#answers.length === this.#questions.length ? summary.percentage : null;
    return {
      ...summary, score: summary.points, totalQuestions: this.#questions.length,
      percentage, grade: this.#calculateLetterGrade(percentage),
      answers: this.#answers.map(item => ({ ...item })),
    };
  }

  applyFacilitatorReview(index, status, reason) {
    if (this.#state !== 'reviewing') throw new Error('Facilitator review requires a completed Test.');
    if (!Number.isInteger(index) || index < 0 || index >= this.#answers.length) throw new Error('Invalid Test item.');
    if (!['correct', 'partial', 'incorrect'].includes(status)) throw new Error('Choose a grading judgment.');
    if (!String(reason || '').trim()) throw new Error('A reason is required for a grading revision.');
    const original = this.#answers[index];
    const initial = original.initialJudgment || {
      status: original.judgmentStatus || (original.isCorrect ? 'correct' : 'incorrect'),
      reason: original.judgmentReason || null,
      evaluationMode: original.evaluationMode || null,
    };
    const review = { status, reason: String(reason).trim(), reviewedAt: new Date().toISOString() };
    this.#answers[index] = {
      ...original, initialJudgment: initial,
      reviews: [...(original.reviews || []), review],
      judgmentStatus: status, judgmentReason: review.reason,
      evaluationMode: 'facilitator_review', isCorrect: status === 'correct',
    };
    const result = this.getResults();
    this.#score = result.score;
    this.#emit('testGradeRevised', { ...result, questionIndex: index, review });
    return result;
  }
  
  get reviewIndex() {
    return this.#reviewIndex;
  }
  
  get currentReviewAnswer() {
    if (this.#reviewIndex >= this.#answers.length) return null;
    return this.#answers[this.#reviewIndex];
  }
  
  // Private: Question playback
  async #playCurrentQuestion() {
    this.#cancelLearnerTurnReady();
    const playbackToken = ++this.#questionPlaybackToken;

    if (this.#currentQuestionIndex >= this.#questions.length) {
      this.#enterReview();
      return;
    }
    
    const questionIndex = this.#currentQuestionIndex;
    const question = this.#questions[questionIndex];
    
    this.#emit('questionStart', {
      questionIndex: this.#currentQuestionIndex,
      question: question,
      totalQuestions: this.#questions.length
    });
    
    // V1 Test pattern: Set awaiting-answer BEFORE TTS so buttons appear immediately
    // User can answer while question is still being read aloud
    this.#state = 'awaiting-answer';
    this.#emit('questionReady', {
      questionIndex: this.#currentQuestionIndex,
      question: question
    });
    
    // Caption shows the question number so it matches the printed test; TTS does not say it.
    const questionNumber = this.#currentQuestionIndex + 1;
    const spokenQuestion = ensureQuestionMark(formatQuestionForSpeech(question, { layout: 'multiline' }));
    const captionQuestion = `${questionNumber}. ${spokenQuestion}`;

    // Check cache first (instant if prefetched)
    let audioBase64 = ttsCache.get(spokenQuestion);
    
    if (!audioBase64) {
      // Cache miss - fetch synchronously
      audioBase64 = await fetchTTS(spokenQuestion);
      if (audioBase64) {
        ttsCache.set(spokenQuestion, audioBase64);
      }
    }

    // If the user mashed skip/next and we advanced while TTS was loading, do not
    // play stale audio for an old question.
    if (
      playbackToken !== this.#questionPlaybackToken ||
      this.#currentQuestionIndex !== questionIndex ||
      this.#state === 'complete' ||
      this.#state === 'reviewing'
    ) {
      return;
    }
    
    // Prefetch next question in background (eliminates wait on Next click)
    const nextIndex = this.#currentQuestionIndex + 1;
    if (nextIndex < this.#questions.length) {
      const nextQ = this.#questions[nextIndex];
      const nextSpoken = ensureQuestionMark(formatQuestionForSpeech(nextQ, { layout: 'multiline' }));
      ttsCache.prefetch(nextSpoken);
    }
    
    // The input stays available immediately, but pacing begins only after the test question yields.
    this.#armLearnerTurnReady({ playbackToken, question, questionIndex, turnKind: 'question' });
    this.#audioEngine.playAudio(audioBase64 || '', [captionQuestion]).catch(err => {
      console.error('[TestPhase] Question TTS playback error:', err);
      this.#cancelLearnerTurnReady();
      this.#emitLearnerTurnReadyIfCurrent({ playbackToken, question, questionIndex, turnKind: 'question' });
    });
  }
  
  #cancelLearnerTurnReady() {
    if (this.#learnerTurnAudioEndListener) {
      try { this.#audioEngine.off('end', this.#learnerTurnAudioEndListener); } catch {}
      this.#learnerTurnAudioEndListener = null;
    }
  }

  #emitLearnerTurnReadyIfCurrent({ playbackToken, question, questionIndex, turnKind = 'question' }) {
    if (playbackToken !== this.#questionPlaybackToken) return;
    const expectedState = turnKind === 'paper-writing' ? 'awaiting-writing' : 'awaiting-answer';
    if (this.#state !== expectedState || this.#currentQuestionIndex !== questionIndex ||
        (this.#interactionInFlight && turnKind !== 'paper-writing')) return;
    this.#emit('learnerTurnReady', { phase: 'test', questionIndex, itemId: question?.id || null, question, turnKind });
  }

  #armLearnerTurnReady({ playbackToken, question, questionIndex, turnKind = 'question' }) {
    this.#cancelLearnerTurnReady();
    this.#learnerTurnAudioEndListener = (data = {}) => {
      if (!(data.completed || data.skipped || data.timeout)) return;
      this.#cancelLearnerTurnReady();
      this.#emitLearnerTurnReadyIfCurrent({ playbackToken, question, questionIndex, turnKind });
    };
    this.#audioEngine.on('end', this.#learnerTurnAudioEndListener);
  }

  // Public API: The paper-writing pause is ended only by the learner's Next button.
  continueAfterWriting() {
    if (this.#state !== 'awaiting-writing' || this.#interactionInFlight) return false;
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    this.#emit('learnerTurnEnded', {
      phase: 'test', questionIndex: this.#currentQuestionIndex,
      itemId: question?.id || null, turnKind: 'paper-writing', reason: 'response',
    });
    try { this.#audioEngine.stop(); } catch {}
    this.#currentQuestionIndex++;
    this.#emit('requestSnapshotSave', {
      trigger: 'test-paper-next',
      data: {
        nextQuestionIndex: this.#currentQuestionIndex,
        awaitingWriting: false, score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions, answers: [...this.#answers],
        timerMode: this.#timerMode, reviewIndex: this.#reviewIndex,
      },
    });
    if (this.#currentQuestionIndex >= this.#questions.length) this.#enterReview();
    else this.#playCurrentQuestion();
    return true;
  }

  #showPaperWritingPrompt() {
    const questionIndex = this.#currentQuestionIndex;
    const question = this.#questions[questionIndex];
    if (!question) return;
    this.#cancelLearnerTurnReady();
    const playbackToken = ++this.#questionPlaybackToken;
    this.#state = 'awaiting-writing';
    this.#emit('stateChange', { state: 'awaiting-writing', timerMode: this.#timerMode });
    this.#emit('writingPrompt', { questionIndex, question, text: SONOMA_PAPER_WRITING_PROMPT });
    this.#emit('requestSnapshotSave', {
      trigger: 'test-paper-writing',
      data: {
        nextQuestionIndex: questionIndex,
        awaitingWriting: true, score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions, answers: [...this.#answers],
        timerMode: this.#timerMode, reviewIndex: this.#reviewIndex,
      },
    });
    try { this.#audioEngine.stop(); } catch {}
    void (async () => {
      try {
        const audio = await fetchTTS(SONOMA_PAPER_WRITING_PROMPT);
        if (playbackToken !== this.#questionPlaybackToken || this.#state !== 'awaiting-writing') return;
        this.#armLearnerTurnReady({ playbackToken, question, questionIndex, turnKind: 'paper-writing' });
        this.#audioEngine.playAudio(audio || '', [SONOMA_PAPER_WRITING_PROMPT]).catch(() => {
          this.#cancelLearnerTurnReady();
          this.#emitLearnerTurnReadyIfCurrent({ playbackToken, question, questionIndex, turnKind: 'paper-writing' });
        });
      } catch {
        this.#emitLearnerTurnReadyIfCurrent({ playbackToken, question, questionIndex, turnKind: 'paper-writing' });
      }
    })();
  }
  
  // Private: Enter review mode
  #enterReview() {
    console.log('[TestPhase] #enterReview called');
    this.#state = 'reviewing';
    this.#reviewIndex = 0;
    
    this.#emit('testQuestionsComplete', this.getResults());
    this.#emitReviewReveals();

    console.log('[TestPhase] Calling showReviewQuestion');
    this.#showReviewQuestion();
  }
  
  // Private: Show review question
  #showReviewQuestion() {
    console.log('[TestPhase] #showReviewQuestion called, reviewIndex:', this.#reviewIndex, 'answers.length:', this.#answers.length);
    if (this.#reviewIndex >= this.#answers.length) {
      console.log('[TestPhase] Review complete, calling #complete()');
      this.#complete();
      return;
    }
    
    const answer = this.#answers[this.#reviewIndex];
    console.log('[TestPhase] Emitting reviewQuestion event for index:', this.#reviewIndex);
    
    this.#emit('reviewQuestion', {
      reviewIndex: this.#reviewIndex,
      totalReviews: this.#answers.length,
      answer: answer
    });

  }
  
  // The full review shows every reference answer at once, unlike the
  // one-question spoken Test. Log the exposure only when entering review.
  #emitReviewReveals() {
    if (this.#reviewRevealsEmitted) return;
    this.#reviewRevealsEmitted = true;
    for (let index = 0; index < this.#answers.length; index++) {
      const answer = this.#answers[index];
      if (answer?.isCorrect || !answer?.correctAnswer) continue;
      this.#emit('answerRevealed', {
        questionIndex: index,
        question: this.#questions[index],
        attemptNumber: 1,
        correctAnswer: answer.correctAnswer,
        revealSource: 'test-review',
      });
    }
  }

  // Private: Calculate grade percentage
  #calculateGrade() {
    return this.getResults().percentage;
  }
  
  // Private: Calculate letter grade
  #calculateLetterGrade(percentage) {
    if (percentage == null) return 'Pending';
    if (percentage >= 90) return 'A';
    if (percentage >= 80) return 'B';
    if (percentage >= 70) return 'C';
    if (percentage >= 60) return 'D';
    return 'F';
  }
  
  // Private: Completion
  #complete() {
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    this.#state = 'complete';
    
    // Remove audio listener
    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
      this.#audioEndListener = null;
    }
    
    this.#emit('testComplete', this.getResults());
  }
  
  // Public: Cleanup
  destroy() {
    this.#cancelLearnerTurnReady();
    this.#questionPlaybackToken++;
    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
      this.#audioEndListener = null;
    }
    
    this.#listeners.clear();
  }
}
