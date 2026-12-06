import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  approveBudget,
  getBudgetVsActualReport,
  reviseBudget,
  upsertBudget,
  type BudgetLineInput,
} from "@/lib/accounting/budgetEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "reports", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const fiscalYearCode = searchParams.get("fiscalYearCode")?.trim() || undefined;
    const costCenterId = searchParams.get("costCenterId")?.trim() || undefined;
    const projectId = searchParams.get("projectId")?.trim() || undefined;

    const report = await getBudgetVsActualReport({ fiscalYearCode, costCenterId, projectId });
    return NextResponse.json(report);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LOAD_BUDGETS", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const action = String(body.action || "UPSERT").trim().toUpperCase();
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "ledger",
        action: action === "APPROVE" ? "approve" : "post",
      });
      if (!auth.ok) return auth.response;

      if (action === "APPROVE") {
        const budgetId = String(body.budgetId || "").trim();
        if (!budgetId) return jsonError("BUDGET_ID_REQUIRED", 400);
        const budget = await approveBudget({ budgetId, approvedById: auth.actor.userId });
        return NextResponse.json({ budget });
      }

      const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : [];
      const lines: BudgetLineInput[] = rawLines.map((l) => ({
        accountId: String(l.accountId || "").trim(),
        costCenterId: l.costCenterId ? String(l.costCenterId).trim() : null,
        projectId: l.projectId ? String(l.projectId).trim() : null,
        month: Number(l.month),
        budgetedAmount: Number(l.budgetedAmount) || 0,
        notes: l.notes ? String(l.notes) : null,
      }));

      if (action === "REVISE") {
        const budgetId = String(body.budgetId || "").trim();
        if (!budgetId) return jsonError("BUDGET_ID_REQUIRED", 400);
        const budget = await reviseBudget({
          budgetId,
          controlPolicy: body.controlPolicy
            ? (String(body.controlPolicy).toUpperCase() as "OFF" | "WARN" | "BLOCK")
            : undefined,
          notes: body.notes !== undefined ? (body.notes ? String(body.notes) : null) : undefined,
          lines,
          revisedById: auth.actor.userId,
        });
        return NextResponse.json({ budget });
      }

      const budget = await upsertBudget({
        budgetId: body.budgetId ? String(body.budgetId) : undefined,
        budgetCode: body.budgetCode ? String(body.budgetCode) : undefined,
        nameAr: String(body.nameAr || "الموازنة التقديرية السنوية"),
        nameEn: body.nameEn ? String(body.nameEn) : undefined,
        fiscalYearCode: String(body.fiscalYearCode || `FY-${new Date().getUTCFullYear()}`),
        controlPolicy: body.controlPolicy
          ? (String(body.controlPolicy).toUpperCase() as "OFF" | "WARN" | "BLOCK")
          : "WARN",
        notes: body.notes ? String(body.notes) : null,
        lines,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json({ budget }, { status: body.budgetId ? 200 : 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "BUDGET_OPERATION_FAILED";
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : msg.includes("LOCKED") || msg.includes("CLOSED") ? 409 : 400);
    }
  });
});
