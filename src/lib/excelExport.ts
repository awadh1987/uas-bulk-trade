import * as XLSX from "xlsx";
import { safeReadWorkbook, sanitizeSpreadsheetRow } from "@/lib/security/safeXlsx";
import { computeNetOperatingProfit } from "@/lib/formulas";
import { reconcileHarvestInventory } from "@/lib/harvestReconciliation";
import { type TradingSectorMode } from "@/lib/sectorTerminology";
import { exportOrShareBinaryFile } from "@/lib/nativeBridge";
import {
  buildTenantExportFilename,
  getActiveClientExportActor,
  resolveExportSignature,
  type ExportActorMeta,
  type ResolvedExportSignature,
} from "@/lib/uiFormatters";
import type { UasBootstrapState } from "@/types/uas";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function saveOrShareWorkbook(wb: XLSX.WorkBook, filename: string): Promise<void> {
  const arrayBuffer = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const res = await exportOrShareBinaryFile({
    filename,
    mimeType: XLSX_MIME,
    data: new Uint8Array(arrayBuffer),
    title: filename,
  });
  if (!res.ok && typeof window !== "undefined") {
    XLSX.writeFile(wb, filename);
  }
}

function createRtlSheet(rows: Record<string, unknown>[], numericCols: string[] = []): XLSX.WorkSheet {
  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ "الحالة": "لا توجد بيانات" }]);
  ws["!views"] = [{ rightToLeft: true }];

  if (rows.length > 0 && numericCols.length > 0) {
    const headers = Object.keys(rows[0]);
    numericCols.forEach((colName) => {
      const colIdx = headers.indexOf(colName);
      if (colIdx === -1) return;
      const isRateOrFactor =
        colName.toLowerCase().includes("rate") ||
        colName.toLowerCase().includes("factor") ||
        colName.includes("سعر الصرف") ||
        colName.includes("معامل التحويل") ||
        colName.includes("معامل");

      const numFormat = isRateOrFactor ? "#,##0.00##" : "#,##0";

      for (let r = 1; r <= rows.length; r++) {
        const cellRef = XLSX.utils.encode_cell({ r, c: colIdx });
        const cell = ws[cellRef];
        if (cell && typeof cell.v === "number") {
          cell.z = numFormat;
        }
      }
    });
  }
  return ws;
}

/**
 * Appends a structured RTL issuer signature footer separated by blank rows
 * so Excel column sorting and AutoFilter stop strictly at the data table.
 */
export function appendExportSignatureToWorksheet(
  ws: XLSX.WorkSheet,
  dataRowCount: number,
  sig: ResolvedExportSignature
): void {
  const startRow = Math.max(2, dataRowCount + 3);
  const rows: (string | number)[][] = [
    ["توقيع وبيانات المُصدِر / Export Issuer Signature"],
    ["اسم المستخدم / Username", sig.username, "الاسم / Display Name", sig.displayName],
    ["المسمى / Title", `${sig.titleAr} (${sig.titleEn})`],
    ["مساحة العمل / Workspace", `${sig.tenantName} (${sig.tenantSlug})`],
    ["تاريخ ووقت التصدير / Exported At", sig.exportedAtDisplay],
  ];
  if (sig.documentFooterNoteAr) {
    rows.push(["ملاحظة المستند / Document Note (AR)", sig.documentFooterNoteAr]);
  }
  if (sig.documentFooterNoteEn) {
    rows.push(["ملاحظة المستند / Document Note (EN)", sig.documentFooterNoteEn]);
  }
  XLSX.utils.sheet_add_aoa(ws, rows, { origin: { r: startRow, c: 0 } });
}

/**
 * Adds a dedicated RTL Export Signature metadata sheet to any workbook.
 */
export function appendExportSignatureSheet(
  wb: XLSX.WorkBook,
  sig: ResolvedExportSignature
): void {
  const sigRows = [
    { "الحقل / Field": "اسم المستخدم / Username", "القيمة / Value": sig.username },
    { "الحقل / Field": "الاسم المعروض / Display Name", "القيمة / Value": sig.displayName },
    { "الحقل / Field": "الصفة الوظيفية / Title", "القيمة / Value": `${sig.titleAr} (${sig.titleEn})` },
    { "الحقل / Field": "مساحة العمل / Workspace", "القيمة / Value": `${sig.tenantName} (${sig.tenantSlug})` },
    { "الحقل / Field": "تاريخ التصدير / Date", "القيمة / Value": sig.dateDmy },
    { "الحقل / Field": "وقت التصدير / Time", "القيمة / Value": sig.timeStr },
  ];
  if (sig.documentFooterNoteAr) {
    sigRows.push({
      "الحقل / Field": "ملاحظة التذييل / Footer Note (AR)",
      "القيمة / Value": sig.documentFooterNoteAr,
    });
  }
  if (sig.documentFooterNoteEn) {
    sigRows.push({
      "الحقل / Field": "ملاحظة التذييل / Footer Note (EN)",
      "القيمة / Value": sig.documentFooterNoteEn,
    });
  }
  XLSX.utils.book_append_sheet(wb, createRtlSheet(sigRows), "توقيع المُصدِر");
}

function applyWorkbookBrandProps(wb: XLSX.WorkBook, sig: ResolvedExportSignature): void {
  wb.Props = {
    ...(wb.Props || {}),
    Company: sig.tenantName,
    Author: sig.displayName,
    Title: sig.whiteLabelEnabled ? `${sig.tenantName} Financial Report` : `UAS — ${sig.tenantName}`,
  };
}

export interface FullWorkbookExportOptions {
  filename?: string;
  workerFilter?: string;
  customerFilter?: string;
  tenantSlug?: string | null;
  exportedBy?: ExportActorMeta | null;
  sector?: TradingSectorMode;
}

