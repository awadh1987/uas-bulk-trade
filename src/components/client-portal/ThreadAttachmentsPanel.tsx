"use client";

import { useId, useRef, useState } from "react";
import {
  Camera,
  Check,
  CheckCheck,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Send,
  Tag,
  X,
} from "lucide-react";

export const MAX_CLIENT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const THREAD_ATTACHMENT_ACCEPT = ".jpg,.jpeg,.png,.webp,.pdf,.xlsx,.csv";

export type ThreadAttachmentKind = "image" | "pdf" | "spreadsheet" | "file";

export interface PortalAttachmentRef {
  name: string;
  url: string;
  downloadUrl?: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  kind?: ThreadAttachmentKind;
}

export interface ThreadMessageMetaView {
  skuRef?: string | null;
  itemRef?: string | null;
  returnRef?: string | null;
  orderRef?: string | null;
  actionTag?: string | null;
}

export interface ThreadOfferLineView {
  lineId: string;
  proposedUnitPrice?: number;
  proposedQty?: number;
}

export interface ThreadMessageView {
  id: string;
  requestId?: string | null;
  returnRequestId?: string | null;
  contextType?: string;
  senderType: string;
  senderName: string;
  messageType: string;
  body: string;
  offer: {
    lines?: ThreadOfferLineView[];
    note?: string;
  } | null;
  offerStatus: string | null;
  offerRespondedAt?: string | null;
  meta?: ThreadMessageMetaView | null;
  isMine?: boolean;
  isReadByPeer?: boolean;
  readByClientAt?: string | null;
  readByStaffAt?: string | null;
  createdAt?: string;
  createdAtDisplay: string;
  attachments: PortalAttachmentRef[];
}

export interface ThreadAttachmentSummaryItem {
  id: string;
  messageId: string;
  senderType: string;
  senderName: string;
  name: string;
  url: string;
  downloadUrl: string;
  mimeType: string | null;
  sizeBytes: number | null;
  kind: ThreadAttachmentKind;
  createdAt: string;
  createdAtDisplay: string;
}

export interface ThreadOrderContextView {
  kind?: "ORDER" | "RETURN" | "GENERAL" | string;
  requestId?: string | null;
  returnRequestId?: string | null;
  requestNumber?: string | null;
  returnNumber?: string | null;
  referenceNumber?: string | null;
  referenceLabelAr?: string | null;
  lifecycleStatus?: string | null;
  lifecycleLabelAr?: string | null;
  clientName?: string | null;
  itemRefs?: Array<{
    id?: string;
    itemId?: string | null;
    itemName: string;
    sku?: string | null;
    qty?: number;
    unitName?: string | null;
  }>;
  returnRefs?: Array<{
    id: string;
    returnNumber: string;
    reasonLabelAr?: string | null;
    status?: string | null;
  }>;
  orderRefs?: Array<{
    id: string;
    requestNumber: string;
    lifecycleLabelAr?: string | null;
  }>;
}

const LIFECYCLE_MILESTONES: Array<{ key: string; labelAr: string }> = [
  { key: "submitted", labelAr: "مُرسل" },
  { key: "under_review", labelAr: "قيد المراجعة" },
  { key: "confirmed", labelAr: "مؤكد" },
  { key: "outbound_picking", labelAr: "قيد التجهيز والتعبئة" },
  { key: "dispatched", labelAr: "تم الشحن" },
  { key: "delivered", labelAr: "تم التسليم / التسوية" },
];

export const THREAD_QUICK_CHIPS: Array<{ labelAr: string; body: string; actionTag: string }> = [
  { labelAr: "طلب تأكيد السعر", body: "يرجى تأكيد الأسعار النهائية للطلب المرفق.", actionTag: "CONFIRM_PRICE" },
  { labelAr: "استفسار عن التوريد", body: "متى موعد التوريد والتجهيز المتوقع للطلب؟", actionTag: "SUPPLY_ETA" },
  { labelAr: "إرسال عرض/كشف Excel", body: "تم إرفاق ملف جدول البيانات للمراجعة والاعتماد.", actionTag: "SPREADSHEET" },
  { labelAr: "مستند PDF / فاتورة", body: "مرفق مستند PDF للمراجعة في ملف الطلب.", actionTag: "DOCUMENT" },
];

