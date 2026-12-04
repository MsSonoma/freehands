/**
 * WorksheetPhase - Fill-in-blank questions with text input
 * 
 * Consumes AudioEngine for question playback.
 * Manages question progression and score tracking.
 * Zero coupling to session state or other phases.
 * 
 * Architecture:
 * - Loads fill-in-blank questions from lesson data
 * - Plays each question with TTS
 * - Prefetches N+1 question during N playback (eliminates wait times)
 * - Presents text input for answers
 * - Validates answers (case-insensitive, trimmed)
 * - Tracks score
 * - Emits worksheetComplete with results
 * 
 * Usage:
 *   const phase = new WorksheetPhase({ audioEngine, questions });
 *   phase.on('worksheetComplete', (results) => saveScore(results));
 *   await phase.start();
 */

import { fetchTTS } from './services';
import { ttsCache } from '../utils/ttsCache';
import { buildAcceptableList, judgeAnswer } from './judging';
import { deriveCorrectAnswerText, formatQuestionForSpeech } from '../utils/questionFormatting';
import { HINT_FIRST, HINT_SECOND, pickHint } from '../utils/feedbackMessages';
import { SONOMA_PAPER_WRITING_PROMPT } from './sonomaResponsePacing.mjs';

// Praise phrases for correct answers (matches V1 engagement pattern)
const PRAISE_PHRASES = [
  "Great job!",
  "That's correct!",
  "Perfect!",
  "Excellent work!",
  "You got it!",
  "Well done!",
  "Fantastic!",
  "Nice work!"
];

// Intro phrases for phase start (matches V1 pacing)
const INTRO_PHRASES = [
  "Time for the worksheet.",
  "Let's fill in some blanks.",
  "Ready for the worksheet?",
  "Let's complete these sentences."
];

export class WorksheetPhase {
  // Private state
  #audioEngine = null;
  #eventBus = null;
  #timerService = null;
  #questions = [];
  #wrongAttempts = new Map();
  #resumeState = null;
  
