import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../src/lib/prisma";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "../src/lib/inventory/defaultSeedHelpers";
import {
  listPublishedClientCatalogBoard,
  listStaffCatalogBoard,
  setCatalogBoardAvailabilityState,
  setCatalogBoardPublishState,
} from "../src/lib/clientPortal/catalogBoard";
import { bulkDeleteUnifiedCatalogItems } from "../src/lib/catalog/unifiedCatalogService";

const TENANT = "default";
const SEED_COUNT = 3100;

describe("Unbounded Catalog Loading, Cursor Pagination & >3,000-Item Select-All", () => {
  let actorUserId = "";
  let baseUnitId = "";
  let warehouseId = "";

  before(async () => {
    await ensurePortalSchemaReady(TENANT);
    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    assert.ok(user, "Seeded user required");
    actorUserId = user.id;

    const uom = await prisma.unitOfMeasure.findFirst({ where: { code: "PIECE" } });
    assert.ok(uom, "PIECE unit required");
    baseUnitId = uom.id;

    const wh = await prisma.warehouse.findFirst({ where: { isActive: true } });
    assert.ok(wh, "Default warehouse required");
    warehouseId = wh.id;
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it("loads >3,000 items via cursor pagination and executes chunked bulk publish, availability, and delete cleanly", async () => {
    const actor = {
      userId: actorUserId,
      userDisplay: "مدير النظام",
      userRole: "SUPER_ADMIN",
    };

    // Fast bulk insert 3,100 commercial items + portal board cards in 500-row batches
    const invRows = Array.from({ length: SEED_COUNT }, (_, i) => {
      const num = String(i + 1).padStart(5, "0");
      return {
        id: `unb-inv-${num}`,
        tenantSlug: TENANT,
        sku: `UNB-SKU-${num}`,
        nameAr: `صنف تجاري غير محدود ${num}`,
        nameEn: `Unbounded Item ${num}`,
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        baseUnitId,
        defaultWarehouseId: warehouseId,
        purchasePrice: 100,
        wholesalePrice: 150,
        retailPrice: 180,
        isActive: true,
      };
    });
    const boardRows = Array.from({ length: SEED_COUNT }, (_, i) => {
      const num = String(i + 1).padStart(5, "0");
      return {
        id: `unb-brd-${num}`,
        inventoryItemId: `unb-inv-${num}`,
        sku: `UNB-SKU-${num}`,
        titleAr: `صنف تجاري غير محدود ${num}`,
        titleEn: `Unbounded Item ${num}`,
        gradeLabel: "درجة أولى",
        categoryLabel: "تجارة عامة",
        sectorType: "COMMERCIAL",
        categoryGroup: "GENERAL_COMMERCIAL",
        saleMode: "BOTH",
        unitCode: "PIECE",
        unitLabel: "حبة",
        unitPrice: 150,
        partialUnitPrice: 180,
        currency: "YER",
        availabilityStatus: "AVAILABLE",
        freshnessLabel: "قائمة أسعار اليوم",
        displayOrder: i + 1,
        isPublished: false,
      };
    });

    for (let i = 0; i < SEED_COUNT; i += 500) {
      await prisma.inventoryItem.createMany({ data: invRows.slice(i, i + 500) });
      await prisma.portalCatalogBoardItem.createMany({ data: boardRows.slice(i, i + 500) });
    }

    // 1. Verify cursor auto-pagination traverses ALL 3,100+ items with zero 1,000 or 2,500 cap
    const collectedIds = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    let reportedTotal = 0;
    let reportedDraft = 0;

    while (true) {
      const page = await listStaffCatalogBoard({
        cursor,
        pageSize: 500,
        skipSuggestions: Boolean(cursor),
      });
      if (pages === 0) {
        reportedTotal = page.totalCount;
        reportedDraft = page.draftCount;
      }
      for (const it of page.items) collectedIds.add(it.id);
      pages += 1;
      if (!page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
      assert.ok(pages < 30, "Cursor pagination must terminate without infinite loop");
    }

    assert.ok(reportedTotal >= SEED_COUNT, `Expected totalCount >= ${SEED_COUNT}, got ${reportedTotal}`);
    assert.ok(reportedDraft >= SEED_COUNT, `Expected draftCount >= ${SEED_COUNT}, got ${reportedDraft}`);
    assert.equal(collectedIds.size, reportedTotal, "Cursor pagination must return every board item without truncation");
    assert.ok(pages >= 7, `Expected >= 7 cursor pages of 500 for ${SEED_COUNT} items, got ${pages}`);

    // 2. Verify Select-All chunked publish across all 3,100 items
    const allSeededBoardIds = boardRows.map((r) => r.id);
    const pubRes = await setCatalogBoardPublishState({
      ids: allSeededBoardIds,
      publish: true,
      freshnessLabel: "قائمة غير محدودة",
      tenantSlug: TENANT,
      actor,
    });
    assert.equal(pubRes.count, SEED_COUNT, "Chunked publish must update all 3,100 selected items");

    // 3. Verify client-facing catalog board also returns > 1,000 items cleanly with zero cost leakage
    const clientBoard = await listPublishedClientCatalogBoard();
    assert.ok(clientBoard.items.length >= SEED_COUNT, `Client board must not be capped at 1,000 (got ${clientBoard.items.length})`);
    assert.equal("purchasePrice" in (clientBoard.items[0] as unknown as Record<string, unknown>), false);

    // 4. Verify Select-All chunked availability update across all 3,100 items
    const availRes = await setCatalogBoardAvailabilityState({
      ids: allSeededBoardIds,
      availabilityStatus: "LIMITED",
      tenantSlug: TENANT,
      actor,
    });
    assert.equal(availRes.count, SEED_COUNT);

    // 5. Verify chunked bulk delete across all 3,100 items (250-item transactional chunks)
    const delRes = await bulkDeleteUnifiedCatalogItems({
      boardItemIds: allSeededBoardIds,
      referencedPolicy: "ARCHIVE",
      tenantSlug: TENANT,
      actor,
    });
    assert.equal(delRes.deletedCount, SEED_COUNT);
    assert.equal(delRes.totalProcessed, SEED_COUNT);
  });

  it("wraps @zxing/browser Fallback with LTR bidi isolation in barcode scanner UI", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const scannerSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/barcode/BarcodeScannerControl.tsx"),
      "utf8"
    );
    const panelSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/barcode/BarcodeControlPanel.tsx"),
      "utf8"
    );
    assert.ok(scannerSrc.includes('dir="ltr"') && scannerSrc.includes("@zxing/browser Fallback"));
    assert.ok(panelSrc.includes('dir="ltr"') && panelSrc.includes("@zxing/browser Fallback"));
  });
});
