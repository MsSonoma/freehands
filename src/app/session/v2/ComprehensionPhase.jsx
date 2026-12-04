/**
 * ComprehensionPhase - Multiple comprehension questions with scoring
 * 
 * Consumes AudioEngine for question playback.
 * Manages question progression and score tracking.
 * Zero coupling to session state or other phases.
 * 
 * Architecture:
 * - Loads comprehension questions from lesson data
 * - Plays each question with TTS
 * - Prefetches N+1 question during N playback (eliminates wait times)
 * - Presents short-answer or fill-in-blank questions
 * - Validates answers and tracks score
 * - Opening actions (play timer) before work mode
 * - Emits comprehensionComplete with results
 * 
 * Usage:
 *   const phase = new ComprehensionPhase({ audioEngine, eventBus, timerService, questions });
 *   phase.on('comprehensionComplete', (results) => saveScore(results));
 *   await phase.start();
 *   await phase.go(); // After opening actions
 */

import { fetchTTS } from './services';
import { ttsCache } from '../utils/ttsCache';
import { buildAcceptableList, judgeAnswer } from './judging';
import { deriveCorrectAnswerText, formatQuestionForSpeech } from '../utils/questionFormatting';
import { HINT_FIRST, HINT_SECOND, pickHint } from '../utils/feedbackMessages';

// V1 praise phrases for correct answers
const PRAISE_PHRASES = [
  'Great job!',
  'Excellent!',
  'You got it!',
  'Nice work!',
  'Well done!',
  'Perfect!',
  'Awesome!',
  'Fantastic!'
];

// Intro phrases for phase start (V1 pacing pattern)
const INTRO_PHRASES = [
  "Now let's check your understanding.",
  "Time to see what you learned.",
  "Let's test your knowledge.",
  "Ready for a question?"
];

export class ComprehensionPhase {
  // Private state
  #audioEngine = null;
  #eventBus = null;
  #timerService = null;
  #questions = [];
  #wrongAttempts = new Map();
  #resumeState = null;
  
  #state = 'idle'; // 'idle' | 'playing-intro' | 'awaiting-go' | 'awaiting-answer' | 'playing-feedback' | 'complete'
  #currentQuestionIndex = 0;
  #answers = []; // Array of { question, userAnswer, correctAnswer, isCorrect }
  #score = 0;
  #timerMode = 'play'; // 'play' | 'work'
  
  #listeners = new Map();
  #audioEndListener = null;
  #learnerTurnAudioEndListener = null;
  #learnerTurnToken = 0;
  
  constructor(options = {}) {
    this.#audioEngine = options.audioEngine;
    this.#eventBus = options.eventBus;
    this.#timerService = options.timerService;
    this.#questions = options.questions || [];
    this.#resumeState = options.resumeState || null;
    
    if (!this.#audioEngine) {
      throw new Error('ComprehensionPhase requires audioEngine');
    }
    
    if (this.#questions.length === 0) {
      throw new Error('ComprehensionPhase requires at least one question');
    }
    
    // Normalize questions to standard format
    this.#questions = this.#questions.map((q, index) => {
      if (typeof q === 'string') {
        // Simple string question
        return {
          id: `q${index}`,
          type: 'shortanswer',
          question: q,
          options: [],
          answer: ''
        };
      }
      
      // Structured question
      const opts = Array.isArray(q.options) ? q.options : (Array.isArray(q.choices) ? q.choices : []);
      const correctIndex = typeof q.correct === 'number'
        ? q.correct
        : (typeof q.answer === 'number' ? q.answer : null);

      // Prefer answer text when present; if answer is numeric index, map to option text.
      let answer = q.answer ?? q.correct ?? '';
      if (typeof answer === 'number' && Number.isFinite(answer) && opts && opts.length) {
        const anyLabel = /^\s*\(?[A-Z]\)?\s*[\.:\)\-]\s*/i;
        const raw = String(opts[answer] ?? '').trim();
        answer = raw.replace(anyLabel, '').trim();
      }

