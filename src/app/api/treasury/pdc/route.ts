import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  bouncePostDatedCheque,
  clearPostDatedCheque,
  depositPostDatedCheque,
  listPostDatedCheques,
  registerPostDatedCheque,
  type PdcAllocationItem,
} from "@/lib/accounting/cashAndBankControlsEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "treasury", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const directionRaw = searchParams.get("direction")?.toUpperCase();
    const direction =
      directionRaw === "RECEIVABLE" || directionRaw === "PAYABLE" ? directionRaw : undefined;
    const status = searchParams.get("status")?.toUpperCase() || undefined;
    const maturityDaysAhead = searchParams.get("maturityDaysAhead")
      ? Number(searchParams.get("maturityDaysAhead"))
      : 7;

    const result = await listPostDatedCheques({ direction, status, maturityDaysAhead });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LIST_PDC", 400);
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

      const action = String(body.action || "REGISTER").trim().toUpperCase();

      if (action === "DEPOSIT") {
        const pdcId = String(body.pdcId || "").trim();
        if (!pdcId) return jsonError("PDC_ID_REQUIRED", 400);
        const pdc = await depositPostDatedCheque({
          pdcId,
          treasuryId: body.treasuryId ? String(body.treasuryId) : null,
        });
        return NextResponse.json({ pdc });
      }

      if (action === "CLEAR") {
        const pdcId = String(body.pdcId || "").trim();
        const treasuryId = String(body.treasuryId || "").trim();
        if (!pdcId || !treasuryId) return jsonError("PDC_ID_AND_TREASURY_ID_REQUIRED", 400);
        const res = await clearPostDatedCheque({
          pdcId,
          treasuryId,
          clearanceDate: body.clearanceDate ? String(body.clearanceDate) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res);
      }

      if (action === "BOUNCE") {
        const pdcId = String(body.pdcId || "").trim();
        const bounceReason = String(body.bounceReason || "شيك مرتجع من البنك / Dishonored cheque").trim();
        if (!pdcId) return jsonError("PDC_ID_REQUIRED", 400);
        const res = await bouncePostDatedCheque({
          pdcId,
          bounceDate: body.bounceDate ? String(body.bounceDate) : undefined,
          bounceReason,
          bankFeeAmount: body.bankFeeAmount !== undefined ? Number(body.bankFeeAmount) : 0,
          feeTreasuryId: body.feeTreasuryId ? String(body.feeTreasuryId) : null,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res);
      }

      const direction = String(body.direction || "").trim().toUpperCase();
      if (direction !== "RECEIVABLE" && direction !== "PAYABLE") {
        return jsonError("INVALID_PDC_DIRECTION", 400);
      }

      const allocations: PdcAllocationItem[] | undefined = Array.isArray(body.allocations)
        ? (body.allocations as Array<Record<string, unknown>>).map((a) => ({
            invoiceId: a.invoiceId ? String(a.invoiceId) : undefined,
            billId: a.billId ? String(a.billId) : undefined,
            amount: Number(a.amount) || 0,
          }))
        : undefined;

      const pdc = await registerPostDatedCheque({
        direction,
        chequeNumber: String(body.chequeNumber || ""),
        bankName: String(body.bankName || ""),
        issueDate: String(body.issueDate || new Date().toISOString().slice(0, 10)),
        maturityDate: String(body.maturityDate || new Date().toISOString().slice(0, 10)),
        customerId: body.customerId ? String(body.customerId) : null,
        vendorId: body.vendorId ? String(body.vendorId) : null,
        treasuryId: body.treasuryId ? String(body.treasuryId) : null,
        amount: Number(body.amount),
        currencyCode: body.currencyCode ? String(body.currencyCode) : "YER",
        allocations,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json({ pdc }, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "PDC_OPERATION_FAILED";
      const status = msg.includes("NOT_FOUND") ? 404 : msg.includes("EXCEEDS") || msg.includes("CANNOT") ? 409 : 400;
      return jsonError(msg, status);
    }
  });
});
