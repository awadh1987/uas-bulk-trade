import type { Prisma } from "@prisma/client";
import type {
  ControlPanelAuditEntry,
  DeviceSessionRevocationRecord,
  RotatedKeyRecord,
  TenantGovernanceRecord,
  UserSessionRevocationRecord,
} from "./governanceStore";

export interface PlatformAuditQueryParams {
  slug?: string;
  entityType?: string;
  action?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface PlatformAuditQueryResult {
  items: Array<
    ControlPanelAuditEntry & {
      beforeJson?: string | null;
      afterJson?: string | null;
      reason?: string | null;
      ipAddress?: string | null;
    }
  >;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  source: "postgresql";
}

let backfillPromise: Promise<void> | null = null;
let backfilledOnce = false;

async function getCentralPrisma() {
  const { defaultPrisma } = await import("@/lib/prisma");
  return defaultPrisma;
}

/**
 * Idempotently backfills existing `governance.json` records into `trading_ye_prod`
 * PostgreSQL (`PlatformAuditLog` & `PlatformGovernanceState`) on first access.
 */
export async function ensureGovernanceBackfilledToDb(snapshot: {
  tenants: Record<string, TenantGovernanceRecord>;
  rotatedKeys: RotatedKeyRecord[];
  userSessionRevocations: Record<string, UserSessionRevocationRecord>;
  deviceSessionRevocations: Record<string, DeviceSessionRevocationRecord>;
  auditLogs: ControlPanelAuditEntry[];
}): Promise<void> {
  if (backfilledOnce) return;
  if (backfillPromise) return backfillPromise;

  backfillPromise = (async () => {
    try {
      const db = await getCentralPrisma();
      const [auditCount, govCount] = await Promise.all([
        db.platformAuditLog.count(),
        db.platformGovernanceState.count(),
      ]);

      if (auditCount === 0 && snapshot.auditLogs.length > 0) {
        await db.platformAuditLog.createMany({
          data: snapshot.auditLogs.map((a) => ({
            id: a.id,
            createdAt: new Date(a.timestamp),
            actorEmail: a.actorEmail,
            actorRole: a.actorRole,
            action: a.actionType,
            targetType: a.targetEntityType,
            targetId: a.targetEntityId,
            tenantSlug: a.targetTenantSlug,
            reason: a.reason ?? null,
            details: a.details,
            beforeJson: a.beforeJson ?? null,
            afterJson: a.afterJson ?? null,
            ipAddress: a.ipAddress ?? null,
            metadataJson: a.metadata ? JSON.stringify(a.metadata) : null,
          })),
          skipDuplicates: true,
        });
      }

      if (govCount === 0) {
        const govRows: Prisma.PlatformGovernanceStateCreateManyInput[] = [];
        for (const [k, v] of Object.entries(snapshot.tenants)) {
          govRows.push({
            recordType: "TENANT",
            recordKey: k,
            tenantSlug: v.slug,
            payloadJson: JSON.stringify(v),
            updatedBy: v.updatedBy || "system",
          });
        }
        for (const rk of snapshot.rotatedKeys) {
          govRows.push({
            recordType: "ROTATED_KEY",
            recordKey: `${rk.slug}::${rk.licenseId}`,
            tenantSlug: rk.slug,
            payloadJson: JSON.stringify(rk),
            updatedBy: rk.actorEmail || "system",
          });
        }
        for (const [k, v] of Object.entries(snapshot.userSessionRevocations)) {
          govRows.push({
            recordType: "USER_REVOCATION",
            recordKey: k,
            tenantSlug: v.tenantId,
            payloadJson: JSON.stringify(v),
            updatedBy: v.updatedBy || "system",
          });
        }
        for (const [k, v] of Object.entries(snapshot.deviceSessionRevocations)) {
          govRows.push({
            recordType: "DEVICE_REVOCATION",
            recordKey: k,
            tenantSlug: v.tenantId,
            payloadJson: JSON.stringify(v),
            updatedBy: v.updatedBy || "system",
          });
        }
        if (govRows.length > 0) {
          await db.platformGovernanceState.createMany({
            data: govRows,
            skipDuplicates: true,
          });
        }
      }

      backfilledOnce = true;
    } catch {
      // Non-fatal fallback if table not pushed yet (e.g., offline/test SQLite)
    } finally {
      backfillPromise = null;
    }
  })();

  return backfillPromise;
}

export function persistAuditLogToDbAsync(entry: ControlPanelAuditEntry): void {
  void (async () => {
    try {
      const db = await getCentralPrisma();
      await db.platformAuditLog.create({
        data: {
          id: entry.id,
          createdAt: new Date(entry.timestamp),
          actorEmail: entry.actorEmail,
          actorUserId: entry.actorUserId ?? null,
          actorRole: entry.actorRole,
          action: entry.actionType,
          targetType: entry.targetEntityType,
          targetId: entry.targetEntityId,
          tenantSlug: entry.targetTenantSlug,
          reason: entry.reason ?? null,
          details: entry.details,
          beforeJson: entry.beforeJson ?? null,
          afterJson: entry.afterJson ?? null,
          ipAddress: entry.ipAddress ?? null,
          metadataJson: entry.metadata ? JSON.stringify(entry.metadata) : null,
        },
      });
    } catch (err) {
      console.error("[PlatformAuditLog] Failed to persist audit entry:", {
        entryId: entry.id,
        action: entry.actionType,
        actorEmail: entry.actorEmail,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
}

export function persistGovernanceStateToDbAsync(params: {
  recordType: "TENANT" | "ROTATED_KEY" | "USER_REVOCATION" | "DEVICE_REVOCATION";
  recordKey: string;
  tenantSlug?: string | null;
  payload: unknown;
  updatedBy: string;
}): void {
  void (async () => {
    try {
      const db = await getCentralPrisma();
      await db.platformGovernanceState.upsert({
        where: {
          recordType_recordKey: {
            recordType: params.recordType,
            recordKey: params.recordKey,
          },
        },
        update: {
          tenantSlug: params.tenantSlug ?? null,
          payloadJson: JSON.stringify(params.payload),
          updatedBy: params.updatedBy,
        },
        create: {
          recordType: params.recordType,
          recordKey: params.recordKey,
          tenantSlug: params.tenantSlug ?? null,
          payloadJson: JSON.stringify(params.payload),
          updatedBy: params.updatedBy,
        },
      });
    } catch {
      // Non-fatal async mirror when running without central PG
    }
  })();
}

export function deleteGovernanceStateFromDbAsync(
  recordType: "TENANT" | "ROTATED_KEY" | "USER_REVOCATION" | "DEVICE_REVOCATION",
  recordKey: string
): void {
  void (async () => {
    try {
      const db = await getCentralPrisma();
      await db.platformGovernanceState.deleteMany({
        where: { recordType, recordKey },
      });
    } catch {
      // Non-fatal
    }
  })();
}

export async function queryPlatformAuditLogsDb(
  params: PlatformAuditQueryParams
): Promise<PlatformAuditQueryResult> {
  const db = await getCentralPrisma();
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(params.pageSize ?? 50)));
  const where: Prisma.PlatformAuditLogWhereInput = {};

  if (params.slug && params.slug.trim() && params.slug.trim().toLowerCase() !== "all") {
    where.tenantSlug = params.slug.trim().toLowerCase();
  }
  if (params.entityType && params.entityType !== "ALL") {
    where.targetType = params.entityType;
  }
  if (params.action && params.action.trim()) {
    where.action = { contains: params.action.trim(), mode: "insensitive" };
  }
  if (params.search && params.search.trim()) {
    const q = params.search.trim();
    where.OR = [
      { action: { contains: q, mode: "insensitive" } },
      { details: { contains: q, mode: "insensitive" } },
      { actorEmail: { contains: q, mode: "insensitive" } },
      { targetId: { contains: q, mode: "insensitive" } },
      { tenantSlug: { contains: q, mode: "insensitive" } },
      { reason: { contains: q, mode: "insensitive" } },
    ];
  }

  const [total, rows] = await Promise.all([
    db.platformAuditLog.count({ where }),
    db.platformAuditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const items = rows.map((r) => {
    let metadata: Record<string, unknown> | undefined;
    if (r.metadataJson) {
      try {
        metadata = JSON.parse(r.metadataJson) as Record<string, unknown>;
      } catch {
        metadata = undefined;
      }
    }
    return {
      id: r.id,
      timestamp: r.createdAt.toISOString(),
      actorEmail: r.actorEmail,
      actorUserId: r.actorUserId,
      actorRole: r.actorRole,
      actionType: r.action,
      targetTenantSlug: r.tenantSlug,
      targetEntityType: r.targetType as ControlPanelAuditEntry["targetEntityType"],
      targetEntityId: r.targetId,
      details: r.details,
      reason: r.reason,
      beforeJson: r.beforeJson,
      afterJson: r.afterJson,
      ipAddress: r.ipAddress,
      ...(metadata ? { metadata } : {}),
    };
  });

  return {
    items,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
    source: "postgresql",
  };
}
