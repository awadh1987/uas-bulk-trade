import "./_guardProdDb";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { resetTenantClientsForTests, runWithTenant } from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { signLicensePayload } from "../src/lib/licensing/licenseSigner";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { checkLicenseAndClock } from "../src/lib/licensing/guard";
import {
  applyCustomerDepositToInvoices,
  applyVendorAdvanceToBills,
  createTreasuryAccount,
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  postVendorPayment,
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
import {
  autoMatchBankReconciliationStatement,
  bouncePostDatedCheque,
  clearPostDatedCheque,
  createOrUpdateBankReconciliationStatement,
  createPettyCashFund,
  depositPostDatedCheque,
  finalizeBankReconciliationStatement,
  fundOrReplenishPettyCash,
  postBankReconciliationAdjustment,
  postPettyCashExpenseVoucher,
  reconcilePettyCashCount,
  registerPostDatedCheque,
} from "../src/lib/accounting/cashAndBankControlsEngine";
import {
  allocateLandedCost,
  calculateExpectedCreditLoss,
  evaluateAndPostInventoryNrv,
  postBadDebtProvisionRun,
  recoverWrittenOffBadDebt,
  writeOffBadDebtInvoice,
} from "../src/lib/accounting/ifrs9AndIas2ValuationEngine";
import { approveBudget, upsertBudget } from "../src/lib/accounting/budgetEngine";
import {
  createOrUpdateRecurringSchedule,
  executeDueAutoReversingJournals,
  runDueRecurringJournals,
} from "../src/lib/accounting/recurringAndAutoReverseEngine";
import { runSubLedgerReconciliation } from "../src/lib/accounting/reconciliationEngine";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import { recordStockLayerInTx, consumeStockLayersOutTx } from "../src/lib/inventoryGlBridge";
import { confirmPaymentAndIssueLicense, createSubscriptionOrder } from "../src/lib/billing/subscriptionService";
import {
  listSaasRevenueSchedules,
  recognizeDueSaasDeferredRevenue,
} from "../src/lib/billing/saasBillingGlEngine";
import { POST as billsPOST } from "../src/app/api/procurement/bills/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;

function makeAuthReq(
  urlPath: string,
  token: string,
  body: unknown
): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${urlPath}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=${token}`,
      "x-idempotency-key": `idem-${Date.now()}-${Math.random()}`,
    },
    body: JSON.stringify(body),
  });
}

describe("Wave 4 — Commercial Controls, Valuations, Budgets, Recurring/Auto-Reverse & IFRS 15", () => {
  let adminId = "";
  let adminToken = "";
  let projectId = "";
  let warehouseId = "";
  let cashTreasuryId = "";
  let bankTreasuryId = "";
  let bankGlAccountId = "";
  let customerId = "";
  let vendorId = "";
  let costCenterId = "";
  let unitId = "";

  before(async () => {
    const signedDefault = signLicensePayload({
      license_id: `LIC-W4-CTRL-${TAG}`,
      customer_name: "Wave 4 Test Enterprise",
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
        update: { legalNameAr: "Wave 4 Test Enterprise", legalNameEn: "Wave 4 Test Enterprise", isConfigured: true },
        create: { id: "default", legalNameAr: "Wave 4 Test Enterprise", legalNameEn: "Wave 4 Test Enterprise", isConfigured: true },
      });
      const licChk = await checkLicenseAndClock("local");
      assert.ok(licChk.allowed, `License check failed in before(): ${licChk.code} - ${licChk.error}`);
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        update: {
          negativeStockPolicy: "BLOCK",
          tenantAdminConfigJson: JSON.stringify({
            requireApprovalWorkflow: false,
            costingMethod: "FIFO",
            fiscalYearStart: "2026-01-01",
            fiscalYearEnd: "2026-12-31",
            budgetControlPolicy: "OFF",
          }),
        },
        create: {
          id: "default",
          negativeStockPolicy: "BLOCK",
          tenantAdminConfigJson: JSON.stringify({
            requireApprovalWorkflow: false,
            costingMethod: "FIFO",
            fiscalYearStart: "2026-01-01",
            fiscalYearEnd: "2026-12-31",
            budgetControlPolicy: "OFF",
          }),
        },
      });
      await ensurePeriodsForYear(2026);

      const admin = await prisma.user.create({
        data: {
          username: `w4_admin_${TAG}`,
          name: "Wave 4 Admin",
          fullName: "Wave 4 Chief Admin",
          email: `w4_admin_${TAG}@test.local`,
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
        (await prisma.project.findFirst({ where: { isActive: true }, orderBy: { createdAt: "asc" } })) ||
        (await prisma.project.create({
          data: { code: `PRJ-W4-${TAG}`, name: "مركز تجاري رئيسي", nameAr: "مركز تجاري رئيسي", nameEn: "Main Branch" },
        }));
      projectId = prj.id;

      const cc = await prisma.costCenter.create({
        data: {
          code: `CC-W4-${TAG.slice(-4)}`,
          nameAr: "مركز تكلفة مبيعات عدن",
          nameEn: "Aden Sales Cost Center",
          isActive: true,
        },
      });
      costCenterId = cc.id;

      const wh =
        (await prisma.warehouse.findFirst({ where: { isDefault: true } })) ||
        (await prisma.warehouse.create({
          data: { code: `WH-W4-${TAG.slice(-4)}`, nameAr: "المستودع الرئيسي", nameEn: "Main Warehouse", isDefault: true },
        }));
      warehouseId = wh.id;

      const uom =
        (await prisma.unitOfMeasure.findFirst({ where: { code: "PCS" } })) ||
        (await prisma.unitOfMeasure.create({
          data: { code: `PCS-${TAG.slice(-4)}`, nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
        }));
      unitId = uom.id;

      const { treasury: cashTr } = await createTreasuryAccount({
        nameAr: "صندوق تجاري ويف 4",
        type: "VAULT",
        currency: "YER",
        openingBalance: 0,
      });
      cashTreasuryId = cashTr.id;

      const { treasury: bankTr } = await createTreasuryAccount({
        nameAr: "بنك تجاري ويف 4",
        type: "BANK",
        currency: "YER",
        openingBalance: 0,
      });
      bankTreasuryId = bankTr.id;
      bankGlAccountId = bankTr.accountId;

      // Fund cash (500,000) & bank (1,000,000) from capital 311101
      await postJournalEntry({
        date: "2026-01-05",
        reference: `CAP-W4-${TAG.slice(-4)}`,
        narrationAr: "تمويل رأس مال افتتاحي لاختبارات Wave 4",
        sourceType: "MANUAL",
        createdById: adminId,
        status: "POSTED",
        lines: [
          { accountId: cashTr.accountId, debit: 500000, memo: "إيداع صندوق" },
          { accountId: bankTr.accountId, debit: 1000000, memo: "إيداع بنك" },
          { accountCode: "311101", credit: 1500000, memo: "رأس مال" },
        ],
      });

      const cust = await prisma.$transaction((tx) =>
        ensureCustomerWithAccountTx(tx, {
          name: `عميل ويف 4 ${TAG}`,
          nameEn: "Wave 4 Customer",
          phone: `770${TAG.slice(-6)}`,
        })
      );
      customerId = cust.id;

      const vend = await prisma.$transaction((tx) =>
        createVendorWithAccountTx(tx, {
          nameAr: `مورد ويف 4 ${TAG}`,
          nameEn: "Wave 4 Vendor",
          phone: `730${TAG.slice(-6)}`,
        })
      );
      vendorId = vend.id;
    });
  });

  after(async () => {
    await resetTenantClientsForTests();
    await defaultPrisma.$disconnect().catch(() => {});
  });

  it("1. Bank Reconciliation Statement: create, GL auto-match, fee/interest adjustment, and finalized lock", async () => {
    await runWithTenant("default", async () => {
      const bankFeeJe = await postJournalEntry({
        date: "2026-02-10",
        reference: "CHQ-DEP-881",
        narrationAr: "تحصيل شيك عميل في البنك",
        sourceType: "MANUAL",
        createdById: adminId,
        status: "POSTED",
        lines: [
          { accountId: bankGlAccountId, debit: 250000, memo: "شيك 881" },
          { accountCode: "311101", credit: 250000, memo: "مقابل إيداع" },
        ],
      });

      const stmt = await createOrUpdateBankReconciliationStatement({
        treasuryId: bankTreasuryId,
        statementDate: "2026-02-28",
        openingBalance: 0,
        closingBalance: 1255000, // 1,000,000 cap + 250,000 check + 5,000 unbooked bank interest
        lines: [
          {
            lineDate: "2026-02-10",
            reference: "CHQ-DEP-881",
            description: "إيداع شيك 881",
            debit: 0,
            credit: 250000,
          },
          {
            lineDate: "2026-01-05",
            reference: `CAP-W4-${TAG.slice(-4)}`,
            description: "تمويل رأس مال افتتاحي",
            debit: 0,
            credit: 1000000,
          },
          {
            lineDate: "2026-02-28",
            reference: "INT-FEB",
            description: "فوائد بنكية مكتسبة",
            debit: 0,
            credit: 5000,
          },
        ],
        createdById: adminId,
      });

      const auto = await autoMatchBankReconciliationStatement({
        statementId: stmt.id,
      });
      assert.equal(auto.matchedCount, 2, `Should auto-match 2 GL entries including ${bankFeeJe.entryNumber}`);

      const adj = await postBankReconciliationAdjustment({
        statementId: stmt.id,
        adjustmentType: "BANK_INTEREST",
        amount: 5000,
        description: "إثبات فائدة بنكية فبراير",
        date: "2026-02-28",
        createdById: adminId,
      });
      assert.ok(adj.journalEntry.id);

      const finalized = await finalizeBankReconciliationStatement({
        statementId: stmt.id,
        finalizedById: adminId,
      });
      assert.equal(finalized.status, "FINALIZED");
      assert.ok(Math.abs(Number(finalized.unreconciledDifference)) <= 0.05);

      await assert.rejects(
        () =>
          postBankReconciliationAdjustment({
            statementId: stmt.id,
            adjustmentType: "BANK_FEE",
            amount: 100,
            description: "Blocked after finalize",
          }),
        /FINALIZED/
      );
    });
  });

  it("2. PDC Receivable & Payable lifecycle (clear & bounce) with historical asOfDate tie-out", async () => {
    await runWithTenant("default", async () => {
      const { invoice: inv } = await postSalesInvoice({
        customerId,
        projectId,
        amount: 60000,
        date: "2026-03-01",
        dueDate: "2026-04-01",
        notes: "فاتورة مبيعات لاختبار الشيك المؤجل",
        createdById: adminId,
      });

      // Receive PDC #1 for 60,000 on 2026-03-02 (moves 1121 -> 112301)
      const pdcRecv = await registerPostDatedCheque({
        direction: "RECEIVABLE",
        chequeNumber: `PDC-R-${TAG.slice(-4)}`,
        bankName: "Kuraimi Bank",
        issueDate: "2026-03-02",
        maturityDate: "2026-03-20",
        customerId,
        treasuryId: bankTreasuryId,
        amount: 60000,
        allocations: [{ invoiceId: inv.id, amount: 60000 }],
        createdById: adminId,
      });
      assert.equal(pdcRecv.status, "RECEIVED");

      const invAfterPdc = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      assert.equal(Number(invAfterPdc.balanceDue), 0);

      // Verify historical subledger reconciliation as of 2026-03-05 while cheque is still HOLDING
      const recMid = await runSubLedgerReconciliation({ asOfDate: "2026-03-05" });
      assert.equal(Math.abs(recMid.ar.variance), 0, `Mid PDC AR variance: ${recMid.ar.variance}`);

      // Bounce PDC on 2026-03-21 -> reverses 112301 back to 1121 and restores invoice balanceDue = 60,000
      const bounced = await bouncePostDatedCheque({
        pdcId: pdcRecv.id,
        bounceDate: "2026-03-21",
        bounceReason: "عدم كفاية الرصيد",
      });
      assert.equal(bounced.pdc.status, "BOUNCED");
      const invAfterBounce = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      assert.equal(Number(invAfterBounce.balanceDue), 60000);

      // Register & clear a second PDC on 2026-03-25 -> clears 112301 -> Bank GL
      const pdcClear = await registerPostDatedCheque({
        direction: "RECEIVABLE",
        chequeNumber: `PDC-R2-${TAG.slice(-4)}`,
        bankName: "Kuraimi Bank",
        issueDate: "2026-03-22",
        maturityDate: "2026-03-25",
        customerId,
        treasuryId: bankTreasuryId,
        amount: 60000,
        allocations: [{ invoiceId: inv.id, amount: 60000 }],
        createdById: adminId,
      });
      await depositPostDatedCheque({ pdcId: pdcClear.id, treasuryId: bankTreasuryId });
      const cleared = await clearPostDatedCheque({
        pdcId: pdcClear.id,
        clearanceDate: "2026-03-25",
        treasuryId: bankTreasuryId,
        createdById: adminId,
      });
      assert.equal(cleared.pdc.status, "CLEARED");

      const recEnd = await runSubLedgerReconciliation({ asOfDate: "2026-03-31" });
      assert.equal(Math.abs(recEnd.ar.variance), 0);
    });
  });

  it("3. Petty Cash Imprest: float limits, expense vouchers, and cash-count shortage posting", async () => {
    await runWithTenant("default", async () => {
      const { fund } = await createPettyCashFund({
        nameAr: `عهدة فرع تعز ${TAG.slice(-4)}`,
        custodianUserId: adminId,
        custodianName: "أمين العهدة",
        imprestLimit: 50000,
        singleExpenseLimit: 15000,
        initialFloat: 40000,
        sourceTreasuryId: cashTreasuryId,
        costCenterId,
        createdById: adminId,
      });
      assert.equal(Number(fund.currentBalance), 40000);

      // Single expense limit enforcement (> 15,000 rejected)
      await assert.rejects(
        () =>
          postPettyCashExpenseVoucher({
            fundId: fund.id,
            amount: 20000,
            expenseAccountCode: "531101",
            description: "مشتريات قرطاسية كبيرة",
            createdById: adminId,
          }),
        /SINGLE_VOUCHER_LIMIT_EXCEEDED/
      );

      // Replenishment above imprest limit (40k + 20k > 50k rejected)
      await assert.rejects(
        () =>
          fundOrReplenishPettyCash({
            fundId: fund.id,
            amount: 20000,
            sourceTreasuryId: cashTreasuryId,
            createdById: adminId,
          }),
        /IMPREST_LIMIT_EXCEEDED/
      );

      const exp = await postPettyCashExpenseVoucher({
        fundId: fund.id,
        amount: 12000,
        expenseAccountCode: "531101",
        date: "2026-03-10",
        description: "ضيافة ومستلزمات مكتبية",
        createdById: adminId,
      });
      assert.equal(Number(exp.fund.currentBalance), 28000);

      // Counted 27,500 -> shortage 500 posted to 531301
      const countRes = await reconcilePettyCashCount({
        fundId: fund.id,
        countedAmount: 27500,
        date: "2026-03-31",
        description: "جرد شهري لصندوق العهدة",
        createdById: adminId,
      });
      assert.equal(countRes.variance, -500);
      assert.equal(Number(countRes.fund.currentBalance), 27500);
    });
  });

  it("4. Duplicate Supplier Invoice guard (409 block + audited override) & Separated Advances 213101/114101", async () => {
    await runWithTenant("default", async () => {
      const supInvNo = `SUP-INV-${TAG.slice(-4)}`;
      const res1 = await billsPOST(
        makeAuthReq("/api/procurement/bills", adminToken, {
          vendorId,
          projectId,
          supplierInvoiceNumber: supInvNo,
          totalAmount: 45000,
          date: "2026-04-02",
          notes: "فاتورة مورد أصلية",
        })
      );
      assert.equal(res1.status, 201);
      const { bill: b1 } = (await res1.json()) as { bill: { id: string } };

      // Duplicate without override -> 409 DUPLICATE_SUPPLIER_INVOICE
      const resDup = await billsPOST(
        makeAuthReq("/api/procurement/bills", adminToken, {
          vendorId,
          projectId,
          supplierInvoiceNumber: supInvNo,
          totalAmount: 45000,
          date: "2026-04-03",
        })
      );
      assert.equal(resDup.status, 409);
      const dupJson = (await resDup.json()) as { error?: string; errorCode?: string; code?: string };
      assert.ok(
        `${dupJson.error || ""} ${dupJson.errorCode || ""} ${dupJson.code || ""}`.includes("DUPLICATE_SUPPLIER_INVOICE")
      );

      // Explicit audited override succeeds
      const resOverride = await billsPOST(
        makeAuthReq("/api/procurement/bills", adminToken, {
          vendorId,
          projectId,
          supplierInvoiceNumber: supInvNo,
          overrideDuplicateSupplierInvoice: true,
          duplicateOverrideReason: "فاتورة مكررة لفرع منفصل مصادق عليها",
          totalAmount: 15000,
          date: "2026-04-03",
        })
      );
      assert.equal(resOverride.status, 201);

      // Unapplied customer receipt goes to 213101 Customer Deposits; vendor advance goes to 114101 Vendor Advances
      const { receipt: rcp } = await postCustomerReceipt({
        customerId,
        treasuryId: bankTreasuryId,
        amount: 30000,
        date: "2026-04-05",
        notes: "دفعة مقدمة من العميل",
        createdById: adminId,
      });
      assert.equal(rcp.unappliedAccountCode, "213101");

      const { voucher: pay } = await postVendorPayment({
        vendorId,
        treasuryId: bankTreasuryId,
        amount: 20000,
        date: "2026-04-05",
        notes: "دفعة مقدمة للمورد",
        createdById: adminId,
      });
      assert.equal(pay.unappliedAccountCode, "114101");

      const midRec = await runSubLedgerReconciliation({ asOfDate: "2026-04-06" });
      assert.equal(Math.abs(midRec.ar.variance), 0);
      assert.equal(Math.abs(midRec.customerDeposits.variance), 0);
      assert.equal(Math.abs(midRec.ap.variance), 0);
      assert.equal(Math.abs(midRec.vendorAdvances.variance), 0);

      // Settle customer deposit against a new invoice & vendor advance against bill b1
      const { invoice: invForDep } = await postSalesInvoice({
        customerId,
        projectId,
        amount: 30000,
        date: "2026-04-10",
        createdById: adminId,
      });
      await applyCustomerDepositToInvoices({
        receiptVoucherId: rcp.id,
        allocations: [{ invoiceId: invForDep.id, amount: 30000 }],
        date: "2026-04-11",
        createdById: adminId,
      });
      await applyVendorAdvanceToBills({
        paymentVoucherId: pay.id,
        allocations: [{ billId: b1.id, amount: 20000 }],
        date: "2026-04-11",
        createdById: adminId,
      });

      const afterRec = await runSubLedgerReconciliation({ asOfDate: "2026-04-15" });
      assert.equal(Math.abs(afterRec.ar.variance), 0);
      assert.equal(Math.abs(afterRec.ap.variance), 0);
      assert.equal(afterRec.customerDeposits.subLedgerBalance, 0);
      assert.equal(afterRec.vendorAdvances.subLedgerBalance, 0);
    });
  });

  it("5. IFRS 9 ECL provision, bad-debt write-off, recovery & IAS 2 Landed Cost + NRV write-down/reversal", async () => {
    await runWithTenant("default", async () => {
      // Aged overdue invoice (120 days old relative to 2026-06-30)
      const { invoice: oldInv } = await postSalesInvoice({
        customerId,
        projectId,
        amount: 40000,
        date: "2026-01-15",
        dueDate: "2026-02-01",
        createdById: adminId,
      });

      const preview = await calculateExpectedCreditLoss({ asOfDate: "2026-06-30" });
      assert.ok(preview.requiredAllowance > 0);
      const provRun = await postBadDebtProvisionRun({
        asOfDate: "2026-06-30",
        notes: "مخصص ائتمان Q2 IFRS 9",
        createdById: adminId,
      });
      assert.ok(provRun.run.id);
      assert.ok(provRun.run.journalEntryId);

      const wo = await writeOffBadDebtInvoice({
        invoiceId: oldInv.id,
        amountDoc: 40000,
        date: "2026-07-01",
        reason: "إفلاس العميل النهائي",
        createdById: adminId,
      });
      assert.equal(Number(wo.invoice.balanceDue), 0);

      const recov = await recoverWrittenOffBadDebt({
        invoiceId: oldInv.id,
        treasuryId: cashTreasuryId,
        amount: 10000,
        date: "2026-07-05",
        reason: "تحصيل تسوية جزئية",
        createdById: adminId,
      });
      assert.ok(recov.journalEntry.id);

      // Inventory Landed Cost & IAS 2 NRV
      const item = await prisma.inventoryItem.create({
        data: {
          sku: `NRV-ITEM-${TAG.slice(-4)}`,
          nameAr: "صنف تقييم صافي القيمة القابلة للتحقق",
          nameEn: "NRV Assessment Item",
          baseUnitId: unitId,
          defaultWarehouseId: warehouseId,
          purchasePrice: 1000,
          retailPrice: 1400,
        },
      });

      let lotId = "";
      await prisma.$transaction(async (tx) => {
        const res = await recordStockLayerInTx(tx, {
          itemId: item.id,
          warehouseId,
          enteredQty: 10,
          factorToBase: 1,
          qtyBase: 10,
          unitCostBase: 1000,
          movementType: "PURCHASE_IN",
          date: new Date("2026-05-01T10:00:00Z"),
          postGl: true,
          contraAccountCode: "215101",
          createdById: adminId,
          postJeFn: postJournalEntry,
        });
        lotId = res.lot.id;
        // Sell 4 units first -> 6 remaining on hand out of 10 initial
        await consumeStockLayersOutTx(tx, {
          itemId: item.id,
          warehouseId,
          enteredQty: 4,
          factorToBase: 1,
          qtyBase: 4,
          movementType: "SALE_OUT",
          date: new Date("2026-05-02T10:00:00Z"),
          postGl: true,
          createdById: adminId,
          postJeFn: postJournalEntry,
        });
      });

      // Allocate 2,000 freight/customs landed cost to lot (60% capitalized = 1,200; 40% already sold -> COGS = 800)
      const lcRes = await allocateLandedCost({
        date: "2026-05-03",
        allocationMethod: "VALUE",
        fundingSource: "CLEARING",
        freightBase: 1500,
        customsBase: 500,
        targets: [{ lotId }],
        createdById: adminId,
      });
      assert.equal(Number(lcRes.allocation.totalLandedCostBase), 2000);
      assert.equal(Number(lcRes.allocation.capitalizedInventoryBase), 1200);
      assert.equal(Number(lcRes.allocation.cogsExpensedBase), 800);

      // New unit cost = 1000 + 1200/6 = 1200; evaluate NRV at 900 -> write-down (1200 - 900)*6 = 1,800
      const nrvDown = await evaluateAndPostInventoryNrv({
        itemId: item.id,
        warehouseId,
        nrvPerUnitBase: 900,
        asOfDate: "2026-05-10",
        createdById: adminId,
      });
      assert.equal(Number(nrvDown.requiredWriteDown), 1800);
      assert.equal(Number(nrvDown.adjustmentDeltaBase), 1800);

      // Price recovers to 1500 (above cost 1200) -> full 1,800 allowance reversed cleanly, capped at historical cost!
      const nrvUp = await evaluateAndPostInventoryNrv({
        itemId: item.id,
        warehouseId,
        nrvPerUnitBase: 1500,
        asOfDate: "2026-05-20",
        createdById: adminId,
      });
      assert.equal(Number(nrvUp.requiredWriteDown), 0);
      assert.equal(Number(nrvUp.adjustmentDeltaBase), -1800);

      const invRec = await runSubLedgerReconciliation({ asOfDate: "2026-05-25" });
      assert.equal(Math.abs(invRec.inventory.variance), 0);
    });
  });

  it("6. Monthly Cost-Center Budgets (WARN vs BLOCK), Recurring & Auto-Reversing Journals across Closed Period, and SaaS IFRS 15", async () => {
    await runWithTenant("default", async () => {
      const expAcc = await prisma.account.findUniqueOrThrow({ where: { code: "531101" } });

      // Enable BLOCK budget policy inside tenantAdminConfigJson
      const curSettings = await prisma.systemSettings.findUnique({ where: { id: "default" } });
      const curCfg = curSettings?.tenantAdminConfigJson ? (JSON.parse(curSettings.tenantAdminConfigJson) as Record<string, unknown>) : {};
      await prisma.systemSettings.update({
        where: { id: "default" },
        data: { tenantAdminConfigJson: JSON.stringify({ ...curCfg, budgetControlPolicy: "BLOCK" }) },
      });

      const budget = await upsertBudget({
        budgetCode: `BUD-W4-${TAG.slice(-4)}`,
        nameAr: "موازنة المصروفات الإدارية 2026",
        fiscalYearCode: "2026",
        controlPolicy: "BLOCK",
        lines: [{ accountId: expAcc.id, costCenterId, month: 6, budgetedAmount: 5000 }],
        createdById: adminId,
      });
      await approveBudget({ budgetId: budget.id, approvedById: adminId });

      // Fund a petty cash fund in the same costCenterId and try spending 7,000 (> 5,000 budget) -> BLOCKED!
      const { fund: pcf } = await createPettyCashFund({
        nameAr: `عهدة موازنة ${TAG.slice(-4)}`,
        custodianName: "أمين الموازنة",
        imprestLimit: 50000,
        singleExpenseLimit: 50000,
        initialFloat: 20000,
        sourceTreasuryId: cashTreasuryId,
        costCenterId,
        createdById: adminId,
      });

      await assert.rejects(
        () =>
          postPettyCashExpenseVoucher({
            fundId: pcf.id,
            amount: 7000,
            expenseAccountCode: "531101",
            date: "2026-06-15",
            description: "مصروف يتجاوز الموازنة",
            costCenterId,
            createdById: adminId,
          }),
        /BUDGET_EXCEEDED_BLOCKED/
      );

      // With overrideBudget=true it succeeds cleanly
      const allowedOver = await postPettyCashExpenseVoucher({
        fundId: pcf.id,
        amount: 3000,
        expenseAccountCode: "531101",
        date: "2026-06-15",
        description: "مصروف ضمن الموازنة المعتمدة",
        costCenterId,
        createdById: adminId,
      });
      assert.ok(allowedOver.journalEntry.id);

      // Recurring Journal (MONTHLY) + Auto-Reversing Journal even when original month is HARD_CLOSED
      const sched = await createOrUpdateRecurringSchedule({
        nameAr: "قيد استحقاق إيجار شهري متكرر",
        frequency: "MONTHLY",
        startDate: "2026-07-01",
        autoPost: true,
        autoReverseNext: false,
        lines: [
          { accountCode: "531101", debit: 10000, memo: "مصروف إيجار" },
          { accountCode: "212101", credit: 10000, memo: "مصروف مستحق" },
        ],
        createdById: adminId,
      });
      const recRun1 = await runDueRecurringJournals({ asOfDate: "2026-07-15", scheduleId: sched.id, createdById: adminId });
      assert.equal(recRun1.postedCount, 1);
      const recRunDup = await runDueRecurringJournals({ asOfDate: "2026-07-20", scheduleId: sched.id, createdById: adminId });
      assert.equal(recRunDup.postedCount, 0);

      // Post an accrual on 2026-08-31 with autoReverseNextPeriod = true -> locks 2026-08 -> auto-reverses on 2026-09-01!
      const accrual = await postJournalEntry({
        date: "2026-08-31",
        narrationAr: "قيد استحقاق نهاية أغسطس يعكس تلقائياً في سبتمبر",
        sourceType: "MANUAL",
        status: "POSTED",
        autoReverseNextPeriod: true,
        createdById: adminId,
        lines: [
          { accountCode: "531101", debit: 8000, memo: "استحقاق كهرباء" },
          { accountCode: "212101", credit: 8000, memo: "مصروفات مستحقة" },
        ],
      });
      assert.equal(accrual.autoReverseDate?.toISOString().slice(0, 10), "2026-09-01");

      // HARD_CLOSE 2026-08 period via SUPER_ADMIN
      const augPeriod = await prisma.accountingPeriod.findFirstOrThrow({ where: { code: "2026-08" } });
      await updateAccountingPeriodStatus({
        periodId: augPeriod.id,
        status: "HARD_CLOSED",
        actorUserId: adminId,
        actorRole: "SUPER_ADMIN",
        notes: "إقفال أغسطس قبل الترحيل العكسي التلقائي",
      });

      const autoRev = await executeDueAutoReversingJournals({
        asOfDate: "2026-09-02",
        createdById: adminId,
      });
      assert.equal(autoRev.reversedCount, 1);

      // SaaS IFRS 15 Deferred Revenue Recognition
      await setTestFxRate("USD", 530, "2026-01-01");
      const prevDataDir = process.env.UAS_DATA_DIR;
      const saasTmp = fs.mkdtempSync("/tmp/uas-w4-saas-");
      process.env.UAS_DATA_DIR = path.join(saasTmp, "data");
      fs.mkdirSync(process.env.UAS_DATA_DIR, { recursive: true });
      try {
        const cleanTagSlug = TAG.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(-6);
        const created = await createSubscriptionOrder({
          idempotencyKey: `idem_w4_${TAG.slice(-8)}`,
          preferredSlug: `saas-w4-${cleanTagSlug}`,
          companyName: "شركة اشتراك سحابي ويف 4",
          plan: "pro",
          billingCycle: "MONTHLY",
          method: "BANK_TRANSFER",
          currency: "USD",
          contactEmail: `saas_${TAG}@test.local`,
        });
        await confirmPaymentAndIssueLicense(created.order.id, "MANUAL_VERIFIED");

        const schedulesBefore = await listSaasRevenueSchedules();
        assert.ok(schedulesBefore.totals.totalContractBase >= 30000);
        const recSaas = await recognizeDueSaasDeferredRevenue({
          asOfDate: new Date(Date.now() + 35 * 86_400_000),
          createdById: adminId,
        });
        assert.ok(recSaas.recognizedCount >= 1);
      } finally {
        if (prevDataDir === undefined) delete process.env.UAS_DATA_DIR;
        else process.env.UAS_DATA_DIR = prevDataDir;
        fs.rmSync(saasTmp, { recursive: true, force: true });
      }
    });
  });
});
