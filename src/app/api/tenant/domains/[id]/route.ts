import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { ensureCentralPostgresRegistryReady } from "@/lib/clientPortal/ensurePortalSchema";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import { deleteCustomDomainById, getActiveTenantSlug } from "@/lib/tenant";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";

export const dynamic = "force-dynamic";

export const DELETE = withTenantRoute(async function DELETE(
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
        const res = await deleteCustomDomainById({
          id,
          tenantSlug,
        });
        if (!res.found) {
          return NextResponse.json(
            { error: "النطاق المخصص غير موجود / Custom domain not found", code: "NOT_FOUND" },
            { status: 404 }
          );
        }

        await prisma.$transaction(async (tx) => {
          await recordAuditDiffTx(tx, {
            userId: auth.actor.userId,
            action: "VOID",
            entity: "TenantCustomDomain",
            entityId: res.deleted.id,
            before: {
              tenantSlug: res.deleted.tenantSlug,
              domain: res.deleted.domain,
              status: res.deleted.status,
              sslStatus: res.deleted.sslStatus,
            },
            after: null,
            note: `Removed custom domain ${res.deleted.domain}`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "حذف نطاق مخصص للمنشأة",
            entityReference: `TenantCustomDomain:${res.deleted.id}`,
            details: `تم حذف النطاق المخصص (${res.deleted.domain}) وفصله عن مساحة المنشأة (${tenantSlug})`,
          });
        });

        emitWorkspaceWebhookEventBackground({
          workspaceSlug: tenantSlug,
          eventType: "domain.unlinked",
          data: {
            domainId: res.deleted.id,
            domain: res.deleted.domain,
          },
        });

        return NextResponse.json({
          success: true,
          deletedId: res.deleted.id,
          deletedDomain: res.deleted.domain,
          nginxUpdated: res.nginxUpdated,
          ...(res.nginxWarning ? { nginxWarning: res.nginxWarning } : {}),
        });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("DELETE /api/tenant/domains/[id] error:", err);
    return jsonError("تعذر حذف النطاق المخصص / Failed to delete custom domain", 500);
  }
});
