import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import { resolveEffectiveBrandInfo } from "@/lib/branding";
import {
  PORTAL_CATEGORY_TEMPLATES,
  normalizeTemplateKey,
  resolveTemplateKeyForCategory,
} from "@/lib/clientPortal/catalogFacets";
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
  transitionWalkInGateStatus,
  type WalkInGateTicketView,
} from "@/lib/kiosk/walkInGateEngine";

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
    gateState: t.gateState,
    screenMode: t.screenMode,
    expired: t.expired,
    expiresAt: t.expiresAt,
    customerName: t.customerName,
    customerPhone: t.customerPhone,
    isReturningCustomer: t.isReturningCustomer,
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
    lines: t.lines.map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      description: l.description,
      unitCode: l.unitCode,
      unitLabel: l.unitLabel,
      factorToBase: l.factorToBase,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      isUnlistedCustom: Boolean(l.isUnlistedCustom),
      notes: l.notes ?? null,
    })),
    createdAt: t.createdAt,
  };
}

/**
 * Strictly customer-safe catalog projection for kiosk responses.
 * ZERO purchasePrice, avgUnitCostBase, minSellPrice, margin, vendor, or GL ledger fields.
 */
async function buildSanitizedKioskCatalog(params: {
  tenantSlug: string;
  query: string;
  templateKey?: string | null;
  limit: number;
}) {
  const normTpl = normalizeTemplateKey(params.templateKey);
  const raw = await searchTenantCatalogTypeahead({
    tenantSlugWhere: params.tenantSlug === "default" ? "default" : { in: [params.tenantSlug, "default"] },
    query: params.query,
    sectorType: "COMMERCIAL",
    limit: normTpl ? 50 : Math.min(40, Math.max(10, params.limit)),
  });

  // Attach category labels for template filtering cleanly (lightweight lookup ONLY for returned IDs)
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

  const sanitized = raw.items
    .map((it) => {
      const cat = catById.get(it.id);
      const categoryLabel = cat?.category?.nameAr || cat?.subCategory || "أصناف عامة";
      const templateKey = resolveTemplateKeyForCategory(categoryLabel, cat?.category?.code);
      return {
        id: it.id,
        sku: it.sku,
        barcode: it.barcode,
        nameAr: it.nameAr,
        nameEn: it.nameEn,
        brand: it.brand,
        categoryLabel,
        templateKey,
        inStock: it.availableBaseQty > 0,
        availabilityStatus: it.availableBaseQty > 0 ? "AVAILABLE" : "OUT_OF_STOCK",
        baseUnitCode: it.baseUnit.code,
        baseUnitLabel: it.baseUnit.nameAr,
        unitTiers: it.unitTiers.map((t) => ({
          unitCode: t.unitCode,
          unitLabel: t.unitLabel,
          multiplierToBase: t.multiplierToBase,
          unitPrice: t.unitPrice,
        })),
      };
    })
    .filter((it) => (!normTpl ? true : it.templateKey === normTpl))
    .slice(0, Math.min(40, Math.max(1, params.limit)));

  return {
    items: sanitized,
    totalCatalogCount: raw.totalCatalogCount,
    totalMatches: normTpl ? sanitized.length : raw.totalMatches,
    returnedCount: sanitized.length,
    templates: PORTAL_CATEGORY_TEMPLATES,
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

    if (action === "catalog") {
      const q = (sp.get("q") || sp.get("search") || "").trim();
      const templateKey = (sp.get("templateKey") || "").trim() || null;
      const limit = Number.parseInt(sp.get("limit") || "30", 10);
      const catalog = await buildSanitizedKioskCatalog({
        tenantSlug: scope.tenantSlug,
        query: q,
        templateKey,
        limit: Number.isFinite(limit) ? limit : 30,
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

    // Default action=status: return branding, kiosk device config, commercial units, templates, and optional ticket status
    const ticketId = (sp.get("ticketId") || "").trim();
    const [branding, rawUoms, activeTicket] = await Promise.all([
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
    ]);

    return NextResponse.json({
      success: true,
      branding,
      device: verify.device,
      unitOptions: buildCommercialTenantUnitOptions(rawUoms),
      templates: PORTAL_CATEGORY_TEMPLATES,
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
          notes: body.notes ? String(body.notes) : undefined,
          items: rawItems.map((it) => ({
            itemId: it.itemId ? String(it.itemId).trim() : null,
            description: String(it.description || "").trim(),
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : "CARTON",
            unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
            customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
            factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : 1,
            quantity: Number(it.quantity) || 1,
            unitPrice: it.unitPrice !== undefined ? Number(it.unitPrice) : 0,
            isUnlistedCustom: Boolean(it.isUnlistedCustom || !it.itemId),
            notes: it.notes ? String(it.notes) : null,
          })),
        });
        return NextResponse.json(
          {
            success: true,
            ticket: sanitizeKioskTicketForCustomer(ticket),
          },
          { status: 201 }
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
        });
        return NextResponse.json(
          { success: true, ticket: sanitizeKioskTicketForCustomer(ticket) },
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
          notes: body.notes ? String(body.notes) : undefined,
          items: rawItems.map((it) => ({
            itemId: it.itemId ? String(it.itemId).trim() : null,
            description: String(it.description || "").trim(),
            unitId: it.unitId ? String(it.unitId).trim() : null,
            unitCode: it.unitCode ? String(it.unitCode).trim() : "CARTON",
            unitLabel: it.unitLabel ? String(it.unitLabel).trim() : null,
            customUnitLabel: it.customUnitLabel ? String(it.customUnitLabel).trim() : null,
            factorToBase: it.factorToBase !== undefined ? Number(it.factorToBase) : 1,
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
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("GATE_ENTRY_NOT_APPROVED") || msg.includes("INVALID_STATE")
          ? 409
          : 400;
      return jsonError(msg, status);
    }
  });
});
