/**
 * Keep legacy Slate links stable while choosing one experience to load.
 */
export function resolveSlateRouteMode(searchParams) {
  const reviewRunId = searchParams?.get('reviewRunId')
  if (reviewRunId) return { mode: 'review', reviewRunId }
  const purpose = String(searchParams?.get('purpose') || '').trim().toLowerCase()
  if (purpose === 'instruction') {
    return {
      mode: 'instruction',
      learnerId: searchParams?.get('learnerId') || '',
      lessonKey: searchParams?.get('lessonKey') || '',
      occurrenceId: searchParams?.get('occurrenceId') || '',
    }
  }
  return { mode: 'practice' }
}
