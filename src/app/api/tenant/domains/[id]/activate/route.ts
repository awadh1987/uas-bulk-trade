import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { ensureCentralPostgresRegistryReady } from "@/lib/clientPortal/ensurePortalSchema";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  activateCustomDomainById,
  getActiveTenantSlug,
  serializeCustomDomainForApi,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    if (isSqliteRuntime()) {
      await ensureSqliteDatabaseReady();
    } else {
      await ensureCentralPostgresRegistryReady();
    }

    const body = (await req.clone().json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    return withIdempotency(
      req,
      async () => {
        const tenantSlug = getActiveTenantSlug();
        const res = await activateCustomDomainById({
          id,
          tenantSlug,
        });

        if (!res.found) {
          return NextResponse.json(
            { error: "النطاق المخصص غير موجود / Custom domain not found", code: "NOT_FOUND" },
            { status: 404 }
          );
        }

        if (!res.ok) {
          await prisma.$transaction(async (tx) => {
            await appendAuditLogTx(tx, {
              ...auth.actor,
              actionType: "تعذر تفعيل النطاق المخصص",
              entityReference: `TenantCustomDomain:${res.domain.id}`,
              details: `${res.domain.domain} (${res.code}): ${res.error}`,
            });
          });

          return NextResponse.json(
            {
              success: false,
              code: res.code,
              error: res.error,
              domain: serializeCustomDomainForApi(res.domain),
            },
            { status: res.status }
          );
        }

        await prisma.$transaction(async (tx) => {
          await recordAuditDiffTx(tx, {
            userId: auth.actor.userId,
            action: "UPDATE",
            entity: "TenantCustomDomain",
            entityId: res.domain.id,
            before: { status: "VERIFIED" },
            after: {
              domain: res.domain.domain,
              status: res.domain.status,
              sslStatus: res.domain.sslStatus,
              nginxConfigPath: res.nginxConfigPath,
            },
            note: `Activated custom domain ${res.domain.domain} (SSL: ${res.domain.sslStatus})`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "تفعيل النطاق المخصص وإعداد Nginx",
            entityReference: `TenantCustomDomain:${res.domain.id}`,
            details: `تم تفعيل النطاق (${res.domain.domain}) على Nginx${res.certbotAttempted ? ` وحالة SSL: ${res.domain.sslStatus}` : ""}`,
          });
        });

        return NextResponse.json({
          success: true,
          nginxConfigPath: res.nginxConfigPath,
          certbotAttempted: res.certbotAttempted,
          ...(res.certbotWarning ? { certbotWarning: res.certbotWarning } : {}),
          domain: serializeCustomDomainForApi(res.domain),
        });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("POST /api/tenant/domains/[id]/activate error:", err);
    return jsonError("تعذر تفعيل النطاق المخصص / Failed to activate custom domain", 500);
  }
});
