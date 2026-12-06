import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";
import { defaultPrisma, prisma } from "../src/lib/prisma";
import {
  COMMERCIAL_HERO_BADGE_AR,
  COMMERCIAL_HERO_TITLE_AR,
  normalizeCommercialLandingCopy,
} from "../src/lib/commercialLandingCopy";
import { isSyntheticPublicTenant } from "../src/lib/testRecordHygiene";
import { GET as publicTenantGET } from "../src/app/api/public/tenant/route";
import { GET as publicVerifyGET } from "../src/app/api/public/verify/route";
import {
  ensureTenantRegistered,
  resetRegistryForTests,
  resetTenantClientsForTests,
  resolveTenantSchemaName,
  runWithTenant,
  unregisterTenant,
} from "../src/lib/tenant";
import {
  canonicalizeLicensePayload,
  type UasSignedLicense,
} from "../src/lib/licensing/licenseSchema";
import { saveInstalledLicense } from "../src/lib/licensing/verifier";
import { hashPassword } from "../src/lib/serverBootstrap";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import {
  ensureDefaultCategoriesSeeded,
  ensureDefaultUomsSeeded,
  ensureDefaultWarehousesSeeded,
} from "../src/lib/inventory/defaultSeedHelpers";
import { ensurePortalSchemaReady } from "../src/lib/clientPortal/ensurePortalSchema";
import {
  getEndpointSyncPriority,
  sortSyncQueueTopologically,
  type OfflineSyncQueueEntry,
} from "../src/lib/offlineAndroidStore";
import { inferEntityType } from "../src/lib/sync/clientSyncManager";
import {
  pullChangesSince,
  pushClientMutations,
  resolveSyncConflict,
} from "../src/lib/sync/syncEngine";
import {
  createPortableUasbakEnvelope,
  FULL_SCHEMA_TABLE_ORDER,
  GFS_RETENTION_POLICY,
  isExcludedDevBackupFile,
  pruneTenantBackups,
  resolvePostgresPgToolConnection,
  restoreFullSchemaJsonBackup,
  type UasbakPortableEnvelopeV2,
} from "../src/lib/backupService";
import {
  filterActiveTenantsForScheduledBackup,
  getBackupAlertsStateFilePath,
  inspectDiskUsage,
} from "../src/lib/backupMonitoringService";

const RUN_ID = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const PHONE_TAIL = String(Math.floor(100000 + Math.random() * 899999));
const TENANT_A = `p6_alpha_${RUN_ID}`;
const SLUG_A = TENANT_A.replace(/_/g, "-");
const TENANT_B = `p6_beta_${RUN_ID}`;
const SLUG_B = TENANT_B.replace(/_/g, "-");

let prevDataDir: string | undefined;
let prevBackupsDir: string | undefined;
let tmpRootDir = "";

