import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import {
  buildKioskScreenSummary,
  listKioskDevices,
  pairKioskDevice,
  pairMultipleKioskDevices,
  setKioskDeviceStatus,
  verifyKioskDeviceToken,
  verifyKioskExitPin,
} from "../src/lib/kiosk/kioskDeviceService";
import { renderBarcodeSvg } from "../src/lib/barcode/barcodeEngine";
import {
  approveWalkInGateEntry,
  collectAndPayWalkInTicket,
  confirmVisitSessionToDrafts,
  confirmWalkInTicketToDraft,
  listWalkInGateTickets,
  registerWalkInGoods,
  requestWalkInGateEntry,
  transitionWalkInGateStatus,
} from "../src/lib/kiosk/walkInGateEngine";
import {
  convertDraftSalesInvoice,
  getDraftSalesInvoice,
} from "../src/lib/sales/directSalesDraftEngine";
import {
  executeEditPostedInvoice,
  executeFullRefundAndVoid,
  executePartialReturnAndRefund,
  getClientPortalInvoiceLines,
  listAfterSaleControlData,
  listClientPortalAfterSaleRequests,
  rejectAfterSaleRequest,
  submitClientPortalAfterSaleRequest,
} from "../src/lib/sales/afterSaleControlEngine";
import {
  GET as kioskApiGet,
  POST as kioskApiPost,
} from "../src/app/api/portal/kiosk/route";

const ADMIN_ACTOR = {
  userId: "u-kiosk-admin",
  userRole: "SUPER_ADMIN",
  userDisplay: "مدير المبيعات",
};

async function seedKioskTestMasters() {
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

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `KIOSK-SKU-${Date.now()}`,
        barcode: "6298800112233",
        nameAr: "شَايْ أَخْضَر فاخر",
        nameEn: "Premium Green Tea",
        brand: "ماركة الرواد",
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: pieceUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 90,
        wholesalePrice: 2000,
        retailPrice: 180,
        minSellPrice: 150,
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
            isDefaultSalesUnit: true,
          },
        },
      },
    });

    await recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 100,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 100,
      unitCostBase: 90,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: "OPEN-KIOSK-TEST",
      postGl: false,
    });

    const existingCustomer = await ensureCustomerWithAccountTx(tx, {
      name: "تاجر الجملة القديم",
      phone: "967771555888",
      tenantSlug: "default",
    });

    const treasury = await tx.treasuryAccount.findFirst({ orderBy: { code: "asc" } });
    assert.ok(treasury, "Expected seeded TreasuryAccount");

    return { wh, pieceUnit, cartonUnit, item, existingCustomer, treasury };
  });
}

test("Kiosk pairing, locked-tab exit PIN, 403 DEVICE_REVOKED immediate revocation, and zero cost/margin leakage on /api/portal/kiosk", async () => {
  const { item } = await seedKioskTestMasters();

  // 1) Pair locked counter tab with 4-digit exit PIN & 60s idle timeout
  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة الكاونتر الرئيسي",
    mode: "LOCKED_COUNTER_TAB",
    idleTimeoutSec: 60,
    exitPin: "4829",
    actor: ADMIN_ACTOR,
  });
  assert.ok(paired.pairingToken.startsWith("uksk_"));
  assert.equal(paired.device.status, "ACTIVE");
  assert.equal(paired.device.mode, "LOCKED_COUNTER_TAB");
  assert.equal(paired.device.idleTimeoutSec, 60);
  assert.equal(paired.device.hasExitPin, true);

  // Listing kiosk devices never exposes raw token or PIN hash
  const listed = await listKioskDevices("default");
  const found = listed.find((d) => d.deviceId === paired.device.deviceId);
  assert.ok(found);
  assert.equal("tokenHash" in found, false);
  assert.equal("exitPinHash" in found, false);

  // Valid token verifies 200
  const okVerify = await verifyKioskDeviceToken({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    token: paired.pairingToken,
  });
  assert.equal(okVerify.ok, true);
  assert.equal(okVerify.httpStatus, 200);

  // Cross-tenant token use is rejected with 403 TENANT_MISMATCH
  const wrongTenant = await verifyKioskDeviceToken({
    tenantSlug: "alnsyry",
    deviceId: paired.device.deviceId,
    token: paired.pairingToken,
  });
  assert.equal(wrongTenant.ok, false);
  assert.equal(wrongTenant.httpStatus, 403);
  assert.equal(wrongTenant.code, "TENANT_MISMATCH");

  // Exit PIN verification accepts correct PIN and rejects wrong PIN
  const pinOk = await verifyKioskExitPin({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    token: paired.pairingToken,
    pin: "4829",
  });
  assert.equal(pinOk.valid, true);
  assert.equal(pinOk.httpStatus, 200);

  const pinBad = await verifyKioskExitPin({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    token: paired.pairingToken,
    pin: "0000",
  });
  assert.equal(pinBad.valid, false);
  assert.equal(pinBad.httpStatus, 403);

  // 2) Live /api/portal/kiosk?action=catalog 1-letter normalized Arabic search & ZERO cost/margin leakage
  const catReq = new NextRequest("http://localhost:3010/api/portal/kiosk?action=catalog&q=%D8%B4", {
    headers: {
      "X-Kiosk-Device-Id": paired.device.deviceId,
      "X-Kiosk-Token": paired.pairingToken,
    },
  });
  const catRes = await kioskApiGet(catReq);
  assert.equal(catRes.status, 200);
  const catJson = (await catRes.json()) as {
    success: boolean;
    items: Array<Record<string, unknown>>;
  };
  assert.equal(catJson.success, true);
  const matched = catJson.items.find((i) => i.id === item.id);
  assert.ok(matched, "Expected 1-letter normalized Arabic search 'ش' to find diacriticized item");
  for (const row of catJson.items) {
    assert.equal("purchasePrice" in row, false, "Kiosk catalog must NEVER leak purchasePrice");
    assert.equal("avgUnitCostBase" in row, false, "Kiosk catalog must NEVER leak avgUnitCostBase");
    assert.equal("minSellPrice" in row, false, "Kiosk catalog must NEVER leak minSellPrice");
    assert.equal("margin" in row, false, "Kiosk catalog must NEVER leak margin");
  }

  // Barcode lookup on kiosk also leaks ZERO internal cost
  const bcReq = new NextRequest(
    "http://localhost:3010/api/portal/kiosk?action=barcode&code=6298800112233",
    {
      headers: {
        "X-Kiosk-Device-Id": paired.device.deviceId,
        "X-Kiosk-Token": paired.pairingToken,
      },
    }
  );
  const bcRes = await kioskApiGet(bcReq);
  assert.equal(bcRes.status, 200);
  const bcJson = (await bcRes.json()) as { found: boolean; match: Record<string, unknown> };
  assert.equal(bcJson.found, true);
  assert.equal("purchasePrice" in bcJson.match, false);
  assert.equal("internalCost" in bcJson.match, false);

  // 3) Suspend -> 403 DEVICE_SUSPENDED, Re-activate -> 200, Revoke -> immediate 403 DEVICE_REVOKED + clearCredentials
  await setKioskDeviceStatus({
    deviceId: paired.device.deviceId,
    action: "SUSPEND",
    actor: ADMIN_ACTOR,
  });
  const suspVerify = await verifyKioskDeviceToken({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    token: paired.pairingToken,
  });
  assert.equal(suspVerify.httpStatus, 403);
  assert.equal(suspVerify.code, "DEVICE_SUSPENDED");

  await setKioskDeviceStatus({
    deviceId: paired.device.deviceId,
    action: "REVOKE",
    reason: "استبدال الجهاز",
    actor: ADMIN_ACTOR,
  });

  const revokedReq = new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
    headers: {
      "X-Kiosk-Device-Id": paired.device.deviceId,
      "X-Kiosk-Token": paired.pairingToken,
    },
  });
  const revokedRes = await kioskApiGet(revokedReq);
  assert.equal(revokedRes.status, 403);
  const revokedJson = (await revokedRes.json()) as { code: string; clearCredentials: boolean };
  assert.equal(revokedJson.code, "DEVICE_REVOKED");
  assert.equal(revokedJson.clearCredentials, true);
});

