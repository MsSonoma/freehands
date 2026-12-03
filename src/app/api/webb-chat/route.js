/**
 * /api/webb-chat
 * Mrs. Webb - AI conversation endpoint.
 * Facilitates lesson conversations using the globally configured model.
 * Safety-validates student input before forwarding.
 */
import { NextResponse } from 'next/server'
import { classifyConversationSafety, buildConversationSafetyContext } from '@/lib/contentSafety'
import { buildWritingGuidanceInstructions } from '@/app/lib/webbLearningModel.mjs'
import { requestWebbStructuredReply } from '@/app/lib/webbChatCompletion.mjs'
import { buildLearnerLanguageGuidance, LEARNER_LANGUAGE_MODES } from '@/app/lib/learnerLanguage.mjs'

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'
import { AI_MODEL, aiModelTemperature } from '@/app/lib/aiModel'
const OPENAI_MODEL = AI_MODEL

function structuredObjectiveReplyInstruction() {
  return [
    'Return ONLY a JSON object with exactly these keys: "reply" and "objectivePrompt".',
    '"reply" is the complete natural-language response Mrs. Webb will say to the learner.',
    'If reply contains a focused learning question that asks the learner to respond to the current concept, "objectivePrompt" must copy ONLY that exact question verbatim from reply, including its punctuation.',
    'Do not include praise, congratulations, transitions, teaching, or wording about a previous concept in objectivePrompt.',
    'If this response should not ask a focused learning question, set "objectivePrompt" to null.',
    'Never invent an objectivePrompt that is not present verbatim inside reply.',
  ].join('\n')
}

function buildResearchSystem(lesson, targetObjective, media) {
  const title   = lesson?.title   || 'this topic'
  const subject = lesson?.subject || 'general'
  const grade   = lesson?.grade   ? `Grade ${lesson.grade}` : 'elementary/middle school'
  const lines = [
    `You are Mrs. Webb, a warm and encouraging teacher.`,
    `You are helping a student learn specifically about this objective: "${targetObjective}"`,
    `Lesson: "${title}" (${subject}, ${grade}).`,
    buildLearnerLanguageGuidance({ grade }),
    `Your task:`,
    `1. In 2-3 sentences, explain that objective in simple, age-appropriate language.`,
    `2. If a video or article is available, tell the student it can help them learn more about this.`,
    `3. End with a single open-ended question like "Can you tell me, in your own words, what ${targetObjective.toLowerCase().trim().replace(/[.?!]+$/, '')} means?" — phrased naturally and warmly.`,
    `Keep it to 3-5 sentences total. Write in natural spoken language. No markdown, no bullet points.`,
  ]
  if (media?.video && !media.video.unavailable) {
    lines.push(`\nA video titled "${media.video.title || 'Educational video'}" is available and likely covers this objective.`)
  }
  if (media?.article?.title) {
    lines.push(`\nA Wikipedia article titled "${media.article.title}" is available and may explain this concept.`)
  }
  return lines.join('\n')
}

