"use client";

import { useEffect, useId, useState } from "react";
import { Calculator, CheckCircle2, Eye, Play, Plus, Save, Trash2 } from "lucide-react";
import type {
  OverheadAllocationDriver,
  OverheadAllocationExecutionResult,
  OverheadAllocationRule,
} from "@/lib/accounting/overheadAllocationEngine";

interface CostCenterRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  isActive: boolean;
}

interface TargetDraft {
  costCenterId: string;
  weightPercent: string;
}

function makeIdemKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function OverheadAllocationPanel({
  onAllocated,
}: {
  onAllocated?: () => void;
}) {
  const uid = useId();
  const [costCenters, setCostCenters] = useState<CostCenterRow[]>([]);
  const [rules, setRules] = useState<OverheadAllocationRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Rule editor draft
  const [editingRuleId, setEditingRuleId] = useState<string>("");
  const [nameAr, setNameAr] = useState("توزيع المصاريف الإدارية والعمومية");
  const [sourceCostCenterId, setSourceCostCenterId] = useState("");
  const [allocationAccountCode, setAllocationAccountCode] = useState("531101");
  const [driver, setDriver] = useState<OverheadAllocationDriver>("PERCENTAGE");
  const [targets, setTargets] = useState<TargetDraft[]>([
    { costCenterId: "", weightPercent: "50" },
    { costCenterId: "", weightPercent: "50" },
  ]);

  // Period & execution state
  const [fromDate, setFromDate] = useState(() => `${new Date().getUTCFullYear()}-01-01`);
  const [toDate, setToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [postingDate, setPostingDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [explicitPool, setExplicitPool] = useState("");
  const [previewResult, setPreviewResult] = useState<OverheadAllocationExecutionResult | null>(null);
  const [postedResult, setPostedResult] = useState<OverheadAllocationExecutionResult | null>(null);

  const loadData = async () => {
    try {
      const res = await fetch("/api/accounting/cost-centers", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        costCenters?: CostCenterRow[];
        overheadRules?: OverheadAllocationRule[];
      };
      const activeCcs = (data.costCenters || []).filter((c) => c.isActive);
      setCostCenters(activeCcs);
      setRules(Array.isArray(data.overheadRules) ? data.overheadRules : []);
      if (!sourceCostCenterId && activeCcs.length > 0) {
        setSourceCostCenterId(activeCcs[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetch("/api/accounting/cost-centers", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            costCenters?: CostCenterRow[];
            overheadRules?: OverheadAllocationRule[];
          } | null
        ) => {
          if (!active || !data) return;
          const activeCcs = (data.costCenters || []).filter((c) => c.isActive);
          setCostCenters(activeCcs);
          setRules(Array.isArray(data.overheadRules) ? data.overheadRules : []);
          if (activeCcs.length > 0) {
            setSourceCostCenterId((prev) => prev || activeCcs[0].id);
          }
        }
      )
      .catch(() => null)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const totalPct = targets.reduce((sum, t) => sum + (Number(t.weightPercent) || 0), 0);
  const pctValid = driver !== "PERCENTAGE" || Math.abs(totalPct - 100) <= 0.05;

  const buildCurrentRulePayload = () => ({
    ...(editingRuleId ? { id: editingRuleId } : {}),
    nameAr: nameAr.trim(),
    sourceCostCenterId,
    allocationAccountCode: allocationAccountCode.trim() || "531101",
    driver,
    isActive: true,
    targets: targets
      .filter((t) => t.costCenterId)
      .map((t) => ({
        costCenterId: t.costCenterId,
        ...(driver === "PERCENTAGE" ? { weightPercent: Number(t.weightPercent) || 0 } : {}),
      })),
  });

  const handleSaveRule = async () => {
    setError("");
    setNotice("");
    if (!pctValid) {
      setError(`مجموع النسب يجب أن يساوي 100% (الحالي: ${totalPct.toFixed(2)}%)`);
      return;
    }
    const candidate = buildCurrentRulePayload();
    const nextRules = editingRuleId
      ? rules.map((r) => (r.id === editingRuleId ? candidate : r))
      : [...rules, candidate];

    setBusy(true);
    try {
      const res = await fetch("/api/accounting/cost-centers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": makeIdemKey("oh-save"),
        },
        body: JSON.stringify({
          action: "SAVE_OVERHEAD_RULES",
          rules: nextRules,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        overheadRules?: OverheadAllocationRule[];
        error?: string;
      };
      if (!res.ok || !data.success) {
        setError(data.error || "تعذر حفظ قاعدة التوزيع");
        return;
      }
      setRules(data.overheadRules || []);
      setEditingRuleId("");
      setNotice("✅ تم حفظ قواعد توزيع المصاريف غير المباشرة بنجاح");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const nextRules = rules.filter((r) => r.id !== ruleId);
      const res = await fetch("/api/accounting/cost-centers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": makeIdemKey("oh-del"),
        },
        body: JSON.stringify({
          action: "SAVE_OVERHEAD_RULES",
          rules: nextRules,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        overheadRules?: OverheadAllocationRule[];
        error?: string;
      };
      if (res.ok && data.success) {
        setRules(data.overheadRules || []);
        setNotice("تم حذف قاعدة التوزيع");
      } else {
        setError(data.error || "تعذر حذف القاعدة");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExecute = async (dryRun: boolean, ruleId?: string) => {
    setError("");
    setNotice("");
    if (!ruleId && !pctValid) {
      setError(`مجموع النسب يجب أن يساوي 100% (الحالي: ${totalPct.toFixed(2)}%)`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/cost-centers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": makeIdemKey(dryRun ? "oh-dry" : "oh-run"),
        },
        body: JSON.stringify({
          action: "RUN_OVERHEAD_ALLOCATION",
          ...(ruleId ? { ruleId } : { rule: buildCurrentRulePayload() }),
          fromDate,
          toDate,
          postingDate,
          ...(explicitPool.trim() !== "" ? { explicitPoolAmountBase: Number(explicitPool) } : {}),
          dryRun,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        allocation?: OverheadAllocationExecutionResult;
        error?: string;
      };
      if (!res.ok || !data.success || !data.allocation) {
        setError(data.error || "تعذر تنفيذ توزيع المصاريف");
        return;
      }
      if (dryRun) {
        setPreviewResult(data.allocation);
        setPostedResult(null);
      } else {
        setPostedResult(data.allocation);
        setPreviewResult(null);
        if (!data.allocation.skipped) {
          setNotice(
            `✅ تم ترحيل قيد توزيع المصاريف المتوازن رقم ${data.allocation.entryNumber || data.allocation.journalEntryId}`
          );
          onAllocated?.();
          await loadData();
        } else {
          setNotice(`تنبيه: تم التخطي (${data.allocation.reason || "مجمع صفري"})`);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const activeResult = postedResult || previewResult;

  return (
    <div
      dir="rtl"
      data-testid="overhead-allocation-panel"
      className="mt-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4 sm:p-5 space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <Calculator className="w-4 h-4 text-indigo-600" />
          <div>
            <h4 className="font-black text-sm">
              توزيع المصاريف غير المباشرة على مراكز التكلفة / Overhead Allocation
            </h4>
            <p className="text-[11px] text-slate-500">
              إعداد قواعد التوزيع (نسبة مئوية / حصة الإيرادات / حصة التكاليف المباشرة)، المعاينة قبل الترحيل، وإصدار قيد محاسبي متوازن.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-bold">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-bold">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="py-4 text-center text-slate-500">جاري تحميل مراكز التكلفة وقواعد التوزيع...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Rule Builder */}
          <div className="lg:col-span-7 space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 bg-slate-50/50 dark:bg-slate-900/40">
            <div className="font-black text-slate-700 dark:text-slate-200">
              {editingRuleId ? "تعديل قاعدة التوزيع" : "إعداد / تشغيل قاعدة توزيع"}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor={`${uid}-name`} className="block font-bold mb-1">اسم القاعدة</label>
                <input
                  id={`${uid}-name`}
                  type="text"
                  value={nameAr}
                  onChange={(e) => setNameAr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-acc`} className="block font-bold mb-1">حساب المصروف الموزّع (COA)</label>
                <input
                  id={`${uid}-acc`}
                  type="text"
                  dir="ltr"
                  value={allocationAccountCode}
                  onChange={(e) => setAllocationAccountCode(e.target.value)}
                  placeholder="531101"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-src`} className="block font-bold mb-1">مركز التكلفة المصدر (المجمّع)</label>
                <select
                  id={`${uid}-src`}
                  value={sourceCostCenterId}
                  onChange={(e) => setSourceCostCenterId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-bold"
                >
                  <option value="">— اختر مركز المصدر —</option>
                  {costCenters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${uid}-driver`} className="block font-bold mb-1">أساس التوزيع (Driver)</label>
                <select
                  id={`${uid}-driver`}
                  value={driver}
                  onChange={(e) => setDriver(e.target.value as OverheadAllocationDriver)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-bold"
                >
                  <option value="PERCENTAGE">نسب مئوية ثابتة (PERCENTAGE)</option>
                  <option value="REVENUE_SHARE">حصة الإيرادات (REVENUE_SHARE)</option>
                  <option value="DIRECT_COST_SHARE">حصة التكاليف المباشرة (DIRECT_COST_SHARE)</option>
                </select>
              </div>
            </div>

            {/* Targets */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <span className="font-bold">
                  المراكز المستهدفة
                  {driver === "PERCENTAGE" && (
                    <span className={`ms-2 font-mono ${pctValid ? "text-emerald-600" : "text-rose-600"}`}>
                      (المجموع: {totalPct.toFixed(1)}% / 100%)
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setTargets((prev) => [...prev, { costCenterId: "", weightPercent: "0" }])}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 font-bold"
                >
                  <Plus className="w-3 h-3" />
                  <span>إضافة مركز</span>
                </button>
              </div>
              {targets.map((t, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <select
                    aria-label={`مركز مستهدف ${idx + 1}`}
                    value={t.costCenterId}
                    onChange={(e) =>
                      setTargets((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, costCenterId: e.target.value } : row))
                      )
                    }
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-bold"
                  >
                    <option value="">— اختر مركز مستهدف —</option>
                    {costCenters
                      .filter((c) => c.id !== sourceCostCenterId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.nameAr}
                        </option>
                      ))}
                  </select>
                  {driver === "PERCENTAGE" && (
                    <input
                      aria-label={`نسبة المركز ${idx + 1}`}
                      type="number"
                      step="0.01"
                      min="0"
                      max="100"
                      value={t.weightPercent}
                      onChange={(e) =>
                        setTargets((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, weightPercent: e.target.value } : row))
                        )
                      }
                      className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono"
                      placeholder="%"
                    />
                  )}
                  {targets.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setTargets((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      aria-label="حذف المركز"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Period & Pool Override */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div>
                <label htmlFor={`${uid}-from`} className="block text-[10px] font-bold mb-0.5">من تاريخ</label>
                <input id={`${uid}-from`} type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono" />
              </div>
              <div>
                <label htmlFor={`${uid}-to`} className="block text-[10px] font-bold mb-0.5">إلى تاريخ</label>
                <input id={`${uid}-to`} type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono" />
              </div>
              <div>
                <label htmlFor={`${uid}-post`} className="block text-[10px] font-bold mb-0.5">تاريخ القيد</label>
                <input id={`${uid}-post`} type="date" value={postingDate} onChange={(e) => setPostingDate(e.target.value)} className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono" />
              </div>
              <div>
                <label htmlFor={`${uid}-pool`} className="block text-[10px] font-bold mb-0.5">مبلغ مخصص (اختياري)</label>
                <input id={`${uid}-pool`} type="number" min="0" step="0.01" value={explicitPool} onChange={(e) => setExplicitPool(e.target.value)} placeholder="تلقائي من الأستاذ" className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono" />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveRule()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>حفظ القاعدة</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExecute(true)}
                data-testid="overhead-dry-run-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-300 text-indigo-700 dark:text-indigo-300 font-bold disabled:opacity-50"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>معاينة التوزيع (Dry-Run)</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExecute(false)}
                data-testid="overhead-execute-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>ترحيل قيد التوزيع المتوازن</span>
              </button>
            </div>
          </div>

          {/* Saved Rules & Execution Preview */}
          <div className="lg:col-span-5 space-y-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
              <div className="font-black text-slate-700 dark:text-slate-200">
                القواعد المحفوظة ({rules.length})
              </div>
              {rules.length === 0 ? (
                <div className="text-slate-400">لا توجد قواعد محفوظة بعد.</div>
              ) : (
                <div className="space-y-2">
                  {rules.map((r) => (
                    <div
                      key={r.id}
                      className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{r.nameAr}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {r.driver} • COA {r.allocationAccountCode} • {r.targets.length} مراكز
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleExecute(true, r.id)}
                          className="px-2 py-1 rounded-lg border border-indigo-300 text-indigo-600 text-[10px] font-bold"
                        >
                          معاينة
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleExecute(false, r.id)}
                          className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-bold"
                        >
                          ترحيل
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteRule(r.id)}
                          className="p-1 text-rose-500"
                          aria-label="حذف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {activeResult && (
              <div
                data-testid="overhead-allocation-result"
                className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between font-black text-emerald-800 dark:text-emerald-300">
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    {postedResult ? "قيد التوزيع المرحّل" : "معاينة التوزيع (بدون ترحيل)"}
                  </span>
                  {activeResult.entryNumber && (
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-600 text-white">
                      {activeResult.entryNumber}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300">
                  مجمع التوزيع: <strong className="font-mono">{activeResult.poolAmountBase.toLocaleString("en-US")} YER</strong>
                  {activeResult.skipped && ` — متخطى (${activeResult.reason})`}
                </div>
                {activeResult.allocations.length > 0 && (
                  <div className="space-y-1 pt-1 border-t border-emerald-200 dark:border-emerald-900">
                    {activeResult.allocations.map((a) => (
                      <div key={a.costCenterId} className="flex items-center justify-between text-[11px]">
                        <span>
                          {a.costCenterCode} — {a.costCenterNameAr} ({Math.round(a.shareRatio * 10000) / 100}%)
                        </span>
                        <span className="font-mono font-black">{a.amountBase.toLocaleString("en-US")}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
