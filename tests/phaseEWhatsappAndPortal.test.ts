import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { canonicalizeLicensePayload, type UasSignedLicense } from "../src/lib/licensing";
import { prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  normalizeTenantId,
  resetTenantClientsForTests,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { POST as licensingActivatePOST } from "../src/app/api/licensing/activate/route";
import { GET as waOutboxGET, POST as waOutboxPOST } from "../src/app/api/whatsapp-outbox/route";
import { GET as waWebhookGET, POST as waWebhookPOST } from "../src/app/api/webhooks/whatsapp/[tenantSlug]/route";
import {
  advanceClientOrderLifecycleTx,
  buildLifecycleTimeline,
  createClientReturnRequest,
  createPortalSubmission,
  evaluateCustomerCreditStatus,
  getPortalSubmissionDetail,
  listClientThreadMessages,
  postClientThreadMessage,
  quotePortalCatalogLines,
} from "../src/lib/clientPortal/portalTradeService";
import {
  createWhatsAppDraftTx,
  setWhatsAppHttpTransportForTests,
  triggerAutoWhatsAppAfterCommit,
} from "../src/lib/whatsapp/outboxService";
import { issueClientPortalToken } from "../src/lib/clientPortal/clientAuth";
import { POST as portalThreadsPOST } from "../src/app/api/portal/threads/route";
import { GET as threadFileGET } from "../src/app/api/portal/thread-file/[tenantKey]/[filename]/route";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";

function makeSignedLicense(slug: string, nameAr: string, nameEn: string): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-PE-${slug}-${Date.now()}`,
    customer_name: nameAr,
    company_name: nameAr,
    name_ar: nameAr,
    name_en: nameEn,
    tenant_slug: slug,
    tenant_url: `https://${slug}.trading-ye.online`,
    hwid: "*",
    allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
    max_branches: 3,
    max_lan_seats: 10,
    max_users: 10,
    per_user_devices: { windows: 1, android: 1 },
    issued_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
  };
  const signature = crypto
    .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), privateKey)
    .toString("base64");
  return { ...licPayload, signature };
}

function makeTinyPng(): Buffer {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
}

