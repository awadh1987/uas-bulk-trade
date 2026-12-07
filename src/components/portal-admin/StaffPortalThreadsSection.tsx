"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Inbox,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import { openExternalOrWhatsApp } from "@/lib/nativeBridge";
import ThreadAttachmentsPanel, {
  MAX_CLIENT_ATTACHMENT_BYTES,
  type PortalAttachmentRef,
  type ThreadAttachmentSummaryItem,
  type ThreadMessageMetaView,
  type ThreadMessageView,
  type ThreadOrderContextView,
} from "@/components/client-portal/ThreadAttachmentsPanel";
import { formatMoney } from "@/lib/uiFormatters";

export interface StaffThreadSummaryItem {
  key: string;
  requestId: string | null;
  returnRequestId: string | null;
  clientAccountId: string;
  requestNumber: string | null;
  returnNumber: string | null;
  lifecycleStatus: string | null;
  lifecycleLabelAr: string | null;
  clientName: string;
  clientPhone: string | null;
  unreadFromClient: number;
  attachmentsCount: number;
  lastMessage: {
    id: string;
    body: string;
    senderName: string;
    senderType: string;
    createdAtDisplay: string;
  };
}

interface SpreadsheetPreviewRow {
  rowIndex: number;
  sku: string | null;
  itemId: string | null;
  itemTitle: string;
  requestedQty: number;
  unitCode: string | null;
  unitLabel: string | null;
  unitPrice: number;
  lineTotal: number;
  notes: string | null;
  matchedFromCatalog: boolean;
  needsPriceConfirmation: boolean;
  rowError: string | null;
}

interface SpreadsheetPreviewResult {
  fileName: string;
  importTarget: "ORDER" | "RETURN" | "BILLING_DEDUCTION";
  clientAccountId: string;
  requestId: string | null;
  validRowsCount: number;
  warningRowsCount: number;
  errorRowsCount: number;
  estimatedTotal: number;
  rows: SpreadsheetPreviewRow[];
}

export interface StaffPortalThreadsSectionProps {
  initialOrderId?: string | null;
  onConsumedInitialOrderId?: () => void;
  onToast: (msg: string) => void;
  onCreatedOrderOrReturn?: () => Promise<void> | void;
}