export function buildFullWorkbook(
  state: UasBootstrapState,
  options?: FullWorkbookExportOptions
): { wb: XLSX.WorkBook; sig: ResolvedExportSignature; filename: string } {
  void options?.sector;
  const cycleColHeader = "الدفعة / الفترة";
  const countColHeader = "عدد الدورات";
  const inboundColHeader = "الوارد";
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };

  const projectNameById = (pid: string) =>
    state.projects.find((p) => p.id === pid)?.name || "";

  const subProjectNameById = (pid: string, spId?: string | null) => {
    if (!spId) return "";
    const p = state.projects.find((proj) => proj.id === pid);
    const sp = p?.subProjects?.find((s) => s.id === spId);
    return sp ? (sp.code ? `${sp.code} • ${sp.nameAr}` : sp.nameAr) : "";
  };

  // Sheet 1: Projects Summary
  const projRows = state.projects.map((p) => {
    const sTotal = state.sales
      .filter((s) => s.projectId === p.id)
      .reduce((a, b) => a + Number(b.total), 0);
    const eTotal = state.expenses
      .filter((e) => e.projectId === p.id)
      .reduce((a, b) => a + Number(b.total), 0);
    const wTotal = state.workers
      .filter((w) => w.projectId === p.id)
      .reduce((a, b) => a + Number(b.total), 0);

    return {
      "اسم المشروع": p.name,
      "النوع": p.type,
      "قيمة المشروع": Number(p.estimatedValue),
      [countColHeader]: (p.harvests || []).length,
      "إجمالي المبيعات": sTotal,
      "المصروفات التشغيلية": eTotal,
      "أجور العمال": wTotal,
      "صافي الربح والخسارة": computeNetOperatingProfit(sTotal, eTotal, wTotal),
      "ملاحظات": p.notes,
    };
  });
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(projRows, [
      "قيمة المشروع",
      "إجمالي المبيعات",
      "المصروفات التشغيلية",
      "أجور العمال",
      "صافي الربح والخسارة",
    ]),
    "Projects Summary"
  );

  // Sheet 1.5: Sub-Projects (Cost Centers)
  const subProjRows = state.projects.flatMap((p) =>
    (p.subProjects || []).map((sp) => ({
      "كود القطاع": sp.code,
      "اسم القطاع الفرعي": sp.nameAr,
      "Sector Name": sp.nameEn || "",
      "المشروع الرئيسي": p.name,
      "الحالة": sp.status || "ACTIVE",
      "الموازنة التقديرية (YER)": Number(sp.budget) || 0,
      "المقاول / المورد": sp.vendorName || "—",
      "ملاحظات": sp.notes || "",
    }))
  );
  if (subProjRows.length > 0) {
    XLSX.utils.book_append_sheet(
      wb,
      createRtlSheet(subProjRows, ["الموازنة التقديرية (YER)"]),
      "Sub-Projects"
    );
  }

  // Sheet 2: Customer Sales
  const filteredSales =
    options?.customerFilter && options.customerFilter !== "ALL"
      ? state.sales.filter((s) => s.customer === options.customerFilter)
      : state.sales;

  const saleRows = filteredSales.map((s) => {
    const ext = s as unknown as Record<string, unknown>;
    return {
      "المشروع": projectNameById(s.projectId),
      "القطاع الفرعي": subProjectNameById(s.projectId, s.subProjectId) || "—",
      "مركز التكلفة / Cost Center":
        ext.costCenterCode ||
        ext.costCenterId ||
        (s.subProjectId
          ? state.projects.flatMap((p) => p.subProjects || []).find((sp) => sp.id === s.subProjectId)?.code || s.subProjectId
          : "—"),
      "العملة / Currency": ext.currencyCode || ext.currency || "YER",
      "سعر الصرف / FX Rate": Number(ext.exchangeRate || 1),
      [cycleColHeader]: s.harvest,
      "رقم العملية التسلسلي": s.sequenceNumber || s.batch,
      "الوردية / الدفعة": s.dailyBatchLabel || s.batch,
      "مسؤول المبيعات": s.salesOfficerTitle || "—",
      "اسم العميل": s.customer,
      "رقم الهاتف": s.phone,
      "النوع / الدرجة": s.grade,
      "الكمية": Number(s.bundles || 0),
      "كود الوحدة / Unit Code": ext.unitCode || "BUNDLE",
      "معامل التحويل / Factor": Number(ext.factorToBase || 1),
      "السعر": Number(s.price || 0),
      "الإجمالي": Number(s.total || 0),
      "دائن (مقبوض)": Number(s.credit || 0),
      "مدين (متبقي)": Number(s.debit || 0),
      "الحساب الإيرادي": s.revenueAccountCode || "411101",
      "الخزينة": s.treasuryName || "—",
      "التاريخ": s.date,
      "رقم السند": s.voucherNo,
    };
  });
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(saleRows, [
      "الكمية",
      "معامل التحويل / Factor",
      "سعر الصرف / FX Rate",
      "السعر",
      "الإجمالي",
      "دائن (مقبوض)",
      "مدين (متبقي)",
    ]),
    "Customer Sales"
  );

  // Sheet 3: Worker Account Report
  const filteredWorkers =
    options?.workerFilter && options.workerFilter !== "ALL"
      ? state.workers.filter((w) => w.name === options.workerFilter)
      : state.workers;

  const wrkRows = filteredWorkers.map((w) => ({
    "الاسم": w.name,
    "المشروع": projectNameById(w.projectId),
    "القطاع الفرعي": subProjectNameById(w.projectId, w.subProjectId) || "—",
    [cycleColHeader]: w.harvest,
    "الأجر اليومي": Number(w.dailyWage),
    "عدد الأيام": Number(w.days),
    "الإجمالي": Number(w.total),
    "دائن (مدفوع)": Number(w.credit),
    "مدين (متبقي)": Number(w.debit),
    "التاريخ": w.date,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(wrkRows, ["الأجر اليومي", "الإجمالي", "دائن (مدفوع)", "مدين (متبقي)"]),
    "Worker Account Report"
  );

  // Sheet 4: Operating Expenses
  const expRows = state.expenses.map((e) => {
    const ext = e as unknown as Record<string, unknown>;
    return {
      "المشروع": projectNameById(e.projectId),
      "القطاع الفرعي": subProjectNameById(e.projectId, e.subProjectId) || "—",
      "مركز التكلفة / Cost Center":
        ext.costCenterCode ||
        ext.costCenterId ||
        (e.subProjectId
          ? state.projects.flatMap((p) => p.subProjects || []).find((sp) => sp.id === e.subProjectId)?.code || e.subProjectId
          : "—"),
      "العملة / Currency": ext.currencyCode || ext.currency || "YER",
      "سعر الصرف / FX Rate": Number(ext.exchangeRate || 1),
      [cycleColHeader]: e.harvest,
      "الفئة": e.category,
      "البيان": e.subType,
      "الكمية": Number(e.qty || 0),
      "كود الوحدة / Unit Code": ext.unitCode || "QTY",
      "معامل التحويل / Factor": Number(ext.factorToBase || 1),
      "قيمة الوحدة": Number(e.unitPrice || 0),
      "الإجمالي": Number(e.total || 0),
      "التاريخ": e.date,
      "ملاحظات": e.notes,
    };
  });
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(expRows, [
      "الكمية",
      "معامل التحويل / Factor",
      "سعر الصرف / FX Rate",
      "قيمة الوحدة",
      "الإجمالي",
    ]),
    "Operating Expenses"
  );

  // Sheet 5: Treasury & Installments
  const instRows = state.installments.map((inst) => ({
    "رقم السند": inst.voucherNo,
    "النوع": inst.type === "CUSTOMER_RECEIPT" ? "سند قبض عميل" : "سند صرف عامل",
    "العميل / العامل": inst.targetName,
    "الخزينة / البنك":
      state.treasuryAccounts.find((t) => t.id === inst.treasuryId)?.name || inst.treasuryId,
    "المبلغ (YER)": Number(inst.amount),
    "التاريخ": inst.date,
    "ملاحظات": inst.notes,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(instRows, ["المبلغ (YER)"]),
    "Treasury & Vouchers"
  );

  // Sheet 6: Inventory Reconciliation
  const invReport = reconcileHarvestInventory(state.inventoryBatches, state.sales);
  const invRows = invReport.rows.map((r) => ({
    "المشروع": projectNameById(r.batch.projectId),
    [cycleColHeader]: r.batch.harvest,
    "الدرجة": r.batch.grade,
    [inboundColHeader]: r.harvestedBundles,
    "المباع": r.soldBundles,
    "الفاقد": r.shrinkageBundles,
    "المتبقي": r.remainingBundles,
  }));
  XLSX.utils.book_append_sheet(
    wb,
    createRtlSheet(invRows, [inboundColHeader, "المباع", "الفاقد", "المتبقي"]),
    "Inventory"
  );

  // Sheet 7: Audit Log
  const auditRows = state.auditLogs.map((a) => ({
    "التوقيت": a.timestamp,
    "المستخدم": a.user,
    "نوع الحدث": a.action,
    "التفاصيل": a.details,
    "بصمة التحقق": a.hash,
  }));
  XLSX.utils.book_append_sheet(wb, createRtlSheet(auditRows), "Audit Log");

  const profile = state.enterpriseProfile;
  const sig = resolveExportSignature({
    actor: options?.exportedBy ?? getActiveClientExportActor(),
    tenantSlug: options?.tenantSlug ?? profile?.tenantSlug,
    tenantName:
      (profile?.whiteLabelEnabled
        ? profile.brandDisplayNameAr || profile.brandDisplayNameEn || profile.legalNameAr
        : profile?.legalNameAr) ?? undefined,
    whiteLabelEnabled: profile?.whiteLabelEnabled,
    brandShortMark: profile?.brandShortMark,
    documentFooterNoteAr: profile?.documentFooterNoteAr,
    documentFooterNoteEn: profile?.documentFooterNoteEn,
  });
  applyWorkbookBrandProps(wb, sig);

  // Add cleanly separated footer signature block to every sheet without breaking table sorting/totals
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws["!ref"]) continue;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    appendExportSignatureToWorksheet(ws, range.e.r + 1, sig);
  }
  appendExportSignatureSheet(wb, sig);

  const filename =
    options?.filename ||
    buildTenantExportFilename({
      tenantSlug: sig.tenantSlug,
      module: "Workbook",
      ext: "xlsx",
      whiteLabelEnabled: sig.whiteLabelEnabled,
      brandShortMark: sig.brandShortMark,
      brandName: sig.tenantName,
    });
  return { wb, sig, filename };
}

