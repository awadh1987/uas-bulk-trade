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
import { POST as controlPOST } from "../src/app/api/ops/inventory/control/route";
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
});
