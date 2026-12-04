import zlib from "node:zlib";
import { extractPaymentFields, type PaymentAttachmentMime, type PaymentFieldSuggestions } from "./paymentAttachment";

export interface PaymentOcrResult {
  ok: boolean;
  /** "pdf-text" | "vision" | "none" */
  engine: string;
  text: string;
  fields: PaymentFieldSuggestions;
}

/** Transcribes an image to plain text. Injectable so tests never call a network model. */
export type ImageTranscriber = (input: { base64: string; mime: string }) => Promise<string>;

const MAX_TEXT = 20_000;

function decodePdfString(raw: string): string {
  return raw
    .replace(/\\([nrtbf()\\])/g, (_m, c: string) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" })[c] || c)
    .replace(/\\([0-7]{1,3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
}

function decodeHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!/^[0-9A-Fa-f]+$/.test(clean) || clean.length % 2) return "";
  const buf = Buffer.from(clean, "hex");
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    let s = "";
    for (let i = 2; i + 1 < buf.length; i += 2) s += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    return s;
  }
  return buf.toString("latin1");
}

function textFromContentStream(content: string): string {
  const parts: string[] = [];
  for (const m of content.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ/g)) {
    if (m[1] !== undefined) parts.push(decodePdfString(m[1]));
    else if (m[2] !== undefined) parts.push(decodeHexString(m[2]));
    else if (m[3] !== undefined) {
      for (const s of m[3].matchAll(/\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>/g)) {
        parts.push(s[1] !== undefined ? decodePdfString(s[1]) : decodeHexString(s[2] || ""));
      }
    }
    parts.push("\n");
  }
  return parts.join("").replace(/[^\S\n]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

/** Extracts embedded (non-scanned) text from a PDF: plain and Flate-compressed content streams. */
export function extractPdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const chunks: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const body = Buffer.from(m[1], "latin1");
    let content = "";
    try {
      content = zlib.inflateSync(body).toString("latin1");
    } catch {
      content = m[1];
    }
    const t = textFromContentStream(content);
    if (t) chunks.push(t);
  }
  return chunks.join("\n").slice(0, MAX_TEXT);
}

const TRANSCRIBE_PROMPT =
  "Transcribe ALL visible text from this bank or e-wallet transfer receipt exactly as written (Arabic and English, digits and references included), line by line. Output plain text only, no commentary.";

export const defaultImageTranscriber: ImageTranscriber = async ({ base64, mime }) => {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return "";
  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey });
  const model = (process.env.UAS_GEMINI_FAST_MODEL || "").trim() || "gemini-3.8-flash";
  const response = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: base64 } }, { text: TRANSCRIBE_PROMPT }] }],
    config: { temperature: 0 },
  });
  return String(response.text || "");
};

/** Never throws: an empty/failed OCR simply yields no suggestions and never blocks submission. */
export async function extractAttachmentText(input: {
  buffer: Buffer;
  mime: PaymentAttachmentMime;
  transcribe?: ImageTranscriber;
  /** Client-side recognized text (e.g. native TextDetector) merged in when provided. */
  hintText?: string;
}): Promise<PaymentOcrResult> {
  let text = "";
  let engine = "none";
  try {
    if (input.mime === "application/pdf") {
      text = extractPdfText(input.buffer);
      if (text) engine = "pdf-text";
    } else {
      const transcribe = input.transcribe || defaultImageTranscriber;
      text = (await transcribe({ base64: input.buffer.toString("base64"), mime: input.mime })).trim();
      if (text) engine = "vision";
    }
  } catch {
    text = "";
    engine = "none";
  }
  const hint = String(input.hintText || "").trim().slice(0, 4000);
  if (hint) text = `${hint}\n${text}`.trim();
  text = text.slice(0, MAX_TEXT);
  return { ok: Boolean(text), engine, text, fields: extractPaymentFields(text) };
}
