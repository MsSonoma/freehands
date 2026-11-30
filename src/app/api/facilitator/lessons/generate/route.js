import { NextResponse } from 'next/server.js'
import { isMissingStorageObject } from '../../../../lib/syllabus/storageObjectErrors.server.mjs'
import { resolveEffectiveTier, featuresForTier } from '../../../../lib/entitlements.js'
import { AI_MODEL, aiModelTemperature } from '../../../../lib/aiModel.js'
import { canonicalizeAiGeneratedLessonChoices } from '../../../../lib/aiGeneratedChoiceOrder.mjs'
import { improveGeneratedLessonAssessment } from '../../../../lib/lessonAssessmentReview.mjs'
import { buildCanonicalLessonIdentity, normalizeGenerationRequest } from '../../../../lib/facilitatorPreparation.mjs'
import { requireAssociationLearner, upsertLessonAssociation } from '../../../../lib/syllabus/lessonAssociations.server.mjs'
import { isCurriculumSkillKey } from '../../../../lib/syllabus/curriculumSkillGraph.mjs'
import {
  MaterializationGenerationError,
  recoverOrGenerateMaterializationArtifact,
} from '../../../../lib/syllabus/materializationGenerator.server.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 180 // Allow the selected reasoning model to finish a full lesson

async function readUserAndTier(request, { createClientImpl = null } = {}){
  try {
    const auth = request.headers.get('authorization') || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null
    if (!token) return { user: null, tier: 'free', token: null, supabase: null }
    const createClient = createClientImpl || (await import('@supabase/supabase-js')).createClient
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    const svc = process.env.SUPABASE_SERVICE_ROLE_KEY
    const supabase = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } })
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { user: null, tier: 'free', token: null, supabase: null }
    const admin = svc ? createClient(url, svc, { auth: { persistSession:false } }) : null
    let subscriptionTier = null
    let paidTier = 'free'
    if (admin) {
      const { data } = await admin.from('profiles').select('subscription_tier, plan_tier').eq('id', user.id).maybeSingle()
      subscriptionTier = data?.subscription_tier || null
      paidTier = (data?.plan_tier || 'free').toLowerCase()
    } else {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('subscription_tier, plan_tier')
          .eq('id', user.id)
          .maybeSingle()
        if (!error && data) {
          subscriptionTier = data.subscription_tier || null
          paidTier = (data.plan_tier || 'free').toLowerCase()
        }
      } catch {
        // ignore - fall back to default tier
      }
    }
    const effectiveTier = resolveEffectiveTier(subscriptionTier, paidTier)
    return { user, tier: effectiveTier, token, supabase: admin || supabase }
  } catch {
    return { user: null, tier: 'free', token: null, supabase: null }
  }
}

function safeFileName(s){
  const base = (s || '').toString().trim().replace(/\s+/g,'_').replace(/[^A-Za-z0-9_\-]/g,'')
  return base.slice(0, 80) || 'lesson'
}


const CURRICULUM_ITEM_POOLS = Object.freeze([
  'baseline',
  'retention',
  'dailyFollowup',
  'dailyFollowups',
  'daily_followup',
  'daily_followups',
  'dailyFollowupPool',
  'daily_followup_pool',
  'weeklyReview',
  'weeklyReviews',
  'weekly_review',
  'weekly_reviews',
  'weeklyReviewPool',
  'weekly_review_pool',
  'truefalse',
  'multiplechoice',
  'fillintheblank',
  'shortanswer',
  'comprehension',
  'exercise',
  'worksheet',
  'test',
])