test("Walk-In Gate full state machine: sequential A-001/A-002 tokens, duplicate-customer prevention, draft import with soft hold (0 GL), atomic cash payment + single ReceiptVoucher + COGS, exit & cancellation", async () => {
  const { wh, item, existingCustomer, treasury } = await seedKioskTestMasters();

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة البوابة #1",
    mode: "PAIRED_KIOSK",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });

  // Unlock posting period
  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2025-12-31" },
    create: { id: "default", periodLockDate: "2025-12-31" },
  });

  const customerCountBefore = await prisma.customer.count({ where: { tenantSlug: "default" } });

  // 1) Returning customer arrives with local phone variant "0771555888" (matches existing "967771555888") -> A-001
  const t1 = await requestWalkInGateEntry({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    deviceLabel: paired.device.label,
    customerName: "تاجر الجملة القديم",
    customerPhone: "0771555888",
  });
  assert.equal(t1.queueToken, "A-001");
  assert.equal(t1.gateState, "PENDING_ENTRY_APPROVAL");
  assert.equal(t1.isReturningCustomer, true);
  assert.equal(t1.customerId, existingCustomer.id);

  // Second walk-in visitor gets sequential A-002
  const t2 = await requestWalkInGateEntry({
    tenantSlug: "default",
    deviceId: paired.device.deviceId,
    deviceLabel: paired.device.label,
    customerName: "عميل جديد حضوري",
    customerPhone: "779444333",
  });
  assert.equal(t2.queueToken, "A-002");

  // Cannot register goods BEFORE staff approves entry
  await assert.rejects(
    () =>
      registerWalkInGoods({
        tenantSlug: "default",
        ticketId: t1.id,
        deviceId: paired.device.deviceId,
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "CARTON", quantity: 2 }],
      }),
    /GATE_ENTRY_NOT_APPROVED/
  );

  // 2) Staff approves entry -> GATE_APPROVED; returning customer count MUST NOT increase!
  const t1Approved = await approveWalkInGateEntry({
    tenantSlug: "default",
    ticketId: t1.id,
    actor: ADMIN_ACTOR,
  });
  assert.equal(t1Approved.gateState, "GATE_APPROVED");
  assert.equal(t1Approved.customerId, existingCustomer.id);
  assert.equal(
    await prisma.customer.count({ where: { tenantSlug: "default" } }),
    customerCountBefore,
    "Returning walk-in must reuse existing Customer + Gen-6 AR 112190xxx (zero duplicates)"
  );

  // 3) Customer registers 2 cartons (24 base) + 1 unlisted custom item -> SELF_REGISTERED
  const t1Registered = await registerWalkInGoods({
    tenantSlug: "default",
    ticketId: t1.id,
    deviceId: paired.device.deviceId,
    notes: "تغليف محكم",
    items: [
      {
        itemId: item.id,
        description: item.nameAr,
        unitCode: "CARTON",
        quantity: 2,
      },
      {
        itemId: null,
        description: "أكياس تعبئة خاصة",
        unitCode: "OTHER",
        customUnitLabel: "رزمة 50 كيس",
        quantity: 1,
        unitPrice: 500,
        isUnlistedCustom: true,
      },
    ],
  });
  assert.equal(t1Registered.gateState, "SELF_REGISTERED");
  assert.equal(t1Registered.hasUnlistedCustomItems, true);
  assert.equal(t1Registered.totalEstimated, 4500); // 2 * 2000 + 500

  // 4) Staff confirms -> imports as DRAFT SalesInvoice with soft stock hold (ZERO JournalEntry posted!)
  const jeCountBeforeDraft = await prisma.journalEntry.count();
  const confirmed = await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId: t1.id,
    warehouseId: wh.id,
    softHoldEnabled: true,
    softHoldTtlMinutes: 30,
    actor: ADMIN_ACTOR,
  });
  assert.equal(confirmed.ticket.gateState, "STAFF_CONFIRMED");
  assert.ok(confirmed.draftId);
  assert.equal(
    await prisma.journalEntry.count(),
    jeCountBeforeDraft,
    "STAFF_CONFIRMED draft import must NOT post any JournalEntry yet"
  );

  const balWhileHeld = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balWhileHeld?.reservedBaseQty), 24);
  assert.equal(Number(balWhileHeld?.availableBaseQty), 76);

  // 5) PREPARING -> READY_FOR_PAYMENT -> PAID_COLLECTED (atomic invoice + single ReceiptVoucher + COGS)
  const preparing = await transitionWalkInGateStatus({
    tenantSlug: "default",
    ticketId: t1.id,
    nextState: "PREPARING",
    actor: ADMIN_ACTOR,
  });
  assert.equal(preparing.gateState, "PREPARING");

  const readyPay = await transitionWalkInGateStatus({
    tenantSlug: "default",
    ticketId: t1.id,
    nextState: "READY_FOR_PAYMENT",
    actor: ADMIN_ACTOR,
  });
  assert.equal(readyPay.gateState, "READY_FOR_PAYMENT");

  const settled = await collectAndPayWalkInTicket({
    tenantSlug: "default",
    ticketId: t1.id,
    warehouseId: wh.id,
    treasuryAccountId: treasury.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    creditPaid: 4500,
    tenderedCash: 5000,
    currency: "YER",
    date: "2026-07-20",
    skipApprovalCheck: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(settled.ticket.gateState, "PAID_COLLECTED");
  assert.equal(settled.invoice.totalAmount, 4500);
  assert.equal(settled.invoice.paidAmount, 4500);
  assert.equal(settled.invoice.balanceDue, 0);
  assert.equal(settled.invoice.hasCogsJournal, true);
  assert.equal(settled.tenderedCash, 5000);
  assert.equal(settled.changeDue, 500);
  assert.ok(settled.receipt?.voucherNumber);
  assert.ok(settled.invoice.qrVerificationHash);

  // Single canonical ReceiptVoucher only — ZERO duplicate InstallmentVoucher
  assert.equal(
    await prisma.installmentVoucher.count({ where: { voucherNo: settled.receipt.voucherNumber } }),
    0
  );

  // Stock deducted cleanly from 100 -> 76, reserved released -> 0
  const balAfterPay = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterPay?.onHandBaseQty), 76);
  assert.equal(Number(balAfterPay?.reservedBaseQty), 0);
  assert.equal(Number(balAfterPay?.availableBaseQty), 76);

  // 6) Mark Exited -> EXITED
  const exited = await transitionWalkInGateStatus({
    tenantSlug: "default",
    ticketId: t1.id,
    nextState: "EXITED",
    actor: ADMIN_ACTOR,
  });
  assert.equal(exited.gateState, "EXITED");

  // 7) Cancel A-002 after holding stock -> releases soft hold cleanly
  await approveWalkInGateEntry({ tenantSlug: "default", ticketId: t2.id, actor: ADMIN_ACTOR });
  await registerWalkInGoods({
    tenantSlug: "default",
    ticketId: t2.id,
    deviceId: paired.device.deviceId,
    items: [{ itemId: item.id, description: item.nameAr, unitCode: "CARTON", quantity: 1 }],
  });
  await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId: t2.id,
    warehouseId: wh.id,
    softHoldEnabled: true,
    actor: ADMIN_ACTOR,
  });
  const balWithT2Hold = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balWithT2Hold?.reservedBaseQty), 12);

  const cancelled = await transitionWalkInGateStatus({
    tenantSlug: "default",
    ticketId: t2.id,
    nextState: "CANCELLED",
    reason: "انسحاب العميل قبل الدفع",
    actor: ADMIN_ACTOR,
  });
  assert.equal(cancelled.gateState, "CANCELLED");

  const balAfterT2Cancel = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterT2Cancel?.reservedBaseQty), 0, "Cancelling ticket must release draft soft hold");
  assert.equal(Number(balAfterT2Cancel?.availableBaseQty), 76);

  // Verify queue listing + audit trail
  const queue = await listWalkInGateTickets({ tenantSlug: "default", includeCompleted: true });
  assert.ok(queue.tickets.some((x) => x.queueToken === "A-001" && x.gateState === "EXITED"));

  for (const actionType of [
    "KIOSK_DEVICE_PAIRED",
    "KIOSK_ENTRY_REQUESTED",
    "KIOSK_ENTRY_APPROVED",
    "KIOSK_GOODS_REGISTERED",
    "KIOSK_STAFF_CONFIRMED_DRAFT",
    "KIOSK_PAID_COLLECTED",
    "KIOSK_EXITED",
    "KIOSK_CANCELLED",
  ]) {
    const log = await prisma.immutableAuditLog.findFirst({ where: { actionType } });
    assert.ok(log, `Expected ImmutableAuditLog entry for ${actionType}`);
  }
});

