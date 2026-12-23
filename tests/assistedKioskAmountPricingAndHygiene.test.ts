import "./_guardProdDb";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { issueSessionToken } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import { pairKioskDevice } from "../src/lib/kiosk/kioskDeviceService";
import { confirmWalkInTicketToDraft } from "../src/lib/kiosk/walkInGateEngine";
import {
  convertDraftSalesInvoice,
  saveDraftSalesInvoice,
} from "../src/lib/sales/directSalesDraftEngine";
import { resolveLineAmountPricing } from "../src/lib/sales/amountPricingEngine";
import { WALKIN_CASH_GUEST_CODE } from "../src/lib/sales/walkInCustomerPolicy";
import { createClientGoodsRequest } from "../src/lib/clientPortal/portalService";
import {
  GET as kioskApiGet,
  POST as kioskApiPost,
} from "../src/app/api/portal/kiosk/route";
import { POST as salesApiPost } from "../src/app/api/sales/route";

const FORBIDDEN_INTERNAL_KEYS = [
  "purchasePrice",
  "avgUnitCostBase",
  "minSellPrice",
  "margin",
  "treasuryAccountId",
];

function assertNoInternalLeakage(payload: unknown, secretCostValue?: string) {
  const json = JSON.stringify(payload);
  for (const key of FORBIDDEN_INTERNAL_KEYS) {
    assert.equal(
      json.includes(`"${key}"`),
      false,
      `Found forbidden internal key "${key}" in public kiosk response`
    );
  }
  if (secretCostValue) {
    assert.equal(
      json.includes(secretCostValue),
      false,
      `Found forbidden internal cost value "${secretCostValue}" in public kiosk response`
    );
  }
}

async function seedTestWorld(tag: string) {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);

    // Ensure negativeStockPolicy is strictly BLOCK for stock-bucket checks
    await tx.systemSettings.upsert({
      where: { id: "default" },
      update: { negativeStockPolicy: "BLOCK" },
      create: {
        id: "default",
        negativeStockPolicy: "BLOCK",
      },
    });

    const wh =
      (await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } })) ||
      (await tx.warehouse.create({
        data: { code: `WH-${tag}`, nameAr: "المستودع الرئيسي", nameEn: "Main Warehouse", isDefault: true },
      }));

    const kgUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "KG" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "KG", nameAr: "كيلوجرام", nameEn: "Kilogram", isBaseDefault: false },
      }));

    const pieceUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "PIECE" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
      }));

    // 1) Divisible item (allowPartial: true, stepQty: 1 default -> supports arbitrary 4-decimal amount splits)
    const sugarItem = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `SUGAR-${tag}`,
        nameAr: `سكر سائب فاخر ${tag}`,
        nameEn: `Bulk Sugar ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: kgUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 678.91,
        wholesalePrice: 1000,
        retailPrice: 1000,
        minSellPrice: 800,
        allowPartial: true,
        stepQty: 1,
        minOrderQty: 1,
      },
    });

    // 2) Non-dividing price item (300 YER/kg) to test 100 / 300 = 0.3333 -> 99.99 + 0.01 explicit change
    const spiceItem = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `SPICE-${tag}`,
        nameAr: `بهارات مشكلة ${tag}`,
        nameEn: `Mixed Spices ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: kgUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 185,
        wholesalePrice: 300,
        retailPrice: 300,
        minSellPrice: 220,
        allowPartial: true,
        stepQty: 1,
        minOrderQty: 1,
      },
    });

    // 3) Indivisible item (allowPartial: false) -> blocks fractional amount split
    const sealedItem = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `SEALED-${tag}`,
        nameAr: `عبوة مختومة غير قابلة للتجزئة ${tag}`,
        nameEn: `Sealed Unit ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: pieceUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 700,
        wholesalePrice: 1000,
        retailPrice: 1000,
        minSellPrice: 850,
        allowPartial: false,
        stepQty: 1,
        minOrderQty: 1,
      },
    });

    // 4) Step-guarded divisible item (stepQty: 0.25)
    const quarterStepItem = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `QSTEP-${tag}`,
        nameAr: `بن يمني درجة أولى ${tag}`,
        nameEn: `Yemeni Coffee ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: kgUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 600,
        wholesalePrice: 1000,
        retailPrice: 1000,
        minSellPrice: 750,
        allowPartial: true,
        stepQty: 0.25,
        minOrderQty: 0.25,
      },
    });

    // Record exact opening stock layers
    await recordStockLayerInTx(tx, {
      itemId: sugarItem.id,
      warehouseId: wh.id,
      enteredQty: 2,
      enteredUnitId: kgUnit.id,
      factorToBase: 1,
      qtyBase: 2,
      unitCostBase: 678.91,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-SUGAR-${tag}`,
      postGl: false,
    });
    await recordStockLayerInTx(tx, {
      itemId: spiceItem.id,
      warehouseId: wh.id,
      enteredQty: 10,
      enteredUnitId: kgUnit.id,
      factorToBase: 1,
      qtyBase: 10,
      unitCostBase: 185,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-SPICE-${tag}`,
      postGl: false,
    });
    await recordStockLayerInTx(tx, {
      itemId: sealedItem.id,
      warehouseId: wh.id,
      enteredQty: 10,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 10,
      unitCostBase: 700,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-SEALED-${tag}`,
      postGl: false,
    });
    await recordStockLayerInTx(tx, {
      itemId: quarterStepItem.id,
      warehouseId: wh.id,
      enteredQty: 10,
      enteredUnitId: kgUnit.id,
      factorToBase: 1,
      qtyBase: 10,
      unitCostBase: 600,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-QSTEP-${tag}`,
      postGl: false,
    });

    const staffPasswordHash = hashPassword("StaffPass#2026");
    const salesStaff = await tx.user.create({
      data: {
        username: `cashier_${tag}`,
        email: `cashier_${tag}@example.test`,
        name: "أمين صندوق مساعد",
        fullName: "أمين صندوق مساعد",
        displayName: "أمين صندوق مساعد",
        role: "FIELD_ACCOUNTANT",
        passwordHash: staffPasswordHash,
        active: true,
        isActive: true,
      },
    });

    const auditorUser = await tx.user.create({
      data: {
        username: `auditor_${tag}`,
        email: `auditor_${tag}@example.test`,
        name: "مراجع خارجي",
        fullName: "مراجع خارجي",
        displayName: "مراجع خارجي",
        role: "EXTERNAL_AUDITOR",
        passwordHash: staffPasswordHash,
        active: true,
        isActive: true,
      },
    });

    const treasury = await tx.treasuryAccount.findFirst({ orderBy: { code: "asc" } });
    assert.ok(treasury, "Expected active TreasuryAccount");

    return {
      wh,
      kgUnit,
      pieceUnit,
      sugarItem,
      spiceItem,
      sealedItem,
      quarterStepItem,
      salesStaff,
      auditorUser,
      treasury,
    };
  });
}

