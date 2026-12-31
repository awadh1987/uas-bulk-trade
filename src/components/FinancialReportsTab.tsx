"use client";

import { useId, useEffect, useMemo, useState } from "react";
import {
  ArcElement,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  Tooltip,
} from "chart.js";
import { Bar } from "react-chartjs-2";
import { BarChart3, CheckCircle2, FileSpreadsheet, Printer, RefreshCw, Scale, AlertTriangle, X, Eye } from "lucide-react";
import { exportFinancialStatementsToExcel } from "@/lib/excelExport";
import { fmtNum } from "@/lib/formulas";
import { OverheadAllocationPanel } from "@/components/accounting/OverheadAllocationPanel";
import { UasDateInput } from "@/components/UasDateInput";
import { formatIsoToDmy, formatRefreshTimestamp } from "@/lib/uiFormatters";
import {
  printUasDocument,
  resolveLetterheadFromProfile,
  type UasPrintDocumentSpec,
} from "@/lib/print/uasDocumentPrinter";
import type { UasEnterpriseProfile, UasProject } from "@/types/uas";
import { GlBudgetsSubPanel } from "@/components/GlBudgetsSubPanel";

function createReportIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend);

interface TrialBalanceRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  level: number;
  type: string;
  totalDebit: number;
  totalCredit: number;
  netDebit: number;
  netCredit: number;
}

interface ProjectBreakdownRow {
  projectId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  budgetTotal: number;
  revenue: number;
  cogs: number;
  operatingExpenses: number;
  actualCost: number;
  netProfit: number;
  variance: number;
  utilizationPct: number;
  isOverBudget: boolean;
}

interface SubProjectBreakdownRow {
  subProjectId: string;
  projectId: string;
  projectCode?: string;
  projectNameAr?: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  budgetTotal: number;
  budget: number;
  revenue: number;
  cogs: number;
  operatingExpenses: number;
  actualCost: number;
  netProfit: number;
  variance: number;
  utilizationPct: number;
  isOverBudget: boolean;
  status?: string;
}

interface TrialBalancePayload {
  rows: TrialBalanceRow[];
  totalDebits: number;
  totalCredits: number;
  difference: number;
  isBalanced: boolean;
}

interface IncomeStatementPayload {
  revenueLines: Array<{ code: string; nameAr: string; balance: number }>;
  cogsLines: Array<{ code: string; nameAr: string; balance: number }>;
  operatingExpenseLines: Array<{ code: string; nameAr: string; balance: number }>;
  adminExpenseLines: Array<{ code: string; nameAr: string; balance: number }>;
  otherExpenseLines?: Array<{ code: string; nameAr: string; balance: number }>;
  totalRevenue: number;
  totalCogs: number;
  grossProfit: number;
  totalOperatingExpenses: number;
  totalAdminExpenses: number;
  totalOtherExpenses?: number;
  totalExpenses: number;
  netProfit: number;
  projectBreakdown: ProjectBreakdownRow[];
  subProjectBreakdown?: SubProjectBreakdownRow[];
  comparative?: Omit<IncomeStatementPayload, "comparative"> | null;
}

interface BalanceSheetPayload {
  assetLines: Array<{ code: string; nameAr: string; balance: number }>;
  liabilityLines: Array<{ code: string; nameAr: string; balance: number }>;
  equityLines: Array<{ code: string; nameAr: string; balance: number }>;
  currentYearNetProfit: number;
  totalAssets: number;
  totalLiabilities: number;
  contributedEquity: number;
  totalEquity: number;
  liabilitiesPlusEquity: number;
  isBalanced: boolean;
  comparative?: Omit<BalanceSheetPayload, "comparative"> | null;
}

interface CashFlowPayload {
  indirectMethod: {
    netProfit: number;
    adjustments: {
      changeInReceivables: number;
      changeInInventory: number;
      changeInPayables: number;
      depreciationAndAmortization?: number;
      disposalGainLossAdjustment?: number;
    };
    operatingCashFlow: number;
    investingCashFlow: number;
    financingCashFlow: number;
    netChangeInCash: number;
  };
  directMethod: {
    cashReceiptsFromCustomers: number;
    cashPaidToSuppliersAndExpenses: number;
    cashPaidToEmployees: number;
    operatingCashFlow: number;
    investingCashFlow: number;
    financingCashFlow: number;
  };
  reconciliation: { openingCashBalance: number; closingCashBalance: number; actualCashChange: number };
  comparative?: Omit<CashFlowPayload, "comparative"> | null;
}

interface ChangesInEquityPayload {
  openingEquity: number;
  capitalAndReserveMovements: number;
  netProfitForPeriod: number;
  closingEquity: number;
  equityBreakdown: Array<{ code: string; nameAr: string; balance: number }>;
}

interface AgingPayload {
  type: "AR" | "AP";
  asOfDate: string;
  rows: Array<{
    partyId: string;
    partyCode: string;
    partyName: string;
    current: number;
    days1_30: number;
    days31_60: number;
    days61_90: number;
    days90Plus: number;
    totalOpen: number;
    documentsCount: number;
  }>;
  totals: { current: number; days1_30: number; days31_60: number; days61_90: number; days90Plus: number; totalOpen: number };
}

interface StatementPayload {
  entityType: "CUSTOMER" | "VENDOR" | "ACCOUNT";
  code: string;
  titleAr: string;
  openingBalance: number;
  closingBalance: number;
  rows: Array<{
    lineId: string;
    entryNumber: string;
    date: string;
    reference?: string | null;
    sourceType?: string | null;
    memo?: string | null;
    debitBase: number;
    creditBase: number;
    runningBalance: number;
  }>;
}

interface TaxSummaryPayload {
  taxableSalesBase: number;
  taxablePurchasesBase: number;
  outputVat: number;
  inputVat: number;
  netVatPayable: number;
  whtPayable: number;
  whtReceivable?: number;
  totalOutputInvoices?: number;
  totalInputBills?: number;
  totalInputExpenses?: number;
  comparative?: Omit<TaxSummaryPayload, "comparative"> | null;
}

interface FinancialRatiosPayload {
  liquidity: { currentAssets: number; currentLiabilities: number; currentRatio: number; quickRatio: number };
  profitability: { grossMarginPct: number; netMarginPct: number; returnOnAssetsPct: number };
  leverage: { debtToEquity: number };
  efficiency: { arDaysDso: number; apDaysDpo: number };
  comparative?: Omit<FinancialRatiosPayload, "comparative"> | null;
}

interface DrilldownLine {
  lineId: string;
  journalEntryId?: string;
  entryNumber: string;
  date: string;
  reference?: string | null;
  narrationAr: string;
  memo?: string | null;
  sourceType?: string | null;
  accountCode: string;
  accountNameAr: string;
  costCenterCode?: string | null;
  debitBase: number;
  creditBase: number;
}

interface DisclosureNotePayload {
  number: number;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  metrics: Record<string, number | string | boolean>;
}

interface FixedAssetPayload {
  id: string;
  assetCode: string;
  nameAr: string;
  category: string;
  acquisitionDate: string;
  acquisitionCost: number | string;
  accumulatedDepreciation: number | string;
  netBookValue: number | string;
  usefulLifeMonths: number;
  status: string;
}

interface FixedAssetListResponse {
  assets: FixedAssetPayload[];
  totals: {
    totalCost: number;
    totalAccumulated: number;
    totalNetBookValue: number;
    activeCount: number;
  };
}

interface ReconciliationSidePayload {
  subLedgerBalance: number;
  glBalance: number;
  variance: number;
  isTied: boolean;
  details: Record<string, number>;
}

interface ReconciliationPayload {
  asOfDate: string;
  ar: ReconciliationSidePayload;
  ap: ReconciliationSidePayload;
  inventory: ReconciliationSidePayload & { grnClearingGlBalance: number };
  treasury: ReconciliationSidePayload;
  isAllReconciled: boolean;
}

interface VoucherDetailPayload {
  entryNumber: string;
  date: string;
  narrationAr: string;
  totalDebit: number;
  totalCredit: number;
  sourceDocument: Record<string, unknown> | null;
  lines: DrilldownLine[];
}

interface CostCenterReportRow {
  costCenterId: string | null;
  parentId?: string | null;
  level?: number;
  childCount?: number;
  code: string;
  nameAr: string;
  nameEn: string;
  directRevenue?: number;
  directExpense?: number;
  revenue: number;
  expense: number;
  net: number;
}

interface CostCenterReportPayload {
  rows: CostCenterReportRow[];
  totals: { revenue: number; expense: number; net: number };
}

export type FinancialReportTabId =
  | "tb"
  | "pl"
  | "bs"
  | "cf"
  | "equity"
  | "aging"
  | "statements"
  | "tax"
  | "ratios"
  | "budget"
  | "cc"
  | "disclosures"
  | "assets"
  | "reconciliation";

export interface BuildFinancialReportPrintSpecInput {
  reportTab: FinancialReportTabId;
  enterpriseProfile?: UasEnterpriseProfile | null;
  ccLabel?: string;
  currencyCode?: string;
  fxDivisor?: number;
  fromDate?: string;
  toDate?: string;
  tb?: TrialBalancePayload | null;
  pl?: IncomeStatementPayload | null;
  bs?: BalanceSheetPayload | null;
  cf?: CashFlowPayload | null;
  equityStmt?: ChangesInEquityPayload | null;
  agingType?: "AR" | "AP";
  agingReport?: AgingPayload | null;
  statement?: StatementPayload | null;
  taxSummary?: TaxSummaryPayload | null;
  ratios?: FinancialRatiosPayload | null;
  ccReport?: CostCenterReportPayload | null;
  disclosures?: DisclosureNotePayload[];
  fixedAssetsData?: FixedAssetListResponse | null;
  reconciliationData?: ReconciliationPayload | null;
}

