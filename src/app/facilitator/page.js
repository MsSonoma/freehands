'use client'

import { fetchForecastJson } from '@/app/lib/syllabus/forecastClient.mjs'
import { syllabusRecoveryGuidance } from '@/app/lib/syllabus/recoveryGuidance.mjs'
import { isCurrentLearnerSnapshot, resolveSyllabusSelection, lessonMutationBlockReason } from '@/app/lib/syllabus/interactionState.mjs'

import { forecastCarryLessonKey, proposalForLesson } from '@/app/lib/syllabus/lessonGenerationState.mjs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAccessControl } from '@/app/hooks/useAccessControl'
import GatedOverlay from '@/app/components/GatedOverlay'
import SyllabusDocument from '@/app/components/syllabus/SyllabusDocument'
import { getSupabaseClient } from '@/app/lib/supabaseClient'
import { useSyllabusLiveUpdates } from '@/app/hooks/useSyllabusLiveUpdates'
import { loadLearnerSyllabus } from '@/app/learn/syllabusRead.mjs'
import { afterSyllabusPaint, needsSyllabusHistory } from '@/app/lib/syllabus/stagedRead.mjs'
import { syllabusForecastInputIdentity } from '@/app/lib/syllabus/liveUpdates.mjs'
import { requestFacilitatorPinException } from '@/app/lib/pinGate'
import { acquirePageScrollLock } from '@/app/lib/scrollLock.mjs'
import { listLearners } from '@/app/facilitator/learners/clientApi'
import { persistLearnerSelection } from '@/app/learn/learnerSelection.mjs'
import { addWeeklyPatternSlot, moveSyllabusWeek, removeWeeklyPatternSlot, startOfSyllabusWeek, syllabusEntitlementsFor, weeklyPatternCapacity } from '@/app/lib/syllabus/timeline.mjs'
import { buildAutomaticForecastAttemptIdentity, buildForecastViewIdentity, isCurrentForecastResponse } from '@/app/lib/syllabus/forecastRequestIdentity.mjs'
import { buildLessonSchedulePayload, buildSchedulableLessonOptions, postLessonScheduleWithCapacityPin } from '@/app/lib/syllabus/syllabusScheduling.mjs'
import { noSchoolReasonMap } from '@/app/lib/syllabus/noSchoolDates.mjs'
import {
  normalizedTeachingGuidance,
  teachingGuidanceOverrideFrom,
} from '@/app/lib/syllabus/teachingGuidance.mjs'
import { featuresForTier, resolveEffectiveTier } from '@/app/lib/entitlements'
import { CORE_SUBJECTS } from '@/app/lib/subjects'
import { getWebbCompletionForLearner } from '@/app/lib/webbCompletionClient'
import { startFollowUp, updateReviewTeacherPreference } from '@/app/lib/followUpsClient'
import { REVIEW_TEACHER_SELECTION_IDS, REVIEW_TEACHERS, normalizeReviewTeacherSelection } from '@/app/lib/reviewTeacher.js'
import { buildLessonGeneratorReviewHref, buildLessonWorkflowReturnHref } from '@/app/lib/facilitatorLessonWorkflow.mjs'
import styles from './syllabus/syllabus.module.css'
import { AUTOMATIC_FORECAST_KEY, automaticForecastEnabled, instructionalForecastMode, instructionalForecastWindow } from '@/app/lib/syllabus/forecastWindow.mjs'

import { deferFacilitatorTool } from './deferFacilitatorTool.jsx'

const LessonHistoryOverlay = deferFacilitatorTool(() => import('@/app/components/syllabus/LessonHistoryOverlay'), 'lesson history')
const FacilitatorSyllabusLessonOverlay = deferFacilitatorTool(() => import('@/app/components/syllabus/FacilitatorSyllabusLessonOverlay'), 'lesson details')
const SyllabusReviewOverlay = deferFacilitatorTool(() => import('@/app/components/syllabus/SyllabusReviewOverlay'), 'daily review')
const SyllabusPlanEditor = deferFacilitatorTool(() => import('@/app/components/syllabus/SyllabusPlanEditor'), 'syllabus editor')
const SyllabusScheduleDialog = deferFacilitatorTool(() => import('@/app/components/syllabus/SyllabusScheduleDialog'), 'lesson scheduling')
const SyllabusDayActionDialog = deferFacilitatorTool(() => import('@/app/components/syllabus/SyllabusDayActionDialog'), 'day options')
const GeneratePortfolioModal = deferFacilitatorTool(() => import('@/app/components/syllabus/GeneratePortfolioModal'), 'portfolio', 'open')
const LearnersOverlay = deferFacilitatorTool(() => import('@/app/facilitator/learners/components/LearnersOverlay'), 'learners', 'isOpen')

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAY_LABELS = Object.fromEntries(DAYS.map((day) => [day, day[0].toUpperCase() + day.slice(1)]))

function yieldToBrowser() {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve()
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => setTimeout(resolve, 0))
      return
    }
    setTimeout(resolve, 0)
  })
}

function dateOnly(value) {
  return String(value || '').slice(0, 10)
}

function weekLabel(dateString) {
  const date = new Date(`${dateOnly(dateString)}T12:00:00`)
  const mondayOffset = (date.getDay() + 6) % 7
  date.setDate(date.getDate() - mondayOffset)
  return `Week of ${date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}`
}

function groupForecast(items) {
  const groups = new Map()
  for (const item of items || []) {
    const label = weekLabel(item.planned_date)
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label).push(item)
  }
  return [...groups.entries()]
}

function referencedSubjectKeys(weeklyPattern, forecastItems) {
  const keys = new Set()
  for (const entries of Object.values(weeklyPattern || {})) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      const subject = String(typeof entry === 'string' ? entry : entry?.subject || '').trim()
      if (subject) keys.add(subject.toLocaleLowerCase())
    }
  }
  for (const item of forecastItems || []) {
    const subject = String(item?.subject || '').trim()
    if (subject) keys.add(subject.toLocaleLowerCase())
  }
  return keys
}

function activeToDraft(active, items, resolvedToday) {
  const today = dateOnly(resolvedToday || active?.effective_from)
  return {
    effective_from: today,
    goals: structuredClone(active.goals),
    subjects: structuredClone(active.subjects),
    weekly_pattern: structuredClone(active.weekly_pattern),
    teaching_guidance: structuredClone(active.teaching_guidance),
    planning_policy: structuredClone(active.planning_policy),
    legacy_provenance: structuredClone(active.legacy_provenance),
    forecast_items: structuredClone((items || []).filter((item) => dateOnly(item.planned_date) >= today)),
    change_reason: '',
  }
}

