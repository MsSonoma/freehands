'use client';

import { useEffect, useState } from 'react';
import LearnerEditOverlay from './LearnerEditOverlay';
import { getLearner, updateLearner } from '../clientApi';
import { selectSonomaNextLessonSettings } from '@/app/lib/learnerSettingsApplication.mjs';

const SESSION_SETTINGS_TABS = ['timers', 'targets'];

export default function SessionLearnerSettingsOverlay({ learnerId, onClose }) {
  const [loaded, setLoaded] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setLoadError('');
    getLearner(learnerId).then((profile) => {
      if (cancelled) return;
      if (String(profile?.id || '') !== String(learnerId)) {
        setLoadError('Could not load next-lesson settings for this learner.');
        return;
      }
      setLoaded(profile);
    }).catch(() => {
      if (!cancelled) setLoadError('Could not load next-lesson settings for this learner.');
    });
    return () => { cancelled = true; };
  }, [learnerId, attempt]);

  const learner = loaded && String(loaded.id) === String(learnerId) ? loaded : null;
  const persistNextLesson = async (fields) => {
    if (!learner) throw new Error('Please reload this learner’s settings.');
    const patch = selectSonomaNextLessonSettings(fields);
    if (Object.keys(patch).length) await updateLearner(learnerId, patch);
  };

  if (!learner) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sonoma-next-settings-title"
        style={{
          position: 'fixed', inset: 0, zIndex: 2147483647, padding: 16,
          background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'center',
        }}
      >
        <div style={{ width: 'min(100%, 420px)', padding: 20, borderRadius: 12, background: 'white', color: '#1f2937' }}>
          <h2 id="sonoma-next-settings-title" style={{ marginTop: 0 }}>Next-lesson settings</h2>
          {loadError ? <p role="alert">{loadError}</p> : <p role="status">Loading settings…</p>}
          {loadError && <button type="button" onClick={() => setAttempt((current) => current + 1)}>Try again</button>}
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    );
  }

  return (
    <LearnerEditOverlay
      isOpen
      learner={{ ...learner, initialTab: 'timers' }}
      visibleTabs={SESSION_SETTINGS_TABS}
      zIndex={2147483647}
      openedFromLesson
      onClose={onClose}
      onSave={persistNextLesson}
    />
  );
}
