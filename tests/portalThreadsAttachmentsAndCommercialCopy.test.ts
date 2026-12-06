import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import { CLIENT_PORTAL_TOKEN_HEADER } from "../src/lib/clientPortal/clientAuth";
import {
  MAX_THREAD_ATTACHMENT_BYTES,
  readTenantThreadAttachmentByUrl,
  saveThreadAttachmentFile,
} from "../src/lib/clientPortal/threadAttachmentStorage";
import { listNotifications } from "../src/lib/notifications/notificationService";
import { DEFAULT_SECTOR_FORMS } from "../src/lib/clientPortal/portalConfig";
import { normalizeCommercialLandingCopy } from "../src/lib/commercialLandingCopy";
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
import { POST as portalRegisterPOST } from "../src/app/api/client-portal/register/route";
import { POST as adminClientsPOST } from "../src/app/api/portal-admin/clients/route";
import {
  GET as portalThreadsGET,
  POST as portalThreadsPOST,
} from "../src/app/api/portal/threads/route";
import {
  GET as staffThreadsGET,
  POST as staffThreadsPOST,
} from "../src/app/api/portal-admin/threads/route";
import { GET as threadFileGET } from "../src/app/api/portal/thread-file/[tenantKey]/[filename]/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const PHONE_TAIL = String(Math.floor(100000 + Math.random() * 899999));
const TENANT_A = `pt_a_${TEST_TAG}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `pt_b_${TEST_TAG}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let PREV_CONN_LIMIT: string | undefined;
let TMP_DATA_DIR = "";

const FORBIDDEN_PORTAL_KEYS = new Set([
  "purchasePrice",
  "purchaseCostOverride",
  "avgUnitCostBase",
  "dispatchCost",
  "minSellPrice",
  "cogsAccountId",
  "inventoryAccountId",
  "revenueAccountId",
]);

function findForbiddenKeys(obj: unknown, prefix = ""): string[] {
  const hits: string[] = [];
  if (!obj || typeof obj !== "object") return hits;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => hits.push(...findForbiddenKeys(v, `${prefix}[${i}]`)));
    return hits;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_PORTAL_KEYS.has(k)) hits.push(p);
    hits.push(...findForbiddenKeys(v, p));
  }
  return hits;
}

function makeReq(
  tenantSlug: string,
  urlPath: string,
  method: string,
  opts: {
    clientToken?: string;
    staffToken?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": tenantSlug,
    ...(opts.headers || {}),
  };
  if (opts.clientToken) headers[CLIENT_PORTAL_TOKEN_HEADER] = opts.clientToken;
  if (opts.staffToken) headers.cookie = `${SESSION_COOKIE_NAME}=${opts.staffToken}`;
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://${tenantSlug}.trading-ye.online${urlPath}`, {
    method,
    headers,
    ...(bodyText !== undefined ? { body: bodyText } : {}),
  });
}

function makeMultipartReq(
  tenantSlug: string,
  urlPath: string,
  formData: FormData,
  opts: { clientToken?: string; staffToken?: string } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": tenantSlug,
  };
  if (opts.clientToken) headers[CLIENT_PORTAL_TOKEN_HEADER] = opts.clientToken;
  if (opts.staffToken) headers.cookie = `${SESSION_COOKIE_NAME}=${opts.staffToken}`;
  return new NextRequest(`http://${tenantSlug}.trading-ye.online${urlPath}`, {
    method: "POST",
    headers,
    body: formData,
  });
}

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function makeSampleXlsxBuffer(rows: Array<Record<string, unknown>>): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "Orders");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Uint8Array);
}

