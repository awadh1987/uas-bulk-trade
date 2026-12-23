import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { formatIsoToDmy } from "@/lib/uiFormatters";
import {
  filterPublicItemMedia,
  normalizeItemMedia,
  serializeMediaGallery,
  type ItemMediaEntry,
} from "@/lib/itemMediaTypes";
import { syncPublishedCatalogStockTx } from "@/lib/clientPortal/catalogStockSync";
import {
  bulkDeleteUnifiedCatalogItems,
  ensureBackingInventoryItemForBoardTx,
  reconcileTenantUnifiedCatalog,
} from "@/lib/catalog/unifiedCatalogService";
import {
  resolveDefaultTradingSector,
  resolveDefaultUnitForSector,
  type TradingSectorMode,
} from "@/lib/sectorTerminology";
import {
  CATALOG_AVAILABILITY_LABELS,
  PORTAL_GRADE_PRESETS,
  computeClientCatalogBoardStats,
  type CatalogAvailabilityStatus,
  type ClientCatalogBoardItemView,
  type ClientCatalogBoardStats,
  type StaffCatalogBoardItemView,
} from "@/lib/clientPortal/portalTypes";
import {
  buildTemplateFacetsFromCategories,
  normalizeTemplateKey,
  resolveTemplateKeyForCategory,
  type CatalogCategoryFacet,
  type CatalogPaginationMeta,
  type CatalogTemplateFacet,
} from "@/lib/clientPortal/catalogFacets";
import {
  matchesNormalizedQuery,
  normalizeCatalogSearchText,
} from "@/lib/catalog/catalogSearchEngine";

export {
  CATALOG_AVAILABILITY_LABELS,
  PORTAL_GRADE_PRESETS,
  computeClientCatalogBoardStats,
  type CatalogAvailabilityStatus,
  type ClientCatalogBoardItemView,
  type ClientCatalogBoardStats,
  type StaffCatalogBoardItemView,
};

function normalizeAvailability(raw?: string | null): CatalogAvailabilityStatus {
  const s = String(raw || "AVAILABLE").trim().toUpperCase();
  if (s === "LIMITED") return "LIMITED";
  if (s === "UNAVAILABLE" || s === "OUT_OF_STOCK") return "UNAVAILABLE";
  return "AVAILABLE";
}

function resolveDisplayUnitLabel(row: {
  unitCode: string;
  unitLabel: string;
  customUnitLabel?: string | null;
  sectorType?: string | null;
}): string {
  if (row.unitCode === "OTHER" && row.customUnitLabel?.trim()) {
    return row.customUnitLabel.trim();
  }
  const fallbackLabel = resolveDefaultUnitForSector(
    row.sectorType || resolveDefaultTradingSector()
  ).labelAr;
  return row.unitLabel || fallbackLabel;
}

/**
 * Strips any internal staff/audit/inventory cost metadata so only safe client-facing
 * pricing, grading, freshness, and availability attributes leave the tenant boundary.
 */
