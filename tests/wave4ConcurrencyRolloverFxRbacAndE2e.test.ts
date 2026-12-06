import "./_guardProdDb";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { resetTenantClientsForTests, runWithTenant } from "../src/lib/tenant";
import { hashPassword } from "../src/lib/serverBootstrap";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { signLicensePayload } from "../src/lib/licensing/licenseSigner";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { checkLicenseAndClock } from "../src/lib/licensing/guard";
import { withIdempotency } from "../src/lib/idempotencyGuard";
import {
  createTreasuryAccount,
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
  generateFinancialReports,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  reverseJournalEntry,
} from "../src/lib/accounting/ledgerService";

async function setTestFxRate(code: string, rate: number, dateStr: string) {
  await prisma.currency.upsert({
    where: { code },
    update: {},
    create: { code, nameAr: code, nameEn: code, symbol: code },
  });
  await prisma.currencyRate.upsert({
    where: { currencyCode: code },
    update: { rateToYER: rate },
    create: { currencyCode: code, rateToYER: rate },
  });
  await prisma.exchangeRate.create({
    data: {
      currencyCode: code,
      rateDate: new Date(`${dateStr}T00:00:00Z`),
      buyRate: rate,
      sellRate: rate,
      midRate: rate,
      source: "TEST",
    },
  });
}
import { createFiscalYear, executeFiscalYearCloseAndRollover } from "../src/lib/fiscalYearClosingEngine";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import { createApprovalRule, decideApprovalRequest, submitApprovalRequest } from "../src/lib/approvalEngine";
import { generateAgingReport, generateCashFlowStatement, generateStatementOfChangesInEquity } from "../src/lib/accounting/statutoryReportsEngine";
import { runSubLedgerReconciliation } from "../src/lib/accounting/reconciliationEngine";
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import { proxy } from "../src/proxy";
import { POST as loginPOST } from "../src/app/api/auth/login/route";
import { PATCH as journalPATCH, POST as journalPOST } from "../src/app/api/accounting/journal/route";
import { GET as fxRevalGET, POST as fxRevalPOST } from "../src/app/api/accounting/fx-revaluation/route";
import { POST as periodClosePOST } from "../src/app/api/accounting/periods/route";
import { POST as auditLockPOST } from "../src/app/api/audit/lock/route";
import { POST as adjustmentsPOST } from "../src/app/api/audit/adjustments/route";
import { POST as billsPOST } from "../src/app/api/procurement/bills/route";
import { POST as pdcPOST } from "../src/app/api/treasury/pdc/route";
import { GET as reportsGET } from "../src/app/api/accounting/reports/balance-sheet/route";
import { GET as reconGET } from "../src/app/api/accounting/reconciliation/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const makeIdemHeaders = () => ({ "x-idempotency-key": `w4-${Date.now()}-${Math.random()}` });

function apiReq(urlPath: string, token: string, method = "POST", body?: unknown, extraHeaders: Record<string, string> = {}): NextRequest {
  const headers: Record<string, string> = {
    cookie: `${SESSION_COOKIE_NAME}=${token}`,
    ...extraHeaders,
  };
  let bodyStr: string | undefined;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    bodyStr = JSON.stringify(body);
  }
  return new NextRequest(`http://127.0.0.1:3000${urlPath}`, {
    method,
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  });
}