export function exportFullWorkbookToExcel(
  state: UasBootstrapState,
  options?: FullWorkbookExportOptions
): void {
  const { wb, filename } = buildFullWorkbook(state, options);
  void saveOrShareWorkbook(wb, filename);
}

export interface FinancialExportPayload {
  currencyCode?: string;
  fxRateToYer?: number;
  trialBalance: {
    rows: Array<{
      code: string;
      nameAr: string;
      nameEn: string;
      level: number;
      type: string;
      isPosting?: boolean;
      totalDebit: number;
      totalCredit: number;
      netDebit: number;
      netCredit: number;
      openingDebit?: number;
      openingCredit?: number;
      periodDebit?: number;
      periodCredit?: number;
      endingDebit?: number;
      endingCredit?: number;
    }>;
    totalDebits: number;
    totalCredits: number;
  };
  incomeStatement: {
    revenueLines?: Array<{ code: string; nameAr: string; balance: number }>;
    cogsLines?: Array<{ code: string; nameAr: string; balance: number }>;
    operatingExpenseLines?: Array<{ code: string; nameAr: string; balance: number }>;
    adminExpenseLines?: Array<{ code: string; nameAr: string; balance: number }>;
    otherExpenseLines?: Array<{ code: string; nameAr: string; balance: number }>;
    totalRevenue: number;
    totalCogs: number;
    grossProfit: number;
    totalOperatingExpenses: number;
    totalAdminExpenses: number;
    totalOtherExpenses?: number;
    totalExpenses?: number;
    netProfit: number;
    projectBreakdown: Array<{
      code: string;
      nameAr: string;
      budgetTotal: number;
      revenue: number;
      actualCost: number;
      netProfit: number;
      variance: number;
    }>;
    subProjectBreakdown?: Array<{
      code: string;
      nameAr: string;
      projectNameAr?: string;
      budget: number;
      revenue: number;
      actualCost: number;
      netProfit: number;
      variance: number;
      utilizationPct?: number;
    }>;
  };
  balanceSheet: {
    assetLines: Array<{ code: string; nameAr: string; balance: number }>;
    liabilityLines: Array<{ code: string; nameAr: string; balance: number }>;
    equityLines: Array<{ code: string; nameAr: string; balance: number }>;
    currentYearNetProfit: number;
    totalAssets: number;
    totalLiabilities: number;
    contributedEquity?: number;
    totalEquity: number;
    liabilitiesPlusEquity?: number;
  };
}