test("Pure Decimal amountPricingEngine: derivedQty, catalog unitPrice preservation, divisibility/step guards, and explicit remainder (zero revenue plug)", () => {
  // Exact split: 500 / 1000 = 0.5
  const exact = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 1000,
    requestedAmount: 500,
    factorToBase: 1,
    allowPartial: true,
    stepQty: 1,
  });
  assert.equal(exact.ok, true);
  if (exact.ok) {
    assert.equal(exact.unitPrice, 1000);
    assert.equal(exact.derivedQty, 0.5);
    assert.equal(exact.derivedBaseQty, 0.5);
    assert.equal(exact.effectiveLineTotal, 500);
    assert.equal(exact.changeOrAdvanceRemainder, 0);
  }

  // Non-terminating division: 100 / 300 = 0.3333 -> 99.99 line total + 0.01 explicit change/advance (NO silent revenue plug)
  const repeating = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 300,
    requestedAmount: 100,
    factorToBase: 1,
    allowPartial: true,
  });
  assert.equal(repeating.ok, true);
  if (repeating.ok) {
    assert.equal(repeating.unitPrice, 300);
    assert.equal(repeating.derivedQty, 0.3333);
    assert.equal(repeating.effectiveLineTotal, 99.99);
    assert.equal(repeating.changeOrAdvanceRemainder, 0.01);
  }

  // Indivisible item guard (allowPartial: false)
  const indivisibleFail = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 1000,
    requestedAmount: 500,
    allowPartial: false,
  });
  assert.equal(indivisibleFail.ok, false);
  if (!indivisibleFail.ok) {
    assert.equal(indivisibleFail.code, "ITEM_NOT_DIVISIBLE");
  }

  // Indivisible item allows exact integer multiple (2000 / 1000 = 2)
  const indivisibleOk = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 1000,
    requestedAmount: 2000,
    allowPartial: false,
  });
  assert.equal(indivisibleOk.ok, true);
  if (indivisibleOk.ok) {
    assert.equal(indivisibleOk.derivedQty, 2);
  }

  // Step guard: stepQty = 0.25 rejects 300/1000 = 0.3 with suggestion 0.25 (250, remainder 50)
  const stepFail = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 1000,
    requestedAmount: 300,
    allowPartial: true,
    stepQty: 0.25,
  });
  assert.equal(stepFail.ok, false);
  if (!stepFail.ok) {
    assert.equal(stepFail.code, "STEP_QTY_VIOLATION");
    assert.equal(stepFail.suggestedQty, 0.25);
    assert.equal(stepFail.suggestedAmount, 250);
    assert.equal(stepFail.suggestedRemainder, 50);
  }

  // Step guard: stepQty = 0.25 accepts 250/1000 = 0.25
  const stepOk = resolveLineAmountPricing({
    pricingMode: "AMOUNT",
    unitPrice: 1000,
    requestedAmount: 250,
    allowPartial: true,
    stepQty: 0.25,
  });
  assert.equal(stepOk.ok, true);
  if (stepOk.ok) {
    assert.equal(stepOk.derivedQty, 0.25);
    assert.equal(stepOk.effectiveLineTotal, 250);
  }
});