export function formatAttachmentBytes(sizeBytes?: number | null): string {
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return "حجم غير محدد";
  }
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function inferAttachmentKind(att: {
  kind?: string | null;
  mimeType?: string | null;
  name?: string | null;
  url?: string | null;
}): ThreadAttachmentKind {
  if (att.kind === "image" || att.kind === "pdf" || att.kind === "spreadsheet") {
    return att.kind;
  }
  const mime = (att.mimeType ?? "").toLowerCase();
  const nameOrUrl = `${att.name ?? ""} ${att.url ?? ""}`.toLowerCase();
  if (mime.startsWith("image/") || /\.(jpg|jpeg|png|webp)(\?|#|$)/.test(nameOrUrl)) {
    return "image";
  }
  if (mime === "application/pdf" || /\.pdf(\?|#|$)/.test(nameOrUrl)) {
    return "pdf";
  }
  if (
    mime.includes("spreadsheetml") ||
    mime === "text/csv" ||
    /\.(xlsx|csv)(\?|#|$)/.test(nameOrUrl)
  ) {
    return "spreadsheet";
  }
  return "file";
}

export function attachmentTypeLabelAr(kind: ThreadAttachmentKind): string {
  switch (kind) {
    case "image":
      return "صورة";
    case "pdf":
      return "PDF";
    case "spreadsheet":
      return "Excel / CSV";
    default:
      return "ملف";
  }
}

export interface ThreadAttachmentsPanelProps {
  messages: ThreadMessageView[];
  attachmentsSummary?: ThreadAttachmentSummaryItem[];
  threadContext?: ThreadOrderContextView | null;
  viewerRole: "CLIENT" | "STAFF";
  uploading?: boolean;
  sending?: boolean;
  messageDraft: string;
  onMessageDraftChange: (value: string) => void;
  pendingAttachments: PortalAttachmentRef[];
  onUploadFiles: (files: FileList | File[]) => Promise<void> | void;
  onRemovePendingAttachment: (index: number) => void;
  onSendMessage: (meta?: ThreadMessageMetaView | null) => Promise<void> | void;
  onAcceptOffer?: (messageId: string) => Promise<void> | void;
  onRejectOffer?: (messageId: string) => Promise<void> | void;
  onImportSpreadsheet?: (attachment: {
    messageId: string;
    name: string;
    url: string;
    downloadUrl?: string;
    mimeType?: string | null;
  }) => void;
  onToast?: (msg: string) => void;
  emptyText?: string;
  showSkuAndTagControls?: boolean;
}

export default function ThreadAttachmentsPanel({
  messages,
  attachmentsSummary = [],
  threadContext,
  viewerRole,
  uploading = false,
  sending = false,
  messageDraft,
  onMessageDraftChange,
  pendingAttachments,
  onUploadFiles,
  onRemovePendingAttachment,
  onSendMessage,
  onAcceptOffer,
  onRejectOffer,
  onImportSpreadsheet,
  onToast,
  emptyText = "لا توجد رسائل بعد. ابدأ المحادثة أو أرفق ملفات الطلب (حتى 10 MB).",
  showSkuAndTagControls = true,
}: ThreadAttachmentsPanelProps) {
  const uid = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    url: string;
    downloadUrl: string;
  } | null>(null);
  const [skuRefDraft, setSkuRefDraft] = useState("");
  const [returnRefDraft, setReturnRefDraft] = useState("");
  const [orderRefDraft, setOrderRefDraft] = useState("");
  const [actionTagDraft, setActionTagDraft] = useState("");

  // Deduplicated fallback if parent didn't pass explicit attachmentsSummary
  const resolvedAttachments: ThreadAttachmentSummaryItem[] =
    attachmentsSummary.length > 0
      ? attachmentsSummary
      : messages.flatMap((m) =>
          (m.attachments ?? []).map((att, idx) => ({
            id: `${m.id}_${idx}`,
            messageId: m.id,
            senderType: m.senderType,
            senderName: m.senderName,
            name: att.name,
            url: att.url,
            downloadUrl: att.downloadUrl ?? att.url,
            mimeType: att.mimeType ?? null,
            sizeBytes: att.sizeBytes ?? null,
            kind: inferAttachmentKind(att),
            createdAt: m.createdAt ?? m.createdAtDisplay,
            createdAtDisplay: m.createdAtDisplay,
          }))
        );

  const milestoneIndex = threadContext?.lifecycleStatus
    ? LIFECYCLE_MILESTONES.findIndex((m) => m.key === threadContext.lifecycleStatus)
    : -1;

  const refNumber =
    threadContext?.referenceNumber ||
    threadContext?.requestNumber ||
    threadContext?.returnNumber ||
    null;

  const handleFileSelection = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    const oversized = files.find((f) => f.size > MAX_CLIENT_ATTACHMENT_BYTES);
    if (oversized) {
      onToast?.(`الملف "${oversized.name}" يتجاوز الحد الأقصى المسموح به (10 MB).`);
      return;
    }
    await onUploadFiles(files);
  };

  const handleSubmitSend = async () => {
    const metaPayload: ThreadMessageMetaView = {};
    if (skuRefDraft.trim()) metaPayload.skuRef = skuRefDraft.trim();
    if (returnRefDraft.trim()) metaPayload.returnRef = returnRefDraft.trim();
    if (orderRefDraft.trim()) metaPayload.orderRef = orderRefDraft.trim();
    if (actionTagDraft.trim()) metaPayload.actionTag = actionTagDraft.trim();
    const hasMeta = Object.keys(metaPayload).length > 0;
    await onSendMessage(hasMeta ? metaPayload : null);
    setSkuRefDraft("");
    setReturnRefDraft("");
    setOrderRefDraft("");
    setActionTagDraft("");
  };

  const renderAttachmentBadgeIcon = (kind: ThreadAttachmentKind) => {
    if (kind === "image") return <ImageIcon className="w-4 h-4 text-sky-600 shrink-0" />;
    if (kind === "spreadsheet")
      return <FileSpreadsheet className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />;
    if (kind === "pdf") return <FileText className="w-4 h-4 text-rose-600 shrink-0" />;
    return <Paperclip className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />;
  };

  return (
    <div className="space-y-4 text-right" dir="rtl">
      {/* Order / Return Context + 6-Stage Lifecycle Strip */}
      {threadContext && (refNumber || threadContext.lifecycleStatus || (threadContext.itemRefs?.length ?? 0) > 0) && (
        <div className="rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200">
                {threadContext.returnRequestId ? "مرتجع / خصم فاتورة" : "طلب شراء"}
              </span>
              {refNumber && (
                <span className="text-xs font-extrabold text-slate-900 dark:text-slate-50" dir="ltr">
                  {refNumber}
                </span>
              )}
              {threadContext.clientName && (
                <span className="text-xs text-slate-700 dark:text-slate-300 font-medium">
                  • {threadContext.clientName}
                </span>
              )}
            </div>
            {threadContext.lifecycleLabelAr && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100">
                {threadContext.lifecycleLabelAr}
              </span>
            )}
          </div>

          {/* 6-Stage Lifecycle Milestones */}
          {milestoneIndex >= 0 && (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
              {LIFECYCLE_MILESTONES.map((step, idx) => {
                const isDone = idx <= milestoneIndex;
                const isCurrent = idx === milestoneIndex;
                return (
                  <div
                    key={step.key}
                    className={`rounded-lg px-2 py-1 text-center text-[10px] font-semibold border ${
                      isCurrent
                        ? "bg-indigo-600 text-white border-indigo-700"
                        : isDone
                          ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700"
                          : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-600"
                    }`}
                  >
                    {step.labelAr}
                  </div>
                );
              })}
            </div>
          )}

          {/* Linked Order / SKU / Return Quick-Reference Pills */}
          {((threadContext.itemRefs?.length ?? 0) > 0 ||
            (threadContext.returnRefs?.length ?? 0) > 0 ||
            (threadContext.orderRefs?.length ?? 0) > 0) && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {threadContext.orderRefs?.slice(0, 4).map((ord) => (
                <button
                  key={ord.id}
                  type="button"
                  onClick={() => setOrderRefDraft(ord.requestNumber)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700 text-[11px] text-emerald-900 dark:text-emerald-200 font-semibold"
                  title="انقر لإدراج مرجع الطلب في الرسالة"
                >
                  <span dir="ltr">{ord.requestNumber}</span>
                  {ord.lifecycleLabelAr ? <span className="text-[10px]">({ord.lifecycleLabelAr})</span> : null}
                </button>
              ))}
              {threadContext.itemRefs?.slice(0, 6).map((item, idx) => (
                <button
                  key={item.id ?? `${item.itemName}-${idx}`}
                  type="button"
                  onClick={() => setSkuRefDraft(item.sku ? `${item.sku} - ${item.itemName}` : item.itemName)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 hover:border-indigo-300 text-[11px] text-slate-800 dark:text-slate-200"
                  title="انقر لإدراج مرجع الصنف في الرسالة"
                >
                  <Tag className="w-3 h-3 text-indigo-500" />
                  <span>{item.itemName}</span>
                  {item.sku && (
                    <span className="text-[10px] text-slate-700 dark:text-slate-300" dir="ltr">
                      ({item.sku})
                    </span>
                  )}
                </button>
              ))}
              {threadContext.returnRefs?.slice(0, 4).map((ret) => (
                <button
                  key={ret.id}
                  type="button"
                  onClick={() => setReturnRefDraft(ret.returnNumber)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-[11px] text-amber-900 dark:text-amber-200"
                >
                  <span>{ret.returnNumber}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Per-Thread Attachment Download Panel */}
      <div
        data-testid="thread-attachments-download-panel"
        className="rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-3 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
            <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
            <span>لوحة مرفقات المحادثة والتحميل</span>
            <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              {resolvedAttachments.length}
            </span>
          </div>
          <span className="text-[10px] text-slate-700 dark:text-slate-300">
            الحد الأقصى للمرفق: 10 MB (صور / PDF / Excel / CSV)
          </span>
        </div>

        {resolvedAttachments.length === 0 ? (
          <div className="text-[11px] text-slate-700 dark:text-slate-300 py-1">
            لا توجد مرفقات محفوظة في هذه المحادثة حتى الآن.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto">
            {resolvedAttachments.map((att) => {
              const kind = inferAttachmentKind(att);
              const downloadHref = att.downloadUrl || att.url;
              return (
                <div
                  key={att.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50/70 dark:bg-slate-800/70 p-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {renderAttachmentBadgeIcon(kind)}
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-slate-50 truncate" title={att.name}>
                        {att.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-700 dark:text-slate-300">
                        <span className="px-1.5 py-0.2 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 font-semibold">
                          {attachmentTypeLabelAr(kind)}
                        </span>
                        <span dir="ltr">{formatAttachmentBytes(att.sizeBytes)}</span>
                        <span>• {att.createdAtDisplay}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {kind === "image" && (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxImage({
                            name: att.name,
                            url: att.url,
                            downloadUrl: downloadHref,
                          })
                        }
                        className="px-2 py-1 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-800 dark:text-slate-200"
                        title="تكبير الصورة"
                      >
                        معاينة
                      </button>
                    )}
                    {viewerRole === "STAFF" && kind === "spreadsheet" && onImportSpreadsheet && (
                      <button
                        type="button"
                        onClick={() =>
                          onImportSpreadsheet({
                            messageId: att.messageId,
                            name: att.name,
                            url: att.url,
                            downloadUrl: downloadHref,
                            mimeType: att.mimeType,
                          })
                        }
                        className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                        title="استيراد مباشر إلى طلب شراء أو مرتجع"
                      >
                        استيراد مباشر
                      </button>
                    )}
                    <a
                      href={downloadHref}
                      download={att.name}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold"
                      title={`تحميل ${att.name}`}
                    >
                      <Download className="w-3 h-3" />
                      <span>تحميل</span>
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Messages Timeline */}
      <div className="space-y-2 max-h-80 overflow-y-auto bg-slate-50 dark:bg-slate-900 rounded-xl p-3 border border-slate-300 dark:border-slate-600">
        {messages.length === 0 ? (
          <div className="text-xs text-slate-700 dark:text-slate-300 text-center py-6">{emptyText}</div>
        ) : (
          messages.map((m) => {
            const isMine =
              typeof m.isMine === "boolean"
                ? m.isMine
                : viewerRole === "CLIENT"
                  ? m.senderType === "CLIENT"
                  : m.senderType !== "CLIENT";
            return (
              <div
                key={m.id}
                className={`rounded-xl p-3 text-xs border ${
                  isMine
                    ? "bg-indigo-50/70 dark:bg-indigo-950/50 border-indigo-300 dark:border-indigo-600"
                    : "bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-900 dark:text-slate-50">{m.senderName}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300">
                      {m.senderType === "CLIENT" ? "العميل" : "فريق المبيعات"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <span>{m.createdAtDisplay}</span>
                    {isMine && (
                      <span
                        className={`inline-flex items-center gap-0.5 font-semibold ${
                          m.isReadByPeer ? "text-emerald-700 dark:text-emerald-400" : "text-slate-600 dark:text-slate-400"
                        }`}
                        title={m.isReadByPeer ? "تمت القراءة" : "مُرسل"}
                      >
                        {m.isReadByPeer ? (
                          <>
                            <CheckCheck className="w-3.5 h-3.5" />
                            <span>مقروء</span>
                          </>
                        ) : (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>مُرسل</span>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </div>

                {/* Message Metadata Chips (Order / SKU / Return / Quick Tag) */}
                {m.meta && (m.meta.orderRef || m.meta.skuRef || m.meta.itemRef || m.meta.returnRef || m.meta.actionTag) && (
                  <div className="flex flex-wrap gap-1 mb-1.5">
                    {m.meta.orderRef && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200 text-[10px] font-semibold">
                        مرجع الطلب: <bdi dir="ltr">{m.meta.orderRef}</bdi>
                      </span>
                    )}
                    {(m.meta.skuRef || m.meta.itemRef) && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200 text-[10px] font-semibold">
                        مرجع الصنف: {m.meta.skuRef || m.meta.itemRef}
                      </span>
                    )}
                    {m.meta.returnRef && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 text-[10px] font-semibold">
                        مرجع المرتجع: {m.meta.returnRef}
                      </span>
                    )}
                    {m.meta.actionTag && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 text-[10px] font-semibold">
                        {m.meta.actionTag}
                      </span>
                    )}
                  </div>
                )}

                {m.body && <p className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">{m.body}</p>}

                {/* Structured Price/Qty Offer Card */}
                {m.messageType === "OFFER_CARD" && m.offer && (
                  <div className="mt-2 p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-amber-900">عرض سعر / تعديل كميات من الإدارة</span>
                      {m.offerStatus && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200">
                          {m.offerStatus === "ACCEPTED"
                            ? "تمت الموافقة"
                            : m.offerStatus === "REJECTED"
                              ? "مرفوض"
                              : "بانتظار الرد"}
                        </span>
                      )}
                    </div>
                    {m.offer.note && <div className="text-amber-900 dark:text-amber-200">{m.offer.note}</div>}
                    {viewerRole === "CLIENT" && m.offerStatus === "PENDING" && onAcceptOffer && onRejectOffer && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => onAcceptOffer(m.id)}
                          className="px-3 py-1 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700"
                        >
                          موافقة وتطبيق
                        </button>
                        <button
                          type="button"
                          onClick={() => onRejectOffer(m.id)}
                          className="px-3 py-1 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700"
                        >
                          رفض
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Message Attachments */}
                {m.attachments && m.attachments.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {m.attachments.map((att, idx) => {
                      const kind = inferAttachmentKind(att);
                      const dlUrl = att.downloadUrl || att.url;
                      return (
                        <div
                          key={`${m.id}-att-${idx}`}
                          className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 p-2 flex flex-col gap-1.5"
                        >
                          {kind === "image" && (
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({ name: att.name, url: att.url, downloadUrl: dlUrl })
                              }
                              className="block text-right group relative overflow-hidden rounded-md border border-slate-300 dark:border-slate-600 max-w-xs"
                              title="انقر لتكبير الصورة"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={att.url}
                                alt={att.name}
                                className="max-h-40 w-auto object-cover rounded-md group-hover:opacity-90 transition"
                              />
                            </button>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {renderAttachmentBadgeIcon(kind)}
                              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate max-w-[200px]">
                                {att.name}
                              </span>
                              <span className="text-[10px] text-slate-700 dark:text-slate-300" dir="ltr">
                                ({formatAttachmentBytes(att.sizeBytes)})
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {viewerRole === "STAFF" && kind === "spreadsheet" && onImportSpreadsheet && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onImportSpreadsheet({
                                      messageId: m.id,
                                      name: att.name,
                                      url: att.url,
                                      downloadUrl: dlUrl,
                                      mimeType: att.mimeType,
                                    })
                                  }
                                  className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700"
                                >
                                  استيراد إلى طلب/مرتجع
                                </button>
                              )}
                              <a
                                href={att.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-[11px] text-slate-700 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>فتح</span>
                              </a>
                              <a
                                href={dlUrl}
                                download={att.name}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"
                              >
                                <Download className="w-3 h-3" />
                                <span>تحميل</span>
                              </a>
                            </div>
                          </div>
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

      {/* Quick Action Chips */}
      <div className="flex flex-wrap gap-1.5">
        {THREAD_QUICK_CHIPS.map((chip) => (
          <button
            key={chip.actionTag}
            type="button"
            onClick={() => {
              onMessageDraftChange(messageDraft ? `${messageDraft}\n${chip.body}` : chip.body);
              setActionTagDraft(chip.labelAr);
            }}
            className="px-2.5 py-1 rounded-full border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:border-indigo-300 text-[11px] font-semibold text-slate-800 dark:text-slate-200"
          >
            + {chip.labelAr}
          </button>
        ))}
      </div>

      {/* Pending Uploaded Attachments Preview */}
      {pendingAttachments.length > 0 && (
        <div className="rounded-xl border border-indigo-300 dark:border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/40 p-2.5 space-y-1.5">
          <div className="text-[11px] font-bold text-indigo-900">
            مرفقات جاهزة للإرسال ({pendingAttachments.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {pendingAttachments.map((att, idx) => (
              <div
                key={`${att.url}-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-600 text-xs"
              >
                {renderAttachmentBadgeIcon(inferAttachmentKind(att))}
                <span className="max-w-[160px] truncate font-medium text-slate-900 dark:text-slate-100">{att.name}</span>
                <span className="text-[10px] text-slate-700 dark:text-slate-300" dir="ltr">
                  {formatAttachmentBytes(att.sizeBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemovePendingAttachment(idx)}
                  className="text-slate-600 dark:text-slate-400 hover:text-rose-600"
                  aria-label={`إزالة ${att.name}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Optional Order / SKU / Return / Tag Reference Inputs */}
      {showSkuAndTagControls && (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <div>
            <label htmlFor={`${uid}-ord`} className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-0.5">
              مرجع الطلب (اختياري)
            </label>
            <input
              id={`${uid}-ord`}
              name="threadOrderRef"
              type="text"
              value={orderRefDraft}
              onChange={(e) => setOrderRefDraft(e.target.value)}
              placeholder="مثال: CREQ-2026..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor={`${uid}-sku`} className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-0.5">
              مرجع الصنف / SKU (اختياري)
            </label>
            <input
              id={`${uid}-sku`}
              name="threadSkuRef"
              type="text"
              value={skuRefDraft}
              onChange={(e) => setSkuRefDraft(e.target.value)}
              placeholder="مثال: SKU-104"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor={`${uid}-ret`} className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-0.5">
              مرجع مرتجع (اختياري)
            </label>
            <input
              id={`${uid}-ret`}
              name="threadReturnRef"
              type="text"
              value={returnRefDraft}
              onChange={(e) => setReturnRefDraft(e.target.value)}
              placeholder="مثال: RMA-2026..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor={`${uid}-tag`} className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-0.5">
              وسم / تصنيف (اختياري)
            </label>
            <input
              id={`${uid}-tag`}
              name="threadActionTag"
              type="text"
              value={actionTagDraft}
              onChange={(e) => setActionTagDraft(e.target.value)}
              placeholder="تأكيد سعر / استفسار توريد"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      )}

      {/* Composer: File Upload + Camera Capture + Textarea/Input + Send */}
      <div className="space-y-2 pb-24 md:pb-20" data-testid="thread-composer">
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            id={`${uid}-file`}
            name="threadAttachmentFile"
            type="file"
            multiple
            accept={THREAD_ATTACHMENT_ACCEPT}
            className="hidden"
            onChange={(e) => {
              void handleFileSelection(e.target.files);
              e.target.value = "";
            }}
          />
          <label
            htmlFor={`${uid}-file`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-400 dark:border-slate-500 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
          >
            <Paperclip className="w-3.5 h-3.5 text-indigo-600" />
            <span>{uploading ? "جاري الرفع..." : "إرفاق ملف (حتى 10 MB)"}</span>
          </label>

          <input
            ref={cameraInputRef}
            id={`${uid}-camera`}
            name="threadCameraCapture"
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              void handleFileSelection(e.target.files);
              e.target.value = "";
            }}
          />
          <label
            htmlFor={`${uid}-camera`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-400 dark:border-slate-500 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
            <span>تصوير بالكاميرا</span>
          </label>

          <span className="text-[11px] text-slate-700 dark:text-slate-300">
            JPG, PNG, WEBP, PDF, XLSX, CSV
          </span>
        </div>

        <div className="flex items-end gap-2">
          <div className="flex-1">
            <label htmlFor={`${uid}-body`} className="sr-only">
              نص الرسالة في المحادثة
            </label>
            <textarea
              id={`${uid}-body`}
              name="threadMessageBody"
              rows={2}
              value={messageDraft}
              onChange={(e) => onMessageDraftChange(e.target.value)}
              placeholder="اكتب رسالتك أو ملاحظاتك حول الطلب أو الملف المرفق..."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-600 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 resize-y"
            />
          </div>
          <button
            type="button"
            disabled={sending || uploading || (!messageDraft.trim() && pendingAttachments.length === 0)}
            onClick={() => void handleSubmitSend()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? "جاري الإرسال..." : "إرسال"}</span>
          </button>
        </div>
      </div>

      {/* Tap-to-enlarge Image Lightbox */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.name}
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-3xl w-full overflow-hidden shadow-2xl border border-slate-300 dark:border-slate-600">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-300 dark:border-slate-600">
              <span className="text-sm font-bold text-slate-900 dark:text-slate-50 truncate">{lightboxImage.name}</span>
              <div className="flex items-center gap-2">
                <a
                  href={lightboxImage.downloadUrl}
                  download={lightboxImage.name}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تحميل</span>
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                  aria-label="إغلاق معاينة الصورة"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 bg-slate-100 dark:bg-slate-800 flex items-center justify-center max-h-[75vh] overflow-auto">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightboxImage.url}
                alt={lightboxImage.name}
                className="max-h-[68vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
