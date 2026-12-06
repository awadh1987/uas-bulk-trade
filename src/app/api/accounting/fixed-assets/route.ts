import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  disposeFixedAsset,
  FixedAssetError,
  listFixedAssets,
  previewAssetDepreciationSchedule,
  registerFixedAsset,
  runMonthlyDepreciation,
} from "@/lib/accounting/fixedAssetEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "accounting", action: "view" });
    if (!auth.ok) return auth.response;

    const sp = new URL(req.url).searchParams;
    const tenantSlug = getActiveTenantSlug();
    if (sp.get("action") === "schedule") {
      const assetId = sp.get("assetId") || "";
      if (!assetId) return jsonError("معرف الأصل مطلوب لعرض جدول الإهلاك", 400);
      const scheduleRes = await previewAssetDepreciationSchedule({ assetId, tenantSlug });
      return NextResponse.json({ success: true, ...scheduleRes });
    }
    const status = sp.get("status");
    const result = await listFixedAssets({ tenantSlug, status });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof FixedAssetError) {
      return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: error.status });
    }
    console.error("GET /api/accounting/fixed-assets error:", error);
    return jsonError("تعذر تحميل سجل الأصول الثابتة والإهلاك", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      await ensureSqliteDatabaseReady();
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || "REGISTER_ASSET").trim().toUpperCase();
      const auth = await authorizeApiAction(body, r, {
        moduleId: "ledger",
        action: "post",
        dateChanged: Boolean(body.acquisitionDate || body.postingDate || body.disposalDate),
      });
      if (!auth.ok) return auth.response;

      const tenantSlug = getActiveTenantSlug();
      if (action === "REGISTER_ASSET") {
        const res = await registerFixedAsset({
          assetCode: body.assetCode ? String(body.assetCode) : undefined,
          nameAr: String(body.nameAr || ""),
          nameEn: body.nameEn ? String(body.nameEn) : undefined,
          category: body.category ? String(body.category) : undefined,
          acquisitionDate: String(body.acquisitionDate || new Date().toISOString().slice(0, 10)),
          inServiceDate: body.inServiceDate ? String(body.inServiceDate) : undefined,
          acquisitionCost: Number(body.acquisitionCost ?? 0),
          salvageValue: body.salvageValue !== undefined ? Number(body.salvageValue) : 0,
          usefulLifeMonths: body.usefulLifeMonths !== undefined ? Number(body.usefulLifeMonths) : 60,
          depreciationMethod: body.depreciationMethod
            ? (String(body.depreciationMethod).toUpperCase() as "STRAIGHT_LINE" | "DECLINING_BALANCE" | "NONE")
            : "STRAIGHT_LINE",
          assetAccountCode: body.assetAccountCode ? String(body.assetAccountCode) : undefined,
          accumDeprAccountCode: body.accumDeprAccountCode ? String(body.accumDeprAccountCode) : undefined,
          deprExpenseAccountCode: body.deprExpenseAccountCode ? String(body.deprExpenseAccountCode) : undefined,
          fundingSource: body.fundingSource
            ? (String(body.fundingSource).toUpperCase() as "TREASURY" | "VENDOR_AP" | "OPENING_CAPITAL" | "NONE")
            : "OPENING_CAPITAL",
          treasuryId: body.treasuryId ? String(body.treasuryId) : null,
          vendorId: body.vendorId ? String(body.vendorId) : null,
          projectId: body.projectId ? String(body.projectId) : null,
          costCenterId: body.costCenterId ? String(body.costCenterId) : null,
          notes: body.notes ? String(body.notes) : undefined,
          createdById: auth.actor.userId ?? undefined,
          tenantSlug,
        });
        return NextResponse.json({ success: true, ...res }, { status: 201 });
      }

      if (action === "RUN_DEPRECIATION") {
        const res = await runMonthlyDepreciation({
          periodCode: String(body.periodCode || ""),
          postingDate: body.postingDate ? String(body.postingDate) : undefined,
          assetIds: Array.isArray(body.assetIds) ? body.assetIds.map(String) : undefined,
          createdById: auth.actor.userId ?? undefined,
          tenantSlug,
        });
        return NextResponse.json({ success: true, ...res }, { status: 201 });
      }

      if (action === "DISPOSE_ASSET") {
        const res = await disposeFixedAsset({
          assetId: String(body.assetId || ""),
          disposalDate: body.disposalDate ? String(body.disposalDate) : undefined,
          proceeds: body.proceeds !== undefined ? Number(body.proceeds) : 0,
          treasuryId: body.treasuryId ? String(body.treasuryId) : null,
          customerId: body.customerId ? String(body.customerId) : null,
          notes: body.notes ? String(body.notes) : undefined,
          createdById: auth.actor.userId ?? undefined,
          tenantSlug,
        });
        return NextResponse.json({ success: true, ...res }, { status: 200 });
      }

      return jsonError(`إجراء غير معروف في إدارة الأصول الثابتة (${action})`, 400);
    } catch (error) {
      if (error instanceof FixedAssetError) {
        return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: error.status });
      }
      const msg = error instanceof Error ? error.message : "تعذر تنفيذ عملية الأصول الثابتة";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
    }
  });
});