export function buildFinancialStatementsWorkbook(
  data: FinancialExportPayload & {
    tenantSlug?: string | null;
    tenantName?: string | null;
    whiteLabelEnabled?: boolean;
    brandShortMark?: string | null;
    documentFooterNoteAr?: string | null;
    documentFooterNoteEn?: string | null;
    exportedBy?: ExportActorMeta | null;
  }
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };

  const curCode = (data.currencyCode || "YER").trim().toUpperCase() || "YER";
  const fx = data.fxRateToYer && Number(data.fxRateToYer) > 0 ? Number(data.fxRateToYer) : 1;
  const conv = (v: number) => Math.round(((Number(v) || 0) / fx) * 100) / 100;

  // 1. Trial Balance — leaf / deepest rows only so hierarchical parents do not multiply totals
  const allTbRows = data.trialBalance.rows || [];
  const hasLeafMarker = allTbRows.some((r) => r.isPosting === true);
  const leafTbRows = allTbRows.filter((r) => {
    if (hasLeafMarker && r.isPosting === false) return false;
    return !allTbRows.some((other) => other.code !== r.code && other.code.startsWith(r.code));
  });
  const hasOpeningCols = leafTbRows.some(
    (r) => r.openingDebit !== undefined || r.endingDebit !== undefined
  );

  const tbRows = leafTbRows.map((r) => {
    const baseRow: Record<string, unknown> = {
      "رقم الحساب": r.code,
      "اسم الحساب": r.nameAr,
      "Account Name": r.nameEn || "",
      "الجيل / المستوى": `الجيل ${r.level}`,
      "التصنيف": r.type,
      "إجمالي المدين": conv(r.totalDebit),
      "إجمالي الدائن": conv(r.totalCredit),
      "رصيد مدين": conv(r.netDebit),
      "رصيد دائن": conv(r.netCredit),
    };
    if (hasOpeningCols) {
      baseRow["افتتاحي مدين"] = conv(r.openingDebit ?? 0);
      baseRow["افتتاحي دائن"] = conv(r.openingCredit ?? 0);
      baseRow["حركة الفترة مدين"] = conv(r.periodDebit ?? 0);
      baseRow["حركة الفترة دائن"] = conv(r.periodCredit ?? 0);
    }
    return baseRow;
  });

  const tbNumCols = [
    "إجمالي المدين",
    "إجمالي الدائن",
    "رصيد مدين",
    "رصيد دائن",
    ...(hasOpeningCols
      ? ["افتتاحي مدين", "افتتاحي دائن", "حركة الفترة مدين", "حركة الفترة دائن"]
      : []),
  ];
  const tbSheet = createRtlSheet(tbRows, tbNumCols);
  const lastRow = tbRows.length + 1;
  if (tbRows.length > 0) {
    const sumDR = Math.round(leafTbRows.reduce((s, r) => s + conv(r.totalDebit), 0) * 100) / 100;
    const sumCR = Math.round(leafTbRows.reduce((s, r) => s + conv(r.totalCredit), 0) * 100) / 100;
    const sumNDR = Math.round(leafTbRows.reduce((s, r) => s + conv(r.netDebit), 0) * 100) / 100;
    const sumNCR = Math.round(leafTbRows.reduce((s, r) => s + conv(r.netCredit), 0) * 100) / 100;
    const totalAoaRow: unknown[] = [
      "الإجمالي العام (ميزان المراجعة)",
      "",
      "",
      "",
      "",
      { t: "n", f: `SUM(F2:F${lastRow})`, v: sumDR, z: "#,##0.##" },
      { t: "n", f: `SUM(G2:G${lastRow})`, v: sumCR, z: "#,##0.##" },
      { t: "n", f: `SUM(H2:H${lastRow})`, v: sumNDR, z: "#,##0.##" },
      { t: "n", f: `SUM(I2:I${lastRow})`, v: sumNCR, z: "#,##0.##" },
    ];
    if (hasOpeningCols) {
      const sumOpDr = Math.round(leafTbRows.reduce((s, r) => s + conv(r.openingDebit ?? 0), 0) * 100) / 100;
      const sumOpCr = Math.round(leafTbRows.reduce((s, r) => s + conv(r.openingCredit ?? 0), 0) * 100) / 100;
      const sumPrDr = Math.round(leafTbRows.reduce((s, r) => s + conv(r.periodDebit ?? 0), 0) * 100) / 100;
      const sumPrCr = Math.round(leafTbRows.reduce((s, r) => s + conv(r.periodCredit ?? 0), 0) * 100) / 100;
      totalAoaRow.push(
        { t: "n", f: `SUM(J2:J${lastRow})`, v: sumOpDr, z: "#,##0.##" },
        { t: "n", f: `SUM(K2:K${lastRow})`, v: sumOpCr, z: "#,##0.##" },
        { t: "n", f: `SUM(L2:L${lastRow})`, v: sumPrDr, z: "#,##0.##" },
        { t: "n", f: `SUM(M2:M${lastRow})`, v: sumPrCr, z: "#,##0.##" }
      );
    }
    XLSX.utils.sheet_add_aoa(tbSheet, [totalAoaRow], { origin: -1 });
  }
  tbSheet["!views"] = [{ rightToLeft: true, state: "frozen", ySplit: 1 }];
  XLSX.utils.book_append_sheet(wb, tbSheet, "Trial Balance");

  // 2. Full Account-Level Income Statement + Project Breakdown
  const amtCol = `المبلغ (${curCode})`;
  const pl = data.incomeStatement;
  const otherLines = pl.otherExpenseLines ?? pl.adminExpenseLines ?? [];
  const totalOtherVal = pl.totalOtherExpenses ?? pl.totalAdminExpenses ?? 0;
  const totalExpensesVal =
    pl.totalExpenses ??
    (Number(pl.totalCogs) || 0) +
    (Number(pl.totalOperatingExpenses) || 0) +
    (Number(totalOtherVal) || 0);

  const plStatementAoa: unknown[][] = [
    ["القسم / Section", "رقم الحساب / Code", "البيان / Account", amtCol],
    ...(pl.revenueLines || []).map((l) => ["الإيرادات (Revenue)", l.code, l.nameAr, conv(l.balance)]),
    ["الإجمالي", "", "إجمالي الإيرادات (Total Revenue)", conv(pl.totalRevenue)],
    ...(pl.cogsLines || []).map((l) => ["تكلفة المبيعات (COGS)", l.code, l.nameAr, conv(l.balance)]),
    ["الإجمالي", "", "تكلفة البضاعة المباعة (Total COGS)", conv(pl.totalCogs)],
    ["النتيجة", "", "مجمل الربح (Gross Profit)", conv(pl.grossProfit)],
    ...(pl.operatingExpenseLines || []).map((l) => [
      "المصروفات التشغيلية (Operating Expenses)",
      l.code,
      l.nameAr,
      conv(l.balance),
    ]),
    ["الإجمالي", "", "إجمالي المصروفات التشغيلية", conv(pl.totalOperatingExpenses)],
    ...otherLines.map((l) => [
      "المصروفات الإدارية والأخرى (Admin & Other)",
      l.code,
      l.nameAr,
      conv(l.balance),
    ]),
    ["الإجمالي", "", "إجمالي المصروفات الإدارية والأخرى", conv(totalOtherVal)],
    ["الإجمالي", "", "إجمالي التكاليف والمصروفات (Total Expenses)", conv(totalExpensesVal)],
    ["صافي النتيجة", "", "صافي الربح / الخسارة (Net Profit)", conv(pl.netProfit)],
  ];

  const plSheet = XLSX.utils.aoa_to_sheet(plStatementAoa);
  plSheet["!views"] = [{ rightToLeft: true, state: "frozen", ySplit: 1 }];
  for (let r = 1; r < plStatementAoa.length; r++) {
    const cellRef = XLSX.utils.encode_cell({ r, c: 3 });
    if (plSheet[cellRef] && typeof plSheet[cellRef].v === "number") {
      plSheet[cellRef].z = "#,##0.##";
    }
  }

  if (pl.projectBreakdown && pl.projectBreakdown.length > 0) {
    const projHeaderStart = plStatementAoa.length + 1; // leaves 1 blank row
    const projAoa: unknown[][] = [
      [
        "الرمز",
        "المشروع",
        `الموازنة التقديرية (${curCode})`,
        `الإيرادات (${curCode})`,
        `التكاليف الفعلية (${curCode})`,
        `صافي الربح (${curCode})`,
        `انحراف الموازنة (${curCode})`,
      ],
      ...pl.projectBreakdown.map((p) => [
        p.code,
        p.nameAr,
        conv(p.budgetTotal),
        conv(p.revenue),
        conv(p.actualCost),
        conv(p.netProfit),
        conv(p.variance),
      ]),
    ];
    const firstProjExcelRow = projHeaderStart + 2;
    const lastProjExcelRow = projHeaderStart + 1 + pl.projectBreakdown.length;
    projAoa.push([
      "الإجمالي",
      "إجمالي المشاريع",
      {
        t: "n",
        f: `SUM(C${firstProjExcelRow}:C${lastProjExcelRow})`,
        v: Math.round(pl.projectBreakdown.reduce((s, p) => s + conv(p.budgetTotal), 0) * 100) / 100,
        z: "#,##0.##",
      },
      {
        t: "n",
        f: `SUM(D${firstProjExcelRow}:D${lastProjExcelRow})`,
        v: Math.round(pl.projectBreakdown.reduce((s, p) => s + conv(p.revenue), 0) * 100) / 100,
        z: "#,##0.##",
      },
      {
        t: "n",
        f: `SUM(E${firstProjExcelRow}:E${lastProjExcelRow})`,
        v: Math.round(pl.projectBreakdown.reduce((s, p) => s + conv(p.actualCost), 0) * 100) / 100,
        z: "#,##0.##",
      },
      {
        t: "n",
        f: `SUM(F${firstProjExcelRow}:F${lastProjExcelRow})`,
        v: Math.round(pl.projectBreakdown.reduce((s, p) => s + conv(p.netProfit), 0) * 100) / 100,
        z: "#,##0.##",
      },
      {
        t: "n",
        f: `SUM(G${firstProjExcelRow}:G${lastProjExcelRow})`,
        v: Math.round(pl.projectBreakdown.reduce((s, p) => s + conv(p.variance), 0) * 100) / 100,
        z: "#,##0.##",
      },
    ]);
    XLSX.utils.sheet_add_aoa(plSheet, projAoa, { origin: { r: projHeaderStart, c: 0 } });
  }
  XLSX.utils.book_append_sheet(wb, plSheet, "Profit & Loss");

  // 3. Balance Sheet
  const bsBalCol = `الرصيد (${curCode})`;
  const liabPlusEq =
    data.balanceSheet.liabilitiesPlusEquity ??
    (Number(data.balanceSheet.totalLiabilities) || 0) + (Number(data.balanceSheet.totalEquity) || 0);
  const bsRows = [
    ...data.balanceSheet.assetLines.map((a) => ({
      "القسم": "الأصول (Assets)",
      "رقم الحساب": a.code,
      "الحساب": a.nameAr,
      [bsBalCol]: conv(a.balance),
    })),
    {
      "القسم": "إجمالي الأصول",
      "رقم الحساب": "",
      "الحساب": "إجمالي الأصول (Total Assets)",
      [bsBalCol]: conv(data.balanceSheet.totalAssets),
    },
    ...data.balanceSheet.liabilityLines.map((l) => ({
      "القسم": "الالتزامات (Liabilities)",
      "رقم الحساب": l.code,
      "الحساب": l.nameAr,
      [bsBalCol]: conv(l.balance),
    })),
    {
      "القسم": "إجمالي الالتزامات",
      "رقم الحساب": "",
      "الحساب": "إجمالي الالتزامات (Total Liabilities)",
      [bsBalCol]: conv(data.balanceSheet.totalLiabilities),
    },
    ...data.balanceSheet.equityLines.map((eq) => ({
      "القسم": "حقوق الملكية (Equity)",
      "رقم الحساب": eq.code,
      "الحساب": eq.nameAr,
      [bsBalCol]: conv(eq.balance),
    })),
    {
      "القسم": "حقوق الملكية (Equity)",
      "رقم الحساب": "313101",
      "الحساب": "صافي ربح العام المالي الجاري",
      [bsBalCol]: conv(data.balanceSheet.currentYearNetProfit),
    },
    {
      "القسم": "إجمالي حقوق الملكية",
      "رقم الحساب": "",
      "الحساب": "إجمالي حقوق الملكية (Total Equity)",
      [bsBalCol]: conv(data.balanceSheet.totalEquity),
    },
    {
      "القسم": "الإجمالي العام",
      "رقم الحساب": "",
      "الحساب": "إجمالي الالتزامات وحقوق الملكية (Liabilities + Equity)",
      [bsBalCol]: conv(liabPlusEq),
    },
  ];
  const bsSheet = createRtlSheet(bsRows, [bsBalCol]);
  bsSheet["!views"] = [{ rightToLeft: true, state: "frozen", ySplit: 1 }];
  XLSX.utils.book_append_sheet(wb, bsSheet, "Balance Sheet");

  // 4. Sub-Projects Cost Centers Breakdown
  if (data.incomeStatement.subProjectBreakdown && data.incomeStatement.subProjectBreakdown.length > 0) {
    const spRows = data.incomeStatement.subProjectBreakdown.map((sp) => {
      const budget = conv(Number(sp.budget) || 0);
      const actual = conv(Number(sp.actualCost) || 0);
      const rev = conv(Number(sp.revenue) || 0);
      const profit = conv(Number(sp.netProfit) || 0);
      const margin = rev > 0 ? (profit / rev) * 100 : 0;
      return {
        "كود القطاع": sp.code,
        "اسم القطاع الفرعي": sp.nameAr,
        "المشروع الرئيسي": sp.projectNameAr || "—",
        [`الموازنة التقديرية (${curCode})`]: budget,
        [`الإيرادات (${curCode})`]: rev,
        [`التكاليف الفعلية (${curCode})`]: actual,
        [`صافي الربح (${curCode})`]: profit,
        "المتبقي من الموازنة": conv(Number(sp.variance)),
        "نسبة الاستهلاك": `${(Number(sp.utilizationPct) || 0).toFixed(1)}%`,
        "هامش الربح %": `${margin.toFixed(1)}%`,
      };
    });
    const spSheet = createRtlSheet(spRows, [
      `الموازنة التقديرية (${curCode})`,
      `الإيرادات (${curCode})`,
      `التكاليف الفعلية (${curCode})`,
      `صافي الربح (${curCode})`,
      "المتبقي من الموازنة",
    ]);
    spSheet["!views"] = [{ rightToLeft: true, state: "frozen", ySplit: 1 }];
    XLSX.utils.book_append_sheet(wb, spSheet, "Sub-Projects Variance");
  }

  const fsSig = resolveExportSignature({
    actor: data.exportedBy ?? getActiveClientExportActor(),
    tenantSlug: data.tenantSlug,
    tenantName: data.tenantName,
    whiteLabelEnabled: data.whiteLabelEnabled,
    brandShortMark: data.brandShortMark,
    documentFooterNoteAr: data.documentFooterNoteAr,
    documentFooterNoteEn: data.documentFooterNoteEn,
  });
  applyWorkbookBrandProps(wb, fsSig);
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws["!ref"]) continue;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    appendExportSignatureToWorksheet(ws, range.e.r + 1, fsSig);
  }
  appendExportSignatureSheet(wb, fsSig);
  return wb;
}

