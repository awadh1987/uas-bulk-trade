import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  autoMatchBankReconciliationStatement,
  createOrUpdateBankReconciliationStatement,
  finalizeBankReconciliationStatement,
  listBankReconciliationStatements,
  postBankReconciliationAdjustment,
  type BankReconciliationLineInput,
} from "@/lib/accounting/cashAndBankControlsEngine";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "treasury", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const treasuryId = searchParams.get("treasuryId")?.trim() || undefined;
    const statements = await listBankReconciliationStatements(treasuryId);
    return NextResponse.json({ statements });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "FAILED_TO_LIST_BANK_RECONCILIATIONS", 400);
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

      const action = String(body.action || "CREATE_OR_UPDATE").trim().toUpperCase();

      if (action === "AUTO_MATCH") {
        const statementId = String(body.statementId || "").trim();
        if (!statementId) return jsonError("STATEMENT_ID_REQUIRED", 400);
        const res = await autoMatchBankReconciliationStatement({
          statementId,
          dateToleranceDays:
            body.dateToleranceDays !== undefined ? Number(body.dateToleranceDays) : undefined,
        });
        return NextResponse.json(res);
      }

      if (action === "POST_ADJUSTMENT") {
        const statementId = String(body.statementId || "").trim();
        const adjustmentType = String(body.adjustmentType || "").trim().toUpperCase();
        if (!statementId) return jsonError("STATEMENT_ID_REQUIRED", 400);
        if (adjustmentType !== "BANK_FEE" && adjustmentType !== "BANK_INTEREST") {
          return jsonError("INVALID_ADJUSTMENT_TYPE", 400);
        }
        const res = await postBankReconciliationAdjustment({
          statementId,
          adjustmentType,
          amount: Number(body.amount),
          date: body.date ? String(body.date) : undefined,
          description: body.description ? String(body.description) : undefined,
          costCenterId: body.costCenterId ? String(body.costCenterId) : null,
          createdById: auth.actor.userId,
        });
        return NextResponse.json(res, { status: 201 });
      }

      if (action === "FINALIZE") {
        const statementId = String(body.statementId || "").trim();
        if (!statementId) return jsonError("STATEMENT_ID_REQUIRED", 400);
        const statement = await finalizeBankReconciliationStatement({
          statementId,
          finalizedById: auth.actor.userId,
          allowTolerance: body.allowTolerance !== undefined ? Number(body.allowTolerance) : undefined,
        });
        return NextResponse.json({ statement });
      }

      const treasuryId = String(body.treasuryId || "").trim();
      if (!treasuryId) return jsonError("TREASURY_ID_REQUIRED", 400);

      const rawLines = Array.isArray(body.lines) ? (body.lines as Array<Record<string, unknown>>) : undefined;
      const lines: BankReconciliationLineInput[] | undefined = rawLines?.map((l) => ({
        lineType: l.lineType
          ? (String(l.lineType).toUpperCase() as BankReconciliationLineInput["lineType"])
          : "STATEMENT_ROW",
        lineDate: l.lineDate ? String(l.lineDate) : String(body.statementDate || new Date().toISOString().slice(0, 10)),
        reference: l.reference ? String(l.reference) : null,
        description: String(l.description || "Bank Statement Line"),
        debit: Number(l.debit) || 0,
        credit: Number(l.credit) || 0,
        matchedJournalLineId: l.matchedJournalLineId ? String(l.matchedJournalLineId) : null,
        matchedJournalEntryId: l.matchedJournalEntryId ? String(l.matchedJournalEntryId) : null,
        matchedDispatchId: l.matchedDispatchId ? String(l.matchedDispatchId) : null,
      }));

      const statement = await createOrUpdateBankReconciliationStatement({
        statementId: body.statementId ? String(body.statementId) : undefined,
        treasuryId,
        statementDate: String(body.statementDate || new Date().toISOString().slice(0, 10)),
        openingBalance: Number(body.openingBalance) || 0,
        closingBalance: Number(body.closingBalance) || 0,
        notes: body.notes ? String(body.notes) : null,
        lines,
        createdById: auth.actor.userId,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json({ statement }, { status: body.statementId ? 200 : 201 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "BANK_RECONCILIATION_ERROR";
      const status = msg.includes("NOT_FOUND")
        ? 404
        : msg.includes("FINALIZED") || msg.includes("UNBALANCED")
          ? 409
          : 400;
      return jsonError(msg, status);
    }
  });
});
