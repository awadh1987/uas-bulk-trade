import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, runWithTenant } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  invalidateTenantRegistryCache,
  updateTenantMetadata,
  upsertTenantInCentralDb,
} from "../src/lib/tenant/tenantRegistry";
import {
  invalidateMarketplaceCache,
  queryPublicMarketplace,
} from "../src/lib/marketplace/marketplaceService";
import { GET as getPublicMarketplace } from "../src/app/api/public/marketplace/route";

async function seedTenantItem(params: {
  slug: string;
  companyNameAr: string;
  companyNameEn: string;
  brandColor: string;
  sector: string;
  showOnHomepage: boolean;
  sku: string;
  barcode: string;
  titleAr: string;
  titleEn: string;
  category: string;
  wholesalePrice: number;
  retailPrice: number;
}) {
  if (params.slug !== "default") {
    ensureTenantRegistered(params.slug, params.companyNameAr, {
      slug: params.slug,
      nameAr: params.companyNameAr,
      nameEn: params.companyNameEn,
      isolationMode: "SCHEMA",
    });
    const updated = updateTenantMetadata(params.slug, {
      status: "ACTIVE",
      showOnHomepage: params.showOnHomepage,
      sector: params.sector,
      brandColor: params.brandColor,
      logoUrl: "/uas-logo.png",
      taglineAr: `شعار ${params.companyNameAr}`,
      taglineEn: `${params.companyNameEn} Tagline`,
    });
    if (updated) {
      await upsertTenantInCentralDb(updated);
    }
  }

  await runWithTenant(params.slug, async () => {
    await prisma.enterpriseProfile.upsert({
      where: { id: "default" },
      update: {
        legalNameAr: params.companyNameAr,
        legalNameEn: params.companyNameEn,
        brandColor: params.brandColor,
        logoUrl: "/uas-logo.png",
        taglineAr: `شعار ${params.companyNameAr}`,
        taglineEn: `${params.companyNameEn} Tagline`,
      },
      create: {
        id: "default",
        legalNameAr: params.companyNameAr,
        legalNameEn: params.companyNameEn,
        brandColor: params.brandColor,
        logoUrl: "/uas-logo.png",
        taglineAr: `شعار ${params.companyNameAr}`,
        taglineEn: `${params.companyNameEn} Tagline`,
      },
    });

    const baseUom = await prisma.unitOfMeasure.upsert({
      where: { code: "PIECE" },
      update: {},
      create: {
        code: "PIECE",
        nameAr: "حبة",
        nameEn: "Piece",
        isBaseDefault: true,
      },
    });
    const catCode = `CAT_${params.sku.replace(/[^A-Z0-9]/gi, "_")}`;
    const catRow = await prisma.itemCategory.upsert({
      where: { code: catCode },
      update: { nameAr: params.category },
      create: {
        code: catCode,
        nameAr: params.category,
        nameEn: params.category,
      },
    });

    const inv = await prisma.inventoryItem.create({
      data: {
        sku: params.sku,
        barcode: params.barcode,
        nameAr: params.titleAr,
        nameEn: params.titleEn,
        categoryId: catRow.id,
        baseUnitId: baseUom.id,
        purchasePrice: 555,
        minSellPrice: 600,
        wholesalePrice: params.wholesalePrice,
        retailPrice: params.retailPrice,
        whZone: "SECRET_ZONE_A",
        zoneLocation: "RACK_99",
        zoneBin: "BIN_01",
        isActive: true,
        status: "ACTIVE",
      },
    });

    await prisma.portalCatalogBoardItem.create({
      data: {
        inventoryItemId: inv.id,
        sku: params.sku,
        titleAr: params.titleAr,
        titleEn: params.titleEn,
        categoryLabel: params.category,
        sectorType: "COMMERCIAL",
        unitCode: "CARTON",
        unitLabel: "كرتون 24",
        bulkUnitLabel: "كرتون 24",
        partialUnitLabel: "حبة",
        unitPrice: params.wholesalePrice * 24,
        partialUnitPrice: params.retailPrice,
        multiplierToBase: 24,
        currency: "YER",
        availabilityStatus: "AVAILABLE",
        isPublished: true,
        publishedAt: new Date(),
      },
    });
  });
}

