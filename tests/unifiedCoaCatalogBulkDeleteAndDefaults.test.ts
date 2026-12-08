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
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  ensureCommercialTenantDefaults,
  invalidateCommercialTenantDefaultsCache,
} from "../src/lib/tenant/commercialBootstrapDefaults";
import { GET as coaGET } from "../src/app/api/accounting/coa/route";
import { GET as costCentersGET } from "../src/app/api/accounting/cost-centers/route";
import { GET as treasuryGET } from "../src/app/api/treasury/route";
import {
  GET as controlGET,
  POST as controlPOST,
} from "../src/app/api/ops/inventory/control/route";
import { POST as itemsPOST } from "../src/app/api/inventory/items/route";
import { POST as importPOST } from "../src/app/api/ops/inventory/import/route";
import {
  GET as catalogGET,
  POST as catalogPOST,
} from "../src/app/api/portal-admin/catalog/route";
import { POST as salesPOST } from "../src/app/api/sales/route";
import { POST as poPOST } from "../src/app/api/procurement/pos/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_TENANT = `ty_uc_${TEST_TAG}`;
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

describe("COA Self-Healing, Zero Custom Data Entry Defaults, Unified Catalogue & Bulk Delete", () => {
  let adminToken = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-ty-unified-coa-");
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

    const companyName = "شركة النسيجي للاختبار الشامل";
    ensureTenantRegistered(TEST_TENANT, companyName, {
      slug: TEST_SLUG,
      nameAr: companyName,
      nameEn: "Unified COA & Catalog Test Co",
    });

    await runWithTenant(TEST_TENANT, async () => {
      await ensurePortalSchemaReady(TEST_SLUG);

      // Simulate broken blank_coa state (5 Gen-1 roots ONLY, 0 Treasuries, 0 FiscalYear)
      await prisma.account.createMany({
        data: [
          { code: "100000", nameAr: "الأصول", nameEn: "ASSETS", level: 1, type: "ASSET", isPosting: false },
          { code: "200000", nameAr: "الالتزامات", nameEn: "LIABILITIES", level: 1, type: "LIABILITY", isPosting: false },
          { code: "300000", nameAr: "حقوق الملكية", nameEn: "EQUITY", level: 1, type: "EQUITY", isPosting: false },
          { code: "400000", nameAr: "الإيرادات", nameEn: "REVENUE", level: 1, type: "REVENUE", isPosting: false },
          { code: "500000", nameAr: "المصروفات", nameEn: "EXPENSES", level: 1, type: "EXPENSE", isPosting: false },
        ],
        skipDuplicates: true,
      });

      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        create: {
          id: "default",
          legalNameAr: companyName,
          legalNameEn: "Unified COA & Catalog Test Co",
          isConfigured: true,
        },
        update: { legalNameAr: companyName, isConfigured: true },
      });

      const licPayload = {
        license_id: `LIC-UC-${TEST_TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "Unified COA & Catalog Test Co",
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

      const admin = await prisma.user.create({
        data: {
          username: `uc_admin_${TEST_TAG}`,
          name: "مدير التشغيل الموحد",
          fullName: "Unified Admin",
          email: `uc_admin_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("Unified@2026"),
          role: "SUPER_ADMIN",
          department: "الإدارة المالية",
          active: true,
          isActive: true,
        },
      });
      adminToken = issueSessionToken({
        userId: admin.id,
        userRole: "SUPER_ADMIN",
        tenantId: TEST_TENANT,
      });
    });
  });

  after(async () => {
    mock.restoreAll();
    invalidateCommercialTenantDefaultsCache();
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

  it("1. Self-heals 5-root blank_coa state & seeds Zero Custom Data Entry commercial defaults", async () => {
    const coaRes = await coaGET(makeReq("/api/accounting/coa", "GET", { token: adminToken }));
    assert.equal(coaRes.status, 200);
    const coaJson = await coaRes.json();
    assert.ok(Array.isArray(coaJson.tree) && coaJson.tree.length >= 5, "Expected 5 Gen-1 roots in COA tree");
    assert.ok(Array.isArray(coaJson.flat) && coaJson.flat.length >= 100, "Expected full 6-gen COA (>100 accounts)");

    const ccRes = await costCentersGET(
      makeReq("/api/accounting/cost-centers", "GET", { token: adminToken })
    );
    assert.equal(ccRes.status, 200);
    const ccJson = await ccRes.json();
    assert.ok(Array.isArray(ccJson.costCenters) && ccJson.costCenters.length >= 5);

    const trsRes = await treasuryGET(makeReq("/api/treasury", "GET", { token: adminToken }));
    assert.equal(trsRes.status, 200);
    const trsJson = await trsRes.json();
    assert.equal(trsJson.treasuries.length, 7, "Expected 7 pre-seeded cash/bank/wallet treasuries");

    await runWithTenant(TEST_TENANT, async () => {
      const [whCount, uomCount, catCount, fyCount, periodCount, taxCount, currCount] = await Promise.all([
        prisma.warehouse.count(),
        prisma.unitOfMeasure.count(),
        prisma.itemCategory.count(),
        prisma.fiscalYear.count({ where: { status: "OPEN" } }),
        prisma.accountingPeriod.count({ where: { status: "OPEN" } }),
        prisma.taxCode.count(),
        prisma.currency.count(),
      ]);
      assert.ok(whCount >= 2, "Expected WH-MAIN and WH-DIST");
      assert.ok(uomCount >= 12, "Expected all DEFAULT_UOMS");
      assert.ok(catCount >= 8, "Expected all DEFAULT_CATEGORIES");
      assert.ok(fyCount >= 1, "Expected open fiscal year");
      assert.equal(periodCount, 12, "Expected 12 open accounting periods");
      assert.ok(taxCount >= 3, "Expected default tax codes");
      assert.ok(currCount >= 3, "Expected YER, SAR, USD currencies");

      // Idempotency check
      await ensureCommercialTenantDefaults(prisma, { tenantSlug: TEST_SLUG, force: true });
      assert.equal(await prisma.treasuryAccount.count(), 7);
    });
  });

  it("2. Enforces Unified Catalogue sync, duplicate SKU/barcode rejection, Bulk Delete (ARCHIVE/SKIP) & project-less sales/PO", async () => {
    const sku1 = `UNI-A-${TEST_TAG.slice(-4)}`;
    const bc1 = `6299001${TEST_TAG.slice(-5)}`;
    const unitBc1 = `6299002${TEST_TAG.slice(-5)}`;

    // Create multi-unit item via Inventory Control
    const createRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_ITEM_FULL",
          duplicatePolicy: "REJECT",
          sku: sku1,
          barcode: bc1,
          nameAr: "شاي أحمر ممتاز 24 عبوة",
          wholesalePrice: 400,
          retailPrice: 450,
          openingQtyBase: 10,
          units: [
            {
              unitCode: "CARTON",
              unitName: "كرتون 24",
              multiplierToBase: 24,
              barcode: unitBc1,
              bulkUnitPrice: 9000,
              allowBulk: true,
            },
          ],
        },
      })
    );
    const createJson = await createRes.json();
    assert.equal(createRes.status, 201, `Create failed: ${JSON.stringify(createJson)}`);
    const item1Id = createJson.item.id as string;

    // Verify auto-created StockBalance bucket & synced draft PortalCatalogBoardItem
    await runWithTenant(TEST_TENANT, async () => {
      const sb = await prisma.stockBalance.findFirst({ where: { itemId: item1Id } });
      assert.ok(sb, "Expected default StockBalance row created on item creation");
      const board = await prisma.portalCatalogBoardItem.findFirst({ where: { inventoryItemId: item1Id } });
      assert.ok(board, "Expected PortalCatalogBoardItem synced on item creation");
      assert.equal(board.isPublished, false);
    });

    // Reject duplicate SKU on manual create
    const dupSkuRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_ITEM_FULL",
          duplicatePolicy: "REJECT",
          sku: sku1,
          nameAr: "صنف مكرر SKU",
        },
      })
    );
    assert.equal(dupSkuRes.status, 409);

    // Reject duplicate barcode (both base barcode & unit tier barcode)
    const dupBcRes = await itemsPOST(
      makeReq("/api/inventory/items", "POST", {
        token: adminToken,
        body: {
          sku: `UNI-B-${TEST_TAG.slice(-4)}`,
          barcode: unitBc1,
          nameAr: "صنف مكرر باركود الوحدة",
        },
      })
    );
    assert.equal(dupBcRes.status, 409);

    // Create commercial item from Portal Admin Catalog without inventoryItemId -> auto-creates backing InventoryItem + StockBalance
    const portalItemRes = await catalogPOST(
      makeReq("/api/portal-admin/catalog", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT",
          titleAr: "زيت طعام نقي 1.5 لتر",
          sectorType: "COMMERCIAL",
          unitCode: "CARTON",
          unitLabel: "كرتون 12",
          unitPrice: 12000,
          partialUnitPrice: 1100,
          multiplierToBase: 12,
          isPublished: true,
        },
      })
    );
    const portalItemJson = await portalItemRes.json();
    assert.equal(portalItemRes.status, 200);
    const item2Id = portalItemJson.item.inventoryItemId as string;
    const board2Id = portalItemJson.item.id as string;
    assert.ok(item2Id, "Portal-created commercial item must link to an authoritative InventoryItem");

    // Verify DRY_RUN CSV import catches DB barcode collision (unitBc1)
    const dupCsv = [
      "sku,barcode,nameAr,baseUnit,bulkUnitPrice,partialUnitPrice",
      `CSV-DUP-${TEST_TAG.slice(-4)},${bc1},صنف متعارض بالباركود,حبة,500,600`,
      `CSV-OK1-${TEST_TAG.slice(-4)},6299888${TEST_TAG.slice(-4)},سكر أبيض ناعم 10 كجم,كيس,8500,900`,
    ].join("\n");
    const dryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: { mode: "DRY_RUN", fileName: "dup-check.csv", csvText: dupCsv },
      })
    );
    const dryJson = await dryRes.json();
    assert.equal(dryRes.status, 200);
    assert.equal(dryJson.validCount, 1);
    assert.equal(dryJson.invalidCount, 1);
    assert.ok(dryJson.errors[0].codes.includes("DUPLICATE_BARCODE_DB"));

    // Commit a valid 2-item CSV batch
    const validCsv = [
      "sku,barcode,nameAr,baseUnit,bulkUnitPrice,partialUnitPrice",
      `CSV-C1-${TEST_TAG.slice(-4)},6299771${TEST_TAG.slice(-4)},مكرونة إيطالية 400 جم,حبة,350,400`,
      `CSV-C2-${TEST_TAG.slice(-4)},6299772${TEST_TAG.slice(-4)},صلصة طماطم مركزة,حبة,250,300`,
    ].join("\n");
    const commitRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `uc-imp-${TEST_TAG}` },
        body: { mode: "COMMIT", fileName: "valid-batch.csv", csvText: validCsv },
      })
    );
    const commitJson = await commitRes.json();
    assert.equal(commitRes.status, 201);
    const batchId = commitJson.batchId as string;

    // Post a direct project-less sale referencing item1Id + a project-less PO referencing item2Id
    const saleRes = await salesPOST(
      makeReq("/api/sales", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `uc-sale-${TEST_TAG}` },
        body: {
          customer: "مؤسسة الأمل التجارية",
          phone: "777555444",
          bundles: 2,
          price: 450,
          credit: 0,
          itemId: item1Id,
        },
      })
    );
    const saleBody = await saleRes.json();
    assert.equal(saleRes.status, 201, `Project-less direct sale must succeed with 0 projects: ${JSON.stringify(saleBody)}`);

    // Ensure vendor exists and test project-less PO
    let vendorId = "";
    await runWithTenant(TEST_TENANT, async () => {
      const acc = await prisma.account.findUniqueOrThrow({ where: { code: "211101" } });
      const v = await prisma.vendor.create({
        data: { code: `VND-${TEST_TAG.slice(-4)}`, nameAr: "مورد تجاري اختباري", nameEn: "Test Vendor", phone: "777000111", accountId: acc.id },
      });
      vendorId = v.id;
    });
    const poRes = await poPOST(
      makeReq("/api/procurement/pos", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": `uc-po-${TEST_TAG}` },
        body: {
          vendorId,
          items: [{ itemId: item2Id, description: "زيت طعام", unit: "كرتون", quantity: 3, unitPrice: 10000 }],
        },
      })
    );
    const poBody = await poRes.json();
    assert.equal(poRes.status, 201, `Project-less PO must auto-resolve default commercial project: ${JSON.stringify(poBody)}`);

    // Unreferenced multi-unit item should be permanently deleted even with ItemUnitConversion rows!
    const unrefSku = `UNI-DEL-${TEST_TAG.slice(-4)}`;
    const unrefRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: unrefSku,
          nameAr: "صنف غير مرتبط للحذف النهائي",
          wholesalePrice: 100,
          retailPrice: 120,
          units: [{ unitCode: "CARTON", unitName: "كرتون", multiplierToBase: 10, bulkUnitPrice: 950 }],
        },
      })
    );
    const unrefId = (await unrefRes.json()).item.id as string;

    // Bulk Delete [unrefId, item1Id (referenced by SalesInvoiceItem)] with ARCHIVE policy
    const bulkDelRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BULK_CONTROL_ACTION",
          bulkOp: "BULK_DELETE",
          itemIds: [unrefId, item1Id],
          referencedPolicy: "ARCHIVE",
        },
      })
    );
    const bulkDelJson = await bulkDelRes.json();
    assert.equal(bulkDelRes.status, 200);
    assert.equal(bulkDelJson.permanentlyDeletedCount, 1, "Unreferenced multi-unit item must permanently delete");
    assert.equal(bulkDelJson.archivedCount, 1, "Referenced item must safely archive & unpublish");

    // Clean up entire CSV import batch via CLEANUP_IMPORT_BATCH
    const cleanBatchRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "CLEANUP_IMPORT_BATCH",
          batchId,
          referencedPolicy: "ARCHIVE",
        },
      })
    );
    const cleanBatchJson = await cleanBatchRes.json();
    assert.equal(cleanBatchRes.status, 200);
    assert.equal(cleanBatchJson.permanentlyDeletedCount, 2);

    // Check controlGET and catalogGET stay consistent
    const [ctrlListRes, catListRes] = await Promise.all([
      controlGET(makeReq("/api/ops/inventory/control", "GET", { token: adminToken })),
      catalogGET(makeReq("/api/portal-admin/catalog", "GET", { token: adminToken })),
    ]);
    assert.equal(ctrlListRes.status, 200);
    assert.equal(catListRes.status, 200);

    // Verify item1Id is archived & unpublished while item2Id/board2Id still exist, and unrefId is gone
    await runWithTenant(TEST_TENANT, async () => {
      assert.equal(await prisma.inventoryItem.findUnique({ where: { id: unrefId } }), null);
      const item1 = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item1Id } });
      assert.equal(item1.isActive, false);
      assert.equal(item1.status, "ARCHIVED");
      const b1 = await prisma.portalCatalogBoardItem.findFirst({ where: { inventoryItemId: item1Id } });
      assert.equal(b1?.isPublished, false);
      const b2 = await prisma.portalCatalogBoardItem.findUnique({ where: { id: board2Id } });
      assert.ok(b2?.inventoryItemId === item2Id);
    });
  });
});
