import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import {
  normalizeCatalogSearchText,
  searchTenantCatalogTypeahead,
} from "../src/lib/catalog/catalogSearchEngine";
import {
  computeTenderedCashSummary,
  convertDraftSalesInvoice,
  deleteDraftSalesInvoice,
  getDraftSalesInvoice,
  listDraftSalesInvoices,
  releaseDraftSoftHold,
  saveDraftSalesInvoice,
} from "../src/lib/sales/directSalesDraftEngine";
import { listPublishedClientCatalogBoardPage } from "../src/lib/clientPortal/catalogBoard";
import { withIdempotency } from "../src/lib/idempotencyGuard";
import { NextResponse } from "next/server";

const TEST_ACTOR = {
  userId: "u-test-admin",
  userRole: "SUPER_ADMIN",
  userDisplay: "مدير الاختبار",
};

async function seedBaseMasters() {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);

    const wh =
      (await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } })) ||
      (await tx.warehouse.create({
        data: {
          code: "WH-MAIN",
          nameAr: "المستودع الرئيسي",
          nameEn: "Main Warehouse",
          isDefault: true,
        },
      }));

    const pieceUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "PIECE" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
      }));

    const cartonUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "CARTON" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "CARTON", nameAr: "كرتون", nameEn: "Carton" },
      }));

    const customerA = await ensureCustomerWithAccountTx(tx, {
      name: "شركة النور التجارية",
      phone: "771000111",
      tenantSlug: "default",
    });
    const updatedCustomerA = await tx.customer.update({
      where: { id: customerA.id },
      data: { creditLimit: 2500 },
    });

    const customerB = await ensureCustomerWithAccountTx(tx, {
      name: "مؤسسة الأمل للتجارة",
      phone: "772000222",
      tenantSlug: "default",
    });

    const treasury = await tx.treasuryAccount.findFirst({ orderBy: { code: "asc" } });
    assert.ok(treasury, "Expected seeded TreasuryAccount");

    return {
      wh,
      pieceUnit,
      cartonUnit,
      customerA: updatedCustomerA,
      customerB,
      treasury,
    };
  });
}

