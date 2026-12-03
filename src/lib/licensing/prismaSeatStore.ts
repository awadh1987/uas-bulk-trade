import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getActiveTenantId } from "@/lib/tenant/tenantContext";
import { isSqliteRuntime } from "@/lib/sqliteBootstrap";
import type { SeatPlatform } from "./licenseSchema";
import type {
  SeatBindingRecord,
  SeatDeviceRequestRecord,
  SeatDeviceRequestStatus,
  SeatStore,
} from "./seatService";

type Db = PrismaClient | Prisma.TransactionClient;

const ensuredSeatRequestTables = new Set<string>();

export async function ensureSeatDeviceRequestTable(db: Db = prisma): Promise<void> {
  const isSqlite = isSqliteRuntime();
  const tenantId = getActiveTenantId();
  const cacheKey = `${process.env.DATABASE_URL || (isSqlite ? "sqlite" : "pg")}:${tenantId}`;
  if (ensuredSeatRequestTables.has(cacheKey)) return;

  try {
    if (isSqlite) {
      await db.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "LicenseSeatDeviceRequest" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "licenseId" TEXT NOT NULL,
          "userEmail" TEXT NOT NULL,
          "deviceId" TEXT NOT NULL,
          "hwid" TEXT NOT NULL,
          "deviceName" TEXT NOT NULL DEFAULT '',
          "platform" TEXT NOT NULL,
          "userAgent" TEXT NOT NULL DEFAULT '',
          "ipAddress" TEXT NOT NULL DEFAULT '',
          "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
          "reviewedBy" TEXT,
          "reviewedAt" DATETIME,
          "reviewNote" TEXT
        )
      `);
    } else {
      await db.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "LicenseSeatDeviceRequest" (
          "id" TEXT NOT NULL,
          "licenseId" TEXT NOT NULL,
          "userEmail" TEXT NOT NULL,
          "deviceId" TEXT NOT NULL,
          "hwid" TEXT NOT NULL,
          "deviceName" TEXT NOT NULL DEFAULT '',
          "platform" TEXT NOT NULL,
          "userAgent" TEXT NOT NULL DEFAULT '',
          "ipAddress" TEXT NOT NULL DEFAULT '',
          "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
          "reviewedBy" TEXT,
          "reviewedAt" TIMESTAMP(3),
          "reviewNote" TEXT,
          CONSTRAINT "LicenseSeatDeviceRequest_pkey" PRIMARY KEY ("id")
        )
      `);
    }
    await db.$executeRawUnsafe(`
      CREATE UNIQUE INDEX IF NOT EXISTS "LicenseSeatDeviceRequest_licenseId_userEmail_platform_hwid_key"
      ON "LicenseSeatDeviceRequest"("licenseId", "userEmail", "platform", "hwid")
    `);
    await db.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS "LicenseSeatDeviceRequest_licenseId_status_idx"
      ON "LicenseSeatDeviceRequest"("licenseId", "status")
    `);
    ensuredSeatRequestTables.add(cacheKey);
  } catch {
    // Non-fatal if running against restricted test harness or read-only permissions
  }
}

function toRecord(row: {
  id: string;
  licenseId: string;
  userEmail: string;
  platform: string;
  hwid: string;
  deviceName: string;
  activatedAt: Date;
  lastSeenAt: Date;
  active: boolean;
}): SeatBindingRecord {
  return {
    id: row.id,
    licenseId: row.licenseId,
    userEmail: row.userEmail,
    platform: row.platform as SeatPlatform,
    hwid: row.hwid,
    deviceName: row.deviceName,
    activatedAt: row.activatedAt,
    lastSeenAt: row.lastSeenAt,
    active: row.active,
  };
}

function toDeviceRequestRecord(row: {
  id: string;
  licenseId: string;
  userEmail: string;
  deviceId: string;
  hwid: string;
  deviceName: string;
  platform: string;
  userAgent: string;
  ipAddress: string;
  requestedAt: Date;
  lastSeenAt: Date;
  status: string;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
}): SeatDeviceRequestRecord {
  return {
    id: row.id,
    licenseId: row.licenseId,
    userEmail: row.userEmail,
    deviceId: row.deviceId,
    hwid: row.hwid,
    deviceName: row.deviceName,
    platform: row.platform as SeatPlatform,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    requestedAt: row.requestedAt,
    lastSeenAt: row.lastSeenAt,
    status: row.status as SeatDeviceRequestStatus,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewNote: row.reviewNote,
  };
}

/** SeatStore backed by Prisma `LicenseDeviceBinding` + `LicenseSeatDeviceRequest` (local SQLite, LAN server, or trading-ye.online). */
export function createPrismaSeatStore(db: Db = prisma, root: PrismaClient = prisma): SeatStore {
  return {
    async list(licenseId) {
      const rows = await db.licenseDeviceBinding.findMany({ where: { licenseId } });
      return rows.map(toRecord);
    },

    async upsert(record) {
      const row = await db.licenseDeviceBinding.upsert({
        where: {
          licenseId_userEmail_platform: {
            licenseId: record.licenseId,
            userEmail: record.userEmail,
            platform: record.platform,
          },
        },
        create: {
          licenseId: record.licenseId,
          userEmail: record.userEmail,
          platform: record.platform,
          hwid: record.hwid,
          deviceName: record.deviceName,
          activatedAt: record.activatedAt,
          lastSeenAt: record.lastSeenAt,
          active: record.active,
        },
        update: {
          hwid: record.hwid,
          deviceName: record.deviceName,
          activatedAt: record.activatedAt,
          lastSeenAt: record.lastSeenAt,
          active: record.active,
        },
      });
      return toRecord(row);
    },

    async setActive(licenseId, userEmail, platform, active) {
      const res = await db.licenseDeviceBinding.updateMany({
        where: {
          licenseId,
          userEmail,
          active: !active,
          ...(platform === "all" ? {} : { platform }),
        },
        data: { active },
      });
      return res.count;
    },

    async listDeviceRequests(licenseId) {
      await ensureSeatDeviceRequestTable(db);
      try {
        const rows = await db.licenseSeatDeviceRequest.findMany({
          where: { licenseId },
          orderBy: { lastSeenAt: "desc" },
        });
        return rows.map(toDeviceRequestRecord);
      } catch {
        return [];
      }
    },

    async upsertDeviceRequest(record) {
      await ensureSeatDeviceRequestTable(db);
      const row = await db.licenseSeatDeviceRequest.upsert({
        where: {
          licenseId_userEmail_platform_hwid: {
            licenseId: record.licenseId,
            userEmail: record.userEmail,
            platform: record.platform,
            hwid: record.hwid,
          },
        },
        create: {
          licenseId: record.licenseId,
          userEmail: record.userEmail,
          deviceId: record.deviceId || record.hwid,
          hwid: record.hwid,
          deviceName: record.deviceName,
          platform: record.platform,
          userAgent: record.userAgent,
          ipAddress: record.ipAddress,
          requestedAt: record.requestedAt,
          lastSeenAt: record.lastSeenAt,
          status: record.status,
          reviewedBy: record.reviewedBy,
          reviewedAt: record.reviewedAt,
          reviewNote: record.reviewNote ?? null,
        },
        update: {
          deviceId: record.deviceId || record.hwid,
          deviceName: record.deviceName,
          userAgent: record.userAgent,
          ipAddress: record.ipAddress,
          requestedAt: record.requestedAt,
          lastSeenAt: record.lastSeenAt,
          status: record.status,
          reviewedBy: record.reviewedBy,
          reviewedAt: record.reviewedAt,
          reviewNote: record.reviewNote ?? null,
        },
      });
      return toDeviceRequestRecord(row);
    },

    // Interactive transaction: serializes concurrent binds so the quota cannot be raced.
    async transaction(fn) {
      await ensureSeatDeviceRequestTable(root);
      return root.$transaction(async (tx) => fn(createPrismaSeatStore(tx, root)), { timeout: 15000 });
    },
  };
}
