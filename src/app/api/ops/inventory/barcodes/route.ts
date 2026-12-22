import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  detectBarcodeSymbology,
  normalizeAliasType,
  normalizeSymbology,
  renderBarcodeSvg,
  validateBarcode,
} from "@/lib/barcode/barcodeEngine";
import {
  bulkIssueMissingBarcodesTx,
  canViewBarcodeInternalCost,
  executeScanOperationTx,
  getBarcodeControlOverviewTx,
  issueOrRecodeBarcodeTx,
  lookupBarcodeInTenantTx,
  manageBarcodeAliasTx,
  type BarcodeLookupContext,
  type BarcodeScanOperationMode,
  type BarcodeWorkbenchFilter,
} from "@/lib/barcode/barcodeAccountingBridge";
import {
  buildEscPosLabels,
  buildPrintableLabelsHtml,
  buildTsplLabels,
  buildZplLabels,
  type LabelExportFormat,
  type LabelItemSpec,
  type LabelPresetId,
} from "@/lib/barcode/labelPrinter";

export const dynamic = "force-dynamic";

function mapBarcodeRouteError(err: unknown, fallback: string): NextResponse {
  const msg = err instanceof Error ? err.message : fallback;
  if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
  if (msg.includes("TENANT_SCOPE_MISMATCH")) return jsonError(msg, 403);
  if (msg.includes("NOT_FOUND")) return jsonError(msg, 404);
  if (
    msg.includes("DUPLICATE_BARCODE_DB") ||
    msg.includes("INSUFFICIENT_") ||
    msg.includes("CREDIT_LIMIT_EXCEEDED") ||
    msg.includes("BARCODE_UNCHANGED")
  ) {
    return jsonError(msg, 409);
  }
  if (
    msg.includes("INVALID_") ||
    msg.includes("REQUIRED") ||
    msg.includes("WAREHOUSE_REQUIRED")
  ) {
    return jsonError(msg, 400);
  }
  return jsonError(msg || fallback, 500);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const tenantSlug = getActiveTenantSlug();
    await ensurePortalSchemaReady(tenantSlug);

    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;

    const action = (req.nextUrl.searchParams.get("action") || "overview").trim().toLowerCase();

    if (action === "svg") {
      const code = (req.nextUrl.searchParams.get("code") || "").trim();
      if (!code) return jsonError("قيمة الباركود مطلوبة.", 400);
      const symParam = req.nextUrl.searchParams.get("symbology");
      const sym = symParam ? normalizeSymbology(symParam) : detectBarcodeSymbology(code);
      const svg = renderBarcodeSvg(code, sym, {
        showText: req.nextUrl.searchParams.get("showText") !== "false",
      });
      return new NextResponse(svg, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    if (action === "validate") {
      const code = (req.nextUrl.searchParams.get("code") || "").trim();
      const symParam = req.nextUrl.searchParams.get("symbology");
      const result = validateBarcode(code, symParam ? normalizeSymbology(symParam) : undefined);
      return NextResponse.json({ success: true, validation: result });
    }

    if (action === "lookup") {
      const code = (req.nextUrl.searchParams.get("code") || "").trim();
      const warehouseId = (req.nextUrl.searchParams.get("warehouseId") || "").trim() || null;
      const contextRaw = (req.nextUrl.searchParams.get("context") || "INVENTORY").trim().toUpperCase();
      const context = (
        ["INVENTORY", "GRN", "PICK_PACK", "DISPATCH_POD", "RETURN_QC", "POS_SALE", "CLIENT_PORTAL"].includes(contextRaw)
          ? contextRaw
          : "INVENTORY"
      ) as BarcodeLookupContext;

      const resolution = await prisma.$transaction((tx) =>
        lookupBarcodeInTenantTx(tx, {
          tenantSlug,
          rawCode: code,
          warehouseId,
          context,
          userRole: auth.actor.userRole,
        })
      );
      return NextResponse.json({
        success: true,
        canViewCost: canViewBarcodeInternalCost(auth.actor.userRole, context),
        resolution,
      });
    }

    const filterRaw = (req.nextUrl.searchParams.get("filter") || "ALL").trim().toUpperCase();
    const filter = (
      ["ALL", "MISSING_BARCODE", "COLLISION_OR_ALIAS", "NEAR_EXPIRY", "BATCH_TRACKED"].includes(filterRaw)
        ? filterRaw
        : "ALL"
    ) as BarcodeWorkbenchFilter;
    const warehouseId = (req.nextUrl.searchParams.get("warehouseId") || "").trim() || null;
    const search = (req.nextUrl.searchParams.get("search") || "").trim() || null;
    const nearExpiryDays = Number(req.nextUrl.searchParams.get("nearExpiryDays") || "30") || 30;
    const auditLimit = Number(req.nextUrl.searchParams.get("auditLimit") || "60") || 60;
    const includeCost = canViewBarcodeInternalCost(auth.actor.userRole, "INVENTORY");

    const overview = await prisma.$transaction((tx) =>
      getBarcodeControlOverviewTx(tx, {
        tenantSlug,
        filter,
        warehouseId,
        search,
        nearExpiryDays,
        includeCost,
        auditLimit,
      })
    );

    return NextResponse.json({
      success: true,
      canViewCost: includeCost,
      ...overview,
    });
  } catch (err) {
    console.error("GET /api/ops/inventory/barcodes error:", err);
    return mapBarcodeRouteError(err, "تعذر جلب بيانات مركز الباركود");
  }
});