test("Multi-screen GOODS_REGISTRATION_SCREEN concurrent pairing, QR SVG payload, direct goods registration -> Gate Queue -> Draft -> Cash Pay, and independent 403 DEVICE_REVOKED", async () => {
  const { wh, item, existingCustomer, treasury } = await seedKioskTestMasters();

  // Pair 1 KIOSK_GATE screen + 2 concurrent GOODS_REGISTRATION_SCREEN terminals for the same tenant
  const gateScreen = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة البوابة الرئيسية",
    mode: "PAIRED_KIOSK",
    screenMode: "KIOSK_GATE",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });
  const goodsScreen1 = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة تسجيل بضاعة #1",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });
  const goodsScreen2 = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة تسجيل بضاعة #2",
    mode: "LOCKED_COUNTER_TAB",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 60,
    exitPin: "1234",
    actor: ADMIN_ACTOR,
  });

  assert.equal(gateScreen.device.screenMode, "KIOSK_GATE");
  assert.ok(gateScreen.device.deviceId.startsWith("kiosk-"));
  assert.equal(goodsScreen1.device.screenMode, "GOODS_REGISTRATION_SCREEN");
  assert.ok(goodsScreen1.device.deviceId.startsWith("gregs-"));
  assert.equal(goodsScreen2.device.screenMode, "GOODS_REGISTRATION_SCREEN");
  assert.equal(goodsScreen2.device.hasExitPin, true);

  // Verify buildKioskScreenSummary reflects concurrent multi-screen totals
  const allDevices = await listKioskDevices("default");
  const summary = buildKioskScreenSummary(allDevices);
  assert.ok(summary.totalScreens >= 3);
  assert.ok(summary.activeScreens >= 3);
  assert.ok(summary.kioskGateCount >= 1);
  assert.ok(summary.goodsRegistrationCount >= 2);

  // Verify offline QR pairing SVG renders cleanly without network calls
  const pairingUrl = `https://trading-ye.online/portal/kiosk?slug=default&deviceId=${encodeURIComponent(
    goodsScreen1.device.deviceId
  )}&token=${encodeURIComponent(goodsScreen1.pairingToken)}&screen=goods_registration`;
  const qrSvg = renderBarcodeSvg(pairingUrl, "QR", {
    showText: false,
    moduleWidth: 3,
    quietZone: 2,
  });
  assert.ok(qrSvg.includes("<svg") && qrSvg.includes("</svg>"));

  // 1) KIOSK_GATE screen MUST NOT bypass entry approval via DIRECT_REGISTER_GOODS
  const forbiddenReq = new NextRequest("http://localhost:3010/api/portal/kiosk", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Kiosk-Device-Id": gateScreen.device.deviceId,
      "X-Kiosk-Token": gateScreen.pairingToken,
    },
    body: JSON.stringify({
      action: "DIRECT_REGISTER_GOODS",
      customerName: "عميل غير مصرح له بالتجاوز",
      customerPhone: "771000222",
      items: [{ itemId: item.id, description: item.nameAr, unitCode: "CARTON", quantity: 1 }],
    }),
  });
  const forbiddenRes = await kioskApiPost(forbiddenReq);
  assert.equal(forbiddenRes.status, 403);
  const forbiddenJson = (await forbiddenRes.json()) as { code: string };
  assert.equal(forbiddenJson.code, "ENTRY_APPROVAL_REQUIRED");

  // 2) GOODS_REGISTRATION_SCREEN submits direct goods request (catalog + custom unlisted item)
  const customerCountBefore = await prisma.customer.count({ where: { tenantSlug: "default" } });
  const jeCountBefore = await prisma.journalEntry.count();

  const directReq = new NextRequest("http://localhost:3010/api/portal/kiosk", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Kiosk-Device-Id": goodsScreen1.device.deviceId,
      "X-Kiosk-Token": goodsScreen1.pairingToken,
    },
    body: JSON.stringify({
      action: "DIRECT_REGISTER_GOODS",
      customerName: "تاجر الجملة القديم",
      customerPhone: "0771555888",
      notes: "تجهيز سريع من شاشة تسجيل البضاعة",
      items: [
        {
          itemId: item.id,
          description: item.nameAr,
          unitCode: "CARTON",
          quantity: 1,
        },
        {
          itemId: null,
          description: "طلب خاص غير مدرج",
          unitCode: "OTHER",
          customUnitLabel: "شدة",
          quantity: 2,
          unitPrice: 250,
          isUnlistedCustom: true,
        },
      ],
    }),
  });
  const directRes = await kioskApiPost(directReq);
  assert.equal(directRes.status, 201);
  const directJson = (await directRes.json()) as {
    success: boolean;
    ticket: Record<string, unknown>;
  };
  assert.equal(directJson.success, true);
  assert.equal(directJson.ticket.gateState, "SELF_REGISTERED");
  assert.equal(directJson.ticket.screenMode, "GOODS_REGISTRATION_SCREEN");
  assert.equal(directJson.ticket.hasUnlistedCustomItems, true);
  assert.equal(directJson.ticket.totalEstimated, 2500); // 1 * 2000 + 2 * 250
  assert.equal(typeof directJson.ticket.queueToken, "string");
  assert.equal("purchasePrice" in directJson.ticket, false);
  assert.equal("avgUnitCostBase" in directJson.ticket, false);
  assert.equal("margin" in directJson.ticket, false);

  // Returning customer matched without duplicate Customer creation, and ZERO JournalEntry posted
  assert.equal(
    await prisma.customer.count({ where: { tenantSlug: "default" } }),
    customerCountBefore
  );
  assert.equal(await prisma.journalEntry.count(), jeCountBefore);

  // ImmutableAuditLog recorded KIOSK_DIRECT_GOODS_REGISTERED
  const directAudit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "KIOSK_DIRECT_GOODS_REGISTERED" },
  });
  assert.ok(directAudit, "Expected KIOSK_DIRECT_GOODS_REGISTERED audit log");

  // 3) Feed ticket into Staff Gate Queue -> DirectSalesInvoiceComposer DRAFT -> Atomic Cash Payment
  const ticketId = String(directJson.ticket.id);
  const confirmed = await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId,
    warehouseId: wh.id,
    softHoldEnabled: true,
    softHoldTtlMinutes: 20,
    actor: ADMIN_ACTOR,
  });
  assert.equal(confirmed.ticket.gateState, "STAFF_CONFIRMED");
  assert.equal(confirmed.ticket.customerId, existingCustomer.id);
  assert.equal(confirmed.ticket.screenMode, "GOODS_REGISTRATION_SCREEN");
  assert.equal(await prisma.journalEntry.count(), jeCountBefore);

  const paid = await collectAndPayWalkInTicket({
    tenantSlug: "default",
    ticketId,
    warehouseId: wh.id,
    treasuryAccountId: treasury.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    creditPaid: 2500,
    tenderedCash: 3000,
    currency: "YER",
    date: "2026-07-21",
    skipApprovalCheck: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(paid.ticket.gateState, "PAID_COLLECTED");
  assert.equal(paid.invoice.totalAmount, 2500);
  assert.equal(paid.changeDue, 500);
  assert.ok(paid.receipt?.voucherNumber);
  assert.equal(
    await prisma.installmentVoucher.count({ where: { voucherNo: paid.receipt.voucherNumber } }),
    0
  );

  // 4) Revoking goodsScreen1 returns 403 DEVICE_REVOKED immediately while sibling gateScreen stays 200 ACTIVE
  await setKioskDeviceStatus({
    deviceId: goodsScreen1.device.deviceId,
    action: "REVOKE",
    reason: "إغلاق شاشة التسجيل الأولى",
    actor: ADMIN_ACTOR,
  });

  const revokedGoodsRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
      headers: {
        "X-Kiosk-Device-Id": goodsScreen1.device.deviceId,
        "X-Kiosk-Token": goodsScreen1.pairingToken,
      },
    })
  );
  assert.equal(revokedGoodsRes.status, 403);
  const revokedGoodsJson = (await revokedGoodsRes.json()) as {
    code: string;
    clearCredentials: boolean;
  };
  assert.equal(revokedGoodsJson.code, "DEVICE_REVOKED");
  assert.equal(revokedGoodsJson.clearCredentials, true);

  const siblingGateRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
      headers: {
        "X-Kiosk-Device-Id": gateScreen.device.deviceId,
        "X-Kiosk-Token": gateScreen.pairingToken,
      },
    })
  );
  assert.equal(siblingGateRes.status, 200);
  const siblingGateJson = (await siblingGateRes.json()) as {
    device: { screenMode: string };
  };
  assert.equal(siblingGateJson.device.screenMode, "KIOSK_GATE");
});

