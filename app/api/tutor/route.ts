import { NextRequest, NextResponse } from "next/server";
export async function POST(req: NextRequest) {
  const key = process.env.AI_GATEWAY_API_KEY;
  if (!key) return NextResponse.json({ error: "AI tutor is not connected yet. Add AI_GATEWAY_API_KEY in Vercel project environment variables." }, { status: 503 });
  try {
    const { messages, mode = "teach" } = await req.json();
    const safeMessages = Array.isArray(messages) ? messages.slice(-12).map((m: {role:string;content:string}) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content).slice(0, 5000) })) : [];
    const system = "You are Nova, the kind and clear AI teacher inside StudySpace, a learning platform for senior high school and college students. Teach step by step, use simple examples, ask guiding questions when useful, and never shame learners. Help students understand rather than simply copy answers. For quiz mode, ask one question at a time and wait for the learner's answer. Keep responses organized and concise. Do not claim to be a human teacher.";
    const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", { method: "POST", headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "openai/gpt-4.1-mini", messages: [{ role: "system", content: system + " Current mode: " + mode }, ...safeMessages], temperature: 0.5 }) });
    if (!response.ok) return NextResponse.json({ error: "The AI service could not respond. Please try again shortly." }, { status: 502 });
    const data = await response.json();
    return NextResponse.json({ reply: data.choices?.[0]?.message?.content ?? "I couldn't form an answer. Try asking another way." });
  } catch { return NextResponse.json({ error: "Something went wrong while contacting your AI teacher." }, { status: 500 }); }
}