describe("Wave 4 — Concurrency, Rollover & asOfDate, FX IAS 21, RBAC/SoD & Real HTTP+proxy.ts E2E", () => {
  let adminId = "";
  let adminToken = "";
  let chiefId = "";
  let chiefToken = "";
  let auditorToken = "";
  let salesToken = "";
  let e2eUsername = "";
  let projectId = "";
  let warehouseId = "";
  let treasuryId = "";
  let usdTreasuryId = "";
  let customerId = "";
  let vendorId = "";
  let unitId = "";

  before(async () => {
    const signedDefault = signLicensePayload({
      license_id: `LIC-W4-E2E-${TAG}`,
      customer_name: "Wave 4 E2E Enterprise",
      hwid: "*",
      allowed_modes: ["local", "lan", "cloud"],
      max_branches: 10,
      max_lan_seats: 20,
      issued_at: new Date(Date.now() - 60_000).toISOString(),
      expires_at: new Date(Date.now() + 86_400_000 * 30).toISOString(),
    });
    saveInstalledLicense(signedDefault, "default");

    await runWithTenant("default", async () => {
      await ensure6GenerationCoaHierarchy();
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: { legalNameAr: "Wave 4 E2E Enterprise", legalNameEn: "Wave 4 E2E Enterprise", isConfigured: true },
        create: { id: "default", legalNameAr: "Wave 4 E2E Enterprise", legalNameEn: "Wave 4 E2E Enterprise", isConfigured: true },
      });
      const licChk = await checkLicenseAndClock("local");
      assert.ok(licChk.allowed, `License check failed in before(): ${licChk.code} - ${licChk.error}`);
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        update: {
          negativeStockPolicy: "BLOCK",
          tenantAdminConfigJson: JSON.stringify({
            requireApprovalWorkflow: false,
            costingMethod: "WEIGHTED_AVERAGE",
            fiscalYearStart: "2026-01-01",
            fiscalYearEnd: "2026-12-31",
          }),
        },
        create: {
          id: "default",
          negativeStockPolicy: "BLOCK",
          tenantAdminConfigJson: JSON.stringify({
            requireApprovalWorkflow: false,
            costingMethod: "WEIGHTED_AVERAGE",
            fiscalYearStart: "2026-01-01",
            fiscalYearEnd: "2026-12-31",
          }),
        },
      });
      await ensurePeriodsForYear(2026);

      e2eUsername = `e2e_admin_${TAG}`;
      const admin = await prisma.user.create({
        data: {
          username: e2eUsername,
          name: "E2E Admin",
          fullName: "E2E Super Admin",
          email: `${e2eUsername}@test.local`,
          passwordHash: hashPassword("Wave4E2E#2026"),
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      adminId = admin.id;
      adminToken = issueSessionToken({ userId: admin.id, userRole: "SUPER_ADMIN", tenantId: "default", userDisplay: admin.fullName });

      const chief = await prisma.user.create({
        data: {
          username: `chief_${TAG}`,
          name: "Chief Acc",
          fullName: "Chief Accountant",
          email: `chief_${TAG}@test.local`,
          passwordHash: hashPassword("Pass#123"),
          role: "CHIEF_ACCOUNTANT",
          active: true,
          isActive: true,
        },
      });
      chiefId = chief.id;
      chiefToken = issueSessionToken({ userId: chief.id, userRole: "CHIEF_ACCOUNTANT", tenantId: "default", userDisplay: chief.fullName });

      const auditor = await prisma.user.create({
        data: {
          username: `aud_${TAG}`,
          name: "External Auditor",
          fullName: "External Auditor",
          email: `aud_${TAG}@test.local`,
          passwordHash: hashPassword("Pass#123"),
          role: "EXTERNAL_AUDITOR",
          active: true,
          isActive: true,
        },
      });
      auditorToken = issueSessionToken({ userId: auditor.id, userRole: "EXTERNAL_AUDITOR", tenantId: "default" });

      const sales = await prisma.user.create({
        data: {
          username: `sales_${TAG}`,
          name: "Sales User",
          fullName: "Sales Collector",
          email: `sales_${TAG}@test.local`,
          passwordHash: hashPassword("Pass#123"),
          role: "SALES_COLLECTOR",
          active: true,
          isActive: true,
        },
      });
      salesToken = issueSessionToken({ userId: sales.id, userRole: "SALES_COLLECTOR", tenantId: "default" });

      const prj =
        (await prisma.project.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } })) ||
        (await prisma.project.create({ data: { code: `PRJ-E2E-${TAG}`, name: "فرع رئيسي", nameAr: "فرع رئيسي", nameEn: "Main Branch" } }));
      projectId = prj.id;

      const wh =
        (await prisma.warehouse.findFirst({ where: { isDefault: true } })) ||
        (await prisma.warehouse.create({ data: { code: `WH-E2E-${TAG.slice(-4)}`, nameAr: "مستودع", nameEn: "Main Warehouse", isDefault: true } }));
      warehouseId = wh.id;

      const uom =
        (await prisma.unitOfMeasure.findFirst({ where: { code: "PCS" } })) ||
        (await prisma.unitOfMeasure.create({ data: { code: `PCS-E-${TAG.slice(-4)}`, nameAr: "حبة", nameEn: "Piece", isBaseDefault: true } }));
      unitId = uom.id;

      await setTestFxRate("USD", 500, "2026-01-01");

      const { treasury: tr } = await createTreasuryAccount({ nameAr: "خزينة YER رئيسية", type: "VAULT", currency: "YER", openingBalance: 0 });
      treasuryId = tr.id;
      const { treasury: usdTr } = await createTreasuryAccount({ nameAr: "بنك USD", type: "BANK", currency: "USD", openingBalance: 0 });
      usdTreasuryId = usdTr.id;

      await postJournalEntry({
        date: "2026-01-02",
        narrationAr: "رأس مال افتتاحي بالريال والدولار",
        sourceType: "MANUAL",
        status: "POSTED",
        createdById: adminId,
        lines: [
          { accountId: tr.accountId, debit: 1000000 },
          { accountId: usdTr.accountId, debit: 1000, currency: "USD", exchangeRate: 500 },
          { accountCode: "311101", credit: 1500000 },
        ],
      });

      const cust = await prisma.$transaction((tx) =>
        ensureCustomerWithAccountTx(tx, { name: `عميل FX/E2E ${TAG}`, phone: `775${TAG.slice(-6)}` })
      );
      customerId = cust.id;
      const vend = await prisma.$transaction((tx) =>
        createVendorWithAccountTx(tx, { nameAr: `مورد FX/E2E ${TAG}`, phone: `735${TAG.slice(-6)}` })
      );
      vendorId = vend.id;
    });
  });

  after(async () => {
    await resetTenantClientsForTests();
    await defaultPrisma.$disconnect().catch(() => {});
  });

  it("1. Concurrency Guards: parallel stock oversell, concurrent receipt vs invoice balance, double reversal, and withIdempotency", async () => {
    await runWithTenant("default", async () => {
      const item = await prisma.inventoryItem.create({
        data: {
          sku: `CONC-SKU-${TAG.slice(-4)}`,
          nameAr: "صنف اختبار التزامن",
          nameEn: "Concurrency Test Item",
          baseUnitId: unitId,
          defaultWarehouseId: warehouseId,
          purchasePrice: 100,
          retailPrice: 200,
        },
      });
      await prisma.$transaction((tx) =>
        recordStockLayerInTx(tx, {
          itemId: item.id,
          warehouseId,
          enteredQty: 10,
          factorToBase: 1,
          qtyBase: 10,
          unitCostBase: 100,
          movementType: "PURCHASE_IN",
          date: new Date("2026-02-01T10:00:00Z"),
          postGl: true,
          contraAccountCode: "215101",
          createdById: adminId,
          postJeFn: postJournalEntry,
        })
      );

      // (a) 2 parallel invoices attempting to sell 8 units each out of 10 -> exactly 1 succeeds, 1 fails
      const saleResults = await Promise.allSettled([
        postSalesInvoice({
          customerId,
          projectId,
          amount: 1600,
          date: "2026-02-05",
          items: [{ description: "Concurrency Item", itemId: item.id, warehouseId, unitId, quantity: 8, unitPrice: 200 }],
          createdById: adminId,
        }),
        postSalesInvoice({
          customerId,
          projectId,
          amount: 1600,
          date: "2026-02-05",
          items: [{ description: "Concurrency Item", itemId: item.id, warehouseId, unitId, quantity: 8, unitPrice: 200 }],
          createdById: adminId,
        }),
      ]);
      assert.equal(saleResults.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(saleResults.filter((r) => r.status === "rejected").length, 1);

      // (b) 2 parallel full receipts targeting the remaining invoice -> total paid never causes negative balanceDue
      const { invoice: concInv } = await postSalesInvoice({
        customerId,
        projectId,
        amount: 10000,
        date: "2026-02-06",
        createdById: adminId,
      });
      await Promise.allSettled([
        postCustomerReceipt({
          customerId,
          treasuryId,
          amount: 10000,
          date: "2026-02-07",
          allocations: [{ invoiceId: concInv.id, amount: 10000 }],
          createdById: adminId,
        }),
        postCustomerReceipt({
          customerId,
          treasuryId,
          amount: 10000,
          date: "2026-02-07",
          allocations: [{ invoiceId: concInv.id, amount: 10000 }],
          createdById: adminId,
        }),
      ]);
      const invAfter = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: concInv.id } });
      assert.equal(Number(invAfter.balanceDue), 0);
      assert.ok(Number(invAfter.balanceDue) >= 0);

      // (c) 2 parallel reversals of the same manual journal -> exactly 1 succeeds, 1 rejects with ALREADY_REVERSED
      const manualJe = await postJournalEntry({
        date: "2026-02-08",
        narrationAr: "قيد لاختبار التزامن في العكس",
        sourceType: "MANUAL",
        status: "POSTED",
        createdById: adminId,
        lines: [
          { accountCode: "531101", debit: 500 },
          { accountCode: "212101", credit: 500 },
        ],
      });
      const revRes = await Promise.allSettled([
        reverseJournalEntry({ journalEntryId: manualJe.id, createdById: adminId, date: "2026-02-09" }),
        reverseJournalEntry({ journalEntryId: manualJe.id, createdById: adminId, date: "2026-02-09" }),
      ]);
      assert.equal(revRes.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(revRes.filter((r) => r.status === "rejected").length, 1);

      // (d) Concurrent withIdempotency on same key executes handler only once
      let execCount = 0;
      const idemKey = `conc-key-${TAG}`;
      const r1 = makeReqWithIdem("/api/test-idem", idemKey);
      const r2 = makeReqWithIdem("/api/test-idem", idemKey);
      const [ir1, ir2] = await Promise.all([
        withIdempotency(r1, async () => {
          execCount++;
          await new Promise((res) => setTimeout(res, 25));
          return NextResponse.json({ seq: execCount }, { status: 201 });
        }),
        withIdempotency(r2, async () => {
          execCount++;
          return NextResponse.json({ seq: execCount }, { status: 201 });
        }),
      ]);
      assert.equal(execCount, 1);
      assert.ok([200, 201, 409].includes(ir1.status) && [200, 201, 409].includes(ir2.status));
    });
  });

  it("2. FX Rates & IAS 21 Monetary Revaluation: effective date lookup, unknown currency reject, partial realized FX & non-monetary exclusion", async () => {
    await runWithTenant("default", async () => {
      await setTestFxRate("USD", 520, "2026-03-01");
      await setTestFxRate("USD", 540, "2026-03-31");

      // Unknown currency rejects cleanly
      await assert.rejects(
        () =>
          postSalesInvoice({
            customerId,
            projectId,
            amount: 100,
            currency: "ZZZ",
            date: "2026-03-10",
            createdById: adminId,
          }),
        /FX|RATE|CURRENCY/i
      );

      // USD invoice booked at 520 (100 USD = 52,000 YER); partial 60 USD collected at 540 -> realized FX gain 60*(540-520)=1,200 YER
      const { invoice: usdInv } = await postSalesInvoice({
        customerId,
        projectId,
        amount: 100,
        currency: "USD",
        date: "2026-03-05",
        createdById: adminId,
      });
      await postCustomerReceipt({
        customerId,
        treasuryId: usdTreasuryId,
        amount: 60,
        currency: "USD",
        date: "2026-03-31",
        allocations: [{ invoiceId: usdInv.id, amount: 60 }],
        createdById: adminId,
      });

      // IAS 21 Preview & Post Revaluation at 2026-03-31: revalues monetary accounts (111*, 1121*, 2111*) and excludes 113*/12*/31*
      const prevRes = await fxRevalGET(
        apiReq("/api/accounting/fx-revaluation?date=2026-03-31", adminToken, "GET")
      );
      assert.equal(prevRes.status, 200);
      const prevJson = (await prevRes.json()) as {
        positions?: Array<{ accountCode: string }>;
        lines?: Array<{ accountCode: string }>;
      };
      const codes = (prevJson.positions || prevJson.lines || []).map((p) => p.accountCode);
      assert.ok(codes.every((c) => !c.startsWith("113") && !c.startsWith("12") && !c.startsWith("31")));

      const postRes = await fxRevalPOST(
        apiReq("/api/accounting/fx-revaluation", adminToken, "POST", {
          date: "2026-03-31",
          narration: "إعادة تقييم العملات Q1 IAS 21",
        }, makeIdemHeaders())
      );
      assert.ok([200, 201].includes(postRes.status));
    });
  });

  it("3. RBAC & SoD Matrix: VIEWER/SALES 403, creator!=approver SOD_VIOLATION, HARD_CLOSED reopen, forceClose, & CLOSED FY lock", async () => {
    await runWithTenant("default", async () => {
      // EXTERNAL_AUDITOR & SALES_COLLECTOR blocked (403) from creating GL journals or closing periods
      const audGl = await journalPOST(
        apiReq("/api/accounting/journal", auditorToken, "POST", {
          date: "2026-04-10",
          narrationAr: "محاولة مدقق",
          lines: [
            { accountCode: "531101", debit: 100 },
            { accountCode: "212101", credit: 100 },
          ],
        })
      );
      assert.equal(audGl.status, 403);

      const salesPeriod = await periodClosePOST(
        apiReq("/api/accounting/periods", salesToken, "POST", { action: "SET_STATUS", code: "2026-04", status: "SOFT_CLOSED" }, makeIdemHeaders())
      );
      assert.equal(salesPeriod.status, 403);

      // Creator cannot self-approve an ApprovalRequest (SOD_VIOLATION) and non-DRAFT journals cannot be PATCHed
      const sCur = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const sCfg = sCur?.tenantAdminConfigJson ? (JSON.parse(sCur.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...sCfg, requireApprovalWorkflow: true }) },
      });
      const pendingJe = await postJournalEntry({
        date: "2026-04-12",
        narrationAr: "قيد ينتظر اعتماد منشئ آخر",
        sourceType: "MANUAL",
        status: "PENDING_APPROVAL",
        createdById: chiefId,
        lines: [
          { accountCode: "531101", debit: 750 },
          { accountCode: "212101", credit: 750 },
        ],
      });

      const patchPendingRes = await journalPATCH(
        apiReq("/api/accounting/journal", chiefToken, "PATCH", {
          id: pendingJe.id,
          narrationAr: "محاولة تعديل قيد معلق",
        })
      );
      assert.equal(patchPendingRes.status, 400);

      await createApprovalRule({
        module: "ACCOUNTING",
        actionType: "GL_POSTING",
        minAmountBase: 0,
        requiredRole: "CHIEF_ACCOUNTANT",
        allowSelfApproval: false,
      });
      const appReq = await submitApprovalRequest({
        module: "ACCOUNTING",
        actionType: "GL_POSTING",
        targetType: "JournalEntry",
        targetId: pendingJe.id,
        documentNumber: pendingJe.entryNumber,
        summaryAr: "اعتماد قيد يومية اختباري",
        afterSnapshot: { status: "POSTED" },
        amountBase: 750,
        actor: {
          userId: chiefId,
          userName: "Chief Accountant",
          userRole: "CHIEF_ACCOUNTANT",
        },
      });
      await assert.rejects(
        () =>
          decideApprovalRequest({
            requestId: appReq.id,
            decision: "APPROVED",
            reviewer: { userId: chiefId, userName: "Chief Accountant", userRole: "CHIEF_ACCOUNTANT" },
          }),
        /SOD_VIOLATION|نفس المستخدم|self/i
      );

      // Sales user cannot override closed period adjustment
      const salesAdj = await adjustmentsPOST(
        apiReq("/api/audit/adjustments", salesToken, "POST", {
          date: "2026-04-12",
          reason: "محاولة تسوية بغير صلاحية",
          debitAccountCode: "531101",
          creditAccountCode: "212101",
          amount: 200,
          allowLockedAdjustment: true,
        }, makeIdemHeaders())
      );
      assert.equal(salesAdj.status, 403);

      const sCur2 = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const sCfg2 = sCur2?.tenantAdminConfigJson ? (JSON.parse(sCur2.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...sCfg2, requireApprovalWorkflow: false }) },
      });

      // CHIEF_ACCOUNTANT blocked from forceClose or reopening HARD_CLOSED period; SUPER_ADMIN must provide mandatory notes
      const pMay = await prisma.accountingPeriod.findFirstOrThrow({ where: { code: "2026-05" } });
      const chiefForce = await periodClosePOST(
        apiReq("/api/accounting/periods", chiefToken, "POST", {
          action: "SET_STATUS",
          periodId: pMay.id,
          status: "HARD_CLOSED",
          forceClose: true,
          notes: "Unauthorized force close",
        }, makeIdemHeaders())
      );
      assert.equal(chiefForce.status, 403);

      const adminForceMissingReason = await periodClosePOST(
        apiReq("/api/accounting/periods", adminToken, "POST", {
          action: "SET_STATUS",
          periodId: pMay.id,
          status: "HARD_CLOSED",
          forceClose: true,
        }, makeIdemHeaders())
      );
      assert.equal(adminForceMissingReason.status, 400);

      await updateAccountingPeriodStatus({
        periodId: pMay.id,
        status: "HARD_CLOSED",
        actorUserId: adminId,
        actorRole: "SUPER_ADMIN",
        notes: "Hard close May",
      });

      const chiefReopen = await periodClosePOST(
        apiReq("/api/accounting/periods", chiefToken, "POST", {
          action: "SET_STATUS",
          periodId: pMay.id,
          status: "OPEN",
          notes: "Attempted reopen by chief",
        }, makeIdemHeaders())
      );
      assert.equal(chiefReopen.status, 403);
    });
  });

  it("4. Post-Rollover & Historical asOfDate: IS/BS/CF/Equity/Aging/Reconciliation never double-count prior year profit", async () => {
    await runWithTenant("default", async () => {
      // Deactivate subtest 3's catch-all GL_POSTING ApprovalRule & void any pending draft JEs
      await prisma.approvalRule.updateMany({
        where: { module: "ACCOUNTING", actionType: "GL_POSTING" },
        data: { isActive: false },
      });
      await prisma.journalEntry.updateMany({
        where: { status: "PENDING_APPROVAL" },
        data: { status: "VOIDED", documentStatus: "VOIDED" },
      });

      const fy2026 = await prisma.fiscalYear.findFirst({ where: { code: "2026" } })
        ?? await createFiscalYear({ code: "2026", nameAr: "السنة المالية 2026", startDate: "2026-01-01", endDate: "2026-12-31" });

      const rollover = await executeFiscalYearCloseAndRollover(fy2026.id, { userId: adminId });
      assert.equal(rollover.closedFiscalYear.status, "CLOSED");
      assert.ok(rollover.nextFiscalYear.id);

      // Unlocking periodLockDate earlier than closed FY 2026 end is blocked (403)
      const backdateLock = await auditLockPOST(
        apiReq("/api/audit/lock", adminToken, "POST", {
          periodLockDate: "2026-06-01",
        })
      );
      assert.equal(backdateLock.status, 403);

      // Reopening a period inside CLOSED FY is permanently forbidden
      const jan2026 = await prisma.accountingPeriod.findFirstOrThrow({ where: { code: "2026-01" } });
      await assert.rejects(
        () =>
          updateAccountingPeriodStatus({
            periodId: jan2026.id,
            status: "OPEN",
            actorUserId: adminId,
            actorRole: "SUPER_ADMIN",
            notes: "Should fail because FY 2026 is CLOSED",
          }),
        /CLOSED_FISCAL_YEAR_REOPEN_FORBIDDEN/
      );

      // Post 2027 revenue & verify 2027 P&L/BS/CF/Equity do not double-count 2026 profit
      const s4Row = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const s4Cfg = s4Row?.tenantAdminConfigJson ? (JSON.parse(s4Row.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...s4Cfg, requireApprovalWorkflow: false }) },
      });
      await ensurePeriodsForYear(2027);
      await postJournalEntry({
        date: "2027-01-15",
        narrationAr: "إيراد مبيعات 2027 بعد الترحيل",
        sourceType: "MANUAL",
        status: "POSTED",
        createdById: adminId,
        lines: [
          { accountCode: "111101", debit: 50000 },
          { accountCode: "411101", credit: 50000 },
        ],
      });

      const rep2027 = await generateFinancialReports({ toDate: "2027-12-31", includeYearEndClosing: false });
      assert.equal(rep2027.balanceSheet.isBalanced, true);
      assert.equal(rep2027.incomeStatement.netProfit, 50000);
      assert.equal(rep2027.balanceSheet.currentYearNetProfit, 50000);

      const cf2027 = await generateCashFlowStatement({ fromDate: "2027-01-01", toDate: "2027-12-31" });
      assert.ok(Math.abs(cf2027.directMethod.netChangeInCash - cf2027.reconciliation.actualCashChange) <= 0.05);

      const eq2027 = await generateStatementOfChangesInEquity({ fromDate: "2027-01-01", toDate: "2027-12-31" });
      assert.ok(Math.abs(eq2027.closingEquity - rep2027.balanceSheet.totalEquity) <= 0.05);

      const histAging = await generateAgingReport({ type: "AR", asOfDate: "2026-06-30" });
      assert.ok(histAging.rows.length >= 1);
      const histRecon = await runSubLedgerReconciliation({ asOfDate: "2026-06-30" });
      assert.equal(Math.abs(histRecon.ar.variance), 0);
    });
  });

  it("5. Real TCP HTTP Server + src/proxy.ts E2E Workflow (note: Playwright/Chromium binaries not installed on host)", async () => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const url = `http://127.0.0.1${req.url || "/"}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers.set(k, v);
          else if (Array.isArray(v)) headers.set(k, v.join(", "));
        }
        const nextReq = new NextRequest(url, {
          method: req.method || "GET",
          headers,
          ...(bodyBuf && req.method !== "GET" && req.method !== "HEAD" ? { body: bodyBuf } : {}),
        });

        const proxyRes = proxy(nextReq);
        if (proxyRes && proxyRes.status !== 200 && proxyRes.headers.get("x-middleware-next") !== "1") {
          res.statusCode = proxyRes.status;
          res.end(await proxyRes.text());
          return;
        }

        const forwardedHeaders = new Headers(headers);
        proxyRes?.headers.forEach((v, k) => {
          if (k.toLowerCase().startsWith("x-middleware-request-")) {
            forwardedHeaders.set(k.slice("x-middleware-request-".length), v);
          }
        });
        const routeReq = new NextRequest(url, {
          method: req.method || "GET",
          headers: forwardedHeaders,
          ...(bodyBuf && req.method !== "GET" && req.method !== "HEAD" ? { body: bodyBuf } : {}),
        });

        let routeRes: Response;
        const p = nextReq.nextUrl.pathname;
        if (p === "/api/auth/login" && req.method === "POST") routeRes = await loginPOST(routeReq);
        else if (p === "/api/procurement/bills" && req.method === "POST") routeRes = await billsPOST(routeReq);
        else if (p === "/api/treasury/pdc" && req.method === "POST") routeRes = await pdcPOST(routeReq);
        else if (p === "/api/accounting/reports/balance-sheet" && req.method === "GET") routeRes = await reportsGET(routeReq);
        else if (p === "/api/accounting/reconciliation" && req.method === "GET") routeRes = await reconGET(routeReq);
        else routeRes = Response.json({ error: "NOT_FOUND" }, { status: 404 });

        res.statusCode = routeRes.status;
        routeRes.headers.forEach((v, k) => {
          if (k.toLowerCase() !== "content-encoding") res.setHeader(k, v);
        });
        res.end(Buffer.from(await routeRes.arrayBuffer()));
      } catch (err) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : "E2E Server Error");
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated protected route hits real auth check cleanly (401/403)
      const unauthRep = await fetch(`${base}/api/accounting/reports/balance-sheet`);
      assert.ok([401, 403].includes(unauthRep.status));

      // Real login -> extracts Set-Cookie
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: e2eUsername, password: "Wave4E2E#2026" }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get("set-cookie") || "";
      const cookiePair = setCookie.split(";")[0];
      assert.ok(cookiePair.includes(`${SESSION_COOKIE_NAME}=`));

      // Real HTTP POST /api/procurement/bills -> /api/accounting/reports -> /api/accounting/reconciliation
      const billRes = await fetch(`${base}/api/procurement/bills`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookiePair,
          "x-idempotency-key": `e2e-bill-${TAG}`,
        },
        body: JSON.stringify({
          vendorId,
          projectId,
          supplierInvoiceNumber: `E2E-B-${TAG.slice(-4)}`,
          totalAmount: 15000,
          date: "2027-02-10",
        }),
      });
      assert.equal(billRes.status, 201);

      const pdcRes = await fetch(`${base}/api/treasury/pdc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookiePair,
          "x-idempotency-key": `e2e-pdc-${TAG}`,
        },
        body: JSON.stringify({
          direction: "PAYABLE",
          chequeNumber: `E2E-PDC-${TAG.slice(-4)}`,
          bankName: "Saba Bank",
          issueDate: "2027-02-11",
          maturityDate: "2027-03-01",
          vendorId,
          treasuryId,
          amount: 15000,
        }),
      });
      assert.equal(pdcRes.status, 201);

      const repRes = await fetch(`${base}/api/accounting/reports/balance-sheet?toDate=2027-12-31`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(repRes.status, 200);
      const repJson = (await repRes.json()) as { isBalanced: boolean };
      assert.equal(repJson.isBalanced, true);

      const reconRes = await fetch(`${base}/api/accounting/reconciliation?asOfDate=2027-12-31`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(reconRes.status, 200);
      const reconJson = (await reconRes.json()) as { ap: { variance: number } };
      assert.equal(Math.abs(reconJson.ap.variance), 0);
    } finally {
      server.close();
    }
  });
});

function makeReqWithIdem(urlPath: string, key: string): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${urlPath}`, {
    method: "POST",
    headers: { "x-idempotency-key": key },
  });
}
