'use client'

import { useEffect, useRef, useState } from 'react'
import { matchesLessonRefresh, takeLessonRefresh } from './lessonRefresh.mjs'

export function useLessonRefresh() {
  const entryRef = useRef(undefined)
  const [claim, setClaim] = useState(null)
  useEffect(() => {
    if (entryRef.current === undefined) entryRef.current = takeLessonRefresh()
    setClaim(entryRef.current)
  }, [])
  const stillSameLesson = matchesLessonRefresh(claim)
  useEffect(() => {
    if (claim && !stillSameLesson) setClaim(null)
  }, [claim, stillSameLesson])
  return stillSameLesson
}
