import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  calculateExpectedCreditLoss,
  listIfrs9AndIas2Summaries,
  postBadDebtProvisionRun,
  recoverWrittenOffBadDebt,
  writeOffBadDebtInvoice,
  type EclBucketRates,
} from "@/lib/accounting/ifrs9AndIas2ValuationEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "sales", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const previewAsOf = searchParams.get("asOfDate") || undefined;
    const [summaries, preview] = await Promise.all([
      listIfrs9AndIas2Summaries(),
      calculateExpectedCreditLoss({ asOfDate: previewAsOf }),
    ]);

    return NextResponse.json({
      preview,
      runs: summaries.eclRuns,
      writeOffs: summaries.writeOffs,
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LOAD_BAD_DEBTS", 400);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (guardedReq) => {
    try {
      const body = (await guardedReq.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, guardedReq, {
        moduleId: "ledger",
        action: "post",
      });
      if (!auth.ok) return auth.response;

      const action = String(body.action || "PROVISION_ECL").trim().toUpperCase();

      if (action === "WRITE_OFF") {
        const invoiceId = String(body.invoiceId || "").trim();
        const reason = String(body.reason || "إعدام دين متعثر").trim();
        if (!invoiceId) return jsonError("INVOICE_ID_REQUIRED", 400);
        const res = await writeOffBadDebtInvoice({
          invoiceId,
          amountDoc: body.amountDoc !== undefined ? Number(body.amountDoc) : undefined,
          date: body.date ? String(body.date) : undefined,
          reason,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "RECOVER") {
        const invoiceId = String(body.invoiceId || "").trim();
        const treasuryId = String(body.treasuryId || "").trim();
        if (!invoiceId || !treasuryId) return jsonError("INVOICE_ID_AND_TREASURY_ID_REQUIRED", 400);
        const res = await recoverWrittenOffBadDebt({
          invoiceId,
          treasuryId,
          amount: Number(body.amount),
          date: body.date ? String(body.date) : undefined,
          reason: body.reason ? String(body.reason) : undefined,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      const bucketRates =
        body.bucketRates && typeof body.bucketRates === "object"
          ? (body.bucketRates as EclBucketRates)
          : undefined;
      const res = await postBadDebtProvisionRun({
        asOfDate: body.asOfDate ? String(body.asOfDate) : undefined,
        bucketRates,
        notes: body.notes ? String(body.notes) : null,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });
      return NextResponse.json(res, { status: 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "BAD_DEBT_OPERATION_FAILED";
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
    }
  });
});
