import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  createPettyCashFund,
  fundOrReplenishPettyCash,
  listPettyCashFunds,
  postPettyCashExpenseVoucher,
  reconcilePettyCashCount,
} from "@/lib/accounting/cashAndBankControlsEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "treasury", action: "view" });
    if (!auth.ok) return auth.response;

    const funds = await listPettyCashFunds();
    return NextResponse.json({ funds });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LIST_PETTY_CASH", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "treasury",
        action: "treasury",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "CREATE_FUND").trim().toUpperCase();

      if (action === "REPLENISH") {
        const fundId = String(body.fundId || "").trim();
        const sourceTreasuryId = String(body.sourceTreasuryId || "").trim();
        if (!fundId || !sourceTreasuryId) return jsonError("FUND_ID_AND_SOURCE_TREASURY_REQUIRED", 400);
        const res = await fundOrReplenishPettyCash({
          fundId,
          amount: Number(body.amount),
          sourceTreasuryId,
          date: body.date ? String(body.date) : undefined,
          description: body.description ? String(body.description) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "EXPENSE") {
        const fundId = String(body.fundId || "").trim();
        if (!fundId) return jsonError("FUND_ID_REQUIRED", 400);
        const res = await postPettyCashExpenseVoucher({
          fundId,
          amount: Number(body.amount),
          expenseAccountCode: body.expenseAccountCode ? String(body.expenseAccountCode) : "531101",
          expenseAccountId: body.expenseAccountId ? String(body.expenseAccountId) : undefined,
          date: body.date ? String(body.date) : undefined,
          description: String(body.description || ""),
          receiptRef: body.receiptRef ? String(body.receiptRef) : null,
          costCenterId: body.costCenterId ? String(body.costCenterId) : null,
          projectId: body.projectId ? String(body.projectId) : null,
          overrideBudget: Boolean(body.overrideBudget),
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "RECONCILE_COUNT") {
        const fundId = String(body.fundId || "").trim();
        if (!fundId) return jsonError("FUND_ID_REQUIRED", 400);
        const res = await reconcilePettyCashCount({
          fundId,
          countedAmount: Number(body.countedAmount),
          date: body.date ? String(body.date) : undefined,
          description: body.description ? String(body.description) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      const res = await createPettyCashFund({
        nameAr: String(body.nameAr || ""),
        nameEn: body.nameEn ? String(body.nameEn) : undefined,
        custodianUserId: body.custodianUserId ? String(body.custodianUserId) : null,
        custodianName: String(body.custodianName || auth.actor.userDisplay || "Custodian"),
        imprestLimit: Number(body.imprestLimit),
        singleExpenseLimit: body.singleExpenseLimit !== undefined ? Number(body.singleExpenseLimit) : 0,
        initialFloat: body.initialFloat !== undefined ? Number(body.initialFloat) : 0,
        sourceTreasuryId: body.sourceTreasuryId ? String(body.sourceTreasuryId) : null,
        currencyCode: body.currencyCode ? String(body.currencyCode) : "YER",
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json(res, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "PETTY_CASH_OPERATION_FAILED";
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("LIMIT_EXCEEDED") || msg.includes("INSUFFICIENT") || msg.includes("BUDGET_EXCEEDED")
          ? 409
          : 400;
      return jsonError(msg, status);
    }
  });
});