test("Full commercial catalog parity (facets, 60/page, deduplicated unit tiers, 0 cost leak), optional anonymous cash guest (no permanent customer spam), batch 3-screen provisioning & concurrent queue token safety", async () => {
  const { wh, item, existingCustomer, treasury } = await seedKioskTestMasters();

  // 1) Publish PortalCatalogBoardItem rows (including one linked to `item` with duplicate-prone CARTON/PIECE tiers)
  await prisma.portalCatalogBoardItem.createMany({
    data: [
      {
        inventoryItemId: item.id,
        sku: item.sku,
        titleAr: "شَايْ أَخْضَر فاخر",
        titleEn: "Premium Green Tea",
        categoryLabel: "مشروبات وشاي",
        categoryGroup: "FOOD_BEVERAGE",
        sectorType: "COMMERCIAL",
        gradeLabel: "درجة أولى",
        unitCode: "CARTON",
        unitLabel: "كرتون",
        bulkUnitLabel: "كرتون",
        partialUnitLabel: "حبة",
        unitPrice: 2000,
        partialUnitPrice: 180,
        multiplierToBase: 12,
        availabilityStatus: "AVAILABLE",
        currency: "YER",
        isPublished: true,
        displayOrder: 1,
      },
      {
        sku: "CLEAN-001",
        titleAr: "منظف أرضيات مركّز",
        titleEn: "Floor Cleaner",
        categoryLabel: "منظفات منزلية",
        categoryGroup: "DETERGENTS",
        sectorType: "COMMERCIAL",
        gradeLabel: "درجة أولى",
        unitCode: "CARTON",
        unitLabel: "كرتون",
        bulkUnitLabel: "كرتون",
        partialUnitLabel: "حبة",
        unitPrice: 3200,
        partialUnitPrice: 280,
        multiplierToBase: 12,
        availabilityStatus: "LIMITED",
        currency: "YER",
        isPublished: true,
        displayOrder: 2,
      },
    ],
  });

  // 2) Batch provision 3 concurrent GOODS_REGISTRATION_SCREEN screens in one call
  const batchScreens = await pairMultipleKioskDevices({
    tenantSlug: "default",
    count: 3,
    baseLabel: "شاشة تسجيل بضاعة",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });
  assert.equal(batchScreens.length, 3);
  const deviceIds = new Set(batchScreens.map((s) => s.device.deviceId));
  const tokens = new Set(batchScreens.map((s) => s.pairingToken));
  assert.equal(deviceIds.size, 3, "Batch provisioning must create 3 unique deviceIds");
  assert.equal(tokens.size, 3, "Batch provisioning must create 3 unique pairing tokens");
  for (const s of batchScreens) {
    assert.equal(s.device.screenMode, "GOODS_REGISTRATION_SCREEN");
    assert.equal(s.device.activityState, "ONLINE");
  }

  const s1 = batchScreens[0];
  const s2 = batchScreens[1];
  const s3 = batchScreens[2];

  // 3) Full Catalog Parity: facets, pagination (60/page), availability/category filter, 1-letter Arabic search, deduplicated unit tiers, zero cost leak
  const boardRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=catalog&page=1&limit=60", {
      headers: {
        "X-Kiosk-Device-Id": s1.device.deviceId,
        "X-Kiosk-Token": s1.pairingToken,
      },
    })
  );
  assert.equal(boardRes.status, 200);
  const boardJson = (await boardRes.json()) as {
    success: boolean;
    source: string;
    totalCatalogCount: number;
    pagination: { page: number; limit: number; totalPages: number };
    categoryFacets: Array<{ category: string; count: number }>;
    templateFacets: Array<{ templateKey: string; count: number }>;
    availableUnits: Array<{ unitCode: string; displayUnitLabel: string }>;
    items: Array<{
      id: string;
      nameAr: string;
      categoryLabel: string;
      availabilityStatus: string;
      unitTiers: Array<{ unitCode: string; unitLabel: string; multiplierToBase: number; unitPrice: number }>;
    }>;
  };
  assert.equal(boardJson.success, true);
  assert.equal(boardJson.source, "PORTAL_CATALOG_BOARD");
  assert.equal(boardJson.pagination.limit, 60);
  assert.ok(boardJson.categoryFacets.some((c) => c.category === "مشروبات وشاي"));
  assert.ok(boardJson.categoryFacets.some((c) => c.category === "منظفات منزلية"));
  assert.ok(boardJson.templateFacets.length > 0);
  assert.ok(boardJson.availableUnits.length > 0);

  // Deduplicated unit tiers check: linked item MUST NOT have duplicate CARTON or PIECE chips
  const linkedBoardItem = boardJson.items.find((i) => i.id === item.id);
  assert.ok(linkedBoardItem, "Expected published board item linked to inventory item");
  const tierCodes = linkedBoardItem.unitTiers.map((t) => t.unitCode.toUpperCase());
  const tierLabels = linkedBoardItem.unitTiers.map((t) => t.unitLabel.trim());
  assert.equal(new Set(tierCodes).size, tierCodes.length, "Unit tier codes must be strictly deduplicated");
  assert.equal(new Set(tierLabels).size, tierLabels.length, "Unit tier labels must be strictly deduplicated");
  for (const row of boardJson.items as Array<Record<string, unknown>>) {
    assert.equal("purchasePrice" in row, false);
    assert.equal("avgUnitCostBase" in row, false);
    assert.equal("minSellPrice" in row, false);
    assert.equal("margin" in row, false);
  }

  // Availability + category filtering works on /api/portal/kiosk?action=catalog
  const limitedRes = await kioskApiGet(
    new NextRequest(
      "http://localhost:3010/api/portal/kiosk?action=catalog&availability=LIMITED&category=" +
        encodeURIComponent("منظفات منزلية"),
      {
        headers: {
          "X-Kiosk-Device-Id": s1.device.deviceId,
          "X-Kiosk-Token": s1.pairingToken,
        },
      }
    )
  );
  assert.equal(limitedRes.status, 200);
  const limitedJson = (await limitedRes.json()) as {
    items: Array<{ sku: string; availabilityStatus: string }>;
  };
  assert.equal(limitedJson.items.length, 1);
  assert.equal(limitedJson.items[0].sku, "CLEAN-001");

  // 4) Optional Walk-In Customer Details (empty name & phone) + Concurrent 3-Screen Submissions (zero token/draft collisions!)
  const customersBeforeGuests = await prisma.customer.count({ where: { tenantSlug: "default" } });

  const [res1, res2, res3] = await Promise.all([
    kioskApiPost(
      new NextRequest("http://localhost:3010/api/portal/kiosk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kiosk-Device-Id": s1.device.deviceId,
          "X-Kiosk-Token": s1.pairingToken,
        },
        body: JSON.stringify({
          action: "DIRECT_REGISTER_GOODS",
          customerName: "",
          customerPhone: "",
          items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 2 }],
        }),
      })
    ),
    kioskApiPost(
      new NextRequest("http://localhost:3010/api/portal/kiosk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kiosk-Device-Id": s2.device.deviceId,
          "X-Kiosk-Token": s2.pairingToken,
        },
        body: JSON.stringify({
          action: "DIRECT_REGISTER_GOODS",
          customerName: "",
          customerPhone: "",
          items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 3 }],
        }),
      })
    ),
    kioskApiPost(
      new NextRequest("http://localhost:3010/api/portal/kiosk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kiosk-Device-Id": s3.device.deviceId,
          "X-Kiosk-Token": s3.pairingToken,
        },
        body: JSON.stringify({
          action: "DIRECT_REGISTER_GOODS",
          // Empty name, but returning customer phone -> MUST still match existingCustomer!
          customerName: "",
          customerPhone: "0771555888",
          items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 1 }],
        }),
      })
    ),
  ]);

  assert.equal(res1.status, 201);
  assert.equal(res2.status, 201);
  assert.equal(res3.status, 201);

  const [j1, j2, j3] = (await Promise.all([res1.json(), res2.json(), res3.json()])) as Array<{
    ticket: {
      id: string;
      queueToken: string;
      customerName: string;
      isWalkInGuest: boolean;
      isReturningCustomer: boolean;
    };
  }>;

  // Strictly unique queue tokens despite parallel submission across 3 screens!
  const queueTokens = new Set([j1.ticket.queueToken, j2.ticket.queueToken, j3.ticket.queueToken]);
  assert.equal(queueTokens.size, 3, "Concurrent submissions from 3 screens must never collide on queueToken");

  // Anonymous guests auto-labeled cleanly; returning customer matched by phone even with empty name!
  assert.equal(j1.ticket.isWalkInGuest, true);
  assert.ok(j1.ticket.customerName.includes("عميل حضوري نقدي"));
  assert.equal(j2.ticket.isWalkInGuest, true);
  assert.equal(j3.ticket.isReturningCustomer, true);
  assert.equal(j3.ticket.customerName, existingCustomer.nameAr);

  // Confirm all 3 into DirectSalesInvoiceComposer drafts concurrently -> zero draft collisions & single shared cash-guest Customer
  const [d1, d2, d3] = await Promise.all([
    confirmWalkInTicketToDraft({
      tenantSlug: "default",
      ticketId: j1.ticket.id,
      warehouseId: wh.id,
      softHoldEnabled: true,
      actor: ADMIN_ACTOR,
    }),
    confirmWalkInTicketToDraft({
      tenantSlug: "default",
      ticketId: j2.ticket.id,
      warehouseId: wh.id,
      softHoldEnabled: true,
      actor: ADMIN_ACTOR,
    }),
    confirmWalkInTicketToDraft({
      tenantSlug: "default",
      ticketId: j3.ticket.id,
      warehouseId: wh.id,
      softHoldEnabled: true,
      actor: ADMIN_ACTOR,
    }),
  ]);
  assert.equal(new Set([d1.draftId, d2.draftId, d3.draftId]).size, 3);
  assert.equal(d1.ticket.customerId, d2.ticket.customerId, "Anonymous guests must share one canonical cash-guest Customer");
  assert.equal(d3.ticket.customerId, existingCustomer.id, "Returning phone must reuse existing Customer");

  const customersAfterGuests = await prisma.customer.count({ where: { tenantSlug: "default" } });
  assert.ok(
    customersAfterGuests <= customersBeforeGuests + 1,
    "Anonymous walk-in guests must NOT create permanent Customer records per transaction"
  );

  // Settle anonymous guest ticket #1 cleanly through cash payment
  const guestPaid = await collectAndPayWalkInTicket({
    tenantSlug: "default",
    ticketId: j1.ticket.id,
    warehouseId: wh.id,
    treasuryAccountId: treasury.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    creditPaid: 360,
    tenderedCash: 500,
    currency: "YER",
    date: "2026-07-22",
    skipApprovalCheck: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(guestPaid.ticket.gateState, "PAID_COLLECTED");
  assert.equal(guestPaid.changeDue, 140);

  // 5) Revoking screen #2 returns 403 DEVICE_REVOKED immediately while screens #1 and #3 stay 200 ACTIVE
  await setKioskDeviceStatus({
    deviceId: s2.device.deviceId,
    action: "REVOKE",
    reason: "إغلاق شاشة التسجيل #2",
    actor: ADMIN_ACTOR,
  });

  const [chk1, chk2, chk3] = await Promise.all([
    kioskApiGet(
      new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
        headers: { "X-Kiosk-Device-Id": s1.device.deviceId, "X-Kiosk-Token": s1.pairingToken },
      })
    ),
    kioskApiGet(
      new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
        headers: { "X-Kiosk-Device-Id": s2.device.deviceId, "X-Kiosk-Token": s2.pairingToken },
      })
    ),
    kioskApiGet(
      new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
        headers: { "X-Kiosk-Device-Id": s3.device.deviceId, "X-Kiosk-Token": s3.pairingToken },
      })
    ),
  ]);
  assert.equal(chk1.status, 200);
  assert.equal(chk2.status, 403);
  assert.equal(chk3.status, 200);
});

