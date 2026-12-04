/**
 * Snapshot Service - Session persistence for V2 architecture
 * 
 * Handles saving and loading session progress to/from Supabase.
 * Zero coupling to phase components - consumes events and saves state.
 * 
 * Architecture:
 * - Saves after each phase completion
 * - Atomic saves (no partial writes)
 * - Resume from last completed phase
 * - Compatible with V1 snapshot schema during migration
 * 
 * Usage:
 *   const service = new SnapshotService({ sessionId, learnerId, lessonKey });
 *   await service.initialize();
 *   await service.savePhaseCompletion('teaching', { vocabCount: 5 });
 *   const snapshot = await service.loadSnapshot();
 */

import { shouldUseAccountPersistence } from '@/app/learn/demoLearner.mjs';
import { newestSnapshot } from '@/app/lib/snapshotTakeoverHandoff.mjs';
import { canAdoptLegacyRestartSnapshot } from '@/app/lib/syllabus/restartSnapshotScope.mjs';

export class SnapshotService {
  // Private state
  #sessionId = null;
  #learnerId = null;
  #lessonKey = null;
  #occurrenceId = null;
  #resumeStartedAt = null;
  #instructionalTeacher = null;
  #supabaseClient = null;
  #forceLocalStorage = false;
  #executionSessionId = null;
  #executionBrowserSessionId = null;
  #writesFenced = false;
  #fenceReason = null;
  
  #snapshot = null;
  #lastSaveTime = null;
  #saveInProgress = false;

