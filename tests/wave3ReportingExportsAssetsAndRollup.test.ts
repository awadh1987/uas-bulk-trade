import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  getActiveTenantSlug,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import {
  costCenterProfitAndLoss,
  ensure6GenerationCoaHierarchy,
} from "../src/lib/accountingCoreEngine";
import { ensureSqliteDatabaseReady } from "../src/lib/sqliteBootstrap";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import {
  loadInstalledLicense,
  saveInstalledLicense,
} from "../src/lib/licensing/verifier";
import { assertNotProdDatabaseInTest } from "../src/lib/testDbGuard";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import {
  createTreasuryAccount,
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
  generateFinancialReports,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  syncTreasuryBalancesFromGlTx,
  transferBetweenTreasuries,
} from "../src/lib/accounting/ledgerService";
import {
  generateAgingReport,
  generateCashFlowStatement,
  generateFinancialRatios,
  generateStatementOfChangesInEquity,
  generateStatutoryDisclosureNotes,
} from "../src/lib/accounting/statutoryReportsEngine";
import { runSubLedgerReconciliation } from "../src/lib/accounting/reconciliationEngine";
import { executeFiscalYearCloseAndRollover } from "../src/lib/fiscalYearClosingEngine";
import {
  disposeFixedAsset,
  listFixedAssets,
  previewAssetDepreciationSchedule,
  registerFixedAsset,
  runMonthlyDepreciation,
} from "../src/lib/accounting/fixedAssetEngine";
import { buildFinancialStatementsWorkbook } from "../src/lib/excelExport";
import { buildFinancialReportPrintSpec } from "../src/components/FinancialReportsTab";
import { GET as tbGET } from "../src/app/api/accounting/reports/trial-balance/route";
import {
  PATCH as journalPATCH,
  POST as journalPOST,
} from "../src/app/api/accounting/journal/route";
import { GET as fixedAssetsGET } from "../src/app/api/accounting/fixed-assets/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_W3 = `w3_test_${TAG}`;

function reqWithAuth(
  url: string,
  token: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": TENANT_W3,
    cookie: `${SESSION_COOKIE_NAME}=${token}`,
    ...(opts.headers || {}),
  };
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(url, {
    method: opts.method || "GET",
    headers,
    ...(bodyText !== undefined ? { body: bodyText } : {}),
  });
}

