"use client";

import { useState } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";

export interface BulkDeletePreviewItem {
  id: string;
  sku?: string | null;
  nameAr: string;
}

export interface CatalogBulkDeleteModalProps {
  open: boolean;
  onClose: () => void;
  items: BulkDeletePreviewItem[];
  batchLabel?: string | null;
  batchDiffSummary?: { createCount?: number; updateCount?: number } | null;
  loading?: boolean;
  onConfirm: (referencedPolicy: "ARCHIVE" | "SKIP") => Promise<void> | void;
}

export function CatalogBulkDeleteModal({
  open,
  onClose,
  items,
  batchLabel,
  batchDiffSummary,
  loading = false,
  onConfirm,
}: CatalogBulkDeleteModalProps) {
  const [referencedPolicy, setReferencedPolicy] = useState<"ARCHIVE" | "SKIP">("ARCHIVE");

  if (!open) return null;

  const preview = items.slice(0, 6);
  const remaining = Math.max(0, items.length - preview.length);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
      dir="rtl"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 bg-rose-50 border-b border-rose-200">
          <div className="flex items-center gap-2.5 text-rose-800">
            <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600" />
            <div>
              <h3 className="text-sm font-black">
                {batchLabel ? `تنظيف وحذف دفعة الاستيراد (${batchLabel})` : "تأكيد الحذف الجماعي للأصناف (حذف المحدد)"}
              </h3>
              <p className="text-[11px] font-bold text-rose-700/80 mt-0.5">
                سيتم حذف بطاقات الكتالوج الموحد وبوابة العملاء للأصناف غير المرتبطة بحركات مالية أو مخزنية.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="p-1.5 rounded-lg text-rose-700 hover:bg-rose-100 transition disabled:opacity-50"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-right">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-xs font-black text-slate-700 mb-2">
              {batchLabel
                ? `عدد الأصناف المستوردة ضمن الدفعة:`
                : `عدد الأصناف المحددة:`}{" "}
              <span className="text-rose-700">{items.length}</span>
            </div>
            {batchLabel && batchDiffSummary && (
              <div className="mb-2 flex flex-wrap gap-2 text-[11px] font-bold">
                {(batchDiffSummary.createCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800">
                    إنشاء جديد (سيُحذف/يُؤرشف): {batchDiffSummary.createCount}
                  </span>
                )}
                {(batchDiffSummary.updateCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800">
                    أصناف محدثة (ستُستعاد لحالتها السابقة): {batchDiffSummary.updateCount}
                  </span>
                )}
              </div>
            )}
            {preview.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {preview.map((it) => (
                  <span
                    key={it.id}
                    className="inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700"
                  >
                    {it.sku && <span className="font-mono text-[10px] text-slate-500">{it.sku}</span>}
                    <span>{it.nameAr}</span>
                  </span>
                ))}
                {remaining > 0 && (
                  <span className="inline-flex items-center rounded-lg bg-slate-200/80 px-2 py-1 text-[11px] font-black text-slate-700">
                    +{remaining} أخرى
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-black text-slate-800">
              ماذا عن الأصناف المرتبطة بفواتير أو حركات مخزنية سابقة؟
            </div>
            <label
              className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                referencedPolicy === "ARCHIVE"
                  ? "border-amber-400 bg-amber-50/70"
                  : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <input id="fld-catalogbulkdeletemodal-1"
                type="radio"
                name="catalog-bulk-delete-policy"
                checked={referencedPolicy === "ARCHIVE"}
                onChange={() => setReferencedPolicy("ARCHIVE")}
                className="mt-0.5 accent-amber-600"
              />
              <div>
                <div className="text-xs font-black text-slate-800">
                  حذف غير المرتبط نهائياً + أرشفة وإخفاء المرتبط (موصى به)
                </div>
                <div className="text-[11px] font-bold text-slate-600 mt-0.5">
                  تُحذف الأصناف النظيفة نهائياً، بينما تُؤرشف الأصناف ذات الحركات وتُخفى من بوابة العملاء لحماية القيود المحاسبية.
                </div>
              </div>
            </label>

            <label
              className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                referencedPolicy === "SKIP"
                  ? "border-indigo-400 bg-indigo-50/60"
                  : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <input id="fld-catalogbulkdeletemodal-2"
                type="radio"
                name="catalog-bulk-delete-policy"
                checked={referencedPolicy === "SKIP"}
                onChange={() => setReferencedPolicy("SKIP")}
                className="mt-0.5 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-black text-slate-800">
                  حذف غير المرتبط فقط وتخطي الأصناف المرتبطة
                </div>
                <div className="text-[11px] font-bold text-slate-600 mt-0.5">
                  تبقى الأصناف المرتبطة بفواتير أو أرصدة مخزنية كما هي دون تعديل أو أرشفة.
                </div>
              </div>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 bg-slate-50 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-black hover:bg-slate-100 disabled:opacity-50"
          >
            إلغاء
          </button>
          <button
            type="button"
            data-testid="confirm-bulk-delete-catalog-btn"
            onClick={() => onConfirm(referencedPolicy)}
            disabled={loading || (items.length === 0 && !batchLabel)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-black hover:bg-rose-700 shadow-sm disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{loading ? "جاري التنفيذ..." : "حذف المحدد"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
