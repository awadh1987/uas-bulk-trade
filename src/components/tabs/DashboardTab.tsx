"use client";

import { useEffect, useId, useMemo, useState } from "react";
import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  Tooltip,
} from "chart.js";
import { Bar, Doughnut } from "react-chartjs-2";
import { RefreshCw } from "lucide-react";
import { computeNetOperatingProfit, fmtNum, formatCurrencyVal, type CurrencyCode } from "@/lib/formulas";
import { reconcileHarvestInventory } from "@/lib/harvestReconciliation";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import { getDict } from "@/lib/i18n";
import { type TradingSectorMode } from "@/lib/sectorTerminology";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
} from "@/lib/print/uasDocumentPrinter";
import type {
  LanguageCode,
  TabId,
  UasBootstrapState,
  UasInventoryBatch,
  UasOperatingExpense,
  UasSaleTransaction,
  UasWorkerWage,
} from "@/types/uas";

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend);

interface DashboardTabProps {
  state: UasBootstrapState;
  lang: LanguageCode;
  sector?: TradingSectorMode;
  currency: CurrencyCode;
  selectedProjectId: string;
  selectedSubProjectId?: string;
  selectedBatch?: string;
  availableBatches?: string[];
  filteredSales: UasSaleTransaction[];
  filteredExpenses: UasOperatingExpense[];
  filteredWorkers: UasWorkerWage[];
  filteredInventoryBatches?: UasInventoryBatch[];
  onProjectChange?: (projectId: string) => void;
  onSubProjectChange?: (subProjectId: string) => void;
  onBatchChange?: (batch: string) => void;
  onExportExcel: () => void;
  onSwitchTab: (tab: TabId) => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function DashboardTab({
  state,
  lang,
  sector = "COMMERCIAL",
  currency,
  selectedProjectId,
  selectedSubProjectId = "ALL",
  selectedBatch = "ALL",
  availableBatches = [],
  filteredSales,
  filteredExpenses,
  filteredWorkers,
  filteredInventoryBatches,
  onProjectChange,
  onSubProjectChange,
  onBatchChange,
  onExportExcel,
  onSwitchTab,
  onRefreshState,
  onToast,
}: DashboardTabProps) {
  const formUid = useId();
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [glIncomeSummary, setGlIncomeSummary] = useState<{
    totalRevenue: number;
    totalExpenses: number;
    netProfit: number;
  } | null>(null);
  const dict = getDict(lang, sector);
  const [searchVal, setSearchVal] = useState("");

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (selectedProjectId && selectedProjectId !== "ALL") qs.set("projectId", selectedProjectId);
    if (selectedSubProjectId && selectedSubProjectId !== "ALL") qs.set("subProjectId", selectedSubProjectId);
    fetch(`/api/accounting/reports/income-statement?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { totalRevenue?: number; totalExpenses?: number; netProfit?: number } | null) => {
        if (!active || !d || typeof d.netProfit !== "number") return;
        setGlIncomeSummary({
          totalRevenue: Number(d.totalRevenue || 0),
          totalExpenses: Number(d.totalExpenses || 0),
          netProfit: Number(d.netProfit || 0),
        });
      })
      .catch(() => {
        if (active) setGlIncomeSummary(null);
      });
    return () => {
      active = false;
    };
  }, [selectedProjectId, selectedSubProjectId, state.sales.length, state.expenses.length, state.workers.length, lastRefreshedAt]);

  const formatAmt = (amountYER: number) =>
    currency === "YER"
      ? `${fmtNum(amountYER)} ريال`
      : formatCurrencyVal(amountYER, currency, state.exchangeRates);

  const selectedSubProject = useMemo(() => {
    if (!selectedSubProjectId || selectedSubProjectId === "ALL") return null;
    for (const p of state.projects) {
      const sp = p.subProjects?.find((s) => s.id === selectedSubProjectId);
      if (sp) return sp;
    }
    return null;
  }, [state.projects, selectedSubProjectId]);

  const filteredProjects = useMemo(
    () =>
      selectedProjectId === "ALL"
        ? state.projects
        : state.projects.filter((p) => p.id === selectedProjectId),
    [state.projects, selectedProjectId]
  );

  const isPostedDoc = (item: { documentStatus?: string | null; status?: string | null }) => {
    const docStatus = (item.documentStatus || "").toUpperCase();
    if (
      docStatus === "DRAFT" ||
      docStatus === "PENDING_APPROVAL" ||
      docStatus === "VOIDED" ||
      docStatus === "REJECTED" ||
      docStatus === "AMENDMENT_PENDING"
    ) {
      return false;
    }
    const status = (item.status || "").toUpperCase();
    if (
      status === "DRAFT" ||
      status === "PENDING" ||
      status === "VOIDED" ||
      status === "REJECTED" ||
      status === "CANCELLED"
    ) {
      return false;
    }
    return true;
  };

  const postedFilteredSales = useMemo(
    () => filteredSales.filter(isPostedDoc),
    [filteredSales]
  );
  const postedFilteredExpenses = useMemo(
    () => filteredExpenses.filter(isPostedDoc),
    [filteredExpenses]
  );
  const postedFilteredWorkers = useMemo(
    () => filteredWorkers.filter(isPostedDoc),
    [filteredWorkers]
  );

  const totalProjVal = selectedSubProject
    ? Number(selectedSubProject.budget) || 0
    : filteredProjects.reduce((acc, p) => acc + (Number(p.estimatedValue) || 0), 0);
  const totalSales = postedFilteredSales.reduce((acc, s) => acc + (Number(s.total) || 0), 0);
  const totalSalesCredit = postedFilteredSales.reduce((acc, s) => acc + (Number(s.credit) || 0), 0);
  const totalSalesDebit = postedFilteredSales.reduce((acc, s) => acc + (Number(s.debit) || 0), 0);

  const totalOpExp = postedFilteredExpenses.reduce((acc, e) => acc + (Number(e.total) || 0), 0);
  const totalWrkWages = postedFilteredWorkers.reduce((acc, w) => acc + (Number(w.total) || 0), 0);
  const totalWrkCredit = postedFilteredWorkers.reduce((acc, w) => acc + (Number(w.credit) || 0), 0);
  const totalWrkDebit = postedFilteredWorkers.reduce((acc, w) => acc + (Number(w.debit) || 0), 0);

  const operationalNetProfit = computeNetOperatingProfit(totalSales, totalOpExp, totalWrkWages);
  const netProfit =
    selectedBatch === "ALL" && glIncomeSummary !== null
      ? glIncomeSummary.netProfit
      : operationalNetProfit;

  const availableSubProjects = useMemo(() => {
    if (selectedProjectId === "ALL") {
      return state.projects.flatMap((p) => p.subProjects || []);
    }
    const proj = state.projects.find((p) => p.id === selectedProjectId);
    return proj ? proj.subProjects || [] : [];
  }, [state.projects, selectedProjectId]);

  const activeBatches = useMemo(() => {
    if (filteredInventoryBatches) return filteredInventoryBatches;
    return (state.inventoryBatches || []).filter((b) => {
      const matchProj = selectedProjectId === "ALL" || b.projectId === selectedProjectId;
      const matchSub = selectedSubProjectId === "ALL" || b.subProjectId === selectedSubProjectId;
      const matchBatch = selectedBatch === "ALL" || b.harvest === selectedBatch;
      return matchProj && matchSub && matchBatch;
    });
  }, [
    filteredInventoryBatches,
    state.inventoryBatches,
    selectedProjectId,
    selectedSubProjectId,
    selectedBatch,
  ]);

  const batchRecon = useMemo(
    () => reconcileHarvestInventory(activeBatches, postedFilteredSales),
    [activeBatches, postedFilteredSales]
  );

  const barData = useMemo(() => {
    const labels = filteredProjects.map((p) => p.name);
    const salesData = filteredProjects.map((p) =>
      postedFilteredSales
        .filter((s) => s.projectId === p.id)
        .reduce((a, b) => a + Number(b.total), 0)
    );
    const costData = filteredProjects.map((p) => {
      const e = postedFilteredExpenses
        .filter((x) => x.projectId === p.id)
        .reduce((a, b) => a + Number(b.total), 0);
      const w = postedFilteredWorkers
        .filter((x) => x.projectId === p.id)
        .reduce((a, b) => a + Number(b.total), 0);
      return e + w;
    });
    const profitData = labels.map((_, i) => salesData[i] - costData[i]);

    return {
      labels,
      datasets: [
        { label: lang === "ar" ? "المبيعات (Sales)" : "Sales", data: salesData, backgroundColor: "#10b981", borderRadius: 6 },
        { label: lang === "ar" ? "المصروفات والأجور (Costs)" : "Expenses & Wages", data: costData, backgroundColor: "#f59e0b", borderRadius: 6 },
        { label: lang === "ar" ? "صافي الربح (Net Profit)" : "Net Profit", data: profitData, backgroundColor: "#3b82f6", borderRadius: 6 },
      ],
    };
  }, [filteredProjects, postedFilteredSales, postedFilteredExpenses, postedFilteredWorkers, lang]);

  const doughnutData = useMemo(() => {
    const cats = ["وقود/محروقات", "وجبات غذائية", "مواد غذائية", "أجور نقل", "أخرى"];
    const catSums = cats.map((c) =>
      postedFilteredExpenses
        .filter((e) => e.category === c)
        .reduce((a, b) => a + Number(b.total), 0)
    );
    const totalWages = postedFilteredWorkers.reduce((a, b) => a + Number(b.total), 0);
    return {
      labels: [...cats, lang === "ar" ? "أجور العمال" : "Worker Wages"],
      datasets: [
        {
          data: [...catSums, totalWages],
          backgroundColor: ["#f59e0b", "#10b981", "#06b6d4", "#8b5cf6", "#64748b", "#4f46e5"],
        },
      ],
    };
  }, [postedFilteredExpenses, postedFilteredWorkers, lang]);

  function runReportAction(num: number) {
    if (num === 1) {
      onSwitchTab("projects");
      onToast(lang === "ar" ? "تم فتح محفظة المشاريع والفروع التجارية" : "Opened trading projects & branches");
    } else if (num === 2) {
      onSwitchTab("reports");
      onToast(lang === "ar" ? "تم فتح القوائم المالية وتقرير الربح والخسارة" : "Opened Financial Statements & P&L");
    } else if (num === 3) {
      onSwitchTab("inventory");
      onToast(lang === "ar" ? "تم فتح المخزون ودفعات البضائع والمستودعات" : "Opened Inventory Batches & Warehouses");
    } else if (num === 4) {
      document.getElementById("chartsSection")?.scrollIntoView({ behavior: "smooth" });
    } else if (num === 5) {
      onSwitchTab("sales");
      onToast(lang === "ar" ? "تم فتح فواتير المبيعات والإيرادات" : "Opened Sales Invoices & Revenues");
    } else if (num === 6) {
      onSwitchTab("procurement");
      onToast(lang === "ar" ? "تم فتح المشتريات وأوامر التوريد والموردين" : "Opened Procurement & Vendors");
    } else if (num === 7) {
      onSwitchTab("customers");
      onToast(lang === "ar" ? "تم فتح كشوفات وذمم العملاء" : "Opened Customer Statements & Receivables");
    } else if (num === 8) {
      onSwitchTab("workers");
      onToast(lang === "ar" ? "تم فتح كشف حساب وأجور العمال" : "Opened Worker Wages & Accounts");
    }
  }

  const reportItems =
    lang === "ar"
      ? [
        { num: 1, label: "المشاريع والفروع التجارية والدورات", badge: "محفظة" },
        { num: 2, label: "القوائم المالية وتقرير الربح والخسارة (P&L)", badge: "P&L" },
        { num: 3, label: "دفعات المخزون والمستودعات والأصناف", badge: "مخزون" },
        { num: 4, label: "الرسوم البيانية التحليلية للمشاريع", badge: "عرض" },
        { num: 5, label: "المبيعات والفواتير والإيرادات", badge: "مبيعات" },
        { num: 6, label: "المشتريات والتوريد والموردون", badge: "مشتريات" },
        { num: 7, label: "كشوفات العملاء والذمم المدينة", badge: "عملاء" },
        { num: 8, label: "أجور العمال والمصروفات التشغيلية", badge: "أجور" },
      ]
      : [
        { num: 1, label: "Trading Projects, Branches & Cycles", badge: "Portfolio" },
        { num: 2, label: "Financial Statements & P&L", badge: "P&L" },
        { num: 3, label: "Inventory Batches, Lots & Warehouses", badge: "Stock" },
        { num: 4, label: "Analytical Performance Charts", badge: "View" },
        { num: 5, label: "Sales Invoices & Revenues", badge: "Sales" },
        { num: 6, label: "Procurement, POs & Vendors", badge: "POs" },
        { num: 7, label: "Customer Statements & Receivables", badge: "AR" },
        { num: 8, label: "Worker Wages & Payroll", badge: "Payroll" },
      ];

  const searchedProjects = filteredProjects.filter((p) => {
    const q = searchVal.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.notes.toLowerCase().includes(q) ||
      p.harvests.some((h) => h.toLowerCase().includes(q))
    );
  });

  return (
    <section className="space-y-6">
      {/* Period Lock Notice if Active */}
      {state.settings?.periodLockDate && (
        <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs font-bold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span>🔒</span>
            <span>
              {lang === "ar"
                ? `الفترة المحاسبية مقفلة حتى تاريخ: ${state.settings.periodLockDate} (لا يمكن إضافة أو تعديل قيود بأثر رجعي)`
                : `Accounting period locked until: ${state.settings.periodLockDate} (No backdated transactions allowed)`}
            </span>
          </div>
          <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-500/20 font-mono">
            PERIOD_LOCKED
          </span>
        </div>
      )}

      {/* Top Action & Export Bar */}
      <div className="card-surface rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-extrabold">{dict.dashTitle}</h2>
          <p className="text-xs text-slate-500">{dict.dashSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 no-print">
          {lastRefreshedAt && (
            <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
              {formatRefreshTimestamp(lastRefreshedAt, lang)}
            </span>
          )}
          {onRefreshState && (
            <button
              type="button"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await onRefreshState();
                  setLastRefreshedAt(new Date().toISOString());
                  onToast(lang === "ar" ? "✅ تم تحديث ملخص المشاريع والأرصدة" : "✅ Dashboard refreshed");
                } catch {
                  onToast(lang === "ar" ? "تعذر تحديث البيانات" : "Refresh failed");
                } finally {
                  setRefreshing(false);
                }
              }}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>{lang === "ar" ? "تحديث" : "Refresh"}</span>
            </button>
          )}
          <button
            onClick={onExportExcel}
            className="px-3.5 py-2 rounded-xl accent-bg text-xs font-bold shadow-sm flex items-center gap-1.5"
          >
            📥 <span>{dict.btnExportExcel}</span>
          </button>
          <button
            onClick={() =>
              void printUasDocument({
                titleAr: "التقرير التنفيذي الموحد للمشاريع والأرباح",
                titleEn: "Executive Financial Dashboard Summary",
                documentNumber: `RPT-EXEC-${new Date().toISOString().slice(0, 10)}`,
                currency: "YER",
                status: "POSTED",
                format: "A4_LANDSCAPE",
                letterhead: resolveLetterheadFromProfile(state.enterpriseProfile),
                summaryCards: [
                  { labelAr: "قيمة المشاريع", labelEn: "Projects Value", value: formatAmt(totalProjVal), tone: "indigo" },
                  { labelAr: "إجمالي المبيعات", labelEn: "Total Sales", value: formatAmt(totalSales), tone: "emerald" },
                  { labelAr: "إجمالي المصروفات والأجور", labelEn: "Total Costs", value: formatAmt(totalOpExp + totalWrkWages), tone: "amber" },
                  { labelAr: "صافي الربح", labelEn: "Net Profit", value: formatAmt(netProfit), tone: netProfit >= 0 ? "emerald" : "rose" },
                ],
                tables: [
                  {
                    headingAr: "ملخص المشاريع النشطة",
                    headingEn: "Active Projects Overview",
                    columns: [
                      { key: "name", labelAr: "المشروع", labelEn: "Project" },
                      { key: "type", labelAr: "النوع", labelEn: "Type" },
                      { key: "est", labelAr: "القيمة التقديرية", labelEn: "Estimated Value", numeric: true },
                    ],
                    rows: filteredProjects.map((p) => ({
                      name: p.name,
                      type: p.type,
                      est: formatAmt(p.estimatedValue || 0),
                    })),
                  },
                ],
              })
            }
            className="px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
          >
            🖨️ <span>{dict.btnExportPDF}</span>
          </button>
        </div>
      </div>

      {/* Trading Scope Filter Bar */}
      {(onProjectChange || onSubProjectChange || onBatchChange) && (
        <div className="card-surface rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs no-print">
          <div>
            <label htmlFor={`${formUid}-proj-filter`} className="block text-[11px] font-bold text-slate-500 mb-1">
              {lang === "ar" ? "المشروع / الفرع التجاري" : "Trading Project / Branch"}
            </label>
            <select
              id={`${formUid}-proj-filter`}
              name="dashboard_project_filter"
              value={selectedProjectId}
              onChange={(e) => onProjectChange?.(e.target.value)}
              disabled={!onProjectChange}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
            >
              <option value="ALL">{dict.allProjects}</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-subproj-filter`} className="block text-[11px] font-bold text-slate-500 mb-1">
              {lang === "ar" ? "الفرع الفرعي / مركز التكلفة" : "Sub-Branch / Cost Center"}
            </label>
            <select
              id={`${formUid}-subproj-filter`}
              name="dashboard_subproject_filter"
              value={selectedSubProjectId}
              onChange={(e) => onSubProjectChange?.(e.target.value)}
              disabled={!onSubProjectChange}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
            >
              <option value="ALL">{lang === "ar" ? "كافة الفروع ومراكز التكلفة" : "All Branches & Cost Centers"}</option>
              {availableSubProjects.map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${formUid}-batch-filter`} className="block text-[11px] font-bold text-slate-500 mb-1">
              {lang === "ar" ? "الدفعة / الفترة التشغيلية" : "Inventory Batch / Period"}
            </label>
            <select
              id={`${formUid}-batch-filter`}
              name="dashboard_batch_filter"
              value={selectedBatch}
              onChange={(e) => onBatchChange?.(e.target.value)}
              disabled={!onBatchChange}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
            >
              <option value="ALL">{dict.allHarvests}</option>
              {availableBatches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* KPI Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">{dict.kpiProjectValue}</div>
          <div className="text-xl font-extrabold mt-1">{formatAmt(totalProjVal)}</div>
          <div className="text-[11px] text-emerald-600 mt-1 font-medium">
            {lang === "ar" ? `${filteredProjects.length} مشاريع/فروع نشطة` : `${filteredProjects.length} active projects/branches`}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">
            {lang === "ar" ? "دفعات المخزون والوحدات المتاحة" : "Inventory Batches & Stock"}
          </div>
          <div className="text-xl font-extrabold mt-1 text-sky-600 tabular-nums">
            {fmtNum(batchRecon.summary.totalRemaining)} {lang === "ar" ? "وحدة" : "units"}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {lang === "ar"
              ? `${activeBatches.length} دفعة • الوارد: ${fmtNum(batchRecon.summary.totalHarvested)}`
              : `${activeBatches.length} lots • Inbound: ${fmtNum(batchRecon.summary.totalHarvested)}`}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">{dict.kpiTotalSales}</div>
          <div className="text-xl font-extrabold mt-1 text-emerald-600">
            {formatAmt(totalSales)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {lang === "ar"
              ? `دائن (مقبوض): ${fmtNum(totalSalesCredit)} | مدين: ${fmtNum(totalSalesDebit)}`
              : `Paid: ${fmtNum(totalSalesCredit)} | Receivable: ${fmtNum(totalSalesDebit)}`}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">{dict.kpiOperatingExp}</div>
          <div className="text-xl font-extrabold mt-1 text-amber-600">
            {formatAmt(totalOpExp)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">{dict.kpiOpExpSub}</div>
        </div>
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">{dict.kpiWorkerWages}</div>
          <div className="text-xl font-extrabold mt-1 text-indigo-600">
            {formatAmt(totalWrkWages)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {lang === "ar"
              ? `مدفوع (دائن): ${fmtNum(totalWrkCredit)} | متبقي (مدين): ${fmtNum(totalWrkDebit)}`
              : `Paid: ${fmtNum(totalWrkCredit)} | Payable: ${fmtNum(totalWrkDebit)}`}
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4 shadow-sm">
          <div className="text-xs text-slate-500 font-semibold">{dict.kpiNetProfit}</div>
          <div
            className={`text-xl font-extrabold mt-1 ${netProfit >= 0 ? "text-emerald-600" : "text-rose-600"
              }`}
          >
            {formatAmt(netProfit)}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {selectedBatch === "ALL" && glIncomeSummary !== null
              ? lang === "ar"
                ? "صافي الربح المرحّل في الأستاذ العام (Posted GL)"
                : "Posted GL Net Income"
              : lang === "ar"
                ? "الإيرادات - (المصروفات + الأجور)"
                : "Revenues - (Expenses + Wages)"}
          </div>
        </div>
      </div>

      {/* 8 Report Quick-Filter & Export Hub */}
      <div className="card-surface rounded-2xl p-4">
        <h3 className="text-sm font-bold mb-3">{dict.eightReportsHeading}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          {reportItems.map((item) => (
            <button
              key={item.num}
              onClick={() => runReportAction(item.num)}
              className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-right flex items-center justify-between gap-2 transition"
            >
              <span>
                <strong>{item.num}.</strong> {item.label}
              </span>
              <span className="accent-badge px-2 py-0.5 rounded font-bold shrink-0">
                {item.badge}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Charts Row */}
      <div id="chartsSection" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card-surface rounded-2xl p-4">
          <h3 className="text-sm font-bold mb-2">{dict.chartProjectTitle}</h3>
          <div className="relative h-72">
            <Bar
              data={barData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom" } },
              }}
            />
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4">
          <h3 className="text-sm font-bold mb-2">{dict.chartExpenseTitle}</h3>
          <div className="relative h-72">
            <Doughnut
              data={doughnutData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom" } },
              }}
            />
          </div>
        </div>
      </div>

      {/* Comprehensive Trading Projects, Batches & Profit/Loss Table */}
      <div className="card-surface rounded-2xl p-4 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold">{dict.projSummaryTableTitle}</h3>
          <input id={`${formUid}-f1`} name="text_field_1" aria-label={lang === "ar" ? "ابحث باسم المشروع أو الفرع أو الدفعة..." : "Search project, branch, or batch..."}
            value={searchVal}
            onChange={(e) => setSearchVal(e.target.value)}
            type="text"
            placeholder={lang === "ar" ? "ابحث باسم المشروع أو الفرع أو الدفعة..." : "Search project, branch, or batch..."}
            className="rounded-xl border border-slate-300 bg-transparent px-3 py-1.5 text-xs"
          />
        </div>
        <table className="w-full text-xs text-right border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
              <th className="p-2.5">{lang === "ar" ? "المشروع / الفرع" : "Project / Branch"}</th>
              <th className="p-2.5">{lang === "ar" ? "النوع" : "Type"}</th>
              <th className="p-2.5">{lang === "ar" ? "القيمة التقديرية" : "Estimated Value"}</th>
              <th className="p-2.5">{lang === "ar" ? "الدفعات / الفترات التشغيلية" : "Batches / Lots"}</th>
              <th className="p-2.5">{lang === "ar" ? "دفعات المخزون" : "Stock Lots"}</th>
              <th className="p-2.5">{lang === "ar" ? "إجمالي المبيعات" : "Total Sales"}</th>
              <th className="p-2.5">{lang === "ar" ? "المقبوض (دائن)" : "Collected"}</th>
              <th className="p-2.5">{lang === "ar" ? "ديون العملاء (مدين)" : "Receivables"}</th>
              <th className="p-2.5">{lang === "ar" ? "المصروفات التشغيلية" : "Op. Expenses"}</th>
              <th className="p-2.5">{lang === "ar" ? "أجور العمال" : "Worker Wages"}</th>
              <th className="p-2.5">{lang === "ar" ? "صافي الربح / الخسارة" : "Net P&L"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
            {searchedProjects.map((p) => {
              const pSales = postedFilteredSales.filter((s) => s.projectId === p.id);
              const pExp = postedFilteredExpenses.filter((e) => e.projectId === p.id);
              const pWrk = postedFilteredWorkers.filter((w) => w.projectId === p.id);
              const pLots = activeBatches.filter((b) => b.projectId === p.id);

              const sTotal = pSales.reduce((a, b) => a + Number(b.total), 0);
              const sCred = pSales.reduce((a, b) => a + Number(b.credit), 0);
              const sDeb = pSales.reduce((a, b) => a + Number(b.debit), 0);
              const eTotal = pExp.reduce((a, b) => a + Number(b.total), 0);
              const wTotal = pWrk.reduce((a, b) => a + Number(b.total), 0);
              const pNet = computeNetOperatingProfit(sTotal, eTotal, wTotal);

              return (
                <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="p-2.5 font-bold">{p.name}</td>
                  <td className="p-2.5">
                    <span className="accent-badge px-2 py-0.5 rounded text-[11px] font-semibold">
                      {p.type}
                    </span>
                  </td>
                  <td className="p-2.5 font-semibold">{fmtNum(p.estimatedValue)}</td>
                  <td className="p-2.5">
                    {(p.harvests || []).length} ({(p.harvests || []).join("، ")})
                  </td>
                  <td className="p-2.5 font-mono">{pLots.length}</td>
                  <td className="p-2.5 font-bold text-emerald-600">{fmtNum(sTotal)}</td>
                  <td className="p-2.5">{fmtNum(sCred)}</td>
                  <td className="p-2.5 text-rose-600 font-semibold">{fmtNum(sDeb)}</td>
                  <td className="p-2.5 text-amber-600">{fmtNum(eTotal)}</td>
                  <td className="p-2.5 text-indigo-600">{fmtNum(wTotal)}</td>
                  <td
                    className={`p-2.5 font-extrabold ${pNet >= 0 ? "text-emerald-600" : "text-rose-600"
                      }`}
                  >
                    {fmtNum(pNet)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Sub-Projects / Cost Centers Profitability & Budget Utilization */}
      <div className="card-surface rounded-2xl p-4 overflow-x-auto space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <span>تحليل ربحية القطاعات الفرعية ومراكز التكلفة (Sub-Projects & Cost Centers)</span>
              <span className="accent-badge px-2 py-0.5 rounded text-[10px] font-mono font-bold">
                IFRS Multi-Dimensional
              </span>
            </h3>
            <p className="text-xs text-slate-500">
              متابعة الموازنة، المصروفات الفعلية، الإيرادات المباشرة، وهامش الربحية لكل قطاع فرعي
            </p>
          </div>
          <button
            onClick={() => onSwitchTab("projects")}
            className="text-xs font-bold text-sky-600 hover:underline"
          >
            إدارة القطاعات الفرعية ←
          </button>
        </div>

        {state.projects.every((p) => !p.subProjects || p.subProjects.length === 0) ? (
          <div className="text-center py-6 text-xs text-slate-500">
            لم يتم إنشاء قطاعات فرعية بعد. يمكنك إضافة قطاعات من تبويب المشاريع لمتابعة مراكز التكلفة التحليلية.
          </div>
        ) : (
          <table className="w-full text-xs text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
                <th className="p-2.5">رمز القطاع</th>
                <th className="p-2.5">اسم القطاع الفرعي</th>
                <th className="p-2.5">المشروع الأب</th>
                <th className="p-2.5">الموازنة التقديرية</th>
                <th className="p-2.5">المصروف الفعلي</th>
                <th className="p-2.5">نسبة الاستهلاك</th>
                <th className="p-2.5">الإيرادات المحققة</th>
                <th className="p-2.5">صافي الربح / الخسارة</th>
                <th className="p-2.5">الهامش %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {state.projects.flatMap((p) =>
                (p.subProjects || []).map((sp) => {
                  const spExp = state.expenses
                    .filter((e) => e.subProjectId === sp.id)
                    .reduce((a, b) => a + Number(b.total), 0);
                  const spWrk = state.workers
                    .filter((w) => w.subProjectId === sp.id)
                    .reduce((a, b) => a + Number(b.total), 0);
                  const spSales = state.sales
                    .filter((s) => s.subProjectId === sp.id)
                    .reduce((a, b) => a + Number(b.total), 0);
                  const actualCost = spExp + spWrk;
                  const profit = spSales - actualCost;
                  const budget = Number(sp.budget) || 0;
                  const utilPct = budget > 0 ? (actualCost / budget) * 100 : 0;
                  const marginPct = spSales > 0 ? (profit / spSales) * 100 : 0;
                  const isOver = budget > 0 && actualCost > budget;

                  return (
                    <tr key={sp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="p-2.5 font-mono font-bold text-sky-700 dark:text-sky-300">{sp.code}</td>
                      <td className="p-2.5 font-bold">{sp.nameAr}</td>
                      <td className="p-2.5 text-slate-600 dark:text-slate-400">{p.name}</td>
                      <td className="p-2.5 font-mono">{fmtNum(budget)}</td>
                      <td className="p-2.5 font-mono text-amber-700 dark:text-amber-400 font-bold">
                        {fmtNum(actualCost)}
                      </td>
                      <td className="p-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${isOver ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                            }`}
                        >
                          {utilPct.toFixed(1)}%
                        </span>
                      </td>
                      <td className="p-2.5 font-mono text-emerald-600 dark:text-emerald-400 font-bold">
                        {fmtNum(spSales)}
                      </td>
                      <td
                        className={`p-2.5 font-mono font-extrabold ${profit >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                          }`}
                      >
                        {fmtNum(profit)}
                      </td>
                      <td
                        className={`p-2.5 font-mono font-bold ${marginPct >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600"
                          }`}
                      >
                        {marginPct.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

