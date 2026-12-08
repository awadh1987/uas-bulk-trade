import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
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
import { createFiscalYear } from "../src/lib/fiscalYearClosingEngine";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import { createTreasuryAccount } from "../src/lib/accounting/ledgerService";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  POST as catalogPOST,
  GET as catalogGET,
} from "../src/app/api/portal-admin/catalog/route";
import { POST as adminRequestsPOST } from "../src/app/api/portal-admin/requests/route";
import {
  GET as controlGET,
  POST as controlPOST,
} from "../src/app/api/ops/inventory/control/route";
import { POST as importPOST } from "../src/app/api/ops/inventory/import/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_TENANT = `ty_u_${TEST_TAG}`;
const TEST_SLUG = TEST_TENANT.replace(/_/g, "-");
let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  urlPath: string,
  method: string,
  opts: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
    formData?: FormData;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": TEST_TENANT,
    ...(opts.headers || {}),
  };
  if (opts.token) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.token}`;
  }
  if (opts.formData) {
    return new NextRequest(`http://localhost${urlPath}`, {
      method,
      headers,
      body: opts.formData,
    });
  }
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://localhost${urlPath}`, {
    method,
    headers,
    body: bodyText,
  });
}

describe("Trading-YE Unified Plan — Optional Project Delivery, Bulk Actions & CSV Importer", () => {
  let adminToken = "";
  let treasuryId = "";
  let clientAccountId = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-ty-unified-");
    process.env.UAS_DATA_DIR = path.join(TMP_DATA_DIR, "data");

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

    const companyName = "شركة اختبار المنصة الموحدة";
    ensureTenantRegistered(TEST_TENANT, companyName, {
      slug: TEST_SLUG,
      nameAr: companyName,
      nameEn: "Unified Test Co",
    });

    await runWithTenant(TEST_TENANT, async () => {
      await ensure6GenerationCoaHierarchy();
      await ensurePortalSchemaReady(TEST_SLUG);
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        create: {
          id: "default",
          legalNameAr: companyName,
          legalNameEn: "Unified Test Co",
          isConfigured: true,
        },
        update: { legalNameAr: companyName, isConfigured: true },
      });

      const licPayload = {
        license_id: `LIC-TY-${TEST_TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "Unified Test Co",
        tenant_slug: TEST_SLUG,
        tenant_url: `https://${TEST_SLUG}.trading-ye.online`,
        edition: "ENTERPRISE" as const,
        hwid: "*",
        allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
        max_branches: 5,
        max_lan_seats: 10,
        max_users: 7,
        per_user_devices: { windows: 1, android: 1 },
        issued_at: new Date(Date.now() - 60_000).toISOString(),
        expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
      };
      const signature = crypto
        .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
        .toString("base64");
      const signedLic: UasSignedLicense = { ...licPayload, signature };
      saveInstalledLicense(signedLic, TEST_TENANT);

      const fyYear = new Date().getUTCFullYear();
      const fy = await createFiscalYear({
        code: `FY-${fyYear}`,
        nameAr: `السنة المالية ${fyYear}`,
        nameEn: `Fiscal Year ${fyYear}`,
        startDate: `${fyYear}-01-01`,
        endDate: `${fyYear}-12-31`,
      });
      await ensurePeriodsForYear(fyYear, fy.id);
      const periods = await prisma.accountingPeriod.findMany({ where: { fiscalYearId: fy.id } });
      for (const p of periods) {
        await updateAccountingPeriodStatus({ periodId: p.id, status: "OPEN", actorRole: "SUPER_ADMIN" });
      }

      const admin = await prisma.user.create({
        data: {
          username: `ty_admin_${TEST_TAG}`,
          name: "مدير التشغيل",
          fullName: "Trading Admin",
          email: `ty_admin_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("Unified@2026"),
          role: "SUPER_ADMIN",
          department: "المبيعات",
          active: true,
          isActive: true,
        },
      });
      adminToken = issueSessionToken({
        userId: admin.id,
        userRole: "SUPER_ADMIN",
        tenantId: TEST_TENANT,
      });

      const treas = await createTreasuryAccount({
        nameAr: "الصندوق الرئيسي للاختبار",
        nameEn: "Test Treasury",
        type: "VAULT",
        currency: "YER",
        openingBalance: 100000,
      });
      treasuryId = treas.treasury.id;

      const client = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: TEST_SLUG,
          fullName: "عميل تسليم بدون مشروع",
          phone: "777123456",
          email: `client_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("Client@1234"),
          status: "ACTIVE",
        },
      });
      clientAccountId = client.id;
    });
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    const schemaName = resolveTenantSchemaName(TEST_TENANT);
    try {
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
    } catch {
      // ignore
    }
    unregisterTenant(TEST_TENANT);
    await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: TEST_TENANT } }).catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});
    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("Phase 1: completes HANDOVER and post-delivery AMEND without any active project", async () => {
    let requestId = "";
    await runWithTenant(TEST_TENANT, async () => {
      // Explicitly ensure ZERO projects exist in this tenant
      await prisma.project.deleteMany({});
      const projCount = await prisma.project.count();
      assert.equal(projCount, 0);

      const req = await prisma.clientGoodsRequest.create({
        data: {
          tenantSlug: TEST_SLUG,
          requestNumber: `REQ-NOPRJ-${TEST_TAG.slice(-6)}`,
          clientAccountId,
          status: "PENDING_REVIEW",
          pickupType: "WAREHOUSE",
          pickupLocation: "المستودع الرئيسي",
          totalEstimated: 15000,
          totalConfirmed: 15000,
          currency: "YER",
          lines: {
            create: [
              {
                lineOrder: 1,
                itemTitle: "أرز بسمتي 5 كجم",
                requestedQty: 3,
                confirmedQty: 3,
                unitCode: "BAG",
                unitLabel: "كيس",
                unitPrice: 5000,
                lineTotal: 15000,
              },
            ],
          },
        },
      });
      requestId = req.id;
    });

    const handoverRes = await adminRequestsPOST(
      makeReq("/api/portal-admin/requests", "POST", {
        token: adminToken,
        body: {
          requestId,
          action: "HANDOVER",
          treasuryId,
          immediatePaidAmount: 5000,
        },
      })
    );
    const handoverJson = await handoverRes.json();
    assert.equal(handoverRes.status, 200, `Expected 200 on HANDOVER without project, got ${handoverRes.status}: ${JSON.stringify(handoverJson)}`);
    assert.equal(handoverJson.success, true);
    assert.equal(handoverJson.request.status, "COMPLETED");
    assert.ok(handoverJson.request.linkedInvoiceId);
    assert.ok(handoverJson.request.linkedSaleId);

    // Post-handover AMEND without any project must also succeed
    await runWithTenant(TEST_TENANT, async () => {
      const reqRow = await prisma.clientGoodsRequest.findUniqueOrThrow({
        where: { id: requestId },
        include: { lines: true },
      });
      assert.equal(reqRow.projectId, null);

      const invRow = await prisma.salesInvoice.findUniqueOrThrow({
        where: { id: reqRow.linkedInvoiceId! },
      });
      assert.equal(invRow.projectId, null);
      assert.equal(Number(invRow.totalAmount), 15000);
      assert.equal(Number(invRow.paidAmount), 5000);
      assert.equal(Number(invRow.balanceDue), 10000);

      const saleRow = await prisma.saleTransaction.findUniqueOrThrow({
        where: { id: reqRow.linkedSaleId! },
      });
      assert.equal(saleRow.projectId, null);
    });

    const reqLines = await runWithTenant(TEST_TENANT, () =>
      prisma.clientGoodsRequestLine.findMany({ where: { requestId } })
    );
    const amendRes = await adminRequestsPOST(
      makeReq("/api/portal-admin/requests", "POST", {
        token: adminToken,
        body: {
          requestId,
          action: "AMEND",
          treasuryId,
          immediatePaidAmount: 8000,
          lines: [
            {
              id: reqLines[0].id,
              itemTitle: "أرز بسمتي 5 كجم",
              confirmedQty: 4,
              unitCode: "BAG",
              unitLabel: "كيس",
              unitPrice: 5000,
            },
          ],
        },
      })
    );
    const amendJson = await amendRes.json();
    assert.equal(amendRes.status, 200, `Expected 200 on post-handover AMEND without project: ${JSON.stringify(amendJson)}`);
    assert.equal(amendJson.request.totalConfirmed, 20000);
  });

  it("Phase 2: supports bulk catalog unpublish/publish, bulk availability, bulk request workflow, and bulk inventory control", async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await catalogPOST(
        makeReq("/api/portal-admin/catalog", "POST", {
          token: adminToken,
          body: {
            action: "UPSERT",
            titleAr: `صنف اختباري ${i}`,
            unitPrice: 1000 * i,
            isPublished: true,
          },
        })
      );
      const data = await res.json();
      assert.equal(res.status, 200);
      ids.push(data.item.id);
    }

    // Bulk Unpublish first two
    const unpubRes = await catalogPOST(
      makeReq("/api/portal-admin/catalog", "POST", {
        token: adminToken,
        body: { action: "UNPUBLISH", ids: ids.slice(0, 2), requireIds: true },
      })
    );
    assert.equal(unpubRes.status, 200);
    const unpubJson = await unpubRes.json();
    assert.equal(unpubJson.updatedCount, 2);

    // Verify 2 unpublished and 1 still published
    const boardRes1 = await catalogGET(makeReq("/api/portal-admin/catalog", "GET", { token: adminToken }));
    const board1 = await boardRes1.json();
    const map1 = new Map<string, boolean>(
      (board1.items as Array<{ id: string; isPublished: boolean }>).map((x) => [x.id, x.isPublished])
    );
    assert.equal(map1.get(ids[0]), false);
    assert.equal(map1.get(ids[1]), false);
    assert.equal(map1.get(ids[2]), true);

    // Bulk Publish selected
    const pubRes = await catalogPOST(
      makeReq("/api/portal-admin/catalog", "POST", {
        token: adminToken,
        body: { action: "PUBLISH", ids: ids.slice(0, 2), requireIds: true },
      })
    );
    assert.equal(pubRes.status, 200);
    assert.equal((await pubRes.json()).updatedCount, 2);

    // Bulk Availability
    const availRes = await catalogPOST(
      makeReq("/api/portal-admin/catalog", "POST", {
        token: adminToken,
        body: { action: "BULK_SET_AVAILABILITY", ids, availabilityStatus: "LIMITED" },
      })
    );
    assert.equal(availRes.status, 200);
    assert.equal((await availRes.json()).updatedCount, 3);

    // Bulk Delete one
    const delRes = await catalogPOST(
      makeReq("/api/portal-admin/catalog", "POST", {
        token: adminToken,
        body: { action: "BULK_DELETE", ids: [ids[2]] },
      })
    );
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deletedCount, 1);

    // Bulk Requests Workflow (CONFIRM + HANDOVER across 2 requests)
    const reqIds: string[] = [];
    await runWithTenant(TEST_TENANT, async () => {
      for (let i = 1; i <= 2; i++) {
        const r = await prisma.clientGoodsRequest.create({
          data: {
            tenantSlug: TEST_SLUG,
            requestNumber: `REQ-BULK-${i}-${TEST_TAG.slice(-4)}`,
            clientAccountId,
            status: "PENDING_REVIEW",
            pickupLocation: "السوق",
            totalEstimated: 2000 * i,
            totalConfirmed: 2000 * i,
            lines: {
              create: [
                {
                  lineOrder: 1,
                  itemTitle: `سلعة جملة ${i}`,
                  requestedQty: 2,
                  confirmedQty: 2,
                  unitCode: "CARTON",
                  unitLabel: "كرتون",
                  unitPrice: 1000 * i,
                  lineTotal: 2000 * i,
                },
              ],
            },
          },
        });
        reqIds.push(r.id);
      }
    });

    const bulkConfirmRes = await adminRequestsPOST(
      makeReq("/api/portal-admin/requests", "POST", {
        token: adminToken,
        body: { action: "BULK_WORKFLOW", workflowAction: "CONFIRM", requestIds: reqIds },
      })
    );
    assert.equal(bulkConfirmRes.status, 200);
    assert.equal((await bulkConfirmRes.json()).processedCount, 2);

    const bulkHandoverRes = await adminRequestsPOST(
      makeReq("/api/portal-admin/requests", "POST", {
        token: adminToken,
        body: { action: "BULK_WORKFLOW", workflowAction: "HANDOVER", requestIds: reqIds, treasuryId },
      })
    );
    assert.equal(bulkHandoverRes.status, 200);
    assert.equal((await bulkHandoverRes.json()).processedCount, 2);
  });

  it("Phase 3: parses Arabic UTF-8 BOM CSV files (arabic_food_inventory-v2 & v1 formats) accurately on DRY_RUN and COMMIT", async () => {
    const csvV2 = [
      "\uFEFFرمز_الصنف,الباركود,اسم_الصنف,التصنيف,وحدة_القياس,سعر_الشراء,سعر_البيع_تجزئة,سعر_البيع_جملة,الكمية_المتوفرة,الحد_الأدنى_للمخزون,تاريخ_الإنتاج,تاريخ_الانتهاء,الشركة_المنتجة,بلد_المنشأ",
      `FOOD-1001-${TEST_TAG.slice(-4)},6281001000011,أرز بسمتي أبيض 5 كجم,الحبوب والأرز,كيس,18,24,21,120,20,2026-09-15,2028-09-14,شركة المحاصيل الذهبية,الهند`,
      `FOOD-1002-${TEST_TAG.slice(-4)},6281001000028,أرز مصري أبيض 5 كجم,الحبوب والأرز,كيس,"14.5","19.5",17,150,25,2026-10-01,2028-04-01,شركة النيل للحبوب,مصر`,
      `FOOD-1003-${TEST_TAG.slice(-4)},6281001000035,أرز مزة هندي 10 كجم,الحبوب والأرز,كيس,٣٤,٤٥,٣٩.٥,80,15,2026-08-20,2028-08-19,مؤسسة الغذاء المتكامل,الهند`,
    ].join("\n");

    const formDry = new FormData();
    formDry.append("file", new File([Buffer.from(csvV2, "utf8")], "arabic_food_inventory-v2.csv", { type: "text/csv" }));
    formDry.append("mode", "DRY_RUN");

    const dryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", { token: adminToken, formData: formDry })
    );
    const dryJson = await dryRes.json();
    assert.equal(dryRes.status, 200, `Dry-run failed: ${JSON.stringify(dryJson)}`);
    assert.equal(dryJson.totalRows, 3);
    assert.equal(dryJson.validCount, 3);
    assert.equal(dryJson.invalidCount, 0);
    assert.equal(dryJson.previewValidRows[0].bulkUnitPrice, 21);
    assert.equal(dryJson.previewValidRows[0].partialUnitPrice, 24);
    assert.equal(dryJson.previewValidRows[0].purchasePrice, 18);
    assert.equal(dryJson.previewValidRows[2].bulkUnitPrice, 39.5);
    assert.equal(dryJson.previewValidRows[2].partialUnitPrice, 45);
    assert.equal(dryJson.previewValidRows[2].purchasePrice, 34);

    // Strict Atomic Commit via multipart CSV upload
    const formCommit = new FormData();
    formCommit.append("file", new File([Buffer.from(csvV2, "utf8")], "arabic_food_inventory-v2.csv", { type: "text/csv" }));
    formCommit.append("mode", "COMMIT");
    formCommit.append("commitValidOnly", "false");

    const commitRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `csv-v2-${TEST_TAG}` },
        formData: formCommit,
      })
    );
    const commitJson = await commitRes.json();
    assert.equal(commitRes.status, 201, `Commit failed: ${JSON.stringify(commitJson)}`);
    assert.equal(commitJson.committedCount, 3);

    // Verify persisted items, prices, countryOfOrigin, and Bulk Control action
    const committedIds = await runWithTenant(TEST_TENANT, async () => {
      const items = await prisma.inventoryItem.findMany({
        where: { sku: { startsWith: "FOOD-100" } },
        orderBy: { sku: "asc" },
      });
      assert.equal(items.length, 3);
      assert.equal(Number(items[0].wholesalePrice), 21);
      assert.equal(Number(items[0].retailPrice), 24);
      assert.equal(Number(items[0].purchasePrice), 18);
      assert.equal(items[0].countryOfOrigin, "الهند");
      assert.equal(Number(items[2].wholesalePrice), 39.5);
      return items.map((i) => i.id);
    });

    // Bulk Publish imported inventory items to Client Portal via control API
    const bulkPubCtrl = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BULK_CONTROL_ACTION",
          bulkOp: "PUBLISH_PORTAL",
          itemIds: committedIds,
        },
      })
    );
    assert.equal(bulkPubCtrl.status, 200);
    assert.equal((await bulkPubCtrl.json()).updatedCount, 3);

    // Verify v1 single-price format (`سعر_التكلفة` + `سعر_البيع`) also passes DRY_RUN with 0 errors
    const csvV1 = [
      "رمز_الصنف,الباركود,اسم_الصنف,التصنيف,وحدة_القياس,سعر_التكلفة,سعر_البيع,الكمية_المتوفرة,الحد_الأدنى_للمخزون,المورد",
      `FOOD-V1-${TEST_TAG.slice(-4)},6281001000099,عدس أحمر مجروش 1 كجم,الحبوب,كيس,10,15,50,10,شركة المحاصيل الذهبية`,
    ].join("\n");
    const v1DryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: { mode: "DRY_RUN", fileName: "arabic_food_inventory.csv", csvText: csvV1 },
      })
    );
    const v1DryJson = await v1DryRes.json();
    assert.equal(v1DryRes.status, 200);
    assert.equal(v1DryJson.validCount, 1);
    assert.equal(v1DryJson.invalidCount, 0);
    assert.equal(v1DryJson.previewValidRows[0].bulkUnitPrice, 15);
    assert.equal(v1DryJson.previewValidRows[0].partialUnitPrice, 15);
    assert.equal(v1DryJson.previewValidRows[0].purchasePrice, 10);
  });

  it("Phase 4: parses 90-row arabic_food_inventory-v3.csv, enforces genuine zero/negative price validation, and cleans up batches cleanly", async () => {
    const v3Header =
      "\uFEFFرمز_الصنف,الباركود,اسم_الصنف,التصنيف,وحدة_القياس,سعر_الشراء_ريال_يمني,سعر_البيع_تجزئة_ريال_يمني,سعر_البيع_جملة_ريال_يمني,الكمية_المتوفرة,الحد_الأدنى_للمخزون,تاريخ_الإنتاج,تاريخ_الانتهاء,الشركة_المنتجة,بلد_المنشأ";
    const v3Rows: string[] = [
      "FOOD-1001,6291001000001,أرز بسمتي أبيض 5 كجم,الحبوب والأرز,كيس,3800,4500,4150,120,20,2026-09-15,2028-09-14,شركة المحاصيل الذهبية,الهند",
    ];
    for (let i = 2; i <= 90; i++) {
      const sku = `FOOD-${1000 + i}`;
      const bc = `629100100${String(i).padStart(4, "0")}`;
      const buy = 500 + i * 20;
      const bulk = buy + 200;
      const retail = bulk + 250;
      v3Rows.push(
        `${sku},${bc},صنف غذائي عربي رقم ${i},الحبوب والأرز,كيس,${buy},${retail},${bulk},50,10,2026-09-15,2028-09-14,شركة المحاصيل الذهبية,اليمن`
      );
    }
    const csvV3 = [v3Header, ...v3Rows].join("\n");

    // 1. Dry-Run 90-row arabic_food_inventory-v3.csv via multipart File upload
    const formDryV3 = new FormData();
    formDryV3.append(
      "file",
      new File([Buffer.from(csvV3, "utf8")], "arabic_food_inventory-v3.csv", { type: "text/csv" })
    );
    formDryV3.append("mode", "DRY_RUN");

    const dryV3Res = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", { token: adminToken, formData: formDryV3 })
    );
    const dryV3Json = await dryV3Res.json();
    assert.equal(dryV3Res.status, 200, `v3 DRY_RUN failed: ${JSON.stringify(dryV3Json)}`);
    assert.equal(dryV3Json.totalRows, 90);
    assert.equal(dryV3Json.validCount, 90);
    assert.equal(dryV3Json.invalidCount, 0);
    assert.equal(dryV3Json.previewValidRows[0].sku, "FOOD-1001");
    assert.equal(dryV3Json.previewValidRows[0].bulkUnitPrice, 4150);
    assert.equal(dryV3Json.previewValidRows[0].partialUnitPrice, 4500);
    assert.equal(dryV3Json.previewValidRows[0].purchasePrice, 3800);
    assert.equal(dryV3Json.previewValidRows[0].productionDate, "2026-09-15");
    assert.equal(dryV3Json.previewValidRows[0].expiryDate, "2028-09-14");

    // 2. Genuine zero / negative / empty prices MUST still fail validation
    const invalidV3 = [
      v3Header,
      "FOOD-BAD-1,6299001000001,صنف بسعر جملة صفر,الحبوب,كيس,3000,3500,0,10,2,2026-09-15,2028-09-14,شركة,اليمن",
      "FOOD-BAD-2,6299001000002,صنف بسعر تجزئة سالب,الحبوب,كيس,3000,-5,3200,10,2,2026-09-15,2028-09-14,شركة,اليمن",
      "FOOD-BAD-3,6299001000003,صنف بدون أسعار بيع,الحبوب,كيس,3000,,,10,2,2026-09-15,2028-09-14,شركة,اليمن",
    ].join("\n");
    const invalidDryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: { mode: "DRY_RUN", fileName: "arabic_food_inventory-v3-invalid.csv", csvText: invalidV3 },
      })
    );
    const invalidDryJson = await invalidDryRes.json();
    assert.equal(invalidDryRes.status, 200);
    assert.equal(invalidDryJson.validCount, 0);
    assert.equal(invalidDryJson.invalidCount, 3);
    assert.ok(invalidDryJson.errors[0].codes.includes("INVALID_BULK_PRICE"));
    assert.ok(invalidDryJson.errors[1].codes.includes("INVALID_PARTIAL_PRICE"));
    assert.ok(invalidDryJson.errors[2].codes.includes("INVALID_BULK_PRICE"));
    assert.ok(invalidDryJson.errors[2].codes.includes("INVALID_PARTIAL_PRICE"));

    // 3. English currency-qualified & semicolon-delimited CSV
    const semiEnCsv = [
      "sku;nameAr;wholesale_price_yer;retail_price (YER);purchase_price_yer",
      `EN-SEMI-${TEST_TAG.slice(-4)};شاي سيلاني فاخر;4200;4800;3600`,
    ].join("\n");
    const semiDryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: { mode: "DRY_RUN", fileName: "english-semi-yer.csv", csvText: semiEnCsv },
      })
    );
    const semiDryJson = await semiDryRes.json();
    assert.equal(semiDryRes.status, 200);
    assert.equal(semiDryJson.validCount, 1);
    assert.equal(semiDryJson.invalidCount, 0);
    assert.equal(semiDryJson.previewValidRows[0].bulkUnitPrice, 4200);
    assert.equal(semiDryJson.previewValidRows[0].partialUnitPrice, 4800);
    assert.equal(semiDryJson.previewValidRows[0].purchasePrice, 3600);

    // 4. COMMIT all 90 rows of v3 (creates opening stock + IMP-OPEN-* JEs), link 1 item to a portal request,
    //    then run CLEANUP_IMPORT_BATCH (حذف الدفعة) -> 89 permanently deleted, 1 archived
    const formCommitV3 = new FormData();
    formCommitV3.append(
      "file",
      new File([Buffer.from(csvV3, "utf8")], "arabic_food_inventory-v3.csv", { type: "text/csv" })
    );
    formCommitV3.append("mode", "COMMIT");
    formCommitV3.append("commitValidOnly", "false");

    const commitV3Res = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `csv-v3-commit-${TEST_TAG}` },
        formData: formCommitV3,
      })
    );
    const commitV3Json = await commitV3Res.json();
    assert.equal(commitV3Res.status, 201, `v3 COMMIT failed: ${JSON.stringify(commitV3Json)}`);
    assert.equal(commitV3Json.committedCount, 90);
    const v3BatchId = commitV3Json.batchId as string;

    // Attach 1 ClientGoodsRequestLine to FOOD-1001 only (leaving FOOD-1002..FOOD-1090 untouched)
    await runWithTenant(TEST_TENANT, async () => {
      const food1001 = await prisma.inventoryItem.findUniqueOrThrow({ where: { sku: "FOOD-1001" } });
      await prisma.clientGoodsRequest.create({
        data: {
          tenantSlug: TEST_SLUG,
          requestNumber: `REQ-REF-${TEST_TAG.slice(-6)}`,
          clientAccountId,
          status: "PENDING_REVIEW",
          pickupLocation: "المستودع الرئيسي",
          totalEstimated: 4150,
          totalConfirmed: 4150,
          lines: {
            create: [
              {
                lineOrder: 1,
                itemId: food1001.id,
                itemTitle: food1001.nameAr,
                requestedQty: 1,
                confirmedQty: 1,
                unitCode: "BAG",
                unitLabel: "كيس",
                unitPrice: 4150,
                lineTotal: 4150,
              },
            ],
          },
        },
      });
    });

    const cleanupRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "CLEANUP_IMPORT_BATCH",
          batchId: v3BatchId,
          referencedPolicy: "ARCHIVE",
        },
      })
    );
    const cleanupJson = await cleanupRes.json();
    assert.equal(cleanupRes.status, 200, `Batch cleanup failed: ${JSON.stringify(cleanupJson)}`);
    assert.equal(cleanupJson.permanentlyDeletedCount, 89);
    assert.equal(cleanupJson.archivedCount, 1);

    // Control GET must no longer expose the cleaned-up batch in importBatches
    const ctrlAfterClean = await controlGET(makeReq("/api/ops/inventory/control", "GET", { token: adminToken }));
    assert.equal(ctrlAfterClean.status, 200);
    const ctrlAfterJson = await ctrlAfterClean.json();
    assert.equal(
      (ctrlAfterJson.importBatches as Array<{ id: string }>).some((b) => b.id === v3BatchId),
      false,
      "Cleaned-up batch should be removed from active importBatches list"
    );

    // Portal Admin Catalog GET hides archived FOOD-1001 by default, but shows it when includeArchived=true
    const catDefaultRes = await catalogGET(makeReq("/api/portal-admin/catalog", "GET", { token: adminToken }));
    assert.equal(catDefaultRes.status, 200);
    const catDefaultJson = await catDefaultRes.json();
    assert.equal(
      (catDefaultJson.items as Array<{ sku?: string | null }>).some((i) => i.sku === "FOOD-1001"),
      false,
      "Archived item should be hidden by default in Portal Admin Catalog"
    );

    const catIncArchRes = await catalogGET(
      makeReq("/api/portal-admin/catalog?includeArchived=true", "GET", { token: adminToken })
    );
    assert.equal(catIncArchRes.status, 200);
    const catIncArchJson = await catIncArchRes.json();
    assert.equal(
      (catIncArchJson.items as Array<{ sku?: string | null }>).some((i) => i.sku === "FOOD-1001"),
      true,
      "Archived item should still be returned when includeArchived=true"
    );

    // Re-importing FOOD-1001 with duplicatePolicy=UPDATE must reactivate it cleanly (archivedAt = null)
    const reimportCsv = [
      v3Header,
      "FOOD-1001,6291001000001,أرز بسمتي أبيض 5 كجم,الحبوب والأرز,كيس,3900,4600,4250,75,20,2026-09-15,2028-09-14,شركة المحاصيل الذهبية,الهند",
    ].join("\n");
    const reimportRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `csv-v3-reimport-${TEST_TAG}` },
        body: {
          mode: "COMMIT",
          duplicatePolicy: "UPDATE",
          fileName: "reimport-food-1001.csv",
          csvText: reimportCsv,
        },
      })
    );
    assert.equal(reimportRes.status, 201);

    await runWithTenant(TEST_TENANT, async () => {
      const reactivated = await prisma.inventoryItem.findUniqueOrThrow({ where: { sku: "FOOD-1001" } });
      assert.equal(reactivated.status, "ACTIVE");
      assert.equal(reactivated.isActive, true);
      assert.equal(reactivated.archivedAt, null);
      assert.equal(Number(reactivated.wholesalePrice), 4250);
      assert.equal(Number(reactivated.retailPrice), 4600);
    });
  });
});