export function exportFinancialStatementsToExcel(
  data: FinancialExportPayload & {
    tenantSlug?: string | null;
    tenantName?: string | null;
    whiteLabelEnabled?: boolean;
    brandShortMark?: string | null;
    documentFooterNoteAr?: string | null;
    documentFooterNoteEn?: string | null;
    exportedBy?: ExportActorMeta | null;
  }
): void {
  const wb = buildFinancialStatementsWorkbook(data);
  const fsSig = resolveExportSignature({
    actor: data.exportedBy ?? getActiveClientExportActor(),
    tenantSlug: data.tenantSlug,
    tenantName: data.tenantName,
    whiteLabelEnabled: data.whiteLabelEnabled,
    brandShortMark: data.brandShortMark,
    documentFooterNoteAr: data.documentFooterNoteAr,
    documentFooterNoteEn: data.documentFooterNoteEn,
  });
  const filename = buildTenantExportFilename({
    tenantSlug: fsSig.tenantSlug,
    module: "Financial-Statements",
    ext: "xlsx",
    whiteLabelEnabled: fsSig.whiteLabelEnabled,
    brandShortMark: fsSig.brandShortMark,
    brandName: fsSig.tenantName,
  });
  void saveOrShareWorkbook(wb, filename);
}

export type TemplateModule = "sales" | "expenses" | "items" | "customers" | "vendors" | "journal";