export function sanitizeClientCatalogBoardItem(row: {
  id: string;
  inventoryItemId?: string | null;
  harvestBatchId?: string | null;
  projectId?: string | null;
  harvestName?: string | null;
  sku?: string | null;
  titleAr: string;
  titleEn?: string | null;
  gradeLabel: string;
  categoryLabel: string;
  sectorType?: string;
  categoryGroup?: string;
  saleMode?: string;
  producerCompany?: string | null;
  countryOfOrigin?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  imageUrl?: string | null;
  mediaGalleryJson?: string | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  taxRate?: Prisma.Decimal | number | string | null;
  unitCode: string;
  unitLabel: string;
  customUnitLabel?: string | null;
  unitPrice: Prisma.Decimal | number | string;
  bulkUnitLabel?: string | null;
  partialUnitLabel?: string | null;
  partialUnitPrice?: Prisma.Decimal | number | string;
  multiplierToBase?: Prisma.Decimal | number | string;
  publishedQty?: Prisma.Decimal | number | string | null;
  remainingQty?: Prisma.Decimal | number | string | null;
  lowStockThreshold?: Prisma.Decimal | number | string;
  currency: string;
  availabilityStatus: string;
  pickupLocation?: string | null;
  freshnessLabel: string;
  effectiveDate?: string | null;
  validityNote?: string | null;
  displayOrder: number;
  publishedAt?: Date | string | null;
  notes?: string | null;
}): ClientCatalogBoardItemView {
  const availabilityStatus = normalizeAvailability(row.availabilityStatus);
  const effectiveDate = row.effectiveDate ? String(row.effectiveDate).slice(0, 10) : null;
  const publishedIso =
    row.publishedAt instanceof Date
      ? row.publishedAt.toISOString()
      : row.publishedAt
        ? String(row.publishedAt)
        : null;

  const rowSector: TradingSectorMode =
    String(row.sectorType || "").trim().toUpperCase() === "HARVEST"
      ? "HARVEST"
      : String(row.sectorType || "").trim().toUpperCase() === "COMMERCIAL"
        ? "COMMERCIAL"
        : resolveDefaultTradingSector();
  const rowDefUnit = resolveDefaultUnitForSector(rowSector);
  const publicMedia = filterPublicItemMedia({
    imageUrl: row.imageUrl ?? null,
    mediaGalleryJson: row.mediaGalleryJson ?? "[]",
    shortVideoUrl: row.shortVideoUrl ?? null,
    videoPosterUrl: row.videoPosterUrl ?? null,
    videoDurationSec: row.videoDurationSec ?? null,
  });

  return {
    id: row.id,
    inventoryItemId: row.inventoryItemId ?? null,
    harvestBatchId: row.harvestBatchId ?? null,
    projectId: row.projectId ?? null,
    harvestName: row.harvestName ?? null,
    sku: row.sku ?? null,
    titleAr: row.titleAr,
    titleEn: row.titleEn ?? null,
    gradeLabel: row.gradeLabel || "درجة أولى",
    categoryLabel: row.categoryLabel || "أصناف عامة",
    sectorType: rowSector,
    categoryGroup: row.categoryGroup || (rowSector === "COMMERCIAL" ? "GENERAL_COMMERCIAL" : "HARVEST"),
    saleMode: row.saleMode || "BOTH",
    producerCompany: row.producerCompany ?? null,
    countryOfOrigin: row.countryOfOrigin ?? null,
    productionDate: row.productionDate ? String(row.productionDate).slice(0, 10) : null,
    expiryDate: row.expiryDate ? String(row.expiryDate).slice(0, 10) : null,
    imageUrl: publicMedia.imageUrl,
    mediaGallery: publicMedia.mediaGallery,
    shortVideoUrl: publicMedia.shortVideoUrl,
    videoPosterUrl: publicMedia.videoPosterUrl,
    videoDurationSec: publicMedia.videoDurationSec,
    taxRate: Math.max(0, Number(row.taxRate || 0)),
    unitCode: row.unitCode || rowDefUnit.code,
    unitLabel: row.unitLabel || rowDefUnit.labelAr,
    customUnitLabel: row.customUnitLabel ?? null,
    displayUnitLabel: resolveDisplayUnitLabel(row),
    unitPrice: Math.max(0, Number(row.unitPrice || 0)),
    bulkUnitLabel: row.bulkUnitLabel ?? null,
    partialUnitLabel: row.partialUnitLabel ?? null,
    partialUnitPrice: Math.max(0, Number(row.partialUnitPrice || 0)),
    multiplierToBase: Math.max(0.0001, Number(row.multiplierToBase || 1)),
    publishedQty:
      row.publishedQty !== null && row.publishedQty !== undefined
        ? Number(row.publishedQty)
        : null,
    remainingQty:
      row.remainingQty !== null && row.remainingQty !== undefined
        ? Number(row.remainingQty)
        : null,
    lowStockThreshold: Number(row.lowStockThreshold || 5),
    currency: row.currency || "YER",
    availabilityStatus,
    availabilityLabelAr: CATALOG_AVAILABILITY_LABELS[availabilityStatus],
    pickupLocation: row.pickupLocation ?? null,
    freshnessLabel: row.freshnessLabel || "قائمة أسعار اليوم",
    effectiveDate,
    effectiveDateDmy: effectiveDate ? formatIsoToDmy(effectiveDate) : "",
    validityNote: row.validityNote ?? null,
    displayOrder: Number(row.displayOrder || 1),
    publishedAt: publishedIso,
    notes: row.notes ?? null,
  };
}

// Re-exported from portalTypes for client & server parity
export function _ensureCatalogBoardStatsExport() {
  return computeClientCatalogBoardStats;
}

/**
 * Queries ONLY published pricing board items for Client Portal consumption.
 * Zero internal cost, margin, or vendor fields exist or are selected.
 */
export async function listPublishedClientCatalogBoard(): Promise<{
  items: ClientCatalogBoardItemView[];
  stats: ClientCatalogBoardStats;
}> {
  await syncPublishedCatalogStockTx(prisma).catch(() => null);
  const rows = await prisma.portalCatalogBoardItem.findMany({
    where: { isPublished: true },
    select: {
      id: true,
      inventoryItemId: true,
      harvestBatchId: true,
      projectId: true,
      harvestName: true,
      sku: true,
      titleAr: true,
      titleEn: true,
      gradeLabel: true,
      categoryLabel: true,
      sectorType: true,
      categoryGroup: true,
      saleMode: true,
      producerCompany: true,
      countryOfOrigin: true,
      productionDate: true,
      expiryDate: true,
      imageUrl: true,
      mediaGalleryJson: true,
      shortVideoUrl: true,
      videoPosterUrl: true,
      videoDurationSec: true,
      taxRate: true,
      unitCode: true,
      unitLabel: true,
      customUnitLabel: true,
      unitPrice: true,
      bulkUnitLabel: true,
      partialUnitLabel: true,
      partialUnitPrice: true,
      multiplierToBase: true,
      publishedQty: true,
      remainingQty: true,
      lowStockThreshold: true,
      currency: true,
      availabilityStatus: true,
      pickupLocation: true,
      freshnessLabel: true,
      effectiveDate: true,
      validityNote: true,
      displayOrder: true,
      publishedAt: true,
      notes: true,
    },
    orderBy: [{ displayOrder: "asc" }, { publishedAt: "desc" }, { titleAr: "asc" }],
  });

  const items = rows.map(sanitizeClientCatalogBoardItem);
  return {
    items,
    stats: computeClientCatalogBoardStats(items),
  };
}

export interface PublishedCatalogBoardPageOptions {
  sectorType?: string | null;
  allowedSectors?: string[] | null;
  category?: string | null;
  templateKey?: string | null;
  grade?: string | null;
  unitCode?: string | null;
  availability?: string | null;
  currency?: string | null;
  search?: string | null;
  page?: number | null;
  limit?: number | null;
  cursor?: string | null;
}

export interface PublishedCatalogBoardPageResult {
  items: ClientCatalogBoardItemView[];
  stats: ClientCatalogBoardStats;
  totalCount: number;
  filteredTotalCount: number;
  pagination: CatalogPaginationMeta;
  categoryFacets: CatalogCategoryFacet[];
  templateFacets: CatalogTemplateFacet[];
}

