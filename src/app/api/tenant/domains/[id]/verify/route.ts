import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { ensureCentralPostgresRegistryReady } from "@/lib/clientPortal/ensurePortalSchema";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  getActiveTenantSlug,
  serializeCustomDomainForApi,
  verifyCustomDomainById,
} from "@/lib/tenant";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";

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
        const res = await verifyCustomDomainById({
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
            action: "UPDATE",
            entity: "TenantCustomDomain",
            entityId: res.domain.id,
            before: { status: "PENDING_DNS" },
            after: {
              domain: res.domain.domain,
              status: res.domain.status,
              verifiedAt: res.domain.verifiedAt?.toISOString() ?? null,
              lastError: res.domain.lastError,
            },
            note: res.report.verified
              ? `DNS verified for ${res.domain.domain}`
              : `DNS verification pending/failed for ${res.domain.domain}`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: res.report.verified
              ? "التحقق من DNS للنطاق المخصص"
              : "فشل التحقق من DNS للنطاق المخصص",
            entityReference: `TenantCustomDomain:${res.domain.id}`,
            details: `${res.domain.domain}: ${res.report.reasonAr}`,
          });
        });

        if (res.report.verified) {
          emitWorkspaceWebhookEventBackground({
            workspaceSlug: tenantSlug,
            eventType: "domain.verified",
            data: {
              domainId: res.domain.id,
              domain: res.domain.domain,
              status: res.domain.status,
              verifiedAt: res.domain.verifiedAt?.toISOString() ?? null,
            },
          });
        }

        const payload = {
          success: res.report.verified,
          ...(res.report.verified ? {} : { code: "DNS_VERIFICATION_FAILED", error: res.report.reasonAr }),
          verification: res.report,
          domain: serializeCustomDomainForApi(res.domain),
        };

        return NextResponse.json(payload, { status: res.report.verified ? 200 : 422 });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("POST /api/tenant/domains/[id]/verify error:", err);
    return jsonError("تعذر فحص سجلات DNS / Failed to verify domain DNS", 500);
  }
});
