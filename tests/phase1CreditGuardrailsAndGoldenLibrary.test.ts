import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { saveTenantFormConfig } from "../src/lib/clientPortal/portalConfig";
import {
  createPortalSubmission,
  PortalTradeError,
  type PortalClientContext,
} from "../src/lib/clientPortal/portalTradeService";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import {
  buildColumnMapping,
  commitCatalogImportBatchTx,
  validateCatalogImportRows,
} from "../src/lib/catalog/catalogImportEngine";
import {
  buildGoldenSectorLibraryWorkbookBuffer,
  seedGoldenSectorLibraryTx,
} from "../src/lib/catalog/goldenSectorLibraries";

test("Track 2B: Portal credit limit and overdue invoices support advisory warnings by default and 409 hard-block when enabled", async () => {
  const customer = await prisma.$transaction(async (tx) => {
    const c = await ensureCustomerWithAccountTx(tx, {
      name: "عميل اختبار الائتمان",
      phone: "775551122",
      tenantSlug: "default",
    });
    return tx.customer.update({
      where: { id: c.id },
      data: { creditLimit: 1000, pricingTier: "WHOLESALE" },
    });
  });

  // Create an overdue unpaid SalesInvoice (due 15 days ago, balanceDue = 600)
  const pastDate = new Date(Date.now() - 20 * 86400 * 1000);
  const pastDue = new Date(Date.now() - 10 * 86400 * 1000);
  await prisma.salesInvoice.create({
    data: {
      tenantSlug: "default",
      invoiceNumber: `INV-OVERDUE-${Date.now()}`,
      customerId: customer.id,
      date: pastDate,
      dueDate: pastDue,
      status: "POSTED",
      subTotal: 600,
      taxAmount: 0,
      totalAmount: 600,
      paidAmount: 0,
      balanceDue: 600,
      currency: "YER",
    },
  });

  const portalAccount = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      customerId: customer.id,
      fullName: "عميل اختبار الائتمان",
      phone: "775551122",
      normalizedPhone: "775551122",
      email: `credit.test.${Date.now()}@example.com`,
      normalizedEmail: `credit.test.${Date.now()}@example.com`,
      passwordHash: "hash",
      clientType: "WHOLESALE",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
    },
  });

  const boardItem = await prisma.portalCatalogBoardItem.create({
    data: {
      sku: `CR-SKU-${Date.now()}`,
      titleAr: "صنف اختبار ائتمان",
      categoryLabel: "مواد غذائية",
      sectorType: "COMMERCIAL",
      unitCode: "CARTON",
      unitLabel: "كرتون",
      unitPrice: 700,
      partialUnitPrice: 700,
      multiplierToBase: 1,
      currency: "YER",
      availabilityStatus: "AVAILABLE",
      isPublished: true,
    },
  });

  const ctx: PortalClientContext = {
    tenantSlug: "default",
    account: {
      id: portalAccount.id,
      customerId: customer.id,
      fullName: portalAccount.fullName,
      phone: portalAccount.phone,
      status: "ACTIVE",
      clientType: "WHOLESALE",
      sectorMode: "COMMERCIAL_ONLY",
    },
  };

  // 1. Default (advisory mode): order succeeds with credit & overdue warnings
  await saveTenantFormConfig({
    blockPortalOrdersOnCreditLimit: false,
    blockPortalOrdersOnOverdueInvoices: false,
  });
  const advisoryRes = await createPortalSubmission(ctx, {
    submissionType: "catalog_order",
    mode: "SUBMIT",
    sectorType: "COMMERCIAL",
    fulfillmentPreference: "branch_pickup",
    pickupLocation: "الفرع الرئيسي",
    lines: [{ catalogBoardItemId: boardItem.id, qty: 1, saleMode: "BULK" }],
  });
  assert.ok(advisoryRes.submission.id);
  assert.ok(
    advisoryRes.warnings.some((w) => w.includes("متأخر") || w.includes("Overdue")),
    "Advisory overdue warning expected"
  );
  assert.ok(
    advisoryRes.warnings.some((w) => w.includes("الحد الائتماني") || w.includes("Credit limit")),
    "Advisory credit limit warning expected"
  );

  // 2. Hard-block on credit limit
  await saveTenantFormConfig({
    blockPortalOrdersOnCreditLimit: true,
    blockPortalOrdersOnOverdueInvoices: false,
  });
  await assert.rejects(
    () =>
      createPortalSubmission(ctx, {
        submissionType: "catalog_order",
        mode: "SUBMIT",
        sectorType: "COMMERCIAL",
        fulfillmentPreference: "branch_pickup",
        pickupLocation: "الفرع الرئيسي",
        lines: [{ catalogBoardItemId: boardItem.id, qty: 1, saleMode: "BULK" }],
      }),
    (err: unknown) =>
      err instanceof PortalTradeError &&
      err.status === 409 &&
      err.code === "PORTAL_CREDIT_LIMIT_EXCEEDED"
  );

  // 3. Hard-block on overdue invoices
  await saveTenantFormConfig({
    blockPortalOrdersOnCreditLimit: false,
    blockPortalOrdersOnOverdueInvoices: true,
  });
  await assert.rejects(
    () =>
      createPortalSubmission(ctx, {
        submissionType: "catalog_order",
        mode: "SUBMIT",
        sectorType: "COMMERCIAL",
        fulfillmentPreference: "branch_pickup",
        pickupLocation: "الفرع الرئيسي",
        lines: [{ catalogBoardItemId: boardItem.id, qty: 1, saleMode: "BULK" }],
      }),
    (err: unknown) =>
      err instanceof PortalTradeError &&
      err.status === 409 &&
      err.code === "PORTAL_OVERDUE_INVOICES_BLOCK"
  );
});

