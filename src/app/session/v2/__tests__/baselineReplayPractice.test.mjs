import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { BASELINE_REPLAY_MODE, buildBaselinePlan, getUnscoredBaselineReplayPlan } from '../../../lib/masteryEvidence/baseline.js';

const questions = [
  { question: 'What is two plus four?', answer: 'six' },
  { question: 'Which is bigger, five or nine?', answer: 'nine' },
];
const lesson = { lessonKey: 'math/replay-fixture.json', title: 'Replay fixture', baseline: questions };
const args = { lessonKey: lesson.lessonKey, lessonData: lesson };
const keysFor = (identities) => identities.flatMap(x => [x.stableItemId && 'stable:' + x.stableItemId, x.itemContentHash && 'content:' + x.itemContentHash].filter(Boolean));

test('Dad-like restart replays the two seen questions but still has no scored baseline candidates', async () => {
  const fresh = await buildBaselinePlan(args);
  assert.equal(fresh.status, 'available');
  const seen = await buildBaselinePlan({ ...args, priorExposedKeys: keysFor(fresh.candidateIdentities) });
  assert.equal(seen.reason, 'prior_exposure');
  assert.deepEqual(seen.selectedItems, []);
  assert.equal(seen.baselineItemCount, 0);
  assert.equal(getUnscoredBaselineReplayPlan(seen), null);
  const replay = getUnscoredBaselineReplayPlan(seen, { intentionalRestart: true });
  assert.equal(replay.mode, BASELINE_REPLAY_MODE);
  assert.deepEqual(replay.selectedItems.map(item => item.question), questions.map(item => item.question));
  assert.ok(replay.selectedItems.every(item => !Object.hasOwn(item, 'evidence_purpose')));
});

test('fresh questions stay in the baseline, and overlapping items are not offered as replay', async () => {
  const fresh = await buildBaselinePlan(args);
  const partial = await buildBaselinePlan({ ...args, priorExposedKeys: keysFor(fresh.candidateIdentities.slice(0, 1)) });
  assert.equal(partial.baselineItemCount, 1);
  assert.equal(getUnscoredBaselineReplayPlan(partial, { intentionalRestart: true }), null);
  const shared = { ...args, phaseSets: { worksheet: [questions[0]] }, priorExposedKeys: keysFor(fresh.candidateIdentities) };
  const replay = getUnscoredBaselineReplayPlan(await buildBaselinePlan(shared), { intentionalRestart: true });
  assert.deepEqual(replay.selectedItems.map(item => item.question), [questions[1].question]);
  assert.equal(getUnscoredBaselineReplayPlan({ status: 'unavailable', reason: 'evidence_unavailable', replayItems: questions }, { intentionalRestart: true }), null);
});

test('replay presentation, repeat, advance, and skip bypass grading, snapshots, and evidence', () => {
  const page = readFileSync(new URL('../SessionPageV2.jsx', import.meta.url), 'utf8');
  const wrap = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start) + start.length));
  const present = wrap('const presentBaselineItem =', 'const completeBaselineAndBeginInstruction =');
  const repeat = wrap('const handleBaselineRepeat =', 'const finishBaselineReplay =');
  const submit = wrap('const handleBaselineSubmit =', 'const resetOwnedSavedAttempt =');
  for (const [block, marker] of [[present, 'getBaselineEvidenceContext(item'], [repeat, 'getBaselineEvidenceContext(item'], [submit, 'judgeAnswer(response']]) {
    const guard = block.indexOf('=== BASELINE_REPLAY_MODE)');
    assert.ok(guard >= 0 && block.indexOf(marker) > guard);
    assert.doesNotMatch(block.slice(guard, block.indexOf(marker)), /recordItemPresented|recordInteractionEvent|recordLearnerResponse|saveProgress|judgeAnswer/);
    assert.match(block.slice(guard, block.indexOf(marker)), /return;/);
  }
  const finish = wrap('const finishBaselineReplay =', 'const handleBaselineSubmit =');
  assert.match(finish, /await beginInstruction/);
  assert.doesNotMatch(finish, /record|savePhaseCompletion|updateBaselineStatus|judgeAnswer/);
  assert.match(page, /Unscored practice/);
  assert.match(page, /Skip practice/);
});

test('the optional replay does not write a new baseline status over an existing result', () => {
  const page = readFileSync(new URL('../SessionPageV2.jsx', import.meta.url), 'utf8');
  const a = page.indexOf('const replayPlan = getUnscoredBaselineReplayPlan');
  const b = page.indexOf('updateBaselineStatus', a);
  assert.ok(a >= 0 && b > a);
  assert.match(page.slice(a,b), /await activateBaseline\(replayPlan\);\s+return;/);
});

test('replay question card renders, and Skip practice hands off only unscored replay', async () => {
  const page = readFileSync(new URL('../SessionPageV2.jsx', import.meta.url), 'utf8');
  const start = page.indexOf("{baselineState === 'awaiting-response' && (() => {");
  const end = page.indexOf('{/* Complete Lesson button during test review */}', start);
  assert.ok(start >= 0 && end > start);
  const card = page.slice(start, end).trim().slice(1, -1);
  const { code } = await transform('returnCard = (' + card + ');', {
    jsc: { parser: { syntax: 'ecmascript', jsx: true }, target: 'es2022' },
  });
  const renderCard = new Function('React', 'fixture', 'let returnCard; const {' +
    'baselineState, baselinePlan, baselineIndex, BASELINE_REPLAY_MODE, formatQuestionForSpeech, ' +
    'baselineMessage, AutoGrowingSonomaTextarea, baselineAnswer, baselineSubmitting, ' +
    'handleBaselineRepeat, handleBaselineSubmit, finishBaselineReplay' +
    '} = fixture; ' + code + '; return returnCard;');
  let handoffs = 0;
  const fixture = {
    baselineState: 'awaiting-response',
    baselineIndex: 0,
    BASELINE_REPLAY_MODE,
    formatQuestionForSpeech: item => item.question,
    baselineAnswer: '',
    baselineSubmitting: false,
    AutoGrowingSonomaTextarea: () => null,
    finishBaselineReplay: () => { handoffs++; },
  };
  const replay = renderCard(React, { ...fixture, baselinePlan: { mode: BASELINE_REPLAY_MODE, selectedItems: questions } });
  assert.match(renderToStaticMarkup(replay), /Unscored practice[\s\S]*What is two plus four\?[\s\S]*Skip practice/);
  function findSkip(element) {
    if (!React.isValidElement(element)) return null;
    if (element.type === 'button' && element.props.children === 'Skip practice') return element;
    return React.Children.toArray(element.props.children).map(findSkip).find(Boolean) || null;
  }
  findSkip(replay).props.onClick();
  assert.equal(handoffs, 1);
  const normal = renderCard(React, { ...fixture, baselinePlan: { selectedItems: questions } });
  assert.match(renderToStaticMarkup(normal), /Before we start/);
  assert.equal(findSkip(normal), null);
});
