import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { prisma } from "../src/lib/prisma";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "../src/lib/inventory/defaultSeedHelpers";
import {
  BARCODE_SYMBOLOGIES,
  computeGs1Mod10CheckDigit,
  createScanDebouncer,
  generateBarcodeValue,
  parseGs1Barcode,
  renderBarcodeSvg,
  validateBarcode,
} from "../src/lib/barcode/barcodeEngine";
import {
  canViewBarcodeInternalCost,
  executeScanOperationTx,
  getBarcodeControlOverviewTx,
  issueOrRecodeBarcodeTx,
  lookupBarcodeInTenantTx,
  manageBarcodeAliasTx,
} from "../src/lib/barcode/barcodeAccountingBridge";
import {
  buildEscPosLabels,
  buildPrintableLabelsHtml,
  buildTsplLabels,
  buildZplLabels,
} from "../src/lib/barcode/labelPrinter";
import {
  commitCatalogImportBatchTx,
  generateImportErrorSheet,
  parseCatalogImportInput,
  validateCatalogImportRows,
} from "../src/lib/catalog/catalogImportEngine";
import { bulkDeleteUnifiedCatalogItems } from "../src/lib/catalog/unifiedCatalogService";
import { toDecimalNumber } from "../src/lib/decimalMath";

const TENANT = "default";