test("Track 4A: minSellPrice import guardrail detects BELOW_MIN_SELL_PRICE and persists InventoryItem.minSellPrice", async () => {
  const rawRows: Array<Record<string, unknown>> = [
    {
      sku: "MIN-LOW-001",
      nameAr: "صنف أقل من الحد الأدنى",
      baseUnit: "حبة",
      bulkUnitPrice: 400,
      partialUnitPrice: 420,
      purchasePrice: 300,
      "الحد الأدنى لسعر البيع": 500,
    },
    {
      sku: "MIN-OK-002",
      nameAr: "صنف فوق الحد الأدنى",
      baseUnit: "حبة",
      bulkUnitPrice: 650,
      partialUnitPrice: 700,
      purchasePrice: 400,
      minSellPrice: 500,
    },
  ];

  const headers = Array.from(new Set(rawRows.flatMap((r) => Object.keys(r))));
  const detectedMapping = buildColumnMapping(headers);
  assert.equal(detectedMapping["الحد الأدنى لسعر البيع"], "minSellPrice");
  assert.equal(detectedMapping.minSellPrice, "minSellPrice");

  const validation = await prisma.$transaction((tx) =>
    validateCatalogImportRows(tx, {
      tenantSlug: "default",
      rawRows,
      detectedMapping,
      duplicatePolicy: "UPDATE",
    })
  );

  assert.equal(validation.validRows.length, 2);
  const lowRow = validation.validRows.find((r) => r.sku === "MIN-LOW-001");
  const okRow = validation.validRows.find((r) => r.sku === "MIN-OK-002");
  assert.ok(lowRow && okRow);
  assert.equal(lowRow.minSellPrice, 500);
  assert.ok(
    lowRow.pricingFlags?.includes("BELOW_MIN_SELL_PRICE"),
    "Row below minSellPrice must flag BELOW_MIN_SELL_PRICE"
  );
  assert.ok(
    validation.warnings.some((w) => w.sku === "MIN-LOW-001" && w.codes.includes("BELOW_MIN_SELL_PRICE"))
  );
  assert.equal(okRow.minSellPrice, 500);
  assert.ok(!okRow.pricingFlags?.includes("BELOW_MIN_SELL_PRICE"));

  await prisma.$transaction((tx) =>
    commitCatalogImportBatchTx(tx, {
      tenantSlug: "default",
      fileName: "min-sell-test.csv",
      fileFormat: "CSV",
      validation,
      duplicatePolicy: "UPDATE",
      actor: { userId: "usr-test", userDisplay: "Tester", userRole: "ADMIN" },
    })
  );

  const persisted = await prisma.inventoryItem.findUnique({
    where: { sku: "MIN-OK-002" },
    select: { minSellPrice: true },
  });
  assert.equal(Number(persisted?.minSellPrice), 500);
});

test("Track 4B: Golden Sector SKU Starter Library seeds idempotently and builds valid XLSX workbook", async () => {
  const firstRun = await prisma.$transaction((tx) =>
    seedGoldenSectorLibraryTx(tx, {
      presetCode: "BEVERAGES",
      actor: { userId: "usr-test", userDisplay: "مدير المخزون", userRole: "ADMIN" },
    })
  );
  assert.equal(firstRun.createdCount, 10);
  assert.equal(firstRun.skippedCount, 0);

  const sampleItem = await prisma.inventoryItem.findUnique({
    where: { sku: "GLD-BV-001" },
    include: { conversions: true },
  });
  assert.ok(sampleItem);
  assert.equal(Number(sampleItem.purchasePrice), 0);
  assert.ok(Number(sampleItem.minSellPrice) > 0);
  assert.ok(sampleItem.conversions.length >= 2);

  // Idempotent second run must skip all 10 existing SKUs
  const secondRun = await prisma.$transaction((tx) =>
    seedGoldenSectorLibraryTx(tx, {
      presetCode: "BEVERAGES",
      actor: { userId: "usr-test", userDisplay: "مدير المخزون", userRole: "ADMIN" },
    })
  );
  assert.equal(secondRun.createdCount, 0);
  assert.equal(secondRun.skippedCount, 10);

  const audit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "SEED_GOLDEN_SECTOR_LIBRARY", entityReference: "GoldenPreset:BEVERAGES" },
  });
  assert.ok(audit, "Golden library seeding must record ImmutableAuditLog");

  const wb = buildGoldenSectorLibraryWorkbookBuffer("ELECTRONICS_ACCESSORIES");
  assert.equal(wb.fileName, "uas-golden-catalog-electronics_accessories.xlsx");
  assert.ok(wb.buffer.byteLength > 1000);
});
