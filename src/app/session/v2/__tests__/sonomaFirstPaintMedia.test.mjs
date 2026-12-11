import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'

test('Sonoma lesson has a lightweight first-frame poster and does not preload its full loop', () => {
  const source = readFileSync('src/app/session/v2/SessionPageV2.jsx', 'utf8')
  const video = source.match(/<video\b[^>]*src="\/media\/ms-sonoma-3\.mp4"[^>]*\/>/s)?.[0]
  assert.ok(video, 'teacher video remains available')
  assert.match(video, /preload="metadata"/)
  assert.match(video, /poster="\/media\/ms-sonoma-poster\.jpg"/)
  assert.match(video, /\bmuted\b/)
  assert.match(video, /\bplaysInline\b/)
  assert.ok(statSync('public/media/ms-sonoma-poster.jpg').size < 120_000)
  assert.ok(statSync('public/media/ms-sonoma-3.mp4').size < 12_000_000)
})

test('shared branding uses actual icon sizes and keeps the larger home hero', () => {
  for (const size of [32, 96, 180]) {
    const bytes = readFileSync('public/ms-sonoma-' + size + '.png')
    assert.equal(bytes.readUInt32BE(16), size)
    assert.equal(bytes.readUInt32BE(20), size)
    assert.ok(bytes.length < 70_000)
  }
  assert.match(readFileSync('src/app/HeaderBar.js', 'utf8'), /src="\/ms-sonoma-96\.png"/)
  assert.match(readFileSync('src/app/layout.js', 'utf8'), /ms-sonoma-32\.png/)
  assert.match(readFileSync('src/app/layout.js', 'utf8'), /ms-sonoma-180\.png/)
  assert.match(readFileSync('src/app/page.js', 'utf8'), /src="\/ms-sonoma\.png"/)
})