async function handleBarcodesPost(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const tenantSlug = getActiveTenantSlug();
    await ensurePortalSchemaReady(tenantSlug);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "").trim().toUpperCase();

    const requiredAction =
      action === "EXPORT_LABELS" || action === "LOOKUP"
        ? "view"
        : "edit";

    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: requiredAction,
    });
    if (!auth.ok) return auth.response;

    const actor = {
      tenantSlug,
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول المخزون",
    };

    if (action === "ISSUE" || action === "RECODE") {
      const result = await prisma.$transaction((tx) =>
        issueOrRecodeBarcodeTx(tx, {
          tenantSlug,
          itemId: String(body.itemId || ""),
          conversionId: body.conversionId ? String(body.conversionId) : null,
          newBarcode: body.newBarcode ? String(body.newBarcode) : null,
          symbology: body.symbology ? normalizeSymbology(body.symbology) : undefined,
          prefix: body.prefix ? String(body.prefix) : undefined,
          generateIfMissing: Boolean(body.generateIfMissing ?? !body.newBarcode),
          reason: String(body.reason || (action === "ISSUE" ? "إصدار باركود جديد" : "")),
          preserveOldAsAlias: body.preserveOldAsAlias !== false,
          postingDate: body.postingDate ? String(body.postingDate) : undefined,
          actor,
        })
      );
      return NextResponse.json({
        success: true,
        result,
        message:
          result.auditActionType === "BARCODE_RECODE"
            ? `✅ تم إعادة ترميز الباركود (${result.oldBarcode} → ${result.newBarcode}) وتوثيقه في سجل التدقيق`
            : `✅ تم إصدار الباركود الجديد (${result.newBarcode}) بنجاح`,
      });
    }

    if (action === "BULK_ISSUE_MISSING") {
      const itemIds = Array.isArray(body.itemIds)
        ? body.itemIds.map((id) => String(id)).filter(Boolean)
        : undefined;
      const result = await prisma.$transaction((tx) =>
        bulkIssueMissingBarcodesTx(tx, {
          tenantSlug,
          itemIds,
          symbology: body.symbology ? normalizeSymbology(body.symbology) : "EAN13",
          prefix: body.prefix ? String(body.prefix) : undefined,
          reason: body.reason ? String(body.reason) : undefined,
          postingDate: body.postingDate ? String(body.postingDate) : undefined,
          actor,
        })
      );
      return NextResponse.json({
        success: true,
        ...result,
        message: `✅ تم إصدار باركود قياسي لعدد ${result.count} صنفاً بنجاح`,
      });
    }

    if (action === "ADD_ALIAS" || action === "DEACTIVATE_ALIAS") {
      const alias = await prisma.$transaction((tx) =>
        manageBarcodeAliasTx(tx, {
          tenantSlug,
          action: action === "ADD_ALIAS" ? "ADD" : "DEACTIVATE",
          itemId: body.itemId ? String(body.itemId) : undefined,
          conversionId: body.conversionId ? String(body.conversionId) : null,
          variantId: body.variantId ? String(body.variantId) : null,
          barcode: body.barcode ? String(body.barcode) : undefined,
          aliasType: body.aliasType ? normalizeAliasType(body.aliasType) : "SUPPLIER",
          symbology: body.symbology ? normalizeSymbology(body.symbology) : undefined,
          note: body.note ? String(body.note) : null,
          aliasId: body.aliasId ? String(body.aliasId) : undefined,
          postingDate: body.postingDate ? String(body.postingDate) : undefined,
          actor,
        })
      );
      return NextResponse.json({
        success: true,
        alias,
        message:
          action === "ADD_ALIAS"
            ? "✅ تم ربط الباركود البديل (Alias) بنجاح"
            : "✅ تم تعطيل الباركود البديل بنجاح",
      });
    }

    if (action === "SCAN_OPERATE") {
      const modeRaw = String(body.mode || "LOOKUP_ONLY").trim().toUpperCase();
      const validModes: BarcodeScanOperationMode[] = [
        "LOOKUP_ONLY",
        "GRN_RECEIVE",
        "STOCK_ADJUST_IN",
        "STOCK_ADJUST_OUT",
        "PICK_PACK",
        "DISPATCH_POD",
        "RETURN_QC",
        "POS_SALE_LOOKUP",
      ];
      const mode: BarcodeScanOperationMode = validModes.includes(modeRaw as BarcodeScanOperationMode)
        ? (modeRaw as BarcodeScanOperationMode)
        : "LOOKUP_ONLY";

      const opRes = await prisma.$transaction((tx) =>
        executeScanOperationTx(tx, {
          tenantSlug,
          mode,
          rawCode: String(body.code || body.rawCode || ""),
          selectedItemId: body.selectedItemId ? String(body.selectedItemId) : null,
          selectedConversionId: body.selectedConversionId ? String(body.selectedConversionId) : null,
          selectedVariantId: body.selectedVariantId ? String(body.selectedVariantId) : null,
          warehouseId: body.warehouseId ? String(body.warehouseId) : null,
          enteredQty: body.enteredQty !== undefined ? Number(body.enteredQty) : undefined,
          unitCostBase: body.unitCostBase !== undefined ? Number(body.unitCostBase) : undefined,
          referenceType: body.referenceType ? String(body.referenceType) : null,
          referenceId: body.referenceId ? String(body.referenceId) : null,
          batchCode: body.batchCode ? String(body.batchCode) : null,
          expiresAt: body.expiresAt ? String(body.expiresAt) : null,
          whZone: body.whZone ? String(body.whZone) : null,
          zoneLocation: body.zoneLocation ? String(body.zoneLocation) : null,
          zoneBin: body.zoneBin ? String(body.zoneBin) : null,
          fromUnreserved: body.fromUnreserved !== false,
          postGl: body.postGl !== false,
          postingDate: body.postingDate ? String(body.postingDate) : undefined,
          notes: body.notes ? String(body.notes) : null,
          actor,
        })
      );
      return NextResponse.json({
        success: true,
        ...opRes,
      });
    }

    if (action === "EXPORT_LABELS") {
      const rawItems = Array.isArray(body.items) ? (body.items as LabelItemSpec[]) : [];
      if (rawItems.length === 0) {
        return jsonError("يرجى اختيار صنف واحد على الأقل لتوليد الملصقات.", 400);
      }
      const canViewCost = canViewBarcodeInternalCost(auth.actor.userRole, "INVENTORY");
      const presetId = (String(body.presetId || "60x40mm") as LabelPresetId);
      const format = (String(body.format || "ZPL").toUpperCase() as LabelExportFormat);
      const visibility = {
        showCompanyName: Boolean(body.showCompanyName),
        companyName: body.companyName ? String(body.companyName) : undefined,
        showSku: body.showSku !== false,
        showUnitTier: body.showUnitTier !== false,
        showWholesalePrice: Boolean(body.showWholesalePrice),
        showRetailPrice: Boolean(body.showRetailPrice),
        showInternalCost: Boolean(body.showInternalCost) && canViewCost,
        canViewCost,
        showBatchAndExpiry: Boolean(body.showBatchAndExpiry),
        showLocation: Boolean(body.showLocation),
      };
      // Strip any client-supplied internalCost if user lacks RBAC cost permission
      const sanitizedItems = rawItems.map((it) => ({
        ...it,
        internalCost: canViewCost ? it.internalCost : null,
      }));

      if (format === "ZPL") {
        const zpl = buildZplLabels(sanitizedItems, presetId, visibility);
        return NextResponse.json({ success: true, format: "ZPL", content: zpl, fileName: `labels-${presetId}.zpl` });
      }
      if (format === "TSPL") {
        const tspl = buildTsplLabels(sanitizedItems, presetId, visibility);
        return NextResponse.json({ success: true, format: "TSPL", content: tspl, fileName: `labels-${presetId}.tspl` });
      }
      if (format === "ESCPOS") {
        const bytes = buildEscPosLabels(sanitizedItems, visibility);
        return NextResponse.json({
          success: true,
          format: "ESCPOS",
          contentBase64: Buffer.from(bytes).toString("base64"),
          fileName: `labels-${presetId}.escpos.bin`,
        });
      }
      const html = buildPrintableLabelsHtml(sanitizedItems, presetId, visibility);
      return NextResponse.json({ success: true, format: "PRINT_HTML", content: html, fileName: `labels-${presetId}.html` });
    }

    return jsonError(`إجراء غير معروف في مركز الباركود: ${action || "(empty)"}`, 400);
  } catch (err) {
    console.error("POST /api/ops/inventory/barcodes error:", err);
    return mapBarcodeRouteError(err, "تعذر تنفيذ عملية الباركود");
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleBarcodesPost(r));
});
