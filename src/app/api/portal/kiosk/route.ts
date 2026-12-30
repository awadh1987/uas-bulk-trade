import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import {
  PORTAL_CATEGORY_TEMPLATES,
  buildTemplateFacetsFromCategories,
  normalizeTemplateKey,
  resolveTemplateKeyForCategory,
  type CatalogCategoryFacet,
} from "@/lib/clientPortal/catalogFacets";
import { listPublishedClientCatalogBoardPage } from "@/lib/clientPortal/catalogBoard";
import { searchTenantCatalogTypeahead } from "@/lib/catalog/catalogSearchEngine";
import { lookupBarcodeInTenantTx } from "@/lib/barcode/barcodeAccountingBridge";
import { buildCommercialTenantUnitOptions } from "@/components/sales/directSalesTypes";
import {
  verifyKioskDeviceToken,
  verifyKioskExitPin,
} from "@/lib/kiosk/kioskDeviceService";
import {
  getWalkInGateTicketById,
  registerWalkInGoods,
  requestWalkInGateEntry,
  submitDirectGoodsRegistration,
  submitStaffAssistedGoodsRegistration,
  transitionWalkInGateStatus,
  type WalkInGateTicketView,
} from "@/lib/kiosk/walkInGateEngine";
import {
  ingestKioskTelemetryHeartbeat,
  recordKioskAiEscalation,
} from "@/lib/kiosk/kioskLiveSessionEngine";
import {
  checkKioskAiRateLimit,
  runKioskCustomerAiAssist,
} from "@/lib/kiosk/kioskCustomerAiEngine";
import {
  lookupKioskInvoiceForAfterSale,
  normalizeAfterSaleRequestType,
  submitKioskAfterSaleRequest,
} from "@/lib/sales/afterSaleControlEngine";
import { submitKioskPortalAccountRequest } from "@/lib/sales/walkInCustomerPolicy";
import { listTenantPublicPaymentMethods } from "@/lib/payments/tenantPaymentMethodProjection";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

function extractKioskCredentials(req: NextRequest): { deviceId: string; token: string } {
  const headerDeviceId = (req.headers.get("x-kiosk-device-id") || "").trim();
  const headerToken = (req.headers.get("x-kiosk-token") || "").trim();
  if (headerDeviceId && headerToken) {
    return { deviceId: headerDeviceId, token: headerToken };
  }
  const authHeader = (req.headers.get("authorization") || "").trim();
  if (authHeader.toLowerCase().startsWith("kiosk ")) {
    const raw = authHeader.slice(6).trim();
    const sep = raw.indexOf(":");
    if (sep > 0) {
      return {
        deviceId: raw.slice(0, sep).trim(),
        token: raw.slice(sep + 1).trim(),
      };
    }
  }
  return { deviceId: headerDeviceId, token: headerToken };
}

/**
 * Strips any staff/accounting/internal fields so only safe customer-facing ticket state leaves the kiosk boundary.
 */
function sanitizeKioskTicketForCustomer(t: WalkInGateTicketView) {
  return {
    id: t.id,
    requestNumber: t.requestNumber,
    queueToken: t.queueToken,
    queueDate: t.queueDate,
    visitSessionId: t.visitSessionId,
    sessionSequence: t.sessionSequence,
    stagingHint: t.stagingHint,
    gateState: t.gateState,
    screenMode: t.screenMode,
    assistedMode: Boolean(t.assistedMode),
    assistedByUserId: t.assistedByUserId ?? null,
    assistedByName: t.assistedByName ?? null,
    expired: t.expired,
    expiresAt: t.expiresAt,
    customerName: t.customerName,
    customerPhone: t.customerPhone,
    isReturningCustomer: t.isReturningCustomer,
    isWalkInGuest: t.isWalkInGuest,
    currency: t.currency,
    totalEstimated: t.totalEstimated,
    totalConfirmed: t.totalConfirmed,
    paidAmount: t.paidAmount,
    balanceDue: t.balanceDue,
    tenderedCash: t.tenderedCash,
    changeDue: t.changeDue,
    invoiceNumber: t.invoiceNumber,
    receiptVoucherNumber: t.receiptVoucherNumber,
    qrVerificationHash: t.qrVerificationHash,
    hasUnlistedCustomItems: t.hasUnlistedCustomItems,
    preferredPaymentMethodId: t.preferredPaymentMethodId,
    preferredPaymentMethodLabelAr: t.preferredPaymentMethodLabelAr,
    preferredPaymentMethodChannelType: t.preferredPaymentMethodChannelType,
    paymentReference: t.paymentReference,
    lines: t.lines.map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      description: l.description,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      factorToBase: l.factorToBase,
      pricingMode: l.pricingMode || "QTY",
      requestedAmount: l.requestedAmount ?? null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      isUnlistedCustom: Boolean(l.isUnlistedCustom),
      notes: l.notes ?? null,
    })),
    createdAt: t.createdAt,
  };
}

export interface KioskUnitTier {
  unitCode: string;
  unitLabel: string;
  multiplierToBase: number;
  unitPrice: number;
  allowPartial?: boolean;
  stepQty?: number;
  minOrderQty?: number;
}

/**
 * Strictly deduplicates unit-tier chips by normalized `unitCode` AND normalized `unitLabel`,
 * preferring tiers with a non-zero price so a catalog card never renders duplicate unit buttons.
 */
function deduplicateKioskUnitTiers(rawTiers: KioskUnitTier[]): KioskUnitTier[] {
  const byCode = new Map<string, KioskUnitTier>();
  for (const tier of rawTiers) {
    const code = String(tier.unitCode || "PIECE").trim().toUpperCase() || "PIECE";
    const label = String(tier.unitLabel || "").trim() || (code === "CARTON" ? "كرتون" : "حبة");
    const mult = Math.max(0.0001, Number(tier.multiplierToBase) || 1);
    const price = Math.max(0, Number(tier.unitPrice) || 0);
    const clean: KioskUnitTier = {
      unitCode: code,
      unitLabel: label,
      multiplierToBase: mult,
      unitPrice: price,
      allowPartial: tier.allowPartial !== false,
      stepQty: tier.stepQty && tier.stepQty > 0 ? tier.stepQty : 1,
      minOrderQty: tier.minOrderQty && tier.minOrderQty > 0 ? tier.minOrderQty : 1,
    };
    const existing = byCode.get(code);
    if (!existing || (existing.unitPrice <= 0 && clean.unitPrice > 0)) {
      byCode.set(code, clean);
    }
  }

  // Secondary deduplication by normalized label + multiplier (prevents e.g. PIECE "حبة" and BASE "حبة" both showing)
  const byLabel = new Map<string, KioskUnitTier>();
  for (const tier of byCode.values()) {
    const normLabel = tier.unitLabel.replace(/\s+/g, " ").trim().toLowerCase();
    const labelKey = `${normLabel}:${Math.round(tier.multiplierToBase * 1000)}`;
    const existing = byLabel.get(labelKey);
    if (!existing || (existing.unitPrice <= 0 && tier.unitPrice > 0)) {
      byLabel.set(labelKey, tier);
    }
  }

  return Array.from(byLabel.values());
}