test("ATM visitSessionId chaining (#1 counter + #2 warehouse staging), wipe isolation, separate multi-ticket draft handoff, merged single draft conversion, and single ReceiptVoucher", async () => {
  const { wh, item, treasury } = await seedKioskTestMasters();

  const goodsScreen = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة ATM تسجيل بضاعة",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });

  // Unlock posting period
  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2025-12-31" },
    create: { id: "default", periodLockDate: "2025-12-31" },
  });

  const sessionA = "vs-atm-session-alpha-1";

  // 1) Request #1 (COUNTER_PICKUP) + Request #2 (WAREHOUSE_STAGING) chained under same visitSessionId
  const r1Res = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": goodsScreen.device.deviceId,
        "X-Kiosk-Token": goodsScreen.pairingToken,
      },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: "",
        customerPhone: "",
        visitSessionId: sessionA,
        stagingHint: "COUNTER_PICKUP",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 2 }],
      }),
    })
  );
  assert.equal(r1Res.status, 201);
  const r1Json = (await r1Res.json()) as {
    ticket: {
      id: string;
      queueToken: string;
      visitSessionId: string;
      sessionSequence: number;
      stagingHint: string;
    };
  };
  assert.equal(r1Json.ticket.visitSessionId, sessionA);
  assert.equal(r1Json.ticket.sessionSequence, 1);
  assert.equal(r1Json.ticket.stagingHint, "COUNTER_PICKUP");

  const r2Res = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": goodsScreen.device.deviceId,
        "X-Kiosk-Token": goodsScreen.pairingToken,
      },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: "",
        customerPhone: "",
        visitSessionId: sessionA,
        stagingHint: "WAREHOUSE_STAGING",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "CARTON", quantity: 1 }],
      }),
    })
  );
  assert.equal(r2Res.status, 201);
  const r2Json = (await r2Res.json()) as {
    ticket: {
      id: string;
      queueToken: string;
      visitSessionId: string;
      sessionSequence: number;
      stagingHint: string;
    };
  };
  assert.equal(r2Json.ticket.visitSessionId, sessionA);
  assert.equal(r2Json.ticket.sessionSequence, 2);
  assert.equal(r2Json.ticket.stagingHint, "WAREHOUSE_STAGING");
  assert.notEqual(r1Json.ticket.queueToken, r2Json.ticket.queueToken);

  // 2) Next buyer after ATM wipe gets a brand-new visitSessionId with sessionSequence === 1
  const nextBuyerRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": goodsScreen.device.deviceId,
        "X-Kiosk-Token": goodsScreen.pairingToken,
      },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: "",
        customerPhone: "",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 1 }],
      }),
    })
  );
  assert.equal(nextBuyerRes.status, 201);
  const nextBuyerJson = (await nextBuyerRes.json()) as {
    ticket: { visitSessionId: string; sessionSequence: number };
  };
  assert.notEqual(nextBuyerJson.ticket.visitSessionId, sessionA);
  assert.equal(nextBuyerJson.ticket.sessionSequence, 1);

  // 3) Gate Queue listing groups Session A tickets with sessionTotalCount === 2
  const queue = await listWalkInGateTickets({ tenantSlug: "default" });
  const sessATickets = queue.tickets.filter((t) => t.visitSessionId === sessionA);
  assert.equal(sessATickets.length, 2);
  for (const t of sessATickets) {
    assert.equal(t.sessionTotalCount, 2);
  }

  // 4) Staff Handoff Path A: Open chained session as SEPARATE multi-ticket drafts (0 GL posted!)
  const jeBefore = await prisma.journalEntry.count();
  const sep = await confirmVisitSessionToDrafts({
    tenantSlug: "default",
    visitSessionId: sessionA,
    mode: "SEPARATE",
    warehouseId: wh.id,
    softHoldEnabled: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(sep.mode, "SEPARATE");
  assert.equal(sep.draftIds.length, 2);
  assert.equal(await prisma.journalEntry.count(), jeBefore);

  const draft1 = await getDraftSalesInvoice({ tenantSlug: "default", draftId: sep.draftIds[0] });
  const draft2 = await getDraftSalesInvoice({ tenantSlug: "default", draftId: sep.draftIds[1] });
  assert.equal(draft1?.visitSessionId, sessionA);
  assert.equal(draft1?.sessionSequence, 1);
  assert.equal(draft1?.fulfillmentMode, "DIRECT_COUNTER_DISPATCH");
  assert.equal(draft2?.visitSessionId, sessionA);
  assert.equal(draft2?.sessionSequence, 2);
  assert.equal(draft2?.fulfillmentMode, "QUEUE_OUTBOUND_PICK");

  // Soft holds reserved 2 base (piece) + 12 base (carton) = 14 base
  const balAfterSep = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterSep?.reservedBaseQty), 14);

  // 5) Staff Handoff Path B: Merge Session A into ONE unified draft (old separate holds released cleanly, still 14 base reserved, 0 GL posted!)
  const merged = await confirmVisitSessionToDrafts({
    tenantSlug: "default",
    visitSessionId: sessionA,
    mode: "MERGED",
    warehouseId: wh.id,
    softHoldEnabled: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(merged.mode, "MERGED");
  assert.equal(merged.draftIds.length, 1);
  assert.equal(await prisma.journalEntry.count(), jeBefore);

  const mergedDraft = await getDraftSalesInvoice({
    tenantSlug: "default",
    draftId: merged.draftIds[0],
  });
  assert.ok(mergedDraft);
  assert.equal(mergedDraft.visitSessionId, sessionA);
  assert.equal(mergedDraft.lines.length, 2);
  assert.equal(mergedDraft.totalAmount, 2360); // 2 * 180 + 1 * 2000

  const balAfterMerge = await prisma.stockBalance.findUnique({
    where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
  });
  assert.equal(Number(balAfterMerge?.reservedBaseQty), 14, "Merging drafts must release old holds without double-reserving");

  // 6) Convert merged draft -> single canonical ReceiptVoucher (0 duplicate InstallmentVoucher)
  const converted = await convertDraftSalesInvoice({
    tenantSlug: "default",
    draftId: mergedDraft.id,
    customerId: mergedDraft.customerId,
    warehouseId: wh.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    creditPaid: 2360,
    tenderedCash: 2500,
    treasuryAccountId: treasury.id,
    currency: "YER",
    date: "2026-07-23",
    skipApprovalCheck: true,
    actor: ADMIN_ACTOR,
  });
  assert.equal(converted.invoice.totalAmount, 2360);
  assert.equal(converted.changeDue, 140);
  assert.ok(converted.receipt?.voucherNumber);
  assert.equal(
    await prisma.installmentVoucher.count({ where: { voucherNo: converted.receipt.voucherNumber } }),
    0
  );

  // Verify audit logs recorded visitSessionId & KIOSK_SESSION_MERGED_DRAFT
  const mergeAudit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "KIOSK_SESSION_MERGED_DRAFT" },
  });
  assert.ok(mergeAudit && mergeAudit.details.includes(sessionA));
});