export async function exportUasModuleTemplate(
  module: TemplateModule,
  options?: {
    whiteLabelEnabled?: boolean;
    brandShortMark?: string | null;
    tenantSlug?: string | null;
    tenantName?: string | null;
  }
): Promise<void> {
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  const actor = getActiveClientExportActor();
  const wl = Boolean(options?.whiteLabelEnabled ?? actor?.whiteLabelEnabled);
  const shortMark = options?.brandShortMark ?? actor?.brandShortMark;
  const tenantName = options?.tenantName ?? actor?.tenantName;
  if (wl) {
    wb.Props = {
      Company: tenantName || shortMark || "Enterprise",
      Title: `${tenantName || shortMark || "Enterprise"} Import Template (${module})`,
    };
  }

  let sampleRows: Record<string, unknown>[] = [];
  const filename = wl
    ? buildTenantExportFilename({
      tenantSlug: options?.tenantSlug ?? actor?.tenantSlug,
      module: `Template-${module.toUpperCase()}`,
      ext: "xlsx",
      whiteLabelEnabled: true,
      brandShortMark: shortMark,
      brandName: tenantName,
    })
    : `UAS_Template_${module.toUpperCase()}.xlsx`;

  if (module === "sales") {
    sampleRows = [
      {
        "اسم العميل / CustomerName": "شركة الأمل للتجارة",
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود العملة / CurrencyCode": "YER",
        "سعر الصرف / ExchangeRate": 1,
        "الكمية / Quantity": 50,
        "كود الوحدة / UnitCode": "BUNDLE",
        "معامل التحويل / FactorToBase": 1,
        "سعر الوحدة / UnitPrice": 1200,
        "دائن مقبوض / PaidCredit": 60000,
        "مدين متبقي / RemainingDebit": 0,
        "البيان / Notes": "فاتورة مبيعات بضائع جملة",
        "التاريخ / Date": new Date().toISOString().slice(0, 10),
      },
    ];
  } else if (module === "expenses") {
    sampleRows = [
      {
        "الفئة / Category": "وقود/محروقات",
        "البيان / SubType": "وقود شاحنات التوزيع",
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود العملة / CurrencyCode": "YER",
        "سعر الصرف / ExchangeRate": 1,
        "الكمية / Quantity": 100,
        "كود الوحدة / UnitCode": "LITER",
        "معامل التحويل / FactorToBase": 1,
        "سعر الوحدة / UnitPrice": 850,
        "الإجمالي / Total": 85000,
        "التاريخ / Date": new Date().toISOString().slice(0, 10),
        "ملاحظات / Notes": "توريد محروقات",
      },
    ];
  } else if (module === "items") {
    sampleRows = [
      {
        "كود الصنف / ItemCode": "ITEM-DIESEL-01",
        "اسم الصنف عربي / NameAr": "ديزل ممتاز",
        "اسم الصنف إنجليزي / NameEn": "Premium Diesel",
        "الفئة / Category": "محروقات ووقود",
        "كود الوحدة الأساسية / BaseUnitCode": "LITER",
        "كود وحدة الشراء / PurchaseUnitCode": "BARREL",
        "معامل التحويل / FactorToBase": 200,
        "سعر الشراء الافتراضي / DefaultCost": 850,
        "سعر البيع الافتراضي / DefaultPrice": 950,
      },
    ];
  } else if (module === "customers") {
    sampleRows = [
      {
        "كود العميل / CustomerCode": "CUST-001",
        "الاسم / Name": "مؤسسة النور التجارية",
        "رقم الهاتف / Phone": "+967 777 000 111",
        "البريد / Email": "alnoor@example.com",
        "الحد الائتماني / CreditLimit": 500000,
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود الحساب المالي / AccountCode": "112190001",
      },
    ];
  } else if (module === "vendors") {
    sampleRows = [
      {
        "كود المورد / VendorCode": "VEND-001",
        "الاسم / Name": "شركة سبأ للمستلزمات",
        "رقم الهاتف / Phone": "+967 771 222 333",
        "الرقم الضريبي / TaxNumber": "TAX-998877",
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود الحساب المالي / AccountCode": "211190001",
      },
    ];
  } else {
    // journal
    sampleRows = [
      {
        "رقم القيد / EntryNumber": "JV-2026-0001",
        "التاريخ / Date": new Date().toISOString().slice(0, 10),
        "كود الحساب / AccountCode": "521101",
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود العملة / CurrencyCode": "YER",
        "سعر الصرف / ExchangeRate": 1,
        "مدين / Debit": 25000,
        "دائن / Credit": 0,
        "البيان / Narration": "شراء وقود ديزل للري",
      },
      {
        "رقم القيد / EntryNumber": "JV-2026-0001",
        "التاريخ / Date": new Date().toISOString().slice(0, 10),
        "كود الحساب / AccountCode": "111101",
        "كود مركز التكلفة / CostCenterCode": "CC-MAIN",
        "كود العملة / CurrencyCode": "YER",
        "سعر الصرف / ExchangeRate": 1,
        "مدين / Debit": 0,
        "دائن / Credit": 25000,
        "البيان / Narration": "صرف نقدي من الصندوق الرئيسي",
      },
    ];
  }

  const ws = createRtlSheet(sampleRows);
  XLSX.utils.book_append_sheet(wb, ws, "Template");
  await saveOrShareWorkbook(wb, filename);
}

