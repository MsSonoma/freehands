"use client";

/**
 * Session Page V2 - Full Session Flow
 * 
 * Architecture:
 * - PhaseOrchestrator: Manages phase transitions (teaching â†’ comprehension â†’ exercise â†’ worksheet â†’ test â†’ closing)
 * - TeachingController: Manages definitions â†’ examples
 * - ComprehensionPhase: Manages question â†’ answer â†’ feedback
 * - ExercisePhase: Manages multiple choice/true-false questions with scoring
 * - WorksheetPhase: Manages fill-in-blank questions with text input
 * - TestPhase: Manages graded test questions with review
 * - ClosingPhase: Manages closing message
 * - AudioEngine: Self-contained playback
 * - Event-driven: Zero state coupling between components
 * 
 * Enable via localStorage flag: localStorage.setItem('session_architecture_v2', 'true')
 */

import { Suspense, useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { useLessonRefresh } from '@/app/session/useLessonRefresh'
import { useSearchParams, useRouter } from 'next/navigation';
import jsPDF from 'jspdf';
import { getSupabaseClient } from '@/app/lib/supabaseClient';
import { beginLessonOpeningTelemetry } from '@/app/lib/lessonOpeningTelemetry.js'
import { authorizeProtectedOccurrence, getProtectedBrowserSessionId, startWithRefreshedExecutionProof } from '@/app/lib/syllabus/executionClient';
import { getLearner } from '@/app/facilitator/learners/clientApi';
import { subscribeLearnerSettingsPatches } from '@/app/lib/learnerSettingsBus';
import { applyGoldenKeyToLesson, finalizeGoldenKeyForSession } from '@/app/lib/goldenKeyClient';
import { loadPhaseTimersForLearner } from '../utils/phaseTimerDefaults';
import SessionTimer from '../components/SessionTimer';
import useResponseIntervalClock from '../hooks/useResponseIntervalClock';
import { AudioEngine } from './AudioEngine';
import { TeachingController } from './TeachingController';
import { ComprehensionPhase } from './ComprehensionPhase';
import { ExercisePhase } from './ExercisePhase';
import { ExerciseConversationPhase } from './ExerciseConversationPhase';
import { WorksheetPhase } from './WorksheetPhase';
import { TestPhase } from './TestPhase';
import { ClosingPhase } from './ClosingPhase';
import { DiscussionPhase } from './DiscussionPhase';
import { PhaseOrchestrator } from './PhaseOrchestrator';
import { SnapshotService } from './SnapshotService';
import { canRestoreSnapshotForExecution, deriveResumePhaseFromSnapshot, rejectSnapshotForActiveExecution } from './resumePhase';
import { requireProtectedSessionCreation } from './protectedSessionBoundary.mjs';
import { TimerService } from './TimerService';
import { KeyboardService } from './KeyboardService';
import { OpeningActionsController } from './OpeningActionsController';
import PlayTimeExpiredOverlay from './PlayTimeExpiredOverlay';
import FullscreenPlayTimerOverlay from './FullscreenPlayTimerOverlay';
import TimerControlOverlay from '../components/TimerControlOverlay';
import SessionLearnerSettingsOverlay from '@/app/facilitator/learners/components/SessionLearnerSettingsOverlay';
import GamesOverlay from '../components/games/GamesOverlay';
import EventBus from './EventBus';
import { loadLesson, fetchTTS } from './services';
import { prefetchSonomaDiscussionDuringBaseline } from './sonomaBaselineDiscussionPrefetch.mjs';
import { SONOMA_SCRIPTED_OPENING } from './sonomaScriptedOpening.mjs';
import { ttsCache } from '../utils/ttsCache';
import { formatMcOptions, isMultipleChoice, isTrueFalse, formatQuestionForSpeech, ensureQuestionMark } from '../utils/questionFormatting';
import { buildAcceptableList, judgeAnswer } from './judging';
import { SAVED_ANSWER_RETRY_MESSAGE } from '@/app/lib/assessmentJudgmentTransport.mjs';
import { deriveCorrectAnswerText } from '../utils/questionFormatting';
import { getSnapshotStorageKey } from '../utils/snapshotPersistenceUtils';
import { ensurePinAllowed, requestFacilitatorPinException } from '@/app/lib/pinGate';
import FacilitatorOverrideModal from '@/app/components/FacilitatorOverrideModal';
import { previewFacilitatorQuestion, createFacilitatorSourceRevision } from '@/app/lib/facilitatorOverrideClient';
import { resolveFacilitatorQuestionSource, canCreateFacilitatorSourceRevision } from '@/app/lib/facilitatorOverrideProvenance.mjs';
import { normalizeFacilitatorQuestionCandidate } from '@/app/lib/facilitatorOverrideQuestion.mjs';
import { upsertMedal } from '@/app/lib/medalsClient';
import { appendTranscriptSegment, updateTranscriptLiveSegment } from '@/app/lib/transcriptsClient';
import { getStoredAssessments, saveAssessments, clearAssessments } from '../assessment/assessmentStore';
import { buildAssessmentPhaseSets, resolveLearnerAssessmentTarget } from '../assessment/assessmentSets';
import { requestRephrasedAssessmentTest } from '../assessment/testRephrase.mjs';
import { createAssessmentPdf, shareOrPreviewPdf as shareOrPreviewAssessmentPdf } from '../assessment/printPdf';
import CaptionPanel from '../components/CaptionPanel';
import SonomaBackgroundMusicControl from '../components/SonomaBackgroundMusicControl';
import StudyPanel from './StudyPanel';
import HelpReplaySentence from './HelpReplaySentence';
import { splitHelpSentences } from './helpSentenceReplay.mjs';
import VocabularyPanel from './VocabularyPanel';
import { normalizeLessonVocabulary, getVocabularyTerms, buildVocabularyPromptChunk } from '@/app/lib/lessonVocabulary.mjs';
import FeatureHelpToast from '../components/FeatureHelpToast';
import { detectProductHelp, getProductHelpFeature, getProductHelpScript } from '@/app/lib/productHelp.mjs';
import TypingConversationContext from '../components/TypingConversationContext';
import useTypingViewport, { shouldAutoFocusTextInput } from '../hooks/useTypingViewport';
import { useSonomaKeyboard } from '../../components/SonomaKeyboard';
import TeacherKeyboardMathWorkspace from '../../components/TeacherKeyboardMathWorkspace';
import { restoreDiscussionAwards, queueDiscussionAwards, acknowledgeDiscussionAward } from './discussionObjectiveAwards.mjs';
import { restoreDiscussionObjectivePlan } from './restoreDiscussionObjectivePlan.mjs';
import AutoGrowingSonomaTextarea from '../../components/AutoGrowingSonomaTextarea';
import { isMicrophoneCapturing, subscribeMicrophoneCapture } from '../utils/microphoneSession';
import SonomaWaitIndicator from '../components/SonomaWaitIndicator';
import { getSonomaWaitState, SONOMA_WAIT_LABELS } from './sonomaWaitState.mjs';
import { measureSonomaLandscapeRoom, resolveSonomaKeyboardClearance } from './sonomaKeyboardLayout.mjs';
import SessionVisualAidsCarousel from '../components/SessionVisualAidsCarousel';
import { useSessionTracking } from '@/app/hooks/useSessionTracking';
import { MasteryEvidenceClient } from '@/app/lib/masteryEvidence/client.js';
import { STAGE_2_EVIDENCE_EVENT_TYPES } from '@/app/lib/masteryEvidence/constants.js';
import { createLegacyItemFingerprint, summarizeEvidenceItem } from '@/app/lib/masteryEvidence/items.js';
import { buildItemIdentity } from '@/app/lib/masteryEvidence/identity.js';
import {
  ASSESSMENT_ROLES,
  analyzeAssessmentIsolation,
  buildInstructionalLessonView,
  getReservedAssessmentItems,
  roleForPhase,
  tagItemsForPhase,
} from '@/app/lib/masteryEvidence/assessmentIsolation.js';
import {
  BASELINE_EVIDENCE_PURPOSE,
  BASELINE_PROTOCOL_VERSION,
  BASELINE_REPLAY_MODE,
  getUnscoredBaselineReplayPlan,
  BASELINE_STATUSES,
  BASELINE_UNAVAILABLE_REASONS,
  buildBaselinePlan,
  hasInstructionBegunFromSnapshot,
} from '@/app/lib/masteryEvidence/baseline.js';
import {
  INDEPENDENT_MASTERY_PROTOCOL_VERSION,
  INDEPENDENCE_REASONS,
  MASTERY_CHECK_ROLES,
  buildMasteryEligibilityContext,
  classifyMasteryOutcome,
  qualifyMasteryOpportunity,
} from '@/app/lib/masteryEvidence/mastery.js';
import {
  RETENTION_EVIDENCE_PURPOSE,
  RETENTION_PROTOCOL_VERSION,
  RETENTION_QUALIFICATION_STATUSES,
  buildRetentionPlan,
  classifyRetentionOutcome,
  qualifyRetentionOpportunity,
} from '@/app/lib/masteryEvidence/retention.js';
import SessionTakeoverDialog from '../components/SessionTakeoverDialog';
import { featuresForTier, resolveEffectiveTier } from '@/app/lib/entitlements';
import PageTutorialOverlay from '@/app/components/PageTutorialOverlay';
import { shouldAutoShowSessionTutorial } from '@/app/learn/demoLearner.mjs';
import {
  createSonomaResponseTurn,
  isSameSonomaTurnScope,
  isSonomaActivitySnoozed,
  markSonomaLearnerActivity,
  newSonomaTurnId,
  pauseSonomaResponseTurn,
  resumeSonomaResponseTurn,
  sonomaReminderForStage,
  sonomaPlayDependentReminder,
  sonomaPlayDeadlineStage,
  sonomaPlayDeadlineMessage,
  SONOMA_PLAY_BREAK_LOST_MESSAGE,
  sonomaReminderStageForElapsed,
  normalizeSonomaPaperWritingMinutes,
  SONOMA_PAPER_WRITING_PROMPT,
  sonomaResponseElapsedSeconds,
} from './sonomaResponsePacing.mjs';
import { createSonomaAttentionNotification, recordSonomaPacingEvent } from '@/app/lib/sonomaResponsePacingClient.js';
import { createWorkTimerReward, restoreWorkTimerReward, recordWorkTimerStall, forfeitNextPlayBreak, nextPlayBreakForfeited, correctWorkTimerStall, getWorkTimerRewardStatus } from '@/app/session/utils/workTimerModes.mjs';

const SESSION_TUTORIAL_STEPS = [
  {
    icon: '\ud83c\udf93',
    title: "Welcome to Ms. Sonoma's Classroom",
    body: "This is your lesson space! Ms. Sonoma will guide you through each part of the lesson step by step.",
  },
  {
    icon: '\ud83d\udcd6',
    title: 'Teaching Phase',
    body: 'Ms. Sonoma reads the lesson to you. Tap any Ms. Sonoma sentence to hear that sentence again, or press Next Sentence to move forward.',
  },
  {
    icon: '?',
    title: 'Ask a Question',
    body: 'Tap the blue question button when you have your own question about the lesson. Ms. Sonoma will answer it and keep the question separate from your regular work.',
  },
  {
    icon: '\u{1F91A}',
    title: 'Study Something That Does Not Make Sense',
    body: 'Tap the hand beside a Ms. Sonoma sentence to study that exact part. You can ask for another explanation, say you still do not understand, or explain what is confusing you. Use Words to open the lesson vocabulary anytime during learning.',
  },
  {
    icon: '\u23f1\ufe0f',
    title: 'Session Timer',
    body: 'The timer in the corner shows how long your session has been running. The phase bar at the top tells you which part of the lesson you are in.',
  },
  {
    icon: '\u23f3',
    title: 'Work Timer',
    body: 'During Comprehension, Exercises, and Worksheets, a countdown timer appears. Finishing your work before it runs out helps you earn a Golden Key!',
  },
  {
    icon: '\u25b6\ufe0f',
    title: 'Play Timer',
    body: 'After a work phase you earn free play time as a reward. The play timer counts down your break \u2014 enjoy it!',
  },
  {
    icon: '\ud83d\udcdd',
    title: 'Live Transcript',
    body: 'Everything Ms. Sonoma says is captured in the transcript panel. Scroll up anytime to re-read something from the lesson.',
  },
  {
    icon: '\ud83c\udfaf',
    title: 'Questions per Phase',
    body: 'Each phase has a set number of questions, configured by your teacher. Complete them all to finish the lesson and earn a medal!',
  },
];

// Test Review UI Component (matches V1)
function TestReviewUI({ testGrade, generatedTest, timerService, workPhaseCompletions, workTimeRemaining, goldenKeysEnabled, workReward, onOverrideAnswer, onCompleteReview, openReviewKeyboard, isMobileLandscape, isMobilePortrait, footerHeight }) {
  const { score, totalQuestions, percentage, grade: letterGrade, answers } = testGrade;
  const [reviewDrafts, setReviewDrafts] = useState({});
  const [reviewError, setReviewError] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);
  
  const tierForPercent = (pct) => {
    if (pct >= 90) return 'gold';
    if (pct >= 80) return 'silver';
    if (pct >= 70) return 'bronze';
    return null;
  };
  
  const emojiForTier = (tier) => {
    if (tier === 'gold') return '🥇';
    if (tier === 'silver') return '🥈';
    if (tier === 'bronze') return '🥉';
    return '';
  };
  
  const tier = percentage == null ? null : tierForPercent(percentage);
  const medal = emojiForTier(tier);
  
  const card = { 
    background: '#ffffff', 
    border: '1px solid #e5e7eb', 
    borderRadius: 12, 
    padding: 16, 
    boxShadow: '0 2px 10px rgba(0,0,0,0.04)'
  };
  
  const badge = (status) => {
    const palette = status === 'correct'
      ? ['rgba(16,185,129,0.14)', '#065f46', 'rgba(16,185,129,0.35)']
      : status === 'partial'
        ? ['rgba(245,158,11,0.16)', '#92400e', 'rgba(245,158,11,0.35)']
        : status === 'ungraded'
          ? ['rgba(100,116,139,0.12)', '#334155', 'rgba(100,116,139,0.35)']
          : ['rgba(239,68,68,0.14)', '#7f1d1d', 'rgba(239,68,68,0.35)'];
    return { display: 'inline-block', padding: '2px 8px', borderRadius: 999,
      fontWeight: 800, fontSize: 12, background: palette[0], color: palette[1],
      border: `1px solid ${palette[2]}` };
  };
  
  const btn = {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #d1d5db',
    background: '#f9fafb',
    color: '#374151',
    fontWeight: 600,
    fontSize: 14,
    cursor: 'pointer',
    transition: 'all 0.15s ease'
  };
  
  const workPhases = ['discussion', 'comprehension', 'exercise', 'worksheet', 'test'];

  const getPhaseTime = (phaseKey) => {
    try {
      return timerService?.getWorkPhaseTime?.(phaseKey) || null;
    } catch {
      return null;
    }
  };

  const onTimeCount = (() => {
    try {
      if (!timerService?.getWorkPhaseTime) {
        return Object.values(workPhaseCompletions || {}).filter(Boolean).length;
      }
      return workPhases.reduce((acc, phaseKey) => {
        const t = getPhaseTime(phaseKey);
        return acc + (t?.completed && t.onTime ? 1 : 0);
      }, 0);
    } catch {
      return Object.values(workPhaseCompletions || {}).filter(Boolean).length;
    }
  })();

  const countUpRewardStatus = workReward?.settings?.style === 'countup' ? getWorkTimerRewardStatus(workReward) : null;
  const meetsGoldenKey = (() => {
    try {
      if (!goldenKeysEnabled) return false;
      if (countUpRewardStatus) return countUpRewardStatus.eligible;
      const status = timerService?.getGoldenKeyStatus?.();
      if (status && typeof status.eligible === 'boolean') return status.eligible;
      return onTimeCount >= 3;
    } catch {
      return onTimeCount >= 3;
    }
  })();
  
  const formatQuestionForDisplay = (q) => {
    if (typeof q === 'string') return q;
    return q?.question || q?.text || '';
  };
  
  return (
    <div style={{ 
      display: 'flex', 
      flexDirection: 'column', 
      gap: 12, 
      overflow: 'auto',
      paddingTop: 8, 
      paddingBottom: 8,
      height: isMobileLandscape ? '100%' : `calc(100dvh - ${footerHeight || 80}px - 16px)`,
      maxHeight: isMobileLandscape ? '100%' : `calc(100dvh - ${footerHeight || 80}px - 16px)`,
      WebkitOverflowScrolling: 'touch'
    }}>
      <div style={{ 
        ...card, 
        display: 'flex', 
        alignItems: 'center', 
        justifyContent: 'space-between', 
        gap: 12, 
        position: 'sticky', 
        top: 0, 
        zIndex: 5, 
        background: '#ffffff' 
      }}>
        <div style={{ fontSize: 'clamp(1.1rem, 2.4vw, 1.4rem)', fontWeight: 800, color: '#065f46' }}>
          {percentage == null ? 'Grade pending' : `${percentage}% grade · ${score}/${totalQuestions} points`}
        </div>
        <div style={{ fontSize: 'clamp(1.2rem, 2.6vw, 1.5rem)' }} aria-label="Medal preview">{medal}</div>
      </div>
      
      <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontWeight: 800 }}>Work timers</div>
        {goldenKeysEnabled ? (
          <div style={{ fontWeight: 700, color: meetsGoldenKey ? '#065f46' : '#7f1d1d' }}>
            {countUpRewardStatus
              ? `Golden Key ${meetsGoldenKey ? 'eligible' : 'not eligible'} (${countUpRewardStatus.stallCount} stalls, ${countUpRewardStatus.allowance} allowed)`
              : (meetsGoldenKey ? 'Golden key eligible (3+ on-time work timers)' : 'Golden key not yet met (needs 3 on-time work timers)')}
          </div>
        ) : null}
        {!isMobilePortrait && !countUpRewardStatus && (
          <>
            <div style={{ fontSize: 13, color: '#4b5563' }}>Play timers are ignored here.</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
              {workPhases.map((p) => {
                const t = getPhaseTime(p);
                const onTime = !!(t?.completed && t.onTime);
                const remainingLabel = t ? t.remainingFormatted : '—';
                const statusText = !t
                  ? 'not completed'
                  : (t.completed ? (onTime ? 'on time' : 'timed out') : 'in progress');
                const statusColor = !t
                  ? '#374151'
                  : (t.completed ? (onTime ? '#065f46' : '#7f1d1d') : '#374151');
                return (
                  <div key={p} style={{ 
                    padding: '6px 8px', 
                    border: '1px solid #e5e7eb', 
                    borderRadius: 8, 
                    background: '#f9fafb', 
                    display: 'flex', 
                    flexDirection: 'column', 
                    gap: 2 
                  }}>
                    <div style={{ fontWeight: 700, textTransform: 'capitalize', fontSize: 12 }}>{p}</div>
                    <div style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 13 }}>{remainingLabel}</div>
                    <div style={{ fontSize: 11, color: statusColor }}>{statusText}</div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {isMobilePortrait && !countUpRewardStatus && (
          <div style={{ fontSize: 13, color: '#4b5563' }}>{onTimeCount} of {workPhases.length} phases on time · Play timers excluded</div>
        )}
      </div>
      
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {answers && answers.map((answerData, i) => {
          const status = answerData.judgmentStatus || (answerData.isCorrect ? 'correct' : 'incorrect');
          const ok = status === 'correct';
          const draft = reviewDrafts[i] || { status: '', reason: '' };
          const num = i + 1;
          const stem = formatQuestionForDisplay(answerData.question);
          const userAns = answerData.userAnswer || '';
          const expectedText = answerData.correctAnswer || '';
          
          return (
            <div key={i} style={card}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ fontWeight: 800 }}>Question {num}</div>
                <span style={badge(status)}>{status === 'correct' ? 'Correct' : status === 'partial' ? 'Partially correct' : status === 'ungraded' ? 'Pending review' : answerData.skipped ? 'Skipped' : 'Needs correction'}</span>
              </div>
              <div style={{ marginTop: 8, color: '#111827', fontWeight: 600 }}>{stem}</div>
              <div style={{ marginTop: 6, color: '#374151' }}>
                <span style={{ fontWeight: 700 }}>Your answer:</span> {userAns || <em style={{ color: '#6b7280' }}>No answer</em>}
              </div>
              {expectedText ? (
                <div style={{ marginTop: 4, color: '#4b5563' }}>
                  <span style={{ fontWeight: 700 }}>Expected answer:</span> {expectedText}
                </div>
              ) : null}
              {answerData.judgmentReason && (
                <p style={{ marginTop: 7, fontSize: 13 }}><strong>Why:</strong> {answerData.judgmentReason}</p>
              )}
              {answerData.initialJudgment && (
                <p style={{ marginTop: 7, fontSize: 12, color: '#4b5563' }}>
                  Initial judgment: {answerData.initialJudgment.status} — {answerData.initialJudgment.reason || 'No reason recorded'}
                </p>
              )}
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <label style={{ fontSize: 13, fontWeight: 700 }}>Facilitator review (PIN required)</label>
                <select
                  value={draft.status}
                  onChange={e => setReviewDrafts(prev => ({ ...prev, [i]: { ...draft, status: e.target.value } }))}
                  style={{ padding: 8, borderRadius: 7, border: '1px solid #cbd5e1' }}
                  aria-label={`Revised judgment for question ${num}`}
                >
                  <option value="">Select judgment</option>
                  <option value="correct">Correct · 1 point</option>
                  <option value="partial">Partially correct · half point</option>
                  <option value="incorrect">Incorrect · 0 points</option>
                </select>
                <textarea
                  value={draft.reason}
                  onChange={e => setReviewDrafts(prev => ({ ...prev, [i]: { ...draft, reason: e.target.value } }))}
                  placeholder="Reason for this grading decision"
                  aria-label={`Review reason for question ${num}`}
                  rows={2}
                  inputMode="none"
                  onPointerDown={(event) => openReviewKeyboard(event, (value) =>
                    setReviewDrafts(prev => ({ ...prev, [i]: { ...prev[i], status: prev[i]?.status || '', reason: value } })))}
                  style={{ padding: 8, borderRadius: 7, border: '1px solid #cbd5e1' }}
                />
                <button type="button" style={btn} disabled={reviewSaving || !draft.status || !draft.reason.trim()}
                  onClick={async () => {
                    setReviewSaving(true);
                    setReviewError('');
                    try {
                      await onOverrideAnswer(i, draft.status, draft.reason.trim());
                      setReviewDrafts(prev => ({ ...prev, [i]: { status: '', reason: '' } }));
                    } catch (error) { setReviewError(error?.message || 'The review could not be saved.'); }
                    finally { setReviewSaving(false); }
                  }}
                >{reviewSaving ? 'Saving review...' : 'Apply grading review'}</button>
                {reviewError && <p role="alert" style={{ fontSize: 12, color: '#991b1b' }}>{reviewError}</p>}
              </div>
            </div>
          );
        })}
      </div>
      
      <div style={{ height: 80 }} />
    </div>
  );
}

// Derive a canonical lesson key (filename only, no subject prefix, no .json) for per-learner persistence.
function deriveCanonicalLessonKey({ lessonData, lessonId }) {
  try {
    // Prefer explicit lesson key/id, fall back to URL param.
    const base = getSnapshotStorageKey({ lessonData, lessonParam: lessonId });
    return base || '';
  } catch {
    try {
      let key = lessonData?.key || lessonData?.id || lessonId || '';
      if (key.includes('/')) key = key.split('/').pop();
      return String(key || '').replace(/\.json$/i, '');
    } catch {
      return '';
    }
  }
}

// Timeline constants
const timelinePhases = ["discussion", "exercise", "worksheet", "test"];
const phaseLabels = {
  discussion: "Discussion",
  exercise: "Exercise",
  worksheet: "Worksheet",
  test: "Test",
};

const normalizePhaseAlias = (phase) => {
  if (!phase) return null;
  if (phase === "grading" || phase === "congrats") return "test";
  if (phase === "complete") return "closing";
  return phase;
};

// Timeline component
function Timeline({ timelinePhases, timelineHighlight, compact = false, onJumpPhase }) {
  const columns = Array.isArray(timelinePhases) && timelinePhases.length > 0 ? timelinePhases.length : 5;
  const gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  const containerRef = useRef(null);
  const [labelFontSize, setLabelFontSize] = useState('1rem');

  // Compute a shared font size so the longest label fits within a single column
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const BASE = 16; // px for measurement
    const MIN = 12;  // px - keep readable on small screens
    const MAX = 20;  // px - permit larger labels on wider screens
    const PADDING_X = 18 * 2 + 4; // left+right padding plus a little slack for borders

    const labels = (Array.isArray(timelinePhases) ? timelinePhases : []).map(k => String(phaseLabels[k] || ''));
    if (!labels.length) return;

    const compute = () => {
      const totalWidth = el.clientWidth || 0;
      if (totalWidth <= 0) { setLabelFontSize('1rem'); return; }
      const colWidth = totalWidth / columns;
      const available = Math.max(0, colWidth - PADDING_X);

      // Build a hidden measurer span to measure widths at BASE size and bold weight (worst case)
      const meas = document.createElement('span');
      meas.style.position = 'fixed';
      meas.style.left = '-99999px';
      meas.style.top = '0';
      meas.style.whiteSpace = 'nowrap';
      meas.style.visibility = 'hidden';
      const cs = window.getComputedStyle(el);
      meas.style.fontFamily = cs.fontFamily || 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial';
      meas.style.fontWeight = '700'; // measure bold to avoid overflow when highlighted
      meas.style.fontSize = `${BASE}px`;
      document.body.appendChild(meas);
      let maxLabelWidth = 0;
      for (const text of labels) {
        meas.textContent = text;
        const w = meas.getBoundingClientRect().width;
        if (w > maxLabelWidth) maxLabelWidth = w;
      }
      document.body.removeChild(meas);

      if (maxLabelWidth <= 0 || available <= 0) { setLabelFontSize('1rem'); return; }
      const scale = Math.min(1, available / maxLabelWidth);
      const next = Math.max(MIN, Math.min(MAX, Math.floor(BASE * scale)));
      // Map px -> rem using current root font-size for consistent scaling
      const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const nextRem = Math.max(0.5, next / rootPx);
      setLabelFontSize(`${nextRem}rem`);
    };

    // Initial compute + observe container size changes
    compute();
    const ro = new ResizeObserver(() => compute());
    try { ro.observe(el); } catch {}
    // Recompute on window orientation changes
    const onResize = () => compute();
    window.addEventListener('resize', onResize);
    return () => {
      try { ro.disconnect(); } catch {}
      window.removeEventListener('resize', onResize);
    };
  }, [timelinePhases, columns]);

  return (
    <div ref={containerRef} style={{ display: "grid", gridTemplateColumns, gap: 'clamp(0.25rem, 0.8vw, 0.5rem)', marginBottom: compact ? 'clamp(0.125rem, 0.6vw, 0.25rem)' : 'clamp(0.25rem, 1vw, 0.625rem)', width: '100%', minWidth: 0, position: 'relative', zIndex: 50, padding: 'clamp(0.125rem, 0.6vw, 0.375rem)', boxSizing: 'border-box' }}>
      {timelinePhases.map((phaseKey) => (
        <div
          key={phaseKey}
          onClick={onJumpPhase ? () => onJumpPhase(phaseKey) : undefined}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            boxSizing: 'border-box',
            padding: compact ? 'clamp(3px, 0.6vw, 6px) clamp(8px, 1.4vw, 12px)' : 'clamp(6px, 1vw, 10px) clamp(14px, 2vw, 18px)',
            borderRadius: 12,
            background: timelineHighlight === phaseKey ? "#c7442e" : "#e5e7eb",
            color: timelineHighlight === phaseKey ? "#fff" : "#374151",
            fontWeight: timelineHighlight === phaseKey ? 700 : 500,
            boxShadow: timelineHighlight === phaseKey ? "0 0 0 3px #c7442e, 0 2px 8px #c7442e" : undefined,
            border: "2px solid transparent",
            fontSize: labelFontSize,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            minWidth: 0,
            cursor: onJumpPhase ? 'pointer' : 'default',
            userSelect: 'none',
            transition: 'background 120ms ease, transform 120ms ease'
          }}
        >
          {phaseLabels[phaseKey]}
        </div>
      ))}
    </div>
  );
}

export default function SessionPageV2() {
  return (
    <Suspense fallback={null}>
      <SessionPageV2Inner />
    </Suspense>
  );
}

// Export inner component for direct test route
export { SessionPageV2Inner };

function SessionPageV2Inner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  // Preserve caret focus while the application-owned keyboard is active.
  const typingViewport = useTypingViewport({ preserveTouchFocus: true });
  const sonomaKeyboard = useSonomaKeyboard();
  const keyboardClearance = resolveSonomaKeyboardClearance({
    customOpen: Boolean(sonomaKeyboard.active),
    customHeight: sonomaKeyboard.keyboardHeight,
    nativeVisible: typingViewport.keyboardVisible,
    nativeInset: typingViewport.keyboardInset,
  });
  const openSonomaTextInput = (event, updateValue) => {
    const element = event.currentTarget;
    if (element.disabled || element.readOnly) return;
    sonomaKeyboard.open({
      ref: { current: element },
      layout: 'text',
      theme: { label: 'Ms. Sonoma Keyboard', background: '#f8e9e5', color: '#722b21', accent: '#c7442e' },
      onChange: (value) => { updateValue(value); noteSonomaLearnerActivity(); },
    });
  };
  const [showTutorial, setShowTutorial] = useState(false);

  // Auto-show session tutorial on first visit
  useEffect(() => {
    try {
      const learnerId = localStorage.getItem('learner_id');
      const tutorialSeen = Boolean(localStorage.getItem('ms_session_tutorial_seen'));
      if (shouldAutoShowSessionTutorial({ learnerId, tutorialSeen })) {
        setShowTutorial(true);
      }
    } catch {}
  }, []);

  const lessonId = searchParams?.get('lesson') || '';
  const subjectParam = searchParams?.get('subject') || 'math'; // Subject folder for lesson lookup
  const learnerIdParam = searchParams?.get('learnerId') || '';
  const occurrenceIdParam = searchParams?.get('occurrenceId') || '';
  const regenerateParam = searchParams?.get('regenerate'); // Support generated lessons
  const goldenKeyFromUrl = searchParams?.get('goldenKey') === 'true';

  // Stable browser identity. Persist across tabs and refreshes in this browser profile so
  // an ordinary same-device continuation is never misclassified as a cross-device takeover.
  const [browserSessionId] = useState(() => getProtectedBrowserSessionId());
  
  const videoRef = useRef(null);
  const transcriptRef = useRef(null);
  const audioEngineRef = useRef(null);
  const captionReplayAudioRef = useRef(null);
  const captionReplayRequestRef = useRef(0);
  const studyAudioEngineRef = useRef(null);
  const studyResumeMainAudioRef = useRef(false);
  const askResumeMainAudioRef = useRef(false);
  const askExitAudioTokenRef = useRef(0);
  const wordsResumeMainAudioRef = useRef(false);
  const eventBusRef = useRef(null); // Shared EventBus for all services
  const orchestratorRef = useRef(null);
  const snapshotServiceRef = useRef(null);
  const timerServiceRef = useRef(null);
  const keyboardServiceRef = useRef(null);
  const teachingControllerRef = useRef(null);
  const answerInputRef = useRef(null);
  const openingActionInputRef = useRef(null);
  const openingActionsControllerRef = useRef(null);
  const openingActionActiveRef = useRef(false);
  const showWordsRef = useRef(false);
  const askReturnQuestionRef = useRef('');
  const askExitSpeechLockRef = useRef(false);
  const comprehensionPhaseRef = useRef(null);
  const discussionPhaseRef = useRef(null);
  const exercisePhaseRef = useRef(null);
  const worksheetPhaseRef = useRef(null);
  const testPhaseRef = useRef(null);
  const closingPhaseRef = useRef(null);
  const sessionLearnerIdRef = useRef(null); // pinned learner id for this session
  const pendingPlayTimersRef = useRef({}); // track phases waiting to start play timer after init
  const timelineJumpForceFreshPhaseRef = useRef(null); // timeline jumps should show opening actions, not resume mid-phase
  const timelineJumpTimerStartedRef = useRef(null); // track which phase had timer started by timeline jump (prevent double-start)
  const timelineJumpInProgressRef = useRef(false); // Debounce timeline jumps
  const startOverInProgressRef = useRef(false); // Debounce Start Over to prevent concurrent handler executions
  const preBeginConflictIntervalRef = useRef(null); // repeating conflict watch before Begin is clicked
  const pendingTimerStateRef = useRef(null);
  const lastTimerPersistAtRef = useRef(0);
  const startSessionRef = useRef(null);
  const sessionStartedAtRef = useRef(null); // ISO timestamp set when user clicks Begin/Resume for this window
  const masteryEvidenceClientRef = useRef(null);
  const masteryEvidenceSkipNextPhaseTransitionRef = useRef(false);
  const masteryEvidencePhaseRunsRef = useRef({});
  const masteryEvidenceExposureRef = useRef(new Map());
  const sessionTranscriptStartIdxRef = useRef(0); // # of lines restored from prior sessions; new lines start at this index
  const resumePhaseRef = useRef(null);
  const deferClosingStartUntilAudioEndRef = useRef(false);
  
  const lessonOpeningProbeRef = useRef(null);
  const lessonMountTimeRef = useRef(typeof window !== 'undefined' ? performance.now() : undefined);
  useEffect(() => () => lessonOpeningProbeRef.current?.cancel(), []);
  const [lessonData, setLessonData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [executionAuthorization, setExecutionAuthorization] = useState(subjectParam === 'demo' ? 'allowed' : 'pending');
  const [executionAuthorizationError, setExecutionAuthorizationError] = useState(null);
  const [authorizedOccurrenceId, setAuthorizedOccurrenceId] = useState('');
  const [authorizedResumeBrowserSessionId, setAuthorizedResumeBrowserSessionId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function authorizeExecution() {
      if (subjectParam === 'demo') {
        setExecutionAuthorization('allowed');
        return;
      }
      setExecutionAuthorization('pending');
      setExecutionAuthorizationError(null);
      setAuthorizedResumeBrowserSessionId(null);
      try {
        const learnerId = learnerIdParam || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : '');
        if (!learnerId || !lessonId) throw new Error('A learner and Syllabus lesson occurrence are required.');
        const supabase = getSupabaseClient();
        const { data: sessionResult } = await supabase?.auth.getSession() || {};
        const token = sessionResult?.session?.access_token;
        if (!token) throw new Error('Sign in is required to authorize this Syllabus lesson.');
        const lessonKey = `${subjectParam}/${lessonId.endsWith('.json') ? lessonId : `${lessonId}.json`}`;
        const requestAuthorization = async (exceptionPin) => {
          const response = await fetch('/api/syllabus/execution', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ learnerId, lessonKey, occurrenceId: occurrenceIdParam, instructionalTeacher: 'sonoma', ...(exceptionPin ? { exceptionPin } : {}) }),
          });
          return { response, json: await response.json().catch(() => ({})) };
        };
        let result = await requestAuthorization();
        if (result.response.status === 409 && result.json?.code === 'SYLLABUS_EXECUTION_PIN_REQUIRED') {
          const pin = await requestFacilitatorPinException({ message: result.json.error });
          if (!pin) throw new Error('This Syllabus occurrence was not authorized.');
          result = await requestAuthorization(pin);
        }
        if (!result.response.ok || !result.json?.ok || !result.json?.occurrenceId || result.json?.instructionalTeacher !== 'sonoma') throw new Error(result.json?.error || 'This lesson is not assigned to Ms. Sonoma.');
        if (!cancelled) {
          setAuthorizedOccurrenceId(result.json.occurrenceId);
          setAuthorizedResumeBrowserSessionId(result.json.resumeBrowserSessionId || null);
          setExecutionAuthorization('allowed');
        }
      } catch (cause) {
        if (!cancelled) {
          setAuthorizedResumeBrowserSessionId(null);
          setExecutionAuthorization('denied');
          setExecutionAuthorizationError(cause?.message || 'This Syllabus occurrence is not authorized.');
        }
      }
    }
    authorizeExecution();
    return () => { cancelled = true; };
  }, [learnerIdParam, lessonId, occurrenceIdParam, subjectParam]);

  // Canonical per-lesson persistence key (lesson == session identity)
  const lessonKey = useMemo(() => deriveCanonicalLessonKey({ lessonData, lessonId }), [lessonData, lessonId]);

  // Golden Key lookup/persistence key MUST match V1 + /learn convention.
  // V1 stored golden keys under `${subject}/${lesson}` (including .json when present).
  const goldenKeyLessonKey = useMemo(() => {
    if (!subjectParam || !lessonId) return '';
    return `${subjectParam}/${lessonId}`;
  }, [subjectParam, lessonId]);

  // Normalized key for visual aids (strips folder prefixes so the same lesson shares visual aids)
  const visualAidsLessonKey = useMemo(() => {
    const raw = lessonId || lessonData?.key || lessonKey || '';
    if (!raw) return null;

    // Visual aids are stored using a file-style key (typically includes .json).
    // Normalize to filename-only and force a .json suffix so session matches editor saves.
    let key = String(raw);
    if (key.includes('/')) key = key.split('/').pop();
    key = key.replace(/^(generated|facilitator|math|science|language-arts|social-studies|demo)\//, '');
    key = key.replace(/\.json$/i, '');
    if (!key) return null;
    return `${key}.json`;
  }, [lessonId, lessonData?.key, lessonKey]);
  
  const [currentPhase, setCurrentPhase] = useState('idle');
  const [completionCommitState, setCompletionCommitState] = useState('idle');
  const completionPayloadRef = useRef(null);
  const completionCommitInFlightRef = useRef(false);
  const currentPhaseRef = useRef('idle');
  useEffect(() => {
    currentPhaseRef.current = currentPhase;
  }, [currentPhase]);

  // Index into transcriptLines at which the test phase began.
  // Used to hide pre-test captions in CaptionPanel during the test.
  const [testCaptionStartIndex, setTestCaptionStartIndex] = useState(-1);
  
  const [teachingStage, setTeachingStage] = useState('idle');
  const [teachingLoading, setTeachingLoading] = useState(false);
  const [gradingRetry, setGradingRetry] = useState(null);
  const pendingGradeRef = useRef(null);
  const [exerciseGradePending, setExerciseGradePending] = useState(false);
  const [comprehensionSubmitting, setComprehensionSubmitting] = useState(false);
  const [worksheetSubmitting, setWorksheetSubmitting] = useState(false);
  const [testSubmitting, setTestSubmitting] = useState(false);
  const [congratsTtsUrl, setCongratsTtsUrl] = useState(null);
  const [sentenceIndex, setSentenceIndex] = useState(0);
  const [totalSentences, setTotalSentences] = useState(0);
  const [isInSentenceMode, setIsInSentenceMode] = useState(true);

  const [baselineState, setBaselineState] = useState('idle'); // idle | awaiting-response | complete | unavailable
  const baselineStateRef = useRef('idle');
  useEffect(() => {
    baselineStateRef.current = baselineState;
  }, [baselineState]);
  const [baselinePlan, setBaselinePlan] = useState(null);
  const baselinePlanRef = useRef(null);
  const [baselineIndex, setBaselineIndex] = useState(0);
  const baselineIndexRef = useRef(0);
  useEffect(() => {
    baselineIndexRef.current = baselineIndex;
  }, [baselineIndex]);
  const [baselineAnswer, setBaselineAnswer] = useState('');
  const [baselineMessage, setBaselineMessage] = useState('');
  const [baselineSubmitting, setBaselineSubmitting] = useState(false);
  const baselineInstructionTargetRef = useRef(null);
  const baselineGreetingPlayedRef = useRef(false);
  const freshDiscussionRef = useRef(false);
  const baselineDiscussionPrefetchRef = useRef(null);
  useEffect(() => () => {
    baselineDiscussionPrefetchRef.current?.task.cancel();
    baselineDiscussionPrefetchRef.current = null;
  }, [lessonId, learnerIdParam, occurrenceIdParam]);
  const baselineResponsesRef = useRef([]);
  
  const [comprehensionState, setComprehensionState] = useState('idle');
  const comprehensionStateRef = useRef('idle');
  useEffect(() => {
    comprehensionStateRef.current = comprehensionState;
  }, [comprehensionState]);
  const [currentComprehensionQuestion, setCurrentComprehensionQuestion] = useState(null);
  const [comprehensionScore, setComprehensionScore] = useState(0);
  const [comprehensionTotalQuestions, setComprehensionTotalQuestions] = useState(0);
  const [comprehensionAnswer, setComprehensionAnswer] = useState('');
  const [comprehensionTimerMode, setComprehensionTimerMode] = useState('play');
  
  const [exerciseState, setExerciseState] = useState('idle');
  const exerciseStateRef = useRef('idle');
  useEffect(() => {
    exerciseStateRef.current = exerciseState;
  }, [exerciseState]);
  const [currentExerciseQuestion, setCurrentExerciseQuestion] = useState(null);
  const [exerciseScore, setExerciseScore] = useState(0);
  const [exerciseTotalQuestions, setExerciseTotalQuestions] = useState(0);
  const [exerciseCurrentQuestionIndex, setExerciseCurrentQuestionIndex] = useState(0);
  const [selectedExerciseAnswer, setSelectedExerciseAnswer] = useState('');
  const [exerciseTimerMode, setExerciseTimerMode] = useState('play');
  
  const [worksheetState, setWorksheetState] = useState('idle');
  const worksheetStateRef = useRef('idle');
  useEffect(() => {
    worksheetStateRef.current = worksheetState;
  }, [worksheetState]);
  const [currentWorksheetQuestion, setCurrentWorksheetQuestion] = useState(null);
  const [worksheetScore, setWorksheetScore] = useState(0);
  const [worksheetTotalQuestions, setWorksheetTotalQuestions] = useState(0);
  const [worksheetAnswer, setWorksheetAnswer] = useState('');
  const [lastWorksheetFeedback, setLastWorksheetFeedback] = useState(null);
  const [worksheetTimerMode, setWorksheetTimerMode] = useState('play');
  
  const [testState, setTestState] = useState('idle');
  const testStateRef = useRef('idle');
  useEffect(() => {
    testStateRef.current = testState;
  }, [testState]);
  const [currentTestQuestion, setCurrentTestQuestion] = useState(null);
  const [questionOverridePhase, setQuestionOverridePhase] = useState(null);
  const [discussionQuestionOverrideOpen, setDiscussionQuestionOverrideOpen] = useState(false);
  const [questionOverrideError, setQuestionOverrideError] = useState('');
  const [testScore, setTestScore] = useState(0);
  const [testQuestionIndex, setTestQuestionIndex] = useState(0);
  const [testTotalQuestions, setTestTotalQuestions] = useState(0);
  const [testAnswer, setTestAnswer] = useState('');
  const [testGrade, setTestGrade] = useState(null);
  const testGradeRef = useRef(null);
  useEffect(() => {
    testGradeRef.current = null;
    setTestGrade(null);
  }, [lessonKey]);
  const [testReviewAnswer, setTestReviewAnswer] = useState(null);
  const [testReviewIndex, setTestReviewIndex] = useState(0);
  const [testTimerMode, setTestTimerMode] = useState('play');
  const masteryEligibilityRef = useRef(null);
  const masteryAssistanceByExposureRef = useRef(new Map());
  const masteryPriorNeedsRecoveryRef = useRef(false);
  const masteryUsedIdentityKeysRef = useRef(new Set());
  const [retentionState, setRetentionState] = useState('idle');
  const retentionStateRef = useRef('idle');
  useEffect(() => {
    retentionStateRef.current = retentionState;
  }, [retentionState]);
  const [retentionPlan, setRetentionPlan] = useState(null);
  const retentionPlanRef = useRef(null);
  const [retentionIndex, setRetentionIndex] = useState(0);
  const retentionIndexRef = useRef(0);
  useEffect(() => {
    retentionIndexRef.current = retentionIndex;
  }, [retentionIndex]);
  const [retentionAnswer, setRetentionAnswer] = useState('');
  const [retentionMessage, setRetentionMessage] = useState('');
  const [retentionSubmitting, setRetentionSubmitting] = useState(false);
  const retentionResponsesRef = useRef([]);
  const retentionEligibilityRef = useRef(null);
  
  const [workPhaseCompletions, setWorkPhaseCompletions] = useState({
    discussion: false,
    comprehension: false,
    exercise: false,
    worksheet: false,
    test: false
  });
  const [workTimeRemaining, setWorkTimeRemaining] = useState({
    discussion: null,
    comprehension: null,
    exercise: null,
    worksheet: null,
    test: null
  });

  const hydrateWorkTimerSummaryFromTimerService = useCallback((trigger = 'hydrate') => {
    const timer = timerServiceRef.current;
    if (!timer) return;
    const phases = ['discussion', 'comprehension', 'exercise', 'worksheet', 'test'];

    const nextCompletions = {};
    const nextRemaining = {};

    for (const phase of phases) {
      const time = timer.getWorkPhaseTime(phase);
      if (!time) continue;
      if (time.completed) {
        nextCompletions[phase] = !!time.onTime;
        nextRemaining[phase] = time.remaining / 60;
      } else {
        // In-progress: capture remaining for the report, but do not grant credit.
        nextRemaining[phase] = time.remaining / 60;
      }
    }

    if (Object.keys(nextCompletions).length) {
      setWorkPhaseCompletions((prev) => {
        const merged = { ...prev };
        for (const [phase, onTime] of Object.entries(nextCompletions)) {
          merged[phase] = merged[phase] || onTime;
        }
        return merged;
      });
    }

    if (Object.keys(nextRemaining).length) {
      setWorkTimeRemaining((prev) => ({ ...prev, ...nextRemaining }));
    }

    try {
      if (goldenKeysEnabledRef.current === false) return;
      const status = timer.getGoldenKeyStatus?.();
      if (status && typeof status.eligible === 'boolean') {
        setGoldenKeyEligible(sonomaWorkRewardRef.current?.settings?.style === 'countup' ? getWorkTimerRewardStatus(sonomaWorkRewardRef.current).eligible : status.eligible);
      }
    } catch {}
  }, []);
  
  const [closingState, setClosingState] = useState('idle');
  const [closingMessage, setClosingMessage] = useState('');
  
  const [discussionState, setDiscussionState] = useState('idle');
  const [discussionRestoreWarning, setDiscussionRestoreWarning] = useState('');
  const [discussionActivity, setDiscussionActivity] = useState(null);
  const [discussionPrompt, setDiscussionPrompt] = useState('');
  const [discussionResponse, setDiscussionResponse] = useState('');
  const [pendingFeatureHelp, setPendingFeatureHelp] = useState(null);
  const [discussionActivityIndex, setDiscussionActivityIndex] = useState(0);
  const [discussionObjectivesInfo, setDiscussionObjectivesInfo] = useState({ completed: 0, total: 0 });
  const [discussionObjectivesList, setDiscussionObjectivesList] = useState([]);
  const [discussionFacilitatorOverrides, setDiscussionFacilitatorOverrides] = useState({});
  const [discussionFacilitatorNextError, setDiscussionFacilitatorNextError] = useState("");
  const [discussionOverrideBusy, setDiscussionOverrideBusy] = useState(false);
  const [discussionUniversalOverride, setDiscussionUniversalOverride] = useState(-1);
  const [discussionOverrideError, setDiscussionOverrideError] = useState('');
  const [discussionObjectiveClues, setDiscussionObjectiveClues] = useState([]);
  const [discussionCompletedIndices, setDiscussionCompletedIndices] = useState([]);
  const [showDiscussionObjectives, setShowDiscussionObjectives] = useState(false);
  const [showFullDiscussionObjectives, setShowFullDiscussionObjectives] = useState(false);
  const [newlyCompletedDiscussionObj, setNewlyCompletedDiscussionObj] = useState(null); // current acknowledged-only learner award
  const discussionAwardQueueRef = useRef([]);
  const discussionAwardAcknowledgingRef = useRef(false);
  const discussionAwardVisibleLogRef = useRef(new Set());
  const [discussionAwardSaving, setDiscussionAwardSaving] = useState(false);
  const [wordsReminderSpeaking, setWordsReminderSpeaking] = useState(false);
  const [discussionSentenceInfo, setDiscussionSentenceInfo] = useState({ type: 'overview', index: 0, total: 0, text: '', waitingForNext: false });

  // Learner-turn response pacing is intentionally separate from work/play timers and mastery evidence.
  const [sonomaResponseTurn, setSonomaResponseTurn] = useState(null);
  const sonomaResponseTurnRef = useRef(null);
  const [sonomaWorkReward, setSonomaWorkReward] = useState(null);
  const sonomaWorkRewardRef = useRef(null);
  const sonomaWorkRewardLessonKeyRef = useRef(null);
  const [sonomaStallOverrideOpen, setSonomaStallOverrideOpen] = useState(false);
  const [sonomaHelpHoldActive, setSonomaHelpHoldActive] = useState(false);
  const sonomaPacingBlockedRef = useRef(false);
  const sonomaPacingHelpHoldRef = useRef(false);
  const sonomaReminderAudioActiveRef = useRef(null);
  const sonomaNotificationInFlightRef = useRef(false);
  const sonomaNotificationLastAttemptRef = useRef(0);
  
  // Opening actions state
  const [openingActionActive, setOpeningActionActive] = useState(false);
  const [openingActionType, setOpeningActionType] = useState(null);
  const [openingActionState, setOpeningActionState] = useState({});
  const [openingActionInput, setOpeningActionInput] = useState('');
  const [openingActionBusy, setOpeningActionBusy] = useState(false);
  const openingActionBusyRef = useRef(false);
  const openingAskFeatureReplayRef = useRef(null);
  const [askAnswerShortcutLoading, setAskAnswerShortcutLoading] = useState(false);
  const askAnswerShortcutLoadingRef = useRef(false);
  const [openingActionError, setOpeningActionError] = useState('');
  const [showPlayWithSonomaMenu, setShowPlayWithSonomaMenu] = useState(false);
  const [showGames, setShowGames] = useState(false);
  const [showFullscreenPlayTimer, setShowFullscreenPlayTimer] = useState(false);
  const [visualAidsData, setVisualAidsData] = useState(null);
  const [showVisualAids, setShowVisualAids] = useState(false);
  const [showWords, setShowWords] = useState(false);

  // Plan entitlements (used for view-only gating inside the session).
  const [planTier, setPlanTier] = useState('free');
  const planEnt = useMemo(() => featuresForTier(planTier), [planTier]);
  const [featureGateNotice, setFeatureGateNotice] = useState('');
  const featureGateNoticeTimerRef = useRef(null);

  const showFeatureGateNotice = useCallback((text) => {
    const msg = String(text || '').trim();
    if (!msg) return;
    try {
      if (featureGateNoticeTimerRef.current) {
        clearTimeout(featureGateNoticeTimerRef.current);
        featureGateNoticeTimerRef.current = null;
      }
    } catch {}
    setFeatureGateNotice(msg);
    try {
      featureGateNoticeTimerRef.current = setTimeout(() => {
        setFeatureGateNotice('');
        featureGateNoticeTimerRef.current = null;
      }, 4500);
    } catch {}
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = getSupabaseClient();
        const { data: { session } } = await supabase.auth.getSession();
        const uid = session?.user?.id;
        if (!uid) {
          if (!cancelled) setPlanTier('free');
          return;
        }
        const { data } = await supabase
          .from('profiles')
          .select('subscription_tier, plan_tier')
          .eq('id', uid)
          .maybeSingle();
        const effective = resolveEffectiveTier(data?.subscription_tier, data?.plan_tier);
        if (!cancelled) setPlanTier(effective);
      } catch {
        if (!cancelled) setPlanTier('free');
      }
    })();
    return () => {
      cancelled = true;
      try {
        if (featureGateNoticeTimerRef.current) {
          clearTimeout(featureGateNoticeTimerRef.current);
          featureGateNoticeTimerRef.current = null;
        }
      } catch {}
    };
  }, []);

  // Plan-tier gate for Golden Keys.
  // When the plan-tier query resolves after learner is already loaded, sync goldenKeysEnabled
  // in-place rather than triggering a full learner reload.
  useEffect(() => {
    if (!planEnt?.goldenKeyFeatures) {
      setGoldenKeysEnabled(false);
      goldenKeysEnabledRef.current = false;
    } else if (learnerProfileRef.current) {
      // Plan upgraded post-load — re-derive from the already-fetched learner profile.
      const next = !!learnerProfileRef.current.golden_keys_enabled;
      setGoldenKeysEnabled(next);
      goldenKeysEnabledRef.current = next;
    }
  }, [planEnt?.goldenKeyFeatures]);

  useEffect(() => {
    openingActionBusyRef.current = openingActionBusy;
  }, [openingActionBusy]);

  useEffect(() => {
    openingActionActiveRef.current = openingActionActive;
  }, [openingActionActive]);

  useEffect(() => {
    showWordsRef.current = showWords;
  }, [showWords]);

  useEffect(() => {
    // If the Ask panel is dismissed mid-flight, ensure the shortcut can be used again next time.
    if (openingActionType !== 'ask' && askAnswerShortcutLoadingRef.current) {
      askAnswerShortcutLoadingRef.current = false;
      setAskAnswerShortcutLoading(false);
    }
  }, [openingActionType]);

  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [resumePhase, setResumePhase] = useState(null);
  
  const [workPhaseTime, setWorkPhaseTime] = useState('0:00');
  const [workPhaseRemaining, setWorkPhaseRemaining] = useState('0:00');
  const [goldenKeyEligible, setGoldenKeyEligible] = useState(false);
  const [goldenKeysEnabled, setGoldenKeysEnabled] = useState(null);
  const goldenKeysEnabledRef = useRef(true);

  // Per-learner play-portion flags (phases 2-5). Source of truth: Supabase.
  // These are required booleans and are live-updated via the Learner Settings Bus.
  const [playPortionsEnabled, setPlayPortionsEnabled] = useState({
    comprehension: true,
    exercise: true,
    worksheet: true,
    test: true,
  });
  const playPortionsEnabledRef = useRef({
    comprehension: true,
    exercise: true,
    worksheet: true,
    test: true,
  });

  // Master play-timers switch and dependent-on-work flag. Both default to safe values
  // so they work before migration runs.
  const playTimersEnabledRef = useRef(true);
  const playDependentOnWorkRef = useRef(false);

  // Pending orchestrator call deferred while WorkExpiredSkipPlay overlay is shown.
  const pendingPhaseCompletionRef = useRef(null);

  // Work-expired skip-play overlay state
  const [showWorkExpiredSkipPlay, setShowWorkExpiredSkipPlay] = useState(false);
  const [workExpiredNextPhase, setWorkExpiredNextPhase] = useState(null);
  const workExpiredNextPhaseRef = useRef(null);
  const workExpiredAutoStartRef = useRef(false);
  
  // Learner profile state (REQUIRED - no defaults)
  const [learnerProfile, setLearnerProfile] = useState(null);
  const paperWritingGraceMinutes = normalizeSonomaPaperWritingMinutes(learnerProfile?.sonoma_paper_writing_min);
  const [learnerLoading, setLearnerLoading] = useState(true);
  const [learnerError, setLearnerError] = useState(null);
  // Per-learner TTS unskippable setting
  const [ttsUnskippable, setTtsUnskippable] = useState(false);

  // Session tracking (lesson_sessions + lesson_session_events)
  const [showTakeoverDialog, setShowTakeoverDialog] = useState(false);
  const trackedExecutionSessionIdRef = useRef(null);
  const [conflictingSession, setConflictingSession] = useState(null);
  // true when this device was notified by polling that it was taken over (vs. this device arriving at a conflict)
  const [isTakenOverNotification, setIsTakenOverNotification] = useState(false);
  const [executionEndedReason, setExecutionEndedReason] = useState(null);
  const executionFencedRef = useRef(false);
  const pendingSnapshotHandoffRef = useRef(null);
  const [executionRecoveryLoading, setExecutionRecoveryLoading] = useState(false);
  const [executionRecoveryError, setExecutionRecoveryError] = useState('');

  const fenceInstructionalExecution = useCallback((reason = 'ownership-lost') => {
    executionFencedRef.current = true;
    baselineDiscussionPrefetchRef.current?.task.cancel();
    baselineDiscussionPrefetchRef.current = null;
    if (typeof window !== 'undefined') window.__PREVENT_SNAPSHOT_SAVE__ = true;
    try { snapshotServiceRef.current?.fenceWrites?.(reason); } catch {}
    try { timerServiceRef.current?.pause?.(); } catch {}
    try { audioEngineRef.current?.stop?.(); } catch {}
    try { orchestratorRef.current?.destroy?.(); } catch {}
  }, []);

  // Stable callback so startPolling's useCallback dep doesn't change every render.
  // Without this, every SessionPageV2 re-render (e.g. timer tick) recreates this
  // function, which recreates startPolling, which triggers the useSessionTracking
  // autoStart useEffect cleanup (stopPolling) — destroying the Realtime subscription.
  const handleSessionTakenOver = useCallback((session) => {
    fenceInstructionalExecution('taken_over');
    void snapshotServiceRef.current?.offerTakeoverSnapshot?.({
      sourceExecutionSessionId: session?.id || trackedExecutionSessionIdRef.current,
      sourceBrowserSessionId: session?.session_id || browserSessionId,
    });
    setExecutionEndedReason(null);
    setExecutionRecoveryError('');
    setIsTakenOverNotification(true);
    setConflictingSession(session);
    setShowTakeoverDialog(true);

    // The Realtime row is the execution that just ended, not the new owner.
    // Refresh the conflict so Take Back is scoped to the current active execution.
    const learnerId = sessionLearnerIdRef.current || learnerProfile?.id || null;
    const executionLessonKey = goldenKeyLessonKey || lessonKey;
    if (learnerId && executionLessonKey && browserSessionId) {
      void import('@/app/lib/sessionTracking').then(async ({ checkLessonSessionConflict }) => {
        const latest = await checkLessonSessionConflict(learnerId, executionLessonKey, browserSessionId);
        if (latest?.conflict && latest.existingSession) setConflictingSession(latest.existingSession);
      }).catch(() => {});
    }
  }, [browserSessionId, fenceInstructionalExecution, goldenKeyLessonKey, learnerProfile?.id, lessonKey]);

  const handleSessionEnded = useCallback((session, reason) => {
    const normalized = String(reason || session?.ended_reason || '').trim().toLowerCase();
    if (!normalized || normalized === 'completed') return;
    fenceInstructionalExecution(normalized);
    setExecutionEndedReason(normalized);
    setIsTakenOverNotification(false);
    setConflictingSession(null);
    setShowTakeoverDialog(false);
  }, [fenceInstructionalExecution]);
  const {
    startSession: startTrackedSession,
    endSession: endTrackedSession,
    startPolling: startSessionPolling,
    stopPolling: stopSessionPolling,
  } = useSessionTracking(
    learnerProfile?.id || null,
    goldenKeyLessonKey || null,
    false,
    handleSessionTakenOver,
    handleSessionEnded
  );
  
  // Phase timer state (loaded from learner profile)
  const [phaseTimers, setPhaseTimers] = useState(null);
  const phaseTimersRef = useRef(null);
  const [currentTimerMode, setCurrentTimerMode] = useState({
    discussion: null,
    comprehension: null,
    exercise: null,
    worksheet: null,
    test: null
  });
  const currentTimerModeRef = useRef({
    discussion: null,
    comprehension: null,
    exercise: null,
    worksheet: null,
    test: null
  });
  const [timerRefreshKey, setTimerRefreshKey] = useState(0);
  const [goldenKeyBonus, setGoldenKeyBonus] = useState(0);
  const [hasGoldenKey, setHasGoldenKey] = useState(false);
  const [isGoldenKeySuspended, setIsGoldenKeySuspended] = useState(false);
  const goldenKeyBonusRef = useRef(0);
  const hasGoldenKeyRef = useRef(false);
  const isGoldenKeySuspendedRef = useRef(false);
  const goldenKeyLessonKeyRef = useRef('');
  const [timerPaused, setTimerPaused] = useState(false);
  
  // Timer display state (fed by TimerService events) - separate for play and work
  const [playTimerDisplayElapsed, setPlayTimerDisplayElapsed] = useState(0);
  const [playTimerDisplayRemaining, setPlayTimerDisplayRemaining] = useState(0);
  const [workTimerDisplayElapsed, setWorkTimerDisplayElapsed] = useState(0);
  const [workTimerDisplayRemaining, setWorkTimerDisplayRemaining] = useState(0);
  // The learner sees only the current conversational interval. TimerService
  // continues keeping phase timing/evidence for reward rules and facilitator controls.
  const sonomaResponseClock = useResponseIntervalClock({
    paused: timerPaused || currentTimerMode[currentPhase === 'teaching' ? 'discussion' : currentPhase] !== 'work',
  });
  const sonomaResponseWindowSeconds = (
    Math.max(1, Number(sonomaWorkReward?.settings?.reminderIntervalMin ?? 2))
    + (sonomaResponseTurn?.turnKind === 'paper-writing' ? paperWritingGraceMinutes : 0)
  ) * 60;
  // Resume can restore a waiting learner turn without replaying its question.
  // Restart the small visible clock locally rather than displaying a stale
  // phase-long interval from before the refresh.
  useEffect(() => {
    if (sonomaResponseTurn?.id && !sonomaResponseClock.active) sonomaResponseClock.reset();
  }, [sonomaResponseTurn?.id, sonomaResponseClock.active, sonomaResponseClock.reset]);

  useEffect(() => {
    currentTimerModeRef.current = currentTimerMode;
  }, [currentTimerMode]);

  const applyRestoredTimerStateToUi = useCallback((timerState, source = 'snapshot') => {
    try {
      if (!timerState || typeof timerState !== 'object') return;
      const mode = (timerState.mode === 'play' || timerState.mode === 'work') ? timerState.mode : null;
      if (!mode) return;

      const inferPhase = () => {
        if (mode === 'work') {
          const workTimers = Array.isArray(timerState.workPhaseTimers) ? timerState.workPhaseTimers : [];
          const active = workTimers.find((t) => t && t.phase && !t.completed);
          return active?.phase || null;
        }
        const playTimers = Array.isArray(timerState.playTimers) ? timerState.playTimers : [];
        const active = playTimers.find((t) => t && t.phase && !t.expired);
        return active?.phase || null;
      };

      const phase = (
        mode === 'work'
          ? (timerState.currentWorkPhase || inferPhase())
          : (timerState.currentPlayPhase || inferPhase())
      );

      if (!phase) return;

      const prevMode = currentTimerModeRef.current?.[phase] ?? null;
      if (prevMode !== mode) {
        setCurrentTimerMode((prev) => ({
          ...(prev || {}),
          [phase]: mode
        }));
        setTimerRefreshKey((k) => k + 1);
      }

      if (mode === 'work') {
        const timers = Array.isArray(timerState.workPhaseTimers) ? timerState.workPhaseTimers : [];
        const t = timers.find((x) => x && x.phase === phase);
        if (!t) return;
        const elapsed = Math.max(0, Number(t.elapsed) || 0);
        const timeLimit = Math.max(0, Number(t.timeLimit) || 0);
        setWorkTimerDisplayElapsed(elapsed);
        setWorkTimerDisplayRemaining(Math.max(0, timeLimit - elapsed));
        return;
      }

      const timers = Array.isArray(timerState.playTimers) ? timerState.playTimers : [];
      const t = timers.find((x) => x && x.phase === phase);
      if (!t) return;
      const elapsed = Math.max(0, Number(t.elapsed) || 0);
      const timeLimit = Math.max(0, Number(t.timeLimit) || 0);
      setPlayTimerDisplayElapsed(elapsed);
      setPlayTimerDisplayRemaining(Math.max(0, timeLimit - elapsed));
    } catch (err) {
      console.warn('[SessionPageV2] Failed to apply restored timer state to UI:', source, err);
    }
  }, []);

  useEffect(() => {
    goldenKeyBonusRef.current = Number(goldenKeyBonus || 0);
  }, [goldenKeyBonus]);

  useEffect(() => {
    hasGoldenKeyRef.current = !!hasGoldenKey;
  }, [hasGoldenKey]);
  useEffect(() => {
    isGoldenKeySuspendedRef.current = !!isGoldenKeySuspended;
  }, [isGoldenKeySuspended]);
  const persistGoldenKeyFeatureState = useCallback((trigger, { applied, suspended, bonusMinutes } = {}) => {
    try {
      const svc = snapshotServiceRef.current;
      if (!svc || svc.writesFenced) return;
      const prior = svc.snapshot?.featureState || {};
      const timerState = timerServiceRef.current?.getState?.() || svc.snapshot?.timerState || null;
      void svc.saveProgress(trigger || 'golden-key-state', {
        timerState,
        featureState: {
          ...prior,
          goldenKey: {
            applied: applied === true,
            suspended: suspended === true,
            bonusMinutes: Math.max(0, Number(bonusMinutes || 0)),
          },
        },
      });
    } catch {}
  }, []);

  useEffect(() => {
    goldenKeyLessonKeyRef.current = String(goldenKeyLessonKey || '');
  }, [goldenKeyLessonKey]);

  useEffect(() => {
    phaseTimersRef.current = phaseTimers;
  }, [phaseTimers]);

  useEffect(() => {
    if (typeof goldenKeysEnabled === 'boolean') {
      goldenKeysEnabledRef.current = goldenKeysEnabled;
      try { timerServiceRef.current?.setGoldenKeysEnabled?.(goldenKeysEnabled); } catch {}
      if (!goldenKeysEnabled) {
        setGoldenKeyEligible(false);
      }
    }
  }, [goldenKeysEnabled]);

  // Ref so loadLearnerProfile can read the current plan gate without depending on planEnt
  // (depending on planEnt caused the learner to reload every time the plan tier query resolved).
  const planGoldenKeyFeaturesRef = useRef(!!planEnt?.goldenKeyFeatures);
  useEffect(() => {
    planGoldenKeyFeaturesRef.current = !!planEnt?.goldenKeyFeatures;
  }, [planEnt?.goldenKeyFeatures]);

  // Ref that always mirrors the latest loaded learner so plan-tier effects can read it
  // without taking a reactive dependency on learnerProfile.
  const learnerProfileRef = useRef(null);
  // Ref mirror for ttsUnskippable (safe to read inside stale closures, e.g. hotkey handlers)
  const ttsUnskippableRef = useRef(false);
  
  // Play timer expired overlay state (V1 parity)
  const [showPlayTimeExpired, setShowPlayTimeExpired] = useState(false);
  const [playExpiredPhase, setPlayExpiredPhase] = useState(null);
  
  // Timer control overlay state (facilitator controls)
  const [showTimerControl, setShowTimerControl] = useState(false);
  const [showTimerSettingsEdit, setShowTimerSettingsEdit] = useState(false);
  
  const [currentCaption, setCurrentCaption] = useState('');
  const [transcriptLines, setTranscriptLines] = useState([]);
  const transcriptLinesRef = useRef([]); // ref mirror so stale-closure handlers read the latest lines
  const discussionCompletedIndicesRef = useRef([]); // ref mirror for completed objective indices
  const [activeCaptionIndex, setActiveCaptionIndex] = useState(-1);
  const [engineState, setEngineState] = useState('idle');
  const [playbackStatus, setPlaybackStatus] = useState('idle');
  const [helpPlaybackStatus, setHelpPlaybackStatus] = useState('idle');
  const [discussionSpeechPreparing, setDiscussionSpeechPreparing] = useState(false);
  const [foregroundSpeechPending, setForegroundSpeechPending] = useState(false);
  const latestSpeechLoadRef = useRef(null);
  const microphoneCapturing = useSyncExternalStore(subscribeMicrophoneCapture, isMicrophoneCapturing, () => false);
  const trackForegroundSpeechLoad = useCallback(async (work) => {
    const token = Symbol();
    latestSpeechLoadRef.current = token;
    setForegroundSpeechPending(true);
    try { return await work(); } finally {
      if (latestSpeechLoadRef.current === token) {
        latestSpeechLoadRef.current = null;
        setForegroundSpeechPending(false);
      }
    }
  }, []);
  const [isMuted, setIsMuted] = useState(false);
  const [events, setEvents] = useState([]);
  const [downloadError, setDownloadError] = useState('');
  const [generatedComprehension, setGeneratedComprehension] = useState(null);
  const [generatedExercise, setGeneratedExercise] = useState(null);
  const [generatedWorksheet, setGeneratedWorksheet] = useState(null);
  const [generatedTest, setGeneratedTest] = useState(null);
  // Cache for buildAllPhaseSets — keyed to lessonData reference so it auto-invalidates
  // on lesson change. Cleared explicitly on refresh. Prevents multiple calls within the
  // same session from producing different random draws (which caused print/audio mismatch).
  const buildAllPhaseSetsCache = useRef(null); // { lessonData, sets } | null
  const assessmentIsolationRef = useRef(null);
  // Mirror refs for generated arrays — always hold the current value regardless of closure age.
  // Used by start*Phase (called from stale orchestrator closures) and download handlers
  // so they always see the latest sets even if captured before state updated.
  const generatedWorksheetRef = useRef(null);
  const generatedTestRef = useRef(null);
  const generatedComprehensionRef = useRef(null);
  const generatedExerciseRef = useRef(null);

  const instructionalLessonView = useMemo(
    () => buildInstructionalLessonView(lessonData),
    [lessonData],
  );

  // Persisting the full transcript via SnapshotService serializes a large object and writes
  // to localStorage; doing that on every caption update can cause noticeable jank over time.
  // Debounce transcript persistence so we batch rapid updates.
  const transcriptPersistTimerRef = useRef(null);
  const transcriptPersistLatestRef = useRef({ lines: [], activeIdx: -1 });

  useEffect(() => {
    return () => {
      if (transcriptPersistTimerRef.current) {
        try { clearTimeout(transcriptPersistTimerRef.current); } catch {}
        transcriptPersistTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      captionReplayRequestRef.current += 1;
      if (captionReplayAudioRef.current) {
        try { captionReplayAudioRef.current.pause(); } catch {}
        try { captionReplayAudioRef.current.src = ''; } catch {}
        captionReplayAudioRef.current = null;
      }
    };
  }, []);

  // Best-effort save to Supabase Storage when the learner leaves the page before sessionComplete.
  // pagehide is more reliable than beforeunload for this (fires on back/forward cache too).
  useEffect(() => {
    const handler = () => {
      const learnerId = typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null;
      const allLines = transcriptLinesRef.current || [];
      const lines = allLines.slice(sessionTranscriptStartIdxRef.current); // only lines from this session window
      if (!learnerId || learnerId === 'demo' || !lessonId || lines.length === 0) return;
      const learnerName = typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null;
      const startedAt = sessionStartedAtRef.current || new Date().toISOString();
      updateTranscriptLiveSegment({
        learnerId,
        learnerName,
        lessonId,
        lessonTitle: lessonData?.title || lessonId,
        startedAt,
        lines,
        sessionId: browserSessionId || undefined,
      }).catch(() => {});
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handler);
      return () => window.removeEventListener('pagehide', handler);
    }
  }, [lessonId, lessonData, browserSessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save live transcript to Supabase Storage on every phase transition so incomplete sessions
  // have a partial record in the facilitator hub (not just at sessionComplete).
  useEffect(() => {
    if (!currentPhase || currentPhase === 'idle' || currentPhase === 'complete') return;
    const learnerId = typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null;
    const allLines = transcriptLinesRef.current || [];
    const lines = allLines.slice(sessionTranscriptStartIdxRef.current); // only lines from this session window
    if (!learnerId || learnerId === 'demo' || !lessonId || lines.length === 0) return;
    const learnerName = typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null;
    const startedAt = sessionStartedAtRef.current || new Date().toISOString();
    updateTranscriptLiveSegment({
      learnerId,
      learnerName,
      lessonId,
      lessonTitle: lessonData?.title || lessonId,
      startedAt,
      lines,
      sessionId: browserSessionId || undefined,
    }).catch(() => {});
  }, [currentPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  const persistTranscriptState = useCallback((lines, activeIdx, { immediate = false } = {}) => {
    if (!snapshotServiceRef.current) return;

    transcriptPersistLatestRef.current = {
      lines: Array.isArray(lines) ? lines : [],
      activeIdx: Number.isFinite(activeIdx) ? activeIdx : -1
    };

    const flush = () => {
      if (!snapshotServiceRef.current) return;
      const latest = transcriptPersistLatestRef.current;
      try {
        const safeLines = Array.isArray(latest?.lines)
          ? latest.lines.map((l) => ({
              text: String(l?.text || ''),
              role: l?.role === 'user' ? 'user' : 'assistant',
              ...(l?.phase ? { phase: String(l.phase) } : {}),
              ...(l?.kind ? { kind: String(l.kind) } : {}),
              ...(l?.featureId ? { featureId: String(l.featureId) } : {}),
            }))
          : [];
        const safeIdx = Number.isFinite(latest?.activeIdx) ? latest.activeIdx : -1;
        snapshotServiceRef.current.saveProgress('transcript', {
          transcript: {
            lines: safeLines,
            activeIndex: safeIdx
          }
        });
      } catch (err) {
        console.error('[SessionPageV2] Persist transcript error:', err);
      }
    };

    if (immediate) {
      if (transcriptPersistTimerRef.current) {
        try { clearTimeout(transcriptPersistTimerRef.current); } catch {}
        transcriptPersistTimerRef.current = null;
      }
      flush();
      return;
    }

    if (transcriptPersistTimerRef.current) return;
    transcriptPersistTimerRef.current = setTimeout(() => {
      transcriptPersistTimerRef.current = null;
      flush();
    }, 500);
  }, []);

  const appendTranscriptLine = useCallback((line, { updateActive = false, immediate = false } = {}) => {
    const text = String(line?.text || '').trim();
    if (!text) return;
    const role = line?.role === 'user' ? 'user' : 'assistant';
    const phase = line?.phase !== undefined ? line.phase : (currentPhaseRef.current || undefined);
    setTranscriptLines((prev) => {
      const newLine = {
        text, role,
        ...(phase ? { phase } : {}),
        ...(line?.kind ? { kind: line.kind } : {}),
        ...(line?.featureId ? { featureId: line.featureId } : {}),
      };
      const next = [...prev, newLine];
      const nextActive = updateActive || role === 'assistant' ? next.length - 1 : activeCaptionIndex;
      if (updateActive || role === 'assistant') {
        setActiveCaptionIndex(nextActive);
      }
      persistTranscriptState(next, nextActive, { immediate });
      return next;
    });
  }, [activeCaptionIndex, persistTranscriptState]);

  // Idle lesson entry / recovery loading state
  const [startSessionLoading, setStartSessionLoading] = useState(false);
  const startSessionLoadingRef = useRef(false);
  const [startSessionError, setStartSessionError] = useState('');
  useEffect(() => {
    startSessionLoadingRef.current = startSessionLoading;
  }, [startSessionLoading]);

  const resetTranscriptState = useCallback(({ persist = false } = {}) => {
    setTranscriptLines([]);
    setActiveCaptionIndex(-1);
    setCurrentCaption('');
    sessionTranscriptStartIdxRef.current = 0; // all lines are new in a fresh session
    if (persist) {
      persistTranscriptState([], -1, { immediate: true });
    }
  }, [persistTranscriptState]);

  const scrollTranscriptToBottom = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!transcriptRef.current) return;
        transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
      });
    });
  }, []);

  // Canonical vocabulary for highlighting, the persistent Words surface, Ask, and Study.
  const normalizedVocabulary = useMemo(() => normalizeLessonVocabulary(lessonData || {}), [lessonData]);
  const vocabTerms = useMemo(
    () => getVocabularyTerms(lessonData || {}, { fallbackTitle: lessonData?.title || lessonId || '' }),
    [lessonData, lessonId],
  );

  useEffect(() => {
    resumePhaseRef.current = resumePhase;
  }, [resumePhase]);

  // Keep transcript pinned to the newest line on initial load/refresh (V1 parity)
  useEffect(() => {
    scrollTranscriptToBottom();
  }, [transcriptLines.length, snapshotLoaded, scrollTranscriptToBottom, activeCaptionIndex]);

  // Keep transcriptLinesRef in sync so event-handler closures always see the latest lines.
  useEffect(() => { transcriptLinesRef.current = transcriptLines; }, [transcriptLines]);
  // Keep discussionCompletedIndicesRef in sync.
  useEffect(() => { discussionCompletedIndicesRef.current = discussionCompletedIndices; }, [discussionCompletedIndices]);

  // Broadcast lesson title to HeaderBar so the header matches V1 in mobile landscape
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const title = (() => {
      try {
        const raw = lessonData?.title || lessonData?.lessonTitle || lessonKey || lessonId || '';
        return typeof raw === 'string' ? raw.trim() : String(raw || '');
      } catch {
        return '';
      }
    })();
    try {
      window.dispatchEvent(new CustomEvent('ms:session:title', { detail: title }));
    } catch {}
    return () => {
      try {
        window.dispatchEvent(new CustomEvent('ms:session:title', { detail: '' }));
      } catch {}
    };
  }, [lessonData, lessonKey, lessonId]);

  // Reset opening action input/errors when switching action types. Desktop keeps focus convenience;
  // touch devices wait for an intentional tap so iPadOS does not cover the lesson with the keyboard.
  useEffect(() => {
    setOpeningActionInput('');
    setOpeningActionError('');
    setOpeningActionBusy(false);
    if (!openingActionType || !shouldAutoFocusTextInput()) return undefined;
    const frame = requestAnimationFrame(() => {
      try { openingActionInputRef.current?.focus({ preventScroll: true }); } catch {}
    });
    return () => cancelAnimationFrame(frame);
  }, [openingActionType]);
  
  // Compute timeline highlight based on current phase
  const timelineHighlight = (() => {
    // Teaching, comprehension, and discussion are all grouped under the "discussion" segment
    if (["discussion", "teaching", "comprehension", "idle"].includes(currentPhase)) {
      return "discussion";
    }
    if (currentPhase === "exercise") {
      return "exercise";
    }
    if (currentPhase === "worksheet") {
      return "worksheet";
    }
    if (["test", "grading", "congrats"].includes(currentPhase)) {
      return "test";
    }
    return currentPhase;
  })();

  // Desktop keeps keyboard-style focus convenience. Touch devices never summon the software keyboard automatically.
  useEffect(() => {
    if (openingActionActive || showWords) return;
    if (!shouldAutoFocusTextInput()) return;
    const awaiting =
      (currentPhase === 'comprehension' && comprehensionState === 'awaiting-answer') ||
      (currentPhase === 'exercise' && exerciseState === 'awaiting-answer') ||
      (currentPhase === 'worksheet' && worksheetState === 'awaiting-answer') ||
      (currentPhase === 'test' && testState === 'awaiting-answer');
    if (awaiting && answerInputRef.current) {
      try {
        answerInputRef.current.focus({ preventScroll: true });
      } catch {
        try { answerInputRef.current.focus(); } catch {}
      }
    }
  }, [currentPhase, comprehensionState, exerciseState, worksheetState, testState, openingActionActive, showWords]);
  
  // Start public content in parallel with occurrence authorization. Never
  // render it, read a private file, or open an execution until allowed.
  const publicLessonRequest = useRef(null);
  useEffect(() => {
    if (!lessonId || regenerateParam || !['math', 'language arts', 'science', 'social studies', 'demo'].includes(subjectParam)) return;
    const controller = new AbortController();
    const promise = loadLesson(lessonId, subjectParam, { signal: controller.signal });
    promise.catch(() => {}); // The gated consumer handles the error if authorized.
    const request = { lessonId, subjectParam, promise };
    publicLessonRequest.current = request;
    return () => {
      controller.abort();
      if (publicLessonRequest.current === request) publicLessonRequest.current = null;
    };
  }, [lessonId, subjectParam, regenerateParam]);

  // Load lesson data
  useEffect(() => {
    let cancelled = false;
    async function loadLessonData() {
      if (executionAuthorization !== 'allowed') return;
      try {
        setLoading(true);
        setError(null);
        
        let lesson;
        
        // Check for generated lesson (regenerate parameter)
        if (regenerateParam) {
          addEvent('Loading generated lesson (regenerate)...');
          const response = await fetch(`/api/lesson-engine/regenerate?key=${regenerateParam}`);
          if (!response.ok) {
            throw new Error(`Failed to load generated lesson: ${response.statusText}`);
          }
          const data = await response.json();
          lesson = data.lesson;
          addEvent(`Loaded generated lesson: ${lesson.title || 'Untitled'}`);
        }
        // Load generated lessons from facilitator storage when subject=generated
        else if (subjectParam === 'generated') {
          if (!lessonId) {
            throw new Error('No lesson specified. Add ?lesson=filename.json when using subject=generated');
          }

          const supabase = getSupabaseClient();
          if (!supabase) {
            throw new Error('Supabase client not available for generated lessons.');
          }
          const { data: sessionResult } = await supabase?.auth.getSession() || {};
          const session = sessionResult?.session;
          const userId = session?.user?.id || null;
          const accessToken = session?.access_token || null;

          if (!userId || !accessToken) {
            addEvent('Sign in required to load generated lessons.');
            setError('Sign in required to load generated lessons. Please sign in and retry.');
            setLoading(false);
            return;
          }

          const normalizedLessonId = lessonId.endsWith('.json') ? lessonId : `${lessonId}.json`;
          const params = new URLSearchParams({ file: normalizedLessonId });
          addEvent('Loading generated lesson from facilitator storage...');
          const response = await fetch(`/api/facilitator/lessons/get?${params.toString()}`, {
            headers: {
              Authorization: `Bearer ${accessToken}`
            }
          });
          if (!response.ok) {
            throw new Error(`Failed to load generated lesson (${response.status})`);
          }
          lesson = await response.json();
          addEvent(`Loaded generated lesson: ${lesson.title || normalizedLessonId}`);
        }
        // Load lesson if lessonId provided
        else if (lessonId) {
          const pending = publicLessonRequest.current;
          lesson = await (pending?.lessonId === lessonId && pending.subjectParam === subjectParam
            ? pending.promise : loadLesson(lessonId, subjectParam));
          if (cancelled) return;
          addEvent(`Loaded lesson: ${lesson.title}`);
        } else {
          // No lessonId - show error
          throw new Error('No lesson specified. Add ?lesson=filename&subject=math to URL');
        }
        
        if (cancelled) return;
        const canonicalKey = deriveCanonicalLessonKey({ lessonData: lesson, lessonId });
        if (!canonicalKey) {
          throw new Error('Unable to determine lesson key for persistence.');
        }

        setLessonData({ ...lesson, key: canonicalKey });
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error('[SessionPageV2] Lesson load error:', err);
        setError(err.message);
        setLoading(false);
      }
    }
    
    loadLessonData();
    return () => { cancelled = true; };
  }, [executionAuthorization, lessonId, subjectParam, regenerateParam]);

  // Load visual aids separately from database (facilitator-specific)
  useEffect(() => {
    if (subjectParam === 'demo') {
      setVisualAidsData(null);
      return;
    }
    if (!visualAidsLessonKey) {
      setVisualAidsData(null);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const supabase = getSupabaseClient();
        if (!supabase) {
          if (!cancelled) setVisualAidsData(null);
          return;
        }

        const { data: sessionResult } = await supabase?.auth.getSession() || {};
        const session = sessionResult?.session;
        const token = session?.access_token || null;

        if (!token) {
          if (!cancelled) setVisualAidsData(null);
          return;
        }

        const res = await fetch(`/api/visual-aids/load?lessonKey=${encodeURIComponent(visualAidsLessonKey)}`, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });

        if (!res.ok) {
          if (!cancelled) setVisualAidsData(null);
          return;
        }

        const data = await res.json();
        const images = Array.isArray(data?.selectedImages) ? data.selectedImages : [];

        if (!cancelled) {
          setVisualAidsData(images);
        }
      } catch (err) {
        if (!cancelled) setVisualAidsData(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [subjectParam, visualAidsLessonKey]);

  const stopTranscriptReplayAudio = useCallback(() => {
    captionReplayRequestRef.current += 1;
    const replay = captionReplayAudioRef.current;
    captionReplayAudioRef.current = null;
    if (replay) {
      try { replay.pause(); } catch {}
      try { replay.src = ''; } catch {}
    }
  }, []);

  const stopAudioSafe = useCallback((options = {}) => {
    const force = options?.force === true;
    if (!audioEngineRef.current) return;
    if (askExitSpeechLockRef.current && !force) return;
    try {
      audioEngineRef.current.stop();
    } catch {}
  }, []);

  const handleExplainVisualAid = useCallback(async (aid) => {
    const text = String(aid?.description || '').trim();
    if (!text) return;
    if (!audioEngineRef.current) return;

    stopAudioSafe();

    const audioBase64 = await fetchTTS(text);
    try {
      await audioEngineRef.current.playAudio(audioBase64, [text], 0);
    } catch (err) {
      console.warn('[SessionPageV2] Visual aid explain failed:', err);
    }
  }, [stopAudioSafe]);

  const handleReplayTranscriptLine = useCallback(async (line, originalIndex) => {
    const text = String(line?.text || '').trim();
    if (!text || line?.role === 'user') return;
    if (audioEngineRef.current?.isPlaying) return;

    const requestId = captionReplayRequestRef.current + 1;
    captionReplayRequestRef.current = requestId;

    if (captionReplayAudioRef.current) {
      try { captionReplayAudioRef.current.pause(); } catch {}
      try { captionReplayAudioRef.current.src = ''; } catch {}
      captionReplayAudioRef.current = null;
    }

    // Prime this specific HTMLAudio element during the learner's click so iPad/Safari
    // can still play it after the async TTS request returns.
    const audio = new Audio('data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA');
    audio.muted = isMuted;
    audio.volume = isMuted ? 0 : 1;
    captionReplayAudioRef.current = audio;
    try {
      const unlock = audio.play();
      if (unlock && typeof unlock.catch === 'function') unlock.catch(() => {});
    } catch {}

    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.REPEAT_USED,
      phase: normalizePhaseAlias(line?.phase || currentPhaseRef.current || currentPhase),
      suffix: `transcript-repeat:${originalIndex}:${Date.now()}`,
      payload: {
        repeat_surface: 'transcript_sentence_click',
        transcript_index: Number.isFinite(originalIndex) ? originalIndex : null,
      },
    });

    let audioBase64 = ttsCache.get(text);
    if (!audioBase64) {
      audioBase64 = await fetchTTS(text);
      if (audioBase64) ttsCache.set(text, audioBase64);
    }

    if (
      requestId !== captionReplayRequestRef.current
      || captionReplayAudioRef.current !== audio
      || audioEngineRef.current?.isPlaying
    ) {
      try { audio.pause(); } catch {}
      return;
    }

    if (!audioBase64) {
      try { audio.pause(); } catch {}
      if (captionReplayAudioRef.current === audio) captionReplayAudioRef.current = null;
      return;
    }

    const cleanupReplay = () => {
      if (captionReplayAudioRef.current === audio) captionReplayAudioRef.current = null;
      if (!audioEngineRef.current?.isPlaying) {
        try { videoRef.current?.pause(); } catch {}
      }
    };

    try {
      audio.pause();
      audio.src = /^data:audio\//i.test(String(audioBase64))
        ? String(audioBase64)
        : `data:audio/mpeg;base64,${audioBase64}`;
      audio.currentTime = 0;
      audio.onended = cleanupReplay;
      audio.onerror = cleanupReplay;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') await playPromise;
      try {
        const videoPlay = videoRef.current?.play();
        if (videoPlay && typeof videoPlay.catch === 'function') videoPlay.catch(() => {});
      } catch {}
    } catch (err) {
      cleanupReplay();
      console.warn('[SessionPageV2] Transcript sentence replay failed:', err);
    }
  }, [currentPhase, isMuted]);

  
  // Load learner profile (REQUIRED - no defaults or fallback)
  useEffect(() => {
    async function loadLearnerProfile() {
      if (executionAuthorization !== 'allowed') return;
      try {
        setLearnerLoading(true);
        setLearnerError(null);
        
        const learnerId = learnerIdParam || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null);
        
        if (!learnerId) {
          throw new Error('No learner selected. Please select a learner from the dashboard.');
        }

        const learner = learnerId === 'demo'
          ? {
              id: 'demo',
              name: 'Demo Learner',
              grade: '4',
              golden_keys_enabled: false,
              active_golden_keys: {},
              golden_keys: 0,
              play_comprehension_enabled: true,
              play_exercise_enabled: true,
              play_worksheet_enabled: true,
              play_test_enabled: true,
              play_timers_enabled: false,
              play_dependent_on_work: false,
              comprehension: 3,
              exercise: 3,
              worksheet: 3,
              test: 3,
            }
          : await getLearner(learnerId);
        
        if (!learner) {
          throw new Error('Learner profile not found. Please select a valid learner.');
        }
        
        // Pin the session learner id to avoid mid-session localStorage drift.
        sessionLearnerIdRef.current = learner.id;
        learnerProfileRef.current = learner;
        setLearnerProfile(learner);
        if (!sonomaWorkRewardRef.current || sonomaWorkRewardLessonKeyRef.current !== goldenKeyLessonKey) {
          const reward = createWorkTimerReward(learner, 'sonoma');
          sonomaWorkRewardLessonKeyRef.current = goldenKeyLessonKey;
          sonomaWorkRewardRef.current = reward;
          setSonomaWorkReward(reward);
        }

        // Per-learner TTS unskippable flag
        const unskippable = learner.tts_unskippable === true;
        setTtsUnskippable(unskippable);
        ttsUnskippableRef.current = unskippable;

        if (typeof learner.golden_keys_enabled !== 'boolean') {
          throw new Error('Learner profile missing golden_keys_enabled flag. Please run migrations.');
        }
        const nextGoldenKeysEnabled = planGoldenKeyFeaturesRef.current ? learner.golden_keys_enabled : false;
        setGoldenKeysEnabled(nextGoldenKeysEnabled);
        goldenKeysEnabledRef.current = nextGoldenKeysEnabled;

        // Play portion flags (required - no defaults or fallback)
        const playFlags = {
          comprehension: learner.play_comprehension_enabled,
          exercise: learner.play_exercise_enabled,
          worksheet: learner.play_worksheet_enabled,
          test: learner.play_test_enabled,
        };
        for (const [k, v] of Object.entries(playFlags)) {
          if (typeof v !== 'boolean') {
            throw new Error(`Learner profile missing play_${k}_enabled flag. Please run migrations.`);
          }
        }

        // Master play-timers toggle and dependent-on-work flag (default safe values if columns absent)
        const masterPlayTimers = learner.play_timers_enabled !== false;
        const dependentOnWork = learner.play_dependent_on_work === true;
        playTimersEnabledRef.current = masterPlayTimers;
        playDependentOnWorkRef.current = dependentOnWork;

        // When master is off, treat all play portions as disabled (override individual flags)
        const effectivePlayFlags = masterPlayTimers ? playFlags : {
          comprehension: false,
          exercise: false,
          worksheet: false,
          test: false,
        };
        setPlayPortionsEnabled(effectivePlayFlags);
        playPortionsEnabledRef.current = effectivePlayFlags;
        
        // Load phase timer settings from learner profile
        const timers = loadPhaseTimersForLearner(learner);
        setPhaseTimers(timers);
        
        // Initialize currentTimerMode (null = not started yet), but do not clobber
        // any existing restore/resume-derived modes.
        setCurrentTimerMode((prev) => {
          const hasExistingMode = prev && Object.values(prev).some((mode) => mode === 'play' || mode === 'work');
          if (hasExistingMode) return prev;
          return {
            discussion: null,
            comprehension: null,
            exercise: null,
            worksheet: null,
            test: null
          };
        });
        
        // Check for active golden key on this lesson (only affects play timers when Golden Keys are enabled)
        // Key format must match V1 + /learn: `${subject}/${lesson}`.
        if (!goldenKeyLessonKey) {
          throw new Error('Missing lesson key for golden key lookup.');
        }
        const activeKeys = learner.active_golden_keys || {};
        if (learner.golden_keys_enabled && activeKeys[goldenKeyLessonKey]) {
          setHasGoldenKey(true);
          setIsGoldenKeySuspended(false);
          setGoldenKeyBonus(timers.golden_key_bonus_min || 0);
        } else {
          // The URL flag is compatibility/display metadata only. Durable lesson
          // ownership must already exist in active_golden_keys before session load.
          setHasGoldenKey(false);
          setIsGoldenKeySuspended(false);
          setGoldenKeyBonus(0);
        }
        if (goldenKeyFromUrl && !activeKeys[goldenKeyLessonKey]) {
          console.warn('[SessionPageV2] Ignoring uncommitted Golden Key URL flag.');
        }
                addEvent(`ðŸ‘¤ Loaded learner: ${learner.name}`);
        setLearnerLoading(false);
      } catch (err) {
        console.error('[SessionPageV2] Learner load error:', err);
        setLearnerError(err.message);
        setLearnerLoading(false);
      }
    }
    
    loadLearnerProfile();
  // lessonData and lessonKey intentionally omitted: they are not used inside loadLearnerProfile
  // and including them caused a redundant Supabase fetch every time the lesson loaded.
  // planEnt?.goldenKeyFeatures intentionally omitted: it's read via planGoldenKeyFeaturesRef to avoid
  // a third re-load when the profiles query resolves. The plan-tier effect above handles post-load sync.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executionAuthorization, lessonId, subjectParam, goldenKeyFromUrl, goldenKeyLessonKey, learnerIdParam]);

  // Live-update learner settings (no localStorage persistence)
  useEffect(() => {
    if (!learnerProfile?.id) return;

    const unsubscribe = subscribeLearnerSettingsPatches((msg) => {
      if (!msg) return;
      if (String(msg.learnerId || '') !== String(learnerProfile.id)) return;

      const patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : null;
      if (!patch) return;

      if ('golden_keys_enabled' in patch) {
        const next = patch.golden_keys_enabled;
        if (typeof next !== 'boolean') return;
        const coerced = planEnt?.goldenKeyFeatures ? next : false;
        setGoldenKeysEnabled(coerced);
        goldenKeysEnabledRef.current = coerced;
        try { timerServiceRef.current?.setGoldenKeysEnabled?.(coerced); } catch {}

        const durableActive = !!learnerProfileRef.current?.active_golden_keys?.[goldenKeyLessonKeyRef.current];
        const applied = hasGoldenKeyRef.current || durableActive;
        const suspended = isGoldenKeySuspendedRef.current;
        if (applied && !hasGoldenKeyRef.current) setHasGoldenKey(true);
        if (!coerced) setGoldenKeyEligible(false);

        const pt = phaseTimersRef.current;
        if (pt && timerServiceRef.current) {
          const m2s = (m) => Math.max(0, Number(m || 0)) * 60;
          const bonusMinutes = coerced && applied && !suspended ? Math.max(0, Number(pt.golden_key_bonus_min || 0)) : 0;
          const bonusSec = bonusMinutes * 60;
          setGoldenKeyBonus(bonusMinutes);
          timerServiceRef.current.setPlayTimerLimits({
            comprehension: m2s(pt.comprehension_play_min) + bonusSec,
            exercise: m2s(pt.exercise_play_min) + bonusSec,
            worksheet: m2s(pt.worksheet_play_min) + bonusSec,
            test: m2s(pt.test_play_min) + bonusSec,
          });
          persistGoldenKeyFeatureState('golden-key-feature-toggle', { applied, suspended, bonusMinutes });
          setTimerRefreshKey(k => k + 1);
        } else if (!coerced) {
          setGoldenKeyBonus(0);
        }
      }
      const nextPlayFlags = {
        comprehension: ('play_comprehension_enabled' in patch) ? patch.play_comprehension_enabled : undefined,
        exercise: ('play_exercise_enabled' in patch) ? patch.play_exercise_enabled : undefined,
        worksheet: ('play_worksheet_enabled' in patch) ? patch.play_worksheet_enabled : undefined,
        test: ('play_test_enabled' in patch) ? patch.play_test_enabled : undefined,
      };

      // Live update: master play-timers toggle
      if ('play_timers_enabled' in patch) {
        const nextMaster = patch.play_timers_enabled !== false;
        playTimersEnabledRef.current = nextMaster;
        if (!nextMaster) {
          // Master off — disable all play portions immediately
          const allOff = { comprehension: false, exercise: false, worksheet: false, test: false };
          setPlayPortionsEnabled(allOff);
          playPortionsEnabledRef.current = allOff;
          // If currently at a Go gate, jump to work immediately
          try {
            const phaseNow = String(currentPhaseRef.current || '');
            const phaseStateMap = {
              comprehension: comprehensionStateRef.current,
              exercise: exerciseStateRef.current,
              worksheet: worksheetStateRef.current,
              test: testStateRef.current,
            };
            const refMap = {
              comprehension: comprehensionPhaseRef,
              exercise: exercisePhaseRef,
              worksheet: worksheetPhaseRef,
              test: testPhaseRef,
            };
            if (['comprehension', 'exercise', 'worksheet', 'test'].includes(phaseNow)
              && phaseStateMap[phaseNow] === 'awaiting-go') {
              transitionToWorkTimer(phaseNow);
              refMap[phaseNow]?.current?.go?.();
            }
          } catch {}
        }
      }

      // Live update: play_dependent_on_work
      if ('play_dependent_on_work' in patch) {
        playDependentOnWorkRef.current = patch.play_dependent_on_work === true;
      }

      // Live update: tts_unskippable
      if ('tts_unskippable' in patch) {
        const next = patch.tts_unskippable === true;
        setTtsUnskippable(next);
        ttsUnskippableRef.current = next;
      }

      const hasAnyPlayFlag = Object.values(nextPlayFlags).some(v => v !== undefined);
      if (hasAnyPlayFlag) {
        const merged = {
          ...playPortionsEnabledRef.current,
          ...(typeof nextPlayFlags.comprehension === 'boolean' ? { comprehension: nextPlayFlags.comprehension } : {}),
          ...(typeof nextPlayFlags.exercise === 'boolean' ? { exercise: nextPlayFlags.exercise } : {}),
          ...(typeof nextPlayFlags.worksheet === 'boolean' ? { worksheet: nextPlayFlags.worksheet } : {}),
          ...(typeof nextPlayFlags.test === 'boolean' ? { test: nextPlayFlags.test } : {}),
        };
        setPlayPortionsEnabled(merged);
        playPortionsEnabledRef.current = merged;

        // If play portion is turned off while sitting at the Go gate, jump straight to work.
        // (Do not attempt to interrupt intro playback states here.)
        try {
          const phaseNow = String(currentPhaseRef.current || '');
          const disableNow = (
            (phaseNow === 'comprehension' && nextPlayFlags.comprehension === false) ||
            (phaseNow === 'exercise' && nextPlayFlags.exercise === false) ||
            (phaseNow === 'worksheet' && nextPlayFlags.worksheet === false) ||
            (phaseNow === 'test' && nextPlayFlags.test === false)
          );
          if (disableNow) {
            const phaseStateMap = {
              comprehension: comprehensionStateRef.current,
              exercise: exerciseStateRef.current,
              worksheet: worksheetStateRef.current,
              test: testStateRef.current,
            };
            const refMap = {
              comprehension: comprehensionPhaseRef,
              exercise: exercisePhaseRef,
              worksheet: worksheetPhaseRef,
              test: testPhaseRef,
            };
            if (phaseStateMap[phaseNow] === 'awaiting-go') {
              transitionToWorkTimer(phaseNow);
              refMap[phaseNow]?.current?.go?.();
            }
          }
        } catch {}
      }
    });

    return () => {
      try { unsubscribe?.(); } catch {}
    };
  }, [learnerProfile?.id, planEnt?.goldenKeyFeatures]);

  // Keep mirror refs in sync so stale closures always read the current set value.
  useEffect(() => { generatedWorksheetRef.current = generatedWorksheet; }, [generatedWorksheet]);
  useEffect(() => { generatedTestRef.current = generatedTest; }, [generatedTest]);
  useEffect(() => { generatedComprehensionRef.current = generatedComprehension; }, [generatedComprehension]);
  useEffect(() => { generatedExerciseRef.current = generatedExercise; }, [generatedExercise]);

  const addEvent = (msg) => {
    const timestamp = new Date().toLocaleTimeString();
    setEvents(prev => [`[${timestamp}] ${msg}`, ...prev].slice(0, 15));
  };

  // Learner target helper: no silent defaults. Returns positive integer or null (caller must block start).
  const getLearnerTarget = useCallback((phaseName) => {
    const lid = sessionLearnerIdRef.current || learnerProfile?.id || null;
    const raw = resolveLearnerAssessmentTarget(learnerProfile, phaseName, { learnerId: lid || '' });
    if (!Number.isFinite(raw) || raw <= 0) {
      setLearnerError(`Missing question count for ${phaseName}. Update Questions per Phase and retry.`);
      setError(null);
      addEvent(`\u26A0\uFE0F Missing learner target for ${phaseName}`);
      return null;
    }
    return raw;
  }, [learnerProfile]);

  const getAssessmentStorageKey = useCallback(() => {
    return lessonKey || null;
  }, [lessonKey]);

  const persistAssessments = useCallback((worksheetSet, testSet, comprehensionSet, exerciseSet) => {
    const key = getAssessmentStorageKey();
    if (!key) return;
    const learnerId = learnerProfile?.id || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null);
    try {
      const payload = {};

      const pick = (explicit, fallback) => {
        if (Array.isArray(explicit) && explicit.length) return explicit;
        if (Array.isArray(fallback) && fallback.length) return fallback;
        return undefined;
      };

      const ws = pick(worksheetSet, generatedWorksheetRef.current);
      const ts = pick(testSet, generatedTestRef.current);
      const comp = pick(comprehensionSet, generatedComprehensionRef.current);
      const ex = pick(exerciseSet, generatedExerciseRef.current);

      if (ws) payload.worksheet = ws;
      if (ts) payload.test = ts;
      if (comp) payload.comprehension = comp;
      if (ex) payload.exercise = ex;

      if (!Object.keys(payload).length) return;
      saveAssessments(key, payload, { learnerId });
    } catch {
      /* noop */
    }
  }, [getAssessmentStorageKey, learnerProfile]);

  // Build all phase question sets from one canonical shuffle. The shared helper is
  // also used by facilitator-side Syllabus printing, so printing before a lesson
  // establishes the exact worksheet/test that the learner later receives.
  const buildAllPhaseSets = useCallback(() => {
    if (!lessonData) return null;
    if (buildAllPhaseSetsCache.current?.lessonData === lessonData) {
      return buildAllPhaseSetsCache.current.sets;
    }

    const sets = buildAssessmentPhaseSets({
      lessonData,
      targets: {
        comprehension: getLearnerTarget('comprehension') || 5,
        exercise: getLearnerTarget('exercise') || 10,
        worksheet: getLearnerTarget('worksheet') || 15,
        test: getLearnerTarget('test') || 10,
      },
    });
    if (!sets) return null;
    buildAllPhaseSetsCache.current = { lessonData, sets };
    return sets;
  }, [lessonData, getLearnerTarget]);

  const testRephraseRequestRef = useRef(null);
  const testRephraseAttemptedRef = useRef('');
  const prepareRephrasedTestDeck = useCallback(async () => {
    const learnerId = sessionLearnerIdRef.current || learnerProfileRef.current?.id || null;
    if (!lessonData || !lessonKey || !learnerId) return generatedTestRef.current;
    // Do not change Test items or answer identities after an attempt has begun.
    if (snapshotServiceRef.current?.snapshot?.phaseData?.test) return generatedTestRef.current;
    const current = generatedTestRef.current;
    if (Array.isArray(current) && current.length && current.every((item) => item.rewordedFrom?.question)) return current;
    const requestKey = `${lessonKey}:${learnerId}`;
    if (testRephraseRequestRef.current) return testRephraseRequestRef.current;
    if (testRephraseAttemptedRef.current === requestKey) return current;
    testRephraseAttemptedRef.current = requestKey;
    const request = (async () => {
      const sets = buildAllPhaseSets() || {};
      try {
        const stored = await getStoredAssessments(lessonKey, { learnerId });
        if (Array.isArray(stored?.test) && stored.test.length &&
            stored.test.every((item) => item.rewordedFrom?.question)) {
          buildAllPhaseSetsCache.current = { lessonData, sets: { ...sets, ...stored } };
          generatedTestRef.current = stored.test;
          setGeneratedTest(stored.test);
          return stored.test;
        }
      } catch {}
      const previousQuestions = ['comprehension', 'exercise', 'worksheet']
        .flatMap((phase) => (Array.isArray(sets[phase]) ? sets[phase] : []))
        .map((item) => String(item?.question || item?.prompt || '').trim()).filter(Boolean);
      try {
        const reworded = await requestRephrasedAssessmentTest({
          lessonData, targetCount: resolveLearnerAssessmentTarget(learnerProfileRef.current, 'test', { learnerId }) || sets.test?.length || 10,
          previousQuestions,
        });
        if (!reworded?.length || snapshotServiceRef.current?.snapshot?.phaseData?.test) return generatedTestRef.current;
        const revised = { ...sets, test: reworded };
        buildAllPhaseSetsCache.current = { lessonData, sets: revised };
        generatedTestRef.current = reworded;
        setGeneratedTest(reworded);
        await saveAssessments(lessonKey, revised, { learnerId, replaceTest: true });
        return reworded;
      } catch (cause) {
        console.warn('[SessionPageV2] Could not rephrase Test questions; existing Test is preserved.', cause);
        return generatedTestRef.current;
      }
    })().finally(() => { testRephraseRequestRef.current = null; });
    testRephraseRequestRef.current = request;
    return request;
  }, [lessonData, lessonKey, learnerProfile?.id, buildAllPhaseSets, getLearnerTarget]);

  const prepareRephrasedTestDeckRef = useRef(prepareRephrasedTestDeck);
  useEffect(() => { prepareRephrasedTestDeckRef.current = prepareRephrasedTestDeck; }, [prepareRephrasedTestDeck]);

  const resolveAssessmentIsolation = useCallback(async () => {
    if (!lessonData) return null;
    const phaseSets = buildAllPhaseSets() || {};
    const analysis = await analyzeAssessmentIsolation({
      lessonKey,
      lessonId,
      lessonData,
      phaseSets,
    });
    assessmentIsolationRef.current = analysis;
    return analysis;
  }, [buildAllPhaseSets, lessonData, lessonId, lessonKey]);

  // Load persisted worksheet/test sets for printing (local+Supabase)
  useEffect(() => {
    if (!lessonKey) return;
    let cancelled = false;

    const loadStored = async () => {
      try {
        const learnerId = learnerProfile?.id || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null);
        const stored = await getStoredAssessments(lessonKey, { learnerId });
        if (cancelled) return;
        if (!stored) {
          // Nothing in Supabase yet — generate all 4 sets now and persist immediately
          // so that a second device loading this lesson before any phase starts still
          // receives the same canonical random draw.
          if (lessonData && !buildAllPhaseSetsCache.current) {
            const earlyBuild = buildAllPhaseSets();
            if (earlyBuild) {
              setGeneratedComprehension(earlyBuild.comprehension || []);
              setGeneratedExercise(earlyBuild.exercise || []);
              setGeneratedWorksheet(earlyBuild.worksheet || []);
              setGeneratedTest(earlyBuild.test || []);
              persistAssessments(
                earlyBuild.worksheet,
                earlyBuild.test,
                earlyBuild.comprehension,
                earlyBuild.exercise,
              );
            }
          }
          return;
        }
        if (Array.isArray(stored.comprehension) && stored.comprehension.length) {
          setGeneratedComprehension(stored.comprehension);
        }
        if (Array.isArray(stored.exercise) && stored.exercise.length) {
          setGeneratedExercise(stored.exercise);
        }
        if (Array.isArray(stored.worksheet) && stored.worksheet.length) {
          setGeneratedWorksheet(stored.worksheet);
        }
        if (Array.isArray(stored.test) && stored.test.length) {
          setGeneratedTest(stored.test);
        }
        // Pre-seed the phase-sets cache from storage so stale closures in start*Phase
        // see the stored sets and never regenerate a different random draw mid-session.
        // Guard: only seed when cache is empty — don't overwrite a cache already
        // populated by a running session (would cause print/audio split).
        if (
          !buildAllPhaseSetsCache.current &&
          lessonData &&
          Array.isArray(stored.comprehension) && stored.comprehension.length &&
          Array.isArray(stored.exercise)       && stored.exercise.length      &&
          Array.isArray(stored.worksheet)      && stored.worksheet.length     &&
          Array.isArray(stored.test)           && stored.test.length
        ) {
          buildAllPhaseSetsCache.current = {
            lessonData,
            sets: {
              comprehension: stored.comprehension,
              exercise:      stored.exercise,
              worksheet:     stored.worksheet,
              test:          stored.test,
            },
          };
        }
      } catch {
        /* noop */
      }
    };

    loadStored();
    return () => { cancelled = true; };
  }, [lessonKey, lessonData, learnerProfile, buildAllPhaseSets, persistAssessments]);
  
  // Initialize shared EventBus (must be first)
  useEffect(() => {
    eventBusRef.current = new EventBus();
    
    return () => {
      if (eventBusRef.current) {
        eventBusRef.current.clear();
        eventBusRef.current = null;
      }
    };
  }, []);
  
  // Initialize SnapshotService after lesson loads
  useEffect(() => {
    if (executionAuthorization !== 'allowed' || !lessonData || !learnerProfile || !browserSessionId || !lessonKey) return;

    let cancelled = false;
    setSnapshotLoaded(false);
    setResumePhase(null);
    resumePhaseRef.current = null;

    const sessionId = browserSessionId;
    const learnerId = learnerProfile.id;

    // Use the same authenticated Supabase client as the rest of the learner session.
    // A separately constructed client could have no auth session and silently leave
    // lesson snapshots local-only, defeating cross-device recovery.
    const supabase = getSupabaseClient();

    try {
      const service = new SnapshotService({
        sessionId,
        learnerId,
        lessonKey,
        supabaseClient: supabase
      });

      snapshotServiceRef.current = service;

      service.initialize().then(loadedSnapshot => {
        if (cancelled) return;
        const snapshot = canRestoreSnapshotForExecution({
          snapshot: loadedSnapshot,
          executionAuthorization,
          authorizedOccurrenceId,
          authorizedResumeBrowserSessionId,
          subject: subjectParam,
        }) ? loadedSnapshot : null;
        if (loadedSnapshot && !snapshot) {
          rejectSnapshotForActiveExecution(service);
          addEvent('Ignored saved progress from a different Syllabus occurrence.');
        }
        if (snapshot) {
          const normalizedResumePhase = deriveResumePhaseFromSnapshot(snapshot);
          const resumePhaseName = normalizedResumePhase || null;

          if (snapshot.currentPhase && normalizedResumePhase !== snapshot.currentPhase) {
            addEvent(`Loaded snapshot - resume normalized to ${normalizedResumePhase} (was ${snapshot.currentPhase})`);
          } else if (snapshot.resume?.phase && normalizedResumePhase !== snapshot.resume.phase) {
            addEvent(`Loaded legacy snapshot - resume normalized to ${normalizedResumePhase} (was ${snapshot.resume.phase})`);
          } else if (snapshot.phase && normalizedResumePhase !== snapshot.phase) {
            addEvent(`Loaded legacy snapshot - resume normalized to ${normalizedResumePhase} (was ${snapshot.phase})`);
          } else {
            addEvent(`💾 Loaded snapshot - Resume from: ${resumePhaseName || 'idle'}`);
          }

          setResumePhase(resumePhaseName);
          resumePhaseRef.current = resumePhaseName;
          // The latest phase checkpoint retains the full lesson reward ledger.
          const rewardSnapshots = Object.values(snapshot?.phaseData || {})
            .filter(row => row?.workTimerReward)
            .sort((a, b) => Date.parse(a.lastActionAt || 0) - Date.parse(b.lastActionAt || 0));
          const savedReward = rewardSnapshots.at(-1)?.workTimerReward || null;
          if (savedReward) {
            const restoredReward = restoreWorkTimerReward(savedReward,
              sonomaWorkRewardRef.current || createWorkTimerReward(learnerProfileRef.current || {}, 'sonoma'), 'sonoma');
            sonomaWorkRewardRef.current = restoredReward;
            setSonomaWorkReward(restoredReward);
          }
          const restoredResponseTurn = resumePhaseName ? snapshot?.phaseData?.[resumePhaseName]?.responsePacing : null;
          if (restoredResponseTurn?.id && restoredResponseTurn?.startedAt) {
            sonomaResponseTurnRef.current = restoredResponseTurn;
            setSonomaResponseTurn(restoredResponseTurn);
          } else {
            sonomaResponseTurnRef.current = null;
            setSonomaResponseTurn(null);
          }
          if (restoredResponseTurn?.escalated && sonomaWorkRewardRef.current?.settings?.style === 'countup') {
            const recoveredReward = recordWorkTimerStall(sonomaWorkRewardRef.current,
              restoredResponseTurn, sonomaResponseElapsedSeconds(restoredResponseTurn, Date.now()));
            sonomaWorkRewardRef.current = recoveredReward;
            setSonomaWorkReward(recoveredReward);
          }

          const isBeginningPhase = !resumePhaseName || resumePhaseName === 'idle';

          const storedTranscript = snapshot?.transcript;
          const storedLines = Array.isArray(storedTranscript?.lines) ? storedTranscript.lines : null;
          if (isBeginningPhase) {
            // If snapshot is already at the beginning, start fresh and clear any stale captions.
            resetTranscriptState({ persist: true });
          } else if (storedLines && storedLines.length) {
            const normalized = storedLines.map((l) => ({
              text: String(l?.text || ''),
              role: l?.role === 'user' ? 'user' : 'assistant',
              ...(l?.phase ? { phase: String(l.phase) } : {}),
              ...(l?.kind ? { kind: String(l.kind) } : {}),
              ...(l?.featureId ? { featureId: String(l.featureId) } : {}),
            }));
            setTranscriptLines(normalized);
            // Mark how many lines came from prior sessions so the next save only includes new lines.
            sessionTranscriptStartIdxRef.current = normalized.length;
            const nextActive = Number.isFinite(storedTranscript?.activeIndex) ? storedTranscript.activeIndex : (normalized.length ? normalized.length - 1 : -1);
            setActiveCaptionIndex(nextActive);
            const lastAssistant = [...normalized].reverse().find((l) => l.role !== 'user');
            setCurrentCaption(lastAssistant?.text || '');
            // Restore discussion objective state so resume has the right badge/history
            const savedObjIndices = snapshot?.phaseData?.discussion?.completedObjectiveIndices;
            if (Array.isArray(savedObjIndices) && savedObjIndices.length > 0) {
              setDiscussionCompletedIndices(savedObjIndices);
              discussionCompletedIndicesRef.current = savedObjIndices;
            }
          } else {
            resetTranscriptState({ persist: true });
          }

          const snapshotGoldenKey = snapshot?.featureState?.goldenKey;
          const durableGoldenKey = !!learnerProfile?.active_golden_keys?.[goldenKeyLessonKey];
          if (durableGoldenKey && snapshotGoldenKey?.applied === true) {
            const suspended = snapshotGoldenKey.suspended === true;
            const bonusMinutes = suspended ? 0 : Math.max(0, Number(snapshotGoldenKey.bonusMinutes ?? phaseTimersRef.current?.golden_key_bonus_min ?? 0));
            setHasGoldenKey(true);
            setIsGoldenKeySuspended(suspended);
            setGoldenKeyBonus(bonusMinutes);
          }
          if (snapshot.timerState) {
            // Keep UI timer mode aligned with the restored timer engine state.
            applyRestoredTimerStateToUi(snapshot.timerState, 'snapshot-load');
            if (timerServiceRef.current) {
              try {
                timerServiceRef.current.restoreState(snapshot.timerState);
                timerServiceRef.current.resync?.('snapshot-restore');
                hydrateWorkTimerSummaryFromTimerService('snapshot-restore');
              } catch {}
            } else {
              pendingTimerStateRef.current = snapshot.timerState;
            }
          }
        } else {
          resetTranscriptState();
          sonomaResponseTurnRef.current = null;
          setSonomaResponseTurn(null);
          addEvent('No snapshot found - Starting fresh');
        }
      }).catch(err => {
        if (cancelled) return;
        console.error('[SessionPageV2] Snapshot init error:', err);
        setError('Unable to load saved progress for this lesson.');
      }).finally(() => {
        if (!cancelled) {
          setSnapshotLoaded(true);
        }
      });
    } catch (err) {
      console.error('[SessionPageV2] Snapshot service construction failed:', err);
      setError('Unable to initialize persistence for this lesson.');
      setSnapshotLoaded(true);
    }

    return () => {
      cancelled = true;
      snapshotServiceRef.current = null;
    };
  }, [executionAuthorization, authorizedOccurrenceId, authorizedResumeBrowserSessionId, subjectParam, lessonData, learnerProfile, browserSessionId, lessonKey, resetTranscriptState, applyRestoredTimerStateToUi]);

  // Pre-Begin conflict watch: repeatedly checks for an active session on another device
  // every 4 seconds until the user clicks Begin/Resume (which starts real tracking + polling)
  // or the dialog is already showing. This covers both:
  //   (a) Device B arriving while Device A already owns the session (gate before Begin)
  //   (b) Device A sitting at the Begin screen while Device B takes over in real-time
  useEffect(() => {
    const learnerId = learnerProfile?.id || null;
    const effectiveLessonId = goldenKeyLessonKey || lessonKey || null;
    if (!learnerId || learnerId === 'demo' || !effectiveLessonId || !browserSessionId) return;

    // Clear any previous interval when deps change
    if (preBeginConflictIntervalRef.current) {
      clearInterval(preBeginConflictIntervalRef.current);
      preBeginConflictIntervalRef.current = null;
    }

    const runCheck = async () => {
      // If Begin was clicked while this check was in-flight, abort — don't
      // raise a spurious conflict dialog after the session has already started.
      if (!preBeginConflictIntervalRef.current) return;
      try {
        const { checkLessonSessionConflict } = await import('@/app/lib/sessionTracking');
        const result = await checkLessonSessionConflict(learnerId, effectiveLessonId, browserSessionId);
        // Re-check after await: interval may have been cleared by Begin click during the fetch
        if (!preBeginConflictIntervalRef.current) return;
        if (result?.conflict) {
          setConflictingSession(result.existingSession);
          setShowTakeoverDialog(true);
          // Stop watching — dialog is up
          if (preBeginConflictIntervalRef.current) {
            clearInterval(preBeginConflictIntervalRef.current);
            preBeginConflictIntervalRef.current = null;
          }
        }
      } catch {}
    };

    // Set interval FIRST so preBeginConflictIntervalRef.current is truthy when the
    // immediate first call runs — otherwise the guard inside runCheck aborts it.
    preBeginConflictIntervalRef.current = setInterval(runCheck, 4000);
    runCheck();

    return () => {
      if (preBeginConflictIntervalRef.current) {
        clearInterval(preBeginConflictIntervalRef.current);
        preBeginConflictIntervalRef.current = null;
      }
    };
  }, [learnerProfile?.id, goldenKeyLessonKey, lessonKey, browserSessionId]);

  // Initialize TimerService
  useEffect(() => {
    if (!eventBusRef.current || !lessonKey || !phaseTimers) return;

    const eventBus = eventBusRef.current;

    // Convert minutes -> seconds; golden key bonus applies to play timers only (and only when Golden Keys are enabled).
    const playBonusSec = goldenKeysEnabledRef.current
      ? Math.max(0, Number(goldenKeyBonusRef.current || 0)) * 60
      : 0;
    const m2s = (m) => Math.max(0, Number(m || 0)) * 60;

    const playTimerLimits = {
      comprehension: m2s(phaseTimers.comprehension_play_min) + playBonusSec,
      exercise: m2s(phaseTimers.exercise_play_min) + playBonusSec,
      worksheet: m2s(phaseTimers.worksheet_play_min) + playBonusSec,
      test: m2s(phaseTimers.test_play_min) + playBonusSec
    };

    const workPhaseTimeLimits = {
      discussion: m2s(phaseTimers.discussion_work_min),
      comprehension: m2s(phaseTimers.comprehension_work_min),
      exercise: m2s(phaseTimers.exercise_work_min),
      worksheet: m2s(phaseTimers.worksheet_work_min),
      test: m2s(phaseTimers.test_work_min)
    };

    // Forward timer events to UI
    const unsubWorkTick = eventBus.on('workPhaseTimerTick', (data) => {
      setWorkPhaseTime(data.formatted);
      setWorkPhaseRemaining(data.remainingFormatted);
    });

    const unsubWorkComplete = eventBus.on('workPhaseTimerComplete', (data) => {
      addEvent(`â±ï¸ ${data.phase} timer complete!`);
      hydrateWorkTimerSummaryFromTimerService('workPhaseTimerComplete');
    });

    const unsubGoldenKey = eventBus.on('goldenKeyEligible', (data) => {
      if (goldenKeysEnabledRef.current === false) return;
      if (sonomaWorkRewardRef.current?.settings?.style === 'countup') return;
      const eligible = data?.eligible === true;
      setGoldenKeyEligible(eligible);
      if (eligible) addEvent('🔑 Golden Key earned!');
    });

    // Play timer expired event (V1 parity - triggers 30-second overlay)
    const unsubPlayExpired = eventBus.on('playTimerExpired', (data) => {
      setPlayExpiredPhase(data.phase || null);
      setShowPlayTimeExpired(true);
      // Trigger phase transition logic
      handlePhaseTimerTimeUp();
    });
    
    // Subscribe to timer tick events for display - separate handlers for play and work
    const unsubPlayTick = eventBus.on('playTimerTick', (data) => {
      setPlayTimerDisplayElapsed(data.elapsed || 0);
      setPlayTimerDisplayRemaining(data.remaining || 0);
    });
    
    const unsubWorkTick2 = eventBus.on('workPhaseTimerTick', (data) => {
      setWorkTimerDisplayElapsed(data.elapsed || 0);
      setWorkTimerDisplayRemaining(data.remaining || 0);
    });
    
    // Initialize display on timer start - separate for play and work
    const unsubPlayStart = eventBus.on('playTimerStart', (data) => {
      setPlayTimerDisplayElapsed(0);
      setPlayTimerDisplayRemaining(data.timeLimit || 0);
    });
    
    const unsubWorkStart = eventBus.on('workPhaseTimerStart', (data) => {
      setWorkTimerDisplayElapsed(0);
      setWorkTimerDisplayRemaining(data.timeLimit || 0);
    });

    const timer = new TimerService(eventBus, {
      lessonKey,
      playTimerLimits,
      workPhaseTimeLimits,
      goldenKeysEnabled: goldenKeysEnabledRef.current
    });

    timerServiceRef.current = timer;

    // Apply any snapshot-restored timer state once timer exists
    if (pendingTimerStateRef.current) {
      try {
        const pending = pendingTimerStateRef.current;
        applyRestoredTimerStateToUi(pending, 'pending-timerstate');
        timer.restoreState(pending);
        timer.resync?.('pending-restore');
        hydrateWorkTimerSummaryFromTimerService('pending-restore');
      } catch {}
      pendingTimerStateRef.current = null;
    }

    return () => {
      try { unsubWorkTick?.(); } catch {}
      try { unsubWorkComplete?.(); } catch {}
      try { unsubGoldenKey?.(); } catch {}
      try { unsubPlayExpired?.(); } catch {}
      try { unsubPlayTick?.(); } catch {}
      try { unsubWorkTick2?.(); } catch {}
      try { unsubPlayStart?.(); } catch {}
      try { unsubWorkStart?.(); } catch {}
      timer.destroy();
      timerServiceRef.current = null;
    };
  }, [lessonKey, phaseTimers, applyRestoredTimerStateToUi]);

  // Update play timer limits when bonus/enabled state changes (do not recreate TimerService).
  useEffect(() => {
    if (!timerServiceRef.current || !phaseTimers) return;

    // Read state values directly (not refs) — the effect fires because these state
    // values changed, and the refs may lag by one render if the ref-sync effect
    // hasn't run yet in the same batch.
    const playBonusSec = goldenKeysEnabled
      ? Math.max(0, Number(goldenKeyBonus || 0)) * 60
      : 0;
    const m2s = (m) => Math.max(0, Number(m || 0)) * 60;

    timerServiceRef.current.setPlayTimerLimits({
      comprehension: m2s(phaseTimers.comprehension_play_min) + playBonusSec,
      exercise: m2s(phaseTimers.exercise_play_min) + playBonusSec,
      worksheet: m2s(phaseTimers.worksheet_play_min) + playBonusSec,
      test: m2s(phaseTimers.test_play_min) + playBonusSec
    });
  }, [phaseTimers, goldenKeyBonus, goldenKeysEnabled]);
  
  // Initialize KeyboardService
  useEffect(() => {
    if (!eventBusRef.current) return;
    
    const eventBus = eventBusRef.current;
    
    // Forward hotkey events
    const unsubHotkey = eventBus.on('hotkeyPressed', (data) => {
      handleHotkey(data);
    });
    
    const keyboard = new KeyboardService(eventBus);
    
    keyboardServiceRef.current = keyboard;
    keyboard.init();
    
    return () => {
      keyboard.destroy();
      keyboardServiceRef.current = null;
    };
  }, []);

  const shareOrPreviewPdf = useCallback(async (blob, fileName = 'document.pdf', previewWin = null) => {
    await shareOrPreviewAssessmentPdf(blob, fileName, previewWin);
  }, []);

  const createPdfForItems = useCallback(async (items = [], label = 'worksheet', previewWin = null) => {
    try {
      await createAssessmentPdf({
        items,
        label,
        lessonTitle: (lessonData?.title || lessonKey || lessonId || 'Lesson').trim(),
        fileBase: lessonKey || lessonId || 'lesson',
        previewWin,
      });
    } catch (err) {
      console.error('[SessionPageV2] PDF generation failed', err);
      setDownloadError('Failed to generate PDF.');
    }
  }, [lessonData, lessonKey, lessonId]);

  const handleTestOverrideAnswer = useCallback(async (index, status, reason) => {
    if (!['correct', 'partial', 'incorrect'].includes(status) || !String(reason || '').trim()) {
      throw new Error('Select a judgment and give a reason for the review.');
    }
    const ok = await ensurePinAllowed('facilitator');
    if (!ok) throw new Error('Facilitator PIN verification is required.');
    const phase = testPhaseRef.current;
    const original = phase?.answers?.[index];
    if (!original) throw new Error('The original Test response is unavailable. Nothing was changed.');
    const reviewId = `test-review:${index}:${Date.now()}`;
    const evidence = masteryEvidenceClientRef.current;
    // The original learner response and AI judgment are immutable evidence.
    // Record the authorized revision as an additional event before applying it.
    if (evidence?.enabled) {
      const saved = await evidence.recordInteractionEvent({
        eventType: STAGE_2_EVIDENCE_EVENT_TYPES.TEST_GRADE_REVIEWED,
        phase: 'test', itemId: original.questionId,
        itemExposureId: null, suffix: reviewId,
        payload: {
          question_index: index, original_question: original.question,
          response_value: original.userAnswer ?? null,
          previous_status: original.judgmentStatus || (original.isCorrect ? 'correct' : 'incorrect'),
          previous_reason: original.judgmentReason || null,
          revised_status: status, revised_reason: String(reason).trim(),
          reviewed_by: 'pin_verified_facilitator',
        },
      });
      if (!saved?.ok) throw new Error('The grading review could not be recorded. No grade was changed.');
    }
    const revised = phase.applyFacilitatorReview(index, status, reason);
    testGradeRef.current = revised;
    setTestGrade(revised);
    const snapshot = snapshotServiceRef.current;
    if (snapshot) {
      const saved = await snapshot.saveProgress('test-grade-review', {
        phaseOverride: 'test', score: revised.score,
        totalQuestions: revised.totalQuestions,
        questions: generatedTestRef.current || [],
        nextQuestionIndex: revised.totalQuestions,
        answers: revised.answers, reviewIndex: phase.reviewIndex,
        timerMode: 'work',
      });
      if (!saved) throw new Error('The review was recorded, but the local Test snapshot could not be confirmed. The grade is retained here.');
    }
    return revised;
  }, []);

  const handleDownloadWorksheet = useCallback(async () => {
    const ok = await ensurePinAllowed('download');
    if (!ok) return;
    const previewWin = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
    setDownloadError('');

    let source = generatedWorksheetRef.current;
    if (!source || !source.length) {
      const allSets = buildAllPhaseSets() || {};
      source = allSets.worksheet || [];
      if (source.length) {
        setGeneratedWorksheet(source);
        if (!generatedTestRef.current?.length)          setGeneratedTest(allSets.test || []);
        if (!generatedComprehensionRef.current?.length) setGeneratedComprehension(allSets.comprehension || []);
        if (!generatedExerciseRef.current?.length)      setGeneratedExercise(allSets.exercise || []);
        persistAssessments(source, allSets.test || generatedTestRef.current, allSets.comprehension || generatedComprehensionRef.current, allSets.exercise || generatedExerciseRef.current);
      }
    }

    if (!source || !source.length) {
      setDownloadError('Worksheet content is unavailable for this lesson.');
      return;
    }

    await createPdfForItems(source.map((q, i) => ({ ...q, number: q.number || (i + 1) })), 'worksheet', previewWin);
  }, [buildAllPhaseSets, createPdfForItems, persistAssessments]);

  const handleDownloadTest = useCallback(async () => {
    const ok = await ensurePinAllowed('download');
    if (!ok) return;
    const previewWin = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
    setDownloadError('');

    await prepareRephrasedTestDeck();
    let source = generatedTestRef.current;
    if (!source || !source.length) {
      const allSets = buildAllPhaseSets() || {};
      source = allSets.test || [];
      if (source.length) {
        setGeneratedTest(source);
        if (!generatedWorksheetRef.current?.length)     setGeneratedWorksheet(allSets.worksheet || []);
        if (!generatedComprehensionRef.current?.length) setGeneratedComprehension(allSets.comprehension || []);
        if (!generatedExerciseRef.current?.length)      setGeneratedExercise(allSets.exercise || []);
        persistAssessments(allSets.worksheet || generatedWorksheetRef.current, source, allSets.comprehension || generatedComprehensionRef.current, allSets.exercise || generatedExerciseRef.current);
      }
    }

    if (!source || !source.length) {
      setDownloadError('Test content is unavailable for this lesson.');
      return;
    }

    await createPdfForItems(source.map((q, i) => ({ ...q, number: q.number || (i + 1) })), 'test', previewWin);
  }, [buildAllPhaseSets, createPdfForItems, persistAssessments, prepareRephrasedTestDeck]);

  const handleDownloadCombined = useCallback(async () => {
    const ok = await ensurePinAllowed('download');
    if (!ok) return;
    const previewWin = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
    setDownloadError('');

    await prepareRephrasedTestDeck();
    let ws = generatedWorksheetRef.current;
    let ts = generatedTestRef.current;
    if ((!ws || !ws.length) || (!ts || !ts.length)) {
      const all = buildAllPhaseSets();
      if (!ws || !ws.length) {
        ws = all.worksheet;
        if (ws.length) setGeneratedWorksheet(ws);
      }
      if (!ts || !ts.length) {
        ts = all.test;
        if (ts.length) setGeneratedTest(ts);
      }
    }

    if ((ws && ws.length) || (ts && ts.length)) {
      persistAssessments(ws || generatedWorksheetRef.current, ts || generatedTestRef.current);
    }

    if ((!ws || !ws.length) && (!ts || !ts.length)) {
      setDownloadError('No worksheet or test content available.');
      return;
    }

    const doc = new jsPDF();
    const lessonTitle = (lessonData?.title || lessonKey || lessonId || 'Lesson').trim();
    let y = 14;
    doc.setFontSize(18);
    doc.text(`${lessonTitle} Facilitator Key`, 14, y);
    y += 10;
    doc.setFontSize(12);

    const renderAnswerLine = (label, num, prompt, answer) => {
      const wrapWidth = 180;
      const header = `${label} ${num}. ${prompt}`.trim();
      const headerLines = doc.splitTextToSize(header, wrapWidth);
      headerLines.forEach((line) => {
        if (y > 280) { doc.addPage(); y = 14; doc.setFontSize(12); }
        doc.text(line, 14, y);
        y += 6;
      });
      const ansLines = doc.splitTextToSize(`Answer: ${answer}`, wrapWidth);
      ansLines.forEach((line) => {
        if (y > 280) { doc.addPage(); y = 14; doc.setFontSize(12); }
        doc.text(line, 20, y);
        y += 6;
      });
      y += 2;
    };

    const extractAnswer = (q) => {
      try {
        if (!q) return 'N/A';
        if (Array.isArray(q.answers)) return q.answers.join(', ');
        if (Array.isArray(q.expected)) return q.expected.join(', ');
        if (Array.isArray(q.answer)) return q.answer.join(', ');
        const direct = q.expected || q.answer || q.solution || q.correct || q.key || q.A || q.a;
        if (typeof direct === 'string' && direct.trim()) return direct.trim();
        if (typeof direct === 'number') return String(direct);
        if (Array.isArray(q.choices)) {
          let idx = Number.isFinite(q.correctIndex) ? q.correctIndex : -1;
          if (idx < 0 && (q.expected || q.answer)) {
            const target = String(q.expected || q.answer).trim().toLowerCase();
            idx = q.choices.findIndex((c) => String(c).trim().toLowerCase() === target);
          }
          if (idx >= 0 && idx < q.choices.length) {
            const letter = String.fromCharCode(65 + idx);
            const choiceText = String(q.choices[idx]).trim();
            return `${letter}) ${choiceText}`;
          }
        }
        if (typeof q.isTrue === 'boolean') return q.isTrue ? 'True' : 'False';
        if (typeof q.trueFalse === 'boolean') return q.trueFalse ? 'True' : 'False';
        return 'N/A';
      } catch {
        return 'N/A';
      }
    };

    if (ws && ws.length) {
      doc.setFontSize(16);
      doc.text('Worksheet Answers', 14, y);
      y += 8;
      doc.setFontSize(12);
      ws.forEach((q, idx) => {
        const prompt = (q.prompt || q.question || q.Q || q.q || '').toString().trim();
        renderAnswerLine('W', q.number || idx + 1, prompt, extractAnswer(q));
      });
      y += 4;
    }

    if (ts && ts.length) {
      if (y > 250) { doc.addPage(); y = 14; }
      doc.setFontSize(16);
      doc.text('Test Answers', 14, y);
      y += 8;
      doc.setFontSize(12);
      ts.forEach((q, idx) => {
        const prompt = (q.prompt || q.question || q.Q || q.q || '').toString().trim();
        renderAnswerLine('T', q.number || idx + 1, prompt, extractAnswer(q));
      });
    }

    const fileBase = String(lessonKey || lessonId || 'lesson').replace(/\.json$/i, '');
    const fileName = `${fileBase}-key.pdf`;
    try {
      const blob = doc.output('blob');
      await shareOrPreviewPdf(blob, fileName, previewWin);
    } catch (err) {
      console.error('[SessionPageV2] Combined PDF generation failed', err);
      setDownloadError('Failed to generate facilitator key.');
    }
  }, [buildAllPhaseSets, generatedTest, generatedWorksheet, lessonData, lessonId, lessonKey, persistAssessments, prepareRephrasedTestDeck, shareOrPreviewPdf]);

  const handleRefreshWorksheetAndTest = useCallback(async () => {
    const ok = await ensurePinAllowed('refresh');
    if (!ok) return;
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.QUESTION_SET_REFRESHED,
      phase: normalizePhaseAlias(currentPhaseRef.current || currentPhase),
      suffix: `question-set-refresh:${Date.now()}`,
      payload: {
        refresh_scope: 'comprehension-exercise-worksheet-test-assessments',
      },
    });
    setGeneratedComprehension(null);
    setGeneratedExercise(null);
    setGeneratedWorksheet(null);
    setGeneratedTest(null);
    buildAllPhaseSetsCache.current = null; // force fresh random draw on next build
    assessmentIsolationRef.current = null; // re-evaluate Stage 4 classification after refresh
    const key = getAssessmentStorageKey();
    const learnerId = learnerProfile?.id || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null);
    if (key) {
      try { await clearAssessments(key, { learnerId }); } catch {}
    }
    if (snapshotServiceRef.current) {
      try { await snapshotServiceRef.current.deleteSnapshot(); } catch {}
      resumePhaseRef.current = null;
      setResumePhase(null);
    }
  }, [currentPhase, getAssessmentStorageKey, learnerProfile]);

  useEffect(() => {
    const onWs = () => { try { handleDownloadWorksheet(); } catch {} };
    const onTest = () => { try { handleDownloadTest(); } catch {} };
    const onCombined = () => { try { handleDownloadCombined(); } catch {} };
    const onRefresh = () => { try { handleRefreshWorksheetAndTest(); } catch {} };

    window.addEventListener('ms:print:worksheet', onWs);
    window.addEventListener('ms:print:test', onTest);
    window.addEventListener('ms:print:combined', onCombined);
    window.addEventListener('ms:print:refresh', onRefresh);

    return () => {
      window.removeEventListener('ms:print:worksheet', onWs);
      window.removeEventListener('ms:print:test', onTest);
      window.removeEventListener('ms:print:combined', onCombined);
      window.removeEventListener('ms:print:refresh', onRefresh);
    };
  }, [handleDownloadCombined, handleDownloadTest, handleDownloadWorksheet, handleRefreshWorksheetAndTest]);
  
  // Helper to get the current phase name for timer key (matching V1)
  const getCurrentPhaseName = useCallback(() => {
    // Map phase state to phase timer key
    // Teaching phase uses discussion timer (they're grouped together)
    if (currentPhase === 'discussion' || currentPhase === 'teaching') return 'discussion';
    if (currentPhase === 'comprehension') return 'comprehension';
    if (currentPhase === 'exercise') return 'exercise';
    if (currentPhase === 'worksheet') return 'worksheet';
    if (currentPhase === 'test') return 'test';
    return null;
  }, [currentPhase]);

  // Resolve phase ref by name
  const getPhaseRef = (phaseName) => {
    const map = {
      comprehension: comprehensionPhaseRef,
      exercise: exercisePhaseRef,
      worksheet: worksheetPhaseRef,
      test: testPhaseRef
    };
    return map[phaseName] || null;
  };

  // Enter a prepared phase automatically; preserve its play/work timer transition.
  const handleBeginPhase = async (phaseName) => {
    ensurePhaseInitialized(phaseName);

    const playEnabledForPhase = (p) => {
      if (!p) return true;
      if (p === 'comprehension') return playPortionsEnabledRef.current?.comprehension !== false;
      if (p === 'exercise') return playPortionsEnabledRef.current?.exercise !== false;
      if (p === 'worksheet') return playPortionsEnabledRef.current?.worksheet !== false;
      if (p === 'test') return playPortionsEnabledRef.current?.test !== false;
      return true;
    };
    const skipPlayPortion = ['comprehension', 'exercise', 'worksheet', 'test'].includes(phaseName)
      ? !playEnabledForPhase(phaseName)
      : false;
    
    // Discussion: unlock audio on this user gesture (required for iOS since auto-start fires
    // without a gesture), then start sentence-by-sentence playback.
    if (phaseName === 'discussion') {
      try { await audioEngineRef.current?.initialize(); } catch {}
      setDiscussionState('loading');
      discussionPhaseRef.current?.start();
      return;
    }
    
    const ref = getPhaseRef(phaseName);
    if (ref?.current?.start) {
      if (skipPlayPortion) {
        transitionToWorkTimer(phaseName);
        // Start work timer immediately when skipping play portion (unless timeline jump already started it)
        if (timerServiceRef.current && timelineJumpTimerStartedRef.current !== phaseName) {
          timerServiceRef.current.startWorkPhaseTimer(phaseName);
        }
        await ref.current.start({ skipPlayPortion: true });
      } else {
        await ref.current.start();
      }

      // Q&A phases with play timers: after Begin, tell the learner they can play.
      // Only when start() actually landed in awaiting-go (not a resume straight into
      // awaiting-answer/reviewing). Check via getState() so we don't rely on stale
      // React state (which hasn't batched yet at this point in the async function).
      // Fire-and-forget (no await): AudioEngine.stop() abandons #playHTMLAudio so
      // awaiting playAudio() can hang forever if the learner clicks Go while the
      // line is still speaking.
      if (!skipPlayPortion && ['comprehension', 'exercise', 'worksheet', 'test'].includes(phaseName)) {
        const phaseStateAfterStart = ref.current?.getState?.() ?? null;
        if (phaseStateAfterStart === 'awaiting-go') {
          const playLine = 'Now you can play until the play timer runs out.';
          fetchTTS(playLine)
            .then(audio => audioEngineRef.current?.playAudio(audio || '', [playLine])?.catch?.(() => {}))
            .catch(err => console.warn('[SessionPageV2] Failed to speak play timer line:', err));
        }
      }
    } else {
      addEvent(`⚠️ Unable to start ${phaseName} (not initialized yet)`);
    }
    
    // Clear the timeline jump timer flag after phase starts
    if (timelineJumpTimerStartedRef.current === phaseName) {
      timelineJumpTimerStartedRef.current = null;
    }
    
    if (pendingPlayTimersRef.current?.[phaseName]) {
      if (!skipPlayPortion) {
        startPhasePlayTimer(phaseName);
      }
      delete pendingPlayTimersRef.current[phaseName];
    }
  };
  
  // Get timer duration for a phase and type from phaseTimers
  const getCurrentPhaseTimerDuration = useCallback((phaseName, timerType) => {
    if (!phaseTimers || !phaseName || !timerType) return 0;
    const key = `${phaseName}_${timerType}_min`;
    return phaseTimers[key] || 0;
  }, [phaseTimers]);

  // Calculate progress within the work owned by the CURRENT timer only.
  // Timer pace must never use whole-lesson phase weights.
  const calculateTimerProgress = useCallback((phaseName) => {
    if (!phaseName) return 0;

    const clampRatio = (value) => Math.max(0, Math.min(1, Number(value) || 0));
    const snapshot = snapshotServiceRef.current?.snapshot || null;
    const phaseData = snapshot?.phaseData || {};

    const getRatioFromSnapshot = (phaseKey, totalFallback) => {
      const pd = phaseData?.[phaseKey] || {};
      const total = (
        (Number.isFinite(totalFallback) && totalFallback > 0)
          ? totalFallback
          : (Array.isArray(pd.questions) ? pd.questions.length : 0)
      );
      if (!total) return 0;

      const nextIdxRaw = Number.isFinite(pd.nextQuestionIndex)
        ? pd.nextQuestionIndex
        : (Number.isFinite(pd.questionIndex) ? pd.questionIndex : 0);
      const completed = Math.max(0, Math.min(total, nextIdxRaw));
      return clampRatio(completed / total);
    };

    if (phaseName === 'discussion') {
      // The current configurable Discussion work timer owns the Discussion + Teaching block.
      // Measure only progress inside that timer-owned block; never use lesson-wide phase weights.
      const objectiveTotal = Math.max(0, Number(discussionObjectivesInfo.total) || 0);
      const objectiveDone = Math.max(0, Math.min(objectiveTotal, Number(discussionObjectivesInfo.completed) || 0));
      const teachingStages = ['concept', 'definitions', 'lecture', 'examples'];
      const totalUnits = Math.max(1, objectiveTotal + teachingStages.length);

      if (currentPhase === 'discussion') {
        return clampRatio(objectiveDone / totalUnits) * 100;
      }
      if (currentPhase === 'teaching') {
        if (teachingStage === 'complete') return 100;
        const stageIndex = teachingStages.indexOf(teachingStage);
        const completedTeachingStages = Math.max(0, stageIndex);
        let withinStage = 0;
        if (stageIndex >= 0 && totalSentences > 0) {
          const completedSentences = Math.max(0, Math.min(
            totalSentences,
            sentenceIndex + (isInSentenceMode ? 0 : 1),
          ));
          withinStage = clampRatio(completedSentences / totalSentences);
        }
        const completedUnits = objectiveTotal + completedTeachingStages + withinStage;
        return clampRatio(completedUnits / totalUnits) * 100;
      }
      return objectiveTotal > 0 ? clampRatio(objectiveDone / totalUnits) * 100 : 0;
    }

    if (phaseName === 'comprehension') {
      return getRatioFromSnapshot('comprehension', comprehensionTotalQuestions) * 100;
    }
    if (phaseName === 'exercise') {
      return getRatioFromSnapshot('exercise', exerciseTotalQuestions) * 100;
    }
    if (phaseName === 'worksheet') {
      return getRatioFromSnapshot('worksheet', worksheetTotalQuestions) * 100;
    }
    if (phaseName === 'test') {
      return getRatioFromSnapshot('test', testTotalQuestions) * 100;
    }
    return 0;
  }, [
    currentPhase,
    discussionObjectivesInfo.completed,
    discussionObjectivesInfo.total,
    teachingStage,
    sentenceIndex,
    totalSentences,
    isInSentenceMode,
    comprehensionTotalQuestions,
    exerciseTotalQuestions,
    worksheetTotalQuestions,
    testTotalQuestions,
  ]);
  // Handle timer time-up callback
  const handlePhaseTimerTimeUp = useCallback(() => {    
    const phaseName = getCurrentPhaseName();
    if (!phaseName) return;
    
    const mode = currentTimerMode[phaseName];
    if (mode === 'play') {
      // Play time expired - show PlayTimeExpiredOverlay
      addEvent(`â±ï¸ Play time expired for ${phaseName}`);
      setPlayExpiredPhase(phaseName);
      setShowPlayTimeExpired(true);
      setShowGames(false);
      setShowFullscreenPlayTimer(false);
      setShowPlayWithSonomaMenu(false);
    } else if (mode === 'work' && sonomaWorkRewardRef.current?.settings?.style !== 'countup') {
      // Only countdown lessons treat elapsed work time as a limit.
      addEvent(`â±ï¸ Work time exceeded for ${phaseName}`);
    }
  }, [getCurrentPhaseName, currentTimerMode]);
  
  // Close games overlay whenever we leave play time for the current phase
  useEffect(() => {
    if (!showGames) return;
    const phaseName = getCurrentPhaseName();
    const timerMode = phaseName ? currentTimerMode[phaseName] : null;
    if (timerMode !== 'play') {
      setShowGames(false);
    }
  }, [showGames, getCurrentPhaseName, currentTimerMode]);

  // Close fullscreen play timer whenever we leave play time (or overlays take over)
  useEffect(() => {
    if (!showFullscreenPlayTimer) return;
    if (showPlayTimeExpired) {
      setShowFullscreenPlayTimer(false);
      return;
    }
    const phaseName = getCurrentPhaseName();
    const timerMode = phaseName ? currentTimerMode[phaseName] : null;
    if (timerMode !== 'play') {
      setShowFullscreenPlayTimer(false);
    }
  }, [showFullscreenPlayTimer, showPlayTimeExpired, getCurrentPhaseName, currentTimerMode]);

  // If an opening action starts, collapse the Play-with-Sonoma menu
  useEffect(() => {
    if (openingActionActive) {
      setShowPlayWithSonomaMenu(false);
    }
  }, [openingActionActive]);

  // If games opens, close fullscreen timer to avoid overlay stacking
  useEffect(() => {
    if (showGames && showFullscreenPlayTimer) {
      setShowFullscreenPlayTimer(false);
    }
  }, [showGames, showFullscreenPlayTimer]);

  // Handle timer click (for facilitator controls)
  const handleTimerClick = useCallback(async () => {
    let allowed = false;
    try {
      allowed = await ensurePinAllowed('timer');
    } catch (e) {
      console.warn('[SessionPageV2] Timer PIN gate error:', e);
    }
    if (!allowed) return;

    console.log('[SessionPageV2] Timer clicked - showing timer control overlay');
    setShowTimerControl(true);
  }, []);
  
  // Handle timer pause toggle (no PIN check here — overlay open already required PIN)
  const handleTimerPauseToggle = useCallback(() => {
    setTimerPaused(prev => {
      const nextPaused = !prev;
      
      // Control the authoritative timer in TimerService
      const timerSvc = timerServiceRef.current;
      if (timerSvc) {
        if (nextPaused) {
          timerSvc.pause();
        } else {
          timerSvc.resume();
        }
      }
      
      return nextPaused;
    });
  }, []);

  const persistTimerStateNow = useCallback((trigger) => {
    try {
      const svc = snapshotServiceRef.current;
      const timerSvc = timerServiceRef.current;
      if (!svc || !timerSvc) return;
      svc.saveProgress(trigger || 'timer-overlay', {
        timerState: timerSvc.getState()
      });
    } catch (err) {
      console.warn('[SessionPageV2] Timer snapshot persist failed:', err);
    }
  }, []);

  // Persist timer state during active sessions so refresh resumes near-current elapsed time.
  // Throttled to avoid spamming Supabase.
  useEffect(() => {
    const eventBus = eventBusRef.current;
    if (!eventBus || !lessonKey) return;

    const minIntervalMs = 3_000;
    const maybePersist = (trigger) => {
      const now = Date.now();
      if (now - lastTimerPersistAtRef.current < minIntervalMs) return;
      lastTimerPersistAtRef.current = now;
      persistTimerStateNow(trigger);
    };

    const unsubPlayStart = eventBus.on('playTimerStart', () => persistTimerStateNow('timer-start-play'));
    const unsubWorkStart = eventBus.on('workPhaseTimerStart', () => persistTimerStateNow('timer-start-work'));
    const unsubPlayExpired = eventBus.on('playTimerExpired', () => persistTimerStateNow('timer-expired-play'));

    const unsubPlayTick = eventBus.on('playTimerTick', () => maybePersist('timer-tick-play'));
    const unsubWorkTick = eventBus.on('workPhaseTimerTick', () => maybePersist('timer-tick-work'));

    const onVisibilityChange = () => {
      try {
        if (document.hidden) {
          // Try to flush the most recent timer state when the tab is backgrounded.
          persistTimerStateNow('visibility-hidden');
        } else {
          // iOS/Safari can suspend intervals while hidden; force a catch-up tick on return.
          try {
            timerServiceRef.current?.resync?.('visibility-visible');
          } catch {}
        }
      } catch {}
    };

    const onFocus = () => {
      try {
        timerServiceRef.current?.resync?.('focus');
      } catch {}
    };

    const onPageShow = () => {
      try {
        timerServiceRef.current?.resync?.('pageshow');
      } catch {}
    };

    const onBeforeUnload = () => {
      try {
        persistTimerStateNow('beforeunload');
      } catch {}
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);

    return () => {
      try { unsubPlayStart?.(); } catch {}
      try { unsubWorkStart?.(); } catch {}
      try { unsubPlayExpired?.(); } catch {}
      try { unsubPlayTick?.(); } catch {}
      try { unsubWorkTick?.(); } catch {}
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [lessonKey, persistTimerStateNow]);

  const handleApplyGoldenKeyForLesson = useCallback(async () => {
    if (goldenKeysEnabledRef.current === false || hasGoldenKeyRef.current) return;
    const learnerId = sessionLearnerIdRef.current || learnerProfileRef.current?.id || null;
    const appliedKey = goldenKeyLessonKeyRef.current || goldenKeyLessonKey || null;
    if (!learnerId || learnerId === 'demo' || !appliedKey) return;

    try {
      const applied = await applyGoldenKeyToLesson({ learnerId, lessonKey: appliedKey });
      if (applied?.ok !== true) return;

      const currentLearner = learnerProfileRef.current || learnerProfile || {};
      const nextLearner = {
        ...currentLearner,
        ...(Number.isFinite(Number(applied.goldenKeys)) ? { golden_keys: Number(applied.goldenKeys) } : {}),
        active_golden_keys: applied.activeGoldenKeys || { ...(currentLearner.active_golden_keys || {}), [appliedKey]: true },
      };
      learnerProfileRef.current = nextLearner;
      setLearnerProfile(nextLearner);
      setHasGoldenKey(true);
      setIsGoldenKeySuspended(false);

      const timers = loadPhaseTimersForLearner(nextLearner);
      const bonusMinutes = Math.max(0, Number(applied.goldenKeyBonusMin ?? timers.golden_key_bonus_min ?? 0));
      setGoldenKeyBonus(bonusMinutes);
      setTimerRefreshKey(k => k + 1);
      if (timerServiceRef.current) {
        const bonusSec = goldenKeysEnabledRef.current ? bonusMinutes * 60 : 0;
        const m2s = (m) => Math.max(0, Number(m || 0)) * 60;
        timerServiceRef.current.setPlayTimerLimits({
          comprehension: m2s(timers.comprehension_play_min) + bonusSec,
          exercise: m2s(timers.exercise_play_min) + bonusSec,
          worksheet: m2s(timers.worksheet_play_min) + bonusSec,
          test: m2s(timers.test_play_min) + bonusSec,
        });
      }
      persistGoldenKeyFeatureState('golden-key-applied', { applied: true, suspended: false, bonusMinutes });
    } catch (err) {
      console.warn('[SessionPageV2] Failed to apply golden key:', err);
    }
  }, [goldenKeyLessonKey, learnerProfile, persistGoldenKeyFeatureState]);

  const handleSuspendGoldenKey = useCallback(() => {
    if (goldenKeysEnabledRef.current === false || !hasGoldenKeyRef.current) return;
    setIsGoldenKeySuspended(true);
    setGoldenKeyBonus(0);
    setTimerRefreshKey(k => k + 1);
    const pt = phaseTimersRef.current;
    if (timerServiceRef.current && pt) {
      const m2s = (m) => Math.max(0, Number(m || 0)) * 60;
      timerServiceRef.current.setPlayTimerLimits({
        comprehension: m2s(pt.comprehension_play_min),
        exercise: m2s(pt.exercise_play_min),
        worksheet: m2s(pt.worksheet_play_min),
        test: m2s(pt.test_play_min),
      });
    }
    persistGoldenKeyFeatureState('golden-key-suspended', { applied: true, suspended: true, bonusMinutes: 0 });
  }, [persistGoldenKeyFeatureState]);

  const handleUnsuspendGoldenKey = useCallback(() => {
    if (goldenKeysEnabledRef.current === false || !hasGoldenKeyRef.current) return;
    const pt = phaseTimersRef.current || phaseTimers;
    const bonusMinutes = Math.max(0, Number(pt?.golden_key_bonus_min || 0));
    setIsGoldenKeySuspended(false);
    setGoldenKeyBonus(bonusMinutes);
    setTimerRefreshKey(k => k + 1);
    if (timerServiceRef.current && pt) {
      const bonusSec = bonusMinutes * 60;
      const m2s = (m) => Math.max(0, Number(m || 0)) * 60;
      timerServiceRef.current.setPlayTimerLimits({
        comprehension: m2s(pt.comprehension_play_min) + bonusSec,
        exercise: m2s(pt.exercise_play_min) + bonusSec,
        worksheet: m2s(pt.worksheet_play_min) + bonusSec,
        test: m2s(pt.test_play_min) + bonusSec,
      });
    }
    persistGoldenKeyFeatureState('golden-key-unsuspended', { applied: true, suspended: false, bonusMinutes });
  }, [phaseTimers, persistGoldenKeyFeatureState]);
    // Start play timer for a phase (called when phase begins)
  const startPhasePlayTimer = useCallback((phaseName) => {
    if (!phaseName) return;
    setCurrentTimerMode(prev => ({
      ...prev,
      [phaseName]: 'play'
    }));
    setTimerRefreshKey(prev => prev + 1);
    addEvent(`ðŸŽ‰ Play timer started for ${phaseName}`);
  }, []);
  
  // Transition from play to work timer (called when "Go" is clicked)
  const transitionToWorkTimer = useCallback((phaseName) => {
    if (!phaseName) return;
    
    // Clear the play timer storage so work timer starts fresh
    try {
      const playTimerKeys = [
        lessonKey ? `session_timer_state:${lessonKey}:${phaseName}:play` : null,
        `session_timer_state:${phaseName}:play`,
      ].filter(Boolean);
      playTimerKeys.forEach((k) => {
        try { sessionStorage.removeItem(k); } catch {}
      });
    } catch {}
    
    setCurrentTimerMode(prev => ({
      ...prev,
      [phaseName]: 'work'
    }));
    setTimerRefreshKey(prev => prev + 1);
    addEvent(`âœï¸ Work timer started for ${phaseName}`);
  }, [lessonKey]);
  
  // Handle PlayTimeExpiredOverlay countdown completion (auto-advance to work mode) - V1 parity
  const handlePlayExpiredComplete = useCallback(async () => {
    setShowPlayTimeExpired(false);
    const phaseToStart = playExpiredPhase;
    setPlayExpiredPhase(null);
    
    if (phaseToStart) {
      transitionToWorkTimer(phaseToStart);
      
      try {
        if (phaseToStart === 'discussion') {
          // Discussion starts teaching immediately (no play time)
          startSessionRef.current?.({ ignoreResume: true });
        } else {
          // If Begin was never clicked the phase is still 'idle' — start() was never
          // called so go() has nothing to work with. Instead initialize the phase in
          // work-only mode (same path as handleBeginPhase skipPlayPortion).
          const phaseStateRef = {
            comprehension: comprehensionStateRef,
            exercise: exerciseStateRef,
            worksheet: worksheetStateRef,
            test: testStateRef,
          }[phaseToStart];
          const phaseRef = {
            comprehension: comprehensionPhaseRef,
            exercise: exercisePhaseRef,
            worksheet: worksheetPhaseRef,
            test: testPhaseRef,
          }[phaseToStart];

          if (!phaseStateRef || phaseStateRef.current === 'idle') {
            // Begin gate — phase not yet started; launch work timer and begin in work mode
            timerServiceRef.current?.startWorkPhaseTimer(phaseToStart);
            await phaseRef?.current?.start?.({ skipPlayPortion: true });
          } else {
            // Phase was already in play mode — just call go()
            phaseRef?.current?.go();
          }
        }
      } catch (e) {
        console.error('[SessionPageV2] Failed to transition to work phase:', e);
      }
    }
  }, [playExpiredPhase, transitionToWorkTimer]);
  
  // Handle manual "Start Now" from PlayTimeExpiredOverlay - V1 parity
  const handlePlayExpiredStartNow = useCallback(async () => {
    setShowPlayTimeExpired(false);
    const phaseToStart = playExpiredPhase;
    setPlayExpiredPhase(null);
    
    if (phaseToStart) {
      transitionToWorkTimer(phaseToStart);
      
      try {
        if (phaseToStart === 'discussion' || currentPhase === 'discussion' || currentPhase === 'teaching') {
          startSessionRef.current?.({ ignoreResume: true });
        } else {
          const phaseStateRef = {
            comprehension: comprehensionStateRef,
            exercise: exerciseStateRef,
            worksheet: worksheetStateRef,
            test: testStateRef,
          }[phaseToStart];
          const phaseRef = {
            comprehension: comprehensionPhaseRef,
            exercise: exercisePhaseRef,
            worksheet: worksheetPhaseRef,
            test: testPhaseRef,
          }[phaseToStart];

          if (!phaseStateRef || phaseStateRef.current === 'idle') {
            timerServiceRef.current?.startWorkPhaseTimer(phaseToStart);
            await phaseRef?.current?.start?.({ skipPlayPortion: true });
          } else {
            phaseRef?.current?.go();
          }
        }
      } catch (e) {
        console.warn('[SessionPageV2] Start now failed:', e);
      }
    }
  }, [playExpiredPhase, currentPhase, transitionToWorkTimer]);
  
  // Handle WorkExpiredSkipPlay overlay countdown completion — deferred orchestrator call
  // when play-dependent-on-work is on and the work timer expired before phase completion.
  const handleWorkExpiredSkipPlayComplete = useCallback(() => {
    setShowWorkExpiredSkipPlay(false);
    const nextPhase = workExpiredNextPhaseRef.current;
    workExpiredNextPhaseRef.current = null;
    setWorkExpiredNextPhase(null);
    
    // Override play for the next phase so it starts directly in work mode
    if (nextPhase) {
      const updated = { ...playPortionsEnabledRef.current, [nextPhase]: false };
      setPlayPortionsEnabled(updated);
      playPortionsEnabledRef.current = updated;
    }
    
    // Fire the deferred orchestrator call — this triggers phaseChange for the next phase,
    // which will see the updated playPortionsEnabledRef and skip the play timer.
    const pending = pendingPhaseCompletionRef.current;
    pendingPhaseCompletionRef.current = null;
    workExpiredAutoStartRef.current = true;
    pending?.();
  }, []);
  
  // Handle timeline phase jump - allows user to click timeline to skip to a phase
  const handleTimelineJump = useCallback(async (targetPhase) => {
    console.log('[SessionPageV2] handleTimelineJump called with:', targetPhase);
    console.log('[SessionPageV2] timelineJumpInProgressRef:', timelineJumpInProgressRef);
    console.log('[SessionPageV2] timelineJumpInProgressRef.current:', timelineJumpInProgressRef.current);

    if (askExitSpeechLockRef.current) {
      console.warn('[SessionPageV2] Timeline jump blocked while Ask exit reminder is speaking');
      return;
    }
    
    // Debounce: Block rapid successive clicks
    if (timelineJumpInProgressRef.current) {
      console.warn('[SessionPageV2] Timeline jump BLOCKED - jump already in progress for:', targetPhase);
      return;
    }
    
    // Set jump in progress flag IMMEDIATELY (before any async operations)
    timelineJumpInProgressRef.current = true;
    console.log('[SessionPageV2] Flag NOW set to true, value:', timelineJumpInProgressRef.current, 'for:', targetPhase);
    
    // Only allow jumping to valid phases
    const validPhases = ['discussion', 'comprehension', 'exercise', 'worksheet', 'test'];
    if (!validPhases.includes(targetPhase)) {
      console.warn('[SessionPageV2] Invalid timeline jump target:', targetPhase);
      timelineJumpInProgressRef.current = false; // Reset flag on early return
      return;
    }
    
    // Guard: Need orchestrator
    if (!orchestratorRef.current) {
      console.warn('[SessionPageV2] Timeline jump blocked - no orchestrator');
      timelineJumpInProgressRef.current = false; // Reset flag on early return
      return;
    }
    
    // Guard: Need audio engine
    if (!audioEngineRef.current) {
      console.warn('[SessionPageV2] Timeline jump blocked - no audio engine');
      timelineJumpInProgressRef.current = false; // Reset flag on early return
      return;
    }

    // PIN gate: timeline jumps are facilitator-only
    let allowed = false;
    try {
      allowed = await ensurePinAllowed('timeline');
    } catch (e) {
      console.warn('[SessionPageV2] Timeline PIN gate error:', e);
    }
    if (!allowed) {
      timelineJumpInProgressRef.current = false;
      return;
    }
    
    console.log('[SessionPageV2] Timeline jump proceeding to:', targetPhase);
    masteryEvidencePhaseRunsRef.current[targetPhase] = (masteryEvidencePhaseRunsRef.current[targetPhase] || 1) + 1;
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.TIMELINE_JUMP,
      phase: normalizePhaseAlias(currentPhaseRef.current || currentPhase),
      suffix: `timeline-jump:${targetPhase}:${Date.now()}`,
      payload: {
        from_phase: normalizePhaseAlias(currentPhaseRef.current || currentPhase),
        target_phase: targetPhase,
      },
    });
    
    // Stop any playing audio first
    stopAudioSafe({ force: true });
    
    // Reset opening actions state to prevent zombie UI
    setOpeningActionActive(false);
    setOpeningActionType(null);
    setOpeningActionState({});
    setOpeningActionInput('');
    setOpeningActionError('');
    setOpeningActionBusy(false);
    setShowPlayWithSonomaMenu(false);
    setShowGames(false);
    setShowFullscreenPlayTimer(false);

    // Timeline jumps should enter the destination phase fresh (Opening Actions -> Go)
    // even if snapshot phaseData exists. Mark the target so phase init ignores resumeState.
    timelineJumpForceFreshPhaseRef.current = targetPhase;
    
    // Destroy any existing phase controllers to avoid conflicts
    if (discussionPhaseRef.current) {
      try { discussionPhaseRef.current.destroy(); } catch {}
      discussionPhaseRef.current = null;
    }
    if (comprehensionPhaseRef.current) {
      try { comprehensionPhaseRef.current.destroy(); } catch {}
      comprehensionPhaseRef.current = null;
    }
    if (exercisePhaseRef.current) {
      try { exercisePhaseRef.current.destroy(); } catch {}
      exercisePhaseRef.current = null;
    }
    if (worksheetPhaseRef.current) {
      try { worksheetPhaseRef.current.destroy(); } catch {}
      worksheetPhaseRef.current = null;
    }
    if (testPhaseRef.current) {
      try { testPhaseRef.current.destroy(); } catch {}
      testPhaseRef.current = null;
    }
    if (closingPhaseRef.current) {
      try { closingPhaseRef.current.destroy(); } catch {}
      closingPhaseRef.current = null;
    }
    
    // Reset phase-specific states
    setDiscussionState('idle');
    setComprehensionState('idle');
    setExerciseState('idle');
    setWorksheetState('idle');
    setTestState('idle');
    
    // Hide PlayTimeExpiredOverlay if showing
    setShowPlayTimeExpired(false);
    setPlayExpiredPhase(null);
    
    // Clear timer storage for the target phase (fresh start)
    try {
      // Clear play timer storage
      if (lessonKey) {
        sessionStorage.removeItem(`session_timer_state:${lessonKey}:${targetPhase}:play`);
      }
      // Clear work timer storage
      if (lessonKey) {
        sessionStorage.removeItem(`session_timer_state:${lessonKey}:${targetPhase}:work`);
      }
      // Clear warning timer storage (30-second countdown)
      if (lessonKey) {
        sessionStorage.removeItem(`play_expired_warning:${lessonKey}:${targetPhase}`);
      }
    } catch {}
    
    // Use orchestrator's skipToPhase method - this will emit phaseChange
    // which triggers startComprehensionPhase/startExercisePhase/etc.
    orchestratorRef.current.skipToPhase(targetPhase);
    
    // Reset timer for the new phase and START IT IMMEDIATELY (timeline jumps start timers right away)
    // First, stop any existing timers for this phase to ensure clean restart
    if (timerServiceRef.current) {
      timerServiceRef.current.stopPlayTimer(targetPhase);
      timerServiceRef.current.stopWorkPhaseTimer(targetPhase);
    }
    
    // Discussion has no play timer - goes directly to work mode
    // All other phases start in play mode
    const timerMode = targetPhase === 'discussion' ? 'work' : 'play';
    setCurrentTimerMode(prev => ({
      ...prev,
      [targetPhase]: timerMode
    }));
    setTimerRefreshKey(k => k + 1);
    
    // Start the appropriate timer immediately (don't wait for Begin button)
    if (timerServiceRef.current) {
      if (targetPhase === 'discussion') {
        // Discussion starts work timer when greeting plays, but for timeline jump start it now
        timerServiceRef.current.startWorkPhaseTimer(targetPhase);
        timelineJumpTimerStartedRef.current = targetPhase; // Mark that we started the timer
      } else {
        // Other phases start play timer immediately
        timerServiceRef.current.startPlayTimer(targetPhase);
        timelineJumpTimerStartedRef.current = targetPhase; // Mark that we started the timer
      }
    }
    
    // Clear jump in progress flag after a short delay to allow phase to initialize
    setTimeout(() => {
      timelineJumpInProgressRef.current = false;
    }, 500);
  }, [currentPhase, lessonKey, stopAudioSafe]);

  const persistSonomaResponseTurn = useCallback((turn, phaseOverride = null) => {
    const service = snapshotServiceRef.current;
    const phase = phaseOverride || turn?.phase || currentPhaseRef.current;
    if (!service || !phase || phase === 'idle' || phase === 'complete') return;
    void service.saveProgress('sonoma-response-pacing', {
      phaseOverride: phase,
      responsePacing: turn || null,
    }).catch(() => {});
  }, []);

  const commitSonomaResponseTurn = useCallback((turn, { persist = true, phaseOverride = null } = {}) => {
    sonomaResponseTurnRef.current = turn || null;
    setSonomaResponseTurn(turn || null);
    if (persist) persistSonomaResponseTurn(turn || null, phaseOverride);
  }, [persistSonomaResponseTurn]);

  const commitSonomaWorkReward = useCallback((reward) => {
    if (!reward || executionFencedRef.current) return;
    sonomaWorkRewardRef.current = reward;
    setSonomaWorkReward(reward);
    const phase = currentPhaseRef.current;
    if (snapshotServiceRef.current && phase && phase !== 'complete' && phase !== 'idle') {
      void snapshotServiceRef.current.saveProgress('sonoma-work-reward', {
        phaseOverride: phase, workTimerReward: reward,
      }).catch(() => {});
    }
  }, []);

  const getSonomaPacingContext = useCallback(() => ({
    learnerId: sessionLearnerIdRef.current || learnerProfileRef.current?.id || null,
    executionSessionId: trackedExecutionSessionIdRef.current || null,
    browserSessionId: browserSessionId || null,
    lessonKey: goldenKeyLessonKeyRef.current || goldenKeyLessonKey || lessonKey || null,
    lessonTitle: lessonData?.title || lessonId || 'this Ms. Sonoma lesson',
    learnerName: learnerProfileRef.current?.name || (typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null) || 'Learner',
  }), [browserSessionId, goldenKeyLessonKey, lessonData?.title, lessonId, lessonKey]);

  const sendSonomaPacingEvent = useCallback((eventType, turn, elapsedSeconds, extra = {}) => {
    if (!turn?.id) return;
    const context = getSonomaPacingContext();
    if (!context.learnerId || !context.executionSessionId || !context.browserSessionId) return;
    const suffix = extra.eventSuffix || eventType;
    void recordSonomaPacingEvent({
      ...context,
      turnId: turn.id,
      phase: turn.phase,
      turnKind: turn.turnKind,
      questionIndex: turn.questionIndex,
      eventType,
      eventKey: `sonoma:${context.executionSessionId}:${turn.id}:${suffix}`,
      elapsedSeconds,
      reminderStage: extra.reminderStage ?? turn.reminderStage ?? 0,
      metadata: extra.metadata || {},
    });
  }, [getSonomaPacingContext]);

  const startSonomaResponseTurn = useCallback((data = {}) => {
    const phase = normalizePhaseAlias(data.phase || currentPhaseRef.current);
    if (!['discussion', 'comprehension', 'exercise', 'worksheet', 'test'].includes(phase)) return null;
    if (executionFencedRef.current || executionEndedReason) return null;

    const candidate = { ...data, phase };
    const existing = sonomaResponseTurnRef.current;
    if (existing && isSameSonomaTurnScope(existing, candidate)) {
      const resumed = existing.pauseStartedAt ? resumeSonomaResponseTurn(existing, Date.now()) : existing;
      if (resumed !== existing) commitSonomaResponseTurn(resumed);
      return resumed;
    }
    if (existing) persistSonomaResponseTurn(null, existing.phase);

    const nowMs = Date.now();
    const turn = createSonomaResponseTurn({
      phase,
      questionIndex: data.questionIndex,
      itemId: data.itemId || data.question?.id || null,
      turnKind: data.turnKind || (phase === 'discussion' ? 'discussion' : 'question'),
      turnId: newSonomaTurnId(nowMs),
      nowMs,
    });
    commitSonomaResponseTurn(turn);
    sendSonomaPacingEvent('response_turn_started', turn, 0, {
      eventSuffix: 'started',
      metadata: { itemId: turn.itemId || null },
    });
    return turn;
  }, [commitSonomaResponseTurn, executionEndedReason, persistSonomaResponseTurn, sendSonomaPacingEvent]);

  const finishSonomaResponseTurn = useCallback((data = {}) => {
    const turn = sonomaResponseTurnRef.current;
    if (!turn) return null;
    const phase = normalizePhaseAlias(data.phase || turn.phase);
    if (phase && phase !== turn.phase) return null;
    const elapsedSeconds = sonomaResponseElapsedSeconds(turn, Date.now());
    const reminderAudio = sonomaReminderAudioActiveRef.current;
    if (reminderAudio?.turnId === turn.id) {
      sonomaReminderAudioActiveRef.current = null;
      try { audioEngineRef.current?.stop?.(); } catch {}
    }
    if ((data.reason || 'response') === 'response') {
      sonomaResponseClock.reset();
      sendSonomaPacingEvent('response_received', turn, elapsedSeconds, {
        eventSuffix: 'response',
        metadata: { reason: 'response', reminderStageReached: turn.reminderStage || 0 },
      });
    }
    commitSonomaResponseTurn(null, { phaseOverride: turn.phase });
    return { turn, elapsedSeconds };
  }, [commitSonomaResponseTurn, sendSonomaPacingEvent, sonomaResponseClock.reset]);

  const clearSonomaResponseTurn = useCallback((phase = null) => {
    const turn = sonomaResponseTurnRef.current;
    if (!turn) return;
    if (phase && normalizePhaseAlias(phase) !== turn.phase) return;
    const reminderAudio = sonomaReminderAudioActiveRef.current;
    if (reminderAudio?.turnId === turn.id) {
      sonomaReminderAudioActiveRef.current = null;
      try { audioEngineRef.current?.stop?.(); } catch {}
    }
    commitSonomaResponseTurn(null, { phaseOverride: turn.phase });
  }, [commitSonomaResponseTurn]);

  const noteSonomaLearnerActivity = useCallback(() => {
    const turn = sonomaResponseTurnRef.current;
    if (!turn) return;
    sonomaResponseTurnRef.current = markSonomaLearnerActivity(turn, Date.now());
  }, []);

  const beginSonomaHelpHold = useCallback(() => {
    if (sonomaPacingHelpHoldRef.current) return;
    sonomaPacingHelpHoldRef.current = true;
    setSonomaHelpHoldActive(true);

    const current = sonomaResponseTurnRef.current;
    if (!current) return;

    const reminderAudio = sonomaReminderAudioActiveRef.current;
    if (reminderAudio?.turnId === current.id) {
      sonomaReminderAudioActiveRef.current = null;
      try { audioEngineRef.current?.stop?.(); } catch {}
    }

    const nowMs = Date.now();
    const active = markSonomaLearnerActivity(current, nowMs);
    const paused = pauseSonomaResponseTurn(active, nowMs);
    commitSonomaResponseTurn(paused);
  }, [commitSonomaResponseTurn]);

  const endSonomaHelpHold = useCallback(() => {
    if (!sonomaPacingHelpHoldRef.current) return;
    sonomaPacingHelpHoldRef.current = false;
    setSonomaHelpHoldActive(false);

    const current = sonomaResponseTurnRef.current;
    if (!current) return;

    const active = markSonomaLearnerActivity(current, Date.now());
    commitSonomaResponseTurn(active);
  }, [commitSonomaResponseTurn]);

  const speakSonomaAttentionLine = useCallback((text, turnId, stage) => {
    const spoken = String(text || '').trim();
    if (!spoken || !turnId || sonomaPacingBlockedRef.current || sonomaPacingHelpHoldRef.current || isMicrophoneCapturing()) return;
    void (async () => {
      try {
        const audio = await fetchTTS(spoken);
        const live = sonomaResponseTurnRef.current;
        if (!live || live.id !== turnId || (stage > 100 ? live.deadlineWarningStage !== stage - 100 : (live.reminderStage < stage || (stage > 0 && live.deadlineWarningStage > 0))) || sonomaPacingBlockedRef.current || sonomaPacingHelpHoldRef.current || isMicrophoneCapturing()) return;
        sonomaReminderAudioActiveRef.current = { turnId, stage };
        audioEngineRef.current?.playAudio(audio || '', [spoken]).catch(() => {
          if (sonomaReminderAudioActiveRef.current?.turnId === turnId) sonomaReminderAudioActiveRef.current = null;
        });
      } catch {}
    })();
  }, []);

  const deliverSonomaReminder = useCallback((stage) => {
    const current = sonomaResponseTurnRef.current;
    if (!current || stage < 1 || stage > 4 || stage <= Number(current.reminderStage || 0)) return;
    if (sonomaPacingBlockedRef.current || sonomaPacingHelpHoldRef.current || isMicrophoneCapturing() || isSonomaActivitySnoozed(current, Date.now())) return;
    const dependencyActive = playDependentOnWorkRef.current && playTimersEnabledRef.current && current.phase !== 'test';
    const text = dependencyActive ? sonomaPlayDependentReminder(stage, current.phase, current.turnKind) : sonomaReminderForStage(stage, current.phase, current.turnKind);
    if (!text) return;
    const nowMs = Date.now();
    const elapsedSeconds = sonomaResponseElapsedSeconds(current, nowMs);
    const next = {
      ...current,
      reminderStage: stage,
      lastReminderAt: new Date(nowMs).toISOString(),
    };
    commitSonomaResponseTurn(next);
    sendSonomaPacingEvent('response_reminder', next, elapsedSeconds, {
      eventSuffix: `reminder:${stage}`,
      reminderStage: stage,
      metadata: { reminderText: text },
    });
    appendTranscriptLine({ text, role: 'assistant', phase: current.phase, kind: 'attention_reminder' }, { immediate: true });
    speakSonomaAttentionLine(text, next.id, stage);
  }, [appendTranscriptLine, commitSonomaResponseTurn, sendSonomaPacingEvent, speakSonomaAttentionLine]);

  const deliverSonomaFacilitatorEscalation = useCallback(() => {
    const current = sonomaResponseTurnRef.current;
    if (!current || current.notificationDelivered || current.playBreakForfeited || sonomaNotificationInFlightRef.current || sonomaPacingHelpHoldRef.current) return;
    const nowMs = Date.now();
    if (nowMs - sonomaNotificationLastAttemptRef.current < 15000) return;
    const reminderAt = Date.parse(String(current.lastReminderAt || ''));
    if (Number(current.reminderStage || 0) < 4 || !Number.isFinite(reminderAt) || nowMs - reminderAt < 60000) return;

    const dependencyActive = playDependentOnWorkRef.current && playTimersEnabledRef.current && current.phase !== 'test';
    if (dependencyActive && sonomaWorkRewardRef.current?.settings?.style === 'countup') {
      const elapsedSeconds = sonomaResponseElapsedSeconds(current, nowMs);
      let reward = recordWorkTimerStall(sonomaWorkRewardRef.current, current, elapsedSeconds);
      reward = forfeitNextPlayBreak(reward, current.phase);
      if (reward !== sonomaWorkRewardRef.current) commitSonomaWorkReward(reward);
      const delivered = { ...current, reminderStage: 5, escalated: true, playBreakForfeited: true };
      commitSonomaResponseTurn(delivered);
      appendTranscriptLine({ text: SONOMA_PLAY_BREAK_LOST_MESSAGE, role: 'assistant', phase: current.phase, kind: 'attention_reminder' }, { immediate: true });
      sendSonomaPacingEvent('play_break_forfeited', delivered, elapsedSeconds, { eventSuffix: 'play-break-forfeited', metadata: { reminderText: SONOMA_PLAY_BREAK_LOST_MESSAGE } });
      speakSonomaAttentionLine(SONOMA_PLAY_BREAK_LOST_MESSAGE, delivered.id, 5);
      return;
    }
    // Dependent countdown mode handles its own final ten minutes rather than notifying a facilitator.
    if (dependencyActive && sonomaWorkRewardRef.current?.settings?.style !== 'countup') return;
    const context = getSonomaPacingContext();
    if (!context.learnerId || !context.executionSessionId || !context.browserSessionId || executionFencedRef.current) return;
    const elapsedSeconds = sonomaResponseElapsedSeconds(current, nowMs);
    const staged = Number(current.reminderStage || 0) >= 5
      ? current
      : { ...current, reminderStage: 5, escalated: true };
    if (staged !== current) commitSonomaResponseTurn(staged);
    if (sonomaWorkRewardRef.current?.settings?.style === 'countup') {
      const nextReward = recordWorkTimerStall(sonomaWorkRewardRef.current, staged, elapsedSeconds);
      if (nextReward !== sonomaWorkRewardRef.current) commitSonomaWorkReward(nextReward);
    }

    if (sonomaPacingHelpHoldRef.current) return;
    sonomaNotificationInFlightRef.current = true;
    sonomaNotificationLastAttemptRef.current = nowMs;
    void createSonomaAttentionNotification({
      ...context,
      turnId: staged.id,
      phase: staged.phase,
      turnKind: staged.turnKind,
      questionIndex: staged.questionIndex,
      elapsedSeconds,
    }).then((result) => {
      const live = sonomaResponseTurnRef.current;
      if (!result?.ok || !live || live.id !== staged.id) return;
      const deliveredAt = new Date().toISOString();
      const delivered = {
        ...live,
        reminderStage: 5,
        escalated: true,
        notificationDelivered: true,
        notificationDeliveredAt: deliveredAt,
      };
      commitSonomaResponseTurn(delivered);
      sendSonomaPacingEvent('facilitator_escalated', delivered, sonomaResponseElapsedSeconds(delivered, Date.now()), {
        eventSuffix: 'facilitator-escalated',
        reminderStage: 5,
        metadata: { duplicateNotification: result?.duplicate === true },
      });
      const confirmation = "I've let your facilitator know. We can still continue when you're ready.";
      appendTranscriptLine({ text: confirmation, role: 'assistant', phase: delivered.phase, kind: 'attention_reminder' }, { immediate: true });
      speakSonomaAttentionLine(confirmation, delivered.id, 5);
    }).finally(() => {
      sonomaNotificationInFlightRef.current = false;
    });
  }, [appendTranscriptLine, commitSonomaResponseTurn, commitSonomaWorkReward, getSonomaPacingContext, sendSonomaPacingEvent, speakSonomaAttentionLine]);

  const sonomaPacingBlocked = Boolean(
    sonomaHelpHoldActive
    || engineState === 'playing'
    || openingActionActive
    || showWords
    || showVisualAids
    || showGames
    || showFullscreenPlayTimer
    || showPlayTimeExpired
    || showWorkExpiredSkipPlay
    || showTimerControl
    || showTimerSettingsEdit
    || showTakeoverDialog
    || executionEndedReason
    || executionRecoveryLoading
    || pendingFeatureHelp
    || showDiscussionObjectives
    || showTutorial
    || timerPaused
  );

  useEffect(() => {
    sonomaPacingBlockedRef.current = sonomaPacingBlocked;
    const current = sonomaResponseTurnRef.current;
    if (!current) return;
    const next = sonomaPacingBlocked
      ? pauseSonomaResponseTurn(current, Date.now())
      : resumeSonomaResponseTurn(current, Date.now());
    if (next !== current) commitSonomaResponseTurn(next);
  }, [sonomaPacingBlocked, commitSonomaResponseTurn]);

  useEffect(() => {
    if (!sonomaResponseTurn?.id) return undefined;
    const tick = () => {
      const current = sonomaResponseTurnRef.current;
      if (!current || current.playBreakForfeited || sonomaPacingBlockedRef.current || sonomaPacingHelpHoldRef.current || isMicrophoneCapturing() || current.pauseStartedAt || executionFencedRef.current) return;
      const nowMs = Date.now();
      const dependentCountdown = playDependentOnWorkRef.current && playTimersEnabledRef.current
        && sonomaWorkRewardRef.current?.settings?.style !== 'countup' && current.phase !== 'test';
      const workTime = dependentCountdown && timerServiceRef.current?.currentWorkPhase === current.phase
        ? timerServiceRef.current.getWorkPhaseTime(current.phase) : null;
      if (workTime && workTime.remaining <= 600) {
        // Deadline messages own this window exclusively; normal response reminders and
        // facilitator escalation must not overlap with them.
        const stage = sonomaPlayDeadlineStage(workTime.remaining, workTime.timeLimit);
        const reward = sonomaWorkRewardRef.current;
        const lastStage = Number(reward?.deadlineWarningStages?.[current.phase] || 0);
        if (stage > lastStage) {
          const text = sonomaPlayDeadlineMessage(stage);
          if (text) {
            const priorAudio = sonomaReminderAudioActiveRef.current;
            if (priorAudio?.turnId === current.id) {
              sonomaReminderAudioActiveRef.current = null;
              try { audioEngineRef.current?.stop?.(); } catch {}
            }
            const next = { ...current, deadlineWarningStage: stage };
            commitSonomaResponseTurn(next);
            commitSonomaWorkReward({
              ...reward,
              deadlineWarningStages: { ...(reward?.deadlineWarningStages || {}), [current.phase]: stage },
            });
            appendTranscriptLine({ text, role: 'assistant', phase: current.phase, kind: 'attention_reminder' }, { immediate: true });
            sendSonomaPacingEvent('play_deadline_warning', next, sonomaResponseElapsedSeconds(current, nowMs), {
              eventSuffix: `deadline:${current.phase}:${stage}`, metadata: { reminderText: text, remainingSeconds: workTime.remaining },
            });
            speakSonomaAttentionLine(text, next.id, 100 + stage);
          }
        }
        return;
      }
      if (isSonomaActivitySnoozed(current, nowMs)) return;
      const elapsedSeconds = sonomaResponseElapsedSeconds(current, nowMs);
      const graceMinutes = current.turnKind === 'paper-writing'
        ? normalizeSonomaPaperWritingMinutes(learnerProfileRef.current?.sonoma_paper_writing_min)
        : 0;
      const dueStage = sonomaReminderStageForElapsed(elapsedSeconds, sonomaWorkRewardRef.current?.settings?.reminderIntervalMin ?? 2, graceMinutes);
      const deliveredStage = Number(current.reminderStage || 0);
      if (dueStage <= deliveredStage && !(deliveredStage >= 5 && !current.notificationDelivered)) return;
      if (dueStage >= 5) {
        if (deliveredStage < 4) {
          deliverSonomaReminder(4);
          return;
        }
        deliverSonomaFacilitatorEscalation();
        return;
      }
      if (dueStage >= 1) deliverSonomaReminder(Math.min(4, dueStage));
    };
    tick();
    const intervalId = window.setInterval(tick, 1000);
    const onVisibility = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sonomaResponseTurn?.id, deliverSonomaFacilitatorEscalation, deliverSonomaReminder]);
  const getActiveFlowQuestionText = useCallback(() => {
    const formatProblem = (item) => {
      if (!item) return '';
      try {
        const formatted = ensureQuestionMark(formatQuestionForSpeech(item, { layout: 'multiline' }));
        const cleaned = formatted.replace(/\s+/g, ' ').trim();
        if (!cleaned) return '';
        return cleaned.length > 400 ? `${cleaned.slice(0, 400)}...` : cleaned;
      } catch {
        return '';
      }
    };

    if (currentPhase === 'discussion') {
      return discussionPhaseRef.current?.activeReplySegmentText || '';
    }
    if (currentPhase === 'comprehension' && currentComprehensionQuestion) {
      return formatProblem(currentComprehensionQuestion);
    }
    if (currentPhase === 'exercise' && currentExerciseQuestion) {
      return formatProblem(currentExerciseQuestion);
    }
    if (currentPhase === 'worksheet' && currentWorksheetQuestion) {
      return formatProblem(currentWorksheetQuestion);
    }
    if (currentPhase === 'test' && currentTestQuestion) {
      return formatProblem(currentTestQuestion);
    }

    return '';
  }, [currentPhase, currentComprehensionQuestion, currentExerciseQuestion, currentWorksheetQuestion, currentTestQuestion]);

  const syncOpeningActionState = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    const next = controller?.getState?.() || {};
    setOpeningActionState(next);
    return next;
  }, []);

  const closeStudyAction = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    try { studyAudioEngineRef.current?.stop?.(); } catch {}
    try { controller?.completeStudy?.(); } catch {}
    setOpeningActionActive(false);
    setOpeningActionType(null);
    setOpeningActionState({});
    setOpeningActionInput('');
    setOpeningActionError('');
    setOpeningActionBusy(false);
    endSonomaHelpHold();
    const shouldResume = studyResumeMainAudioRef.current === true;
    studyResumeMainAudioRef.current = false;
    if (shouldResume) void audioEngineRef.current?.resume?.();
  }, [endSonomaHelpHold]);

  const handleOpeningActionCancel = useCallback(() => {
    if (openingActionType === 'study') {
      closeStudyAction();
      return;
    }
    const controller = openingActionsControllerRef.current;
    const wasAsk = openingActionType === 'ask';
    askExitAudioTokenRef.current += 1;
    askExitSpeechLockRef.current = false;
    if (!wasAsk) stopAudioSafe({ force: true });
    controller?.cancelCurrent?.();
    if (wasAsk) {
      endSonomaHelpHold();
      try { studyAudioEngineRef.current?.stop?.(); } catch {}
      const resume = askResumeMainAudioRef.current;
      askResumeMainAudioRef.current = false;
      if (resume) void audioEngineRef.current?.resume?.();
    }
    setOpeningActionActive(false);
    setOpeningActionType(null);
    setOpeningActionState({});
    setOpeningActionInput('');
    setOpeningActionError('');
    setOpeningActionBusy(false);
    askAnswerShortcutLoadingRef.current = false;
    setAskAnswerShortcutLoading(false);
    askReturnQuestionRef.current = '';
  }, [closeStudyAction, endSonomaHelpHold, openingActionType, stopAudioSafe]);

  const buildAskContext = useCallback(() => {
    const lessonTitle = (lessonData?.title || lessonKey || lessonId || 'this lesson').toString();
    const gradeLevel = (learnerProfile?.grade || lessonData?.grade || '').toString();
    const subject = (lessonData?.subject || subjectParam || 'general').toString();
    const difficulty = (lessonData?.difficulty || 'moderate').toString();

    const vocabChunk = buildVocabularyPromptChunk(lessonData || {}, { limit: 6 });

    const formatProblem = (item) => {
      if (!item) return '';
      try {
        const formatted = ensureQuestionMark(formatQuestionForSpeech(item, { layout: 'multiline' }));
        const cleaned = formatted.replace(/\s+/g, ' ').trim();
        if (!cleaned) return '';
        return cleaned.length > 400 ? `${cleaned.slice(0, 400)}...` : cleaned;
      } catch {
        return '';
      }
    };

    let problemBody = '';
    if (currentPhase === 'discussion') {
      problemBody = discussionPhaseRef.current?.activeReplySegmentText || '';
    } else if (currentPhase === 'comprehension' && currentComprehensionQuestion) {
      problemBody = formatProblem(currentComprehensionQuestion);
    } else if (currentPhase === 'exercise' && currentExerciseQuestion) {
      problemBody = formatProblem(currentExerciseQuestion);
    } else if (currentPhase === 'worksheet' && currentWorksheetQuestion) {
      problemBody = formatProblem(currentWorksheetQuestion);
    } else if (currentPhase === 'test' && currentTestQuestion) {
      problemBody = formatProblem(currentTestQuestion);
    }

    const problemChunk = problemBody
      ? `Current problem context (for reference, do not re-read): "${problemBody}"`
      : '';

    return {
      lessonTitle,
      gradeLevel,
      subject,
      difficulty,
      vocabChunk,
      problemChunk
    };
  }, [lessonData, lessonKey, lessonId, learnerProfile, subjectParam, currentPhase, currentComprehensionQuestion, currentExerciseQuestion, currentWorksheetQuestion, currentTestQuestion]);

  const ensureEvidencePhaseRun = useCallback((phaseName) => {
    const phase = normalizePhaseAlias(phaseName);
    if (!phase) return 1;
    if (!masteryEvidencePhaseRunsRef.current[phase]) {
      masteryEvidencePhaseRunsRef.current[phase] = 1;
    }
    return masteryEvidencePhaseRunsRef.current[phase];
  }, []);

  const getEvidenceItemContext = useCallback((phaseName, item, questionIndex = null) => {
    const phase = normalizePhaseAlias(phaseName);
    const phaseRun = ensureEvidencePhaseRun(phase);
    const index = Number.isFinite(Number(questionIndex)) ? Number(questionIndex) : 0;
    const assessmentRole = roleForPhase(phase);
    const legacyItemFingerprint = createLegacyItemFingerprint({
      lessonKey: goldenKeyLessonKey || lessonKey,
      lessonId,
      phase,
      item,
      questionIndex: index,
    });
    const exposureKey = `${phase}:run-${phaseRun}:q-${index}:${legacyItemFingerprint}`;
    let itemExposureId = masteryEvidenceExposureRef.current.get(exposureKey);
    if (!itemExposureId) {
      itemExposureId = `${phase || 'unknown'}-run${phaseRun}-q${index + 1}-${legacyItemFingerprint.replace(/^legacy:/, '')}`;
      masteryEvidenceExposureRef.current.set(exposureKey, itemExposureId);
    }
    return {
      phase,
      itemId: legacyItemFingerprint,
      itemPurpose: phase,
      itemExposureId,
      assessmentRole,
      legacyItemFingerprint,
      questionIndex: index,
      identityItem: item || null,
      item: summarizeEvidenceItem(item),
    };
  }, [ensureEvidencePhaseRun, goldenKeyLessonKey, lessonId, lessonKey]);

  const getActiveEvidenceItemContext = useCallback(() => {
    const phase = normalizePhaseAlias(currentPhaseRef.current || currentPhase);
    if (phase === 'comprehension' && currentComprehensionQuestion) {
      return getEvidenceItemContext(phase, currentComprehensionQuestion, comprehensionPhaseRef.current?.currentQuestionIndex ?? 0);
    }
    if (phase === 'exercise' && currentExerciseQuestion) {
      return getEvidenceItemContext(phase, currentExerciseQuestion, exercisePhaseRef.current?.currentQuestionIndex ?? 0);
    }
    if (phase === 'worksheet' && currentWorksheetQuestion) {
      return getEvidenceItemContext(phase, currentWorksheetQuestion, worksheetPhaseRef.current?.currentQuestionIndex ?? 0);
    }
    if (phase === 'test' && currentTestQuestion) {
      return getEvidenceItemContext(phase, currentTestQuestion, testPhaseRef.current?.currentQuestionIndex ?? 0);
    }
    return { phase, item: null };
  }, [
    currentPhase,
    currentComprehensionQuestion,
    currentExerciseQuestion,
    currentWorksheetQuestion,
    currentTestQuestion,
    getEvidenceItemContext,
  ]);

  const addMasteryAssistanceForItem = useCallback((itemContext, event) => {
    if (!itemContext?.itemExposureId) return;
    const exposureId = itemContext.itemExposureId;
    const existing = masteryAssistanceByExposureRef.current.get(exposureId) || [];
    masteryAssistanceByExposureRef.current.set(exposureId, [...existing, event]);
  }, []);

  const prepareMasteryEligibility = useCallback(async (questions = [], phaseSets = null) => {
    const generation = questionReplacementGenerationRef.current;
    try {
      const identities = [];
      for (const item of questions || []) {
        identities.push(await buildItemIdentity({ lessonKey: goldenKeyLessonKey || lessonKey, lessonId, lessonData, item }));
      }
      const prior = await masteryEvidenceClientRef.current?.checkPriorExposure?.({
        learnerId: sessionLearnerIdRef.current || learnerProfile?.id || null,
        itemIdentities: identities,
      });
      if (prior && !prior.ok) {
        if (generation !== questionReplacementGenerationRef.current) return;
        masteryEligibilityRef.current = {
          ok: false,
          reason: INDEPENDENCE_REASONS.PRIOR_EXPOSURE,
          itemIdentities: identities,
          priorExposedKeys: new Set(),
          baselineIdentityKeys: new Set(),
          instructionalExposureKeys: new Set(),
        };
        return;
      }
      const context = await buildMasteryEligibilityContext({
        lessonKey: goldenKeyLessonKey || lessonKey,
        lessonId,
        lessonData,
        phaseSets,
        priorExposedKeys: prior?.exposedKeys || [],
      });
      if (generation !== questionReplacementGenerationRef.current) return;
        masteryEligibilityRef.current = {
        ok: true,
        itemIdentities: identities,
        ...context,
      };
    } catch {
      if (generation !== questionReplacementGenerationRef.current) return;
        masteryEligibilityRef.current = {
        ok: false,
        reason: INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE,
        itemIdentities: [],
        priorExposedKeys: new Set(),
        baselineIdentityKeys: new Set(),
        instructionalExposureKeys: new Set(),
      };
    }
  }, [goldenKeyLessonKey, learnerProfile, lessonData, lessonId, lessonKey]);

  const recordMasteryCheckResult = useCallback((phaseName, data = {}) => {
    if (normalizePhaseAlias(phaseName) !== 'test' || data.judgmentStatus === 'ungraded') return;
    const itemContext = getEvidenceItemContext('test', data.question, data.questionIndex);
    const eligibility = masteryEligibilityRef.current || null;
    const itemIdentity = eligibility?.itemIdentities?.[data.questionIndex] || null;
    const assessmentStatus = assessmentIsolationRef.current?.status || null;
    const assistanceEvents = masteryAssistanceByExposureRef.current.get(itemContext.itemExposureId) || [];
    const qualification = eligibility?.ok === false
      ? {
          eligible: false,
          independenceStatus: 'unavailable',
          independenceReason: eligibility.reason || INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE,
        }
      : qualifyMasteryOpportunity({
          itemIdentity,
          assessmentRole: itemContext.assessmentRole,
          assessmentIsolationStatus: assessmentStatus,
          itemExposureId: itemContext.itemExposureId,
          isFirstResponse: data.isFirstResponse === true || Number(data.attemptNumber || 1) === 1,
          preAssessmentExposed: false,
          priorExposedKeys: eligibility?.priorExposedKeys || [],
          baselineIdentityKeys: eligibility?.baselineIdentityKeys || [],
          instructionalExposureKeys: eligibility?.instructionalExposureKeys || [],
          assistanceEventsBeforeResponse: assistanceEvents,
        });
    const checkRole = masteryPriorNeedsRecoveryRef.current
      ? MASTERY_CHECK_ROLES.RECOVERY_VERIFICATION
      : MASTERY_CHECK_ROLES.INITIAL;
    const masteryOutcome = classifyMasteryOutcome({
      qualification,
      isCorrect: data.isCorrect === true,
      checkRole,
    });
    if (masteryOutcome === 'needs_recovery') {
      masteryPriorNeedsRecoveryRef.current = true;
    }
    if (itemIdentity) {
      for (const key of [
        itemIdentity.stableItemId ? `stable:${itemIdentity.stableItemId}` : null,
        itemIdentity.itemContentHash ? `content:${itemIdentity.itemContentHash}` : null,
      ].filter(Boolean)) {
        masteryUsedIdentityKeysRef.current.add(key);
      }
    }
    void masteryEvidenceClientRef.current?.recordMasteryCheckResult({
      ...itemContext,
      attemptNumber: data.attemptNumber || 1,
      isFirstResponse: data.isFirstResponse === true || Number(data.attemptNumber || 1) === 1,
      isCorrect: data.isCorrect === true,
      masteryCheckRole: checkRole,
      independenceStatus: qualification.independenceStatus,
      independenceReason: qualification.independenceReason,
      masteryOutcome,
      response: data.answer,
      correctAnswer: data.correctAnswer ?? null,
      qualification,
      questionIndex: data.questionIndex,
    });
  }, [getEvidenceItemContext]);

  const recordVisualAidUsed = useCallback((aid, meta = {}) => {
    const itemContext = getActiveEvidenceItemContext();
    const aidIdentifier = aid?.id || aid?.image_path || aid?.storage_path || aid?.url || aid?.description || 'visual-aid';
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.VISUAL_AID_USED,
      ...itemContext,
      suffix: `visual-aid:${meta.viewMode || 'view'}:${meta.currentIndex ?? 0}:${Date.now()}`,
      payload: {
        visual_aid_id: aidIdentifier,
        visual_aid_type: aid?.type || aid?.kind || null,
        visual_aid_index: Number.isFinite(Number(meta.currentIndex)) ? Number(meta.currentIndex) : null,
        use_mode: meta.viewMode || 'view',
      },
    });
    if (itemContext?.phase === 'test') {
      addMasteryAssistanceForItem(itemContext, {
        eventType: STAGE_2_EVIDENCE_EVENT_TYPES.VISUAL_AID_USED,
        assistanceLevel: 'reteach_or_scaffolded',
      });
    }
  }, [addMasteryAssistanceForItem, getActiveEvidenceItemContext]);

  const recordEvidenceItemPresented = useCallback((phaseName, data = {}) => {
    const itemContext = getEvidenceItemContext(phaseName, data.question, data.questionIndex);
    void masteryEvidenceClientRef.current?.recordItemPresented({
      ...itemContext,
      totalQuestions: data.totalQuestions,
    });
    return itemContext;
  }, [getEvidenceItemContext]);

  const recordEvidenceAnswerSubmitted = useCallback((phaseName, data = {}) => {
    const itemContext = getEvidenceItemContext(phaseName, data.question, data.questionIndex);
    const attemptNumber = Number.isFinite(Number(data.attemptNumber)) ? Number(data.attemptNumber) : 1;
    const isFirstResponse = data.isFirstResponse === true || attemptNumber === 1;
    void masteryEvidenceClientRef.current?.recordLearnerResponse({
      ...itemContext,
      attemptNumber,
      isFirstResponse,
      response: data.answer,
      responseType: data.answer == null ? 'skipped_or_empty' : 'text',
    });
    void masteryEvidenceClientRef.current?.recordAnswerEvaluated({
      ...itemContext,
      attemptNumber,
      isFirstResponse,
      isCorrect: data.judgmentStatus === 'ungraded' ? null : data.isCorrect === true,
      evaluationMode: data.evaluationMode || `${normalizePhaseAlias(phaseName)}_current_app_judgment`,
      judgmentStatus: data.judgmentStatus || null,
      judgmentReason: data.judgmentReason || null,
      response: data.answer,
      correctAnswer: data.correctAnswer ?? null,
    });
  }, [getEvidenceItemContext]);

  const recordEvidenceHintGiven = useCallback((phaseName, data = {}) => {
    const itemContext = getEvidenceItemContext(phaseName, data.question, data.questionIndex);
    void masteryEvidenceClientRef.current?.recordHintGiven({
      ...itemContext,
      attemptNumber: data.attemptNumber,
      hintSource: data.hintSource || `${normalizePhaseAlias(phaseName)}-feedback`,
      hintText: data.hint || null,
    });
    if (normalizePhaseAlias(phaseName) === 'test') {
      addMasteryAssistanceForItem(itemContext, {
        eventType: STAGE_2_EVIDENCE_EVENT_TYPES.HINT_GIVEN,
        assistanceLevel: 'hinted',
      });
    }
  }, [addMasteryAssistanceForItem, getEvidenceItemContext]);

  const recordEvidenceRetryRequested = useCallback((phaseName, data = {}) => {
    const itemContext = getEvidenceItemContext(phaseName, data.question, data.questionIndex);
    void masteryEvidenceClientRef.current?.recordRetryRequested({
      ...itemContext,
      attemptNumber: data.attemptNumber,
      retrySource: data.retrySource || `${normalizePhaseAlias(phaseName)}-feedback`,
    });
    if (normalizePhaseAlias(phaseName) === 'test') {
      addMasteryAssistanceForItem(itemContext, {
        eventType: STAGE_2_EVIDENCE_EVENT_TYPES.RETRY_REQUESTED,
        assistanceLevel: 'retry_no_hint',
      });
    }
  }, [addMasteryAssistanceForItem, getEvidenceItemContext]);

  const recordEvidenceAnswerRevealed = useCallback((phaseName, data = {}) => {
    const itemContext = getEvidenceItemContext(phaseName, data.question, data.questionIndex);
    void masteryEvidenceClientRef.current?.recordAnswerRevealed({
      ...itemContext,
      attemptNumber: data.attemptNumber,
      revealSource: data.revealSource || `${normalizePhaseAlias(phaseName)}-feedback`,
      correctAnswer: data.correctAnswer,
    });
    if (normalizePhaseAlias(phaseName) === 'test') {
      addMasteryAssistanceForItem(itemContext, {
        eventType: STAGE_2_EVIDENCE_EVENT_TYPES.ANSWER_REVEALED,
        assistanceLevel: 'answer_revealed',
      });
    }
  }, [addMasteryAssistanceForItem, getEvidenceItemContext]);

  const handleWordsOpen = useCallback(() => {
    const phase = normalizePhaseAlias(currentPhaseRef.current || currentPhase);
    if (!['discussion', 'teaching', 'comprehension', 'exercise', 'worksheet'].includes(phase)) return;
    const mainAudio = audioEngineRef.current;
    const wasPlaying = !!mainAudio?.isPlaying;
    wordsResumeMainAudioRef.current = wasPlaying;
    if (wasPlaying) {
      try { mainAudio.pause(); } catch {}
    }
    setShowVisualAids(false);
    setShowGames(false);
    setShowFullscreenPlayTimer(false);
    setShowWords(true);
  }, [currentPhase]);

  const handleWordsClose = useCallback(() => {
    setShowWords(false);
    const shouldResume = wordsResumeMainAudioRef.current === true;
    wordsResumeMainAudioRef.current = false;
    if (shouldResume) void audioEngineRef.current?.resume?.();
  }, []);

  const buildStudyContext = useCallback((target = {}) => {
    const base = buildAskContext();
    const index = Number.isFinite(Number(target?.transcriptIndex)) ? Number(target.transcriptIndex) : null;
    const surroundingContext = index == null
      ? ''
      : (transcriptLines || [])
        .slice(Math.max(0, index - 1), Math.min((transcriptLines || []).length, index + 2))
        .filter((line) => line?.kind !== 'attention_reminder')
        .map((line) => String(line?.text || '').trim())
        .filter(Boolean)
        .join(' | ')
        .slice(0, 1200);
    let lessonContext = '';
    try {
      lessonContext = JSON.stringify(buildInstructionalLessonView(lessonData || {})).slice(0, 6000);
    } catch {}
    return {
      ...base,
      teachingStage: target?.sourceStage || teachingStage || null,
      surroundingContext,
      lessonContext,
    };
  }, [buildAskContext, lessonData, teachingStage, transcriptLines]);

  const handleStudyStart = useCallback(async (target) => {
    const controller = openingActionsControllerRef.current;
    const phase = normalizePhaseAlias(currentPhaseRef.current || currentPhase);
    if (!controller || !['discussion', 'teaching', 'comprehension', 'exercise', 'worksheet'].includes(phase)) return;

    beginSonomaHelpHold();
    askExitAudioTokenRef.current += 1;
    askExitSpeechLockRef.current = false;
    stopTranscriptReplayAudio();
    const wordsHadMainAudio = wordsResumeMainAudioRef.current === true;
    wordsResumeMainAudioRef.current = false;
    setShowWords(false);
    setShowVisualAids(false);
    setShowGames(false);
    setShowFullscreenPlayTimer(false);
    setOpeningActionError('');
    controller.setPhase?.(phase);
    const mainAudio = audioEngineRef.current;
    const wasPlaying = !!mainAudio?.isPlaying;
    studyResumeMainAudioRef.current = wasPlaying || wordsHadMainAudio;
    if (wasPlaying) {
      try { mainAudio.pause(); } catch {}
    }

    try {
      try { await studyAudioEngineRef.current?.initialize?.(); } catch {}
      const result = controller.startStudy({
        ...target,
        sourcePhase: phase,
        sourceStage: target?.sourceStage || teachingStage || null,
      });
      if (!result?.success) throw new Error(result?.error || 'Study could not start');
      syncOpeningActionState();
    } catch (err) {
      endSonomaHelpHold();
      console.error('[SessionPageV2] Study start error:', err);
      const shouldResume = studyResumeMainAudioRef.current === true;
      studyResumeMainAudioRef.current = false;
      if (shouldResume) void mainAudio?.resume?.();
      setOpeningActionError('Study is unavailable right now.');
    }
  }, [beginSonomaHelpHold, currentPhase, endSonomaHelpHold, stopTranscriptReplayAudio, syncOpeningActionState, teachingStage]);

  const handleStudySubmit = useCallback(async (mode = 'typed') => {
    const controller = openingActionsControllerRef.current;
    if (!controller || openingActionBusyRef.current) return;
    const target = openingActionState?.data?.target || openingActionState?.target || {};
    const message = mode === 'typed' ? String(openingActionInput || '').trim() : '';
    if (mode === 'typed' && !message) {
      setOpeningActionError('Tell Ms. Sonoma what is confusing you.');
      return;
    }

    openingActionBusyRef.current = true;
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      const itemContext = getActiveEvidenceItemContext();
      const result = await controller.submitStudyMessage(message, buildStudyContext(target), { mode });
      if (result?.success) {
        void masteryEvidenceClientRef.current?.recordAskUsed({
          ...itemContext,
          askMode: `study_${result.inputMode || mode}`,
          prompt: result.learnerMessage,
          response: result.answer,
          answerRevealed: false,
          interactionId: result.interactionId,
          turnIndex: result.turnIndex,
          inputMode: result.inputMode || mode,
          strategyUsed: result.strategy,
          targetType: target?.type || null,
          targetText: target?.text || null,
          targetTerm: target?.term || null,
        });
        void masteryEvidenceClientRef.current?.recordComprehensionSignal({
          ...itemContext,
          source: 'study',
          interactionId: result.interactionId,
          turnIndex: result.turnIndex,
          inputMode: result.inputMode || mode,
          learnerMessage: result.learnerMessage,
          observedSignal: result.observedSignal,
          targetType: target?.type || null,
          targetText: target?.text || null,
          targetTerm: target?.term || null,
          targetDefinition: target?.definition || null,
          sourceStage: target?.sourceStage || teachingStage || null,
          strategyUsed: result.strategy,
          diagnostic: result.diagnostic,
        });
      }
      if (mode === 'typed') setOpeningActionInput('');
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Study submit error:', err);
      setOpeningActionError('Could not continue Study. Try again.');
    } finally {
      openingActionBusyRef.current = false;
      setOpeningActionBusy(false);
    }
  }, [buildStudyContext, getActiveEvidenceItemContext, openingActionInput, openingActionState, syncOpeningActionState, teachingStage]);

  const handleOpeningAskStart = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller || openingActionBusy) return;
    beginSonomaHelpHold();
    askExitAudioTokenRef.current += 1;
    askExitSpeechLockRef.current = false;
    stopTranscriptReplayAudio();
    const mainAudio = audioEngineRef.current;
    const isDiscussion = normalizePhaseAlias(currentPhaseRef.current) === 'discussion';
    const wasPlaying = !!mainAudio?.isPlaying && !isDiscussion;
    askResumeMainAudioRef.current = wasPlaying;
    if (wasPlaying) {
      try { mainAudio.pause(); } catch {}
    }
    askReturnQuestionRef.current = getActiveFlowQuestionText();
    if (isDiscussion) discussionPhaseRef.current?.pauseForHelp();
    setOpeningActionError('');
    setOpeningActionBusy(true);
    try {
      try { await studyAudioEngineRef.current?.initialize?.(); } catch {}
      await controller.startAsk();
    } catch (err) {
      endSonomaHelpHold();
      const resume = askResumeMainAudioRef.current;
      askResumeMainAudioRef.current = false;
      if (resume) void mainAudio?.resume?.();
      console.error('[SessionPageV2] Ask start error:', err);
      setOpeningActionError('Ask is unavailable right now. Try again.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [beginSonomaHelpHold, endSonomaHelpHold, openingActionBusy, getActiveFlowQuestionText, stopTranscriptReplayAudio]);

  const handleOpeningAskSubmit = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    if (openingActionBusyRef.current) return;
    const featureReplay = openingAskFeatureReplayRef.current;
    openingAskFeatureReplayRef.current = null;
    const question = String(featureReplay?.message ?? openingActionInput).trim();
    if (pendingFeatureHelp?.message && pendingFeatureHelp.message !== question) setPendingFeatureHelp(null);
    if (!question) {
      setOpeningActionError('Enter a question first.');
      return;
    }
    if (!featureReplay?.bypass) {
      const suggestion = detectProductHelp(question, { surface: 'sonoma' });
      if (suggestion) {
        try { audioEngineRef.current?.stop(); } catch {}
        setPendingFeatureHelp({ message: question, suggestion, phase: 'opening-ask' });
        setOpeningActionInput('');
        return;
      }
    }
    openingActionBusyRef.current = true;
    setOpeningActionBusy(true);
    setOpeningActionError('');
    // Normal Ask questions are mastery assistance; product-help scripts never reach this branch.
    appendTranscriptLine({ text: question, role: 'user', phase: currentPhaseRef.current || undefined }, { immediate: true });
    try {
      const askContext = buildAskContext();
      const itemContext = getActiveEvidenceItemContext();
      const result = await controller.submitAskQuestion(question, askContext);
      if (result?.success) {
        void masteryEvidenceClientRef.current?.recordAskUsed({
          ...itemContext,
          askMode: 'freeform',
          prompt: question,
          response: result.answer,
          answerRevealed: false,
          interactionId: result.interactionId,
          turnIndex: result.turnIndex,
          inputMode: 'typed',
          strategyUsed: result.strategy,
          targetType: 'ask',
          targetText: getActiveFlowQuestionText() || null,
        });
        void masteryEvidenceClientRef.current?.recordComprehensionSignal({
          ...itemContext,
          source: 'ask',
          interactionId: result.interactionId,
          turnIndex: result.turnIndex,
          inputMode: 'typed',
          learnerMessage: question,
          targetType: 'ask',
          targetText: getActiveFlowQuestionText() || null,
          sourceStage: itemContext?.phase === 'teaching' ? teachingStage : null,
          strategyUsed: result.strategy,
          diagnostic: result.diagnostic,
        });
        if (itemContext?.phase === 'test') {
          addMasteryAssistanceForItem(itemContext, {
            eventType: STAGE_2_EVIDENCE_EVENT_TYPES.ASK_USED,
            assistanceLevel: 'reteach_or_scaffolded',
          });
        }
      }
      setOpeningActionInput('');
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Ask submit error:', err);
      setOpeningActionError('Could not send that question. Try again.');
    } finally {
      openingActionBusyRef.current = false;
      setOpeningActionBusy(false);
    }
  }, [openingActionInput, syncOpeningActionState, buildAskContext, getActiveEvidenceItemContext, getActiveFlowQuestionText, addMasteryAssistanceForItem, appendTranscriptLine, pendingFeatureHelp, teachingStage]);

  const handleOpeningAskWhatsTheAnswer = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    if (openingActionBusyRef.current) return;
    if (askAnswerShortcutLoadingRef.current) return;

    askAnswerShortcutLoadingRef.current = true;
    setAskAnswerShortcutLoading(true);

    openingActionBusyRef.current = true;
    setOpeningActionBusy(true);
    setOpeningActionError('');

    try {
      const askContext = buildAskContext();
      const itemContext = getActiveEvidenceItemContext();
      const result = await controller.submitAskQuestion("What's the answer?", askContext);
      if (result?.success) {
        void masteryEvidenceClientRef.current?.recordAskUsed({
          ...itemContext,
          askMode: 'current_answer_request',
          prompt: "What's the answer?",
          answerRevealed: true,
        });
        void masteryEvidenceClientRef.current?.recordAnswerRevealed({
          ...itemContext,
          revealSource: 'ask-current-answer-request',
          correctAnswer: result.answer || null,
        });
        if (itemContext?.phase === 'test') {
          addMasteryAssistanceForItem(itemContext, {
            eventType: STAGE_2_EVIDENCE_EVENT_TYPES.ANSWER_REVEALED,
            assistanceLevel: 'answer_revealed',
          });
        }
      }
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Ask answer shortcut error:', err);
      setOpeningActionError('Could not ask for the answer. Try again.');
    } finally {
      openingActionBusyRef.current = false;
      setOpeningActionBusy(false);
      askAnswerShortcutLoadingRef.current = false;
      setAskAnswerShortcutLoading(false);
    }
  }, [syncOpeningActionState, buildAskContext, getActiveEvidenceItemContext, addMasteryAssistanceForItem]);

  const handleOpeningAskDone = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    const askReminder = askReturnQuestionRef.current;
    const token = ++askExitAudioTokenRef.current;
    askExitSpeechLockRef.current = true;
    // Ask now speaks through the help engine; the main lesson remains paused.
    controller?.completeAsk?.();
    askAnswerShortcutLoadingRef.current = false;
    setAskAnswerShortcutLoading(false);
    const resume = askResumeMainAudioRef.current;
    askResumeMainAudioRef.current = false;
    askReturnQuestionRef.current = '';
    if (askReminder) {
      try {
        const audio = await fetchTTS(askReminder);
        if (token === askExitAudioTokenRef.current) {
          await studyAudioEngineRef.current?.playAudio(audio || '', [askReminder]);
        }
      } catch (err) {
        console.warn('[SessionPageV2] Ask reminder playback unavailable:', err);
      }
    }
    if (token === askExitAudioTokenRef.current) {
      askExitSpeechLockRef.current = false;
      if (resume) {
        try { await audioEngineRef.current?.resume?.(); } catch {}
      }
    }
  }, []);

  const handleOpeningRiddleHint = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      await controller.revealRiddleHint();
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Riddle hint error:', err);
      setOpeningActionError('Could not get a hint right now.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [syncOpeningActionState]);

  const handleOpeningRiddleReveal = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      await controller.revealRiddleAnswer();
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Riddle reveal error:', err);
      setOpeningActionError('Could not reveal the answer right now.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [syncOpeningActionState]);

  const handleOpeningRiddleGuess = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    const guess = openingActionInput.trim();
    if (!guess) {
      setOpeningActionError('Enter your guess first.');
      return;
    }
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      await controller.submitRiddleGuess(guess);
      setOpeningActionInput('');
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Riddle guess error:', err);
      setOpeningActionError('Could not submit that guess. Try again.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [openingActionInput, syncOpeningActionState]);

  const handleOpeningRiddleDone = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    controller?.completeRiddle?.();
  }, []);

  const handleOpeningPoemDone = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    controller?.completePoem?.();
  }, []);

  const handleOpeningPoemSuggestions = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    
    setOpeningActionError('');
    try {
      await controller.showPoemSuggestions();
    } catch (err) {
      console.error('[SessionPageV2] Poem suggestions error:', err);
      setOpeningActionError('Could not show suggestions.');
    }
  }, []);

  const handleOpeningPoemSubmit = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    
    const topic = openingActionInput.trim();
    if (!topic) {
      setOpeningActionError('Please enter a poem topic.');
      return;
    }
    
    setOpeningActionError('');
    setOpeningActionInput('');
    
    try {
      await controller.generatePoem(topic);
    } catch (err) {
      console.error('[SessionPageV2] Poem generation error:', err);
      setOpeningActionError('Could not generate poem.');
    }
  }, [openingActionInput]);

  const handleOpeningStoryContinue = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    const line = openingActionInput.trim();
    if (!line) {
      setOpeningActionError('Add a line to continue the story.');
      return;
    }
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      await controller.continueStory(line);
      setOpeningActionInput('');
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Story continue error:', err);
      setOpeningActionError('Could not continue the story right now.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [openingActionInput, syncOpeningActionState]);

  const handleOpeningStoryFinish = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    controller?.completeStory?.();
  }, []);

  const handleOpeningFillInFunSubmit = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller) return;
    const current = syncOpeningActionState();
    const ready = current?.action === 'fill-in-fun' && Array.isArray(current?.data?.wordTypes) && current.data.wordTypes.length > 0;
    if (!ready || openingActionBusy) return;
    const word = openingActionInput.trim();
    if (!word) {
      setOpeningActionError('Enter a word to keep going.');
      return;
    }
    setOpeningActionBusy(true);
    setOpeningActionError('');
    try {
      await controller.addFillInFunWord(word);
      setOpeningActionInput('');
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Fill-in-Fun add word error:', err);
      setOpeningActionError('Could not add that word. Try another.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [openingActionInput, syncOpeningActionState]);

  const handleOpeningFillInFunStart = useCallback(async () => {
    const controller = openingActionsControllerRef.current;
    if (!controller || openingActionBusy) return;
    setOpeningActionError('');
    setOpeningActionBusy(true);
    try {
      await controller.startFillInFun();
      syncOpeningActionState();
    } catch (err) {
      console.error('[SessionPageV2] Fill-in-Fun start error:', err);
      setOpeningActionError('Fill-in-Fun is unavailable right now. Try again.');
    } finally {
      setOpeningActionBusy(false);
    }
  }, [openingActionBusy, syncOpeningActionState]);

  const handleOpeningFillInFunDone = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    controller?.completeFillInFun?.();
  }, []);

  const handleOpeningJokeDone = useCallback(() => {
    const controller = openingActionsControllerRef.current;
    controller?.completeJoke?.();
  }, []);
  
  // Orientation and layout detection (matching V1)
  const [isMobileLandscape, setIsMobileLandscape] = useState(false);
  const [landscapeMediaHeight, setLandscapeMediaHeight] = useState(null);
  const [isShortHeight, setIsShortHeight] = useState(false);
  const [audioReady, setAudioReady] = useState(false);
  const [stackedCaptionHeight, setStackedCaptionHeight] = useState(null);
  const videoColRef = useRef(null);
  const captionColRef = useRef(null);
  const footerRef = useRef(null);
  const [footerHeight, setFooterHeight] = useState(0);
  
  // Orientation is determined by the layout viewport, never by the old native-keyboard
  // visual-height ramp. Opening the Sonoma Keyboard must not narrow the video column.
  useEffect(() => {
    const updateOrientation = () => {
      const layoutWidth = window.innerWidth;
      const layoutHeight = window.innerHeight;
      setIsMobileLandscape(layoutWidth > layoutHeight);
      setIsShortHeight(layoutHeight <= 500);
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);

  // Video and transcript use the actual room between their top edge and the raised
  // fixed answer bar. Measure the footer, rather than assuming an Apple keyboard size.
  useEffect(() => {
    if (!isMobileLandscape) {
      setLandscapeMediaHeight(null);
      return undefined;
    }
    let frame = null;
    const measure = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        const mediaTop = videoColRef.current?.getBoundingClientRect().top;
        const footerTop = footerRef.current?.getBoundingClientRect().top;
        const room = measureSonomaLandscapeRoom({ mediaTop, footerTop });
        if (room !== null) {
          setLandscapeMediaHeight(previous => previous === room ? previous : room);
        }
      });
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (footerRef.current) observer?.observe(footerRef.current);
    const vv = window.visualViewport || null;
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    vv?.addEventListener?.('resize', measure);
    vv?.addEventListener?.('scroll', measure);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
      vv?.removeEventListener?.('resize', measure);
      vv?.removeEventListener?.('scroll', measure);
    };
  }, [isMobileLandscape, keyboardClearance, footerHeight, sonomaKeyboard.active]);

  // Measure the fixed footer height so portrait caption sizing can reserve exact space (V1 parity)
  useEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    const measure = () => {
      try {
        const h = Math.ceil(el.getBoundingClientRect().height);
        if (Number.isFinite(h) && h >= 0) setFooterHeight(h);
      } catch {}
    };
    measure();
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      try { ro.observe(el); } catch {}
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure);
    }
    return () => {
      try { ro && ro.disconnect(); } catch {}
      if (typeof window !== 'undefined') window.removeEventListener('resize', measure);
    };
  }, []);

  // Set portrait caption height to 35vh
  useEffect(() => {
    if (isMobileLandscape) {
      setStackedCaptionHeight(null);
    } else {
      // 35vh for portrait mode
      const vh = window.innerHeight;
      const targetHeight = Math.floor(vh * 0.35);
      setStackedCaptionHeight(targetHeight);
    }
  }, [isMobileLandscape]);
  
  // Initialize AudioEngine
  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;

    const tryInit = () => {
      if (cancelled) return;

      const videoEl = videoRef.current;
      if (!videoEl) {
        // videoRef is a ref, so changes won't retrigger this effect.
        // Retry until the video element is mounted so the Begin button
        // doesn't get stuck in "Loading...".
        console.log('[SessionPageV2] VideoRef not ready yet');
        retryTimer = setTimeout(tryInit, 50);
        return;
      }

      if (audioEngineRef.current) {
        console.log('[SessionPageV2] AudioEngine already initialized');
        return;
      }

      console.log('[SessionPageV2] Initializing AudioEngine');
      const engine = new AudioEngine({ videoElement: videoEl });
      audioEngineRef.current = engine;
      setAudioReady(true);
      console.log('[SessionPageV2] AudioEngine ready, audioReady set to true');
    
    // Initialize audio system (required for iOS)
    const initAudio = async () => {
      try {
        await engine.initialize();
        addEvent('ðŸ”Š Audio initialized');
      } catch (err) {
        console.error('[SessionPageV2] Audio init failed:', err);
      }
    };
    
    // Auto-initialize on first user interaction
    const unlockAudio = () => {
      initAudio();
      document.removeEventListener('click', unlockAudio);
      document.removeEventListener('touchstart', unlockAudio);
    };
    
    document.addEventListener('click', unlockAudio, { once: true });
    document.addEventListener('touchstart', unlockAudio, { once: true });
    
    // Speaking starts only when audio or the caption fallback is visible.
    engine.on('playbackStatus', setPlaybackStatus);
    // Subscribe to AudioEngine events
    engine.on('start', (data) => {
      addEvent('ðŸŽ¬ AudioEngine START');
      if (openingActionActiveRef.current && ['ask', 'study'].includes(openingActionsControllerRef.current?.getState?.()?.action)) {
        // An async lesson TTS result may arrive after Ask/Study has opened.
        // Hold it rather than speaking over Ms. Sonoma's help response.
        try { engine.pause(); } catch {}
        setTimeout(() => {
          if (openingActionActiveRef.current && ['ask', 'study'].includes(openingActionsControllerRef.current?.getState?.()?.action)) {
            try { engine.pause(); } catch {}
          }
        }, 50);
      }
      captionReplayRequestRef.current += 1;
      if (captionReplayAudioRef.current) {
        try { captionReplayAudioRef.current.pause(); } catch {}
        try { captionReplayAudioRef.current.src = ''; } catch {}
        captionReplayAudioRef.current = null;
      }
      setEngineState('playing');
    });
    
    engine.on('end', (data) => {
      addEvent(`ðŸ AudioEngine END (completed: ${data.completed}, skipped: ${data.skipped || false})`);
      sonomaReminderAudioActiveRef.current = null;
      setEngineState('idle');
    });
    
    engine.on('captionChange', (data) => {
      const text = data?.text || '';
      const idxFromEvent = Number.isFinite(data?.index) ? data.index : null;
      setCurrentCaption(text);

      if (text && text.trim()) {
        setTranscriptLines((prev) => {
          const last = prev[prev.length - 1];
          const isDuplicate = last && last.role !== 'user' && last.text === text;
          const nextActive = isDuplicate ? prev.length - 1 : (idxFromEvent ?? prev.length);
          if (isDuplicate) {
            setActiveCaptionIndex(nextActive);
            persistTranscriptState(prev, nextActive);
            return prev;
          }
          const captionPhase = currentPhaseRef.current || undefined;
          const next = [...prev, { text, role: 'assistant', ...(captionPhase ? { phase: captionPhase } : {}) }];
          setActiveCaptionIndex(nextActive);
          persistTranscriptState(next, nextActive);
          return next;
        });
      } else if (idxFromEvent !== null) {
        setActiveCaptionIndex(idxFromEvent);
      }
    });
    
    engine.on('captionsDone', () => {
      setCurrentCaption('');
      // Don't clear transcript - it should persist
    });
    
    engine.on('error', (data) => {
      addEvent(`âŒ AudioEngine ERROR: ${data.message}`);
      sonomaReminderAudioActiveRef.current = null;
      setEngineState('error');
    });
    
      return () => {
        try {
          if (engine) engine.destroy();
        } finally {
          // Important: clear ref so a subsequent mount can re-subscribe.
          // Without this, a destroyed engine can linger with listeners cleared.
          if (audioEngineRef.current === engine) audioEngineRef.current = null;
        }
      };
    };

    const cleanupEngine = tryInit();

    return () => {
      cancelled = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (typeof cleanupEngine === 'function') cleanupEngine();
    };
  }, []);
  
  // Initialize TeachingController when lesson loads.
  // Note: audioEngineRef.current is a ref (not reactive). If lessonData loads
  // before AudioEngine is initialized, we must re-run once audioReady flips true.
  useEffect(() => {
    if (!lessonData || !audioEngineRef.current) return;
    
    const controller = new TeachingController({
      audioEngine: audioEngineRef.current,
      lessonData: instructionalLessonView || lessonData,
      lessonMeta: {
        subject: subjectParam,
        difficulty: 'medium', // TODO: Parse from URL or lesson
        lessonId: lessonId,
        lessonTitle: lessonData?.title || lessonId || 'this topic'
      }
    });
    
    teachingControllerRef.current = controller;
    
    // Subscribe to TeachingController events
    controller.on('stageChange', (data) => {
      addEvent(`ðŸ“– Stage: ${data.stage} (${data.totalSentences} sentences)`);
      setTeachingStage(data.stage);
      setTotalSentences(data.totalSentences);
      setSentenceIndex(0);
      setIsInSentenceMode(true);
      sonomaResponseClock.reset();
    });
    
    controller.on('sentenceAdvance', (data) => {
      addEvent(`âž¡ï¸ Sentence ${data.index + 1}/${data.total}`);
      setSentenceIndex(data.index);
      sonomaResponseClock.reset();
    });
    
    controller.on('sentenceComplete', (data) => {
      addEvent(`âœ… Sentence ${data.index + 1} complete`);
    });
    
    controller.on('finalGateReached', (data) => {
      addEvent(`ðŸšª Final gate: ${data.stage}`);
      setIsInSentenceMode(false);
    });
    
    controller.on('requestSnapshotSave', (data) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress(data.trigger, data.data);
      }
    });

    controller.on('loading', (data) => {
      addEvent(`⏳ Loading: ${data.stage}`);
    });

    controller.on('error', (data) => {
      addEvent(`⚠️ Concept error: stage=${data.stage} status=${data.status}`);
    });
    
    // Note: teachingComplete handled in startTeachingPhase, not here
    
    return () => {
      controller.destroy();
      teachingControllerRef.current = null;
    };
  }, [lessonData, instructionalLessonView, audioReady]);
  
  // Initialize PhaseOrchestrator when lesson loads
  useEffect(() => {
    if (!lessonData) return;
    
    const orchestrator = new PhaseOrchestrator({
      lessonData: lessonData,
      useDiscussion: true // Enable discussion phase
    });
    
    orchestratorRef.current = orchestrator;
    
    // Subscribe to phase transitions
    orchestrator.on('phaseChange', (data) => {
      console.log('[SessionPageV2] phaseChange event received:', data.phase);
      console.log('[SessionPageV2] phaseChange audioEngineRef:', !!audioEngineRef.current);
      console.log('[SessionPageV2] phaseChange lessonData:', !!lessonData);
      addEvent(`ðŸ”„ Phase: ${data.phase}`);
      setCurrentPhase(data.phase);
      currentPhaseRef.current = data.phase;

      if (masteryEvidenceSkipNextPhaseTransitionRef.current) {
        masteryEvidenceSkipNextPhaseTransitionRef.current = false;
      } else {
        try {
          void masteryEvidenceClientRef.current?.recordPhaseTransition({
            previousPhase: data.previousPhase || null,
            phase: data.phase,
            sequence: Array.isArray(data.history) ? data.history.length : 0,
          });
        } catch {}
      }

      // Keep snapshot currentPhase aligned so granular saves write under the active phase.
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress('phase-change', { phaseOverride: data.phase });
      }
      
      // Update keyboard service phase
      if (keyboardServiceRef.current) {
        keyboardServiceRef.current.setPhase(data.phase);
      }
      
      // Initialize the destination phase; fresh entries start automatically.
      const isTimelineJump = timelineJumpInProgressRef.current;
      
      // Start phase-specific controller
      if (data.phase === 'discussion') {
        startDiscussionPhase();
        // Discussion starts when its prefetched objectives and audio are ready.
        // Timer mode is set in greetingPlaying once playback actually begins.
      } else if (data.phase === 'teaching') {
        startTeachingPhase();
        // Teaching uses discussion timer (grouped together, already in work mode)
      } else if (data.phase === 'comprehension') {
        const started = startComprehensionPhase();
        if (started) {
          // Start play timer for comprehension once phase exists (unless play portion is disabled).
          // Guard: do NOT call startPhasePlayTimer when resuming into work mode — the phase's
          // stateChange already queued 'work', and calling this after would overwrite it with 'play'.
          if (playPortionsEnabledRef.current?.comprehension !== false) {
            const resumedInWorkMode = snapshotServiceRef.current?.snapshot?.phaseData?.comprehension?.timerMode === 'work';
            console.log('[TimerFix] comprehension phaseChange — resumedInWorkMode:', resumedInWorkMode);
            if (!resumedInWorkMode) {
              startPhasePlayTimer('comprehension');
            }
          }
        } else {
          if (playPortionsEnabledRef.current?.comprehension !== false) {
            pendingPlayTimersRef.current.comprehension = true;
          }
        }
      } else if (data.phase === 'exercise') {
        const started = startExercisePhase();
        if (started) {
          if (playPortionsEnabledRef.current?.exercise !== false) {
            const resumedInWorkMode = snapshotServiceRef.current?.snapshot?.phaseData?.exercise?.timerMode === 'work';
            console.log('[TimerFix] exercise phaseChange — resumedInWorkMode:', resumedInWorkMode);
            if (!resumedInWorkMode) {
              startPhasePlayTimer('exercise');
            }
          }
        } else {
          if (playPortionsEnabledRef.current?.exercise !== false) {
            pendingPlayTimersRef.current.exercise = true;
          }
        }
      } else if (data.phase === 'worksheet') {
        void prepareRephrasedTestDeckRef.current?.();
        const started = startWorksheetPhase();
        if (started) {
          if (playPortionsEnabledRef.current?.worksheet !== false) {
            const resumedInWorkMode = snapshotServiceRef.current?.snapshot?.phaseData?.worksheet?.timerMode === 'work';
            console.log('[TimerFix] worksheet phaseChange — resumedInWorkMode:', resumedInWorkMode);
            if (!resumedInWorkMode) {
              startPhasePlayTimer('worksheet');
            }
          }
        } else {
          if (playPortionsEnabledRef.current?.worksheet !== false) {
            pendingPlayTimersRef.current.worksheet = true;
          }
        }
      } else if (data.phase === 'test') {
        // Record the current transcript length so CaptionPanel can hide pre-test lines.
        setTestCaptionStartIndex(transcriptLinesRef.current.length);
        // Rephrase only before the first Test question. Never rewrite a resumed attempt.
        void (async () => {
          await prepareRephrasedTestDeckRef.current?.();
          if (currentPhaseRef.current !== 'test') return;
          const started = testPhaseRef.current ? true : startTestPhase();
          if (started) {
            if (playPortionsEnabledRef.current?.test !== false) {
              const resumedInWorkMode = snapshotServiceRef.current?.snapshot?.phaseData?.test?.timerMode === 'work';
              if (!resumedInWorkMode) startPhasePlayTimer('test');
            }
          } else if (playPortionsEnabledRef.current?.test !== false) {
            pendingPlayTimersRef.current.test = true;
          }
        })();
      } else if (data.phase === 'closing') {
        startClosingPhase();
      }
    });
    
    orchestrator.on('sessionComplete', async (data) => {
      completionPayloadRef.current = data;
      if (completionCommitInFlightRef.current) return;
      completionCommitInFlightRef.current = true;
      setCompletionCommitState('saving');
      let canonicalCompletion = false;
      try {
        canonicalCompletion = await endTrackedSession('completed', {
          source: 'session-v2',
          test_percentage: testGradeRef.current?.percentage ?? null,
        });
      } catch {}
      completionCommitInFlightRef.current = false;
      if (!canonicalCompletion) {
        setCompletionCommitState('failed');
        addEvent('Canonical lesson completion failed; work retained for retry.');
        return;
      }
      setCompletionCommitState('committed');
      addEvent('ðŸ Session complete!');
      setCurrentPhase('complete');
      
      // Set prevention flag to block any snapshot saves during cleanup
      if (typeof window !== 'undefined') {
        window.__PREVENT_SNAPSHOT_SAVE__ = true;
      }
      
      // Report the selected reward rule, not the countdown rule in count-up lessons.
      if (goldenKeysEnabledRef.current !== false && timerServiceRef.current) {
        const workReward = sonomaWorkRewardRef.current;
        const goldenKey = workReward?.settings?.style === 'countup'
          ? getWorkTimerRewardStatus(workReward)
          : timerServiceRef.current.getGoldenKeyStatus();
        const details = goldenKey.style === 'countup'
          ? `${goldenKey.stallCount} stalls, ${goldenKey.allowance} allowed`
          : `${goldenKey.onTimeCompletions}/3 on-time work phases`;
        addEvent(`Golden Key ${goldenKey.eligible ? 'eligible' : 'not earned'} (${details})`);
      }

      // Delete snapshot (session finished)
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.deleteSnapshot().then(() => {
          addEvent('ðŸ’¾ Cleared session snapshot');
          
          // Clear prevention flag after cleanup completes
          if (typeof window !== 'undefined') {
            delete window.__PREVENT_SNAPSHOT_SAVE__;
          }
        }).catch(err => {
          console.error('[SessionPageV2] Delete snapshot error:', err);
          // Clear flag even on error
          if (typeof window !== 'undefined') {
            delete window.__PREVENT_SNAPSHOT_SAVE__;
          }
        });
      }

      const learnerId = learnerProfile?.id || (typeof window !== 'undefined' ? localStorage.getItem('learner_id') : null);
      // Do NOT clear persisted assessment pools here.
      // Requirement: pools reset only via Print -> Refresh or lesson completion + explicit restart.
      
      // Save medal if test was completed
      if (testGradeRef.current?.percentage != null && learnerId && lessonKey) {
        try {
          await upsertMedal(learnerId, goldenKeyLessonKey || lessonKey, testGradeRef.current.percentage);
          addEvent(`🏅 Medal saved: ${testGrade.percentage}%`);
        } catch (err) {
          console.error('[SessionPageV2] Failed to save medal:', err);
        }
      }
      
      // Save transcript segment to mark lesson as completed.
      // Use the ref mirror (transcriptLinesRef) — this closure was created when lessonData
      // loaded and would otherwise capture the empty initial state via stale closure.
      // Only save lines added in this session window (slice from sessionTranscriptStartIdxRef),
      // not lines restored from prior sessions which are already in the ledger.
      const allTranscriptLines = transcriptLinesRef.current || [];
      const liveTranscriptLines = allTranscriptLines.slice(sessionTranscriptStartIdxRef.current);
      if (learnerId && learnerId !== 'demo' && lessonId && liveTranscriptLines.length > 0) {
        try {
          const learnerName = learnerProfile?.name || (typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null) || null;
          const startedAt = sessionStartedAtRef.current || new Date().toISOString();
          const completedAt = new Date().toISOString();
          
          const txResult = await appendTranscriptSegment({
            learnerId,
            learnerName,
            lessonId,
            lessonTitle: lessonData?.title || lessonId,
            segment: { startedAt, completedAt, lines: liveTranscriptLines },
            sessionId: browserSessionId || undefined,
            teacher: undefined, // Sonoma uses flat path; explicit for clarity
          });
          if (txResult?.ok) {
            addEvent('📝 Transcript saved');
          } else {
            const errMsg = txResult?.error?.message || txResult?.reason || 'unknown';
            console.error('[SessionPageV2] Transcript save failed:', txResult?.reason, txResult?.error);
            addEvent('⚠️ Transcript save failed: ' + errMsg);
          }
        } catch (err) {
          console.error('[SessionPageV2] Failed to save transcript:', err);
        }
      }
      
      // Finalize Golden Key inventory against the exact completed execution.
      // The server transaction is idempotent, so retries cannot double-award or double-consume.
      const earnedKey = (goldenKeysEnabledRef.current !== false)
        ? (sonomaWorkRewardRef.current?.settings?.style === 'countup'
          ? getWorkTimerRewardStatus(sonomaWorkRewardRef.current).eligible
          : (timerServiceRef.current?.getGoldenKeyStatus()?.eligible || false))
        : false;
      let awardedKey = false;
      const finalizeLearnerId = learnerProfileRef.current?.id || learnerProfile?.id || null;
      const finalizeLessonKey = goldenKeyLessonKeyRef.current || goldenKeyLessonKey || null;
      const executionSessionId = trackedExecutionSessionIdRef.current;
      if (finalizeLearnerId && finalizeLearnerId !== 'demo' && finalizeLessonKey && executionSessionId && browserSessionId) {
        try {
          const finalized = await finalizeGoldenKeyForSession({
            learnerId: finalizeLearnerId,
            lessonKey: finalizeLessonKey,
            executionSessionId,
            browserSessionId,
            awardEarnedKey: earnedKey,
          });
          awardedKey = finalized?.awardedEarnedKey === true;
          if (awardedKey) addEvent('Golden Key earned and saved to learner inventory.');
          if (finalized?.consumedAppliedKey === true) addEvent('Applied Golden Key closed with lesson completion.');
          if (learnerProfileRef.current) {
            const nextLearner = {
              ...learnerProfileRef.current,
              ...(Number.isFinite(Number(finalized?.goldenKeys)) ? { golden_keys: Number(finalized.goldenKeys) } : {}),
              ...(finalized?.activeGoldenKeys && typeof finalized.activeGoldenKeys === 'object' ? { active_golden_keys: finalized.activeGoldenKeys } : {}),
            };
            learnerProfileRef.current = nextLearner;
            setLearnerProfile(nextLearner);
          }
        } catch (err) {
          console.error('[SessionPageV2] Failed to finalize Golden Key lifecycle:', err);
        }
      }

      if (awardedKey && typeof window !== 'undefined') {
        try { sessionStorage.setItem('just_earned_golden_key', 'true'); } catch {}
      }
      try {
        await masteryEvidenceClientRef.current?.recordSessionEnded({
          reason: 'completed',
          testPercentage: testGradeRef.current?.percentage ?? null,
        });
      } catch {}

      // Canonical completion was committed before any success UI or cleanup.
      try { stopSessionPolling?.(); } catch {}
      
      // Navigate to lessons page
      console.log('[SessionPageV2] Attempting navigation to lessons page');
      console.log('[SessionPageV2] router:', router);
      console.log('[SessionPageV2] router.push type:', typeof router?.push);
      try {
        if (router && typeof router.push === 'function') {
          console.log('[SessionPageV2] Using router.push');
          router.push('/learn');
        } else if (typeof window !== 'undefined') {
          console.log('[SessionPageV2] Using window.location.href');
          window.location.href = '/learn';
        }
      } catch (err) {
        console.error('[SessionPageV2] Navigation error:', err);
        if (typeof window !== 'undefined') {
          try { window.location.href = '/learn'; } catch {}
        }
      }
    });
    
    return () => {
      orchestrator.destroy();
      orchestratorRef.current = null;
    };
  }, [lessonData]);

  // Initialize OpeningActionsController once audio is ready and lesson is loaded
  useEffect(() => {
    if (!lessonData || !audioReady || !audioEngineRef.current || !eventBusRef.current) return;

    const studyEngine = new AudioEngine({ videoElement: videoRef.current });
    studyEngine.setMuted?.(audioEngineRef.current?.isMuted === true);
    studyAudioEngineRef.current = studyEngine;
    // The main transcript and Ask/Study are separate players. Help takes audio
    // ownership until it finishes; a detached transcript replay cannot keep talking.
    const onHelpAudioStart = () => {
      stopTranscriptReplayAudio();
      try { audioEngineRef.current?.pause?.(); } catch {}
    };
    studyEngine.on('start', onHelpAudioStart);
    studyEngine.on('playbackStatus', setHelpPlaybackStatus);
    const openingController = new OpeningActionsController(
      eventBusRef.current,
      audioEngineRef.current,
      {
        phase: currentPhase,
        subject: lessonData.subject || 'math',
        learnerGrade: lessonData.grade || '',
        difficulty: lessonData.difficulty || 'moderate',
        studyAudioEngine: studyEngine,
      }
    );

    openingActionsControllerRef.current = openingController;

    const handleOpeningStart = (data) => {
      const actionType = data?.type || data?.action || null;
      if (actionType === 'ask' || actionType === 'study') beginSonomaHelpHold();
      addEvent(`Opening action start: ${actionType || 'unknown'}`);
      setOpeningActionActive(true);
      setOpeningActionType(actionType);
      setOpeningActionState(openingController.getState() || {});
      setOpeningActionInput('');
      setOpeningActionError('');
      setOpeningActionBusy(false);
    };

    const handleOpeningComplete = (data) => {
      const actionType = data?.type || data?.action || null;
      if (actionType === 'ask' || actionType === 'study') endSonomaHelpHold();
      addEvent(`Opening action complete: ${actionType || 'unknown'}`);
      setOpeningActionActive(false);
      setOpeningActionType(null);
      setOpeningActionState({});
      setOpeningActionInput('');
      setOpeningActionError('');
      setOpeningActionBusy(false);
    };

    const handleOpeningCancel = (data) => {
      const actionType = data?.type || data?.action || null;
      if (actionType === 'ask' || actionType === 'study') endSonomaHelpHold();
      addEvent(`Opening action cancelled: ${actionType || 'unknown'}`);
      setOpeningActionActive(false);
      setOpeningActionType(null);
      setOpeningActionState({});
      setOpeningActionInput('');
      setOpeningActionError('');
      setOpeningActionBusy(false);
    };

    const unsubStart = eventBusRef.current.on('openingActionStart', handleOpeningStart);
    const unsubComplete = eventBusRef.current.on('openingActionComplete', handleOpeningComplete);
    const unsubCancel = eventBusRef.current.on('openingActionCancel', handleOpeningCancel);

    return () => {
      try { unsubStart?.(); } catch {}
      try { unsubComplete?.(); } catch {}
      try { unsubCancel?.(); } catch {}
      try { openingController.destroy(); } catch {}
      studyEngine.off('start', onHelpAudioStart);
      try { studyEngine.stop(); } catch {}
      studyAudioEngineRef.current = null;
      openingActionsControllerRef.current = null;
      setOpeningActionActive(false);
      setOpeningActionType(null);
      setOpeningActionState({});
      setOpeningActionInput('');
      setOpeningActionError('');
      setOpeningActionBusy(false);
    };
  }, [lessonData, audioReady, beginSonomaHelpHold, endSonomaHelpHold, stopTranscriptReplayAudio]);

  useEffect(() => {
    studyAudioEngineRef.current?.setMuted?.(isMuted);
  }, [isMuted, audioReady]);

  useEffect(() => {
    openingActionsControllerRef.current?.setPhase?.(normalizePhaseAlias(currentPhase));
  }, [currentPhase]);

  useEffect(() => {
    if (!showWords) return;
    const phase = normalizePhaseAlias(currentPhase);
    if (!['discussion', 'teaching', 'comprehension', 'exercise', 'worksheet'].includes(phase)) {
      wordsResumeMainAudioRef.current = false;
      setShowWords(false);
    }
  }, [currentPhase, showWords]);

  // If learnerProfile finishes loading after a Q&A phase was entered, initialize that phase and start any pending play timer.
  useEffect(() => {
    if (!learnerProfile) return;
    if (currentPhase === 'comprehension' || currentPhase === 'exercise' || currentPhase === 'worksheet' || currentPhase === 'test') {
      ensurePhaseInitialized(currentPhase);
    }
  }, [learnerProfile, currentPhase]);
  
  // Start discussion phase
  const startDiscussionPhase = () => {
    console.log('[SessionPageV2] startDiscussionPhase called');
    console.log('[SessionPageV2] audioEngineRef.current:', !!audioEngineRef.current);
    console.log('[SessionPageV2] eventBusRef.current:', !!eventBusRef.current);
    
    if (!audioEngineRef.current || !eventBusRef.current) return;

    const lessonTitle = lessonData?.title || lessonId || 'this topic';

    // Get learner name and lesson title
    const learnerName = (typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null) || 'friend';
    
    console.log('[SessionPageV2] Creating DiscussionPhase with learnerName:', learnerName, 'lessonTitle:', lessonTitle);
    
    const isDiscussionResume = resumePhaseRef.current === 'discussion' && transcriptLinesRef.current.length > 0;
    const savedDiscData = snapshotServiceRef.current?.snapshot?.phaseData?.discussion;
    const savedGoalPlan = restoreDiscussionObjectivePlan(isDiscussionResume ? savedDiscData : null);
    // Only credits from the exact saved goal plan can be restored. Legacy snapshots
    // keep their historical indexes for facilitator review, not automatic reassignment.
    discussionCompletedIndicesRef.current = [...savedGoalPlan.completedObjectiveIndices];
    setDiscussionCompletedIndices([...savedGoalPlan.completedObjectiveIndices]);
    setDiscussionRestoreWarning(isDiscussionResume && savedGoalPlan.legacyUnmappedCompletedObjectiveIndices.length
      ? 'Earlier objective credit could not be matched to its original goals. The transcript is retained; review objective fulfillment with your facilitator.'
      : '');
    const savedAwards = isDiscussionResume ? restoreDiscussionAwards(savedDiscData?.objectiveAnnouncements) : [];
    const pendingAwards = savedGoalPlan.objectives.length ? savedAwards : [];
    const unmappedAwards = savedGoalPlan.objectives.length ? [] : savedAwards;
    setDiscussionFacilitatorOverrides(isDiscussionResume ? (savedDiscData?.facilitatorObjectiveOverrides || {}) : {});
    discussionAwardQueueRef.current = pendingAwards;
    discussionAwardVisibleLogRef.current.clear();
    setNewlyCompletedDiscussionObj(pendingAwards[0] || null);
    // Sentence-level resume: present when refreshed mid-overview/vocab (null means chat-level resume)
    const resumeSentenceKey = (isDiscussionResume && typeof savedDiscData?.sentenceKey === 'string' && savedDiscData.sentenceKey)
      ? savedDiscData.sentenceKey
      : null;

    const plannedDuringBaseline = baselineDiscussionPrefetchRef.current;
    baselineDiscussionPrefetchRef.current = null;
    const baselinePrefetch = !isDiscussionResume && plannedDuringBaseline && plannedDuringBaseline.lesson === lessonData &&
      plannedDuringBaseline.executionId === trackedExecutionSessionIdRef.current ? plannedDuringBaseline.task : null;
    if (!baselinePrefetch) plannedDuringBaseline?.task.cancel();
    const phase = new DiscussionPhase({
      baselinePrefetch,
      audioEngine: audioEngineRef.current,
      eventBus: eventBusRef.current,
      learnerName: learnerName,
      lessonTitle: lessonTitle,
      openingGreetingAlreadyPlayed: baselineGreetingPlayedRef.current,
      scriptedGreeting: !isDiscussionResume && freshDiscussionRef.current && !baselineGreetingPlayedRef.current ? SONOMA_SCRIPTED_OPENING : null,
      openingProbe: isDiscussionResume ? null : lessonOpeningProbeRef.current,
      lessonData: instructionalLessonView || lessonData,
      grade: (learnerProfile?.grade || lessonData?.grade || '').toString(),
      // Resume: pass saved conversation history so the overview is skipped
      resumeHistory: isDiscussionResume
        ? transcriptLinesRef.current.map(l => ({ role: l.role, content: l.text, ...(l.kind ? { kind: l.kind } : {}), ...(l.featureId ? { featureId: l.featureId } : {}) }))
        : [],
      resumeObjectives: savedGoalPlan.objectives,
      resumeObjectiveClues: savedGoalPlan.objectiveClues,
      resumeCompletedIndices: isDiscussionResume
        ? savedGoalPlan.completedObjectiveIndices
        : [],
      // Sentence-level resume: replay at the exact sentence that was active on refresh
      resumeSentenceKey: resumeSentenceKey,
      resumeReplyCheckpoint: isDiscussionResume ? savedDiscData?.replyCheckpoint : null,
      resumePendingObjectiveAnnouncements: pendingAwards,
      resumeFacilitatorObjectiveOverrides: isDiscussionResume ? savedDiscData?.facilitatorObjectiveOverrides : null,
      resumeFacilitatorNextPending: isDiscussionResume ? savedDiscData?.facilitatorNextPending : false,
    });
    

    discussionPhaseRef.current = phase;
    setDiscussionSpeechPreparing(false);
    const unsubSpeechPreparing = eventBusRef.current.on('discussionSpeechPreparing', (pending) => {
      if (discussionPhaseRef.current === phase) setDiscussionSpeechPreparing(Boolean(pending));
    });

    // Wire listeners before prefetch: a saved chat can become ready synchronously.
    // Starting prefetch earlier loses the ready event and strands the resumed input.
    console.log('[SessionPageV2] Setting up event listeners');

    let didComplete = false;

    // discussionStateChange — sync DiscussionPhase internal state to React state
    const unsubStateChange = eventBusRef.current.on('discussionStateChange', (data) => {
      const stateMap = {
        'idle':               'idle',
        'prefetching':        'loading',
        'loading-objectives': 'loading',
        'ready':              'ready',
        'playing-overview':   'playing-greeting',
        'playing-vocab':      'playing-vocab',
        'chatting':           'chatting',
        'awaiting-response':  'awaiting-response',
        'playing-reply-feedback': 'playing-reply-feedback',
        'awaiting-next': 'awaiting-next',
        'awaiting-facilitator-next': 'awaiting-facilitator-next',
        'generating-facilitator-next': 'generating-facilitator-next',
        'playing-reply-question': 'playing-reply-question',
        'awaiting-objective-ack': 'awaiting-objective-ack',
        'complete':           'complete',
      };
      setDiscussionState(stateMap[data.state] || data.state);
      setDiscussionObjectivesInfo({
        completed: data.completedObjectives || 0,
        total:     data.totalObjectives     || 0,
      });
      if (Array.isArray(data.objectives))      setDiscussionObjectivesList(data.objectives);
      if (Array.isArray(data.objectiveClues))  setDiscussionObjectiveClues(data.objectiveClues);
      if (Array.isArray(data.completedIndices)) setDiscussionCompletedIndices(data.completedIndices);
      if (data.facilitatorOverrides) setDiscussionFacilitatorOverrides(data.facilitatorOverrides);
      if (data.state === 'ready' && Array.isArray(data.objectives) && data.objectives.length > 0) {
        // Save the goal text and hints that belong to earned indexes. Later resumes
        // can restore this same plan without new generation or introductory TTS.
        void snapshotServiceRef.current?.saveProgress('discussion-objective-plan', {
          phaseOverride: 'discussion',
          objectives: [...data.objectives],
          objectiveClues: [...(data.objectiveClues || [])],
          completedObjectiveIndices: [...(data.completedIndices || [])],
          legacyUnmappedCompletedObjectiveIndices: savedGoalPlan.legacyUnmappedCompletedObjectiveIndices,
          objectiveAnnouncements: pendingAwards,
          legacyUnmappedObjectiveAnnouncements: [...(savedDiscData?.legacyUnmappedObjectiveAnnouncements || []), ...unmappedAwards],
        })?.catch?.(error => console.warn('[SessionPageV2] Unable to save Discussion goal plan:', error));
      }
      // Every prepared Discussion begins automatically, including timeline jumps.
      // The session start and baseline already enforced authorization and ordering.
      if (data.state === 'ready' && currentPhaseRef.current === 'discussion') {
        baselineGreetingPlayedRef.current = false;
        audioEngineRef.current?.initialize().catch(() => {});
        discussionPhaseRef.current?.start();
      }
    });

    // discussionMessage — append each chat turn to the transcript and snap immediately
    const unsubMessage = eventBusRef.current.on('discussionMessage', (data) => {
      if (!['attention_reminder', 'pacing'].includes(data.kind)) sonomaResponseClock.reset();
      appendTranscriptLine({ text: data.text, role: data.role === 'user' ? 'user' : 'assistant', kind: data.kind || null, featureId: data.featureId || null }, { immediate: true });
      // Save completed-objective state alongside each sentence so resume is accurate
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress('discussion-sentence', {
          completedObjectiveIndices: discussionCompletedIndicesRef.current,
          turnCount: (transcriptLinesRef.current?.length ?? 0) + 1,
          // Save the sentence key so sentence-level resume can restart at the right position.
          // Returns null when in chat/awaiting state — indicating chat-level resume instead.
          sentenceKey: discussionPhaseRef.current?.currentSentenceKey ?? null,
          replyCheckpoint: discussionPhaseRef.current?.replyCheckpoint ?? null,
          facilitatorNextPending: discussionPhaseRef.current?.facilitatorNextPending ?? false,
        }).catch(() => {});
      }
    });

    // Persist the exact split-turn position so refresh never discards a pending question.
    const unsubReplyStage = eventBusRef.current.on('discussionReplyStage', (checkpoint) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress('discussion-reply-stage', {
          phaseOverride: 'discussion',
          replyCheckpoint: checkpoint,
        }).catch(() => {});
      }
    });
    // discussionSentenceChange — track current sentence for Repeat/Next UI
    const unsubSentenceChange = eventBusRef.current.on('discussionSentenceChange', (data) => {
      if (!data.waitingForNext) sonomaResponseClock.reset();
      setDiscussionSentenceInfo(data);
      setWordsReminderSpeaking(data.type === 'words-reminder' && !data.waitingForNext);
    });

    // Subscribe to events (capture unsubs so we can cleanly tear down)
    const unsubGreetingPlaying = eventBusRef.current.on('greetingPlaying', (data) => {
      sonomaResponseClock.reset();
      addEvent(`ðŸ‘‹ Playing greeting: "${data.greetingText}"`);
      setDiscussionState('playing-greeting');
      
      // Set timer mode + start the work timer now that discussion has actually begun
      setCurrentTimerMode(prev => ({ ...prev, discussion: 'work' }));
      setTimerRefreshKey(k => k + 1);
      if (timerServiceRef.current) {
        timerServiceRef.current.startWorkPhaseTimer('discussion');
      }
    });
    
    const unsubObjectiveComplete = eventBusRef.current.on('discussionObjectiveComplete', (data) => {
      const queue = queueDiscussionAwards(discussionAwardQueueRef.current, data.newlyCompleted,
        Array.isArray(data.objectives) ? data.objectives : [], data.completedIndices, data.source);
      discussionAwardQueueRef.current = queue;
      setNewlyCompletedDiscussionObj(queue[0] || null);
      // The learner's utterance was snapshotted before the async objective
      // evaluation. Persist newly earned mastery even when the model reply fails.
      if (Array.isArray(data.completedIndices)) {
        discussionCompletedIndicesRef.current = [...data.completedIndices];
        setDiscussionCompletedIndices([...data.completedIndices]);
        if (snapshotServiceRef.current) {
          snapshotServiceRef.current.saveProgress('discussion-objective', {
            phaseOverride: 'discussion',
            completedObjectiveIndices: [...data.completedIndices],
            ...phase.objectivePlan,
            legacyUnmappedCompletedObjectiveIndices: savedGoalPlan.legacyUnmappedCompletedObjectiveIndices,
            objectiveAnnouncements: queue,
            facilitatorObjectiveOverrides: data.facilitatorOverrides || discussionPhaseRef.current?.facilitatorOverrides || {},
            facilitatorNextPending: discussionPhaseRef.current?.facilitatorNextPending ?? false,
            sentenceKey: null,
          }).catch(() => { if (data.source === 'facilitator') setDiscussionOverrideError('The award was recorded but could not be saved. Do not refresh.'); });
        }
      }
    });

    const unsubGreetingComplete = eventBusRef.current.on('greetingComplete', () => {
      addEvent('Overview complete — entering discussion chat');
      setDiscussionState(phase.state === 'reply-unavailable' ? 'reply-unavailable' : phase.state === 'awaiting-objective-ack' ? 'awaiting-objective-ack' : 'chatting');
    });
    
    const unsubLearnerTurnReady = eventBusRef.current.on('learnerTurnReady', (data) => {
      if (data?.phase === 'discussion') startSonomaResponseTurn(data);
    });
    const unsubLearnerTurnEnded = eventBusRef.current.on('learnerTurnEnded', (data) => {
      if (data?.phase === 'discussion') finishSonomaResponseTurn(data);
    });
    const unsubDiscussionComplete = eventBusRef.current.on('discussionComplete', (data) => {
      if (didComplete) return;
      didComplete = true;

      addEvent('Discussion complete - proceeding to exercise');
      clearSonomaResponseTurn('discussion');
      setDiscussionState('complete');

      // Cleanup FIRST to remove discussion audio end listener.
      try { unsubStateChange?.(); } catch {}
      try { unsubMessage?.(); } catch {}
      try { unsubSentenceChange?.(); } catch {}
      try { unsubReplyStage?.(); } catch {}
      try { unsubGreetingPlaying?.(); } catch {}
      try { unsubGreetingComplete?.(); } catch {}
      try { unsubObjectiveComplete?.(); } catch {}
      try { unsubLearnerTurnReady?.(); } catch {}
      try { unsubLearnerTurnEnded?.(); } catch {}
      try { unsubDiscussionComplete?.(); } catch {}
      try { unsubSpeechPreparing?.(); } catch {}
      setDiscussionSpeechPreparing(false);

      try { phase.destroy(); } catch {}
      discussionPhaseRef.current = null;
      
      // Save snapshot
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.savePhaseCompletion('discussion', {
          completed: true
        }).then(() => {
          addEvent('ðŸ’¾ Saved discussion progress');
        }).catch(err => {
          console.error('[SessionPageV2] Save discussion error:', err);
        });
      }
      
      // Notify orchestrator
      if (orchestratorRef.current) {
        orchestratorRef.current.onDiscussionComplete();
      }
    });
    
    // Prefetch after registering listeners. Chat resumes without a sentence
    // checkpoint become ready immediately if their saved goal plan is present.
    freshDiscussionRef.current = false;
    void phase.prefetch();
  };
  
  // Start teaching phase
  const startTeachingPhase = () => {
    if (!teachingControllerRef.current) return;

    // Prepare the optional Teaching content only on entry. prefetchAll() is idempotent — the #prefetchStarted guard prevents double-calls.
    try { teachingControllerRef.current.prefetchAll(); } catch {}

    const savedTeaching = snapshotServiceRef.current?.snapshot?.phaseData?.teaching || null;
    const resumeState = savedTeaching ? {
      stage: savedTeaching.stage,
      sentenceIndex: Number.isFinite(savedTeaching.sentenceIndex) ? savedTeaching.sentenceIndex : 0,
      isInSentenceMode: savedTeaching.isInSentenceMode !== false,
      conceptCompleted: savedTeaching.conceptCompleted === true,
      conceptSentences: Array.isArray(savedTeaching.conceptSentences) ? savedTeaching.conceptSentences : [],
      vocabSentences: Array.isArray(savedTeaching.vocabSentences) ? savedTeaching.vocabSentences : [],
      lectureSentences: Array.isArray(savedTeaching.lectureSentences) ? savedTeaching.lectureSentences : [],
      exampleSentences: Array.isArray(savedTeaching.exampleSentences) ? savedTeaching.exampleSentences : []
    } : null;

    if (resumeState) {
      const total = resumeState.stage === 'examples'
        ? resumeState.exampleSentences.length
        : resumeState.stage === 'concept'
          ? resumeState.conceptSentences.length
          : resumeState.stage === 'lecture'
            ? (resumeState.lectureSentences?.length || 0)
            : resumeState.vocabSentences.length;
      if (resumeState.stage) setTeachingStage(resumeState.stage);
      if (total) setTotalSentences(total);
      setSentenceIndex(Math.max(0, Math.min(resumeState.sentenceIndex || 0, Math.max(0, total - 1))));
      setIsInSentenceMode(resumeState.isInSentenceMode !== false);
    }
    
    // Wire up teaching complete to orchestrator
    const handleTeachingComplete = (data) => {
      addEvent(`ðŸŽ‰ Teaching complete! (${data.vocabCount} vocab, ${data.exampleCount} examples)`);
      setTeachingStage('complete');

      // Discussion work timer spans discussion + teaching (complete it when teaching finishes).
      let discussionOnTime = true;
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('discussion');
        const time = timerServiceRef.current.getWorkPhaseTime('discussion');
        if (time) {
          discussionOnTime = time.onTime;
          setWorkPhaseCompletions(prev => ({
            ...prev,
            discussion: time.onTime
          }));
          setWorkTimeRemaining(prev => ({
            ...prev,
            discussion: time.remaining / 60
          }));
        }
      }
      
      // Save snapshot
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.savePhaseCompletion('teaching', {
          vocabCount: data.vocabCount,
          exampleCount: data.exampleCount
        }).then(() => {
          addEvent('ðŸ’¾ Saved teaching progress');
        }).catch(err => {
          console.error('[SessionPageV2] Save teaching error:', err);
        });
      }
      
      // If play-dependent-on-work is on and discussion timer expired, show overlay before comprehension.
      console.log('[WorkDependent] discussion: dependentOnWork=' + playDependentOnWorkRef.current + ' playTimersEnabled=' + playTimersEnabledRef.current + ' onTime=' + discussionOnTime);
      if (playDependentOnWorkRef.current && playTimersEnabledRef.current && ((sonomaWorkRewardRef.current?.settings?.style !== 'countup' && !discussionOnTime) || nextPlayBreakForfeited(sonomaWorkRewardRef.current, 'discussion'))) {
        workExpiredNextPhaseRef.current = 'comprehension';
        setWorkExpiredNextPhase('comprehension');
        pendingPhaseCompletionRef.current = () => orchestratorRef.current?.onTeachingComplete();
        setShowWorkExpiredSkipPlay(true);
      } else {
        // Notify orchestrator (normal path)
        if (orchestratorRef.current) {
          orchestratorRef.current.onTeachingComplete();
        }
      }
    };
    
    teachingControllerRef.current.on('teachingComplete', handleTeachingComplete);
    teachingControllerRef.current.startTeaching({ autoplayFirstSentence: false, resumeState });
  };
  
  // Start comprehension phase
  const startComprehensionPhase = () => {
    console.log('[SessionPageV2] startComprehensionPhase called');
    console.log('[SessionPageV2] startComprehensionPhase audioEngineRef:', !!audioEngineRef.current);
    if (!audioEngineRef.current || !lessonData) {
      console.log('[SessionPageV2] startComprehensionPhase - guard failed, returning early');
      return false;
    }
    if (!learnerProfile) {
      addEvent('⏸️ Learner not loaded yet - delaying comprehension init');
      return false;
    }

    const forceFresh = timelineJumpForceFreshPhaseRef.current === 'comprehension';

    const snapshot = snapshotServiceRef.current?.snapshot;
    const savedComp = forceFresh ? null : (snapshot?.phaseData?.comprehension || null);
    const savedCompQuestions = !forceFresh && Array.isArray(savedComp?.questions) && savedComp.questions.length ? savedComp.questions : null;
    if (savedCompQuestions && savedCompQuestions.length && (!generatedComprehensionRef.current || !generatedComprehensionRef.current.length)) {
      setGeneratedComprehension(savedCompQuestions);
    }
    const storedCompQuestions = !forceFresh && Array.isArray(generatedComprehensionRef.current) && generatedComprehensionRef.current.length ? generatedComprehensionRef.current : null;
    
    const compTarget = savedCompQuestions ? savedCompQuestions.length : (storedCompQuestions ? storedCompQuestions.length : getLearnerTarget('comprehension'));
    if (!compTarget) return false;
    let questions;
    if (savedCompQuestions) {
      questions = savedCompQuestions;
    } else if (storedCompQuestions) {
      questions = storedCompQuestions;
    } else {
      // Build all phases at once so later phases draw from a non-overlapping pool
      const allSets = buildAllPhaseSets() || {};
      questions = allSets.comprehension || [];
      setGeneratedComprehension(questions);
      setGeneratedExercise(allSets.exercise || []);
      setGeneratedWorksheet(allSets.worksheet || []);
      setGeneratedTest(allSets.test || []);
      persistAssessments(allSets.worksheet, allSets.test, questions, allSets.exercise);
    }
    console.log('[SessionPageV2] startComprehensionPhase built questions:', questions.length);

    const resumeIndex = (!forceFresh && savedComp) ? (savedComp.nextQuestionIndex ?? savedComp.questionIndex ?? 0) : 0;
    const clampedIndex = Math.min(Math.max(resumeIndex, 0), Math.max(questions.length - 1, 0));
    setComprehensionTotalQuestions(questions.length);
    setComprehensionScore(savedComp?.score || 0);
    if (questions[clampedIndex]) {
      setCurrentComprehensionQuestion(questions[clampedIndex]);
    }
    if ((!comprehensionState || comprehensionState === 'idle') && savedComp) {
      setComprehensionState('awaiting-answer');
    }
    
    if (questions.length === 0) {
      // If no comprehension questions, skip to exercise
      addEvent('⚠️ No comprehension questions - skipping to exercise');
      if (orchestratorRef.current) {
        orchestratorRef.current.onComprehensionComplete();
      }
      return false;
    }

    // Persist question order immediately so mid-phase resume has deterministic pools.
    if (snapshotServiceRef.current) {
      snapshotServiceRef.current.saveProgress('comprehension-init', {
        phaseOverride: 'comprehension',
        questions,
        nextQuestionIndex: forceFresh ? 0 : (savedComp?.nextQuestionIndex || 0),
        score: forceFresh ? 0 : (savedComp?.score || 0),
        answers: forceFresh ? [] : (savedComp?.answers || []),
        timerMode: forceFresh ? 'play' : (savedComp?.timerMode || 'play')
      });
    }
    // (All-phase allocation already handled above in the fresh-build branch)
    
    const phase = new ComprehensionPhase({
      audioEngine: audioEngineRef.current,
      eventBus: eventBusRef.current,
      timerService: timerServiceRef.current,
      questions: questions,
      resumeState: (!forceFresh && savedComp) ? {
        questions,
        nextQuestionIndex: savedComp.nextQuestionIndex ?? savedComp.questionIndex ?? 0,
        score: savedComp.score || 0,
        answers: savedComp.answers || [],
        timerMode: savedComp.timerMode || 'work'
      } : null
    });
    
    comprehensionPhaseRef.current = phase;
    
    // Subscribe to state changes
    phase.on('stateChange', (data) => {
      setComprehensionState(data.state);
      if (data.timerMode) {
        setComprehensionTimerMode(data.timerMode);
        if (data.timerMode === 'play' || data.timerMode === 'work') {
          const prevMode = currentTimerModeRef.current?.comprehension ?? null;
          if (prevMode !== data.timerMode) {
            setCurrentTimerMode((prev) => ({ ...prev, comprehension: data.timerMode }));
            setTimerRefreshKey((k) => k + 1);
          }
        }
      }
      if (data.state === 'awaiting-answer') {
        addEvent('â“ Waiting for answer...');
      }
    });

    // Subscribe to question events (required for footer Q&A wiring)
    phase.on('questionStart', (data) => {
      sonomaResponseClock.reset();
      setCurrentComprehensionQuestion(data.question);
      setComprehensionTotalQuestions(data.totalQuestions);
    });

    phase.on('questionReady', (data) => {
      setCurrentComprehensionQuestion(data.question);
      setComprehensionState('awaiting-answer');
      recordEvidenceItemPresented('comprehension', data);
    });

    phase.on('learnerTurnReady', (data) => startSonomaResponseTurn(data));
    phase.on('learnerTurnEnded', (data) => finishSonomaResponseTurn(data));

    phase.on('answerSubmitted', (data) => {
      if (pendingGradeRef.current?.controller === phase && pendingGradeRef.current.phase === 'comprehension') pendingGradeRef.current.recorded = true;
      setComprehensionScore(data.score);
      setComprehensionTotalQuestions(data.totalQuestions);
      setComprehensionAnswer('');
      recordEvidenceAnswerSubmitted('comprehension', data);
    });

    phase.on('hintGiven', (data) => {
      recordEvidenceHintGiven('comprehension', data);
    });

    phase.on('retryRequested', (data) => {
      recordEvidenceRetryRequested('comprehension', data);
    });

    phase.on('answerRevealed', (data) => {
      recordEvidenceAnswerRevealed('comprehension', data);
    });

    phase.on('questionSkipped', (data) => {
      setComprehensionScore(data.score);
      setComprehensionTotalQuestions(data.totalQuestions);
      setComprehensionAnswer('');
    });
    
    phase.on('comprehensionComplete', (data) => {
      clearSonomaResponseTurn('comprehension');
      addEvent(`âœ… Comprehension complete: ${data.answer || '(skipped)'}`);
      setComprehensionState('complete');
      
      // Track work phase completion for golden key
      let comprehensionOnTime = true;
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('comprehension');
        const time = timerServiceRef.current.getWorkPhaseTime('comprehension');
        if (time) {
          comprehensionOnTime = time.onTime;
          setWorkPhaseCompletions(prev => ({
            ...prev,
            comprehension: time.onTime
          }));
          setWorkTimeRemaining(prev => ({
            ...prev,
            comprehension: time.remaining / 60
          }));
        }
      }
      
      // Save snapshot
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.savePhaseCompletion('comprehension', {
          answer: data.answer,
          submitted: !!data.answer
        }).then(() => {
          addEvent('💾 Saved comprehension progress');
        }).catch(err => {
          console.error('[SessionPageV2] Save comprehension error:', err);
        });
      }
      
      // If play-dependent-on-work is on and work timer expired, defer orchestrator
      // and show the skip-play overlay so the learner knows play is skipped.
      console.log('[WorkDependent] comprehension: dependentOnWork=' + playDependentOnWorkRef.current + ' playTimersEnabled=' + playTimersEnabledRef.current + ' onTime=' + comprehensionOnTime);
      if (playDependentOnWorkRef.current && playTimersEnabledRef.current && ((sonomaWorkRewardRef.current?.settings?.style !== 'countup' && !comprehensionOnTime) || nextPlayBreakForfeited(sonomaWorkRewardRef.current, 'comprehension'))) {
        workExpiredNextPhaseRef.current = 'exercise';
        setWorkExpiredNextPhase('exercise');
        pendingPhaseCompletionRef.current = () => orchestratorRef.current?.onComprehensionComplete();
        setShowWorkExpiredSkipPlay(true);
      } else {
        // Notify orchestrator (normal path)
        if (orchestratorRef.current) {
          orchestratorRef.current.onComprehensionComplete();
        }
      }
      
      // Cleanup
      phase.destroy();
      comprehensionPhaseRef.current = null;
    });
    
    phase.on('error', (data) => {
      addEvent(`âŒ Error: ${data.message}`);
    });
    
    phase.on('requestSnapshotSave', (data) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress(data.trigger, data.data);
      }
    });

    // Start play timer at the Begin gate (before Begin is clicked) for play-enabled Q&A phases.
    // Do NOT do this on resume auto-start, and do NOT double-start after timeline jumps.
    const resumeMatch = !!snapshotServiceRef.current?.snapshot && resumePhaseRef.current === 'comprehension';
    const workExpiredAutoStart = workExpiredAutoStartRef.current;
    if (workExpiredAutoStart) workExpiredAutoStartRef.current = false;
    const shouldAutoStart = resumeMatch || !!savedComp || workExpiredAutoStart;
    // The phase starts immediately after initialization. Its controller owns the
    // play timer; there is no longer a separate Begin gate to wait at.
    // Auto-start when resuming into this phase so refreshes do not surface the Begin button.
    if (shouldAutoStart && phase.start) {
      if (playPortionsEnabledRef.current?.comprehension === false) {
        transitionToWorkTimer('comprehension');
        if (workExpiredAutoStart && timerServiceRef.current && timelineJumpTimerStartedRef.current !== 'comprehension') {
          timerServiceRef.current.startWorkPhaseTimer('comprehension');
        }
        phase.start({ skipPlayPortion: true });
        if (workExpiredAutoStart) phase.go?.();
        if (pendingPlayTimersRef.current?.comprehension) {
          delete pendingPlayTimersRef.current.comprehension;
        }
      } else {
        phase.start();
        if (pendingPlayTimersRef.current?.comprehension) {
          // If resuming into work, do not overwrite the restored work timer mode.
          if (savedComp?.timerMode === 'work') {
            delete pendingPlayTimersRef.current.comprehension;
          } else {
            startPhasePlayTimer('comprehension');
            delete pendingPlayTimersRef.current.comprehension;
          }
        }
      }
    }

    // Fresh entries and facilitator timeline jumps start without a Begin click.
    // Resume/work-expiry paths have already started in the branch above.
    if (!shouldAutoStart && phase.start) {
      void handleBeginPhase('comprehension');
    }

    if (forceFresh) {
      timelineJumpForceFreshPhaseRef.current = null;
    }
    return true;
  };
  
  // Start exercise phase
  // Helper: Build question pool from lesson data arrays with 80/20 MC+TF vs SA+FIB blend
  const startExercisePhase = () => {
    console.log('[SessionPageV2] startExercisePhase called');
    console.log('[SessionPageV2] startExercisePhase audioEngineRef:', !!audioEngineRef.current);
    if (!audioEngineRef.current || !lessonData) {
      console.log('[SessionPageV2] startExercisePhase - guard failed, returning early');
      return false;
    }
    if (!learnerProfile) {
      addEvent('⏸️ Learner not loaded yet - delaying exercise init');
      return false;
    }

    const forceFresh = timelineJumpForceFreshPhaseRef.current === 'exercise';

    const snapshot = snapshotServiceRef.current?.snapshot;
    const savedExercise = forceFresh ? null : (snapshot?.phaseData?.exercise || null);
    const savedExerciseQuestions = !forceFresh && Array.isArray(savedExercise?.questions) && savedExercise.questions.length ? savedExercise.questions : null;
    if (savedExerciseQuestions && savedExerciseQuestions.length && (!generatedExerciseRef.current || !generatedExerciseRef.current.length)) {
      setGeneratedExercise(savedExerciseQuestions);
    }
    const storedExerciseQuestions = !forceFresh && Array.isArray(generatedExerciseRef.current) && generatedExerciseRef.current.length ? generatedExerciseRef.current : null;
    
    const exerciseTarget = savedExerciseQuestions ? savedExerciseQuestions.length : (storedExerciseQuestions ? storedExerciseQuestions.length : getLearnerTarget('exercise'));
    if (!exerciseTarget) return false;
    let questions;
    if (savedExerciseQuestions) {
      questions = savedExerciseQuestions;
    } else if (storedExerciseQuestions) {
      questions = storedExerciseQuestions;
    } else {
      const allSets = buildAllPhaseSets() || {};
      questions = allSets.exercise || [];
      setGeneratedExercise(questions);
      if (!generatedComprehensionRef.current?.length) setGeneratedComprehension(allSets.comprehension || []);
      if (!generatedWorksheetRef.current?.length)     setGeneratedWorksheet(allSets.worksheet || []);
      if (!generatedTestRef.current?.length)          setGeneratedTest(allSets.test || []);
      persistAssessments(allSets.worksheet || generatedWorksheetRef.current, allSets.test || generatedTestRef.current, allSets.comprehension || generatedComprehensionRef.current, questions);
    }
    console.log('[SessionPageV2] startExercisePhase built questions:', questions.length);

    const resumeIndex = (!forceFresh && savedExercise) ? (savedExercise.nextQuestionIndex ?? savedExercise.questionIndex ?? 0) : 0;
    const clampedIndex = Math.min(Math.max(resumeIndex, 0), Math.max(questions.length - 1, 0));
    setExerciseTotalQuestions(questions.length);
    setExerciseScore(savedExercise?.score || 0);
    if (questions[clampedIndex]) {
      setCurrentExerciseQuestion(questions[clampedIndex]);
    }
    // State will be set by the phase's own stateChange event on start()
    
    if (questions.length === 0) {
      // If no exercise questions, skip to worksheet
      addEvent('âš ï¸ No exercise questions - skipping to worksheet');
      if (orchestratorRef.current) {
        orchestratorRef.current.onExerciseComplete();
      }
      return false;
    }

    if (snapshotServiceRef.current) {
      snapshotServiceRef.current.saveProgress('exercise-init', {
        phaseOverride: 'exercise',
        questions,
        nextQuestionIndex: forceFresh ? 0 : (savedExercise?.nextQuestionIndex ?? savedExercise?.questionIndex ?? 0),
        score: forceFresh ? 0 : (savedExercise?.score || 0),
        answers: forceFresh ? [] : (savedExercise?.answers || []),
        timerMode: forceFresh ? 'play' : (savedExercise?.timerMode || 'play')
      });
    }
    // (All-phase allocation already handled above in the fresh-build branch)
    
    const learnerName = learnerProfile?.name || (typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null) || 'student';
    const phase = new ExerciseConversationPhase({
      audioEngine: audioEngineRef.current,
      eventBus: eventBusRef.current,
      timerService: timerServiceRef.current,
      questions: questions,
      lessonData: instructionalLessonView || lessonData,
      learnerName: learnerName,
      resumeState: (!forceFresh && savedExercise) ? {
        questions,
        nextQuestionIndex: savedExercise.nextQuestionIndex ?? savedExercise.questionIndex ?? 0,
        score: savedExercise.score || 0,
        answers: savedExercise.answers || [],
        wrongAttempts: savedExercise.wrongAttempts,
        lastAction: savedExercise.lastAction,
        timerMode: savedExercise.timerMode || 'work'
      } : null
    });
    
    exercisePhaseRef.current = phase;
    
    // Subscribe to state changes
    phase.on('stateChange', (data) => {
      setExerciseState(data.state);
      if (typeof data.questionIndex === 'number') {
        setExerciseCurrentQuestionIndex(data.questionIndex);
        if (questions[data.questionIndex]) {
          setCurrentExerciseQuestion(questions[data.questionIndex]);
        }
      }
      if (typeof data.totalQuestions === 'number') {
        setExerciseTotalQuestions(data.totalQuestions);
      }
      if (typeof data.score === 'number') {
        setExerciseScore(data.score);
      }
      if (data.timerMode) {
        setExerciseTimerMode(data.timerMode);
        if (data.timerMode === 'play' || data.timerMode === 'work') {
          const prevMode = currentTimerModeRef.current?.exercise ?? null;
          if (prevMode !== data.timerMode) {
            setCurrentTimerMode((prev) => ({ ...prev, exercise: data.timerMode }));
            setTimerRefreshKey((k) => k + 1);
          }
        }
      }
    });

    phase.on('questionReady', (data) => {
      sonomaResponseClock.reset();
      recordEvidenceItemPresented('exercise', data);
    });

    phase.on('learnerTurnReady', (data) => startSonomaResponseTurn(data));
    phase.on('learnerTurnEnded', (data) => finishSonomaResponseTurn(data));

    phase.on('answerSubmitted', (data) => {
      recordEvidenceAnswerSubmitted('exercise', data);
    });

    phase.on('hintGiven', (data) => {
      recordEvidenceHintGiven('exercise', data);
    });

    phase.on('retryRequested', (data) => {
      recordEvidenceRetryRequested('exercise', data);
    });

    phase.on('answerRevealed', (data) => {
      recordEvidenceAnswerRevealed('exercise', data);
    });
    
    // Conversational exercise messages -> transcript
    setExerciseGradePending(false);
    phase.on('exerciseGradePending', setExerciseGradePending);
    phase.on('exerciseConvMessage', (data) => {
      sonomaResponseClock.reset();
      appendTranscriptLine({ text: data.text, role: data.role === 'user' ? 'user' : 'assistant' }, { immediate: true });
      if (data.role === 'user') {
        setSelectedExerciseAnswer('');
      }
    });
    
    phase.on('exerciseComplete', (data) => {
      clearSonomaResponseTurn('exercise');
      addEvent(`ðŸŽ‰ Exercise complete! Score: ${data.score}/${data.totalQuestions} (${data.percentage}%)`);
      setExerciseState('complete');
      
      // Complete work phase timer
      let exerciseOnTime = true;
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('exercise');
        const time = timerServiceRef.current.getWorkPhaseTime('exercise');
        if (time) {
          exerciseOnTime = time.onTime;
          const status = time.onTime ? 'âœ… On time!' : 'â° Time exceeded';
          if (sonomaWorkRewardRef.current?.settings?.style !== 'countup') addEvent(`Exercise completed in ${time.formatted} ${status}`);
          setWorkPhaseCompletions(prev => ({ ...prev, exercise: time.onTime }));
          setWorkTimeRemaining(prev => ({ ...prev, exercise: time.remaining / 60 }));
        }
      }
      
      // Save snapshot
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.savePhaseCompletion('exercise', {
          score: data.score,
          totalQuestions: data.totalQuestions,
          percentage: data.percentage,
          answers: data.answers
        }).then(() => {
          addEvent('💾 Saved exercise progress');
        }).catch(err => {
          console.error('[SessionPageV2] Save exercise error:', err);
        });
      }
      
      // If play-dependent-on-work is on and work timer expired, defer orchestrator
      console.log('[WorkDependent] exercise: dependentOnWork=' + playDependentOnWorkRef.current + ' playTimersEnabled=' + playTimersEnabledRef.current + ' onTime=' + exerciseOnTime);
      if (playDependentOnWorkRef.current && playTimersEnabledRef.current && ((sonomaWorkRewardRef.current?.settings?.style !== 'countup' && !exerciseOnTime) || nextPlayBreakForfeited(sonomaWorkRewardRef.current, 'exercise'))) {
        workExpiredNextPhaseRef.current = 'worksheet';
        setWorkExpiredNextPhase('worksheet');
        pendingPhaseCompletionRef.current = () => orchestratorRef.current?.onExerciseComplete();
        setShowWorkExpiredSkipPlay(true);
      } else {
        if (orchestratorRef.current) {
          orchestratorRef.current.onExerciseComplete();
        }
      }
      
      // Cleanup
      phase.destroy();
      exercisePhaseRef.current = null;
    });
    phase.on('requestSnapshotSave', (data) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress(data.trigger, data.data);
      }
    });

    // Start play timer at the Begin gate (before Begin is clicked) for play-enabled Q&A phases.
    // Do NOT do this on resume auto-start, and do NOT double-start after timeline jumps.
    const resumeMatch = !!snapshotServiceRef.current?.snapshot && resumePhaseRef.current === 'exercise';
    const workExpiredAutoStart = workExpiredAutoStartRef.current;
    if (workExpiredAutoStart) workExpiredAutoStartRef.current = false;
    const shouldAutoStart = resumeMatch || !!savedExercise || workExpiredAutoStart;
    // The phase starts immediately after initialization. Its controller owns the
    // play timer; there is no longer a separate Begin gate to wait at.
    // Auto-start when resuming into this phase so refreshes do not surface the Begin button.
    if (shouldAutoStart && phase.start) {
      if (playPortionsEnabledRef.current?.exercise === false) {
        transitionToWorkTimer('exercise');
        if (workExpiredAutoStart && timerServiceRef.current && timelineJumpTimerStartedRef.current !== 'exercise') {
          timerServiceRef.current.startWorkPhaseTimer('exercise');
        }
        phase.start({ skipPlayPortion: true });
        if (workExpiredAutoStart) phase.go?.();
        if (pendingPlayTimersRef.current?.exercise) {
          delete pendingPlayTimersRef.current.exercise;
        }
      } else {
        phase.start();
        if (pendingPlayTimersRef.current?.exercise) {
          if (savedExercise?.timerMode === 'work') {
            delete pendingPlayTimersRef.current.exercise;
          } else {
            startPhasePlayTimer('exercise');
            delete pendingPlayTimersRef.current.exercise;
          }
        }
      }
    }

    // Fresh entries and facilitator timeline jumps start without a Begin click.
    // Resume/work-expiry paths have already started in the branch above.
    if (!shouldAutoStart && phase.start) {
      void handleBeginPhase('exercise');
    }

    if (forceFresh) {
      timelineJumpForceFreshPhaseRef.current = null;
    }
    return true;
  };
  
  // Start worksheet phase
  const startWorksheetPhase = () => {
    console.log('[SessionPageV2] startWorksheetPhase called');
    console.log('[SessionPageV2] startWorksheetPhase audioEngineRef:', !!audioEngineRef.current);
    if (!audioEngineRef.current || !lessonData) {
      console.log('[SessionPageV2] startWorksheetPhase - guard failed, returning early');
      return false;
    }
    if (!learnerProfile) {
      addEvent('⏸️ Learner not loaded yet - delaying worksheet init');
      return false;
    }

    const forceFresh = timelineJumpForceFreshPhaseRef.current === 'worksheet';

    const snapshot = snapshotServiceRef.current?.snapshot;
    const savedWorksheet = forceFresh ? null : (snapshot?.phaseData?.worksheet || null);
    const savedWorksheetQuestions = !forceFresh && Array.isArray(savedWorksheet?.questions) && savedWorksheet.questions.length ? savedWorksheet.questions : null;
    if (savedWorksheetQuestions && savedWorksheetQuestions.length && (!generatedWorksheetRef.current || !generatedWorksheetRef.current.length)) {
      setGeneratedWorksheet(savedWorksheetQuestions);
    }

    let questions = savedWorksheetQuestions || generatedWorksheetRef.current || [];
    if (!questions.length) {
      const allSets = buildAllPhaseSets() || {};
      questions = allSets.worksheet || [];
      if (questions.length) {
        setGeneratedWorksheet(questions);
        if (!generatedComprehensionRef.current?.length) setGeneratedComprehension(allSets.comprehension || []);
        if (!generatedExerciseRef.current?.length)      setGeneratedExercise(allSets.exercise || []);
        if (!generatedTestRef.current?.length)          setGeneratedTest(allSets.test || []);
        persistAssessments(questions, allSets.test || generatedTestRef.current, allSets.comprehension || generatedComprehensionRef.current, allSets.exercise || generatedExerciseRef.current);
      }
    }

    const worksheetTarget = questions.length || getLearnerTarget('worksheet');
    if (!worksheetTarget) return false;
    console.log('[SessionPageV2] startWorksheetPhase built questions:', questions.length);

    const resumeIndex = (!forceFresh && savedWorksheet) ? (savedWorksheet.nextQuestionIndex ?? savedWorksheet.questionIndex ?? 0) : 0;
    const clampedIndex = Math.min(Math.max(resumeIndex, 0), Math.max(questions.length - 1, 0));
    setWorksheetTotalQuestions(questions.length);
    setWorksheetScore(savedWorksheet?.score || 0);
    if (questions[clampedIndex]) {
      setCurrentWorksheetQuestion(questions[clampedIndex]);
    }
    if ((!worksheetState || worksheetState === 'idle') && savedWorksheet) {
      setWorksheetState('awaiting-answer');
    }
    
    if (questions.length === 0) {
      // If no worksheet questions, skip to test
      addEvent('âš ï¸ No worksheet questions - skipping to test');
      if (orchestratorRef.current) {
        orchestratorRef.current.onWorksheetComplete();
      }
      return false;
    }

    if (snapshotServiceRef.current) {
      snapshotServiceRef.current.saveProgress('worksheet-init', {
        phaseOverride: 'worksheet',
        questions,
        nextQuestionIndex: forceFresh ? 0 : (savedWorksheet?.nextQuestionIndex ?? savedWorksheet?.questionIndex ?? 0),
        score: forceFresh ? 0 : (savedWorksheet?.score || 0),
        answers: forceFresh ? [] : (savedWorksheet?.answers || []),
        timerMode: forceFresh ? 'play' : (savedWorksheet?.timerMode || 'play'),
        awaitingWriting: !forceFresh && savedWorksheet?.awaitingWriting === true
      });
    }
    
    const phase = new WorksheetPhase({
      audioEngine: audioEngineRef.current,
      eventBus: eventBusRef.current,
      timerService: timerServiceRef.current,
      questions: questions,
      resumeState: (!forceFresh && savedWorksheet) ? {
        questions,
        nextQuestionIndex: savedWorksheet.nextQuestionIndex ?? savedWorksheet.questionIndex ?? 0,
        score: savedWorksheet.score || 0,
        answers: savedWorksheet.answers || [],
        timerMode: savedWorksheet.timerMode || 'work',
        awaitingWriting: savedWorksheet.awaitingWriting === true
      } : null
    });
    
    worksheetPhaseRef.current = phase;
    
    // Subscribe to state changes
    phase.on('stateChange', (data) => {
      setWorksheetState(data.state);
      if (data.timerMode) {
        setWorksheetTimerMode(data.timerMode);
        if (data.timerMode === 'play' || data.timerMode === 'work') {
          const prevMode = currentTimerModeRef.current?.worksheet ?? null;
          if (prevMode !== data.timerMode) {
            setCurrentTimerMode((prev) => ({ ...prev, worksheet: data.timerMode }));
            setTimerRefreshKey((k) => k + 1);
          }
        }
      }
    });
    
    // Subscribe to question events
    phase.on('questionStart', (data) => {
      sonomaResponseClock.reset();
      addEvent(`ðŸ“ Worksheet ${data.questionIndex + 1}/${data.totalQuestions}`);
      setCurrentWorksheetQuestion(data.question);
      setWorksheetTotalQuestions(data.totalQuestions);
      setLastWorksheetFeedback(null);
    });
    
    phase.on('writingPrompt', (data) => {
      sonomaKeyboard.close();
      sonomaResponseClock.reset();
      appendTranscriptLine({ text: data.text || SONOMA_PAPER_WRITING_PROMPT, role: 'assistant', phase: 'worksheet' }, { immediate: true });
    });

    phase.on('questionReady', (data) => {
      setWorksheetState('awaiting-answer');
      addEvent('â“ Fill in the blank...');
      recordEvidenceItemPresented('worksheet', data);
    });

    phase.on('learnerTurnReady', (data) => startSonomaResponseTurn(data));
    phase.on('learnerTurnEnded', (data) => finishSonomaResponseTurn(data));
    
    phase.on('answerSubmitted', (data) => {
      if (pendingGradeRef.current?.controller === phase && pendingGradeRef.current.phase === 'worksheet') pendingGradeRef.current.recorded = true;
      const result = data.isCorrect ? 'âœ… Correct!' : `âŒ Incorrect - Answer: ${data.correctAnswer}`;
      addEvent(`${result} (Score: ${data.score}/${data.totalQuestions})`);
      setWorksheetScore(data.score);
      setWorksheetAnswer('');
      setLastWorksheetFeedback({
        isCorrect: data.isCorrect,
        correctAnswer: data.correctAnswer
      });
      recordEvidenceAnswerSubmitted('worksheet', data);
    });

    phase.on('hintGiven', (data) => {
      recordEvidenceHintGiven('worksheet', data);
    });

    phase.on('retryRequested', (data) => {
      recordEvidenceRetryRequested('worksheet', data);
    });

    phase.on('answerRevealed', (data) => {
      recordEvidenceAnswerRevealed('worksheet', data);
    });
    
    phase.on('questionSkipped', (data) => {
      addEvent(`â­ï¸ Skipped - Answer: ${data.correctAnswer} (Score: ${data.score}/${data.totalQuestions})`);
      setWorksheetAnswer('');
      setLastWorksheetFeedback({
        isCorrect: false,
        correctAnswer: data.correctAnswer
      });
    });
    
    phase.on('worksheetComplete', (data) => {
      clearSonomaResponseTurn('worksheet');
      addEvent(`ðŸŽ‰ Worksheet complete! Score: ${data.score}/${data.totalQuestions} (${data.percentage}%)`);
      setWorksheetState('complete');
      
      // Complete work phase timer
      let worksheetOnTime = true;
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('worksheet');
        const time = timerServiceRef.current.getWorkPhaseTime('worksheet');
        if (time) {
          worksheetOnTime = time.onTime;
          const status = time.onTime ? 'âœ… On time!' : 'â° Time exceeded';
          if (sonomaWorkRewardRef.current?.settings?.style !== 'countup') addEvent(`â±ï¸ Worksheet completed in ${time.formatted} ${status}`);
          setWorkPhaseCompletions(prev => ({ ...prev, worksheet: time.onTime }));
          setWorkTimeRemaining(prev => ({ ...prev, worksheet: time.remaining / 60 }));
        }
      }
      
      // Save snapshot
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.savePhaseCompletion('worksheet', {
          score: data.score,
          totalQuestions: data.totalQuestions,
          percentage: data.percentage,
          answers: data.answers
        }).then(() => {
          addEvent('💾 Saved worksheet progress');
        }).catch(err => {
          console.error('[SessionPageV2] Save worksheet error:', err);
        });
      }
      
      // If play-dependent-on-work is on and work timer expired, defer orchestrator
      console.log('[WorkDependent] worksheet: dependentOnWork=' + playDependentOnWorkRef.current + ' playTimersEnabled=' + playTimersEnabledRef.current + ' onTime=' + worksheetOnTime);
      if (playDependentOnWorkRef.current && playTimersEnabledRef.current && ((sonomaWorkRewardRef.current?.settings?.style !== 'countup' && !worksheetOnTime) || nextPlayBreakForfeited(sonomaWorkRewardRef.current, 'worksheet'))) {
        workExpiredNextPhaseRef.current = 'test';
        setWorkExpiredNextPhase('test');
        pendingPhaseCompletionRef.current = () => orchestratorRef.current?.onWorksheetComplete();
        setShowWorkExpiredSkipPlay(true);
      } else {
        if (orchestratorRef.current) {
          orchestratorRef.current.onWorksheetComplete();
        }
      }
      
      // Cleanup
      phase.destroy();
      worksheetPhaseRef.current = null;
    });
    phase.on('requestSnapshotSave', (data) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress(data.trigger, data.data);
      }

    });
    // Do NOT do this on resume auto-start, and do NOT double-start after timeline jumps.
    const resumeMatch = !!snapshotServiceRef.current?.snapshot && resumePhaseRef.current === 'worksheet';
    const workExpiredAutoStart = workExpiredAutoStartRef.current;
    if (workExpiredAutoStart) workExpiredAutoStartRef.current = false;
    const shouldAutoStart = resumeMatch || !!savedWorksheet || workExpiredAutoStart;
    // The phase starts immediately after initialization. Its controller owns the
    // play timer; there is no longer a separate Begin gate to wait at.
    // Auto-start when resuming into this phase so refreshes do not surface the Begin button.
    if (shouldAutoStart && phase.start) {
      if (playPortionsEnabledRef.current?.worksheet === false) {
        transitionToWorkTimer('worksheet');
        if (workExpiredAutoStart && timerServiceRef.current && timelineJumpTimerStartedRef.current !== 'worksheet') {
          timerServiceRef.current.startWorkPhaseTimer('worksheet');
        }
        phase.start({ skipPlayPortion: true });
        if (workExpiredAutoStart) phase.go?.();
        if (pendingPlayTimersRef.current?.worksheet) {
          delete pendingPlayTimersRef.current.worksheet;
        }
      } else {
        phase.start();
        if (pendingPlayTimersRef.current?.worksheet) {
          if (savedWorksheet?.timerMode === 'work') {
            delete pendingPlayTimersRef.current.worksheet;
          } else {
            startPhasePlayTimer('worksheet');
            delete pendingPlayTimersRef.current.worksheet;
          }
        }
      }
    }

    // Fresh entries and facilitator timeline jumps start without a Begin click.
    // Resume/work-expiry paths have already started in the branch above.
    if (!shouldAutoStart && phase.start) {
      void handleBeginPhase('worksheet');
    }

    if (forceFresh) {
      timelineJumpForceFreshPhaseRef.current = null;
    }
    return true;
  };
  
  // Start test phase
  const startTestPhase = () => {
    console.log('[SessionPageV2] startTestPhase called');
    console.log('[SessionPageV2] startTestPhase audioEngineRef:', !!audioEngineRef.current);
    if (!audioEngineRef.current || !lessonData) {
      console.log('[SessionPageV2] startTestPhase - guard failed, returning early');
      return false;
    }

    if (askExitSpeechLockRef.current) {
      console.warn('[SessionPageV2] startTestPhase blocked while Ask exit reminder is speaking');
      return false;
    }
    if (testPhaseRef.current) {
      try {
        testPhaseRef.current.destroy();
      } catch (err) {
        console.warn('[SessionPageV2] Existing TestPhase destroy failed:', err);
      }
      testPhaseRef.current = null;
    }

    stopAudioSafe({ force: true });
    if (!learnerProfile) {
      addEvent('⏸️ Learner not loaded yet - delaying test init');
      return false;
    }

    const forceFresh = false; // test deck should persist unless explicitly refreshed

    const snapshot = snapshotServiceRef.current?.snapshot;
    const savedTest = snapshot?.phaseData?.test || null;
    const savedTestQuestions = Array.isArray(savedTest?.questions) && savedTest.questions.length ? savedTest.questions : null;
    if (savedTestQuestions && (!generatedTestRef.current || !generatedTestRef.current.length)) {
      setGeneratedTest(savedTestQuestions);
    }

    // Prefer saved deck, then cached generation; rebuild only when none exist.
    let questions = savedTestQuestions || generatedTestRef.current || [];
    if (!questions.length) {
      const allSets = buildAllPhaseSets() || {};
      questions = allSets.test || [];
      if (questions.length) {
        setGeneratedTest(questions);
        if (!generatedComprehensionRef.current?.length) setGeneratedComprehension(allSets.comprehension || []);
        if (!generatedExerciseRef.current?.length)      setGeneratedExercise(allSets.exercise || []);
        if (!generatedWorksheetRef.current?.length)     setGeneratedWorksheet(allSets.worksheet || []);
        persistAssessments(allSets.worksheet || generatedWorksheetRef.current, questions, allSets.comprehension || generatedComprehensionRef.current, allSets.exercise || generatedExerciseRef.current);
      }
    }

    // Trim deck to the learner target so completion enters review after the expected count.
    const targetCount = getLearnerTarget('test') || questions.length;
    const maxQuestions = targetCount > 0 ? targetCount : questions.length;
    if (maxQuestions && questions.length > maxQuestions) {
      questions = questions.slice(0, maxQuestions);
    }

    const testTarget = questions.length;
    if (!testTarget) return false;
    console.log('[SessionPageV2] startTestPhase built questions:', questions.length);
    masteryAssistanceByExposureRef.current = new Map();
    masteryPriorNeedsRecoveryRef.current = false;
    masteryUsedIdentityKeysRef.current = new Set();
    const phaseSetsForMastery = buildAllPhaseSets() || {};
    void prepareMasteryEligibility(questions, phaseSetsForMastery);

    const resumeIndex = savedTest ? (savedTest.nextQuestionIndex ?? savedTest.questionIndex ?? 0) : 0;
    const clampedIndex = Math.min(Math.max(resumeIndex, 0), Math.max(questions.length - 1, 0));
    setTestTotalQuestions(questions.length);
    setTestScore(savedTest?.score || 0);
    setTestQuestionIndex(clampedIndex);
    if (questions[clampedIndex]) {
      setCurrentTestQuestion(questions[clampedIndex]);
    }
    // Only restore state if NOT a timeline jump - timeline jumps should always show Begin button
    const isTimelineJump = timelineJumpInProgressRef.current;
    if ((!testState || testState === 'idle') && savedTest && !isTimelineJump) {
      setTestState('awaiting-answer');
    }
    
    if (questions.length === 0) {
      // If no test questions, skip to closing
      addEvent('âš ï¸ No test questions - skipping to closing');
      if (orchestratorRef.current) {
        orchestratorRef.current.onTestComplete();
      }
      return false;
    }
    
    const restoreNextIndex = Math.min(savedTest?.nextQuestionIndex ?? savedTest?.questionIndex ?? 0, questions.length);
    const restoreAnswers = (Array.isArray(savedTest?.answers) ? savedTest.answers : []).slice(0, questions.length);
    const restoreReviewIndex = Math.min(savedTest?.reviewIndex || 0, restoreAnswers.length);

    if (snapshotServiceRef.current) {
      snapshotServiceRef.current.saveProgress('test-init', {
        phaseOverride: 'test',
        questions,
        nextQuestionIndex: restoreNextIndex,
        score: forceFresh ? 0 : (savedTest?.score || 0),
        answers: restoreAnswers,
        timerMode: forceFresh ? 'play' : (savedTest?.timerMode || 'play'),
        reviewIndex: restoreReviewIndex,
        awaitingWriting: savedTest?.awaitingWriting === true
      });
    }

    const phase = new TestPhase({
      audioEngine: audioEngineRef.current,
      eventBus: eventBusRef.current,
      timerService: timerServiceRef.current,
      questions: questions,
      resumeState: savedTest ? {
        questions,
        nextQuestionIndex: restoreNextIndex,
        score: savedTest.score || 0,
        answers: restoreAnswers,
        timerMode: savedTest.timerMode || 'work',
        reviewIndex: restoreReviewIndex,
        awaitingWriting: savedTest.awaitingWriting === true
      } : null
    });
    
    testPhaseRef.current = phase;
    
    // Subscribe to state changes
    phase.on('stateChange', (data) => {
      setTestState(data.state);
      if (data.timerMode) {
        setTestTimerMode(data.timerMode);
        if (data.timerMode === 'play' || data.timerMode === 'work') {
          const prevMode = currentTimerModeRef.current?.test ?? null;
          if (prevMode !== data.timerMode) {
            setCurrentTimerMode((prev) => ({ ...prev, test: data.timerMode }));
            setTimerRefreshKey((k) => k + 1);
          }
        }
      }
    });
    
    // Subscribe to test events
    phase.on('questionStart', (data) => {
      sonomaResponseClock.reset();
      addEvent(`ðŸ“ Test Question ${data.questionIndex + 1}/${data.totalQuestions}`);
      setCurrentTestQuestion(data.question);
      setTestQuestionIndex(data.questionIndex);
      setTestTotalQuestions(data.totalQuestions);
      setTestAnswer('');
    });
    
    phase.on('writingPrompt', (data) => {
      sonomaKeyboard.close();
      sonomaResponseClock.reset();
      appendTranscriptLine({ text: data.text || SONOMA_PAPER_WRITING_PROMPT, role: 'assistant', phase: 'test' }, { immediate: true });
    });

    phase.on('questionReady', (data) => {
      setTestState('awaiting-answer');
      addEvent('â“ Answer the test question...');
      recordEvidenceItemPresented('test', data);
    });

    phase.on('learnerTurnReady', (data) => startSonomaResponseTurn(data));
    phase.on('learnerTurnEnded', (data) => finishSonomaResponseTurn(data));
    
    phase.on('answerSubmitted', (data) => {
      if (pendingGradeRef.current?.controller === phase && pendingGradeRef.current.phase === 'test') pendingGradeRef.current.recorded = true;
      const label = data.judgmentStatus === 'partial' ? 'Partially correct'
        : data.judgmentStatus === 'ungraded' ? 'Grading pending'
        : data.isCorrect ? 'Correct!' : 'Incorrect';
      addEvent(`${label} (Points: ${data.score}/${data.totalQuestions})`);
      setTestScore(data.score);
      setTestAnswer('');
      recordEvidenceAnswerSubmitted('test', data);
      recordMasteryCheckResult('test', data);
    });

    phase.on('answerRevealed', (data) => {
      recordEvidenceAnswerRevealed('test', data);
    });
    
    phase.on('questionSkipped', (data) => {
      addEvent(`â­ï¸ Skipped (Score: ${data.score}/${data.totalQuestions})`);
      setTestAnswer('');
      recordEvidenceAnswerSubmitted('test', data);
      recordMasteryCheckResult('test', data);
    });
    
    phase.on('testQuestionsComplete', (data) => {
      console.log('[SessionPageV2] testQuestionsComplete event received:', data);
      addEvent(data.percentage == null ? 'Test answers recorded. Grade pending review.' : `Test questions done! ${data.score}/${data.totalQuestions} points (${data.percentage}%)`);
      testGradeRef.current = data;
      setTestGrade(data);
      console.log('[SessionPageV2] Setting testState to reviewing');
      setTestState('reviewing');
      
      // Prefetch congrats TTS for fast Complete Lesson response
      const congratsText = 'Great job completing the lesson!';
      fetchTTS(congratsText).then(audioBase64 => {
        if (audioBase64) setCongratsTtsUrl(audioBase64);
      }).catch(err => {
        console.warn('[SessionPageV2] Failed to prefetch congrats TTS:', err);
      });
      
      // Complete work phase timer when entering review
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('test');
        const time = timerServiceRef.current.getWorkPhaseTime('test');
        if (time) {
          const status = time.onTime ? 'âœ… On time!' : 'â° Time exceeded';
          if (sonomaWorkRewardRef.current?.settings?.style !== 'countup') addEvent(`â±ï¸ Test completed in ${time.formatted} ${status}`);
          setWorkPhaseCompletions(prev => ({ ...prev, test: time.onTime }));
          setWorkTimeRemaining(prev => ({ ...prev, test: time.remaining / 60 }));
        }
        
        const goldenKey = timerServiceRef.current.getGoldenKeyStatus();
        if (sonomaWorkRewardRef.current?.settings?.style !== 'countup' && goldenKey.eligible) {
          addEvent('Golden Key Earned! 3 on-time completions!');
        }
      }
    });
    // Resuming an already-answered Test enters review without re-emitting
    // testQuestionsComplete. Restore the identical score and item judgments.
    phase.on('reviewStart', () => {
      const restored = phase.getResults();
      testGradeRef.current = restored;
      setTestGrade(restored);
      setTestState('reviewing');
    });
    phase.on('reviewQuestion', (data) => {
      console.log('[SessionPageV2] reviewQuestion event received:', data);
      setTestReviewAnswer(data.answer);
      setTestReviewIndex(data.reviewIndex);
      addEvent(`ðŸ“– Review ${data.reviewIndex + 1}/${data.totalReviews}`);
    });
    
    phase.on('testComplete', async (data) => {
      testGradeRef.current = data;
      setTestGrade(data);
      clearSonomaResponseTurn('test');
      addEvent(data.percentage == null ? 'Test complete. Grade pending review.' : `Test complete. Final grade: ${data.grade} (${data.percentage}%)`);
      setTestState('complete');
      
      // Complete work phase timer
      if (timerServiceRef.current) {
        timerServiceRef.current.completeWorkPhaseTimer('test');
        const time = timerServiceRef.current.getWorkPhaseTime('test');
        if (time) {
          const status = time.onTime ? 'âœ… On time!' : 'â° Time exceeded';
          if (sonomaWorkRewardRef.current?.settings?.style !== 'countup') addEvent(`â±ï¸ Test completed in ${time.formatted} ${status}`);
          setWorkPhaseCompletions(prev => ({ ...prev, test: time.onTime }));
          setWorkTimeRemaining(prev => ({ ...prev, test: time.remaining / 60 }));
        }
        
        // Check golden key status
        const goldenKey = timerServiceRef.current.getGoldenKeyStatus();
        if (sonomaWorkRewardRef.current?.settings?.style !== 'countup' && goldenKey.eligible) {
          addEvent('ðŸ”‘ Golden Key Earned! 3 on-time completions!');
        }
      }
      
      // Allow Closing even if the final snapshot request stalls.
      // Each preceding answer has already requested its own checkpoint.
      if (snapshotServiceRef.current) {
        let saveTimeoutId = null;
        try {
          const saved = await Promise.race([
            snapshotServiceRef.current.savePhaseCompletion('test', {
              score: data.score, totalQuestions: data.totalQuestions,
              percentage: data.percentage, grade: data.grade, answers: data.answers,
            }),
            new Promise(resolve => {
              saveTimeoutId = setTimeout(() => resolve(null), 5000);
            }),
          ]);
          if (saved && saved.success !== false) addEvent('Saved Test result.');
          else console.warn('[SessionPageV2] Final Test snapshot pending or unavailable; continuing with recorded evidence.');
        } catch (error) {
          console.warn('[SessionPageV2] Test snapshot save failed; the lesson can still complete.', error);
        } finally {
          if (saveTimeoutId != null) clearTimeout(saveTimeoutId);
        }
      }
      
      // Notify orchestrator
      if (orchestratorRef.current) {
        orchestratorRef.current.onTestComplete();
      }
      
      // Cleanup
      phase.destroy();
      testPhaseRef.current = null;
    });
    
    phase.on('requestSnapshotSave', (data) => {
      if (snapshotServiceRef.current) {
        snapshotServiceRef.current.saveProgress(data.trigger, data.data);
      }
    });

    // Start play timer at the Begin gate (before Begin is clicked) for play-enabled Q&A phases.
    // Do NOT do this on resume auto-start, and do NOT double-start after timeline jumps.
    const resumeMatch = !!snapshotServiceRef.current?.snapshot && resumePhaseRef.current === 'test';
    const workExpiredAutoStart = workExpiredAutoStartRef.current;
    if (workExpiredAutoStart) workExpiredAutoStartRef.current = false;
    const shouldAutoStart = !isTimelineJump && (resumeMatch || !!savedTest || workExpiredAutoStart);
    // The phase starts immediately after initialization. Its controller owns the
    // play timer; there is no longer a separate Begin gate to wait at.
    // Auto-start only when resuming into this phase so refreshes do not surface the Begin button.
    // Timeline jumps start a fresh Test phase rather than reusing the saved Test.
    if (shouldAutoStart && phase.start) {
      if (playPortionsEnabledRef.current?.test === false) {
        transitionToWorkTimer('test');
        if (workExpiredAutoStart && timerServiceRef.current && timelineJumpTimerStartedRef.current !== 'test') {
          timerServiceRef.current.startWorkPhaseTimer('test');
        }
        phase.start({ skipPlayPortion: true });
        if (workExpiredAutoStart) phase.go?.();
        if (pendingPlayTimersRef.current?.test) {
          delete pendingPlayTimersRef.current.test;
        }
      } else {
        phase.start();
        if (pendingPlayTimersRef.current?.test) {
          if (savedTest?.timerMode === 'work') {
            delete pendingPlayTimersRef.current.test;
          } else {
            startPhasePlayTimer('test');
            delete pendingPlayTimersRef.current.test;
          }
        }
      }
    }

    // Fresh entries and facilitator timeline jumps start without a Begin click.
    // Resume/work-expiry paths have already started in the branch above.
    if (!shouldAutoStart && phase.start) {
      void handleBeginPhase('test');
    }

    if (forceFresh) {
      timelineJumpForceFreshPhaseRef.current = null;
    }
    return true;
  };

  // Ensure a phase instance exists (e.g., when learner loads after phaseChange fired).
  const ensurePhaseInitialized = (phaseName) => {
    const refMap = {
      comprehension: comprehensionPhaseRef,
      exercise: exercisePhaseRef,
      worksheet: worksheetPhaseRef,
      test: testPhaseRef
    };
    const startMap = {
      comprehension: startComprehensionPhase,
      exercise: startExercisePhase,
      worksheet: startWorksheetPhase,
      test: startTestPhase
    };

    const ref = refMap[phaseName];
    const starter = startMap[phaseName];
    if (!ref || !starter) return false;
    if (phaseName === 'test' && testRephraseRequestRef.current) return false;
    if (ref.current) return true;
    if (!learnerProfile) return false;

    const started = starter();
    if (started && pendingPlayTimersRef.current?.[phaseName]) {
      startPhasePlayTimer(phaseName);
      delete pendingPlayTimersRef.current[phaseName];
    }
    return started;
  };
  
  // Start closing phase
  const startClosingPhase = () => {
    if (!audioEngineRef.current || !lessonData) return;
    
    const phase = new ClosingPhase({
      audioEngine: audioEngineRef.current,
      lessonTitle: lessonData.title || 'this lesson'
    });
    
    closingPhaseRef.current = phase;
    
    // Subscribe to state changes
    phase.on('stateChange', (data) => {
      setClosingState(data.state);
      setClosingMessage(data.message);
      if (data.state === 'playing') {
        addEvent(`ðŸ’¬ Closing: ${data.message}`);
      }
    });
    
    phase.on('closingComplete', (data) => {
      addEvent('âœ… Closing complete');
      setClosingState('complete');
      
      // Notify orchestrator
      if (orchestratorRef.current) {
        orchestratorRef.current.onClosingComplete();
      }
      
      // Cleanup
      phase.destroy();
      closingPhaseRef.current = null;
    });
    
    // Auto-start closing phase (no Begin button needed for farewell)
    // If we just played the "Complete Lesson" congrats message, wait for it to finish.
    if (deferClosingStartUntilAudioEndRef.current && audioEngineRef.current) {
      const engine = audioEngineRef.current;
      
      let started = false;
      const onEnd = (data) => {
        // Only start farewell when congrats audio actually completes
        if (started || !data.completed) return;
        started = true;
        try { engine.off?.('end', onEnd); } catch {}
        deferClosingStartUntilAudioEndRef.current = false;
        // Small delay to ensure clean transition
        setTimeout(() => {
          try { phase.start(); } catch {}
        }, 100);
      };

      try {
        engine.on?.('end', onEnd);
      } catch {
        // If we cannot subscribe, fall back to delayed start.
        deferClosingStartUntilAudioEndRef.current = false;
        setTimeout(() => phase.start(), 500);
      }
      return;
    }

    phase.start();
  };
  
  // Handle keyboard hotkeys
  const handleHotkey = (data) => {
    if (openingActionActiveRef.current || showWordsRef.current) return;
    const { action, phase, key } = data;
    
    addEvent(`âŒ¨ï¸ Hotkey: ${key} (${action})`);
    
    // Handle phase-specific actions
    if (action === 'skip') {
      if (phase === 'teaching') {
        skipSentence();
      } else if (phase === 'discussion') {
        skipDiscussion();
      } else if (phase === 'comprehension') {
        skipComprehension();
      } else if (phase === 'exercise') {
        skipExerciseQuestion();
      } else if (phase === 'worksheet') {
        skipWorksheetQuestion();
      } else if (phase === 'test') {
        skipTestQuestion();
      }
    } else if (action === 'repeat' && phase === 'teaching') {
      repeatSentence();
    } else if (action === 'next' && phase === 'teaching') {
      nextSentence();
    } else if (action === 'pause') {
      // Toggle pause/resume
      if (audioEngineRef.current) {
        const state = audioEngineRef.current.state;
        if (state === 'playing') {
          pauseAudio();
        } else if (state === 'paused') {
          resumeAudio();
        }
      }
    } else if (action === 'stop') {
      stopAudio();
    }
  };

  const beginInstruction = useCallback(async (target = null) => {
    // Normal Discussion flows directly to Exercise. Teaching prepares only on entry.
    if (target && target !== 'idle') {
      try {
        masteryEvidenceSkipNextPhaseTransitionRef.current = true;
        await orchestratorRef.current.startSession({ startPhase: target });
      } catch (e) {
        console.warn('[SessionPageV2] Resume startSession(startPhase) failed; starting fresh:', e);
        masteryEvidenceSkipNextPhaseTransitionRef.current = false;
        await orchestratorRef.current.startSession();
      }
    } else {
      masteryEvidenceSkipNextPhaseTransitionRef.current = false;
      await orchestratorRef.current.startSession();
    }
  }, []);

  const getRetentionEvidenceContext = useCallback((item, questionIndex = 0) => {
    const index = Number.isFinite(Number(questionIndex)) ? Number(questionIndex) : 0;
    const legacyItemFingerprint = createLegacyItemFingerprint({
      lessonKey,
      lessonId,
      phase: RETENTION_EVIDENCE_PURPOSE,
      item,
      questionIndex: index,
    });
    const itemExposureId = `retention-q${index + 1}-${legacyItemFingerprint.replace(/^legacy:/, '')}`;
    return {
      phase: 'idle',
      itemId: legacyItemFingerprint,
      itemPurpose: RETENTION_EVIDENCE_PURPOSE,
      evidencePurpose: RETENTION_EVIDENCE_PURPOSE,
      itemExposureId,
      assessmentRole: ASSESSMENT_ROLES.ASSESSMENT_RESERVED,
      legacyItemFingerprint,
      questionIndex: index,
      identityItem: item || null,
      item: summarizeEvidenceItem(item),
    };
  }, [lessonId, lessonKey]);

  const speakRetentionText = useCallback(async (text) => {
    const spoken = String(text || '').trim();
    if (!spoken || !audioEngineRef.current) return;
    try {
      const audio = await trackForegroundSpeechLoad(() => fetchTTS(spoken));
      await audioEngineRef.current.playAudio(audio || '', [spoken]);
    } catch {}
  }, [trackForegroundSpeechLoad]);

  const presentRetentionItem = useCallback(async (index, item, { speak = true } = {}) => {
    if (!item) return;
    const context = getRetentionEvidenceContext(item, index);
    void masteryEvidenceClientRef.current?.recordItemPresented({
      ...context,
      totalQuestions: retentionPlanRef.current?.selectedItems?.length || 0,
    });
    if (snapshotServiceRef.current) {
      try {
        await snapshotServiceRef.current.saveProgress('retention-presented', {
          phaseOverride: RETENTION_EVIDENCE_PURPOSE,
          protocolVersion: RETENTION_PROTOCOL_VERSION,
          status: 'active',
          currentIndex: index,
          plan: retentionPlanRef.current || null,
          eligibility: retentionEligibilityRef.current || null,
          responses: retentionResponsesRef.current,
        });
      } catch {}
    }
    if (speak) {
      await speakRetentionText(formatQuestionForSpeech(item, { layout: 'multiline' }));
    }
  }, [getRetentionEvidenceContext, speakRetentionText]);

  const activateRetention = useCallback(async (plan, eligibility, savedRetention = null) => {
    const selectedItems = Array.isArray(plan?.selectedItems) ? plan.selectedItems : [];
    if (!selectedItems.length) return false;
    retentionPlanRef.current = plan;
    retentionEligibilityRef.current = eligibility || null;
    const savedResponses = Array.isArray(savedRetention?.responses) ? savedRetention.responses : [];
    retentionResponsesRef.current = savedResponses;
    const startIndex = Math.min(savedResponses.length, Math.max(0, selectedItems.length - 1));
    setRetentionPlan(plan);
    setRetentionIndex(startIndex);
    setRetentionAnswer('');
    setRetentionMessage('Before we review, try this one. It is okay if you are not sure.');
    setRetentionState('awaiting-response');
    await presentRetentionItem(startIndex, selectedItems[startIndex], { speak: true });
    return true;
  }, [presentRetentionItem]);

  const finishRetentionAndContinue = useCallback(async () => {
    setRetentionState('complete');
    await beginInstruction(null);
  }, [beginInstruction]);

  const handleRetentionRepeat = useCallback(async () => {
    const item = retentionPlanRef.current?.selectedItems?.[retentionIndexRef.current];
    if (!item) return;
    const context = getRetentionEvidenceContext(item, retentionIndexRef.current);
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.REPEAT_USED,
      ...context,
      suffix: `retention-repeat:${retentionIndexRef.current}:${Date.now()}`,
      payload: { repeat_mode: 'verbatim_retention_item' },
    });
    await speakRetentionText(formatQuestionForSpeech(item, { layout: 'multiline' }));
  }, [getRetentionEvidenceContext, speakRetentionText]);

  const handleRetentionSubmit = useCallback(async () => {
    if (retentionSubmitting) return;
    const item = retentionPlanRef.current?.selectedItems?.[retentionIndexRef.current];
    const identity = retentionPlanRef.current?.selectedIdentities?.[retentionIndexRef.current] || null;
    const eligibility = retentionEligibilityRef.current || null;
    if (!item || !eligibility?.anchor) return;
    const response = String(retentionAnswer || '').trim() || "I don't know";
    setRetentionAnswer(response);
    setRetentionSubmitting(true);
    try {
      const acceptable = buildAcceptableList(item);
      let isCorrect;
      try {
        isCorrect = await judgeAnswer(response, acceptable, item);
      } catch {
        // An evaluator error is not an incorrect answer or a mastery event.
        if (retentionPlanRef.current?.selectedItems?.[retentionIndexRef.current] === item) {
          setRetentionMessage(SAVED_ANSWER_RETRY_MESSAGE);
        }
        return;
      }
      if (retentionPlanRef.current?.selectedItems?.[retentionIndexRef.current] !== item) return;
      const correctAnswer = deriveCorrectAnswerText(item, acceptable) || null;
      const context = getRetentionEvidenceContext(item, retentionIndexRef.current);
      const qualification = qualifyRetentionOpportunity({
        anchor: eligibility.anchor,
        delaySeconds: eligibility.retentionDelaySeconds,
        itemIdentity: identity,
        itemExposureId: context.itemExposureId,
        isFirstResponse: true,
        priorExposedKeys: eligibility.exposedKeys || [],
        assistanceEventsBeforeResponse: [],
        interveningSameTargetInstruction: false,
      });
      const retentionOutcome = classifyRetentionOutcome({ qualification, isCorrect });

      void masteryEvidenceClientRef.current?.recordLearnerResponse({
        ...context,
        attemptNumber: 1,
        isFirstResponse: true,
        response,
      });
      void masteryEvidenceClientRef.current?.recordAnswerEvaluated({
        ...context,
        attemptNumber: 1,
        isFirstResponse: true,
        isCorrect,
        evaluationMode: 'retention_v1_current_app_judgment',
        response,
        correctAnswer,
      });
      void masteryEvidenceClientRef.current?.recordRetentionCheckResult({
        ...context,
        attemptNumber: 1,
        isFirstResponse: true,
        isCorrect,
        retentionAnchorMasteryCheckId: eligibility.anchor.mastery_check_id,
        retentionDelaySeconds: eligibility.retentionDelaySeconds,
        retentionQualificationStatus: qualification.retentionQualificationStatus,
        retentionQualificationReason: qualification.retentionQualificationReason,
        retentionOutcome,
        independenceStatus: qualification.independenceStatus,
        independenceReason: qualification.independenceReason,
        response,
        correctAnswer,
        qualification,
      });

      const nextResponses = [
        ...retentionResponsesRef.current,
        {
          questionIndex: retentionIndexRef.current,
          response,
          isCorrect,
          retentionOutcome,
          answeredAt: new Date().toISOString(),
        },
      ];
      retentionResponsesRef.current = nextResponses;
      setRetentionAnswer('');
      setRetentionMessage('Thanks.');
      if (snapshotServiceRef.current) {
        try {
          await snapshotServiceRef.current.savePhaseCompletion(RETENTION_EVIDENCE_PURPOSE, {
            protocolVersion: RETENTION_PROTOCOL_VERSION,
            status: RETENTION_QUALIFICATION_STATUSES.ELIGIBLE,
            itemCount: nextResponses.length,
            anchor: eligibility.anchor,
            retentionDelaySeconds: eligibility.retentionDelaySeconds,
            responses: nextResponses,
          });
        } catch {}
      }
      await finishRetentionAndContinue();
    } finally {
      setRetentionSubmitting(false);
    }
  }, [
    finishRetentionAndContinue,
    getRetentionEvidenceContext,
    retentionAnswer,
    retentionSubmitting,
  ]);

  const getBaselineEvidenceContext = useCallback((item, questionIndex = 0) => {
    const index = Number.isFinite(Number(questionIndex)) ? Number(questionIndex) : 0;
    const legacyItemFingerprint = createLegacyItemFingerprint({
      lessonKey,
      lessonId,
      phase: BASELINE_EVIDENCE_PURPOSE,
      item,
      questionIndex: index,
    });
    return {
      phase: 'idle',
      itemId: legacyItemFingerprint,
      itemPurpose: BASELINE_EVIDENCE_PURPOSE,
      itemExposureId: `baseline-run1-q${index + 1}-${legacyItemFingerprint.replace(/^legacy:/, '')}`,
      assessmentRole: ASSESSMENT_ROLES.INSTRUCTIONAL,
      evidencePurpose: BASELINE_EVIDENCE_PURPOSE,
      legacyItemFingerprint,
      questionIndex: index,
      identityItem: item || null,
      item: summarizeEvidenceItem(item),
    };
  }, [lessonId, lessonKey]);

  const speakBaselineText = useCallback(async (text, openingProbe = null, stillCurrent = () => true) => {
    const spoken = String(text || '').trim();
    if (!spoken || !stillCurrent()) return;
    try {
      openingProbe?.setKind('baseline');
      const audio = await trackForegroundSpeechLoad(() =>
        openingProbe ? openingProbe.span('synthesisMs', () => fetchTTS(spoken)) : fetchTTS(spoken));
      if (!stillCurrent()) return;
      openingProbe?.playRequested();
      await audioEngineRef.current?.playAudio?.(audio || '', [spoken], 0, {
        onAudibleStart: () => openingProbe?.finish('spoken'),
      });
    } catch {
      if (stillCurrent()) try { await audioEngineRef.current?.speak?.(spoken); } catch {}
    } finally {
      openingProbe?.finish('no_audio');
    }
  }, [trackForegroundSpeechLoad]);

  const presentBaselineItem = useCallback(async (index, item, { speak = true } = {}) => {
    if (!item) return;
    const activePlan = baselinePlanRef.current;
    if (activePlan?.mode === BASELINE_REPLAY_MODE) {
      const prompt = formatQuestionForSpeech(item, { layout: 'multiline' });
      const lead = index === 0 ? 'Hi. You have seen these questions before. This is just practice. ' : '';
      if (speak) void speakBaselineText(lead + prompt, null, () =>
        baselinePlanRef.current === activePlan && baselineIndexRef.current === index && !executionFencedRef.current);
      return;
    }
    const context = getBaselineEvidenceContext(item, index);
    void masteryEvidenceClientRef.current?.recordItemPresented({
      ...context,
      totalQuestions: baselinePlanRef.current?.selectedItems?.length || 0,
    });
    if (snapshotServiceRef.current) {
      try {
        await snapshotServiceRef.current.saveProgress('baseline-presented', {
          phaseOverride: BASELINE_EVIDENCE_PURPOSE,
          protocolVersion: BASELINE_PROTOCOL_VERSION,
          status: 'active',
          currentIndex: index,
          items: baselinePlanRef.current?.selectedItems || [],
          responses: baselineResponsesRef.current,
        });
      } catch {}
    }
    if (speak) {
      await speakBaselineText(formatQuestionForSpeech(item, { layout: 'multiline' }));
    }
  }, [getBaselineEvidenceContext, speakBaselineText]);

  const completeBaselineAndBeginInstruction = useCallback(async (status = BASELINE_STATUSES.COMPLETE, reason = null) => {
    setBaselineState(status === BASELINE_STATUSES.UNAVAILABLE ? 'unavailable' : 'complete');
    const itemCount = baselineResponsesRef.current.length || baselinePlanRef.current?.selectedItems?.length || 0;
    void masteryEvidenceClientRef.current?.updateBaselineStatus({
      baselineStatus: status,
      baselineItemCount: itemCount,
      baselineUnavailableReason: reason,
    });
    if (snapshotServiceRef.current && status === BASELINE_STATUSES.COMPLETE) {
      try {
        await snapshotServiceRef.current.savePhaseCompletion(BASELINE_EVIDENCE_PURPOSE, {
          protocolVersion: BASELINE_PROTOCOL_VERSION,
          status,
          itemCount,
          responses: baselineResponsesRef.current,
        });
      } catch {}
    }
    await beginInstruction(baselineInstructionTargetRef.current);
  }, [beginInstruction]);

  const activateBaseline = useCallback(async (plan, target = null, savedBaseline = null) => {
    const selectedItems = Array.isArray(plan?.selectedItems) ? plan.selectedItems : [];
    baselinePlanRef.current = plan;
    baselineInstructionTargetRef.current = target || null;
    const isPractice = plan?.mode === BASELINE_REPLAY_MODE;
    const savedResponses = !isPractice && Array.isArray(savedBaseline?.responses) ? savedBaseline.responses : [];
    baselineResponsesRef.current = savedResponses;
    const startIndex = Math.min(savedResponses.length, Math.max(0, selectedItems.length - 1));
    setBaselinePlan(plan);
    baselineIndexRef.current = startIndex;
    setBaselineIndex(startIndex);
    setBaselineAnswer('');
    setBaselineMessage(isPractice ? 'You have seen these questions before. Your answers here will not be saved or scored.' : "Before we start, I want to see what you already know. It's completely okay if you don't know this yet.");
    setBaselineState(!isPractice && savedResponses.length === 0 ? 'greeting' : 'awaiting-response');
    // Start only read-only preparation; do not await it or send baseline work.
    if (selectedItems.length && (!target || target === 'idle' || target === 'discussion') &&
        !executionFencedRef.current && trackedExecutionSessionIdRef.current && instructionalLessonView &&
        !baselineDiscussionPrefetchRef.current) {
      baselineDiscussionPrefetchRef.current = {
        lesson: lessonData, executionId: trackedExecutionSessionIdRef.current,
        task: prefetchSonomaDiscussionDuringBaseline({ lesson: instructionalLessonView, prefetchSpeech: text => ttsCache.prefetch(text) }),
      };
    }
    if (selectedItems.length) baselineGreetingPlayedRef.current = true;
    if (!isPractice && savedResponses.length === 0) {
      const learnerName = (typeof window !== 'undefined' ? localStorage.getItem('learner_name') : null) || 'friend';
      await speakBaselineText(`Hello, ${learnerName}. Before we begin our lesson, I have two questions to see what you already know. It's okay if you don't know the answers yet.`, lessonOpeningProbeRef.current);
    }
    setBaselineState('awaiting-response');
    await presentBaselineItem(startIndex, selectedItems[startIndex], { speak: true });
  }, [presentBaselineItem, speakBaselineText, lessonData, instructionalLessonView]);

  const handleBaselineRepeat = useCallback(async () => {
    const item = baselinePlanRef.current?.selectedItems?.[baselineIndexRef.current];
    if (!item) return;
    const activePlan = baselinePlanRef.current;
    if (activePlan?.mode === BASELINE_REPLAY_MODE) {
      const index = baselineIndexRef.current;
      void speakBaselineText(formatQuestionForSpeech(item, { layout: 'multiline' }), null, () =>
        baselinePlanRef.current === activePlan && baselineIndexRef.current === index && !executionFencedRef.current);
      return;
    }
    const context = getBaselineEvidenceContext(item, baselineIndexRef.current);
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.REPEAT_USED,
      ...context,
      suffix: `baseline-repeat:${baselineIndexRef.current}:${Date.now()}`,
      payload: { repeat_mode: 'verbatim_baseline_item' },
    });
    await speakBaselineText(formatQuestionForSpeech(item, { layout: 'multiline' }));
  }, [getBaselineEvidenceContext, speakBaselineText]);

  const finishBaselineReplay = useCallback(async () => {
    if (baselinePlanRef.current?.mode !== BASELINE_REPLAY_MODE || executionFencedRef.current) return;
    baselinePlanRef.current = null;
    setBaselinePlan(null);
    setBaselineState('complete');
    setBaselineAnswer('');
    try { audioEngineRef.current?.stop(); } catch {}
    await beginInstruction(baselineInstructionTargetRef.current);
  }, [beginInstruction]);

  const handleBaselineSubmit = useCallback(async () => {
    if (baselineSubmitting) return;
    const plan = baselinePlanRef.current;
    const item = plan?.selectedItems?.[baselineIndexRef.current];
    if (!item) return;
    if (plan.mode === BASELINE_REPLAY_MODE) {
      if (executionFencedRef.current) return;
      const nextIndex = baselineIndexRef.current + 1;
      if (nextIndex >= plan.selectedItems.length) return finishBaselineReplay();
      baselineIndexRef.current = nextIndex;
      setBaselineIndex(nextIndex);
      setBaselineAnswer('');
      await presentBaselineItem(nextIndex, plan.selectedItems[nextIndex]);
      return;
    }
    const response = String(baselineAnswer || '').trim() || "I don't know";
    setBaselineAnswer(response);
    setBaselineSubmitting(true);
    try {
      const acceptable = buildAcceptableList(item);
      let isCorrect;
      try {
        isCorrect = await judgeAnswer(response, acceptable, item);
      } catch {
        // An evaluator error is not an incorrect answer or a mastery event.
        if (baselinePlanRef.current?.selectedItems?.[baselineIndexRef.current] === item) {
          setBaselineMessage(SAVED_ANSWER_RETRY_MESSAGE);
        }
        return;
      }
      if (baselinePlanRef.current?.selectedItems?.[baselineIndexRef.current] !== item) return;
      const correctAnswer = deriveCorrectAnswerText(item, acceptable) || null;
      const context = getBaselineEvidenceContext(item, baselineIndexRef.current);
      void masteryEvidenceClientRef.current?.recordLearnerResponse({
        ...context,
        attemptNumber: 1,
        isFirstResponse: true,
        response,
      });
      void masteryEvidenceClientRef.current?.recordAnswerEvaluated({
        ...context,
        attemptNumber: 1,
        isFirstResponse: true,
        isCorrect,
        evaluationMode: 'baseline_v1_current_app_judgment',
        response,
        correctAnswer,
      });

      const nextResponses = [
        ...baselineResponsesRef.current,
        {
          questionIndex: baselineIndexRef.current,
          response,
          isCorrect,
          answeredAt: new Date().toISOString(),
        },
      ];
      baselineResponsesRef.current = nextResponses;
      const nextIndex = baselineIndexRef.current + 1;
      const total = baselinePlanRef.current?.selectedItems?.length || 0;
      setBaselineAnswer('');
      setBaselineMessage('Thanks.');

      if (snapshotServiceRef.current) {
        try {
          await snapshotServiceRef.current.saveProgress('baseline-answer', {
            phaseOverride: BASELINE_EVIDENCE_PURPOSE,
            protocolVersion: BASELINE_PROTOCOL_VERSION,
            status: nextIndex >= total ? BASELINE_STATUSES.COMPLETE : 'active',
            currentIndex: nextIndex,
            items: baselinePlanRef.current?.selectedItems || [],
            responses: nextResponses,
          });
        } catch {}
      }

      if (nextIndex >= total) {
        const finalStatus = baselinePlanRef.current?.status === BASELINE_STATUSES.PARTIAL
          ? BASELINE_STATUSES.PARTIAL
          : BASELINE_STATUSES.COMPLETE;
        await completeBaselineAndBeginInstruction(finalStatus, finalStatus === BASELINE_STATUSES.PARTIAL ? 'baseline_pool_partially_available' : null);
        return;
      }
      setBaselineIndex(nextIndex);
      await presentBaselineItem(nextIndex, baselinePlanRef.current.selectedItems[nextIndex], { speak: true });
    } finally {
      setBaselineSubmitting(false);
    }
  }, [
    baselineAnswer,
    baselineSubmitting,
    completeBaselineAndBeginInstruction,
    finishBaselineReplay,
    getBaselineEvidenceContext,
    presentBaselineItem,
  ]);
  
  const resetOwnedSavedAttempt = async () => {
    const service = snapshotServiceRef.current;
    if (service) {
      const result = await service.deleteSnapshot({ confirmExecutionOwner: subjectParam !== 'demo' });
      if (!result?.ok) throw new Error('I could not clear the checkpoint. Your saved progress was kept; please try Start Over again.');
    }
    try { audioEngineRef.current?.stop(); } catch {}
    resumePhaseRef.current = null;
    setResumePhase(null);
    resetTranscriptState();
    try { timerServiceRef.current?.reset?.(); } catch {}
    const freshReward = createWorkTimerReward(learnerProfileRef.current || {}, 'sonoma');
    sonomaWorkRewardRef.current = freshReward;
    setSonomaWorkReward(freshReward);
    setSonomaStallOverrideOpen(false);
    setCurrentTimerMode({ discussion: null, comprehension: null, exercise: null, worksheet: null, test: null });
    setTimerRefreshKey(k => k + 1);
    baselinePlanRef.current = null;
    baselineResponsesRef.current = [];
    setBaselinePlan(null);
    setBaselineIndex(0);
    setBaselineAnswer('');
    setBaselineMessage('');
    setBaselineState('idle');
    retentionPlanRef.current = null;
    retentionEligibilityRef.current = null;
    retentionResponsesRef.current = [];
    setRetentionPlan(null);
    setRetentionIndex(0);
    setRetentionAnswer('');
    setRetentionMessage('');
    setRetentionState('idle');
    masteryEligibilityRef.current = null;
    masteryAssistanceByExposureRef.current = new Map();
    masteryPriorNeedsRecoveryRef.current = false;
    masteryUsedIdentityKeysRef.current = new Set();
    setCurrentPhase('idle');
    setDiscussionState('idle');
    autoStartedLessonRef.current = `${learnerProfile?.id || 'demo'}:${lessonKey}:${authorizedOccurrenceId || ''}`;
  };

  const startSession = async (options = {}) => {
    // Stop pre-Begin conflict watch — tracking takes over from here
    if (preBeginConflictIntervalRef.current) {
      clearInterval(preBeginConflictIntervalRef.current);
      preBeginConflictIntervalRef.current = null;
    }

    if (!orchestratorRef.current) {
      console.warn('[SessionPageV2] No orchestrator');
      return;
    }
    
    if (!audioEngineRef.current) {
      // Engine not yet created (slow iOS, videoRef retry still in-flight).
      // Construct it now while we are inside a user gesture so the iOS audio
      // unlock (play/pause of the video element) can succeed.
      const videoEl = videoRef.current;
      if (!videoEl) {
        console.error('[SessionPageV2] Audio engine not ready and no video element');
        return;
      }
      console.warn('[SessionPageV2] AudioEngine not ready at Begin — constructing now');
      const engine = new AudioEngine({ videoElement: videoEl });
      audioEngineRef.current = engine;
      setAudioReady(true);
    }

    const withTimeout = async (promise, ms, label) => {
      let timeoutId;
      const timeout = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      });
      try {
        return await Promise.race([promise, timeout]);
      } finally {
        clearTimeout(timeoutId);
      }
    };

    // Ensure audio is unlocked during this user gesture (V1 parity).
    // The auto "first interaction" listener can fire after React onClick.
    try {
      await withTimeout(audioEngineRef.current.initialize(), 2500, 'Audio unlock');
    } catch {
      // Ignore - browsers may block resume/play outside strict gesture contexts.
    }

    let trackedSessionIdForEvidence = null;

    // Start (or conflict-check) session tracking before the orchestrator begins.
    // This is required for Calendar history to detect completions reliably.
    const trackingLearnerId = sessionLearnerIdRef.current || learnerProfile?.id || null;
    const trackingLessonId = goldenKeyLessonKey || lessonKey || null;
    if (trackingLearnerId && trackingLearnerId !== 'demo' && trackingLessonId && browserSessionId) {
      const deviceName = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
      const sessionResult = await requireProtectedSessionCreation(() => startWithRefreshedExecutionProof({
        occurrenceId: authorizedOccurrenceId,
        start: (authorizedId) => withTimeout(
          startTrackedSession(browserSessionId, deviceName, null, null, authorizedId, 'sonoma'),
          12000, 'Secure lesson start'
        ),
        refreshAuthorization: () => authorizeProtectedOccurrence({
          learnerId: trackingLearnerId, lessonKey: trackingLessonId,
          occurrenceId: occurrenceIdParam || authorizedOccurrenceId, instructionalTeacher: 'sonoma',
          requestPin: requestFacilitatorPinException,
        }),
      }));
      if (sessionResult?.conflict) {
        setConflictingSession(sessionResult.existingSession);
        setShowTakeoverDialog(true);
        return;
      }
      trackedSessionIdForEvidence = sessionResult.id;
      trackedExecutionSessionIdRef.current = sessionResult.id;
      // Once the protected start succeeds, this browser owns the execution. Snapshot
      // recovery is a continuity aid, not a second authorization gate.
      snapshotServiceRef.current?.bindExecutionOwner?.({
        executionSessionId: sessionResult.id,
        browserSessionId,
      });
      executionFencedRef.current = false;
      if (typeof window !== 'undefined') delete window.__PREVENT_SNAPSHOT_SAVE__;
      try { startSessionPolling?.(); } catch {}

      if (sessionResult.snapshotHandoffId) {
        const transfer = await snapshotServiceRef.current?.claimTakeoverSnapshot?.({
          handoffId: sessionResult.snapshotHandoffId,
          targetExecutionSessionId: sessionResult.id,
          targetBrowserSessionId: browserSessionId,
        });
        pendingSnapshotHandoffRef.current = null;
        if (transfer?.ok) {
          setExecutionRecoveryError('');
          if (typeof window !== 'undefined') window.location.reload();
          return;
        }
        showFeatureGateNotice('Lesson ownership is restored. The snapshot transfer was unavailable, so Ms. Sonoma will continue from any progress already saved in this browser.');
      }
    }

    if (options?.restartSavedAttempt) {
      if (subjectParam !== 'demo' && !trackedSessionIdForEvidence) throw new Error('Your saved progress was kept. The lesson needs to reconnect before it can restart.');
      await resetOwnedSavedAttempt();
    } else if (options?.ignoreResume) {
      resetTranscriptState();
    }

    // Record when this session window starts (used as startedAt for transcript segments).
    // Must be set AFTER resetTranscriptState (which clears the start index) and BEFORE the
    // orchestrator fires phaseChange events that trigger transcript autosaves.
    sessionStartedAtRef.current = new Date().toISOString();
    
    // Prep video element (load + seek to first frame). The actual iOS autoplay unlock
    // is handled inside AudioEngine.initialize() (play() during gesture, pause on 'playing').
    try {
      if (videoRef.current) {
        try { videoRef.current.muted = true; } catch {}
        // Pause first so any in-flight video.play() from the unlock sequence settles
        // cleanly before we seek. On iOS Safari, setting currentTime while play() is
        // pending can leave the element in an inconsistent state.
        try { videoRef.current.pause(); } catch {}
        if (videoRef.current.readyState < 2) {
          try { videoRef.current.load(); } catch {}
        }
        try { videoRef.current.currentTime = 0; } catch {}
      }
    } catch {}
    
    const normalizeResumePhase = (phase) => {
      // Defensive: old snapshots may contain sub-phases that aren't valid orchestrator phases.
      if (!phase) return null;
      if (phase === 'grading' || phase === 'congrats') return 'test';
      if (phase === 'complete') return 'closing';
      return phase;
    };

    const resolvedPhase = options?.ignoreResume
      ? (options?.startPhase || null)
      : (options?.startPhase || resumePhaseRef.current);
    const target = normalizeResumePhase(resolvedPhase);
    // The session's initial Begin also authorizes the first discussion start.
    // Do not require a second Begin after the baseline assessment.
    baselineDiscussionPrefetchRef.current?.task.cancel();
    baselineDiscussionPrefetchRef.current = null;
    baselineGreetingPlayedRef.current = false;
    freshDiscussionRef.current = !target || target === 'idle';
    let assessmentIsolation = assessmentIsolationRef.current;
    try {
      assessmentIsolation = await resolveAssessmentIsolation();
    } catch {
      assessmentIsolation = assessmentIsolationRef.current;
    }

    let evidenceClientForBaseline = null;
    if (trackedSessionIdForEvidence) {
      try {
        const evidenceClient = new MasteryEvidenceClient();
        evidenceClientForBaseline = evidenceClient;
        masteryEvidenceClientRef.current = evidenceClient;
        evidenceClient.initialize({
          sessionId: trackedSessionIdForEvidence,
          browserSessionId,
          learnerId: sessionLearnerIdRef.current || learnerProfile?.id || null,
          lessonKey: goldenKeyLessonKey || lessonKey || null,
          lessonId,
          lessonData,
          assessmentIsolation,
          baseline: {
            protocolVersion: BASELINE_PROTOCOL_VERSION,
            status: null,
            baselineItemCount: null,
            reason: null,
          },
          mastery: {
            protocolVersion: INDEPENDENT_MASTERY_PROTOCOL_VERSION,
          },
          retention: {
            protocolVersion: RETENTION_PROTOCOL_VERSION,
          },
          startedAt: sessionStartedAtRef.current,
        });
        const initialPhase = target && target !== 'idle' ? target : 'discussion';
        void evidenceClient.recordSessionStarted({ initialPhase });
      } catch {
        masteryEvidenceClientRef.current = null;
      }
    } else {
      masteryEvidenceClientRef.current = null;
    }

    const markBaselineUnavailableAndBegin = async (reason) => {
      void masteryEvidenceClientRef.current?.updateBaselineStatus({
        baselineStatus: BASELINE_STATUSES.UNAVAILABLE,
        baselineItemCount: 0,
        baselineUnavailableReason: reason,
      });
      await beginInstruction(target);
    };

    if (target && target !== 'idle') {
      await markBaselineUnavailableAndBegin(BASELINE_UNAVAILABLE_REASONS.RESUME_AFTER_INSTRUCTION);
      return;
    }

    const snapshot = snapshotServiceRef.current?.snapshot || null;
    if (hasInstructionBegunFromSnapshot(snapshot)) {
      await markBaselineUnavailableAndBegin(BASELINE_UNAVAILABLE_REASONS.LEGACY_OR_AMBIGUOUS_SNAPSHOT);
      return;
    }

    try {
      const phaseSets = buildAllPhaseSets() || {};
      const savedRetention = snapshot?.currentPhase === RETENTION_EVIDENCE_PURPOSE
        ? snapshot?.phaseData?.[RETENTION_EVIDENCE_PURPOSE]
        : null;
      try {
        let retentionPlanCandidate = await buildRetentionPlan({
          lessonKey,
          lessonId,
          lessonData,
          phaseSets,
        });
        if (
          retentionPlanCandidate.status === RETENTION_QUALIFICATION_STATUSES.ELIGIBLE
          && savedRetention?.status === 'active'
          && Array.isArray(savedRetention?.responses)
          && savedRetention.responses.length === 0
          && savedRetention?.plan
        ) {
          await activateRetention(savedRetention.plan, savedRetention.eligibility || retentionEligibilityRef.current, savedRetention);
          return;
        }
        if (retentionPlanCandidate.candidateIdentities?.length && evidenceClientForBaseline) {
          const eligibility = await evidenceClientForBaseline.checkRetentionEligibility({
            learnerId: sessionLearnerIdRef.current || learnerProfile?.id || null,
            lessonKey,
            currentSessionId: trackedSessionIdForEvidence,
            itemIdentities: retentionPlanCandidate.candidateIdentities,
          });
          if (eligibility.ok && eligibility.eligible) {
            retentionPlanCandidate = await buildRetentionPlan({
              lessonKey,
              lessonId,
              lessonData,
              phaseSets,
              priorExposedKeys: eligibility.exposedKeys,
            });
            if (retentionPlanCandidate.status === RETENTION_QUALIFICATION_STATUSES.ELIGIBLE) {
              await activateRetention(retentionPlanCandidate, eligibility, savedRetention);
              return;
            }
          }
        }
      } catch {
        // Retention evidence is additive. If historical read/qualification fails,
        // continue with the existing pre-instruction path and do not invent retention.
      }

      let plan = await buildBaselinePlan({
        lessonKey,
        lessonId,
        lessonData,
        phaseSets,
      });
      const savedBaseline = snapshot?.currentPhase === BASELINE_EVIDENCE_PURPOSE
        ? snapshot?.phaseData?.[BASELINE_EVIDENCE_PURPOSE]
        : null;
      if (
        (plan.status === 'available' || plan.status === BASELINE_STATUSES.PARTIAL)
        && savedBaseline?.status === 'active'
        && Array.isArray(savedBaseline?.responses)
        && savedBaseline.responses.length > 0
      ) {
        await activateBaseline(plan, null, savedBaseline);
        return;
      }
      if (plan.candidateIdentities?.length && evidenceClientForBaseline) {
        const prior = await evidenceClientForBaseline.checkPriorExposure({
          learnerId: sessionLearnerIdRef.current || learnerProfile?.id || null,
          itemIdentities: plan.candidateIdentities,
        });
        if (!prior.ok) {
          await markBaselineUnavailableAndBegin(BASELINE_UNAVAILABLE_REASONS.EVIDENCE_UNAVAILABLE);
          return;
        }
        plan = await buildBaselinePlan({
          lessonKey,
          lessonId,
          lessonData,
          phaseSets,
          priorExposedKeys: prior.exposedKeys,
        });
      } else if (plan.candidateIdentities?.length && !evidenceClientForBaseline) {
        await markBaselineUnavailableAndBegin(BASELINE_UNAVAILABLE_REASONS.EVIDENCE_UNAVAILABLE);
        return;
      }

      if (plan.status === 'available' || plan.status === BASELINE_STATUSES.PARTIAL) {
        await activateBaseline(plan, null, savedBaseline);
        return;
      }

      // A fresh reopen can lose the Start Over click, without having begun instruction.
      const replayPlan = getUnscoredBaselineReplayPlan(plan);
      if (replayPlan) {
        await activateBaseline(replayPlan);
        return;
      }
      void masteryEvidenceClientRef.current?.updateBaselineStatus({
        baselineStatus: BASELINE_STATUSES.UNAVAILABLE,
        baselineItemCount: 0,
        baselineUnavailableReason: plan.reason || BASELINE_UNAVAILABLE_REASONS.NO_BASELINE_POOL,
      });
      await beginInstruction(null);
    } catch {
      await markBaselineUnavailableAndBegin(BASELINE_UNAVAILABLE_REASONS.EVIDENCE_UNAVAILABLE);
    }
  };

  const handleStartSessionClick = useCallback(async (options = {}) => {
    if (startSessionLoadingRef.current) return;
    startSessionLoadingRef.current = true;
    setStartSessionError('');
    setStartSessionLoading(true);
    try {
      await startSession(options);
    } catch (err) {
      const msg = (err && typeof err === 'object' && 'message' in err) ? String(err.message || '') : '';
      setStartSessionError(msg || 'Unable to start. Please try again.');
    } finally {
      startSessionLoadingRef.current = false;
      setStartSessionLoading(false);
    }
  }, [startSession]);

  // Fresh authorized lessons begin once the lesson, learner, audio, and persisted
  // checkpoint are ready. A reload takes the same path as the Resume button;
  // a normal return to the lesson still keeps Resume/Start Over.
  const autoStartedLessonRef = useRef(null);
  const isLessonRefresh = useLessonRefresh();
  useEffect(() => {
    if (executionAuthorization !== 'allowed' || !lessonData || !learnerProfile ||
        !browserSessionId || !lessonKey || !snapshotLoaded || !audioReady ||
        !orchestratorRef.current || currentPhase !== 'idle' || !!startSessionError ||
        !!error || showTakeoverDialog || startSessionLoading ||
        executionFencedRef.current) return;
    const hasResume = Boolean(resumePhase && resumePhase !== 'idle');
    if (hasResume && !isLessonRefresh) return;

    const identity = `${learnerProfile.id || 'demo'}:${lessonKey}:${authorizedOccurrenceId || ''}`;
    if (autoStartedLessonRef.current === identity) return;
    lessonOpeningProbeRef.current?.cancel();
    lessonOpeningProbeRef.current = hasResume || subjectParam === 'demo' ? null : beginLessonOpeningTelemetry('sonoma', { directAt: lessonMountTimeRef.current });
    autoStartedLessonRef.current = identity;
    void handleStartSessionClick();
  }, [executionAuthorization, lessonData, learnerProfile, browserSessionId, lessonKey,
      snapshotLoaded, audioReady, currentPhase, startSessionError, error, showTakeoverDialog,
      startSessionLoading, resumePhase, authorizedOccurrenceId, handleStartSessionClick, subjectParam, isLessonRefresh]);

  const canShowDiscussionAwardNotice = Boolean(newlyCompletedDiscussionObj &&
    ['awaiting-next', 'awaiting-facilitator-next', 'chatting', 'reply-unavailable', 'awaiting-objective-ack'].includes(discussionState) &&
    !openingActionActive && !showWords && !showDiscussionObjectives && !sonomaHelpHoldActive &&
    !showTakeoverDialog && !showGames && !showVisualAids);

  useEffect(() => {
    if (!canShowDiscussionAwardNotice) return;
    const award = newlyCompletedDiscussionObj;
    if (discussionAwardVisibleLogRef.current.has(award.index)) return;
    discussionAwardVisibleLogRef.current.add(award.index);
    // Diagnostic timing only. No learner answer, transcript, or objective text in logs.
    console.info('[DiscussionPhase] goal notice visible', {
      index: award.index,
      awardToVisibleMs: Number.isFinite(award.awardedAt) ? Date.now() - award.awardedAt : null,
      pending: discussionAwardQueueRef.current.length,
    });
  }, [canShowDiscussionAwardNotice, newlyCompletedDiscussionObj]);

  // Objective credit and the learner's acknowledgement are separate durable events.
  // Never advance the final discussion until every announced goal is acknowledged.
  const facilitatorFulfillDiscussionObjective = useCallback(async (index) => {
    if (currentPhaseRef.current !== 'discussion' || !discussionObjectivesList[index] || executionFencedRef.current) return false;
    const phase = discussionPhaseRef.current;
    const ok = phase?.fulfillObjectiveByFacilitator(index);
    if (ok) { setDiscussionResponse(''); setDiscussionFacilitatorNextError(''); }
    if (!ok) {
      setDiscussionOverrideError('The objective could not be updated. Please try again.');
      return false;
    }
    const saved = await snapshotServiceRef.current?.saveProgress('facilitator-discussion-goal', {
      phaseOverride: 'discussion', completedObjectiveIndices: [...discussionCompletedIndicesRef.current],
      facilitatorObjectiveOverrides: phase?.facilitatorOverrides || {},
      facilitatorNextPending: phase?.facilitatorNextPending ?? false,
      objectiveAnnouncements: [...discussionAwardQueueRef.current],
    });
    if (!saved || saved.success === false || saved.blocked === true) {
      setDiscussionOverrideError('The goal was credited locally, but its save was not confirmed. Do not refresh.');
      return false;
    }
    setDiscussionOverrideError('');
    return true;
  }, [discussionObjectivesList]);
  const advanceDiscussionFacilitatorNext = async () => {
    const phase = discussionPhaseRef.current;
    if (currentPhaseRef.current !== 'discussion' || !phase?.facilitatorNextPending ||
        executionFencedRef.current) return;
    setDiscussionFacilitatorNextError('');
    const ok = await phase.nextFacilitatorObjective();
    if (!ok) {
      setDiscussionFacilitatorNextError('The next question is not ready. Press Next to try again.');
      return;
    }
    const saved = await snapshotServiceRef.current?.saveProgress('discussion-facilitator-next', {
      phaseOverride: 'discussion',
      facilitatorNextPending: phase.facilitatorNextPending,
      replyCheckpoint: phase.replyCheckpoint,
    });
    if (!saved || saved.success === false || saved.blocked === true) {
      setDiscussionFacilitatorNextError('The next step was shown, but its save is unconfirmed. Do not refresh.');
    }
  };
  const questionOverrideContext = {
    comprehension: { phase: comprehensionPhaseRef.current, question: currentComprehensionQuestion },
    exercise: { phase: exercisePhaseRef.current, question: currentExerciseQuestion },
    worksheet: { phase: worksheetPhaseRef.current, question: currentWorksheetQuestion },
    test: { phase: testPhaseRef.current, question: currentTestQuestion },
  };
  const openedQuestion = questionOverrideContext[questionOverridePhase]?.question || null;
  const openedQuestionSource = openedQuestion ? resolveFacilitatorQuestionSource(lessonData, openedQuestion) : null;
  const canReviseOpenedQuestionSource = canCreateFacilitatorSourceRevision(lessonKey, openedQuestionSource);
  const replaceSonomaQuestion = async ({ target, feedback, pin, proposal, commit }) => {
    const context = questionOverrideContext[questionOverridePhase];
    if (!context?.phase || !context.question || !target ||
        String(context.question.id || '') !== String(target.id || '')) {
      throw new Error('The active question changed. Close the override and try again.');
    }
    if (!commit) return previewFacilitatorQuestion({
      pin, teacher: 'sonoma', phase: questionOverridePhase, original: context.question,
      feedback, grade: lessonData?.grade || '',
    });
    const controller = context.phase;
    const original = controller.currentQuestion;
    if (controller.state !== 'awaiting-answer' || !original || String(original.id) !== String(target.id)) {
      throw new Error('Only the current unanswered question can be replaced.');
    }
    if ([comprehensionStateRef.current, exerciseStateRef.current, worksheetStateRef.current, testStateRef.current].some((_, i) =>
      ['comprehension','exercise','worksheet','test'][i] === questionOverridePhase && _ !== 'awaiting-answer')) {
      throw new Error('Wait for this question to finish before applying the replacement.');
    }
    const replacement = normalizeFacilitatorQuestionCandidate(original, { ...proposal, replacementId: globalThis.crypto?.randomUUID?.() || Date.now().toString() });
    if (!replacement) throw new Error('The proposed replacement failed validation. Nothing was changed.');
    if (!controller.replacePendingQuestion(original.id, replacement, { silent: true })) throw new Error('The question advanced before replacement. Nothing was changed.');
    const save = await snapshotServiceRef.current?.saveProgress('facilitator-question-replacement', {
      phaseOverride: questionOverridePhase, questions: controller.questions,
      nextQuestionIndex: controller.currentQuestionIndex, score: controller.score, answers: controller.answers,
      questionReplacement: { originalQuestionId: original.id || null, replacementQuestionId: replacement.id,
        approvedAt: new Date().toISOString(), source: 'facilitator', scope: 'instance', feedback },
    });
    if (!save || save?.success === false || save?.blocked === true) {
      controller.replacePendingQuestion(replacement.id, original, { silent: true });
      throw new Error('The replacement was not saved. The original question has been restored.');
    }
    controller.announceCurrentQuestionReplacement();
    const setters = { comprehension: setCurrentComprehensionQuestion, exercise: setCurrentExerciseQuestion,
      worksheet: setCurrentWorksheetQuestion, test: setCurrentTestQuestion };
    setters[questionOverridePhase]?.(replacement);
    if (questionOverridePhase === 'test') {
      // A new assessment item has a different identity and exposure history.
      // Fail closed until its independent-eligibility and isolation checks finish.
      const generation = ++questionReplacementGenerationRef.current;
      masteryEligibilityRef.current = {
        ok: false, reason: INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE, itemIdentities: [],
        priorExposedKeys: new Set(), baselineIdentityKeys: new Set(), instructionalExposureKeys: new Set(),
      };
      assessmentIsolationRef.current = { status: ASSESSMENT_ISOLATION_STATUSES.UNAVAILABLE };
      const sets = { ...(buildAllPhaseSets() || {}), test: controller.questions };
      void Promise.all([
        prepareMasteryEligibility(controller.questions, sets),
        analyzeAssessmentIsolation({ lessonKey, lessonId, lessonData, phaseSets: sets }),
      ]).then(([, isolation]) => {
        if (generation !== questionReplacementGenerationRef.current) return;
        assessmentIsolationRef.current = isolation;
      }).catch(() => {
        if (generation !== questionReplacementGenerationRef.current) return;
        masteryEligibilityRef.current = {
          ok: false, reason: INDEPENDENCE_REASONS.IDENTITY_UNAVAILABLE, itemIdentities: [],
          priorExposedKeys: new Set(), baselineIdentityKeys: new Set(), instructionalExposureKeys: new Set(),
        };
        assessmentIsolationRef.current = { status: ASSESSMENT_ISOLATION_STATUSES.UNAVAILABLE };
      });
    }
    appendTranscriptLine({ text: replacement.question, role: 'assistant',
      kind: 'facilitator_question_replacement', phase: questionOverridePhase,
      replacesQuestionId: original.id || null }, { immediate: true });
    setQuestionOverrideError('');
    return true;
  };
  const reviseSonomaQuestionSource = async ({ target, feedback, pin, proposal }) => {
    const current = questionOverrideContext[questionOverridePhase];
    const source = current?.question ? resolveFacilitatorQuestionSource(lessonData, current.question) : null;
    if (!canCreateFacilitatorSourceRevision(lessonKey, source) ||
        String(current.question.id || '') !== String(target?.id || '') ||
        current.phase?.state !== 'awaiting-answer') {
      throw new Error('The source question is no longer an editable exact match.');
    }
    const result = await createFacilitatorSourceRevision({ pin, lessonKey,
      field: source.field, index: source.index, original: source.original, proposal, feedback });
    return { ...result, instanceApplied: false };
  };
  const queuedDiscussionQuestion = discussionState === 'awaiting-next'
    ? discussionPhaseRef.current?.replyCheckpoint?.question || '' : '';
  const regenerateSonomaDiscussionQuestion = async ({ target, feedback, pin, proposal, commit }) => {
    const phase = discussionPhaseRef.current;
    if (!phase || phase.state !== 'awaiting-next' ||
        !phase.replyCheckpoint?.question || phase.replyCheckpoint.question !== target?.question) {
      throw new Error('The discussion has moved on. Open the override for the current question.');
    }
    if (!commit) return previewFacilitatorQuestion({
      teacher: 'sonoma', phase: 'discussion', pin, feedback, grade: lessonData?.grade || '',
      original: { id: target.id, question: target.question, type: 'shortanswer' },
    });
    const replacement = normalizeFacilitatorQuestionCandidate({ id: target.id, question: target.question,
      type: 'shortanswer' }, { ...proposal, replacementId: globalThis.crypto?.randomUUID?.() || String(Date.now()) });
    if (!replacement || !phase.replaceQueuedQuestion(target.question, replacement.question)) {
      throw new Error('The proposed question could not replace the pending discussion question.');
    }
    const saved = await snapshotServiceRef.current?.saveProgress('facilitator-discussion-question', {
      phaseOverride: 'discussion', replyCheckpoint: phase.replyCheckpoint,
      discussionQuestionRevision: { original: target.question, replacement: replacement.question,
        approvedAt: new Date().toISOString(), feedback },
    });
    if (!saved || saved?.success === false || saved?.blocked) {
      phase.replaceQueuedQuestion(replacement.question, target.question);
      throw new Error('The replacement was not saved. The original question has been restored.');
    }
    return true;
  };
  const acknowledgeDiscussionObjectiveNotice = useCallback(async () => {
    if (discussionAwardAcknowledgingRef.current) return;
    const current = discussionAwardQueueRef.current[0];
    if (!current) return;
    discussionAwardAcknowledgingRef.current = true;
    setDiscussionAwardSaving(true);
    const remaining = acknowledgeDiscussionAward(discussionAwardQueueRef.current, current.index);
    try {
      await snapshotServiceRef.current?.saveProgress('discussion-objective-acknowledged', {
        phaseOverride: 'discussion',
        completedObjectiveIndices: [...discussionCompletedIndicesRef.current],
        objectiveAnnouncements: remaining,
        facilitatorObjectiveOverrides: discussionPhaseRef.current?.facilitatorOverrides || {},
      });
      discussionAwardQueueRef.current = remaining;
      setNewlyCompletedDiscussionObj(remaining[0] || null);
      discussionPhaseRef.current?.acknowledgeObjectiveAward(current.index);
    } finally {
      discussionAwardAcknowledgingRef.current = false;
      setDiscussionAwardSaving(false);
    }
  }, []);

  const handleSessionTakeover = useCallback(async (pinCode) => {
    const trackingLearnerId = sessionLearnerIdRef.current || learnerProfile?.id || null;
    const trackingLessonId = goldenKeyLessonKey || lessonKey || null;
    if (!trackingLearnerId || !trackingLessonId || !browserSessionId) {
      throw new Error('Session not initialized');
    }

    // A prior PIN attempt may already have transferred execution ownership even if
    // snapshot adoption failed afterward. Never make the facilitator authorize that
    // same successful takeover again. Rebind the active owner and treat snapshot
    // recovery as best-effort continuity.
    const pendingHandoff = pendingSnapshotHandoffRef.current;
    if (pendingHandoff?.handoffId && pendingHandoff?.targetExecutionSessionId) {
      trackedExecutionSessionIdRef.current = pendingHandoff.targetExecutionSessionId;
      snapshotServiceRef.current?.bindExecutionOwner?.({
        executionSessionId: pendingHandoff.targetExecutionSessionId,
        browserSessionId,
      });
      executionFencedRef.current = false;
      if (typeof window !== 'undefined') delete window.__PREVENT_SNAPSHOT_SAVE__;
      try { startSessionPolling?.(); } catch {}

      const transfer = await snapshotServiceRef.current?.claimTakeoverSnapshot?.({
        handoffId: pendingHandoff.handoffId,
        targetExecutionSessionId: pendingHandoff.targetExecutionSessionId,
        targetBrowserSessionId: browserSessionId,
      });
      pendingSnapshotHandoffRef.current = null;
      setExecutionRecoveryError('');
      setIsTakenOverNotification(false);
      setShowTakeoverDialog(false);
      setConflictingSession(null);
      if (transfer?.ok) {
        if (typeof window !== 'undefined') window.location.reload();
        return;
      }
      showFeatureGateNotice('Takeover is already active here. The snapshot transfer was unavailable, so Ms. Sonoma will continue from any progress already saved in this browser.');
      return;
    }

    const { checkLessonSessionConflict } = await import('@/app/lib/sessionTracking');
    const latestConflict = await checkLessonSessionConflict(trackingLearnerId, trackingLessonId, browserSessionId);
    const expectedConflict = latestConflict?.conflict ? latestConflict.existingSession : null;
    if (!expectedConflict?.id) {
      throw new Error('The other execution is no longer active. Use Resume lesson here to reacquire this lesson without losing progress.');
    }
    setConflictingSession(expectedConflict);

    const supabase = getSupabaseClient();
    const { data: authSession } = await supabase?.auth.getSession() || {};
    const token = authSession?.session?.access_token;
    if (!token) throw new Error('Sign in is required to authorize this takeover.');
    const authorizationLessonKey = `${subjectParam}/${lessonId.endsWith('.json') ? lessonId : `${lessonId}.json`}`;
    const authorizationResponse = await fetch('/api/syllabus/execution/takeover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        learnerId: trackingLearnerId,
        lessonKey: authorizationLessonKey,
        occurrenceId: occurrenceIdParam,
        instructionalTeacher: 'sonoma',
        expectedConflictingSessionId: expectedConflict.id,
        takeoverPin: pinCode,
      }),
    });
    const authorizationResult = await authorizationResponse.json().catch(() => null);
    if (!authorizationResponse.ok || !authorizationResult?.ok) {
      throw new Error(authorizationResult?.error || 'This lesson takeover could not be authorized.');
    }

    const deviceName = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
    const result = await startTrackedSession(
      browserSessionId,
      deviceName,
      true,
      expectedConflict.id,
      authorizationResult.occurrenceId,
      'sonoma'
    );
    if (!result?.id || result?.conflict) {
      throw new Error('Unable to take over this lesson session. The existing session is still active.');
    }

    // PIN authorization is authoritative. The new execution becomes usable before
    // attempting snapshot recovery so a failed handoff can never strand ownership.
    trackedExecutionSessionIdRef.current = result.id;
    snapshotServiceRef.current?.bindExecutionOwner?.({
      executionSessionId: result.id,
      browserSessionId,
    });
    executionFencedRef.current = false;
    if (typeof window !== 'undefined') delete window.__PREVENT_SNAPSHOT_SAVE__;
    try { startSessionPolling?.(); } catch {}

    let transferredSnapshot = false;
    const sameLessonContinuation = String(expectedConflict.lesson_id || '') === String(trackingLessonId || '');
    if (result.snapshotHandoffId) {
      pendingSnapshotHandoffRef.current = {
        handoffId: result.snapshotHandoffId,
        targetExecutionSessionId: result.id,
      };
      const transfer = await snapshotServiceRef.current?.claimTakeoverSnapshot?.({
        handoffId: result.snapshotHandoffId,
        targetExecutionSessionId: result.id,
        targetBrowserSessionId: browserSessionId,
      });
      pendingSnapshotHandoffRef.current = null;
      transferredSnapshot = transfer?.ok === true;
      if (!transferredSnapshot) {
        showFeatureGateNotice('Takeover succeeded. The latest snapshot could not be transferred, so Ms. Sonoma will continue from any progress already saved in this browser.');
      }
    } else if (sameLessonContinuation) {
      showFeatureGateNotice('Takeover succeeded. No continuity handoff was available, so Ms. Sonoma will continue from any progress already saved in this browser.');
    }

    setExecutionRecoveryError('');
    setIsTakenOverNotification(false);
    setShowTakeoverDialog(false);
    setConflictingSession(null);
    if (transferredSnapshot && typeof window !== 'undefined') window.location.reload();
  }, [browserSessionId, goldenKeyLessonKey, learnerProfile?.id, lessonId, lessonKey, occurrenceIdParam, showFeatureGateNotice, startTrackedSession, startSessionPolling, subjectParam]);

  const handleRecoverExecution = useCallback(async () => {
    if (executionRecoveryLoading) return;
    const trackingLearnerId = sessionLearnerIdRef.current || learnerProfile?.id || null;
    const trackingLessonId = goldenKeyLessonKey || lessonKey || null;
    if (!trackingLearnerId || !trackingLessonId || !browserSessionId) return;
    setExecutionRecoveryLoading(true);
    setExecutionRecoveryError('');
    try {
      const supabase = getSupabaseClient();
      const { data: authSession } = await supabase?.auth.getSession() || {};
      const token = authSession?.session?.access_token;
      if (!token) throw new Error('Sign in is required to resume this lesson.');
      const authorizationLessonKey = `${subjectParam}/${lessonId.endsWith('.json') ? lessonId : `${lessonId}.json`}`;
      const requestAuthorization = async (exceptionPin) => {
        const response = await fetch('/api/syllabus/execution', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            learnerId: trackingLearnerId,
            lessonKey: authorizationLessonKey,
            occurrenceId: occurrenceIdParam,
            instructionalTeacher: 'sonoma',
            ...(exceptionPin ? { exceptionPin } : {}),
          }),
        });
        return { response, json: await response.json().catch(() => ({})) };
      };
      let authorization = await requestAuthorization();
      if (authorization.response.status === 409 && authorization.json?.code === 'SYLLABUS_EXECUTION_PIN_REQUIRED') {
        const pin = await requestFacilitatorPinException({ message: authorization.json.error });
        if (!pin) throw new Error('Resume was not authorized.');
        authorization = await requestAuthorization(pin);
      }
      if (!authorization.response.ok || !authorization.json?.ok) {
        throw new Error(authorization.json?.error || 'This lesson could not be reauthorized.');
      }

      const deviceName = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown';
      const result = await startTrackedSession(
        browserSessionId,
        deviceName,
        false,
        null,
        authorization.json.occurrenceId,
        'sonoma'
      );
      if (result?.conflict) {
        setConflictingSession(result.existingSession);
        setIsTakenOverNotification(false);
        setExecutionEndedReason(null);
        setShowTakeoverDialog(true);
        return;
      }
      if (!result?.id) throw new Error('Unable to reacquire this lesson execution.');
      trackedExecutionSessionIdRef.current = result.id;
      snapshotServiceRef.current?.bindExecutionOwner?.({ executionSessionId: result.id, browserSessionId });
      executionFencedRef.current = false;
      if (typeof window !== 'undefined') delete window.__PREVENT_SNAPSHOT_SAVE__;
      try { startSessionPolling?.(); } catch {}
      setExecutionEndedReason(null);
      if (typeof window !== 'undefined') window.location.reload();
    } catch (cause) {
      setExecutionRecoveryError(cause?.message || 'Could not resume this lesson yet.');
    } finally {
      setExecutionRecoveryLoading(false);
    }
  }, [browserSessionId, executionRecoveryLoading, goldenKeyLessonKey, learnerProfile?.id, lessonId, lessonKey, occurrenceIdParam, startTrackedSession, startSessionPolling, subjectParam]);

  const handleCancelTakeover = useCallback(() => {
    setIsTakenOverNotification(false);
    setShowTakeoverDialog(false);
    setConflictingSession(null);
    if (typeof window !== 'undefined') {
      window.location.href = '/learn';
    }
  }, []);

  // Allow early-declared callbacks to invoke startSession without TDZ issues.
  startSessionRef.current = startSession;
  
  const startTeaching = async (options = {}) => {
    if (!teachingControllerRef.current) return;
    await teachingControllerRef.current.startTeaching(options);
  };
  
  const nextSentence = async () => {
    if (openingActionActiveRef.current || showWordsRef.current) return;
    if (!teachingControllerRef.current) return;
    
    // Show loading if GPT content isn't ready
    setTeachingLoading(true);
    try {
      await teachingControllerRef.current.nextSentence();
    } finally {
      setTeachingLoading(false);
    }
  };
  
  const repeatSentence = () => {
    if (openingActionActiveRef.current || showWordsRef.current) return;
    if (!teachingControllerRef.current) return;
    void masteryEvidenceClientRef.current?.recordInteractionEvent({
      eventType: STAGE_2_EVIDENCE_EVENT_TYPES.REPEAT_USED,
      phase: normalizePhaseAlias(currentPhaseRef.current || currentPhase),
      suffix: `teaching-repeat:${Date.now()}`,
      payload: {
        repeat_surface: 'teaching_sentence',
      },
    });
    teachingControllerRef.current.repeatSentence();
  };
  
  const skipToExamples = () => {
    if (!teachingControllerRef.current) return;
    teachingControllerRef.current.skipToExamples();
  };
  
  const restartStage = () => {
    if (!teachingControllerRef.current) return;
    teachingControllerRef.current.restartStage();
  };
  
  const stopAudio = () => {
    if (!audioEngineRef.current) return;
    stopAudioSafe();
  };
  
  const pauseAudio = () => {
    if (!audioEngineRef.current) return;
    audioEngineRef.current.pause();
  };
  
  const resumeAudio = () => {
    if (!audioEngineRef.current) return;
    audioEngineRef.current.resume();
  };
  
  const toggleMute = () => {
    if (!audioEngineRef.current) return;
    const newMuted = !audioEngineRef.current.isMuted;
    audioEngineRef.current.setMuted(newMuted);
    if (captionReplayAudioRef.current) {
      captionReplayAudioRef.current.muted = newMuted;
      captionReplayAudioRef.current.volume = newMuted ? 0 : 1;
    }
    setIsMuted(newMuted);
  };
  
  // Skip sentence hotkey retained for keyboard accessibility; there is no longer a skip button.
  const skipSentence = () => {
    if (!audioEngineRef.current) return;
    if (askExitSpeechLockRef.current) return;
    if (ttsUnskippableRef.current) return;
    stopAudioSafe();
  };

  // Discussion handlers
  const submitDiscussionResponse = () => {
    if (!discussionPhaseRef.current) return;
    const message = String(discussionResponse || '').trim();
    if (!message) return;
    finishSonomaResponseTurn({ phase: 'discussion', reason: 'response' });
    if (pendingFeatureHelp?.message && pendingFeatureHelp.message !== message) setPendingFeatureHelp(null);
    const suggestion = detectProductHelp(message, { surface: 'sonoma' });
    if (suggestion) {
      try { audioEngineRef.current?.stop(); } catch {}
      setPendingFeatureHelp({ message, suggestion, phase: 'discussion' });
      setDiscussionResponse('');
      return;
    }
    discussionPhaseRef.current.submitMessage(message);
    setDiscussionResponse(''); // Clear input after submit
  };

  const dismissFeatureHelp = () => {
    const pending = pendingFeatureHelp;
    if (!pending?.message) return;
    setPendingFeatureHelp(null);
    if (pending.phase === 'discussion') {
      discussionPhaseRef.current?.submitMessage(pending.message);
    } else if (pending.phase === 'opening-ask') {
      openingAskFeatureReplayRef.current = { message: pending.message, bypass: true };
      setTimeout(() => { void handleOpeningAskSubmit(); }, 0);
    }
  };

  const confirmFeatureHelp = async (featureId) => {
    const pending = pendingFeatureHelp;
    const feature = getProductHelpFeature(featureId);
    const script = getProductHelpScript(featureId);
    if (!pending?.message || !feature || !script) return;
    setPendingFeatureHelp(null);
    if (pending.phase === 'discussion') {
      discussionPhaseRef.current?.recordSyntheticExchange(pending.message, script, { kind: 'product_help', featureId });
    } else if (pending.phase === 'opening-ask') {
      appendTranscriptLine({ text: pending.message, role: 'user', kind: 'product_help', featureId }, { immediate: true });
      appendTranscriptLine({ text: script, role: 'assistant', kind: 'product_help', featureId }, { immediate: true });
      openingActionsControllerRef.current?.recordSyntheticAskAnswer(pending.message, script, { featureId });
      syncOpeningActionState();
    } else {
      appendTranscriptLine({ text: pending.message, role: 'user', kind: 'product_help', featureId }, { immediate: true });
      appendTranscriptLine({ text: script, role: 'assistant', kind: 'product_help', featureId }, { immediate: true });
    }
    try {
      const audio = await fetchTTS(script);
      await audioEngineRef.current?.playAudio(audio || '', [script]);
    } catch {}
    if (pending.phase === 'discussion' && discussionPhaseRef.current?.state === 'chatting') {
      startSonomaResponseTurn({ phase: 'discussion', turnKind: 'discussion-product-help-return' });
    }
  };
  
  const skipDiscussion = () => {
    if (!discussionPhaseRef.current) return;
    discussionPhaseRef.current.skip();
    setDiscussionResponse(''); // Clear input on skip
  };
  
  // Comprehension handlers
  const submitComprehensionAnswer = async (value) => {
    const controller = comprehensionPhaseRef.current;
    const question = currentComprehensionQuestion;
    const answer = typeof value === 'string' ? value : comprehensionAnswer;
    if (!controller || !question || !String(answer || '').trim() || comprehensionSubmitting) return;
    const alreadyCaptured = pendingGradeRef.current?.controller === controller
      && pendingGradeRef.current?.question === question && pendingGradeRef.current?.answer === answer;
    if (alreadyCaptured && pendingGradeRef.current.inFlight) return;
    const draft = { controller, question, answer, phase: 'comprehension', inFlight: true };
    pendingGradeRef.current = draft;
    if (!alreadyCaptured) appendTranscriptLine({ text: answer, role: 'user' });
    setComprehensionAnswer(answer);
    setGradingRetry(null);
    setComprehensionSubmitting(true);
    let watchdogId;
    const watchdog = new Promise((_, reject) => {
      watchdogId = setTimeout(() => reject(new Error('submit-watchdog')), 35000);
    });
    try {
      await Promise.race([controller.submitAnswer(answer), watchdog]);
      if (pendingGradeRef.current === draft) {
        pendingGradeRef.current = null;
        setComprehensionAnswer('');
      }
    } catch (error) {
      console.warn('[SessionPageV2] Comprehension submit did not finish:', error?.message);
      if (pendingGradeRef.current === draft && comprehensionPhaseRef.current === controller) {
        if (draft.recorded) {
          // A later speech/watchdog failure is not a failed grade.
          pendingGradeRef.current = null;
        } else {
          draft.inFlight = false;
          setGradingRetry(draft);
          try { controller.recover?.(); } catch {}
        }
      }
    } finally {
      clearTimeout(watchdogId);
      setComprehensionSubmitting(false);
    }
  };
  
  const skipComprehension = () => {
    if (!comprehensionPhaseRef.current) return;
    comprehensionPhaseRef.current.skip();
  };
  
  // Exercise handlers
  const skipExerciseQuestion = () => {
    if (!exercisePhaseRef.current) return;
    exercisePhaseRef.current.skip();
  };
  
  // Worksheet handlers
  const submitWorksheetAnswer = async (value) => {
    const controller = worksheetPhaseRef.current;
    const question = currentWorksheetQuestion;
    const answer = typeof value === 'string' ? value : worksheetAnswer;
    if (!controller || !question || !String(answer || '').trim() || worksheetSubmitting) return;
    const alreadyCaptured = pendingGradeRef.current?.controller === controller
      && pendingGradeRef.current?.question === question && pendingGradeRef.current?.answer === answer;
    if (alreadyCaptured && pendingGradeRef.current.inFlight) return;
    const draft = { controller, question, answer, phase: 'worksheet', inFlight: true };
    pendingGradeRef.current = draft;
    if (!alreadyCaptured) appendTranscriptLine({ text: answer, role: 'user' });
    setWorksheetAnswer(answer);
    setGradingRetry(null);
    setWorksheetSubmitting(true);
    let watchdogId;
    const watchdog = new Promise((_, reject) => {
      watchdogId = setTimeout(() => reject(new Error('submit-watchdog')), 35000);
    });
    try {
      await Promise.race([controller.submitAnswer(answer), watchdog]);
      if (pendingGradeRef.current === draft) {
        pendingGradeRef.current = null;
        setWorksheetAnswer('');
      }
    } catch (error) {
      console.warn('[SessionPageV2] Worksheet submit did not finish:', error?.message);
      if (pendingGradeRef.current === draft && worksheetPhaseRef.current === controller) {
        if (draft.recorded) {
          // A later speech/watchdog failure is not a failed grade.
          pendingGradeRef.current = null;
        } else {
          draft.inFlight = false;
          setGradingRetry(draft);
          try { controller.recover?.(); } catch {}
        }
      }
    } finally {
      clearTimeout(watchdogId);
      setWorksheetSubmitting(false);
    }
  };
  
  const skipWorksheetQuestion = () => {
    if (!worksheetPhaseRef.current) return;
    worksheetPhaseRef.current.skip();
  };
  
  // Test handlers
  const submitTestAnswer = async (value) => {
    const controller = testPhaseRef.current;
    const question = currentTestQuestion;
    const answer = typeof value === 'string' ? value : testAnswer;
    if (!controller || !question || !String(answer || '').trim() || testSubmitting) return;
    const alreadyCaptured = pendingGradeRef.current?.controller === controller
      && pendingGradeRef.current?.question === question && pendingGradeRef.current?.answer === answer;
    if (alreadyCaptured && pendingGradeRef.current.inFlight) return;
    const draft = { controller, question, answer, phase: 'test', inFlight: true };
    pendingGradeRef.current = draft;
    if (!alreadyCaptured) appendTranscriptLine({ text: answer, role: 'user' });
    setTestAnswer(answer);
    setGradingRetry(null);
    setTestSubmitting(true);
    let watchdogId;
    const watchdog = new Promise((_, reject) => {
      watchdogId = setTimeout(() => reject(new Error('submit-watchdog')), 35000);
    });
    try {
      await Promise.race([controller.submitAnswer(answer), watchdog]);
      if (pendingGradeRef.current === draft) {
        pendingGradeRef.current = null;
        setTestAnswer('');
      }
    } catch (error) {
      console.warn('[SessionPageV2] Test submit did not finish:', error?.message);
      if (pendingGradeRef.current === draft && testPhaseRef.current === controller) {
        if (draft.recorded) {
          // A later speech/watchdog failure is not a failed grade.
          pendingGradeRef.current = null;
        } else {
          draft.inFlight = false;
          setGradingRetry(draft);
          try { controller.recover?.(); } catch {}
        }
      }
    } finally {
      clearTimeout(watchdogId);
      setTestSubmitting(false);
    }
  };
  
  const skipTestQuestion = () => {
    if (!testPhaseRef.current) return;
    testPhaseRef.current.skip();
  };
  
  const nextTestReview = () => {
    if (!testPhaseRef.current) return;
    testPhaseRef.current.nextReview();
  };
  
  const previousTestReview = () => {
    if (!testPhaseRef.current) return;
    testPhaseRef.current.previousReview();
  };
  
  const skipTestReview = async () => {
    if (!testPhaseRef.current) return;

    // The canonical completion event controls final success feedback. Advancing
    // review here must not claim the lesson was recorded before that commit.
    testPhaseRef.current.skipReview();
  };
  
  // Loading state: both lesson AND learner must be loaded
  if (executionAuthorization === 'pending' || (executionAuthorization === 'allowed' && (loading || learnerLoading))) {
    return (
      <div style={{ minHeight: '100vh', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <SonomaWaitIndicator reason="opening" label={executionAuthorization === 'pending' ? 'Opening your lesson...' : (loading ? 'Loading lesson...' : 'Loading learner profile...')} />
      </div>
    );
  }
  if (executionAuthorization === 'denied') {
    return (
      <div style={{ minHeight: '100vh', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#fef2f2', color: '#b91c1c', padding: 24, borderRadius: 8, maxWidth: 448, textAlign: 'center' }}>
          <h2 style={{ fontWeight: 700, marginBottom: 8 }}>Syllabus authorization required</h2>
          <p>{executionAuthorizationError}</p>
          <a href="/learn" style={{ color: '#991b1b', fontWeight: 700 }}>Return to the Syllabus</a>
        </div>
      </div>
    );
  }
  if (completionCommitState === 'saving' || completionCommitState === 'failed') {
    const completionFailed = completionCommitState === 'failed';
    return (
      <div style={{ minHeight: '100vh', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div style={{ background: '#fff7ed', color: '#9a3412', padding: 24, borderRadius: 8, maxWidth: 520, textAlign: 'center' }}>
          <h2 style={{ fontWeight: 700, marginBottom: 8 }}>{completionFailed ? 'Completion still needs to be recorded' : 'Recording lesson completion…'}</h2>
          <p>{completionFailed ? 'Your lesson work and transcript are still here. Retry before leaving this page.' : 'Please keep this page open while the canonical lesson history is updated.'}</p>
          {!completionFailed && <SonomaWaitIndicator reason="saving" label="Saving the lesson..." />}
          {completionFailed && (
            <button
              type="button"
              onClick={() => eventBusRef.current?.emit('sessionComplete', completionPayloadRef.current)}
              style={{ marginTop: 12, padding: '10px 18px', border: 0, borderRadius: 8, background: '#c2410c', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
            >
              Retry completion
            </button>
          )}
        </div>
      </div>
    );
  }
  
  // Error state: show learner error if present (required), otherwise lesson error
  if (learnerError) {
    return (
      <div style={{ minHeight: '100vh', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#fef2f2', color: '#b91c1c', padding: 24, borderRadius: 8, maxWidth: 448, textAlign: 'center' }}>
          <h2 style={{ fontWeight: 700, marginBottom: 8 }}>Learner Profile Required</h2>
          <p style={{ marginBottom: 16 }}>{learnerError}</p>
          <a 
            href="/facilitator?overlay=learners"
            style={{ 
              display: 'inline-block',
              background: '#1f2937', 
              color: '#fff', 
              padding: '10px 20px', 
              borderRadius: 8, 
              textDecoration: 'none',
              fontWeight: 600
            }}
          >
            Go to Learners
          </a>
        </div>
      </div>
    );
  }
  
  if (error) {
    return (
      <div style={{ minHeight: '100vh', background: '#f9fafb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#fef2f2', color: '#b91c1c', padding: 24, borderRadius: 8, maxWidth: 448 }}>
          <h2 style={{ fontWeight: 700, marginBottom: 8 }}>Error loading lesson</h2>
          <p>{error}</p>
        </div>
      </div>
    );
  }
  
  const visiblePlayback = openingActionActive ? helpPlaybackStatus : playbackStatus;
  const waitReason = getSonomaWaitState({
    blocked: Boolean(startSessionError || executionEndedReason || isTakenOverNotification || showTakeoverDialog ||
      showGames || showVisualAids || showWords || showTutorial || showDiscussionObjectives ||
      showFullscreenPlayTimer || showPlayTimeExpired || showTimerControl || showTimerSettingsEdit),
    recording: microphoneCapturing,
    playback: visiblePlayback,
    phase: currentPhase, discussionState, exerciseState, comprehensionState, worksheetState, testState,
    waitingForNext: currentPhase === 'discussion' && discussionSentenceInfo?.waitingForNext === true,
    preparingSpeech: foregroundSpeechPending || (currentPhase === 'discussion' && discussionSpeechPreparing),
    checking: baselineSubmitting || retentionSubmitting || comprehensionSubmitting || worksheetSubmitting || testSubmitting,
    openingActionBusy,
    baselineGreeting: baselineState === 'greeting',
    learnerCanAnswerOpening: baselineState === 'awaiting-response' || retentionState === 'awaiting-response',
    preparingSession: startSessionLoading,
    restoringSession: !snapshotLoaded || !audioReady,
    teachingBusy: teachingLoading,
  });

  // Side-by-side video and transcript share the exact height left above the
  // footer; landscape keyboard use no longer activates the old collapse ramp.
  const timelineLandscapeTop = '0px';
  const timelineLandscapeHeight = 'clamp(40px, 6vh, 56px)';
  const mainLayoutStyle = isMobileLandscape
    ? {
        display: 'flex',
        alignItems: 'stretch',
        width: '100%',
        height: landscapeMediaHeight === null ? 'calc(100dvh - 160px)' : `${landscapeMediaHeight}px`,
        boxSizing: 'content-box',
        overflow: 'hidden',
        background: '#ffffff',
        paddingTop: `calc(${timelineLandscapeHeight} + 12px)`,
      }
    : {
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        minHeight: '100vh',
        boxSizing: 'border-box',
        background: '#ffffff',
        // Preserve the portrait video/transcript heights; scroll above the raised
        // input bar instead of swapping to a tiny typing-only layout.
        paddingBottom: `${footerHeight + keyboardClearance + 12}px`,
      };

  const videoWrapperStyle = isMobileLandscape
    ? {
        flex: '1 1 50%',
        position: 'relative',
        overflow: 'visible',
        background: 'transparent',
        minWidth: 0,
        minHeight: 0,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
      }
    : { position: 'relative', width: '100%', margin: '0 auto' };

  const videoInnerStyle = isMobileLandscape
    ? {
        position: 'relative',
        overflow: 'hidden',
        height: '100%',
        minHeight: 0,
        width: '100%',
        background: '#000',
        borderRadius: 12,
        boxShadow: '0 2px 16px rgba(0,0,0,0.12)',
      }
    : {
        position: 'relative',
        overflow: 'hidden',
        height: '35vh',
        width: '92%',
        margin: '0 auto',
        borderRadius: 12,
        boxShadow: '0 2px 16px rgba(0,0,0,0.12)',
        background: '#000',
      };

  // Tour and phase-specific question progress occupy separate rows in one corner.
  // The stack is inside the video, not above the objective or answer footer.
  const videoQuestionCounterStyle = {
    background: 'rgba(17,24,39,0.78)',
    color: '#fff',
    padding: '6px 10px',
    borderRadius: 8,
    fontSize: 'clamp(0.85rem, 1.6vw, 1rem)',
    fontWeight: 600,
    letterSpacing: 0.3,
    boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
    maxWidth: '100%',
    boxSizing: 'border-box',
  };

  const transcriptWrapperStyle = isMobileLandscape
    ? { flex: '1 1 50%', display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0, minHeight: 0, background: 'transparent', height: '100%', maxHeight: '100%' }
    : { flex: '1 0 auto', minHeight: stackedCaptionHeight || '35vh', display: 'flex', flexDirection: 'column', overflow: 'auto', background: '#ffffff', paddingLeft: '4%', paddingRight: '4%', paddingBottom: 8, marginTop: 8 };
  
  return (
    <>
      <TeacherKeyboardMathWorkspace
        teacher="sonoma"
        learnerId={learnerIdParam || learnerProfile?.id || ''}
        lessonKey={goldenKeyLessonKey || lessonKey}
        occurrenceId={authorizedOccurrenceId || occurrenceIdParam || ''}
        phase={currentPhase === 'test' ? 'test' : 'teaching'}
        enabled={executionAuthorization === 'allowed' && currentPhase !== 'complete' &&
          currentPhase !== 'congrats' && Boolean(lessonId)}
        disabled={Boolean(snapshotServiceRef.current?.writesFenced)}
        onLearnerActivity={noteSonomaLearnerActivity}
      />
      <FeatureHelpToast
        suggestion={pendingFeatureHelp?.suggestion || null}
        onConfirm={confirmFeatureHelp}
        onDismiss={dismissFeatureHelp}
      />
      {/* Tutorial overlay */}
      {showTutorial && (
        <PageTutorialOverlay
          steps={SESSION_TUTORIAL_STEPS}
          onClose={() => {
            setShowTutorial(false);
            try { localStorage.setItem('ms_session_tutorial_seen', '1'); } catch {}
          }}
        />
      )}

      {/* Content wrapper - add horizontal gutters in landscape */}
      <div style={isMobileLandscape ? { width: '100%', paddingLeft: 8, paddingRight: 8, boxSizing: 'border-box', position: 'relative' } : { width: '100%' }}>
        
      {/* Phase Timeline - absolutely positioned in landscape to not add to page height */}
      <div style={{
        position: isMobileLandscape ? 'absolute' : 'relative',
        top: isMobileLandscape ? timelineLandscapeTop : 'auto',
        left: isMobileLandscape ? 0 : 'auto',
        right: isMobileLandscape ? 0 : 'auto',
        zIndex: 50,
        width: isMobileLandscape ? '100%' : '92%',
        maxWidth: 600,
        margin: '0 auto',
        background: isMobileLandscape ? 'transparent' : '#ffffff',
        paddingTop: isMobileLandscape ? 2 : 'clamp(0.25rem, 1vw, 0.625rem)',
        paddingBottom: isMobileLandscape ? 2 : 'clamp(0.25rem, 1vw, 0.625rem)',
        paddingLeft: isMobileLandscape ? '0.5%' : '2%',
        paddingRight: isMobileLandscape ? '0.5%' : '2%',
        boxSizing: 'border-box'
      }}>
        <Timeline
          timelinePhases={timelinePhases}
          timelineHighlight={timelineHighlight}
          compact={isMobileLandscape}
          onJumpPhase={handleTimelineJump}
        />
      </div>
      
      {/* Main layout */}
      <div style={mainLayoutStyle}>
        {/* Video column */}
      <div ref={videoColRef} style={videoWrapperStyle}>
        <div style={videoInnerStyle}>
          <video
            ref={videoRef}
            src="/media/ms-sonoma-3.mp4"
            muted
            loop
            playsInline
            webkit-playsinline="true"
            preload="auto"
            onLoadedMetadata={() => {
              try {
                // Seek to first frame without pausing to keep video ready for immediate playback
                if (videoRef.current && videoRef.current.paused) {
                  try { videoRef.current.currentTime = 0; } catch {}
                }
              } catch {}
            }}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top center' }}
          />
          
          <SonomaWaitIndicator overlay reason={waitReason} label={SONOMA_WAIT_LABELS[waitReason]} />
          {/* Tour stays inside the video in the same corner stack as question progress. */}
          <div data-testid="sonoma-video-top-right" style={{
            position: 'absolute',
            top: 8,
            right: 8,
            zIndex: 10002,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 6,
            maxWidth: 'calc(100% - 16px)',
            pointerEvents: 'none',
          }}>
            {!showTutorial && (
              <button
                type="button"
                onClick={() => setShowTutorial(true)}
                title="Show page tour"
                style={{
                  pointerEvents: 'auto',
                  padding: '6px 12px',
                  border: '1px solid #c7d2fe',
                  borderRadius: 8,
                  background: '#eef2ff',
                  color: '#6366f1',
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: 'pointer',
                  lineHeight: 1,
                  boxShadow: '0 2px 8px rgba(99,102,241,0.15)',
                }}
              >
                ? Tour
              </button>
            )}
            {(currentPhase === 'comprehension' && comprehensionState === 'awaiting-answer') && (
              <div style={videoQuestionCounterStyle}>
                {comprehensionScore}/{comprehensionTotalQuestions}
              </div>
            )}
            {currentPhase === 'exercise' &&
             (exerciseState === 'chatting' || exerciseState === 'awaiting-response') && (
              <div style={videoQuestionCounterStyle}>
                Q {exerciseCurrentQuestionIndex + 1}/{exerciseTotalQuestions}
              </div>
            )}
            {((currentPhase === 'worksheet' && ['awaiting-answer', 'awaiting-writing'].includes(worksheetState)) ||
              (currentPhase === 'test' && ['awaiting-answer', 'awaiting-writing'].includes(testState))) && (
              <div style={videoQuestionCounterStyle}>
                Question {currentPhase === 'worksheet' ? (worksheetScore + 1) : (testQuestionIndex + 1)}/{currentPhase === 'worksheet' ? worksheetTotalQuestions : testTotalQuestions}
              </div>
            )}
          </div>
          {/* Phase Timer - top left overlay (matching V1) */}
          {phaseTimers && !showGames && getCurrentPhaseName() && currentTimerMode[getCurrentPhaseName()] && (
            <div style={{ 
              position: 'absolute',
              top: 8,
              left: 8,
              zIndex: 10001
            }}>
              <SessionTimer
                key={`phase-timer-${getCurrentPhaseName()}-${currentTimerMode[getCurrentPhaseName()]}-${timerRefreshKey}`}
                phase={getCurrentPhaseName()}
                timerType={currentTimerMode[getCurrentPhaseName()]}
                countUp={currentTimerMode[getCurrentPhaseName()] === 'work' && sonomaWorkReward?.settings?.style === 'countup'}
                perResponseClock={currentTimerMode[getCurrentPhaseName()] === 'work'}
                controlElapsedSeconds={workTimerDisplayElapsed}
                totalMinutes={getCurrentPhaseTimerDuration(getCurrentPhaseName(), currentTimerMode[getCurrentPhaseName()])}
                goldenKeyBonus={currentTimerMode[getCurrentPhaseName()] === 'play' && goldenKeysEnabledRef.current !== false ? goldenKeyBonus : 0}
                phaseProgress={calculateTimerProgress(getCurrentPhaseName())}
                isPaused={timerPaused}
                elapsedSeconds={currentTimerMode[getCurrentPhaseName()] === 'play' ? playTimerDisplayElapsed : sonomaResponseClock.elapsedSeconds}
                remainingSeconds={currentTimerMode[getCurrentPhaseName()] === 'play'
                  ? playTimerDisplayRemaining
                  : Math.max(0, sonomaResponseWindowSeconds - sonomaResponseClock.elapsedSeconds)}
                onPauseToggle={handleTimerPauseToggle}
                lessonKey={lessonKey}
                onTimerClick={handleTimerClick}
              />
              {sonomaWorkReward?.settings?.style === 'countup' && sonomaWorkReward.stalls.some(row => !sonomaWorkReward.corrections.some(c => c.turnId === row.turnId)) && (
                <button type="button" onClick={() => setSonomaStallOverrideOpen(true)}
                  style={{ display: 'block', marginTop: 5, padding: '6px 8px', background: '#fff', color: '#334155', border: '1px solid #94a3b8', borderRadius: 7, fontSize: 11, fontWeight: 700 }}>
                  Facilitator: Correct work time
                </button>
              )}
            </div>
          )}
          
          {/* Video overlay controls - bottom right (background music + voice mute) */}
          <div style={{
            position: 'absolute',
            bottom: 16,
            right: 16,
            display: 'flex',
            gap: 12,
            zIndex: 10
          }}>
            <SonomaBackgroundMusicControl playTimerActive={currentTimerMode[getCurrentPhaseName()] === 'play'} />

            <button
              type="button"
              onClick={toggleMute}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              title={isMuted ? 'Unmute' : 'Mute'}
              style={{
                background: '#1f2937',
                color: '#fff',
                border: 'none',
                width: 'clamp(34px, 6.2vw, 52px)',
                height: 'clamp(34px, 6.2vw, 52px)',
                display: 'grid',
                placeItems: 'center',
                borderRadius: '50%',
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(0,0,0,0.3)'
              }}
            >
              {isMuted ? (
                <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M23 9l-6 6" /><path d="M17 9l6 6" /></svg>
              ) : (
                <svg style={{ width: '60%', height: '60%' }} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5L6 9H2v6h4l5 4V5z" /><path d="M19 8a5 5 0 010 8" /><path d="M15 11a2 2 0 010 2" /></svg>
              )}
            </button>
          </div>
          
          {/* Bottom-left control cluster (Ask + Visual Aids) */}
          <div
            style={{
              position: 'absolute',
              bottom: 16,
              left: 16,
              display: 'flex',
              gap: 12,
              zIndex: 10
            }}
          >
            {(() => {
              const canShowAsk = !!openingActionsControllerRef.current && !openingActionActive && !showWords && normalizePhaseAlias(currentPhase) !== 'test';
              const disabled = openingActionBusy || !canShowAsk;
              if (!canShowAsk) return null;
              return (
                <button
                  type="button"
                  onClick={handleOpeningAskStart}
                  disabled={disabled}
                  aria-label="Ask Ms. Sonoma"
                  title="Ask Ms. Sonoma"
                  style={{
                    background: disabled ? '#9ca3af' : '#2563eb',
                    color: '#fff',
                    border: 'none',
                    width: 'clamp(34px, 6.2vw, 52px)',
                    height: 'clamp(34px, 6.2vw, 52px)',
                    display: 'grid',
                    placeItems: 'center',
                    borderRadius: '50%',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    boxShadow: disabled ? 'none' : '0 2px 8px rgba(37,99,235,0.35)',
                    fontSize: 'clamp(16px, 3.3vw, 22px)',
                    fontWeight: 800
                  }}
                >
                  ✋
                </button>
              );
            })()}

            {!openingActionActive && !showWords && normalizedVocabulary.length > 0 && ['discussion', 'teaching', 'comprehension', 'exercise', 'worksheet'].includes(normalizePhaseAlias(currentPhase)) && (
              <button
                type="button"
                onClick={handleWordsOpen}
                aria-label="Lesson words"
                title="Lesson words"
                style={{
                  background: '#7c3aed',
                  color: '#fff',
                  border: 'none',
                  minHeight: 'clamp(34px, 6.2vw, 52px)',
                  padding: '0 14px',
                  display: 'grid',
                  placeItems: 'center',
                  borderRadius: 999,
                  cursor: 'pointer',
                  boxShadow: wordsReminderSpeaking ? '0 0 0 4px rgba(196,181,253,0.95), 0 0 24px 10px rgba(167,139,250,0.85)' : '0 2px 8px rgba(124,58,237,0.32)',
                  transition: 'box-shadow 180ms ease',
                  fontSize: 'clamp(13px, 2.2vw, 16px)',
                  fontWeight: 800,
                }}
              >
                Words
              </button>
            )}

            {!openingActionActive && !showWords && Array.isArray(visualAidsData) && visualAidsData.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!planEnt?.visualAids) {
                    showFeatureGateNotice('Visual Aids are disabled on Trial. Upgrade to Standard or Pro to use them.');
                    return;
                  }
                  setShowVisualAids(true);
                }}
                aria-label="Visual Aids"
                title="Visual Aids"
                style={{
                  background: planEnt?.visualAids ? '#1f2937' : '#6b7280',
                  color: '#fff',
                  border: 'none',
                  width: 'clamp(34px, 6.2vw, 52px)',
                  height: 'clamp(34px, 6.2vw, 52px)',
                  display: 'grid',
                  placeItems: 'center',
                  borderRadius: '50%',
                  cursor: 'pointer',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
                  opacity: planEnt?.visualAids ? 1 : 0.7
                }}
              >
                <span style={{ fontSize: 'clamp(16px, 3.3vw, 22px)', lineHeight: 1 }}>🖼️</span>
              </button>
            )}
          </div>
        </div>
      
      {/* Captions are shown only in the transcript panel (no video overlay). */}
      
      
      {/* Captions are shown only in the transcript panel (no video overlay). */}
      
        {/* Audio Transport Controls - Hidden debug panel (press ~ to toggle) */}
        {false && ( // Set to true to enable debug panels
        <div style={{ position: 'absolute', top: 100, right: 20, background: 'rgba(255,255,255,0.95)', borderRadius: 12, padding: 20, maxWidth: 400, maxHeight: '80vh', overflow: 'auto', zIndex: 9000 }}>
          <div style={{ marginBottom: 16 }}>
            <h2 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: 16 }}>Audio Transport</h2>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={stopAudio}
                style={{ padding: '6px 12px', fontSize: '0.875rem', background: '#dc2626', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
              >
                Stop
              </button>
              <button
                onClick={pauseAudio}
                style={{ padding: '6px 12px', fontSize: '0.875rem', background: '#f59e0b', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
              >
                Pause
              </button>
              <button
                onClick={resumeAudio}
                style={{ padding: '6px 12px', fontSize: '0.875rem', background: '#10b981', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
              >
                Resume
              </button>
              <button
                onClick={toggleMute}
                style={{ padding: '6px 12px', fontSize: '0.875rem', background: '#6b7280', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
              >
                Toggle Mute
              </button>
            </div>
          </div>
        
        {/* Current Sentence */}
        {teachingControllerRef.current && (
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-semibold mb-4">Current Sentence</h2>
            <div className="text-xl p-4 bg-blue-50 rounded min-h-[80px] flex items-center">
              {teachingControllerRef.current.currentSentence || (
                <span className="text-gray-400">No sentence</span>
              )}
            </div>
          </div>
        )}
        
        {/* Live Caption */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">Live Caption</h2>
          <div className="text-2xl text-center py-8 min-h-[120px] flex items-center justify-center">
            {currentCaption || <span className="text-gray-400">No caption</span>}
          </div>
        </div>
        
        {/* System State */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">System State</h2>
          <div className="space-y-3">
            <div>
              <div className="text-sm font-semibold text-gray-600 mb-1">TeachingController</div>
              <div className="flex items-center gap-2">
                <div className={`w-3 h-3 rounded-full ${
                  teachingStage === 'definitions' || teachingStage === 'lecture' || teachingStage === 'examples' ? 'bg-blue-500' :
                  teachingStage === 'complete' ? 'bg-green-500' :
                  'bg-gray-300'
                }`} />
                <span className="font-mono">{teachingStage}</span>
              </div>
            </div>
            <div>
              <div className="text-sm font-semibold text-gray-600 mb-1">AudioEngine</div>
              <div className="flex items-center gap-2">
                <div className={`w-3 h-3 rounded-full ${
                  engineState === 'playing' ? 'bg-green-500' :
                  engineState === 'error' ? 'bg-red-500' :
                  'bg-gray-300'
                }`} />
                <span className="font-mono">{engineState}</span>
              </div>
            </div>
          </div>
        </div>
        
        {/* Keyboard Hotkeys */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">Keyboard Hotkeys</h2>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="font-mono text-gray-600">PageDown</span>
              <span>Skip current item</span>
            </div>
            <div className="flex justify-between">
              <span className="font-mono text-gray-600">PageUp</span>
              <span>Repeat (teaching)</span>
            </div>
            <div className="flex justify-between">
              <span className="font-mono text-gray-600">End</span>
              <span>Next sentence (teaching)</span>
            </div>
            <div className="flex justify-between">
              <span className="font-mono text-gray-600">Space</span>
              <span>Pause/Resume audio</span>
            </div>
            <div className="flex justify-between">
              <span className="font-mono text-gray-600">Escape</span>
              <span>Stop audio</span>
            </div>
          </div>
        </div>
        
        {/* Event Log */}
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">Event Log</h2>
          <div className="space-y-1 font-mono text-sm">
            {events.length === 0 && (
              <div className="text-gray-400">No events yet</div>
            )}
            {events.map((event, i) => (
              <div key={i} className="text-gray-700">{event}</div>
            ))}
          </div>
        </div>
        
        </div>
        )}
      
      </div>
      
      {/* Transcript column */}
      <div ref={captionColRef} style={transcriptWrapperStyle}>
        {currentPhase === 'test' && testState === 'reviewing' && testGrade ? (
          <TestReviewUI
            testGrade={testGrade}
            generatedTest={generatedTest}
            timerService={timerServiceRef.current}
            workPhaseCompletions={workPhaseCompletions}
            workTimeRemaining={workTimeRemaining}
            goldenKeysEnabled={goldenKeysEnabled !== false}
            workReward={sonomaWorkReward}
            onOverrideAnswer={handleTestOverrideAnswer}
            onCompleteReview={skipTestReview}
            openReviewKeyboard={openSonomaTextInput}
            isMobileLandscape={isMobileLandscape}
            isMobilePortrait={!isMobileLandscape && (typeof window !== 'undefined' ? window.innerWidth <= 768 : false)}
            footerHeight={footerHeight}
          />
        ) : openingActionActive && openingActionType === 'study' ? (
          <StudyPanel
            state={openingActionState}
            input={openingActionInput}
            setInput={setOpeningActionInput}
            busy={openingActionBusy}
            error={openingActionError}
            onSubmit={() => handleStudySubmit('typed')}
            onQuickAction={handleStudySubmit}
            onReplaySentence={(sentence) => openingActionsControllerRef.current?.replayHelpSentence(sentence)}
            onClose={closeStudyAction}
            inputRef={openingActionInputRef}
          />
        ) : showWords ? (
          <VocabularyPanel
            entries={normalizedVocabulary}
            onStudy={handleStudyStart}
            onClose={handleWordsClose}
          />
        ) : (
          <CaptionPanel
            sentences={transcriptLines}
            activeIndex={activeCaptionIndex}
            boxRef={transcriptRef}
            keyboardActive={Boolean(sonomaKeyboard.active)}
            keyboardHeight={keyboardClearance}
            fullHeight={isMobileLandscape}
            stackedHeight={isMobileLandscape ? '100%' : (stackedCaptionHeight || null)}
            phase={currentPhase}
            vocabTerms={vocabTerms}
            captionStartIndex={currentPhase === 'test' ? testCaptionStartIndex : -1}
            studyEnabled={!openingActionActive && !showWords}
            replayEnabled={engineState !== 'playing'}
            onReplayRequest={handleReplayTranscriptLine}
            onStudyRequest={(line, originalIndex) => handleStudyStart({
              type: 'sentence',
              text: String(line?.text || ''),
              transcriptIndex: originalIndex,
              sourcePhase: line?.phase || currentPhase,
              sourceStage: normalizePhaseAlias(currentPhase) === 'teaching' ? teachingStage : null,
            })}
          />
        )}
      </div>
      
      </div> {/* end main layout */}
      </div> {/* end content wrapper */}
      
      {/* Fixed footer with input controls */}
      <div ref={footerRef} style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: keyboardClearance,
        zIndex: 999,
        background: '#ffffff',
        borderTop: '1px solid #e5e7eb',
        boxShadow: '0 -4px 20px rgba(0,0,0,0.06)'
      }}>
        <TypingConversationContext
          entries={transcriptLines}
          visible={!sonomaKeyboard.active && typingViewport.keyboardVisible}
          maxItems={6}
          teacherLabel="Ms. Sonoma"
          accent="#c7442e"
        />
        <div style={{
          margin: '0 auto',
          width: '100%',
          boxSizing: 'border-box',
          padding: (isShortHeight && isMobileLandscape) ? '2px 16px calc(2px + env(safe-area-inset-bottom, 0px))' : '4px 12px calc(4px + env(safe-area-inset-bottom, 0px))'
        }}>
          
          {(() => {
            const awaitingGo = (
              (currentPhase === 'comprehension' && comprehensionState === 'awaiting-go') ||
              (currentPhase === 'exercise' && exerciseState === 'awaiting-go') ||
              (currentPhase === 'worksheet' && worksheetState === 'awaiting-go') ||
              (currentPhase === 'test' && testState === 'awaiting-go')
            );

            if (!awaitingGo || openingActionActive || showWords) return null;

            const phaseName = getCurrentPhaseName();
            const timerMode = phaseName ? currentTimerMode[phaseName] : null;
            const canShowFullscreenTimer = timerMode === 'play';

            return (
              <div style={{
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                justifyContent: 'center',
                marginBottom: 8,
                padding: '0 12px'
              }}>
                {!showPlayWithSonomaMenu ? (
                  <>
                    <button
                      onClick={() => {
                        if (currentPhase === 'comprehension') {
                          transitionToWorkTimer('comprehension');
                          comprehensionPhaseRef.current?.go();
                        } else if (currentPhase === 'exercise') {
                          transitionToWorkTimer('exercise');
                          exercisePhaseRef.current?.go();
                        } else if (currentPhase === 'worksheet') {
                          transitionToWorkTimer('worksheet');
                          worksheetPhaseRef.current?.go();
                        } else if (currentPhase === 'test') {
                          transitionToWorkTimer('test');
                          testPhaseRef.current?.go();
                        }
                      }}
                      style={{
                        padding: '10px 20px',
                        fontSize: 'clamp(1rem, 2vw, 1.125rem)',
                        background: '#c7442e',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 700,
                        boxShadow: '0 2px 8px rgba(199,68,46,0.4)'
                      }}
                    >
                      GO!
                    </button>

                    <button
                      onClick={() => setShowPlayWithSonomaMenu(true)}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#111827',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 800
                      }}
                    >
                      Play with Ms. Sonoma
                    </button>

                    <button
                      onClick={() => {
                        if (!planEnt?.games) {
                          showFeatureGateNotice('Games are disabled on Trial. Upgrade to Standard or Pro to use them.');
                          return;
                        }
                        setShowGames(true);
                      }}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: planEnt?.games ? '#0ea5e9' : '#6b7280',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 600
                      }}
                    >
                      Games
                    </button>

                    {canShowFullscreenTimer && (
                      <button
                        onClick={() => setShowFullscreenPlayTimer(true)}
                        style={{
                          padding: '8px 16px',
                          fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                          background: '#10b981',
                          color: '#fff',
                          border: 'none',
                          borderRadius: 8,
                          cursor: 'pointer',
                          fontWeight: 800
                        }}
                      >
                        Fullscreen Timer
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => setShowPlayWithSonomaMenu(false)}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#374151',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 800
                      }}
                    >
                      Back
                    </button>

                    <button
                      onClick={() => openingActionsControllerRef.current?.startJoke?.()}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#111827',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 600
                      }}
                    >
                      Joke
                    </button>
                    <button
                      onClick={() => openingActionsControllerRef.current?.startRiddle()}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#8b5cf6',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 600
                      }}
                    >
                      Riddle
                    </button>
                    <button
                      onClick={() => openingActionsControllerRef.current?.startPoem()}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#ec4899',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 600
                      }}
                    >
                      Poem
                    </button>
                    <button
                      onClick={() => openingActionsControllerRef.current?.startStory()}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#f59e0b',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        fontWeight: 600
                      }}
                    >
                      Story
                    </button>
                    <button
                      onClick={handleOpeningFillInFunStart}
                      style={{
                        padding: '8px 16px',
                        fontSize: 'clamp(0.9rem, 1.8vw, 1rem)',
                        background: '#10b981',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        cursor: openingActionBusy ? 'not-allowed' : 'pointer',
                        fontWeight: 600,
                        opacity: openingActionBusy ? 0.6 : 1
                      }}
                      disabled={openingActionBusy}
                    >
                      Fill-in-Fun
                    </button>
                  </>
                )}
              </div>
            );
          })()}

          {openingActionActive && (() => {
            const action = openingActionState?.action || openingActionType;
            const data = openingActionState?.data || {};
            const stage = openingActionState?.stage || data.stage;
            const riddle = data.riddle || {};
            const transcript = Array.isArray(data.transcript) ? data.transcript : [];
            const wordTypes = Array.isArray(data.wordTypes) ? data.wordTypes : [];
            const currentIndex = Number.isFinite(data.currentIndex) ? data.currentIndex : 0;
            const currentWordType = wordTypes[currentIndex] || null;
            const collectedWords = Array.isArray(data.words) ? data.words : [];
            const cardStyle = {
              background: '#fffaf0',
              border: '1px solid #f59e0b',
              borderRadius: 12,
              padding: 12,
              marginBottom: 8,
              boxShadow: '0 2px 8px rgba(0,0,0,0.06)'
            };
            const rowStyle = { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8, justifyContent: 'flex-end' };
            const baseBtn = {
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              fontWeight: 700,
              cursor: 'pointer',
              opacity: 1
            };

            const errorText = openingActionError ? (
              <div style={{ marginTop: 6, color: '#b91c1c', fontWeight: 600 }}>
                {openingActionError}
              </div>
            ) : null;

            const renderInputRow = (placeholder, onEnterSend) => (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <AutoGrowingSonomaTextarea
                  ref={openingActionInputRef}
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  onFocus={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  value={openingActionInput}
                  onChange={(e) => setOpeningActionInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      onEnterSend();
                    }
                  }}
                  placeholder={placeholder}
                  style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, padding: 10, fontSize: 16 }}
                  disabled={openingActionBusy}
                />
              </div>
            );

            if (!action || action === 'study') return null;

            if (action === 'ask') {
              const phaseAlias = normalizePhaseAlias(currentPhase);
              const hasActiveQuestion = (
                (phaseAlias === 'comprehension' && !!currentComprehensionQuestion) ||
                (phaseAlias === 'exercise' && !!currentExerciseQuestion) ||
                (phaseAlias === 'worksheet' && !!currentWorksheetQuestion)
              );

              return (
                <div style={{ padding: '0 12px' }}>
                  <div style={{ ...cardStyle, padding: '8px 12px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                        <AutoGrowingSonomaTextarea
                          ref={openingActionInputRef}
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  onFocus={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                          value={openingActionInput}
                          onChange={(e) => setOpeningActionInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (openingActionBusy) return;
                              handleOpeningAskSubmit();
                            }
                          }}
                          placeholder="Ask Ms. Sonoma..."
                          style={{ width: '100%', border: '1px solid #d1d5db', borderRadius: 8, padding: '8px 10px', fontSize: 16 }}
                          disabled={openingActionBusy}
                        />
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', maxWidth: '100%' }}>
                        <button data-sonoma-submit
                          type="button"
                          style={{ ...baseBtn, whiteSpace: 'nowrap', background: '#111827', color: '#fff', padding: '8px 12px', opacity: openingActionBusy ? 0.6 : 1, cursor: openingActionBusy ? 'not-allowed' : 'pointer' }}
                          onClick={handleOpeningAskSubmit}
                          disabled={openingActionBusy}
                        >
                          Send
                        </button>
                        {hasActiveQuestion && (
                          <button
                            type="button"
                            style={{
                              ...baseBtn,
                              whiteSpace: 'nowrap',
                              background: '#2563eb',
                              color: '#fff',
                              padding: '8px 12px',
                              opacity: openingActionBusy || askAnswerShortcutLoading ? 0.6 : 1,
                              cursor: openingActionBusy || askAnswerShortcutLoading ? 'not-allowed' : 'pointer'
                            }}
                            onClick={handleOpeningAskWhatsTheAnswer}
                            disabled={openingActionBusy || askAnswerShortcutLoading}
                            title="Ask for the answer to the current question"
                          >
                            {askAnswerShortcutLoading ? 'Loading...' : "What's the answer?"}
                          </button>
                        )}
                        <button type="button" style={{ ...baseBtn, whiteSpace: 'nowrap', background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningAskDone}>
                          Done
                        </button>
                        <button type="button" style={{ ...baseBtn, whiteSpace: 'nowrap', background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                          Cancel
                        </button>
                      </div>
                    </div>
                    {Array.isArray(data.history) && data.history.length > 0 ? (
                      <div aria-label="Ask conversation" style={{ marginTop: 8, maxHeight: '25vh', overflowY: 'auto', display: 'grid', gap: 6 }}>
                        {data.history.map((turn, index) => (
                          <div key={`${turn.role}-${index}`} style={{ fontSize: 14, lineHeight: 1.5,
                            background: turn.role === 'user' ? '#f1f5f9' : '#fff',
                            borderRadius: 8, padding: '7px 9px', color: '#111827' }}>
                            <strong>{turn.role === 'user' ? 'You' : 'Ms. Sonoma'}:</strong>{' '}
                            {turn.role === 'user' ? (turn.content || '') :
                              splitHelpSentences(turn.content).map((sentence, sentenceIndex) => (
                                <HelpReplaySentence key={sentenceIndex} text={sentence} theme="ask"
                                  onReplay={(text) => openingActionsControllerRef.current?.replayHelpSentence(text)} />
                              ))}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {errorText}
                  </div>
                </div>
              );
            }

            if (action === 'riddle') {
              return (
                <div style={{ padding: '0 12px' }}>
                  <div style={{ ...cardStyle, padding: '8px 12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: '0.9rem', fontWeight: 600, color: '#111827' }}>{riddle.text || riddle.question || 'Riddle incoming...'}</div>
                        {stage === 'hint' && riddle.hint ? (
                          <div style={{ fontSize: '0.85rem', marginTop: 4, color: '#4b5563' }}>Hint: {riddle.hint}</div>
                        ) : null}
                        {stage === 'answer' && riddle.answer ? (
                          <div style={{ fontSize: '0.85rem', marginTop: 4, color: '#065f46', fontWeight: 700 }}>Answer: {riddle.answer}</div>
                        ) : null}
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" style={{ ...baseBtn, background: '#b45309', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningRiddleHint}>
                          Hint
                        </button>
                        <button type="button" style={{ ...baseBtn, background: '#374151', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningRiddleReveal}>
                          Give me the answer
                        </button>
                        <button type="button" style={{ ...baseBtn, background: '#374151', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                          Back
                        </button>
                      </div>
                    </div>
                    {errorText}
                  </div>
                </div>
              );
            }

            if (action === 'poem') {
              const stage = openingActionState.stage;
              const showSuggestions = data.showSuggestions;
              const poemText = data.poem;
              
              if (stage === 'awaiting-topic') {
                return (
                  <div style={{ padding: '0 12px' }}>
                    <div style={{ ...cardStyle, padding: '8px 12px' }}>
                      <div style={{ marginBottom: 6, fontSize: '0.85rem', color: '#6b7280' }}>What would you like the poem to be about?</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <AutoGrowingSonomaTextarea
                          ref={openingActionInputRef}
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  onFocus={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                          value={openingActionInput}
                          onChange={(e) => setOpeningActionInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && openingActionInput.trim()) {
                              handleOpeningPoemSubmit();
                            }
                          }}
                          placeholder="e.g., dinosaurs, space, friendship..."
                          style={{ flex: 1, padding: '8px 12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 16 }}
                        />
                        <button data-sonoma-submit type="button" style={{ ...baseBtn, background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningPoemSubmit} disabled={!openingActionInput.trim()}>
                          Send
                        </button>
                        {showSuggestions && (
                          <button type="button" style={{ ...baseBtn, background: '#f59e0b', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningPoemSuggestions}>
                            Suggestions
                          </button>
                        )}
                        <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                          Back
                        </button>
                      </div>
                      {errorText}
                    </div>
                  </div>
                );
              }
              
              if (stage === 'reading' || stage === 'complete') {
                return (
                  <div style={{ padding: '0 12px' }}>
                    <div style={{ ...cardStyle, padding: '8px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ flex: 1, whiteSpace: 'pre-wrap', color: '#111827', fontSize: '0.9rem' }}>{poemText || 'Generating poem...'}</div>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button type="button" style={{ ...baseBtn, background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningPoemDone}>
                            Done
                          </button>
                          <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                            Cancel
                          </button>
                        </div>
                      </div>
                      {errorText}
                    </div>
                  </div>
                );
              }
            }

            if (action === 'story') {
              const setupStep = data.setupStep;
              const stage = openingActionState.stage;
              
              // Get prompt text based on setup step
              let promptText = 'Tell me about a character to start.';
              if (setupStep === 'characters') {
                promptText = 'Who are the characters in the story?';
              } else if (setupStep === 'setting') {
                promptText = 'Where does the story take place?';
              } else if (setupStep === 'plot') {
                promptText = 'What happens in the story?';
              } else if (stage === 'awaiting-turn') {
                promptText = 'What happens next?';
              } else if (stage === 'complete' || stage === 'ended') {
                promptText = '';
              }
              
              return (
                <div style={{ padding: '0 12px' }}>
                  <div style={{ ...cardStyle, padding: '8px 12px' }}>
                    {transcript.length > 0 && (
                      <div style={{ maxHeight: 100, overflow: 'auto', border: '1px solid #e5e7eb', borderRadius: 8, padding: 6, background: '#fff', marginBottom: 6, fontSize: '0.85rem' }}>
                        {transcript.map((turn, idx) => (
                          <div key={idx} style={{ marginBottom: 4 }}>
                            <span style={{ fontWeight: 700, color: turn.role === 'user' ? '#111827' : '#2563eb' }}>
                              {turn.role === 'user' ? 'You' : 'Ms. Sonoma'}:
                            </span>{' '}
                            <span style={{ color: '#111827' }}>{turn.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {(stage === 'complete' || stage === 'ended') ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                        <button type="button" style={{ ...baseBtn, background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningStoryFinish}>
                          Done
                        </button>
                        <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        {promptText && (
                          <div style={{ fontSize: '0.85rem', color: '#6b7280', marginBottom: 6 }}>{promptText}</div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <AutoGrowingSonomaTextarea
                            ref={openingActionInputRef}
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  onFocus={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                            value={openingActionInput}
                            onChange={(e) => setOpeningActionInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && openingActionInput.trim()) {
                                handleOpeningStoryContinue();
                              }
                            }}
                            placeholder="Your answer..."
                            style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, padding: '8px 10px', fontSize: 16 }}
                          />
                          <button data-sonoma-submit type="button" style={{ ...baseBtn, background: '#2563eb', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningStoryContinue} disabled={!openingActionInput.trim()}>
                            Send
                          </button>
                          <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                            Back
                          </button>
                        </div>
                      </>
                    )}
                    {errorText}
                  </div>
                </div>
              );
            }

            if (action === 'fill-in-fun') {
              const canSubmit = !openingActionBusy && !!currentWordType && !!openingActionInput.trim();
              return (
                <div style={{ padding: '0 12px' }}>
                  <div style={{ ...cardStyle, padding: '8px 12px' }}>
                    <div style={{ fontSize: '0.85rem', marginBottom: 4 }}>
                      {currentWordType ? (
                        <span style={{ fontWeight: 600 }}>Give me a {currentWordType.toLowerCase()}.</span>
                      ) : (
                        <span style={{ color: '#6b7280' }}>Gathering blanks...</span>
                      )}
                      {collectedWords.length > 0 && (
                        <span style={{ color: '#374151', marginLeft: 8 }}>
                          Words: {collectedWords.join(', ')}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AutoGrowingSonomaTextarea
                        ref={openingActionInputRef}
                  data-sonoma-input
                  inputMode="none"
                  onPointerDown={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                  onFocus={(event) => openSonomaTextInput(event, setOpeningActionInput)}
                        value={openingActionInput}
                        onChange={(e) => setOpeningActionInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (!canSubmit) return;
                            handleOpeningFillInFunSubmit();
                          }
                        }}
                        placeholder={currentWordType ? `Type a ${currentWordType.toLowerCase()}` : 'Type a word'}
                        style={{ flex: 1, border: '1px solid #d1d5db', borderRadius: 8, padding: '8px 10px', fontSize: 16 }}
                        disabled={openingActionBusy || !currentWordType}
                      />
                      <button
                        type="button"
                        style={{ ...baseBtn, background: '#2563eb', color: '#fff', padding: '8px 12px', opacity: canSubmit ? 1 : 0.6, cursor: canSubmit ? 'pointer' : 'not-allowed' }}
                        data-sonoma-submit onClick={handleOpeningFillInFunSubmit}
                        disabled={!canSubmit}
                      >
                        Submit
                      </button>
                      <button type="button" style={{ ...baseBtn, background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningFillInFunDone}>
                        Done
                      </button>
                      <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                        Cancel
                      </button>
                    </div>
                    {errorText}
                  </div>
                </div>
              );
            }

            if (action === 'joke') {
              const jokeText = data.joke || 'Sharing a quick joke...';
              return (
                <div style={{ padding: '0 12px' }}>
                  <div style={{ ...cardStyle, padding: '8px 12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ flex: 1, whiteSpace: 'pre-wrap', color: '#111827', fontSize: '0.9rem' }}>{jokeText}</div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" style={{ ...baseBtn, background: '#10b981', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningJokeDone}>
                          Done
                        </button>
                        <button type="button" style={{ ...baseBtn, background: '#ef4444', color: '#fff', padding: '8px 12px' }} onClick={handleOpeningActionCancel}>
                          Cancel
                        </button>
                      </div>
                    </div>
                    {errorText}
                  </div>
                </div>
              );
            }

            return null;
          })()}
          
          {/* Stage 7 retention: short delayed pre-review evidence step, not a canonical phase */}
          {retentionState === 'awaiting-response' && (() => {
            const item = retentionPlan?.selectedItems?.[retentionIndex] || null;
            const total = retentionPlan?.selectedItems?.length || 0;
            if (!item) return null;
            const prompt = formatQuestionForSpeech(item, { layout: 'multiline' });
            return (
              <div style={{ padding: '8px 12px 10px' }}>
                <div style={{
                  maxWidth: 720,
                  margin: '0 auto',
                  border: '1px solid rgba(15,118,110,0.25)',
                  borderRadius: 16,
                  background: 'rgba(240,253,250,0.94)',
                  boxShadow: '0 8px 28px rgba(15,118,110,0.10)',
                  padding: 16
                }}>
                  <div style={{ color: '#115e59', fontWeight: 800, fontSize: 14, marginBottom: 6 }}>
                    Before we review {total ? `• ${retentionIndex + 1} of ${total}` : ''}
                  </div>
                  <div style={{ color: '#374151', fontSize: 14, marginBottom: 12 }}>
                    {retentionMessage || 'Try this one. It is okay if you are not sure.'}
                  </div>
                  <div style={{
                    whiteSpace: 'pre-wrap',
                    color: '#111827',
                    fontSize: 'clamp(1rem, 2.5vw, 1.15rem)',
                    fontWeight: 750,
                    marginBottom: 12
                  }}>
                    {prompt}
                  </div>
                  <textarea
                    value={retentionAnswer}
                    onChange={(event) => setRetentionAnswer(event.target.value)}
                    placeholder={"Type your answer, or write I don't know."}
                    disabled={retentionSubmitting}
                    rows={3}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      borderRadius: 12,
                      border: '1px solid #99f6e4',
                      padding: 12,
                      fontSize: 16,
                      resize: 'vertical',
                      marginBottom: 10
                    }}
                  />
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={handleRetentionRepeat}
                      disabled={retentionSubmitting}
                      style={{
                        background: '#0f766e',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 10,
                        padding: '10px 16px',
                        fontWeight: 800,
                        cursor: retentionSubmitting ? 'not-allowed' : 'pointer',
                        opacity: retentionSubmitting ? 0.7 : 1
                      }}
                    >
                      Repeat
                    </button>
                    <button
                      type="button"
                      data-sonoma-submit onClick={handleRetentionSubmit}
                      disabled={retentionSubmitting}
                      style={{
                        background: '#c7442e',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 10,
                        padding: '10px 18px',
                        fontWeight: 800,
                        cursor: retentionSubmitting ? 'not-allowed' : 'pointer',
                        opacity: retentionSubmitting ? 0.7 : 1
                      }}
                    >
                      {retentionSubmitting ? 'Saving...' : 'Continue'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Pre-instruction baseline or explicitly unscored repeat questions */}
          {baselineState === 'awaiting-response' && (() => {
            const item = baselinePlan?.selectedItems?.[baselineIndex] || null;
            const total = baselinePlan?.selectedItems?.length || 0;
            const isPractice = baselinePlan?.mode === BASELINE_REPLAY_MODE;
            if (!item) return null;
            const prompt = formatQuestionForSpeech(item, { layout: 'multiline' });
            return (
              <div style={{ padding: '8px 12px 10px' }}>
                <div style={{
                  maxWidth: 720,
                  margin: '0 auto',
                  border: '1px solid rgba(59,130,246,0.25)',
                  borderRadius: 16,
                  background: 'rgba(239,246,255,0.92)',
                  boxShadow: '0 8px 28px rgba(30,64,175,0.10)',
                  padding: 16
                }}>
                  <div style={{ color: '#1e3a8a', fontWeight: 800, fontSize: 14, marginBottom: 6 }}>
                    {isPractice ? 'Unscored practice' : 'Before we start'} {total ? ' \u00b7 ' + (baselineIndex + 1) + ' of ' + total : ''}
                  </div>
                  <div style={{ color: '#374151', fontSize: 14, marginBottom: 12 }}>
                    {baselineMessage || "It's completely okay if you don't know this yet."}
                  </div>
                  <div style={{
                    whiteSpace: 'pre-wrap',
                    color: '#111827',
                    fontSize: 'clamp(1rem, 2.5vw, 1.15rem)',
                    fontWeight: 750,
                    marginBottom: 12
                  }}>
                    {prompt}
                  </div>
                  <AutoGrowingSonomaTextarea
                    data-sonoma-input
                    inputMode="none"
                    onPointerDown={(event) => openSonomaTextInput(event, setBaselineAnswer)}
                    onFocus={(event) => openSonomaTextInput(event, setBaselineAnswer)}
                    value={baselineAnswer}
                    onChange={(event) => setBaselineAnswer(event.target.value)}
                    placeholder={"Type your answer, or write I don't know."}
                    disabled={baselineSubmitting}
                    rows={3}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      borderRadius: 12,
                      border: '1px solid #bfdbfe',
                      padding: 12,
                      fontSize: 16,
                      resize: 'vertical',
                      marginBottom: 10
                    }}
                  />
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={handleBaselineRepeat}
                      disabled={baselineSubmitting}
                      style={{
                        background: '#2563eb',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 10,
                        padding: '10px 16px',
                        fontWeight: 800,
                        cursor: baselineSubmitting ? 'not-allowed' : 'pointer',
                        opacity: baselineSubmitting ? 0.7 : 1
                      }}
                    >
                      Repeat
                    </button>
                    <button
                      type="button"
                      data-sonoma-submit onClick={handleBaselineSubmit}
                      disabled={baselineSubmitting}
                      style={{
                        background: '#c7442e',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 10,
                        padding: '10px 18px',
                        fontWeight: 800,
                        cursor: baselineSubmitting ? 'not-allowed' : 'pointer',
                        opacity: baselineSubmitting ? 0.7 : 1
                      }}
                    >
                      {baselineSubmitting ? 'Saving...' : 'Continue'}
                    </button>
                    {isPractice && <button type="button" onClick={finishBaselineReplay} style={{ background: '#dbeafe', color: '#1e3a8a', border: 'none', borderRadius: 10, padding: '10px 14px', fontWeight: 800, cursor: 'pointer' }}>Skip practice</button>}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Complete Lesson button during test review */}
          {currentPhase === 'test' && testState === 'reviewing' && testGrade && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 14,
              padding: '10px 12px 8px'
            }}>
              <button
                type="button"
                onClick={skipTestReview}
                style={{
                  background: '#10b981',
                  color: '#fff',
                  borderRadius: 10,
                  padding: '12px 20px',
                  fontWeight: 800,
                  fontSize: 'clamp(1.05rem, 2.4vw, 1.25rem)',
                  border: 'none',
                  boxShadow: '0 4px 16px rgba(16,185,129,0.35)',
                  cursor: 'pointer'
                }}
              >
                Complete Lesson
              </button>
            </div>
          )}
          
          {/* Lesson recovery actions; fresh lessons start without a Begin click. */}
          {(() => {
            const needLessonEntry = currentPhase === 'idle';
            if (!needLessonEntry || openingActionActive || showWords) return null;
            if (baselineState === 'greeting' || baselineState === 'awaiting-response' || retentionState === 'awaiting-response') return null;
            // Keep recovery controls hidden during the play-expiry countdown.
            if (showPlayTimeExpired) return null;

            const hasResume = !!snapshotLoaded && !!resumePhase && resumePhase !== 'idle';
            const resumingRefresh = hasResume && isLessonRefresh && !startSessionError;
            const offerResume = hasResume && !resumingRefresh;
            
            const ctaStyle = {
              background: '#c7442e',
              color: '#fff',
              borderRadius: 10,
              padding: '10px 18px',
              fontWeight: 800,
              fontSize: 'clamp(1rem, 2.6vw, 1.125rem)',
              border: 'none',
              boxShadow: '0 2px 12px rgba(199,68,46,0.28)',
              cursor: 'pointer'
            };
            
            return (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                paddingLeft: 12,
                paddingRight: 12,
                marginBottom: 4
              }}>
                {needLessonEntry && (
                  offerResume ? (
                    <>
                      <button
                        type="button"
                        style={{...ctaStyle, opacity: (audioReady && snapshotLoaded) ? 1 : 0.5}}
                        onClick={() => handleStartSessionClick()}
                        disabled={!(audioReady && snapshotLoaded) || startSessionLoading}
                      >
                        {startSessionLoading ? 'Loading...' : 'Resume'}
                      </button>
                      <button
                        type="button"
                        style={{
                          ...ctaStyle,
                          background: '#374151',
                          boxShadow: '0 2px 12px rgba(17,24,39,0.24)',
                          opacity: (audioReady && snapshotLoaded) ? 1 : 0.5
                        }}
                        onClick={async () => {
                          // Debounce: prevent concurrent executions from rapid taps
                          if (startOverInProgressRef.current) return;
                          startOverInProgressRef.current = true;
                          try {
                            await handleStartSessionClick({ ignoreResume: true, restartSavedAttempt: true });
                          } finally {
                            startOverInProgressRef.current = false;
                          }
                        }}
                        disabled={!(audioReady && snapshotLoaded) || startSessionLoading}
                      >
                        Start Over
                      </button>
                    </>
                  ) : (
                    startSessionError ? (
                      <button type="button" style={ctaStyle} onClick={() => handleStartSessionClick()}
                        disabled={startSessionLoading || !audioReady || !snapshotLoaded}>
                        Retry Lesson
                      </button>
                    ) : (
                      <span role="status" style={{ color: '#4b5563', fontWeight: 600 }}>
                        {resumingRefresh ? 'Resuming lesson...' : !snapshotLoaded ? 'Loading session...' : !audioReady ? 'Preparing audio...' : 'Preparing lesson...'}
                      </span>
                    )
                  )
                )}
                {needLessonEntry && startSessionError ? (
                  <div style={{
                    width: '100%',
                    maxWidth: 520,
                    marginTop: 10,
                    marginLeft: 'auto',
                    marginRight: 'auto',
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid rgba(239,68,68,0.35)',
                    background: 'rgba(239,68,68,0.10)',
                    color: '#7f1d1d',
                    fontSize: 13,
                    fontWeight: 650,
                    textAlign: 'center'
                  }}>
                    {startSessionError}
                  </div>
                ) : null}
              </div>
            );
          })()}

          {/* Discussion sentence control — replay is handled by clicking the transcript sentence. */}
          {currentPhase === 'discussion' && !openingActionActive && !showWords &&
           (discussionState === 'playing-greeting' || discussionState === 'playing-vocab') && (
            <div style={{
              display: 'flex',
              gap: 12,
              flexWrap: 'wrap',
              justifyContent: 'center',
              padding: '8px 4px'
            }}>
              <button
                type="button"
                onClick={() => discussionPhaseRef.current?.nextSentence()}
                style={{
                  padding: '12px 28px',
                  background: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 10,
                  fontSize: '1rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(34,197,94,0.4)',
                }}
              >
                Next
              </button>
            </div>
          )}

          {currentPhase === 'discussion' && discussionState === 'awaiting-facilitator-next' &&
            !newlyCompletedDiscussionObj && !openingActionActive && !showWords && (
            <div style={{ display: 'grid', justifyItems: 'center', gap: 6, padding: '8px 12px' }}>
              <button type="button" onClick={() => { void advanceDiscussionFacilitatorNext(); }}
                aria-label="Next objective question"
                style={{ padding: '12px 28px', background: '#c7442e', color: '#fff',
                  border: 'none', borderRadius: 10, fontSize: '1rem', fontWeight: 700, cursor: 'pointer' }}>
                Next
              </button>
              {discussionFacilitatorNextError && <p role="alert" style={{ color: '#991b1b', margin: 0 }}>{discussionFacilitatorNextError}</p>}
            </div>
          )}
          {currentPhase === 'discussion' && discussionState === 'generating-facilitator-next' && (
            <div role="status" style={{ textAlign: 'center', padding: '12px', color: '#475569' }}>
              Preparing the next question...
            </div>
          )}
          {/* Feedback is a complete learner-controlled moment. Next reveals the
              follow-up question; raising a hand stays available before and after. */}
          {currentPhase === 'discussion' && discussionState === 'awaiting-next' && !newlyCompletedDiscussionObj && !openingActionActive && !showWords && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 12px' }}>
              <button
                type="button"
                onClick={() => discussionPhaseRef.current?.nextReplyPart()}
                aria-label="Next question"
                style={{ padding: '12px 28px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 10, fontSize: '1rem', fontWeight: 700, cursor: 'pointer' }}
              >
                Next
              </button>
            </div>
          )}
          {/* Teaching controls (footer) */}
          {currentPhase === 'teaching' && !openingActionActive && !showWords && (
            <div style={{
              display: 'flex',
              gap: 12,
              flexWrap: 'wrap',
              justifyContent: 'center',
              padding: '8px 4px'
            }}>
              {(teachingStage === 'idle' || teachingStage === 'concept' || teachingStage === 'definitions' || teachingStage === 'lecture' || teachingStage === 'examples') && (
                <>
                  <button
                    onClick={nextSentence}
                    disabled={teachingLoading || (ttsUnskippable && engineState === 'playing')}
                    style={{
                      padding: '12px 28px',
                      background: (teachingLoading || (ttsUnskippable && engineState === 'playing')) ? '#9ca3af' : 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: 10,
                      fontSize: '1rem',
                      fontWeight: 600,
                      cursor: (teachingLoading || (ttsUnskippable && engineState === 'playing')) ? 'not-allowed' : 'pointer',
                      boxShadow: '0 4px 16px rgba(34, 197, 94, 0.4)',
                      opacity: (teachingLoading || (ttsUnskippable && engineState === 'playing')) ? 0.7 : 1
                    }}
                  >
                    {teachingLoading
                      ? 'Loading...'
                      : teachingStage === 'idle'
                        ? 'Begin'
                        : isInSentenceMode
                          ? 'Next Sentence'
                          : teachingStage === 'definitions'
                            ? 'Continue to Lesson'
                            : teachingStage === 'lecture'
                              ? 'Continue to Examples'
                              : 'Complete Teaching'
                    }
                  </button>
                </>
              )}
            </div>
          )}
          
          {/* Exercise conversation chat input */}
          {currentPhase === 'exercise' &&
           (exerciseState === 'chatting' || exerciseState === 'awaiting-response') &&
           !openingActionActive && !showWords && (
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              padding: '4px 12px',
              marginBottom: 4,
            }}>
              {exerciseGradePending && exerciseState === 'chatting' && (
                <div role="alert">
                  {SAVED_ANSWER_RETRY_MESSAGE} <button type="button" onClick={() => exercisePhaseRef.current?.retrySavedAnswer()}>Retry saved answer</button>
                </div>
              )}
              {exerciseState === 'chatting' && (() => {
                const q = currentExerciseQuestion;
                const mc = isMultipleChoice(q);
                const tf = !mc && isTrueFalse(q);
                if (!mc && !tf) return null;
                const raw = Array.isArray(q?.options) ? q.options : (Array.isArray(q?.choices) ? q.choices : []);
                const letters = ['A', 'B', 'C', 'D'];
                const anyLabel = /^\s*\(?[A-Z]\)?\s*[\.:)\-]\s*/i;
                const choices = tf
                  ? ['True', 'False'].map(value => ({ label: value, value }))
                  : letters.slice(0, Math.min(4, Math.max(2, raw.length || 4)))
                    .map((letter, i) => ({
                      label: letter,
                      value: String(raw[i] ?? '').trim().replace(anyLabel, '').trim() || letter,
                    }));
                return (
                  <div style={{ display: 'flex', flex: '1 1 100%', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginBottom: 4 }}>
                    {choices.map(choice => (
                      <button
                        key={choice.label}
                        type="button"
                        onClick={() => {
                          exercisePhaseRef.current?.submitMessage(choice.value);
                          setSelectedExerciseAnswer('');
                        }}
                        style={{
                          background: '#1f2937', color: '#fff', border: 'none',
                          borderRadius: 8, padding: '8px 12px', minHeight: 40,
                          minWidth: 56, maxWidth: '100%', fontWeight: 800, cursor: 'pointer',
                          textAlign: mc ? 'left' : 'center', whiteSpace: 'normal', overflowWrap: 'anywhere',
                          boxShadow: '0 2px 6px rgba(0,0,0,0.18)',
                        }}
                      >{mc ? `${choice.label}. ${choice.value}` : choice.label}</button>
                    ))}
                  </div>
                );
              })()}
              <AutoGrowingSonomaTextarea
                placeholder="Type your answer..."
                value={selectedExerciseAnswer}
                data-sonoma-input
                inputMode="none"
                onPointerDown={(event) => openSonomaTextInput(event, setSelectedExerciseAnswer)}
                style={{
                  flex: 1,
                  padding: '10px 16px',
                  border: '1px solid #bdbdbd',
                  borderRadius: 6,
                  fontSize: 'max(16px, clamp(0.95rem, 1.6vw, 1.05rem))',
                  outline: 'none',
                  background: '#fff',
                  color: '#111827',
                }}
                onChange={(e) => setSelectedExerciseAnswer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (selectedExerciseAnswer.trim()) {
                      exercisePhaseRef.current?.submitMessage(selectedExerciseAnswer);
                    }
                  }
                }}
              />
              <button data-sonoma-submit
                type="button"
                disabled={!selectedExerciseAnswer.trim()}
                style={{
                  background: '#c7442e',
                  color: '#fff',
                  borderRadius: 8,
                  padding: '10px 20px',
                  fontWeight: 700,
                  fontSize: 'clamp(0.9rem, 1.5vw, 1rem)',
                  border: 'none',
                  cursor: !selectedExerciseAnswer.trim() ? 'not-allowed' : 'pointer',
                  opacity: !selectedExerciseAnswer.trim() ? 0.6 : 1,
                  boxShadow: '0 2px 8px rgba(199,68,46,0.28)',
                  whiteSpace: 'nowrap',
                }}
                onClick={() => {
                  if (selectedExerciseAnswer.trim()) {
                    exercisePhaseRef.current?.submitMessage(selectedExerciseAnswer);
                  }
                }}
              >
                Send
              </button>
              <div style={{
                fontSize: '0.8rem',
                color: '#6b7280',
                fontWeight: 600,
                whiteSpace: 'nowrap',
              }}>
                Q {exerciseCurrentQuestionIndex + 1}/{exerciseTotalQuestions}
              </div>
            </div>
          )}

          {currentPhase === 'discussion' && discussionRestoreWarning && (
            <div role="status" style={{ padding: '8px 12px', color: '#92400e', fontSize: 13,
              background: '#fffbeb', borderRadius: 8, margin: '0 12px 8px' }}>
              {discussionRestoreWarning}
            </div>
          )}
          {/* Discussion chat input — shown when in the Socratic conversation */}
          {currentPhase === 'discussion' &&
           (discussionState === 'chatting' || discussionState === 'awaiting-response') &&
           !openingActionActive && !showWords && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '4px 12px',
              marginBottom: 4,
            }}>
              <AutoGrowingSonomaTextarea
                placeholder="Share your thoughts..."
                value={discussionResponse}
                data-sonoma-input
                inputMode="none"
                style={{
                  flex: 1,
                  padding: '10px 16px',
                  border: '1px solid #bdbdbd',
                  borderRadius: 6,
                  fontSize: 'max(16px, clamp(0.95rem, 1.6vw, 1.05rem))',
                  outline: 'none',
                  background: '#fff',
                  color: '#111827',
                }}
                onFocus={noteSonomaLearnerActivity}
                onPointerDown={(event) => { noteSonomaLearnerActivity(); openSonomaTextInput(event, setDiscussionResponse); }}
                onChange={(e) => { setDiscussionResponse(e.target.value); noteSonomaLearnerActivity(); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitDiscussionResponse();
                  }
                }}
              />
              <button data-sonoma-submit
                type="button"
                disabled={!discussionResponse.trim()}
                style={{
                  background: '#c7442e',
                  color: '#fff',
                  borderRadius: 8,
                  padding: '10px 20px',
                  fontWeight: 700,
                  fontSize: 'clamp(0.9rem, 1.5vw, 1rem)',
                  border: 'none',
                  cursor: !discussionResponse.trim() ? 'not-allowed' : 'pointer',
                  opacity: !discussionResponse.trim() ? 0.6 : 1,
                  boxShadow: '0 2px 8px rgba(199,68,46,0.28)',
                  whiteSpace: 'nowrap',
                }}
                onClick={submitDiscussionResponse}
              >
                Send
              </button>
              {discussionObjectivesInfo.total > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDiscussionObjectives(true)}
                  title="View learning objectives"
                  style={{
                    background: discussionObjectivesInfo.completed === discussionObjectivesInfo.total
                      ? 'rgba(199,68,46,0.12)' : 'rgba(107,114,128,0.10)',
                    border: 'none',
                    borderRadius: 8,
                    padding: '4px 10px',
                    cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: 5,
                    fontSize: '0.8rem',
                    color: discussionObjectivesInfo.completed === discussionObjectivesInfo.total ? '#c7442e' : '#6b7280',
                    whiteSpace: 'nowrap',
                    fontWeight: 600,
                  }}
                >
                  <span style={{ fontSize: 13 }}>&#9989;</span>
                  {discussionObjectivesInfo.completed}/{discussionObjectivesInfo.total}
                </button>
              )}
            </div>
          )}

          {/* A failed model response must never become a fabricated teaching turn. */}
          {currentPhase === 'discussion' &&
           discussionState === 'reply-unavailable' &&
           !openingActionActive && !showWords && (
            <div role="alert" style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexWrap: 'wrap',
              gap: 10,
              margin: '4px 12px 8px',
              padding: '10px 14px',
              background: '#fff7ed',
              border: '1px solid #fdba74',
              borderRadius: 8,
              color: '#7c2d12',
              fontSize: '0.95rem',
            }}>
              <span>Ms. Sonoma couldn't respond. Your answer is still here.</span>
              <button
                type="button"
                onClick={() => discussionPhaseRef.current?.retryReply()}
                style={{
                  background: '#c7442e',
                  border: 'none',
                  borderRadius: 6,
                  color: '#fff',
                  fontWeight: 700,
                  padding: '8px 14px',
                  cursor: 'pointer',
                }}
              >
                Retry reply
              </button>
            </div>
          )}

          {/* Write each Worksheet/Test answer on paper before proceeding. */}
          {(['worksheet', 'test'].includes(currentPhase) &&
            (currentPhase === 'worksheet' ? worksheetState : testState) === 'awaiting-writing' &&
            !openingActionActive && !showWords) && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', padding: '6px 12px' }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: '#374151', textAlign: 'center' }}>
                Write your answer on your paper. {paperWritingGraceMinutes > 0 ? `You have ${paperWritingGraceMinutes} minute${paperWritingGraceMinutes === 1 ? '' : 's'} before reminders begin.` : 'Press Next when finished.'}
              </span>
              <button type="button" data-sonoma-writing-next
                onClick={() => {
                  if (currentPhase === 'worksheet') worksheetPhaseRef.current?.continueAfterWriting();
                  else testPhaseRef.current?.continueAfterWriting();
                }}
                style={{ background: '#c7442e', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 24px', minHeight: 44, fontWeight: 800, cursor: 'pointer' }}>
                Next
              </button>
            </div>
          )}

          {/* Q&A footer for phases 2-5 */}
          {(() => {
            const qaPhase = ['comprehension', 'worksheet', 'test'].includes(currentPhase) ? currentPhase : null;
            const awaitingAnswer =
              (qaPhase === 'comprehension' && comprehensionState === 'awaiting-answer') ||

              (qaPhase === 'worksheet' && worksheetState === 'awaiting-answer') ||
              (qaPhase === 'test' && testState === 'awaiting-answer');

            if (!qaPhase || !awaitingAnswer || openingActionActive || showWords) return null;

            const q =
              qaPhase === 'comprehension' ? currentComprehensionQuestion :

              qaPhase === 'worksheet' ? currentWorksheetQuestion :
              currentTestQuestion;

            const isMc = isMultipleChoice(q);
            const isTf = !isMc && isTrueFalse(q);
            const isFill =
              (qaPhase === 'worksheet' && !isMc && !isTf) ||
              (qaPhase === 'test' && ((q?.type === 'fill' || q?.type === 'fib' || q?.sourceType === 'fib') || (!isMc && !isTf))) ||
              (qaPhase === 'comprehension' && !isMc && !isTf);





            const getOpts = () => {
              if (isTf) return ['True', 'False'];
              const raw = Array.isArray(q?.options) ? q.options : (Array.isArray(q?.choices) ? q.choices : []);
              const labels = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
              const anyLabel = /^\s*\(?[A-Z]\)?\s*[\.:\)\-]\s*/i;
              return raw.filter(Boolean).map((o, i) => ({
                key: labels[i] || String(i),
                label: labels[i] || '',
                value: String(o ?? '').trim().replace(anyLabel, '').trim()
              }));
            };

            const currentValue =
              qaPhase === 'comprehension' ? comprehensionAnswer :

              qaPhase === 'worksheet' ? worksheetAnswer :
              testAnswer;

            const setValue = (v) => {
              if (qaPhase === 'comprehension') setComprehensionAnswer(v);

              else if (qaPhase === 'worksheet') setWorksheetAnswer(v);
              else if (qaPhase === 'test') setTestAnswer(v);
            };

            const onSubmit = (value) => {
              if (qaPhase === 'comprehension') submitComprehensionAnswer(value);
              else if (qaPhase === 'worksheet') submitWorksheetAnswer(value);
              else if (qaPhase === 'test') submitTestAnswer(value);
            };

            const isSubmitting = (
              (qaPhase === 'comprehension' && comprehensionSubmitting) ||
              (qaPhase === 'worksheet' && worksheetSubmitting) ||
              (qaPhase === 'test' && testSubmitting)
            );

            const canSubmit = !isSubmitting && !!String(currentValue || '').trim();

            const quickContainerStyle = {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexWrap: 'wrap',
              gap: 8,
              paddingLeft: isMobileLandscape ? 12 : '4%',
              paddingRight: isMobileLandscape ? 12 : '4%',
              marginBottom: 6
            };

            const quickButtonStyle = {
              background: '#1f2937',
              color: '#fff',
              borderRadius: 8,
              padding: '8px 12px',
              minHeight: 40,
              minWidth: 56,
              fontWeight: 800,
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(0,0,0,0.18)'
            };

            const options = getOpts();

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '4px 0' }}>
                {gradingRetry?.phase === qaPhase && gradingRetry.question === q && !isSubmitting && (
                  <div role="alert">{SAVED_ANSWER_RETRY_MESSAGE} <button type="button" onClick={() => onSubmit(gradingRetry.answer)}>Retry saved answer</button></div>
                )}
                {(isMc || isTf) && (
                  <div style={quickContainerStyle}>
                    {isTf && (
                      <>
                        {['True', 'False'].map((val) => (
                          <button
                            key={val}
                            type="button"
                            style={quickButtonStyle}
                            onClick={() => {
                              onSubmit(val);
                            }}
                          >
                            {val}
                          </button>
                        ))}
                      </>
                    )}

                    {isMc && (
                      (() => {
                        const count = Math.min(4, Math.max(2, options.length || 4));
                        const letters = ['A', 'B', 'C', 'D'].slice(0, count);
                        return letters.map((letter, idx) => {
                          const val = options[idx]?.value || letter;
                          return (
                            <button
                              key={letter}
                              type="button"
                              style={{ ...quickButtonStyle, maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: 'left' }}
                              onClick={() => {
                                onSubmit(val);
                              }}
                            >
                              {letter + '. ' + (options[idx]?.value || '')}
                            </button>
                          );
                        });
                      })()
                    )}
                  </div>
                )}

                {isFill && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      style={{
                        background: '#c7442e',
                        color: '#fff',
                        borderRadius: 8,
                        padding: '8px 12px',
                        minHeight: 40,
                        border: 'none',
                        cursor: 'pointer',
                        display: 'grid',
                        placeItems: 'center',
                        fontWeight: 600,
                        boxShadow: '0 2px 6px rgba(0,0,0,0.25)'
                      }}
                      aria-label="Voice input"
                      title="Hold to talk"
                      onClick={() => {
                        // TODO: implement mic recording
                      }}
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path d="M12 14a3 3 0 003-3V7a3 3 0 10-6 0v4a3 3 0 003 3z" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                        <path d="M19 11a7 7 0 01-14 0" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                        <path d="M12 21v-4" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    </button>
                    <AutoGrowingSonomaTextarea
                      ref={answerInputRef}
                      data-sonoma-input
                      inputMode="none"
                      placeholder="Type your answer..."
                      value={currentValue}
                      style={{
                        flex: 1,
                        padding: '10px 16px',
                        border: '1px solid #bdbdbd',
                        borderRadius: 6,
                        fontSize: 'max(16px, clamp(0.95rem, 1.6vw, 1.05rem))',
                        outline: 'none',
                        background: '#fff',
                        color: '#111827'
                      }}
                      onFocus={noteSonomaLearnerActivity}
                      onPointerDown={(event) => { noteSonomaLearnerActivity(); openSonomaTextInput(event, setValue); }}
                      onChange={(e) => { setValue(e.target.value); noteSonomaLearnerActivity(); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          onSubmit();
                        }
                      }}
                    />
                    <button
                      type="button"
                      data-sonoma-submit onClick={onSubmit}
                      disabled={!canSubmit}
                      style={{
                        background: canSubmit ? '#c7442e' : '#9ca3af',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 10,
                        padding: '10px 16px',
                        fontWeight: 800,
                        cursor: canSubmit ? 'pointer' : 'not-allowed',
                        minHeight: 40,
                        opacity: isSubmitting ? 0.7 : 1
                      }}
                    >
                      {isSubmitting ? 'Loading...' : 'Submit'}
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {showVisualAids && planEnt?.visualAids && Array.isArray(visualAidsData) && visualAidsData.length > 0 && (
        <SessionVisualAidsCarousel
          visualAids={visualAidsData}
          onClose={() => setShowVisualAids(false)}
          onExplain={handleExplainVisualAid}
          onViewAid={recordVisualAidUsed}
          videoRef={videoRef}
          isSpeaking={engineState === 'playing'}
        />
      )}
      
      {showGames && planEnt?.games && (() => {
        const phaseName = getCurrentPhaseName();
        const timerType = phaseName ? currentTimerMode[phaseName] : null;
        const timerNode = (phaseTimers && phaseName && timerType === 'play') ? (
          <SessionTimer
            key={`games-timer-${phaseName}-${timerType}-${timerRefreshKey}`}
            phase={phaseName}
            timerType={timerType}
            totalMinutes={getCurrentPhaseTimerDuration(phaseName, timerType)}
            goldenKeyBonus={timerType === 'play' && goldenKeysEnabledRef.current !== false ? goldenKeyBonus : 0}
            isPaused={timerPaused}
            lessonKey={lessonKey}
            phaseProgress={calculateTimerProgress(getCurrentPhaseName())}
            onTimerClick={handleTimerClick}
          />
        ) : null;

        return (
          <GamesOverlay
            onClose={() => setShowGames(false)}
            playTimer={timerNode}
          />
        );
      })()}

      {/* Fullscreen Play Timer - mirrors play timer display only (does not control timers) */}
      {showFullscreenPlayTimer && (
        <FullscreenPlayTimerOverlay
          isOpen={showFullscreenPlayTimer}
          secondsRemaining={playTimerDisplayRemaining}
          isPaused={timerPaused}
          onClose={() => setShowFullscreenPlayTimer(false)}
        />
      )}
      
      {/* Play Time Expired Overlay - V1 parity: full-screen overlay outside main container */}
      {showPlayTimeExpired && playExpiredPhase && (
        <PlayTimeExpiredOverlay
          isOpen={showPlayTimeExpired}
          phase={playExpiredPhase}
          lessonKey={lessonKey}
          isPaused={timerPaused}
          muted={isMuted}
          onComplete={handlePlayExpiredComplete}
          onStartNow={handlePlayExpiredStartNow}
        />
      )}
      
      
      {/* Work Timer Expired - Skip Play Overlay: play-dependent-on-work mode */}
      {showWorkExpiredSkipPlay && workExpiredNextPhase && (
        <PlayTimeExpiredOverlay
          isOpen={showWorkExpiredSkipPlay}
          variant={sonomaWorkReward?.settings?.style === 'countup' ? 'play-forfeited' : 'work-expired'}
          phase={workExpiredNextPhase}
          lessonKey={lessonKey}
          isPaused={timerPaused}
          muted={isMuted}
          onComplete={handleWorkExpiredSkipPlayComplete}
        />
      )}
      {/* Timer Control Overlay - Facilitator controls for timer and golden key */}
      {showTimerControl && (
        <TimerControlOverlay
          isOpen={showTimerControl}
          onClose={() => setShowTimerControl(false)}
          lessonKey={lessonKey}
          phase={getCurrentPhaseName()}
          timerType={currentTimerMode[getCurrentPhaseName()] || 'work'}
          totalMinutes={getCurrentPhaseTimerDuration(getCurrentPhaseName(), currentTimerMode[getCurrentPhaseName()] || 'work')}
          goldenKeysEntitled={!!planEnt?.goldenKeyFeatures}
          goldenKeysEnabled={!!planEnt?.goldenKeyFeatures && goldenKeysEnabledRef.current !== false}
          goldenKeyBonus={!!planEnt?.goldenKeyFeatures && goldenKeysEnabledRef.current !== false ? goldenKeyBonus : 0}
          isPaused={timerPaused}
          remainingSeconds={
            (currentTimerMode[getCurrentPhaseName()] || 'work') === 'play'
              ? playTimerDisplayRemaining
              : workTimerDisplayRemaining
          }
          onUpdateTime={(seconds) => {
            const phaseName = getCurrentPhaseName();
            const mode = phaseName ? (currentTimerMode[phaseName] || 'work') : 'work';
            try {
              timerServiceRef.current?.setPhaseElapsedSeconds?.(phaseName, mode, seconds);
            } catch (err) {
              console.warn('[SessionPageV2] Timer adjust failed:', err);
            }
            // Force timer refresh to pick up new elapsed time from the engine
            setTimerRefreshKey(k => k + 1);
            persistTimerStateNow('timer-adjust');
          }}
          onTogglePause={handleTimerPauseToggle}
          hasGoldenKey={goldenKeysEnabledRef.current !== false && hasGoldenKey}
          isGoldenKeySuspended={isGoldenKeySuspended}
          onApplyGoldenKey={handleApplyGoldenKeyForLesson}
          onSuspendGoldenKey={handleSuspendGoldenKey}
          onUnsuspendGoldenKey={handleUnsuspendGoldenKey}
          onOpenLearnerSettings={learnerProfile ? () => setShowTimerSettingsEdit(true) : undefined}
        />
      )}

      {/* Learner Settings Edit Overlay - opened from Timer Controls */}
      {showTimerSettingsEdit && learnerProfile && (
        <SessionLearnerSettingsOverlay
          learnerId={learnerProfile.id}
          onClose={() => setShowTimerSettingsEdit(false)}
        />
      )}

      {featureGateNotice ? (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            transform: 'translateX(-50%)',
            bottom: 88,
            zIndex: 30000,
            background: 'rgba(17,24,39,0.92)',
            color: '#fff',
            padding: '10px 14px',
            borderRadius: 12,
            maxWidth: 520,
            width: 'calc(100vw - 32px)',
            boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
            fontSize: 14,
            fontWeight: 700,
            textAlign: 'center'
          }}
        >
          {featureGateNotice}
        </div>
      ) : null}

      {executionEndedReason && !showTakeoverDialog && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15, 23, 42, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ maxWidth: 480, background: '#fff', borderRadius: 12, padding: 24, textAlign: 'center', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
            <h2 style={{ marginTop: 0 }}>Lesson session paused</h2>
            <p style={{ lineHeight: 1.5 }}>
              This browser no longer owns the protected lesson execution. The learner's lesson progress has been preserved and can be resumed instead of starting over.
            </p>
            {executionRecoveryError ? (
              <p style={{ color: '#b91c1c', fontSize: 14, lineHeight: 1.4 }}>{executionRecoveryError}</p>
            ) : null}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
              <button type="button" disabled={executionRecoveryLoading} onClick={handleRecoverExecution} style={{ padding: '10px 16px', borderRadius: 8, border: 0, cursor: executionRecoveryLoading ? 'wait' : 'pointer', fontWeight: 700 }}>
                {executionRecoveryLoading ? 'Resuming...' : 'Resume lesson here'}
              </button>
              <button type="button" onClick={() => { window.location.href = '/learn'; }} style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid #d1d5db', background: '#fff', cursor: 'pointer' }}>
                Return to learner home
              </button>
            </div>
          </div>
        </div>
      )}
      {showTakeoverDialog && (
        <SessionTakeoverDialog
          existingSession={conflictingSession}
          onTakeover={handleSessionTakeover}
          onCancel={handleCancelTakeover}
          isTakenOver={isTakenOverNotification}
        />
      )}

      {/* Mastery feedback is never timed away. It is queued through refresh and
          presented at a pause, above the Sonoma keyboard, until acknowledged. */}
      {canShowDiscussionAwardNotice && (
        <div role="dialog" aria-modal="true" aria-label="Learning goal reached" style={{
          position: 'fixed', inset: 0, zIndex: 12050,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 16, background: 'rgba(15,23,42,0.25)',
        }}>
          <div style={{ width: 'min(92vw, 390px)', background: '#fff', borderRadius: 16,
            padding: '20px 22px', boxShadow: '0 10px 38px rgba(0,0,0,0.24)',
            border: '2px solid #c7442e', textAlign: 'center' }}>
            <div style={{ color: '#c7442e', fontSize: 13, fontWeight: 850, letterSpacing: 1, textTransform: 'uppercase' }}>
              {newlyCompletedDiscussionObj.source === 'facilitator' ? 'Facilitator awarded this goal' : 'Goal Reached!'}
            </div>
            {newlyCompletedDiscussionObj.text && (
              <p style={{ color: '#374151', fontSize: 16, lineHeight: 1.5, margin: '12px 0' }}>
                {newlyCompletedDiscussionObj.text}
              </p>
            )}
            <p style={{ color: '#475569', fontWeight: 700, margin: '10px 0 18px' }}>
              {newlyCompletedDiscussionObj.completedCount} of {newlyCompletedDiscussionObj.totalCount} goals completed
            </p>
            <button type="button" disabled={discussionAwardSaving}
              onClick={() => { void acknowledgeDiscussionObjectiveNotice(); }}
              style={{ padding: '12px 28px', background: '#c7442e', color: '#fff', border: 'none',
                borderRadius: 10, fontSize: 16, fontWeight: 750,
                cursor: discussionAwardSaving ? 'wait' : 'pointer' }}>
              {discussionAwardSaving ? 'Saving...' : 'Got it'}
            </button>
          </div>
        </div>
      )}
      <FacilitatorOverrideModal
        open={sonomaStallOverrideOpen}
        onClose={() => setSonomaStallOverrideOpen(false)}
        teacher="Ms. Sonoma" targetType="stall"
        targets={(sonomaWorkReward?.stalls || [])
          .filter(row => !(sonomaWorkReward?.corrections || []).some(c => c.turnId === row.turnId))
          .map(row => ({ id: row.turnId, text: `${row.stage || 'Lesson'} response stall at ${Math.floor(row.elapsedSeconds / 60)}m ${row.elapsedSeconds % 60}s` }))}
        onOutcome={(_index, row, { feedback }) => {
          const current = sonomaWorkRewardRef.current;
          const next = correctWorkTimerStall(current, row?.id, feedback);
          if (!next || next === current) return false;
          commitSonomaWorkReward(next);
          const turn = { id: row.id, phase: currentPhaseRef.current, turnKind: 'facilitator-correction' };
          sendSonomaPacingEvent('facilitator_stall_corrected', turn, 0, { eventSuffix: 'stall-correction', metadata: { reason: feedback } });
          return true;
        }}
      />
      <FacilitatorOverrideModal
        open={discussionUniversalOverride >= 0 && showDiscussionObjectives}
        onClose={() => setDiscussionUniversalOverride(-1)} teacher="Ms. Sonoma"
        selectedIndex={Math.max(0, discussionUniversalOverride)}
        targets={discussionObjectivesList.map((text, i) => ({
          id: `discussion-goal-${i}`, text, completed: discussionCompletedIndices.includes(i),
          source: discussionFacilitatorOverrides[i] ? 'facilitator' : 'ai',
        }))}
        onOutcome={facilitatorFulfillDiscussionObjective}
        busy={discussionOverrideBusy}
      />      {['comprehension', 'exercise', 'worksheet', 'test'].includes(currentPhase) &&
        questionOverrideContext[currentPhase]?.question && (
        <button type="button" onClick={() => {
          audioEngineRef.current?.pause?.();
          setQuestionOverrideError('');
          setQuestionOverridePhase(currentPhase);
        }} style={{ position: 'fixed', right: 12, top: 82, zIndex: 2500,
          padding: '8px 11px', borderRadius: 9, border: '1px solid #94a3b8',
          background: '#fff', color: '#334155', fontSize: 12, fontWeight: 700 }}>
          Facilitator: question
        </button>
      )}
      {questionOverrideError && <div role="alert" style={{ position: 'fixed', top: 130, right: 12, zIndex: 2501, color: '#991b1b', background: '#fff', padding: 8 }}>{questionOverrideError}</div>}
      <FacilitatorOverrideModal
        open={Boolean(questionOverridePhase && openedQuestion)}
        onClose={() => setQuestionOverridePhase(null)} teacher="Ms. Sonoma"
        targetType="question"
        targets={openedQuestion ? [{ ...openedQuestion, text: openedQuestion.question }] : []}
        onRegenerate={replaceSonomaQuestion}
        allowSourceRevision={canReviseOpenedQuestionSource}
        onSourceRevision={reviseSonomaQuestionSource}
      />      {currentPhase === 'discussion' && queuedDiscussionQuestion && !discussionQuestionOverrideOpen && (
        <button type="button" onClick={() => setDiscussionQuestionOverrideOpen(true)}
          style={{ position: 'fixed', top: 82, right: 12, zIndex: 2500,
            border: '1px solid #94a3b8', background: '#fff', color: '#334155',
            borderRadius: 8, padding: '8px 11px', fontSize: 12, fontWeight: 700 }}>
          Facilitator: next question
        </button>
      )}
      <FacilitatorOverrideModal
        open={discussionQuestionOverrideOpen && !!queuedDiscussionQuestion && currentPhase === 'discussion'}
        onClose={() => setDiscussionQuestionOverrideOpen(false)} teacher="Ms. Sonoma" targetType="question"
        targets={queuedDiscussionQuestion ? [{ id: 'discussion-pending-question', question: queuedDiscussionQuestion }] : []}
        onRegenerate={regenerateSonomaDiscussionQuestion}
      />      {/* Discussion objectives overlay */}
      {showDiscussionObjectives && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 12000,
            background: 'rgba(0,0,0,0.45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => { setShowDiscussionObjectives(false); setShowFullDiscussionObjectives(false); setDiscussionUniversalOverride(-1); }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: 18,
              width: 'min(92vw, 400px)',
              maxHeight: '80dvh',
              display: 'flex', flexDirection: 'column',
              boxShadow: '0 12px 48px rgba(0,0,0,0.18), 0 0 0 2px #c7442e',
              overflow: 'hidden',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '16px 20px 12px',
              borderBottom: '1px solid #f3f4f6',
            }}>
              <div>
                <div style={{ color: '#c7442e', fontWeight: 800, fontSize: 11, letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 2 }}>Learning Goals</div>
                <div style={{ color: '#6b7280', fontSize: 12 }}>{discussionObjectivesInfo.completed} of {discussionObjectivesInfo.total} completed</div>
              </div>
              <button
                type="button"
                onClick={() => { setShowDiscussionObjectives(false); setShowFullDiscussionObjectives(false); setDiscussionUniversalOverride(-1); }}
                style={{
                  background: '#f3f4f6', border: 'none', color: '#6b7280',
                  borderRadius: 8, width: 32, height: 32, cursor: 'pointer',
                  display: 'grid', placeItems: 'center', fontSize: 18, fontFamily: 'inherit',
                }}
                aria-label="Close"
              >&#215;</button>
            </div>
            {/* Progress bar */}
            <div style={{ height: 4, background: '#f3f4f6', flexShrink: 0 }}>
              <div style={{
                height: '100%',
                width: `${discussionObjectivesInfo.total ? (discussionObjectivesInfo.completed / discussionObjectivesInfo.total) * 100 : 0}%`,
                background: '#c7442e',
                transition: 'width 0.4s ease',
                borderRadius: '0 2px 2px 0',
              }} />
            </div>
            {discussionOverrideError && <div role='alert' style={{ color: '#b91c1c', padding: '8px 20px' }}>{discussionOverrideError}</div>}
            {/* Objectives list */}
            <div style={{ overflowY: 'auto', padding: '8px 0 16px' }}>
              {discussionObjectivesList.length === 0 ? (
                <div style={{ color: '#9ca3af', fontSize: 13, padding: '16px 20px' }}>Loading objectives…</div>
              ) : discussionObjectivesList.map((obj, i) => {
                const done = discussionCompletedIndices.includes(i);
                const learnerText = done ? obj : (discussionObjectiveClues[i] || `Goal ${i + 1}`);
                return (
                  <div key={i} style={{
                    display: 'flex', alignItems: 'flex-start', gap: 10,
                    padding: '11px 20px',
                    borderBottom: '1px solid #f3f4f6',
                  }}>
                    <span style={{ fontSize: 15, flexShrink: 0, marginTop: 1 }}>{done ? '\u2705' : '\u2B1C'}</span>
                    <button type="button" onClick={() => setDiscussionUniversalOverride(i)} style={{
                      background: 'none', border: 'none', padding: 0, flex: 1, textAlign: 'left',
                      cursor: 'pointer', color: done ? '#111827' : '#6b7280', fontSize: 13, lineHeight: 1.5,
                    }}>{learnerText}</button>
                    {discussionFacilitatorOverrides[i] && (
                      <span style={{ fontSize: 11, color: '#475569' }}>Facilitator fulfilled</span>
                    )}</div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
