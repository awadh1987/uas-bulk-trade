import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { prisma } from "../src/lib/prisma";
import {
  DEFAULT_ROOT_DOMAIN,
  buildTenantWorkspaceUrl,
} from "../src/lib/tenant/tenantSlug";
import {
  ERP_GROUPS,
  SIDEBAR_SECTION_ERP_GROUP_MAP,
  getSidebarSectionsForSector,
} from "../src/lib/erpNavigation";
import {
  detectCompoundUnitHint,
  generateImportErrorSheet,
  parseCatalogImportInput,
  parseStorageAddressHint,
  validateCatalogImportRows,
} from "../src/lib/catalog/catalogImportEngine";
import { ensureCommercialTenantDefaults } from "../src/lib/tenant/commercialBootstrapDefaults";

describe("Wave 3 — IA Consolidation, Catalog Enrichment (3A), Commercial Rebrand & Dead-Code Cleanup", () => {
  it("rebrands DEFAULT_ROOT_DOMAIN to trading-ye.online and removes legacy dead modules", () => {
    assert.equal(DEFAULT_ROOT_DOMAIN, "trading-ye.online");
    assert.equal(buildTenantWorkspaceUrl("alnsyry"), "https://alnsyry.trading-ye.online");

    const sections = getSidebarSectionsForSector("COMMERCIAL");
    for (const s of sections) {
      assert.ok(SIDEBAR_SECTION_ERP_GROUP_MAP[s.id]?.length > 0, `Section ${s.id} must map to ERP group`);
      for (const item of s.items) {
        assert.notEqual(String(item.id), "voice_console");
      }
    }
    assert.ok(ERP_GROUPS.length > 0);

    for (const deadPath of [
      "src/components/tabs/ProjectsTab.tsx",
      "src/components/SystemSecurityTab.tsx",
      "src/components/print/UasPrintLayout.tsx",
      "src/hooks/useIdempotentSubmit.ts",
    ]) {
      assert.equal(fs.existsSync(path.join(process.cwd(), deadPath)), false, `${deadPath} must be removed`);
    }

    assert.equal(
      fs.existsSync(path.join(process.cwd(), "src/components/CommercialSectorWorkspace.tsx")),
      false,
      "src/components/CommercialSectorWorkspace.tsx must be removed"
    );
    const invTabSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/tabs/InventoryTab.tsx"),
      "utf8"
    );
    assert.ok(invTabSrc.includes("CommercialCatalogControlPanel"));
    assert.ok(invTabSrc.includes("CommercialCore2OpsPanel"));

    const sysSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/tabs/SystemTab.tsx"),
      "utf8"
    );
    assert.equal(sysSrc.includes("SuperadminLicenseGeneratorPanel"), false);
    assert.equal(sysSrc.includes("PlatformControlPanel"), false);
  });

  it("parses storage address hints and compound quantity/pack hints accurately", () => {
    const loc = parseStorageAddressHint("المنطقة A / رف 3 / خانة 12");
    assert.equal(loc.whZone, "المنطقة A");
    assert.equal(loc.zoneLocation, "رف 3");
    assert.equal(loc.zoneBin, "خانة 12");

    const packHint = detectCompoundUnitHint({
      packUnitName: "كرتون 24 حبة",
      baseUnit: "حبة",
      nameAr: "مياه شملان",
      explicitMultiplierProvided: false,
    });
    assert.equal(packHint.proposedMultiplier, 24);

    const compHint = detectCompoundUnitHint({
      rawOpeningQty: "2 كرتون + 6 حبة",
      baseUnit: "حبة",
      nameAr: "زيت طعام",
      explicitMultiplierProvided: false,
    });
    assert.equal(compHint.hasCompoundText, true);
    assert.equal(compHint.parsedCompoundPrimaryQty, 2);
    assert.equal(compHint.parsedCompoundRemainderQty, 6);
  });

  it("detects cross-chunk duplicates, proposes UOM multipliers, parses عنوان التخزين, flags zero-spread pricing, and exports error+warning CSV", async () => {
    await ensureCommercialTenantDefaults(prisma, {
      tenantSlug: "default",
      force: true,
      reconcileCatalog: false,
    });

    const parsedChunk1 = parseCatalogImportInput({
      rows: [
        {
          sku: "W3-ITEM-001",
          barcode: "6299000111001",
          nameAr: "عصير مانجو طبيعي كرتون 24 حبة",
          baseUnit: "حبة",
          packUnitName: "كرتون 24 حبة",
          bulkUnitPrice: 2400,
          partialUnitPrice: 100,
          purchasePrice: 100, // zero-spread vs both bulkBaseEq (100) and partial (100)!
          "عنوان التخزين": "Z1 / R4 / B09",
        },
        {
          sku: "W3-ITEM-002",
          barcode: "6299000111002",
          nameAr: "حليب مكثف",
          baseUnit: "حبة",
          bulkUnitPrice: 500,
          partialUnitPrice: 550,
          purchasePrice: 400,
          openingQtyBase: "2 كرتون + 6 حبة",
        },
      ],
    });

    const val1 = await validateCatalogImportRows(prisma, {
      tenantSlug: "default",
      rawRows: parsedChunk1.rawRows,
      detectedMapping: parsedChunk1.detectedMapping,
      duplicatePolicy: "UPDATE",
    });

    assert.equal(val1.invalidRows.length, 0);
    assert.equal(val1.validRows.length, 2);
    assert.equal(val1.validRows[0].multiplierToBase, 24);
    assert.equal(val1.validRows[0].whZone, "Z1");
    assert.equal(val1.validRows[0].zoneLocation, "R4");
    assert.equal(val1.validRows[0].zoneBin, "B09");
    assert.ok(val1.validRows[0].pricingFlags?.includes("ZERO_SPREAD"));
    assert.ok(val1.warnings.some((w) => w.sku === "W3-ITEM-001" && w.codes.includes("PROPOSED_UOM_MULTIPLIER")));
    assert.ok(val1.warnings.some((w) => w.sku === "W3-ITEM-001" && w.codes.includes("ZERO_SPREAD_PRICING")));
    assert.ok(val1.warnings.some((w) => w.sku === "W3-ITEM-002" && w.codes.includes("COMPOUND_QTY_MULTIPLIER_REQUIRED")));

    // Chunk 2 reuses W3-ITEM-001 SKU & W3-ITEM-002 barcode -> flagged across chunks!
    const parsedChunk2 = parseCatalogImportInput({
      rows: [
        {
          sku: "W3-ITEM-001",
          barcode: "6299000111002",
          nameAr: "تكرار عبر الدفعة الثانية",
          baseUnit: "حبة",
          partialUnitPrice: 200,
        },
      ],
    });
    const val2 = await validateCatalogImportRows(prisma, {
      tenantSlug: "default",
      rawRows: parsedChunk2.rawRows,
      detectedMapping: parsedChunk2.detectedMapping,
      priorSeenSkus: val1.seenSkus,
      priorSeenBarcodes: val1.seenBarcodes,
      rowOffset: 2,
    });
    assert.equal(val2.invalidRows.length, 1);
    assert.equal(val2.invalidRows[0].rowNumber, 4);
    assert.ok(val2.invalidRows[0].codes.includes("DUPLICATE_SKU_ACROSS_CHUNKS"));
    assert.ok(val2.invalidRows[0].codes.includes("DUPLICATE_BARCODE_ACROSS_CHUNKS"));

    // Unified diagnostics CSV contains both ERROR and WARNING rows
    const csv = generateImportErrorSheet(val2.invalidRows, "csv", val1.warnings);
    const csvText = csv.buffer.toString("utf8");
    assert.ok(csvText.includes("ERROR") && csvText.includes("DUPLICATE_SKU_ACROSS_CHUNKS"));
    assert.ok(csvText.includes("WARNING") && csvText.includes("ZERO_SPREAD_PRICING"));
  });
});