describe("Universal Accounting- & Inventory-Connected Barcode Package", () => {
  let actorUserId = "";
  let warehouseId = "";
  let pieceUnitId = "";
  let cartonUnitId = "";

  before(async () => {
    await ensurePortalSchemaReady(TENANT);
    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    assert.ok(user, "Seeded user required in ephemeral test DB");
    actorUserId = user.id;

    const wh = await prisma.warehouse.findFirst({
      where: { isActive: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });
    assert.ok(wh, "Default warehouse required");
    warehouseId = wh.id;

    const piece = await prisma.unitOfMeasure.findUnique({ where: { code: "PIECE" } });
    const carton = await prisma.unitOfMeasure.findUnique({ where: { code: "CARTON" } });
    assert.ok(piece && carton, "Default PIECE and CARTON UOMs required");
    pieceUnitId = piece.id;
    cartonUnitId = carton.id;
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it("validates & generates strict Mod-10 check digits and renders zero-network SVGs for all 7 symbologies", () => {
    assert.equal(computeGs1Mod10CheckDigit("629100100101"), 9);
    assert.equal(validateBarcode("6291001001019", "EAN13").valid, true);
    const badEan = validateBarcode("6291001001018", "EAN13");
    assert.equal(badEan.valid, false);
    assert.equal(badEan.errorCode, "INVALID_CHECK_DIGIT");
    assert.equal(badEan.expectedCheckDigit, 9);

    for (const sym of BARCODE_SYMBOLOGIES) {
      const val = generateBarcodeValue({
        symbology: sym,
        tenantSlug: TENANT,
        sku: "SKU-TEST-01",
        tierCode: "CARTON",
        batchCode: "LOT-2026-A",
        expiresAt: "2028-09-30",
      });
      const v = validateBarcode(val, sym);
      assert.equal(v.valid, true, `Generated ${sym} value (${val}) must validate strictly`);

      const svg = renderBarcodeSvg(val, sym);
      assert.ok(svg.startsWith("<svg ") && svg.endsWith("</svg>"), `SVG for ${sym} must be valid standalone markup`);
      assert.ok(!svg.includes("<image") && !svg.includes("href="), `SVG for ${sym} must have zero external network links`);
      assert.ok(svg.includes("<rect "), `SVG for ${sym} must contain vector bars/modules`);
    }

    // GS1-128 AI parsing + debouncer
    const gs1Val = "]C1(01)06291001001019(17)280600(10)B-402(37)24";
    const parsed = parseGs1Barcode(gs1Val);
    assert.equal(parsed.isGs1, true);
    assert.equal(parsed.gtin14, "06291001001019");
    assert.equal(parsed.ean13, "6291001001019");
    assert.equal(parsed.expiresAt, "2028-06-30");
    assert.equal(parsed.batchCode, "B-402");
    assert.equal(parsed.quantity, 24);

    const deb = createScanDebouncer({ windowMs: 1000, minLength: 4 });
    assert.equal(deb.accept("6291001001019", 1000).accepted, true);
    assert.equal(deb.accept("6291001001019", 1400).accepted, false);
    assert.equal(deb.accept("6291001001019", 2100).accepted, true);
  });

  it("resolves packaging-tier barcodes (كرتون vs حبة), alias disambiguation, FEFO hints, and enforces zero-leakage in client portal", async () => {
    const baseCode = generateBarcodeValue({ symbology: "EAN13", prefix: "291", seed: "TIER-BASE" });
    const cartonCode = generateBarcodeValue({ symbology: "ITF14", prefix: "291", seed: "TIER-CTN" });
    const sharedSupplierAlias = generateBarcodeValue({ symbology: "EAN13", prefix: "292", seed: "SHARED-SUP" });

    const itemA = await prisma.inventoryItem.create({
      data: {
        tenantSlug: TENANT,
        sku: "BC-TIER-WATER-A",
        barcode: baseCode,
        nameAr: "مياه نقية 500 مل (أ)",
        nameEn: "Pure Water 500ml A",
        sectorType: "COMMERCIAL",
        baseUnitId: pieceUnitId,
        defaultWarehouseId: warehouseId,
        purchasePrice: 75,
        wholesalePrice: 100,
        retailPrice: 120,
        whZone: "ZONE-A",
        zoneLocation: "R01",
        zoneBin: "B02",
        trackBatchOrLot: true,
        trackExpiry: true,
      },
    });
    const convCarton = await prisma.itemUnitConversion.create({
      data: {
        itemId: itemA.id,
        unitId: cartonUnitId,
        unitCode: "CARTON",
        unitName: "كرتون 24 حبة",
        factorToBase: 24,
        multiplierToBase: 24,
        barcode: cartonCode,
        bulkUnitPrice: 2300,
        partialUnitPrice: 120,
        allowBulk: true,
        allowPartial: false,
      },
    });

    const itemB = await prisma.inventoryItem.create({
      data: {
        tenantSlug: TENANT,
        sku: "BC-TIER-WATER-A-V2",
        barcode: generateBarcodeValue({ symbology: "EAN13", prefix: "293", seed: "TIER-V2" }),
        nameAr: "مياه نقية 500 مل (نسخة V2)",
        nameEn: "Pure Water 500ml V2",
        sectorType: "COMMERCIAL",
        baseUnitId: pieceUnitId,
        defaultWarehouseId: warehouseId,
        purchasePrice: 78,
        wholesalePrice: 105,
        retailPrice: 125,
      },
    });

    const actor = {
      tenantSlug: TENANT,
      userId: actorUserId,
      userRole: "SUPER_ADMIN",
      userDisplay: "مدير النظام",
    };

    // Add shared supplier alias to both itemA (carton tier) and itemB (v2)
    await prisma.$transaction(async (tx) => {
      await manageBarcodeAliasTx(tx, {
        tenantSlug: TENANT,
        action: "ADD",
        itemId: itemA.id,
        conversionId: convCarton.id,
        barcode: sharedSupplierAlias,
        aliasType: "SUPPLIER",
        note: "باركود المورد للكرتون",
        actor,
      });
      await manageBarcodeAliasTx(tx, {
        tenantSlug: TENANT,
        action: "ADD",
        itemId: itemB.id,
        barcode: sharedSupplierAlias,
        aliasType: "SUPPLIER",
        note: "باركود مورد مشترك مع نسخة V2",
        actor,
      });
    });

    // Scan-to-GRN using the CARTON ITF-14 barcode (qty 2 cartons = 48 base pieces) with balanced GL
    const grnRes = await prisma.$transaction((tx) =>
      executeScanOperationTx(tx, {
        tenantSlug: TENANT,
        mode: "GRN_RECEIVE",
        rawCode: cartonCode,
        warehouseId,
        enteredQty: 2,
        unitCostBase: 75,
        referenceType: "BARCODE_GRN",
        referenceId: "GRN-TEST-001",
        batchCode: "LOT-FEFO-01",
        expiresAt: "2028-04-30",
        whZone: "ZONE-A",
        zoneLocation: "R01",
        zoneBin: "B02",
        postGl: true,
        actor,
      })
    );

    assert.equal(grnRes.chosenMatch?.conversionId, convCarton.id);
    assert.equal(grnRes.multiplierToBase, 24);
    assert.equal(grnRes.baseQty, 48);
    assert.equal(grnRes.stockBucket?.onHandBaseQty, 48);
    assert.equal(grnRes.stockBucket?.availableBaseQty, 48);
    assert.ok(grnRes.journalEntry?.id, "GRN scan must post balanced GL entry");

    const jeLines = await prisma.journalEntryLine.findMany({
      where: { journalEntryId: grnRes.journalEntry!.id },
    });
    const sumDr = jeLines.reduce((s, l) => s + toDecimalNumber(l.debit, 0), 0);
    const sumCr = jeLines.reduce((s, l) => s + toDecimalNumber(l.credit, 0), 0);
    assert.equal(sumDr, 3600);
    assert.equal(sumCr, 3600);

    // Lookup carton tier directly + verify FEFO hint & storage path
    const tierLookup = await prisma.$transaction((tx) =>
      lookupBarcodeInTenantTx(tx, {
        tenantSlug: TENANT,
        rawCode: cartonCode,
        warehouseId,
        context: "PICK_PACK",
        userRole: "SUPER_ADMIN",
      })
    );
    assert.equal(tierLookup.matchKind, "EXACT_SINGLE");
    assert.equal(tierLookup.primaryMatch?.multiplierToBase, 24);
    assert.equal(tierLookup.primaryMatch?.bulkUnitPrice, 2300);
    assert.equal(tierLookup.primaryMatch?.fefoLotHint?.batchCode, "LOT-FEFO-01");
    assert.ok(tierLookup.primaryMatch?.locationPath?.includes("ZONE-A"));
    assert.equal(tierLookup.primaryMatch?.purchasePrice, 75);

    // Zero-leakage check: CLIENT_PORTAL context MUST strip purchasePrice & avgUnitCostBase
    assert.equal(canViewBarcodeInternalCost("SUPER_ADMIN", "CLIENT_PORTAL"), false);
    assert.equal(canViewBarcodeInternalCost("SALES_COLLECTOR", "POS_SALE"), false);
    const portalLookup = await prisma.$transaction((tx) =>
      lookupBarcodeInTenantTx(tx, {
        tenantSlug: TENANT,
        rawCode: cartonCode,
        warehouseId,
        context: "CLIENT_PORTAL",
        userRole: "SUPER_ADMIN",
      })
    );
    assert.equal("purchasePrice" in (portalLookup.primaryMatch || {}), false);
    assert.equal("avgUnitCostBase" in (portalLookup.primaryMatch || {}), false);

    // Multi-match disambiguation check for shared supplier alias
    const ambigLookup = await prisma.$transaction((tx) =>
      lookupBarcodeInTenantTx(tx, {
        tenantSlug: TENANT,
        rawCode: sharedSupplierAlias,
        warehouseId,
        context: "POS_SALE",
        userRole: "SALES_COLLECTOR",
      })
    );
    assert.equal(ambigLookup.matchKind, "AMBIGUOUS");
    assert.equal(ambigLookup.needsDisambiguation, true);
    assert.equal(ambigLookup.matches.length, 2);

    // Scan-to-Pick/Pack (1 carton = 24 base -> staged) & Dispatch/POD (24 base -> dispatched + COGS GL)
    const pickRes = await prisma.$transaction((tx) =>
      executeScanOperationTx(tx, {
        tenantSlug: TENANT,
        mode: "PICK_PACK",
        rawCode: cartonCode,
        warehouseId,
        enteredQty: 1,
        referenceId: "OUT-TEST-001",
        fromUnreserved: true,
        actor,
      })
    );
    assert.equal(pickRes.stockBucket?.outboundStagedBaseQty, 24);
    assert.equal(pickRes.stockBucket?.availableBaseQty, 24);

    const dispRes = await prisma.$transaction((tx) =>
      executeScanOperationTx(tx, {
        tenantSlug: TENANT,
        mode: "DISPATCH_POD",
        rawCode: cartonCode,
        warehouseId,
        enteredQty: 1,
        referenceId: "TRIP-TEST-001",
        postGl: true,
        actor,
      })
    );
    assert.equal(dispRes.stockBucket?.onHandBaseQty, 24);
    assert.equal(dispRes.stockBucket?.outboundStagedBaseQty, 0);
    assert.ok(dispRes.journalEntry?.id, "Dispatch scan must post balanced COGS GL entry");
  });

  it("enforces periodLockDate and records append-only recode audit trail without mutating posted JournalEntry rows", async () => {
    const oldCode = generateBarcodeValue({ symbology: "EAN13", prefix: "294", seed: "RECODE-OLD" });
    const newCode = generateBarcodeValue({ symbology: "EAN13", prefix: "294", seed: "RECODE-NEW" });

    const item = await prisma.inventoryItem.create({
      data: {
        tenantSlug: TENANT,
        sku: "BC-RECODE-AUDIT-01",
        barcode: oldCode,
        nameAr: "زيت طعام نقي 1 لتر",
        nameEn: "Cooking Oil 1L",
        sectorType: "COMMERCIAL",
        baseUnitId: pieceUnitId,
        defaultWarehouseId: warehouseId,
        purchasePrice: 400,
        wholesalePrice: 480,
        retailPrice: 520,
      },
    });

    const actor = {
      tenantSlug: TENANT,
      userId: actorUserId,
      userRole: "CHIEF_ACCOUNTANT",
      userDisplay: "رئيس الحسابات",
    };

    // Post a GRN journal before recoding so we can assert it is NEVER mutated
    const preGrn = await prisma.$transaction((tx) =>
      executeScanOperationTx(tx, {
        tenantSlug: TENANT,
        mode: "GRN_RECEIVE",
        rawCode: oldCode,
        warehouseId,
        enteredQty: 5,
        unitCostBase: 400,
        referenceId: "GRN-IMMUT-01",
        postGl: true,
        actor,
      })
    );
    const jeBefore = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: preGrn.journalEntry!.id },
      include: { lines: true },
    });

    // Lock period at 2026-06-30 and verify recode on/before lock date is blocked
    await prisma.systemSettings.upsert({
      where: { id: "default" },
      update: { periodLockDate: "2026-06-30" },
      create: { id: "default", periodLockDate: "2026-06-30" },
    });

    await assert.rejects(
      () =>
        prisma.$transaction((tx) =>
          issueOrRecodeBarcodeTx(tx, {
            tenantSlug: TENANT,
            itemId: item.id,
            newBarcode: newCode,
            symbology: "EAN13",
            reason: "محاولة تعديل داخل فترة مقفلة",
            postingDate: "2026-06-15",
            actor,
          })
        ),
      /PERIOD_LOCKED/
    );

    // Recode on an open date after periodLockDate succeeds
    const recoded = await prisma.$transaction((tx) =>
      issueOrRecodeBarcodeTx(tx, {
        tenantSlug: TENANT,
        itemId: item.id,
        newBarcode: newCode,
        symbology: "EAN13",
        reason: "تحديث باركود المصنع الجديد",
        preserveOldAsAlias: true,
        postingDate: "2026-07-05",
        actor,
      })
    );

    assert.equal(recoded.oldBarcode, oldCode);
    assert.equal(recoded.newBarcode, newCode);
    assert.equal(recoded.auditActionType, "BARCODE_RECODE");
    assert.ok(recoded.preservedAliasId, "Old barcode must be preserved as RECODED alias");

    // Verify old barcode STILL resolves via RECODED alias
    const oldLookup = await prisma.$transaction((tx) =>
      lookupBarcodeInTenantTx(tx, {
        tenantSlug: TENANT,
        rawCode: oldCode,
        userRole: "CHIEF_ACCOUNTANT",
      })
    );
    assert.equal(oldLookup.matchKind, "EXACT_SINGLE");
    assert.equal(oldLookup.primaryMatch?.itemId, item.id);
    assert.equal(oldLookup.primaryMatch?.matchSource, "ALIAS");
    assert.equal(oldLookup.primaryMatch?.aliasType, "RECODED");

    // Verify append-only ImmutableAuditLog contains old -> new, actor, reason, tenantSlug
    const overview = await prisma.$transaction((tx) =>
      getBarcodeControlOverviewTx(tx, {
        tenantSlug: TENANT,
        includeCost: true,
      })
    );
    const recodeAudit = overview.auditLogs.find(
      (l) => l.actionType === "BARCODE_RECODE" && l.details.includes(`${oldCode} -> ${newCode}`)
    );
    assert.ok(recodeAudit, "ImmutableAuditLog must record oldBarcode -> newBarcode");
    assert.ok(recodeAudit!.details.includes(`[tenant:${TENANT}]`));
    assert.ok(recodeAudit!.details.includes("تحديث باركود المصنع الجديد"));
    assert.ok(recodeAudit!.sha256Hash.trim().length >= 8);

    // Verify posted JournalEntry was NEVER mutated
    const jeAfter = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: preGrn.journalEntry!.id },
      include: { lines: true },
    });
    assert.equal(jeAfter.updatedAt.getTime(), jeBefore.updatedAt.getTime());
    assert.equal(jeAfter.narrationAr, jeBefore.narrationAr);
    assert.equal(jeAfter.lines.length, jeBefore.lines.length);

    // Clear periodLockDate for subsequent tests
    await prisma.systemSettings.update({
      where: { id: "default" },
      data: { periodLockDate: null },
    });
  });

  it("supports AUTO_RECODE_DUPLICATES on catalog imports with SKU uniqueness, CSV/XLSX warning parity, and Wave 4 IMP-OPEN-* rollback immutability", async () => {
    const dupBarcode = generateBarcodeValue({ symbology: "EAN13", prefix: "295", seed: "IMP-DUP" });
    const rows = [
      {
        sku: "IMP-BC-001",
        barcode: dupBarcode,
        nameAr: "شاي أحمر فاخر 400 جم",
        baseUnit: "حبة",
        bulkUnitPrice: 1200,
        partialUnitPrice: 1200,
        purchasePrice: 900,
        openingQtyBase: 10,
      },
      {
        sku: "IMP-BC-002",
        barcode: dupBarcode, // collides with row 1 -> should auto-recode
        nameAr: "شاي أحمر فاخر 800 جم",
        baseUnit: "حبة",
        bulkUnitPrice: 2300,
        partialUnitPrice: 2300,
        purchasePrice: 1700,
        openingQtyBase: 5,
      },
      {
        sku: "IMP-BC-001", // duplicate SKU -> MUST still fail even under AUTO_RECODE_DUPLICATES
        barcode: generateBarcodeValue({ symbology: "EAN13", prefix: "295", seed: "IMP-DUP-SKU" }),
        nameAr: "صنف مكرر الرمز",
        baseUnit: "حبة",
        bulkUnitPrice: 500,
        partialUnitPrice: 500,
        purchasePrice: 300,
        openingQtyBase: 0,
      },
    ];

    const parsed = parseCatalogImportInput({ rows });
    const validation = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug: TENANT,
        rawRows: parsed.rawRows,
        detectedMapping: parsed.detectedMapping,
        duplicatePolicy: "UPDATE",
        barcodePolicy: "AUTO_RECODE_DUPLICATES",
      })
    );

    // SKU uniqueness preserved: row 3 rejected
    assert.equal(validation.invalidRows.length, 1);
    assert.ok(validation.invalidRows[0].codes.includes("DUPLICATE_SKU_IN_FILE"));
    assert.equal(validation.validRows.length, 2);

    // Row 2 auto-recoded with check-digit-valid unique EAN-13 + warning emitted
    const row2 = validation.validRows[1];
    assert.equal(row2.originalBarcodeBeforeRecode, dupBarcode);
    assert.notEqual(row2.barcode, dupBarcode);
    assert.equal(validateBarcode(row2.barcode!, "EAN13").valid, true);
    assert.ok(validation.warnings.some((w) => w.codes.includes("AUTO_RECODED_DUPLICATE_BARCODE")));

    // CSV & XLSX error+warning export parity
    const csvErr = generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings);
    const xlsxErr = generateImportErrorSheet(validation.invalidRows, "xlsx", validation.warnings);
    const csvText = csvErr.buffer.toString("utf8");
    assert.ok(csvText.includes("DUPLICATE_SKU_IN_FILE"));
    assert.ok(csvText.includes("AUTO_RECODED_DUPLICATE_BARCODE"));

    const wb = XLSX.read(xlsxErr.buffer, { type: "buffer" });
    const sheetRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]]);
    assert.ok(sheetRows.some((r) => String(r.Error_Codes || "").includes("DUPLICATE_SKU_IN_FILE")));
    assert.ok(sheetRows.some((r) => String(r.Error_Codes || "").includes("AUTO_RECODED_DUPLICATE_BARCODE")));

    // Commit valid rows atomically -> creates IMP-OPEN-* journal entries + RECODED alias + BARCODE_AUTO_RECODE audit
    const actor = {
      userId: actorUserId,
      userRole: "SUPER_ADMIN",
      userDisplay: "مدير النظام",
    };
    const committed = await prisma.$transaction((tx) =>
      commitCatalogImportBatchTx(tx, {
        tenantSlug: TENANT,
        fileName: "auto-recode-test.xlsx",
        fileFormat: "XLSX",
        validation,
        commitValidOnly: true,
        duplicatePolicy: "UPDATE",
        actor,
      })
    );
    assert.equal(committed.committedItems.length, 2);

    const item2 = await prisma.inventoryItem.findUniqueOrThrow({
      where: { sku: "IMP-BC-002" },
      include: { barcodeAliases: true },
    });
    assert.equal(item2.barcode, row2.barcode);
    assert.ok(
      item2.barcodeAliases.some((a) => a.barcode === dupBarcode && a.aliasType === "RECODED"),
      "Auto-recoded import item must retain original barcode as RECODED alias"
    );

    const openingJesBefore = await prisma.journalEntry.findMany({
      where: { reference: { in: ["IMP-OPEN-IMP-BC-001", "IMP-OPEN-IMP-BC-002"] } },
    });
    assert.equal(openingJesBefore.length, 2, "Opening stock import must create IMP-OPEN-* journals");

    // Wave 4 rollback immutability: rolling back batch MUST reverse (never delete) IMP-OPEN-* journals
    const rollback = await bulkDeleteUnifiedCatalogItems({
      importBatchId: committed.batch.id,
      referencedPolicy: "ARCHIVE",
      tenantSlug: TENANT,
      actor,
    });
    assert.equal(rollback.deletedCount, 2);

    const openingJesAfter = await prisma.journalEntry.findMany({
      where: { id: { in: openingJesBefore.map((j) => j.id) } },
    });
    assert.equal(openingJesAfter.length, 2, "Posted IMP-OPEN-* journals must NEVER be hard-deleted");
    assert.ok(
      openingJesAfter.every((j) => j.isReversed && Boolean(j.reversedByEntryId)),
      "Rolled-back IMP-OPEN-* journals must be reversed via balanced reversing entries"
    );
  });

  it("exports RBAC-gated labels in Print HTML, ZPL, TSPL, and ESC/POS without leaking internal cost", () => {
    const sampleItems = [
      {
        sku: "LBL-001",
        nameAr: "قهوة يمنية محمصة",
        nameEn: "Yemeni Roasted Coffee",
        barcode: "6291001001019",
        symbology: "EAN13" as const,
        unitLabel: "كرتون",
        multiplierToBase: 12,
        wholesalePrice: 45000,
        retailPrice: 4200,
        internalCost: 31000,
        currency: "YER",
        batchCode: "LOT-CF-09",
        expiresAt: "2028-11-30",
        locationPath: "المستودع الرئيسي → A → R2",
        copies: 2,
      },
    ];

    // Unauthorized role (canViewCost: false) MUST NOT see internalCost even if showInternalCost is true
    const htmlNoCost = buildPrintableLabelsHtml(sampleItems, "A4_24UP", {
      showWholesalePrice: true,
      showRetailPrice: true,
      showInternalCost: true,
      canViewCost: false,
      showBatchAndExpiry: true,
    });
    assert.ok(htmlNoCost.includes("<svg "));
    assert.ok(!htmlNoCost.includes("31,000") && !htmlNoCost.includes("31000"));

    const zplAuthorized = buildZplLabels(sampleItems, "ITF14_100x50mm", {
      showRetailPrice: true,
      showInternalCost: true,
      canViewCost: true,
      showBatchAndExpiry: true,
    });
    assert.ok(zplAuthorized.startsWith("^XA") && zplAuthorized.includes("^XZ"));
    assert.ok(zplAuthorized.includes("C:31000"));

    const tspl = buildTsplLabels(sampleItems, "50x30mm", {
      showWholesalePrice: true,
      showInternalCost: true,
      canViewCost: false,
    });
    assert.ok(tspl.includes("SIZE 50 mm, 30 mm"));
    assert.ok(!tspl.includes("C:31000"));

    const escpos = buildEscPosLabels(sampleItems, {
      showRetailPrice: true,
      showInternalCost: false,
      canViewCost: false,
    });
    assert.ok(escpos instanceof Uint8Array && escpos.byteLength > 40);
  });
});