export function buildFinancialReportPrintSpec(
  input: BuildFinancialReportPrintSpecInput
): UasPrintDocumentSpec | null {
  const { reportTab, enterpriseProfile, ccLabel } = input;
  const cur = (input.currencyCode || "YER").toUpperCase();
  const div = input.fxDivisor && input.fxDivisor > 0 ? input.fxDivisor : 1;
  const fmtAmt = (val: number) => fmtNum(Math.round(((Number(val) || 0) / div) * 100) / 100);
  const letterhead = resolveLetterheadFromProfile(enterpriseProfile);
  const todayStr = new Date().toISOString().slice(0, 10);
  const periodMeta =
    input.fromDate || input.toDate
      ? [{ labelAr: "الفترة", labelEn: "Period", value: `${input.fromDate || "البداية"} ← ${input.toDate || "الآن"}` }]
      : [];

  if (reportTab === "cc" && input.ccReport) {
    const ccReport = input.ccReport;
    return {
      titleAr: "تقرير أرباح وخسائر مراكز التكلفة",
      titleEn: "Cost Center Profit & Loss Report",
      documentNumber: `RPT-CC-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "إجمالي الإيرادات", labelEn: "Revenue", value: `${fmtAmt(ccReport.totals.revenue)} ${cur}`, tone: "emerald" },
        { labelAr: "إجمالي المصروفات", labelEn: "Expenses", value: `${fmtAmt(ccReport.totals.expense)} ${cur}`, tone: "rose" },
        { labelAr: "صافي النتيجة", labelEn: "Net Profit", value: `${fmtAmt(ccReport.totals.net)} ${cur}`, tone: ccReport.totals.net >= 0 ? "indigo" : "rose" },
      ],
      tables: [
        {
          headingAr: "تفصيل مراكز التكلفة",
          headingEn: "Cost Center Breakdown",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "مركز التكلفة", labelEn: "Cost Center" },
            { key: "revenue", labelAr: "الإيرادات", labelEn: "Revenue", numeric: true },
            { key: "expense", labelAr: "المصروفات", labelEn: "Expenses", numeric: true },
            { key: "net", labelAr: "الصافي", labelEn: "Net", numeric: true },
          ],
          rows: ccReport.rows.map((r) => ({
            code: r.code,
            nameAr: `${"— ".repeat(r.level ?? 0)}${r.nameAr}`,
            revenue: fmtAmt(r.revenue),
            expense: fmtAmt(r.expense),
            net: fmtAmt(r.net),
          })),
          totalsRow: {
            code: "الإجمالي",
            revenue: fmtAmt(ccReport.totals.revenue),
            expense: fmtAmt(ccReport.totals.expense),
            net: fmtAmt(ccReport.totals.net),
          },
        },
      ],
    };
  }

  if (reportTab === "pl" && input.pl) {
    const pl = input.pl;
    return {
      titleAr: "قائمة الدخل (الأرباح والخسائر)",
      titleEn: "Income Statement (Profit & Loss)",
      documentNumber: `RPT-PL-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "إجمالي الإيرادات", labelEn: "Total Revenue", value: `${fmtAmt(pl.totalRevenue)} ${cur}`, tone: "emerald" },
        { labelAr: "إجمالي المصروفات", labelEn: "Total Expenses", value: `${fmtAmt(pl.totalExpenses)} ${cur}`, tone: "rose" },
        { labelAr: "صافي الربح / الخسارة", labelEn: "Net Income", value: `${fmtAmt(pl.netProfit)} ${cur}`, tone: pl.netProfit >= 0 ? "indigo" : "rose" },
      ],
      tables: [
        {
          headingAr: "الإيرادات",
          headingEn: "Revenues",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "الحساب", labelEn: "Account" },
            { key: "balance", labelAr: "الرصيد", labelEn: "Amount", numeric: true },
          ],
          rows: pl.revenueLines.map((l) => ({ code: l.code, nameAr: l.nameAr, balance: fmtAmt(l.balance) })),
          totalsRow: { code: "إجمالي الإيرادات", balance: fmtAmt(pl.totalRevenue) },
        },
        {
          headingAr: "التكاليف والمصروفات",
          headingEn: "COGS & Expenses",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "الحساب", labelEn: "Account" },
            { key: "balance", labelAr: "الرصيد", labelEn: "Amount", numeric: true },
          ],
          rows: [...pl.cogsLines, ...pl.operatingExpenseLines, ...(pl.otherExpenseLines ?? pl.adminExpenseLines)].map((l) => ({
            code: l.code,
            nameAr: l.nameAr,
            balance: fmtAmt(l.balance),
          })),
          totalsRow: { code: "إجمالي المصروفات", balance: fmtAmt(pl.totalExpenses) },
        },
      ],
    };
  }

  if (reportTab === "bs" && input.bs) {
    const bs = input.bs;
    return {
      titleAr: "الميزانية العمومية (قائمة المركز المالي)",
      titleEn: "Balance Sheet",
      documentNumber: `RPT-BS-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "إجمالي الأصول", labelEn: "Total Assets", value: `${fmtAmt(bs.totalAssets)} ${cur}`, tone: "emerald" },
        { labelAr: "إجمالي الالتزامات", labelEn: "Total Liabilities", value: `${fmtAmt(bs.totalLiabilities)} ${cur}`, tone: "amber" },
        { labelAr: "حقوق الملكية", labelEn: "Total Equity", value: `${fmtAmt(bs.totalEquity)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "الأصول",
          headingEn: "Assets",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "الحساب", labelEn: "Account" },
            { key: "balance", labelAr: "الرصيد", labelEn: "Balance", numeric: true },
          ],
          rows: bs.assetLines.map((l) => ({ code: l.code, nameAr: l.nameAr, balance: fmtAmt(l.balance) })),
          totalsRow: { code: "إجمالي الأصول", balance: fmtAmt(bs.totalAssets) },
        },
        {
          headingAr: "الالتزامات وحقوق الملكية",
          headingEn: "Liabilities & Equity",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "الحساب", labelEn: "Account" },
            { key: "balance", labelAr: "الرصيد", labelEn: "Balance", numeric: true },
          ],
          rows: [
            ...bs.liabilityLines.map((l) => ({ code: l.code, nameAr: l.nameAr, balance: fmtAmt(l.balance) })),
            ...bs.equityLines.map((l) => ({ code: l.code, nameAr: l.nameAr, balance: fmtAmt(l.balance) })),
            {
              code: "313101",
              nameAr: "صافي نتيجة العام المالي الجاري",
              balance: fmtAmt(bs.currentYearNetProfit),
            },
          ],
          totalsRow: { code: "إجمالي الالتزامات وحقوق الملكية", balance: fmtAmt(bs.liabilitiesPlusEquity) },
        },
      ],
    };
  }

  if (reportTab === "cf" && input.cf) {
    const cf = input.cf;
    return {
      titleAr: "قائمة التدفقات النقدية (IAS 7)",
      titleEn: "Cash Flow Statement",
      documentNumber: `RPT-CF-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "التدفق التشغيلي", labelEn: "Operating CF", value: `${fmtAmt(cf.indirectMethod.operatingCashFlow)} ${cur}`, tone: "emerald" },
        { labelAr: "الاستثماري / التمويلي", labelEn: "Investing / Financing", value: `${fmtAmt(cf.indirectMethod.investingCashFlow + cf.indirectMethod.financingCashFlow)} ${cur}`, tone: "amber" },
        { labelAr: "صافي التغير النقدي", labelEn: "Net Cash Change", value: `${fmtAmt(cf.indirectMethod.netChangeInCash)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "الطريقة غير المباشرة ومطابقة النقد",
          headingEn: "Indirect Method & Cash Reconciliation",
          columns: [
            { key: "item", labelAr: "البند", labelEn: "Line Item" },
            { key: "amount", labelAr: "المبلغ", labelEn: "Amount", numeric: true },
          ],
          rows: [
            { item: "صافي الربح", amount: fmtAmt(cf.indirectMethod.netProfit) },
            { item: "الاستهلاك والإهلاك", amount: fmtAmt(cf.indirectMethod.adjustments.depreciationAndAmortization ?? 0) },
            { item: "التغير في الذمم المدينة", amount: fmtAmt(cf.indirectMethod.adjustments.changeInReceivables) },
            { item: "التغير في المخزون", amount: fmtAmt(cf.indirectMethod.adjustments.changeInInventory) },
            { item: "التغير في الدائنين", amount: fmtAmt(cf.indirectMethod.adjustments.changeInPayables) },
            { item: "التدفق النقدي التشغيلي", amount: fmtAmt(cf.indirectMethod.operatingCashFlow) },
            { item: "التدفق النقدي الاستثماري", amount: fmtAmt(cf.indirectMethod.investingCashFlow) },
            { item: "التدفق النقدي التمويلي", amount: fmtAmt(cf.indirectMethod.financingCashFlow) },
            { item: "الرصيد النقدي الافتتاحي", amount: fmtAmt(cf.reconciliation.openingCashBalance) },
            { item: "الرصيد النقدي الختامي", amount: fmtAmt(cf.reconciliation.closingCashBalance) },
          ],
        },
        {
          headingAr: "الطريقة المباشرة",
          headingEn: "Direct Method",
          columns: [
            { key: "item", labelAr: "البند", labelEn: "Line Item" },
            { key: "amount", labelAr: "المبلغ", labelEn: "Amount", numeric: true },
          ],
          rows: [
            { item: "متحصلات نقدية من العملاء", amount: fmtAmt(cf.directMethod.cashReceiptsFromCustomers) },
            { item: "مدفوعات للموردين والمصروفات", amount: fmtAmt(cf.directMethod.cashPaidToSuppliersAndExpenses) },
            { item: "مدفوعات لأجور العمالة", amount: fmtAmt(cf.directMethod.cashPaidToEmployees) },
            { item: "صافي النقد التشغيلي المباشر", amount: fmtAmt(cf.directMethod.operatingCashFlow) },
          ],
        },
      ],
    };
  }

  if (reportTab === "equity" && input.equityStmt) {
    const eq = input.equityStmt;
    return {
      titleAr: "قائمة التغيرات في حقوق الملكية",
      titleEn: "Statement of Changes in Equity",
      documentNumber: `RPT-EQ-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "حقوق الملكية الافتتاحية", labelEn: "Opening Equity", value: `${fmtAmt(eq.openingEquity)} ${cur}`, tone: "neutral" },
        { labelAr: "صافي ربح الفترة", labelEn: "Net Income", value: `${fmtAmt(eq.netProfitForPeriod)} ${cur}`, tone: "emerald" },
        { labelAr: "حقوق الملكية الختامية", labelEn: "Closing Equity", value: `${fmtAmt(eq.closingEquity)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "ملخص التغير في حقوق الملكية",
          headingEn: "Equity Movement Summary",
          columns: [
            { key: "item", labelAr: "البيان", labelEn: "Item" },
            { key: "amount", labelAr: "المبلغ", labelEn: "Amount", numeric: true },
          ],
          rows: [
            { item: "رصيد حقوق الملكية في بداية الفترة", amount: fmtAmt(eq.openingEquity) },
            { item: "حركات رأس المال والاحتياطيات", amount: fmtAmt(eq.capitalAndReserveMovements) },
            { item: "صافي ربح (خسارة) الفترة", amount: fmtAmt(eq.netProfitForPeriod) },
            ...eq.equityBreakdown.map((b) => ({ item: `${b.code} • ${b.nameAr}`, amount: fmtAmt(b.balance) })),
          ],
          totalsRow: { item: "إجمالي حقوق الملكية في نهاية الفترة", amount: fmtAmt(eq.closingEquity) },
        },
      ],
    };
  }

  if (reportTab === "aging" && input.agingReport) {
    const ag = input.agingReport;
    const isAr = (input.agingType || ag.type) === "AR";
    return {
      titleAr: isAr ? "تقرير أعمار ذمم العملاء (AR Aging)" : "تقرير أعمار ذمم الموردين (AP Aging)",
      titleEn: isAr ? "Accounts Receivable Aging" : "Accounts Payable Aging",
      documentNumber: `RPT-AGE-${ag.type}-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      metadata: [{ labelAr: "حتى تاريخ", labelEn: "As Of", value: ag.asOfDate.slice(0, 10) }],
      summaryCards: [
        { labelAr: "جاري", labelEn: "Current", value: `${fmtAmt(ag.totals.current)} ${cur}`, tone: "emerald" },
        { labelAr: "+90 يوم", labelEn: "90+ Days", value: `${fmtAmt(ag.totals.days90Plus)} ${cur}`, tone: "rose" },
        { labelAr: "الإجمالي المفتوح", labelEn: "Total Open", value: `${fmtAmt(ag.totals.totalOpen)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "تفصيل أعمار الذمم",
          headingEn: "Aging Buckets",
          columns: [
            { key: "party", labelAr: "الطرف", labelEn: "Party" },
            { key: "current", labelAr: "جاري", labelEn: "Current", numeric: true },
            { key: "d30", labelAr: "1-30 يوم", labelEn: "1-30d", numeric: true },
            { key: "d60", labelAr: "31-60 يوم", labelEn: "31-60d", numeric: true },
            { key: "d90", labelAr: "61-90 يوم", labelEn: "61-90d", numeric: true },
            { key: "d90p", labelAr: "+90 يوم", labelEn: "90+d", numeric: true },
            { key: "total", labelAr: "الإجمالي", labelEn: "Total", numeric: true },
          ],
          rows: ag.rows.map((r) => ({
            party: `${r.partyCode} • ${r.partyName}`,
            current: fmtAmt(r.current),
            d30: fmtAmt(r.days1_30),
            d60: fmtAmt(r.days31_60),
            d90: fmtAmt(r.days61_90),
            d90p: fmtAmt(r.days90Plus),
            total: fmtAmt(r.totalOpen),
          })),
          totalsRow: {
            party: "الإجمالي",
            current: fmtAmt(ag.totals.current),
            d30: fmtAmt(ag.totals.days1_30),
            d60: fmtAmt(ag.totals.days31_60),
            d90: fmtAmt(ag.totals.days61_90),
            d90p: fmtAmt(ag.totals.days90Plus),
            total: fmtAmt(ag.totals.totalOpen),
          },
        },
      ],
    };
  }

  if (reportTab === "statements" && input.statement) {
    const st = input.statement;
    return {
      titleAr: `كشف حساب: ${st.titleAr}`,
      titleEn: `Account Statement (${st.code})`,
      documentNumber: `RPT-STMT-${st.code}-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "الرصيد الافتتاحي", labelEn: "Opening", value: `${fmtAmt(st.openingBalance)} ${cur}`, tone: "neutral" },
        { labelAr: "الرصيد الختامي", labelEn: "Closing", value: `${fmtAmt(st.closingBalance)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "كشف الحركات",
          headingEn: "Statement Lines",
          columns: [
            { key: "date", labelAr: "التاريخ", labelEn: "Date" },
            { key: "entry", labelAr: "القيد", labelEn: "JV" },
            { key: "memo", labelAr: "البيان", labelEn: "Memo" },
            { key: "debit", labelAr: "مدين", labelEn: "Debit", numeric: true },
            { key: "credit", labelAr: "دائن", labelEn: "Credit", numeric: true },
            { key: "running", labelAr: "الرصيد التراكمي", labelEn: "Balance", numeric: true },
          ],
          rows: st.rows.map((r) => ({
            date: r.date.slice(0, 10),
            entry: r.entryNumber,
            memo: r.memo || "",
            debit: fmtAmt(r.debitBase),
            credit: fmtAmt(r.creditBase),
            running: fmtAmt(r.runningBalance),
          })),
        },
      ],
    };
  }

  if (reportTab === "tax" && input.taxSummary) {
    const tx = input.taxSummary;
    return {
      titleAr: "إقرار وملخص الضرائب (VAT & WHT)",
      titleEn: "Tax Summary (VAT & Withholding)",
      documentNumber: `RPT-TAX-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "ضريبة المخرجات", labelEn: "Output VAT", value: `${fmtAmt(tx.outputVat)} ${cur}`, tone: "rose" },
        { labelAr: "ضريبة المدخلات", labelEn: "Input VAT", value: `${fmtAmt(tx.inputVat)} ${cur}`, tone: "emerald" },
        { labelAr: "صافي الضريبة المستحقة", labelEn: "Net VAT", value: `${fmtAmt(tx.netVatPayable)} ${cur}`, tone: "indigo" },
      ],
      tables: [
        {
          headingAr: "تفصيل الضرائب المستحقة والاستقطاع",
          headingEn: "VAT & WHT Breakdown",
          columns: [
            { key: "item", labelAr: "البند الضريبي", labelEn: "Tax Item" },
            { key: "amount", labelAr: "المبلغ", labelEn: "Amount", numeric: true },
          ],
          rows: [
            { item: "وعاء المبيعات الخاضع للضريبة", amount: fmtAmt(tx.taxableSalesBase) },
            { item: "ضريبة المخرجات (Output VAT 214101)", amount: fmtAmt(tx.outputVat) },
            { item: "وعاء المشتريات والمصاريف الخاضع", amount: fmtAmt(tx.taxablePurchasesBase) },
            { item: "ضريبة المدخلات القابلة للخصم (Input VAT 114301)", amount: fmtAmt(tx.inputVat) },
            { item: "صافي ضريبة القيمة المضافة واجبة السداد", amount: fmtAmt(tx.netVatPayable) },
            { item: "ضريبة استقطاع من المنبع للموردين (WHT Payable 214201)", amount: fmtAmt(tx.whtPayable) },
            { item: "ضريبة استقطاع مستقطعة لدى العملاء (WHT Receivable 114401)", amount: fmtAmt(tx.whtReceivable ?? 0) },
          ],
        },
      ],
    };
  }

  if (reportTab === "ratios" && input.ratios) {
    const rt = input.ratios;
    return {
      titleAr: "تقرير المؤشرات والنسب المالية",
      titleEn: "Financial Ratios & KPI Analysis",
      documentNumber: `RPT-RAT-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      tables: [
        {
          headingAr: "النسب المالية الرئيسية",
          headingEn: "Key Ratios",
          columns: [
            { key: "ratio", labelAr: "المؤشر", labelEn: "Ratio" },
            { key: "val", labelAr: "القيمة الحالية", labelEn: "Current", numeric: true },
            ...(rt.comparative ? [{ key: "cmp", labelAr: "المقارنة", labelEn: "Comparative", numeric: true }] : []),
          ],
          rows: [
            {
              ratio: "نسبة التداول (Current Ratio)",
              val: `${rt.liquidity.currentRatio.toFixed(2)}x`,
              ...(rt.comparative ? { cmp: `${rt.comparative.liquidity.currentRatio.toFixed(2)}x` } : {}),
            },
            {
              ratio: "السيولة السريعة (Quick Ratio)",
              val: `${rt.liquidity.quickRatio.toFixed(2)}x`,
              ...(rt.comparative ? { cmp: `${rt.comparative.liquidity.quickRatio.toFixed(2)}x` } : {}),
            },
            {
              ratio: "هامش مجمل الربح %",
              val: `${rt.profitability.grossMarginPct.toFixed(1)}%`,
              ...(rt.comparative ? { cmp: `${rt.comparative.profitability.grossMarginPct.toFixed(1)}%` } : {}),
            },
            {
              ratio: "هامش صافي الربح %",
              val: `${rt.profitability.netMarginPct.toFixed(1)}%`,
              ...(rt.comparative ? { cmp: `${rt.comparative.profitability.netMarginPct.toFixed(1)}%` } : {}),
            },
            {
              ratio: "العائد على الأصول (ROA %)",
              val: `${rt.profitability.returnOnAssetsPct.toFixed(1)}%`,
              ...(rt.comparative ? { cmp: `${rt.comparative.profitability.returnOnAssetsPct.toFixed(1)}%` } : {}),
            },
            {
              ratio: "الرافعة المالية (Debt to Equity)",
              val: `${rt.leverage.debtToEquity.toFixed(2)}x`,
              ...(rt.comparative ? { cmp: `${rt.comparative.leverage.debtToEquity.toFixed(2)}x` } : {}),
            },
            {
              ratio: "أيام التحصيل (DSO)",
              val: `${rt.efficiency.arDaysDso.toFixed(1)} يوم`,
              ...(rt.comparative ? { cmp: `${rt.comparative.efficiency.arDaysDso.toFixed(1)} يوم` } : {}),
            },
            {
              ratio: "أيام السداد (DPO)",
              val: `${rt.efficiency.apDaysDpo.toFixed(1)} يوم`,
              ...(rt.comparative ? { cmp: `${rt.comparative.efficiency.apDaysDpo.toFixed(1)} يوم` } : {}),
            },
          ],
        },
      ],
    };
  }

  if (reportTab === "budget" && input.pl) {
    const pl = input.pl;
    return {
      titleAr: "تقرير الموازنة التقديرية مقابل الأداء الفعلي",
      titleEn: "Budget vs Actual Variance Report",
      documentNumber: `RPT-BUD-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      metadata: periodMeta,
      tables: [
        {
          headingAr: "تحليل الموازنة حسب المشاريع",
          headingEn: "Project Variance",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "المشروع", labelEn: "Project" },
            { key: "budget", labelAr: "الموازنة", labelEn: "Budget", numeric: true },
            { key: "actual", labelAr: "الفعلي", labelEn: "Actual", numeric: true },
            { key: "variance", labelAr: "الانحراف", labelEn: "Variance", numeric: true },
            { key: "revenue", labelAr: "الإيرادات", labelEn: "Revenue", numeric: true },
            { key: "netProfit", labelAr: "الصافي", labelEn: "Net", numeric: true },
          ],
          rows: pl.projectBreakdown.map((p) => ({
            code: p.code,
            nameAr: p.nameAr,
            budget: fmtAmt(p.budgetTotal),
            actual: fmtAmt(p.actualCost),
            variance: fmtAmt(p.variance),
            revenue: fmtAmt(p.revenue),
            netProfit: fmtAmt(p.netProfit),
          })),
        },
      ],
    };
  }

  if (reportTab === "disclosures" && input.disclosures) {
    return {
      titleAr: "الإيضاحات المتممة للقوائم المالية",
      titleEn: "Statutory Financial Statement Disclosures",
      documentNumber: `RPT-DISC-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: periodMeta,
      tables: [
        {
          headingAr: "ملخص الإيضاحات",
          headingEn: "Disclosure Notes",
          columns: [
            { key: "num", labelAr: "م", labelEn: "#" },
            { key: "titleAr", labelAr: "الإيضاح", labelEn: "Note" },
            { key: "summaryAr", labelAr: "البيان", labelEn: "Summary" },
          ],
          rows: input.disclosures.map((n) => ({
            num: n.number,
            titleAr: n.titleAr,
            summaryAr: n.summaryAr,
          })),
        },
      ],
    };
  }

  if (reportTab === "assets" && input.fixedAssetsData) {
    const fa = input.fixedAssetsData;
    return {
      titleAr: "سجل الأصول الثابتة ومجمع الإهلاك",
      titleEn: "Fixed Assets Register & Depreciation",
      documentNumber: `RPT-FA-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      summaryCards: [
        { labelAr: "التكلفة التاريخية (النشطة)", labelEn: "Active Cost", value: `${fmtAmt(fa.totals.totalCost)} ${cur}`, tone: "neutral" },
        { labelAr: "مجمع الإهلاك", labelEn: "Accum. Depr.", value: `${fmtAmt(fa.totals.totalAccumulated)} ${cur}`, tone: "amber" },
        { labelAr: "صافي القيمة الدفترية", labelEn: "NBV", value: `${fmtAmt(fa.totals.totalNetBookValue)} ${cur}`, tone: "emerald" },
      ],
      tables: [
        {
          headingAr: "قائمة الأصول الثابتة",
          headingEn: "Fixed Assets List",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "الأصل", labelEn: "Asset" },
            { key: "cat", labelAr: "التصنيف", labelEn: "Category" },
            { key: "cost", labelAr: "التكلفة", labelEn: "Cost", numeric: true },
            { key: "accum", labelAr: "مجمع الإهلاك", labelEn: "Accum", numeric: true },
            { key: "nbv", labelAr: "القيمة الدفترية", labelEn: "NBV", numeric: true },
            { key: "status", labelAr: "الحالة", labelEn: "Status" },
          ],
          rows: fa.assets.map((a) => ({
            code: a.assetCode,
            nameAr: a.nameAr,
            cat: a.category,
            cost: fmtAmt(Number(a.acquisitionCost)),
            accum: fmtAmt(Number(a.accumulatedDepreciation)),
            nbv: fmtAmt(Number(a.netBookValue)),
            status: a.status,
          })),
          totalsRow: {
            code: "الإجمالي (النشط)",
            cost: fmtAmt(fa.totals.totalCost),
            accum: fmtAmt(fa.totals.totalAccumulated),
            nbv: fmtAmt(fa.totals.totalNetBookValue),
          },
        },
      ],
    };
  }

  if (reportTab === "reconciliation" && input.reconciliationData) {
    const rec = input.reconciliationData;
    const rows = [
      { label: "ذمم العملاء (AR vs 112xxx)", side: rec.ar },
      { label: "ذمم الموردين (AP vs 211xxx)", side: rec.ap },
      { label: "المخزون ومقاصة الاستلام (113xxx / 215101)", side: rec.inventory },
      { label: "الخزائن والبنوك (Treasury vs 111xxx)", side: rec.treasury },
    ];
    return {
      titleAr: "تقرير مطابقة الأستاذ الفرعي والأستاذ العام",
      titleEn: "Subledger vs GL Reconciliation",
      documentNumber: `RPT-REC-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_PORTRAIT",
      letterhead,
      metadata: [{ labelAr: "حتى تاريخ", labelEn: "As Of", value: rec.asOfDate.slice(0, 10) }],
      summaryCards: [
        {
          labelAr: "حالة المطابقة العامة",
          labelEn: "Overall Status",
          value: rec.isAllReconciled ? "مطابقة بالكامل ✔" : "توجد فروقات ⚠",
          tone: rec.isAllReconciled ? "emerald" : "rose",
        },
      ],
      tables: [
        {
          headingAr: "نتائج المطابقة",
          headingEn: "Reconciliation Matrix",
          columns: [
            { key: "ledger", labelAr: "الدفتري", labelEn: "Ledger" },
            { key: "sub", labelAr: "الأستاذ الفرعي", labelEn: "Subledger", numeric: true },
            { key: "gl", labelAr: "الأستاذ العام", labelEn: "GL", numeric: true },
            { key: "var", labelAr: "الفرق", labelEn: "Variance", numeric: true },
            { key: "state", labelAr: "الحالة", labelEn: "Status" },
          ],
          rows: rows.map((r) => ({
            ledger: r.label,
            sub: fmtAmt(r.side.subLedgerBalance),
            gl: fmtAmt(r.side.glBalance),
            var: fmtAmt(r.side.variance),
            state: r.side.isTied ? "مطابق" : "فرق",
          })),
        },
      ],
    };
  }

  if (input.tb) {
    const tb = input.tb;
    return {
      titleAr: "ميزان المراجعة العام",
      titleEn: "General Trial Balance",
      documentNumber: `RPT-TB-${todayStr}`,
      costCenter: ccLabel,
      currency: cur,
      status: "POSTED",
      format: "A4_LANDSCAPE",
      letterhead,
      metadata: periodMeta,
      summaryCards: [
        { labelAr: "إجمالي المدين", labelEn: "Total Debits", value: `${fmtAmt(tb.totalDebits)} ${cur}`, tone: "emerald" },
        { labelAr: "إجمالي الدائن", labelEn: "Total Credits", value: `${fmtAmt(tb.totalCredits)} ${cur}`, tone: "indigo" },
        { labelAr: "الحالة", labelEn: "Status", value: tb.isBalanced ? "متوازن ✔" : `فرق ${fmtAmt(tb.difference)}`, tone: tb.isBalanced ? "emerald" : "rose" },
      ],
      tables: [
        {
          headingAr: "أرصدة الحسابات",
          headingEn: "Account Balances",
          columns: [
            { key: "code", labelAr: "الرمز", labelEn: "Code" },
            { key: "nameAr", labelAr: "اسم الحساب", labelEn: "Account" },
            { key: "level", labelAr: "الجيل", labelEn: "Gen", align: "center" },
            { key: "totalDebit", labelAr: "مدين", labelEn: "Debit", numeric: true },
            { key: "totalCredit", labelAr: "دائن", labelEn: "Credit", numeric: true },
            { key: "netDebit", labelAr: "رصيد مدين", labelEn: "Net DR", numeric: true },
            { key: "netCredit", labelAr: "رصيد دائن", labelEn: "Net CR", numeric: true },
          ],
          rows: tb.rows.map((r) => ({
            code: r.code,
            nameAr: r.nameAr,
            level: `G${r.level}`,
            totalDebit: fmtAmt(r.totalDebit),
            totalCredit: fmtAmt(r.totalCredit),
            netDebit: fmtAmt(r.netDebit),
            netCredit: fmtAmt(r.netCredit),
          })),
          totalsRow: {
            code: "الإجمالي",
            totalDebit: fmtAmt(tb.totalDebits),
            totalCredit: fmtAmt(tb.totalCredits),
          },
        },
      ],
    };
  }

  return null;
}

