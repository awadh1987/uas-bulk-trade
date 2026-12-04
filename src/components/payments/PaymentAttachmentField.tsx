"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Camera, FileText, Loader2, ScanText, Upload, X } from "lucide-react";
import {
  PAYMENT_ATTACHMENT_ACCEPT,
  validatePaymentAttachment,
  type PaymentFieldSuggestions,
} from "@/lib/attachments/paymentAttachment";
import { cleanupScanImage } from "@/lib/attachments/scanCleanup";
import { useProcessing } from "@/components/processing/ProcessingOverlayProvider";

export interface AttachmentProcessResult {
  /** Server attachment id when the file was persisted (subscription / ERP flows). */
  attachmentId?: string;
  text?: string;
  fields?: PaymentFieldSuggestions;
}

export interface PaymentAttachmentFieldProps {
  isAr: boolean;
  /** Prefix for DOM ids so several instances can coexist on one page. */
  idPrefix?: string;
  required?: boolean;
  disabled?: boolean;
  /** Persist and/or OCR the (already cleaned) file. Return null when the server step failed. */
  process: (file: File) => Promise<AttachmentProcessResult | null>;
  /** Called with OCR suggestions; the parent decides which fields to prefill (never overwriting edits). */
  onSuggestions?: (fields: PaymentFieldSuggestions, rawText: string) => void;
  /** Called when the selected attachment changes (file selected → id, removed → null). */
  onChange?: (value: { file: File; attachmentId?: string } | null) => void;
}

type Status = "idle" | "processing" | "done" | "empty" | "failed";

const FIELD_LABEL_AR: Record<keyof PaymentFieldSuggestions, string> = {
  reference: "رقم المرجع",
  sender: "اسم المحوّل",
  amount: "المبلغ",
  currency: "العملة",
  date: "التاريخ",
};
const FIELD_LABEL_EN: Record<keyof PaymentFieldSuggestions, string> = {
  reference: "Reference",
  sender: "Sender",
  amount: "Amount",
  currency: "Currency",
  date: "Date",
};

/**
 * Reusable payment proof attachment: PDF / PNG / JPEG / WebP upload, camera scan capture with
 * contrast/crop cleanup, preview + remove, and OCR-driven suggestions. OCR is advisory only.
 */
