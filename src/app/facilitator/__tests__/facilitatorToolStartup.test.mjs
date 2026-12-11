import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../page.js', import.meta.url), 'utf8')
const bridge = readFileSync(new URL('../deferFacilitatorTool.jsx', import.meta.url), 'utf8')

test('eight opened-on-demand facilitator tools are kept out of the eager dashboard imports', () => {
  const names = ['LessonHistoryOverlay', 'FacilitatorSyllabusLessonOverlay', 'SyllabusReviewOverlay', 'SyllabusPlanEditor', 'SyllabusScheduleDialog', 'SyllabusDayActionDialog', 'GeneratePortfolioModal', 'LearnersOverlay'];
  for (const name of names) {
    assert.match(page, new RegExp('const ' + name + ' = deferFacilitatorTool\\(\\(\\) => import\\(.*' + name));
    assert.doesNotMatch(page, new RegExp('import ' + name + ' from'));
  }
  assert.match(page, /import SyllabusDocument from/);
  assert.match(page, /import GatedOverlay from/);
})

test('closed tools do not trigger a download, and their old mounted lifecycle survives after first open', () => {
  assert.match(bridge, /const Tool = lazy\(load\)/);
  assert.match(bridge, /if \(!open && !opened\) return null/);
  assert.match(bridge, /if \(open\) setOpened\(true\)/);
  assert.match(bridge, /<Tool \{\.\.\.props\} \/>/);
  assert.match(page, /deferFacilitatorTool\(.*'portfolio', 'open'\)/);
  assert.match(page, /deferFacilitatorTool\(.*'learners', 'isOpen'\)/);
  assert.match(bridge, /<ToolBoundary failure=/);
  assert.match(bridge, /onClick=\{onClose\}>Cancel/);
})

test('facilitator return links and existing authentication still control which tool opens', () => {
  assert.match(page, /setLearnersOverlayOpen\(returnParams\.get\('overlay'\) === 'learners'\)/);
  assert.match(page, /setShowPortfolio\(returnParams\.get\('portfolio'\) === '1'\)/);
  assert.match(page, /open=\{showPortfolio && portfolioAllowed\}/);
  assert.match(page, /if \(!isAuthenticated\) return <main[\s\S]*?<GatedOverlay/);
})
