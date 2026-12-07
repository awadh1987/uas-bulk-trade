import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  getActiveTenantSlug,
  getTenantContext,
  redactDatabaseUrlCredentials,
  testTenantDatabaseConnection,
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
              error: "Default platform workspace cannot test external DB targets",
              code: "DEFAULT_TENANT_CANNOT_CONFIGURE_CUSTOM_DB",
            },
            { status: 400 }
          );
        }

        const override =
          body.host || body.database || body.username || body.password
            ? {
                host: typeof body.host === "string" ? body.host : undefined,
                port:
                  body.port !== undefined && body.port !== null ? Number(body.port) : undefined,
                database: typeof body.database === "string" ? body.database : undefined,
                username: typeof body.username === "string" ? body.username : undefined,
                password: typeof body.password === "string" ? body.password : undefined,
                sslMode: typeof body.sslMode === "string" ? body.sslMode : undefined,
              }
            : undefined;

        const res = await testTenantDatabaseConnection({
          tenantSlug,
          override,
        });

        await prisma.$transaction(async (tx) => {
          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: res.ok
              ? "نجاح فحص اتصال قاعدة البيانات المخصصة"
              : "فشل فحص اتصال قاعدة البيانات المخصصة",
            entityReference: `TenantDatabaseConfig:${tenantSlug}`,
            details: res.ok
              ? `PG=${res.pgVersionNum}, SSL=${String(res.sslActive)}, latency=${res.latencyMs}ms`
              : `خطأ: ${res.error || res.code}`,
          });
        });

        return NextResponse.json(
          {
            success: res.ok,
            ...(res.code ? { code: res.code } : {}),
            ...(res.error ? { error: res.error } : {}),
            ...(res.latencyMs !== undefined ? { latencyMs: res.latencyMs } : {}),
            ...(res.pgVersion ? { pgVersion: res.pgVersion } : {}),
            ...(res.pgVersionNum !== undefined ? { pgVersionNum: res.pgVersionNum } : {}),
            ...(res.sslActive !== undefined ? { sslActive: res.sslActive } : {}),
            ...(res.hasCreatePrivilege !== undefined
              ? { hasCreatePrivilege: res.hasCreatePrivilege }
              : {}),
            ...(res.existingTableCount !== undefined
              ? { existingTableCount: res.existingTableCount }
              : {}),
            ...(res.config ? { config: res.config } : {}),
          },
          { status: res.status }
        );
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error(
      "POST /api/tenant/database/test error:",
      redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err))
    );
    return jsonError("تعذر فحص اتصال قاعدة البيانات / Failed to test database connection", 500);
  }
});
