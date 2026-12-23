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
import { pairKioskDevice } from "@/lib/kiosk/kioskDeviceService";
import { resetKioskLiveStoreForTests } from "@/lib/kiosk/kioskLiveSessionEngine";
import {
  parseKioskCustomerQuery,
  resetKioskAiRateLimitForTests,
} from "@/lib/kiosk/kioskCustomerAiEngine";
import {
  buildPlatformCapabilitiesPromptBlock,
  PLATFORM_CAPABILITIES_MANIFEST,
} from "@/lib/ai/platformCapabilities";
import { POST as gateQueuePost } from "@/app/api/sales/gate-queue/route";
import { GET as kioskLiveGet } from "@/app/api/sales/kiosk-live/route";
import { POST as kioskApiPost } from "@/app/api/portal/kiosk/route";

async function seedKioskAiWorld(tag: string) {
  return prisma.$transaction(async (tx) => {
    const uom =
      (await tx.unitOfMeasure.findFirst({ where: { code: "KG" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "KG", nameAr: "كيلوجرام", nameEn: "Kilogram", isBaseDefault: true },
      }));

    const wh =
      (await tx.warehouse.findFirst({ where: { isDefault: true } })) ||
      (await tx.warehouse.create({
        data: {
          code: `WH-AI-${tag}`,
          nameAr: "المستودع الرئيسي",
          nameEn: "Main Warehouse",
          isDefault: true,
          isActive: true,
        },
      }));

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `AISUG-${tag}`,
        barcode: `7709${Date.now().toString().slice(-8)}`,
        nameAr: `سكر ابيض فاخر ${tag}`,
        nameEn: `Premium Sugar ${tag}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        baseUnitId: uom.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 615.75,
        wholesalePrice: 1000,
        retailPrice: 1000,
        minSellPrice: 850,
        allowPartial: true,
        stepQty: 0.25,
        minOrderQty: 0.25,
        isActive: true,
      },
    });

    await recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 40,
      enteredUnitId: uom.id,
      factorToBase: 1,
      qtyBase: 40,
      unitCostBase: 615.75,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-AI-${tag}`,
      postGl: false,
    });

    const pwHash = hashPassword("AiTest#2026");
    const staff = await tx.user.create({
      data: {
        username: `ai_staff_${tag}`,
        email: `ai_staff_${tag}@example.test`,
        name: "موظف مبيعات",
        fullName: "موظف مبيعات",
        displayName: "موظف مبيعات",
        role: "FIELD_ACCOUNTANT",
        passwordHash: pwHash,
        active: true,
        isActive: true,
      },
    });

    return { wh, item, staff };
  });
}

function assertZeroCostLeakage(payload: unknown, secretCost = "615.75") {
  const s = JSON.stringify(payload);
  for (const forbidden of [
    "purchasePrice",
    "avgUnitCostBase",
    "minSellPrice",
    "tokenHash",
    "exitPinHash",
  ]) {
    assert.equal(s.includes(forbidden), false, `Forbidden internal field leaked: ${forbidden}`);
  }
  assert.equal(s.includes(secretCost), false, `Internal cost leaked: ${secretCost}`);
}

test("Platform Capability Manifest & AI prompt grounding blocks", () => {
  assert.ok(PLATFORM_CAPABILITIES_MANIFEST.manifestVersion);
  assert.equal(PLATFORM_CAPABILITIES_MANIFEST.sector, "COMMERCIAL");
  const ids = PLATFORM_CAPABILITIES_MANIFEST.capabilities.map((c) => c.id);
  for (const required of [
    "kiosk_live_shadow_wall",
    "kiosk_visual_mirror_webrtc",
    "kiosk_shared_cursor_takeover",
    "kiosk_device_controls_and_health",
    "amount_based_partial_pricing",
    "kiosk_customer_ai_helper",
  ]) {
    assert.ok(ids.includes(required), `Missing capability in manifest: ${required}`);
  }

  const staffPrompt = buildPlatformCapabilitiesPromptBlock({ audience: "staff", lang: "ar" });
  assert.ok(staffPrompt.includes("/api/sales/kiosk-live"));
  assert.ok(staffPrompt.includes("409 LEASE_HELD"));
  assert.ok(staffPrompt.includes("KIOSK_DEVICE_WAREHOUSE_CHANGE"));

  const kioskCustomerPrompt = buildPlatformCapabilitiesPromptBlock({
    audience: "kiosk_customer",
    lang: "ar",
  });
  assert.equal(
    kioskCustomerPrompt.includes("/api/sales/kiosk-live"),
    false,
    "Customer kiosk AI prompt must not expose internal staff routes"
  );

  // Arabic-Indic digit parsing + AMOUNT extraction
  const parsed = parseKioskCustomerQuery("أريد سكر بمبلغ ١٥٠٠ ريال");
  assert.equal(parsed.extractedAmount, 1500);
  assert.ok(parsed.searchTerms.includes("سكر"));
});

