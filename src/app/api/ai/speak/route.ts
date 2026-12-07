/**
 * UAS Enterprise — Server-Side Gemini Natural Speech (TTS) API Route
 *
 * Uses @google/genai under v1beta (`gemini-3.8-flash-tts`, cascading cleanly to
 * `gemini-3.8-flash-lite-tts` / `gemini-2.5-pro-preview-tts` on error) with
 * `GEMINI_API_KEY` read strictly on the server.
 *
 * Prepares Yemeni / MSA / English text via `formatSpokenTextForGeminiTts` and
 * streams standard playable `audio/wav` back to the client (falling back cleanly
 * with HTTP 503 `{ fallback: true }` if offline/unconfigured so the browser uses
 * local Web Speech synthesis).
 */
import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction } from "@/lib/apiHelpers";
import { synthesizeGeminiSpeechAudio } from "@/lib/ai/geminiSpeech";
import { sanitizeSpeechText } from "@/lib/speechSanitizer";
import { sanitizeCopilotVisibleReply } from "@/lib/ai/yemeniLocalization";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawSource = String(body.visibleReply ?? body.text ?? "").trim();
    const lang = body.lang === "en" || body.lang === "ar" ? body.lang : undefined;
    const speakReasoning = body.speakReasoning === true;
    const sanitizedText = sanitizeSpeechText(sanitizeCopilotVisibleReply(rawSource), {
      lang,
      speakReasoning,
    });
    if (!sanitizedText) {
      return NextResponse.json(
        { error: "Text is required", fallback: true, reason: "EMPTY_SPOKEN_TEXT" },
        { status: 400 }
      );
    }

    if (!process.env.GEMINI_API_KEY?.trim()) {
      return NextResponse.json(
        { fallback: true, reason: "GEMINI_API_KEY_UNCONFIGURED" },
        { status: 503 }
      );
    }

    const auth = await authorizeApiAction(body, req, { moduleId: "dashboard", action: "view" });
    if (!auth.ok) return auth.response;

    const dialect = body.dialect === "msa" ? "msa" : "yemeni";
    const voiceName = typeof body.voiceName === "string" ? body.voiceName : undefined;

    const result = await synthesizeGeminiSpeechAudio({
      text: sanitizedText,
      lang,
      dialect,
      voiceName,
      speakReasoning,
    });

    if (!result.ok) {
      return NextResponse.json(
        { fallback: true, reason: result.reason },
        { status: 503 }
      );
    }

    return new NextResponse(new Uint8Array(result.wavBuffer), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-UAS-TTS-Model": result.model,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "TTS failed";
    return NextResponse.json({ fallback: true, reason: msg }, { status: 503 });
  }
});