test("After-Sale Control Plane: unpaired 401 isolation, zero cost leak lookup, request-only submission & rejection, partial return (CREDIT_NOTE + RETURN_IN + DR Inv/CR COGS + Treasury), full void (0 deleted JEs), and edit reverse+re-issue", async () => {
  const { wh, item, treasury } = await seedKioskTestMasters();

  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2025-12-31" },
    create: { id: "default", periodLockDate: "2025-12-31" },
  });

  const screen = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة ما بعد البيع",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });

  // 0) Unpaired visitor CANNOT bypass kiosk device token for after-sale lookup or submission
  const unauthLookup = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=after_sale_lookup&invoiceNumber=INV-X&verify=123456")
  );
  assert.equal(unauthLookup.status, 401);

  const unauthSubmit = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SUBMIT_AFTER_SALE_REQUEST",
        invoiceNumber: "INV-X",
        verify: "123456",
        requestType: "FULL_REFUND",
        reason: "محاولة غير مصرح بها",
      }),
    })
  );
  assert.equal(unauthSubmit.status, 401);

  // Helper to create a paid direct-sale invoice through the walk-in gate
  async function createPaidInvoice(qtyPieces: number, dateStr: string) {
    const regRes = await kioskApiPost(
      new NextRequest("http://localhost:3010/api/portal/kiosk", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Kiosk-Device-Id": screen.device.deviceId,
          "X-Kiosk-Token": screen.pairingToken,
        },
        body: JSON.stringify({
          action: "DIRECT_REGISTER_GOODS",
          customerName: "تاجر الجملة القديم",
          customerPhone: "0771555888",
          items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: qtyPieces }],
        }),
      })
    );
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { ticket: { id: string } };
    const total = qtyPieces * 180;
    const paid = await collectAndPayWalkInTicket({
      tenantSlug: "default",
      ticketId: regJson.ticket.id,
      warehouseId: wh.id,
      treasuryAccountId: treasury.id,
      fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
      creditPaid: total,
      tenderedCash: total,
      currency: "YER",
      date: dateStr,
      skipApprovalCheck: true,
      actor: ADMIN_ACTOR,
    });
    return paid;
  }

  // --- TEST A: Lookup + Request-Only + Partial Return & Refund (CREDIT_NOTE + RETURN_IN + DR Inv/CR COGS + Treasury) ---
  const saleA = await createPaidInvoice(5, "2026-07-24"); // 5 * 180 = 900 YER
  const invAId = saleA.invoice.id;
  const invANo = saleA.invoice.invoiceNumber;
  const invAQr = saleA.invoice.qrVerificationHash || "0771555888";

  // Wrong verify token -> 404 (prevents invoice enumeration)
  const badLookup = await kioskApiGet(
    new NextRequest(
      `http://localhost:3010/api/portal/kiosk?action=after_sale_lookup&invoiceNumber=${encodeURIComponent(invANo)}&verify=WRONG999`,
      {
        headers: {
          "X-Kiosk-Device-Id": screen.device.deviceId,
          "X-Kiosk-Token": screen.pairingToken,
        },
      }
    )
  );
  assert.equal(badLookup.status, 404);

  // Valid lookup -> 200 & ZERO internal cost/margin leakage
  const okLookup = await kioskApiGet(
    new NextRequest(
      `http://localhost:3010/api/portal/kiosk?action=after_sale_lookup&invoiceNumber=${encodeURIComponent(invANo)}&verify=${encodeURIComponent(invAQr.slice(0, 8))}`,
      {
        headers: {
          "X-Kiosk-Device-Id": screen.device.deviceId,
          "X-Kiosk-Token": screen.pairingToken,
        },
      }
    )
  );
  assert.equal(okLookup.status, 200);
  const lookupJson = (await okLookup.json()) as {
    found: boolean;
    invoice: {
      invoiceId: string;
      invoiceNumber: string;
      lines: Array<{ id: string; itemId: string; description: string; quantity: number; unitPrice: number }>;
    };
  };
  assert.equal(lookupJson.found, true);
  assert.equal(lookupJson.invoice.invoiceNumber, invANo);
  for (const l of lookupJson.invoice.lines as Array<Record<string, unknown>>) {
    assert.equal("purchasePrice" in l, false);
    assert.equal("costOfGoodsSold" in l, false);
    assert.equal("avgUnitCostBase" in l, false);
  }

  // Customer submits request-only PARTIAL_RETURN (2 pieces) -> ZERO immediate invoice/stock/GL mutation
  const stockBeforeReq = Number(
    (
      await prisma.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      })
    )?.onHandBaseQty
  );
  const jeBeforeReq = await prisma.journalEntry.count();
  const submitReqRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": screen.device.deviceId,
        "X-Kiosk-Token": screen.pairingToken,
      },
      body: JSON.stringify({
        action: "SUBMIT_AFTER_SALE_REQUEST",
        invoiceNumber: invANo,
        verify: "0771555888",
        requestType: "PARTIAL_RETURN",
        reason: "تعديل الكمية — إرجاع قطعتين سليمتين",
        requestedLines: [{ invoiceItemId: lookupJson.invoice.lines[0].id, quantity: 2 }],
      }),
    })
  );
  assert.equal(submitReqRes.status, 201);
  const submitReqJson = (await submitReqRes.json()) as {
    request: { id: string; requestNumber: string; requestStatus: string };
  };
  assert.equal(submitReqJson.request.requestStatus, "PENDING_STAFF_APPROVAL");
  assert.equal(await prisma.journalEntry.count(), jeBeforeReq, "Customer after-sale request MUST NOT post any GL entry");

  // Also test rejecting a second duplicate request cleanly
  const req2Res = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": screen.device.deviceId,
        "X-Kiosk-Token": screen.pairingToken,
      },
      body: JSON.stringify({
        action: "SUBMIT_AFTER_SALE_REQUEST",
        invoiceNumber: invANo,
        verify: "0771555888",
        requestType: "FULL_REFUND",
        reason: "طلب مكرر للاختبار",
      }),
    })
  );
  const req2Json = (await req2Res.json()) as { request: { id: string } };
  const rejected = await rejectAfterSaleRequest({
    tenantSlug: "default",
    requestId: req2Json.request.id,
    reason: "طلب مكرر",
    actor: ADMIN_ACTOR,
  });
  assert.equal(rejected.requestStatus, "REJECTED");
  assert.equal(await prisma.journalEntry.count(), jeBeforeReq);

  // Staff executes Partial Return & Cash Refund (2 pieces = 360 YER)
  const treasuryBeforePartial = Number(
    (await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } }))?.balance || 0
  );
  const partialRes = await executePartialReturnAndRefund({
    tenantSlug: "default",
    invoiceId: invAId,
    requestId: submitReqJson.request.id,
    reason: "اعتماد مرتجع جزئي لقطعتين",
    date: "2026-07-24",
    treasuryAccountId: treasury.id,
    refundCashAmount: 360,
    items: [
      {
        invoiceItemId: lookupJson.invoice.lines[0].id,
        itemId: item.id,
        description: item.nameAr,
        unitCode: "PIECE",
        unitLabel: "حبة",
        factorToBase: 1,
        quantity: 2,
        unitPrice: 180,
        warehouseId: wh.id,
      },
    ],
    actor: ADMIN_ACTOR,
  });
  assert.equal(partialRes.creditNote.totalAmount, 360);
  assert.equal(partialRes.refundCashAmount, 360);

  const stockAfterPartial = Number(
    (
      await prisma.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      })
    )?.onHandBaseQty
  );
  assert.equal(stockAfterPartial, stockBeforeReq + 2, "Partial return must restore 2 base units via RETURN_IN");

  const retMovement = await prisma.stockMovement.findFirst({
    where: {
      movementType: "RETURN_IN",
      referenceType: "CREDIT_NOTE",
      referenceId: partialRes.creditNote.invoiceNumber,
    },
  });
  assert.ok(retMovement, "Expected RETURN_IN stock movement for Sales CREDIT_NOTE");

  const treasuryAfterPartial = Number(
    (await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } }))?.balance || 0
  );
  assert.equal(
    Math.round((treasuryBeforePartial - treasuryAfterPartial) * 100) / 100,
    360,
    "TreasuryAccount balance must decrease by exact 360 YER cash refund"
  );

  // --- TEST B: Staff Full Refund / Void (Zero Hard-Deleted JEs + Stock & Treasury Reconciled) ---
  const stockBeforeB = Number(
    (
      await prisma.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      })
    )?.onHandBaseQty
  );
  const treasuryBeforeB = Number(
    (await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } }))?.balance || 0
  );
  const saleB = await createPaidInvoice(3, "2026-07-24"); // 540 YER
  const jeCountBeforeVoid = await prisma.journalEntry.count();

  const voidRes = await executeFullRefundAndVoid({
    tenantSlug: "default",
    invoiceId: saleB.invoice.id,
    reason: "إلغاء واسترداد كامل لخطأ في الطلب",
    date: "2026-07-24",
    actor: ADMIN_ACTOR,
  });
  assert.equal(voidRes.voidedInvoiceNumber, saleB.invoice.invoiceNumber);
  assert.equal(voidRes.reversedReceiptsTotal, 540);
  assert.ok(
    (await prisma.journalEntry.count()) > jeCountBeforeVoid,
    "Full void must create reversing JournalEntry rows and NEVER hard-delete posted JEs"
  );
  const invBAfterVoid = await prisma.salesInvoice.findUnique({ where: { id: saleB.invoice.id } });
  assert.equal(invBAfterVoid?.status, "VOIDED");

  const stockAfterVoidB = Number(
    (
      await prisma.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      })
    )?.onHandBaseQty
  );
  assert.equal(stockAfterVoidB, stockBeforeB, "Full void must restore exact stock onHandBaseQty");

  const treasuryAfterVoidB = Number(
    (await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } }))?.balance || 0
  );
  assert.equal(
    Math.round((treasuryAfterVoidB - treasuryBeforeB) * 100) / 100,
    0,
    "Full void must reconcile TreasuryAccount balance back to exact pre-sale level"
  );

  // --- TEST C: Staff Edit Posted Bill (Atomic Reverse + Re-Issue Linked via Amendment Metadata) ---
  const stockBeforeC = stockAfterVoidB;
  const treasuryBeforeC = treasuryAfterVoidB;
  const saleC = await createPaidInvoice(4, "2026-07-24"); // 720 YER

  const editRes = await executeEditPostedInvoice({
    tenantSlug: "default",
    invoiceId: saleC.invoice.id,
    reason: "تعديل الكمية من 4 إلى 2 حبة",
    date: "2026-07-24",
    treasuryAccountId: treasury.id,
    creditPaid: 360,
    items: [
      {
        itemId: item.id,
        description: item.nameAr,
        unitCode: "PIECE",
        unitLabel: "حبة",
        factorToBase: 1,
        quantity: 2,
        unitPrice: 180,
        warehouseId: wh.id,
      },
    ],
    actor: ADMIN_ACTOR,
  });
  assert.equal(editRes.voidedInvoiceId, saleC.invoice.id);
  assert.equal(editRes.reissuedInvoice.originalInvoiceId, saleC.invoice.id);
  assert.equal(editRes.reissuedInvoice.totalAmount, 360);
  assert.equal(editRes.netCashRefund, 360);
  assert.ok(editRes.receipt?.voucherNumber);
  assert.equal(
    await prisma.installmentVoucher.count({ where: { voucherNo: editRes.receipt.voucherNumber } }),
    0
  );

  const stockAfterEditC = Number(
    (
      await prisma.stockBalance.findUnique({
        where: { itemId_warehouseId: { itemId: item.id, warehouseId: wh.id } },
      })
    )?.onHandBaseQty
  );
  assert.equal(stockAfterEditC, stockBeforeC - 2, "Atomic reverse+reissue must deduct net 2 base units");

  const treasuryAfterEditC = Number(
    (await prisma.treasuryAccount.findUnique({ where: { id: treasury.id } }))?.balance || 0
  );
  assert.equal(
    Math.round((treasuryAfterEditC - treasuryBeforeC) * 100) / 100,
    360,
    "Atomic reverse+reissue must net exactly +360 YER in TreasuryAccount"
  );

  // Verify Staff Control Panel snapshot & ImmutableAuditLog entries
  const controlSnap = await listAfterSaleControlData({ tenantSlug: "default" });
  assert.ok(controlSnap.requests.some((r) => r.id === submitReqJson.request.id && r.requestStatus === "APPROVED_EXECUTED"));
  assert.ok(controlSnap.postedInvoices.some((i) => i.id === editRes.reissuedInvoice.id && Boolean(i.amendmentSummary)));

  for (const actionType of [
    "AFTER_SALE_REQUEST_SUBMITTED",
    "AFTER_SALE_REQUEST_REJECTED",
    "AFTER_SALE_PARTIAL_RETURN_EXECUTED",
    "AFTER_SALE_FULL_VOID_EXECUTED",
    "AFTER_SALE_EDIT_REISSUED",
  ]) {
    const log = await prisma.immutableAuditLog.findFirst({ where: { actionType } });
    assert.ok(log, `Expected ImmutableAuditLog entry for ${actionType}`);
  }
});

