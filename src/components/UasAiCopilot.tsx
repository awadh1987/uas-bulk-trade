"use client";

import { useId, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Ban,
  Bell,
  Bot,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Cpu,
  CreditCard,
  Edit3,
  ExternalLink,
  FileText,
  GraduationCap,
  Headphones,
  HelpCircle,
  Image as ImageIcon,
  KeyRound,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MicOff,
  MoreVertical,
  Package,
  Palette,
  Paperclip,
  Phone,
  Pin,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  isDialectLearningConfigEntry,
  isDialectTermMemoryEntry,
  loadLocalCopilotMemories,
  normalizeMemoryTenantSlug,
  saveLocalCopilotMemories,
  type CopilotMemoryCategory,
  type CopilotMemoryEntry,
  type MemoryMutationEvent,
} from "@/lib/ai/copilotMemoryTypes";
import { ThemeGlassCustomizer, useUiAppearance } from "@/components/ThemeGlassCustomizer";
import {
  generateExecutiveBriefing,
  loadCachedExecutiveBriefing,
  saveCachedExecutiveBriefing,
  type ExecutiveBriefingReport,
} from "@/lib/ai/executiveBriefingEngine";
import {
  compressImageFileForVision,
  type CompressedVisionImage,
} from "@/lib/ai/clientImageCompression";
import {
  filterVisionArchiveAttachments,
  loadLocalVisionArchive,
  MAX_VISION_IMAGE_BYTES,
  saveLocalVisionArchive,
  type VisionDocumentType,
  type VisionExtractionMetadata,
  type VisionSourceAttachment,
} from "@/lib/ai/copilotVisionTypes";
import {
  UAS_SUPPORT_CHAPTERS,
  type SupportChapter,
  type SupportManualSection,
} from "@/lib/uasSupportKnowledge";
import {
  diagnoseLiveSystemState,
  searchSupportKnowledge,
  type SupportSystemDiagnostics,
} from "@/lib/localSupportEngine";
import {
  runUasAiAgent,
  type AgentReasoningStep,
  type ReasoningTier,
} from "@/lib/ai/offlineAgentEngine";
import type {
  CitationLink,
  ClarificationPromptData,
  ConfirmationPreviewCard,
  EscalationCardData,
  UasAgentToolResult,
  UasWorkspaceContext,
} from "@/lib/ai/uasAgentTools";
import {
  type CopilotChatMessage,
  type CopilotThread,
  archiveThread,
  buildCopilotConversationPrintSpec,
  createThread,
  deleteThreadPermanently,
  deriveSnippet,
  filterThreads,
  loadAllThreads,
  restoreThread,
  saveActiveThreadMessages,
} from "@/lib/ai/conversationArchiveEngine";
import {
  ACCENT_ORDER,
  ACCENT_STORAGE_KEY,
  ACCENT_UI_PROFILES,
  SCREEN_LABEL_MAP,
  normalizeAccentId,
  type ArabicAccentId,
  type TradingSubagentId,
  type UnifiedActionChip,
  type UnifiedContextEnvelope,
  type UnifiedExecutionTrace,
  type UnifiedFollowUpChip,
} from "@/lib/ai/unifiedTypes";
import {
  buildCopilotGreetingFallback,
  sanitizeCopilotVisibleReply,
  splitTextForSequentialSpeech,
  type CopilotDialectMode,
} from "@/lib/ai/yemeniLocalization";
import { sanitizeSpeechText } from "@/lib/speechSanitizer";
import { printUasDocument } from "@/lib/print/uasDocumentPrinter";
import {
  executeMutation,
  getStoredSessionToken,
  getStoredTenantId,
  getStoredTenantSlug,
  isAndroidLocalIsolatedMode,
  isNativeAndroid,
  safeFetchJson,
} from "@/lib/apiClient";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/tenantSlug";
import { resolveDefaultCloudUrl } from "@/lib/serverConnection";
import {
  checkMicrophoneDiagnostics,
  createSpeechTranscriptAccumulator,
  normalizeSpeechError,
  openNativeAppSettings,
  openUnusedAppRestrictionsSettings,
  requestMicrophoneAccess,
  type VoiceDiagnosticStatus,
} from "@/lib/voicePermissions";
import {
  extractDocumentDraft,
  validateExtractedDraft,
} from "@/lib/ai/documentExtractionEngine";
import type { LicenseStatusData } from "@/components/LicenseActivationModal";
import type {
  ExtractedDocumentDraft,
  LanguageCode,
  TabId,
  UasBootstrapState,
  UasUser,
} from "@/types/uas";

interface SpeechRecognitionEventLike {
  results?: Array<Array<{ transcript?: string }>>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous?: boolean;
  interimResults?: boolean;
  maxAlternatives?: number;
  onstart?: (() => void) | null;
  onresult?: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror?: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend?: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface AndroidNativeTts {
  speakText: (text: string, lang: string, rate: number, queue: boolean) => boolean;
  stopSpeech?: () => void;
  isSpeaking?: () => boolean;
  getTtsStatus?: (lang: string) => string;
}

interface WindowWithSpeech {
  Capacitor?: {
    Plugins?: {
      SpeechRecognition?: {
        requestPermissions?: () => Promise<unknown>;
        start: (options: {
          language: string;
          maxResults: number;
          prompt: string;
          partialResults: boolean;
          popup: boolean;
        }) => Promise<{ matches?: string[] }>;
      };
    };
  };
  SpeechRecognition?: new () => SpeechRecognitionInstance;
  webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
}

interface CopilotAgentResponse extends Partial<UasAgentToolResult> {
  tierUsed?: ReasoningTier;
  modelUsed?: string;
  taskComplexity?: "operational" | "deep_reasoning";
  reasoningTrace?: AgentReasoningStep[];
  reply?: string;
  replyAr?: string;
  replyEn?: string;
  openLicenseModal?: boolean;
  citations?: CitationLink[];
  clarificationPrompt?: ClarificationPromptData;
  escalationCard?: EscalationCardData;
  learnedEvents?: MemoryMutationEvent[];
  forgottenEntries?: CopilotMemoryEntry[];
  appliedMemoriesCount?: number;
  visionExtraction?: VisionExtractionMetadata;
  subagent?: TradingSubagentId;
  subagentLabelAr?: string;
  subagentLabelEn?: string;
  followUpChips?: UnifiedFollowUpChip[];
  actionChips?: UnifiedActionChip[];
  executionTrace?: UnifiedExecutionTrace;
  contextEnvelope?: UnifiedContextEnvelope;
}

function renderCopilotInline(text: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-bold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={i} className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/15 font-mono text-[0.88em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function renderCopilotMarkdown(text: string): React.ReactNode {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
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
          {renderCopilotInline(c)}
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
            {renderCopilotInline(it)}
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
}


export interface UasAiCopilotProps {
  lang: LanguageCode;
  currentUser: UasUser | null;
  state: UasBootstrapState;
  licenseStatus: LicenseStatusData | null;
  offlineMode: boolean;
  workspaceContext?: UasWorkspaceContext | null;
  onNavigateTab: (tab: TabId) => void;
  onOpenLicenseModal: () => void;
  onRefreshState: () => Promise<void> | void;
  onApplyState?: (nextState: UasBootstrapState, queueCount: number) => void;
  onToast: (msg: string) => void;
}

const copilotNoopSubscribe = () => () => { };

function subscribeDocumentRtl(onStoreChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => { };
  }
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["dir", "lang"] });
  return () => observer.disconnect();
}

function getClientDocumentRtlSnapshot(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.dir === "rtl" || document.documentElement.lang === "ar";
}

function getServerDocumentRtlSnapshot(): boolean {
  return true;
}

function getClientStoredTenantSlugSnapshot(): string | null {
  if (typeof window === "undefined") return null;
  if (!isNativeAndroid()) {
    const hostSub = extractSubdomainSlugFromHost(window.location.host);
    if (hostSub) return hostSub;
  }
  const storedSlug = getStoredTenantSlug();
  if (storedSlug && storedSlug !== "default") return storedSlug;
  const storedId = getStoredTenantId();
  if (storedId && storedId !== "default") return storedId;
  return storedSlug || storedId || "default";
}

function getServerNullStringSnapshot(): string | null {
  return null;
}

function getClientCopilotMinimizedSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("uas_copilot_minimized") === "true";
  } catch {
    return false;
  }
}

function getServerFalseSnapshot(): boolean {
  return false;
}

function getServerTrueSnapshot(): boolean {
  return true;
}

function getClientCopilotDialectSnapshot(): CopilotDialectMode {
  if (typeof window === "undefined") return "yemeni";
  try {
    const saved = window.localStorage.getItem("uas_copilot_dialect");
    return saved === "msa" || saved === "yemeni" ? saved : "yemeni";
  } catch {
    return "yemeni";
  }
}

function getServerCopilotDialectSnapshot(): CopilotDialectMode {
  return "yemeni";
}