test("Customer Kiosk AI Helper: deterministic catalog + AMOUNT fallback, zero cost leakage, allowKioskAi & maintenanceMode gating, escalation handoff, tenant isolation, and zero auto-posted GL/invoices", async () => {
  resetKioskLiveStoreForTests();
  resetKioskAiRateLimitForTests();
  const tag = `KAI${Date.now().toString(36)}`;
  const { item, staff } = await seedKioskAiWorld(tag);

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة المساعد الذكي #1",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff.id, userRole: staff.role, userDisplay: staff.name },
  });

  const pairedOtherTenant = await pairKioskDevice({
    tenantSlug: "isolated_ai_tenant",
    label: "شاشة منشأة أخرى",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: { userId: staff.id, userRole: staff.role, userDisplay: staff.name },
  });

  const staffTok = issueSessionToken({
    userId: staff.id,
    userRole: staff.role,
    userDisplay: staff.name,
    tenantId: "default",
  });
  const staffHeaders = {
    "content-type": "application/json",
    cookie: `uas_session=${encodeURIComponent(staffTok)}`,
  };
  const kioskHeaders = {
    "content-type": "application/json",
    "x-kiosk-device-id": paired.device.deviceId,
    "x-kiosk-token": paired.pairingToken,
  };

  const invoicesBefore = await prisma.salesInvoice.count();
  const journalsBefore = await prisma.journalEntry.count();

  // 1) Cross-tenant kiosk token rejected on default tenant -> 403 TENANT_MISMATCH
  const crossAiRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kiosk-device-id": pairedOtherTenant.device.deviceId,
        "x-kiosk-token": pairedOtherTenant.pairingToken,
      },
      body: JSON.stringify({ action: "AI_ASSIST", message: `سكر ${tag}` }),
    })
  );
  assert.equal(crossAiRes.status, 403);

  // 2) Deterministic fallback with AMOUNT calculation (1500 / 1000 = 1.5 KG, immutable catalog unitPrice=1000)
  const aiRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "AI_ASSIST",
        message: `أريد ${item.nameAr} بمبلغ 1500 ريال`,
        disableGemini: true,
      }),
    })
  );
  assert.equal(aiRes.status, 200);
  const aiJson = (await aiRes.json()) as {
    source: string;
    extractedAmount: number;
    reply: string;
    handoffSummary: string;
    suggestedItems: Array<{
      itemId: string;
      unitPrice: number;
      pricingMode: string;
      requestedAmount: number;
      derivedQty: number;
    }>;
  };
  assertZeroCostLeakage(aiJson);
  assert.equal(aiJson.source, "LOCAL_DETERMINISTIC");
  assert.equal(aiJson.extractedAmount, 1500);
  assert.ok(aiJson.suggestedItems.length >= 1);
  const matched = aiJson.suggestedItems.find((s) => s.itemId === item.id);
  assert.ok(matched, "Expected matched seeded item in AI suggestions");
  assert.equal(matched.unitPrice, 1000);
  assert.equal(matched.pricingMode, "AMOUNT");
  assert.equal(matched.requestedAmount, 1500);
  assert.equal(matched.derivedQty, 1.5);

  // 3) Escalate to staff -> visible in LiveKioskShadowWall + KIOSK_AI_ESCALATE in ImmutableAuditLog
  const escRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({
        action: "AI_ESCALATE",
        customerQuestion: `أحتاج مساعدة في ${item.nameAr}`,
        summary: aiJson.handoffSummary,
        suggestedItems: [item.nameAr],
      }),
    })
  );
  assert.equal(escRes.status, 201);

  const liveTileRes = await kioskLiveGet(
    new NextRequest(
      `http://localhost:3010/api/sales/kiosk-live?deviceId=${encodeURIComponent(paired.device.deviceId)}`,
      { headers: staffHeaders }
    )
  );
  assert.equal(liveTileRes.status, 200);
  const liveTileJson = (await liveTileRes.json()) as {
    tile: { aiEscalation: { active: boolean; summary: string; suggestedItems: string[] } | null };
  };
  assert.ok(liveTileJson.tile.aiEscalation?.active);
  assert.ok(liveTileJson.tile.aiEscalation!.summary.includes("1,500") || liveTileJson.tile.aiEscalation!.summary.includes("1500"));

  const escAudit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "KIOSK_AI_ESCALATE",
      entityReference: `TenantDevice:${paired.device.deviceId}`,
    },
  });
  assert.ok(escAudit, "Expected KIOSK_AI_ESCALATE entry in ImmutableAuditLog");

  // 4) maintenanceMode blocks AI_ASSIST with 423 DEVICE_IN_MAINTENANCE
  const lockRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_LOCK",
        deviceId: paired.device.deviceId,
      }),
    })
  );
  assert.equal(lockRes.status, 200);
  const maintAiRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "AI_ASSIST", message: "سكر" }),
    })
  );
  assert.equal(maintAiRes.status, 423);

  await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_UNLOCK",
        deviceId: paired.device.deviceId,
      }),
    })
  );

  // 5) Disabling allowKioskAi policy -> blocks AI_ASSIST & AI_ESCALATE with 403 KIOSK_AI_DISABLED + logs policy update
  const disableAiRes = await gateQueuePost(
    new NextRequest("http://localhost:3010/api/sales/gate-queue", {
      method: "POST",
      headers: staffHeaders,
      body: JSON.stringify({
        action: "KIOSK_DEVICE_POLICY_UPDATE",
        deviceId: paired.device.deviceId,
        allowKioskAi: false,
      }),
    })
  );
  assert.equal(disableAiRes.status, 200);

  const blockedAiAssist = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "AI_ASSIST", message: "سكر" }),
    })
  );
  assert.equal(blockedAiAssist.status, 403);

  const blockedAiEscalate = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: kioskHeaders,
      body: JSON.stringify({ action: "AI_ESCALATE", summary: "help" }),
    })
  );
  assert.equal(blockedAiEscalate.status, 403);

  // 6) Verify ZERO auto-posted invoices or GL entries from AI helper / escalation
  assert.equal(await prisma.salesInvoice.count(), invoicesBefore);
  assert.equal(await prisma.journalEntry.count(), journalsBefore);
});

