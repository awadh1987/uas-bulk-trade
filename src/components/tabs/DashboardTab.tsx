"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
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
import {
  AlertTriangle,
  Bell,
  Boxes,
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  Landmark,
  MessageSquare,
  PackageCheck,
  Printer,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Truck,
} from "lucide-react";
import { fmtNum, formatCurrencyVal, type CurrencyCode } from "@/lib/formulas";
import { useActiveWarehouseScope } from "@/hooks/useActiveWarehouseScope";
import { formatRefreshTimestamp } from "@/lib/uiFormatters";
import { type TradingSectorMode } from "@/lib/sectorTerminology";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
} from "@/lib/print/uasDocumentPrinter";
import { canAccessModule } from "@/lib/permissions";
import type {
  LanguageCode,
  TabId,
  UasBootstrapState,
  UasInventoryBatch,
  UasOperatingExpense,
  UasSaleTransaction,
  UasUser,
  UasWorkerWage,
} from "@/types/uas";

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend);

interface DashboardSummaryResponse {
  success: boolean;
  generatedAt: string;
  scope: {
    tenantSlug: string;
    orgName: string;
    defaultCurrency: string;
    warehouseId: string;
    costCenterId: string;
    period: string;
    fromDate: string | null;
    toDate: string | null;
    importBatchId: string;
    periodLockDate: string | null;
    lockedPeriodsCount: number;
    warehouses: Array<{ id: string; code: string; nameAr: string; nameEn: string; isDefault: boolean }>;
    costCenters: Array<{ id: string; code: string; nameAr: string; nameEn: string; centerType: string }>;
    importBatches: Array<{
      id: string;
      batchNumber: string;
      fileName: string;
      status: string;
      committedItems: number;
      createdAt: string;
    }>;
  };
  catalogAndStock: {
    totalActiveSkus: number;
    publishedPortalSkus: number;
    totalOnHandBase: number;
    totalAvailableBase: number;
    totalReservedBase: number;
    totalOutboundStagedBase: number;
    totalInventoryValueBase: number;
    lowStockCount: number;
    expiredLotsCount: number;
    expiring7DaysCount: number;
    expiring30DaysCount: number;
    recentImportBatchesCount: number;
    warehouseBreakdown: Array<{
      warehouseId: string;
      code: string;
      nameAr: string;
      skuCount: number;
      onHandBase: number;
      availableBase: number;
      reservedBase: number;
      stagedBase: number;
      stockValueBase: number;
    }>;
  };
  core2Ops: {
    openPoCount: number;
    grnPostedCount: number;
    grnTotalValueBase: number;
    outboundPendingPick: number;
    outboundPackedStaged: number;
    outboundDispatched: number;
    tripsPlanned: number;
    tripsInTransit: number;
    tripsDelivered: number;
    returnsOpenCount: number;
    returnsSettledCount: number;
  };
  salesAndPortal: {
    invoiceCount: number;
    totalInvoicedBase: number;
    totalPaidBase: number;
    totalReceivablesBase: number;
    receiptCount: number;
    totalCollectedBase: number;
    arAging: {
      current: number;
      days1to30: number;
      days31to60: number;
      days61to90: number;
      days90Plus: number;
    };
    portalClientsActive: number;
    portalClientsPending: number;
    triagePendingCount: number;
    ordersInFulfillmentCount: number;
    ordersDeliveredCount: number;
    unreadClientThreadsCount: number;
  };
  accountingAndTreasury: {
    glBalanced: boolean;
    glBalanceDiff: number;
    hygieneOk: boolean;
    invalidControlAccountsCount: number;
    legacyAgriAccountsCount: number;
    unlinkedActiveWarehousesCount: number;
    costCenterPnl: {
      totalRevenue: number;
      totalExpenses: number;
      netProfitOrLoss: number;
      rows: Array<{
        costCenterId: string | null;
        code: string;
        nameAr: string;
        nameEn: string;
        totalRevenue: number;
        totalExpenses: number;
        netProfitOrLoss: number;
      }>;
    };
    treasuryTotalYer: number;
    treasuryByType: { VAULT: number; BANK: number; WALLET: number };
    treasuryAccounts: Array<{
      id: string;
      code: string;
      nameAr: string;
      nameEn: string;
      type: string;
      currency: string;
      balance: number;
      balanceYER: number;
    }>;
  };
  notificationsAndOutbox: {
    unreadNotificationsCount: number;
    recentNotifications: Array<{
      id: string;
      eventType: string;
      severity: string;
      titleAr: string;
      titleEn: string;
      targetTab: string | null;
      isRead: boolean;
      createdAt: string;
    }>;
    whatsapp: {
      pendingApproval: number;
      queued: number;
      sent: number;
      failed: number;
      deadLetter: number;
    };
    pendingApprovalsCount: number;
  };
}

