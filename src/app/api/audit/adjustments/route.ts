import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  getControlAccountsTx,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { appendAuditLogTx, findHarvestCycle, getBootstrapState } from "@/lib/serverBootstrap";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "audit",
        action: "post",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const key = String(body.key || "").trim();
      const periodLabel = String(body.periodLabel || key).trim();
      const reason = String(body.reason || "").trim();
      const amountYER = Number(body.amount) || 0;
      const requestedTreasuryId = body.treasuryAccountId ? String(body.treasuryAccountId).trim() : null;
      const explicitDate = body.date ? new Date(String(body.date)) : new Date();
      if (Number.isNaN(explicitDate.getTime())) {
        return jsonError("تاريخ التسوية غير صالح / Invalid adjustment date.", 400);
      }

      if (!reason) {
        return jsonError("يرجى إدخال بيان قيد التسوية", 400);
      }

      const [parsedProjectId, harvestName] = key.includes("::") ? key.split("::") : ["", ""];
      const projectId = (body.projectId ? String(body.projectId).trim() : parsedProjectId) || "";

      const canOverrideLock =
        Boolean(body.allowLockedAdjustment) &&
        (actor.userRole === "SUPER_ADMIN" || actor.userRole === "CHIEF_ACCOUNTANT");
      if (Boolean(body.allowLockedAdjustment) && !canOverrideLock) {
        return jsonError(
          "SOFT_CLOSE_OVERRIDE_FORBIDDEN: يتطلب ترحيل التسوية في الفترة المقفلة صلاحية رئيس حسابات أو مدير نظام.",
          403
        );
      }

      await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, explicitDate, {
          allowSoftCloseOverride: canOverrideLock,
          allowPeriodLockOverride: canOverrideLock,
        });

        const cycle =
          projectId && harvestName ? await findHarvestCycle(tx, projectId, harvestName) : null;
        const projRow = projectId
          ? await tx.project.findUnique({ where: { id: projectId }, select: { costCenterId: true } })
          : null;
        const costCenterId = body.costCenterId
          ? String(body.costCenterId).trim()
          : projRow?.costCenterId ?? null;

        let journalEntryId: string | null = null;
        if (Math.abs(amountYER) > 0) {
          const absAmt = Math.abs(amountYER);
          const controlAccounts = await getControlAccountsTx(tx);
          const cashCode = controlAccounts.cashAccount || "111101";

          const treasury = requestedTreasuryId
            ? await tx.treasuryAccount.findUnique({ where: { id: requestedTreasuryId } })
            : (await tx.treasuryAccount.findUnique({ where: { id: "t1" } })) ||
            (await tx.treasuryAccount.findFirst({ where: { isDefaultPayments: true, isActive: true } }));

          const treasurySpec = treasury?.accountId
            ? { accountId: treasury.accountId }
            : { accountCode: cashCode };

          const defaultOutflowAccount = String(
            body.debitAccountCode || body.contraAccountCode || "531101"
          ).trim();
          const defaultInflowAccount = String(
            body.creditAccountCode || body.contraAccountCode || controlAccounts.assetDisposalGainAccount || "422101"
          ).trim();

          const adjRef = `ADJ-${explicitDate.getUTCFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const lines =
            amountYER > 0
              ? [
                // Positive adjustment: cash shortage / expense outflow -> DR Expense/Contra, CR Treasury
                {
                  accountCode: defaultOutflowAccount,
                  debit: absAmt,
                  projectId: projectId || null,
                  harvestCycleId: cycle?.id ?? null,
                  costCenterId,
                  memo: reason,
                },
                {
                  ...treasurySpec,
                  credit: absAmt,
                  projectId: projectId || null,
                  harvestCycleId: cycle?.id ?? null,
                  costCenterId,
                  memo: `تسوية مالية - ${periodLabel}`,
                },
              ]
              : [
                // Negative adjustment: cash surplus / recovery inflow -> DR Treasury, CR Contra/Other Income
                {
                  ...treasurySpec,
                  debit: absAmt,
                  projectId: projectId || null,
                  harvestCycleId: cycle?.id ?? null,
                  costCenterId,
                  memo: `تسوية زيادة / استرداد - ${periodLabel}`,
                },
                {
                  accountCode: defaultInflowAccount,
                  credit: absAmt,
                  projectId: projectId || null,
                  harvestCycleId: cycle?.id ?? null,
                  costCenterId,
                  memo: reason,
                },
              ];

          const je = await postJournalEntry({
            tx,
            date: explicitDate,
            costCenterId,
            reference: adjRef,
            narrationAr: `قيد تسوية محاسبي (${periodLabel}): ${reason}`,
            narrationEn: `Audit Adjustment (${periodLabel}): ${reason}`,
            sourceType: "ADJUSTMENT",
            entryType: "ADJUSTMENT",
            projectId: projectId || null,
            createdById: actor.userId ?? undefined,
            allowLockedAdjustment: canOverrideLock,
            lines,
          });
          journalEntryId = je.id;

          // Only reconcile Treasury balances when the JE actually posted (never while PENDING_APPROVAL)
          if (je.status === "POSTED") {
            await syncTreasuryBalancesFromGlTx(tx);
          }
        }

        const entry = await tx.adjustmentEntry.create({
          data: {
            projectId: projectId || null,
            harvestCycleId: cycle?.id ?? null,
            periodLabel,
            reason,
            amountYER,
            createdByUser: actor.userDisplay,
            journalEntryId,
          },
        });

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: "قيد تسوية محاسبي معتمد",
          entityReference: entry.id,
          details: `[${periodLabel}] ${reason} — القيمة: ${amountYER.toLocaleString("en-US")} ريال`,
        });
      });

      const state = await getBootstrapState();
      return NextResponse.json({ state }, { status: 201 });
    } catch (error) {
      console.error("POST /api/audit/adjustments error:", error);
      const msg = error instanceof Error ? error.message : "تعذر ترحيل قيد التسوية";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, 400);
    }
  });
});
