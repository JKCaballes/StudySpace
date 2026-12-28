import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export async function POST(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!apiKey) return NextResponse.json({ error: "Nova is not connected yet. Add GEMINI_API_KEY to Vercel Environment Variables." }, { status: 503 });
  if (!supabaseUrl || !supabaseKey) return NextResponse.json({ error: "StudySpace authentication is not configured." }, { status: 503 });

  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Please sign in to use Nova." }, { status: 401 });

  try {
    const authClient = createClient(supabaseUrl, supabaseKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return NextResponse.json({ error: "Your session expired. Please sign in again." }, { status: 401 });

    const { data: allowed, error: limitError } = await authClient.rpc("consume_ai_request");
    if (limitError) return NextResponse.json({ error: "Could not check your AI usage. Please try again later." }, { status: 503 });
    if (!allowed) return NextResponse.json({ error: "You've reached the daily free study-helper limit (20 messages). Come back tomorrow to continue." }, { status: 429 });

    const body = await req.json();
    const mode = ["teach", "practice", "plan"].includes(body.mode) ? body.mode : "teach";
    const safeMessages: any[] = Array.isArray(body.messages) ? body.messages.slice(-10).map((m: { role: string; content: string }) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: String(m.content ?? "").slice(0, 18000) }]
    })) : [];
    if (!safeMessages.length || safeMessages[safeMessages.length - 1].role !== "user") return NextResponse.json({ error: "Please enter a question for Nova." }, { status: 400 });
    const attachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 4) : [];
    let attachmentBytes = 0;
    const fileParts = attachments.flatMap((file: any) => {
      const mimeType = String(file?.mimeType || "");
      const encoded = String(file?.data || "");
      const allowed = mimeType === "application/pdf" || ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType);
      if (!allowed || !encoded || encoded.length > 4_200_000) return [];
      attachmentBytes += encoded.length;
      if (attachmentBytes > 4_200_000) return [];
      return [{ inlineData: { mimeType, data: encoded } }];
    });
    if (fileParts.length) safeMessages[safeMessages.length - 1].parts.push(...fileParts);

    const system = "You are Nova, the kind, patient AI teacher inside StudySpace for senior high school and college learners. Teach clearly with simple examples and step-by-step explanations. Help students understand instead of merely copying answers. Be encouraging and never shame learners. In practice mode, ask one question at a time and wait for the learner's response. In planning mode, suggest realistic and balanced study plans with breaks. Keep answers concise, organized, and age-appropriate. Do not claim to be human. Mode: " + mode;
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: safeMessages,
        generationConfig: { temperature: 0.5, maxOutputTokens: 1200 }
      }),
      signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) {
      if (response.status === 429) return NextResponse.json({ error: "Nova is at the free service limit right now. Please try again later." }, { status: 429 });
      return NextResponse.json({ error: "Gemini could not respond right now. Please try again shortly." }, { status: 502 });
    }
    const data = await response.json();
    const reply = data.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "I couldn't form an answer. Try asking another way.";
    return NextResponse.json({ reply });
  } catch {
    return NextResponse.json({ error: "Something went wrong while contacting Nova. Please try again." }, { status: 500 });
  }
}