test("Staff-Assisted Kiosk RBAC, assistedByUserId + ImmutableAuditLog, amount-based lines, stock-bucket checks, and zero cost/margin leakage", async () => {
  const tag = `ASST${Date.now().toString(36)}`;
  const { sugarItem, sealedItem, quarterStepItem, salesStaff, auditorUser } =
    await seedTestWorld(tag);

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة كاونتر مساعدة",
    mode: "PAIRED_KIOSK",
    screenMode: "KIOSK_GATE",
    actor: { userId: salesStaff.id, userRole: salesStaff.role, userDisplay: salesStaff.name },
  });

  const baseHeaders = {
    "x-kiosk-device-id": paired.device.deviceId,
    "x-kiosk-token": paired.pairingToken,
    "content-type": "application/json",
  };

  // 1) Unauthenticated GET ?action=assisted_session -> 401
  const unauthSessRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=assisted_session", {
      headers: baseHeaders,
    })
  );
  assert.equal(unauthSessRes.status, 401);

  // 2) Unauthenticated POST ASSISTED_REGISTER_GOODS -> 401
  const unauthPostRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        items: [{ itemId: sugarItem.id, description: sugarItem.nameAr, unitCode: "KG", pricingMode: "AMOUNT", requestedAmount: 500, quantity: 0.5 }],
      }),
    })
  );
  assert.equal(unauthPostRes.status, 401);

  // 3) Read-only EXTERNAL_AUDITOR -> 403 Forbidden
  const auditorToken = issueSessionToken({
    userId: auditorUser.id,
    userRole: auditorUser.role,
    userDisplay: auditorUser.name,
    tenantId: "default",
  });
  const forbiddenRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { ...baseHeaders, cookie: `uas_session=${encodeURIComponent(auditorToken)}` },
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        items: [{ itemId: sugarItem.id, description: sugarItem.nameAr, unitCode: "KG", pricingMode: "AMOUNT", requestedAmount: 500, quantity: 0.5 }],
      }),
    })
  );
  assert.equal(forbiddenRes.status, 403);

  // 4) Authenticated sales staff -> 200 on assisted_session
  const staffToken = issueSessionToken({
    userId: salesStaff.id,
    userRole: salesStaff.role,
    userDisplay: salesStaff.name,
    tenantId: "default",
  });
  const staffHeaders = {
    ...baseHeaders,
    cookie: `uas_session=${encodeURIComponent(staffToken)}`,
  };
  const okSessRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=assisted_session", {
      headers: staffHeaders,
    })
  );
  assert.equal(okSessRes.status, 200);
  const okSessJson = (await okSessRes.json()) as { assistedMode: boolean; staff: { userId: string } };
  assert.equal(okSessJson.assistedMode, true);
  assert.equal(okSessJson.staff.userId, salesStaff.id);
  assertNoInternalLeakage(okSessJson, "678.91");

  // 5) Indivisible item rejected on AMOUNT split (422)
  const indivisibleRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        items: [{ itemId: sealedItem.id, description: sealedItem.nameAr, unitCode: "PIECE", pricingMode: "AMOUNT", requestedAmount: 500, quantity: 0.5 }],
      }),
    })
  );
  assert.equal(indivisibleRes.status, 422);

  // 6) Step-guarded item (stepQty: 0.25) rejects 300/1000 = 0.3 (422)
  const stepFailRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        items: [{ itemId: quarterStepItem.id, description: quarterStepItem.nameAr, unitCode: "KG", pricingMode: "AMOUNT", requestedAmount: 300, quantity: 0.3 }],
      }),
    })
  );
  assert.equal(stepFailRes.status, 422);

  // 7) StockBucket availableBaseQty guard: sugarItem has 2.0 KG -> requesting 2500 YER (2.5 KG) rejected with 409
  const stockFailRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        items: [{ itemId: sugarItem.id, description: sugarItem.nameAr, unitCode: "KG", pricingMode: "AMOUNT", requestedAmount: 2500, quantity: 2.5 }],
      }),
    })
  );
  assert.equal(stockFailRes.status, 409);

  // 8) Valid Assisted Counter registration with amount-based line (1500 YER / 1000 = 1.5 KG <= 2.0 KG)
  const okPostRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "ASSISTED_REGISTER_GOODS",
        customerName: "عميل يحتاج مساعدة",
        items: [
          {
            itemId: sugarItem.id,
            description: sugarItem.nameAr,
            unitCode: "KG",
            pricingMode: "AMOUNT",
            requestedAmount: 1500,
            quantity: 0, // server derives 1.5
          },
        ],
      }),
    })
  );
  assert.equal(okPostRes.status, 201);
  const okPostJson = (await okPostRes.json()) as {
    assistedMode: boolean;
    assistedByUserId: string;
    ticket: {
      id: string;
      requestNumber: string;
      assistedMode: boolean;
      assistedByUserId: string;
      totalEstimated: number;
      lines: Array<{ pricingMode: string; requestedAmount: number; quantity: number; unitPrice: number; lineTotal: number }>;
    };
  };
  assert.equal(okPostJson.assistedMode, true);
  assert.equal(okPostJson.assistedByUserId, salesStaff.id);
  assert.equal(okPostJson.ticket.assistedByUserId, salesStaff.id);
  assert.equal(okPostJson.ticket.totalEstimated, 1500);
  assert.equal(okPostJson.ticket.lines[0].pricingMode, "AMOUNT");
  assert.equal(okPostJson.ticket.lines[0].requestedAmount, 1500);
  assert.equal(okPostJson.ticket.lines[0].quantity, 1.5);
  assert.equal(okPostJson.ticket.lines[0].unitPrice, 1000); // catalog unitPrice preserved!
  assertNoInternalLeakage(okPostJson, "678.91");

  // Verify ImmutableAuditLog recorded assistedByUserId & KIOSK_STAFF_ASSISTED_REGISTER_GOODS
  const auditRow = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "KIOSK_STAFF_ASSISTED_REGISTER_GOODS",
      entityReference: okPostJson.ticket.requestNumber,
    },
  });
  assert.ok(auditRow, "Expected KIOSK_STAFF_ASSISTED_REGISTER_GOODS audit log entry");
  assert.equal(auditRow.userId, salesStaff.id);

  // Confirm to Direct Sales Draft and verify catalog unitPrice & pricingMode preserved end-to-end
  const handoff = await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId: okPostJson.ticket.id,
    actor: { userId: salesStaff.id, userRole: salesStaff.role, userDisplay: salesStaff.name },
  });
  assert.ok(handoff.draftId);
  const converted = await convertDraftSalesInvoice({
    tenantSlug: "default",
    draftId: handoff.draftId,
    creditPaid: 1500,
    actor: { userId: salesStaff.id, userRole: salesStaff.role, userDisplay: salesStaff.name },
  });
  assert.equal(converted.invoice.totalAmount, 1500);

  // Verify InventoryItem catalog retailPrice was NOT mutated and StockBalance decremented 2.0 -> 0.5
  const freshSugar = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: sugarItem.id } });
  assert.equal(Number(freshSugar.retailPrice), 1000);
  const sugarBal = await prisma.stockBalance.findFirst({ where: { itemId: sugarItem.id } });
  assert.ok(sugarBal);
  assert.equal(Number(sugarBal.availableBaseQty), 0.5);
});