function buildSystem(lesson, media, remainingObjectives, assessmentPush = false, allObjectivesMet = false, masteryStatus = null, writingMode = false, writingNote = '', writingEvaluation = null, writingObjective = '', writingObjectiveIndex = null, writingTotalObjectives = null, writingPriorSentences = [], writingSlot = null, writingControllingIdea = '', writingSourceNotes = [], completedObjectives = [], writingReady = null, noteCaptureObjective = '', noteCaptureBodyUnit = null, deferTransitionForPlay = false, deferQuestionForPlay = false, resumeAfterPlay = false) {
  const title   = lesson?.title   || 'this topic'
  const subject = lesson?.subject || 'general'
  const grade   = lesson?.grade   ? `Grade ${lesson.grade}` : 'elementary/middle school'
  const lines = [
    `You are Mrs. Webb, a warm, encouraging, and knowledgeable teacher.`,
    `You are currently helping a student explore: "${title}" (${subject}, ${grade}).`,
    buildLearnerLanguageGuidance({
      grade,
      mode: ['no_answer', 'information_request', 'feedback', 'partial', 'incorrect'].includes(masteryStatus)
        ? LEARNER_LANGUAGE_MODES.RECOVERY
        : LEARNER_LANGUAGE_MODES.DEFAULT,
    }),
    `Your style:`,
    `- Friendly, patient, and age-appropriate.`,
    `- Ask what the student already knows; build on it.`,
    `- Keep replies short - 2 to 4 sentences - they are read aloud.`,
    `- Write in natural spoken language: no markdown, no bullet points.`,
    `- Gently redirect off-topic questions back to the lesson.`,
    `- Celebrate curiosity and effort.`,
  ]

  if (writingMode) {
    lines.push(`\n${buildWritingGuidanceInstructions(writingNote, writingEvaluation || {}, { objective: writingObjective, objectiveIndex: writingObjectiveIndex, totalObjectives: writingTotalObjectives, priorSentences: writingPriorSentences, slot: writingSlot, controllingIdea: writingControllingIdea, sourceNotes: writingSourceNotes })}`)
    return lines.filter(Boolean).join('\n')
  }

  if (allObjectivesMet && deferTransitionForPlay) {
    lines.push(
      'The research goals are complete, but the application is about to run a timed play break before the writing phase.',
      'Warmly acknowledge the learner\'s work in 1-2 short sentences. Do not mention writing, the next phase, the Start writing button, or what comes after the break.',
      'Do not announce the play break yourself. The application will immediately give the learner the dedicated playtime announcement after you finish speaking.',
    )
    return lines.filter(Boolean).join('\n')
  }

  if (allObjectivesMet && writingReady === false && String(noteCaptureObjective || '').trim()) {
    const noteUnit = noteCaptureBodyUnit && typeof noteCaptureBodyUnit === 'object' ? noteCaptureBodyUnit : {}
    lines.push(
      `\nThe learner has ALREADY demonstrated comprehension of this concept: "${noteCaptureObjective}". Do not test or re-grade mastery.`,
      `The application needs one learner-authored standalone note for later writing because the earlier answer only demonstrated the idea in context.`,
      noteUnit.rhetoricalJob ? `Private writing purpose: "${String(noteUnit.rhetoricalJob)}".` : '',
      noteUnit.connection ? `Private connection in the composition: "${String(noteUnit.connection)}".` : '',
      `Ask ONE short, concrete, age-appropriate question that lets the learner state the central idea needed for that note in their own words.`,
      `Ask for only one thing. Do not bundle an explanation with an example, comparison, evidence, or second task.`,
      `Do not reteach the answer first, do not give a model sentence, and do not tell the learner what words to use.`,
      `Acknowledge briefly that they already understood it, then ask the single note-capture question. Keep the whole reply to 2 short sentences.`,
    )
    return lines.filter(Boolean).join('\n')
  }

  if (media?.video && !media.video.unavailable) {
    lines.push(
      `\nA video is available for this lesson:`,
      `- Title: "${media.video.title || 'Educational video'}"`,
      `- Channel: ${media.video.channel || 'unknown'}`,
      media.video.searchQuery ? `- Search query used: "${media.video.searchQuery}"` : '',
      `If the student asks about the video, explain what it is likely about based on its title and the lesson topic.`,
    )
  }

  if (media?.article && media.article.source) {
    lines.push(
      `\nA Wikipedia article is available:`,
      `- Title: "${media.article.title || title}"`,
      `- Source: ${media.article.source}`,
      `If the student asks about the article, you can explain what it covers based on the lesson topic and this title.`,
    )
  }

  if (Array.isArray(completedObjectives) && completedObjectives.length) {
    lines.push('The application has already recorded comprehension for these concepts. Do not ask the learner to repeat, rephrase, or prove them again, even if the transcript contains an older unanswered question about them:',
      completedObjectives.map(objective => '- ' + objective).join('\n'))
  }
  lines.push('For names, titles, dates and other fixed facts, do not demand different wording as proof. Correctly identifying the fact is sufficient for that factual task. Use the application completion state; do not invent an additional explanation requirement.')
  if (allObjectivesMet && writingReady === false) {
    lines.push('All comprehension goals are complete, but a saved note needs recovery. Acknowledge that the learner already answered. Do not ask for the fact again and do not say the writing button is available yet.')
    return lines.filter(Boolean).join('\n')
  }
  if (allObjectivesMet) {
    lines.push(
      `\nThe instructional conversation has now been completed for every lesson concept. Some concepts may have required teaching or assistance, so do not claim the learner independently mastered everything.`,
      `Your ONLY job in this response:`,
      `1. Celebrate the learner's work and persistence warmly (1-2 sentences) without making a mastery claim.`,
      `2. Tell them it's now time to turn their own notes into essay sentences — mention the big "Start writing from my notes" button they'll see below the chat.`,
      `3. Do NOT ask any question or probe any more research topics. The research part is complete; the writing part comes next.`,
      `Keep it to 2-3 sentences. Natural spoken language — no markdown, no bullet points.`,
    )
    return lines.filter(Boolean).join('\n')
  }

  if (deferQuestionForPlay && Array.isArray(remainingObjectives) && remainingObjectives.length) {
    lines.push(
      '\nA timed play break is due before the next Socratic question.',
      'Warmly acknowledge what the learner just did in 1-2 short sentences. Do NOT ask any question yet and do NOT introduce the next concept.',
      'Do not announce the timer yourself. The application will immediately tell the learner they can play after you finish speaking.',
    )
    return lines.filter(Boolean).join('\n')
  }

  if (resumeAfterPlay && Array.isArray(remainingObjectives) && remainingObjectives.length) {
    lines.push(
      `\nThe learner has just returned from a timed play break. The next undemonstrated concept is: "${remainingObjectives[0]}".`,
      'Welcome them back warmly in one short sentence, then ask ONE clear Socratic question that invites them to explain that concept in their own words.',
      'Do not reteach the answer before asking. Do not mention objectives, goals, checks, timers, or the mechanics of the break.',
      'Keep the whole response to 2 short sentences in natural spoken language.',
    )
    return lines.filter(Boolean).join('\n')
  }

  if (Array.isArray(remainingObjectives) && remainingObjectives.length) {
    lines.push(
      `\nThe student has NOT yet demonstrated these learning goals (listed in priority order — work through them top to bottom):`,
      remainingObjectives.slice(0, 6).map((o, i) => `${i + 1}. ${o}`).join('\n'),
      `IMPORTANT — End every reply with ONE focused question about goal #1. When handling feedback or a repeated definition, use ONE new concrete application instead of asking for the same wording again.`,
      `- Do NOT wait for a video or article. Ask about goal #1 in every response until the student demonstrates it.`,
      `- SELF-CHECK: Treat the remaining-goals list above as authoritative. Do NOT independently declare a goal complete, and do NOT move on merely because an answer is related or partial. Flexible child wording is welcome, but the meaning must be materially correct. If the latest answer is partial, vague, or contains a misconception, acknowledge what is right without calling the answer correct, briefly teach or correct the missing point, and ask the student to try again in their own words. Never praise an incorrect answer as correct. Stay on goal #1 until it disappears from the remaining-goals list.`,
      `- Only the application records objective credit. If goal #1 is still listed, never claim you have awarded it, or apologize for not awarding it as if you could. If the definition was repeated, acknowledge its accuracy but ask ONE new, concrete application question. Do not ask the same definition again.`,
      `- Bridge naturally from what the student just said: "That's interesting! Can you also tell me..." or "Speaking of that, what do you know about..."`,
      `- Never use the words "objective", "goal", or "check". Sound warm and curious, not like a quiz.`,
    )
  }

  if (masteryStatus === 'feedback') {
    lines.push(
      `\nThe learner is questioning the grading, repetition, or clarity of the lesson. This is feedback, NOT a wrong answer. Reply directly and respectfully to the specific concern, without defensiveness. Explain any distinction briefly, then ask ONE fresh, concrete example/application question if the current concept remains incomplete. Never demand the same definition again, claim to have granted unrecorded credit, or make the learner defend the objection.`,
    )
  } else if (masteryStatus === 'no_answer') {
    lines.push(
      `\nThe learner explicitly said they do not know or are not sure. This is not comprehension evidence. Stay on goal #1. Teach ONE small, useful piece of that idea in plain age-appropriate language, then ask ONE easier question about the same goal. Do not praise the non-answer as correct and do not move to another goal.`,
    )
  } else if (masteryStatus === 'information_request') {
    lines.push(
      `\nThe learner asked Mrs. Webb for information or explanation instead of answering the current learning question. This is not comprehension evidence. Answer the learner's request briefly and directly using goal #1 as the teaching target, then ask ONE simple question that lets the learner explain that same idea in their own words. Do not treat the request itself as success and do not move to another goal.`,
    )
  } else if (masteryStatus === 'acknowledgement') {
    lines.push(
      `\nThe learner gave only an acknowledgement such as yes, okay, or got it. That does not demonstrate the current goal. Stay on goal #1 and ask ONE focused, age-appropriate question that requires the learner to express the idea, without claiming they already demonstrated it.`,
    )
  } else if (masteryStatus === 'partial') {
    lines.push(
      `\nThe mastery evaluator has already determined that the student's latest response to goal #1 is PARTIAL. Treat that classification as authoritative; do not re-grade it. Identify and acknowledge the specific part that is actually correct, but do not imply that the whole answer is correct. Briefly teach the missing or unclear part, then ask the student to try the idea again in their own words. Keep the tone warm and matter-of-fact, not congratulatory.`,
    )
  } else if (masteryStatus === 'incorrect') {
    lines.push(
      `\nThe mastery evaluator has already determined that the student's latest response to goal #1 is INCORRECT. Treat that classification as authoritative; do not re-grade it. Do NOT use generic or qualified praise for an incorrect response or for any of its wording; never call it a "good start", "on the right track", "close", "almost", "great", or similar. If there is a genuinely correct factual element, state only that element neutrally and immediately contrast it with what is missing or wrong, for example: "A sentence does use words, but words alone do not make it complete." Otherwise move directly to a calm correction. Briefly explain the key correction without shaming the student, then ask them to try again in their own words. Kindness must not imply that an incorrect answer was correct.`,
    )
  } else if (masteryStatus === 'reproduced') {
    lines.push(
      `\nThe evaluator found that the student's latest answer is materially correct but closely reproduces wording Mrs. Webb already supplied. Do NOT call it wrong, and do NOT repeat the target definition or sentence again. Acknowledge that they found the right idea, then ask ONE small transfer question about the same concept, such as a simple example, comparison, consequence, or what-would-happen question. The learner should demonstrate the meaning without being asked to recite the wording again.`,
    )
  }

  if (assessmentPush) {
    lines.push(
      `\nYou just finished showing the student key moments from the video. Now is the time to draw out their understanding.`,
      `Write 2-3 sentences: briefly celebrate that they watched the key moments, then ask ONE specific question that requires them to explain something from the lesson in their own words.`,
      `The question should target the most important undemonstrated objective (listed above) if any remain, otherwise ask about the most important concept from the lesson.`,
      `Be warm and conversational — this should feel like natural curiosity, not a quiz. No markdown. No bullet points.`,
    )
  }

  return lines.filter(Boolean).join('\n')
}

