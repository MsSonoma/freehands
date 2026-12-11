'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { takeLessonRefresh } from '@/app/session/lessonRefresh.mjs'
import { useRouter } from 'next/navigation'
import { createPortal } from 'react-dom'
import { useSonomaKeyboard } from '@/app/components/SonomaKeyboard'
import { requestFacilitatorPinException } from '@/app/lib/pinGate'
import FacilitatorOverrideModal from '@/app/components/FacilitatorOverrideModal'
import { previewFacilitatorQuestion, createFacilitatorSourceRevision } from '@/app/lib/facilitatorOverrideClient'
import { resolveFacilitatorQuestionSource, canCreateFacilitatorSourceRevision } from '@/app/lib/facilitatorOverrideProvenance.mjs'
import { normalizeFacilitatorQuestionCandidate } from '@/app/lib/facilitatorOverrideQuestion.mjs'
import {
  getProtectedBrowserSessionId,
  loadOwnedInstructionalLesson,
  startProtectedInstructionalSession,
} from '@/app/lib/syllabus/executionClient'
import { endLessonSession, heartbeatLessonSession } from '@/app/lib/sessionTracking'
import { getSupabaseClient } from '@/app/lib/supabaseClient.js'
import { updateTranscriptLiveSegment } from '@/app/lib/transcriptsClient'
import { buildSlateAssessmentPlan } from '@/app/lib/slateConclusion.mjs'
import { requestSlateConclusion } from '@/app/lib/slateConclusionClient.js'
import { recordSlateLiftoffEvidence } from '@/app/lib/slateLiftoffClient.js'
import { slateMathAnswersEquivalent } from '@/app/lib/slateAnswerEquivalence.mjs'
import { postSlateJudgmentWithRetry } from '@/app/lib/slateJudgmentRetry.mjs'
import { summarizeSlateTestResults, slateTestResultStatus } from '@/app/lib/slateTestGradeReport.mjs'
import SlateIndependentTestReport from './SlateIndependentTestReport'
import { buildSlateLiftoffTestItems, slateLiftoffPrintableTestItems } from '@/app/lib/slateLiftoffTest.mjs'
import { printAssessmentWindow } from '@/app/session/assessment/printHtml.mjs'
import { validateSlateTestAlignment } from '@/app/lib/slateTestAlignment.mjs'
import { separateLiftoffTranscriptQuestion, prepareSlateLiftoffAdvance, restoreSlateLiftoffAdvance } from '@/app/lib/slateLiftoffTranscript.mjs'
import { resolveSlateLineHelpTarget, slateLineHelpHistory } from '@/app/lib/slateLineHelp.mjs'
import { advanceSlateIntroTeaching, createSlateIntroTeaching, restoreSlateIntroTeaching } from '@/app/lib/slateIntroTeaching.mjs'
import { omitStandaloneTeacherHello, startTeacherRecordedOpening } from '@/app/lib/teacherOpeningAudio.mjs'
import TeacherOpeningPreview from '@/app/components/TeacherOpeningPreview'
import { beginLessonOpeningTelemetry } from '@/app/lib/lessonOpeningTelemetry.js'
import { playSlateSpeechUntilEnd } from '@/app/lib/slateSpeechPlayback.mjs'
import { startSlateVideoDuringSpeech, requestSlateSpeechSource } from '@/app/lib/slateMediaRecovery.mjs'
import { startSlateMusicPlayback } from '@/app/lib/slateMusicPlayback.mjs'
import { createLessonMusicAudio, LESSON_MUSIC_SOURCES } from '@/app/session/utils/lessonMusic.mjs'
import { ensurePlaybackAudioSession } from '@/app/session/utils/microphoneSession.js'
import { formatSlateMathTranscript } from '@/app/lib/slateMathTranscript.mjs'
import { slateMathWorkspaceResult, insertSlateMathResult } from '@/app/lib/slateMathDraft.mjs'
import { slateScratchSpec, slateScratchUiForQuestion } from '@/app/lib/slateMathScratch.mjs'
import { sanitizeMultiplicationScratchEntries } from '@/lib/math/multiplicationScratch.mjs'
import { SnapshotService } from '@/app/session/v2/SnapshotService.jsx'
import { MasteryEvidenceClient } from '@/app/lib/masteryEvidence/client.js'
import { analyzeAssessmentIsolation, ASSESSMENT_ISOLATION_STATUSES, ASSESSMENT_ROLES } from '@/app/lib/masteryEvidence/assessmentIsolation.js'
import { buildItemIdentity } from '@/app/lib/masteryEvidence/identity.js'
import {
  buildMasteryEligibilityContext,
  classifyMasteryOutcome,
  INDEPENDENCE_REASONS,
  INDEPENDENT_MASTERY_PROTOCOL_VERSION,
  MASTERY_CHECK_ROLES,
  qualifyMasteryOpportunity,
} from '@/app/lib/masteryEvidence/mastery.js'
import {
  applyLiftoffTurn,
  buildLiftoffSnapshotFeatureState,
  canRestoreLiftoffSnapshot,
  createLiftoffState,
  isResumableSlateLiftoffSnapshot,
  LIFTOFF_PROTOCOL_VERSION,
  liftoffReleaseReady,
  facilitatorFulfillLiftoffComponent,
  advanceLiftoffAfterFacilitator,
  normalizeLiftoffProblem,
  isLiftoffProblemFresh,
} from '@/app/lib/slateLiftoff.mjs'
import ReviewTeacherVideoStage from './ReviewTeacherVideoStage'
import WebbDictationButton from '../webb/WebbDictationButton'
import { isMicrophoneCapturing } from '../utils/microphoneSession'
import { SONOMA_RESPONSE_PACING_INTERVAL_SECONDS } from '../v2/sonomaResponsePacing.mjs'
import { slateReminderIsDue, slateWorkspaceContentChanged } from '@/app/lib/slateReminderPacing.mjs'
import CaptionPanel from '../components/CaptionPanel'
import styles from './SlateLiftoffExperience.module.css'
import VerticalMathWorkspace from '@/components/math/VerticalMathWorkspace'
import SlateManualScratch from './SlateManualScratch'
import { initialSlateManualScratch, restoreSlateManualScratch } from '@/app/lib/slateManualScratch.mjs'
import {
  buildMathActivityProblem,
  recordMathSessionHelp,
  submitMathSession,
  updateMathSessionView,
} from '@/lib/math/mathSession.mjs'
import {
  isMathConversationQuestion,
  routeMathTextInput,
} from '@/lib/math/mathTextInput.mjs'
import {
  appendSlateMathArchive,
  buildMathConversationContext,
  createOrRestoreSlateMathActivity,
  createSlateMathActivityId,
  slateMathReceiptMatches,
  shouldSendSlateMathConversation,
  slateMathHelpPendingMatches,
  slateMathPendingMatchesText,
  slateMathSessionMatchesSpec,
  slateMathSubmissionReady,
  SLATE_MATH_ARCHIVE_LIMIT,
} from '@/app/lib/slateMath.mjs'
import {
  createSlateMathTestSession,
  resolveSlateTestMath,
  restoreSlateMathTestDraft,
  slateTestMathFingerprint,
} from '@/app/lib/slateMathTest.mjs'
import {
  listVerticalMathWorkingNoteSlots,
  restoreVerticalMathWorkingNotes,
  sanitizeVerticalMathWorkingNotes,
} from '@/lib/math/verticalMathNotes.mjs'

const SLATE_MUSIC_SRC = LESSON_MUSIC_SOURCES.slate
const SLATE_MUSIC_DEFAULT_VOLUME = 0.18
const SLATE_MUSIC_VOLUME_KEY = 'mr_slate_background_music_volume'
const SLATE_MUSIC_MUTED_KEY = 'mr_slate_background_music_muted'
const SLATE_MUSIC_LONG_PRESS_MS = 550

function safeVerticalMathNoteKeys(session) {
  try {
    return listVerticalMathWorkingNoteSlots(buildMathActivityProblem(session?.spec), session?.view).map((slot) => slot.key)
  } catch {
    return []
  }
}

function clampSlateMusicVolume(value) {
  if (value === null || value === undefined || value === '') return SLATE_MUSIC_DEFAULT_VOLUME
  const number = Number(value)
  if (!Number.isFinite(number)) return SLATE_MUSIC_DEFAULT_VOLUME
  return Math.min(1, Math.max(0, number))
}

const C = {
  bg: '#0d1117',
  surface: '#161b22',
  surface2: '#1c2128',
  border: '#30363d',
  text: '#e6edf3',
  muted: '#8b949e',
  accent: '#58a6ff',
  green: '#3fb950',
  red: '#f85149',
  yellow: '#d29922',
  font: '"ui-monospace","Cascadia Code","Source Code Pro",monospace',
}

function questionType(item = {}) {
  if (Array.isArray(item.choices) && item.choices.length) return 'multiplechoice'
  if (typeof item.answer === 'boolean' || typeof item.correct === 'boolean') return 'truefalse'
  return 'shortanswer'
}

function questionText(item = {}) {
  return String(item.question || item.prompt || item.text || '').trim()
}

function expectedText(item = {}) {
  const type = questionType(item)
  if (type === 'truefalse') return String(Boolean(item.answer ?? item.correct))
  if (type === 'multiplechoice') {
    const correct = item.correct
    if (typeof correct === 'number') {
      const choice = item.choices?.[correct]
      return typeof choice === 'object' ? String(choice.text || choice.label || '') : String(choice || '')
    }
    const byLetter = item.choices?.find((choice) => String(choice?.letter || '').toUpperCase() === String(correct || '').toUpperCase())
    return byLetter ? String(byLetter.text || byLetter.label || byLetter.letter || '') : String(correct || '')
  }
  return String((Array.isArray(item.expectedAny) ? item.expectedAny[0] : '') || item.expected || item.answer || '').trim()
}

function normalizeAnswer(value) {
  return String(value || '').trim().toLowerCase().replace(/[^\w.\-\s]/g, '').replace(/\s+/g, ' ')
}

async function judgeAssessmentItem(item, answer, { stillCurrent = () => true, onRetry = () => {} } = {}) {
  const type = questionType(item)
  if (type === 'truefalse') {
    const correct = String(answer).trim().toLowerCase() === String(Boolean(item.answer ?? item.correct))
    return { status: correct ? 'correct' : 'incorrect',
      reason: correct ? 'The true/false choice is correct.' : 'The true/false choice does not match the question.' }
  }
  if (type === 'multiplechoice') {
    const raw = String(answer || '').trim()
    const correct = item.correct
    let matched = false
    if (typeof correct === 'number') {
      const index = Math.trunc(correct)
      const letterIndex = /^[A-Z]$/i.test(raw) ? raw.toUpperCase().charCodeAt(0) - 65 : null
      const choice = item.choices?.[index]
      const choiceText = typeof choice === 'object' && choice !== null
        ? String(choice.text || choice.label || '') : String(choice ?? '')
      matched = letterIndex === index || (raw !== '' && /^[0-9]+$/.test(raw) && Number(raw) === index) ||
        (Boolean(choiceText) && normalizeAnswer(raw) === normalizeAnswer(choiceText))
    } else {
      const choice = item.choices?.find(entry => String(entry?.letter || '').toUpperCase() === String(correct || '').toUpperCase())
      matched = raw.toUpperCase() === String(correct || '').toUpperCase() ||
        normalizeAnswer(raw) === normalizeAnswer(choice?.text)
    }
    return { status: matched ? 'correct' : 'incorrect',
      reason: matched ? 'The selected answer is correct.' : 'The selected answer does not match the question.' }
  }

  const learnerAnswer = String(answer || '').trim()
  if (!learnerAnswer) return { status: 'incorrect', reason: 'No answer was provided.' }
  const expectedAny = Array.isArray(item.expectedAny) ? item.expectedAny : []
  const expectedAnswer = String(expectedAny[0] || item.expected || item.answer || '').trim()
  const expectedCandidates = [expectedAnswer, ...expectedAny, item.expected, item.answer].filter(Boolean)
  const prompt = questionText(item)
  const reasoningRequired = /\b(explain|justify|defend|prove|why|reasonableness|compare|describe|check|how)\b/i.test(prompt)
  // Mechanical equivalence is suitable only for a plain numerical question;
  // it must never replace the semantic assessment of a requested explanation.
  if (!reasoningRequired && slateMathAnswersEquivalent(learnerAnswer, expectedCandidates, { question: prompt })) {
    return { status: 'correct', reason: 'The numerical value is equivalent to the expected value.' }
  }
  const body = await postSlateJudgmentWithRetry({
    url: '/api/judge-short-answer',
    body: { question: prompt, learnerAnswer, expectedAnswer, expectedAny, requiresReasoning: reasoningRequired },
    isValid: (result) => ['correct', 'partial', 'incorrect'].includes(result?.status) &&
      typeof result?.reason === 'string' && Boolean(result.reason.trim()),
    stillCurrent,
    onRetry,
  })
  return { status: body.status, reason: body.reason.trim() }
}