const PUBLIC_BOARD_ITEM_SELECT = {
  id: true,
  inventoryItemId: true,
  harvestBatchId: true,
  projectId: true,
  harvestName: true,
  sku: true,
  titleAr: true,
  titleEn: true,
  gradeLabel: true,
  categoryLabel: true,
  sectorType: true,
  categoryGroup: true,
  saleMode: true,
  producerCompany: true,
  countryOfOrigin: true,
  productionDate: true,
  expiryDate: true,
  imageUrl: true,
  mediaGalleryJson: true,
  shortVideoUrl: true,
  videoPosterUrl: true,
  videoDurationSec: true,
  taxRate: true,
  unitCode: true,
  unitLabel: true,
  customUnitLabel: true,
  unitPrice: true,
  bulkUnitLabel: true,
  partialUnitLabel: true,
  partialUnitPrice: true,
  multiplierToBase: true,
  publishedQty: true,
  remainingQty: true,
  lowStockThreshold: true,
  currency: true,
  availabilityStatus: true,
  pickupLocation: true,
  freshnessLabel: true,
  effectiveDate: true,
  validityNote: true,
  displayOrder: true,
  publishedAt: true,
  notes: true,
} as const;

/**
 * Mobile-safe, server-paginated query for published Client Portal catalog items.
 * Computes exact per-category & per-template facets across all published items without
 * loading thousands of full item records into the client payload.
 * Strictly zero internal cost, purchasePrice, or profit margin leakage.
 */
