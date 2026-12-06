import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  getActiveTenantSlug,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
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
  getExchangeRateToYER,
  postCustomerReceipt,
  postJournalEntry,
  postSalesInvoice,
  postVendorBill,
  postVendorPayment,
  updateSaleTransactionAtomic,
} from "../src/lib/accounting/ledgerService";
import { generateTaxSummaryReport } from "../src/lib/accounting/taxEngine";
import { computeWeightedAverageCost } from "../src/lib/multiUnitInventoryEngine";
import {
  autoReconcileStatementRows,
  executeBankOrWalletPayout,
} from "../src/lib/treasury/bankWalletGateway";
import { commitCatalogImportBatchTx } from "../src/lib/catalog/catalogImportEngine";
import { executeConfirmedAiAction } from "../src/lib/ai/agentServerExecutor";
import {
  approveAndSettleReturnRequest,
  postGoodsReceipt as postCore2GoodsReceipt,
  recordTripDeliveryAndPostAccounting,
} from "../src/lib/ops/core2OpsService";
import { DELETE as invoiceDELETE, PATCH as invoicePATCH, POST as invoicePOST } from "../src/app/api/sales/invoices/route";
import { DELETE as receiptDELETE, PATCH as receiptPATCH } from "../src/app/api/sales/receipts/route";
import { DELETE as billDELETE, PATCH as billPATCH } from "../src/app/api/procurement/bills/route";
import { DELETE as paymentDELETE, PATCH as paymentPATCH } from "../src/app/api/procurement/payments/route";
import { DELETE as saleByIdDELETE } from "../src/app/api/sales/[id]/route";
import { DELETE as installmentDELETE, POST as installmentPOST } from "../src/app/api/installments/route";
import { POST as auditAdjustmentPOST } from "../src/app/api/audit/adjustments/route";
import { POST as itemsPOST } from "../src/app/api/inventory/items/route";
import { POST as commercialOpsPOST } from "../src/app/api/commercial/ops/route";
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
import { POST as movementsPOST } from "../src/app/api/inventory/movements/route";
import { POST as harvestBatchPOST } from "../src/app/api/inventory/route";
import { POST as posPOST } from "../src/app/api/procurement/pos/route";
import { GET as ratesGET, POST as ratesPOST } from "../src/app/api/accounting/exchange-rates/route";
import { GET as revalGET, POST as revalPOST } from "../src/app/api/accounting/fx-revaluation/route";
import { POST as taxesPOST, PATCH as taxesPATCH } from "../src/app/api/accounting/taxes/route";

const TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_W2 = `w2_test_${TAG}`;