/**
 * Strictly customer-safe, mobile-windowed (60/page), category-faceted catalog projection for `/portal/kiosk`.
 * Wired directly to the same `listPublishedClientCatalogBoardPage` engine as `/client/portal/commercial`
 * (covering all 2,992+ published commercial items, 7 template tabs, sub-category chips, availability/unit filters,
 * and 1-letter normalized Arabic/English search), with seamless fallback to `searchTenantCatalogTypeahead`
 * when a tenant DB has active `InventoryItem`s without published board rows.
 * ZERO purchasePrice, avgUnitCostBase, minSellPrice, margin, vendor, or GL ledger fields.
 */
async function buildSanitizedKioskCatalog(params: {
  tenantSlug: string;
  query: string;
  templateKey?: string | null;
  category?: string | null;
  availability?: string | null;
  unitCode?: string | null;
  page: number;
  limit: number;
}) {
  const safeLimit = Math.min(100, Math.max(12, Math.floor(Number(params.limit) || 60)));
  const safePage = Math.max(1, Math.floor(Number(params.page) || 1));

  const paged = await listPublishedClientCatalogBoardPage({
    sectorType: "COMMERCIAL",
    category: params.category || null,
    templateKey: params.templateKey || null,
    unitCode: params.unitCode || null,
    availability: params.availability || null,
    search: params.query || null,
    page: safePage,
    limit: safeLimit,
  });

  if (paged.totalCount > 0) {
    // Enrich ONLY the current page's backing inventory items (<=100 rows) with safe public unit tiers & barcode.
    // Strictly NEVER selects purchasePrice, avgUnitCostBase, minSellPrice, or internal cost/margin columns.
    const invIds = paged.items
      .map((i) => i.inventoryItemId)
      .filter((id): id is string => Boolean(id));
    const invRows =
      invIds.length > 0
        ? await prisma.inventoryItem.findMany({
          where: { id: { in: invIds } },
          select: {
            id: true,
            sku: true,
            barcode: true,
            brand: true,
            wholesalePrice: true,
            retailPrice: true,
            allowPartial: true,
            stepQty: true,
            minOrderQty: true,
            baseUnit: { select: { code: true, nameAr: true } },
            conversions: {
              where: { isActive: true },
              select: {
                unitCode: true,
                unitName: true,
                customUnitLabel: true,
                factorToBase: true,
                multiplierToBase: true,
                sellPrice: true,
                bulkUnitPrice: true,
                partialUnitPrice: true,
                allowPartial: true,
                stepQty: true,
                minOrderQty: true,
                isDefaultSalesUnit: true,
                unit: { select: { code: true, nameAr: true } },
              },
              orderBy: [{ isDefaultSalesUnit: "desc" }, { factorToBase: "desc" }],
            },
          },
        })
        : [];
    const invById = new Map(invRows.map((r) => [r.id, r]));

    const sanitized = paged.items.map((boardItem) => {
      const inv = boardItem.inventoryItemId ? invById.get(boardItem.inventoryItemId) : undefined;
      const baseCode = String(inv?.baseUnit?.code || "PIECE").toUpperCase();
      const baseLabel = inv?.baseUnit?.nameAr || boardItem.partialUnitLabel || "حبة";

      const rawTiers: KioskUnitTier[] = [];
      // 1) Primary published board tier (bulk or default unit)
      const boardMult = Math.max(0.0001, Number(boardItem.multiplierToBase || 1));
      const boardCode = String(boardItem.unitCode || "CARTON").toUpperCase();
      const boardLabel =
        boardItem.bulkUnitLabel?.trim() || boardItem.displayUnitLabel || boardItem.unitLabel || "كرتون";
      rawTiers.push({
        unitCode: boardCode,
        unitLabel: boardLabel,
        multiplierToBase: boardMult,
        unitPrice: Math.max(0, Number(boardItem.unitPrice || 0)),
      });

      // 2) Published partial/retail tier if distinct from bulk
      const partialPrice = Number(boardItem.partialUnitPrice ?? 0);
      if (boardMult > 1 && (partialPrice > 0 || boardItem.partialUnitLabel)) {
        rawTiers.push({
          unitCode: baseCode === boardCode ? "PIECE" : baseCode,
          unitLabel: boardItem.partialUnitLabel?.trim() || baseLabel,
          multiplierToBase: 1,
          unitPrice: Math.max(
            0,
            partialPrice > 0 ? partialPrice : Number(inv?.retailPrice ?? 0)
          ),
        });
      }

      // 3) Backing inventory conversions (extra tiers like ربطة / درزن / باكت)
      if (inv) {
        for (const c of inv.conversions) {
          const m = Number(c.multiplierToBase || 0);
          const f = m > 0 && m !== 1 ? m : Number(c.factorToBase || 1);
          const mult = Math.max(0.0001, f);
          const bulkP = Number(c.bulkUnitPrice ?? c.sellPrice ?? inv.wholesalePrice ?? 0);
          const partP = Number(c.partialUnitPrice ?? inv.retailPrice ?? 0);
          rawTiers.push({
            unitCode: String(c.unitCode || c.unit?.code || "CARTON").toUpperCase(),
            unitLabel: c.unitName || c.customUnitLabel || c.unit?.nameAr || "كرتون",
            multiplierToBase: mult,
            unitPrice: Math.max(0, mult > 1 ? bulkP || partP * mult : partP || bulkP),
            allowPartial: inv.allowPartial !== false && c.allowPartial !== false,
            stepQty: Math.max(0.0001, Number(c.stepQty || 1)),
            minOrderQty: Math.max(0.0001, Number(c.minOrderQty || 1)),
          });
        }
        if (Number(inv.retailPrice || 0) > 0) {
          rawTiers.push({
            unitCode: baseCode,
            unitLabel: baseLabel,
            multiplierToBase: 1,
            unitPrice: Math.max(0, Number(inv.retailPrice || 0)),
            allowPartial: inv.allowPartial !== false,
            stepQty: Math.max(0.0001, Number(inv.stepQty || 1)),
            minOrderQty: Math.max(0.0001, Number(inv.minOrderQty || 1)),
          });
        }
      }

      const unitTiers = deduplicateKioskUnitTiers(rawTiers);
      const templateKey = resolveTemplateKeyForCategory(
        boardItem.categoryLabel,
        boardItem.categoryGroup
      );

      return {
        id: boardItem.inventoryItemId || boardItem.id,
        boardItemId: boardItem.id,
        sku: boardItem.sku || inv?.sku || "",
        barcode: inv?.barcode ?? null,
        nameAr: boardItem.titleAr,
        nameEn: boardItem.titleEn || "",
        brand: inv?.brand ?? boardItem.producerCompany ?? null,
        gradeLabel: boardItem.gradeLabel,
        categoryLabel: boardItem.categoryLabel || "أصناف عامة",
        templateKey,
        inStock: boardItem.availabilityStatus !== "UNAVAILABLE",
        availabilityStatus: boardItem.availabilityStatus,
        currency: boardItem.currency || "YER",
        baseUnitCode: baseCode,
        baseUnitLabel: baseLabel,
        unitTiers,
      };
    });

    return {
      items: sanitized,
      totalCatalogCount: paged.totalCount,
      totalMatches: paged.filteredTotalCount,
      returnedCount: sanitized.length,
      pagination: paged.pagination,
      categoryFacets: paged.categoryFacets,
      templateFacets: paged.templateFacets,
      availableUnits: paged.stats.units,
      templates: PORTAL_CATEGORY_TEMPLATES,
      source: "PORTAL_CATALOG_BOARD" as const,
    };
  }

  // Fallback for tenant/test DBs with InventoryItems that have not yet published PortalCatalogBoardItem rows
  const normTpl = normalizeTemplateKey(params.templateKey);
  const exactCategory = String(params.category || "").trim();
  const availFilter = String(params.availability || "").trim().toUpperCase();
  const unitFilter = String(params.unitCode || "").trim().toUpperCase();

  const raw = await searchTenantCatalogTypeahead({
    tenantSlugWhere: params.tenantSlug === "default" ? "default" : { in: [params.tenantSlug, "default"] },
    query: params.query,
    sectorType: "COMMERCIAL",
    limit: 250,
    allowEmptyQuery: true,
  });

  const ids = raw.items.map((i) => i.id);
  const catRows =
    ids.length > 0
      ? await prisma.inventoryItem.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          category: { select: { nameAr: true, code: true } },
          subCategory: true,
        },
      })
      : [];
  const catById = new Map(catRows.map((c) => [c.id, c]));

  const catCounts = new Map<string, CatalogCategoryFacet>();
  const unitMap = new Map<string, string>();
  const projected = raw.items.map((it) => {
    const cat = catById.get(it.id);
    const categoryLabel = cat?.category?.nameAr || cat?.subCategory || "أصناف عامة";
    const templateKey = resolveTemplateKeyForCategory(categoryLabel, cat?.category?.code);
    const existingFacet = catCounts.get(categoryLabel);
    if (existingFacet) existingFacet.count += 1;
    else catCounts.set(categoryLabel, { category: categoryLabel, templateKey, count: 1 });

    const unitTiers = deduplicateKioskUnitTiers(
      it.unitTiers.map((t) => ({
        unitCode: t.unitCode,
        unitLabel: t.unitLabel,
        multiplierToBase: t.multiplierToBase,
        unitPrice: t.unitPrice,
        allowPartial: t.allowPartial,
        stepQty: t.stepQty,
        minOrderQty: t.minOrderQty,
      }))
    );
    for (const t of unitTiers) {
      if (!unitMap.has(t.unitCode)) unitMap.set(t.unitCode, t.unitLabel);
    }

    const availabilityStatus = it.availableBaseQty > 0 ? "AVAILABLE" : "UNAVAILABLE";
    return {
      id: it.id,
      boardItemId: null as string | null,
      sku: it.sku,
      barcode: it.barcode,
      nameAr: it.nameAr,
      nameEn: it.nameEn,
      brand: it.brand,
      gradeLabel: "درجة أولى",
      categoryLabel,
      templateKey,
      inStock: it.availableBaseQty > 0,
      availabilityStatus,
      currency: "YER",
      baseUnitCode: it.baseUnit.code,
      baseUnitLabel: it.baseUnit.nameAr,
      unitTiers,
    };
  });

  const categoryFacets = Array.from(catCounts.values()).sort(
    (a, b) => b.count - a.count || a.category.localeCompare(b.category, "ar")
  );
  const templateFacets = buildTemplateFacetsFromCategories(categoryFacets);

  const filtered = projected.filter((it) => {
    if (exactCategory && exactCategory !== "ALL" && it.categoryLabel !== exactCategory) {
      return false;
    }
    if (!exactCategory && normTpl && it.templateKey !== normTpl) {
      return false;
    }
    if (availFilter && availFilter !== "ALL" && it.availabilityStatus !== availFilter) {
      return false;
    }
    if (
      unitFilter &&
      unitFilter !== "ALL" &&
      !it.unitTiers.some((t) => t.unitCode.toUpperCase() === unitFilter)
    ) {
      return false;
    }
    return true;
  });

  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / safeLimit));
  const clampedPage = Math.min(safePage, totalPages);
  const pageItems = filtered.slice((clampedPage - 1) * safeLimit, clampedPage * safeLimit);

  return {
    items: pageItems,
    totalCatalogCount: raw.totalCatalogCount,
    totalMatches: totalFiltered,
    returnedCount: pageItems.length,
    pagination: {
      page: clampedPage,
      limit: safeLimit,
      totalCount: raw.totalCatalogCount,
      filteredTotalCount: totalFiltered,
      totalPages,
      hasMore: clampedPage < totalPages,
      nextCursor: null,
    },
    categoryFacets,
    templateFacets,
    availableUnits: Array.from(unitMap.entries()).map(([unitCode, displayUnitLabel]) => ({
      unitCode,
      displayUnitLabel,
    })),
    templates: PORTAL_CATEGORY_TEMPLATES,
    source: "INVENTORY_FALLBACK" as const,
  };
}