export async function listPublishedClientCatalogBoardPage(
  options: PublishedCatalogBoardPageOptions = {}
): Promise<PublishedCatalogBoardPageResult> {
  const safeLimit = Math.min(
    200,
    Math.max(12, Math.floor(Number(options.limit) || 60))
  );
  const safePage = Math.max(1, Math.floor(Number(options.page) || 1));

  // Sync stock only on first un-cursored page load to keep category switches snappy
  if (safePage === 1 && !options.cursor && !options.search) {
    await syncPublishedCatalogStockTx(prisma).catch(() => null);
  }

  const baseWhere: Prisma.PortalCatalogBoardItemWhereInput = {
    isPublished: true,
  };

  const explicitSector = String(options.sectorType || "").trim().toUpperCase();
  if (explicitSector && explicitSector !== "ALL") {
    baseWhere.sectorType = explicitSector;
  } else if (options.allowedSectors && options.allowedSectors.length > 0) {
    baseWhere.sectorType = { in: options.allowedSectors };
  }

  // Lightweight facet projection (only small scalar fields — never media galleries)
  const facetRows = await prisma.portalCatalogBoardItem.findMany({
    where: baseWhere,
    select: {
      categoryLabel: true,
      categoryGroup: true,
      gradeLabel: true,
      unitCode: true,
      unitLabel: true,
      customUnitLabel: true,
      sectorType: true,
      availabilityStatus: true,
      currency: true,
      freshnessLabel: true,
      effectiveDate: true,
      validityNote: true,
      publishedAt: true,
    },
  });

  const catCounts = new Map<string, { category: string; templateKey: string; count: number }>();
  const categoriesByTemplate = new Map<string, Set<string>>();
  const gradeSet = new Set<string>();
  const unitMap = new Map<string, string>();
  let availableCount = 0;
  let limitedCount = 0;
  let unavailableCount = 0;
  let latestFreshnessLabel = "قائمة أسعار اليوم";
  let latestEffectiveDate: string | null = null;
  let latestValidityNote: string | null = null;
  let latestPublishedMs = -1;

  for (const row of facetRows) {
    const catName = String(row.categoryLabel || "").trim() || "أصناف عامة";
    const tplKey = resolveTemplateKeyForCategory(catName, row.categoryGroup);
    const existingCat = catCounts.get(catName);
    if (existingCat) {
      existingCat.count += 1;
    } else {
      catCounts.set(catName, { category: catName, templateKey: tplKey, count: 1 });
    }
    if (!categoriesByTemplate.has(tplKey)) {
      categoriesByTemplate.set(tplKey, new Set());
    }
    categoriesByTemplate.get(tplKey)!.add(catName);

    const gLabel = String(row.gradeLabel || "").trim() || "درجة أولى";
    gradeSet.add(gLabel);

    const uCode = String(row.unitCode || "CARTON").trim();
    if (!unitMap.has(uCode)) {
      unitMap.set(uCode, resolveDisplayUnitLabel(row));
    }

    const avail = normalizeAvailability(row.availabilityStatus);
    if (avail === "AVAILABLE") availableCount += 1;
    else if (avail === "LIMITED") limitedCount += 1;
    else unavailableCount += 1;

    const pubMs = row.publishedAt instanceof Date ? row.publishedAt.getTime() : 0;
    if (pubMs > latestPublishedMs) {
      latestPublishedMs = pubMs;
      latestFreshnessLabel = row.freshnessLabel || latestFreshnessLabel;
      latestEffectiveDate = row.effectiveDate ? String(row.effectiveDate).slice(0, 10) : latestEffectiveDate;
      latestValidityNote = row.validityNote ?? latestValidityNote;
    }
  }

  const categoryFacets: CatalogCategoryFacet[] = Array.from(catCounts.values()).sort(
    (a, b) => b.count - a.count || a.category.localeCompare(b.category, "ar")
  );
  const templateFacets = buildTemplateFacetsFromCategories(categoryFacets);
  const totalCount = facetRows.length;

  const gradesArr = Array.from(gradeSet);
  const categoriesArr = categoryFacets.map((c) => c.category);
  const stats: ClientCatalogBoardStats = {
    totalPublished: totalCount,
    availableCount,
    limitedCount,
    unavailableCount,
    gradesCount: gradesArr.length,
    categoriesCount: categoriesArr.length,
    grades: gradesArr,
    categories: categoriesArr,
    units: Array.from(unitMap.entries()).map(([unitCode, displayUnitLabel]) => ({
      unitCode,
      displayUnitLabel,
    })),
    latestFreshnessLabel,
    latestEffectiveDate,
    latestEffectiveDateDmy: latestEffectiveDate ? formatIsoToDmy(latestEffectiveDate) : "",
    latestValidityNote,
  };

  // Build filtered page whereClause
  const pageWhere: Prisma.PortalCatalogBoardItemWhereInput = { ...baseWhere };
  const andConditions: Prisma.PortalCatalogBoardItemWhereInput[] = [];

  const exactCategory = String(options.category || "").trim();
  const normalizedTemplate = normalizeTemplateKey(options.templateKey);

  if (exactCategory && exactCategory !== "ALL") {
    if (exactCategory === "أصناف عامة") {
      andConditions.push({
        OR: [{ categoryLabel: exactCategory }, { categoryLabel: "" }],
      });
    } else {
      andConditions.push({ categoryLabel: exactCategory });
    }
  } else if (normalizedTemplate) {
    const matchingCategories = Array.from(categoriesByTemplate.get(normalizedTemplate) || []);
    if (matchingCategories.length === 0) {
      return {
        items: [],
        stats,
        totalCount,
        filteredTotalCount: 0,
        pagination: {
          page: 1,
          limit: safeLimit,
          totalCount,
          filteredTotalCount: 0,
          totalPages: 1,
          hasMore: false,
          nextCursor: null,
        },
        categoryFacets,
        templateFacets,
      };
    }
    const includesFallbackEmpty = matchingCategories.includes("أصناف عامة");
    andConditions.push(
      includesFallbackEmpty
        ? {
            OR: [
              { categoryLabel: { in: matchingCategories } },
              { categoryLabel: "" },
            ],
          }
        : { categoryLabel: { in: matchingCategories } }
    );
  }

  const grade = String(options.grade || "").trim();
  if (grade && grade !== "ALL") {
    andConditions.push({ gradeLabel: grade });
  }

  const unitCode = String(options.unitCode || "").trim();
  if (unitCode && unitCode !== "ALL") {
    andConditions.push({ unitCode });
  }

  const availability = String(options.availability || "").trim().toUpperCase();
  if (availability && availability !== "ALL") {
    andConditions.push({ availabilityStatus: availability });
  }

  const currency = String(options.currency || "").trim().toUpperCase();
  if (currency && currency !== "ALL") {
    andConditions.push({ currency });
  }

  const q = String(options.search || "").trim();
  if (q) {
    const normQ = normalizeCatalogSearchText(q);
    // Lightweight normalized scan across published board items so 1-letter Arabic diacritics/hamza/aleph/ya queries match accurately without leaking any internal cost fields
    const preWhere: Prisma.PortalCatalogBoardItemWhereInput = {
      ...baseWhere,
      ...(andConditions.length > 0 ? { AND: [...andConditions] } : {}),
    };
    const candidates = await prisma.portalCatalogBoardItem.findMany({
      where: preWhere,
      select: {
        id: true,
        titleAr: true,
        titleEn: true,
        sku: true,
        categoryLabel: true,
        gradeLabel: true,
        producerCompany: true,
        countryOfOrigin: true,
        pickupLocation: true,
      },
    });
    const matchedIds = candidates
      .filter((row) => {
        const blob = normalizeCatalogSearchText(
          [
            row.titleAr,
            row.titleEn,
            row.sku,
            row.categoryLabel,
            row.gradeLabel,
            row.producerCompany,
            row.countryOfOrigin,
            row.pickupLocation,
          ]
            .filter(Boolean)
            .join(" ")
        );
        return matchesNormalizedQuery(blob, normQ);
      })
      .map((r) => r.id);
    andConditions.push({ id: { in: matchedIds } });
  }

  if (andConditions.length > 0) {
    pageWhere.AND = andConditions;
  }

  const cursorId = options.cursor ? String(options.cursor).trim() : null;
  const [filteredTotalCount, rows] = await Promise.all([
    prisma.portalCatalogBoardItem.count({ where: pageWhere }),
    prisma.portalCatalogBoardItem.findMany({
      where: pageWhere,
      select: PUBLIC_BOARD_ITEM_SELECT,
      orderBy: [{ displayOrder: "asc" }, { publishedAt: "desc" }, { id: "asc" }],
      ...(cursorId
        ? { cursor: { id: cursorId }, skip: 1 }
        : { skip: (safePage - 1) * safeLimit }),
      take: safeLimit + 1,
    }),
  ]);

  const hasMore = rows.length > safeLimit;
  const sliced = hasMore ? rows.slice(0, safeLimit) : rows;
  const items = sliced.map(sanitizeClientCatalogBoardItem);
  const nextCursor = hasMore && sliced.length > 0 ? sliced[sliced.length - 1].id : null;
  const totalPages = Math.max(1, Math.ceil(filteredTotalCount / safeLimit));

  return {
    items,
    stats,
    totalCount,
    filteredTotalCount,
    pagination: {
      page: Math.min(safePage, totalPages),
      limit: safeLimit,
      totalCount,
      filteredTotalCount,
      totalPages,
      hasMore,
      nextCursor,
    },
    categoryFacets,
    templateFacets,
  };
}

