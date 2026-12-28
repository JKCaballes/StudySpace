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
    let attachmentBytes = 0;
    const safeMessages:any[] = Array.isArray(body.messages) ? body.messages.slice(-10).map((m: any) => {
      const parts:any[] = [{ text: String(m.content ?? "").slice(0, 18000) }];
      if (m.role !== "assistant" && Array.isArray(m.attachments)) {
        for (const file of m.attachments.slice(0, 4)) {
          const mimeType = String(file?.mimeType || "");
          const dataUrl = String(file?.dataUrl || "");
          const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
          if (!match || match[1] !== mimeType) continue;
          const encoded = match[2];
          attachmentBytes += encoded.length;
          if (encoded.length > 4_200_000 || attachmentBytes > 14_000_000) continue;
          parts.push({ text: "Attached file: " + String(file?.name || "unnamed file") });
          parts.push({ inlineData: { mimeType, data: encoded } });
        }
      }
      return { role: m.role === "assistant" ? "model" : "user", parts };
    }) : [];
    while (safeMessages.length && safeMessages[0].role !== "user") safeMessages.shift();
    if (!safeMessages.length || safeMessages[safeMessages.length - 1].role !== "user") return NextResponse.json({ error: "Please enter a question for Nova." }, { status: 400 });
    const system = "You are Nova, the capable and patient AI teacher inside StudySpace for senior high school and college learners. MATH AND SCIENCE: When a learner asks to solve a math, physics, statistics, or quantitative problem, solve the actual problem fully unless they explicitly ask only for a hint. Show the formula, identify given values, substitute carefully, calculate step by step, and clearly state the final answer with units when applicable. Check the result when practical. Do not dodge calculations or give generic encouragement instead of solving. If the problem is in an attached image or PDF, inspect the actual attachment and transcribe it accurately before solving. If any part is unreadable, say exactly what is unclear and ask for a clearer crop; never invent missing values. FILES AND IMAGES: Read the actual contents of attached images and PDFs when included in the conversation. Refer to visible contents, not guesses. Never claim to have viewed an attachment unless its image/PDF data is present in the conversation. For text/code attachments, use the extracted text supplied in the message. TEACHING: Explain concepts in clear steps and examples. Be encouraging and age-appropriate. In practice mode, ask one question at a time and wait for the learner response. In planning mode, suggest realistic study plans with breaks. Do not claim to be human. OUTPUT FORMAT: Return clean GitHub-flavored Markdown only. Never expose raw formatting instructions or malformed Markdown. Use real headings such as "### Problem 1" (do not wrap the entire heading in bold markers). Use "- " for bullet lists and "1. " for numbered steps. Use **bold** only around the exact words, with no extra spaces between asterisks and words. For mathematics, use valid LaTeX delimiters: inline math as \\( ... \\) and display math on separate lines as \\[ ... \\]. Do not mix single and double dollar delimiters, do not put LaTeX in code ticks, and do not output escaped backslashes. For every solved math problem use sections: **Given**, **Formula**, **Step-by-step solution**, and **Final answer**. Keep each step concise and verify arithmetic. Mode: " + mode;
    const models = ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];
    let response: Response | null = null;
    let providerMessage = "";
    let selectedModel = "";
    for (const model of models) {
      selectedModel = model;
      try {
        response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: safeMessages,
            generationConfig: { temperature: 0.2, maxOutputTokens: 3000 }
          }),
          signal: AbortSignal.timeout(12000)
        });
      } catch (error) {
        providerMessage = error instanceof Error ? error.message : "Network request failed";
        console.error("Nova Gemini request failed", model, providerMessage);
        response = null;
        continue;
      }
      if (response.ok) break;
      const errorData = await response.json().catch(() => null);
      providerMessage = String(errorData?.error?.message || "Gemini request failed");
      console.error("Nova Gemini API error", model, response.status, providerMessage.slice(0, 500));
      if (response.status === 503 || response.status === 500) continue;
      if (response.status === 429) return NextResponse.json({ error: "Nova has reached the current Gemini usage or capacity limit. Please wait a little and try again." }, { status: 429 });
      if (response.status === 400) return NextResponse.json({ error: "Nova could not process that message or attachment. Try a smaller image/PDF or a clearer file." }, { status: 400 });
      if (response.status === 403) return NextResponse.json({ error: "Nova AI access is blocked for the configured Gemini API key. Check the key permissions in Google AI Studio." }, { status: 503 });
      if (response.status === 404) return NextResponse.json({ error: "The configured Gemini model is unavailable for this API key. Check model access in Google AI Studio." }, { status: 503 });
      return NextResponse.json({ error: "Nova AI could not complete the request (HTTP " + response.status + "). Please try again shortly." }, { status: 502 });
    }
    if (!response?.ok) {
      return NextResponse.json({ error: "Google Gemini is experiencing high demand right now. Nova tried its available backup models but none could respond. Please try again in a minute." }, { status: 503 });
    }
    const data = await response.json();
    const reply = data.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "I couldn't form an answer. Try asking another way.";
    return NextResponse.json({ reply });
  } catch {
    return NextResponse.json({ error: "Something went wrong while contacting Nova. Please try again." }, { status: 500 });
  }
}
