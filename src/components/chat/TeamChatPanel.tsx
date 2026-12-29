"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AtSign,
  BellOff,
  BellRing,
  Camera,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Hash,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Send,
  Tag,
  User as UserIcon,
  X,
} from "lucide-react";
import { SlideOverDrawer } from "@/components/SlideOverDrawer";
import { safeFetchJson } from "@/lib/apiClient";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import type { LanguageCode, TabId, UasUser } from "@/types/uas";

interface CsvPreviewSummary {
  rowCount: number;
  columnCount: number;
  headers: string[];
  sampleRows: string[][];
}

interface ChatAttachmentView {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  attachmentKind: string;
  sha256: string;
  summary: CsvPreviewSummary | null;
  url: string;
  downloadUrl: string;
  createdAt: string;
}

interface ChatMessageView {
  id: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  body: string;
  mentionUserIds: string[];
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  createdAt: string;
  attachments: ChatAttachmentView[];
}

interface ChatChannelView {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  channelType: string;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  memberCount: number;
  unreadCount: number;
  muted: boolean;
  lastMessage: {
    id: string;
    senderId: string;
    senderName: string;
    body: string;
    createdAt: string;
  } | null;
  updatedAt: string;
}

interface StaffUserDirectoryEntry {
  id: string;
  username: string;
  name: string;
  fullName: string;
  displayName?: string | null;
  role: string;
  department: string;
}

interface DocRefItem {
  entityType: "ORDER" | "INVOICE" | "BILL" | "DISPATCH" | "RETURN";
  entityId: string;
  entityRef: string;
  labelAr: string;
  labelEn: string;
  targetTab: string;
}

