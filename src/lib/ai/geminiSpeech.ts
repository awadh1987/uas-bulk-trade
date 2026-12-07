import { GoogleGenAI } from "@google/genai";
import {
  sanitizeCopilotVisibleReply,
  splitTextForSequentialSpeech,
  type CopilotDialectMode,
} from "@/lib/ai/yemeniLocalization";
import { sanitizeSpeechText } from "@/lib/speechSanitizer";

export const DEFAULT_GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-2.5-pro-preview-tts",
];

function wrapPcm16ToWavBuffer(pcmBytes: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const dataSize = pcmBytes.length;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // Linear PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBytes]);
}

function concatWavBuffers(wavBuffers: Buffer[]): Buffer {
  if (wavBuffers.length === 1) return wavBuffers[0];
  const pcmParts: Buffer[] = [];
  let sampleRate = 24000;
  let channels = 1;

  for (let idx = 0; idx < wavBuffers.length; idx++) {
    const buf = wavBuffers[idx];
    if (
      buf.length > 44 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WAVE"
    ) {
      if (idx === 0) {
        channels = buf.readUInt16LE(22) || 1;
        sampleRate = buf.readUInt32LE(24) || 24000;
      }
      pcmParts.push(buf.subarray(44));
    } else {
      pcmParts.push(buf);
    }
  }
  return wrapPcm16ToWavBuffer(Buffer.concat(pcmParts), sampleRate, channels);
}

export async function synthesizeGeminiSpeechAudio(params: {
  text: string;
  lang?: "ar" | "en";
  dialect?: CopilotDialectMode;
  voiceName?: string;
  geminiApiKey?: string;
  speakReasoning?: boolean;
}): Promise<{ ok: true; wavBuffer: Buffer; model: string } | { ok: false; reason: string }> {
  const speakReasoning = params.speakReasoning === true;
  const sanitized = sanitizeSpeechText(sanitizeCopilotVisibleReply(params.text), {
    lang: params.lang,
    speakReasoning,
  });
  if (!sanitized) {
    return { ok: false, reason: "EMPTY_SPOKEN_TEXT" };
  }

  const apiKey = params.geminiApiKey ?? process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, reason: "GEMINI_API_KEY_UNCONFIGURED" };
  }

  const lang: "ar" | "en" =
    params.lang === "en" || params.lang === "ar"
      ? params.lang
      : /[\u0600-\u06FF]/.test(sanitized)
      ? "ar"
      : "en";
  const dialect: CopilotDialectMode = params.dialect === "msa" ? "msa" : "yemeni";
  const chunks = splitTextForSequentialSpeech(sanitized, {
    lang,
    dialect,
    maxChunkChars: 900,
  });
  if (chunks.length === 0) {
    return { ok: false, reason: "EMPTY_SPOKEN_TEXT" };
  }

  const configuredPrimary = process.env.UAS_GEMINI_TTS_MODEL?.trim();
  const modelQueue = Array.from(
    new Set([
      ...(configuredPrimary ? [configuredPrimary] : []),
      ...DEFAULT_GEMINI_TTS_MODELS,
    ])
  );

  const voiceName = params.voiceName || (lang === "ar" ? "Orus" : "Aoede");
  const deliveryInstruction =
    lang === "ar"
      ? dialect === "yemeni"
        ? "اقرأ النص التالي بصوت دافئ وهادئ وواضح بنبرة عربية يمنية طبيعية ومحببة بدون زيادة أو تغيير في النص:"
        : "اقرأ النص التالي بصوت دافئ وهادئ وواضح وبهدوء واتزان بدون أي إضافة:"
      : "Read the following text aloud in a calm, warm, natural advisory voice without adding extra words:";

  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: "v1beta" } });
  let lastError = "TTS_UNAVAILABLE";

  for (const model of modelQueue) {
    try {
      const chunkWavBuffers: Buffer[] = [];
      let allSucceeded = true;

      for (const chunkText of chunks) {
        const response = await ai.models.generateContent({
          model,
          contents: `${deliveryInstruction}\n\n${chunkText}`,
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });
        const audioPart = response.candidates?.[0]?.content?.parts?.find(
          (p) => Boolean(p.inlineData?.data)
        );
        const rawData = audioPart?.inlineData?.data;
        const mime = audioPart?.inlineData?.mimeType || "audio/wav";
        if (!rawData) {
          lastError = `${model}: EMPTY_AUDIO_PART`;
          allSucceeded = false;
          break;
        }

        const decoded = Buffer.from(rawData, "base64");
        if (
          mime.toLowerCase().includes("wav") ||
          (decoded.length > 4 && decoded.subarray(0, 4).toString("ascii") === "RIFF")
        ) {
          chunkWavBuffers.push(decoded);
        } else {
          const rateMatch = mime.match(/rate=(\d+)/i);
          const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;
          chunkWavBuffers.push(wrapPcm16ToWavBuffer(decoded, sampleRate, 1));
        }
      }

      if (allSucceeded && chunkWavBuffers.length > 0) {
        return {
          ok: true,
          wavBuffer: concatWavBuffers(chunkWavBuffers),
          model,
        };
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[GeminiSpeak] Model ${model} failed:`, lastError.slice(0, 200));
    }
  }

  return { ok: false, reason: lastError };
}
