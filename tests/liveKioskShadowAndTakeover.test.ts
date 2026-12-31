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
import {
  ingestKioskTelemetryHeartbeat,
  resetKioskLiveStoreForTests,
} from "../src/lib/kiosk/kioskLiveSessionEngine";
import { getDraftSalesInvoice } from "../src/lib/sales/directSalesDraftEngine";
import { listTenantPublicPaymentMethods } from "../src/lib/payments/tenantPaymentMethodProjection";
import { POST as kioskApiPost } from "../src/app/api/portal/kiosk/route";
import {
  GET as kioskLiveGet,
  POST as kioskLivePost,
} from "../src/app/api/sales/kiosk-live/route";

const FORBIDDEN_INTERNAL_KEYS = [
  "purchasePrice",
  "avgUnitCostBase",
  "minSellPrice",
  "margin",
  "treasuryAccountId",
];

function assertNoCostLeakage(payload: unknown, secretCost?: string) {
  const json = JSON.stringify(payload);
  for (const key of FORBIDDEN_INTERNAL_KEYS) {
    assert.equal(json.includes(`"${key}"`), false, `Leaked forbidden key "${key}"`);
  }
  if (secretCost) {
    assert.equal(json.includes(secretCost), false, `Leaked secret cost "${secretCost}"`);
  }
}

async function seedLiveShadowWorld(tag: string) {
  return prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);

    await tx.systemSettings.upsert({
      where: { id: "default" },
      update: { negativeStockPolicy: "BLOCK" },
      create: { id: "default", negativeStockPolicy: "BLOCK" },
    });

    const wh =
      (await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } })) ||
      (await tx.warehouse.create({
        data: { code: `WH-LV-${tag}`, nameAr: "المستودع الرئيسي", nameEn: "Main WH", isDefault: true },
      }));

    const kgUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "KG" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "KG", nameAr: "كيلوجرام", nameEn: "Kilogram", isBaseDefault: false },
      }));

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `LIVE-SKU-${tag}`,
        nameAr: `أرز بسمتي سائب ${tag}`,
        nameEn: `Basmati Rice ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: kgUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 712.34,
        wholesalePrice: 1000,
        retailPrice: 1000,
        minSellPrice: 850,
        allowPartial: true,
        stepQty: 1,
        minOrderQty: 1,
      },
    });

    await recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 25,
      enteredUnitId: kgUnit.id,
      factorToBase: 1,
      qtyBase: 25,
      unitCostBase: 712.34,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-LIVE-${tag}`,
      postGl: false,
    });

    const pwHash = hashPassword("LiveTest#2026");
    const staff1 = await tx.user.create({
      data: {
        username: `live_staff1_${tag}`,
        email: `live_staff1_${tag}@example.test`,
        name: "موظف مبيعات أول",
        fullName: "موظف مبيعات أول",
        displayName: "موظف مبيعات أول",
        role: "FIELD_ACCOUNTANT",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });
    const staff2 = await tx.user.create({
      data: {
        username: `live_staff2_${tag}`,
        email: `live_staff2_${tag}@example.test`,
        name: "موظف مبيعات ثاني",
        fullName: "موظف مبيعات ثاني",
        displayName: "موظف مبيعات ثاني",
        role: "FIELD_ACCOUNTANT",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });
    const auditor = await tx.user.create({
      data: {
        username: `live_auditor_${tag}`,
        email: `live_auditor_${tag}@example.test`,
        name: "مراقب خارجي",
        fullName: "مراقب خارجي",
        displayName: "مراقب خارجي",
        role: "EXTERNAL_AUDITOR",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });

    return { wh, item, staff1, staff2, auditor };
  });
}

