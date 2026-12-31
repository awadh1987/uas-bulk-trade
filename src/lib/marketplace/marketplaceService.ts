import { prisma } from "@/lib/prisma";
import {
  buildTenantMarketplaceUrl,
  buildTenantWorkspaceUrl,
  isInfraDnsHostSlug,
  isReservedOrInfraTenantSlug,
  listRegisteredTenants,
  resolveTenantBySlugAsync,
  runWithTenant,
  syncTenantRegistryWithDb,
  type TenantMetadata,
} from "@/lib/tenant";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import { normalizeCommercialLandingCopy } from "@/lib/commercialLandingCopy";
import { isSyntheticPublicTenant } from "@/lib/testRecordHygiene";
import { normalizeCatalogSearchText } from "@/lib/catalog/catalogSearchEngine";
import { LEGACY_CLOUD_DOMAIN } from "@/lib/serverConnection";

export interface MarketplaceMerchantDto {
  slug: string;
  nameAr: string;
  nameEn: string;
  tenantUrl: string;
  marketplaceUrl: string;
  logoUrl: string | null;
  brandColor: string;
  sector: string;
  taglineAr: string;
  taglineEn: string;
  publishedItemCount: number;
  warehouseCount: number;
  whatsappPhone?: string | null;
}

export interface TenantStorefrontBrandingDto {
  tenantSlug: string;
  tenantId: string;
  nameAr: string;
  nameEn: string;
  legalNameAr: string;
  legalNameEn: string;
  brandShortMark: string;
  logoUrl: string | null;
  effectiveLogoUrl: string;
  faviconUrl: string | null;
  effectiveFaviconUrl: string;
  brandColor: string;
  accentColor: string;
  whiteLabelEnabled: boolean;
  defaultTheme: string;
  defaultLang: "ar" | "en";
  taglineAr: string;
  taglineEn: string;
  descriptionAr: string;
  descriptionEn: string;
  whatsappPhone: string | null;
  contactPhone: string | null;
  contactAddress: string | null;
  supportEmail: string | null;
  tenantUrl: string;
  marketplaceUrl: string;
}

export interface MarketplaceItemUnitDto {
  unitCode: string;
  labelAr: string;
  labelEn: string;
  factorToBase: number;
  wholesalePrice: number;
  retailPrice: number;
}

export interface MarketplaceCatalogItemDto {
  tenantSlug: string;
  tenantNameAr: string;
  tenantNameEn: string;
  tenantLogoUrl: string | null;
  tenantBrandColor: string;
  tenantWhatsAppPhone?: string | null;
  itemId: string;
  boardItemId: string | null;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  category: string;
  baseUnit: string;
  units: MarketplaceItemUnitDto[];
  inStock: boolean;
  availabilityStatus: "AVAILABLE" | "LIMITED" | "UNAVAILABLE";
  currency: string;
  imageUrl: string | null;
}

export interface MarketplaceCategoryFacetDto {
  name: string;
  count: number;
}

export interface MarketplaceQueryParams {
  rootDomain?: string;
  q?: string | null;
  tenantSlug?: string | null;
  lockedTenantSlug?: string | null;
  category?: string | null;
  page?: number;
  pageSize?: number;
  bypassCache?: boolean;
}

export interface MarketplaceQueryResult {
  merchants: MarketplaceMerchantDto[];
  categories: MarketplaceCategoryFacetDto[];
  items: MarketplaceCatalogItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  generatedAt: string;
}

interface MarketplaceSnapshot {
  merchants: MarketplaceMerchantDto[];
  items: MarketplaceCatalogItemDto[];
  cachedAtMs: number;
  generatedAt: string;
}

const MARKETPLACE_CACHE_TTL_MS = 30_000;
const MARKETPLACE_MAX_CONCURRENCY = 4;
const snapshotCache = new Map<string, MarketplaceSnapshot>();

export function invalidateMarketplaceCache(): void {
  snapshotCache.clear();
}

function toSafePublicLogoUrl(raw: string | null | undefined, slug: string): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) {
    return `/api/public/tenant/logo?slug=${encodeURIComponent(slug)}`;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return null;
}

function toSafePublicImageUrl(raw: string | null | undefined): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/public/") || trimmed.startsWith("/uploads/") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return null;
}