export function UasAiCopilot({
  lang,
  currentUser,
  state,
  licenseStatus,
  offlineMode,
  workspaceContext,
  onNavigateTab,
  onOpenLicenseModal,
  onRefreshState,
  onApplyState,
  onToast,
}: UasAiCopilotProps) {
  const formUid = useId();
  const isHydrated = useSyncExternalStore(copilotNoopSubscribe, () => true, () => false);
  const storedTenantSlug = useSyncExternalStore(
    copilotNoopSubscribe,
    getClientStoredTenantSlugSnapshot,
    getServerNullStringSnapshot
  );
  const docRtl = useSyncExternalStore(
    subscribeDocumentRtl,
    getClientDocumentRtlSnapshot,
    getServerDocumentRtlSnapshot
  );

  const isAr = lang === "ar" || (lang !== "en" && docRtl);
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");
  const [open, setOpen] = useState(false);
  const [activePane, setActivePane] = useState<"copilot" | "threads" | "support" | "manual" | "memory" | "archive">("copilot");
  const [headerActionsOpen, setHeaderActionsOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const headerActionsRef = useRef<HTMLDivElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (headerActionsRef.current && !headerActionsRef.current.contains(target)) {
        setHeaderActionsOpen(false);
      }
      if (attachMenuRef.current && !attachMenuRef.current.contains(target)) {
        setAttachMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHeaderActionsOpen(false);
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, []);
  const [inputPrompt, setInputPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");

  // Conversation Threads & Archive State (hydrated after mount to match SSR)
  const [allThreads, setAllThreads] = useState<CopilotThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [threadSearch, setThreadSearch] = useState<string>("");
  const [threadTab, setThreadTab] = useState<"active" | "archived">("active");

  // Voice Recognition & TTS state: Arabic pinned to ar-YE with ar-SA fallback
  const [voiceLang, setVoiceLang] = useState<"ar-YE" | "ar-SA" | "en-US" | "en-GB">(
    isAr ? "ar-YE" : "en-US"
  );
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [micDiagnostics, setMicDiagnostics] = useState<VoiceDiagnosticStatus | null>(null);
  const [micSettingsPrompt, setMicSettingsPrompt] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const isStartingVoiceRef = useRef(false);
  const transcriptAccRef = useRef(createSpeechTranscriptAccumulator());
  const textInputRef = useRef<HTMLInputElement | null>(null);

  // Document & Image Extraction state
  const [pendingDocDraft, setPendingDocDraft] = useState<ExtractedDocumentDraft | null>(null);
  const [docExtractBusy, setDocExtractBusy] = useState(false);
  const [docPostBusy, setDocPostBusy] = useState(false);
  const docFileInputRef = useRef<HTMLInputElement | null>(null);
  const visionCameraInputRef = useRef<HTMLInputElement | null>(null);
  const visionImageInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingVisionImage, setPendingVisionImage] = useState<CompressedVisionImage | null>(null);
  const [visionCompressBusy, setVisionCompressBusy] = useState(false);

  // User Manual search & selected chapter state
  const [manualSearch, setManualSearch] = useState("");
  const [selectedChapterNum, setSelectedChapterNum] = useState<number>(1);

  // Collapsible / Hideable Copilot State (hydrated after mount to match SSR)
  const storedIsMinimized = useSyncExternalStore(
    copilotNoopSubscribe,
    getClientCopilotMinimizedSnapshot,
    getServerFalseSnapshot
  );
  const [isMinimizedOverride, setIsMinimizedOverride] = useState<boolean | null>(null);
  const isMinimized: boolean = isMinimizedOverride ?? storedIsMinimized;
  const setIsMinimized = useCallback((next: React.SetStateAction<boolean>) => {
    setIsMinimizedOverride((prev) => {
      const base = prev ?? getClientCopilotMinimizedSnapshot();
      return typeof next === "function" ? (next as (p: boolean) => boolean)(base) : next;
    });
  }, []);

  const handleToggleMinimize = (min?: boolean) => {
    setIsMinimized((prev) => {
      const next = typeof min === "boolean" ? min : !prev;
      if (typeof window !== "undefined") {
        window.localStorage.setItem("uas_copilot_minimized", next ? "true" : "false");
      }
      return next;
    });
  };

  useEffect(() => {
    // Register this component as the single primary unified AI Copilot on ERP routes
    // so TradingAiConciergeWidget yields completely (zero duplicate widgets).
    if (typeof window !== "undefined") {
      (window as Window & { __UAS_COPILOT_MOUNTED__?: boolean }).__UAS_COPILOT_MOUNTED__ = true;
      document.documentElement.dataset.uasPrimaryCopilot = "1";
      window.dispatchEvent(new CustomEvent("uas:copilot-presence", { detail: { mounted: true } }));
    }
    const handleToggle = () => {
      setIsMinimized(false);
      setOpen((v) => !v);
    };
    const handleOpen = () => {
      setIsMinimized(false);
      setOpen(true);
    };
    window.addEventListener("uas:toggle-copilot", handleToggle);
    window.addEventListener("uas:open-copilot", handleOpen);
    return () => {
      if (typeof window !== "undefined") {
        (window as Window & { __UAS_COPILOT_MOUNTED__?: boolean }).__UAS_COPILOT_MOUNTED__ = false;
        delete document.documentElement.dataset.uasPrimaryCopilot;
        window.dispatchEvent(new CustomEvent("uas:copilot-presence", { detail: { mounted: false } }));
      }
      window.removeEventListener("uas:toggle-copilot", handleToggle);
      window.removeEventListener("uas:open-copilot", handleOpen);
    };
  }, [setIsMinimized]);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const [isExpandedWidth, setIsExpandedWidth] = useState(false);
  const [showThemePanel, setShowThemePanel] = useState(false);
  const { prefs: uiAppearance, setPrefs: setUiAppearance } = useUiAppearance();
  const storedDialect = useSyncExternalStore(
    copilotNoopSubscribe,
    getClientCopilotDialectSnapshot,
    getServerCopilotDialectSnapshot
  );
  const [dialectOverride, setDialectOverride] = useState<CopilotDialectMode | null>(null);
  const dialect: CopilotDialectMode = dialectOverride ?? storedDialect;
  const setDialect = useCallback((next: React.SetStateAction<CopilotDialectMode>) => {
    setDialectOverride((prev) => {
      const base = prev ?? getClientCopilotDialectSnapshot();
      return typeof next === "function" ? (next as (p: CopilotDialectMode) => CopilotDialectMode)(base) : next;
    });
  }, []);
  const [selectedAccent, setSelectedAccent] = useState<ArabicAccentId>(() => {
    if (typeof window === "undefined") return "ye-sanaani";
    try {
      return normalizeAccentId(
        window.localStorage.getItem(ACCENT_STORAGE_KEY) ||
        window.localStorage.getItem("uas_copilot_dialect") ||
        "ye-sanaani"
      );
    } catch {
      return "ye-sanaani";
    }
  });
  const [teacherMode, setTeacherMode] = useState(false);
  const [contextEnvelope, setContextEnvelope] = useState<UnifiedContextEnvelope | null>(null);
  const [contextFollowUpChips, setContextFollowUpChips] = useState<UnifiedFollowUpChip[]>([]);
  const [contextActionChips, setContextActionChips] = useState<UnifiedActionChip[]>([]);

  const handleSelectAccent = useCallback(
    (nextAccent: ArabicAccentId) => {
      setSelectedAccent(nextAccent);
      const nextDialect: CopilotDialectMode = nextAccent === "msa" ? "msa" : "yemeni";
      setDialect(nextDialect);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(ACCENT_STORAGE_KEY, nextAccent);
          window.localStorage.setItem("uas_copilot_dialect", nextDialect);
        } catch {
          // ignore
        }
      }
    },
    [setDialect]
  );
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [speakingProgress, setSpeakingProgress] = useState<{ current: number; total: number } | null>(null);
  const [audioLoadingMsgId, setAudioLoadingMsgId] = useState<string | null>(null);
  const [speechNotice, setSpeechNotice] = useState<{ msgId: string; text: string } | null>(null);
  const speechNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeAudioUrlRef = useRef<string | null>(null);
  const preloadedUrlsRef = useRef<Set<string>>(new Set());
  const preloadedAudiosRef = useRef<Set<HTMLAudioElement>>(new Set());
  const speechSessionRef = useRef(0);
  const inputPromptRef = useRef(inputPrompt);
  useEffect(() => {
    inputPromptRef.current = inputPrompt;
  }, [inputPrompt]);

  const handleToggleDialect = () => {
    setDialect((prev) => {
      const next: CopilotDialectMode = prev === "yemeni" ? "msa" : "yemeni";
      if (typeof window !== "undefined") {
        window.localStorage.setItem("uas_copilot_dialect", next);
      }
      return next;
    });
  };

  const activeTenantSlug = useMemo(
    () =>
      normalizeMemoryTenantSlug(
        workspaceContext?.tenantSlug ||
        state.enterpriseProfile?.tenantSlug ||
        storedTenantSlug ||
        "default"
      ),
    [workspaceContext?.tenantSlug, state.enterpriseProfile?.tenantSlug, storedTenantSlug]
  );

  const dialectLearningStorageKey = `uas_copilot_dialect_learning_${activeTenantSlug}_${currentUser?.id || "guest"}`;
  const getClientDialectLearningSnapshot = useCallback(() => {
    if (typeof window === "undefined") return true;
    try {
      const saved = window.localStorage.getItem(dialectLearningStorageKey);
      return !(saved === "false" || saved === "0");
    } catch {
      return true;
    }
  }, [dialectLearningStorageKey]);
  const storedDialectLearningEnabled = useSyncExternalStore(
    copilotNoopSubscribe,
    getClientDialectLearningSnapshot,
    getServerTrueSnapshot
  );
  const [dialectLearningOverride, setDialectLearningOverride] = useState<{
    key: string;
    value: boolean;
  } | null>(null);
  const dialectLearningEnabled =
    dialectLearningOverride && dialectLearningOverride.key === dialectLearningStorageKey
      ? dialectLearningOverride.value
      : storedDialectLearningEnabled;
  const setDialectLearningEnabled = useCallback(
    (nextEnabled: boolean) => {
      setDialectLearningOverride({ key: dialectLearningStorageKey, value: nextEnabled });
    },
    [dialectLearningStorageKey]
  );

  const [memories, setMemories] = useState<CopilotMemoryEntry[]>([]);
  const learnedDialectCount = useMemo(
    () => memories.filter((m) => isDialectTermMemoryEntry(m)).length,
    [memories]
  );
  const [memorySearch, setMemorySearch] = useState("");
  const [newMemoryContent, setNewMemoryContent] = useState("");
  const [newMemoryCategory, setNewMemoryCategory] = useState<CopilotMemoryCategory>("domain_fact");
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [briefing, setBriefing] = useState<ExecutiveBriefingReport | null>(null);
  const [briefingExpanded, setBriefingExpanded] = useState(false);
  const [briefingBusy, setBriefingBusy] = useState(false);
  const [archiveScans, setArchiveScans] = useState<VisionSourceAttachment[]>([]);

  const tenantHydrationKey = isHydrated ? activeTenantSlug : null;
  const [prevTenantHydrationKey, setPrevTenantHydrationKey] = useState<string | null>(null);
  if (prevTenantHydrationKey !== tenantHydrationKey) {
    setPrevTenantHydrationKey(tenantHydrationKey);
    if (tenantHydrationKey) {
      setMemories(
        loadLocalCopilotMemories(tenantHydrationKey).filter((m) => !isDialectLearningConfigEntry(m))
      );
      setBriefing(loadCachedExecutiveBriefing(tenantHydrationKey));
      setArchiveScans(loadLocalVisionArchive(tenantHydrationKey));
    }
  }
  const [archiveDocType, setArchiveDocType] = useState<"all" | VisionDocumentType>("all");
  const [archiveDateFrom, setArchiveDateFrom] = useState("");
  const [archiveDateTo, setArchiveDateTo] = useState("");
  const [archiveLinkedCode, setArchiveLinkedCode] = useState("");
  const [archiveSearch, setArchiveSearch] = useState("");
  const [archiveBusy, setArchiveBusy] = useState(false);

  const liveFallbackBriefing = useMemo(
    () =>
      generateExecutiveBriefing({
        tenantSlug: activeTenantSlug,
        lang: isAr ? "ar" : "en",
        dialect,
        user: currentUser ?? "EXTERNAL_AUDITOR",
        userId: currentUser?.id,
        state,
        memories,
        offlineQueueCount: workspaceContext?.offlineQueueCount ?? 0,
        pendingConflictsCount: workspaceContext?.pendingConflictsCount ?? 0,
        sector: "COMMERCIAL",
      }),
    [
      activeTenantSlug,
      isAr,
      dialect,
      currentUser,
      state,
      memories,
      workspaceContext?.offlineQueueCount,
      workspaceContext?.pendingConflictsCount,
    ]
  );

  const activeBriefing = briefing ?? liveFallbackBriefing;
  const totalBriefingAlertsCount =
    activeBriefing.counts.lowStockCount + activeBriefing.counts.overdueReceivablesCount;

  const mergedWorkspaceContext: UasWorkspaceContext = useMemo(
    () => ({
      ...(workspaceContext ?? {}),
      tenantSlug: activeTenantSlug,
      isOffline:
        workspaceContext?.isOffline ??
        (offlineMode ||
          (isHydrated &&
            (isAndroidLocalIsolatedMode() ||
              (typeof navigator !== "undefined" && !navigator.onLine)))),
      currency: workspaceContext?.currency || state.settings.defaultCurrency,
      dialect: isAr ? dialect : undefined,
      activeTradingSector: "COMMERCIAL",
    }),
    [workspaceContext, activeTenantSlug, offlineMode, isHydrated, state.settings.defaultCurrency, isAr, dialect]
  );

  const clientDiagnostics: Partial<SupportSystemDiagnostics> = useMemo(
    () => ({
      license_status: licenseStatus?.license_status ?? "UNLICENSED",
      is_valid: Boolean(licenseStatus?.is_valid),
      company_name:
        licenseStatus?.company_name ??
        licenseStatus?.customer_name ??
        state.enterpriseProfile?.legalNameAr ??
        null,
      enterprise_name_ar: state.enterpriseProfile?.legalNameAr ?? null,
      enterprise_name_en: state.enterpriseProfile?.legalNameEn ?? null,
      company_locked: Boolean(licenseStatus?.company_locked),
      company_matches: licenseStatus?.company_matches ?? null,
      seat_managed: Boolean(licenseStatus?.seat_managed),
      used_users: licenseStatus?.seats?.used_users ?? 0,
      max_users: licenseStatus?.seats?.max_users ?? licenseStatus?.max_users ?? 7,
      per_user_devices: licenseStatus?.per_user_devices ?? { windows: 1, android: 1 },
      windows_bound: licenseStatus?.seats?.windows_bound ?? 0,
      android_bound: licenseStatus?.seats?.android_bound ?? 0,
      active_mode: licenseStatus?.active_mode ?? "local",
      lan_url: licenseStatus?.lan_url ?? "http://127.0.0.1:3000",
      cloud_url: licenseStatus?.cloud_url ?? resolveDefaultCloudUrl(),
      remaining_days: licenseStatus?.remaining_days ?? 0,
      request_code: licenseStatus?.request_code ?? null,
      license_id: licenseStatus?.license_id ?? null,
      error: licenseStatus?.error ?? null,
      offline_queue_count: mergedWorkspaceContext.offlineQueueCount ?? 0,
      pending_conflicts_count: mergedWorkspaceContext.pendingConflictsCount ?? 0,
      is_offline: Boolean(mergedWorkspaceContext.isOffline),
      tenant_slug: mergedWorkspaceContext.tenantSlug ?? null,
      active_tab: mergedWorkspaceContext.activeTab ?? null,
    }),
    [licenseStatus, state.enterpriseProfile, mergedWorkspaceContext]
  );

  const liveDiagnosticReport = useMemo(
    () => diagnoseLiveSystemState(clientDiagnostics),
    [clientDiagnostics]
  );

  // Fetch authoritative server-verified Context Envelope & re-ground chips whenever
  // the active tab, workspace slug, language, or Yemeni accent changes.
  useEffect(() => {
    let cancelled = false;
    const activeScreen = String(mergedWorkspaceContext.activeTab || "dashboard");
    const params = new URLSearchParams({
      route: `/${activeScreen}`,
      screen: activeScreen,
      lang: isAr ? "ar" : "en",
      accent: selectedAccent,
      currency: String(mergedWorkspaceContext.currency || "YER"),
    });
    fetch(`/api/ai/context?${params.toString()}`, {
      cache: "no-store",
      credentials: "include",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            contextEnvelope?: UnifiedContextEnvelope;
            followUpChips?: UnifiedFollowUpChip[];
            actionChips?: UnifiedActionChip[];
          } | null
        ) => {
          if (cancelled || !data) return;
          if (data.contextEnvelope) setContextEnvelope(data.contextEnvelope);
          if (Array.isArray(data.followUpChips)) {
            setContextFollowUpChips(data.followUpChips.slice(0, 3));
          }
          if (Array.isArray(data.actionChips)) {
            setContextActionChips(data.actionChips.slice(0, 3));
          }
        }
      )
      .catch(() => {
        // Offline / local fallback handled by badge fallback below
      });
    return () => {
      cancelled = true;
    };
  }, [mergedWorkspaceContext.activeTab, mergedWorkspaceContext.currency, activeTenantSlug, isAr, selectedAccent]);

  const historyStorageKey = `uas_copilot_history_${currentUser?.id || "guest"}`;

  const welcomeMessage: CopilotChatMessage = useMemo(
    () => {
      const profile = state.enterpriseProfile;
      const whiteLabelBrandAr = profile?.whiteLabelEnabled
        ? profile.brandDisplayNameAr || profile.legalNameAr
        : null;
      const whiteLabelBrandEn = profile?.whiteLabelEnabled
        ? profile.brandDisplayNameEn || profile.legalNameEn
        : null;
      const greet = buildCopilotGreetingFallback({
        lang: isAr ? "ar" : "en",
        dialect,
        activeTab: mergedWorkspaceContext.activeTab,
        projectName:
          mergedWorkspaceContext.selectedProjectId
            ? ([] as Array<{ id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; budgetTotal?: number; estimatedValue?: number; harvests: string[]; subProjects?: Array<{ id: string; code?: string; nameAr: string; budget?: number }> }>).find((p) => p.id === mergedWorkspaceContext.selectedProjectId)?.name
            : null,
        sector: "COMMERCIAL",
        brandNameAr: whiteLabelBrandAr,
        brandNameEn: whiteLabelBrandEn,
      });
      return {
        id: "welcome-1",
        role: "assistant",
        text: isAr ? greet.ar : greet.en,
        timestamp: "—",
      };
    },
    [
      isAr,
      dialect,
      mergedWorkspaceContext.activeTab,
      mergedWorkspaceContext.selectedProjectId,
      ([] as Array<{ id: string; code?: string; name: string; nameAr?: string; nameEn?: string; type?: string; budgetTotal?: number; estimatedValue?: number; harvests: string[]; subProjects?: Array<{ id: string; code?: string; nameAr: string; budget?: number }> }>),
      state.enterpriseProfile,
    ]
  );

  const [messages, setMessages] = useState<CopilotChatMessage[]>([welcomeMessage]);

  // Adjust history on hydration or when user/tenant account changes (derived during render, eliminates cascading render in useEffect)
  const hydrationHistoryKey = isHydrated ? `${historyStorageKey}::${currentUser?.id || ""}` : null;
  const [prevHistoryKey, setPrevHistoryKey] = useState<string | null>(null);
  if (prevHistoryKey !== hydrationHistoryKey) {
    setPrevHistoryKey(hydrationHistoryKey);
    if (hydrationHistoryKey && typeof window !== "undefined") {
      let loaded: CopilotChatMessage[] | null = null;
      try {
        const saved = window.localStorage.getItem(historyStorageKey);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) loaded = parsed;
        }
      } catch {
        // storage fallback
      }
      setMessages(loaded || [welcomeMessage]);

      // Adjust threads when user account changes
      const loadedThreads = loadAllThreads(currentUser?.id);
      setAllThreads(loadedThreads);
      const activeOnes = loadedThreads.filter((t) => !t.isArchived);
      setActiveThreadId(activeOnes.length > 0 ? activeOnes[0].id : null);
    }
  }

  // Adjust voice language when isAr changes during render (eliminates cascading render in useEffect)
  const [prevIsAr, setPrevIsAr] = useState(isAr);
  if (prevIsAr !== isAr) {
    setPrevIsAr(isAr);
    setVoiceLang(isAr ? "ar-YE" : "en-US");
  }

  // Always show welcome message in active language when starting a thread
  const displayedMessages = useMemo(() => {
    if (messages.length === 1 && messages[0].id === "welcome-1") {
      return [welcomeMessage];
    }
    return messages;
  }, [messages, welcomeMessage]);

  // Sync messages to external storage (localStorage and thread storage)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const realMessages = messages.filter((m) => m.id !== "welcome-1");
      if (realMessages.length > 0) {
        try {
          window.localStorage.setItem(historyStorageKey, JSON.stringify(messages));
        } catch {
          // quota exceeded or private browsing
        }

        if (activeThreadId) {
          saveActiveThreadMessages(currentUser?.id, activeThreadId, messages);
        }
      } else {
        try {
          window.localStorage.removeItem(historyStorageKey);
        } catch { }
      }
    }
  }, [messages, historyStorageKey, activeThreadId, currentUser?.id]);

  useEffect(() => {
    if (open) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [displayedMessages, open]);

  function stopSpeechPlayback() {
    speechSessionRef.current += 1;
    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.onended = null;
        activeAudioRef.current.onerror = null;
        activeAudioRef.current.pause();
        activeAudioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      activeAudioRef.current = null;
    }
    for (const audio of preloadedAudiosRef.current) {
      try {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.src = "";
      } catch {
        // ignore
      }
    }
    preloadedAudiosRef.current.clear();
    if (activeAudioUrlRef.current) {
      try {
        URL.revokeObjectURL(activeAudioUrlRef.current);
      } catch {
        // ignore
      }
      activeAudioUrlRef.current = null;
    }
    for (const url of preloadedUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    preloadedUrlsRef.current.clear();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    try {
      getAndroidNativeTts()?.stopSpeech?.();
    } catch {
      // ignore
    }
    setSpeakingMsgId(null);
    setSpeakingProgress(null);
    setAudioLoadingMsgId(null);
  }

  function getAndroidNativeTts(): AndroidNativeTts | null {
    if (typeof window === "undefined") return null;
    const native = (window as unknown as { UasAndroidNative?: AndroidNativeTts }).UasAndroidNative;
    return native && typeof native.speakText === "function" ? native : null;
  }

  function showSpeechNotice(msgId: string | undefined, text: string) {
    setSpeechNotice({ msgId: msgId ?? "", text });
    if (speechNoticeTimerRef.current) clearTimeout(speechNoticeTimerRef.current);
    speechNoticeTimerRef.current = setTimeout(() => setSpeechNotice(null), 9000);
  }

  function waitForBrowserVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
    return new Promise((resolve) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        resolve([]);
        return;
      }
      const synth = window.speechSynthesis;
      const initial = synth.getVoices?.() ?? [];
      if (initial.length > 0) {
        resolve(initial);
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        synth.removeEventListener?.("voiceschanged", finish);
        resolve(synth.getVoices?.() ?? []);
      };
      synth.addEventListener?.("voiceschanged", finish);
      setTimeout(finish, timeoutMs);
    });
  }

  /** Android APK: speak through the native TextToSpeech engine (WebView speechSynthesis is often muted/unavailable). */
  async function speakChunksViaAndroidNative(
    chunks: string[],
    msgId: string | undefined,
    sessionId: number
  ): Promise<boolean> {
    const native = getAndroidNativeTts();
    if (!native) return false;
    const langTag = isAr ? "ar" : "en-US";
    let status = "";
    try {
      status = String(native.getTtsStatus?.(langTag) ?? "");
    } catch {
      status = "";
    }
    if (status === "unavailable") return false;
    if (status === "missing_language") {
      showSpeechNotice(
        msgId,
        isAr
          ? "لا يوجد صوت عربي مثبّت على هذا الجهاز. ثبّت بيانات الصوت العربي من إعدادات تحويل النص إلى كلام (Google TTS)."
          : "No Arabic text-to-speech voice is installed on this device. Install Arabic voice data in Android Text-to-speech settings."
      );
      return false;
    }
    try {
      if (msgId) setSpeakingMsgId(msgId);
      for (let i = 0; i < chunks.length; i++) {
        if (speechSessionRef.current !== sessionId) return true;
        setSpeakingProgress({ current: i + 1, total: chunks.length });
        const ok = native.speakText(chunks[i], langTag, isAr ? 0.96 : 1.0, i > 0);
        if (!ok) return i > 0;
        const estMs = Math.max(2500, chunks[i].length * 130);
        const started = Date.now();
        await new Promise((r) => setTimeout(r, 400));
        while (
          speechSessionRef.current === sessionId &&
          Date.now() - started < estMs * 3 &&
          Boolean(native.isSpeaking?.())
        ) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      return true;
    } finally {
      if (speechSessionRef.current === sessionId) {
        setSpeakingMsgId(null);
        setSpeakingProgress(null);
      }
    }
  }

  function playSingleBrowserChunk(
    chunkText: string,
    sessionId: number
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (
        typeof window === "undefined" ||
        !("speechSynthesis" in window) ||
        speechSessionRef.current !== sessionId
      ) {
        resolve(false);
        return;
      }
      try {
        const utterance = new SpeechSynthesisUtterance(chunkText);
        utterance.lang = isAr ? "ar-YE" : "en-US";
        utterance.rate = isAr ? 0.96 : 1.0;
        const voices = window.speechSynthesis.getVoices?.() ?? [];
        const preferredVoice = isAr
          ? voices.find((v) => /^ar[-_]ye/i.test(v.lang)) ||
          voices.find((v) => /^ar([-_]|$)/i.test(v.lang))
          : voices.find((v) => /^en([-_]|$)/i.test(v.lang));
        if (preferredVoice) utterance.voice = preferredVoice;
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        utterance.onend = () => finish(speechSessionRef.current === sessionId);
        utterance.onerror = () => finish(false);
        // Safety watchdog only if engine hangs silently without firing onend
        const estMs = Math.max(12000, chunkText.length * 140);
        setTimeout(() => finish(speechSessionRef.current === sessionId), estMs);
        window.speechSynthesis.speak(utterance);
      } catch {
        resolve(false);
      }
    });
  }

  async function speakChunksViaBrowserFallback(
    chunks: string[],
    msgId: string | undefined,
    sessionId: number,
    startIdx = 0
  ) {
    if (startIdx === 0 || getAndroidNativeTts()) {
      const handled = await speakChunksViaAndroidNative(chunks.slice(startIdx), msgId, sessionId);
      if (handled) return;
    }
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      if (speechSessionRef.current === sessionId) {
        setSpeakingMsgId(null);
        setSpeakingProgress(null);
      }
      showSpeechNotice(
        msgId,
        isAr
          ? "القراءة الصوتية غير متاحة على هذا الجهاز."
          : "Read-aloud is not available on this device."
      );
      return;
    }
    try {
      const availableVoices = await waitForBrowserVoices();
      if (isAr && availableVoices.length > 0 && !availableVoices.some((v) => /^ar([-_]|$)/i.test(v.lang))) {
        showSpeechNotice(
          msgId,
          isAr
            ? "لا يوجد صوت عربي مثبّت على هذا الجهاز؛ سيتم استخدام الصوت الافتراضي. ثبّت بيانات الصوت العربي من إعدادات الجهاز."
            : "No Arabic voice installed."
        );
      }
      window.speechSynthesis.cancel();
      if (msgId) setSpeakingMsgId(msgId);
      for (let i = startIdx; i < chunks.length; i++) {
        if (speechSessionRef.current !== sessionId) return;
        setSpeakingProgress({ current: i + 1, total: chunks.length });
        await playSingleBrowserChunk(chunks[i], sessionId);
      }
    } finally {
      if (speechSessionRef.current === sessionId) {
        setSpeakingMsgId(null);
        setSpeakingProgress(null);
      }
    }
  }

  function playPreparedAudioChunk(
    prepared: { audio: HTMLAudioElement; objectUrl: string },
    sessionId: number
  ): Promise<boolean> {
    return new Promise((resolve) => {
      if (speechSessionRef.current !== sessionId) {
        try {
          URL.revokeObjectURL(prepared.objectUrl);
        } catch { }
        preloadedUrlsRef.current.delete(prepared.objectUrl);
        preloadedAudiosRef.current.delete(prepared.audio);
        resolve(false);
        return;
      }
      const { audio, objectUrl } = prepared;
      activeAudioUrlRef.current = objectUrl;
      activeAudioRef.current = audio;

      let settled = false;
      const cleanup = (ok: boolean) => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        preloadedAudiosRef.current.delete(audio);
        preloadedUrlsRef.current.delete(objectUrl);
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
        }
        if (activeAudioUrlRef.current === objectUrl) {
          activeAudioUrlRef.current = null;
        }
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
        resolve(ok);
      };

      audio.onended = () => cleanup(speechSessionRef.current === sessionId);
      audio.onerror = () => cleanup(false);
      audio.play().catch(() => cleanup(false));
    });
  }

  async function fetchGeminiSpeechChunk(chunkText: string): Promise<Blob | null> {
    try {
      // 1. Try 5-dialect Yemeni neural TTS endpoint first
      const accentProfile = ACCENT_UI_PROFILES[selectedAccent];
      const ttsRes = await fetch("/api/ai/concierge-tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: chunkText.slice(0, 950),
          voice: "Kore",
          accent: selectedAccent,
          ...(accentProfile.isYemeni ? { locale: "ar-YE" } : {}),
        }),
      });
      if (ttsRes.ok) {
        const ttsData = (await ttsRes.json().catch(() => ({}))) as { audioDataUrl?: string };
        if (ttsData.audioDataUrl && ttsData.audioDataUrl.startsWith("data:")) {
          const blobRes = await fetch(ttsData.audioDataUrl);
          if (blobRes.ok) return await blobRes.blob();
        }
      }
    } catch {
      // Fall through to /api/ai/speak
    }
    try {
      const res = await fetch("/api/ai/speak", {
        method: "POST",
        headers: buildCopilotRequestHeaders(),
        body: JSON.stringify({
          text: chunkText,
          visibleReply: chunkText,
          speakReasoning: false,
          lang: isAr ? "ar" : "en",
          dialect,
        }),
      });
      if (res.ok && (res.headers.get("content-type") || "").includes("audio/")) {
        return await res.blob();
      }
    } catch {
      // Fallback handled by caller (window.speechSynthesis ar-YE)
    }
    return null;
  }

  async function speakText(text: string, msgId?: string, forcePlay = false) {
    if (!forcePlay && !ttsEnabled) return;
    if (typeof window === "undefined") return;

    if (msgId && speakingMsgId === msgId) {
      stopSpeechPlayback();
      return;
    }

    stopSpeechPlayback();
    const sessionId = speechSessionRef.current;

    // Strictly speak only sanitized chat output (never internal thoughts, prompts, or tool traces)
    const chatOnlyText = sanitizeSpeechText(sanitizeCopilotVisibleReply(text), {
      speakReasoning: false,
      lang: isAr ? "ar" : "en",
    });
    if (!chatOnlyText) return;

    const chunks = splitTextForSequentialSpeech(chatOnlyText, {
      lang: isAr ? "ar" : "en",
      dialect,
      maxChunkChars: 900,
    });
    if (chunks.length === 0) return;

    if (!isOfflineClientContext()) {
      try {
        if (msgId) setAudioLoadingMsgId(msgId);
        const PREFETCH_LOOKAHEAD = 2;
        const preparedMap = new Map<
          number,
          Promise<{ audio: HTMLAudioElement; objectUrl: string } | null>
        >();

        const warmChunk = (idx: number) => {
          if (idx >= chunks.length || preparedMap.has(idx)) return;
          const p = fetchGeminiSpeechChunk(chunks[idx]).then((blob) => {
            if (!blob || speechSessionRef.current !== sessionId) return null;
            const objectUrl = URL.createObjectURL(blob);
            preloadedUrlsRef.current.add(objectUrl);
            const audio = new Audio(objectUrl);
            audio.preload = "auto";
            try {
              audio.load();
            } catch {
              // ignore
            }
            preloadedAudiosRef.current.add(audio);
            return { audio, objectUrl };
          });
          preparedMap.set(idx, p);
        };

        for (let k = 0; k <= PREFETCH_LOOKAHEAD; k++) {
          warmChunk(k);
        }

        for (let i = 0; i < chunks.length; i++) {
          if (speechSessionRef.current !== sessionId) return;
          const prepared = await (preparedMap.get(i) ?? Promise.resolve(null));
          if (speechSessionRef.current !== sessionId) return;

          // Keep pre-buffer ahead of playback so chunk boundaries play continuously without choppy stalls
          for (let look = 1; look <= PREFETCH_LOOKAHEAD; look++) {
            warmChunk(i + look);
          }

          if (!prepared) {
            setAudioLoadingMsgId(null);
            await speakChunksViaBrowserFallback(chunks, msgId, sessionId, i);
            return;
          }

          if (msgId) setSpeakingMsgId(msgId);
          setSpeakingProgress({ current: i + 1, total: chunks.length });
          setAudioLoadingMsgId(null);

          const playedOk = await playPreparedAudioChunk(prepared, sessionId);
          if (!playedOk) {
            if (speechSessionRef.current === sessionId) {
              await speakChunksViaBrowserFallback(chunks, msgId, sessionId, i);
            }
            return;
          }
        }

        if (speechSessionRef.current === sessionId) {
          stopSpeechPlayback();
        }
        return;
      } catch {
        // Fallback smoothly to browser speechSynthesis
      } finally {
        if (speechSessionRef.current === sessionId) {
          setAudioLoadingMsgId(null);
        }
      }
    }

    await speakChunksViaBrowserFallback(chunks, msgId, sessionId, 0);
  }

  async function toggleVoiceListening() {
    if (listening || isStartingVoiceRef.current) {
      try {
        recognitionRef.current?.stop?.();
      } catch {
        // ignore
      }
      const flushed = transcriptAccRef.current.flushOnStop();
      setListening(false);
      isStartingVoiceRef.current = false;
      setInterimTranscript("");
      if (flushed) {
        setInputPrompt(flushed);
      }
      textInputRef.current?.focus();
      return;
    }

    if (typeof window === "undefined") return;

    // Language-independent mic permission & unused-app check (works identically for ar-YE, ar-SA, en-US, en-GB)
    const diag = await checkMicrophoneDiagnostics();
    setMicDiagnostics(diag);
    if (diag.permissionState !== "granted") {
      const grantedState = await requestMicrophoneAccess();
      if (grantedState === "denied") {
        setMicSettingsPrompt(true);
        onToast(
          isAr
            ? "⚠️ تم رفض إذن الميكروفون؛ اضغط «فتح إعدادات التطبيق» لمنح صلاحية الصوت أو استخدم الكتابة."
            : "⚠️ Microphone permission denied; tap 'Open App Settings' to grant access or use text input."
        );
        return;
      }
    }
    setMicSettingsPrompt(false);

    const win = window as unknown as WindowWithSpeech;

    // 1. Check Native Capacitor SpeechRecognition plugin first (Android APK)
    const capPlugins = win.Capacitor?.Plugins;
    if (capPlugins?.SpeechRecognition) {
      try {
        isStartingVoiceRef.current = true;
        const baseDraft = inputPromptRef.current.trim();
        await capPlugins.SpeechRecognition.requestPermissions?.();
        setListening(true);
        const res = await capPlugins.SpeechRecognition.start({
          language: voiceLang,
          maxResults: 1,
          prompt: isAr ? "تحدث بأمرك المحاسبي..." : "Speak your ERP command...",
          partialResults: true,
          popup: true,
        });
        const spoken = Array.isArray(res?.matches) ? res.matches[0] : "";
        setListening(false);
        isStartingVoiceRef.current = false;
        setInterimTranscript("");
        if (spoken) {
          transcriptAccRef.current.reset(baseDraft);
          const merged = transcriptAccRef.current.commitExternalFinal(spoken);
          setInputPrompt(merged);
          textInputRef.current?.focus();
        }
        return;
      } catch {
        setListening(false);
        isStartingVoiceRef.current = false;
        setInterimTranscript("");
      }
    }

    // 2. Standard Web Speech API (Windows Desktop / Chrome / WebView)
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      onToast(
        isAr
          ? "⚠️ التعرف الصوتي غير مدعوم في هذا المتصفح/البيئة؛ تم تحويلك للإدخال النصي."
          : "⚠️ Speech recognition is not available in this environment; please use manual text input."
      );
      textInputRef.current?.focus();
      return;
    }

    const startSpeechEngine = (targetLocale: string) => {
      transcriptAccRef.current.reset(inputPromptRef.current.trim());
      isStartingVoiceRef.current = true;
      const rec = new SpeechRec();
      rec.lang = targetLocale;
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        isStartingVoiceRef.current = false;
        setListening(true);
      };

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        const resList = event?.results;
        const { combined } = transcriptAccRef.current.ingestResults(
          resList as unknown as Parameters<typeof transcriptAccRef.current.ingestResults>[0]
        );
        if (combined) {
          setInterimTranscript(combined);
          setInputPrompt(combined);
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        const normErr = normalizeSpeechError(event?.error);
        if (normErr.code === "language-not-supported" && targetLocale === "ar-YE") {
          setVoiceLang("ar-SA");
          try {
            rec.abort();
          } catch { }
          startSpeechEngine("ar-SA");
          return;
        }

        setListening(false);
        isStartingVoiceRef.current = false;
        const partial = transcriptAccRef.current.flushOnStop();
        setInterimTranscript("");
        if (partial) {
          setInputPrompt(partial);
        }
        if (normErr.shouldOpenSettings) {
          setMicSettingsPrompt(true);
        }
        if (normErr.code !== "aborted") {
          onToast(isAr ? normErr.messageAr : normErr.messageEn);
          textInputRef.current?.focus();
        }
      };

      rec.onend = () => {
        setListening(false);
        isStartingVoiceRef.current = false;
        const flushed = transcriptAccRef.current.flushOnStop();
        setInterimTranscript("");
        if (flushed) {
          setInputPrompt(flushed);
        }
        textInputRef.current?.focus();
      };

      recognitionRef.current = rec;
      rec.start();
    };

    try {
      startSpeechEngine(voiceLang);
    } catch {
      setListening(false);
      isStartingVoiceRef.current = false;
      setInterimTranscript("");
      onToast(
        isAr
          ? "⚠️ تعذر بدء الميكروفون الصوتي؛ يرجى استخدام الإدخال النصي."
          : "⚠️ Could not start voice microphone; please use manual text input."
      );
      textInputRef.current?.focus();
    }
  }

  async function handleDocumentFileSelected(file?: File | null) {
    if (!file) return;
    setDocExtractBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (inputPrompt.trim()) {
        formData.append("text", inputPrompt.trim());
      }

      const res = await fetch("/api/ai/extract-document", {
        method: "POST",
        headers: buildCopilotRequestHeaders(false),
        credentials: "include",
        body: formData,
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { draft?: ExtractedDocumentDraft };
        if (data.draft) {
          setPendingDocDraft(data.draft);
          onToast(
            isAr
              ? "✅ تم استخراج مسودة المستند — يرجى المراجعة وتأكيد الترحيل"
              : "✅ Document extracted into editable draft — review and confirm posting"
          );
          return;
        }
      }

      // Offline / local fallback
      let textContent = file.name;
      if (file.type.startsWith("text/") || file.name.endsWith(".csv") || file.name.endsWith(".txt")) {
        textContent = await file.text().catch(() => file.name);
      }
      const localDraft = await extractDocumentDraft({
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        textContent,
        defaultCurrency: state.settings.defaultCurrency || "YER",
        validationContext: { periodLockDate: state.settings.periodLockDate ?? null },
      });
      setPendingDocDraft(localDraft);
      onToast(
        isAr
          ? "✅ تم إعداد مسودة المستند محلياً — يرجى المراجعة قبل الترحيل"
          : "✅ Document draft prepared locally — review before posting"
      );
    } finally {
      setDocExtractBusy(false);
      if (docFileInputRef.current) {
        docFileInputRef.current.value = "";
      }
    }
  }

  async function handleVisionImageSelected(file?: File | null) {
    if (!file) return;
    setVisionCompressBusy(true);
    try {
      const compressed = await compressImageFileForVision(file, {
        maxDimension: 1600,
        quality: 0.82,
      });
      if (compressed.compressedBytes > MAX_VISION_IMAGE_BYTES) {
        onToast(
          isAr
            ? "حجم الصورة بعد الضغط لا يزال يتجاوز 6 ميجابايت؛ يرجى التقاط صورة أوضح وأصغر."
            : "Compressed image still exceeds 6 MB limit; please select a smaller image."
        );
        return;
      }
      setPendingVisionImage(compressed);
      onToast(
        isAr
          ? `📷 تم تجهيز الصورة (${Math.max(1, Math.round(compressed.compressedBytes / 1024))} KB) — اضغط إرسال لتحليلها`
          : `📷 Image ready (${Math.max(1, Math.round(compressed.compressedBytes / 1024))} KB) — press Send to analyze`
      );
    } catch {
      onToast(
        isAr ? "تعذر قراءة أو ضغط الصورة المحددة." : "Failed to read or compress selected image."
      );
    } finally {
      setVisionCompressBusy(false);
      if (visionCameraInputRef.current) visionCameraInputRef.current.value = "";
      if (visionImageInputRef.current) visionImageInputRef.current.value = "";
    }
  }

  function updatePendingDraft(updater: (prev: ExtractedDocumentDraft) => ExtractedDocumentDraft) {
    setPendingDocDraft((prev) => {
      if (!prev) return null;
      const next = updater(prev);
      next.warnings = validateExtractedDraft(next, {
        periodLockDate: state.settings.periodLockDate ?? null,
      });
      return next;
    });
  }

  async function handleConfirmPostExtractedDraft() {
    if (!pendingDocDraft || docPostBusy) return;
    const blockingErrors = validateExtractedDraft(pendingDocDraft, {
      periodLockDate: state.settings.periodLockDate ?? null,
    }).filter((w) => w.severity === "error");

    if (blockingErrors.length > 0) {
      onToast(isAr ? blockingErrors[0].messageAr : blockingErrors[0].messageEn);
      return;
    }

    setDocPostBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        entryNumber?: string;
        error?: string;
      }>("/api/ai/extract-document/post", {
        method: "POST",
        headers: buildCopilotRequestHeaders(true),
        credentials: "include",
        body: JSON.stringify({
          confirmed: true,
          draft: pendingDocDraft,
          actor: currentUser
            ? {
              userId: currentUser.id,
              userDisplay: currentUser.name,
              userRole: currentUser.role,
            }
            : undefined,
        }),
      });

      if (!res.ok || !res.data?.success) {
        onToast(
          res.data?.error ||
          (isAr ? "تعذر ترحيل المستند المستخرج" : "Failed to post extracted document")
        );
        return;
      }

      const postedNum = res.data.entryNumber || pendingDocDraft.reference;
      setMessages((prev) => [
        ...prev,
        {
          id: getNextMsgId("doc-posted"),
          role: "assistant",
          text: isAr
            ? `✅ تم ترحيل المستند (${pendingDocDraft.fileName}) بقيد يومية معتمد رقم **${postedNum}**.`
            : `✅ Extracted document (${pendingDocDraft.fileName}) posted as Journal Entry **${postedNum}**.`,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
      setPendingDocDraft(null);
      await onRefreshState();
      onToast(
        isAr ? `✅ تم ترحيل القيد (${postedNum}) بنجاح` : `✅ Posted Journal Entry (${postedNum})`
      );
    } finally {
      setDocPostBusy(false);
    }
  }

  const handleClearHistory = () => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(historyStorageKey);
    }
    setMessages([welcomeMessage]);
    if (activeThreadId) {
      deleteThreadPermanently(currentUser?.id, activeThreadId);
      setAllThreads(loadAllThreads(currentUser?.id));
      setActiveThreadId(null);
    }
    onToast(isAr ? "تم مسح سجل المحادثة بنجاح" : "Chat history cleared successfully");
  };

  const handleNewChat = () => {
    const newTh = createThread(currentUser?.id);
    setActiveThreadId(newTh.id);
    setMessages([welcomeMessage]);
    setAllThreads(loadAllThreads(currentUser?.id));
    setActivePane("copilot");
    onToast(isAr ? "بدء محادثة جديدة" : "New conversation started");
  };

  const handleOpenThread = (thread: CopilotThread) => {
    setActiveThreadId(thread.id);
    setMessages(thread.messages.length > 0 ? thread.messages : [welcomeMessage]);
    setActivePane("copilot");
    onToast(
      isAr
        ? `تم فتح المحادثة: ${thread.titleAr}`
        : `Opened: ${thread.titleEn}`
    );
  };

  const handleArchiveThread = (threadId: string) => {
    archiveThread(currentUser?.id, threadId);
    setAllThreads(loadAllThreads(currentUser?.id));
    if (activeThreadId === threadId) {
      setMessages([welcomeMessage]);
      setActiveThreadId(null);
    }
    onToast(isAr ? "تم نقل المحادثة إلى الأرشيف" : "Thread moved to archive");
  };

  const handleRestoreThread = (threadId: string) => {
    restoreThread(currentUser?.id, threadId);
    setAllThreads(loadAllThreads(currentUser?.id));
    onToast(isAr ? "تم استعادة المحادثة من الأرشيف" : "Thread restored from archive");
  };

  const handleDeleteThread = (threadId: string) => {
    deleteThreadPermanently(currentUser?.id, threadId);
    setAllThreads(loadAllThreads(currentUser?.id));
    if (activeThreadId === threadId) {
      setMessages([welcomeMessage]);
      setActiveThreadId(null);
    }
    onToast(isAr ? "تم حذف المحادثة نهائياً" : "Thread permanently deleted");
  };

  const handlePrintConversation = async (threadToPrint?: CopilotThread | null) => {
    const thread =
      threadToPrint ||
      allThreads.find((t) => t.id === activeThreadId) || {
        id: activeThreadId || `thread-live-${Date.now()}`,
        userId: currentUser?.id || "guest",
        titleAr: isAr ? "محادثة المساعد الذكي الحالية" : "Active AI Copilot Thread",
        titleEn: "Active AI Copilot Thread",
        snippet: deriveSnippet(messages),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isArchived: false,
        archivedAt: null,
        messages,
      };

    const printSpec = buildCopilotConversationPrintSpec({
      thread,
      enterpriseProfile: state.enterpriseProfile,
      user: currentUser,
      lang: isAr ? "ar" : "en",
    });

    try {
      await printUasDocument(printSpec);
      onToast(isAr ? "تم فتح نافذة الطباعة / تصدير PDF بنجاح" : "Print / PDF preview opened");
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      onToast(errMsg || (isAr ? "فشل فتح معاينة الطباعة" : "Failed to open print preview"));
    }
  };

  const handleDeleteMessage = (msgId: string) => {
    setMessages((prev) => {
      const next = prev.filter((m) => m.id !== msgId);
      return next.length > 0 ? next : [welcomeMessage];
    });
    onToast(isAr ? "تم حذف الرسالة" : "Message deleted");
  };

  const handleSaveEditMessage = async (msgId: string) => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    setEditingMessageId(null);

    const idx = messages.findIndex((m) => m.id === msgId);
    if (idx === -1) return;

    const prevMsg = messages[idx];
    const isCorrectionEdit = prevMsg.text.trim() !== trimmed && trimmed.length >= 8;

    // Truncate subsequent messages after this turn
    const truncated = messages.slice(0, idx);
    setMessages(truncated);

    // Re-run AI reasoning with updated prompt & capture correction context if changed
    await handleSendPrompt(
      trimmed,
      truncated,
      isCorrectionEdit && idx > 0 ? `تصحيح/تعديل المستخدم للطلب السابق: ${trimmed}` : undefined
    );
  };

  const messageSeqRef = useRef(1);
  const getNextMsgId = useCallback((prefix: string): string => {
    const seq = messageSeqRef.current++;
    return `${prefix}-${seq}`;
  }, []);

  const handleDismissAction = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, dismissed: true } : m))
    );
    onToast(isAr ? "تم تجاهل الاقتراح دون ترحيل" : "Proposal dismissed without posting");
  };

  function isOfflineClientContext(): boolean {
    const isPackagedStaticOrigin =
      typeof window !== "undefined" &&
      (window.location.protocol === "capacitor:" || window.location.protocol === "file:");
    return (
      offlineMode ||
      isAndroidLocalIsolatedMode() ||
      isPackagedStaticOrigin ||
      (typeof navigator !== "undefined" && !navigator.onLine)
    );
  }

  function buildCopilotRequestHeaders(includeJsonContentType = true): Record<string, string> {
    const headers: Record<string, string> = includeJsonContentType
      ? { "Content-Type": "application/json" }
      : {};
    const token = getStoredSessionToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
      headers["x-uas-session-token"] = token;
    }
    const hostSub =
      !isNativeAndroid() && typeof window !== "undefined"
        ? extractSubdomainSlugFromHost(window.location.host)
        : null;
    const tenantId = hostSub || getStoredTenantSlug() || getStoredTenantId();
    if (tenantId && tenantId !== "default") {
      headers["x-uas-tenant-id"] = tenantId;
    }
    if (currentUser?.id) headers["x-uas-user-id"] = currentUser.id;
    if (currentUser?.role) headers["x-uas-role"] = String(currentUser.role);
    return headers;
  }

  const refreshTenantMemories = useCallback(async () => {
    const localSnapshot = loadLocalCopilotMemories(activeTenantSlug).filter(
      (m) => !isDialectLearningConfigEntry(m)
    );
    if (isOfflineClientContext()) {
      setMemories(localSnapshot);
      return;
    }
    setMemoryBusy(true);
    try {
      const headers = buildCopilotRequestHeaders();
      const res = await fetch("/api/ai/memory?includeInactive=true", { headers });
      if (!res.ok) {
        setMemories(localSnapshot);
        return;
      }
      const data = (await res.json()) as {
        memories?: CopilotMemoryEntry[];
        dialectLearningEnabled?: boolean;
      };
      if (typeof data.dialectLearningEnabled === "boolean") {
        setDialectLearningEnabled(data.dialectLearningEnabled);
        if (typeof window !== "undefined") {
          window.localStorage.setItem(
            dialectLearningStorageKey,
            String(data.dialectLearningEnabled)
          );
        }
      }
      let serverList = (Array.isArray(data.memories) ? data.memories : []).filter(
        (m) => !isDialectLearningConfigEntry(m)
      );
      const serverIds = new Set(serverList.map((m) => m.id));
      const unsyncedLocal = localSnapshot.filter((m) => !serverIds.has(m.id));
      if (unsyncedLocal.length > 0) {
        const syncRes = await fetch("/api/ai/memory", {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "sync", entries: unsyncedLocal }),
        });
        if (syncRes.ok) {
          const syncData = (await syncRes.json()) as { memories?: CopilotMemoryEntry[] };
          if (Array.isArray(syncData.memories)) {
            serverList = syncData.memories.filter((m) => !isDialectLearningConfigEntry(m));
          }
        }
      }
      saveLocalCopilotMemories(activeTenantSlug, serverList);
      setMemories(serverList);
    } catch {
      setMemories(localSnapshot);
    } finally {
      setMemoryBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenantSlug, offlineMode, currentUser?.id, dialectLearningStorageKey]);

  const handleToggleDialectLearning = async () => {
    const nextEnabled = !dialectLearningEnabled;
    setDialectLearningEnabled(nextEnabled);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(dialectLearningStorageKey, String(nextEnabled));
    }
    if (!isOfflineClientContext()) {
      try {
        const res = await fetch("/api/ai/memory", {
          method: "POST",
          headers: buildCopilotRequestHeaders(),
          body: JSON.stringify({
            action: "set_dialect_learning",
            enabled: nextEnabled,
            userId: currentUser?.id,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { memories?: CopilotMemoryEntry[] };
          if (Array.isArray(data.memories)) {
            const cleaned = data.memories.filter((m) => !isDialectLearningConfigEntry(m));
            saveLocalCopilotMemories(activeTenantSlug, cleaned);
            setMemories(cleaned);
          }
        }
      } catch {
        // Keep optimistic local toggle cleanly
      }
    }
    onToast(
      nextEnabled
        ? isAr
          ? "✅ تم تفعيل التعلم التلقائي للهجة والأسلوب اليمني"
          : "✅ Automatic Dialect Learning enabled"
        : isAr
          ? "⏸️ تم إيقاف التعلم التلقائي للهجة لهذا المستخدم"
          : "⏸️ Automatic Dialect Learning disabled for this user"
    );
  };

  const handleResetLearnedDialect = async () => {
    if (typeof window !== "undefined") {
      const ok = await confirmAction({
        title: isAr ? "إعادة ضبط اللهجة المكتسبة" : "Reset learned dialect",
        description: isAr
          ? "هل تريد مسح مفردات وتفضيلات اللهجة المكتسبة لهذا المستخدم وإعادتها للوضع الافتراضي؟ (لن تتأثر قواعد المنشأة المحاسبية)"
          : "Reset all learned dialect phrases for this user back to default? (Tenant accounting rules remain intact.)",
        confirmLabel: isAr ? "مسح وإعادة ضبط" : "Reset",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
        tone: "warning",
      });
      if (!ok) return;
    }

    setMemoryBusy(true);
    try {
      const localFiltered = loadLocalCopilotMemories(activeTenantSlug).filter(
        (m) => !isDialectTermMemoryEntry(m) && !isDialectLearningConfigEntry(m)
      );
      saveLocalCopilotMemories(activeTenantSlug, localFiltered);
      setMemories(localFiltered);

      if (!isOfflineClientContext()) {
        const res = await fetch("/api/ai/memory", {
          method: "POST",
          headers: buildCopilotRequestHeaders(),
          body: JSON.stringify({
            action: "reset_dialect",
            userId: currentUser?.id,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            memories?: CopilotMemoryEntry[];
            removedCount?: number;
          };
          if (Array.isArray(data.memories)) {
            const cleaned = data.memories.filter((m) => !isDialectLearningConfigEntry(m));
            saveLocalCopilotMemories(activeTenantSlug, cleaned);
            setMemories(cleaned);
          }
        }
      }
      onToast(
        isAr
          ? "🔄 تم مسح اللهجة المكتسبة وإعادة الضبط للوضع الافتراضي"
          : "🔄 Learned dialect preferences cleared and reset"
      );
    } finally {
      setMemoryBusy(false);
    }
  };

  const refreshExecutiveBriefing = useCallback(
    async (forceRefresh = false) => {
      if (isOfflineClientContext()) {
        const offlineReport = generateExecutiveBriefing({
          tenantSlug: activeTenantSlug,
          lang: isAr ? "ar" : "en",
          dialect,
          user: currentUser ?? "EXTERNAL_AUDITOR",
          userId: currentUser?.id,
          state,
          memories,
          offlineQueueCount: workspaceContext?.offlineQueueCount ?? 0,
          pendingConflictsCount: workspaceContext?.pendingConflictsCount ?? 0,
          sector: "COMMERCIAL",
        });
        saveCachedExecutiveBriefing(activeTenantSlug, offlineReport);
        setBriefing(offlineReport);
        return;
      }

      setBriefingBusy(true);
      try {
        const headers = buildCopilotRequestHeaders();
        const res = forceRefresh
          ? await fetch("/api/ai/briefing", {
            method: "POST",
            headers,
            body: JSON.stringify({
              lang: isAr ? "ar" : "en",
              dialect,
              refresh: true,
            }),
          })
          : await fetch(
            `/api/ai/briefing?lang=${isAr ? "ar" : "en"}&dialect=${dialect}`,
            { headers }
          );
        if (res.ok) {
          const data = (await res.json()) as ExecutiveBriefingReport & { success?: boolean };
          if (data && data.counts) {
            saveCachedExecutiveBriefing(activeTenantSlug, data);
            setBriefing(data);
            return;
          }
        }
      } catch {
        // Fallback to local snapshot calculation
      } finally {
        setBriefingBusy(false);
      }

      const fallbackReport = generateExecutiveBriefing({
        tenantSlug: activeTenantSlug,
        lang: isAr ? "ar" : "en",
        dialect,
        user: currentUser ?? "EXTERNAL_AUDITOR",
        userId: currentUser?.id,
        state,
        memories,
        offlineQueueCount: workspaceContext?.offlineQueueCount ?? 0,
        pendingConflictsCount: workspaceContext?.pendingConflictsCount ?? 0,
        sector: "COMMERCIAL",
      });
      saveCachedExecutiveBriefing(activeTenantSlug, fallbackReport);
      setBriefing(fallbackReport);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeTenantSlug, isAr, dialect, offlineMode, currentUser?.id]
  );

  const refreshVisionArchive = useCallback(async () => {
    const localSnapshot = loadLocalVisionArchive(activeTenantSlug);
    const filterArgs = {
      documentType: archiveDocType,
      dateFrom: archiveDateFrom,
      dateTo: archiveDateTo,
      linkedCode: archiveLinkedCode,
      q: archiveSearch,
    };

    if (isOfflineClientContext()) {
      setArchiveScans(filterVisionArchiveAttachments(localSnapshot, filterArgs));
      return;
    }

    setArchiveBusy(true);
    try {
      const qs = new URLSearchParams();
      if (archiveDocType !== "all") qs.set("documentType", archiveDocType);
      if (archiveDateFrom.trim()) qs.set("dateFrom", archiveDateFrom.trim());
      if (archiveDateTo.trim()) qs.set("dateTo", archiveDateTo.trim());
      if (archiveLinkedCode.trim()) qs.set("linkedCode", archiveLinkedCode.trim());
      if (archiveSearch.trim()) qs.set("q", archiveSearch.trim());

      const res = await fetch(`/api/ai/vision/archive?${qs.toString()}`, {
        headers: buildCopilotRequestHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { attachments?: VisionSourceAttachment[] };
        if (Array.isArray(data.attachments)) {
          setArchiveScans(data.attachments);
          if (
            archiveDocType === "all" &&
            !archiveDateFrom &&
            !archiveDateTo &&
            !archiveLinkedCode &&
            !archiveSearch
          ) {
            saveLocalVisionArchive(activeTenantSlug, data.attachments);
          }
          return;
        }
      }
      setArchiveScans(filterVisionArchiveAttachments(localSnapshot, filterArgs));
    } catch {
      setArchiveScans(filterVisionArchiveAttachments(localSnapshot, filterArgs));
    } finally {
      setArchiveBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTenantSlug,
    offlineMode,
    archiveDocType,
    archiveDateFrom,
    archiveDateTo,
    archiveLinkedCode,
    archiveSearch,
  ]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void refreshTenantMemories();
      void refreshExecutiveBriefing(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, refreshTenantMemories, refreshExecutiveBriefing]);

  const handleUndoLearnedEvent = async (msgId: string, ev: MemoryMutationEvent) => {
    try {
      const payload =
        ev.action === "forgotten"
          ? {
            action: "upsert",
            ...ev.entry,
          }
          : {
            action: "undo",
            id: ev.entry.id,
            previousEntry: ev.previousEntry ?? undefined,
          };

      if (!isOfflineClientContext()) {
        const res = await fetch("/api/ai/memory", {
          method: "POST",
          headers: buildCopilotRequestHeaders(),
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { memories?: CopilotMemoryEntry[] };
          if (Array.isArray(data.memories)) {
            saveLocalCopilotMemories(activeTenantSlug, data.memories);
            setMemories(data.memories);
          }
        }
      } else {
        const current = loadLocalCopilotMemories(activeTenantSlug);
        let next =
          ev.action === "forgotten"
            ? [ev.entry, ...current.filter((m) => m.id !== ev.entry.id)]
            : current.filter((m) => m.id !== ev.entry.id);
        if (ev.action !== "forgotten" && ev.previousEntry) {
          next = [ev.previousEntry, ...next];
        }
        saveLocalCopilotMemories(activeTenantSlug, next);
        setMemories(next);
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
              ...m,
              learnedEvents: (m.learnedEvents ?? []).filter((x) => x.entry.id !== ev.entry.id),
            }
            : m
        )
      );
      onToast(isAr ? "تم التراجع عن التعلّم وتحديث ذاكرة المساعد" : "Undid learned memory");
    } catch {
      onToast(isAr ? "تعذر التراجع عن المعلومة" : "Failed to undo memory");
    }
  };

  const handleAddManualMemory = async () => {
    const content = newMemoryContent.trim();
    if (content.length < 6) return;
    setMemoryBusy(true);
    try {
      const headers = buildCopilotRequestHeaders();
      const res = await fetch("/api/ai/memory", {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "upsert",
          category: newMemoryCategory,
          scope: newMemoryCategory === "workflow_preference" ? "user" : "workspace",
          topicKey: `${newMemoryCategory}:${content.slice(0, 36)}`,
          content,
          sourceSnippet: content,
          confidence: 0.96,
          pinned: true,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { memories?: CopilotMemoryEntry[]; event?: MemoryMutationEvent };
        if (Array.isArray(data.memories)) {
          saveLocalCopilotMemories(activeTenantSlug, data.memories);
          setMemories(data.memories);
        }
        setNewMemoryContent("");
        onToast(isAr ? "تم حفظ القاعدة في ذاكرة المنشأة" : "Rule saved to tenant memory");
      } else {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        onToast(errData.error || (isAr ? "تعذر حفظ المعلومة" : "Failed to save rule"));
      }
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleMutateMemory = async (
    mem: CopilotMemoryEntry,
    action: "toggle" | "pin" | "delete"
  ) => {
    setMemoryBusy(true);
    try {
      const payload =
        action === "delete"
          ? { action: "delete", id: mem.id }
          : action === "pin"
            ? { action: "pin", id: mem.id, pinned: !mem.pinned }
            : { action: "toggle", id: mem.id, active: !mem.active };

      if (!isOfflineClientContext()) {
        const res = await fetch("/api/ai/memory", {
          method: "POST",
          headers: buildCopilotRequestHeaders(),
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          const data = (await res.json()) as { memories?: CopilotMemoryEntry[] };
          if (Array.isArray(data.memories)) {
            saveLocalCopilotMemories(activeTenantSlug, data.memories);
            setMemories(data.memories);
          }
        }
      } else {
        const current = loadLocalCopilotMemories(activeTenantSlug);
        const next =
          action === "delete"
            ? current.filter((m) => m.id !== mem.id)
            : current.map((m) =>
              m.id === mem.id
                ? {
                  ...m,
                  pinned: action === "pin" ? !mem.pinned : m.pinned,
                  active: action === "toggle" ? !mem.active : m.active,
                  updatedAt: new Date().toISOString(),
                }
                : m
            );
        saveLocalCopilotMemories(activeTenantSlug, next);
        setMemories(next);
      }
    } finally {
      setMemoryBusy(false);
    }
  };

  async function handleSendPrompt(
    overrideText?: string,
    baseMessages?: CopilotChatMessage[],
    editedDraftContext?: string,
    subagentOverride?: TradingSubagentId
  ) {
    const attachedImage = overrideText ? null : pendingVisionImage;
    const rawTypedPrompt = (overrideText ?? inputPrompt).trim();
    if ((!rawTypedPrompt && !attachedImage) || busy) return;

    const prompt =
      rawTypedPrompt ||
      (isAr
        ? "استخرج بيانات هذه الصورة وجهّز مسودة القيد أو السند أو الفاتورة"
        : "Extract fields from this image and prepare the matching draft card");

    if (!activeThreadId) {
      const newTh = createThread(currentUser?.id, prompt.slice(0, 42), prompt.slice(0, 42));
      setActiveThreadId(newTh.id);
      setAllThreads(loadAllThreads(currentUser?.id));
    }

    const historySnapshot = (baseMessages ?? messages)
      .filter((m) => m.id !== "welcome-1" && m.text.trim().length > 0)
      .slice(-6)
      .map((m) => ({ role: m.role, text: m.text }));

    const userMsg: CopilotChatMessage = {
      id: getNextMsgId("u"),
      role: "user",
      text: prompt,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      ...(attachedImage
        ? {
          imagePreviewUrl: attachedImage.previewDataUrl,
          imageFileName: attachedImage.fileName,
        }
        : {}),
    };
    if (baseMessages) {
      setMessages([...baseMessages, userMsg]);
    } else {
      setMessages((prev) => [...prev, userMsg]);
    }
    if (!overrideText) setInputPrompt("");
    if (attachedImage) setPendingVisionImage(null);
    setBusy(true);

    try {
      let agentRes: CopilotAgentResponse | null = null;
      const shouldUseOfflineDirectly = isOfflineClientContext();

      if (shouldUseOfflineDirectly && attachedImage) {
        const offlineAtt: VisionSourceAttachment = {
          attachmentId: `loc-att-${Date.now().toString(36)}`,
          attachmentUrl: attachedImage.previewDataUrl,
          tenantSlug: activeTenantSlug,
          mimeType: attachedImage.mimeType,
          fileName: attachedImage.fileName,
          checksum: `local-${attachedImage.compressedBytes}`,
          byteLength: attachedImage.compressedBytes,
          extractedAt: new Date().toISOString(),
        };
        try {
          const storeKey = `uas_pending_vision_attachments_v1_${activeTenantSlug}`;
          const prevRaw = window.localStorage.getItem(storeKey);
          const prevList = prevRaw ? (JSON.parse(prevRaw) as VisionSourceAttachment[]) : [];
          window.localStorage.setItem(
            storeKey,
            JSON.stringify([offlineAtt, ...(Array.isArray(prevList) ? prevList : [])].slice(0, 50))
          );
        } catch {
          // ignore storage quota
        }

        const cloudHost =
          (typeof window !== "undefined" && window.location.host) || "trading-ye.online";
        const offlineVisionNoticeAr = `📵 **ملاحظة وضع الأوفلاين:** تحليل الصور بالذكاء الاصطناعي (Vision OCR) يتطلب اتصالاً بالإنترنت مع خادم \`${cloudHost}\`. تم حفظ الصورة المرفقة محلياً لهذه المنشأة لربطها عند المزامنة، ويمكنك كتابة بيانات الفاتورة أو السند مباشرةً في الدردشة لتجهيزها محلياً دون إنترنت.`;
        const offlineVisionNoticeEn = `📵 **Offline Notice:** Multimodal Vision OCR requires an online connection to \`${cloudHost}\`. Your image reference was saved locally for linking upon sync, and you can type the invoice or receipt details directly in chat to stage a local draft.`;
        if (rawTypedPrompt) {
          agentRes = await runUasAiAgent(rawTypedPrompt, {
            user: currentUser ?? "SUPER_ADMIN",
            lang,
            state,
            workspaceContext: mergedWorkspaceContext,
            diagnostics: clientDiagnostics,
            sourceAttachment: offlineAtt,
          });
        } else {
          agentRes = {
            ok: false,
            tierUsed: "tier3_offline_deterministic",
            modelUsed: "Offline Local Engine",
            reply: isAr ? offlineVisionNoticeAr : offlineVisionNoticeEn,
            replyAr: offlineVisionNoticeAr,
            replyEn: offlineVisionNoticeEn,
            requiresConfirmation: false,
          };
        }
      } else if (!shouldUseOfflineDirectly) {
        try {
          const headers = buildCopilotRequestHeaders();
          const res = await fetch("/api/ai/agent", {
            method: "POST",
            headers,
            body: JSON.stringify({
              prompt,
              lang,
              dialect,
              voiceAccent: selectedAccent,
              teacherMode: teacherMode || subagentOverride === "teacher_ai",
              subagent: subagentOverride,
              dialectLearningEnabled,
              workspaceContext: mergedWorkspaceContext,
              conversationHistory: historySnapshot,
              ...(attachedImage
                ? {
                  imageAttachment: {
                    imageBase64: attachedImage.base64Data,
                    mimeType: attachedImage.mimeType,
                    fileName: attachedImage.fileName,
                  },
                }
                : {}),
              ...(editedDraftContext ? { editedDraftContext } : {}),
              actor: currentUser
                ? {
                  userId: currentUser.id,
                  userDisplay: currentUser.name,
                  userRole: currentUser.role,
                }
                : undefined,
            }),
          });
          if (res.ok) {
            agentRes = await res.json();
          } else if (res.status === 401) {
            // Guest / pre-login chat on landing or login screen -> route to public Gemini Support API
            const supportRes = await fetch("/api/support/chat", {
              method: "POST",
              headers,
              body: JSON.stringify({
                query: prompt,
                lang,
                dialect,
                diagnostics: clientDiagnostics,
              }),
            });
            if (supportRes.ok) {
              const sData = (await supportRes.json()) as {
                answer?: string;
                answerAr?: string;
                answerEn?: string;
                modelUsed?: string;
              };
              agentRes = {
                ok: true,
                tierUsed: sData.modelUsed && sData.modelUsed !== "Offline Local Engine" ? "tier1_cloud_llm" : "tier3_offline_deterministic",
                modelUsed: sData.modelUsed || "Offline Local Engine",
                reply: sData.answer,
                replyAr: sData.answerAr || sData.answer,
                replyEn: sData.answerEn || sData.answer,
                requiresConfirmation: false,
              };
            }
          }
        } catch {
          // Network or static Capacitor export fallback -> run offline deterministic engine directly
        }
      }

      if (!agentRes) {
        agentRes = await runUasAiAgent(prompt, {
          user: currentUser ?? "EXTERNAL_AUDITOR",
          lang,
          state,
          workspaceContext: mergedWorkspaceContext,
          diagnostics: clientDiagnostics,
        });
      }

      const replyText =
        lang === "ar"
          ? agentRes.replyAr || agentRes.reply || ""
          : agentRes.replyEn || agentRes.reply || "";

      const assistantId = getNextMsgId("a");
      const assistantMsg: CopilotChatMessage = {
        id: assistantId,
        role: "assistant",
        text: replyText,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        tierUsed: agentRes.tierUsed,
        modelUsed:
          agentRes.modelUsed ||
          (agentRes.tierUsed === "tier3_offline_deterministic" ? "Offline Local Engine" : undefined),
        taskComplexity: agentRes.taskComplexity,
        reasoningTrace: agentRes.reasoningTrace,
        confirmationCard: agentRes.confirmationCard,
        navigationTab: agentRes.navigationTab,
        openLicenseModal: agentRes.openLicenseModal,
        citations: agentRes.citations,
        clarificationPrompt: agentRes.clarificationPrompt,
        escalationCard: agentRes.escalationCard,
        learnedEvents: agentRes.learnedEvents,
        visionExtraction: agentRes.visionExtraction,
        subagent: agentRes.subagent,
        subagentLabelAr: agentRes.subagentLabelAr,
        subagentLabelEn: agentRes.subagentLabelEn,
        followUpChips: agentRes.followUpChips ?? contextFollowUpChips,
        actionChips: agentRes.actionChips ?? contextActionChips,
        executionTrace: agentRes.executionTrace,
      };
      if (agentRes.contextEnvelope) {
        setContextEnvelope(agentRes.contextEnvelope);
      }

      if (agentRes.learnedEvents && agentRes.learnedEvents.length > 0) {
        void refreshTenantMemories();
      }

      setMessages((prev) => [...prev, assistantMsg]);
      void speakText(replyText, assistantId);

      // Immediate execution for read-only navigation intent
      if (agentRes.toolName === "navigate_to_module" && agentRes.navigationTab && agentRes.ok) {
        onNavigateTab(agentRes.navigationTab);
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        {
          id: getNextMsgId("err"),
          role: "assistant",
          text:
            errorMsg ||
            (isAr ? "حدث خطأ أثناء معالجة الطلب." : "An error occurred while processing your request."),
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmAndExecute(msgId: string, card: ConfirmationPreviewCard) {
    if (confirmingId) return;
    setConfirmingId(msgId);

    try {
      let summaryText = "";
      let entryNumber = `JV-AI-${getNextMsgId("e")}`;
      let linkedAttachment: VisionSourceAttachment | null = card.sourceAttachment ?? null;
      let handledByServer = false;

      if (!isOfflineClientContext()) {
        try {
          const headers = buildCopilotRequestHeaders();

          const res = await fetch("/api/ai/agent", {
            method: "POST",
            headers,
            body: JSON.stringify({
              confirmAction: card,
              lang,
              actor: currentUser
                ? {
                  userId: currentUser.id,
                  userDisplay: currentUser.name,
                  userRole: currentUser.role,
                }
                : undefined,
            }),
          });
          handledByServer = true;
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(data.reply || data.error || "Confirmation failed");
          }
          entryNumber = data.entryNumber || entryNumber;
          summaryText = isAr ? data.summaryAr : data.summaryEn;
          if (data.sourceAttachment) {
            linkedAttachment = data.sourceAttachment as VisionSourceAttachment;
          }
          await onRefreshState();
        } catch (serverErr: unknown) {
          if (handledByServer) throw serverErr;
        }
      }

      if (!handledByServer) {
        const p = (card.executionPayload || {}) as Record<string, unknown>;
        const actorUser = currentUser || state.users[0] || null;
        if (card.operationType === "EXPORT_CLIENT_REPORT") {
          entryNumber = `RPT-CUST-${getNextMsgId("e")}`;
          summaryText = isAr
            ? `📄 كشف حساب العميل (${card.partyName || "كافة العملاء"}) جاهز للطباعة وتصدير PDF.`
            : `📄 Client statement for (${card.partyName || "All Clients"}) is ready for export.`;
          onNavigateTab("customers");
        } else if (card.operationType === "CLEANUP_DUMMY_PROJECTS") {
          const rawIds = Array.isArray(p.projectIds) ? p.projectIds.map((x) => String(x)) : [];
          const allowedDummyIds = new Set(
            ([] as Array<{ id: string; name: string; reason: string }>)
              .filter((c) => rawIds.length === 0 || rawIds.includes(c.id))
              .map((c) => c.id)
          );
          const nextState: UasBootstrapState = {
            ...state,
            sales: state.sales || [],
            expenses: state.expenses || [],
            inventoryBatches: state.inventoryBatches || [],
          };
          onApplyState?.(nextState, mergedWorkspaceContext.offlineQueueCount ?? 0);
          entryNumber = `CLEANUP-${allowedDummyIds.size}`;
          summaryText = isAr
            ? `✅ تم تنظيف (${allowedDummyIds.size}) مشروع اختباري/وهمي محلياً بنجاح مع الحفاظ على البيانات الحقيقية.`
            : `✅ Locally cleaned up ${allowedDummyIds.size} dummy/test projects while preserving all real projects.`;
          onNavigateTab("projects");
        } else if (actorUser) {
          const endpointMap: Partial<Record<ConfirmationPreviewCard["operationType"], { endpoint: string; nav: TabId }>> = {
            RECORD_HARVEST_BATCH: { endpoint: "/api/inventory", nav: "inventory" },
            RECORD_SALE: { endpoint: "/api/sales", nav: "sales" },
            RECORD_EXPENSE: { endpoint: "/api/expenses", nav: "expenses" },
            RECORD_WORKER_WAGE: { endpoint: "/api/workers", nav: "workers" },
            TREASURY_TRANSFER: { endpoint: "/api/treasury/transfer", nav: "treasury" },
            TOGGLE_PERIOD_LOCK: { endpoint: "/api/audit/lock", nav: "audit" },
            ADD_HARVEST_CYCLE: { endpoint: "/api/projects/harvests", nav: "projects" },
            CREATE_PROJECT: { endpoint: "/api/projects", nav: "projects" },
            CREATE_CUSTOMER: { endpoint: "/api/sales/customers", nav: "customers" },
            CREATE_VENDOR: { endpoint: "/api/procurement/vendors", nav: "procurement" },
            RECEIPT_VOUCHER: { endpoint: "/api/installments", nav: "treasury" },
            PAYMENT_VOUCHER: { endpoint: "/api/installments", nav: "treasury" },
            JOURNAL_ENTRY: { endpoint: "/api/accounting/journal", nav: "ledger" },
            SALES_INVOICE: { endpoint: "/api/accounting/journal", nav: "sales" },
            PURCHASE_BILL: { endpoint: "/api/accounting/journal", nav: "procurement" },
          };
          const targetRoute = endpointMap[card.operationType] || { endpoint: "/api/audit/log", nav: "audit" as TabId };
          const mutPayload: Record<string, unknown> =
            card.operationType === "RECEIPT_VOUCHER" || card.operationType === "PAYMENT_VOUCHER"
              ? {
                voucherNo: entryNumber,
                type: card.operationType === "RECEIPT_VOUCHER" ? "تحصيل من عميل" : "دفع لمستفيد",
                targetName: card.partyName || String(p.partyName || "طرف"),
                amount: Number(p.amount ?? card.totalDebit ?? 0),
                date: card.date,
                notes: `${isAr ? card.narrationAr : card.narrationEn}${card.sourceAttachment ? ` [source_doc:${card.sourceAttachment.attachmentId} | ${card.sourceAttachment.attachmentUrl}]` : ""}`,
                ...(card.sourceAttachment ? { sourceAttachment: card.sourceAttachment } : {}),
                executed_by_ai: true,
              }
              : {
                ...p,
                ...(card.sourceAttachment
                  ? {
                    notes: `${String(p.notes || "")} [source_doc:${card.sourceAttachment.attachmentId} | ${card.sourceAttachment.attachmentUrl}]`.trim(),
                    sourceAttachment: card.sourceAttachment,
                  }
                  : {}),
                executed_by_ai: true,
              };

          const mutRes = await executeMutation({
            endpoint: targetRoute.endpoint,
            method: "POST",
            payload: mutPayload,
            label: isAr ? card.titleAr : card.titleEn,
            currentState: state,
            currentUser: actorUser,
            offlineMode: true,
          });
          if (mutRes.error) {
            throw new Error(mutRes.error);
          }
          onApplyState?.(mutRes.state, mutRes.queueCount);
          onNavigateTab(targetRoute.nav);
          entryNumber = `LOC-${getNextMsgId("e")}`;
          summaryText = isAr
            ? `✅ تم التنفيذ والحفظ محلياً (${entryNumber}) — ${card.titleAr}${mutRes.queuedOffline ? ` [قائمة المزامنة #${mutRes.queueCount}]` : " [محفوظ محلياً]"}.`
            : `✅ Executed & persisted locally (${entryNumber}) — ${card.titleEn}${mutRes.queuedOffline ? ` [Sync Queue #${mutRes.queueCount}]` : " [Local Store]"}.`;
        }
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
              ...m,
              confirmedResult: {
                executed: true,
                entryNumber,
                summary: summaryText,
                ...(linkedAttachment ? { sourceAttachment: linkedAttachment } : {}),
              },
            }
            : m
        )
      );
      onToast(
        isAr
          ? `تم ترحيل العملية بنجاح (${entryNumber})`
          : `Transaction confirmed & posted (${entryNumber})`
      );
      speakText(summaryText);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      onToast(errorMsg || (isAr ? "فشل ترحيل العملية" : "Failed to execute transaction"));
    } finally {
      setConfirmingId(null);
    }
  }

  async function handleSaveAsDraft(msgId: string, card: ConfirmationPreviewCard) {
    if (confirmingId) return;
    setConfirmingId(msgId);

    try {
      let summaryText = "";
      let draftNumber = `DRFT-AI-${getNextMsgId("e")}`;
      let handledByServer = false;

      if (!isOfflineClientContext()) {
        try {
          const headers = buildCopilotRequestHeaders();

          const res = await fetch("/api/ai/agent", {
            method: "POST",
            headers,
            body: JSON.stringify({
              confirmAction: card,
              isDraft: true,
              lang,
              actor: currentUser
                ? {
                  userId: currentUser.id,
                  userDisplay: currentUser.name,
                  userRole: currentUser.role,
                }
                : undefined,
            }),
          });
          handledByServer = true;
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(data.reply || data.error || "Saving draft failed");
          }
          draftNumber = data.draftNumber || data.draftId || draftNumber;
          summaryText = isAr ? data.summaryAr : data.summaryEn;
          await onRefreshState();
        } catch (serverErr: unknown) {
          if (handledByServer) throw serverErr;
        }
      }

      if (!handledByServer) {
        summaryText = isAr
          ? `📝 تم حفظ العملية كمسودة عمل محلياً (${draftNumber}) بنجاح.`
          : `📝 Saved locally as workspace draft (${draftNumber}).`;
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
              ...m,
              confirmedResult: {
                executed: true,
                entryNumber: draftNumber,
                summary: summaryText,
              },
            }
            : m
        )
      );
      onToast(summaryText);
      speakText(summaryText);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      onToast(errorMsg || (isAr ? "فشل حفظ المسودة" : "Failed to save draft"));
    } finally {
      setConfirmingId(null);
    }
  }

  const manualSearchResults = useMemo(() => {
    if (!manualSearch.trim()) return [];
    return searchSupportKnowledge(manualSearch, { topK: 6 });
  }, [manualSearch]);

  const activeChapter: SupportChapter =
    UAS_SUPPORT_CHAPTERS.find((c) => c.chapterNumber === selectedChapterNum) ||
    UAS_SUPPORT_CHAPTERS[0];

  const activeTab = mergedWorkspaceContext.activeTab || "dashboard";
  const tabQuickPromptsAr: Partial<Record<TabId, string[]>> = {
    inventory: [
      "فحص أرصدة الأصناف في المستودعات",
      "عرض الأصناف القريبة من حد إعادة الطلب",
    ],
    sales: [
      "فحص المبيعات وذمم العملاء المتأخرة",
      "سند قبض من شركة الأمل بمبلغ 40000",
    ],
    expenses: [
      "سجل مصروف شحن وتوصيل بمبلغ 25000",
      "ملخص مراكز التكلفة والموازنة",
    ],
    workers: [
      "ملخص أجور الموظفين والرواتب",
      "سجل أجر للموظف أحمد بمبلغ 5000 لمدة 1 يوم",
    ],
    treasury: [
      "أرصدة الخزائن والبنوك المتاحة",
      "تحويل مالي 50000 من الصندوق إلى البنك",
    ],
    audit: [
      "فحص الفترات المغلقة وسجل التدقيق",
      "إغلاق الفترة المحاسبية الحالية",
    ],
    system: [
      "تشخيص حالة الترخيص ومقاعد الـ 7 مستخدمين",
      "كيف ألغي ربط جهاز مفقود؟",
    ],
  };
  const tabQuickPromptsEn: Partial<Record<TabId, string[]>> = {
    inventory: [
      "Check available SKU stock balances across warehouses",
      "Show low-stock items near reorder threshold",
    ],
    sales: [
      "Review sales and overdue customer receivables",
      "Receipt voucher from Al-Amal Co for 40000",
    ],
    expenses: [
      "Record shipping expense 25000 YER",
      "Analyze current branch budget & costs",
    ],
    workers: [
      "Staff payroll & wages summary",
      "Record daily wage for Ahmed 5000 for 1 day",
    ],
    treasury: [
      "Query treasury & bank balances",
      "Treasury transfer 50000",
    ],
    audit: [
      "Audit trail and locked periods",
      "Lock current accounting period",
    ],
    system: [
      "Diagnose system health and 7-user license seats",
      "How do I release a lost device seat?",
    ],
  };

  const quickPrompts = isAr
    ? [
      "تحليل الوضع الحالي عبر الأقسام",
      ...(tabQuickPromptsAr[activeTab] || []),
      "أنشئ عميل جديد شركة النور هاتف 771234567 وحد ائتماني 500000",
      "أنشئ مشروع جديد فرع صنعاء التجاري بموازنة 3000000",
      "اعرض ملخص ميزان المراجعة وقائمة الدخل",
      "تشخيص حالة الترخيص ومقاعد الـ 7 مستخدمين",
    ]
    : [
      "Analyze current workspace briefing",
      ...(tabQuickPromptsEn[activeTab] || []),
      "Create customer Al-Noor Co phone 771234567 credit limit 500000",
      "Create project Sanaa Commercial Branch budget 3000000",
      "Generate Trial Balance and P&L report summary",
      "Diagnose system health and 7-user license seats",
    ];

  const effectiveIsMinimized = isHydrated ? isMinimized : false;
  const effectiveBriefingAlertsCount = isHydrated ? totalBriefingAlertsCount : 0;

  // User preference (Platform Console → My Profile & Security): hide the floating launcher entirely.
  // The panel still opens via the `uas:open-copilot` / `uas:toggle-copilot` events.
  const launcherHidden =
    isHydrated &&
    typeof window !== "undefined" &&
    window.localStorage.getItem("uas_copilot_launcher_hidden") === "true";
  if (launcherHidden && !open) return null;

  const screenInfo = SCREEN_LABEL_MAP[String(activeTab || "dashboard").toLowerCase()] || {
    ar: String(activeTab || "dashboard"),
    en: String(activeTab || "dashboard"),
  };
  const workspaceDisplayName =
    activeTenantSlug && activeTenantSlug !== "default" ? activeTenantSlug : "Trading-YE";
  const liveContextBadge = contextEnvelope
    ? isAr
      ? contextEnvelope.badgeAr
      : contextEnvelope.badgeEn
    : isAr
      ? `${currentUser?.role || "زائر"} · ${workspaceDisplayName} · ${screenInfo.ar}`
      : `${currentUser?.role || "Visitor"} · ${workspaceDisplayName} · ${screenInfo.en}`;

  return (
    <div data-uas-primary-copilot="1">
      {/* Single Clean Glassmorphic Floating Copilot Launcher (controlled via Profile / Settings toggle) */}
      {uiAppearance.showFloatingAiLauncher && !open && (
        <div
          className={
            isAr
              ? "fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] sm:bottom-6 left-2.5 sm:left-6 z-30"
              : "fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] sm:bottom-6 right-2.5 sm:right-6 z-30"
          }
        >
          <button
            type="button"
            data-testid="uas-ai-copilot-fab"
            onClick={() => {
              if (effectiveIsMinimized) handleToggleMinimize(false);
              setOpen((v) => !v);
            }}
            className="group glass-ai-launcher flex items-center justify-center gap-2.5 p-2 sm:px-4 sm:py-3 rounded-2xl text-white hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 cursor-pointer"
            title={
              isAr
                ? "المساعد المحاسبي الذكي ودليل المستخدم (صوت + نص)"
                : "UAS AI ERP Copilot & User Manual (Voice + Text)"
            }
          >
            <div className="relative flex h-9 w-9 items-center justify-center rounded-xl glass-ai-tile text-white shadow-md ring-1 ring-white/25 shrink-0">
              <Bot className="w-5 h-5" />
              {effectiveBriefingAlertsCount > 0 ? (
                <span
                  data-testid="copilot-fab-alert-badge"
                  className="absolute -top-2 -right-2 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black flex items-center justify-center shadow"
                >
                  {effectiveBriefingAlertsCount}
                </span>
              ) : (
                <>
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-300 animate-ping" />
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400" />
                </>
              )}
            </div>
            <div className="text-start hidden sm:block">
              <div className="text-xs font-black leading-tight flex items-center gap-1 drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]">
                <span>{isAr ? "المساعد الذكي & دليل المستخدم" : "AI Copilot & User Guide"}</span>
                <Sparkles className="w-3 h-3 text-amber-300" />
              </div>
              <div className="text-[10px] text-white/85 drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]">
                {isAr ? "أوامر صوتية • قيود • دعم دون إنترنت" : "Voice + Text • Offline Ready"}
              </div>
            </div>
          </button>
        </div>
      )}

      {/* Floating Copilot Drawer */}
      {open && (
        <div
          dir={isAr ? "rtl" : "ltr"}
          data-testid="uas-ai-copilot-drawer"
          className={`inset-x-2 sm:inset-x-auto ${isAr ? "sm:left-5" : "sm:right-5"
            } fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-6 z-50 w-auto ${isExpandedWidth ? "sm:w-[640px]" : "sm:w-[470px]"
            } max-h-[82dvh] min-w-0 glass-drawer bg-white/90 dark:bg-emerald-950/85 backdrop-blur-xl backdrop-saturate-150 border border-emerald-500/30 dark:border-emerald-400/25 ring-1 ring-inset ring-white/20 dark:ring-white/10 rounded-3xl shadow-2xl flex flex-col overflow-hidden overflow-x-hidden text-slate-900 dark:text-slate-100 transition-all`}
        >
          {/* Compact Mobile-Responsive Header with Consolidated Actions Dropdown */}
          <div className="px-3.5 py-3 bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 text-white flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
                <Bot className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-black flex items-center gap-1.5 min-w-0">
                  <span className="truncate">
                    {isAr
                      ? "المساعد المحاسبي الذكي"
                      : "Commercial AI Copilot"}
                  </span>
                  <span
                    data-testid="uas-ai-runtime-badge"
                    className="shrink-0 px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-mono text-[9px]"
                  >
                    {mergedWorkspaceContext.isOffline
                      ? "Offline"
                      : "Online • Gemini"}
                  </span>
                </div>
                <div
                  data-testid="uas-ai-context-badge"
                  className="text-[10px] text-emerald-200 font-semibold truncate"
                  title={liveContextBadge}
                >
                  {liveContextBadge}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {(speakingMsgId || audioLoadingMsgId) && (
                <button
                  type="button"
                  data-testid="copilot-global-stop-audio-btn"
                  onClick={() => stopSpeechPlayback()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-rose-400/50 bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 text-[11px] font-extrabold transition min-h-[36px]"
                  title={isAr ? "إيقاف القراءة الصوتية الآن" : "Stop Voice Playback"}
                >
                  <span className="w-2 h-2 rounded-full bg-rose-400 animate-pulse" />
                  <VolumeX className="w-3.5 h-3.5" />
                  <span>{isAr ? "إيقاف" : "Stop"}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="uas-ai-teacher-pill"
                onClick={() => {
                  const next = !teacherMode;
                  setTeacherMode(next);
                  if (next) {
                    void handleSendPrompt(
                      isAr
                        ? `علّمني خطوة بخطوة كيفية العمل في شاشة ${screenInfo.ar} وإدارة الأصناف والفواتير.`
                        : `Teach me step by step how to work on the ${screenInfo.en} screen, SKUs, and invoicing.`,
                      undefined,
                      undefined,
                      "teacher_ai"
                    );
                  }
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl border text-[10px] font-black transition min-h-[32px] ${teacherMode
                  ? "bg-amber-400 text-slate-950 border-amber-300"
                  : "bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border-amber-400/40"
                  }`}
                title={isAr ? "تفعيل وضع المعلم الذكي خطوة بخطوة" : "Toggle Teacher AI Guided Co-Pilot"}
              >
                <GraduationCap className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isAr ? "المعلم الذكي" : "Teacher AI"}</span>
              </button>
              <button
                type="button"
                data-testid="uas-ai-theme-customizer-btn"
                onClick={() => setShowThemePanel((v) => !v)}
                className={`p-1.5 rounded-xl border transition min-h-[32px] ${showThemePanel
                  ? "bg-white/20 border-white/40 text-white"
                  : "bg-white/10 hover:bg-white/20 border-white/20 text-white/85"
                  }`}
                title={isAr ? "ألوان الواجهة والزجاج الشفاف" : "Palette & Glass Theme"}
                aria-label={isAr ? "تخصيص الألوان والزجاج" : "Customize palette & glass"}
              >
                <Palette className="w-3.5 h-3.5" />
              </button>
              <select id="fld-uasaicopilot-1" name="fld_uasaicopilot_2"
                data-testid="uas-ai-accent-select"
                value={selectedAccent}
                onChange={(e) => handleSelectAccent(e.target.value as ArabicAccentId)}
                aria-label={isAr ? "اللهجة الصوتية" : "Voice dialect"}
                className="max-w-[96px] truncate px-1.5 py-1 rounded-xl border border-white/15 bg-white/10 text-[10px] font-bold text-slate-100 min-h-[32px]"
              >
                {ACCENT_ORDER.map((id) => (
                  <option key={id} value={id} className="text-slate-900">
                    {isAr ? ACCENT_UI_PROFILES[id].shortAr : ACCENT_UI_PROFILES[id].shortEn}
                  </option>
                ))}
              </select>
              <div className="relative" ref={headerActionsRef}>
                <button
                  type="button"
                  data-testid="copilot-header-actions-btn"
                  aria-expanded={headerActionsOpen}
                  aria-haspopup="menu"
                  onClick={() => setHeaderActionsOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-white/15 bg-white/10 hover:bg-white/20 text-xs font-bold text-slate-100 transition min-h-[36px]"
                  title={isAr ? "خيارات وإجراءات المساعد" : "Copilot Options & Actions"}
                >
                  <MoreVertical className="w-4 h-4" />
                  <span className="text-[11px]">{isAr ? "خيارات" : "Actions"}</span>
                </button>

                {headerActionsOpen && (
                  <div
                    data-testid="copilot-header-actions-menu"
                    role="menu"
                    className={`absolute ${isAr ? "left-0" : "right-0"
                      } mt-2 w-60 max-w-[80vw] rounded-2xl bg-slate-900 text-slate-100 border border-slate-700 shadow-2xl p-1.5 z-50 space-y-1 text-xs`}
                  >
                    {isAr && (
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="uas-ai-copilot-dialect-btn"
                        onClick={() => {
                          handleToggleDialect();
                          setHeaderActionsOpen(false);
                        }}
                        className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center justify-between gap-2 font-bold text-amber-200 transition text-start"
                      >
                        <span>
                          {dialect === "yemeni"
                            ? "🇾🇪 اللهجة: يمني طبيعي"
                            : "📖 اللهجة: عربية فصحى"}
                        </span>
                        <span className="text-[10px] text-slate-400">تبديل</span>
                      </button>
                    )}

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={dialectLearningEnabled}
                      data-testid="uas-ai-copilot-dialect-learning-btn"
                      onClick={() => {
                        void handleToggleDialectLearning();
                        setHeaderActionsOpen(false);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center justify-between gap-2 font-bold transition text-start"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Sparkles
                          className={`w-4 h-4 ${dialectLearningEnabled ? "text-amber-300" : "text-slate-400"
                            }`}
                        />
                        <span>
                          {isAr ? "تعلم اللهجة تلقائياً" : "Dialect Learning"}
                        </span>
                      </span>
                      <span
                        className={`text-[10px] font-mono ${dialectLearningEnabled ? "text-emerald-300" : "text-slate-400"
                          }`}
                      >
                        {dialectLearningEnabled ? "ON" : "OFF"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-reset-dialect-btn"
                      disabled={memoryBusy}
                      onClick={() => {
                        setHeaderActionsOpen(false);
                        void handleResetLearnedDialect();
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center justify-between gap-2 font-bold text-sky-200 transition text-start disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-2">
                        <RotateCcw className="w-4 h-4 text-sky-300" />
                        <span>
                          {isAr ? "إعادة ضبط اللهجة المكتسبة" : "Reset Learned Dialect"}
                        </span>
                      </span>
                      {learnedDialectCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-200 text-[10px] font-mono">
                          {learnedDialectCount}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTtsEnabled((v) => !v);
                        setHeaderActionsOpen(false);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center justify-between gap-2 font-bold transition text-start"
                    >
                      <span className="inline-flex items-center gap-2">
                        {ttsEnabled ? (
                          <Volume2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <VolumeX className="w-4 h-4 text-slate-400" />
                        )}
                        <span>{isAr ? "القراءة الصوتية التلقائية" : "Auto Voice Readout"}</span>
                      </span>
                      <span className="text-[10px] font-mono text-emerald-300">
                        {ttsEnabled ? "ON" : "OFF"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-new-chat-btn"
                      onClick={() => {
                        handleNewChat();
                        setHeaderActionsOpen(false);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center gap-2 font-bold transition text-start"
                    >
                      <MessageSquarePlus className="w-4 h-4 text-emerald-400" />
                      <span>{isAr ? "محادثة جديدة" : "New Conversation"}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-export-pdf-btn"
                      onClick={() => {
                        handlePrintConversation();
                        setHeaderActionsOpen(false);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center gap-2 font-bold transition text-start"
                    >
                      <Printer className="w-4 h-4 text-sky-400" />
                      <span>{isAr ? "طباعة / تصدير PDF" : "Print / Export PDF"}</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-expand-btn"
                      onClick={() => {
                        setIsExpandedWidth((v) => !v);
                        setHeaderActionsOpen(false);
                      }}
                      className="hidden sm:flex w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 items-center gap-2 font-bold transition text-start"
                    >
                      <ArrowUpRight className="w-4 h-4 text-slate-300" />
                      <span>
                        {isExpandedWidth
                          ? isAr ? "تصغير عرض النافذة" : "Compact Width"
                          : isAr ? "توسيع عرض النافذة" : "Expand Width"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-header-hide-btn"
                      onClick={() => {
                        setHeaderActionsOpen(false);
                        setOpen(false);
                        setUiAppearance({ showFloatingAiLauncher: false });
                        handleToggleMinimize(true);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-white/10 flex items-center gap-2 font-bold transition text-start"
                    >
                      <ChevronDown className="w-4 h-4 text-slate-300" />
                      <span>{isAr ? "إخفاء الأيقونة العائمة" : "Hide Floating Launcher"}</span>
                    </button>

                    <div className="border-t border-slate-800 my-1" />

                    <button
                      type="button"
                      role="menuitem"
                      data-testid="uas-ai-copilot-clear-history-btn"
                      onClick={() => {
                        handleClearHistory();
                        setHeaderActionsOpen(false);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-rose-950/60 text-rose-300 flex items-center gap-2 font-bold transition text-start"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>{isAr ? "مسح سجل المحادثة الحالية" : "Clear Current Thread"}</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-2 rounded-xl border border-white/15 bg-white/5 text-slate-200 hover:text-white hover:bg-white/15 transition min-h-[36px] min-w-[36px] flex items-center justify-center"
                title={isAr ? "إغلاق النافذة" : "Close Window"}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {showThemePanel && (
            <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95">
              <ThemeGlassCustomizer lang={isAr ? "ar" : "en"} compact showLauncherToggle />
            </div>
          )}

          {/* Accessible Compact View Dropdown Switcher */}
          <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <label htmlFor="uas-copilot-pane-select" className="text-[11px] font-black text-slate-500 dark:text-slate-400 shrink-0">
              {isAr ? "النافذة:" : "View:"}
            </label>
            <select name="uas-copilot-pane-select"
              id="uas-copilot-pane-select"
              data-testid="copilot-pane-select"
              value={activePane}
              onChange={(e) => {
                const next = e.target.value as "copilot" | "threads" | "support" | "manual" | "memory" | "archive";
                setActivePane(next);
                if (next === "threads") {
                  setAllThreads(loadAllThreads(currentUser?.id));
                } else if (next === "memory") {
                  void refreshTenantMemories();
                } else if (next === "archive") {
                  void refreshVisionArchive();
                }
              }}
              className="flex-1 min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-black text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            >
              <option value="copilot">{isAr ? "🤖 المساعد الذكي" : "🤖 AI Copilot"}</option>
              <option value="threads">{isAr ? "🗂️ السجلات والأرشيف" : "🗂️ Threads & Archive"}</option>
              <option value="support">{isAr ? "🩺 التشخيص والدعم" : "🩺 Diagnostics & Support"}</option>
              <option value="manual">{isAr ? "📖 دليل المستخدم (7)" : "📖 User Manual (7)"}</option>
              <option value="memory">
                {isAr
                  ? `🧠 ذاكرة المساعد (${memories.filter((m) => m.active).length})`
                  : `🧠 Copilot Memory (${memories.filter((m) => m.active).length})`}
              </option>
              <option value="archive">{isAr ? "🖼️ أرشيف المسح البصري" : "🖼️ Vision Scans Archive"}</option>
            </select>
          </div>

          {/* =============================================================== */}
          {/* PANE 1: AI ERP COPILOT (Voice + Text + Confirmation Cards)     */}
          {/* =============================================================== */}
          {activePane === "copilot" && (
            <>
              {/* Single-Row Collapsible Daily Briefing & Context Actions Dropdown */}
              <div
                data-testid="copilot-executive-briefing-banner"
                className="px-3 py-2 bg-gradient-to-r from-amber-500/10 via-emerald-500/5 to-sky-500/10 border-b border-slate-200 dark:border-slate-800 text-[11px] shrink-0"
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <button
                    type="button"
                    data-testid="copilot-briefing-toggle"
                    onClick={() => setBriefingExpanded((v) => !v)}
                    className="flex items-center gap-1.5 min-w-0 font-black text-slate-800 dark:text-slate-100 hover:text-emerald-700 dark:hover:text-emerald-300 transition text-start"
                  >
                    <Bell className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="truncate">{isAr ? "التنبيهات والملخص" : "Briefing"}</span>
                    <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px]">
                      <Package className="w-3 h-3" />
                      {activeBriefing.counts.lowStockCount}
                    </span>
                    <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px]">
                      <CreditCard className="w-3 h-3" />
                      {activeBriefing.counts.overdueReceivablesCount}
                    </span>
                    {briefingExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    )}
                  </button>

                  <select id={`${formUid}-f2`} name="copilot-context-actions-select"
                    data-testid="copilot-context-actions-select"
                    aria-label={isAr ? "إجراءات السياق والملخص" : "Context & Briefing Actions"}
                    value=""
                    disabled={briefingBusy || busy}
                    onChange={(e) => {
                      const act = e.target.value;
                      if (!act) return;
                      if (act === "analyze_context") {
                        void handleSendPrompt(
                          isAr ? "تحليل الوضع الحالي عبر الأقسام" : "Analyze current workspace briefing"
                        );
                      } else if (act === "speak_briefing") {
                        void speakText(activeBriefing.briefing, "daily-briefing-banner", true);
                      } else if (act === "refresh_briefing") {
                        setBriefingExpanded(true);
                        void refreshExecutiveBriefing(true);
                      } else if (act === "open_active_tab") {
                        onNavigateTab(activeTab);
                      }
                    }}
                    className="max-w-[52%] min-h-[36px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 shrink-0"
                  >
                    <option value="">
                      {isAr ? `⚡ سياق (${activeTab})...` : `⚡ Actions (${activeTab})...`}
                    </option>
                    <option value="analyze_context">
                      {isAr ? "⚡ فحص ذكي للسياق" : "⚡ Analyze Context"}
                    </option>
                    <option value="speak_briefing">
                      {speakingMsgId === "daily-briefing-banner"
                        ? isAr ? "⏹️ إيقاف قراءة الملخص" : "⏹️ Stop Reading"
                        : isAr ? "🔊 استماع لملخص اليوم" : "🔊 Read Briefing Aloud"}
                    </option>
                    <option value="refresh_briefing">
                      {isAr ? "🔄 تحديث ملخص اليوم" : "🔄 Refresh Briefing"}
                    </option>
                    <option value="open_active_tab">
                      {isAr ? `↗ فتح القسم (${activeTab})` : `↗ Jump to (${activeTab})`}
                    </option>
                  </select>
                </div>

                {briefingExpanded && (
                  <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-slate-700/70 space-y-2 max-h-48 overflow-y-auto">
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>{activeBriefing.date}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono">
                        {activeBriefing.modelUsed}
                      </span>
                    </div>
                    <div className="whitespace-pre-line text-[11px] text-slate-700 dark:text-slate-200 leading-relaxed bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-slate-200/70 dark:border-slate-800">
                      {activeBriefing.briefing}
                    </div>

                    {activeBriefing.lowStockAlerts.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10px] font-black text-rose-700 dark:text-rose-300">
                          {isAr ? "📦 تنبيهات انخفاض المخزون:" : "📦 Low-Stock Alerts:"}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {activeBriefing.lowStockAlerts.slice(0, 4).map((al) => (
                            <button
                              key={al.id}
                              type="button"
                              data-testid="copilot-low-stock-alert"
                              onClick={() => {
                                void handleSendPrompt(
                                  isAr ? al.followUpPromptAr : al.followUpPromptEn
                                );
                              }}
                              className="text-start px-2 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-[10px] text-rose-800 dark:text-rose-200 font-bold transition"
                            >
                              {isAr ? al.summaryAr : al.summaryEn}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeBriefing.overdueReceivableAlerts.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10px] font-black text-amber-800 dark:text-amber-300">
                          {isAr ? "💳 المديونيات المتأخرة عن السداد:" : "💳 Overdue Receivables:"}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {activeBriefing.overdueReceivableAlerts.slice(0, 4).map((al) => (
                            <button
                              key={al.id}
                              type="button"
                              data-testid="copilot-overdue-alert"
                              onClick={() => {
                                void handleSendPrompt(
                                  isAr ? al.followUpPromptAr : al.followUpPromptEn
                                );
                              }}
                              className="text-start px-2 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 text-[10px] text-amber-900 dark:text-amber-200 font-bold transition"
                            >
                              {isAr ? al.summaryAr : al.summaryEn}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 sm:p-3.5 space-y-3">
                {/* Quick Actions Dropdown */}
                <div className="flex items-center gap-2">
                  <select id={`${formUid}-f3`} name="copilot-quick-actions-select" aria-label="اختيار قيمة"
                    data-testid="copilot-quick-actions-select"
                    value=""
                    disabled={busy}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) {
                        void handleSendPrompt(val);
                      }
                    }}
                    className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  >
                    <option value="">
                      {isAr ? "⚡ اختر أمراً أو إجراءً سريعاً..." : "⚡ Select a Quick Action / Prompt..."}
                    </option>
                    {quickPrompts.map((qp, idx) => (
                      <option key={idx} value={qp}>
                        {qp}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Messages */}
                {displayedMessages.map((msg, __idx0) => (
                  <div
                    key={msg.id}
                    className={`group relative flex flex-col ${msg.role === "user" ? "items-end" : "items-start"
                      }`}
                  >
                    <div
                      className={`relative max-w-[94%] rounded-2xl p-3 text-xs space-y-2 ${msg.role === "user"
                        ? "bg-emerald-600 text-white rounded-br-none"
                        : "bg-slate-100 dark:bg-slate-800/90 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-bl-none"
                        }`}
                    >
                      {/* Bubble Action Bar: Edit (user) & Delete */}
                      <div
                        className={`absolute -top-3 ${msg.role === "user" ? "left-2" : "right-2"
                          } flex items-center gap-1 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity z-10`}
                      >
                        {msg.role === "user" && editingMessageId !== msg.id && (
                          <button
                            type="button"
                            data-testid={`edit-msg-${msg.id}`}
                            onClick={() => {
                              setEditingMessageId(msg.id);
                              setEditingText(msg.text);
                            }}
                            className="p-1 rounded-lg bg-slate-900/90 hover:bg-slate-900 text-slate-200 hover:text-white border border-slate-700/60 shadow-md transition"
                            title={isAr ? "تعديل وإعادة تشغيل" : "Edit & Re-run"}
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        )}
                        {(msg.id !== "welcome-1" || displayedMessages.length > 1) && (
                          <button
                            type="button"
                            data-testid={`delete-msg-${msg.id}`}
                            onClick={() => handleDeleteMessage(msg.id)}
                            className="p-1 rounded-lg bg-slate-900/90 hover:bg-rose-700 text-slate-200 hover:text-white border border-slate-700/60 shadow-md transition"
                            title={isAr ? "حذف" : "Delete"}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      {editingMessageId === msg.id ? (
                        <div className="space-y-2 pt-1 w-full">
                          <textarea id={`${formUid}-f4-${__idx0}`} name={`textarea_field_4_${__idx0}`} aria-label="إدخال نص"
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            rows={2}
                            autoFocus
                            className="w-full rounded-xl bg-emerald-700/80 text-white border border-emerald-400/50 p-2 text-xs focus:outline-none focus:ring-1 focus:ring-white font-sans"
                          />
                          <div className="flex items-center gap-1.5 justify-end">
                            <button
                              type="button"
                              onClick={() => setEditingMessageId(null)}
                              className="px-2 py-1 rounded-lg bg-black/20 hover:bg-black/40 text-white text-[10px] font-bold"
                            >
                              {isAr ? "إلغاء" : "Cancel"}
                            </button>
                            <button
                              type="button"
                              data-testid="ai-save-edit-btn"
                              onClick={() => handleSaveEditMessage(msg.id)}
                              className="px-2.5 py-1 rounded-lg bg-white text-emerald-800 hover:bg-emerald-50 text-[10px] font-black flex items-center gap-1 shadow-sm"
                            >
                              <Check className="w-3 h-3" />
                              <span>{isAr ? "تعديل وإعادة تشغيل" : "Edit & Re-run"}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {msg.role === "assistant" && (
                            <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                              <div className="flex items-center gap-1.5">
                                {msg.modelUsed && (
                                  <span
                                    data-testid={`msg-model-badge-${msg.id}`}
                                    className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/70 text-slate-700 dark:text-slate-200"
                                  >
                                    {msg.modelUsed}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                data-testid={`msg-speak-btn-${msg.id}`}
                                onClick={() => void speakText(msg.text, msg.id, true)}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-sans text-[10px] font-bold transition ${speakingMsgId === msg.id
                                  ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                                  : "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                                  }`}
                                title={
                                  speakingMsgId === msg.id
                                    ? isAr ? "إيقاف القراءة الصوتية" : "Stop Audio"
                                    : isAr ? "استماع بصوت Gemini الطبيعي" : "Listen with Gemini Voice"
                                }
                              >
                                {speakingMsgId === msg.id ? (
                                  <VolumeX className="w-3 h-3" />
                                ) : (
                                  <Volume2 className="w-3 h-3" />
                                )}
                                <span>
                                  {audioLoadingMsgId === msg.id
                                    ? isAr ? "جاري التوليد..." : "Loading..."
                                    : speakingMsgId === msg.id
                                      ? speakingProgress && speakingProgress.total > 1
                                        ? isAr
                                          ? `إيقاف (${speakingProgress.current}/${speakingProgress.total})`
                                          : `Stop (${speakingProgress.current}/${speakingProgress.total})`
                                        : isAr
                                          ? "إيقاف"
                                          : "Stop"
                                      : isAr
                                        ? "استماع"
                                        : "Listen"}
                                </span>
                              </button>
                              {speechNotice && speechNotice.msgId === msg.id && (
                                <span
                                  role="status"
                                  data-testid={`msg-speech-notice-${msg.id}`}
                                  className="font-sans text-[10px] text-amber-700 dark:text-amber-300"
                                >
                                  {speechNotice.text}
                                </span>
                              )}
                            </div>
                          )}
                          {msg.imagePreviewUrl && (
                            <div className="mb-1.5">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={msg.imagePreviewUrl}
                                alt={msg.imageFileName || "Attached receipt or commercial document"}
                                className="max-h-40 max-w-full rounded-xl border border-white/25 object-cover shadow-sm"
                              />
                              {msg.imageFileName && (
                                <div className="text-[10px] opacity-80 mt-0.5 font-mono truncate">
                                  📷 {msg.imageFileName}
                                </div>
                              )}
                            </div>
                          )}
                          <div dir="auto" style={{ unicodeBidi: "plaintext" }}>
                            {renderCopilotMarkdown(msg.text)}
                          </div>
                        </div>
                      )}

                      {/* Vision Extraction Confidence & Arithmetic Discrepancy Badges */}
                      {msg.visionExtraction && (
                        <div
                          data-testid={`vision-badges-${msg.id}`}
                          className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px]"
                        >
                          <span className="px-2 py-0.5 rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-500/25">
                            {isAr
                              ? `ثقة القراءة: ${Math.round(msg.visionExtraction.confidence * 100)}%`
                              : `Confidence: ${Math.round(msg.visionExtraction.confidence * 100)}%`}
                          </span>
                          {msg.visionExtraction.escalatedToReasoningModel && (
                            <span className="px-2 py-0.5 rounded-lg bg-purple-500/15 text-purple-700 dark:text-purple-300 font-bold border border-purple-500/25">
                              {isAr ? "تحقق متعمق (Argon)" : "Deep Verify (Argon)"}
                            </span>
                          )}
                          {msg.visionExtraction.arithmeticMismatch && (
                            <span className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold border border-rose-500/30 w-full">
                              {isAr
                                ? msg.visionExtraction.discrepancyNoteAr ||
                                "⚠️ عدم تطابق حسابي بين مجموع البنود والإجمالي"
                                : msg.visionExtraction.discrepancyNoteEn ||
                                "⚠️ Arithmetic mismatch between items sum and total"}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Collapsible Reasoning / Execution Trace */}
                      {(msg.executionTrace || (msg.reasoningTrace && msg.reasoningTrace.length > 0)) && (
                        <div className="pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                          <button
                            type="button"
                            data-testid={`toggle-trace-${msg.id}`}
                            onClick={() =>
                              setExpandedTraces((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }))
                            }
                            className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 hover:underline"
                          >
                            {expandedTraces[msg.id] ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                            <span>
                              {isAr
                                ? `تتبع الاستدلال والتنفيذ (${msg.executionTrace?.subagentLabelAr || msg.tierUsed || "tier3"})`
                                : `Reasoning / Execution Trace (${msg.executionTrace?.subagentLabelEn || msg.tierUsed || "tier3"})`}
                            </span>
                          </button>

                          {expandedTraces[msg.id] && (
                            <div
                              data-testid={`reasoning-trace-content-${msg.id}`}
                              className="mt-1.5 space-y-1.5 p-2.5 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-[10px]"
                            >
                              {msg.executionTrace && (
                                <div className="space-y-0.5 font-mono text-slate-600 dark:text-slate-300 border-b border-slate-100 dark:border-slate-800 pb-1.5">
                                  <div>Intent: {msg.executionTrace.intent}</div>
                                  <div>Subagent: {isAr ? msg.executionTrace.subagentLabelAr : msg.executionTrace.subagentLabelEn}</div>
                                  <div>Target: {msg.executionTrace.targetRouteOrModal}</div>
                                  <div>Safety: {msg.executionTrace.safetyTier}</div>
                                  <div>Identity: {msg.executionTrace.identityScope}</div>
                                  <div>Workspace: {msg.executionTrace.workspaceScope}</div>
                                </div>
                              )}
                              {msg.reasoningTrace?.map((st) => (
                                <div key={st.step} className="space-y-0.5 border-b border-slate-100 dark:border-slate-800 last:border-0 pb-1">
                                  <div className="font-black text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                                    <Cpu className="w-3 h-3 shrink-0" />
                                    <span>{isAr ? st.titleAr : st.titleEn}</span>
                                  </div>
                                  <div className="text-slate-600 dark:text-slate-400 font-mono break-words ps-4">
                                    {isAr ? st.detailAr : st.detailEn}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Learned & Saved Pill with 1-Click Undo */}
                      {msg.learnedEvents && msg.learnedEvents.length > 0 && (
                        <div
                          data-testid={`learned-memory-pill-${msg.id}`}
                          className="mt-1.5 space-y-1"
                        >
                          {msg.learnedEvents.map((ev) => (
                            <div
                              key={`${ev.action}-${ev.entry.id}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[10px]"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <Brain className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <div className="truncate">
                                  <span className="font-black text-emerald-700 dark:text-emerald-300 me-1">
                                    {ev.action === "forgotten"
                                      ? isAr
                                        ? "تم النسيان:"
                                        : "Forgotten:"
                                      : isAr
                                        ? "تم التعلم والحفظ:"
                                        : "Learned & Saved:"}
                                  </span>
                                  <span className="text-slate-700 dark:text-slate-200">
                                    {ev.entry.content}
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleUndoLearnedEvent(msg.id, ev)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 font-bold shrink-0 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                title={isAr ? "تراجع عن هذا الحفظ" : "Undo learned rule"}
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>{isAr ? "تراجع" : "Undo"}</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Mandatory Financial Confirmation Preview Card */}
                      {msg.confirmationCard && (
                        <div
                          data-testid="ai-confirmation-preview-card"
                          className="mt-2 p-3 rounded-2xl bg-white dark:bg-slate-900 border-2 border-amber-400/80 dark:border-amber-500/60 space-y-2.5 text-slate-900 dark:text-slate-100 shadow-sm"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
                            <div className="font-black text-xs text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                              <ShieldCheck className="w-4 h-4 shrink-0" />
                              <span>
                                {isAr
                                  ? msg.confirmationCard.titleAr
                                  : msg.confirmationCard.titleEn}
                              </span>
                            </div>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                              {isAr ? "متوازن ✓" : "BALANCED ✓"}
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            <span className="font-bold">{isAr ? "البيان:" : "Narration:"}</span>{" "}
                            {isAr
                              ? msg.confirmationCard.narrationAr
                              : msg.confirmationCard.narrationEn}{" "}
                            • <span className="font-mono">{msg.confirmationCard.date}</span>
                          </div>

                          {/* Archived Vision Document Link & Thumbnail */}
                          {msg.confirmationCard.sourceAttachment && (
                            <div
                              data-testid="card-source-attachment-preview"
                              className="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-[10px]"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={msg.confirmationCard.sourceAttachment.attachmentUrl}
                                  alt={msg.confirmationCard.sourceAttachment.fileName}
                                  className="w-9 h-9 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                    {msg.confirmationCard.sourceAttachment.fileName}
                                  </div>
                                  <div className="text-slate-500 font-mono truncate">
                                    {msg.confirmationCard.sourceAttachment.attachmentId}
                                  </div>
                                </div>
                              </div>
                              <a
                                href={msg.confirmationCard.sourceAttachment.attachmentUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 font-bold shrink-0"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>{isAr ? "عرض المستند" : "View Image"}</span>
                              </a>
                            </div>
                          )}

                          {/* Cross-Section Pre-Flight Checks & Warnings */}
                          {msg.confirmationCard.preFlightChecks &&
                            msg.confirmationCard.preFlightChecks.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {msg.confirmationCard.preFlightChecks.map((chk) => (
                                  <span
                                    key={chk.key}
                                    className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${chk.status === "blocked"
                                      ? "bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300"
                                      : chk.status === "warning"
                                        ? "bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300"
                                        : "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                                      }`}
                                  >
                                    {isAr ? chk.labelAr : chk.labelEn}
                                  </span>
                                ))}
                              </div>
                            )}

                          {/* Card Content: Master Records vs Financial Journal Tables */}
                          {msg.confirmationCard.operationType === "CREATE_CUSTOMER" ? (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1.5">
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "اسم العميل:" : "Customer Name:"}</span>
                                <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                  {msg.confirmationCard.partyName || String(msg.confirmationCard.executionPayload?.name || "")}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "رقم الهاتف:" : "Phone:"}</span>
                                <span className="font-mono">
                                  {String(msg.confirmationCard.executionPayload?.phone || (isAr ? "غير محدد" : "N/A"))}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "الحد الائتماني:" : "Credit Limit:"}</span>
                                <span className="font-mono font-bold">
                                  {Number(msg.confirmationCard.executionPayload?.creditLimit || 0).toLocaleString()} YER
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "حساب الأستاذ العام:" : "GL Account:"}</span>
                                <span className="font-mono text-emerald-600 font-bold">
                                  1121xx (توليد حساب فرعي بالجيل السادس)
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "مركز التكلفة:" : "Cost Center:"}</span>
                                <span className="font-mono text-amber-600 font-bold">
                                  {msg.confirmationCard.costCenterId || (isAr ? "CC-CUST-... (توليد آلي)" : "CC-CUST-... (Auto)")}
                                </span>
                              </div>
                            </div>
                          ) : msg.confirmationCard.operationType === "CREATE_VENDOR" ? (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1.5">
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "اسم المورد:" : "Supplier Name:"}</span>
                                <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                  {msg.confirmationCard.partyName || String(msg.confirmationCard.executionPayload?.nameAr || "")}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "رقم الهاتف:" : "Phone:"}</span>
                                <span className="font-mono">
                                  {String(msg.confirmationCard.executionPayload?.phone || "777000000")}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "حساب الأستاذ العام:" : "GL Account:"}</span>
                                <span className="font-mono text-emerald-600 font-bold">
                                  2111xx (توليد حساب فرعي بالجيل السادس)
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "مركز التكلفة:" : "Cost Center:"}</span>
                                <span className="font-mono text-amber-600 font-bold">
                                  {msg.confirmationCard.costCenterId || (isAr ? "CC-VND-... (توليد آلي)" : "CC-VND-... (Auto)")}
                                </span>
                              </div>
                            </div>
                          ) : msg.confirmationCard.operationType === "CREATE_PROJECT" ? (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1.5">
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "اسم المشروع:" : "Project Name:"}</span>
                                <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                  {msg.confirmationCard.partyName || String(msg.confirmationCard.executionPayload?.name || "")}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "الموازنة المقدرة:" : "Budget Total:"}</span>
                                <span className="font-mono font-bold text-emerald-600">
                                  {Number(msg.confirmationCard.totalDebit || msg.confirmationCard.executionPayload?.budgetTotal || 0).toLocaleString()} YER
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">
                                  {isAr ? "الدورات التشغيلية:" : "Operational Cycles:"}
                                </span>
                                <span className="font-mono">
                                  {String(msg.confirmationCard.executionPayload?.plannedHarvests || 1)} دورات
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "مركز التكلفة والربط:" : "Cost Center:"}</span>
                                <span className="font-mono text-amber-600 font-bold">
                                  {msg.confirmationCard.costCenterId || (isAr ? "CC-PRJ-... (توليد آلي)" : "CC-PRJ-... (Auto)")}
                                </span>
                              </div>
                            </div>
                          ) : msg.confirmationCard.operationType === "EXPORT_CLIENT_REPORT" ? (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] space-y-1.5">
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "العميل المستهدف:" : "Client Target:"}</span>
                                <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                  {msg.confirmationCard.partyName || (isAr ? "كافة العملاء" : "All Clients")}
                                </span>
                              </div>
                              <div className="flex justify-between items-center">
                                <span className="text-slate-500">{isAr ? "تفاصيل كل عملية بيع:" : "Per-Sale Details:"}</span>
                                <span className="font-bold text-emerald-600">
                                  {msg.confirmationCard.executionPayload?.includeSaleDetails !== false
                                    ? isAr ? "مضمّنة بالكامل (الأصناف والأسعار) ✅" : "Included Itemized ✅"
                                    : isAr ? "ملخص إجمالي فقط 📊" : "Summary Totals Only 📊"}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <>
                              {/* 5-Dimension Accounting Resolution Summary */}
                              <div className="grid grid-cols-2 gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 text-[10px]">
                                <div>
                                  <span className="text-slate-400">{isAr ? "مركز التكلفة:" : "Cost Center:"}</span>{" "}
                                  <span className="font-bold text-slate-700 dark:text-slate-200">
                                    {msg.confirmationCard.costCenterId || (isAr ? "CC-MAIN (الرئيسي)" : "CC-MAIN (Default)")}
                                  </span>
                                </div>
                                <div>
                                  <span className="text-slate-400">{isAr ? "العملة والصرف:" : "Currency & FX:"}</span>{" "}
                                  <span className="font-bold text-slate-700 dark:text-slate-200">
                                    {msg.confirmationCard.currency || "YER"}{" "}
                                    {msg.confirmationCard.exchangeRate && msg.confirmationCard.exchangeRate !== 1
                                      ? `(1 = ${msg.confirmationCard.exchangeRate} YER)`
                                      : ""}
                                  </span>
                                </div>
                                <div>
                                  <span className="text-slate-400">{isAr ? "الحسابات (الجيل 6):" : "Gen-6 Accounts:"}</span>{" "}
                                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                    {msg.confirmationCard.lines.map((l) => l.accountCode).join(", ")}
                                  </span>
                                </div>
                                <div>
                                  <span className="text-slate-400">{isAr ? "بوابة الاعتماد:" : "Approval Gate:"}</span>{" "}
                                  <span className="font-bold text-amber-600 dark:text-amber-400">
                                    {isAr ? "جاهز للترحيل / مسودة" : "Verified / Ready"}
                                  </span>
                                </div>
                              </div>

                              {/* Debit / Credit Table */}
                              {msg.confirmationCard.lines.length > 0 && (
                                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                                  <table className="w-full text-[11px]">
                                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                      <tr>
                                        <th className="p-1.5 text-start">{isAr ? "الحساب" : "Account"}</th>
                                        <th className="p-1.5 text-end">{isAr ? "مدين (Dr)" : "Debit"}</th>
                                        <th className="p-1.5 text-end">{isAr ? "دائن (Cr)" : "Credit"}</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                      {msg.confirmationCard.lines.map((line, i) => (
                                        <tr key={i}>
                                          <td className="p-1.5 font-bold">
                                            <span className="font-mono text-emerald-600">
                                              {line.accountCode}
                                            </span>{" "}
                                            — {isAr ? line.accountNameAr : line.accountNameEn}
                                          </td>
                                          <td className="p-1.5 text-end font-mono font-bold text-sky-700 dark:text-sky-300">
                                            {line.debit > 0 ? line.debit.toLocaleString() : "—"}
                                          </td>
                                          <td className="p-1.5 text-end font-mono font-bold text-amber-700 dark:text-amber-300">
                                            {line.credit > 0 ? line.credit.toLocaleString() : "—"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                    <tfoot className="bg-slate-50 dark:bg-slate-800/60 font-black">
                                      <tr>
                                        <td className="p-1.5">{isAr ? "الإجمالي" : "Total"}</td>
                                        <td className="p-1.5 text-end font-mono">
                                          {msg.confirmationCard.totalDebit.toLocaleString()}{" "}
                                          {msg.confirmationCard.currency}
                                        </td>
                                        <td className="p-1.5 text-end font-mono">
                                          {msg.confirmationCard.totalCredit.toLocaleString()}{" "}
                                          {msg.confirmationCard.currency}
                                        </td>
                                      </tr>
                                    </tfoot>
                                  </table>
                                </div>
                              )}
                            </>
                          )}

                          {msg.dismissed ? (
                            <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-[11px] font-bold flex items-center gap-1.5">
                              <Ban className="w-4 h-4 shrink-0 text-slate-400" />
                              <span>
                                {isAr
                                  ? "🚫 تم تجاهل هذا الاقتراح المحاسبي دون ترحيل."
                                  : "🚫 Accounting proposal dismissed without posting."}
                              </span>
                            </div>
                          ) : msg.confirmedResult?.executed ? (
                            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-[11px] font-bold space-y-1">
                              <div className="flex items-center gap-1.5">
                                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                                <span>{msg.confirmedResult.summary}</span>
                              </div>
                              {msg.confirmedResult.sourceAttachment && (
                                <div className="flex items-center justify-between gap-2 pt-1 border-t border-emerald-200/60 dark:border-emerald-800/60 text-[10px]">
                                  <span>
                                    {isAr
                                      ? `📎 تم أرشفة وربط الصورة بالسجل (${msg.confirmedResult.entryNumber})`
                                      : `📎 Source image archived & linked to record (${msg.confirmedResult.entryNumber})`}
                                  </span>
                                  <a
                                    href={msg.confirmedResult.sourceAttachment.attachmentUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 underline font-mono"
                                  >
                                    {msg.confirmedResult.sourceAttachment.attachmentId}
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex flex-col sm:flex-row gap-2 pt-1">
                              <button
                                type="button"
                                data-testid="ai-confirm-execute-btn"
                                disabled={confirmingId === msg.id}
                                onClick={() =>
                                  handleConfirmAndExecute(msg.id, msg.confirmationCard!)
                                }
                                className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>
                                  {confirmingId === msg.id
                                    ? isAr
                                      ? "جاري التنفيذ..."
                                      : "Processing..."
                                    : msg.confirmationCard.operationType === "EXPORT_CLIENT_REPORT"
                                      ? isAr ? "فتح كشف الحساب والطباعة" : "Open Statement & Print"
                                      : isAr
                                        ? msg.confirmationCard.confirmButtonLabelAr || "تنفيذ وترحيل"
                                        : msg.confirmationCard.confirmButtonLabelEn || "Execute & Post"}
                                </span>
                              </button>

                              {!["CREATE_CUSTOMER", "CREATE_VENDOR", "CREATE_PROJECT", "EXPORT_CLIENT_REPORT"].includes(
                                msg.confirmationCard.operationType
                              ) && (
                                  <button
                                    type="button"
                                    data-testid="ai-save-draft-btn"
                                    disabled={confirmingId === msg.id}
                                    onClick={() =>
                                      handleSaveAsDraft(msg.id, msg.confirmationCard!)
                                    }
                                    className="py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
                                    title={isAr ? "حفظ كمسودة عمل لمراجعتها لاحقاً" : "Save as workspace draft"}
                                  >
                                    <FileText className="w-3.5 h-3.5" />
                                    <span>{isAr ? "حفظ كمسودة" : "Save Draft"}</span>
                                  </button>
                                )}

                              <button
                                type="button"
                                data-testid="ai-dismiss-btn"
                                disabled={confirmingId === msg.id}
                                onClick={() => handleDismissAction(msg.id)}
                                className="py-2 px-3 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs shadow-sm flex items-center justify-center gap-1.5 transition"
                                title={isAr ? "تجاهل" : "Dismiss"}
                              >
                                <Ban className="w-3.5 h-3.5 text-slate-400" />
                                <span>{isAr ? "تجاهل" : "Dismiss"}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Deep-Link Action Buttons */}
                      {(msg.navigationTab || msg.openLicenseModal) && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {msg.navigationTab && (
                            <button
                              type="button"
                              onClick={() => onNavigateTab(msg.navigationTab!)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] hover:bg-emerald-500/25 transition"
                            >
                              <ArrowUpRight className="w-3 h-3" />
                              <span>
                                {isAr
                                  ? `فتح القسم (${msg.navigationTab})`
                                  : `Open Module (${msg.navigationTab})`}
                              </span>
                            </button>
                          )}
                          {msg.openLicenseModal && (
                            <button
                              type="button"
                              onClick={onOpenLicenseModal}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold text-[11px] hover:bg-amber-500/25 transition"
                            >
                              <KeyRound className="w-3 h-3" />
                              <span>
                                {isAr
                                  ? "إدارة الترخيص والمقاعد"
                                  : "Manage License & Seats"}
                              </span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Interactive Clarification Card */}
                      {msg.clarificationPrompt && (
                        <div
                          data-testid="ai-clarification-card"
                          className="mt-2 p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-600/50 space-y-2 text-slate-900 dark:text-slate-100"
                        >
                          <div className="flex items-center gap-1.5 text-xs font-black text-amber-800 dark:text-amber-300">
                            <HelpCircle className="w-4 h-4 shrink-0" />
                            <span>
                              {isAr
                                ? msg.clarificationPrompt.questionAr
                                : msg.clarificationPrompt.questionEn}
                            </span>
                          </div>
                          {msg.clarificationPrompt.quickOptions &&
                            msg.clarificationPrompt.quickOptions.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {msg.clarificationPrompt.quickOptions.map((opt, i) => (
                                  <button
                                    key={i}
                                    type="button"
                                    data-testid={`clarification-option-${i}`}
                                    onClick={() => handleSendPrompt(opt.promptFill)}
                                    className="px-2.5 py-1 rounded-xl bg-white dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-xs font-bold border border-amber-200 dark:border-amber-700/60 shadow-sm transition"
                                  >
                                    {isAr ? opt.labelAr : opt.labelEn}
                                  </button>
                                ))}
                              </div>
                            )}
                        </div>
                      )}

                      {/* Escalation Card (Company Admin & UAS Support) */}
                      {msg.escalationCard && (
                        <div
                          data-testid="ai-escalation-card"
                          className="mt-2.5 p-3.5 rounded-2xl bg-gradient-to-br from-rose-50 to-orange-50 dark:from-rose-950/40 dark:to-orange-950/30 border-2 border-rose-400/80 dark:border-rose-500/60 space-y-3 text-slate-900 dark:text-slate-100 shadow-sm"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-rose-200 dark:border-rose-800/60 pb-2">
                            <div className="flex items-center gap-1.5 font-black text-xs text-rose-700 dark:text-rose-300">
                              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                              <span>{isAr ? "بطاقة تصعيد ومراجعة إدارية" : "Administrative Escalation Card"}</span>
                            </div>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-black bg-rose-500/15 text-rose-700 dark:text-rose-300">
                              {msg.escalationCard.reasonCode}
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
                            <span className="font-bold text-rose-600 dark:text-rose-400">
                              {isAr ? "سبب التوقف:" : "Block Reason:"}
                            </span>{" "}
                            {isAr ? msg.escalationCard.reasonAr : msg.escalationCard.reasonEn}
                            {msg.escalationCard.moduleTab && (
                              <span className="block mt-0.5 text-slate-500 text-[10px]">
                                {isAr ? "القسم المعني:" : "Module Tab:"} <code className="font-mono bg-white/70 dark:bg-black/30 px-1 py-0.5 rounded">{msg.escalationCard.moduleTab}</code>
                              </span>
                            )}
                          </div>

                          {/* Admin & Support Contacts */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                            {/* Company Admin */}
                            <div className="p-2 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-900/40 space-y-1">
                              <div className="font-bold text-[10px] text-slate-500 flex items-center gap-1">
                                <ShieldAlert className="w-3 h-3 text-amber-500" />
                                <span>{isAr ? "مسؤول المنشأة المعتمد:" : "Company Admin:"}</span>
                              </div>
                              <div className="font-black text-xs truncate">
                                {msg.escalationCard.adminContact.name || (isAr ? "مدير النظام" : "System Admin")}
                              </div>
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {msg.escalationCard.adminContact.phone && (
                                  <a
                                    href={`tel:${msg.escalationCard.adminContact.phone}`}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"
                                  >
                                    <Phone className="w-2.5 h-2.5" />
                                    <span>{msg.escalationCard.adminContact.phone}</span>
                                  </a>
                                )}
                                {msg.escalationCard.adminContact.whatsApp && (
                                  <a
                                    href={`https://wa.me/${msg.escalationCard.adminContact.whatsApp.replace(/[^0-9]/g, "")}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-green-500/10 hover:bg-green-500/20 text-green-700 dark:text-green-300 text-[10px] font-bold"
                                  >
                                    <MessageSquare className="w-2.5 h-2.5" />
                                    <span>إشعار مباشر</span>
                                  </a>
                                )}
                              </div>
                            </div>

                            {/* UAS Technical Support */}
                            <div className="p-2 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-900/40 space-y-1">
                              <div className="font-bold text-[10px] text-slate-500 flex items-center gap-1">
                                <Headphones className="w-3 h-3 text-sky-500" />
                                <span>{isAr ? "الدعم الفني المعتمد (UAS Support):" : "UAS Technical Support:"}</span>
                              </div>
                              <div className="font-black text-xs truncate">
                                {msg.escalationCard.supportContact.hotline}
                              </div>
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                <a
                                  href={`mailto:${msg.escalationCard.supportContact.email}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-[10px] font-bold"
                                >
                                  <Mail className="w-2.5 h-2.5" />
                                  <span>{msg.escalationCard.supportContact.email}</span>
                                </a>
                                <a
                                  href={msg.escalationCard.supportContact.portalUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold"
                                >
                                  <ExternalLink className="w-2.5 h-2.5" />
                                  <span>{isAr ? "بوابة الدعم" : "Portal"}</span>
                                </a>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Citations & Navigation Links Dropdown */}
                      {msg.citations && msg.citations.length > 0 && (
                        <div className="pt-1.5">
                          <select id={`${formUid}-f5-${__idx0}`} name={`select_field_5_${__idx0}`} aria-label="اختيار قيمة"
                            data-testid={`copilot-citations-select-${msg.id}`}
                            value=""
                            onChange={(e) => {
                              const nextTab = e.target.value as TabId;
                              if (nextTab) {
                                onNavigateTab(nextTab);
                              }
                            }}
                            className="w-full min-h-[38px] rounded-xl bg-teal-500/10 border border-teal-500/25 px-2.5 py-1 text-[11px] font-bold text-teal-800 dark:text-teal-200 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                          >
                            <option value="">
                              {isAr
                                ? `🔗 المراجع والروابط (${msg.citations.length}) — اختر للانتقال`
                                : `🔗 Citations & Links (${msg.citations.length}) — Select to navigate`}
                            </option>
                            {msg.citations.map((c, i) => (
                              <option key={i} value={c.tab}>
                                ↗ {isAr ? c.labelAr : c.labelEn}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {/* Clickable Action Chips & Context-Grounded Follow-Up Chips (Latest Assistant Reply) */}
                      {msg.role === "assistant" &&
                        !busy &&
                        __idx0 === displayedMessages.length - 1 && (
                          <div className="pt-2 space-y-1.5">
                            {((msg.actionChips && msg.actionChips.length > 0)
                              ? msg.actionChips
                              : contextActionChips
                            ).length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {((msg.actionChips && msg.actionChips.length > 0)
                                    ? msg.actionChips
                                    : contextActionChips
                                  )
                                    .slice(0, 3)
                                    .map((ac) => (
                                      <button
                                        key={ac.id}
                                        type="button"
                                        onClick={() => {
                                          if (ac.kind === "open_screen" && ac.targetTab) {
                                            onNavigateTab(ac.targetTab);
                                            onToast(
                                              isAr
                                                ? `تم فتح شاشة: ${ac.labelAr}`
                                                : `Opened screen: ${ac.labelEn}`
                                            );
                                            return;
                                          }
                                          const promptText = isAr
                                            ? ac.promptAr || ac.labelAr
                                            : ac.promptEn || ac.labelEn;
                                          void handleSendPrompt(
                                            promptText,
                                            undefined,
                                            undefined,
                                            ac.kind === "next_step" ? "teacher_ai" : undefined
                                          );
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black bg-slate-900 dark:bg-emerald-600 text-white hover:bg-emerald-700 transition"
                                      >
                                        <Compass className="w-3 h-3" />
                                        <span>{isAr ? ac.labelAr : ac.labelEn}</span>
                                      </button>
                                    ))}
                                </div>
                              )}

                            {((msg.followUpChips && msg.followUpChips.length > 0)
                              ? msg.followUpChips
                              : contextFollowUpChips
                            ).length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {((msg.followUpChips && msg.followUpChips.length > 0)
                                    ? msg.followUpChips
                                    : contextFollowUpChips
                                  )
                                    .slice(0, 3)
                                    .map((chip, chipIdx) => (
                                      <button
                                        key={chipIdx}
                                        type="button"
                                        onClick={() => {
                                          if (chip.accentSwitch) handleSelectAccent(chip.accentSwitch);
                                          void handleSendPrompt(
                                            isAr ? chip.promptAr : chip.promptEn,
                                            undefined,
                                            undefined,
                                            chip.subagent
                                          );
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 transition"
                                      >
                                        <Sparkles className="w-2.5 h-2.5 opacity-80" />
                                        <span>{isAr ? chip.labelAr : chip.labelEn}</span>
                                      </button>
                                    ))}
                                </div>
                              )}
                          </div>
                        )}
                    </div>
                  </div>
                ))}
                {busy && (
                  <div
                    data-testid="uas-ai-thinking-indicator"
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 animate-pulse" />
                    <span className="inline-flex gap-1" aria-hidden="true">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "0ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "150ms" }} />
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" style={{ animationDelay: "300ms" }} />
                    </span>
                    <span>{isAr ? "يفكّر ويكتب الرد..." : "Thinking..."}</span>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Editable Document & Image Extraction Draft Card */}
              {pendingDocDraft && (
                <div className="mx-3 mb-2 p-3 rounded-2xl border-2 border-indigo-400/70 bg-indigo-50/70 dark:bg-indigo-950/30 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-black text-indigo-800 dark:text-indigo-200 flex items-center gap-1.5">
                      <FileText className="w-4 h-4" />
                      <span>
                        {isAr ? "معاينة وتعديل المستند المستخرج" : "Extracted Document Draft"} (
                        {Math.round(pendingDocDraft.confidence * 100)}%)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingDocDraft(null)}
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {pendingDocDraft.warnings.length > 0 && (
                    <div className="space-y-1">
                      {pendingDocDraft.warnings.map((w, idx) => (
                        <div
                          key={idx}
                          className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1.5 ${w.severity === "error"
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
                            }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>{isAr ? w.messageAr : w.messageEn}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <input id={`${formUid}-f6`} name="text_field_6" aria-label={isAr ? "اسم المورد / العميل" : "Vendor / Customer"}
                      type="text"
                      value={pendingDocDraft.partyName}
                      onChange={(e) =>
                        updatePendingDraft((d) => ({ ...d, partyName: e.target.value }))
                      }
                      placeholder={isAr ? "اسم المورد / العميل" : "Vendor / Customer"}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                    />
                    <input id={`${formUid}-f7`} name="date_field_7" aria-label="اختيار التاريخ"
                      type="date"
                      value={pendingDocDraft.date}
                      onChange={(e) => updatePendingDraft((d) => ({ ...d, date: e.target.value }))}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
                    />
                    <input id={`${formUid}-f8`} name="text_field_8" aria-label={isAr ? "رقم المرجع / الفاتورة" : "Reference #"}
                      type="text"
                      value={pendingDocDraft.reference}
                      onChange={(e) =>
                        updatePendingDraft((d) => ({ ...d, reference: e.target.value }))
                      }
                      placeholder={isAr ? "رقم المرجع / الفاتورة" : "Reference #"}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
                    />
                    <select id={`${formUid}-f9`} name="select_field_9" aria-label="اختيار قيمة"
                      value={pendingDocDraft.currency}
                      onChange={(e) =>
                        updatePendingDraft((d) => ({ ...d, currency: e.target.value }))
                      }
                      className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-bold"
                    >
                      <option value="YER">YER</option>
                      <option value="SAR">SAR</option>
                      <option value="USD">USD</option>
                    </select>
                  </div>

                  {/* Editable GL Lines */}
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {pendingDocDraft.lines.map((ln, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1 text-[10px]">
                        <input id={`${formUid}-f10-${idx}`} name={`text_field_10_${idx}`} aria-label="حقل إدخال"
                          type="text"
                          value={ln.accountCode}
                          onChange={(e) =>
                            updatePendingDraft((d) => ({
                              ...d,
                              lines: d.lines.map((x, j) =>
                                j === idx ? { ...x, accountCode: e.target.value } : x
                              ),
                            }))
                          }
                          className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 font-mono font-bold"
                        />
                        <input id={`${formUid}-f11-${idx}`} name={`number_field_11_${idx}`} aria-label="Dr"
                          type="number"
                          value={ln.debit}
                          onChange={(e) =>
                            updatePendingDraft((d) => ({
                              ...d,
                              lines: d.lines.map((x, j) =>
                                j === idx ? { ...x, debit: Number(e.target.value) || 0 } : x
                              ),
                            }))
                          }
                          placeholder="Dr"
                          className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 font-mono"
                        />
                        <input id={`${formUid}-f12-${idx}`} name={`number_field_12_${idx}`} aria-label="Cr"
                          type="number"
                          value={ln.credit}
                          onChange={(e) =>
                            updatePendingDraft((d) => ({
                              ...d,
                              lines: d.lines.map((x, j) =>
                                j === idx ? { ...x, credit: Number(e.target.value) || 0 } : x
                              ),
                            }))
                          }
                          placeholder="Cr"
                          className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updatePendingDraft((d) => ({
                              ...d,
                              lines: d.lines.filter((_, j) => j !== idx),
                            }))
                          }
                          className="col-span-1 text-rose-500 font-bold"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="ai-doc-confirm-post-btn"
                      disabled={
                        docPostBusy ||
                        pendingDocDraft.warnings.some((w) => w.severity === "error")
                      }
                      onClick={() => void handleConfirmPostExtractedDraft()}
                      className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        {docPostBusy
                          ? isAr
                            ? "جاري الترحيل..."
                            : "Posting..."
                          : isAr
                            ? "تأكيد الترحيل"
                            : "Confirm Post"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDocDraft(null)}
                      className="py-2 px-3 rounded-xl border border-slate-300 dark:border-slate-700 font-bold text-xs"
                    >
                      {isAr ? "إلغاء" : "Cancel"}
                    </button>
                  </div>
                </div>
              )}

              {/* Voice + Text + Document Input Bar */}
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2">
                {micSettingsPrompt && (
                  <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-rose-700 dark:text-rose-300">
                      {isAr
                        ? "صلاحية الميكروفون مرفوضة أو مقيدة."
                        : "Microphone permission is denied or restricted."}
                    </span>
                    <button
                      type="button"
                      onClick={() => openNativeAppSettings()}
                      className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-bold inline-flex items-center gap-1 shrink-0"
                    >
                      <Settings className="w-3 h-3" />
                      <span>{isAr ? "فتح إعدادات التطبيق" : "Open App Settings"}</span>
                    </button>
                  </div>
                )}

                {micDiagnostics?.unusedAppRestrictionsEnabled && (
                  <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-amber-800 dark:text-amber-300">
                      {isAr
                        ? "تنبيه أندرويد: ميزة «إدارة التطبيق إذا لم يُستخدم» مفعلة وقد تلغي صلاحية الميكروفون."
                        : "Android warning: 'Manage app if unused' is active and may revoke mic/notification permissions."}
                    </span>
                    <button
                      type="button"
                      onClick={() => openUnusedAppRestrictionsSettings()}
                      className="px-2 py-1 rounded-lg bg-amber-600 text-white font-bold shrink-0"
                    >
                      {isAr ? "تعديل" : "Fix"}
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <div className="flex items-center gap-1.5">
                    <span>{isAr ? "لغة الميكروفون:" : "Voice Mic Locale:"}</span>
                    <select id={`${formUid}-f13`} name="select_field_13" aria-label="اختيار قيمة"
                      value={voiceLang}
                      onChange={(e) =>
                        setVoiceLang(e.target.value as "ar-SA" | "ar-YE" | "en-US" | "en-GB")
                      }
                      className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      <option value="ar-YE">العربية (اليمن ar-YE)</option>
                      <option value="ar-SA">العربية (السعودية ar-SA)</option>
                      <option value="en-US">English (en-US)</option>
                      <option value="en-GB">English (en-GB)</option>
                    </select>
                  </div>
                  <span>
                    {listening
                      ? interimTranscript
                        ? isAr
                          ? `🎙️ ${interimTranscript.slice(0, 26)}... (أوقف المايك ثم اضغط إرسال)`
                          : `🎙️ ${interimTranscript.slice(0, 26)}... (stop mic & tap Send)`
                        : isAr
                          ? "🎙️ جاري الاستماع... تحدث بهدوء ثم اضغط إرسال"
                          : "🎙️ Listening... speak freely, then tap Send"
                      : isAr
                        ? "بوابة تأكيد القيود مفعلة 🛡️"
                        : "Mandatory Write Gate Active 🛡️"}
                  </span>
                </div>

                <input id={`${formUid}-f14`} name="file_field_14" aria-label="رفع ملف"
                  ref={docFileInputRef}
                  type="file"
                  accept=".pdf,.txt,.csv,image/*"
                  className="hidden"
                  onChange={(e) => void handleDocumentFileSelected(e.target.files?.[0])}
                />
                <input id={`${formUid}-f15`} name="file_field_15" aria-label="رفع ملف"
                  ref={visionCameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => void handleVisionImageSelected(e.target.files?.[0])}
                />
                <input id={`${formUid}-f16`} name="file_field_16" aria-label="رفع ملف"
                  ref={visionImageInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => void handleVisionImageSelected(e.target.files?.[0])}
                />

                {pendingVisionImage && (
                  <div
                    data-testid="copilot-vision-preview"
                    className="mb-2 p-2 rounded-xl bg-white dark:bg-slate-900 border border-emerald-500/40 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={pendingVisionImage.previewDataUrl}
                        alt={pendingVisionImage.fileName}
                        className="w-11 h-11 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                      <div className="min-w-0 text-[10px]">
                        <div className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {pendingVisionImage.fileName}
                        </div>
                        <div className="text-emerald-700 dark:text-emerald-300 font-mono">
                          {Math.max(1, Math.round(pendingVisionImage.compressedBytes / 1024))} KB •{" "}
                          {isAr ? "جاهز للتحليل البصري" : "Ready for Vision OCR"}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="copilot-vision-remove-btn"
                      onClick={() => setPendingVisionImage(null)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
                      title={isAr ? "إزالة الصورة" : "Remove image"}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSendPrompt();
                  }}
                  className="flex items-center gap-1.5 min-w-0"
                >
                  {/* Consolidated Mobile Attach Dropdown + Desktop Inline Buttons */}
                  <div className="relative sm:hidden shrink-0" ref={attachMenuRef}>
                    <button
                      type="button"
                      data-testid="copilot-attach-menu-btn"
                      aria-expanded={attachMenuOpen}
                      aria-haspopup="menu"
                      disabled={visionCompressBusy || docExtractBusy || busy}
                      onClick={() => setAttachMenuOpen((prev) => !prev)}
                      className="min-h-[42px] px-2.5 py-2 rounded-xl border bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500 transition inline-flex items-center gap-1 text-xs font-bold disabled:opacity-50"
                      title={isAr ? "إرفاق صورة أو كاميرا أو مستند" : "Attach Camera, Image or Document"}
                    >
                      <Paperclip className="w-4 h-4 text-emerald-600" />
                    </button>

                    {attachMenuOpen && (
                      <div
                        data-testid="copilot-attach-menu"
                        role="menu"
                        className={`absolute bottom-full mb-2 ${isAr ? "right-0" : "left-0"
                          } w-52 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-1.5 z-50 space-y-1 text-xs`}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            visionCameraInputRef.current?.click();
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 flex items-center gap-2 font-bold text-start"
                        >
                          <Camera className="w-4 h-4" />
                          <span>{isAr ? "تصوير بالكاميرا" : "Camera Capture"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            visionImageInputRef.current?.click();
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-sky-50 dark:hover:bg-sky-950/30 text-sky-700 dark:text-sky-300 flex items-center gap-2 font-bold text-start"
                        >
                          <ImageIcon className="w-4 h-4" />
                          <span>{isAr ? "رفع صورة مستند" : "Upload Image"}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            docFileInputRef.current?.click();
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl hover:bg-indigo-50 dark:hover:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 flex items-center gap-2 font-bold text-start"
                        >
                          <Paperclip className="w-4 h-4" />
                          <span>{isAr ? "ملف PDF أو CSV" : "Extract PDF / CSV"}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="copilot-vision-camera-btn"
                      disabled={visionCompressBusy || busy}
                      onClick={() => visionCameraInputRef.current?.click()}
                      className="px-2 py-2.5 rounded-xl border bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-emerald-700 dark:text-emerald-300 hover:border-emerald-500 transition shrink-0 disabled:opacity-50 inline-flex items-center gap-1 text-[10px] font-bold"
                      title={
                        isAr
                          ? "تصوير بالكاميرا (فاتورة / سند / كشف استلام)"
                          : "Camera Capture (Invoice / Receipt / Delivery Slip)"
                      }
                    >
                      <Camera className={`w-3.5 h-3.5 ${visionCompressBusy ? "animate-pulse" : ""}`} />
                      <span>{isAr ? "كاميرا" : "Camera"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="copilot-vision-upload-btn"
                      disabled={visionCompressBusy || busy}
                      onClick={() => visionImageInputRef.current?.click()}
                      className="px-2 py-2.5 rounded-xl border bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-sky-700 dark:text-sky-300 hover:border-sky-500 transition shrink-0 disabled:opacity-50 inline-flex items-center gap-1 text-[10px] font-bold"
                      title={isAr ? "رفع صورة مستند أو كشف يدوي" : "Upload Receipt or Sheet Image"}
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>{isAr ? "صورة" : "Image"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="copilot-doc-upload-btn"
                      disabled={docExtractBusy}
                      onClick={() => docFileInputRef.current?.click()}
                      className="p-2.5 rounded-xl border bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-500 transition shrink-0 disabled:opacity-50"
                      title={isAr ? "استخراج PDF أو CSV أو ملف مستند" : "Extract PDF / CSV Document"}
                    >
                      {docExtractBusy ? <Sparkles className="w-4 h-4 animate-pulse text-indigo-600" /> : <Paperclip className="w-4 h-4" />}
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="copilot-voice-mic-btn"
                    onClick={toggleVoiceListening}
                    className={`min-h-[42px] p-2.5 rounded-xl border transition shrink-0 ${listening
                      ? "bg-rose-600 text-white border-rose-500 animate-pulse"
                      : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-500"
                      }`}
                    title={isAr ? "إدخال صوتي (عربي / إنجليزي)" : "Voice Input (AR / EN)"}
                  >
                    {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>

                  <input id={`${formUid}-f17`} name="text_field_17" aria-label={isAr ? "اكتب أو تحدث بأمرك..." : "Ask or command..."}
                    ref={textInputRef}
                    type="text"
                    value={inputPrompt}
                    onChange={(e) => setInputPrompt(e.target.value)}
                    placeholder={
                      isAr
                        ? "اكتب أو تحدث بأمرك..."
                        : "Ask or command..."
                    }
                    className="flex-1 min-w-0 min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />

                  <button
                    type="submit"
                    disabled={busy || (!inputPrompt.trim() && !pendingVisionImage)}
                    className="min-h-[42px] p-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition shrink-0"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              </div>
            </>
          )}

          {/* =============================================================== */}
          {/* PANE 2: CONVERSATION THREADS & ARCHIVE                         */}
          {/* =============================================================== */}
          {activePane === "threads" && (
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 space-y-3">
              {/* Top controls: New Chat button & Active/Archived segmented tabs */}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="copilot-threads-new-chat-btn"
                  onClick={handleNewChat}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isAr ? "محادثة جديدة" : "New Chat"}</span>
                </button>

                {/* Segmented Filter: Active vs Archived */}
                <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    data-testid="copilot-threads-tab-active"
                    onClick={() => setThreadTab("active")}
                    className={`px-3 py-1 rounded-lg transition ${threadTab === "active"
                      ? "bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-sm"
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                      }`}
                  >
                    {isAr ? `النشطة (${allThreads.filter((t) => !t.isArchived).length})` : `Active (${allThreads.filter((t) => !t.isArchived).length})`}
                  </button>
                  <button
                    type="button"
                    data-testid="copilot-threads-tab-archived"
                    onClick={() => setThreadTab("archived")}
                    className={`px-3 py-1 rounded-lg transition ${threadTab === "archived"
                      ? "bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-sm"
                      : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                      }`}
                  >
                    {isAr ? `المؤرشفة (${allThreads.filter((t) => t.isArchived).length})` : `Archived (${allThreads.filter((t) => t.isArchived).length})`}
                  </button>
                </div>
              </div>

              {/* Search Input */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-2.5" />
                <input id={`${formUid}-f18`} name="copilot-threads-search-input" aria-label={isAr ? "بحث في المحادثات والأرشيف..." : "Search threads & archive..."}
                  type="text"
                  data-testid="copilot-threads-search-input"
                  value={threadSearch}
                  onChange={(e) => setThreadSearch(e.target.value)}
                  placeholder={isAr ? "بحث في المحادثات والأرشيف..." : "Search threads & archive..."}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
              </div>

              {/* Threads List */}
              {(() => {
                const filtered = filterThreads(allThreads, { status: threadTab, search: threadSearch });
                if (filtered.length === 0) {
                  return (
                    <div className="p-8 text-center text-slate-400 space-y-2">
                      <Archive className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600" />
                      <div className="text-xs font-bold">
                        {isAr ? "لا توجد محادثات في هذه القائمة" : "No conversations found in this view"}
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    {filtered.map((th) => {
                      const isActive = th.id === activeThreadId;
                      const title = isAr ? th.titleAr : th.titleEn;
                      const msgCount = th.messages.length;
                      const dateStr = new Date(th.updatedAt).toLocaleDateString(
                        isAr ? "ar-YE" : "en-US",
                        { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
                      );

                      return (
                        <div
                          key={th.id}
                          data-testid={`thread-card-${th.id}`}
                          className={`p-3 rounded-2xl border transition space-y-2 ${isActive
                            ? "border-emerald-500/50 bg-emerald-50/40 dark:bg-emerald-950/20"
                            : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700"
                            }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5 flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-black text-xs text-slate-900 dark:text-slate-100 truncate">
                                  {title}
                                </span>
                                {isActive && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[9px] font-bold">
                                    {isAr ? "الحالية" : "Current"}
                                  </span>
                                )}
                                {th.isArchived && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[9px] font-bold">
                                    {isAr ? "مؤرشفة" : "Archived"}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">{th.snippet}</div>
                            </div>
                            <div className="text-[10px] text-slate-400 whitespace-nowrap">{dateStr}</div>
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
                            <div className="text-[10px] text-slate-400 font-mono">
                              {msgCount} {isAr ? "رسالة" : "msgs"}
                            </div>

                            <div className="flex items-center gap-1">
                              {/* Open / Resume Chat */}
                              <button
                                type="button"
                                data-testid={`thread-open-${th.id}`}
                                onClick={() => handleOpenThread(th)}
                                className="px-2 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold transition flex items-center gap-1"
                                title={isAr ? "فتح ومتابعة المحادثة" : "Open / Resume"}
                              >
                                <span>{isAr ? "فتح" : "Open"}</span>
                              </button>

                              {/* Print / Export PDF */}
                              <button
                                type="button"
                                data-testid={`thread-print-${th.id}`}
                                onClick={() => handlePrintConversation(th)}
                                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition"
                                title={isAr ? "طباعة / تصدير PDF" : "Print / Export PDF"}
                              >
                                <Printer className="w-3.5 h-3.5" />
                              </button>

                              {/* Archive / Restore */}
                              {th.isArchived ? (
                                <button
                                  type="button"
                                  data-testid={`thread-restore-${th.id}`}
                                  onClick={() => handleRestoreThread(th.id)}
                                  className="p-1 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-950/40 text-amber-600 dark:text-amber-400 transition"
                                  title={isAr ? "استعادة من الأرشيف" : "Restore thread"}
                                >
                                  <ArchiveRestore className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`thread-archive-${th.id}`}
                                  onClick={() => handleArchiveThread(th.id)}
                                  className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-amber-600 transition"
                                  title={isAr ? "أرشفة المحادثة" : "Archive thread"}
                                >
                                  <Archive className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {/* Delete Permanently */}
                              <button
                                type="button"
                                data-testid={`thread-delete-${th.id}`}
                                onClick={() => handleDeleteThread(th.id)}
                                className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition"
                                title={isAr ? "حذف نهائي" : "Delete permanently"}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}

          {/* =============================================================== */}
          {/* PANE 3: LIVE CUSTOMER SERVICE DIAGNOSTICS                      */}
          {/* =============================================================== */}
          {activePane === "support" && (
            <div className="flex-1 min-h-0 p-4 space-y-3.5 overflow-y-auto overflow-x-hidden text-xs">
              <div
                className={`p-3.5 rounded-2xl border ${liveDiagnosticReport.healthy
                  ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200"
                  : "bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200"
                  }`}
              >
                <div className="flex items-center justify-between gap-2 font-black text-sm">
                  <span className="flex items-center gap-1.5">
                    {liveDiagnosticReport.healthy ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600" />
                    )}
                    <span>
                      {isAr
                        ? liveDiagnosticReport.headlineAr
                        : liveDiagnosticReport.headlineEn}
                    </span>
                  </span>
                  <span className="font-mono text-[10px] px-2 py-0.5 rounded-md bg-white/70 dark:bg-black/30">
                    {liveDiagnosticReport.statusBadge}
                  </span>
                </div>

                <ul className="mt-2 space-y-1 text-[11px]">
                  {(isAr
                    ? liveDiagnosticReport.findingsAr
                    : liveDiagnosticReport.findingsEn
                  ).map((f, i) => (
                    <li key={i}>• {f}</li>
                  ))}
                </ul>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="font-black">
                  {isAr ? "التوصيات والإجراءات السريعة:" : "Recommended Actions:"}
                </div>
                <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                  {(isAr
                    ? liveDiagnosticReport.remediationsAr
                    : liveDiagnosticReport.remediationsEn
                  ).map((r, i) => (
                    <li key={i}>• {r}</li>
                  ))}
                </ul>

                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    onClick={onOpenLicenseModal}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>
                      {isAr
                        ? "فتح نافذة الترخيص وإلغاء ربط الأجهزة"
                        : "Open License & Release Device Seats"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* PANE 3: SEARCHABLE 7-CHAPTER BILINGUAL USER MANUAL             */}
          {/* =============================================================== */}
          {activePane === "manual" && (
            <div className="flex-1 min-h-0 p-3.5 space-y-3 overflow-y-auto overflow-x-hidden text-xs">
              {/* Instant Offline Manual Search */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
                <input id={`${formUid}-f19`} name="copilot-manual-search-input" aria-label="حقل إدخال"
                  type="text"
                  data-testid="copilot-manual-search-input"
                  value={manualSearch}
                  onChange={(e) => setManualSearch(e.target.value)}
                  placeholder={
                    isAr
                      ? "ابحث في دليل المستخدم (مثال: إلغاء ربط جهاز، قيد يومية، LAN، QR)..."
                      : "Search User Manual (e.g. release seat, journal entry, LAN, QR)..."
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-8 pe-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
              </div>

              {manualSearch.trim() ? (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-bold text-slate-500">
                    {isAr
                      ? `نتائج البحث الفوري دون إنترنت (${manualSearchResults.length}):`
                      : `Offline Manual Search Results (${manualSearchResults.length}):`}
                  </div>
                  {manualSearchResults.map((m) => (
                    <ManualSectionCard
                      key={m.section.id}
                      section={m.section}
                      isAr={isAr}
                      onNavigateTab={onNavigateTab}
                      onOpenLicenseModal={onOpenLicenseModal}
                    />
                  ))}
                </div>
              ) : (
                <>
                  {/* Chapter Dropdown (1..7) */}
                  <div>
                    <select id={`${formUid}-f20`} name="copilot-manual-chapter-select" aria-label="اختيار قيمة"
                      data-testid="copilot-manual-chapter-select"
                      value={selectedChapterNum}
                      onChange={(e) => setSelectedChapterNum(Number(e.target.value))}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-black text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    >
                      {UAS_SUPPORT_CHAPTERS.map((ch) => (
                        <option key={ch.id} value={ch.chapterNumber}>
                          {isAr
                            ? `الفصل ${ch.chapterNumber}: ${ch.titleAr}`
                            : `Chapter ${ch.chapterNumber}: ${ch.titleEn}`}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Active Chapter Header & Sections */}
                  <div className="space-y-2.5">
                    <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20">
                      <div className="font-black text-emerald-800 dark:text-emerald-300">
                        {isAr ? activeChapter.titleAr : activeChapter.titleEn}
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                        {isAr ? activeChapter.descriptionAr : activeChapter.descriptionEn}
                      </div>
                    </div>

                    {activeChapter.sections.map((sec) => (
                      <ManualSectionCard
                        key={sec.id}
                        section={sec}
                        isAr={isAr}
                        onNavigateTab={onNavigateTab}
                        onOpenLicenseModal={onOpenLicenseModal}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* PANE 4: TENANT-SCOPED COPILOT MEMORY & RULES MANAGER            */}
          {/* =============================================================== */}
          {activePane === "memory" && (
            <div className="flex-1 min-h-0 p-3.5 space-y-3 overflow-y-auto overflow-x-hidden text-xs">
              <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-between gap-2">
                <div>
                  <div className="font-black text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <Brain className="w-4 h-4" />
                    <span>{isAr ? "ذاكرة المساعد الذكي الخاصة بالمنشأة" : "Tenant-Scoped Copilot Memory"}</span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {isAr
                      ? `يتعلم المساعد تلقائياً من تصحيحاتك وتفضيلاتك ويعزلها بالكامل للمنشأة (${activeTenantSlug}).`
                      : `Automatically learns corrections, aliases & preferences strictly isolated to tenant (${activeTenantSlug}).`}
                  </div>
                </div>
              </div>

              {/* Manual Add Rule Form */}
              <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                <div className="font-black text-[11px] text-slate-700 dark:text-slate-200">
                  {isAr ? "إضافة قاعدة أو معلومة جديدة يدوياً" : "Manually Add Memory Rule"}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <select id={`${formUid}-f21`} name="select_field_21" aria-label="اختيار قيمة"
                    value={newMemoryCategory}
                    onChange={(e) => setNewMemoryCategory(e.target.value as CopilotMemoryCategory)}
                    className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-[11px]"
                  >
                    <option value="domain_fact">{isAr ? "حقيقة/مصطلح منشأة" : "Domain Fact"}</option>
                    <option value="naming_alias">{isAr ? "مسمى محلي / وحدة" : "Local Alias / Unit"}</option>
                    <option value="correction">{isAr ? "تصحيح محاسبي" : "Correction"}</option>
                    <option value="operational_pattern">{isAr ? "نمط تشغيلي" : "Operational Pattern"}</option>
                    <option value="workflow_preference">{isAr ? "تفضيل شخصي" : "User Preference"}</option>
                    <option value="dialect_preference">{isAr ? "لهجة وتفضيلات أسلوب" : "Dialect & Style"}</option>
                  </select>
                  <input id={`${formUid}-f22`} name="copilot-memory-add-input" aria-label="حقل إدخال"
                    type="text"
                    data-testid="copilot-memory-add-input"
                    value={newMemoryContent}
                    onChange={(e) => setNewMemoryContent(e.target.value)}
                    placeholder={
                      isAr
                        ? "مثال: الكرتون يساوي 12 عبوة ويُسجل على مستودع الجملة..."
                        : "e.g. Delivery fees for Sanaa always post to Freight Expense..."
                    }
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-[11px]"
                  />
                  <button
                    type="button"
                    data-testid="copilot-memory-add-btn"
                    disabled={memoryBusy || newMemoryContent.trim().length < 6}
                    onClick={() => void handleAddManualMemory()}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-[11px] inline-flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{isAr ? "حفظ" : "Save"}</span>
                  </button>
                </div>
              </div>

              {/* Search Memories */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
                <input id={`${formUid}-f23`} name="text_field_23" aria-label={isAr ? "بحث في القواعد والمعلومات المحفوظة..." : "Search learned rules & facts..."}
                  type="text"
                  value={memorySearch}
                  onChange={(e) => setMemorySearch(e.target.value)}
                  placeholder={isAr ? "بحث في القواعد والمعلومات المحفوظة..." : "Search learned rules & facts..."}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-8 pe-3 py-1.5 text-[11px]"
                />
              </div>

              {/* Memory List */}
              {memories.length === 0 ? (
                <div className="p-4 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500 text-[11px]">
                  {isAr
                    ? "لا توجد قواعد محفوظة لهذه المنشأة بعد. أخبر المساعد مثل: «تذكر أن مصاريف التوصيل لصنعاء تسجل على مصروفات النقل»."
                    : "No saved memories yet. Tell the Copilot rules like 'Remember that delivery fees post under Freight Expense'."}
                </div>
              ) : (
                <div className="space-y-2">
                  {memories
                    .filter((m) => {
                      const q = memorySearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        m.content.toLowerCase().includes(q) ||
                        m.topicKey.toLowerCase().includes(q) ||
                        m.category.toLowerCase().includes(q)
                      );
                    })
                    .map((mem) => (
                      <div
                        key={mem.id}
                        className={`p-3 rounded-2xl border space-y-1.5 ${mem.active
                          ? "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
                          : "border-slate-200/60 dark:border-slate-800/50 bg-slate-100/60 dark:bg-slate-900/40 opacity-65"
                          }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                              {mem.category}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-full text-[9px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {mem.scope}
                            </span>
                            {mem.pinned && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                {isAr ? "مثبت" : "Pinned"}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={memoryBusy}
                              onClick={() => void handleMutateMemory(mem, "pin")}
                              className={`p-1 rounded-lg transition ${mem.pinned
                                ? "text-amber-600 bg-amber-500/10"
                                : "text-slate-400 hover:text-amber-600"
                                }`}
                              title={isAr ? "تثبيت / إلغاء التثبيت" : "Pin / Unpin"}
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={memoryBusy}
                              onClick={() => void handleMutateMemory(mem, "toggle")}
                              className="p-1 rounded-lg text-slate-500 hover:text-emerald-600 transition"
                              title={isAr ? "تفعيل / تعطيل" : "Enable / Disable"}
                            >
                              {mem.active ? (
                                <ToggleRight className="w-4 h-4 text-emerald-600" />
                              ) : (
                                <ToggleLeft className="w-4 h-4 text-slate-400" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={memoryBusy}
                              onClick={() => void handleMutateMemory(mem, "delete")}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-600 transition"
                              title={isAr ? "حذف نهائي" : "Delete"}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <div className="font-semibold text-slate-800 dark:text-slate-100 leading-relaxed">
                          {mem.content}
                        </div>
                        <div className="text-[10px] text-slate-400 flex items-center justify-between gap-2 font-mono">
                          <span className="truncate">{mem.topicKey}</span>
                          <span>
                            {isAr ? `استخدام: ${mem.usageCount}` : `Used: ${mem.usageCount}`}
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* PANE 5: TENANT-SCOPED SEARCHABLE VISION SCANS ARCHIVE           */}
          {/* =============================================================== */}
          {activePane === "archive" && (
            <div className="flex-1 min-h-0 p-3.5 space-y-3 overflow-y-auto overflow-x-hidden text-xs">
              <div className="p-3 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-between gap-2">
                <div>
                  <div className="font-black text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4" />
                    <span>{isAr ? "أرشيف الصور والمستندات الممسوحة" : "Tenant Scans & Attachments Archive"}</span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    {isAr
                      ? `تصفية حسب نوع المستند، التاريخ، أو القيد/الدفعة المرتبطة (${activeTenantSlug}).`
                      : `Filter by document type, date range, or linked voucher / stock batch (${activeTenantSlug}).`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={archiveBusy}
                  onClick={() => void refreshVisionArchive()}
                  className="px-2.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-[10px] inline-flex items-center gap-1 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${archiveBusy ? "animate-spin" : ""}`} />
                  <span>{isAr ? "تحديث" : "Search"}</span>
                </button>
              </div>

              {/* Archive Filters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-[11px]">
                <select id={`${formUid}-f24`} name="archive-filter-doctype" aria-label="اختيار قيمة"
                  data-testid="archive-filter-doctype"
                  value={archiveDocType}
                  onChange={(e) => setArchiveDocType(e.target.value as "all" | VisionDocumentType)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                >
                  <option value="all">{isAr ? "كل أنواع المستندات" : "All Document Types"}</option>
                  <option value="harvest_tally_sheet">
                    {isAr ? "كشف استلام / جرد مخزني" : "Stock Tally / Receiving Sheet"}
                  </option>
                  <option value="expense_or_supplier_receipt">{isAr ? "سند مصروف / فاتورة مورد" : "Expense / Supplier Receipt"}</option>
                  <option value="sales_or_customer_slip">{isAr ? "بيان بيع / سند عميل" : "Sales / Customer Slip"}</option>
                </select>
                <input id={`${formUid}-f25`} name="archive-filter-linked" aria-label={isAr ? "رقم القيد / السند / الدفعة المرتبطة..." : "Linked voucher / batch code..."}
                  type="text"
                  data-testid="archive-filter-linked"
                  value={archiveLinkedCode}
                  onChange={(e) => setArchiveLinkedCode(e.target.value)}
                  placeholder={isAr ? "رقم القيد / السند / الدفعة المرتبطة..." : "Linked voucher / batch code..."}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                />
                <input id={`${formUid}-f26`} name="archive-filter-datefrom" aria-label="اختيار التاريخ"
                  type="date"
                  data-testid="archive-filter-datefrom"
                  value={archiveDateFrom}
                  onChange={(e) => setArchiveDateFrom(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                />
                <input id={`${formUid}-f27`} name="archive-filter-dateto" aria-label="اختيار التاريخ"
                  type="date"
                  data-testid="archive-filter-dateto"
                  value={archiveDateTo}
                  onChange={(e) => setArchiveDateTo(e.target.value)}
                  className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                />
                <div className="sm:col-span-2 flex gap-1.5">
                  <input id={`${formUid}-f28`} name="archive-filter-query" aria-label={isAr ? "بحث باسم المورد، العميل، المشروع، أو الملاحظات..." : "Keyword (party, project, notes)..."}
                    type="text"
                    data-testid="archive-filter-query"
                    value={archiveSearch}
                    onChange={(e) => setArchiveSearch(e.target.value)}
                    placeholder={isAr ? "بحث باسم المورد، العميل، المشروع، أو الملاحظات..." : "Keyword (party, project, notes)..."}
                    className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
                  />
                  <button
                    type="button"
                    onClick={() => void refreshVisionArchive()}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                  >
                    {isAr ? "تصفية" : "Filter"}
                  </button>
                </div>
              </div>

              {archiveScans.length === 0 ? (
                <div className="p-4 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-slate-500 text-[11px]">
                  {isAr
                    ? "لا توجد مستندات ممسوحة مطابقة حالياً. استخدم زر الكاميرا أو الصورة في المحادثة لأرشفة السندات والفواتير وكشوف الاستلام."
                    : "No archived scans found matching the filters. Capture or upload an invoice or receipt in Copilot chat to archive it."}
                </div>
              ) : (
                <div className="space-y-2">
                  {archiveScans.map((att) => (
                    <div
                      key={att.attachmentId}
                      data-testid="archive-scan-card"
                      className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-start gap-2.5"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={att.attachmentUrl}
                        alt={att.fileName}
                        className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-black text-slate-800 dark:text-slate-100 truncate">
                            {att.partyName || att.projectName || att.fileName}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[9px] font-mono shrink-0">
                            {att.documentDate || att.extractedAt.slice(0, 10)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {att.documentType && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 font-bold">
                              {att.documentType}
                            </span>
                          )}
                          {att.totalAmount !== undefined && att.totalAmount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono font-bold">
                              {att.totalAmount.toLocaleString()} {att.currency || "YER"}
                            </span>
                          )}
                          {att.totalBundles !== undefined && att.totalBundles > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 font-bold">
                              {att.totalBundles}{" "}
                              {isAr ? "وحدة" : "units"}
                            </span>
                          )}
                          {(att.linkedRecord || att.linkedEntryNumber) && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-700 dark:text-purple-300 font-mono font-bold">
                              🔗 {att.linkedRecord?.code || att.linkedEntryNumber}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10px]">
                          <a
                            href={att.attachmentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-bold hover:underline"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>{isAr ? "فتح الصورة" : "Open Scan"}</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => {
                              setActivePane("copilot");
                              void handleSendPrompt(
                                isAr
                                  ? `ابحث في أرشيف المسح عن المستند ${att.linkedRecord?.code || att.attachmentId}`
                                  : `Search archived scans for ${att.linkedRecord?.code || att.attachmentId}`
                              );
                            }}
                            className="text-sky-700 dark:text-sky-300 font-bold hover:underline"
                          >
                            {isAr ? "عرض التفاصيل بالمحادثة" : "Inspect in Chat"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}

function ManualSectionCard({
  section,
  isAr,
  onNavigateTab,
  onOpenLicenseModal,
}: {
  section: SupportManualSection;
  isAr: boolean;
  onNavigateTab: (tab: TabId) => void;
  onOpenLicenseModal: () => void;
}) {
  const formUid = useId();
  return (
    <div className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
      <div className="font-black text-xs text-slate-900 dark:text-slate-100">
        {isAr ? section.titleAr : section.titleEn}
      </div>
      <p className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">
        {isAr ? section.contentAr : section.contentEn}
      </p>
      <div className="space-y-1">
        <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
          {isAr ? "الخطوات العملية:" : "Steps:"}
        </div>
        <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
          {(isAr ? section.stepsAr : section.stepsEn).map((st, idx) => (
            <li key={idx}>{st}</li>
          ))}
        </ol>
      </div>
      {(section.relatedAction === "open_license_modal" || section.targetTab) && (
        <div className="pt-1">
          <div className="md:hidden">
            <select id={`${formUid}-f29`} name="select_field_29" aria-label="اختيار قيمة"
              data-testid={`manual-section-jump-${section.id}`}
              value=""
              onChange={(e) => {
                const act = e.target.value;
                if (act === "open_license") onOpenLicenseModal();
                else if (act.startsWith("tab:")) onNavigateTab(act.slice(4) as TabId);
              }}
              className="w-full min-h-[40px] rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 focus:outline-none"
            >
              <option value="">
                {isAr ? "🔗 انتقال سريع أو إجراء..." : "🔗 Jump to Module / Action..."}
              </option>
              {section.targetTab && (
                <option value={`tab:${section.targetTab}`}>
                  {isAr ? `↗ الانتقال إلى (${section.targetTab})` : `↗ Go to (${section.targetTab})`}
                </option>
              )}
              {section.relatedAction === "open_license_modal" && (
                <option value="open_license">
                  {isAr ? "🔑 فتح نافذة الترخيص والمقاعد" : "🔑 Open License Modal"}
                </option>
              )}
            </select>
          </div>
          <div className="hidden md:flex flex-wrap gap-1.5">
            {section.relatedAction === "open_license_modal" && (
              <button
                type="button"
                onClick={onOpenLicenseModal}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold text-[10px]"
              >
                <KeyRound className="w-3 h-3" />
                <span>{isAr ? "فتح نافذة الترخيص والمقاعد" : "Open License Modal"}</span>
              </button>
            )}
            {section.targetTab && (
              <button
                type="button"
                onClick={() => onNavigateTab(section.targetTab!)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold text-[10px]"
              >
                <ArrowUpRight className="w-3 h-3" />
                <span>
                  {isAr ? `الانتقال إلى (${section.targetTab})` : `Go to (${section.targetTab})`}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
