import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getBootstrapState } from "@/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "@/lib/accountingCoreEngine";
import { ensureCommercialTenantDefaults } from "@/lib/tenant/commercialBootstrapDefaults";
import {
  AUTO_UNLIMITED_CHUNK_SIZE,
  isVariantSkuOf,
  resolveImportChunkConfig,
  validateCatalogImportRows,
} from "@/lib/catalog/catalogImportEngine";
import { bulkDeleteUnifiedCatalogItems } from "@/lib/catalog/unifiedCatalogService";
import { GET as importGET, POST as importPOST } from "@/app/api/ops/inventory/import/route";
import { issueSessionToken, SESSION_COOKIE_NAME } from "@/lib/authSession";
import { assertNotProdDatabaseInTest, assertPostgresUrlInTest } from "@/lib/testDbGuard";
import { sanitizeSpeechText } from "@/lib/speechSanitizer";
import { sanitizeCopilotVisibleReply } from "@/lib/ai/yemeniLocalization";
import * as XLSX from "xlsx";

test("Unlimited Auto-Chunked Import, Barcode Variant Policy & Immutable Rollback", async (t) => {
  assertNotProdDatabaseInTest();
  assertPostgresUrlInTest();
  await getBootstrapState();
  await ensure6GenerationCoaHierarchy();
  await ensureCommercialTenantDefaults(undefined, { reconcileCatalog: false });

  const adminUser = await prisma.user.findFirstOrThrow({
    where: { role: { in: ["SUPER_ADMIN", "CHIEF_ACCOUNTANT"] } },
    orderBy: { createdAt: "asc" },
  });

  const token = issueSessionToken({
    userId: adminUser.id,
    userRole: adminUser.role,
    tenantId: "default",
    userDisplay: "System Admin",
  });

  await t.test("1. resolveImportChunkConfig supports UNLIMITED/ALL auto-chunking and custom sizes", () => {
    const u1 = resolveImportChunkConfig("UNLIMITED");
    assert.equal(u1.mode, "UNLIMITED_AUTO");
    assert.equal(u1.chunkSize, AUTO_UNLIMITED_CHUNK_SIZE);

    const u2 = resolveImportChunkConfig("ALL");
    assert.equal(u2.mode, "UNLIMITED_AUTO");
    assert.equal(u2.chunkSize, AUTO_UNLIMITED_CHUNK_SIZE);

    const f1 = resolveImportChunkConfig(750);
    assert.equal(f1.mode, "FIXED");
    assert.equal(f1.chunkSize, 750);

    assert.equal(isVariantSkuOf("1010001-v2", "1010001"), true);
    assert.equal(isVariantSkuOf("1010001-V1", "1010001-V2"), true);
    assert.equal(isVariantSkuOf("2020002", "1010001"), false);
  });

  await t.test("2. Barcode duplicate policies: STRICT_UNIQUE vs WARN_ON_VARIANT_BARCODE vs ALLOW_PACK_VARIANT_BARCODE", async () => {
    const rows = [
      { sku: "1010001", barcode: "6291010001000", nameAr: "صنف أساسي", purchasePrice: 100, bulkUnitPrice: 130 },
      { sku: "1010001-v2", barcode: "6291010001000", nameAr: "صنف فرعي عبوة 2", purchasePrice: 200, bulkUnitPrice: 260 },
      { sku: "9090009", barcode: "6291010001000", nameAr: "صنف غير مرتبط بنفس الباركود", purchasePrice: 50, bulkUnitPrice: 70 },
    ];
    const mapping = {
      sku: "sku",
      barcode: "barcode",
      nameAr: "nameAr",
      purchasePrice: "purchasePrice",
      bulkUnitPrice: "bulkUnitPrice",
    } as const;

    // A. STRICT_UNIQUE (default) hard-fails both duplicate barcodes
    const strictRes = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug: "default",
        rawRows: rows,
        detectedMapping: { ...mapping },
        barcodePolicy: "STRICT_UNIQUE",
      })
    );
    assert.equal(strictRes.validRows.length, 1);
    assert.equal(strictRes.invalidRows.length, 2);
    assert.ok(strictRes.invalidRows.every((e) => e.codes.includes("DUPLICATE_BARCODE_IN_FILE")));

    // B. WARN_ON_VARIANT_BARCODE allows 1010001-v2 with warning, still blocks unrelated 9090009
    const variantRes = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug: "default",
        rawRows: rows,
        detectedMapping: { ...mapping },
        barcodePolicy: "WARN_ON_VARIANT_BARCODE",
      })
    );
    assert.equal(variantRes.validRows.length, 2);
    assert.equal(variantRes.invalidRows.length, 1);
    assert.equal(variantRes.invalidRows[0]?.sku, "9090009");
    assert.ok(
      variantRes.warnings.some(
        (w) => w.sku === "1010001-V2" && w.codes.includes("SHARED_VARIANT_BARCODE")
      )
    );

    // C. ALLOW_PACK_VARIANT_BARCODE allows all 3 distinct SKUs with warnings while SKU duplicates still hard-fail
    const allowRes = await prisma.$transaction((tx) =>
      validateCatalogImportRows(tx, {
        tenantSlug: "default",
        rawRows: [
          ...rows,
          { sku: "1010001", barcode: "6299999999999", nameAr: "تكرار SKU ممنوع", purchasePrice: 100, bulkUnitPrice: 130 },
        ],
        detectedMapping: { ...mapping },
        barcodePolicy: "ALLOW_PACK_VARIANT_BARCODE",
      })
    );
    assert.equal(allowRes.validRows.length, 3);
    assert.equal(allowRes.invalidRows.length, 1);
    assert.ok(allowRes.invalidRows[0]?.codes.includes("DUPLICATE_SKU_IN_FILE"));
    assert.ok(allowRes.warnings.filter((w) => w.codes.includes("SHARED_PACK_BARCODE")).length >= 2);
  });

  await t.test("3. Unlimited auto-chunk commit via API preserves cross-chunk checks & Wave 4 reversing-JE rollback", async () => {
    const chunk0Rows = [
      { sku: "UNL-1001", barcode: "6298800100001", nameAr: "صنف دفعة 1", purchasePrice: 50, bulkUnitPrice: 70, openingQtyBase: 10 },
    ];
    const chunk1Rows = [
      { sku: "UNL-1001-v2", barcode: "6298800100001", nameAr: "صنف فرعي دفعة 2", purchasePrice: 90, bulkUnitPrice: 120, openingQtyBase: 5 },
    ];

    const req0 = new NextRequest("http://localhost:3010/api/ops/inventory/import", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({
        mode: "COMMIT",
        fileName: "alnsyry_3080.xlsx",
        fileFormat: "XLSX",
        chunkSize: "UNLIMITED",
        barcodePolicy: "WARN_ON_VARIANT_BARCODE",
        chunkIndex: 0,
        totalChunks: 2,
        totalFileRows: 2,
        rowOffset: 0,
        rows: chunk0Rows,
      }),
    });
    const res0 = await importPOST(req0);
    assert.equal(res0.status, 200);
    const body0 = (await res0.json()) as {
      batchId: string;
      chunkMode: string;
      seenSkus: string[];
      seenBarcodeOwners: Record<string, string>;
    };
    assert.equal(body0.chunkMode, "UNLIMITED_AUTO");
    assert.ok(body0.batchId);

    const req1 = new NextRequest("http://localhost:3010/api/ops/inventory/import", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({
        mode: "COMMIT",
        fileName: "alnsyry_3080.xlsx",
        fileFormat: "XLSX",
        chunkSize: "UNLIMITED",
        barcodePolicy: "WARN_ON_VARIANT_BARCODE",
        batchId: body0.batchId,
        chunkIndex: 1,
        totalChunks: 2,
        totalFileRows: 2,
        rowOffset: 1,
        priorSeenSkus: body0.seenSkus,
        priorSeenBarcodeOwners: body0.seenBarcodeOwners,
        rows: chunk1Rows,
      }),
    });
    const res1 = await importPOST(req1);
    assert.equal(res1.status, 201);
    const body1 = (await res1.json()) as { completed: boolean; committedCount: number; warningCount: number };
    assert.equal(body1.completed, true);
    assert.equal(body1.committedCount, 2);
    assert.ok(body1.warningCount >= 1);

    // Roll back batch and verify Wave 4 reversing JE immutability (original IMP-OPEN-* NOT deleted!)
    const rb = await bulkDeleteUnifiedCatalogItems({
      importBatchId: body0.batchId,
      tenantSlug: "default",
      actor: { userId: adminUser.id, userRole: adminUser.role, userDisplay: "System Admin" },
    });
    assert.equal(rb.deletedCount, 2);

    const openJe = await prisma.journalEntry.findFirst({ where: { reference: "IMP-OPEN-UNL-1001" } });
    assert.ok(openJe, "Original IMP-OPEN JE must remain immutable");
    assert.equal(openJe.isReversed, true);
    const revJe = await prisma.journalEntry.findFirst({
      where: { sourceType: "REVERSAL", sourceId: openJe.id },
    });
    assert.ok(revJe, "Balanced REVERSAL JE must exist");
  });

  await t.test("4. Dry-Run honors barcodePolicy, exports full error+warning CSV & XLSX, and TTS strips prompt prefixes", async () => {
    const dryReq = new NextRequest("http://localhost:3010/api/ops/inventory/import", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: JSON.stringify({
        mode: "DRY_RUN",
        fileName: "alnsyry_dryrun.xlsx",
        fileFormat: "XLSX",
        chunkSize: "UNLIMITED",
        barcodePolicy: "WARN_ON_VARIANT_BARCODE",
        rows: [
          { sku: "1010001", barcode: "6291010001777", nameAr: "صنف رئيسي", purchasePrice: 100, bulkUnitPrice: 130 },
          { sku: "1010001-v2", barcode: "6291010001777", nameAr: "صنف فرعي 2", purchasePrice: 190, bulkUnitPrice: 240 },
          { sku: "9090099", barcode: "6291010001777", nameAr: "صنف مكرر غير مرتبط", purchasePrice: 80, bulkUnitPrice: 100 },
        ],
      }),
    });

    const dryRes = await importPOST(dryReq);
    assert.equal(dryRes.status, 200);
    const dryJson = (await dryRes.json()) as {
      batchId: string;
      barcodePolicy: string;
      validCount: number;
      invalidCount: number;
      warningCount: number;
    };
    assert.equal(dryJson.barcodePolicy, "WARN_ON_VARIANT_BARCODE");
    assert.equal(dryJson.validCount, 2);
    assert.equal(dryJson.invalidCount, 1);
    assert.ok(dryJson.warningCount >= 1);

    // Download CSV & XLSX via GET ?batchId=...&download=errors and verify BOTH error + warning rows exist
    const csvRes = await importGET(
      new NextRequest(
        `http://localhost:3010/api/ops/inventory/import?batchId=${encodeURIComponent(dryJson.batchId)}&download=errors&format=csv`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } }
      )
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /9090099/);
    assert.match(csvText, /1010001-V2/);
    assert.match(csvText, /SHARED_VARIANT_BARCODE/);
    assert.match(csvText, /DUPLICATE_BARCODE_IN_FILE/);

    const xlsxRes = await importGET(
      new NextRequest(
        `http://localhost:3010/api/ops/inventory/import?batchId=${encodeURIComponent(dryJson.batchId)}&download=errors&format=xlsx`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } }
      )
    );
    assert.equal(xlsxRes.status, 200);
    const wb = XLSX.read(Buffer.from(await xlsxRes.arrayBuffer()), { type: "buffer" });
    const rowsOut = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]]);
    assert.equal(rowsOut.length, 2, "XLSX export must include full error + warning row set");

    // Verify Voice/TTS sanitizer strips prompt/instruction prefixes while preserving spoken reply
    const noisy =
      "<think>internal plan</think>\nSYSTEM INSTRUCTION: be concise\nاقرأ النص التالي بصوت دافئ وهادئ: تم اعتماد الفاتورة رقم 105 بنجاح.";
    const spoken = sanitizeSpeechText(sanitizeCopilotVisibleReply(noisy), { lang: "ar" });
    assert.doesNotMatch(spoken, /اقرأ النص|SYSTEM INSTRUCTION|internal plan|be concise/i);
    assert.match(spoken, /105/);
  });
});