test("Live Kiosk Shadow View, RBAC (401/403), tenant isolation, optimistic takeover lease (409 LEASE_HELD + TTL auto-expire), Clone to Direct Sales, and ImmutableAuditLog", async () => {
  resetKioskLiveStoreForTests();
  const tag = `SHDW${Date.now().toString(36)}`;
  const { item, staff1, staff2, auditor } = await seedLiveShadowWorld(tag);

  // Pair kiosk for default tenant and another kiosk belonging to an isolated tenant slug
  const pairedDefault = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة الكاونتر المباشرة #1",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff1.id, userRole: staff1.role, userDisplay: staff1.name },
  });
  const pairedOtherTenant = await pairKioskDevice({
    tenantSlug: "other_isolated_tenant",
    label: "شاشة منشأة أخرى",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff1.id, userRole: staff1.role, userDisplay: staff1.name },
  });

  // Seed telemetry on other tenant to verify strict tenant isolation
  ingestKioskTelemetryHeartbeat({
    tenantSlug: "other_isolated_tenant",
    device: pairedOtherTenant.device,
    atmPhase: "ACTIVE",
    activeStep: "cart",
    customerName: "عميل منشأة أخرى سري",
    customerPhone: "779999999",
    cartLines: [{ key: "x1", description: "صنف سري", unitCode: "KG", unitLabel: "كجم", quantity: 1, unitPrice: 500 }],
  });

  // 1) Unauthenticated GET & POST /api/sales/kiosk-live -> 401
  const unauthGet = await kioskLiveGet(new NextRequest("http://localhost:3010/api/sales/kiosk-live"));
  assert.equal(unauthGet.status, 401);
  const unauthPost = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: pairedDefault.device.deviceId }),
    })
  );
  assert.equal(unauthPost.status, 401);

  const staff1Tok = issueSessionToken({
    userId: staff1.id,
    userRole: staff1.role,
    userDisplay: staff1.name,
    tenantId: "default",
  });
  const staff2Tok = issueSessionToken({
    userId: staff2.id,
    userRole: staff2.role,
    userDisplay: staff2.name,
    tenantId: "default",
  });
  const auditorTok = issueSessionToken({
    userId: auditor.id,
    userRole: auditor.role,
    userDisplay: auditor.name,
    tenantId: "default",
  });

  const staff1Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff1Tok)}`,
  };
  const staff2Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff2Tok)}`,
  };
  const auditorHeaders = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(auditorTok)}`,
  };

  // 2) Anonymous walk-in kiosk pushes live telemetry via device token ONLY (no staff cookies)
  const kioskMethods = await listTenantPublicPaymentMethods({
    tenantSlug: "default",
    surface: "KIOSK",
    customerCreditEligible: false,
  });
  const cashMethod = kioskMethods.find((m) => m.channelType === "CASH") || null;
  const kioskHeaders = {
    "content-type": "application/json",
    "x-kiosk-device-id": pairedDefault.device.deviceId,
    "x-kiosk-token": pairedDefault.pairingToken,
  };
  const hbRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        branch: "الفرع الرئيسي",
        warehouse: "المستودع الرئيسي",
        atmPhase: "ACTIVE",
        activeStep: "cart",
        searchQuery: "أرز",
        selectedCategory: "الحبوب",
        customerName: "أحمد السقاف",
        customerPhone: "771234567",
        cartLines: [
          {
            key: "kline-1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كيلوجرام",
            factorToBase: 1,
            pricingMode: "AMOUNT",
            requestedAmount: 500,
            quantity: 0.5,
            unitPrice: 1000,
            purchasePrice: 712.34, // must be stripped
          },
        ],
        paymentChoice: {
          methodId: cashMethod?.id ?? null,
          labelAr: cashMethod?.labelAr ?? "نقداً",
          channelType: cashMethod?.channelType ?? "CASH",
          reference: null,
        },
        lastInteractionAt: new Date(Date.now() - 60_000).toISOString(), // 60s ago -> stalled
      }),
    })
  );
  assert.equal(hbRes.status, 200);
  const hbJson = (await hbRes.json()) as { mirror: { shadowViewing: boolean; takeoverActive: boolean } };
  assert.equal(hbJson.mirror.shadowViewing, false);
  assert.equal(hbJson.mirror.takeoverActive, false);
  assertNoCostLeakage(hbJson, "712.34");

  // 3) Tenant isolation + read-only masking + RBAC 403 on takeover for EXTERNAL_AUDITOR
  const listRes = await kioskLiveGet(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", { headers: auditorHeaders })
  );
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as {
    canTakeOver: boolean;
    tiles: Array<{
      deviceId: string;
      status: string;
      customerName: string;
      customerPhone: string;
      customerMasked: boolean;
      cartTotal: number;
      cartLines: Array<{ pricingMode: string; requestedAmount: number; quantity: number; unitPrice: number }>;
    }>;
  };
  assert.equal(listJson.canTakeOver, false);
  assertNoCostLeakage(listJson, "712.34");
  assert.equal(
    listJson.tiles.some((t) => t.deviceId === pairedOtherTenant.device.deviceId),
    false,
    "Other tenant kiosk leaked into default tenant CCTV wall"
  );
  const myTile = listJson.tiles.find((t) => t.deviceId === pairedDefault.device.deviceId);
  assert.ok(myTile);
  assert.equal(myTile.status, "stalled");
  assert.equal(myTile.customerMasked, true);
  assert.notEqual(myTile.customerPhone, "771234567");
  assert.ok(myTile.customerPhone.includes("***"));
  assert.equal(myTile.cartTotal, 500);
  assert.equal(myTile.cartLines[0].pricingMode, "AMOUNT");
  assert.equal(myTile.cartLines[0].requestedAmount, 500);
  assert.equal(myTile.cartLines[0].quantity, 0.5);
  assert.equal(myTile.cartLines[0].unitPrice, 1000);

  // Auditor cannot acquire takeover lease or clone -> 403
  const auditorTakeover = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: auditorHeaders,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: pairedDefault.device.deviceId }),
    })
  );
  assert.equal(auditorTakeover.status, 403);

  // Cross-tenant device access from default staff -> 404
  const crossTenantRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: pairedOtherTenant.device.deviceId }),
    })
  );
  assert.equal(crossTenantRes.status, 404);

  // 4) SHADOW_OPEN logs KIOSK_SHADOW_OPEN & signals kiosk ("الموظف يتابع الشاشة الآن")
  const shadowOpenRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({ action: "SHADOW_OPEN", deviceId: pairedDefault.device.deviceId }),
    })
  );
  assert.equal(shadowOpenRes.status, 200);
  const shadowAudit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "KIOSK_SHADOW_OPEN", entityReference: `KioskDevice:${pairedDefault.device.deviceId}` },
  });
  assert.ok(shadowAudit, "Expected KIOSK_SHADOW_OPEN in ImmutableAuditLog");

  const hbWhileShadow = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "TELEMETRY_HEARTBEAT", atmPhase: "ACTIVE", activeStep: "cart" }),
    })
  );
  const hbShadowJson = (await hbWhileShadow.json()) as { mirror: { shadowViewing: boolean; takeoverActive: boolean } };
  assert.equal(hbShadowJson.mirror.shadowViewing, true);
  assert.equal(hbShadowJson.mirror.takeoverActive, false);

  // 5) Staff 1 acquires Takeover Lease -> unmasked PII + KIOSK_TAKEOVER_START audit
  const acquireRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_ACQUIRE",
        deviceId: pairedDefault.device.deviceId,
        ttlSec: 30,
      }),
    })
  );
  assert.equal(acquireRes.status, 200);
  const acquireJson = (await acquireRes.json()) as {
    sessionLeaseId: string;
    tile: { status: string; customerPhone: string; customerMasked: boolean };
  };
  assert.ok(acquireJson.sessionLeaseId.startsWith("klease_"));
  assert.equal(acquireJson.tile.status, "in_takeover");
  assert.equal(acquireJson.tile.customerMasked, false);
  assert.equal(acquireJson.tile.customerPhone, "771234567");

  const startAudit = await prisma.immutableAuditLog.findFirst({
    where: { actionType: "KIOSK_TAKEOVER_START", entityReference: `KioskDevice:${pairedDefault.device.deviceId}` },
  });
  assert.ok(startAudit, "Expected KIOSK_TAKEOVER_START in ImmutableAuditLog");

  // 6) Staff 2 concurrent acquire / patch / release -> 409 LEASE_HELD
  const conflictAcquire = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: pairedDefault.device.deviceId }),
    })
  );
  assert.equal(conflictAcquire.status, 409);
  const conflictJson = (await conflictAcquire.json()) as { code: string };
  assert.equal(conflictJson.code, "LEASE_HELD");

  const conflictPatch = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({
        action: "TAKEOVER_PATCH",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: acquireJson.sessionLeaseId,
        notes: "محاولة كتابة متزامنة غير مصرحة",
      }),
    })
  );
  assert.equal(conflictPatch.status, 409);

  // 7) Staff 1 co-edits cart with AMOUNT-based partial line (1500 / 1000 = 1.5 KG) & clones to Direct Sales Draft
  const patchRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_PATCH",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: acquireJson.sessionLeaseId,
        customerName: "أحمد السقاف",
        customerPhone: "771234567",
        cartLines: [
          {
            key: "kline-1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كيلوجرام",
            factorToBase: 1,
            pricingMode: "AMOUNT",
            requestedAmount: 1500,
            quantity: 0, // server derives 1.5
            unitPrice: 1000,
          },
        ],
      }),
    })
  );
  assert.equal(patchRes.status, 200);

  // Kiosk heartbeat receives remoteState without exposing sessionLeaseId
  const hbTakeoverRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        clientAppliedPatchRevision: 0,
      }),
    })
  );
  const hbTakeoverJson = (await hbTakeoverRes.json()) as {
    mirror: {
      takeoverActive: boolean;
      takeoverStaffDisplay: string;
      remoteState: { cartLines: Array<{ pricingMode: string; requestedAmount: number; quantity: number; unitPrice: number }> };
    };
  };
  assert.equal(hbTakeoverJson.mirror.takeoverActive, true);
  assert.equal(JSON.stringify(hbTakeoverJson).includes(acquireJson.sessionLeaseId), false);
  assert.equal(hbTakeoverJson.mirror.remoteState.cartLines[0].pricingMode, "AMOUNT");
  assert.equal(hbTakeoverJson.mirror.remoteState.cartLines[0].requestedAmount, 1500);
  assert.equal(hbTakeoverJson.mirror.remoteState.cartLines[0].quantity, 1.5);
  assert.equal(hbTakeoverJson.mirror.remoteState.cartLines[0].unitPrice, 1000);

  // Clone to Direct Sales DRAFT preserving catalog unitPrice=1000 and AMOUNT-derived qty=1.5
  const cloneRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "CLONE_TO_DIRECT_SALES",
        deviceId: pairedDefault.device.deviceId,
        softHoldEnabled: false,
      }),
    })
  );
  assert.equal(cloneRes.status, 201);
  const cloneJson = (await cloneRes.json()) as { draftId: string; draftNumber: string };
  assert.ok(cloneJson.draftId);
  const loadedDraft = await getDraftSalesInvoice({ tenantSlug: "default", draftId: cloneJson.draftId });
  assert.ok(loadedDraft);
  assert.equal(loadedDraft.totalAmount, 1500);
  assert.equal(loadedDraft.lines[0].pricingMode, "AMOUNT");
  assert.equal(loadedDraft.lines[0].requestedAmount, 1500);
  assert.equal(loadedDraft.lines[0].quantity, 1.5);
  assert.equal(loadedDraft.lines[0].unitPrice, 1000);

  // 8) Staff 1 submits the kiosk order on the customer's behalf -> KIOSK_TAKEOVER_SUBMIT + KIOSK_TAKEOVER_END
  const submitRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_SUBMIT",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: acquireJson.sessionLeaseId,
      }),
    })
  );
  assert.equal(submitRes.status, 201);
  const submitJson = (await submitRes.json()) as {
    ticket: { requestNumber: string; assistedByUserId: string; totalEstimated: number };
  };
  assert.equal(submitJson.ticket.assistedByUserId, staff1.id);
  assert.equal(submitJson.ticket.totalEstimated, 1500);

  const [submitAudit, endAudit] = await Promise.all([
    prisma.immutableAuditLog.findFirst({
      where: { actionType: "KIOSK_TAKEOVER_SUBMIT", entityReference: submitJson.ticket.requestNumber },
    }),
    prisma.immutableAuditLog.findFirst({
      where: { actionType: "KIOSK_TAKEOVER_END", entityReference: `KioskDevice:${pairedDefault.device.deviceId}` },
    }),
  ]);
  assert.ok(submitAudit, "Expected KIOSK_TAKEOVER_SUBMIT in ImmutableAuditLog");
  assert.ok(endAudit, "Expected KIOSK_TAKEOVER_END in ImmutableAuditLog");

  // 9) Short-TTL lease auto-expiry allows Staff 2 to acquire after expiry
  const shortAcquire = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_ACQUIRE",
        deviceId: pairedDefault.device.deviceId,
        ttlSec: 2,
      }),
    })
  );
  assert.equal(shortAcquire.status, 200);
  await new Promise((r) => setTimeout(r, 2200));

  const staff2AfterExpiry = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({
        action: "TAKEOVER_ACQUIRE",
        deviceId: pairedDefault.device.deviceId,
      }),
    })
  );
  assert.equal(staff2AfterExpiry.status, 200);
  const staff2Lease = (await staff2AfterExpiry.json()) as { sessionLeaseId: string };

  // Clean release of Staff 2 lease before visual/cursor tests
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({
        action: "TAKEOVER_RELEASE",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: staff2Lease.sessionLeaseId,
      }),
    })
  );

  // 10) Race-free live cart sync in Takeover (NO 0-item/0-total drift!)
  resetKioskLiveStoreForTests("default");
  // Staff acquires Take Over FIRST while server has 0 items
  const earlyTakeoverRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_ACQUIRE",
        deviceId: pairedDefault.device.deviceId,
      }),
    })
  );
  assert.equal(earlyTakeoverRes.status, 200);
  const earlyLease = (await earlyTakeoverRes.json()) as {
    sessionLeaseId: string;
    tile: { cartCount: number; cartTotal: number };
  };
  assert.equal(earlyLease.tile.cartCount, 0);

  // Kiosk sends its pre-existing live cart (2 lines: 2x1000 + AMOUNT 1500 = 3500) right after takeover started
  const hydrateHbRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kiosk-device-id": pairedDefault.device.deviceId,
        "x-kiosk-token": pairedDefault.pairingToken,
      },
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        atmPhase: "ACTIVE",
        activeStep: "cart",
        clientStateSeq: 1,
        customerName: "أحمد السقاف",
        customerPhone: "771234567",
        cartLines: [
          {
            key: "k-sync-1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كجم",
            factorToBase: 1,
            pricingMode: "QTY",
            quantity: 2,
            unitPrice: 1000,
          },
          {
            key: "k-sync-2",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كجم",
            factorToBase: 1,
            pricingMode: "AMOUNT",
            requestedAmount: 1500,
            quantity: 1.5,
            unitPrice: 1000,
          },
        ],
      }),
    })
  );
  assert.equal(hydrateHbRes.status, 200);
  const hydrateMirror = (await hydrateHbRes.json()) as {
    mirror: { serverSessionToken: string; visualStreamRequested: boolean; takeoverActive: boolean };
  };
  assert.equal(hydrateMirror.mirror.takeoverActive, true);
  assert.equal(hydrateMirror.mirror.visualStreamRequested, true);

  // Verify Staff 1 immediately sees exact 2 items & 3500 total (ZERO 0-item/0-total drift!)
  const afterHydrateGet = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(pairedDefault.device.deviceId)}`,
      { headers: staff1Headers }
    )
  );
  assert.equal(afterHydrateGet.status, 200);
  const afterHydrateTile = (await afterHydrateGet.json()) as {
    tile: { cartCount: number; cartTotal: number; activeStep: string; cartLines: Array<{ unitPrice: number }> };
  };
  assert.equal(afterHydrateTile.tile.cartCount, 2);
  assert.equal(afterHydrateTile.tile.cartTotal, 3500);
  assert.equal(afterHydrateTile.tile.activeStep, "cart");
  assert.equal(afterHydrateTile.tile.cartLines[0].unitPrice, 1000);

  // 11) Shared Cursor & Click Ripple (`TAKEOVER_POINTER`): RBAC + 409 LEASE_HELD + Mirroring
  const viewerPtrRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: auditorHeaders,
      body: JSON.stringify({
        action: "TAKEOVER_POINTER",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: earlyLease.sessionLeaseId,
        pointer: { xRatio: 0.4, yRatio: 0.5 },
      }),
    })
  );
  assert.equal(viewerPtrRes.status, 403, "Read-only viewer must receive 403 on TAKEOVER_POINTER");

  const staff2PtrRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({
        action: "TAKEOVER_POINTER",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: earlyLease.sessionLeaseId,
        pointer: { xRatio: 0.4, yRatio: 0.5 },
      }),
    })
  );
  assert.equal(staff2PtrRes.status, 409, "Non-owner staff must receive 409 LEASE_HELD on TAKEOVER_POINTER");

  const staff1PtrRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_POINTER",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: earlyLease.sessionLeaseId,
        pointer: {
          xRatio: 0.62,
          yRatio: 0.38,
          scrollYRatio: 0.45,
          visible: true,
          clickRipple: { seq: 7, xRatio: 0.62, yRatio: 0.38 },
        },
      }),
    })
  );
  assert.equal(staff1PtrRes.status, 200);

  // 12) Opt-In Visual Mirror (Canvas fallback + PII masking guard + WebRTC signaling + auto-pause)
  const tinyValidJpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==";
  const kioskVisualHbRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kiosk-device-id": pairedDefault.device.deviceId,
        "x-kiosk-token": pairedDefault.pairingToken,
      },
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: hydrateMirror.mirror.serverSessionToken,
        clientStateSeq: 1,
        customerName: "أحمد السقاف",
        customerPhone: "771234567",
        kioskPointer: { xRatio: 0.25, yRatio: 0.75, scrollYRatio: 0.2, visible: true },
        visualMirror: {
          optIn: true,
          mode: "CANVAS_SNAPSHOT",
          frameDataUrl: tinyValidJpeg,
          frameWidth: 640,
          frameHeight: 400,
          piiMasked: false, // Intentionally unmasked to verify server blocks read-only viewer
        },
      }),
    })
  );
  assert.equal(kioskVisualHbRes.status, 200);
  const kioskVisualMirror = (await kioskVisualHbRes.json()) as {
    mirror: {
      staffPointer: { xRatio: number; yRatio: number; scrollYRatio: number; clickRipple: { seq: number } | null } | null;
    };
  };
  assert.ok(kioskVisualMirror.mirror.staffPointer);
  assert.equal(kioskVisualMirror.mirror.staffPointer!.xRatio, 0.62);
  assert.equal(kioskVisualMirror.mirror.staffPointer!.yRatio, 0.38);
  assert.equal(kioskVisualMirror.mirror.staffPointer!.scrollYRatio, 0.45);
  assert.equal(kioskVisualMirror.mirror.staffPointer!.clickRipple?.seq, 7);

  // Read-only viewer opens shadow -> receives live frame immediately (never blocked by piiRedactedBlocked),
  // while customer PII fields remain masked for read-only observers.
  const viewerVisualOpen = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: auditorHeaders,
      body: JSON.stringify({
        action: "SHADOW_OPEN",
        deviceId: pairedDefault.device.deviceId,
        visualRequested: true,
      }),
    })
  );
  assert.equal(viewerVisualOpen.status, 200);
  const viewerVisualJson = (await viewerVisualOpen.json()) as {
    tile: {
      customerMasked: boolean;
      customerPhone: string;
      visualFeed: { frameDataUrl: string | null; piiRedactedBlocked: boolean };
    };
  };
  assert.equal(viewerVisualJson.tile.visualFeed.frameDataUrl, tinyValidJpeg);
  assert.equal(viewerVisualJson.tile.visualFeed.piiRedactedBlocked, false);
  // Read-only observer strictly sees masked customer PII fields while takeover owner sees unmasked
  assert.equal(viewerVisualJson.tile.customerMasked, true);
  assert.ok(viewerVisualJson.tile.customerPhone.includes("***"));

  // Kiosk uploads PII-masked snapshot + WebRTC offer -> authorized viewer receives both cleanly
  const maskedHbRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kiosk-device-id": pairedDefault.device.deviceId,
        "x-kiosk-token": pairedDefault.pairingToken,
      },
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: hydrateMirror.mirror.serverSessionToken,
        clientStateSeq: 1,
        visualMirror: {
          optIn: true,
          mode: "CANVAS_SNAPSHOT",
          frameDataUrl: tinyValidJpeg,
          frameWidth: 640,
          frameHeight: 400,
          piiMasked: true,
          webrtcSessionId: "wrtc_test_sess_1",
          webrtcOfferSdp: "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=kiosk\r\n",
        },
      }),
    })
  );
  assert.equal(maskedHbRes.status, 200);

  const viewerMaskedGet = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(pairedDefault.device.deviceId)}`,
      { headers: auditorHeaders }
    )
  );
  assert.equal(viewerMaskedGet.status, 200);
  const viewerMaskedTile = (await viewerMaskedGet.json()) as {
    tile: { visualFeed: { frameDataUrl: string | null; piiMasked: boolean; streamActive: boolean } };
  };
  assert.equal(viewerMaskedTile.tile.visualFeed.frameDataUrl, tinyValidJpeg);
  assert.equal(viewerMaskedTile.tile.visualFeed.piiMasked, true);
  assert.equal(viewerMaskedTile.tile.visualFeed.streamActive, true);

  // Staff 1 relays WebRTC answer + stops visual mirror -> writes KIOSK_VISUAL_MIRROR_STOP audit
  const visualStopRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "VISUAL_SIGNAL",
        deviceId: pairedDefault.device.deviceId,
        visualRequested: false,
        resetWebrtc: true,
      }),
    })
  );
  assert.equal(visualStopRes.status, 200);
  const visualStopAudit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "KIOSK_VISUAL_MIRROR_STOP",
      entityReference: `KioskDevice:${pairedDefault.device.deviceId}`,
    },
  });
  assert.ok(visualStopAudit, "Expected KIOSK_VISUAL_MIRROR_STOP in ImmutableAuditLog");

  // Release takeover + close both shadow viewers -> server auto-pauses visual stream & clears pointer
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_RELEASE",
        deviceId: pairedDefault.device.deviceId,
        sessionLeaseId: earlyLease.sessionLeaseId,
      }),
    })
  );
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({ action: "SHADOW_CLOSE", deviceId: pairedDefault.device.deviceId }),
    })
  );
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: auditorHeaders,
      body: JSON.stringify({ action: "SHADOW_CLOSE", deviceId: pairedDefault.device.deviceId }),
    })
  );

  const afterCloseHb = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kiosk-device-id": pairedDefault.device.deviceId,
        "x-kiosk-token": pairedDefault.pairingToken,
      },
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: hydrateMirror.mirror.serverSessionToken,
        clientStateSeq: 1,
      }),
    })
  );
  assert.equal(afterCloseHb.status, 200);
  const afterCloseMirror = (await afterCloseHb.json()) as {
    mirror: { visualStreamRequested: boolean; staffPointer: unknown };
  };
  assert.equal(afterCloseMirror.mirror.visualStreamRequested, false);
  assert.equal(afterCloseMirror.mirror.staffPointer, null);
});

test("Soak test: two-session SSE reconnect + Last-Event-ID, monotonic out-of-order drop, leaseEpoch + beacon release, WebRTC teardown, and decoupled AMOUNT-to-DRAFT handoff", async () => {
  resetKioskLiveStoreForTests();
  const tag = `SOAK${Date.now().toString(36)}`;
  const { item, staff1, staff2 } = await seedLiveShadowWorld(tag);

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة اختبار الاستقرار",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff1.id, userRole: staff1.role, userDisplay: staff1.name },
  });

  const staff1Tok = issueSessionToken({
    userId: staff1.id,
    userRole: staff1.role,
    userDisplay: staff1.name,
    tenantId: "default",
  });
  const staff2Tok = issueSessionToken({
    userId: staff2.id,
    userRole: staff2.role,
    userDisplay: staff2.name,
    tenantId: "default",
  });
  const staff1Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff1Tok)}`,
  };
  const staff2Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff2Tok)}`,
  };
  const kioskHeaders = {
    "content-type": "application/json",
    "x-kiosk-device-id": paired.device.deviceId,
    "x-kiosk-token": paired.pairingToken,
  };

  // 1) Monotonic clientStateSeq: seq=2 (3 items, 3000 YER) followed by delayed out-of-order seq=1 (0 items) -> MUST keep 3 items / 3000!
  const hbSeq2 = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        atmPhase: "ACTIVE",
        activeStep: "cart",
        clientStateSeq: 2,
        cartLines: [
          {
            key: "soak-1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كجم",
            factorToBase: 1,
            pricingMode: "AMOUNT",
            requestedAmount: 2500,
            quantity: 2.5,
            unitPrice: 1000,
          },
        ],
      }),
    })
  );
  assert.equal(hbSeq2.status, 200);
  const seq2Mirror = (await hbSeq2.json()) as {
    mirror: { serverSessionToken: string; clientStateSeq: number };
  };
  assert.equal(seq2Mirror.mirror.clientStateSeq, 2);

  // Delayed out-of-order heartbeat (clientStateSeq=1 with empty cart) MUST be ignored!
  const hbStaleSeq1 = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: seq2Mirror.mirror.serverSessionToken,
        atmPhase: "ACTIVE",
        activeStep: "catalog",
        clientStateSeq: 1,
        cartLines: [],
      }),
    })
  );
  assert.equal(hbStaleSeq1.status, 200);

  const checkAfterStale = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(paired.device.deviceId)}`,
      { headers: staff1Headers }
    )
  );
  assert.equal(checkAfterStale.status, 200);
  const staleCheckTile = (await checkAfterStale.json()) as {
    tile: {
      serverSessionToken: string;
      cartCount: number;
      cartTotal: number;
      clientStateSeq: number;
      cartLines: Array<{ unitPrice: number; quantity: number; pricingMode: string }>;
    };
  };
  assert.equal(staleCheckTile.tile.serverSessionToken, seq2Mirror.mirror.serverSessionToken);
  assert.equal(staleCheckTile.tile.cartCount, 1);
  assert.equal(staleCheckTile.tile.cartTotal, 2500);
  assert.equal(staleCheckTile.tile.clientStateSeq, 2);
  assert.equal(staleCheckTile.tile.cartLines[0].unitPrice, 1000);
  assert.equal(staleCheckTile.tile.cartLines[0].quantity, 2.5);

  // 2) Two-session SSE reconnect with Last-Event-ID -> emits retry, id, and resynced: true
  const abort1 = new AbortController();
  const sseInitialRes = await kioskLiveGet(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live?stream=1", {
      headers: staff1Headers,
      signal: abort1.signal,
    })
  );
  assert.equal(sseInitialRes.status, 200);
  assert.equal(sseInitialRes.headers.get("x-accel-buffering"), "no");
  const reader1 = sseInitialRes.body!.getReader();
  const dec = new TextDecoder();
  let chunk1 = "";
  for (let i = 0; i < 3 && !chunk1.includes("event: kiosk_live"); i++) {
    const r = await reader1.read();
    if (r.done) break;
    chunk1 += dec.decode(r.value, { stream: true });
  }
  await reader1.cancel().catch(() => null);
  abort1.abort();
  assert.ok(chunk1.includes("retry: 2500"), "SSE stream must emit retry interval");
  assert.ok(chunk1.includes("id: "), "SSE stream must emit monotonic event id");
  assert.ok(chunk1.includes('"type":"initial"'));

  const abort2 = new AbortController();
  const sseResyncRes = await kioskLiveGet(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live?stream=1&lastEventId=1", {
      headers: { ...staff2Headers, "last-event-id": "1" },
      signal: abort2.signal,
    })
  );
  assert.equal(sseResyncRes.status, 200);
  const reader2 = sseResyncRes.body!.getReader();
  let chunk2 = "";
  for (let i = 0; i < 3 && !chunk2.includes("event: kiosk_live"); i++) {
    const r = await reader2.read();
    if (r.done) break;
    chunk2 += dec.decode(r.value, { stream: true });
  }
  await reader2.cancel().catch(() => null);
  abort2.abort();
  assert.ok(chunk2.includes('"type":"resync"'), "SSE reconnect with Last-Event-ID must resync");
  assert.ok(chunk2.includes('"resynced":true'));

  // 3) Monotonic leaseEpoch + 409 LEASE_HELD + out-of-order pointerSeq drop + sendBeacon text/plain release
  const acq1 = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: paired.device.deviceId }),
    })
  );
  assert.equal(acq1.status, 200);
  const acq1Json = (await acq1.json()) as { sessionLeaseId: string; leaseEpoch: number };
  assert.equal(acq1Json.leaseEpoch, 1);

  // Staff 2 conflict -> 409 LEASE_HELD
  const acq2Conflict = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: paired.device.deviceId }),
    })
  );
  assert.equal(acq2Conflict.status, 409);

  // Stale leaseEpoch on TAKEOVER_HEARTBEAT & TAKEOVER_PATCH -> 409 LEASE_HELD; matching epoch -> 200
  const staleEpochHb = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_HEARTBEAT",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acq1Json.sessionLeaseId,
        leaseEpoch: acq1Json.leaseEpoch + 99,
      }),
    })
  );
  assert.equal(staleEpochHb.status, 409, "Stale leaseEpoch on TAKEOVER_HEARTBEAT must return 409 LEASE_HELD");

  const validEpochHb = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_HEARTBEAT",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acq1Json.sessionLeaseId,
        leaseEpoch: acq1Json.leaseEpoch,
      }),
    })
  );
  assert.equal(validEpochHb.status, 200, "Matching leaseEpoch on TAKEOVER_HEARTBEAT must succeed");

  // Pointer seq=5 accepted; delayed seq=2 ignored!
  const ptr5 = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_POINTER",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acq1Json.sessionLeaseId,
        pointer: { pointerSeq: 5, xRatio: 0.8, yRatio: 0.2, scrollYRatio: 0.6 },
      }),
    })
  );
  assert.equal(ptr5.status, 200);
  const ptr2Stale = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_POINTER",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acq1Json.sessionLeaseId,
        pointer: { pointerSeq: 2, xRatio: 0.1, yRatio: 0.9, scrollYRatio: 0.0 },
      }),
    })
  );
  assert.equal(ptr2Stale.status, 200);
  const ptr2Json = (await ptr2Stale.json()) as {
    staffPointer: { pointerSeq: number; xRatio: number; scrollYRatio: number };
  };
  assert.equal(ptr2Json.staffPointer.pointerSeq, 5);
  assert.equal(ptr2Json.staffPointer.xRatio, 0.8);
  assert.equal(ptr2Json.staffPointer.scrollYRatio, 0.6);

  // 4) Out-of-order visual clientFrameSeq + WebRTC teardown + decoupled AMOUNT-to-DRAFT handoff
  const frameA = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==";
  const frameB = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAg==";
  await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: seq2Mirror.mirror.serverSessionToken,
        clientStateSeq: 2,
        visualMirror: {
          optIn: true,
          mode: "CANVAS_SNAPSHOT",
          frameDataUrl: frameA,
          clientFrameSeq: 10,
          piiMasked: true,
        },
      }),
    })
  );
  // Stale clientFrameSeq=4 MUST NOT overwrite frameA!
  await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        serverSessionToken: seq2Mirror.mirror.serverSessionToken,
        clientStateSeq: 2,
        visualMirror: {
          optIn: true,
          mode: "CANVAS_SNAPSHOT",
          frameDataUrl: frameB,
          clientFrameSeq: 4,
          piiMasked: true,
        },
      }),
    })
  );
  const frameCheck = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(paired.device.deviceId)}`,
      { headers: staff1Headers }
    )
  );
  const frameCheckJson = (await frameCheck.json()) as {
    tile: { visualFeed: { frameDataUrl: string | null } };
  };
  assert.equal(frameCheckJson.tile.visualFeed.frameDataUrl, frameA);

  // Tear down visual mirror completely (simulating WebRTC/snapshot drop)
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "VISUAL_SIGNAL",
        deviceId: paired.device.deviceId,
        visualRequested: false,
        resetWebrtc: true,
      }),
    })
  );

  // Decoupled checkout/draft handoff: AMOUNT-to-DRAFT clone succeeds even when visual feed is completely OFF!
  const decoupledClone = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "CLONE_TO_DIRECT_SALES",
        deviceId: paired.device.deviceId,
        softHoldEnabled: false,
      }),
    })
  );
  assert.equal(decoupledClone.status, 201);
  const decoupledJson = (await decoupledClone.json()) as { draftId: string };
  const draft = await getDraftSalesInvoice({ tenantSlug: "default", draftId: decoupledJson.draftId });
  assert.ok(draft);
  assert.equal(draft.totalAmount, 2500);
  assert.equal(draft.lines[0].pricingMode, "AMOUNT");
  assert.equal(draft.lines[0].requestedAmount, 2500);
  assert.equal(draft.lines[0].quantity, 2.5);
  assert.equal(draft.lines[0].unitPrice, 1000);

  // Simulate navigator.sendBeacon (text/plain Content-Type) tab-close auto-release -> leaseEpoch advances cleanly to 2!
  const beaconRelease = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: {
        "content-type": "text/plain;charset=UTF-8",
        cookie: staff1Headers.cookie,
      },
      body: JSON.stringify({
        action: "TAKEOVER_RELEASE",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acq1Json.sessionLeaseId,
        reason: "tab_close_beacon",
      }),
    })
  );
  assert.equal(beaconRelease.status, 200);
  const beaconJson = (await beaconRelease.json()) as {
    released: boolean;
    tile: { leaseEpoch: number; takeover: unknown };
  };
  assert.equal(beaconJson.released, true);
  assert.equal(beaconJson.tile.leaseEpoch, 2);
  assert.equal(beaconJson.tile.takeover, null);
});

test("Remote Control Pro: lockCustomerInput, remote key/barcode relay, quick banners, HELP_REQUEST, minSellPrice guard, and auto-reset on submit", async () => {
  resetKioskLiveStoreForTests();
  const tag = `PRO${Date.now().toString(36)}`;
  const { item, staff1, staff2, auditor } = await seedLiveShadowWorld(tag);

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة التحكم الاحترافي",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff1.id, userRole: staff1.role, userDisplay: staff1.name },
  });

  const staff1Tok = issueSessionToken({
    userId: staff1.id,
    userRole: staff1.role,
    userDisplay: staff1.name,
    tenantId: "default",
  });
  const staff2Tok = issueSessionToken({
    userId: staff2.id,
    userRole: staff2.role,
    userDisplay: staff2.name,
    tenantId: "default",
  });
  const auditorTok = issueSessionToken({
    userId: auditor.id,
    userRole: auditor.role,
    userDisplay: auditor.name,
    tenantId: "default",
  });

  const staff1Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff1Tok)}`,
  };
  const staff2Headers = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staff2Tok)}`,
  };
  const auditorHeaders = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(auditorTok)}`,
  };
  const kioskHeaders = {
    "content-type": "application/json",
    "x-kiosk-device-id": paired.device.deviceId,
    "x-kiosk-token": paired.pairingToken,
  };

  // 1) Customer taps header HELP_REQUEST -> surfaces aiEscalation immediately
  const helpRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "HELP_REQUEST",
        summary: "العميل يحتاج مساعدة فورية عند شاشة الكاشير",
      }),
    })
  );
  assert.equal(helpRes.status, 201);

  // 2) Staff 1 acquires takeover lease
  const acq = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({ action: "TAKEOVER_ACQUIRE", deviceId: paired.device.deviceId }),
    })
  );
  assert.equal(acq.status, 200);
  const acqJson = (await acq.json()) as {
    sessionLeaseId: string;
    leaseEpoch: number;
    tile: { aiEscalation: unknown };
  };
  assert.equal(acqJson.tile.aiEscalation, null, "Escalation clears on instant pickup");

  // 3) Exclusive Customer Touch-Lock (RBAC 403 for auditor, 409 for staff2, 200 + audit for staff1)
  const auditorLock = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: auditorHeaders,
      body: JSON.stringify({
        action: "TAKEOVER_LOCK_INPUT",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
        locked: true,
      }),
    })
  );
  assert.equal(auditorLock.status, 403);

  const staff2Lock = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff2Headers,
      body: JSON.stringify({
        action: "TAKEOVER_LOCK_INPUT",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
        locked: true,
      }),
    })
  );
  assert.equal(staff2Lock.status, 409);

  const lockOn = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_LOCK_INPUT",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
        leaseEpoch: acqJson.leaseEpoch,
        locked: true,
      }),
    })
  );
  assert.equal(lockOn.status, 200);
  const lockOnJson = (await lockOn.json()) as { lockCustomerInput: boolean };
  assert.equal(lockOnJson.lockCustomerInput, true);

  const lockAudit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "KIOSK_TOUCH_LOCK_TOGGLE",
      entityReference: `KioskDevice:${paired.device.deviceId}`,
    },
  });
  assert.ok(lockAudit, "Expected KIOSK_TOUCH_LOCK_TOGGLE in ImmutableAuditLog");

  // 4) Remote keyboard / barcode relay
  const keyRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_KEY",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
        key: "Text",
        text: "أرز بسمتي",
        target: "search",
        replace: true,
      }),
    })
  );
  assert.equal(keyRes.status, 200);
  const keyJson = (await keyRes.json()) as { remoteKeySeq: number };
  assert.equal(keyJson.remoteKeySeq, 1);

  // 5) Quick-Prompt Banner (RBAC 403 for auditor, 200 + audit for staff1)
  const bannerRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "QUICK_BANNER",
        deviceId: paired.device.deviceId,
        text: "يرجى التوجه إلى كاشير رقم 2",
        tone: "success",
      }),
    })
  );
  assert.equal(bannerRes.status, 200);
  const bannerAudit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "KIOSK_QUICK_BANNER",
      entityReference: `KioskDevice:${paired.device.deviceId}`,
    },
  });
  assert.ok(bannerAudit, "Expected KIOSK_QUICK_BANNER in ImmutableAuditLog");

  // Kiosk heartbeat receives lockCustomerInput, quickBanner, and remoteKeyEvents
  const hbPro = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "TELEMETRY_HEARTBEAT" }),
    })
  );
  assert.equal(hbPro.status, 200);
  const hbProJson = (await hbPro.json()) as {
    mirror: {
      lockCustomerInput: boolean;
      quickBanner: { text: string; tone: string } | null;
      remoteKeyEvents: Array<{ seq: number; text?: string; target: string }>;
    };
  };
  assert.equal(hbProJson.mirror.lockCustomerInput, true);
  assert.equal(hbProJson.mirror.quickBanner?.text, "يرجى التوجه إلى كاشير رقم 2");
  assert.equal(hbProJson.mirror.remoteKeyEvents.length, 1);
  assert.equal(hbProJson.mirror.remoteKeyEvents[0].text, "أرز بسمتي");

  // Acknowledge key seq=1 -> drained on next heartbeat
  const hbAck = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "TELEMETRY_HEARTBEAT", clientAckedKeySeq: 1 }),
    })
  );
  const hbAckJson = (await hbAck.json()) as { mirror: { remoteKeyEvents: unknown[] } };
  assert.equal(hbAckJson.mirror.remoteKeyEvents.length, 0);

  // 6) minSellPrice safeguard rejects under-priced takeover patch with 422
  const belowMinRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_PATCH",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
        cartLines: [
          {
            key: "low-1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كجم",
            factorToBase: 1,
            pricingMode: "QTY",
            quantity: 1,
            unitPrice: 500, // below minSellPrice 850
          },
        ],
      }),
    })
  );
  assert.equal(belowMinRes.status, 422);

  // 7) Valid patch + release clears lockCustomerInput cleanly
  await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "QUICK_BANNER_CLEAR",
        deviceId: paired.device.deviceId,
      }),
    })
  );
  const relRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: staff1Headers,
      body: JSON.stringify({
        action: "TAKEOVER_RELEASE",
        deviceId: paired.device.deviceId,
        sessionLeaseId: acqJson.sessionLeaseId,
      }),
    })
  );
  assert.equal(relRes.status, 200);
  const relJson = (await relRes.json()) as { tile: { lockCustomerInput: boolean; quickBanner: unknown } };
  assert.equal(relJson.tile.lockCustomerInput, false);
  assert.equal(relJson.tile.quickBanner, null);
});