interface FinancialReportsTabProps {
  projects: UasProject[];
  selectedProjectId: string;
  selectedSubProjectId?: string;
  enterpriseProfile?: UasEnterpriseProfile | null;
  exchangeRates?: { SAR?: number; USD?: number };
  readOnly?: boolean;
  canApproveReval?: boolean;
  canManageAssets?: boolean;
  onToast: (msg: string) => void;
}

export function FinancialReportsTab({
  projects,
  selectedProjectId,
  selectedSubProjectId = "ALL",
  enterpriseProfile,
  exchangeRates,
  readOnly = false,
  canApproveReval = false,
  canManageAssets = true,
  onToast,
}: FinancialReportsTabProps) {
  const formUid = useId();
  const assetsEditable = !readOnly && canManageAssets !== false;
  const allowReval = !readOnly && canApproveReval !== false;
  const [reportTab, setReportTab] = useState<FinancialReportTabId>("tb");
  const [costCenterFilter, setCostCenterFilter] = useState("ALL");
  const [costCenterList, setCostCenterList] = useState<Array<{ id: string; code: string; nameAr: string; generation: number }>>([]);
  const [ccReport, setCcReport] = useState<CostCenterReportPayload | null>(null);
  const [currencyDisplayMode, setCurrencyDisplayMode] = useState<"BASE_YER" | "SAR" | "USD" | "TX_CURRENCY">("BASE_YER");
  const [fxRatesMap, setFxRatesMap] = useState<Record<string, number>>(() => ({
    YER: 1,
    ...(exchangeRates?.SAR ? { SAR: Number(exchangeRates.SAR) } : {}),
    ...(exchangeRates?.USD ? { USD: Number(exchangeRates.USD) } : {}),
  }));
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [compareEnabled, setCompareEnabled] = useState(false);
  const [compareFromDate, setCompareFromDate] = useState("");
  const [compareToDate, setCompareToDate] = useState("");
  const [projectIdOverride, setProjectIdOverride] = useState<string | null>(null);
  const [subProjectIdOverride, setSubProjectIdOverride] = useState<string | null>(null);

  const localProjectId = projectIdOverride ?? selectedProjectId ?? "ALL";
  const localSubProjectId = subProjectIdOverride ?? selectedSubProjectId ?? "ALL";
  const [coaLevel, setCoaLevel] = useState(6);

  const [tb, setTb] = useState<TrialBalancePayload | null>(null);
  const [pl, setPl] = useState<IncomeStatementPayload | null>(null);
  const [bs, setBs] = useState<BalanceSheetPayload | null>(null);
  const [cf, setCf] = useState<CashFlowPayload | null>(null);
  const [equityStmt, setEquityStmt] = useState<ChangesInEquityPayload | null>(null);
  const [agingType, setAgingType] = useState<"AR" | "AP">("AR");
  const [agingReport, setAgingReport] = useState<AgingPayload | null>(null);
  const [stmtType, setStmtType] = useState<"CUSTOMER" | "VENDOR" | "ACCOUNT">("CUSTOMER");
  const [stmtEntityId, setStmtEntityId] = useState("");
  const [stmtOptions, setStmtOptions] = useState<{
    customers: Array<{ id: string; code: string; nameAr: string }>;
    vendors: Array<{ id: string; code: string; nameAr: string }>;
    accounts: Array<{ id: string; code: string; nameAr: string }>;
  }>({ customers: [], vendors: [], accounts: [] });
  const [statement, setStatement] = useState<StatementPayload | null>(null);
  const [taxSummary, setTaxSummary] = useState<TaxSummaryPayload | null>(null);
  const [ratios, setRatios] = useState<FinancialRatiosPayload | null>(null);
  const [disclosures, setDisclosures] = useState<DisclosureNotePayload[]>([]);
  const [fixedAssetsData, setFixedAssetsData] = useState<FixedAssetListResponse | null>(null);
  const [reconciliationData, setReconciliationData] = useState<ReconciliationPayload | null>(null);
  const [deprPeriodCode, setDeprPeriodCode] = useState(() => new Date().toISOString().slice(0, 7));
  const [newAssetNameAr, setNewAssetNameAr] = useState("");
  const [newAssetCategory, setNewAssetCategory] = useState("EQUIPMENT");
  const [newAssetCost, setNewAssetCost] = useState("");
  const [newAssetLifeMonths, setNewAssetLifeMonths] = useState("60");
  const [newAssetFundingSource, setNewAssetFundingSource] = useState<"OPENING_CAPITAL" | "TREASURY" | "VENDOR_AP">("OPENING_CAPITAL");
  const [newAssetTreasuryId, setNewAssetTreasuryId] = useState("");
  const [newAssetVendorId, setNewAssetVendorId] = useState("");
  const [treasuryOptions, setTreasuryOptions] = useState<Array<{ id: string; nameAr: string; currency?: string }>>([]);
  const [schedulePreview, setSchedulePreview] = useState<{
    assetCode: string;
    assetNameAr?: string;
    schedule: Array<{ periodCode: string; amount: number; accumulatedAfter: number; netBookValueAfter: number; isPosted: boolean }>;
  } | null>(null);
  const [disposalTarget, setDisposalTarget] = useState<FixedAssetPayload | null>(null);
  const [disposalDate, setDisposalDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [disposalProceeds, setDisposalProceeds] = useState("0");
  const [disposalTreasuryId, setDisposalTreasuryId] = useState("");
  const [disposalCustomerId, setDisposalCustomerId] = useState("");
  const [assetBusy, setAssetBusy] = useState(false);
  const [drilldownTitle, setDrilldownTitle] = useState<string | null>(null);
  const [drilldownLines, setDrilldownLines] = useState<DrilldownLine[]>([]);
  const [voucherDetail, setVoucherDetail] = useState<VoucherDetailPayload | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [lastRefreshedAt, setLastRefreshedAt] = useState("");

  const availableSubProjects = useMemo(() => {
    if (!localProjectId || localProjectId === "ALL") {
      return projects.flatMap((p) => p.subProjects || []);
    }
    const current = projects.find((p) => p.id === localProjectId);
    return current?.subProjects || [];
  }, [projects, localProjectId]);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams();
    if (fromDate) qs.set("fromDate", fromDate);
    if (toDate) qs.set("toDate", toDate);
    if (localProjectId && localProjectId !== "ALL") qs.set("projectId", localProjectId);
    if (localSubProjectId && localSubProjectId !== "ALL") qs.set("subProjectId", localSubProjectId);
    if (costCenterFilter && costCenterFilter !== "ALL") qs.set("costCenterId", costCenterFilter);
    if (compareEnabled && compareFromDate) qs.set("compareFromDate", compareFromDate);
    if (compareEnabled && compareToDate) qs.set("compareToDate", compareToDate);
    qs.set("level", String(coaLevel));

    Promise.all([
      fetch(`/api/accounting/reports/trial-balance?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/income-statement?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/balance-sheet?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/cost-centers?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/cash-flow?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/changes-in-equity?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/aging?type=${agingType}&${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/tax-summary?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/ratios?${qs.toString()}`, { cache: "no-store" }),
      fetch(`/api/accounting/reports/disclosures?${qs.toString()}`, { cache: "no-store" }),
      fetch("/api/accounting/fixed-assets", { cache: "no-store" }),
      fetch(`/api/accounting/reconciliation?${toDate ? `asOfDate=${encodeURIComponent(toDate)}` : ""}`, {
        cache: "no-store",
      }),
    ])
      .then(async ([tbRes, plRes, bsRes, ccRes, cfRes, eqRes, agRes, taxRes, ratRes, discRes, faRes, recRes]) => {
        if (!active) return;
        if (tbRes.ok) setTb((await tbRes.json()) as TrialBalancePayload);
        if (plRes.ok) setPl((await plRes.json()) as IncomeStatementPayload);
        if (bsRes.ok) setBs((await bsRes.json()) as BalanceSheetPayload);
        if (ccRes.ok) setCcReport((await ccRes.json()) as CostCenterReportPayload);
        if (cfRes.ok) setCf((await cfRes.json()) as CashFlowPayload);
        if (eqRes.ok) setEquityStmt((await eqRes.json()) as ChangesInEquityPayload);
        if (agRes.ok) setAgingReport((await agRes.json()) as AgingPayload);
        if (taxRes.ok) setTaxSummary((await taxRes.json()) as TaxSummaryPayload);
        if (ratRes.ok) setRatios((await ratRes.json()) as FinancialRatiosPayload);
        if (discRes.ok) {
          const d = (await discRes.json()) as { notes?: DisclosureNotePayload[] };
          setDisclosures(d.notes || []);
        }
        if (faRes.ok) setFixedAssetsData((await faRes.json()) as FixedAssetListResponse);
        if (recRes.ok) setReconciliationData((await recRes.json()) as ReconciliationPayload);
        setLastRefreshedAt(new Date().toISOString());
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
        onToast("تعذر توليد القوائم المالية");
      });

    return () => {
      active = false;
    };
  }, [
    fromDate,
    toDate,
    compareEnabled,
    compareFromDate,
    compareToDate,
    localProjectId,
    localSubProjectId,
    costCenterFilter,
    coaLevel,
    agingType,
    refreshTick,
    onToast,
  ]);

  useEffect(() => {
    fetch("/api/accounting/reports/statements", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setStmtOptions({ customers: d.customers || [], vendors: d.vendors || [], accounts: d.accounts || [] });
      })
      .catch(() => undefined);

    fetch("/api/accounting/currencies", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { currencies?: Array<{ code: string; latestRate?: { midRate?: number } | null }> } | null) => {
        if (!d?.currencies) return;
        const next: Record<string, number> = { YER: 1 };
        for (const c of d.currencies) {
          const rate = Number(c.latestRate?.midRate || 0);
          if (c.code && rate > 0) next[c.code.toUpperCase()] = rate;
        }
        setFxRatesMap((prev) => ({ ...prev, ...next }));
      })
      .catch(() => undefined);

    fetch("/api/treasury", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { accounts?: Array<{ id: string; nameAr: string; currency?: string }> } | null) => {
        if (d?.accounts) setTreasuryOptions(d.accounts);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!stmtEntityId) return;
    let active = true;
    const qs = new URLSearchParams({ entityType: stmtType, entityId: stmtEntityId });
    if (fromDate) qs.set("fromDate", fromDate);
    if (toDate) qs.set("toDate", toDate);
    fetch(`/api/accounting/reports/statements?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active) setStatement(d);
      })
      .catch(() => {
        if (active) setStatement(null);
      });
    return () => {
      active = false;
    };
  }, [stmtType, stmtEntityId, fromDate, toDate]);

  async function openAccountDrilldown(accountCode: string, accountNameAr: string) {
    setDrilldownTitle(`${accountCode} — ${accountNameAr}`);
    setDrilldownLoading(true);
    setDrilldownLines([]);
    setVoucherDetail(null);
    try {
      const qs = new URLSearchParams({ accountCode });
      if (fromDate) qs.set("fromDate", fromDate);
      if (toDate) qs.set("toDate", toDate);
      if (localProjectId && localProjectId !== "ALL") qs.set("projectId", localProjectId);
      if (localSubProjectId && localSubProjectId !== "ALL") qs.set("subProjectId", localSubProjectId);
      if (costCenterFilter && costCenterFilter !== "ALL") qs.set("costCenterId", costCenterFilter);
      const res = await fetch(`/api/accounting/reports/drilldown?${qs.toString()}`, { cache: "no-store" });
      if (res.ok) {
        const d = (await res.json()) as { lines?: DrilldownLine[] };
        setDrilldownLines(d.lines || []);
      }
    } finally {
      setDrilldownLoading(false);
    }
  }

  async function openVoucherDrilldown(journalEntryId: string) {
    setDrilldownLoading(true);
    try {
      const res = await fetch(
        `/api/accounting/reports/drilldown?journalEntryId=${encodeURIComponent(journalEntryId)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const d = (await res.json()) as {
          entry?: {
            entryNumber: string;
            date: string;
            narrationAr: string;
            totalDebit: number;
            totalCredit: number;
          };
          sourceDocument?: Record<string, unknown> | null;
          lines?: DrilldownLine[];
        };
        if (d.entry) {
          setVoucherDetail({
            entryNumber: d.entry.entryNumber,
            date: d.entry.date,
            narrationAr: d.entry.narrationAr,
            totalDebit: d.entry.totalDebit,
            totalCredit: d.entry.totalCredit,
            sourceDocument: d.sourceDocument || null,
            lines: d.lines || [],
          });
        }
      }
    } finally {
      setDrilldownLoading(false);
    }
  }

  async function handleRegisterFixedAsset(e: React.FormEvent) {
    e.preventDefault();
    if (!assetsEditable) {
      onToast("صلاحيات العرض فقط — لا يمكن تسجيل أصول ثابتة");
      return;
    }
    if (!newAssetNameAr.trim() || Number(newAssetCost) <= 0) {
      onToast("يرجى إدخال اسم الأصل الثابت وتكلفته بشكل صحيح");
      return;
    }
    if (newAssetFundingSource === "VENDOR_AP" && !newAssetVendorId) {
      onToast("يرجى اختيار المورد عند الشراء الآجل على الحساب");
      return;
    }
    setAssetBusy(true);
    try {
      const res = await fetch("/api/accounting/fixed-assets", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idempotency-key": createReportIdempotencyKey("fa-reg"),
        },
        body: JSON.stringify({
          action: "REGISTER_ASSET",
          nameAr: newAssetNameAr.trim(),
          category: newAssetCategory,
          acquisitionCost: Number(newAssetCost),
          usefulLifeMonths: Number(newAssetLifeMonths) || 60,
          fundingSource: newAssetFundingSource,
          treasuryId: newAssetFundingSource === "TREASURY" && newAssetTreasuryId ? newAssetTreasuryId : null,
          vendorId: newAssetFundingSource === "VENDOR_AP" && newAssetVendorId ? newAssetVendorId : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر تسجيل الأصل الثابت");
        return;
      }
      setNewAssetNameAr("");
      setNewAssetCost("");
      setNewAssetTreasuryId("");
      setNewAssetVendorId("");
      setRefreshTick((t) => t + 1);
      onToast("✅ تم تسجيل الأصل الثابت وترحيل قيده المحاسبي");
    } finally {
      setAssetBusy(false);
    }
  }

  async function handleOpenAssetSchedule(asset: FixedAssetPayload) {
    setAssetBusy(true);
    try {
      const res = await fetch(
        `/api/accounting/fixed-assets?action=schedule&assetId=${encodeURIComponent(asset.id)}`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        assetCode?: string;
        schedule?: Array<{ periodCode: string; amount: number; accumulatedAfter: number; netBookValueAfter: number; isPosted: boolean }>;
      };
      if (!res.ok || !data.schedule) {
        onToast(data.error || "تعذر تحميل جدول إهلاك الأصل");
        return;
      }
      setSchedulePreview({
        assetCode: data.assetCode || asset.assetCode,
        assetNameAr: asset.nameAr,
        schedule: data.schedule,
      });
    } finally {
      setAssetBusy(false);
    }
  }

  async function handleDisposeAsset(e: React.FormEvent) {
    e.preventDefault();
    if (!disposalTarget || !assetsEditable) return;
    setAssetBusy(true);
    try {
      const res = await fetch("/api/accounting/fixed-assets", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idempotency-key": createReportIdempotencyKey(`fa-disp-${disposalTarget.id}`),
        },
        body: JSON.stringify({
          action: "DISPOSE_ASSET",
          assetId: disposalTarget.id,
          disposalDate,
          proceeds: Number(disposalProceeds) || 0,
          treasuryId: disposalTreasuryId || null,
          customerId: !disposalTreasuryId && disposalCustomerId ? disposalCustomerId : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; gainOrLoss?: number };
      if (!res.ok) {
        onToast(data.error || "تعذر استبعاد الأصل الثابت");
        return;
      }
      setDisposalTarget(null);
      setDisposalProceeds("0");
      setDisposalTreasuryId("");
      setDisposalCustomerId("");
      setRefreshTick((t) => t + 1);
      onToast(`✅ تم استبعاد الأصل الثابت (${fmtNum(data.gainOrLoss ?? 0)} ربح/خسارة استبعاد)`);
    } finally {
      setAssetBusy(false);
    }
  }

  async function handleRunDepreciation() {
    if (!deprPeriodCode.trim()) return;
    setAssetBusy(true);
    try {
      const res = await fetch("/api/accounting/fixed-assets", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-idempotency-key": createReportIdempotencyKey(`fa-depr-${deprPeriodCode}`),
        },
        body: JSON.stringify({
          action: "RUN_DEPRECIATION",
          periodCode: deprPeriodCode.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        postedCount?: number;
        totalDepreciation?: number;
      };
      if (!res.ok) {
        onToast(data.error || "تعذر ترحيل الإهلاك الشهري");
        return;
      }
      setRefreshTick((t) => t + 1);
      onToast(
        `✅ تم ترحيل إهلاك الفترة ${deprPeriodCode}: ${data.postedCount ?? 0} أصل (${fmtNum(data.totalDepreciation ?? 0)} YER)`
      );
    } finally {
      setAssetBusy(false);
    }
  }

  async function handleSyncTreasuryGl() {
    try {
      const res = await fetch("/api/treasury", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reconcile_gl" }),
      });
      if (!res.ok) {
        onToast("تعذر مزامنة أرصدة الخزائن مع الأستاذ العام");
        return;
      }
      setRefreshTick((t) => t + 1);
      onToast("✅ تمت مزامنة أرصدة الخزائن مع الأستاذ العام بنجاح");
    } catch {
      onToast("تعذر مزامنة أرصدة الخزائن مع الأستاذ العام");
    }
  }

  useEffect(() => {
    fetch("/api/accounting/cost-centers", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { costCenters: [] }))
      .then((d: { costCenters?: Array<{ id: string; code: string; nameAr: string; generation: number }> }) =>
        setCostCenterList(d.costCenters || [])
      )
      .catch(() => setCostCenterList([]));
  }, []);

  const displayCurrencyCode =
    currencyDisplayMode === "SAR" ? "SAR" : currencyDisplayMode === "USD" ? "USD" : "YER";
  const fxDivisor =
    displayCurrencyCode === "YER" ? 1 : fxRatesMap[displayCurrencyCode] && fxRatesMap[displayCurrencyCode] > 0 ? fxRatesMap[displayCurrencyCode] : 1;
  const fmtAmt = (val: number) => fmtNum(Math.round(((Number(val) || 0) / fxDivisor) * 100) / 100);

  function handleExportExcel() {
    if (!tb || !pl || !bs) return;
    exportFinancialStatementsToExcel({
      currencyCode: displayCurrencyCode,
      fxRateToYer: fxDivisor,
      trialBalance: tb,
      incomeStatement: pl,
      balanceSheet: bs,
    });
    onToast(`✅ تم تصدير القوائم المالية إلى Excel (${displayCurrencyCode}) بصيغة RTL ومعادلات SUM`);
  }

  const budgetChartData = pl
    ? {
      labels: pl.projectBreakdown.map((p) => p.nameAr),
      datasets: [
        {
          label: "الموازنة (Budget)",
          data: pl.projectBreakdown.map((p) => p.budgetTotal),
          backgroundColor: "#94a3b8",
          borderRadius: 6,
        },
        {
          label: "التكاليف الفعلية (Actual)",
          data: pl.projectBreakdown.map((p) => p.actualCost),
          backgroundColor: "#f59e0b",
          borderRadius: 6,
        },
        {
          label: "الإيرادات (Revenue)",
          data: pl.projectBreakdown.map((p) => p.revenue),
          backgroundColor: "#10b981",
          borderRadius: 6,
        },
      ],
    }
    : null;

  return (
    <section className="space-y-5 pb-24">
      {/* Printable Enterprise Header */}
      <div className="hidden print:flex flex-col items-center justify-center border-b pb-4 mb-4 text-center">
        <h1 className="text-xl font-black">
          {enterpriseProfile?.legalNameAr || "اسم المنشأة"}
        </h1>
        {enterpriseProfile?.legalNameEn && (
          <div className="text-xs font-semibold text-slate-600">
            {enterpriseProfile.legalNameEn}
          </div>
        )}
        <div className="text-xs text-slate-500 flex items-center gap-2 mt-1">
          {enterpriseProfile?.taxNumber && (
            <span>الرقم الضريبي: {enterpriseProfile.taxNumber}</span>
          )}
          {enterpriseProfile?.commercialReg && (
            <span>السجل التجاري: {enterpriseProfile.commercialReg}</span>
          )}
        </div>
      </div>

      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl accent-bg flex items-center justify-center">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold">
                القوائم المالية الفورية وموازنة المشاريع (Financial Statements)
              </h2>
              <p className="text-xs text-slate-500">
                مستخرجة لحظياً من قيود الأستاذ العام المرحلة فقط (Posted JournalEntryLines).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 no-print items-center">
            {allowReval && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                صلاحية اعتماد إعادة التقييم FX
              </span>
            )}
            <div className="md:hidden w-full sm:w-auto">
              <select id={`${formUid}-f1`} name="financial-currency-mode-select"
                data-testid="financial-currency-mode-select"
                aria-label="وضع عرض العملة"
                value={currencyDisplayMode}
                onChange={(e) => setCurrencyDisplayMode(e.target.value as "BASE_YER" | "SAR" | "USD" | "TX_CURRENCY")}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              >
                <option value="BASE_YER">عملة الأساس (YER)</option>
                <option value="SAR">عرض بالريال السعودي (SAR)</option>
                <option value="USD">عرض بالدولار الأمريكي (USD)</option>
                <option value="TX_CURRENCY">عملة المعاملة (FX)</option>
              </select>
            </div>
            <div className="hidden md:inline-flex rounded-xl border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              {(
                [
                  { id: "BASE_YER", label: "YER" },
                  { id: "SAR", label: "SAR" },
                  { id: "USD", label: "USD" },
                  { id: "TX_CURRENCY", label: "FX" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCurrencyDisplayMode(opt.id)}
                  className={`px-2.5 py-1.5 transition ${currencyDisplayMode === opt.id
                    ? "accent-bg"
                    : "bg-transparent text-slate-600 dark:text-slate-300"
                    }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {lastRefreshedAt && (
              <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {formatRefreshTimestamp(lastRefreshedAt)}
              </span>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setLoading(true);
                setRefreshTick((t) => t + 1);
                onToast("✅ جاري تحديث القوائم والتقارير المالية...");
              }}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>تحديث</span>
            </button>
            <button
              onClick={handleExportExcel}
              className="px-3.5 py-2 rounded-xl accent-bg text-xs font-extrabold flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>تصدير Excel (RTL + Formulas)</span>
            </button>
            <button
              onClick={() => {
                const selectedCc = costCenterList.find((c) => c.id === costCenterFilter);
                const ccLabel = selectedCc ? `${selectedCc.code} • ${selectedCc.nameAr}` : undefined;
                const spec = buildFinancialReportPrintSpec({
                  reportTab,
                  enterpriseProfile,
                  ccLabel,
                  currencyCode: displayCurrencyCode,
                  fxDivisor,
                  fromDate,
                  toDate,
                  tb,
                  pl,
                  bs,
                  cf,
                  equityStmt,
                  agingType,
                  agingReport,
                  statement,
                  taxSummary,
                  ratios,
                  ccReport,
                  disclosures,
                  fixedAssetsData,
                  reconciliationData,
                });
                if (!spec) {
                  onToast("لا توجد بيانات متاحة للطباعة لهذا التقرير حالياً");
                  return;
                }
                void printUasDocument(spec);
              }}
              className="px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-bold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة PDF</span>
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 text-xs no-print">
          <select id={`${formUid}-f2`} name="select_field_2" aria-label="اختيار قيمة"
            value={costCenterFilter}
            onChange={(e) => setCostCenterFilter(e.target.value)}
            className="w-full min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="ALL">كافة مراكز التكلفة / All Cost Centers</option>
            {costCenterList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} • {c.nameAr}
              </option>
            ))}
          </select>
          <select id={`${formUid}-f3`} name="select_field_3" aria-label="اختيار قيمة"
            value={localProjectId}
            onChange={(e) => {
              setProjectIdOverride(e.target.value);
              setSubProjectIdOverride("ALL");
            }}
            className="w-full min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="ALL">كافة المشاريع (قوائم موحدة)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select id={`${formUid}-f4`} name="select_field_4" aria-label="اختيار قيمة"
            value={localSubProjectId}
            onChange={(e) => setSubProjectIdOverride(e.target.value)}
            className="w-full min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="ALL">كافة القطاعات الفرعية</option>
            {availableSubProjects.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {sp.code} - {sp.nameAr}
              </option>
            ))}
          </select>
          <select id={`${formUid}-f5`} name="select_field_5" aria-label="اختيار قيمة"
            value={coaLevel}
            onChange={(e) => setCoaLevel(Number(e.target.value))}
            className="w-full min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value={6}>عرض حتى الجيل 6 (حسابات الترحيل التشغيلية)</option>
            <option value={5}>عرض حتى الجيل 5 (الحسابات التحليلية)</option>
            <option value={4}>عرض حتى الجيل 4 (الحسابات الرقابية)</option>
            <option value={3}>عرض حتى الجيل 3 (الحسابات العامة الفرعية)</option>
            <option value={2}>عرض حتى الجيل 2 (الحسابات العامة الرئيسية)</option>
            <option value={1}>عرض الجيل 1 فقط (الحسابات الرئيسية)</option>
          </select>
          <UasDateInput id={`${formUid}-f6`} name="uasdateinput_field_6"
            value={fromDate}
            onChange={setFromDate}
            placeholder="من: يوم / شهر / سنة"
            ariaLabel="من تاريخ"
          />
          <UasDateInput id={`${formUid}-f7`} name="uasdateinput_field_7"
            value={toDate}
            onChange={setToDate}
            placeholder="إلى: يوم / شهر / سنة"
            ariaLabel="إلى تاريخ"
          />
        </div>

        {/* Comparative Period Bar */}
        <div className="flex flex-wrap items-center gap-3 text-xs no-print">
          <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
            <input id={`${formUid}-f8`} name="checkbox_field_8"
              type="checkbox"
              checked={compareEnabled}
              onChange={(e) => setCompareEnabled(e.target.checked)}
              className="rounded border-slate-300 text-emerald-600"
            />
            <span>مقارنة بفترة سابقة (Comparative Period)</span>
          </label>
          {compareEnabled && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500">من:</span>
              <UasDateInput id={`${formUid}-f9`} name="uasdateinput_field_9"
                value={compareFromDate}
                onChange={setCompareFromDate}
                placeholder="من: يوم / شهر / سنة"
                ariaLabel="بداية الفترة المقارنة"
              />
              <span className="text-slate-500">إلى:</span>
              <UasDateInput id={`${formUid}-f10`} name="uasdateinput_field_10"
                value={compareToDate}
                onChange={setCompareToDate}
                placeholder="إلى: يوم / شهر / سنة"
                ariaLabel="نهاية الفترة المقارنة"
              />
            </div>
          )}
        </div>

        {/* Sub-Report Switcher: 3 Clean Categories (2-Step Selector) */}
        <div className="no-print space-y-2.5">
          <div className="md:hidden">
            <select id={`${formUid}-f11`} name="financial-report-tab-select"
              data-testid="financial-report-tab-select"
              aria-label="اختر التقرير المالي"
              value={reportTab}
              onChange={(e) => setReportTab(e.target.value as typeof reportTab)}
              className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-extrabold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            >
              <optgroup label="1. القوائم المالية الأساسية">
                <option value="tb">ميزان المراجعة (Trial Balance)</option>
                <option value="pl">قائمة الدخل (Profit &amp; Loss)</option>
                <option value="bs">الميزانية العمومية (Balance Sheet)</option>
                <option value="cf">التدفقات النقدية (Cash Flow IAS 7)</option>
                <option value="equity">التغيرات في حقوق الملكية</option>
              </optgroup>
              <optgroup label="2. الذمم والأعمار والكشوفات">
                <option value="aging">أعمار الذمم (AR/AP Aging)</option>
                <option value="statements">كشوف الحسابات التفصيلية</option>
                <option value="cc">تقرير مراكز التكلفة (Cost Center P&amp;L)</option>
                <option value="reconciliation">مطابقة الأستاذ الفرعي والعام</option>
              </optgroup>
              <optgroup label="3. الضرائب والأصول والتحليلات">
                <option value="tax">ملخص الضرائب (VAT / WHT)</option>
                <option value="ratios">المؤشرات والنسب المالية</option>
                <option value="budget">الموازنة مقابل الفعلي (Budget Variance)</option>
                <option value="assets">سجل الأصول الثابتة والإهلاك</option>
                <option value="disclosures">الإيضاحات المتممة للقوائم المالية</option>
              </optgroup>
            </select>
          </div>
          {(() => {
            const groups: Array<{
              id: string;
              label: string;
              items: Array<{ id: FinancialReportTabId; label: string }>;
            }> = [
              {
                id: "core",
                label: "1. القوائم المالية الأساسية",
                items: [
                  { id: "tb", label: "ميزان المراجعة" },
                  { id: "pl", label: "قائمة الدخل (P&L)" },
                  { id: "bs", label: "الميزانية العمومية" },
                  { id: "cf", label: "التدفقات النقدية" },
                  { id: "equity", label: "حقوق الملكية" },
                ],
              },
              {
                id: "ledgers",
                label: "2. الذمم والأعمار والكشوفات",
                items: [
                  { id: "aging", label: "أعمار الذمم (AR/AP)" },
                  { id: "statements", label: "كشوف الحسابات" },
                  { id: "cc", label: "مراكز التكلفة" },
                  { id: "reconciliation", label: "مطابقة الأستاذ" },
                ],
              },
              {
                id: "analytics",
                label: "3. الضرائب والأصول والتحليلات",
                items: [
                  { id: "tax", label: "الضرائب (VAT / WHT)" },
                  { id: "ratios", label: "النسب المالية" },
                  { id: "budget", label: "الموازنة التقديرية" },
                  { id: "assets", label: "الأصول الثابتة" },
                  { id: "disclosures", label: "الإيضاحات المتممة" },
                ],
              },
            ];
            const activeGroup =
              groups.find((g) => g.items.some((it) => it.id === reportTab)) || groups[0];
            return (
              <div className="hidden md:block space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl w-fit">
                  {groups.map((g) => {
                    const isActiveGroup = g.id === activeGroup.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          if (!isActiveGroup) setReportTab(g.items[0].id);
                        }}
                        className={`px-3 py-1.5 rounded-lg font-extrabold transition ${
                          isActiveGroup
                            ? "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-sm"
                            : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                        }`}
                      >
                        {g.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeGroup.items.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setReportTab(t.id)}
                      className={`px-3.5 py-2 rounded-xl font-extrabold transition ${
                        reportTab === t.id
                          ? "accent-bg shadow-sm"
                          : "border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>

        {loading && <div className="py-10 text-center text-xs text-slate-500">جاري احتساب القوائم المالية...</div>}

        {/* 5. COST CENTER P&L (تقرير مراكز التكلفة) */}
        {!loading && reportTab === "cc" && ccReport && (
          <div className="space-y-3" dir="rtl">
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-start text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 font-extrabold">
                  <tr>
                    <th className="px-3 py-2">الرمز / Code</th>
                    <th className="px-3 py-2">مركز التكلفة / Cost Center</th>
                    <th className="px-3 py-2">الإيرادات / Revenue</th>
                    <th className="px-3 py-2">المصروفات / Expenses</th>
                    <th className="px-3 py-2">صافي الربح / Net</th>
                  </tr>
                </thead>
                <tbody>
                  {ccReport.rows.map((r) => (
                    <tr key={r.costCenterId ?? "none"} className={`border-t border-slate-200 ${(r.childCount ?? 0) > 0 ? "bg-slate-50/70 dark:bg-slate-800/40" : ""}`}>
                      <td className="px-3 py-2 font-mono">{r.code}</td>
                      <td className={`px-3 py-2 ${(r.childCount ?? 0) > 0 ? "font-black" : "font-bold"}`} style={{ paddingInlineStart: `${((r.level ?? 0) * 14) + 12}px` }}><bdi>{r.nameAr}</bdi> <span className="text-slate-500">(<bdi>{r.nameEn}</bdi>)</span></td>
                      <td className="px-3 py-2 tabular-nums"><bdi dir="ltr">{fmtAmt(r.revenue)}</bdi></td>
                      <td className="px-3 py-2 tabular-nums"><bdi dir="ltr">{fmtAmt(r.expense)}</bdi></td>
                      <td className={`px-3 py-2 tabular-nums font-extrabold ${r.net >= 0 ? "text-emerald-700" : "text-rose-700"}`}><bdi dir="ltr">{fmtAmt(r.net)}</bdi></td>
                    </tr>
                  ))}
                  {ccReport.rows.length === 0 && (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-500">لا توجد حركات على مراكز التكلفة / No cost-center activity</td></tr>
                  )}
                </tbody>
                <tfoot className="bg-slate-50 dark:bg-slate-900 font-black">
                  <tr>
                    <td className="px-3 py-2" colSpan={2}>الإجمالي / Total ({displayCurrencyCode})</td>
                    <td className="px-3 py-2 tabular-nums"><bdi dir="ltr">{fmtAmt(ccReport.totals.revenue)}</bdi></td>
                    <td className="px-3 py-2 tabular-nums"><bdi dir="ltr">{fmtAmt(ccReport.totals.expense)}</bdi></td>
                    <td className="px-3 py-2 tabular-nums"><bdi dir="ltr">{fmtAmt(ccReport.totals.net)}</bdi></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <OverheadAllocationPanel />
          </div>
        )}

        {/* 1. TRIAL BALANCE */}
        {!loading && reportTab === "tb" && tb && (
          <div className="space-y-3">
            <div
              className={`p-3 rounded-xl border text-xs font-extrabold flex items-center justify-between ${tb.isBalanced ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-rose-50 border-rose-200 text-rose-800"
                }`}
            >
              <span className="flex items-center gap-1.5">
                {tb.isBalanced ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                <span>
                  {tb.isBalanced
                    ? "ميزان المراجعة متزن تماماً (Σ إجمالي المدين = Σ إجمالي الدائن)"
                    : "تنبيه: يوجد فرق في ميزان المراجعة"}
                </span>
              </span>
              <span className="font-mono">
                DR: <bdi dir="ltr">{fmtNum(tb.totalDebits)}</bdi> | CR: <bdi dir="ltr">{fmtNum(tb.totalCredits)}</bdi>
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start border-collapse">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2">رقم الحساب</th>
                    <th className="py-2">اسم الحساب</th>
                    <th className="py-2">المستوى</th>
                    <th className="py-2">حركة مدين</th>
                    <th className="py-2">حركة دائن</th>
                    <th className="py-2">رصيد مدين</th>
                    <th className="py-2">رصيد دائن</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {tb.rows.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => void openAccountDrilldown(r.code, r.nameAr)}
                      className={`cursor-pointer hover:bg-emerald-50/50 dark:hover:bg-slate-800/70 transition-colors ${r.level <= 2 ? "font-extrabold bg-slate-50/70 dark:bg-slate-800/50" : ""
                        }`}
                    >
                      <td className="py-2 font-mono text-sky-700 underline decoration-dotted">{r.code}</td>
                      <td className="py-2" style={{ paddingInlineStart: `${(r.level - 1) * 12}px` }}>
                        {r.nameAr}
                      </td>
                      <td className="py-2">
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold">
                          الجيل {r.level}
                        </span>
                      </td>
                      <td className="py-2 font-mono"><bdi dir="ltr">{fmtNum(r.totalDebit)}</bdi></td>
                      <td className="py-2 font-mono"><bdi dir="ltr">{fmtNum(r.totalCredit)}</bdi></td>
                      <td className="py-2 font-mono text-emerald-700 font-bold">
                        {r.netDebit > 0 ? <bdi dir="ltr">{fmtNum(r.netDebit)}</bdi> : "—"}
                      </td>
                      <td className="py-2 font-mono text-indigo-700 font-bold">
                        {r.netCredit > 0 ? <bdi dir="ltr">{fmtNum(r.netCredit)}</bdi> : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 2. PROFIT & LOSS */}
        {!loading && reportTab === "pl" && pl && (
          <div className="space-y-5 text-xs">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">إجمالي الإيرادات</div>
                <div className="text-lg font-black text-emerald-600"><bdi dir="ltr">{fmtAmt(pl.totalRevenue)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">تكلفة الإنتاج والعمالة (COGS)</div>
                <div className="text-lg font-black text-amber-600"><bdi dir="ltr">{fmtAmt(pl.totalCogs)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">المصروفات التشغيلية والإدارية والأخرى</div>
                <div className="text-lg font-black text-rose-600">
                  <bdi dir="ltr">{fmtAmt(pl.totalOperatingExpenses + (pl.totalOtherExpenses ?? pl.totalAdminExpenses))} {displayCurrencyCode}</bdi>
                </div>
              </div>
              <div className="p-4 rounded-xl border space-y-1 bg-emerald-50/40 dark:bg-emerald-950/20">
                <div className="text-slate-500 font-bold">صافي الربح التشغيلي</div>
                <div className={`text-lg font-black ${pl.netProfit >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                  <bdi dir="ltr">{fmtAmt(pl.netProfit)} {displayCurrencyCode}</bdi>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="p-4 rounded-2xl border space-y-2">
                <h4 className="font-extrabold text-sm border-b pb-2 text-emerald-700 flex justify-between">
                  <span>بنود الإيرادات (Revenue)</span>
                  {pl.comparative && <span className="text-[11px] text-slate-500">مقابل المقارنة</span>}
                </h4>
                {pl.revenueLines.map((l) => {
                  const cmp = pl.comparative?.revenueLines.find((c) => c.code === l.code)?.balance ?? 0;
                  return (
                    <div
                      key={l.code}
                      onClick={() => void openAccountDrilldown(l.code, l.nameAr)}
                      className="flex justify-between py-1 border-b border-dashed cursor-pointer hover:bg-emerald-50/40"
                    >
                      <span>
                        <strong className="font-mono text-sky-700 underline decoration-dotted">{l.code}</strong> {l.nameAr}
                      </span>
                      <span className="font-bold">
                        <bdi dir="ltr">{fmtAmt(l.balance)} {displayCurrencyCode}</bdi>
                        {pl.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(cmp)}</bdi>)</span>}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="p-4 rounded-2xl border space-y-2">
                <h4 className="font-extrabold text-sm border-b pb-2 text-rose-700 flex justify-between">
                  <span>بنود التكاليف والمصروفات (Costs &amp; Expenses)</span>
                  {pl.comparative && <span className="text-[11px] text-slate-500">مقابل المقارنة</span>}
                </h4>
                {[...pl.cogsLines, ...pl.operatingExpenseLines, ...(pl.otherExpenseLines ?? pl.adminExpenseLines)].map((l) => {
                  const cmpLines = pl.comparative
                    ? [
                      ...pl.comparative.cogsLines,
                      ...pl.comparative.operatingExpenseLines,
                      ...(pl.comparative.otherExpenseLines ?? pl.comparative.adminExpenseLines),
                    ]
                    : [];
                  const cmp = cmpLines.find((c) => c.code === l.code)?.balance ?? 0;
                  return (
                    <div
                      key={l.code}
                      onClick={() => void openAccountDrilldown(l.code, l.nameAr)}
                      className="flex justify-between py-1 border-b border-dashed cursor-pointer hover:bg-rose-50/40"
                    >
                      <span>
                        <strong className="font-mono text-sky-700 underline decoration-dotted">{l.code}</strong> {l.nameAr}
                      </span>
                      <span className="font-bold">
                        <bdi dir="ltr">{fmtAmt(l.balance)} {displayCurrencyCode}</bdi>
                        {pl.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(cmp)}</bdi>)</span>}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* 3. BALANCE SHEET */}
        {!loading && reportTab === "bs" && bs && (
          <div className="space-y-4 text-xs">
            <div
              className={`p-3 rounded-xl border font-extrabold flex items-center justify-between ${bs.isBalanced ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-rose-50 border-rose-200 text-rose-800"
                }`}
            >
              <span className="flex items-center gap-1.5">
                <Scale className="w-4 h-4" />
                <span>
                  {bs.isBalanced
                    ? "المعادلة المحاسبية متحققة: الأصول = الالتزامات + حقوق الملكية"
                    : "تنبيه: اختلال في معادلة الميزانية"}
                </span>
              </span>
              <span className="font-mono">
                Assets: <bdi dir="ltr">{fmtNum(bs.totalAssets)}</bdi> = L+E: <bdi dir="ltr">{fmtNum(bs.liabilitiesPlusEquity)}</bdi>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="p-4 rounded-2xl border space-y-2">
                <h4 className="font-extrabold text-sm border-b pb-2 text-emerald-700">
                  الأصول (Assets) — الإجمالي: <bdi dir="ltr">{fmtAmt(bs.totalAssets)} {displayCurrencyCode}</bdi>
                  {bs.comparative && (
                    <span className="text-[11px] text-slate-500 mr-2">
                      (مقارنة: <bdi dir="ltr">{fmtAmt(bs.comparative.totalAssets)}</bdi>)
                    </span>
                  )}
                </h4>
                {bs.assetLines.map((a) => {
                  const cmp = bs.comparative?.assetLines.find((c) => c.code === a.code)?.balance ?? 0;
                  return (
                    <div
                      key={a.code}
                      onClick={() => void openAccountDrilldown(a.code, a.nameAr)}
                      className="flex justify-between py-1 border-b border-dashed cursor-pointer hover:bg-emerald-50/40"
                    >
                      <span>
                        <strong className="font-mono text-sky-700 underline decoration-dotted">{a.code}</strong> {a.nameAr}
                      </span>
                      <span className="font-bold">
                        <bdi dir="ltr">{fmtAmt(a.balance)} {displayCurrencyCode}</bdi>
                        {bs.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(cmp)}</bdi>)</span>}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="p-4 rounded-2xl border space-y-3">
                <div className="space-y-2">
                  <h4 className="font-extrabold text-sm border-b pb-2 text-amber-700">
                    الالتزامات (Liabilities) — <bdi dir="ltr">{fmtAmt(bs.totalLiabilities)} {displayCurrencyCode}</bdi>
                    {bs.comparative && (
                      <span className="text-[11px] text-slate-500 mr-2">
                        (مقارنة: <bdi dir="ltr">{fmtAmt(bs.comparative.totalLiabilities)}</bdi>)
                      </span>
                    )}
                  </h4>
                  {bs.liabilityLines.map((l) => {
                    const cmp = bs.comparative?.liabilityLines.find((c) => c.code === l.code)?.balance ?? 0;
                    return (
                      <div
                        key={l.code}
                        onClick={() => void openAccountDrilldown(l.code, l.nameAr)}
                        className="flex justify-between py-1 border-b border-dashed cursor-pointer hover:bg-amber-50/40"
                      >
                        <span>
                          <strong className="font-mono text-sky-700 underline decoration-dotted">{l.code}</strong> {l.nameAr}
                        </span>
                        <span className="font-bold">
                          <bdi dir="ltr">{fmtAmt(l.balance)} {displayCurrencyCode}</bdi>
                          {bs.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(cmp)}</bdi>)</span>}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="space-y-2 pt-2">
                  <h4 className="font-extrabold text-sm border-b pb-2 text-indigo-700">
                    حقوق الملكية (Equity) — <bdi dir="ltr">{fmtAmt(bs.totalEquity)} {displayCurrencyCode}</bdi>
                    {bs.comparative && (
                      <span className="text-[11px] text-slate-500 mr-2">
                        (مقارنة: <bdi dir="ltr">{fmtAmt(bs.comparative.totalEquity)}</bdi>)
                      </span>
                    )}
                  </h4>
                  {bs.equityLines.map((eq) => {
                    const cmp = bs.comparative?.equityLines.find((c) => c.code === eq.code)?.balance ?? 0;
                    return (
                      <div
                        key={eq.code}
                        onClick={() => void openAccountDrilldown(eq.code, eq.nameAr)}
                        className="flex justify-between py-1 border-b border-dashed cursor-pointer hover:bg-indigo-50/40"
                      >
                        <span>
                          <strong className="font-mono text-sky-700 underline decoration-dotted">{eq.code}</strong> {eq.nameAr}
                        </span>
                        <span className="font-bold">
                          <bdi dir="ltr">{fmtAmt(eq.balance)} {displayCurrencyCode}</bdi>
                          {bs.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(cmp)}</bdi>)</span>}
                        </span>
                      </div>
                    );
                  })}
                  <div className="flex justify-between py-1 border-b border-dashed text-emerald-700 font-bold">
                    <span>
                      <strong className="font-mono">313101</strong> صافي نتيجة العام المالي الجاري
                    </span>
                    <span>
                      <bdi dir="ltr">{fmtAmt(bs.currentYearNetProfit)} {displayCurrencyCode}</bdi>
                      {bs.comparative && (
                        <span className="text-[11px] text-slate-500 mr-2">
                          (<bdi dir="ltr">{fmtAmt(bs.comparative.currentYearNetProfit)}</bdi>)
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 4. BUDGET VS ACTUAL */}
        {!loading && reportTab === "budget" && pl && (
          <div className="space-y-5 text-xs">
            {budgetChartData && (
              <div className="h-72 p-3 rounded-2xl border">
                <Bar data={budgetChartData} options={{ responsive: true, maintainAspectRatio: false }} />
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="border-b text-slate-500">
                    <th className="py-2">الرمز</th>
                    <th className="py-2">المشروع</th>
                    <th className="py-2">الموازنة التقديرية</th>
                    <th className="py-2">التكاليف الفعلية</th>
                    <th className="py-2">الانحراف (Variance)</th>
                    <th className="py-2">نسبة الاستهلاك</th>
                    <th className="py-2">الإيرادات</th>
                    <th className="py-2">صافي الربح</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {pl.projectBreakdown.map((p) => (
                    <tr key={p.projectId}>
                      <td className="py-2.5 font-mono font-bold">{p.code}</td>
                      <td className="py-2.5 font-extrabold">{p.nameAr}</td>
                      <td className="py-2.5 font-mono"><bdi dir="ltr">{fmtNum(p.budgetTotal)}</bdi></td>
                      <td className="py-2.5 font-mono text-amber-700 font-bold"><bdi dir="ltr">{fmtNum(p.actualCost)}</bdi></td>
                      <td className={`py-2.5 font-mono font-bold ${p.isOverBudget ? "text-rose-600" : "text-emerald-600"}`}>
                        <bdi dir="ltr">{fmtNum(p.variance)}</bdi>
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold ${p.isOverBudget ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                            }`}
                        >
                          <bdi dir="ltr">{p.utilizationPct.toFixed(1)}%</bdi>
                        </span>
                      </td>
                      <td className="py-2.5 font-mono text-emerald-700 font-bold"><bdi dir="ltr">{fmtNum(p.revenue)}</bdi></td>
                      <td className="py-2.5 font-mono font-extrabold"><bdi dir="ltr">{fmtNum(p.netProfit)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Sub-Projects / Cost Centers Breakdown */}
            {pl.subProjectBreakdown && pl.subProjectBreakdown.length > 0 && (
              <div className="pt-6 border-t border-slate-200">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-black text-slate-800">
                    تحليل القطاعات والمشاريع الفرعية ومراكز التكلفة (Sub-Projects & Cost Centers)
                  </h4>
                  <span className="text-xs text-slate-500 font-mono">
                    {pl.subProjectBreakdown.length} قطاعات فرعية
                  </span>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-start border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2.5 px-3">رمز القطاع</th>
                        <th className="py-2.5 px-3">القطاع الفرعي</th>
                        <th className="py-2.5 px-3">المشروع الأب</th>
                        <th className="py-2.5 px-3">الموازنة التقديرية</th>
                        <th className="py-2.5 px-3">المصروف الفعلي</th>
                        <th className="py-2.5 px-3">الانحراف (Variance)</th>
                        <th className="py-2.5 px-3">نسبة الاستهلاك</th>
                        <th className="py-2.5 px-3">الإيرادات</th>
                        <th className="py-2.5 px-3">صافي الربح</th>
                        <th className="py-2.5 px-3">هامش الربح %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {pl.subProjectBreakdown.map((sp) => {
                        const budget = sp.budgetTotal ?? sp.budget ?? 0;
                        const marginPct =
                          sp.revenue > 0 ? (sp.netProfit / sp.revenue) * 100 : 0;
                        return (
                          <tr key={sp.subProjectId} className="hover:bg-slate-50/70 transition-colors">
                            <td className="py-2.5 px-3 font-mono font-bold text-sky-700">{sp.code}</td>
                            <td className="py-2.5 px-3 font-bold text-slate-900">{sp.nameAr}</td>
                            <td className="py-2.5 px-3 text-slate-600">
                              <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded ml-1">
                                {sp.projectCode}
                              </span>
                              {sp.projectNameAr}
                            </td>
                            <td className="py-2.5 px-3 font-mono"><bdi dir="ltr">{fmtNum(budget)}</bdi></td>
                            <td className="py-2.5 px-3 font-mono text-amber-700 font-bold"><bdi dir="ltr">{fmtNum(sp.actualCost)}</bdi></td>
                            <td className={`py-2.5 px-3 font-mono font-bold ${sp.isOverBudget ? "text-rose-600" : "text-emerald-600"}`}>
                              <bdi dir="ltr">{fmtNum(sp.variance)}</bdi>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-full font-bold text-[11px] ${sp.isOverBudget ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                                  }`}
                              >
                                <bdi dir="ltr">{sp.utilizationPct.toFixed(1)}%</bdi>
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-emerald-700 font-bold"><bdi dir="ltr">{fmtNum(sp.revenue)}</bdi></td>
                            <td className={`py-2.5 px-3 font-mono font-extrabold ${sp.netProfit >= 0 ? "text-slate-900" : "text-rose-600"}`}>
                              <bdi dir="ltr">{fmtNum(sp.netProfit)}</bdi>
                            </td>
                            <td className={`py-2.5 px-3 font-mono font-bold text-xs ${marginPct >= 0 ? "text-emerald-700" : "text-rose-600"}`}>
                              <bdi dir="ltr">{marginPct.toFixed(1)}%</bdi>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <GlBudgetsSubPanel onToast={onToast} />
          </div>
        )}

        {/* 6. CASH FLOW STATEMENT (IAS 7) */}
        {!loading && reportTab === "cf" && cf && (
          <div className="space-y-4 text-xs" dir="rtl">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">التدفق التشغيلي (غير مباشر)</div>
                <div className="text-lg font-black text-emerald-700">
                  <bdi dir="ltr">{fmtAmt(cf.indirectMethod.operatingCashFlow)} {displayCurrencyCode}</bdi>
                  {cf.comparative && (
                    <span className="text-[11px] text-slate-500 mr-2">
                      (<bdi dir="ltr">{fmtAmt(cf.comparative.indirectMethod.operatingCashFlow)}</bdi>)
                    </span>
                  )}
                </div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">الرصيد النقدي الافتتاحي → الختامي</div>
                <div className="text-sm font-black"><bdi dir="ltr">{fmtAmt(cf.reconciliation.openingCashBalance)} → {fmtAmt(cf.reconciliation.closingCashBalance)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">صافي التغير النقدي</div>
                <div className="text-lg font-black text-sky-700">
                  <bdi dir="ltr">{fmtAmt(cf.indirectMethod.netChangeInCash)} {displayCurrencyCode}</bdi>
                  {cf.comparative && (
                    <span className="text-[11px] text-slate-500 mr-2">
                      (<bdi dir="ltr">{fmtAmt(cf.comparative.indirectMethod.netChangeInCash)}</bdi>)
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl border space-y-2">
                <h4 className="font-extrabold border-b pb-2">الطريقة غير المباشرة (Indirect Method)</h4>
                <div className="flex justify-between py-1"><span>صافي الربح</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.netProfit)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>الاستهلاك والإهلاك (غير نقدي)</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.adjustments.depreciationAndAmortization ?? 0)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>تسوية أرباح / خسائر استبعاد الأصول</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.adjustments.disposalGainLossAdjustment ?? 0)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>التغير في المدينين والأرصدة المدينة</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.adjustments.changeInReceivables)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>التغير في المخزون</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.adjustments.changeInInventory)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>التغير في الدائنين</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.adjustments.changeInPayables)}</bdi></strong></div>
                <div className="flex justify-between py-1 border-t font-bold"><span>الأنشطة الاستثمارية</span><span className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.investingCashFlow)}</bdi></span></div>
                <div className="flex justify-between py-1"><span>الأنشطة التمويلية</span><span className="font-mono"><bdi dir="ltr">{fmtNum(cf.indirectMethod.financingCashFlow)}</bdi></span></div>
              </div>
              <div className="p-4 rounded-2xl border space-y-2">
                <h4 className="font-extrabold border-b pb-2">الطريقة المباشرة (Direct Method)</h4>
                <div className="flex justify-between py-1"><span>متحصلات نقدية من العملاء</span><strong className="font-mono text-emerald-700"><bdi dir="ltr">{fmtNum(cf.directMethod.cashReceiptsFromCustomers)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>مدفوعات للموردين والمصروفات</span><strong className="font-mono text-rose-700"><bdi dir="ltr">{fmtNum(cf.directMethod.cashPaidToSuppliersAndExpenses)}</bdi></strong></div>
                <div className="flex justify-between py-1"><span>مدفوعات لأجور العمالة</span><strong className="font-mono text-rose-700"><bdi dir="ltr">{fmtNum(cf.directMethod.cashPaidToEmployees)}</bdi></strong></div>
                <div className="flex justify-between py-1 border-t font-black"><span>صافي النقد التشغيلي المباشر</span><span className="font-mono"><bdi dir="ltr">{fmtNum(cf.directMethod.operatingCashFlow)}</bdi></span></div>
              </div>
            </div>
          </div>
        )}

        {/* 7. STATEMENT OF CHANGES IN EQUITY */}
        {!loading && reportTab === "equity" && equityStmt && (
          <div className="p-4 rounded-2xl border space-y-2 text-xs" dir="rtl">
            <h4 className="font-extrabold text-sm border-b pb-2">قائمة التغيرات في حقوق الملكية (Statement of Changes in Equity)</h4>
            <div className="flex justify-between py-1.5"><span>رصيد حقوق الملكية في بداية الفترة</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(equityStmt.openingEquity)} YER</bdi></strong></div>
            <div className="flex justify-between py-1.5"><span>إضافات / حركات رأس المال والاحتياطيات</span><strong className="font-mono"><bdi dir="ltr">{fmtNum(equityStmt.capitalAndReserveMovements)} YER</bdi></strong></div>
            <div className="flex justify-between py-1.5"><span>صافي ربح (خسارة) الفترة</span><strong className="font-mono text-emerald-700"><bdi dir="ltr">{fmtNum(equityStmt.netProfitForPeriod)} YER</bdi></strong></div>
            <div className="flex justify-between py-2 border-t font-black text-sm"><span>إجمالي حقوق الملكية في نهاية الفترة</span><span className="font-mono"><bdi dir="ltr">{fmtNum(equityStmt.closingEquity)} YER</bdi></span></div>
          </div>
        )}

        {/* 8. AR / AP AGING REPORT */}
        {!loading && reportTab === "aging" && agingReport && (
          <div className="space-y-3 text-xs" dir="rtl">
            <div className="flex gap-2">
              <button onClick={() => setAgingType("AR")} className={`px-3 py-1.5 rounded-xl font-bold ${agingType === "AR" ? "accent-bg" : "border border-slate-300"}`}>أعمار ذمم العملاء (AR)</button>
              <button onClick={() => setAgingType("AP")} className={`px-3 py-1.5 rounded-xl font-bold ${agingType === "AP" ? "accent-bg" : "border border-slate-300"}`}>أعمار ذمم الموردين (AP)</button>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-start">
                <thead className="bg-slate-50 font-extrabold border-b">
                  <tr>
                    <th className="p-2.5">الطرف</th>
                    <th className="p-2.5">جاري (Current)</th>
                    <th className="p-2.5">1-30 يوم</th>
                    <th className="p-2.5">31-60 يوم</th>
                    <th className="p-2.5">61-90 يوم</th>
                    <th className="p-2.5">+90 يوم</th>
                    <th className="p-2.5">الإجمالي المفتوح</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {agingReport.rows.map((r) => (
                    <tr key={r.partyId}>
                      <td className="p-2.5 font-bold">{r.partyCode} • {r.partyName}</td>
                      <td className="p-2.5 font-mono"><bdi dir="ltr">{fmtNum(r.current)}</bdi></td>
                      <td className="p-2.5 font-mono"><bdi dir="ltr">{fmtNum(r.days1_30)}</bdi></td>
                      <td className="p-2.5 font-mono"><bdi dir="ltr">{fmtNum(r.days31_60)}</bdi></td>
                      <td className="p-2.5 font-mono"><bdi dir="ltr">{fmtNum(r.days61_90)}</bdi></td>
                      <td className="p-2.5 font-mono text-rose-700 font-bold"><bdi dir="ltr">{fmtNum(r.days90Plus)}</bdi></td>
                      <td className="p-2.5 font-mono font-black"><bdi dir="ltr">{fmtNum(r.totalOpen)}</bdi></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 9. CUSTOMER / VENDOR / ACCOUNT STATEMENTS */}
        {!loading && reportTab === "statements" && (
          <div className="space-y-3 text-xs" dir="rtl">
            <div className="flex flex-wrap gap-2">
              <select id={`${formUid}-f12`} name="select_field_12" aria-label="اختيار قيمة" value={stmtType} onChange={(e) => { setStmtType(e.target.value as "CUSTOMER" | "VENDOR" | "ACCOUNT"); setStmtEntityId(""); setStatement(null); }} className="rounded-xl border px-3 py-2 font-bold">
                <option value="CUSTOMER">كشف حساب عميل (Customer)</option>
                <option value="VENDOR">كشف حساب مورد (Vendor)</option>
                <option value="ACCOUNT">كشف حساب أستاذ عام (GL Account)</option>
              </select>
              <select id={`${formUid}-f13`} name="select_field_13" aria-label="اختيار قيمة" value={stmtEntityId} onChange={(e) => { const nextId = e.target.value; setStmtEntityId(nextId); if (!nextId) setStatement(null); }} className="rounded-xl border px-3 py-2 font-bold min-w-[220px]">
                <option value="">-- اختر الحساب --</option>
                {(stmtType === "CUSTOMER" ? stmtOptions.customers : stmtType === "VENDOR" ? stmtOptions.vendors : stmtOptions.accounts).map((o) => (
                  <option key={o.id} value={o.id}>{o.code} • {o.nameAr}</option>
                ))}
              </select>
            </div>
            {stmtEntityId && statement && (
              <div className="overflow-x-auto rounded-xl border border-slate-200 p-3 space-y-2">
                <div className="flex justify-between font-bold">
                  <span>{statement.code} — {statement.titleAr}</span>
                  <span>الرصيد الافتتاحي: <bdi dir="ltr">{fmtNum(statement.openingBalance)}</bdi> | الختامي: <bdi dir="ltr">{fmtNum(statement.closingBalance)} YER</bdi></span>
                </div>
                <table className="w-full text-start">
                  <thead className="bg-slate-50 border-b font-extrabold">
                    <tr><th className="p-2">التاريخ</th><th className="p-2">القيد</th><th className="p-2">البيان</th><th className="p-2">مدين</th><th className="p-2">دائن</th><th className="p-2">الرصيد التراكمي</th></tr>
                  </thead>
                  <tbody className="divide-y">
                    {statement.rows.map((r) => (
                      <tr key={r.lineId}>
                        <td className="p-2 font-mono">{r.date.slice(0, 10)}</td>
                        <td className="p-2 font-mono">{r.entryNumber}</td>
                        <td className="p-2">{r.memo}</td>
                        <td className="p-2 font-mono text-emerald-700"><bdi dir="ltr">{fmtNum(r.debitBase)}</bdi></td>
                        <td className="p-2 font-mono text-rose-700"><bdi dir="ltr">{fmtNum(r.creditBase)}</bdi></td>
                        <td className="p-2 font-mono font-black"><bdi dir="ltr">{fmtNum(r.runningBalance)}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* 10. TAX SUMMARY (VAT & WHT) */}
        {!loading && reportTab === "tax" && taxSummary && (
          <div className="space-y-3 text-xs" dir="rtl">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">ضريبة المخرجات المستحقة (Output VAT 214101)</div>
                <div className="text-lg font-black text-rose-700">
                  <bdi dir="ltr">{fmtAmt(taxSummary.outputVat)} {displayCurrencyCode}</bdi>
                  {taxSummary.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(taxSummary.comparative.outputVat)}</bdi>)</span>}
                </div>
                <div className="text-[11px] text-slate-400">وعاء المبيعات الخاضع: <bdi dir="ltr">{fmtAmt(taxSummary.taxableSalesBase)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">ضريبة المدخلات القابلة للخصم (Input VAT 114301)</div>
                <div className="text-lg font-black text-emerald-700">
                  <bdi dir="ltr">{fmtAmt(taxSummary.inputVat)} {displayCurrencyCode}</bdi>
                  {taxSummary.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(taxSummary.comparative.inputVat)}</bdi>)</span>}
                </div>
                <div className="text-[11px] text-slate-400">وعاء المشتريات والمصاريف: <bdi dir="ltr">{fmtAmt(taxSummary.taxablePurchasesBase)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">ضريبة استقطاع من المنبع (WHT Receivable 114401)</div>
                <div className="text-lg font-black text-sky-700">
                  <bdi dir="ltr">{fmtAmt(taxSummary.whtReceivable ?? 0)} {displayCurrencyCode}</bdi>
                  {taxSummary.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(taxSummary.comparative.whtReceivable ?? 0)}</bdi>)</span>}
                </div>
                <div className="text-[11px] text-slate-400">رصيد دائن مستقطع لدى العملاء</div>
              </div>
              <div className="p-4 rounded-xl border space-y-1">
                <div className="text-slate-500 font-bold">صافي الضريبة واجبة السداد | استقطاع الموردين (214201)</div>
                <div className="text-lg font-black text-indigo-700">
                  <bdi dir="ltr">{fmtAmt(taxSummary.netVatPayable)} | WHT: {fmtAmt(taxSummary.whtPayable)} {displayCurrencyCode}</bdi>
                  {taxSummary.comparative && <span className="text-[11px] text-slate-500 mr-2">(<bdi dir="ltr">{fmtAmt(taxSummary.comparative.netVatPayable)}</bdi>)</span>}
                </div>
                <div className="text-[11px] text-slate-400">
                  إجمالي الفواتير المرحلة: <bdi dir="ltr">{fmtAmt(taxSummary.totalOutputInvoices ?? 0)}</bdi> | المشتريات: <bdi dir="ltr">{fmtAmt((taxSummary.totalInputBills ?? 0) + (taxSummary.totalInputExpenses ?? 0))}</bdi>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 11. FINANCIAL RATIOS */}
        {!loading && reportTab === "ratios" && ratios && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs" dir="rtl">
            <div className="p-4 rounded-xl border">
              <div className="text-slate-500 font-bold">نسبة التداول (Current Ratio)</div>
              <div className="text-lg font-black">
                {ratios.liquidity.currentRatio.toFixed(2)}x
                {ratios.comparative && <span className="text-xs text-slate-500 mr-2">({ratios.comparative.liquidity.currentRatio.toFixed(2)}x)</span>}
              </div>
            </div>
            <div className="p-4 rounded-xl border">
              <div className="text-slate-500 font-bold">السيولة السريعة (Quick Ratio)</div>
              <div className="text-lg font-black">
                {ratios.liquidity.quickRatio.toFixed(2)}x
                {ratios.comparative && <span className="text-xs text-slate-500 mr-2">({ratios.comparative.liquidity.quickRatio.toFixed(2)}x)</span>}
              </div>
            </div>
            <div className="p-4 rounded-xl border">
              <div className="text-slate-500 font-bold">هامش الربح الإجمالي / الصافي</div>
              <div className="text-lg font-black text-emerald-700">
                {ratios.profitability.grossMarginPct.toFixed(1)}% / {ratios.profitability.netMarginPct.toFixed(1)}%
                {ratios.comparative && (
                  <span className="text-xs text-slate-500 block">
                    (مقارنة: {ratios.comparative.profitability.grossMarginPct.toFixed(1)}% / {ratios.comparative.profitability.netMarginPct.toFixed(1)}%)
                  </span>
                )}
              </div>
            </div>
            <div className="p-4 rounded-xl border">
              <div className="text-slate-500 font-bold">أيام التحصيل DSO / السداد DPO</div>
              <div className="text-lg font-black">
                {ratios.efficiency.arDaysDso.toFixed(0)} / {ratios.efficiency.apDaysDpo.toFixed(0)} يوم
                {ratios.comparative && (
                  <span className="text-xs text-slate-500 block">
                    (مقارنة: {ratios.comparative.efficiency.arDaysDso.toFixed(0)} / {ratios.comparative.efficiency.apDaysDpo.toFixed(0)} يوم)
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 12. STATUTORY DISCLOSURE NOTES */}
        {!loading && reportTab === "disclosures" && (
          <div className="space-y-3 text-xs" dir="rtl">
            {disclosures.length === 0 ? (
              <div className="py-8 text-center text-slate-500">لا توجد إيضاحات متاحة حالياً.</div>
            ) : (
              disclosures.map((note) => (
                <div key={note.number} className="p-4 rounded-2xl border space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                    <div className="font-extrabold text-sm">
                      إيضاح ({note.number}): {note.titleAr}
                    </div>
                    <span className="text-[11px] font-mono text-slate-500">{note.titleEn}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{note.summaryAr}</p>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1">
                    {Object.entries(note.metrics).map(([k, v]) => (
                      <div key={k} className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border">
                        <div className="text-[10px] text-slate-500 font-mono">{k}</div>
                        <div className="font-mono font-bold text-xs">
                          <bdi dir="ltr">{typeof v === "number" ? fmtNum(v) : String(v)}</bdi>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* 13. FIXED ASSETS & DEPRECIATION */}
        {!loading && reportTab === "assets" && (
          <div className="space-y-4 text-xs" dir="rtl">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl border">
                <div className="text-slate-500 font-bold">إجمالي التكلفة التاريخية (النشطة)</div>
                <div className="text-base font-black"><bdi dir="ltr">{fmtAmt(fixedAssetsData?.totals.totalCost ?? 0)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-3.5 rounded-xl border">
                <div className="text-slate-500 font-bold">مجمع الإهلاك المتراكم (122101)</div>
                <div className="text-base font-black text-amber-700"><bdi dir="ltr">{fmtAmt(fixedAssetsData?.totals.totalAccumulated ?? 0)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-3.5 rounded-xl border">
                <div className="text-slate-500 font-bold">صافي القيمة الدفترية (NBV)</div>
                <div className="text-base font-black text-emerald-700"><bdi dir="ltr">{fmtAmt(fixedAssetsData?.totals.totalNetBookValue ?? 0)} {displayCurrencyCode}</bdi></div>
              </div>
              <div className="p-3.5 rounded-xl border">
                <div className="text-slate-500 font-bold">عدد الأصول النشطة</div>
                <div className="text-base font-black">{fixedAssetsData?.totals.activeCount ?? 0}</div>
              </div>
            </div>

            {assetsEditable && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <form onSubmit={handleRegisterFixedAsset} className="p-4 rounded-2xl border space-y-2.5">
                  <h4 className="font-extrabold text-sm">إضافة أصل ثابت جديد (Register Asset)</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input id={`${formUid}-f14`} name="text_field_14" aria-label="اسم الأصل (مثال: رافعة مستودع)"
                      type="text"
                      value={newAssetNameAr}
                      onChange={(e) => setNewAssetNameAr(e.target.value)}
                      placeholder="اسم الأصل (مثال: رافعة مستودع)"
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                    />
                    <select id={`${formUid}-f15`} name="select_field_15" aria-label="تصنيف الأصل"
                      value={newAssetCategory}
                      onChange={(e) => setNewAssetCategory(e.target.value)}
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                    >
                      <option value="EQUIPMENT">معدات وتجهيزات (121201)</option>
                      <option value="FLEET_VEHICLE">سيارات ومركبات نقل (121301)</option>
                      <option value="WAREHOUSE_BUILDING">مستودعات ومباني (121101)</option>
                    </select>
                    <input id={`${formUid}-f16`} name="number_field_16" aria-label="تكلفة الشراء (YER)"
                      type="number"
                      value={newAssetCost}
                      onChange={(e) => setNewAssetCost(e.target.value)}
                      placeholder="تكلفة الشراء (YER)"
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono"
                    />
                    <input id={`${formUid}-f17`} name="number_field_17" aria-label="العمر الإنتاجي بالأشهر (60)"
                      type="number"
                      value={newAssetLifeMonths}
                      onChange={(e) => setNewAssetLifeMonths(e.target.value)}
                      placeholder="العمر الإنتاجي بالأشهر (60)"
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono"
                    />
                    <select
                      id={`${formUid}-asset-funding`}
                      name="asset_funding_source"
                      aria-label="مصدر التمويل"
                      value={newAssetFundingSource}
                      onChange={(e) => setNewAssetFundingSource(e.target.value as "OPENING_CAPITAL" | "TREASURY" | "VENDOR_AP")}
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                    >
                      <option value="OPENING_CAPITAL">رأس مال افتتاحي (311101)</option>
                      <option value="TREASURY">صرف من خزينة / بنك</option>
                      <option value="VENDOR_AP">شراء آجل من مورد (AP 2111xx)</option>
                    </select>
                    {newAssetFundingSource === "TREASURY" && (
                      <select
                        id={`${formUid}-asset-treasury`}
                        name="asset_treasury_id"
                        aria-label="اختر الخزينة"
                        value={newAssetTreasuryId}
                        onChange={(e) => setNewAssetTreasuryId(e.target.value)}
                        className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                      >
                        <option value="">الخزينة الافتراضية</option>
                        {treasuryOptions.map((t) => (
                          <option key={t.id} value={t.id}>{t.nameAr} ({t.currency || "YER"})</option>
                        ))}
                      </select>
                    )}
                    {newAssetFundingSource === "VENDOR_AP" && (
                      <select
                        id={`${formUid}-asset-vendor`}
                        name="asset_vendor_id"
                        aria-label="اختر المورد"
                        value={newAssetVendorId}
                        onChange={(e) => setNewAssetVendorId(e.target.value)}
                        className="rounded-xl border border-slate-300 bg-transparent px-3 py-2"
                      >
                        <option value="">-- اختر المورد --</option>
                        {stmtOptions.vendors.map((v) => (
                          <option key={v.id} value={v.id}>{v.code} • {v.nameAr}</option>
                        ))}
                      </select>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={assetBusy}
                    className="px-4 py-2 rounded-xl accent-bg font-bold disabled:opacity-50"
                  >
                    + إثبات الأصل الثابت بالقيد المحاسبي
                  </button>
                </form>

                <div className="p-4 rounded-2xl border space-y-2.5 flex flex-col justify-between">
                  <div>
                    <h4 className="font-extrabold text-sm">ترحيل الإهلاك الشهري (Run Monthly Depreciation)</h4>
                    <p className="text-[11px] text-slate-500 mt-1">
                      يتم احتساب الإهلاك الشهري بطريقة القسط الثابت (مع التناسب التلقائي للشهر الأول) ومنع التكرار لنفس الفترة.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input id={`${formUid}-f18`} name="month_field_18" aria-label="حقل إدخال"
                      type="month"
                      value={deprPeriodCode}
                      onChange={(e) => setDeprPeriodCode(e.target.value)}
                      className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono"
                    />
                    <button
                      type="button"
                      disabled={assetBusy}
                      onClick={handleRunDepreciation}
                      className="px-4 py-2 rounded-xl accent-bg font-bold disabled:opacity-50"
                    >
                      ترحيل إهلاك الفترة ({deprPeriodCode})
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-start text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 font-extrabold">
                  <tr>
                    <th className="p-2.5">الرمز</th>
                    <th className="p-2.5">الأصل</th>
                    <th className="p-2.5">التصنيف</th>
                    <th className="p-2.5">تاريخ الاقتناء</th>
                    <th className="p-2.5">التكلفة</th>
                    <th className="p-2.5">مجمع الإهلاك</th>
                    <th className="p-2.5">القيمة الدفترية</th>
                    <th className="p-2.5">الحالة</th>
                    <th className="p-2.5 no-print">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(fixedAssetsData?.assets || []).length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-slate-500">
                        لا توجد أصول ثابتة مسجلة حالياً.
                      </td>
                    </tr>
                  ) : (
                    (fixedAssetsData?.assets || []).map((a) => (
                      <tr key={a.id}>
                        <td className="p-2.5 font-mono font-bold">{a.assetCode}</td>
                        <td className="p-2.5 font-bold">{a.nameAr}</td>
                        <td className="p-2.5 font-mono text-[11px]">{a.category}</td>
                        <td className="p-2.5 font-mono">{formatIsoToDmy(a.acquisitionDate)}</td>
                        <td className="p-2.5 font-mono"><bdi dir="ltr">{fmtAmt(Number(a.acquisitionCost))}</bdi></td>
                        <td className="p-2.5 font-mono text-amber-700"><bdi dir="ltr">{fmtAmt(Number(a.accumulatedDepreciation))}</bdi></td>
                        <td className="p-2.5 font-mono text-emerald-700 font-bold"><bdi dir="ltr">{fmtAmt(Number(a.netBookValue))}</bdi></td>
                        <td className="p-2.5 font-mono font-bold">{a.status}</td>
                        <td className="p-2.5 no-print">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenAssetSchedule(a)}
                              className="px-2 py-1 rounded-lg border border-sky-300 text-sky-700 font-bold hover:bg-sky-50"
                            >
                              جدول الإهلاك
                            </button>
                            {assetsEditable && a.status !== "DISPOSED" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDisposalTarget(a);
                                  setDisposalDate(new Date().toISOString().slice(0, 10));
                                  setDisposalProceeds("0");
                                }}
                                className="px-2 py-1 rounded-lg border border-rose-300 text-rose-700 font-bold hover:bg-rose-50"
                              >
                                استبعاد / بيع
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {schedulePreview && (
              <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" dir="rtl">
                <div className="card-surface bg-white dark:bg-slate-900 rounded-2xl max-w-2xl w-full max-h-[80vh] flex flex-col shadow-2xl border p-4 space-y-3">
                  <div className="flex items-center justify-between border-b pb-2">
                    <div className="font-extrabold text-sm">
                      جدول الإهلاك المتوقع والمرحّل — {schedulePreview.assetCode} ({schedulePreview.assetNameAr})
                    </div>
                    <button type="button" onClick={() => setSchedulePreview(null)} className="p-1 rounded-lg hover:bg-slate-100">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="overflow-y-auto flex-1">
                    <table className="w-full text-start text-xs">
                      <thead className="bg-slate-100 dark:bg-slate-800 font-extrabold">
                        <tr>
                          <th className="p-2">الفترة</th>
                          <th className="p-2">قسط الإهلاك</th>
                          <th className="p-2">المجمع التراكمي</th>
                          <th className="p-2">القيمة الدفترية</th>
                          <th className="p-2">الحالة</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {schedulePreview.schedule.map((row) => (
                          <tr key={row.periodCode}>
                            <td className="p-2 font-mono">{row.periodCode}</td>
                            <td className="p-2 font-mono"><bdi dir="ltr">{fmtAmt(row.amount)}</bdi></td>
                            <td className="p-2 font-mono text-amber-700"><bdi dir="ltr">{fmtAmt(row.accumulatedAfter)}</bdi></td>
                            <td className="p-2 font-mono text-emerald-700"><bdi dir="ltr">{fmtAmt(row.netBookValueAfter)}</bdi></td>
                            <td className="p-2 font-bold">{row.isPosted ? "✅ مرحّل" : "مجدول"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {disposalTarget && (
              <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" dir="rtl">
                <form onSubmit={handleDisposeAsset} className="card-surface bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full shadow-2xl border p-5 space-y-3">
                  <div className="flex items-center justify-between border-b pb-2">
                    <div className="font-extrabold text-sm">استبعاد / بيع أصل ثابت: {disposalTarget.assetCode}</div>
                    <button type="button" onClick={() => setDisposalTarget(null)} className="p-1 rounded-lg hover:bg-slate-100">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-disp-date`} className="block font-bold mb-1">تاريخ الاستبعاد</label>
                    <input id={`${formUid}-disp-date`} name="disposal_date" aria-label="تاريخ الاستبعاد" type="date" value={disposalDate} onChange={(e) => setDisposalDate(e.target.value)} required className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono" />
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-disp-proceeds`} className="block font-bold mb-1">متحصلات البيع (YER)</label>
                    <input id={`${formUid}-disp-proceeds`} name="disposal_proceeds" aria-label="متحصلات البيع (YER)" type="number" min="0" step="any" value={disposalProceeds} onChange={(e) => setDisposalProceeds(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono" />
                  </div>
                  <div>
                    <label htmlFor={`${formUid}-disp-treasury`} className="block font-bold mb-1">الخزينة المستلمة (اتركه فارغاً للبيع الآجل على الذمم)</label>
                    <select id={`${formUid}-disp-treasury`} name="disposal_treasury_id" aria-label="الخزينة المستلمة" value={disposalTreasuryId} onChange={(e) => setDisposalTreasuryId(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2">
                      <option value="">بيع آجل على الذمم (AR 1121xx)</option>
                      {treasuryOptions.map((t) => (
                        <option key={t.id} value={t.id}>{t.nameAr} ({t.currency || "YER"})</option>
                      ))}
                    </select>
                  </div>
                  {!disposalTreasuryId && Number(disposalProceeds) > 0 && (
                    <div>
                      <label htmlFor={`${formUid}-disp-customer`} className="block font-bold mb-1">العميل المشتري (للبيع الآجل)</label>
                      <select id={`${formUid}-disp-customer`} name="disposal_customer_id" aria-label="العميل المشتري" value={disposalCustomerId} onChange={(e) => setDisposalCustomerId(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2">
                        <option value="">حساب مديني بيع أصول ثابتة الافتراضي</option>
                        {stmtOptions.customers.map((c) => (
                          <option key={c.id} value={c.id}>{c.code} • {c.nameAr}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={() => setDisposalTarget(null)} className="px-3 py-2 rounded-xl border font-bold">إلغاء</button>
                    <button type="submit" disabled={assetBusy} className="px-4 py-2 rounded-xl bg-rose-600 text-white font-bold disabled:opacity-50">تأكيد الاستبعاد والترحيل</button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}

        {/* 14. SUB-LEDGER VS GL RECONCILIATION */}
        {!loading && reportTab === "reconciliation" && reconciliationData && (
          <div className="space-y-4 text-xs" dir="rtl">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3.5 rounded-2xl border">
              <div className="font-extrabold">
                حالة المطابقة الشاملة حتى تاريخ{" "}
                <span className="font-mono">{formatIsoToDmy(reconciliationData.asOfDate)}</span>:{" "}
                <span className={reconciliationData.isAllReconciled ? "text-emerald-700" : "text-rose-600"}>
                  {reconciliationData.isAllReconciled ? "✅ مطابقة بالكامل (Zero Variance)" : "⚠️ توجد فروقات مطابقة"}
                </span>
              </div>
              {assetsEditable && (
                <button
                  type="button"
                  onClick={handleSyncTreasuryGl}
                  className="px-3.5 py-1.5 rounded-xl accent-bg font-bold"
                >
                  مزامنة أرصدة الخزائن مع الأستاذ العام
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                { key: "ar", title: "ذمم العملاء (AR vs 112xxx)", side: reconciliationData.ar },
                { key: "ap", title: "ذمم الموردين (AP vs 211xxx)", side: reconciliationData.ap },
                {
                  key: "inv",
                  title: "المخزون ومقاصة الاستلام (113xxx / 215101)",
                  side: reconciliationData.inventory,
                },
                { key: "tr", title: "الخزائن والبنوك (Treasury vs 111xxx)", side: reconciliationData.treasury },
              ].map((card) => (
                <div key={card.key} className="p-4 rounded-2xl border space-y-1.5">
                  <div className="font-extrabold">{card.title}</div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">الأستاذ الفرعي:</span>
                    <strong className="font-mono"><bdi dir="ltr">{fmtNum(card.side.subLedgerBalance)}</bdi></strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">الأستاذ العام (GL):</span>
                    <strong className="font-mono"><bdi dir="ltr">{fmtNum(card.side.glBalance)}</bdi></strong>
                  </div>
                  <div className="flex justify-between border-t pt-1">
                    <span className="text-slate-500">الفرق:</span>
                    <strong className={`font-mono ${card.side.isTied ? "text-emerald-700" : "text-rose-600"}`}>
                      <bdi dir="ltr">{fmtNum(card.side.variance)}</bdi>
                    </strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* GL Account & Voucher Drill-Down Modal */}
      {drilldownTitle && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" dir="rtl">
          <div className="card-surface bg-white dark:bg-slate-900 rounded-2xl max-w-4xl w-full max-h-[85vh] flex flex-col shadow-2xl border">
            <div className="p-4 border-b flex items-center justify-between">
              <div className="flex items-center gap-2 font-extrabold text-sm">
                <Eye className="w-4 h-4 text-emerald-600" />
                <span>
                  {voucherDetail
                    ? `تفاصيل القيد والمستند: ${voucherDetail.entryNumber}`
                    : `تحليل حركات الحساب (Drill-Down): ${drilldownTitle}`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {voucherDetail && (
                  <button
                    type="button"
                    onClick={() => setVoucherDetail(null)}
                    className="px-2.5 py-1 rounded-lg border text-xs font-bold hover:bg-slate-100"
                  >
                    عودة لحركات الحساب
                  </button>
                )}
                <button
                  onClick={() => {
                    setVoucherDetail(null);
                    setDrilldownTitle(null);
                  }}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 overflow-y-auto flex-1 text-xs space-y-3">
              {drilldownLoading ? (
                <div className="py-8 text-center text-slate-500">جاري تحميل حركات الأستاذ العام...</div>
              ) : voucherDetail ? (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl border bg-slate-50 dark:bg-slate-800/50 space-y-1">
                    <div className="flex flex-wrap justify-between gap-2 font-extrabold">
                      <span>رقم القيد: <span className="font-mono">{voucherDetail.entryNumber}</span></span>
                      <span className="font-mono">{formatIsoToDmy(voucherDetail.date)}</span>
                    </div>
                    <div>{voucherDetail.narrationAr}</div>
                    {voucherDetail.sourceDocument && (
                      <div className="pt-1 text-[11px] text-emerald-700 font-bold">
                        المستند المرتبط: {String(voucherDetail.sourceDocument.kind || "")} —{" "}
                        <span className="font-mono">{String(voucherDetail.sourceDocument.documentNumber || "")}</span>{" "}
                        ({String(voucherDetail.sourceDocument.partyName || "")})
                      </div>
                    )}
                  </div>
                  <table className="w-full text-start border-collapse">
                    <thead className="bg-slate-50 dark:bg-slate-800 border-b font-extrabold">
                      <tr>
                        <th className="p-2">رمز الحساب</th>
                        <th className="p-2">اسم الحساب</th>
                        <th className="p-2">البيان</th>
                        <th className="p-2">مدين (YER)</th>
                        <th className="p-2">دائن (YER)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {voucherDetail.lines.map((l) => (
                        <tr key={l.lineId}>
                          <td className="p-2 font-mono font-bold">{l.accountCode}</td>
                          <td className="p-2">{l.accountNameAr}</td>
                          <td className="p-2">{l.memo || l.narrationAr}</td>
                          <td className="p-2 font-mono text-emerald-700 font-bold"><bdi dir="ltr">{fmtNum(l.debitBase)}</bdi></td>
                          <td className="p-2 font-mono text-rose-700 font-bold"><bdi dir="ltr">{fmtNum(l.creditBase)}</bdi></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : drilldownLines.length === 0 ? (
                <div className="py-8 text-center text-slate-500">لا توجد قيود مرحلة ضمن النطاق المحدد.</div>
              ) : (
                <table className="w-full text-start border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-800 border-b font-extrabold">
                    <tr>
                      <th className="p-2">التاريخ</th>
                      <th className="p-2">رقم القيد</th>
                      <th className="p-2">المرجع / المصدر</th>
                      <th className="p-2">البيان</th>
                      <th className="p-2">مدين (YER)</th>
                      <th className="p-2">دائن (YER)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {drilldownLines.map((l) => (
                      <tr key={l.lineId}>
                        <td className="p-2 font-mono">{formatIsoToDmy(l.date)}</td>
                        <td className="p-2 font-mono font-bold">
                          {l.journalEntryId ? (
                            <button
                              type="button"
                              onClick={() => void openVoucherDrilldown(l.journalEntryId!)}
                              className="text-sky-700 underline hover:text-sky-900"
                            >
                              {l.entryNumber}
                            </button>
                          ) : (
                            l.entryNumber
                          )}
                        </td>
                        <td className="p-2 font-mono text-[11px]">{l.reference || l.sourceType || "—"}</td>
                        <td className="p-2">{l.narrationAr}</td>
                        <td className="p-2 font-mono text-emerald-700 font-bold"><bdi dir="ltr">{fmtNum(l.debitBase)}</bdi></td>
                        <td className="p-2 font-mono text-rose-700 font-bold"><bdi dir="ltr">{fmtNum(l.creditBase)}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

