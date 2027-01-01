import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;
    return NextResponse.json({ inventoryBatches: [] });
  } catch (error) {
    console.error("GET /api/inventory error:", error);
    return jsonError("تعذر تحميل سجل المخزون", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "create" });
  if (!auth.ok) return auth.response;
  return jsonError("تم إيقاف دفعات المحصول القديمة — استخدم إدارة المخزون والمستودعات", 410);
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "edit" });
  if (!auth.ok) return auth.response;
  return jsonError("تم إيقاف دفعات المحصول القديمة — استخدم إدارة المخزون والمستودعات", 410);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "edit" });
  if (!auth.ok) return auth.response;
  return jsonError("تم إيقاف دفعات المحصول القديمة — استخدم إدارة المخزون والمستودعات", 410);
});
