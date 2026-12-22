import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  ensureTenantRegistered,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/authSession";
import { hashPassword } from "../src/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { createFiscalYear } from "../src/lib/fiscalYearClosingEngine";
import { ensurePeriodsForYear, updateAccountingPeriodStatus } from "../src/lib/accounting/periodEngine";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  DELETE as importDELETE,
  GET as importGET,
  POST as importPOST,
} from "../src/app/api/ops/inventory/import/route";
import {
  GET as controlGET,
  POST as controlPOST,
} from "../src/app/api/ops/inventory/control/route";
import {
  extractZipMediaEntries,
  matchMediaPathToSku,
} from "../src/lib/zipMediaExtractor";

const TEST_TAG = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_A = `ty_imp_a_${TEST_TAG}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `ty_imp_b_${TEST_TAG}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let PREV_DATA_DIR: string | undefined;
let TMP_DATA_DIR = "";

function makeReq(
  tenantId: string,
  urlPath: string,
  method: string,
  opts: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
    formData?: FormData;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {
    "x-uas-tenant-id": tenantId,
    ...(opts.headers || {}),
  };
  if (opts.token) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.token}`;
  }
  if (opts.formData) {
    return new NextRequest(`http://localhost${urlPath}`, {
      method,
      headers,
      body: opts.formData,
    });
  }
  let bodyText: string | undefined;
  if (opts.body !== undefined) {
    bodyText = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://localhost${urlPath}`, {
    method,
    headers,
    body: bodyText,
  });
}