export function PaymentAttachmentField({
  isAr,
  idPrefix,
  required,
  disabled,
  process,
  onSuggestions,
  onChange,
}: PaymentAttachmentFieldProps) {
  const autoId = useId();
  const uid = idPrefix || autoId;
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Array<keyof PaymentFieldSuggestions>>([]);
  const [enhance, setEnhance] = useState(true);
  const runId = useRef(0);
  const processing = useProcessing();

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const pick = useCallback(
    async (picked: File | null, fromCamera: boolean) => {
      if (!picked) return;
      setError(null);
      const v = validatePaymentAttachment({ type: picked.type, size: picked.size });
      if (!v.ok) {
        setError(isAr ? v.messageAr : v.messageEn);
        return;
      }
      const myRun = ++runId.current;
      setStatus("processing");
      setFound([]);
      let working = picked;
      if (picked.type.startsWith("image/") && (fromCamera || enhance)) {
        working = await cleanupScanImage(picked);
      }
      if (myRun !== runId.current) return;
      setFile(working);
      setPreviewUrl(working.type.startsWith("image/") ? URL.createObjectURL(working) : null);
      const endOverlay = processing.begin({ ar: "جارٍ رفع الإثبات وقراءة النص…", en: "Uploading proof & scanning text…" });
      try {
        const res = await process(working);
        if (myRun !== runId.current) return;
        if (!res) {
          setStatus("failed");
          onChange?.({ file: working });
          return;
        }
        onChange?.({ file: working, attachmentId: res.attachmentId });
        const fields = res.fields || {};
        const keys = (Object.keys(fields) as Array<keyof PaymentFieldSuggestions>).filter(
          (k) => fields[k] !== undefined && fields[k] !== ""
        );
        if (keys.length > 0) {
          setFound(keys);
          setStatus("done");
          onSuggestions?.(fields, res.text || "");
        } else {
          setStatus("empty");
        }
      } catch {
        if (myRun === runId.current) {
          setStatus("failed");
          onChange?.({ file: working });
        }
      } finally {
        endOverlay();
      }
    },
    [enhance, isAr, onChange, onSuggestions, process, processing]
  );

  function remove() {
    runId.current++;
    setFile(null);
    setPreviewUrl(null);
    setStatus("idle");
    setFound([]);
    setError(null);
    onChange?.(null);
  }

  const btn =
    "inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold min-h-11 cursor-pointer";
  const labels = isAr ? FIELD_LABEL_AR : FIELD_LABEL_EN;

  return (
    <div className="space-y-2" data-testid="payment-attachment-field" dir={isAr ? "rtl" : "ltr"}>
      <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
        {isAr ? "إرفاق إثبات الدفع (PDF أو صورة، حتى 8 ميجابايت)" : "Payment proof (PDF or image, up to 8 MB)"}
        {required ? " *" : ""}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label
          htmlFor={`${uid}-file`}
          className={`${btn} border-emerald-600 text-emerald-800 dark:text-emerald-300 ${disabled ? "opacity-50 pointer-events-none" : ""}`}
        >
          <Upload className="w-4 h-4" aria-hidden="true" />
          <span>{isAr ? "اختيار ملف" : "Choose file"}</span>
          <input
            id={`${uid}-file`}
            name="paymentProofFile"
            type="file"
            accept={PAYMENT_ATTACHMENT_ACCEPT}
            className="sr-only"
            disabled={disabled}
            onChange={(e) => {
              void pick(e.target.files?.[0] || null, false);
              e.target.value = "";
            }}
          />
        </label>
        <label
          htmlFor={`${uid}-camera`}
          className={`${btn} border-indigo-600 text-indigo-800 dark:text-indigo-300 ${disabled ? "opacity-50 pointer-events-none" : ""}`}
        >
          <Camera className="w-4 h-4" aria-hidden="true" />
          <span>{isAr ? "مسح بالكاميرا" : "Scan with camera"}</span>
          <input
            id={`${uid}-camera`}
            name="paymentProofCamera"
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            disabled={disabled}
            onChange={(e) => {
              void pick(e.target.files?.[0] || null, true);
              e.target.value = "";
            }}
          />
        </label>
        <label htmlFor={`${uid}-enhance`} className="inline-flex items-center gap-2 text-xs min-h-11 text-slate-700 dark:text-slate-200">
          <input
            id={`${uid}-enhance`}
            name="paymentProofEnhance"
            type="checkbox"
            checked={enhance}
            onChange={(e) => setEnhance(e.target.checked)}
          />
          {isAr ? "تحسين المسح (قص وتباين)" : "Clean up scan (crop & contrast)"}
        </label>
      </div>

      {file && (
        <div className="flex items-start gap-3 rounded-xl border border-slate-300 dark:border-slate-600 p-2" data-testid="payment-attachment-preview">
          {previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={previewUrl} alt={isAr ? "معاينة إثبات الدفع" : "Payment proof preview"} className="w-20 h-20 object-cover rounded-lg bg-slate-100" />
          ) : (
            <span className="w-20 h-20 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
              <FileText className="w-8 h-8 text-slate-500" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 flex-1 space-y-1 text-xs">
            <bdi dir="ltr" className="block font-mono truncate text-slate-800 dark:text-slate-100">{file.name}</bdi>
            <bdi dir="ltr" className="block text-slate-500">{(file.size / 1024).toFixed(0)} KB</bdi>
            <div aria-live="polite" className="text-slate-700 dark:text-slate-200">
              {status === "processing" && (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  {isAr ? "جارٍ الرفع وقراءة النص…" : "Uploading & reading text…"}
                </span>
              )}
              {status === "done" && (
                <span className="inline-flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300">
                  <ScanText className="w-3.5 h-3.5" aria-hidden="true" />
                  {isAr ? "تم اقتراح: " : "Suggested: "}
                  {found.map((k) => labels[k]).join("، ")}
                  {isAr ? " — راجعها وعدّلها عند الحاجة" : " — review and edit as needed"}
                </span>
              )}
              {status === "empty" && (
                <span>{isAr ? "لم يُستخرج نص؛ أدخل البيانات يدوياً." : "No text detected; please enter the details manually."}</span>
              )}
              {status === "failed" && (
                <span className="text-amber-800 dark:text-amber-300">
                  {isAr ? "تعذّرت القراءة الآلية؛ يمكنك إكمال البيانات يدوياً." : "Automatic reading failed; you can still enter the details manually."}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={remove}
            aria-label={isAr ? "إزالة المرفق" : "Remove attachment"}
            className="rounded-lg border border-slate-300 dark:border-slate-600 p-2 min-h-9 min-w-9 text-slate-700 dark:text-slate-200 hover:border-rose-600"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-400">
          {error}
        </p>
      )}
    </div>
  );
}
