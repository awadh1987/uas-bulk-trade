"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  FileText,
  Loader2,
  MessageSquare,
  Paperclip,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

type ArabicAccentId = "msa" | "ye-sanaani" | "ye-adeni" | "ye-hadhrami" | "ye-taizzi";
type SpeechLang = "ar" | "en";

interface AccentProfile {
  id: ArabicAccentId;
  shortAr: string;
  shortEn: string;
  isYemeni: boolean;
  locale: string;
  rate: number;
  pitch: number;
  slangHint?: string;
}

interface FollowUpChip {
  labelEn: string;
  labelAr: string;
  promptEn: string;
  promptAr: string;
  accentSwitch?: ArabicAccentId;
}

interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: Array<{ name: string; mimeType: string; dataUrl: string }>;
  followUpChips?: FollowUpChip[];
  voiceAudioDataUrl?: string;
  voiceAudioAccent?: ArabicAccentId;
}

let clientIdSeq = 0;
const nextClientId = (prefix: string) => `${prefix}_${++clientIdSeq}`;

const ACCENT_STORAGE_KEY = "trading_ye_ai_concierge_accent";
const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const ACCENT_ORDER: ArabicAccentId[] = [
  "msa",
  "ye-sanaani",
  "ye-adeni",
  "ye-hadhrami",
  "ye-taizzi",
];

const ACCENT_PROFILES: Record<ArabicAccentId, AccentProfile> = {
  msa: {
    id: "msa",
    shortAr: "فصحى (معتدل)",
    shortEn: "MSA",
    isYemeni: false,
    locale: "ar-SA",
    rate: 1.0,
    pitch: 1.0,
  },
  "ye-sanaani": {
    id: "ye-sanaani",
    shortAr: "يمني · صنعاني",
    shortEn: "Yemeni · Sana'ani",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.95,
    pitch: 0.97,
    slangHint:
      "Use light, warm, business-appropriate Sana'ani Yemeni Arabic phrasing while keeping trading details clear.",
  },
  "ye-adeni": {
    id: "ye-adeni",
    shortAr: "يمني · عدني",
    shortEn: "Yemeni · Adeni",
    isYemeni: true,
    locale: "ar-YE",
    rate: 1.02,
    pitch: 1.04,
    slangHint:
      "Use light, friendly, business-appropriate Adeni Yemeni Arabic phrasing while keeping trading details clear.",
  },
  "ye-hadhrami": {
    id: "ye-hadhrami",
    shortAr: "يمني · حضرمي",
    shortEn: "Yemeni · Hadhrami",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.96,
    pitch: 0.98,
    slangHint:
      "Use light, warm, courteous Hadhrami Yemeni Arabic phrasing while keeping trading details clear.",
  },
  "ye-taizzi": {
    id: "ye-taizzi",
    shortAr: "يمني · تعزي",
    shortEn: "Yemeni · Ta'izzi",
    isYemeni: true,
    locale: "ar-YE",
    rate: 0.99,
    pitch: 1.02,
    slangHint:
      "Use light, approachable, business-appropriate Ta'izzi Yemeni Arabic phrasing while keeping trading details clear.",
  },
};

const STARTER_CHIPS: FollowUpChip[] = [
  {
    labelEn: "Bulk & partial inventory",
    labelAr: "مخزون الجملة والتجزئة",
    promptEn: "How does Trading-YE handle bulk wholesale and partial-goods inventory?",
    promptAr: "كيف تدير Trading-YE مخزون الجملة والبضائع المجزأة؟",
  },
  {
    labelEn: "Multi-currency invoices",
    labelAr: "فواتير متعددة العملات",
    promptEn: "Explain multi-currency invoicing (YER, SAR, USD) and client portals.",
    promptAr: "اشرح لي الفوترة بالريال اليمني والسعودي والدولار وبوابة العملاء.",
  },
  {
    labelEn: "Ask in Yemeni Arabic",
    labelAr: "تحدث باللهجة اليمنية",
    promptEn: "كلّمني باللهجة اليمنية واشرح لي أبرز مزايا منصة Trading-YE.",
    promptAr: "كلّمني باللهجة اليمنية واشرح لي أبرز مزايا منصة Trading-YE.",
    accentSwitch: "ye-sanaani",
  },
];

const isSpeechSupported = () =>
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";

const readStoredAccent = (): ArabicAccentId => {
  if (typeof window === "undefined") return "msa";
  try {
    const raw = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (raw && raw in ACCENT_PROFILES) return raw as ArabicAccentId;
  } catch {
    // ignore
  }
  return "msa";
};