describe("Phase 6 — Multi-Device Sync, GFS Backups, Portal/Build/Leak Isolation Gates", () => {
  let adminUserAId = "";
  let itemAId = "";
  let initialItemUpdatedAt = "";
  let clientAccountAId = "";
  let requestAId = "";
  let rmaDraftId = "";
  const registeredPhones = [`771${PHONE_TAIL}`];

  before(async () => {
    prevDataDir = process.env.UAS_DATA_DIR;
    prevBackupsDir = process.env.UAS_BACKUPS_DIR;
    tmpRootDir = fs.mkdtempSync(path.join(os.tmpdir(), "uas-p6-"));
    process.env.UAS_DATA_DIR = path.join(tmpRootDir, "data");
    process.env.UAS_BACKUPS_DIR = path.join(tmpRootDir, "backups");
    fs.mkdirSync(process.env.UAS_DATA_DIR, { recursive: true });
    fs.mkdirSync(process.env.UAS_BACKUPS_DIR, { recursive: true });
    resetRegistryForTests();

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

    const setupTenant = async (tenantId: string, slug: string, companyName: string) => {
      ensureTenantRegistered(tenantId, companyName, {
        slug,
        nameAr: companyName,
        nameEn: `Tenant ${slug}`,
        licenseId: `LIC-P6-${slug}`,
      });

      await runWithTenant(tenantId, async () => {
        await ensurePortalSchemaReady(slug);
        await ensure6GenerationCoaHierarchy();
        await ensureDefaultUomsSeeded();
        await ensureDefaultCategoriesSeeded();
        await ensureDefaultWarehousesSeeded();

        await prisma.enterpriseProfile.upsert({
          where: { id: "default" },
          create: {
            id: "default",
            legalNameAr: companyName,
            legalNameEn: `Tenant ${slug}`,
            tenantSlug: slug,
            isConfigured: true,
          },
          update: {
            legalNameAr: companyName,
            tenantSlug: slug,
            isConfigured: true,
          },
        });

        const licPayload = {
          license_id: `LIC-P6-${slug}`,
          customer_name: companyName,
          company_name: companyName,
          name_ar: companyName,
          name_en: `Tenant ${slug}`,
          tenant_slug: slug,
          tenant_url: `https://${slug}.trading-ye.online`,
          edition: "ENTERPRISE" as const,
          hwid: "*",
          allowed_modes: ["local" as const, "lan" as const, "cloud" as const],
          max_branches: 5,
          max_lan_seats: 10,
          max_users: 10,
          per_user_devices: { windows: 1, android: 1 },
          issued_at: new Date(Date.now() - 60_000).toISOString(),
          expires_at: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        };
        const sig = crypto
          .sign(
            null,
            Buffer.from(canonicalizeLicensePayload(licPayload), "utf8"),
            ephemKeys.privateKey
          )
          .toString("base64");
        saveInstalledLicense({ ...licPayload, signature: sig } as UasSignedLicense, tenantId);

        const admin = await prisma.user.create({
          data: {
            username: `p6_admin_${slug}`,
            name: `مدير ${slug}`,
            fullName: `Phase 6 Admin ${slug}`,
            email: `p6admin_${slug}@trading-ye.online`,
            passwordHash: hashPassword("Phase6Admin@2026"),
            role: "SUPER_ADMIN",
            department: "الإدارة",
            active: true,
            isActive: true,
          },
        });

        await prisma.tenantDevice.create({
          data: {
            deviceId: `dev-${slug}-1`,
            tenantSlug: slug,
            platform: "android",
            appVersion: "6.0.0",
            deviceLabel: "Handheld Device 1",
            userId: admin.id,
            status: "ACTIVE",
            syncMode: "AUTO",
          },
        });

        if (tenantId === TENANT_A) {
          adminUserAId = admin.id;
          const uom = await prisma.unitOfMeasure.findFirst({ where: { isBaseDefault: true } });
          const fallbackUom = uom || (await prisma.unitOfMeasure.findFirstOrThrow());
          const wh = await prisma.warehouse.findFirst({ where: { isDefault: true } });
          const category = await prisma.itemCategory.findFirst();

          const item = await prisma.inventoryItem.create({
            data: {
              tenantSlug: slug,
              sku: `P6-SKU-${RUN_ID}`,
              barcode: `629000${PHONE_TAIL}`,
              nameAr: "زيت ذرة تجاري 18 لتر",
              nameEn: "Corn Oil 18L",
              sectorType: "COMMERCIAL",
              status: "ACTIVE",
              baseUnitId: fallbackUom.id,
              defaultWarehouseId: wh?.id ?? null,
              categoryId: category?.id ?? null,
              purchasePrice: 9000,
              wholesalePrice: 12000,
              retailPrice: 13500,
              minSellPrice: 11000,
              minStockAlert: 10,
              allowBulk: true,
              allowPartial: true,
            },
          });
          itemAId = item.id;
          initialItemUpdatedAt = item.updatedAt.toISOString();

          const client = await prisma.clientPortalAccount.create({
            data: {
              tenantSlug: slug,
              fullName: "شركة الأفق التجارية",
              tradeName: "الأفق للجملة",
              phone: registeredPhones[0],
              normalizedPhone: registeredPhones[0],
              email: `p6client_${RUN_ID}@trading-ye.test`,
              normalizedEmail: `p6client_${RUN_ID}@trading-ye.test`,
              passwordHash: hashPassword("ClientP6@2026"),
              status: "ACTIVE",
            },
          });
          clientAccountAId = client.id;

          const reqRow = await prisma.clientGoodsRequest.create({
            data: {
              tenantSlug: slug,
              requestNumber: `ORD-P6-${RUN_ID}`,
              clientAccountId: client.id,
              status: "COMPLETED",
              lifecycleStatus: "delivered",
              sectorType: "COMMERCIAL",
              submissionType: "catalog_order",
              fulfillmentPreference: "delivery",
              totalEstimated: 24000,
              totalConfirmed: 24000,
              lines: {
                create: [
                  {
                    lineOrder: 1,
                    itemId: item.id,
                    itemTitle: item.nameAr,
                    requestedQty: 2,
                    confirmedQty: 2,
                    unitCode: fallbackUom.code,
                    unitLabel: fallbackUom.nameAr,
                    unitPrice: 12000,
                    lineTotal: 24000,
                    saleMode: "BULK",
                    multiplierToBase: 1,
                    baseQty: 2,
                  },
                ],
              },
            },
          });
          requestAId = reqRow.id;
        }
      });
    };

    await setupTenant(TENANT_A, SLUG_A, "مجموعة التجارة الرئيسية أ");
    await setupTenant(TENANT_B, SLUG_B, "مجموعة التجارة المعزولة ب");
  });

  after(async () => {
    mock.restoreAll();
    await resetTenantClientsForTests();
    for (const t of [TENANT_A, TENANT_B]) {
      const schemaName = resolveTenantSchemaName(t);
      try {
        await defaultPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
      } catch {
        // Ignore cleanup failure
      }
      unregisterTenant(t);
      await defaultPrisma.tenantRegistry.deleteMany({ where: { tenantId: t } }).catch(() => {});
    }
    await defaultPrisma.globalClientMembership
      .deleteMany({ where: { tenantSlug: { in: [SLUG_A, SLUG_B] } } })
      .catch(() => {});
    await defaultPrisma.globalClientIdentity
      .deleteMany({ where: { normalizedPhone: { in: registeredPhones } } })
      .catch(() => {});
    await defaultPrisma.$disconnect().catch(() => {});

    if (prevDataDir === undefined) delete process.env.UAS_DATA_DIR;
    else process.env.UAS_DATA_DIR = prevDataDir;
    if (prevBackupsDir === undefined) delete process.env.UAS_BACKUPS_DIR;
    else process.env.UAS_BACKUPS_DIR = prevBackupsDir;

    if (tmpRootDir && fs.existsSync(tmpRootDir)) {
      fs.rmSync(tmpRootDir, { recursive: true, force: true });
    }
  });

  it("1. orders Phase 2-5 commercial, portal, thread, RMA & period endpoints topologically", () => {
    const outOfOrder: OfflineSyncQueueEntry[] = [
      { id: "6", endpoint: "/api/portal/returns", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:05Z" },
      { id: "5", endpoint: "/api/portal/threads", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:04Z" },
      { id: "4", endpoint: "/api/ops/dispatch", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:03Z" },
      { id: "3", endpoint: "/api/portal/submissions", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:02Z" },
      { id: "2", endpoint: "/api/ops/inventory/control", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:01Z" },
      { id: "1", endpoint: "/api/accounting/periods", method: "POST", payload: {}, createdAt: "2026-12-01T10:00:00Z" },
    ];

    assert.equal(getEndpointSyncPriority("/api/accounting/periods"), 10);
    assert.equal(getEndpointSyncPriority("/api/ops/inventory/control"), 40);
    assert.equal(getEndpointSyncPriority("/api/ops/inventory/import"), 40);
    assert.equal(getEndpointSyncPriority("/api/portal/submissions"), 55);
    assert.equal(getEndpointSyncPriority("/api/portal/orders"), 55);
    assert.equal(getEndpointSyncPriority("/api/ops/triage"), 60);
    assert.equal(getEndpointSyncPriority("/api/ops/inbound"), 60);
    assert.equal(getEndpointSyncPriority("/api/ops/outbound"), 60);
    assert.equal(getEndpointSyncPriority("/api/ops/dispatch"), 60);
    assert.equal(getEndpointSyncPriority("/api/accounting/fixed-assets"), 60);
    assert.equal(getEndpointSyncPriority("/api/portal/threads"), 65);
    assert.equal(getEndpointSyncPriority("/api/portal/returns"), 70);

    const sorted = sortSyncQueueTopologically(outOfOrder);
    assert.deepEqual(
      sorted.map((s) => s.id),
      ["1", "2", "3", "4", "5", "6"]
    );

    assert.equal(inferEntityType("/api/accounting/periods"), "AccountingPeriod");
    assert.equal(inferEntityType("/api/ops/inventory/import"), "CatalogImportBatch");
    assert.equal(inferEntityType("/api/ops/inventory/control"), "InventoryItem");
    assert.equal(inferEntityType("/api/portal/submissions"), "ClientGoodsRequest");
    assert.equal(inferEntityType("/api/portal/threads"), "ClientPortalThreadMessage");
    assert.equal(inferEntityType("/api/portal/returns"), "ClientReturnRequest");
    assert.equal(inferEntityType("/api/ops/inbound"), "GoodsReceipt");
    assert.equal(inferEntityType("/api/ops/outbound"), "CommercialOutboundOrder");
    assert.equal(inferEntityType("/api/ops/dispatch"), "CommercialDispatchTrip");
    assert.equal(inferEntityType("/api/accounting/fixed-assets"), "FixedAsset");
  });

  it("2. pushes offline control-panel edits, thread messages & RMA drafts with idempotency, conflict resolution & tenant isolation", async () => {
    const actorA = { userId: adminUserAId, userDisplay: "Phase 6 Admin A", userRole: "SUPER_ADMIN" };
    const threadMsgId = `msg-sync-${RUN_ID}`;
    rmaDraftId = `rma-sync-${RUN_ID}`;

    // Push 3 commercial offline mutations into TENANT_A
    const pushRes = await runWithTenant(TENANT_A, () =>
      pushClientMutations({
        deviceId: `dev-${SLUG_A}-1`,
        clientCursor: 0,
        actor: actorA,
        mutations: [
          {
            idempotencyKey: `idem-item-${RUN_ID}`,
            entityType: "InventoryItem",
            entityId: itemAId,
            operation: "UPDATE",
            baseUpdatedAt: initialItemUpdatedAt,
            payload: {
              id: itemAId,
              wholesalePrice: 12500,
              retailPrice: 14000,
              minStockAlert: 15,
            },
          },
          {
            idempotencyKey: `idem-msg-${RUN_ID}`,
            entityType: "ClientPortalThreadMessage",
            entityId: threadMsgId,
            operation: "CREATE",
            payload: {
              id: threadMsgId,
              clientAccountId: clientAccountAId,
              requestId: requestAId,
              contextType: "ORDER",
              senderType: "STAFF",
              senderName: "مسؤول المبيعات",
              body: "تم جدولة شحنة الجملة للعميل وفق السعر المعتمد",
            },
          },
          {
            idempotencyKey: `idem-rma-${RUN_ID}`,
            entityType: "ClientReturnRequest",
            entityId: rmaDraftId,
            operation: "CREATE",
            payload: {
              id: rmaDraftId,
              returnNumber: `RMA-P6-${RUN_ID}`,
              clientAccountId: clientAccountAId,
              requestId: requestAId,
              settlementPreference: "billing_deduction",
              reasonCode: "DAMAGED_IN_TRANSIT",
              reasonNote: "تلف عبوة واحدة أثناء النقل",
              totalRequested: 12000,
            },
          },
        ],
      })
    );

    assert.equal(pushRes.ok, true);
    assert.equal(pushRes.appliedCount, 3);
    assert.equal(pushRes.duplicateCount, 0);
    assert.equal(pushRes.conflictCount, 0);

    // Replay same idempotency keys -> all 3 skipped deterministically
    const replayRes = await runWithTenant(TENANT_A, () =>
      pushClientMutations({
        deviceId: `dev-${SLUG_A}-1`,
        clientCursor: 0,
        actor: actorA,
        mutations: [
          {
            idempotencyKey: `idem-item-${RUN_ID}`,
            entityType: "InventoryItem",
            entityId: itemAId,
            operation: "UPDATE",
            payload: { id: itemAId, wholesalePrice: 99999 },
          },
          {
            idempotencyKey: `idem-msg-${RUN_ID}`,
            entityType: "ClientPortalThreadMessage",
            entityId: threadMsgId,
            operation: "CREATE",
            payload: { id: threadMsgId, body: "duplicate" },
          },
          {
            idempotencyKey: `idem-rma-${RUN_ID}`,
            entityType: "ClientReturnRequest",
            entityId: rmaDraftId,
            operation: "CREATE",
            payload: { id: rmaDraftId },
          },
        ],
      })
    );
    assert.equal(replayRes.duplicateCount, 3);
    assert.equal(replayRes.appliedCount, 0);

    // Verify DB mutations & pull deltas in TENANT_A vs isolation in TENANT_B
    await runWithTenant(TENANT_A, async () => {
      const updatedItem = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemAId } });
      assert.equal(Number(updatedItem.wholesalePrice), 12500);
      assert.equal(Number(updatedItem.retailPrice), 14000);
      assert.equal(Number(updatedItem.minStockAlert), 15);

      const msg = await prisma.clientPortalThreadMessage.findUniqueOrThrow({ where: { id: threadMsgId } });
      assert.equal(msg.tenantSlug, SLUG_A);

      const rma = await prisma.clientReturnRequest.findUniqueOrThrow({ where: { id: rmaDraftId } });
      assert.equal(rma.returnNumber, `RMA-P6-${RUN_ID}`);

      const pullA = await pullChangesSince({ sinceCursor: 0, limit: 50 });
      assert.equal(pullA.ok, true);
      assert.ok(pullA.changes.length >= 3);
    });

    const pullB = await runWithTenant(TENANT_B, () => pullChangesSince({ sinceCursor: 0, limit: 50 }));
    assert.equal(pullB.ok, true);
    assert.equal(pullB.changes.length, 0);

    // Conflict 1: stale baseUpdatedAt on InventoryItem -> CONFLICT_PENDING -> APPLY_CLIENT
    const itemConflictRes = await runWithTenant(TENANT_A, () =>
      pushClientMutations({
        deviceId: `dev-${SLUG_A}-1`,
        clientCursor: 0,
        actor: actorA,
        mutations: [
          {
            idempotencyKey: `idem-item-conflict-${RUN_ID}`,
            entityType: "InventoryItem",
            entityId: itemAId,
            operation: "UPDATE",
            baseUpdatedAt: initialItemUpdatedAt,
            payload: {
              id: itemAId,
              wholesalePrice: 12800,
              minStockAlert: 18,
            },
          },
        ],
      })
    );
    assert.equal(itemConflictRes.conflictCount, 1);
    const itemConflictId = itemConflictRes.results[0]?.conflictId;
    assert.ok(itemConflictId);

    await runWithTenant(TENANT_A, async () => {
      const resolved = await resolveSyncConflict({
        conflictId: itemConflictId,
        resolution: "APPLY_CLIENT",
        resolutionNotes: "Apply offline control panel price",
        actor: actorA,
      });
      assert.equal(resolved.status, "RESOLVED_APPLY_CLIENT");
      const itemAfter = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: itemAId } });
      assert.equal(Number(itemAfter.wholesalePrice), 12800);
      assert.equal(Number(itemAfter.minStockAlert), 18);
    });

    // Conflict 2: RMA already APPROVED on server -> CONFLICT_PENDING -> KEEP_SERVER
    await runWithTenant(TENANT_A, async () => {
      await prisma.clientReturnRequest.update({
        where: { id: rmaDraftId },
        data: { status: "APPROVED", settlementStatus: "SETTLED" },
      });
    });
    const rmaConflictRes = await runWithTenant(TENANT_A, () =>
      pushClientMutations({
        deviceId: `dev-${SLUG_A}-1`,
        clientCursor: 0,
        actor: actorA,
        mutations: [
          {
            idempotencyKey: `idem-rma-conflict-${RUN_ID}`,
            entityType: "ClientReturnRequest",
            entityId: rmaDraftId,
            operation: "UPDATE",
            payload: { id: rmaDraftId, totalRequested: 5000, reasonNote: "stale edit" },
          },
        ],
      })
    );
    assert.equal(rmaConflictRes.conflictCount, 1);
    const rmaConflictId = rmaConflictRes.results[0]?.conflictId;
    assert.ok(rmaConflictId);
    await runWithTenant(TENANT_A, async () => {
      const resolved = await resolveSyncConflict({
        conflictId: rmaConflictId,
        resolution: "KEEP_SERVER",
        actor: actorA,
      });
      assert.equal(resolved.status, "RESOLVED_KEEP_SERVER");
      const rmaAfter = await prisma.clientReturnRequest.findUniqueOrThrow({ where: { id: rmaDraftId } });
      assert.equal(rmaAfter.status, "APPROVED");
      assert.equal(Number(rmaAfter.totalRequested), 12000);
    });

    // Conflict 3: SOFT_CLOSED accounting period rejects offline mutation in that month
    await runWithTenant(TENANT_A, async () => {
      await prisma.accountingPeriod.upsert({
        where: { code: "2026-06" },
        create: {
          year: 2026,
          month: 6,
          code: "2026-06",
          nameAr: "يونيو 2026",
          nameEn: "June 2026",
          startDate: new Date("2026-06-01T00:00:00.000Z"),
          endDate: new Date("2026-06-30T23:59:59.999Z"),
          status: "SOFT_CLOSED",
        },
        update: { status: "SOFT_CLOSED" },
      });
    });
    const periodConflictRes = await runWithTenant(TENANT_A, () =>
      pushClientMutations({
        deviceId: `dev-${SLUG_A}-1`,
        clientCursor: 0,
        actor: actorA,
        mutations: [
          {
            idempotencyKey: `idem-period-conflict-${RUN_ID}`,
            entityType: "OperatingExpense",
            operation: "CREATE",
            txDate: "2026-06-15",
            payload: { totalAmount: 5000, date: "2026-06-15" },
          },
        ],
      })
    );
    assert.equal(periodConflictRes.conflictCount, 1);
  });

  it("3. covers Phase 2-5 tables in portable backups, rejects cross-tenant restore, applies GFS retention & avoids uas_qat collisions", async () => {
    // 3a. Verify FULL_SCHEMA_TABLE_ORDER covers Phase 2-5 commercial/accounting models and excludes global root tables
    const tableSet = new Set<string>(FULL_SCHEMA_TABLE_ORDER);
    for (const required of [
      "accountingPeriod",
      "taxCode",
      "taxRate",
      "itemOptionGroup",
      "itemOptionValue",
      "itemVariant",
      "variantStockBalance",
      "itemSpecialOffer",
      "catalogImportBatch",
      "clientPortalAccount",
      "clientPaymentReceipt",
      "clientGoodsRequest",
      "clientGoodsRequestLine",
      "commercialDispatchTrip",
      "commercialOutboundOrder",
      "clientReturnRequest",
      "clientPortalThreadMessage",
      "vendorBillItem",
      "salesInvoiceItem",
      "fixedAsset",
      "fixedAssetDepreciation",
    ]) {
      assert.equal(tableSet.has(required), true, `Missing table in FULL_SCHEMA_TABLE_ORDER: ${required}`);
    }
    for (const forbiddenGlobal of [
      "tenantRegistry",
      "globalClientIdentity",
      "globalClientMembership",
    ]) {
      assert.equal(tableSet.has(forbiddenGlobal), false, `Global table must stay excluded: ${forbiddenGlobal}`);
    }

    // 3b. Verify non-collision with uas_qat_prod & /var/backups/uas and backup-alerts-state location
    const defaultConn = resolvePostgresPgToolConnection("default");
    assert.ok(
      defaultConn.database === "trading_ye_prod" || defaultConn.database.startsWith("ephem_ty_test_"),
      `Unexpected default DB: ${defaultConn.database}`
    );
    assert.notEqual(defaultConn.database, "uas_qat_prod");
    assert.notEqual(defaultConn.user, "uas_admin");
    assert.equal(isExcludedDevBackupFile("standalone_dev_test.uasbak"), true);
    assert.equal(isExcludedDevBackupFile("uas-auto-phase1_core_test-2026-12-01.uasbak"), true);
    assert.equal(isExcludedDevBackupFile(`uas-auto-${SLUG_A}-2026-12-01.uasbak`), false);

    delete process.env.UAS_DATA_DIR;
    const alertStateInBackups = getBackupAlertsStateFilePath();
    assert.equal(
      alertStateInBackups.startsWith(path.resolve(process.env.UAS_BACKUPS_DIR!)),
      true,
      `Alerts state should co-locate in BACKUP_DIR when UAS_DATA_DIR is unset: ${alertStateInBackups}`
    );
    process.env.UAS_DATA_DIR = path.join(tmpRootDir, "data");

    const disk = inspectDiskUsage();
    assert.equal(
      disk.mounts.some((m) => m.path.includes("/var/backups/uas")),
      false
    );

    // Filter skips schema-isolated synthetic/missing schemas cleanly
    const filtered = filterActiveTenantsForScheduledBackup(
      [
        {
          tenantId: "default",
          slug: "default",
          companyName: "Default",
          isolationMode: "DEDICATED_DB",
          postgresDb: defaultConn.database,
          schemaOrDb: "public",
          allowedModes: ["cloud"],
          maxSeats: 10,
          status: "ACTIVE",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          tenantId: TENANT_A,
          slug: SLUG_A,
          companyName: "Missing Schema Tenant",
          licenseId: "LIC-1",
          isolationMode: "SCHEMA",
          schemaOrDb: "tenant_nonexistent_schema_check",
          allowedModes: ["cloud"],
          maxSeats: 10,
          status: "ACTIVE",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      new Set([defaultConn.database]),
      new Set(["public"])
    );
    assert.deepEqual(
      filtered.map((t) => t.tenantId),
      ["default"]
    );

    // 3c. Export portable V2 envelope from TENANT_A and verify Phase 2-5 tables present
    const envRes = await runWithTenant(TENANT_A, () =>
      createPortableUasbakEnvelope({
        tenantId: TENANT_A,
        companyName: "مجموعة التجارة الرئيسية أ",
        licenseId: `LIC-P6-${SLUG_A}`,
        forcePortableV2: true,
      })
    );
    const v2 = envRes.envelope as UasbakPortableEnvelopeV2;
    assert.equal(v2.format, "UAS-BACKUP-V2");
    assert.equal(v2.tenantSlug, SLUG_A);
    assert.ok((v2.schemaBackup.tables.inventoryItem?.length || 0) >= 1);
    assert.ok((v2.schemaBackup.tables.clientPortalThreadMessage?.length || 0) >= 1);
    assert.ok((v2.schemaBackup.tables.clientReturnRequest?.length || 0) >= 1);

    // Cross-tenant restore guard: restoring TENANT_A envelope into TENANT_B MUST throw mismatch
    await assert.rejects(
      () =>
        runWithTenant(TENANT_B, () =>
          restoreFullSchemaJsonBackup(
            v2.schemaBackup,
            { userId: "admin-b", userDisplay: "Admin B", userRole: "SUPER_ADMIN" },
            "cross_tenant_test",
            TENANT_B
          )
        ),
      /Tenant slug mismatch|اسم المنشأة/i
    );

    // 3d. Tenant-scoped GFS retention inside isolated temp backups dir
    const baseDir = process.env.UAS_BACKUPS_DIR!;
    const dirA = path.join(baseDir, SLUG_A);
    const dirB = path.join(baseDir, SLUG_B);
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, `uas-auto-${SLUG_B}-2026-12-01.uasbak`), "KEEP_B");

    const anchor = new Date("2026-12-02T12:00:00.000Z");
    for (let i = 0; i < 45; i++) {
      const d = new Date(anchor.getTime() - i * 86400_000 * 3);
      const ymd = d.toISOString().slice(0, 10);
      fs.writeFileSync(path.join(dirA, `uas-auto-${SLUG_A}-${ymd}.uasbak`), `SNAP-${i}`);
    }
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(
        path.join(dirA, `pre-restore-${SLUG_A}-2026120210000${i}.uasbak`),
        `PRE-${i}`
      );
    }

    const pruned = pruneTenantBackups({
      tenantSlug: SLUG_A,
      baseBackupsDir: baseDir,
      now: anchor,
    });
    assert.equal(pruned.buckets.daily.length, GFS_RETENTION_POLICY.daily);
    assert.equal(pruned.buckets.preRestore.length, GFS_RETENTION_POLICY.preRestore);
    assert.ok(pruned.deletedAutoCount > 0);
    assert.equal(pruned.deletedPreRestoreCount, 2);
    assert.equal(fs.existsSync(path.join(dirB, `uas-auto-${SLUG_B}-2026-12-01.uasbak`)), true);
  });

  it("4. filters synthetic public tenants, resolves trading-ye.online URLs, and normalizes commercial landing copy & KPIs", async () => {
    assert.equal(
      isSyntheticPublicTenant({ slug: "phase0-sec-1796168232860-8567", nameAr: "شركة اختبار المرحلة صفر" }),
      true
    );
    assert.equal(
      isSyntheticPublicTenant({ slug: "phase2-3-erp-1796184190238-3538", nameAr: "شركة تجارية" }),
      true
    );
    assert.equal(
      isSyntheticPublicTenant({ slug: "other-37485", nameAr: "منشأة أخرى بدون ترخيص" }),
      true
    );
    assert.equal(
      isSyntheticPublicTenant({ slug: "aljabri-37485", nameAr: "شركة الجابري للاختبار" }),
      true
    );
    assert.equal(
      isSyntheticPublicTenant({ slug: "al-noor-wholesale", nameAr: "مؤسسة النور لتجارة الجملة", nameEn: "Al Noor Wholesale" }),
      false
    );

    const normalized = normalizeCommercialLandingCopy({
      heroBadgeAr: "منصة محاسبة وتخطيط موارد المؤسسات الزراعية | UAS ERP 2026",
      heroBadgeEn: "Enterprise Agricultural Accounting & ERP | UAS 2026",
      heroTitleAr: "النظام المحاسبي الموحد لإدارة المشاريع الزراعية والقطفات والمخزون",
      heroTitleEn: "Unified Accounting System for Agricultural Projects, Harvests & Supply Chain",
      aboutMissionAr: "تمكين المؤسسات الزراعية والتجارية من إدارة مشاريعها وقطفاتها",
      aboutMissionEn: "Empowering agricultural enterprises with full financial transparency",
    });
    assert.equal(normalized?.heroBadgeAr, COMMERCIAL_HERO_BADGE_AR);
    assert.equal(normalized?.heroTitleAr, COMMERCIAL_HERO_TITLE_AR);
    assert.equal(/المؤسسات الزراعية|القطفات/.test(JSON.stringify(normalized)), false);

    // Custom non-agricultural tenant text stays untouched
    const custom = normalizeCommercialLandingCopy({
      heroBadgeAr: "مؤسسة النور للجملة",
      heroTitleAr: "تجارة المواد الغذائية",
    });
    assert.equal(custom?.heroBadgeAr, "مؤسسة النور للجملة");
    assert.equal(custom?.heroTitleAr, "تجارة المواد الغذائية");

    // /api/public/tenant hides synthetic tenants and returns trading-ye.online root URL
    const tenantRes = await publicTenantGET(
      new NextRequest("https://trading-ye.online/api/public/tenant", {
        headers: { host: "trading-ye.online" },
      })
    );
    assert.equal(tenantRes.status, 200);
    const tenantBody = (await tenantRes.json()) as {
      tenantUrl: string;
      activeTenants: Array<{ slug: string; tenantUrl: string }>;
      profile: { heroBadgeAr?: string; heroTitleAr?: string };
    };
    assert.equal(tenantBody.tenantUrl, "https://trading-ye.online");
    assert.equal(
      tenantBody.activeTenants.some(
        (t) => /^(phase|other-|aljabri-37485|p6-)/i.test(t.slug) || t.tenantUrl.includes(".qat.world")
      ),
      false
    );
    assert.equal(
      /المؤسسات الزراعية|المشاريع الزراعية والقطفات/.test(tenantBody.profile?.heroTitleAr || ""),
      false
    );

    // /api/public/verify includes commercial metrics (warehouses, catalogItems)
    const verifyRes = await publicVerifyGET(
      new NextRequest("https://trading-ye.online/api/public/verify", {
        headers: { host: "trading-ye.online" },
      })
    );
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as {
      metrics: { warehouses?: number; catalogItems?: number; isLedgerBalanced?: boolean };
    };
    assert.equal(typeof verifyBody.metrics.warehouses, "number");
    assert.equal(typeof verifyBody.metrics.catalogItems, "number");
  });
});