test("Client Portal After-Sale Control Plane: ownership enforcement, request-only CLIENT_PORTAL submission, unified staff queue badge, cumulative return cap, active CN void guard, client history status, and global Σ DR = Σ CR", async () => {
  const { wh, item, existingCustomer, treasury } = await seedKioskTestMasters();

  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: { periodLockDate: "2025-12-31" },
    create: { id: "default", periodLockDate: "2025-12-31" },
  });

  // Create two distinct ClientPortalAccounts (Client A owns existingCustomer; Client B owns a different Customer)
  const otherCustomer = await prisma.$transaction((tx) =>
    ensureCustomerWithAccountTx(tx, {
      name: "عميل آخر مستقل",
      phone: "967778999000",
      tenantSlug: "default",
    })
  );

  const portalAccA = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      fullName: existingCustomer.nameAr,
      phone: existingCustomer.phone,
      normalizedPhone: existingCustomer.phone,
      email: "client-a-asr@test.local",
      normalizedEmail: "client-a-asr@test.local",
      passwordHash: "hash-a",
      clientType: "DIRECT_CLIENT",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
      customerId: existingCustomer.id,
    },
  });

  const portalAccB = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      fullName: "عميل آخر مستقل",
      phone: "967778999000",
      normalizedPhone: "967778999000",
      email: "client-b-asr@test.local",
      normalizedEmail: "client-b-asr@test.local",
      passwordHash: "hash-b",
      clientType: "DIRECT_CLIENT",
      sectorMode: "COMMERCIAL_ONLY",
      status: "ACTIVE",
      customerId: otherCustomer.id,
    },
  });

  // Issue a paid invoice for Client A (4 pieces = 720 YER)
  const screen = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة الاختبار الموحّد",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    idleTimeoutSec: 90,
    actor: ADMIN_ACTOR,
  });
  const regRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Kiosk-Device-Id": screen.device.deviceId,
        "X-Kiosk-Token": screen.pairingToken,
      },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: existingCustomer.nameAr,
        customerPhone: existingCustomer.phone,
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 4 }],
      }),
    })
  );
  const regJson = (await regRes.json()) as { ticket: { id: string } };
  const paidA = await collectAndPayWalkInTicket({
    tenantSlug: "default",
    ticketId: regJson.ticket.id,
    warehouseId: wh.id,
    treasuryAccountId: treasury.id,
    fulfillmentMode: "DIRECT_COUNTER_DISPATCH",
    creditPaid: 720,
    tenderedCash: 720,
    currency: "YER",
    date: "2026-07-25",
    skipApprovalCheck: true,
    actor: ADMIN_ACTOR,
  });

  // 1) Cross-client ownership check: Client B CANNOT view Client A's invoice lines or submit a request on Client A's bill
  const forbiddenLines = await getClientPortalInvoiceLines({
    tenantSlug: "default",
    customerId: portalAccB.customerId,
    invoiceId: paidA.invoice.id,
  });
  assert.equal(forbiddenLines, null, "Client B must NEVER view Client A's invoice lines");

  await assert.rejects(
    () =>
      submitClientPortalAfterSaleRequest({
        tenantSlug: "default",
        clientAccountId: portalAccB.id,
        customerId: portalAccB.customerId,
        clientDisplayName: portalAccB.fullName,
        invoiceId: paidA.invoice.id,
        requestType: "FULL_REFUND",
        reason: "محاولة وصول غير مصرح بها",
      }),
    /INVOICE_NOT_OWNED_BY_CLIENT/
  );

  // 2) Client A fetches their own invoice lines (zero cost/margin fields) & submits request-only PARTIAL_RETURN (1 piece)
  const ownLines = await getClientPortalInvoiceLines({
    tenantSlug: "default",
    customerId: portalAccA.customerId,
    invoiceId: paidA.invoice.id,
  });
  assert.ok(ownLines && ownLines.lines.length === 1);
  assert.equal("purchasePrice" in (ownLines.lines[0] as unknown as Record<string, unknown>), false);
  assert.equal("costOfGoodsSold" in (ownLines.lines[0] as unknown as Record<string, unknown>), false);

  const jeBeforePortalReq = await prisma.journalEntry.count();
  const portalReq = await submitClientPortalAfterSaleRequest({
    tenantSlug: "default",
    clientAccountId: portalAccA.id,
    customerId: portalAccA.customerId,
    clientDisplayName: portalAccA.fullName,
    clientPhone: portalAccA.phone,
    invoiceId: paidA.invoice.id,
    requestType: "PARTIAL_RETURN",
    reason: "إرجاع قطعة واحدة عبر بوابة العملاء",
    requestedLines: [{ invoiceItemId: ownLines.lines[0].id, quantity: 1 }],
  });
  assert.equal(portalReq.sourceChannel, "CLIENT_PORTAL");
  assert.equal(portalReq.requestStatus, "PENDING_STAFF_APPROVAL");
  assert.equal(await prisma.journalEntry.count(), jeBeforePortalReq, "Portal request must NOT mutate GL directly");

  // 3) Unified Staff Control Panel shows the CLIENT_PORTAL request with origin metadata
  const staffSnap = await listAfterSaleControlData({ tenantSlug: "default" });
  const foundStaffReq = staffSnap.requests.find((r) => r.id === portalReq.id);
  assert.ok(foundStaffReq && foundStaffReq.sourceChannel === "CLIENT_PORTAL");

  // 4) Staff approves & executes partial return (1 piece = 180 YER)
  const execRet = await executePartialReturnAndRefund({
    tenantSlug: "default",
    invoiceId: paidA.invoice.id,
    requestId: portalReq.id,
    reason: "اعتماد طلب العميل من البوابة",
    date: "2026-07-25",
    treasuryAccountId: treasury.id,
    refundCashAmount: 180,
    items: [
      {
        invoiceItemId: ownLines.lines[0].id,
        itemId: item.id,
        description: item.nameAr,
        unitCode: "PIECE",
        unitLabel: "حبة",
        factorToBase: 1,
        quantity: 1,
        unitPrice: 180,
        warehouseId: wh.id,
      },
    ],
    actor: ADMIN_ACTOR,
  });
  assert.equal(execRet.creditNote.totalAmount, 180);

  // 5) Cross-department safety guards:
  //    a) Cumulative return > original total (trying to return 4 more after already returning 1) MUST be rejected!
  await assert.rejects(
    () =>
      executePartialReturnAndRefund({
        tenantSlug: "default",
        invoiceId: paidA.invoice.id,
        reason: "تجاوز الكمية المفوترة",
        date: "2026-07-25",
        items: [
          {
            invoiceItemId: ownLines.lines[0].id,
            itemId: item.id,
            description: item.nameAr,
            unitCode: "PIECE",
            unitLabel: "حبة",
            factorToBase: 1,
            quantity: 4,
            unitPrice: 180,
            warehouseId: wh.id,
          },
        ],
        actor: ADMIN_ACTOR,
      }),
    /RETURN_EXCEEDS_INVOICE/
  );

  //    b) Full void on an invoice with an active Credit Note MUST be blocked to prevent double stock restoration!
  await assert.rejects(
    () =>
      executeFullRefundAndVoid({
        tenantSlug: "default",
        invoiceId: paidA.invoice.id,
        reason: "محاولة إلغاء بعد إشعار دائن",
        date: "2026-07-25",
        actor: ADMIN_ACTOR,
      }),
    /ACTIVE_CREDIT_NOTE_EXISTS/
  );

  // 6) Client Portal history surfaces APPROVED_EXECUTED + linked credit note number to Client A (and NOT to Client B)
  const histA = await listClientPortalAfterSaleRequests({
    tenantSlug: "default",
    clientAccountId: portalAccA.id,
    customerId: portalAccA.customerId,
  });
  const histEntryA = histA.find((r) => r.id === portalReq.id);
  assert.ok(histEntryA);
  assert.equal(histEntryA.requestStatus, "APPROVED_EXECUTED");
  assert.equal(histEntryA.executedDocumentNumber, execRet.creditNote.invoiceNumber);

  const histB = await listClientPortalAfterSaleRequests({
    tenantSlug: "default",
    clientAccountId: portalAccB.id,
    customerId: portalAccB.customerId,
  });
  assert.equal(histB.some((r) => r.id === portalReq.id), false);

  // 7) Global Accounting Integrity Check: Σ baseDebit === Σ baseCredit across all posted GL lines!
  const allGlLines = await prisma.journalEntryLine.findMany({
    where: { journalEntry: { status: "POSTED" } },
    select: { baseDebit: true, baseCredit: true },
  });
  const totalDr = allGlLines.reduce((s, l) => s + Number(l.baseDebit || 0), 0);
  const totalCr = allGlLines.reduce((s, l) => s + Number(l.baseCredit || 0), 0);
  assert.ok(
    Math.abs(totalDr - totalCr) < 0.01,
    `Expected balanced GL (Σ DR=${totalDr}, Σ CR=${totalCr})`
  );
});