test("Open Marketplace Hub aggregates active tenants, honors showOnHomepage, auto-includes new tenants, and redacts all internal cost fields", async () => {
  await seedTenantItem({
    slug: "default",
    companyNameAr: "سوق تجارة اليمن المركزي",
    companyNameEn: "Yemen Central Trade Hub",
    brandColor: "#059669",
    sector: "GENERAL_TRADING",
    showOnHomepage: true,
    sku: "DEF-RICE-01",
    barcode: "628100000001",
    titleAr: "أرز بسمتي ممتاز 10 كجم",
    titleEn: "Premium Basmati Rice 10kg",
    category: "الحبوب والأرز",
    wholesalePrice: 1200,
    retailPrice: 1350,
  });

  await seedTenantItem({
    slug: "alpha-trade",
    companyNameAr: "شركة ألفا للتجارة",
    companyNameEn: "Alpha Trading Co",
    brandColor: "#0284c7",
    sector: "BEVERAGES",
    showOnHomepage: true,
    sku: "ALP-JUICE-01",
    barcode: "628100000002",
    titleAr: "عصير مانجو طبيعي",
    titleEn: "Natural Mango Juice",
    category: "المشروبات والعصائر",
    wholesalePrice: 800,
    retailPrice: 900,
  });

  await seedTenantItem({
    slug: "hidden-merchant",
    companyNameAr: "منشأة مخفية من الدليل",
    companyNameEn: "Hidden Merchant Co",
    brandColor: "#dc2626",
    sector: "FMCG",
    showOnHomepage: false,
    sku: "HID-OIL-01",
    barcode: "628100000003",
    titleAr: "زيت طبخ مخفي",
    titleEn: "Hidden Cooking Oil",
    category: "الزيوت والسمن",
    wholesalePrice: 2000,
    retailPrice: 2200,
  });

  invalidateTenantRegistryCache();
  invalidateMarketplaceCache();

  // 1. Verify HTTP GET /api/public/marketplace aggregates default + alpha-trade and excludes hidden-merchant
  const req = new NextRequest("https://trading-ye.online/api/public/marketplace?page=1&pageSize=24");
  const res = await getPublicMarketplace(req);
  assert.equal(res.status, 200);
  const rawBody = await res.text();
  const payload = JSON.parse(rawBody) as {
    success: boolean;
    merchants: Array<{ slug: string; publishedItemCount: number; brandColor: string; sector: string }>;
    items: Array<{ tenantSlug: string; sku: string; nameAr: string; units: Array<{ wholesalePrice: number; retailPrice: number }> }>;
    pagination: { total: number; page: number; pageSize: number };
  };

  assert.equal(payload.success, true);
  const merchantSlugs = payload.merchants.map((m) => m.slug);
  assert.ok(merchantSlugs.includes("default"), "default should appear when it has published items");
  assert.ok(merchantSlugs.includes("alpha-trade"), "alpha-trade should appear automatically");
  assert.ok(!merchantSlugs.includes("hidden-merchant"), "showOnHomepage=false tenant must be excluded");

  const itemSkus = payload.items.map((i) => i.sku);
  assert.ok(itemSkus.includes("DEF-RICE-01"));
  assert.ok(itemSkus.includes("ALP-JUICE-01"));
  assert.ok(!itemSkus.includes("HID-OIL-01"), "hidden-merchant items must not leak");

  // 2. Strict public redaction: ZERO internal cost, margin, minSellPrice, supplier, or bin fields
  for (const forbiddenKey of [
    "costPrice",
    "purchasePrice",
    "avgUnitCostBase",
    "lastPurchasePrice",
    "minSellPrice",
    "margin",
    "supplier",
    "whZone",
    "zoneLocation",
    "zoneBin",
  ]) {
    assert.equal(
      rawBody.includes(`"${forbiddenKey}"`),
      false,
      `Forbidden internal key "${forbiddenKey}" must never appear in public marketplace payload`
    );
  }

  // 3. Verify filtering by q, tenantSlug, and category
  const bySearch = await queryPublicMarketplace({ q: "مانجو", bypassCache: true });
  assert.equal(bySearch.items.length, 1);
  assert.equal(bySearch.items[0].sku, "ALP-JUICE-01");
  assert.equal(bySearch.items[0].tenantSlug, "alpha-trade");

  const byTenant = await queryPublicMarketplace({ tenantSlug: "default", bypassCache: true });
  assert.ok(byTenant.items.every((i) => i.tenantSlug === "default"));
  assert.ok(byTenant.items.some((i) => i.sku === "DEF-RICE-01"));

  // 4. Register a brand-new ACTIVE tenant dynamically and verify automatic inclusion
  await seedTenantItem({
    slug: "gamma-wholesale",
    companyNameAr: "مؤسسة جاما للجملة",
    companyNameEn: "Gamma Wholesale",
    brandColor: "#7c3aed",
    sector: "FOOD_GROCERY",
    showOnHomepage: true,
    sku: "GAM-TEA-01",
    barcode: "628100000004",
    titleAr: "شاي سيلاني فاخر",
    titleEn: "Premium Ceylon Tea",
    category: "السكر والمشروبات الساخنة",
    wholesalePrice: 1500,
    retailPrice: 1650,
  });

  invalidateTenantRegistryCache();
  invalidateMarketplaceCache();

  const afterNewTenant = await queryPublicMarketplace({ bypassCache: true });
  assert.ok(
    afterNewTenant.merchants.some((m) => m.slug === "gamma-wholesale" && m.sector === "FOOD_GROCERY"),
    "Newly registered ACTIVE tenant must appear automatically"
  );
  assert.ok(
    afterNewTenant.items.some((i) => i.tenantSlug === "gamma-wholesale" && i.sku === "GAM-TEA-01"),
    "Newly registered ACTIVE tenant's items must appear automatically"
  );

  // 5. Toggling showOnHomepage=false hides the tenant immediately
  const hiddenMeta = updateTenantMetadata("gamma-wholesale", { showOnHomepage: false });
  if (hiddenMeta) {
    await upsertTenantInCentralDb(hiddenMeta);
  }
  invalidateTenantRegistryCache();
  invalidateMarketplaceCache();

  const afterHide = await queryPublicMarketplace({ bypassCache: true });
  assert.ok(!afterHide.merchants.some((m) => m.slug === "gamma-wholesale"));
  assert.ok(!afterHide.items.some((i) => i.tenantSlug === "gamma-wholesale"));
});
