import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as XLSX from "xlsx";
import type { Prisma } from "@prisma/client";
import {
  computeGrnVarianceSummary,
  evaluateExpiryStatus,
  formatStorageLocationPath,
  parseBatchCodesList,
  parseFlexibleDateToYmd,
  sortLotsForFefoPick,
} from "../src/lib/multiUnitInventoryEngine";
import {
  parseCatalogImportInput,
  validateCatalogImportRows,
} from "../src/lib/catalog/catalogImportEngine";
import {
  MAX_ITEM_IMAGE_BYTES,
  decodeItemImageDataUrl,
  isValidSafeItemImageUrl,
  readItemImageFile,
  saveItemImageFile,
  validateItemImageUpload,
} from "../src/lib/itemImageAssets";
import { serializePortalCatalogItem } from "../src/lib/clientPortal/portalTradeService";
import { sanitizeClientCatalogBoardItem } from "../src/lib/clientPortal/catalogBoard";

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);
const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

describe("Warehouse Location, FEFO Batch/Expiry, GRN Variance, Resilient Import & Thumbnails", () => {
  const prevDataDir = process.env.UAS_DATA_DIR;
  let tmpDir: string | null = null;

  after(() => {
    if (prevDataDir === undefined) {
      delete process.env.UAS_DATA_DIR;
    } else {
      process.env.UAS_DATA_DIR = prevDataDir;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("formats hierarchical storage location paths without blank separators", () => {
    assert.equal(
      formatStorageLocationPath({
        warehouseName: "المستودع الرئيسي",
        whZone: "قسم A",
        zoneLocation: "رف 3",
        zoneBin: "B-02",
      }),
      "المستودع الرئيسي → قسم A → رف 3 → B-02"
    );
    assert.equal(
      formatStorageLocationPath({
        warehouseName: "فرع عدن",
        whZone: "",
        zoneLocation: null,
        zoneBin: "C-10",
      }),
      "فرع عدن → C-10"
    );
  });

  it("evaluates expiry status and sorts open lots via FEFO then FIFO", () => {
    const ref = new Date("2026-06-01T00:00:00.000Z");
    assert.equal(evaluateExpiryStatus("2026-05-15", { referenceDate: ref }).status, "EXPIRED");
    assert.equal(evaluateExpiryStatus("2026-06-20", { referenceDate: ref }).status, "NEAR_EXPIRY");
    assert.equal(evaluateExpiryStatus("2026-12-31", { referenceDate: ref }).status, "FRESH");
    assert.equal(evaluateExpiryStatus(null, { referenceDate: ref }).status, "NO_EXPIRY");

    const sorted = sortLotsForFefoPick(
      [
        { id: "already-expired", expiresAt: "2026-05-15", receivedDate: new Date("2026-01-01") },
        { id: "no-exp-old", expiresAt: null, receivedDate: new Date("2026-01-01") },
        { id: "exp-later", expiresAt: "2026-11-01", receivedDate: new Date("2026-02-01") },
        { id: "exp-soonest", expiresAt: "2026-07-01", receivedDate: new Date("2026-04-01") },
        { id: "no-exp-newer", expiresAt: null, receivedDate: new Date("2026-03-01") },
      ],
      { referenceDate: ref }
    );
    assert.deepEqual(
      sorted.map((x) => x.id),
      ["exp-soonest", "exp-later", "no-exp-old", "no-exp-newer"]
    );
  });

  it("computes PO -> GRN -> VendorBill three-way quantity variance accurately", () => {
    const matched = computeGrnVarianceSummary({
      orderedTotalQty: 100,
      receivedTotalQty: 100,
      invoicedTotalQty: 100,
    });
    assert.equal(matched.hasVariance, false);
    assert.equal(matched.varianceStatus, "MATCHED");

    const shortGrn = computeGrnVarianceSummary({
      orderedTotalQty: 100,
      receivedTotalQty: 85,
      invoicedTotalQty: 85,
    });
    assert.equal(shortGrn.hasVariance, true);
    assert.equal(shortGrn.qtyVariance, -15);
    assert.equal(shortGrn.varianceStatus, "SHORT");

    const overGrn = computeGrnVarianceSummary({
      orderedTotalQty: 50,
      receivedTotalQty: 56,
    });
    assert.equal(overGrn.hasVariance, true);
    assert.equal(overGrn.qtyVariance, 6);
    assert.equal(overGrn.varianceStatus, "OVER");

    const invMismatch = computeGrnVarianceSummary({
      orderedTotalQty: 50,
      receivedTotalQty: 50,
      invoicedTotalQty: 55,
    });
    assert.equal(invMismatch.hasVariance, true);
    assert.equal(invMismatch.invoiceVariance, 5);
    assert.equal(invMismatch.varianceStatus, "UNMATCHED_INVOICE");
  });

  it("parses flexible dates, Arabic numerals, and comma/range batch lists", () => {
    assert.equal(parseFlexibleDateToYmd("25/12/2026"), "2026-12-25");
    assert.equal(parseFlexibleDateToYmd("25-02-2027"), "2027-02-25");
    assert.equal(parseFlexibleDateToYmd("02/2027", { endOfMonthForMonthOnly: true }), "2027-02-28");
    assert.equal(parseFlexibleDateToYmd("٢٠٢٦-٠٩-١٥"), "2026-09-15");
    assert.equal(parseFlexibleDateToYmd(46023), "2026-01-01"); // Excel serial
    assert.equal(parseFlexibleDateToYmd("not-a-date"), null);

    assert.deepEqual(parseBatchCodesList("LOT-2026-01"), ["LOT-2026-01"]);
    assert.deepEqual(parseBatchCodesList("B-01..B-03, LOT-9"), ["B-01", "B-02", "B-03", "LOT-9"]);
    assert.deepEqual(parseBatchCodesList("١٠١-١٠٣"), ["101", "102", "103"]);
  });

  it("resiliently parses messy Excel sheets with banner rows, shifted blank columns, blank rows, and Arabic numbers", async () => {
    const aoa: unknown[][] = [
      [], // Leading blank row
      ["", "تقرير كتالوج المورد - نسخة التجربة"], // Banner row shifted
      ["", "sku", "nameAr", "baseUnit", "bulkUnitPrice", "partialUnitPrice", "openingQtyBase", "expiryDate", "wh_zone", "zone_location", "zone_bin", "batch_codes", "image_url"],
      ["", "RSL-001", "زيت طبخ نقي 5 لتر", "حبة", "١٢٥٠", "1300", "20", "28/02/2027", "قسم الزيوت", "ممر B", "B-01", "OIL-101..OIL-102", "/api/public/item-image/test/oil.png"],
      ["", "", "", "", "", "", "", "", "", "", "", "", ""], // Empty row to skip
      ["", "RSL-002", "حليب مجفف 400 جم", "حبة", "900", "950", "10", "03/2027", "قسم الألبان", "رف 1", "A-04", "MLK-1, MLK-2", ""],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "MessySheet");
    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const parsed = parseCatalogImportInput({ buffer });
    assert.equal(parsed.fileFormat, "XLSX");
    assert.equal(parsed.rawRows.length, 2);

    const stubTx = {
      inventoryItem: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    const validation = await validateCatalogImportRows(stubTx, {
      tenantSlug: "default",
      rawRows: parsed.rawRows,
      detectedMapping: parsed.detectedMapping,
    });

    assert.equal(validation.invalidRows.length, 0);
    assert.equal(validation.validRows.length, 2);
    assert.equal(validation.validRows[0].bulkUnitPrice, 1250);
    assert.equal(validation.validRows[0].expiryDate, "2027-02-28");
    assert.equal(validation.validRows[0].whZone, "قسم الزيوت");
    assert.equal(validation.validRows[0].zoneLocation, "ممر B");
    assert.equal(validation.validRows[0].zoneBin, "B-01");
    assert.deepEqual(validation.validRows[0].batchCodes, ["OIL-101", "OIL-102"]);
    assert.equal(validation.validRows[0].imageUrl, "/api/public/item-image/test/oil.png");
    assert.equal(validation.validRows[1].expiryDate, "2027-03-31");
  });

  it("validates item image magic bytes, rejects spoofed/oversized payloads, and persists tenant-scoped assets", () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uas-item-img-"));
    process.env.UAS_DATA_DIR = tmpDir;

    assert.equal(validateItemImageUpload({ buffer: VALID_PNG_BYTES, mimeType: "image/png" }).ok, true);
    assert.equal(validateItemImageUpload({ buffer: VALID_JPEG_BYTES, mimeType: "image/jpeg" }).ok, true);
    assert.equal(validateItemImageUpload({ buffer: VALID_WEBP_BYTES, mimeType: "image/webp" }).ok, true);

    const svgSpoof = validateItemImageUpload({
      buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
      mimeType: "image/png",
    });
    assert.equal(svgSpoof.ok, false);

    const oversized = validateItemImageUpload({
      buffer: Buffer.alloc(MAX_ITEM_IMAGE_BYTES + 1, 0),
      mimeType: "image/png",
    });
    assert.equal(oversized.ok, false);

    const badDataUrl = decodeItemImageDataUrl(
      `data:image/png;base64,${Buffer.from("NOT_PNG_BYTES_HELLO_WORLD").toString("base64")}`
    );
    assert.equal(badDataUrl, null);

    const saved = saveItemImageFile({
      tenantKey: "demo-tenant",
      scopeKey: "item123",
      buffer: VALID_PNG_BYTES,
      ext: "png",
    });
    assert.ok(saved.imageUrl.startsWith("/api/public/item-image/demo-tenant/"));
    assert.ok(isValidSafeItemImageUrl(saved.imageUrl));
    assert.equal(isValidSafeItemImageUrl("javascript:alert(1)"), null);

    const loaded = readItemImageFile("demo-tenant", saved.filename);
    assert.ok(loaded);
    assert.equal(loaded?.contentType, "image/png");
    assert.equal(Buffer.compare(loaded!.buffer, VALID_PNG_BYTES), 0);

    // Path traversal blocked
    assert.equal(readItemImageFile("demo-tenant", "../secret.png"), null);
  });

  it("exposes item imageUrl on Client Portal catalog/board views without leaking cost or GL fields", () => {
    const portalItem = serializePortalCatalogItem(
      {
        id: "itm_1",
        tenantSlug: "default",
        sku: "ITEM-100",
        barcode: "12345678",
        nameAr: "شاي أحمر فاخر",
        nameEn: "Premium Red Tea",
        brand: "السفير",
        categoryId: "cat_1",
        subCategory: null,
        tagsJson: "[]",
        substituteItemIdsJson: "[]",
        itemType: "STOCKABLE",
        sectorType: "COMMERCIAL",
        grade: null,
        origin: null,
        producerCompany: null,
        countryOfOrigin: null,
        productionDate: null,
        expiryDate: "2027-06-01",
        trackBatchOrLot: true,
        trackExpiry: true,
        imageUrl: "/api/public/item-image/default/tea.jpg",
        mediaGalleryJson: "[]",
        shortVideoUrl: null,
        videoPosterUrl: null,
        videoDurationSec: null,
        whZone: "Z1",
        zoneLocation: "R1",
        zoneBin: "B1",
        status: "ACTIVE",
        baseUnitId: "uom_1",
        defaultWarehouseId: "wh_1",
        purchasePrice: 500 as unknown as Prisma.Decimal,
        dispatchCost: 50 as unknown as Prisma.Decimal,
        taxRate: 0 as unknown as Prisma.Decimal,
        wholesalePrice: 700 as unknown as Prisma.Decimal,
        retailPrice: 750 as unknown as Prisma.Decimal,
        minSellPrice: 650 as unknown as Prisma.Decimal,
        minOrderQty: 1 as unknown as Prisma.Decimal,
        stepQty: 1 as unknown as Prisma.Decimal,
        allowBulk: true,
        allowPartial: true,
        minStockAlert: 2 as unknown as Prisma.Decimal,
        maxStockLevel: 0 as unknown as Prisma.Decimal,
        inventoryAccountId: "acc_inv",
        cogsAccountId: "acc_cogs",
        revenueAccountId: "acc_rev",
        isActive: true,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        baseUnit: { id: "uom_1", code: "PCS", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true, isCustom: false, createdAt: new Date() },
        category: { id: "cat_1", code: "TEA", nameAr: "مشروبات", nameEn: "Beverages", parentId: null, isCustom: false, createdAt: new Date() },
        conversions: [],
        balances: [
          {
            id: "bal_1",
            tenantSlug: "default",
            itemId: "itm_1",
            warehouseId: "wh_1",
            qtyOnHandBase: 25 as unknown as Prisma.Decimal,
            onHandBaseQty: 25 as unknown as Prisma.Decimal,
            reservedBaseQty: 5 as unknown as Prisma.Decimal,
            outboundStagedBaseQty: 0 as unknown as Prisma.Decimal,
            availableBaseQty: 20 as unknown as Prisma.Decimal,
            avgUnitCostBase: 510 as unknown as Prisma.Decimal,
            whZone: "Z1",
            zoneLocation: "R1",
            zoneBin: "B1",
            updatedAt: new Date(),
          },
        ],
        optionGroups: [],
        variants: [],
        specialOffers: [],
      },
      null
    );

    assert.equal(portalItem.imageUrl, "/api/public/item-image/default/tea.jpg");
    const serializedStr = JSON.stringify(portalItem);
    assert.equal(serializedStr.includes("purchasePrice"), false);
    assert.equal(serializedStr.includes("dispatchCost"), false);
    assert.equal(serializedStr.includes("avgUnitCostBase"), false);
    assert.equal(serializedStr.includes("inventoryAccountId"), false);
    assert.equal(serializedStr.includes("cogsAccountId"), false);
    assert.equal(serializedStr.includes("revenueAccountId"), false);

    const boardView = sanitizeClientCatalogBoardItem({
      id: "brd_1",
      titleAr: "شاي أحمر فاخر",
      gradeLabel: "درجة أولى",
      categoryLabel: "مشروبات",
      unitCode: "PCS",
      unitLabel: "حبة",
      unitPrice: 700,
      currency: "YER",
      availabilityStatus: "AVAILABLE",
      freshnessLabel: "متوفر",
      displayOrder: 1,
      imageUrl: "/api/public/item-image/default/tea.jpg",
    });
    assert.equal(boardView.imageUrl, "/api/public/item-image/default/tea.jpg");
  });
});