  #formatErrorForLog(err) {
    try {
      if (!err) return { kind: 'unknown', value: err };
      if (err instanceof Error) {
        return {
          kind: 'Error',
          name: err.name,
          message: err.message,
          stack: err.stack
        };
      }
      return {
        kind: typeof err,
        message: err.message,
        code: err.code,
        details: err.details,
        hint: err.hint,
        status: err.status,
        statusCode: err.statusCode
      };
    } catch (_) {
      return { kind: 'unformattable' };
    }
  }

  #shouldFallbackToLocalStorage(err) {
    // Common Supabase/PostgREST errors when the 'snapshots' table isn't present
    const code = err?.code;
    const message = err?.message || '';
    return (
      code === 'PGRST205' ||
      code === '42P01' ||
      /Could not find the table/i.test(message) ||
      /relation .*snapshots.* does not exist/i.test(message) ||
      /schema cache/i.test(message)
    );
  }

  #disableSupabaseForSession(reason, err) {
    if (this.#forceLocalStorage) return;
    this.#forceLocalStorage = true;
    console.warn(
      `[SnapshotService] Falling back to localStorage for this session (${reason}).`,
      this.#formatErrorForLog(err)
    );
  }
  
  constructor(options = {}) {
    this.#sessionId = options.sessionId;
    this.#learnerId = options.learnerId;
    this.#lessonKey = options.lessonKey;
    // The occurrence is part of the persisted identity for facilitator restarts.
    const routeOccurrence = typeof window !== 'undefined'
      ? new URLSearchParams(window.location?.search || '').get('occurrenceId') : null;
    const requestedOccurrence = String(options.occurrenceId || routeOccurrence || '');
    this.#occurrenceId = requestedOccurrence.startsWith('restart:') ? requestedOccurrence : null;
    if (this.#occurrenceId && typeof window !== 'undefined') {
      try { this.#resumeStartedAt = localStorage.getItem(`protected_restart_started_at:${this.#learnerId}:${this.#lessonKey}:${this.#occurrenceId}`); } catch {}
      const pathname = window.location?.pathname || '';
      this.#instructionalTeacher = pathname.startsWith('/session/slate') ? 'slate'
        : pathname.startsWith('/session/webb') ? 'webb' : 'sonoma';
    }
    this.#supabaseClient = options.supabaseClient;
    this.#forceLocalStorage = !shouldUseAccountPersistence(options.learnerId);
    
    if (!this.#sessionId) {
      throw new Error('SnapshotService requires sessionId');
    }
    
    if (!this.#learnerId) {
      throw new Error('SnapshotService requires learnerId');
    }
    
    if (!this.#lessonKey) {
      throw new Error('SnapshotService requires lessonKey');
    }
  }

  async #getAuthToken() {
    try {
      if (!this.#supabaseClient?.auth?.getSession) return null;
      const { data } = await this.#supabaseClient.auth.getSession();
      return data?.session?.access_token || null;
    } catch {
      return null;
    }
  }

  #buildSnapshotApiUrl() {
    const base = `/api/snapshots?learner_id=${encodeURIComponent(this.#learnerId)}&lesson_key=${encodeURIComponent(this.#lessonKey)}`;
    return this.#occurrenceId ? `${base}&syllabus_occurrence_id=${encodeURIComponent(this.#occurrenceId)}` : base;
  }

  async #fetchSnapshotFromServer() {
    const token = await this.#getAuthToken();
    if (!token) return null;

    try {
      const url = this.#buildSnapshotApiUrl();
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      });
      if (!resp.ok) return null;
      const json = await resp.json().catch(() => null);
      const snapshot = json?.snapshot || null;
      if (!snapshot || typeof snapshot !== 'object') return null;
      return snapshot;
    } catch (err) {
      console.error('[SnapshotService] Server load error:', this.#formatErrorForLog(err), err);
      return null;
    }
  }

  async #persistSnapshotToServer(snapshot) {
    const token = await this.#getAuthToken();
    if (!token) return { ok: false, skipped: true };

    try {
      const resp = await fetch('/api/snapshots', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          learner_id: this.#learnerId,
          lesson_key: this.#lessonKey,
          data: snapshot,
          ...(this.#occurrenceId ? { syllabus_occurrence_id: this.#occurrenceId } : {}),
          ...(this.#executionSessionId && this.#executionBrowserSessionId ? {
            require_execution_owner: true,
            execution_session_id: this.#executionSessionId,
            browser_session_id: this.#executionBrowserSessionId,
          } : {}),
        })
      });
      const json = await resp.json().catch(() => null);
      if (resp.status === 409 && json?.code === 'SNAPSHOT_OWNERSHIP_LOST') {
        this.fenceWrites(json?.endedReason || json?.state || 'ownership-lost');
        return { ok: false, ownershipLost: true };
      }
      if (!resp.ok) return { ok: false };
      if (json && json.ok === false) return { ok: false };
      return { ok: true };
    } catch (err) {
      console.error('[SnapshotService] Server save error:', this.#formatErrorForLog(err), err);
      return { ok: false };
    }
  }

  async #deleteSnapshotFromServer() {
    const token = await this.#getAuthToken();
    if (!token) return { ok: false, skipped: true };

    try {
      const baseUrl = this.#buildSnapshotApiUrl();
      const occurrenceQuery = this.#occurrenceId ? `&syllabus_occurrence_id=${encodeURIComponent(this.#occurrenceId)}` : '';
      const ownershipQuery = this.#executionSessionId && this.#executionBrowserSessionId
        ? `&require_execution_owner=1&execution_session_id=${encodeURIComponent(this.#executionSessionId)}&browser_session_id=${encodeURIComponent(this.#executionBrowserSessionId)}`
        : '';
      const url = `${baseUrl}${ownershipQuery}${occurrenceQuery}`;
      const resp = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const json = await resp.json().catch(() => null);
      if (resp.status === 409 && json?.code === 'SNAPSHOT_OWNERSHIP_LOST') {
        this.fenceWrites(json?.endedReason || json?.state || 'ownership-lost');
        return { ok: false, ownershipLost: true };
      }
      return { ok: resp.ok };
    } catch (err) {
      console.error('[SnapshotService] Server delete error:', this.#formatErrorForLog(err), err);
      return { ok: false };
    }
  }
  
  // Public API: Initialize service and load existing snapshot
  async initialize() {
    try {
      this.#snapshot = await this.loadSnapshot();
      return this.#snapshot;
    } catch (err) {
      console.error('[SnapshotService] Initialize error:', err);
      return null;
    }
  }
  
  // Public API: Load snapshot from database
  async loadSnapshot() {
    // After a takeover + reload, skip the local cache so this device always
    // reads the active device's latest Supabase snapshot, not its own stale copy.
    const skipLocal = typeof window !== 'undefined' && (() => {
      try {
        const v = sessionStorage.getItem('__snapshot_skip_local__');
        if (v) { sessionStorage.removeItem('__snapshot_skip_local__'); return true; }
        return false;
      } catch { return false; }
    })();

    if (!skipLocal) {
      // Restore strategy: localStorage first (instant), then server.
      const local = this.#loadFromLocalStorage();
      if (local) return local;
    }

    if (!this.#supabaseClient || this.#forceLocalStorage) {
      return null;
    }

    const server = await this.#fetchSnapshotFromServer();
    if (!server) return null;

    // Cache server snapshot locally for next time.
    this.#saveToLocalStorage(server);
    return server;
  }
  
  // Public API: Save phase completion
  async savePhaseCompletion(phase, phaseData = {}) {
    if (this.#writesFenced) return { success: false, blocked: true, ownershipLost: true };
    // Check prevention flag (set during lesson cleanup)
    if (typeof window !== 'undefined' && window.__PREVENT_SNAPSHOT_SAVE__) {
      console.log('[SnapshotService] Snapshot save blocked by cleanup flag');
      return { success: false, blocked: true };
    }
    
    if (this.#saveInProgress) {
      console.warn('[SnapshotService] Save already in progress, queuing...');
      // Wait for current save to complete
      await this.#waitForSaveComplete();
    }
    
    this.#saveInProgress = true;
    
    try {
      const completedPhases = this.#snapshot?.completedPhases || [];
      if (!completedPhases.includes(phase)) {
        completedPhases.push(phase);
      }
      
      const allPhaseData = {
        ...(this.#snapshot?.phaseData || {}),
        [phase]: {
          ...phaseData,
          completedAt: new Date().toISOString()
        }
      };
      
      const timerState = (phaseData && typeof phaseData === 'object' && 'timerState' in phaseData)
        ? (phaseData.timerState || null)
        : (this.#snapshot?.timerState || null);

      const transcript = (phaseData && typeof phaseData === 'object' && Object.prototype.hasOwnProperty.call(phaseData, 'transcript'))
        ? (phaseData.transcript || null)
        : (this.#snapshot?.transcript || null);
      const featureState = (phaseData && typeof phaseData === 'object' && Object.prototype.hasOwnProperty.call(phaseData, 'featureState'))
        ? (phaseData.featureState || null)
        : (this.#snapshot?.featureState || null);

      const snapshot = {
        ...(this.#occurrenceId ? { syllabusOccurrenceId: this.#occurrenceId } : {}),
        sessionId: this.#sessionId,
        learnerId: this.#learnerId,
        lessonKey: this.#lessonKey,
        currentPhase: phase,
        completedPhases: completedPhases,
        phaseData: allPhaseData,
        transcript,
        timerState,
        featureState,
        lastUpdated: new Date().toISOString()
      };

      // Always save locally first.
      this.#saveToLocalStorage(snapshot);

      // Best-effort server save (cross-device restore).
      if (this.#supabaseClient && !this.#forceLocalStorage) {
        const persisted = await this.#persistSnapshotToServer(snapshot);
        if (persisted?.ownershipLost || this.#writesFenced) {
          return { success: false, blocked: true, ownershipLost: true };
        }
      }

      this.#snapshot = snapshot;
      this.#lastSaveTime = Date.now();
      
      return snapshot;
    } catch (err) {
      console.error('[SnapshotService] Save error:', this.#formatErrorForLog(err), err);
      throw err;
    } finally {
      this.#saveInProgress = false;
    }
  }
  
  // Public API: Save progress incrementally (granular saves for V1 parity)
  // Called after each user action (sentence completion, question answered, etc.)
  async saveProgress(trigger = 'action', updateData = {}) {
    if (this.#writesFenced) return { success: false, blocked: true, ownershipLost: true };
    // Check prevention flag (set during lesson cleanup)
    if (typeof window !== 'undefined' && window.__PREVENT_SNAPSHOT_SAVE__) {
      console.log('[SnapshotService] Snapshot save blocked by cleanup flag');
      return { success: false, blocked: true };
    }
    
    if (this.#saveInProgress) {
      // Wait for the in-flight save so we don't drop critical phaseChange/seed saves.
      await this.#waitForSaveComplete();
      // If still in progress after waiting (should not happen), skip to avoid deadlock.
      if (this.#saveInProgress) return;
    }
    
    this.#saveInProgress = true;
    
    try {
      // Allow callers to override which phase receives the granular save so
      // phaseChange events can keep currentPhase in sync before checkpoints.
      const phaseOverride = updateData?.phaseOverride;
      const mergedUpdate = { ...updateData };
      if (Object.prototype.hasOwnProperty.call(mergedUpdate, 'phaseOverride')) {
        delete mergedUpdate.phaseOverride;
      }

      const currentPhase = phaseOverride || this.#snapshot?.currentPhase || 'idle';
      const allPhaseData = {
        ...(this.#snapshot?.phaseData || {}),
        [currentPhase]: {
          ...(this.#snapshot?.phaseData?.[currentPhase] || {}),
          ...mergedUpdate,
          lastAction: trigger,
          lastActionAt: new Date().toISOString()
        }
      };
      
      const transcript = (mergedUpdate && typeof mergedUpdate === 'object' && Object.prototype.hasOwnProperty.call(mergedUpdate, 'transcript'))
        ? (mergedUpdate.transcript || null)
        : (this.#snapshot?.transcript || null);
      const featureState = (mergedUpdate && typeof mergedUpdate === 'object' && Object.prototype.hasOwnProperty.call(mergedUpdate, 'featureState'))
        ? (mergedUpdate.featureState || null)
        : (this.#snapshot?.featureState || null);

      const snapshot = {
        ...(this.#occurrenceId ? { syllabusOccurrenceId: this.#occurrenceId } : {}),
        sessionId: this.#sessionId,
        learnerId: this.#learnerId,
        lessonKey: this.#lessonKey,
        currentPhase: currentPhase,
        completedPhases: this.#snapshot?.completedPhases || [],
        phaseData: allPhaseData,
        transcript,
        timerState: (mergedUpdate && typeof mergedUpdate === 'object' && 'timerState' in mergedUpdate)
          ? (mergedUpdate.timerState || null)
          : (this.#snapshot?.timerState || null),
        featureState,
        lastUpdated: new Date().toISOString()
      };

      // Always save locally first.
      this.#saveToLocalStorage(snapshot);

      // Best-effort server save (cross-device restore).
      if (this.#supabaseClient && !this.#forceLocalStorage) {
        const persisted = await this.#persistSnapshotToServer(snapshot);
        if (persisted?.ownershipLost || this.#writesFenced) {
          return { success: false, blocked: true, ownershipLost: true };
        }
      }

      this.#snapshot = snapshot;
      this.#lastSaveTime = Date.now();
      
      return snapshot;
    } catch (err) {
      console.error('[SnapshotService] Granular save error:', this.#formatErrorForLog(err), err);
      // Don't throw - granular saves should fail silently
    } finally {
      this.#saveInProgress = false;
    }
  }
  
  // Public API: Delete snapshot (session complete or restart)
  async deleteSnapshot({ confirmExecutionOwner = false } = {}) {
    // Start Over is not completion cleanup. Do not discard the local copy
    // unless the protected owner successfully cleared the server checkpoint.
    if (confirmExecutionOwner && this.#writesFenced) return { ok: false, ownershipLost: true };
    if (confirmExecutionOwner) {
      if (!this.#supabaseClient || !this.#executionSessionId || !this.#executionBrowserSessionId) return { ok: false };
      const cleared = await this.#deleteSnapshotFromServer();
      if (!cleared?.ok) return cleared || { ok: false };
    }
    // This is the copy used first on refresh.
    this.#deleteFromLocalStorage();

    // Clear common legacy/variant keys too.
    if (typeof window !== 'undefined' && !this.#occurrenceId) {
      const keys = [
        `atomic_snapshot:${this.#learnerId}:${this.#lessonKey}`,
        `atomic_snapshot:${this.#learnerId}:${this.#lessonKey}.json`,
        `snapshot:${this.#learnerId}:${this.#lessonKey}`,
        `lesson_snapshot:${this.#lessonKey}`,
      ];
      for (const k of keys) {
        try { localStorage.removeItem(k); } catch {}
      }
    }

    // Keep best-effort semantics for existing completion cleanup callers.
    if (!confirmExecutionOwner && this.#supabaseClient && !this.#forceLocalStorage) {
      await this.#deleteSnapshotFromServer();
    }

    this.#snapshot = null;
    return { ok: true };
  }
  
  // Bind durable snapshot writes to the concrete protected lesson execution.
  // Passive pre-Begin snapshot reads remain unfenced so resume can be offered.
  bindExecutionOwner({ executionSessionId, browserSessionId } = {}) {
    if (!executionSessionId || !browserSessionId) {
      throw new Error('Snapshot execution ownership requires session and browser identities');
    }
    this.#executionSessionId = executionSessionId;
    this.#executionBrowserSessionId = browserSessionId;
    this.#writesFenced = false;
    this.#fenceReason = null;
  }

  fenceWrites(reason = 'ownership-lost') {
    this.#writesFenced = true;
    this.#fenceReason = String(reason || 'ownership-lost');
    // Ownership loss freezes writes only. Learner progress remains intact locally
    // until canonical completion or an explicit Start Over deletes it.
  }

  exportSnapshotForHandoff() {
    return newestSnapshot(this.#snapshot, this.#loadFromLocalStorage());
  }

  adoptTransferredSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return false;
    if (String(snapshot.sessionId || '') !== String(this.#sessionId || '')) return false;
    if (String(snapshot.learnerId || '') !== String(this.#learnerId || '')) return false;
    if (String(snapshot.lessonKey || '') !== String(this.#lessonKey || '')) return false;
    this.#snapshot = snapshot;
    this.#saveToLocalStorage(snapshot);
    this.#lastSaveTime = Date.now();
    return true;
  }

  async offerTakeoverSnapshot({ sourceExecutionSessionId, sourceBrowserSessionId } = {}) {
    const snapshot = this.exportSnapshotForHandoff();
    if (!snapshot) return { ok: false, noSnapshot: true };
    const token = await this.#getAuthToken();
    if (!token) return { ok: false, unauthorized: true };
    try {
      const resp = await fetch('/api/snapshots', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          handoff_action: 'source_offer',
          learner_id: this.#learnerId,
          lesson_key: this.#lessonKey,
          source_execution_session_id: sourceExecutionSessionId || this.#executionSessionId,
          source_browser_session_id: sourceBrowserSessionId || this.#executionBrowserSessionId,
          data: snapshot,
          ...(this.#occurrenceId ? { syllabus_occurrence_id: this.#occurrenceId } : {}),
        }),
      });
      const result = await resp.json().catch(() => null);
      return { ok: resp.ok && result?.ok === true, ...(result || {}) };
    } catch (err) {
      console.error('[SnapshotService] Takeover source handoff error:', this.#formatErrorForLog(err));
      return { ok: false };
    }
  }

  async claimTakeoverSnapshot({ handoffId, targetExecutionSessionId, targetBrowserSessionId, attempts = 24, delayMs = 250 } = {}) {
    if (!handoffId || !targetExecutionSessionId || !targetBrowserSessionId) return { ok: false, noHandoff: true };
    const token = await this.#getAuthToken();
    if (!token) return { ok: false, unauthorized: true };
    const localCandidate = this.#loadFromLocalStorage();
    for (let attempt = 0; attempt < attempts; attempt++) {
      const allowFallback = attempt === attempts - 1;
      try {
        const resp = await fetch('/api/snapshots', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            handoff_action: 'target_claim',
            learner_id: this.#learnerId,
            lesson_key: this.#lessonKey,
            handoff_id: handoffId,
            target_execution_session_id: targetExecutionSessionId,
            target_browser_session_id: targetBrowserSessionId,
            allow_fallback: allowFallback,
            ...(localCandidate ? { data: localCandidate } : {}),
          }),
        });
        const result = await resp.json().catch(() => null);
        if (!resp.ok || result?.ok === false) return { ok: false, ...(result || {}) };
        if (result?.snapshot) {
          const adopted = this.adoptTransferredSnapshot(result.snapshot);
          return { ok: adopted, adopted, ...result };
        }
        if (result?.state !== 'pending') return { ok: false, ...(result || {}) };
      } catch (err) {
        if (attempt === attempts - 1) {
          console.error('[SnapshotService] Takeover target handoff error:', this.#formatErrorForLog(err));
          return { ok: false };
        }
      }
      if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    return { ok: false, state: 'pending' };
  }
  get writesFenced() {
    return this.#writesFenced;
  }

  get fenceReason() {
    return this.#fenceReason;
  }
  // Getters
  get snapshot() {
    return this.#snapshot;
  }

  // Reject a loaded snapshot for this execution without deleting the durable
  // lesson-scoped snapshot, which may belong to another Syllabus occurrence.
  clearLoadedSnapshot() {
    this.#snapshot = null;
  }
  
  get lastSaveTime() {
    return this.#lastSaveTime;
  }
  
  get currentPhase() {
    return this.#snapshot?.currentPhase || null;
  }
  
  get completedPhases() {
    return this.#snapshot?.completedPhases || [];
  }
  
  get phaseData() {
    return this.#snapshot?.phaseData || {};
  }
  
  // Private: Wait for save to complete
  async #waitForSaveComplete() {
    let attempts = 0;
    while (this.#saveInProgress && attempts < 50) {
      await new Promise(resolve => setTimeout(resolve, 100));
      attempts++;
    }
  }
  
  // Private: LocalStorage fallback (for testing without Supabase)
  #getLocalStorageKey() {
    const base = `atomic_snapshot:${this.#learnerId}:${this.#lessonKey}`;
    return this.#occurrenceId ? `${base}:${this.#occurrenceId}` : base;
  }
  
  #loadFromLocalStorage() {
    try {
      if (typeof window === 'undefined') return null;
      const raw = localStorage.getItem(this.#getLocalStorageKey());
      if (raw) {
        const current = JSON.parse(raw);
        if (this.#occurrenceId && current?.syllabusOccurrenceId !== this.#occurrenceId) return null;
        return current;
      }
      if (!this.#occurrenceId) return null;
      // One-time, non-destructive upgrade for an attempt begun before this fix.
      // Do not import a prior teacher's snapshot merely because the browser ID
      // was reused. It must postdate the exact attempt start and match teacher.
      const legacyRaw = localStorage.getItem(`atomic_snapshot:${this.#learnerId}:${this.#lessonKey}`);
      if (!legacyRaw) return null;
      const legacy = JSON.parse(legacyRaw);
      if (!canAdoptLegacyRestartSnapshot(legacy, {
        learnerId: this.#learnerId, lessonKey: this.#lessonKey,
        occurrenceId: this.#occurrenceId, browserSessionId: this.#sessionId,
        startedAt: this.#resumeStartedAt, teacher: this.#instructionalTeacher,
      })) return null;
      const adopted = { ...legacy, syllabusOccurrenceId: this.#occurrenceId };
      this.#saveToLocalStorage(adopted);
      return adopted;
    } catch (err) {
      console.error('[SnapshotService] LocalStorage load error:', err);
      return null;
    }
  }
  #saveToLocalStorage(snapshot) {
    try {
      if (typeof window === 'undefined') return;
      const key = this.#getLocalStorageKey();
      localStorage.setItem(key, JSON.stringify(snapshot));
    } catch (err) {
      console.error('[SnapshotService] LocalStorage save error:', err);
    }
  }
  
  #deleteFromLocalStorage() {
    try {
      if (typeof window === 'undefined') return;
      const key = this.#getLocalStorageKey();
      localStorage.removeItem(key);
    } catch (err) {
      console.error('[SnapshotService] LocalStorage delete error:', err);
    }
  }
}
