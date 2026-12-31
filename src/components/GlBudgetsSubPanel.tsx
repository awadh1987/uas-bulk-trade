"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  clearIntentIdempotencyKey,
  getIntentIdempotencyKey,
} from "@/lib/idempotencyClient";
import { fmtNum } from "@/lib/formulas";

interface BudgetSummaryRow {
  lineId: string;
  budgetId: string;
  periodCode: string;
  accountCode: string;
  accountNameAr: string;
  costCenterCode: string | null;
  budgetedAmount: number;
  actualAmount: number;
  variance: number;
  utilizationPct: number;
  isOverBudget: boolean;
}

export function GlBudgetsSubPanel({
  onToast,
}: {
  onToast?: (msg: string) => void;
}) {
  const uid = useId();
  const [rows, setRows] = useState<BudgetSummaryRow[]>([]);
  const [budgets, setBudgets] = useState<Array<{ id: string; budgetCode: string; nameAr: string; status: string; controlPolicy: string; totalBudgetBase: string | number }>>([]);
  const [totals, setTotals] = useState({ budgetedTotal: 0, actualTotal: 0, varianceTotal: 0 });
  const [fyFilter, setFyFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const intentKeysRef = useRef(new Map<string, string>());

  const loadBudgets = useCallback(async () => {
    try {
      const qs = fyFilter.trim() ? `?fiscalYearCode=${encodeURIComponent(fyFilter.trim())}` : "";
      const res = await fetch(`/api/accounting/budgets${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        budgets?: Array<{ id: string; budgetCode: string; nameAr: string; status: string; controlPolicy: string; totalBudgetBase: string | number }>;
        rows?: BudgetSummaryRow[];
        totals?: { budgetedTotal: number; actualTotal: number; varianceTotal: number };
      };
      setBudgets(json.budgets || []);
      setRows(json.rows || []);
      if (json.totals) setTotals(json.totals);
    } catch {
      // Non-fatal
    }
  }, [fyFilter]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadBudgets();
    });
    return () => {
      active = false;
    };
  }, [loadBudgets]);

  async function handleApproveBudget(budgetId: string) {
    setBusy(true);
    const bdgFp = `bdg-approve:${budgetId}`;
    try {
      const res = await fetch("/api/accounting/budgets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-idempotency-key": getIntentIdempotencyKey(intentKeysRef.current, bdgFp, "bdg"),
        },
        body: JSON.stringify({ action: "APPROVE", budgetId }),
      });
      if (!res.ok) {
        onToast?.("تعذر اعتماد الموازنة");
        return;
      }
      clearIntentIdempotencyKey(intentKeysRef.current, bdgFp);
      onToast?.("✅ تم اعتماد الموازنة الشهرية بنجاح");
      await loadBudgets();
    } catch {
      onToast?.("⚠️ خطأ في الاتصال أثناء اعتماد الموازنة");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-6 border-t border-slate-200 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-black text-slate-800 dark:text-slate-100">
            موازنات الحسابات ومراكز التكلفة الشهرية (GL & Cost Center Monthly Budgets)
          </h4>
          <p className="text-[11px] text-slate-500 tabular-nums">
            المعتمد: {fmtNum(totals.budgetedTotal)} | الفعلي: {fmtNum(totals.actualTotal)} | المتبقي: {fmtNum(totals.varianceTotal)} YER
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor={`${uid}-fy`} className="font-bold">السنة:</label>
          <input
            id={`${uid}-fy`}
            name="glBudgetFyFilter"
            type="text"
            value={fyFilter}
            onChange={(e) => setFyFilter(e.target.value)}
            placeholder="مثال: FY-2026"
            className="w-28 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1"
          />
          <button
            type="button"
            onClick={() => void loadBudgets()}
            className="px-3 py-1 rounded-lg border border-slate-300 font-bold"
          >
            تحديث
          </button>
        </div>
      </div>

      {budgets.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {budgets.map((b) => (
            <div key={b.id} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center gap-2">
              <span className="font-mono font-bold">{b.budgetCode}</span>
              <span>{b.nameAr}</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">{b.status} ({b.controlPolicy})</span>
              {b.status === "DRAFT" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleApproveBudget(b.id)}
                  className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold"
                >
                  اعتماد
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="text-slate-400 py-2">لا توجد بنود موازنات شهرية للحسابات مسجلة حالياً</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
          <table className="w-full text-right border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-900 border-b text-slate-600">
              <tr>
                <th className="py-2 px-3">الفترة</th>
                <th className="py-2 px-3">الحساب</th>
                <th className="py-2 px-3">مركز التكلفة</th>
                <th className="py-2 px-3">الموازنة</th>
                <th className="py-2 px-3">الفعلي</th>
                <th className="py-2 px-3">الفرق</th>
                <th className="py-2 px-3">الاستهلاك</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.lineId}>
                  <td className="py-2 px-3 font-mono">{r.periodCode}</td>
                  <td className="py-2 px-3 font-bold">[{r.accountCode}] {r.accountNameAr}</td>
                  <td className="py-2 px-3 font-mono">{r.costCenterCode || "عام"}</td>
                  <td className="py-2 px-3 font-mono tabular-nums">{fmtNum(r.budgetedAmount)}</td>
                  <td className="py-2 px-3 font-mono tabular-nums">{fmtNum(r.actualAmount)}</td>
                  <td className={`py-2 px-3 font-mono font-bold tabular-nums ${r.isOverBudget ? "text-rose-600" : "text-emerald-600"}`}>
                    {fmtNum(r.variance)}
                  </td>
                  <td className="py-2 px-3 font-mono tabular-nums">{r.utilizationPct.toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
