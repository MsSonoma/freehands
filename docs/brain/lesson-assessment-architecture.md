# Lesson Assessment Architecture

## Restart practice versus baseline

Any pre-instruction opening, including a deliberate restart or reopening after a reload with no instructional checkpoint, prefers a valid unseen baseline. If prior exposure leaves no eligible fresh items, offer up to two previously seen, non-overlapping questions as visibly unscored practice, with a direct skip to instruction. Do not route their presentation, repeats, answers, or completion into baseline state, assessment snapshots, grading, transcripts, or mastery evidence. The replay does not create or overwrite a baseline result; eligibility still reports prior_exposure. A real resume never inserts replay; qualifying retention still runs first, and a partial valid fresh baseline stays scored as before.

The replay question card owns its Skip practice styling independently of the opening activities. Its regression test renders the actual replay and baseline branches and checks the skip handoff.

## Mr. Slate early conclusion

The facilitator may pause an attempt, offer an independent assessment covering only independently ready objectives, or conclude without a test. A concluded attempt closes the execution and preserves the review record without awarding whole-lesson mastery. Approved questions and evaluated responses are bound to the execution and used for refresh recovery. A concluded attempt can settle daily scheduling without becoming a source of whole-lesson review material. A regular full independent test retains its existing flow.

## First spoken line timing

As soon as an authorized Sonoma baseline starts, prepare the lesson overview, objectives, and the first overview speech clip in the background. Use the assessment-isolated lesson, never its baseline answers or reserved pools. This preparation does not gate, score, change, or record the baseline. Adopt it once only within the same lesson and execution, fall back to the normal Discussion requests on failure, and cancel it when the attempt or route changes. Do not play instructional content until the baseline handoff and objective checks are complete.

Slate and Webb use their own bundled welcome recordings on eligible fresh instructional launches. Slate confirms ownership and snapshot handoff before starting its recording and Liftoff preparation; Daily Review and saved attempts are unchanged. Webb first confirms occurrence permission, then allows the recording and validated objective preparation to overlap, without creating the tracked session or opening chat until the plan is ready. Renew a stale proof only after a denied start that writes nothing; do not regenerate the plan. If a recording has not actually started when the lesson is ready, cancel it. While it plays, prepare the exact first instructional clip; wait only for its handoff, never replay it on resume or add it to transcripts or evidence. Muted or autoplay-blocked recordings never delay instruction.

For a fresh, already-authorized Sonoma discussion with no prior baseline greeting, play the bundled generic recording while generating objectives and the lesson overview. The script is not an instructional transcript turn and does not start the discussion timer or grant input. Baseline, resumed sessions, and explicit phase jumps do not replay it. Request the first instructional clip as soon as its text is ready, then prepare just the next clip while playing the current one. Neither a later clip nor optional legacy Teaching work blocks the opening. The objective plan still gates instructional playback and chat. Report the prerecorded clip fetch separately from synthesis, and keep its first-voice sample distinct from the generated overview sample.

Measure fresh openings separately: Sonoma baseline uses scripted text, Sonoma discussion can request objectives and an overview concurrently, Slate prepares Liftoff, and Webb prepares objectives before its greeting. Measure first speech synthesis, time after its audio is ready, and successful browser playback rather than captions or animated video. The durations of simultaneous operations must not be added. Report failed or muted openings separately and do not mix refreshed/resumed sessions with new ones.

## Sonoma speech requests

Foreground playback and speculative prefetch share one exact-text in-flight synthesis and a ten-item browser memory cache. Keep casing because it can change how acronyms are pronounced. Only two speculative requests may run at once; immediate playback skips that limit. A speculative failure adds no retry or warm-up calls, and later playback may retry. No server audio cache or durable retention.

## Initial lesson loading

Webb opens the exact Syllabus lesson before any unused library or history download; a legacy launch without a lesson URL keeps its old resume lookup. Slate reads the exact lesson and restores its snapshot concurrently. Sonoma can download bundled public lesson content while authorization runs, but displays it only after authorization and never speculatively fetches private content. Ownership, PIN and resume checks, evidence requirements, objectives, AI opening, and timer rules remain unchanged.

## Evaluator outage and recovery

Judging transport is shared across teachers for timeouts, aborts, and transient retries. A retry uses the same submitted answer; a stale response cannot overwrite a newer question. A technical outage is not evidence of an incorrect answer. Sonoma preserves formal-test answers as ungraded and does not record an unavailable baseline/retention judgment as failed mastery. When a saved practice answer is still open, reuse it rather than requiring new input. Webb retains the submitted writing; if a judgment succeeded and only the follow-up reply failed, retry the reply without grading again. Slate retries the saved answer idempotently. Subject-specific scoring, voice/recording, and lesson/play timers remain separate.

## How It Works

### Core Design: Arrays as Source of Truth

When a student loads a lesson, the system generates 4 shuffled question arrays that represent their progress through that lesson:

1. **generatedComprehension** - Questions for Comprehension phase (Ask/Feedback)
2. **generatedExercise** - Questions for Exercise phase (interactive practice)
3. **generatedWorksheet** - Questions for Worksheet phase (PDF printable)
4. **generatedTest** - Questions for Test phase (final assessment)

These arrays are **the canonical source of progress**. They persist across browser sessions via localStorage, ensuring:
- Same shuffled order when student returns to lesson
- Student picks up right where they left off
- Consistent question sequence across all 4 phases unless refresh button clicked

### Data Flow

```
Supabase lesson file (questions array)
  ↓
buildQAPool (shuffle with crypto-random)
  ↓
4 generated arrays (ONE TIME on lesson load)
  ↓
localStorage (persist after generation/restore on load)
  ↓
Phase rendering (use arrays[phaseIndex])

### Question Mix (80/20)

- Each phase array targets roughly 80% Multiple Choice/True-False (primary) and 20% Fill-in-the-Blank/Short Answer (secondary).
- Comprehension is blended first, then Exercise is blended from the remainder to avoid duplicate questions between the two phases.
- Worksheet and Test arrays each blend independently using the same 80/20 rule.
- If a category is short (e.g., not enough MC/TF), the blender backfills from whatever remains so targets are still met.
```

### Lesson Data State

`lessonData` state holds the full lesson record from Supabase:
- `title` - Display in header
- `filename` - Lesson identifier
- `grade` - Grade level
- `subject` - Subject area
- `vocab` - Vocabulary terms for display
- `teachingNotes` - Content for Teaching phase
- `questions` - Source array for generating shuffled question arrays

Modern generated lessons may also contain reserved, non-instructional pools: `baseline`, `test`, legacy `retention`, `dailyFollowup`, and `weeklyReview`. Daily/Weekly pools are never added to the four lesson phase arrays or stored in lesson-progress localStorage. They are selected later by the authorized Follow-Up service and persisted in review tables.

**lessonData is READ-ONLY after load** - it provides reference content but does NOT drive phase rendering. The 4 generated arrays are what determine which questions appear in each phase.

### Pools Are Eliminated

Previous architecture had `compPool` and `exercisePool` states that acted as "refill buckets" when arrays ran out. This created sync problems:
- Stale pool data from previous lesson contaminating current lesson
- Complex fallback logic (try array → fallback to pool → slice pool → refill pool)
- Redundant caching of same data in multiple places

**New design**: No pools. Arrays are fixed-length and cannot be refilled. If student completes all questions in a phase, array is exhausted and phase ends.

### Refresh Button Reshuffles

Only user action that generates new arrays is clicking the **Refresh** button:
1. Calls `buildQAPool` with current `lessonData.questions`
2. Generates 4 brand new shuffled arrays
3. Resets all phase indexes to 0
4. Saves new arrays to localStorage
5. Student starts lesson fresh with new random order

### Atomic localStorage Restore

On lesson load, system checks localStorage for previously generated arrays. Validation is all-or-nothing:

**Validation checks**:
1. Do all 4 array keys exist in localStorage?
2. Does the stored lesson filename match current `lessonParam`?
3. Is first question from each array found in `lessonData.questions`?

**If all checks pass**: Restore all 4 arrays + phase indexes from localStorage (student continues where left off)

**If any check fails**: Generate 4 fresh arrays from `lessonData.questions` (student starts new shuffled sequence)

No partial restore - either restore all 4 arrays or regenerate all 4.

### Question Selection

Each phase uses simple direct indexing:

```javascript
const currentQuestion = generatedComprehension[comprehensionIndex]
```

No fallbacks. No pool slicing. No refill logic. If index exceeds array length, phase is complete.

### Test Phase Responsiveness

- `handleGoTest` keeps `canSend` true while the first question TTS plays, so MC/TF buttons render immediately even during audio playback.
- `speakingLock` is bypassed when `phase === 'test' && subPhase === 'test-active'`, allowing quick-answer controls to stay visible while Ms. Sonoma is speaking.
- After each test answer, `testActiveIndex` advances and `canSend` is re-enabled before feedback/next-question TTS finishes, so learners can answer the next item without waiting for audio to end.

### Storage Keys

localStorage uses lesson-specific keys:
- `session_comprehension_${lessonParam}` - Comprehension questions
- `session_exercise_${lessonParam}` - Exercise questions  
- `session_worksheet_${lessonParam}` - Worksheet questions
- `session_test_${lessonParam}` - Test questions
- `session_comprehension_index_${lessonParam}` - Progress in Comprehension
- `session_exercise_index_${lessonParam}` - Progress in Exercise

When lesson changes, new keys are used automatically (old lesson arrays stay in storage but are not loaded).

## What NOT To Do

### ❌ Don't add pool states
Arrays are the only source. No backup buckets.

### ❌ Don't add fallback logic to question selection
If array[index] is undefined, phase is complete. Don't try to refill from anywhere.