      return {
        id: q.id || `q${index}`,
        type: q.type || 'shortanswer',
        question: q.question || q.text || '',
        options: opts,
        answer,
        correct: correctIndex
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
        console.error('[ComprehensionPhase] Event callback error:', event, err);
      }
    });
  }
  
  // Public API: Expose current internal state so callers can branch after start()
  getState() { return this.#state; }

  // Public API: Start phase
  async start(options = {}) {
    const skipPlayPortion = options?.skipPlayPortion === true;
    // Resume path: restore either play gate (awaiting-go) or work Q&A (awaiting-answer)
    // depending on the stored timerMode.
    if (this.#resumeState) {
      if (Array.isArray(this.#resumeState.questions) && this.#resumeState.questions.length) {
        this.#questions = this.#resumeState.questions;
      }

      this.#score = Number(this.#resumeState.score || 0);
      this.#answers = Array.isArray(this.#resumeState.answers) ? this.#resumeState.answers : [];
      const explicitMode = this.#resumeState.timerMode;
      const hasWorkProgress = (this.#answers && this.#answers.length > 0)
        || Number(this.#resumeState.nextQuestionIndex ?? 0) > 0
        || Number(this.#resumeState.score || 0) > 0;

      // Back-compat inference:
      // - If timerMode is present, trust it.
      // - If missing, infer work only if there is clear work progress.
      const inferredMode = (explicitMode === 'play' || explicitMode === 'work')
        ? explicitMode
        : (hasWorkProgress ? 'work' : 'play');

      this.#timerMode = skipPlayPortion ? 'work' : inferredMode;

      // Important: do not restart/reset TimerService timers on refresh resume.
      // TimerService is restored separately from snapshot timerState.
      // Only force work mode when play portion is explicitly skipped.
      if (skipPlayPortion && this.#timerService) {
        this.#timerService.transitionToWork('comprehension');
      }

      if (this.#timerMode === 'play') {
        this.#state = 'awaiting-go';
        this.#emit('stateChange', { state: 'awaiting-go', timerMode: this.#timerMode });
        return;
      }

      const nextIndex = Math.min(
        Math.max(this.#resumeState.nextQuestionIndex ?? 0, 0),
        this.#questions.length
      );

      this.#currentQuestionIndex = nextIndex;

      // If everything was already answered, mark complete.
      if (this.#currentQuestionIndex >= this.#questions.length) {
        this.#complete();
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

    // Start play timer (exploration time for opening actions)
    if (this.#timerService) {
      this.#timerService.startPlayTimer('comprehension');
    }

    this.#emit('stateChange', { state: 'awaiting-go', timerMode: 'play' });
  }
  
  // Public API: User clicked Go button
  async go() {
    if (this.#state !== 'awaiting-go') {
      console.warn('[ComprehensionPhase] Cannot go in state:', this.#state);
      return;
    }
    
    // Transition to work mode (timer already running if skipPlayPortion)
    if (this.#timerMode === 'play' && this.#timerService) {
      this.#timerService.transitionToWork('comprehension');
    }
    this.#timerMode = 'work';
    
    this.#currentQuestionIndex = 0;
    this.#answers = [];
    this.#score = 0;

    // Snapshot gate: Go has been pressed (work mode) but no answers yet.
    // Without this, resume can incorrectly land back on Opening Actions (timerMode still 'play' from init).
    this.#emit('requestSnapshotSave', {
      trigger: 'comprehension-go',
      data: {
        nextQuestionIndex: 0,
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode
      }
    });

    // Speak the phase intro AFTER Go and BEFORE the first question.
    const intro = INTRO_PHRASES[Math.floor(Math.random() * INTRO_PHRASES.length)];
    this.#state = 'playing-intro';
    this.#emit('stateChange', { state: 'playing-intro', timerMode: this.#timerMode });

    const finishIntro = () => {
      if (this.#state !== 'playing-intro') return;
      this.#playCurrentQuestion();
    };

    // Stop any in-flight audio before registering the listener so a stale
    // 'end' event (e.g. play-line still speaking) cannot trigger finishIntro
    // prematurely and advance the state before the intro TTS is ready.
    this.#audioEngine.stop();

    // Advance to the first question when the intro completes OR is skipped.
    this.#setupAudioEndListener(finishIntro);

    try {
      const introAudio = await fetchTTS(intro);
      this.#audioEngine.playAudio(introAudio || '', [intro]).catch((err) => {
        console.error('[ComprehensionPhase] Intro playback error:', err);
        finishIntro();
      });
    } catch (err) {
      console.error('[ComprehensionPhase] Intro TTS failed:', err);
      finishIntro();
    }
  }
  
  // Public API: Submit answer
  async submitAnswer(answer) {
    if (this.#state !== 'awaiting-answer') {
      console.warn('[ComprehensionPhase] Cannot submit answer in state:', this.#state);
      return;
    }
    
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    this.#emit('learnerTurnEnded', {
      phase: 'comprehension',
      questionIndex: this.#currentQuestionIndex,
      itemId: question?.id || null,
      turnKind: 'question',
      reason: 'response',
    });
    const acceptable = buildAcceptableList(question);
    const submissionToken = this.#learnerTurnToken;
    const isCorrect = await judgeAnswer(answer, acceptable, question);
    if (submissionToken !== this.#learnerTurnToken || question !== this.#questions[this.#currentQuestionIndex]) return;

    // Track wrong attempts before emitting so attempt count is accurate.
    const priorWrongAttempts = this.#wrongAttempts.get(question.id) || 0;
    let attempts = priorWrongAttempts;
    const attemptNumber = priorWrongAttempts + 1;
    if (!isCorrect) {
      attempts += 1;
      this.#wrongAttempts.set(question.id, attempts);
    } else {
      this.#wrongAttempts.delete(question.id);
      attempts = 0;
    }
    
    if (isCorrect) {
      this.#score++;
    }

    const correctText = deriveCorrectAnswerText(question, acceptable) || String(question.answer || '');
    
    // Record answer
    this.#answers.push({
      questionId: question.id,
      question: question.question,
      userAnswer: answer,
      correctAnswer: correctText,
      isCorrect: isCorrect
    });
    
    this.#emit('answerSubmitted', {
      questionIndex: this.#currentQuestionIndex,
      question,
      answer,
      isCorrect: isCorrect,
      attemptNumber,
      isFirstResponse: attemptNumber === 1,
      attempts,
      score: this.#score,
      totalQuestions: this.#questions.length,
      correctAnswer: correctText
    });
    
    // Request granular snapshot save (V1 behavioral parity)
    this.#emit('requestSnapshotSave', {
      trigger: 'comprehension-answer',
      data: {
        nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode
      }
    });
    
    // Play praise TTS if correct (V1 behavior)
    if (isCorrect) {
      this.#state = 'playing-feedback';
      const praise = PRAISE_PHRASES[Math.floor(Math.random() * PRAISE_PHRASES.length)];
      
      try {
        const praiseAudio = await fetchTTS(praise);
        await this.#audioEngine.playAudio(praiseAudio || '', [praise]);
      } catch (err) {
        console.error('[ComprehensionPhase] Praise TTS failed:', err);
      }
    }
    
    if (!isCorrect) {
      // Wrong: hint, hint, then reveal on 3rd (V1 parity).
      if (attempts < 3) {
        const qKey = String(question.id || this.#currentQuestionIndex);
        const hint = attempts === 1 ? pickHint(HINT_FIRST, qKey) : pickHint(HINT_SECOND, qKey);
        try {
          // Ensure question TTS cannot overlap feedback.
          this.#audioEngine.stop();
        } catch {}

        try {
          this.#state = 'playing-feedback';
          this.#emit('stateChange', { state: 'playing-feedback' });
          const hintUrl = await fetchTTS(hint);
          if (hintUrl) {
            await this.#audioEngine.playAudio(hintUrl, [hint]);
            this.#emit('hintGiven', {
              questionIndex: this.#currentQuestionIndex,
              question,
              attemptNumber,
              hint,
              hintSource: 'comprehension-feedback'
            });
          }
        } catch (error) {
          console.warn('[ComprehensionPhase] Failed to play hint:', error);
        }

        // Return to awaiting-answer so learner can try again.
        this.#state = 'awaiting-answer';
        this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
        this.#emit('learnerTurnReady', {
          phase: 'comprehension',
          questionIndex: this.#currentQuestionIndex,
          itemId: question?.id || null,
          question,
          turnKind: 'retry',
        });
        this.#emit('retryRequested', {
          questionIndex: this.#currentQuestionIndex,
          question,
          attemptNumber,
          retrySource: 'comprehension-feedback'
        });
        return;
      }

      // Reveal and advance
      this.#emit('answerRevealed', {
        questionIndex: this.#currentQuestionIndex,
        question,
        attemptNumber,
        correctAnswer: correctText
      });

      const reveal = correctText ? `The correct answer is ${correctText}.` : "Let's move on.";
      try {
        try { this.#audioEngine.stop(); } catch {}
        this.#state = 'playing-feedback';
        this.#emit('stateChange', { state: 'playing-feedback' });
        const revealUrl = await fetchTTS(reveal);
        if (revealUrl) {
          await this.#audioEngine.playAudio(revealUrl, [reveal]);
        }
      } catch (error) {
        console.warn('[ComprehensionPhase] Failed to play reveal:', error);
      }

      this.#advanceQuestion();
      return;
    }

    // Move to next question or complete
    this.#advanceQuestion();
  }
  
  // Public API: Skip question
  skip() {
    // Special case: skipping the post-Go intro.
    // Set state BEFORE stopping audio so the intro end listener does not double-start.
    if (this.#state === 'playing-intro') {
      this.#state = 'awaiting-answer';
      this.#timerMode = 'work';
      this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
      try { this.#audioEngine.stop(); } catch {}
      this.#playCurrentQuestion();
      return;
    }

    if (this.#state === 'awaiting-answer') {
      const activeQuestion = this.#questions[this.#currentQuestionIndex];
      this.#cancelLearnerTurnReady();
      this.#learnerTurnToken++;
      this.#emit('learnerTurnEnded', {
        phase: 'comprehension',
        questionIndex: this.#currentQuestionIndex,
        itemId: activeQuestion?.id || null,
        turnKind: 'question',
        reason: 'skip',
      });
    }

    // Stop any current audio
    try {
      this.#audioEngine.stop();
    } catch {}
    
    if (this.#state === 'awaiting-go') {
      // Treat as clicking GO button
      this.go();
      return;
    }
    
    if (this.#state !== 'awaiting-answer') return;
    
    const question = this.#questions[this.#currentQuestionIndex];
    
    // Record as skipped (incorrect)
    this.#answers.push({
      questionId: question.id,
      question: question.question,
      userAnswer: null,
      correctAnswer: question.answer,
      isCorrect: false
    });
    
    this.#emit('questionSkipped', {
      questionIndex: this.#currentQuestionIndex,
      score: this.#score,
      totalQuestions: this.#questions.length,
      correctAnswer: question.answer
    });

    this.#emit('requestSnapshotSave', {
      trigger: 'comprehension-skip',
      data: {
        nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode
      }
    });
    
    this.#advanceQuestion();
  }

  // Public API: Recover from a stuck state (e.g. TTS/API timeout).
  // Resets to awaiting-answer so the learner can re-submit without reloading.
  recover() {
    if (this.#state === 'complete' || this.#state === 'idle') return;
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    try { this.#audioEngine.stop(); } catch {}
    this.#state = 'awaiting-answer';
    this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
    const question = this.#questions[this.#currentQuestionIndex];
    this.#emit('learnerTurnReady', {
      phase: 'comprehension',
      questionIndex: this.#currentQuestionIndex,
      itemId: question?.id || null,
      question,
      turnKind: 'recovery',
    });
  }
  
  // Getters
  /** Replace only the current unanswered question. Prior learner evidence is immutable. */
  replacePendingQuestion(expectedId, proposal, { silent = false } = {}) {
    const original = this.#questions[this.#currentQuestionIndex];
    if (this.#state !== 'awaiting-answer' || !original || !proposal?.question ||
        String(original.id || '') !== String(expectedId || '') ||
        this.#answers.some(row => Number(row.questionIndex) === this.#currentQuestionIndex)) return false;
    this.#learnerTurnToken++;
    this.#cancelLearnerTurnReady();
    this.#questions = [...this.#questions];
    this.#questions[this.#currentQuestionIndex] = { ...proposal };
    this.#wrongAttempts.delete(String(original.id || this.#currentQuestionIndex));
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
  
  // Private: Question playback
  async #playCurrentQuestion() {
    this.#cancelLearnerTurnReady();
    const learnerTurnToken = ++this.#learnerTurnToken;
    if (this.#currentQuestionIndex >= this.#questions.length) {
      this.#complete();
      return;
    }
    
    const question = this.#questions[this.#currentQuestionIndex];
    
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
    
    // Format question for TTS (add "True/False:" prefix for TF, letter options for MC)
    const formattedQuestion = formatQuestionForSpeech(question);
    
    // Check cache first (instant if prefetched)
    let audioBase64 = ttsCache.get(formattedQuestion);
    
    if (!audioBase64) {
      // Cache miss - fetch synchronously
      audioBase64 = await fetchTTS(formattedQuestion);
      if (this.#questions[this.#currentQuestionIndex] !== question || this.#state !== 'awaiting-answer') return;
      if (audioBase64) {
        ttsCache.set(formattedQuestion, audioBase64);
      }
    }
    
    if (this.#questions[this.#currentQuestionIndex] !== question || this.#state !== 'awaiting-answer') return;
    // Prefetch next question in background (eliminates wait on Next click)
    const nextIndex = this.#currentQuestionIndex + 1;
    if (nextIndex < this.#questions.length) {
      const nextQuestion = formatQuestionForSpeech(this.#questions[nextIndex]);
      ttsCache.prefetch(nextQuestion);
    }
    
    // The input is available immediately, but response pacing begins only after
    // the question audio yields the floor. An early learner answer invalidates this token.
    this.#armLearnerTurnReady({ learnerTurnToken, question, questionIndex: this.#currentQuestionIndex, turnKind: 'question' });
    this.#audioEngine.playAudio(audioBase64 || '', [formattedQuestion]).catch(err => {
      console.error('[ComprehensionPhase] Question TTS playback error:', err);
      this.#cancelLearnerTurnReady();
      this.#emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex: this.#currentQuestionIndex, turnKind: 'question' });
    });
  }
  
  // Private: Question progression
  #advanceQuestion() {
    this.#currentQuestionIndex++;
    this.#playCurrentQuestion();
  }
  
  // Private: Completion
  #complete() {
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    this.#state = 'complete';
    
    // Remove audio listener
    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
      this.#audioEndListener = null;
    }
    
    this.#emit('comprehensionComplete', {
      score: this.#score,
      totalQuestions: this.#questions.length,
      percentage: Math.round((this.#score / this.#questions.length) * 100),
      answers: [...this.#answers]
    });
  }
  
  #cancelLearnerTurnReady() {
    if (this.#learnerTurnAudioEndListener) {
      try { this.#audioEngine.off('end', this.#learnerTurnAudioEndListener); } catch {}
      this.#learnerTurnAudioEndListener = null;
    }
  }

  #emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex, turnKind = 'question' }) {
    if (learnerTurnToken !== this.#learnerTurnToken) return;
    if (this.#state !== 'awaiting-answer' || this.#currentQuestionIndex !== questionIndex) return;
    this.#emit('learnerTurnReady', { phase: 'comprehension', questionIndex, itemId: question?.id || null, question, turnKind });
  }

  #armLearnerTurnReady({ learnerTurnToken, question, questionIndex, turnKind = 'question' }) {
    this.#cancelLearnerTurnReady();
    this.#learnerTurnAudioEndListener = (data = {}) => {
      if (!(data.completed || data.skipped || data.timeout)) return;
      this.#cancelLearnerTurnReady();
      this.#emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex, turnKind });
    };
    this.#audioEngine.on('end', this.#learnerTurnAudioEndListener);
  }

  // Private: Audio coordination
  #setupAudioEndListener(callback) {
    // Remove previous listener
    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
    }
    
    // Create new listener - advance on both completed and skipped
    this.#audioEndListener = (data) => {
      if (data.completed || data.skipped) {
        callback();
      }
    };
    
    this.#audioEngine.on('end', this.#audioEndListener);
  }
  
  // Public: Cleanup
  destroy() {
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    if (this.#audioEndListener) {
      this.#audioEngine.off('end', this.#audioEndListener);
      this.#audioEndListener = null;
    }
    
    this.#listeners.clear();
  }
}