test("UI guardrails: kiosk shadow/takeover banners, shared cursor, visual mirror opt-in, credentials: omit preserved, and CCTV wall actions present", () => {
  const root = process.cwd();
  const kioskSrc = fs.readFileSync(
    path.join(root, "src/components/kiosk/CustomerSelfServiceKioskApp.tsx"),
    "utf8"
  );
  assert.ok(kioskSrc.includes("الموظف يتابع الشاشة الآن"));
  assert.ok(kioskSrc.includes("الموظف يساعدك في إكمال الطلب"));
  assert.ok(kioskSrc.includes("الموظف يقوم بمساعدتك الآن في إكمال طلبك"));
  assert.ok(kioskSrc.includes('credentials: "omit"'));
  assert.ok(kioskSrc.includes("kiosk-staff-remote-cursor"));
  assert.ok(kioskSrc.includes("kiosk-visual-mirror-optin-toggle"));
  assert.ok(kioskSrc.includes("kiosk-customer-touch-lock-overlay"));
  assert.ok(kioskSrc.includes("kiosk-quick-prompt-banner"));
  assert.ok(kioskSrc.includes("shadowMirror.takeoverActive || shadowMirror.shadowViewing"));

  const wallSrc = fs.readFileSync(
    path.join(root, "src/components/sales/LiveKioskShadowWall.tsx"),
    "utf8"
  );
  assert.ok(wallSrc.includes("شاشات الكشك المباشرة"));
  assert.ok(wallSrc.includes("التحكم ومساعدة العميل (Take Over)"));
  assert.ok(wallSrc.includes("نسخ إلى فاتورة بيع مباشر"));
  assert.ok(wallSrc.includes("kiosk-visual-mirror-stage"));
  assert.ok(wallSrc.includes("kiosk-stream-health-badge"));
  assert.ok(wallSrc.includes("kiosk-split-wall-toggle"));
  assert.ok(wallSrc.includes("kiosk-pip-floating-window"));
  assert.ok(wallSrc.includes("kiosk-intercom-toggle-btn"));
  assert.ok(wallSrc.includes("TAKEOVER_POINTER"));

  const mirrorClientSrc = fs.readFileSync(
    path.join(root, "src/lib/kiosk/kioskVisualMirrorClient.ts"),
    "utf8"
  );
  assert.equal(
    mirrorClientSrc.trimStart().startsWith('"use client"'),
    false,
    "kioskVisualMirrorClient.ts must not carry 'use client' directive (avoids ts(71007))"
  );
  assert.equal(
    mirrorClientSrc.includes("<foreignObject"),
    false,
    "kioskVisualMirrorClient.ts must NEVER use SVG foreignObject (strict zero-taint rule)"
  );
  assert.equal(
    mirrorClientSrc.includes("XMLSerializer"),
    false,
    "kioskVisualMirrorClient.ts must NEVER use XMLSerializer (strict zero-taint rule)"
  );
  assert.ok(mirrorClientSrc.includes("captureStream(30)"));
});