test("Direct Sales amount-based posting keeps Σ DR = Σ CR (explicit change on rounding remainder), preserves catalog unitPrice, and auto-promotes آجل walk-in to Gen-6 AR 112190xxx", async () => {
  const tag = `DSAMT${Date.now().toString(36)}`;
  const { wh, spiceItem, salesStaff, treasury } = await seedTestWorld(tag);

  // 1) Repeating decimal amount (100 YER / 300 YER/kg = 0.3333 kg -> 99.99 line total; tenderedCash = 100 -> changeDue = 0.01)
  const draft = await saveDraftSalesInvoice({
    tenantSlug: "default",
    buyerMode: "WALKIN_CASH",
    walkInBuyerName: "مشتري بهارات نقدي",
    warehouseId: wh.id,
    treasuryAccountId: treasury.id,
    settlementMode: "CASH",
    tenderedCash: 100,
    items: [
      {
        itemId: spiceItem.id,
        description: spiceItem.nameAr,
        unitCode: "KG",
        pricingMode: "AMOUNT",
        requestedAmount: 100,
        quantity: 0,
        unitPrice: 300,
      },
    ],
    actor: { userId: salesStaff.id, userRole: salesStaff.role, userDisplay: salesStaff.name },
  });
  assert.equal(draft.totalAmount, 99.99);
  assert.equal(draft.lines[0].quantity, 0.3333);
  assert.equal(draft.lines[0].unitPrice, 300);

  const postedCash = await convertDraftSalesInvoice({
    tenantSlug: "default",
    draftId: draft.id,
    creditPaid: 99.99,
    tenderedCash: 100,
    treasuryAccountId: treasury.id,
    actor: { userId: salesStaff.id, userRole: salesStaff.role, userDisplay: salesStaff.name },
  });
  assert.equal(postedCash.invoice.totalAmount, 99.99);
  assert.equal(postedCash.tenderedCash, 100);
  assert.equal(postedCash.changeDue, 0.01);
  assert.equal(postedCash.isWalkInCashGuest, true);

  // Verify SalesInvoiceItem preserved catalog unitPrice = 300 (never mutated) & derivedQty = 0.3333
  const invItems = await prisma.salesInvoiceItem.findMany({
    where: { invoiceId: postedCash.invoice.id },
  });
  assert.equal(invItems.length, 1);
  assert.equal(Number(invItems[0].unitPrice), 300);
  assert.equal(Number(invItems[0].quantity), 0.3333);

  // Verify GL Σ DR = Σ CR across ALL posted journal entries
  const jeAgg = await prisma.journalEntryLine.aggregate({
    where: { journalEntry: { status: "POSTED", documentStatus: "POSTED" } },
    _sum: { baseDebit: true, baseCredit: true },
  });
  const totalDr = Number(jeAgg._sum.baseDebit || 0);
  const totalCr = Number(jeAgg._sum.baseCredit || 0);
  assert.ok(Math.abs(totalDr - totalCr) <= 0.01, `GL imbalance: DR=${totalDr} CR=${totalCr}`);

  // 2) آجل (CREDIT) auto-promotion on POST /api/sales with amount-based line
  const staffToken = issueSessionToken({
    userId: salesStaff.id,
    userRole: salesStaff.role,
    userDisplay: salesStaff.name,
    tenantId: "default",
  });
  const creditPhone = `7781${Math.floor(10000 + Math.random() * 89999)}`;
  const creditRes = await salesApiPost(
    new NextRequest("http://localhost:3010/api/sales", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `uas_session=${encodeURIComponent(staffToken)}`,
      },
      body: JSON.stringify({
        buyerMode: "WALKIN_CASH",
        walkInBuyerName: `عميل آجل تلقائي ${tag}`,
        walkInBuyerPhone: creditPhone,
        warehouseId: wh.id,
        treasuryAccountId: treasury.id,
        credit: 0, // آجل بالكامل
        currency: "YER",
        items: [
          {
            itemId: spiceItem.id,
            description: spiceItem.nameAr,
            unitCode: "KG",
            pricingMode: "AMOUNT",
            requestedAmount: 150, // 0.5 kg @ 300 YER
            quantity: 0,
            unitPrice: 300,
          },
        ],
      }),
    })
  );
  assert.equal(creditRes.status, 201);
  const creditJson = (await creditRes.json()) as {
    isWalkInCashGuest: boolean;
    customerAccountCode: string | null;
    promotedCustomer: {
      id: string;
      wasAutoPromotedOnCredit: boolean;
      accountCode: string | null;
    } | null;
    invoice: { totalAmount: number; balanceDue: number };
  };
  assert.equal(creditJson.isWalkInCashGuest, false);
  assert.equal(creditJson.promotedCustomer?.wasAutoPromotedOnCredit, true);
  assert.ok(
    (creditJson.promotedCustomer?.accountCode || "").startsWith("112190"),
    `Expected Gen-6 AR 112190xxx account, got ${creditJson.promotedCustomer?.accountCode}`
  );
  assert.equal(creditJson.invoice.totalAmount, 150);
  assert.equal(creditJson.invoice.balanceDue, 150);

  // Confirm WALKIN-CASH-GUEST was NOT polluted with open AR
  const guestCust = await prisma.customer.findFirst({ where: { code: WALKIN_CASH_GUEST_CODE } });
  assert.ok(guestCust);
  assert.notEqual(creditJson.promotedCustomer?.id, guestCust.id);
});

