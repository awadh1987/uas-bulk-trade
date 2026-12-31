import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  applyVendorAdvanceToBills,
  getControlAccountsTx,
  getExchangeRateToYER,
  postJournalEntry,
  postVendorPayment,
  recordAuditDiffTx,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import {
  applyPaymentAllocationsAndBuildLinesTx,
  parseAllocationsJson,
  revertPaymentAllocationsTx,
  voidOrReverseSubledgerJeTx,
  type BillAllocationEntry,
} from "@/lib/accounting/subledgerReversalHelpers";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { dAdd, dMul, round4Decimal } from "@/lib/decimalMath";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { moduleId: "procurement", action: "view" });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const vendorId = searchParams.get("vendorId");
    const includeVoided = searchParams.get("includeVoided") === "true";
    const rawTake = Number(searchParams.get("limit") || searchParams.get("take") || 200);
    const take = Number.isFinite(rawTake) && rawTake > 0 ? Math.min(500, Math.floor(rawTake)) : 200;
    const rawSkip = Number(searchParams.get("offset") || searchParams.get("skip") || 0);
    const skip = Number.isFinite(rawSkip) && rawSkip >= 0 ? Math.floor(rawSkip) : 0;
    const cursor = (searchParams.get("cursor") || "").trim() || null;

    const payments = await prisma.paymentVoucher.findMany({
      where: {
        ...(vendorId && vendorId !== "ALL" ? { vendorId } : {}),
        ...(includeVoided ? {} : { documentStatus: { not: "VOIDED" } }),
      },
      include: {
        vendor: { select: { id: true, code: true, nameAr: true, nameEn: true, phone: true } },
        bill: { select: { id: true, billNumber: true, totalAmount: true, balanceDue: true } },
        treasury: { select: { id: true, code: true, nameAr: true, nameEn: true, currency: true } },
        subProject: { select: { id: true, code: true, nameAr: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : { skip }),
      take: take + 1,
    });
    const hasMore = payments.length > take;
    const pageRows = hasMore ? payments.slice(0, take) : payments;
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null;

    return NextResponse.json({
      payments: pageRows.map((p) => ({
        id: p.id,
        voucherNumber: p.voucherNumber,
        date: p.date.toISOString(),
        vendorId: p.vendorId,
        vendor: p.vendor,
        billId: p.billId,
        bill: p.bill
          ? {
            id: p.bill.id,
            billNumber: p.bill.billNumber,
            totalAmount: Number(p.bill.totalAmount),
            balanceDue: Number(p.bill.balanceDue),
          }
          : null,
        treasuryId: p.treasuryId,
        treasury: p.treasury,
        amount: Number(p.amount),
        transferFee: Number(p.transferFee),
        currency: p.currency,
        referenceNumber: p.referenceNumber,
        projectId: p.projectId,
        subProjectId: p.subProjectId,
        subProject: p.subProject,
        acquisitionCycleId: p.acquisitionCycleId,
        notes: p.notes,
        journalEntryId: p.journalEntryId,
        qrVerificationHash: p.qrVerificationHash,
      })),
      pagination: { take, skip: cursor ? 0 : skip, hasMore, nextCursor },
    });
  } catch (error) {
    console.error("GET /api/procurement/payments error:", error);
    return jsonError("تعذر تحميل سندات صرف الموردين", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "procurement",
        action: "treasury",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const action = String(body.action || "").trim().toUpperCase();
      if (action === "APPLY_ADVANCE") {
        const paymentVoucherId = String(body.paymentVoucherId || body.id || "").trim();
        const allocations = Array.isArray(body.allocations)
          ? (body.allocations as Array<Record<string, unknown>>)
              .filter((a) => a.billId && Number(a.amount) > 0)
              .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }))
          : [];
        if (!paymentVoucherId || allocations.length === 0) {
          return jsonError("يرجى تحديد سند الصرف وفواتير المشتريات", 400);
        }
        const appliedRes = await applyVendorAdvanceToBills({
          paymentVoucherId,
          allocations,
          date: body.date ? String(body.date) : new Date(),
          notes: body.notes ? String(body.notes) : undefined,
          createdById: actor.userId ?? undefined,
        });
        return NextResponse.json(appliedRes, { status: 200 });
      }

      const vendorId = String(body.vendorId || "").trim();
      const billId = body.billId ? String(body.billId).trim() : null;
      const projectId = body.projectId ? String(body.projectId).trim() : null;
      const subProjectId = body.subProjectId ? String(body.subProjectId).trim() : null;
      const acquisitionCycleId = body.acquisitionCycleId ? String(body.acquisitionCycleId).trim() : null;
      const treasuryId = String(body.treasuryId || "").trim();
      const amount = Number(body.amount) || 0;
      const transferFee = Number(body.transferFee) || 0;
      const currency = String(body.currency || "YER").toUpperCase();
      const referenceNumber = body.referenceNumber ? String(body.referenceNumber).trim() : undefined;
      const notes = body.notes ? String(body.notes).trim() : undefined;

      if (!vendorId || !treasuryId || amount <= 0) {
        return jsonError("يرجى تحديد المورد والخزينة وإدخال مبلغ صحيح", 400);
      }

      const allocations = Array.isArray(body.allocations)
        ? (body.allocations as Array<Record<string, unknown>>)
          .filter((a) => a.billId && Number(a.amount) > 0)
          .map((a) => ({ billId: String(a.billId).trim(), amount: Number(a.amount) }))
        : undefined;

      const result = await postVendorPayment({
        vendorId,
        billId,
        allocations,
        projectId,
        subProjectId,
        acquisitionCycleId,
        treasuryId,
        amount,
        transferFee,
        currency,
        date: body.date ? String(body.date) : new Date(),
        referenceNumber,
        notes,
        costCenterId: body.costCenterId ? String(body.costCenterId) : null,
        createdById: actor.userId ?? undefined,
        tenantSlug: getActiveTenantSlug(),
      });

      return NextResponse.json(
        { payment: result.voucher, journalEntry: result.journalEntry, approvalRequest: result.approvalRequest },
        { status: 201 }
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إصدار سند صرف المورد";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      const conflict =
        msg.includes("DUPLICATE_PAYMENT_REFERENCE") ||
        msg.includes("BILL_ALREADY_PAID") ||
        msg.includes("ALLOCATION_EXCEEDS_BALANCE_DUE") ||
        msg.includes("OVER_ALLOCATION");
      return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : conflict ? 409 : 400);
    }
  });
});