async function resolvePublicTenantBranding(tenantSlug: string) {
  const profile = await prisma.enterpriseProfile.findUnique({ where: { id: "default" } }).catch(() => null);
  const brand = resolveEffectiveBrandInfo(profile, tenantSlug === "default" ? null : tenantSlug);
  return {
    tenantSlug,
    tenantNameAr: brand.whiteLabelEnabled
      ? brand.brandDisplayNameAr
      : profile?.legalNameAr || "بوابة العملاء الحضورية",
    tenantNameEn: brand.whiteLabelEnabled
      ? brand.brandDisplayNameEn
      : profile?.legalNameEn || "Customer Self-Service Gate",
    primaryColor: brand.primaryColor || profile?.brandColor || "#059669",
    accentColor: brand.accentColor || "#047857",
    logoUrl: brand.effectiveLogoUrl,
    contactPhone: profile?.contactPhone || "",
    contactAddress: profile?.contactAddress || "",
  };
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensurePortalSchemaReady();
    const scope = resolveRequestTenantScope(req);
    const sp = req.nextUrl.searchParams;
    const action = (sp.get("action") || "status").trim().toLowerCase();

    // Unauthenticated branding-only endpoint for unpaired kiosk screen
    if (action === "branding") {
      const branding = await resolvePublicTenantBranding(scope.tenantSlug);
      return NextResponse.json({
        success: true,
        branding,
        templates: PORTAL_CATEGORY_TEMPLATES,
      });
    }

    const creds = extractKioskCredentials(req);
    const ipAddress =
      (req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "").split(",")[0]?.trim() ||
      null;

    const verify = await verifyKioskDeviceToken({
      tenantSlug: scope.tenantSlug,
      deviceId: creds.deviceId,
      token: creds.token,
      ipAddress,
    });
    if (!verify.ok || !verify.device) {
      return NextResponse.json(
        {
          success: false,
          code: verify.code || "KIOSK_UNAUTHORIZED",
          error: verify.error || "غير مصرح لجهاز الكشك.",
          clearCredentials: Boolean(verify.clearCredentials),
        },
        { status: verify.httpStatus }
      );
    }

    if (action === "assisted_session") {
      const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "create" });
      if (!auth.ok) return auth.response;
      return NextResponse.json({
        success: true,
        assistedMode: true,
        staff: {
          userId: auth.actor.userId,
          userDisplay: auth.actor.userDisplay,
          userRole: auth.actor.userRole,
        },
      });
    }

    if (action === "catalog") {
      const q = (sp.get("q") || sp.get("search") || "").trim();
      const templateKey = (sp.get("templateKey") || "").trim() || null;
      const category = (sp.get("category") || "").trim() || null;
      const availability = (sp.get("availability") || "").trim() || null;
      const unitCode = (sp.get("unitCode") || "").trim() || null;
      const page = Number.parseInt(sp.get("page") || "1", 10);
      const limit = Number.parseInt(sp.get("limit") || sp.get("pageSize") || "60", 10);
      const catalog = await buildSanitizedKioskCatalog({
        tenantSlug: scope.tenantSlug,
        query: q,
        templateKey,
        category,
        availability,
        unitCode,
        page: Number.isFinite(page) ? page : 1,
        limit: Number.isFinite(limit) ? limit : 60,
      });
      return NextResponse.json({
        success: true,
        ...catalog,
      });
    }

    if (action === "barcode") {
      const code = (sp.get("code") || "").trim();
      if (!code) return jsonError("الباركود مطلوب للبحث.", 400);
      const resolution = await prisma.$transaction((tx) =>
        lookupBarcodeInTenantTx(tx, {
          tenantSlug: scope.tenantSlug,
          rawCode: code,
          context: "CLIENT_PORTAL", // Strictly zero internal cost/margin
          userRole: "CLIENT",
        })
      );
      const match = resolution.primaryMatch;
      if (!match) {
        return NextResponse.json({ success: true, found: false, match: null });
      }
      return NextResponse.json({
        success: true,
        found: true,
        match: {
          itemId: match.itemId,
          sku: match.sku,
          nameAr: match.nameAr,
          unitCode: match.unitCode,
          unitLabel: match.unitLabel,
          multiplierToBase: match.multiplierToBase,
          unitPrice: Number(
            match.multiplierToBase > 1
              ? match.bulkUnitPrice ?? match.wholesalePrice ?? match.retailPrice ?? 0
              : match.partialUnitPrice ?? match.retailPrice ?? match.wholesalePrice ?? 0
          ),
          inStock: Number(match.availableBaseQty ?? 0) > 0,
        },
      });
    }

    if (action === "after_sale_lookup") {
      const invoiceNumber = (sp.get("invoiceNumber") || "").trim();
      const verifyVal = (sp.get("verify") || "").trim();
      if (!invoiceNumber || !verifyVal) {
        return jsonError("يرجى إدخال رقم الفاتورة ورمز التحقق (QR / الجوال / سند القبض).", 400);
      }
      const found = await lookupKioskInvoiceForAfterSale({
        tenantSlug: scope.tenantSlug,
        invoiceNumber,
        verify: verifyVal,
      });
      if (!found) {
        return NextResponse.json(
          {
            success: false,
            found: false,
            error: "لم يتم العثور على الفاتورة أو لم يتطابق رمز التحقق / رقم الجوال.",
          },
          { status: 404 }
        );
      }
      return NextResponse.json({
        success: true,
        found: true,
        invoice: found,
      });
    }

    if (action === "payment_methods") {
      const paymentMethods = await listTenantPublicPaymentMethods({
        tenantSlug: scope.tenantSlug,
        surface: "KIOSK",
        customerCreditEligible: true,
      });
      return NextResponse.json({
        success: true,
        paymentMethods,
      });
    }

    // Default action=status: return branding, kiosk device config, commercial units, templates, payment methods, default warehouse label, and optional ticket status
    const ticketId = (sp.get("ticketId") || "").trim();
    const [branding, rawUoms, activeTicket, paymentMethods, defaultWh] = await Promise.all([
      resolvePublicTenantBranding(scope.tenantSlug),
      prisma.unitOfMeasure
        .findMany({
          select: { id: true, code: true, nameAr: true, nameEn: true, isBaseDefault: true, isCustom: true },
          orderBy: [{ isBaseDefault: "desc" }, { nameAr: "asc" }],
        })
        .catch(() => []),
      ticketId
        ? getWalkInGateTicketById({
          tenantSlug: scope.tenantSlug,
          ticketId,
          deviceId: verify.device.deviceId,
        })
        : Promise.resolve(null),
      listTenantPublicPaymentMethods({
        tenantSlug: scope.tenantSlug,
        surface: "KIOSK",
        customerCreditEligible: true,
      }),
      prisma.warehouse
        .findFirst({ orderBy: { isDefault: "desc" }, select: { nameAr: true } })
        .catch(() => null),
    ]);

    return NextResponse.json({
      success: true,
      branding,
      device: verify.device,
      warehouseId: verify.device.warehouseId ?? null,
      warehouseName: verify.device.warehouseName || defaultWh?.nameAr || "المستودع الرئيسي",
      unitOptions: buildCommercialTenantUnitOptions(rawUoms),
      templates: PORTAL_CATEGORY_TEMPLATES,
      paymentMethods,
      ticket: activeTicket ? sanitizeKioskTicketForCustomer(activeTicket) : null,
    });
  } catch (err) {
    console.error("GET /api/portal/kiosk error:", err);
    return jsonError("تعذر تحميل بوابة الكشك الحضورية", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensurePortalSchemaReady();
      const scope = resolveRequestTenantScope(r);
      const creds = extractKioskCredentials(r);
      const ipAddress =
        (r.headers.get("x-forwarded-for") || r.headers.get("x-real-ip") || "").split(",")[0]?.trim() ||
        null;

      const verify = await verifyKioskDeviceToken({
        tenantSlug: scope.tenantSlug,
        deviceId: creds.deviceId,
        token: creds.token,
        ipAddress,
      });
      if (!verify.ok || !verify.device) {
        return NextResponse.json(
          {
            success: false,
            code: verify.code || "KIOSK_UNAUTHORIZED",
            error: verify.error || "غير مصرح لجهاز الكشك.",
            clearCredentials: Boolean(verify.clearCredentials),
          },
          { status: verify.httpStatus }
        );
      }

      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || "").trim().toUpperCase();

      if (action === "TELEMETRY_HEARTBEAT") {
        const payRaw =
          body.paymentChoice && typeof body.paymentChoice === "object"
            ? (body.paymentChoice as Record<string, unknown>)
            : null;
        const mirror = ingestKioskTelemetryHeartbeat({
          tenantSlug: scope.tenantSlug,
          device: verify.device,
          branch: body.branch !== undefined ? (body.branch ? String(body.branch) : null) : undefined,
          warehouse:
            body.warehouse !== undefined ? (body.warehouse ? String(body.warehouse) : null) : undefined,
          atmPhase: body.atmPhase !== undefined ? String(body.atmPhase) : undefined,
          activeStep: body.activeStep !== undefined ? String(body.activeStep) : undefined,
          searchQuery: body.searchQuery !== undefined ? String(body.searchQuery) : undefined,
          selectedCategory:
            body.selectedCategory !== undefined ? String(body.selectedCategory) : undefined,
          cartLines: body.cartLines !== undefined ? (Array.isArray(body.cartLines) ? body.cartLines : []) : undefined,
          currency: body.currency !== undefined ? String(body.currency) : undefined,
          paymentChoice:
            body.paymentChoice !== undefined
              ? payRaw
                ? {
                    methodId: payRaw.methodId ? String(payRaw.methodId) : null,
                    labelAr: payRaw.labelAr ? String(payRaw.labelAr) : null,
                    channelType: payRaw.channelType ? String(payRaw.channelType) : null,
                    reference: payRaw.reference ? String(payRaw.reference) : null,
                  }
                : null
              : undefined,
          stagingHint: body.stagingHint !== undefined ? String(body.stagingHint) : undefined,
          customerName: body.customerName !== undefined ? String(body.customerName) : undefined,
          customerPhone: body.customerPhone !== undefined ? String(body.customerPhone) : undefined,
          notes: body.notes !== undefined ? String(body.notes) : undefined,
          activeTicketId:
            body.activeTicketId !== undefined
              ? body.activeTicketId
                ? String(body.activeTicketId)
                : null
              : undefined,
          activeQueueToken:
            body.activeQueueToken !== undefined
              ? body.activeQueueToken
                ? String(body.activeQueueToken)
                : null
              : undefined,
          lastInteractionAt:
            body.lastInteractionAt !== undefined
              ? body.lastInteractionAt
                ? String(body.lastInteractionAt)
                : null
              : undefined,
          clientAppliedPatchRevision:
            body.clientAppliedPatchRevision !== undefined
              ? Number(body.clientAppliedPatchRevision)
              : 0,
          clientAckedKeySeq:
            body.clientAckedKeySeq !== undefined && body.clientAckedKeySeq !== null
              ? Number(body.clientAckedKeySeq)
              : 0,
          intercomSignal:
            body.intercomSignal && typeof body.intercomSignal === "object"
              ? {
                  sessionId: (body.intercomSignal as Record<string, unknown>).sessionId
                    ? String((body.intercomSignal as Record<string, unknown>).sessionId)
                    : null,
                  kioskAnswerSdp: (body.intercomSignal as Record<string, unknown>).kioskAnswerSdp
                    ? String((body.intercomSignal as Record<string, unknown>).kioskAnswerSdp)
                    : null,
                  kioskIceCandidates: (body.intercomSignal as Record<string, unknown>).kioskIceCandidates,
                }
              : null,
          serverSessionToken:
            body.serverSessionToken !== undefined && body.serverSessionToken !== null
              ? String(body.serverSessionToken)
              : undefined,
          clientStateSeq:
            body.clientStateSeq !== undefined && body.clientStateSeq !== null
              ? Number(body.clientStateSeq)
              : undefined,
          kioskPointer:
            body.kioskPointer && typeof body.kioskPointer === "object"
              ? body.kioskPointer
              : undefined,
          deviceHealth:
            body.deviceHealth && typeof body.deviceHealth === "object"
              ? body.deviceHealth
              : undefined,
          visualMirror:
            body.visualMirror && typeof body.visualMirror === "object"
              ? (() => {
                  const vm = body.visualMirror as Record<string, unknown>;
                  return {
                    optIn: typeof vm.optIn === "boolean" ? vm.optIn : undefined,
                    mode: vm.mode !== undefined && vm.mode !== null ? String(vm.mode) : undefined,
                    frameDataUrl:
                      vm.frameDataUrl !== undefined && vm.frameDataUrl !== null
                        ? String(vm.frameDataUrl)
                        : undefined,
                    frameWidth: vm.frameWidth !== undefined ? Number(vm.frameWidth) : undefined,
                    frameHeight: vm.frameHeight !== undefined ? Number(vm.frameHeight) : undefined,
                    clientFrameSeq:
                      vm.clientFrameSeq !== undefined ? Number(vm.clientFrameSeq) : undefined,
                    piiMasked: typeof vm.piiMasked === "boolean" ? vm.piiMasked : undefined,
                    webrtcSessionId:
                      vm.webrtcSessionId !== undefined && vm.webrtcSessionId !== null
                        ? String(vm.webrtcSessionId)
                        : undefined,
                    webrtcOfferSdp:
                      vm.webrtcOfferSdp !== undefined && vm.webrtcOfferSdp !== null
                        ? String(vm.webrtcOfferSdp)
                        : undefined,
                    webrtcIceCandidates: vm.webrtcIceCandidates,
                  };
                })()
              : undefined,
        });
        return NextResponse.json({ success: true, mirror });
      }

      // Pause new customer self-service submissions & AI assist while screen is in Remote Maintenance Lock
      if (
        verify.device.maintenanceMode &&
        (action === "DIRECT_REGISTER_GOODS" ||
          action === "REQUEST_ENTRY" ||
          action === "REGISTER_GOODS" ||
          action === "AI_ASSIST")
      ) {
        return NextResponse.json(
          {
            success: false,
            code: "DEVICE_IN_MAINTENANCE",
            maintenanceMode: true,
            error:
              verify.device.maintenanceReason ||
              "الشاشة قيد الصيانة مؤقتاً — نرجو مراجعة الكاشير.",
          },
          { status: 423 }
        );
      }

      if (action === "AI_ASSIST") {
        if (!verify.device.allowKioskAi) {
          return NextResponse.json(
            {
              success: false,
              code: "KIOSK_AI_DISABLED",
              error: "المساعد الذكي معطّل حالياً بسياسة هذه الشاشة.",
            },
            { status: 403 }
          );
        }
        const rate = checkKioskAiRateLimit(scope.tenantSlug, verify.device.deviceId);
        if (!rate.allowed) {
          return NextResponse.json(
            {
              success: false,
              code: "RATE_LIMITED",
              error: "تم تجاوز حد استخدام المساعد الذكي مؤقتاً — يمكنك طلب مساعدة موظف مباشرة.",
            },
            { status: 429 }
          );
        }
        const message = String(body.message || "").trim();
        if (!message) {
          return jsonError("يرجى كتابة سؤالك أو اسم الصنف المطلوب.", 400);
        }
        const result = await runKioskCustomerAiAssist({
          tenantSlug: scope.tenantSlug,
          deviceLabel: verify.device.label,
          warehouseName: verify.device.warehouseName,
          message,
          lang: body.lang === "en" ? "en" : "ar",
          currency: body.currency ? String(body.currency) : "YER",
          disableGemini: body.disableGemini === true && process.env.NODE_ENV === "test",
        });
        return NextResponse.json({
          success: true,
          ...result,
          rateRemaining: rate.remaining,
        });
      }

      if (action === "HELP_REQUEST") {
        const escalation = await recordKioskAiEscalation({
          tenantSlug: scope.tenantSlug,
          device: verify.device,
          customerQuestion: String(body.customerQuestion || body.message || "طلب مساعدة موظف فورية"),
          summary: String(
            body.summary || "العميل ضغط زر «طلب مساعدة موظف» من شاشة الكشك."
          ),
          suggestedItems: Array.isArray(body.suggestedItems)
            ? body.suggestedItems.map((s) => String(s))
            : [],
        });
        return NextResponse.json({ success: true, escalation }, { status: 201 });
      }

      if (action === "AI_ESCALATE") {
        if (!verify.device.allowKioskAi) {
          return NextResponse.json(
            {
              success: false,
              code: "KIOSK_AI_DISABLED",
              error: "المساعد الذكي معطّل حالياً بسياسة هذه الشاشة.",
            },
            { status: 403 }
          );
        }
        const escalation = await recordKioskAiEscalation({
          tenantSlug: scope.tenantSlug,
          device: verify.device,
          customerQuestion: String(body.customerQuestion || body.message || ""),
          summary: String(body.summary || body.handoffSummary || ""),
          suggestedItems: Array.isArray(body.suggestedItems)
            ? body.suggestedItems.map((s) => String(s))
            : [],
        });
        return NextResponse.json({ success: true, escalation }, { status: 201 });
      }

      if (action === "VERIFY_EXIT_PIN") {
        const res = await verifyKioskExitPin({
          tenantSlug: scope.tenantSlug,
          deviceId: creds.deviceId,
          token: creds.token,
          pin: String(body.pin || ""),
        });
        return NextResponse.json(
          { success: res.valid, valid: res.valid, error: res.error, code: res.code },
          { status: res.httpStatus }
        );
      }

      if (action === "ASSISTED_REGISTER_GOODS") {
        const staffAuth = await authorizeApiAction(body, r, {
          moduleId: "sales",
          action: "create",
        });
        if (!staffAuth.ok) return staffAuth.response;

        const rawItems = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        const ticket = await submitStaffAssistedGoodsRegistration({
          tenantSlug: scope.tenantSlug,
          deviceId: verify.device.deviceId,
          deviceLabel: verify.device.label,
          screenMode: verify.device.screenMode,
          ticketId: body.ticketId ? String(body.ticketId).trim() : null,
          customerName: body.customerName ? String(body.customerName) : null,
          customerPhone: body.customerPhone ? String(body.customerPhone) : null,
          customerEmail: body.customerEmail ? String(body.customerEmail) : null,
          customerCardCode: body.customerCardCode ? String(body.customerCardCode) : null,
          visitSessionId: body.visitSessionId ? String(body.visitSessionId) : null,
          stagingHint: body.stagingHint ? String(body.stagingHint) : null,
          preferredPaymentMethodId: body.preferredPaymentMethodId
            ? String(body.preferredPaymentMethodId).trim()
            : null,
          paymentReference: body.paymentReference ? String(body.paymentReference).trim() : null,
          notes: body.notes ? String(body.notes) : undefined,
          actor: {
            userId: staffAuth.actor.userId ?? null,
            userRole: staffAuth.actor.userRole,
            userDisplay: staffAuth.actor.userDisplay || "موظف مبيعات",
          },
          items: rawItems.map((it) => ({
            itemId: it.itemId ? String(it.itemId).trim() : null,
            description: String(it.description || "").trim(),
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : "CARTON",
            unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
            customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
            factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : 1,
            pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
            requestedAmount:
              it.requestedAmount !== undefined && it.requestedAmount !== null && it.requestedAmount !== ""
                ? Number(it.requestedAmount)
                : null,
            quantity: Number(it.quantity) || 1,
            unitPrice: it.unitPrice !== undefined ? Number(it.unitPrice) : 0,
            isUnlistedCustom: Boolean(it.isUnlistedCustom || !it.itemId),
            notes: it.notes ? String(it.notes) : null,
          })),
        });
        return NextResponse.json(
          {
            success: true,
            assistedMode: true,
            assistedByUserId: ticket.assistedByUserId,
            assistedByName: ticket.assistedByName,
            ticket: sanitizeKioskTicketForCustomer(ticket),
          },
          { status: 201 }
        );
      }

      if (action === "DIRECT_REGISTER_GOODS") {
        if (verify.device.screenMode !== "GOODS_REGISTRATION_SCREEN") {
          return NextResponse.json(
            {
              success: false,
              code: "ENTRY_APPROVAL_REQUIRED",
              error:
                "هذه الشاشة تعمل بنمط بوابة الدخول وتتطلب موافقة الموظف قبل تسجيل الأصناف.",
            },
            { status: 403 }
          );
        }
        const rawItems = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        const ticket = await submitDirectGoodsRegistration({
          tenantSlug: scope.tenantSlug,
          deviceId: verify.device.deviceId,
          deviceLabel: verify.device.label,
          customerName: String(body.customerName || ""),
          customerPhone: body.customerPhone ? String(body.customerPhone) : null,
          customerEmail: body.customerEmail ? String(body.customerEmail) : null,
          customerCardCode: body.customerCardCode ? String(body.customerCardCode) : null,
          visitSessionId: body.visitSessionId ? String(body.visitSessionId) : null,
          stagingHint: body.stagingHint ? String(body.stagingHint) : null,
          preferredPaymentMethodId: body.preferredPaymentMethodId
            ? String(body.preferredPaymentMethodId).trim()
            : null,
          paymentReference: body.paymentReference ? String(body.paymentReference).trim() : null,
          notes: body.notes ? String(body.notes) : undefined,
          items: rawItems.map((it) => ({
            itemId: it.itemId ? String(it.itemId).trim() : null,
            description: String(it.description || "").trim(),
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : "CARTON",
            unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
            customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
            factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : 1,
            pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
            requestedAmount:
              it.requestedAmount !== undefined && it.requestedAmount !== null && it.requestedAmount !== ""
                ? Number(it.requestedAmount)
                : null,
            quantity: Number(it.quantity) || 1,
            unitPrice: it.unitPrice !== undefined ? Number(it.unitPrice) : 0,
            isUnlistedCustom: Boolean(it.isUnlistedCustom || !it.itemId),
            notes: it.notes ? String(it.notes) : null,
          })),
        });
        let portalAccountRequest: {
          id?: string;
          requestNumber?: string;
          requestStatus?: string;
          alreadyActive?: boolean;
          deduplicated?: boolean;
        } | null = null;
        if (Boolean(body.requestPortalAccount) && String(body.customerPhone || "").trim()) {
          const reqRes = await submitKioskPortalAccountRequest({
            tenantSlug: scope.tenantSlug,
            deviceId: verify.device.deviceId,
            deviceLabel: verify.device.label,
            customerName: String(body.customerName || ticket.customerName || ""),
            customerPhone: String(body.customerPhone || ticket.customerPhone || ""),
            customerEmail: body.customerEmail ? String(body.customerEmail) : null,
            sourceTicketId: ticket.id,
            sourceQueueToken: ticket.queueToken,
            notes: body.notes ? String(body.notes) : null,
          }).catch(() => null);
          if (reqRes) {
            portalAccountRequest = {
              id: reqRes.request?.id,
              requestNumber: reqRes.request?.requestNumber,
              requestStatus: reqRes.alreadyActive
                ? "ALREADY_ACTIVE"
                : reqRes.request?.requestStatus || "PENDING_STAFF_APPROVAL",
              alreadyActive: reqRes.alreadyActive,
              deduplicated: reqRes.deduplicated,
            };
          }
        }
        return NextResponse.json(
          {
            success: true,
            ticket: sanitizeKioskTicketForCustomer(ticket),
            portalAccountRequest,
          },
          { status: 201 }
        );
      }

      if (action === "REQUEST_PORTAL_ACCOUNT") {
        const res = await submitKioskPortalAccountRequest({
          tenantSlug: scope.tenantSlug,
          deviceId: verify.device.deviceId,
          deviceLabel: verify.device.label,
          customerName: String(body.customerName || ""),
          customerPhone: String(body.customerPhone || ""),
          customerEmail: body.customerEmail ? String(body.customerEmail) : null,
          sourceTicketId: body.ticketId ? String(body.ticketId).trim() : null,
          sourceQueueToken: body.queueToken ? String(body.queueToken).trim() : null,
          notes: body.notes ? String(body.notes) : null,
        });
        return NextResponse.json(
          {
            success: true,
            alreadyActive: res.alreadyActive,
            deduplicated: res.deduplicated,
            request: res.request
              ? {
                id: res.request.id,
                requestNumber: res.request.requestNumber,
                requestStatus: res.request.requestStatus,
                createdAt: res.request.createdAt,
              }
              : null,
          },
          { status: res.deduplicated ? 200 : 201 }
        );
      }

      if (action === "REQUEST_ENTRY") {
        const ticket = await requestWalkInGateEntry({
          tenantSlug: scope.tenantSlug,
          deviceId: verify.device.deviceId,
          deviceLabel: verify.device.label,
          customerName: String(body.customerName || ""),
          customerPhone: body.customerPhone ? String(body.customerPhone) : null,
          customerEmail: body.customerEmail ? String(body.customerEmail) : null,
          customerCardCode: body.customerCardCode ? String(body.customerCardCode) : null,
          visitSessionId: body.visitSessionId ? String(body.visitSessionId) : null,
          stagingHint: body.stagingHint ? String(body.stagingHint) : null,
          preferredPaymentMethodId: body.preferredPaymentMethodId
            ? String(body.preferredPaymentMethodId).trim()
            : null,
          paymentReference: body.paymentReference ? String(body.paymentReference).trim() : null,
        });
        let portalAccountRequest: {
          id?: string;
          requestNumber?: string;
          requestStatus?: string;
          alreadyActive?: boolean;
          deduplicated?: boolean;
        } | null = null;
        if (Boolean(body.requestPortalAccount) && String(body.customerPhone || "").trim()) {
          const reqRes = await submitKioskPortalAccountRequest({
            tenantSlug: scope.tenantSlug,
            deviceId: verify.device.deviceId,
            deviceLabel: verify.device.label,
            customerName: String(body.customerName || ticket.customerName || ""),
            customerPhone: String(body.customerPhone || ticket.customerPhone || ""),
            customerEmail: body.customerEmail ? String(body.customerEmail) : null,
            sourceTicketId: ticket.id,
            sourceQueueToken: ticket.queueToken,
          }).catch(() => null);
          if (reqRes) {
            portalAccountRequest = {
              id: reqRes.request?.id,
              requestNumber: reqRes.request?.requestNumber,
              requestStatus: reqRes.alreadyActive
                ? "ALREADY_ACTIVE"
                : reqRes.request?.requestStatus || "PENDING_STAFF_APPROVAL",
              alreadyActive: reqRes.alreadyActive,
              deduplicated: reqRes.deduplicated,
            };
          }
        }
        return NextResponse.json(
          {
            success: true,
            ticket: sanitizeKioskTicketForCustomer(ticket),
            portalAccountRequest,
          },
          { status: 201 }
        );
      }

      if (action === "REGISTER_GOODS") {
        const ticketId = String(body.ticketId || "").trim();
        if (!ticketId) return jsonError("معرف تذكرة الدخول مطلوب.", 400);
        const rawItems = Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : [];
        const ticket = await registerWalkInGoods({
          tenantSlug: scope.tenantSlug,
          ticketId,
          deviceId: verify.device.deviceId,
          preferredPaymentMethodId:
            body.preferredPaymentMethodId !== undefined
              ? body.preferredPaymentMethodId
                ? String(body.preferredPaymentMethodId).trim()
                : null
              : undefined,
          paymentReference:
            body.paymentReference !== undefined
              ? body.paymentReference
                ? String(body.paymentReference).trim()
                : null
              : undefined,
          notes: body.notes ? String(body.notes) : undefined,
          items: rawItems.map((it) => ({
            itemId: it.itemId ? String(it.itemId).trim() : null,
            description: String(it.description || "").trim(),
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : "CARTON",
            unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
            customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
            factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : 1,
            pricingMode: it.pricingMode ? String(it.pricingMode).trim().toUpperCase() : "QTY",
            requestedAmount:
              it.requestedAmount !== undefined && it.requestedAmount !== null && it.requestedAmount !== ""
                ? Number(it.requestedAmount)
                : null,
            quantity: Number(it.quantity) || 1,
            unitPrice: it.unitPrice !== undefined ? Number(it.unitPrice) : 0,
            isUnlistedCustom: Boolean(it.isUnlistedCustom || !it.itemId),
            notes: it.notes ? String(it.notes) : null,
          })),
        });
        return NextResponse.json({
          success: true,
          ticket: sanitizeKioskTicketForCustomer(ticket),
        });
      }

      if (action === "SUBMIT_AFTER_SALE_REQUEST") {
        const rawLines = Array.isArray(body.requestedLines)
          ? (body.requestedLines as Array<Record<string, unknown>>)
          : [];
        const createdReq = await submitKioskAfterSaleRequest({
          tenantSlug: scope.tenantSlug,
          deviceId: verify.device.deviceId,
          deviceLabel: verify.device.label,
          invoiceNumber: String(body.invoiceNumber || ""),
          verify: String(body.verify || ""),
          requestType: normalizeAfterSaleRequestType(body.requestType),
          reason: String(body.reason || ""),
          customerNote: body.customerNote ? String(body.customerNote) : undefined,
          requestedLines: rawLines.map((l) => ({
            invoiceItemId: l.invoiceItemId ? String(l.invoiceItemId).trim() : null,
            quantity: Number(l.quantity) || 0,
          })),
        });
        return NextResponse.json(
          {
            success: true,
            request: {
              id: createdReq.id,
              requestNumber: createdReq.requestNumber,
              requestType: createdReq.requestType,
              requestStatus: createdReq.requestStatus,
              invoiceNumber: createdReq.invoiceNumber,
              reason: createdReq.reason,
              createdAt: createdReq.createdAt,
            },
          },
          { status: 201 }
        );
      }

      if (action === "CANCEL_TICKET") {
        const ticketId = String(body.ticketId || "").trim();
        if (!ticketId) return jsonError("معرف تذكرة الدخول مطلوب.", 400);
        const owned = await getWalkInGateTicketById({
          tenantSlug: scope.tenantSlug,
          ticketId,
          deviceId: verify.device.deviceId,
        });
        if (!owned) return jsonError("التذكرة غير موجودة على هذا الجهاز.", 404);
        const cancelled = await transitionWalkInGateStatus({
          tenantSlug: scope.tenantSlug,
          ticketId,
          nextState: "CANCELLED",
          reason: body.reason ? String(body.reason) : "إلغاء من شاشة العميل",
          actor: {
            userId: null,
            userRole: "KIOSK",
            userDisplay: `كشك: ${verify.device.label}`,
          },
        });
        return NextResponse.json({
          success: true,
          ticket: sanitizeKioskTicketForCustomer(cancelled),
        });
      }

      return jsonError(`إجراء كشك غير معروف: ${action || "(empty)"}`, 400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "تعذر تنفيذ طلب بوابة العملاء";
      if (msg.includes("CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST")) {
        return NextResponse.json(
          {
            success: false,
            code: "CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST",
            error: msg,
          },
          { status: 403 }
        );
      }
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("GATE_ENTRY_NOT_APPROVED") ||
            msg.includes("INVALID_STATE") ||
            msg.includes("INSUFFICIENT_AVAILABLE_STOCK")
          ? 409
          : msg.includes("ITEM_NOT_DIVISIBLE") ||
              msg.includes("STEP_QTY_VIOLATION") ||
              msg.includes("BELOW_MIN_ORDER_QTY") ||
              msg.includes("AMOUNT_MODE_REQUIRES_UNIT_PRICE")
            ? 422
            : 400;
      return jsonError(msg, status);
    }
  });
});