export default function FacilitatorPage({ onNavigate = null, embeddedHref = '' } = {}) {
  const router = useRouter()
  const navigate = (href) => onNavigate ? onNavigate(href) : router.push(href)
  const initialEmbeddedHrefRef = useRef(embeddedHref)
  const { loading: authLoading, isAuthenticated, gateType } = useAccessControl({ requiredAuth: 'required' })
  const [learners, setLearners] = useState([])
  const [learnerId, setLearnerId] = useState('')
  const [learnersOverlayOpen, setLearnersOverlayOpen] = useState(false)
  const [token, setToken] = useState('')
  const [planTier, setPlanTier] = useState('free')
  const [syllabus, setSyllabus] = useState(null)
  const [learningProposal, setLearningProposal] = useState(null)
  const [learningMessage, setLearningMessage] = useState('')
  const [failedLessonDate, setFailedLessonDate] = useState('')
  const [forecastError, setForecastError] = useState('')
  const [forecastBusy, setForecastBusy] = useState(false)
  const [automaticForecast, setAutomaticForecast] = useState(null)
  const [forecastPreferenceSaving, setForecastPreferenceSaving] = useState(false)
  const [forecastPreferenceError, setForecastPreferenceError] = useState('')
  const [materializingLineage, setMaterializingLineage] = useState('')
  const [recoveryRequiredLineages, setRecoveryRequiredLineages] = useState(() => new Set())
  const [draft, setDraft] = useState(null)
  const [newSubject, setNewSubject] = useState('')
  const [availableSubjects, setAvailableSubjects] = useState([])
  const [slotSubjects, setSlotSubjects] = useState({})
  const [loading, setLoading] = useState(true)
  const [contentLoading, setContentLoading] = useState(false)
  const [syllabusHydrated, setSyllabusHydrated] = useState(false)
  const [working, setWorking] = useState(false)
  const [teacherAssignmentBusy, setTeacherAssignmentBusy] = useState('')
  const [slateAssignmentBusy, setSlateAssignmentBusy] = useState('')
  const [slateScheduler, setSlateScheduler] = useState(null)
  const [historicalActivityBusy, setHistoricalActivityBusy] = useState('')
  const [legacyWebbCompletions, setLegacyWebbCompletions] = useState({})
  const [error, setError] = useState('')
  const [selectedWeekStart, setSelectedWeekStart] = useState('')
  const [returnFocus, setReturnFocus] = useState({ plannedDate: '', lessonKey: '', occurrenceId: '' })
  const [editingSection, setEditingSection] = useState(() => {
    const params = new URLSearchParams(String(embeddedHref || '').split('?')[1] || '')
    return params.get('overlay') === 'curriculum-guidance' ? 'teaching_guidance' : ''
  })
  const [showPortfolio, setShowPortfolio] = useState(false)
  const [initialSyllabusView, setInitialSyllabusView] = useState('week')
  const [activeSyllabusView, setActiveSyllabusView] = useState(null)
  const [detailState, setDetailState] = useState({ learnerId: '', view: '', error: '' })
  const selectedRange = useRef({})
  selectedRange.current = { view: activeSyllabusView || initialSyllabusView, weekStart: selectedWeekStart }
  const [replacingLineage, setReplacingLineage] = useState('')
  const [historyOccurrenceId, setHistoryOccurrenceId] = useState('')
  const [selectedSyllabusLesson, setSelectedSyllabusLesson] = useState(null)
  const [selectedSyllabusReview, setSelectedSyllabusReview] = useState(null)
  const [reviewStarting, setReviewStarting] = useState(false)
  const [scheduleDialog, setScheduleDialog] = useState(null)
  const [scheduleLessons, setScheduleLessons] = useState([])
  const [scheduleCatalogLoading, setScheduleCatalogLoading] = useState(false)
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [scheduleError, setScheduleError] = useState('')
  const [dayActionDate, setDayActionDate] = useState('')
  const [dayActionError, setDayActionError] = useState('')
  const [forecastRefreshSequence, setForecastRefreshSequence] = useState(0)
  useEffect(() => {
    if (!learnerId || typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('ms:syllabus:learner-selected', { detail: { learnerId: String(learnerId) } }))
  }, [learnerId])
  const forecastAttempt = useRef('')
  const forecastController = useRef(null)
  const materializationRequest = useRef(null)
  useEffect(() => () => { forecastController.current?.abort() }, [])
  const forecastRequestSequence = useRef(0)
  const forecastViewIdentity = useRef('')
  const loadSequence = useRef(0)
  const planningRequest = useRef('')
  const pageIdentity = useRef('')
  const currentPageIdentity = `${learnerId}:${syllabus?.active_revision?.id || ''}`
  pageIdentity.current = currentPageIdentity
  const currentTargetForecastWeek = startOfSyllabusWeek(selectedWeekStart || syllabus?.resolved_today)
  const proposalForecastTargetWeek = startOfSyllabusWeek(learningProposal?.target_week_start || currentTargetForecastWeek)
  const forecastWindow = instructionalForecastWindow(syllabus?.resolved_today, proposalForecastTargetWeek)
  const forecastMode = instructionalForecastMode(syllabus?.resolved_today, currentTargetForecastWeek, { automaticEnabled: automaticForecast === true })
  forecastViewIdentity.current = buildForecastViewIdentity({
    learnerId,
    activeRevisionId: syllabus?.active_revision?.id,
    targetWeek: currentTargetForecastWeek,
  })
  const planningAccess = syllabusEntitlementsFor({ role: 'facilitator', planTier })
  const canScheduleLessons = featuresForTier(planTier).lessonScheduling === true
  const portfolioAllowed = featuresForTier(planTier).lessonPlanner === true
  const noSchoolByDate = useMemo(() => noSchoolReasonMap(syllabus?.no_school_dates || []), [syllabus?.no_school_dates])
  const inlineModalOpen = Boolean(slateScheduler)

  useEffect(() => {
    if (!isAuthenticated) {
      setToken('')
      setAutomaticForecast(null)
      return undefined
    }
    const supabase = getSupabaseClient()
    if (!supabase) return undefined
    let cancelled = false
    let signedOut = false
    let preferenceRevision = 0
    // Share one server-verified identity only for this dashboard startup.
    const verifiedUserRequest = supabase.auth.getUser()
    void verifiedUserRequest.then(({ data, error: authError }) => {
      if (cancelled || preferenceRevision !== 0) return
      if (authError || !data?.user) {
        setForecastPreferenceError('Could not read the automatic forecast setting. Reload to try again.')
        return
      }
      setAutomaticForecast(automaticForecastEnabled(data.user.user_metadata))
    }).catch(() => {
      if (!cancelled && preferenceRevision === 0) setForecastPreferenceError('Could not read the automatic forecast setting. Reload to try again.')
    })
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setToken(session?.access_token || '')
      if (event === 'USER_UPDATED' && session?.user) {
        preferenceRevision++
        setForecastPreferenceError('')
        setAutomaticForecast(automaticForecastEnabled(session.user.user_metadata))
      }
      if (event === 'SIGNED_OUT') {
        signedOut = true
        preferenceRevision++
        setLearners([])
        setLearnerId('')
        setSyllabus(null)
        setAutomaticForecast(null)
      }
    })
    ;(async () => {
      try {
        const [{ data: { session } }, items] = await Promise.all([
          supabase.auth.getSession(), listLearners({ verifiedUserRequest }),
        ])
        if (cancelled || signedOut) return
        const safeItems = Array.isArray(items) ? items.filter((item) => /^[0-9a-f-]{36}$/i.test(String(item.id))) : []
        const remembered = typeof window !== 'undefined' ? localStorage.getItem('learner_id') : ''
        const initialEmbeddedHref = initialEmbeddedHrefRef.current
        const returnParams = typeof window !== 'undefined' ? new URLSearchParams(initialEmbeddedHref ? new URL(initialEmbeddedHref, window.location.origin).search : window.location.search) : new URLSearchParams()
        const requestedLearner = returnParams.get('learnerId') || ''
        const returnDate = returnParams.get('date') || ''
        const preferredLearner = safeItems.some((item) => String(item.id) === String(requestedLearner)) ? requestedLearner : remembered
        if (returnDate) setSelectedWeekStart(startOfSyllabusWeek(returnDate))
        setInitialSyllabusView(returnParams.get('view') === 'month' ? 'month' : 'week')
        setLearnersOverlayOpen(returnParams.get('overlay') === 'learners')
        setShowPortfolio(returnParams.get('portfolio') === '1')
        setReturnFocus({ plannedDate: returnDate, lessonKey: returnParams.get('lessonKey') || '', occurrenceId: returnParams.get('occurrenceId') || '', open: returnParams.get('review') !== 'complete' })
        setToken(session?.access_token || '')
        setLearners(safeItems)
        setLearnerId(safeItems.some((item) => String(item.id) === String(preferredLearner)) ? preferredLearner : (safeItems[0]?.id || ''))
        if (session?.user) {
          const { data: profile } = await supabase.from('profiles').select('plan_tier,subscription_tier').eq('id', session.user.id).maybeSingle()
          if (!cancelled && !signedOut) setPlanTier(resolveEffectiveTier(profile?.subscription_tier, profile?.plan_tier))
        }
      } catch (cause) {
        if (!cancelled && !signedOut) setError(cause.message || 'Could not load learners')
      } finally {
        if (!cancelled && !signedOut) setLoading(false)
      }
    })()

    return () => { cancelled = true; data?.subscription?.unsubscribe?.() }
  }, [isAuthenticated])

  function applySyllabusSnapshot(snapshot, id = learnerId) {
    if (!isCurrentLearnerSnapshot(snapshot, id) || !pageIdentity.current.startsWith(`${id}:`)) return false
    loadSequence.current++
    forecastRequestSequence.current++
    forecastController.current?.abort()
    forecastController.current = null
    pageIdentity.current = `${id}:${snapshot.active_revision.id}`
    setSyllabus(snapshot)
    setLearningProposal(snapshot.proposed_learning_forecast ? {
      proposal_revision: snapshot.proposed_learning_forecast.revision,
      forecast_items: snapshot.proposed_learning_forecast.forecast_items || [],
    } : null)
    setSyllabusHydrated(true)
    setLoading(false)
    setContentLoading(false)
    setForecastBusy(false)
    setForecastRefreshSequence(current => current + 1)
    return true
  }

  async function loadCurrent(id = learnerId) {
    if (!id || !token) return
    const sequence = ++loadSequence.current
    const started = performance.now()
    const requestIsCurrent = () => sequence === loadSequence.current && pageIdentity.current.startsWith(`${id}:`)
    const preserveVisibleContent = Boolean(syllabus && pageIdentity.current.startsWith(`${id}:`))
    setLoading(!preserveVisibleContent)
    setContentLoading(true)
    setSyllabusHydrated(false)
    setError('')
    try {
      const read = (view) => loadLearnerSyllabus({
        learnerId: id,
        getSession: async () => ({ data: { session: { access_token: token } } }),
        view,
      })
      const baseCatchup = captureStartupRead()
      const shell = await read('base')
      if (!requestIsCurrent()) return

      forecastRequestSequence.current++
      setForecastBusy(false)
      setLegacyWebbCompletions(getWebbCompletionForLearner(id))
      setLearningMessage('')
      setDraft(null)
      setNewSubject('')
      setAvailableSubjects([])
      // Preserve the visible document until its full replacement arrives.
      setSyllabus(current => current?.active_revision?.id && current.active_revision.id === shell?.active_revision?.id && Array.isArray(current.timeline_items) ? current : shell)
      setLoading(false)

      if (!shell.has_active_syllabus) {
        completeStartupRead(baseCatchup)
        setLearningProposal(null)
        setSyllabusHydrated(true)
        return
      }

      await afterSyllabusPaint()
      if (!requestIsCurrent()) return
      try {
        performance.clearMeasures('sonoma:syllabus:facilitator:first-week')
        performance.measure('sonoma:syllabus:facilitator:first-week', { start: started, end: performance.now() })
      } catch {}

      const view = needsSyllabusHistory({ ...selectedRange.current, today: shell.resolved_today }) ? 'full' : 'current-details'
      const detailCatchup = captureStartupRead()
      const json = await read(view)
      if (!requestIsCurrent()) return
      completeStartupRead(detailCatchup)

      setDetailState({ learnerId: id, view, error: '' })
      setSyllabus(json)
      setLearningProposal(json.proposed_learning_forecast ? {
        proposal_revision: json.proposed_learning_forecast.revision,
        forecast_items: json.proposed_learning_forecast.forecast_items,
      } : null)
      setForecastRefreshSequence((current) => current + 1)
      setSyllabusHydrated(true)
    } catch (cause) {
      if (sequence === loadSequence.current) setError(cause.message)
    } finally {
      if (sequence === loadSequence.current) {
        setLoading(false)
        setContentLoading(false)
      }
    }
  }

  useEffect(() => { if (learnerId && token) loadCurrent(learnerId) }, [learnerId, token]) // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh only the authoritative document, without resetting local editor,
  // overlay, week selection, or forecast state during a Realtime notification.
  const liveReadPaused = Boolean(loading || contentLoading || working ||
    materializingLineage || replacingLineage || scheduleBusy || forecastBusy ||
    teacherAssignmentBusy || slateAssignmentBusy || historicalActivityBusy ||
    reviewStarting || scheduleDialog || slateScheduler || dayActionDate || editingSection || draft)
  const liveReadPausedRef = useRef(liveReadPaused)
  liveReadPausedRef.current = liveReadPaused

  const historyNeeded = needsSyllabusHistory({ ...selectedRange.current, today: syllabus?.resolved_today })
  const historyReady = detailState.learnerId === learnerId && detailState.view === 'full'
  const historyError = detailState.learnerId === learnerId ? detailState.error : ''
  const { invalidate: queueSyllabusRefresh, captureStartupRead, completeStartupRead } = useSyllabusLiveUpdates({
    learnerId,
    enabled: Boolean(isAuthenticated && learnerId && token),
    paused: liveReadPaused,
    refresh: async (signal) => {
      const id = learnerId
      const sequence = loadSequence.current
      const current = () => !signal.aborted && sequence === loadSequence.current && pageIdentity.current.startsWith(`${id}:`)
      const view = needsSyllabusHistory({ ...selectedRange.current, today: syllabus?.resolved_today }) ? 'full' : 'current-details'
      let json
      try {
        json = await loadLearnerSyllabus({
          learnerId: id,
          getSession: async () => ({ data: { session: { access_token: token } } }),
          signal,
          view,
        })
      } catch (cause) {
        if (current() && [401, 403, 404].includes(cause?.status)) {
          setSyllabus(null)
          setLearningProposal(null)
          setSyllabusHydrated(false)
          setError(cause.message)
        } else if (current() && view === 'full') {
          setDetailState(previous => ({ ...previous, learnerId: id, error: 'Older syllabus details could not be loaded.' }))
        }
        return
      }
      if (!current()) return
      if (liveReadPausedRef.current) return false
      if (detailState.learnerId !== id || detailState.view !== view || detailState.error) setDetailState({ learnerId: id, view, error: '' })
      if (JSON.stringify(syllabus) === JSON.stringify(json)) return
      const forecastInputsChanged = syllabusForecastInputIdentity(syllabus) !== syllabusForecastInputIdentity(json)
      setSyllabus(json)
      setLearningProposal(json.proposed_learning_forecast ? {
        proposal_revision: json.proposed_learning_forecast.revision,
        forecast_items: json.proposed_learning_forecast.forecast_items || [],
      } : null)
      setSyllabusHydrated(true)
      setError('')
      if (forecastInputsChanged) setForecastRefreshSequence(current => current + 1)
    },
  })

  useEffect(() => {
    if (historyNeeded && !historyReady && !historyError && syllabus?.has_active_syllabus) queueSyllabusRefresh()
  }, [historyNeeded, historyReady, historyError, syllabus?.has_active_syllabus, queueSyllabusRefresh])

  useEffect(() => {
    if (!syllabusHydrated || materializingLineage || replacingLineage || working || forecastPreferenceSaving) return undefined
    const activeId = syllabus?.active_revision?.id
    if (!activeId || !currentTargetForecastWeek || forecastMode !== 'automatic' || !planningAccess.can_change_intent) return undefined
    const identity = buildAutomaticForecastAttemptIdentity({
      requestIdentity: forecastViewIdentity.current,
      refreshSequence: forecastRefreshSequence,
    })
    if (!identity || forecastAttempt.current === identity) return undefined
    let cancelled = false
    ;(async () => {
      await yieldToBrowser()
      if (cancelled || forecastAttempt.current === identity) return
      forecastAttempt.current = identity
      void createLearningForecast({ automatic: true, targetWeekStart: currentTargetForecastWeek })
    })()
    return () => { cancelled = true }
  }, [forecastRefreshSequence, syllabus?.active_revision?.id, syllabus?.resolved_today, learnerId, planningAccess.can_change_intent, syllabusHydrated, materializingLineage, replacingLineage, working, currentTargetForecastWeek, forecastMode, forecastPreferenceSaving]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!inlineModalOpen) return undefined
    return acquirePageScrollLock()
  }, [inlineModalOpen])

  useEffect(() => {
    if (!inlineModalOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      if (slateScheduler) setSlateScheduler(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [inlineModalOpen, slateScheduler])

  async function buildSeed() {
    setWorking(true)
    setError('')
    try {
      const response = await fetch(`/api/syllabus/seed?learnerId=${encodeURIComponent(learnerId)}`, { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Could not build draft')
      const { available_subjects = [], learner, ...snapshot } = json.seed
      setAvailableSubjects(available_subjects)
      setDraft(snapshot)
      setNewSubject('')
    } catch (cause) {
      setError(cause.message)
    } finally {
      setWorking(false)
    }
  }

  async function activate() {
    setWorking(true)
    setError('')
    try {
      const normalizedGuidance = normalizedTeachingGuidance(draft?.teaching_guidance)
      const activationBody = planningAccess.can_change_intent
          ? { learnerId, expectedActiveRevisionId: syllabus?.active_revision?.id, snapshot: { ...draft, teaching_guidance: normalizedGuidance } }
          : {
              learnerId,
              establishFromCurrentPlan: true,
              teachingGuidanceOverride: teachingGuidanceOverrideFrom(normalizedGuidance),
            }
      const postActivation = (exceptionPin) => fetch('/api/syllabus/activate', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...activationBody, ...(exceptionPin ? { exceptionPin } : {}) }),
      })
      let response = await postActivation()
      let json = await response.json()
      if (response.status === 409 && json?.code === 'SYLLABUS_CAPACITY_PIN_REQUIRED') {
        const pin = await requestFacilitatorPinException({ message: json.error })
        if (!pin) throw new Error('The placement exception was not approved.')
        response = await postActivation(pin)
        json = await response.json()
      }
      if (!response.ok) throw new Error(json.error || 'Could not activate Syllabus')
      await loadCurrent()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setWorking(false)
    }
  }

  async function saveAutomaticForecast(enabled) {
    if (!planningAccess.can_change_intent || forecastPreferenceSaving || automaticForecast === null) return
    setForecastPreferenceSaving(true)
    setForecastPreferenceError('')
    try {
      const { data, error: saveError } = await getSupabaseClient().auth.updateUser({ data: { [AUTOMATIC_FORECAST_KEY]: enabled } })
      if (saveError || !data?.user) throw new Error('Could not save the forecast setting. Try again.')
      forecastAttempt.current = ''
      setAutomaticForecast(automaticForecastEnabled(data.user.user_metadata))
    } catch (cause) {
      setForecastPreferenceError(cause.message || 'Could not save the forecast setting. Try again.')
    } finally {
      setForecastPreferenceSaving(false)
    }
  }

  async function createLearningForecast({ automatic = false, targetWeekStart = currentTargetForecastWeek } = {}) {
    if (automatic && (automaticForecast !== true || forecastPreferenceSaving)) return
    if (!syllabusHydrated || !planningAccess.can_change_intent || !token || !syllabus?.active_revision?.id || forecastBusy) return
    const requestIdentity = forecastViewIdentity.current
    const requestSequence = ++forecastRequestSequence.current
    const responseIsCurrent = () => isCurrentForecastResponse({
      requestIdentity,
      currentIdentity: forecastViewIdentity.current,
      requestSequence,
      currentSequence: forecastRequestSequence.current,
    })
    forecastController.current?.abort()
    const controller = new AbortController()
    forecastController.current = controller
    setForecastBusy(true)
    setForecastError('')
    setLearningMessage('')
    try {
      const { response, json } = await fetchForecastJson('/api/syllabus/forecast', {
        signal: controller.signal,
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ learnerId, expectedActiveRevisionId: syllabus.active_revision.id, targetWeekStart, automatic }),
      })
      if (!responseIsCurrent()) return
      if (!response.ok) throw new Error(json.error || 'Could not prepare the forecast')
      if (json.kind === 'no_action') {
        setLearningMessage(json.message)
        return
      }
      setLearningProposal(json)
      setLearningMessage(json.reused
        ? 'The current forecast already reflects the authoritative Syllabus and evidence inputs.'
        : 'A one-week forecast is ready for review. The active Syllabus has not changed.')
    } catch (cause) {
      if (!responseIsCurrent()) return
      setForecastError(cause.message)
      if (!automatic) forecastAttempt.current = ''
    } finally {
      if (forecastController.current === controller) {
        forecastController.current = null
        setForecastBusy(false)
      }
    }
  }

  function openSectionEditor(section) {
    setEditingSection(section)
  }

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const openLearners = () => setLearnersOverlayVisibility(true)
    const openCurriculumGuidance = () => setEditingSection('teaching_guidance')
    const openPlanDetails = () => {
      if (planningAccess.can_change_intent) openSectionEditor('plan_details')
    }
    const setSyllabusView = (event) => {
      const view = String(event?.detail?.view || event?.detail || '')
      if (view === 'week' || view === 'month') setInitialSyllabusView(view)
    }
    const selectLearner = (event) => {
      const nextLearnerId = String(event?.detail?.learnerId || '').trim()
      if (nextLearnerId && learners.some((learner) => String(learner.id) === nextLearnerId)) switchLearner(nextLearnerId)
    }
    window.addEventListener('facilitator:open-learners', openLearners)
    window.addEventListener('facilitator:open-plan-details', openPlanDetails)
    window.addEventListener('facilitator:open-curriculum-guidance', openCurriculumGuidance)
    window.addEventListener('facilitator:set-syllabus-view', setSyllabusView)
    window.addEventListener('facilitator:select-learner', selectLearner)
    return () => {
      window.removeEventListener('facilitator:open-learners', openLearners)
      window.removeEventListener('facilitator:open-plan-details', openPlanDetails)
      window.removeEventListener('facilitator:open-curriculum-guidance', openCurriculumGuidance)
      window.removeEventListener('facilitator:set-syllabus-view', setSyllabusView)
      window.removeEventListener('facilitator:select-learner', selectLearner)
    }
  }, [learners, planningAccess.can_change_intent]) // eslint-disable-line react-hooks/exhaustive-deps

  function openPortfolio() {
    setEditingSection('')
    if (!portfolioAllowed) {
      navigate('/facilitator/account/plan')
      return
    }
    setShowPortfolio(true)
  }

  async function planningPost(action, payload = {}) {
    const requestIdentity = pageIdentity.current
    const requestLearnerId = learnerId
    const requestKey = `${requestIdentity}:${action}`
    if (planningRequest.current) return null
    planningRequest.current = requestKey
    setWorking(true)
    setError('')
    try {
      const response = await fetch('/api/syllabus/planning', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ learnerId, expectedActiveRevisionId: syllabus.active_revision.id, action, ...payload }) })
      const json = await response.json()
      if (!pageIdentity.current.startsWith(`${requestLearnerId}:`)) return null
      if (!response.ok) throw new Error(json.error || 'Could not update Syllabus planning')
      if (action === 'replace_forecast' && json.proposal_revision) {
        setLearningProposal(json)
        return json
      }
      if (action === 'suggest') return json.suggestions?.[0] || null
      await loadCurrent()
      return json
    } catch (cause) {
      if (pageIdentity.current.startsWith(`${requestLearnerId}:`)) setError(cause.message)
      return null
    } finally {
      if (planningRequest.current === requestKey) planningRequest.current = ''
      if (pageIdentity.current.startsWith(`${requestLearnerId}:`)) setWorking(false)
    }
  }

  async function editPlannedConcept(item, values) {
    if (!item?.lineage_id || !values?.title?.trim() || !values?.description?.trim()) return false
    const result = await planningPost('edit', {
      lineageId: item.lineage_id,
      title: values.title,
      description: values.description,
    })
    return Boolean(result)
  }

  async function createOwnForecastLesson(item, values) {
    const proposalRevisionId = proposalForLesson(item, learningProposal, syllabus?.forecast_items || [], syllabus?.active_revision?.id)?.proposal_revision?.id
    if (!item?.lineage_id || !values?.title?.trim() || !values?.description?.trim()) return false
    const result = await planningPost(proposalRevisionId ? 'edit_forecast' : 'edit', {
      proposalRevisionId,
      lineageId: item.lineage_id,
      title: values.title,
      description: values.description,
    })
    const edited = result?.forecast_items?.find((candidate) => String(candidate.lineage_id) === String(item.lineage_id))
    if (!result?.active_revision?.id || !edited) return false
    return materializeForecast(edited, { expectedActiveRevisionId: result.active_revision.id })
  }
  async function generateForecastWithChanges(item, changeRequest) {
    if (!item?.lineage_id || replacingLineage) return false
    setReplacingLineage(item.lineage_id)
    try {
      const replacement = await planningPost('replace_forecast', { proposalRevisionId: proposalForLesson(item, learningProposal, syllabus?.forecast_items || [], syllabus?.active_revision?.id)?.proposal_revision?.id, lineageId: item.lineage_id, changeRequest })
      const revised = replacement?.forecast_items?.find((candidate) => String(candidate.lineage_id) === String(item.lineage_id))
      if ((!replacement?.proposal_revision?.id && !replacement?.active_revision?.id) || !revised) return false
      return await materializeForecast(revised, {
        proposal: replacement.proposal_revision ? { proposal_revision: replacement.proposal_revision, forecast_items: replacement.forecast_items || [] } : null,
        expectedActiveRevisionId: replacement.active_revision_id || syllabus.active_revision.id,
      })
    } finally {
      setReplacingLineage('')
    }
  }

  async function materializeForecast(item, { proposal = null, existingLessonKey = '', expectedActiveRevisionId = syllabus?.active_revision?.id } = {}) {
    const lineageId = item?.lineage_id
    const resolvedExistingLessonKey = existingLessonKey || forecastCarryLessonKey(item)
    if (!lineageId || materializationRequest.current) return false
    const request = { learnerId, lineageId }
    materializationRequest.current = request
    const requestedLearnerId = learnerId
    setFailedLessonDate(dateOnly(item?.planned_date))
    const stillCurrent = () => pageIdentity.current.startsWith(`${requestedLearnerId}:`)
    setMaterializingLineage(lineageId)
    setError('')
    try {
      const response = await fetch('/api/syllabus/materialize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          learnerId,
          lineageId,
          expectedActiveRevisionId,
          ...(proposal ? { proposalRevisionId: proposal.proposal_revision.id } : {}),
          ...(resolvedExistingLessonKey ? { existingLessonKey: resolvedExistingLessonKey } : {}),
          retryRecovery: recoveryRequiredLineages.has(lineageId) || item?.generation_status === 'recovery_required',
        }),
      })
      const json = await response.json()
      if (!stillCurrent()) return false
      if (!response.ok) {
        if (json?.code === 'MATERIALIZATION_RECOVERY_REQUIRED') {
          setRecoveryRequiredLineages((current) => new Set(current).add(lineageId))
        }
        throw new Error(json.error || (resolvedExistingLessonKey ? 'Could not carry this lesson into the forecast date' : 'Could not generate this forecast lesson'))
      }
      setRecoveryRequiredLineages((current) => { const next = new Set(current); next.delete(lineageId); return next })
      if (!applySyllabusSnapshot(json.syllabus, requestedLearnerId)) await loadCurrent(requestedLearnerId)
      return true
    } catch (cause) {
      if (!stillCurrent()) return false
      // Adoption may already have succeeded; refresh before permitting a retry.
      await loadCurrent(requestedLearnerId)
      if (stillCurrent()) setError(cause.message)
      return false
    } finally {
      if (materializationRequest.current === request) {
        materializationRequest.current = null
        if (stillCurrent()) setMaterializingLineage('')
      }
    }
  }

  const selectedLearner = learners.find((item) => String(item.id) === String(learnerId))
  const establishingFirstSyllabus = !syllabus?.has_active_syllabus
  const editingActiveSyllabus = Boolean(draft && syllabus?.has_active_syllabus)
  const canActivateDraft = establishingFirstSyllabus ? planningAccess.can_establish_syllabus : planningAccess.can_change_intent
  const displayRevision = editingActiveSyllabus ? syllabus?.active_revision : (draft || syllabus?.active_revision)
  const displayForecast = useMemo(() => editingActiveSyllabus ? (syllabus?.timeline_items || syllabus?.forecast_items || []) : (draft?.forecast_items || syllabus?.timeline_items || syllabus?.forecast_items || []), [editingActiveSyllabus, draft?.forecast_items, syllabus?.timeline_items, syllabus?.forecast_items])
  const forecastGroups = useMemo(() => groupForecast(displayForecast), [displayForecast])

  const referencedSubjects = useMemo(() => referencedSubjectKeys(draft?.weekly_pattern, draft?.forecast_items), [draft?.weekly_pattern, draft?.forecast_items])


  function addDraftSubject() {
    const name = newSubject.trim()
    if (!name || !draft) return
    const exists = draft.subjects.some((subject) => subject.name.toLocaleLowerCase() === name.toLocaleLowerCase())
    if (!exists) setDraft({ ...draft, subjects: [...draft.subjects, { name, source: 'facilitator' }] })
    setNewSubject('')
  }

  function removeDraftSubject(name) {
    if (!draft || referencedSubjects.has(name.toLocaleLowerCase())) return
    setDraft({ ...draft, subjects: draft.subjects.filter((subject) => subject.name.toLocaleLowerCase() !== name.toLocaleLowerCase()) })
  }

  function beginPatternSlot(day) {
    setSlotSubjects((current) => ({ ...current, [day]: '' }))
  }

  function cancelPatternSlot(day) {
    setSlotSubjects((current) => {
      const next = { ...current }
      delete next[day]
      return next
    })
  }

  function addPatternSlot(day) {
    const subject = String(slotSubjects[day] || '').trim()
    if (!draft || !subject) return
    setDraft({ ...draft, weekly_pattern: addWeeklyPatternSlot(draft.weekly_pattern, day, subject) })
    cancelPatternSlot(day)
  }

  function removePatternSlot(day, index) {
    if (!draft) return
    setDraft({ ...draft, weekly_pattern: removeWeeklyPatternSlot(draft.weekly_pattern, day, index) })
  }

  function openDayAction(date) {
    setDayActionError('')
    setDayActionDate(dateOnly(date))
  }

  async function setNoSchoolDate({ date, reason, moveToDate = '' }) {
    if (!learnerId || !token || !date) return
    setWorking(true)
    setDayActionError('')
    try {
      const response = await fetch('/api/no-school-dates', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ learnerId, date, reason, ...(moveToDate ? { moveToDate, expectedActiveRevisionId: syllabus?.active_revision?.id || '' } : {}) }) })
      const json = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(json.error || 'Could not mark this day off')
      setDayActionDate('')
      forecastAttempt.current = ''
      await loadCurrent(learnerId)
    } catch (cause) {
      setDayActionError(cause.message || 'Could not mark this day off')
    } finally { setWorking(false) }
  }

  async function clearNoSchoolDate({ date }) {
    if (!learnerId || !token || !date) return
    setWorking(true)
    setDayActionError('')
    try {
      const response = await fetch(`/api/no-school-dates?learnerId=${encodeURIComponent(learnerId)}&date=${encodeURIComponent(date)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
      const json = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(json.error || 'Could not remove the day-off mark')
      setDayActionDate('')
      forecastAttempt.current = ''
      await loadCurrent(learnerId)
    } catch (cause) {
      setDayActionError(cause.message || 'Could not remove the day-off mark')
    } finally { setWorking(false) }
  }

  function createGeneratedDayLesson({ date }) {
    if (!planningAccess.can_change_intent || !learnerId || !syllabus?.active_revision?.id || !date) return
    setDayActionDate('')
    setDayActionError('')
    const params = new URLSearchParams({
      mode: 'simple',
      source: 'syllabus',
      learnerId,
      plannedDate: date,
      expectedActiveRevisionId: syllabus.active_revision.id,
    })
    navigate(`/facilitator/generator?${params.toString()}`)
  }

  async function openLessonPicker(scheduledDate, { mode = 'add', item = null, proposal = null } = {}) {
    if (mode === 'add' ? !canScheduleLessons : !planningAccess.can_change_intent) return
    setScheduleDialog({ mode, item, proposal, scheduledDate: dateOnly(scheduledDate) })
    setScheduleCatalogLoading(true)
    setScheduleError('')
    try {
      const [publicResults, ownedResponse] = await Promise.all([
        Promise.all(CORE_SUBJECTS.map(async (subject) => {
          const response = await fetch(`/api/lessons/${encodeURIComponent(subject)}`, { cache: 'no-store' })
          return [subject, response.ok ? await response.json() : []]
        })),
        fetch('/api/facilitator/lessons/list', { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } }),
      ])
      const publicLessonsBySubject = Object.fromEntries(publicResults.map(([subject, lessons]) => [subject, Array.isArray(lessons) ? lessons : []]))
      const facilitatorLessons = ownedResponse.ok ? await ownedResponse.json() : []
      setScheduleLessons(buildSchedulableLessonOptions({ publicLessonsBySubject, facilitatorLessons }))
    } catch (cause) {
      setScheduleLessons([])
      setScheduleError(cause.message || 'Could not load ready lessons')
    } finally {
      setScheduleCatalogLoading(false)
    }
  }

  async function saveLessonSchedule({ lessonKey, scheduledDate, scheduleId = '', forecastLineageId = '' }) {
    if (!canScheduleLessons || !learnerId || !lessonKey || !dateOnly(scheduledDate)) return
    const requestLearnerId = learnerId
    const basePayload = buildLessonSchedulePayload({ learnerId: requestLearnerId, lessonKey, scheduledDate, scheduleId, forecastLineageId })
    setScheduleBusy(true)
    setScheduleError('')
    try {
      const { response, json } = await postLessonScheduleWithCapacityPin({
        payload: basePayload,
        postSchedule: (payload) => fetch('/api/lesson-schedule', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        requestPin: (message) => requestFacilitatorPinException({ message }),
      })
      if (!response.ok) throw new Error(json.error || 'Could not schedule the lesson')
      setScheduleDialog(null)
      await loadCurrent(requestLearnerId)
    } catch (cause) {
      setScheduleError(cause.message || 'Could not schedule the lesson')
    } finally {
      setScheduleBusy(false)
    }
  }

  async function handleLessonAction(item, action) {
    if (['schedule', 'reschedule'].includes(action?.id)) {
      const moving = action.id === 'reschedule'
      const scheduledDate = dateOnly(item?.original_scheduled_date || item?.planned_date)
      const scheduleId = moving ? String(item?.id || '').trim() : ''
      const eligible = canScheduleLessons
        && item?.lesson_key
        && scheduledDate >= dateOnly(syllabus?.resolved_today)
        && (!moving || (item?.is_explicit_schedule === true && item?.placement_kind === 'scheduled' && scheduleId))
      if (!eligible) return
      setScheduleError('')
      setScheduleDialog({ mode: action.id, item, scheduledDate, scheduleId })
      return
    }
    if (action?.id === 'schedule_slate') {
      setError('')
      setSlateScheduler({ item, learnerId, resolvedToday: syllabus?.resolved_today, scheduledDate: '', reviewTeacher: 'slate' })
      return
    }
    if (action?.id === 'remove_slate_schedule') {
      const occurrenceKey = item?.source_occurrence_id || item?.occurrence_id || item?.id || ''
      setSlateAssignmentBusy(occurrenceKey)
      setError('')
      try {
        const response = await fetch('/api/syllabus/slate-assignments', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ learnerId, assignmentId: item.assignment_id }),
        })
        const json = await response.json()
        if (!response.ok) throw new Error(json.error || 'Could not remove the scheduled Daily Review')
        await loadCurrent()
      } catch (cause) {
        setError(cause.message)
      } finally {
        setSlateAssignmentBusy('')
      }
      return
    }
    if (action?.id === 'materialize' && item?.lineage_id) {
      await materializeForecast(item)
      return
    }
    if (action?.id === 'use_existing' && item?.lineage_id && !recoveryRequiredLineages.has(item.lineage_id)) {
      await openLessonPicker(item.planned_date, { mode: 'bind', item })
      return
    }

    return
  }

  async function scheduleSlateSession() {
    const item = slateScheduler?.item
    const scheduledLearnerId = slateScheduler?.learnerId
    const scheduledDate = dateOnly(slateScheduler?.scheduledDate)
    const occurrenceKey = item?.source_occurrence_id || item?.occurrence_id || item?.id || ''
    if (!scheduledLearnerId || !item?.lesson_key || !occurrenceKey || !scheduledDate) return
    setSlateAssignmentBusy(occurrenceKey)
    setError('')
    try {
      const response = await fetch('/api/syllabus/slate-assignments', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          learnerId: scheduledLearnerId,
          lessonKey: item.lesson_key,
          occurrenceId: occurrenceKey,
          scheduledDate,
          runPurpose: 'practice',
          reviewTeacher: normalizeReviewTeacherSelection(slateScheduler?.reviewTeacher),
        }),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Could not schedule the Daily Review')
      setSlateScheduler(null)
      await loadCurrent()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setSlateAssignmentBusy('')
    }
  }

  async function handleTeacherAssignment(item, instructionalTeacher) {
    const occurrenceKey = item?.occurrence_id || item?.id || ''
    if (!occurrenceKey || !item?.lesson_key) return
    setTeacherAssignmentBusy(occurrenceKey)
    setError('')
    try {
      const response = await fetch('/api/syllabus/lesson-associations', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          learnerId,
          lessonKey: item.lesson_key,
          occurrenceId: occurrenceKey,
          instructionalTeacher,
        }),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Could not assign the instructional teacher')
      await loadCurrent()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setTeacherAssignmentBusy('')
    }
  }

  async function handleRecordHistoricalActivity(item, activity) {
    const occurrenceKey = item?.source_occurrence_id || item?.occurrence_id || item?.id || ''
    if (!occurrenceKey || !item?.lesson_key) return
    setHistoricalActivityBusy(occurrenceKey)
    setError('')
    try {
      const response = await fetch('/api/syllabus/historical-activities', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          learnerId,
          lessonKey: item.lesson_key,
          occurrenceId: occurrenceKey,
          ...activity,
        }),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(json.error || 'Could not record historical activity')
      await loadCurrent()
    } catch (cause) {
      setError(cause.message)
    } finally {
      setHistoricalActivityBusy('')
    }
  }

  function switchLearner(nextLearnerId) {
    loadSequence.current++
    forecastAttempt.current = ''
    planningRequest.current = ''
    forecastController.current?.abort()
    forecastController.current = null
    materializationRequest.current = null
    setMaterializingLineage('')
    setReplacingLineage('')
    setWorking(false)
    pageIdentity.current = `${nextLearnerId}:`
    setLearnerId(nextLearnerId)
    setSyllabus(null)
    setLearningProposal(null)
    setLoading(true)
    setContentLoading(false)
    setSyllabusHydrated(false)
    setForecastBusy(false)
    setSelectedWeekStart('')
    setReturnFocus({ plannedDate: '', lessonKey: '', occurrenceId: '' })
    setEditingSection('')
    setHistoryOccurrenceId('')
    setSelectedSyllabusLesson(null)
    setSelectedSyllabusReview(null)
    setScheduleDialog(null)
    setScheduleError('')
    setRecoveryRequiredLineages(new Set())
    setFailedLessonDate('')
    setError('')
    setForecastError('')
    const selectedLearner = learners.find((learner) => String(learner.id) === String(nextLearnerId))
    if (typeof window !== 'undefined') {
      if (selectedLearner) persistLearnerSelection(localStorage, selectedLearner)
      else localStorage.setItem('learner_id', nextLearnerId)
    }
    // Consume the old review deep-link when the educator explicitly changes learner.
    const url = new URL(window.location.href)
    url.searchParams.set('learnerId', nextLearnerId)
    for (const key of ['date', 'lessonKey', 'occurrenceId', 'review']) url.searchParams.delete(key)
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }

  function setLearnersOverlayVisibility(open) {
    setLearnersOverlayOpen(open)
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (open) url.searchParams.set('overlay', 'learners')
    else if (url.searchParams.get('overlay') === 'learners') url.searchParams.delete('overlay')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }

  function handleLearnersChanged(nextLearners) {
    const safe = Array.isArray(nextLearners) ? nextLearners : []
    setLearners(safe)
    if (safe.some((learner) => String(learner.id) === String(learnerId))) return
    if (safe[0]?.id) {
      switchLearner(String(safe[0].id))
      return
    }
    setLearnerId('')
    setSyllabus(null)
    setLearningProposal(null)
    setLoading(false)
    setContentLoading(false)
    setSyllabusHydrated(false)
    if (typeof window !== 'undefined') {
      localStorage.removeItem('learner_id')
      localStorage.removeItem('learner_name')
      localStorage.removeItem('learner_grade')
      localStorage.removeItem('learner_humor_level')
      const url = new URL(window.location.href)
      url.searchParams.delete('learnerId')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
  }

  function openFacilitatorLessonWorkflow(item) {
    if (!item?.lesson_key) return
    setSelectedSyllabusLesson(null)
    navigate(buildLessonGeneratorReviewHref({
      learnerId,
      lessonKey: item.lesson_key,
      source: 'syllabus',
      plannedDate: dateOnly(item.planned_date),
      occurrenceId: String(item.occurrence_id || '').trim(),
      expectedActiveRevisionId: String(syllabus?.active_revision?.id || '').trim(),
    }))
  }

  function openReviewHistory(item) {
    const occurrenceId = String(item?.occurrence_id || '').trim()
    if (!occurrenceId || (!occurrenceId.startsWith('actual:') && !occurrenceId.startsWith('historical:'))) return
    setEditingSection('')
    setDraft(null)
    setSelectedSyllabusLesson(null)
    setHistoryOccurrenceId(occurrenceId)
  }

  async function saveReviewTeacher(item, instructionalTeacher) {
    if (!['daily_review', 'weekly_review'].includes(item?.review_type) || !item?.cycle_key) return
    await updateReviewTeacherPreference(learnerId, item.review_type, item.cycle_key, instructionalTeacher)
    setSelectedSyllabusReview((current) => current?.cycle_key === item.cycle_key ? { ...current, review_teacher: instructionalTeacher } : current)
    await loadCurrent()
  }

  async function startSyllabusReview(item, instructionalTeacher = 'slate') {
    if (!item?.review_ready || reviewStarting) return
    setReviewStarting(true)
    try {
      if (item.review_run_id && !['daily_review', 'weekly_review'].includes(item.review_type)) {
        navigate(`/session/slate?reviewRunId=${encodeURIComponent(item.review_run_id)}`)
        return
      }
      if (!item.review_card_id) throw new Error('This review is not ready yet.')
      const result = await startFollowUp(learnerId, item.review_card_id, instructionalTeacher)
      if (!result?.run?.id) throw new Error('Review could not start')
      navigate(`/session/slate?reviewRunId=${encodeURIComponent(result.run.id)}`)
    } catch (error) {
      alert(error?.message || 'Review could not start')
      setReviewStarting(false)
    }
  }

  const resolvedSyllabusLesson = resolveSyllabusSelection(selectedSyllabusLesson, syllabus, learningProposal?.forecast_items || [])
  const activeSyllabusFrame = !draft && (loading || contentLoading || Boolean(syllabus?.has_active_syllabus))
  const showPlanningHeader = !loading && !contentLoading && (!syllabus?.has_active_syllabus || draft)

  if (authLoading) return <main className={styles.page}><p>Loading…</p></main>
  if (!isAuthenticated) return <main className={styles.page}><GatedOverlay show gateType={gateType || 'auth'} feature="Syllabus" emoji="🧭" description="Sign in to view and activate a learner's educational plan." /></main>

  return (
    <main className={`${styles.page} ${activeSyllabusFrame ? styles.activeSyllabusPage : ''}`}>
      {showPlanningHeader && <header className={styles.header}>
        {!syllabus?.has_active_syllabus && <div>
          <p className={styles.eyebrow}>Facilitator planning</p>
          <h1>Syllabus</h1>
          <p>Create this learner&apos;s weekly learning plan.</p>
        </div>}
        <div className={styles.learnerPicker}>
          <button type="button" className={styles.learnerPickerButton} aria-haspopup="dialog" aria-expanded={learnersOverlayOpen} onClick={() => setLearnersOverlayVisibility(true)}>Learners</button>
        </div>
      </header>}

      <LearnersOverlay
        isOpen={learnersOverlayOpen}
        learners={learners}
        activeLearnerId={learnerId}
        planTier={planTier}
        onClose={() => setLearnersOverlayVisibility(false)}
        onActivate={switchLearner}
        onLearnersChange={handleLearnersChanged}
      />

      {error && <div className={styles.error} role="alert"><p>{syllabusRecoveryGuidance(error)}</p><div><button type="button" disabled={loading || working} onClick={() => void loadCurrent(learnerId)}>Refresh Syllabus</button>{planningAccess.can_change_intent && learnerId && syllabus?.active_revision?.id && <><button type="button" onClick={() => createGeneratedDayLesson({ date: failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10) })}>Create a lesson</button><button type="button" onClick={() => void openLessonPicker(failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10))}>Use an existing lesson</button><button type="button" onClick={() => openDayAction(failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10))}>Day options</button></>}</div></div>}
      {!planningAccess.can_change_intent && <p className={styles.statusMessage}>{establishingFirstSyllabus ? 'Every plan can establish an initial Syllabus through explicit facilitator activation. Future replanning remains locked.' : 'The complete Syllabus remains visible. Future replanning is locked for this plan.'}</p>}
      {!loading && learners.length === 0 && <section className={styles.empty}><h2>No learners yet</h2><p>Add a learner before building a Syllabus.</p><a href="/facilitator/learners/add">Add a learner</a></section>}
      {learnerId && !displayRevision && (loading || contentLoading) && <SyllabusDocument
        revision={null}
        forecastItems={[]}
        timelineItems={[]}
        role="facilitator"
        learnerId={learnerId}
        learnerName={selectedLearner?.name || ''}
        onOpenLearners={() => setLearnersOverlayVisibility(true)}
        showPlanDetails={planningAccess.can_change_intent}
        restoreWeekStart={selectedWeekStart}
        initialView={initialSyllabusView}
        contentLoading
      />}

      {!loading && learnerId && !syllabus?.has_active_syllabus && !draft && (
        <section className={styles.empty}>
          <h2>This learner does not have an active Syllabus yet.</h2>
          <p>Build a proposal from the current weekly pattern, Curriculum Guidance, and future planned lessons. Nothing is changed until you activate it.</p>
          <button className={styles.primaryButton} onClick={buildSeed} disabled={working}>{working ? 'Building…' : 'Build from current plan'}</button>
        </section>
      )}

      {!loading && displayRevision && (
        <>
          {draft && <section className={styles.statusBar}>
            <div><strong>{draft && !editingActiveSyllabus ? 'Proposal' : 'Current active Syllabus'}</strong><span>{draft && !editingActiveSyllabus ? 'Not active yet' : `Revision ${displayRevision.revision_number}`}</span></div>
            <div><strong>Effective</strong><span>{dateOnly(displayRevision.effective_from)}</span></div>
          </section>}

          {draft && !editingActiveSyllabus && <section className={styles.proposalBanner}><div><strong>Syllabus proposal</strong><p>Review the complete plan. Activation creates a new immutable revision effective today.</p></div><div className={styles.effectiveDate}><strong>Effective today</strong><span>{dateOnly(draft.effective_from)}</span></div></section>}

          {draft && !editingActiveSyllabus ? <div className={styles.contentGrid}>
            <div className={styles.sideColumn}>
              <section className={styles.section}>
                <h2>Subjects</h2>
                {draft && planningAccess.can_change_intent ? <><ul className={styles.subjectEditor}>{draft.subjects.map((subject) => {
                  const referenced = referencedSubjects.has(subject.name.toLocaleLowerCase())
                  return <li key={subject.name}><span>{subject.name}{referenced && <small>Used in this plan</small>}</span><button type="button" disabled={referenced} title={referenced ? 'Remove this subject from the weekly pattern and prepared future lessons first.' : `Remove ${subject.name}`} onClick={() => removeDraftSubject(subject.name)}>Remove</button></li>
                })}</ul><div className={styles.addSubject}><input value={newSubject} onChange={(event) => setNewSubject(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addDraftSubject() } }} aria-label="New subject name" placeholder="Add a subject" /><button type="button" className={styles.secondaryButton} onClick={addDraftSubject}>Add</button></div><p className={styles.hint}>Subjects used by the weekly pattern or prepared future lessons cannot be removed here. Available catalog: {availableSubjects.map((item) => item.name).join(', ') || 'none'}</p></> : <ul className={styles.simpleList}>{(displayRevision.subjects || []).map((item) => <li key={item.name}>{item.name}</li>)}</ul>}
              </section>

              <section className={styles.section}>
                <h2>Weekly Pattern</h2>
                <p className={styles.sectionIntro}>The weekly pattern is the recurring schedule. Days can be empty. Add multiple lessons only when that is the pattern you want every week.</p>
                <div className={styles.weekPattern}>{DAYS.map((day) => {
                  const subjects = displayRevision.weekly_pattern?.[day] || []
                  const capacity = weeklyPatternCapacity(displayRevision.weekly_pattern, day)
                  return <div key={day} className={styles.patternDay}><strong>{DAY_LABELS[day]} <small>{capacity} automatic lesson slot{capacity === 1 ? '' : 's'}</small></strong>
                    {draft && planningAccess.can_change_intent ? <>
                      {subjects.length === 0 && <span className={styles.patternEmpty}>No lessons</span>}
                      <ul>{subjects.map((item, index) => <li key={`${day}-${index}`}><span>{typeof item === 'string' ? item : item.subject}</span><button type="button" onClick={() => removePatternSlot(day, index)}>Remove</button></li>)}</ul>
                      {Object.prototype.hasOwnProperty.call(slotSubjects, day) ? <div className={styles.patternAdd}><select autoFocus aria-label={`Subject slot for ${DAY_LABELS[day]}`} value={slotSubjects[day]} onChange={(event) => setSlotSubjects({ ...slotSubjects, [day]: event.target.value })}><option value="">Choose subject</option>{(draft.subjects || []).map((subject) => <option key={subject.name} value={subject.name}>{subject.name}</option>)}</select><button type="button" disabled={!slotSubjects[day]} onClick={() => addPatternSlot(day)}>Add</button><button type="button" onClick={() => cancelPatternSlot(day)}>Cancel</button></div> : <button type="button" disabled={(draft.subjects || []).length === 0} onClick={() => beginPatternSlot(day)}>{subjects.length ? 'Add another lesson' : 'Add lesson'}</button>}
                    </> : <span>{subjects.map((item) => typeof item === 'string' ? item : item.subject).join(', ') || 'No lessons'}</span>}
                  </div>
                })}</div>
              </section>

              <details className={styles.guidance} open>
                <summary>Curriculum Guidance</summary>
                <p className={styles.sectionIntro}>Define the planning period, required learning, and personal goals. Ms. Sonoma uses that contract with learner evidence to decide what should come next.</p>
                <button type="button" className={styles.secondaryButton} onClick={() => setEditingSection('teaching_guidance')}>Open Curriculum Guidance</button>
              </details>
            </div>

            <section className={`${styles.section} ${styles.forecast}`}>
              <div className={styles.forecastHeader}><div><p className={styles.eyebrow}>{draft ? 'Future direction' : 'Educational record and future plan'}</p><h2>{draft ? 'Future plan' : 'Lesson timeline'}</h2></div><span>{displayForecast.length} item{displayForecast.length === 1 ? '' : 's'}</span></div>
              {forecastGroups.length ? forecastGroups.map(([label, items]) => <div className={styles.forecastWeek} key={label}><h3>{label}</h3><ul>{items.map((item) => <li key={item.id || `${item.lineage_id}-${item.planned_date}`}><span className={styles.forecastDate}>{new Date(`${dateOnly(item.planned_date)}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span><div><strong>{item.subject}:</strong> {item.title}{item.description && <p>{item.description}</p>}{!draft && item.placement_kind === 'inferred' && <em> Provisional weekly-pattern placement</em>}{!draft && item.placement_kind === 'scheduled' && <em> Explicit calendar date</em>}{!draft && item.lesson_key && ['draft', 'approved', 'saved'].includes(item.readiness_state) && <><br /><a href={item.readiness_state === 'draft' ? buildLessonGeneratorReviewHref({ learnerId, lessonKey: item.lesson_key, source: 'syllabus', plannedDate: item.planned_date, occurrenceId: item.occurrence_id || '', expectedActiveRevisionId: syllabus?.active_revision?.id || '' }) : buildLessonWorkflowReturnHref({ source: 'syllabus', learnerId })}>{item.readiness_state === 'draft' ? 'Review draft' : 'Open in Syllabus'}</a></>}</div></li>)}</ul></div>) : <p className={styles.muted}>No learner-specific lessons are recorded yet.</p>}
            </section>
          </div> : <SyllabusDocument
              revision={syllabus.active_revision}
              forecastItems={syllabus.forecast_items}
              timelineItems={syllabus.timeline_items}
              role="facilitator"
              learnerId={learnerId}
              planTier={planTier}
              learnerName={selectedLearner?.name || ''}
              onOpenLearners={() => setLearnersOverlayVisibility(true)}
              onSelectLesson={(item, context) => setSelectedSyllabusLesson({ item, ...context })}
              onSelectReview={(item) => setSelectedSyllabusReview(item)}
              canScheduleLessons={canScheduleLessons && syllabusHydrated}
              noSchoolDates={syllabus.no_school_dates || []}
              onDayAction={syllabusHydrated ? openDayAction : null}
              onEditSection={planningAccess.can_change_intent && syllabusHydrated ? openSectionEditor : null}
              showPlanDetails={planningAccess.can_change_intent}
              proposedForecastItems={learningProposal?.proposal_revision?.base_revision_id === syllabus.active_revision.id ? (learningProposal.forecast_items || []) : []}
              proposedForecastTargetWeek={proposalForecastTargetWeek}
              forecastWindowEnd={forecastWindow.end}
              forecastBusy={forecastBusy}
              automaticForecast={automaticForecast}
              forecastPreferenceSaving={forecastPreferenceSaving}
              forecastPreferenceError={forecastPreferenceError}
              onAutomaticForecastChange={planningAccess.can_change_intent && syllabusHydrated && automaticForecast !== null ? saveAutomaticForecast : null}
              forecastError={forecastError}
              forecastMessage={learningMessage}
              onRetryForecast={planningAccess.can_change_intent && syllabusHydrated ? () => void createLearningForecast({ targetWeekStart: currentTargetForecastWeek }) : null}
              onForecastWeek={planningAccess.can_change_intent && syllabusHydrated ? (weekStart) => void createLearningForecast({ targetWeekStart: weekStart }) : null}
              materializingForecastLineage={materializingLineage}
              isForecastRecoveryRequired={(item) => recoveryRequiredLineages.has(item.lineage_id)}
              planningBusy={working || Boolean(materializingLineage)}
              onWeekChange={(weekStart) => setSelectedWeekStart(weekStart)}
              onViewChange={setActiveSyllabusView}
              reviewProjectionStatus={error && syllabus.review_projection_status === 'pending' ? 'unavailable' : syllabus.review_projection_status}
              historyLoading={historyNeeded && !historyReady && !historyError}
              historyReadError={historyNeeded ? historyError : ''}
              onRetryHistory={queueSyllabusRefresh}
              restoreWeekStart={selectedWeekStart}
              focusPlannedDate={returnFocus.plannedDate}
              focusLessonKey={returnFocus.lessonKey}
              focusOccurrenceId={returnFocus.occurrenceId}
              openFocusedLesson={returnFocus.open !== false}
              initialView={initialSyllabusView}
              today={syllabus.resolved_today}
              contentLoading={contentLoading && !Array.isArray(syllabus.timeline_items)}
            />}

          {selectedSyllabusReview && <SyllabusReviewOverlay
            item={selectedSyllabusReview}
            busy={reviewStarting}
            onClose={() => setSelectedSyllabusReview(null)}
            onStart={(item, instructionalTeacher) => void startSyllabusReview(item, instructionalTeacher)}
            onTeacherChange={(item, instructionalTeacher) => saveReviewTeacher(item, instructionalTeacher)}
            allowPreReadyTeacherChange
          />}

          {resolvedSyllabusLesson && <FacilitatorSyllabusLessonOverlay
            selection={resolvedSyllabusLesson}
            generationBusy={materializingLineage === resolvedSyllabusLesson.item?.lineage_id}
            actionBlockReason={lessonMutationBlockReason({ item: resolvedSyllabusLesson.item, suggested: resolvedSyllabusLesson.suggested, forecastBusy, materializingLineage, replacingLineage, planningBusy: working, hydrated: syllabusHydrated })}
            learnerId={learnerId}
            accessToken={token}
            planTier={planTier}
            resolvedToday={syllabus?.resolved_today || ''}
            activeRevisionId={syllabus?.active_revision?.id || ''}
            workflowSource="syllabus"
            onChanged={() => loadCurrent()}
            onClose={() => setSelectedSyllabusLesson(null)}
            onOpenLesson={(item) => openFacilitatorLessonWorkflow(item)}
            onTeacherAssignment={(item, teacher) => handleTeacherAssignment(item, teacher)}
            teacherBusy={teacherAssignmentBusy === selectedSyllabusLesson.occurrenceKey}
            canScheduleLessons={canScheduleLessons}
            onSchedule={(item) => { void handleLessonAction(item, { id: item.is_explicit_schedule ? 'reschedule' : 'schedule' }) }}
            onReviewHistory={(item) => openReviewHistory(item)}
            onScheduleSlate={(item) => { void handleLessonAction(item, { id: 'schedule_slate' }) }}
            onRemoveSlateSchedule={(item) => { void handleLessonAction(item, { id: 'remove_slate_schedule' }) }}
            slateBusy={slateAssignmentBusy === selectedSyllabusLesson.occurrenceKey}
            onEditConcept={editPlannedConcept}
            onRemoveConcept={async (item) => Boolean(await planningPost('remove', { lineageId: item.lineage_id }))}
            onUseExisting={(item) => {
              setSelectedSyllabusLesson(null)
              if (item?.origin === 'learning_forecast' && item?.lineage_id) {
                const proposal = proposalForLesson(item, learningProposal, syllabus?.forecast_items || [], syllabus?.active_revision?.id)
                if (proposal) {
                  void openLessonPicker(item.planned_date, { mode: 'bind', item, proposal })
                  return
                }
                if (!(syllabus?.forecast_items || []).some((row) => String(row.lineage_id) === String(item.lineage_id))) {
                  setError('This forecast item is no longer in the current proposal. Refresh the forecast before reusing a lesson.')
                  return
                }
              }
              void handleLessonAction(item, { id: 'use_existing' })
            }}
            onGenerate={(item) => {
              setSelectedSyllabusLesson(null)
              void materializeForecast(item, { proposal: proposalForLesson(item, learningProposal, syllabus?.forecast_items || [], syllabus?.active_revision?.id) })
            }}
            onGenerateWithChanges={(item, changeRequest) => generateForecastWithChanges(item, changeRequest)}
            onCreateOwnLesson={createOwnForecastLesson}
            canChangeIntent={planningAccess.can_change_intent}
            onRecordHistoricalActivity={async (item, activity) => { setSelectedSyllabusLesson(null); await handleRecordHistoricalActivity(item, activity) }}
            historicalActivityBusy={historicalActivityBusy === selectedSyllabusLesson.occurrenceKey}
            legacyWebbCompletion={legacyWebbCompletions[selectedSyllabusLesson.item?.lesson_key]}
          />}

          {editingSection && (syllabus?.has_active_syllabus || editingSection === 'teaching_guidance') && <SyllabusPlanEditor
            section={editingSection}
            revision={syllabus?.active_revision || draft || displayRevision}
            forecastItems={syllabus?.forecast_items || draft?.forecast_items || []}
            learnerId={learnerId}
            accessToken={token}
            today={syllabus?.resolved_today || draft?.effective_from || ''}
            portfolioAllowed={portfolioAllowed}
            onOpenPortfolio={openPortfolio}
            onClose={() => setEditingSection('')}
            onSaved={() => loadCurrent()}
          />}


          {dayActionDate && <SyllabusDayActionDialog
            date={dayActionDate}
            subjects={syllabus?.active_revision?.subjects || []}
            isNoSchool={Object.prototype.hasOwnProperty.call(noSchoolByDate, dayActionDate)}
            noSchoolReason={noSchoolByDate[dayActionDate] || ''}
            existingMoveToDate={(syllabus?.no_school_dates || []).find((row) => dateOnly(row?.date) === dayActionDate)?.move_to_date || ''}
            minimumMoveDate={syllabus?.resolved_today || ''}
            canGenerate={planningAccess.can_change_intent}
            canUseExisting={canScheduleLessons}
            busy={working}
            error={dayActionError}
            onClose={() => { setDayActionDate(''); setDayActionError('') }}
            onGenerate={createGeneratedDayLesson}
            onUseExisting={({ date }) => { setDayActionDate(''); void openLessonPicker(date) }}
            onMarkNoSchool={setNoSchoolDate}
            onClearNoSchool={clearNoSchoolDate}
          />}

          {scheduleDialog && <SyllabusScheduleDialog
            mode={scheduleDialog.mode}
            scheduledDate={scheduleDialog.scheduledDate}
            minimumDate={syllabus.resolved_today}
            item={scheduleDialog.item}
            lessons={scheduleLessons}
            loading={scheduleCatalogLoading}
            busy={scheduleBusy || Boolean(materializingLineage)}
            error={scheduleError}
            onClose={() => { setScheduleDialog(null); setScheduleError('') }}
            onDateChange={(scheduledDate) => setScheduleDialog((current) => ({ ...current, scheduledDate }))}
            onChooseLesson={(lesson) => scheduleDialog.mode === 'bind'
              ? materializeForecast(scheduleDialog.item, { proposal: scheduleDialog.proposal, existingLessonKey: lesson.lessonKey }).then((bound) => { if (bound) setScheduleDialog(null) })
              : saveLessonSchedule({ lessonKey: lesson.lessonKey, scheduledDate: scheduleDialog.scheduledDate })}
            onSubmit={() => saveLessonSchedule({ lessonKey: scheduleDialog.item?.lesson_key, scheduledDate: scheduleDialog.scheduledDate, scheduleId: scheduleDialog.scheduleId, forecastLineageId: scheduleDialog.item?.forecast_lineage_id || scheduleDialog.item?.lineage_id || '' })}
          />}

          {slateScheduler && (() => {
            const earliestDate = [dateOnly(slateScheduler.item?.planned_date), dateOnly(slateScheduler.resolvedToday)].filter(Boolean).sort().at(-1) || ''
            const occurrenceKey = slateScheduler.item?.source_occurrence_id || slateScheduler.item?.occurrence_id || slateScheduler.item?.id || ''
            return <div className={styles.editorBackdrop}><section className={styles.sectionEditor} role="dialog" aria-modal="true" aria-label={`Schedule Daily Review for ${slateScheduler.item?.title || 'lesson'}`}><header><h2>Schedule Daily Review</h2><button type="button" onClick={() => setSlateScheduler(null)}>Close</button></header>{error && <div className={styles.error} role="alert"><p>{syllabusRecoveryGuidance(error)}</p><div><button type="button" disabled={loading || working} onClick={() => void loadCurrent(learnerId)}>Refresh Syllabus</button>{planningAccess.can_change_intent && learnerId && syllabus?.active_revision?.id && <><button type="button" onClick={() => createGeneratedDayLesson({ date: failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10) })}>Create a lesson</button><button type="button" onClick={() => void openLessonPicker(failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10))}>Use an existing lesson</button><button type="button" onClick={() => openDayAction(failedLessonDate || syllabus.resolved_today || new Date().toISOString().slice(0, 10))}>Day options</button></>}</div></div>}<p>Schedule a separate Daily Review for <strong>{slateScheduler.item?.title}</strong>. This does not change the instructional teacher or complete the lesson.</p><label>Review teacher<select value={normalizeReviewTeacherSelection(slateScheduler.reviewTeacher)} onChange={(event) => setSlateScheduler({ ...slateScheduler, reviewTeacher: normalizeReviewTeacherSelection(event.target.value) })}>{REVIEW_TEACHER_SELECTION_IDS.map((id) => <option key={id} value={id}>{REVIEW_TEACHERS[id].icon} {REVIEW_TEACHERS[id].label}</option>)}</select></label><label>Daily Review date<input autoFocus type="date" min={earliestDate} value={slateScheduler.scheduledDate} onChange={(event) => setSlateScheduler({ ...slateScheduler, scheduledDate: event.target.value })} /></label><footer><button type="button" className={styles.secondaryButton} onClick={() => setSlateScheduler(null)}>Cancel</button><button type="button" className={styles.primaryButton} disabled={!slateScheduler.scheduledDate || slateAssignmentBusy === occurrenceKey} onClick={scheduleSlateSession}>{slateAssignmentBusy === occurrenceKey ? 'Scheduling…' : 'Schedule Daily Review'}</button></footer></section></div>
          })()}

          <GeneratePortfolioModal
            open={showPortfolio && portfolioAllowed}
            onClose={() => setShowPortfolio(false)}
            learnerId={learnerId}
            learnerName={selectedLearner?.name || ''}
            authToken={token}
            portal
          />

          {historyOccurrenceId && <LessonHistoryOverlay
            learnerId={learnerId}
            occurrenceId={historyOccurrenceId}
            accessToken={token}
            pageIdentity={currentPageIdentity}
            onClose={() => setHistoryOccurrenceId('')}
          />}

          {draft && !editingActiveSyllabus && <section className={styles.actions}><label>Reason for this revision<input value={draft.change_reason || ''} disabled={!planningAccess.can_change_intent} onChange={(event) => setDraft({ ...draft, change_reason: event.target.value })} placeholder={planningAccess.can_change_intent ? 'Optional' : 'Initial seed retained as proposed'} /></label><div><button className={styles.secondaryButton} onClick={() => setDraft(null)} disabled={working}>Cancel proposal</button><button className={styles.primaryButton} onClick={activate} disabled={working || !canActivateDraft}>{working ? 'Activating…' : 'Activate Syllabus'}</button></div></section>}
        </>
      )}
    </main>
  )
}