const sanitizeForSpeech = (raw: string) =>
  raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#]+/g, " ")
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

const detectLang = (text: string, fallback: SpeechLang): SpeechLang => {
  const ar = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const en = (text.match(/[A-Za-z]/g) || []).length;
  if (ar > 0 && (ar >= en * 0.5 || ar >= 4)) return "ar";
  if (en > 0) return "en";
  return fallback;
};

const splitSpeechSegments = (raw: string, fallback: SpeechLang) => {
  const cleaned = sanitizeForSpeech(raw);
  if (!cleaned) return [] as Array<{ text: string; lang: SpeechLang }>;
  const pieces = cleaned
    .split(/(?<=[.!?؟])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: Array<{ text: string; lang: SpeechLang }> = [];
  for (const piece of pieces) {
    let rem = piece;
    while (rem.length > 220) {
      const slice = rem.slice(0, 220);
      const cut = Math.max(slice.lastIndexOf("،"), slice.lastIndexOf(","), slice.lastIndexOf(" "));
      const idx = cut > 80 ? cut + 1 : 220;
      const chunk = rem.slice(0, idx).trim();
      if (chunk) out.push({ text: chunk, lang: detectLang(chunk, fallback) });
      rem = rem.slice(idx).trim();
    }
    if (rem) out.push({ text: rem, lang: detectLang(rem, fallback) });
  }
  return out;
};

const loadVoices = (timeoutMs = 600): Promise<SpeechSynthesisVoice[]> => {
  if (!isSpeechSupported()) return Promise.resolve([]);
  const synth = window.speechSynthesis;
  const existing = synth.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      synth.removeEventListener?.("voiceschanged", finish);
      resolve(synth.getVoices());
    };
    const timer = window.setTimeout(finish, timeoutMs);
    synth.addEventListener?.("voiceschanged", finish);
  });
};

const pickVoice = (voices: SpeechSynthesisVoice[], lang: SpeechLang): SpeechSynthesisVoice | null => {
  const norm = (s: string) => s.replace("_", "-").toLowerCase();
  const matching = voices.filter((v) => norm(v.lang).startsWith(lang));
  if (!matching.length) return null;
  const prefs =
    lang === "ar"
      ? ["ar-ye", "ar-sa", "ar-om", "ar-ae", "ar-kw", "ar-qa", "ar-bh"]
      : ["en-us", "en-gb"];
  for (const p of prefs) {
    const found = matching.find((v) => norm(v.lang) === p);
    if (found) return found;
  }
  return matching.find((v) => v.default) || matching[0];
};

const renderInline = (text: string): React.ReactNode[] =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[0.88em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });

const renderFormatted = (text: string): React.ReactNode => {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let paras: string[] = [];
  let bullets: string[] = [];
  const flushP = (k: string) => {
    if (!paras.length) return;
    const c = paras.join("\n").trim();
    paras = [];
    if (c) {
      blocks.push(
        <p key={k} dir="auto" style={{ unicodeBidi: "plaintext" }} className="whitespace-pre-wrap break-words leading-relaxed">
          {renderInline(c)}
        </p>
      );
    }
  };
  const flushB = (k: string) => {
    if (!bullets.length) return;
    const items = [...bullets];
    bullets = [];
    blocks.push(
      <ul key={k} className="list-disc ps-4 space-y-1 marker:text-emerald-600 dark:marker:text-emerald-400">
        {items.map((it, idx) => (
          <li key={idx} dir="auto" style={{ unicodeBidi: "plaintext" }} className="break-words leading-relaxed">
            {renderInline(it)}
          </li>
        ))}
      </ul>
    );
  };
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (!t) {
      flushP(`p_${idx}`);
      flushB(`b_${idx}`);
      return;
    }
    const m = t.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (m) {
      flushP(`p_${idx}`);
      bullets.push(m[1]);
    } else {
      flushB(`b_${idx}`);
      paras.push(line);
    }
  });
  flushP("p_end");
  flushB("b_end");
  return <div className="space-y-1.5">{blocks}</div>;
};

