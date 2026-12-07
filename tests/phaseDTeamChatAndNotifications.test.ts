import "./_guardProdDb";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { issueSessionToken } from "../src/lib/authSession";
import { decideApprovalRequest, submitApprovalRequest } from "../src/lib/approvalEngine";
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
import { GET as chatChannelsGET, POST as chatChannelsPOST } from "../src/app/api/chat/channels/route";
import {
  GET as chatMessagesGET,
  POST as chatMessagesPOST,
} from "../src/app/api/chat/channels/[channelId]/messages/route";
import { POST as chatAttachmentsPOST } from "../src/app/api/chat/attachments/route";
import { GET as chatAttachmentDownloadGET } from "../src/app/api/chat/attachments/[id]/route";
import { GET as notificationsGET } from "../src/app/api/notifications/route";
import { POST as notificationsMarkReadPOST } from "../src/app/api/notifications/mark-read/route";

function makeSignedLicense(slug: string, nameAr: string, nameEn: string): UasSignedLicense {
  const privPath = path.join(process.cwd(), "keys", "uas-license-private.pem");
  const privateKey = crypto.createPrivateKey(fs.readFileSync(privPath, "utf8"));
  const licPayload = {
    license_id: `UAS-CHAT-${slug}-${Date.now()}`,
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

function makeTinyValidPngBuffer(): Buffer {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
}

function makeTinyValidJpegBuffer(): Buffer {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00,
    0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]);
}

