'use client'

import { useEffect, useState } from 'react'
import { REVIEW_TEACHER_IDS, REVIEW_TEACHER_SELECTION_IDS, REVIEW_TEACHERS, isReviewTeacher, normalizeReviewTeacherSelection, reviewTeacherIcon, reviewTeacherLabel, reviewTeacherSelectionIcon } from '@/app/lib/reviewTeacher.js'
import styles from './FacilitatorSyllabusLessonOverlay.module.css'

const REVIEW_TEACHER_OPTIONS = REVIEW_TEACHER_SELECTION_IDS.map((id) => REVIEW_TEACHERS[id])
const CONCRETE_TEACHER_OPTIONS = REVIEW_TEACHER_IDS.map((id) => REVIEW_TEACHERS[id])

function prettyDate(value) {
  const day = String(value || '').slice(0, 10)
  if (!day) return ''
  const parsed = new Date(`${day}T12:00:00`)
  if (Number.isNaN(parsed.getTime())) return day
  return parsed.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

function statusLabel(item = {}) {
  if (item.review_status === 'completed') return 'Completed'
  if (item.review_status === 'in_progress') return 'In progress'
  if (item.review_status === 'available') return 'Ready'
  if (item.review_status === 'no_eligible_review_material') return 'No eligible material'
  if (item.review_status === 'waiting_review_material') return 'Preparing'
  return 'Waiting for lessons'
}

function reviewTypeLabel(review = {}) {
  if (review.review_type === 'daily_review') return 'Daily Review'
  if (review.review_type === 'daily_followup') return 'Daily Follow-Up'
  if (review.review_type === 'weekly_review') return 'Weekly Review'
  return review.title || 'Review'
}

function actionLabel(item = {}, busy = false) {
  if (busy) return item.review_status === 'in_progress' ? 'Resuming...' : 'Starting...'
  if (item.review_status === 'in_progress') return 'Resume review'
  if (item.review_status === 'available') return 'Start review'
  if (item.review_status === 'no_eligible_review_material') return 'No review needed today'
  if (item.review_status === 'waiting_review_material') return 'Preparing review'
  if (item.review_status === 'completed') return 'Review completed'
  return 'Complete lessons first'
}

function LessonChecklist({ lessons = [] }) {
  if (!lessons.length) return <p>No lesson checklist is available for this review.</p>
  return (
    <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
      {lessons.map((lesson) => (
        <div
          key={lesson.id || `${lesson.lesson_key || ''}:${lesson.title || ''}`}
          style={{
            display: 'grid',
            gridTemplateColumns: '22px minmax(0,1fr)',
            gap: 8,
            alignItems: 'start',
            padding: '9px 10px',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            background: lesson.completed ? '#f7faf7' : '#fff',
            color: '#374151',
          }}
        >
          <strong aria-hidden="true" style={{ color: lesson.completed ? '#4f6b4f' : '#9ca3af' }}>
            {lesson.completed || lesson.concluded ? '\u2713' : '\u25CB'}
          </strong>
          <span>{lesson.title || 'Lesson'}{lesson.concluded ? ' — concluded; learning unresolved' : ''}</span>
        </div>
      ))}
    </div>
  )
}

export default function SyllabusReviewOverlay({
  item,
  onClose,
  onStart,
  onTeacherChange,
  allowPreReadyTeacherChange = false,
  busy = false,
} = {}) {
  const [teacher, setTeacher] = useState('slate')
  const [learnerTeacher, setLearnerTeacher] = useState('')
  const [teacherSaving, setTeacherSaving] = useState(false)
  useEffect(() => {
    setTeacher(normalizeReviewTeacherSelection(item?.review_teacher))
    setLearnerTeacher('')
  }, [item?.review_teacher, item?.cycle_key, item?.review_run_id, item?.review_card_id])

  if (!item) return null

  const historyReviews = item.item_type === 'review_history' && Array.isArray(item.reviews) ? item.reviews : []
  const historySlateCompletions = item.item_type === 'slate_review_history' && Array.isArray(item.slate_completions) ? item.slate_completions : []
  const totalHistoryCount = historyReviews.length + historySlateCompletions.length
  const isHistory = totalHistoryCount > 0
  const isSlateHistory = item.item_type === 'slate_review_history'
  const historyLabel = isHistory ? (item.title || (isSlateHistory ? 'Daily Review' : 'Review')) : ''
  const historySubjects = [...new Set([...historyReviews, ...historySlateCompletions].map((entry) => String(entry?.subject || '').trim()).filter(Boolean))]
  const headerSubject = isHistory ? (historySubjects.join(' · ') || 'Review') : (item.subject || 'Review')
  const headerTitle = isHistory ? historyLabel : (item.title || 'Review')
  const headerIcon = isHistory ? [...new Set([...historyReviews, ...historySlateCompletions].map((entry) => reviewTeacherIcon(entry?.review_teacher)))].join(' ') : reviewTeacherSelectionIcon(teacher)
  const progress = item.review_progress || {}
  const lessons = Array.isArray(progress.lessons) ? progress.lessons : []
  const canStart = !isHistory && item.review_ready === true && item.review_status !== 'completed'
  const canChooseTeacher = !isHistory
    && allowPreReadyTeacherChange
    && item.review_status !== 'completed'
    && ['daily_review', 'weekly_review'].includes(item.review_type)
    && typeof onTeacherChange === 'function'
  const learnerChooses = !allowPreReadyTeacherChange && teacher === 'learner'
  const launchTeacher = learnerChooses ? learnerTeacher : teacher
  const canLaunch = canStart && isReviewTeacher(launchTeacher)
  const completedCount = Number(progress.completed_count || 0)
  const totalCount = Number(progress.total_count || 0)

  async function handleTeacherChange(nextTeacher) {
    if (!canChooseTeacher) return
    const previousTeacher = teacher
    setTeacher(nextTeacher)
    setTeacherSaving(true)
    try {
      await onTeacherChange(item, nextTeacher)
    } catch (error) {
      setTeacher(previousTeacher)
      window.alert(error?.message || 'Could not save the review teacher')
    } finally {
      setTeacherSaving(false)
    }
  }

  return (
    <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.() }}>
      <section className={styles.overlay} role="dialog" aria-modal="true" aria-label={`${item.title || 'Review'} details`}>
        <header>
          <div>
            <p className={styles.subject}>{headerSubject}</p>
            <h2>{headerIcon} {headerTitle}</h2>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close">Close</button>
        </header>

        <div className={styles.body}>
          {isHistory ? (
            <>
              <dl className={styles.meta}>
                <div><dt>Status</dt><dd>Completed</dd></div>
                {item.planned_date && <div><dt>Date</dt><dd>{prettyDate(item.planned_date)}</dd></div>}
                <div><dt>Reviews</dt><dd>{totalHistoryCount}</dd></div>
              </dl>
              {historyReviews.map((review, index) => {
                const reviewProgress = review.review_progress || {}
                const reviewLessons = Array.isArray(reviewProgress.lessons) ? reviewProgress.lessons : []
                return (
                  <section className={styles.detailSection} key={review.id || review.cycle_key || index}>
                    <h3>{reviewTypeLabel(review)}</h3>
                    {review.description && <p>{review.description}</p>}
                    <p>{reviewTeacherIcon(review.review_teacher)} Completed with <strong>{reviewTeacherLabel(review.review_teacher)}</strong>.</p>
                    <LessonChecklist lessons={reviewLessons} />
                  </section>
                )
              })}
              {historySlateCompletions.map((completion, index) => (
                <section className={styles.detailSection} key={completion.historical_activity_id || completion.id || 'daily-review-' + index}>
                  <h3>{completion.title || 'Daily Review'}</h3>
                  <p>{reviewTeacherIcon(completion.review_teacher)} {completion.subject ? completion.subject + '. ' : ''}Completed with <strong>{reviewTeacherLabel(completion.review_teacher)}</strong>.</p>
                </section>
              ))}
            </>
          ) : (
            <>
              {item.description && <p className={styles.description}>{item.description}</p>}
              <dl className={styles.meta}>
                <div><dt>Status</dt><dd>{statusLabel(item)}</dd></div>
                {item.planned_date && <div><dt>Date</dt><dd>{prettyDate(item.planned_date)}</dd></div>}
                {totalCount > 0 && <div><dt>Lessons</dt><dd>{completedCount} of {totalCount} complete</dd></div>}
                {Number.isFinite(Number(item.review_question_count)) && Number(item.review_question_count) > 0 && <div><dt>Questions</dt><dd>{Number(item.review_question_count)}</dd></div>}
              </dl>
              <section className={styles.detailSection}>
                <h3>Teacher for this quiz</h3>
                {item.review_status === 'in_progress' && !allowPreReadyTeacherChange && !learnerChooses ? (
                  <p>{reviewTeacherIcon(teacher)} This review will continue with <strong>{reviewTeacherLabel(teacher)}</strong>.</p>
                ) : allowPreReadyTeacherChange ? (
                  <>
                    <label style={{ display: 'grid', gap: 6, maxWidth: 280 }}>
                      <span>Choose who will give the quiz</span>
                      <select value={teacher} onChange={(event) => void handleTeacherChange(event.target.value)} disabled={!canChooseTeacher || busy || teacherSaving}>
                        {REVIEW_TEACHER_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}
                      </select>
                    </label>
                    {teacher === 'learner' && <p>The learner will choose Ms. Sonoma, Mrs. Webb, or Mr. Slate when starting or resuming the review.</p>}
                  </>
                ) : learnerChooses ? (
                  canStart ? (
                    <label style={{ display: 'grid', gap: 6, maxWidth: 280 }}>
                      <span>Choose your review teacher</span>
                      <select value={learnerTeacher} onChange={(event) => setLearnerTeacher(event.target.value)} disabled={busy}>
                        <option value="">Choose a teacher</option>
                        {CONCRETE_TEACHER_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}
                      </select>
                    </label>
                  ) : <p>You can choose your review teacher after the lessons are complete.</p>
                ) : (
                  <p>{reviewTeacherIcon(teacher)} Your facilitator chose <strong>{reviewTeacherLabel(teacher)}</strong> for this review.</p>
                )}
              </section>
              {lessons.length > 0 && (
                <section className={styles.detailSection}>
                  <h3>Lessons in this review</h3>
                  <LessonChecklist lessons={lessons} />
                </section>
              )}
              {item.review_status === 'no_eligible_review_material' && <section className={styles.detailSection}><p>Today&apos;s attempts are settled. There are no eligible whole-lesson review questions for this cycle.</p></section>}
              {item.review_status === 'pending_lessons' && (
                <section className={styles.detailSection}>
                  <h3>When this becomes available</h3>
                  <p>The review unlocks after every lesson listed above is completed or deliberately concluded.</p>
                </section>
              )}
            </>
          )}
        </div>

        <footer>
          <div className={styles.secondaryActions}>
            <button type="button" onClick={onClose}>Close</button>
          </div>
          {!isHistory && (
            <button
              type="button"
              className={styles.primary}
              disabled={!canLaunch || busy || teacherSaving}
              onClick={() => canLaunch && onStart?.(item, launchTeacher)}
            >
              {canStart && !busy && teacher === 'learner'
                ? (allowPreReadyTeacherChange ? 'Learner will choose' : (canLaunch ? 'Start review' : 'Choose a teacher first'))
                : actionLabel(item, busy)}
            </button>
          )}
        </footer>
      </section>
    </div>
  )
}
