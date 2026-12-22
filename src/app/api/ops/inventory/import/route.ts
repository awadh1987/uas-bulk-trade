import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "@/lib/inventory/defaultSeedHelpers";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency, extractIdempotencyKey } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant";
import {
  commitCatalogImportBatchTx,
  generateCatalogImportTemplate,
  generateImportErrorSheet,
  parseCatalogImportInput,
  serializeImportBatch,
  validateCatalogImportRows,
  type RowValidationError,
} from "@/lib/catalog/catalogImportEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const action = (req.nextUrl.searchParams.get("action") || "").trim().toLowerCase();
    const formatRaw = (req.nextUrl.searchParams.get("format") || "xlsx").trim().toLowerCase();
    const format: "xlsx" | "csv" = formatRaw === "csv" ? "csv" : "xlsx";
    const langRaw = (req.nextUrl.searchParams.get("lang") || "en").trim().toLowerCase();
    const headerLang: "en" | "ar" = langRaw === "ar" ? "ar" : "en";

    if (action === "template") {
      const tpl = generateCatalogImportTemplate(format, headerLang);
      return new NextResponse(new Uint8Array(tpl.buffer), {
        status: 200,
        headers: {
          "Content-Type": tpl.contentType,
          "Content-Disposition": `attachment; filename="${tpl.fileName}"`,
        },
      });
    }

    const batchId = (req.nextUrl.searchParams.get("batchId") || "").trim();
    const download = (req.nextUrl.searchParams.get("download") || "").trim().toLowerCase();
    if (batchId && download === "errors") {
      const batch = await prisma.catalogImportBatch.findFirst({
        where: { id: batchId, tenantSlug },
      });
      if (!batch) return jsonError("دفعة الاستيراد غير موجودة ضمن هذا النطاق.", 404);
      let errors: RowValidationError[] = [];
      try {
        errors = JSON.parse(batch.errorsJson || "[]") as RowValidationError[];
      } catch {
        errors = [];
      }
      const errSheet = generateImportErrorSheet(errors, format);
      return new NextResponse(new Uint8Array(errSheet.buffer), {
        status: 200,
        headers: {
          "Content-Type": errSheet.contentType,
          "Content-Disposition": `attachment; filename="${errSheet.fileName}"`,
        },
      });
    }

    const batches = await prisma.catalogImportBatch.findMany({
      where: { tenantSlug },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    return NextResponse.json({
      success: true,
      batches: batches.map(serializeImportBatch),
    });
  } catch (err) {
    console.error("GET /api/ops/inventory/import error:", err);
    return jsonError("تعذر معالجة طلب استيراد الأصناف", 500);
  }
});

