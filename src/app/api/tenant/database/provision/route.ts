import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  getActiveTenantSlug,
  getTenantContext,
  getTenantPrisma,
  provisionTenantCustomDatabase,
  redactDatabaseUrlCredentials,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    return withIdempotency(
      req,
      async () => {
        const tenantSlug = getActiveTenantSlug();
        const tenantId = getTenantContext()?.tenantId || "default";
        if (!tenantSlug || tenantSlug === "default" || tenantId === "default") {
          return NextResponse.json(
            {
              error: "Default platform workspace cannot provision external DB",
              code: "DEFAULT_TENANT_CANNOT_CONFIGURE_CUSTOM_DB",
            },
            { status: 400 }
          );
        }

        // Write audit entries on the active DB before provisioning flips client routing
        await prisma.$transaction(async (tx) => {
          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "بدء تهيئة قاعدة البيانات المخصصة للمنشأة",
            entityReference: `TenantDatabaseConfig:${tenantSlug}`,
            details: `بدء تهيئة الجداول وقيود السلامة وشجرة الحسابات والسنة المالية FY-2026 لنطاق ${tenantSlug}`,
          });
        });

        const res = await provisionTenantCustomDatabase({ tenantSlug });
        if (!res.ok) {
          return NextResponse.json(
            {
              success: false,
              code: res.code,
              error: res.error,
            },
            { status: res.status }
          );
        }

        const activePrisma = await getTenantPrisma(tenantId);
        await activePrisma.$transaction(async (tx) => {
          await recordAuditDiffTx(tx, {
            userId: auth.actor.userId,
            action: "UPDATE",
            entity: "TenantDatabaseConfig",
            entityId: tenantSlug,
            before: { connectionStatus: "CONFIGURED" },
            after: {
              dbMode: "DEDICATED_HOST_PG",
              connectionStatus: "PROVISIONED",
              accountsSeeded: res.accountsSeeded,
              periodsSeeded: res.periodsSeeded,
            },
            note: `Provisioned BYO-DB PostgreSQL schema & FY-2026 baseline for ${tenantSlug}`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "اكتمال تهيئة قاعدة البيانات المخصصة (PROVISIONED)",
            entityReference: `TenantDatabaseConfig:${tenantSlug}`,
            details: `حسابات: ${res.accountsSeeded} • فترات: ${res.periodsSeeded}`,
          });
        });

        return NextResponse.json({
          success: true,
          tablesProvisioned: res.tablesProvisioned,
          accountsSeeded: res.accountsSeeded,
          periodsSeeded: res.periodsSeeded,
          config: res.config,
        });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error(
      "POST /api/tenant/database/provision error:",
      redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err))
    );
    return jsonError("تعذر تهيئة قاعدة البيانات المخصصة / Failed to provision custom database", 500);
  }
});
