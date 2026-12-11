import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'

const gate = readFileSync(new URL('../SignupVideoGate.jsx', import.meta.url), 'utf8');

test('signup video shows a small still and keeps the compatible video URL', () => {
  assert.match(gate, /<video[\s\S]*?controls[\s\S]*?playsInline[\s\S]*?preload="metadata"[\s\S]*?poster="\/media\/signup-intro-poster\.jpg"/);
  assert.match(gate, /<source src="\/media\/Intro%20Video\.mp4" type="video\/mp4"/);
  assert.ok(statSync('public/media/signup-intro-poster.jpg').size < 130_000);
  assert.ok(statSync('public/media/Intro Video.mp4').size < 16_000_000);
});

test('onboarding progress and permissions are unaffected by media preload', () => {
  assert.match(gate, /requiredWatchPercentage = 0\.9/);
  assert.match(gate, /addEventListener\('timeupdate', handleTimeUpdate\)/);
  assert.match(gate, /addEventListener\('ended', handleEnded\)/);
  assert.match(gate, /disabled=\{!videoWatched \|\| completing\}/);
  assert.match(gate, /if \(!videoWatched\)[\s\S]*supabase\.auth\.getUser\(\)[\s\S]*markSignupVideoCompleted\(user\.id\)/);
})