test("UI & manifest wiring guardrails: AI helper drawer, escalation button, and Gemini manifest grounding present", () => {
  const root = process.cwd();
  const kioskSrc = fs.readFileSync(
    path.join(root, "src/components/kiosk/CustomerSelfServiceKioskApp.tsx"),
    "utf8"
  );
  assert.ok(kioskSrc.includes("kiosk-ai-helper-drawer"));
  assert.ok(kioskSrc.includes("طلب مساعدة موظف"));
  assert.ok(kioskSrc.includes('credentials: "omit"'));

  const wallSrc = fs.readFileSync(
    path.join(root, "src/components/sales/LiveKioskShadowWall.tsx"),
    "utf8"
  );
  assert.ok(wallSrc.includes("kiosk-shadow-ai-handoff-card"));

  const geminiSrc = fs.readFileSync(
    path.join(root, "src/lib/ai/geminiCopilotEngine.ts"),
    "utf8"
  );
  assert.ok(geminiSrc.includes("buildPlatformCapabilitiesPromptBlock"));

  const conciergeSrc = fs.readFileSync(
    path.join(root, "src/app/api/ai/concierge-chat/route.ts"),
    "utf8"
  );
  assert.ok(conciergeSrc.includes("buildPlatformCapabilitiesPromptBlock"));
});
