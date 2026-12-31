import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { runSubLedgerReconciliation } from "@/lib/accounting/reconciliationEngine";
import { syncTreasuryBalancesFromGlTx } from "@/lib/accounting/ledgerService";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, { moduleId: "reports" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const asOfDate = searchParams.get("asOfDate") || searchParams.get("toDate") || undefined;
    if (asOfDate && Number.isNaN(new Date(asOfDate).getTime())) {
      return jsonError("تاريخ المطابقة غير صالح / Invalid asOfDate", 400);
    }
    const reconciliation = await runSubLedgerReconciliation({
      asOfDate,
      tenantSlug: getActiveTenantSlug(),
    });
    return NextResponse.json({ success: true, ...reconciliation });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_AS_OF_DATE") {
      return jsonError("تاريخ المطابقة غير صالح / Invalid asOfDate", 400);
    }
    console.error("GET /api/accounting/reconciliation error:", error);
    return jsonError("تعذر إجراء مطابقة الأستاذ الفرعي والعام", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (req) => {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, { moduleId: "treasury", action: "edit" });
    if (!auth.ok) return auth.response;

    const action = String(body.action || "RECONCILE_TREASURY").trim().toUpperCase();
    if (action === "RECONCILE_TREASURY") {
      await prisma.$transaction(async (tx) => {
        await syncTreasuryBalancesFromGlTx(tx);
      });
    }

    const rawAsOfDate = body.asOfDate ? String(body.asOfDate) : undefined;
    if (rawAsOfDate && Number.isNaN(new Date(rawAsOfDate).getTime())) {
      return jsonError("تاريخ المطابقة غير صالح / Invalid asOfDate", 400);
    }
    const reconciliation = await runSubLedgerReconciliation({
      asOfDate: rawAsOfDate,
      tenantSlug: getActiveTenantSlug(),
    });
    return NextResponse.json({ success: true, ...reconciliation });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تنفيذ مزامنة المطابقة";
    return jsonError(msg, 400);
  }
  });
});
