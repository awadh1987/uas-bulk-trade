import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import {
  postJournalEntry,
  postVendorPayment,
  recordAuditDiffTx,
  reverseJournalEntry,
} from "@/lib/accounting/ledgerService";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import { dAdd, dDiv, dMul, dSub, round4Decimal } from "@/lib/decimalMath";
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
      orderBy: { date: "desc" },
    });

    return NextResponse.json({
      payments: payments.map((p) => ({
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

    const financialChanged =
      dateChanged ||
      Math.abs(nextAmount - Number(existing.amount)) > 0.005 ||
      Math.abs(nextFee - Number(existing.transferFee)) > 0.005 ||
      nextTreasuryId !== existing.treasuryId ||
      nextSubProjectId !== existing.subProjectId;

    const updated = await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);
      if (dateChanged) {
        await assertCommercialPostingDateOpenTx(tx, nextDate);
      }

      let nextJournalEntryId = existing.journalEntryId;

      if (financialChanged) {
        const rateRow = await tx.currencyRate.findUnique({ where: { currencyCode: existing.currency } });
        const payRate =
          existing.currency === "YER"
            ? 1
            : Number(rateRow?.rateToYER) || (existing.currency === "SAR" ? 425 : 1620);

        const oldOut = dAdd(Number(existing.amount), Number(existing.transferFee), 4);
        const oldOutYER = dMul(oldOut, payRate, 4);
        const oldTrRateRow = await tx.currencyRate.findUnique({
          where: { currencyCode: existing.treasury.currency },
        });
        const oldTrRate =
          existing.treasury.currency === "YER"
            ? 1
            : Number(oldTrRateRow?.rateToYER) || (existing.treasury.currency === "SAR" ? 425 : 1620);

        // Restore old treasury deduction
        await tx.treasuryAccount.update({
          where: { id: existing.treasuryId },
          data: {
            balance: round4Decimal(dAdd(Number(existing.treasury.balance), dDiv(oldOutYER, oldTrRate, 4), 4)),
            balanceYER: round4Decimal(dAdd(Number(existing.treasury.balanceYER), oldOutYER, 4)),
          },
        });

        const nextTreasury = await tx.treasuryAccount.findUnique({ where: { id: nextTreasuryId } });
        if (!nextTreasury) throw new Error("TREASURY_NOT_FOUND");
        const nextTrRateRow = await tx.currencyRate.findUnique({
          where: { currencyCode: nextTreasury.currency },
        });
        const nextTrRate =
          nextTreasury.currency === "YER"
            ? 1
            : Number(nextTrRateRow?.rateToYER) || (nextTreasury.currency === "SAR" ? 425 : 1620);
        const newOut = dAdd(nextAmount, nextFee, 4);
        const newOutYER = dMul(newOut, payRate, 4);

        await tx.treasuryAccount.update({
          where: { id: nextTreasury.id },
          data: {
            balance: round4Decimal(dSub(Number(nextTreasury.balance), dDiv(newOutYER, nextTrRate, 4), 4)),
            balanceYER: round4Decimal(dSub(Number(nextTreasury.balanceYER), newOutYER, 4)),
          },
        });

        if (existing.billId) {
          const bill = await tx.vendorBill.findUnique({ where: { id: existing.billId } });
          if (bill) {
            const billRateRow = await tx.currencyRate.findUnique({
              where: { currencyCode: bill.currency },
            });
            const billRate =
              bill.currency === "YER"
                ? 1
                : Number(billRateRow?.rateToYER) || (bill.currency === "SAR" ? 425 : 1620);
            const deltaInBill = dDiv(dMul(dSub(nextAmount, Number(existing.amount), 4), payRate, 4), billRate, 4);
            const nextPaid = Math.max(0, round4Decimal(dAdd(Number(bill.paidAmount), deltaInBill, 4)));
            const nextDue = Math.max(0, round4Decimal(dSub(Number(bill.totalAmount), nextPaid, 4)));
            await tx.vendorBill.update({
              where: { id: bill.id },
              data: {
                paidAmount: nextPaid,
                balanceDue: nextDue,
                status: nextDue <= 0.005 ? "PAID" : nextPaid > 0 ? "PARTIALLY_PAID" : "POSTED",
              },
            });
          }
        }

        if (existing.journalEntryId) {
          const existingJe = await tx.journalEntry.findUnique({
            where: { id: existing.journalEntryId },
            select: { status: true, isReversed: true },
          });
          if (existingJe && existingJe.status !== "VOIDED" && !existingJe.isReversed) {
            await reverseJournalEntry({
              tx,
              journalEntryId: existing.journalEntryId,
              createdById: auth.actor.userId ?? undefined,
              reason: `تعديل سند الصرف ${existing.voucherNumber}`,
            });
          }
        }

        const newJe = await postJournalEntry({
          tx,
          date: nextDate,
          reference: `${existing.voucherNumber}-REV`,
          narrationAr: `قيد معدل لسند الصرف ${existing.voucherNumber} - ${existing.vendor.nameAr}`,
          narrationEn: `Amended Payment Voucher ${existing.voucherNumber}`,
          sourceType: "VENDOR_PAYMENT",
          sourceId: existing.id,
          projectId: existing.projectId,
          subProjectId: nextSubProjectId,
          createdById: auth.actor.userId ?? undefined,
          lines: [
            {
              accountId: existing.vendor.accountId,
              debit: nextAmount,
              currency: existing.currency,
              exchangeRate: payRate,
              memo: nextNotes || `سداد معدل للمورد ${existing.vendor.nameAr}`,
              projectId: existing.projectId,
              subProjectId: nextSubProjectId,
            },
            ...(nextFee > 0
              ? [
                {
                  accountCode: "531201",
                  debit: nextFee,
                  currency: existing.currency,
                  exchangeRate: payRate,
                  memo: `رسوم تحويل معدلة ${existing.voucherNumber}`,
                  projectId: existing.projectId,
                  subProjectId: nextSubProjectId,
                },
              ]
              : []),
            {
              accountId: nextTreasury.accountId,
              credit: newOut,
              currency: existing.currency,
              exchangeRate: payRate,
              memo: `صرف من ${nextTreasury.nameAr}`,
              projectId: existing.projectId,
              subProjectId: nextSubProjectId,
            },
          ],
        });
        nextJournalEntryId = newJe.id;
      }

      const voucher = await tx.paymentVoucher.update({
        where: { id },
        data: {
          date: nextDate,
          treasuryId: nextTreasuryId,
          subProjectId: nextSubProjectId,
          amount: nextAmount,
          transferFee: nextFee,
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
  return handlePaymentUpdate(req);
});

export const PUT = withTenantRoute(async function PUT(req: NextRequest) {
  return handlePaymentUpdate(req);
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    let id = searchParams.get("id");
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
      if (!id && body.id) id = String(body.id).trim();
    } catch {
      // Body may be empty when passing query param ?id=...
    }

    if (!id) return jsonError("يرجى تحديد معرف سند الصرف المطلوب حذفه", 400);

    const auth = await authorizeApiAction(body, req, {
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

    await prisma.$transaction(async (tx) => {
      await assertCommercialPostingDateOpenTx(tx, existing.date);

      // 1. Revert bill balance if linked
      if (existing.billId && existing.bill) {
        const payRateRow = await tx.currencyRate.findUnique({ where: { currencyCode: existing.currency } });
        const payRate =
          existing.currency === "YER"
            ? 1
            : Number(payRateRow?.rateToYER) || (existing.currency === "SAR" ? 425 : 1620);
        const billRateRow = await tx.currencyRate.findUnique({ where: { currencyCode: existing.bill.currency } });
        const billRate =
          existing.bill.currency === "YER"
            ? 1
            : Number(billRateRow?.rateToYER) || (existing.bill.currency === "SAR" ? 425 : 1620);

        const revertInBill = dDiv(dMul(Number(existing.amount), payRate, 4), billRate, 4);
        const nextPaid = Math.max(0, round4Decimal(dSub(Number(existing.bill.paidAmount), revertInBill, 4)));
        const nextDue = Math.max(0, round4Decimal(dSub(Number(existing.bill.totalAmount), nextPaid, 4)));
        const nextStatus =
          existing.bill.status === "VOIDED"
            ? "VOIDED"
            : nextPaid <= 0.005
              ? "POSTED"
              : "PARTIALLY_PAID";
        await tx.vendorBill.update({
          where: { id: existing.billId },
          data: {
            paidAmount: nextPaid,
            balanceDue: nextDue,
            status: nextStatus,
          },
        });
      }

      // 2. Restore Treasury balance & balanceYER (amount + transferFee) using booked rates/amounts
      if (existing.treasury) {
        const payCur = (existing.currency || "YER").toUpperCase();
        const trCur = (existing.treasury.currency || "YER").toUpperCase();
        const payRate =
          Number(existing.exchangeRate) > 0 && payCur !== "YER"
            ? Number(existing.exchangeRate)
            : payCur === "YER"
              ? 1
              : Number((await tx.currencyRate.findUnique({ where: { currencyCode: payCur } }))?.rateToYER) ||
              (payCur === "SAR" ? 425 : 1620);
        const trRateRow =
          trCur === "YER" ? null : await tx.currencyRate.findUnique({ where: { currencyCode: trCur } });
        const trRate = trCur === "YER" ? 1 : Number(trRateRow?.rateToYER) || (trCur === "SAR" ? 425 : 1620);

        const totalOutForeign = dAdd(Number(existing.amount), Number(existing.transferFee), 4);
        const totalOutYER = dMul(totalOutForeign, payRate, 4);
        const restoreForeign =
          payCur === trCur ? totalOutForeign : dDiv(totalOutYER, trRate, 4);
        await tx.treasuryAccount.update({
          where: { id: existing.treasuryId },
          data: {
            balance: round4Decimal(dAdd(Number(existing.treasury.balance), restoreForeign, 4)),
            balanceYER: round4Decimal(dAdd(Number(existing.treasury.balanceYER), totalOutYER, 4)),
          },
        });
      }

      // 3. Atomic GL reversal (never hard-delete posted GL entries)
      if (existing.journalEntryId) {
        const existingJe = await tx.journalEntry.findUnique({
          where: { id: existing.journalEntryId },
          select: { status: true, isReversed: true },
        });
        if (existingJe && existingJe.status !== "VOIDED" && !existingJe.isReversed) {
          await reverseJournalEntry({
            journalEntryId: existing.journalEntryId,
            reason: `إلغاء وعكس سند صرف مورد: ${existing.voucherNumber}`,
            createdById: auth.actor.userId ?? undefined,
            tx,
          });
        }
      }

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

