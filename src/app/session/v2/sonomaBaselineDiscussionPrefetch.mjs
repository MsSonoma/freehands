// Only ordinary instructional content crosses this boundary; the caller must
// supply the assessment-isolated lesson, never baseline answers or test pools.
export function prefetchSonomaDiscussionDuringBaseline({ lesson, prefetchSpeech, fetchImpl = fetch }) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const end = setTimeout(stop, 45000);
  const request = async (url, body) => {
    try {
      const response = await fetchImpl(url, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return !controller.signal.aborted && response.ok ? await response.json() : null;
    } catch { return null; }
  };
  const goals = request('/api/webb-objectives', { action: 'generate', lesson }).then(data =>
    Array.isArray(data?.objectives) && data.objectives.length ? data : null);
  const overview = request('/api/sonoma-discussion', { action: 'overview', lesson, vocab: lesson?.vocab || [] }).then(data =>
    typeof data?.text === 'string' && data.text.trim() ? data.text : null);
  const firstAudio = overview.then(async text => {
    if (!text || controller.signal.aborted) return;
    const first = stripSonomaDiscussionHello(text).trim().split(/(?<=[.!?])\s+(?=[A-Z\"'\u2018\u201C])/)[0]?.trim();
    if (first) await prefetchSpeech?.(first);
  }).catch(() => {});
  void Promise.all([goals, overview]).finally(() => clearTimeout(end));
  return { goals, overview, firstAudio, cancel() { clearTimeout(end); stop(); } };
}

export function stripSonomaDiscussionHello(text) {
  return String(text || '').replace(/^(?:hi|hello|hey|good morning|good afternoon)\b[^.!?]*[.!?]\s*/i, '').trim();
}