describe("Enterprise Expansion Phase D: Tenant Team Chat, Attachments & Notifications", () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const slugA = `chat-a-${uniqueSuffix}`;
  const idA = normalizeTenantId(slugA);
  const hostA = `${slugA}.trading-ye.online`;

  const slugB = `chat-b-${uniqueSuffix}`;
  const idB = normalizeTenantId(slugB);
  const hostB = `${slugB}.trading-ye.online`;

  after(async () => {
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
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        update: {
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          isConfigured: true,
        },
        create: {
          id: "default",
          tenantSlug: slug,
          legalNameAr: nameAr,
          legalNameEn: nameEn,
          isConfigured: true,
        },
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
          name: "Tenant Admin",
          fullName: "Tenant Admin",
          displayName: "Tenant Admin",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-sales" },
        update: { role: "SALES_COLLECTOR", active: true, isActive: true },
        create: {
          id: "u-sales",
          username: `sales_${slug}`,
          email: `sales@${slug}.test`,
          passwordHash: "hash",
          role: "SALES_COLLECTOR",
          name: "Sales Rep",
          fullName: "Sales Rep",
          displayName: "Sales Rep",
          active: true,
          isActive: true,
        },
      });

      await prisma.user.upsert({
        where: { id: "u-acct" },
        update: { role: "CHIEF_ACCOUNTANT", active: true, isActive: true },
        create: {
          id: "u-acct",
          username: `acct_${slug}`,
          email: `acct@${slug}.test`,
          passwordHash: "hash",
          role: "CHIEF_ACCOUNTANT",
          name: "Chief Accountant",
          fullName: "Chief Accountant",
          displayName: "Chief Accountant",
          active: true,
          isActive: true,
        },
      });
    });

    const signed = makeSignedLicense(slug, nameAr, nameEn);
    const actReq = new NextRequest(`https://${slug}.trading-ye.online/api/licensing/activate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: `${slug}.trading-ye.online`,
        "x-forwarded-host": `${slug}.trading-ye.online`,
      },
      body: JSON.stringify({
        licenseFileContent: JSON.stringify(signed),
        userEmail: `sa@${slug}.trading-ye.online`,
        platform: "windows",
      }),
    });
    const actRes = await licensingActivatePOST(actReq);
    assert.equal(actRes.status, 200);
  }

  function makeAuthReq(params: {
    host: string;
    tenantId: string;
    userId: string;
    role: "SUPER_ADMIN" | "SALES_COLLECTOR" | "CHIEF_ACCOUNTANT";
    url: string;
    method: string;
    body?: string | FormData;
    headers?: Record<string, string>;
  }) {
    const token = issueSessionToken({
      userId: params.userId,
      userRole: params.role,
      tenantId: params.tenantId,
      userDisplay: params.userId,
    });
    const headers: Record<string, string> = {
      host: params.host,
      "x-forwarded-host": params.host,
      cookie: `uas_session=${encodeURIComponent(token)}`,
      ...(params.headers || {}),
    };
    if (typeof params.body === "string" && !headers["content-type"]) {
      headers["content-type"] = "application/json";
    }
    return new NextRequest(params.url, {
      method: params.method,
      headers,
      ...(params.body !== undefined ? { body: params.body } : {}),
    });
  }

  let generalChannelIdA = "";
  let dmChannelIdA = "";
  let pdfAttachmentIdA = "";
  let csvAttachmentIdA = "";
  let dmAttachmentIdA = "";

  it("1. Seeds default commercial channels and opens idempotent DIRECT & DOCUMENT threads", async () => {
    await seedTenant(slugA, idA, "شركة المحادثات أ", "Chat Co A");
    await seedTenant(slugB, idB, "شركة المحادثات ب", "Chat Co B");

    const listRes = await chatChannelsGET(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/channels`,
        method: "GET",
      })
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.success, true);
    const codes = (listBody.channels as Array<{ id: string; code: string }>).map((c) => c.code);
    for (const expectedCode of [
      "general",
      "sales-ar",
      "procurement-ap",
      "warehouse-dispatch",
      "finance-approvals",
    ]) {
      assert.equal(codes.includes(expectedCode), true, `Missing default channel ${expectedCode}`);
    }
    generalChannelIdA = (listBody.channels as Array<{ id: string; code: string }>).find(
      (c) => c.code === "general"
    )!.id;

    // Create DIRECT message channel u1 <-> u-sales (idempotent when reopened)
    const dmRes1 = await chatChannelsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/channels`,
        method: "POST",
        headers: { "x-idempotency-key": `dm-create-${uniqueSuffix}` },
        body: JSON.stringify({ channelType: "DIRECT", targetUserId: "u-sales" }),
      })
    );
    assert.equal(dmRes1.status, 201);
    const dmBody1 = await dmRes1.json();
    dmChannelIdA = dmBody1.channel.id;
    assert.equal(dmBody1.channel.channelType, "DIRECT");

    // Reopen from u-sales perspective returns existing DM channel
    const dmRes2 = await chatChannelsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostA}/api/chat/channels`,
        method: "POST",
        headers: { "x-idempotency-key": `dm-reopen-${uniqueSuffix}` },
        body: JSON.stringify({ channelType: "DIRECT", targetUserId: "u1" }),
      })
    );
    assert.equal(dmRes2.status, 200);
    const dmBody2 = await dmRes2.json();
    assert.equal(dmBody2.channel.id, dmChannelIdA);

    // Create DOCUMENT thread
    const docRes = await chatChannelsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/channels`,
        method: "POST",
        headers: { "x-idempotency-key": `doc-create-${uniqueSuffix}` },
        body: JSON.stringify({
          channelType: "DOCUMENT",
          linkedEntityType: "INVOICE",
          linkedEntityRef: "INV-2026-0099",
          nameAr: "مناقشة فاتورة INV-2026-0099",
          nameEn: "Discuss INV-2026-0099",
        }),
      })
    );
    assert.equal(docRes.status, 201);
    const docBody = await docRes.json();
    assert.equal(docBody.channel.channelType, "DOCUMENT");
    assert.equal(docBody.channel.linkedEntityRef, "INV-2026-0099");
  });

  it("2. Supports PDF, CSV (with parsed summary), PNG photo & Camera capture uploads outside public/, while rejecting XSS & >15MB", async () => {
    // 2a. PDF upload
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF", "utf8");
    const pdfForm = new FormData();
    pdfForm.append("channelId", generalChannelIdA);
    pdfForm.append("file", new File([new Uint8Array(pdfBytes)], "statement.pdf", { type: "application/pdf" }));
    const pdfRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: pdfForm,
      })
    );
    assert.equal(pdfRes.status, 201);
    const pdfBody = await pdfRes.json();
    pdfAttachmentIdA = pdfBody.attachment.id;
    assert.equal(pdfBody.attachment.attachmentKind, "PDF");
    assert.equal(
      pdfBody.attachment.sha256,
      crypto.createHash("sha256").update(pdfBytes).digest("hex")
    );

    // 2b. CSV upload with parsed preview summary
    const csvText = "sku,qty,unit_price\nSKU-100,12,4500\nSKU-200,5,9800\n";
    const csvForm = new FormData();
    csvForm.append("channelId", generalChannelIdA);
    csvForm.append("file", new File([new Uint8Array(Buffer.from(csvText, "utf8"))], "order-items.csv", { type: "text/csv" }));
    const csvRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: csvForm,
      })
    );
    assert.equal(csvRes.status, 201);
    const csvBody = await csvRes.json();
    csvAttachmentIdA = csvBody.attachment.id;
    assert.equal(csvBody.attachment.attachmentKind, "CSV");
    assert.equal(csvBody.attachment.summary.rowCount, 2);
    assert.deepEqual(csvBody.attachment.summary.headers, ["sku", "qty", "unit_price"]);

    // 2c. PNG photo upload
    const pngForm = new FormData();
    pngForm.append("channelId", generalChannelIdA);
    pngForm.append("source", "upload");
    pngForm.append("file", new File([new Uint8Array(makeTinyValidPngBuffer())], "receipt-photo.png", { type: "image/png" }));
    const pngRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: pngForm,
      })
    );
    assert.equal(pngRes.status, 201);
    assert.equal((await pngRes.json()).attachment.attachmentKind, "IMAGE");

    // 2d. Camera capture JPEG (inside private DM channel u1 <-> u-sales)
    const camRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: JSON.stringify({
          channelId: dmChannelIdA,
          fileName: "pod-camera.jpg",
          mimeType: "image/jpeg",
          source: "camera",
          dataBase64: makeTinyValidJpegBuffer().toString("base64"),
        }),
      })
    );
    assert.equal(camRes.status, 201);
    const camBody = await camRes.json();
    dmAttachmentIdA = camBody.attachment.id;
    assert.equal(camBody.attachment.attachmentKind, "CAMERA");

    // 2e. Verify storage lives under data/tenants/<slug>/chat-attachments/ outside public/
    await runWithTenant(idA, async () => {
      const attRow = await prisma.teamChatAttachment.findUnique({ where: { id: pdfAttachmentIdA } });
      assert.ok(attRow);
      assert.equal(attRow.storedPath.includes(".."), false);
      const expectedFile = path.join(
        process.env.UAS_DATA_DIR!,
        "tenants",
        slugA,
        "chat-attachments",
        attRow.storedPath
      );
      assert.equal(fs.existsSync(expectedFile), true);
      assert.equal(expectedFile.includes(`${path.sep}public${path.sep}`), false);
    });

    // 2f. Reject HTML/script disguised as CSV (400)
    const evilForm = new FormData();
    evilForm.append("channelId", generalChannelIdA);
    evilForm.append(
      "file",
      new File([new Uint8Array(Buffer.from("<html><script>alert(1)</script></html>", "utf8"))], "evil.csv", {
        type: "text/csv",
      })
    );
    const evilRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: evilForm,
      })
    );
    assert.equal(evilRes.status, 400);

    // 2g. Reject oversized > 15 MB payload (413)
    const oversizedBuf = Buffer.alloc(15 * 1024 * 1024 + 64, 0x41);
    oversizedBuf.write("%PDF-1.4", 0, "ascii");
    const bigForm = new FormData();
    bigForm.append("channelId", generalChannelIdA);
    bigForm.append("file", new File([new Uint8Array(oversizedBuf)], "too-big.pdf", { type: "application/pdf" }));
    const bigRes = await chatAttachmentsPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/attachments`,
        method: "POST",
        body: bigForm,
      })
    );
    assert.equal(bigRes.status, 413);
  });

  it("3. Enforces session, channel membership & cross-tenant isolation on attachment downloads", async () => {
    // Unauthenticated caller -> 401
    const unauthRes = await chatAttachmentDownloadGET(
      new NextRequest(`https://${hostA}/api/chat/attachments/${pdfAttachmentIdA}`, {
        method: "GET",
        headers: { host: hostA, "x-forwarded-host": hostA },
      }),
      { params: Promise.resolve({ id: pdfAttachmentIdA }) }
    );
    assert.equal(unauthRes.status, 401);

    // Authorized member u-sales downloads public channel PDF -> 200 with nosniff + CSP
    const okRes = await chatAttachmentDownloadGET(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostA}/api/chat/attachments/${pdfAttachmentIdA}`,
        method: "GET",
      }),
      { params: Promise.resolve({ id: pdfAttachmentIdA }) }
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");

    // Non-member u-acct in Tenant A attempting to download attachment from u1<->u-sales DM -> 403
    const nonMemberRes = await chatAttachmentDownloadGET(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-acct",
        role: "CHIEF_ACCOUNTANT",
        url: `https://${hostA}/api/chat/attachments/${dmAttachmentIdA}`,
        method: "GET",
      }),
      { params: Promise.resolve({ id: dmAttachmentIdA }) }
    );
    assert.equal(nonMemberRes.status, 403);

    // Authenticated SUPER_ADMIN on Tenant B attempting to download Tenant A's attachment -> 403 or 404
    const crossTenantRes = await chatAttachmentDownloadGET(
      makeAuthReq({
        host: hostB,
        tenantId: idB,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostB}/api/chat/attachments/${pdfAttachmentIdA}`,
        method: "GET",
      }),
      { params: Promise.resolve({ id: pdfAttachmentIdA }) }
    );
    assert.equal([403, 404].includes(crossTenantRes.status), true);
  });

  it("4. Posts @mentions & document references, emits NotificationEvent safely, and clears unread on read/mark-read", async () => {
    const msgRes = await chatMessagesPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u1",
        role: "SUPER_ADMIN",
        url: `https://${hostA}/api/chat/channels/${generalChannelIdA}/messages`,
        method: "POST",
        headers: { "x-idempotency-key": `msg-send-${uniqueSuffix}` },
        body: JSON.stringify({
          body: `Please @sales_${slugA} review @INV-2026-0099 and CSV sheet`,
          attachmentIds: [pdfAttachmentIdA, csvAttachmentIdA],
        }),
      }),
      { params: Promise.resolve({ channelId: generalChannelIdA }) }
    );
    assert.equal(msgRes.status, 201);
    const msgBody = await msgRes.json();
    assert.equal(msgBody.message.mentionUserIds.includes("u-sales"), true);
    assert.equal(msgBody.message.linkedEntityType, "INVOICE");
    assert.equal(msgBody.message.linkedEntityRef, "INV-2026-0099");
    assert.equal(msgBody.message.attachments.length, 2);

    // u-sales receives CHAT_MENTION notification in Tenant A
    const notifResA = await notificationsGET(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostA}/api/notifications?channel=chat&unreadOnly=true`,
        method: "GET",
      })
    );
    assert.equal(notifResA.status, 200);
    const notifBodyA = await notifResA.json();
    assert.ok(notifBodyA.unreadCount >= 1);
    const mentionNotif = (notifBodyA.notifications as Array<{ eventType: string; targetEntityId?: string }>).find(
      (n) => n.eventType === "CHAT_MENTION" && n.targetEntityId === generalChannelIdA
    );
    assert.ok(mentionNotif, "Expected CHAT_MENTION NotificationEvent for u-sales");

    // Zero notification leakage into Tenant B
    const notifResB = await notificationsGET(
      makeAuthReq({
        host: hostB,
        tenantId: idB,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostB}/api/notifications?channel=chat`,
        method: "GET",
      })
    );
    assert.equal(notifResB.status, 200);
    const notifBodyB = await notifResB.json();
    assert.equal(
      (notifBodyB.notifications as Array<{ targetEntityId?: string }>).some(
        (n) => n.targetEntityId === generalChannelIdA
      ),
      false
    );

    // Fetching messages marks channel read and clears chat notification unread for that channel
    const readMsgsRes = await chatMessagesGET(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostA}/api/chat/channels/${generalChannelIdA}/messages`,
        method: "GET",
      }),
      { params: Promise.resolve({ channelId: generalChannelIdA }) }
    );
    assert.equal(readMsgsRes.status, 200);
    const readMsgsBody = await readMsgsRes.json();
    assert.equal(readMsgsBody.messages.length, 1);

    // Mark remaining notifications read via /api/notifications/mark-read
    const markAllRes = await notificationsMarkReadPOST(
      makeAuthReq({
        host: hostA,
        tenantId: idA,
        userId: "u-sales",
        role: "SALES_COLLECTOR",
        url: `https://${hostA}/api/notifications/mark-read`,
        method: "POST",
        body: JSON.stringify({ markAll: true }),
      })
    );
    assert.equal(markAllRes.status, 200);
    const markAllBody = await markAllRes.json();
    assert.equal(markAllBody.unreadCount, 0);
  });

  it("5. Approval decision emits APPROVAL_DECIDED NotificationEvent for requester", async () => {
    await runWithTenant(idA, async () => {
      const submitted = await submitApprovalRequest({
        module: "JOURNAL",
        actionType: "GL_POSTING",
        targetType: "JournalEntry",
        targetId: `fake-je-${uniqueSuffix}`,
        documentNumber: `JE-${uniqueSuffix}`,
        summaryAr: "اختبار إشعار اعتماد",
        summaryEn: "Approval notification test",
        amountBase: 50000,
        afterSnapshot: { narrationAr: "قيد اختباري" },
        actor: {
          userId: "u-sales",
          userName: "Sales Rep",
          userRole: "SALES_COLLECTOR",
        },
      });

      await decideApprovalRequest({
        requestId: submitted.id,
        decision: "REJECTED",
        reviewNotes: "يرجى المراجعة",
        reviewer: {
          userId: "u1",
          userName: "Tenant Admin",
          userRole: "SUPER_ADMIN",
        },
      });

      const approvalNotif = await prisma.notificationEvent.findFirst({
        where: {
          eventType: "APPROVAL_DECIDED",
          targetEntityId: submitted.id,
          recipientUserId: "u-sales",
        },
      });
      assert.ok(approvalNotif, "Expected APPROVAL_DECIDED notification to requester u-sales");
      assert.equal(approvalNotif.channel, "approvals");
    });
  });

  it("6. Handles concurrent first-open channel seeding, non-admin loading & shell discoverability contracts", async () => {
    const slugC = `chat-c-${uniqueSuffix}`;
    const idC = normalizeTenantId(slugC);
    const hostC = `${slugC}.trading-ye.online`;
    try {
      await seedTenant(slugC, idC, "شركة المحادثات ج", "Chat Co C");

      // Simulate concurrent mount + panel open GET /api/chat/channels from multiple staff roles
      const concurrentResponses = await Promise.all([
        chatChannelsGET(
          makeAuthReq({
            host: hostC,
            tenantId: idC,
            userId: "u1",
            role: "SUPER_ADMIN",
            url: `https://${hostC}/api/chat/channels?includeReferences=0`,
            method: "GET",
          })
        ),
        chatChannelsGET(
          makeAuthReq({
            host: hostC,
            tenantId: idC,
            userId: "u1",
            role: "SUPER_ADMIN",
            url: `https://${hostC}/api/chat/channels?includeReferences=1`,
            method: "GET",
          })
        ),
        chatChannelsGET(
          makeAuthReq({
            host: hostC,
            tenantId: idC,
            userId: "u-sales",
            role: "SALES_COLLECTOR",
            url: `https://${hostC}/api/chat/channels?includeReferences=1`,
            method: "GET",
          })
        ),
        chatChannelsGET(
          makeAuthReq({
            host: hostC,
            tenantId: idC,
            userId: "u-acct",
            role: "CHIEF_ACCOUNTANT",
            url: `https://${hostC}/api/chat/channels?includeReferences=1`,
            method: "GET",
          })
        ),
      ]);

      for (const r of concurrentResponses) {
        assert.equal(r.status, 200);
      }
      const salesListBody = await concurrentResponses[2].json();
      assert.equal(salesListBody.success, true);
      const codes = (salesListBody.channels as Array<{ id: string; code: string }>).map((c) => c.code);
      assert.deepEqual(
        codes.slice(0, 5),
        ["general", "sales-ar", "procurement-ap", "warehouse-dispatch", "finance-approvals"]
      );
      const generalCh = (salesListBody.channels as Array<{ id: string; code: string }>).find(
        (c) => c.code === "general"
      )!;

      // Opening general channel messages succeeds with 200 for non-admin staff
      const msgsRes = await chatMessagesGET(
        makeAuthReq({
          host: hostC,
          tenantId: idC,
          userId: "u-sales",
          role: "SALES_COLLECTOR",
          url: `https://${hostC}/api/chat/channels/${generalCh.id}/messages`,
          method: "GET",
        }),
        { params: Promise.resolve({ channelId: generalCh.id }) }
      );
      assert.equal(msgsRes.status, 200);
      const msgsBody = await msgsRes.json();
      assert.equal(msgsBody.success, true);
      assert.ok(Array.isArray(msgsBody.messages));
    } finally {
      unregisterTenant(idC);
    }

    // Verify discoverability & mobile/desktop layout wiring in shell components
    const root = process.cwd();
    const topBarSrc = fs.readFileSync(path.join(root, "src/components/TopCommandBar.tsx"), "utf8");
    assert.equal(topBarSrc.includes('data-testid="topbar-team-chat-btn"'), true);
    assert.equal(topBarSrc.includes("hidden sm:inline"), true);
    assert.equal(topBarSrc.includes("محادثة الفريق"), true);
    assert.equal(topBarSrc.includes('data-testid="topbar-utilities-team-chat-btn"'), true);
    assert.equal(topBarSrc.includes("overflow-x-auto"), false);

    const sidebarSrc = fs.readFileSync(path.join(root, "src/components/SidebarNav.tsx"), "utf8");
    assert.equal(sidebarSrc.includes('data-testid="sidebar-team-chat-btn"'), true);
    assert.equal(sidebarSrc.includes('data-testid="sidebar-team-chat-rail-btn"'), true);
    assert.equal(sidebarSrc.includes('data-testid="workspace-4part-nav"'), true);

    const shellSrc = fs.readFileSync(path.join(root, "src/components/UasAppShell.tsx"), "utf8");
    assert.equal(shellSrc.includes("onOpenTeamChat={() => setTeamChatOpen(true)}"), true);
    assert.equal(shellSrc.includes('parts[0] === "chat"'), true);

    const chatPanelSrc = fs.readFileSync(
      path.join(root, "src/components/chat/TeamChatPanel.tsx"),
      "utf8"
    );
    assert.equal(chatPanelSrc.includes('data-testid="team-chat-panel"'), true);
    assert.equal(chatPanelSrc.includes("mobilePane"), true);
    assert.equal(chatPanelSrc.includes("channelLoadError"), true);
    assert.equal(chatPanelSrc.includes("messageLoadError"), true);
  });
});