function applyCurriculumTargetsToLesson(lesson, curriculumTargets) {
  const key = curriculumTargets?.primaryRequirement?.key
  const skillTargets = (Array.isArray(curriculumTargets?.skillTargets) ? curriculumTargets.skillTargets : [])
    .filter((target) => isCurriculumSkillKey(target?.key))
    .map((target) => ({
      key: target.key,
      title: String(target.title || '').trim(),
      description: String(target.description || '').trim(),
      role: target.role === 'support' ? 'support' : 'required',
      prerequisites: Array.isArray(target.prerequisites) ? target.prerequisites.filter(isCurriculumSkillKey) : [],
      masteredPrerequisites: Array.isArray(target.masteredPrerequisites) ? target.masteredPrerequisites.filter(isCurriculumSkillKey) : [],
      masteredPrerequisiteTitles: Array.isArray(target.masteredPrerequisiteTitles) ? target.masteredPrerequisiteTitles.map((title) => String(title || '').trim()).filter(Boolean) : [],
      masteredPrerequisiteEvidence: Array.isArray(target.masteredPrerequisiteEvidence) ? target.masteredPrerequisiteEvidence : [],
      inferredPrerequisites: Array.isArray(target.inferredPrerequisites) ? target.inferredPrerequisites.filter(isCurriculumSkillKey) : [],
      inferredPrerequisiteTitles: Array.isArray(target.inferredPrerequisiteTitles) ? target.inferredPrerequisiteTitles.map((title) => String(title || '').trim()).filter(Boolean) : [],
      inferredPrerequisiteEvidence: Array.isArray(target.inferredPrerequisiteEvidence) ? target.inferredPrerequisiteEvidence : [],
    }))
  if (!key && !skillTargets.length) return lesson
  const tagged = { ...lesson, curriculumTargets: { ...curriculumTargets, skillTargets } }
  if (skillTargets.length) {
    const objectives = Array.isArray(tagged.learningObjectives) ? [...tagged.learningObjectives] : []
    for (const target of skillTargets) {
      const existingIndex = objectives.findIndex((objective) => objective?.skillKey === target.key)
      const objective = {
        id: existingIndex >= 0 ? objectives[existingIndex].id : `curriculum-skill-${target.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
        name: target.title,
        description: target.description,
        evidenceType: 'application',
        skillKey: target.key,
      }
      if (existingIndex >= 0) objectives[existingIndex] = { ...objectives[existingIndex], ...objective }
      else objectives.push(objective)
    }
    tagged.learningObjectives = objectives
  }
  if (key) {
    for (const pool of CURRICULUM_ITEM_POOLS) {
      if (!Array.isArray(tagged[pool])) continue
      tagged[pool] = tagged[pool].map((item) => (
        item && typeof item === 'object' && !Array.isArray(item)
          ? { ...item, conceptId: key }
          : item
      ))
    }
  } else if (skillTargets.length) {
    // Supporting skills must not be converted into broad standard-level assessment evidence.
    for (const pool of CURRICULUM_ITEM_POOLS) {
      if (!Array.isArray(tagged[pool])) continue
      tagged[pool] = tagged[pool].map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item
        const { conceptId, ...withoutBroadConcept } = item
        return withoutBroadConcept
      })
    }
    if (Array.isArray(tagged.learningObjectives)) {
      tagged.learningObjectives = tagged.learningObjectives.map((objective) => {
        if (!objective || typeof objective !== 'object' || Array.isArray(objective)) return objective
        const { conceptId, ...withoutBroadConcept } = objective
        return withoutBroadConcept
      })
    }
  }
  return tagged
}

function buildPrompt({ title, subject, difficulty, grade, description, notes, vocab, curriculumTargets }){
  let vocabText = ''
  if (vocab && vocab.trim()) {
    vocabText = ` Use these vocabulary terms in the lesson: ${vocab.trim()}.`
  }
  let notesGuidance = ''
  if (notes && notes.trim()) {
    notesGuidance = ` Additional guidance for lesson creation: ${notes.trim()}.`
  }
  let curriculumGuidance = ''
  const requirementContext = curriculumTargets?.primaryRequirement || curriculumTargets?.requirementContext || null
  const skill = curriculumTargets?.skillTargets?.[0]
  if (requirementContext?.key || skill?.key) {
    const statement = String(requirementContext?.statement || '').trim()
    const instructionalChange = String(curriculumTargets?.instructionalChange || '').trim()
    const prerequisiteNames = (skill?.masteredPrerequisiteTitles || skill?.masteredPrerequisites || []).join(', ')
    const inferredPrerequisiteNames = (skill?.inferredPrerequisiteTitles || skill?.inferredPrerequisites || []).join(', ')
    const requirementLine = curriculumTargets?.primaryRequirement?.key
      ? `Curriculum target identity: ${curriculumTargets.primaryRequirement.key}. ${statement ? `Required learning: ${statement}. ` : ''}`
      : `Associated curriculum requirement (context only, not this lesson's mastery target): ${requirementContext?.key || ''}. ${statement ? `${statement}. ` : ''}`
    curriculumGuidance = ` ${requirementLine}${instructionalChange ? `Instructional progression requirement: ${instructionalChange}. ` : ''}${skill ? `This lesson's exact skill target is ${skill.key}: ${skill.title}. ${skill.description} Target role: ${skill.role}. ${prerequisiteNames ? `Already demonstrated prerequisite skills: ${prerequisiteNames}. Treat these as ready and do not reteach them as lesson objectives. ` : ''}${inferredPrerequisiteNames ? `Prior integrated evidence suggests readiness in these prerequisite skills but they have not been independently demonstrated: ${inferredPrerequisiteNames}. Do not call them mastered; use a fresh example to check transfer while keeping the lesson focused on the selected skill. ` : ''}${skill.role === 'support' ? 'This is a supporting skill, not direct evidence of mastery of the associated state requirement. Do not claim or assess the broad requirement as mastered from this lesson. Use a blank or partially empty organizer that keeps context visible but does not identify the next operation or supply an answer; gradually transfer responsibility to the learner. ' : ''}Teach and independently assess this exact skill. ` : ''}Keep the lesson and every assessment item centered on the authorized skill; do not silently substitute a neighboring topic.`
  }
  const difficultyCalibration = String(difficulty || '').trim().toLowerCase() === 'beginner'
    ? [
        'BEGINNER CONTENT CALIBRATION (MANDATORY): Beginner describes the difficulty of the ACTUAL problems, learning objectives, baseline, instructional exercises, independent test, and follow-ups, not merely tone or pacing.',
        'Assume the learner has NOT demonstrated mastery of this exact skill. Start with accessible prerequisite checks and concrete worked examples; explain each step before expecting independence.',
        'For math, use manageable number sizes and one operation at a time at entry, with place-value models, vertical alignment, and guided reasoning where appropriate. Introduce regrouping, additional digits, or a second step only after clear scaffolded practice.',
        'If the curriculum target includes multi-digit or multi-step operations, keep the same target but teach it using small, readable numbers and explicitly scaffold each step. Do not put large multi-step calculations or multiple unfamiliar operations in the baseline or early exercises.',
        'Keep independent Test questions aligned to the taught beginner-level objectives and representations, without new complexity or untaught prerequisites. Do not make the Test harder than the lesson.',
      ].join(' ')
    : ''
  return `You are an education content generator. Create a complete JSON lesson following this exact structure:

{
  "id": "string",
  "title": "string",
  "grade": "${grade}",
  "difficulty": "${difficulty}",
  "subject": "${subject}",
  "blurb": "string",
  "vocab": [{"term": "string", "definition": "string"}],
  "teachingNotes": "string",
  "learningObjectives": [{"id": "objective-1", "name": "specific demonstrated skill", "description": "observable action the learner must perform", "evidenceType": "reasoned_explanation|calculation|application|recognition", "skillKey": "exact supplied curriculum skill key when one is targeted"}],
  "baseline": [{"id": "baseline-1", "question": "short, low-pressure pre-instruction question", "expectedAny": ["answer"]}],
  "retention": [{"id": "retention-1", "question": "legacy delayed retention question", "choices": ["A", "B", "C", "D"], "correct": 2, "expectedAny": ["correct answer text"]}],
  "dailyFollowup": [{"id": "daily-followup-1", "question": "daily follow-up question", "choices": ["A", "B", "C", "D"], "correct": 1, "expectedAny": ["correct answer text"]}],
  "weeklyReview": [{"id": "weekly-review-1", "question": "weekly review question", "choices": ["A", "B", "C", "D"], "correct": 3, "expectedAny": ["correct answer text"]}],
  "truefalse": [{"question": "COMPLETE QUESTION TEXT HERE", "answer": true|false, "expectedAny": ["true"|"false"]}],
  "multiplechoice": [{"question": "string", "choices": ["A", "B", "C", "D"], "correct": 2, "expectedAny": ["correct answer text"]}],
  "fillintheblank": [{"question": "COMPLETE SENTENCE WITH _____ BLANK", "expectedAny": ["answer"]}],
  "shortanswer": [{"question": "string", "expectedAny": ["answer"]}],
  "test": [{"id": "reserved-test-1", "objectiveId": "objective-1", "question": "held-out question assessing exactly this learning objective", "expectedAny": ["correct result or defensible reference explanation"], "keywords": ["key idea"], "minKeywords": 1}]
}

SKILL-LEVEL CURRICULUM REQUIREMENTS:
- When a canonical skill target is supplied, include that exact skillKey on its learning objective. Keep the lesson centered on that skill, not the entire broad standard.
- Previously demonstrated prerequisites are evidence of readiness. Do not reteach them, create new objectives for them, or use them as the lesson's independent test target unless new contradictory evidence specifically requires verification.
- Inferred prerequisite evidence is not independent mastery. Acknowledge the prior integrated success, avoid restarting already-demonstrated arithmetic, and verify the selected target on a fresh problem with reduced scaffolding.
- A supporting skill may improve access to a required standard but does not itself count as mastery of the standard.

ACCESSIBLE MASTERY REQUIREMENTS (all difficulty levels):
- Treat the broad curriculum statement as a sequence of teachable skills, not a requirement to teach every subskill in one lesson. Choose a small coherent set of observable objectives that fit the lesson title and description; do not claim mastery of unassessed skills.
- Sequence prerequisites before combined tasks. Teach a single operation or idea with a concrete example before expecting multi-step application. Use short, self-contained prompts that keep all necessary information present; avoid relying on memory of a previous question.
- In teachingNotes include a practical recovery strategy for a lost step or misunderstood instruction, and a different representation or smaller prerequisite if the first explanation fails. Do not simply repeat the same task.
- Preserve the actual grade-appropriate target and independent test contract. Do not remove essential reasoning or multi-step requirements from an objective that explicitly requires them; independent questions remain held out, unassisted and aligned to the specific skills taught.

FACTUAL ACCURACY REQUIREMENTS:
- All vocabulary definitions must be scientifically and academically accurate
- All questions and answers must be factually correct
- Never include false information, incorrect facts, or misleading comparisons
- For science topics, use established scientific knowledge
- For math topics, ensure all calculations and concepts are correct
- If uncertain about any fact, omit it rather than include potentially incorrect information

CRITICAL REQUIREMENTS:
1. Every truefalse item MUST have complete question text (not blank)
2. Every fillintheblank item MUST have a complete sentence with _____ showing the blank
3. Every multiplechoice item:
   - Must have EXACTLY 4 distinct choices (do NOT prefix with A), B), C), D) - just the text)
   - "correct" is the index (0, 1, 2, or 3) of the right answer
   - "expectedAny" contains the text of the correct choice
   - Across every multiple-choice-capable pool, vary correct positions across 0, 1, 2, and 3; do not default answers to index 0
4. Each question type needs at least 10 complete questions
5. For shortanswer and fillintheblank items:
   - Include multiple acceptable answers in "expectedAny" array
   - Add common synonyms and alternative phrasings to increase leniency
   - Example: ["photosynthesis", "making food", "food production", "creating energy"]
6. teachingNotes: Include key teaching strategies, common misconceptions, real-world connections, and differentiation tips (2-4 sentences)${notesGuidance}
7. baseline: Include exactly 2 short, low-pressure pre-instruction questions. These must check what a learner may already know before teaching, not trick questions. They must be distinct from all truefalse, multiplechoice, fillintheblank, shortanswer, and test items. Do not call them a pretest.
8. learningObjectives and test must form one verifiable instructional contract. Identify 2-6 specific observable learning objectives from the lesson TITLE, BLURB, teachingNotes, and required curriculum progression. Each must have a stable unique id, a precise skill description, and evidenceType of reasoned_explanation, calculation, application, or recognition. Include at least 6 reserved, held-out Test questions, each with one objectiveId matching one of those objectives. EVERY objective must be meaningfully assessed by at least one Test question. Merely using related vocabulary or arithmetic from the same subject does not establish coverage. The question must require the action in its objective, and have a correct answer or reference explanation. A defend, justify, explain, prove, or reasonableness objective MUST use a free-response Test question explicitly asking the learner to explain WHY, justify a choice, or defend a method. Do NOT use a bare numerical calculation, multiple choice, or true/false to assess such an objective. Calculation objectives may use numerical problems and application objectives may use multi-step situations. Test items must be distinct from baseline, every instructional pool, and each other; never disclose them during instruction. Preserve all teaching targets in the Test, not just the easiest nearby skill. For mathematical explanations give a defensible reference explanation in expectedAny, not just a number. Include objectiveId on every Test item. EVERY Test item assigned to a reasoning or justification objective must itself ask for a free-response explanation and include a reference explanation; do not attach only a calculation or multiple-choice item to that objective.
8a. SINGLE RESPONSE TARGET (MANDATORY for every assessment question, especially shortanswer and reserved Test): ONE independently gradable action and ONE requested answer per question, never mini-essays or multi-part rubrics. Never demand naming/classification AND an example/explanation/justification, a claim AND evidence or a defense, a calculation AND a proof, a conclusion AND a supporting detail, or separate classifications of two sources in one response. For a reasoning or justification objective, GIVE the result/claim/method and ask ONLY why it is justified. For an evidence objective, GIVE the claim and ask ONLY for one piece of supporting evidence. For a recognition objective, ask ONLY for the one identification. A comparison between two items may request ONE difference, not separate labels and rationales. Multiple numbers, steps in a scenario, or background facts do not justify requesting several outputs. Each expectedAny entry must be an alternative acceptable answer to the SAME single target, never a checklist of separate elements. Preserve all four question formats and every required objective; use different questions for different actions rather than combining them in a single response.
9. retention: Include exactly 2 delayed-retention-reserved questions. They must be distinct from baseline, all instructional pools, test, dailyFollowup, and weeklyReview. These preserve the existing in-session Stage 7 path.
10. dailyFollowup: Include exactly 2 Daily Follow-Up-reserved questions. They must be distinct from baseline, all instructional pools, test, retention, and weeklyReview. These are held out for a strict delayed follow-up only.
11. weeklyReview: Include exactly 5 Weekly Review-reserved questions. They must be distinct from baseline, all instructional pools, test, retention, and dailyFollowup. These are held out for a separate weekly review only.

EXAMPLE truefalse format:
{"question": "The sun rises in the east.", "answer": true, "expectedAny": ["true"]}

EXAMPLE multiplechoice format:
{"question": "What color is the sky?", "choices": ["red", "blue", "green", "yellow"], "correct": 1, "expectedAny": ["blue"]}

EXAMPLE fillintheblank format:
{"question": "The _____ is hot and bright.", "expectedAny": ["sun", "star"]}

Title: ${title}
Blurb: ${description}
Grade: ${grade}
Difficulty: ${difficulty}
Subject: ${subject}${vocabText}${curriculumGuidance}
${difficultyCalibration}

Return ONLY valid JSON. No markdown, no code blocks, no commentary.`
}

async function callModel(prompt, { timeoutMs = 150000 } = {}){
  // Use existing Ms. Sonoma OpenAI provider where available; fallback to a minimal stub
  const key = process.env.OPENAI_API_KEY
  const url = 'https://api.openai.com/v1/chat/completions'
  if (!key) {
    // Return a tiny stub to keep dev flows working
    return {
      id: 'Dev_Lesson', title: 'Dev Lesson', grade: '3rd', difficulty: 'Beginner',
      blurb: 'A development stub lesson.', vocab:[{term:'term',definition:'definition'}], 
      teachingNotes:'Use concrete examples and hands-on activities. Address common misconceptions. Connect to real-world scenarios.',
      learningObjectives:[{id:'objective-1',name:'Identify even and odd numbers',description:'Choose whether a number is even or odd using divisibility by two.',evidenceType:'recognition'}],
      baseline:[
        {id:'baseline-1', question:'What do you already know about this topic?', expectedAny:['something about the topic']},
        {id:'baseline-2', question:'Can you name one idea related to this topic?', expectedAny:['related idea']}
      ],
      retention:[
        {id:'retention-1', question:'Which number is even?', choices:['15','16','17','19'], correct:1, expectedAny:['16']},
        {id:'retention-2', question:'True or false: 18 is even.', answer:true, expectedAny:['true']}
      ],
      dailyFollowup:[
        {id:'daily-followup-1', question:'Which number can be divided into two equal groups?', choices:['15','16','17','19'], correct:1, expectedAny:['16']},
        {id:'daily-followup-2', question:'True or false: 18 can be split into two equal groups.', answer:true, expectedAny:['true']}
      ],
      weeklyReview:[
        {id:'weekly-review-1', question:'Which number has no remainder when divided by 2?', choices:['21','22','23','25'], correct:1, expectedAny:['22']},
        {id:'weekly-review-2', question:'True or false: 14 is an even number.', answer:true, expectedAny:['true']},
        {id:'weekly-review-3', question:'Which number is odd?', choices:['20','24','27','28'], correct:2, expectedAny:['27']},
        {id:'weekly-review-4', question:'Complete the pattern of even numbers: 2, 4, 6, ___.', expectedAny:['8','eight']},
        {id:'weekly-review-5', question:'Is 30 even or odd?', expectedAny:['even']}
      ],
      truefalse:[{question:'2 is even.', answer:true, expectedAny:['true']}],
      multiplechoice:[{question:'Pick 2', choices:['1','2','3','4'], correct:1, expectedAny:['2']}],
      fillintheblank:[{question:'__ is the result of 1+1.', expectedAny:['2']}],
      shortanswer:[{question:'Explain even numbers.', expectedAny:['divisible by 2']}],
      test:[
        {id:'reserved-test-1', objectiveId:'objective-1', question:'Which number is even?', choices:['1','2','3','5'], correct:1, expectedAny:['2']},
        {id:'reserved-test-2', objectiveId:'objective-1', question:'True or false: 4 is even.', answer:true, expectedAny:['true']},
        {id:'reserved-test-3', objectiveId:'objective-1', question:'Which number is odd?', choices:['2','4','5','6'], correct:2, expectedAny:['5']},
        {id:'reserved-test-4', objectiveId:'objective-1', question:'True or false: 3 is even.', answer:false, expectedAny:['false']},
        {id:'reserved-test-5', objectiveId:'objective-1', question:'Pick another even number.', choices:['7','8','9','11'], correct:1, expectedAny:['8']},
        {id:'reserved-test-6', objectiveId:'objective-1', question:'Pick another odd number.', choices:['10','12','13','14'], correct:2, expectedAny:['13']}
      ]
    }
  }
  const body = {
    model: AI_MODEL,
    messages: [
      { role:'system', content:'Return only valid JSON. No markdown. No commentary.' },
      { role:'user', content: prompt }
    ],
    ...aiModelTemperature(0.6)
  }
  
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), Math.max(1000, Math.min(150000, Number(timeoutMs) || 150000))) // Leave room for validation and durable storage within the 180-second route
  
  try {
    const res = await fetch(url, { 
      method:'POST', 
      headers:{ 'Authorization':`Bearer ${key}`, 'Content-Type':'application/json' }, 
      body: JSON.stringify(body),
      signal: controller.signal
    })
    clearTimeout(timeoutId)
    
    if (!res.ok) throw new Error(`Model error ${res.status}`)
    const js = await res.json()
    const text = js?.choices?.[0]?.message?.content || '{}'
    try { return JSON.parse(text) } catch { throw new Error('Model returned invalid JSON') }
  } catch (err) {
    clearTimeout(timeoutId)
    if (err.name === 'AbortError') {
      throw new Error('OpenAI request timeout - lesson generation took too long')
    }
    throw err
  }
}

function normalizedGeneratedLesson(lesson, { title, subject, difficulty, grade, description, curriculumTargets }, userId, rng = Math.random) {
  const normalizedLesson = {
    ...lesson,
    id: lesson.id || `${grade}_${title}_${difficulty}`.replace(/\s+/g, '_'),
    title: lesson.title || title,
    description: lesson.description || lesson.blurb || description || '',
    grade: lesson.grade || grade,
    // The facilitator/server-selected level is authoritative; generated JSON cannot silently raise it.
    difficulty: difficulty || lesson.difficulty,
    subject: (lesson.subject || subject || '').toString().toLowerCase(),
    userId,
    approved: false,
  }
  const complete = canonicalizeAiGeneratedLessonChoices(applyCurriculumTargetsToLesson(normalizedLesson, curriculumTargets), { rng })
  return complete
}

// Assessment generation is part of lesson production, not a permission gate.
// Save the instructor-reviewable draft even if the model fails a quality check.
async function generateReviewedLesson({ title, subject, difficulty, grade, description, notes, vocab, curriculumTargets, userId, rng, modelCall = callModel }) {
  const startedAt = Date.now()
  const prompt = buildPrompt({ title, subject, difficulty, grade, description, notes, vocab, curriculumTargets })
  const generated = await modelCall(prompt)
  const lesson = normalizedGeneratedLesson(generated, { title, subject, difficulty, grade, description, curriculumTargets }, userId, rng)
  // The first model request owns most of the function's 180-second budget.
  // Never risk an otherwise usable lesson by waiting for an extra repair.
  const repairTest = Date.now() - startedAt < 155000
    ? async (repairPrompt) => modelCall(repairPrompt, { timeoutMs: 12000 })
    : null
  return improveGeneratedLessonAssessment(lesson, { repairTest })
}

async function verifiedMaterializationOperation(admin, raw, { facilitatorId, learnerId }) {
  if (!raw) return null
  const operationId = String(raw.id || '').trim()
  const syllabusId = String(raw.syllabusId || '').trim()
  const lineageId = String(raw.lineageId || '').trim()
  const generationInputHash = String(raw.generationInputHash || '').trim()
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (!uuid.test(operationId) || !uuid.test(syllabusId) || !uuid.test(lineageId) || !/^[0-9a-f]{64}$/i.test(generationInputHash)) {
    throw new MaterializationGenerationError('Invalid materialization operation identity', 'MATERIALIZATION_OPERATION_INVALID', 400)
  }
  const receiptResult = await admin.from('syllabus_forecast_materializations').select('*')
    .eq('id', operationId).eq('syllabus_id', syllabusId).eq('lineage_id', lineageId)
    .eq('generation_input_hash', generationInputHash).maybeSingle()
  if (receiptResult.error || !receiptResult.data) {
    throw new MaterializationGenerationError('Materialization operation not found', 'MATERIALIZATION_OPERATION_NOT_FOUND', 404)
  }
  const syllabusResult = await admin.from('syllabi').select('id,facilitator_id,learner_id')
    .eq('id', syllabusId).eq('facilitator_id', facilitatorId).eq('learner_id', learnerId).maybeSingle()
  if (syllabusResult.error || !syllabusResult.data) {
    throw new MaterializationGenerationError('Materialization operation not found', 'MATERIALIZATION_OPERATION_NOT_FOUND', 404)
  }
  return {
    id: operationId,
    syllabusId,
    lineageId,
    generationInputHash,
    facilitatorId,
    learnerId,
    recoverOnly: raw.recoverOnly === true,
    receipt: receiptResult.data,
  }
}

async function storageLessonText(value) {
  if (typeof value?.text === 'function') return value.text()
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return new TextDecoder().decode(value)
  throw new Error('Stored lesson content could not be read')
}

export async function POST(request, deps = {}){
  const { user, tier, supabase } = await readUserAndTier(request, deps)
  if (!user) return NextResponse.json({ error:'Unauthorized' }, { status: 401 })
  
  // Check if user has lessonGenerator entitlement
  const features = featuresForTier(tier)
  if (!features.lessonGenerator) {
    return NextResponse.json({ error:'Upgrade required' }, { status: 403 })
  }

  // Enforce lifetime generation quota for finite-limit tiers (free = 5 total)
  const lifetimeLimit = features.lifetimeGenerations
  let lifetimeUsed = 0
  if (Number.isFinite(lifetimeLimit) && supabase) {
    try {
      const { data: p } = await supabase.from('profiles').select('lifetime_generations_used').eq('id', user.id).maybeSingle()
      lifetimeUsed = p?.lifetime_generations_used || 0
    } catch {
      // Swallow — do not block generation if quota read fails
    }
  }

  let body
  try { body = await request.json() } catch { return NextResponse.json({ error:'Invalid body' }, { status: 400 }) }
  const learnerId = String(body?.learnerId || body?.proposal?.learnerId || '').trim()
  if (learnerId) {
    try {
      await requireAssociationLearner(supabase, user.id, learnerId)
    } catch (error) {
      return NextResponse.json({ error: error.message || 'Learner not found or unauthorized' }, { status: error.status || 403 })
    }
  }
  const proposalMode = body?.mode === 'proposal'
  const normalized = normalizeGenerationRequest(body || {})
  if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 400 })
  const { title, subject, difficulty, grade, description, notes, vocab, curriculumTargets } = normalized.request

  let operation
  try {
    operation = await verifiedMaterializationOperation(supabase, deps.materializationOperation, { facilitatorId: user.id, learnerId })
  } catch (error) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status || 500 })
  }

  if (operation) {
    const storage = supabase.storage.from('lessons')
    const loadArtifact = async (identity) => {
      const { data, error } = await storage.download(identity.storagePath)
      if (error) {
        if (await isMissingStorageObject(error)) return null
        throw new Error(error.message || 'Lesson artifact recovery failed')
      }
      return JSON.parse(await storageLessonText(data))
    }
    try {
      const generated = await recoverOrGenerateMaterializationArtifact({
        operation,
        recoverOnly: operation.recoverOnly,
        loadArtifact,
        generateArtifact: async () => {
          if (Number.isFinite(lifetimeLimit) && lifetimeUsed >= lifetimeLimit) {
            throw new MaterializationGenerationError(`You have used all ${lifetimeLimit} free lesson generations. Upgrade to Standard or Pro for unlimited generations.`, 'LESSON_GENERATION_QUOTA_EXHAUSTED', 429)
          }
          return generateReviewedLesson({ title, subject, difficulty, grade, description, notes, vocab, curriculumTargets, userId: user.id, rng: deps.choiceOrderRng, modelCall: deps.callModel || callModel })
        },
        createArtifact: async (identity, lesson) => {
          const { error } = await storage.upload(identity.storagePath, JSON.stringify(lesson, null, 2), {
            contentType: 'application/json',
            cacheControl: '0',
            upsert: false,
          })
          if (!error) return true
          if (error.statusCode === 409 || /already exists|duplicate/i.test(String(error.message || ''))) return false
          throw new Error(error.message || 'Lesson storage failed')
        },
        associateArtifact: ({ identity, lesson }) => upsertLessonAssociation({
          admin: supabase,
          facilitatorId: user.id,
          learnerId,
          lessonKey: identity.lessonKey,
          subject: lesson.subject || subject,
          title: lesson.title || title,
          readinessState: 'draft',
          associationSource: 'generator',
          verifyLearner: false,
        }),
        finalizeOperation: async ({ identity }) => {
          const { data, error } = await supabase.rpc('complete_syllabus_materialization_generation', {
            p_receipt_id: operation.id,
            p_facilitator_id: user.id,
            p_learner_id: learnerId,
            p_generation_input_hash: operation.generationInputHash,
            p_lesson_key: identity.lessonKey,
            p_storage_path: identity.storagePath,
            p_charge_quota: Number.isFinite(lifetimeLimit),
          })
          if (error) throw new Error(error.message || 'Materialization generation could not be finalized')
          return data
        },
        afterArtifactCreated: deps.afterMaterializationArtifactCreated,
      })
      const { data: urlData } = storage.getPublicUrl(generated.identity.storagePath)
      return NextResponse.json({
        ok: true,
        file: generated.identity.file,
        identity: generated.identity,
        lessonKey: generated.identity.lessonKey,
        storagePath: generated.identity.storagePath,
        ownerId: user.id,
        lesson: generated.lesson,
        storageUrl: urlData?.publicUrl || null,
        storageError: null,
        path: urlData?.publicUrl || null,
        userId: user.id,
        recovered: generated.recovered,
      })
    } catch (error) {
      const status = error instanceof MaterializationGenerationError ? error.status : 500
      return NextResponse.json({
        error: error?.message || String(error),
        code: error?.code,
        ...(error?.code === 'MATERIALIZATION_RECOVERY_REQUIRED' ? { operation: { id: operation.id, lineageId: operation.lineageId } } : {}),
      }, { status })
    }
  }
  
  try {
    if (Number.isFinite(lifetimeLimit) && lifetimeUsed >= lifetimeLimit) {
      return NextResponse.json({ error: `You have used all ${lifetimeLimit} free lesson generations. Upgrade to Standard or Pro for unlimited generations.` }, { status: 429 })
    }
    const lesson = await generateReviewedLesson({ title, subject, difficulty, grade, description, notes, vocab, curriculumTargets, userId: user.id, rng: deps.choiceOrderRng, modelCall: deps.callModel || callModel })
    
    const base = safeFileName(`${grade}_${lesson.title}_${difficulty}`)
    const file = `${base}.json`
    const lessonJson = JSON.stringify(lesson, null, 2)
    
    // Store in Supabase Storage in user's generated-lessons folder
    let storageUrl = null
    let storageError = null
    let storagePath = null
    if (supabase) {
      try {
        storagePath = `facilitator-lessons/${user.id}/${file}`
        const { data: uploadData, error: uploadError } = await supabase.storage
          .from('lessons')
          .upload(storagePath, lessonJson, {
            contentType: 'application/json',
            cacheControl: '0',
            upsert: true
          })
        
        if (uploadError) {
          storageError = uploadError.message || JSON.stringify(uploadError)
          // Don't fail the request - return lesson data for download
        } else {
          // Get public URL
          const { data: urlData } = supabase.storage
            .from('lessons')
            .getPublicUrl(storagePath)
          storageUrl = urlData?.publicUrl || null
        }
      } catch (err) {
        storageError = err.message || String(err)
      }
    } else {
      storageError = 'Supabase client not initialized'
    }
    if (proposalMode && storageError) {
      return NextResponse.json({ error: `Lesson storage failed: ${storageError}` }, { status: 500 })
    }
    const identity = storageError ? null : buildCanonicalLessonIdentity({ file, ownerId: user.id, storagePath })
    if (identity && learnerId) {
      await upsertLessonAssociation({
        admin: supabase,
        facilitatorId: user.id,
        learnerId,
        lessonKey: identity.lessonKey,
        subject: lesson.subject || subject,
        title: lesson.title || title,
        readinessState: 'draft',
        associationSource: 'generator',
        verifyLearner: false,
      })
    }
    
    // Increment lifetime_generations_used for finite-limit tiers (e.g. free)
    if (Number.isFinite(lifetimeLimit) && supabase) {
      try {
        await supabase.from('profiles').update({ lifetime_generations_used: lifetimeUsed + 1 }).eq('id', user.id)
      } catch {
        // Non-fatal — generation succeeded; quota will self-correct on next check
      }
    }

    return NextResponse.json({ 
      ok: true, 
      file, 
      identity,
      lessonKey: identity?.lessonKey || null,
      storagePath: identity?.storagePath || storagePath,
      ownerId: user.id,
      lesson,
      storageUrl,
      storageError,
      path: storageUrl,
      userId: user.id // Return for debugging/confirmation
    })
  } catch (e) {
    const status = e instanceof MaterializationGenerationError ? e.status : 500
    return NextResponse.json({ error: e?.message || String(e), ...(e?.code ? { code: e.code } : {}) }, { status })
  }
}