interface DashboardTabProps {
  state: UasBootstrapState;
  lang: LanguageCode;
  sector?: TradingSectorMode;
  currency: CurrencyCode;
  currentUser?: UasUser | null;
  currentUserRole?: string | null;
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
  onOpenClientPortal?: () => void;
  onOpenInventorySection?: (section: "items" | "catalog" | "fulfillment") => void;
  onOpenNotifications?: () => void;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

function BdiNum({ value, className = "" }: { value: string | number; className?: string }) {
  return (
    <bdi dir="ltr" className={`tabular-nums inline-block ${className}`}>
      {value}
    </bdi>
  );
}

export function DashboardTab({
  state,
  lang,
  currency,
  currentUser,
  currentUserRole,
  onExportExcel,
  onSwitchTab,
  onOpenClientPortal,
  onOpenInventorySection,
  onOpenNotifications,
  onRefreshState,
  onToast,
}: DashboardTabProps) {
  const canAccessClientPortal = canAccessModule(
    currentUser ?? currentUserRole ?? "SUPER_ADMIN",
    "customers"
  );
  const formUid = useId();
  const isAr = lang === "ar";
  const [warehouseId, setWarehouseId] = useActiveWarehouseScope();
  const [costCenterId, setCostCenterId] = useState("ALL");
  const [period, setPeriod] = useState("ALL");
  const [importBatchId, setImportBatchId] = useState("ALL");
  const [searchVal, setSearchVal] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const buildSummaryUrl = useCallback(() => {
    const qs = new URLSearchParams();
    if (warehouseId !== "ALL") qs.set("warehouseId", warehouseId);
    if (costCenterId !== "ALL") qs.set("costCenterId", costCenterId);
    if (period !== "ALL") qs.set("period", period);
    if (importBatchId !== "ALL") qs.set("importBatchId", importBatchId);
    return `/api/ops/dashboard-summary?${qs.toString()}`;
  }, [warehouseId, costCenterId, period, importBatchId]);

  const loadSummary = useCallback(async () => {
    const res = await fetch(buildSummaryUrl(), { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as DashboardSummaryResponse;
    if (!data?.success) {
      throw new Error("تعذر تحميل ملخص المؤشرات");
    }
    setSummary(data);
    setLoadError(null);
    setLastRefreshedAt(data.generatedAt || new Date().toISOString());
  }, [buildSummaryUrl]);

  useEffect(() => {
    let active = true;
    const url = buildSummaryUrl();
    fetch(url, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: DashboardSummaryResponse) => {
        if (!active || !data?.success) return;
        setSummary(data);
        setLoadError(null);
        setLastRefreshedAt(data.generatedAt || new Date().toISOString());
      })
      .catch(() => {
        if (active) {
          setLoadError(
            isAr ? "تعذر تحميل المؤشرات التجارية المباشرة" : "Failed to load live commercial KPIs"
          );
        }
      });
    return () => {
      active = false;
    };
  }, [buildSummaryUrl, isAr]);

  const formatAmt = useCallback(
    (amountYER: number) =>
      currency === "YER"
        ? `${fmtNum(amountYER)} ${isAr ? "ريال" : "YER"}`
        : formatCurrencyVal(amountYER, currency, state.exchangeRates),
    [currency, isAr, state.exchangeRates]
  );

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadSummary(), onRefreshState ? onRefreshState() : Promise.resolve()]);
      setLastRefreshedAt(new Date().toISOString());
      onToast(isAr ? "✅ تم تحديث مؤشرات لوحة التحكم التجارية" : "✅ Commercial dashboard refreshed");
    } catch {
      onToast(isAr ? "تعذر تحديث بيانات لوحة التحكم" : "Dashboard refresh failed");
    } finally {
      setRefreshing(false);
    }
  };

  // Chart 1: Cost Center P&L (excluding YEAR_END_CLOSING), falling back to Warehouse Stock Value
  const primaryBarData = useMemo(() => {
    const ccRows = summary?.accountingAndTreasury.costCenterPnl.rows || [];
    if (ccRows.length > 0) {
      const top = ccRows.slice(0, 8);
      return {
        mode: "cc" as const,
        data: {
          labels: top.map((r) => (isAr ? r.nameAr : r.nameEn || r.nameAr)),
          datasets: [
            {
              label: isAr ? "الإيرادات" : "Revenue",
              data: top.map((r) => r.totalRevenue),
              backgroundColor: "#10b981",
              borderRadius: 6,
            },
            {
              label: isAr ? "المصروفات" : "Expenses",
              data: top.map((r) => r.totalExpenses),
              backgroundColor: "#f59e0b",
              borderRadius: 6,
            },
            {
              label: isAr ? "صافي النتيجة" : "Net P&L",
              data: top.map((r) => r.netProfitOrLoss),
              backgroundColor: "#3b82f6",
              borderRadius: 6,
            },
          ],
        },
      };
    }
    const whRows = summary?.catalogAndStock.warehouseBreakdown || [];
    return {
      mode: "wh" as const,
      data: {
        labels: whRows.map((w) => w.nameAr),
        datasets: [
          {
            label: isAr ? "المتاح (وحدة أساسية)" : "Available (Base)",
            data: whRows.map((w) => w.availableBase),
            backgroundColor: "#10b981",
            borderRadius: 6,
          },
          {
            label: isAr ? "المحجوز (وحدة أساسية)" : "Reserved (Base)",
            data: whRows.map((w) => w.reservedBase),
            backgroundColor: "#f59e0b",
            borderRadius: 6,
          },
          {
            label: isAr ? "المجهّز للصادر" : "Outbound Staged",
            data: whRows.map((w) => w.stagedBase),
            backgroundColor: "#6366f1",
            borderRadius: 6,
          },
        ],
      },
    };
  }, [summary, isAr]);

  // Chart 2: Treasury & Receivables Distribution
  const liquidityDoughnutData = useMemo(() => {
    const tr = summary?.accountingAndTreasury.treasuryByType || { VAULT: 0, BANK: 0, WALLET: 0 };
    const ar = summary?.salesAndPortal.totalReceivablesBase || 0;
    const inv = summary?.catalogAndStock.totalInventoryValueBase || 0;
    return {
      labels: isAr
        ? ["الصناديق النقدية", "الحسابات البنكية", "المحافظ الإلكترونية", "ذمم العملاء (AR)", "قيمة المخزون"]
        : ["Cash Vaults", "Bank Accounts", "Digital Wallets", "Receivables (AR)", "Inventory Value"],
      datasets: [
        {
          data: [
            Math.max(0, tr.VAULT),
            Math.max(0, tr.BANK),
            Math.max(0, tr.WALLET),
            Math.max(0, ar),
            Math.max(0, inv),
          ],
          backgroundColor: ["#10b981", "#3b82f6", "#8b5cf6", "#f59e0b", "#06b6d4"],
        },
      ],
    };
  }, [summary, isAr]);

  const filteredWarehouses = useMemo(() => {
    const rows = summary?.catalogAndStock.warehouseBreakdown || [];
    const q = searchVal.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (w) => w.nameAr.toLowerCase().includes(q) || w.code.toLowerCase().includes(q)
    );
  }, [summary, searchVal]);

  const filteredCcRows = useMemo(() => {
    const rows = summary?.accountingAndTreasury.costCenterPnl.rows || [];
    const q = searchVal.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.nameAr.toLowerCase().includes(q) ||
        r.nameEn.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q)
    );
  }, [summary, searchVal]);

  const quickActions: Array<{
    num: number;
    labelAr: string;
    labelEn: string;
    badgeAr: string;
    badgeEn: string;
    onClick: () => void;
  }> = [
    {
      num: 1,
      labelAr: "الكتالوج الموحد والمخزون متعدد الوحدات",
      labelEn: "Unified Catalog & Multi-Unit Stock",
      badgeAr: "كتالوج",
      badgeEn: "Catalog",
      onClick: () => {
        if (onOpenInventorySection) {
          onOpenInventorySection("catalog");
        } else {
          onSwitchTab("inventory");
        }
        onToast(isAr ? "تم فتح الكتالوج والتسعير الموحد" : "Opened Unified Catalog & Pricing");
      },
    },
    {
      num: 2,
      labelAr: "التجهيز والشحن والوارد والمرتجعات",
      labelEn: "Fulfillment, Dispatch & Returns",
      badgeAr: "تشغيل",
      badgeEn: "Fulfillment",
      onClick: () => {
        if (onOpenInventorySection) {
          onOpenInventorySection("fulfillment");
        } else {
          onSwitchTab("inventory");
        }
        onToast(isAr ? "تم فتح التجهيز والشحن والمرتجعات" : "Opened Fulfillment & Dispatch");
      },
    },
    {
      num: 3,
      labelAr: "المبيعات والفواتير والتحصيل وبوابة العملاء",
      labelEn: "Sales Invoices, Receipts & Client Portal",
      badgeAr: "مبيعات",
      badgeEn: "Sales",
      onClick: () => {
        onSwitchTab("sales");
        onToast(isAr ? "تم فتح المبيعات وبوابة العملاء" : "Opened Sales & Client Portal");
      },
    },
    {
      num: 4,
      labelAr: "كشوفات العملاء وأعمار الذمم (AR Aging)",
      labelEn: "Customer Statements & AR Aging",
      badgeAr: "ذمم",
      badgeEn: "AR",
      onClick: () => {
        onSwitchTab("customers");
        onToast(isAr ? "تم فتح كشوفات وذمم العملاء" : "Opened Customer Statements");
      },
    },
    {
      num: 5,
      labelAr: "المشتريات وأوامر الشراء (PO) والموردون",
      labelEn: "Procurement, POs & Vendors",
      badgeAr: "مشتريات",
      badgeEn: "POs",
      onClick: () => {
        onSwitchTab("procurement");
        onToast(isAr ? "تم فتح المشتريات والموردين" : "Opened Procurement & Vendors");
      },
    },
    {
      num: 6,
      labelAr: "الخزينة والصناديق والبنوك والمحافظ",
      labelEn: "Treasury, Vaults, Banks & Wallets",
      badgeAr: "خزينة",
      badgeEn: "Treasury",
      onClick: () => {
        onSwitchTab("treasury");
        onToast(isAr ? "تم فتح الخزينة والبنوك" : "Opened Treasury & Banks");
      },
    },
    {
      num: 7,
      labelAr: "القوائم المالية وأرباح مراكز التكلفة (P&L)",
      labelEn: "Financial Statements & Cost Center P&L",
      badgeAr: "تقارير",
      badgeEn: "P&L",
      onClick: () => {
        onSwitchTab("reports");
        onToast(isAr ? "تم فتح القوائم المالية ومراكز التكلفة" : "Opened Financial Reports");
      },
    },
    {
      num: 8,
      labelAr: "الرقابة والتدقيق وسجل الاعتمادات والإشعارات",
      labelEn: "Audit Trail, Approvals & Notifications",
      badgeAr: "رقابة",
      badgeEn: "Audit",
      onClick: () => {
        onSwitchTab("audit");
        onToast(isAr ? "تم فتح الرقابة وسجل التدقيق" : "Opened Audit & Governance");
      },
    },
  ];

  const periodLockDate = summary?.scope.periodLockDate ?? state.settings?.periodLockDate ?? null;
  const tenantSlug = summary?.scope.tenantSlug || state.enterpriseProfile?.tenantSlug || "default";

  const handlePrintPdf = () => {
    void printUasDocument({
      titleAr: "التقرير التنفيذي للوحة التحكم التجارية",
      titleEn: "Commercial Executive Dashboard Summary",
      documentNumber: `RPT-COMM-${new Date().toISOString().slice(0, 10)}`,
      currency: "YER",
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead: resolveLetterheadFromProfile(state.enterpriseProfile),
      notes: `${isAr ? "نطاق المنشأة" : "Tenant"}: ${tenantSlug} | ${isAr ? "الفترة" : "Period"}: ${period} | ${isAr ? "توازن الأستاذ العام" : "GL Balance"}: ${summary?.accountingAndTreasury.glBalanced ? "OK (0.00)" : "REVIEW"}`,
      summaryCards: [
        {
          labelAr: "إجمالي الفواتير والمبيعات",
          labelEn: "Total Sales",
          value: formatAmt(summary?.salesAndPortal.totalInvoicedBase || 0),
          tone: "emerald",
        },
        {
          labelAr: "الذمم المدينة (AR)",
          labelEn: "Receivables",
          value: formatAmt(summary?.salesAndPortal.totalReceivablesBase || 0),
          tone: "amber",
        },
        {
          labelAr: "قيمة المخزون التجاري",
          labelEn: "Inventory Value",
          value: formatAmt(summary?.catalogAndStock.totalInventoryValueBase || 0),
          tone: "indigo",
        },
        {
          labelAr: "صافي ربح مراكز التكلفة",
          labelEn: "Cost Center Net P&L",
          value: formatAmt(summary?.accountingAndTreasury.costCenterPnl.netProfitOrLoss || 0),
          tone:
            (summary?.accountingAndTreasury.costCenterPnl.netProfitOrLoss || 0) >= 0
              ? "emerald"
              : "rose",
        },
      ],
      tables: [
        {
          headingAr: "ملخص أرصدة المستودعات التجارية",
          headingEn: "Commercial Warehouse Stock Buckets",
          columns: [
            { key: "code", labelAr: "الكود", labelEn: "Code" },
            { key: "name", labelAr: "المستودع", labelEn: "Warehouse" },
            { key: "onHand", labelAr: "الفعلي", labelEn: "On Hand", numeric: true },
            { key: "avail", labelAr: "المتاح", labelEn: "Available", numeric: true },
            { key: "resv", labelAr: "المحجوز", labelEn: "Reserved", numeric: true },
            { key: "val", labelAr: "القيمة", labelEn: "Value", numeric: true },
          ],
          rows: (summary?.catalogAndStock.warehouseBreakdown || []).map((w) => ({
            code: w.code,
            name: w.nameAr,
            onHand: fmtNum(w.onHandBase),
            avail: fmtNum(w.availableBase),
            resv: fmtNum(w.reservedBase),
            val: formatAmt(w.stockValueBase),
          })),
        },
        {
          headingAr: "ربحية مراكز التكلفة (مستثنى الإقفال السنوي)",
          headingEn: "Cost Center P&L (Excl. Year-End Closing)",
          columns: [
            { key: "code", labelAr: "الكود", labelEn: "Code" },
            { key: "name", labelAr: "مركز التكلفة", labelEn: "Cost Center" },
            { key: "rev", labelAr: "الإيرادات", labelEn: "Revenue", numeric: true },
            { key: "exp", labelAr: "المصروفات", labelEn: "Expenses", numeric: true },
            { key: "net", labelAr: "صافي النتيجة", labelEn: "Net P&L", numeric: true },
          ],
          rows: (summary?.accountingAndTreasury.costCenterPnl.rows || []).map((r) => ({
            code: r.code,
            name: isAr ? r.nameAr : r.nameEn || r.nameAr,
            rev: formatAmt(r.totalRevenue),
            exp: formatAmt(r.totalExpenses),
            net: formatAmt(r.netProfitOrLoss),
          })),
        },
      ],
    });
  };

  return (
    <section className="space-y-6" data-testid="commercial-dashboard-root">
      {/* Period Lock Notice if Active */}
      {periodLockDate && (
        <div
          data-testid="dashboard-period-lock-banner"
          className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs font-bold flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <span>🔒</span>
            <span>
              {isAr
                ? "الفترة المحاسبية مقفلة حتى تاريخ: "
                : "Accounting period locked until: "}
              <BdiNum value={periodLockDate} />
            </span>
          </div>
          <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-500/20 font-mono">
            PERIOD_LOCKED
          </span>
        </div>
      )}

      {/* Role-Adaptive Quick-Action Workspace Cards */}
      {(() => {
        const r = String(currentUserRole || "SUPER_ADMIN").toUpperCase();
        type RoleCard = { labelAr: string; labelEn: string; descAr: string; descEn: string; badge: string; onClick: () => void };
        let headingAr = "إجراءات سريعة حسب دورك الوظيفي";
        let headingEn = "Role-Adaptive Quick Actions";
        let cards: RoleCard[];

        if (r === "SALES_COLLECTOR") {
          headingAr = "مكتب المبيعات والتحصيل السريع";
          headingEn = "Sales & Collection Desk";
          cards = [
            { labelAr: "فاتورة مبيعات جديدة", labelEn: "New Invoice", descAr: "إصدار فاتورة جملة أو تجزئة", descEn: "Create wholesale or retail invoice", badge: "مبيعات", onClick: () => onSwitchTab("sales") },
            { labelAr: "نقطة البيع (POS)", labelEn: "POS Terminal", descAr: "بيع نقدي سريع وطباعة إيصال", descEn: "Fast cash checkout & receipt", badge: "POS", onClick: () => onSwitchTab("sales") },
            { labelAr: "سند قبض عميل", labelEn: "Client Receipt", descAr: "تسجيل دفعة أو تحصيل ذمة", descEn: "Record payment or collection", badge: "تحصيل", onClick: () => onSwitchTab("treasury") },
            { labelAr: "كشوفات العملاء وطابور الطلبات", labelEn: "Customers & Walk-in Queue", descAr: "متابعة الأرصدة والطلبات المفتوحة", descEn: "Balances & walk-in orders", badge: "عملاء", onClick: () => onSwitchTab("customers") },
          ];
        } else if (r === "PROCUREMENT_OFFICER") {
          headingAr = "مكتب المشتريات والتوريد والمخزون";
          headingEn = "Procurement & Stock Desk";
          cards = [
            { labelAr: "أمر شراء جديد (PO)", labelEn: "New Purchase Order", descAr: "إنشاء طلب توريد من مورد", descEn: "Create vendor purchase order", badge: "PO", onClick: () => onSwitchTab("procurement") },
            { labelAr: "استلام بضاعة (GRN)", labelEn: "Receive Stock", descAr: "تأكيد الوارد للمستودع", descEn: "Post incoming warehouse stock", badge: "GRN", onClick: () => onSwitchTab("inventory") },
            { labelAr: "فاتورة مورد", labelEn: "Vendor Bill", descAr: "تسجيل فاتورة مشتريات معتمدة", descEn: "Record approved supplier bill", badge: "فواتير", onClick: () => onSwitchTab("procurement") },
            { labelAr: "أرصدة المخزون", labelEn: "Stock Balances", descAr: "مراجعة المتاح والمنخفض والمنتهي", descEn: "Check available & low stock", badge: "مخزون", onClick: () => onSwitchTab("inventory") },
          ];
        } else if (r === "FIELD_ACCOUNTANT" || r === "CHIEF_ACCOUNTANT") {
          headingAr = "مكتب المحاسبة والخزينة والتقارير";
          headingEn = "Accounting & Treasury Desk";
          cards = [
            { labelAr: "سند قبض / صرف", labelEn: "Receipt / Payment Voucher", descAr: "ترحيل الحركات النقدية والبنكية", descEn: "Post cash & bank vouchers", badge: "خزينة", onClick: () => onSwitchTab("treasury") },
            { labelAr: "المصروفات التشغيلية", labelEn: "Expenses", descAr: "إدخال ومراجعة مصاريف التشغيل", descEn: "Record operating expenses", badge: "مصاريف", onClick: () => onSwitchTab("expenses") },
            { labelAr: "دفتر اليومية والأستاذ (GL)", labelEn: "Journal Ledger", descAr: "فحص القيود المزدوجة والتوازن", descEn: "Inspect balanced double-entry GL", badge: "GL", onClick: () => onSwitchTab("ledger") },
            { labelAr: "التقارير المالية", labelEn: "Financial Reports", descAr: "الميزانية، الدخل وميزان المراجعة", descEn: "Balance sheet, P&L & trial balance", badge: "تقارير", onClick: () => onSwitchTab("reports") },
          ];
        } else {
          headingAr = "ملخص الإدارة التنفيذية والإجراءات الرئيسية";
          headingEn = "Executive Workspace Shortcuts";
          cards = [
            { labelAr: "مؤشرات الأداء التنفيذية", labelEn: "Executive KPIs", descAr: "متابعة المبيعات والذمم والسيولة", descEn: "Sales, AR & liquidity snapshot", badge: "تنفيذي", onClick: () => onSwitchTab("reports") },
            { labelAr: "فاتورة مبيعات جديدة", labelEn: "New Invoice", descAr: "تسجيل مبيعات جديدة مباشرة", descEn: "Create a new sales invoice", badge: "مبيعات", onClick: () => onSwitchTab("sales") },
            { labelAr: "استلام بضاعة ومخزون", labelEn: "Receive Stock", descAr: "تحديث الوارد وأرصدة المستودعات", descEn: "Receive goods & check stock", badge: "مخزون", onClick: () => onSwitchTab("inventory") },
            ...(canAccessClientPortal
              ? [
                  {
                    labelAr: "بوابة الطلبات والمحادثات",
                    labelEn: "Client Portal Hub",
                    descAr: "فرز واعتماد طلبات المتجر الإلكتروني والمحادثات",
                    descEn: "Triage live storefront orders & chats",
                    badge: "بوابة",
                    onClick: () => {
                      if (onOpenClientPortal) {
                        onOpenClientPortal();
                      } else {
                        onSwitchTab("customers");
                      }
                    },
                  },
                ]
              : []),
          ];
        }

        return (
          <div className="card-surface rounded-2xl p-4 space-y-2.5" data-testid="role-adaptive-dashboard-cards" data-role={r}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs sm:text-sm font-black">
                {isAr ? headingAr : headingEn}
              </h3>
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono font-bold">
                {r}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              {cards.map((c) => (
                <button
                  key={c.labelEn}
                  type="button"
                  onClick={c.onClick}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/40 hover:border-emerald-500 hover:shadow-sm text-start transition space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-slate-900 dark:text-white truncate">
                      {isAr ? c.labelAr : c.labelEn}
                    </span>
                    <span className="accent-badge px-2 py-0.5 rounded text-[10px] font-bold shrink-0">
                      {c.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {isAr ? c.descAr : c.descEn}
                  </p>
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Top Executive Command Bar */}
      <div className="card-surface rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-extrabold">
              {isAr ? "لوحة التحكم التجارية التنفيذية" : "Commercial Executive Dashboard"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              <BdiNum value={tenantSlug} />
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {isAr
              ? "مؤشرات حية ومباشرة من محركات المخزون والتجهيز والشحن والمبيعات ومراكز التكلفة والخزينة"
              : "Live commercial telemetry wired directly to Stock Buckets, Fulfillment & Dispatch, Sales, Cost Centers & Treasury"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          {lastRefreshedAt && (
            <span
              data-testid="dashboard-last-refreshed"
              className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold"
            >
              {formatRefreshTimestamp(lastRefreshedAt, lang)}
            </span>
          )}
          <button
            type="button"
            data-testid="dashboard-refresh-btn"
            disabled={refreshing}
            onClick={() => void handleManualRefresh()}
            className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>{isAr ? "تحديث" : "Refresh"}</span>
          </button>
          <button
            type="button"
            data-testid="dashboard-export-excel-btn"
            onClick={onExportExcel}
            className="px-3.5 py-2 rounded-xl accent-bg text-xs font-bold shadow-sm inline-flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{isAr ? "تصدير Excel" : "Export Excel"}</span>
          </button>
          <button
            type="button"
            data-testid="dashboard-print-pdf-btn"
            onClick={handlePrintPdf}
            className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isAr ? "طباعة / PDF" : "Print / PDF"}</span>
          </button>
        </div>
      </div>

      {/* Commercial Scope Filter Bar */}
      <div
        data-testid="dashboard-scope-filters"
        className="card-surface rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs no-print"
      >
        <div>
          <label htmlFor={`${formUid}-wh`} className="block text-[11px] font-bold text-slate-500 mb-1">
            {isAr ? "المستودع / الفرع" : "Warehouse / Branch"}
          </label>
          <select name="fld_dashboardtab_1"
            id={`${formUid}-wh`}
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
          >
            <option value="ALL">{isAr ? "كافة المستودعات النشطة" : "All Active Warehouses"}</option>
            {(summary?.scope.warehouses || []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} • {w.nameAr}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`${formUid}-cc`} className="block text-[11px] font-bold text-slate-500 mb-1">
            {isAr ? "مركز التكلفة (Cost Center)" : "Cost Center"}
          </label>
          <select name="fld_dashboardtab_2"
            id={`${formUid}-cc`}
            value={costCenterId}
            onChange={(e) => setCostCenterId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
          >
            <option value="ALL">{isAr ? "كافة مراكز التكلفة" : "All Cost Centers"}</option>
            {(summary?.scope.costCenters || []).map((cc) => (
              <option key={cc.id} value={cc.id}>
                {cc.code} • {isAr ? cc.nameAr : cc.nameEn || cc.nameAr}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`${formUid}-period`} className="block text-[11px] font-bold text-slate-500 mb-1">
            {isAr ? "الفترة الزمنية" : "Active Period"}
          </label>
          <select name="fld_dashboardtab_3"
            id={`${formUid}-period`}
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
          >
            <option value="ALL">{isAr ? "كافة الفترات" : "All Time"}</option>
            <option value="TODAY">{isAr ? "اليوم" : "Today"}</option>
            <option value="7D">{isAr ? "آخر 7 أيام" : "Last 7 Days"}</option>
            <option value="30D">{isAr ? "آخر 30 يوماً" : "Last 30 Days"}</option>
            <option value="THIS_MONTH">{isAr ? "هذا الشهر" : "This Month"}</option>
            <option value="THIS_YEAR">{isAr ? "هذا العام" : "This Year"}</option>
          </select>
        </div>

        <div>
          <label htmlFor={`${formUid}-batch`} className="block text-[11px] font-bold text-slate-500 mb-1">
            {isAr ? "دفعة استيراد الكتالوج" : "Catalog Import Batch"}
          </label>
          <select name="fld_dashboardtab_4"
            id={`${formUid}-batch`}
            value={importBatchId}
            onChange={(e) => setImportBatchId(e.target.value)}
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-bold"
          >
            <option value="ALL">{isAr ? "كافة الأصناف والدفعات" : "All Catalog Items & Batches"}</option>
            {(summary?.scope.importBatches || []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.batchNumber} ({b.committedItems})
              </option>
            ))}
          </select>
        </div>
      </div>

      {loadError && (
        <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-200 text-xs font-bold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Executive 6-KPI Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <button
          type="button"
          onClick={() => onSwitchTab("sales")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-emerald-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "المبيعات والفواتير" : "Sales & Invoices"}</span>
            <ShoppingCart className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-lg font-extrabold mt-1 text-emerald-600">
            <BdiNum value={formatAmt(summary?.salesAndPortal.totalInvoicedBase || 0)} />
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            <BdiNum value={fmtNum(summary?.salesAndPortal.invoiceCount || 0)} />{" "}
            {isAr ? "فاتورة • محصّل:" : "inv • paid:"}{" "}
            <BdiNum value={fmtNum(summary?.salesAndPortal.totalCollectedBase || 0)} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSwitchTab("customers")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-amber-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "ذمم العملاء (AR)" : "Receivables (AR)"}</span>
            <Building2 className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-lg font-extrabold mt-1 text-amber-600">
            <BdiNum value={formatAmt(summary?.salesAndPortal.totalReceivablesBase || 0)} />
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {isAr ? "+90 يوم:" : "90+d:"}{" "}
            <BdiNum value={fmtNum(summary?.salesAndPortal.arAging.days90Plus || 0)} /> •{" "}
            <BdiNum value={fmtNum(summary?.salesAndPortal.receiptCount || 0)} /> {isAr ? "سند" : "rcpts"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSwitchTab("inventory")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-sky-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "المخزون والكتالوج" : "Inventory & Catalog"}</span>
            <Boxes className="w-4 h-4 text-sky-600" />
          </div>
          <div className="text-lg font-extrabold mt-1 text-sky-600">
            <BdiNum value={fmtNum(summary?.catalogAndStock.totalAvailableBase || 0)} />{" "}
            <span className="text-xs font-bold">{isAr ? "متاح" : "avail"}</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            <BdiNum value={fmtNum(summary?.catalogAndStock.totalActiveSkus || 0)} /> {isAr ? "صنف • قيمة:" : "SKUs • val:"}{" "}
            <BdiNum value={fmtNum(summary?.catalogAndStock.totalInventoryValueBase || 0)} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSwitchTab("reports")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-indigo-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "صافي مراكز التكلفة" : "Cost Center Net P&L"}</span>
            <CheckCircle2 className="w-4 h-4 text-indigo-600" />
          </div>
          <div
            className={`text-lg font-extrabold mt-1 ${
              (summary?.accountingAndTreasury.costCenterPnl.netProfitOrLoss || 0) >= 0
                ? "text-emerald-600"
                : "text-rose-600"
            }`}
          >
            <BdiNum value={formatAmt(summary?.accountingAndTreasury.costCenterPnl.netProfitOrLoss || 0)} />
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {isAr ? "بدون الإقفال السنوي • إيراد:" : "Excl. closing • Rev:"}{" "}
            <BdiNum value={fmtNum(summary?.accountingAndTreasury.costCenterPnl.totalRevenue || 0)} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSwitchTab("treasury")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-emerald-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "الخزينة والبنوك" : "Treasury & Banks"}</span>
            <Landmark className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-lg font-extrabold mt-1 text-emerald-700 dark:text-emerald-300">
            <BdiNum value={formatAmt(summary?.accountingAndTreasury.treasuryTotalYer || 0)} />
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            <BdiNum value={fmtNum(summary?.accountingAndTreasury.treasuryAccounts.length || 0)} />{" "}
            {isAr ? "حسابات خزينة/بنك/محفظة" : "active vaults/banks/wallets"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSwitchTab("audit")}
          className="card-surface rounded-2xl p-4 shadow-sm text-start hover:border-emerald-500 transition"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>{isAr ? "سلامة الأستاذ العام" : "GL & Controls Health"}</span>
            <ShieldCheck
              className={`w-4 h-4 ${
                summary?.accountingAndTreasury.hygieneOk ? "text-emerald-600" : "text-amber-600"
              }`}
            />
          </div>
          <div
            className={`text-sm font-extrabold mt-1.5 ${
              summary?.accountingAndTreasury.glBalanced ? "text-emerald-600" : "text-rose-600"
            }`}
          >
            {summary?.accountingAndTreasury.glBalanced
              ? isAr
                ? "✅ القيد المزدوج متوازن"
                : "✅ GL Balanced"
              : isAr
                ? "⚠️ فروق توازن"
                : "⚠️ Imbalance"}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {isAr ? "اعتمادات معلقة:" : "Pending approvals:"}{" "}
            <BdiNum value={summary?.notificationsAndOutbox.pendingApprovalsCount || 0} /> •{" "}
            {isAr ? "حسابات رقابية:" : "Controls:"}{" "}
            <BdiNum value={summary?.accountingAndTreasury.invalidControlAccountsCount === 0 ? "OK" : "!"} />
          </div>
        </button>
      </div>

      {/* Live Commercial Engine Panels (4-Module Grid) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 text-xs">
        {/* Module 1: Catalog & Multi-Unit Stock Buckets */}
        <div className="card-surface rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold flex items-center gap-1.5">
              <Boxes className="w-4 h-4 text-sky-600" />
              <span>{isAr ? "المخزون متعدد الوحدات وFEFO" : "Multi-Unit Stock & FEFO"}</span>
            </h3>
            <button
              type="button"
              onClick={() => {
                if (onOpenInventorySection) {
                  onOpenInventorySection("catalog");
                } else {
                  onSwitchTab("inventory");
                }
              }}
              className="text-[11px] font-bold text-emerald-600 hover:underline"
            >
              {isAr ? "الكتالوج ←" : "Catalog →"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "فعلي / محجوز" : "On-Hand / Reserved"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={fmtNum(summary?.catalogAndStock.totalOnHandBase || 0)} /> /{" "}
                <BdiNum value={fmtNum(summary?.catalogAndStock.totalReservedBase || 0)} />
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "مجهّز للصادر / منشور" : "Staged / Published"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={fmtNum(summary?.catalogAndStock.totalOutboundStagedBase || 0)} /> /{" "}
                <BdiNum value={fmtNum(summary?.catalogAndStock.publishedPortalSkus || 0)} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
            <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200">
              {isAr ? "نقص مخزون:" : "Low:"} <BdiNum value={summary?.catalogAndStock.lowStockCount || 0} />
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-rose-100 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200">
              {isAr ? "منتهي الصلاحية:" : "Expired:"} <BdiNum value={summary?.catalogAndStock.expiredLotsCount || 0} />
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-sky-100 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200">
              {isAr ? "قريب الانتهاء (30ي):" : "Exp ≤30d:"}{" "}
              <BdiNum
                value={
                  (summary?.catalogAndStock.expiring7DaysCount || 0) +
                  (summary?.catalogAndStock.expiring30DaysCount || 0)
                }
              />
            </span>
          </div>
        </div>

        {/* Module 2: Fulfillment / Inbound / Outbound / Dispatch / Returns */}
        <div className="card-surface rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold flex items-center gap-1.5">
              <Truck className="w-4 h-4 text-indigo-600" />
              <span>{isAr ? "التجهيز والشحن والمرتجعات" : "Fulfillment & Dispatch"}</span>
            </h3>
            <Link
              href="/inbound-outbound"
              className="text-[11px] font-bold text-indigo-600 hover:underline"
            >
              {isAr ? "التشغيل ←" : "Ops →"}
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "أوامر شراء / استلام GRN" : "Open POs / GRNs"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={summary?.core2Ops.openPoCount || 0} /> /{" "}
                <BdiNum value={summary?.core2Ops.grnPostedCount || 0} />
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "تجهيز صادر / شحن" : "Pick-Stage / Trips"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum
                  value={
                    (summary?.core2Ops.outboundPendingPick || 0) +
                    (summary?.core2Ops.outboundPackedStaged || 0)
                  }
                />{" "}
                /{" "}
                <BdiNum
                  value={(summary?.core2Ops.tripsPlanned || 0) + (summary?.core2Ops.tripsInTransit || 0)}
                />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
            <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200">
              {isAr ? "رحلات مسلّمة:" : "Delivered:"} <BdiNum value={summary?.core2Ops.tripsDelivered || 0} />
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200">
              {isAr ? "مرتجعات مفتوحة:" : "Open Returns:"} <BdiNum value={summary?.core2Ops.returnsOpenCount || 0} />
            </span>
          </div>
        </div>

        {/* Module 3: Sales & Client Portal Triage */}
        <div className="card-surface rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-emerald-600" />
              <span>{isAr ? "بوابة الطلبات والمحادثات" : "Client Portal Hub"}</span>
            </h3>
            {canAccessClientPortal && (
              <button
                type="button"
                data-testid="dashboard-goto-portal-hub"
                onClick={() => {
                  if (onOpenClientPortal) {
                    onOpenClientPortal();
                  } else {
                    onSwitchTab("customers");
                  }
                }}
                className="text-[11px] font-bold text-emerald-600 hover:underline"
              >
                {isAr ? "البوابة ←" : "Portal →"}
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "عملاء نشطون / معلقون" : "Active / Pending Clients"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={summary?.salesAndPortal.portalClientsActive || 0} /> /{" "}
                <BdiNum value={summary?.salesAndPortal.portalClientsPending || 0} />
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "بانتظار الفرز / قيد التنفيذ" : "Triage / In Fulfillment"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={summary?.salesAndPortal.triagePendingCount || 0} /> /{" "}
                <BdiNum value={summary?.salesAndPortal.ordersInFulfillmentCount || 0} />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px] font-bold">
            <span className="px-2 py-0.5 rounded-lg bg-indigo-100 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 inline-flex items-center gap-1">
              <MessageSquare className="w-3 h-3" />
              {isAr ? "رسائل غير مقروءة:" : "Unread threads:"}{" "}
              <BdiNum value={summary?.salesAndPortal.unreadClientThreadsCount || 0} />
            </span>
            <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200">
              {isAr ? "طلبات مكتملة:" : "Completed:"} <BdiNum value={summary?.salesAndPortal.ordersDeliveredCount || 0} />
            </span>
          </div>
        </div>

        {/* Module 4: Notifications & WhatsApp Outbox */}
        <div className="card-surface rounded-2xl p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-amber-600" />
              <span>{isAr ? "الإشعارات والواتساب" : "Notifications & Outbox"}</span>
            </h3>
            {onOpenNotifications ? (
              <button
                type="button"
                data-testid="dashboard-open-notifications-btn"
                onClick={onOpenNotifications}
                className="text-[11px] font-bold text-amber-700 dark:text-amber-300 hover:underline inline-flex items-center gap-1"
              >
                <span>{isAr ? "المركز" : "Drawer"}</span>
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-[10px]">
                  <BdiNum value={summary?.notificationsAndOutbox.unreadNotificationsCount || 0} />
                </span>
              </button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "واتساب (اعتماد / مُرسل)" : "WA (Pending / Sent)"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={summary?.notificationsAndOutbox.whatsapp.pendingApproval || 0} /> /{" "}
                <BdiNum value={summary?.notificationsAndOutbox.whatsapp.sent || 0} />
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-2.5">
              <div className="text-[10px] text-slate-500">{isAr ? "إعادة محاولة / متعثر" : "Failed / Dead-Letter"}</div>
              <div className="font-extrabold mt-0.5">
                <BdiNum value={summary?.notificationsAndOutbox.whatsapp.failed || 0} /> /{" "}
                <BdiNum value={summary?.notificationsAndOutbox.whatsapp.deadLetter || 0} />
              </div>
            </div>
          </div>
          <div className="space-y-1 max-h-14 overflow-y-auto">
            {(summary?.notificationsAndOutbox.recentNotifications || []).slice(0, 2).map((n) => (
              <div key={n.id} className="truncate text-[11px] text-slate-600 dark:text-slate-300">
                • {isAr ? n.titleAr : n.titleEn}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 8 Quick-Action Commercial Module Shortcuts */}
      <div className="card-surface rounded-2xl p-4">
        <h3 className="text-sm font-bold mb-3">
          {isAr ? "الوصول السريع للأقسام والتقارير التجارية (8 وحدات)" : "Commercial Quick-Access Hub (8 Modules)"}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          {quickActions.map((item) => (
            <button
              key={item.num}
              type="button"
              onClick={item.onClick}
              className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-emerald-500 text-start flex items-center justify-between gap-2 transition"
            >
              <span>
                <strong>{item.num}.</strong> {isAr ? item.labelAr : item.labelEn}
              </span>
              <span className="accent-badge px-2 py-0.5 rounded font-bold shrink-0">
                {isAr ? item.badgeAr : item.badgeEn}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Charts Row */}
      <div id="chartsSection" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card-surface rounded-2xl p-4">
          <h3 className="text-sm font-bold mb-2">
            {primaryBarData.mode === "cc"
              ? isAr
                ? "أداء مراكز التكلفة (الإيرادات مقابل المصروفات وصافي النتيجة)"
                : "Cost Center Performance (Revenue vs Expenses & Net P&L)"
              : isAr
                ? "توزيع أرصدة المستودعات (المتاح والمحجوز والمجهّز)"
                : "Warehouse Stock Buckets (Available, Reserved & Staged)"}
          </h3>
          <div className="relative h-72">
            <Bar
              data={primaryBarData.data}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom" } },
              }}
            />
          </div>
        </div>
        <div className="card-surface rounded-2xl p-4">
          <h3 className="text-sm font-bold mb-2">
            {isAr ? "توزيع السيولة والذمم وقيمة المخزون" : "Liquidity, Receivables & Inventory Mix"}
          </h3>
          <div className="relative h-72">
            <Doughnut
              data={liquidityDoughnutData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom" } },
              }}
            />
          </div>
        </div>
      </div>

      {/* Live Warehouses & Cost Centers Summary Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card-surface rounded-2xl p-4 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold">
              {isAr ? "أرصدة المستودعات التجارية (Stock Buckets)" : "Commercial Warehouse Stock Buckets"}
            </h3>
            <input name="fld_dashboardtab_5"
              id={`${formUid}-search`}
              aria-label={isAr ? "ابحث باسم المستودع أو مركز التكلفة..." : "Search warehouse or cost center..."}
              value={searchVal}
              onChange={(e) => setSearchVal(e.target.value)}
              type="text"
              placeholder={isAr ? "بحث بالمستودع أو مركز التكلفة..." : "Search warehouse or cost center..."}
              className="rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs"
            />
          </div>
          <table className="w-full text-xs text-start border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
                <th className="p-2">{isAr ? "المستودع" : "Warehouse"}</th>
                <th className="p-2">{isAr ? "أصناف" : "SKUs"}</th>
                <th className="p-2">{isAr ? "الفعلي" : "On-Hand"}</th>
                <th className="p-2">{isAr ? "المتاح" : "Avail"}</th>
                <th className="p-2">{isAr ? "المحجوز" : "Resv"}</th>
                <th className="p-2">{isAr ? "القيمة" : "Value"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {filteredWarehouses.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-slate-400">
                    {isAr ? "لا توجد مستودعات مطابقة" : "No matching warehouses"}
                  </td>
                </tr>
              ) : (
                filteredWarehouses.map((w) => (
                  <tr key={w.warehouseId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="p-2 font-bold">
                      {w.nameAr}{" "}
                      <span className="text-[10px] font-mono text-slate-400">
                        (<BdiNum value={w.code} />)
                      </span>
                    </td>
                    <td className="p-2"><BdiNum value={fmtNum(w.skuCount)} /></td>
                    <td className="p-2 font-semibold"><BdiNum value={fmtNum(w.onHandBase)} /></td>
                    <td className="p-2 text-emerald-600 font-bold"><BdiNum value={fmtNum(w.availableBase)} /></td>
                    <td className="p-2 text-amber-600"><BdiNum value={fmtNum(w.reservedBase)} /></td>
                    <td className="p-2 font-bold"><BdiNum value={formatAmt(w.stockValueBase)} /></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="card-surface rounded-2xl p-4 overflow-x-auto">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold">
              {isAr ? "ملخص ربحية مراكز التكلفة (بدون الإقفال السنوي)" : "Cost Center P&L (Excl. Year-End Closing)"}
            </h3>
            <button
              type="button"
              onClick={() => onSwitchTab("reports")}
              className="text-xs font-bold text-emerald-600 hover:underline"
            >
              {isAr ? "التقرير التفصيلي ←" : "Full Report →"}
            </button>
          </div>
          <table className="w-full text-xs text-start border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/60">
                <th className="p-2">{isAr ? "مركز التكلفة" : "Cost Center"}</th>
                <th className="p-2">{isAr ? "الإيرادات" : "Revenue"}</th>
                <th className="p-2">{isAr ? "المصروفات" : "Expenses"}</th>
                <th className="p-2">{isAr ? "صافي الربح" : "Net P&L"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
              {filteredCcRows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-slate-400">
                    {isAr ? "لا توجد حركات إيراد أو مصروف مرحّلة بعد" : "No posted P&L activity yet"}
                  </td>
                </tr>
              ) : (
                filteredCcRows.slice(0, 10).map((r) => (
                  <tr key={r.costCenterId || "__none__"} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="p-2 font-bold">
                      {isAr ? r.nameAr : r.nameEn || r.nameAr}{" "}
                      <span className="text-[10px] font-mono text-slate-400">
                        (<BdiNum value={r.code} />)
                      </span>
                    </td>
                    <td className="p-2 text-emerald-600 font-semibold"><BdiNum value={formatAmt(r.totalRevenue)} /></td>
                    <td className="p-2 text-amber-600"><BdiNum value={formatAmt(r.totalExpenses)} /></td>
                    <td
                      className={`p-2 font-extrabold ${
                        r.netProfitOrLoss >= 0 ? "text-emerald-600" : "text-rose-600"
                      }`}
                    >
                      <BdiNum value={formatAmt(r.netProfitOrLoss)} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