function buildTestZip(
  entries: Array<{ name: string; data: Uint8Array; compress?: boolean }>
): Uint8Array {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.from(entry.data);
    const method = entry.compress ? 8 : 0;
    const payload = entry.compress ? zlib.deflateRawSync(rawBuf) : rawBuf;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0, 6);
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(0, 14);
    localHdr.writeUInt32LE(payload.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, payload);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(0, 8);
    cdHdr.writeUInt16LE(method, 10);
    cdHdr.writeUInt16LE(0, 12);
    cdHdr.writeUInt16LE(0, 14);
    cdHdr.writeUInt32LE(0, 16);
    cdHdr.writeUInt32LE(payload.length, 20);
    cdHdr.writeUInt32LE(rawBuf.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);
    cdHdr.writeUInt16LE(0, 32);
    cdHdr.writeUInt16LE(0, 34);
    cdHdr.writeUInt16LE(0, 36);
    cdHdr.writeUInt32LE(0, 38);
    cdHdr.writeUInt32LE(offset, 42);

    cdParts.push(cdHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

describe("Catalog Chunked Import (>1000 rows), Dry-Run Diff, Media Validation, ZIP Matcher & Tenant-Safe Rollback", () => {
  let tokenA = "";
  let tokenB = "";

  before(async () => {
    PREV_DATA_DIR = process.env.UAS_DATA_DIR;
    TMP_DATA_DIR = fs.mkdtempSync("/tmp/uas-ty-chunkimp-");
    process.env.UAS_DATA_DIR = path.join(TMP_DATA_DIR, "data");

    const ephemKeys = crypto.generateKeyPairSync("ed25519");
    const origVerify = crypto.verify.bind(crypto);
    mock.method(
      crypto,
      "verify",
      (
        algorithm: string | null | undefined,
        data: NodeJS.ArrayBufferView,
        _key: Parameters<typeof crypto.verify>[2],
        signature: NodeJS.ArrayBufferView
      ) => origVerify(algorithm, data, ephemKeys.publicKey, signature)
    );

    const bootstrapTenant = async (tenantId: string, slug: string, companyName: string, userSuffix: string) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: `Test ${userSuffix}`,
      });
      let token = "";
      await runWithTenant(tenantId, async () => {
        await ensure6GenerationCoaHierarchy();
        await ensurePortalSchemaReady(slug);
        await prisma.enterpriseProfile.upsert({
          where: { id: "default" },
          create: { id: "default", legalNameAr: companyName, legalNameEn: `Test ${userSuffix}`, isConfigured: true },
          update: { legalNameAr: companyName, isConfigured: true },
        });
        const licPayload = {
          license_id: `LIC-${userSuffix}-${TEST_TAG}`,
          customer_name: companyName,
          company_name: companyName,
          name_ar: companyName,
          name_en: `Test ${userSuffix}`,
          tenant_slug: slug,
          tenant_url: `https://${slug}.trading-ye.online`,
          edition: "ENTERPRISE" as const,
          hwid: "*",
          allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
          max_branches: 5,
          max_lan_seats: 10,
          max_users: 7,
          per_user_devices: { windows: 1, android: 1 },
          issued_at: new Date(Date.now() - 60_000).toISOString(),
          expires_at: new Date(Date.now() + 86400_000 * 30).toISOString(),
        };
        const signature = crypto
          .sign(null, Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"), ephemKeys.privateKey)
          .toString("base64");
        const signedLic: UasSignedLicense = { ...licPayload, signature };
        saveInstalledLicense(signedLic, tenantId);

        const fyYear = new Date().getUTCFullYear();
        const fy = await createFiscalYear({
          code: `FY-${fyYear}`,
          nameAr: `السنة المالية ${fyYear}`,
          nameEn: `Fiscal Year ${fyYear}`,
          startDate: `${fyYear}-01-01`,
          endDate: `${fyYear}-12-31`,
        });
        await ensurePeriodsForYear(fyYear, fy.id);
        const periods = await prisma.accountingPeriod.findMany({ where: { fiscalYearId: fy.id } });
        for (const p of periods) {
          await updateAccountingPeriodStatus({ periodId: p.id, status: "OPEN", actorRole: "SUPER_ADMIN" });
        }

        const admin = await prisma.user.create({
          data: {
            username: `admin_${userSuffix}_${TEST_TAG}`,
            name: `مدير ${userSuffix}`,
            fullName: `Admin ${userSuffix}`,
            email: `admin_${userSuffix}_${TEST_TAG}@trading-ye.online`,
            passwordHash: hashPassword("Chunk@2026"),
            role: "SUPER_ADMIN",
            department: "المخزون",
            active: true,
            isActive: true,
          },
        });
        token = issueSessionToken({
          userId: admin.id,
          userRole: "SUPER_ADMIN",
          tenantId,
        });
      });
      return token;
    };

    tokenA = await bootstrapTenant(TENANT_A, SLUG_A, "شركة الاختبار أ", "A");
    tokenB = await bootstrapTenant(TENANT_B, SLUG_B, "شركة الاختبار ب", "B");
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const tid of [TENANT_A, TENANT_B]) {
      const schemaName = resolveTenantSchemaName(tid);
      await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      unregisterTenant(tid);
    }
    if (PREV_DATA_DIR === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = PREV_DATA_DIR;
    if (TMP_DATA_DIR) fs.rmSync(TMP_DATA_DIR, { recursive: true, force: true });
  });

  it("replaces 1,000-row hard block with Dry-Run warning, strict atomicity on error, and auto-chunked atomic commit (>1,000 rows)", async () => {
    // 1. Build 1,050 rows with 1 invalid row near the end (row #1,042 -> index 1040)
    const badRows = Array.from({ length: 1050 }, (_, idx) => ({
      sku: `BIG-BAD-${String(idx + 1).padStart(4, "0")}`,
      nameAr: `صنف كبير ${idx + 1}`,
      baseUnit: "حبة",
      bulkUnitPrice: idx === 1040 ? 0 : 1200 + idx,
      partialUnitPrice: 1500 + idx,
      purchasePrice: 900,
    }));

    // Dry-Run must NOT block at 1,000 rows; must emit largeFileWarning and pinpoint row 1042
    const dryBadRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "DRY_RUN",
          fileName: "over-1000-bad.csv",
          chunkSize: 300,
          rows: badRows,
        },
      })
    );
    assert.equal(dryBadRes.status, 200);
    const dryBadJson = await dryBadRes.json();
    assert.equal(dryBadJson.totalRows, 1050);
    assert.equal(dryBadJson.validCount, 1049);
    assert.equal(dryBadJson.invalidCount, 1);
    assert.equal(dryBadJson.largeFileWarning, true);
    assert.equal(dryBadJson.estimatedChunks, 4);
    assert.equal(dryBadJson.errors[0].rowNumber, 1042);

    // Downloadable validation error CSV must contain row 1042 SKU
    const errCsvRes = await importGET(
      makeReq(
        TENANT_A,
        `/api/ops/inventory/import?batchId=${encodeURIComponent(dryBadJson.batchId)}&download=errors&format=csv`,
        "GET",
        { token: tokenA }
      )
    );
    assert.equal(errCsvRes.status, 200);
    const errCsvText = await errCsvRes.text();
    assert.ok(errCsvText.includes("BIG-BAD-1041"));

    // Strict atomic commit on 1,050 rows with 1 error must fail 422 and persist ZERO rows
    const failBigRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          commitValidOnly: false,
          chunkSize: 300,
          fileName: "over-1000-bad.csv",
          rows: badRows,
        },
      })
    );
    assert.equal(failBigRes.status, 422);
    await runWithTenant(TENANT_A, async () => {
      const cnt = await prisma.inventoryItem.count({ where: { sku: { startsWith: "BIG-BAD-" } } });
      assert.equal(cnt, 0, "Strict atomic commit must not persist any chunk when validation fails");
    });

    // 2. Valid 1,050 rows -> auto-chunked atomic commit across 4 chunks (300 each) under ONE IMP-... batch
    const validBigRows = Array.from({ length: 1050 }, (_, idx) => ({
      sku: `BIG-OK-${String(idx + 1).padStart(4, "0")}`,
      nameAr: `منتج تجاري كبير ${idx + 1}`,
      baseUnit: "حبة",
      bulkUnitPrice: 2000 + idx,
      partialUnitPrice: 2400 + idx,
      purchasePrice: 1500,
    }));

    const commitBigRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        headers: { "X-Idempotency-Key": `big-1050-${TEST_TAG}` },
        body: {
          mode: "COMMIT",
          chunkSize: 300,
          fileName: "catalog-1050.csv",
          rows: validBigRows,
        },
      })
    );
    const commitBigJson = await commitBigRes.json();
    assert.equal(commitBigRes.status, 201, `Auto-chunked 1050 commit failed: ${JSON.stringify(commitBigJson)}`);
    assert.equal(commitBigJson.chunked, true);
    assert.equal(commitBigJson.totalChunks, 4);
    assert.equal(commitBigJson.committedCount, 1050);
    assert.equal(commitBigJson.createdCount, 1050);
    assert.ok(String(commitBigJson.batchNumber).startsWith("IMP-"));
    assert.equal(commitBigJson.chunkProgress.completedChunksCount, 4);

    await runWithTenant(TENANT_A, async () => {
      const persisted = await prisma.inventoryItem.count({ where: { sku: { startsWith: "BIG-OK-" } } });
      assert.equal(persisted, 1050);
    });
  });

  it("supports resumable client-driven chunked commit with batchId tracking and idempotent chunk replay", async () => {
    const allRows = Array.from({ length: 65 }, (_, idx) => ({
      sku: `CHUNK-R-${String(idx + 1).padStart(3, "0")}`,
      nameAr: `صنف مجزأ ${idx + 1}`,
      baseUnit: "حبة",
      bulkUnitPrice: 500 + idx * 10,
      partialUnitPrice: 600 + idx * 10,
      purchasePrice: 350,
    }));

    // Chunk 0 (rows 0..24)
    const c0Res = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "resumable-65.csv",
          fileFormat: "CSV",
          chunkSize: 25,
          chunkIndex: 0,
          totalChunks: 3,
          totalFileRows: 65,
          rowOffset: 0,
          rows: allRows.slice(0, 25),
        },
      })
    );
    assert.equal(c0Res.status, 200);
    const c0Json = await c0Res.json();
    assert.equal(c0Json.completed, false);
    assert.equal(c0Json.status, "PARTIAL_COMMITTED");
    assert.equal(c0Json.committedCount, 25);
    assert.equal(c0Json.chunkProgress.nextChunkIndex, 1);
    const batchId = c0Json.batchId as string;
    const batchNumber = c0Json.batchNumber as string;

    // Replay chunk 0 with same batchId -> idempotent no-op
    const c0ReplayRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "resumable-65.csv",
          fileFormat: "CSV",
          batchId,
          chunkSize: 25,
          chunkIndex: 0,
          totalChunks: 3,
          totalFileRows: 65,
          rowOffset: 0,
          rows: allRows.slice(0, 25),
        },
      })
    );
    assert.equal(c0ReplayRes.status, 200);
    const c0ReplayJson = await c0ReplayRes.json();
    assert.equal(c0ReplayJson.chunkAlreadyCommitted, true);
    assert.equal(c0ReplayJson.committedCount, 25);

    // Resume chunk 1 (rows 25..49)
    const c1Res = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "resumable-65.csv",
          fileFormat: "CSV",
          batchId,
          chunkSize: 25,
          chunkIndex: 1,
          totalChunks: 3,
          totalFileRows: 65,
          rowOffset: 25,
          rows: allRows.slice(25, 50),
        },
      })
    );
    assert.equal(c1Res.status, 200);
    const c1Json = await c1Res.json();
    assert.equal(c1Json.batchId, batchId);
    assert.equal(c1Json.committedCount, 50);
    assert.equal(c1Json.chunkProgress.nextChunkIndex, 2);

    // Final chunk 2 (rows 50..64)
    const c2Res = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "resumable-65.csv",
          fileFormat: "CSV",
          batchId,
          chunkSize: 25,
          chunkIndex: 2,
          totalChunks: 3,
          totalFileRows: 65,
          rowOffset: 50,
          rows: allRows.slice(50, 65),
        },
      })
    );
    assert.equal(c2Res.status, 201);
    const c2Json = await c2Res.json();
    assert.equal(c2Json.completed, true);
    assert.equal(c2Json.batchId, batchId);
    assert.equal(c2Json.batchNumber, batchNumber);
    assert.equal(c2Json.status, "COMMITTED");
    assert.equal(c2Json.committedCount, 65);

    // GET batch detail endpoint returns full diff & chunkProgress metadata
    const detailRes = await importGET(
      makeReq(TENANT_A, `/api/ops/inventory/import?batchId=${encodeURIComponent(batchId)}`, "GET", {
        token: tokenA,
      })
    );
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.batch.batchNumber, batchNumber);
    assert.equal(detailJson.batch.chunkProgress.completedChunksCount, 3);
    assert.equal(detailJson.batch.diffSummary.createCount, 65);
  });

  it("performs Dry-Run diffing (create vs update vs conflict) and enforces gallery_urls / short_video_url syntax & limits", async () => {
    // Seed 1 existing item first
    const seedRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "seed-diff.csv",
          rows: [
            {
              sku: "DIFF-EXIST-01",
              barcode: "6295550001001",
              nameAr: "قهوة يمنية محمصة 1 كجم",
              baseUnit: "كجم",
              bulkUnitPrice: 12000,
              partialUnitPrice: 14000,
              purchasePrice: 9500,
            },
          ],
        },
      })
    );
    assert.equal(seedRes.status, 201);

    // Mixed Dry-Run: 1 CREATE (with valid gallery + video), 1 UPDATE (price + name changed), 1 duplicate SKU in file,
    // 1 gallery > 8 images, 1 invalid gallery URL, 1 unsupported video extension, 1 multi-video URL
    const nineUrls = Array.from({ length: 9 }, (_, i) => `https://cdn.trading-ye.online/img/${i + 1}.jpg`).join("|");
    const dryRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "DRY_RUN",
          duplicatePolicy: "UPDATE",
          fileName: "diff-and-media-check.csv",
          rows: [
            {
              sku: "DIFF-NEW-01",
              nameAr: "عسل سدر دوعني فاخر",
              baseUnit: "عبوة",
              bulkUnitPrice: 45000,
              partialUnitPrice: 50000,
              gallery_urls: "https://cdn.trading-ye.online/a.jpg|https://cdn.trading-ye.online/b.webp",
              short_video_url: "https://cdn.trading-ye.online/clip.mp4",
            },
            {
              sku: "DIFF-EXIST-01",
              nameAr: "قهوة يمنية محمصة درجة أولى 1 كجم",
              baseUnit: "كجم",
              bulkUnitPrice: 13000,
              partialUnitPrice: 15000,
              purchasePrice: 9500,
            },
            {
              sku: "DIFF-NEW-01",
              nameAr: "تكرار داخل الملف",
              baseUnit: "عبوة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
            },
            {
              sku: "MEDIA-TOO-MANY",
              nameAr: "معرض صور زائد",
              baseUnit: "حبة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
              gallery_urls: nineUrls,
            },
            {
              sku: "MEDIA-BAD-JS",
              nameAr: "رابط غير آمن",
              baseUnit: "حبة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
              gallery_urls: "javascript:alert(1)",
            },
            {
              sku: "MEDIA-BAD-VID-EXT",
              nameAr: "فيديو بصيغة غير مدعومة",
              baseUnit: "حبة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
              short_video_url: "https://cdn.trading-ye.online/movie.mov",
            },
            {
              sku: "MEDIA-TWO-VIDS",
              nameAr: "أكثر من فيديو",
              baseUnit: "حبة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
              short_video_url: "https://cdn.trading-ye.online/v1.mp4,https://cdn.trading-ye.online/v2.mp4",
            },
          ],
        },
      })
    );
    assert.equal(dryRes.status, 200);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.validCount, 2);
    assert.equal(dryJson.invalidCount, 5);
    assert.equal(dryJson.diffSummary.createCount, 1);
    assert.equal(dryJson.diffSummary.updateCount, 1);
    assert.equal(dryJson.diffSummary.conflictCount, 1);
    assert.equal(dryJson.diffSummary.duplicateSkuInFileCount, 1);
    assert.equal(dryJson.diffSummary.mediaValidationErrorCount, 4);

    const createPreview = dryJson.previewValidRows.find((r: { sku: string }) => r.sku === "DIFF-NEW-01");
    const updatePreview = dryJson.previewValidRows.find((r: { sku: string }) => r.sku === "DIFF-EXIST-01");
    assert.equal(createPreview.diffAction, "CREATE");
    assert.equal(updatePreview.diffAction, "UPDATE");
    assert.ok(
      updatePreview.changedFields.some((f: { field: string }) => f.field === "wholesalePrice"),
      "Update preview must list wholesalePrice in changedFields"
    );

    const errCodesBySku = new Map<string, string[]>(
      dryJson.errors.map((e: { sku: string; codes: string[] }) => [e.sku, e.codes])
    );
    assert.ok(errCodesBySku.get("DIFF-NEW-01")?.includes("DUPLICATE_SKU_IN_FILE"));
    assert.ok(errCodesBySku.get("MEDIA-TOO-MANY")?.includes("GALLERY_URL_LIMIT_EXCEEDED"));
    assert.ok(errCodesBySku.get("MEDIA-BAD-JS")?.includes("INVALID_GALLERY_URL"));
    assert.ok(errCodesBySku.get("MEDIA-BAD-VID-EXT")?.includes("UNSUPPORTED_SHORT_VIDEO_FORMAT"));
    assert.ok(errCodesBySku.get("MEDIA-TWO-VIDS")?.includes("SHORT_VIDEO_LIMIT_EXCEEDED"));

    // Verify duplicatePolicy=REJECT classifies existing DB SKU as conflict
    const rejectDryRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "DRY_RUN",
          duplicatePolicy: "REJECT",
          fileName: "reject-existing.csv",
          rows: [
            {
              sku: "DIFF-EXIST-01",
              nameAr: "موجود مسبقاً",
              baseUnit: "كجم",
              bulkUnitPrice: 13000,
              partialUnitPrice: 15000,
            },
          ],
        },
      })
    );
    const rejectDryJson = await rejectDryRes.json();
    assert.equal(rejectDryJson.validCount, 0);
    assert.equal(rejectDryJson.diffSummary.duplicateSkuDbCount, 1);
    assert.equal(rejectDryJson.diffSummary.conflictCount, 1);
  });

  it("extracts STORE and DEFLATE .zip archives safely, matches SKUs by filename and folder, and blocks zip-slip & zip-bomb", async () => {
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const fakeMp4 = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);

    const zipBytes = buildTestZip([
      { name: "FOOD-RICE-001_1.jpg", data: fakeJpg, compress: true },
      { name: "FOOD-RICE-001_2.png", data: fakePng, compress: false },
      { name: "catalog/BEV-WATER-500/front.webp", data: fakeJpg, compress: true },
      { name: "catalog/BEV-WATER-500/promo.mp4", data: fakeMp4, compress: true },
      { name: "__MACOSX/._FOOD-RICE-001_1.jpg", data: fakeJpg, compress: false },
      { name: "../escape-evil.jpg", data: fakeJpg, compress: false },
      { name: "readme.txt", data: new TextEncoder().encode("ignore me"), compress: false },
    ]);

    const extracted = await extractZipMediaEntries(zipBytes);
    assert.equal(extracted.entries.length, 4);
    assert.ok(extracted.skipped.some((s) => s.reason === "ZIP_SLIP_PATH_TRAVERSAL"));
    assert.ok(extracted.skipped.some((s) => s.reason === "UNSUPPORTED_MEDIA_EXTENSION"));

    const skuLookup = new Map([
      ["FOOD-RICE-001", { id: "i1", sku: "FOOD-RICE-001", nameAr: "أرز" }],
      ["BEV-WATER-500", { id: "i2", sku: "BEV-WATER-500", nameAr: "مياه" }],
    ]);

    const m1 = matchMediaPathToSku(extracted.entries[0].fileName, skuLookup, extracted.entries[0].parentFolder);
    assert.equal(m1.matchedItem?.sku, "FOOD-RICE-001");
    assert.equal(m1.matchedVia, "filename");
    assert.equal(m1.isPrimaryHint, true);

    const m3 = matchMediaPathToSku(extracted.entries[2].fileName, skuLookup, extracted.entries[2].parentFolder);
    assert.equal(m3.matchedItem?.sku, "BEV-WATER-500");
    assert.equal(m3.matchedVia, "folder");

    const m4 = matchMediaPathToSku(extracted.entries[3].fileName, skuLookup, extracted.entries[3].parentFolder);
    assert.equal(m4.matchedItem?.sku, "BEV-WATER-500");
    assert.equal(extracted.entries[3].kind, "video");

    // Zip-bomb limit guard
    const bigPayload = new Uint8Array(4096).fill(65);
    const bombZip = buildTestZip([{ name: "SKU-1.jpg", data: bigPayload, compress: true }]);
    await assert.rejects(
      () => extractZipMediaEntries(bombZip, { maxTotalUncompressedBytes: 1024 }),
      /ZIP_BOMB_TOTAL_LIMIT_EXCEEDED/
    );
  });

  it("enforces tenant-scoped batch rollback/delete inside prisma.$transaction and safely restores updated pre-existing items", async () => {
    // 1. Seed a pre-existing item in Tenant A before the mixed batch
    const preRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        body: {
          mode: "COMMIT",
          fileName: "pre-existing.csv",
          rows: [
            {
              sku: "RB-PRE-01",
              nameAr: "الاسم الأصلي قبل التحديث",
              baseUnit: "حبة",
              bulkUnitPrice: 1000,
              partialUnitPrice: 1200,
              purchasePrice: 800,
            },
          ],
        },
      })
    );
    assert.equal(preRes.status, 201);

    // 2. Commit a mixed batch that CREATES 2 new SKUs and UPDATES RB-PRE-01
    const mixedRes = await importPOST(
      makeReq(TENANT_A, "/api/ops/inventory/import", "POST", {
        token: tokenA,
        headers: { "X-Idempotency-Key": `rb-mixed-${TEST_TAG}` },
        body: {
          mode: "COMMIT",
          duplicatePolicy: "UPDATE",
          fileName: "mixed-create-update.csv",
          rows: [
            {
              sku: "RB-PRE-01",
              nameAr: "الاسم المعدل عبر الاستيراد",
              baseUnit: "حبة",
              bulkUnitPrice: 2500,
              partialUnitPrice: 2800,
              purchasePrice: 1900,
            },
            {
              sku: "RB-NEW-01",
              nameAr: "صنف جديد 1",
              baseUnit: "حبة",
              bulkUnitPrice: 500,
              partialUnitPrice: 600,
              purchasePrice: 400,
            },
            {
              sku: "RB-NEW-02",
              nameAr: "صنف جديد 2",
              baseUnit: "حبة",
              bulkUnitPrice: 700,
              partialUnitPrice: 800,
              purchasePrice: 550,
            },
          ],
        },
      })
    );
    assert.equal(mixedRes.status, 201);
    const mixedJson = await mixedRes.json();
    assert.equal(mixedJson.createdCount, 2);
    assert.equal(mixedJson.updatedCount, 1);
    const mixedBatchId = mixedJson.batchId as string;

    // 3. Cross-tenant safeguard: Tenant B cannot rollback Tenant A's batch
    const crossDelRes = await importDELETE(
      makeReq(TENANT_B, `/api/ops/inventory/import?batchId=${encodeURIComponent(mixedBatchId)}`, "DELETE", {
        token: tokenB,
      })
    );
    assert.ok(crossDelRes.status === 403 || crossDelRes.status === 404);

    // Same-schema tenantSlug mismatch safeguard: insert a foreign-tenant batch record in Tenant A's DB and attempt rollback -> 403
    let foreignBatchId = "";
    await runWithTenant(TENANT_A, async () => {
      const foreign = await prisma.catalogImportBatch.create({
        data: {
          tenantSlug: "foreign-tenant-slug",
          batchNumber: `IMP-FOREIGN-${TEST_TAG}`,
          fileName: "foreign.csv",
          mode: "COMMIT",
          status: "COMMITTED",
          totalRows: 1,
          validRows: 1,
          committedItems: 1,
        },
      });
      foreignBatchId = foreign.id;
    });

    const foreignDelRes = await importDELETE(
      makeReq(TENANT_A, `/api/ops/inventory/import?batchId=${encodeURIComponent(foreignBatchId)}`, "DELETE", {
        token: tokenA,
      })
    );
    assert.equal(foreignDelRes.status, 403);

    const foreignCtrlRes = await controlPOST(
      makeReq(TENANT_A, "/api/ops/inventory/control", "POST", {
        token: tokenA,
        body: { action: "CLEANUP_IMPORT_BATCH", batchId: foreignBatchId },
      })
    );
    assert.equal(foreignCtrlRes.status, 403);

    // 4. Tenant A rolls back its own mixed batch via DELETE /api/ops/inventory/import
    const rbRes = await importDELETE(
      makeReq(TENANT_A, `/api/ops/inventory/import?batchId=${encodeURIComponent(mixedBatchId)}`, "DELETE", {
        token: tokenA,
      })
    );
    const rbJson = await rbRes.json();
    assert.equal(rbRes.status, 200, `Rollback failed: ${JSON.stringify(rbJson)}`);
    assert.equal(rbJson.permanentlyDeletedCount, 2, "2 newly created items must be permanently deleted");
    assert.equal(rbJson.restoredCount, 1, "1 pre-existing updated item must be safely restored");

    await runWithTenant(TENANT_A, async () => {
      assert.equal(await prisma.inventoryItem.findUnique({ where: { sku: "RB-NEW-01" } }), null);
      assert.equal(await prisma.inventoryItem.findUnique({ where: { sku: "RB-NEW-02" } }), null);
      const restored = await prisma.inventoryItem.findUniqueOrThrow({ where: { sku: "RB-PRE-01" } });
      assert.equal(restored.nameAr, "الاسم الأصلي قبل التحديث");
      assert.equal(Number(restored.wholesalePrice), 1000);
      assert.equal(Number(restored.retailPrice), 1200);
      assert.equal(Number(restored.purchasePrice), 800);
    });

    // 5. Double-rollback safeguard -> 409 BATCH_ALREADY_CLEANED_UP
    const doubleRbRes = await importDELETE(
      makeReq(TENANT_A, `/api/ops/inventory/import?batchId=${encodeURIComponent(mixedBatchId)}`, "DELETE", {
        token: tokenA,
      })
    );
    assert.equal(doubleRbRes.status, 409);

    // 6. Control GET returns recentImportBatchHistory with cleanup audit metadata while excluding cleaned-up batch from active importBatches
    const ctrlRes = await controlGET(
      makeReq(TENANT_A, "/api/ops/inventory/control", "GET", { token: tokenA })
    );
    assert.equal(ctrlRes.status, 200);
    const ctrlJson = await ctrlRes.json();
    assert.equal(
      (ctrlJson.importBatches as Array<{ id: string }>).some((b) => b.id === mixedBatchId),
      false
    );
    const historyEntry = (ctrlJson.recentImportBatchHistory as Array<{ id: string; audit?: { cleanupRestoredCount?: number; cleanupDeletedCount?: number } }>).find(
      (b) => b.id === mixedBatchId
    );
    assert.ok(historyEntry, "Cleaned-up batch should remain visible in recentImportBatchHistory for audit");
    assert.equal(historyEntry?.audit?.cleanupDeletedCount, 2);
    assert.equal(historyEntry?.audit?.cleanupRestoredCount, 1);
  });
});