function buildDirectTeachSystem(lesson, targetObjective) {
  const title   = lesson?.title   || 'this topic'
  const subject = lesson?.subject || 'general'
  const grade   = lesson?.grade   ? `Grade ${lesson.grade}` : 'elementary/middle school'
  return [
    `You are Mrs. Webb, a warm and encouraging teacher.`,
    `You are helping a student understand this specific learning goal: "${targetObjective}"`,
    `Lesson: "${title}" (${subject}, ${grade}).`,
    buildLearnerLanguageGuidance({ grade }),
    `Your task:`,
    `1. In 2-3 clear, age-appropriate sentences, explain what this means — use a simple analogy, real-world example, or concrete fact if it helps.`,
    `2. End with ONE Socratic question asking the student to explain the concept back in their own words (e.g. "Can you tell me, in your own words, what that means?").`,
    `Keep it to 3-5 sentences total. Write in natural spoken language. No markdown, no bullet points. Do NOT mention videos or articles.`,
  ].join('\n')
}

export async function POST(req) {
  try {
    const { messages = [], lesson = {}, media = {}, remainingObjectives = [], assessmentPush = false, allObjectivesMet = false, seekRequest = null, researchMode = false, researchDirect = false, targetObjective = '', masteryStatus = null, writingMode = false, writingNote = '', writingEvaluation = null, writingObjective = '', writingObjectiveIndex = null, writingTotalObjectives = null, writingPriorSentences = [], writingSlot = null, writingControllingIdea = '', writingSourceNotes = [], completedObjectives = [], writingReady = null, noteCaptureObjective = '', noteCaptureBodyUnit = null, deferTransitionForPlay = false, deferQuestionForPlay = false, resumeAfterPlay = false, facilitatorAdvance = false } = await req.json()

    // ── Seek request: "show me the part where..." ─────────────────────────
    // Client sends { seekRequest: { momentList }, messages } instead of going through
    // the normal chat path. We ask GPT to pick the best matching moment index.
    if (seekRequest?.momentList) {
      const apiKey = process.env.OPENAI_API_KEY
      if (!apiKey) return NextResponse.json({ error: 'OpenAI not configured' }, { status: 503 })

      const lastUser = [...messages].reverse().find(m => m.role === 'user')
      const userRequest = lastUser?.content || ''

      const raw = await (async () => {
        const r = await fetch(OPENAI_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: OPENAI_MODEL,
            messages: [
              {
                role: 'system',
                content:
                  'You are Mrs. Webb, a warm teacher. The student wants to jump to a specific part of the video. ' +
                  'Given the list of chapter moments, pick the ONE that best matches what they asked for. ' +
                  'Reply ONLY in this exact format, no other text:\n' +
                  'INDEX: <number>\n' +
                  'REPLY: <one warm sentence introducing that moment, e.g. "Sure! Let me take you to the part about...">',
              },
              {
                role: 'user',
                content: `Student request: "${userRequest}"\n\nAvailable moments:\n${seekRequest.momentList}`,
              },
            ],
            max_completion_tokens: 80,
            ...aiModelTemperature(0.4),
          }),
        })
        const j = await r.json()
        return j.choices?.[0]?.message?.content?.trim() || ''
      })()

      const idxMatch   = raw.match(/INDEX:\s*(\d+)/)
      const replyMatch = raw.match(/REPLY:\s*(.+)/)
      const idx        = idxMatch ? parseInt(idxMatch[1], 10) : -1
      const reply      = replyMatch?.[1]?.trim() || ''
      return NextResponse.json({ reply, seekMomentIdx: idx >= 0 ? idx : undefined })
    }

    // ── Research mode: teach a specific objective ─────────────────────────
    // researchDirect: no media available — teach purely in conversation.
    // researchMode: normal — mention available media.
    if ((researchMode || researchDirect) && targetObjective) {
      const apiKey = process.env.OPENAI_API_KEY
      if (!apiKey) return NextResponse.json({ error: 'OpenAI not configured' }, { status: 503 })
      const sysContent = researchDirect
        ? buildDirectTeachSystem(lesson, targetObjective)
        : buildResearchSystem(lesson, targetObjective, media)
      const result = await requestWebbStructuredReply({
        endpoint: OPENAI_URL,
        apiKey,
        model: OPENAI_MODEL,
        messages: [{ role: 'system', content: `${sysContent}\n\n${structuredObjectiveReplyInstruction()}` }],
        temperatureOptions: aiModelTemperature(0.7),
      })
      if (!result.ok) {
        return NextResponse.json({ error: 'Mrs. Webb could not continue just yet. Please retry.', code: 'WEBB_REPLY_UNAVAILABLE' }, { status: 502 })
      }
      return NextResponse.json({ reply: result.reply, objectivePrompt: result.objectivePrompt })
    }

    // Classify sensitive turns without treating educational vocabulary as a veto.
    const lastUser = [...messages].reverse().find(m => m.role === 'user')
    const safetyClassification = classifyConversationSafety(String(lastUser?.content || ''), { educational: true }).classification

    const apiKey = process.env.OPENAI_API_KEY
    if (!apiKey) {
      return NextResponse.json({ error: 'OpenAI not configured' }, { status: 503 })
    }

    const facilitatorInstruction = facilitatorAdvance === true
      ? 'A facilitator has authoritatively completed the previously active learning objective. The last unanswered question in the transcript is retired, not an unanswered learner turn. Do not evaluate it, ask about it again, or claim learner evidence. Ask ONE short, child-comprehensible question about the FIRST remaining objective, without repeating any completed objective. If all mastery objectives are fulfilled but a research note is missing, ask only for that learner-authored note, not another comprehension answer. If all goals and notes are complete, follow the normal research-to-writing transition. Do not pretend the learner said anything.'
      : ''

    const oaiMessages = [
      { role: 'system', content: `${buildSystem(lesson, media, remainingObjectives, assessmentPush, allObjectivesMet, masteryStatus, writingMode, writingNote, writingEvaluation, writingObjective, writingObjectiveIndex, writingTotalObjectives, writingPriorSentences, writingSlot, writingControllingIdea, writingSourceNotes, completedObjectives, writingReady, noteCaptureObjective, noteCaptureBodyUnit, deferTransitionForPlay, deferQuestionForPlay, resumeAfterPlay)}\n\n${buildConversationSafetyContext(safetyClassification, { lessonTopic: lesson?.title || 'this lesson', audience: 'learner' })}` },
      { role: 'system', content: structuredObjectiveReplyInstruction() },
      ...messages.map(m => ({ role: m.role, content: String(m.content || '') })),
      ...(facilitatorInstruction ? [{ role: 'system', content: facilitatorInstruction }] : []),
    ]

    const result = await requestWebbStructuredReply({
      endpoint: OPENAI_URL,
      apiKey,
      model: OPENAI_MODEL,
      messages: oaiMessages,
      temperatureOptions: aiModelTemperature(0.75),
    })
    if (!result.ok) {
      return NextResponse.json({ error: 'Mrs. Webb could not continue just yet. Please retry.', code: 'WEBB_REPLY_UNAVAILABLE' }, { status: 502 })
    }
    return NextResponse.json({ reply: result.reply, objectivePrompt: result.objectivePrompt })
  } catch (e) {
    console.error('Webb-chat error:', e)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