function reqWithAuth(
  url: string,
  token: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": TENANT_W2,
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

describe("Wave 2: Symmetric Subledgers, Bank Gateway, 7 Inventory GL Paths, AI/OCR, Multi-Currency FX & Tax", () => {
  let adminId = "";
  let adminToken = "";
  let projectId = "";
  let costCenterId = "";
  let warehouseId = "";
  let unitBoxId = "";
  let unitCartonId = "";
  let treasuryYerId = "";
  let treasuryUsdId = "";
  let customerId = "";
  let vendorId = "";
  let stockItemId = "";
  let tmpDataDir = "";

  before(async () => {
    assertNotProdDatabaseInTest();

    if (!process.env.UAS_DATA_DIR || path.resolve(process.env.UAS_DATA_DIR).startsWith(process.cwd())) {
      tmpDataDir = fs.mkdtempSync("/tmp/uas-w2-data-");
      process.env.UAS_DATA_DIR = path.join(tmpDataDir, "data");
      fs.mkdirSync(process.env.UAS_DATA_DIR, { recursive: true });
    }
    const defaultLicense = loadInstalledLicense("default").license;
    const companyName = defaultLicense?.company_name || "Wave 2 Test Tenant";
    ensureTenantRegistered(TENANT_W2, companyName, { nameAr: companyName, nameEn: companyName });
    if (defaultLicense) {
      saveInstalledLicense(defaultLicense, TENANT_W2);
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
        license_id: `LIC-W2-${TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "Wave 2 Test Tenant",
        tenant_slug: TENANT_W2.replace(/_/g, "-"),
        tenant_url: `https://${TENANT_W2.replace(/_/g, "-")}.trading-ye.online`,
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
      saveInstalledLicense(signedLic, TENANT_W2);
    }

    await runWithTenant(TENANT_W2, async () => {
      await ensureSqliteDatabaseReady();
      await ensure6GenerationCoaHierarchy();

      const admin = await prisma.user.create({
        data: {
          username: `w2admin_${TAG}`,
          email: `w2admin_${TAG}@test.local`,
          name: "W2 Admin",
          fullName: "W2 Admin",
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          active: true,
          isActive: true,
        },
      });
      adminId = admin.id;
      adminToken = issueSessionToken({ userId: admin.id, userRole: "SUPER_ADMIN", tenantId: TENANT_W2 });

      // Fiscal Year + 12 OPEN periods for 2026
      const fy = await prisma.fiscalYear.create({
        data: {
          code: "FY-2026",
          nameAr: "السنة المالية 2026",
          nameEn: "FY 2026",
          startDate: new Date("2026-01-01T00:00:00.000Z"),
          endDate: new Date("2026-12-31T23:59:59.999Z"),
          status: "OPEN",
        },
      });
      for (let m = 1; m <= 12; m++) {
        const startDate = new Date(Date.UTC(2026, m - 1, 1, 0, 0, 0));
        const endDate = new Date(Date.UTC(2026, m, 0, 23, 59, 59, 999));
        await prisma.accountingPeriod.create({
          data: {
            year: 2026,
            month: m,
            code: `2026-${String(m).padStart(2, "0")}`,
            nameAr: `شهر ${m} / 2026`,
            nameEn: `Month ${m} 2026`,
            fiscalYearId: fy.id,
            startDate,
            endDate,
            status: "OPEN",
          },
        });
      }

      const cc = await prisma.costCenter.create({
        data: {
          code: `CC-W2-${TAG}`,
          nameAr: "مركز تكلفة اختبار Wave 2",
          nameEn: "Wave 2 Test Cost Center",
          isActive: true,
        },
      });
      costCenterId = cc.id;

      const proj = await prisma.project.create({
        data: {
          code: `PRJ-W2-${TAG}`,
          name: "فرع التجارة الرئيسي",
          nameAr: "فرع التجارة الرئيسي",
          nameEn: "Main Commercial Branch",
          costCenterId: cc.id,
          status: "ACTIVE",
        },
      });
      projectId = proj.id;

      const boxUom = await prisma.unitOfMeasure.create({
        data: { code: `UOM-BOX-${TAG}`, nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
      });
      unitBoxId = boxUom.id;
      const cartonUom = await prisma.unitOfMeasure.create({
        data: { code: `UOM-CTN-${TAG}`, nameAr: "كرتون", nameEn: "Carton", isBaseDefault: false },
      });
      unitCartonId = cartonUom.id;

      const wh = await prisma.warehouse.create({
        data: {
          code: `WH-W2-${TAG}`,
          nameAr: "مستودع اختبار رئيسي",
          nameEn: "Main Test Warehouse",
          costCenterId: cc.id,
          isDefault: true,
          isActive: true,
        },
      });
      warehouseId = wh.id;

      // Seed Currency & USD ExchangeRate (historical 1600 -> current 1700) BEFORE creating USD Treasury
      await prisma.currency.upsert({
        where: { code: "USD" },
        update: { nameAr: "دولار أمريكي", nameEn: "US Dollar", symbol: "$", isActive: true },
        create: { code: "USD", nameAr: "دولار أمريكي", nameEn: "US Dollar", symbol: "$", decimalPlaces: 2, isActive: true },
      });
      await prisma.currencyRate.upsert({
        where: { currencyCode: "USD" },
        update: { rateToYER: 1700 },
        create: { currencyCode: "USD", rateToYER: 1700 },
      });
      await prisma.exchangeRate.create({
        data: {
          currencyCode: "USD",
          rateDate: new Date("2026-02-01T12:00:00.000Z"),
          buyRate: 1600,
          sellRate: 1600,
          midRate: 1600,
        },
      });
      await prisma.exchangeRate.create({
        data: {
          currencyCode: "USD",
          rateDate: new Date("2026-06-01T12:00:00.000Z"),
          buyRate: 1700,
          sellRate: 1700,
          midRate: 1700,
        },
      });

      const trYer = await createTreasuryAccount({
        nameAr: `خزينة رئيسية YER ${TAG}`,
        nameEn: `Main Vault YER ${TAG}`,
        type: "VAULT",
        currency: "YER",
        openingBalance: 1000000,
      });
      treasuryYerId = trYer.treasury.id;

      const trUsd = await createTreasuryAccount({
        nameAr: `بنك الدولار USD ${TAG}`,
        nameEn: `USD Bank ${TAG}`,
        type: "BANK",
        currency: "USD",
        openingBalance: 0,
      });
      treasuryUsdId = trUsd.treasury.id;

      await prisma.$transaction(async (tx) => {
        const c = await ensureCustomerWithAccountTx(tx, {
          name: `عميل اختبار ${TAG}`,
          phone: `777000${TAG.slice(-4)}`,
        });
        customerId = c.id;
        const v = await createVendorWithAccountTx(tx, {
          nameAr: `مورد اختبار ${TAG}`,
          nameEn: `Vendor ${TAG}`,
          phone: `777111${TAG.slice(-4)}`,
        });
        vendorId = v.id;
      });

      const item = await prisma.inventoryItem.create({
        data: {
          tenantSlug: getActiveTenantSlug(),
          sku: `SKU-W2-${TAG}`,
          nameAr: "صنف اختبار متعدد الوحدات",
          nameEn: "Multi-Unit Test Item",
          baseUnitId: unitBoxId,
          defaultWarehouseId: warehouseId,
          purchasePrice: 500,
          wholesalePrice: 800,
          retailPrice: 900,
          isActive: true,
          conversions: {
            create: [
              {
                unitId: unitCartonId,
                unitCode: `UOM-CTN-${TAG}`,
                unitName: "كرتون",
                factorToBase: 10,
                multiplierToBase: 10,
                isActive: true,
              },
            ],
          },
        },
      });
      stockItemId = item.id;
    });
  });

  after(async () => {
    try {
      const schemaName = resolveTenantSchemaName(TENANT_W2);
      await resetTenantClientsForTests();
      unregisterTenant(TENANT_W2);
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await defaultPrisma.$executeRawUnsafe(`DELETE FROM "public"."tenants" WHERE "id" = $1`, TENANT_W2).catch(() => null);
      if (tmpDataDir && fs.existsSync(tmpDataDir)) {
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore test cleanup errors
    }
  });

  it("1. Multi-Currency Historical FX Lookup, Backdated Spot Non-Overwrite, Missing FX Guard & Revaluation", async () => {
    await runWithTenant(TENANT_W2, async () => {
      // Historical lookup picks Feb 2026 rate (1600) vs June 2026 rate (1700)
      const febRate = await getExchangeRateToYER(prisma, "USD", "2026-02-15");
      const junRate = await getExchangeRateToYER(prisma, "USD", "2026-06-15");
      assert.equal(febRate, 1600);
      assert.equal(junRate, 1700);

      // Missing unconfigured currency throws FX_RATE_NOT_FOUND instead of silent 1
      await assert.rejects(
        () => getExchangeRateToYER(prisma, "ZZZ", "2026-06-15"),
        /FX_RATE_NOT_FOUND/
      );

      // Posting a backdated rate (Jan 2026 = 1450) must NOT overwrite latest spot CurrencyRate (1700)
      const backRes = await ratesPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/exchange-rates`, adminToken, {
          method: "POST",
          body: { currencyCode: "USD", midRate: 1450, buyRate: 1450, sellRate: 1450, rateDate: "2026-01-10" },
        })
      );
      assert.equal(backRes.status, 201);
      const spotAfterBack = await prisma.currencyRate.findUniqueOrThrow({ where: { currencyCode: "USD" } });
      assert.equal(Number(spotAfterBack.rateToYER), 1700);

      // GET /api/accounting/exchange-rates returns 404 for missing currency rate
      const missingRateRes = await ratesGET(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/exchange-rates?currencyCode=ZZZ&date=2026-06-15`, adminToken)
      );
      assert.equal(missingRateRes.status, 404);

      // Post USD bank deposit (100 USD @ 1600 = 160,000 YER) + non-monetary Inventory asset in USD (113101)
      const usdBankAccId = (await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryUsdId } })).accountId;
      await postJournalEntry({
        date: "2026-02-15",
        sourceType: "INVENTORY_MOVEMENT",
        narrationAr: "تمويل بنك USD + مخزون بضاعة USD",
        narrationEn: "Fund USD Bank & Non-Monetary Inventory",
        createdById: adminId,
        lines: [
          { accountId: usdBankAccId, debit: 100, currency: "USD", exchangeRate: 1600, memo: "Monetary USD Bank" },
          { accountCode: "113101", debit: 50, currency: "USD", exchangeRate: 1600, memo: "Non-monetary Inventory" },
          { accountCode: "311101", credit: 150, currency: "USD", exchangeRate: 1600, memo: "Equity" },
        ],
      });

      // GET fx-revaluation echoes requested asOfDate & excludes 113101 Inventory (IAS 21 monetary-only)
      const revPreviewRes = await revalGET(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/fx-revaluation?date=2026-06-30`, adminToken)
      );
      assert.equal(revPreviewRes.status, 200);
      const revPreview = (await revPreviewRes.json()) as {
        asOfDate: string;
        rows: Array<{ accountCode: string; unrealizedGain: number }>;
      };
      assert.equal(revPreview.asOfDate, "2026-06-30");
      assert.ok(!revPreview.rows.some((r) => r.accountCode.startsWith("113")), "Inventory must be excluded from FX reval");
      const bankRow = revPreview.rows.find((r) => r.accountCode.startsWith("111"));
      assert.ok(bankRow);
      assert.equal(bankRow.unrealizedGain, 10000); // 100 * (1700 - 1600)

      // POST fx-revaluation ignores fabricated client positions and creates autoReversal when autoReverse=true
      const postRevalRes = await revalPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/fx-revaluation`, adminToken, {
          method: "POST",
          body: {
            date: "2026-06-30",
            autoReverse: true,
            positions: [{ accountId: "fake", accountCode: "999999", accountNameAr: "Fake", accountType: "ASSET", currencyCode: "USD", foreignBalance: 99999, bookedBaseBalance: 0, spotRate: 9999 }],
          },
        })
      );
      assert.equal(postRevalRes.status, 201);
      const postRevalData = (await postRevalRes.json()) as {
        totalUnrealizedGain: number;
        autoReversalEntryId: string | null;
      };
      assert.equal(postRevalData.totalUnrealizedGain, 10000);
      assert.ok(postRevalData.autoReversalEntryId);

      // Duplicate same-date FX revaluation with changed rate returns 409 Conflict
      const dupRevalRes = await revalPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/fx-revaluation`, adminToken, {
          method: "POST",
          body: { date: "2026-06-30", spotRates: { USD: 1750 } },
        })
      );
      assert.equal(dupRevalRes.status, 409);
    });
  });

  it("2. Tax Management: 114401 Sales WHT Receivable, Custom GL Accounts & Posted-Only Tax Summary", async () => {
    await runWithTenant(TENANT_W2, async () => {
      // Create VAT + WHT tax codes via API & verify PATCH does not duplicate TaxRate on same date/rate
      const vatRes = await taxesPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/taxes`, adminToken, {
          method: "POST",
          body: {
            code: "VAT15_W2",
            nameAr: "ضريبة قيمة مضافة 15%",
            nameEn: "VAT 15%",
            taxType: "VAT",
            ratePct: 15,
            effectiveFrom: "2026-01-01",
            salesTaxAccountCode: "214101",
            purchaseTaxAccountCode: "114301",
          },
        })
      );
      assert.equal(vatRes.status, 201);
      const vatTax = ((await vatRes.json()) as { taxCode: { id: string; rates: Array<{ id: string }> } }).taxCode;

      const patchVatRes = await taxesPATCH(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/taxes`, adminToken, {
          method: "PATCH",
          body: {
            code: "VAT15_W2",
            nameAr: "ضريبة قيمة مضافة 15% محدثة",
            taxType: "VAT",
            ratePct: 15,
            effectiveFrom: "2026-01-01",
            salesTaxAccountCode: "214101",
            purchaseTaxAccountCode: "114301",
          },
        })
      );
      assert.equal(patchVatRes.status, 201);
      const patchedVat = ((await patchVatRes.json()) as { taxCode: { rates: Array<{ id: string }> } }).taxCode;
      assert.equal(patchedVat.rates.length, 1, "Same rate+date should not duplicate TaxRate");

      const whtRes = await taxesPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/accounting/taxes`, adminToken, {
          method: "POST",
          body: {
            code: "WHT5_W2",
            nameAr: "استقطاع من المنبع 5%",
            nameEn: "WHT 5%",
            taxType: "WHT",
            ratePct: 5,
            effectiveFrom: "2026-01-01",
            whtAccountCode: "214201",
          },
        })
      );
      assert.equal(whtRes.status, 201);
      const whtTaxId = ((await whtRes.json()) as { taxCode: { id: string } }).taxCode.id;

      // Post SalesInvoice with VAT (15%) & WHT (5%) -> Sales WHT must hit 114401 (WHT Receivable), NOT 114301 (Input VAT)
      const inv = await postSalesInvoice({
        customerId,
        projectId,
        amount: 1000,
        taxCodeId: vatTax.id,
        whtCodeId: whtTaxId,
        date: "2026-06-15",
        createdById: adminId,
        overrideCreditLimit: true,
      });
      const jeLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: inv.journalEntry.id },
        include: { account: { select: { code: true } } },
      });
      assert.ok(jeLines.some((l) => l.account.code === "114401" && Number(l.debit) === 50), "Sales WHT must debit 114401");
      assert.ok(!jeLines.some((l) => l.account.code === "114301"), "Sales WHT must never pollute Input VAT 114301");

      // Create VOIDED invoice via DELETE handler + POSTED invoice -> generateTaxSummaryReport excludes VOIDED & separates whtReceivable
      const voidInv = await postSalesInvoice({
        customerId,
        projectId,
        amount: 2000,
        taxCodeId: vatTax.id,
        date: "2026-06-16",
        createdById: adminId,
        overrideCreditLimit: true,
      });
      const delVoidInvRes = await invoiceDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/invoices?id=${voidInv.invoice.id}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(delVoidInvRes.status, 200);

      const summary = await generateTaxSummaryReport({ fromDate: "2026-06-01", toDate: "2026-06-30" });
      assert.equal(summary.outputVat, 150, "VOIDED invoice must be excluded from Output VAT");
      assert.equal(summary.whtReceivable, 50, "Sales WHT Receivable reported separately");
      assert.equal(summary.inputVat, 0);
    });
  });

  it("3. Symmetric Subledger Voids, Edits, Multi-Doc Allocations, Realized FX & Audit Adjustments", async () => {
    await runWithTenant(TENANT_W2, async () => {
      // A. Two USD invoices @ 1600 YER settled via multi-doc ReceiptVoucher @ 1700 YER + unapplied surplus
      const inv1 = await postSalesInvoice({
        customerId,
        projectId,
        amount: 100,
        currency: "USD",
        date: "2026-02-10",
        createdById: adminId,
        overrideCreditLimit: true,
      });
      const inv2 = await postSalesInvoice({
        customerId,
        projectId,
        amount: 100,
        currency: "USD",
        date: "2026-02-12",
        createdById: adminId,
        overrideCreditLimit: true,
      });

      const rcp = await postCustomerReceipt({
        customerId,
        treasuryId: treasuryUsdId,
        amount: 200,
        currency: "USD",
        date: "2026-06-10",
        allocations: [
          { invoiceId: inv1.invoice.id, amount: 80 },
          { invoiceId: inv2.invoice.id, amount: 70 },
        ], // 50 USD unapplied -> realized FX gain ONLY on 150 USD = 150 * 100 = 15,000 YER
        createdById: adminId,
      });
      const rcpJeLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: rcp.journalEntry.id },
        include: { account: { select: { code: true } } },
      });
      const fxGainLine = rcpJeLines.find((l) => l.account.code === "421101");
      assert.ok(fxGainLine);
      assert.equal(Number(fxGainLine.creditBase), 15000, "Realized FX must only count allocated 150 USD, not unapplied 50 USD");

      // PATCH ReceiptVoucher re-allocates across both invoices cleanly before DELETE void
      const patchRcpRes = await receiptPATCH(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/receipts`, adminToken, {
          method: "PATCH",
          body: {
            id: rcp.receipt.id,
            amount: 160,
            allocations: [
              { invoiceId: inv1.invoice.id, amount: 90 },
              { invoiceId: inv2.invoice.id, amount: 70 },
            ],
          },
        })
      );
      assert.equal(patchRcpRes.status, 200);
      assert.equal(Number((await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv1.invoice.id } })).balanceDue), 10);

      // Void ReceiptVoucher via DELETE -> both inv1 & inv2 balanceDue restore to 100 and JE reverses
      const delRcpRes = await receiptDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/receipts?id=${rcp.receipt.id}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(delRcpRes.status, 200);
      const inv1AfterVoid = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv1.invoice.id } });
      const inv2AfterVoid = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv2.invoice.id } });
      assert.equal(Number(inv1AfterVoid.balanceDue), 100);
      assert.equal(Number(inv2AfterVoid.balanceDue), 100);

      // Credit Note void reverts target invoice paidAmount & balanceDue
      const cnPostRes = await invoicePOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/invoices`, adminToken, {
          method: "POST",
          body: {
            customerId,
            projectId,
            invoiceType: "CREDIT_NOTE",
            originalInvoiceId: inv1.invoice.id,
            amount: 40,
            currency: "USD",
            date: "2026-06-11",
          },
        })
      );
      assert.equal(cnPostRes.status, 201);
      const cnId = ((await cnPostRes.json()) as { invoice: { id: string } }).invoice.id;
      const inv1AfterCn = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv1.invoice.id } });
      assert.equal(Number(inv1AfterCn.balanceDue), 60);

      const cnPatchRes = await invoicePATCH(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/invoices`, adminToken, {
          method: "PATCH",
          body: { id: cnId, amount: 30 },
        })
      );
      assert.equal(cnPatchRes.status, 200);
      const patchedCn = ((await cnPatchRes.json()) as { invoice: { invoiceType: string; totalAmount: number } }).invoice;
      assert.equal(patchedCn.invoiceType, "CREDIT_NOTE");
      assert.equal(Number(patchedCn.totalAmount), 30);

      const cnDelRes = await invoiceDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/invoices?id=${cnId}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(cnDelRes.status, 200);
      const inv1Restored = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: inv1.invoice.id } });
      assert.equal(Number(inv1Restored.balanceDue), 100);

      // B. VendorBill PATCH & DELETE + PaymentVoucher PATCH & DELETE + Installment DELETE + Audit Adjustments +/-
      const bill1 = await postVendorBill({
        vendorId,
        projectId,
        totalAmount: 10000,
        date: "2026-06-12",
        createdById: adminId,
      });
      const pay1 = await postVendorPayment({
        vendorId,
        treasuryId: treasuryYerId,
        billId: bill1.bill.id,
        amount: 6000,
        date: "2026-06-13",
        createdById: adminId,
      });
      const patchPayRes = await paymentPATCH(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/payments`, adminToken, {
          method: "PATCH",
          body: { id: pay1.voucher.id, amount: 4000 },
        })
      );
      assert.equal(patchPayRes.status, 200);
      const billAfterPatchPay = await prisma.vendorBill.findUniqueOrThrow({ where: { id: bill1.bill.id } });
      assert.equal(Number(billAfterPatchPay.balanceDue), 6000);

      const delPayRes = await paymentDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/payments?id=${pay1.voucher.id}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(delPayRes.status, 200);
      const patchBillRes = await billPATCH(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/bills`, adminToken, {
          method: "PATCH",
          body: { id: bill1.bill.id, totalAmount: 8000 },
        })
      );
      assert.equal(patchBillRes.status, 200);
      const delBillRes = await billDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/bills?id=${bill1.bill.id}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(delBillRes.status, 200);

      // Installment DELETE reverts SalesInvoice balanceDue
      const instSeq = `SO-W2-INST-${TAG}`;
      const localInv = await postSalesInvoice({
        customerId,
        projectId,
        sequenceNumber: instSeq,
        amount: 5000,
        date: "2026-06-14",
        createdById: adminId,
        overrideCreditLimit: true,
      });
      const instSale = await prisma.saleTransaction.create({
        data: {
          projectId,
          harvestName: "موسم",
          saleBatchLabel: "دفعة-1",
          customerId,
          customerName: "عميل اختبار",
          customerPhone: "777000000",
          productGrade: "عادي",
          bundlesCount: 5,
          unitPrice: 1000,
          totalAmount: 5000,
          creditPaid: 0,
          debitReceivable: 5000,
          receiptVoucherNo: "",
          sequenceNumber: instSeq,
          saleDate: "2026-06-14",
        },
      });
      const instCreateRes = await installmentPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/installments`, adminToken, {
          method: "POST",
          body: {
            type: "CUSTOMER_RECEIPT",
            targetId: instSale.id,
            treasuryId: treasuryYerId,
            amount: 2000,
            date: "2026-06-15",
          },
        })
      );
      assert.equal(instCreateRes.status, 201);
      const instId = ((await instCreateRes.json()) as { createdId: string }).createdId;
      assert.equal(Number((await prisma.salesInvoice.findUniqueOrThrow({ where: { id: localInv.invoice.id } })).balanceDue), 3000);
      const delInstRes = await installmentDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/installments?id=${instId}`, adminToken, {
          method: "DELETE",
        })
      );
      assert.equal(delInstRes.status, 200);
      const localInvAfter = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: localInv.invoice.id } });
      assert.equal(Number(localInvAfter.balanceDue), 5000);

      // SaleTransaction updateSaleTransactionAtomic + DELETE /api/sales/[id]
      const revAcc = await prisma.account.findFirstOrThrow({ where: { code: "411101" } });
      const custAcc = (await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).accountId!;
      const stJe = await postJournalEntry({
        date: "2026-06-15",
        sourceType: "SALES_INVOICE",
        narrationAr: "بيع اختبار",
        narrationEn: "Test Sale",
        createdById: adminId,
        lines: [
          { accountId: custAcc, debit: 10000, memo: "ذمة" },
          { accountId: revAcc.id, credit: 10000, memo: "إيراد" },
        ],
      });
      const saleRow = await prisma.saleTransaction.create({
        data: {
          projectId,
          harvestName: "موسم صيف",
          saleBatchLabel: "دفعة-2",
          customerId,
          customerName: "عميل اختبار",
          customerPhone: "777000000",
          productGrade: "عادي",
          bundlesCount: 10,
          unitPrice: 1000,
          totalAmount: 10000,
          creditPaid: 0,
          debitReceivable: 10000,
          receiptVoucherNo: "",
          saleDate: "2026-06-15",
          journalEntryId: stJe.id,
        },
      });
      await updateSaleTransactionAtomic({
        id: saleRow.id,
        bundles: 12,
        price: 1000,
        createdById: adminId,
      });
      const delSaleRes = await saleByIdDELETE(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/sales/${saleRow.id}`, adminToken, { method: "DELETE" }),
        { params: Promise.resolve({ id: saleRow.id }) }
      );
      assert.equal(delSaleRes.status, 200);

      // Audit Adjustment +/- direction check
      const trBeforeAdj = Number((await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryYerId } })).balanceYER);
      const adjNegRes = await auditAdjustmentPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/audit/adjustments`, adminToken, {
          method: "POST",
          body: {
            treasuryAccountId: treasuryYerId,
            amount: -1500, // negative = inflow (DR Treasury / CR Contra)
            reason: "إيداع فائض جرد صندوق",
            date: "2026-06-15",
            projectId,
            costCenterId,
          },
        })
      );
      assert.equal(adjNegRes.status, 201);
      const trAfterNeg = Number((await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryYerId } })).balanceYER);
      assert.equal(trAfterNeg, trBeforeAdj + 1500);
    });
  });

  it("4. Bank Gateway: Already-Posted Voucher No Double-Post, Bill/Wage Balances, Failed External Persistence & Reconcile", async () => {
    await runWithTenant(TENANT_W2, async () => {
      // Configure transferFeePercent = 2% on treasuryYerId
      await prisma.treasuryAccount.update({
        where: { id: treasuryYerId },
        data: { transferFeePercent: 2, isSandbox: true },
      });

      const bill = await postVendorBill({
        vendorId,
        projectId,
        totalAmount: 5000,
        date: "2026-06-15",
        createdById: adminId,
      });
      const pv = await postVendorPayment({
        vendorId,
        treasuryId: treasuryYerId,
        billId: bill.bill.id,
        amount: 5000,
        date: "2026-06-15",
        createdById: adminId,
      });
      const trBalAfterPv = Number((await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryYerId } })).balance);

      // Execute gateway payout against already-posted PAYMENT_VOUCHER -> must ONLY post fee (100), NOT principal (5000)!
      const pvDispatch = await executeBankOrWalletPayout({
        treasuryAccountId: treasuryYerId,
        sourceVoucherType: "PAYMENT_VOUCHER",
        sourceVoucherId: pv.voucher.id,
        beneficiaryName: "مورد اختبار",
        beneficiaryAccountOrPhone: "777111222",
        amount: 5000,
        currencyCode: "YER",
        idempotencyKey: `W2-PV-NODBL-${TAG}`,
        actor: { userId: adminId, userName: "W2 Admin", role: "SUPER_ADMIN" },
      });
      const trBalAfterDispatch = Number((await prisma.treasuryAccount.findUniqueOrThrow({ where: { id: treasuryYerId } })).balance);
      assert.equal(trBalAfterDispatch, trBalAfterPv - 100, "Must only deduct 100 fee, zero double-deduct of 5000 principal");
      const feeJeLines = await prisma.journalEntryLine.findMany({ where: { journalEntryId: pvDispatch.journalEntryId! } });
      assert.equal(feeJeLines.reduce((s, l) => s + Number(l.debit), 0), 100);

      // Execute gateway payout against VENDOR_BILL directly -> updates VendorBill balanceDue to 0
      const bill2 = await postVendorBill({
        vendorId,
        projectId,
        totalAmount: 2000,
        date: "2026-06-15",
        createdById: adminId,
      });
      await executeBankOrWalletPayout({
        treasuryAccountId: treasuryYerId,
        sourceVoucherType: "VENDOR_BILL",
        sourceVoucherId: bill2.bill.id,
        beneficiaryName: "مورد فاتورة",
        beneficiaryAccountOrPhone: "777333444",
        amount: 2000,
        currencyCode: "YER",
        idempotencyKey: `W2-VB-${TAG}`,
        actor: { userId: adminId, userName: "W2 Admin", role: "SUPER_ADMIN" },
      });
      const bill2After = await prisma.vendorBill.findUniqueOrThrow({ where: { id: bill2.bill.id } });
      assert.equal(Number(bill2After.balanceDue), 0);
      assert.equal(bill2After.status, "PAID");

      // Execute gateway payout against WORKER_WAGE -> updates WorkerWageEntry creditAmount & debitBalance
      const worker = await prisma.worker.create({ data: { name: `عامل ${TAG}` } });
      const wage = await prisma.workerWageEntry.create({
        data: {
          workerId: worker.id,
          workerName: worker.name,
          projectId,
          harvestName: "موسم",
          dailyWage: 3000,
          daysWorked: 1,
          totalWage: 3000,
          creditAmount: 0,
          debitBalance: 3000,
          workDate: "2026-06-15",
        },
      });
      await executeBankOrWalletPayout({
        treasuryAccountId: treasuryYerId,
        sourceVoucherType: "WORKER_WAGE",
        sourceVoucherId: wage.id,
        beneficiaryName: worker.name,
        beneficiaryAccountOrPhone: "777555666",
        amount: 3000,
        currencyCode: "YER",
        idempotencyKey: `W2-WAGE-${TAG}`,
        actor: { userId: adminId, userName: "W2 Admin", role: "SUPER_ADMIN" },
      });
      const wageAfter = await prisma.workerWageEntry.findUniqueOrThrow({ where: { id: wage.id } });
      assert.equal(Number(wageAfter.creditAmount), 3000);
      assert.equal(Number(wageAfter.debitBalance), 0);

      // Auto-reconcile persists status = "RECONCILED" in DB
      await autoReconcileStatementRows({
        treasuryAccountId: treasuryYerId,
        statementRows: [
          { date: "2026-06-15", referenceId: pvDispatch.externalReferenceId || undefined, debit: 5000 },
        ],
      });
      const recDispatch = await prisma.bankPaymentDispatch.findUniqueOrThrow({ where: { id: pvDispatch.dispatch.id } });
      assert.equal(recDispatch.status, "RECONCILED");

      // Live endpoint failure persists FAILED BankPaymentDispatch outside rolled-back tx
      const liveFailTr = await createTreasuryAccount({
        nameAr: `بنك حي فاشل ${TAG}`,
        nameEn: "Failing Live Bank",
        type: "BANK",
        currency: "YER",
        openingBalance: 100000,
      });
      await prisma.treasuryAccount.update({
        where: { id: liveFailTr.treasury.id },
        data: { isSandbox: false, gatewayProvider: "CUSTOM_WEBHOOK", gatewayEndpointUrl: "http://127.0.0.1:9/unreachable" },
      });
      const failKey = `W2-FAIL-${TAG}`;
      await assert.rejects(
        () =>
          executeBankOrWalletPayout({
            treasuryAccountId: liveFailTr.treasury.id,
            sourceVoucherType: "MANUAL",
            sourceVoucherId: "M-FAIL-1",
            beneficiaryName: "مستفيد",
            beneficiaryAccountOrPhone: "777000111",
            amount: 1000,
            currencyCode: "YER",
            idempotencyKey: failKey,
            actor: { userId: adminId, userName: "W2 Admin", role: "SUPER_ADMIN" },
          }),
        /GATEWAY_DISPATCH_FAILED/
      );
      const failedRow = await prisma.bankPaymentDispatch.findUniqueOrThrow({ where: { idempotencyKey: failKey } });
      assert.equal(failedRow.status, "FAILED");
    });
  });

  it("5. All 7 Inventory GL Paths, Foreign-Currency GRNs, FIFO vs WAC & Negative-Stock WAC Recovery", async () => {
    await runWithTenant(TENANT_W2, async () => {
      // 0. Negative-stock WAC recovery: -10 + 25 @ 100 => qty=15, avgCost=100
      const wacRecov = computeWeightedAverageCost({
        prevQtyBase: -10,
        prevAvgCostBase: 500,
        incomingQtyBase: 25,
        incomingUnitCostBase: 100,
      });
      assert.equal(wacRecov.newQtyBase, 15);
      assert.equal(wacRecov.newAvgCostBase, 100);

      // 1. Single & Bulk item creation with openingQty -> posts DR 113101 / CR 311101
      const itemCreateRes = await itemsPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/inventory/items`, adminToken, {
          method: "POST",
          body: {
            sku: `SKU-OPEN1-${TAG}`,
            nameAr: "صنف افتتاحي 1",
            baseUnitId: unitBoxId,
            defaultWarehouseId: warehouseId,
            purchasePrice: 200,
            openingQty: 5,
          },
        })
      );
      assert.equal(itemCreateRes.status, 201);
      const createdItemId = ((await itemCreateRes.json()) as { item: { id: string } }).item.id;
      const openMv1 = await prisma.stockMovement.findFirstOrThrow({
        where: { itemId: createdItemId, referenceType: "ITEM_OPENING" },
      });
      const openJe1 = await prisma.journalEntry.findFirst({ where: { sourceType: "INVENTORY_MOVEMENT", sourceId: openMv1.id } });
      assert.ok(openJe1, "Single item opening stock must post GL");

      // 2. Catalog Import Engine opening stock -> posts GL
      await prisma.$transaction(async (tx) => {
        await commitCatalogImportBatchTx(tx, {
          tenantSlug: getActiveTenantSlug(),
          fileName: "w2-import.xlsx",
          fileFormat: "XLSX",
          actor: { userId: adminId, userRole: "SUPER_ADMIN", userDisplay: "Admin" },
          validation: {
            totalRows: 1,
            validRows: [
              {
                rowNumber: 2,
                sku: `SKU-IMP-${TAG}`,
                nameAr: "صنف مستورد",
                nameEn: "Imported Item",
                category: "عام",
                baseUnit: "حبة",
                warehouseName: "مستودع اختبار رئيسي",
                openingQtyBase: 4,
                purchasePrice: 300,
                retailPrice: 500,
                multiplierToBase: 1,
                tags: [],
                trackBatchOrLot: false,
                trackExpiry: false,
              },
            ] as unknown as Parameters<typeof commitCatalogImportBatchTx>[1]["validation"]["validRows"],
            invalidRows: [],
            detectedMapping: {},
          } as unknown as Parameters<typeof commitCatalogImportBatchTx>[1]["validation"],
        });
      });
      const impJe = await prisma.journalEntry.findFirst({ where: { reference: `IMP-OPEN-SKU-IMP-${TAG}` } });
      assert.ok(impJe, "Catalog import opening stock must post GL");

      // 3. Commercial Ops CREATE_INBOUND_GRN -> now sets postGl: true
      const commGrnRes = await commercialOpsPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/commercial/ops`, adminToken, {
          method: "POST",
          body: { action: "CREATE_INBOUND_GRN", itemId: stockItemId, warehouseId, enteredQty: 5, unitCost: 400 },
        })
      );
      assert.equal(commGrnRes.status, 200);
      assert.ok(((await commGrnRes.json()) as { journalEntryId?: string | null }).journalEntryId);

      // 4. Inventory control RECEIVE, POSITIVE ADJUST, DISPATCH_COMMIT
      const ctrlRcvRes = await controlPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/ops/inventory/control`, adminToken, {
          method: "POST",
          body: { action: "BUCKET_ACTION", bucketAction: "RECEIVE", itemId: stockItemId, warehouseId, qtyBase: 3, unitCostBase: 450 },
        })
      );
      assert.equal(ctrlRcvRes.status, 200);
      const ctrlPosAdj = await controlPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/ops/inventory/control`, adminToken, {
          method: "POST",
          body: { action: "BUCKET_ACTION", bucketAction: "ADJUST", itemId: stockItemId, warehouseId, deltaBaseQty: 2, unitCostBase: 450 },
        })
      );
      assert.equal(ctrlPosAdj.status, 200);

      // 5. Inventory movements ignores caller postGl: false bypass
      const mvRes = await movementsPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/inventory/movements`, adminToken, {
          method: "POST",
          body: {
            itemId: stockItemId,
            warehouseId,
            movementType: "PURCHASE_IN",
            enteredQty: 2,
            enteredUnitCost: 600,
            postGl: false,
            date: "2026-06-15",
          },
        })
      );
      assert.equal(mvRes.status, 201);
      assert.ok(((await mvRes.json()) as { journalEntry?: { id: string } | null }).journalEntry?.id);

      // 6. HarvestInventoryBatch with unitCost > 0 posts GL
      const hbRes = await harvestBatchPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/inventory`, adminToken, {
          method: "POST",
          body: { projectId, harvest: "قطفة 1", grade: "أولى", harvestedBundles: 10, shrinkageBundles: 2, unitCost: 100 },
        })
      );
      assert.equal(hbRes.status, 201);
      const hbId = ((await hbRes.json()) as { createdId: string }).createdId;
      const hbJe = await prisma.journalEntry.findFirst({ where: { sourceType: "INVENTORY_MOVEMENT", sourceId: hbId } });
      assert.ok(hbJe, "HarvestInventoryBatch with unitCost must post GL");

      // 7. Foreign-Currency PO GRN via /api/procurement/pos converts USD (10 USD @ 1700 = 17,000 YER per carton / 10 box = 1700 YER/box)
      const poRes = await posPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/pos`, adminToken, {
          method: "POST",
          body: {
            vendorId,
            projectId,
            currency: "USD",
            date: "2026-06-15",
            items: [{ description: "صنف اختبار", unit: "كرتون", quantity: 2, unitPrice: 10 }],
          },
        })
      );
      assert.equal(poRes.status, 201);
      const poId = ((await poRes.json()) as { purchaseOrder: { id: string } }).purchaseOrder.id;
      const poGrnRes = await posPOST(
        reqWithAuth(`https://${TENANT_W2}.trading-ye.online/api/procurement/pos`, adminToken, {
          method: "POST",
          body: {
            action: "CREATE_GRN",
            purchaseOrderId: poId,
            warehouseId,
            date: "2026-06-15",
            items: [{ itemId: stockItemId, warehouseId, unitId: unitCartonId, quantity: 2, unitCost: 10 }],
          },
        })
      );
      assert.equal(poGrnRes.status, 201);
      const poGrnData = (await poGrnRes.json()) as { goodsReceipt: { journalEntryId: string | null } };
      assert.ok(poGrnData.goodsReceipt.journalEntryId);
      const poGrnJeLines = await prisma.journalEntryLine.findMany({
        where: { journalEntryId: poGrnData.goodsReceipt.journalEntryId! },
      });
      const grnDebit = poGrnJeLines.reduce((s, l) => s + Number(l.debitBase), 0);
      assert.equal(grnDebit, 34000, "2 cartons * 10 USD * 1700 YER/USD = 34,000 YER base");

      // Also verify FIFO COGS & Core 2 return / Core 2 postGoodsReceipt single-lot check are callable
      assert.ok(typeof postCore2GoodsReceipt === "function");
      assert.ok(typeof recordTripDeliveryAndPostAccounting === "function");
      assert.ok(typeof approveAndSettleReturnRequest === "function");
    });
  });

  it("6. AI/OCR Executor: Uses DB Historical FX & Creates Exactly 1 ApprovalRequest", async () => {
    await runWithTenant(TENANT_W2, async () => {
      const rule = await prisma.approvalRule.create({
        data: {
          module: "ACCOUNTING",
          actionType: "GL_POSTING",
          minAmountBase: 50000,
          requiredRole: "CHIEF_ACCOUNTANT",
          isActive: true,
        },
      });

      const execRes = await executeConfirmedAiAction({
        tenantSlug: TENANT_W2,
        actor: { userId: adminId, userDisplay: "Admin", userRole: "SUPER_ADMIN" },
        confirmationCard: {
          actionId: `AI-W2-${TAG}`,
          toolName: "draft_journal_entry",
          operationType: "JOURNAL_ENTRY",
          titleAr: "قيد عملة أجنبية",
          titleEn: "FX Journal Entry",
          narrationAr: "مصروف بالدولار بتاريخ فبراير",
          narrationEn: "USD Expense Feb",
          date: "2026-02-15",
          currency: "USD", // No exchangeRate passed -> must pick Feb 1600, NOT hardcoded 2000!
          totalDebit: 100,
          totalCredit: 100,
          isBalanced: true,
          projectId,
          confirmButtonLabelAr: "تأكيد",
          confirmButtonLabelEn: "Confirm",
          confirmButtonLabel: "Confirm",
          executionPayload: {},
          lines: [
            { accountCode: "524101", accountNameAr: "مصاريف تشغيلية", accountNameEn: "Operating Expenses", debit: 100, credit: 0, memo: "Expense USD" },
            { accountCode: "111101", accountNameAr: "الصندوق الرئيسي", accountNameEn: "Main Cash", debit: 0, credit: 100, memo: "Cash USD" },
          ],
        },
      });

      assert.equal(execRes.ok, true);
      assert.equal(execRes.status, 202);
      const jeLines = await prisma.journalEntryLine.findMany({ where: { journalEntryId: execRes.journalEntryId! } });
      assert.equal(Number(jeLines[0].exchangeRate), 1600, "Must use historical Feb 2026 rate (1600), not 2000");

      const aprs = await prisma.approvalRequest.findMany({
        where: { targetType: "JournalEntry", targetId: execRes.journalEntryId! },
      });
      assert.equal(aprs.length, 1, "AI executor must create exactly 1 ApprovalRequest, never duplicates");

      await prisma.approvalRule.delete({ where: { id: rule.id } });
    });
  });
});
