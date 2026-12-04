"use client";

import { createLearnerProfileSavedEvent, learnerProfileSavedEventForAudience, LEARNER_HOME_SETTINGS_AUDIENCE } from './learnerSettingsApplication.mjs';

const CHANNEL_NAME = 'ms-learner-settings';
const EVENT_NAME = 'ms:learner-settings-patch';

export function broadcastLearnerSettingsPatch(learnerId, patch) {
  if (typeof window === 'undefined') return;
  const message = createLearnerProfileSavedEvent(learnerId, patch);
  if (!message) return;

  try {
    const bc = new BroadcastChannel(CHANNEL_NAME);
    bc.postMessage(message);
    bc.close();
  } catch {}

  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: message }));
  } catch {}
}

export function subscribeLearnerSettingsPatches(handler, { audience = 'active-lesson' } = {}) {
  if (typeof window === 'undefined') return () => {};
  if (typeof handler !== 'function' || audience !== LEARNER_HOME_SETTINGS_AUDIENCE) return () => {};

  const deliver = (value) => {
    const message = learnerProfileSavedEventForAudience(value, audience);
    if (message) handler(message);
  };
  const onMessage = (evt) => deliver(evt?.data);
  const onEvent = (evt) => deliver(evt?.detail);

  let bc = null;
  try {
    bc = new BroadcastChannel(CHANNEL_NAME);
    bc.addEventListener('message', onMessage);
  } catch {
    bc = null;
  }

  try {
    window.addEventListener(EVENT_NAME, onEvent);
  } catch {}

  return () => {
    try {
      if (bc) {
        bc.removeEventListener('message', onMessage);
        bc.close();
      }
    } catch {}
    try {
      window.removeEventListener(EVENT_NAME, onEvent);
    } catch {}
  };
}