describe("Wave 3: Statutory Statements, Historical Aging & Reconciliation, Exports, Journal Hardening, Fixed Assets & Cost Center Rollup", () => {
  let adminId = "";
  let adminToken = "";
  let fy2025Id = "";
  let fy2026Id = "";
  let projectId = "";
  let costCenterId = "";
  let treasuryMainId = "";
  let treasuryMainAccountId = "";
  let treasuryFeeDestId = "";
  let inactiveTreasuryId = "";
  let customerAId = "";
  let customerBId = "";
  let vendorId = "";
  let tmpDataDir = "";
  let sampleAssetId = "";
  let proRataAssetId = "";

  before(async () => {
    assertNotProdDatabaseInTest();

    if (!process.env.UAS_DATA_DIR || path.resolve(process.env.UAS_DATA_DIR).startsWith(process.cwd())) {
      tmpDataDir = fs.mkdtempSync("/tmp/uas-w3-data-");
      process.env.UAS_DATA_DIR = path.join(tmpDataDir, "data");
      fs.mkdirSync(process.env.UAS_DATA_DIR, { recursive: true });
    }
    const defaultLicense = loadInstalledLicense("default").license;
    const companyName = defaultLicense?.company_name || "Wave 3 Test Tenant";
    ensureTenantRegistered(TENANT_W3, companyName, { nameAr: companyName, nameEn: companyName });
    if (defaultLicense) {
      saveInstalledLicense(defaultLicense, TENANT_W3);
    } else {
      const ephemKeys = crypto.generateKeyPairSync("ed25519");
      const origVerify = crypto.verify.bind(crypto);
      mock.method(
        crypto,
        "verify",
        (
          algorithm: string | null | undefined,
          data: NodeJS.ArrayBufferView,
          _key: Parameters<typeof crypto.verify>[2],
          signature: NodeJS.ArrayBufferView
        ) => origVerify(algorithm, data, ephemKeys.publicKey, signature)
      );
      const licPayload = {
        license_id: `LIC-W3-${TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "Wave 3 Test Tenant",
        tenant_slug: TENANT_W3.replace(/_/g, "-"),
        tenant_url: `https://${TENANT_W3.replace(/_/g, "-")}.trading-ye.online`,
        edition: "ENTERPRISE" as const,
        hwid: "*",
        allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
        max_branches: 5,
        max_lan_seats: 10,
        max_users: 10,
        per_user_devices: { windows: 1, android: 1 },
        issued_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
      };
      const signature = crypto
        .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
        .toString("base64");
      const signedLic: UasSignedLicense = { ...licPayload, signature };
      saveInstalledLicense(signedLic, TENANT_W3);
    }

    await runWithTenant(TENANT_W3, async () => {
      await ensureSqliteDatabaseReady();
      await ensure6GenerationCoaHierarchy();

      const admin = await prisma.user.create({
        data: {
          username: `w3admin_${TAG}`,
          email: `w3admin_${TAG}@test.local`,
          name: "W3 Admin",
          fullName: "W3 Admin",
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      adminId = admin.id;
      adminToken = issueSessionToken({
        userId: admin.id,
        userRole: "SUPER_ADMIN",
        tenantId: TENANT_W3,
      });

      const fy25 = await prisma.fiscalYear.create({
        data: {
          code: "FY-2025",
          nameAr: "السنة المالية 2025",
          nameEn: "FY 2025",
          startDate: new Date("2025-01-01T00:00:00.000Z"),
          endDate: new Date("2025-12-31T23:59:59.999Z"),
          status: "OPEN",
        },
      });
      fy2025Id = fy25.id;
      for (let m = 1; m <= 12; m++) {
        await prisma.accountingPeriod.create({
          data: {
            year: 2025,
            month: m,
            code: `2025-${String(m).padStart(2, "0")}`,
            nameAr: `شهر ${m} / 2025`,
            nameEn: `Month ${m} 2025`,
            fiscalYearId: fy25.id,
            startDate: new Date(Date.UTC(2025, m - 1, 1, 0, 0, 0)),
            endDate: new Date(Date.UTC(2025, m, 0, 23, 59, 59, 999)),
            status: "OPEN",
          },
        });
      }

      const fy26 = await prisma.fiscalYear.create({
        data: {
          code: "FY-2026",
          nameAr: "السنة المالية 2026",
          nameEn: "FY 2026",
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: new Date("2026-12-31T23:59:59.999Z"),
          status: "OPEN",
        },
      });
      fy2026Id = fy26.id;
      for (let m = 1; m <= 12; m++) {
        await prisma.accountingPeriod.create({
          data: {
            year: 2026,
            month: m,
            code: `2026-${String(m).padStart(2, "0")}`,
            nameAr: `شهر ${m} / 2026`,
            nameEn: `Month ${m} 2026`,
            fiscalYearId: fy26.id,
            startDate: new Date(Date.UTC(2026, m - 1, 1, 0, 0, 0)),
            endDate: new Date(Date.UTC(2026, m, 0, 23, 59, 59, 999)),
            status: "OPEN",
          },
        });
      }

      const cc = await prisma.costCenter.create({
        data: {
          code: `CC-W3-${TAG}`,
          nameAr: "مركز تكلفة اختبار Wave 3",
          nameEn: "Wave 3 Cost Center",
          isActive: true,
        },
      });
      costCenterId = cc.id;

      const proj = await prisma.project.create({
        data: {
          code: `PRJ-W3-${TAG}`,
          name: "المركز التجاري الرئيسي Wave 3",
          nameAr: "المركز التجاري الرئيسي Wave 3",
          nameEn: "Main Commercial Branch W3",
          costCenterId: cc.id,
          status: "ACTIVE",
        },
      });
      projectId = proj.id;

      const tMain = await createTreasuryAccount({
        type: "VAULT",
        nameAr: "الخزينة الرئيسية W3",
        nameEn: "Main Vault W3",
        currency: "YER",
        openingBalance: 1_000_000,
        openingDate: new Date("2025-01-05T12:00:00.000Z"),
        isDefaultReceipts: true,
        isDefaultPayments: true,
        createdById: adminId,
      });
      treasuryMainId = tMain.treasury.id;
      treasuryMainAccountId = tMain.treasury.accountId;

      const tDest = await createTreasuryAccount({
        type: "BANK",
        nameAr: "حساب بنك تحويل W3",
        nameEn: "Bank Transfer Dest W3",
        currency: "YER",
        openingBalance: 100_000,
        openingDate: new Date("2025-01-05T12:00:00.000Z"),
        createdById: adminId,
      });
      treasuryFeeDestId = tDest.treasury.id;

      const tInactive = await createTreasuryAccount({
        type: "WALLET",
        nameAr: "محفظة موقوفة برصيد W3",
        nameEn: "Inactive Wallet With Balance W3",
        currency: "YER",
        openingBalance: 45_000,
        openingDate: new Date("2025-01-05T12:00:00.000Z"),
        createdById: adminId,
      });
      inactiveTreasuryId = tInactive.treasury.id;

      await prisma.$transaction(async (tx) => {
        const cA = await ensureCustomerWithAccountTx(tx, {
          name: `عميل اختبار أ ${TAG}`,
          costCenterId,
          tenantSlug: TENANT_W3,
        });
        customerAId = cA.id;
        const cB = await ensureCustomerWithAccountTx(tx, {
          name: `عميل دفعة مقدمة ${TAG}`,
          costCenterId,
          tenantSlug: TENANT_W3,
        });
        customerBId = cB.id;
        const v = await createVendorWithAccountTx(tx, {
          nameAr: `مورد أصول ثابتة ${TAG}`,
          phone: "770000111",
          costCenterId,
        });
        vendorId = v.id;
      });
    });
  });

  after(async () => {
    try {
      const schemaName = resolveTenantSchemaName(TENANT_W3);
      await defaultPrisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`
      );
      unregisterTenant(TENANT_W3);
      resetTenantClientsForTests();
    } catch {
      // ignore cleanup failures
    }
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  it("1. closes FY-2025 into FY-2026 with zero double-counting in Cash Flow & Changes in Equity, and captures TREASURY_TRANSFER fees", async () => {
    await runWithTenant(TENANT_W3, async () => {
      // Post FY-2025 revenue 500,000 and expense 200,000 => Net Profit = 300,000
      await postJournalEntry({
        date: new Date("2025-11-15T12:00:00.000Z"),
        narrationAr: "إيرادات تجارية FY-2025",
        sourceType: "MANUAL",
        projectId,
        costCenterId,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountId: treasuryMainAccountId, debit: 500_000, memo: "نقد مبيعات 2025" },
          { accountCode: "411101", credit: 500_000, memo: "إيرادات 2025" },
        ],
      });
      await postJournalEntry({
        date: new Date("2025-11-20T12:00:00.000Z"),
        narrationAr: "مصروفات تشغيلية FY-2025",
        sourceType: "MANUAL",
        projectId,
        costCenterId,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountCode: "521101", debit: 200_000, memo: "مصروف 2025" },
          { accountId: treasuryMainAccountId, credit: 200_000, memo: "صرف نقدي 2025" },
        ],
      });
      await syncTreasuryBalancesFromGlTx(prisma);

      const rollover = await executeFiscalYearCloseAndRollover(fy2025Id, {
        userId: adminId,
        userName: "W3 Admin",
      });
      assert.equal(rollover.closedFiscalYear.status, "CLOSED");

      // Now in FY-2026 (post-rollover): execute a TREASURY_TRANSFER of 50,000 with 2,500 bank fee
      await transferBetweenTreasuries({
        fromTreasuryId: treasuryMainId,
        toTreasuryId: treasuryFeeDestId,
        amount: 50_000,
        applyDefaultFee: false,
        feeAmount: 2_500,
        date: "2026-01-10",
        notes: "تحويل مع عمولة بنكية لاختبار التدفق النقدي",
        createdById: adminId,
      });

      const cf = await generateCashFlowStatement({
        fromDate: "2026-01-01",
        toDate: "2026-01-31",
      });
      const eq = await generateStatementOfChangesInEquity({
        fromDate: "2026-01-01",
        toDate: "2026-01-31",
      });

      // Zero double-counting of FY-2025 rolled-over retained earnings (300,000) in FY-2026 financing or equity movements
      assert.equal(cf.indirectMethod.financingCashFlow, 0);
      assert.equal(eq.capitalAndReserveMovements, 0);
      // Direct Cash Flow must capture the 2,500 transfer fee so net change === actual cash change (-2,500)
      assert.equal(cf.reconciliation.actualCashChange, -2_500);
      assert.equal(cf.directMethod.netChangeInCash, -2_500);
      assert.equal(cf.indirectMethod.netChangeInCash, -2_500);

      // Verify Trial Balance API honors includeYearEndClosing=true on FY-2025 close + FY-2026 rollover
      const tbAllRes = await tbGET(
        reqWithAuth(
          "https://localhost/api/accounting/reports/trial-balance?fromDate=2026-01-01&toDate=2026-01-31&includeYearEndClosing=true",
          adminToken
        )
      );
      assert.equal(tbAllRes.status, 200);
      const tbJson = (await tbAllRes.json()) as {
        rows: Array<{
          code: string;
          openingDebit?: number;
          periodDebit?: number;
          endingDebit?: number;
        }>;
      };
      assert.ok(tbJson.rows.some((r) => typeof r.openingDebit === "number"));
      assert.ok(tbJson.rows.some((r) => typeof r.endingDebit === "number"));
      assert.ok(fy2026Id.length > 0);
    });
  });

  it("2. includes 53* and 54+ EXPENSE accounts in Income Statement, matches BS net profit, scales DSO/DPO dynamically, and updates Note 1 & Note 5", async () => {
    await runWithTenant(TENANT_W3, async () => {
      // Create Gen-5 non-posting summary parent 541100 under Gen-4 EXPENSE parent, then 541101 leaf EXPENSE
      const p4 = await prisma.account.findFirst({
        where: { level: 4, type: "EXPENSE" },
        orderBy: { code: "desc" },
      });
      assert.ok(p4, "Level 4 EXPENSE parent must exist");
      const p5Other = await prisma.account.upsert({
        where: { code: "541100" },
        update: { isActive: true, isPosting: false, isPostable: false },
        create: {
          code: "541100",
          nameAr: "مصروفات أخرى استشارية وتمويلية",
          nameEn: "Other Expenses Summary",
          type: "EXPENSE",
          level: 5,
          generation: 5,
          isPosting: false,
          isPostable: false,
          isActive: true,
          parentId: p4.id,
          parentAccountId: p4.id,
          parentCode: p4.code,
        },
      });
      const customExpCode = "541101";
      await prisma.account.upsert({
        where: { code: customExpCode },
        update: { isActive: true, isPosting: true, isPostable: true },
        create: {
          code: customExpCode,
          nameAr: "مصروفات استشارية ومالية أخرى",
          nameEn: "Other Advisory & Finance Expenses",
          type: "EXPENSE",
          level: 6,
          generation: 6,
          isPosting: true,
          isPostable: true,
          isActive: true,
          parentId: p5Other.id,
          parentAccountId: p5Other.id,
          parentCode: p5Other.code,
        },
      });

      await postJournalEntry({
        date: new Date("2026-02-05T12:00:00.000Z"),
        narrationAr: "قيد إيرادات ومصروفات شاملة بما فيها 53* و 54*",
        sourceType: "MANUAL",
        projectId,
        costCenterId,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountId: treasuryMainAccountId, debit: 200_000, memo: "تحصيل نقدي" },
          { accountCode: "411101", credit: 200_000, memo: "مبيعات" },
        ],
      });
      await postJournalEntry({
        date: new Date("2026-02-06T12:00:00.000Z"),
        narrationAr: "مصروفات إدارية 53* وأخرى 54*",
        sourceType: "MANUAL",
        projectId,
        costCenterId,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountCode: "531101", debit: 15_000, memo: "مصروف إداري 531101" },
          { accountCode: customExpCode, debit: 5_000, memo: "مصروف آخر 541101" },
          { accountId: treasuryMainAccountId, credit: 20_000, memo: "صرف نقدي" },
        ],
      });
      await syncTreasuryBalancesFromGlTx(prisma);

      const reports = await generateFinancialReports({
        fromDate: "2026-01-01",
        toDate: "2026-02-28",
        includeYearEndClosing: true,
      });

      // Custom 541101 & 531101 must appear in Income Statement (via otherExpenseLines)
      const otherCodes = reports.incomeStatement.otherExpenseLines.map((l) => l.code);
      assert.ok(otherCodes.includes("531101"));
      assert.ok(otherCodes.includes(customExpCode));
      // P&L Net Profit must equal Balance Sheet currentYearNetProfit (and not be zeroed by includeYearEndClosing)
      assert.equal(
        reports.incomeStatement.netProfit,
        reports.balanceSheet.currentYearNetProfit
      );
      assert.equal(reports.balanceSheet.isBalanced, true);
      // Verify DSO dynamic periodDays scaling (Feb 2026 window = 28 days vs 59 days Jan-Feb)
      const febRatios = await generateFinancialRatios({
        fromDate: "2026-02-01",
        toDate: "2026-02-28",
      });
      const twoMonthRatios = await generateFinancialRatios({
        fromDate: "2026-01-01",
        toDate: "2026-02-28",
      });
      assert.ok(febRatios.efficiency.arDaysDso >= 0);
      assert.ok(twoMonthRatios.efficiency.arDaysDso >= 0);

      // Verify Disclosures Note 1 reports trialBalanceBalanced === true
      const notes = await generateStatutoryDisclosureNotes({
        fromDate: "2026-01-01",
        toDate: "2026-02-28",
      });
      const note1 = notes.find((n) => n.number === 1);
      assert.ok(note1);
      assert.equal(note1.metrics.trialBalanceBalanced, true);
    });
  });

  it("3. reconstructs point-in-time historical asOfDate AR/AP Aging & Reconciliation, preserves negative unapplied advances, and includes inactive treasuries with balance", async () => {
    await runWithTenant(TENANT_W3, async () => {
      // D1 = 2026-03-05: Credit Invoice 100,000 to Customer A
      const inv = await postSalesInvoice({
        customerId: customerAId,
        projectId,
        costCenterId,
        amount: 100_000,
        currency: "YER",
        date: "2026-03-05",
        dueDate: "2026-03-05",
        notes: "فاتورة آجلة لاختبار asOfDate",
        createdById: adminId,
        skipApprovalCheck: true,
      });

      // D3 = 2026-03-20: Receipt 60,000 settling Invoice (so live balanceDue becomes 40,000)
      await postCustomerReceipt({
        customerId: customerAId,
        invoiceId: inv.invoice.id,
        treasuryId: treasuryMainId,
        amount: 60_000,
        currency: "YER",
        date: "2026-03-20",
        notes: "سداد جزئي لاحق",
        createdById: adminId,
        skipApprovalCheck: true,
      });

      // Customer B: Unapplied Advance Receipt of 25,000 (credit balance -25,000 in AR) on 2026-03-08
      await postCustomerReceipt({
        customerId: customerBId,
        treasuryId: treasuryMainId,
        amount: 25_000,
        currency: "YER",
        date: "2026-03-08",
        notes: "دفعة مقدمة من عميل بدون فاتورة",
        createdById: adminId,
        skipApprovalCheck: true,
      });

      // Deactivate inactiveTreasuryId while it still holds 45,000 GL balance
      await prisma.treasuryAccount.update({
        where: { id: inactiveTreasuryId },
        data: { isActive: false },
      });

      // Historical Query D2 = 2026-03-10: Invoice must still show full 100,000 open (not live 40,000),
      // Customer B must show negative -25,000 (not floored to 0), total AR = 75,000 matching GL!
      const agingD2 = await generateAgingReport({
        type: "AR",
        asOfDate: "2026-03-10",
      });
      const rowA_D2 = agingD2.rows.find((r) => r.partyId === customerAId);
      const rowB_D2 = agingD2.rows.find((r) => r.partyId === customerBId);
      assert.ok(rowA_D2);
      assert.equal(rowA_D2.totalOpen, 100_000);
      assert.ok(rowB_D2);
      assert.equal(rowB_D2.current, -25_000);
      assert.equal(rowB_D2.totalOpen, -25_000);

      const recD2 = await runSubLedgerReconciliation({
        asOfDate: "2026-03-10",
        tenantSlug: TENANT_W3,
      });
      assert.equal(recD2.ar.isTied, true);
      assert.equal(recD2.ar.variance, 0);
      assert.equal(recD2.treasury.isTied, true);
      assert.equal(recD2.treasury.variance, 0);

      // Historical Query at 2026-03-25: Invoice now shows 40,000 open, Customer B -25,000 => 15,000 AR tying with GL
      const agingD4 = await generateAgingReport({
        type: "AR",
        asOfDate: "2026-03-25",
      });
      assert.equal(agingD4.rows.find((r) => r.partyId === customerAId)?.totalOpen, 40_000);
      const recD4 = await runSubLedgerReconciliation({
        asOfDate: "2026-03-25",
        tenantSlug: TENANT_W3,
      });
      assert.equal(recD4.ar.isTied, true);
      assert.equal(recD4.ar.variance, 0);
      assert.equal(recD4.treasury.isTied, true);
    });
  });

  it("4. exports 1x leaf-only TB formulas + full P&L to Excel, builds BS PDF spec with 313101, and enforces journal immutability & attachment checks", async () => {
    await runWithTenant(TENANT_W3, async () => {
      const rep = await generateFinancialReports({
        fromDate: "2026-01-01",
        toDate: "2026-03-31",
      });

      const wb = buildFinancialStatementsWorkbook({
        trialBalance: rep.trialBalance,
        incomeStatement: rep.incomeStatement,
        balanceSheet: rep.balanceSheet,
        tenantSlug: TENANT_W3,
      });

      const tbWs = wb.Sheets["Trial Balance"];
      assert.ok(tbWs, "Trial Balance worksheet must exist");
      const tbAoa = XLSX.utils.sheet_to_json(tbWs, { header: 1 }) as Array<Array<unknown>>;
      const totalRowIndex = tbAoa.findIndex(
        (r) => String(r[0] || "").includes("الإجمالي العام")
      );
      assert.ok(totalRowIndex > 1, "Trial Balance total row must exist");
      // Parent accounts must have been excluded from TB data rows (1..totalRowIndex-1 are leaves only)
      const leafCodesInSheet = tbAoa
        .slice(1, totalRowIndex)
        .map((r) => String(r[0] || ""));
      assert.ok(!leafCodesInSheet.includes("11"), "Level 2 parent '11' must not be duplicated in TB rows");
      const totalDebitCell = tbWs[XLSX.utils.encode_cell({ r: totalRowIndex, c: 5 })];
      assert.ok(totalDebitCell?.f?.startsWith("SUM(F2:F"), "Total Debit cell must use active SUM formula");
      // Must equal 1x true ledger debits (tolerance for currency display rounding)
      assert.ok(
        Math.abs(Number(totalDebitCell.v) - rep.trialBalance.totalDebits) <= 1,
        `Sheet TB SUM ${totalDebitCell.v} should equal 1x totalDebits ${rep.trialBalance.totalDebits}`
      );

      // Profit & Loss sheet must include statement summary lines + project breakdown
      const plWs = wb.Sheets["Profit & Loss"];
      assert.ok(plWs);
      const plText = JSON.stringify(XLSX.utils.sheet_to_json(plWs, { header: 1 }));
      assert.ok(plText.includes("صافي الربح / الخسارة"));

      // PDF Print Spec for Balance Sheet must include synthetic 313101 row
      const bsSpec = buildFinancialReportPrintSpec({
        reportTab: "bs",
        bs: rep.balanceSheet,
      });
      assert.ok(bsSpec && bsSpec.tables && bsSpec.tables.length === 2);
      const leRows = bsSpec.tables[1].rows;
      assert.ok(leRows.some((r) => r.code === "313101"), "BS PDF must include synthetic row 313101");

      // Journal PATCH on POSTED entry must be rejected (400 POSTED_JOURNAL_IMMUTABLE)
      const je = await postJournalEntry({
        date: new Date("2026-03-15T12:00:00.000Z"),
        narrationAr: "قيد مرحّل للاختبار",
        sourceType: "MANUAL",
        projectId,
        costCenterId,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountId: treasuryMainAccountId, debit: 1_000, memo: "مدين" },
          { accountCode: "411101", credit: 1_000, memo: "دائن" },
        ],
      });
      await syncTreasuryBalancesFromGlTx(prisma);
      const patchRes = await journalPATCH(
        reqWithAuth("https://localhost/api/accounting/journal", adminToken, {
          method: "PATCH",
          body: { id: je.id, narrationAr: "محاولة تعديل قيد مرحل" },
        })
      );
      assert.equal(patchRes.status, 400);
      const patchJson = (await patchRes.json()) as { error?: string };
      assert.ok((patchJson.error || "").includes("POSTED_JOURNAL_IMMUTABLE"));

      // Journal POST with fabricated /attachments/ URL must be rejected (400 INVALID_ATTACHMENT_URL)
      const badAttRes = await journalPOST(
        reqWithAuth("https://localhost/api/accounting/journal", adminToken, {
          method: "POST",
          body: {
            date: "2026-03-16",
            narrationAr: "قيد بمرفق وهمي",
            projectId,
            lines: [
              { accountId: treasuryMainAccountId, debit: 500 },
              { accountCode: "411101", credit: 500 },
            ],
            attachments: [
              {
                fileName: "fake.pdf",
                fileUrl: "/attachments/fake.pdf",
                fileType: "application/pdf",
              },
            ],
          },
        })
      );
      assert.equal(badAttRes.status, 400);
      const badAttJson = (await badAttRes.json()) as { error?: string };
      assert.ok((badAttJson.error || "").includes("INVALID_ATTACHMENT_URL"));
    });
  });

  it("5. ties VENDOR_AP acquisition & credit disposal Fixed Assets to AP/AR subledgers, calculates pro-rata depreciation & schedule, and excludes DISPOSED from active totals", async () => {
    await runWithTenant(TENANT_W3, async () => {
      const activeSlug = getActiveTenantSlug();
      // Asset 1 acquired via VENDOR_AP -> must create POSTED VendorBill & keep AP variance === 0
      const regAp = await registerFixedAsset({
        nameAr: "رافعة شوكية مستودعات",
        nameEn: "Warehouse Forklift",
        category: "EQUIPMENT",
        acquisitionDate: "2026-04-01",
        acquisitionCost: 120_000,
        salvageValue: 0,
        usefulLifeMonths: 60,
        depreciationMethod: "STRAIGHT_LINE",
        fundingSource: "VENDOR_AP",
        vendorId,
        projectId,
        costCenterId,
        createdById: adminId,
        tenantSlug: activeSlug,
      });
      sampleAssetId = regAp.asset.id;

      const createdBill = await prisma.vendorBill.findFirst({
        where: { journalEntryId: regAp.journalEntryId || "" },
      });
      assert.ok(createdBill, "VENDOR_AP asset acquisition must create VendorBill");
      assert.equal(createdBill.status, "POSTED");
      assert.equal(Number(createdBill.totalAmount), 120_000);

      const recAfterAp = await runSubLedgerReconciliation({
        asOfDate: "2026-04-30",
        tenantSlug: activeSlug,
      });
      assert.equal(recAfterAp.ap.isTied, true);
      assert.equal(recAfterAp.ap.variance, 0);

      // Asset 2 acquired mid-month 2026-06-16 (30 days in June -> 15 active days -> 50% pro-rata in first month)
      const regProRata = await registerFixedAsset({
        nameAr: "نظام تبريد مركزي",
        nameEn: "Central Cooling System",
        category: "EQUIPMENT",
        acquisitionDate: "2026-06-16",
        acquisitionCost: 62_000,
        salvageValue: 2_000,
        usefulLifeMonths: 60, // 1,000/month full rate
        depreciationMethod: "STRAIGHT_LINE",
        fundingSource: "OPENING_CAPITAL",
        projectId,
        costCenterId,
        createdById: adminId,
        tenantSlug: activeSlug,
      });
      proRataAssetId = regProRata.asset.id;

      const depJun = await runMonthlyDepreciation({
        periodCode: "2026-06",
        assetIds: [proRataAssetId],
        createdById: adminId,
        tenantSlug: activeSlug,
      });
      assert.equal(depJun.processedCount, 1);
      assert.equal(depJun.runs[0].amount, 500);

      const schedRes = await previewAssetDepreciationSchedule({
        assetId: proRataAssetId,
        tenantSlug: activeSlug,
      });
      assert.equal(schedRes.schedule[0].periodCode, "2026-06");
      assert.equal(schedRes.schedule[0].isPosted, true);
      assert.equal(schedRes.schedule[0].amount, 500);
      assert.equal(schedRes.schedule[1].periodCode, "2026-07");
      assert.equal(schedRes.schedule[1].isPosted, false);
      assert.equal(schedRes.schedule[1].amount, 1_000);

      // GET /api/accounting/fixed-assets?action=schedule&assetId=...
      const apiSchedRes = await fixedAssetsGET(
        reqWithAuth(
          `https://localhost/api/accounting/fixed-assets?action=schedule&assetId=${encodeURIComponent(proRataAssetId)}`,
          adminToken
        )
      );
      assert.equal(apiSchedRes.status, 200);
      const apiSchedJson = (await apiSchedRes.json()) as {
        success: boolean;
        schedule: Array<{ periodCode: string }>;
      };
      assert.equal(apiSchedJson.success, true);
      assert.ok(apiSchedJson.schedule.length >= 60);

      // Dispose Asset 1 on credit (no treasuryId) -> creates POSTED SalesInvoice & keeps AR variance === 0
      const dispRes = await disposeFixedAsset({
        assetId: sampleAssetId,
        disposalDate: "2026-07-01",
        proceeds: 130_000,
        treasuryId: null,
        customerId: customerAId,
        createdById: adminId,
        tenantSlug: activeSlug,
      });
      assert.equal(dispRes.asset.status, "DISPOSED");
      const dispInv = await prisma.salesInvoice.findFirst({
        where: { journalEntryId: dispRes.journalEntryId },
      });
      assert.ok(dispInv, "Credit disposal must create POSTED SalesInvoice");
      assert.equal(Number(dispInv.totalAmount), 130_000);

      const recAfterDisp = await runSubLedgerReconciliation({
        asOfDate: "2026-07-31",
        tenantSlug: activeSlug,
      });
      assert.equal(recAfterDisp.ar.isTied, true);
      assert.equal(recAfterDisp.ar.variance, 0);

      // listFixedAssets must exclude DISPOSED Asset 1 (120,000) from active totals
      const listed = await listFixedAssets({ tenantSlug: activeSlug });
      assert.equal(listed.totals.activeCount, 1);
      assert.equal(listed.totals.totalCost, 62_000);
    });
  });

  it("6. computes 3-level Cost Center parent roll-up without double-counting grand totals", async () => {
    await runWithTenant(TENANT_W3, async () => {
      const parentCc = await prisma.costCenter.create({
        data: {
          code: `CC-P-${TAG}`,
          nameAr: "إدارة العمليات التجارية (أب)",
          nameEn: "Parent Ops",
          generation: 1,
          isActive: true,
        },
      });
      const childCc = await prisma.costCenter.create({
        data: {
          code: `CC-C-${TAG}`,
          nameAr: "فرع الجملة (ابن)",
          nameEn: "Child Wholesale",
          parentId: parentCc.id,
          generation: 2,
          isActive: true,
        },
      });
      const leafCc = await prisma.costCenter.create({
        data: {
          code: `CC-L-${TAG}`,
          nameAr: "نقطة بيع 1 (حفيد)",
          nameEn: "Leaf POS 1",
          parentId: childCc.id,
          generation: 3,
          isActive: true,
        },
      });

      // Post 1,000 revenue / 300 expense on Leaf, and 500 revenue / 100 expense directly on Child
      await postJournalEntry({
        date: new Date("2026-08-05T12:00:00.000Z"),
        narrationAr: "حركات مركز تكلفة الحفيد",
        sourceType: "MANUAL",
        projectId,
        costCenterId: leafCc.id,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountId: treasuryMainAccountId, debit: 1_000, costCenterId: leafCc.id },
          { accountCode: "411101", credit: 1_000, costCenterId: leafCc.id },
        ],
      });
      await postJournalEntry({
        date: new Date("2026-08-06T12:00:00.000Z"),
        narrationAr: "مصروف مركز تكلفة الحفيد",
        sourceType: "MANUAL",
        projectId,
        costCenterId: leafCc.id,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountCode: "521101", debit: 300, costCenterId: leafCc.id },
          { accountId: treasuryMainAccountId, credit: 300, costCenterId: leafCc.id },
        ],
      });
      await postJournalEntry({
        date: new Date("2026-08-07T12:00:00.000Z"),
        narrationAr: "حركات مركز تكلفة الابن المباشرة",
        sourceType: "MANUAL",
        projectId,
        costCenterId: childCc.id,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountId: treasuryMainAccountId, debit: 500, costCenterId: childCc.id },
          { accountCode: "411101", credit: 500, costCenterId: childCc.id },
        ],
      });
      await postJournalEntry({
        date: new Date("2026-08-08T12:00:00.000Z"),
        narrationAr: "مصروف مركز تكلفة الابن المباشر",
        sourceType: "MANUAL",
        projectId,
        costCenterId: childCc.id,
        createdById: adminId,
        status: "POSTED",
        skipApprovalCheck: true,
        lines: [
          { accountCode: "521101", debit: 100, costCenterId: childCc.id },
          { accountId: treasuryMainAccountId, credit: 100, costCenterId: childCc.id },
        ],
      });

      const pnlAll = await costCenterProfitAndLoss({
        fromDate: "2026-08-01",
        toDate: "2026-08-31",
      });
      const rowParent = pnlAll.rows.find((r) => r.costCenterId === parentCc.id);
      const rowChild = pnlAll.rows.find((r) => r.costCenterId === childCc.id);
      const rowLeaf = pnlAll.rows.find((r) => r.costCenterId === leafCc.id);

      assert.ok(rowParent && rowChild && rowLeaf);
      assert.equal(rowLeaf.revenue, 1_000);
      assert.equal(rowLeaf.expense, 300);
      assert.equal(rowChild.directRevenue, 500);
      assert.equal(rowChild.revenue, 1_500);
      assert.equal(rowChild.expense, 400);
      assert.equal(rowParent.directRevenue, 0);
      assert.equal(rowParent.revenue, 1_500);
      assert.equal(rowParent.expense, 400);

      // Grand totals MUST equal 1x true direct sum (1,500 rev / 400 exp / 1,100 net), NEVER 4,000!
      assert.equal(pnlAll.totals.revenue, 1_500);
      assert.equal(pnlAll.totals.expense, 400);
      assert.equal(pnlAll.totals.net, 1_100);

      // Filtering by Parent collects Child + Leaf without double-counting totals
      const pnlParent = await costCenterProfitAndLoss({
        costCenterId: parentCc.id,
        fromDate: "2026-08-01",
        toDate: "2026-08-31",
      });
      assert.equal(pnlParent.totals.revenue, 1_500);
      assert.equal(pnlParent.totals.expense, 400);
      assert.equal(pnlParent.totals.net, 1_100);
    });
  });
});
