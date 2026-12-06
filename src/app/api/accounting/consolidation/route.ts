import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  executeConsolidationRun,
  listConsolidationGroupsAndRuns,
  upsertConsolidationGroup,
  type ConsolidationEntityInput,
  type IntercompanyEliminationInput,
} from "@/lib/accounting/consolidationEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "reports", action: "view" });
    if (!auth.ok) return auth.response;

    const data = await listConsolidationGroupsAndRuns();
    return NextResponse.json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "CONSOLIDATION_LOAD_FAILED";
    if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
      return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
    }
    return jsonError(msg, 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json().catch(() => ({}))) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "accounting",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "RUN").trim().toUpperCase();
      if (action === "UPSERT_GROUP") {
        const group = await upsertConsolidationGroup({
          groupId: body.groupId ? String(body.groupId) : undefined,
          groupCode: body.groupCode ? String(body.groupCode) : undefined,
          nameAr: String(body.nameAr || "مجموعة التوحيد القابضة"),
          nameEn: body.nameEn ? String(body.nameEn) : undefined,
          parentTenantSlug: body.parentTenantSlug ? String(body.parentTenantSlug) : undefined,
          reportingCurrency: body.reportingCurrency ? String(body.reportingCurrency) : "YER",
          entities: Array.isArray(body.entities) ? (body.entities as ConsolidationEntityInput[]) : [],
          eliminations: Array.isArray(body.eliminations)
            ? (body.eliminations as IntercompanyEliminationInput[])
            : [],
          createdById: auth.actor.userId,
          tenantSlug: getActiveTenantSlug(),
        });
        return NextResponse.json({ group }, { status: body.groupId ? 200 : 201 });
      }

      const groupId = String(body.groupId || "").trim();
      if (!groupId) return jsonError("GROUP_ID_REQUIRED", 400);
      const res = await executeConsolidationRun({
        groupId,
        asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
        createdById: auth.actor.userId,
      });
      return NextResponse.json(res, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CONSOLIDATION_ERROR";
      if (msg.startsWith("FEATURE_EXTENSION_DISABLED")) {
        return NextResponse.json({ error: msg, code: "FEATURE_EXTENSION_DISABLED" }, { status: 403 });
      }
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
    }
  });
});
