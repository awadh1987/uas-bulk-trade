"use client";

import React, { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  Edit3,
  FileText,
  GraduationCap,
  Headphones,
  Loader2,
  MessageSquare,
  Palette,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type {
  ArabicAccentId,
  TradingSubagentId,
  UnifiedActionChip,
  UnifiedContextEnvelope,
  UnifiedExecutionTrace,
  UnifiedFollowUpChip,
} from "@/lib/ai/unifiedTypes";
import { ThemeGlassCustomizer, useUiAppearance } from "@/components/ThemeGlassCustomizer";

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

interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface ConfirmationGateData {
  required: boolean;
  intent: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  summaryEn: string;
  targetRoute: string;
  safetyTier: string;
  fields: Array<{ labelAr: string; labelEn: string; value: string }>;
  originalCommand?: string;
  status?: "pending" | "confirmed" | "cancelled";
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: Array<{ name: string; mimeType: string; dataUrl: string }>;
  subagent?: TradingSubagentId;
  subagentLabelAr?: string;
  subagentLabelEn?: string;
  followUpChips?: UnifiedFollowUpChip[];
  actionChips?: UnifiedActionChip[];
  executionTrace?: UnifiedExecutionTrace;
  confirmationGate?: ConfirmationGateData;
  voiceAudioDataUrl?: string;
  voiceAudioAccent?: ArabicAccentId;
}

declare global {
  interface Window {
    __UAS_COPILOT_MOUNTED__?: boolean;
  }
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

const STARTER_CHIPS: UnifiedFollowUpChip[] = [
  {
    labelEn: "Teacher AI walkthrough",
    labelAr: "جولة المعلم الذكي خطوة بخطوة",
    promptEn: "Walk me step by step through starting on Trading-YE and managing my workspace.",
    promptAr: "علّمني خطوة بخطوة كيف أبدأ العمل على منصة Trading-YE وأدير مساحة العمل.",
    subagent: "teacher_ai",
  },
  {
    labelEn: "Multi-unit wholesale stock",
    labelAr: "مخزون الجملة والوحدات المتعددة",
    promptEn: "How does Trading-YE handle bulk wholesale and partial-goods inventory?",
    promptAr: "كيف تدير Trading-YE مخزون الجملة والبضائع المجزأة عبر المستودعات؟",
  },
  {
    labelEn: "Ask in Yemeni Arabic",
    labelAr: "تحدث باللهجة الصنعانية",
    promptEn: "كلّمني باللهجة اليمنية الصنعانية واشرح لي أبرز مزايا منصة Trading-YE.",
    promptAr: "كلّمني باللهجة اليمنية الصنعانية واشرح لي أبرز مزايا منصة Trading-YE.",
    accentSwitch: "ye-sanaani",
  },
];

const isSpeechSupported = () =>
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";

const readStoredAccent = (): ArabicAccentId => {
  if (typeof window === "undefined") return "ye-sanaani";
  try {
    const raw = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if (raw && raw in ACCENT_PROFILES) return raw as ArabicAccentId;
  } catch {
    // ignore
  }
  return "ye-sanaani";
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
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [primaryCopilotActive, setPrimaryCopilotActive] = useState(false);
  const [open, setOpen] = useState(false);
  const [showThemePanel, setShowThemePanel] = useState(false);
  const { prefs: uiAppearance } = useUiAppearance();
  const [teacherMode, setTeacherMode] = useState(false);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [contextEnvelope, setContextEnvelope] = useState<UnifiedContextEnvelope | null>(null);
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
      text: "أهلاً بك في **المساعد الذكي والمعلم التفاعلي لمنصة Trading-YE** لتجارة الجملة والمستودعات والفوترة متعددة العملات. كيف نبدأ معاً اليوم؟",
      subagent: "teacher_ai",
      subagentLabelAr: "المعلم الذكي",
      subagentLabelEn: "Teacher AI",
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

  // Deduplication guarantee: whenever UasAiCopilot is mounted on an ERP screen,
  // yield completely so ONLY ONE unified AI widget ever renders on screen.
  useEffect(() => {
    const syncPresence = () => {
      const mounted =
        Boolean(window.__UAS_COPILOT_MOUNTED__) ||
        document.documentElement.dataset.uasPrimaryCopilot === "1" ||
        Boolean(document.querySelector('[data-uas-primary-copilot="1"]'));
      setPrimaryCopilotActive(mounted);
      if (mounted) setOpen(false);
    };
    syncPresence();
    const onPresence = () => syncPresence();
    window.addEventListener("uas:copilot-presence", onPresence);
    const observer = new MutationObserver(syncPresence);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-uas-primary-copilot"],
      childList: true,
      subtree: true,
    });
    return () => {
      window.removeEventListener("uas:copilot-presence", onPresence);
      observer.disconnect();
    };
  }, [pathname]);

  // Fetch authoritative server-verified Context Envelope & re-ground chips on route/lang change
  useEffect(() => {
    if (primaryCopilotActive) return;
    let cancelled = false;
    const controller = new AbortController();
    async function syncContextEnvelope() {
      try {
        const params = new URLSearchParams({
          route: pathname,
          lang: uiLang,
          accent: selectedAccent,
        });
        const res = await fetch(`/api/ai/context?${params.toString()}`, {
          cache: "no-store",
          credentials: "include",
          signal: controller.signal,
        });
        if (cancelled || !res.ok) return;
        const data = (await res.json()) as {
          contextEnvelope?: UnifiedContextEnvelope;
          followUpChips?: UnifiedFollowUpChip[];
          actionChips?: UnifiedActionChip[];
        };
        if (cancelled || !data.contextEnvelope) return;
        setContextEnvelope(data.contextEnvelope);
        if (Array.isArray(data.followUpChips) && data.followUpChips.length > 0) {
          setMessages((prev) => {
            if (prev.length === 0) return prev;
            const last = prev[prev.length - 1];
            if (last.role !== "assistant") return prev;
            return [
              ...prev.slice(0, -1),
              {
                ...last,
                followUpChips: data.followUpChips!.slice(0, 3),
                actionChips: data.actionChips?.slice(0, 3) ?? last.actionChips,
              },
            ];
          });
        }
      } catch {
        // keep fallback envelope (or aborted on unmount/re-run)
      }
    }
    void syncContextEnvelope();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [pathname, uiLang, selectedAccent, primaryCopilotActive]);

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

  if (primaryCopilotActive) return null;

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

  const handleActionChip = (chip: UnifiedActionChip) => {
    if (chip.kind === "open_screen" && chip.targetRoute) {
      router.push(chip.targetRoute);
      setNotice(
        isAr
          ? `تم الانتقال إلى: ${chip.labelAr}`
          : `Navigated to: ${chip.labelEn}`
      );
      return;
    }
    const prompt = isAr ? chip.promptAr || chip.labelAr : chip.promptEn || chip.labelEn;
    void handleSend(prompt, undefined, chip.kind === "next_step" ? "teacher_ai" : undefined);
  };

  const handleSend = async (
    overrideText?: string,
    accentOverride?: ArabicAccentId,
    subagentOverride?: TradingSubagentId
  ) => {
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
        credentials: "include",
        body: JSON.stringify({
          message: query,
          uiLang,
          voiceAccent: effectiveAccent,
          activeRoute: pathname,
          teacherMode: teacherMode || subagentOverride === "teacher_ai",
          subagent: subagentOverride,
          ...(profile.isYemeni ? { accentLocale: profile.locale, slangHint: profile.slangHint } : {}),
          history: historyPayload,
          attachments: pendingAtts.map((a) => ({ name: a.name, mimeType: a.mimeType, dataUrl: a.dataUrl })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        subagent?: TradingSubagentId;
        subagentLabelAr?: string;
        subagentLabelEn?: string;
        followUpChips?: UnifiedFollowUpChip[];
        actionChips?: UnifiedActionChip[];
        executionTrace?: UnifiedExecutionTrace;
        contextEnvelope?: UnifiedContextEnvelope;
        confirmationGate?: ConfirmationGateData;
      };
      if (data.contextEnvelope) {
        setContextEnvelope(data.contextEnvelope);
      }
      const gateObj: ConfirmationGateData | undefined = data.confirmationGate?.required
        ? { ...data.confirmationGate, originalCommand: query, status: "pending" }
        : undefined;
      const assistantMsg: ChatMessage = {
        id: nextClientId("a"),
        role: "assistant",
        text:
          data.reply ||
          (isAr
            ? "عذراً، لم أتمكن من صياغة الرد الآن. حاول مجدداً."
            : "Sorry, I couldn't generate a reply right now. Please try again."),
        subagent: data.subagent,
        subagentLabelAr: data.subagentLabelAr,
        subagentLabelEn: data.subagentLabelEn,
        followUpChips:
          Array.isArray(data.followUpChips) && data.followUpChips.length > 0
            ? data.followUpChips.slice(0, 3)
            : STARTER_CHIPS,
        actionChips: Array.isArray(data.actionChips) ? data.actionChips.slice(0, 3) : undefined,
        executionTrace: data.executionTrace,
        confirmationGate: gateObj,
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

  const liveBadgeText = contextEnvelope
    ? isAr
      ? contextEnvelope.badgeAr
      : contextEnvelope.badgeEn
    : isAr
    ? "زائر · Trading-YE · الرئيسية"
    : "Visitor · Trading-YE · Home";

  if (!open && !uiAppearance.showFloatingAiLauncher) {
    return null;
  }

  return (
    <div
      data-testid="trading-unified-ai-widget"
      className="print:hidden fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] start-4 sm:start-5 z-[60]"
      dir={isAr ? "rtl" : "ltr"}
    >
      {!open ? (
        <button
          type="button"
          data-testid="trading-unified-ai-launcher"
          onClick={() => setOpen(true)}
          aria-label={isAr ? "فتح المساعد الذكي والمعلم لـ Trading-YE" : "Open Trading-YE Unified AI & Teacher"}
          className="group glass-ai-launcher flex items-center gap-2.5 rounded-2xl px-3 py-2.5 sm:px-4 sm:py-3 hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 cursor-pointer text-white"
        >
          <span className="relative flex h-9 w-9 items-center justify-center rounded-xl glass-ai-tile text-white shadow-md ring-1 ring-white/25 shrink-0">
            <Sparkles className="w-4 h-4" />
            <span className="absolute -top-1 -end-1 flex h-3 w-3">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white/75 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-white border border-slate-900/50" />
            </span>
          </span>
          <div className="hidden sm:flex flex-col items-start text-start leading-tight">
            <span className="text-xs font-extrabold tracking-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]">
              {isAr ? "المساعد الذكي والصوتي" : "AI & Voice Concierge"}
            </span>
            <span className="text-[11px] text-white/85 drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
              {isAr ? "المعلم الذكي · دعم 24/7" : "Teacher AI · 24/7 Care"}
            </span>
          </div>
          <Headphones className="w-4 h-4 text-white/80 hidden sm:block group-hover:text-white group-hover:opacity-100 transition-all" />
        </button>
      ) : (
        <div
          data-testid="trading-unified-ai-drawer"
          className="w-[min(92vw,410px)] h-[min(80vh,610px)] rounded-2xl glass-drawer flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
        >
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-slate-200/70 dark:border-slate-700/70 bg-white/60 dark:bg-slate-900/60 backdrop-blur-md space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 accent-text shrink-0" />
                  <h2 className="text-xs font-bold truncate">
                    {isAr ? "المساعد الذكي · Trading-YE" : "Trading-YE Unified AI"}
                  </h2>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="trading-ai-theme-btn"
                  onClick={() => setShowThemePanel((v) => !v)}
                  aria-label={isAr ? "ألوان الواجهة والزجاج" : "Theme & glass settings"}
                  title={isAr ? "ألوان الواجهة والزجاج الشفاف" : "Palette & Glass Theme"}
                  className={`p-1 rounded-md border transition-colors ${
                    showThemePanel
                      ? "accent-bg border-transparent"
                      : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
                  }`}
                >
                  <Palette className="w-3.5 h-3.5" />
                </button>
                <select id="fld-tradingaiconciergewidget-1" name="fld_tradingaiconciergewidget_2"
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

            {/* Live Context Badge + Teacher AI Pill */}
            <div className="flex items-center justify-between gap-2">
              <span
                data-testid="trading-ai-context-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold text-emerald-800 dark:text-emerald-200 truncate"
                title={liveBadgeText}
              >
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span className="truncate">{liveBadgeText}</span>
              </span>
              <button
                type="button"
                data-testid="trading-ai-teacher-toggle"
                onClick={() => {
                  const next = !teacherMode;
                  setTeacherMode(next);
                  if (next) {
                    void handleSend(
                      isAr
                        ? "علّمني خطوة بخطوة كيف أستخدم هذه الشاشة في Trading-YE."
                        : "Teach me step by step how to use this screen in Trading-YE.",
                      undefined,
                      "teacher_ai"
                    );
                  }
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 transition-colors ${
                  teacherMode
                    ? "bg-amber-500 text-slate-950 border-amber-500"
                    : "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700 hover:bg-amber-100"
                }`}
              >
                <GraduationCap className="w-3 h-3" />
                <span>{isAr ? "المعلم الذكي" : "Teacher AI"}</span>
              </button>
            </div>
            {showThemePanel && (
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                <ThemeGlassCustomizer lang={isAr ? "ar" : "en"} compact showLauncherToggle={false} />
              </div>
            )}
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const isLatest = msg.id === messages[messages.length - 1]?.id;
              return (
                <div key={msg.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
                  <div
                    className={`max-w-[92%] rounded-xl px-3.5 py-2.5 ${
                      isUser
                        ? "bg-emerald-700 text-white"
                        : "bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700/80"
                    }`}
                  >
                    {!isUser && (
                      <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-slate-200/70 dark:border-slate-700/70 text-[10px] text-slate-500 dark:text-slate-400">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                          {msg.subagent === "teacher_ai" && <GraduationCap className="w-3 h-3 text-amber-600" />}
                          <span>
                            {isAr
                              ? msg.subagentLabelAr || "المساعد الذكي"
                              : msg.subagentLabelEn || "Trading-YE AI"}
                          </span>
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

                    {/* Interactive Confirmation Gate (Confirm / Edit / Cancel) */}
                    {!isUser && msg.confirmationGate?.required && (
                      <div
                        data-testid="trading-confirmation-gate-card"
                        className="mt-2.5 p-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/70 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-900 dark:text-amber-200">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            <span>
                              {isAr ? msg.confirmationGate.titleAr : msg.confirmationGate.titleEn}
                            </span>
                          </span>
                          {msg.confirmationGate.status === "confirmed" && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-[9.5px] font-bold">
                              <CheckCircle2 className="w-3 h-3" />
                              {isAr ? "تم التأكيد" : "Confirmed"}
                            </span>
                          )}
                          {msg.confirmationGate.status === "cancelled" && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[9.5px] font-bold">
                              {isAr ? "ملغى" : "Cancelled"}
                            </span>
                          )}
                        </div>
                        <p className="text-[10.5px] text-amber-900/90 dark:text-amber-100/90 leading-relaxed">
                          {isAr ? msg.confirmationGate.summaryAr : msg.confirmationGate.summaryEn}
                        </p>
                        {msg.confirmationGate.fields?.length > 0 && (
                          <div className="grid grid-cols-1 gap-1 text-[10px] bg-white/75 dark:bg-slate-900/70 rounded-lg p-1.5 border border-amber-200/70 dark:border-amber-800/50">
                            {msg.confirmationGate.fields.map((f, idx) => (
                              <div key={idx} className="flex items-center justify-between gap-2">
                                <span className="text-slate-500 dark:text-slate-400">
                                  {isAr ? f.labelAr : f.labelEn}:
                                </span>
                                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                                  {f.value}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {(!msg.confirmationGate.status || msg.confirmationGate.status === "pending") && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                const target = msg.confirmationGate?.targetRoute;
                                setMessages((prev) =>
                                  prev.map((m) =>
                                    m.id === msg.id && m.confirmationGate
                                      ? { ...m, confirmationGate: { ...m.confirmationGate, status: "confirmed" } }
                                      : m
                                  )
                                );
                                setNotice(
                                  isAr
                                    ? "تم تأكيد الإجراء — جاري فتح الشاشة المعنية للمراجعة النهائية."
                                    : "Action confirmed — opening the target screen for final review."
                                );
                                if (target && target.startsWith("/")) {
                                  router.push(target);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>{isAr ? "تأكيد ومتابعة" : "Confirm"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const orig = msg.confirmationGate?.originalCommand || "";
                                setMessages((prev) =>
                                  prev.map((m) =>
                                    m.id === msg.id && m.confirmationGate
                                      ? { ...m, confirmationGate: { ...m.confirmationGate, status: "cancelled" } }
                                      : m
                                  )
                                );
                                if (orig) setInput(orig);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-[10px] font-bold"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>{isAr ? "تعديل" : "Edit"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMessages((prev) =>
                                  prev.map((m) =>
                                    m.id === msg.id && m.confirmationGate
                                      ? { ...m, confirmationGate: { ...m.confirmationGate, status: "cancelled" } }
                                      : m
                                  )
                                );
                                setNotice(isAr ? "تم إلغاء الإجراء دون أي تغيير." : "Action cancelled with no changes.");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-100 text-[10px] font-bold"
                            >
                              <X className="w-3 h-3" />
                              <span>{isAr ? "إلغاء" : "Cancel"}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Collapsible Reasoning / Execution Trace */}
                    {!isUser && msg.executionTrace && (
                      <div className="mt-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTraces((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                          }
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          {expandedTraces[msg.id] ? (
                            <ChevronUp className="w-3 h-3" />
                          ) : (
                            <ChevronDown className="w-3 h-3" />
                          )}
                          <Cpu className="w-3 h-3" />
                          <span>{isAr ? "تتبع الاستدلال والتنفيذ" : "Reasoning / Execution Trace"}</span>
                        </button>
                        {expandedTraces[msg.id] && (
                          <div className="mt-1.5 p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-[10px] font-mono space-y-0.5 text-slate-600 dark:text-slate-300">
                            <div>Intent: {msg.executionTrace.intent}</div>
                            <div>Subagent: {isAr ? msg.executionTrace.subagentLabelAr : msg.executionTrace.subagentLabelEn}</div>
                            <div>Target: {msg.executionTrace.targetRouteOrModal}</div>
                            <div>Safety: {msg.executionTrace.safetyTier}</div>
                            <div>Identity: {msg.executionTrace.identityScope}</div>
                            <div>Workspace: {msg.executionTrace.workspaceScope}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Clickable Action Chips */}
                  {!isUser && !isSending && isLatest && msg.actionChips && msg.actionChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.actionChips.slice(0, 3).map((ac) => (
                        <button
                          key={ac.id}
                          type="button"
                          onClick={() => handleActionChip(ac)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-slate-900 dark:bg-emerald-600 text-white hover:bg-emerald-800 transition-colors"
                        >
                          <Compass className="w-3 h-3" />
                          <span>{isAr ? ac.labelAr : ac.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Dynamic Follow-Up Chips */}
                  {!isUser && !isSending && isLatest && msg.followUpChips && msg.followUpChips.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[94%]">
                      {msg.followUpChips.slice(0, 3).map((ch, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            void handleSend(
                              isAr ? ch.promptAr : ch.promptEn,
                              ch.accentSwitch,
                              ch.subagent
                            )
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
            <input id="fld-tradingaiconciergewidget-3" name="fld_tradingaiconciergewidget_4" aria-label="رفع ملف / Upload file"
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                handleAttach(e.target.files);
                e.target.value = "";
              }}
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={isAr ? "إرفاق ملف" : "Attach file"}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <input id="fld-tradingaiconciergewidget-5" name="fld_tradingaiconciergewidget_6" aria-label="حقل إدخال / Input"
                type="text"
                dir="auto"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  isAr
                    ? "اسأل المساعد الذكي أو المعلم التفاعلي..."
                    : "Ask Trading-YE AI or Teacher..."
                }
                className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <button
                type="button"
                disabled={isSending || (!input.trim() && attachments.length === 0)}
                onClick={() => void handleSend()}
                aria-label={isAr ? "إرسال" : "Send"}
                className="p-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[9.5px] text-center text-slate-400">
              {isAr
                ? "إرشاد تشغيلي وتعليمي · الترحيل المالي محمي ببوابة تأكيد القيود"
                : "Operational & Teacher guidance · Financial commits require confirmation gate"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
