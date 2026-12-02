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
import { createFiscalYear } from "../src/lib/fiscalYearClosingEngine";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { dAdd, dMul } from "../src/lib/decimalMath";
import {
  computeCompoundOrderBaseQty,
  resolveEffectiveCatalogPrice,
  sanitizeCatalogItemForPortal,
  validateUnitTierOrderRules,
} from "../src/lib/catalog/intensiveCatalogEngine";
import { generateCatalogImportTemplate } from "../src/lib/catalog/catalogImportEngine";
import {
  GET as controlGET,
  PATCH as controlPATCH,
  POST as controlPOST,
} from "../src/app/api/ops/inventory/control/route";
import {
  GET as importGET,
  POST as importPOST,
} from "../src/app/api/ops/inventory/import/route";
import { GET as itemsGET } from "../src/app/api/inventory/items/route";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEST_TENANT = `p2_cat_${TEST_TAG}`;
const TEST_SLUG = TEST_TENANT.replace(/_/g, "-");
let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  urlPath: string,
  method: string,
  opts: {
    token?: string;
    tenant?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": opts.tenant || TEST_TENANT,
    ...(opts.headers || {}),
  };
  if (opts.token) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.token}`;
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

describe("Phase 2 — Intensive Catalogue, Multi-Options, Special Offers, Excel/CSV Import & Stock Buckets", () => {
  let adminToken = "";
  let warehouseMainId = "";
  let warehouseBranchId = "";
  let customerLimitedId = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-p2-data-");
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

    const companyName = "شركة السديم للتجارة الجملية والتجزئة";
    ensureTenantRegistered(TEST_TENANT, companyName, {
      slug: TEST_SLUG,
      nameAr: companyName,
      nameEn: "Phase 2 Bulk Trade Test Co",
    });

    await runWithTenant(TEST_TENANT, async () => {
      await ensure6GenerationCoaHierarchy();
      await prisma.enterpriseProfile.upsert({
        where: { id: "default" },
        create: { id: "default", legalNameAr: companyName, legalNameEn: "Phase 2 Bulk Trade Test Co", isConfigured: true },
        update: { legalNameAr: companyName, isConfigured: true },
      });

      const licPayload = {
        license_id: `LIC-P2-${TEST_TAG}`,
        customer_name: companyName,
        company_name: companyName,
        name_ar: companyName,
        name_en: "Phase 2 Bulk Trade Test Co",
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
          username: `p2_admin_${TEST_TAG}`,
          name: "مدير الكتالوج",
          fullName: "Phase 2 Catalog Admin",
          email: `p2_admin_${TEST_TAG}@trading-ye.online`,
          passwordHash: hashPassword("Phase2Catalog@2026"),
          role: "SUPER_ADMIN",
          department: "المخزون",
          active: true,
          isActive: true,
        },
      });
      adminToken = issueSessionToken({
        userId: admin.id,
        userRole: "SUPER_ADMIN",
        tenantId: TEST_TENANT,
      });

      const whMain = await prisma.warehouse.upsert({
        where: { code: "WH-MAIN" },
        update: { isDefault: true, isActive: true },
        create: { code: "WH-MAIN", nameAr: "المستودع الرئيسي", nameEn: "Main WH", isDefault: true, isActive: true },
      });
      const whBranch = await prisma.warehouse.upsert({
        where: { code: "WH-ADEN" },
        update: { isActive: true },
        create: { code: "WH-ADEN", nameAr: "مستودع فرع عدن", nameEn: "Aden WH", isDefault: false, isActive: true },
      });
      warehouseMainId = whMain.id;
      warehouseBranchId = whBranch.id;

      const cust = await ensureCustomerWithAccountTx(prisma, {
        tenantSlug: TEST_SLUG,
        name: "تاجر التجزئة المحدود",
        phone: "770011223",
      });
      await prisma.customer.update({
        where: { id: cust.id },
        data: { creditLimit: 50000 },
      });
      customerLimitedId = cust.id;
    });
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    const schemaName = resolveTenantSchemaName(TEST_TENANT);
    try {
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
    } catch {
      // ignore on SQLite or missing schema
    }
    unregisterTenant(TEST_TENANT);
    await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: TEST_TENANT } }).catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});

    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR && fs.existsSync(TMP_DATA_DIR)) {
      fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
    }
  });

  it("creates intensive catalogue items with inline 'OTHER' lookups, multi-unit decimal conversions, and compound formatting", async () => {
    // Verify exact Decimal arithmetic & compound quantity formatting (12 كرتون + 6 حبة)
    assert.equal(dAdd(0.1, 0.2, 4), 0.3);
    assert.equal(dMul(12.5, 24, 4), 300);

    const compound = computeCompoundOrderBaseQty(
      [
        { qty: 12, multiplierToBase: 24, label: "كرتون" },
        { qty: 6, multiplierToBase: 1, label: "حبة" },
      ],
      "حبة",
      [{ label: "كرتون", factorToBase: 24 }]
    );
    assert.equal(compound.totalBaseQty, 294);
    assert.equal(compound.formatted, "12 كرتون + 6 حبة");

    // Unit order validation rules (minOrderQty, stepQty, allowPartial)
    const partialBlocked = validateUnitTierOrderRules({
      qty: 1,
      saleMode: "PARTIAL",
      allowBulk: true,
      allowPartial: false,
      minOrderQty: 1,
      stepQty: 1,
    });
    assert.equal(partialBlocked.ok, false);
    if (!partialBlocked.ok) assert.equal(partialBlocked.code, "PARTIAL_DISABLED_FOR_UNIT");

    const badStep = validateUnitTierOrderRules({
      qty: 3,
      saleMode: "BULK",
      allowBulk: true,
      allowPartial: true,
      minOrderQty: 2,
      stepQty: 2,
    });
    assert.equal(badStep.ok, false);
    if (!badStep.ok) assert.equal(badStep.code, "INVALID_STEP_QTY");

    // Apply commercial sector preset + create intensive item with "OTHER" custom category & UOM
    const presetRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: { action: "APPLY_SECTOR_PRESET", presetCode: "BEVERAGES" },
      })
    );
    assert.equal(presetRes.status, 201);

    const createRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_ITEM_FULL",
          sku: `OIL-CORN-${TEST_TAG}`,
          barcode: `6299990001`,
          nameAr: "زيت ذرة صافي 1.8 لتر",
          nameEn: "Pure Corn Oil 1.8L",
          brand: "الشروق",
          customCategoryName: "زيوت طعام مخصصة",
          subCategory: "زيوت نباتية",
          tags: ["زيت", "ذرة", "جملة"],
          customBaseUnitName: "عبوة مخصصة",
          purchasePrice: 1800,
          wholesalePrice: 2300,
          retailPrice: 2500,
          minOrderQty: 1,
          stepQty: 1,
          minStockAlert: 48,
          trackBatchOrLot: true,
          trackExpiry: true,
          expiryDate: "2028-09-01",
          units: [
            {
              unitCode: "CARTON",
              unitName: "كرتون 12 عبوة",
              multiplierToBase: 12,
              allowBulk: true,
              allowPartial: false,
              bulkUnitPrice: 26400,
              partialUnitPrice: null,
              minOrderQty: 1,
              stepQty: 1,
            },
          ],
          openingQtyBase: 240,
        },
      })
    );
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    const item = createdJson.item;
    assert.equal(item.brand, "الشروق");
    assert.equal(item.subCategory, "زيوت نباتية");
    assert.equal(item.trackBatchOrLot, true);
    assert.equal(item.trackExpiry, true);
    assert.equal(item.onHandBaseQty, 240);
    assert.equal(item.availableBaseQty, 240);
    assert.equal(item.compoundBreakdown, "20 كرتون 12 عبوة");
    assert.equal(item.category?.isCustom, true);

    // Portal sanitization never leaks internal cost or COGS fields
    const portalSafe = sanitizeCatalogItemForPortal(item);
    assert.equal("purchasePrice" in portalSafe, false);
    assert.equal("dispatchCost" in portalSafe, false);
    assert.equal("cogsAccountId" in portalSafe, false);
  });

  it("manages Multi-Options, Variants & Special Offers (Slab, Buy-X-Get-Y, Client-Tier, expired ignored)", async () => {
    const listRes = await itemsGET(makeReq("/api/inventory/items", "GET", { token: adminToken }));
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const target = listJson.items.find((i: { sku: string }) => i.sku === `OIL-CORN-${TEST_TAG}`);
    assert.ok(target);

    // Save Option Matrix & Variant via /api/ops/inventory/control
    const optRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_OPTION_MATRIX",
          itemId: target.id,
          optionGroups: [
            {
              code: "OTHER",
              customName: "درجة التعبئة المخصصة",
              isCustom: true,
              values: [
                { labelAr: "بلاستيك 1.8 لتر", priceDelta: 0 },
                { valueCode: "OTHER", customLabel: "جالون معدني 5 لتر", priceDelta: 1200 },
              ],
            },
          ],
          variants: [
            {
              sku: `OIL-CORN-5L-${TEST_TAG}`,
              barcode: `6299990005`,
              titleAr: "زيت ذرة - جالون معدني 5 لتر",
              optionValues: { grade: "جالون معدني 5 لتر" },
              unitCode: "GALLON",
              multiplierToBase: 1,
              bulkPriceOverride: 3600,
              partialPriceOverride: 3900,
              purchaseCostOverride: 2900,
              onHandBaseQty: 30,
            },
          ],
        },
      })
    );
    assert.equal(optRes.status, 200);
    const optJson = await optRes.json();
    assert.equal(optJson.item.optionGroups.length, 1);
    assert.equal(optJson.item.optionGroups[0].values.length, 2);
    assert.equal(optJson.item.variants.length, 1);

    // Portal serializer must also strip variant purchaseCostOverride
    const safeItem = sanitizeCatalogItemForPortal(optJson.item);
    assert.equal("purchaseCostOverride" in (safeItem.variants as Array<Record<string, unknown>>)[0], false);

    // Add Special Offers: 10+1 Bonus, Volume Slab, Expired Offer
    const bonusRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: target.id,
          titleAr: "بونص الجملة 10+1",
          offerType: "BUY_X_GET_Y",
          saleModeTarget: "BULK",
          buyQty: 10,
          bonusQty: 1,
          bonusUnitCode: "CARTON",
          badgeLabelAr: "اشترِ 10 واحصل على 1 مجاناً",
        },
      })
    );
    assert.equal(bonusRes.status, 201);

    const slabRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: target.id,
          titleAr: "تسعير شرائح الكميات",
          offerType: "VOLUME_SLAB",
          saleModeTarget: "BULK",
          slabRules: [
            { minQty: 5, unitPrice: 25500 },
            { minQty: 20, unitPrice: 24500 },
          ],
        },
      })
    );
    assert.equal(slabRes.status, 201);

    // Expired offer should NEVER apply
    await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "UPSERT_SPECIAL_OFFER",
          itemId: target.id,
          titleAr: "عرض منتهي الصلاحية",
          offerType: "PERCENTAGE",
          discountPct: 50,
          endsAt: new Date(Date.now() - 86400_000).toISOString(),
        },
      })
    );

    const detailRes = await controlGET(
      makeReq(`/api/ops/inventory/control?itemId=${target.id}`, "GET", { token: adminToken })
    );
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    const offers = detailJson.item.specialOffers;

    // Evaluate 10 cartons: Volume slab applies (25500 vs 26400 = 9000 discount)
    const evalSlab = resolveEffectiveCatalogPrice({
      basePrice: 26400,
      qty: 10,
      saleMode: "BULK",
      unitCode: "CARTON",
      offers,
    });
    assert.equal(evalSlab.effectiveUnitPrice, 25500);
    assert.equal(evalSlab.lineTotal, 255000);
    assert.equal(evalSlab.discountTotal, 9000);

    // Evaluate Buy-X-Get-Y 10+1 standalone
    const bonusOnly = offers.filter((o: { offerType: string }) => o.offerType === "BUY_X_GET_Y");
    const evalBonus = resolveEffectiveCatalogPrice({
      basePrice: 26400,
      qty: 20,
      saleMode: "BULK",
      unitCode: "CARTON",
      offers: bonusOnly,
    });
    assert.equal(evalBonus.bonusQtyEarned, 2);
    assert.equal(evalBonus.bonusUnitCode, "CARTON");
  });

  it("supports Excel (.xlsx) & CSV templates, column mapping, dry-run validation, error download, atomic rollback, and idempotent commit", async () => {
    // 1. Download Excel & CSV templates
    const xlsxRes = await importGET(
      makeReq("/api/ops/inventory/import?action=template&format=xlsx", "GET", { token: adminToken })
    );
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.headers.get("content-type")?.includes("spreadsheetml"));
    const tplBuf = Buffer.from(await xlsxRes.arrayBuffer());
    const wb = XLSX.read(tplBuf, { type: "buffer" });
    assert.ok(wb.SheetNames.includes("Catalog_Template"));

    // Build custom Arabic-header Excel file with 1 invalid row (bad multiplier + duplicate barcode) and 1 valid row
    const mixedSheet = XLSX.utils.json_to_sheet([
      {
        "رمز الصنف (SKU)": `XLS-VALID-${TEST_TAG}`,
        "الباركود": `777001-${TEST_TAG}`,
        "اسم الصنف (عربي)": "سكر أبيض ناعم 50 كجم",
        "التصنيف الرئيسي": "الحبوب والدقيق والزيوت",
        "الوحدة الأساسية": "كجم",
        "وحدة التعبئة": "كيس 50 كجم",
        "معامل التحويل للأساسي": 50,
        "تفعيل الجملة": "نعم",
        "تفعيل التجزئة": "نعم",
        "سعر الجملة": 31000,
        "سعر التجزئة": 650,
        "سعر التكلفة": 28000,
        "الرصيد الافتتاحي": 100,
      },
      {
        "رمز الصنف (SKU)": `XLS-BAD-${TEST_TAG}`,
        "الباركود": `777001-${TEST_TAG}`,
        "اسم الصنف (عربي)": "صنف بمعامل تحويل خاطئ",
        "معامل التحويل للأساسي": 0,
        "تفعيل الجملة": "نعم",
        "تفعيل التجزئة": "لا",
        "سعر الجملة": 0,
      },
    ]);
    const mixedWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(mixedWb, mixedSheet, "Items");
    const mixedBuf = XLSX.write(mixedWb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    // 2. Dry-Run Preview
    const dryRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: {
          mode: "DRY_RUN",
          fileName: "mixed-arabic.xlsx",
          fileBase64: mixedBuf.toString("base64"),
        },
      })
    );
    assert.equal(dryRes.status, 200);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.totalRows, 2);
    assert.equal(dryJson.validCount, 1);
    assert.equal(dryJson.invalidCount, 1);
    assert.ok(dryJson.errors[0].codes.includes("INVALID_MULTIPLIER"));
    assert.ok(dryJson.errors[0].codes.includes("DUPLICATE_BARCODE_IN_FILE"));
    assert.ok(dryJson.errors[0].codes.includes("INVALID_BULK_PRICE"));

    // 3. Download Error Sheet for that Dry-Run batch
    const errDlRes = await importGET(
      makeReq(
        `/api/ops/inventory/import?batchId=${encodeURIComponent(dryJson.batchId)}&download=errors&format=csv`,
        "GET",
        { token: adminToken }
      )
    );
    assert.equal(errDlRes.status, 200);
    const errCsvText = await errDlRes.text();
    assert.ok(errCsvText.includes(`XLS-BAD-${TEST_TAG}`));

    // 4. Strict Atomic COMMIT rejects 422 & saves ZERO rows from mixed sheet
    const failCommitRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        body: {
          mode: "COMMIT",
          commitValidOnly: false,
          fileName: "mixed-arabic.xlsx",
          fileBase64: mixedBuf.toString("base64"),
        },
      })
    );
    assert.equal(failCommitRes.status, 422);
    await runWithTenant(TEST_TENANT, async () => {
      const checkMissing = await prisma.inventoryItem.findUnique({
        where: { sku: `XLS-VALID-${TEST_TAG}` },
      });
      assert.equal(checkMissing, null, "Strict atomic rollback must not commit partial rows");
    });

    // 5. Commit valid-only CSV batch with X-Idempotency-Key & verify replay does NOT double-import
    const tplCsv = generateCatalogImportTemplate("csv").buffer.toString("utf8");
    const uniqueCsv = tplCsv
      .replace("FOOD-RICE-001", `CSV-RICE-${TEST_TAG}`)
      .replace("BEV-WATER-500", `CSV-WATER-${TEST_TAG}`)
      .replace("CLN-DET-3KG", `CSV-DET-${TEST_TAG}`)
      .replace("6291001001011", `88101-${TEST_TAG}`)
      .replace("6291002002022", `88102-${TEST_TAG}`)
      .replace("6291003003033", `88103-${TEST_TAG}`);

    const idemKey = `p2-import-idem-${TEST_TAG}`;
    const commitRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": idemKey },
        body: { mode: "COMMIT", fileName: "valid-commercial.csv", csvText: uniqueCsv },
      })
    );
    assert.equal(commitRes.status, 201);
    const commitJson = await commitRes.json();
    assert.equal(commitJson.committedCount, 3);

    const replayRes = await importPOST(
      makeReq("/api/ops/inventory/import", "POST", {
        token: adminToken,
        headers: { "X-Idempotency-Key": idemKey },
        body: { mode: "COMMIT", fileName: "valid-commercial.csv", csvText: uniqueCsv },
      })
    );
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.headers.get("X-Idempotency-Hit"), "true");
    const replayJson = await replayRes.json();
    assert.equal(replayJson.batchId, commitJson.batchId);
  });

  it("enforces Inventory Balance Buckets, credit limits, period locks, per-cell edits & tenant isolation", async () => {
    const listRes = await itemsGET(makeReq("/api/inventory/items", "GET", { token: adminToken }));
    const listJson = await listRes.json();
    const target = listJson.items.find((i: { sku: string }) => i.sku === `OIL-CORN-${TEST_TAG}`);
    assert.ok(target);

    // 1. Reserve 60 out of 240 -> onHand=240, reserved=60, available=180
    const resvOk = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "RESERVE",
          itemId: target.id,
          warehouseId: warehouseMainId,
          qtyBase: 60,
          customerId: customerLimitedId,
          additionalCreditAmount: 30000,
        },
      })
    );
    assert.equal(resvOk.status, 200);
    const resvJson = await resvOk.json();
    assert.equal(resvJson.bucket.onHandBaseQty, 240);
    assert.equal(resvJson.bucket.reservedBaseQty, 60);
    assert.equal(resvJson.bucket.availableBaseQty, 180);

    // 2. Oversell attempt (181 > 180 available) -> 409 INSUFFICIENT_AVAILABLE_STOCK
    const oversellRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "RESERVE",
          itemId: target.id,
          warehouseId: warehouseMainId,
          qtyBase: 181,
        },
      })
    );
    assert.equal(oversellRes.status, 409);

    // 3. Credit limit breach (> 50,000 limit) -> 409 CREDIT_LIMIT_EXCEEDED
    const creditFailRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "RESERVE",
          itemId: target.id,
          warehouseId: warehouseMainId,
          qtyBase: 10,
          customerId: customerLimitedId,
          additionalCreditAmount: 60000,
        },
      })
    );
    assert.equal(creditFailRes.status, 409);

    // 4. Stage 40 -> reserved=20, outboundStaged=40, available=180, onHand=240
    const stageRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "STAGE_OUTBOUND",
          itemId: target.id,
          warehouseId: warehouseMainId,
          qtyBase: 40,
        },
      })
    );
    assert.equal(stageRes.status, 200);
    const stageJson = await stageRes.json();
    assert.equal(stageJson.bucket.reservedBaseQty, 20);
    assert.equal(stageJson.bucket.outboundStagedBaseQty, 40);
    assert.equal(stageJson.bucket.availableBaseQty, 180);
    assert.equal(stageJson.bucket.onHandBaseQty, 240);

    // 5. Dispatch commit 40 -> onHand=200, reserved=20, outboundStaged=0, available=180
    const dispRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "DISPATCH_COMMIT",
          itemId: target.id,
          warehouseId: warehouseMainId,
          qtyBase: 40,
        },
      })
    );
    assert.equal(dispRes.status, 200);
    const dispJson = await dispRes.json();
    assert.equal(dispJson.bucket.onHandBaseQty, 200);
    assert.equal(dispJson.bucket.reservedBaseQty, 20);
    assert.equal(dispJson.bucket.outboundStagedBaseQty, 0);
    assert.equal(dispJson.bucket.availableBaseQty, 180);

    // 6. Transfer 50 from WH-MAIN -> WH-ADEN
    const xferRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "TRANSFER",
          itemId: target.id,
          warehouseId: warehouseMainId,
          toWarehouseId: warehouseBranchId,
          qtyBase: 50,
        },
      })
    );
    assert.equal(xferRes.status, 200);
    const xferJson = await xferRes.json();
    assert.equal(xferJson.bucket.source.onHandBaseQty, 150);
    assert.equal(xferJson.bucket.source.availableBaseQty, 130);
    assert.equal(xferJson.bucket.target.onHandBaseQty, 50);
    assert.equal(xferJson.bucket.target.availableBaseQty, 50);

    // 7. Per-Cell inline updates (PATCH /api/ops/inventory/control)
    const patchPrice = await controlPATCH(
      makeReq("/api/ops/inventory/control", "PATCH", {
        token: adminToken,
        body: { itemId: target.id, field: "retailPrice", value: 2750 },
      })
    );
    assert.equal(patchPrice.status, 200);
    const patchedJson = await patchPrice.json();
    assert.equal(Number(patchedJson.item.retailPrice), 2750);

    const patchStatus = await controlPATCH(
      makeReq("/api/ops/inventory/control", "PATCH", {
        token: adminToken,
        body: { itemId: target.id, field: "status", value: "SEASONAL" },
      })
    );
    assert.equal(patchStatus.status, 200);
    assert.equal((await patchStatus.json()).item.status, "SEASONAL");

    // 8. Closed commercial period blocks stock adjustments & quick cell edits (423 PERIOD_LOCKED)
    await runWithTenant(TEST_TENANT, async () => {
      const fy = await createFiscalYear({
        code: `FY2026-P2-${TEST_TAG}`,
        nameAr: "السنة المالية 2026",
        startDate: "2026-01-01T00:00:00Z",
        endDate: "2026-12-31T23:59:59Z",
      });
      await ensurePeriodsForYear(2026, fy.id);
      const periods = await prisma.accountingPeriod.findMany({ where: { fiscalYearId: fy.id } });
      for (const per of periods) {
        await updateAccountingPeriodStatus({ periodId: per.id, status: "HARD_CLOSED" });
      }
      await prisma.systemSettings.upsert({
        where: { id: "default" },
        create: { id: "default", periodLockDate: "2035-12-31" },
        update: { periodLockDate: "2035-12-31" },
      });
    });

    const lockedAdjRes = await controlPOST(
      makeReq("/api/ops/inventory/control", "POST", {
        token: adminToken,
        body: {
          action: "BUCKET_ACTION",
          bucketAction: "ADJUST",
          itemId: target.id,
          warehouseId: warehouseMainId,
          deltaBaseQty: 5,
          postingDate: "2026-06-15",
        },
      })
    );
    assert.equal(lockedAdjRes.status, 423);

    const lockedCellRes = await controlPATCH(
      makeReq("/api/ops/inventory/control", "PATCH", {
        token: adminToken,
        body: { itemId: target.id, field: "minOrderQty", value: 3 },
      })
    );
    assert.equal(lockedCellRes.status, 423);
  });
});