test("1-letter Arabic/English normalized catalog type-ahead across 3,050+ items (no 1,000/2,500 cap) + zero portal cost leakage", async () => {
  const { wh, pieceUnit, cartonUnit } = await seedBaseMasters();

  // Verify normalization rules
  assert.equal(normalizeCatalogSearchText("شَايْ أَحْمَر عُلبَة ١٢٣"), "شاي احمر علبه 123");
  assert.equal(normalizeCatalogSearchText("إِبْرِيقٌ آليّ ى"), "ابريق الي ي");

  // Seed 3,050 filler commercial items cleanly in batches
  const fillerRows = Array.from({ length: 3050 }, (_, idx) => ({
    tenantSlug: "default",
    sku: `BULK-CAT-${String(idx + 1).padStart(5, "0")}`,
    barcode: `629000${String(idx + 100000).slice(-6)}1`,
    nameAr: `صنف تجاري قياسي رقم ${idx + 1}`,
    nameEn: `Standard Commercial Item ${idx + 1}`,
    brand: idx % 2 === 0 ? "علامة عامة" : "مورد تجاري",
    tagsJson: JSON.stringify(["تجاري", `دفعة-${idx % 10}`]),
    sectorType: "COMMERCIAL",
    itemType: "STOCKABLE",
    status: "ACTIVE",
    isActive: true,
    baseUnitId: pieceUnit.id,
    defaultWarehouseId: wh.id,
    purchasePrice: 50,
    wholesalePrice: 1200,
    retailPrice: 110,
  }));
  await prisma.inventoryItem.createMany({ data: fillerRows, skipDuplicates: true });

  // Create target item beyond #3,050 with diacritics, hamza, ya, ta-marbuta, alias, brand, tags, and carton/piece tiers
  const targetItem = await prisma.inventoryItem.create({
    data: {
      tenantSlug: "default",
      sku: "ZEBRA-TEA-9999",
      barcode: "6291041500213",
      nameAr: "شَايْ أَحْمَر مَلكِي — عُلبَة فاخِرَة",
      nameEn: "Royal Red Tea Luxury Box",
      brand: "ماركة الياقوت",
      tagsJson: JSON.stringify(["مشروبات", "ضيافة-فاخرة"]),
      sectorType: "COMMERCIAL",
      itemType: "STOCKABLE",
      status: "ACTIVE",
      isActive: true,
      baseUnitId: pieceUnit.id,
      defaultWarehouseId: wh.id,
      purchasePrice: 75,
      wholesalePrice: 1800,
      retailPrice: 170,
      conversions: {
        create: {
          unitId: cartonUnit.id,
          unitCode: "CARTON",
          unitName: "كرتون",
          factorToBase: 12,
          multiplierToBase: 12,
          sellPrice: 1800,
          bulkUnitPrice: 1800,
          partialUnitPrice: 170,
          isDefaultSalesUnit: true,
        },
      },
      barcodeAliases: {
        create: {
          tenantSlug: "default",
          barcode: "ALIAS-SUP-778899",
          symbology: "CODE128",
          aliasType: "SUPPLIER",
          isActive: true,
        },
      },
    },
  });

  await prisma.$transaction((tx) =>
    recordStockLayerInTx(tx, {
      itemId: targetItem.id,
      warehouseId: wh.id,
      enteredQty: 60,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 60,
      unitCostBase: 75,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: "OPEN-3050-TEST",
      postGl: false,
    })
  );

  // 1) 1-letter Arabic query ("ش") finds item beyond 3,050 items and bounds response <= 35
  const oneLetterRes = await searchTenantCatalogTypeahead({
    tenantSlugWhere: "default",
    query: "ش",
    warehouseId: wh.id,
    sectorType: "COMMERCIAL",
    limit: 35,
  });
  assert.ok(oneLetterRes.totalCatalogCount >= 3051, `Expected >= 3051 items, got ${oneLetterRes.totalCatalogCount}`);
  assert.ok(oneLetterRes.returnedCount <= 35, "Type-ahead response must remain bounded for mobile safety");
  const foundByOneLetter = oneLetterRes.items.find((i) => i.id === targetItem.id);
  assert.ok(foundByOneLetter, "1-letter Arabic search 'ش' must match item #3051 with diacritics");
  assert.equal(foundByOneLetter.availableBaseQty, 60);
  assert.ok(
    foundByOneLetter.unitTiers.some((t) => t.unitCode === "CARTON" && t.multiplierToBase === 12 && t.bulkUnitPrice === 1800),
    "Expected carton tier with multiplier 12 and bulkUnitPrice 1800"
  );
  assert.ok(
    foundByOneLetter.unitTiers.some((t) => t.unitCode === "PIECE" && t.multiplierToBase === 1 && t.partialUnitPrice === 170),
    "Expected piece tier with multiplier 1 and partialUnitPrice 170"
  );

  // 2) Normalized aleph/hamza/ya/ta-marbuta query ("شاي احمر علبه") matches diacriticized Arabic name
  const normRes = await searchTenantCatalogTypeahead({
    tenantSlugWhere: "default",
    query: "شاي احمر علبه",
    warehouseId: wh.id,
    sectorType: "COMMERCIAL",
    limit: 25,
  });
  assert.ok(normRes.items.some((i) => i.id === targetItem.id), "Normalized Arabic query must match diacriticized name");

  // 3) BarcodeAlias, brand, and tag queries all match item #3051
  const aliasRes = await searchTenantCatalogTypeahead({
    tenantSlugWhere: "default",
    query: "ALIAS-SUP-778899",
    warehouseId: wh.id,
    limit: 25,
  });
  assert.equal(aliasRes.items[0]?.id, targetItem.id);
  assert.equal(aliasRes.items[0]?.matchedBy, "BARCODE_EXACT");

  const brandRes = await searchTenantCatalogTypeahead({
    tenantSlugWhere: "default",
    query: "الياقوت",
    warehouseId: wh.id,
    limit: 25,
  });
  assert.ok(brandRes.items.some((i) => i.id === targetItem.id));

  const tagRes = await searchTenantCatalogTypeahead({
    tenantSlugWhere: "default",
    query: "ضيافه-فاخره",
    warehouseId: wh.id,
    limit: 25,
  });
  assert.ok(tagRes.items.some((i) => i.id === targetItem.id));

  // 4) Client portal board search supports 1-letter normalized Arabic & leaks ZERO purchasePrice/cost/margin
  await prisma.portalCatalogBoardItem.create({
    data: {
      inventoryItemId: targetItem.id,
      sku: targetItem.sku,
      titleAr: targetItem.nameAr,
      titleEn: targetItem.nameEn,
      gradeLabel: "درجة أولى",
      categoryLabel: "مشروبات",
      sectorType: "COMMERCIAL",
      unitCode: "CARTON",
      unitLabel: "كرتون",
      unitPrice: 1800,
      partialUnitPrice: 170,
      multiplierToBase: 12,
      currency: "YER",
      availabilityStatus: "AVAILABLE",
      isPublished: true,
    },
  });
  const portalPage = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    search: "شاي احمر",
    limit: 20,
  });
  assert.ok(portalPage.items.some((p) => p.sku === targetItem.sku));
  for (const p of portalPage.items) {
    assert.equal("purchasePrice" in p, false, "Client portal must never leak purchasePrice");
    assert.equal("margin" in p, false, "Client portal must never leak margin");
    assert.equal("avgUnitCostBase" in p, false, "Client portal must never leak internal cost");
  }
});