describe("Enterprise Expansion Phase E: External WhatsApp Gateway, Pricing Tiers & Portal Upgrades", () => {
  const suffix = Date.now().toString().slice(-6);
  const slugA = `pe-a-${suffix}`;
  const idA = normalizeTenantId(slugA);
  const hostA = `${slugA}.trading-ye.online`;

  const slugB = `pe-b-${suffix}`;
  const idB = normalizeTenantId(slugB);
  const hostB = `${slugB}.trading-ye.online`;

  after(async () => {
    setWhatsAppHttpTransportForTests(null);
    unregisterTenant(idA);
    unregisterTenant(idB);
    await resetTenantClientsForTests();
  });

  async function seedTenant(slug: string, tenantId: string, nameAr: string, nameEn: string) {
    ensureTenantRegistered(tenantId, nameAr, {
      slug,
      nameAr,
      nameEn,
      isolationMode: "SCHEMA",
    });

    await runWithTenant(tenantId, async () => {
      await ensurePortalSchemaReady(slug);
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: { tenantSlug: slug, legalNameAr: nameAr, legalNameEn: nameEn, isConfigured: true },
        create: { id: "default", tenantSlug: slug, legalNameAr: nameAr, legalNameEn: nameEn, isConfigured: true },
      });
      await prisma.user.upsert({
        where: { id: "u1" },
        update: { role: "SUPER_ADMIN", active: true, isActive: true },
        create: {
          id: "u1",
          username: `sa_${slug}`,
          email: `sa@${slug}.test`,
          passwordHash: "hash",
          role: "SUPER_ADMIN",
          name: "Admin",
          fullName: "مدير المنشأة",
          displayName: "مدير المنشأة",
          active: true,
          isActive: true,
        },
      });
    });

    const signed = makeSignedLicense(slug, nameAr, nameEn);
    const res = await licensingActivatePOST(
      new NextRequest(`https://${slug}.trading-ye.online/api/licensing/activate`, {
        method: "POST",
        headers: { "content-type": "application/json", host: `${slug}.trading-ye.online` },
        body: JSON.stringify({
          licenseFileContent: JSON.stringify(signed),
          userEmail: `sa@${slug}.test`,
          platform: "windows",
        }),
      })
    );
    assert.equal(res.status, 200);
  }

  function makeStaffReq(host: string, pathUrl: string, method: string, body?: unknown, staffToken?: string) {
    return new NextRequest(`https://${host}${pathUrl}`, {
      method,
      headers: {
        host,
        "x-forwarded-host": host,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(staffToken ? { cookie: `uas_session=${staffToken}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  it("supports encrypted gateway config, AUTO_EVENT_RULES dispatch, retries, HMAC webhooks, pricing tiers, credit warnings & portal attachments", async () => {
    await seedTenant(slugA, idA, "شركة الصقر التجارية", "Falcon Trading");
    await seedTenant(slugB, idB, "مؤسسة البدر للتجارة", "AlBadr Trading");

    const staffTokenA = issueSessionToken({
      userId: "u1",
      userRole: "SUPER_ADMIN",
      tenantId: idA,
      userDisplay: "مدير المنشأة",
    });

    // 1. Configure Tenant A with META_CLOUD_API + AUTO_EVENT_RULES + encrypted secrets
    const webhookSecretA = "whsec-falcon-super-secret-9988";
    const verifyTokenA = "verify-falcon-tok-2026";
    const apiTokenA = "meta-eaag-token-secret-123456";

    const saveRes = await waOutboxPOST(
      makeStaffReq(
        hostA,
        "/api/whatsapp-outbox",
        "POST",
        {
          action: "SAVE_SETTINGS",
          provider: "META_CLOUD_API",
          dispatchPolicy: "AUTO_EVENT_RULES",
          phoneNumberId: "9988776655",
          senderPhone: "967770001122",
          apiToken: apiTokenA,
          webhookSecret: webhookSecretA,
          verifyToken: verifyTokenA,
          isActive: true,
        },
        staffTokenA
      )
    );
    assert.equal(saveRes.status, 200);
    const savedJson = await saveRes.json();
    assert.equal(savedJson.settings.provider, "META_CLOUD_API");
    assert.equal(savedJson.settings.dispatchPolicy, "AUTO_EVENT_RULES");
    assert.equal(savedJson.settings.hasApiToken, true);
    assert.equal(savedJson.settings.hasWebhookSecret, true);
    assert.equal(savedJson.settings.hasVerifyToken, true);
    const savedStr = JSON.stringify(savedJson);
    assert.equal(savedStr.includes(apiTokenA), false, "API token must stay masked");
    assert.equal(savedStr.includes(webhookSecretA), false, "Webhook secret must stay masked");
    assert.equal(savedStr.includes(verifyTokenA), false, "Verify token must stay masked");

    // 2. Test GET webhook challenge (wrong verify token -> 403, valid -> 200)
    const badVerify = await waWebhookGET(
      new NextRequest(
        `https://${hostA}/api/webhooks/whatsapp/${slugA}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=CHALLENGE123`,
        { headers: { host: hostA, "x-uas-resolved-tenant": slugA } }
      ),
      { params: Promise.resolve({ tenantSlug: slugA }) }
    );
    assert.equal(badVerify.status, 403);

    const goodVerify = await waWebhookGET(
      new NextRequest(
        `https://${hostA}/api/webhooks/whatsapp/${slugA}?hub.mode=subscribe&hub.verify_token=${verifyTokenA}&hub.challenge=CHALLENGE123`,
        { headers: { host: hostA, "x-uas-resolved-tenant": slugA } }
      ),
      { params: Promise.resolve({ tenantSlug: slugA }) }
    );
    assert.equal(goodVerify.status, 200);
    assert.equal(await goodVerify.text(), "CHALLENGE123");

    // 3. Seed catalog, pricing tiers, customer with creditLimit & overdue invoice, and client account in Tenant A
    let clientAccAId = "";
    let customerAId = "";
    let itemIdA = "";
    const clientPhoneA = "777888999";

    await runWithTenant(idA, async () => {
      const baseUnit = await prisma.unitOfMeasure.create({
        data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece" },
      });
      const cartonUnit = await prisma.unitOfMeasure.create({
        data: { code: "CARTON", nameAr: "كرتون", nameEn: "Carton" },
      });
      const arParent = await prisma.account.create({
        data: { code: "112101-TEST", nameAr: "ذمم عميل اختباري", nameEn: "AR Test", type: "ASSET", level: 4 },
      });
      const proj = await prisma.project.create({
        data: { code: "COM-MAIN", name: "الفرع الرئيسي", nameAr: "الفرع الرئيسي", nameEn: "Main Branch" },
      });
      const wh = await prisma.warehouse.create({
        data: { code: "WH-MAIN", nameAr: "المستودع الرئيسي", nameEn: "Main WH" },
      });
      const cust = await prisma.customer.create({
        data: {
          tenantSlug: slugA,
          code: "CUST-VIP-1",
          name: "عميل VIP التجاري",
          nameAr: "عميل VIP التجاري",
          phone: clientPhoneA,
          creditLimit: 5000,
          pricingTier: "VIP_DISTRIBUTOR",
          accountId: arParent.id,
        },
      });
      customerAId = cust.id;

      // Overdue invoice on Customer (dueDate 15 days ago, balanceDue = 3500)
      await prisma.salesInvoice.create({
        data: {
          tenantSlug: slugA,
          invoiceNumber: "INV-OVERDUE-01",
          customerId: cust.id,
          projectId: proj.id,
          date: new Date(Date.now() - 40 * 86400_000),
          dueDate: new Date(Date.now() - 15 * 86400_000),
          totalAmount: 3500,
          paidAmount: 0,
          balanceDue: 3500,
          status: "POSTED",
          currency: "YER",
        },
      });

      const cliAcc = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: slugA,
          customerId: cust.id,
          fullName: "خالد الصقر للتجارة",
          tradeName: "مؤسسة خالد الصقر",
          phone: clientPhoneA,
          normalizedPhone: clientPhoneA,
          email: "khalid@falcon.test",
          normalizedEmail: "khalid@falcon.test",
          passwordHash: "pbkdf2$test-hash",
          clientType: "VIP_DISTRIBUTOR",
          status: "ACTIVE",
        },
      });
      clientAccAId = cliAcc.id;

      const invItem = await prisma.inventoryItem.create({
        data: {
          tenantSlug: slugA,
          sku: "SKU-SUGAR-50",
          nameAr: "سكر أبيض ناعم 50 كجم",
          nameEn: "White Sugar 50kg",
          sectorType: "COMMERCIAL",
          baseUnitId: baseUnit.id,
          wholesalePrice: 400,
          retailPrice: 500,
          allowBulk: true,
          allowPartial: true,
          isActive: true,
          status: "ACTIVE",
        },
      });
      itemIdA = invItem.id;

      await prisma.itemUnitConversion.create({
        data: {
          itemId: invItem.id,
          unitId: cartonUnit.id,
          unitCode: "CARTON",
          unitName: "كرتون 10 حبات",
          factorToBase: 10,
          multiplierToBase: 10,
          allowBulk: true,
          allowPartial: false,
          bulkUnitPrice: 3600,
          isActive: true,
        },
      });

      await prisma.stockBalance.create({
        data: {
          tenantSlug: slugA,
          itemId: invItem.id,
          warehouseId: wh.id,
          qtyOnHandBase: 200,
          onHandBaseQty: 200,
          availableBaseQty: 200,
        },
      });

      await prisma.itemSpecialOffer.create({
        data: {
          tenantSlug: slugA,
          itemId: invItem.id,
          titleAr: "خصم كبار الموزعين VIP",
          offerType: "CLIENT_TIER",
          saleModeTarget: "BULK",
          clientTier: "VIP_DISTRIBUTOR",
          discountPct: 10,
          minQty: 1,
          isActive: true,
        },
      });
    });

    // 4. Verify VIP_DISTRIBUTOR / PARTIAL_RETAIL tier pricing + credit-limit / overdue warnings
    await runWithTenant(idA, async () => {
      const vipQuote = await quotePortalCatalogLines({
        tenantSlug: slugA,
        clientTier: "VIP_DISTRIBUTOR",
        customerId: customerAId,
        lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", qty: 1 }],
      });
      assert.equal(vipQuote.lines.length, 1);
      // 3600 * 0.90 = 3240 (10% VIP_DISTRIBUTOR tier discount)
      assert.equal(vipQuote.lines[0].unitPrice, 3240);
      assert.equal(vipQuote.creditStatus.hasOverdueBalance, true);
      assert.equal(vipQuote.creditStatus.overdueBalance, 3500);
      // Projected 3500 + 3240 = 6740 > 5000 creditLimit
      assert.equal(vipQuote.creditStatus.exceedsCreditLimit, true);
      assert.ok(vipQuote.creditStatus.warnings.length >= 2);

      // PARTIAL_RETAIL automatically defaults omitted saleMode to PARTIAL (retailPrice = 500)
      const retailQuote = await quotePortalCatalogLines({
        tenantSlug: slugA,
        clientTier: "PARTIAL_RETAIL",
        lines: [{ inventoryItemId: itemIdA, unitCode: "PIECE", qty: 2 }],
      });
      assert.equal(retailQuote.lines[0].saleMode, "PARTIAL");
      assert.equal(retailQuote.lines[0].unitPrice, 500);

      // Evaluate standalone helper directly
      const creditCheck = await evaluateCustomerCreditStatus(prisma, {
        tenantSlug: slugA,
        customerId: customerAId,
        additionalAmount: 2000,
      });
      assert.equal(creditCheck.exceedsCreditLimit, true);
    });

    // 5. Capture outbound gateway requests via test transport -> create order -> confirm -> dispatch
    const gatewayCalls: Array<{ url: string; auth?: string; body: string }> = [];
    let simulateFailOnce = true;
    setWhatsAppHttpTransportForTests(async (req) => {
      gatewayCalls.push({ url: req.url, auth: req.headers["Authorization"], body: req.body });
      if (simulateFailOnce) {
        simulateFailOnce = false;
        return { ok: false, status: 503, text: "Gateway Temporarily Unavailable" };
      }
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ messages: [{ id: `wamid.test.${gatewayCalls.length}` }] }),
      };
    });

    let createdOrderId = "";
    let createdOrderNumber = "";
    await runWithTenant(idA, async () => {
      const ctx = {
        tenantSlug: slugA,
        account: {
          id: clientAccAId,
          customerId: customerAId,
          fullName: "خالد الصقر للتجارة",
          tradeName: "مؤسسة خالد الصقر",
          phone: clientPhoneA,
          status: "ACTIVE",
          clientType: "VIP_DISTRIBUTOR",
          mustChangePassword: false,
          sectorMode: "COMMERCIAL_ONLY",
          preferredPickup: "الفرع الرئيسي",
        },
      };

      const subRes = await createPortalSubmission(ctx, {
        fulfillmentPreference: "branch_pickup",
        lines: [{ inventoryItemId: itemIdA, unitCode: "CARTON", saleMode: "BULK", qty: 1 }],
      });
      createdOrderId = subRes.submission.id;
      createdOrderNumber = subRes.submission.requestNumber;
      assert.ok(subRes.warnings.some((w) => w.includes("متأخر") || w.includes("الائتماني")));

      // Verify first auto dispatch failed -> retry succeeds & increments retryCount
      const failedRow = await prisma.whatsAppOutboxMessage.findFirst({
        where: { requestId: createdOrderId, eventType: "REQUEST_RECEIVED" },
      });
      assert.ok(failedRow);
      assert.equal(failedRow.status, "FAILED");
      assert.ok(failedRow.lastError?.includes("503"));

      const retryRes = await waOutboxPOST(
        makeStaffReq(
          hostA,
          "/api/whatsapp-outbox",
          "POST",
          { action: "RETRY", id: failedRow.id },
          staffTokenA
        )
      );
      assert.equal(retryRes.status, 200);
      const retryData = await retryRes.json();
      assert.equal(retryData.messageRecord.retryCount, 1);
      assert.ok(retryData.messageRecord.externalMessageId?.startsWith("wamid.test."));
      assert.ok(["SENT", "APPROVED_SENT"].includes(retryData.messageRecord.status));

      // Idempotent draft check on REQUEST_CONFIRMED
      const confirmedDraft1 = await prisma.$transaction(async (tx) => {
        await advanceClientOrderLifecycleTx(tx, {
          tenantSlug: slugA,
          requestId: createdOrderId,
          to: "confirmed",
          actorName: "مدير المنشأة",
        });
        return tx.whatsAppOutboxMessage.findUnique({
          where: { idempotencyKey: `wa:confirmed:${createdOrderId}` },
        });
      });
      assert.ok(confirmedDraft1);
      const confirmedDraftDup = await createWhatsAppDraftTx(prisma, {
        tenantSlug: slugA,
        idempotencyKey: `wa:confirmed:${createdOrderId}`,
        eventType: "REQUEST_CONFIRMED",
        clientAccountId: clientAccAId,
        recipientName: "خالد الصقر",
        recipientPhone: clientPhoneA,
        variables: { requestNumber: createdOrderNumber },
      });
      assert.equal(confirmedDraftDup?.id, confirmedDraft1.id, "idempotencyKey must prevent duplicate outbox rows");
      await triggerAutoWhatsAppAfterCommit(slugA, confirmedDraft1);

      const confirmedAfter = await prisma.whatsAppOutboxMessage.findUnique({
        where: { id: confirmedDraft1.id },
      });
      assert.equal(confirmedAfter?.status, "SENT");
      assert.ok(confirmedAfter?.externalMessageId);

      // 6. Test HMAC-verified Webhook: invalid HMAC -> 401, valid DELIVERED -> READ status progression, & INBOUND message
      const badHmacBody = JSON.stringify({ externalMessageId: confirmedAfter!.externalMessageId, status: "DELIVERED" });
      const badHmacRes = await waWebhookPOST(
        new NextRequest(`https://${hostA}/api/webhooks/whatsapp/${slugA}`, {
          method: "POST",
          headers: {
            host: hostA,
            "x-uas-resolved-tenant": slugA,
            "content-type": "application/json",
            "x-hub-signature-256": "sha256=" + "0".repeat(64),
          },
          body: badHmacBody,
        }),
        { params: Promise.resolve({ tenantSlug: slugA }) }
      );
      assert.equal(badHmacRes.status, 401);

      const signBody = (payload: unknown) => {
        const raw = JSON.stringify(payload);
        const sig = crypto.createHmac("sha256", webhookSecretA).update(raw, "utf8").digest("hex");
        return { raw, sig: `sha256=${sig}` };
      };

      const deliveredPayload = signBody({
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [{ id: confirmedAfter!.externalMessageId, status: "delivered", timestamp: "1765000100" }],
                },
              },
            ],
          },
        ],
      });
      const delivRes = await waWebhookPOST(
        new NextRequest(`https://${hostA}/api/webhooks/whatsapp/${slugA}`, {
          method: "POST",
          headers: {
            host: hostA,
            "x-uas-resolved-tenant": slugA,
            "content-type": "application/json",
            "x-hub-signature-256": deliveredPayload.sig,
          },
          body: deliveredPayload.raw,
        }),
        { params: Promise.resolve({ tenantSlug: slugA }) }
      );
      assert.equal(delivRes.status, 200);

      const inboundPayload = signBody({
        entry: [
          {
            changes: [
              {
                value: {
                  contacts: [{ wa_id: `967${clientPhoneA}`, profile: { name: "خالد الصقر" } }],
                  messages: [
                    {
                      id: "wamid.inbound.9911",
                      from: `967${clientPhoneA}`,
                      type: "image",
                      image: { id: "media-wa-8877", caption: "تم استلام الإشعار ومرفق صورة المستودع" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const inRes = await waWebhookPOST(
        new NextRequest(`https://${hostA}/api/webhooks/whatsapp/${slugA}`, {
          method: "POST",
          headers: {
            host: hostA,
            "x-uas-resolved-tenant": slugA,
            "content-type": "application/json",
            "x-hub-signature-256": inboundPayload.sig,
          },
          body: inboundPayload.raw,
        }),
        { params: Promise.resolve({ tenantSlug: slugA }) }
      );
      assert.equal(inRes.status, 200);

      // Verify delivered status + INBOUND record + routed ClientPortalThreadMessage
      const updatedConfirm = await prisma.whatsAppOutboxMessage.findUnique({ where: { id: confirmedAfter!.id } });
      assert.equal(updatedConfirm?.status, "DELIVERED");
      assert.ok(updatedConfirm?.deliveredAt);

      const inboundDb = await prisma.whatsAppOutboxMessage.findFirst({
        where: { direction: "INBOUND", externalMessageId: "wamid.inbound.9911" },
      });
      assert.ok(inboundDb);
      assert.equal(inboundDb.mediaUrl, "media-wa-8877");

      // 7. Quick-Send via API & Thread Pills + Bilingual Timeline + Damaged Goods Return Claim Photo Attachment
      const quickRes = await waOutboxPOST(
        makeStaffReq(
          hostA,
          "/api/whatsapp-outbox",
          "POST",
          {
            action: "QUICK_SEND",
            eventType: "TEAM_CHAT_SHARE",
            recipientName: "خالد الصقر",
            recipientPhone: clientPhoneA,
            messageText: "تذكير بموعد شحن الطلب",
          },
          staffTokenA
        )
      );
      assert.equal(quickRes.status, 200);

      await postClientThreadMessage(ctx, {
        requestId: createdOrderId,
        body: "استفسار عن الصنف في الطلب",
        meta: { orderRef: createdOrderNumber, skuRef: "SKU-SUGAR-50" },
      });
      const threadData = await listClientThreadMessages(ctx, { requestId: createdOrderId });
      assert.ok(threadData.threadContext.orderRefs.some((o) => o.requestNumber === createdOrderNumber));
      assert.ok(threadData.threadContext.itemRefs.some((it) => it.sku === "SKU-SUGAR-50"));

      // Advance to delivered -> upload damaged photo -> create return with attachment -> verify tenant B blocked
      await prisma.$transaction(async (tx) => {
        await advanceClientOrderLifecycleTx(tx, {
          tenantSlug: slugA,
          requestId: createdOrderId,
          to: "outbound_picking",
          actorName: "أمين المستودع",
        });
        await advanceClientOrderLifecycleTx(tx, {
          tenantSlug: slugA,
          requestId: createdOrderId,
          to: "dispatched",
          actorName: "السائق",
        });
        await advanceClientOrderLifecycleTx(tx, {
          tenantSlug: slugA,
          requestId: createdOrderId,
          to: "delivered",
          actorName: "العميل",
        });
      });

      const subDetail = await getPortalSubmissionDetail(ctx, createdOrderId);
      const timelineKeys = subDetail.submission.timeline.map((t: { stageKey?: string }) => t.stageKey);
      assert.ok(timelineKeys.includes("Submitted"));
      assert.ok(timelineKeys.includes("Priced"));
      assert.ok(timelineKeys.includes("Reserved"));
      assert.ok(timelineKeys.includes("Dispatched"));
      assert.ok(timelineKeys.includes("Delivered / Settled"));

      // Client uploads PNG evidence via /api/portal/threads and attaches it to ClientReturnRequest
      const clientJwtA = issueClientPortalToken({
        clientAccountId: clientAccAId,
        customerId: customerAId,
        tenantId: idA,
        tenantSlug: slugA,
        phone: clientPhoneA,
        displayName: "خالد الصقر للتجارة",
        sessionVersion: 1,
      });

      const fd = new FormData();
      fd.set("action", "UPLOAD");
      fd.set("requestId", createdOrderId);
      fd.set("file", new File([new Uint8Array(makeTinyPng())], "damaged-goods.png", { type: "image/png" }));
      const uploadRes = await portalThreadsPOST(
        new NextRequest(`https://${hostA}/api/portal/threads`, {
          method: "POST",
          headers: {
            host: hostA,
            "x-forwarded-host": hostA,
            authorization: `ClientBearer ${clientJwtA}`,
          },
          body: fd,
        })
      );
      assert.ok([200, 201].includes(uploadRes.status));
      const uploadData = await uploadRes.json();
      const uploadedAtt = uploadData.attachments?.[0] || uploadData.attachment;
      assert.ok(uploadedAtt?.url);

      const retCreated = await createClientReturnRequest(ctx, {
        requestId: createdOrderId,
        requestKind: "RETURN",
        reasonCode: "DAMAGED_IN_TRANSIT",
        settlementPreference: "billing_deduction",
        lines: [{ lineId: subDetail.submission.lines[0].id, qty: 1 }],
        attachments: [uploadedAtt],
      });
      assert.equal(retCreated.returnRequest.attachments.length, 1);

      // Verify attachment fetch works for Tenant A and is blocked cross-tenant for Tenant B
      const parts = uploadedAtt.url.split("/");
      const fname = parts[parts.length - 1];
      const tKey = parts[parts.length - 2];
      const fetchOk = await threadFileGET(
        new NextRequest(`https://${hostA}${uploadedAtt.url}`, {
          headers: { host: hostA, "x-forwarded-host": hostA, authorization: `ClientBearer ${clientJwtA}` },
        }),
        { params: Promise.resolve({ tenantKey: tKey, filename: fname }) }
      );
      assert.equal(fetchOk.status, 200);

      const fetchBlocked = await threadFileGET(
        new NextRequest(`https://${hostB}${uploadedAtt.url}`, {
          headers: { host: hostB, "x-forwarded-host": hostB, authorization: `ClientBearer ${clientJwtA}` },
        }),
        { params: Promise.resolve({ tenantKey: tKey, filename: fname }) }
      );
      assert.ok([401, 403].includes(fetchBlocked.status), "Cross-tenant thread attachment fetch must be blocked");

      const timelinePreview = buildLifecycleTimeline({
        createdAt: new Date(),
        current: "delivered",
      });
      assert.ok(timelinePreview.some((t) => t.stageKey === "Delivered / Settled" && t.reached));
    });

    // Verify Tenant A AuditLog & Tenant B isolation
    const listOutboxA = await waOutboxGET(
      makeStaffReq(hostA, "/api/whatsapp-outbox?status=ALL", "GET", undefined, staffTokenA)
    );
    assert.equal(listOutboxA.status, 200);
    const outboxJsonA = await listOutboxA.json();
    assert.ok(outboxJsonA.statusCounts.INBOUND >= 1);

    await runWithTenant(idB, async () => {
      const bMsgs = await prisma.whatsAppOutboxMessage.findMany();
      assert.equal(bMsgs.length, 0, "Tenant B WhatsApp outbox must be 100% isolated from Tenant A");
    });
  });
});