export function TradingAiConciergeWidget() {
  const [open, setOpen] = useState(false);
  const [uiLang, setUiLang] = useState<"ar" | "en">(() =>
    typeof document !== "undefined" && document.documentElement.lang?.toLowerCase().startsWith("en")
      ? "en"
      : "ar"
  );
  const isAr = uiLang === "ar";
  const [selectedAccent, setSelectedAccent] = useState<ArabicAccentId>(() => readStoredAccent());
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome_trading",
      role: "assistant",
      text: "أهلاً بك في **المساعد الذكي لمنصة Trading-YE** لتجارة الجملة والبضائع المجزأة والمستودعات والفوترة متعددة العملات. كيف يمكنني مساعدتك اليوم؟",
      followUpChips: STARTER_CHIPS,
    },
  ]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [voiceUnavailable, setVoiceUnavailable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const backendTtsUnavailableRef = useRef(false);
  const sessionRef = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, selectedAccent);
    } catch {
      // ignore
    }
  }, [selectedAccent]);

  useEffect(() => {
    if (!isSpeechSupported()) return;
    const synth = window.speechSynthesis;
    synth.getVoices();
    const warmup = () => synth.getVoices();
    synth.addEventListener?.("voiceschanged", warmup);
    return () => {
      synth.removeEventListener?.("voiceschanged", warmup);
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, open]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      activeAudioRef.current?.pause();
      if (isSpeechSupported()) window.speechSynthesis.cancel();
    };
  }, []);

  const stopSpeech = () => {
    sessionRef.current += 1;
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
    }
    if (isSpeechSupported()) window.speechSynthesis.cancel();
    setSpeakingId(null);
  };

  const speakBrowser = async (msgId: string, text: string): Promise<boolean> => {
    if (!isSpeechSupported()) {
      setVoiceUnavailable(true);
      return false;
    }
    const segs = splitSpeechSegments(text, isAr ? "ar" : "en");
    if (!segs.length) return false;
    const sid = ++sessionRef.current;
    const synth = window.speechSynthesis;
    let voices = synth.getVoices();
    if (!voices.length) voices = await loadVoices(600);
    if (sessionRef.current !== sid) return false;
    synth.cancel();
    setSpeakingId(msgId);
    setNotice(null);

    const profile = ACCENT_PROFILES[selectedAccent];
    const run = (idx: number) => {
      if (sessionRef.current !== sid) return;
      if (idx >= segs.length) {
        setSpeakingId(null);
        return;
      }
      const seg = segs[idx];
      const u = new SpeechSynthesisUtterance(seg.text);
      const voice = pickVoice(voices, seg.lang);
      if (seg.lang === "ar") {
        u.lang = voice?.lang || profile.locale;
        u.rate = profile.rate;
        u.pitch = profile.pitch;
      } else {
        u.lang = voice?.lang || "en-US";
        u.rate = 1.0;
        u.pitch = 1.0;
      }
      if (voice) u.voice = voice;
      u.onend = () => {
        if (sessionRef.current !== sid) return;
        if (idx + 1 < segs.length) run(idx + 1);
        else setSpeakingId(null);
      };
      u.onerror = (ev) => {
        if (sessionRef.current !== sid) return;
        setSpeakingId(null);
        if (ev.error === "canceled" || ev.error === "interrupted") return;
        setNotice(
          ev.error === "not-allowed"
            ? isAr
              ? "منع المتصفح التشغيل التلقائي. اضغط «استماع» مجدداً."
              : "Autoplay blocked. Click Listen again to play."
            : isAr
            ? "تعذر تشغيل الصوت حالياً. يمكنك المتابعة نصياً."
            : "Voice playback could not start right now."
        );
      };
      synth.speak(u);
    };
    run(0);
    return true;
  };

  const handleSpeak = async (msg: ChatMessage) => {
    if (speakingId === msg.id) {
      stopSpeech();
      return;
    }
    stopSpeech();
    setNotice(null);

    const playUrl = (url: string) => {
      const a = new Audio(url);
      activeAudioRef.current = a;
      setSpeakingId(msg.id);
      a.onended = () => setSpeakingId(null);
      a.onerror = () => setSpeakingId(null);
      void a.play().catch(() => setSpeakingId(null));
    };

    if (msg.voiceAudioDataUrl && msg.voiceAudioAccent === selectedAccent) {
      playUrl(msg.voiceAudioDataUrl);
      return;
    }

    if (!backendTtsUnavailableRef.current) {
      const profile = ACCENT_PROFILES[selectedAccent];
      setLoadingTtsId(msg.id);
      try {
        const res = await fetch("/api/ai/concierge-tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: sanitizeForSpeech(msg.text).slice(0, 950),
            voice: "Kore",
            accent: selectedAccent,
            ...(profile.isYemeni ? { locale: "ar-YE" } : {}),
          }),
        });
        if (res.status === 404 || res.status === 501 || res.status === 503) {
          backendTtsUnavailableRef.current = true;
        }
        const data = (await res.json().catch(() => ({}))) as { audioDataUrl?: string };
        if (res.ok && data.audioDataUrl) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.id
                ? { ...m, voiceAudioDataUrl: data.audioDataUrl, voiceAudioAccent: selectedAccent }
                : m
            )
          );
          playUrl(data.audioDataUrl);
          return;
        }
      } catch {
        // fallback to browser speechSynthesis
      } finally {
        setLoadingTtsId(null);
      }
    }

    const ok = await speakBrowser(msg.id, msg.text);
    if (!ok) setVoiceUnavailable(true);
  };

  const handleAttach = (files: FileList | null) => {
    if (!files?.length) return;
    setNotice(null);
    Array.from(files)
      .slice(0, Math.max(0, 2 - attachments.length))
      .forEach((file) => {
        if (!ALLOWED_MIMES.has(file.type)) {
          setNotice(
            isAr
              ? "يُسمح فقط بملفات الصور (JPG/PNG/WebP) أو PDF."
              : "Only JPG, PNG, WebP images or PDF files are supported."
          );
          return;
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setNotice(
            isAr
              ? `الملف "${file.name}" يتجاوز الحد المسموح (5 ميجابايت).`
              : `File "${file.name}" exceeds the 5MB limit.`
          );
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          if (!dataUrl) return;
          setAttachments((prev) =>
            [...prev, { id: nextClientId("att"), name: file.name, mimeType: file.type, dataUrl }].slice(0, 2)
          );
        };
        reader.readAsDataURL(file);
      });
  };

  const handleSend = async (overrideText?: string, accentOverride?: ArabicAccentId) => {
    const query = (overrideText ?? input).trim();
    const pendingAtts = [...attachments];
    if (!query && pendingAtts.length === 0) return;
    if (isSending) return;

    const effectiveAccent = accentOverride ?? selectedAccent;
    if (accentOverride && accentOverride !== selectedAccent) setSelectedAccent(accentOverride);

    setNotice(null);
    setInput("");
    setAttachments([]);

    const userMsg: ChatMessage = {
      id: nextClientId("u"),
      role: "user",
      text: query || (isAr ? "تحليل المرفق المرسل." : "Analyze attached file."),
      attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
    };

    const historyPayload = messages.slice(-12).map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setIsSending(true);

    try {
      const profile = ACCENT_PROFILES[effectiveAccent];
      const res = await fetch("/api/ai/concierge-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: query,
          uiLang,
          voiceAccent: effectiveAccent,
          ...(profile.isYemeni ? { accentLocale: profile.locale, slangHint: profile.slangHint } : {}),
          history: historyPayload,
          attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        followUpChips?: FollowUpChip[];
      };
      const assistantMsg: ChatMessage = {
        id: nextClientId("a"),
        role: "assistant",
        text:
          data.reply ||
          (isAr
            ? "عذراً، لم أتمكن من صياغة الرد الآن. حاول مجدداً."
            : "Sorry, I couldn't generate a reply right now. Please try again."),
        followUpChips:
          Array.isArray(data.followUpChips) && data.followUpChips.length > 0
            ? data.followUpChips.slice(0, 3)
            : STARTER_CHIPS,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setNotice(
        isAr
          ? "تعذر الاتصال بالمساعد حالياً. تحقق من الشبكة وحاول مجدداً."
          : "Unable to reach the assistant right now. Please try again."
      );
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="print:hidden fixed bottom-5 start-5 z-[60]" dir={isAr ? "rtl" : "ltr"}>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={isAr ? "فتح المساعد الذكي لـ Trading-YE" : "Open Trading-YE AI Concierge"}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xl border border-emerald-500/40 transition-all"
        >
          <Sparkles className="w-4 h-4" />
          <span>{isAr ? "المساعد الذكي · Trading-YE" : "Trading-YE AI Concierge"}</span>
        </button>
      ) : (
        <div className="w-[min(92vw,390px)] h-[min(78vh,580px)] rounded-2xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100">
          {/* Header */}
          <div className="px-3.5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                <h2 className="text-xs font-bold truncate">
                  {isAr ? "المساعد الذكي · Trading-YE" : "Trading-YE AI Concierge"}
                </h2>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {isAr ? "جملة وتجزئة · مستودعات · صوت يمني" : "Wholesale · Warehouses · Yemeni Voice"}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <select
                value={selectedAccent}
                onChange={(e) => setSelectedAccent(e.target.value as ArabicAccentId)}
                aria-label={isAr ? "اللهجة الصوتية" : "Voice accent"}
                className="max-w-[106px] truncate px-1.5 py-1 text-[10px] font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md"
              >
                {ACCENT_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {isAr ? ACCENT_PROFILES[id].shortAr : ACCENT_PROFILES[id].shortEn}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setUiLang((l) => (l === "ar" ? "en" : "ar"))}
                className="px-2 py-1 text-[10px] font-semibold rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100"
              >
                {isAr ? "EN" : "عربي"}
              </button>
              <button
                type="button"
                onClick={() => {
                  stopSpeech();
                  setOpen(false);
                }}
                aria-label={isAr ? "إغلاق" : "Close"}
                className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const isLatest = msg.id === messages[messages.length - 1]?.id;
              return (
                <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                  <div
                    className={`max-w-[90%] rounded-xl px-3.5 py-2.5 ${
                      isUser
                        ? "bg-emerald-700 text-white"
                        : "bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80"
                    }`}
                  >
                    {!isUser && (
                      <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-200/70 dark:border-slate-700/70 text-[10px] text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          Trading-YE AI
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleSpeak(msg)}
                          disabled={loadingTtsId === msg.id || voiceUnavailable}
                          className="inline-flex items-center gap-1 hover:text-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {loadingTtsId === msg.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : voiceUnavailable ? (
                            <VolumeX className="w-3 h-3" />
                          ) : speakingId === msg.id ? (
                            <Square className="w-2.5 h-2.5 fill-current" />
                          ) : (
                            <Volume2 className="w-3 h-3" />
                          )}
                          <span>
                            {voiceUnavailable
                              ? isAr
                                ? "الصوت غير متاح"
                                : "Voice unavailable"
                              : speakingId === msg.id
                              ? isAr
                                ? "إيقاف"
                                : "Stop"
                              : isAr
                              ? "استماع"
                              : "Listen"}
                          </span>
                        </button>
                      </div>
                    )}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {msg.attachments.map((a, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/15 text-[10px]"
                          >
                            <FileText className="w-3 h-3" />
                            <span className="truncate max-w-[120px]">{a.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    <div dir="auto" style={{ unicodeBidi: "plaintext" }}>
                      {renderFormatted(msg.text)}
                    </div>
                  </div>
                  {!isUser && !isSending && isLatest && msg.followUpChips && msg.followUpChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[92%]">
                      {msg.followUpChips.slice(0, 3).map((ch, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            void handleSend(isAr ? ch.promptAr : ch.promptEn, ch.accentSwitch)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition-colors"
                        >
                          <Sparkles className="w-2.5 h-2.5 opacity-75" />
                          <span>{isAr ? ch.labelAr : ch.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {isSending && (
              <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
                <Sparkles className="w-3 h-3 text-emerald-600 animate-pulse" />
                <span className="inline-flex gap-1" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "0ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "150ms" }} />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "300ms" }} />
                </span>
                <span>{isAr ? "يفكّر ويكتب الرد..." : "Thinking..."}</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Neutral Inline Notice */}
          {notice && (
            <div className="mx-3 mb-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-300 flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)}>
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Attachments Tray */}
          {attachments.length > 0 && (
            <div className="px-3 py-1.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-1.5 bg-slate-50 dark:bg-slate-900">
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px]"
                >
                  <FileText className="w-3 h-3 text-emerald-600" />
                  <span className="truncate max-w-[110px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((p) => p.filter((x) => x.id !== att.id))}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Composer + Disclaimer */}
          <div className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="hidden"
              onChange={(e) => {
                handleAttach(e.target.files);
                e.target.value = "";
              }}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-end gap-1.5"
            >
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={isAr ? "إرفاق صورة أو PDF (حتى 5 ميجا)" : "Attach image or PDF (max 5MB)"}
                className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-300 shrink-0"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <textarea
                rows={1}
                dir="auto"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={isAr ? "اسأل عن الجملة، المستودعات، الفواتير..." : "Ask about wholesale, stock, invoices..."}
                className="flex-1 resize-none px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-600/40"
              />
              <button
                type="submit"
                disabled={isSending || (!input.trim() && attachments.length === 0)}
                className="p-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
            <p className="text-[10px] text-slate-400 dark:text-slate-500 text-center leading-tight">
              {isAr
                ? "إرشاد تشغيلي فقط — لا يُعد استشارة مالية أو ضريبية أو قانونية معتمدة."
                : "Operational guidance only — not licensed financial, tax, or legal advice."}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
