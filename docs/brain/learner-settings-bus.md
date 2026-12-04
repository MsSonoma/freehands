# Learner Settings Bus

**Status**: Canonical
**Last Updated**: 2026-12-04T01:09:21Z

## How It Works

The database is the source of truth for saved learner settings. Standard profile changes are for the next time a lesson opens. They do not replace timer, targets, rewards, or grading state in an already-open lesson. Use the live Timer Controls command to pause or adjust the current lesson. Review settings change upcoming Learn reviews through the authenticated Follow-Up settings API; an open review is not interrupted.

The Sonoma next-lesson dialog loads the selected learner's current persisted record when opened and writes only the allowed Sonoma timer and target fields. It never merges saved defaults into the active session. Opening the dialog again does not initialize from a stale in-session copy.

## Same-browser notifications

The client bus sends only a successful minimal Golden Key home-display update for the selected learner. It uses BroadcastChannel for same-browser tabs plus a same-tab event. Only the learner-home audience accepts that event; active session listeners do not apply it. Do not use this bus as cross-device synchronization or as durable storage. The owner-scoped Syllabus Realtime signal separately updates the Syllabus read model when saved review settings change.

## What Not To Do

- Do not persist patches in localStorage or broadcast before a successful save.
- Do not amend the active lesson when saving the next-lesson defaults.
- Do not use a learner profile broadcast to alter a running assessment.
- Do not infer settings before the authenticated database read completes.

## Key Files

- `src/app/lib/learnerSettingsBus.js` and `src/app/lib/learnerSettingsApplication.mjs`: home-only event and saved-default rules.
- `src/app/facilitator/learners/components/LearnerEditOverlay.jsx`: labels for next-lesson and upcoming-review settings.
- `src/app/facilitator/learners/components/SessionLearnerSettingsOverlay.jsx`: fresh, restricted next-lesson settings from in-lesson Timer Controls.
- `src/app/learn/LearnerHome.js`: learner-home display subscriber.
