import "./_guardProdDb";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { issueSessionToken } from "@/lib/authSession";
import { hashPassword } from "@/lib/serverBootstrap";
import { recordStockLayerInTx } from "@/lib/inventoryGlBridge";
import { GET as gateQueueGet, POST as gateQueuePost } from "@/app/api/sales/gate-queue/route";
import { GET as kioskLiveGet, POST as kioskLivePost } from "@/app/api/sales/kiosk-live/route";
import { GET as kioskApiGet, POST as kioskApiPost } from "@/app/api/portal/kiosk/route";
import { pairKioskDevice } from "@/lib/kiosk/kioskDeviceService";
import { resetKioskLiveStoreForTests } from "@/lib/kiosk/kioskLiveSessionEngine";
import { getDraftSalesInvoice } from "@/lib/sales/directSalesDraftEngine";

async function seedDeviceControlWorld(tag: string) {
  return prisma.$transaction(async (tx) => {
    const uom =
      (await tx.unitOfMeasure.findFirst({ where: { code: "KG" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "KG", nameAr: "كيلوجرام", nameEn: "Kilogram", isBaseDefault: true },
      }));

    const whMain =
      (await tx.warehouse.findFirst({ where: { isDefault: true } })) ||
      (await tx.warehouse.create({
        data: {
          code: `WH-M-${tag}`,
          nameAr: "المستودع الرئيسي",
          nameEn: "Main Warehouse",
          isDefault: true,
          isActive: true,
        },
      }));

    const whFloor2 = await tx.warehouse.create({
      data: {
        code: `WH-F2-${tag}`,
        nameAr: `مستودع الصالة الثانية ${tag}`,
        nameEn: "Floor 2 Warehouse",
        isDefault: false,
        isActive: true,
      },
    });

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `DEV-${tag}`,
        barcode: `7701${Date.now().toString().slice(-8)}`,
        nameAr: `سكر ناعم ${tag}`,
        nameEn: `Fine Sugar ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        baseUnitId: uom.id,
        defaultWarehouseId: whMain.id,
        purchasePrice: 540.5,
        wholesalePrice: 800,
        retailPrice: 800,
        minSellPrice: 700,
        allowPartial: true,
        stepQty: 0.25,
        minOrderQty: 0.25,
        isActive: true,
      },
    });

    for (const [whId, qty, suffix] of [
      [whMain.id, 20, "M"],
      [whFloor2.id, 50, "F2"],
    ] as const) {
      await recordStockLayerInTx(tx, {
        itemId: item.id,
        warehouseId: whId,
        enteredQty: qty,
        enteredUnitId: uom.id,
        factorToBase: 1,
        qtyBase: qty,
        unitCostBase: 540.5,
        movementType: "OPENING",
        referenceType: "OPENING",
        referenceId: `OPEN-CTRL-${suffix}-${tag}`,
        postGl: false,
      });
    }

    const pwHash = hashPassword("CtrlTest#2026");
    const salesUser = await tx.user.create({
      data: {
        username: `ctrl_sales_${tag}`,
        email: `ctrl_sales_${tag}@example.test`,
        name: "مسؤول مبيعات",
        fullName: "مسؤول مبيعات",
        displayName: "مسؤول مبيعات",
        role: "FIELD_ACCOUNTANT",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });

    const auditorUser = await tx.user.create({
      data: {
        username: `ctrl_aud_${tag}`,
        email: `ctrl_aud_${tag}@example.test`,
        name: "مراقب قراءة فقط",
        fullName: "مراقب قراءة فقط",
        displayName: "مراقب قراءة فقط",
        role: "EXTERNAL_AUDITOR",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });

    return { whMain, whFloor2, item, salesUser, auditorUser };
  });
}

function assertNoInternalLeak(payload: unknown, secretCost = "540.5") {
  const s = JSON.stringify(payload);
  for (const forbidden of ["purchasePrice", "avgUnitCostBase", "minSellPrice", "tokenHash", "exitPinHash"]) {
    assert.equal(s.includes(forbidden), false, `Forbidden field leaked: ${forbidden}`);
  }
  assert.equal(s.includes(secretCost), false, `Internal cost leaked: ${secretCost}`);
}

test("Full Tenant Devices Control Panel: RBAC (401/403), tenant isolation, reload, maintenance lock/unlock, policy enforcement, warehouse binding, health telemetry, and ImmutableAuditLog", async () => {
  resetKioskLiveStoreForTests();
  const tag = `CTRL${Date.now().toString(36)}`;
  const { whFloor2, item, salesUser, auditorUser } = await seedDeviceControlWorld(tag);

  const pairedDefault = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة الصالة #1",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: salesUser.id, userRole: salesUser.role, userDisplay: salesUser.name },
  });

  const pairedOtherTenant = await pairKioskDevice({
    tenantSlug: "isolated_other_tenant",
    label: "شاشة منشأة أخرى",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: salesUser.id, userRole: salesUser.role, userDisplay: salesUser.name },
  });

  const salesTok = issueSessionToken({
    userId: salesUser.id,
    userRole: salesUser.role,
    userDisplay: salesUser.name,
    tenantId: "default",
  });
  const auditorTok = issueSessionToken({
    userId: auditorUser.id,
    userRole: auditorUser.role,
    userDisplay: auditorUser.name,
    tenantId: "default",
  });

  const salesHeaders = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(salesTok)}`,
  };
  const auditorHeaders = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(auditorTok)}`,
  };
  const kioskHeaders = {
    "content-type": "application/json",
    "x-kiosk-device-id": pairedDefault.device.deviceId,
    "x-kiosk-token": pairedDefault.pairingToken,
  };

  // 1) Unauthenticated -> 401
  const unauthGet = await gateQueueGet(new NextRequest("http://localhost:3010/api/sales/gate-queue"));
  assert.equal(unauthGet.status, 401);
  const unauthPost = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "KIOSK_DEVICE_RELOAD", deviceId: pairedDefault.device.deviceId }),
    })
  );
  assert.equal(unauthPost.status, 401);

  // 2) Read-only auditor can GET health/list, but gets 403 on all screen control mutations
  const audGet = await gateQueueGet(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", { headers: auditorHeaders })
  );
  assert.equal(audGet.status, 200);

  for (const act of [
    "KIOSK_DEVICE_RELOAD",
    "KIOSK_DEVICE_LOCK",
    "KIOSK_DEVICE_UNLOCK",
    "KIOSK_DEVICE_POLICY_UPDATE",
    "KIOSK_DEVICE_WAREHOUSE_CHANGE",
  ]) {
    const forbiddenRes = await gateQueuePost(
      new NextRequest("http://localhost:3010/api/sales/gate-queue", {
        method: "POST",
        headers: auditorHeaders,
        body: JSON.stringify({ action: act, deviceId: pairedDefault.device.deviceId }),
      })
    );
    assert.equal(forbiddenRes.status, 403, `Read-only role must receive 403 for ${act}`);
  }

  // 3) Cross-tenant device mutation -> 403 FORBIDDEN_CROSS_TENANT
  const crossRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_LOCK",
        deviceId: pairedOtherTenant.device.deviceId,
      }),
    })
  );
  assert.equal(crossRes.status, 403);

  // 4) Bind kiosk screen to Floor 2 Warehouse -> KIOSK_DEVICE_WAREHOUSE_CHANGE audit + status/tile/clone reflection
  const whBindRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_WAREHOUSE_CHANGE",
        deviceId: pairedDefault.device.deviceId,
        warehouseId: whFloor2.id,
        branchName: "صالة الجملة 2",
      }),
    })
  );
  assert.equal(whBindRes.status, 200);
  const whBindJson = (await whBindRes.json()) as {
    device: { warehouseId: string; warehouseName: string; branchName: string };
  };
  assert.equal(whBindJson.device.warehouseId, whFloor2.id);
  assert.equal(whBindJson.device.warehouseName, whFloor2.nameAr);
  assert.equal(whBindJson.device.branchName, "صالة الجملة 2");

  // Kiosk GET ?action=status reflects bound warehouse with zero cost/token leakage
  const kioskStatusRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
      headers: kioskHeaders,
    })
  );
  assert.equal(kioskStatusRes.status, 200);
  const kioskStatusJson = (await kioskStatusRes.json()) as {
    warehouseId: string;
    warehouseName: string;
  };
  assert.equal(kioskStatusJson.warehouseId, whFloor2.id);
  assert.equal(kioskStatusJson.warehouseName, whFloor2.nameAr);
  assertNoInternalLeak(kioskStatusJson);

  // 5) Remote Reload command -> KIOSK_DEVICE_RELOAD audit + delivered on heartbeat
  const reloadRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_RELOAD",
        deviceId: pairedDefault.device.deviceId,
        reloadType: "CATALOG",
      }),
    })
  );
  assert.equal(reloadRes.status, 200);

  // Kiosk sends non-PII health telemetry + cart item and receives remoteCommand
  const hbRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "TELEMETRY_HEARTBEAT",
        atmPhase: "ACTIVE",
        activeStep: "cart",
        clientStateSeq: 1,
        cartLines: [
          {
            key: "ctrl-l1",
            itemId: item.id,
            sku: item.sku,
            description: item.nameAr,
            unitCode: "KG",
            unitLabel: "كجم",
            factorToBase: 1,
            pricingMode: "AMOUNT",
            requestedAmount: 1200,
            quantity: 1.5,
            unitPrice: 800,
          },
        ],
        deviceHealth: {
          connectionType: "ethernet",
          effectiveType: "4g",
          batteryPct: 86,
          batteryCharging: true,
          viewportWidth: 1920,
          viewportHeight: 1080,
          browserLabel: "Chrome",
        },
      }),
    })
  );
  assert.equal(hbRes.status, 200);
  const hbJson = (await hbRes.json()) as {
    mirror: {
      warehouseId: string;
      warehouseName: string;
      remoteCommand: { reloadSeq: number; reloadType: string };
    };
  };
  assert.equal(hbJson.mirror.warehouseId, whFloor2.id);
  assert.equal(hbJson.mirror.warehouseName, whFloor2.nameAr);
  assert.equal(hbJson.mirror.remoteCommand.reloadSeq, 1);
  assert.equal(hbJson.mirror.remoteCommand.reloadType, "CATALOG");
  assertNoInternalLeak(hbJson);

  // Verify health telemetry + warehouse show on GET /api/sales/gate-queue and clone uses whFloor2
  const queueAfterHb = await gateQueueGet(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", { headers: salesHeaders })
  );
  assert.equal(queueAfterHb.status, 200);
  const queueJson = (await queueAfterHb.json()) as {
    kioskDevices: Array<{
      deviceId: string;
      warehouseId: string | null;
      warehouseName: string | null;
      health?: {
        connectionType: string;
        batteryPct: number | null;
        batteryCharging: boolean | null;
        viewportWidth: number | null;
        browserLabel: string | null;
      } | null;
    }>;
  };
  assertNoInternalLeak(queueJson);
  const devView = queueJson.kioskDevices.find((d) => d.deviceId === pairedDefault.device.deviceId);
  assert.ok(devView);
  assert.equal(devView.warehouseId, whFloor2.id);
  assert.equal(devView.health?.connectionType, "ethernet");
  assert.equal(devView.health?.batteryPct, 86);
  assert.equal(devView.health?.batteryCharging, true);
  assert.equal(devView.health?.viewportWidth, 1920);
  assert.equal(devView.health?.browserLabel, "Chrome");

  // Clone to direct sales draft automatically inherits screen's bound warehouse (whFloor2)
  const cloneRes = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "CLONE_TO_DIRECT_SALES",
        deviceId: pairedDefault.device.deviceId,
      }),
    })
  );
  assert.equal(cloneRes.status, 201);
  const cloneJson = (await cloneRes.json()) as { draftId: string };
  const draft = await getDraftSalesInvoice({ tenantSlug: "default", draftId: cloneJson.draftId });
  assert.ok(draft);
  assert.equal(draft.warehouseId, whFloor2.id);
  assert.equal(draft.totalAmount, 1200);

  // 6) Remote Maintenance Lock / Unlock -> pauses customer submission (423) while keeping heartbeat alive
  const lockRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_LOCK",
        deviceId: pairedDefault.device.deviceId,
        reason: "جرد سريع للرفوف",
      }),
    })
  );
  assert.equal(lockRes.status, 200);
  const lockJson = (await lockRes.json()) as {
    device: { maintenanceMode: boolean; activityState: string };
  };
  assert.equal(lockJson.device.maintenanceMode, true);
  assert.equal(lockJson.device.activityState, "MAINTENANCE");

  // Heartbeat still succeeds during maintenance and delivers maintenanceMode: true
  const maintHb = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "TELEMETRY_HEARTBEAT" }),
    })
  );
  assert.equal(maintHb.status, 200);
  const maintHbJson = (await maintHb.json()) as {
    mirror: { maintenanceMode: boolean; maintenanceReason: string | null };
  };
  assert.equal(maintHbJson.mirror.maintenanceMode, true);
  assert.equal(maintHbJson.mirror.maintenanceReason, "جرد سريع للرفوف");

  // New customer order submission blocked with 423 DEVICE_IN_MAINTENANCE
  const blockedOrder = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        items: [{ itemId: item.id, description: item.nameAr, quantity: 1, unitPrice: 800 }],
      }),
    })
  );
  assert.equal(blockedOrder.status, 423);

  const unlockRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_UNLOCK",
        deviceId: pairedDefault.device.deviceId,
      }),
    })
  );
  assert.equal(unlockRes.status, 200);
  const unlockJson = (await unlockRes.json()) as { device: { maintenanceMode: boolean } };
  assert.equal(unlockJson.device.maintenanceMode, false);

  // 7) Policy enforcement: disabling Visual Mirror & Takeover -> 403 on takeover & visual signal
  const policyRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_POLICY_UPDATE",
        deviceId: pairedDefault.device.deviceId,
        allowVisualMirror: false,
        allowStaffTakeover: false,
      }),
    })
  );
  assert.equal(policyRes.status, 200);

  const blockedTakeover = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "TAKEOVER_ACQUIRE",
        deviceId: pairedDefault.device.deviceId,
      }),
    })
  );
  assert.equal(blockedTakeover.status, 403);

  const blockedVisual = await kioskLivePost(
    new NextRequest("http://localhost:3010/api/sales/kiosk-live", {
      method: "POST",
      headers: salesHeaders,
      body: JSON.stringify({
        action: "VISUAL_SIGNAL",
        deviceId: pairedDefault.device.deviceId,
        visualRequested: true,
      }),
    })
  );
  assert.equal(blockedVisual.status, 403);

  // Check live tile reflects policy flags cleanly
  const liveTileRes = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(pairedDefault.device.deviceId)}`,
      { headers: salesHeaders }
    )
  );
  assert.equal(liveTileRes.status, 200);
  const liveTileJson = (await liveTileRes.json()) as {
    tile: { allowVisualMirror: boolean; allowStaffTakeover: boolean; warehouse: string };
  };
  assert.equal(liveTileJson.tile.allowVisualMirror, false);
  assert.equal(liveTileJson.tile.allowStaffTakeover, false);
  assert.equal(liveTileJson.tile.warehouse, whFloor2.nameAr);

  // 8) Verify ALL 5 required ImmutableAuditLog action types were recorded!
  for (const actionType of [
    "KIOSK_DEVICE_RELOAD",
    "KIOSK_DEVICE_LOCK",
    "KIOSK_DEVICE_UNLOCK",
    "KIOSK_DEVICE_POLICY_UPDATE",
    "KIOSK_DEVICE_WAREHOUSE_CHANGE",
  ]) {
    const row = await prisma.immutableAuditLog.findFirst({
      where: {
        actionType,
        entityReference: `TenantDevice:${pairedDefault.device.deviceId}`,
      },
    });
    assert.ok(row, `Expected ${actionType} entry in ImmutableAuditLog`);
  }
});

test("UI guardrails: maintenance overlay, hardware quick-setup helper, and credentials: omit preserved", () => {
  const root = process.cwd();
  const kioskSrc = fs.readFileSync(
    path.join(root, "src/components/kiosk/CustomerSelfServiceKioskApp.tsx"),
    "utf8"
  );
  assert.ok(kioskSrc.includes("الشاشة قيد الصيانة مؤقتاً — نرجو مراجعة الكاشير"));
  assert.ok(kioskSrc.includes('credentials: "omit"'));
  assert.ok(kioskSrc.includes("deviceHealth"));

  const panelSrc = fs.readFileSync(
    path.join(root, "src/components/sales/WalkInGateQueuePanel.tsx"),
    "utf8"
  );
  assert.ok(panelSrc.includes("إعداد الشاشة السريع"));
  assert.ok(panelSrc.includes("نسخ رابط وضع الكشك"));
  assert.ok(panelSrc.includes("--disable-pinch --overscroll-history-navigation=0"));
  assert.ok(panelSrc.includes("Fully Kiosk Browser"));
  assert.ok(panelSrc.includes("CAT6 Ethernet"));
});