  #state = 'idle'; // 'idle' | 'playing-question' | 'awaiting-answer' | 'complete'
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
      throw new Error('WorksheetPhase requires audioEngine');
    }
    
    if (this.#questions.length === 0) {
      throw new Error('WorksheetPhase requires at least one question');
    }
    
    // Normalize questions to standard format
    this.#questions = this.#questions.map((q, index) => {
      if (typeof q === 'string') {
        // Simple string question
        return {
          id: `q${index}`,
          sourceType: 'fib',
          question: q,
          answer: ''
        };
      }
      
      // Structured question
      return {
        id: q.id || `q${index}`,
        sourceType: q.sourceType || q.type || q.questionType || 'fib',
        type: q.type ?? q.questionType ?? undefined,
        question: q.question || q.text || q.prompt || '',
        // Preserve all answer schema variants so buildAcceptableList/judgeAnswer
        // can behave consistently with other phases.
        expectedAny: Array.isArray(q.expectedAny) ? q.expectedAny : undefined,
        expected: q.expected ?? undefined,
        answer: q.answer ?? q.correct ?? '',
        correct: (typeof q.correct === 'number' ? q.correct : undefined),
        choices: Array.isArray(q.choices) ? q.choices : undefined,
        options: Array.isArray(q.options) ? q.options : undefined,
        hint: q.hint || ''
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
        console.error('[WorksheetPhase] Event callback error:', event, err);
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

      const inferredMode = (explicitMode === 'play' || explicitMode === 'work')
        ? explicitMode
        : (hasWorkProgress ? 'work' : 'play');

      this.#timerMode = skipPlayPortion ? 'work' : inferredMode;

      // Avoid resetting TimerService timers on refresh resume.
      if (skipPlayPortion && this.#timerService) {
        this.#timerService.transitionToWork('worksheet');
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

      if (this.#currentQuestionIndex >= this.#questions.length) {
        this.#complete();
        return;
      }

      if (this.#resumeState.awaitingWriting === true) {
        this.#showPaperWritingPrompt();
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
      await this.go();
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
      this.#timerService.startPlayTimer('worksheet');
    }

    this.#emit('stateChange', { state: 'awaiting-go', timerMode: 'play' });
  }
  
  // Public API: User clicked Go button
  async go() {
    if (this.#state !== 'awaiting-go') {
      console.warn('[WorksheetPhase] Cannot go in state:', this.#state);
      return;
    }
    
    // Transition to work mode (timer already running if skipPlayPortion)
    if (this.#timerMode === 'play' && this.#timerService) {
      this.#timerService.transitionToWork('worksheet');
    }
    this.#timerMode = 'work';
    this.#emit('stateChange', { state: 'working', timerMode: 'work' });
    
    this.#currentQuestionIndex = 0;
    this.#answers = [];
    this.#score = 0;

    // Snapshot gate: Go has been pressed (work mode) but no answers yet.
    this.#emit('requestSnapshotSave', {
      trigger: 'worksheet-go',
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
        console.error('[WorksheetPhase] Intro playback error:', err);
        finishIntro();
      });
    } catch (err) {
      console.error('[WorksheetPhase] Intro TTS failed:', err);
      finishIntro();
    }
  }
  
  // Public API: Submit answer
  async submitAnswer(answer) {
    if (this.#state !== 'awaiting-answer') {
      console.warn('[WorksheetPhase] Cannot submit answer in state:', this.#state);
      return;
    }
    
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    this.#emit('learnerTurnEnded', { phase: 'worksheet', questionIndex: this.#currentQuestionIndex, itemId: question?.id || null, turnKind: 'question', reason: 'response' });
    const acceptable = buildAcceptableList(question);
    const submissionToken = this.#learnerTurnToken;
    const isCorrect = await judgeAnswer(answer, acceptable, question);
    if (submissionToken !== this.#learnerTurnToken || question !== this.#questions[this.#currentQuestionIndex]) return;

    // Track wrong attempts so hint/reveal logic matches V1/V2 comprehension.
    const priorWrongAttempts = this.#wrongAttempts.get(question.id) || 0;
    let attempts = priorWrongAttempts;
    const attemptNumber = priorWrongAttempts + 1;
    if (!isCorrect) {
      attempts += 1;
      this.#wrongAttempts.set(question.id, attempts);
    } else {
      this.#wrongAttempts.delete(question.id);
      attempts = 0;
      this.#score++;
    }

    const correctText = deriveCorrectAnswerText(question, acceptable) || String(question.answer || '');

    // Emit attempt result, but do NOT reveal the correct answer on early misses.
    this.#emit('answerSubmitted', {
      questionIndex: this.#currentQuestionIndex,
      question,
      answer,
      isCorrect,
      attemptNumber,
      isFirstResponse: attemptNumber === 1,
      correctAnswer: isCorrect ? correctText : undefined,
      attempts,
      score: this.#score,
      totalQuestions: this.#questions.length
    });
    
    // Request granular snapshot save (V1 behavioral parity)
    this.#emit('requestSnapshotSave', {
      trigger: 'worksheet-answer',
      data: {
        nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode
      }
    });
    
    if (isCorrect) {
      // Record final answer
      this.#answers.push({
        questionId: question.id,
        question: question.question,
        userAnswer: answer,
        correctAnswer: correctText,
        isCorrect: true
      });

      // Play praise for correct answers (V1 engagement pattern)
      const praise = PRAISE_PHRASES[Math.floor(Math.random() * PRAISE_PHRASES.length)];
      try {
        this.#state = 'playing-feedback';
        this.#emit('stateChange', { state: 'playing-feedback' });
        const praiseUrl = await fetchTTS(praise);
        await this.#audioEngine.playAudio(praiseUrl, [praise]);
      } catch (error) {
        console.warn('[WorksheetPhase] Failed to play praise:', error);
      }

      // The learner writes the answer on paper before choosing the next question.
      this.#showPaperWritingPrompt();
      return;
    }

    // Incorrect: hint, hint, reveal on 3rd (spoken feedback only)
    if (attempts < 3) {
      const qKey = String(question.id || this.#currentQuestionIndex);
      const hint = attempts === 1 ? pickHint(HINT_FIRST, qKey) : pickHint(HINT_SECOND, qKey);
      try {
        const hintUrl = await fetchTTS(hint);
        if (hintUrl) {
          await this.#audioEngine.playAudio(hintUrl, [hint]);
          this.#emit('hintGiven', {
            questionIndex: this.#currentQuestionIndex,
            question,
            attemptNumber,
            hint,
            hintSource: 'worksheet-feedback'
          });
        }
      } catch (error) {
        console.warn('[WorksheetPhase] Failed to play hint:', error);
      }
      this.#emit('learnerTurnReady', {
        phase: 'worksheet',
        questionIndex: this.#currentQuestionIndex,
        itemId: question?.id || null,
        question,
        turnKind: 'retry',
      });
      this.#emit('retryRequested', {
        questionIndex: this.#currentQuestionIndex,
        question,
        attemptNumber,
        retrySource: 'worksheet-feedback'
      });
      return;
    }

    // Reveal and advance
    this.#wrongAttempts.delete(question.id);
    const reveal = correctText ? `The correct answer is ${correctText}.` : "Let's move on.";
    try {
      const revealUrl = await fetchTTS(reveal);
      if (revealUrl) {
        await this.#audioEngine.playAudio(revealUrl, [reveal]);
      }
    } catch (error) {
      console.warn('[WorksheetPhase] Failed to play reveal:', error);
    }

    // Record final answer as incorrect after 3 attempts
    this.#answers.push({
      questionId: question.id,
      question: question.question,
      userAnswer: answer,
      correctAnswer: correctText,
      isCorrect: false
    });

    this.#emit('answerRevealed', {
      questionIndex: this.#currentQuestionIndex,
      question,
      attemptNumber,
      correctAnswer: correctText
    });

    this.#showPaperWritingPrompt();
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
      this.#emit('learnerTurnEnded', { phase: 'worksheet', questionIndex: this.#currentQuestionIndex, itemId: activeQuestion?.id || null, turnKind: 'question', reason: 'skip' });
    }

    // Stop any audio first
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
      correctAnswer: question.answer,
      score: this.#score,
      totalQuestions: this.#questions.length
    });

    this.#emit('requestSnapshotSave', {
      trigger: 'worksheet-skip',
      data: {
        nextQuestionIndex: Math.min(this.#currentQuestionIndex + 1, this.#questions.length),
        score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions,
        answers: [...this.#answers],
        timerMode: this.#timerMode
      }
    });
    
    this.#showPaperWritingPrompt();
  }

  // Public API: Recover from a stuck state (e.g. TTS/API timeout).
  // Resets to awaiting-answer so the learner can re-submit without reloading.
  recover() {
    if (this.#state === 'complete' || this.#state === 'idle' || this.#state === 'awaiting-writing') return;
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    try { this.#audioEngine.stop(); } catch {}
    this.#state = 'awaiting-answer';
    this.#emit('stateChange', { state: 'awaiting-answer', timerMode: this.#timerMode });
    const question = this.#questions[this.#currentQuestionIndex];
    this.#emit('learnerTurnReady', { phase: 'worksheet', questionIndex: this.#currentQuestionIndex, itemId: question?.id || null, question, turnKind: 'recovery' });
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
    
    // V1 Test pattern: Set awaiting-answer BEFORE TTS so input appears immediately
    // User can answer while question is still being read aloud
    this.#state = 'awaiting-answer';
    this.#emit('questionReady', {
      questionIndex: this.#currentQuestionIndex,
      question: question
    });
    
    // Format question for TTS (add "True/False:" prefix for TF, letter options for MC)
    // Caption shows the question number so it matches the printed worksheet; TTS does not say it.
    const questionNumber = this.#currentQuestionIndex + 1;
    const formattedQuestion = formatQuestionForSpeech(question);
    const captionQuestion = `${questionNumber}. ${formattedQuestion}`;
    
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
    
    // The learner can answer immediately, but pacing begins only after the spoken question yields.
    this.#armLearnerTurnReady({ learnerTurnToken, question, questionIndex: this.#currentQuestionIndex, turnKind: 'question' });
    this.#audioEngine.playAudio(audioBase64 || '', [captionQuestion]).catch(err => {
      console.error('[WorksheetPhase] Question TTS playback error:', err);
      this.#cancelLearnerTurnReady();
      this.#emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex: this.#currentQuestionIndex, turnKind: 'question' });
    });
  }
  
  // Public API: Only the learner's Next button advances beyond paper writing.
  continueAfterWriting() {
    if (this.#state !== 'awaiting-writing') return false;
    const question = this.#questions[this.#currentQuestionIndex];
    this.#cancelLearnerTurnReady();
    this.#learnerTurnToken++;
    this.#emit('learnerTurnEnded', {
      phase: 'worksheet', questionIndex: this.#currentQuestionIndex,
      itemId: question?.id || null, turnKind: 'paper-writing', reason: 'response',
    });
    try { this.#audioEngine.stop(); } catch {}
    this.#currentQuestionIndex++;
    this.#emit('requestSnapshotSave', {
      trigger: 'worksheet-paper-next',
      data: {
        nextQuestionIndex: this.#currentQuestionIndex,
        awaitingWriting: false, score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions, answers: [...this.#answers],
        timerMode: this.#timerMode,
      },
    });
    this.#playCurrentQuestion();
    return true;
  }

  #showPaperWritingPrompt() {
    const questionIndex = this.#currentQuestionIndex;
    const question = this.#questions[questionIndex];
    if (!question) return;
    this.#cancelLearnerTurnReady();
    const learnerTurnToken = ++this.#learnerTurnToken;
    this.#state = 'awaiting-writing';
    this.#emit('stateChange', { state: 'awaiting-writing', timerMode: this.#timerMode });
    this.#emit('writingPrompt', { questionIndex, question, text: SONOMA_PAPER_WRITING_PROMPT });
    this.#emit('requestSnapshotSave', {
      trigger: 'worksheet-paper-writing',
      data: {
        nextQuestionIndex: questionIndex,
        awaitingWriting: true, score: this.#score,
        totalQuestions: this.#questions.length,
        questions: this.#questions, answers: [...this.#answers],
        timerMode: this.#timerMode,
      },
    });
    try { this.#audioEngine.stop(); } catch {}
    void (async () => {
      try {
        const audio = await fetchTTS(SONOMA_PAPER_WRITING_PROMPT);
        if (learnerTurnToken !== this.#learnerTurnToken || this.#state !== 'awaiting-writing') return;
        this.#armLearnerTurnReady({ learnerTurnToken, question, questionIndex, turnKind: 'paper-writing' });
        this.#audioEngine.playAudio(audio || '', [SONOMA_PAPER_WRITING_PROMPT]).catch(() => {
          this.#cancelLearnerTurnReady();
          this.#emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex, turnKind: 'paper-writing' });
        });
      } catch {
        this.#emitLearnerTurnReadyIfCurrent({ learnerTurnToken, question, questionIndex, turnKind: 'paper-writing' });
      }
    })();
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
    
    this.#emit('worksheetComplete', {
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
    const expectedState = turnKind === 'paper-writing' ? 'awaiting-writing' : 'awaiting-answer';
    if (this.#state !== expectedState || this.#currentQuestionIndex !== questionIndex) return;
    this.#emit('learnerTurnReady', { phase: 'worksheet', questionIndex, itemId: question?.id || null, question, turnKind });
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
