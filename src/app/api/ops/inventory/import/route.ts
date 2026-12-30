import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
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
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { bulkDeleteUnifiedCatalogItems } from "@/lib/catalog/unifiedCatalogService";
import {
  commitCatalogImportBatchTx,
  commitCatalogImportChunkTx,
  createEmptyDiffSummary,
  DEFAULT_DRY_RUN_PREVIEW_WARNING_THRESHOLD,
  generateCatalogImportTemplate,
  generateImportErrorSheet,
  MAX_TOTAL_IMPORT_ROWS,
  normalizeBarcodeDuplicatePolicy,
  parseCatalogImportInput,
  resolveImportChunkConfig,
  serializeImportBatch,
  validateCatalogImportRows,
  type ImportDiffSummary,
  type RowValidationError,
  type RowValidationWarning,
  type ValidationSummary,
} from "@/lib/catalog/catalogImportEngine";

export const dynamic = "force-dynamic";

function mapImportRouteError(err: unknown, fallback: string): NextResponse {
  const msg = err instanceof Error ? err.message : fallback;
  if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
  if (msg.includes("TENANT_SCOPE_MISMATCH")) return jsonError(msg, 403);
  if (msg.includes("BATCH_NOT_FOUND")) return jsonError(msg, 404);
  if (msg.includes("BATCH_ALREADY_CLEANED_UP")) return jsonError(msg, 409);
  return jsonError(msg || fallback, 500);
}