describe("Commercial Copy Cleanup, 10MB Thread Attachments, Download Panel & Spreadsheet Import", () => {
  let staffTokenA = "";
  let staffTokenB = "";
  let clientTokenA = "";
  let clientAccountAId = "";
  let itemIdA = "";
  const itemSkuA = `PT-RICE-${TEST_TAG}`;
  const registeredPhones = [`772${PHONE_TAIL}`, `774${PHONE_TAIL}`];

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    PREV_CONN_LIMIT = process.env.UAS_PRISMA_CONNECTION_LIMIT;
    process.env.UAS_PRISMA_CONNECTION_LIMIT = "1";
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-portal-threads-");
    process.env.UAS_DATA_DIR = TMP_DATA_DIR;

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

    const setupTenant = async (tenantId: string, slug: string, companyName: string) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: `Test ${slug}`,
        isolationMode: "SCHEMA",
      });
      let token = "";
      await runWithTenant(tenantId, async () => {
        await ensurePortalSchemaReady(slug);
        await ensure6GenerationCoaHierarchy();
        await prisma.enterpriseProfile.upsert({
          where: { id: "default" },
          create: {
            id: "default",
            legalNameAr: companyName,
            legalNameEn: `Test ${slug}`,
            isConfigured: true,
          },
          update: { legalNameAr: companyName, isConfigured: true },
        });
        const licPayload = {
          license_id: `LIC-PT-${slug}`,
          customer_name: companyName,
          company_name: companyName,
          name_ar: companyName,
          name_en: `Test ${slug}`,
          tenant_slug: slug,
          tenant_url: `https://${slug}.trading-ye.online`,
          edition: "ENTERPRISE" as const,
          hwid: "*",
          allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
          max_branches: 5,
          max_lan_seats: 10,
          max_users: 10,
          per_user_devices: { windows: 1, android: 1 },
          issued_at: new Date(Date.now() - 60_000).toISOString(),
          expires_at: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        };
        const sig = crypto
          .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
          .toString("base64");
        const signed: UasSignedLicense = { ...licPayload, signature: sig };
        saveInstalledLicense(signed, tenantId);

        const admin = await prisma.user.create({
          data: {
            username: `pt_admin_${slug}`,
            name: `مدير ${slug}`,
            fullName: `Admin ${slug}`,
            email: `pt_admin_${slug}@trading-ye.online`,
            passwordHash: hashPassword("PortalThreads@2026"),
            role: "SUPER_ADMIN",
            department: "المبيعات",
            active: true,
            isActive: true,
          },
        });
        token = issueSessionToken({
          userId: admin.id,
          userRole: "SUPER_ADMIN",
          tenantId,
        });
      });
      return token;
    };

    staffTokenA = await setupTenant(TENANT_A, SLUG_A, "مؤسسة التجارة الأولى أ");
    staffTokenB = await setupTenant(TENANT_B, SLUG_B, "مؤسسة التجارة الثانية ب");

    const regA = await (
      await portalRegisterPOST(
        makeReq(SLUG_A, "/api/client-portal/register", "POST", {
          body: {
            fullName: "شركة الساحل التجارية",
            phone: registeredPhones[0],
            email: `pt_clienta_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass1!",
            clientType: "WHOLESALE",
          },
        })
      )
    ).json();
    assert.equal(regA.success, true);
    clientTokenA = regA.token;
    clientAccountAId = regA.account.id;
    await adminClientsPOST(
      makeReq(SLUG_A, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenA,
        body: { clientAccountId: clientAccountAId, action: "APPROVE", creditLimit: 500000 },
      })
    );

    const regB = await (
      await portalRegisterPOST(
        makeReq(SLUG_B, "/api/client-portal/register", "POST", {
          body: {
            fullName: "عميل المنشأة ب",
            phone: registeredPhones[1],
            email: `pt_clientb_${TEST_TAG}@trading-ye.test`,
            password: "ClientPass2!",
            clientType: "WHOLESALE",
          },
        })
      )
    ).json();
    assert.equal(regB.success, true);
    await adminClientsPOST(
      makeReq(SLUG_B, "/api/portal-admin/clients", "POST", {
        staffToken: staffTokenB,
        body: { clientAccountId: regB.account.id, action: "APPROVE", creditLimit: 500000 },
      })
    );

    const createRes = await controlPOST(
      makeReq(SLUG_A, "/api/ops/inventory/control", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: itemSkuA,
          barcode: "6298880001",
          nameAr: "أرز بسمتي فاخر 10 كجم",
          nameEn: "Basmati Rice 10KG",
          brand: "الأصيل",
          customCategoryName: "حبوب وأرز",
          subCategory: "أرز بسمتي",
          tags: ["أرز", "جملة"],
          customBaseUnitName: "كيس",
          purchasePrice: 3100,
          wholesalePrice: 4200,
          retailPrice: 4500,
          minOrderQty: 1,
          stepQty: 1,
          minStockAlert: 10,
          units: [
            {
              unitCode: "CARTON",
              unitName: "كرتون",
              multiplierToBase: 4,
              allowBulk: true,
              allowPartial: false,
              bulkUnitPrice: 16400,
              partialUnitPrice: null,
              minOrderQty: 1,
              stepQty: 1,
            },
          ],
          openingQtyBase: 120,
        },
      })
    );
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    itemIdA = createdJson.item.id;
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const t of [TENANT_A, TENANT_B]) {
      const schemaName = resolveTenantSchemaName(t);
      try {
        await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
      } catch {
        // ignore missing schema
      }
      unregisterTenant(t);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: t } }).catch(() => {});
    }
    await defaultPrisma.globalClientMembership
      .deleteMany({ where: { tenantSlug: { in: [SLUG_A, SLUG_B] } } })
      .catch(() => {});
    await defaultPrisma.globalClientIdentity
      .deleteMany({ where: { normalizedPhone: { in: registeredPhones } } })
      .catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});

    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (PREV_CONN_LIMIT === undefined) delete process.env.UAS_PRISMA_CONNECTION_LIMIT;
    else process.env.UAS_PRISMA_CONNECTION_LIMIT = PREV_CONN_LIMIT;
    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("1. removes harvest/sorting phrasing from commercial views & replaces طلب استلام with طلب شراء", async () => {
    const workspace = readSrc("src/components/CommercialSectorWorkspace.tsx");
    assert.equal(workspace.includes("العودة إلى القطاع الزراعي"), false);
    assert.equal(workspace.includes("فرز الطلبات"), false);
    assert.equal(workspace.includes("قيد التجهيز والتعبئة"), true);
    assert.equal(workspace.includes("معالجة طلبات الشراء"), true);

    const core2 = readSrc("src/components/CommercialCore2OpsPanel.tsx");
    assert.equal(core2.includes("قيد التجهيز والتعبئة"), true);
    assert.equal(core2.includes("معالجة طلبات الشراء"), true);

    const adminBoard = readSrc("src/components/portal-admin/PortalCatalogBoardAdminSection.tsx");
    assert.equal(adminBoard.includes("لوحة الأصناف والأسعار"), true);
    assert.equal(adminBoard.includes("مزامنة ونشر من المخزون"), true);
    assert.equal(adminBoard.includes("اضافة صنف للنشر في بوابة العملاء"), true);

    const adminPanel = readSrc("src/components/portal-admin/TenantClientPortalAdminPanel.tsx");
    assert.equal(adminPanel.includes("لوحة الأصناف والأسعار"), true);
    assert.equal(adminPanel.includes("لوحة الأصناف والفرز والأسعار"), false);

    const clientBoard = readSrc("src/components/client-portal/ClientCatalogPricingBoard.tsx");
    assert.equal(clientBoard.includes("قائمة الأصناف والأسعار المنشورة"), true);
    assert.equal(clientBoard.includes("والفرز"), false);

    const tradeCenter = readSrc("src/components/client-portal/ClientTradeCenter.tsx");
    assert.equal(tradeCenter.includes("طلبات الشراء ومتابعتها"), true);
    assert.equal(tradeCenter.includes("المحادثات والمرفقات"), true);

    const portalApp = readSrc("src/components/client-portal/ClientPortalApp.tsx");
    assert.equal(portalApp.includes("طلب شراء"), true);
    assert.equal(portalApp.includes("المحادثة والمرفقات"), true);

    const whatsappCopy = readSrc("src/lib/whatsapp/outboxService.ts");
    assert.equal(whatsappCopy.includes("تقديم طلبات الشراء"), true);
    assert.equal(whatsappCopy.includes("طلبات الاستلام"), false);

    const prismaSchema = readSrc("prisma/schema.prisma");
    assert.equal(prismaSchema.includes("والفرز"), false);

    const normalizedLegacyProfile = normalizeCommercialLandingCopy({
      heroSubtitleAr:
        "كتالوج أصناف متعدد الوحدات (جملة ومجزأ)، إدارة الفروع والمستودعات والفرز ورحلات التوصيل، بوابة عملاء ذاتية للطلبات وكشوف الحساب، ومحاسبة قيد مزدوج لحظية.",
      taglineAr: "تجارة الجملة والفرز والمستودعات",
    });
    assert.ok(normalizedLegacyProfile);
    assert.equal(normalizedLegacyProfile.heroSubtitleAr?.includes("والفرز"), false);
    assert.equal(normalizedLegacyProfile.taglineAr?.includes("والفرز"), false);

    const commercialForm = DEFAULT_SECTOR_FORMS.COMMERCIAL;
    assert.equal(commercialForm.headingAr.includes("طلب شراء"), true);
    for (const bad of ["علاقية", "قات", "قطفة", "حصاد", "مرشة", "مقطوف", "طلب استلام"]) {
      assert.equal(commercialForm.headingAr.includes(bad), false);
      assert.equal(commercialForm.subtitleAr.includes(bad), false);
    }

    // Notification normalization preserves GRN while normalizing CREQ- ClientGoodsRequest
    await runWithTenant(TENANT_A, async () => {
      await prisma.notificationEvent.createMany({
        data: [
          {
            eventType: "SYSTEM_ALERT",
            channel: "approvals",
            severity: "INFO",
            titleAr: "طلب استلام جديد (CREQ-20261203-3223)",
            titleEn: "New purchase order CREQ-20261203-3223",
            messageAr: "تم استلام طلب استلام من العميل",
            messageEn: "New order received",
            targetEntityType: "ClientGoodsRequest",
            targetEntityId: "req-test-1",
          },
          {
            eventType: "SYSTEM_ALERT",
            channel: "general",
            severity: "INFO",
            titleAr: "استلام مخزني جديد (GRN-2026-01)",
            titleEn: "New GRN",
            messageAr: "تم اعتماد استلام مخزني للمستودع",
            messageEn: "GRN posted",
            targetEntityType: "GoodsReceipt",
            targetEntityId: "grn-test-1",
          },
        ],
      });
      const notifRes = await listNotifications({ limit: 10 });
      const reqNotif = notifRes.notifications.find((n) => n.targetEntityId === "req-test-1");
      const grnNotif = notifRes.notifications.find((n) => n.targetEntityId === "grn-test-1");
      assert.ok(reqNotif);
      assert.equal(reqNotif.titleAr, "طلب شراء جديد (CREQ-20261203-3223)");
      assert.equal(reqNotif.messageAr.includes("طلب شراء"), true);
      assert.ok(grnNotif);
      assert.equal(grnNotif.titleAr, "استلام مخزني جديد (GRN-2026-01)");
    });
  });

  it("2. enforces 10MB cap, magic-byte validation, HTTP download headers & cross-tenant isolation", async () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpBuf = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const pdfBuf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "utf8");
    const csvBuf = Buffer.from("الصنف,الكمية,السعر\nأرز بسمتي فاخر 10 كجم,2,4200\n", "utf8");
    const xlsxBuf = makeSampleXlsxBuffer([{ الصنف: "أرز بسمتي فاخر 10 كجم", الكمية: 2, السعر: 4200 }]);

    for (const [name, mime, buf] of [
      ["photo.png", "image/png", pngBuf],
      ["cam.jpg", "image/jpeg", jpgBuf],
      ["img.webp", "image/webp", webpBuf],
      ["quote.pdf", "application/pdf", pdfBuf],
      ["order.csv", "text/csv", csvBuf],
      [
        "order.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        xlsxBuf,
      ],
    ] as const) {
      const saved = saveThreadAttachmentFile({
        tenantKey: SLUG_A,
        buffer: Buffer.from(buf),
        filename: name,
        mimeType: mime,
      });
      assert.equal(saved.ok, true, `${name} should save cleanly`);
      if (!saved.ok) continue;

      const fileGet = await threadFileGET(
        new NextRequest(`http://${SLUG_A}.trading-ye.online${saved.attachment.downloadUrl}`, {
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${staffTokenA}`,
            "x-uas-tenant-id": SLUG_A,
          },
        }),
        {
          params: Promise.resolve({
            tenantKey: SLUG_A,
            filename: saved.attachment.storedFilename,
          }),
        }
      );
      assert.equal(fileGet.status, 200);
      assert.equal(fileGet.headers.get("X-Content-Type-Options"), "nosniff");
      assert.ok((fileGet.headers.get("Content-Disposition") || "").includes("filename="));

      // Cross-tenant file read rejected
      assert.equal(readTenantThreadAttachmentByUrl(SLUG_B, saved.attachment.url), null);
    }

    // > 10 MB rejected with 413 ATTACHMENT_TOO_LARGE
    const overLimit = saveThreadAttachmentFile({
      tenantKey: SLUG_A,
      buffer: Buffer.alloc(MAX_THREAD_ATTACHMENT_BYTES + 1, 0x41),
      filename: "huge.pdf",
      mimeType: "application/pdf",
    });
    assert.equal(overLimit.ok, false);
    if (!overLimit.ok) {
      assert.equal(overLimit.status, 413);
      assert.equal(overLimit.code, "ATTACHMENT_TOO_LARGE");
    }

    // Disguised & unsafe file types rejected with 400 UNSUPPORTED_ATTACHMENT_TYPE
    for (const [name, mime, buf] of [
      ["evil.exe", "application/octet-stream", Buffer.from("MZ9000", "utf8")],
      ["fake.png", "image/png", Buffer.from("<html><script>alert(1)</script></html>", "utf8")],
      ["xss.csv", "text/csv", Buffer.from("<script>alert(1)</script>,1,2\n", "utf8")],
    ] as const) {
      const rejected = saveThreadAttachmentFile({
        tenantKey: SLUG_A,
        buffer: Buffer.from(buf),
        filename: name,
        mimeType: mime,
      });
      assert.equal(rejected.ok, false);
      if (!rejected.ok) {
        assert.equal(rejected.status, 400);
        assert.equal(rejected.code, "UNSUPPORTED_ATTACHMENT_TYPE");
      }
    }
  });

  it("3. uploads 10MB thread attachments, tracks read/unread, previews & imports .xlsx/.csv into Order & Return with zero cost leakage", async () => {
    const xlsxBuf = makeSampleXlsxBuffer([
      {
        SKU: itemSkuA,
        "اسم الصنف": "أرز بسمتي فاخر 10 كجم",
        الكمية: 3,
        الوحدة: "كيس",
        "سعر الوحدة": 4200,
        ملاحظات: "استيراد من جدول المحادثة",
      },
    ]);

    // Test HTTP multipart 10MB guard via /api/portal/threads
    const overFd = new FormData();
    overFd.set("action", "UPLOAD");
    overFd.set(
      "file",
      new File([Buffer.alloc(MAX_THREAD_ATTACHMENT_BYTES + 1, 0x41)], "too-big.csv", { type: "text/csv" })
    );
    const overRes = await portalThreadsPOST(
      makeMultipartReq(SLUG_A, "/api/portal/threads", overFd, { clientToken: clientTokenA })
    );
    assert.equal(overRes.status, 413);

    // Client uploads valid .xlsx sheet via multipart FormData
    const uploadFd = new FormData();
    uploadFd.set("action", "UPLOAD");
    uploadFd.set(
      "file",
      new File([new Uint8Array(xlsxBuf)], "client-po.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const uploadRes = await portalThreadsPOST(
      makeMultipartReq(SLUG_A, "/api/portal/threads", uploadFd, { clientToken: clientTokenA })
    );
    assert.equal(uploadRes.status, 201);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.success, true);
    const uploadedAtt = uploadJson.attachments[0];
    assert.equal(uploadedAtt.kind, "spreadsheet");
    assert.equal(uploadedAtt.sizeBytes, xlsxBuf.length);

    // Client posts message with uploaded attachment + SKU/tag metadata
    const sendMsgRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: {
          body: "مرفق جدول الكميات المطلوبة لاعتماده كطلب شراء",
          attachments: [uploadedAtt],
          meta: { skuRef: itemSkuA, actionTag: "إرسال عرض/كشف Excel" },
        },
      })
    );
    assert.equal(sendMsgRes.status, 201);
    const sentMsgJson = await sendMsgRes.json();
    const messageId = sentMsgJson.message.id as string;
    assert.equal(sentMsgJson.message.meta.skuRef, itemSkuA);
    assert.equal(sentMsgJson.message.attachments.length, 1);

    // Staff inbox sees unread count + attachmentsCount before reading
    const inboxRes = await staffThreadsGET(
      makeReq(SLUG_A, "/api/portal-admin/threads", "GET", { staffToken: staffTokenA })
    );
    assert.equal(inboxRes.status, 200);
    const inboxJson = await inboxRes.json();
    assert.ok(inboxJson.threads.length >= 1);
    const generalThread = inboxJson.threads.find((t: { clientAccountId: string }) => t.clientAccountId === clientAccountAId);
    assert.ok(generalThread);
    assert.ok(generalThread.unreadFromClient >= 1);
    assert.ok(generalThread.attachmentsCount >= 1);

    // Staff opens client thread -> marks client messages read & returns attachmentsSummary
    const staffDetailRes = await staffThreadsGET(
      makeReq(SLUG_A, `/api/portal-admin/threads?clientAccountId=${encodeURIComponent(clientAccountAId)}`, "GET", {
        staffToken: staffTokenA,
      })
    );
    assert.equal(staffDetailRes.status, 200);
    const staffDetailJson = await staffDetailRes.json();
    assert.ok(staffDetailJson.attachmentsSummary.length >= 1);
    assert.equal(staffDetailJson.attachmentsSummary[0].name, "client-po.xlsx");

    // Client reloads thread -> sees isReadByPeer === true and zero forbidden cost/margin fields
    const clientThreadRes = await portalThreadsGET(
      makeReq(SLUG_A, "/api/portal/threads", "GET", { clientToken: clientTokenA })
    );
    assert.equal(clientThreadRes.status, 200);
    const clientThreadJson = await clientThreadRes.json();
    assert.equal(findForbiddenKeys(clientThreadJson).length, 0);
    const foundClientMsg = clientThreadJson.messages.find((m: { id: string }) => m.id === messageId);
    assert.ok(foundClientMsg);
    assert.equal(foundClientMsg.isReadByPeer, true);

    // Cross-tenant staff (SLUG_B) cannot preview or import SLUG_A attachment
    const crossPreviewRes = await staffThreadsPOST(
      makeReq(SLUG_B, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenB,
        body: {
          action: "PREVIEW_SPREADSHEET_IMPORT",
          messageId,
          attachmentUrl: uploadedAtt.url,
          importTarget: "ORDER",
        },
      })
    );
    assert.ok(crossPreviewRes.status === 403 || crossPreviewRes.status === 404);

    // Staff previews spreadsheet import -> returns sell price (4200), zero cost/margin keys
    const previewRes = await staffThreadsPOST(
      makeReq(SLUG_A, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "PREVIEW_SPREADSHEET_IMPORT",
          messageId,
          attachmentUrl: uploadedAtt.url,
          importTarget: "ORDER",
        },
      })
    );
    assert.equal(previewRes.status, 200);
    const previewJson = await previewRes.json();
    assert.equal(findForbiddenKeys(previewJson).length, 0);
    assert.equal(previewJson.preview.validRowsCount, 1);
    assert.equal(previewJson.preview.estimatedTotal, 12600);
    assert.equal(previewJson.preview.rows[0].itemId, itemIdA);
    assert.equal(previewJson.preview.rows[0].unitPrice, 4200);

    // Staff commits spreadsheet import into UNDER_REVIEW CREQ order
    const commitOrderRes = await staffThreadsPOST(
      makeReq(SLUG_A, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "COMMIT_SPREADSHEET_IMPORT",
          messageId,
          attachmentUrl: uploadedAtt.url,
          importTarget: "ORDER",
          orderMode: "UNDER_REVIEW",
        },
      })
    );
    assert.equal(commitOrderRes.status, 201);
    const commitOrderJson = await commitOrderRes.json();
    assert.equal(findForbiddenKeys(commitOrderJson).length, 0);
    assert.ok(commitOrderJson.order.requestNumber.startsWith("CREQ-"));
    assert.equal(commitOrderJson.order.lifecycleStatus, "under_review");
    assert.equal(commitOrderJson.order.totalEstimated, 12600);
    const createdOrderId = commitOrderJson.order.id as string;

    // Staff can also create a DRAFT order from spreadsheet
    const commitDraftRes = await staffThreadsPOST(
      makeReq(SLUG_A, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "COMMIT_SPREADSHEET_IMPORT",
          messageId,
          attachmentUrl: uploadedAtt.url,
          importTarget: "ORDER",
          orderMode: "DRAFT",
        },
      })
    );
    assert.equal(commitDraftRes.status, 201);
    const commitDraftJson = await commitDraftRes.json();
    assert.equal(commitDraftJson.order.lifecycleStatus, "draft");

    // Transition first CREQ order to delivered (including line confirmedQty/deliveredQty) so we can import a RETURN sheet against it
    await runWithTenant(TENANT_A, async () => {
      await prisma.clientGoodsRequest.update({
        where: { id: createdOrderId },
        data: { status: "COMPLETED", lifecycleStatus: "delivered", deliveredAt: new Date() },
      });
      await prisma.clientGoodsRequestLine.updateMany({
        where: { requestId: createdOrderId },
        data: { confirmedQty: 3, deliveredQty: 3 },
      });
    });

    // Attach CSV return sheet onto the delivered order thread & commit direct RETURN import
    const retCsvBuf = Buffer.from(
      `SKU,اسم الصنف,الكمية,الوحدة,سعر الوحدة,ملاحظات\n${itemSkuA},أرز بسمتي فاخر 10 كجم,1,كيس,4200,تالف جزئي\n`,
      "utf8"
    );
    const retFd = new FormData();
    retFd.set("action", "UPLOAD");
    retFd.set("requestId", createdOrderId);
    retFd.set("file", new File([new Uint8Array(retCsvBuf)], "return-lines.csv", { type: "text/csv" }));
    const retUploadRes = await portalThreadsPOST(
      makeMultipartReq(SLUG_A, "/api/portal/threads", retFd, { clientToken: clientTokenA })
    );
    assert.equal(retUploadRes.status, 201);
    const retUploadJson = await retUploadRes.json();

    const retUploadedAtt = retUploadJson.attachments[0];

    const retMsgRes = await portalThreadsPOST(
      makeReq(SLUG_A, "/api/portal/threads", "POST", {
        clientToken: clientTokenA,
        body: {
          requestId: createdOrderId,
          body: "مرفق كشف مرتجع CSV",
          attachments: [retUploadedAtt],
        },
      })
    );
    assert.equal(retMsgRes.status, 201);
    const retMsgJson = await retMsgRes.json();

    const commitRetRes = await staffThreadsPOST(
      makeReq(SLUG_A, "/api/portal-admin/threads", "POST", {
        staffToken: staffTokenA,
        body: {
          action: "COMMIT_SPREADSHEET_IMPORT",
          messageId: retMsgJson.message.id,
          attachmentUrl: retUploadedAtt.url,
          importTarget: "RETURN",
          requestId: createdOrderId,
          reasonCode: "DAMAGED_IN_TRANSIT",
          settlementPreference: "billing_deduction",
        },
      })
    );
    assert.equal(commitRetRes.status, 201);
    const commitRetJson = await commitRetRes.json();
    assert.equal(findForbiddenKeys(commitRetJson).length, 0);
    assert.ok(commitRetJson.returnRequest.returnNumber.startsWith("RMA-"));
  });
});
