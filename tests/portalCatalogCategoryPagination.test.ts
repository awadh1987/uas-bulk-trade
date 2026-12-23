import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { listPublishedClientCatalogBoardPage } from "../src/lib/clientPortal/catalogBoard";
import {
  PORTAL_CATEGORY_TEMPLATES,
  resolveTemplateKeyForCategory,
} from "../src/lib/clientPortal/catalogFacets";

test("resolveTemplateKeyForCategory maps real Arabic commercial categories into the 7 canonical templates", () => {
  assert.equal(PORTAL_CATEGORY_TEMPLATES.length, 7);
  assert.equal(resolveTemplateKeyForCategory("البسكويت والحلويات والشوكولاتة"), "FOOD_GROCERY");
  assert.equal(resolveTemplateKeyForCategory("الألبان والأجبان والبيض"), "FOOD_GROCERY");
  assert.equal(resolveTemplateKeyForCategory("المواد الغذائية الأساسية والمعلبات"), "FOOD_GROCERY");
  assert.equal(resolveTemplateKeyForCategory("الحبوب والدقيق والزيوت"), "GRAINS_OILS");
  assert.equal(resolveTemplateKeyForCategory("المشروبات والعصائر"), "BEVERAGES");
  assert.equal(resolveTemplateKeyForCategory("المنظفات والعناية المنزلية"), "CLEANING_HOUSEHOLD");
  assert.equal(resolveTemplateKeyForCategory("الورقيات والمستلزمات الاستهلاكية"), "CLEANING_HOUSEHOLD");
  assert.equal(resolveTemplateKeyForCategory("مواد التعبئة والتغليف"), "PACKAGING");
  assert.equal(resolveTemplateKeyForCategory("الأدوات ومواد البناء والكهرباء"), "HARDWARE");
  assert.equal(resolveTemplateKeyForCategory("التبغ والسجائر"), "BLANK_CUSTOM");
});

test("listPublishedClientCatalogBoardPage returns accurate categoryFacets, templateFacets, safe 60-item pages, cursor paging, and zero cost leakage", async () => {
  const distribution: Array<{ categoryLabel: string; count: number; prefix: string }> = [
    { categoryLabel: "البسكويت والحلويات والشوكولاتة", count: 75, prefix: "BISC" },
    { categoryLabel: "المشروبات والعصائر", count: 40, prefix: "BEV" },
    { categoryLabel: "المنظفات والعناية المنزلية", count: 30, prefix: "CLN" },
    { categoryLabel: "الحبوب والدقيق والزيوت", count: 20, prefix: "GRN" },
    { categoryLabel: "مواد التعبئة والتغليف", count: 10, prefix: "PKG" },
    { categoryLabel: "التبغ والسجائر", count: 10, prefix: "CST" },
  ];

  const rowsToCreate = [];
  let order = 1;
  for (const grp of distribution) {
    for (let i = 1; i <= grp.count; i++) {
      rowsToCreate.push({
        sku: `${grp.prefix}-${String(i).padStart(4, "0")}`,
        titleAr: `${grp.categoryLabel} — صنف ${i}`,
        titleEn: `${grp.prefix} Item ${i}`,
        gradeLabel: "قياسي / تجاري",
        categoryLabel: grp.categoryLabel,
        sectorType: "COMMERCIAL",
        categoryGroup: "GENERAL_COMMERCIAL",
        saleMode: "BOTH",
        unitCode: "CARTON",
        unitLabel: "كرتون",
        unitPrice: 1000 + i * 10,
        partialUnitPrice: 100 + i,
        multiplierToBase: 12,
        currency: "YER",
        availabilityStatus: i % 10 === 0 ? "LIMITED" : "AVAILABLE",
        displayOrder: order++,
        isPublished: true,
        publishedAt: new Date(),
      });
    }
  }

  await prisma.portalCatalogBoardItem.createMany({ data: rowsToCreate });
  const expectedTotal = rowsToCreate.length; // 185

  // 1) Initial mobile page (limit=60) never returns all 185 items at once
  const page1 = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    page: 1,
    limit: 60,
  });

  assert.equal(page1.items.length, 60);
  assert.equal(page1.totalCount, expectedTotal);
  assert.equal(page1.filteredTotalCount, expectedTotal);
  assert.equal(page1.pagination.totalPages, 4);
  assert.equal(page1.pagination.hasMore, true);
  assert.ok(page1.pagination.nextCursor);

  // Template facets sum to exact totalCount
  const tplSum = page1.templateFacets.reduce((acc, f) => acc + f.count, 0);
  assert.equal(tplSum, expectedTotal);
  assert.equal(
    page1.templateFacets.find((f) => f.templateKey === "BEVERAGES")?.count,
    40
  );
  assert.equal(
    page1.templateFacets.find((f) => f.templateKey === "FOOD_GROCERY")?.count,
    75
  );

  // Zero internal cost/margin leakage on public items
  for (const item of page1.items) {
    const raw = item as unknown as Record<string, unknown>;
    assert.equal("purchasePrice" in raw, false);
    assert.equal("costPrice" in raw, false);
    assert.equal("avgCost" in raw, false);
    assert.equal("profitMargin" in raw, false);
    assert.equal("vendorId" in raw, false);
  }

  // 2) Filter by templateKey=BEVERAGES
  const bevPage = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    templateKey: "BEVERAGES",
    page: 1,
    limit: 60,
  });
  assert.equal(bevPage.totalCount, expectedTotal);
  assert.equal(bevPage.filteredTotalCount, 40);
  assert.equal(bevPage.items.length, 40);
  assert.equal(bevPage.pagination.hasMore, false);
  assert.ok(bevPage.items.every((it) => it.categoryLabel === "المشروبات والعصائر"));

  // 3) Cursor pagination within a single large category (75 items, limit 40 -> 40 + 35, zero overlap)
  const catPage1 = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    category: "البسكويت والحلويات والشوكولاتة",
    limit: 40,
  });
  assert.equal(catPage1.filteredTotalCount, 75);
  assert.equal(catPage1.items.length, 40);
  assert.equal(catPage1.pagination.hasMore, true);
  assert.ok(catPage1.pagination.nextCursor);

  const catPage2 = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    category: "البسكويت والحلويات والشوكولاتة",
    cursor: catPage1.pagination.nextCursor,
    limit: 40,
  });
  assert.equal(catPage2.items.length, 35);
  assert.equal(catPage2.pagination.hasMore, false);

  const ids1 = new Set(catPage1.items.map((i) => i.id));
  for (const it of catPage2.items) {
    assert.equal(ids1.has(it.id), false, "Cursor page 2 must not overlap page 1");
  }
});