function buildChunkValidationSlice(
  fullValidation: ValidationSummary,
  startIdx: number,
  endIdx: number
): ValidationSummary {
  const minRowNumber = startIdx + 2;
  const maxRowNumber = endIdx + 1;
  const validRows = fullValidation.validRows.filter(
    (r) => r.rowNumber >= minRowNumber && r.rowNumber <= maxRowNumber
  );
  const invalidRows = fullValidation.invalidRows.filter(
    (r) => r.rowNumber >= minRowNumber && r.rowNumber <= maxRowNumber
  );
  const warnings = (fullValidation.warnings || []).filter(
    (w) => w.rowNumber >= minRowNumber && w.rowNumber <= maxRowNumber
  );
  const seenSkus = validRows.map((r) => r.sku).filter(Boolean);
  const seenBarcodes = validRows.map((r) => r.barcode).filter((b): b is string => Boolean(b));
  const diffSummary: ImportDiffSummary = createEmptyDiffSummary();
  for (const r of validRows) {
    if (r.diffAction === "UPDATE") {
      diffSummary.updateCount += 1;
      if (r.willReactivate) diffSummary.reactivateCount += 1;
      if ((r.changedFields?.length || 0) === 0 && !r.willReactivate) {
        diffSummary.unchangedUpdateCount += 1;
      }
    } else {
      diffSummary.createCount += 1;
    }
  }
  for (const er of invalidRows) {
    if (
      er.codes.some((c) =>
        ["DUPLICATE_SKU_IN_FILE", "DUPLICATE_SKU_DB", "DUPLICATE_BARCODE_IN_FILE", "DUPLICATE_BARCODE_DB"].includes(c)
      )
    ) {
      diffSummary.conflictCount += 1;
    }
    if (er.codes.includes("DUPLICATE_SKU_IN_FILE")) diffSummary.duplicateSkuInFileCount += 1;
    if (er.codes.includes("DUPLICATE_SKU_DB")) diffSummary.duplicateSkuDbCount += 1;
    if (er.codes.includes("DUPLICATE_BARCODE_IN_FILE") || er.codes.includes("DUPLICATE_BARCODE_DB")) {
      diffSummary.duplicateBarcodeCount += 1;
    }
    if (
      er.codes.some((c) =>
        [
          "INVALID_IMAGE_URL",
          "INVALID_GALLERY_URL",
          "INVALID_GALLERY_URLS_SYNTAX",
          "GALLERY_URL_LIMIT_EXCEEDED",
          "INVALID_SHORT_VIDEO_URL",
          "SHORT_VIDEO_LIMIT_EXCEEDED",
          "UNSUPPORTED_SHORT_VIDEO_FORMAT",
        ].includes(c)
      )
    ) {
      diffSummary.mediaValidationErrorCount += 1;
    }
  }
  return {
    totalRows: Math.max(0, endIdx - startIdx),
    validRows,
    invalidRows,
    warnings,
    seenSkus,
    seenBarcodes,
    detectedMapping: fullValidation.detectedMapping,
    diffSummary,
  };
}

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
      let warnings: RowValidationWarning[] = [];
      try {
        errors = JSON.parse(batch.errorsJson || "[]") as RowValidationError[];
      } catch {
        errors = [];
      }
      try {
        const parsedSummary = JSON.parse(batch.summaryJson || "{}") as {
          rowWarnings?: RowValidationWarning[];
        };
        if (Array.isArray(parsedSummary.rowWarnings)) {
          warnings = parsedSummary.rowWarnings;
        }
      } catch {
        warnings = [];
      }
      const errSheet = generateImportErrorSheet(errors, format, warnings);
      return new NextResponse(new Uint8Array(errSheet.buffer), {
        status: 200,
        headers: {
          "Content-Type": errSheet.contentType,
          "Content-Disposition": `attachment; filename="${errSheet.fileName}"`,
        },
      });
    }

    if (batchId) {
      const batch = await prisma.catalogImportBatch.findFirst({
        where: { id: batchId, tenantSlug },
      });
      if (!batch) return jsonError("دفعة الاستيراد غير موجودة ضمن هذا النطاق.", 404);
      return NextResponse.json({
        success: true,
        batch: serializeImportBatch(batch),
      });
    }

    const modeFilter = (req.nextUrl.searchParams.get("mode") || "").trim().toUpperCase();
    const batches = await prisma.catalogImportBatch.findMany({
      where: {
        tenantSlug,
        ...(modeFilter === "COMMIT" || modeFilter === "DRY_RUN" ? { mode: modeFilter } : {}),
      },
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
    await ensurePortalSchemaReady(tenantSlug);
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
        barcodePolicy: form.get("barcodePolicy") || "STRICT_UNIQUE",
        commitValidOnly: form.get("commitValidOnly") === "true",
        chunkSize: form.get("chunkSize") ?? undefined,
        chunked: form.get("chunked") === "true",
        batchId: form.get("batchId") || undefined,
        chunkIndex: form.get("chunkIndex") ?? undefined,
        totalChunks: form.get("totalChunks") ?? undefined,
        totalFileRows: form.get("totalFileRows") ?? undefined,
        rowOffset: form.get("rowOffset") ?? undefined,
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
    const priorSeenBarcodeOwners =
      bodyObj.priorSeenBarcodeOwners &&
      typeof bodyObj.priorSeenBarcodeOwners === "object" &&
      !Array.isArray(bodyObj.priorSeenBarcodeOwners)
        ? (bodyObj.priorSeenBarcodeOwners as Record<string, string>)
        : undefined;
    const duplicatePolicy =
      String(bodyObj.duplicatePolicy || "UPDATE").trim().toUpperCase() === "REJECT"
        ? "REJECT"
        : "UPDATE";
    const barcodePolicy = normalizeBarcodeDuplicatePolicy(bodyObj.barcodePolicy);
    const commitValidOnly = Boolean(bodyObj.commitValidOnly);
    const chunkConfig = resolveImportChunkConfig(bodyObj.chunkSize);
    const chunkSize = chunkConfig.chunkSize;
    const explicitChunked = Boolean(bodyObj.chunked) || chunkConfig.mode === "UNLIMITED_AUTO";
    const existingBatchId =
      typeof bodyObj.batchId === "string" && bodyObj.batchId.trim() ? bodyObj.batchId.trim() : null;
    const rawChunkIndex =
      bodyObj.chunkIndex !== undefined && bodyObj.chunkIndex !== null && String(bodyObj.chunkIndex).trim() !== ""
        ? Number(bodyObj.chunkIndex)
        : undefined;
    const rawTotalChunks =
      bodyObj.totalChunks !== undefined && bodyObj.totalChunks !== null && String(bodyObj.totalChunks).trim() !== ""
        ? Number(bodyObj.totalChunks)
        : undefined;
    const rawTotalFileRows =
      bodyObj.totalFileRows !== undefined && bodyObj.totalFileRows !== null && String(bodyObj.totalFileRows).trim() !== ""
        ? Number(bodyObj.totalFileRows)
        : undefined;
    const rowOffset =
      bodyObj.rowOffset !== undefined && bodyObj.rowOffset !== null && Number.isFinite(Number(bodyObj.rowOffset))
        ? Math.max(0, Math.floor(Number(bodyObj.rowOffset)))
        : 0;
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

    const resolvedFileFormat: "XLSX" | "CSV" | "JSON" =
      bodyObj.fileFormat === "XLSX" || bodyObj.fileFormat === "CSV" || bodyObj.fileFormat === "JSON"
        ? bodyObj.fileFormat
        : parsed.fileFormat;

    if (parsed.rawRows.length === 0) {
      return jsonError("الملف أو الصفوف فارغة ولا توجد بيانات للاستيراد.", 400);
    }
    if (parsed.rawRows.length > MAX_TOTAL_IMPORT_ROWS) {
      return jsonError(
        `الحد الأقصى الإجمالي لملف الاستيراد هو ${MAX_TOTAL_IMPORT_ROWS.toLocaleString("en-US")} صف؛ يرجى تقسيم الملف.`,
        400
      );
    }

    const validation = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug,
        rawRows: parsed.rawRows,
        detectedMapping: parsed.detectedMapping,
        duplicatePolicy,
        barcodePolicy,
        priorSeenSkus,
        priorSeenBarcodes,
        priorSeenBarcodeOwners,
        rowOffset,
      })
    );

    if (mode === "DRY_RUN" || mode === "STAGED_PREVIEW") {
      const prefix = mode === "STAGED_PREVIEW" ? "STG" : "DRY";
      const batchNumber = `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
      const largeFileWarning = validation.totalRows > DEFAULT_DRY_RUN_PREVIEW_WARNING_THRESHOLD;
      const estimatedChunks = Math.max(1, Math.ceil(validation.totalRows / chunkSize));
      const bannerWarnings: string[] = [];
      if (largeFileWarning) {
        bannerWarnings.push(
          `الملف يحتوي على ${validation.totalRows} صف (يتجاوز عتبة المعاينة الافتراضية ${DEFAULT_DRY_RUN_PREVIEW_WARNING_THRESHOLD} صف) — سيتم الاعتماد تلقائياً بنظام الدفعات الذرية المجزأة (${estimatedChunks} دفعات × ${chunkSize} صف) مع إمكانية الإيقاف المؤقت والاستئناف.`
        );
      }

      const nowIso = new Date().toISOString();
      const batch = await prisma.catalogImportBatch.create({
        data: {
          tenantSlug,
          batchNumber,
          fileName,
          fileFormat: resolvedFileFormat,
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
            rowWarnings: validation.warnings,
            zeroSpreadCount: validation.validRows.filter((r) => r.pricingFlags?.includes("ZERO_SPREAD")).length,
            belowMinSellPriceCount: validation.validRows.filter((r) => r.pricingFlags?.includes("BELOW_MIN_SELL_PRICE")).length,
            proposedUomCount: validation.validRows.filter((r) => Boolean(r.proposedUnitConversion)).length,
            referenceSource: referenceSourceLabel,
            diffSummary: validation.diffSummary,
            largeFileWarning,
            recommendedChunkSize: chunkSize,
            estimatedChunks,
            duplicatePolicy,
            barcodePolicy,
            audit: {
              actorId: actor.userId ?? null,
              actorName: actor.userDisplay,
              actorRole: actor.userRole,
              startedAt: nowIso,
              completedAt: nowIso,
            },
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
        seenBarcodeOwners: validation.seenBarcodeOwners || {},
        barcodePolicy,
        chunkMode: chunkConfig.mode,
        diffSummary: validation.diffSummary,
        largeFileWarning,
        warnings: bannerWarnings,
        rowWarnings: validation.warnings,
        recommendedChunkSize: chunkSize,
        estimatedChunks,
        detectedMapping: validation.detectedMapping,
        previewValidRows: validation.validRows.slice(0, 50),
        errors: validation.invalidRows,
        errorReportCsvBase64: errCsv,
      });
    }

    // Strict atomic commit fails cleanly with 422 if any invalid rows exist and commitValidOnly is false
    if (validation.invalidRows.length > 0 && !commitValidOnly) {
      const errCsv = generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64");
      const errXlsx = generateImportErrorSheet(validation.invalidRows, "xlsx", validation.warnings).buffer.toString("base64");
      const nowIso = new Date().toISOString();

      let errorBatchId = existingBatchId;
      if (existingBatchId) {
        const existing = await prisma.catalogImportBatch.findFirst({
          where: { id: existingBatchId, tenantSlug },
          select: { id: true, errorsJson: true, summaryJson: true },
        });
        if (existing) {
          let prevErrors: RowValidationError[] = [];
          let prevSummary: Record<string, unknown> = {};
          try {
            prevErrors = JSON.parse(existing.errorsJson || "[]") as RowValidationError[];
          } catch {
            prevErrors = [];
          }
          try {
            prevSummary = JSON.parse(existing.summaryJson || "{}") as Record<string, unknown>;
          } catch {
            prevSummary = {};
          }
          const prevChunk = (prevSummary.chunkProgress as Record<string, unknown> | undefined) || {};
          await prisma.catalogImportBatch.update({
            where: { id: existing.id },
            data: {
              invalidRows: prevErrors.length + validation.invalidRows.length,
              errorsJson: JSON.stringify([...prevErrors, ...validation.invalidRows]),
              summaryJson: JSON.stringify({
                ...prevSummary,
                chunkProgress: {
                  ...prevChunk,
                  failedChunkIndex: Number.isFinite(rawChunkIndex) ? rawChunkIndex : null,
                  lastError: `فشل التحقق في الدفعة الفرعية (${validation.invalidRows.length} صفوف غير صالحة)`,
                },
              }),
            },
          });
        }
      } else {
        const failedBatch = await prisma.catalogImportBatch.create({
          data: {
            tenantSlug,
            batchNumber: `ERR-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
            fileName,
            fileFormat: resolvedFileFormat,
            mode: "COMMIT",
            status: "FAILED",
            totalRows: validation.totalRows,
            validRows: validation.validRows.length,
            invalidRows: validation.invalidRows.length,
            committedItems: 0,
            columnMappingJson: JSON.stringify(validation.detectedMapping),
            errorsJson: JSON.stringify(validation.invalidRows),
            summaryJson: JSON.stringify({
              diffSummary: validation.diffSummary,
              duplicatePolicy,
              commitValidOnly: false,
              audit: {
                actorId: actor.userId ?? null,
                actorName: actor.userDisplay,
                actorRole: actor.userRole,
                startedAt: nowIso,
                completedAt: nowIso,
              },
            }),
            createdById: actor.userId ?? null,
            createdByName: actor.userDisplay,
          },
        });
        errorBatchId = failedBatch.id;
      }
      return NextResponse.json(
        {
          success: false,
          code: "IMPORT_VALIDATION_FAILED",
          error: `يوجد ${validation.invalidRows.length} صفوف غير صالحة؛ لم يتم حفظ أي صنف للحفاظ على سلامة الدفعة الذرية.`,
          batchId: errorBatchId,
          totalRows: validation.totalRows,
          validCount: validation.validRows.length,
          invalidCount: validation.invalidRows.length,
          diffSummary: validation.diffSummary,
          errors: validation.invalidRows,
          errorReportCsvBase64: errCsv,
          errorReportXlsxBase64: errXlsx,
        },
        { status: 422 }
      );
    }

    const isExplicitChunkRequest =
      Number.isFinite(rawChunkIndex) || existingBatchId !== null;

    if (validation.validRows.length === 0 && !isExplicitChunkRequest) {
      return jsonError("لا توجد صفوف صالحة للاعتماد في هذا الملف.", 422);
    }

    const idemKey = extractIdempotencyKey(req);

    // Path A: Explicit resumable client-driven chunk commit (supports pause/resume + progress UI)
    if (isExplicitChunkRequest) {
      const safeChunkIdx = Number.isFinite(rawChunkIndex) ? Math.max(0, Math.floor(rawChunkIndex!)) : 0;
      const safeTotalChunks = Number.isFinite(rawTotalChunks)
        ? Math.max(1, Math.floor(rawTotalChunks!))
        : Math.max(1, safeChunkIdx + 1);
      const safeTotalFileRows = Number.isFinite(rawTotalFileRows)
        ? Math.max(validation.totalRows, Math.floor(rawTotalFileRows!))
        : validation.totalRows;

      const chunkCommitted = await prisma.$transaction(
        (tx) =>
          commitCatalogImportChunkTx(tx, {
            tenantSlug,
            existingBatchId,
            fileName,
            fileFormat: resolvedFileFormat,
            validation,
            chunkIndex: safeChunkIdx,
            totalChunks: safeTotalChunks,
            chunkSize,
            totalFileRows: safeTotalFileRows,
            commitValidOnly,
            duplicatePolicy,
            idempotencyKey: !existingBatchId && idemKey ? `${tenantSlug}:${idemKey}` : null,
            actor,
          }),
        { maxWait: 10000, timeout: 60000 }
      );

      const completed = chunkCommitted.chunkProgress.nextChunkIndex === null;
      const errCsv =
        validation.invalidRows.length > 0 || validation.warnings.length > 0
          ? generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64")
          : null;

      return NextResponse.json(
        {
          success: true,
          mode: "COMMIT",
          chunked: true,
          chunkMode: chunkConfig.mode,
          barcodePolicy,
          completed,
          chunkAlreadyCommitted: chunkCommitted.chunkAlreadyCommitted,
          batchId: chunkCommitted.batch.id,
          batchNumber: chunkCommitted.batch.batchNumber,
          status: chunkCommitted.batch.status,
          chunkIndex: safeChunkIdx,
          totalChunks: safeTotalChunks,
          chunkSize,
          chunkProgress: chunkCommitted.chunkProgress,
          committedCount: chunkCommitted.batch.committedItems,
          chunkCommittedCount: chunkCommitted.committedItems.length,
          createdCount: chunkCommitted.diffSummary.createCount,
          updatedCount: chunkCommitted.diffSummary.updateCount,
          invalidCount: chunkCommitted.batch.invalidRows,
          warningCount: validation.warnings.length,
          seenSkus: validation.seenSkus,
          seenBarcodes: validation.seenBarcodes,
          seenBarcodeOwners: validation.seenBarcodeOwners || {},
          diffSummary: chunkCommitted.diffSummary,
          items: chunkCommitted.committedItems,
          errors: validation.invalidRows,
          rowWarnings: validation.warnings,
          errorReportCsvBase64: errCsv,
        },
        { status: completed ? 201 : 200 }
      );
    }

    // Path B: Automatic server-side chunked atomic commit for >1,000 rows (or explicit chunked=true)
    const shouldAutoChunk =
      parsed.rawRows.length > DEFAULT_DRY_RUN_PREVIEW_WARNING_THRESHOLD ||
      (explicitChunked && parsed.rawRows.length > chunkSize);

    if (shouldAutoChunk) {
      const totalFileRows = parsed.rawRows.length;
      const totalChunks = Math.ceil(totalFileRows / chunkSize);
      let activeBatchId: string | null = null;
      let activeBatchNumber = "";
      let activeStatus = "PARTIAL_COMMITTED";
      let lastChunkProgress = null;
      let lastDiffSummary = validation.diffSummary;
      const allCommittedItems: Array<{ id: string; sku: string; nameAr: string; diffAction: "CREATE" | "UPDATE" }> = [];

      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx += 1) {
        const start = chunkIdx * chunkSize;
        const end = Math.min(totalFileRows, start + chunkSize);
        const sliceValidation = buildChunkValidationSlice(validation, start, end);

        try {
          const chunkRes = await prisma.$transaction(
            (tx) =>
              commitCatalogImportChunkTx(tx, {
                tenantSlug,
                existingBatchId: activeBatchId,
                fileName,
                fileFormat: resolvedFileFormat,
                validation: sliceValidation,
                chunkIndex: chunkIdx,
                totalChunks,
                chunkSize,
                totalFileRows,
                commitValidOnly,
                duplicatePolicy,
                idempotencyKey: chunkIdx === 0 && idemKey ? `${tenantSlug}:${idemKey}` : null,
                actor,
              }),
            { maxWait: 10000, timeout: 60000 }
          );
          activeBatchId = chunkRes.batch.id;
          activeBatchNumber = chunkRes.batch.batchNumber;
          activeStatus = chunkRes.batch.status;
          lastChunkProgress = chunkRes.chunkProgress;
          lastDiffSummary = chunkRes.diffSummary;
          allCommittedItems.push(...chunkRes.committedItems);
        } catch (chunkErr) {
          const chunkErrMsg = chunkErr instanceof Error ? chunkErr.message : "فشل اعتماد دفعة فرعية";
          if (activeBatchId) {
            const partial = await prisma.catalogImportBatch.findFirst({
              where: { id: activeBatchId, tenantSlug },
              select: { id: true, summaryJson: true },
            });
            if (partial) {
              let prevSum: Record<string, unknown> = {};
              try {
                prevSum = JSON.parse(partial.summaryJson || "{}") as Record<string, unknown>;
              } catch {
                prevSum = {};
              }
              const prevProg = (prevSum.chunkProgress as Record<string, unknown> | undefined) || {};
              await prisma.catalogImportBatch.update({
                where: { id: partial.id },
                data: {
                  status: "PARTIAL_COMMITTED",
                  summaryJson: JSON.stringify({
                    ...prevSum,
                    chunkProgress: {
                      ...prevProg,
                      failedChunkIndex: chunkIdx,
                      nextChunkIndex: chunkIdx,
                      lastError: chunkErrMsg,
                    },
                  }),
                },
              });
            }
          }
          if (isCommercialPeriodLockError(chunkErrMsg)) return periodLockedError(chunkErrMsg);
          return NextResponse.json(
            {
              success: false,
              code: "IMPORT_CHUNK_FAILED",
              error: `تعذر اعتماد الدفعة الفرعية ${chunkIdx + 1}/${totalChunks}: ${chunkErrMsg}`,
              batchId: activeBatchId,
              batchNumber: activeBatchNumber || undefined,
              failedChunkIndex: chunkIdx,
              chunkProgress: lastChunkProgress,
              committedCount: allCommittedItems.length,
            },
            { status: 500 }
          );
        }
      }

      const errCsv =
        validation.invalidRows.length > 0 || validation.warnings.length > 0
          ? generateImportErrorSheet(validation.invalidRows, "csv", validation.warnings).buffer.toString("base64")
          : null;

      return NextResponse.json(
        {
          success: true,
          mode: "COMMIT",
          chunked: true,
          chunkMode: chunkConfig.mode,
          barcodePolicy,
          completed: true,
          batchId: activeBatchId,
          batchNumber: activeBatchNumber,
          status: activeStatus,
          chunkSize,
          totalChunks,
          chunkProgress: lastChunkProgress,
          committedCount: allCommittedItems.length,
          createdCount: lastDiffSummary.createCount,
          updatedCount: lastDiffSummary.updateCount,
          invalidCount: validation.invalidRows.length,
          warningCount: validation.warnings.length,
          diffSummary: lastDiffSummary,
          items: allCommittedItems,
          errors: validation.invalidRows,
          rowWarnings: validation.warnings,
          errorReportCsvBase64: errCsv,
        },
        { status: 201 }
      );
    }

    // Path C: Standard single-transaction commit (<= 1,000 rows)
    const committed = await prisma.$transaction(
      (tx) =>
        commitCatalogImportBatchTx(tx, {
          tenantSlug,
          fileName,
          fileFormat: resolvedFileFormat,
          validation,
          commitValidOnly,
          duplicatePolicy,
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
        chunked: false,
        completed: true,
        batchId: committed.batch.id,
        batchNumber: committed.batch.batchNumber,
        status: committed.batch.status,
        committedCount: committed.committedItems.length,
        createdCount: committed.createdCount,
        updatedCount: committed.updatedCount,
        invalidCount: validation.invalidRows.length,
        warningCount: validation.warnings.length,
        seenSkus: validation.seenSkus,
        seenBarcodes: validation.seenBarcodes,
        diffSummary: committed.diffSummary,
        chunkProgress: committed.chunkProgress,
        items: committed.committedItems,
        errors: validation.invalidRows,
        rowWarnings: validation.warnings,
        errorReportCsvBase64: diagCsv,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("POST /api/ops/inventory/import error:", err);
    return mapImportRouteError(err, "تعذر استيراد ملف الأصناف");
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, (r) => handleImportPost(r));
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "inventory",
      action: "delete",
    });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const batchId = String(
      req.nextUrl.searchParams.get("batchId") || body.batchId || ""
    ).trim();
    if (!batchId) {
      return jsonError("معرف دفعة الاستيراد (batchId) مطلوب للتراجع أو الحذف.", 400);
    }

    const referencedPolicy =
      String(
        req.nextUrl.searchParams.get("referencedPolicy") || body.referencedPolicy || "ARCHIVE"
      )
        .trim()
        .toUpperCase() === "SKIP"
        ? "SKIP"
        : "ARCHIVE";

    const actor = {
      userId: auth.actor.userId,
      userRole: auth.actor.userRole,
      userDisplay: auth.actor.userDisplay || "مسؤول المخزون",
    };

    const existing = await prisma.catalogImportBatch.findUnique({
      where: { id: batchId },
      select: { id: true, tenantSlug: true, batchNumber: true, mode: true, committedItems: true },
    });
    if (!existing) {
      return jsonError("BATCH_NOT_FOUND: دفعة الاستيراد غير موجودة.", 404);
    }
    if (existing.tenantSlug !== tenantSlug) {
      return jsonError("TENANT_SCOPE_MISMATCH: لا يمكن حذف أو استرجاع دفعة تابعة لمنشأة أخرى.", 403);
    }

    // Dry-run / failed zero-commit batch records can be deleted cleanly inside a tenant-scoped transaction
    if (existing.mode !== "COMMIT" || existing.committedItems === 0) {
      await prisma.$transaction(async (tx) => {
        const deleted = await tx.catalogImportBatch.deleteMany({
          where: { id: existing.id, tenantSlug },
        });
        if (deleted.count === 0) {
          throw new Error("TENANT_SCOPE_MISMATCH: تعذر حذف سجل الدفعة ضمن نطاق المنشأة.");
        }
        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "DELETE_IMPORT_BATCH_RECORD",
          entityReference: `ImportBatch:${existing.batchNumber}`,
          details: `[tenant:${tenantSlug}] حذف سجل دفعة فحص/استيراد فارغة (${existing.mode})`,
        });
      });
      return NextResponse.json({
        success: true,
        deletedRecord: true,
        batchId: existing.id,
        batchNumber: existing.batchNumber,
        message: `✅ تم حذف سجل الدفعة ${existing.batchNumber}`,
      });
    }

    const rollbackRes = await bulkDeleteUnifiedCatalogItems({
      importBatchId: existing.id,
      referencedPolicy,
      tenantSlug,
      actor,
    });
    return NextResponse.json(rollbackRes);
  } catch (err) {
    console.error("DELETE /api/ops/inventory/import error:", err);
    return mapImportRouteError(err, "تعذر التراجع عن دفعة الاستيراد");
  }
});