test("Client Portal amount-based request preserves catalog unitPrice and enforces indivisibility guard", async () => {
  const tag = `CPAMT${Date.now().toString(36)}`;
  const { sugarItem, sealedItem } = await seedTestWorld(tag);

  const clientAcc = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      fullName: `عميل بوابة ${tag}`,
      phone: `7755${Math.floor(10000 + Math.random() * 89999)}`,
      normalizedPhone: `9677755${Math.floor(10000 + Math.random() * 89999)}`,
      email: `cp_${tag}@example.test`,
      normalizedEmail: `cp_${tag}@example.test`,
      passwordHash: hashPassword("ClientPass#2026"),
      clientType: "DIRECT_CLIENT",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
      mustChangePassword: false,
    },
  });

  // Valid amount-based line: 500 YER / 1000 YER/kg = 0.5 KG
  const created = await createClientGoodsRequest({
    clientAccountId: clientAcc.id,
    sectorType: "COMMERCIAL",
    pickupType: "BRANCH",
    pickupLocation: "الفرع الرئيسي",
    lines: [
      {
        itemId: sugarItem.id,
        itemTitle: sugarItem.nameAr,
        pricingMode: "AMOUNT",
        requestedAmount: 500,
        requestedQty: 0,
        unitCode: "KG",
        unitLabel: "كيلوجرام",
      },
    ],
  });
  assert.equal(created.lines.length, 1);
  assert.equal(created.lines[0].requestedQty, 0.5);
  assert.equal(created.lines[0].unitPrice, 1000);
  assert.equal(created.lines[0].lineTotal, 500);

  // Indivisible item rejected on fractional AMOUNT split
  await assert.rejects(
    () =>
      createClientGoodsRequest({
        clientAccountId: clientAcc.id,
        sectorType: "COMMERCIAL",
        pickupType: "BRANCH",
        pickupLocation: "الفرع الرئيسي",
        lines: [
          {
            itemId: sealedItem.id,
            itemTitle: sealedItem.nameAr,
            pricingMode: "AMOUNT",
            requestedAmount: 500,
            requestedQty: 0,
            unitCode: "PIECE",
            unitLabel: "حبة",
          },
        ],
      }),
    /ITEM_NOT_DIVISIBLE/
  );
});

