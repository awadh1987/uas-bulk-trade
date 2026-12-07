import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import {
  getActiveTenantSlug,
  getTenantContext,
  getTenantDatabaseConfigForApi,
  getTenantPrisma,
  redactDatabaseUrlCredentials,
  saveTenantDatabaseConfig,
} from "@/lib/tenant";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "system",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const tenantSlug = getActiveTenantSlug();
    const config = await getTenantDatabaseConfigForApi(tenantSlug);
    return NextResponse.json({
      success: true,
      canConfigureCustomDb: tenantSlug !== "default",
      config,
    });
  } catch (err) {
    console.error(
      "GET /api/tenant/database/config error:",
      redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err))
    );
    return jsonError("تعذر تحميل إعدادات قاعدة البيانات / Failed to load database config", 500);
  }
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  try {
    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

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
              error:
                "لا يمكن تعديل استضافة قاعدة البيانات لنطاق المنصة الافتراضي / Default workspace cannot override platform DB",
              code: "DEFAULT_TENANT_CANNOT_CONFIGURE_CUSTOM_DB",
            },
            { status: 400 }
          );
        }

        const res = await saveTenantDatabaseConfig({
          tenantSlug,
          dbMode: typeof body.dbMode === "string" ? body.dbMode : "DEDICATED_DB",
          localDbHost:
            body.localDbHost === undefined
              ? undefined
              : typeof body.localDbHost === "string"
              ? body.localDbHost
              : null,
          host: typeof body.host === "string" ? body.host : undefined,
          port: body.port !== undefined && body.port !== null ? Number(body.port) : undefined,
          database: typeof body.database === "string" ? body.database : undefined,
          username: typeof body.username === "string" ? body.username : undefined,
          password: typeof body.password === "string" ? body.password : undefined,
          sslMode: typeof body.sslMode === "string" ? body.sslMode : undefined,
        });

        if (!res.ok) {
          return NextResponse.json(
            { success: false, code: res.code, error: res.error },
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
            before: res.before,
            after: {
              dbMode: res.config.dbMode,
              localDbHost: res.config.localDbHost,
              host: res.config.host,
              port: res.config.port,
              database: res.config.database,
              username: res.config.username,
              sslMode: res.config.sslMode,
              connectionStatus: res.config.connectionStatus,
            },
            note: `Updated database hosting config (${res.config.dbMode})`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "تحديث إعدادات قاعدة بيانات المنشأة",
            entityReference: `TenantDatabaseConfig:${tenantSlug}`,
            details: `تحديث نمط قاعدة البيانات (${res.config.dbMode})${res.config.localDbHost ? ` • المضيف المحلي: ${res.config.localDbHost}` : ""}`,
          });
        });

        return NextResponse.json({
          success: true,
          config: res.config,
        });
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error(
      "PUT /api/tenant/database/config error:",
      redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err))
    );
    return jsonError("تعذر حفظ إعدادات قاعدة البيانات / Failed to save database config", 500);
  }
});