### ❌ Don't regenerate arrays on every render
Arrays are generated ONCE per lesson load (either fresh or restored from localStorage). Only refresh button triggers regeneration.

### ❌ Don't do partial localStorage restore
Either restore all 4 arrays (full match) or regenerate all 4 (any mismatch). Never restore some arrays and regenerate others.

### ❌ Don't store arrays in multiple places
localStorage is persistence layer. React state is runtime layer. No database storage of shuffled arrays (too much data, no value).

### ❌ Don't use lessonData.questions for phase rendering
lessonData is reference data for title/vocab/teachingNotes and source for array generation. Once arrays are generated, lessonData.questions is not touched.

### Don't mix Follow-Up pools into lesson arrays
`dailyFollowup` and `weeklyReview` are held-out roles. Keep them out of comprehension, exercise, worksheet, Test, recovery, refresh, and snapshot selection.

## Key Files

### src/app/session/page.js
- Lines ~1040-1043: `generatedComprehension`, `generatedExercise`, `generatedWorksheet`, `generatedTest` state
- Lines ~1735-1756: `buildQAPool` callback with validation (checks lessonData matches lessonParam)
- Lines ~1815-1866: localStorage restore logic with content mismatch detection
- Lines ~4419-4433: Array generation on lesson load
- Lines ~5722-5733: Question selection for Comprehension phase (direct array indexing)

### src/app/session/utils/assessmentGenerationUtils.js
- Lines 79-114: `buildQAPool` utility - Fisher-Yates shuffle with crypto-random, deduplication, validation

### src/app/session/hooks/usePhaseHandlers.js
- Phase transition handlers that increment indexes and trigger saves

### localStorage API
- `getItem`/`setItem` for persistence
- Keys scoped to `lessonParam` (lesson filename)
- JSON serialization for arrays

## Common Patterns

### Generate arrays on lesson load
```javascript
useEffect(() => {
  if (!lessonData?.questions?.length) return;
  
  // Try restore from localStorage
  const restoredComp = tryRestoreArray('comprehension', lessonParam);
  const restoredExer = tryRestoreArray('exercise', lessonParam);
  const restoredWork = tryRestoreArray('worksheet', lessonParam);
  const restoredTest = tryRestoreArray('test', lessonParam);
  
  // Validate all 4 arrays match current lesson
  if (allArraysValid(restoredComp, restoredExer, restoredWork, restoredTest, lessonData)) {
    // Restore all 4
    setGeneratedComprehension(restoredComp);
    setGeneratedExercise(restoredExer);
    setGeneratedWorksheet(restoredWork);
    setGeneratedTest(restoredTest);
  } else {
    // Regenerate all 4
    const freshComp = buildQAPool(lessonData, 'comprehension');
    const freshExer = buildQAPool(lessonData, 'exercise');
    const freshWork = buildQAPool(lessonData, 'worksheet');
    const freshTest = buildQAPool(lessonData, 'test');
    
    setGeneratedComprehension(freshComp);
    setGeneratedExercise(freshExer);
    setGeneratedWorksheet(freshWork);
    setGeneratedTest(freshTest);
  }
}, [lessonData, lessonParam]);
```

### Select question for phase
```javascript
const currentQuestion = generatedComprehension[comprehensionIndex];
if (!currentQuestion) {
  // Phase complete
  return null;
}
```

### Save progress after each answer
```javascript
const handleNextQuestion = () => {
  const newIndex = comprehensionIndex + 1;
  setComprehensionIndex(newIndex);
  localStorage.setItem(`session_comprehension_index_${lessonParam}`, newIndex.toString());
};
```

### Refresh button reshuffles
```javascript
const handleRefresh = () => {
  const freshComp = buildQAPool(lessonData, 'comprehension');
  const freshExer = buildQAPool(lessonData, 'exercise');
  const freshWork = buildQAPool(lessonData, 'worksheet');
  const freshTest = buildQAPool(lessonData, 'test');
  
  setGeneratedComprehension(freshComp);
  setGeneratedExercise(freshExer);
  setGeneratedWorksheet(freshWork);
  setGeneratedTest(freshTest);
  
  // Reset all indexes
  setComprehensionIndex(0);
  setExerciseIndex(0);
  
  // Persist new arrays
  localStorage.setItem(`session_comprehension_${lessonParam}`, JSON.stringify(freshComp));
  localStorage.setItem(`session_exercise_${lessonParam}`, JSON.stringify(freshExer));
  localStorage.setItem(`session_worksheet_${lessonParam}`, JSON.stringify(freshWork));
  localStorage.setItem(`session_test_${lessonParam}`, JSON.stringify(freshTest));
  
  // Reset indexes in storage
  localStorage.setItem(`session_comprehension_index_${lessonParam}`, '0');
  localStorage.setItem(`session_exercise_index_${lessonParam}`, '0');
};
```