interface TeamChatPanelProps {
  open: boolean;
  initialChannelId?: string | null;
  onClose: () => void;
  lang: LanguageCode;
  currentUser: UasUser;
  onNavigateTab: (tab: TabId) => void;
  onUnreadCountChange?: (count: number) => void;
  onToast: (msg: string) => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mapEntityTypeToTab(entityType?: string | null): TabId {
  switch (entityType) {
    case "INVOICE":
      return "sales";
    case "BILL":
      return "procurement";
    case "ORDER":
    case "DISPATCH":
    case "RETURN":
      return "commercial";
    default:
      return "dashboard";
  }
}

export function TeamChatPanel({
  open,
  initialChannelId,
  onClose,
  lang,
  currentUser,
  onNavigateTab,
  onUnreadCountChange,
  onToast,
}: TeamChatPanelProps) {
  const uid = useId();
  const isAr = lang === "ar";
  const docFileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const [channels, setChannels] = useState<ChatChannelView[]>([]);
  const [staffDirectory, setStaffDirectory] = useState<StaffUserDirectoryEntry[]>([]);
  const [documentReferences, setDocumentReferences] = useState<DocRefItem[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [channelLoadError, setChannelLoadError] = useState<string | null>(null);
  const [messageLoadError, setMessageLoadError] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"messages" | "channels">("messages");
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [composerBody, setComposerBody] = useState("");
  const [stagedAttachments, setStagedAttachments] = useState<ChatAttachmentView[]>([]);
  const [selectedDocRef, setSelectedDocRef] = useState<DocRefItem | null>(null);
  const [showNewChannelForm, setShowNewChannelForm] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelPrivate, setNewChannelPrivate] = useState(false);
  const [expandedPdfIds, setExpandedPdfIds] = useState<Record<string, boolean>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [waShareMsgId, setWaShareMsgId] = useState<string | null>(null);
  const [waSharePhone, setWaSharePhone] = useState("");
  const [waShareBusy, setWaShareBusy] = useState(false);

  const handleShareMessageViaWhatsApp = async (msg: ChatMessageView) => {
    const phone = waSharePhone.trim();
    if (!phone) {
      onToast(isAr ? "أدخل رقم واتساب للمستلم" : "Enter recipient WhatsApp number");
      return;
    }
    setWaShareBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        message?: string;
        whatsappUrl?: string;
        messageRecord?: { dispatchChannel?: string };
      }>("/api/whatsapp-outbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "QUICK_SEND",
          eventType: "TEAM_CHAT_SHARE",
          recipientName: phone,
          recipientPhone: phone,
          messageText: msg.body || `مشاركة من محادثة الفريق (${msg.senderName})`,
          metadata: { sourceTeamChatMessageId: msg.id, channelId: msg.channelId },
        }),
      });
      if (!res.ok) {
        onToast(res.error || (isAr ? "تعذر المشاركة عبر واتساب" : "Failed to share via WhatsApp"));
        return;
      }
      if (res.data?.whatsappUrl && res.data.messageRecord?.dispatchChannel !== "GATEWAY_API") {
        openExternalOrWhatsApp(res.data.whatsappUrl);
      }
      setWaShareMsgId(null);
      setWaSharePhone("");
      onToast(res.data?.message || (isAr ? "✅ تم الإرسال عبر واتساب" : "✅ Shared via WhatsApp"));
    } finally {
      setWaShareBusy(false);
    }
  };

  const stopCameraStream = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }, []);

  const loadChannels = useCallback(async () => {
    setLoadingChannels(true);
    setChannelLoadError(null);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        channels?: ChatChannelView[];
        totalUnreadCount?: number;
        staffDirectory?: StaffUserDirectoryEntry[];
        documentReferences?: DocRefItem[];
        error?: string;
      }>("/api/chat/channels?includeReferences=1", { cache: "no-store" });
      if (res.ok && res.data) {
        const list = res.data.channels || [];
        setChannels(list);
        setStaffDirectory(res.data.staffDirectory || []);
        setDocumentReferences(res.data.documentReferences || []);
        if (typeof res.data.totalUnreadCount === "number") {
          onUnreadCountChange?.(res.data.totalUnreadCount);
        }
        setSelectedChannelId((prev) => {
          if (initialChannelId && list.some((c) => c.id === initialChannelId)) {
            return initialChannelId;
          }
          if (prev && list.some((c) => c.id === prev)) return prev;
          return list[0]?.id || "";
        });
      } else {
        setChannelLoadError(
          res.data?.error ||
            res.error ||
            (isAr ? "تعذر تحميل قنوات المحادثة" : "Failed to load team chat channels")
        );
      }
    } finally {
      setLoadingChannels(false);
    }
  }, [initialChannelId, isAr, onUnreadCountChange]);

  const loadMessages = useCallback(
    async (channelId: string) => {
      if (!channelId) return;
      setLoadingMessages(true);
      setMessageLoadError(null);
      try {
        const res = await safeFetchJson<{
          success?: boolean;
          messages?: ChatMessageView[];
          error?: string;
        }>(`/api/chat/channels/${encodeURIComponent(channelId)}/messages`, { cache: "no-store" });
        if (res.ok && res.data) {
          setMessages(res.data.messages || []);
          setChannels((prev) =>
            prev.map((c) => (c.id === channelId ? { ...c, unreadCount: 0 } : c))
          );
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("uas:chat-unread-changed"));
          }
        } else {
          setMessageLoadError(
            res.data?.error ||
              res.error ||
              (isAr ? "تعذر تحميل رسائل القناة" : "Failed to load channel messages")
          );
        }
      } finally {
        setLoadingMessages(false);
      }
    },
    [isAr]
  );

  useEffect(() => {
    if (!open) {
      stopCameraStream();
      return;
    }
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadChannels();
    });
    return () => {
      active = false;
      stopCameraStream();
    };
  }, [open, loadChannels, stopCameraStream]);

  useEffect(() => {
    if (!open || !initialChannelId) return;
    Promise.resolve().then(() => {
      setSelectedChannelId(initialChannelId);
    });
  }, [open, initialChannelId]);

  useEffect(() => {
    if (!open || !selectedChannelId) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadMessages(selectedChannelId);
    });
    return () => {
      active = false;
    };
  }, [open, selectedChannelId, loadMessages]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || null,
    [channels, selectedChannelId]
  );

  const groupedChannels = useMemo(() => {
    return {
      team: channels.filter((c) => c.channelType === "PUBLIC" || c.channelType === "PRIVATE"),
      direct: channels.filter((c) => c.channelType === "DIRECT"),
      documents: channels.filter((c) => c.channelType === "DOCUMENT"),
    };
  }, [channels]);

  async function uploadSingleFile(file: File, source: "upload" | "camera") {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (selectedChannelId) form.append("channelId", selectedChannelId);
      form.append("source", source);

      const res = await fetch("/api/chat/attachments", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        attachment?: ChatAttachmentView;
        error?: string;
      };
      if (!res.ok || !data.attachment) {
        onToast(data.error || (isAr ? "تعذر رفع المرفق" : "Failed to upload attachment"));
        return;
      }
      setStagedAttachments((prev) => [...prev, data.attachment as ChatAttachmentView]);
    } finally {
      setUploading(false);
    }
  }

  async function handleFileInputChange(files: FileList | null, source: "upload" | "camera") {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      await uploadSingleFile(file, source);
    }
  }

  async function openDesktopCameraModal() {
    setCameraError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      cameraCaptureInputRef.current?.click();
      return;
    }
    setCameraModalOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch {
      setCameraError(
        isAr
          ? "تعذر الوصول إلى الكاميرا — يمكنك استخدام اختيار الصورة مباشرة."
          : "Camera permission unavailable — use native camera/photo picker instead."
      );
    }
  }

  async function captureCameraFrame() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      cameraCaptureInputRef.current?.click();
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    setUploading(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        attachment?: ChatAttachmentView;
        error?: string;
      }>("/api/chat/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: selectedChannelId || undefined,
          fileName: `camera-${Date.now()}.jpg`,
          mimeType: "image/jpeg",
          dataBase64: dataUrl,
          source: "camera",
        }),
      });
      if (res.ok && res.data?.attachment) {
        setStagedAttachments((prev) => [...prev, res.data!.attachment as ChatAttachmentView]);
        stopCameraStream();
        setCameraModalOpen(false);
      } else {
        onToast(res.data?.error || (isAr ? "تعذر حفظ لقطة الكاميرا" : "Failed to save camera snapshot"));
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleSendMessage(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!selectedChannelId) return;
    if (!composerBody.trim() && stagedAttachments.length === 0) return;

    setSending(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        message?: ChatMessageView;
        error?: string;
      }>(`/api/chat/channels/${encodeURIComponent(selectedChannelId)}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": `chat-msg-${selectedChannelId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        },
        body: JSON.stringify({
          body: composerBody.trim(),
          attachmentIds: stagedAttachments.map((a) => a.id),
          linkedEntityType: selectedDocRef?.entityType || null,
          linkedEntityId: selectedDocRef?.entityId || null,
          linkedEntityRef: selectedDocRef?.entityRef || null,
        }),
      });

      if (!res.ok || !res.data?.message) {
        onToast(res.data?.error || (isAr ? "تعذر إرسال الرسالة" : "Failed to send message"));
        return;
      }

      setMessages((prev) => [...prev, res.data!.message as ChatMessageView]);
      setComposerBody("");
      setStagedAttachments([]);
      setSelectedDocRef(null);
      void loadChannels();
    } finally {
      setSending(false);
    }
  }

  async function handleCreateChannel() {
    if (!newChannelName.trim()) return;
    const res = await safeFetchJson<{
      success?: boolean;
      channel?: ChatChannelView;
      error?: string;
    }>("/api/chat/channels", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-idempotency-key": `chat-ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      },
      body: JSON.stringify({
        channelType: newChannelPrivate ? "PRIVATE" : "PUBLIC",
        nameAr: newChannelName.trim(),
        nameEn: newChannelName.trim(),
      }),
    });
    if (res.ok && res.data?.channel) {
      setNewChannelName("");
      setShowNewChannelForm(false);
      await loadChannels();
      setSelectedChannelId(res.data.channel.id);
      setMobilePane("messages");
    } else {
      onToast(res.data?.error || (isAr ? "تعذر إنشاء القناة" : "Failed to create channel"));
    }
  }

  async function handleOpenDirectMessage(targetUser: StaffUserDirectoryEntry) {
    const res = await safeFetchJson<{
      success?: boolean;
      channel?: ChatChannelView;
    }>("/api/chat/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "DIRECT",
        targetUserId: targetUser.id,
      }),
    });
    if (res.ok && res.data?.channel) {
      await loadChannels();
      setSelectedChannelId(res.data.channel.id);
      setMobilePane("messages");
    }
  }

  async function handleOpenDocumentThread(doc: DocRefItem) {
    const res = await safeFetchJson<{
      success?: boolean;
      channel?: ChatChannelView;
    }>("/api/chat/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channelType: "DOCUMENT",
        linkedEntityType: doc.entityType,
        linkedEntityId: doc.entityId,
        linkedEntityRef: doc.entityRef,
        nameAr: doc.labelAr,
        nameEn: doc.labelEn,
      }),
    });
    if (res.ok && res.data?.channel) {
      await loadChannels();
      setSelectedChannelId(res.data.channel.id);
      setMobilePane("messages");
    }
  }

  async function handleToggleMute(ch: ChatChannelView) {
    const res = await safeFetchJson<{ success?: boolean; muted?: boolean }>("/api/chat/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "toggle_mute",
        channelId: ch.id,
        muted: !ch.muted,
      }),
    });
    if (res.ok) {
      setChannels((prev) => prev.map((c) => (c.id === ch.id ? { ...c, muted: !c.muted } : c)));
    }
  }

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      size="2xl"
      lang={lang}
      title={isAr ? "محادثات فريق العمل والمرفقات" : "Team Chat & Document Collaboration"}
      subtitle={
        isAr
          ? "قنوات الفرق، الرسائل المباشرة، خيوط الفواتير والطلبات، ومشاركة ملفات PDF / CSV / الكاميرا"
          : "Department channels, direct messages, document threads, and PDF/CSV/Camera collaboration"
      }
    >
      <div
        data-testid="team-chat-panel"
        className="flex flex-col md:flex-row gap-3 h-[calc(100vh-140px)] min-h-[480px] text-xs"
      >
        {/* Mobile Channel Switcher Strip (< md) */}
        <div className="md:hidden space-y-2 shrink-0">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setMobilePane("messages")}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold truncate transition ${
                mobilePane === "messages"
                  ? "bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              {isAr
                ? `الرسائل (${activeChannel ? activeChannel.nameAr : "..."})`
                : `Messages (${activeChannel ? activeChannel.nameEn : "..."})`}
            </button>
            <button
              type="button"
              onClick={() => setMobilePane("channels")}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold truncate transition ${
                mobilePane === "channels"
                  ? "bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              {isAr ? `القنوات والزملاء (${channels.length})` : `Channels & Staff (${channels.length})`}
            </button>
          </div>
          {groupedChannels.team.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {groupedChannels.team.map((ch) => (
                <button
                  key={`mob-${ch.id}`}
                  type="button"
                  onClick={() => {
                    setSelectedChannelId(ch.id);
                    setMobilePane("messages");
                  }}
                  className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-bold transition ${
                    ch.id === selectedChannelId
                      ? "bg-emerald-600 border-emerald-600 text-white"
                      : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                  }`}
                >
                  <Hash className="w-3 h-3 shrink-0" />
                  <span>{isAr ? ch.nameAr : ch.nameEn}</span>
                  {ch.unreadCount > 0 && ch.id !== selectedChannelId && (
                    <span className="px-1 rounded-full bg-rose-600 text-white text-[9px] font-black">
                      {ch.unreadCount}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Sidebar: Channels, Direct Messages & Document Threads */}
        <aside
          className={`${
            mobilePane === "channels" ? "flex flex-1" : "hidden"
          } md:flex md:flex-initial w-full md:w-64 shrink-0 border border-slate-200 dark:border-slate-800 rounded-2xl p-2.5 flex-col gap-3 overflow-y-auto bg-slate-50/70 dark:bg-slate-900/40`}
        >
          <div className="flex items-center justify-between gap-1 px-1">
            <span className="font-black text-[11px] uppercase tracking-wider text-slate-500">
              {isAr ? "القنوات" : "Channels"}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowNewChannelForm((v) => !v)}
                className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-emerald-600"
                title={isAr ? "قناة جديدة" : "New Channel"}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void loadChannels()}
                className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500"
                title={isAr ? "تحديث" : "Refresh"}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingChannels ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {showNewChannelForm && (
            <div className="p-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 space-y-2">
              <input
                id={`${uid}-new-ch`}
                name="newChannelName"
                aria-label={isAr ? "اسم القناة الجديدة" : "New channel name"}
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder={isAr ? "اسم القناة..." : "Channel name..."}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 px-2 py-1 text-xs bg-transparent"
              />
              <label className="flex items-center gap-1.5 text-[11px] font-bold cursor-pointer">
                <input
                  id={`${uid}-new-priv`}
                  name="newChannelPrivate"
                  type="checkbox"
                  checked={newChannelPrivate}
                  onChange={(e) => setNewChannelPrivate(e.target.checked)}
                />
                <span>{isAr ? "قناة خاصة" : "Private channel"}</span>
              </label>
              <button
                type="button"
                onClick={() => void handleCreateChannel()}
                className="w-full py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
              >
                {isAr ? "إنشاء" : "Create"}
              </button>
            </div>
          )}

          <div className="space-y-1">
            {channelLoadError && (
              <div className="p-2.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 space-y-1.5">
                <div className="text-[11px] font-bold">{channelLoadError}</div>
                <button
                  type="button"
                  onClick={() => void loadChannels()}
                  className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-extrabold"
                >
                  {isAr ? "إعادة المحاولة" : "Retry"}
                </button>
              </div>
            )}
            {groupedChannels.team.map((ch) => (
              <button
                key={ch.id}
                type="button"
                data-testid={`team-chat-channel-${ch.code}`}
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  setMobilePane("messages");
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-start transition ${ch.id === selectedChannelId
                  ? "bg-emerald-600 text-white font-bold shadow-xs"
                  : "hover:bg-slate-200/70 dark:hover:bg-slate-800"
                  }`}
              >
                <span className="flex items-center gap-1.5 truncate">
                  {ch.channelType === "PRIVATE" ? (
                    <Lock className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  ) : (
                    <Hash className="w-3.5 h-3.5 shrink-0 opacity-80" />
                  )}
                  <span className="truncate">{isAr ? ch.nameAr : ch.nameEn}</span>
                </span>
                {ch.unreadCount > 0 && ch.id !== selectedChannelId && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black tabular-nums">
                    {ch.unreadCount}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* Direct Messages */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
              {isAr ? "الرسائل المباشرة" : "Direct Messages"}
            </div>
            {groupedChannels.direct.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  setMobilePane("messages");
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-start transition ${ch.id === selectedChannelId
                  ? "bg-emerald-600 text-white font-bold"
                  : "hover:bg-slate-200/70 dark:hover:bg-slate-800"
                  }`}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <MessageSquare className="w-3 h-3 shrink-0" />
                  <span className="truncate">{isAr ? ch.nameAr : ch.nameEn}</span>
                </span>
                {ch.unreadCount > 0 && ch.id !== selectedChannelId && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                    {ch.unreadCount}
                  </span>
                )}
              </button>
            ))}
            {staffDirectory
              .filter((u) => u.id !== currentUser.id)
              .slice(0, 6)
              .map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => void handleOpenDirectMessage(u)}
                  className="w-full flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 truncate"
                >
                  <UserIcon className="w-3 h-3 shrink-0 text-emerald-600" />
                  <span className="truncate">{u.displayName || u.name}</span>
                </button>
              ))}
          </div>

          {/* Document Threads */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-400 px-1">
              {isAr ? "خيوط المستندات" : "Document Threads"}
            </div>
            {groupedChannels.documents.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  setSelectedChannelId(ch.id);
                  setMobilePane("messages");
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-start transition ${ch.id === selectedChannelId
                  ? "bg-emerald-600 text-white font-bold"
                  : "hover:bg-slate-200/70 dark:hover:bg-slate-800"
                  }`}
              >
                <span className="flex items-center gap-1.5 truncate">
                  <Tag className="w-3 h-3 shrink-0" />
                  <span className="truncate">{ch.linkedEntityRef || (isAr ? ch.nameAr : ch.nameEn)}</span>
                </span>
                {ch.unreadCount > 0 && ch.id !== selectedChannelId && (
                  <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                    {ch.unreadCount}
                  </span>
                )}
              </button>
            ))}
            {documentReferences.slice(0, 4).map((doc) => (
              <button
                key={`${doc.entityType}-${doc.entityId}`}
                type="button"
                onClick={() => void handleOpenDocumentThread(doc)}
                className="w-full flex items-center gap-1.5 px-2.5 py-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-[11px] text-indigo-700 dark:text-indigo-300 truncate"
              >
                <Plus className="w-3 h-3 shrink-0" />
                <span className="truncate">{doc.entityRef}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Main Message Stream + Composer */}
        <section
          className={`${
            mobilePane === "messages" ? "flex" : "hidden"
          } md:flex flex-1 min-w-0 border border-slate-200 dark:border-slate-800 rounded-2xl flex-col overflow-hidden bg-white/80 dark:bg-slate-950/60`}
        >
          {/* Active Channel Header */}
          {activeChannel && (
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-900/50">
              <div className="min-w-0">
                <div className="font-extrabold text-sm truncate flex items-center gap-1.5">
                  <span>{isAr ? activeChannel.nameAr : activeChannel.nameEn}</span>
                  {activeChannel.linkedEntityRef && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigateTab(mapEntityTypeToTab(activeChannel.linkedEntityType));
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-mono"
                    >
                      <span>{activeChannel.linkedEntityRef}</span>
                      <ExternalLink className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
                <div className="text-[10px] text-slate-400">
                  {activeChannel.memberCount} {isAr ? "عضو" : "member(s)"} · #{activeChannel.code}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleMute(activeChannel)}
                className="p-1.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                title={activeChannel.muted ? (isAr ? "إلغاء الكتم" : "Unmute") : isAr ? "كتم" : "Mute"}
              >
                {activeChannel.muted ? (
                  <BellOff className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <BellRing className="w-3.5 h-3.5 text-emerald-600" />
                )}
              </button>
            </div>
          )}

          {/* Messages List */}
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {channelLoadError && !activeChannel ? (
              <div className="text-center py-10 space-y-2 text-rose-700 dark:text-rose-300">
                <div className="font-bold">{channelLoadError}</div>
                <button
                  type="button"
                  onClick={() => void loadChannels()}
                  className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold"
                >
                  {isAr ? "إعادة تحميل القنوات" : "Retry Loading Channels"}
                </button>
              </div>
            ) : messageLoadError ? (
              <div className="text-center py-10 space-y-2 text-rose-700 dark:text-rose-300">
                <div className="font-bold">{messageLoadError}</div>
                {selectedChannelId && (
                  <button
                    type="button"
                    onClick={() => void loadMessages(selectedChannelId)}
                    className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold"
                  >
                    {isAr ? "إعادة تحميل الرسائل" : "Retry Loading Messages"}
                  </button>
                )}
              </div>
            ) : loadingMessages || (loadingChannels && channels.length === 0) ? (
              <div className="text-center py-8 text-slate-400">
                {isAr ? "جاري تحميل الرسائل..." : "Loading messages..."}
              </div>
            ) : messages.length === 0 ? (
              <div className="text-center py-10 text-slate-400 space-y-1">
                <MessageSquare className="w-8 h-8 mx-auto opacity-30" />
                <div>
                  {isAr
                    ? "لا توجد رسائل في هذه القناة بعد — ابدأ المحادثة أو شارك مستنداً."
                    : "No messages yet — start the conversation or attach a document."}
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const isMine = msg.senderId === currentUser.id;
                return (
                  <div
                    key={msg.id}
                    className={`p-3 rounded-2xl border space-y-2 ${isMine
                      ? "border-emerald-300/60 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20"
                      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60"
                      }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-2 font-bold">
                        <span>{msg.senderName}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-[9px] font-mono">
                          {msg.senderRole}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-400">
                          {msg.createdAt.slice(0, 19).replace("T", " ")}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setWaShareMsgId((prev) => (prev === msg.id ? null : msg.id))
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-emerald-400/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-[10px] font-bold"
                        >
                          <Send className="w-2.5 h-2.5" />
                          <span>{isAr ? "مشاركة واتساب" : "Send via WhatsApp"}</span>
                        </button>
                      </div>
                    </div>

                    {waShareMsgId === msg.id && (
                      <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                        <input
                          id={`${uid}-wa-phone-${msg.id}`}
                          name={`waSharePhone_${msg.id}`}
                          aria-label={isAr ? "رقم واتساب للمستلم" : "Recipient WhatsApp phone"}
                          type="text"
                          dir="ltr"
                          value={waSharePhone}
                          onChange={(e) => setWaSharePhone(e.target.value)}
                          placeholder="967770000000"
                          className="flex-1 min-w-[140px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-mono"
                        />
                        <button
                          type="button"
                          disabled={waShareBusy}
                          onClick={() => void handleShareMessageViaWhatsApp(msg)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold disabled:opacity-50"
                        >
                          {waShareBusy ? "..." : isAr ? "إرسال" : "Send"}
                        </button>
                      </div>
                    )}

                    {msg.body && <p className="text-xs leading-relaxed whitespace-pre-wrap">{msg.body}</p>}

                    {(msg.linkedEntityRef || msg.mentionUserIds.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {msg.linkedEntityRef && (
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateTab(mapEntityTypeToTab(msg.linkedEntityType));
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold"
                          >
                            <Tag className="w-2.5 h-2.5" />
                            <span>@{msg.linkedEntityRef}</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        )}
                        {msg.mentionUserIds.map((mUid) => {
                          const staff = staffDirectory.find((s) => s.id === mUid);
                          return (
                            <span
                              key={mUid}
                              className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] font-bold"
                            >
                              @{staff?.displayName || staff?.name || mUid}
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {/* Attachments */}
                    {msg.attachments.length > 0 && (
                      <div className="space-y-2 pt-1">
                        {msg.attachments.map((att) => {
                          const isImg = att.attachmentKind === "IMAGE" || att.attachmentKind === "CAMERA";
                          const isPdf = att.attachmentKind === "PDF";
                          const isCsv = att.attachmentKind === "CSV";
                          const pdfOpen = Boolean(expandedPdfIds[att.id]);
                          return (
                            <div
                              key={att.id}
                              className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  {isImg ? (
                                    <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                                  ) : isCsv || att.attachmentKind === "SPREADSHEET" ? (
                                    <FileSpreadsheet className="w-4 h-4 text-teal-600 shrink-0" />
                                  ) : (
                                    <FileText className="w-4 h-4 text-rose-600 shrink-0" />
                                  )}
                                  <span className="font-bold truncate">{att.fileName}</span>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                    {att.attachmentKind} · {formatFileSize(att.fileSizeBytes)}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {isPdf && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedPdfIds((prev) => ({
                                          ...prev,
                                          [att.id]: !prev[att.id],
                                        }))
                                      }
                                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[10px] font-bold"
                                    >
                                      {pdfOpen
                                        ? isAr
                                          ? "إخفاء المعاينة"
                                          : "Hide PDF"
                                        : isAr
                                          ? "معاينة PDF"
                                          : "Preview PDF"}
                                    </button>
                                  )}
                                  <a
                                    href={att.downloadUrl}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 text-[10px] font-bold"
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>{isAr ? "تنزيل" : "Download"}</span>
                                  </a>
                                </div>
                              </div>

                              {isImg && (
                                <button
                                  type="button"
                                  onClick={() => setLightboxUrl(att.url)}
                                  className="block rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 max-w-xs"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={att.url}
                                    alt={att.fileName}
                                    className="max-h-48 w-auto object-contain"
                                  />
                                </button>
                              )}

                              {isPdf && pdfOpen && (
                                <iframe
                                  title={att.fileName}
                                  src={att.url}
                                  className="w-full h-72 rounded-lg border border-slate-300 dark:border-slate-700 bg-white"
                                />
                              )}

                              {isCsv && att.summary && (
                                <div className="rounded-lg border border-teal-300/60 dark:border-teal-800 bg-white dark:bg-slate-950 p-2 space-y-1.5 overflow-x-auto">
                                  <div className="text-[10px] font-bold text-teal-700 dark:text-teal-300">
                                    CSV Summary: {att.summary.rowCount} {isAr ? "صف" : "row(s)"} ×{" "}
                                    {att.summary.columnCount} {isAr ? "عمود" : "col(s)"}
                                  </div>
                                  <table className="w-full text-[10px] font-mono border-collapse">
                                    <thead>
                                      <tr className="border-b border-slate-200 dark:border-slate-800">
                                        {att.summary.headers.map((h, i) => (
                                          <th key={i} className="text-start px-1.5 py-0.5 font-bold">
                                            {h}
                                          </th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {att.summary.sampleRows.map((row, rIdx) => (
                                        <tr
                                          key={rIdx}
                                          className="border-b border-slate-100 dark:border-slate-900"
                                        >
                                          {row.map((cell, cIdx) => (
                                            <td key={cIdx} className="px-1.5 py-0.5">
                                              {cell}
                                            </td>
                                          ))}
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Composer & Attachment Toolbar */}
          <form
            onSubmit={(e) => void handleSendMessage(e)}
            className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 bg-slate-50/70 dark:bg-slate-900/50"
          >
            {/* Staged attachments & linked doc pill */}
            {(stagedAttachments.length > 0 || selectedDocRef) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedDocRef && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                    <Tag className="w-2.5 h-2.5" />
                    <span>{selectedDocRef.entityRef}</span>
                    <button type="button" onClick={() => setSelectedDocRef(null)}>
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}
                {stagedAttachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold"
                  >
                    <Paperclip className="w-2.5 h-2.5" />
                    <span>{att.fileName}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setStagedAttachments((prev) => prev.filter((x) => x.id !== att.id))
                      }
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Quick Toolbar */}
            <div className="flex flex-wrap items-center gap-1.5">
              <input aria-label="رفع ملف / Upload file"
                ref={docFileInputRef}
                id={`${uid}-doc-upload`}
                name="chatDocumentUpload"
                type="file"
                accept=".pdf,.csv,.xlsx"
                className="hidden"
                onChange={(e) => {
                  void handleFileInputChange(e.target.files, "upload");
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => docFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold"
              >
                <FileText className="w-3.5 h-3.5 text-rose-600" />
                <span>{isAr ? "PDF / CSV" : "Upload PDF/CSV"}</span>
              </button>

              <input aria-label="رفع ملف / Upload file"
                ref={photoInputRef}
                id={`${uid}-photo-upload`}
                name="chatPhotoUpload"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  void handleFileInputChange(e.target.files, "upload");
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => photoInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold"
              >
                <ImageIcon className="w-3.5 h-3.5 text-sky-600" />
                <span>{isAr ? "صورة" : "Upload Photo"}</span>
              </button>

              <input aria-label="رفع ملف / Upload file"
                ref={cameraCaptureInputRef}
                id={`${uid}-cam-capture`}
                name="chatCameraCapture"
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  void handleFileInputChange(e.target.files, "camera");
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => void openDesktopCameraModal()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{isAr ? "كاميرا" : "Camera"}</span>
              </button>

              {/* @Mention staff selector */}
              {staffDirectory.length > 0 && (
                <select
                  id={`${uid}-mention`}
                  name="mentionPicker"
                  aria-label={isAr ? "إشارة إلى موظف" : "Mention teammate"}
                  value=""
                  onChange={(e) => {
                    const username = e.target.value;
                    if (username) {
                      setComposerBody((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${username} `);
                    }
                  }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px] font-bold max-w-[130px]"
                >
                  <option value="">{isAr ? "@إشارة لموظف" : "@Mention"}</option>
                  {staffDirectory
                    .filter((u) => u.id !== currentUser.id)
                    .map((u) => (
                      <option key={u.id} value={u.username}>
                        @{u.username} ({u.displayName || u.name})
                      </option>
                    ))}
                </select>
              )}

              {/* Document Reference Picker */}
              {documentReferences.length > 0 && (
                <select
                  id={`${uid}-docref`}
                  name="docRefPicker"
                  aria-label={isAr ? "ربط مستند" : "Tag document"}
                  value=""
                  onChange={(e) => {
                    const found = documentReferences.find((d) => `${d.entityType}:${d.entityId}` === e.target.value);
                    if (found) setSelectedDocRef(found);
                  }}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px] font-bold max-w-[150px]"
                >
                  <option value="">{isAr ? "#ربط مستند" : "#Tag Document"}</option>
                  {documentReferences.map((d) => (
                    <option key={`${d.entityType}-${d.entityId}`} value={`${d.entityType}:${d.entityId}`}>
                      {d.entityRef}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex items-end gap-2">
              <textarea
                id={`${uid}-msg-input`}
                name="teamChatMessageBody"
                aria-label={isAr ? "رسالة فريق العمل" : "Team chat message"}
                rows={2}
                value={composerBody}
                onChange={(e) => setComposerBody(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                placeholder={
                  isAr
                    ? "اكتب رسالة، استخدم @username للإشارة أو @INV- لربط فاتورة..."
                    : "Write a message, @username to mention, or @INV- to tag a document..."
                }
                className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs resize-none"
              />
              <button
                type="submit"
                disabled={sending || uploading || (!composerBody.trim() && stagedAttachments.length === 0)}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1.5 shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isAr ? "إرسال" : "Send"}</span>
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/80 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <div className="relative max-w-3xl max-h-[88vh]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute -top-3 -end-3 p-2 rounded-full bg-white text-slate-900 shadow-lg"
            >
              <X className="w-4 h-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={lightboxUrl} alt="Preview" className="max-h-[84vh] w-auto rounded-2xl shadow-2xl" />
          </div>
        </div>
      )}

      {/* Desktop Camera Capture Fallback Modal */}
      {cameraModalOpen && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/80 flex items-center justify-center p-4"
          onClick={() => {
            stopCameraStream();
            setCameraModalOpen(false);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-extrabold text-sm flex items-center gap-1.5">
                <AtSign className="w-4 h-4 text-emerald-600 hidden" />
                <Camera className="w-4 h-4 text-emerald-600" />
                <span>{isAr ? "التقاط صورة بالكاميرا" : "Camera Capture"}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopCameraStream();
                  setCameraModalOpen(false);
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {cameraError ? (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-xs">
                {cameraError}
              </div>
            ) : (
              <video ref={videoRef} autoPlay playsInline className="w-full rounded-xl bg-black aspect-video object-cover" />
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  stopCameraStream();
                  setCameraModalOpen(false);
                  cameraCaptureInputRef.current?.click();
                }}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold"
              >
                {isAr ? "اختيار ملف صورة" : "Choose Image File"}
              </button>
              <button
                type="button"
                disabled={Boolean(cameraError) || uploading}
                onClick={() => void captureCameraFrame()}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
              >
                {isAr ? "التقاط وإرفاق" : "Capture & Attach"}
              </button>
            </div>
          </div>
        </div>
      )}
    </SlideOverDrawer>
  );
}
