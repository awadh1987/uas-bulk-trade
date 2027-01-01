"use client";

import React, { useId, useEffect, useMemo, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import type { UasAuditLog } from "@/types/uas";
import { EmptyState } from "@/components/EmptyState";
import { type TradingSectorMode } from "@/lib/sectorTerminology";
import { formatIsoToDmy } from "@/lib/uiFormatters";

function createIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

interface MonthlyPeriodRow {
  id: string;
  year: number;
  month: number;
  code: string;
  nameAr: string;
  nameEn: string;
  startDate: string;
  endDate: string;
  status: "OPEN" | "SOFT_CLOSED" | "HARD_CLOSED";
  notes?: string | null;
}

interface PeriodChecklistPayload {
  periodCode: string;
  canHardClose: boolean;
  checks: {
    pendingApprovals: number;
    trialBalanceBalanced: boolean;
    unpostedFixedAssetDepreciations: number;
    isArTiedToGl: boolean;
    isApTiedToGl: boolean;
    isInventoryTiedToGl: boolean;
    isTreasuryTiedToGl: boolean;
  };
}

interface DiffAuditRecord {
  id: string;
  action: string;
  entity: string;
  entityId: string;
  details: {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    [key: string]: unknown;
  } | null;
  timestamp: string;
  user?: {
    id: string;
    name: string;
    fullName?: string | null;
    role: string;
  } | null;
}

function formatAuditValue(val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

interface AuditTabProps {
  projects: Array<{ id: string; code?: string; name: string; harvests: string[] }>;
  lockedPeriods: Record<string, boolean>;
  auditLogs: UasAuditLog[];
  sector?: TradingSectorMode;
  readOnly?: boolean;
  canLock?: boolean;
  canPost?: boolean;
  onTogglePeriodLock: (key: string) => Promise<void>;
  onPostAdjustment: (payload: {
    key: string;
    periodLabel: string;
    reason: string;
    amount: number;
  }) => Promise<boolean>;
  onExportExcel: () => void;
  onToast: (msg: string) => void;
}

export function AuditTab({
  projects,
  lockedPeriods,
  auditLogs,
  readOnly = false,
  canLock = true,
  canPost = true,
  onTogglePeriodLock,
  onPostAdjustment,
  onExportExcel,
  onToast,
}: AuditTabProps) {
  const formUid = useId();
  const { confirmAction, confirmDialog } = useConfirmAction("rtl");
  const pairs = useMemo(() => {
    const list: Array<{ key: string; label: string }> = [];
    projects.forEach((p) => {
      (p.harvests || []).forEach((h) => {
        list.push({ key: `${p.id}::${h}`, label: `${p.name} — ${h}` });
      });
    });
    return list;
  }, [projects]);

  const [selectedKey, setSelectedKey] = useState(pairs[0]?.key || "");
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("5000");
  const [auditView, setAuditView] = useState<"immutable" | "diffs">("immutable");
  const [diffLogs, setDiffLogs] = useState<DiffAuditRecord[]>([]);
  const [periodYear, setPeriodYear] = useState<number>(() => new Date().getUTCFullYear());
  const [monthlyPeriods, setMonthlyPeriods] = useState<MonthlyPeriodRow[]>([]);
  const [periodsRefreshTick, setPeriodsRefreshTick] = useState(0);
  const [checklistResult, setChecklistResult] = useState<PeriodChecklistPayload | null>(null);
  const [reopenNote, setReopenNote] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/audit/log", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ diffLogs?: DiffAuditRecord[] }>) : null))
      .then((data) => {
        if (active && data?.diffLogs) {
          setDiffLogs(data.diffLogs);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [auditLogs.length]);

  useEffect(() => {
    let active = true;
    fetch(`/api/accounting/periods?year=${periodYear}`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ periods?: MonthlyPeriodRow[] }>) : null))
      .then((data) => {
        if (active && data?.periods) {
          setMonthlyPeriods(data.periods);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [periodYear, periodsRefreshTick]);

  async function handleGenerateYearPeriods() {
    try {
      const res = await fetch("/api/accounting/periods", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idempotency-key": createIdempotencyKey("period-gen"),
        },
        body: JSON.stringify({ action: "GENERATE_YEAR", year: periodYear }),
      });
      if (!res.ok) {
        onToast("تعذر توليد الفترات المحاسبية الشهرية");
        return;
      }
      setPeriodsRefreshTick((t) => t + 1);
      onToast(`✅ تم توليد فترات السنة المالية ${periodYear}`);
    } catch {
      onToast("تعذر توليد الفترات المحاسبية الشهرية");
    }
  }

  async function handleRunPeriodChecklist(periodId: string) {
    try {
      const res = await fetch(`/api/accounting/periods?checklistId=${encodeURIComponent(periodId)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        onToast("تعذر تنفيذ فحص جاهزية الإقفال النهائي");
        return;
      }
      const data = (await res.json()) as PeriodChecklistPayload;
      setChecklistResult(data);
    } catch {
      onToast("تعذر تنفيذ فحص جاهزية الإقفال النهائي");
    }
  }

  async function handleSetMonthlyPeriodStatus(
    period: MonthlyPeriodRow,
    status: "OPEN" | "SOFT_CLOSED" | "HARD_CLOSED"
  ) {
    if (period.status === "HARD_CLOSED" && status !== "HARD_CLOSED" && !reopenNote.trim()) {
      onToast("يرجى إدخال سبب موثق لإعادة فتح الفترة المقفلة نهائياً");
      return;
    }
    try {
      const res = await fetch("/api/accounting/periods", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idempotency-key": createIdempotencyKey(`period-${period.code}-${status}`),
        },
        body: JSON.stringify({
          action: "SET_STATUS",
          periodId: period.id,
          status,
          notes: reopenNote.trim() || undefined,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        checklist?: PeriodChecklistPayload;
      };
      if (!res.ok) {
        if (payload.checklist) setChecklistResult(payload.checklist);
        onToast(payload.error || "تعذر تحديث حالة الفترة المحاسبية");
        return;
      }
      setReopenNote("");
      setPeriodsRefreshTick((t) => t + 1);
      onToast(`✅ تم تحديث حالة الفترة ${period.code} إلى ${status}`);
    } catch {
      onToast("تعذر تحديث حالة الفترة المحاسبية");
    }
  }

  async function handleSubmitAdjustment(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim()) {
      onToast("يرجى إدخال بيان قيد التسوية");
      return;
    }
    const activePair = pairs.find((p) => p.key === selectedKey) || pairs[0];
    const ok = await onPostAdjustment({
      key: activePair?.key || "",
      periodLabel: activePair?.label || "",
      reason: reason.trim(),
      amount: Number(amount) || 0,
    });
    if (ok) setReason("");
  }

  return (
    <section className="space-y-6 pb-24">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card-surface rounded-2xl p-5 space-y-4 text-xs">
          <h3 className="text-sm font-extrabold border-b pb-2">
            إغلاق الفترات المحاسبية والمراكز التجارية (Period Governance)
          </h3>
          <p className="text-slate-500">
            عند إغلاق الفترة محاسبياً، يمنع النظام الحذف أو التعديل المباشر إلا عبر قيد تسوية معتمد.
          </p>
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {pairs.map((pair) => {
              const locked = Boolean(lockedPeriods[pair.key]);
              return (
                <div
                  key={pair.key}
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 gap-2"
                >
                  <div>
                    <div className="font-bold">{pair.label}</div>
                    <div
                      className={`text-[11px] ${locked ? "text-rose-600 font-bold" : "text-emerald-600"
                        }`}
                    >
                      {locked ? "🔒 مغلقة ومعتمدة محاسبياً" : "🔓 مفتوحة للعمليات"}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      const confirmed = await confirmAction({
                        title: locked ? "إعادة فتح الفترة المالية" : "إغلاق الفترة المالية",
                        description: locked
                          ? `هل تريد إعادة فتح الفترة "${pair.label}" والسماح بالترحيل والتعديل عليها؟`
                          : `هل تريد إغلاق الفترة "${pair.label}" ومنع أي ترحيل أو تعديل عليها إلا بقيد تسوية معتمد؟`,
                        confirmLabel: locked ? "إعادة الفتح" : "إغلاق الفترة",
                        cancelLabel: "إلغاء",
                        tone: locked ? "warning" : "danger",
                      });
                      if (!confirmed) return;
                      onTogglePeriodLock(pair.key);
                    }}
                    disabled={readOnly || !canLock}
                    title={readOnly || !canLock ? "وضع القراءة فقط أو بدون صلاحية إقفال" : undefined}
                    className={`px-3 py-1 rounded-lg text-xs font-bold shrink-0 disabled:opacity-50 ${locked ? "bg-slate-200 text-slate-800" : "bg-rose-600 text-white"
                      }`}
                  >
                    {locked ? "إعادة فتح الفترة" : "إغلاق الفترة 🔒"}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-700 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-extrabold text-sm">الفترات الشهرية (Accounting Periods)</h4>
              <div className="flex items-center gap-1.5">
                <input id={`${formUid}-f4`} name="number_field_4" aria-label="إدخال قيمة رقمية"
                  type="number"
                  value={periodYear}
                  onChange={(e) => setPeriodYear(Number(e.target.value) || new Date().getUTCFullYear())}
                  className="w-20 rounded-lg border border-slate-300 bg-transparent px-2 py-1 text-xs font-mono"
                />
                {!readOnly && canLock && (
                  <button
                    type="button"
                    onClick={handleGenerateYearPeriods}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 text-[11px] font-bold hover:bg-slate-100"
                  >
                    توليد الأشهر
                  </button>
                )}
              </div>
            </div>
            <input id={`${formUid}-f5`} name="text_field_5" aria-label="سبب إعادة فتح فترة مقفلة نهائياً (مطلوب لمدير النظام الأعلى)"
              type="text"
              value={reopenNote}
              onChange={(e) => setReopenNote(e.target.value)}
              placeholder="سبب إعادة فتح فترة مقفلة نهائياً (مطلوب لمدير النظام الأعلى)"
              className="w-full rounded-lg border border-slate-300 bg-transparent px-2.5 py-1.5 text-[11px]"
            />
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {monthlyPeriods.length === 0 ? (
                <div className="text-[11px] text-slate-500">لا توجد فترات شهرية منشأة لهذه السنة.</div>
              ) : (
                monthlyPeriods.map((mp) => (
                  <div
                    key={mp.id}
                    className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-extrabold">{mp.code}</span>{" "}
                        <span className="font-bold">{mp.nameAr}</span>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {formatIsoToDmy(mp.startDate)} — {formatIsoToDmy(mp.endDate)}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded font-bold text-[10px] ${mp.status === "HARD_CLOSED"
                            ? "bg-rose-100 text-rose-700"
                            : mp.status === "SOFT_CLOSED"
                              ? "bg-amber-100 text-amber-700"
                              : "bg-emerald-100 text-emerald-700"
                          }`}
                      >
                        {mp.status}
                      </span>
                    </div>
                    {!readOnly && canLock && (
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => handleRunPeriodChecklist(mp.id)}
                          className="px-2 py-0.5 rounded border text-[10px] font-bold hover:bg-slate-100"
                        >
                          فحص الإقفال
                        </button>
                        {mp.status !== "OPEN" && (
                          <button
                            type="button"
                            onClick={() => handleSetMonthlyPeriodStatus(mp, "OPEN")}
                            className="px-2 py-0.5 rounded border text-[10px] font-bold text-emerald-700"
                          >
                            فتح
                          </button>
                        )}
                        {mp.status === "OPEN" && (
                          <button
                            type="button"
                            onClick={() => handleSetMonthlyPeriodStatus(mp, "SOFT_CLOSED")}
                            className="px-2 py-0.5 rounded bg-amber-500 text-white text-[10px] font-bold"
                          >
                            إقفال مؤقت
                          </button>
                        )}
                        {mp.status !== "HARD_CLOSED" && (
                          <button
                            type="button"
                            onClick={() => handleSetMonthlyPeriodStatus(mp, "HARD_CLOSED")}
                            className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold"
                          >
                            إقفال نهائي
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
            {checklistResult && (
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border text-[11px] space-y-1">
                <div className="font-extrabold">
                  نتيجة فحص الإقفال ({checklistResult.periodCode}):{" "}
                  {checklistResult.canHardClose ? "✅ جاهز للإقفال" : "⚠️ غير مكتمل"}
                </div>
                <div>اعتمادات معلقة: {checklistResult.checks.pendingApprovals}</div>
                <div>توازن ميزان المراجعة: {checklistResult.checks.trialBalanceBalanced ? "نعم" : "لا"}</div>
                <div>إهلاكات غير مرحلة: {checklistResult.checks.unpostedFixedAssetDepreciations}</div>
                <div>
                  المطابقات (AR/AP/INV/TR): {checklistResult.checks.isArTiedToGl ? "✓" : "✗"} /{" "}
                  {checklistResult.checks.isApTiedToGl ? "✓" : "✗"} /{" "}
                  {checklistResult.checks.isInventoryTiedToGl ? "✓" : "✗"} /{" "}
                  {checklistResult.checks.isTreasuryTiedToGl ? "✓" : "✗"}
                </div>
              </div>
            )}
          </div>

          {!readOnly && canPost && (
            <form
              onSubmit={handleSubmitAdjustment}
              className="pt-4 border-t border-slate-200 dark:border-slate-700 space-y-3"
            >
              <h4 className="font-extrabold text-sm">
                إضافة قيد تسوية محاسبي معتمد (Adjustment Entry)
              </h4>
              <div>
                <label htmlFor={`${formUid}-f1`} className="block font-semibold mb-1">الفرع / الفترة التشغيلية</label>
                <select id={`${formUid}-f1`} name="select_field_1"
                  value={selectedKey || pairs[0]?.key || ""}
                  onChange={(e) => setSelectedKey(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                >
                  {pairs.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f2`} className="block font-semibold mb-1">بيان قيد التسوية</label>
                <input id={`${formUid}-f2`} name="text_field_2"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  type="text"
                  placeholder="مثال: تسوية جرد مستودع أو خصم تجاري مسموح به"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f3`} className="block font-semibold mb-1">قيمة التسوية (ريال)</label>
                <input id={`${formUid}-f3`} name="number_field_3"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  type="number"
                  inputMode="numeric"
                  className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                />
              </div>
              <button type="submit" className="w-full py-2 rounded-xl accent-bg font-bold">
                + ترحيل قيد التسوية إلى سجل الرقابة
              </button>
            </form>
          )}
        </div>

        <div className="lg:col-span-2 card-surface rounded-2xl p-5 space-y-4 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold">
                سجل الرقابة والتدقيق غير القابل للتعديل (Immutable Audit Log)
              </h3>
              <p className="text-xs text-slate-500">
                يوثق كل عملية إضافة أو تعديل (قبل / بعد) أو حذف أو إغلاق فترة مع بصمة تحقق رقمية
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setAuditView("immutable")}
                  className={`px-3 py-1 rounded-lg font-bold transition ${auditView === "immutable" ? "accent-bg" : "text-slate-600 dark:text-slate-300"
                    }`}
                >
                  السجل الموثق ({auditLogs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAuditView("diffs")}
                  className={`px-3 py-1 rounded-lg font-bold transition ${auditView === "diffs" ? "accent-bg" : "text-slate-600 dark:text-slate-300"
                    }`}
                >
                  فروقات التعديلات ({diffLogs.length})
                </button>
              </div>
              <button
                onClick={onExportExcel}
                className="px-3 py-1.5 rounded-xl accent-bg text-xs font-bold"
              >
                تصدير سجل الرقابة Excel
              </button>
            </div>
          </div>
          {auditView === "immutable" ? (
            auditLogs.length === 0 ? (
              <EmptyState
                title="سجل الرقابة فارغ حالياً"
                description="تُسجل جميع العمليات المالية وإغلاق الفترات هنا ببصمة تحقق رقمية."
              />
            ) : (
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
                    <th className="p-2.5">التوقيت</th>
                    <th className="p-2.5">المستخدم والدور</th>
                    <th className="p-2.5">نوع الحدث</th>
                    <th className="p-2.5">التفاصيل والبيان</th>
                    <th className="p-2.5">بصمة التحقق (Hash)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                  {auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="p-2.5 font-mono text-[11px]">{a.timestamp}</td>
                      <td className="p-2.5 font-bold">{a.user}</td>
                      <td className="p-2.5">
                        <span className="accent-badge px-2 py-0.5 rounded font-semibold">
                          {a.action}
                        </span>
                      </td>
                      <td className="p-2.5">{a.details}</td>
                      <td className="p-2.5 font-mono text-[11px] text-emerald-700 font-bold">
                        {a.hash}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : diffLogs.length === 0 ? (
            <EmptyState
              title="لا توجد تعديلات موثقة بعد"
              description="تظهر هنا تفاصيل القيم قبل وبعد التعديل لكل سجل أو تاريخ معاملة يتم تعديله."
            />
          ) : (
            <div className="space-y-2.5">
              {diffLogs.map((d) => {
                const beforeObj = d.details?.before || {};
                const afterObj = d.details?.after || {};
                const changedKeys = Array.from(
                  new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])
                );
                return (
                  <div
                    key={d.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="accent-badge px-2 py-0.5 rounded font-bold">
                          {d.action}
                        </span>
                        <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                          {d.entity}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          #{d.entityId.slice(0, 10)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {d.user?.name || d.user?.fullName || "نظام"}
                        </span>{" "}
                        •{" "}
                        <span className="font-mono">
                          {new Date(d.timestamp).toLocaleString("ar-YE")}
                        </span>
                      </div>
                    </div>
                    {changedKeys.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-2">
                        {changedKeys.map((k) => {
                          const bVal = formatAuditValue(beforeObj[k]);
                          const aVal = formatAuditValue(afterObj[k]);
                          const diff = bVal !== aVal;
                          return (
                            <div
                              key={k}
                              className={`text-[11px] px-2 py-1 rounded border ${diff
                                  ? "border-amber-200 bg-amber-50/70 dark:bg-amber-950/20"
                                  : "border-slate-200/70 dark:border-slate-700/60"
                                }`}
                            >
                              <span className="font-mono font-bold text-slate-600 dark:text-slate-300">
                                {k}:
                              </span>{" "}
                              <span className="text-rose-600 line-through">{bVal}</span>{" "}
                              <span className="mx-1">←</span>{" "}
                              <span className="text-emerald-700 font-bold">{aVal}</span>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800/40 p-2 rounded overflow-x-auto">
                        {JSON.stringify(d.details || {}, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {confirmDialog}
    </section>
  );
}

