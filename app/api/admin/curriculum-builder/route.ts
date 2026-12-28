import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const maxDuration = 60;
type Row = Record<string, any>;
const MODEL = "gemini-3.5-flash-lite";

async function generate(apiKey: string, prompt: string, maxOutputTokens = 6500) {
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent", {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.35, responseMimeType: "application/json", maxOutputTokens } }),
    signal: AbortSignal.timeout(50000)
  });
  if (!response.ok) throw new Error(response.status === 429 ? "AI content service is busy. Retry in a minute." : "AI content generation failed.");
  const data = await response.json();
  const raw = data.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("") || "";
  return JSON.parse(raw.replace(/^\`\`\`json\s*/i, "").replace(/\s*\`\`\`$/, ""));
}

function curriculumPrompt(course: Row, existing: string[]) {
  return "Create a suggested, non-official curriculum expansion for the Philippine program " + course.name +
    ". Program description: " + (course.description || "Not supplied") + ". Field: " + (course.field_group || "Not supplied") +
    ". Existing subjects (do not duplicate): " + existing.join("; ") +
    ". Return JSON only: {\"subjects\":[{\"name\":\"...\",\"description\":\"one precise sentence\",\"year_level\":1,\"semester\":1,\"units\":3,\"prerequisites\":null}]}." +
    " Provide 8 to 12 DISTINCT core/specialization subjects genuinely relevant to this program. Use a plausible progression from foundations to advanced application. College years 1-4, except five-year Architecture programs which may use years 1-5; Senior High years 1-2. Semester 1 or 2 only. Exclude general education, NSTP, PE and generic subjects. Do not invent official course codes or imply official UM approval. These are StudySpace suggested placements; verify against the registrar prospectus.";
}

function contentPrompt(subject: Row, courseName: string) {
  return "Create a university-quality, subject-specific study pack. Subject: " + subject.name + ". Program: " + courseName + ". Category: " + (subject.category || "Not specified") + ". Catalog description: " + (subject.description || "Use the established scope of this academic subject.") + ". " +
    "Every lesson, quiz question, answer, and flashcard must teach THIS subject, not generic study skills, teaching methods, learning objectives, assessment, motivation, reflection, or unrelated concepts. Identify the discipline actual syllabus scope and core concepts. Build a coherent introductory sequence from foundations to applications. " +
    "Use precise discipline vocabulary, authentic examples, and Philippine or local contexts where appropriate. Never fabricate University of Mindanao course requirements or claim this is an official prospectus. " +
    "For general education subjects teach the named field: Rizal = Philippine colonial history, biography, writings, reform, nationalism and RA 1425; Art Appreciation = elements and principles of art, media, forms, movements, cultural context and interpretation; Ethics = moral frameworks, reasoning, dilemmas and professional/civic applications; Mathematics in the Modern World = patterns, logic, consumer math, data, networks and decision-making; Readings in Philippine History = primary sources, historiography, evidence and Philippine historical periods; The Contemporary World = globalization, institutions, migration, environment and global inequalities; Purposive Communication = audience, purpose, genres and academic/professional communication; Understanding the Self = philosophical, psychological, sociological and cultural perspectives; Science Technology and Society = scientific change, technology, ethics, environment and society; PE = movement, fitness concepts, skill development and safe participation; NSTP = citizenship, community engagement, civic welfare and program-specific learning. " +
    "For program specializations, fit the program and catalog description exactly. Do not use generic cross-course filler. " +
    "Do not write placeholder phrases like this idea is useful because, check the context assumptions evidence, or describe analyze or solve problems in this subject. All five lesson titles must be different and concrete. Each body explains an actual topic with definitions, key ideas, applied examples, misconceptions and recap. Distinguish established facts from interpretations. " +
    "Return JSON only: {\"lessons\":[{\"title\":\"specific topic\",\"body\":\"Complete 140-190 word subject-specific lesson with outcome, explanation, application, misconception and recap.\"}],\"quiz\":[[\"Question?\",[\"A\",\"B\",\"C\",\"D\"],0,\"Explanation.\"]],\"cards\":[[\"Recall question\",\"Accurate answer\"]]}. " +
    "Create exactly 5 lessons, 20 four-option MCQs with zero-based correct answer indices, and 30 flashcards. Quiz questions must cover all lessons, use plausible distractors and distribute correct indices. Flashcards cover definitions, concepts, examples and applications. No duplicate questions."; 
}

export async function POST(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!apiKey || !url || !key) return NextResponse.json({ error: "AI or database environment is not configured." }, { status: 503 });
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Sign in with an administrator account." }, { status: 401 });
  try {
    const db = createClient(url, key, { global: { headers: { Authorization: "Bearer " + token } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth } = await db.auth.getUser(token);
    if (!auth.user) return NextResponse.json({ error: "Your session has expired." }, { status: 401 });
    const { data: isAdmin, error: adminError } = await db.rpc("is_app_admin");
    if (adminError || !isAdmin) return NextResponse.json({ error: "Administrator access is required." }, { status: 403 });
    const body = await req.json();

    if (body.action === "curriculum") {
      const courseId = String(body.courseId || "");
      const { data: course, error } = await db.from("course_catalog").select("*").eq("id", courseId).single();
      if (error || !course) return NextResponse.json({ error: "Program not found." }, { status: 404 });
      const { data: priorBuild } = await db.from("course_subject_map").select("id").eq("course_id", courseId).eq("placement_basis", "StudySpace AI-assisted suggested sequence; not an official UM prospectus").limit(20);
      if ((priorBuild?.length || 0) >= 6) return NextResponse.json({ ok: true, course: course.name, added: 0, skipped: true, message: "Suggested curriculum was already generated for this program." });
      const { data: current } = await db.from("course_subject_map").select("subject_id,subject_catalog(name)").eq("course_id", courseId);
      const existing = (current || []).map((x: any) => { const subject = Array.isArray(x.subject_catalog) ? x.subject_catalog[0] : x.subject_catalog; return subject?.name; }).filter(Boolean);
      const generated = await generate(apiKey, curriculumPrompt(course, existing), 4500);
      const subjects = Array.isArray(generated.subjects) ? generated.subjects : [];
      let added = 0;
      for (const item of subjects) {
        const name = String(item.name || "").trim();
        if (!name || existing.some((x: string) => x.toLowerCase() === name.toLowerCase())) continue;
        const { data: found } = await db.from("subject_catalog").select("id").ilike("name", name).limit(1);
        let subjectId = found?.[0]?.id;
        if (!subjectId) {
          const { data: created, error: createError } = await db.from("subject_catalog").insert({
            name, category: course.field_group || "Program specialization", description: String(item.description || ""),
            level: course.name.startsWith("Senior High School") ? "Senior High School" : "Undergraduate", course_id: courseId
          }).select("id").single();
          if (createError) continue;
          subjectId = created.id;
        }
        const { error: mapError } = await db.from("course_subject_map").upsert({
          course_id: courseId, subject_id: subjectId,
          year_level: Math.max(1, Math.min(course.name.startsWith("Senior High School") ? 2 : (/architecture/i.test(course.name) ? 5 : 4), Number(item.year_level) || 1)),
          semester: Number(item.semester) === 2 ? 2 : 1, is_minor: false, is_core: true,
          units: Number(item.units) || 3,
          placement_basis: "StudySpace AI-assisted suggested sequence; not an official UM prospectus",
          placement_confidence: "suggested",
          source_note: "Generated from program description and standard discipline scope; verify against current registrar curriculum."
        }, { onConflict: "course_id,subject_id" });
        if (!mapError) added++;
      }
      return NextResponse.json({ ok: true, course: course.name, added, suggested: subjects.length });
    }

    const { data: mapping, error: mapError } = await db.from("course_subject_map")
      .select("course_id,subject_id,subject_catalog(id,name,description,category)").order("year_level").limit(1000);
    if (mapError) return NextResponse.json({ error: mapError.message }, { status: 500 });
    const unique = new Map<string, Row>();
    for (const row of mapping || []) {
      const subject = Array.isArray((row as any).subject_catalog) ? (row as any).subject_catalog[0] : (row as any).subject_catalog;
      if (subject?.id && !unique.has(row.subject_id)) unique.set(row.subject_id, { ...subject, course_id: row.course_id });
    }
    const ids = Array.from(unique.keys());
    const { data: oldContent } = await db.from("course_content").select("subject_id,content_type,content").in("subject_id", ids);
    const have = new Set((oldContent || []).filter((x: any) => {
      if (x.content_type !== "lesson") return false;
      const pack = x.content || {};
      const lessons = Array.isArray(pack.lessons) ? pack.lessons : [];
      const quiz = Array.isArray(pack.quiz) ? pack.quiz : [];
      const cards = Array.isArray(pack.cards) ? pack.cards : [];
      if (lessons.length < 3 || quiz.length < 6 || cards.length < 8) return false;
      const text = lessons.map((l: any) => String(l.title || "") + " " + String(l.body || l.content || "")).join(" ").toLowerCase();
      const subjectId = x.subject_id;
      const subject = unique.get(subjectId);
      const isEducationSubject = ["assessment of learning", "curriculum development", "educational psychology"].includes(String(subject?.name || "").toLowerCase());
      const generic = ["this idea is useful because", "check the context, assumptions", "learning objective", "formative assessment", "curriculum alignment"].some((phrase) => text.includes(phrase));
      return !generic || isEducationSubject;
    }).map((x: any) => x.subject_id));
    const force = body.force === true;
    const skipIds = new Set(Array.isArray(body.skipSubjectIds) ? body.skipSubjectIds.map(String) : []);
    const batch = Array.from(unique.values()).filter((s: any) => !skipIds.has(s.id) && (force || !have.has(s.id))).slice(0, 1);
    if (!batch.length) return NextResponse.json({ ok: true, processed: 0, remaining: 0, message: "All mapped subjects already have learning packs." });
    let processed = 0;
    const errors: string[] = [];
    for (const subject of batch) {
      try {
        const courseRow = (mapping || []).find((m: any) => m.subject_id === subject.id);
        const { data: course } = await db.from("course_catalog").select("name").eq("id", courseRow?.course_id || "").maybeSingle();
        const pack = await generate(apiKey, contentPrompt(subject, course?.name || "General studies"), 6500);
        if (!Array.isArray(pack.lessons) || pack.lessons.length < 5 || !Array.isArray(pack.quiz) || pack.quiz.length < 20 || !Array.isArray(pack.cards) || pack.cards.length < 30) throw new Error("Generated content was incomplete. Retry this subject.");
        const allText = pack.lessons.map((x: any) => String(x.title || "") + " " + String(x.body || "")).join(" ").toLowerCase();
        if (["learning objective", "formative assessment", "curriculum alignment", "this idea is useful because", "check the context, assumptions"].some((phrase) => allText.includes(phrase)) && !["assessment of learning", "curriculum development", "educational psychology"].includes(subject.name.toLowerCase())) throw new Error("Generated pack contained unrelated generic education material. Retry this subject.");
        const content = {
          lessons: pack.lessons.slice(0, 5), quiz: pack.quiz.slice(0, 20), cards: pack.cards.slice(0, 30),
          studyGuide: { level: "Introductory to intermediate", course: course?.name || "General studies", subject: subject.name,
            howToStudy: ["Read each lesson and summarize it in your own words.", "Work through examples and self-check prompts.", "Use flashcards for active recall.", "Take the quiz and review each explanation."],
            assessmentNote: "Original StudySpace practice questions for learning; not official UM examination questions." }
        };
        const { data: old } = await db.from("course_content").select("id").eq("subject_id", subject.id).eq("content_type", "lesson").limit(1);
        const row = { course_id: subject.course_id, subject_id: subject.id, content_type: "lesson",
          title: subject.name + " — Study Pack", content, source_title: "Original StudySpace learning material", source_url: null,
          license: "Original AI-assisted educational content; supplementary material, not an official university publication.",
          curriculum_note: "Subject-specific introductory learning pack. Review against the instructor's syllabus." };
        const write = old?.[0] ? await db.from("course_content").update(row).eq("id", old[0].id) : await db.from("course_content").insert(row);
        if (write.error) throw new Error(write.error.message);
        processed++;
      } catch (e: any) { errors.push(subject.name + ": " + (e?.message || "generation failed")); }
    }
    const completed = new Set([...have, ...batch.filter((s: any) => !errors.some((e) => e.startsWith(s.name + ":"))).map((s: any) => s.id)]);
    return NextResponse.json({ ok: true, processed, processedSubjectIds: batch.filter((s: any) => !errors.some((e) => e.startsWith(s.name + ":"))).map((s: any) => s.id), attemptedSubjectIds: batch.map((s: any) => s.id), remaining: Math.max(0, unique.size - skipIds.size - processed), totalSubjects: unique.size, errors });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Curriculum builder failed. Please retry." }, { status: 500 });
  }
}