export function normalizeExcelRow(rawRow: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...rawRow };

  for (const [key, val] of Object.entries(rawRow)) {
    const cleanKey = key.trim();
    // Split bilingual headers like "اسم العميل / CustomerName"
    const parts = cleanKey.split("/").map((p) => p.trim());
    const enPart = parts.length > 1 ? parts[1] : parts[0];

    // Canonical camelCase conversion of English part
    const camelKey = enPart.charAt(0).toLowerCase() + enPart.slice(1);
    if (!(camelKey in normalized)) {
      normalized[camelKey] = val;
    }

    // Common accounting field aliases & numeric coercions
    const lowerKey = cleanKey.toLowerCase();
    if (lowerKey.includes("customer") || cleanKey.includes("العميل")) {
      if (!("customer" in normalized)) normalized.customer = val;
      if (!("customerName" in normalized)) normalized.customerName = val;
    }
    if (lowerKey.includes("vendor") || cleanKey.includes("المورد")) {
      if (!("vendor" in normalized)) normalized.vendor = val;
      if (!("vendorName" in normalized)) normalized.vendorName = val;
    }
    if (lowerKey.includes("costcenter") || cleanKey.includes("مركز التكلفة")) {
      if (!("costCenterCode" in normalized)) normalized.costCenterCode = val;
      if (!("costCenterId" in normalized)) normalized.costCenterId = val;
    }
    if (lowerKey.includes("currency") || cleanKey.includes("العملة")) {
      if (!("currencyCode" in normalized)) normalized.currencyCode = val;
      if (!("currency" in normalized)) normalized.currency = val;
    }
    if (lowerKey.includes("rate") || cleanKey.includes("سعر الصرف")) {
      if (!("exchangeRate" in normalized)) normalized.exchangeRate = Number(val) || 1;
    }
    if (
      lowerKey.includes("quantity") ||
      lowerKey.includes("bundles") ||
      cleanKey.includes("الكمية") ||
      cleanKey.includes("الوحدات") ||
      cleanKey.includes("العدد")
    ) {
      if (!("quantity" in normalized)) normalized.quantity = Number(val) || 0;
      if (!("bundles" in normalized)) normalized.bundles = Number(val) || 0;
      if (!("qty" in normalized)) normalized.qty = Number(val) || 0;
    }
    if (lowerKey.includes("unitcode") || cleanKey.includes("كود الوحدة") || cleanKey.includes("الوحدة")) {
      if (!("unitCode" in normalized)) normalized.unitCode = val;
    }
    if (lowerKey.includes("factor") || cleanKey.includes("معامل التحويل") || cleanKey.includes("معامل")) {
      if (!("factorToBase" in normalized)) normalized.factorToBase = Number(val) || 1;
    }
    if (lowerKey.includes("price") || cleanKey.includes("السعر") || cleanKey.includes("قيمة الوحدة")) {
      if (!("unitPrice" in normalized)) normalized.unitPrice = Number(val) || 0;
      if (!("price" in normalized)) normalized.price = Number(val) || 0;
    }
    if (lowerKey.includes("credit") || cleanKey.includes("دائن") || cleanKey.includes("مقبوض") || cleanKey.includes("مدفوع")) {
      if (!("credit" in normalized)) normalized.credit = Number(val) || 0;
      if (!("paidCredit" in normalized)) normalized.paidCredit = Number(val) || 0;
    }
    if (lowerKey.includes("debit") || cleanKey.includes("مدين") || cleanKey.includes("متبقي")) {
      if (!("debit" in normalized)) normalized.debit = Number(val) || 0;
      if (!("remainingDebit" in normalized)) normalized.remainingDebit = Number(val) || 0;
    }
    if (lowerKey.includes("total") || cleanKey.includes("الإجمالي")) {
      if (!("total" in normalized)) normalized.total = Number(val) || 0;
    }
    if (lowerKey.includes("itemcode") || cleanKey.includes("كود الصنف")) {
      if (!("itemCode" in normalized)) normalized.itemCode = val;
      if (!("code" in normalized)) normalized.code = val;
    }
    if (lowerKey.includes("accountcode") || cleanKey.includes("كود الحساب")) {
      if (!("accountCode" in normalized)) normalized.accountCode = val;
    }
    if (lowerKey.includes("entrynumber") || cleanKey.includes("رقم القيد")) {
      if (!("entryNumber" in normalized)) normalized.entryNumber = val;
    }
    if (lowerKey.includes("date") || cleanKey.includes("التاريخ")) {
      if (!("date" in normalized)) normalized.date = val;
    }
    if (lowerKey.includes("notes") || lowerKey.includes("narration") || cleanKey.includes("البيان") || cleanKey.includes("ملاحظات")) {
      if (!("notes" in normalized)) normalized.notes = val;
      if (!("narration" in normalized)) normalized.narration = val;
    }
  }

  return normalized;
}

export function parseExcelImport<T = Record<string, unknown>>(
  fileBuffer: ArrayBuffer | Uint8Array,
  moduleName?: string
): T[] {
  if (moduleName === "__validate_only__" && fileBuffer.byteLength === 0) return [];
  const buf = fileBuffer instanceof Uint8Array ? fileBuffer : new Uint8Array(fileBuffer);
  const wb = safeReadWorkbook(buf, { maxRows: 25_000 });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const ws = wb.Sheets[sheetName];
  const rawRows = XLSX.utils
    .sheet_to_json<Record<string, unknown>>(ws, { defval: "" })
    .map((r) => sanitizeSpreadsheetRow(r));
  return rawRows.map((r) => normalizeExcelRow(r) as T);
}