export async function listStaffCatalogBoard(options?: {
  includeArchived?: boolean;
  cursor?: string | null;
  pageSize?: number | null;
  skipSuggestions?: boolean;
}): Promise<{
  items: StaffCatalogBoardItemView[];
  stats: ClientCatalogBoardStats;
  totalCount: number;
  publishedCount: number;
  draftCount: number;
  nextCursor: string | null;
  hasMore: boolean;
  inventorySuggestions: Array<{
    id: string;
    sku: string;
    nameAr: string;
    nameEn: string;
    grade: string | null;
    sellPrice: number;
    baseUnitCode: string;
    baseUnitLabel: string;
    sectorType: "HARVEST" | "COMMERCIAL";
    imageUrl: string | null;
    mediaGallery?: ItemMediaEntry[];
    shortVideoUrl?: string | null;
    videoPosterUrl?: string | null;
    videoDurationSec?: number | null;
  }>;
}> {
  if (!options?.cursor) {
    await syncPublishedCatalogStockTx(prisma).catch(() => null);
  }
  const archivedInvRows = options?.includeArchived
    ? ([] as Array<{ id: string }>)
    : await prisma.inventoryItem.findMany({
        where: { OR: [{ status: "ARCHIVED" }, { archivedAt: { not: null } }] },
        select: { id: true },
      });
  const archivedIds = archivedInvRows.map((a) => a.id);
  const visibilityWhere =
    archivedIds.length > 0
      ? {
          OR: [
            { inventoryItemId: null },
            { inventoryItemId: { notIn: archivedIds } },
          ],
        }
      : {};

  const safePageSize =
    options?.pageSize && Number.isFinite(options.pageSize) && options.pageSize > 0
      ? Math.min(2000, Math.max(50, Math.floor(options.pageSize)))
      : null;

  const [rows, totalCount, publishedCount, invRows] = await Promise.all([
    prisma.portalCatalogBoardItem.findMany({
      where: visibilityWhere,
      orderBy: [{ displayOrder: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
      ...(options?.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
      ...(safePageSize ? { take: safePageSize + 1 } : {}),
    }),
    prisma.portalCatalogBoardItem.count({ where: visibilityWhere }),
    prisma.portalCatalogBoardItem.count({
      where: { ...visibilityWhere, isPublished: true },
    }),
    options?.skipSuggestions
      ? Promise.resolve([])
      : prisma.inventoryItem.findMany({
          where: { isActive: true },
          select: {
            id: true,
            sku: true,
            nameAr: true,
            nameEn: true,
            grade: true,
            imageUrl: true,
            mediaGalleryJson: true,
            shortVideoUrl: true,
            videoPosterUrl: true,
            videoDurationSec: true,
            sectorType: true,
            wholesalePrice: true,
            retailPrice: true,
            baseUnit: { select: { code: true, nameAr: true } },
          },
          orderBy: { nameAr: "asc" },
        }),
  ]);

  const hasMore = Boolean(safePageSize && rows.length > safePageSize);
  const pageRows = hasMore && safePageSize ? rows.slice(0, safePageSize) : rows;
  const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

  const items: StaffCatalogBoardItemView[] = pageRows.map((row) => {
    const staffMedia = normalizeItemMedia({
      imageUrl: row.imageUrl ?? null,
      mediaGalleryJson: row.mediaGalleryJson ?? "[]",
      shortVideoUrl: row.shortVideoUrl ?? null,
      videoPosterUrl: row.videoPosterUrl ?? null,
      videoDurationSec: row.videoDurationSec ?? null,
    });
    return {
      ...sanitizeClientCatalogBoardItem(row),
      imageUrl: staffMedia.imageUrl,
      mediaGallery: staffMedia.mediaGallery,
      shortVideoUrl: staffMedia.shortVideoUrl,
      videoPosterUrl: staffMedia.videoPosterUrl,
      videoDurationSec: staffMedia.videoDurationSec,
      isPublished: Boolean(row.isPublished),
      publishedByName: row.publishedByName ?? null,
      createdByName: row.createdByName ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  const publishedOnly = items.filter((i) => i.isPublished);
  const draftCount = Math.max(0, totalCount - publishedCount);
  return {
    items,
    stats: computeClientCatalogBoardStats(publishedOnly),
    totalCount,
    publishedCount,
    draftCount,
    nextCursor,
    hasMore,
    inventorySuggestions: invRows.map((it) => {
      const itSector =
        String(it.sectorType || "").toUpperCase() === "COMMERCIAL"
          ? "COMMERCIAL"
          : String(it.sectorType || "").toUpperCase() === "HARVEST"
            ? "HARVEST"
            : resolveDefaultTradingSector();
      const itDefUnit = resolveDefaultUnitForSector(itSector);
      const sugMedia = normalizeItemMedia({
        imageUrl: it.imageUrl ?? null,
        mediaGalleryJson: it.mediaGalleryJson ?? "[]",
        shortVideoUrl: it.shortVideoUrl ?? null,
        videoPosterUrl: it.videoPosterUrl ?? null,
        videoDurationSec: it.videoDurationSec ?? null,
      });
      return {
        id: it.id,
        sku: it.sku,
        nameAr: it.nameAr,
        nameEn: it.nameEn,
        grade: it.grade,
        sellPrice: Number(it.wholesalePrice || it.retailPrice || 0),
        baseUnitCode: it.baseUnit?.code || itDefUnit.code,
        baseUnitLabel: it.baseUnit?.nameAr || itDefUnit.labelAr,
        sectorType: itSector,
        imageUrl: sugMedia.imageUrl,
        mediaGallery: sugMedia.mediaGallery,
        shortVideoUrl: sugMedia.shortVideoUrl,
        videoPosterUrl: sugMedia.videoPosterUrl,
        videoDurationSec: sugMedia.videoDurationSec,
      };
    }),
  };
}

export async function upsertStaffCatalogBoardItem(params: {
  id?: string;
  inventoryItemId?: string | null;
  harvestBatchId?: string | null;
  projectId?: string | null;
  harvestName?: string | null;
  sku?: string | null;
  titleAr: string;
  titleEn?: string | null;
  gradeLabel?: string;
  categoryLabel?: string;
  sectorType?: string;
  categoryGroup?: string;
  saleMode?: string;
  producerCompany?: string | null;
  countryOfOrigin?: string | null;
  productionDate?: string | null;
  expiryDate?: string | null;
  imageUrl?: string | null;
  mediaGallery?: ItemMediaEntry[];
  mediaGalleryJson?: string | null;
  shortVideoUrl?: string | null;
  videoPosterUrl?: string | null;
  videoDurationSec?: number | null;
  taxRate?: number;
  unitCode?: string;
  unitLabel?: string;
  customUnitLabel?: string | null;
  unitPrice: number;
  bulkUnitLabel?: string | null;
  partialUnitLabel?: string | null;
  partialUnitPrice?: number;
  multiplierToBase?: number;
  publishedQty?: number | null;
  remainingQty?: number | null;
  lowStockThreshold?: number;
  currency?: string;
  availabilityStatus?: string;
  pickupLocation?: string | null;
  freshnessLabel?: string;
  effectiveDate?: string | null;
  validityNote?: string | null;
  displayOrder?: number;
  isPublished?: boolean;
  notes?: string | null;
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<StaffCatalogBoardItemView> {
  const titleAr = String(params.titleAr || "").trim();
  if (titleAr.length < 2) {
    throw new Error("يرجى إدخال اسم الصنف (حرفان على الأقل)");
  }

  const unitPrice = Math.max(0, Number(params.unitPrice) || 0);
  const sectorType =
    String(params.sectorType || "").trim().toUpperCase() === "COMMERCIAL"
      ? "COMMERCIAL"
      : String(params.sectorType || "").trim().toUpperCase() === "HARVEST"
        ? "HARVEST"
        : resolveDefaultTradingSector();
  const defUnit = resolveDefaultUnitForSector(sectorType);
  const unitCode = String(params.unitCode || defUnit.code).trim().toUpperCase() || defUnit.code;
  const customUnitLabel = params.customUnitLabel?.trim() || null;
  if (unitCode === "OTHER" && !customUnitLabel) {
    throw new Error("يرجى كتابة اسم الوحدة المخصصة عند اختيار (أخرى)");
  }

  const categoryGroup = String(
    params.categoryGroup || (sectorType === "COMMERCIAL" ? "GENERAL_COMMERCIAL" : "HARVEST")
  )
    .trim()
    .toUpperCase();
  const saleModeRaw = String(params.saleMode || "BOTH").trim().toUpperCase();
  const saleMode =
    saleModeRaw === "BULK" || saleModeRaw === "PARTIAL" ? saleModeRaw : "BOTH";

  const publishedQty =
    params.publishedQty !== undefined && params.publishedQty !== null
      ? Math.max(0, Number(params.publishedQty) || 0)
      : undefined;
  const remainingQty =
    params.remainingQty !== undefined && params.remainingQty !== null
      ? Math.max(0, Number(params.remainingQty) || 0)
      : publishedQty;

  const availabilityStatus = normalizeAvailability(params.availabilityStatus);
  const effectiveDate = params.effectiveDate?.trim()
    ? params.effectiveDate.trim().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const isPublished = Boolean(params.isPublished);
  const now = new Date();

  const payload = {
    inventoryItemId: params.inventoryItemId?.trim() || null,
    harvestBatchId: params.harvestBatchId?.trim() || null,
    projectId: params.projectId?.trim() || null,
    harvestName: params.harvestName?.trim() || null,
    sku: params.sku?.trim() || null,
    titleAr,
    titleEn: params.titleEn?.trim() || null,
    gradeLabel: String(params.gradeLabel || "درجة أولى").trim() || "درجة أولى",
    categoryLabel: String(params.categoryLabel || "أصناف عامة").trim() || "أصناف عامة",
    sectorType,
    categoryGroup,
    saleMode,
    producerCompany: params.producerCompany?.trim() || null,
    countryOfOrigin: params.countryOfOrigin?.trim() || null,
    productionDate: params.productionDate?.trim() ? params.productionDate.trim().slice(0, 10) : null,
    expiryDate: params.expiryDate?.trim() ? params.expiryDate.trim().slice(0, 10) : null,
    ...(params.imageUrl !== undefined ? { imageUrl: params.imageUrl?.trim() || null } : {}),
    ...(params.mediaGallery !== undefined
      ? { mediaGalleryJson: serializeMediaGallery(params.mediaGallery) }
      : params.mediaGalleryJson !== undefined && params.mediaGalleryJson !== null
        ? { mediaGalleryJson: serializeMediaGallery(normalizeItemMedia({ mediaGalleryJson: params.mediaGalleryJson }).mediaGallery) }
        : {}),
    ...(params.shortVideoUrl !== undefined ? { shortVideoUrl: params.shortVideoUrl?.trim() || null } : {}),
    ...(params.videoPosterUrl !== undefined ? { videoPosterUrl: params.videoPosterUrl?.trim() || null } : {}),
    ...(params.videoDurationSec !== undefined
      ? {
          videoDurationSec:
            params.videoDurationSec === null
              ? null
              : Math.min(15, Math.max(0, Number(params.videoDurationSec) || 0)),
        }
      : {}),
    taxRate: Math.max(0, Number(params.taxRate) || 0),
    unitCode,
    unitLabel:
      unitCode === "OTHER"
        ? customUnitLabel || "أخرى"
        : String(params.unitLabel || defUnit.labelAr).trim() || defUnit.labelAr,
    customUnitLabel: unitCode === "OTHER" ? customUnitLabel : null,
    unitPrice,
    bulkUnitLabel: params.bulkUnitLabel?.trim() || null,
    partialUnitLabel: params.partialUnitLabel?.trim() || null,
    partialUnitPrice: Math.max(0, Number(params.partialUnitPrice) || 0),
    multiplierToBase: Math.max(0.0001, Number(params.multiplierToBase) || 1),
    ...(publishedQty !== undefined ? { publishedQty } : {}),
    ...(remainingQty !== undefined ? { remainingQty } : {}),
    ...(params.lowStockThreshold !== undefined
      ? { lowStockThreshold: Math.max(0, Number(params.lowStockThreshold) || 5) }
      : {}),
    currency: String(params.currency || "YER").trim().toUpperCase() || "YER",
    availabilityStatus,
    pickupLocation: params.pickupLocation?.trim() || null,
    freshnessLabel: String(params.freshnessLabel || "قائمة أسعار اليوم").trim() || "قائمة أسعار اليوم",
    effectiveDate,
    validityNote: params.validityNote?.trim() || null,
    displayOrder: Math.max(1, Math.round(Number(params.displayOrder) || 1)),
    isPublished,
    notes: params.notes?.trim() || null,
  };

  const saved = await prisma.$transaction(async (tx) => {
    let targetBoardId = params.id ? String(params.id).trim() : null;
    let resolvedInventoryItemId = payload.inventoryItemId;
    let resolvedSku = payload.sku;

    if (sectorType === "COMMERCIAL" && !payload.harvestBatchId) {
      const backed = await ensureBackingInventoryItemForBoardTx(tx, {
        boardId: targetBoardId,
        inventoryItemId: payload.inventoryItemId,
        tenantSlug: params.tenantSlug || "default",
        sku: payload.sku,
        titleAr: payload.titleAr,
        titleEn: payload.titleEn,
        gradeLabel: payload.gradeLabel,
        categoryLabel: payload.categoryLabel,
        sectorType,
        saleMode,
        unitCode,
        unitLabel: payload.unitLabel,
        unitPrice,
        partialUnitPrice: payload.partialUnitPrice,
        multiplierToBase: payload.multiplierToBase,
        producerCompany: payload.producerCompany,
        countryOfOrigin: payload.countryOfOrigin,
        productionDate: payload.productionDate,
        expiryDate: payload.expiryDate,
        imageUrl: params.imageUrl,
        mediaGalleryJson:
          params.mediaGallery !== undefined
            ? serializeMediaGallery(params.mediaGallery)
            : params.mediaGalleryJson,
        shortVideoUrl: params.shortVideoUrl,
        videoPosterUrl: params.videoPosterUrl,
        videoDurationSec: params.videoDurationSec,
        taxRate: payload.taxRate,
        lowStockThreshold: params.lowStockThreshold,
        remainingQty: payload.remainingQty,
        isPublished,
      });
      resolvedInventoryItemId = backed.inventoryItemId;
      resolvedSku = backed.sku ?? payload.sku;
      if (!targetBoardId && backed.matchedBoardId) {
        targetBoardId = backed.matchedBoardId;
      }
    }

    const syncedPayload = {
      ...payload,
      inventoryItemId: resolvedInventoryItemId,
      sku: resolvedSku,
    };

    const existing = targetBoardId
      ? await tx.portalCatalogBoardItem.findUnique({ where: { id: targetBoardId } })
      : null;

    const record = existing
      ? await tx.portalCatalogBoardItem.update({
        where: { id: existing.id },
        data: {
          ...syncedPayload,
          ...(isPublished && !existing.isPublished
            ? {
              publishedAt: now,
              publishedById: params.actor.userId ?? null,
              publishedByName: params.actor.userDisplay,
            }
            : !isPublished
              ? { publishedAt: null }
              : {}),
        },
      })
      : await tx.portalCatalogBoardItem.create({
        data: {
          ...syncedPayload,
          publishedAt: isPublished ? now : null,
          publishedById: isPublished ? (params.actor.userId ?? null) : null,
          publishedByName: isPublished ? params.actor.userDisplay : null,
          createdById: params.actor.userId ?? null,
          createdByName: params.actor.userDisplay,
        },
      });

    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: isPublished ? "PORTAL_CATALOG_PUBLISHED" : "PORTAL_CATALOG_DRAFT_SAVED",
      entityReference: record.id,
      details: `[tenant:${params.tenantSlug || "default"}] ${existing ? "تحديث" : "إنشاء"
        } بطاقة صنف في لوحة البوابة: ${record.titleAr} (${record.gradeLabel}) بسعر ${unitPrice} ${record.currency} — ${isPublished ? "منشور للعملاء" : "مسودة داخلية"
        }`,
    });

    return record;
  });

  return {
    ...sanitizeClientCatalogBoardItem(saved),
    isPublished: Boolean(saved.isPublished),
    publishedByName: saved.publishedByName ?? null,
    createdByName: saved.createdByName ?? null,
    updatedAt: saved.updatedAt.toISOString(),
  };
}

export async function setCatalogBoardPublishState(params: {
  ids: string[];
  publish: boolean;
  freshnessLabel?: string;
  effectiveDate?: string;
  validityNote?: string;
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<{ count: number }> {
  const cleanIds = Array.from(new Set(params.ids.map((x) => x.trim()).filter(Boolean)));
  const now = new Date();
  const updateData = {
    isPublished: params.publish,
    publishedAt: params.publish ? now : null,
    ...(params.publish
      ? {
        publishedById: params.actor.userId ?? null,
        publishedByName: params.actor.userDisplay,
      }
      : {}),
    ...(params.freshnessLabel?.trim()
      ? { freshnessLabel: params.freshnessLabel.trim() }
      : {}),
    ...(params.effectiveDate?.trim()
      ? { effectiveDate: params.effectiveDate.trim().slice(0, 10) }
      : {}),
    ...(params.validityNote !== undefined
      ? { validityNote: params.validityNote.trim() || null }
      : {}),
  };

  let totalUpdated = 0;
  if (cleanIds.length === 0) {
    const res = await prisma.$transaction(async (tx) => {
      const updated = await tx.portalCatalogBoardItem.updateMany({ where: {}, data: updateData });
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay,
        userRole: params.actor.userRole,
        actionType: params.publish ? "PORTAL_CATALOG_BATCH_PUBLISH" : "PORTAL_CATALOG_BATCH_UNPUBLISH",
        entityReference: "ALL",
        details: `[tenant:${params.tenantSlug || "default"}] ${params.publish ? "نشر للعملاء" : "إيقاف نشر"} عدد ${updated.count} صنفاً (${params.freshnessLabel || "قائمة أسعار اليوم"})`,
      });
      return updated.count;
    });
    totalUpdated = res;
  } else {
    const CHUNK = 500;
    for (let i = 0; i < cleanIds.length; i += CHUNK) {
      const slice = cleanIds.slice(i, i + CHUNK);
      const res = await prisma.portalCatalogBoardItem.updateMany({
        where: { id: { in: slice } },
        data: updateData,
      });
      totalUpdated += res.count;
    }
    await prisma.$transaction(async (tx) => {
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay,
        userRole: params.actor.userRole,
        actionType: params.publish ? "PORTAL_CATALOG_BATCH_PUBLISH" : "PORTAL_CATALOG_BATCH_UNPUBLISH",
        entityReference: cleanIds.length <= 20 ? cleanIds.join(",") : `COUNT:${cleanIds.length}`,
        details: `[tenant:${params.tenantSlug || "default"}] ${params.publish ? "نشر للعملاء" : "إيقاف نشر"} عدد ${totalUpdated} صنفاً (${params.freshnessLabel || "قائمة أسعار اليوم"})`,
      });
    });
  }

  return { count: totalUpdated };
}

export async function seedCatalogBoardFromInventory(params: {
  tenantSlug?: string;
  freshnessLabel?: string;
  effectiveDate?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<{ createdCount: number }> {
  const res = await reconcileTenantUnifiedCatalog(prisma, params.tenantSlug || "default");
  if (res.createdBoardCards > 0) {
    await prisma.$transaction(async (tx) => {
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userDisplay,
        userRole: params.actor.userRole,
        actionType: "PORTAL_CATALOG_SEEDED",
        entityReference: `COUNT:${res.createdBoardCards}`,
        details: `[tenant:${params.tenantSlug || "default"}] مزامنة واستيراد ${res.createdBoardCards} صنفاً مع الكتالوج الموحد`,
      });
    });
  }
  return { createdCount: res.createdBoardCards };
}

export async function deleteStaffCatalogBoardItem(params: {
  id: string;
  tenantSlug?: string;
  referencedPolicy?: "ARCHIVE" | "SKIP";
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<void> {
  const existing = await prisma.portalCatalogBoardItem.findUnique({ where: { id: params.id } });
  if (!existing) throw new Error("بطاقة الصنف غير موجودة");

  await bulkDeleteUnifiedCatalogItems({
    boardItemIds: [existing.id],
    referencedPolicy: params.referencedPolicy || "ARCHIVE",
    tenantSlug: params.tenantSlug || "default",
    actor: params.actor,
  });
}

export async function setCatalogBoardAvailabilityState(params: {
  ids: string[];
  availabilityStatus: "AVAILABLE" | "LIMITED" | "UNAVAILABLE";
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}): Promise<{ count: number }> {
  const cleanIds = Array.from(new Set(params.ids.map((x) => x.trim()).filter(Boolean)));
  if (cleanIds.length === 0) return { count: 0 };

  let totalUpdated = 0;
  const CHUNK = 500;
  for (let i = 0; i < cleanIds.length; i += CHUNK) {
    const slice = cleanIds.slice(i, i + CHUNK);
    const updated = await prisma.portalCatalogBoardItem.updateMany({
      where: { id: { in: slice } },
      data: { availabilityStatus: params.availabilityStatus },
    });
    totalUpdated += updated.count;
  }

  await prisma.$transaction(async (tx) => {
    await appendAuditLogTx(tx, {
      userId: params.actor.userId,
      userDisplay: params.actor.userDisplay,
      userRole: params.actor.userRole,
      actionType: "PORTAL_CATALOG_BATCH_AVAILABILITY",
      entityReference: cleanIds.length <= 20 ? cleanIds.join(",") : `COUNT:${cleanIds.length}`,
      details: `[tenant:${params.tenantSlug || "default"}] تحديث حالة التوفر إلى (${params.availabilityStatus}) لعدد ${totalUpdated} صنفاً`,
    });
  });

  return { count: totalUpdated };
}

export async function bulkDeleteCatalogBoardItems(params: {
  ids: string[];
  referencedPolicy?: "ARCHIVE" | "SKIP";
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  const cleanIds = params.ids.map((x) => x.trim()).filter(Boolean);
  if (cleanIds.length === 0) {
    return {
      count: 0,
      deletedCount: 0,
      permanentlyDeletedCount: 0,
      archivedCount: 0,
      skippedCount: 0,
      referencedItems: [],
      message: "لم يتم تحديد أصناف للحذف",
    };
  }
  const res = await bulkDeleteUnifiedCatalogItems({
    boardItemIds: cleanIds,
    referencedPolicy: params.referencedPolicy || "ARCHIVE",
    tenantSlug: params.tenantSlug || "default",
    actor: params.actor,
  });
  return {
    ...res,
    count: res.deletedCount + res.archivedCount,
  };
}