async function handlePaymentUpdate(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) return jsonError("معرف سند الصرف مطلوب للتعديل", 400);

    const existing = await prisma.paymentVoucher.findUnique({
      where: { id },
      include: { vendor: true, treasury: true },
    });
    if (!existing) return jsonError("سند الصرف غير موجود", 404);
    if (existing.documentStatus === "VOIDED") {
      return jsonError("لا يمكن تعديل سند صرف ملغى", 400);
    }
    if (existing.documentStatus === "PENDING_APPROVAL" || existing.documentStatus === "REJECTED") {
      return jsonError("لا يمكن تعديل سند صرف قيد الاعتماد أو مرفوض", 400);
    }

    const dateChanged =
      body.date !== undefined &&
      String(body.date).slice(0, 10) !== existing.date.toISOString().slice(0, 10);

    const auth = await authorizeApiAction(body, req, {
      moduleId: "procurement",
      action: "edit",
      dateChanged,
    });
    if (!auth.ok) return auth.response;

    const nextAmount = body.amount !== undefined ? Number(body.amount) : Number(existing.amount);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      return jsonError("مبلغ الصرف غير صالح", 400);
    }
    const nextFee =
      body.transferFee !== undefined ? Math.max(0, Number(body.transferFee) || 0) : Number(existing.transferFee);
    const nextTreasuryId = body.treasuryId ? String(body.treasuryId).trim() : existing.treasuryId;
    const nextSubProjectId =
      body.subProjectId !== undefined
        ? body.subProjectId
          ? String(body.subProjectId).trim()
          : null
        : existing.subProjectId;
    const nextDate = body.date ? new Date(String(body.date)) : existing.date;
    const nextNotes =
      body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : existing.notes;
    const nextRef =
      body.referenceNumber !== undefined
        ? body.referenceNumber
          ? String(body.referenceNumber).trim()
          : null
        : existing.referenceNumber;
    const nextAllocsInput = Array.isArray(body.allocations)
      ? (body.allocations as BillAllocationEntry[])
      : undefined;

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.amount)) > 0.005 ||
      Math.abs(nextFee - Number(existing.transferFee)) > 0.005 ||
      nextTreasuryId !== existing.treasuryId ||
      nextSubProjectId !== existing.subProjectId ||
      Boolean(nextAllocsInput);

    const updated = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);
      if (dateChanged) {
        await assertCommercialPostingDateOpenTx(tx, nextDate);
      }

      let nextJournalEntryId = existing.journalEntryId;
      const payCurr = (existing.currency || "YER").toUpperCase();
      let payRate = Number(existing.exchangeRate) > 0 && payCurr !== "YER" ? Number(existing.exchangeRate) : 1;
      let nextAllocsRaw: BillAllocationEntry[] = parseAllocationsJson<BillAllocationEntry>(existing.allocationsJson);
      let nextUnapplied = Number(existing.unappliedAmount) || 0;

      if (financialChanged) {
        const controlAccounts = await getControlAccountsTx(tx);
        const nextTreasury = await tx.treasuryAccount.findUnique({ where: { id: nextTreasuryId } });
        if (!nextTreasury) throw new Error("TREASURY_NOT_FOUND");

        payRate =
          !dateChanged && Number(existing.exchangeRate) > 0 && payCurr !== "YER"
            ? Number(existing.exchangeRate)
            : await getExchangeRateToYER(tx, payCurr, nextDate);

        // 1) Revert ALL existing bill allocations (multi-bill allocationsJson or singular billId)
        await revertPaymentAllocationsTx(tx, existing);

        // 2) Reverse old GL entry cleanly
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "PaymentVoucher",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `تعديل سند الصرف ${existing.voucherNumber}`,
        });

        // 3) Resolve target allocations
        let targetAllocs: BillAllocationEntry[];
        if (nextAllocsInput) {
          targetAllocs = nextAllocsInput;
        } else {
          const existingAllocs = parseAllocationsJson<BillAllocationEntry>(existing.allocationsJson);
          if (existingAllocs.length === 1) {
            targetAllocs = [{ billId: existingAllocs[0].billId, amount: nextAmount }];
          } else if (existingAllocs.length > 1) {
            targetAllocs = existingAllocs;
          } else if (existing.billId) {
            targetAllocs = [{ billId: existing.billId, amount: nextAmount }];
          } else {
            targetAllocs = [];
          }
        }

        // 4) Re-apply allocations & compute Realized FX Gain/Loss per bill
        const applied = await applyPaymentAllocationsAndBuildLinesTx(tx, {
          vendorId: existing.vendorId,
          vendorNameAr: existing.vendor.nameAr,
          vendorAccountId: existing.vendor.accountId,
          paymentAmount: nextAmount,
          currency: payCurr,
          rate: payRate,
          date: nextDate,
          voucherNumber: existing.voucherNumber,
          notes: nextNotes,
          allocations: targetAllocs,
          defaultProjectId: existing.projectId,
          defaultSubProjectId: nextSubProjectId,
          unappliedAccountCode: existing.unappliedAccountCode,
        });
        nextAllocsRaw = applied.allocList;
        nextUnapplied = applied.unappliedAmount;

        const newOut = dAdd(nextAmount, nextFee, 4);
        const feeAccountCode = controlAccounts.bankFeeAccount || "531201";

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          costCenterId: existing.costCenterId ?? existing.vendor.costCenterId ?? null,
          reference: `${existing.voucherNumber}-R${existing.revisionNumber + 1}`,
          narrationAr: `قيد معدل لسند الصرف ${existing.voucherNumber} - ${existing.vendor.nameAr}`,
          narrationEn: `Amended Payment Voucher ${existing.voucherNumber}`,
          sourceType: "VENDOR_PAYMENT",
          sourceId: existing.id,
          projectId: existing.projectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          skipApprovalCheck: true,
          lines: [
            ...applied.apLines,
            ...(nextFee > 0
              ? [{
                accountCode: feeAccountCode,
                debit: nextFee,
                currency: payCurr,
                exchangeRate: payRate,
                memo: `رسوم تحويل معدلة ${existing.voucherNumber}`,
                projectId: existing.projectId,
                subProjectId: nextSubProjectId,
              }]
              : []),
            ...(applied.fxLine ? [applied.fxLine] : []),
            {
              accountId: nextTreasury.accountId,
              credit: newOut,
              currency: payCurr,
              exchangeRate: payRate,
              memo: `صرف من ${nextTreasury.nameAr}`,
              projectId: existing.projectId,
              subProjectId: nextSubProjectId,
            },
          ],
        });
        nextJournalEntryId = newJe.id;

        // 5) Reconcile Treasury balances directly from GL once
        await syncTreasuryBalancesFromGlTx(tx);
      }

      const nextBaseYER = round4Decimal(dMul(nextAmount, payRate, 4));
      const voucher = await tx.paymentVoucher.update({
        where: { id },
        data: {
          date: nextDate,
          treasuryId: nextTreasuryId,
          subProjectId: nextSubProjectId,
          amount: nextAmount,
          transferFee: nextFee,
          foreignAmount: nextAmount,
          exchangeRate: payRate,
          baseAmount: nextBaseYER,
          allocationsJson: nextAllocsRaw.length > 0 ? JSON.stringify(nextAllocsRaw) : null,
          unappliedAmount: nextUnapplied,
          billId: nextAllocsRaw[0]?.billId ?? existing.billId,
          revisionNumber: existing.revisionNumber + 1,
          referenceNumber: nextRef,
          notes: nextNotes,
          journalEntryId: nextJournalEntryId,
        },
        include: { vendor: true, bill: true, treasury: true },
      });

      await recordAuditDiffTx(tx, {
        userId: auth.actor.userId,
        action: "UPDATE",
        entity: "PaymentVoucher",
        entityId: id,
        before: {
          date: existing.date.toISOString().slice(0, 10),
          amount: Number(existing.amount),
          transferFee: Number(existing.transferFee),
          treasuryId: existing.treasuryId,
        },
        after: {
          date: voucher.date.toISOString().slice(0, 10),
          amount: Number(voucher.amount),
          transferFee: Number(voucher.transferFee),
          treasuryId: voucher.treasuryId,
        },
      });

      return voucher;
    });

    return NextResponse.json({ payment: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر تعديل سند الصرف";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, msg.includes("NOT_FOUND") ? 404 : 400);
  }
}

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return withIdempotency(req, (r) => handlePaymentUpdate(r), { failClosed: true });
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return withIdempotency(req, (r) => handlePaymentUpdate(r), { failClosed: true });
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const { searchParams } = new URL(r.url);
      let id = searchParams.get("id");
      let body: Record<string, unknown> = {};
      try {
        body = (await r.json()) as Record<string, unknown>;
        if (!id && body.id) id = String(body.id).trim();
      } catch {
        // Body may be empty when passing query param ?id=...
      }

      if (!id) return jsonError("يرجى تحديد معرف سند الصرف المطلوب حذفه", 400);

      const auth = await authorizeApiAction(body, r, {
        moduleId: "procurement",
        action: "delete",
      });
      if (!auth.ok) return auth.response;

      const existing = await prisma.paymentVoucher.findUnique({
        where: { id },
        include: { bill: true, treasury: true },
      });
      if (!existing) return jsonError("سند صرف المورد غير موجود", 404);
      if (existing.documentStatus === "VOIDED") {
        return jsonError("سند صرف المورد ملغى مسبقاً", 400);
      }

      const isPending = existing.documentStatus === "PENDING_APPROVAL";

      await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, existing.date);

        // 1. Revert ALL allocated bill balances cleanly (multi-bill allocationsJson or singular billId)
        if (!isPending) {
          await revertPaymentAllocationsTx(tx, existing);
        }

        // 2. Atomic GL reversal or PENDING_APPROVAL voiding
        await voidOrReverseSubledgerJeTx(tx, {
          journalEntryId: existing.journalEntryId,
          targetType: "PaymentVoucher",
          targetId: existing.id,
          createdById: auth.actor.userId,
          reason: `إلغاء وعكس سند صرف مورد: ${existing.voucherNumber}`,
        });

        // 3. Reconcile Treasury balance strictly from GL (no manual double-restore)
        await syncTreasuryBalancesFromGlTx(tx);

        // 4. Audit trail
        await recordAuditDiffTx(tx, {
          userId: auth.actor.userId,
          action: "VOID",
          entity: "PaymentVoucher",
          entityId: id,
          before: {
            voucherNumber: existing.voucherNumber,
            vendorId: existing.vendorId,
            amount: Number(existing.amount),
            transferFee: Number(existing.transferFee),
            documentStatus: existing.documentStatus,
            date: existing.date.toISOString().slice(0, 10),
          },
          after: {
            documentStatus: "VOIDED",
          },
        });

        // 5. Soft-void payment voucher instead of hard-delete
        await tx.paymentVoucher.update({
          where: { id },
          data: { documentStatus: "VOIDED" },
        });
      });

      return NextResponse.json({
        success: true,
        voided: true,
        deletedId: id,
        voucherNumber: existing.voucherNumber,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "تعذر إلغاء سند الصرف";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError(msg, 400);
    }
  });
});