function uniqueQuestions(items = []) {
  const seen = new Set()
  return (Array.isArray(items) ? items : []).filter((item) => {
    const key = questionText(item)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function buildAssessmentSets(lesson = {}) {
  const explicitWorksheet = Array.isArray(lesson.worksheet)
    ? lesson.worksheet
    : (Array.isArray(lesson.worksheet?.questions) ? lesson.worksheet.questions : [])
  const worksheet = uniqueQuestions(
    explicitWorksheet.length
      ? explicitWorksheet
      : [
          ...(Array.isArray(lesson.fillintheblank) ? lesson.fillintheblank : []),
          ...(Array.isArray(lesson.multiplechoice) ? lesson.multiplechoice : []),
        ]
  )

  return { worksheet, test: buildSlateLiftoffTestItems(lesson) }
}

function reservedTestItems(lesson = {}) {
  return uniqueQuestions(Array.isArray(lesson.test)
    ? lesson.test
    : (Array.isArray(lesson.test?.questions) ? lesson.test.questions : []))
}

function buildLiftoffInstructionalPhaseSets(lesson = {}, worksheet = []) {
  return {
    discussion: [
      ...(Array.isArray(lesson.discussion) ? lesson.discussion : []),
      ...(Array.isArray(lesson.sample) ? lesson.sample : []),
    ],
    comprehension: [
      ...(Array.isArray(lesson.comprehension) ? lesson.comprehension : []),
      ...(Array.isArray(lesson.multiplechoice) ? lesson.multiplechoice : []),
      ...(Array.isArray(lesson.fillintheblank) ? lesson.fillintheblank : []),
    ],
    exercise: Array.isArray(lesson.exercise) ? lesson.exercise : [],
    worksheet,
  }
}

function slateMathRequestId(kind = 'request') {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `slate-${kind}:${random}`.slice(0, 200)
}

export default function SlateLiftoffExperience({ learnerId, lessonKey, occurrenceId }) {
  const sonomaKeyboard = useSonomaKeyboard()
  const openSlateInput = (event, onChange, layout = 'text') => sonomaKeyboard.open({ ref: { current: event.currentTarget }, onChange, layout, theme: { label: 'Mr. Slate Keyboard', background: '#1e293b', color: '#e2e8f0', accent: '#d97706' } })
  const router = useRouter()
  const manualScratchActivityId = `slate-manual:${String(occurrenceId || lessonKey || 'lesson').slice(0, 145)}`
  const [phase, setPhase] = useState('loading')
  const [resumeLessonTitle, setResumeLessonTitle] = useState('')
  const [resumeChoiceBusy, setResumeChoiceBusy] = useState(false)
  const [lesson, setLesson] = useState(null)
  const [liftoff, setLiftoff] = useState(null)
  const [slateOverrideIndex, setSlateOverrideIndex] = useState(-1)
  const [slateQuestionOverrideOpen, setSlateQuestionOverrideOpen] = useState(false)
  const [slateTestOverrideOpen, setSlateTestOverrideOpen] = useState(false)
  const [slateOverrideError, setSlateOverrideError] = useState('')
  const [slateText, setSlateText] = useState('')
  const [introTeaching, setIntroTeaching] = useState(null)
  const [introSpeechPlaying, setIntroSpeechPlaying] = useState(false)
  const [questionPending, setQuestionPending] = useState(false)
  const [pendingAdvance, setPendingAdvance] = useState(null)
  const [advanceError, setAdvanceError] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [exiting, setExiting] = useState(false)
  const [exitError, setExitError] = useState('')
  const [error, setError] = useState('')
  const [session, setSession] = useState(null)
  const [testItems, setTestItems] = useState([])
  const [assessmentIndex, setAssessmentIndex] = useState(0)
  const [assessmentAnswer, setAssessmentAnswer] = useState('')
  const [testResults, setTestResults] = useState([])
  const [testPrintBusy, setTestPrintBusy] = useState(false)
  const [testPrintError, setTestPrintError] = useState('')
  const [finalPercentage, setFinalPercentage] = useState(null)
  const [completedRecordId, setCompletedRecordId] = useState(null)
  const [completedReport, setCompletedReport] = useState(null)
  const [concludedRecord, setConcludedRecord] = useState(null)
  const [conclusionOpen, setConclusionOpen] = useState(false)
  const [conclusionNote, setConclusionNote] = useState('')
  const [conclusionError, setConclusionError] = useState('')
  const conclusionPinRef = useRef(null)
  const conclusionLockRef = useRef(false)
  const [resultReviewTarget, setResultReviewTarget] = useState(null)
  const [resultReviewKind, setResultReviewKind] = useState(null)
  const [resultReviewError, setResultReviewError] = useState('')
  const [resultReviewsUnavailable, setResultReviewsUnavailable] = useState(false)
  const [soundOn, setSoundOn] = useState(true)
  const [speechRecoveryNeeded, setSpeechRecoveryNeeded] = useState(false)
  const [musicMuted, setMusicMuted] = useState(false)
  const [musicVolume, setMusicVolume] = useState(SLATE_MUSIC_DEFAULT_VOLUME)
  const [musicVolumeOpen, setMusicVolumeOpen] = useState(false)
  const [musicPlaybackError, setMusicPlaybackError] = useState('')
  const [transcriptLines, setTranscriptLines] = useState([])
  const [lineHelpTarget, setLineHelpTarget] = useState(null)
  const [lineHelpInput, setLineHelpInput] = useState('')
  const [lineHelpBusy, setLineHelpBusy] = useState(false)
  const [lineHelpError, setLineHelpError] = useState('')
  const [mathSession, setMathSession] = useState(null)
  const [mathWorkingNotes, setMathWorkingNotes] = useState(null)
  const [mathArchive, setMathArchive] = useState([])
  const [mathPending, setMathPending] = useState(null)
  const [mathError, setMathError] = useState('')
  const [activeScratchUi, setActiveScratchUi] = useState(null)
  const [assessmentScratchUi, setAssessmentScratchUi] = useState(null)
  const [manualScratchUi, setManualScratchUi] = useState(initialSlateManualScratch)
  const [selectedMathTextLocation, setSelectedMathTextLocation] = useState('')
  const [assessmentMathSession, setAssessmentMathSession] = useState(null)
  const [assessmentMathWorkingNotes, setAssessmentMathWorkingNotes] = useState(null)
  const [assessmentMathPending, setAssessmentMathPending] = useState(null)
  const [assessmentMathTextLocation, setAssessmentMathTextLocation] = useState('')
  const [assessmentMathError, setAssessmentMathError] = useState('')
  const [judgmentRetryNotice, setJudgmentRetryNotice] = useState('')

  const answerInputRef = useRef(null)
  const reminderActivityRef = useRef(Date.now())
  const reminderTurnRef = useRef('')
  const reminderTurnStartedAtRef = useRef(Date.now())
  const reminderStageRef = useRef(0)
  const reminderLastAtRef = useRef(0)
  const reminderSubmittedRef = useRef(false)
  const audioRef = useRef(null)
  const speechReplayRef = useRef(null)
  const videoStopRef = useRef(null)
  const soundOnRef = useRef(true)
  const speechRequestRef = useRef(0)
  const reminderSpeechRequestRef = useRef(0)
  const introSpeechRef = useRef(null)
  const openingTelemetryRef = useRef(null)
  const recordedOpeningRef = useRef(null)
  const [openingPreview, setOpeningPreview] = useState("")
  const preparedOpeningSpeechRef = useRef(null)
  const introTeachingRef = useRef(null)
  const introAdvanceLockRef = useRef(false)
  const pendingAdvanceRef = useRef(null)
  const pendingAdvanceLockRef = useRef(false)
  const componentActiveRef = useRef(true)
  const videoRef = useRef(null)
  const musicAudioRef = useRef(null)
  const musicMutedRef = useRef(false)
  const musicVolumeRef = useRef(SLATE_MUSIC_DEFAULT_VOLUME)
  const musicControlRef = useRef(null)
  const musicLongPressRef = useRef(null)
  const musicSuppressClickRef = useRef(false)
  const sessionRef = useRef(null)
  const transcriptRef = useRef([])
  const transcriptBoxRef = useRef(null)
  const startedAtRef = useRef(null)
  const browserSessionIdRef = useRef(null)
  const snapshotServiceRef = useRef(null)
  const masteryEvidenceClientRef = useRef(null)
  const masteryEligibilityRef = useRef(null)
  const assessmentIsolationRef = useRef(null)
  const canonicalReservedTestRef = useRef([])
  const testItemsRef = useRef([])
  const rebuildLegacyTestRef = useRef(false)
  const initializedRef = useRef(false)
  const resumeChoiceRef = useRef(null)
  const mathSessionRef = useRef(null)
  const mathWorkingNotesRef = useRef(null)
  const mathArchiveRef = useRef([])
  const mathPendingRef = useRef(null)
  const mathActivityKeyRef = useRef('')
  const activeScratchUiRef = useRef(null)
  const assessmentScratchUiRef = useRef(null)
  const manualScratchUiRef = useRef(initialSlateManualScratch())
  const submitLockRef = useRef(false)
  const assessmentSubmitLockRef = useRef(false)
  const assessmentMathSessionRef = useRef(null)
  const assessmentMathWorkingNotesRef = useRef(null)
  const assessmentMathPendingRef = useRef(null)
  const assessmentMathTextRef = useRef('')
  const assessmentMathTextLocationRef = useRef('')
  const assessmentMathKeyRef = useRef('')
  const assessmentMathFingerprintRef = useRef('')
  const assessmentIndexRef = useRef(0)
  const finishOwnershipRef = useRef(null)
  const completionSettledRef = useRef(false)
  const resultMarkerKey = `slate-results-open:${learnerId}:${lessonKey}:${occurrenceId}`
  const snapshotTimerRef = useRef(null)
  const persistRef = useRef(null)
  const liftoffRef = useRef(null)

  const appendTranscript = useCallback((role, text, meta = {}) => {
    const value = String(text || '').trim()
    if (!value) return
    const next = [...transcriptRef.current, { ...meta, role, text: value }]
    transcriptRef.current = next
    setTranscriptLines(next)
  }, [])

  const appendTestQuestion = useCallback((item, index) => {
    const text = questionText(item)
    if (!text) return
    // On resume, the active question may already be the last transcript line.
    // Only suppress that exact duplicate, not a question from a restarted test.
    const last = transcriptRef.current.at(-1)
    if (last?.role === 'assistant' && last?.text === text) return
    appendTranscript('assistant', text, { kind: 'test_question', testIndex: index })
  }, [appendTranscript])

  liftoffRef.current = liftoff

  const stopVideo = useCallback(() => {
    const stop = videoStopRef.current
    videoStopRef.current = null
    stop?.()
  }, [])

  const queueSpeechReplay = useCallback((text, src, requestId) => {
    if (!componentActiveRef.current || requestId !== speechRequestRef.current) return
    speechReplayRef.current = { text, src }
    setSpeechRecoveryNeeded(true)
  }, [])

  const speak = useCallback(async (text, { reminder = false, openingProbe = null, preparedSpeech = null } = {}) => {
    if (!soundOnRef.current || !text || !audioRef.current) {
      openingProbe?.finish('no_audio')
      return 'unavailable'
    }
    const requestId = ++speechRequestRef.current
    reminderSpeechRequestRef.current = reminder ? requestId : 0
    stopVideo()
    try { audioRef.current.pause() } catch {}
    if (!reminder) {
      speechReplayRef.current = null
      setSpeechRecoveryNeeded(false)
    }
    try {
      const requestSpeech = () => requestSlateSpeechSource('/api/slate-tts', text)
      const src = await (preparedSpeech || (openingProbe ? openingProbe.span('synthesisMs', requestSpeech) : requestSpeech()))
      if (!src) throw new Error('tts_unavailable')
      if (!soundOnRef.current || requestId !== speechRequestRef.current) return 'unavailable'
      const audio = audioRef.current
      if (!audio) {
        if (!reminder) queueSpeechReplay(text, null, requestId)
        return 'unavailable'
      }
      audio.src = src
      audio.muted = false
      videoStopRef.current = startSlateVideoDuringSpeech(videoRef.current)
      if (!soundOnRef.current || requestId !== speechRequestRef.current) return 'unavailable'
      openingProbe?.playRequested()
      const result = await playSlateSpeechUntilEnd(audio, { onStarted: () => openingProbe?.finish('spoken') })
      if (!reminder && ['error', 'unavailable', 'stalled'].includes(result)) {
        queueSpeechReplay(text, result === 'error' ? null : src, requestId)
      }
      return result
    } catch {
      if (!reminder) queueSpeechReplay(text, null, requestId)
      return 'unavailable'
    } finally {
      openingProbe?.finish('no_audio')
      if (requestId === speechRequestRef.current) stopVideo()
      if (reminderSpeechRequestRef.current === requestId) reminderSpeechRequestRef.current = 0
    }
  }, [queueSpeechReplay, stopVideo])

  // The cached clip is played directly inside this click, before a new async
  // fetch can lose Safari's user gesture. Lesson and question state stay put.
  const retrySpeech = useCallback(() => {
    const retry = speechReplayRef.current
    if (!retry || !soundOnRef.current) return
    if (!retry.src) {
      void speak(retry.text)
      return
    }
    const audio = audioRef.current
    if (!audio) return
    const requestId = ++speechRequestRef.current
    reminderSpeechRequestRef.current = 0
    stopVideo()
    try { audio.pause() } catch {}
    audio.src = retry.src
    audio.muted = false
    try { audio.currentTime = 0 } catch {}
    setSpeechRecoveryNeeded(false)
    videoStopRef.current = startSlateVideoDuringSpeech(videoRef.current)
    void playSlateSpeechUntilEnd(audio).then((result) => {
      if (!componentActiveRef.current || requestId !== speechRequestRef.current) return
      stopVideo()
      if (['error', 'unavailable', 'stalled'].includes(result)) {
        queueSpeechReplay(retry.text, result === 'error' ? null : retry.src, requestId)
      } else {
        speechReplayRef.current = null
      }
    })
  }, [queueSpeechReplay, speak, stopVideo])

  const stopReminderSpeech = useCallback(() => {
    if (!reminderSpeechRequestRef.current ||
        reminderSpeechRequestRef.current !== speechRequestRef.current) return
    // Invalidates any still-fetching TTS, then stops already-playing reminder audio.
    speechRequestRef.current += 1
    reminderSpeechRequestRef.current = 0
    audioRef.current?.pause()
    stopVideo()
  }, [stopVideo])

  // Remind only while an unanswered question is actually waiting for the learner.
  // Editing earns a brief grace period, with a hard extension cap per question.
  useEffect(() => {
    const activeQuestion = phase === 'active' && !introTeaching && !pendingAdvance && !questionPending &&
      !busy && !lineHelpTarget && !submitLockRef.current
    if (!activeQuestion) {
      reminderTurnRef.current = ''
      reminderStageRef.current = 0
      return
    }
    const key = String(liftoff?.turnNumber ?? liftoff?.currentAction?.id ?? slateText)
    if (key !== reminderTurnRef.current) {
      const now = Date.now()
      reminderTurnRef.current = key
      reminderTurnStartedAtRef.current = now
      reminderStageRef.current = 0
      reminderLastAtRef.current = now
      reminderActivityRef.current = now
      reminderSubmittedRef.current = false
    }
    const timer = window.setInterval(() => {
      if (!reminderTurnRef.current) return
      const now = Date.now()
      if (!slateReminderIsDue({
        nowMs: now,
        turnStartedAtMs: reminderTurnStartedAtRef.current,
        lastReminderAtMs: reminderLastAtRef.current,
        lastActivityAtMs: reminderActivityRef.current,
        stage: reminderStageRef.current,
        intervalMs: SONOMA_RESPONSE_PACING_INTERVAL_SECONDS * 1000,
        submitted: submitLockRef.current || reminderSubmittedRef.current,
        microphoneCapturing: isMicrophoneCapturing(),
      })) return
      reminderLastAtRef.current = now
      reminderStageRef.current += 1
      const message = [
        "Look back at the full question. Start with what it asks you to do.",
        "If you're stuck, tell me which part you understand or which part is difficult.",
        "Work on the next part. Check the original question when you think you're finished.",
        "Return to the question or tell me exactly where you got stuck.",
      ][reminderStageRef.current - 1]
      appendTranscript('assistant', message, { kind: 'attention_reminder', pacingStage: reminderStageRef.current })
      void speak(message, { reminder: true })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [phase, introTeaching, pendingAdvance, questionPending, busy, lineHelpTarget, liftoff?.turnNumber, liftoff?.currentAction?.id, slateText, appendTranscript, speak])
  const toggleSpeech = useCallback(() => {
    const next = !soundOnRef.current
    soundOnRef.current = next
    if (!next) recordedOpeningRef.current?.cancel()
    setSoundOn(next)
    if (!next) {
      speechRequestRef.current += 1
      audioRef.current?.pause()
      stopVideo()
      speechReplayRef.current = null
      setSpeechRecoveryNeeded(false)
    }
  }, [stopVideo])

  const clearMusicLongPress = useCallback(() => {
    if (musicLongPressRef.current) {
      clearTimeout(musicLongPressRef.current)
      musicLongPressRef.current = null
    }
  }, [])

  const attemptMusic = useCallback((audio) => {
    startSlateMusicPlayback(audio, {
      ensureOutput: ensurePlaybackAudioSession,
      onStatus: (message) => {
        if (musicAudioRef.current === audio && !musicMutedRef.current) setMusicPlaybackError(message)
      },
    })
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    let storedVolume = SLATE_MUSIC_DEFAULT_VOLUME
    let storedMuted = false
    try {
      storedVolume = clampSlateMusicVolume(window.localStorage.getItem(SLATE_MUSIC_VOLUME_KEY))
      const mutedValue = window.localStorage.getItem(SLATE_MUSIC_MUTED_KEY)
      storedMuted = mutedValue === '1' || mutedValue === 'true'
    } catch {}
    musicVolumeRef.current = storedVolume
    musicMutedRef.current = storedMuted
    setMusicVolume(storedVolume)
    setMusicMuted(storedMuted)
    setMusicPlaybackError('')

    const audio = createLessonMusicAudio(SLATE_MUSIC_SRC, { muted: storedMuted, volume: storedVolume })
    musicAudioRef.current = audio
    const ensurePlayback = () => {
      if (musicAudioRef.current !== audio || musicMutedRef.current || !audio.paused) return
      attemptMusic(audio)
    }
    document.addEventListener('pointerdown', ensurePlayback, true)
    document.addEventListener('keydown', ensurePlayback, true)
    ensurePlayback()
    return () => {
      document.removeEventListener('pointerdown', ensurePlayback, true)
      document.removeEventListener('keydown', ensurePlayback, true)
      try { audio.pause() } catch {}
      try { audio.src = '' } catch {}
      if (musicAudioRef.current === audio) musicAudioRef.current = null
    }
  }, [attemptMusic])

  useEffect(() => () => clearMusicLongPress(), [clearMusicLongPress])

  useEffect(() => {
    if (!musicVolumeOpen) return undefined
    const outside = (event) => {
      if (!musicControlRef.current?.contains(event.target)) setMusicVolumeOpen(false)
    }
    const escape = (event) => {
      if (event.key === 'Escape') setMusicVolumeOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [musicVolumeOpen])

  const toggleMusic = useCallback(() => {
    if (musicSuppressClickRef.current) {
      musicSuppressClickRef.current = false
      return
    }
    if (musicPlaybackError && !musicMutedRef.current) {
      if (musicAudioRef.current) attemptMusic(musicAudioRef.current)
      return
    }
    const nextMuted = !musicMutedRef.current
    musicMutedRef.current = nextMuted
    setMusicMuted(nextMuted)
    setMusicPlaybackError('')
    try { window.localStorage.setItem(SLATE_MUSIC_MUTED_KEY, nextMuted ? '1' : '0') } catch {}
    const audio = musicAudioRef.current
    if (!audio) return
    if (nextMuted) {
      try { audio.pause() } catch {}
      return
    }
    audio.volume = musicVolumeRef.current
    attemptMusic(audio)
  }, [attemptMusic, musicPlaybackError])

  const changeMusicVolume = useCallback((event) => {
    const nextVolume = clampSlateMusicVolume(event.target.value)
    musicVolumeRef.current = nextVolume
    setMusicVolume(nextVolume)
    try { window.localStorage.setItem(SLATE_MUSIC_VOLUME_KEY, String(nextVolume)) } catch {}
    const audio = musicAudioRef.current
    if (!audio) return
    audio.volume = nextVolume
    if (!musicMutedRef.current && audio.paused) attemptMusic(audio)
  }, [attemptMusic])

  const openMusicVolume = useCallback((event) => {
    event.preventDefault()
    clearMusicLongPress()
    musicSuppressClickRef.current = false
    setMusicVolumeOpen(true)
  }, [clearMusicLongPress])

  const beginMusicLongPress = useCallback((event) => {
    if (event.button !== 0) return
    clearMusicLongPress()
    musicSuppressClickRef.current = false
    musicLongPressRef.current = setTimeout(() => {
      musicLongPressRef.current = null
      musicSuppressClickRef.current = true
      setMusicVolumeOpen(true)
    }, SLATE_MUSIC_LONG_PRESS_MS)
  }, [clearMusicLongPress])


  const loadCompletedReport = useCallback(async (expectedExecutionId = '') => {
    const { data: { session: authSession } } = await getSupabaseClient().auth.getSession()
    if (!authSession?.access_token) throw new Error('Sign in to view the saved test results.')
    const params = new URLSearchParams({ learnerId, lessonKey, occurrenceId })
    const response = await fetch('/api/slate-liftoff/records?' + params, {
      headers: { Authorization: 'Bearer ' + authSession.access_token }, cache: 'no-store',
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(payload?.error || 'Could not retrieve the completed assessment.')
    const record = (payload?.records || []).find(row =>
      (!expectedExecutionId || row.execution_session_id === expectedExecutionId) &&
      row.syllabus_occurrence_id === occurrenceId && row.lesson_key === lessonKey)
    if (!record) return null
    setCompletedRecordId(record.id)
    setConcludedRecord(record.outcome === 'concluded' ? record : null)
    if (record.outcome === 'concluded') setTestResults(record.test_results || [])
    setCompletedReport(record.test_report || null)
    setResultReviewsUnavailable(Boolean(record.result_overrides_unavailable || record.test_report_unavailable))
    setFinalPercentage(record.independent_test_percentage)
    if (record.test_report?.items?.length) setTestResults(record.test_report.items)
    return record
  }, [learnerId, lessonKey, occurrenceId])

  const saveCompletedReview = useCallback(async ({ action, row, feedback, pin, correctedStatus, proposal, sourceRevisionLessonKey }) => {
    if (!completedRecordId || !row || !['correct', 'partial', 'incorrect'].includes(slateTestResultStatus(row))) {
      throw new Error('The verified completed assessment is not available for review.')
    }
    const { data: { session: authSession } } = await getSupabaseClient().auth.getSession()
    if (!authSession?.access_token) throw new Error('Sign in to record a facilitator decision.')
    const response = await fetch('/api/slate-liftoff/records/overrides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authSession.access_token },
      body: JSON.stringify({
        recordId: completedRecordId, questionIndex: row.index,
        originalQuestion: row.question, action, feedback, pin, correctedStatus, proposal, sourceRevisionLessonKey,
      }),
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(body?.error || 'The facilitator decision could not be saved.')
    await loadCompletedReport()
    setResultReviewError('')
    return true
  }, [completedRecordId, loadCompletedReport])

  const correctCompletedGrade = async (_index, _target, decision) =>
    saveCompletedReview({ action: 'grade', row: resultReviewTarget, ...decision })

  const regenerateCompletedQuestion = async ({ feedback, pin, proposal, commit }) => {
    const row = resultReviewTarget
    if (!row) throw new Error('No completed question is selected.')
    if (!commit) {
      const source = resolveFacilitatorQuestionSource(lesson, { question: row.question })
      const original = testItems[row.index] || source?.original || row.item || { question: row.question, expectedAny: [row.expected].filter(Boolean) }
      return previewFacilitatorQuestion({
        teacher: 'slate', phase: 'completed-test-review', pin, feedback,
        original: { ...original, question: row.question }, grade: lesson?.grade || '',
      })
    }
    return saveCompletedReview({ action: 'question', row, feedback, pin, proposal })
  }

  const reviseCompletedQuestionSource = async ({ feedback, pin, proposal }) => {
    const row = resultReviewTarget
    const source = row ? resolveFacilitatorQuestionSource(lesson, { question: row.question }) : null
    if (!row || !canCreateFacilitatorSourceRevision(lessonKey, source)) {
      throw new Error('A verified file-authored source is required for a new lesson revision.')
    }
    const receipt = await createFacilitatorSourceRevision({
      pin, lessonKey, field: source.field, index: source.index, original: source.original, proposal, feedback,
    })
    await saveCompletedReview({
      action: 'question', row, feedback, pin, proposal,
      sourceRevisionLessonKey: receipt?.newDraft?.lessonKey || null,
    })
    return { ...receipt, instanceApplied: false }
  }

  const closeCompletedResults = useCallback(() => {
    try { localStorage.removeItem(resultMarkerKey) } catch {}
    router.push('/learn')
  }, [resultMarkerKey, router])

  const restoreLiftoffSnapshot = useCallback((snapshot, activeSession, loadedLesson) => {
    if (!canRestoreLiftoffSnapshot(snapshot, { occurrenceId, executionSessionId: activeSession?.id })) return false
    const feature = snapshot.featureState
    const oldWorksheetSnapshot = feature.phase === 'worksheet'
    const resumedPhase = feature.phase === 'test' || oldWorksheetSnapshot ? 'test' : 'active'
    const transferredExecution = String(feature.executionSessionId || '') !== String(activeSession?.id || '')
    const restartTransferredTest = transferredExecution && feature.phase === 'test'
    const savedTestItems = Array.isArray(feature.testItems) ? feature.testItems : []
    const needsReplacement = resumedPhase === 'test' && !validateSlateTestAlignment({ lesson: loadedLesson, liftoff: feature.liftoff, testItems: savedTestItems }).ok
    const restoredTestItems = needsReplacement ? [] : savedTestItems
    rebuildLegacyTestRef.current = needsReplacement
    testItemsRef.current = restoredTestItems
    setLesson(loadedLesson)
    setLiftoff(feature.liftoff)
    activeScratchUiRef.current = feature.activeScratchUi || null
    setActiveScratchUi(activeScratchUiRef.current)
    assessmentScratchUiRef.current = restartTransferredTest ? null : (feature.assessmentScratchUi || null)
    setAssessmentScratchUi(assessmentScratchUiRef.current)
    manualScratchUiRef.current = restoreSlateManualScratch(feature.manualScratchUi, manualScratchActivityId, resumedPhase === 'test' ? 'test' : 'teaching')
    setManualScratchUi(manualScratchUiRef.current)
    setSlateText(needsReplacement
      ? 'The previous test did not verify the objectives taught in Liftoff. Those attempts remain in the transcript but will not count. Preparing an aligned independent test.'
      : (restartTransferredTest
        ? 'This lesson moved devices during the independent test, so the test is restarting. Because those test items were already seen, this restarted test will not create a new mastery claim.'
        : (oldWorksheetSnapshot ? 'Liftoff is complete. Now take the independent test. No help or answer feedback until the test is finished.' : String(feature.slateText || ''))))
    setTestItems(restoredTestItems)
    setAssessmentIndex(needsReplacement || restartTransferredTest || oldWorksheetSnapshot ? 0 : Math.max(0, Number(feature.assessmentIndex) || 0))
    const assessmentDraft = restoreSlateMathTestDraft(feature, { restart: needsReplacement || restartTransferredTest || oldWorksheetSnapshot })
    const restoredAssessmentText = assessmentDraft.text
    setAssessmentAnswer(restoredAssessmentText)
    assessmentMathTextRef.current = restoredAssessmentText
    setTestResults(needsReplacement || restartTransferredTest || oldWorksheetSnapshot ? [] : (Array.isArray(feature.testResults) ? feature.testResults : []))
    if (needsReplacement || restartTransferredTest) canonicalReservedTestRef.current = []
    setFinalPercentage(feature.finalPercentage != null && Number.isFinite(Number(feature.finalPercentage)) ? Number(feature.finalPercentage) : null)
    const restoredMathArchive = Array.isArray(feature.mathArchive) ? feature.mathArchive : []
    mathArchiveRef.current = restoredMathArchive
    setMathArchive(restoredMathArchive)
    mathPendingRef.current = feature.mathPending || null
    setMathPending(feature.mathPending || null)
    mathSessionRef.current = feature.mathSession || null
    setMathSession(feature.mathSession || null)
    const restoredAssessmentMath = assessmentDraft.session
    const restoredAssessmentPending = assessmentDraft.pending
    const restoredAssessmentLocation = assessmentDraft.textLocation
    assessmentMathSessionRef.current = restoredAssessmentMath
    assessmentMathPendingRef.current = restoredAssessmentPending
    assessmentMathTextLocationRef.current = restoredAssessmentLocation
    assessmentMathFingerprintRef.current = assessmentDraft.fingerprint
    setAssessmentMathSession(restoredAssessmentMath)
    const restoredMathNotes = feature.mathSession ? restoreVerticalMathWorkingNotes(feature.mathWorkingNotes, {
      activityId: feature.mathSession.activityId,
      validKeys: safeVerticalMathNoteKeys(feature.mathSession),
    }) : null
    mathWorkingNotesRef.current = restoredMathNotes
    setMathWorkingNotes(restoredMathNotes)
    const restoredAssessmentNotes = !restartTransferredTest && restoredAssessmentMath ? restoreVerticalMathWorkingNotes(feature.assessmentMathWorkingNotes, {
      activityId: restoredAssessmentMath.activityId,
      validKeys: safeVerticalMathNoteKeys(restoredAssessmentMath),
    }) : null
    assessmentMathWorkingNotesRef.current = restoredAssessmentNotes
    setAssessmentMathWorkingNotes(restoredAssessmentNotes)
    setAssessmentMathPending(restoredAssessmentPending)
    setAssessmentMathTextLocation(restoredAssessmentLocation)
    assessmentMathKeyRef.current = ''
    const restoredPending = feature.mathPending || null
    const restoredMath = feature.mathSession || null
    const restoredTurn = feature.liftoff?.turnNumber
    const pendingOwnsRestoredMath = resumedPhase === 'active' && restoredMath && (
      (restoredPending?.submission?.activityId === restoredMath.activityId &&
        restoredMath.revision === restoredPending.submission.submittedRevision + 1 &&
        restoredPending.turnNumber === restoredTurn) ||
      (restoredPending?.kind === 'composer_help' && restoredPending.activityId === restoredMath.activityId &&
        restoredPending.helpedRevision === restoredMath.revision && restoredPending.turnNumber === restoredTurn)
    )
    const pendingOwnsTextAnswer = resumedPhase === 'active' && restoredPending?.kind === 'text_answer' && restoredPending.turnNumber === restoredTurn
    setAnswer(pendingOwnsRestoredMath || pendingOwnsTextAnswer
      ? String(restoredPending.kind === 'composer_help' ? restoredPending.text : restoredPending.learnerResponse || '')
      : '')
    const restoredIntro = resumedPhase === 'active' ? restoreSlateIntroTeaching(feature.introTeaching) : null
    introTeachingRef.current = restoredIntro
    setIntroTeaching(restoredIntro)
    introSpeechRef.current = null
    setIntroSpeechPlaying(false)
    const restoredLines = Array.isArray(snapshot.transcript) ? [...snapshot.transcript] : []
    // Former worksheet snapshots resume at the same independent test boundary.
    if (oldWorksheetSnapshot) restoredLines.push({ role: 'assistant', text: 'Liftoff is complete. Now take the independent test. No help or answer feedback until the test is finished.', kind: 'test_start' })
    // Older Liftoff snapshots saved Slate's feedback but not the separately stored probe.
    // Restore the unanswered question into the learner transcript, with its own hand.
    const activeQuestion = resumedPhase === 'active' ? String(feature.liftoff?.currentAction?.problem?.prompt || '').trim() : ''
    const questionAlreadyPresent = activeQuestion && restoredLines.some((line) => line?.kind === 'liftoff_question' && line?.text === activeQuestion)
    const savedAdvance = resumedPhase === 'active' && !restoredIntro
      ? (restoreSlateLiftoffAdvance(feature.pendingAdvance, feature.liftoff) ||
        // If the browser closed just after the learner chose to begin the test,
        // the active snapshot can be awaiting preparation instead of test mode.
        (feature.liftoff?.procedureReleased && liftoffReleaseReady(feature.liftoff)
          ? { kind: 'test', turnNumber: feature.liftoff.turnNumber } : null))
      : null
    // If a click revealed the next question before its snapshot finished, do not hide it again.
    const questionAlreadyRevealed = savedAdvance?.kind === 'question' && restoredLines.some(
      (line) => line?.kind === 'liftoff_question' && line?.turnNumber === restoredTurn && line?.text === savedAdvance.question
    )
    const restoredAdvance = questionAlreadyRevealed ? null : savedAdvance
    pendingAdvanceRef.current = restoredAdvance
    setPendingAdvance(restoredAdvance)
    setAdvanceError('')
    setQuestionPending(Boolean(restoredIntro || restoredAdvance))
    transcriptRef.current = activeQuestion && !restoredIntro && !restoredAdvance && !questionAlreadyPresent
      ? [...restoredLines, { role: 'assistant', text: activeQuestion, kind: 'liftoff_question' }]
      : restoredLines
    setTranscriptLines(transcriptRef.current)
    if (resumedPhase === 'test' && !needsReplacement && !restoredAssessmentPending?.transcriptRecorded) {
      const restoredIndex = restartTransferredTest || oldWorksheetSnapshot ? 0 : Math.max(0, Number(feature.assessmentIndex) || 0)
      appendTestQuestion(restoredTestItems[restoredIndex], restoredIndex)
    }
    startedAtRef.current = feature.startedAt || new Date().toISOString()
    setPhase(needsReplacement ? 'preparing_test' : resumedPhase)
    return true
  }, [appendTestQuestion, occurrenceId])

  const persistLiftoffSnapshot = useCallback(async (overrides = {}) => {
    const service = snapshotServiceRef.current
    const activeSession = sessionRef.current
    if (!service || !activeSession?.id || service.writesFenced || completionSettledRef.current) return false
    const phaseValue = overrides.phase ?? phase
    const liftoffValue = overrides.liftoff ?? liftoff
    const slateTextValue = Object.prototype.hasOwnProperty.call(overrides, 'slateText') ? overrides.slateText : slateText
    const assessmentIndexValue = Object.prototype.hasOwnProperty.call(overrides, 'assessmentIndex') ? overrides.assessmentIndex : assessmentIndex
    const testResultsValue = Object.prototype.hasOwnProperty.call(overrides, 'testResults') ? overrides.testResults : testResults
    const finalPercentageValue = Object.prototype.hasOwnProperty.call(overrides, 'finalPercentage') ? overrides.finalPercentage : finalPercentage
    const pendingAdvanceValue = Object.prototype.hasOwnProperty.call(overrides, 'pendingAdvance') ? overrides.pendingAdvance : pendingAdvanceRef.current
    const featureState = buildLiftoffSnapshotFeatureState({
      occurrenceId,
      executionSessionId: activeSession.id,
      phase: phaseValue,
      liftoff: liftoffValue,
      slateText: slateTextValue,
      introTeaching: introTeachingRef.current,
      pendingAdvance: pendingAdvanceValue,
      activeScratchUi: activeScratchUiRef.current,
      assessmentScratchUi: assessmentScratchUiRef.current,
      manualScratchUi: manualScratchUiRef.current,
      assessmentIndex: assessmentIndexValue,
      worksheetFeedback: null,
      testResults: testResultsValue,
      testItems: Object.prototype.hasOwnProperty.call(overrides, 'testItems') ? overrides.testItems : testItemsRef.current,
      finalPercentage: finalPercentageValue,
      startedAt: startedAtRef.current || new Date().toISOString(),
      mathSession: mathSessionRef.current,
      mathWorkingNotes: mathWorkingNotesRef.current,
      mathArchive: mathArchiveRef.current,
      mathPending: mathPendingRef.current,
      assessmentMathSession: assessmentMathSessionRef.current,
      assessmentMathWorkingNotes: assessmentMathWorkingNotesRef.current,
      assessmentMathPending: assessmentMathPendingRef.current,
      assessmentMathText: assessmentMathTextRef.current,
      assessmentMathTextLocation: assessmentMathTextLocationRef.current,
      assessmentMathFingerprint: assessmentMathFingerprintRef.current,
    })
    const result = await service.saveProgress('liftoff', {
      phaseOverride: phaseValue,
      transcript: transcriptRef.current,
      featureState,
    })
    return Boolean(result && result.success !== false && result.blocked !== true && !result.ownershipLost && !service.writesFenced)
  }, [assessmentIndex, finalPercentage, liftoff, occurrenceId, phase, slateText, testResults])

  persistRef.current = persistLiftoffSnapshot

  const handleExit = useCallback(async () => {
    if (busy || exiting || lineHelpBusy || assessmentSubmitLockRef.current || submitLockRef.current) return
    const { ensurePinAllowed } = await import('@/app/lib/pinGate')
    if (!await ensurePinAllowed('session-exit')) return
    setExiting(true)
    setExitError('')
    try {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current)
      const saved = await persistLiftoffSnapshot()
      if (!saved) throw new Error('Progress could not be saved. Please try Exit again.')
      audioRef.current?.pause()
      musicAudioRef.current?.pause()
      router.push('/learn')
    } catch (cause) {
      setExitError(cause?.message || 'Progress could not be saved. Please try Exit again.')
      setExiting(false)
    }
  }, [busy, exiting, lineHelpBusy, persistLiftoffSnapshot, router])

  const scheduleMathSnapshot = useCallback(() => {
    if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current)
    snapshotTimerRef.current = setTimeout(() => {
      snapshotTimerRef.current = null
      void persistRef.current?.()
    }, 500)
  }, [])

  const commitScratchUi = useCallback((isTest, nextUi) => {
    if (isTest) {
      assessmentScratchUiRef.current = nextUi
      setAssessmentScratchUi(nextUi)
    } else {
      activeScratchUiRef.current = nextUi
      setActiveScratchUi(nextUi)
    }
    scheduleMathSnapshot()
  }, [scheduleMathSnapshot])

  const commitManualScratchUi = useCallback((next) => {
    if (phase === 'active' && slateWorkspaceContentChanged(manualScratchUiRef.current, next)) {
      reminderActivityRef.current = Date.now()
      stopReminderSpeech()
    }
    manualScratchUiRef.current = next
    setManualScratchUi(next)
    scheduleMathSnapshot()
  }, [phase, scheduleMathSnapshot, stopReminderSpeech])

  // The learner workspace belongs to the Math keyboard tab, not an independent panel.
  useEffect(() => {
    sonomaKeyboard.setWorkspaceDock(
      phase === 'active' || phase === 'test' ? { label: 'Mr. Slate Keyboard' } : null
    )
    return () => sonomaKeyboard.setWorkspaceDock(null)
  }, [sonomaKeyboard.setWorkspaceDock, phase])

  const replayTranscriptLine = useCallback((line) => {
    const text = String(line?.text || '').trim()
    if (!text) return
    void speak(text)
  }, [speak])

  const nextIntroSentence = useCallback(async () => {
    const current = introTeachingRef.current
    if (!current || introSpeechPlaying || introAdvanceLockRef.current || busy || exiting ||
        lineHelpBusy || lineHelpTarget || snapshotServiceRef.current?.writesFenced) return
    const next = advanceSlateIntroTeaching(current)
    if (!next) return
    introAdvanceLockRef.current = true
    if (next.kind === 'question') {
      introTeachingRef.current = null
      setIntroTeaching(null)
      setQuestionPending(false)
      if (next.question) {
        appendTranscript('assistant', next.question, { kind: 'liftoff_question' })
        void speak(next.question)
      }
      introAdvanceLockRef.current = false
      void persistRef.current?.()
      return
    }
    introTeachingRef.current = next.stage
    setIntroTeaching(next.stage)
    appendTranscript('assistant', next.sentence, { kind: 'liftoff_teaching_sentence' })
    setIntroSpeechPlaying(true)
    void persistRef.current?.()
    try {
      await speak(next.sentence)
    } finally {
      if (componentActiveRef.current && introTeachingRef.current === next.stage) {
        setIntroSpeechPlaying(false)
      }
      introAdvanceLockRef.current = false
    }
  }, [appendTranscript, busy, exiting, introSpeechPlaying, lineHelpBusy, lineHelpTarget, speak])

  const openLineHelp = useCallback((line, sourceIndex) => {
    const text = String(line?.text || '').trim()
    if (!text || busy || lineHelpBusy || phase === 'test') return
    try { audioRef.current?.pause?.() } catch {}
    stopVideo()
    // A rephrased transcript line still belongs to the original explanation.
    // Keep all follow-ups on that same source so successive requests have history.
    setLineHelpTarget(resolveSlateLineHelpTarget(transcriptRef.current, line, sourceIndex))
    setLineHelpInput('')
    setLineHelpError('')
  }, [busy, lineHelpBusy, phase, stopVideo])

  const closeLineHelp = useCallback(() => {
    if (lineHelpBusy) return
    setLineHelpTarget(null)
    setLineHelpInput('')
    setLineHelpError('')
  }, [lineHelpBusy])

  const requestLineHelp = useCallback(async (action) => {
    const sourceLine = String(lineHelpTarget?.text || '').trim()
    const learnerQuestion = String(lineHelpInput || '').trim()
    if (!sourceLine || !lesson || lineHelpBusy || phase === 'test') return
    if (action === 'ask' && !learnerQuestion) {
      setLineHelpError('Ask Mr. Slate what you want to know about this line.')
      return
    }

    const activeMath = introTeachingRef.current ? null : mathSessionRef.current
    if (activeMath) {
      const recorded = recordMathSessionHelp(activeMath, {
        activityId: activeMath.activityId,
        expectedRevision: activeMath.revision,
        requestId: slateMathRequestId('help'),
        kind: action === 'ask' ? 'line_help_ask' : 'line_help_rephrase',
      })
      if (!recorded.ok) {
        setLineHelpError(recorded.error)
        return
      }
      mathSessionRef.current = recorded.state
      setMathSession(recorded.state)
      await persistLiftoffSnapshot()
    }

    setLineHelpBusy(true)
    setLineHelpError('')
    if (action === 'ask') {
      appendTranscript('user', learnerQuestion, { kind: 'line_help_question', sourceMessageIndex: lineHelpTarget?.sourceIndex ?? null })
      setLineHelpInput('')
    }
    try {
      const helpHistory = slateLineHelpHistory(transcriptRef.current, lineHelpTarget?.sourceIndex)
      const response = await fetch('/api/slate-liftoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'line_help',
          lesson,
          sourceLine,
          action: action === 'ask' ? 'ask' : 'rephrase',
          learnerQuestion: action === 'ask' ? learnerQuestion : '',
          ...helpHistory,
          phase: 'teaching',
        }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || !body?.reply) throw new Error(body?.error || 'Line help is unavailable.')
      const reply = String(body.reply).trim()
      appendTranscript('assistant', reply, { kind: 'line_help', sourceMessageIndex: lineHelpTarget?.sourceIndex ?? null })
      void speak(reply)
      await persistLiftoffSnapshot()
    } catch (err) {
      setLineHelpError(err?.message || 'Mr. Slate could not help with that line right now.')
    } finally {
      setLineHelpBusy(false)
    }
  }, [appendTranscript, lesson, lineHelpBusy, lineHelpInput, lineHelpTarget, persistLiftoffSnapshot, phase, speak])

  const initializeCanonicalMasteryEvidence = useCallback(async ({ loadedLesson, activeSession, browserSessionId, providedTestItems = null }) => {
    const evidenceLesson = Array.isArray(providedTestItems) && providedTestItems.length
      ? { ...loadedLesson, test: providedTestItems }
      : loadedLesson
    const sets = buildAssessmentSets(evidenceLesson)
    const explicitReserved = reservedTestItems(evidenceLesson)
    const canonicalItems = explicitReserved.length ? sets.test : []
    canonicalReservedTestRef.current = canonicalItems
    masteryEligibilityRef.current = null
    assessmentIsolationRef.current = null
    masteryEvidenceClientRef.current = null
    if (!canonicalItems.length) return

    try {
      const phaseSets = buildLiftoffInstructionalPhaseSets(loadedLesson, sets.worksheet)
      const isolation = await analyzeAssessmentIsolation({
        lessonKey,
        lessonId: loadedLesson?.id || lessonKey,
        lessonData: evidenceLesson,
        phaseSets,
      })
      assessmentIsolationRef.current = isolation

      const evidenceClient = new MasteryEvidenceClient()
      masteryEvidenceClientRef.current = evidenceClient
      await evidenceClient.initialize({
        sessionId: activeSession.id,
        browserSessionId,
        learnerId,
        lessonKey,
        lessonId: loadedLesson?.id || lessonKey,
        // The version identity remains the actual stored lesson, not a temporary test pool.
        lessonData: loadedLesson,
        assessmentIsolation: isolation,
        mastery: { protocolVersion: INDEPENDENT_MASTERY_PROTOCOL_VERSION },
        teachingProtocol: { protocolVersion: LIFTOFF_PROTOCOL_VERSION, protocolHash: null },
        activityAuthorization: { occurrenceId: activeSession.occurrenceId || occurrenceId },
        eventSource: 'slate-liftoff',
        startedAt: startedAtRef.current || new Date().toISOString(),
      })

      const identities = []
      for (const item of canonicalItems) {
        identities.push(await buildItemIdentity({
          lessonKey,
          lessonId: loadedLesson?.id || lessonKey,
          lessonData: evidenceLesson,
          item,
        }))
      }

      if (isolation?.status !== ASSESSMENT_ISOLATION_STATUSES.ISOLATED) {
        masteryEligibilityRef.current = {
          ok: false,
          reason: INDEPENDENCE_REASONS.ISOLATION_NOT_TRUSTWORTHY,
          itemIdentities: identities,
          priorExposedKeys: new Set(),
          baselineIdentityKeys: new Set(),
          instructionalExposureKeys: new Set(),
        }
        return
      }

      const prior = await evidenceClient.checkPriorExposure({ learnerId, itemIdentities: identities })
      if (!prior?.ok) {
        masteryEligibilityRef.current = {
          ok: false,
          reason: INDEPENDENCE_REASONS.PRIOR_EXPOSURE,
          itemIdentities: identities,
          priorExposedKeys: new Set(),
          baselineIdentityKeys: new Set(),
          instructionalExposureKeys: new Set(),
        }
        return
      }

      const context = await buildMasteryEligibilityContext({
        lessonKey,
        lessonId: loadedLesson?.id || lessonKey,
        lessonData: evidenceLesson,
        phaseSets,
        priorExposedKeys: prior.exposedKeys || [],
      })
      masteryEligibilityRef.current = { ok: true, itemIdentities: identities, ...context }
    } catch (e) {
      console.warn('[Slate Liftoff] canonical mastery evidence unavailable', e)
      masteryEligibilityRef.current = {
        ok: false,
        reason: INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE,
        itemIdentities: [],
        priorExposedKeys: new Set(),
        baselineIdentityKeys: new Set(),
        instructionalExposureKeys: new Set(),
      }
    }
  }, [learnerId, lessonKey, occurrenceId])

  const recordCanonicalMasteryAnswer = useCallback(async ({ item, index, answer: learnerAnswer, correct, judgment }) => {
    const client = masteryEvidenceClientRef.current
    const canonicalItem = canonicalReservedTestRef.current[index]
    if (!client || !canonicalItem || questionText(canonicalItem) !== questionText(item)) return null

    const eligibility = masteryEligibilityRef.current
    const itemIdentity = eligibility?.itemIdentities?.[index] || null
    const itemExposureId = `slate-liftoff-test:${sessionRef.current?.id || 'session'}:${index + 1}:${String(canonicalItem.id || questionText(canonicalItem)).slice(0, 80)}`
    const itemContext = {
      phase: 'test',
      itemId: String(canonicalItem?.id || `slate-liftoff-test-${index + 1}`),
      itemPurpose: 'test',
      itemExposureId,
      identityItem: canonicalItem,
      assessmentRole: ASSESSMENT_ROLES.ASSESSMENT_RESERVED,
      evidencePurpose: 'independent_mastery',
      questionIndex: index,
    }

    const presented = await client.recordItemPresented({ ...itemContext, totalQuestions: canonicalReservedTestRef.current.length, item: { question: questionText(canonicalItem) } })
    if (presented?.ok === false) throw new Error('The independent test evidence could not be saved yet.')
    const responseRecorded = await client.recordLearnerResponse({
      ...itemContext,
      attemptNumber: 1,
      isFirstResponse: true,
      response: learnerAnswer,
      responseType: 'text',
    })
    if (responseRecorded?.ok === false) throw new Error('The independent test evidence could not be saved yet.')
    const evaluationRecorded = await client.recordAnswerEvaluated({
      ...itemContext,
      attemptNumber: 1,
      isFirstResponse: true,
      isCorrect: correct === true,
      evaluationMode: 'slate_liftoff_independent_test',
      judgmentStatus: judgment?.status || null,
      judgmentReason: judgment?.reason || null,
      response: learnerAnswer,
      correctAnswer: expectedText(canonicalItem) || null,
    })
    if (evaluationRecorded?.ok === false) throw new Error('The independent test evidence could not be saved yet.')

    const qualification = eligibility?.ok === false
      ? {
          eligible: false,
          independenceStatus: 'unavailable',
          independenceReason: eligibility.reason || INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE,
        }
      : qualifyMasteryOpportunity({
          itemIdentity,
          assessmentRole: ASSESSMENT_ROLES.ASSESSMENT_RESERVED,
          assessmentIsolationStatus: assessmentIsolationRef.current?.status || null,
          itemExposureId,
          isFirstResponse: true,
          preAssessmentExposed: false,
          priorExposedKeys: eligibility?.priorExposedKeys || [],
          baselineIdentityKeys: eligibility?.baselineIdentityKeys || [],
          instructionalExposureKeys: eligibility?.instructionalExposureKeys || [],
          assistanceEventsBeforeResponse: [],
        })
    const masteryOutcome = classifyMasteryOutcome({
      qualification,
      isCorrect: correct === true,
      checkRole: MASTERY_CHECK_ROLES.INITIAL,
    })
    const masteryRecorded = await client.recordMasteryCheckResult({
      ...itemContext,
      attemptNumber: 1,
      isFirstResponse: true,
      isCorrect: correct === true,
      masteryCheckRole: MASTERY_CHECK_ROLES.INITIAL,
      independenceStatus: qualification.independenceStatus,
      independenceReason: qualification.independenceReason,
      masteryOutcome,
      response: learnerAnswer,
      correctAnswer: expectedText(canonicalItem) || null,
      qualification,
      questionIndex: index,
    })
    if (masteryRecorded?.ok === false) throw new Error('The independent test evidence could not be saved yet.')
    return masteryOutcome
  }, [])

  const chooseLiftoffResume = useCallback((decision) => {
    const resolve = resumeChoiceRef.current
    if (!resolve || resumeChoiceBusy) return
    resumeChoiceRef.current = null
    setResumeChoiceBusy(true)
    resolve(decision)
  }, [resumeChoiceBusy])

  useEffect(() => {
    if (initializedRef.current) return
    initializedRef.current = true
    let cancelled = false

    const reloadLesson = Boolean(takeLessonRefresh())
    const openingProbe = beginLessonOpeningTelemetry('slate')
    async function initialize() {
      if (!learnerId || !lessonKey || !occurrenceId) {
        setError('This Liftoff lesson is missing its learner, lesson, or Syllabus occurrence.')
        setPhase('error')
        return
      }

      try {
        const browserSessionId = getProtectedBrowserSessionId()
        if (!browserSessionId) throw new Error('A secure browser session identity is required.')
        browserSessionIdRef.current = browserSessionId

        const snapshotService = new SnapshotService({
          sessionId: browserSessionId,
          learnerId,
          lessonKey,
          supabaseClient: getSupabaseClient(),
        })
        snapshotServiceRef.current = snapshotService
        const [loadedSnapshot, loadedLesson] = await Promise.all([
          snapshotService.initialize(),
          loadOwnedInstructionalLesson({ learnerId, lessonKey }),
        ])
        if (cancelled) return

        // Recover a saved conclusion even if the browser closed before setting its result marker.
        const savedResultExecution = (() => { try { return localStorage.getItem(resultMarkerKey) || '' } catch { return '' } })()
        const checkpointExecution = loadedSnapshot?.featureState?.executionSessionId
        if (!savedResultExecution && checkpointExecution && loadedSnapshot?.featureState?.occurrenceId === occurrenceId) {
          const recovered = await loadCompletedReport(checkpointExecution)
          if (recovered?.outcome === 'concluded') {
            setLesson(loadedLesson)
            completionSettledRef.current = true
            try { localStorage.setItem(resultMarkerKey, checkpointExecution) } catch {}
            setPhase('complete')
            return
          }
        }
        if (savedResultExecution) {
          setLesson(loadedLesson)
          const recovered = await loadCompletedReport(savedResultExecution)
          if (!recovered || (recovered.outcome !== 'concluded' && !recovered.test_report?.items?.length)) {
            throw new Error('The completed lesson is saved, but its independent results could not be verified yet. Please reopen this page after the evidence becomes available.')
          }
          completionSettledRef.current = true
          setPhase('complete')
          return
        }

        // A refresh resumes through the protected path below. Only a normal
        // return to a saved lesson offers Resume / Restart.
        let resumeDecision = 'resume'
        const hadResumeChoice = isResumableSlateLiftoffSnapshot(loadedSnapshot, { learnerId, lessonKey, occurrenceId })
        if (hadResumeChoice && !reloadLesson) {
          if (cancelled) return
          setResumeLessonTitle(String(loadedLesson.title || 'this Liftoff lesson'))
          setResumeChoiceBusy(false)
          setPhase('resume_choice')
          resumeDecision = await new Promise((resolve) => { resumeChoiceRef.current = resolve })
          if (cancelled || resumeDecision === 'cancelled') return
        }

        const started = await startProtectedInstructionalSession({
          learnerId,
          lessonKey,
          occurrenceId,
          instructionalTeacher: 'slate',
          requestPin: requestFacilitatorPinException,
          stillCurrent: () => !cancelled,
        })
        if (!started?.id) throw new Error('The protected Liftoff session could not be confirmed.')

        sessionRef.current = started
        setSession(started)
        snapshotService.bindExecutionOwner({ executionSessionId: started.id, browserSessionId })

        let resumeSnapshot = loadedSnapshot
        if (started.snapshotHandoffId) {
          const transfer = await snapshotService.claimTakeoverSnapshot({
            handoffId: started.snapshotHandoffId,
            targetExecutionSessionId: started.id,
            targetBrowserSessionId: browserSessionId,
          })
          if (transfer?.ok && transfer?.snapshot) resumeSnapshot = transfer.snapshot
          else resumeSnapshot = snapshotService.snapshot || loadedSnapshot
        }

        if (resumeDecision === 'restart' && resumeSnapshot?.featureState?.liftoff?.assessmentPlan) resumeDecision = 'resume'
        if (resumeDecision === 'restart') {
          // Only the protected owner may discard this lesson's saved progress.
          // Keep the recovered copy locally if execution ownership changes mid-delete.
          const cleared = await snapshotService.deleteSnapshot({ confirmExecutionOwner: true })
          if (!cleared?.ok || snapshotService.writesFenced) {
            if (resumeSnapshot) snapshotService.adoptTransferredSnapshot(resumeSnapshot)
            throw new Error('The checkpoint could not be cleared. Its saved progress was kept.')
          }
          resumeSnapshot = null
        }

        startedAtRef.current = resumeSnapshot?.featureState?.startedAt || new Date().toISOString()
        // The approved plan and evaluated answers are server-backed; do not let a
        // stale local snapshot replace the question set or reset answered questions.
        const scopedIdentity = { executionSessionId: started.id, learnerId, lessonKey, occurrenceId: started.occurrenceId || occurrenceId,
          browserSessionId, lessonTitle: loadedLesson.title, subject: loadedLesson.subject }
        const scoped = await requestSlateConclusion('/conclude', { ...scopedIdentity, action: 'read' })
        if (scoped.record?.outcome === 'concluded') {
          setLesson(loadedLesson)
          setConcludedRecord(scoped.record)
          setTestResults(scoped.record.test_results || [])
          setFinalPercentage(scoped.record.independent_test_percentage)
          completionSettledRef.current = true
          try { localStorage.setItem(resultMarkerKey, started.id) } catch {}
          setPhase('complete')
          return
        }
        if (scoped.approved) {
          const approved = scoped.approved
          const savedResults = approved.test_results || []
          const state = { ...approved.instructional_state, assessmentPlan: approved.plan }
          const testItems = approved.test_items
          if (!validateSlateTestAlignment({ lesson: loadedLesson, liftoff: state, testItems }).ok) throw new Error('The saved selected assessment is invalid. Contact the facilitator.')
          if (savedResults.length === testItems.length) {
            const result = await requestSlateConclusion('/conclude', { ...scopedIdentity, state, assessmentStatus: 'selected', results: savedResults })
            setLesson(loadedLesson)
            setConcludedRecord(result.record)
            setTestResults(savedResults)
            setFinalPercentage(result.record.independent_test_percentage)
            completionSettledRef.current = true
            try { localStorage.setItem(resultMarkerKey, started.id) } catch {}
            setPhase('complete')
            try { await snapshotService.deleteSnapshot() } catch {}
            return
          }
          const base = resumeSnapshot || { transcript: [], featureState: {} }
          const old = base.featureState || {}
          const sameItem = old.phase === 'test' && old.assessmentIndex === savedResults.length
            && old.liftoff?.assessmentPlan && old.executionSessionId === started.id
          resumeSnapshot = { ...base, featureState: {
            ...old, ...buildLiftoffSnapshotFeatureState({
              occurrenceId, executionSessionId: started.id, phase: 'test', liftoff: state,
              slateText: 'Continue your selected-objective assessment.', testItems, testResults: savedResults,
              assessmentIndex: savedResults.length, startedAt: old.startedAt || startedAtRef.current,
              ...(sameItem ? { assessmentMathSession: old.assessmentMathSession, assessmentMathWorkingNotes: old.assessmentMathWorkingNotes,
                assessmentMathPending: old.assessmentMathPending, assessmentMathText: old.assessmentMathText,
                assessmentMathTextLocation: old.assessmentMathTextLocation, assessmentMathFingerprint: old.assessmentMathFingerprint } :
                { assessmentMathSession: null, assessmentMathWorkingNotes: null, assessmentMathPending: null,
                  assessmentMathText: '', assessmentMathTextLocation: '', assessmentMathFingerprint: '' }),
            }),
          } }
          resumeDecision = 'resume'
        } else if (resumeSnapshot?.featureState?.liftoff?.assessmentPlan) {
          // A transferred execution cannot use another execution's approved test.
          // Preserve teaching evidence, retire exposed questions and ask the facilitator again.
          const old = resumeSnapshot.featureState
          const { assessmentPlan: ignored, ...state } = old.liftoff
          state.problemHistory = [...(state.problemHistory || []), ...(old.testItems || []).map(item => ({ prompt: questionText(item) }))].slice(-40)
          state.procedureReleased = false
          resumeSnapshot = { ...resumeSnapshot, featureState: { ...old, liftoff: state, phase: 'active',
            testItems: [], testResults: [], assessmentIndex: 0, assessmentMathPending: null, pendingAdvance: null } }
        }
        const savedAssessment = Array.isArray(resumeSnapshot?.featureState?.testItems) ? resumeSnapshot.featureState.testItems : []
        if (!resumeSnapshot?.featureState?.liftoff?.assessmentPlan && savedAssessment.length && validateSlateTestAlignment({ lesson: loadedLesson, liftoff: resumeSnapshot.featureState.liftoff, testItems: savedAssessment }).ok) {
          await initializeCanonicalMasteryEvidence({ loadedLesson, activeSession: started, browserSessionId, providedTestItems: savedAssessment })
        }

        if (cancelled) return
        if (resumeDecision !== 'restart' && restoreLiftoffSnapshot(resumeSnapshot, started, loadedLesson)) return
        snapshotService.clearLoadedSnapshot()

        openingProbe?.setKind('liftoff')
        const welcome = hadResumeChoice ? null : startTeacherRecordedOpening('slate', {
          openingProbe, canPlay: () => !cancelled && soundOnRef.current,
        })
        recordedOpeningRef.current = welcome
        const requestOpening = async () => {
          const response = await fetch('/api/slate-liftoff', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'initialize', lesson: loadedLesson }),
          })
          return [response, await response.json().catch(() => null)]
        }
        const [initResponse, init] = await (openingProbe ? openingProbe.span('responseMs', requestOpening) : requestOpening())
        if (cancelled) return
        if (!initResponse.ok || !init?.ok) throw new Error(init?.error || 'Mr. Slate could not prepare Liftoff.')
        if (init.compatible === false) throw new Error(init.compatibilityReason || 'This lesson does not contain a usable Liftoff component map.')

        const handoff = welcome?.handoff()
        const learnerMessage = omitStandaloneTeacherHello(init.learnerMessage, handoff?.heardGreeting)
        const initialState = createLiftoffState(init.componentMap, init.nextAction, { priorProblems: init.modeledProblem ? [init.modeledProblem] : [] })
        const initialQuestion = String(initialState.currentAction?.problem?.prompt || '').trim()
        const initialLines = separateLiftoffTranscriptQuestion(learnerMessage, initialQuestion)
        const opening = createSlateIntroTeaching(initialLines.response, initialLines.question)
        const firstLine = opening?.sentences?.[0] || initialLines.response || initialLines.question
        if (handoff?.heardGreeting && firstLine && soundOnRef.current) {
          const request = () => requestSlateSpeechSource('/api/slate-tts', firstLine)
          preparedOpeningSpeechRef.current = (openingProbe ? openingProbe.span('synthesisMs', request) : request()).catch(() => null)
        }
        // Reveal prepared text without releasing speech or changing lesson state.
        if (handoff?.isPlaying() && firstLine) setOpeningPreview(firstLine)
        await handoff?.ready
        if (cancelled) return
        setOpeningPreview("")
        if (snapshotService.writesFenced) return
        setLesson(loadedLesson)
        setLiftoff(initialState)
        setSlateText(learnerMessage)
        introTeachingRef.current = opening
        setIntroTeaching(opening)
        pendingAdvanceRef.current = null
        setPendingAdvance(null)
        setAdvanceError('')
        if (opening) {
          appendTranscript('assistant', opening.sentences[0], { kind: 'liftoff_teaching_sentence' })
          introSpeechRef.current = opening.sentences[0]
        } else {
          if (initialLines.response) appendTranscript('assistant', initialLines.response)
          if (initialLines.question) appendTranscript('assistant', initialLines.question, { kind: 'liftoff_question' })
          introSpeechRef.current = initialLines.response || initialLines.question
        }
        openingTelemetryRef.current = hadResumeChoice ? null : openingProbe
        setIntroSpeechPlaying(Boolean(introSpeechRef.current))
        setQuestionPending(Boolean(opening))
        setBusy(false)
        setPhase('active')
        await snapshotService.saveProgress('liftoff-start', {
          phaseOverride: 'active',
          transcript: transcriptRef.current,
          featureState: buildLiftoffSnapshotFeatureState({
            occurrenceId,
            executionSessionId: started.id,
            phase: 'active',
            liftoff: initialState,
            slateText: learnerMessage,
            introTeaching: opening,
            assessmentIndex: 0,
            worksheetFeedback: null,
            testResults: [],
            finalPercentage: null,
            startedAt: startedAtRef.current,
          }),
        })
      } catch (cause) {
        recordedOpeningRef.current?.cancel()
        if (cancelled) return
        setError(cause?.message || 'Mr. Slate could not start this Liftoff lesson.')
        setPhase('error')
      }
    }

    void initialize()
    return () => {
      cancelled = true
      openingProbe?.cancel()
      recordedOpeningRef.current?.cancel()
      const resolve = resumeChoiceRef.current
      resumeChoiceRef.current = null
      resolve?.('cancelled')
    }
  }, [appendTranscript, initializeCanonicalMasteryEvidence, learnerId, lessonKey, occurrenceId, restoreLiftoffSnapshot, loadCompletedReport, resultMarkerKey])

  // Play only the first visible teaching sentence on mount. The learner
  // advances every later sentence; no next question is revealed automatically.
  useEffect(() => {
    if (phase !== 'active' || !introSpeechRef.current || !audioRef.current) return undefined
    const sentence = introSpeechRef.current
    introSpeechRef.current = null
    let cancelled = false
    void (async () => {
      await speak(sentence, { openingProbe: openingTelemetryRef.current, preparedSpeech: preparedOpeningSpeechRef.current })
      if (cancelled || !componentActiveRef.current) return
      setIntroSpeechPlaying(false)
    })()
    return () => {
      cancelled = true
      // React StrictMode replays effects during development.
      if (!introSpeechRef.current) introSpeechRef.current = sentence
    }
  }, [phase, speak])

  useEffect(() => {
    if (!session?.id || !browserSessionIdRef.current || completionSettledRef.current || phase === 'complete') return undefined
    const timer = setInterval(() => {
      if (completionSettledRef.current) return
      heartbeatLessonSession(session.id, learnerId, browserSessionIdRef.current).then((status) => {
        if (completionSettledRef.current) return
        if (status?.ok && status.active === false) {
          const reason = String(status.endedReason || status.state || 'ended')
          recordedOpeningRef.current?.cancel()
          snapshotServiceRef.current?.fenceWrites?.(reason)
          if (reason === 'taken_over') {
            void snapshotServiceRef.current?.offerTakeoverSnapshot?.({
              sourceExecutionSessionId: session.id,
              sourceBrowserSessionId: browserSessionIdRef.current,
            })
          }
          setError(reason === 'taken_over'
            ? 'This lesson moved to another device. Your latest Liftoff state was offered to the new session.'
            : 'This lesson session ended. Return to the Syllabus to continue.')
          setPhase('error')
        }
      }).catch(() => {})
    }, 30000)
    return () => clearInterval(timer)
  }, [learnerId, session?.id, phase])

  useEffect(() => {
    const math = phase === 'active' ? liftoff?.currentAction?.problem?.math : null
    if (!math || !session?.id) {
      if (phase !== 'active' || !math) {
        mathActivityKeyRef.current = ''
        mathSessionRef.current = null
        setMathSession(null)
        mathWorkingNotesRef.current = null
        setMathWorkingNotes(null)
        setMathError('')
      }
      return
    }
    const key = JSON.stringify([liftoff.turnNumber, math])
    if (mathActivityKeyRef.current === key) return
    const restored = mathSessionRef.current
    const activityId = restored?.activityId || createSlateMathActivityId({
      occurrenceId,
      executionSessionId: sessionRef.current.id,
      stage: 'active',
      turnNumber: liftoff.turnNumber,
    })
    const result = createOrRestoreSlateMathActivity({ math, snapshot: restored, activityId, phase: 'teaching' })
    if (!result.ok) {
      mathActivityKeyRef.current = key
      setMathError(result.error || 'This math activity could not be restored. Your saved work was kept.')
      return
    }
    mathActivityKeyRef.current = key
    const pending = mathPendingRef.current
    const pendingLocation = pending?.textLocation
    const pendingMatches = pending?.submission?.activityId === result.state.activityId &&
      result.state.revision === pending.submission.submittedRevision + 1 &&
      pending.turnNumber === liftoff.turnNumber
    let restoreLocation = false
    if (pendingMatches && typeof pendingLocation === 'string' && pendingLocation) {
      if (pendingLocation.endsWith('.*')) {
        const rowId = pendingLocation.slice(0, -2)
        const problem = buildMathActivityProblem(math)
        const row = (problem.answerRows || (problem.resultRow ? [problem.resultRow] : []))
          .find((candidate) => candidate.id === rowId)
        restoreLocation = Boolean(row?.cells?.length && row.cells.every((cell) => result.state.view.editable.includes(cell.id)))
      } else {
        restoreLocation = result.state.view.editable.includes(pendingLocation)
      }
    }
    setSelectedMathTextLocation(restoreLocation ? pendingLocation : '')
    mathSessionRef.current = result.state
    setMathSession(result.state)
    const restoredNotes = restoreVerticalMathWorkingNotes(mathWorkingNotesRef.current, {
      activityId: result.state.activityId,
      validKeys: safeVerticalMathNoteKeys(result.state),
    })
    mathWorkingNotesRef.current = restoredNotes
    setMathWorkingNotes(restoredNotes)
    setMathError('')
    scheduleMathSnapshot()
  }, [liftoff, occurrenceId, phase, scheduleMathSnapshot, session?.id])

  useEffect(() => {
    const flush = () => {
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current)
      snapshotTimerRef.current = null
      if (!completionSettledRef.current) void persistRef.current?.()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  useEffect(() => {
    componentActiveRef.current = true
    return () => {
      componentActiveRef.current = false
      speechRequestRef.current += 1
      try { audioRef.current?.pause?.() } catch {}
      stopVideo()
    }
  }, [stopVideo])

  useEffect(() => {
    if (!['complete', 'error'].includes(phase)) return
    try { musicAudioRef.current?.pause?.() } catch {}
  }, [phase])

  const components = liftoff?.components || []
  const activeMathSpec = phase === 'active' ? liftoff?.currentAction?.problem?.math : null
  const activeMathMatches = Boolean(activeMathSpec && mathSession && (
    slateMathSessionMatchesSpec({
      math: activeMathSpec,
      snapshot: mathSession,
      activityId: mathSession.activityId,
      phase: 'teaching',
    })
  ))
  const activeMathProblem = useMemo(() => {
    if (!activeMathMatches) return null
    try { return buildMathActivityProblem(activeMathSpec) } catch { return null }
  }, [activeMathMatches, activeMathSpec])
  const activeScratchDraft = useMemo(() => activeMathMatches && mathSession?.activityId
    ? slateScratchUiForQuestion(activeScratchUi, mathSession.activityId, activeMathSpec, 'teaching')
    : null, [activeMathMatches, activeMathSpec, activeScratchUi, mathSession?.activityId])
  const activeScratchOperation = activeScratchDraft?.operation || activeMathSpec?.operation
  const activeScratchVariant = activeScratchOperation !== activeMathSpec?.operation
    ? activeScratchDraft?.variants?.[activeScratchOperation] : null
  const activeScratchSession = activeScratchOperation === activeMathSpec?.operation
    ? mathSession : activeScratchVariant?.session
  const activeScratchProblem = useMemo(() => {
    if (!activeScratchSession || !activeMathMatches) return null
    if (activeScratchOperation === activeMathSpec?.operation) return activeMathProblem
    try { return buildMathActivityProblem(slateScratchSpec(activeMathSpec, activeScratchOperation)) }
    catch { return null }
  }, [activeMathMatches, activeMathProblem, activeMathSpec, activeScratchOperation, activeScratchSession])
  const activeScratchNotes = activeScratchOperation === activeMathSpec?.operation
    ? (mathWorkingNotes && mathSession && mathWorkingNotes.activityId === mathSession.activityId ? mathWorkingNotes.notes : {})
    : (activeScratchVariant?.notes || {})
  const activeWorkspaceValue = useMemo(() => slateMathWorkspaceResult(activeScratchProblem, activeScratchSession?.view), [activeScratchProblem, activeScratchSession])
  const changeMathView = useCallback((nextView) => {
    const current = mathSessionRef.current
    if (!current || busy || lineHelpBusy || lineHelpTarget || snapshotServiceRef.current?.writesFenced) return
    const updated = updateMathSessionView(current, nextView, {
      activityId: current.activityId,
      expectedRevision: current.revision,
      requestId: slateMathRequestId('input'),
    })
    if (!updated.ok) {
      setMathError(updated.error)
      return
    }
    mathSessionRef.current = updated.state
    setMathSession(updated.state)
    setMathError('')
    scheduleMathSnapshot()
  }, [busy, lineHelpBusy, lineHelpTarget, scheduleMathSnapshot])
  const changeMathWorkingNotes = useCallback((nextNotes) => {
    const current = mathSessionRef.current
    if (!current || phase !== 'active' || busy || lineHelpBusy || lineHelpTarget || submitLockRef.current || snapshotServiceRef.current?.writesFenced) return
    if (mathWorkingNotesRef.current?.activityId !== current.activityId) return
    const validKeys = safeVerticalMathNoteKeys(current)
    const scoped = { activityId: current.activityId, notes: sanitizeVerticalMathWorkingNotes(nextNotes, { validKeys }) }
    mathWorkingNotesRef.current = scoped
    setMathWorkingNotes(scoped)
    scheduleMathSnapshot()
  }, [busy, lineHelpBusy, lineHelpTarget, phase, scheduleMathSnapshot])
  const saveLanguageAnchor = useCallback(async (component) => {
    if (phase !== 'active' || !component?.id) return
    const existing = component.languageAccess?.facilitatorAnchor?.text || component.languageAccess?.discoveredAnchor?.prompt || ''
    const wording = window.prompt(`Language anchor for ${component.name || 'this skill'}`, existing)
    if (!wording?.trim()) return
    const approved = await requestFacilitatorPinException({ title: 'Facilitator language anchor', message: 'Enter the Facilitator PIN to set this wording for Mr. Slate' })
    if (!approved) return
    component.languageAccess = { ...(component.languageAccess || {}), facilitatorAnchor: { text: wording.trim(), sourceTurn: Number(liftoffRef.current?.turnNumber || 0) }, activeAnchorSource: 'facilitator' }
    const current = liftoffRef.current
    const next = { ...current, components: [...(current?.components || [])] }
    liftoffRef.current = next
    setLiftoff(next)
    await persistLiftoffSnapshot({ phase: 'active', liftoff: next })
  }, [persistLiftoffSnapshot, phase])
  const fulfillSlateObjective = async (index) => {
    if (phase !== 'active' || busy || lineHelpBusy || introTeachingRef.current ||
        submitLockRef.current || snapshotServiceRef.current?.writesFenced) return false
    const current = liftoffRef.current
    const selected = (current?.components || []).filter(row => row.essential !== false)[index]
    if (!selected) return false
    const next = facilitatorFulfillLiftoffComponent(current, selected.id)
    if (!next) return false
    const pending = { kind: 'facilitator', turnNumber: next.turnNumber, componentId: selected.id }
    const notice = 'The facilitator approved that learning goal. Press Next to continue.'
    const saved = await persistLiftoffSnapshot({ phase: 'active', liftoff: next,
      pendingAdvance: pending, slateText: notice })
    if (!saved || saved?.success === false || snapshotServiceRef.current?.writesFenced) {
      setSlateOverrideError('The approval could not be saved. No credit was applied.')
      return false
    }
    liftoffRef.current = next
    setLiftoff(next)
    pendingAdvanceRef.current = pending
    setPendingAdvance(pending)
    setAdvanceError('')
    setQuestionPending(true)
    setAnswer('')
    setSlateText(notice)
    stopReminderSpeech()
    speechRequestRef.current += 1
    try { audioRef.current?.pause?.() } catch {}
    appendTranscript('assistant', notice, { kind: 'facilitator_objective_approved' })
    setSlateOverrideError('')
    return true
  }
  const regenerateSlateProbe = async ({ target, feedback, pin, proposal, commit }) => {
    const current = liftoffRef.current
    const existing = current?.currentAction?.problem
    if (phase !== 'active' || questionPending || pendingAdvance || introTeaching || busy || lineHelpBusy ||
        submitLockRef.current || snapshotServiceRef.current?.writesFenced ||
        existing?.math || !existing?.prompt || existing.prompt !== target?.question) {
      throw new Error('The current Liftoff question is not available for replacement.')
    }
    if (!commit) return previewFacilitatorQuestion({
      teacher: 'slate', phase: 'liftoff', pin, feedback,
      original: { id: existing.instanceKey || existing.fingerprint, question: existing.prompt,
        type: 'shortanswer', objectiveId: current.currentAction?.targetComponentIds?.[0] || null },
      grade: lesson?.grade || '',
    })
    const nextProblem = normalizeLiftoffProblem({ ...existing,
      prompt: proposal?.question,
      instanceKey: `facilitator-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
      responseContract: existing.responseContract,
    })
    if (!nextProblem || !isLiftoffProblemFresh(nextProblem, current.problemHistory || [])) {
      throw new Error('The proposed question repeats prior work or fails Liftoff validation.')
    }
    const next = {
      ...current, currentAction: { ...current.currentAction, problem: nextProblem },
      trace: [...(current.trace || []), { turn: current.turnNumber, event: 'facilitator_question_replaced',
        originalPrompt: existing.prompt, replacementPrompt: nextProblem.prompt, approvedAt: new Date().toISOString() }].slice(-80),
    }
    const saved = await persistLiftoffSnapshot({ phase: 'active', liftoff: next, slateText: nextProblem.prompt })
    if (!saved || saved?.success === false || snapshotServiceRef.current?.writesFenced) {
      throw new Error('The question was not saved. Nothing was changed.')
    }
    liftoffRef.current = next
    setLiftoff(next)
    setSlateText(nextProblem.prompt)
    appendTranscript('assistant', `The facilitator replaced this question. ${nextProblem.prompt}`, { kind: 'facilitator_question_replacement' })
    return true
  }
  const currentAssessmentItems = testItems
  const currentAssessment = currentAssessmentItems[assessmentIndex] || null
  const slateTestQuestionSource = currentAssessment ? resolveFacilitatorQuestionSource(lesson, currentAssessment) : null
  const reviseSlateTestQuestionSource = async ({ target, feedback, pin, proposal }) => {
    const original = testItems[assessmentIndex]
    const source = original ? resolveFacilitatorQuestionSource(lesson, original) : null
    if (phase !== 'test' || !original || questionText(original) !== target?.question ||
        !canCreateFacilitatorSourceRevision(lessonKey, source) || busy || assessmentSubmitLockRef.current) {
      throw new Error('The test question no longer matches an editable source.')
    }
    const result = await createFacilitatorSourceRevision({ pin, lessonKey, field: source.field,
      index: source.index, original: source.original, proposal, feedback })
    return { ...result, instanceApplied: false }
  }
  const regenerateSlateTestQuestion = async ({ target, feedback, pin, proposal, commit }) => {
    const item = testItems[assessmentIndex]
    if (liftoff?.assessmentPlan) throw new Error('The facilitator-approved question set is fixed. You can pause or conclude this assessment instead.')
    if (phase !== 'test' || busy || assessmentSubmitLockRef.current || assessmentMathPendingRef.current ||
        snapshotServiceRef.current?.writesFenced || !item || questionText(item) !== target?.question ||
        testResults.length > assessmentIndex) {
      throw new Error('This test question is no longer eligible for replacement.')
    }
    if (!commit) return previewFacilitatorQuestion({
      teacher: 'slate', phase: 'independent-test', pin, feedback,
      original: { ...item, question: questionText(item), type: item.type || item.sourceType || 'shortanswer' },
      grade: lesson?.grade || '',
    })
    const replacement = normalizeFacilitatorQuestionCandidate(item, { ...proposal,
      replacementId: globalThis.crypto?.randomUUID?.() || String(Date.now()) })
    if (!replacement) throw new Error('The replacement failed question validation.')
    const nextItems = [...testItems]
    nextItems[assessmentIndex] = replacement
    const alignment = validateSlateTestAlignment({ lesson, liftoff, testItems: nextItems })
    if (!alignment.ok) throw new Error('The replacement does not meet the independent test alignment rules. Nothing was changed.')
    const saved = await persistLiftoffSnapshot({ phase: 'test', testItems: nextItems, assessmentIndex, testResults })
    if (!saved || saved?.success === false || snapshotServiceRef.current?.writesFenced) {
      throw new Error('The replacement could not be saved. Nothing was changed.')
    }
    testItemsRef.current = nextItems
    setTestItems(nextItems)
    setAssessmentAnswer('')
    return true
  }
  const essentialComponents = components.filter((component) => component.essential !== false)
  const demonstratedComponents = essentialComponents.filter((component) => component.revealedToLearner === true || ['independent', 'retained'].includes(component.evidenceState))
  const revealedComponents = essentialComponents.filter((component) => component.revealedToLearner === true || ['independent', 'retained'].includes(component.evidenceState))
  assessmentIndexRef.current = assessmentIndex
  const assessmentMathResolution = useMemo(
    () => phase === 'test' && currentAssessment ? resolveSlateTestMath(currentAssessment) : { kind: 'text' },
    [currentAssessment, phase],
  )
  const assessmentMathSpec = assessmentMathResolution.kind === 'math' ? assessmentMathResolution.spec : null
  const assessmentMathFingerprint = useMemo(() => {
    if (!currentAssessment || !assessmentMathSpec) return ''
    try { return slateTestMathFingerprint(currentAssessment, assessmentMathSpec) } catch { return '' }
  }, [assessmentMathSpec, currentAssessment])
  const assessmentMathMatches = Boolean(assessmentMathSpec && assessmentMathSession?.phase === 'test' &&
    JSON.stringify(assessmentMathSession.spec) === JSON.stringify(assessmentMathSpec))
  const assessmentMathProblem = useMemo(() => {
    if (!assessmentMathMatches) return null
    try { return buildMathActivityProblem(assessmentMathSpec) } catch { return null }
  }, [assessmentMathMatches, assessmentMathSpec])
  const assessmentScratchDraft = useMemo(() => assessmentMathMatches && assessmentMathSession?.activityId
    ? slateScratchUiForQuestion(assessmentScratchUi, assessmentMathSession.activityId, assessmentMathSpec, 'test')
    : null, [assessmentMathMatches, assessmentMathSession?.activityId, assessmentMathSpec, assessmentScratchUi])
  const assessmentScratchOperation = assessmentScratchDraft?.operation || assessmentMathSpec?.operation
  const assessmentScratchVariant = assessmentScratchOperation !== assessmentMathSpec?.operation
    ? assessmentScratchDraft?.variants?.[assessmentScratchOperation] : null
  const assessmentScratchSession = assessmentScratchOperation === assessmentMathSpec?.operation
    ? assessmentMathSession : assessmentScratchVariant?.session
  const assessmentScratchProblem = useMemo(() => {
    if (!assessmentScratchSession || !assessmentMathMatches) return null
    if (assessmentScratchOperation === assessmentMathSpec?.operation) return assessmentMathProblem
    try { return buildMathActivityProblem(slateScratchSpec(assessmentMathSpec, assessmentScratchOperation)) }
    catch { return null }
  }, [assessmentMathMatches, assessmentMathProblem, assessmentMathSpec, assessmentScratchOperation, assessmentScratchSession])
  const assessmentScratchNotes = assessmentScratchOperation === assessmentMathSpec?.operation
    ? (assessmentMathWorkingNotes && assessmentMathSession && assessmentMathWorkingNotes.activityId === assessmentMathSession.activityId ? assessmentMathWorkingNotes.notes : {})
    : (assessmentScratchVariant?.notes || {})
  const assessmentWorkspaceValue = useMemo(() => slateMathWorkspaceResult(assessmentScratchProblem, assessmentScratchSession?.view), [assessmentScratchProblem, assessmentScratchSession])

  useEffect(() => {
    if (phase !== 'test' || !currentAssessment || assessmentMathResolution.kind !== 'math' || !session?.id) {
      if (assessmentMathResolution.kind === 'invalid') setAssessmentMathError(assessmentMathResolution.error)
      else setAssessmentMathError('')
      if (assessmentMathResolution.kind !== 'math') {
        assessmentMathKeyRef.current = ''
        assessmentMathSessionRef.current = null
        setAssessmentMathSession(null)
        assessmentMathWorkingNotesRef.current = null
        setAssessmentMathWorkingNotes(null)
      }
      return
    }
    const key = JSON.stringify([assessmentIndex, assessmentMathFingerprint])
    if (assessmentMathKeyRef.current === key && assessmentMathSessionRef.current) return
    const activityId = createSlateMathActivityId({
      occurrenceId,
      executionSessionId: session.id,
      stage: 'test',
      assessmentIndex,
    })
    const restored = assessmentMathSessionRef.current
    if (restored && assessmentMathFingerprintRef.current && assessmentMathFingerprintRef.current !== assessmentMathFingerprint) {
      assessmentMathKeyRef.current = key
      setAssessmentMathSession(null)
      setAssessmentMathError('This saved test math belongs to a different item. Your saved work was kept.')
      return
    }
    const result = createSlateMathTestSession({ item: currentAssessment, snapshot: restored, activityId })
    assessmentMathKeyRef.current = key
    if (!result.ok) {
      setAssessmentMathError('This test math item could not be restored. Your saved work was kept.')
      return
    }
    assessmentMathSessionRef.current = result.state
    assessmentMathFingerprintRef.current = assessmentMathFingerprint
    setAssessmentMathSession(result.state)
    const restoredNotes = restoreVerticalMathWorkingNotes(assessmentMathWorkingNotesRef.current, {
      activityId: result.state.activityId,
      validKeys: safeVerticalMathNoteKeys(result.state),
    })
    assessmentMathWorkingNotesRef.current = restoredNotes
    setAssessmentMathWorkingNotes(restoredNotes)
    setAssessmentMathError('')
    scheduleMathSnapshot()
  }, [assessmentIndex, assessmentMathFingerprint, assessmentMathResolution, currentAssessment, occurrenceId, phase, scheduleMathSnapshot, session?.id])

  const changeAssessmentMathView = useCallback((nextView) => {
    const current = assessmentMathSessionRef.current
    if (!current || busy || lineHelpBusy || lineHelpTarget || assessmentSubmitLockRef.current || snapshotServiceRef.current?.writesFenced) return
    const updated = updateMathSessionView(current, nextView, {
      activityId: current.activityId,
      expectedRevision: current.revision,
      requestId: slateMathRequestId('test-input'),
    })
    if (!updated.ok) { setAssessmentMathError(updated.error); return }
    assessmentMathSessionRef.current = updated.state
    setAssessmentMathSession(updated.state)
    setAssessmentMathError('')
    scheduleMathSnapshot()
  }, [busy, lineHelpBusy, lineHelpTarget, scheduleMathSnapshot])
  const changeAssessmentMathWorkingNotes = useCallback((nextNotes) => {
    const current = assessmentMathSessionRef.current
    if (!current || phase !== 'test' || busy || lineHelpBusy || lineHelpTarget || assessmentSubmitLockRef.current || snapshotServiceRef.current?.writesFenced) return
    if (assessmentMathWorkingNotesRef.current?.activityId !== current.activityId) return
    const validKeys = safeVerticalMathNoteKeys(current)
    const scoped = { activityId: current.activityId, notes: sanitizeVerticalMathWorkingNotes(nextNotes, { validKeys }) }
    assessmentMathWorkingNotesRef.current = scoped
    setAssessmentMathWorkingNotes(scoped)
    scheduleMathSnapshot()
  }, [busy, lineHelpBusy, lineHelpTarget, phase, scheduleMathSnapshot])
  const changeScratchView = useCallback((isTest, nextView) => {
    if (busy || lineHelpBusy || lineHelpTarget || snapshotServiceRef.current?.writesFenced) return
    const original = isTest ? assessmentMathSessionRef.current : mathSessionRef.current
    const math = isTest ? assessmentMathSpec : activeMathSpec
    if (!original || !math) return
    const ui = slateScratchUiForQuestion(
      isTest ? assessmentScratchUiRef.current : activeScratchUiRef.current,
      original.activityId, math, isTest ? 'test' : 'teaching',
    )
    if (ui.operation === math.operation) {
      if (isTest) changeAssessmentMathView(nextView)
      else changeMathView(nextView)
      return
    }
    const variant = ui.variants[ui.operation]
    if (!variant) return
    const updated = updateMathSessionView(variant.session, nextView, {
      activityId: variant.session.activityId,
      expectedRevision: variant.session.revision,
      requestId: slateMathRequestId('scratch-input'),
    })
    if (!updated.ok) return
    commitScratchUi(isTest, { ...ui, variants: {
      ...ui.variants, [ui.operation]: { ...variant, session: updated.state },
    } })
  }, [activeMathSpec, assessmentMathSpec, busy, changeAssessmentMathView, changeMathView, commitScratchUi, lineHelpBusy, lineHelpTarget])

  const changeScratchNotes = useCallback((isTest, nextNotes) => {
    if (busy || lineHelpBusy || lineHelpTarget || snapshotServiceRef.current?.writesFenced) return
    const original = isTest ? assessmentMathSessionRef.current : mathSessionRef.current
    const math = isTest ? assessmentMathSpec : activeMathSpec
    if (!original || !math) return
    const ui = slateScratchUiForQuestion(
      isTest ? assessmentScratchUiRef.current : activeScratchUiRef.current,
      original.activityId, math, isTest ? 'test' : 'teaching',
    )
    if (ui.operation === math.operation) {
      if (isTest) changeAssessmentMathWorkingNotes(nextNotes)
      else changeMathWorkingNotes(nextNotes)
      return
    }
    const variant = ui.variants[ui.operation]
    if (!variant) return
    const notes = sanitizeVerticalMathWorkingNotes(nextNotes, {
      validKeys: safeVerticalMathNoteKeys(variant.session),
    })
    commitScratchUi(isTest, { ...ui, variants: {
      ...ui.variants, [ui.operation]: { ...variant, notes },
    } })
  }, [activeMathSpec, assessmentMathSpec, busy, changeAssessmentMathWorkingNotes, changeMathWorkingNotes, commitScratchUi, lineHelpBusy, lineHelpTarget])

  const changeScratchPartialEntries = useCallback((isTest, entries) => {
    if (busy || lineHelpBusy || lineHelpTarget || snapshotServiceRef.current?.writesFenced) return
    const original = isTest ? assessmentMathSessionRef.current : mathSessionRef.current
    const math = isTest ? assessmentMathSpec : activeMathSpec
    if (!original || !math) return
    const ui = slateScratchUiForQuestion(
      isTest ? assessmentScratchUiRef.current : activeScratchUiRef.current,
      original.activityId, math, isTest ? 'test' : 'teaching',
    )
    if (ui.operation !== 'multiplication') return
    let problem
    try { problem = buildMathActivityProblem(slateScratchSpec(math, 'multiplication')) }
    catch { return }
    const clean = sanitizeMultiplicationScratchEntries(problem, entries)
    commitScratchUi(isTest, { ...ui, partialEntriesByOperation: {
      ...ui.partialEntriesByOperation, multiplication: clean,
    } })
  }, [activeMathSpec, assessmentMathSpec, busy, commitScratchUi, lineHelpBusy, lineHelpTarget])

  const skillsRemaining = Math.max(0, essentialComponents.length - demonstratedComponents.length)
  const learnerStage = phase === 'test' ? 'test' : 'liftoff'
  const progressStages = [
    { id: 'liftoff', label: 'Liftoff' },
    { id: 'test', label: 'Test' },
    { id: 'done', label: 'Results' },
  ]
  const learnerStageIndex = progressStages.findIndex((stage) => stage.id === learnerStage)
  const testTranscriptStartIndex = useMemo(() => transcriptLines.findIndex((line) => line?.kind === 'test_start'), [transcriptLines])
  const transcriptStartIndex = phase === 'test'
    ? (testTranscriptStartIndex >= 0 ? testTranscriptStartIndex : Math.max(0, transcriptLines.length - 1))
    : -1

  const statusText = useMemo(() => {
    if (!liftoff) return ''
    const demonstrated = (liftoff.components || []).filter((component) => component.essential !== false && ['independent', 'retained'].includes(component.evidenceState)).length
    const total = (liftoff.components || []).filter((component) => component.essential !== false).length
    const remaining = Math.max(0, total - demonstrated)
    return `${demonstrated}/${total} skills demonstrated${phase === 'active' ? ` - ${remaining} skills still to demonstrate` : ''}`
  }, [liftoff, phase])

  const printIndependentTest = useCallback(async () => {
    if (phase !== 'test' || !testItems.length || testPrintBusy) return
    const previewWin = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null
    if (!previewWin) {
      setTestPrintError('Allow the print window to open so your test stays on screen.')
      return
    }
    setTestPrintBusy(true)
    setTestPrintError('')
    try {
      printAssessmentWindow({
        items: slateLiftoffPrintableTestItems(testItems),
        label: 'test',
        lessonTitle: lesson?.title || lessonKey,
        previewWin,
      })
    } catch (cause) {
      try { if (!previewWin.closed) previewWin.close() } catch {}
      setTestPrintError(cause?.message || 'Could not prepare this test for printing.')
    } finally {
      setTestPrintBusy(false)
    }
  }, [lesson?.title, lessonKey, phase, testItems, testPrintBusy])
  const beginIndependentAssessment = useCallback(async (loadedLesson, liftoffState, approvedItems = null) => {
    setPhase('preparing_test')
    const sets = buildAssessmentSets(loadedLesson)
    let alignedTestItems = approvedItems || sets.test
    try {
      if (liftoffState?.assessmentPlan && !approvedItems) throw new Error('The approved assessment is not available. Reopen this attempt to recover it.')
      if (!validateSlateTestAlignment({ lesson: loadedLesson, liftoff: liftoffState, testItems: alignedTestItems }).ok) {
        if (liftoffState?.assessmentPlan) throw new Error('The approved assessment did not pass validation.')
        const response = await fetch('/api/slate-liftoff', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'prepare_test', lesson: loadedLesson, state: liftoffState }),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok || !body?.ok || !Array.isArray(body?.testItems)) {
          throw new Error(body?.error || 'Could not prepare a test that assesses the taught objectives.')
        }
        alignedTestItems = body.testItems
      }
      const alignment = validateSlateTestAlignment({ lesson: loadedLesson, liftoff: liftoffState, testItems: alignedTestItems })
      if (!alignment.ok) throw new Error('The reserved test does not adequately assess every essential Liftoff objective. No test score was recorded.')
      if (!sessionRef.current?.id || snapshotServiceRef.current?.writesFenced) return
      if (!liftoffState?.assessmentPlan) await initializeCanonicalMasteryEvidence({
        loadedLesson, activeSession: sessionRef.current,
        browserSessionId: browserSessionIdRef.current, providedTestItems: alignedTestItems,
      })
      else { masteryEvidenceClientRef.current = null; canonicalReservedTestRef.current = [] }
      if (snapshotServiceRef.current?.writesFenced) return
    } catch (cause) {
      setError(cause?.message || 'The independent test could not be aligned with Liftoff.')
      setPhase('error')
      return
    }
    testItemsRef.current = alignedTestItems
    setTestItems(alignedTestItems)
    setAssessmentIndex(0)
    setAssessmentAnswer('')
    assessmentMathTextRef.current = ''
    assessmentMathTextLocationRef.current = ''
    assessmentMathSessionRef.current = null
    assessmentMathWorkingNotesRef.current = null
    assessmentMathPendingRef.current = null
    assessmentMathKeyRef.current = ''
    assessmentMathFingerprintRef.current = ''
    setAssessmentMathTextLocation('')
    setAssessmentMathSession(null)
    setAssessmentMathWorkingNotes(null)
    setAssessmentMathPending(null)
    setAssessmentMathError('')
    setTestResults([])
    if (!alignedTestItems.length) {
      setError('Liftoff released the procedure, but this lesson has no independent test items. The lesson was not marked complete.')
      setPhase('error')
      return
    }
    const text = liftoffState?.assessmentPlan ? 'Now we will check the skills you have practiced successfully. This test covers only those skills. No help or answer feedback until the test is finished.' : 'Liftoff is complete. Now take the independent test. No help or answer feedback until the test is finished.'
    setSlateText(text)
    appendTranscript('assistant', text, { kind: 'test_start' })
    if (!await persistLiftoffSnapshot({ phase: 'test', liftoff: liftoffState, slateText: text, testItems: alignedTestItems, assessmentIndex: 0, worksheetFeedback: null, testResults: [], finalPercentage: null })) {
      setError('The assessment could not be saved. Reopen the lesson to recover the approved test.')
      setPhase('error')
      return
    }
    // The independent-test question appears in the transcript once the introduction ends.
    await speak(text)
    if (componentActiveRef.current && !snapshotServiceRef.current?.writesFenced) {
      appendTestQuestion(alignedTestItems[0], 0)
      setPhase('test')
      void persistLiftoffSnapshot({ phase: 'test', liftoff: liftoffState, slateText: text, testItems: alignedTestItems, assessmentIndex: 0, worksheetFeedback: null, testResults: [], finalPercentage: null })
    }
  }, [appendTestQuestion, appendTranscript, initializeCanonicalMasteryEvidence, persistLiftoffSnapshot, speak])

  useEffect(() => {
    if (phase !== 'preparing_test' || !rebuildLegacyTestRef.current || !lesson || !liftoff) return
    rebuildLegacyTestRef.current = false
    appendTranscript('assistant',
      'The earlier test questions did not establish the objectives taught in Liftoff. Those answers remain visible in the transcript but will not be used as this test score. An aligned independent test is being prepared.',
      { kind: 'test_replaced' })
    void beginIndependentAssessment(lesson, liftoff)
  }, [appendTranscript, beginIndependentAssessment, lesson, liftoff, phase])

  const continueAfterFeedback = useCallback(async () => {
    const advance = pendingAdvanceRef.current
    const current = liftoffRef.current
    if (!advance || !current || advance.turnNumber !== current.turnNumber ||
        phase !== 'active' || introTeachingRef.current || busy || exiting || lineHelpBusy ||
        lineHelpTarget || pendingAdvanceLockRef.current || snapshotServiceRef.current?.writesFenced) return
    pendingAdvanceLockRef.current = true
    setBusy(true)
    setAdvanceError('')
    try {
      if (advance.kind === 'facilitator') {
        if (!current.facilitatorFulfillments?.[advance.componentId]) {
          throw new Error('This facilitator approval is no longer current.')
        }
        if (liftoffReleaseReady(current)) {
          const released = { ...current, procedureReleased: true,
            currentAction: { type: 'release', targetComponentIds: [], withheldComponentIds: [],
              supportedComponentIds: [], problem: null, reason: 'All release gates are satisfied.' } }
          const saved = await persistLiftoffSnapshot({ phase: 'active', liftoff: released,
            pendingAdvance: { kind: 'test', turnNumber: released.turnNumber } })
          if (!saved || saved?.success === false) throw new Error('The independent test transition was not saved. Press Next again.')
          liftoffRef.current = released
          setLiftoff(released)
          pendingAdvanceRef.current = null
          setPendingAdvance(null)
          setQuestionPending(false)
          await beginIndependentAssessment(lesson, released)
        } else {
          const response = await fetch('/api/slate-liftoff', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'facilitator_next', lesson, state: current }),
          })
          const data = await response.json().catch(() => null)
          if (!response.ok || !data?.ok || !data.nextAction) {
            throw new Error(data?.error || 'Mr. Slate could not prepare the next objective question. Press Next again.')
          }
          if (!componentActiveRef.current || snapshotServiceRef.current?.writesFenced ||
              liftoffRef.current?.turnNumber !== advance.turnNumber ||
              pendingAdvanceRef.current?.kind !== 'facilitator') return
          const next = advanceLiftoffAfterFacilitator(current, data.nextAction)
          if (!next) throw new Error('The next question did not pass Liftoff checks. Press Next again.')
          const question = String(next.currentAction.problem.prompt).trim()
          const intro = String(data.learnerMessage || '').trim()
          const saved = await persistLiftoffSnapshot({ phase: 'active', liftoff: next,
            pendingAdvance: null, slateText: intro || question })
          if (!saved || saved?.success === false) throw new Error('The next question was not saved. Press Next again.')
          if (!componentActiveRef.current || snapshotServiceRef.current?.writesFenced) return
          liftoffRef.current = next
          setLiftoff(next)
          pendingAdvanceRef.current = null
          setPendingAdvance(null)
          setQuestionPending(false)
          mathSessionRef.current = null
          setMathSession(null)
          mathWorkingNotesRef.current = null
          setMathWorkingNotes(null)
          mathActivityKeyRef.current = ''
          setAnswer('')
          setSlateText(intro || question)
          if (intro) appendTranscript('assistant', intro, { kind: 'liftoff_teaching' })
          appendTranscript('assistant', question, { kind: 'liftoff_question', turnNumber: next.turnNumber })
          void speak([intro, question].filter(Boolean).join(' '))
        }
      } else if (advance.kind === 'question') {
        // Persist the learner's choice before revealing the question. If the
        // browser closes between the save and render, legacy restore can still
        // reveal the same current question without skipping a turn.
        const saved = await persistLiftoffSnapshot({ phase: 'active', liftoff: current, pendingAdvance: null })
        if (!saved) throw new Error('The next question could not be saved. Please press Next again.')
        if (!componentActiveRef.current || snapshotServiceRef.current?.writesFenced ||
            liftoffRef.current?.turnNumber !== advance.turnNumber) return
        pendingAdvanceRef.current = null
        setPendingAdvance(null)
        setQuestionPending(false)
        appendTranscript('assistant', advance.question, { kind: 'liftoff_question', turnNumber: advance.turnNumber })
        void persistRef.current?.()
        void speak(advance.question)
      } else if (advance.kind === 'test') {
        // The pending transition remains recoverable in the last active
        // snapshot until the test itself has been prepared and saved.
        pendingAdvanceRef.current = null
        setPendingAdvance(null)
        setQuestionPending(false)
        await beginIndependentAssessment(lesson, current)
      }
    } catch (cause) {
      setAdvanceError(cause?.message || 'Could not continue to the next question.')
    } finally {
      pendingAdvanceLockRef.current = false
      setBusy(false)
    }
  }, [appendTranscript, beginIndependentAssessment, busy, exiting, lesson, lineHelpBusy, lineHelpTarget, persistLiftoffSnapshot, phase, speak])

  const submitLiftoffAnswer = useCallback(async () => {
    const learnerResponse = answer.trim()
    let activeMath = mathSessionRef.current
    const currentLiftoff = liftoffRef.current
    const currentMathSpec = currentLiftoff?.currentAction?.problem?.math
    const writesFenced = snapshotServiceRef.current?.writesFenced
    if (phase !== 'active' || introTeachingRef.current || pendingAdvanceRef.current || lineHelpTarget || lineHelpBusy || writesFenced || submitLockRef.current || busy || !lesson || !currentLiftoff) return
    if (currentMathSpec && mathPendingRef.current?.submission && !slateMathSessionMatchesSpec({
      math: currentMathSpec,
      snapshot: activeMath,
      activityId: activeMath?.activityId,
      phase: 'teaching',
    })) {
      setMathError('This math activity needs attention before it can be submitted. Your saved work has not been reset.')
      return
    }
    if (!learnerResponse && !mathPendingRef.current?.submission) return
    if (activeMath && (Object.keys(activeMath.view?.entries || {}).length || Object.keys(mathWorkingNotesRef.current?.notes || {}).length) && mathArchiveRef.current.length >= SLATE_MATH_ARCHIVE_LIMIT) {
      setMathError('Math evidence storage is full. Ask a facilitator to preserve this lesson before continuing.')
      return
    }
    submitLockRef.current = true
    setJudgmentRetryNotice('')
    reminderSubmittedRef.current = true
    stopReminderSpeech()
    setBusy(true)
    try {
      let pending = null
      if (activeMath && (mathPendingRef.current?.submission || mathPendingRef.current?.kind === 'composer_help' || isMathConversationQuestion(learnerResponse))) {
        const problem = buildMathActivityProblem(currentMathSpec)
        const initiallyComplete = slateMathSubmissionReady({ math: currentMathSpec, snapshot: activeMath, activityId: activeMath.activityId })
        const route = routeMathTextInput(problem, activeMath.view, answer, { selectedLocation: selectedMathTextLocation || null })
        if (route.kind === 'invalid' || route.kind === 'clarification') {
          setMathError(route.message)
          return
        }
        if (shouldSendSlateMathConversation({ route, gridComplete: initiallyComplete, phase: activeMath.phase })) {
          const originalActivityId = activeMath.activityId
          const originalTurnNumber = currentLiftoff.turnNumber
          let helpPending = mathPendingRef.current
          if (!slateMathHelpPendingMatches({ pending: helpPending, activityId: originalActivityId, revision: activeMath.revision, turnNumber: originalTurnNumber, text: learnerResponse })) {
            const recorded = recordMathSessionHelp(activeMath, {
              activityId: originalActivityId, expectedRevision: activeMath.revision,
              requestId: slateMathRequestId('composer-help'), kind: 'composer_help',
            })
            if (!recorded.ok) { setMathError(recorded.error); return }
            activeMath = recorded.state
            mathSessionRef.current = activeMath
            setMathSession(activeMath)
            helpPending = { kind: 'composer_help', activityId: originalActivityId, helpedRevision: activeMath.revision, turnNumber: originalTurnNumber, text: learnerResponse }
            mathPendingRef.current = helpPending
            setMathPending(helpPending)
            appendTranscript('user', learnerResponse, { kind: 'line_help_question', activityId: originalActivityId })
            await persistLiftoffSnapshot()
          }
          if (snapshotServiceRef.current?.writesFenced || mathSessionRef.current?.activityId !== originalActivityId || mathSessionRef.current?.revision !== activeMath.revision || liftoffRef.current?.turnNumber !== originalTurnNumber) return
          const helpHistory = slateLineHelpHistory(transcriptRef.current, null, { activityId: originalActivityId })
          const response = await fetch('/api/slate-liftoff', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'line_help', lesson,
              sourceLine: buildMathConversationContext({ prompt: currentLiftoff.currentAction?.problem?.prompt, problem, view: activeMath.view }),
              action: 'ask', learnerQuestion: learnerResponse, ...helpHistory, phase: 'teaching' }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || !body?.reply) throw new Error(body?.error || 'Mr. Slate could not help with that math yet.')
          if (snapshotServiceRef.current?.writesFenced || mathSessionRef.current?.activityId !== originalActivityId || mathSessionRef.current?.revision !== activeMath.revision || liftoffRef.current?.turnNumber !== originalTurnNumber) return
          const reply = String(body.reply).trim()
          appendTranscript('assistant', reply, { kind: 'line_help', activityId: originalActivityId })
          mathPendingRef.current = null
          setMathPending(null)
          setAnswer('')
          setMathError('')
          await persistLiftoffSnapshot()
          void speak(reply)
          return
        }
        if (route.kind === 'entry' && route.locations.length) {
          const updated = updateMathSessionView(activeMath, route.view, {
            activityId: activeMath.activityId, expectedRevision: activeMath.revision, requestId: slateMathRequestId('input'),
          })
          if (!updated.ok) { setMathError(updated.error); return }
          activeMath = updated.state
          mathSessionRef.current = activeMath
          setMathSession(activeMath)
          setMathError('')
          scheduleMathSnapshot()
        }
        const gridComplete = slateMathSubmissionReady({ math: currentMathSpec, snapshot: activeMath, activityId: activeMath.activityId })
        if (!gridComplete) {
          if (route.kind === 'entry') setAnswer('')
          setMathError('Your entry was added. Complete the remaining highlighted math locations.')
          return
        }
        const existing = mathPendingRef.current
        const unchangedPending = existing?.submission?.activityId === activeMath.activityId &&
          activeMath.revision === existing.submission.submittedRevision + 1 &&
          existing.turnNumber === currentLiftoff.turnNumber &&
          slateMathPendingMatchesText({ pending: existing, activityId: activeMath.activityId, revision: activeMath.revision, turnNumber: currentLiftoff.turnNumber, text: learnerResponse })
        if (unchangedPending) {
          pending = existing
        } else {
          const submitted = submitMathSession(activeMath, {
            activityId: activeMath.activityId,
            expectedRevision: activeMath.revision,
            requestId: slateMathRequestId('submit'),
          })
          if (!submitted.ok) {
            setMathError(submitted.error)
            return
          }
          mathSessionRef.current = submitted.state
          setMathSession(submitted.state)
          pending = {
            turnNumber: liftoff.turnNumber,
            learnerResponse,
            textLocation: selectedMathTextLocation || '',
            submission: submitted.submission,
            mathSession: submitted.state,
          }
          mathPendingRef.current = pending
          setMathPending(pending)
          appendTranscript('user', `Math response: ${formatSlateMathTranscript(problem, submitted.submission.entries)}${route.kind !== 'entry' && learnerResponse ? `\nExplanation: ${learnerResponse}` : ''}`, {
            kind: 'math_submission',
            activityId: submitted.submission.activityId,
            requestId: submitted.submission.requestId,
            submittedRevision: submitted.submission.submittedRevision,
          })
          if (!await persistLiftoffSnapshot()) throw new Error('Your math answer could not be safely saved. Please submit it again.')
        }
      } else {
        // One learner answer, whether mentally calculated, written, or copied from scratch.
        const previous = mathPendingRef.current
        if (previous?.kind === 'text_answer' && previous.turnNumber === currentLiftoff.turnNumber && previous.learnerResponse === learnerResponse) {
          pending = previous
        } else {
          const savedWork = currentMathSpec && activeMath && slateMathSessionMatchesSpec({
            math: currentMathSpec, snapshot: activeMath, activityId: activeMath.activityId, phase: 'teaching',
          }) ? activeMath : null
          pending = { kind: 'text_answer', turnNumber: currentLiftoff.turnNumber, learnerResponse,
            mathSession: savedWork, mathWorkingNotes: savedWork ? mathWorkingNotesRef.current : null }
          mathPendingRef.current = pending
          setMathPending(pending)
          appendTranscript('user', learnerResponse)
          if (!await persistLiftoffSnapshot()) throw new Error('Your answer could not be safely saved. Please submit it again.')
        }
      }

      if (snapshotServiceRef.current?.writesFenced) return
      const submittedState = liftoffRef.current
      const turn = await postSlateJudgmentWithRetry({
        url: '/api/slate-liftoff',
        body: {
          mode: 'turn', lesson, state: submittedState,
          ...(pending
            ? (pending.learnerResponse ? { learnerResponse: pending.learnerResponse } : {})
            : (learnerResponse ? { learnerResponse } : {})),
          ...(pending?.submission
            ? { mathSession: pending.mathSession, mathSubmission: pending.submission }
            : (pending?.mathSession ? { mathSession: pending.mathSession, mathWorkingNotes: pending.mathWorkingNotes } : {})),
        },
        isValid: (result) => result?.ok === true && typeof result.learnerMessage === 'string' &&
          Boolean(result.learnerMessage.trim()) && Boolean(result.nextAction),
        stillCurrent: () => componentActiveRef.current && !snapshotServiceRef.current?.writesFenced &&
          liftoffRef.current?.turnNumber === submittedState.turnNumber,
        onRetry: () => setJudgmentRetryNotice('Mr. Slate is still checking your saved answer. Retrying automatically.'),
      })
      setJudgmentRetryNotice('')
      if (snapshotServiceRef.current?.writesFenced) return
      if (pending?.submission && !slateMathReceiptMatches({
        receipt: turn.mathReceipt,
        pending,
        currentActivityId: mathSessionRef.current?.activityId,
        currentRevision: mathSessionRef.current?.revision,
        currentTurnNumber: liftoffRef.current?.turnNumber,
      })) throw new Error('That math response is no longer current. Your work was kept so you can submit it again.')
      if (liftoffRef.current?.turnNumber !== submittedState.turnNumber) return

      const nextState = applyLiftoffTurn(submittedState, turn)
      if (pending) {
        if (pending.submission) {
          // Finish a valid submission from a session saved before this change.
          const archived = appendSlateMathArchive(mathArchiveRef.current, pending.mathSession, {
            activityId: pending.submission.activityId,
            requestId: pending.submission.requestId,
            submittedRevision: pending.submission.submittedRevision,
            turnNumber: pending.turnNumber,
          })
          if (!archived.ok) throw new Error(archived.error)
          mathArchiveRef.current = archived.archive
          setMathArchive(archived.archive)
        } else if (pending.kind === 'text_answer' && pending.mathSession) {
          const entries = pending.mathSession.view?.entries || {}
          const notes = pending.mathWorkingNotes?.notes || {}
          if (Object.keys(entries).length || Object.keys(notes).length) {
            const archived = appendSlateMathArchive(mathArchiveRef.current, pending.mathSession, {
              activityId: pending.mathSession.activityId,
              requestId: 'scratch:' + String(pending.turnNumber),
              submittedRevision: pending.mathSession.revision,
              turnNumber: pending.turnNumber,
              kind: 'optional_work',
              workingNotes: notes,
            })
            if (!archived.ok) throw new Error(archived.error)
            mathArchiveRef.current = archived.archive
            setMathArchive(archived.archive)
          }
        }
        mathPendingRef.current = null
        setMathPending(null)
        mathSessionRef.current = null
        setMathSession(null)
        mathWorkingNotesRef.current = null
        setMathWorkingNotes(null)
        mathActivityKeyRef.current = ''
        setAnswer('')
        setMathError('')
      }
      liftoffRef.current = nextState
      setLiftoff(nextState)
      setSlateText(turn.learnerMessage)
      const readyForTest = nextState.procedureReleased && liftoffReleaseReady(nextState)
      const nextQuestion = readyForTest ? '' : String(nextState.currentAction?.problem?.prompt || '').trim()
      const { feedback, pendingAdvance: advance } = prepareSlateLiftoffAdvance(
        turn.learnerMessage, nextQuestion, { turnNumber: nextState.turnNumber, readyForTest }
      )
      if (!advance) throw new Error('Mr. Slate did not prepare the next question. Your progress has been retained.')
      // Evaluation and evidence are already complete. Reveal only the feedback;
      // the learner chooses when the next question or test begins.
      pendingAdvanceRef.current = advance
      setPendingAdvance(advance)
      setAdvanceError('')
      setQuestionPending(true)
      if (feedback) appendTranscript('assistant', feedback)
      if (!await persistLiftoffSnapshot({
        phase: 'active', liftoff: nextState, slateText: turn.learnerMessage, pendingAdvance: advance,
      })) throw new Error('The next question could not be safely saved. Your progress is retained; try Next again.')
      // Speech may continue while the learner considers the feedback. Next is
      // a separate choice; the audio ending never advances the lesson.
      if (feedback) void speak(feedback)
    } catch (cause) {
      if (pendingAdvanceRef.current) setAdvanceError(cause?.message || 'Mr. Slate could not save the next question yet.')
      else if (activeMath) setMathError(cause?.message || 'Mr. Slate could not continue Liftoff. Your math work was kept.')
      else setError(cause?.message || 'Mr. Slate could not continue Liftoff.')
    } finally {
      setJudgmentRetryNotice('')
      // A rejected/incomplete answer or completed help turn can be retried.
      // A successfully advanced turn stays silent until its next question opens.
      if (!pendingAdvanceRef.current && liftoffRef.current?.turnNumber === currentLiftoff.turnNumber) {
        reminderSubmittedRef.current = false
        reminderActivityRef.current = Date.now()
      }
      setBusy(false)
      submitLockRef.current = false
    }
  }, [answer, appendTranscript, busy, lesson, lineHelpBusy, lineHelpTarget, persistLiftoffSnapshot, phase, scheduleMathSnapshot, selectedMathTextLocation, speak, stopReminderSpeech])

  const settleConcludedAttempt = useCallback(async (status, results, pin = '', note = '') => {
    const activeSession = sessionRef.current
    if (!activeSession?.id || snapshotServiceRef.current?.writesFenced) throw new Error('This attempt is no longer active.')
    const state = liftoffRef.current
    const reply = await requestSlateConclusion('/conclude', {
      executionSessionId: activeSession.id, learnerId, lessonKey, occurrenceId: activeSession.occurrenceId || occurrenceId,
      browserSessionId: browserSessionIdRef.current, lessonTitle: lesson?.title || lessonKey, subject: lesson?.subject,
      state, assessmentStatus: status, results, pin, note,
    })
    const record = reply.record
    if (!record?.id) throw new Error('The conclusion was not verified.')
    completionSettledRef.current = true
    try { localStorage.setItem(resultMarkerKey, activeSession.id) } catch {}
    setCompletedRecordId(record.id)
    setConcludedRecord(record)
    setTestResults(record.test_results || [])
    setFinalPercentage(record.independent_test_percentage)
    setCompletedReport(null)
    setConclusionOpen(false)
    setPhase('complete')
    const message = status === 'selected'
      ? `This attempt is finished. Your selected-skills test score is ${record.independent_test_percentage} percent. We can work on the other skills another time.`
      : 'This attempt is finished for today. Your work has been saved.'
    appendTranscript('assistant', message)
    setSlateText(message)
    try { await updateTranscriptLiveSegment({ learnerId, learnerName: localStorage.getItem('learner_name') || '',
      lessonId: lessonKey, lessonTitle: lesson?.title || lessonKey, startedAt: startedAtRef.current || new Date().toISOString(),
      lines: transcriptRef.current, teacher: 'slate' }) } catch {}
    try { await snapshotServiceRef.current?.deleteSnapshot?.() } catch {}
    void speak(message)
    return record
  }, [learnerId, lessonKey, occurrenceId, lesson?.title, lesson?.subject, resultMarkerKey, appendTranscript, speak])

  const openConclusionReview = useCallback(async () => {
    if (busy || exiting || conclusionLockRef.current || submitLockRef.current || assessmentSubmitLockRef.current) return
    const pin = await requestFacilitatorPinException({ title: 'Review this attempt', message: 'Enter the facilitator PIN to review the learning and decide how to proceed.' })
    if (!pin) return
    conclusionPinRef.current = pin
    setConclusionError('')
    setConclusionNote('')
    setConclusionOpen(true)
    audioRef.current?.pause()
  }, [busy, exiting])

  const decideConclusion = useCallback(async (choice) => {
    if (conclusionLockRef.current || !conclusionPinRef.current || busy || snapshotServiceRef.current?.writesFenced) return
    const pin = conclusionPinRef.current
    conclusionLockRef.current = true
    setBusy(true)
    setConclusionError('')
    try {
      if (choice === 'selected') {
        const current = liftoffRef.current
        const activeSession = sessionRef.current
        if (!activeSession?.id || phase !== 'active') throw new Error('This attempt is no longer teaching.')
        if (!await persistLiftoffSnapshot({ liftoff: current })) throw new Error('Progress could not be saved.')
        const reply = await requestSlateConclusion('', {
          mode: 'prepare_test', selectedAssessment: true, pin, lesson, state: current, note: conclusionNote,
          executionSessionId: activeSession.id, learnerId, lessonKey, occurrenceId: activeSession.occurrenceId || occurrenceId,
          browserSessionId: browserSessionIdRef.current, lessonTitle: lesson?.title, subject: lesson?.subject,
        })
        const approved = reply.approved
        if (!approved?.plan || !approved.instructional_state || !approved.test_items?.length) throw new Error('No approved assessment was saved.')
        const next = { ...approved.instructional_state, assessmentPlan: approved.plan }
        liftoffRef.current = next
        setLiftoff(next)
        pendingAdvanceRef.current = null
        setPendingAdvance(null)
        introTeachingRef.current = null
        setIntroTeaching(null)
        setQuestionPending(false)
        setConclusionOpen(false)
        await beginIndependentAssessment(lesson, next, approved.test_items)
      } else if (choice === 'pause') {
        if (!await persistLiftoffSnapshot()) throw new Error('Progress could not be saved.')
        audioRef.current?.pause()
        musicAudioRef.current?.pause()
        router.push('/learn')
      } else {
        await settleConcludedAttempt(liftoffRef.current?.assessmentPlan ? 'interrupted' : 'not_assessed',
          liftoffRef.current?.assessmentPlan ? testResults : [], pin, conclusionNote)
      }
      conclusionPinRef.current = null
    } catch (error) {
      setConclusionError(error?.message || 'The decision could not be saved. Your progress is retained.')
    } finally {
      setBusy(false)
      conclusionLockRef.current = false
    }
  }, [busy, phase, persistLiftoffSnapshot, lesson, learnerId, lessonKey, occurrenceId, beginIndependentAssessment, router, settleConcludedAttempt, testResults, conclusionNote])

  const finishLesson = useCallback(async (results, { stillOwns = finishOwnershipRef.current || (() => true) } = {}) => {
    if (!stillOwns()) return
    const alignment = validateSlateTestAlignment({ lesson, liftoff, testItems: testItemsRef.current })
    if (!alignment.ok || results.length !== testItemsRef.current.length) {
      throw new Error('The independent test did not verify every essential Liftoff objective. No completion or mastery score was recorded.')
    }
    const score = summarizeSlateTestResults(results)
    if (!score.complete) throw new Error('An independent test response still needs evaluation. No grade was recorded.')
    if (liftoff?.assessmentPlan) {
      await settleConcludedAttempt('selected', results)
      return
    }
    const percentage = score.percentage
    setFinalPercentage(percentage)
    const activeSession = sessionRef.current
    if (!activeSession?.id) throw new Error('The Liftoff session identity was lost before completion.')

    const completed = await endLessonSession(activeSession.id, {
      reason: 'completed',
      learnerId,
      lessonId: lessonKey,
      occurrenceId: activeSession.occurrenceId || occurrenceId,
      metadata: { source: 'slate-liftoff', test_percentage: percentage,
        test_points: score.points, test_total: score.total, test_partial: score.partial },
    })
    if (!completed) throw new Error('The lesson assessment finished, but the protected Syllabus completion could not be verified.')
    completionSettledRef.current = true
    // Never reopen a finished execution as a new test, even if later trace writes fail.
    try { localStorage.setItem(resultMarkerKey, activeSession.id) } catch {}
    if (!stillOwns()) return

    try {
      await masteryEvidenceClientRef.current?.recordSessionEnded?.({ reason: 'completed', testPercentage: percentage })
    } catch (e) {
      console.warn('[Slate Liftoff] canonical mastery evidence finalization failed', e)
    }
    if (!stillOwns()) return

    let liftoffEvidenceSaved = false
    try {
      const recorded = await recordSlateLiftoffEvidence({
        learnerId,
        lessonKey,
        occurrenceId: activeSession.occurrenceId || occurrenceId,
        executionSessionId: activeSession.id,
        lessonTitle: lesson?.title || lessonKey,
        subject: lesson?.subject || null,
        testPercentage: percentage,
        liftoff,
      })
      liftoffEvidenceSaved = true
      setCompletedRecordId(recorded?.id || null)
    } catch (e) {
      console.error('[Slate Liftoff] durable responsibility trace save failed', e)
    }
    if (!stillOwns()) return

    if (liftoffEvidenceSaved) {
      try { await snapshotServiceRef.current?.deleteSnapshot?.() } catch {}
    }

    try {
      const learnerName = localStorage.getItem('learner_name') || ''
      await updateTranscriptLiveSegment({
        learnerId,
        learnerName,
        lessonId: lessonKey,
        lessonTitle: lesson?.title || lessonKey,
        startedAt: startedAtRef.current || new Date().toISOString(),
        lines: transcriptRef.current,
        teacher: 'slate',
      })
    } catch {}
    if (!stillOwns()) return

    const completionText = percentage == null
      ? 'Lesson complete.'
      : `Lesson complete. Your independent test score is ${percentage} percent.`
    setSlateText(completionText)
    appendTranscript('assistant', completionText)
    setPhase('complete')
    if (liftoffEvidenceSaved) void loadCompletedReport(activeSession.id).catch((error) => setResultReviewError(error?.message || 'Could not load facilitator review options.'))
    void speak(completionText)
  }, [appendTranscript, learnerId, lesson?.subject, lesson?.title, lessonKey, liftoff, occurrenceId, speak, loadCompletedReport, resultMarkerKey, settleConcludedAttempt])

  const submitAssessmentAnswer = useCallback(async (choiceValue = null) => {
    const item = currentAssessment
    let rawAnswer = choiceValue == null ? assessmentAnswer.trim() : String(choiceValue)
    if (phase !== 'test' || !item || busy || assessmentSubmitLockRef.current || snapshotServiceRef.current?.writesFenced) return
    if (!rawAnswer && !assessmentMathPendingRef.current?.status) return
    const submittedIndex = assessmentIndex
    const submittedQuestion = questionText(item)
    const executionSessionId = sessionRef.current?.id
    const stillOwnsItem = () => !snapshotServiceRef.current?.writesFenced &&
      sessionRef.current?.id === executionSessionId && assessmentIndexRef.current === submittedIndex &&
      questionText(currentAssessmentItems[submittedIndex]) === submittedQuestion
    assessmentSubmitLockRef.current = true
    setJudgmentRetryNotice('')
    setBusy(true)
    try {
      let pending = assessmentMathPendingRef.current
      const pendingMatches = pending?.index === submittedIndex && pending?.question === submittedQuestion
      if (!pendingMatches) pending = null

      if (pending?.status === 'advance') {
        const nextIndex = pending.index + 1
        assessmentMathPendingRef.current = null
        setAssessmentMathPending(null)
        assessmentMathSessionRef.current = null
        setAssessmentMathSession(null)
        assessmentMathWorkingNotesRef.current = null
        setAssessmentMathWorkingNotes(null)
        assessmentMathKeyRef.current = ''
        assessmentMathFingerprintRef.current = ''
        assessmentMathTextRef.current = ''
        assessmentMathTextLocationRef.current = ''
        setAssessmentMathTextLocation('')
        setAssessmentMathError('')
        setAssessmentAnswer('')
        setAssessmentIndex(nextIndex)
        appendTestQuestion(currentAssessmentItems[nextIndex], nextIndex)
        if (!await persistLiftoffSnapshot({ phase: 'test', assessmentIndex: nextIndex, testResults: pending.nextResults })) {
          throw new Error('The test response could not be safely saved yet. Please submit it again.')
        }
        return
      }
      if (pending?.status === 'finish') {
        if (stillOwnsItem()) {
          finishOwnershipRef.current = stillOwnsItem
          await finishLesson(pending.nextResults)
        }
        return
      }

      if (!pending) {
        const workingSession = assessmentMathResolution.kind === 'math' && assessmentMathMatches
          ? assessmentMathSessionRef.current : null
        const hasWorking = Boolean(workingSession && (
          Object.keys(workingSession.view?.entries || {}).length || Object.keys(assessmentMathWorkingNotesRef.current?.notes || {}).length
        ))
        pending = {
          id: slateMathRequestId('assessment'), index: submittedIndex, question: submittedQuestion,
          answer: rawAnswer, status: 'judge', transcriptRecorded: false,
          ...(hasWorking ? { working: { source: assessmentMathResolution.source,
            snapshot: workingSession, notes: assessmentMathWorkingNotesRef.current?.notes || {} } } : {}),
        }
        assessmentMathPendingRef.current = pending
        setAssessmentMathPending(pending)
        if (!await persistLiftoffSnapshot()) throw new Error('The test response could not be safely saved yet. Please submit it again.')
      }
      if (pending?.status === 'judge') {
        const judgment = await judgeAssessmentItem(item, pending.answer, {
          stillCurrent: () => componentActiveRef.current && stillOwnsItem(),
          onRetry: () => setJudgmentRetryNotice('Mr. Slate is still checking your saved answer. Retrying automatically.'),
        })
        setJudgmentRetryNotice('')
        if (!stillOwnsItem()) return
        pending = {
          ...pending,
          status: 'evidence',
          result: { question: submittedQuestion, answer: pending.answer,
            correct: judgment.status === 'correct', judgmentStatus: judgment.status,
            judgmentReason: judgment.reason, expected: expectedText(item),
            ...(pending.working ? { mathWorking: pending.working } : {}) },
        }
        assessmentMathPendingRef.current = pending
        setAssessmentMathPending(pending)
        if (!await persistLiftoffSnapshot()) throw new Error('The test response could not be safely saved yet. Please submit it again.')
      }


      if (!stillOwnsItem()) return
      if (!pending.transcriptRecorded) {
        appendTestQuestion(item, submittedIndex)
        appendTranscript('user', pending.answer)
        pending = { ...pending, transcriptRecorded: true }
        assessmentMathPendingRef.current = pending
        setAssessmentMathPending(pending)
        if (!await persistLiftoffSnapshot()) throw new Error('The test response could not be safely saved yet. Please submit it again.')
      }

      if (!pending.evidenceRecorded) {
        const masteryOutcome = await recordCanonicalMasteryAnswer({
          item, index: submittedIndex, answer: pending.answer, correct: pending.result.correct,
          judgment: { status: pending.result.judgmentStatus, reason: pending.result.judgmentReason },
        })
        if (!stillOwnsItem()) return
        pending = {
          ...pending,
          evidenceRecorded: true,
          result: { ...pending.result, ...(masteryOutcome ? { masteryOutcome } : {}) },
        }
        assessmentMathPendingRef.current = pending
        setAssessmentMathPending(pending)
        if (!await persistLiftoffSnapshot()) throw new Error('The test response could not be safely saved yet. Please submit it again.')
      }

      const alreadySaved = testResults.some((entry) => entry?.submissionId === pending.id)
      const result = { ...pending.result, submissionId: pending.id, itemId: item.id, objectiveId: item.objectiveId || item.objective_id, demandType: item.demandType, criterion: item.criterion }
      const nextResults = [...testResults, result]
      let savedResults = alreadySaved ? testResults : nextResults
      if (liftoffRef.current?.assessmentPlan) {
        const activeSession = sessionRef.current
        const recorded = await requestSlateConclusion('/conclude', { action: 'answer', executionSessionId: activeSession.id,
          learnerId, lessonKey, occurrenceId: activeSession.occurrenceId || occurrenceId, browserSessionId: browserSessionIdRef.current,
          results: [result] })
        if (!Array.isArray(recorded.results)) throw new Error('The selected assessment response could not be saved.')
        savedResults = recorded.results
      }
      setTestResults(savedResults)
      const hasNextAssessment = submittedIndex + 1 < testItems.length
      pending = { ...pending, status: hasNextAssessment ? 'advance' : 'finish', nextResults: savedResults }
      assessmentMathPendingRef.current = pending
      setAssessmentMathPending(pending)
      if (!await persistLiftoffSnapshot({ phase: 'test', assessmentIndex: submittedIndex, testResults: savedResults })) {
        throw new Error('The test response could not be safely saved yet. Please submit it again.')
      }
      if (!stillOwnsItem()) return
      if (hasNextAssessment) {
        const nextIndex = submittedIndex + 1
        assessmentMathPendingRef.current = null
        setAssessmentMathPending(null)
        assessmentMathSessionRef.current = null
        setAssessmentMathSession(null)
        assessmentMathWorkingNotesRef.current = null
        setAssessmentMathWorkingNotes(null)
        assessmentMathKeyRef.current = ''
        assessmentMathFingerprintRef.current = ''
        assessmentMathTextRef.current = ''
        assessmentMathTextLocationRef.current = ''
        setAssessmentMathTextLocation('')
        setAssessmentMathError('')
        setAssessmentAnswer('')
        setAssessmentIndex(nextIndex)
        appendTestQuestion(currentAssessmentItems[nextIndex], nextIndex)
        await persistLiftoffSnapshot({ phase: 'test', assessmentIndex: nextIndex, testResults: savedResults })
        return
      }
      finishOwnershipRef.current = stillOwnsItem
      if (alreadySaved) await finishLesson(savedResults)
      else await finishLesson(nextResults)
    } catch (cause) {
      setAssessmentMathError(cause?.message || 'The independent assessment could not continue.')
    } finally {
      setJudgmentRetryNotice('')
      setBusy(false)
      assessmentSubmitLockRef.current = false
    }
  }, [appendTestQuestion, appendTranscript, assessmentAnswer, assessmentIndex, assessmentMathMatches, assessmentMathResolution, busy, currentAssessment, currentAssessmentItems, finishLesson, persistLiftoffSnapshot, phase, recordCanonicalMasteryAnswer, scheduleMathSnapshot, testItems.length, testResults, learnerId, lessonKey, occurrenceId])

  if (phase === 'resume_choice') {
    return (
      <div data-slate-liftoff-resume-choice style={{ minHeight: '100dvh', background: C.bg, color: C.text, fontFamily: C.font }}>
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1200,
          background: 'rgba(0,0,0,0.80)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 20,
        }}>
          <div role="dialog" aria-modal="true" aria-labelledby="slate-liftoff-resume-title" aria-busy={resumeChoiceBusy} style={{
            background: C.surface, borderRadius: 18,
            width: 'min(92vw, 360px)',
            boxShadow: `0 12px 48px rgba(0,0,0,0.6), 0 0 0 2px ${C.accent}`,
            padding: '28px 24px', textAlign: 'center',
          }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>👋</div>
            <h1 id="slate-liftoff-resume-title" style={{ color: C.text, fontWeight: 800, fontSize: 18, margin: '0 0 8px' }}>Welcome back!</h1>
            <p style={{ color: C.muted, fontSize: 14, lineHeight: 1.6, margin: '0 0 24px' }}>
              You were in the middle of <strong style={{ color: C.text }}>“{resumeLessonTitle}”</strong> with Mr. Slate.
              <br />
              {resumeChoiceBusy ? 'Preparing your lesson…' : 'Would you like to pick up where you left off?'}
            </p>
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
              <button type="button" onClick={() => chooseLiftoffResume('resume')} disabled={resumeChoiceBusy} style={{
                flex: 1, background: C.accent, color: C.bg, border: 'none',
                borderRadius: 10, padding: '11px 0', cursor: resumeChoiceBusy ? 'wait' : 'pointer',
                fontWeight: 800, fontSize: 15, fontFamily: 'inherit',
                opacity: resumeChoiceBusy ? 0.7 : 1,
              }}>▶ Resume</button>
              <button type="button" onClick={() => chooseLiftoffResume('restart')} disabled={resumeChoiceBusy} style={{
                flex: 1, background: C.surface2, color: C.muted,
                border: `1px solid ${C.border}`, borderRadius: 10, padding: '11px 0',
                cursor: resumeChoiceBusy ? 'wait' : 'pointer',
                fontWeight: 700, fontSize: 15, fontFamily: 'inherit',
                opacity: resumeChoiceBusy ? 0.7 : 1,
              }}>↺ Restart</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'loading' || phase === 'preparing_test') {
    return <div style={{ minHeight: '100vh', background: C.bg, color: C.muted, display: 'grid', placeItems: 'center', fontFamily: C.font }}>{phase === 'loading' && openingPreview ? (
      <TeacherOpeningPreview text={openingPreview} onSkip={() => recordedOpeningRef.current?.cancel()} />
    ) : phase === 'preparing_test' ? 'PREPARING OBJECTIVE-ALIGNED TEST...' : 'PREPARING LIFTOFF...'}</div>
  }

  if (phase === 'error') {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, color: C.text, display: 'grid', placeItems: 'center', padding: 24, fontFamily: C.font }}>
        <div style={{ maxWidth: 680, width: '100%', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 24 }}>
          <h1 style={{ marginTop: 0, fontSize: 22 }}>Liftoff stopped</h1>
          <p style={{ color: C.red, lineHeight: 1.6 }}>{error}</p>
          <button onClick={() => router.push('/learn')} style={{ padding: '10px 16px', cursor: 'pointer' }}>Return to lessons</button>
        </div>
      </div>
    )
  }


  if (phase === 'complete') {
    const selectedReviewSource = resultReviewTarget ? resolveFacilitatorQuestionSource(lesson, { question: resultReviewTarget.question }) : null
    return (
      <div data-slate-completed-results style={{ height: 'calc(100dvh - clamp(56px, 9svh, 72px))', minHeight: 0, background: C.bg, color: C.text, fontFamily: C.font, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <header style={{ flexShrink: 0, borderBottom: `1px solid ${C.border}`, padding: '10px 16px', display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>MR. SLATE · INDEPENDENT TEST RESULTS</strong>
          <button type="button" onClick={closeCompletedResults} style={{ padding: '10px 16px', cursor: 'pointer', fontWeight: 800 }}>CLOSE RESULTS</button>
        </header>
        <main data-slate-results-scroll style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch', padding: '16px 20px 48px' }}>
          <div style={{ width: '100%', maxWidth: 760, margin: '0 auto' }}>
            <ReviewTeacherVideoStage teacher="slate" ref={videoRef} />
            <h1 style={{ fontSize: 24 }}>{concludedRecord ? 'Attempt concluded' : 'Independent Test Results'}</h1>
            {concludedRecord && <section style={{ margin: '16px 0', padding: 12, border: '1px solid currentColor', borderRadius: 8 }}>
              <strong>{concludedRecord.assessment_status === 'selected' ? 'Selected-objective assessment' : concludedRecord.assessment_status === 'interrupted' ? 'Assessment interrupted' : 'Not assessed'}</strong>
              <p>Whole-lesson mastery has not been established.</p>
              {concludedRecord.assessment_status === 'selected' && <p>Objective coverage: {concludedRecord.assessment_plan?.selectedObjectiveIds?.length || 0} of {concludedRecord.assessment_plan?.originalObjectiveIds?.length || 0}</p>}
              {(concludedRecord.assessment_plan?.deferredObjectives || []).length > 0 && <p>Deferred: {concludedRecord.assessment_plan.deferredObjectives.map(c => c.name || c.id).join('; ')}</p>}
              {concludedRecord.assessment_plan?.unresolvedReleaseCriteria?.length > 0 && <p>Still to verify: {concludedRecord.assessment_plan.unresolvedReleaseCriteria.join(', ')}</p>}
              {concludedRecord.conclusion_note && <p>Facilitator note: {concludedRecord.conclusion_note}</p>}
            </section>}
            {(!concludedRecord || concludedRecord.assessment_status === 'selected') && <SlateIndependentTestReport items={testResults} percentage={finalPercentage}
              report={completedReport}
              reviewsUnavailable={resultReviewsUnavailable || !completedRecordId}
              onGradeReview={!concludedRecord && completedRecordId && !resultReviewsUnavailable ? (row) => { setResultReviewTarget(row); setResultReviewKind('grade'); setResultReviewError('') } : null}
              onQuestionReview={!concludedRecord && completedRecordId && !resultReviewsUnavailable ? (row) => { setResultReviewTarget(row); setResultReviewKind('question'); setResultReviewError('') } : null}
            />}
            {concludedRecord?.assessment_status === 'interrupted' && <p>{testResults.length} evaluated responses were retained. No final test score was assigned.</p>}
            {resultReviewError && <p role="alert" style={{ color: C.red, fontWeight: 700 }}>{resultReviewError}</p>}
            {!concludedRecord && <p style={{ color: C.muted }}>This independent test was completed without help during the test. Partial answers receive half a point; only correct answers establish independent mastery evidence. Facilitator changes are recorded separately.</p>}
          </div>
        </main>
        <footer style={{ flexShrink: 0, padding: '10px 16px', borderTop: `1px solid ${C.border}`, background: C.bg, textAlign: 'right' }}>
          <button type="button" onClick={closeCompletedResults} style={{ padding: '10px 18px', cursor: 'pointer', fontWeight: 800 }}>CLOSE RESULTS</button>
        </footer>
        <FacilitatorOverrideModal
          open={resultReviewKind === 'grade'} onClose={() => setResultReviewKind(null)}
          teacher="Mr. Slate" targetType="result"
          targets={resultReviewTarget ? [{ ...resultReviewTarget, text: resultReviewTarget.question }] : []}
          onOutcome={correctCompletedGrade}
        />
        <FacilitatorOverrideModal
          open={resultReviewKind === 'question'} onClose={() => setResultReviewKind(null)}
          teacher="Mr. Slate" targetType="question"
          targets={resultReviewTarget ? [{ ...resultReviewTarget, text: resultReviewTarget.question }] : []}
          onRegenerate={regenerateCompletedQuestion}
          allowSourceRevision={canCreateFacilitatorSourceRevision(lessonKey, selectedReviewSource)}
          onSourceRevision={reviseCompletedQuestionSource}
        />
        <audio ref={audioRef} style={{ display: 'none' }} />
      </div>
    )
  }

  const isAssessment = phase === 'test'
  const lessonInteractionHeld = Boolean(lineHelpTarget) || lineHelpBusy || conclusionOpen
  const structuredMathPresented = Boolean(activeMathSpec && !questionPending && !introTeaching)
  const activeMathTranscriptContent = phase === 'active' ? (
    <div data-slate-active-math-transcript-tail style={{ marginTop: 12, paddingTop: 8 }}>
      {structuredMathPresented && <>
      {activeMathMatches && (activeScratchProblem && activeScratchSession ? (
        <fieldset disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced} style={{ border: 0, padding: 0, margin: '10px 0 0', minWidth: 0 }}>
          <VerticalMathWorkspace
            problem={activeScratchProblem}
            view={activeScratchSession.view}
            onViewChange={(nextView) => changeScratchView(false, nextView)}
            onOpenNumberPad={(event, onChange) => openSlateInput(event, onChange, 'number')}
            notes={activeScratchNotes}
            onNotesChange={(nextNotes) => changeScratchNotes(false, nextNotes)}
            scratchPartialEntries={activeScratchDraft?.partialEntriesByOperation?.multiplication || {}}
            onScratchPartialEntriesChange={(entries) => changeScratchPartialEntries(false, entries)}
            selectedLocation={activeScratchOperation === activeMathSpec.operation ? (selectedMathTextLocation || null) : null}
            onCellSelect={activeScratchOperation === activeMathSpec.operation ? (location) => {
              if (mathSession.view.editable.includes(location)) setSelectedMathTextLocation(location)
            } : undefined}
            phase="teaching"
            showCheck={false}
            showFullAnswerInputs={false}
            embeddedScratch
            footer={
              <button type="button" onClick={() => { setAnswer((current) => insertSlateMathResult(current, activeWorkspaceValue)); answerInputRef.current?.focus() }} disabled={busy || lessonInteractionHeld || !activeWorkspaceValue} style={{ cursor: activeWorkspaceValue ? 'pointer' : 'default' }}>USE THIS RESULT IN ANSWER</button>
            }
          />
        </fieldset>
      ) : (
        <div role="alert" style={{ color: C.muted, fontWeight: 700 }}>The scratch workspace is unavailable.</div>
      ))}
      {mathError && <div role="status" style={{ color: C.red, fontWeight: 700, marginTop: 10 }}>{mathError}</div>}
      </>}

    </div>
  ) : null

  // Text-entry test answers use the same composer position as Liftoff,
  // outside the transcript. Choice buttons and question math stay in the transcript.
  const assessmentWrittenAnswerMode = !isAssessment || !currentAssessment ? null
    : assessmentMathResolution.kind === 'invalid' && questionType(currentAssessment) === 'shortanswer' ? 'invalid-math'
    : assessmentMathResolution.kind === 'math'
      ? (questionType(currentAssessment) === 'multiplechoice' ? null : 'math')
      : ['multiplechoice', 'truefalse'].includes(questionType(currentAssessment)) ? null : 'text'

  const assessmentTranscriptContent = isAssessment && currentAssessment ? (
    <div data-slate-test-transcript-tail style={{ marginTop: 12, paddingTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
                <div style={{ color: C.muted, fontSize: 12 }}>TEST {assessmentIndex + 1}/{currentAssessmentItems.length}</div>
                {phase === 'test' && <button type="button" onClick={() => void printIndependentTest()} disabled={testPrintBusy || busy} style={{ padding: '7px 10px', background: C.surface2, color: C.accent, border: '1px solid ' + C.border, borderRadius: 6, fontFamily: C.font, fontWeight: 800, cursor: testPrintBusy ? 'wait' : 'pointer' }}>{testPrintBusy ? 'PREPARING PRINT...' : 'PRINT TEST'}</button>}
              </div>
              {testPrintError && <div role="alert" style={{ color: C.red, fontSize: 12, marginBottom: 8 }}>{testPrintError}</div>}
              {assessmentMathResolution.kind === 'invalid' && questionType(currentAssessment) === 'shortanswer' ? null : assessmentMathResolution.kind === 'math' ? (
                <div style={{ display: 'grid', gap: 12 }}>
                  {assessmentMathMatches && (assessmentScratchProblem && assessmentScratchSession ? (
                    <fieldset disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                      <VerticalMathWorkspace
                        problem={assessmentScratchProblem}
                        view={assessmentScratchSession.view}
                        onViewChange={(nextView) => changeScratchView(true, nextView)}
                        onOpenNumberPad={(event, onChange) => openSlateInput(event, onChange, 'number')}
                        notes={assessmentScratchNotes}
                        onNotesChange={(nextNotes) => changeScratchNotes(true, nextNotes)}
                        scratchPartialEntries={assessmentScratchDraft?.partialEntriesByOperation?.multiplication || {}}
                        onScratchPartialEntriesChange={(entries) => changeScratchPartialEntries(true, entries)}
                        selectedLocation={assessmentScratchOperation === assessmentMathSpec.operation ? (assessmentMathTextLocation || null) : null}
                        onCellSelect={assessmentScratchOperation === assessmentMathSpec.operation ? (location) => {
                          if (assessmentMathSession.view.editable.includes(location)) {
                            assessmentMathTextLocationRef.current = location
                            setAssessmentMathTextLocation(location)
                            scheduleMathSnapshot()
                          }
                        } : undefined}
                        showCheck={false}
                        phase="test"
                        showFullAnswerInputs={false}
                        embeddedScratch
                        footer={questionType(currentAssessment) === 'multiplechoice' ? null : (
                          <button type="button" onClick={() => { const next = insertSlateMathResult(assessmentAnswer, assessmentWorkspaceValue); assessmentMathTextRef.current = next; setAssessmentAnswer(next); scheduleMathSnapshot() }} disabled={busy || snapshotServiceRef.current?.writesFenced || !assessmentWorkspaceValue} style={{ cursor: assessmentWorkspaceValue ? 'pointer' : 'default' }}>USE THIS RESULT IN ANSWER</button>
                        )}
                      />
                    </fieldset>
                  ) : (
                    <div role="alert" style={{ color: C.red, fontWeight: 700 }}>This test math item could not be opened. Your work has been kept.</div>
                  ))}
                  {questionType(currentAssessment) === 'multiplechoice' ? (
                  <div style={{ display: 'grid', gap: 8 }}>
                    {currentAssessment.choices.map((choice, index) => {
                      const letter = typeof choice === 'object' ? (choice.letter || String.fromCharCode(65 + index)) : String.fromCharCode(65 + index)
                      const text = typeof choice === 'object' ? (choice.text || choice.label || letter) : choice
                      return <button key={`${letter}-${index}`} disabled={busy || lessonInteractionHeld} onClick={() => void submitAssessmentAnswer(letter)} style={{ textAlign: 'left', padding: 12, cursor: 'pointer' }}>{letter}. {text}</button>
                    })}
                  </div>
                  ) : null}
                  {assessmentMathError && <div role="status" style={{ color: C.muted, fontWeight: 700 }}>{assessmentMathError}</div>}
                </div>
              ) : questionType(currentAssessment) === 'multiplechoice' ? (
                <div style={{ display: 'grid', gap: 8 }}>
                  {currentAssessment.choices.map((choice, index) => {
                    const letter = typeof choice === 'object' ? (choice.letter || String.fromCharCode(65 + index)) : String.fromCharCode(65 + index)
                    const text = typeof choice === 'object' ? (choice.text || choice.label || letter) : choice
                    return <button key={`${letter}-${index}`} disabled={busy || lessonInteractionHeld} onClick={() => void submitAssessmentAnswer(letter)} style={{ textAlign: 'left', padding: 12, cursor: 'pointer' }}>{letter}. {text}</button>
                  })}
                </div>
              ) : questionType(currentAssessment) === 'truefalse' ? (
                <div style={{ display: 'flex', gap: 10 }}>
                  <button disabled={busy || lessonInteractionHeld} onClick={() => void submitAssessmentAnswer('true')} style={{ flex: 1, padding: 12, cursor: 'pointer' }}>TRUE</button>
                  <button disabled={busy || lessonInteractionHeld} onClick={() => void submitAssessmentAnswer('false')} style={{ flex: 1, padding: 12, cursor: 'pointer' }}>FALSE</button>
                </div>
              ) : null}


    </div>
  ) : null

  return (
    <div className={styles.sessionShell} style={{ background: C.bg, color: C.text, fontFamily: C.font, display: 'flex', flexDirection: 'column', ...(sonomaKeyboard.keyboardHeight > 0 ? { height: `calc(100dvh - ${sonomaKeyboard.keyboardHeight}px)`, minHeight: 0, overflowY: 'auto' } : {}) }}>
          <FacilitatorOverrideModal
         open={slateTestOverrideOpen && phase === 'test'}
         onClose={() => setSlateTestOverrideOpen(false)} teacher="Mr. Slate"
         targetType="question"
         targets={currentAssessment ? [{ ...currentAssessment, text: questionText(currentAssessment), question: questionText(currentAssessment) }] : []}
         onRegenerate={regenerateSlateTestQuestion}
         allowSourceRevision={canCreateFacilitatorSourceRevision(lessonKey, slateTestQuestionSource)}
         onSourceRevision={reviseSlateTestQuestionSource}
         busy={busy || !!snapshotServiceRef.current?.writesFenced}
       />       <FacilitatorOverrideModal
         open={slateQuestionOverrideOpen && phase === 'active'}
         onClose={() => setSlateQuestionOverrideOpen(false)} teacher="Mr. Slate"
         targetType="question"
         targets={liftoff?.currentAction?.problem?.prompt ? [{
           id: liftoff.currentAction.problem.instanceKey || liftoff.currentAction.problem.fingerprint,
           question: liftoff.currentAction.problem.prompt,
         }] : []}
         onRegenerate={regenerateSlateProbe}
         busy={busy || lineHelpBusy || questionPending || !!snapshotServiceRef.current?.writesFenced}
       />       <FacilitatorOverrideModal
         open={slateOverrideIndex >= 0 && phase === 'active'}
         onClose={() => setSlateOverrideIndex(-1)} teacher="Mr. Slate"
         selectedIndex={Math.max(0, slateOverrideIndex)}
         targets={essentialComponents.map((component) => ({
           id: component.id, text: `${component.name}${component.description ? `: ${component.description}` : ''}`,
           completed: Boolean(liftoff?.facilitatorFulfillments?.[component.id]) ||
             ['independent', 'retained'].includes(component.evidenceState),
           source: liftoff?.facilitatorFulfillments?.[component.id] ? 'facilitator' : 'ai',
         }))}
         onOutcome={fulfillSlateObjective} busy={busy || lineHelpBusy || !!snapshotServiceRef.current?.writesFenced}
       />
      <header style={{ minHeight: 58, padding: '10px 18px', borderBottom: `1px solid ${C.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontWeight: 900, letterSpacing: 1 }}>MR. SLATE · LIFTOFF</div>
          <div style={{ color: C.muted, fontSize: 12 }}>{lesson?.title || lessonKey}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ color: C.muted, fontSize: 12 }}>{isAssessment ? phase.toUpperCase() : statusText}</span>
          {(phase === 'active' || phase === 'test') && (
            <button type="button" data-sonoma-keyboard-toggle data-slate-keyboard-toggle
              onClick={() => sonomaKeyboard.toggleKeyboard({
                label: 'Mr. Slate Keyboard', background: '#1e293b', color: '#e2e8f0', accent: '#d97706',
              })}
              disabled={snapshotServiceRef.current?.writesFenced}
              aria-label={sonomaKeyboard.active ? 'Hide keyboard' : 'Show keyboard'}
              aria-pressed={Boolean(sonomaKeyboard.active)}
              title={sonomaKeyboard.active ? 'Hide keyboard' : 'Show keyboard'}
              style={{ minWidth: 36, minHeight: 36, flexShrink: 0, padding: '3px 7px',
                background: C.surface, color: C.accent, border: `1px solid ${C.border}`,
                borderRadius: 8, fontSize: 23, lineHeight: 1, cursor: 'pointer' }}>⌨</button>
          )}
          <div ref={musicControlRef} style={{ position: 'relative', display: 'inline-grid' }}>
            {musicVolumeOpen && (
              <div role="dialog" aria-label="Mr. Slate background music volume" onContextMenu={(event) => event.preventDefault()} style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, width: 210, padding: '10px 12px', background: C.surface, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, boxShadow: '0 10px 28px rgba(0,0,0,0.4)', zIndex: 50 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}><strong style={{ fontSize: 11, letterSpacing: 1 }}>MUSIC VOLUME</strong><span style={{ color: C.muted, fontSize: 11 }}>{Math.round(musicVolume * 100)}%</span></div>
                <input type="range" min="0" max="1" step="0.01" value={musicVolume} onChange={changeMusicVolume} aria-label="Background music volume" style={{ width: '100%', cursor: 'pointer' }} />
                <div style={{ marginTop: 6, color: C.muted, fontSize: 10 }}>RIGHT-CLICK OR HOLD FOR VOLUME</div>
              </div>
            )}
            <button type="button" onClick={toggleMusic} onContextMenu={openMusicVolume} onPointerDown={beginMusicLongPress} onPointerUp={clearMusicLongPress} onPointerCancel={clearMusicLongPress} onPointerLeave={clearMusicLongPress} aria-pressed={musicMuted} aria-haspopup="dialog" aria-expanded={musicVolumeOpen} title={musicPlaybackError || (musicMuted ? 'Unmute music. Right-click or hold for volume.' : 'Mute music. Right-click or hold for volume.')} style={{ padding: '7px 10px', cursor: 'pointer' }}>
              {musicMuted ? 'MUSIC OFF' : 'MUSIC ON'}
            </button>
            {musicPlaybackError && <span role="status" style={{ fontSize: 11, lineHeight: 1.3, maxWidth: 170 }}>
              {musicPlaybackError}
            </span>}
          </div>
          <button type="button" onClick={toggleSpeech} aria-pressed={!soundOn} style={{ padding: '7px 10px', cursor: 'pointer' }}>{soundOn ? 'SPEECH ON' : 'SPEECH OFF'}</button>
          {speechRecoveryNeeded && soundOn && <button type="button" onClick={retrySpeech} aria-label="Replay Mr. Slate's voice" style={{ padding: '7px 10px', cursor: 'pointer', fontWeight: 800, color: C.accent }}>REPLAY VOICE</button>}
          {(phase === 'active' || (phase === 'test' && liftoff?.assessmentPlan)) && <button type="button" disabled={busy || exiting || lineHelpBusy} onClick={() => void openConclusionReview()} style={{ padding: '7px 10px', opacity: 0.8 }}>{liftoff?.reviewRecommendation ? 'FACILITATOR: REVIEW RECOMMENDED' : 'FACILITATOR: REVIEW ATTEMPT'}</button>}
          <button type="button" onClick={() => void handleExit()} disabled={busy || exiting || lineHelpBusy} aria-label="Exit Mr. Slate Liftoff" style={{ padding: '7px 10px', cursor: busy || exiting || lineHelpBusy ? 'not-allowed' : 'pointer', fontWeight: 800 }}>{exiting ? 'SAVING...' : 'EXIT'}</button>
        </div>
      </header>
      {conclusionOpen && <div role="dialog" aria-modal="true" aria-label="Review instructional attempt" style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,.75)', display: 'grid', placeItems: 'center', padding: 16 }}>
        <section style={{ width: 'min(650px, 100%)', maxHeight: '90dvh', overflowY: 'auto', background: C.surface, border: '1px solid ' + C.border, borderRadius: 10, padding: 20 }}>
          <h2>Review this attempt</h2>
          <p>Decide what is educationally useful now. Ending the attempt will not mark the full lesson mastered.</p>
          {liftoff?.reviewRecommendation && <div><strong>Mr. Slate recommends reviewing the approach</strong><p>{liftoff.reviewRecommendation.remainingUncertainty}</p><p>{liftoff.reviewRecommendation.recommendedNextStep}</p><p>Evidence: turns {liftoff.reviewRecommendation.citedTurns.join(', ')}</p></div>}
          {(liftoff?.components || []).filter(c => c.essential !== false).map(c => <div key={c.id} style={{ padding: '6px 0', borderBottom: '1px solid ' + C.border }}><strong>{c.name}</strong> — {c.verification?.active ? 'Needs verification' : c.evidenceState}{liftoff.facilitatorFulfillments?.[c.id] ? ' (facilitator approved)' : ''}</div>)}
          <details style={{ margin: '12px 0' }}><summary>Instructional evidence and approaches</summary>
            {(liftoff?.trace || []).filter(t => t.answeredProblem).slice(-12).map((t, index) => <p key={index}>Turn {t.turn}: {t.answeredProblem.prompt} — {t.diagnosis}: {t.evidence}</p>)}
          </details>
          <label>Next-step note (optional)<textarea value={conclusionNote} onChange={e => setConclusionNote(e.target.value)} maxLength={2000} rows={3} style={{ width: '100%' }} disabled={busy} /></label>
          {conclusionError && <p role="alert" style={{ color: C.red }}>{conclusionError}</p>}
          <div style={{ display: 'grid', gap: 8 }}>
            <button disabled={busy} onClick={() => { conclusionPinRef.current = null; setConclusionOpen(false) }}>Continue {phase === 'test' ? 'assessment' : 'teaching'}</button>
            <button disabled={busy} onClick={() => void decideConclusion('pause')}>Pause and resume later</button>
            {phase === 'active' && !liftoff?.assessmentPlan && <button disabled={busy || !buildSlateAssessmentPlan(liftoff).selectedObjectiveIds.length} onClick={() => void decideConclusion('selected')}>Assess ready objectives ({buildSlateAssessmentPlan(liftoff).selectedObjectiveIds.length})</button>}
            <button disabled={busy} onClick={() => void decideConclusion('conclude')}>{liftoff?.assessmentPlan ? 'Conclude interrupted assessment' : 'Conclude without a test'}</button>
          </div>
        </section>
      </div>}
      {exitError && <div role="alert" style={{ padding: '8px 18px', color: C.red, fontSize: 12 }}>{exitError}</div>}

      {(phase === 'active' || phase === 'test') && sonomaKeyboard.active?.layout === 'math' && sonomaKeyboard.workspacePortal && createPortal(
        <div data-slate-manual-scratch style={{ margin: 0 }}>
          <SlateManualScratch
            draft={manualScratchUi}
            activityId={manualScratchActivityId}
            phase={isAssessment ? 'test' : 'teaching'}
            onChange={commitManualScratchUi}
            allowTransfer={!isAssessment ? (!introTeaching && !questionPending) : (questionType(currentAssessment) === 'shortanswer')}
            onUseResult={(result) => {
              if (isAssessment) {
                const next = insertSlateMathResult(assessmentMathTextRef.current, result)
                assessmentMathTextRef.current = next
                setAssessmentAnswer(next)
                scheduleMathSnapshot()
              } else {
                reminderActivityRef.current = Date.now()
                stopReminderSpeech()
                setAnswer((current) => insertSlateMathResult(current, result))
                if (answerInputRef.current) {
                  answerInputRef.current.focus({ preventScroll: true })
                  openSlateInput({ currentTarget: answerInputRef.current }, (next) => {
                    reminderActivityRef.current = Date.now()
                    setAnswer(next)
                  })
                }
              }
            }}
            disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced}
          />
        </div>,
        sonomaKeyboard.workspacePortal
      )}
      <main className={styles.sessionMain} style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, padding: 16 }}>
        <section className={styles.contentColumn} data-slate-scroll-mode={isAssessment ? 'test' : (lineHelpTarget ? 'help' : 'active')} style={{ minWidth: 0, flex: '1 1 520px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className={styles.transcriptColumn} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 14 }}>
            <div style={{ color: C.accent, fontSize: 11, fontWeight: 900, letterSpacing: 1.4, marginBottom: 8 }}>
              TRANSCRIPT · {phase === 'active' ? liftoff?.currentAction?.type?.toUpperCase() || 'LIFTOFF' : phase.toUpperCase()}
            </div>
            <CaptionPanel
              sentences={transcriptLines}
              activeIndex={Math.max(0, transcriptLines.length - 1)}
              boxRef={transcriptBoxRef}
              phase={phase === 'active' ? 'teaching' : phase}
              captionStartIndex={transcriptStartIndex}
              studyEnabled={!busy && !lineHelpBusy && phase !== 'test'}
              onStudyRequest={openLineHelp}
              onReplayRequest={replayTranscriptLine}
              replayEnabled={!busy && !lineHelpBusy}
              teacherName="Mr. Slate"
              stackedHeight={isAssessment ? (assessmentWrittenAnswerMode ? 'min(52dvh, 480px)' : 'min(72dvh, 720px)') : (structuredMathPresented && activeScratchDraft?.visible ? 'clamp(260px, 42vh, 460px)' : null)}
              tailContent={isAssessment ? assessmentTranscriptContent : activeMathTranscriptContent}
              followTranscriptEnd={!isAssessment}
              keyboardActive={sonomaKeyboard.keyboardHeight > 0}
              keyboardHeight={sonomaKeyboard.keyboardHeight}
              theme={{
                background: C.surface2,
                text: C.text,
                muted: C.muted,
                userText: C.accent,
                activeBackground: 'rgba(88,166,255,0.10)',
                activeText: C.text,
                controlBackground: C.surface,
                controlDisabledBackground: C.border,
                controlText: C.text,
                handBorder: C.accent,
                handBackground: C.surface,
                handText: C.accent,
                borderRadius: 8,
                border: `1px solid ${C.border}`,
                boxShadow: 'none',
                fontFamily: C.font,
              }}
            />
          </div>

          {judgmentRetryNotice && isAssessment && <p role="status" style={{ color: C.muted, margin: '4px 0' }}>{judgmentRetryNotice}</p>}
          {assessmentWrittenAnswerMode && (
            <form
              data-slate-test-answer-form
              onSubmit={(event) => { event.preventDefault(); void submitAssessmentAnswer() }}
              style={{ position: 'sticky', bottom: 0, zIndex: 20, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', width: '100%', maxWidth: '100%', padding: '10px 0', background: C.bg }}
            >
              <textarea
                data-slate-test-answer-input
                aria-label="Test answer"
                data-sonoma-input
                inputMode="none"
                onPointerDown={(event) => openSlateInput(event, (next) => {
                  assessmentMathTextRef.current = next
                  setAssessmentAnswer(next)
                  if (assessmentWrittenAnswerMode === 'math') setAssessmentMathError('')
                  if (assessmentWrittenAnswerMode !== 'text') scheduleMathSnapshot()
                }, 'math')}
                value={assessmentAnswer}
                onChange={(event) => {
                  assessmentMathTextRef.current = event.target.value
                  setAssessmentAnswer(event.target.value)
                  if (assessmentWrittenAnswerMode === 'math') setAssessmentMathError('')
                  if (assessmentWrittenAnswerMode !== 'text') scheduleMathSnapshot()
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                    event.preventDefault()
                    void submitAssessmentAnswer()
                  }
                }}
                rows={2}
                placeholder={assessmentWrittenAnswerMode === 'math' ? 'Type your answer or use a result from scratch work' : 'Type your test answer'}
                disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced}
                style={{ flex: '1 1 280px', minWidth: 0, width: '100%', boxSizing: 'border-box', resize: 'vertical', background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, font: 'inherit' }}
              />
              <button
                type="submit"
                disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced || (!assessmentAnswer.trim() && (assessmentWrittenAnswerMode === 'text' || !assessmentMathPending?.status))}
                style={{ alignSelf: 'stretch', minWidth: 110, cursor: 'pointer', fontWeight: 900 }}
              >
                {busy ? 'CHECKING...' : 'SUBMIT'}
              </button>
            </form>
          )}

          {phase === 'active' && introTeaching && (
            <div data-slate-intro-navigation style={{ display: 'flex', justifyContent: 'center', padding: '10px 0' }}>
              <button
                type="button"
                onClick={() => void nextIntroSentence()}
                disabled={introSpeechPlaying || busy || exiting || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced}
                style={{
                  padding: '12px 24px', minHeight: 44, background: C.accent, color: C.bg,
                  border: 0, borderRadius: 8, fontFamily: C.font, fontWeight: 800,
                  cursor: introSpeechPlaying || lessonInteractionHeld ? 'not-allowed' : 'pointer',
                  opacity: introSpeechPlaying || lessonInteractionHeld ? 0.6 : 1,
                }}
              >
                {introTeaching.index < introTeaching.sentences.length - 1 ? 'NEXT SENTENCE' : 'START QUESTION'}
              </button>
            </div>
          )}

          {phase === 'active' && !introTeaching && pendingAdvance && (
            <div data-slate-followup-navigation style={{ display: 'grid', justifyItems: 'center', gap: 8, padding: '10px 0' }}>
              <button type="button" onClick={() => void continueAfterFeedback()}
                disabled={busy || exiting || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced}
                style={{
                  padding: '12px 24px', minHeight: 44, background: C.accent, color: C.bg,
                  border: 0, borderRadius: 8, fontFamily: C.font, fontWeight: 900,
                  cursor: busy || exiting || lessonInteractionHeld ? 'not-allowed' : 'pointer',
                  opacity: busy || exiting || lessonInteractionHeld ? 0.6 : 1,
                }}>
                {pendingAdvance.kind === 'test' ? 'START TEST' : 'NEXT'}
              </button>
              {advanceError && <p role="alert" style={{ color: C.red, margin: 0 }}>{advanceError}</p>}
            </div>
          )}

          {judgmentRetryNotice && phase === 'active' && <p role="status" style={{ color: C.muted, margin: '4px 0' }}>{judgmentRetryNotice}</p>}
          {phase === 'active' && !introTeaching && !pendingAdvance && (
            <form data-slate-primary-answer-form onSubmit={(event) => { event.preventDefault(); void submitLiftoffAnswer() }} style={{ position: 'sticky', bottom: 0, zIndex: 20, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', width: '100%', maxWidth: '100%', padding: '10px 0', background: C.bg }}>
              <WebbDictationButton
                disabled={busy || lessonInteractionHeld}
                onBeforeRecord={() => { reminderActivityRef.current = Date.now(); answerInputRef.current?.blur() }}
                onTranscript={(text) => setAnswer((current) => [current.trim(), text].filter(Boolean).join(' '))}
              />
              <textarea
                ref={answerInputRef}
                data-sonoma-input
                inputMode="none"
                onPointerDown={(event) => openSlateInput(event, (next) => { reminderActivityRef.current = Date.now(); setAnswer(next) })}
                value={answer}
                onChange={(event) => { reminderActivityRef.current = Date.now(); setAnswer(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
                    event.preventDefault()
                    void submitLiftoffAnswer()
                  }
                }}
                placeholder="Show your thinking or answer Mr. Slate."
                rows={2}
                disabled={busy || lessonInteractionHeld}
                style={{ flex: '1 1 280px', minWidth: 0, width: '100%', boxSizing: 'border-box', resize: 'vertical', background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, font: 'inherit' }}
              />
              <button disabled={busy || lessonInteractionHeld || snapshotServiceRef.current?.writesFenced || (!answer.trim() && !mathPending?.submission)} style={{ alignSelf: 'stretch', minWidth: 110, cursor: 'pointer', fontWeight: 900 }}>
                {busy ? 'CHECKING...' : 'SUBMIT'}
              </button>
            </form>
          )}

          {lineHelpTarget && phase !== 'test' && (
            <div style={{ background: C.surface2, color: C.text, border: `1px solid ${C.border}`, borderRadius: 10, padding: 14, fontFamily: C.font }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', marginBottom: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: C.accent, fontSize: 11, fontWeight: 900, letterSpacing: 1.2 }}>ASK ABOUT THIS LINE</div>
                  <div style={{ marginTop: 5, fontWeight: 700, whiteSpace: 'pre-wrap' }}>{lineHelpTarget.text}</div>
                </div>
                <button type="button" disabled={lineHelpBusy} onClick={closeLineHelp} style={{ padding: '6px 9px', cursor: lineHelpBusy ? 'not-allowed' : 'pointer', background: C.surface, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, fontFamily: C.font }}>CLOSE</button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <button type="button" disabled={lineHelpBusy} onClick={() => void requestLineHelp('rephrase')} style={{ padding: '9px 12px', cursor: lineHelpBusy ? 'not-allowed' : 'pointer', fontWeight: 800, background: C.surface, color: C.accent, border: `1px solid ${C.border}`, borderRadius: 6, fontFamily: C.font }}>
                  {lineHelpBusy ? 'WORKING...' : 'EXPLAIN IT ANOTHER WAY'}
                </button>
              </div>
              <form onSubmit={(event) => { event.preventDefault(); void requestLineHelp('ask') }} style={{ display: 'flex', gap: 8 }}>
                <input
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSlateInput(event, setLineHelpInput)}
                  value={lineHelpInput}
                  onChange={(event) => setLineHelpInput(event.target.value)}
                  disabled={lineHelpBusy}
                  placeholder="Ask Mr. Slate about this line..."
                  aria-label="Ask Mr. Slate about this transcript line"
                  style={{ flex: 1, minWidth: 0, padding: 10, background: C.surface, color: C.text, border: `1px solid ${C.border}`, borderRadius: 6, fontFamily: C.font }}
                />
                <button type="submit" disabled={lineHelpBusy || !lineHelpInput.trim()} style={{ padding: '9px 14px', cursor: lineHelpBusy ? 'not-allowed' : 'pointer', fontWeight: 800, background: C.surface, color: C.accent, border: `1px solid ${C.border}`, borderRadius: 6, fontFamily: C.font }}>ASK</button>
              </form>
              {lineHelpError && <div role="status" style={{ marginTop: 8, color: C.red, fontWeight: 700 }}>{lineHelpError}</div>}
            </div>
          )}

        </section>

        <div className={styles.sidebarColumn} style={{ flex: '0 1 320px', minWidth: 'min(260px, 100%)', maxWidth: '100%' }}>
          <ReviewTeacherVideoStage teacher="slate" ref={videoRef} style={{ width: '100%', margin: 0 }} />
          <aside className={styles.progressPanel} aria-label="Lesson progress" style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 14 }}>
          <div style={{ color: C.muted, fontSize: 11, letterSpacing: 1.4, fontWeight: 900, marginBottom: 12 }}>YOUR PROGRESS</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
            {progressStages.map((stage, index) => {
              const current = stage.id === learnerStage
              const completed = learnerStageIndex > index
              return (
                <div key={stage.id} style={{ padding: '6px 8px', borderRadius: 999, border: `1px solid ${current ? C.accent : C.border}`, color: current ? C.text : (completed ? C.green : C.muted), background: current ? C.surface2 : 'transparent', fontSize: 10, fontWeight: current ? 900 : 700 }}>
                  {completed ? '? ' : ''}{stage.label}
                </div>
              )
            })}
          </div>

          <div style={{ padding: 12, background: C.surface2, borderRadius: 8, marginBottom: 14 }}>
            <div style={{ fontSize: 18, fontWeight: 900 }}>{demonstratedComponents.length}/{essentialComponents.length} skills demonstrated</div>
            {phase === 'active' && <div style={{ color: C.muted, fontSize: 12, marginTop: 5 }}>{skillsRemaining === 0 ? 'Putting it together.' : `${skillsRemaining} skill${skillsRemaining === 1 ? '' : 's'} still to demonstrate`}</div>}
            {phase === 'test' && <div style={{ color: C.muted, fontSize: 12, marginTop: 5 }}>Test {Math.min(assessmentIndex + 1, currentAssessmentItems.length)}/{currentAssessmentItems.length}</div>}
          </div>

           {phase === 'test' && currentAssessment && !assessmentMathSpec && !busy && (
             <button type="button" onClick={() => setSlateTestOverrideOpen(true)}
               style={{ width: '100%', background: C.surface2, color: C.accent,
                 border: `1px solid ${C.border}`, borderRadius: 8, minHeight: 40, marginBottom: 8, fontWeight: 800 }}>
               FACILITATOR: REPLACE TEST QUESTION
             </button>
           )}           {phase === 'active' && !introTeaching && !questionPending && !busy &&
             !liftoff?.currentAction?.problem?.math && !!liftoff?.currentAction?.problem?.prompt && (
             <button type="button" onClick={() => setSlateQuestionOverrideOpen(true)}
               style={{ width: '100%', background: C.surface2, color: C.accent,
                 border: `1px solid ${C.border}`, borderRadius: 8, minHeight: 40, marginBottom: 8, fontWeight: 800 }}>
               FACILITATOR: REPLACE THIS QUESTION
             </button>
           )}           {phase === 'active' && <button type="button" onClick={() => setSlateOverrideIndex(0)}
             style={{ width: '100%', background: C.surface2, border: `1px solid ${C.border}`, borderRadius: 8,
               color: C.accent, minHeight: 40, marginBottom: 12, fontWeight: 800, cursor: 'pointer' }}>
             VIEW ALL LEARNING OBJECTIVES (FACILITATOR)
           </button>}
           {slateOverrideError && <p role="alert" style={{ color: '#fca5a5', fontSize: 12 }}>{slateOverrideError}</p>}          <div style={{ color: C.muted, fontSize: 10, letterSpacing: 1.2, fontWeight: 900, marginBottom: 8 }}>EARNED SKILLS</div>
          {revealedComponents.length > 0 ? revealedComponents.map((component) => {
            const currentlyDemonstrated = ['independent', 'retained'].includes(component.evidenceState)
            return (
              <div key={component.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderTop: `1px solid ${C.border}`, padding: '9px 0' }}>
                <strong style={{ fontSize: 12 }}>{currentlyDemonstrated ? '? ' : '? '}{component.name}</strong>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{(component.verification?.active === true || !currentlyDemonstrated) && <span style={{ color: C.yellow, fontSize: 10, whiteSpace: 'nowrap' }}>CHECKING AGAIN</span>}<button type="button" onClick={() => void saveLanguageAnchor(component)} style={{ fontSize: 10, fontWeight: 800, padding: '4px 7px' }}>LANGUAGE</button></span>
              </div>
            )
          }) : <div style={{ color: C.muted, fontSize: 12, lineHeight: 1.5 }}>Skills will appear here after you demonstrate them.</div>}
          </aside>
        </div>
      </main>

      <audio ref={audioRef} style={{ display: 'none' }} />
    </div>
  )
}
