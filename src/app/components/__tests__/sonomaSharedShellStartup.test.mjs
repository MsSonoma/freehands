import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('speech recording loads only for the open non-PIN keyboard', () => {
  const keyboard = readFileSync(new URL('../SonomaKeyboard.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(keyboard, /import WebbDictationButton from/)
  assert.match(keyboard, /lazy\(\(\) => import\("[^"]*WebbDictationButton"\)/)
  assert.match(keyboard, /layout !== "pin" && rowIndex[\s\S]*<Suspense fallback=[\s\S]*<WebbDictationButton/)
  assert.match(keyboard, /catch\(\(\) => \(\{ default: DictationUnavailable \}\)\)/)
})

test('the shared header skips profile reads on headerless screens and ignores the duplicate initial session', () => {
  const header = readFileSync(new URL('../../HeaderBar.js', import.meta.url), 'utf8')
  const lookups = header.slice(header.indexOf('const [facilitatorName'), header.indexOf('}, [headerVisible]);') + 20)
  assert.match(header, /headerVisible = !\['\/session\/slate', '\/session\/webb', '\/play'\]/)
  assert.match(header, /if \(!headerVisible\) return null/)
  assert.match(lookups, /if \(!headerVisible\) return undefined;[\s\S]*getSession\(/)
  assert.match(lookups, /if \(cancelled\) return;[\s\S]*onAuthStateChange/)
  assert.match(lookups, /event === 'INITIAL_SESSION' && u\?\.id === user\?\.id/)
})
