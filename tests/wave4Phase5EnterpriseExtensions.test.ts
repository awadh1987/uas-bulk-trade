import "./_guardProdDb";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { resetTenantClientsForTests, runWithTenant } from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { createTreasuryAccount, postJournalEntry } from "../src/lib/accounting/ledgerService";
import { ensurePeriodsForYear } from "../src/lib/accounting/periodEngine";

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
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import { executeConsolidationRun, upsertConsolidationGroup } from "../src/lib/accounting/consolidationEngine";
import {
  closePosShiftAndPostZReport,
  openPosShift,
  recordPosShiftTransaction,
} from "../src/lib/pos/posShiftEngine";
import {
  executeMonthlyPayrollRun,
  grantEmployeeAdvance,
  settleEmployeeTerminationEosb,
  upsertHrEmployee,
} from "../src/lib/hr/payrollAndEosbEngine";
import { GET as consolidationGET } from "../src/app/api/accounting/consolidation/route";
import { GET as posGET } from "../src/app/api/pos/shifts/route";
import { GET as hrGET } from "../src/app/api/hr/payroll/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;

function makeGetReq(urlPath: string, token: string): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${urlPath}`, {
    method: "GET",
    headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
  });
}

describe("Wave 4 Phase 5 — Feature-Gated Consolidation, POS Shifts/Z-Report & HR Payroll/IAS 19 EOSB", () => {
  let adminId = "";
  let adminToken = "";
  let projectId = "";
  void projectId;
  let warehouseId = "";
  let treasuryId = "";
  let posItemId = "";
  let costCenterId = "";

  before(async () => {
    await runWithTenant("default", async () => {
      await ensure6GenerationCoaHierarchy();
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        update: {
          negativeStockPolicy: "BLOCK",
          tenantAdminConfigJson: JSON.stringify({
            requireApprovalWorkflow: false,
            costingMethod: "WEIGHTED_AVERAGE",
            fiscalYearStart: "2026-01-01",
            fiscalYearEnd: "2026-12-31",
            enableMultiCompanyConsolidation: false,
            enablePosShifts: false,
            enableHrPayrollEosb: false,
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
            enableMultiCompanyConsolidation: false,
            enablePosShifts: false,
            enableHrPayrollEosb: false,
          }),
        },
      });
      await ensurePeriodsForYear(2026);

      const admin = await prisma.user.create({
        data: {
          username: `p5_admin_${TAG}`,
          name: "Phase 5 Admin",
          fullName: "Phase 5 Admin",
          email: `p5_admin_${TAG}@test.local`,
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
        tenantId: "default",
        userDisplay: admin.fullName,
      });

      const prj =
        (await Promise.resolve({ id: "removed-project", code: "PRJ", nameAr: "محذوف", nameEn: "Removed", costCenterId: null, glAccountId: null })) ||
        (await Promise.resolve(({ id: "removed-project", code: "PRJ", name: "محذوف", nameAr: "محذوف", nameEn: "Removed", costCenterId: null, glAccountId: null })));
      projectId = prj.id;

      const cc = await prisma.costCenter.create({
        data: { code: `CC-P5-${TAG.slice(-4)}`, nameAr: "قسم الموارد البشرية", nameEn: "HR Cost Center", isActive: true },
      });
      costCenterId = cc.id;

      const wh =
        (await prisma.warehouse.findFirst({ where: { isDefault: true } })) ||
        (await prisma.warehouse.create({
          data: { code: `WH-P5-${TAG.slice(-4)}`, nameAr: "مستودع نقطة البيع", nameEn: "POS Warehouse", isDefault: true },
        }));
      warehouseId = wh.id;

      const uom =
        (await prisma.unitOfMeasure.findFirst({ where: { code: "PCS" } })) ||
        (await prisma.unitOfMeasure.create({
          data: { code: `P5U-${TAG.slice(-4)}`, nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
        }));

      const { treasury: tr } = await createTreasuryAccount({
        nameAr: "صندوق POS والرواتب P5",
        type: "VAULT",
        currency: "YER",
        openingBalance: 0,
      });
      treasuryId = tr.id;

      await postJournalEntry({
        date: "2026-01-05",
        narrationAr: "تمويل صندوق اختبارات Phase 5",
        sourceType: "MANUAL",
        status: "POSTED",
        createdById: adminId,
        lines: [
          { accountId: tr.accountId, debit: 2000000 },
          { accountCode: "311101", credit: 2000000 },
        ],
      });

      const item = await prisma.inventoryItem.create({
        data: {
          sku: `POS-SKU-${TAG.slice(-4)}`,
          nameAr: "منتج نقطة بيع",
          nameEn: "POS Retail Item",
          baseUnitId: uom.id,
          defaultWarehouseId: warehouseId,
          purchasePrice: 500,
          retailPrice: 800,
        },
      });
      posItemId = item.id;

      await prisma.$transaction((tx) =>
        recordStockLayerInTx(tx, {
          itemId: item.id,
          warehouseId,
          enteredQty: 20,
          factorToBase: 1,
          qtyBase: 20,
          unitCostBase: 500,
          movementType: "PURCHASE_IN",
          date: new Date("2026-02-01T10:00:00Z"),
          postGl: true,
          contraAccountCode: "215101",
          createdById: adminId,
          postJeFn: postJournalEntry,
        })
      );
    });
  });

  after(async () => {
    await resetTenantClientsForTests();
    await defaultPrisma.$disconnect().catch(() => {});
  });

  it("1. Enforces HTTP 403 FEATURE_EXTENSION_DISABLED when Phase 5 flags are off", async () => {
    await runWithTenant("default", async () => {
      const [r1, r2, r3] = await Promise.all([
        consolidationGET(makeGetReq("/api/accounting/consolidation", adminToken)),
        posGET(makeGetReq("/api/pos/shifts", adminToken)),
        hrGET(makeGetReq("/api/hr/payroll", adminToken)),
      ]);
      assert.equal(r1.status, 403);
      assert.equal(r2.status, 403);
      assert.equal(r3.status, 403);
      const j1 = (await r1.json()) as { code?: string };
      assert.equal(j1.code, "FEATURE_EXTENSION_DISABLED");
    });
  });

  it("2. Multi-Company Consolidation (IAS 21 USD->YER CTA, 20% NCI & IC Eliminations)", async () => {
    await runWithTenant("default", async () => {
      const sRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const sCfg = sRow?.tenantAdminConfigJson ? (JSON.parse(sRow.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...sCfg, enableMultiCompanyConsolidation: true }) },
      });
      await setTestFxRate("USD", 550, "2026-06-30");

      const group = await upsertConsolidationGroup({
        groupCode: `GRP-P5-${TAG.slice(-4)}`,
        nameAr: "مجموعة القمة التجارية القابضة",
        reportingCurrency: "YER",
        entities: [
          {
            entityCode: "PARENT-YE",
            entityNameAr: "الشركة الأم - اليمن",
            memberTenantSlug: "default",
            functionalCurrency: "YER",
            ownershipPct: 100,
            consolidationMethod: "FULL",
            isParent: true,
          },
          {
            entityCode: "SUB-USD",
            entityNameAr: "الشركة التابعة - دبي (80%)",
            functionalCurrency: "USD",
            ownershipPct: 80,
            consolidationMethod: "FULL",
            isParent: false,
            closingRateOverride: 550,
            averageRateOverride: 530,
            externalTrialBalance: [
              { code: "111201", nameAr: "بنك دولاري", type: "ASSET", debit: 1000, credit: 0 },
              { code: "115101", nameAr: "ذمم بين الشركات", type: "ASSET", debit: 200, credit: 0 },
              { code: "211101", nameAr: "موردون", type: "LIABILITY", debit: 0, credit: 100 },
              { code: "311101", nameAr: "رأس مال التابعة", type: "EQUITY", debit: 0, credit: 900 },
              { code: "411101", nameAr: "مبيعات", type: "REVENUE", debit: 0, credit: 500 },
              { code: "512201", nameAr: "تكلفة", type: "EXPENSE", debit: 300, credit: 0 },
            ],
          },
        ],
        eliminations: [
          {
            ruleType: "IC_RECEIVABLE_PAYABLE",
            sourceEntityCode: "SUB-USD",
            targetEntityCode: "PARENT-YE",
            debitAccountCode: "216101",
            creditAccountCode: "115101",
            eliminationAmountBase: 110000, // 200 USD * 550 closing rate
            description: "استبعاد أرصدة مدينة/دائنة بين الشركات",
          },
        ],
        createdById: adminId,
      });

      const { run, summary } = await executeConsolidationRun({
        groupId: group.id,
        asOfDate: "2026-06-30",
        createdById: adminId,
      });

      assert.equal(run.isBalanced, true);
      assert.ok(Number(run.ctaAmountBase) !== 0, "Expected non-zero IAS 21 CTA translation reserve");
      assert.ok(Number(run.nciEquityBase) > 0, "Expected 20% NCI equity allocation");
      assert.equal(Number(run.eliminationsTotal), 110000);
      assert.ok(Math.abs(summary.totals.netTrialSum) <= 0.05);
    });
  });

  it("3. POS Shift lifecycle: open, cash/card sales & return stock sync, cash count over/short Z-Report GL", async () => {
    await runWithTenant("default", async () => {
      const sRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const sCfg = sRow?.tenantAdminConfigJson ? (JSON.parse(sRow.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...sCfg, enablePosShifts: true }) },
      });

      const shift = await openPosShift({
        registerCode: `POS-${TAG.slice(-4)}`,
        warehouseId,
        treasuryId,
        costCenterId,
        cashierUserId: adminId,
        cashierName: "كاشير الوردية 1",
        openingFloatBase: 10000,
      });

      // Cash sale: 5 units * 800 = 4,000 (COGS 2,500)
      await recordPosShiftTransaction({
        shiftId: shift.id,
        txType: "SALE",
        paymentMethod: "CASH",
        itemId: posItemId,
        quantity: 5,
        unitPriceBase: 800,
        taxRatePct: 0,
      });

      // Card sale: 2 units * 800 = 1,600 (COGS 1,000)
      await recordPosShiftTransaction({
        shiftId: shift.id,
        txType: "SALE",
        paymentMethod: "CARD",
        itemId: posItemId,
        quantity: 2,
        unitPriceBase: 800,
        taxRatePct: 0,
      });

      // Return: 1 unit * 800 = 800 (restores 1 unit / 500 COGS)
      await recordPosShiftTransaction({
        shiftId: shift.id,
        txType: "RETURN",
        paymentMethod: "CASH",
        itemId: posItemId,
        quantity: 1,
        unitPriceBase: 800,
        taxRatePct: 0,
      });

      const sb = await prisma.stockBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: posItemId, warehouseId } },
      });
      assert.equal(Number(sb.onHandBaseQty), 14, "Expected 20 - 5 - 2 + 1 = 14 remaining units");

      // Expected cash = 10,000 + 4,000 - 800 = 13,200; counted 13,100 -> -100 cash shortage (531301)
      const closed = await closePosShiftAndPostZReport({
        shiftId: shift.id,
        countedCashBase: 13100,
        closedByUserId: adminId,
      });
      assert.equal(closed.shift.status, "CLOSED");
      assert.equal(Number(closed.shift.overShortBase), -100);
      assert.ok(closed.journalEntry?.id);
    });
  });

  it("4. HR Payroll & IAS 19 EOSB: employee advance, monthly payroll run with accruals, and termination settlement", async () => {
    await runWithTenant("default", async () => {
      const sRow = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const sCfg = sRow?.tenantAdminConfigJson ? (JSON.parse(sRow.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...sCfg, enableHrPayrollEosb: true }) },
      });

      const emp = await upsertHrEmployee({
        employeeCode: `EMP-${TAG.slice(-4)}`,
        fullNameAr: "طارق محمد الصبري",
        hireDate: "2025-01-01",
        basicSalaryBase: 120000,
        housingAllowance: 20000,
        transportAllowance: 10000,
        monthlyLeaveDays: 2.5, // monthly leave = 120,000 / 30 * 2.5 = 10,000
        eosbMonthsPerYear: 1.0, // monthly EOSB = 120,000 * 1 / 12 = 10,000
        costCenterId,
      });

      await grantEmployeeAdvance({
        employeeId: emp.id,
        amountBase: 25000,
        treasuryId,
        date: "2026-04-05",
        createdById: adminId,
      });

      const runRes = await executeMonthlyPayrollRun({
        periodCode: "2026-04",
        payDate: "2026-04-28",
        employeeAdjustments: [{ employeeId: emp.id, absenceDeduction: 0, advanceDeduction: 15000, taxWithheldBase: 5000 }],
        payNowTreasuryId: treasuryId,
        createdById: adminId,
      });
      assert.equal(runRes.run.status, "PAID");
      assert.ok(Number(runRes.run.totalEosbAccrualBase) >= 10000);
      assert.ok(runRes.payoutJournalEntry?.id);

      const empAfterPay = await prisma.hrEmployee.findUniqueOrThrow({ where: { id: emp.id } });
      assert.equal(Number(empAfterPay.advanceBalanceBase), 10000);
      assert.equal(Number(empAfterPay.accumulatedEosbBase), 10000);

      // Terminate employee with 12,000 final EOSB (10,000 from provision + 2,000 extra expense)
      const term = await settleEmployeeTerminationEosb({
        employeeId: emp.id,
        terminationDate: "2026-05-01",
        finalEosbSettlementBase: 12000,
        treasuryId,
        createdById: adminId,
      });
      assert.equal(term.employee.status, "TERMINATED");
      assert.equal(Number(term.employee.accumulatedEosbBase), 0);
      assert.ok(term.journalEntry.id);
    });
  });
});
