"use client";

import React, { useEffect, useState } from "react";
import { CheckCircle2, Clock, FileEdit, X, XCircle } from "lucide-react";
import { fmtNum } from "@/lib/formulas";
import { formatIsoToDmy, formatMoney } from "@/lib/uiFormatters";
import {
  getCatalogThemeStyles,
  normalizeCatalogTheme,
} from "@/components/client-portal/PortalCatalogViewThemeBar";
import type {
  AfterSaleRequestType,
  AfterSaleRequestView,
  KioskSafeInvoiceLookupView,
} from "@/lib/sales/afterSaleControlEngine";
import type { ThemeName } from "@/types/uas";

const TYPE_LABEL_AR: Record<AfterSaleRequestType, string> = {
  PARTIAL_RETURN: "مرتجع جزئي",
  FULL_REFUND: "استرداد وإلغاء كامل",
  EDIT_INVOICE: "تعديل فاتورة",
};

interface ClientPortalAfterSaleModalProps {
  invoiceId: string;
  invoiceNumber: string;
  portalTheme?: ThemeName;
  apiUrl: (path: string) => string;
  resolveHeaders: () => Record<string, string>;
  onClose: () => void;
  onSubmitted: (reqNumber: string) => Promise<void> | void;
}

export function ClientPortalAfterSaleModal({
  invoiceId,
  invoiceNumber,
  portalTheme,
  apiUrl,
  resolveHeaders,
  onClose,
  onSubmitted,
}: ClientPortalAfterSaleModalProps) {
  const styles = getCatalogThemeStyles(normalizeCatalogTheme(portalTheme), false);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<KioskSafeInvoiceLookupView | null>(null);
  const [requestType, setRequestType] = useState<AfterSaleRequestType>("PARTIAL_RETURN");
  const [reason, setReason] = useState("");
  const [lineQtys, setLineQtys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(
      apiUrl(`/api/client-portal/statement?action=invoice_lines&invoiceId=${encodeURIComponent(invoiceId)}`),
      {
        cache: "no-store",
        credentials: "include",
        headers: resolveHeaders(),
      }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { invoice?: KioskSafeInvoiceLookupView } | null) => {
        if (!active) return;
        if (d?.invoice) {
          setDetail(d.invoice);
          const init: Record<string, string> = {};
          for (const l of d.invoice.lines) init[l.id] = String(l.quantity);
          setLineQtys(init);
        } else {
          setError("تعذر تحميل بنود هذه الفاتورة.");
        }
      })
      .catch(() => {
        if (active) setError("تعذر الاتصال بالخادم.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [invoiceId, apiUrl, resolveHeaders]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const requestedLines = (detail?.lines || [])
        .map((l) => ({
          invoiceItemId: l.id,
          quantity: Math.max(0, Number(lineQtys[l.id] || 0)),
        }))
        .filter((l) => l.quantity > 0);

      const res = await fetch(apiUrl("/api/client-portal/statement"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": `portal-asr-${invoiceId}-${Date.now()}`,
          ...resolveHeaders(),
        },
        body: JSON.stringify({
          action: "SUBMIT_AFTER_SALE_REQUEST",
          invoiceId,
          requestType,
          reason: reason.trim(),
          requestedLines,
        }),
      });
      const d = (await res.json()) as { error?: string; request?: { requestNumber: string } };
      if (!res.ok || !d.request) {
        setError(d.error || "تعذر إرسال طلب ما بعد البيع.");
        return;
      }
      await onSubmitted(d.request.requestNumber);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
    >
      <div
        data-testid="portal-after-sale-modal"
        className={`sm-modal-pop rounded-3xl max-w-lg w-full p-5 sm:p-6 space-y-4 ${styles.modalSurface}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className={`font-black text-sm flex items-center gap-2 ${styles.heading}`}>
            <FileEdit className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>طلب ما بعد البيع — فاتورة {invoiceNumber}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`p-1.5 rounded-xl ${styles.secondaryBtn}`}
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className={`text-[11px] font-bold ${styles.muted}`}>
          يُرسل طلبك للمراجعة والاعتماد من قبل فريق المبيعات والمحاسبة — لا يتم أي تعديل أو استرداد مباشر قبل الموافقة.
        </p>

        {loading ? (
          <div className={`p-6 text-center text-xs font-bold ${styles.muted}`}>
            جاري تحميل بنود الفاتورة...
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "PARTIAL_RETURN", label: "مرتجع جزئي" },
                  { id: "FULL_REFUND", label: "استرداد كامل" },
                  { id: "EDIT_INVOICE", label: "تعديل فاتورة" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRequestType(opt.id)}
                  className={`py-2 px-2 rounded-xl font-extrabold text-[11px] ${
                    requestType === opt.id ? styles.ctaBtn : styles.secondaryBtn
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {detail && requestType !== "FULL_REFUND" && (
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                <div className={`font-extrabold ${styles.muted}`}>
                  {requestType === "PARTIAL_RETURN"
                    ? "حدد الكمية المطلوب إرجاعها لكل صنف (0 = بدون إرجاع):"
                    : "حدد الكميات المقترحة للتعديل:"}
                </div>
                {detail.lines.map((l) => (
                  <div
                    key={l.id}
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-xl ${styles.card}`}
                  >
                    <div className="min-w-0">
                      <div className={`font-bold truncate ${styles.heading}`}>{l.description}</div>
                      <div className={`text-[10px] ${styles.muted}`}>
                        المفوتر: {fmtNum(l.quantity)} {l.unitLabel} × {fmtNum(l.unitPrice)}
                      </div>
                    </div>
                    <input id={String("fld-clientportalaftersalepanel-1")} name="fld_clientportalaftersalepanel_2" aria-label="قيمة رقمية / Number"
                      type="number"
                      min="0"
                      max={requestType === "PARTIAL_RETURN" ? l.quantity : undefined}
                      step="any"
                      value={lineQtys[l.id] ?? "0"}
                      onChange={(e) =>
                        setLineQtys((prev) => ({ ...prev, [l.id]: e.target.value }))
                      }
                      className={`w-20 rounded-xl px-2 py-1.5 text-center font-mono font-bold ${styles.modalInput}`}
                    />
                  </div>
                ))}
              </div>
            )}

            <textarea id="fld-clientportalaftersalepanel-3" name="fld_clientportalaftersalepanel_4" aria-label="اكتب سبب الطلب بوضوح للمراجعة والاعتماد..."
              required
              rows={2}
              dir="rtl"
              data-testid="portal-asr-reason-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="اكتب سبب الطلب بوضوح للمراجعة والاعتماد..."
              className={`w-full rounded-xl px-3.5 py-2.5 font-bold text-right ${styles.modalInput}`}
            />

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-400/50 text-rose-600 dark:text-rose-300 font-bold">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className={`px-4 py-2 rounded-xl text-xs ${styles.secondaryBtn}`}
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busy || !reason.trim()}
                data-testid="portal-asr-submit-btn"
                className={`px-5 py-2 rounded-xl text-xs font-black disabled:opacity-45 ${styles.ctaBtn}`}
              >
                {busy ? "جاري الإرسال..." : "إرسال الطلب للإدارة"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function ClientPortalAfterSaleHistory({
  requests,
}: {
  requests: AfterSaleRequestView[];
}) {
  if (requests.length === 0) return null;

  return (
    <div
      data-testid="portal-after-sale-history"
      className="kiosk-panoramic-stage mt-4 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 p-4 space-y-3"
    >
      <div className="font-black text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
        <FileEdit className="w-4 h-4 text-indigo-600" />
        <span>سجل طلبات ما بعد البيع (المرتجعات والاسترداد وتعديل الفواتير) ({requests.length})</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
        {requests.map((r) => {
          const isPending = r.requestStatus === "PENDING_STAFF_APPROVAL";
          const isApproved = r.requestStatus === "APPROVED_EXECUTED";
          return (
            <div
              key={r.id}
              data-testid={`portal-asr-history-card-${r.requestNumber}`}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-black flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-indigo-700 dark:text-indigo-300">
                      {r.requestNumber}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200 text-[10px] font-extrabold">
                      {TYPE_LABEL_AR[r.requestType]}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                    فاتورة: {r.invoiceNumber} • {formatIsoToDmy(r.createdAt.slice(0, 10))}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold inline-flex items-center gap-1 shrink-0 ${
                    isPending
                      ? "bg-amber-100 text-amber-900"
                      : isApproved
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {isPending ? (
                    <Clock className="w-3 h-3" />
                  ) : isApproved ? (
                    <CheckCircle2 className="w-3 h-3" />
                  ) : (
                    <XCircle className="w-3 h-3" />
                  )}
                  <span>
                    {isPending ? "بانتظار الاعتماد" : isApproved ? "معتمد ومنفّذ" : "مرفوض"}
                  </span>
                </span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                <strong>السبب:</strong> {r.reason}
              </div>
              {r.executedDocumentNumber && (
                <div className="text-[11px] font-mono font-bold text-emerald-700 dark:text-emerald-300">
                  المستند الصادر (إشعار دائن / فاتورة معدّلة): {r.executedDocumentNumber}
                  {r.executedRefundAmount > 0
                    ? ` • مسترد: ${formatMoney(r.executedRefundAmount, r.currency)}`
                    : ""}
                </div>
              )}
              {r.reviewNotes && (
                <div className="text-[11px] text-slate-500">
                  <strong>ملاحظة الإدارة:</strong> {r.reviewNotes}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
