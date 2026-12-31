import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { computeQrVerificationCode } from "@/lib/formulas";
import {
  ensureWorkerWithAccountTx,
  getExchangeRateToYER,
  postJournalEntry,
  syncTreasuryBalancesFromGlTx,
} from "@/lib/accounting/ledgerService";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { voidOrReverseSubledgerJeTx } from "@/lib/accounting/subledgerReversalHelpers";
import { appendAuditLogTx, getBootstrapState } from "@/lib/serverBootstrap";
import { assertCommercialPostingDateOpenTx } from "@/lib/accounting/periodEngine";
import {
  authorizeApiAction,
  isCommercialPeriodLockError,
  jsonError,
  periodLockedError,
} from "@/lib/apiHelpers";
import { dAdd, dDiv, dSub, round4Decimal } from "@/lib/decimalMath";
import { withIdempotency } from "@/lib/idempotencyGuard";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
    try {
      const body = (await r.json()) as Record<string, unknown>;
      const auth = await authorizeApiAction(body, r, {
        moduleId: "treasury",
        action: "create",
        dateChanged: Boolean(body.date),
      });
      if (!auth.ok) return auth.response;
      const actor = auth.actor;

      const type = String(body.type || "CUSTOMER_RECEIPT");
      const targetId = String(body.targetId || "").trim();
      const treasuryId = String(body.treasuryId || "t1").trim();
      const amount = Number(body.amount) || 0;
      const baseVoucherNo =
        String(body.voucherNo || "").trim() ||
        `${type === "CUSTOMER_RECEIPT" ? "RV" : "PV"}-INST-${Math.floor(100 + Math.random() * 900)}`;
      const paymentDate = String(body.date || new Date().toISOString().slice(0, 10));
      const notes = String(body.notes || "دفعة مسجلة").trim();

      if (amount <= 0 || !targetId) {
        return jsonError("يرجى تحديد السجل وإدخال مبلغ صحيح", 400);
      }

      const result = await prisma.$transaction(async (tx) => {
        await assertCommercialPostingDateOpenTx(tx, paymentDate);
        const treasury = await tx.treasuryAccount.findUnique({ where: { id: treasuryId } });
        if (!treasury) return { status: "TREASURY_NOT_FOUND" as const };

        let targetName = "";
        let phone = "";
        let saleTransactionId: string | null = null;
        let workerWageEntryId: string | null = null;
        let journalEntryId: string | null = null;

        const activeTenantSlug = getActiveTenantSlug();
        const [existingVoucher, existingReceipt] = await Promise.all([
          tx.installmentVoucher.findUnique({
            where: { voucherNo: baseVoucherNo },
          }),
          type === "CUSTOMER_RECEIPT" && body.voucherNo && String(body.voucherNo).trim()
            ? tx.receiptVoucher.findFirst({
                where: {
                  tenantSlug: activeTenantSlug,
                  documentStatus: { notIn: ["VOIDED", "REJECTED"] },
                  OR: [{ voucherNumber: baseVoucherNo }, { referenceNumber: baseVoucherNo }],
                },
                select: { id: true, voucherNumber: true },
              })
            : Promise.resolve(null),
        ]);
        if (existingReceipt) {
          return {
            status: "DUPLICATE_COLLECTION_DOCUMENT" as const,
            error: `DUPLICATE_COLLECTION_DOCUMENT: رقم السند (${baseVoucherNo}) مسجل مسبقاً في سند القبض ${existingReceipt.voucherNumber}.`,
          };
        }
        if (existingVoucher && body.voucherNo && String(body.voucherNo).trim()) {
          return {
            status: "DUPLICATE_COLLECTION_DOCUMENT" as const,
            error: `DUPLICATE_COLLECTION_DOCUMENT: رقم السند (${baseVoucherNo}) مستخدم مسبقاً.`,
          };
        }
        const voucherNo = existingVoucher
          ? `${baseVoucherNo}-${Date.now().toString().slice(-4)}`
          : baseVoucherNo;

        const trRate = await getExchangeRateToYER(
          tx,
          treasury.currency || "YER",
          new Date(`${paymentDate}T12:00:00Z`)
        );

        if (type === "CUSTOMER_RECEIPT") {
          const sale = await tx.saleTransaction.findUnique({
            where: { id: targetId },
            include: { customer: true },
          });
          if (!sale) return { status: "TARGET_NOT_FOUND" as const };
          if (amount > Number(sale.debitReceivable) + 0.01) {
            return {
              status: "INSTALLMENT_EXCEEDS_RECEIVABLE" as const,
              error: `INSTALLMENT_EXCEEDS_RECEIVABLE: مبلغ القسط (${amount}) يتجاوز المتبقي على عملية البيع (${Number(sale.debitReceivable)}).`,
            };
          }
          const linkedInv = sale.sequenceNumber
            ? await tx.salesInvoice.findFirst({
              where: { sequenceNumber: sale.sequenceNumber, status: { not: "VOIDED" }, documentStatus: { not: "VOIDED" } },
            })
            : null;
          if (linkedInv) {
            if (Number(linkedInv.balanceDue) <= 0.005) {
              return {
                status: "INSTALLMENT_EXCEEDS_RECEIVABLE" as const,
                error: `INVOICE_ALREADY_PAID: الفاتورة (${linkedInv.invoiceNumber}) محصلة بالكامل مسبقاً.`,
              };
            }
            if (amount > Number(linkedInv.balanceDue) + 0.01) {
              return {
                status: "INSTALLMENT_EXCEEDS_RECEIVABLE" as const,
                error: `ALLOCATION_EXCEEDS_BALANCE_DUE: مبلغ التحصيل (${amount}) يتجاوز المتبقي على الفاتورة ${linkedInv.invoiceNumber} (${Number(linkedInv.balanceDue)}).`,
              };
            }
            const invPaid = dAdd(Number(linkedInv.paidAmount), amount, 4);
            const invDue = Math.max(0, dSub(Number(linkedInv.totalAmount), invPaid, 4));
            await tx.salesInvoice.update({
              where: { id: linkedInv.id },
              data: {
                paidAmount: invPaid,
                balanceDue: invDue,
                status: invDue <= 0.005 ? "PAID" : "PARTIALLY_PAID",
              },
            });
          }
          const nextCredit = dAdd(Number(sale.creditPaid), amount, 4);
          const nextDebit = Math.max(0, dSub(Number(sale.totalAmount), nextCredit, 4));
          await tx.saleTransaction.update({
            where: { id: sale.id },
            data: { creditPaid: nextCredit, debitReceivable: nextDebit },
          });
          await tx.treasuryAccount.update({
            where: { id: treasury.id },
            data: {
              balance: round4Decimal(dAdd(Number(treasury.balance), dDiv(amount, trRate, 4), 4)),
              balanceYER: round4Decimal(dAdd(Number(treasury.balanceYER), amount, 4)),
            },
          });
          const je = await postJournalEntry({
            tx,
            date: new Date(`${paymentDate}T12:00:00Z`),
            reference: voucherNo,
            narrationAr: `سند قبض دفعة ${voucherNo} من ${sale.customerName}`,
            narrationEn: `Customer Receipt ${voucherNo} - ${sale.customerName}`,
            sourceType: "CUSTOMER_RECEIPT",
            projectId: sale.projectId,
            costCenterId: body.costCenterId ? String(body.costCenterId).trim() : sale.customer.costCenterId ?? null,
            createdById: actor.userId ?? undefined,
            lines: [
              {
                accountId: treasury.accountId,
                debit: amount,
                projectId: sale.projectId,
                harvestCycleId: sale.harvestCycleId,
                memo: `تحصيل إلى ${treasury.nameAr}`,
              },
              {
                accountId: sale.customer.accountId,
                credit: amount,
                projectId: sale.projectId,
                harvestCycleId: sale.harvestCycleId,
                memo: `تخفيض مديونية ${sale.customerName}`,
              },
            ],
          });
          journalEntryId = je.id;
          targetName = `${sale.customerName} (${sale.saleBatchLabel})`;
          phone = sale.customerPhone || "";
          saleTransactionId = sale.id;
        } else {
          const workerEntry = await tx.workerWageEntry.findUnique({
            where: { id: targetId },
            include: { worker: true },
          });
          if (!workerEntry) return { status: "TARGET_NOT_FOUND" as const };
          const nextCredit = dAdd(Number(workerEntry.creditAmount), amount, 4);
          const nextDebit = dSub(Number(workerEntry.totalWage), nextCredit, 4);
          await tx.workerWageEntry.update({
            where: { id: workerEntry.id },
            data: { creditAmount: nextCredit, debitBalance: nextDebit },
          });
          await tx.treasuryAccount.update({
            where: { id: treasury.id },
            data: {
              balance: round4Decimal(dSub(Number(treasury.balance), dDiv(amount, trRate, 4), 4)),
              balanceYER: round4Decimal(dSub(Number(treasury.balanceYER), amount, 4)),
            },
          });
          const workerRec = workerEntry.worker.accountId
            ? workerEntry.worker
            : await ensureWorkerWithAccountTx(tx, { name: workerEntry.workerName });

          if (workerRec.accountId) {
            const wProject = await tx.project.findUnique({
              where: { id: workerEntry.projectId },
              select: { costCenterId: true },
            });
            const costCenterId = body.costCenterId
              ? String(body.costCenterId).trim()
              : wProject?.costCenterId ?? null;
            const je = await postJournalEntry({
              tx,
              costCenterId,
              date: new Date(`${paymentDate}T12:00:00Z`),
              reference: voucherNo,
              narrationAr: `سند صرف دفعة أجر ${voucherNo} للعامل ${workerEntry.workerName}`,
              narrationEn: `Worker Payout ${voucherNo} - ${workerEntry.workerName}`,
              sourceType: "WORKER_PAYOUT",
              projectId: workerEntry.projectId,
              createdById: actor.userId ?? undefined,
              lines: [
                {
                  accountId: workerRec.accountId,
                  debit: amount,
                  projectId: workerEntry.projectId,
                  harvestCycleId: workerEntry.harvestCycleId,
                  memo: `صرف مستحقات العامل ${workerEntry.workerName}`,
                },
                {
                  accountId: treasury.accountId,
                  credit: amount,
                  projectId: workerEntry.projectId,
                  harvestCycleId: workerEntry.harvestCycleId,
                  memo: `صرف من ${treasury.nameAr}`,
                },
              ],
            });
            journalEntryId = je.id;
          }
          targetName = `${workerEntry.workerName} (${workerEntry.harvestName})`;
          workerWageEntryId = workerEntry.id;
        }

        const qrVerificationHash = computeQrVerificationCode(
          `INST:${voucherNo}|PARTY:${targetName}|AMT:${amount}|DATE:${paymentDate}`
        );

        const voucher = await tx.installmentVoucher.create({
          data: {
            voucherNo,
            type,
            saleTransactionId,
            workerWageEntryId,
            targetName,
            phone,
            treasuryAccountId: treasury.id,
            amountYER: amount,
            qrVerificationHash,
            paymentDate,
            notes,
            journalEntryId,
          },
        });

        await appendAuditLogTx(tx, {
          ...actor,
          actionType: type === "CUSTOMER_RECEIPT" ? "سند قبض دفعة عميل" : "سند صرف دفعة عامل",
          entityReference: voucher.id,
          details: `سند ${voucherNo} — ${targetName} — المبلغ: ${amount.toLocaleString("en-US")} ريال`,
        });

        return { status: "OK" as const, voucher };
      });

      if (result.status === "TREASURY_NOT_FOUND") return jsonError("حساب الخزينة غير موجود", 404);
      if (result.status === "TARGET_NOT_FOUND") return jsonError("السجل المرتبط غير موجود", 404);
      if (result.status === "DUPLICATE_COLLECTION_DOCUMENT" || result.status === "INSTALLMENT_EXCEEDS_RECEIVABLE") {
        return jsonError(result.error, 409);
      }

      const state = await getBootstrapState();
      return NextResponse.json(
        { createdId: result.voucher.id, voucherNo: result.voucher.voucherNo, state },
        { status: 201 }
      );
    } catch (error) {
      console.error("POST /api/installments error:", error);
      const msg = error instanceof Error ? error.message : "تعذر حفظ سند الدفعة";
      if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
      return jsonError("تعذر حفظ سند الدفعة", 500);
    }
  });
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  return withIdempotency(req, async () => {
    try {
    const { searchParams } = new URL(req.url);
    let id = searchParams.get("id");
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
      if (!id && body.id) id = String(body.id).trim();
    } catch {
      // Body may be empty
    }

    if (!id) return jsonError("يرجى تحديد معرف السند المطلوب حذفه", 400);
    const auth = await authorizeApiAction(body, req, {
      moduleId: "treasury",
      action: "delete",
    });
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const result = await prisma.$transaction(async (tx) => {
      const voucher = await tx.installmentVoucher.findUnique({ where: { id } });
      if (!voucher) return { status: "NOT_FOUND" as const };
      await assertCommercialPostingDateOpenTx(tx, voucher.paymentDate);

      const voucherAmt = Number(voucher.amountYER);
      const jeRes = await voidOrReverseSubledgerJeTx(tx, {
        journalEntryId: voucher.journalEntryId,
        targetType: "InstallmentVoucher",
        targetId: voucher.id,
        createdById: actor.userId,
        reason: `إلغاء سند دفعة: ${voucher.voucherNo}`,
      });

      // Revert sale & linked SalesInvoice balances only if JE was not merely PENDING_APPROVAL
      if (!jeRes.wasPending && voucher.saleTransactionId) {
        const sale = await tx.saleTransaction.findUnique({ where: { id: voucher.saleTransactionId } });
        if (sale) {
          const nextCredit = Math.max(0, dSub(Number(sale.creditPaid), voucherAmt, 4));
          const nextDebit = Math.max(0, dSub(Number(sale.totalAmount), nextCredit, 4));
          await tx.saleTransaction.update({
            where: { id: sale.id },
            data: { creditPaid: nextCredit, debitReceivable: nextDebit },
          });

          const linkedInv =
            (sale.journalEntryId
              ? await tx.salesInvoice.findFirst({
                where: { journalEntryId: sale.journalEntryId, status: { not: "VOIDED" } },
              })
              : null) ||
            (sale.sequenceNumber
              ? await tx.salesInvoice.findFirst({
                where: { sequenceNumber: sale.sequenceNumber, status: { not: "VOIDED" } },
              })
              : null);
          if (linkedInv) {
            const invPaid = Math.max(0, round4Decimal(dSub(Number(linkedInv.paidAmount), voucherAmt, 4)));
            const invDue = Math.max(0, round4Decimal(dSub(Number(linkedInv.totalAmount), invPaid, 4)));
            await tx.salesInvoice.update({
              where: { id: linkedInv.id },
              data: {
                paidAmount: invPaid,
                balanceDue: invDue,
                status: invDue <= 0.005 ? "PAID" : invPaid > 0.005 ? "PARTIALLY_PAID" : "POSTED",
              },
            });
          }
        }
      }

      // Revert worker balances
      if (!jeRes.wasPending && voucher.workerWageEntryId) {
        const worker = await tx.workerWageEntry.findUnique({ where: { id: voucher.workerWageEntryId } });
        if (worker) {
          const nextCredit = Math.max(0, dSub(Number(worker.creditAmount), voucherAmt, 4));
          const nextDebit = Math.max(0, dSub(Number(worker.totalWage), nextCredit, 4));
          await tx.workerWageEntry.update({
            where: { id: worker.id },
            data: { creditAmount: nextCredit, debitBalance: nextDebit },
          });
        }
      }

      // Reconcile Treasury balance strictly from GL (eliminates manual drift & double-decrement)
      await syncTreasuryBalancesFromGlTx(tx);

      await appendAuditLogTx(tx, {
        ...actor,
        actionType: "عكس وحذف سند دفعة",
        entityReference: voucher.id,
        details: `سند ${voucher.voucherNo} — المبلغ: ${voucherAmt.toLocaleString()} ريال`,
      });

      await tx.installmentVoucher.delete({ where: { id: voucher.id } });

      return { status: "OK" as const, voucher };
    });

    if (result.status === "NOT_FOUND") return jsonError("السند غير موجود", 404);

    const state = await getBootstrapState();
    return NextResponse.json({ success: true, deletedId: id, voucherNo: result.voucher.voucherNo, state });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "تعذر حذف سند الدفعة";
    if (isCommercialPeriodLockError(msg)) return periodLockedError(msg);
    return jsonError(msg, 400);
  }
  }, { failClosed: true });
});
