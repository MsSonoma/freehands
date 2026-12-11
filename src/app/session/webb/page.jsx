'use client'
import { Suspense, useState, useEffect, useRef, useCallback } from 'react'
import { useLessonRefresh } from '@/app/session/useLessonRefresh'
import { matchesWebbRefreshOwner } from '@/app/session/lessonRefresh.mjs'
import { createPortal } from 'react-dom'
import { useRouter, useSearchParams } from 'next/navigation'
import WebbWritingStudio from './WebbWritingStudio'
import WebbResponseTimer from './WebbResponseTimer'
import useResponseIntervalClock from '../hooks/useResponseIntervalClock'
import WebbDictationButton from './WebbDictationButton'
import { isMicrophoneCapturing } from '../utils/microphoneSession'
import WebbPlayBreakOverlay from './WebbPlayBreakOverlay'
import { WebbVideoSearch } from './WebbPlayMedia'
import { webbMediaList, webbMediaRequest } from '@/app/components/syllabus/WebbMediaApprovalPanel'
import { createWebbMediaPoller, needsFastWebbMediaChecks } from '@/app/lib/webbMediaPolling.mjs'
import { approvedWebbMedia, workVideoChoices, videoEmbedUrl } from '@/app/lib/webbMedia.mjs'
import TimerControlOverlay from '../components/TimerControlOverlay'
import { shouldAutoFocusTextInput } from '../hooks/useTypingViewport'
import { useSonomaKeyboard } from '@/app/components/SonomaKeyboard'
import TeacherKeyboardMathWorkspace from '@/app/components/TeacherKeyboardMathWorkspace'
import FeatureHelpToast from '../components/FeatureHelpToast'
import WebbBackgroundMusicControl from './WebbBackgroundMusicControl'
import { detectProductHelp, getProductHelpFeature, getProductHelpScript, productHelpHistoryMessage } from '@/app/lib/productHelp.mjs'
import { buildLearnerLanguageGuidance, LEARNER_LANGUAGE_MODES } from '@/app/lib/learnerLanguage.mjs'
import {
  emptyWebbObjectiveState, reconcileWebbObjectiveState, mergeWebbObjectiveResult,
  webbObjectiveProgress, shouldRecoverWebbNotes, createWebbObjectiveQueue, applyWebbNoteReadiness, fulfillWebbObjectiveByFacilitator, prepareWebbWritingReferences,
} from '@/app/lib/webbObjectiveState.mjs'
import { updateTranscriptLiveSegment } from '@/app/lib/transcriptsClient'
import { prepareWebbStartupObjectives } from '@/app/lib/webbStartupPreparation.mjs'
import { getWebbCompletionForLearner, saveWebbCompletion } from '@/app/lib/webbCompletionClient'
import { saveWebbComposition } from '@/app/lib/webbCompositionClient'
import { getLearner } from '@/app/facilitator/learners/clientApi'
import { getSupabaseClient } from '@/app/lib/supabaseClient'
import { subscribeLearnerSettingsPatches } from '@/app/lib/learnerSettingsBus'
import { applyGoldenKeyToLesson, finalizeGoldenKeyForSession } from '@/app/lib/goldenKeyClient'
import { featuresForTier, resolveEffectiveTier } from '@/app/lib/entitlements'
import { createWebbAttentionNotification, recordWebbPacingEvent } from '@/app/lib/webbPacingClient'
import { createWorkTimerReward, restoreWorkTimerReward, recordWorkTimerStall, recordWebbWorkTurn, correctWorkTimerStall, getWorkTimerRewardStatus, normalizeWorkTimerSettings } from '@/app/session/utils/workTimerModes.mjs'
import { ensurePinAllowed, requestFacilitatorPinException } from '@/app/lib/pinGate'
import FacilitatorOverrideModal from '@/app/components/FacilitatorOverrideModal'
import { previewFacilitatorQuestion } from '@/app/lib/facilitatorOverrideClient'
import { postSavedJudgment, SAVED_ANSWER_RETRY_MESSAGE } from '@/app/lib/assessmentJudgmentTransport.mjs'
import { normalizeFacilitatorQuestionCandidate } from '@/app/lib/facilitatorOverrideQuestion.mjs'
import { endLessonSession } from '@/app/lib/sessionTracking'
import { useSessionTracking } from '@/app/hooks/useSessionTracking'
import { omitStandaloneTeacherHello, startTeacherRecordedOpening } from '@/app/lib/teacherOpeningAudio.mjs'
import TeacherOpeningPreview from '@/app/components/TeacherOpeningPreview'
import { beginLessonOpeningTelemetry } from '@/app/lib/lessonOpeningTelemetry.js'
import { getProtectedBrowserSessionId, loadOwnedInstructionalLesson, startProtectedInstructionalSession } from '@/app/lib/syllabus/executionClient'
import { MasteryEvidenceClient } from '@/app/lib/masteryEvidence/client.js'
import { ASSESSMENT_ROLES } from '@/app/lib/masteryEvidence/assessmentIsolation.js'
import { MASTERY_CHECK_ROLES } from '@/app/lib/masteryEvidence/mastery.js'
import { INDEPENDENT_MASTERY_PROTOCOL_VERSION } from '@/app/lib/masteryEvidence/mastery.js'
import { RETENTION_PROTOCOL_VERSION } from '@/app/lib/masteryEvidence/retention.js'
import { buildItemIdentity } from '@/app/lib/masteryEvidence/identity.js'
import { identityKeys } from '@/app/lib/masteryEvidence/mastery.js'
import {
  WEBB_SESSION_STAGES,
  WEBB_SNAPSHOT_VERSION,
  assembleLearnerEssay,
  createWritingAttempt,
  migrateWebbSnapshot,
  nextWritingObjectiveIndex,
  restoreWebbCompositionState,
  alignWebbWritingPlanOnResume,
  sanitizeWritingGuidance,
} from '@/app/lib/webbLearningModel.mjs'
import {
  assembleWebbCompositionEssay,
  compositionSlotSource,
  compositionPlanViolations,
  WEBB_COMPOSITION_PROTOCOL_VERSION,
  ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION,
  nextCompositionSlotIndex,
} from '@/app/lib/webbCompositionModel.mjs'
import {
  WEBB_WRITING_SUBPHASES,
  hasAllWritingReadyNotes,
  isWritingReadyNote,
  latestWritingAttempt,
  writingReadyNoteIndices,
} from '@/app/lib/webbWritingFlow.mjs'
import {
  WEBB_ASSISTANCE_TYPES,
  addWebbAssistance,
  detectsAnswerRequest,
  mergeWebbMasterySummaries,
  summarizeWebbMastery,
} from '@/app/lib/webbMasteryModel.mjs'
import {
  WEBB_PACING_REMINDERS,
  createWebbResponseTurn,
  expectsLearnerResponse,
  learnerRequestedHelp,
  midpointThreshold,
  normalizeWebbPacingSettings,
  pauseWebbResponseTurn,
  reminderStageForElapsed,
  responseElapsedSeconds as getResponseElapsedSeconds,
  resumeWebbResponseTurn,
  setWebbResponseElapsedSeconds,
  setWebbPlayGoldenKeyBonus,
  setWebbPlayPaused,
  setWebbPlayRemainingSeconds,
  webbPlayDurationSeconds,
  webbPlayRemainingSeconds,
} from './webbPacing.mjs'

// CSS animations
if (typeof document !== 'undefined' && !document.getElementById('webb-spin-style')) {
  const s = document.createElement('style')
  s.id = 'webb-spin-style'
  s.textContent = [
    '@keyframes spin { from { transform: rotate(0deg) } to { transform: rotate(360deg) } }',
    '@keyframes webb-bounce { 0%,80%,100% { transform:translateY(0) } 40% { transform:translateY(-5px) } }',
    '@keyframes webb-tablet-in { 0% { opacity:0; transform:translateX(-50%) scale(0.88) } 100% { opacity:1; transform:translateX(-50%) scale(1) } }',
    '@keyframes webb-tablet-out { 0% { opacity:1; transform:translateX(-50%) scale(1) } 100% { opacity:0; transform:translateX(-50%) scale(0.92) } }',
    '@keyframes webb-writing-paper-in { from { opacity:0; transform:translateY(18px) scale(0.985) } to { opacity:1; transform:translateY(0) scale(1) } }',
    '@keyframes webb-writing-focus-in { from { opacity:0; transform:scale(0.96) } to { opacity:1; transform:scale(1) } }',
    '@keyframes webb-writing-attempt-aside { from { opacity:0; transform:translateX(18px) } to { opacity:1; transform:translateX(0) } }',
    '@keyframes webb-writing-glow { 0% { transform:scale(0.985); filter:brightness(1) } 45% { transform:scale(1.015); filter:brightness(1.04) } 100% { transform:scale(1); filter:brightness(1) } }',
  ].join(' ')
  document.head.appendChild(s)
}

// ── Color tokens ──────────────────────────────────────────────────────────────
const C = {
  accent:      '#0d9488',
  accentDark:  '#0f766e',
  accentLight: '#ccfbf1',
  border:      '#99f6e4',
  muted:       '#6b7280',
  text:        '#111827',
  danger:      '#ef4444',
  success:     '#10b981',
}

const PHASE = { LIST: 'list', STARTING: 'starting', CHATTING: 'chatting' }

function objectivePromptMessage(content, objectiveIndex, objective, objectivePrompt, extra = {}) {
  const message = { role: 'assistant', content, ...extra }
  const prompt = String(objectivePrompt || '').trim()
  const canonicalObjective = String(objective || '').trim()
  if (prompt && Number.isInteger(objectiveIndex) && canonicalObjective) {
    message.objectivePrompt = prompt
    message.objectiveIndex = objectiveIndex
    message.objective = canonicalObjective
  }
  return message
}

function makeWebbObjectiveItem(objective, index, sessionId = 'unknown-session') {
  const normalizedObjective = String(objective || '').trim().toLowerCase()
  return {
    sourceType: 'webb_conversation',
    sourceId: `webb-opportunity:${sessionId}:${index}`,
    opportunityId: `webb-opportunity:${sessionId}:${index}`,
    // Concept identity survives a pending-only revisit where objective ordering changes.
    objectiveId: `webb-objective:${normalizedObjective}`,
    prompt: objective || '',
  }
}

// ── UI FAQ: feature explanations in Mrs. Webb's voice ─────────────────────────
function detectSeekIntent(text) {
  return /\b(show me|play|jump to|skip to|go to|take me to|find|rewind to|fast forward to|seek to)\b.{0,60}\b(part|section|moment|clip|bit|where|when|about|with|that shows|that explains|on|of)\b/i.test(text)
    || /\b(show me|play)\s+the\s+(part|section|bit|moment|clip)\b/i.test(text)
    || /\bwhere (it|they|he|she|the video)\s+(talks?|explains?|shows?|says?|mentions?|covers?|discusses?)/i.test(text)
}

function detectVideoTrouble(text) {
  const t = text.toLowerCase()
  // Explicit black / blank / dark screen
  if (/black\s*screen|blank\s*screen|screen\s*(is\s*)?(black|blank|dark|empty|nothing)|all\s*black/.test(t)) return true
  // Video not loading / not working / not playing
  if (/video.{0,35}(not|won'?t|can'?t|doesn'?t|isn'?t|never).{0,20}(work|load|play|show|appear|open|start|run)/i.test(t)) return true
  if (/(not|won'?t|can'?t).{0,20}(see|view|watch|play|load).{0,25}video/i.test(t)) return true
  if (/video.{0,25}(broken|stuck|freeze|froze|missing|gone|disappeared|nothing|empty|not (there|showing))/i.test(t)) return true
  if (/video\s*(is\s*)?(just\s*)?(black|blank|dark|empty|gone|broken|not showing)/i.test(t)) return true
  return false
}

const VIDEO_TROUBLE_MSG = "Oh, I think I might know what's happening! 📺 A black or empty space where the video should be usually means YouTube is blocked on your device. This can happen when Screen Time or parental controls are turned on \u2014 those settings block YouTube everywhere, including here. To fix it, a parent or guardian can go to Screen Time (on iPhone or iPad), find the content restrictions, and add \u2018youtube.com\u2019 and \u2018youtube-nocookie.com\u2019 to the allowed websites list. Once that's updated, close this page, come back, and the video should work! In the meantime we can keep going with our lesson. 😊"

function WebbPageInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const sonomaKeyboard = useSonomaKeyboard()
  const openingMountTimeRef = useRef(typeof window !== 'undefined' ? performance.now() : undefined)
  const openingTelemetryRef = useRef(null)
  const ttsOpeningProbeRef = useRef(null)
  const recordedWelcomeRef = useRef(null)
  useEffect(() => () => {
    openingTelemetryRef.current?.cancel()
    recordedWelcomeRef.current?.cancel()
  }, [])
  const routeLearnerId = searchParams?.get('learnerId') || ''
  const routeOccurrenceId = searchParams?.get('occurrenceId') || ''
  const routeSubject = searchParams?.get('subject') || ''
  const routeFile = searchParams?.get('lesson') || ''
  const routeLessonKey = routeSubject && routeFile ? routeSubject + '/' + routeFile.replace(/(?:\.json)?$/i, '.json') : ''

  // ── Lesson browser state ─────────────────────────────────────────────
  const [phase, setPhase]                       = useState(PHASE.LIST)
  const [availableLessons, setAvailableLessons] = useState([])
  const [listLoading,       setListLoading]       = useState(true)  // true until first loadLessons resolves
  const [allOwnedLessons, setAllOwnedLessons]   = useState([])
  const [recentSessions, setRecentSessions]     = useState([])
  const [historyLessons, setHistoryLessons]     = useState({})
  const [listTab, setListTab]                   = useState('active')
  const [ownedFilters, setOwnedFilters]         = useState({ subject: '', grade: '' })
  const [listError, setListError]               = useState('')
  const [learnerId, setLearnerId]               = useState(null)
  const [pageError, setPageError]               = useState('')

  // ── Active lesson ────────────────────────────────────────────────────
  const [selectedLesson, setSelectedLesson] = useState(null)
  const [chatMessages, setChatMessages]     = useState([]) // [{role,content}] for API
  const [transcript, setTranscript]         = useState([]) // [{text,role}] for CaptionPanel
  const [activeIndex, setActiveIndex]       = useState(-1)
  const [chatLoading, setChatLoading]       = useState(false)
  const transcriptRef                       = useRef(null)
  const transcriptManualScrollRef = useRef(false)
  // The scroll effect reads objectives.length during render, so initialize it first.
  const [objectives,         setObjectives]        = useState([])  // string[]
  const [compositionBlueprint, setCompositionBlueprint] = useState(null) // retained pre-instruction Webb v4 architecture
  useEffect(() => {
    const el = transcriptRef.current
    if (!el) return
    let frame = null
    const follow = () => {
      if (transcriptManualScrollRef.current) return
      if (frame !== null) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = null
        if (el.isConnected && !transcriptManualScrollRef.current) el.scrollTop = el.scrollHeight - el.clientHeight
      })
    }
    follow()
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follow) : null
    resizeObserver?.observe(el)
    window.addEventListener('resize', follow)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', follow)
    }
  }, [sonomaKeyboard.keyboardHeight, transcript.length, objectives.length, phase])

  // ── Research objectives ──────────────────────────────────────────────
  const [objectiveClues,     setObjectiveClues]    = useState([])  // learner-facing retrieval cues; full objectives reveal only after mastery
  const [learningState, setLearningState] = useState(emptyWebbObjectiveState)
  const { coveredObj, understoodObj, objectiveEvidence, learnerNotes } = learningState
  const learningStateRef = useRef(learningState)
  const learnerNotesRef = useRef({})
  const objectiveQueueRef = useRef(null)
  if (!objectiveQueueRef.current) objectiveQueueRef.current = createWebbObjectiveQueue()
  const runGenerationRef = useRef(0)
  const snapshotRef = useRef({})
  const snapshotSaveRef = useRef(null)
  const pendingNoteAnnouncementsRef = useRef([])
  const announcedNotesRef = useRef(new Set())
  const [checkError, setCheckError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [startupError, setStartupError] = useState('')
  const [startupStatus, setStartupStatus] = useState('')
  const [openingPreview, setOpeningPreview] = useState('')
  const retryTurnRef = useRef(null)
  const cachedResearchGradeRef = useRef(null)
  const pendingWritingReviewRef = useRef(null)
  const writingResumeReplayRef = useRef(false)
  const webbStageRef = useRef(WEBB_SESSION_STAGES.RESEARCH)
  const submitWritingAttemptRef = useRef(null)
  const [writingMode,         setWritingMode]        = useState(false)
  const [writingIndex,        setWritingIndex]       = useState(0)
  const [writingSubphase,     setWritingSubphase]    = useState(WEBB_WRITING_SUBPHASES.IDLE)
  const [writingDraft,        setWritingDraft]       = useState('')
  const [writingAttempts,     setWritingAttempts]    = useState({}) // Record<slot idx, verbatim attempt[]>
  const [acceptedSentences,   setAcceptedSentences]  = useState({}) // Record<slot idx, accepted verbatim attempt>
  const [compositionPlan,     setCompositionPlan]    = useState(null) // topic/body/conclusion plan, separate from mastery objectives
  const compositionSaveQueueRef = useRef(Promise.resolve()) // draft saves must finish before later final saves
  const [compositionSaveError, setCompositionSaveError] = useState('')
  const [newlySavedNote,  setNewlySavedNote] = useState(null) // {idx, text} — drives tablet toast
  const [expandedObj,        setExpandedObj]       = useState(null) // number|null — accordion open index
  const [showObjectives,     setShowObjectives]    = useState(false) // objectives panel overlay
  const [objectiveOverrideBusy, setObjectiveOverrideBusy] = useState(false)
  const [webbUniversalOverride, setWebbUniversalOverride] = useState(-1)
  const [webbQuestionOverrideOpen, setWebbQuestionOverrideOpen] = useState(false)
  const [objectiveOverrideError, setObjectiveOverrideError] = useState('')
  const [facilitatorNextPending, setFacilitatorNextPending] = useState(false)
  const [facilitatorNextError, setFacilitatorNextError] = useState('')
  const [showFullObjectives, setShowFullObjectives] = useState(false) // facilitator-only full objective reveal
  const [showSourceSettings, setShowSourceSettings] = useState(false) // settings overlay
  const [settingsTab,        setSettingsTab]        = useState('settings') // 'settings' | 'article'
  const [offerResume,        setOfferResume]        = useState(false) // shown after lesson is selected, if a per-lesson snapshot exists
  const [resumeBusy,         setResumeBusy]         = useState(false)
  const isLessonRefresh = useLessonRefresh()
  const autoResumeAttemptedRef = useRef(false)
  const [autoResumeEligible, setAutoResumeEligible] = useState(false)
  const resumingAfterRefresh = isLessonRefresh && offerResume && autoResumeEligible && !pageError
  const [essayMode,          setEssayMode]         = useState(false) // finished essay view in the current Writing Studio
  const [writingAudioTarget, setWritingAudioTarget] = useState(null) // writing-only music control portal target
  const [essay,              setEssay]             = useState(null)  // deterministic assembly of accepted learner sentences
  const [writingEvaluating,    setWritingEvaluating]   = useState(false) // writing evaluation in flight
  const [writingStartBusy,     setWritingStartBusy]    = useState(false)
  const [webbCompletionMap,  setWebbCompletionMap] = useState({}) // {[lessonKey]: {completed, completedAt}}
  const [justCompletedLesson, setJustCompletedLesson] = useState(null) // lesson title shown as completion toast
  const [completionState, setCompletionState] = useState('idle') // idle | saving | failed
  const [completionError, setCompletionError] = useState('')

  // Mrs. Webb response pacing is deliberately separate from mastery evidence.
  const [learnerProfile, setLearnerProfile] = useState(null)
  const [learnerProfileLoaded, setLearnerProfileLoaded] = useState(false)
  const [webbPlanTier, setWebbPlanTier] = useState('free')
  const webbPlanEnt = featuresForTier(webbPlanTier)
  const [responseTurn, setResponseTurn] = useState(null)
  const responseTurnRef = useRef(null)
  const [webbWorkReward, setWebbWorkReward] = useState(null)
  const webbWorkRewardRef = useRef(null)
  const [webbStallOverrideOpen, setWebbStallOverrideOpen] = useState(false)
  const [responseElapsedSeconds, setResponseElapsedSeconds] = useState(0)
  const [showWorkTimerControls, setShowWorkTimerControls] = useState(false)
  const lastLearnerActivityRef = useRef(0)
  const responseArmSignatureRef = useRef(null)
  const escalationNotificationInFlightRef = useRef(false)
  const escalationNotificationLastAttemptRef = useRef(0)
  const [playMilestones, setPlayMilestones] = useState({})
  const playMilestonesRef = useRef({})
  const [activePlayBreak, setActivePlayBreak] = useState(null)
  const activePlayBreakRef = useRef(null)
  const pendingPlayMilestoneRef = useRef(null)
  const [webbGoldenKeySuspended, setWebbGoldenKeySuspended] = useState(false)
  const [webbPlayActivity, setWebbPlayActivity] = useState('')
  const [webbPlayActivityBusy, setWebbPlayActivityBusy] = useState(false)
  const webbPacingSettings = normalizeWebbPacingSettings({
    ...(learnerProfile || {}),
    // The active lesson freezes its timer rules, even if learner settings change in another tab.
    webb_response_reminder_interval_min: webbWorkReward?.settings?.reminderIntervalMin ??
      learnerProfile?.webb_response_reminder_interval_min,
    webb_response_pacing_enabled: webbWorkReward?.settings?.enabled ?? learnerProfile?.webb_response_pacing_enabled,
  })
  const webbWorkSettings = webbWorkReward?.settings || normalizeWorkTimerSettings(learnerProfile || {}, 'webb')
  const webbIsCountdown = webbWorkSettings.style === 'countdown'
  // The learner's visible clock is per exchange, not an accumulated work phase.
  const webbResponseClock = useResponseIntervalClock({
    paused: phase !== PHASE.CHATTING || chatLoading || !!activePlayBreak || showWorkTimerControls,
  })
  const webbResponseWindowSeconds = Math.max(1, Number(webbWorkSettings.reminderIntervalMin || 2)) * 60
  const webbResponseWindowRemainingSeconds = Math.max(0, webbResponseWindowSeconds - webbResponseClock.elapsedSeconds)
  // A restored transcript or waiting turn does not have a fresh spoken-message
  // event. Start a new visible exchange clock rather than revive phase time.
  useEffect(() => {
    if (phase !== PHASE.CHATTING || !learnerProfileLoaded || webbResponseClock.active) return
    const last = transcript.at(-1)
    if (responseTurn?.id || (last && ['assistant', 'user'].includes(last.role))) webbResponseClock.reset()
  }, [phase, learnerProfileLoaded, responseTurn?.id, transcript, webbResponseClock.active, webbResponseClock.reset])

  function commitLearningState(next) {
    learningStateRef.current = next
    learnerNotesRef.current = next.learnerNotes
    setLearningState(next)
  }

  useEffect(() => () => {
    runGenerationRef.current += 1
    objectiveQueueRef.current.invalidate()
  }, [])

  const canonicalSessionRef = useRef(null)
  const masteryEvidenceClientRef = useRef(null)
  const priorObjectiveExposureRef = useRef({})
  const objectiveTargetRef = useRef(null)
  const [articleSources,     setArticleSources]    = useState(() => {
    const ALL = ['simple-wikipedia','wikipedia','kiddle','ducksters','wikijunior']
    if (typeof window === 'undefined') return ALL
    try {
      const stored = JSON.parse(localStorage.getItem('webb_article_sources') || 'null')
      if (Array.isArray(stored) && stored.length) return stored
    } catch {}
    return ALL
  })

  // ── Media resources ──────────────────────────────────────────────────
  const [mediaRows, setMediaRows] = useState([])
  const [videoSearchOpen, setVideoSearchOpen] = useState(false)
  const [workVideoUsed, setWorkVideoUsed] = useState(false)
  const [workVideoMenuOpen, setWorkVideoMenuOpen] = useState(false)
  const [mediaApprovalError, setMediaApprovalError] = useState('')
  const [videoResource, setVideoResource]       = useState(null) // {videoId,embedUrl,title,channel} or {unavailable:true}
  const [articleResource, setArticleResource]   = useState(null) // {html, source, title} — HTML fetched server-side
  const [articleKey,      setArticleKey]        = useState(0)   // increments to force iframe remount on new article
  const [videoLoading, setVideoLoading]         = useState(false)
  const [articleLoading, setArticleLoading]     = useState(false)
  const [mediaOverlay, setMediaOverlay]         = useState(null) // 'video'|'article'|null
  const [refreshingMedia, setRefreshingMedia]       = useState(false)
  const [interpretingArticle, setInterpretingArticle] = useState(false)
  const [interpretingVideo,   setInterpretingVideo]   = useState(false)
  const [videoMoments,        setVideoMoments]         = useState([])
  const segmentEndRef       = useRef(null) // endSeconds of active playback segment
  const videoCurrentTimeRef = useRef(0)    // mirrors videoCurrentTime for async polling
  // Passage excerpts are stored so highlights can be re-applied if the iframe remounts
  const [articlePassageExcerpts, setArticlePassageExcerpts] = useState([])
  // Tracks video IDs already shown so refresh never repeats
  const shownVideoIdsRef    = useRef([])
  const lowTierMsgSentRef  = useRef(false) // true once the "limited results" message has been said for the current video
  const noVideoMsgSentRef  = useRef(false) // true once the "no relevant video" message has been said for the current lesson
  const videosWatchedRef   = useRef(0)    // count of times the video overlay was opened this lesson (for per-objectives rate limit)
  const articleIframeRef   = useRef(null)
  // Media overlay position + fullscreen
  const [mediaPos, setMediaPos]               = useState('video') // 'video'|'chat'
  const [mediaIsFullscreen, setMediaIsFullscreen] = useState(false)
  const mediaOverlayRef = useRef(null)
  const chatColRef      = useRef(null)
  const videoInnerRef   = useRef(null)
  const [overlayRect, setOverlayRect]         = useState(null)
  // YouTube end-screen: true once the player posts a 'ended' state message
  const [videoEnded, setVideoEnded]           = useState(false)
  // Custom player controls state
  const [videoPlaying, setVideoPlaying]       = useState(false)
  const [videoDuration, setVideoDuration]     = useState(0)
  const [videoCurrentTime, setVideoCurrentTime] = useState(0)
  const [videoVolumeMuted, setVideoVolumeMuted] = useState(false)
  const videoIframeRef     = useRef(null)
  const videoPlayingRef    = useRef(false) // mirrors videoPlaying; used for optimistic toggle on mobile
  // Passage citation — highlight els + scroll-override tracking
  const passageEls             = useRef([])     // highlight <span>s created by interpretArticle
  const userScrolledArticleRef = useRef(false)  // true after a manual scroll in the article
  const programmaticScrollRef  = useRef(false)  // true during our own scrollIntoView calls
  // Product-help detection is UI state, not conversational state.
  const [pendingFeatureHelp, setPendingFeatureHelp] = useState(null)
  const featureHelpReplayRef = useRef(null)

  // Reset all player state whenever a new video arrives
  useEffect(() => {
    setVideoEnded(false)
    setVideoPlaying(false)
    setVideoDuration(0)
    setVideoCurrentTime(0)
    setVideoVolumeMuted(false)
    setVideoMoments([])
    segmentEndRef.current = null
    videoPlayingRef.current = false
  }, [videoResource?.videoId])

  // YouTube IFrame API posts postMessage events when enablejsapi=1.
  // We receive state changes and periodic time/duration info here.
  useEffect(() => {
    function handleYTMessage(e) {
      if (!e.data) return
      try {
        const msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data
        if (msg.event === 'onStateChange') {
          const s = msg.info
          if (s === 0) setVideoEnded(true)
          videoPlayingRef.current = s === 1
          setVideoPlaying(s === 1)
        }
        if ((msg.event === 'infoDelivery' || msg.event === 'initialDelivery') && msg.info) {
          if (typeof msg.info.currentTime === 'number') { setVideoCurrentTime(msg.info.currentTime); videoCurrentTimeRef.current = msg.info.currentTime }
          if (typeof msg.info.duration    === 'number' && msg.info.duration > 0) setVideoDuration(msg.info.duration)
          if (typeof msg.info.muted       === 'boolean') setVideoVolumeMuted(msg.info.muted)
          if (typeof msg.info.playerState === 'number') {
            if (msg.info.playerState === 0) setVideoEnded(true)
            videoPlayingRef.current = msg.info.playerState === 1
            setVideoPlaying(msg.info.playerState === 1)
          }
        }
      } catch { /* non-JSON messages — ignore */ }
    }
    window.addEventListener('message', handleYTMessage)
    return () => window.removeEventListener('message', handleYTMessage)
  }, [])

  // Auto-pause when videoCurrentTime reaches the end of the active segment
  useEffect(() => {
    if (segmentEndRef.current !== null && videoCurrentTime >= segmentEndRef.current) {
      ytCmd('pauseVideo')
      segmentEndRef.current = null
    }
  }, [videoCurrentTime]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Video / TTS ──────────────────────────────────────────────────────
  const videoRef      = useRef(null)
  const ttsQueueRef   = useRef([])
  const ttsBusyRef    = useRef(false)
  const ttsCurrentRef = useRef(null)
  const ttsGenRef     = useRef(0)  // incremented on skipTTS to cancel in-flight fetches
  const [engineState, setEngineState] = useState('idle')
  const [isMuted, setIsMuted]         = useState(false)
  const isMutedRef                    = useRef(false)
  const [webbOwnershipEndedReason, setWebbOwnershipEndedReason] = useState(null)
  const webbExecutionFencedRef = useRef(false)
  const currentWebbLessonKey = selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id || null
  const workVideoPeriodSignature = [routeLearnerId || learnerId || '', currentWebbLessonKey || '', responseTurn?.stage || (writingMode ? 'writing' : 'research'), Object.keys(playMilestones || {}).filter(key => playMilestones[key]).sort().join(',')].join(':')
  const workVideoStorageKey = `webb_work_video_used:${routeLearnerId || learnerId || ''}:${currentWebbLessonKey || ''}`
  useEffect(() => {
    if (phase !== PHASE.CHATTING || !currentWebbLessonKey || activePlayBreak) return
    try { setWorkVideoUsed(localStorage.getItem(workVideoStorageKey) === workVideoPeriodSignature) }
    catch { setWorkVideoUsed(false) }
  }, [phase, currentWebbLessonKey, activePlayBreak, workVideoStorageKey, workVideoPeriodSignature])
  const webbGoldenKeysEntitled = !!webbPlanEnt?.goldenKeyFeatures
  const webbGoldenKeysEnabled = webbGoldenKeysEntitled && learnerProfile?.golden_keys_enabled !== false
  const webbGoldenKeyApplied = webbGoldenKeysEnabled
    && !!currentWebbLessonKey
    && !!learnerProfile?.active_golden_keys?.[currentWebbLessonKey]
  const webbGoldenKeyConfiguredBonusMin = webbGoldenKeyApplied
    ? Math.max(0, Number(learnerProfile?.golden_key_bonus_min || 0))
    : 0
  const webbGoldenKeyActive = webbGoldenKeyApplied && !webbGoldenKeySuspended
  const webbGoldenKeyBonusMin = webbGoldenKeyActive ? webbGoldenKeyConfiguredBonusMin : 0

  const freezeWebbExecution = useCallback((reason) => {
    webbExecutionFencedRef.current = true
    recordedWelcomeRef.current?.cancel()
    runGenerationRef.current += 1
    objectiveQueueRef.current.invalidate()
    retryTurnRef.current = null
    setChatLoading(false)
    ttsQueueRef.current = []
    ttsGenRef.current += 1
    try {
      if (ttsCurrentRef.current) {
        ttsCurrentRef.current.pause()
        ttsCurrentRef.current.onended = null
        ttsCurrentRef.current = null
      }
    } catch {}
    try { if (videoRef.current) videoRef.current.pause() } catch {}
    setEngineState('idle')
    setWebbOwnershipEndedReason(String(reason || 'ownership-lost'))
  }, [])

  const handleWebbTakenOver = useCallback(() => {
    freezeWebbExecution('taken_over')
  }, [freezeWebbExecution])

  const handleWebbSessionEnded = useCallback((session, reason) => {
    const normalized = String(reason || session?.ended_reason || '').trim().toLowerCase()
    if (!normalized || normalized === 'completed') return
    freezeWebbExecution(normalized)
  }, [freezeWebbExecution])

  const {
    adoptSession: adoptWebbTrackedSession,
    startPolling: startWebbSessionPolling,
    stopPolling: stopWebbSessionPolling,
  } = useSessionTracking(
    routeLearnerId || learnerId,
    currentWebbLessonKey,
    false,
    handleWebbTakenOver,
    handleWebbSessionEnded,
  )

  // ── YouTube player commands (via IFrame API postMessage) ──────────────
  function ytCmd(func, args = []) {
    videoIframeRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args }), '*'
    )
  }
  function formatVideoTime(s) {
    if (!s || !isFinite(s)) return '0:00'
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, '0')}`
  }

  // ── Chat scroll ─────────────────────────────────────────────────────
  const chatEndRef = useRef(null)

  // Auto-scroll to newest message
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [transcript.length, chatLoading])

  // ── Layout ───────────────────────────────────────────────────────────
  const videoColRef                         = useRef(null)
  const [isMobileLandscape, setIsLandscape] = useState(false)
  const [videoMaxHeight, setVideoMaxHeight] = useState(null)
  const [videoColPercent, setVideoColPct]   = useState(50)
  const [sideBySideHeight, setSBSH]         = useState(null)

  const learnerName = useRef('')
  const webbSessionStartRef = useRef(null)
  useEffect(() => {
    try { learnerName.current = localStorage.getItem('learner_name') || '' } catch {}
    const id = routeLearnerId || (() => { try { return localStorage.getItem('learner_id') || null } catch { return null } })()
    setLearnerId(id)
    setWebbCompletionMap(getWebbCompletionForLearner(id))
    const controller = new AbortController()
    void loadLessons(id, controller.signal)
    // Migrate: remove old single-key snapshot from before per-lesson keys
    try { localStorage.removeItem('webb_session') } catch {}
    return () => controller.abort()
  }, []) // route learner is immutable for this mounted lesson surface

  useEffect(() => {
    if (!learnerId) return undefined
    let cancelled = false
    setLearnerProfileLoaded(false)
    if (learnerId === 'demo') {
      setLearnerProfile(null)
      setLearnerProfileLoaded(true)
    } else {
      void getLearner(learnerId)
        .then(profile => {
          if (cancelled) return
          setLearnerProfile(profile || null)
          if (!webbWorkRewardRef.current) {
            const reward = createWorkTimerReward(profile || {}, 'webb')
            webbWorkRewardRef.current = reward
            setWebbWorkReward(reward)
          }
          if (profile?.name) learnerName.current = profile.name
        })
        .catch(error => { console.warn('[Webb pacing] Learner settings load failed:', error?.message || error) })
        .finally(() => { if (!cancelled) setLearnerProfileLoaded(true) })
    }
    const unsubscribe = subscribeLearnerSettingsPatches(message => {
      if (String(message?.learnerId || '') !== String(learnerId)) return
      const patch = message?.patch && typeof message.patch === 'object' ? message.patch : null
      if (!patch) return
      setLearnerProfile(current => ({ ...(current || {}), ...patch }))
      setLearnerProfileLoaded(true)
    })
    return () => {
      cancelled = true
      try { unsubscribe?.() } catch {}
    }
  }, [learnerId])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const supabase = getSupabaseClient()
        const { data: { session } } = await supabase.auth.getSession()
        const uid = session?.user?.id
        if (!uid) {
          if (!cancelled) setWebbPlanTier('free')
          return
        }
        const { data } = await supabase
          .from('profiles')
          .select('subscription_tier, plan_tier')
          .eq('id', uid)
          .maybeSingle()
        if (!cancelled) setWebbPlanTier(resolveEffectiveTier(data?.subscription_tier, data?.plan_tier))
      } catch {
        if (!cancelled) setWebbPlanTier('free')
      }
    })()
    return () => { cancelled = true }
  }, [])

  // ── Per-lesson snapshot helpers ────────────────────────────────────────
  function snapKey(lesson) {
    const k = lesson?.lessonKey || lesson?.lesson_id || lesson?.id
    return k ? `webb_session_${k}` : null
  }

  async function initializeWebbEvidence(tracked, lesson) {
    if (!tracked?.id || !lesson) {
      masteryEvidenceClientRef.current = null
      return
    }
    try {
      const client = new MasteryEvidenceClient()
      masteryEvidenceClientRef.current = client
      await client.initialize({
        sessionId: tracked.id,
        browserSessionId: getProtectedBrowserSessionId(),
        learnerId: routeLearnerId || learnerId,
        lessonKey: lesson.lessonKey || lesson.lesson_id || lesson.id,
        lessonId: lesson.lesson_id || lesson.id || null,
        lessonData: lesson,
        mastery: { protocolVersion: INDEPENDENT_MASTERY_PROTOCOL_VERSION },
        retention: { protocolVersion: RETENTION_PROTOCOL_VERSION },
        teachingProtocol: { protocolVersion: 'webb-conversation-v2', protocolHash: null },
        startedAt: webbSessionStartRef.current || new Date().toISOString(),
      })
      void client.recordSessionStarted({ initialPhase: 'discussion' })
    } catch {
      masteryEvidenceClientRef.current = null
    }
  }

  async function handleResume({ automatic = false } = {}) {
    if (resumeBusy) return
    setResumeBusy(true)
    const run = ++runGenerationRef.current
    objectiveQueueRef.current.invalidate()
    setStartupError('')
    setStartupStatus('')
    setCheckError('')
    setChatLoading(true)
    retryTurnRef.current = null
    try {
      const key = snapKey(selectedLesson)
      const rawSaved = key ? JSON.parse(localStorage.getItem(key) || 'null') : null
      if (!rawSaved) { setOfferResume(false); return }
      if (automatic && !matchesWebbRefreshOwner(rawSaved.refreshOwner, {
        learnerId: routeLearnerId || learnerId,
        lessonKey: selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id,
        occurrenceId: routeOccurrenceId,
      })) {
        setAutoResumeEligible(false)
        return
      }
      const saved = migrateWebbSnapshot(rawSaved)
      if (!Array.isArray(saved.objectives) || !saved.objectives.length) {
        if (Object.keys(saved.acceptedSentences || {}).length || Object.keys(saved.objectiveEvidence || {}).length) {
          throw new Error('The saved learning goals are missing. Your writing is preserved; please ask your facilitator to review this session.')
        }
        const generated = await generateObjectives(selectedLesson)
        saved.objectives = generated
        saved.objectiveClues = generated.clues || generated.map((_, index) => `Goal ${index + 1}`)
        saved.compositionBlueprint = generated.blueprint || null
      }
      if (run !== runGenerationRef.current) return
      if (!Array.isArray(saved.objectiveClues) || saved.objectiveClues.length !== saved.objectives.length) {
        saved.objectiveClues = await generateCluesForObjectives(saved.objectives, selectedLesson)
      }
      const lessonKey = selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id
      const tracked = await startProtectedInstructionalSession({
        learnerId: routeLearnerId || learnerId,
        lessonKey,
        occurrenceId: routeOccurrenceId,
        instructionalTeacher: 'webb',
        requestPin: requestFacilitatorPinException,
      })
      if (run !== runGenerationRef.current) return
      canonicalSessionRef.current = { id: tracked.id, learnerId: routeLearnerId || learnerId, lessonKey, occurrenceId: tracked.occurrenceId }
      const browserSessionId = getProtectedBrowserSessionId()
      adoptWebbTrackedSession(tracked.id, browserSessionId, {
        learnerId: routeLearnerId || learnerId,
        lessonId: lessonKey,
        occurrenceId: tracked.occurrenceId,
        instructionalTeacher: 'webb',
      })
      webbExecutionFencedRef.current = false
      setWebbOwnershipEndedReason(null)
      startWebbSessionPolling()
      webbSessionStartRef.current = saved.webbSessionStartedAt || new Date().toISOString()
      await initializeWebbEvidence(canonicalSessionRef.current, selectedLesson)
      setFacilitatorNextPending(saved.facilitatorNextPending === true)
      setFacilitatorNextError('')
      setChatMessages(saved.chatMessages || [])
      setTranscript(saved.transcript || [])
      setObjectives(saved.objectives || [])
      setObjectiveClues(saved.objectiveClues || (saved.objectives || []).map((_, index) => `Goal ${index + 1}`))
      setCompositionBlueprint(saved.compositionBlueprint || null)
      priorObjectiveExposureRef.current = Object.fromEntries((saved.objectives || []).map((_, index) => [index, true]))
      await loadPriorObjectiveExposure(saved.objectives || [], selectedLesson)
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      let restored = reconcileWebbObjectiveState(saved.objectives, saved, saved.chatMessages || [])
      let compositionSnapshot = { ...saved, ...restored }
      // Keep accepted prose at its original indexes, but retire unstarted,
      // overlapping v4 writing jobs when the learner resumes the essay.
      const oldPlan = compositionSnapshot.compositionPlan
      const canConsolidate = oldPlan?.protocolVersion === ONE_TO_ONE_WEBB_COMPOSITION_PROTOCOL_VERSION
        && compositionSnapshot.writingMode === true
        && !compositionSnapshot.essayMode && !String(compositionSnapshot.essay || '').trim()
        && !String(compositionSnapshot.writingDraft || '').trim()
        && !String(compositionSnapshot.pendingWritingReview?.text || '').trim()
      if (canConsolidate) {
        try {
          const planningRes = await fetch('/api/webb-objectives', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'plan-writing', lesson: selectedLesson, objectives: saved.objectives,
              learnerNotes: restored.learnerNotes,
              blueprint: saved.compositionBlueprint || {
                controllingIdea: oldPlan.controllingIdea, discourseMode: oldPlan.discourseMode,
                closingGoal: oldPlan.closingGoal, bodyUnits: oldPlan.bodyUnits,
              },
              existingPlan: oldPlan, acceptedSentences: compositionSnapshot.acceptedSentences || {},
            }),
          })
          if (planningRes.ok && run === runGenerationRef.current && !webbExecutionFencedRef.current) {
            const { compositionPlan: nextPlan } = await planningRes.json()
            if (nextPlan?.protocolVersion === WEBB_COMPOSITION_PROTOCOL_VERSION
              && nextPlan.slots?.length <= oldPlan.slots.length
              && !compositionPlanViolations(nextPlan, saved.objectives.length).length) {
              compositionSnapshot = alignWebbWritingPlanOnResume(compositionSnapshot, nextPlan)
            }
          }
        } catch { /* Preserve the original plan rather than risking learner work on a failed conversion. */ }
      }
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      let composition = restoreWebbCompositionState(compositionSnapshot, saved.objectives)
      restored = await validateLegacyWritingNotes(
        saved.objectives,
        restored,
        saved.compositionBlueprint || null,
        composition.compositionPlan || saved.compositionPlan || null,
        composition.acceptedSentences || {},
      )
      restored = prepareWebbWritingReferences(saved.objectives, restored, saved.chatMessages || [])
      const validatedProgress = webbObjectiveProgress(saved.objectives, restored)
      if (composition.webbStage === WEBB_SESSION_STAGES.WRITING && validatedProgress.missingNoteIndices.length > 0) {
        composition = {
          ...composition,
          webbStage: WEBB_SESSION_STAGES.RESEARCH,
          writingMode: false,
          writingSubphase: WEBB_WRITING_SUBPHASES.IDLE,
          pendingWritingReview: null,
        }
      }
      commitLearningState(restored)
      announcedNotesRef.current = new Set(Object.entries(rawSaved.learnerNotes || {}).map(([index, note]) => index + ':' + note.text))
      pendingNoteAnnouncementsRef.current = []
      queueNewNotes(rawSaved, restored, saved.objectives)
      webbStageRef.current = composition.webbStage
      pendingWritingReviewRef.current = composition.pendingWritingReview
      writingResumeReplayRef.current = false
      setWritingMode(composition.writingMode)
      setWritingIndex(composition.writingIndex || 0)
      setWritingSubphase(composition.writingSubphase)
      setWritingDraft(String(composition.writingDraft || ''))
      setWritingAttempts(composition.writingAttempts || {})
      setAcceptedSentences(composition.acceptedSentences || {})
      setCompositionPlan(composition.compositionPlan || saved.compositionPlan || null)
      setEssay(composition.essay || null)
      setEssayMode(!!composition.essayMode)
      const restoredPacing = saved.webbPacing && typeof saved.webbPacing === 'object' ? saved.webbPacing : {}
      let restoredWorkReward = restoreWorkTimerReward(restoredPacing.workTimerReward,
        webbWorkRewardRef.current || createWorkTimerReward(learnerProfile || {}, 'webb'), 'webb')
      webbWorkRewardRef.current = restoredWorkReward
      setWebbWorkReward(restoredWorkReward)
      const restoredTurn = restoredPacing.responseTurn?.id
        && !(composition.webbStage === WEBB_SESSION_STAGES.RESEARCH && validatedProgress.writingReady)
        ? restoredPacing.responseTurn : null
      if (restoredTurn?.escalated && restoredWorkReward.settings.style === 'countup') {
        restoredWorkReward = recordWorkTimerStall(restoredWorkReward,
          restoredTurn, getResponseElapsedSeconds(restoredTurn, Date.now()))
        webbWorkRewardRef.current = restoredWorkReward
        setWebbWorkReward(restoredWorkReward)
      }
      const restoredGoldenKeySuspended = restoredPacing.goldenKeySuspended === true
      setWebbGoldenKeySuspended(restoredGoldenKeySuspended)
      responseTurnRef.current = restoredTurn
      escalationNotificationInFlightRef.current = false
      escalationNotificationLastAttemptRef.current = 0
      setResponseTurn(restoredTurn)
      setResponseElapsedSeconds(restoredTurn ? getResponseElapsedSeconds(restoredTurn, Date.now()) : 0)
      const restoredMilestones = restoredPacing.playMilestones && typeof restoredPacing.playMilestones === 'object' ? restoredPacing.playMilestones : {}
      playMilestonesRef.current = restoredMilestones
      setPlayMilestones(restoredMilestones)
      const restoredBreakCandidate = restoredPacing.activePlayBreak || null
      const restoredBreak = restoredBreakCandidate
        && (
          (restoredBreakCandidate.isPaused && Number(restoredBreakCandidate.pausedRemainingSeconds || 0) > 0)
          || (restoredBreakCandidate.endsAt && Date.parse(restoredBreakCandidate.endsAt) > Date.now())
        )
        ? restoredBreakCandidate
        : null
      activePlayBreakRef.current = restoredBreak
      setActivePlayBreak(restoredBreak)
      pendingPlayMilestoneRef.current = null
      snapshotRef.current = { ...saved, ...restored, ...composition, selectedLesson, webbPacing: { responseTurn: restoredTurn, playMilestones: restoredMilestones, activePlayBreak: restoredBreak, goldenKeySuspended: restoredGoldenKeySuspended, workTimerReward: restoredWorkReward } }
      setPhase(PHASE.CHATTING)
      setOfferResume(false)
      const resumeLk = selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id
      try { if (resumeLk) sessionStorage.setItem('webb_active_lesson_key', resumeLk) } catch {}
      const history = saved.chatMessages || []
      const progress = webbObjectiveProgress(saved.objectives, restored)
      const restoredTarget = Number.isInteger(saved.objectiveTargetIndex) && progress.remainingIndices.includes(saved.objectiveTargetIndex)
        ? saved.objectiveTargetIndex
        : (progress.remainingIndices[0] ?? progress.missingNoteIndices[0] ?? null)
      objectiveTargetRef.current = restoredTarget
      snapshotRef.current = { ...snapshotRef.current, objectiveTargetIndex: restoredTarget }
      if (composition.webbStage === WEBB_SESSION_STAGES.RESEARCH) {
        const pendingResponse = history.at(-1)?.role === 'user'
        const untrackedLegacy = Number(rawSaved.snapshotVersion || 0) < 5
          && !restored.understoodObj.length && history.some(message => message.role === 'user')
        if (progress.writingReady) {
          if (saved.objectives.some((_, i) => !isWritingReadyNote(rawSaved.learnerNotes?.[i])) && restoredMilestones['research-to-writing'] && !restoredBreak) {
            addMsg('Your research is complete. Your answers are saved. Choose Start writing from my research when you are ready.', { kind: 'pacing', pacingType: 'post-play-transition' })
          }
        } else if (pendingResponse) {
          // A refresh resumes the exact objective that owned the unanswered learner turn.
          await completeResearchTurn(history, saved.objectives, { recoverNotes: false })
        } else if (untrackedLegacy || progress.missingNoteIndices.length > 0) {
          // Legacy note recovery walks historical learner turns chronologically, one objective per turn.
          await completeResearchTurn(history, saved.objectives, { recoverNotes: true })
        }
      } else if (composition.webbStage === WEBB_SESSION_STAGES.WRITING && progress.missingNoteIndices.length > 0) {
        setPageError('Your writing position was restored, but one of its learner notes could not be recovered. Your essay work is preserved; do not restart the lesson.')
      }
    } catch (cause) {
      if (run === runGenerationRef.current) setPageError(cause?.message || 'Could not securely resume this lesson.')
    } finally {
      if (run === runGenerationRef.current) {
        setResumeBusy(false)
        if (!webbExecutionFencedRef.current) setChatLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!resumingAfterRefresh || !selectedLesson || resumeBusy || autoResumeAttemptedRef.current) return
    autoResumeAttemptedRef.current = true
    void handleResume({ automatic: true })
  }, [resumingAfterRefresh, selectedLesson, resumeBusy, handleResume])

  function handleRestartFromPrompt() {
    setOfferResume(false)
    // Keep the stored work until the protected start confirms ownership.
    selectLesson(selectedLesson, true)
  }

  // Local persistence remains the resume authority for Webb composition.
  snapshotSaveRef.current = saveLearningSnapshot
  snapshotRef.current = {
    snapshotVersion: WEBB_SNAPSHOT_VERSION,
    webbSessionStartedAt: webbSessionStartRef.current,
    selectedLesson, chatMessages, transcript, objectives, objectiveClues, compositionBlueprint,
    facilitatorNextPending,
    objectiveTargetIndex: objectiveTargetRef.current,
    ...learningStateRef.current,
    webbStage: webbStageRef.current,
    writingMode, writingIndex, writingSubphase, writingDraft, writingAttempts, acceptedSentences, compositionPlan, essay, essayMode,
    pendingWritingReview: pendingWritingReviewRef.current,
    webbPacing: {
      responseTurn: responseTurnRef.current,
      playMilestones: playMilestonesRef.current,
      activePlayBreak: activePlayBreakRef.current,
      goldenKeySuspended: webbGoldenKeySuspended,
    },
  }
  useEffect(() => {
    if (webbExecutionFencedRef.current || offerResume || phase !== PHASE.CHATTING || !selectedLesson) return
    snapshotSaveRef.current()
  }, [phase, selectedLesson, offerResume, chatMessages, transcript, objectives, objectiveClues, compositionBlueprint, facilitatorNextPending, learningState, writingMode, writingIndex, writingSubphase, writingDraft, writingAttempts, acceptedSentences, compositionPlan, essay, essayMode, responseTurn, playMilestones, activePlayBreak, webbGoldenKeySuspended])

  submitWritingAttemptRef.current = submitWritingAttempt
  useEffect(() => {
    const pending = pendingWritingReviewRef.current
    if (!pending || pending.retryRequired || writingResumeReplayRef.current || webbExecutionFencedRef.current) return
    if (offerResume || phase !== PHASE.CHATTING || !writingMode || writingEvaluating || chatLoading || checkError || storageError) return
    if (pending.objectiveIndex !== writingIndex || writingSubphase === WEBB_WRITING_SUBPHASES.COMMITTED) return
    if (!hasAllWritingReadyNotes(objectives, learnerNotesRef.current)) return
    writingResumeReplayRef.current = true
    void Promise.resolve(submitWritingAttemptRef.current?.(pending.text, { reuseMessage: pending.message }))
      .finally(() => { writingResumeReplayRef.current = false })
  }, [phase, offerResume, writingMode, writingIndex, writingSubphase, writingEvaluating, chatLoading, checkError, storageError, objectives])

  // Redirect to the canonical learner home when lesson list is shown.
  useEffect(() => {
    if (phase === PHASE.LIST && !listLoading && !offerResume && !routeLessonKey) {
      router.replace('/learn')
    }
  }, [phase, listLoading, offerResume, routeLessonKey, router])

  // ── Supabase transcript auto-save (Mrs. Webb) ─────────────────────────
  // Debounced: fires 3 s after the last transcript change while chatting.
  useEffect(() => {
    if (webbExecutionFencedRef.current) return
    if (phase !== PHASE.CHATTING || !selectedLesson || !transcript.length) return
    const tid = setTimeout(async () => {
      try {
        const lid = learnerId
        if (!lid || lid === 'demo') return
        const lessonId = selectedLesson.lessonKey || selectedLesson.lesson_id || selectedLesson.id || 'unknown'
        const lines = transcript.map(ln => ({
          role: (ln.role === 'user') ? 'user' : 'assistant',
          text: String(ln.text || '').trim(),
        })).filter(ln => ln.text)
        const txResult = await updateTranscriptLiveSegment({
          learnerId: lid,
          learnerName: learnerName.current || '',
          lessonId,
          lessonTitle: selectedLesson.title || lessonId,
          startedAt: webbSessionStartRef.current || new Date().toISOString(),
          lines,
          sessionId: canonicalSessionRef.current?.id || undefined,
          teacher: 'webb',
        })
        if (!txResult?.ok) {
          console.error('[Webb] Transcript save failed:', txResult?.reason, txResult?.error)
        }
      } catch (e) { console.error('[Webb] Transcript save error:', e) }
    }, 3000)
    return () => clearTimeout(tid)
  }, [transcript, phase, selectedLesson, learnerId])

  useEffect(() => { isMutedRef.current = isMuted }, [isMuted])

  // ── Orientation detection ─────────────────────────────────────────────
  useEffect(() => {
    const calc = () => {
      const w = window.innerWidth
      const h = window.innerHeight
      const land = w > h
      setIsLandscape(land)
      if (!land) { setVideoMaxHeight(null); setVideoColPct(45); return }
      let frac
      if (h <= 375)       frac = 0.40
      else if (h <= 600)  frac = 0.40 + ((h - 375) / 225) * 0.25
      else if (h <= 700)  frac = 0.65 + ((h - 600) / 100) * 0.05
      else if (h <= 1000) frac = 0.70 + ((h - 700) / 300) * 0.05
      else                frac = 0.75
      setVideoMaxHeight(Math.round(h * frac))
      setVideoColPct(50)
    }
    calc()
    window.addEventListener('resize', calc)
    window.addEventListener('orientationchange', calc)
    let vv = null
    try { vv = window.visualViewport || null } catch {}
    if (vv) { try { vv.addEventListener('resize', calc) } catch {} }
    return () => {
      window.removeEventListener('resize', calc)
      window.removeEventListener('orientationchange', calc)
      if (vv) { try { vv.removeEventListener('resize', calc) } catch {} }
    }
  }, [])

  // Measure video column height
  useEffect(() => {
    if (!isMobileLandscape) { setSBSH(null); return }
    const v = videoColRef.current
    if (!v) return
    const measure = () => {
      try {
        const h = v.getBoundingClientRect().height
        if (Number.isFinite(h) && h > 0) setSBSH(prev => prev !== Math.round(h) ? Math.round(h) : prev)
      } catch {}
    }
    measure()
    let ro
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      try { ro.observe(v) } catch {}
    } else { window.addEventListener('resize', measure) }
    return () => {
      try { ro?.disconnect() } catch {}
      window.removeEventListener('resize', measure)
    }
  }, [isMobileLandscape, videoMaxHeight])

  // ── TTS queue ─────────────────────────────────────────────────────────
  async function requestWebbVoice(text) {
    const res = await fetch('/api/webb-tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    return res.json()
  }

  async function drainTTSQueue() {
    if (ttsBusyRef.current) return
    const text = ttsQueueRef.current.shift()
    if (!text) return
    ttsBusyRef.current = true
    const gen = ttsGenRef.current  // capture before async gap; checked after fetch
    const openingSpeech = ttsOpeningProbeRef.current?.gen === gen ? ttsOpeningProbeRef.current : null
    const openingProbe = openingSpeech?.probe
    if (openingSpeech) ttsOpeningProbeRef.current = null
    if (!isMutedRef.current) {
      try {
        const requestAudio = () => requestWebbVoice(text)
        const data = await (openingSpeech?.preparedSpeech || (openingProbe ? openingProbe.span('synthesisMs', requestAudio) : requestAudio()))
        const audioUrl = data?.audio
        if (audioUrl && !isMutedRef.current && ttsGenRef.current === gen) {
          await new Promise((resolve) => {
            const audio = new Audio(audioUrl)
            ttsCurrentRef.current = audio
            setEngineState('playing')
            try { videoRef.current?.play() } catch {}
            const done = () => {
              if (ttsCurrentRef.current === audio) ttsCurrentRef.current = null
              if (!ttsQueueRef.current.length) {
                setEngineState('idle')
                try { if (videoRef.current) videoRef.current.pause() } catch {}
              }
              resolve()
            }
            audio.onended = done
            audio.onerror = done
            openingProbe?.playRequested()
            if (openingProbe) audio.addEventListener('playing', () => {
              if (!isMutedRef.current && ttsGenRef.current === gen) openingProbe.finish('spoken')
            }, { once: true })
            audio.play().catch(done)
          })
        }
      } catch {
        setEngineState('idle')
        try { if (videoRef.current) videoRef.current.pause() } catch {}
      }
    }
    openingProbe?.finish('no_audio')
    ttsBusyRef.current = false
    if (ttsQueueRef.current.length > 0) { drainTTSQueue() }
    else {
      setEngineState('idle')
      try { if (videoRef.current) videoRef.current.pause() } catch {}
    }
  }

  function speakText(text, openingProbe = null, preparedSpeech = null) {
    const t = String(text || '').trim()
    if (!t) return

    // Mrs. Webb should always speak the newest response. Older queued or currently
    // playing speech becomes stale as soon as a new teacher response exists.
    ttsGenRef.current++
    ttsOpeningProbeRef.current = openingProbe || preparedSpeech ? { gen: ttsGenRef.current, probe: openingProbe, preparedSpeech } : null
    ttsQueueRef.current = [t]

    const currentAudio = ttsCurrentRef.current
    if (currentAudio) {
      currentAudio.pause()
      const finishCurrent = currentAudio.onended || currentAudio.onerror
      currentAudio.onended = null
      currentAudio.onerror = null
      if (typeof finishCurrent === 'function') finishCurrent()
      else {
        if (ttsCurrentRef.current === currentAudio) ttsCurrentRef.current = null
        ttsBusyRef.current = false
        drainTTSQueue()
      }
      return
    }

    // If an older TTS fetch is still in flight, the generation bump above makes it
    // discard its audio. Its drain will pick up this newest queued response next.
    if (!ttsBusyRef.current) drainTTSQueue()
  }

  function skipTTS() {
    recordedWelcomeRef.current?.cancel()
    ttsGenRef.current++  // invalidate any in-flight fetch — it will discard its audio on resolution
    ttsQueueRef.current = []
    if (ttsCurrentRef.current) {
      ttsCurrentRef.current.pause()
      ttsCurrentRef.current.onended = null
      ttsCurrentRef.current = null
    }
    ttsBusyRef.current = false
    setEngineState('idle')
    try { if (videoRef.current) videoRef.current.pause() } catch {}
  }

  function toggleMute() {
    setIsMuted(prev => {
      const next = !prev
      isMutedRef.current = next
      if (next) recordedWelcomeRef.current?.cancel()
      if (next) skipTTS()
      return next
    })
  }

  // ── Transcript helpers ────────────────────────────────────────────────
  function addMsg(text, meta = {}, openingProbe = null, preparedSpeech = null) {
    const t = String(text || '').trim()
    if (!t) return
    if (meta.kind !== 'pacing' && meta.kind !== 'attention_reminder') webbResponseClock.reset()
    setTranscript(prev => {
      const next = [...prev, { ...meta, text: t, role: 'assistant' }]
      setActiveIndex(next.length - 1)
      return next
    })
    speakText(t, openingProbe, preparedSpeech)
  }

  function addStudentLine(text) {
    const t = String(text || '').trim()
    if (!t) return
    webbResponseClock.reset()
    setTranscript(prev => [...prev, { text: t, role: 'user' }])
  }

  async function handleWebbLineHelp(message, sourceIndex) {
    const lineText = String(message?.text || '').trim()
    if (!lineText || chatLoading || webbExecutionFencedRef.current) return

    setChatLoading(true)
    try {
      const lessonTitle = selectedLesson?.title || 'this lesson'
      let reply = lineText
      try {
        const instruction = [
          'You are Mrs. Webb, a warm and patient teacher.',
          `Lesson: "${lessonTitle}".`,
          buildLearnerLanguageGuidance({ grade: selectedLesson?.grade || selectedLesson?.gradeLevel, mode: LEARNER_LANGUAGE_MODES.RECOVERY }),
          `The learner tapped the hand beside this exact Mrs. Webb line: "${lineText.slice(0, 1800)}"`,
          'Rephrase only that selected line so it is easier to understand. Use a genuinely different, simpler explanation when needed instead of merely swapping words.',
          'If the selected line is a question, restate the same question more simply. Do not answer it, give a hint, or move to a new question.',
          'If it is an explanation or statement, keep the same meaning and explain it in simpler child-friendly words.',
          'Do not advance the lesson, assess the learner, change objectives, or introduce new material.',
          'Reply with only the restatement in 1-2 short spoken sentences. No markdown.',
        ].join('\n')
        const response = await fetch('/api/sonoma', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instruction,
            innertext: 'Repeat or rephrase the selected line.',
            skipAudio: true,
            lessonTopic: lessonTitle,
          }),
        })
        if (response.ok) {
          const data = await response.json()
          reply = String(data?.reply || '').trim() || lineText
        }
      } catch {
        // Exact repetition is the safe fallback when line-help generation is unavailable.
      }

      if (webbExecutionFencedRef.current) return

      const sourceMessageIndex = Number.isInteger(sourceIndex) ? sourceIndex : null
      const helpMessage = {
        role: 'assistant',
        content: reply,
        kind: 'line_help',
        sourceMessageIndex,
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `webb-line-help-${Date.now()}`,
        createdAt: new Date().toISOString(),
      }
      const nextHistory = [...chatMessages, helpMessage]
      setChatMessages(nextHistory)
      addMsg(reply, { kind: 'line_help', sourceMessageIndex })
      saveLearningSnapshot({ chatMessages: nextHistory, objectives })
    } finally {
      if (!webbExecutionFencedRef.current) setChatLoading(false)
    }
  }

  function commitWebbWorkReward(next) {
    if (!next || webbExecutionFencedRef.current) return
    webbWorkRewardRef.current = next
    setWebbWorkReward(next)
    persistWebbPacing({ workTimerReward: next })
  }

  function commitResponseTurn(next) {
    responseTurnRef.current = next
    setResponseTurn(next)
    if (!next) {
      setResponseElapsedSeconds(0)
    }
  }

  async function handleWebbWorkTimerOpen() {
    if (!responseTurnRef.current) return
    let allowed = false
    try {
      allowed = await ensurePinAllowed('timer')
    } catch {}
    if (allowed) setShowWorkTimerControls(true)
  }

  function handleWebbWorkElapsedUpdate(nextElapsedSeconds) {
    const current = responseTurnRef.current
    if (!current) return
    const recorded = (webbWorkRewardRef.current?.turnTimes || [])
      .filter(item => item.stage === current.stage)
      .reduce((total, item) => total + (Number(item.elapsedSeconds) || 0), 0)
    const elapsed = Math.max(0, Number(nextElapsedSeconds || 0) -
      (webbWorkRewardRef.current?.settings?.style === 'countdown' ? recorded : 0))
    let next = setWebbResponseElapsedSeconds(current, elapsed, Date.now())
    const reminderStage = reminderStageForElapsed(elapsed, webbPacingSettings.reminderIntervalMin)
    next = {
      ...next,
      reminderStage: Math.min(Number(current.reminderStage || 0), reminderStage),
    }
    commitResponseTurn(next)
    setResponseElapsedSeconds(getResponseElapsedSeconds(next, Date.now()))
    persistWebbPacing({ responseTurn: next })
  }

  function handleWebbWorkPauseToggle() {
    const current = responseTurnRef.current
    if (!current) return
    const now = Date.now()
    const facilitatorPaused = current.facilitatorPaused === true
    const withIntent = { ...current, facilitatorPaused: !facilitatorPaused }
    const next = facilitatorPaused
      ? resumeWebbResponseTurn(withIntent, now)
      : pauseWebbResponseTurn(withIntent, now)
    commitResponseTurn(next)
    persistWebbPacing({ responseTurn: next })
  }

  function commitPlayMilestones(next) {
    playMilestonesRef.current = next || {}
    setPlayMilestones(next || {})
  }

  function commitActivePlayBreak(next) {
    activePlayBreakRef.current = next || null
    setActivePlayBreak(next || null)
  }

  function pacingContext() {
    const tracked = canonicalSessionRef.current
    const activeLearnerId = tracked?.learnerId || routeLearnerId || learnerId
    const lessonKey = tracked?.lessonKey || currentWebbLessonKey
    if (!tracked?.id || !activeLearnerId) return null
    return { tracked, learnerId: activeLearnerId, lessonKey }
  }

  function emitWebbPacingEvent(eventType, eventKeySuffix, extra = {}) {
    const context = pacingContext()
    if (!context) return
    void recordWebbPacingEvent({
      learnerId: context.learnerId,
      sessionId: context.tracked.id,
      lessonKey: context.lessonKey,
      turnId: extra.turnId || null,
      eventType,
      eventKey: `webb:${context.tracked.id}:${eventKeySuffix}`,
      elapsedSeconds: extra.elapsedSeconds,
      reminderStage: extra.reminderStage,
      metadata: extra.metadata || {},
    })
  }

  function persistWebbPacing(overrides = {}) {
    if (!selectedLesson || webbExecutionFencedRef.current) return
    const pacing = {
      responseTurn: Object.prototype.hasOwnProperty.call(overrides, 'responseTurn') ? overrides.responseTurn : responseTurnRef.current,
      playMilestones: Object.prototype.hasOwnProperty.call(overrides, 'playMilestones') ? overrides.playMilestones : playMilestonesRef.current,
      activePlayBreak: Object.prototype.hasOwnProperty.call(overrides, 'activePlayBreak') ? overrides.activePlayBreak : activePlayBreakRef.current,
      goldenKeySuspended: Object.prototype.hasOwnProperty.call(overrides, 'goldenKeySuspended') ? overrides.goldenKeySuspended : webbGoldenKeySuspended,
      workTimerReward: Object.prototype.hasOwnProperty.call(overrides, 'workTimerReward') ? overrides.workTimerReward : webbWorkRewardRef.current,
    }
    saveLearningSnapshot({ webbPacing: pacing })
  }

  function noteWebbLearnerActivity() {
    const now = Date.now()
    lastLearnerActivityRef.current = now
    const current = responseTurnRef.current
    if (current) responseTurnRef.current = { ...current, lastActivityAt: new Date(now).toISOString() }
  }

  function startWebbResponseTurn(stage, signature) {
    if (!learnerProfileLoaded || !webbPacingSettings.responsePacingEnabled) return
    if (responseTurnRef.current || activePlayBreakRef.current || pendingPlayMilestoneRef.current) return
    const context = pacingContext()
    if (!context) return
    const now = Date.now()
    const turnId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `webb-turn-${now}`
    const turn = createWebbResponseTurn({ stage, nowMs: now, turnId })
    responseArmSignatureRef.current = signature || null
    escalationNotificationInFlightRef.current = false
    escalationNotificationLastAttemptRef.current = 0
    lastLearnerActivityRef.current = 0
    commitResponseTurn(turn)
    webbResponseClock.reset()
    setResponseElapsedSeconds(0)
    emitWebbPacingEvent('response_turn_started', `turn:${turn.id}:started`, {
      turnId: turn.id,
      reminderStage: 0,
      metadata: { stage: turn.stage },
    })
    persistWebbPacing({ responseTurn: turn })
  }

  function finishWebbResponseTurn(text, reason = 'response') {
    const current = responseTurnRef.current
    if (!current) return
    const elapsed = getResponseElapsedSeconds(current, Date.now())
    if (webbWorkRewardRef.current?.settings?.style === 'countdown') {
      const nextReward = recordWebbWorkTurn(webbWorkRewardRef.current, current, elapsed)
      if (nextReward !== webbWorkRewardRef.current) commitWebbWorkReward(nextReward)
    }
    emitWebbPacingEvent('response_received', `turn:${current.id}:response`, {
      turnId: current.id,
      elapsedSeconds: elapsed,
      reminderStage: current.reminderStage || 0,
      metadata: {
        stage: current.stage,
        reason,
        requestedHelp: learnerRequestedHelp(text),
        highestReminderStage: current.reminderStage || 0,
        escalated: current.escalated === true,
      },
    })
    commitResponseTurn(null)
    responseArmSignatureRef.current = null
    lastLearnerActivityRef.current = 0
    persistWebbPacing({ responseTurn: null })
  }

  function cancelWebbResponseTurn(reason = 'cancelled') {
    const current = responseTurnRef.current
    if (!current) return
    commitResponseTurn(null)
    responseArmSignatureRef.current = null
    lastLearnerActivityRef.current = 0
    persistWebbPacing({ responseTurn: null })
    if (reason === 'learner-setting-disabled') return
  }

  function pauseWebbPacingForNavigation() {
    const current = responseTurnRef.current
    if (!current) return
    const paused = pauseWebbResponseTurn(current, Date.now())
    commitResponseTurn(paused)
    persistWebbPacing({ responseTurn: paused })
  }

  function addWebbPacingReminder(stage, elapsed) {
    const current = responseTurnRef.current
    const message = WEBB_PACING_REMINDERS[stage]
    if (!current || !message || stage <= Number(current.reminderStage || 0)) return
    const next = { ...current, reminderStage: stage }
    commitResponseTurn(next)
    emitWebbPacingEvent('response_reminder', `turn:${current.id}:reminder:${stage}`, {
      turnId: current.id,
      elapsedSeconds: elapsed,
      reminderStage: stage,
      metadata: { stage: current.stage },
    })
    persistWebbPacing({ responseTurn: next })
    addMsg(message, { kind: 'pacing', pacingStage: stage })
  }

  async function deliverWebbEscalationNotification(turn, elapsed) {
    if (!turn?.id || turn.notificationDelivered || escalationNotificationInFlightRef.current) return
    if (Date.now() - escalationNotificationLastAttemptRef.current < 15000) return
    const context = pacingContext()
    if (!context) return
    escalationNotificationInFlightRef.current = true
    escalationNotificationLastAttemptRef.current = Date.now()
    try {
      const result = await createWebbAttentionNotification({
        learnerId: context.learnerId,
        learnerName: learnerName.current,
        sessionId: context.tracked.id,
        lessonKey: context.lessonKey,
        lessonTitle: selectedLesson?.title || '',
        turnId: turn.id,
        stage: turn.stage,
        elapsedSeconds: elapsed,
      })
      const current = responseTurnRef.current
      if (result?.ok && current?.id === turn.id && !current.notificationDelivered) {
        const delivered = { ...current, notificationDelivered: true }
        commitResponseTurn(delivered)
        persistWebbPacing({ responseTurn: delivered })
      }
    } catch (error) {
      console.warn('[Webb pacing] Facilitator escalation delivery failed:', error?.message || error)
    } finally {
      escalationNotificationInFlightRef.current = false
    }
  }

  function escalateWebbResponseTurn(elapsed) {
    const current = responseTurnRef.current
    if (!current || current.escalated) return
    const next = { ...current, reminderStage: 5, escalated: true, notificationDelivered: current.notificationDelivered === true }
    commitResponseTurn(next)
    if (webbWorkRewardRef.current?.settings?.style === 'countup') {
      const nextReward = recordWorkTimerStall(webbWorkRewardRef.current, next, elapsed)
      if (nextReward !== webbWorkRewardRef.current) commitWebbWorkReward(nextReward)
    }
    emitWebbPacingEvent('facilitator_escalated', `turn:${current.id}:escalated`, {
      turnId: current.id,
      elapsedSeconds: elapsed,
      reminderStage: 5,
      metadata: { stage: current.stage },
    })
    persistWebbPacing({ responseTurn: next })
    void deliverWebbEscalationNotification(next, elapsed)
  }

  function queueWebbPlayBreak(milestone, alsoMark = []) {
    if (!webbPacingSettings.playTimesEnabled || activePlayBreakRef.current || pendingPlayMilestoneRef.current) return
    if (playMilestonesRef.current?.[milestone]) return
    const marked = { ...playMilestonesRef.current }
    for (const key of [milestone, ...alsoMark]) marked[key] = true
    pendingPlayMilestoneRef.current = milestone

    void (async () => {
      const priorSpeechFinished = await waitForTTSIdle(45000)
      if (webbExecutionFencedRef.current || pendingPlayMilestoneRef.current !== milestone) return
      if (!priorSpeechFinished) skipTTS()
      if (!webbPacingSettings.playTimesEnabled) {
        pendingPlayMilestoneRef.current = null
        return
      }
      addMsg('You can play until the play timer runs out. I will let you know when it is time to continue.', {
        kind: 'pacing',
        pacingType: 'play-break-intro',
      })
      const announcementFinished = await waitForTTSIdle(30000)
      if (webbExecutionFencedRef.current || pendingPlayMilestoneRef.current !== milestone) return
      if (!announcementFinished) skipTTS()
      if (!webbPacingSettings.playTimesEnabled) {
        pendingPlayMilestoneRef.current = null
        return
      }
      const baseDurationSeconds = webbPlayDurationSeconds(webbPacingSettings, {
        goldenKeyActive: false,
        goldenKeyBonusMin: 0,
      })
      const durationSeconds = webbPlayDurationSeconds(webbPacingSettings, {
        goldenKeyActive: webbGoldenKeyActive,
        goldenKeyBonusMin: webbGoldenKeyBonusMin,
      })
      const now = Date.now()
      const breakState = {
        id: `webb-play-${milestone}-${now}`,
        milestone,
        milestones: [milestone, ...alsoMark],
        startedAt: new Date(now).toISOString(),
        endsAt: new Date(now + durationSeconds * 1000).toISOString(),
        durationSeconds,
        baseDurationSeconds,
        goldenKeyConfiguredBonusMin: webbGoldenKeyConfiguredBonusMin,
        goldenKeyBonusMin: webbGoldenKeyActive ? webbGoldenKeyBonusMin : 0,
        goldenKeySuspended: webbGoldenKeySuspended,
       workTimerReward: webbWorkRewardRef.current,
        isPaused: false,
        pausedAt: null,
        pausedRemainingSeconds: null,
      }
      pendingPlayMilestoneRef.current = null
      cancelWebbResponseTurn('play-break')
      setWebbPlayActivity('')
      setWebbPlayActivityBusy(false)
      commitActivePlayBreak(breakState)
      commitPlayMilestones(marked)
      emitWebbPacingEvent('play_break_started', `play:${milestone}:started`, {
        metadata: {
          milestone,
          collapsedMilestones: alsoMark,
          durationSeconds,
          goldenKeyBonusMin: breakState.goldenKeyBonusMin,
        },
      })
      persistWebbPacing({ playMilestones: marked, activePlayBreak: breakState, responseTurn: null })
    })()
  }

  async function resumeResearchAfterPlay() {
    if (webbExecutionFencedRef.current || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH) return
    const progress = webbObjectiveProgress(objectives, learningStateRef.current)
    if (!progress.remainingObjectives.length) return
    const history = Array.isArray(snapshotRef.current?.chatMessages) && snapshotRef.current.chatMessages.length
      ? snapshotRef.current.chatMessages
      : chatMessages
    setChatLoading(true)
    try {
      const response = await fetch('/api/webb-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history,
          lesson: selectedLesson,
          remainingObjectives: progress.remainingObjectives,
          completedObjectives: progress.completedObjectives,
          resumeAfterPlay: true,
        }),
      })
      if (!response.ok) throw new Error('Could not resume after play')
      const data = await response.json()
      const reply = String(data?.reply || '').trim()
      if (!reply) throw new Error('Mrs. Webb did not return a resume question')
      const assistantMsg = objectivePromptMessage(reply, progress.remainingIndices[0], progress.remainingObjectives[0], data.objectivePrompt, { kind: 'pacing', id: crypto.randomUUID(), createdAt: new Date().toISOString() })
      const finalHistory = [...history, assistantMsg]
      setChatMessages(finalHistory)
      saveLearningSnapshot({ chatMessages: finalHistory })
      addMsg(reply, { kind: 'pacing', pacingType: 'post-play-resume' })
    } catch {
      const fallbackPrompt = `Can you explain in your own words: ${progress.remainingObjectives[0]}?`
      const fallbackReply = `Welcome back! Let's pick up where we left off. ${fallbackPrompt}`
      const assistantMsg = objectivePromptMessage(fallbackReply, progress.remainingIndices[0], progress.remainingObjectives[0], fallbackPrompt, { kind: 'pacing', id: crypto.randomUUID(), createdAt: new Date().toISOString() })
      const finalHistory = [...history, assistantMsg]
      setChatMessages(finalHistory)
      saveLearningSnapshot({ chatMessages: finalHistory })
      addMsg(fallbackReply, { kind: 'pacing', pacingType: 'post-play-resume' })
    } finally {
      if (!webbExecutionFencedRef.current) setChatLoading(false)
    }
  }

  function finishWebbPlayBreak(reason = 'expired') {
    const current = activePlayBreakRef.current
    if (!current) return
    skipTTS()
    setWebbPlayActivity('')
    setWebbPlayActivityBusy(false)
    setWorkVideoUsed(false)
    setVideoResource(null)
    setMediaOverlay(null)
    emitWebbPacingEvent('play_break_completed', `play:${current.milestone}:completed`, {
      metadata: {
        milestone: current.milestone,
        reason,
        plannedDurationSeconds: current.durationSeconds,
      },
    })
    commitActivePlayBreak(null)
    persistWebbPacing({ activePlayBreak: null })
    if (current.milestone === 'research-to-writing') {
      const progress = webbObjectiveProgress(objectives, learningStateRef.current)
      if (progress.allObjectivesMet && !progress.writingReady) {
        const history = snapshotRef.current?.chatMessages || chatMessages
        void completeResearchTurn(history, objectives, { recoverNotes: true })
        return
      }
      addMsg('Welcome back! Playtime is over, and now it is time to turn your research notes into writing. Choose Start writing from my research when you are ready.', {
        kind: 'pacing',
        pacingType: 'post-play-transition',
      })
    } else if (current.milestone === 'research-midpoint') {
      void resumeResearchAfterPlay()
    } else if (current.milestone === 'writing-midpoint') {
      addMsg("Welcome back! Let's move to the next sentence.", {
        kind: 'pacing',
        pacingType: 'post-play-writing-resume',
      })
      void handleNextWritingSentence()
    }
  }

  function persistActiveWebbPlayBreak(nextBreak, extra = {}) {
    if (!nextBreak) return
    commitActivePlayBreak(nextBreak)
    persistWebbPacing({ activePlayBreak: nextBreak, ...extra })
  }

  function handleWebbPlayPauseToggle() {
    const current = activePlayBreakRef.current
    if (!current) return
    const next = setWebbPlayPaused(current, !current.isPaused, Date.now())
    persistActiveWebbPlayBreak(next)
  }

  function handleWebbPlayElapsedUpdate(newElapsed) {
    const current = activePlayBreakRef.current
    if (!current) return
    const requestedElapsed = Number(newElapsed)
    if (!Number.isFinite(requestedElapsed)) return
    const now = Date.now()
    const currentDuration = Math.max(0, Number(current.durationSeconds || 0))
    const currentRemaining = webbPlayRemainingSeconds(current, now)
    const currentElapsed = Math.max(0, currentDuration - currentRemaining)
    const deltaSeconds = currentElapsed - requestedElapsed
    const nextDuration = Math.max(0, currentDuration + deltaSeconds)
    const nextRemaining = Math.max(0, currentRemaining + deltaSeconds)
    const next = setWebbPlayRemainingSeconds({ ...current, durationSeconds: nextDuration }, nextRemaining, now)
    persistActiveWebbPlayBreak(next)
  }

  async function handleWebbApplyGoldenKey() {
    if (!webbGoldenKeysEntitled || !webbGoldenKeysEnabled || webbGoldenKeyApplied) return
    const activeLearnerId = canonicalSessionRef.current?.learnerId || routeLearnerId || learnerId
    if (!activeLearnerId || activeLearnerId === 'demo' || !currentWebbLessonKey) return
    try {
      const applied = await applyGoldenKeyToLesson({ learnerId: activeLearnerId, lessonKey: currentWebbLessonKey })
      if (applied?.ok !== true) return
      const bonusMin = Math.max(0, Number(applied.goldenKeyBonusMin ?? learnerProfile?.golden_key_bonus_min ?? 0))
      setLearnerProfile(current => ({
        ...(current || {}),
        ...(Number.isFinite(Number(applied.goldenKeys)) ? { golden_keys: Number(applied.goldenKeys) } : {}),
        golden_key_bonus_min: bonusMin,
        active_golden_keys: applied.activeGoldenKeys || { ...((current || {}).active_golden_keys || {}), [currentWebbLessonKey]: true },
      }))
      setWebbGoldenKeySuspended(false)
      const currentBreak = activePlayBreakRef.current
      if (currentBreak) {
        const next = {
          ...setWebbPlayGoldenKeyBonus(currentBreak, bonusMin, Date.now()),
          goldenKeyConfiguredBonusMin: bonusMin,
          goldenKeySuspended: false,
        }
        persistActiveWebbPlayBreak(next, { goldenKeySuspended: false })
      } else {
        persistWebbPacing({ goldenKeySuspended: false })
      }
    } catch (error) {
      console.warn('[Webb pacing] Failed to apply Golden Key:', error?.message || error)
    }
  }

  function handleWebbSuspendGoldenKey() {
    if (!webbGoldenKeyApplied || webbGoldenKeySuspended) return
    setWebbGoldenKeySuspended(true)
    const currentBreak = activePlayBreakRef.current
    if (currentBreak) {
      const next = {
        ...setWebbPlayGoldenKeyBonus(currentBreak, 0, Date.now()),
        goldenKeyConfiguredBonusMin: webbGoldenKeyConfiguredBonusMin,
        goldenKeySuspended: true,
      }
      persistActiveWebbPlayBreak(next, { goldenKeySuspended: true })
    } else {
      persistWebbPacing({ goldenKeySuspended: true })
    }
  }

  function handleWebbUnsuspendGoldenKey() {
    if (!webbGoldenKeyApplied || !webbGoldenKeySuspended) return
    const bonusMin = Math.max(0, Number(learnerProfile?.golden_key_bonus_min || webbGoldenKeyConfiguredBonusMin || 0))
    setWebbGoldenKeySuspended(false)
    const currentBreak = activePlayBreakRef.current
    if (currentBreak) {
      const next = {
        ...setWebbPlayGoldenKeyBonus(currentBreak, bonusMin, Date.now()),
        goldenKeyConfiguredBonusMin: bonusMin,
        goldenKeySuspended: false,
      }
      persistActiveWebbPlayBreak(next, { goldenKeySuspended: false })
    } else {
      persistWebbPacing({ goldenKeySuspended: false })
    }
  }

  async function handlePlayWithWebb(activity = 'Joke') {
    if (!activePlayBreakRef.current || webbPlayActivityBusy) return
    setWebbPlayActivityBusy(true)
    try {
      const lessonTitle = String(selectedLesson?.title || 'this lesson').trim()
      const requestedActivity = ['Joke', 'Riddle', 'Poem', 'Story', 'Fill-in-Fun'].includes(activity) ? activity : 'Joke'
      const activityInstruction = {
        Joke: 'Tell one quick joke with its punchline.',
        Riddle: 'Give one tiny riddle, then include the answer after a short pause marker like "Answer:".',
        Poem: 'Make a four-line silly poem.',
        Story: 'Make a three-sentence silly mini-story.',
        'Fill-in-Fun': 'Make one silly fill-in-the-blank sentence and then show one funny possible answer after "Example:".',
      }[requestedActivity]
      const instruction = [
        'You are Mrs. Webb during a short learner play break.',
        `The lesson is "${lessonTitle}".`,
        `The learner chose ${requestedActivity}. ${activityInstruction}`,
        'Keep it age-appropriate and under 80 words.',
        'This is play time, not instruction: do not quiz the learner, test mastery, mention objectives, or ask them to do schoolwork.',
        'Speak as Mrs. Webb. Return only the requested playful item.',
      ].join(' ')
      const response = await fetch('/api/sonoma', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction, innertext: '', skipAudio: true, lessonTopic: lessonTitle }),
      })
      if (!response.ok) throw new Error(`Play request failed (${response.status})`)
      const data = await response.json()
      const reply = String(data?.reply || '').trim() || 'Why did the pencil take a break? It needed a little point of rest!'
      if (!activePlayBreakRef.current) return
      setWebbPlayActivity(reply)
      speakText(reply)
      const current = activePlayBreakRef.current
      emitWebbPacingEvent('play_with_webb', `play:${current.id}:with-webb:${Date.now()}`, {
        metadata: { milestone: current.milestone, source: 'play-with-webb' },
      })
      await waitForTTSIdle()
    } catch (error) {
      const fallback = 'Why did the pencil take a break? It needed a little point of rest!'
      if (activePlayBreakRef.current) {
        setWebbPlayActivity(fallback)
        speakText(fallback)
      }
    } finally {
      setWebbPlayActivityBusy(false)
    }
  }

  useEffect(() => {
    const current = responseTurnRef.current
    if (!current) return
    const shouldPause = current.facilitatorPaused === true
      || phase !== PHASE.CHATTING
      || chatLoading
      || engineState === 'playing'
      || ttsBusyRef.current
      || ttsQueueRef.current.length > 0
      || !!ttsCurrentRef.current
      || !!mediaOverlay
      || !!activePlayBreak
      || !!pendingFeatureHelp
      || !!webbOwnershipEndedReason
      || webbExecutionFencedRef.current
    const next = shouldPause ? pauseWebbResponseTurn(current, Date.now()) : resumeWebbResponseTurn(current, Date.now())
    if (next !== current) {
      commitResponseTurn(next)
      persistWebbPacing({ responseTurn: next })
    }
  }, [phase, chatLoading, engineState, mediaOverlay, activePlayBreak, pendingFeatureHelp, webbOwnershipEndedReason]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setShowWorkTimerControls(false)
  }, [responseTurn?.id])

  useEffect(() => {
    if (webbPacingSettings.responsePacingEnabled || !responseTurnRef.current) return
    cancelWebbResponseTurn('learner-setting-disabled')
  }, [webbPacingSettings.responsePacingEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (webbPacingSettings.playTimesEnabled || !activePlayBreakRef.current) return
    finishWebbPlayBreak('learner-setting-disabled')
  }, [webbPacingSettings.playTimesEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!learnerProfileLoaded || !responseTurn?.id || !webbPacingSettings.responsePacingEnabled) return undefined
    const tick = () => {
      let current = responseTurnRef.current
      if (!current) return
      const nowMs = Date.now()
      const interactionBlocked = phase !== PHASE.CHATTING
        || chatLoading
        || engineState === 'playing'
        || ttsBusyRef.current
        || ttsQueueRef.current.length > 0
        || !!ttsCurrentRef.current
        || !!mediaOverlay
        || !!activePlayBreakRef.current
        || !!pendingFeatureHelp
        || !!webbOwnershipEndedReason
        || isMicrophoneCapturing()
      // Exclude teacher speech, media, microphone input and facilitator holds from
      // both the elapsed clock and Golden Key thresholds, not just reminder speech.
      const shouldPause = interactionBlocked || current.facilitatorPaused === true
      if (shouldPause && !current.pauseStartedAt) {
        current = pauseWebbResponseTurn(current, nowMs)
        commitResponseTurn(current)
        persistWebbPacing({ responseTurn: current })
      } else if (!shouldPause && current.pauseStartedAt) {
        current = resumeWebbResponseTurn(current, nowMs)
        commitResponseTurn(current)
        persistWebbPacing({ responseTurn: current })
      }
      const elapsed = getResponseElapsedSeconds(current, nowMs)
      setResponseElapsedSeconds(elapsed)
      // Display from presentation time, including teacher narration. Response
      // eligibility remains based on 'elapsed', which excludes blocked time.
      if (shouldPause) return
      if (nowMs - lastLearnerActivityRef.current < 60000) return
      if (current.escalated && Number(current.reminderStage || 0) >= 5) {
        if (!current.notificationDelivered) void deliverWebbEscalationNotification(current, elapsed)
        return
      }
      const dueStage = reminderStageForElapsed(elapsed, webbPacingSettings.reminderIntervalMin)
      if (dueStage <= Number(current.reminderStage || 0)) return
      if (dueStage >= 5) escalateWebbResponseTurn(elapsed)
      else addWebbPacingReminder(dueStage, elapsed)
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [learnerProfileLoaded, responseTurn?.id, webbPacingSettings.responsePacingEnabled, webbPacingSettings.reminderIntervalMin, phase, chatLoading, engineState, mediaOverlay, activePlayBreak, pendingFeatureHelp, webbOwnershipEndedReason]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!learnerProfileLoaded || !webbPacingSettings.playTimesEnabled) return
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || writingMode || chatLoading) return
    if (activePlayBreakRef.current || pendingPlayMilestoneRef.current) return
    const threshold = midpointThreshold(objectives.length)
    const midpointDue = !!threshold
      && webbPacingSettings.researchMidpointEnabled
      && !playMilestonesRef.current['research-midpoint']
      && understoodObj.length >= threshold
    const transitionDue = objectives.length > 0
      && webbPacingSettings.transitionEnabled
      && !playMilestonesRef.current['research-to-writing']
      && webbObjectiveProgress(objectives, learningStateRef.current).allObjectivesMet
    if (transitionDue) queueWebbPlayBreak('research-to-writing', midpointDue ? ['research-midpoint'] : [])
    else if (midpointDue) queueWebbPlayBreak('research-midpoint')
  }, [learnerProfileLoaded, webbPacingSettings.playTimesEnabled, webbPacingSettings.researchMidpointEnabled, webbPacingSettings.transitionEnabled, phase, writingMode, chatLoading, objectives, understoodObj.length, learnerNotes, activePlayBreak]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!learnerProfileLoaded || !webbPacingSettings.playTimesEnabled || !webbPacingSettings.writingMidpointEnabled) return
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.WRITING || !writingMode || chatLoading || writingEvaluating) return
    if (activePlayBreakRef.current || pendingPlayMilestoneRef.current || playMilestonesRef.current['writing-midpoint']) return
    const writingUnitCount = compositionPlan?.slots?.length || objectives.length
    const threshold = midpointThreshold(writingUnitCount)
    if (!threshold) return
    const acceptedCount = Array.from({ length: writingUnitCount }, (_, index) => index).filter(index => acceptedSentences?.[index]?.provenance === 'learner-message').length
    // Mid-writing play is learner-started from the committed-sentence button, after the sentence is written down.
  }, [learnerProfileLoaded, webbPacingSettings.playTimesEnabled, webbPacingSettings.writingMidpointEnabled, phase, writingMode, writingSubphase, chatLoading, writingEvaluating, objectives, compositionPlan, acceptedSentences, activePlayBreak]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!learnerProfileLoaded || !webbPacingSettings.responsePacingEnabled) return undefined
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || writingMode || chatLoading) return undefined
    if (responseTurnRef.current || activePlayBreakRef.current || pendingPlayMilestoneRef.current || mediaOverlay || pendingFeatureHelp) return undefined
    if (objectives.length > 0 && hasAllWritingReadyNotes(objectives, learnerNotesRef.current)) return undefined
    const last = transcript.at(-1)
    if (last?.role !== 'assistant' || ['pacing', 'line_help'].includes(last?.kind) || !expectsLearnerResponse(last?.text)) return undefined
    const signature = `research:${transcript.length}:${last.text}`
    if (responseArmSignatureRef.current === signature) return undefined
    // Begin the visible count-up as the teacher presents the prompt, not
    // after TTS completes. The pacing clock pauses during teacher speech.
    startWebbResponseTurn('research', signature)
  }, [learnerProfileLoaded, webbPacingSettings.responsePacingEnabled, phase, writingMode, chatLoading, transcript, objectives, mediaOverlay, activePlayBreak, pendingFeatureHelp]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!learnerProfileLoaded || !webbPacingSettings.responsePacingEnabled) return undefined
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.WRITING || !writingMode || chatLoading || writingEvaluating) return undefined
    if (![WEBB_WRITING_SUBPHASES.FOCUS, WEBB_WRITING_SUBPHASES.REVIEW].includes(writingSubphase)) return undefined
    if (responseTurnRef.current || activePlayBreakRef.current || pendingPlayMilestoneRef.current || pendingFeatureHelp) return undefined
    const attempts = Array.isArray(writingAttempts?.[writingIndex]) ? writingAttempts[writingIndex].length : 0
    const signature = `writing:${writingIndex}:${writingSubphase}:${attempts}`
    if (responseArmSignatureRef.current === signature) return undefined
    // A new sentence starts its stopwatch as the writing task appears.
    // Speech remains excluded from the learner's reminder/stall calculation.
    startWebbResponseTurn('writing', signature)
  }, [learnerProfileLoaded, webbPacingSettings.responsePacingEnabled, phase, writingMode, writingIndex, writingSubphase, writingAttempts, chatLoading, writingEvaluating, activePlayBreak, pendingFeatureHelp]) // eslint-disable-line react-hooks/exhaustive-deps

  // Like addMsg but tags the transcript entry with a passage index so the
  // bubble renderer can show a citation link back to the article highlight.
  function addPassageMsg(text, passageIdx) {
    const t = String(text || '').trim()
    if (!t) return
    webbResponseClock.reset()
    setTranscript(prev => {
      const next = [...prev, { text: t, role: 'assistant', passageIdx }]
      setActiveIndex(next.length - 1)
      return next
    })
    speakText(t)
  }

  // Scroll the article iframe to passage[idx]. isProgrammatic suppresses the
  // manual-scroll flag so auto-scroll continues working after our own scrolls.
  function scrollToPassage(idx, isProgrammatic = false) {
    // Auto-scroll (TTS) honours the user's manual scroll position; pin clicks always go.
    if (isProgrammatic && userScrolledArticleRef.current) return
    if (isProgrammatic) {
      programmaticScrollRef.current = true
      setTimeout(() => { programmaticScrollRef.current = false }, 800)
    }
    if (!isProgrammatic) {
      // Pin click — make sure article overlay is visible
      setMediaOverlay('article')
    }
    // Use getElementById so we are never relying on stale DOM refs from before
    // a potential iframe remount. Retry up to 8 times × 250 ms to allow the
    // re-apply-highlights effect enough time to re-inject the spans after remount.
    const tryScroll = (left) => {
      const doc = articleIframeRef.current?.contentDocument
      const el  = doc?.getElementById(`webb-passage-${idx}`) ?? passageEls.current[idx]
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } else if (left > 0) {
        setTimeout(() => tryScroll(left - 1), 250)
      }
    }
    setTimeout(() => tryScroll(8), 50)
  }

  // Seek to a segment and auto-play; useEffect above auto-pauses at endSec.
  function playSegment(startSec, endSec) {
    setMediaOverlay('video')
    segmentEndRef.current = typeof endSec === 'number' ? endSec : null
    // Poll for iframe mount in case the overlay was just opened
    const doCmd = (left) => {
      if (videoIframeRef.current?.contentWindow) {
        ytCmd('seekTo', [startSec, true])
        ytCmd('playVideo')
      } else if (left > 0) {
        setTimeout(() => doCmd(left - 1), 120)
      }
    }
    setTimeout(() => doCmd(10), 60)
  }

  // Add a transcript bubble tagged with momentIdx so it shows a ▶ replay button
  function addMomentMsg(text, momentIdx) {
    const t = String(text || '').trim()
    if (!t) return
    setTranscript(prev => {
      const next = [...prev, { text: t, role: 'assistant', momentIdx }]
      setActiveIndex(next.length - 1)
      return next
    })
  }

  // Resolves once the segment auto-pause fires or the deadline is reached
  function waitForSegmentEnd(endSec, maxWaitMs) {
    return new Promise(resolve => {
      const startedAt = Date.now()
      const deadline  = startedAt + (maxWaitMs ?? 90000)
      const check = () => {
        if (Date.now() - startedAt < 1500) { setTimeout(check, 400); return }
        if (segmentEndRef.current === null ||
            videoCurrentTimeRef.current >= endSec ||
            Date.now() > deadline) resolve()
        else setTimeout(check, 400)
      }
      setTimeout(check, 200)
    })
  }

  // Open/close the video overlay with tier-aware Mrs. Webb messages.
  function openApprovedWorkVideo(resource) {
    const choices = workVideoChoices(mediaRows, workVideoUsed)
    if (!choices.some((item) => item.id === resource?.id) || activePlayBreakRef.current) return
    setVideoResource({
      ...resource, videoId: resource.id, embedUrl: videoEmbedUrl(resource.id),
      relevanceTier: 'high', hasChapters: false, hasCaptions: false,
    })
    setWorkVideoUsed(true)
    try { localStorage.setItem(workVideoStorageKey, workVideoPeriodSignature) } catch {}
    setWorkVideoMenuOpen(false)
    setVideoSearchOpen(false)
    setMediaOverlay('video')
  }

  function handleVideoButtonClick() {
    if (mediaOverlay === 'video') { setMediaOverlay(null); return }
    const choices = workVideoChoices(mediaRows, workVideoUsed)
    if (!choices.length || activePlayBreakRef.current) return
    if (choices.length === 1) { openApprovedWorkVideo(choices[0]); return }
    setWorkVideoMenuOpen(true)
  }

  async function interpretVideo() {
    const vid = videoResource?.videoId
    if (!vid || interpretingVideo) return

    // Fast path: we already know this video has neither captions nor chapters.
    // Skip the API round-trip and tell the student up front.
    if (videoResource.hasCaptions === false && videoResource.hasChapters === false) {
      const isHigh = videoResource.relevanceTier !== 'low'
      addMsg(isHigh
        ? "This video is a great match, but it doesn't have chapters so I can't jump to specific moments. Go ahead and watch it — ask me about anything that pops up!"
        : "I found this video because it covers some related ideas, but without chapters I can't take you to specific parts. Give it a watch and bring any questions my way!"
      )
      return
    }

    setInterpretingVideo(true)
    const targetIndex = objectives.findIndex((_, index) => !learningStateRef.current.understoodObj.includes(index))
    if (targetIndex >= 0) markObjectiveAssistance(targetIndex, WEBB_ASSISTANCE_TYPES.VISUAL_EXPOSURE)
    setMediaOverlay('video')
    setVideoMoments([])
    try {
      const res = await fetch('/api/webb-video-interpret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId:          vid,
          lessonTitle:      selectedLesson?.title || '',
          grade:            selectedLesson?.grade ? `Grade ${selectedLesson.grade}` : 'elementary',
          learnerName:      learnerName.current || '',
          objectives,
          completedIndices: learningStateRef.current.understoodObj,
        }),
      })
      const data = await res.json()
      if (data.error === 'transcript_unavailable') {
        const isHigh = videoResource?.relevanceTier !== 'low'
        addMsg(isHigh
          ? "This video looks like a great match, but it doesn't have chapters so I can't take you to specific moments. Go ahead and watch — ask me anything that comes up!"
          : "I found this video because it relates to some of our ideas, but it doesn't have chapters so I can't jump to key parts. Feel free to watch what's here — bring any questions my way!"
        )
        setInterpretingVideo(false)
        return
      }
      const moments = data.moments || []
      if (!moments.length) {
        addMsg("I couldn't identify the key moments in this video. Try watching it and ask me about anything interesting!")
        return
      }
      setVideoMoments(moments)
      // videoResearchHistory tracks moment intros so the assessment push has full context
      const videoResearchHistory = [...chatMessages]
      for (let i = 0; i < moments.length; i++) {
        const m = moments[i]
        if (m.intro) {
          const introMsg = { role: 'assistant', content: m.intro }
          videoResearchHistory.push(introMsg)
          setChatMessages(prev => [...prev, introMsg])
          addMsg(m.intro)
        }
        await waitForTTSIdle()
        addMomentMsg(`\uD83C\uDFA5 ${m.title} \u00B7 ${formatVideoTime(m.startSeconds)}`, i)
        const segMs = Math.max(10, m.endSeconds - m.startSeconds) * 1000
        playSegment(m.startSeconds, m.endSeconds)
        await waitForSegmentEnd(m.endSeconds, segMs + 8000)
        await new Promise(r => setTimeout(r, 600))
      }

      // ── Assessment push: ask the student to demonstrate objective comprehension ──
      // Build snapshot of remaining objectives at the moment the tour ends
      const remaining = objectives.filter((_, i) => !learningStateRef.current.understoodObj.includes(i))
      try {
        const assessRes = await fetch('/api/webb-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages:            videoResearchHistory,
            lesson:              selectedLesson,
            media:               { video: videoResource || null, article: articleResource ? { title: articleResource.title, source: articleResource.source } : null },
            remainingObjectives: remaining,
            assessmentPush:      true,
          }),
        })
        const assessData = await assessRes.json()
        const assessReply = assessData.reply
        if (assessReply) {
          const aMsg = objectivePromptMessage(assessReply, targetIndex, objectives[targetIndex], assessData.objectivePrompt)
          setChatMessages(prev => [...prev, aMsg])
          addMsg(assessReply)
          await waitForTTSIdle()
          // Check if the student's previous responses already covered anything
          await checkObjectivesAfterTurn([...videoResearchHistory, aMsg], objectives)
        } else {
          const fallbackPrompt = targetIndex >= 0 ? `Can you explain in your own words: ${objectives[targetIndex]}?` : 'What was the most interesting thing you just learned?'
          const fallbackReply = `Great job watching those key moments! ${fallbackPrompt}`
          const aMsg = objectivePromptMessage(fallbackReply, targetIndex, objectives[targetIndex], targetIndex >= 0 ? fallbackPrompt : null)
          setChatMessages(prev => [...prev, aMsg])
          addMsg(fallbackReply)
          await waitForTTSIdle()
        }
      } catch {
        const fallbackPrompt = targetIndex >= 0 ? `Can you explain in your own words: ${objectives[targetIndex]}?` : 'What was the most interesting part for you?'
        const fallbackReply = `Those were the key moments! ${fallbackPrompt}`
        const aMsg = objectivePromptMessage(fallbackReply, targetIndex, objectives[targetIndex], targetIndex >= 0 ? fallbackPrompt : null)
        setChatMessages(prev => [...prev, aMsg])
        addMsg(fallbackReply)
        await waitForTTSIdle()
      }
    } catch (e) { console.error('[webb] interpretVideo error:', e) }
    setInterpretingVideo(false)
  }

  // ── Lesson list ───────────────────────────────────────────────────────
  async function loadLessons(id, signal) {
    const lid = id ?? learnerId
    setPageError('')
    if (!lid) {
      setPageError('Select a learner from the Syllabus first.')
      setListLoading(false)
      return
    }
    setListLoading(true)
    try {
      // The Syllabus supplies the exact lesson. Do not fetch the old library,
      // unrelated Storage files, or lesson history before opening it.
      if (routeLessonKey) {
        const lesson = await loadOwnedInstructionalLesson({ learnerId: lid, lessonKey: routeLessonKey, signal })
        if (signal?.aborted) return
        try { sessionStorage.removeItem('webb_pending_lesson_key') } catch {}
        void selectLesson(lesson.isGenerated ? { ...lesson, subject: 'generated' } : lesson)
        return
      }
      const [availRes, historyRes] = await Promise.all([
        fetch(`/api/learner/available-lessons?learner_id=${encodeURIComponent(lid)}`)
          .then(r => r.ok ? r.json() : Promise.reject(new Error('Could not load lessons.'))),
        fetch(`/api/learner/lesson-history?learner_id=${encodeURIComponent(lid)}&limit=200`)
          .then(r => r.ok ? r.json() : null).catch(() => null),
      ])
      if (signal?.aborted) return
      const { lessons = [] } = availRes || {}
      setAvailableLessons(lessons)
      setAllOwnedLessons(lessons)
      const seen = new Map()
      if (historyRes?.sessions) {
        const completed = historyRes.sessions.filter(s => s.status === 'completed' && s.lesson_id && s.ended_at)
        for (const s of completed) {
          const existing = seen.get(s.lesson_id)
          if (!existing || new Date(s.ended_at) > new Date(existing.ended_at)) seen.set(s.lesson_id, s)
        }
        setRecentSessions([...seen.values()].sort((a, b) => new Date(b.ended_at) - new Date(a.ended_at)))
      }
      const approvedKeySet = new Set(lessons.map(l => l.lessonKey || l.lesson_id || ''))
      const historyMissing = [...seen.keys()].filter(k => !approvedKeySet.has(k))
      if (historyMissing.length) {
        fetch('/api/lessons/meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys: historyMissing, learner_id: lid }),
        }).then(r => r.ok ? r.json() : null).then(res => {
          if (res?.lessons?.length) {
            const map = {}
            for (const l of res.lessons) map[l.lessonKey] = l
            setHistoryLessons(map)
          }
        }).catch(() => {})
      }

      // Check for a mid-session lesson key first — set when a session starts and
      // survives page refresh so users return to resume/restart instead of /learn.
      const activeKey = (() => { try { return sessionStorage.getItem('webb_active_lesson_key') } catch { return null } })()
      if (activeKey) {
        const match = lessons.find(l => (l.lessonKey || l.lesson_id || l.id || `${l.subject || 'general'}/${l.file || ''}`) === activeKey)
        if (match) {
          selectLesson(match)
          return
        }
        // Lesson not in available list — restore directly from snapshot (has selectedLesson stored)
        const snapData = (() => { try { return JSON.parse(localStorage.getItem(`webb_session_${activeKey}`) || 'null') } catch { return null } })()
        if (snapData?.chatMessages?.length && snapData.selectedLesson) {
          selectLesson(snapData.selectedLesson)
          return
        }
        // Snapshot gone — clear stale key and fall through to redirect
        try { sessionStorage.removeItem('webb_active_lesson_key') } catch {}
      }

      // Check for a pending lesson key from the server-assigned learner launch.
      const pendingKey = (() => { try { return sessionStorage.getItem('webb_pending_lesson_key') } catch { return null } })()
      if (pendingKey) {
        const match = lessons.find(l => (l.lessonKey || `${l.subject || 'general'}/${l.file || ''}`) === pendingKey)
        if (match) {
          try { sessionStorage.removeItem('webb_pending_lesson_key') } catch {}
          selectLesson(match)
          return
        }
        try { sessionStorage.removeItem('webb_pending_lesson_key') } catch {}
      }
    } catch (e) {
      if (!signal?.aborted) setPageError(e?.message || 'Could not load lessons.')
    } finally {
      if (!signal?.aborted) setListLoading(false)
    }
  }

  // One observer handles both the initial media list and approval changes.
  // It never reads before lesson startup, exposes no database rows directly,
  // and keeps the old cadence whenever material is approved or pending.
  const mediaSyncRef = useRef(null)
  const mediaObserverRef = useRef(null)
  const mediaLearnerId = routeLearnerId || learnerId
  const mediaRun = runGenerationRef.current
  const mediaOverlayPriority = Boolean(videoSearchOpen || workVideoMenuOpen || activePlayBreak)
  mediaSyncRef.current = {
    rows: mediaRows, overlay: mediaOverlay, videoId: videoResource?.videoId,
    articleId: articleResource?.sourceId, choosingMedia: mediaOverlayPriority,
  }

  useEffect(() => {
    if (!mediaLearnerId || !currentWebbLessonKey || phase !== PHASE.CHATTING) return undefined
    let hasList = false
    let latestRows = []
    let articleJob = null
    let alive = true
    const isCurrent = (signal) => alive && !signal?.aborted && runGenerationRef.current === mediaRun
    const priority = () => {
      const state = mediaSyncRef.current
      poll.setFast(!hasList || needsFastWebbMediaChecks(latestRows, state)
        || needsFastWebbMediaChecks(state?.rows))
    }
    const articleApproved = (id) => Boolean(id && latestRows.some(row => row.status === 'approved' && row.resource?.kind === 'article' && row.resource.id === id))
    const currentVideoApproved = (id) => latestRows.some(row =>
      row.status === 'approved' && row.work_allowed === true &&
      row.resource?.kind === 'video' && row.resource.id === id)
    const stopArticle = () => {
      if (!articleJob) return
      articleJob.controller.abort()
      articleJob = null
    }
    const getArticle = (id) => {
      if (articleJob?.id === id) return
      stopArticle()
      const job = { id, controller: new AbortController() }
      articleJob = job
      setArticleLoading(true)
      // Retrieving article HTML must not block the next permission check.
      void webbMediaRequest({
        action: 'article', learnerId: mediaLearnerId, lessonKey: currentWebbLessonKey, id,
      }, { signal: job.controller.signal }).then(result => {
        if (!isCurrent(job.controller.signal) || articleJob !== job || !articleApproved(id) || !result.article?.html) return
        setArticleResource(previous => articleApproved(previous?.sourceId) ? previous : result.article)
        setArticleKey(previous => previous + 1)
      }).catch(cause => {
        if (isCurrent(job.controller.signal) && articleApproved(id)) setMediaApprovalError(cause.message || 'Approved article could not be loaded.')
      }).finally(() => {
        if (articleJob !== job) return
        articleJob = null
        if (isCurrent(job.controller.signal)) setArticleLoading(false)
      })
    }
    const sync = async (signal) => {
      try {
        const rows = await webbMediaList(mediaLearnerId, currentWebbLessonKey, { signal })
        if (!isCurrent(signal)) return
        hasList = true
        latestRows = Array.isArray(rows) ? rows : []
        setMediaRows(previous => JSON.stringify(previous) === JSON.stringify(latestRows) ? previous : latestRows)
        const { videoId, articleId } = mediaSyncRef.current
        if (videoId && !currentVideoApproved(videoId)) {
          setMediaOverlay(current => current === 'video' ? null : current)
          setVideoResource(current => current?.videoId === videoId ? null : current)
        }
        if (articleId && !articleApproved(articleId)) {
          setArticleResource(current => current?.sourceId === articleId ? null : current)
        }
        if (articleJob && !articleApproved(articleJob.id)) {
          stopArticle()
          setArticleLoading(false)
        }
        const firstArticle = approvedWebbMedia(latestRows, 'article')[0]
        if (firstArticle && !articleApproved(articleId)) getArticle(firstArticle.id)
        setMediaApprovalError('')
        priority()
      } catch (cause) {
        if (isCurrent(signal)) setMediaApprovalError(cause.message || 'Media approvals could not be refreshed.')
      }
    }
    const poll = createWebbMediaPoller({ refresh: sync })
    mediaObserverRef.current = { priority }
    setVideoResource(null)
    setArticleResource(null)
    setMediaRows([])
    setVideoLoading(false)
    setArticleLoading(false)
    const recover = () => { if (document.visibilityState !== 'hidden') poll.requestSoon() }
    window.addEventListener('focus', recover)
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', recover)
    poll.start()
    return () => {
      alive = false
      poll.dispose()
      stopArticle()
      mediaObserverRef.current = null
      window.removeEventListener('focus', recover)
      window.removeEventListener('online', recover)
      document.removeEventListener('visibilitychange', recover)
    }
  }, [phase, mediaLearnerId, currentWebbLessonKey, mediaRun])

  useEffect(() => {
    mediaObserverRef.current?.priority()
  }, [mediaRows, mediaOverlay, videoResource?.videoId, articleResource?.sourceId, mediaOverlayPriority])

  // ── Objectives: generate when lesson starts ──────────────────────────
  // Generate objectives from the lesson question bank (fired once per lesson).
  // This is a startup barrier: Webb chat must not open without a usable objective map.
  const generateObjectives = useCallback(async (lesson, { onRetry, shouldContinue } = {}) => {
    const lessonKey = lesson?.lessonKey || lesson?.lesson_id || lesson?.id
    const currentLearnerId = (() => { try { return localStorage.getItem('learner_id') || null } catch { return null } })()
    const id = routeLearnerId || learnerId || currentLearnerId
    const pendingObjectives = getWebbCompletionForLearner(id)?.[lessonKey]?.masterySummary?.masteryPending || []
    const storage = (() => { try { return window.localStorage } catch { return null } })()
    const prepared = await prepareWebbStartupObjectives({
      lesson, learnerId: id, pendingObjectives, fetchImpl: fetch, storage, onRetry, shouldContinue,
    })
    const result = prepared.objectives
    result.clues = prepared.clues
    result.blueprint = prepared.blueprint
    return result
  }, [learnerId, routeLearnerId])

  const generateCluesForObjectives = useCallback(async (objectiveList, lesson) => {
    const fallback = (objectiveList || []).map((_, index) => `Goal ${index + 1}`)
    try {
      const res = await fetch('/api/webb-objectives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clues', lesson, objectives: objectiveList }),
      })
      if (!res.ok) return fallback
      const data = await res.json()
      return Array.isArray(data.clues) && data.clues.length === fallback.length ? data.clues : fallback
    } catch {
      return fallback
    }
  }, [])

  async function validateLegacyWritingNotes(objectiveList, state, blueprint = compositionBlueprint, plan = compositionPlan, accepted = acceptedSentences) {
    const acceptedObjectiveIndices = new Set()
    if (Array.isArray(plan?.slots)) {
      plan.slots.forEach((slot, slotIndex) => {
        if (slot?.role !== 'body' || accepted?.[slotIndex]?.provenance !== 'learner-message') return
        for (const objectiveIndex of slot.sourceObjectiveIndices || []) acceptedObjectiveIndices.add(objectiveIndex)
      })
    }

    const notesToValidate = {}
    ;(objectiveList || []).forEach((_, objectiveIndex) => {
      const note = state?.learnerNotes?.[objectiveIndex]
      if (!note || note.noteReady === true || acceptedObjectiveIndices.has(objectiveIndex)) return
      notesToValidate[objectiveIndex] = note
    })
    if (!Object.keys(notesToValidate).length) return state

    const res = await fetch('/api/webb-objectives', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'validate-notes',
        objectives: objectiveList,
        learnerNotes: notesToValidate,
        blueprint,
      }),
    })
    if (!res.ok) throw new Error('Mrs. Webb could not verify the saved writing notes yet.')
    const data = await res.json()
    return applyWebbNoteReadiness(state, data)
  }

  async function prepareCompositionPlan() {
    const res = await fetch('/api/webb-objectives', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'plan-writing',
        lesson: selectedLesson,
        objectives,
        learnerNotes: learnerNotesRef.current,
        blueprint: compositionBlueprint,
      }),
    })
    if (!res.ok) throw new Error('Mrs. Webb could not prepare the writing plan yet.')
    const data = await res.json()
    if (!data?.compositionPlan?.slots?.length) throw new Error('Mrs. Webb could not prepare the writing plan yet.')
    return data.compositionPlan
  }

  function webbObjectiveItem(index) {
    return makeWebbObjectiveItem(objectives[index], index, canonicalSessionRef.current?.id)
  }

  async function loadPriorObjectiveExposure(objectiveList, lesson) {
    const run = runGenerationRef.current
    const client = masteryEvidenceClientRef.current
    if (!client || !objectiveList?.length) {
      priorObjectiveExposureRef.current = {}
      return
    }
    try {
      const lessonKey = lesson?.lessonKey || lesson?.lesson_id || lesson?.id || ''
      const identities = await Promise.all(objectiveList.map((objective, index) => buildItemIdentity({
        lessonKey,
        lessonId: lesson?.lesson_id || lesson?.id || '',
        lessonData: lesson,
        item: makeWebbObjectiveItem(objective, index, canonicalSessionRef.current?.id),
      })))
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      const prior = await client.checkPriorExposure({ learnerId: routeLearnerId || learnerId, itemIdentities: identities })
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      if (!prior.ok) {
        priorObjectiveExposureRef.current = Object.fromEntries(objectiveList.map((_, index) => [index, true]))
        return
      }
      const exposed = new Set(prior.exposedKeys || [])
      priorObjectiveExposureRef.current = Object.fromEntries(identities.map((identity, index) => [
        index,
        identityKeys(identity).some(key => exposed.has(key)),
      ]))
    } catch {
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      // Unknown prior exposure must not be upgraded into clean independence.
      priorObjectiveExposureRef.current = Object.fromEntries(objectiveList.map((_, index) => [index, true]))
    }
  }

  function recordWebbClassification(index, classification, objectiveList = objectives) {
    const client = masteryEvidenceClientRef.current
    const attempt = classification?.latestAttempt
    const tracked = canonicalSessionRef.current
    if (!client || !attempt || !tracked?.id) return
    const identityItem = makeWebbObjectiveItem(objectiveList[index], index, tracked.id)
    const attemptNumber = classification.attempts?.length || 1
    const itemExposureId = `webb:${tracked.id}:${index}:${attemptNumber}`
    void (async () => {
      await client.recordItemPresented({
        phase: 'discussion', itemPurpose: 'webb_objective', itemExposureId,
        identityItem, assessmentRole: ASSESSMENT_ROLES.CONVERSATIONAL_OPPORTUNITY,
        evidencePurpose: 'independent_mastery', questionIndex: index,
        item: { objective: objectiveList[index], interaction_model: 'webb_conversation' },
      })
      await client.recordLearnerResponse({
        phase: 'discussion', itemPurpose: 'webb_objective', itemExposureId,
        identityItem, assessmentRole: ASSESSMENT_ROLES.CONVERSATIONAL_OPPORTUNITY,
        evidencePurpose: 'independent_mastery', attemptNumber,
        isFirstResponse: attempt.isFirstResponse, response: attempt.text, questionIndex: index,
      })
      await client.recordAnswerEvaluated({
        phase: 'discussion', itemPurpose: 'webb_objective', itemExposureId,
        identityItem, assessmentRole: ASSESSMENT_ROLES.CONVERSATIONAL_OPPORTUNITY,
        evidencePurpose: 'independent_mastery', attemptNumber,
        isFirstResponse: attempt.isFirstResponse, isCorrect: attempt.accuracy === 'correct',
        evaluationMode: 'webb_semantic_evaluator', response: attempt.text, questionIndex: index,
      })
      await client.recordMasteryCheckResult({
        phase: 'discussion', itemPurpose: 'webb_objective', itemExposureId,
        identityItem, assessmentRole: ASSESSMENT_ROLES.CONVERSATIONAL_OPPORTUNITY,
        attemptNumber, isFirstResponse: attempt.isFirstResponse,
        isCorrect: attempt.accuracy === 'correct', masteryCheckRole: MASTERY_CHECK_ROLES.INITIAL,
        independenceStatus: attempt.independenceStatus,
        independenceReason: attempt.independenceReason,
        masteryOutcome: attempt.masteryOutcome,
        response: attempt.text, questionIndex: index,
        qualification: {
          interaction_model: 'webb_conversation',
          webb_classification: {
            coverage: classification.coverage,
            comprehension: classification.comprehension,
            mastery: classification.mastery,
            retention: 'not_measured',
            reproduction: attempt.reproduction || null,
            assistance_before_response: attempt.assistanceBeforeResponse || [],
          },
        },
      })
    })()
  }

  function markObjectiveAssistance(index, type, sourceMessageIndex = null) {
    if (!Number.isInteger(index) || index < 0 || !objectives[index]) return
    const assistance = {
      type,
      sourceMessageIndex,
      occurredAt: new Date().toISOString(),
    }
    const current = learningStateRef.current
    commitLearningState({ ...current, objectiveEvidence: {
      ...current.objectiveEvidence,
      [index]: addWebbAssistance(current.objectiveEvidence[index] || { objectiveIndex: index, objective: objectives[index] }, assistance),
    } })
    const client = masteryEvidenceClientRef.current
    const tracked = canonicalSessionRef.current
    if (client && tracked?.id) {
      void client.recordAskUsed({
        phase: 'discussion', itemPurpose: 'webb_objective',
        itemExposureId: `webb:${tracked.id}:${index}:assistance`,
        identityItem: webbObjectiveItem(index),
        assessmentRole: ASSESSMENT_ROLES.CONVERSATIONAL_OPPORTUNITY,
        evidencePurpose: 'independent_mastery',
        askMode: type,
        answerRevealed: [WEBB_ASSISTANCE_TYPES.ANSWER_REVEALED, WEBB_ASSISTANCE_TYPES.DIRECT_TEACHING, WEBB_ASSISTANCE_TYPES.CORRECTION].includes(type),
      })
    }
  }

  function queueNewNotes(prior, next, objectiveList = objectives) {
    for (const [index, note] of Object.entries(next.learnerNotes || {})) {
      if (!isWritingReadyNote(prior.learnerNotes?.[index]) && isWritingReadyNote(note)) {
        pendingNoteAnnouncementsRef.current.push({ idx: Number(index), text: note.text, objective: objectiveList?.[Number(index)] || '' })
      }
    }
  }

  function saveLearningSnapshot(extra = {}) {
    if (webbExecutionFencedRef.current) return false
    const merged = { ...snapshotRef.current, ...extra, ...learningStateRef.current }
    const pendingWritingReview = Object.prototype.hasOwnProperty.call(extra, 'pendingWritingReview')
      ? extra.pendingWritingReview : pendingWritingReviewRef.current
    const requestedStage = Object.values(WEBB_SESSION_STAGES).includes(extra.webbStage)
      ? extra.webbStage : webbStageRef.current
    webbStageRef.current = requestedStage
    const snapshot = {
      ...merged,
      objectiveTargetIndex: objectiveTargetRef.current,
      webbStage: requestedStage,
      pendingWritingReview,
      snapshotVersion: WEBB_SNAPSHOT_VERSION,
      refreshOwner: canonicalSessionRef.current ? {
        learnerId: canonicalSessionRef.current.learnerId,
        lessonKey: canonicalSessionRef.current.lessonKey,
        occurrenceId: canonicalSessionRef.current.occurrenceId,
      } : null,
    }
    const key = snapKey(snapshot.selectedLesson)
    if (!key) return false
    try {
      const serialized = JSON.stringify(snapshot)
      localStorage.setItem(key, serialized)
      if (localStorage.getItem(key) !== serialized) throw new Error('Snapshot readback mismatch')
      setStorageError('')
      // Announce only after the original learner text is actually persisted.
      const notes = pendingNoteAnnouncementsRef.current.splice(0).filter(note => {
        const identity = note.idx + ':' + note.text
        if (announcedNotesRef.current.has(identity)) return false
        announcedNotesRef.current.add(identity)
        return true
      })
      if (notes.length) {
        setNewlySavedNote({ ...notes[0], notes })
        addMsg("Let's save that to our notes.")
      }
      return true
    } catch {
      setStorageError('Your answer counted, but this browser could not save your work. Keep this page open and retry saving before refreshing.')
      return false
    }
  }

  async function persistCompositionArtifact({ plan = compositionPlan, accepted = acceptedSentences, status = 'draft' } = {}) {
    if (!plan?.slots?.length) return false
    const tracked = canonicalSessionRef.current
    const currentLearnerId = routeLearnerId || learnerId
    const lessonKey = selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id
    const occurrenceId = tracked?.occurrenceId || routeOccurrenceId
    if (!tracked?.id || !currentLearnerId || currentLearnerId === 'demo' || !lessonKey || !occurrenceId) return false
    const browserSessionId = getProtectedBrowserSessionId()
    const savedLearnerNotes = { ...learnerNotesRef.current }
    try {
      const save = () => saveWebbComposition({
        learnerId: currentLearnerId,
        lessonKey,
        occurrenceId,
        executionSessionId: tracked.id,
        browserSessionId,
        status,
        objectives,
        learnerNotes: savedLearnerNotes,
        compositionPlan: plan,
        acceptedSentences: accepted,
      })
      // Preserve write order: a slow draft must never overwrite a later final.
      const pending = compositionSaveQueueRef.current.then(save, save)
      compositionSaveQueueRef.current = pending.catch(() => {})
      await pending
      setCompositionSaveError('')
      return true
    } catch (error) {
      console.warn('[Webb composition] Server persistence failed:', error?.message || error)
      setCompositionSaveError('Your writing is still saved on this device, but Mrs. Webb could not update the server copy yet.')
      return false
    }
  }

  // Foreground and media checks share this queue and exactly the same result reducer.
  async function checkObjectivesAfterTurn(updatedMessages, currentObjectives = objectives, _currentCovered, { recoverNotes = false, targetObjectiveIndex = null } = {}) {
    const run = runGenerationRef.current
    return objectiveQueueRef.current.run(async (isCurrent) => {
      const active = () => isCurrent() && run === runGenerationRef.current && !webbExecutionFencedRef.current
      if (!active()) return null
      if (!currentObjectives.length) throw new Error('Learning goals are not ready yet.')
      const current = learningStateRef.current
      const prepared = prepareWebbWritingReferences(currentObjectives, current, updatedMessages)
      if (recoverNotes && webbObjectiveProgress(currentObjectives, prepared).writingReady) {
        if (prepared !== current) {
          commitLearningState(prepared)
          queueNewNotes(current, prepared, currentObjectives)
          const latestHistory = snapshotRef.current.chatMessages || []
          const isPrefix = updatedMessages.every((message, index) => latestHistory[index]?.role === message.role
            && latestHistory[index]?.content === message.content
            && (!message.id || latestHistory[index]?.id === message.id))
          saveLearningSnapshot({ objectives: currentObjectives, selectedLesson, chatMessages: isPrefix ? latestHistory : updatedMessages })
        }
        return { data: { evaluationStatus: {} }, progress: webbObjectiveProgress(currentObjectives, prepared) }
      }
      const data = await postSavedJudgment({
        url: '/api/webb-objectives', stillCurrent: active,
        isValid: (value) => value?.evaluationStatus && typeof value.evaluationStatus === 'object' && value?.objectiveEvidence && typeof value.objectiveEvidence === 'object',
        body: {
          action: 'check', objectives: currentObjectives,
          coveredIndices: current.coveredObj,
          understoodIndices: current.understoodObj,
          objectiveEvidence: current.objectiveEvidence,
          priorPromptExposure: priorObjectiveExposureRef.current,
          targetObjectiveIndex: Number.isInteger(targetObjectiveIndex) ? targetObjectiveIndex : null,
          conversation: updatedMessages, lesson: selectedLesson, quick: !recoverNotes, recoverNotes,
          blueprint: compositionBlueprint,
        },
      })
      if (!active()) return null
      const before = learningStateRef.current
      const merged = mergeWebbObjectiveResult(currentObjectives, before, data, updatedMessages)
      const next = prepareWebbWritingReferences(currentObjectives, merged, updatedMessages)
      commitLearningState(next)
      queueNewNotes(before, next, currentObjectives)
      // Publish a note only with the exact conversation that contains its source.
      // An older queued media check must not trim a newer conversation snapshot.
      const latestHistory = snapshotRef.current.chatMessages || []
      const isPrefix = updatedMessages.every((message, index) => latestHistory[index]?.role === message.role
        && latestHistory[index]?.content === message.content
        && (!message.id || latestHistory[index]?.id === message.id))
      const historyForSave = isPrefix ? latestHistory : updatedMessages
      saveLearningSnapshot({ objectives: currentObjectives, selectedLesson, chatMessages: historyForSave })
      for (const [rawIndex, classification] of Object.entries(next.objectiveEvidence)) {
        const index = Number(rawIndex)
        if ((classification.attempts?.length || 0) > (before.objectiveEvidence[index]?.attempts?.length || 0)) {
          recordWebbClassification(index, classification, currentObjectives)
        }
      }
      return { data, progress: webbObjectiveProgress(currentObjectives, next) }
    })
  }

  // Auto-dismiss the tablet toast after 3.5 s
  useEffect(() => {
    if (!newlySavedNote) return
    const t = setTimeout(() => setNewlySavedNote(null), 3500)
    return () => clearTimeout(t)
  }, [newlySavedNote])

  // ── Select lesson → start AI chat ─────────────────────────────────────
  // forceNew: skip snapshot check (used by handleRestartFromPrompt)
  const selectLesson = useCallback(async (lesson, forceNew = false) => {
    if (!forceNew) {
      // Check for a per-lesson snapshot BEFORE starting the session.
      // A bound snapshot can auto-resume on reload; otherwise offer a choice.
      const key = snapKey(lesson)
      const snap = key ? (() => { try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null } })() : null
      if (snap?.chatMessages?.length) {
        setAutoResumeEligible(matchesWebbRefreshOwner(snap.refreshOwner, {
          learnerId: routeLearnerId || learnerId,
          lessonKey: lesson?.lessonKey || lesson?.lesson_id || lesson?.id,
          occurrenceId: routeOccurrenceId,
        }))
        setSelectedLesson(lesson)
        setOfferResume(true)
        return
      }
    }
    const run = ++runGenerationRef.current
    objectiveQueueRef.current.invalidate()
    pendingNoteAnnouncementsRef.current = []
    announcedNotesRef.current = new Set()
    retryTurnRef.current = null
    setStartupError('')
    openingTelemetryRef.current?.cancel()
    recordedWelcomeRef.current?.cancel()
    const openingProbe = forceNew ? null : beginLessonOpeningTelemetry('webb', { directAt: openingMountTimeRef.current })
    openingTelemetryRef.current = openingProbe
    openingProbe?.setKind('greeting')
    setStartupStatus('Preparing the lesson...')
    setOpeningPreview('')
    setCheckError('')
    setStorageError('')
    setPhase(PHASE.STARTING)
    setSelectedLesson(lesson)
    setTranscript([])
    webbResponseClock.clear()
    setActiveIndex(-1)
    setChatMessages([])
    setFacilitatorNextPending(false)
    setFacilitatorNextError('')
    setVideoResource(null)
    setArticleResource(null)
    setMediaRows([])
    setWorkVideoUsed(false)
    try { localStorage.removeItem(`webb_work_video_used:${routeLearnerId || learnerId || ''}:${lesson?.lessonKey || lesson?.lesson_id || lesson?.id || ''}`) } catch {}
    setMediaApprovalError('')
    setVideoSearchOpen(false)
    setMediaOverlay(null)
    setPageError('')
    setObjectives([])
    setObjectiveClues([])
    setCompositionBlueprint(null)
    objectiveTargetRef.current = null
    commitLearningState(emptyWebbObjectiveState())
    setNewlySavedNote(null)
    pendingWritingReviewRef.current = null
    writingResumeReplayRef.current = false
    webbStageRef.current = WEBB_SESSION_STAGES.RESEARCH
    setWritingMode(false)
    setWritingIndex(0)
    setWritingSubphase(WEBB_WRITING_SUBPHASES.IDLE)
    setWritingDraft('')
    setWritingAttempts({})
    setAcceptedSentences({})
    setCompositionPlan(null)
    setCompositionSaveError('')
    setExpandedObj(null)
    setEssayMode(false)
    setEssay(null)
    responseTurnRef.current = null
    escalationNotificationInFlightRef.current = false
    escalationNotificationLastAttemptRef.current = 0
    setResponseTurn(null)
    setResponseElapsedSeconds(0)
    responseArmSignatureRef.current = null
    lastLearnerActivityRef.current = 0
    playMilestonesRef.current = {}
    setPlayMilestones({})
    activePlayBreakRef.current = null
    setActivePlayBreak(null)
    pendingPlayMilestoneRef.current = null
    setWebbGoldenKeySuspended(false)
    const freshWorkReward = createWorkTimerReward(learnerProfile || {}, 'webb')
    webbWorkRewardRef.current = freshWorkReward
    setWebbWorkReward(freshWorkReward)
    setWebbPlayActivity('')
    setWebbPlayActivityBusy(false)
    webbSessionStartRef.current = new Date().toISOString()

    let startupObjectives
    let startupObjectiveClues
    let startupCompositionBlueprint
    let welcome = null
    const allowedToContinue = () => run === runGenerationRef.current
    const prepareAfterPermission = async () => {
      if (!allowedToContinue()) throw new Error('Opening was cancelled.')
      if (!forceNew) {
        welcome = startTeacherRecordedOpening('webb', {
          openingProbe, canPlay: () => allowedToContinue() && !isMutedRef.current,
        })
        recordedWelcomeRef.current = welcome
      }
      try {
        const prepareObjectives = () => generateObjectives(lesson, {
          shouldContinue: () => run === runGenerationRef.current,
          onRetry: () => {
            if (allowedToContinue()) setStartupStatus('Still preparing the lesson...')
          },
        })
        startupObjectives = await (openingProbe ? openingProbe.span('planningMs', prepareObjectives) : prepareObjectives())
        startupObjectiveClues = startupObjectives.clues || startupObjectives.map((_, index) => 'Goal ' + (index + 1))
        startupCompositionBlueprint = startupObjectives.blueprint || null
      } catch (cause) {
        if (allowedToContinue()) console.error('[webb-startup] lesson preparation failed', cause)
        throw new Error('Mrs. Webb could not prepare this lesson yet. Please retry.')
      }
      if (!allowedToContinue()) throw new Error('Opening was cancelled.')
      setStartupStatus('Opening the lesson...')
    }

    try {
      if (forceNew) await prepareAfterPermission()
      const lessonKey = lesson.lessonKey || lesson.lesson_id || lesson.id
      const tracked = await startProtectedInstructionalSession({
        learnerId: routeLearnerId || learnerId,
        lessonKey,
        occurrenceId: routeOccurrenceId,
        instructionalTeacher: 'webb',
        beforeStart: forceNew ? undefined : prepareAfterPermission,
        stillCurrent: allowedToContinue,
        requestPin: (challenge) => {
          welcome?.cancel()
          return requestFacilitatorPinException(challenge)
        },
      })
      if (run !== runGenerationRef.current) return
      if (forceNew) { try { const key = snapKey(lesson); if (key) localStorage.removeItem(key) } catch {} }
      canonicalSessionRef.current = { id: tracked.id, learnerId: routeLearnerId || learnerId, lessonKey, occurrenceId: tracked.occurrenceId }
      const browserSessionId = getProtectedBrowserSessionId()
      adoptWebbTrackedSession(tracked.id, browserSessionId, {
        learnerId: routeLearnerId || learnerId,
        lessonId: lessonKey,
        occurrenceId: tracked.occurrenceId,
        instructionalTeacher: 'webb',
      })
      webbExecutionFencedRef.current = false
      setWebbOwnershipEndedReason(null)
      startWebbSessionPolling()
      await initializeWebbEvidence(canonicalSessionRef.current, lesson)
      // Never expose learner input until the objective map and prior-exposure state are ready.
      priorObjectiveExposureRef.current = Object.fromEntries(startupObjectives.map((_, index) => [index, true]))
      objectiveTargetRef.current = startupObjectives.length ? 0 : null
      setObjectives(startupObjectives)
      setObjectiveClues(startupObjectiveClues)
      setCompositionBlueprint(startupCompositionBlueprint)
      await loadPriorObjectiveExposure(startupObjectives, lesson)
    } catch (cause) {
      welcome?.cancel()
      if (run !== runGenerationRef.current) return
      setStartupError(cause?.message || 'Could not securely start this lesson. Please retry.')
      return
    }

    if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
    // The recorded line never enters evidence. The first real research prompt does.
    let data = null
    try {
      const requestOpening = async () => {
        const res = await fetch('/api/webb-chat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: [], lesson, remainingObjectives: startupObjectives }),
        })
        return res.json()
      }
      data = await (openingProbe ? openingProbe.span('responseMs', requestOpening) : requestOpening())
    } catch { /* Keep the existing first-turn fallback. */ }
    if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
    const handoff = welcome?.handoff()
    const fallback = 'Let\'s explore ' + (lesson.title || 'this topic') + ' together. What do you already know?'
    const reply = data?.reply ? omitStandaloneTeacherHello(data.reply, handoff?.heardGreeting) :
      (handoff?.heardGreeting ? fallback : 'Hi! I\'m Mrs. Webb. ' + fallback)
    let preparedSpeech = null
    if (handoff?.heardGreeting && !isMutedRef.current) {
      const request = () => requestWebbVoice(reply)
      preparedSpeech = (openingProbe ? openingProbe.span('synthesisMs', request) : request()).catch(() => null)
    }
    // Read the prompt early; teaching speech and learner input still wait.
    if (handoff?.isPlaying() && reply) setOpeningPreview(reply)
    await handoff?.ready
    if (run !== runGenerationRef.current) return
    setOpeningPreview('')
    if (webbExecutionFencedRef.current) return
    const firstMsg = objectivePromptMessage(reply, 0, startupObjectives[0], data?.objectivePrompt)
    setChatMessages([firstMsg])
    addMsg(reply, {}, openingProbe, preparedSpeech)
    setPhase(PHASE.CHATTING)
    setStartupStatus('')
    // Record the active lesson key so a page refresh brings the user back to the
    // resume/restart prompt rather than redirecting to /learn.
    const activeLk = lesson.lessonKey || lesson.lesson_id || lesson.id
    try { if (activeLk) sessionStorage.setItem('webb_active_lesson_key', activeLk) } catch {}

  }, [generateObjectives, learnerId, routeLearnerId, routeOccurrenceId, adoptWebbTrackedSession, startWebbSessionPolling])

  async function submitWritingAttempt(text, { reuseMessage = null } = {}) {
    if (webbExecutionFencedRef.current || !writingMode || writingEvaluating || chatLoading) return
    const run = runGenerationRef.current
    const trimmed = String(text || '').trim()
    if (!trimmed) return

    const slotIndex = writingIndex
    const activePlan = compositionPlan?.slots?.length ? compositionPlan : null
    const slot = activePlan?.slots?.[slotIndex] || {
      id: `legacy-${slotIndex}`,
      role: slotIndex === 0 ? 'topic' : (slotIndex === objectives.length - 1 ? 'conclusion' : 'body'),
      focus: objectives[slotIndex] || '',
      connection: 'legacy objective-position writing',
      sourceObjectiveIndices: Number.isInteger(slotIndex) ? [slotIndex] : [],
    }
    if (!slot) return
    const slotSource = activePlan
      ? compositionSlotSource(slot, objectives, learnerNotesRef.current)
      : (slot.role === 'body'
        ? {
            objectives: objectives[slotIndex] ? [{ objectiveIndex: slotIndex, objective: objectives[slotIndex] }] : [],
            notes: isWritingReadyNote(learnerNotesRef.current[slotIndex]) ? [learnerNotesRef.current[slotIndex]] : [],
          }
        : { objectives: [], notes: [] })
    const sourceObjectiveIndex = slot.sourceObjectiveIndices?.length === 1 ? slot.sourceObjectiveIndices[0] : null
    const sourceObjective = sourceObjectiveIndex !== null ? (objectives[sourceObjectiveIndex] || '') : ''
    if (slot.role === 'body' && slot.sourceObjectiveIndices?.length && !slotSource.notes.length) return
    webbResponseClock.reset()
    finishWebbResponseTurn(trimmed, 'writing-submitted')
    const totalSentences = activePlan?.slots?.length || objectives.length
    const priorSentences = Array.from({ length: slotIndex }, (_, index) => acceptedSentences?.[index]?.text)
      .map(value => String(value || '').trim()).filter(Boolean)

    const savedReview = pendingWritingReviewRef.current
    const retryMessage = reuseMessage || (savedReview?.objectiveIndex === slotIndex && savedReview.text === trimmed ? savedReview.message : null)
    const savedMessage = retryMessage?.role === 'user' && String(retryMessage.content || '').trim() === trimmed
      ? [...chatMessages].reverse().find(message => message.role === 'user'
        && (retryMessage.id ? message.id === retryMessage.id : message === chatMessages.at(-1))
        && String(message.content || '').trim() === trimmed)
      : null
    const reusingSavedMessage = !!savedMessage
    const userMsg = reusingSavedMessage ? savedMessage : {
      role: 'user', content: trimmed,
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `webb-${Date.now()}`,
      createdAt: new Date().toISOString(), kind: 'writing-attempt',
    }
    const nextHistory = reusingSavedMessage ? chatMessages : [...chatMessages, userMsg]
    if (!reusingSavedMessage) addStudentLine(trimmed)
    if (!reusingSavedMessage) setChatMessages(nextHistory)

    const pendingWritingReview = { objectiveIndex: slotIndex, slotIndex, text: trimmed, message: userMsg }
    pendingWritingReviewRef.current = pendingWritingReview
    saveLearningSnapshot({
      webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: slotIndex,
      writingSubphase, writingDraft: trimmed, chatMessages: nextHistory, pendingWritingReview, compositionPlan: activePlan,
    })
    setWritingEvaluating(true)
    setChatLoading(true)

    try {
      const evaluation = await postSavedJudgment({
        url: '/api/webb-objectives', stillCurrent: () => run === runGenerationRef.current && !webbExecutionFencedRef.current,
        isValid: (value) => ['correct', 'partial', 'incorrect'].includes(value?.accuracy) && ['sentenceOk', 'slotFit', 'addsNewInformation', 'paragraphFit'].every(key => typeof value[key] === 'boolean'),
        body: {
          action: 'check-writing', slot,
          controllingIdea: activePlan?.controllingIdea || sourceObjective || objectives[slotIndex] || '',
          sourceObjectives: slotSource.objectives,
          sourceNotes: slotSource.notes,
          text: trimmed, lesson: selectedLesson, priorSentences,
          objective: sourceObjective || objectives[slotIndex] || '', note: slotSource.notes.map(note => note.text).join(' '),
          objectiveIndex: sourceObjectiveIndex ?? slotIndex, totalObjectives: totalSentences,
        },
      })
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      const attempt = createWritingAttempt({
        objectiveIndex: sourceObjectiveIndex,
        slotIndex, slotId: slot.id, slotRole: slot.role,
        text: trimmed, message: userMsg,
        accuracy: evaluation.accuracy, sentenceOk: evaluation.sentenceOk,
        positionFit: evaluation.positionFit, slotFit: evaluation.slotFit,
        addsNewInformation: evaluation.addsNewInformation, paragraphFit: evaluation.paragraphFit,
      })
      const priorAttempts = Array.isArray(writingAttempts?.[slotIndex]) ? writingAttempts[slotIndex] : []
      const alreadyRecorded = priorAttempts.some(existing =>
        (attempt.sourceMessageId && existing?.sourceMessageId === attempt.sourceMessageId)
        || (!attempt.sourceMessageId && String(existing?.text || '').trim() === trimmed)
      )
      const nextAttemptsForSlot = alreadyRecorded ? priorAttempts : [...priorAttempts, attempt]
      const nextWritingAttempts = { ...writingAttempts, [slotIndex]: nextAttemptsForSlot }
      setWritingAttempts(nextWritingAttempts)
      setWritingDraft('')
      pendingWritingReviewRef.current = null

      if (attempt.accepted) {
        const nextAccepted = { ...acceptedSentences, [slotIndex]: attempt }
        const hasNextSentence = activePlan ? nextCompositionSlotIndex(activePlan, nextAccepted) !== -1 : nextWritingObjectiveIndex(objectives, nextAccepted) !== -1
        const writingMidpointThreshold = midpointThreshold(totalSentences)
        const acceptedCount = Array.from({ length: totalSentences }, (_, index) => index)
          .filter(index => nextAccepted?.[index]?.provenance === 'learner-message').length
        const writingMidpointPlayDue = hasNextSentence
          && !!writingMidpointThreshold
          && webbPacingSettings.playTimesEnabled
          && webbPacingSettings.writingMidpointEnabled
          && !playMilestonesRef.current?.['writing-midpoint']
          && acceptedCount >= writingMidpointThreshold
        const reply = writingMidpointPlayDue
          ? "That sentence is ready. It's here in your paragraph. Copy it down, then choose Start Play Time when you're ready."
          : hasNextSentence
            ? "That sentence is ready. It's here in your paragraph. Copy it down, then choose Next sentence when you're ready."
            : "That sentence is ready. It's here in your paragraph. Copy it down, then choose Finish essay when you're ready."
        const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
        const finalHistory = [...nextHistory, assistantMsg]
        setAcceptedSentences(nextAccepted)
        setWritingSubphase(WEBB_WRITING_SUBPHASES.COMMITTED)
        setChatMessages(finalHistory)
        saveLearningSnapshot({
          webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: slotIndex,
          writingSubphase: WEBB_WRITING_SUBPHASES.COMMITTED, writingDraft: '', writingAttempts: nextWritingAttempts,
          acceptedSentences: nextAccepted, compositionPlan: activePlan, chatMessages: finalHistory,
          pendingWritingReview: null, essayMode: false,
        })
        if (activePlan) void persistCompositionArtifact({ plan: activePlan, accepted: nextAccepted, status: 'draft' })
        addMsg(reply)
      } else {
        setWritingSubphase(WEBB_WRITING_SUBPHASES.REVIEW)
        saveLearningSnapshot({
          webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: slotIndex,
          writingSubphase: WEBB_WRITING_SUBPHASES.REVIEW, writingDraft: '', writingAttempts: nextWritingAttempts,
          compositionPlan: activePlan, chatMessages: nextHistory, pendingWritingReview: null, essayMode: false,
        })
        const writingContext = { slot, role: slot.role, objectiveIndex: slotIndex, totalObjectives: totalSentences, priorSentences, controllingIdea: activePlan?.controllingIdea || '', sourceNotes: slotSource.notes }
        let reply = sanitizeWritingGuidance('', evaluation, writingContext)
        try {
          const guidanceRes = await fetch('/api/webb-chat', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: nextHistory, lesson: selectedLesson, writingMode: true,
              writingObjective: slot.focus || '', writingObjectiveIndex: slotIndex,
              writingTotalObjectives: totalSentences, writingPriorSentences: priorSentences,
              writingNote: slotSource.notes.map(note => note.text).join(' '),
              writingSlot: slot, writingControllingIdea: activePlan?.controllingIdea || '', writingSourceNotes: slotSource.notes,
              writingEvaluation: {
                accuracy: evaluation.accuracy, sentenceOk: evaluation.sentenceOk, positionFit: evaluation.positionFit,
                slotFit: evaluation.slotFit, addsNewInformation: evaluation.addsNewInformation, paragraphFit: evaluation.paragraphFit,
              },
            }),
          })
          if (guidanceRes.ok) {
            const guidance = await guidanceRes.json()
            reply = sanitizeWritingGuidance(guidance.reply, evaluation, writingContext)
          }
        } catch { /* safe retry copy remains */ }
        if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
        const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
        const finalHistory = [...nextHistory, assistantMsg]
        setChatMessages(finalHistory)
        saveLearningSnapshot({
          webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: slotIndex,
          writingSubphase: WEBB_WRITING_SUBPHASES.REVIEW, writingDraft: '', writingAttempts: nextWritingAttempts,
          compositionPlan: activePlan, chatMessages: finalHistory, pendingWritingReview: null, essayMode: false,
        })
        addMsg(reply)
      }
    } catch {
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      const failedReview = { ...pendingWritingReview, retryRequired: true }
      pendingWritingReviewRef.current = failedReview
      const reply = 'Your sentence is saved. I had a problem checking it. You do not need to change it; you can try the check again.'
      const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
      const finalHistory = [...nextHistory, assistantMsg]
      setWritingDraft(trimmed)
      setChatMessages(finalHistory)
      saveLearningSnapshot({
        webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: slotIndex,
        writingSubphase, writingDraft: trimmed, compositionPlan: activePlan, chatMessages: finalHistory, pendingWritingReview: failedReview, essayMode: false,
      })
      addMsg(reply)
    } finally {
      if (run === runGenerationRef.current && !webbExecutionFencedRef.current) {
        setWritingEvaluating(false)
        setChatLoading(false)
      }
    }
  }

  async function completeResearchTurn(nextHistory, currentObjectives = objectives, { recoverNotes = false } = {}) {
    const run = runGenerationRef.current
    const active = () => run === runGenerationRef.current && !webbExecutionFencedRef.current
    setChatLoading(true)
    setCheckError('')
    retryTurnRef.current = nextHistory
    saveLearningSnapshot({ chatMessages: nextHistory, objectives: currentObjectives })
    try {
      const priorProgress = webbObjectiveProgress(currentObjectives, learningStateRef.current)
      const shouldRecoverNotes = shouldRecoverWebbNotes(priorProgress, recoverNotes)
      const configuredTarget = objectiveTargetRef.current
      const targetObjectiveIndex = !shouldRecoverNotes && Number.isInteger(configuredTarget) && priorProgress.remainingIndices.includes(configuredTarget)
        ? configuredTarget
        : (!shouldRecoverNotes ? (priorProgress.remainingIndices[0] ?? null) : null)
      const evidenceHistory = nextHistory.filter(message => message?.kind !== 'product_help')
      const previousCheck = cachedResearchGradeRef.current
      const checked = previousCheck?.run === run && previousCheck.history === nextHistory
        ? previousCheck.checked
        : await checkObjectivesAfterTurn(evidenceHistory, currentObjectives, null, {
        recoverNotes: shouldRecoverNotes,
        targetObjectiveIndex,
      })
      if (!checked || !active()) return
      cachedResearchGradeRef.current = { run, history: nextHistory, checked }
      const { progress, data: checkData } = checked
      const missingNoteIndex = progress.missingNoteIndices[0] ?? null
      const researchMidpointThreshold = midpointThreshold(currentObjectives.length)
      const researchMidpointPlayDue = !progress.allObjectivesMet
        && !!researchMidpointThreshold
        && webbPacingSettings.playTimesEnabled
        && webbPacingSettings.researchMidpointEnabled
        && !playMilestonesRef.current?.['research-midpoint']
        && progress.understoodCount >= researchMidpointThreshold
      const transitionPlayDue = progress.allObjectivesMet
        && webbPacingSettings.playTimesEnabled
        && webbPacingSettings.transitionEnabled
        && !playMilestonesRef.current?.['research-to-writing']
      const collapseResearchMidpointIntoTransition = transitionPlayDue
        && !!researchMidpointThreshold
        && webbPacingSettings.researchMidpointEnabled
        && !playMilestonesRef.current?.['research-midpoint']
        && progress.understoodCount >= researchMidpointThreshold
      const firstRemainingIndex = progress.remainingIndices[0]
      const activePromptIndex = firstRemainingIndex ?? missingNoteIndex
      objectiveTargetRef.current = activePromptIndex ?? null
      const evaluatedTargetIndex = Number.isInteger(targetObjectiveIndex)
        ? targetObjectiveIndex
        : (Object.keys(checkData.evaluationStatus || {}).map(Number).find(Number.isInteger) ?? firstRemainingIndex)
      const status = checkData.evaluationStatus?.[evaluatedTargetIndex]
      const masteryStatus = ['partial', 'incorrect', 'reproduced', 'no_answer', 'information_request', 'feedback', 'acknowledgement'].includes(status) ? status : null
      const lastUser = [...nextHistory].reverse().find(message => message.role === 'user')
      const answerRequested = detectsAnswerRequest(lastUser?.content || '')
      const data = await postSavedJudgment({
        url: '/api/webb-chat', stillCurrent: active,
        isValid: value => typeof value?.reply === 'string' && Boolean(value.reply.trim()),
        body: {
          messages: nextHistory, lesson: selectedLesson,
          media: { video: videoResource || null, article: articleResource ? { title: articleResource.title, source: articleResource.source } : null },
          remainingObjectives: progress.remainingObjectives,
          completedObjectives: progress.completedObjectives,
          allObjectivesMet: progress.allObjectivesMet,
          writingReady: progress.writingReady,
          noteCaptureIndex: missingNoteIndex,
          noteCaptureObjective: Number.isInteger(missingNoteIndex) ? currentObjectives[missingNoteIndex] : '',
          noteCaptureBodyUnit: Number.isInteger(missingNoteIndex) ? (compositionBlueprint?.bodyUnits?.[missingNoteIndex] || null) : null,
          deferTransitionForPlay: transitionPlayDue,
          deferQuestionForPlay: researchMidpointPlayDue,
          masteryStatus,
        },
      })
      if (!active()) return
      const assistantMsg = objectivePromptMessage(data.reply, activePromptIndex, Number.isInteger(activePromptIndex) ? currentObjectives[activePromptIndex] : '', data.objectivePrompt, {
        id: crypto.randomUUID(), createdAt: new Date().toISOString(),
      })
      const finalHistory = [...nextHistory, assistantMsg]
      setChatMessages(finalHistory)
      addMsg(data.reply)
      if (transitionPlayDue) {
        queueWebbPlayBreak('research-to-writing', collapseResearchMidpointIntoTransition ? ['research-midpoint'] : [])
      } else if (researchMidpointPlayDue) {
        queueWebbPlayBreak('research-midpoint')
      }
      const assistanceType = answerRequested
        ? WEBB_ASSISTANCE_TYPES.ANSWER_REVEALED
        : ['no_answer', 'information_request', 'feedback'].includes(masteryStatus)
          ? WEBB_ASSISTANCE_TYPES.DIRECT_TEACHING
          : ['partial', 'incorrect', 'reproduced'].includes(masteryStatus)
            ? WEBB_ASSISTANCE_TYPES.CORRECTION
            : null
      if (Number.isInteger(evaluatedTargetIndex) && assistanceType) {
        markObjectiveAssistance(evaluatedTargetIndex, assistanceType, finalHistory.length - 1)
      }
      retryTurnRef.current = null
      cachedResearchGradeRef.current = null
    } catch {
      if (active()) setCheckError(SAVED_ANSWER_RETRY_MESSAGE)
    } finally {
      if (active()) setChatLoading(false)
    }
  }

  function retryResearchTurn() {
    if (!chatLoading && retryTurnRef.current) void completeResearchTurn(retryTurnRef.current)
  }

  // Normal research/chat dispatcher. Writing Studio submissions bypass every UI-intent intercept.
  async function sendMessage(text) {
    if (webbExecutionFencedRef.current || phase !== PHASE.CHATTING || !objectives.length || checkError || writingMode || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH) return
    if (!text.trim() || chatLoading || facilitatorNextPending) return
    finishWebbResponseTurn(text, 'research-submitted')
    const replay = featureHelpReplayRef.current?.message === text ? featureHelpReplayRef.current : null
    if (replay) featureHelpReplayRef.current = null
    if (pendingFeatureHelp?.message && pendingFeatureHelp.message !== text) setPendingFeatureHelp(null)
    if (!replay?.studentLineAdded) addStudentLine(text)

    // ── Video trouble intercept ───────────────────────────────────────────
    // Catches "black screen", "video not working", etc. and gives a canned
    // explanation about YouTube being blocked by Screen Time / parental controls.
    if (detectVideoTrouble(text)) {
      addMsg(VIDEO_TROUBLE_MSG)
      return
    }



    // ── UI FAQ intercept ──────────────────────────────────────────────────
    // Existing seek behavior gets first chance when a resource is already open.
    if (detectSeekIntent(text) && mediaOverlay === 'video') {
      if (!videoMoments.length) {
        // Moments not loaded yet — suggest Key Part
        addMsg("I'd love to show you a specific part! First, tap the \"Key part\" button above the video so I can learn the chapters — then just tell me which part you want!")
        return
      }
      // Match the request against loaded moment titles using GPT
      setChatLoading(true)
      try {
        const momentList = videoMoments.map((m, i) => `${i}: [${formatVideoTime(m.startSeconds)}] ${m.title}`).join('\n')
        const res = await fetch('/api/webb-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [...chatMessages, { role: 'user', content: text }],
            lesson:   selectedLesson,
            seekRequest: { momentList },
          }),
        })
        const data = await res.json()
        // Expected: { reply: "Sure! Let me show you...", seekMomentIdx: 1 }
        const reply = data.reply || ''
        const idx   = typeof data.seekMomentIdx === 'number' ? data.seekMomentIdx : -1
        if (reply) {
          setChatMessages(prev => [...prev, { role: 'user', content: text }, { role: 'assistant', content: reply }])
          addMsg(reply)
          await waitForTTSIdle()
        }
        if (idx >= 0 && idx < videoMoments.length) {
          const m = videoMoments[idx]
          setMediaOverlay('video')
          addMomentMsg(`\uD83C\uDFA5 ${m.title} \u00B7 ${formatVideoTime(m.startSeconds)}`, idx)
          playSegment(m.startSeconds, m.endSeconds)
        } else if (!reply) {
          // GPT couldn't find a match — fall through to normal chat
          setChatLoading(false)
          // eslint-disable-next-line no-use-before-define
          const userMsg = { role: 'user', content: text }
          const nextHistory = [...chatMessages, userMsg]
          setChatMessages(nextHistory)
        }
      } catch { /* fall through */ }
      setChatLoading(false)
      return
    }

    // Feature questions pause here. The application asks through a toast; the teacher says nothing yet.
    if (!replay?.bypass) {
      const suggestion = detectProductHelp(text, { surface: 'webb' })
      if (suggestion) {
        setPendingFeatureHelp({ message: text, suggestion })
        return
      }
    }

    // Normal API call
    const userMsg = {
      role: 'user',
      content: text,
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `webb-${Date.now()}`,
      createdAt: new Date().toISOString(),
    }
    const nextHistory = [...chatMessages, userMsg]
    setChatMessages(nextHistory)
    setChatLoading(true)
    await completeResearchTurn(nextHistory)
  }

  // ── Refresh a media resource (context-aware) ──────────────────────────
  function dismissFeatureHelp() {
    const pending = pendingFeatureHelp
    if (!pending?.message) return
    setPendingFeatureHelp(null)
    featureHelpReplayRef.current = { message: pending.message, bypass: true, studentLineAdded: true }
    setTimeout(() => { void sendMessage(pending.message) }, 0)
  }

  async function confirmFeatureHelp(featureId) {
    const pending = pendingFeatureHelp
    const feature = getProductHelpFeature(featureId)
    const script = getProductHelpScript(featureId)
    if (!pending?.message || !feature || !script) return
    setPendingFeatureHelp(null)
    const now = new Date().toISOString()
    const userMsg = { ...productHelpHistoryMessage('user', pending.message, featureId), id: `webb-help-user-${Date.now()}`, createdAt: now }
    const assistantMsg = { ...productHelpHistoryMessage('assistant', script, featureId), id: `webb-help-assistant-${Date.now()}`, createdAt: now }
    const finalHistory = [...chatMessages, userMsg, assistantMsg]
    setChatMessages(finalHistory)
    saveLearningSnapshot({ chatMessages: finalHistory, objectives })
    addMsg(script)
  }

  async function refreshMedia(type) {
    if (type === 'video') {
      // Refresh now restarts the current approved video. Searching is a separate action.
      setVideoEnded(false)
      setVideoCurrentTime(0)
      ytCmd('seekTo', [0, true])
      ytCmd('playVideo')
      return
    }
    const articles = approvedWebbMedia(mediaRows, 'article')
    if (!articles.length || refreshingMedia) return
    const currentIndex = articles.findIndex((item) => item.id === articleResource?.sourceId)
    const next = articles[(currentIndex + 1) % articles.length]
    if (!next) return
    setRefreshingMedia(true)
    try {
      const data = await webbMediaRequest({
        action: 'article', learnerId: routeLearnerId || learnerId,
        lessonKey: currentWebbLessonKey, id: next.id,
      })
      if (data.article?.html) {
        setArticleResource(data.article)
        setArticleKey((key) => key + 1)
      }
    } catch (cause) { setMediaApprovalError(cause.message) }
    finally { setRefreshingMedia(false) }
  }

  // ── Close objectives panel ─────────────────────────────────────────────
  function closeObjectivesPanel() {
    setShowObjectives(false)
    setShowFullObjectives(false)
    setWebbUniversalOverride(-1)
    setObjectiveOverrideError('')
  }

  async function facilitatorFulfillWebbObjective(index) {
    if (!showObjectives || webbExecutionFencedRef.current) return false
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || writingMode ||
        !selectedLesson || !objectives[index]) return false
    if (chatLoading || writingEvaluating) {
      setObjectiveOverrideError('Wait for Mrs. Webb to finish the current response before approving a goal.')
      return false
    }
    objectiveQueueRef.current.invalidate()
    const next = fulfillWebbObjectiveByFacilitator(objectives, learningStateRef.current, index)
    if (!next) return false
    commitLearningState(next)
    const saved = saveLearningSnapshot({ objectives, selectedLesson, facilitatorNextPending: true })
    if (!saved) {
      setObjectiveOverrideError('The override could not be saved. Keep this session open.')
      return false
    }
    objectiveTargetRef.current = objectives.findIndex((_, i) => !next.understoodObj.includes(i))
    skipTTS()
    commitResponseTurn(null)
    setCheckError('')
    setFacilitatorNextPending(true)
    setFacilitatorNextError('')
    setShowObjectives(false)
    console.info('[Webb] facilitator objective fulfillment', { index, saved: Boolean(saved) })
    return true
  }
  async function advanceWebbFacilitatorObjective() {
    if (!facilitatorNextPending || chatLoading || writingEvaluating ||
        webbExecutionFencedRef.current || phase !== PHASE.CHATTING ||
        webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || !selectedLesson) return
    const run = ++runGenerationRef.current
    setChatLoading(true)
    setFacilitatorNextError('')
    try {
      const progress = webbObjectiveProgress(objectives, learningStateRef.current)
      const missingNoteIndex = progress.missingNoteIndices[0] ?? null
      const targetIndex = progress.remainingIndices[0] ?? missingNoteIndex
      objectiveTargetRef.current = Number.isInteger(targetIndex) ? targetIndex : null
      const response = await fetch('/api/webb-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: chatMessages, lesson: selectedLesson, facilitatorAdvance: true,
          media: { video: videoResource || null, article: articleResource
            ? { title: articleResource.title, source: articleResource.source } : null },
          remainingObjectives: progress.remainingObjectives,
          completedObjectives: progress.completedObjectives,
          allObjectivesMet: progress.allObjectivesMet,
          writingReady: progress.writingReady,
          noteCaptureIndex: missingNoteIndex,
          noteCaptureObjective: Number.isInteger(missingNoteIndex) ? objectives[missingNoteIndex] : '',
          noteCaptureBodyUnit: Number.isInteger(missingNoteIndex) ? compositionBlueprint?.bodyUnits?.[missingNoteIndex] || null : null,
        }),
      })
      if (run !== runGenerationRef.current || webbExecutionFencedRef.current) return
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.reply?.trim()) throw new Error('Mrs. Webb could not prepare the next question. Press Next to retry.')
      const reply = data.reply.trim()
      const msg = objectivePromptMessage(reply, targetIndex, Number.isInteger(targetIndex) ? objectives[targetIndex] : '', data.objectivePrompt, {
        id: crypto.randomUUID(), createdAt: new Date().toISOString(),
      })
      const finalHistory = [...chatMessages, msg]
      const finalTranscript = [...transcript, { role: 'assistant', text: reply, kind: 'facilitator_next_question' }]
      if (!saveLearningSnapshot({ chatMessages: finalHistory, transcript: finalTranscript, facilitatorNextPending: false })) {
        throw new Error('The next question was not saved. Press Next to retry.')
      }
      setFacilitatorNextPending(false)
      setChatMessages(finalHistory)
      addMsg(reply, { kind: 'facilitator_next_question' })
    } catch (error) {
      if (run === runGenerationRef.current && !webbExecutionFencedRef.current) {
        setFacilitatorNextError(error?.message || 'The next question is unavailable. Press Next to retry.')
      }
    } finally {
      if (run === runGenerationRef.current && !webbExecutionFencedRef.current) setChatLoading(false)
    }
  }
  const activeWebbResearchQuestion = (() => {
    if (facilitatorNextPending) return null
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || writingMode) return null
    const lastIndex = chatMessages.length - 1
    const last = chatMessages[lastIndex]
    if (last?.role !== 'assistant' || !String(last.content || '').includes('?')) return null
    const fragments = String(last.content).match(/[^.!?]*\?/g) || []
    const question = String(fragments[fragments.length - 1] || '').trim()
    if (!question) return null
    return { id: last.id || `webb-chat-${lastIndex}`, question, messageIndex: lastIndex, originalContent: last.content }
  })()

  async function regenerateWebbResearchQuestion({ target, feedback, pin, proposal, commit }) {
    const current = chatMessages[target?.messageIndex]
    if (phase !== PHASE.CHATTING || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH ||
        chatLoading || writingEvaluating || webbExecutionFencedRef.current ||
        !activeWebbResearchQuestion || target?.question !== activeWebbResearchQuestion.question ||
        current?.role !== 'assistant' || current.content !== target.originalContent) {
      throw new Error('Mrs. Webb has moved on from that question. Open the override again.')
    }
    if (!commit) return previewFacilitatorQuestion({
      teacher: 'webb', phase: 'research', pin, feedback,
      original: { id: target.id, question: target.question, type: 'shortanswer',
        objectiveId: objectiveTargetRef.current >= 0 ? `objective-${objectiveTargetRef.current}` : null },
      grade: selectedLesson?.grade || '',
    })
    const replacement = normalizeFacilitatorQuestionCandidate({
      id: target.id, question: target.question, type: 'shortanswer',
    }, { ...proposal, replacementId: globalThis.crypto?.randomUUID?.() || String(Date.now()) })
    if (!replacement) throw new Error('This question did not pass the replacement checks.')
    const nextMessage = {
      role: 'assistant', content: replacement.question, kind: 'facilitator_question_replacement',
      replacesMessageId: target.id, id: replacement.id, createdAt: new Date().toISOString(),
    }
    const nextHistory = [...chatMessages, nextMessage]
    const nextTranscript = [...transcript, { role: 'assistant', text: replacement.question,
      kind: 'facilitator_question_replacement', replacesMessageId: target.id }]
    const saved = saveLearningSnapshot({ chatMessages: nextHistory, transcript: nextTranscript })
    if (!saved) throw new Error('The replacement could not be saved. Nothing was changed.')
    skipTTS()
    commitResponseTurn(null)
    setChatMessages(nextHistory)
    setTranscript(nextTranscript)
    setActiveIndex(nextTranscript.length - 1)
    speakText(replacement.question)
    return true
  }
  // ── Research mode: close overlay, Webb navigates to the best media or teaches directly ──
  // Priority: (A) video with chapters → seek to best chapter → play → Socratic
  //           (B) article available   → targeted highlight+scroll → Socratic
  //           (C) no navigable media  → conversational teach → Socratic
  async function startResearch(objIdx) {
    if (webbExecutionFencedRef.current || webbStageRef.current !== WEBB_SESSION_STAGES.RESEARCH || chatLoading || learningStateRef.current.understoodObj.includes(objIdx)) return
    closeObjectivesPanel()
    setMediaOverlay(null)
    const obj = objectives[objIdx]
    objectiveTargetRef.current = objIdx
    markObjectiveAssistance(objIdx, WEBB_ASSISTANCE_TYPES.DIRECT_TEACHING)
    setChatLoading(true)
    try {
      // ── Try to get navigable video chapters ──────────────────────────
      let researchMoments = null
      if (videoResource && !videoResource.unavailable && videoResource.hasChapters) {
        if (videoMoments.length) {
          researchMoments = videoMoments
        } else {
          // Load chapter moments silently (no tour, just fetch)
          try {
            const r = await fetch('/api/webb-video-interpret', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                videoId:          videoResource.videoId,
                lessonTitle:      selectedLesson?.title || '',
                grade:            selectedLesson?.grade,
                learnerName:      learnerName.current || '',
                objectives,
                completedIndices: learningStateRef.current.understoodObj,
              }),
            })
            const d = await r.json()
            if (d.moments?.length) {
              researchMoments = d.moments
              setVideoMoments(d.moments)
            }
          } catch { /* fall through */ }
        }
      }

      // ═══ Path A: Video + chapters ═══════════════════════════════════
      if (researchMoments?.length) {
        // Ask GPT to pick the chapter that best covers this objective
        const momentList = researchMoments.map((m, i) => `${i}: [${formatVideoTime(m.startSeconds)}] ${m.title}`).join('\n')
        let pickIdx  = 0
        let introMsg = ''
        try {
          const seekRes = await fetch('/api/webb-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              seekRequest: { momentList },
              messages:    [{ role: 'user', content: obj }],
              lesson:      selectedLesson,
            }),
          })
          const seekData = await seekRes.json()
          if (typeof seekData.seekMomentIdx === 'number' && seekData.seekMomentIdx >= 0 && seekData.seekMomentIdx < researchMoments.length) {
            pickIdx = seekData.seekMomentIdx
          }
          introMsg = seekData.reply || ''
        } catch { /* use defaults */ }

        const m          = researchMoments[pickIdx]
        const webbIntro  = introMsg || `Let me take you to the right part of the video! Watch this section and then I'll ask you about it.`
        const introEntry = { role: 'assistant', content: webbIntro }
        setChatMessages(prev => [...prev, introEntry])
        addMsg(webbIntro)

        // Open video and play that chapter segment
        const segMs = Math.max(10, m.endSeconds - m.startSeconds) * 1000
        playSegment(m.startSeconds, m.endSeconds)
        await waitForSegmentEnd(m.endSeconds, segMs + 8000)
        await waitForTTSIdle()

        // Socratic follow-up after the segment
        try {
          const fRes = await fetch('/api/webb-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages:            [...chatMessages, introEntry],
              lesson:              selectedLesson,
              remainingObjectives: [obj],
              assessmentPush:      true,
            }),
          })
          const fData  = await fRes.json()
          const fallbackPrompt = `Can you explain in your own words: ${obj}?`
          const fReply = fData.reply || `Now that you've seen that, ${fallbackPrompt}`
          const fEntry = objectivePromptMessage(fReply, objIdx, obj, fData.objectivePrompt || (!fData.reply ? fallbackPrompt : null))
          setChatMessages(prev => [...prev, fEntry])
          addMsg(fReply)
        } catch {
          const fallbackPrompt = `Can you explain in your own words: ${obj}?`
          const fallbackReply = `Great! Now, ${fallbackPrompt}`
          const fEntry = objectivePromptMessage(fallbackReply, objIdx, obj, fallbackPrompt)
          setChatMessages(prev => [...prev, fEntry])
          addMsg(fallbackReply)
        }

      // ═══ Path B: Article highlight + scroll ═════════════════════════
      } else if (articleResource?.html) {
        setMediaOverlay('article')
        setInterpretingArticle(true)
        passageEls.current          = []
        userScrolledArticleRef.current = false
        // researchHistory tracks everything Mrs. Webb says during the article walk-through
        // so the Socratic follow-up receives full context (chatMessages is a stale closure).
        let researchHistory = [...chatMessages]
        try {
          const r = await fetch('/api/webb-interpret', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              html:             articleResource.html,
              lessonTitle:      selectedLesson?.title || '',
              grade:            selectedLesson?.grade ? `Grade ${selectedLesson.grade}` : 'elementary',
              learnerName:      learnerName.current || '',
              objectives:       [obj],   // single focused objective
              completedIndices: [],
            }),
          })
          const data    = await r.json()
          const passages = data.passages || (data.excerpt ? [{ excerpt: data.excerpt }] : [])
          const excerpts     = passages.map(p => p.excerpt).filter(Boolean)
          const spokenTexts  = passages.map(p => p.spoken || p.excerpt)

          if (excerpts.length) {
            // Wait for article iframe to be ready
            await new Promise(resolve => {
              let tries = 0
              const check = () => {
                const iframe = articleIframeRef.current
                if (iframe) {
                  if (iframe.contentDocument?.readyState === 'complete') { resolve() }
                  else {
                    let settled = false
                    const done = () => { if (!settled) { settled = true; resolve() } }
                    iframe.addEventListener('load', done, { once: true })
                    setTimeout(done, 3000)
                  }
                } else if (tries++ < 40) { setTimeout(check, 100) }
                else { resolve() }
              }
              check()
            })

            setArticlePassageExcerpts(excerpts)
            const els = highlightPassages(excerpts)
            passageEls.current = els

            if (data.intro) {
              const introMsg = { role: 'assistant', content: data.intro }
              researchHistory.push(introMsg)
              setChatMessages(prev => [...prev, introMsg])
              addMsg(data.intro)
            }
            for (let i = 0; i < excerpts.length; i++) {
              await waitForTTSIdle()
              activatePassage(i)
              scrollToPassage(i, true)
              const passMsg = { role: 'assistant', content: spokenTexts[i] }
              researchHistory.push(passMsg)
              setChatMessages(prev => [...prev, passMsg])
              addPassageMsg(spokenTexts[i], i)
            }
            await waitForTTSIdle()
            const doc = articleIframeRef.current?.contentDocument
            doc?.querySelectorAll('.webb-hl-active').forEach(el => el.classList.remove('webb-hl-active'))
          }
        } catch (e) { console.error('[webb] research-article error:', e) }
        setInterpretingArticle(false)

        // Socratic follow-up — researchHistory carries the full research context
        try {
          const fRes = await fetch('/api/webb-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages:            researchHistory,
              lesson:              selectedLesson,
              remainingObjectives: [obj],
              assessmentPush:      true,
            }),
          })
          const fData  = await fRes.json()
          const fallbackPrompt = `Can you explain in your own words: ${obj}?`
          const fReply = fData.reply || `Now, ${fallbackPrompt}`
          const fEntry = objectivePromptMessage(fReply, objIdx, obj, fData.objectivePrompt || (!fData.reply ? fallbackPrompt : null))
          setChatMessages(prev => [...prev, fEntry])
          addMsg(fReply)
        } catch {
          const fallbackPrompt = `Can you explain in your own words: ${obj}?`
          const fallbackReply = `Now, ${fallbackPrompt}`
          const fEntry = objectivePromptMessage(fallbackReply, objIdx, obj, fallbackPrompt)
          setChatMessages(prev => [...prev, fEntry])
          addMsg(fallbackReply)
        }

      // ═══ Path C: No navigable media — teach directly in conversation ═
      } else {
        try {
          const res = await fetch('/api/webb-chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages:        chatMessages,
              lesson:          selectedLesson,
              researchDirect:  true,
              targetObjective: obj,
            }),
          })
          const data  = await res.json()
          const fallbackPrompt = 'Can you tell me what that means in your own words?'
          const reply = data.reply || `Let me explain: "${obj}". ${fallbackPrompt}`
          const entry = objectivePromptMessage(reply, objIdx, obj, data.objectivePrompt || (!data.reply ? fallbackPrompt : null))
          setChatMessages(prev => [...prev, entry])
          addMsg(reply)
        } catch {
          const fallbackPrompt = 'What do you already know about it?'
          const fallbackReply = `Let's explore this together: "${obj}". ${fallbackPrompt}`
          const entry = objectivePromptMessage(fallbackReply, objIdx, obj, fallbackPrompt)
          setChatMessages(prev => [...prev, entry])
          addMsg(fallbackReply)
        }
      }
    } catch (e) {
      console.error('[webb] startResearch error:', e)
      const fallbackPrompt = 'What do you already know?'
      const fallbackReply = `Let's explore this learning goal together: "${obj}". ${fallbackPrompt}`
      const entry = objectivePromptMessage(fallbackReply, objIdx, obj, fallbackPrompt)
      setChatMessages(prev => [...prev, entry])
      addMsg(fallbackReply)
    }
    setChatLoading(false)
  }

  // ── Begin the distinct composition stage from verbatim learner notes ──
  function writingPromptForSlot(slot) {
    if (slot?.role === 'topic') return "This is your topic sentence. Its job is to tell the reader what your whole paragraph will be about. Think about the lesson and the big idea that connects what you learned, then say that idea in one complete sentence in your own words."
    if (slot?.role === 'conclusion') return "This is your concluding sentence. Its job is to bring your paragraph to a clear ending. Look back at the ideas you already explained, then close that same thought in one complete sentence without adding a brand-new fact."
    return slot?.sourceObjectiveIndices?.length > 1
      ? "These research notes support the same idea. Turn them into ONE complete, connected thought in your own words. You do not need to repeat each note."
      : "Use this research note to add one complete, connected sentence in your own words."
  }
  // Each sentence has already passed concept, role, and paragraph-fit checks.
  // A separate final AI review must not revoke accepted learner writing.
  async function finalizeCompositionDraft(activePlan, accepted = acceptedSentences, baseHistory = chatMessages) {
    const finalEssay = activePlan?.slots?.length
      ? assembleWebbCompositionEssay(activePlan, accepted)
      : assembleLearnerEssay(objectives, accepted)
    if (!finalEssay) {
      setCompositionSaveError('Finish each sentence before completing your essay. Your writing is preserved.')
      return false
    }

    if (activePlan?.slots?.length) {
      const persisted = await persistCompositionArtifact({ plan: activePlan, accepted, status: 'final' })
      if (!persisted) return false
    }

    const reply = 'Your paragraph holds together from the topic sentence through the conclusion. Your essay is ready!'
    pendingWritingReviewRef.current = null
    setEssay(finalEssay)
    setWritingMode(false)
    setWritingSubphase(WEBB_WRITING_SUBPHASES.IDLE)
    setWritingDraft('')
    setEssayMode(true)
    const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    const finalHistory = [...baseHistory, assistantMsg]
    setChatMessages(finalHistory)
    saveLearningSnapshot({
      webbStage: WEBB_SESSION_STAGES.ESSAY, writingMode: false, writingIndex,
      writingSubphase: WEBB_WRITING_SUBPHASES.IDLE, writingDraft: '', acceptedSentences: accepted,
      compositionPlan: activePlan, essay: finalEssay, essayMode: true, chatMessages: finalHistory, pendingWritingReview: null,
    })
    addMsg(reply)
    return true
  }

  async function handleStartWriting() {
    if (webbExecutionFencedRef.current || chatLoading || writingStartBusy || checkError || storageError || activePlayBreakRef.current || pendingPlayMilestoneRef.current) return
    if (webbPacingSettings.playTimesEnabled && webbPacingSettings.transitionEnabled && !playMilestonesRef.current?.['research-to-writing']) return
    if (writingEvaluating) return
    try {
      const beforeValidation = learningStateRef.current
      const validated = await validateLegacyWritingNotes(objectives, beforeValidation, compositionBlueprint, compositionPlan, acceptedSentences)
      if (validated !== beforeValidation) {
        commitLearningState(validated)
        saveLearningSnapshot({ learnerNotes: validated.learnerNotes, objectiveEvidence: validated.objectiveEvidence })
      }
      if (!hasAllWritingReadyNotes(objectives, validated.learnerNotes)) {
        await completeResearchTurn(chatMessages, objectives, { recoverNotes: true })
        return
      }
    } catch (error) {
      setCompositionSaveError(error?.message || 'Mrs. Webb could not verify the saved writing notes yet.')
      return
    }
    let activePlan = compositionPlan?.slots?.length ? compositionPlan : null
    if (!activePlan && Object.keys(acceptedSentences || {}).length === 0) {
      setWritingStartBusy(true)
      setChatLoading(true)
      try {
        activePlan = await prepareCompositionPlan()
        if (webbExecutionFencedRef.current) return
        setCompositionPlan(activePlan)
        saveLearningSnapshot({ compositionPlan: activePlan })
        await persistCompositionArtifact({ plan: activePlan, accepted: {}, status: 'draft' })
      } catch (error) {
        setCompositionSaveError(error?.message || 'Mrs. Webb could not prepare the writing plan yet.')
        return
      } finally {
        setWritingStartBusy(false)
        if (!webbExecutionFencedRef.current) setChatLoading(false)
      }
    }
    const nextIndex = activePlan ? nextCompositionSlotIndex(activePlan, acceptedSentences) : nextWritingObjectiveIndex(objectives, acceptedSentences)
    if (nextIndex === -1) {
      setWritingStartBusy(true)
      setChatLoading(true)
      try {
        await finalizeCompositionDraft(activePlan, acceptedSentences, chatMessages)
      } finally {
        setWritingStartBusy(false)
        if (!webbExecutionFencedRef.current) setChatLoading(false)
      }
      return
    }
    if (!activePlan) {
      const note = learnerNotesRef.current[nextIndex]
      if (!isWritingReadyNote(note)) return
    }
    pendingWritingReviewRef.current = null
    setWritingIndex(nextIndex)
    setWritingMode(true)
    setWritingSubphase(WEBB_WRITING_SUBPHASES.BLANK)
    setWritingDraft('')
    setEssayMode(false)
    const reply = "You have your research. Now we'll build a paragraph that holds together, one sentence at a time."
    const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    const nextHistory = [...chatMessages, assistantMsg]
    setChatMessages(nextHistory)
    saveLearningSnapshot({
      webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: nextIndex,
      writingSubphase: WEBB_WRITING_SUBPHASES.BLANK, writingDraft: '', compositionPlan: activePlan,
      chatMessages: nextHistory, acceptedSentences, pendingWritingReview: null, essayMode: false,
    })
    addMsg(reply)
  }

  function handleWritingBlankComplete() {
    if (!writingMode || writingSubphase !== WEBB_WRITING_SUBPHASES.BLANK) return
    const activePlan = compositionPlan?.slots?.length ? compositionPlan : null
    const slot = activePlan?.slots?.[writingIndex]
    if (!slot && !isWritingReadyNote(learnerNotesRef.current[writingIndex])) return
    setWritingSubphase(WEBB_WRITING_SUBPHASES.FOCUS)
    const reply = slot ? writingPromptForSlot(slot) : "Let's work with just this note. Turn it into one complete sentence in your own words."
    const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    const nextHistory = [...chatMessages, assistantMsg]
    setChatMessages(nextHistory)
    saveLearningSnapshot({
      webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex,
      writingSubphase: WEBB_WRITING_SUBPHASES.FOCUS, writingDraft: '', compositionPlan: activePlan,
      chatMessages: nextHistory, acceptedSentences, pendingWritingReview: null, essayMode: false,
    })
    addMsg(reply)
  }

  async function handleNextWritingSentence() {
    if (webbExecutionFencedRef.current || !writingMode || writingEvaluating || chatLoading) return
    if (activePlayBreakRef.current || pendingPlayMilestoneRef.current) return
    if (writingSubphase !== WEBB_WRITING_SUBPHASES.COMMITTED) return
    const accepted = acceptedSentences?.[writingIndex]
    if (!accepted || accepted.provenance !== 'learner-message' || !String(accepted.text || '').trim()) return
    const activePlan = compositionPlan?.slots?.length ? compositionPlan : null
    const writingUnitCount = activePlan?.slots?.length || objectives.length
    const writingMidpointThreshold = midpointThreshold(writingUnitCount)
    const acceptedCount = Array.from({ length: writingUnitCount }, (_, index) => index)
      .filter(index => acceptedSentences?.[index]?.provenance === 'learner-message').length
    if (webbPacingSettings.playTimesEnabled
      && webbPacingSettings.writingMidpointEnabled
      && !playMilestonesRef.current?.['writing-midpoint']
      && !!writingMidpointThreshold
      && acceptedCount >= writingMidpointThreshold
      && acceptedCount < writingUnitCount) {
      queueWebbPlayBreak('writing-midpoint')
      return
    }
    const nextIndex = activePlan ? nextCompositionSlotIndex(activePlan, acceptedSentences) : nextWritingObjectiveIndex(objectives, acceptedSentences)
    if (nextIndex === -1) {
      setChatLoading(true)
      try { await finalizeCompositionDraft(activePlan, acceptedSentences, chatMessages) }
      finally { if (!webbExecutionFencedRef.current) setChatLoading(false) }
      return
    }
    pendingWritingReviewRef.current = null
    setWritingIndex(nextIndex)
    setWritingSubphase(WEBB_WRITING_SUBPHASES.FOCUS)
    setWritingDraft('')
    const slot = activePlan?.slots?.[nextIndex]
    const reply = slot ? writingPromptForSlot(slot) : "Now let's use the next note. Turn just that note into one complete sentence."
    const assistantMsg = { role: 'assistant', content: reply, kind: 'writing', id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    const nextHistory = [...chatMessages, assistantMsg]
    setChatMessages(nextHistory)
    saveLearningSnapshot({
      webbStage: WEBB_SESSION_STAGES.WRITING, writingMode: true, writingIndex: nextIndex,
      writingSubphase: WEBB_WRITING_SUBPHASES.FOCUS, writingDraft: '', acceptedSentences,
      compositionPlan: activePlan, chatMessages: nextHistory, pendingWritingReview: null, essayMode: false,
    })
    addMsg(reply)
  }

  // Complete lesson via Mrs. Webb ─────────────────────────────────────
  async function handleCompleteLesson() {
    if (webbExecutionFencedRef.current) return
    if (!learnerId || !selectedLesson || completionState === 'saving') return
    const assembledEssay = compositionPlan?.slots?.length
      ? assembleWebbCompositionEssay(compositionPlan, acceptedSentences)
      : assembleLearnerEssay(objectives, acceptedSentences)
    if (checkError || storageError || !essay || assembledEssay !== essay) return
    if (webbWorkRewardRef.current?.settings?.style === 'countdown' && responseTurnRef.current) {
      const active = responseTurnRef.current
      const nextReward = recordWebbWorkTurn(webbWorkRewardRef.current, active,
        getResponseElapsedSeconds(active, Date.now()))
      if (nextReward !== webbWorkRewardRef.current) commitWebbWorkReward(nextReward)
    }
    if (!saveLearningSnapshot()) return
    const tracked = canonicalSessionRef.current
    if (!tracked?.id) {
      setCompletionState('failed')
      setCompletionError('The protected lesson session is missing. Keep this work open and try again.')
      return
    }
    setCompletionState('saving')
    setCompletionError('')
    if (compositionPlan?.slots?.length) {
      const persisted = await persistCompositionArtifact({ plan: compositionPlan, accepted: acceptedSentences, status: 'final' })
      if (!persisted) {
        setCompletionState('failed')
        setCompletionError('Your essay is safe on this device, but it could not be confirmed on the server yet. Please try completing again.')
        return
      }
    }
    const lk = selectedLesson.lessonKey || selectedLesson.lesson_id || selectedLesson.id || 'unknown'
    const completed = await endLessonSession(tracked.id, {
      reason: 'completed',
      learnerId: tracked.learnerId,
      lessonId: tracked.lessonKey,
      occurrenceId: tracked.occurrenceId,
      metadata: { source: 'webb' },
    })
    if (!completed) {
      setCompletionState('failed')
      setCompletionError('Your work is safe, but lesson completion could not be recorded. Please try again.')
      return
    }
    if (tracked.learnerId && tracked.learnerId !== 'demo') {
      try {
        await finalizeGoldenKeyForSession({
          learnerId: tracked.learnerId,
          lessonKey: lk,
          executionSessionId: tracked.id,
          browserSessionId: getProtectedBrowserSessionId(),
          awardEarnedKey: webbGoldenKeysEnabled && getWorkTimerRewardStatus(
             webbWorkRewardRef.current || createWorkTimerReward(learnerProfile || {}, 'webb'),
           ).eligible,
        })
      } catch (error) {
        console.warn('[Webb pacing] Golden Key finalization failed after completed lesson:', error?.message || error)
      }
    }
    stopWebbSessionPolling()
    const currentSummary = summarizeWebbMastery(objectives, objectiveEvidence)
    const previousSummary = getWebbCompletionForLearner(learnerId)?.[lk]?.masterySummary || null
    const masterySummary = mergeWebbMasterySummaries(previousSummary, currentSummary)
    try { await masteryEvidenceClientRef.current?.recordSessionEnded({ reason: 'completed' }) } catch {}
    saveWebbCompletion(learnerId, lk, { masterySummary })
    setWebbCompletionMap(getWebbCompletionForLearner(learnerId))
    // Close the essay overlay immediately
    setEssayMode(false)
    // Speak the farewell and then return to lesson selection
    const lessonTitle = selectedLesson.title || 'this lesson'
    const farewell = `Fantastic work! You've completed ${lessonTitle} — your essay is something to be really proud of. I'll see you next time!`
    addMsg(farewell)
    await waitForTTSIdle()
    setJustCompletedLesson(lessonTitle)
    setCompletionState('idle')
    handleBack()
  }

  // ── Article passage scroll detector ─────────────────────────────────
  // Attaches a scroll listener so we know when the user has scrolled manually.
  useEffect(() => {
    if (mediaOverlay !== 'article') return
    const iframeEl = articleIframeRef.current
    if (!iframeEl) return
    userScrolledArticleRef.current = false
    let removeListener = () => {}
    const attach = () => {
      const win = iframeEl.contentWindow
      if (!win) return
      const onScroll = () => {
        if (!programmaticScrollRef.current) userScrolledArticleRef.current = true
      }
      win.addEventListener('scroll', onScroll, { passive: true })
      removeListener = () => win.removeEventListener('scroll', onScroll)
    }
    if (iframeEl.contentDocument?.readyState === 'complete') {
      attach()
    } else {
      const onLoad = () => attach()
      iframeEl.addEventListener('load', onLoad)
      return () => { iframeEl.removeEventListener('load', onLoad); removeListener() }
    }
    return () => removeListener()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaOverlay, articleResource])

  // ── Re-apply passage highlights every time the article overlay opens ──
  // The iframe unmounts when the overlay closes, destroying injected <span>s.
  // Stored excerpts let us re-highlight as soon as the iframe is ready again.
  useEffect(() => {
    if (mediaOverlay !== 'article' || !articlePassageExcerpts.length) return
    const iframeEl = articleIframeRef.current
    if (!iframeEl) return
    const apply = () => {
      const els = highlightPassages(articlePassageExcerpts)
      passageEls.current = els
    }
    if (iframeEl.contentDocument?.readyState === 'complete') {
      apply()
    } else {
      iframeEl.addEventListener('load', apply, { once: true })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaOverlay, articlePassageExcerpts])

  // Clear stored passage excerpts whenever the article content changes
  useEffect(() => {
    setArticlePassageExcerpts([])
    passageEls.current = []
  }, [articleResource])

  // ── Article interpret: highlight all passages and read each one in order ──
  async function interpretArticle() {
    if (!articleResource?.html || interpretingArticle) return
    setInterpretingArticle(true)
    const targetIndex = objectives.findIndex((_, index) => !learningStateRef.current.understoodObj.includes(index))
    if (targetIndex >= 0) markObjectiveAssistance(targetIndex, WEBB_ASSISTANCE_TYPES.VISUAL_EXPOSURE)
    // Ensure article overlay is open so the iframe exists in the DOM
    setMediaOverlay('article')
    // Reset so auto-scroll works cleanly on each new interpret run
    passageEls.current = []
    userScrolledArticleRef.current = false
    try {
      const res = await fetch('/api/webb-interpret', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html:             articleResource.html,
          lessonTitle:      selectedLesson?.title || '',
          grade:            selectedLesson?.grade ? `Grade ${selectedLesson.grade}` : 'elementary',
          learnerName:      learnerName.current || '',
          objectives,
          completedIndices: learningStateRef.current.understoodObj,
        }),
      })
      const data = await res.json()
      const passages = data.passages || (data.excerpt ? [{ excerpt: data.excerpt }] : [])
      if (!passages.length) return

      const excerpts = passages.map(p => p.excerpt).filter(Boolean)
      const spokenTexts = passages.map(p => p.spoken || p.excerpt)

      // Wait for (a) React to flush setMediaOverlay and mount the iframe,
      // and (b) the iframe to finish loading its srcdoc content.
      // We poll for the ref because setState is async — the ref won't be set
      // until after the next React render cycle commits.
      await new Promise(resolve => {
        let tries = 0
        const check = () => {
          const iframe = articleIframeRef.current
          if (iframe) {
            if (iframe.contentDocument?.readyState === 'complete') {
              resolve()
            } else {
              // Register once-listener AND a safety timeout
              let settled = false
              const done = () => { if (!settled) { settled = true; resolve() } }
              iframe.addEventListener('load', done, { once: true })
              setTimeout(done, 3000)
            }
          } else if (tries++ < 40) {
            setTimeout(check, 100) // wait for React to commit the render
          } else {
            resolve() // give up after 4 s
          }
        }
        check()
      })

      // Highlight all passages and persist excerpts for remount re-apply
      const iframeEl = articleIframeRef.current
      setArticlePassageExcerpts(excerpts)
      const els = highlightPassages(excerpts)
      passageEls.current = els

      // Speak intro, then for each passage: wait for TTS → activate + scroll → speak
      if (data.intro) addMsg(data.intro)
      for (let i = 0; i < excerpts.length; i++) {
        await waitForTTSIdle()
        activatePassage(i)
        scrollToPassage(i, true)
        addPassageMsg(spokenTexts[i], i)
      }
      // Clear active highlight when done
      await waitForTTSIdle()
      const doc = articleIframeRef.current?.contentDocument
      doc?.querySelectorAll('.webb-hl-active').forEach(el => el.classList.remove('webb-hl-active'))
    } catch (e) { console.error('[webb] interpretArticle error:', e) }
    setInterpretingArticle(false)
  }

  // Returns a Promise that resolves when TTS has finished its current queue
  function waitForTTSIdle(timeoutMs = Infinity) {
    const deadline = Date.now() + timeoutMs
    return new Promise(resolve => {
      const check = () => {
        if (!ttsBusyRef.current && ttsQueueRef.current.length === 0) resolve(true)
        else if (Date.now() >= deadline) resolve(false)
        else setTimeout(check, 150)
      }
      setTimeout(check, 400) // give TTS time to actually start before first check
    })
  }

  // Highlights an array of text excerpts in the article iframe by searching
  // element textContent (not window.find — which is broken in sandboxed iframes).
  // Assigns id="webb-passage-{i}" to each matched element so scrollToPassage
  // can use getElementById, which survives iframe remounts.
  function highlightPassages(excerpts) {
    const doc = articleIframeRef.current?.contentDocument
    if (!doc?.body) return excerpts.map(() => null)

    // Inject a <style> block for highlight rules (once per document load)
    if (!doc.getElementById('webb-hl-style')) {
      const s = doc.createElement('style')
      s.id = 'webb-hl-style'
      s.textContent =
        '.webb-hl{background:#fef08a!important;outline:2px solid #ca8a04!important;' +
        'border-radius:3px;scroll-margin-top:80px}' +
        '.webb-hl-active{background:#fbbf24!important;outline:2px solid #b45309!important}'
      try { doc.head?.appendChild(s) } catch { /* ignore */ }
    }

    // Clear previous highlights (class + id only — never alter inline styles)
    doc.querySelectorAll('.webb-hl,.webb-hl-active').forEach(el => {
      el.classList.remove('webb-hl', 'webb-hl-active')
      el.removeAttribute('id')
    })

    // Wikipedia textContent includes inline citation markers like [1], [2].
    // GPT excerpts don't include them, so we strip them before matching.
    const normText = s => (s || '')
      .replace(/\[\d+\]/g, '')           // [1], [23] …
      .replace(/\[[a-zA-Z]\]/g, '')      // [a], [B] …
      .replace(/\[note\s*\d*\]/gi, '')   // [note 1] …
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/^["'\u201c\u201d\u2018\u2019]+/, '') // strip GPT leading quotes
      .replace(/["'\u201c\u201d\u2018\u2019]+$/, '') // strip GPT trailing quotes
      .replace(/\s+/g, ' ')
      .trim()

    // All block-level candidates in document order
    const candidates = Array.from(
      doc.querySelectorAll('p,li,dt,dd,h2,h3,h4,h5,blockquote,td,th')
    )

    const results = []
    for (let i = 0; i < excerpts.length; i++) {
      const needle = normText(excerpts[i])
      let found = null
      // Try progressively shorter anchors to tolerate minor text diffs
      for (const len of [40, 25, 15]) {
        const anchor = needle.slice(0, len)
        if (!anchor) continue
        for (const el of candidates) {
          if (normText(el.textContent).includes(anchor)) {
            found = el
            break
          }
        }
        if (found) break
      }
      if (found) {
        found.id = `webb-passage-${i}`
        found.classList.add('webb-hl')
      }
      results.push(found || null)
    }
    return results
  }

  // Briefly adds the .webb-hl-active class to the passage being spoken
  function activatePassage(idx) {
    const doc = articleIframeRef.current?.contentDocument
    if (!doc) return
    doc.querySelectorAll('.webb-hl-active').forEach(el => el.classList.remove('webb-hl-active'))
    const el = doc.getElementById(`webb-passage-${idx}`)
    if (el) el.classList.add('webb-hl-active')
  }

  // ── Exit ──────────────────────────────────────────────────────────────
  async function handleExit() {
    const { ensurePinAllowed } = await import('@/app/lib/pinGate')
    if (!await ensurePinAllowed('session-exit')) return
    pauseWebbPacingForNavigation()
    runGenerationRef.current += 1
    objectiveQueueRef.current.invalidate()
    skipTTS()
    try { sessionStorage.removeItem('webb_active_lesson_key') } catch {}
    router.push('/learn')
  }

  function handleBack() {
    pauseWebbPacingForNavigation()
    runGenerationRef.current += 1
    objectiveQueueRef.current.invalidate()
    skipTTS()
    try { sessionStorage.removeItem('webb_active_lesson_key') } catch {}
    objectiveTargetRef.current = null
    setSelectedLesson(null)
    setMediaOverlay(null)
    router.push('/learn')
  }

  // ── Layout styles ─────────────────────────────────────────────────────
  const videoEffH = videoMaxHeight && Number.isFinite(videoMaxHeight) ? videoMaxHeight : null
  const msSBSH    = videoEffH ? `${videoEffH}px` : (sideBySideHeight ? `${sideBySideHeight}px` : 'auto')

  const keyboardCompact = sonomaKeyboard.keyboardHeight > 0
  const mainLayoutStyle = keyboardCompact
    ? (isMobileLandscape
      ? { display: 'flex', alignItems: 'stretch', flex: '1 1 0', minHeight: 0, overflow: 'hidden', background: '#fff', paddingLeft: 4, paddingRight: 4, boxSizing: 'border-box' }
      : { display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: 0, overflow: 'hidden', background: '#fff' })
    : (isMobileLandscape
      ? { display: 'flex', alignItems: 'stretch', flex: '1 1 0', overflow: 'hidden', background: '#fff', paddingLeft: 8, paddingRight: 8, boxSizing: 'border-box', '--msSideBySideH': msSBSH }
      : { display: 'flex', flexDirection: 'column', flex: '1 1 0', overflow: 'hidden', background: '#fff' })

  const videoWrapperStyle = keyboardCompact
    ? (isMobileLandscape
      ? { flex: `0 0 ${videoColPercent}%`, position: 'relative', overflow: 'hidden', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }
      : { flex: '0 0 34%', position: 'relative', width: '100%', overflow: 'hidden', minHeight: 0, boxSizing: 'border-box' })
    : (isMobileLandscape
      ? { flex: `0 0 ${videoColPercent}%`, position: 'relative', overflow: 'hidden', minWidth: 0, height: 'var(--msSideBySideH)', display: 'flex', flexDirection: 'column' }
      : { flex: '0 0 50%', position: 'relative', width: '100%', overflow: 'hidden', minHeight: 0, boxSizing: 'border-box' })

  const dynH = (isMobileLandscape && videoEffH) ? { height: videoEffH, maxHeight: videoEffH, minHeight: 0 } : {}

  const videoInnerStyle = keyboardCompact
    ? { position: 'relative', overflow: 'hidden', height: '100%', minHeight: 0, width: isMobileLandscape ? '100%' : '96%', margin: isMobileLandscape ? 0 : '2px auto 0', background: '#000', borderRadius: 6, boxShadow: '0 1px 6px rgba(0,0,0,0.10)' }
    : (isMobileLandscape
      ? { position: 'relative', overflow: 'hidden', aspectRatio: '16 / 7.2', minHeight: 200, width: '100%', background: '#000', borderRadius: 12, boxShadow: '0 2px 16px rgba(0,0,0,0.12)', ...dynH }
      : { position: 'relative', overflow: 'hidden', height: 'calc(100% - 4px)', width: '92%', margin: '4px auto 0', borderRadius: 12, boxShadow: '0 2px 16px rgba(0,0,0,0.12)', background: '#000' })

  const transcriptWrapperStyle = keyboardCompact
    ? (isMobileLandscape
      ? { flex: '1 1 0', display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0, minHeight: 0, paddingLeft: 4, boxSizing: 'border-box' }
      : { flex: '1 1 0', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#fff', minHeight: 0 })
    : (isMobileLandscape
      ? { flex: `0 0 ${100 - videoColPercent}%`, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0, height: 'var(--msSideBySideH)', maxHeight: 'var(--msSideBySideH)', paddingLeft: 8, boxSizing: 'border-box' }
      : { flex: '0 0 50%', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#fff', minHeight: 0 })

  // ── Media overlay effects ─────────────────────────────────────────────

  // 1. Reset position + fullscreen state when overlay is closed
  useEffect(() => {
    if (!mediaOverlay) {
      setMediaPos('video')
      setMediaIsFullscreen(false)
      if (typeof document !== 'undefined' && document.fullscreenElement)
        document.exitFullscreen?.().catch(() => {})
    }
  }, [mediaOverlay])

  // 2. Sync mediaIsFullscreen when native fullscreen exits (e.g. Escape key on desktop).
  //    We do NOT set true from here — toggleMediaFullscreen does that directly via setMediaIsFullscreen.
  useEffect(() => {
    const onFSChange = () => {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        setMediaIsFullscreen(false)
      }
    }
    document.addEventListener('fullscreenchange', onFSChange)
    document.addEventListener('webkitfullscreenchange', onFSChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFSChange)
      document.removeEventListener('webkitfullscreenchange', onFSChange)
    }
  }, [])

  // 3. Measure the target element rect and keep it updated via ResizeObserver.
  //    Runs whenever mediaPos or mediaOverlay changes so the rect is current
  //    immediately after the user opens or moves the overlay.
  useEffect(() => {
    if (!mediaOverlay) { setOverlayRect(null); return }
    const target = (mediaPos === 'video' ? videoInnerRef : chatColRef).current
    if (!target) return
    const measure = () => {
      const r = target.getBoundingClientRect()
      if (r.width > 0 && r.height > 0)
        setOverlayRect({ top: r.top, left: r.left, width: r.width, height: r.height })
    }
    measure()
    let ro
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      ro.observe(target)
    }
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, { passive: true })
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure)
    }
  }, [mediaPos, mediaOverlay])

  // ── Media overlay helpers ─────────────────────────────────────────────
  function toggleMediaFullscreen() {
    const goingFullscreen = !mediaIsFullscreen
    // Primary: directly toggle CSS fullscreen — works on all devices including iOS Safari.
    // requestFullscreen is attempted as a bonus on desktop Chrome/Firefox but is not relied upon.
    setMediaIsFullscreen(goingFullscreen)
    if (goingFullscreen) {
      mediaOverlayRef.current?.requestFullscreen?.()?.catch?.(() => {})
    } else {
      if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {})
      else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.()
    }
  }
  const mediaMoveToChat = mediaPos === 'video'
  const arrowGlyph = isMobileLandscape
    ? (mediaMoveToChat ? '\u2192' : '\u2190')  // → or ←
    : (mediaMoveToChat ? '\u2193' : '\u2191')  // ↓ or ↑
  const overlayPanelStyle = mediaIsFullscreen
    // CSS fullscreen: cover the entire viewport — works on all devices including iOS Safari.
    ? { position: 'fixed', inset: 0, background: '#000', display: 'flex', flexDirection: 'column', overflow: 'hidden', zIndex: 20 }
    : overlayRect
      ? {
          position: 'fixed',
          top:    overlayRect.top    + overlayRect.height * 0.04,
          left:   overlayRect.left   + overlayRect.width  * 0.03,
          width:  overlayRect.width  * 0.94,
          height: overlayRect.height * 0.80,
          background: '#000',
          borderRadius: 10,
          display: 'flex', flexDirection: 'column',
          overflow: 'hidden', zIndex: 20,
          boxShadow: '0 0 0 2px rgba(13,148,136,0.6)',
        }
      : null

  const isChatting = phase === PHASE.CHATTING && objectives.length > 0
  const objectiveProgress = webbObjectiveProgress(objectives, learningState)
  const understoodCount = objectiveProgress.understoodCount
  const writingReadyCount = writingReadyNoteIndices(objectives, learnerNotes).length
  const writingStartBlocked = writingEvaluating
    || writingStartBusy
    || chatLoading
    || !!activePlayBreak
    || !!pendingPlayMilestoneRef.current
    || (webbPacingSettings.playTimesEnabled
      && webbPacingSettings.transitionEnabled
      && !playMilestones?.['research-to-writing'])
  const webbCurrentStage = responseTurn?.stage === 'writing' ? 'writing' : 'research'
  const webbWorkTotalMinutes = webbIsCountdown
    ? (webbCurrentStage === 'writing' ? webbWorkSettings.writingWorkMin : webbWorkSettings.researchWorkMin)
    : Math.max(1, Number(webbPacingSettings.reminderIntervalMin || 2)) * 5
  const webbStageRecordedSeconds = (webbWorkReward?.turnTimes || [])
    .filter(item => item.stage === webbCurrentStage)
    .reduce((total, item) => total + (Number(item.elapsedSeconds) || 0), 0)
  const webbWorkRemainingSeconds = Math.max(0, Math.round(webbWorkTotalMinutes * 60 -
    responseElapsedSeconds - (webbIsCountdown ? webbStageRecordedSeconds : 0)))
  const activeWritingPlan = compositionPlan?.slots?.length ? compositionPlan : null
  const writingUnitCount = activeWritingPlan?.slots?.length || objectives.length
  const writingMidpointThreshold = midpointThreshold(writingUnitCount)
  const writingAcceptedCount = Array.from({ length: writingUnitCount }, (_, index) => index)
    .filter(index => acceptedSentences?.[index]?.provenance === 'learner-message').length
  const writingMidpointTransitionDue = webbPacingSettings.playTimesEnabled
    && webbPacingSettings.writingMidpointEnabled
    && !playMilestones?.['writing-midpoint']
    && !!writingMidpointThreshold
    && writingAcceptedCount >= writingMidpointThreshold
    && writingAcceptedCount < writingUnitCount
  const writingTransitionBusy = !!activePlayBreak || !!pendingPlayMilestoneRef.current
  const currentWritingSlot = activeWritingPlan?.slots?.[writingIndex] || null
  const currentWritingSource = currentWritingSlot
    ? compositionSlotSource(currentWritingSlot, objectives, learnerNotes)
    : { objectives: objectives[writingIndex] ? [{ objectiveIndex: writingIndex, objective: objectives[writingIndex] }] : [], notes: learnerNotes[writingIndex] ? [learnerNotes[writingIndex]] : [] }
  const currentWritingNote = currentWritingSource.notes?.[0] || (!activeWritingPlan ? learnerNotes[writingIndex] : null) || null
  const currentWritingObjective = currentWritingSource.objectives?.[0]?.objective || (!activeWritingPlan ? objectives[writingIndex] : '') || ''
  const currentWritingUsesResearchNote = !currentWritingSlot || currentWritingSlot.role === 'body'
  const currentWritingGoal = currentWritingSlot?.role === 'body'
    && activeWritingPlan?.protocolVersion === WEBB_COMPOSITION_PROTOCOL_VERSION
  const currentWritingObjectivePrompt = currentWritingGoal
    ? (currentWritingSource.notes?.length > 1
      ? 'Turn the shared idea in these research notes into one clear, connected thought. Do not repeat each note.'
      : 'Turn the idea in your research note into one complete thought that fits the paragraph.')
    : currentWritingUsesResearchNote
      ? (String(currentWritingNote?.objectivePrompt || '').trim() || currentWritingObjective)
      : ''
  const currentWritingObjectivePromptCaptured = !currentWritingGoal && currentWritingUsesResearchNote && !!String(currentWritingNote?.objectivePrompt || '').trim()
  const nextWritingIndex = activeWritingPlan
    ? nextCompositionSlotIndex(activeWritingPlan, acceptedSentences)
    : nextWritingObjectiveIndex(objectives, acceptedSentences)
  const writingAllAccepted = nextWritingIndex === -1 && Object.keys(acceptedSentences).length > 0
  const latestWritingGuidance = [...chatMessages].reverse()
    .find(message => message?.role === 'assistant' && message?.kind === 'writing')?.content || ''
  const writingFallbackGuidance = writingSubphase === WEBB_WRITING_SUBPHASES.BLANK
    ? "You have your research. Now we'll build a paragraph that holds together, one sentence at a time."
    : writingSubphase === WEBB_WRITING_SUBPHASES.COMMITTED
      ? (writingAllAccepted
        ? "That sentence is ready. It's here in your paragraph. Copy it down, then choose Finish essay when you're ready."
        : writingMidpointTransitionDue
          ? "That sentence is ready. It's here in your paragraph. Copy it down, then choose Start Play Time when you're ready."
          : "That sentence is ready. It's here in your paragraph. Copy it down, then choose Next sentence when you're ready.")
      : writingSubphase === WEBB_WRITING_SUBPHASES.REVIEW
        ? sanitizeWritingGuidance('', {}, { slot: currentWritingSlot })
        : (currentWritingSlot ? writingPromptForSlot(currentWritingSlot) : "Let's work with just this note. Turn it into one complete sentence in your own words.")
  // A consolidated v5 writing job must not inherit a rejection from a retired v4 slot.
  // REVIEW still shows the current evaluator's specific feedback.
  const writingGuidance = writingMode
    ? (activeWritingPlan?.protocolVersion === WEBB_COMPOSITION_PROTOCOL_VERSION
        && writingSubphase === WEBB_WRITING_SUBPHASES.FOCUS
      ? writingFallbackGuidance : (latestWritingGuidance || writingFallbackGuidance))
    : ([...transcript].reverse().find(message => message?.role === 'assistant')?.text || '')

  // ── Guard: never show the retired lesson-selection shell while loading ─
  if (phase === PHASE.LIST && !listLoading && !offerResume && routeLessonKey && pageError) {
    return (
      <main role="alert" style={{ padding: 24 }}>
        <p>{pageError}</p>
        <button type="button" onClick={() => void loadLessons(routeLearnerId || learnerId)}>Retry opening lesson</button>
        <button type="button" onClick={() => router.replace('/learn')}>Back to Syllabus</button>
      </main>
    )
  }

  // During initial load (listLoading=true) the page is still in PHASE.LIST.
  // Show a neutral loading screen so the old lesson browser never flashes.
  // offerResume is handled separately via its own full-screen portal overlay.
  if (phase === PHASE.LIST && listLoading) {
    return (
      <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#0f766e', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
        <span style={{ fontSize: 48, marginBottom: 16 }}>&#128105;&#127995;&#8205;&#127979;</span>
        <div style={{ color: '#fff', fontWeight: 800, fontSize: 17, letterSpacing: 0.5, marginBottom: 8 }}>MRS. WEBB</div>
        <svg style={{ width: 28, height: 28, animation: 'spin 1s linear infinite' }} viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
      </div>
    )
  }

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div data-ms-webb-chat-compact={keyboardCompact ? 'true' : 'false'} style={{
      ...(keyboardCompact ? {
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: `calc(100dvh - ${sonomaKeyboard.keyboardHeight}px)`,
        right: 'auto',
        bottom: 'auto',
      } : { width: '100%', height: '100dvh' }),
      display: 'flex', flexDirection: 'column', background: '#fff', fontFamily: 'system-ui, -apple-system, sans-serif', overflow: 'hidden', boxSizing: 'border-box',
    }}>
      <TeacherKeyboardMathWorkspace
        teacher="webb"
        learnerId={routeLearnerId || learnerId || ''}
        lessonKey={selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id || ''}
        occurrenceId={canonicalSessionRef.current?.occurrenceId || routeOccurrenceId || ''}
        phase="teaching"
        enabled={isChatting && !offerResume && !webbExecutionFencedRef.current}
        onLearnerActivity={noteWebbLearnerActivity}
      />
      <FeatureHelpToast
        suggestion={pendingFeatureHelp?.suggestion || null}
        onConfirm={confirmFeatureHelp}
        onDismiss={dismissFeatureHelp}
      />
      <WebbPlayBreakOverlay
        playBreak={activePlayBreak}
        onComplete={finishWebbPlayBreak}
        lessonKey={currentWebbLessonKey}
        learnerId={routeLearnerId || learnerId || ''}
        lesson={selectedLesson}
        mediaRows={mediaRows}
        onMediaApproved={setMediaRows}
        gamesEnabled={!!webbPlanEnt?.games}
        goldenKeysEntitled={webbGoldenKeysEntitled}
        goldenKeysEnabled={webbGoldenKeysEnabled}
        hasGoldenKey={webbGoldenKeyApplied}
        isGoldenKeySuspended={webbGoldenKeySuspended}
        onUpdateElapsed={handleWebbPlayElapsedUpdate}
        onTogglePause={handleWebbPlayPauseToggle}
        onApplyGoldenKey={handleWebbApplyGoldenKey}
        onSuspendGoldenKey={handleWebbSuspendGoldenKey}
        onUnsuspendGoldenKey={handleWebbUnsuspendGoldenKey}
        onPlayWithWebb={handlePlayWithWebb}
        playActivity={webbPlayActivity}
        playActivityBusy={webbPlayActivityBusy}
        muted={isMuted}
      />

      {showWorkTimerControls && responseTurn && (
        <TimerControlOverlay
          isOpen={showWorkTimerControls}
          onClose={() => setShowWorkTimerControls(false)}
          lessonKey={currentWebbLessonKey}
          phase={responseTurn.stage === 'writing' ? 'Mrs. Webb writing' : 'Mrs. Webb research'}
          timerType="work"
          totalMinutes={webbWorkTotalMinutes}
          goldenKeysEntitled={webbGoldenKeysEntitled}
          goldenKeysEnabled={webbGoldenKeysEnabled}
          goldenKeyBonus={0}
          isPaused={!!responseTurn.pauseStartedAt}
          remainingSeconds={webbWorkRemainingSeconds}
          onUpdateTime={handleWebbWorkElapsedUpdate}
          onTogglePause={handleWebbWorkPauseToggle}
          hasGoldenKey={webbGoldenKeyApplied}
          isGoldenKeySuspended={webbGoldenKeySuspended}
          onApplyGoldenKey={handleWebbApplyGoldenKey}
          onSuspendGoldenKey={handleWebbSuspendGoldenKey}
          onUnsuspendGoldenKey={handleWebbUnsuspendGoldenKey}
        />
      )}

      {/* Header */}
      <div data-ms-webb-session-header style={{ position: (writingMode || essayMode) ? 'relative' : undefined, zIndex: (writingMode || essayMode) ? 1500 : undefined, background: C.accentDark, color: '#fff', flexShrink: 0, boxShadow: '0 2px 8px rgba(0,0,0,0.18)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, padding: keyboardCompact ? '6px 12px' : '10px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: keyboardCompact ? 8 : 10 }}>
            <span style={{ fontSize: keyboardCompact ? 21 : 24 }} aria-hidden>&#128105;&#127995;&#8205;&#127979;</span>
            <div>
              <div style={{ fontWeight: 800, fontSize: keyboardCompact ? 14 : 15, letterSpacing: 0.5 }}>MRS. WEBB</div>
              {selectedLesson
                ? <div style={{ fontSize: keyboardCompact ? 10.5 : 11, opacity: 0.85, maxWidth: keyboardCompact ? 190 : 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedLesson.title}</div>
                : <div style={{ fontSize: 11, opacity: 0.75, letterSpacing: 1 }}>LESSON TEACHER</div>
              }
            </div>
          </div>
          <div style={{ display: 'flex', gap: keyboardCompact ? 6 : 8, alignItems: 'center' }}>
            {isChatting && (
              <button type="button" data-sonoma-keyboard-toggle data-ms-webb-keyboard-toggle
                onClick={() => sonomaKeyboard.toggleKeyboard({ label: 'Mrs. Webb Keyboard', background: '#e4f2f0', color: '#134e4a', accent: C.accent }, (writingMode || essayMode) ? { ref: { current: document.getElementById('webb-writing-attempt') }, layout: 'text', onChange: (next) => { noteWebbLearnerActivity(); setWritingDraft(next) } } : undefined)}
                aria-label={sonomaKeyboard.active ? 'Hide keyboard' : 'Show keyboard'}
                aria-pressed={Boolean(sonomaKeyboard.active)}
                title={sonomaKeyboard.active ? 'Hide keyboard' : 'Show keyboard'}
                style={{ ...headerBtn, minWidth: 36, minHeight: 36, flexShrink: 0, padding: '3px 7px', color: '#fff', fontSize: 22, lineHeight: 1 }}
              >&#9000;</button>
            )}
            {isChatting && (writingMode || essayMode) && (
              <div ref={setWritingAudioTarget} data-ms-webb-writing-audio-slot style={{ display: 'inline-grid' }} />
            )}
            {isChatting && (writingMode || essayMode) && (
              <button type="button" data-ms-webb-writing-voice-toggle onClick={toggleMute} aria-label={isMuted ? 'Unmute speech' : 'Mute speech'} aria-pressed={isMuted}
                title={isMuted ? 'Unmute speech' : 'Mute speech'} style={keyboardCompact ? { ...headerBtn, padding: '5px 7px', fontSize: 11 } : headerBtn}>
                {isMuted ? 'VOICE OFF' : 'VOICE ON'}
              </button>
            )}
            {isChatting && webbResponseClock.active && !activePlayBreak && !essayMode && (
              <WebbResponseTimer
                turn={responseTurn || { id: 'display-interval' }}
                elapsedSeconds={webbResponseClock.elapsedSeconds}
                pacingElapsedSeconds={responseElapsedSeconds}
                countdown={webbIsCountdown}
                remainingSeconds={webbResponseWindowRemainingSeconds}
                settings={webbPacingSettings}
                compact={keyboardCompact}
                onClick={responseTurn ? handleWebbWorkTimerOpen : undefined}
              />
            )}
            {isChatting && webbWorkReward?.settings?.style === 'countup' &&
              webbWorkReward.stalls.some(row => !webbWorkReward.corrections.some(c => c.turnId === row.turnId)) && (
              <button type="button" onClick={() => setWebbStallOverrideOpen(true)}
                style={{ padding: '6px 8px', border: '1px solid #94a3b8', borderRadius: 7, background: '#fff', color: '#334155', fontSize: 11, fontWeight: 700 }}>
                Facilitator: Correct work time
              </button>
            )}
            {isChatting && objectives.length > 0 && (
              <button
                type="button"
                onClick={() => setShowObjectives(true)}
                title="View learning objectives"
                style={{
                  ...headerBtn,
                  ...(keyboardCompact ? { padding: '5px 8px', fontSize: 11 } : {}),
                  display: 'flex', alignItems: 'center', gap: keyboardCompact ? 4 : 5,
                  background: understoodCount === objectives.length
                    ? 'rgba(13,148,136,0.45)'
                    : 'rgba(255,255,255,0.15)',
                }}
              >
                <span style={{ fontSize: keyboardCompact ? 12 : 14 }}>&#9989;</span>
                <span style={{ fontSize: keyboardCompact ? 11 : 12 }}>{understoodCount}/{objectives.length}</span>
              </button>
            )}
            {isChatting && (
              <button type="button" onClick={handleBack} style={keyboardCompact ? { ...headerBtn, padding: '5px 8px', fontSize: 11 } : headerBtn}>
                &#8592; Lessons
              </button>
            )}
            {!isChatting && (
              <button type="button" onClick={handleExit} style={headerBtn}>
                &#8592; BACK
              </button>
            )}
          </div>
        </div>
      </div>

      {startupError && (
        <div role="alert" style={{ padding: 14, background: '#fff7ed' }}>
          {startupError} <button type="button" onClick={() => selectLesson(selectedLesson, true)}>Retry preparing lesson</button>
        </div>
      )}
      {checkError && (
        <div role="alert" style={{ padding: 14, background: '#fff7ed' }}>
          {checkError} <button type="button" disabled={chatLoading} onClick={retryResearchTurn}>Retry saved answer</button>
        </div>
      )}
      {storageError && (
        <div role="alert" style={{ padding: 14, background: '#fff7ed', position: 'fixed', bottom: 16, left: 16, right: 16, zIndex: 2000 }}>
          {storageError} <button type="button" onClick={() => saveLearningSnapshot()}>Retry saving</button>
        </div>
      )}
      {pageError && (
        <div style={{ background: '#fef2f2', borderBottom: '1px solid #fca5a5', color: C.danger, padding: '8px 16px', fontSize: 13, textAlign: 'center', flexShrink: 0 }}>
          {pageError}
        </div>
      )}
      {webbOwnershipEndedReason && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15,23,42,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ maxWidth: 480, background: '#fff', borderRadius: 14, padding: 24, textAlign: 'center', boxShadow: '0 20px 60px rgba(0,0,0,0.28)' }}>
            <h2 style={{ marginTop: 0 }}>Mrs. Webb session paused</h2>
            <p style={{ lineHeight: 1.5 }}>
              {webbOwnershipEndedReason === 'taken_over'
                ? 'This lesson was continued on another device. This browser has stopped changing the learner\'s work.'
                : 'This browser no longer owns the active lesson execution. The learner\'s saved work is still available.'}
            </p>
            <button type="button" onClick={() => { window.location.href = '/learn' }} style={{ padding: '10px 16px', borderRadius: 8, border: 0, cursor: 'pointer' }}>
              Return to learner home
            </button>
          </div>
        </div>
      )}

      {/* Main two-panel layout — always visible */}
      <div style={mainLayoutStyle}>

        {/* Video column */}
        <div ref={videoColRef} style={videoWrapperStyle}>
          <div ref={videoInnerRef} style={videoInnerStyle}>

            {/* Teacher video */}
            <video
              ref={videoRef}
              src="/media/webb-teacher.mp4"
              muted loop playsInline preload="auto"
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top center' }}
            />

            {/* Media overlay: rendered as portal — see createPortal block near end of return */}

            {/* Overlay buttons — bottom right: Skip + background music + voice mute */}
            <div style={{ position: 'absolute', bottom: keyboardCompact ? 6 : 14, right: keyboardCompact ? 6 : 14, display: 'flex', gap: keyboardCompact ? 4 : 10, zIndex: 10 }}>
              {engineState === 'playing' && (
                <button type="button" onClick={skipTTS} aria-label="Skip" style={keyboardCompact ? { ...overlayBtnStyle, width: 34, height: 34 } : overlayBtnStyle}>
                  <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="5 4 15 12 5 20 5 4" /><line x1="19" y1="5" x2="19" y2="19" />
                  </svg>
                </button>
              )}
              <WebbBackgroundMusicControl compact={keyboardCompact} playTimerActive={!!activePlayBreak} writingToolbarTarget={isChatting && (writingMode || essayMode) ? writingAudioTarget : null} />
              <button type="button" onClick={toggleMute} aria-label={isMuted ? 'Unmute' : 'Mute'} style={keyboardCompact ? { ...overlayBtnStyle, width: 34, height: 34 } : overlayBtnStyle}>
                {isMuted
                  ? <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M23 9l-6 6" /><path d="M17 9l6 6" /></svg>
                  : <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M19 8a5 5 0 010 8" /><path d="M15 11a2 2 0 010 2" /></svg>
                }
              </button>
            </div>

            {/* Overlay buttons — bottom left: Video + Article (chatting phase) */}
            {isChatting && (
              <div style={{ position: 'absolute', bottom: keyboardCompact ? 6 : 14, left: keyboardCompact ? 6 : 14, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: keyboardCompact ? 3 : 6, zIndex: 10 }}>
                {articleLoading && (
                  <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.75)', background: 'rgba(0,0,0,0.45)', borderRadius: 6, padding: '2px 7px', letterSpacing: '0.02em' }}>
                    Searching the web…
                  </span>
                )}
                <div style={{ display: 'flex', gap: 10 }}>
                {workVideoChoices(mediaRows, workVideoUsed).length > 0 && <button
                  type="button"
                  onClick={handleVideoButtonClick}
                  aria-label="Watch a video"
                  title={videoLoading ? 'Loading video…' : videoResource ? 'Watch a video' : 'Loading video…'}
                  style={{ ...overlayBtnStyle, ...(keyboardCompact ? { width: 34, height: 34 } : {}), background: mediaOverlay === 'video' ? C.accent : '#1f2937', opacity: videoLoading ? 0.55 : 1 }}
                >
                  {videoLoading
                    ? <svg style={{ width: '55%', height: '55%', animation: 'spin 1s linear infinite' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
                    : <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                  }
                </button>}
                {approvedWebbMedia(mediaRows, 'article').length > 0 && <button
                  type="button"
                  onClick={() => { setMediaOverlay(v => v === 'article' ? null : 'article') }}
                  aria-label="Read Wikipedia article"
                  title={articleLoading ? 'Finding Wikipedia article…' : articleResource ? `Wikipedia: ${articleResource.wikiTitle}` : 'Finding Wikipedia article…'}
                  style={{ ...overlayBtnStyle, ...(keyboardCompact ? { width: 34, height: 34 } : {}), background: mediaOverlay === 'article' ? C.accent : '#1f2937', opacity: articleLoading ? 0.55 : 1 }}
                >
                  {articleLoading
                    ? <svg style={{ width: '55%', height: '55%', animation: 'spin 1s linear infinite' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
                    : <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></svg>
                  }
                </button>}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Transcript / browser column */}
        <div ref={chatColRef} style={transcriptWrapperStyle}>

          {/* Completion toast — shown briefly after returning from a completed lesson */}
          {phase === PHASE.LIST && justCompletedLesson && (() => {
            // auto-dismiss after 4 s
            if (typeof window !== 'undefined') {
              setTimeout(() => setJustCompletedLesson(null), 4000)
            }
            return (
              <div style={{
                margin: '10px 12px 0',
                padding: '12px 16px',
                borderRadius: 14,
                background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
                boxShadow: '0 4px 18px rgba(13,148,136,0.35)',
                display: 'flex', alignItems: 'center', gap: 12,
                animation: 'fadeInDown 0.3s ease',
              }}>
                <span style={{ fontSize: 24, lineHeight: 1 }}>🎉</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: '#fff', fontWeight: 800, fontSize: 13, marginBottom: 2 }}>
                    Lesson completed!
                  </div>
                  <div style={{ color: '#ccfbf1', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {justCompletedLesson}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setJustCompletedLesson(null)}
                  style={{ background: 'none', border: 'none', color: '#99f6e4', fontSize: 18, cursor: 'pointer', padding: 0, lineHeight: 1 }}
                  aria-label="Dismiss"
                >×</button>
              </div>
            )
          })()}

          {/* Lesson browser (LIST phase only — STARTING phase handled separately below) */}
          {phase === PHASE.LIST && !offerResume && !listLoading && (
            <WebbLessonBrowser
              availableLessons={availableLessons}
              allOwnedLessons={allOwnedLessons}
              recentSessions={recentSessions}
              historyLessons={historyLessons}
              listTab={listTab}
              setListTab={setListTab}
              ownedFilters={ownedFilters}
              setOwnedFilters={setOwnedFilters}
              listError={listError}
              setListError={setListError}
              onStart={selectLesson}
              learnerName={learnerName.current}
              starting={false}
              webbCompletionMap={webbCompletionMap}
              listLoading={listLoading}
            />
          )}

          {/* Show prepared text during the recorded hello, otherwise keep the loading indicator. */}
          {phase === PHASE.STARTING && (
            <div style={{ flex: '1 1 0', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f9fafb' }}>
              {openingPreview ? <TeacherOpeningPreview text={openingPreview} onSkip={() => recordedWelcomeRef.current?.cancel()} /> : (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 7 }}>
                  <span style={{ fontSize: 24, lineHeight: 1 }} aria-hidden>&#128105;&#127995;&#8205;&#127979;</span>
                  <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: '4px 18px 18px 18px', padding: '10px 14px', boxShadow: '0 1px 3px rgba(0,0,0,0.09)' }}>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      {[0, 160, 320].map(d => (
                        <span key={d} style={{ display: 'block', width: 7, height: 7, borderRadius: '50%', background: '#9ca3af', animation: `webb-bounce 1s ease-in-out ${d}ms infinite` }} />
                      ))}
                    </div>
                  </div>
                </div>
                <span role="status" aria-live="polite" style={{ fontSize: 12, color: '#6b7280' }}>
                  {startupStatus || 'Preparing the lesson...'}
                </span>
              </div>
              )}
            </div>
          )}

          {/* Chat thread — iMessage-style bubbles */}
          {isChatting && (
            <div
              ref={transcriptRef}
              onTouchStart={() => { transcriptManualScrollRef.current = true }}
              onWheel={() => { transcriptManualScrollRef.current = true }}
              onScroll={(event) => { const el = event.currentTarget; if (el.scrollHeight - el.clientHeight - el.scrollTop <= 6) transcriptManualScrollRef.current = false }}
              data-ms-webb-transcript data-sonoma-transcript
              style={{
                flex: '1 1 0', minHeight: 0,
                overflowY: 'auto', overflowX: 'hidden',
                padding: keyboardCompact ? '8px 10px 6px' : '16px 12px 8px',
                display: 'flex', flexDirection: 'column', gap: keyboardCompact ? 6 : 8,
                background: '#f9fafb',
                WebkitOverflowScrolling: 'touch',
              }}
            >
              {transcript.map((msg, i) => {
                const isUser = msg.role === 'user'
                return (
                  <div key={i} style={{ display: 'flex', alignItems: 'flex-end', gap: keyboardCompact ? 6 : 7, flexDirection: isUser ? 'row-reverse' : 'row', padding: keyboardCompact ? 0 : '0 2px' }}>
                    {!isUser && (
                      <span style={{ fontSize: keyboardCompact ? 18 : 20, lineHeight: 1, flexShrink: 0, marginBottom: 1 }} aria-hidden>&#128105;&#127995;&#8205;&#127979;</span>
                    )}
                    <div style={{
                      maxWidth: keyboardCompact ? 'min(84%, 400px)' : 'min(78%, 360px)',
                      background: isUser ? C.accent : '#ffffff',
                      color: isUser ? '#ffffff' : C.text,
                      borderRadius: isUser ? '18px 18px 4px 18px' : '4px 18px 18px 18px',
                      padding: keyboardCompact ? '7px 10px' : '9px 13px',
                      fontSize: keyboardCompact ? 13.5 : 14, lineHeight: keyboardCompact ? 1.4 : 1.55,
                      wordBreak: 'break-word',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.09)',
                      border: isUser ? 'none' : '1px solid #e5e7eb',
                    }}>
                      {msg.momentIdx != null ? (
                        <>
                          {msg.text}
                          {' '}
                          <button
                            type="button"
                            onClick={() => { const m = videoMoments[msg.momentIdx]; if (m) playSegment(m.startSeconds, m.endSeconds) }}
                            title="Replay this moment in the video"
                            style={{
                              display: 'inline',
                              background: 'none', border: 'none',
                              padding: '0 1px', margin: 0,
                              cursor: 'pointer', fontSize: 12, fontWeight: 700,
                              color: '#0d9488',
                              fontFamily: 'inherit', verticalAlign: 'baseline',
                              lineHeight: 'inherit',
                            }}
                          >&#9654;</button>
                        </>
                      ) : msg.passageIdx != null ? (
                        <>
                          {msg.text}
                          {' '}
                          <button
                            type="button"
                            onClick={() => scrollToPassage(msg.passageIdx)}
                            title="Jump to this passage in the article"
                            style={{
                              display: 'inline',
                              background: 'none', border: 'none',
                              padding: '0 1px', margin: 0,
                              cursor: 'pointer', fontSize: 13,
                              color: '#0d9488', textDecoration: 'underline',
                              fontFamily: 'inherit', verticalAlign: 'baseline',
                              lineHeight: 'inherit',
                            }}
                          >&#128205;</button>
                        </>
                      ) : msg.text}
                    </div>
                    {!isUser && (
                      <button
                        type="button"
                        onClick={() => handleWebbLineHelp(msg, i)}
                        disabled={chatLoading}
                        aria-label="Repeat or rephrase this with Mrs. Webb"
                        title="Repeat or rephrase this"
                        style={{
                          flex: '0 0 auto',
                          border: '1px solid #d97706',
                          background: '#fffbeb',
                          color: '#92400e',
                          borderRadius: 8,
                          minWidth: 34,
                          height: 32,
                          padding: '0 8px',
                          cursor: chatLoading ? 'not-allowed' : 'pointer',
                          fontSize: 17,
                          lineHeight: 1,
                          marginBottom: 1,
                          opacity: chatLoading ? 0.55 : 1,
                        }}
                      >
                        {'\u{1F91A}'}
                      </button>
                    )}
                  </div>
                )
              })}
              {/* Typing indicator */}
              {chatLoading && (
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 7, padding: '0 2px' }}>
                  <span style={{ fontSize: 20, lineHeight: 1, flexShrink: 0, marginBottom: 1 }} aria-hidden>&#128105;&#127995;&#8205;&#127979;</span>
                  <div style={{ background: '#ffffff', border: '1px solid #e5e7eb', borderRadius: '4px 18px 18px 18px', padding: '10px 14px', boxShadow: '0 1px 3px rgba(0,0,0,0.09)' }}>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      {[0, 160, 320].map(d => (
                        <span key={d} style={{ display: 'block', width: 7, height: 7, borderRadius: '50%', background: '#9ca3af', animation: `webb-bounce 1s ease-in-out ${d}ms infinite` }} />
                      ))}
                    </div>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} style={{ height: 1 }} />
            </div>
          )}
        </div>
      </div>

      {/* Footer: normal chat input. Writing uses the isolated full-screen studio. */}
      {isChatting && !writingMode && (
        <div style={keyboardCompact ? { ...footerStyle, padding: '5px 8px', paddingBottom: 'calc(5px + env(safe-area-inset-bottom, 0px))' } : footerStyle}>
          {hasAllWritingReadyNotes(objectives, learnerNotes) && !essayMode && (
            <div style={{ marginBottom: keyboardCompact ? 5 : 10 }}>
              <button
                type="button"
                onClick={writingAllAccepted && essay ? () => setEssayMode(true) : handleStartWriting}
                disabled={writingStartBlocked}
                style={{
                  width: '100%',
                  background: writingStartBlocked ? '#e5e7eb' : '#0d9488',
                  color: writingStartBlocked ? '#9ca3af' : '#fff',
                  border: 'none',
                  borderRadius: keyboardCompact ? 8 : 10,
                  padding: keyboardCompact ? '8px 12px' : '10px 16px',
                  cursor: writingStartBlocked ? 'wait' : 'pointer',
                  fontWeight: 800,
                  fontSize: keyboardCompact ? 12.5 : 14,
                  fontFamily: 'inherit',
                }}
              >
                {writingStartBusy ? 'Preparing writing…' : writingAllAccepted ? 'View my essay' : 'Start writing from my research'}
              </button>
            </div>
          )}
          {webbStageRef.current === WEBB_SESSION_STAGES.RESEARCH && facilitatorNextPending && (
            <div data-webb-facilitator-next style={{ display: 'grid', justifyItems: 'center', gap: 8, padding: 12 }}>
              <button type="button" onClick={() => { void advanceWebbFacilitatorObjective() }}
                disabled={chatLoading || writingEvaluating || webbExecutionFencedRef.current}
                style={{ background: '#0d9488', color: '#fff', padding: '12px 28px',
                  border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 800,
                  cursor: chatLoading ? 'wait' : 'pointer' }}>Next</button>
              {facilitatorNextError && <p role="alert" style={{ color: '#fca5a5', margin: 0 }}>{facilitatorNextError}</p>}
            </div>
          )}
          {webbStageRef.current === WEBB_SESSION_STAGES.RESEARCH && !facilitatorNextPending && (
            <StudentInput
              onSend={sendMessage}
              onActivity={noteWebbLearnerActivity}
              loading={chatLoading || !!checkError}
              compact={keyboardCompact}
            />
          )}
        </div>
      )}

      {/* ── Portaled media overlay — position:fixed, moves between video/chat cols ── */}
      {isChatting && workVideoMenuOpen && workVideoChoices(mediaRows, workVideoUsed).length > 0 && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Choose approved work video" style={{ position: 'fixed', inset: 0, zIndex: 1800, background: 'rgba(15,23,42,.94)', color: '#fff', padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <strong>Approved work-time videos</strong>
          {workVideoChoices(mediaRows, workVideoUsed).map((resource) => <button key={resource.id} type="button" onClick={() => openApprovedWorkVideo(resource)} style={{ padding: 12, background: '#0d9488', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}>{resource.title}</button>)}
          <button type="button" onClick={() => setWorkVideoMenuOpen(false)}>Back</button>
        </div>, document.body
      )}
      {isChatting && mediaOverlay && overlayPanelStyle && createPortal(
        <div ref={mediaOverlayRef} style={overlayPanelStyle}>

          {/* Toolbar */}
          <div style={{ background: 'rgba(15,118,110,0.95)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', flexShrink: 0 }}>
            <span style={{ color: '#fff', fontSize: 11, fontWeight: 700, letterSpacing: 0.5 }}>
              {mediaOverlay === 'video' ? '\u25B6 VIDEO' : '\uD83D\uDCD6 ARTICLE'}
              {mediaOverlay === 'article' && articleResource?.source && (
                <span style={{ opacity: 0.75, fontWeight: 400, marginLeft: 4 }}>\u00B7 {articleResource.source}</span>
              )}
            </span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {/* Refresh */}
              <button type="button" onClick={() => refreshMedia(mediaOverlay)} disabled={refreshingMedia} title={mediaOverlay === 'video' ? 'Restart this video' : 'Next approved article'}
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 10px', fontSize: 16, cursor: refreshingMedia ? 'wait' : 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {refreshingMedia ? '\u2026' : '\u21BB'}
              </button>
              {/* Interpret: play key moments (video only) — magnifying glass icon only */}
              {mediaOverlay === 'video' && videoResource?.videoId && !videoResource?.unavailable && (
                <button type="button" onClick={() => setVideoSearchOpen(true)} title="Search lesson videos"
                  style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 8px', cursor: interpretingVideo ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {false
                    ? <svg style={{ width: 16, height: 16, animation: 'spin 1s linear infinite' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
                    : <svg style={{ width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/></svg>
                  }
                </button>
              )}
              {/* Interpret: find + highlight + read key passage (article only) — magnifying glass + plus icon only */}
              {mediaOverlay === 'article' && articleResource?.html && (
                <button type="button" onClick={interpretArticle} disabled={interpretingArticle} title="Key part — highlights key sentences"
                  style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 8px', cursor: interpretingArticle ? 'wait' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {interpretingArticle
                    ? <svg style={{ width: 16, height: 16, animation: 'spin 1s linear infinite' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
                    : <svg style={{ width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
                  }
                </button>
              )}
              {/* Move arrow — hidden in fullscreen */}
              {!mediaIsFullscreen && (
                <button type="button"
                  onClick={() => setMediaPos(p => p === 'video' ? 'chat' : 'video')}
                  title={mediaMoveToChat ? 'Move to conversation' : 'Move to video'}
                  style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 10px', fontSize: 16, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {arrowGlyph}
                </button>
              )}
              {/* Fullscreen toggle */}
              <button type="button" onClick={toggleMediaFullscreen} title={mediaIsFullscreen ? 'Exit fullscreen' : 'Full screen'}
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {mediaIsFullscreen
                  ? <svg style={{ width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="10" y1="14" x2="3" y2="21"/><line x1="21" y1="3" x2="14" y2="10"/></svg>
                  : <svg style={{ width: 16, height: 16 }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
                }
              </button>
              {/* Close */}
              <button type="button" onClick={() => setMediaOverlay(null)} title="Close"
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', borderRadius: 6, minWidth: 36, minHeight: 36, padding: '6px 10px', fontSize: 16, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {'\u2715'}
              </button>
            </div>
          </div>

          {/* Content */}
          <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>

            {/* ── VIDEO ── */}
            {mediaOverlay === 'video' && videoResource?.embedUrl && (
              <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#000' }}>
                <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                  <iframe
                    ref={videoIframeRef}
                    src={videoResource.embedUrl + '&origin=' + encodeURIComponent(window.location.origin)}
                    title={videoResource.title || 'Educational video'}
                    allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                    allowFullScreen
                    style={{ width: '100%', height: '100%', border: 'none' }}
                  />
                  {/* Intercept overlay — always blocks YouTube's native UI (links, recommendations).
                      Tapping anywhere on the video toggles play/pause. Uses a ref so the toggle
                      works even when iOS doesn't deliver IFrame API state-change messages. */}
                  {!videoEnded && (
                    <div
                      onClick={() => {
                        const wasPlaying = videoPlayingRef.current
                        videoPlayingRef.current = !wasPlaying
                        setVideoPlaying(!wasPlaying)
                        ytCmd(wasPlaying ? 'pauseVideo' : 'playVideo')
                      }}
                      style={{ position: 'absolute', inset: 0, zIndex: 1, background: 'transparent', cursor: 'pointer' }}
                      aria-label={videoPlaying ? 'Pause' : 'Play'}
                    />
                  )}
                  {videoEnded && (
                    <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, padding: 24, boxSizing: 'border-box' }}>
                      <div style={{ fontSize: 38 }}>&#127881;</div>
                      <div style={{ color: '#fff', fontSize: 16, fontWeight: 700, textAlign: 'center' }}>
                        Great job watching!<br/>
                        <span style={{ fontSize: 13, fontWeight: 400, color: '#9ca3af' }}>{videoResource.title}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button type="button" onClick={() => { setVideoEnded(false); ytCmd('seekTo', [0, true]); ytCmd('playVideo') }}
                          style={{ background: '#374151', border: 'none', color: '#fff', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                        >&#8635; Replay</button>
                        <button type="button" onClick={() => { setVideoEnded(false); refreshMedia('video') }} disabled={refreshingMedia}
                          style={{ background: C.accent, border: 'none', color: '#fff', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 600, cursor: refreshingMedia ? 'wait' : 'pointer', fontFamily: 'inherit' }}
                        >{refreshingMedia ? '\u2026' : '\u21BB Restart video'}</button>
                        <button type="button" onClick={() => setMediaOverlay(null)}
                          style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#9ca3af', borderRadius: 8, padding: '10px 20px', fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' }}
                        >&#10005; Close</button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Custom controls — replaces YouTube's native bar so children only see our UI */}
                {!videoEnded && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', background: '#111', flexShrink: 0, userSelect: 'none' }}>
                    <button type="button" onClick={() => {
                        const wasPlaying = videoPlayingRef.current
                        videoPlayingRef.current = !wasPlaying
                        setVideoPlaying(!wasPlaying)
                        ytCmd(wasPlaying ? 'pauseVideo' : 'playVideo')
                      }}
                      style={{ background: 'none', border: 'none', color: '#fff', fontSize: 18, cursor: 'pointer', padding: '2px 4px', lineHeight: 1 }}
                      title={videoPlaying ? 'Pause' : 'Play'}>{videoPlaying ? '\u23F8' : '\u25B6'}</button>
                    <span style={{ color: '#9ca3af', fontSize: 11, minWidth: 36, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatVideoTime(videoCurrentTime)}</span>
                    <input type="range" min={0} max={videoDuration || 100} value={videoCurrentTime} step={1}
                      onChange={e => { const t = Number(e.target.value); setVideoCurrentTime(t); ytCmd('seekTo', [t, true]) }}
                      style={{ flex: 1, accentColor: C.accent, cursor: 'pointer', height: 4 }} />
                    <span style={{ color: '#9ca3af', fontSize: 11, minWidth: 36, fontVariantNumeric: 'tabular-nums' }}>{formatVideoTime(videoDuration)}</span>
                    <button type="button" onClick={() => { videoVolumeMuted ? ytCmd('unMute') : ytCmd('mute'); setVideoVolumeMuted(m => !m) }}
                      style={{ background: 'none', border: 'none', color: '#fff', fontSize: 16, cursor: 'pointer', padding: '2px 4px', lineHeight: 1 }}
                      title={videoVolumeMuted ? 'Unmute' : 'Mute'}>{videoVolumeMuted ? '\uD83D\uDD07' : '\uD83D\uDD0A'}</button>
                  </div>
                )}
              </div>
            )}
            {/* Fallback: no YT key */}
            {mediaOverlay === 'video' && videoResource?.unavailable && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 14, padding: 20, background: '#0f0f0f', boxSizing: 'border-box', textAlign: 'center' }}>
                <svg viewBox="0 0 24 24" style={{ width: 44, height: 44 }} fill="none" stroke="#9ca3af" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12h8M12 8l4 4-4 4"/></svg>
                <div style={{ color: '#9ca3af', fontSize: 13, lineHeight: 1.6, maxWidth: 220 }}>Video not available right now.<br/>Tap <strong style={{ color: '#fff' }}>\u21BB</strong> above to try a different one.</div>
                <button type="button" onClick={() => refreshMedia('video')} disabled={refreshingMedia}
                  style={{ background: C.accent, border: 'none', color: '#fff', borderRadius: 6, padding: '8px 18px', fontSize: 13, fontWeight: 700, cursor: refreshingMedia ? 'wait' : 'pointer', fontFamily: 'inherit' }}>
                  {refreshingMedia ? '\u2026' : '\u21BB Try another'}
                </button>
              </div>
            )}

            {/* ── ARTICLE ── */}
            {mediaOverlay === 'article' && articleResource?.html && (
              <iframe key={articleKey} ref={articleIframeRef} srcDoc={articleResource.html} title={articleResource.title || 'Educational article'}
                sandbox="allow-same-origin allow-scripts" style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }} />
            )}
            {/* Loading: preload in-flight OR refresh in-progress */}
            {mediaOverlay === 'article' && (articleLoading || refreshingMedia) && !articleResource?.html && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, color: '#9ca3af', fontSize: 13, background: '#fff' }}>
                <svg viewBox="0 0 24 24" style={{ width: 32, height: 32, animation: 'spin 1s linear infinite' }} fill="none" stroke="#0d9488" strokeWidth="2"><circle cx="12" cy="12" r="9" strokeDasharray="28 8" /></svg>
                Finding an article&hellip;
              </div>
            )}
            {/* Fallback: no article (or failed html) and not currently loading */}
            {mediaOverlay === 'article' && !articleLoading && !refreshingMedia && !articleResource?.html && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 14, padding: 20, background: '#fff', boxSizing: 'border-box', textAlign: 'center' }}>
                <svg viewBox="0 0 24 24" style={{ width: 40, height: 40 }} fill="none" stroke="#d1d5db" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6 }}>Couldn&apos;t load the article.<br/>Tap below to try a different one.</div>
                <button type="button" onClick={() => refreshMedia('article')}
                  style={{ ...primaryBtn }}>
                  {'\u21BB'} Try another article
                </button>
              </div>
            )}
            {mediaOverlay === 'video' && !videoResource && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#9ca3af', fontSize: 13 }}>{'Generating\u2026'}</div>
            )}
          </div>
        </div>,
        document.body
      )}

      {isChatting && videoSearchOpen && currentWebbLessonKey && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Search videos and request permission" style={{ position: 'fixed', inset: 0, zIndex: 2200, background: 'rgba(15,23,42,.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
          <div style={{ width: 'min(720px, 96vw)', maxHeight: '90vh', overflow: 'auto', borderRadius: 14 }}>
            <WebbVideoSearch learnerId={routeLearnerId || learnerId || ''} lessonKey={currentWebbLessonKey} lesson={selectedLesson} approvedRows={mediaRows} onApproved={setMediaRows} onClose={() => setVideoSearchOpen(false)} />
          </div>
        </div>, document.body
      )}

      {/* ── Settings overlay (tabbed: Settings | Article) ───────────── */}
      {showSourceSettings && createPortal(
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1001,
            background: 'rgba(0,0,0,0.7)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setShowSourceSettings(false)}
        >
          <div
            style={{
              background: '#0f172a',
              borderRadius: 18,
              width: 'min(92vw, 380px)',
              boxShadow: '0 12px 48px rgba(0,0,0,0.6), 0 0 0 2px #0d9488',
              overflow: 'hidden',
              display: 'flex', flexDirection: 'column',
              maxHeight: '80dvh',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px 10px', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
              <div style={{ color: '#0d9488', fontWeight: 800, fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase' }}>Settings</div>
              <button type="button" onClick={() => setShowSourceSettings(false)}
                style={{ background: 'rgba(255,255,255,0.08)', border: 'none', color: '#94a3b8', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', display: 'grid', placeItems: 'center', fontSize: 18, fontFamily: 'inherit' }}
                aria-label="Close">&#215;</button>
            </div>
            {/* Tabs */}
            <div style={{ display: 'flex', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
              {['settings', 'article'].map(tab => (
                <button key={tab} type="button"
                  onClick={() => setSettingsTab(tab)}
                  style={{
                    flex: 1, background: 'none', border: 'none', cursor: 'pointer',
                    padding: '10px 0',
                    fontSize: 13, fontWeight: 700, fontFamily: 'inherit',
                    color: settingsTab === tab ? '#0d9488' : '#475569',
                    borderBottom: `2px solid ${settingsTab === tab ? '#0d9488' : 'transparent'}`,
                    textTransform: 'capitalize',
                    transition: 'color 0.15s',
                  }}
                >{tab === 'settings' ? 'Settings' : 'Article'}</button>
              ))}
            </div>
            {/* Tab body */}
            <div style={{ overflowY: 'auto' }}>
              {settingsTab === 'settings' && (
                <div>
                  {/* Restart Lesson */}
                  <div style={{ padding: '16px 20px', borderBottom: '1px solid #1e293b' }}>
                    <div style={{ color: '#e2e8f0', fontSize: 14, fontWeight: 700, marginBottom: 4 }}>Restart Lesson</div>
                    <div style={{ color: '#64748b', fontSize: 12, lineHeight: 1.5, marginBottom: 12 }}>Go back to the lesson list and start fresh. Your current conversation will be cleared.</div>
                    <button type="button"
                      onClick={() => {
                        setShowSourceSettings(false)
                        const k = snapKey(selectedLesson)
                        try { if (k) localStorage.removeItem(k) } catch {}
                        handleBack()
                      }}
                      style={{
                        background: '#be123c', color: '#fff', border: 'none',
                        borderRadius: 8, padding: '8px 18px', cursor: 'pointer',
                        fontWeight: 700, fontSize: 13, fontFamily: 'inherit',
                      }}
                    >↺ Restart Lesson</button>
                  </div>
                </div>
              )}
              {settingsTab === 'article' && (
                <div>
                  {/* Source list */}
                  {[
                    { id: 'simple-wikipedia', label: 'Simple Wikipedia', note: 'Simple English — always works' },
                    { id: 'wikipedia',        label: 'Wikipedia',        note: 'Full English encyclopedia' },
                    { id: 'kiddle',          label: 'Kiddle',           note: 'Kid-safe encyclopedia' },
                    { id: 'ducksters',       label: 'Ducksters',        note: 'Kid-focused history & science' },
                    { id: 'wikijunior',      label: 'Wikijunior',       note: 'Wikibooks for young readers' },
                  ].map(src => {
                    const checked = articleSources.includes(src.id)
                    const toggle = () => {
                      setArticleSources(prev => {
                        const next = checked
                          ? prev.filter(id => id !== src.id)
                          : [...prev, src.id]
                        const safe = next.length ? next : [src.id]
                        try { localStorage.setItem('webb_article_sources', JSON.stringify(safe)) } catch {}
                        return safe
                      })
                    }
                    return (
                      <div key={src.id} style={{
                        display: 'flex', alignItems: 'center', gap: 14,
                        padding: '13px 20px',
                        borderBottom: '1px solid #1e293b',
                        cursor: 'pointer',
                      }} onClick={toggle}>
                        <div style={{
                          width: 20, height: 20, borderRadius: 5, flexShrink: 0,
                          background: checked ? '#0d9488' : 'transparent',
                          border: `2px solid ${checked ? '#0d9488' : '#475569'}`,
                          display: 'grid', placeItems: 'center', transition: 'all 0.15s',
                        }}>
                          {checked && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>}
                        </div>
                        <div>
                          <div style={{ color: checked ? '#e2e8f0' : '#64748b', fontSize: 14, fontWeight: 600, transition: 'color 0.15s' }}>{src.label}</div>
                          <div style={{ color: '#475569', fontSize: 11, marginTop: 1 }}>{src.note}</div>
                        </div>
                      </div>
                    )
                  })}
                  <div style={{ padding: '12px 20px', color: '#475569', fontSize: 11, lineHeight: 1.5 }}>
                    Selected sources are tried in random order when you tap ↻ refresh on the article.
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── Resume / Restart overlay ─────────────────────────────────── */}
      {offerResume && createPortal(
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1200,
          background: 'rgba(0,0,0,0.75)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 20,
        }}>
          <div style={{
            background: '#0f172a',
            borderRadius: 18,
            width: 'min(92vw, 360px)',
            boxShadow: '0 12px 48px rgba(0,0,0,0.6), 0 0 0 2px #0d9488',
            padding: '28px 24px',
            textAlign: 'center',
          }} aria-busy={resumeBusy}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>👋</div>
            <div style={{ color: '#e2e8f0', fontWeight: 800, fontSize: 18, marginBottom: 8 }}>Welcome back!</div>
            <div style={{ color: '#94a3b8', fontSize: 14, lineHeight: 1.6, marginBottom: 24 }}>
              You were in the middle of{selectedLesson?.title ? <> <span style={{ color: '#e2e8f0', fontWeight: 600 }}>&ldquo;{selectedLesson.title}&rdquo;</span></> : ' a lesson'} with Mrs. Webb.<br/>
              {resumeBusy ? 'Restoring your lesson now…' : 'Would you like to pick up where you left off?'}
            </div>
            {pageError ? <p role="alert" style={{ color: '#fca5a5', marginBottom: 12 }}>{pageError}</p> : null}
            {resumingAfterRefresh ? <div role="status" style={{ color: '#94a3b8' }}>Resuming lesson...</div> : (
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
              <button type="button" onClick={() => handleResume()} disabled={resumeBusy}
                style={{
                  flex: 1, background: '#0d9488', color: '#fff', border: 'none',
                  borderRadius: 10, padding: '11px 0', cursor: resumeBusy ? 'wait' : 'pointer',
                  fontWeight: 800, fontSize: 15, fontFamily: 'inherit', opacity: resumeBusy ? 0.78 : 1,
                }}
              >{resumeBusy ? 'Resuming…' : '▶ Resume'}</button>
              <button type="button" onClick={handleRestartFromPrompt} disabled={resumeBusy}
                style={{
                  flex: 1, background: 'rgba(255,255,255,0.07)', color: '#94a3b8',
                  border: '1px solid #334155',
                  borderRadius: 10, padding: '11px 0', cursor: resumeBusy ? 'wait' : 'pointer',
                  fontWeight: 700, fontSize: 15, fontFamily: 'inherit', opacity: resumeBusy ? 0.55 : 1,
                }}
              >↺ Restart</button>
            </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {/* ── Objective tablet toast ──────────────────────────────────── */}
      <FacilitatorOverrideModal
        open={webbStallOverrideOpen}
        onClose={() => setWebbStallOverrideOpen(false)}
        teacher="Mrs. Webb" targetType="stall"
        targets={(webbWorkReward?.stalls || [])
          .filter(row => !(webbWorkReward?.corrections || []).some(c => c.turnId === row.turnId))
          .map(row => ({ id: row.turnId, text: `${row.stage || 'Lesson'} response stall at ${Math.floor(row.elapsedSeconds / 60)}m ${row.elapsedSeconds % 60}s` }))}
        onOutcome={(_index, row, { feedback }) => {
          const current = webbWorkRewardRef.current
          const next = correctWorkTimerStall(current, row?.id, feedback)
          if (!next || next === current) return false
          commitWebbWorkReward(next)
          emitWebbPacingEvent('facilitator_stall_corrected', `turn:${row.id}:stall-correction`, {
            turnId: row.id, metadata: { reason: feedback },
          })
          return true
        }}
      />
      <FacilitatorOverrideModal
        open={webbUniversalOverride >= 0 && showObjectives}
        onClose={() => setWebbUniversalOverride(-1)} teacher="Mrs. Webb"
        selectedIndex={Math.max(0, webbUniversalOverride)}
        targets={objectives.map((text, i) => ({ id: `webb-goal-${i}`, text,
          completed: understoodObj.includes(i), source: learningState.facilitatorOverrides?.[i] ? 'facilitator' : 'ai',
        }))}
        onOutcome={facilitatorFulfillWebbObjective} busy={objectiveOverrideBusy}
      />      {activeWebbResearchQuestion && !chatLoading && !webbQuestionOverrideOpen && (
        <button type="button" onClick={() => { skipTTS(); setWebbQuestionOverrideOpen(true) }}
          style={{ position: 'fixed', right: 12, top: 82, zIndex: 2000,
            border: '1px solid #64748b', borderRadius: 8, padding: '8px 10px',
            background: '#0f172a', color: '#fff', fontSize: 12, fontWeight: 700 }}>
          Facilitator: question
        </button>
      )}
      <FacilitatorOverrideModal
        open={webbQuestionOverrideOpen && Boolean(activeWebbResearchQuestion)}
        onClose={() => setWebbQuestionOverrideOpen(false)} teacher="Mrs. Webb" targetType="question"
        targets={activeWebbResearchQuestion ? [activeWebbResearchQuestion] : []}
        onRegenerate={regenerateWebbResearchQuestion} busy={chatLoading || writingEvaluating}
      />      {showObjectives && createPortal(
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 12000,
            background: 'rgba(0,0,0,0.65)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => closeObjectivesPanel()}
        >
          <div
            style={{
              background: '#0f172a',
              borderRadius: 18,
              width: 'min(92vw, 400px)',
              maxHeight: '80dvh',
              display: 'flex', flexDirection: 'column',
              boxShadow: '0 12px 48px rgba(0,0,0,0.6), 0 0 0 2px #0d9488',
              overflow: 'hidden',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Panel header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '16px 20px 12px',
              borderBottom: '1px solid #1e293b',
            }}>
              <div>
                <div style={{ color: '#0d9488', fontWeight: 800, fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 2 }}>Learning Goals</div>
                <div style={{ color: '#94a3b8', fontSize: 12 }}>{understoodCount} of {objectives.length} understood; {writingReadyCount} notes saved</div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                {/* Gear button — settings */}
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); setSettingsTab('settings'); setShowSourceSettings(true) }}
                  title="Settings"
                  style={{
                    background: 'rgba(255,255,255,0.08)', border: 'none', color: '#94a3b8',
                    borderRadius: 8, width: 32, height: 32, cursor: 'pointer',
                    display: 'grid', placeItems: 'center',
                  }}
                  aria-label="Settings"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3"/>
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => closeObjectivesPanel()}
                  style={{
                    background: 'rgba(255,255,255,0.08)', border: 'none', color: '#94a3b8',
                    borderRadius: 8, width: 32, height: 32, cursor: 'pointer',
                    display: 'grid', placeItems: 'center', fontSize: 18, fontFamily: 'inherit',
                  }}
                  aria-label="Close"
                >&#215;</button>
              </div>
            </div>
            {/* Progress bar */}
            <div style={{ height: 4, background: '#1e293b', flexShrink: 0 }}>
              <div style={{
                height: '100%',
                width: `${objectives.length ? (understoodCount / objectives.length) * 100 : 0}%`,
                background: '#0d9488',
                transition: 'width 0.4s ease',
                borderRadius: '0 2px 2px 0',
              }} />
            </div>
            {/* Objectives list — accordion */}
            <div style={{ overflowY: 'auto', padding: '8px 0 16px' }}>
              {objectiveOverrideError && <div role='alert' style={{ padding: '8px 20px', color: '#fca5a5' }}>{objectiveOverrideError}</div>}
              {objectives.map((obj, i) => {
                const noteReady = isWritingReadyNote(learnerNotes[i])
                const done = understoodObj.includes(i)
                const learnerText = done ? obj : (objectiveClues[i] || `Goal ${i + 1}`)
                const open = expandedObj === i
                return (
                  <div key={i} style={{ borderBottom: '1px solid #1e293b' }}>
                    {/* Header row */}
                    <button
                      type="button"
                      onClick={() => setWebbUniversalOverride(i)}
                      style={{
                        width: '100%', background: 'none', border: 'none', cursor: 'pointer',
                        display: 'flex', alignItems: 'flex-start', gap: 10,
                        padding: '11px 20px',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 15, flexShrink: 0, marginTop: 1 }}>{done ? '✅' : '⬜'}</span>
                      <span style={{
                        color: done ? '#e2e8f0' : '#64748b',
                        fontSize: 13, lineHeight: 1.5, flex: 1,
                        transition: 'color 0.3s',
                      }}>{learnerText}</span>
                      <span style={{ color: '#475569', fontSize: 11, flexShrink: 0, marginTop: 2 }}>{open ? '▲' : '▼'}</span>
                    </button>
                    {learningState.facilitatorOverrides?.[i] && (
                      <div style={{ padding: '0 20px 10px 46px', color: '#cbd5e1', fontSize: 12 }}>
                        Fulfilled by facilitator. A research note may still be needed for writing.
                      </div>
                    )}                    {/* Expanded content */}
                    {open && (
                      <div style={{ padding: '0 20px 14px', paddingLeft: 46 }}>
                        {noteReady ? (
                          <blockquote style={{
                            margin: 0,
                            borderLeft: '3px solid #0d9488',
                            paddingLeft: 12,
                            color: '#94a3b8',
                            fontStyle: 'italic',
                            fontSize: 13,
                            lineHeight: 1.6,
                          }}>
                            &ldquo;{learnerNotes[i].text}&rdquo;
                          </blockquote>
                        ) : done ? (
                          <p style={{ color: '#94a3b8', fontSize: 13 }}>You already showed this. Your note needs recovery, not another comprehension answer.</p>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startResearch(i)}
                            style={{
                              background: '#0d9488', color: '#fff', border: 'none',
                              borderRadius: 8, padding: '7px 16px', cursor: 'pointer',
                              fontWeight: 700, fontSize: 13, fontFamily: 'inherit',
                            }}
                          >
                            📚 Research
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              {/* Composition unlocks only when every objective has a source-verified learner note. */}
              {hasAllWritingReadyNotes(objectives, learnerNotes) && !writingMode && (
                <div style={{ padding: '16px 20px 4px' }}>
                  <button
                    type="button"
                    onClick={writingAllAccepted && essay ? () => setEssayMode(true) : handleStartWriting}
                    disabled={writingStartBlocked}
                    style={{
                      width: '100%', background: writingStartBlocked ? '#1e293b' : '#0d9488',
                      color: '#fff', border: 'none', borderRadius: 10,
                      padding: '11px 20px', cursor: writingStartBlocked ? 'wait' : 'pointer',
                      fontWeight: 800, fontSize: 14, fontFamily: 'inherit',
                    }}
                  >
                    {writingStartBusy ? 'Preparing writing…' : writingAllAccepted ? 'View my essay' : 'Start writing from my research'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      <WebbWritingStudio
        open={isChatting && (writingMode || essayMode)}
        subphase={essayMode ? WEBB_WRITING_SUBPHASES.COMMITTED : writingSubphase}
        note={currentWritingNote}
        objective={currentWritingObjective}
        objectivePrompt={currentWritingObjectivePrompt}
        objectivePromptCaptured={currentWritingObjectivePromptCaptured}
        writingGoal={!!currentWritingGoal}
        slot={essayMode ? null : currentWritingSlot}
        sourceNotes={essayMode ? [] : (currentWritingSource.notes || [])}
        lessonTitle={selectedLesson?.title || ''}
        lessonBlurb={selectedLesson?.blurb || selectedLesson?.description || ''}
        draft={writingDraft}
        previousAttempt={latestWritingAttempt(writingAttempts, writingIndex)}
        acceptedSentences={acceptedSentences}
        activeIndex={essayMode ? -1 : writingIndex}
        totalSentences={writingUnitCount}
        guidance={writingGuidance}
        evaluating={writingEvaluating}
        transitionBusy={writingTransitionBusy}
        playtimeDue={writingMidpointTransitionDue}
        finalView={essayMode}
        onCloseFinal={() => setEssayMode(false)}
        onCompleteLesson={handleCompleteLesson}
        completionState={completionState}
        completionError={completionError}
        lessonCompleted={!!webbCompletionMap?.[selectedLesson?.lessonKey || selectedLesson?.lesson_id || selectedLesson?.id]?.completed}
        storageWarning={storageError}
        onLearnerActivity={noteWebbLearnerActivity}
        onDraftChange={setWritingDraft}
        onSubmit={submitWritingAttempt}
        onBlankComplete={handleWritingBlankComplete}
        onNextSentence={handleNextWritingSentence}
        isLastSentence={writingAllAccepted}
      />

      {newlySavedNote && createPortal(
        <div role="status" aria-live="polite" style={{
          position: 'fixed',
          bottom: 80, left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 999,
          width: 'min(88vw, 360px)',
          animation: 'webb-tablet-in 0.35s cubic-bezier(0.34,1.56,0.64,1) forwards',
          pointerEvents: 'none',
        }}>
          {/* tablet frame */}
          <div style={{
            background: '#1a1a2e',
            borderRadius: 22,
            padding: '6px 8px 10px',
            boxShadow: '0 8px 40px rgba(0,0,0,0.55), 0 0 0 2px #0d9488',
          }}>
            {/* camera notch */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 6 }}>
              <div style={{ width: 40, height: 6, borderRadius: 3, background: '#2d2d4e' }} />
            </div>
            {/* screen area */}
            <div style={{
              background: '#0f172a',
              borderRadius: 14,
              padding: '18px 20px 16px',
              border: '1px solid #1e40af',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <span style={{ fontSize: 22 }}>✅</span>
                <span style={{ color: '#0d9488', fontWeight: 800, fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase' }}>Goal achieved &middot; Note saved</span>
              </div>
              <p style={{
                color: '#e2e8f0', fontSize: 13, lineHeight: 1.6,
                margin: 0, fontStyle: 'italic',
              }}>“{(newlySavedNote.notes || [newlySavedNote]).map(note => note.objective || objectives[note.idx] || '').filter(Boolean).join(' / ')}”</p>
              {/* completed tally */}
              <div style={{ marginTop: 12, display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {objectives.map((_, i) => (
                  <div key={i} style={{
                    width: 10, height: 10, borderRadius: '50%',
                    background: understoodObj.includes(i) ? '#0d9488' : '#374151',
                    transition: 'background 0.3s',
                  }} />
                ))}
              </div>
            </div>
            {/* home button row */}
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
              <div style={{ width: 28, height: 28, borderRadius: '50%', border: '2px solid #374151', background: '#1a1a2e' }} />
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

// ── Shared styles ─────────────────────────────────────────────────────────────
const overlayBtnStyle = {
  background: '#1f2937', color: '#fff', border: 'none',
  width: 'clamp(34px, 6.2vw, 52px)', height: 'clamp(34px, 6.2vw, 52px)',
  display: 'grid', placeItems: 'center',
  borderRadius: '50%', cursor: 'pointer',
  boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
  transition: 'background 0.2s',
}

const primaryBtn = {
  background: '#0d9488', color: '#fff', border: 'none',
  borderRadius: 8, padding: '10px 20px',
  fontSize: 14, fontWeight: 700, cursor: 'pointer',
  fontFamily: 'inherit',
}

const headerBtn = {
  background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.35)',
  color: '#fff', borderRadius: 8, padding: '6px 14px',
  fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
}

const footerStyle = {
  flexShrink: 0, background: '#fff',
  borderTop: '1px solid #e5e7eb',
  padding: '10px 16px',
  paddingBottom: 'calc(10px + env(safe-area-inset-bottom, 0px))',
}

// ── WebbLessonBrowser ─────────────────────────────────────────────────────────
export default function WebbPage() {
  return (
    <Suspense fallback={<div style={{ minHeight: '100vh', background: '#f8fafc' }} />}>
      <WebbPageInner />
    </Suspense>
  )
}

function WebbLessonBrowser({
  availableLessons, allOwnedLessons, recentSessions, historyLessons,
  listTab, setListTab, ownedFilters, setOwnedFilters,
  listError, setListError, onStart, learnerName, starting = false,
  webbCompletionMap = {}, listLoading = false,
}) {
  const getLk = l => l.lessonKey || l.lesson_id || `${l.subject || 'general'}/${l.file || ''}`

  const mergedMap = new Map(allOwnedLessons.map(l => [getLk(l), l]))
  Object.entries(historyLessons).forEach(([k, l]) => { if (!mergedMap.has(k)) mergedMap.set(k, l) })

  const completedKeys = new Set(recentSessions.map(s => s.lesson_id))
  const activeList = availableLessons.filter(l => !completedKeys.has(getLk(l)))
  const recentList = recentSessions.map(s => ({ session: s, lesson: mergedMap.get(s.lesson_id) }))

  const fullOwnedLessons = [...mergedMap.values()]
  const allSubjects = [...new Set(fullOwnedLessons.map(l => l.subject).filter(s => s && s !== 'generated'))].sort()
  const allGrades = [...new Set(fullOwnedLessons.map(l => l.grade).filter(v => v != null))].sort((a, b) => Number(a) - Number(b))
  const ownedList = fullOwnedLessons.filter(l => {
    if (ownedFilters.subject && l.subject !== ownedFilters.subject) return false
    if (ownedFilters.grade && String(l.grade) !== ownedFilters.grade) return false
    return true
  })

  const tabStyle = active => ({
    background: active ? C.accent : 'transparent',
    color: active ? '#fff' : C.muted,
    border: `1.5px solid ${active ? C.accent : C.border}`,
    borderRadius: 8, padding: '6px 16px',
    fontSize: 12, fontWeight: 700, cursor: 'pointer',
    fontFamily: 'inherit', letterSpacing: 0.5, transition: 'all 0.15s',
  })

  const LessonCard = ({ lesson, dateLabel }) => {
    const lk = getLk(lesson)
    const done = completedKeys.has(lk)
    const webbDone = !!(webbCompletionMap[lk]?.completed)
    const subjectLabel = (lesson.subject || '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
    const gradeLabel = lesson.grade ? `Grade ${lesson.grade}` : ''
    const diffLabel = lesson.difficulty ? lesson.difficulty.charAt(0).toUpperCase() + lesson.difficulty.slice(1) : ''
    return (
      <button
        type="button"
        onClick={() => onStart(lesson)}
        style={{
          background: '#fff', borderRadius: 12,
          border: `1.5px solid ${webbDone ? C.accent : done ? C.success : C.border}`,
          padding: '14px 16px', textAlign: 'left',
          cursor: 'pointer', display: 'flex', alignItems: 'center',
          justifyContent: 'space-between', gap: 12, width: '100%',
          boxShadow: '0 1px 4px rgba(0,0,0,0.06)', fontFamily: 'inherit',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ color: C.text, fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
            {webbDone && <span style={{ marginRight: 6 }}>👩🏻‍🏫</span>}
            {!webbDone && done && <span style={{ color: C.success, marginRight: 6 }}>&#10003;</span>}
            {lesson.title || lk}
          </div>
          <div style={{ color: C.muted, fontSize: 12 }}>
            {[subjectLabel, gradeLabel, diffLabel].filter(Boolean).join(' \u00b7 ')}
            {webbDone && <span style={{ color: C.accent, marginLeft: 8 }}>Essay complete</span>}
            {!webbDone && done && <span style={{ color: C.success, marginLeft: 8 }}>Completed</span>}
            {dateLabel && <span style={{ marginLeft: 8 }}>{dateLabel}</span>}
          </div>
        </div>
        <div style={{ color: C.accent, fontWeight: 800, fontSize: 20, flexShrink: 0 }}>&#9654;</div>
      </button>
    )
  }

  const RecentRow = ({ session, lesson }) => {
    const dateLabel = session.ended_at
      ? new Date(session.ended_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
      : ''
    if (lesson) return <LessonCard lesson={lesson} dateLabel={dateLabel} />
    return (
      <div style={{ background: '#f9fafb', border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '14px 16px', opacity: 0.6 }}>
        <div style={{ color: C.muted, fontSize: 13 }}>{session.lesson_id || '\u2014'}</div>
        {dateLabel && <div style={{ color: C.muted, fontSize: 11, marginTop: 4 }}>{dateLabel}</div>}
      </div>
    )
  }

  return (
    <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
      {/* Starting overlay */}
      {starting && (
        <div style={{ position: 'absolute', inset: 0, background: 'rgba(255,255,255,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}>
          <div style={{ color: C.accentDark, fontSize: 14, fontWeight: 600 }}>Starting lesson&hellip;</div>
        </div>
      )}

      {/* Controls strip */}
      <div style={{ flexShrink: 0, padding: '14px 14px 0', maxWidth: 680, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 800, color: C.accentDark, fontSize: 15 }}>
            {learnerName ? `Hi, ${learnerName}! \uD83D\uDC4B` : 'Welcome to Mrs. Webb!'}
          </div>
          <div style={{ color: C.muted, fontSize: 12, marginTop: 2 }}>Choose a lesson to begin chatting.</div>
        </div>

        {listError && (
          <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '8px 12px', marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <span style={{ color: C.danger, fontSize: 12 }}>{listError}</span>
            <button type="button" onClick={() => setListError('')} style={{ background: 'none', border: 'none', color: C.muted, cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0 }}>&#10005;</button>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" style={tabStyle(listTab === 'active')} onClick={() => setListTab('active')}>ACTIVE</button>
          <button type="button" style={tabStyle(listTab === 'recent')} onClick={() => setListTab('recent')}>
            RECENT{recentList.length > 0 ? ` (${recentList.length})` : ''}
          </button>
          <button type="button" style={tabStyle(listTab === 'owned')} onClick={() => setListTab('owned')}>
            OWNED{mergedMap.size > 0 ? ` (${mergedMap.size})` : ''}
          </button>
        </div>

        {listTab === 'owned' && (
          <div style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <select value={ownedFilters.subject} onChange={e => setOwnedFilters(f => ({ ...f, subject: e.target.value }))}
                style={{ background: '#fff', color: ownedFilters.subject ? C.text : C.muted, border: `1.5px solid ${C.border}`, borderRadius: 6, padding: '4px 8px', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                <option value=''>ALL SUBJECTS</option>
                {allSubjects.map(s => <option key={s} value={s}>{s.replace(/-/g, ' ').toUpperCase()}</option>)}
              </select>
              <select value={ownedFilters.grade} onChange={e => setOwnedFilters(f => ({ ...f, grade: e.target.value }))}
                style={{ background: '#fff', color: ownedFilters.grade ? C.text : C.muted, border: `1.5px solid ${C.border}`, borderRadius: 6, padding: '4px 8px', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                <option value=''>ALL GRADES</option>
                {allGrades.map(g => <option key={g} value={String(g)}>GRADE {g}</option>)}
              </select>
              {(ownedFilters.subject || ownedFilters.grade) && (
                <button type="button" onClick={() => setOwnedFilters({ subject: '', grade: '' })}
                  style={{ background: 'none', border: `1.5px solid ${C.border}`, borderRadius: 6, color: C.muted, fontSize: 12, cursor: 'pointer', padding: '4px 8px', fontFamily: 'inherit' }}>
                  &#10005; CLEAR
                </button>
              )}
            </div>
            {mergedMap.size > 0 && <div style={{ color: C.muted, fontSize: 11 }}>{ownedList.length} of {mergedMap.size} lessons</div>}
          </div>
        )}
      </div>

      {/* Scrollable list */}
      <div style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', padding: '12px 14px 24px', maxWidth: 680, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
        {listTab === 'active' && (
          listLoading
            ? (
              <div style={{ textAlign: 'center', marginTop: 48, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                <svg style={{ width: 28, height: 28, animation: 'spin 0.9s linear infinite', color: C.accent }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <circle cx="12" cy="12" r="9" strokeDasharray="28 8" />
                </svg>
                <span style={{ color: C.muted, fontSize: 13 }}>Loading lessons&hellip;</span>
              </div>
            )
            : availableLessons.length === 0
            ? <div style={{ textAlign: 'center', marginTop: 40, color: C.muted, fontSize: 14 }}>No lessons available yet.</div>
            : activeList.length === 0
              ? <div style={{ textAlign: 'center', marginTop: 40, color: C.success, fontSize: 14 }}>All lessons completed! Check RECENT or OWNED. &#10003;</div>
              : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ color: C.muted, fontSize: 11, letterSpacing: 1, marginBottom: 4 }}>{activeList.length} LESSON{activeList.length !== 1 ? 'S' : ''} AVAILABLE</div>
                  {activeList.map((l, i) => <LessonCard key={getLk(l) || i} lesson={l} />)}
                </div>
        )}
        {listTab === 'recent' && (
          recentList.length === 0
            ? <div style={{ textAlign: 'center', marginTop: 40, color: C.muted, fontSize: 14 }}>No completed lessons yet.</div>
            : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ color: C.muted, fontSize: 11, letterSpacing: 1, marginBottom: 4 }}>{recentList.length} COMPLETED LESSON{recentList.length !== 1 ? 'S' : ''}</div>
                {recentList.map((r, i) => <RecentRow key={r.session.id || i} session={r.session} lesson={r.lesson} />)}
              </div>
        )}
        {listTab === 'owned' && (
          ownedList.length === 0
            ? <div style={{ textAlign: 'center', marginTop: 40, color: C.muted, fontSize: 14 }}>NO LESSONS MATCH FILTERS</div>
            : <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {ownedList.map((l, i) => <LessonCard key={getLk(l) || i} lesson={l} />)}
              </div>
        )}
      </div>
    </div>
  )
}

// ── StudentInput ──────────────────────────────────────────────────────────────
function StudentInput({ onSend, onActivity, loading, compact = false }) {
  const sonomaKeyboard = useSonomaKeyboard()
  const [value, setValue] = useState('')
  const ref = useRef(null)

  useEffect(() => {
    if (!loading && shouldAutoFocusTextInput()) ref.current?.focus({ preventScroll: true })
  }, [loading])

  function submit() {
    const t = value.trim()
    if (!t || loading) return
    onSend(t)
    setValue('')
  }

  return (
    <div style={{ display: 'flex', gap: compact ? 5 : 8, width: '100%', alignItems: 'flex-end' }}>
      <WebbDictationButton
        disabled={loading}
        compact={compact}
        onBeforeRecord={() => ref.current?.blur()}
        onActivity={onActivity}
        onTranscript={text => {
          setValue(current => [current.trim(), text].filter(Boolean).join(' ').slice(0, 400))
        }}
      />
      <textarea
        ref={ref}
        data-sonoma-input
        inputMode="none"
        onPointerDown={(event) => sonomaKeyboard.open({ ref: { current: event.currentTarget }, layout: 'text', theme: { label: 'Mrs. Webb Keyboard', accent: '#0d9488', background: '#e4f2f0' }, onChange: (next) => { onActivity?.(); setValue(next.slice(0, 400)) } })}
        rows={compact ? 1 : 2}
        value={value}
        disabled={loading}
        onChange={e => {
          onActivity?.()
          setValue(e.target.value.slice(0, 400))
        }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }}
        placeholder={loading ? 'Mrs. Webb is thinking\u2026' : 'Type a message\u2026'}
        aria-label="Chat with Mrs. Webb"
        style={{
          flex: 1, border: `1.5px solid ${C.border}`, borderRadius: 10,
          padding: compact ? '5px 8px' : '8px 12px', fontSize: 16, resize: 'none', outline: 'none',
          minHeight: compact ? 34 : 'auto', maxHeight: compact ? 38 : 'none', lineHeight: compact ? 1.15 : 1.35,
          fontFamily: 'inherit', background: loading ? '#f9fafb' : '#fff',
          color: C.text, WebkitAppearance: 'none',
        }}
      />
      <button
        type="button"
        data-sonoma-submit onClick={submit}
        disabled={loading || !value.trim()}
        style={{
          ...primaryBtn,
          opacity: (loading || !value.trim()) ? 0.5 : 1,
          cursor: (loading || !value.trim()) ? 'not-allowed' : 'pointer',
          padding: compact ? '6px 10px' : '10px 16px', alignSelf: 'stretch',
          display: 'flex', alignItems: 'center',
        }}
      >
        {loading ? '\u2026' : '\u2192'}
      </button>
    </div>
  )
}