export function StaffPortalThreadsSection({
  initialOrderId,
  onConsumedInitialOrderId,
  onToast,
  onCreatedOrderOrReturn,
}: StaffPortalThreadsSectionProps) {
  const uid = useId();
  const [inboxLoading, setInboxLoading] = useState(false);
  const [threads, setThreads] = useState<StaffThreadSummaryItem[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterMode, setFilterMode] = useState<"ALL" | "UNREAD" | "WITH_ATTACHMENTS">("ALL");
  const [selectedKey, setSelectedKey] = useState<string>("");

  const [detailLoading, setDetailLoading] = useState(false);
  const [messages, setMessages] = useState<ThreadMessageView[]>([]);
  const [attachmentsSummary, setAttachmentsSummary] = useState<ThreadAttachmentSummaryItem[]>([]);
  const [threadContext, setThreadContext] = useState<ThreadOrderContextView | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [sendingWhatsApp, setSendingWhatsApp] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PortalAttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);

  // Direct Spreadsheet Import Modal state
  const [importTargetAttachment, setImportTargetAttachment] = useState<{
    messageId: string;
    name: string;
    url: string;
  } | null>(null);
  const [importTargetType, setImportTargetType] = useState<"ORDER" | "RETURN" | "BILLING_DEDUCTION">("ORDER");
  const [importOrderMode, setImportOrderMode] = useState<"DRAFT" | "UNDER_REVIEW">("UNDER_REVIEW");
  const [importFulfillment, setImportFulfillment] = useState<"branch_pickup" | "delivery">("branch_pickup");
  const [importLocationNote, setImportLocationNote] = useState("");
  const [importReturnReason, setImportReturnReason] = useState("DAMAGED_IN_TRANSIT");
  const [importSettlement, setImportSettlement] = useState("billing_deduction");
  const [importReasonNote, setImportReasonNote] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<SpreadsheetPreviewResult | null>(null);
  const [commitLoading, setCommitLoading] = useState(false);

  const selectedThread = useMemo(
    () => threads.find((t) => t.key === selectedKey) ?? null,
    [threads, selectedKey]
  );

  const loadInbox = useCallback(async () => {
    setInboxLoading(true);
    try {
      const res = await fetch("/api/portal-admin/threads", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        threads?: StaffThreadSummaryItem[];
      };
      if (!res.ok) {
        onToast(data.error || "تعذر تحميل صندوق المحادثات");
        return;
      }
      const list = data.threads ?? [];
      setThreads(list);
      setSelectedKey((prev) => {
        if (prev && list.some((t) => t.key === prev)) return prev;
        return list[0]?.key ?? "";
      });
    } catch {
      onToast("تعذر الاتصال بالخادم");
    } finally {
      setInboxLoading(false);
    }
  }, [onToast]);

  const loadThreadMessages = useCallback(
    async (thread: StaffThreadSummaryItem | null, explicitOrderId?: string) => {
      if (!thread && !explicitOrderId) {
        setMessages([]);
        setAttachmentsSummary([]);
        setThreadContext(null);
        return;
      }
      setDetailLoading(true);
      try {
        const qs = new URLSearchParams();
        if (explicitOrderId) {
          qs.set("requestId", explicitOrderId);
        } else if (thread?.requestId) {
          qs.set("requestId", thread.requestId);
        } else if (thread?.returnRequestId) {
          qs.set("returnId", thread.returnRequestId);
        } else if (thread?.clientAccountId) {
          qs.set("clientAccountId", thread.clientAccountId);
        }
        const res = await fetch(`/api/portal-admin/threads?${qs.toString()}`, {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          messages?: ThreadMessageView[];
          attachmentsSummary?: ThreadAttachmentSummaryItem[];
          threadContext?: ThreadOrderContextView | null;
        };
        if (!res.ok) {
          onToast(data.error || "تعذر تحميل تفاصيل المحادثة");
          return;
        }
        setMessages(data.messages ?? []);
        setAttachmentsSummary(data.attachmentsSummary ?? []);
        setThreadContext(data.threadContext ?? null);
      } catch {
        onToast("تعذر الاتصال بالخادم");
      } finally {
        setDetailLoading(false);
      }
    },
    [onToast]
  );

    useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadInbox();
    });
    return () => {
      active = false;
    };
  }, [loadInbox]);

  useEffect(() => {
    if (!initialOrderId) return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const match = threads.find((t) => t.requestId === initialOrderId);
      if (match) {
        setSelectedKey(match.key);
      }
      void loadThreadMessages(match ?? null, initialOrderId);
      onConsumedInitialOrderId?.();
    });
    return () => {
      active = false;
    };
  }, [initialOrderId, threads, loadThreadMessages, onConsumedInitialOrderId]);

  useEffect(() => {
    if (!selectedThread) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadThreadMessages(selectedThread);
    });
    return () => {
      active = false;
    };
  }, [selectedThread, loadThreadMessages]);

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return threads.filter((t) => {
      if (filterMode === "UNREAD" && t.unreadFromClient <= 0) return false;
      if (filterMode === "WITH_ATTACHMENTS" && t.attachmentsCount <= 0) return false;
      if (!q) return true;
      const hay = `${t.clientName} ${t.clientPhone ?? ""} ${t.requestNumber ?? ""} ${t.returnNumber ?? ""} ${t.lastMessage?.body ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [threads, searchTerm, filterMode]);

  const handleUploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploading(true);
    try {
      const uploaded: PortalAttachmentRef[] = [];
      for (const file of list) {
        if (file.size > MAX_CLIENT_ATTACHMENT_BYTES) {
          onToast(`الملف "${file.name}" يتجاوز الحد الأقصى المسموح به (10 MB).`);
          continue;
        }
        const fd = new FormData();
        fd.set("action", "UPLOAD");
        if (selectedThread?.requestId) fd.set("requestId", selectedThread.requestId);
        if (selectedThread?.returnRequestId) fd.set("returnId", selectedThread.returnRequestId);
        if (selectedThread?.clientAccountId) fd.set("clientAccountId", selectedThread.clientAccountId);
        fd.set("file", file);

        const res = await fetch("/api/portal-admin/threads", {
          method: "POST",
          body: fd,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          attachment?: PortalAttachmentRef;
          attachments?: PortalAttachmentRef[];
        };
        const items = Array.isArray(data.attachments)
          ? data.attachments
          : data.attachment
            ? [data.attachment]
            : [];
        if (!res.ok || items.length === 0) {
          onToast(data.error || `تعذر رفع الملف ${file.name}`);
          continue;
        }
        uploaded.push(...items);
      }
      if (uploaded.length > 0) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
        onToast(`تم رفع ${uploaded.length} مرفق بنجاح`);
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSendMessage = async (meta?: ThreadMessageMetaView | null) => {
    if (!selectedThread && !threadContext?.requestId) {
      onToast("اختر محادثة عميل أو طلب شراء أولاً");
      return;
    }
    const body = messageDraft.trim();
    if (!body && pendingAttachments.length === 0) return;
    setSending(true);
    try {
      const res = await fetch("/api/portal-admin/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: selectedThread?.requestId || threadContext?.requestId || undefined,
          returnRequestId: selectedThread?.returnRequestId || threadContext?.returnRequestId || undefined,
          clientAccountId: selectedThread?.clientAccountId || undefined,
          body,
          attachments: pendingAttachments,
          meta: meta || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر إرسال الرسالة");
        return;
      }
      setMessageDraft("");
      setPendingAttachments([]);
      await Promise.all([loadThreadMessages(selectedThread, threadContext?.requestId ?? undefined), loadInbox()]);
    } finally {
      setSending(false);
    }
  };

  const runPreviewImport = useCallback(
    async (
      att: { messageId: string; url: string },
      targetType: "ORDER" | "RETURN" | "BILLING_DEDUCTION",
      reqId?: string | null
    ) => {
      setPreviewLoading(true);
      setPreviewData(null);
      try {
        const res = await fetch("/api/portal-admin/threads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "PREVIEW_SPREADSHEET_IMPORT",
            messageId: att.messageId,
            attachmentUrl: att.url,
            importTarget: targetType,
            requestId: reqId || undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          preview?: SpreadsheetPreviewResult;
        };
        if (!res.ok || !data.preview) {
          onToast(data.error || "تعذر تحليل ملف الجدول");
          return;
        }
        setPreviewData(data.preview);
      } catch {
        onToast("تعذر تحليل ملف الجدول");
      } finally {
        setPreviewLoading(false);
      }
    },
    [onToast]
  );

  const handleOpenSpreadsheetImport = (att: {
    messageId: string;
    name: string;
    url: string;
  }) => {
    const defaultTarget: "ORDER" | "RETURN" | "BILLING_DEDUCTION" = "ORDER";
    setImportTargetAttachment({ messageId: att.messageId, name: att.name, url: att.url });
    setImportTargetType(defaultTarget);
    setImportOrderMode("UNDER_REVIEW");
    setImportReasonNote("");
    const activeReqId = selectedThread?.requestId || threadContext?.requestId || null;
    void runPreviewImport({ messageId: att.messageId, url: att.url }, defaultTarget, activeReqId);
  };

  const handleCommitImport = async () => {
    if (!importTargetAttachment) return;
    const activeReqId = selectedThread?.requestId || threadContext?.requestId || null;
    setCommitLoading(true);
    try {
      const res = await fetch("/api/portal-admin/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "COMMIT_SPREADSHEET_IMPORT",
          messageId: importTargetAttachment.messageId,
          attachmentUrl: importTargetAttachment.url,
          importTarget: importTargetType,
          orderMode: importOrderMode,
          requestId: activeReqId || undefined,
          fulfillmentPreference: importFulfillment,
          pickupLocation: importFulfillment === "branch_pickup" ? importLocationNote.trim() || undefined : undefined,
          deliveryAddress: importFulfillment === "delivery" ? importLocationNote.trim() || undefined : undefined,
          reasonCode: importReturnReason,
          settlementPreference: importSettlement,
          reasonNote: importReasonNote.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        order?: { id: string; requestNumber: string };
        returnRequest?: { id: string; returnNumber: string };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر إتمام الاستيراد المباشر");
        return;
      }
      if (data.order) {
        onToast(`تم إنشاء طلب شراء (${data.order.requestNumber}) من ملف Excel/CSV بنجاح`);
      } else if (data.returnRequest) {
        onToast(`تم إنشاء طلب المرتجع / الخصم (${data.returnRequest.returnNumber}) بنجاح`);
      } else {
        onToast("تم الاستيراد بنجاح");
      }
      setImportTargetAttachment(null);
      setPreviewData(null);
      await Promise.all([
        loadInbox(),
        loadThreadMessages(selectedThread, activeReqId ?? undefined),
        Promise.resolve(onCreatedOrderOrReturn?.()),
      ]);
    } finally {
      setCommitLoading(false);
    }
  };

  const handleSendViaWhatsApp = async () => {
    const phone = selectedThread?.clientPhone?.trim() || "";
    if (!phone) {
      onToast("لا يوجد رقم جوال مسجل لهذا العميل");
      return;
    }
    const text =
      messageDraft.trim() ||
      [...messages].reverse().find((m) => m.senderType !== "CLIENT")?.body ||
      `مرحباً ${selectedThread?.clientName || ""}، بخصوص ${selectedThread?.requestNumber || selectedThread?.returnNumber || "حسابكم"}`;
    setSendingWhatsApp(true);
    try {
      const res = await fetch("/api/whatsapp-outbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "QUICK_SEND",
          eventType: "CUSTOM",
          recipientName: selectedThread?.clientName || "العميل",
          recipientPhone: phone,
          clientAccountId: selectedThread?.clientAccountId,
          requestId: selectedThread?.requestId || threadContext?.requestId || undefined,
          messageText: text,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        whatsappUrl?: string;
        messageRecord?: { dispatchChannel?: string };
      };
      if (!res.ok) {
        onToast(data.error || "تعذر الإرسال عبر واتساب");
        return;
      }
      if (data.whatsappUrl && data.messageRecord?.dispatchChannel !== "GATEWAY_API") {
        openExternalOrWhatsApp(data.whatsappUrl);
      }
      onToast(data.message || "✅ تم تجهيز/إرسال الرسالة عبر واتساب");
    } finally {
      setSendingWhatsApp(false);
    }
  };

  return (
    <div className="space-y-4 text-xs" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <MessageSquare className="w-4 h-4 text-indigo-600" />
            <span>المحادثات والمرفقات واستيراد الجداول من العملاء</span>
          </h3>
          <p className="text-slate-500 text-[11px]">
            مراجعة محادثات طلبات الشراء والمرتجعات، تحميل المرفقات (حتى 10 MB)، واستيراد ملفات Excel/CSV مباشرة إلى مسودة أو طلب شراء أو مرتجع.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadInbox()}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${inboxLoading ? "animate-spin" : ""}`} />
          <span>تحديث الصندوق</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Thread Inbox Sidebar */}
        <div className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-3 space-y-3">
          <div>
            <label htmlFor={`${uid}-search`} className="sr-only">
              بحث في المحادثات
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
              <input
                id={`${uid}-search`}
                name="staffThreadsSearch"
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="بحث باسم العميل أو رقم طلب الشراء..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 pr-8 pl-3 py-2 text-xs"
              />
            </div>
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                { id: "ALL", label: "الكل" },
                { id: "UNREAD", label: "غير مقروء" },
                { id: "WITH_ATTACHMENTS", label: "بمرفقات" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterMode(opt.id)}
                className={`flex-1 px-2 py-1 rounded-lg font-bold text-[11px] border ${
                  filterMode === opt.id
                    ? "accent-bg border-transparent"
                    : "border-slate-200 dark:border-slate-700 text-slate-600"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="space-y-1.5 max-h-[540px] overflow-y-auto">
            {filteredThreads.length === 0 ? (
              <div className="py-10 text-center text-slate-400 space-y-1">
                <Inbox className="w-6 h-6 mx-auto opacity-60" />
                <div>لا توجد محادثات مطابقة.</div>
              </div>
            ) : (
              filteredThreads.map((t) => {
                const active = selectedKey === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => {
                      setSelectedKey(t.key);
                      setPendingAttachments([]);
                    }}
                    className={`w-full text-right rounded-xl p-2.5 border transition space-y-1 ${
                      active
                        ? "border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40"
                        : "border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-extrabold text-slate-900 dark:text-slate-100 truncate">
                        {t.clientName}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {t.attachmentsCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-semibold">
                            <Paperclip className="w-2.5 h-2.5" />
                            {t.attachmentsCount}
                          </span>
                        )}
                        {t.unreadFromClient > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                            {t.unreadFromClient}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300" dir="ltr">
                        {t.requestNumber || t.returnNumber || "محادثة عامة"}
                      </span>
                      {t.lifecycleLabelAr && (
                        <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                          {t.lifecycleLabelAr}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {t.lastMessage?.body || "(مرفق بدون نص)"}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Active Conversation & Download Panel */}
        <div className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 p-4">
          {!selectedThread && !threadContext ? (
            <div className="py-16 text-center text-slate-400">
              اختر محادثة من القائمة الجانبية لعرض الرسائل والمرفقات أو استيراد جداول Excel/CSV.
            </div>
          ) : detailLoading ? (
            <div className="py-16 text-center text-slate-500">جاري تحميل المحادثة والمرفقات...</div>
          ) : (
            <div className="space-y-3">
              {selectedThread?.clientPhone && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    جوال العميل: <bdi dir="ltr" className="font-mono text-emerald-700 dark:text-emerald-300">{selectedThread.clientPhone}</bdi>
                  </div>
                  <button
                    type="button"
                    disabled={sendingWhatsApp}
                    onClick={() => void handleSendViaWhatsApp()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-[11px]"
                  >
                    <Send className="w-3 h-3" />
                    <span>{sendingWhatsApp ? "جاري الإرسال..." : "إرسال عبر واتساب"}</span>
                  </button>
                </div>
              )}
              <ThreadAttachmentsPanel
                messages={messages}
                attachmentsSummary={attachmentsSummary}
                threadContext={threadContext}
                viewerRole="STAFF"
                uploading={uploading}
                sending={sending}
                messageDraft={messageDraft}
                onMessageDraftChange={setMessageDraft}
                pendingAttachments={pendingAttachments}
                onUploadFiles={handleUploadFiles}
                onRemovePendingAttachment={(idx) =>
                  setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                }
                onSendMessage={handleSendMessage}
                onImportSpreadsheet={handleOpenSpreadsheetImport}
                onToast={onToast}
              />
            </div>
          )}
        </div>
      </div>

      {/* Direct Spreadsheet Import Preview & Validation Modal */}
      {importTargetAttachment && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="استيراد جدول بيانات من المحادثة"
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200 dark:border-slate-700 shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-700">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
                <div>
                  <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">
                    استيراد مباشر من مرفق الجدول ({importTargetAttachment.name})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    معاينة والتحقق من الأصناف وأسعار البيع قبل الإنشاء (دون أي كشف للتكلفة أو هامش الربح).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setImportTargetAttachment(null);
                  setPreviewData(null);
                }}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100"
                aria-label="إغلاق نافذة الاستيراد"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor={`${uid}-imp-target`} className="block text-[11px] font-bold text-slate-700 mb-1">
                    وجهة الاستيراد
                  </label>
                  <select
                    id={`${uid}-imp-target`}
                    name="spreadsheetImportTarget"
                    value={importTargetType}
                    onChange={(e) => {
                      const next = e.target.value as "ORDER" | "RETURN" | "BILLING_DEDUCTION";
                      setImportTargetType(next);
                      const activeReqId = selectedThread?.requestId || threadContext?.requestId || null;
                      void runPreviewImport(importTargetAttachment, next, activeReqId);
                    }}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
                  >
                    <option value="ORDER">إنشاء طلب شراء (CREQ)</option>
                    <option value="RETURN" disabled={!selectedThread?.requestId && !threadContext?.requestId}>
                      طلب مرتجع بضاعة (RMA)
                    </option>
                    <option value="BILLING_DEDUCTION" disabled={!selectedThread?.requestId && !threadContext?.requestId}>
                      خصم فاتورة / تسوية مالية (RMA)
                    </option>
                  </select>
                </div>

                {importTargetType === "ORDER" ? (
                  <>
                    <div>
                      <label htmlFor={`${uid}-imp-mode`} className="block text-[11px] font-bold text-slate-700 mb-1">
                        حالة الطلب المنشأ
                      </label>
                      <select
                        id={`${uid}-imp-mode`}
                        name="spreadsheetOrderMode"
                        value={importOrderMode}
                        onChange={(e) => setImportOrderMode(e.target.value as "DRAFT" | "UNDER_REVIEW")}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
                      >
                        <option value="UNDER_REVIEW">طلب شراء قيد المراجعة</option>
                        <option value="DRAFT">مسودة طلب شراء</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${uid}-imp-fulfill`} className="block text-[11px] font-bold text-slate-700 mb-1">
                        طريقة الاستلام / التوريد
                      </label>
                      <select
                        id={`${uid}-imp-fulfill`}
                        name="spreadsheetOrderFulfillment"
                        value={importFulfillment}
                        onChange={(e) => setImportFulfillment(e.target.value as "branch_pickup" | "delivery")}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
                      >
                        <option value="branch_pickup">استلام من المستودع / الفرع</option>
                        <option value="delivery">توصيل للعميل</option>
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label htmlFor={`${uid}-imp-reason`} className="block text-[11px] font-bold text-slate-700 mb-1">
                        سبب المرتجع / الخصم
                      </label>
                      <select
                        id={`${uid}-imp-reason`}
                        name="spreadsheetReturnReason"
                        value={importReturnReason}
                        onChange={(e) => setImportReturnReason(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
                      >
                        <option value="DAMAGED_IN_TRANSIT">تالف أثناء النقل</option>
                        <option value="NOT_AS_SPECIFIED">مخالف للمواصفات</option>
                        <option value="NEAR_EXPIRY">انتهاء صلاحية قريب</option>
                        <option value="EXCESS_QUANTITY">زيادة في الكمية</option>
                        <option value="COMMERCIAL_AGREEMENT">اتفاق تجاري</option>
                        <option value="OTHER">أخرى</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`${uid}-imp-settle`} className="block text-[11px] font-bold text-slate-700 mb-1">
                        طريقة التسوية
                      </label>
                      <select
                        id={`${uid}-imp-settle`}
                        name="spreadsheetReturnSettlement"
                        value={importSettlement}
                        onChange={(e) => setImportSettlement(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-semibold"
                      >
                        <option value="billing_deduction">خصم من الفاتورة / الرصيد</option>
                        <option value="cash_bank_refund">استرداد نقدي / تحويل بنكي</option>
                        <option value="replacement">استبدال الصنف</option>
                      </select>
                    </div>
                  </>
                )}
              </div>

              {importTargetType === "ORDER" ? (
                <div>
                  <label htmlFor={`${uid}-imp-loc`} className="block text-[11px] font-bold text-slate-700 mb-1">
                    {importFulfillment === "delivery" ? "عنوان التوصيل (اختياري)" : "فرع الاستلام (اختياري)"}
                  </label>
                  <input
                    id={`${uid}-imp-loc`}
                    name="spreadsheetLocationNote"
                    type="text"
                    value={importLocationNote}
                    onChange={(e) => setImportLocationNote(e.target.value)}
                    placeholder="اتركه فارغاً لاستخدام الإعداد الافتراضي"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor={`${uid}-imp-note`} className="block text-[11px] font-bold text-slate-700 mb-1">
                    ملاحظات إضافية للمرتجع / التسوية (اختياري)
                  </label>
                  <input
                    id={`${uid}-imp-note`}
                    name="spreadsheetReturnNote"
                    type="text"
                    value={importReasonNote}
                    onChange={(e) => setImportReasonNote(e.target.value)}
                    placeholder="مثال: وارد عبر ملف العميل المرفق"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs"
                  />
                </div>
              )}

              {/* Preview Stats & Rows Table */}
              {previewLoading ? (
                <div className="py-10 text-center text-slate-500">جاري قراءة الجدول والتحقق من الصفوف...</div>
              ) : previewData ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      صفوف صالحة: {previewData.validRowsCount}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-bold">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      تحذيرات: {previewData.warningRowsCount}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 font-bold">
                      أخطاء: {previewData.errorRowsCount}
                    </span>
                    <span className="mr-auto font-black text-indigo-700 dark:text-indigo-300">
                      الإجمالي التقديري: {formatMoney(previewData.estimatedTotal)}
                    </span>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-right text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                          <th className="p-2">#</th>
                          <th className="p-2">الحالة</th>
                          <th className="p-2">الصنف بالملف</th>
                          <th className="p-2">مطابقة الكتالوج</th>
                          <th className="p-2">الكمية / الوحدة</th>
                          <th className="p-2">سعر البيع</th>
                          <th className="p-2">الإجمالي</th>
                          <th className="p-2">ملاحظات التحقق</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                        {previewData.rows.map((row) => (
                          <tr key={row.rowIndex}>
                            <td className="p-2 font-mono">{row.rowIndex}</td>
                            <td className="p-2">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  row.rowError
                                    ? "bg-rose-100 text-rose-800"
                                    : row.needsPriceConfirmation
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-emerald-100 text-emerald-800"
                                }`}
                              >
                                {row.rowError ? "خطأ" : row.needsPriceConfirmation ? "بحاجة لمراجعة السعر" : "صالح"}
                              </span>
                            </td>
                            <td className="p-2 font-semibold">
                              {row.itemTitle || "—"}
                              {row.sku ? (
                                <span className="block text-[10px] text-slate-400 font-mono" dir="ltr">
                                  {row.sku}
                                </span>
                              ) : null}
                            </td>
                            <td className="p-2">{row.matchedFromCatalog ? "مطابق بالكتالوج" : "صنف جديد / مخصص"}</td>
                            <td className="p-2 font-mono">
                              {row.requestedQty} {row.unitLabel || row.unitCode || ""}
                            </td>
                            <td className="p-2 font-mono">{formatMoney(row.unitPrice)}</td>
                            <td className="p-2 font-mono font-bold">{formatMoney(row.lineTotal)}</td>
                            <td className="p-2 text-[11px] text-rose-700 dark:text-rose-300">
                              {row.rowError || (row.needsPriceConfirmation ? "بحاجة لتأكيد سعر البيع" : row.notes || "—")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40">
              <button
                type="button"
                onClick={() => {
                  setImportTargetAttachment(null);
                  setPreviewData(null);
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 font-bold text-slate-700 dark:text-slate-200"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={commitLoading || previewLoading || !previewData || previewData.validRowsCount <= 0}
                onClick={() => void handleCommitImport()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black"
              >
                {commitLoading ? "جاري الإنشاء..." : "اعتماد الاستيراد والإنشاء المباشر"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
