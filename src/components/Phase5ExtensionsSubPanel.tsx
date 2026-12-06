"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { fmtNum } from "@/lib/formulas";
import { safeFetchJson } from "@/lib/apiClient";

interface Phase5ExtensionsSubPanelProps {
  lang?: "ar" | "en";
  enableConsolidation: boolean;
  enablePosShifts: boolean;
  enableHrPayrollEosb: boolean;
  onToast: (msg: string) => void;
}

interface ConsolidationGroupSummary {
  id: string;
  groupCode: string;
  nameAr: string;
  reportingCurrency: string;
}

interface ConsolidationRunSummary {
  id: string;
  runNumber: string;
  asOfDate: string;
  isBalanced: boolean;
  ctaAmountBase: number;
}

interface PosShiftSummary {
  id: string;
  shiftNumber: string;
  registerCode: string;
  status: string;
  expectedCashBase: number;
  overShortBase: number;
}

export function Phase5ExtensionsSubPanel({
  lang = "ar",
  enableConsolidation,
  enablePosShifts,
  enableHrPayrollEosb,
  onToast,
}: Phase5ExtensionsSubPanelProps) {
  const uid = useId();
  const isAr = lang === "ar";
  const [payrollPeriod, setPayrollPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [consolidationData, setConsolidationData] = useState<{
    groups: ConsolidationGroupSummary[];
    runs: ConsolidationRunSummary[];
  }>({ groups: [], runs: [] });
  const [shifts, setShifts] = useState<PosShiftSummary[]>([]);
  const [hrSummary, setHrSummary] = useState<{
    employeesCount: number;
    runsCount: number;
    latestRunNumber: string | null;
  }>({ employeesCount: 0, runsCount: 0, latestRunNumber: null });

  const loadEnabledModules = useCallback(async () => {
    if (enableConsolidation) {
      const r = await safeFetchJson<{
        groups?: ConsolidationGroupSummary[];
        runs?: ConsolidationRunSummary[];
      }>("/api/accounting/consolidation");
      if (r.ok && r.data) {
        setConsolidationData({
          groups: r.data.groups || [],
          runs: r.data.runs || [],
        });
      }
    }
    if (enablePosShifts) {
      const r = await safeFetchJson<{ shifts?: PosShiftSummary[] }>("/api/pos/shifts");
      if (r.ok && r.data?.shifts) setShifts(r.data.shifts);
    }
    if (enableHrPayrollEosb) {
      const r = await safeFetchJson<{
        employees?: unknown[];
        runs?: Array<{ runNumber: string }>;
      }>("/api/hr/payroll");
      if (r.ok && r.data) {
        setHrSummary({
          employeesCount: (r.data.employees || []).length,
          runsCount: (r.data.runs || []).length,
          latestRunNumber: r.data.runs?.[0]?.runNumber || null,
        });
      }
    }
  }, [enableConsolidation, enablePosShifts, enableHrPayrollEosb]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadEnabledModules();
    });
    return () => {
      active = false;
    };
  }, [loadEnabledModules]);

  if (!enableConsolidation && !enablePosShifts && !enableHrPayrollEosb) {
    return null;
  }

  return (
    <div className="p-4 rounded-2xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3">
      <div className="font-extrabold text-indigo-800 dark:text-indigo-200">
        {isAr ? "وحدات التوسع المؤسسي المفعلة (Phase 5)" : "Enabled Enterprise Extension Modules (Phase 5)"}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {enableConsolidation && (
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
            <div className="font-bold">
              {isAr ? "التوحيد المحاسبي المجمع (IAS 21)" : "Multi-Company Consolidation"}
            </div>
            <div className="text-[11px] text-slate-500">
              {isAr
                ? `المجموعات: ${consolidationData.groups.length} | التشغيلات: ${consolidationData.runs.length}`
                : `Groups: ${consolidationData.groups.length} | Runs: ${consolidationData.runs.length}`}
            </div>
            {consolidationData.runs[0] && (
              <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300">
                {consolidationData.runs[0].runNumber} · CTA {fmtNum(consolidationData.runs[0].ctaAmountBase)}
              </div>
            )}
          </div>
        )}

        {enablePosShifts && (
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
            <div className="font-bold">
              {isAr ? "ورديات نقاط البيع وتقارير Z-Report" : "POS Shifts & Z-Report"}
            </div>
            <div className="text-[11px] text-slate-500">
              {isAr ? `الورديات المسجلة: ${shifts.length}` : `Recorded shifts: ${shifts.length}`}
            </div>
            {shifts[0] && (
              <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
                {shifts[0].shiftNumber} ({shifts[0].status}) · {fmtNum(shifts[0].expectedCashBase)}
              </div>
            )}
          </div>
        )}

        {enableHrPayrollEosb && (
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2">
            <div className="font-bold">
              {isAr ? "الموارد البشرية والرواتب ونهاية الخدمة (IAS 19)" : "HR Payroll & IAS 19 EOSB"}
            </div>
            <div className="text-[11px] text-slate-500">
              {isAr
                ? `الموظفون: ${hrSummary.employeesCount} | مسيرات الرواتب: ${hrSummary.runsCount}`
                : `Employees: ${hrSummary.employeesCount} | Runs: ${hrSummary.runsCount}`}
            </div>
            <div className="flex gap-2 items-center">
              <input
                id={`${uid}-payroll-period`}
                name="payrollPeriodCode"
                aria-label={isAr ? "فترة الرواتب" : "Payroll Period"}
                type="month"
                value={payrollPeriod}
                onChange={(e) => setPayrollPeriod(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-[11px] font-mono"
              />
              <button
                type="button"
                onClick={async () => {
                  const res = await safeFetchJson<{ run?: { runNumber: string }; error?: string }>(
                    "/api/hr/payroll",
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "RUN_PAYROLL", periodCode: payrollPeriod }),
                    }
                  );
                  if (!res.ok) {
                    onToast(res.data?.error || (isAr ? "تعذر ترحيل مسير الرواتب" : "Payroll run failed"));
                    return;
                  }
                  onToast(
                    isAr
                      ? `تم ترحيل مسير الرواتب ${res.data?.run?.runNumber || payrollPeriod}`
                      : `Posted payroll ${res.data?.run?.runNumber || payrollPeriod}`
                  );
                  void loadEnabledModules();
                }}
                className="px-2.5 py-1 rounded-lg accent-bg text-[11px] font-bold"
              >
                {isAr ? "ترحيل مسير الشهر" : "Run Payroll"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
