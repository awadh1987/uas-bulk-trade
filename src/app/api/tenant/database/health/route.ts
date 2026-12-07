import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  checkTenantDatabaseHealth,
  getActiveTenantSlug,
  redactDatabaseUrlCredentials,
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
    const health = await checkTenantDatabaseHealth(tenantSlug);
    return NextResponse.json(
      {
        success: health.ok,
        health,
      },
      { status: health.ok ? 200 : 502 }
    );
  } catch (err) {
    console.error(
      "GET /api/tenant/database/health error:",
      redactDatabaseUrlCredentials(err instanceof Error ? err.message : String(err))
    );
    return jsonError("تعذر فحص صحة قاعدة البيانات / Failed to inspect database health", 500);
  }
});
