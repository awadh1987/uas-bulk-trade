import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant";
import { runScheduledOperationalAlerts } from "@/lib/ops/scheduledAlertsEngine";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "system", action: "view" });
    if (!auth.ok) return auth.response;

    const recentAlerts = await prisma.notificationEvent.findMany({
      where: { targetEntityType: "SCHEDULED_ALERT" },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: {
        id: true,
        eventType: true,
        severity: true,
        titleAr: true,
        titleEn: true,
        messageAr: true,
        targetEntityId: true,
        createdAt: true,
      },
    });
    return NextResponse.json({
      success: true,
      tenantSlug: getActiveTenantSlug(),
      recentAlerts,
    });
  } catch (err) {
    console.error("GET /api/ops/alerts/run error:", err);
    return jsonError("تعذر تحميل حالة التنبيهات المجدولة", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "system", action: "edit" });
    if (!auth.ok) return auth.response;

    const tenantSlug = (getActiveTenantSlug() || "default").trim().toLowerCase();
    const report = await runScheduledOperationalAlerts({ tenantSlug });
    return NextResponse.json({
      success: true,
      message: `✅ اكتمل فحص التنبيهات التشغيلية (${report.totalNotificationsEmitted} تنبيه جديد)`,
      report,
    });
  } catch (err) {
    console.error("POST /api/ops/alerts/run error:", err);
    return jsonError("تعذر تشغيل فحص التنبيهات التشغيلية", 500);
  }
});
