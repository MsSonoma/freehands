import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const page = fs.readFileSync(new URL('../page.jsx', import.meta.url), 'utf8')
const studio = fs.readFileSync(new URL('../WebbWritingStudio.jsx', import.meta.url), 'utf8')
const chatRoute = fs.readFileSync(new URL('../../../api/webb-chat/route.js', import.meta.url), 'utf8')
const chatCompletion = fs.readFileSync(new URL('../../../lib/webbChatCompletion.mjs', import.meta.url), 'utf8')
const route = fs.readFileSync(new URL('../../../api/webb-objectives/route.js', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../../../lib/webbObjectiveEvaluation.mjs', import.meta.url), 'utf8')
const model = fs.readFileSync(new URL('../../../lib/webbLearningModel.mjs', import.meta.url), 'utf8')
const historyOverlay = fs.readFileSync(new URL('../../../components/syllabus/LessonHistoryOverlay.js', import.meta.url), 'utf8')

test('objective coverage cannot fabricate a writing note', () => {
  assert.match(route, /noteReadyIndices/)
  assert.match(route, /Array\.isArray\(understoodIndices\) \? understoodIndices/)
  assert.match(route, /!understood\.has\(i\)/)
  assert.doesNotMatch(route, /createVerbatimLearnerRecord/)
  assert.match(page, /mergeWebbObjectiveResult/)
  assert.match(page, /Let's save that to our notes\./)
  assert.match(page, /Goal achieved &middot; Note saved/)
})

test('composition needs source-verified notes while discussion uses demonstrated comprehension', () => {
  assert.match(page, /hasAllWritingReadyNotes\(objectives, learnerNotes\)/)
  assert.match(page, /understoodIndices: current\.understoodObj/)
  assert.match(page, /allObjectivesMet: progress\.allObjectivesMet/)
  assert.doesNotMatch(page, /learnerNotes\[i\]\?\.text \|\| '\.\.\.'/)
  assert.doesNotMatch(page, /Note unavailable/)
})

test('Mrs. Webb captures the focused objective question separately from the full conversational reply', () => {
  assert.match(chatRoute, /structuredObjectiveReplyInstruction/)
  assert.match(chatRoute, /"objectivePrompt" must copy ONLY that exact question verbatim from reply/)
  assert.match(chatRoute, /requestWebbStructuredReply/)
  assert.match(chatCompletion, /reply\.includes\(candidate\)/)
  assert.match(chatCompletion, /response_format: \{ type: 'json_object' \}/)
  assert.match(page, /remainingObjectives: startupObjectives/)
  assert.match(page, /function objectivePromptMessage/)
  assert.match(page, /data\.objectivePrompt/)
})

test('writing studio keeps objective context and learner-controlled commit gates', () => {
  assert.match(page, /<WebbWritingStudio/)
  assert.match(page, /objective=\{currentWritingObjective\}/)
  assert.match(page, /objectivePrompt=\{currentWritingObjectivePrompt\}/)
  assert.match(page, /objectivePromptCaptured=\{currentWritingObjectivePromptCaptured\}/)
  assert.match(studio, /Mrs\. Webb asked/)
  assert.match(studio, /Learning objective/)
  assert.match(studio, /\{currentObjectivePrompt\}/)
  assert.match(studio, /Your research note/)
  assert.match(studio, />\s*Previous attempt\s*</)
  assert.match(studio, /'Try again'/)
  assert.match(studio, /finalView \? 'Your essay' : 'Your essay so far'/)
  assert.match(studio, /webb-writing-glow/)
  assert.match(studio, /'Next sentence'/)
  assert.match(studio, /'Finish essay'/)
  assert.match(page, /function handleNextWritingSentence\(\)/)
  assert.match(page, /onNextSentence=\{handleNextWritingSentence\}/)
  assert.doesNotMatch(page, /setTimeout\(\(\) => \{[\s\S]{0,500}WEBB_WRITING_SUBPHASES\.COMMITTED/)
  assert.doesNotMatch(studio, /learnerNotes/)
})

test('topic and conclusion explain their paragraph jobs without pretending they are research notes', () => {
  assert.match(page, /This is your topic sentence\. Its job is to tell the reader what your whole paragraph will be about\./)
  assert.match(page, /This is your concluding sentence\. Its job is to bring your paragraph to a clear ending\./)
  assert.match(studio, /You are not turning a research note into a sentence here\./)
  assert.match(studio, /You are not turning one research note into a sentence here/)
  assert.match(studio, /Concluding sentence/)
  assert.match(route, /A topic introduces the big idea/)
  assert.match(route, /a conclusion closes the previously accepted ideas/)
  assert.match(model, /A topic sentence is a structural opening, not a conversion of one research note/)
  assert.match(model, /A conclusion is a structural ending, not a conversion of one research note/)
  assert.doesNotMatch(model, /shape the first note as opening content|shape the final note as closing content/)
})

test('learner can temporarily toggle from sentence writing to the accepted essay without advancing', () => {
  assert.match(studio, /const \[essayPeek, setEssayPeek\] = useState\(false\)/)
  assert.match(studio, /setEssayPeek\(false\)[\s\S]*\[open, activeIndex, subphase\]/)
  assert.match(studio, /entries\.length > 0/)
  assert.match(studio, /essayPeek \? 'Back to writing' : 'View essay'/)
  assert.match(studio, /These are the sentences you have finished\. Your current sentence stays saved while you look\./)
  assert.match(studio, /!showEssayPeek && \[WEBB_WRITING_SUBPHASES\.FOCUS, WEBB_WRITING_SUBPHASES\.REVIEW\]/)
  assert.doesNotMatch(studio, /showEssayPeek[\s\S]{0,1200}onNextSentence/)
})

test('writing evaluation is aware of ordered essay position without taking learner authorship', () => {
  assert.match(route, /SLOT_FIT/)
  assert.match(route, /ADDS_NEW_INFORMATION/)
  assert.match(route, /PARAGRAPH_FIT/)
  assert.match(route, /prior_accepted_learner_sentences/)
  assert.match(page, /writingTotalObjectives: totalSentences/)
  assert.match(page, /writingPriorSentences: priorSentences/)
  assert.match(page, /positionFit: evaluation\.positionFit, slotFit: evaluation\.slotFit/)
  assert.match(model, /accepted: accuracy === 'correct' && sentenceOk === true && fitsSlot && addsForAcceptance && fitsParagraph/)
  assert.match(route, /Do not require a transition word/)
  assert.match(route, /research notes are the learner-authored content boundary/i)
  assert.match(page, /slot\.role === 'body' && slot\.sourceObjectiveIndices\?\.length && !slotSource\.notes\.length/)
})

test('writing resume restores the durable composition stage instead of re-entering research', () => {
  assert.match(model, /WEBB_SNAPSHOT_VERSION = 10/)
  assert.match(model, /OBJECTIVE_BLUEPRINT_WEBB_COMPOSITION_PROTOCOL_VERSION/)
  assert.match(model, /upgradePreviousCompositionSnapshot/)
  assert.match(model, /restoreWebbCompositionState/)
  assert.match(page, /let composition = restoreWebbCompositionState/)
  assert.match(page, /composition\.webbStage === WEBB_SESSION_STAGES\.RESEARCH/)
  assert.match(page, /pendingWritingReviewRef\.current = composition\.pendingWritingReview/)
  assert.match(page, /submitWritingAttemptRef\.current/)
  assert.match(page, /reuseMessage: pending\.message/)
  assert.match(page, /writingSubphase: WEBB_WRITING_SUBPHASES\.COMMITTED/)
  assert.match(page, /webbStageRef\.current !== WEBB_SESSION_STAGES\.RESEARCH/)
  assert.match(page, /webbStage: requestedStage/)
})

test('keyboard-visible writing keeps objective, note, retry context, and sentence input in the compact stack', () => {
  assert.match(studio, /keyboardCompact/)
  assert.match(studio, /Mrs\. Webb asked/)
  assert.match(studio, /Your research note/)
  assert.match(studio, /Previous attempt/)
  assert.match(studio, /rows=\{keyboardCompact \? 2 : 4\}/)
  assert.match(studio, /minHeight: keyboardCompact \? 52 : 132/)
  assert.match(studio, /fontSize: keyboardCompact \? 16/)
})

test('writing storage state is explicit and Mrs. Webb source stays free of mojibake', () => {
  assert.match(studio, /storageWarning = ''/)
  assert.match(page, /storageWarning=\{storageError\}/)
  const mojibake = /\uFFFD|Ã|Â|â€|â€™|â†|â”|ðŸ/u
  for (const source of [page, studio, model, historyOverlay]) assert.doesNotMatch(source, mojibake)
  assert.match(model, /\["“\]/)
  assert.match(model, /\["”\]/)
})

test('finished essays stay in the current Writing Studio instead of the retired copy-down view', () => {
  assert.match(page, /open=\{isChatting && \(writingMode \|\| essayMode\)\}/)
  assert.match(page, /subphase=\{essayMode \? WEBB_WRITING_SUBPHASES\.COMMITTED : writingSubphase\}/)
  assert.match(page, /finalView=\{essayMode\}/)
  assert.match(page, /writingAllAccepted && essay \? \(\) => setEssayMode\(true\) : handleStartWriting/)
  assert.doesNotMatch(page, /Essay full-screen overlay|Copy It Down|Copy it onto paper/)
  assert.match(studio, /finalView \? 'Your essay' : 'Your essay so far'/)
  assert.match(studio, /Complete Lesson/)
  assert.match(studio, /Back to lesson/)
})

test('normal Mrs. Webb chat input is hidden while active writing uses the Writing Studio', () => {
  assert.match(page, /\{isChatting && !writingMode && \(/)
  assert.match(page, /open=\{isChatting && \(writingMode \|\| essayMode\)\}/)
})
test('startup preparation errors do not imply learner work was lost before input opens', () => {
  assert.match(page, /Mrs\. Webb could not prepare this lesson yet\. Please retry\./)
  assert.doesNotMatch(page, /no answer has been lost/)
})

test('Mrs. Webb cannot expose first-turn input before objective tracking is ready', () => {
  const start = page.indexOf('const selectLesson = useCallback(async (lesson, forceNew = false) => {')
  const end = page.indexOf('async function submitWritingAttempt', start)
  assert.ok(start >= 0 && end > start)
  const startup = page.slice(start, end)
  const prepareObjectives = startup.indexOf('startupObjectives = await ')
  assert.match(startup, /const prepareObjectives = \(\) => generateObjectives\(lesson,/)
  assert.match(startup, /startupObjectives = await \(openingProbe \? openingProbe\.span\('planningMs', prepareObjectives\) : prepareObjectives\(\)\)/)
  const startSession = startup.indexOf('await startProtectedInstructionalSession({')
  const loadExposure = startup.indexOf('await loadPriorObjectiveExposure(startupObjectives, lesson)')
  const openChat = startup.indexOf('setPhase(PHASE.CHATTING)')
  assert.ok(prepareObjectives >= 0, 'objectives must be awaited during startup')
  assert.ok(startSession > prepareObjectives, 'the startup plan is defined before requesting an execution')
  assert.match(startup, /beforeStart: forceNew \? undefined : prepareAfterPermission/)
  assert.match(startup, /if \(forceNew\) await prepareAfterPermission\(\)/)
  assert.ok(loadExposure > startSession, 'prior exposure must be loaded after evidence/session initialization')
  assert.ok(openChat > loadExposure, 'chat input must remain closed until objective tracking is ready')
  assert.doesNotMatch(startup.slice(openChat), /generateObjectives\(lesson\)/)
  assert.match(page, /prepareWebbStartupObjectives\(/)
  assert.match(page, /shouldContinue: \(\) => run === runGenerationRef\.current/)
})


test('Mrs. Webb acknowledges resume immediately while protected state is restored', () => {
  assert.match(page, /const \[resumeBusy,\s*setResumeBusy\]\s*=\s*useState\(false\)/)
  assert.match(page, /async function handleResume\(\) \{[\s\S]*if \(resumeBusy\) return[\s\S]*setResumeBusy\(true\)/)
  assert.match(page, /finally \{[\s\S]*setResumeBusy\(false\)/)
  assert.match(page, /onClick=\{handleResume\} disabled=\{resumeBusy\}/)
  assert.match(page, /resumeBusy \? 'Resuming…' : '▶ Resume'/)
  assert.match(page, /onClick=\{handleRestartFromPrompt\} disabled=\{resumeBusy\}/)
})

test('slow writing and completion transitions expose busy state without skipping persistence', () => {
  assert.match(page, /const \[writingStartBusy,\s*setWritingStartBusy\]\s*=\s*useState\(false\)/)
  assert.match(page, /setWritingStartBusy\(true\)[\s\S]*await prepareCompositionPlan\(\)[\s\S]*await persistCompositionArtifact/)
  assert.match(page, /writingStartBusy \? 'Preparing writing…'/)

  const completionStart = page.indexOf('async function handleCompleteLesson()')
  const completionEnd = page.indexOf('async function interpretArticle()', completionStart)
  assert.ok(completionStart >= 0 && completionEnd > completionStart)
  const completion = page.slice(completionStart, completionEnd)
  const markSaving = completion.indexOf("setCompletionState('saving')")
  const persistFinal = completion.indexOf("persistCompositionArtifact({ plan: compositionPlan, accepted: acceptedSentences, status: 'final' })")
  assert.ok(markSaving >= 0 && persistFinal > markSaving, 'completion feedback must appear before the awaited server persistence step')
  assert.match(studio, /completionState === 'saving' \? 'Recording completion\.\.\.'/)
})


test('Finish essay does not second-guess or revoke previously accepted learner sentences', () => {
  const start = page.indexOf('async function finalizeCompositionDraft(')
  const end = page.indexOf('async function handleStartWriting()', start)
  assert.ok(start >= 0 && end > start)
  const finish = page.slice(start, end)
  assert.match(finish, /assembleWebbCompositionEssay\(activePlan, accepted\)/)
  assert.match(finish, /if \(!finalEssay\)/)
  assert.match(finish, /await persistCompositionArtifact\(\{ plan: activePlan, accepted, status: 'final' \}\)/)
  assert.match(finish, /setEssayMode\(true\)/)
  assert.doesNotMatch(finish, /check-paragraph|\/api\/webb-objectives|delete nextAccepted|setAcceptedSentences\(/)
  // The earlier learner-facing evaluator remains responsible for coherence.
  assert.match(page, /paragraphFit: evaluation\.paragraphFit/)
  assert.match(page, /if \(attempt\.accepted\)/)
})


test('draft and final composition saves are ordered so a late draft cannot overwrite finalization', () => {
  const start = page.indexOf('async function persistCompositionArtifact(')
  const end = page.indexOf('// Foreground and media checks', start)
  const persist = page.slice(start, end)
  assert.ok(start >= 0 && end > start)
  assert.match(persist, /const pending = compositionSaveQueueRef\.current\.then\(save, save\)/)
  assert.match(persist, /compositionSaveQueueRef\.current = pending\.catch\(\(\) => \{\}\)/)
  assert.match(persist, /await pending/)
  assert.match(persist, /const browserSessionId = getProtectedBrowserSessionId\(\)/)
})


test('new grouped writing shows a writing goal rather than re-testing the earlier comprehension question', () => {
  assert.match(page, /const currentWritingGoal = currentWritingSlot\?\.role === 'body'/)
  assert.match(page, /Turn the shared idea in these research notes into one clear, connected thought/)
  assert.match(page, /writingGoal=\{!!currentWritingGoal\}/)
  assert.match(studio, /writingGoal \? 'Writing goal' : objectivePromptCaptured/)
})


test('a consolidated essay focus does not show a retired slot rejection as the current writing instruction', () => {
  assert.match(page, /activeWritingPlan\?\.protocolVersion === WEBB_COMPOSITION_PROTOCOL_VERSION/)
  assert.match(page, /writingSubphase === WEBB_WRITING_SUBPHASES\.FOCUS\s*\? writingFallbackGuidance/)
  assert.match(page, /REVIEW still shows the current evaluator's specific feedback/)
})
