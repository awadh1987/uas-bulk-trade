import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  allocateLandedCost,
  listIfrs9AndIas2Summaries,
  type LandedCostLotTarget,
} from "@/lib/accounting/ifrs9AndIas2ValuationEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "inventory", action: "view" });
    if (!auth.ok) return auth.response;

    const summaries = await listIfrs9AndIas2Summaries();
    return NextResponse.json({ allocations: summaries.landedCosts });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LIST_LANDED_COSTS", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "inventory",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const targetsRaw = Array.isArray(body.targets) ? (body.targets as Array<Record<string, unknown>>) : [];
      const targets: LandedCostLotTarget[] = targetsRaw
        .filter((t) => t.lotId)
        .map((t) => ({
          lotId: String(t.lotId),
          weightKg: t.weightKg !== undefined ? Number(t.weightKg) : undefined,
          volumeCbm: t.volumeCbm !== undefined ? Number(t.volumeCbm) : undefined,
        }));

      const res = await allocateLandedCost({
        date: body.date ? String(body.date) : undefined,
        allocationMethod: body.allocationMethod
          ? (String(body.allocationMethod).toUpperCase() as "VALUE" | "QUANTITY" | "WEIGHT" | "VOLUME")
          : "VALUE",
        fundingSource: body.fundingSource
          ? (String(body.fundingSource).toUpperCase() as "CLEARING" | "VENDOR_AP" | "TREASURY")
          : "CLEARING",
        vendorId: body.vendorId ? String(body.vendorId) : null,
        projectId: body.projectId ? String(body.projectId) : null,
        treasuryId: body.treasuryId ? String(body.treasuryId) : null,
        freightBase: Number(body.freightBase) || 0,
        customsBase: Number(body.customsBase) || 0,
        clearanceBase: Number(body.clearanceBase) || 0,
        handlingBase: Number(body.handlingBase) || 0,
        targets,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json(res, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "LANDED_COST_ALLOCATION_FAILED";
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
    }
  });
});