test("Commercial UI hygiene: zero 'بدون مشروع' leakage, cashier shortcut legend present, and anonymous kiosk preserves credentials: omit", () => {
  const repoRoot = process.cwd();
  const checkedUiFiles = [
    "src/components/portal-admin/TenantClientPortalAdminPanel.tsx",
    "src/components/ProcurementTab.tsx",
    "src/components/GeneralLedgerTab.tsx",
    "src/components/tabs/SalesTab.tsx",
  ];
  for (const rel of checkedUiFiles) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.equal(
      content.includes("بدون مشروع"),
      false,
      `Found residual "بدون مشروع" label in ${rel}`
    );
  }

  const composerSrc = fs.readFileSync(
    path.join(repoRoot, "src/components/sales/DirectSalesInvoiceComposer.tsx"),
    "utf8"
  );
  assert.ok(composerSrc.includes("counter-shortcuts-legend-toggle"));
  assert.ok(composerSrc.includes("F2 / Ctrl+K"));
  assert.ok(composerSrc.includes("Ctrl+S"));
  assert.ok(composerSrc.includes("Alt+8 / Alt+4"));

  const kioskSrc = fs.readFileSync(
    path.join(repoRoot, "src/components/kiosk/CustomerSelfServiceKioskApp.tsx"),
    "utf8"
  );
  assert.ok(kioskSrc.includes('credentials: "omit"'));
  assert.ok(kioskSrc.includes("kiosk-assisted-mode-toggle"));
});
