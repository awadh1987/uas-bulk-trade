"use client";

import { useEffect, useId, useState } from "react";
import { AlertTriangle, ShieldAlert, X } from "lucide-react";

export interface ConfirmActionModalProps {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "warning" | "primary";
  busy?: boolean;
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  minReasonLength?: number;
  dir?: "rtl" | "ltr";
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

/**
 * Reusable accessible RTL/LTR confirmation dialog replacing native window.confirm/window.prompt.
 */
export function ConfirmActionModal({
  open,
  title,
  description,
  confirmLabel = "تأكيد",
  cancelLabel = "إلغاء",
  tone = "warning",
  busy = false,
  requireReason = false,
  reasonLabel = "سبب الإجراء (مطلوب للتدقيق)",
  reasonPlaceholder = "اكتب السبب بوضوح...",
  minReasonLength = 5,
  dir = "rtl",
  onCancel,
  onConfirm,
}: Readonly<ConfirmActionModalProps>) {
  const uid = useId();
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        setReason("");
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const trimmed = reason.trim();
  const reasonValid = !requireReason || trimmed.length >= minReasonLength;
  const confirmBtnCls =
    tone === "danger"
      ? "bg-rose-600 hover:bg-rose-700 text-white"
      : tone === "warning"
        ? "bg-amber-600 hover:bg-amber-700 text-white"
        : "bg-emerald-700 hover:bg-emerald-800 text-white";

  const handleCancel = () => {
    setReason("");
    onCancel();
  };

  const handleConfirm = async () => {
    if (!reasonValid || busy) return;
    await onConfirm(trimmed);
    setReason("");
  };

  return (
    <div
      dir={dir}
      className="fixed inset-0 z-[90] bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      onClick={() => {
        if (!busy) handleCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                tone === "danger"
                  ? "bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
                  : tone === "warning"
                    ? "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                    : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
              }`}
            >
              {tone === "danger" ? (
                <ShieldAlert className="w-5 h-5" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-5 h-5" aria-hidden="true" />
              )}
            </span>
            <h3 id={`${uid}-title`} className="font-black text-sm text-slate-900 dark:text-slate-100">
              {title}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleCancel}
            aria-label={cancelLabel}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {description && (
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
            {description}
          </p>
        )}

        {requireReason && (
          <div className="space-y-1">
            <label htmlFor={`${uid}-reason`} className="block font-bold text-slate-700 dark:text-slate-200">
              {reasonLabel}
            </label>
            <textarea
              id={`${uid}-reason`}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <div className="flex justify-between text-[10px] text-slate-500">
              <span>{dir === "rtl" ? `الحد الأدنى: ${minReasonLength} أحرف` : `Minimum: ${minReasonLength} characters`}</span>
              <span className="tabular-nums">{trimmed.length}</span>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={handleCancel}
            className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy || !reasonValid}
            onClick={() => void handleConfirm()}
            className={`px-4 py-2 rounded-xl font-black disabled:opacity-50 ${confirmBtnCls}`}
          >
            {busy ? (dir === "rtl" ? "جارٍ التنفيذ..." : "Working...") : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