test("Draft save/resume/convert/delete, TTL soft-hold release, period-lock deferral, multi-ticket isolation, overrides audit, and idempotency", async () => {
  const { wh, pieceUnit, cartonUnit, customerA, customerB, treasury } = await seedBaseMasters();

  const item = await prisma.inventoryItem.create({
    data: {
      tenantSlug: "default",
      sku: `DRAFT-SKU-${Date.now()}`,
      nameAr: "أرز بسمتي ممتاز 10 كجم",
      nameEn: "Premium Basmati Rice 10kg",
      sectorType: "COMMERCIAL",
      itemType: "STOCKABLE",
      status: "ACTIVE",
      isActive: true,
      baseUnitId: pieceUnit.id,
      defaultWarehouseId: wh.id,
      purchasePrice: 100,
      wholesalePrice: 2000,
      retailPrice: 180,
      conversions: {
        create: {
          unitId: cartonUnit.id,
          unitCode: "CARTON",
          unitName: "كرتون",
          factorToBase: 12,
          multiplierToBase: 12,
          sellPrice: 2000,
          bulkUnitPrice: 2000,
          partialUnitPrice: 180,
        },
      },
    },
  });

  // Seed 100 base pieces @ 100 YER
  await prisma.$transaction((tx) =>
    recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 100,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 100,
      unitCostBase: 100,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: "OPEN-DRAFT-TEST",
      postGl: false,
    })
  );

  // Lock accounting period up to 2026-12-31
  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2026-12-31" },
    create: { id: "default", periodLockDate: "2026-12-31" },
  });

  const jeCountBeforeDrafts = await prisma.journalEntry.count();

  // 1) Multi-ticket isolation: Park Ticket #1 (Customer A, 2 cartons = 24 base held) AND Ticket #2 (Customer B, 1 carton = 12 base held)
  // Both dated 2026-06-15 inside locked period — MUST succeed without posting GL or failing on periodLockDate!
  const ticket1 = await saveDraftSalesInvoice({
    tenantSlug: "default",
    ticketId: "tkt-1",
    ticketLabel: "تذكرة #1",
    customerId: customerA.id,
    warehouseId: wh.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    settlementMode: "CASH",
    tenderedCash: 5000,
    treasuryAccountId: treasury.id,
    currency: "YER",
    date: "2026-06-15",
    softHoldEnabled: true,
    softHoldTtlMinutes: 30,
    items: [
      {
        itemId: item.id,
        description: item.nameAr,
        unitCode: "CARTON",
        unitLabel: "كرتون",
        factorToBase: 12,
        quantity: 2,
        unitPrice: 1900, // Price override from 2000 -> 1900 (total 3800)
        listUnitPrice: 2000,
        priceOverridden: true,
        priceOverrideReason: "خصم عميل جملة دائم",
        warehouseId: wh.id,
      },
    ],
    actor: TEST_ACTOR,
  });

  const ticket2 = await saveDraftSalesInvoice({
    tenantSlug: "default",
    ticketId: "tkt-2",
    ticketLabel: "تذكرة #2",
    customerId: customerB.id,
    warehouseId: wh.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    settlementMode: "CREDIT",
    treasuryAccountId: treasury.id,
    currency: "YER",
    date: "2026-06-15",
    softHoldEnabled: true,
    softHoldTtlMinutes: 30,
    items: [
      {
        itemId: item.id,
        description: item.nameAr,
        unitCode: "CARTON",
        unitLabel: "كرتون",
        factorToBase: 12,
        quantity: 1,
        unitPrice: 2000,
        warehouseId: wh.id,
      },
    ],
    actor: TEST_ACTOR,
  });

  // Zero JournalEntry rows posted by drafts
  assert.equal(await prisma.journalEntry.count(), jeCountBeforeDrafts);

  // Stock reserved = 24 + 12 = 36; available = 100 - 36 = 64; onHand unchanged = 100
  const balWithTwoHolds = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balWithTwoHolds?.onHandBaseQty), 100);
  assert.equal(Number(balWithTwoHolds?.reservedBaseQty), 36);
  assert.equal(Number(balWithTwoHolds?.availableBaseQty), 64);

  // Tenant scoping: another tenant sees 0 drafts
  const otherTenantDrafts = await listDraftSalesInvoices({ tenantSlug: "other_tenant" });
  assert.equal(otherTenantDrafts.drafts.length, 0);

  // Resume ticket1 cleanly
  const resumed1 = await getDraftSalesInvoice({ tenantSlug: "default", draftId: ticket1.id });
  assert.ok(resumed1);
  assert.equal(resumed1.ticketLabel, "تذكرة #1");
  assert.equal(resumed1.totalAmount, 3800);
  assert.equal(resumed1.softHold.enabled, true);

  // 2) Expired TTL soft-hold auto-release test (Ticket #3 with expiresAt in the past)
  const expiredDraft = await saveDraftSalesInvoice({
    tenantSlug: "default",
    ticketId: "tkt-expired",
    ticketLabel: "تذكرة #3 (منتهية)",
    customerId: customerB.id,
    warehouseId: wh.id,
    date: "2026-06-15",
    softHoldEnabled: true,
    softHoldTtlMinutes: 15,
    softHoldExpiresAt: new Date(Date.now() - 120_000).toISOString(),
    items: [
      {
        itemId: item.id,
        description: item.nameAr,
        unitCode: "PIECE",
        factorToBase: 1,
        quantity: 10,
        unitPrice: 180,
        warehouseId: wh.id,
      },
    ],
    actor: TEST_ACTOR,
  });
  // Before sweep: reserved = 36 + 10 = 46
  const balBeforeSweep = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balBeforeSweep?.reservedBaseQty), 46);

  // Listing drafts sweeps expired holds automatically -> reserved returns to 36
  const listedAfterSweep = await listDraftSalesInvoices({ tenantSlug: "default", actor: TEST_ACTOR });
  assert.ok(listedAfterSweep.expiredReleasedCount >= 1);
  const balAfterSweep = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterSweep?.reservedBaseQty), 36);
  assert.equal(Number(balAfterSweep?.availableBaseQty), 64);

  // Delete expired draft cleanly
  await deleteDraftSalesInvoice({ tenantSlug: "default", draftId: expiredDraft.id, actor: TEST_ACTOR });

  // 3) Converting Ticket #1 while periodLockDate = 2026-12-31 MUST fail (and NOT alter holds or delete draft)
  await assert.rejects(
    () =>
      convertDraftSalesInvoice({
        tenantSlug: "default",
        draftId: ticket1.id,
        skipApprovalCheck: true,
        actor: TEST_ACTOR,
      }),
    /PERIOD_LOCKED|مقفلة/
  );
  const balAfterBlockedConvert = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterBlockedConvert?.reservedBaseQty), 36, "Rolled-back conversion must preserve holds");

  // 4) Unlock period -> Convert Ticket #1:
  //    - Releases Ticket #1's 24-base hold and consumes 24 base -> onHand = 76, reserved = 12 (Ticket #2 untouched!), available = 64
  //    - Posts balanced Revenue + COGS JournalEntries
  //    - Creates single canonical ReceiptVoucher (0 InstallmentVouchers)
  //    - Calculates tenderedCash=5000, changeDue=1200 (5000 - 3800)
  //    - Logs DIRECT_SALE_PRICE_OVERRIDE and DIRECT_SALE_CASH_TENDER in ImmutableAuditLog
  await prisma.systemSettings.update({
    where: { id: "default" },
    data: { periodLockDate: "2025-12-31" },
  });

  const converted = await convertDraftSalesInvoice({
    tenantSlug: "default",
    draftId: ticket1.id,
    creditPaid: 3800,
    tenderedCash: 5000,
    skipApprovalCheck: true,
    actor: TEST_ACTOR,
  });

  assert.equal(converted.invoice.totalAmount, 3800);
  assert.equal(converted.invoice.paidAmount, 3800);
  assert.equal(converted.invoice.balanceDue, 0);
  assert.equal(converted.tenderedCash, 5000);
  assert.equal(converted.changeDue, 1200);
  assert.ok(converted.receipt?.voucherNumber, "Expected single canonical ReceiptVoucher");
  assert.equal(
    await prisma.installmentVoucher.count({ where: { voucherNo: converted.receipt.voucherNumber } }),
    0,
    "Must NEVER create duplicate InstallmentVoucher"
  );
  assert.equal(converted.priceOverridesCount, 1);

  const priceOverrideAudit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "DIRECT_SALE_PRICE_OVERRIDE", entityReference: converted.invoice.id },
  });
  assert.ok(priceOverrideAudit, "Expected DIRECT_SALE_PRICE_OVERRIDE in ImmutableAuditLog");

  // Verify Ticket #2 remained completely isolated and its 12-base soft hold is still intact!
  const balAfterTicket1Convert = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterTicket1Convert?.onHandBaseQty), 76);
  assert.equal(Number(balAfterTicket1Convert?.reservedBaseQty), 12);
  assert.equal(Number(balAfterTicket1Convert?.availableBaseQty), 64);

  const ticket2StillAlive = await getDraftSalesInvoice({ tenantSlug: "default", draftId: ticket2.id });
  assert.ok(ticket2StillAlive, "Ticket #2 must remain isolated and intact after Ticket #1 conversion");
  assert.equal(ticket2StillAlive.softHold.enabled, true);

  // Manual soft-hold release on Ticket #2 restores reserved -> 0, available -> 76
  const manualRel = await releaseDraftSoftHold({
    tenantSlug: "default",
    draftId: ticket2.id,
    actor: TEST_ACTOR,
  });
  assert.equal(manualRel.releasedLinesCount, 1);
  const balAfterTicket2Release = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterTicket2Release?.reservedBaseQty), 0);
  assert.equal(Number(balAfterTicket2Release?.availableBaseQty), 76);

  // Delete Ticket #2 cleanly
  await deleteDraftSalesInvoice({ tenantSlug: "default", draftId: ticket2.id, actor: TEST_ACTOR });

  // 5) Tendered cash helper edge cases
  assert.deepEqual(computeTenderedCashSummary({ paidAmount: 3800, tenderedCash: 5000 }), {
    paidAmount: 3800,
    tenderedCash: 5000,
    changeDue: 1200,
  });
  assert.deepEqual(computeTenderedCashSummary({ paidAmount: 3800, tenderedCash: null }), {
    paidAmount: 3800,
    tenderedCash: null,
    changeDue: 0,
  });

  // 6) Idempotency guard replay test (same X-Idempotency-Key executes handler exactly once)
  let executionCount = 0;
  const idemKey = `test-direct-idem-${Date.now()}`;
  const reqBody = JSON.stringify({ customerId: customerA.id, amount: 500 });
  const makeReq = () =>
    new NextRequest("http://localhost:3010/api/sales", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Idempotency-Key": idemKey,
      },
      body: reqBody,
    });

  const firstRes = await withIdempotency(makeReq(), async () => {
    executionCount++;
    return NextResponse.json({ createdId: "sale-idem-1", executionCount }, { status: 201 });
  });
  const secondRes = await withIdempotency(makeReq(), async () => {
    executionCount++;
    return NextResponse.json({ createdId: "sale-idem-2", executionCount }, { status: 201 });
  });

  assert.equal(executionCount, 1, "Idempotent handler must execute only once");
  assert.equal(firstRes.headers.get("X-Idempotency-Hit"), "false");
  assert.equal(secondRes.headers.get("X-Idempotency-Hit"), "true");
  const secondJson = (await secondRes.json()) as { createdId: string };
  assert.equal(secondJson.createdId, "sale-idem-1");
});