async function handleImportPost(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    await Promise.all([
      ensureDefaultUomsSeeded(),
      ensureDefaultCategoriesSeeded(),
      ensureDefaultWarehousesSeeded(),
    ]);

    const tenantSlug = getActiveTenantSlug();
    const contentType = req.headers.get("content-type") || "";
    let bodyObj: Record<string, unknown> = {};
    let fileBuffer: Buffer | undefined;
    let fileName = "catalog-import.xlsx";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (file instanceof File) {
        fileName = file.name || fileName;
        fileBuffer = Buffer.from(await file.arrayBuffer());
      }
      const rawMap = form.get("columnMapping");
      let parsedMapping: Record<string, string> | undefined;
      if (typeof rawMap === "string" && rawMap.trim()) {
        try {
          parsedMapping = JSON.parse(rawMap) as Record<string, string>;
        } catch {
          parsedMapping = undefined;
        }
      }
      bodyObj = {
        mode: form.get("mode") || "DRY_RUN",
        duplicatePolicy: form.get("duplicatePolicy") || "UPDATE",
        commitValidOnly: form.get("commitValidOnly") === "true",
        columnMapping: parsedMapping,
      };
    } else {
      bodyObj = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      if (bodyObj.fileName) fileName = String(bodyObj.fileName);
      if (typeof bodyObj.fileBase64 === "string" && bodyObj.fileBase64.trim()) {
        fileBuffer = Buffer.from(bodyObj.fileBase64.trim(), "base64");
      }
    }

    const auth = await authorizeApiAction(bodyObj, req, {
      moduleId: "inventory",
      action: "create",
    });
    if (!auth.ok) return auth.response;

    const actor = {
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول المخزون",
    };

    const rawMode = String(bodyObj.mode || "DRY_RUN").trim().toUpperCase();
    const mode: "DRY_RUN" | "STAGED_PREVIEW" | "COMMIT" =
      rawMode === "COMMIT"
        ? "COMMIT"
        : rawMode === "STAGED_PREVIEW"
          ? "STAGED_PREVIEW"
          : "DRY_RUN";
    const referenceSourceLabel = String(bodyObj.referenceSource || "").trim().slice(0, 80) || null;
    const priorSeenSkus = Array.isArray(bodyObj.priorSeenSkus)
      ? bodyObj.priorSeenSkus.map((s) => String(s ?? ""))
      : undefined;
    const priorSeenBarcodes = Array.isArray(bodyObj.priorSeenBarcodes)
      ? bodyObj.priorSeenBarcodes.map((s) => String(s ?? ""))
      : undefined;
    const rowOffset = Number.isFinite(Number(bodyObj.rowOffset)) ? Math.max(0, Math.trunc(Number(bodyObj.rowOffset))) : 0;
    const duplicatePolicy =
      String(bodyObj.duplicatePolicy || "UPDATE").trim().toUpperCase() === "REJECT"
        ? "REJECT"
        : "UPDATE";
    const commitValidOnly = Boolean(bodyObj.commitValidOnly);
    const columnMapping =
      bodyObj.columnMapping && typeof bodyObj.columnMapping === "object"
        ? (bodyObj.columnMapping as Record<string, string>)
        : undefined;

    const parsed = parseCatalogImportInput({
      buffer: fileBuffer,
      fileName,
      csvText: typeof bodyObj.csvText === "string" ? bodyObj.csvText : undefined,
      rows: Array.isArray(bodyObj.rows)
        ? (bodyObj.rows as Array<Record<string, unknown>>)
        : undefined,
      columnMapping,
    });

    if (parsed.rawRows.length === 0) {
      return jsonError("الملف أو الصفوف فارغة ولا توجد بيانات للاستيراد.", 400);
    }
    if (parsed.rawRows.length > 1000) {
      return jsonError("الحد الأقصى للاستيراد في الدفعة الواحدة هو 1000 صف.", 400);
    }

    const validation = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug,
        rawRows: parsed.rawRows,
        detectedMapping: parsed.detectedMapping,
        duplicatePolicy,
        priorSeenSkus,
        priorSeenBarcodes,
        rowOffset,
      })
    );

    if (mode === "DRY_RUN" || mode === "STAGED_PREVIEW") {
      const prefix = mode === "STAGED_PREVIEW" ? "STG" : "DRY";
      const batchNumber = `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
      const batch = await prisma.catalogImportBatch.create({
        data: {
          tenantSlug,
          batchNumber,
          fileName,
          fileFormat: parsed.fileFormat,
          mode,
          status:
            mode === "STAGED_PREVIEW"
              ? "STAGED_PREVIEW"
              : validation.invalidRows.length > 0
                ? "PARTIAL_ERRORS"
                : "VALIDATED",
          totalRows: validation.totalRows,
          validRows: validation.validRows.length,
          invalidRows: validation.invalidRows.length,
          committedItems: 0,
          columnMappingJson: JSON.stringify(validation.detectedMapping),
          errorsJson: JSON.stringify(validation.invalidRows),
          summaryJson: JSON.stringify({
            previewCount: validation.validRows.length,
            warningCount: validation.warnings.length,
            zeroSpreadCount: validation.validRows.filter((r) => r.pricingFlags?.includes("ZERO_SPREAD")).length,
            proposedUomCount: validation.validRows.filter((r) => Boolean(r.proposedUnitConversion)).length,
            referenceSource: referenceSourceLabel,
          }),
          createdById: actor.userId ?? null,
          createdByName: actor.userDisplay,
        },
      });
      const errCsv =
        validation.invalidRows.length > 0 || validation.warnings.length > 0
          ? generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64")
          : null;
      return NextResponse.json({
        success: true,
        mode,
        referenceSource: referenceSourceLabel,
        batchId: batch.id,
        batchNumber: batch.batchNumber,
        totalRows: validation.totalRows,
        validCount: validation.validRows.length,
        invalidCount: validation.invalidRows.length,
        warningCount: validation.warnings.length,
        seenSkus: validation.seenSkus,
        seenBarcodes: validation.seenBarcodes,
        detectedMapping: validation.detectedMapping,
        previewValidRows: validation.validRows.slice(0, 50),
        errors: validation.invalidRows,
        warnings: validation.warnings,
        errorReportCsvBase64: errCsv,
      });
    }

    // Strict atomic commit fails cleanly with 422 if any invalid rows exist and commitValidOnly is false
    if (validation.invalidRows.length > 0 && !commitValidOnly) {
      const errCsv = generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64");
      const errXlsx = generateImportErrorSheet(validation.invalidRows, "xlsx", validation.warnings).buffer.toString("base64");
      const failedBatch = await prisma.catalogImportBatch.create({
        data: {
          tenantSlug,
          batchNumber: `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
          fileName,
          fileFormat: parsed.fileFormat,
          mode: "COMMIT",
          status: "FAILED",
          totalRows: validation.totalRows,
          validRows: validation.validRows.length,
          invalidRows: validation.invalidRows.length,
          committedItems: 0,
          columnMappingJson: JSON.stringify(validation.detectedMapping),
          errorsJson: JSON.stringify(validation.invalidRows),
          createdById: actor.userId ?? null,
          createdByName: actor.userDisplay,
        },
      });
      return NextResponse.json(
        {
          success: false,
          code: "IMPORT_VALIDATION_FAILED",
          error: `يوجد ${validation.invalidRows.length} صفوف غير صالحة؛ لم يتم حفظ أي صنف للحفاظ على سلامة الدفعة الذرية.`,
          batchId: failedBatch.id,
          totalRows: validation.totalRows,
          validCount: validation.validRows.length,
          invalidCount: validation.invalidRows.length,
          errors: validation.invalidRows,
          errorReportCsvBase64: errCsv,
          errorReportXlsxBase64: errXlsx,
        },
        { status: 422 }
      );
    }

    if (validation.validRows.length === 0) {
      return jsonError("لا توجد صفوف صالحة للاعتماد في هذا الملف.", 422);
    }

    const idemKey = extractIdempotencyKey(req);
    const committed = await prisma.$transaction(
      (tx) =>
        commitCatalogImportBatchTx(tx, {
          tenantSlug,
          fileName,
          fileFormat: parsed.fileFormat,
          validation,
          commitValidOnly,
          idempotencyKey: idemKey ? `${tenantSlug}:${idemKey}` : null,
          actor,
        }),
      { maxWait: 10000, timeout: 60000 }
    );

    const diagCsv =
      validation.invalidRows.length > 0 || validation.warnings.length > 0
        ? generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64")
        : null;

    return NextResponse.json(
      {
        success: true,
        mode: "COMMIT",
        batchId: committed.batch.id,
        batchNumber: committed.batch.batchNumber,
        committedCount: committed.committedItems.length,
        invalidCount: validation.invalidRows.length,
        warningCount: validation.warnings.length,
        seenSkus: validation.seenSkus,
        seenBarcodes: validation.seenBarcodes,
        items: committed.committedItems,
        errors: validation.invalidRows,
        warnings: validation.warnings,
        errorReportCsvBase64: diagCsv,
      },
      { status: 201 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "تعذر استيراد ملف الأصناف";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    console.error("POST /api/ops/inventory/import error:", err);
    return jsonError(msg, 500);
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleImportPost(r));
});