function resolvePublicTenantUrl(meta: TenantMetadata, rootDomain: string): string {
  if (meta.slug === "default") {
    return `https://${rootDomain}`;
  }
  const rawUrl = meta.tenantUrl || "";
  const legacyRe = new RegExp(`\\.${LEGACY_CLOUD_DOMAIN.replace(/\./g, "\\.")}(?=\\/|$)`, "i");
  const shouldRewrite =
    !rawUrl ||
    (rootDomain !== LEGACY_CLOUD_DOMAIN && legacyRe.test(rawUrl)) ||
    (rootDomain !== "trading-ye.online" && /\.trading-ye\.online(\/|$)/i.test(rawUrl));
  return shouldRewrite ? buildTenantWorkspaceUrl(meta.slug, rootDomain) : rawUrl;
}

function toNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function normalizeAvailability(raw: string | null | undefined, inStock: boolean): "AVAILABLE" | "LIMITED" | "UNAVAILABLE" {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "UNAVAILABLE" || s === "OUT_OF_STOCK") return "UNAVAILABLE";
  if (s === "LIMITED") return "LIMITED";
  return inStock ? "AVAILABLE" : "UNAVAILABLE";
}

async function runWithConcurrency<T, R>(
  list: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(list.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function collectTenantMarketplaceData(
  meta: TenantMetadata,
  rootDomain: string
): Promise<{ merchant: MarketplaceMerchantDto; items: MarketplaceCatalogItemDto[] } | null> {
  const slug = String(meta.slug || meta.tenantId || "").trim().toLowerCase();
  if (!slug || slug === "default") return null;

  try {
    return await runWithTenant(slug, async () => {
      const [profile, warehouseCount, boardRows, activeItems] = await Promise.all([
        prisma.enterpriseProfile
          .findUnique({
            where: { id: "default" },
            select: {
              legalNameAr: true,
              legalNameEn: true,
              brandDisplayNameAr: true,
              brandDisplayNameEn: true,
              whiteLabelEnabled: true,
              logoUrl: true,
              logoLightUrl: true,
              enterpriseLogoCustomUrl: true,
              primaryColor: true,
              brandColor: true,
              taglineAr: true,
              taglineEn: true,
              contactWhatsApp: true,
              contactPhone: true,
              phone: true,
            },
          })
          .catch(() => null),
        prisma.warehouse.count({ where: { isActive: true } }).catch(() => 0),
        prisma.portalCatalogBoardItem
          .findMany({
            where: {
              isPublished: true,
              sectorType: { not: "HARVEST" },
            },
            orderBy: [{ displayOrder: "asc" }, { createdAt: "desc" }],
            select: {
              id: true,
              inventoryItemId: true,
              sku: true,
              titleAr: true,
              titleEn: true,
              categoryLabel: true,
              unitCode: true,
              unitLabel: true,
              unitPrice: true,
              bulkUnitLabel: true,
              partialUnitLabel: true,
              partialUnitPrice: true,
              multiplierToBase: true,
              remainingQty: true,
              currency: true,
              availabilityStatus: true,
              imageUrl: true,
            },
          })
          .catch(() => []),
        prisma.inventoryItem
          .findMany({
            where: {
              isActive: true,
              status: "ACTIVE",
              archivedAt: null,
            },
            select: {
              id: true,
              sku: true,
              barcode: true,
              nameAr: true,
              nameEn: true,
              wholesalePrice: true,
              retailPrice: true,
              imageUrl: true,
              category: {
                select: {
                  nameAr: true,
                  nameEn: true,
                },
              },
              baseUnit: {
                select: {
                  code: true,
                  nameAr: true,
                  nameEn: true,
                },
              },
              conversions: {
                where: { isActive: true },
                orderBy: { sortOrder: "asc" },
                select: {
                  unitCode: true,
                  unitName: true,
                  customUnitLabel: true,
                  factorToBase: true,
                  multiplierToBase: true,
                  sellPrice: true,
                  bulkUnitPrice: true,
                  partialUnitPrice: true,
                  unit: {
                    select: {
                      code: true,
                      nameAr: true,
                      nameEn: true,
                    },
                  },
                },
              },
              balances: {
                select: {
                  availableBaseQty: true,
                  onHandBaseQty: true,
                  qtyOnHandBase: true,
                  reservedBaseQty: true,
                },
              },
            },
          })
          .catch(() => []),
      ]);

      const nameAr =
        (profile?.whiteLabelEnabled ? profile.brandDisplayNameAr : null) ||
        meta.nameAr ||
        profile?.legalNameAr ||
        meta.companyName ||
        slug;
      const nameEn =
        (profile?.whiteLabelEnabled ? profile.brandDisplayNameEn : null) ||
        meta.nameEn ||
        profile?.legalNameEn ||
        meta.companyName ||
        slug;
      const logoUrl = toSafePublicLogoUrl(
        meta.logoUrl || profile?.logoLightUrl || profile?.enterpriseLogoCustomUrl || profile?.logoUrl,
        slug
      );
      const brandColor = meta.brandColor || profile?.primaryColor || profile?.brandColor || "#059669";
      const sector = meta.sector || "GENERAL_TRADING";
      const taglineAr = meta.taglineAr || profile?.taglineAr || "";
      const taglineEn = meta.taglineEn || profile?.taglineEn || "";
      const rawWa = String(
        profile?.contactWhatsApp || profile?.contactPhone || profile?.phone || ""
      ).replace(/[^\d+]/g, "");
      const whatsappPhone = rawWa.replace(/^\+/, "").length >= 7 ? rawWa.replace(/^\+/, "") : null;

      const itemById = new Map(activeItems.map((it) => [it.id, it]));
      const itemBySku = new Map(activeItems.map((it) => [it.sku.trim().toLowerCase(), it]));
      const catalogItems: MarketplaceCatalogItemDto[] = [];
      const seenInventoryIds = new Set<string>();

      for (const b of boardRows) {
        const inv =
          (b.inventoryItemId ? itemById.get(b.inventoryItemId) : undefined) ||
          (b.sku ? itemBySku.get(b.sku.trim().toLowerCase()) : undefined) ||
          null;
        if (inv) seenInventoryIds.add(inv.id);

        const units: MarketplaceItemUnitDto[] = [];
        const baseUnitCode = inv?.baseUnit?.code || b.unitCode || "PIECE";
        const mult = Math.max(1, toNum(b.multiplierToBase) || 1);
        const boardWholesale = toNum(b.unitPrice);
        const boardRetail = toNum(b.partialUnitPrice) || (mult > 0 ? toNum(boardWholesale / mult) : boardWholesale);

        if (inv && inv.conversions.length > 0) {
          for (const uc of inv.conversions) {
            const f = Math.max(0.0001, toNum(uc.factorToBase) || toNum(uc.multiplierToBase) || 1);
            const uCode = uc.unitCode || uc.unit?.code || baseUnitCode;
            const uLabelAr = uc.customUnitLabel || uc.unitName || uc.unit?.nameAr || uCode;
            const uLabelEn = uc.unit?.nameEn || uLabelAr;
            const wPrice =
              toNum(uc.bulkUnitPrice) ||
              toNum(uc.sellPrice) ||
              toNum(toNum(inv.wholesalePrice) * f) ||
              boardWholesale;
            const rPrice =
              toNum(uc.partialUnitPrice) ||
              toNum(uc.sellPrice) ||
              toNum(toNum(inv.retailPrice) * f) ||
              boardRetail;
            units.push({
              unitCode: uCode,
              labelAr: uLabelAr,
              labelEn: uLabelEn,
              factorToBase: f,
              wholesalePrice: wPrice,
              retailPrice: rPrice,
            });
          }
        } else {
          units.push({
            unitCode: b.unitCode || baseUnitCode,
            labelAr: b.bulkUnitLabel || b.unitLabel || baseUnitCode,
            labelEn: b.unitCode || baseUnitCode,
            factorToBase: mult,
            wholesalePrice: boardWholesale,
            retailPrice: boardRetail,
          });
          if (mult > 1 && b.partialUnitLabel) {
            units.push({
              unitCode: baseUnitCode,
              labelAr: b.partialUnitLabel,
              labelEn: inv?.baseUnit?.nameEn || baseUnitCode,
              factorToBase: 1,
              wholesalePrice: boardRetail,
              retailPrice: boardRetail,
            });
          }
        }

        const stockAvailFromBalances = inv
          ? inv.balances.reduce((sum, sb) => {
              const avail =
                toNum(sb.availableBaseQty) ||
                Math.max(0, (toNum(sb.onHandBaseQty) || toNum(sb.qtyOnHandBase)) - toNum(sb.reservedBaseQty));
              return sum + Math.max(0, avail);
            }, 0)
          : null;
        const boardRemaining = b.remainingQty !== null && b.remainingQty !== undefined ? toNum(b.remainingQty) : null;
        const rawAvail = String(b.availabilityStatus || "AVAILABLE").toUpperCase();
        const inStock =
          rawAvail !== "UNAVAILABLE" &&
          rawAvail !== "OUT_OF_STOCK" &&
          (boardRemaining === null || boardRemaining > 0) &&
          (stockAvailFromBalances === null || stockAvailFromBalances >= 0);

        catalogItems.push({
          tenantSlug: slug,
          tenantNameAr: nameAr,
          tenantNameEn: nameEn,
          tenantLogoUrl: logoUrl,
          tenantBrandColor: brandColor,
          tenantWhatsAppPhone: whatsappPhone,
          itemId: inv?.id || b.inventoryItemId || b.id,
          boardItemId: b.id,
          sku: b.sku || inv?.sku || b.id,
          barcode: inv?.barcode || null,
          nameAr: b.titleAr || inv?.nameAr || "",
          nameEn: b.titleEn || inv?.nameEn || null,
          category: b.categoryLabel || inv?.category?.nameAr || "أصناف عامة",
          baseUnit: baseUnitCode,
          units,
          inStock,
          availabilityStatus: normalizeAvailability(b.availabilityStatus, inStock),
          currency: b.currency || "YER",
          imageUrl: toSafePublicImageUrl(b.imageUrl || inv?.imageUrl),
        });
      }

      // Strictly publish only explicit PortalCatalogBoardItem rows (isPublished = true)
      if (false && boardRows.length === 0 && activeItems.length > 0) {
        for (const inv of activeItems) {
          if (seenInventoryIds.has(inv.id)) continue;
          const wPrice = toNum(inv.wholesalePrice);
          const rPrice = toNum(inv.retailPrice);
          if (wPrice <= 0 && rPrice <= 0) continue;

          const baseUnitCode = inv.baseUnit?.code || "PIECE";
          const units: MarketplaceItemUnitDto[] =
            inv.conversions.length > 0
              ? inv.conversions.map((uc) => {
                  const f = Math.max(0.0001, toNum(uc.factorToBase) || toNum(uc.multiplierToBase) || 1);
                  const uCode = uc.unitCode || uc.unit?.code || baseUnitCode;
                  const uLabelAr = uc.customUnitLabel || uc.unitName || uc.unit?.nameAr || uCode;
                  return {
                    unitCode: uCode,
                    labelAr: uLabelAr,
                    labelEn: uc.unit?.nameEn || uLabelAr,
                    factorToBase: f,
                    wholesalePrice: toNum(uc.bulkUnitPrice) || toNum(uc.sellPrice) || toNum(wPrice * f),
                    retailPrice: toNum(uc.partialUnitPrice) || toNum(uc.sellPrice) || toNum(rPrice * f),
                  };
                })
              : [
                  {
                    unitCode: baseUnitCode,
                    labelAr: inv.baseUnit?.nameAr || "حبة",
                    labelEn: inv.baseUnit?.nameEn || baseUnitCode,
                    factorToBase: 1,
                    wholesalePrice: wPrice || rPrice,
                    retailPrice: rPrice || wPrice,
                  },
                ];

          const netQty = inv.balances.reduce((sum, sb) => {
            const avail =
              toNum(sb.availableBaseQty) ||
              Math.max(0, (toNum(sb.onHandBaseQty) || toNum(sb.qtyOnHandBase)) - toNum(sb.reservedBaseQty));
            return sum + Math.max(0, avail);
          }, 0);
          const inStock = inv.balances.length === 0 ? true : netQty > 0;

          catalogItems.push({
            tenantSlug: slug,
            tenantNameAr: nameAr,
            tenantNameEn: nameEn,
            tenantLogoUrl: logoUrl,
            tenantBrandColor: brandColor,
            tenantWhatsAppPhone: whatsappPhone,
            itemId: inv.id,
            boardItemId: null,
            sku: inv.sku,
            barcode: inv.barcode || null,
            nameAr: inv.nameAr,
            nameEn: inv.nameEn || null,
            category: inv.category?.nameAr || "أصناف عامة",
            baseUnit: baseUnitCode,
            units,
            inStock,
            availabilityStatus: inStock ? "AVAILABLE" : "UNAVAILABLE",
            currency: "YER",
            imageUrl: toSafePublicImageUrl(inv.imageUrl),
          });
        }
      }

      const merchant: MarketplaceMerchantDto = {
        slug,
        nameAr,
        nameEn,
        tenantUrl: resolvePublicTenantUrl(meta, rootDomain),
        marketplaceUrl: buildTenantMarketplaceUrl(slug, rootDomain),
        logoUrl,
        brandColor,
        sector,
        taglineAr,
        taglineEn,
        publishedItemCount: catalogItems.length,
        warehouseCount,
        whatsappPhone,
      };

      return { merchant, items: catalogItems };
    });
  } catch (err) {
    console.warn(`[Marketplace] Skipped tenant "${slug}" due to read error:`, err);
    return null;
  }
}

async function getMarketplaceSnapshot(
  rootDomain: string,
  bypassCache = false
): Promise<MarketplaceSnapshot> {
  const cacheKey = rootDomain.toLowerCase();
  const cached = snapshotCache.get(cacheKey);
  if (!bypassCache && cached && Date.now() - cached.cachedAtMs < MARKETPLACE_CACHE_TTL_MS) {
    return cached;
  }

  await syncTenantRegistryWithDb().catch(() => {});
  const registered = listRegisteredTenants().filter((t) => {
    if (!t.slug) return false;
    if (t.status !== "ACTIVE") return false;
    if (t.showOnHomepage === false) return false;
    if (t.slug !== "default") {
      if (
        isInfraDnsHostSlug(t.slug) ||
        isInfraDnsHostSlug(t.tenantId) ||
        isReservedOrInfraTenantSlug(t.slug) ||
        isSyntheticPublicTenant(t)
      ) {
        return false;
      }
    }
    return true;
  });

  const collected = await runWithConcurrency(
    registered,
    MARKETPLACE_MAX_CONCURRENCY,
    (meta) => collectTenantMarketplaceData(meta, rootDomain)
  );

  const merchants: MarketplaceMerchantDto[] = [];
  const items: MarketplaceCatalogItemDto[] = [];

  for (const entry of collected) {
    if (!entry) continue;
    // Include `default` only when it has published items; include all other active merchants automatically
    if (entry.merchant.slug === "default" && entry.merchant.publishedItemCount === 0) {
      continue;
    }
    merchants.push(entry.merchant);
    items.push(...entry.items);
  }

  merchants.sort((a, b) => {
    if (b.publishedItemCount !== a.publishedItemCount) {
      return b.publishedItemCount - a.publishedItemCount;
    }
    return a.slug.localeCompare(b.slug);
  });

  const snapshot: MarketplaceSnapshot = {
    merchants,
    items,
    cachedAtMs: Date.now(),
    generatedAt: new Date().toISOString(),
  };
  snapshotCache.set(cacheKey, snapshot);
  return snapshot;
}

export async function listMarketplaceMerchantsSummary(
  rootDomain = "trading-ye.online",
  bypassCache = false
): Promise<MarketplaceMerchantDto[]> {
  const snapshot = await getMarketplaceSnapshot(rootDomain, bypassCache);
  return snapshot.merchants;
}

export async function getPublicMarketplaceItemByKey(params: {
  rootDomain?: string;
  itemKey: string;
  tenantSlug?: string | null;
  bypassCache?: boolean;
}): Promise<MarketplaceCatalogItemDto | null> {
  const cleanKey = String(params.itemKey || "").trim();
  if (!cleanKey) return null;
  const rootDomain = (params.rootDomain || "trading-ye.online").trim().toLowerCase();
  const tenantFilter = String(params.tenantSlug || "").trim().toLowerCase();
  const snapshot = await getMarketplaceSnapshot(rootDomain, Boolean(params.bypassCache));
  const lower = cleanKey.toLowerCase();

  const pool = tenantFilter
    ? snapshot.items.filter((it) => it.tenantSlug === tenantFilter)
    : snapshot.items;

  return (
    pool.find(
      (it) =>
        it.itemId === cleanKey ||
        it.boardItemId === cleanKey ||
        it.sku.toLowerCase() === lower ||
        (it.barcode && it.barcode.toLowerCase() === lower)
    ) || null
  );
}

export async function resolveTenantStorefrontBranding(
  rawSlug: string,
  rootDomain = "trading-ye.online"
): Promise<TenantStorefrontBrandingDto | null> {
  const cleanSlug = String(rawSlug || "").trim().toLowerCase();
  if (!cleanSlug || cleanSlug === "default") return null;
  if (isInfraDnsHostSlug(cleanSlug) || isReservedOrInfraTenantSlug(cleanSlug)) {
    return null;
  }

  await syncTenantRegistryWithDb().catch(() => {});
  const meta = await resolveTenantBySlugAsync(cleanSlug);
  if (!meta || meta.status !== "ACTIVE") {
    return null;
  }

  const effectiveRoot = String(rootDomain || "trading-ye.online").trim().toLowerCase();

  try {
    return await runWithTenant(meta.tenantId, async () => {
      const [rawProfile, settings] = await Promise.all([
        prisma.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null),
        prisma.systemSettings
          .findUnique({
            where: { id: "default" },
            select: { defaultTheme: true, defaultLang: true },
          })
          .catch(() => null),
      ]);

      const normalized = normalizeCommercialLandingCopy(rawProfile) || rawProfile;
      const effectiveSlug = meta.slug || cleanSlug;
      const brand = resolveEffectiveBrandInfo(normalized, effectiveSlug);

      const rawNameAr =
        (normalized?.whiteLabelEnabled ? normalized.brandDisplayNameAr : null) ||
        normalized?.legalNameAr ||
        meta.nameAr ||
        meta.companyName ||
        brand.brandDisplayNameAr ||
        effectiveSlug;
      const rawNameEn =
        (normalized?.whiteLabelEnabled ? normalized.brandDisplayNameEn : null) ||
        normalized?.legalNameEn ||
        meta.nameEn ||
        meta.companyName ||
        brand.brandDisplayNameEn ||
        effectiveSlug;

      const rawWa = String(
        normalized?.contactWhatsApp || normalized?.contactPhone || normalized?.phone || ""
      ).replace(/[^\d+]/g, "");
      const whatsappPhone = rawWa.replace(/^\+/, "").length >= 7 ? rawWa.replace(/^\+/, "") : null;
      const contactPhoneRaw = String(normalized?.contactPhone || normalized?.phone || "").trim();
      const contactAddressRaw = String(normalized?.contactAddress || normalized?.address || "").trim();
      const supportEmailRaw = String(normalized?.supportEmail || normalized?.email || "").trim();

      const taglineAr = String(normalized?.taglineAr || meta.taglineAr || "").trim();
      const taglineEn = String(normalized?.taglineEn || meta.taglineEn || "").trim();
      const descriptionAr =
        taglineAr ||
        String(normalized?.aboutMissionAr || normalized?.heroSubtitleAr || "").trim() ||
        `تصفح أصناف وعروض ${rawNameAr} المباشرة مع طلب فوري عبر السلة أو واتساب.`;
      const descriptionEn =
        taglineEn ||
        String(normalized?.aboutMissionEn || normalized?.heroSubtitleEn || "").trim() ||
        `Shop wholesale & retail catalog directly from ${rawNameEn} with fast cart & WhatsApp ordering.`;

      const surfaceTheme = String(normalized?.surfaceThemeDefault || "").trim().toLowerCase();
      const settingsTheme = String(settings?.defaultTheme || "emerald").trim().toLowerCase();
      const allowedThemes = new Set(["light", "dark", "emerald", "royal", "system"]);
      const defaultTheme = allowedThemes.has(surfaceTheme)
        ? surfaceTheme
        : allowedThemes.has(settingsTheme)
          ? settingsTheme
          : "emerald";
      const defaultLang: "ar" | "en" = settings?.defaultLang === "en" ? "en" : "ar";

      const safeLogoUrl = toSafePublicLogoUrl(
        normalized?.logoLightUrl ||
          normalized?.enterpriseLogoCustomUrl ||
          normalized?.logoUrl ||
          meta.logoUrl,
        effectiveSlug
      );

      return {
        tenantSlug: effectiveSlug,
        tenantId: meta.tenantId,
        nameAr: rawNameAr,
        nameEn: rawNameEn,
        legalNameAr: String(normalized?.legalNameAr || rawNameAr),
        legalNameEn: String(normalized?.legalNameEn || rawNameEn),
        brandShortMark: brand.brandShortMark,
        logoUrl: safeLogoUrl,
        effectiveLogoUrl: safeLogoUrl || brand.effectiveLogoUrl,
        faviconUrl: brand.customFaviconUrl,
        effectiveFaviconUrl: brand.effectiveFaviconUrl,
        brandColor: brand.primaryColor || meta.brandColor || "#059669",
        accentColor: brand.accentColor || brand.primaryColor || "#059669",
        whiteLabelEnabled: Boolean(normalized?.whiteLabelEnabled),
        defaultTheme,
        defaultLang,
        taglineAr,
        taglineEn,
        descriptionAr,
        descriptionEn,
        whatsappPhone,
        contactPhone: contactPhoneRaw || null,
        contactAddress: contactAddressRaw || null,
        supportEmail: supportEmailRaw || null,
        tenantUrl: resolvePublicTenantUrl(meta, effectiveRoot),
        marketplaceUrl: buildTenantMarketplaceUrl(effectiveSlug, effectiveRoot),
      };
    });
  } catch (err) {
    console.warn(`[Marketplace] Could not resolve storefront branding for "${cleanSlug}":`, err);
    return null;
  }
}

export async function queryPublicMarketplace(
  params: MarketplaceQueryParams = {}
): Promise<MarketplaceQueryResult> {
  const rootDomain = (params.rootDomain || "trading-ye.online").trim().toLowerCase();
  const snapshot = await getMarketplaceSnapshot(rootDomain, Boolean(params.bypassCache));

  const lockedFilter = String(params.lockedTenantSlug || "").trim().toLowerCase();
  const tenantFilter = lockedFilter || String(params.tenantSlug || "").trim().toLowerCase();
  const categoryFilter = String(params.category || "").trim();
  const rawQuery = String(params.q || "").trim();
  const normQuery = rawQuery ? normalizeCatalogSearchText(rawQuery) : "";
  const lowerQuery = rawQuery.toLowerCase();

  const tenantScopedItems = tenantFilter
    ? snapshot.items.filter((it) => it.tenantSlug === tenantFilter)
    : snapshot.items;

  const categoryCounts = new Map<string, number>();
  for (const it of tenantScopedItems) {
    const cat = it.category || "أصناف عامة";
    categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
  }
  const categories: MarketplaceCategoryFacetDto[] = Array.from(categoryCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const filtered = tenantScopedItems.filter((it) => {
    if (categoryFilter && it.category !== categoryFilter) {
      return false;
    }
    if (!rawQuery) return true;
    const hayAr = normalizeCatalogSearchText(it.nameAr || "");
    const hayEn = (it.nameEn || "").toLowerCase();
    const haySku = (it.sku || "").toLowerCase();
    const hayBarcode = (it.barcode || "").toLowerCase();
    const hayTenant = normalizeCatalogSearchText(`${it.tenantNameAr} ${it.tenantNameEn} ${it.tenantSlug}`);
    return (
      (normQuery && hayAr.includes(normQuery)) ||
      hayEn.includes(lowerQuery) ||
      haySku.includes(lowerQuery) ||
      hayBarcode.includes(lowerQuery) ||
      (normQuery && hayTenant.includes(normQuery))
    );
  });

  const pageSize = Math.min(100, Math.max(1, Number(params.pageSize) || 24));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(params.page) || 1));
  const start = (page - 1) * pageSize;
  const pagedItems = filtered.slice(start, start + pageSize);
  const scopedMerchants = lockedFilter
    ? snapshot.merchants.filter((m) => m.slug === lockedFilter)
    : snapshot.merchants;

  return {
    merchants: scopedMerchants,
    categories,
    items: pagedItems,
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasMore: start + pagedItems.length < total,
    },
    generatedAt: snapshot.generatedAt,
  };
}
